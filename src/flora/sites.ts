/**
 * One possible tree per planet-grid cell (128 x 128 x 6). A small GPU simulation gives every site a memory the contract's textures do not have:
 * sprouting, growing, burning, charring, being thrown over by the shock front, rotting away. The CPU gets a compact copy a few frames later
 * (culling, collision, wildlife, villages).
 */
import { type Frame, R } from '../contracts';
import { Fullscreen, FULLSCREEN_VS, type GL, whenReady } from '../gl/gl';
import { clamp, dot, norm, type Vec3 } from '../math';
import { FIELD_GLSL, type Field } from './field';
import { basis as basisAt, gridDir, gridOf, hashU, seen, Shader, Stream } from './kit';
import type { Mask } from './mask';
import type { Heights } from './patches';

export const SN = 128, SITES = SN * SN * 6;
export const TILE = 8, TN = SN / TILE, TILES = TN * TN * 6;
export const SITE_SALT = 0x51ed270b;
export const FALLEN = 64, CHARRED = 128; // flags in `code`

/** For vertex shaders: identity and place of a site, from its id alone. */
export const SITE_GLSL = `
#define SN ${SN}
struct Site { vec3 d; vec4 r; vec4 s0; vec4 s1; };
uniform highp sampler2D uS0, uS1;
vec3 siteDir(uint id, vec4 r) { int i = int(id) % SN, k = int(id) / SN, j = k % SN; return gridDir(k / SN, vec2(i, j) + 0.08 + 0.84 * r.xy, float(SN)); }
Site siteAt(uint id) {
  Site o; o.r = h4(id ^ ${SITE_SALT}u); o.d = siteDir(id, o.r); int i = int(id) % SN, k = int(id) / SN; ivec2 px = ivec2(k / SN * SN + i, k % SN);
  o.s0 = texelFetch(uS0, px, 0); o.s1 = texelFetch(uS1, px, 0); return o;
}`;

/** One program per output: Direct3D compiles a shader with two outputs a second time at its first use, and the page waits for that. */
const STEP_FS = (part: number): string => `#version 300 es
precision highp float; precision highp int; out vec4 o;
${FIELD_GLSL}${SITE_GLSL}
uniform float uDt, uFront0; uniform int uInit; uniform highp samplerCube uMask; uniform vec4 uBoost[4], uMend[2]; uniform vec4 uBoostP, uBoostF; uniform vec2 uMendP; // where life is being given: direction, cos of the radius; how much; 1 = brings a wood of its own (a seed), 0 = only hurries what the land bears
/** 1 + kind * 4 + variant. Kinds: 0 shore, 1 meadow, 2 forest, 3 high slopes. */
float choose(vec3 p, vec4 s, vec4 l, vec4 r, vec4 q) {
  vec4 n = textureLod(uNoise, p / 120.0, 0.0); float h = s.r + (n.r - 0.5) * 9.0 + (q.x - 0.5) * 3.0;
  float kind = s.r + (n.r - 0.5) * 4.0 + (q.x - 0.5) * 1.6 < 3.7 ? 0.0 : h > 25.0 + (n.g - 0.5) * 8.0 ? 3.0 : q.y < mix(0.9, 0.06, smoothstep(0.25, 0.75, l.r + (n.b - 0.5) * 0.6)) ? 1.0 : 2.0;
  if (kind == 2.0 && q.z < smoothstep(14.0, 25.0, h) * 0.6) kind = 3.0;
  return 1.0 + kind * 4.0 + floor(q.w * 2.999);
}
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy); int f = px.x / SN; uint id = uint((f * SN + px.y) * SN + px.x - f * SN);
  Site t = siteAt(id); vec4 q = h4(id ^ 0x2f6b1d3fu), s; vec3 n = surfNormal(t.d, 1.2, s); vec4 l = textureLod(uLifeV, t.d, 0.0);
  // s0: growth, char, fall angle, fall speed.  s1: code + decay, fall direction, ember, last ash
  float g = t.s0.x, ch = t.s0.y, th = t.s0.z, om = t.s0.w, code = floor(t.s1.x), rot = fract(t.s1.x) / 0.99, way = t.s1.y, ember = t.s1.z, ash0 = t.s1.w;
  float gift = 0.0, sown = 0.0; for (int i = 0; i < 4; i++) { float b = uBoostP[i] * smoothstep(uBoost[i].w, mix(uBoost[i].w, 1.0, 0.3), dot(t.d, uBoost[i].xyz)); gift = max(gift, b); sown = max(sown, b * uBoostF[i]); }
  vec4 s2; float slope = dot(n, t.d), wide = dot(surfNormal(t.d, 3.2, s2), t.d), lr = max(l.r, sown * 0.75), need = 0.05 + 0.85 * t.r.z, want = step(need, lr) * clamp(0.3 + (lr - need) / 0.22, 0.0, 1.0);
  bool room = s.g < 0.35 && min(slope, wide) > 0.8 && s.b < 0.05 && textureLod(uMask, t.d, 0.0).g < 0.4; // no trees on bare rock faces
  if (uInit == 1) { g = room ? want : 0.0; code = g > 0.0 ? choose(t.d * PR, s, l, t.r, q) : 0.0; o = ${part ? 'vec4(code, 0.0, 0.0, l.a)' : 'vec4(g, 0.0, 0.0, 0.0)'}; return; }
  float rise = (l.a - ash0) / max(uDt, 1e-3), mend = max(uMendP.x * step(uMend[0].w, dot(t.d, uMend[0].xyz)), uMendP.y * step(uMend[1].w, dot(t.d, uMend[1].xyz)));
  if (code < 0.5) {
    ch = th = om = rot = ember = 0.0; g = min(0.0, g + uDt * (1.0 + 12.0 * gift)); // below zero: seconds until something may sprout where a tree was torn out
    if (mend > 0.0 && way < -0.5 && s.g < 0.6 && s.b < 0.3) { code = -way; way = 0.0; g = 0.03; ember = -1.0; } // an empty site remembers what stood there (way = -code): time turns back
    else if (g >= 0.0 && room && want > 0.0 && l.a < 0.55) { code = choose(t.d * PR, s, vec4(lr, l.gba), t.r, q); g = 0.01; way = 0.0; }
  } else if (mend > 0.0 && s.g < 1.2) { // the fallen stand up again, the black turn green, seedlings shoot up to what they were
    ember = -1.0; ch = max(0.0, ch - uDt * 1.5); rot = max(0.0, rot - uDt * 1.2); om = 0.0; if (th > 0.0) th = max(0.0, th - uDt * (0.25 + 2.2 * min(1.0, th)));
    float full = max(want, 0.62 + 0.3 * q.x); if (th < 0.5) g += clamp(full - g, 0.0, uDt * (0.55 + 0.6 * q.y));
  } else {
    bool fire = s.b > 0.2 || (rise > 0.03 && l.a > 0.08);
    if (ember < 0.0 && !fire) { ember = min(0.0, ember + uDt / 150.0); want = max(want, g); } // mended: it stays while the land around comes back to life
    else ember = clamp(max(ember, 0.0) + uDt * (fire ? 1.1 : -0.16 - 0.2 * q.x), 0.0, 1.0);
    if (ember > 0.35) ch = min(1.0, ch + uDt * 0.22 * ember);
    bool dead = ch > 0.5 || th > 1.0;
    if (!dead) {
      g += want > g ? min(want - g, uDt * mix((0.05 + 0.1 * q.y) * (0.6 + g * 2.0), 0.45 + 0.75 * q.y, gift)) : -min(g - want, uDt * (s.g > 1.2 ? 0.25 : 0.035));
      if (g <= 0.004) { way = -code; code = 0.0; g = 0.0; }
    } else { rot += uDt / (26.0 + 40.0 * q.z) * (s.g > 1.0 ? 3.0 : 1.0); if (rot >= 1.0) { way = -code; code = 0.0; g = 0.0; } }
    // Thrown over when the front passes: hard hits uproot, the rest only sway (vertex shader).
    float c = dot(t.d, uBlast.xyz), dist = PR * acos(clamp(c, -1.0, 1.0));
    if (uBlastK.x > 0.0 && code > 0.5 && th < 0.02 && dist >= uFront0 && dist < uBlast.w && uBlastK.x * (1.15 - 0.35 * g) > 0.34 + 0.75 * q.x) {
      vec3 T, B, a = normalize(t.d * c - uBlast.xyz + 1e-5); basis(t.d, T, B); way = atan(dot(a, B), dot(a, T)) + (q.y - 0.5) * 0.5; om = 0.9 + 1.4 * uBlastK.x; th = 0.03;
    }
    // Stripped ground lets go of its trees; lava eats them.
    if (th < 0.02 && !dead && code > 0.5 && abs(ember) < 0.02 && l.a < 0.15 && lr < need - 0.12 && s.g < 0.6 && q.w < uDt * 1.4 + step(0.9, s.b)) { vec3 T, B; basis(t.d, T, B); way = q.y * 6.2832; om = 0.45; th = 0.03; }
    if (s.b > 0.9 && code > 0.5) { ch = min(1.0, ch + uDt * 0.8); rot += uDt * 0.14; if (rot >= 1.0) { way = -code; code = 0.0; g = -20.0; } }
    if (slope < 0.55 && th < 0.02 && s.b < 1.0 && code > 0.5) { vec3 T, B; basis(t.d, T, B); way = atan(dot(n, B), dot(n, T)); om = 0.5; th = 0.03; }
    if (th > 0.0 && code > 0.5) {
      float stop = 1.46 + 0.1 * q.z; om += uDt * 2.6 * sin(th); th += om * uDt;
      if (th > stop) { th = stop; om = om > 0.5 ? -om * 0.22 : 0.0; }
    }
  }
  o = ${part ? 'vec4(code + min(rot, 0.999) * 0.99, way, ember, l.a)' : 'vec4(g, ch, th, om)'};
}`;

const OUT_FS = (part: number): string => `#version 300 es
precision highp float; precision highp int; out vec4 o;
${FIELD_GLSL}${SITE_GLSL}
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy); int f = px.x / SN; uint id = uint((f * SN + px.y) * SN + px.x - f * SN);
  Site t = siteAt(id); vec4 s = textureLod(uSurfV, t.d, 0.0), l = textureLod(uLifeV, t.d, 0.0);
${part ? '  o = vec4(l.rgb, max(l.a, min(1.0, s.b)));' : `  float code = floor(t.s1.x) + (t.s0.z > 1.0 ? ${FALLEN}.0 : 0.0) + (t.s0.y > 0.5 ? ${CHARRED}.0 : 0.0);
  o = vec4(t.s1.x >= 1.0 ? max(t.s0.x, 0.004) : 0.0, code / 255.0, clamp((s.r + 50.0) / 127.5, 0.0, 1.0), clamp(s.g / 25.5, 0.0, 1.0));`}
}`;

interface Pending { sync: WebGLSync; face: number }

export class Sites implements Heights {
  readonly n = SN;
  readonly h = new Float32Array(SITES); // ground height, m above R (0.5 m steps)
  readonly dir = new Float32Array(SITES * 3);
  readonly grow = new Uint8Array(SITES); // 0 = nothing here
  readonly code = new Uint8Array(SITES);
  readonly water = new Uint8Array(SITES); // depth in 0.1 m steps
  readonly life = new Uint8Array(SITES * 4); // forest, moisture, settlement, ash or heat
  /** Living sites per tile: ids[tile * 64 ...+ count]. Bounding sphere per tile: x y z r. */
  readonly count = new Uint8Array(TILES); readonly ids = new Uint32Array(TILES * TILE * TILE); readonly ball = new Float32Array(TILES * 4);
  /** Bumped whenever a face has been refreshed; `ready` once everything arrived for the first time. */
  version = 0; ready = false;
  s0: WebGLTexture; s1: WebGLTexture;
  private tex: WebGLTexture[] = []; private fbo: WebGLFramebuffer[][] = []; private outFbo: WebGLFramebuffer[]; private pbo: WebGLBuffer[]; // one per picture: the browser copies a buffer ahead only while it is written once
  private step: Shader[]; private out: Shader[]; private tri: Fullscreen; private flip = 0; private face = 0; private pend: Pending | null = null; private front0 = 0;
  private bytes = new Uint8Array(SN * SN * 8);
  private torn: number[] = []; private gone = new Map<number, number>(); private clock = 0; private holeProg: Shader; private holeStream: Stream; private holeVao: WebGLVertexArrayObject; private gifts: Array<{ dir: Vec3; r: number; p: number; wood: number }> = [];

  constructor(private gl: GL, private field: Field, private mask: Mask) {
    this.tri = new Fullscreen(gl);
    const make = (fmt: number): WebGLTexture => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, SN * 6, SN);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return t;
    };
    const target = (t: WebGLTexture): WebGLFramebuffer => { const fb = gl.createFramebuffer()!; gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); return fb; };
    for (let i = 0; i < 2; i++) { this.tex.push(make(gl.RGBA32F), make(gl.RGBA32F)); this.fbo.push([target(this.tex[i * 2]), target(this.tex[i * 2 + 1])]); }
    this.outFbo = [target(make(gl.RGBA8)), target(make(gl.RGBA8))];
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    [this.s0, this.s1] = this.tex;
    this.pbo = [0, 1].map(() => { const b = gl.createBuffer()!; gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b); gl.bufferData(gl.PIXEL_PACK_BUFFER, SN * SN * 4, gl.STREAM_READ); return b; }); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.step = [0, 1].map((k) => new Shader(gl, FULLSCREEN_VS, STEP_FS(k), `flora.sites${k}`));
    this.out = [0, 1].map((k) => new Shader(gl, FULLSCREEN_VS, OUT_FS(k), `flora.sites.out${k}`));
    // Empties single sites: one point each, written straight into the state textures.
    this.holeProg = new Shader(gl, `#version 300 es
precision highp float; layout(location=0) in uint a; flat out float vWas; void main() { int id = int(a & 0xffffffu), i = id % ${SN}, k = id / ${SN}; gl_Position = vec4((vec2(k / ${SN} * ${SN} + i, k % ${SN}) + 0.5) / vec2(${SN * 6}.0, ${SN}.0) * 2.0 - 1.0, 0.0, 1.0); gl_PointSize = 1.0; vWas = float(a >> 24u); }`, `#version 300 es
precision highp float; uniform float uRest; flat in float vWas; out vec4 o; void main() { o = uRest < 0.0 ? vec4(uRest, 0.0, 0.0, 0.0) : vec4(0.0, -vWas, 0.0, 0.0); }`, 'flora.sites.hole');
    this.holeStream = new Stream(gl); this.holeVao = gl.createVertexArray()!; gl.bindVertexArray(this.holeVao); gl.bindBuffer(gl.ARRAY_BUFFER, this.holeStream.buf); gl.enableVertexAttribArray(0); gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 4, 0); gl.bindVertexArray(null);
    whenReady(() => { for (let id = 0; id < SITES; id++) {
      const s = (id ^ SITE_SALT) >>> 0, a = hashU(s), i = id % SN, k = (id - i) / SN, j = k % SN, d = gridDir((k - j) / SN, i + 0.08 + (0.84 * (a & 0xffff)) / 65535, j + 0.08 + (0.84 * (a >>> 16)) / 65535, SN);
      this.dir[id * 3] = d[0]; this.dir[id * 3 + 1] = d[1]; this.dir[id * 3 + 2] = d[2];
    } });
  }
  private pass(ps: Shader[], fb: WebGLFramebuffer[], f: Frame, dt = f.dt, front0 = this.front0): void {
    const gl = this.gl;
    ps.forEach((p, part) => {
    p.use(); this.field.bind(p, f); this.bindState(p); p.tex('uMask', 6, this.mask.tex, gl.TEXTURE_CUBE_MAP);
    p.f('uDt', dt).f('uFront0', front0).i('uInit', this.ready ? 0 : 1);
    const b = new Float32Array(16), k = [0, 0, 0, 0], w = [0, 0, 0, 0]; this.gifts.slice(0, 4).forEach((g, i) => { b.set([...g.dir, Math.cos(g.r / R)], i * 4); k[i] = Math.min(1, g.p); w[i] = g.wood; }); const m = new Float32Array(8), on = [0, 0]; this.mends.forEach((g, i) => { m.set([...g.dir, Math.cos(Math.min(3, g.r / R))], i * 4); on[i] = g.end > f.time ? 1 : 0; }); p.v4s('uMend', m).f('uMendP', on[0], on[1]); p.v4s('uBoost', b).f('uBoostP', k[0], k[1], k[2], k[3]).f('uBoostF', w[0], w[1], w[2], w[3]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb[part]); gl.viewport(0, 0, SN * 6, SN);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    this.tri.draw();
    });
  }
  /** Plant everything afresh on the next update (after the clearings changed). */
  replant(): void { this.ready = false; }
  /** Units 4 and 5. */
  bindState(p: Shader): void { p.tex('uS0', 4, this.s0).tex('uS1', 5, this.s1); }

  /** Tear out every tree within `radius` m of a direction. They are gone at once; seedlings come back after half a minute if the soil still bears them. */
  uproot(dir: Vec3, radius: number, tall: (id: number) => number): Array<{ pos: Vec3; size: number }> {
    const out: Array<{ pos: Vec3; size: number }> = [], c = Math.cos(radius / R), [x0, y0, z0] = dir, l = Math.hypot(x0, y0, z0);
    for (let t = 0; t < TILES; t++) {
      if (!this.count[t]) continue;
      const b = t * 4, bl = Math.hypot(this.ball[b], this.ball[b + 1], this.ball[b + 2]), far = Math.acos(clamp((this.ball[b] * x0 + this.ball[b + 1] * y0 + this.ball[b + 2] * z0) / (bl * l), -1, 1)) * R;
      if (far > radius + this.ball[b + 3]) continue;
      let n = 0; const o = t * TILE * TILE;
      for (let i = 0; i < this.count[t]; i++) {
        const id = this.ids[o + i], x = this.dir[id * 3], y = this.dir[id * 3 + 1], z = this.dir[id * 3 + 2];
        if ((x * x0 + y * y0 + z * z0) / l < c) { this.ids[o + n++] = id; continue; }
        const r = R + this.h[id], size = tall(id); if (size > 0.6) out.push({ pos: [x * r, y * r, z * r], size });
        this.torn.push(id | ((this.code[id] & 63) << 24)); this.grow[id] = 0; this.code[id] = 0; this.gone.set(id, this.clock + 0.6);
      }
      this.count[t] = n;
    }
    return out;
  }
  private mends: Array<{ dir: Vec3; r: number; end: number }> = [];
  /** Time turns back within `radius` m (call it again while the ring grows): the fallen stand up, the burnt turn green, what was torn out returns. */
  mend(dir: Vec3, radius: number): void {
    const d = norm(dir), o = this.mends.find((m) => dot(m.dir, d) > 0.9999); if (o) { o.r = Math.max(o.r, radius); o.end = this.clock + 2.4; } else { if (this.mends.length > 1) this.mends.shift(); this.mends.push({ dir: d, r: radius, end: this.clock + 2.4 }); }
  }
  private dig(): void {
    const gl = this.gl, n = this.torn.length; if (!n) return;
    this.holeStream.set(new Uint32Array(this.torn), n); this.torn.length = 0;
    this.holeProg.use(); gl.viewport(0, 0, SN * 6, SN); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.bindVertexArray(this.holeVao);
    this.fbo[this.flip].forEach((fb, k) => { gl.bindFramebuffer(gl.FRAMEBUFFER, fb); this.holeProg.f('uRest', k ? 0 : -28); gl.drawArrays(gl.POINTS, 0, n); }); gl.bindVertexArray(null);
  }
  /** Where the visitor (seed) or a power (life) makes things grow right now: trees shoot up there in a second or two. */
  private give(f: Frame): void {
    for (const g of this.gifts) g.p -= f.dt * 0.4;
    this.gifts = this.gifts.filter((g) => g.p > 0);
    const put = (dir: Vec3, r: number, p: number, wood: number): void => { const o = this.gifts.find((g) => g.wood === wood && dot(g.dir, dir) > Math.cos((r * 0.4) / R)); if (o) { o.p = Math.max(o.p, p); o.r = Math.max(o.r, r); o.dir = dir; } else { if (this.gifts.length > 3) this.gifts.shift(); this.gifts.push({ dir, r, p, wood }); } };
    for (const o of f.omens) if (o.kind === 'life' && o.power > 0.02) put(norm(o.dir), o.radius, 1.1 * Math.min(1, o.power * 2), 0);
    if (f.using && f.aim && f.tool === 'seed') put(norm(f.aim), 15 * (1 + 1.6 * f.zoom), 1.2, 1);
  }

  private due = new Float64Array(6); private seen0 = new Float64Array(6); private hotTill = new Float64Array(6); private turn = 0; private rested = 0;
  /**
   * The same memory for a weak graphics chip: one face of the planet at a time, each with the seconds that have passed for it. Where something happens (a
   * gift, a mending, trees torn out, the front of a blast passing) the face has its turn in every frame, so that nothing answers late or falls in jerks.
   */
  private lean(f: Frame, torn: number[]): void {
    const gl = this.gl, B = this.field.front, dir = f.sim.blast?.dir, mine = gridOf(f.player.pos, 1)[0], hot = (d: Vec3, r: number, s: number): void => { for (const [i, j] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) { const t = basisAt(d), k = r / R; this.hotTill[gridOf(norm([d[0] + (t[0][0] * i + t[1][0] * j) * k, d[1] + (t[0][1] * i + t[1][1] * j) * k, d[2] + (t[0][2] * i + t[1][2] * j) * k]), 1)[0]] = f.time + s; } };
    for (let i = 0; i < 6; i++) { this.due[i] += f.dt; if (B < this.seen0[i]) this.seen0[i] = 0; }
    for (const g of this.gifts) hot(g.dir, g.r, 0.5);
    for (const m of this.mends) hot(m.dir, m.r, 0.5);
    for (const id of torn) this.hotTill[Math.floor(id / SN / SN)] = f.time + 0.3;
    if (dir && B > 0 && B < 260) hot(dir, Math.min(B, 130), 3.2);
    const busy = [mine, 0, 1, 2, 3, 4, 5].filter((i, n, a) => this.hotTill[i] > f.time && a.indexOf(i) === n), n = this.turn++, do2 = busy.length ? [busy[n % busy.length]] : n % 2 ? [] : [n % 4 ? mine : (this.rested = (this.rested + 1) % 6)];
    if (busy.length > 1) do2.push(busy[(n + 1) % busy.length]); else if (busy.length && n % 4 === 0) do2.push((this.rested = (this.rested + 1) % 6));
    for (const i of new Set(do2)) {
      gl.enable(gl.SCISSOR_TEST); gl.scissor(i * SN, 0, SN, SN);
      this.pass(this.step, this.fbo[1 - this.flip], f, Math.min(this.due[i], 0.4), this.seen0[i]); this.due[i] = 0; this.seen0[i] = B;
      gl.disable(gl.SCISSOR_TEST); gl.activeTexture(gl.TEXTURE0);
      for (let k = 0; k < 2; k++) { gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[1 - this.flip][k]); gl.bindTexture(gl.TEXTURE_2D, this.tex[this.flip * 2 + k]); gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, i * SN, 0, i * SN, 0, SN, SN); }
    }
    if (this.pend || (!busy.length && n % 6)) { this.arrive(); return; }
    // The copy for the processor: the busy face, or all in turn with the visitor's own in between.
    const pick = busy.length ? busy[(n >> 1) % busy.length] : n % 12 ? mine : (this.face = (this.face + 1) % 6);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(pick * SN, 0, SN, SN); this.pass(this.out, this.outFbo, f); gl.disable(gl.SCISSOR_TEST); this.ask(pick);
  }
  update(f: Frame): void {
    const gl = this.gl, torn = f.lean ? this.torn.slice() : [];
    this.clock = f.time; if (this.mends.length) this.mends = this.mends.filter((m) => m.end > f.time); this.give(f); this.dig();
    if (this.gone.size && f.index % 30 === 0) for (const [id, t] of this.gone) if (t < f.time) this.gone.delete(id);
    if (f.lean && this.ready) { this.lean(f, torn); this.front0 = this.field.front; gl.bindFramebuffer(gl.FRAMEBUFFER, null); return; }
    this.pass(this.step, this.fbo[1 - this.flip], f);
    this.flip = 1 - this.flip; this.s0 = this.tex[this.flip * 2]; this.s1 = this.tex[this.flip * 2 + 1];
    this.front0 = this.field.front;
    if (!this.ready) {
      this.pass(this.out, this.outFbo, f);
      for (let i = 0; i < 6; i++) {
        for (let k = 0; k < 2; k++) { gl.bindFramebuffer(gl.FRAMEBUFFER, this.outFbo[k]); gl.readPixels(i * SN, 0, SN, SN, gl.RGBA, gl.UNSIGNED_BYTE, this.bytes, k * SN * SN * 4); }
        this.take(i);
      }
      this.ready = true;
    } else if (this.pend) this.arrive(); else {
      // Faces in turn, but the one under the player every other time.
      const under = gridOf(f.player.pos, 1)[0], pick = f.index % 2 && under !== this.face ? under : (this.face = (this.face + 1) % 6);
      this.pass(this.out, this.outFbo, f); this.ask(pick);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  private ask(pick: number): void {
    const gl = this.gl;
    for (let k = 0; k < 2; k++) { gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo[k]); gl.bindFramebuffer(gl.FRAMEBUFFER, this.outFbo[k]); gl.readPixels(pick * SN, 0, SN, SN, gl.RGBA, gl.UNSIGNED_BYTE, 0); }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.pend = { sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!, face: pick };
    gl.flush();
  }
  private arrive(): void {
    const gl = this.gl;
    if (!this.pend || gl.getSyncParameter(this.pend.sync, gl.SYNC_STATUS) !== gl.SIGNALED) return;
    gl.deleteSync(this.pend.sync);
    this.pbo.forEach((b, k) => { gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.bytes, k * SN * SN * 4, SN * SN * 4); }); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.take(this.pend.face); this.pend = null;
  }
  private take(face: number): void {
    const b = this.bytes, half = SN * SN * 4, base = face * SN * SN;
    for (let i = 0; i < SN * SN; i++) {
      const o = i * 4, id = base + i;
      const late = this.gone.size > 0 && (this.gone.get(id) ?? -1) > this.clock; this.grow[id] = late ? 0 : b[o]; this.code[id] = late ? 0 : b[o + 1]; this.h[id] = b[o + 2] * 0.5 - 50; this.water[id] = b[o + 3];
      this.life[id * 4] = b[half + o]; this.life[id * 4 + 1] = b[half + o + 1]; this.life[id * 4 + 2] = b[half + o + 2]; this.life[id * 4 + 3] = b[half + o + 3];
    }
    for (let ty = 0; ty < TN; ty++) for (let tx = 0; tx < TN; tx++) {
      const t = (face * TN + ty) * TN + tx; let n = 0, lo = 1e9, hi = -1e9;
      for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
        const id = base + (ty * TILE + y) * SN + tx * TILE + x;
        if (this.grow[id]) { this.ids[t * TILE * TILE + n++] = id; lo = Math.min(lo, this.h[id]); hi = Math.max(hi, this.h[id]); }
      }
      this.count[t] = n;
      if (!n) continue;
      const d = gridDir(face, (tx + 0.5) * TILE, (ty + 0.5) * TILE, SN), r = R + (lo + hi) / 2 + 4;
      this.ball.set([d[0] * r, d[1] * r, d[2] * r, Math.hypot(((R * Math.PI) / 2 / TN) * 0.72, (hi - lo) / 2) + 7], t * 4);
    }
    this.version++;
  }
  /** Tiles that may be in view: calls fn(tile, distance from the eye to the tile's sphere surface). */
  visit(planes: Float32Array, eye: Vec3, horizon: boolean, fn: (tile: number, near: number) => void): void {
    const re = Math.hypot(...eye), limb = Math.acos(Math.min(1, R / re)), b = this.ball;
    for (let t = 0; t < TILES; t++) {
      if (!this.count[t]) continue;
      const x = b[t * 4], y = b[t * 4 + 1], z = b[t * 4 + 2], r = b[t * 4 + 3];
      if (!seen(planes, x, y, z, r)) continue;
      if (horizon) {
        const l = Math.hypot(x, y, z), c = (x * eye[0] + y * eye[1] + z * eye[2]) / (l * re);
        if (Math.acos(Math.min(1, Math.max(-1, c))) - r / l > limb + Math.acos(Math.min(1, R / (l + r)))) continue;
      }
      fn(t, Math.hypot(x - eye[0], y - eye[1], z - eye[2]) - r);
    }
  }
  /** Site index of a direction. */
  at(d: ArrayLike<number>): number {
    const [f, i, j] = gridOf(d, SN);
    return (f * SN + Math.min(SN - 1, Math.floor(j))) * SN + Math.min(SN - 1, Math.floor(i));
  }
}
