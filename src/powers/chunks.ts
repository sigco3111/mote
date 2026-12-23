/**
 * Pieces of the planet in the air: slabs of meadow with grass on top and roots hanging out below. They follow whatever flow the power gives
 * them, are drawn out long where space is, fall back, and break where they land.
 */
import { type Frame, R, type Renderer } from '../contracts';
import { Mesh, MESH_IN, MeshBuilder, rng, Shader, Stream } from '../flora/kit';
import { FULLSCREEN_VS, type GL } from '../gl/gl';
import { add, cross, dot, len, mad, mul, norm, sub, type Mat4, type Vec3 } from '../math';
import { GROUND_COLOR_GLSL } from '../world/ground';

export type Quat = [number, number, number, number];
export interface Chunk {
  pos: Vec3; vel: Vec3; q: Quat; spin: Vec3; // spin = axis * rad/s
  size: number; // radius of the slab, m
  home: Vec3; // direction it was torn from: the colour of its turf
  model: number; seed: number;
  pull: Vec3; stretch: number; // drawn out along this axis, 1 = not
  heat: number; // 0..1 glowing
  age: number; fade: number; // fade 1 = whole, 0 = crumbled away
  state: 'rise' | 'fall' | 'rest';
}

const MODELS = 5, MAX = 150, BODY = (7 * 44 + 44 + 13 * 44) * 6, SMALL = 1.8; // indices of the bare lump in every model; small pieces and all shadows do without roots and grass
/** Material codes in channel A.y: turf, earth, root, blade, bloom. */
const TURF = 0, EARTH = 0.25, ROOT = 0.5, BLADE = 0.75, BLOOM = 1;

export const qMul = (a: Quat, b: Quat): Quat => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
export const qAxis = (axis: Vec3, a: number): Quat => { const s = Math.sin(a / 2); return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(a / 2)]; };
/** Turns y into up, then around it by yaw. */
export function qUp(up: Vec3, yaw: number): Quat {
  const c = cross([0, 1, 0], up), w = 1 + up[1], l = Math.hypot(c[0], c[1], c[2], w), q: Quat = l < 1e-5 ? [1, 0, 0, 0] : [c[0] / l, c[1] / l, c[2] / l, w / l];
  return qMul(q, qAxis([0, 1, 0], yaw));
}
export function turn(q: Quat, spin: Vec3, dt: number): Quat {
  const l = len(spin); if (l < 1e-4) return q;
  const r = qMul(qAxis(mul(spin, 1 / l), l * dt), q), n = Math.hypot(...r);
  return [r[0] / n, r[1] / n, r[2] / n, r[3] / n];
}

/** A slab of ground, radius about 1, top at y = 0: turf, crumbling earth, roots. */
function slab(seed: number): MeshBuilder {
  const m = new MeshBuilder(), r = rng(900 + seed * 131), S = 44, TOP = 7, SIDE = 13, ph = [r() * 6.28, r() * 6.28, r() * 6.28, r() * 6.28], deep = 0.75 + 0.5 * r();
  const lump = Array.from({ length: 26 }, () => ({ a: r() * 6.283, s: r(), w: 0.10 + 0.17 * r(), d: 0.10 + 0.16 * r() }));
  const edge = (a: number): number => 1 + 0.15 * Math.sin(a * 2 + ph[0]) + 0.10 * Math.sin(a * 3 + ph[1]) + 0.07 * Math.sin(a * 7 + ph[2]) + 0.035 * Math.sin(a * 13 + ph[3]);
  const top = (x: number, z: number): number => 0.055 * Math.sin(x * 3.1 + ph[0]) * Math.cos(z * 2.7 + ph[1]) + 0.03 * Math.sin(x * 7.3 + ph[2]) * Math.sin(z * 6.1 + ph[3]);
  m.A = [1, TURF, 0, 0]; m.B = [r(), 0, 0, 0];
  for (let j = 0; j <= TOP; j++) for (let k = 0; k <= S; k++) {
    const t = j / TOP, a = (k / S) * 2 * Math.PI, q = t * edge(a), x = Math.cos(a) * q, z = Math.sin(a) * q;
    m.vert([x, top(x, z) * (1 - t ** 6) + 0.05 * (1 - t * t) - 0.04 * t ** 8, z], [0, 1, 0]);
  }
  for (let j = 0; j <= SIDE; j++) for (let k = 0; k <= S; k++) {
    const s = j / SIDE, a = (k / S) * 2 * Math.PI, e = edge(a); let w = 1 - 0.10 * s - 0.86 * s ** 2.3 + (s > 0 ? 0.03 * Math.sin(s * 21 + ph[1]) : 0);
    // Clumps of earth stand out of the broken face.
    for (const l of lump) { let da = Math.abs(((a - l.a + 9.4248) % 6.2832) - 3.1416); da *= w; const ds = (s - l.s) * 0.9, d = (da * da + ds * ds) / (l.w * l.w); if (d < 1) w += l.d * (1 - d) * (s < 0.04 ? 0 : 1); }
    const y = -0.045 - s * deep * (0.86 + 0.2 * Math.sin(a * 2 + ph[2]) + 0.10 * Math.sin(a * 5 + ph[0]));
    m.A = [s < 0.02 ? 0.35 : 0.62 + 0.38 * Math.min(1, s * 2.5), EARTH, s, 0];
    m.vert([Math.cos(a) * e * w * (s === 0 ? 0.985 : 1), y, Math.sin(a) * e * w * (s === 0 ? 0.985 : 1)], [0, 0, 0]);
  }
  const row = S + 1, base = (TOP + 1) * row;
  for (let j = 0; j < TOP; j++) for (let k = 0; k < S; k++) { const a = j * row + k; m.quad(a, a + 1, a + row + 1, a + row); }
  for (let k = 0; k < S; k++) { const a = TOP * row + k, b = base + k; m.quad(a, a + 1, b + 1, b); }
  for (let j = 0; j < SIDE; j++) for (let k = 0; k < S; k++) { const a = base + j * row + k; m.quad(a, a + 1, a + row + 1, a + row); }
  m.smooth();
  // Seams of the ring share their normals.
  for (let j = 0; j <= TOP + SIDE + 1; j++) { const a = j * row * 3, b = a + S * 3; for (let i = 0; i < 3; i++) { const n = m.nrm[a + i] + m.nrm[b + i]; m.nrm[a + i] = m.nrm[b + i] = n; } const l = Math.hypot(m.nrm[a], m.nrm[a + 1], m.nrm[a + 2]) || 1; for (let i = 0; i < 3; i++) m.nrm[a + i] = m.nrm[b + i] = m.nrm[a + i] / l; }
  // Roots hang from the broken face.
  for (let i = 0; i < 30; i++) {
    const a = r() * 6.283, s = 0.05 + 0.6 * r() ** 1.5, e = edge(a), w = (1 - 0.1 * s - 0.86 * s ** 2.3) * 0.97, L = (0.22 + 0.75 * r() ** 2) * (i < 7 ? 1.35 : 0.8), p0: Vec3 = [Math.cos(a) * e * w, -0.05 - s * deep, Math.sin(a) * e * w], out: Vec3 = [Math.cos(a), 0, Math.sin(a)], wob = r() * 6.28, r0 = (i < 7 ? 0.026 : 0.011) * (0.7 + 0.6 * r());
    const pts: Vec3[] = []; for (let k = 0; k <= 6; k++) { const t = k / 6; pts.push(add(p0, [out[0] * (0.16 * Math.sin(t * 2.6) - 0.07) * L * 1.6 + 0.05 * Math.sin(t * 7 + wob) * t, -L * t * (0.5 + 0.5 * t), out[2] * (0.16 * Math.sin(t * 2.6) - 0.07) * L * 1.6 + 0.05 * Math.cos(t * 6 + wob) * t])); }
    const b0 = m.count;
    for (let k = 0; k <= 6; k++) {
      const d = norm(sub(pts[Math.min(6, k + 1)], pts[Math.max(0, k - 1)])), x = norm(cross(d, [0.31, 0.2, 0.9])), y = cross(d, x), rad = r0 * (1 - k / 6.4);
      m.A = [0.55 + 0.4 * (k / 6), ROOT, 0, k / 6]; m.B = [r(), 0, 0, 0];
      for (let g = 0; g < 4; g++) { const w1 = (g / 4) * 6.283, n = add(mul(x, Math.cos(w1)), mul(y, Math.sin(w1))); m.vert(mad(pts[k], n, rad), n); }
    }
    for (let k = 0; k < 6; k++) for (let g = 0; g < 4; g++) m.quad(b0 + k * 4 + g, b0 + k * 4 + ((g + 1) % 4), b0 + (k + 1) * 4 + ((g + 1) % 4), b0 + (k + 1) * 4 + g);
  }
  // Grass, thick at the rim where it is seen against the sky; a few flowers.
  for (let i = 0; i < 620; i++) {
    const a = r() * 6.283, t = i < 330 ? 0.86 + 0.14 * r() : Math.sqrt(r()) * 0.9, q = t * edge(a), x = Math.cos(a) * q, z = Math.sin(a) * q, y = top(x, z) * (1 - t ** 6) + 0.05 * (1 - t * t) - 0.05, h = (0.10 + 0.13 * r()) * (i % 9 === 0 ? 1.5 : 1), w = 0.0075 + 0.006 * r();
    const f = r() * 6.283, lean = 0.25 + 0.5 * r(), o: Vec3 = [Math.cos(a) * t ** 3 * lean + (r() - 0.5) * 0.5, 0, Math.sin(a) * t ** 3 * lean + (r() - 0.5) * 0.5], sd: Vec3 = [Math.cos(f), 0, Math.sin(f)], b = m.count, n = norm([o[0] * 0.6, 1, o[2] * 0.6]);
    m.B = [r(), 0, 0, 0];
    for (const [v, k] of [[0, 1], [0.55, 0.8], [1, 0.12]] as const) { const c: Vec3 = [x + o[0] * h * v * v, y + h * v * (1 - 0.25 * v), z + o[2] * h * v * v]; m.A = [0.45 + 0.55 * v, BLADE, v, v * v]; m.vert(mad(c, sd, -w * k), n); m.vert(mad(c, sd, w * k), n); }
    m.quad(b, b + 1, b + 3, b + 2); m.quad(b + 2, b + 3, b + 5, b + 4);
    if (i % 21 === 0) { const c: Vec3 = [x + o[0] * h, y + h * 0.8, z + o[2] * h], s = 0.016 + 0.012 * r(), v = m.count; m.A = [1, BLOOM, r(), 1]; for (const [u, g] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) m.vert([c[0] + u * s, c[1] + 0.004, c[2] + g * s], [0, 1, 0]); m.quad(v, v + 1, v + 2, v + 3); }
  }
  return m;
}

const CHUNK_VS = `#version 300 es
precision highp float; precision highp int; precision highp samplerCube; ${MESH_IN}
layout(location=5) in vec4 i0; layout(location=6) in vec4 i1; layout(location=7) in vec4 i2; layout(location=8) in vec4 i3; layout(location=9) in vec4 i4;
uniform mat4 uVP; uniform samplerCube uSurfT, uLifeT; uniform float uT;
out vec3 vP, vN, vO; out vec4 vA; flat out vec4 vK; flat out vec3 vTurf;
${GROUND_COLOR_GLSL}
vec3 rot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
void main() {
  // i0 = place, size  i1 = attitude  i2 = axis it is drawn out along, how much  i3 = home, seed  i4 = heat, fade, -, -
  float mat = aA.y * 4.0, s = i0.w * (mat > 2.5 ? 1.0 : i4.y); vec3 q = aPos; if (mat > 1.5) q.xz += 0.06 * aA.w * vec2(sin(uT * 2.3 + i3.w * 9.0 + aPos.x * 4.0), cos(uT * 1.9 + aPos.z * 4.0));
  if (mat > 2.5) { float g = clamp(1.6 / i0.w, 0.22, 1.0); q.y = mix(q.y, q.y * g, 1.0) * i4.y; } // blades keep the size of grass on a big slab
  float little = smoothstep(3.2, 1.2, i0.w); if (mat > 1.5 && mat < 2.5) q *= 1.0 - 0.6 * little * aA.w; else if (mat > 2.5) q *= mix(vec3(1.0), vec3(0.93, 0.45, 0.93), little); // a clod is no spider
  vec3 p = rot(i1, q * s), n = rot(i1, aNrm.xyz), e = i2.xyz; float st = i2.w, th = 1.0 / sqrt(st), al = dot(p, e), na = dot(n, e);
  p = (p - e * al) * th + e * al * st; n = normalize((n - e * na) / th + e * na / st);
  vP = i0.xyz + p; vN = n; vO = aPos * i0.w + i3.w * 7.0; vA = aA; vK = vec4(i4.x, aB.x, i0.w, i4.y);
  vec4 l = textureLod(uLifeT, i3.xyz, 0.0); l.a = 0.0; l.g = max(l.g, 0.45); vTurf = groundColor(i3.xyz, textureLod(uSurfT, i3.xyz, 0.0), l);
  gl_Position = uVP * vec4(vP, 1.0);
}`;

export class Chunks {
  readonly list: Chunk[] = [];
  private readonly mesh: Mesh[] = [];
  readonly main: Shader;
  readonly depth: Shader;
  private readonly stream: Stream;
  private readonly data = new Float32Array(MAX * 20);
  private counts: number[] = [];

  constructor(private readonly gl: GL, private readonly r: Renderer, private readonly noise: WebGLTexture) {
    void FULLSCREEN_VS;
    this.stream = new Stream(gl);
    this.main = new Shader(gl, CHUNK_VS, `#version 300 es
precision highp float; precision highp int; ${r.litGlsl}
in vec3 vP, vN, vO; in vec4 vA; flat in vec4 vK; flat in vec3 vTurf; uniform sampler3D uNoise; uniform vec4 uHole; out vec4 o;
void main() {
  float m = vA.y * 4.0, own = vK.y; vec3 n = normalize(vN), v = normalize(uCam - vP); if (m > 2.5 && dot(n, v) < 0.0 && m > 3.5) n = -n;
  vec4 a = texture(uNoise, vO * 0.11), b = texture(uNoise, vO * 0.37 + 0.3), c = texture(uNoise, vO * 1.3 + 0.7); vec3 alb; float rough = 0.95, tr = 0.0, ao = vA.x;
  if (m < 0.5) { alb = vTurf * (0.55 + 0.7 * b.g + 0.35 * c.r); alb = mix(alb, vec3(0.13, 0.09, 0.055), smoothstep(0.60, 0.72, a.r) * 0.6); n = normalize(n + (vec3(b.g, b.a, c.g) - 0.5) * 0.9); ao *= 0.75; }
  else if (m < 1.5) {
    // Dark humus under the turf, then loam with stones, paler and rockier towards the bottom.
    float s = vA.z + (a.g - 0.5) * 0.25, stone = smoothstep(0.60, 0.68, b.r + (c.g - 0.5) * 0.1) * smoothstep(0.06, 0.2, s);
    alb = mix(vec3(0.060, 0.040, 0.025), vec3(0.185, 0.122, 0.074), smoothstep(0.02, 0.24, s)); alb = mix(alb, vec3(0.225, 0.185, 0.14), smoothstep(0.45, 0.95, s)); alb *= 0.62 + 0.75 * c.r * b.g * 2.0;
    alb = mix(alb, vec3(0.24, 0.225, 0.20) * (0.6 + 0.7 * c.r), stone * 0.85); n = normalize(n + (vec3(b.r, b.g, b.a) - 0.5) * 1.5 + (vec3(c.g, c.r, c.a) - 0.5) * 0.9); ao *= 0.45 + 0.75 * smoothstep(0.25, 0.65, b.r);
  } else if (m < 2.5) alb = mix(vec3(0.10, 0.072, 0.048), vec3(0.23, 0.17, 0.12), own) * (0.7 + 0.5 * b.g);
  else if (m < 3.5) { alb = vTurf * mix(vec3(0.8, 0.95, 0.7), vec3(1.55, 1.45, 1.1), vA.z * 0.7 + own * 0.3); tr = 0.65; n = normalize(n + v * 0.25); }
  else { alb = vA.z < 0.4 ? vec3(0.75, 0.13, 0.05) : vA.z < 0.7 ? vec3(0.8, 0.78, 0.7) : vec3(0.42, 0.25, 0.65); tr = 0.5; }
  vec3 col = litSurface(vP, n, alb, rough, tr, ao); float h = vK.x;
  // The burning disk overhead: its light wraps round the slab and catches every rim.
  if (uHole.w > 0.0) { vec3 l = uHole.xyz - vP; float d = length(l), k = dot(n, l) / d, rimmed = pow(1.0 - abs(dot(n, v)), 3.0); col += alb * vec3(1.0, 0.70, 0.46) * (max(0.0, k * 0.75 + 0.25) * 7.0 + rimmed * max(0.0, 0.5 + 0.5 * k) * 9.0 + 0.5) * (0.35 + 0.65 * ao) * uHole.w * 900.0 / (d * d + 500.0); }
  else if (uHole.w < 0.0) col *= mix(1.0, 1.0 / (1.0 + 4.0 * max(col.r, max(col.g, col.b))), -uHole.w); // right beside the burst they would be plain white
  if (h > 0.0) { float e = h * (0.10 + 1.25 * smoothstep(0.50, 0.68, b.r * 0.55 + c.r * 0.45)); // crust, and cracks that glow through it
    col = mix(col, col * 0.4, h * 0.5) + (vec3(1.0, 0.20, 0.035) * e * e + vec3(0.9, 0.55, 0.28) * e * e * e * e) * 7.0; }
  o = vec4(applyAir(col, vP), 0.15);
}`, 'chunk');
    this.depth = new Shader(gl, CHUNK_VS, '#version 300 es\nprecision mediump float; void main() {}', 'chunk.depth');
  }

  /** Models are grown one per call; true when all are there. */
  grow(): boolean {
    if (this.mesh.length < MODELS) this.mesh.push(new Mesh(this.gl, slab(this.mesh.length)));
    return this.mesh.length === MODELS;
  }
  get ready(): boolean { return this.mesh.length === MODELS; }

  add(c: Chunk): void { if (this.list.length >= MAX) this.list.shift(); c.model %= MODELS; this.list.push(c); }

  /** Pack the instances, sorted by model. Call once per frame after moving them. */
  upload(): void {
    const d = this.data; let o = 0; this.counts = [];
    for (let m = 0; m < this.mesh.length * 2; m++) {
      let n = 0;
      for (const c of this.list) if (c.model === m >> 1 && c.size < SMALL === (m % 2 === 1) && c.fade > 0) { d.set([...c.pos, c.size, ...c.q, ...c.pull, c.stretch, ...c.home, c.seed, c.heat, c.fade, 0, 0], o * 20); o++; n++; }
      this.counts.push(n);
    }
    if (o) this.stream.set(d, o * 20);
  }
  private run(p: Shader, f: Frame, vp: Mat4, bare: boolean): void {
    const gl = this.gl, cube = gl.TEXTURE_CUBE_MAP; let o = 0;
    p.m4('uVP', vp).f('uT', f.time).tex('uSurfT', 1, f.sim.state.surf, cube).tex('uLifeT', 2, f.sim.state.life, cube);
    this.counts.forEach((n, m) => { if (n) { const mesh = this.mesh[m >> 1]; mesh.instance(this.stream, [4, 4, 4, 4, 4], o); gl.bindVertexArray(mesh.vao); gl.drawElementsInstanced(gl.TRIANGLES, bare || m % 2 ? BODY : mesh.tris * 3, gl.UNSIGNED_INT, 0, n); } o += n; });
    gl.bindVertexArray(null);
  }
  opaque(f: Frame, vp: Mat4, hole: Vec3, glow: number): void {
    if (!this.list.length) return;
    const p = this.main.use(), gl = this.gl; this.r.bindLit(p, f); p.tex('uNoise', 0, this.noise, gl.TEXTURE_3D).f('uHole', hole[0], hole[1], hole[2], glow);
    gl.disable(gl.CULL_FACE); this.run(p, f, vp, false); gl.enable(gl.CULL_FACE);
  }
  shadow(f: Frame, lvp: Mat4): void {
    if (!this.list.length) return;
    this.gl.disable(this.gl.CULL_FACE); this.run(this.depth.use(), f, lvp, true); this.gl.enable(this.gl.CULL_FACE);
  }
}
export const up = (p: Vec3): Vec3 => norm(p);
export const height = (p: Vec3): number => len(p) - R;
export const flat = (v: Vec3, n: Vec3): Vec3 => mad(v, n, -dot(v, n));
