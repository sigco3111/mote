/**
 * CPU copy of the ground and the water, kept fresh without ever waiting for the GPU: a few small tiles per frame go through a pixel
 * buffer and a fence. Tiles near the player come every frame; the rest whenever the per-tile statistics say that they changed.
 */
import { seeded } from './seed';
import { type Ground, R } from '../contracts';
import { cubeUv } from '../gl/cube';
import { Fullscreen, FULLSCREEN_VS, Program, settled, whenReady, type GL } from '../gl/gl';
import { add, cross, dot, len, mad, mul, norm, sub, type Vec3 } from '../math';
import { capRects, GRID_GLSL } from './grid';
import type { Land } from './land';
import type { Water } from './water';

const T = 32, MAX_TILES = 32, SLOTS = 6, W = 128; // atlas: band 0 = statistics, then 8 tiles per band, two texels in one pixel

interface Pending { buf: WebGLBuffer; sync: WebGLSync; frame: number; time: number; tiles: number[]; face: number; rows: number }

export interface PlanetStats { water: number; forest: number; lights: number; land: number; burning: number }

export class Mirror {
  readonly data: Float32Array[] = []; // per face: ground height, water depth
  readonly stats: PlanetStats = { water: 0, forest: 0, lights: 0, land: 0, burning: 0 };
  ready = false;
  private live = new Map<number, { t: number; vel: Float32Array }>();
  private seen: Float32Array; // mean level per tile when it was last read
  private stale = new Set<number>();
  private pool: WebGLBuffer[] = [];
  private queue: Pending[] = [];
  private staging: Float32Array;
  private faceStats: Float32Array[] = [];
  private per: number;
  private statTex: WebGLTexture;
  private statFbo: WebGLFramebuffer;
  private pStat: Program;
  private pTiles: Program;
  private tri: Fullscreen;
  private frame = 0;
  private now = 0;

  constructor(private gl: GL, private land: Land, private water: Water) {
    const n = land.n, per = (this.per = n / T);
    this.tri = new Fullscreen(gl);
    this.seen = new Float32Array(per * per * 6);
    const rows = T * (1 + MAX_TILES / 8), bytes = W * rows * 16;
    if (per * 2 > W || per > T) throw new Error('mirror: statistics do not fit their band');
    this.staging = new Float32Array(bytes / 4);
    for (let i = 0; i < SLOTS; i++) {
      const b = gl.createBuffer()!;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b); gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_COPY); // *_READ makes Chrome keep a second copy and warn every frame
      this.pool.push(b);
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.statTex = gl.createTexture()!; this.statFbo = gl.createFramebuffer()!;
    gl.bindTexture(gl.TEXTURE_2D, this.statTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, W, rows);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.statFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.statTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const c = T / 2;
    this.pStat = new Program(gl, FULLSCREEN_VS, `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray; precision highp samplerCube;
uniform sampler2DArray uS; uniform samplerCube uSurf, uLife; uniform int uF; out vec4 o; ${GRID_GLSL}
const int N = ${n >> 1}, P = ${per}, C = ${c};
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy); bool second = q.x >= P; q.x %= P;
  vec4 a = vec4(0.0), b = vec4(0.0);
  for (int j = 0; j < C; j++) for (int i = 0; i < C; i++) {
    ivec3 c = ivec3(q * C + ivec2(i, j), uF); vec4 s = texelFetch(uS, c, 0); vec2 p = (vec2(c.xy) + 0.5) * 2.0 / float(N) - 1.0;
    float area = pow(1.0 + dot(p, p), -1.5);
    if (second) { b.x += s.x + s.y; b.z = max(b.z, abs(s.z)); if ((i & 1) + (j & 1) == 0) { float hot = texture(uSurf, cellDir(c, N)).b; b.y += smoothstep(0.2, 0.5, hot); b.w = max(b.w, hot); } }
    else { vec4 l = vec4(0.0); if ((i & 1) + (j & 1) == 0) l = texture(uLife, cellDir(c, N)) * 4.0; a += area * vec4(s.y, l.r, l.b, s.x > 0.4 ? 1.0 : 0.0); }
  }
  o = second ? vec4(b.xy / float(C * C), b.zw) : a;
}`, 'planet stats');
    this.pTiles = new Program(gl, FULLSCREEN_VS, `#version 300 es
precision highp float; precision highp int; precision highp samplerCube;
uniform samplerCube uSurf; uniform int uTile[${MAX_TILES}]; out vec4 o; ${GRID_GLSL}
vec2 at(ivec3 c) { return texture(uSurf, cellDir(c, ${n})).rg; }
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy) - ivec2(0, ${T}), b = q / ivec2(${T / 2}, ${T}); int k = uTile[b.y * 8 + b.x];
  if (k < 0) { o = vec4(0.0); return; }
  int f = k / ${per * per}, r = k % ${per * per}; ivec2 c = ivec2(r % ${per}, r / ${per}) * ${T} + (q - b * ivec2(${T / 2}, ${T})) * ivec2(2, 1);
  o = vec4(at(ivec3(c, f)), at(ivec3(c + ivec2(1, 0), f)));
}`, 'mirror tiles');
    whenReady(async () => {
      const all = new Float32Array(n * n * 4);
      for (let f = 0; f < 6; f++) {
        await settled(); // reading waits for all that is still on its way: seconds on a slow chip
        land.surf.bind(f);
        gl.readPixels(0, 0, n, n, gl.RGBA, gl.FLOAT, all);
        const a = new Float32Array(n * n * 2);
        for (let i = 0, j = 0; i < all.length; i += 4, j += 2) { a[j] = all[i]; a[j + 1] = Math.max(0, all[i + 1]); }
        this.data.push(a);
      }
      for (let k = 0; k < this.seen.length; k++) this.seen[k] = this.meanLevel(k);
      for (let f = 0; f < 6; f++) {
        const s = new Float32Array(per * 2 * per * 4);
        this.stat(f);
        gl.readPixels(0, 0, per * 2, per, gl.RGBA, gl.FLOAT, s);
        this.faceStats.push(s);
      }
      this.sum();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.ready = true;
    });
  }

  private meanLevel(k: number): number {
    const n = this.land.n, per = this.per, f = Math.floor(k / (per * per)), r = k % (per * per), x0 = (r % per) * T, y0 = Math.floor(r / per) * T, a = this.data[f];
    let s = 0;
    for (let y = 1; y < T; y += 4) for (let x = 1; x < T; x += 4) { const i = ((y0 + y) * n + x0 + x) * 2; s += a[i] + a[i + 1]; }
    return s / (T * T / 16);
  }

  private stat(f: number): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.statFbo); gl.viewport(0, 0, this.per * 2, this.per);
    this.pStat.use().tex('uS', 0, this.water.state[0].tex, gl.TEXTURE_2D_ARRAY).tex('uSurf', 1, this.land.surf.tex, gl.TEXTURE_CUBE_MAP).tex('uLife', 2, this.land.life.tex, gl.TEXTURE_CUBE_MAP).i('uF', f);
    this.tri.draw();
  }

  /** True while water moves or rock glows on that face (a few frames late). */
  readonly busy = [true, true, true, true, true, true];
  readonly hot = [false, false, false, false, false, false]; // rock glows there

  private sum(): void {
    const per = this.per, cell = ((2 * R) / (this.land.n >> 1)) ** 2, t = { water: 0, forest: 0, lights: 0, land: 0, burning: 0 };
    for (const s of this.faceStats) for (let y = 0; y < per; y++) for (let x = 0; x < per; x++) {
      const i = (y * per * 2 + x) * 4, j = i + per * 4;
      t.water += s[i]; t.forest += s[i + 1]; t.lights += s[i + 2]; t.land += s[i + 3]; t.burning += s[j + 1];
    }
    this.stats.water = t.water * cell; this.stats.forest = t.forest * cell; this.stats.lights = t.lights * cell; this.stats.land = t.land * cell; this.stats.burning = t.burning;
  }

  private tilesNear(d: Vec3, metres: number, out: Set<number>): void {
    const per = this.per;
    for (const r of capRects(d, metres, this.land.n, 1)) {
      for (let y = Math.floor(r.y / T); y <= Math.floor((r.y + r.h - 1) / T); y++) for (let x = Math.floor(r.x / T); x <= Math.floor((r.x + r.w - 1) / T); x++) out.add(r.face * per * per + y * per + x);
    }
  }

  /** Ask for this frame's tiles (after surf is final for the frame). */
  request(time: number, near: Array<[Vec3, number]>, lean?: { first: number; restless: boolean }): void {
    this.now = time;
    // A weak graphics chip is asked less often (every answer also makes the page wait for the graphics process), and adds up a face only now and then.
    if (lean && (this.frame + 1) % (lean.restless || this.stale.size ? 2 : 4)) { this.frame++; return; }
    const gl = this.gl, buf = this.pool.shift();
    this.frame++;
    if (!buf) return;
    const want = new Set<number>();
    for (const [d, m] of near) this.tilesNear(d, m, want);
    for (const k of this.stale) { if (want.size >= MAX_TILES) break; want.add(k); }
    const tiles = [...want].slice(0, MAX_TILES);
    for (const k of tiles) this.stale.delete(k);
    const n = (this.asked = this.asked + 1), face = !lean ? this.frame % 6 : n % 2 ? -1 : n % 4 ? lean.first : (n >> 2) % 6;
    if (face >= 0) this.stat(face); else { gl.bindFramebuffer(gl.FRAMEBUFFER, this.statFbo); if (!tiles.length) { this.pool.push(buf); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return; } }
    const p = this.pTiles.use().tex('uSurf', 0, this.land.surf.tex, gl.TEXTURE_CUBE_MAP), bands = Math.ceil(tiles.length / 8), rows = T * (1 + bands);
    if (bands) {
      for (let i = 0; i < bands * 8; i++) p.i(`uTile[${i}]`, tiles[i] ?? -1);
      gl.viewport(0, T, W, T * bands); this.tri.draw();
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
    gl.readPixels(0, 0, W, rows, gl.RGBA, gl.FLOAT, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.queue.push({ buf, sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!, frame: this.frame, time, tiles, face, rows });
  }

  /** Take in whatever has arrived. Only a caller that never yields (test loops) makes this wait. */
  poll(): void {
    const gl = this.gl;
    while (this.queue.length) {
      const p = this.queue[0];
      // A film (?seed=) takes every answer exactly two frames later, even if it has to wait: the same input then gives the same pictures.
      if (seeded ? this.frame - p.frame < 2 : gl.getSyncParameter(p.sync, gl.SYNC_STATUS) !== gl.SIGNALED && this.frame - p.frame < SLOTS - 1) return;
      this.queue.shift();
      gl.deleteSync(p.sync);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, p.buf);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.staging, 0, W * p.rows * 4);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.pool.push(p.buf);
      this.take(p);
    }
  }

  private asked = 0;
  private take(p: Pending): void {
    const n = this.land.n, per = this.per, s = this.staging, own = this.faceStats[Math.max(0, p.face)];
    if (p.face >= 0) {
      for (let y = 0; y < per; y++) own.set(s.subarray(y * W * 4, y * W * 4 + per * 8), y * per * 8);
      let move = 0, hot = 0;
      for (let y = 0; y < per; y++) for (let x = per; x < per * 2; x++) { const i = (y * per * 2 + x) * 4; move = Math.max(move, own[i + 2]); hot = Math.max(hot, own[i + 3]); }
      this.busy[p.face] = move > 2e-4 || hot > 0.01; this.hot[p.face] = hot > 0.01;
      this.sum();
    }
    p.tiles.forEach((k, q) => {
      const f = Math.floor(k / (per * per)), r = k % (per * per), x0 = (r % per) * T, y0 = Math.floor(r / per) * T, a = this.data[f], was = this.live.get(k);
      const vel = was?.vel ?? new Float32Array(T * T * 2), dt = was ? p.time - was.t : 0, fresh = dt > 0 && dt < 0.4;
      let mean = 0, v = 0;
      for (let y = 0; y < T; y++) {
        let j = ((y0 + y) * n + x0) * 2, i = ((T * (1 + (q >> 3)) + y) * W + (q & 7) * (T / 2)) * 4;
        for (let x = 0; x < T; x++, i += 2, j += 2, v += 2) {
          const h = s[i], w = Math.max(0, s[i + 1]);
          if (fresh) { vel[v] = (h - a[j]) / dt; vel[v + 1] = (w - a[j + 1]) / dt; } else { vel[v] = 0; vel[v + 1] = 0; }
          a[j] = h; a[j + 1] = w; mean += h + w;
        }
      }
      this.live.set(k, { t: p.time, vel });
      this.seen[k] = mean / (T * T);
    });
    if (this.live.size > 160) for (const [k, v] of this.live) if (this.now - v.t > 1) this.live.delete(k);
    if (p.face < 0) return;
    for (let y = 0; y < per; y++) for (let x = 0; x < per; x++) {
      const k = p.face * per * per + y * per + x;
      if (Math.abs(own[(y * per * 2 + per + x) * 4] - this.seen[k]) > 0.03) this.stale.add(k);
    }
  }

  /** Everything inside the cap changed (an edit): read it again soon. */
  touch(d: Vec3, metres: number): void { this.tilesNear(d, metres, this.stale); }

  /** Height and depth as linear filtering on the GPU sees them; ahead = carry moving ground forward to the present. */
  at(d: Vec3, ahead = false): [number, number] {
    const n = this.land.n, [f, u, v] = cubeUv(d), x = Math.min(n - 1.001, Math.max(0, u * n - 0.5)), y = Math.min(n - 1.001, Math.max(0, v * n - 0.5));
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, a = this.data[f], q = (j * n + i) * 2, w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
    let h = a[q] * w00 + a[q + 2] * w10 + a[q + n * 2] * w01 + a[q + n * 2 + 2] * w11;
    let w = a[q + 1] * w00 + a[q + 3] * w10 + a[q + n * 2 + 1] * w01 + a[q + n * 2 + 3] * w11;
    if (ahead) {
      const per = this.per, l = this.live.get(f * per * per + Math.floor(j / T) * per + Math.floor(i / T));
      if (l && this.now - l.t < 0.25) {
        const k = ((j % T) * T + (i % T)) * 2, dt = this.now - l.t, c = (s: number): number => Math.max(-0.5, Math.min(0.5, s * dt));
        h += c(l.vel[k]); w = Math.max(0, w + c(l.vel[k + 1]));
      }
    }
    return [h, w];
  }

  ground(dir: Vec3): Ground {
    const d = norm(dir), t = norm(cross(Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], d)), b = cross(d, t), e = 0.6 / R;
    const [h, water] = this.at(d, true);
    const p = (o: Vec3): Vec3 => { const q = norm(add(d, o)); return mul(q, R + this.at(q)[0]); };
    let n = norm(cross(sub(p(mul(t, e)), p(mul(t, -e))), sub(p(mul(b, e)), p(mul(b, -e)))));
    if (dot(n, d) < 0) n = mul(n, -1);
    return { h, water, normal: n };
  }

  raycast(o: Vec3, d: Vec3): { pos: Vec3; dist: number; water: boolean } | null {
    // Skip the empty space outside the highest peaks.
    const top = R + 74, b = dot(o, d), c = dot(o, o) - top * top;
    let t = 0;
    if (c > 0) { const q = b * b - c; if (q < 0 || b > 0) return null; t = Math.max(0, -b - Math.sqrt(q)); }
    let prev = t, gapWas = 1e9;
    for (let i = 0; i < 500; i++) {
      const p = mad(o, d, t), r = len(p), [h, w] = this.at(mul(p, 1 / r)), gap = r - (R + h + w);
      if (gap < 0.03) {
        let lo = prev, hi = t;
        if (gapWas < 1e9) for (let k = 0; k < 10; k++) { const m = (lo + hi) / 2, q = mad(o, d, m), l = len(q), [a, z] = this.at(mul(q, 1 / l)); if (l - (R + a + z) < 0.02) hi = m; else lo = m; }
        const q = mad(o, d, hi), l = len(q);
        return { pos: q, dist: hi, water: this.at(mul(q, 1 / l))[1] > 0.05 };
      }
      if (r > top + 1 && dot(p, d) > 0) return null;
      prev = t; gapWas = gap;
      t += Math.max(0.04 + t * 0.0004, gap * 0.45);
      if (t > 6000) return null;
    }
    return null;
  }
}
