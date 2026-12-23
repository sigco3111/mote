/** Boulders: slopes, meadows, shores, high ground. The GPU settles which cells hold one, the CPU reads that back (drawing lists, collision). */
import { type Drawable, type Frame, R, type Renderer } from '../contracts';
import { Fullscreen, FULLSCREEN_VS, Target, whenReady, type GL } from '../gl/gl';
import { add, cross, dot, len, mad, mul, norm, sub, type Mat4, type Vec3 } from '../math';
import { MAT, type TexPair } from './bake';
import { FIELD_GLSL, type Field } from './field';
import { TURF_GLSL } from './grass';
import { frustum, gridDir, gridOf, hashU, Mesh, MESH_IN, MeshBuilder, rng, seen, Shader, Stream } from './kit';
import type { Mask } from './mask';

const N = 112, COUNT = N * N * 6, SALT = 0x19d3a7c5, SHAPES = 6, SIZES = [0.45, 2.6]; // cell about 4.2 m; radius range, m

const PLACE_GLSL = `
vec3 rockDir(uint id, vec4 r) { int i = int(id) % ${N}, k = int(id) / ${N}, j = k % ${N}; return gridDir(k / ${N}, vec2(i, j) + 0.1 + 0.8 * r.xy, ${N}.0); }
uint rockSeed(uint id) { return id ^ ${SALT}u; }`;

/** A boulder: rounded intersection of random half spaces, bedded and pitted. */
export function boulder(seed: number, sub0: number, flat: number, edge = 14): MeshBuilder {
  const r = rng(seed), planes: Array<[Vec3, number]> = [], m = new MeshBuilder();
  for (let i = 0; i < 15; i++) { const y = 1 - (2 * (i + 0.5)) / 15, a = i * 2.39996 + r() * 1.1, q = Math.sqrt(1 - y * y); planes.push([norm([Math.cos(a) * q + (r() - 0.5) * 0.5, y + (r() - 0.5) * 0.4, Math.sin(a) * q + (r() - 0.5) * 0.5]), 0.62 + 0.34 * r()]); }
  planes.push([norm([0.2 * (r() - 0.5), 1, 0.2 * (r() - 0.5)]), 0.5 + 0.25 * r()]);
  // Icosphere.
  const t = (1 + Math.sqrt(5)) / 2; let v: Vec3[] = ([[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]] as Vec3[]).map(norm);
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < sub0; s++) { const mid = new Map<number, number>(), nf: number[][] = [], h = (a: number, b: number): number => { const k = a < b ? a * 65536 + b : b * 65536 + a; let q = mid.get(k); if (q === undefined) { q = v.length; v.push(norm(add(v[a], v[b]))); mid.set(k, q); } return q; }; for (const [a, b, c] of f) { const x = h(a, b), y = h(b, c), z = h(c, a); nf.push([a, x, z], [b, y, x], [c, z, y], [x, y, z]); } f = nf; }
  const s1 = r() * 9, s2 = r() * 9, wave = (p: Vec3, k: number): number => Math.sin(p[0] * 3.1 * k + s1 + 1.7 * Math.sin(p[1] * 2.3 * k + s2)) * Math.sin(p[1] * 2.7 * k + s2 + 1.3 * Math.sin(p[2] * 2.9 * k)) * Math.sin(p[2] * 3.3 * k + s1 * 2 + 1.1 * Math.sin(p[0] * 2.2 * k));
  v = v.map((d) => { let e = 0; for (const [n, h] of planes) { const c = dot(d, n); if (c > 0.05) e += Math.pow(c / h, edge); } let q = Math.pow(e, -1 / edge); q *= 1 + 0.05 * wave(d, 1) + 0.025 * wave(d, 2.7) + 0.012 * wave(d, 6.1); const p = mul(d, q); p[1] *= flat; p[1] += 0.022 * Math.sin(p[1] * 17 + s1 + p[0]); return p; });
  for (const p of v) { m.A = [Math.min(1, 0.55 + 0.6 * Math.max(0, p[1] + 0.35)), 0, r(), 0]; m.vert(p, norm(p), 0, 0); }
  for (const [a, b, c] of f) m.tri(a, b, c);
  m.smooth();
  return m;
}

const VS = `#version 300 es
precision highp float; precision highp int; ${MESH_IN} layout(location=5) in uint aRock; uniform mat4 uVP; uniform vec2 uLod; out vec3 vP, vN, vO; out vec4 vA; flat out vec4 vB; out vec2 vFade;
${FIELD_GLSL}${PLACE_GLSL}
void main() {
  uint id = aRock & 0x1ffffu; vec4 r = h4(rockSeed(id)), q = h4(rockSeed(id) ^ 0x77a1u); float size = float((aRock >> 17u) & 255u) / 255.0 * ${SIZES[1]};
  vec3 up = rockDir(id, r), T, B; vec4 s; vec3 g = surfNormal(up, 1.3, s), ax = normalize(up + g * 1.4 + vec3(q.xyz - 0.5) * 0.35); basis(ax, T, B); float a = r.w * 6.2831853; vec3 X = T * cos(a) + B * sin(a), Z = cross(X, ax);
  vec3 o = aPos * vec3(1.0, 0.8 + 0.5 * q.w, 0.8 + 0.45 * q.z) * size, root = up * (PR + s.r); vP = root + X * o.x + ax * (o.y + size * (0.16 - 0.3 * q.y)) + Z * o.z; vN = normalize(X * aNrm.x + ax * aNrm.y + Z * aNrm.z); vO = o + vec3(r.zwx) * 17.0;
  vec4 l = textureLod(uLifeV, up, 0.0); vA = vec4(aA.x, aA.z, l.g * (1.0 - soilAt(up)), l.a); // no moss on what has just been turned over
  vB = vec4(s.r, s.g, q.x, s.b);
  float dist = distance(root, uEye); vFade = vec2(uLod.x > 0.0 ? smoothstep(uLod.x * 0.9, uLod.x * 1.1, dist) : 1.0, uLod.y > 0.0 ? smoothstep(uLod.y * 0.9, uLod.y * 1.1, dist) : 0.0);
  gl_Position = uVP * vec4(vP, 1.0);
}`;
const FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int; ${lit}
in vec3 vP, vN, vO; in vec4 vA; flat in vec4 vB; in vec2 vFade; uniform highp sampler2DArray uAtA, uAtB; uniform highp sampler3D uNoise; uniform float uJit; out vec4 o; float gc2(vec3 p) { return texture(uNoise, p).r; }
void main() {
  float dn = fract(52.9829189 * fract(dot(gl_FragCoord.xy + uJit, vec2(0.06711056, 0.00583715)))); if (dn >= vFade.x || dn < vFade.y) discard;
  vec3 N = normalize(vN), up = normalize(vP), w = pow(abs(N), vec3(4.0)); w /= w.x + w.y + w.z; vec3 q = vP / 1.7; const float K = ${MAT.rock}.0;
  vec4 a0 = texture(uAtA, vec3(q.yz, K)) * w.x + texture(uAtA, vec3(q.zx, K)) * w.y + texture(uAtA, vec3(q.xy, K)) * w.z, b0 = texture(uAtB, vec3(q.yz, K)) * w.x + texture(uAtB, vec3(q.zx, K)) * w.y + texture(uAtB, vec3(q.xy, K)) * w.z;
  vec2 t = b0.xy * 2.0 - 1.0; vec3 sg = sign(N), n = normalize(N + vec3(0.0, t.x, t.y) * w.x * sg.x + vec3(t.y, 0.0, t.x) * w.y * sg.y + vec3(t.x, t.y, 0.0) * w.z * sg.z);
  float n1 = gc2(vP * 0.23), n2 = texture(uNoise, vP * 0.9).g, bed = texture(uNoise, vec3(dot(vP, up) * 0.55 + n1 * 0.6, vB.z, 0.3)).g, flatn = dot(n, up), warm = smoothstep(0.80, 0.93, dot(up, vec3(-0.92, 0.0, -0.37)));
  vec3 a = mix(vec3(0.145, 0.135, 0.125), vec3(0.265, 0.245, 0.22), smoothstep(0.35, 0.65, bed)) * (0.45 + 1.1 * a0.a) * (0.85 + 0.3 * vB.z); a *= mix(vec3(1.0), vec3(1.95, 1.02, 0.58), warm);
  a = mix(a, vec3(0.36, 0.35, 0.27), smoothstep(0.6, 0.7, n2) * smoothstep(0.35, 0.6, a0.a) * 0.5); a = mix(a, vec3(0.42, 0.27, 0.07), smoothstep(0.66, 0.72, texture(uNoise, vP * 1.7 + 0.4).b) * 0.55 * (1.0 - warm)); // lichens
  float moss = smoothstep(0.46, 0.66, n2 * 0.5 + flatn * 0.32 + (vA.z - 0.5) * 0.5) * smoothstep(38.0, 26.0, vB.x) * smoothstep(1.6, 3.0, vB.x) * (1.0 - warm); a = mix(a, vec3(0.05, 0.08, 0.017) * (0.5 + a0.a), moss);
  float d = abs(up.y), line = mix(41.0, -6.0, smoothstep(0.79, 0.965, d)), snow = smoothstep(-3.0, 6.0, vB.x - line + (n1 - 0.5) * 12.0) * smoothstep(0.45, 0.72, flatn + 0.1 * n2); a = mix(a, vec3(0.8, 0.84, 0.9), snow);
  float h = length(vP) - ${R}.0, wet = smoothstep(0.55, 0.1, h) * step(vB.x, 1.5); a *= mix(1.0, 0.45, wet); a = mix(a, vec3(0.03), vA.w * 0.85);
  o = vec4(applyAir(litSurface(vP, n, a, mix(0.88, 0.4, wet), 0.0, vA.x * (0.55 + 0.45 * b0.w)), vP), 1.0);
}`;

export class Rocks implements Drawable {
  name = 'rocks';
  private meshes: Mesh[][] = []; private prog: Shader; private depth: Shader; private pick: Shader; private out: Target; private tri: Fullscreen; private stream: Stream; private list = new Uint32Array(COUNT); private planes = new Float32Array(24);
  private size = new Uint8Array(COUNT); private dir = new Float32Array(COUNT * 3); private h = new Float32Array(COUNT); private live = new Uint32Array(COUNT); private at = new Float32Array(COUNT * 4); private liveN = 0; private bytes = new Uint8Array(COUNT * 4); private pbo: WebGLBuffer; private sync: WebGLSync | null = null; private ready = false;
  constructor(private gl: GL, private r: Renderer, private field: Field, private atlas: TexPair, private mask: Mask) {
    for (let s = 0; s < SHAPES; s++) whenReady(() => { this.meshes[s] = [3, 2, 1].map((k) => new Mesh(gl, boulder(800 + s * 41, k, 0.62 + 0.4 * ((s * 0.37) % 1)))); });
    this.prog = new Shader(gl, VS, FS(r.litGlsl), 'rock'); this.depth = new Shader(gl, VS, '#version 300 es\nprecision mediump float; void main() {}', 'rock.depth'); this.stream = new Stream(gl); this.tri = new Fullscreen(gl); this.pbo = gl.createBuffer()!;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo); gl.bufferData(gl.PIXEL_PACK_BUFFER, COUNT * 4, gl.STREAM_READ); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.out = new Target(gl, N * 6, N); gl.bindTexture(gl.TEXTURE_2D, this.out.tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, N * 6, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    this.pick = new Shader(gl, FULLSCREEN_VS, `#version 300 es
precision highp float; precision highp int; uniform highp samplerCube uMask; out vec4 o; ${FIELD_GLSL}${TURF_GLSL}${PLACE_GLSL}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy); int f = p.x / ${N}; uint id = uint((f * ${N} + p.y) * ${N} + p.x - f * ${N}); vec4 r = h4(rockSeed(id)), q = h4(rockSeed(id) ^ 0x3311u); vec3 d = rockDir(id, r); vec4 s; vec3 n = surfNormal(d, 1.6, s); vec4 l = textureLod(uLifeV, d, 0.0), a = textureLod(uNoise, d * PR / 80.0, 0.0), b = textureLod(uNoise, d * PR / 27.0, 0.0);
  float slope = dot(n, d), drift = smoothstep(0.5, 0.62, a.g * 0.5 + b.r * 0.5);
  float w = smoothstep(0.92, 0.8, slope) * smoothstep(0.55, 0.7, slope) * (0.16 + 0.4 * drift) // talus on the slopes
    + smoothstep(18.0, 34.0, s.r) * 0.12 * smoothstep(0.6, 0.75, slope) // high ground
    + 0.05 * drift * smoothstep(1.5, 3.0, s.r) // strays in the meadows and woods
    + smoothstep(-1.2, -0.3, s.r) * smoothstep(1.6, 0.6, s.r) * drift * 0.42; // surf-washed shore stones
  vec4 s2; float foot = smoothstep(0.86, 0.72, dot(surfNormal(d, 7.0, s2), d)) * smoothstep(0.84, 0.93, slope) * step(1.5, s.r); w += foot * (0.18 + 0.4 * drift); // what has come down lies at the foot of the walls
  float big = pow(q.x, 3.2) * smoothstep(0.4, 0.62, b.g) * 1.4, size = mix(0.13, 1.0, clamp(max(big, foot * q.x * q.x * 0.8) + 0.1 * q.y, 0.0, 1.0)); vec4 m = textureLod(uMask, d, 0.0);
  float on = step(r.z, w) * step(m.g + m.r + m.b * 0.6, 0.3) * step(s.b, 0.4) * step(s.g, 1.6);
  for (int i = 0; i < 3; i++) if (uHitK[i].x > 0.0 && dot(d, uHit[i].xyz) > cos(1.12 * uHit[i].w / PR)) on = 0.0; // a meteor leaves none in its hole
  o = vec4(on * size, clamp((s.r + 50.0) / 127.5, 0.0, 1.0), 0.0, 1.0);
}`, 'rock.pick');
    whenReady(() => { for (let id = 0; id < COUNT; id++) { const a = hashU((id ^ SALT) >>> 0), i = id % N, k = (id - i) / N, j = k % N, d = gridDir((k - j) / N, i + 0.1 + (0.8 * (a & 0xffff)) / 65535, j + 0.1 + (0.8 * (a >>> 16)) / 65535, N); this.dir.set(d, id * 3); } });
  }
  /** First call reads back at once, later ones (every second or so) without waiting. */
  update(f: Frame): void {
    const gl = this.gl;
    if (this.sync) { if (gl.getSyncParameter(this.sync, gl.SYNC_STATUS) === gl.SIGNALED) { gl.deleteSync(this.sync); this.sync = null; gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.bytes); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); this.take(); } return; }
    if (this.ready && f.index % 50 !== 0) return;
    const p = this.pick.use(); this.field.bind(p, f); p.tex('uMask', 4, this.mask.tex, gl.TEXTURE_CUBE_MAP);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); this.out.bind(); this.tri.draw();
    if (!this.ready) { gl.readPixels(0, 0, N * 6, N, gl.RGBA, gl.UNSIGNED_BYTE, this.bytes); this.take(); this.ready = true; }
    else { gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo); gl.readPixels(0, 0, N * 6, N, gl.RGBA, gl.UNSIGNED_BYTE, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); this.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  private take(): void {
    this.liveN = 0;
    for (let y = 0; y < N; y++) for (let x = 0; x < N * 6; x++) { const o = (y * N * 6 + x) * 4, f = Math.floor(x / N), id = (f * N + y) * N + x - f * N; this.size[id] = this.bytes[o]; this.h[id] = this.bytes[o + 1] * 0.5 - 50; if (this.bytes[o]) { const k = this.liveN * 4, r = R + this.h[id]; this.at[k] = this.dir[id * 3] * r; this.at[k + 1] = this.dir[id * 3 + 1] * r; this.at[k + 2] = this.dir[id * 3 + 2] * r; this.at[k + 3] = r; this.live[this.liveN++] = id; } }
  }
  private draw(p: Shader, eye: Vec3, planes: Float32Array, shadow: number, z: number): void {
    const n = new Uint32Array(SHAPES * 3), bins: number[][] = Array.from({ length: SHAPES * 3 }, () => []), re = len(eye), gl = this.gl, at = this.at;
    for (let k = 0; k < this.liveN; k++) {
      const id = this.live[k], s = (this.size[id] / 255) * SIZES[1], x = at[k * 4], y = at[k * 4 + 1], w = at[k * 4 + 2], r = at[k * 4 + 3], a = x - eye[0], b = y - eye[1], c = w - eye[2], q = a * a + b * b + c * c, far = (shadow ? Math.min(shadow, 40 + s * 260) : 40 + s * 260) * z;
      if (q > far * far || !seen(planes, x, y, w, s * 1.4 + 1)) continue; const d = Math.sqrt(q) / z;
      if (!shadow && d > 60 && (x * eye[0] + y * eye[1] + w * eye[2]) / (r * re) < R / re - 0.24) continue;
      const lod = shadow ? 1 : d < 10 + s * 9 ? 0 : d < 26 + s * 26 ? 1 : 2; bins[(id % SHAPES) * 3 + lod].push((id | (this.size[id] << 17)) >>> 0);
    }
    let o = 0; bins.forEach((b, i) => { n[i] = b.length; this.list.set(b, o); o += b.length; }); if (!o) return;
    this.stream.set(this.list, o); p.f('uLod', 0, 0); o = 0;
    for (let i = 0; i < bins.length; i++) { if (n[i]) this.meshes[Math.floor(i / 3)][i % 3].instanceU(this.stream, o).draw(n[i]); o += n[i]; }
    gl.bindVertexArray(null);
  }
  opaque(f: Frame, vp: Mat4): void {
    const gl = this.gl, p = this.prog.use(); this.r.bindLit(p, f); this.field.bind(p, f);
    p.m4('uVP', vp).f('uJit', 5.588238 * (f.index % 64)).tex('uAtA', 6, this.atlas.a, gl.TEXTURE_2D_ARRAY).tex('uAtB', 7, this.atlas.b, gl.TEXTURE_2D_ARRAY); this.draw(p, f.cam.pos, frustum(f.viewProj, this.planes), 0, f.quality === 'low' ? 0.6 : 1);
  }
  shadow(f: Frame, lvp: Mat4): void { const p = this.depth.use(), span = 2 / Math.hypot(lvp[0], lvp[4], lvp[8]); this.field.bind(p, f); p.m4('uVP', lvp); frustum(lvp, this.planes); this.planes[19] += 200; this.draw(p, f.cam.pos, this.planes, span < 90 ? 60 : 160, 1); }
  /** Push a body off boulders taller than a step. */
  collide(pos: Vec3, radius: number): Vec3 {
    const [f, i, j] = gridOf(pos, N);
    for (let y = Math.floor(j) - 1; y <= j + 1; y++) for (let x = Math.floor(i) - 1; x <= i + 1; x++) {
      if (x < 0 || y < 0 || x >= N || y >= N) continue;
      const id = (f * N + y) * N + x, s = (this.size[id] / 255) * SIZES[1]; if (s < 0.42) continue;
      const d: Vec3 = [this.dir[id * 3], this.dir[id * 3 + 1], this.dir[id * 3 + 2]], c = mul(d, len(pos)), v = sub(pos, c), l = len(v), rr = s * 0.86 + radius; if (l >= rr || Math.abs(len(pos) - R - this.h[id]) > s + 1) continue;
      pos = mad(pos, l > 1e-3 ? mul(v, 1 / l) : norm(cross(d, [0.3, 0.9, 0.1])), rr - l);
    }
    return pos;
  }
}
