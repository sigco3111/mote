/**
 * The world tree. Every limb is a line of control points in a texture; the vertex shader wraps bark round the part that has grown so far,
 * so the tree really climbs out of the ground, twists, thickens and forks, and nothing has to be rebuilt while it does. No two are alike:
 * the skeleton is drawn anew for each one when it is planted (a few milliseconds).
 * Local space: y up, foot at the origin, metres; roots follow the real ground.
 */
import { type Frame, R, type Renderer } from '../contracts';
import { MAT, SPRIG, SPRIG0, type TexPair } from '../flora/bake';
import { rng, Shader } from '../flora/kit';
import type { GL } from '../gl/gl';
import { add, clamp, cross, dot, len, mad, mix3, mul, norm, rotate, sub, type Mat4, type Vec3 } from '../math';

const K = 14; // control points per limb
/** Metres from the foot to the last twig along the wood: the growing front runs from 0 to this. */
export const REACH = 98;
type Rand = () => number;
interface Limb { pts: Vec3[]; rad: number[]; from: number; len: number; level: number; phase: number }

export interface TreeLook { leaf: Vec3; leafB: Vec3; layers: number[]; glow: Vec3; petal: Vec3 }
const R0 = SPRIG0;
/** Green, in blossom, golden. */
export const LOOKS: TreeLook[] = [
  { leaf: [0.95, 1.05, 0.85], leafB: [1.45, 1.35, 0.75], layers: [R0 + SPRIG.roundMore, R0 + SPRIG.roundClump, R0 + SPRIG.roundMore, R0 + SPRIG.lightClump], glow: [0.50, 1.0, 0.36], petal: [0.16, 0.24, 0.05] },
  { leaf: [1.72, 0.98, 1.16], leafB: [2.05, 1.52, 1.62], layers: [R0 + SPRIG.bloomMore, R0 + SPRIG.bloomMore, R0 + SPRIG.bloomMore, R0 + SPRIG.bloomMore], glow: [1.0, 0.50, 0.66], petal: [0.80, 0.42, 0.52] },
  { leaf: [2.3, 0.86, 0.26], leafB: [3.4, 1.75, 0.42], layers: [R0 + SPRIG.lightMore, R0 + SPRIG.lightClump, R0 + SPRIG.roundMore, R0 + SPRIG.lightClump], glow: [1.0, 0.72, 0.24], petal: [0.55, 0.32, 0.05] },
];

const V = (x: number, y: number, z: number): Vec3 => [x, y, z];
const UP: Vec3 = [0, 1, 0];

/** All numbers of one tree, ready for the graphics card. */
export interface Sapling { seed: number; tex: Float32Array; inst: Float32Array; leaves: Float32Array; lamps: Float32Array; ranges: Array<[number, number]>; n: number; top: number }

/** Draws one tree in small pieces, one bough at a time, so that nobody notices the work. */
function* skeleton(seed: number): Generator<void, Sapling> {
  const r: Rand = rng(Math.floor(seed * 1e6));
  const limbs: Limb[] = [], leaves: number[] = [], lamps: number[] = [], j = (a: number, b: number): number => a + r() * (b - a), ball = (): Vec3 => V(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1);
  const grow = (p0: Vec3, d0: Vec3, L: number, r0: number, r1: number, level: number, from: number, rise: (t: number) => number, wob: number, pow = 0.9): Limb => {
    const pts: Vec3[] = [p0], rad = [r0], st = L / (K - 1); let d = norm(d0), bend = ball();
    for (let i = 1; i < K; i++) { const t = i / (K - 1); bend = mix3(bend, ball(), 0.45); d = norm(add(mad(d, UP, rise(t) / (K - 1)), mul(bend, wob))); pts.push(mad(pts[i - 1], d, st)); rad.push(r1 + (r0 - r1) * (1 - t) ** pow); }
    const l: Limb = { pts, rad, from, len: L, level, phase: r() }; limbs.push(l); return l;
  };
  const at = (l: Limb, t: number): [Vec3, Vec3, number] => { const x = clamp(t, 0, 1) * (K - 1), i = Math.min(K - 2, Math.floor(x)), f = x - i; return [mix3(l.pts[i], l.pts[i + 1], f), norm(sub(l.pts[i + 1], l.pts[i])), l.rad[i] + (l.rad[i + 1] - l.rad[i]) * f]; };
  // Trunk.
  const H = j(27, 31), a0 = r() * 6.283, trunk = grow(V(0, -2, 0), V(Math.cos(a0) * 0.10, 1, Math.sin(a0) * 0.10), H + 2, 3.5, 2.15, 0, 0, () => 0.55, 0.045, 0.75);
  // Limbs of the crown: the lower ones long and level, the upper ones steep, all of them lifting their ends.
  const mains: Limb[] = [], n1 = 11, az0 = r() * 6.283;
  for (let i = 0; i < n1; i++) {
    const h = i / (n1 - 1), t = 0.56 + 0.44 * h ** 0.85, [p, , tr] = at(trunk, t), az = az0 + i * 2.39996 + j(-0.25, 0.25), el = 0.30 + 1.0 * h ** 1.5 + j(-0.08, 0.1), o = V(Math.cos(az), 0, Math.sin(az));
    mains.push(grow(mad(p, o, tr * 0.25), add(mul(o, Math.cos(el)), mul(UP, Math.sin(el))), (36 - 8 * h) * j(0.9, 1.08), tr * (0.60 - 0.10 * h), 0.26, 1, trunk.from + t * trunk.len, (q) => -0.55 * Math.sin(q * 3.1) + 1.15 * q * q, 0.075, 0.8));
  }
  const leaf = (p: Vec3, s: number, size: number, n: Vec3): void => { leaves.push(p[0], p[1], p[2], size, n[0], n[1], n[2], s, Math.floor(r() * 4), r(), r(), 0); };
  for (const m of mains) {
    yield;
    const n2 = 10;
    for (let i = 0; i < n2; i++) {
      if (i === 5) yield;
      const t = 0.24 + 0.74 * ((i + j(0.2, 0.8)) / n2), [p, d, pr] = at(m, t), out = norm(V(p[0], 0, p[2])), sd = i % 2 ? 1 : -1, ax = norm(add(UP, mul(ball(), 0.45))), dir = norm(add(rotate(d, ax, sd * j(0.55, 1.15)), add(mul(UP, j(0.0, 0.5)), mul(out, 0.18))));
      const b = grow(p, dir, m.len * (0.46 - 0.24 * t) * j(0.8, 1.2), pr * 0.60, 0.085, 2, m.from + t * m.len, (q) => 0.5 * q, 0.10);
      if (r() < 0.45) { const [q] = at(b, j(0.25, 0.8)); if (q[1] > 18) lamps.push(q[0], q[1], q[2], j(2.2, 6.5), b.from + b.len, r(), 0, 0); }
      const n3 = 6;
      for (let k = 0; k < n3; k++) {
        const t3 = 0.22 + 0.76 * ((k + r()) / n3), [p3, d3, r3] = at(b, t3), s3 = k % 2 ? 1 : -1, dir3 = norm(add(rotate(d3, norm(add(UP, mul(ball(), 0.6))), s3 * j(0.5, 1.1)), add(mul(UP, j(-0.05, 0.55)), mul(ball(), 0.25))));
        const c = grow(p3, dir3, j(4.2, 7.4) * (1 - 0.3 * t3), Math.max(0.05, r3 * 0.6), 0.035, 3, b.from + t3 * b.len, (q) => 0.4 * q, 0.14), n4 = 3;
        for (let e = 0; e < n4; e++) {
          const t4 = 0.4 + 0.6 * ((e + 0.6 * r()) / n4), [p4, d4] = at(c, t4), dir4 = norm(add(rotate(d4, norm(add(UP, mul(ball(), 0.8))), (e % 2 ? 1 : -1) * j(0.4, 1.0)), mul(ball(), 0.35))), L4 = j(1.7, 3.1), tip = mad(p4, dir4, L4), birth = c.from + t4 * c.len + L4;
          limbs.push({ pts: Array.from({ length: K }, (_, q) => { const x = q / (K - 1); return mad(mad(p4, dir4, L4 * x), UP, 0.35 * x * x); }), rad: Array.from({ length: K }, (_, q) => 0.045 * (1 - q / K) + 0.012), from: c.from + t4 * c.len, len: L4, level: 4, phase: r() });
          for (let q = 0; q < 2; q++) leaf(add(mix3(p4, tip, j(0.45, 1.1)), mul(ball(), 0.55)), birth, j(2.1, 3.3), norm(add(mul(ball(), 0.75), V(0, 0.75, 0))));
        }
        for (let q = 0; q < 2; q++) { const [pl] = at(c, j(0.35, 1)); leaf(add(pl, mul(ball(), 0.8)), c.from + c.len, j(2.2, 3.5), norm(add(mul(ball(), 0.8), V(0, 0.6, 0)))); }
      }
    }
  }
  yield;
  // Shade inside the crown and the lie of every clump: outwards from the middle of its own neighbourhood.
  let top = 0, wide = 1; for (let i = 0; i < leaves.length; i += 12) { top = Math.max(top, leaves[i + 1]); wide = Math.max(wide, Math.hypot(leaves[i], leaves[i + 2])); }
  const cy = H + 7, ry = Math.max(8, top - cy);
  for (let i = 0; i < leaves.length; i += 12) {
    if (i % 12000 === 11988) yield;
    const x = leaves[i] / wide, y = (leaves[i + 1] - cy) / ry, z = leaves[i + 2] / wide, e = Math.hypot(x, Math.max(y, y * 0.4), z), o = norm(V(x, Math.max(y, 0) + 0.25, z)), n = norm(add(V(leaves[i + 4], leaves[i + 5], leaves[i + 6]), mul(o, 1.25)));
    leaves[i + 4] = n[0]; leaves[i + 5] = n[1]; leaves[i + 6] = n[2]; leaves[i + 11] = clamp(0.30 + 0.70 * ((e - 0.35) / 0.55), 0.26, 1) * (0.72 + 0.28 * clamp(y * 0.5 + 0.6, 0, 1));
  }
  // Roots: they leave the trunk high enough to walk under, arch, dive and come up again.
  const nr = 11;
  for (let i = 0; i < nr; i++) {
    const az = az0 + (i / nr) * 6.283 + j(-0.18, 0.18), L = j(15, 25), y0 = i % 3 === 0 ? j(4.8, 6.6) : j(2.4, 4.0), hump = i % 3 === 0 ? j(1.4, 2.6) : j(0.2, 1.3), waves = j(1.4, 2.6), ph = r() * 6.28, curl = j(-0.5, 0.5), r1 = i % 3 === 0 ? 1.25 : j(0.85, 1.2);
    const path = (t: number, s: number, a: number): Vec3 => { const q = 1.6 + s * t, b = a + curl * t * t + 0.10 * Math.sin(t * 9 + ph); return V(Math.cos(b) * q, y0 * (1 - t) ** 2.4 + hump * Math.sin(t * waves * 3.1416 + 0.2) * (1 - t) * 1.6 + 0.25 * (1 - t) - 1.7 * t ** 3 - 0.1, Math.sin(b) * q); };
    const pts = Array.from({ length: K }, (_, k) => path(k / (K - 1), L, az)), main: Limb = { pts, rad: pts.map((_, k) => 0.16 + (r1 - 0.16) * (1 - k / (K - 1)) ** 1.1), from: 3 + r() * 4, len: L, level: 5, phase: r() }; limbs.push(main);
    for (let k = 0; k < 3; k++) { // forks
      const t = j(0.25, 0.7), [p, d, pr] = at(main, t), sd = k % 2 ? 1 : -1, l2 = L * (1 - t) * j(0.6, 1), dd = rotate(norm(V(d[0], 0, d[2])), UP, sd * j(0.4, 0.9)), y = p[1], fork: Vec3[] = [];
      for (let q = 0; q < K; q++) { const x = q / (K - 1), o = mad(p, rotate(dd, UP, -sd * 0.4 * x), l2 * x); fork.push(V(o[0], y * (1 - x) ** 1.5 + 0.5 * Math.sin(x * 5 + ph) * (1 - x) - 0.9 * x * x, o[2])); }
      limbs.push({ pts: fork, rad: fork.map((_, q) => 0.07 + (pr * 0.6 - 0.07) * (1 - q / (K - 1))), from: main.from + t * main.len, len: l2, level: 5, phase: r() });
    }
  }
  yield;
  const n = limbs.length, tex = new Float32Array(n * K * 4), inst = new Float32Array(n * 12), ranges: Array<[number, number]> = [];
  yield;
  limbs.sort((a, b) => cls(a.level) - cls(b.level));
  yield;
  for (let c = 0; c < 3; c++) { const i = limbs.findIndex((l) => cls(l.level) === c); ranges.push([i, limbs.filter((l) => cls(l.level) === c).length]); }
  for (let i = 0; i < n; i++) {
    if (i % 300 === 299) yield;
    const l = limbs[i], d = norm(sub(l.pts[K - 1], l.pts[0])), ref = norm(cross(d, Math.abs(d[1]) > 0.8 ? [1, 0, 0] : [0, 1, 0]));
    for (let q = 0, o = i * K * 4; q < K; q++) { const p = l.pts[q]; tex[o++] = p[0]; tex[o++] = p[1]; tex[o++] = p[2]; tex[o++] = l.rad[q]; }
    inst.set([i, l.from, l.len, l.level, ref[0], ref[1], ref[2], l.phase, l.rad[0], 0, 0, 0], i * 12);
  }
  yield;
  const crown = new Float32Array(leaves);
  yield;
  return { seed, tex, inst, leaves: crown, lamps: new Float32Array(lamps), ranges, n, top };
}

/** Always has the next tree on the way: a little of it every frame, all the rest at once if someone cannot wait. */
export class Nursery {
  private job: Generator<void, Sapling> | null = null;
  private done: Sapling | null = null;
  tick(): void { if (!this.done) this.step(); }
  take(): Sapling { while (!this.done) this.step(); const s = this.done; this.done = null; return s; }
  private step(): void { this.job ??= skeleton(Math.random() * 9 + 0.01); const x = this.job.next(); if (x.done) { this.done = x.value; this.job = null; } }
}

/** Where a tree stands and what it is doing now. */
export interface TreeState { dir: Vec3; base: number; size: number; look: number; grow: number; gone: number; vein: number; night: number; age: number; seed: number; gust: number }

export class GreatTree {
  readonly line: WebGLTexture;
  readonly buf: WebGLBuffer; readonly leafBuf: WebGLBuffer; readonly lampBuf: WebGLBuffer;
  readonly ranges: Array<[number, number]>; // first and count per detail class
  readonly leaves: number; readonly lamps: number; readonly lampAt: Vec3[] = [];
  readonly x: Vec3; readonly z: Vec3; readonly top: number;
  private readonly roots: Float32Array; // control points of the roots: x y z radius
  constructor(private readonly gl: GL, readonly s: TreeState, k: Sapling) {
    this.ranges = k.ranges; const own: number[] = []; for (let i = 0; i < k.n; i++) if (k.inst[i * 12 + 3] === 5) own.push(...k.tex.subarray(i * K * 4, (i + 1) * K * 4)); this.roots = new Float32Array(own);
    this.line = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.line); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, K, k.n, 0, gl.RGBA, gl.FLOAT, k.tex);
    for (const q of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, q, gl.NEAREST);
    const store = (d: Float32Array): WebGLBuffer => { const b = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW); return b; };
    this.buf = store(k.inst); this.leafBuf = store(k.leaves); this.lampBuf = store(k.lamps); this.leaves = k.leaves.length / 12; this.lamps = k.lamps.length / 8; this.top = k.top;
    const up = s.dir; this.x = norm(cross(up, Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])); this.z = cross(this.x, up);
    for (let i = 0; i < k.lamps.length; i += 8) this.lampAt.push(this.world([k.lamps[i], k.lamps[i + 1] - k.lamps[i + 3], k.lamps[i + 2]]));
  }
  /** The roots as solid things: how far somebody at (x, z), feet `high` above the foot of the tree and `over` above the ground there, is pushed aside. Arches let him through. All in tree metres. */
  aside(x: number, z: number, high: number, over: number, radius: number): [number, number] {
    let px = x, pz = z; const T = this.roots;
    for (let o = 0; o < T.length; o += K * 4) for (let q = 0; q < K - 1; q++) {
      const a = o + q * 4, b = a + 4, ex = T[b] - T[a], ez = T[b + 2] - T[a + 2], t = clamp(((px - T[a]) * ex + (pz - T[a + 2]) * ez) / Math.max(1e-6, ex * ex + ez * ez), 0, 1), cx = T[a] + ex * t, cz = T[a + 2] + ez * t, rr = T[a + 3] + (T[b + 3] - T[a + 3]) * t, dx = px - cx, dz = pz - cz, d = Math.hypot(dx, dz), gap = rr * 0.92 + radius - d;
      if (gap <= 0) continue;
      const y = T[a + 1] + (T[b + 1] - T[a + 1]) * t, l = clamp((Math.hypot(cx, cz) - 2.6) / 4.9, 0, 1), w = l * l * (3 - 2 * l), alt = high * (1 - w) + over * w;
      if (y - rr > alt + 1.75 || y + rr < alt + 1.2) continue; // under an arch, or low enough to step over
      // Pushed off, and led along it outwards to where it dives into the soil: whoever keeps walking gets round.
      const el = Math.max(1e-6, Math.hypot(ex, ez)); px += (d > 1e-4 ? (dx / d) * gap : gap) + (ex / el) * gap * 0.9; pz += (d > 1e-4 ? (dz / d) * gap : 0) + (ez / el) * gap * 0.9;
    }
    return [px - x, pz - z];
  }
  world(p: Vec3): Vec3 { const s = this.s; return mad(mad(mul(s.dir, s.base + p[1] * s.size), this.x, p[0] * s.size), this.z, p[2] * s.size); }
  dispose(): void { this.gl.deleteTexture(this.line); for (const b of [this.buf, this.leafBuf, this.lampBuf]) this.gl.deleteBuffer(b); }
}
/** Detail classes: trunk, limbs and roots, twigs. */
const cls = (level: number): number => (level === 0 ? 0 : level === 1 || level === 5 ? 1 : level === 2 ? 1 : 2);
const GRIDS = [[84, 56], [30, 14], [6, 4]];

const COMMON = `
uniform mat4 uVP; uniform vec3 uDir, uX, uZ, uEye; uniform float uBase, uSz, uGrow, uT, uGust; uniform highp samplerCube uSurfT;
/** Wind: slow leaning of the whole crown, quicker breathing of the ends. */
vec3 sway(vec3 p) {
  float k = max(p.y - 6.0, 0.0) / 60.0, o = length(p.xz) / 34.0, g = uGust; vec3 s = vec3(sin(uT * 0.55 + p.y * 0.03), 0.35 * sin(uT * 0.9 + p.x * 0.10 + p.z * 0.13), cos(uT * 0.47 + p.x * 0.02)) * k * k * (0.9 + 1.6 * g) + vec3(sin(uT * 1.3 + p.x * 0.31), sin(uT * 1.6 + p.z * 0.27), cos(uT * 1.2 + p.z * 0.33)) * (0.16 + 0.25 * g) * o * k;
  if (g > 0.01) s += (vec3(1.0, -0.12, 0.45) * (1.0 + 0.5 * sin(uT * 1.9 + p.y * 0.05)) * 2.6 * k * k + vec3(sin(uT * 5.1 + p.x * 0.7), sin(uT * 6.3 + p.z * 0.6), cos(uT * 5.6 + p.y * 0.5)) * 0.30 * o * k) * g; // a storm leans on it and shakes the ends
  return s;
}
vec3 place(vec3 p) { return uDir * (uBase + p.y * uSz) + (uX * p.x + uZ * p.z) * uSz; }
vec3 turnOut(vec3 n) { return uDir * n.y + uX * n.x + uZ * n.z; }`;

const WOOD_VS = `#version 300 es
precision highp float; precision highp int; layout(location=0) in vec2 aG; layout(location=5) in vec4 i0; layout(location=6) in vec4 i1; layout(location=7) in vec4 i2;
uniform highp sampler2D uLine; ${COMMON}
out vec3 vP, vN, vL; out vec4 vU; flat out vec4 vI;
vec4 ctl(int i) { return texelFetch(uLine, ivec2(clamp(i, 0, ${K - 1}), int(i0.x)), 0); }
vec4 curve(float v) { float x = v * ${K - 1}.0; int i = int(min(floor(x), ${K - 2}.0)); float f = x - float(i); vec4 a = ctl(i - 1), b = ctl(i), c = ctl(i + 1), d = ctl(i + 2); if (i == 0) a = 2.0 * b - c; if (i == ${K - 2}) d = 2.0 * c - b; return b + 0.5 * f * (c - a + f * (2.0 * a - 5.0 * b + 4.0 * c - d + f * (3.0 * (b - c) + d - a))); }
/** Strands that wind round the trunk, deep between the roots, shallow in the crown. */
float relief(float a, float m, float r, float thick) {
  float ph = i1.w * 6.2831853;
  if (i0.w < 0.5) { float tw = a + m * 0.085 + (1.0 - thick) * 1.6 + ph, low = exp(-max(m - 2.0, 0.0) / 5.0), s1 = abs(cos(tw * 3.5)), s2 = abs(cos(tw * 5.5 + 1.0 + m * 0.05)); return (s1 - 0.62) * (0.24 + 0.34 * low) * r + (s2 - 0.6) * 0.11 * r + low * r * 0.42 + 0.05 * sin(m * 0.9 + a * 3.0) * r; }
  float k = i0.w > 4.5 ? 0.20 : i0.w < 1.5 ? 0.17 : 0.06, tw = a + m * (i0.w > 4.5 ? 0.16 : 0.11) + ph; return (abs(cos(tw * 2.0)) - 0.6) * k * r + (abs(cos(tw * 3.5 + 1.7)) - 0.6) * k * 0.5 * r + sin(m * 1.3 + ph) * 0.07 * r * step(4.5, i0.w);
}
vec3 skin(float v, float a, float g, out vec3 axis) {
  vec4 c = curve(v), e = curve(min(v + 0.01, 1.0)), b = curve(max(v - 0.01, 0.0)); vec3 t = normalize(e.xyz - b.xyz), s = normalize(i1.xyz - t * dot(i1.xyz, t)), u = cross(t, s); float m = v * i0.z, thick = smoothstep(0.0, 26.0, uGrow - i0.y - m);
  float r = c.w * (0.16 + 0.84 * thick) * (g < 1.0 ? smoothstep(-0.01, 0.16, g - v) : 1.0); axis = c.xyz; r += relief(a, m, r, thick); return c.xyz + (s * cos(a) + u * sin(a)) * r;
}
vec3 bed(vec3 p) { // roots lie on the ground as it is now
  float w = i0.w > 4.5 ? smoothstep(2.6, 7.5, length(p.xz)) : 0.0; vec3 q = place(p); if (w <= 0.0) return q;
  vec3 d = normalize(uDir * uBase + (uX * p.x + uZ * p.z) * uSz); return mix(q, d * (${R}.0 + textureLod(uSurfT, d, 0.0).r + p.y * uSz), w);
}
void main() {
  float g = clamp((uGrow - i0.y) / i0.z, 0.0, 1.0), v = aG.x * g, a = aG.y * 6.2831853; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vP = vN = vL = vec3(0.0); vU = vec4(0.0); vI = vec4(i0.w, i1.w, 0.0, 0.0);
  if (g <= 0.0) return;
  vec3 ax, ay, p = skin(v, a, g, ax), pa = skin(v, a + 0.05, g, ay), pv = v > 0.985 ? p : skin(v + 0.012, a, g, ay), n = v > 0.985 ? normalize(p - ax) : normalize(cross(pv - p, pa - p)); if (dot(n, p - ax) < 0.0) n = -n;
  vL = p; vec3 q = p; if (i0.w < 4.5) q += sway(p); vP = bed(q); vN = turnOut(n); float rep = max(1.0, floor(6.2831853 * i2.x / 2.2 + 0.5)); vU = vec4(aG.y * rep, v * i0.z / 2.2, i0.y + v * i0.z, uGrow - i0.y - v * i0.z); gl_Position = uVP * vec4(vP, 1.0);
}`;

const LEAF_VS = `#version 300 es
precision highp float; precision highp int; layout(location=0) in vec2 aG; layout(location=5) in vec4 i0; layout(location=6) in vec4 i1; layout(location=7) in vec4 i2; ${COMMON} uniform vec4 uLayers; uniform float uFat;
out vec3 vP, vN; out vec2 vUv; flat out vec4 vK; out vec3 vL;
void main() {
  float k = clamp((uGrow - i1.w - i2.y * 5.0) / 7.0, 0.0, 1.0); gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vP = vN = vL = vec3(0.0); vUv = vec2(0.0); vK = vec4(0.0); if (k <= 0.0) return;
  float pop = k * (1.0 + 0.9 * (1.0 - k) * sin(k * 3.14159)), a = i2.z * 6.2831853; vec3 n = i1.xyz, t = normalize(cross(n, abs(n.y) < 0.8 ? vec3(0, 1, 0) : vec3(1, 0, 0))), b = cross(n, t), x = t * cos(a) + b * sin(a), y = b * cos(a) - t * sin(a);
  vec2 q = aG * 2.0 - 1.0; float r2 = dot(q, q), fl = sin(uT * (1.7 + i2.y) + i2.z * 40.0 + q.x * 1.7); vec3 p = i0.xyz + sway(i0.xyz) + (x * q.x + y * q.y) * 0.5 * i0.w * uFat * pop - n * (r2 * 0.17 + 0.03 * fl * r2) * i0.w * uFat * pop;
  vL = p; vP = place(p); vN = turnOut(normalize(n + (x * q.x + y * q.y) * 0.75)); vUv = aG; int l = int(i2.x); vK = vec4(l == 0 ? uLayers.x : l == 1 ? uLayers.y : l == 2 ? uLayers.z : uLayers.w, i2.w, i2.y, k); gl_Position = uVP * vec4(vP, 1.0);
}`;

export class Grove {
  private readonly wood: Shader; private readonly woodZ: Shader; private readonly leaf: Shader; private readonly leafZ: Shader; private readonly lamp: Shader; private readonly fall: Shader;
  get programs(): Shader[] { return [this.wood, this.woodZ, this.leaf, this.leafZ, this.lamp, this.fall]; }
  private readonly vaos: WebGLVertexArrayObject[] = []; private readonly counts: number[] = []; private readonly leafVao: WebGLVertexArrayObject; private readonly lampVao: WebGLVertexArrayObject; private readonly none: WebGLVertexArrayObject; private leafCount = 0;

  constructor(private readonly gl: GL, private readonly r: Renderer, private readonly noise: WebGLTexture, private readonly atlas: TexPair) {
    const gone = `uniform float uGone; uniform highp sampler3D uNoise; vec3 rim(vec3 p, vec3 glow) { if (uGone <= 0.0) return vec3(0.0); float n = texture(uNoise, p * 0.021).r * 0.65 + texture(uNoise, p * 0.11).g * 0.35, e = n - uGone * 1.1 + 0.1; if (e < 0.0) discard; return glow * smoothstep(0.07, 0.0, e) * 9.0; }`;
    this.wood = new Shader(gl, WOOD_VS, `#version 300 es
precision highp float; precision highp int; ${r.litGlsl}
in vec3 vP, vN, vL; in vec4 vU; flat in vec4 vI; uniform highp sampler2DArray uAtA, uAtB; uniform vec3 uGlow; uniform float uVein, uGloam, uSeed; out vec4 o; ${gone}
void main() {
  vec3 edge = rim(vL, uGlow), N = normalize(vN), up = normalize(vP); vec4 c = texture(uAtA, vec3(vU.xy, ${MAT.barkOak}.0)), m = texture(uAtB, vec3(vU.xy, ${MAT.barkOak}.0)), c2 = texture(uAtA, vec3(vU.xy * 3.0 + 0.3, ${MAT.barkOak}.0)), m2 = texture(uAtB, vec3(vU.xy * 3.0 + 0.3, ${MAT.barkOak}.0));
  vec3 dx = dFdx(vP), dy = dFdy(vP); vec2 ux = dFdx(vU.xy), uy = dFdy(vU.xy); vec3 px = cross(dy, N), py = cross(N, dx), T = px * ux.x + py * uy.x, B = px * ux.y + py * uy.y; float iv = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12));
  vec2 t = (m.xy * 2.0 - 1.0) * 1.25 + (m2.xy * 2.0 - 1.0) * 0.7; vec3 n = normalize(N + (T * t.x + B * t.y) * iv);
  vec4 a = texture(uNoise, vL * 0.030), b = texture(uNoise, vL * 0.17), f = texture(uNoise, vL * 0.9); vec3 alb = c.rgb * c.rgb * (0.75 + 1.1 * c2.a) * mix(vec3(1.35, 1.12, 0.92), vec3(2.1, 1.74, 1.36), a.g); float ao = (0.45 + 0.55 * m.a) * (0.6 + 0.4 * m2.a);
  // Moss: thick on whatever faces up, on the feet, and in the furrows.
  float moss = smoothstep(0.50, 0.66, a.r * 0.40 + b.g * 0.30 + dot(n, up) * 0.22 + 0.16 * exp(-max(vL.y, 0.0) / 9.0) + 0.12 * (1.0 - c.a)) * step(vI.x, 5.5); alb = mix(alb, mix(vec3(0.045, 0.070, 0.014), vec3(0.135, 0.175, 0.030), f.r * 0.7 + b.a * 0.4), moss * 0.92); n = normalize(mix(n, N + (vec3(f.g, f.a, b.a) - 0.5) * 0.9, moss * 0.6));
  if (vI.x > 1.5 && vI.x < 4.5) ao *= 0.75;
  vec3 col = litSurface(vP, n, alb, mix(0.82, 0.98, moss), 0.0, ao);
  // Sap that glows: threads along the grain, light running up them.
  if (uVein + uGloam > 0.004) {
    vec3 q = vec3(vU.x * 0.31 + a.g * 0.35, vU.y * 0.045 + b.g * 0.05, vI.y * 5.0 + uSeed); float r1 = 1.0 - abs(texture(uNoise, q).g * 2.0 - 1.0) * 6.5, r2 = 1.0 - abs(texture(uNoise, q * vec3(2.0, 2.2, 1.0) + 0.4).g * 2.0 - 1.0) * 6.0, v = pow(max(r1, 0.0), 6.0) + 0.45 * pow(max(r2, 0.0), 8.0);
    float run = pow(0.5 + 0.5 * sin(vU.z * 0.30 - uTime * 4.2 + a.r * 9.0), 5.0), fresh = exp(-max(vU.w, 0.0) / 9.0) * uVein; col += uGlow * (v * (0.03 + 1.6 * run) * (uVein * 2.2 + uGloam * 0.55) + fresh * (0.25 + v) * 2.2);
  }
  o = vec4(applyAir(col + edge, vP), 0.9);
}`, 'tree.wood');
    this.woodZ = new Shader(gl, WOOD_VS, `#version 300 es
precision highp float; in vec3 vL; ${gone} void main() { rim(vL, vec3(0.0)); }`, 'tree.wood.depth');
    // Sixteen small sprigs on every card, so that a leaf stays the size of a leaf on a tree of 70 m.
    const cut = `vec2 flip; vec4 sprig(highp sampler2DArray t, vec2 uv, float layer, float own) { vec2 u = uv * 4.0, c = floor(min(u, vec2(3.999))), h = fract(vec2(own * 7.13 + c.x * 0.37 + c.y * 0.61, own * 3.71 + c.x * 0.53 + c.y * 0.29) * 2.0), f = u - c; flip = step(0.5, h) * 2.0 - 1.0; f = mix(1.0 - f, f, step(0.0, flip)); return textureGrad(t, vec3(f, layer), dFdx(u) * 0.6, dFdy(u) * 0.6); }
float leafCut(vec4 c, vec2 uv) { vec2 q = max(abs(dFdx(uv)), abs(dFdy(uv))) * 2048.0; return c.a * (1.0 + 0.2 * max(0.0, log2(max(q.x, q.y) + 1e-4) - 1.1)); }`;
    this.leaf = new Shader(gl, LEAF_VS, `#version 300 es
precision highp float; precision highp int; ${r.litGlsl}
in vec3 vP, vN, vL; in vec2 vUv; flat in vec4 vK; uniform highp sampler2DArray uAtA, uAtB; uniform vec3 uLeafA, uLeafB, uGlow; uniform float uGloam, uVein, uSz; out vec4 o; ${gone} ${cut}
void main() {
  vec4 c = sprig(uAtA, vUv, vK.x, vK.z), m = sprig(uAtB, vUv, vK.x, vK.z); if (leafCut(c, vUv) < 0.42) discard; vec3 edge = rim(vL, uGlow), N = normalize(vN);
  vec3 dx = dFdx(vP), dy = dFdy(vP); vec2 ux = dFdx(vUv), uy = dFdy(vUv); vec3 px = cross(dy, N), py = cross(N, dx), T = px * ux.x + py * uy.x, B = px * ux.y + py * uy.y; float iv = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12)); vec2 t = (m.xy * 2.0 - 1.0) * 0.8 * flip; vec3 n = normalize(N + (T * t.x + B * t.y) * iv);
  float w = texture(uNoise, vL * 0.028).g, own = vK.z; vec3 tint = mix(uLeafA, uLeafB, clamp(w * 1.5 - 0.35 + (own - 0.5) * 0.5, 0.0, 1.0)), a = c.rgb * c.rgb * tint * (0.82 + 0.36 * own); a *= 1.0 + 0.75 * (1.0 - vK.y); /* light that has wandered from leaf to leaf */ float back = max(0.0, dot(-n, uSun)); a = mix(a, a * vec3(1.45, 1.25, 0.72), back * 0.8);
  // The outer metres of the crown let the sun in: only what lies deeper is in its own shade.
  vec3 col = litSurface(vP + uSun * uSz * mix(3.0, 6.5, own), n, a, 0.97, 0.9, (0.18 + 0.82 * vK.y) * (0.62 + 0.38 * m.a)); float ember = texture(uNoise, vL * 0.075 + 0.4).r; col += uGlow * a * (uGloam * 0.62 + uVein * 0.10) * (0.10 + 1.5 * smoothstep(0.34, 0.72, w * 0.5 + ember * 0.5)) * (0.45 + 0.55 * m.a) + uGlow * 1.4 * uVein * pow(1.0 - vK.w, 2.0);
  o = vec4(applyAir(col + edge, vP), 0.7);
}`, 'tree.crown');
    this.leafZ = new Shader(gl, LEAF_VS, `#version 300 es
precision highp float; precision highp int; in vec3 vL; in vec2 vUv; flat in vec4 vK; uniform highp sampler2DArray uAtA; ${gone} ${cut} void main() { if (leafCut(sprig(uAtA, vUv, vK.x, vK.z), vUv) < 0.42) discard; rim(vL, vec3(0.0)); }`, 'tree.crown.depth');
    // Lights on threads.
    this.lamp = new Shader(gl, `#version 300 es
precision highp float; precision highp int; layout(location=5) in vec4 i0; layout(location=6) in vec4 i1; ${COMMON} uniform vec3 uRight, uUpv; uniform float uPix; out vec2 vQ; out float vA; flat out float vS;
void main() {
  float on = smoothstep(${REACH - 8}.0, ${REACH}.0, uGrow - i1.y * 12.0 + 6.0); vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vQ = q; vA = 0.0; vS = i1.y; if (on <= 0.0) return;
  float L = i0.w * on; vec3 s = sway(i0.xyz), p = i0.xyz + s + vec3(sin(uT * 0.8 + i1.y * 30.0) * 0.12 * L, -L, cos(uT * 0.7 + i1.y * 50.0) * 0.12 * L); vec3 c = place(p); float d = distance(c, uEye), px = d * uPix;
  if (gl_InstanceID < 0) return; float w = max(1.5 * uSz, px * 4.0); vA = on * (0.8 + 0.2 * sin(uT * 2.0 + i1.y * 60.0)); c += (uRight * q.x + uUpv * q.y) * w; vS = w / uSz; gl_Position = uVP * vec4(c, 1.0);
}`, `#version 300 es
precision highp float; in vec2 vQ; in float vA; flat in float vS; uniform vec3 uGlow; uniform float uGloam; out vec4 o;
void main() { float r = length(vQ) * vS; if (length(vQ) > 1.0) discard; float core = smoothstep(0.17, 0.10, r), halo = 0.020 / (r * r + 0.02) * smoothstep(1.0, 0.3, length(vQ)); o = vec4((mix(uGlow, vec3(1.0, 0.93, 0.78), 0.65) * core * 7.0 + mix(uGlow, vec3(1.0, 0.75, 0.42), 0.5) * halo * 0.55) * vA * (0.35 + 1.1 * uGloam), core * vA * 0.8); }`, 'tree.lamps');
    // Leaves on their way down, always.
    this.fall = new Shader(gl, `#version 300 es
precision highp float; precision highp int; ${COMMON} uniform float uPix, uAge; out vec3 vP, vN; out vec2 vQ; out float vK;
uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
void main() {
  vec3 h = vec3(pcg(uvec3(gl_InstanceID, 5, 9)) >> 8u) / 16777216.0, g = vec3(pcg(uvec3(gl_InstanceID, 77, 3)) >> 8u) / 16777216.0; float T = mix(18.0, 34.0, h.x), at = uAge / T + h.y, t = fract(at); gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vP = vN = vec3(0.0); vQ = vec2(0.0); vK = 0.0;
  if (floor(at) * T < h.y * T + 4.0 - T && uAge < T) return; float rho = 33.0 * sqrt(h.z), a = g.x * 6.2831853 + floor(at) * 2.4, y0 = 30.0 + 26.0 * g.y * (1.0 - h.z * 0.6); vec3 p = vec3(cos(a) * rho, y0 * (1.0 - t), sin(a) * rho);
  float w1 = uT * (0.7 + g.z) + h.x * 50.0; p += vec3(sin(w1) + 0.6 * uT * 0.0, 0.25 * sin(w1 * 2.0), cos(w1 * 0.9)) * 1.3 + vec3(5.0, 0.0, 3.0) * t; vec3 d = normalize(uDir * uBase + (uX * p.x + uZ * p.z) * uSz), c = d * (${R}.0 + textureLod(uSurfT, d, 0.0).r + p.y * uSz + 0.03);
  float s = mix(0.07, 0.13, g.y) * uSz * smoothstep(0.0, 0.03, t) * smoothstep(1.0, 0.985, t), px = distance(c, uEye) * uPix; s = max(s, px * 0.7); vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; float r = w1 * 2.3, e = w1 * 1.7; vec3 X = vec3(cos(r), sin(e) * 0.6, sin(r)), Y = normalize(cross(X, vec3(sin(e), 0.7, cos(e)))); X = normalize(X);
  c += turnOut(X) * q.x * s * 0.62 + turnOut(Y) * q.y * s; vP = c; vN = turnOut(normalize(cross(X, Y))); vQ = q; vK = h.z; gl_Position = uVP * vec4(c, 1.0);
}`, `#version 300 es
precision highp float; precision highp int; ${r.litGlsl} in vec3 vP, vN; in vec2 vQ; in float vK; uniform vec3 uPetal, uGlow; uniform float uGloam; out vec4 o;
void main() { if (abs(vQ.x) > 1.0 - vQ.y * vQ.y) discard; vec3 n = normalize(vN); if (dot(n, uCam - vP) < 0.0) n = -n; vec3 c = litSurface(vP, n, uPetal * (0.7 + 0.6 * vK), 0.9, 0.8, 1.0) + uGlow * uGloam * 0.10; o = vec4(applyAir(c, vP), 0.0); }`, 'tree.falling');

    const grid = (m: number, n: number): [WebGLVertexArrayObject, number] => {
      const p = new Float32Array((m + 1) * (n + 1) * 2), idx = new Uint32Array(m * n * 6); let o = 0;
      for (let i = 0; i <= m; i++) for (let k = 0; k <= n; k++) p.set([i / m, k / n], (i * (n + 1) + k) * 2);
      for (let i = 0; i < m; i++) for (let k = 0; k < n; k++) { const a = i * (n + 1) + k, b = a + n + 1; idx.set([a, a + 1, b + 1, a, b + 1, b], o); o += 6; }
      const vao = gl.createVertexArray()!; gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, p, gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW); gl.bindVertexArray(null); return [vao, idx.length];
    };
    for (const [m, n] of GRIDS) { const [v, c] = grid(m, n); this.vaos.push(v); this.counts.push(c); }
    [this.leafVao, this.leafCount] = grid(2, 2); this.lampVao = gl.createVertexArray()!; this.none = gl.createVertexArray()!;
  }

  private attach(buf: WebGLBuffer, vecs: number, first = 0): void {
    const gl = this.gl; gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    for (let i = 0; i < vecs; i++) { gl.enableVertexAttribArray(5 + i); gl.vertexAttribPointer(5 + i, 4, gl.FLOAT, false, vecs * 16, (first * vecs + i) * 16); gl.vertexAttribDivisor(5 + i, 1); }
  }
  private common(p: Shader, f: Frame, vp: Mat4, t: GreatTree): Shader {
    const s = t.s, l = LOOKS[s.look], above = clamp((len(f.cam.pos) - R - 110) / 310, 0, 1); // from space it has to be seen: the crown burns brighter
    p.m4('uVP', vp).v3('uDir', s.dir).v3('uX', t.x).v3('uZ', t.z).v3('uEye', f.cam.pos).f('uBase', s.base).f('uSz', s.size).f('uGrow', s.grow).f('uT', f.time).f('uGone', s.gone).f('uVein', Math.max(s.vein, above)).f('uGloam', Math.max(s.night, 0.4 * above) + above).f('uFat', 1 + 0.75 * above).f('uSeed', s.seed).f('uGust', s.gust).f('uAge', s.age).v3('uGlow', l.glow).f('uPix', (2 * Math.tan(f.cam.fovY / 2)) / f.height);
    p.tex('uSurfT', 3, f.sim.state.surf, this.gl.TEXTURE_CUBE_MAP); return p;
  }
  private limbs(p: Shader, t: GreatTree, detail: number): void {
    const gl = this.gl; p.tex('uLine', 0, t.line);
    t.ranges.forEach(([first, n], c) => { if (!n || c > detail) return; gl.bindVertexArray(this.vaos[c]); this.attach(t.buf, 3, first); gl.drawElementsInstanced(gl.TRIANGLES, this.counts[c], gl.UNSIGNED_INT, 0, n); });
  }
  private clumps(p: Shader, t: GreatTree): void {
    const gl = this.gl, l = LOOKS[t.s.look]; p.f('uLayers', l.layers[0], l.layers[1], l.layers[2], l.layers[3]).v3('uLeafA', l.leaf).v3('uLeafB', l.leafB);
    gl.bindVertexArray(this.leafVao); this.attach(t.leafBuf, 3); gl.drawElementsInstanced(gl.TRIANGLES, this.leafCount, gl.UNSIGNED_INT, 0, t.leaves);
  }
  opaque(f: Frame, vp: Mat4, trees: GreatTree[]): void {
    const gl = this.gl, A = gl.TEXTURE_2D_ARRAY; gl.disable(gl.CULL_FACE);
    for (const t of trees) {
      if (t.s.gone >= 1) continue;
      const far = len(sub(t.world([0, 30, 0]), f.cam.pos));
      for (const p of [this.wood, this.leaf]) { p.use(); this.r.bindLit(p, f); this.common(p, f, vp, t).tex('uNoise', 1, this.noise, gl.TEXTURE_3D).tex('uAtA', 6, this.atlas.a, A).tex('uAtB', 7, this.atlas.b, A); if (p === this.wood) this.limbs(p, t, far > 260 ? 1 : 2); else this.clumps(p, t); }
      if (far < 220 && t.s.grow >= REACH * 0.9) { const p = this.fall.use(); this.r.bindLit(p, f); this.common(p, f, vp, t).v3('uPetal', LOOKS[t.s.look].petal); gl.bindVertexArray(this.none); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 900); }
    }
    gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
  }
  shadow(f: Frame, lvp: Mat4, trees: GreatTree[]): void {
    const gl = this.gl, A = gl.TEXTURE_2D_ARRAY; gl.disable(gl.CULL_FACE);
    for (const t of trees) {
      if (t.s.gone >= 0.7) continue;
      const span = 1 / Math.hypot(lvp[0], lvp[4], lvp[8]), c = t.world([0, 30, 0]), q = [lvp[0] * c[0] + lvp[4] * c[1] + lvp[8] * c[2] + lvp[12], lvp[1] * c[0] + lvp[5] * c[1] + lvp[9] * c[2] + lvp[13]], room = 1 + (48 * t.s.size) / span;
      if (Math.abs(q[0]) > room || Math.abs(q[1]) > room) continue;
      const p = this.common(this.woodZ.use(), f, lvp, t).tex('uNoise', 1, this.noise, gl.TEXTURE_3D); this.limbs(p, t, span < 40 ? 2 : 1);
      const l = this.common(this.leafZ.use(), f, lvp, t).tex('uNoise', 1, this.noise, gl.TEXTURE_3D).tex('uAtA', 6, this.atlas.a, A); this.clumps(l, t);
    }
    gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
  }
  transparent(f: Frame, vp: Mat4, trees: GreatTree[]): void {
    const gl = this.gl, c = f.cam, right = norm(cross(c.fwd, c.up)), up = cross(right, c.fwd);
    for (const t of trees) {
      if (!t.lamps || t.s.gone > 0.3) continue;
      this.common(this.lamp.use(), f, vp, t).v3('uRight', right).v3('uUpv', up); gl.bindVertexArray(this.lampVao); this.attach(t.lampBuf, 2); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, t.lamps);
    }
    gl.bindVertexArray(null);
  }
}
void dot;
