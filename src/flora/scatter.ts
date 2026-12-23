/**
 * Everything small that is scattered over the ground close to the walker: flowers, seed heads, reed maces, ferns, bushes, mushrooms, logs, stumps, driftwood.
 * Every cell of a planet grid has a fixed number of slots per kind. The GPU judges all slots of a cell in one row of a small texture (soil, woods, clearings,
 * noise); the CPU gets the verdict a few frames later, remembers it, lets things swell up or wither towards it, and draws only what really stands there.
 */
import type { Drawable, Frame, Quality, Renderer } from '../contracts';
import { whenReady, type GL } from '../gl/gl';
import { add, cross, mad, mul, norm, type Vec3 } from '../math';
import { MAT, SPRIG, SPRIG0, type TexPair } from './bake';
import { FIELD_GLSL, type Field, LENS_GLSL } from './field';
import { TURF_GLSL } from './grass';
import { frustum, gridDir, instanceVecs, Mesh, MESH_IN, MeshBuilder, Resolve, rng, seen, Shader, Stream } from './kit';
import type { Mask } from './mask';
import { CELL_GLSL, type Heights, Patches } from './patches';

type Rand = () => number;
/** Vertex channels: A = ao, light through it, tone, texture layer + 1 (0 = plain colour). B = sqrt(colour), 1 = stiff (does not bend). */
class Plant {
  m = new MeshBuilder();
  constructor(readonly r: Rand) {}
  ink(c: Vec3, thin = 0.5, ao = 1, layer = 0, stiff = 0): this { this.m.A = [ao, thin, this.r(), layer / 255]; this.m.B = [Math.sqrt(c[0]), Math.sqrt(c[1]), Math.sqrt(c[2]), stiff]; return this; }
  shade(ao: number): this { this.m.A = [ao, this.m.A[1], this.m.A[2], this.m.A[3]]; return this; }
  /** Leaf or petal: strip along `d`, half width shape(t), bending by `arch` towards -n. */
  leaf(o: Vec3, d: Vec3, n: Vec3, len: number, shape: (t: number) => number, arch: number, rows = 3, fold = 0.2, ao0 = 0.7, ao1 = 1): void {
    d = norm(d); const s = norm(cross(d, n)), u = cross(s, d), b = this.m.count;
    for (let i = 0; i <= rows; i++) { const t = i / rows, a = arch * t, c = mad(mad(o, d, len * t * (1 - 0.16 * a * a)), u, -len * arch * 0.5 * t * t), nn = norm(mad(u, d, a)), w = shape(t) * len; this.shade(ao0 + (ao1 - ao0) * t); if (i === rows && w < 1e-4) this.m.vert(c, nn, 0.5, 1); else for (const k of [-1, 1]) this.m.vert(mad(mad(c, s, k * w), nn, w * fold), norm(mad(nn, s, -k * fold)), k * 0.5 + 0.5, t); }
    for (let i = 0; i < rows; i++) { const q = b + i * 2; if (q + 3 < this.m.count) this.m.quad(q, q + 1, q + 3, q + 2); else this.m.tri(q, q + 1, q + 2); }
  }
  stalk(p: Vec3[], r0: number, r1: number, sides = 3): void {
    const b = this.m.count;
    p.forEach((c, i) => { const d = norm(add(p[Math.min(p.length - 1, i + 1)], mul(p[Math.max(0, i - 1)], -1))), s = norm(cross(d, [0.3, 0.1, 1])), u = cross(d, s), r = r0 + ((r1 - r0) * i) / (p.length - 1); this.shade(0.45 + 0.55 * Math.min(1, i / (p.length - 1) + 0.2)); for (let k = 0; k < sides; k++) { const a = (k / sides) * 6.2832, n = add(mul(s, Math.cos(a)), mul(u, Math.sin(a))); this.m.vert(mad(c, n, r), n, k / sides, i); } });
    for (let i = 0; i < p.length - 1; i++) for (let k = 0; k < sides; k++) { const q = b + i * sides, k1 = (k + 1) % sides; this.m.quad(q + k, q + k1, q + sides + k1, q + sides + k); }
  }
  dome(c: Vec3, up: Vec3, r: number, h: number, sides = 8, rings = 2): void {
    const s = norm(cross(up, [0.31, 0.2, 0.93])), u = cross(up, s), b = this.m.count;
    for (let j = 0; j <= rings; j++) { const a = (j / rings) * 1.5708, q = Math.cos(a), y = Math.sin(a); for (let k = 0; k < sides; k++) { const w = (k / sides) * 6.2832, n = add(mul(s, Math.cos(w)), mul(u, Math.sin(w))); this.m.vert(add(c, add(mul(n, r * q), mul(up, h * y))), norm(add(mul(n, q), mul(up, y * 1.2 + 0.15))), k / sides, j / rings); } }
    for (let j = 0; j < rings; j++) for (let k = 0; k < sides; k++) { const q = b + j * sides, k1 = (k + 1) % sides; this.m.quad(q + k, q + k1, q + sides + k1, q + sides + k); }
  }
  ball(c: Vec3, r: number, col: Vec3): void { this.ink(col, 0.2); this.dome(c, [0, 1, 0], r, r, 6, 2); this.shade(0.6); this.dome(c, [0, -1, 0], r, r * 0.8, 6, 1); }
}
const petal = (w: number) => (t: number): number => w * Math.sin(Math.min(1, t * 0.9 + 0.1) * Math.PI) ** 0.6, blade = (w: number) => (t: number): number => w * (1 - t) ** 0.7 * (0.4 + 0.6 * Math.min(1, t * 4)), GREEN: Vec3 = [0.07, 0.13, 0.03];

/** Grid N, slots per cell, range m, height the bend is measured over, distance of the simple mesh. The index in SPECS is the branch of the rule below. */
interface Spec { name: string; N: number; slots: number; range: number; H: number; simple: number; shadow: boolean; mesh: (p: Plant, far: boolean) => void }
const leavesAt = (p: Plant, n: number, L: number, w: number, rows = 2): void => { for (let i = 0; i < n; i++) { const a = p.r() * 6.283; p.ink(mul(GREEN, 0.7 + 0.5 * p.r()), 0.6); p.leaf([0, 0.01, 0], [Math.cos(a), 0.55 + p.r() * 0.7, Math.sin(a)], [0, 1, 0], L * (0.6 + 0.6 * p.r()), blade(w), 0.8, rows, 0.25, 0.3, 0.9); } };
const lean = (p: Plant, H: number, k = 0.12, far = false): Vec3[] => { const a = p.r() * 6.283; return (far ? [0, 0.6, 1] : [0, 0.4, 0.75, 1]).map((t) => [Math.cos(a) * k * H * t * t, H * t, Math.sin(a) * k * H * t * t] as Vec3); };
/** Petals around `up`; far away a plain rosette. */
function rosette(p: Plant, c: Vec3, up: Vec3, n: number, L: number, w: number, lift: number, arch: number, col: Vec3, thin: number, rows: number, ao = 0.7): void {
  const u = norm(cross(up, [0, 0, 1])), v = cross(up, u);
  for (let i = 0; i < n; i++) { const a = (i / n) * 6.283 + p.r() * 0.2; p.ink(col, thin); p.leaf(mad(c, up, 0.003), add(add(mul(u, Math.cos(a)), mul(v, Math.sin(a))), mul(up, lift + 0.15 * p.r())), up, L * (0.9 + 0.2 * p.r()), petal(w), arch, rows, 0.1, ao); }
}
const P = Math.PI, last = (s: Vec3[]): Vec3 => s[s.length - 1];

const SPECS: Spec[] = [
  { name: 'daisy', N: 128, slots: 14, range: 46, H: 0.42, simple: 9, shadow: false, mesh: (p, far) => { const s = lean(p, 0.4, 0.12, far), c = last(s), up = norm([0.25, 1, 0.1]); p.ink(GREEN); p.stalk(s, 0.0035, 0.0025); leavesAt(p, far ? 2 : 4, 0.14, 0.12, far ? 1 : 2); rosette(p, c, up, far ? 6 : 13, 0.032, far ? 0.42 : 0.19, 0.14, 0.35, [0.78, 0.77, 0.72], 0.5, far ? 1 : 2, 0.75); p.ink([0.72, 0.4, 0.03], 0.1); p.dome(mad(c, up, 0.002), up, 0.011, 0.008, far ? 5 : 8, far ? 1 : 2); } },
  { name: 'cup', N: 128, slots: 12, range: 48, H: 0.5, simple: 9, shadow: false, mesh: (p, far) => { const s = lean(p, 0.48, 0.18, far), c = last(s), up = norm([0.2, 1, -0.15]); p.ink(mul(GREEN, 0.9)); p.stalk(s, 0.003, 0.0025); leavesAt(p, far ? 2 : 5, 0.16, 0.1, far ? 1 : 2); rosette(p, c, up, 5, 0.052, 0.52, 0.55, -0.55, [0.78, 0.085, 0.035], 0.85, far ? 1 : 3, 0.5); if (!far) { p.ink([0.05, 0.03, 0.035], 0); p.dome(mad(c, up, 0.004), up, 0.009, 0.013, 6, 2); } } },
  { name: 'spike', N: 128, slots: 12, range: 52, H: 0.7, simple: 9, shadow: false, mesh: (p, far) => { const s = lean(p, 0.66, 0.08, far); p.ink(GREEN); p.stalk(s, 0.005, 0.003); for (let i = 0; i < (far ? 3 : 6); i++) { const a = p.r() * 6.283; for (let k = -2; k <= 2; k += far ? 2 : 1) { p.ink(mul(GREEN, 1.1), 0.6); p.leaf([0, 0.04 + (far ? 0.1 : 0.05) * i, 0], [Math.cos(a + k * 0.42), 0.55, Math.sin(a + k * 0.42)], [0, 1, 0], 0.1, petal(far ? 0.3 : 0.16), 0.5, far ? 1 : 2, 0.2, 0.5); } } const n = far ? 13 : 46; for (let i = 0; i < n; i++) { const t = i / n, y = 0.27 + 0.39 * t, a = i * 2.4, w = (0.03 * (1 - t) ** 0.7 + 0.005) * (far ? 1.35 : 1); p.ink([0.27 + 0.2 * t, 0.13 + 0.1 * t, 0.62], 0.6); p.leaf([Math.cos(a) * w * 0.3 + 0.016 * t * t, y, Math.sin(a) * w * 0.3], [Math.cos(a), 0.25 - 0.5 * (1 - t), Math.sin(a)], [0, 1, 0], w * 0.95, petal(far ? 0.8 : 0.55), 0.7, far ? 1 : 2, -0.3, 0.55); } } },
  { name: 'butter', N: 128, slots: 16, range: 44, H: 0.34, simple: 9, shadow: false, mesh: (p, far) => { for (let f = 0; f < 3; f++) { const s = lean(p, 0.24 + 0.09 * f, 0.3, far), c = last(s), up = norm([p.r() - 0.5, 1.4, p.r() - 0.5]); p.ink(GREEN); p.stalk(s, 0.0025, 0.002); if (far) { p.ink([0.86, 0.6, 0.02], 0.5); p.dome(c, up, 0.017, 0.006, 5, 1); } else { rosette(p, c, up, 5, 0.019, 0.5, 0.45, -0.4, [0.86, 0.6, 0.02], 0.5, 2); p.ink([0.6, 0.35, 0.02], 0); p.dome(c, up, 0.006, 0.006, 5, 1); } } leavesAt(p, far ? 3 : 6, 0.12, 0.16, far ? 1 : 2); } },
  { name: 'lace', N: 128, slots: 7, range: 52, H: 0.85, simple: 10, shadow: false, mesh: (p, far) => { const s = lean(p, 0.72, 0.1, far), c = last(s); p.ink(mul(GREEN, 1.1)); p.stalk(s, 0.0055, 0.004, far ? 3 : 4); leavesAt(p, far ? 4 : 7, 0.26, 0.09, far ? 1 : 2); const n = far ? 9 : 17; for (let i = 0; i < n; i++) { const a = i * 2.4, q = Math.sqrt(i / n) * 0.12, e: Vec3 = [c[0] + Math.cos(a) * q, c[1] + 0.12 - q * q * 3.2, c[2] + Math.sin(a) * q]; if (far) { p.ink([0.74, 0.73, 0.64], 0.4, 0.95); p.dome(e, norm([Math.cos(a) * q * 3, 1, Math.sin(a) * q * 3]), 0.034, 0.012, 5, 1); continue; } p.ink(GREEN); p.stalk([c, mul(add(c, e), 0.5), e], 0.0018, 0.0012); for (let k = 0; k < 7; k++) { const b = k * 2.4, w = Math.sqrt(k / 7) * 0.026; p.ink([0.74, 0.73, 0.64], 0.4, 0.8 + 0.2 * p.r()); p.dome([e[0] + Math.cos(b) * w, e[1] + 0.004 - w * 0.2, e[2] + Math.sin(b) * w], [0, 1, 0], 0.0078, 0.004, 5, 1); } } } },
  { name: 'plume', N: 128, slots: 18, range: 50, H: 0.95, simple: 10, shadow: false, mesh: (p, far) => { const s = lean(p, 0.92, 0.22), at = (t: number): Vec3 => { const f = t * 3, i = Math.min(2, Math.floor(f)); return add(mul(s[i], 1 - f + i), mul(s[i + 1], f - i)); }, n = far ? 8 : 34; p.ink([0.3, 0.24, 0.1]); p.stalk(far ? [s[0], s[2], s[3]] : s, 0.003, 0.0015); for (let i = 0; i < n; i++) { const t = 0.62 + 0.38 * (i / n), a = i * 2.4; p.ink([0.42, 0.33, 0.17], 0.7, 0.7 + 0.3 * p.r()); p.leaf(at(t), [Math.cos(a) * 0.5, 1, Math.sin(a) * 0.5], [Math.cos(a), 0.2, Math.sin(a)], 0.05 * (1.25 - t * 0.6) * (far ? 1.7 : 1), petal(far ? 0.2 : 0.13), 0.4, far ? 1 : 2, 0.1, 0.6); } p.ink([0.22, 0.24, 0.07]); for (let i = 0; i < 2; i++) { const a = p.r() * 6.28; p.leaf(at(0.2 + 0.2 * i), [Math.cos(a), 1.2, Math.sin(a)], [0, 1, 0], 0.3, blade(0.02), 1.1, far ? 2 : 3); } } },
  { name: 'mace', N: 128, slots: 10, range: 60, H: 1.9, simple: 14, shadow: false, mesh: (p, far) => { const s = lean(p, 1.85, 0.05); p.ink([0.2, 0.22, 0.09]); p.stalk(far ? [s[0], s[2], s[3]] : s, 0.008, 0.005, far ? 3 : 4); const c = s[2], d = norm(add(s[3], mul(c, -1))); p.ink([0.085, 0.045, 0.022], 0); p.stalk([mad(c, d, 0.06), mad(c, d, 0.075), mad(c, d, 0.24), mad(c, d, 0.255)], 0.021, 0.021, far ? 4 : 7); for (let i = 0; i < 5; i++) { const a = p.r() * 6.283; p.ink([0.12, 0.17, 0.05], 0.6); p.leaf([0, 0, 0], [Math.cos(a) * 0.16, 1, Math.sin(a) * 0.16], [Math.cos(a), 0, Math.sin(a)], 1.3 + 0.5 * p.r(), blade(0.012), 0.5, far ? 2 : 5, 0.3, 0.35); } } },
  { name: 'fern', N: 128, slots: 7, range: 44, H: 0.7, simple: 11, shadow: true, mesh: (p, far) => { // a shuttlecock of arching fronds, each a feather of narrow leaflets
    const F = far ? 8 : 11;
    for (let f = 0; f < F; f++) {
      const a = (f / F) * 6.283 + p.r() * 0.5, L = 0.5 + 0.42 * p.r(), up = 1.25 + 0.55 * p.r(), o: Vec3 = [Math.cos(a), 0, Math.sin(a)], sd: Vec3 = [-o[2], 0, o[0]], at = (t: number): Vec3 => { const x = L * (0.72 * t + 0.28 * t * t), y = L * (up * t - (up - 0.42) * t * t); return [o[0] * x, y + 0.02, o[2] * x]; }, wide = (t: number): number => L * (0.19 * Math.sin(P * Math.min(1, t ** 0.7 * 0.97)) + 0.012), along = (t: number): Vec3 => norm(add(at(Math.min(1, t + 0.02)), mul(at(Math.max(0, t - 0.02)), -1))), green = 0.8 + 0.4 * p.r();
      if (!far) { p.ink([0.06, 0.07, 0.02]); p.stalk([at(0), at(0.35), at(0.7), at(1)], 0.004, 0.0012); }
      const n = far ? 7 : 21; for (let i = 1; i < n; i++) { const t = 0.12 + 0.88 * (i / n), w = wide(t), d = along(t); for (const k of [-1, 1]) { p.ink(mul([0.045 + 0.025 * p.r() + 0.02 * t, 0.115 + 0.03 * p.r(), 0.024], green), 0.75, 0.35 + 0.65 * t); p.leaf(at(t), add(add(mul(sd, k), mul(d, 0.55)), [0, -0.12, 0]), [0, 1, 0], w, far ? (u: number): number => 0.4 * (1 - u) : (u: number): number => 0.17 * (1 - u) ** 0.8, 0.5, far ? 1 : 2, 0.15, 0.8); } }
    }
  } },
  { name: 'bush', N: 64, slots: 5, range: 105, H: 1.4, simple: 26, shadow: true, mesh: (p, far) => bush(p, SPRIG.roundClump, SPRIG.lightClump, 1.0, [0.62, 0.76, 0.72], far) },
  { name: 'berry', N: 64, slots: 3, range: 95, H: 1.2, simple: 24, shadow: true, mesh: (p, far) => bush(p, SPRIG.bloomMore, SPRIG.roundClump, 0.8, [0.92, 0.84, 0.9], far) },
  { name: 'fir', N: 64, slots: 7, range: 105, H: 1.9, simple: 22, shadow: true, mesh: (p, far) => { // a stunted spruce of the snow line, its boughs bent by the load
    const W = far ? 6 : 10; p.ink([0.1, 0.07, 0.045], 0, 0.6, 0, 0); p.stalk([[0, -0.2, 0], [0.03, 0.9, 0.02], [0, 1.86, 0]], 0.05, 0.007, far ? 3 : 6);
    for (let i = 0; i < W; i++) { const t = i / (W - 1), y = 0.2 + 1.42 * t ** 0.92, L = (0.66 * (1 - t) ** 0.8 + 0.1) * (0.85 + 0.3 * p.r()), n = far ? 5 : Math.round(9 - 4 * t); for (let k = 0; k < n; k++) { const a = (k / n) * 6.2832 + i * 0.83 + p.r() * 0.35, d = norm([Math.cos(a), -0.42 + 0.95 * t, Math.sin(a)]); spray(p, [d[0] * 0.02, y, d[2] * 0.02], d, [0, 1, 0], L * (far ? 1.15 : 0.85), L * (0.9 + 0.2 * p.r()), SPRIG.spruce[k % 2], 0.35 + 0.2 * t, 1, 0.3 - 0.2 * t); } }
    for (let k = 0; k < 3; k++) { const a = k * 1.047; spray(p, [0, 1.5, 0], [0, 1, 0], [Math.cos(a), 0, Math.sin(a)], 0.26, 0.5, SPRIG.spruce[0], 0.8, 1, 0); }
  } },
  { name: 'log', N: 64, slots: 2, range: 85, H: 1, simple: 20, shadow: true, mesh: (p, far) => log(p, 3.4, 0.24, MAT.barkOak, far) },
  { name: 'stump', N: 64, slots: 2, range: 70, H: 1, simple: 20, shadow: true, mesh: (p, far) => { const n = far ? 7 : 14; p.ink([0, 0, 0], 0, 1, MAT.barkOak + 1, 1); round(p, [[0, -0.25, 0], [0, 0.05, 0], [0, 0.25, 0], [0.01, 0.46, 0]], [0.52, 0.4, 0.31, 0.28], n, 0.18); p.ink([0.3, 0.22, 0.13], 0, 0.9, MAT.planks + 1, 1); const c = p.m.vert([0.01, 0.45, 0], [0, 1, 0], 0.5, 0.5); for (let k = 0; k <= n; k++) { const a = (k / n) * 2 * P; p.m.vert([0.01 + Math.cos(a) * 0.285, 0.47 + 0.02 * Math.sin(a * 5), -Math.sin(a) * 0.285], [0, 1, 0], 0.5 + Math.cos(a) * 0.1, 0.5 + Math.sin(a) * 0.1); } for (let k = 0; k < n; k++) p.m.tri(c, c + 1 + k, c + 2 + k); } },
  { name: 'drift', N: 64, slots: 2, range: 70, H: 1, simple: 20, shadow: true, mesh: (p, far) => { // a bleached trunk, half sunk, with its torn root end and two broken limbs
    const wood = (): Plant => p.ink([0, 0, 0], 0, 1, MAT.barkOak + 1, 1), S = far ? 6 : 12; wood(); round(p, [[-1.55, 0.02, 0.05], [-1.0, 0.07, 0.1], [-0.35, 0.1, 0.02], [0.35, 0.13, -0.08], [0.95, 0.12, -0.02], [1.3, 0.16, 0.05]], [0.05, 0.085, 0.115, 0.135, 0.17, 0.2], S, 0.13, 0.45);
    for (let i = 0; i < (far ? 3 : 7); i++) { const a = -0.9 + (i / (far ? 2 : 6)) * 3.6, L = 0.3 + 0.28 * p.r(), o: Vec3 = [1.24, 0.17, 0.05]; wood(); round(p, [o, add(o, [0.16, Math.sin(a) * L * 0.5, Math.cos(a) * L * 0.5]), add(o, [0.2 + 0.18 * p.r(), Math.sin(a) * L + 0.05, Math.cos(a) * L])], [0.1, 0.05, 0.012], far ? 3 : 6, 0.1, 0.45); }
    wood(); round(p, [[-0.5, 0.12, 0.03], [-0.72, 0.3, 0.2], [-0.78, 0.55, 0.36], [-0.95, 0.72, 0.42]], [0.07, 0.05, 0.035, 0.012], far ? 3 : 7, 0.08, 0.45); wood(); round(p, [[0.2, 0.1, -0.1], [0.05, 0.16, -0.4], [0.12, 0.12, -0.72]], [0.065, 0.045, 0.015], far ? 3 : 7, 0.08, 0.45); wood(); round(p, [[-0.76, 0.44, 0.3], [-0.6, 0.6, 0.46]], [0.025, 0.008], far ? 3 : 5, 0, 0.45);
  } },
  { name: 'cap', N: 256, slots: 3, range: 17, H: 0.2, simple: 6, shadow: false, mesh: (p, far) => { for (let i = 0; i < 5; i++) { const a = i * 2.4, q = 0.05 * Math.sqrt(i), h = 0.07 + 0.06 * p.r(), w = 0.028 + 0.022 * p.r(), c: Vec3 = [Math.cos(a) * q, 0, Math.sin(a) * q], t: Vec3 = [c[0] * 1.2, h, c[2] * 1.2]; p.ink([0.62, 0.55, 0.42], 0.3, 1, 0, 1); p.stalk([c, mul(add(c, t), 0.5), t], w * 0.28, w * 0.2, far ? 3 : 6); p.ink([0.5, 0.15, 0.04], 0.25, 1, 0, 1); p.dome(t, [0.1, 1, 0], w, w * 0.75, far ? 6 : 10, far ? 2 : 3); if (far) continue; p.ink([0.5, 0.42, 0.3], 0.3, 0.6, 0, 1); p.dome(t, [0, -1, 0], w * 0.96, w * 0.12, 10, 1); for (let k = 0; k < 6; k++) { const b = k * 2.4, e = 0.75 * Math.sqrt(k / 6); p.ink([0.8, 0.72, 0.55], 0, 1, 0, 1); p.dome([t[0] + Math.cos(b) * w * e * 0.9 + 0.001, t[1] + w * 0.75 * Math.sqrt(1 - e * e) * 0.99, t[2] + Math.sin(b) * w * e * 0.9], norm([Math.cos(b) * e, 1, Math.sin(b) * e]), w * 0.11, w * 0.06, 5, 1); } } } },
  { name: 'pad', N: 128, slots: 6, range: 64, H: 1, simple: 13, shadow: false, mesh: (p, far) => {
    for (let i = 0; i < 6; i++) { // round leaves with a notch, flat on the water
      const a = i * 2.4 + p.r() * 0.6, q = 0.3 * Math.sqrt(i), R = 0.13 + 0.1 * p.r(), c: Vec3 = [Math.cos(a) * q, 0.004 + 0.003 * i, Math.sin(a) * q], n = far ? 7 : 20, cut = p.r() * 6.283, old = p.r() > 0.8, col: Vec3 = old ? [0.17, 0.12, 0.03] : [0.05 + 0.03 * p.r(), 0.125 + 0.03 * p.r(), 0.026], curl = 0.03 * p.r();
      p.ink(mul(col, 1.5), 0.35, 1, 0, 1); const o = p.m.vert(c, [0, 1, 0], 0.5, 0.5), rings = far ? [1] : [0.55, 1], b = p.m.count;
      for (const g of rings) for (let k = 0; k <= n; k++) { const w = cut + 0.13 + (6.283 - 0.26) * (k / n), e = R * g * (1 + 0.035 * Math.sin(w * 5 + i)); p.ink(mul(col, g < 1 ? 1.12 : 0.8 + (k % 2) * 0.2), 0.35, 1, 0, 1); p.m.vert([c[0] + Math.cos(w) * e, c[1] + curl * g ** 6 * (0.5 + 0.5 * Math.sin(w * 2 + i)), c[2] - Math.sin(w) * e], norm([-Math.cos(w) * 0.16 * g, 1, Math.sin(w) * 0.16 * g]), 0.5, 0.5); }
      for (let k = 0; k < n; k++) { p.m.tri(o, b + k, b + k + 1); if (!far) p.m.quad(b + k, b + n + 1 + k, b + n + 2 + k, b + k + 1); }
    }
    const c: Vec3 = [0.16, 0.03, -0.08], up = norm([0.1, 1, 0.12]); if (far) { p.ink([0.8, 0.62, 0.66], 0.5, 0.95, 0, 1); p.dome(c, up, 0.06, 0.05, 6, 1); } else { for (const [n, L, lift] of [[9, 0.085, 0.25], [8, 0.074, 0.75], [6, 0.055, 1.6]] as const) for (let i = 0; i < n; i++) { const a = (i / n) * 6.283 + lift, u = norm(cross(up, [0, 0, 1])), v = cross(up, u); p.ink([0.84, 0.66 + 0.06 * lift, 0.7 + 0.04 * lift], 0.7, 1, 0, 1); p.leaf(c, add(add(mul(u, Math.cos(a)), mul(v, Math.sin(a))), mul(up, lift)), up, L, (t) => 0.3 * Math.sin(Math.min(1, t * 0.94 + 0.06) * Math.PI) ** 0.7, -0.5, 3, 0.35, 0.65); } p.ink([0.8, 0.5, 0.05], 0.2, 1, 0, 1); p.dome(mad(c, up, 0.012), up, 0.016, 0.02, 7, 2); }
  } },
  { name: 'stone', N: 128, slots: 9, range: 42, H: 1, simple: 9, shadow: false, mesh: (p, far) => {
    for (let i = 0; i < 11; i++) { // washed stones, from an egg to a loaf
      const a = i * 2.4 + p.r(), q = 0.42 * Math.sqrt((i + 0.4 * p.r()) / 11), r = 0.022 + 0.085 * p.r() ** 2.6 + (i ? 0 : 0.05), S = far ? 5 : 9, T = far ? 2 : 4, e: Vec3 = [1 + 0.35 * p.r(), 0.5 + 0.3 * p.r(), 0.8 + 0.2 * p.r()], w0 = p.r() * 6.283, tone = 0.6 + 0.75 * p.r(), warm = p.r(), b = p.m.count, u0 = p.r();
      for (let j = 0; j <= T; j++) { const y = -0.35 + 1.35 * (j / T), h = Math.sqrt(Math.max(0, 1 - y * y)); for (let k = 0; k <= S; k++) { const f = (k / S) * 6.2832, bump = 1 + 0.1 * Math.sin(f * 2 + i) + 0.06 * Math.sin(f * 3 + i * 2 + y * 3), n: Vec3 = [Math.cos(f) * h, y, Math.sin(f) * h], x = n[0] * e[0] * bump, z = n[2] * e[2] * bump; p.ink([0.5 * tone * (1 + 0.16 * warm), 0.5 * tone, 0.5 * tone * (1 - 0.16 * warm)], 0, 0.45 + 0.55 * Math.min(1, (y + 0.35) * 1.4), MAT.rock + 1, 1); p.m.vert([Math.cos(a) * q + (x * Math.cos(w0) - z * Math.sin(w0)) * r, y * e[1] * r, Math.sin(a) * q + (x * Math.sin(w0) + z * Math.cos(w0)) * r], norm([(n[0] / e[0]) * Math.cos(w0) - (n[2] / e[2]) * Math.sin(w0), n[1] / e[1], (n[0] / e[0]) * Math.sin(w0) + (n[2] / e[2]) * Math.cos(w0)]), u0 + (k / S) * r * 4, u0 + j * r * 1.2); } }
      for (let j = 0; j < T; j++) for (let k = 0; k < S; k++) { const v = b + j * (S + 1) + k; p.m.quad(v, v + S + 1, v + S + 2, v + 1); }
    }
  } },
  { name: 'litter', N: 128, slots: 14, range: 26, H: 1, simple: 8, shadow: false, mesh: (p, far) => { // last year's leaves, flat on the forest floor, a few standing on edge
    const n = far ? 13 : 26;
    for (let i = 0; i < n; i++) {
      const a = i * 2.4 + p.r(), q = 0.62 * Math.sqrt((i + 0.5) / n) * (0.8 + 0.4 * p.r()), L = (far ? 0.085 : 0.06) + 0.035 * p.r(), b = p.r() * 6.283, up = i % 5 === 4 ? 0.8 : 0.12 + 0.2 * p.r(), pick = p.r(), col: Vec3 = pick < 0.3 ? [0.3, 0.13, 0.035] : pick < 0.55 ? [0.42, 0.25, 0.05] : pick < 0.8 ? [0.17, 0.09, 0.045] : pick < 0.92 ? [0.36, 0.08, 0.03] : [0.24, 0.23, 0.06];
      p.ink(mul(col, 0.75 + 0.5 * p.r()), 0.35, 0.85, 0, 1); p.leaf([Math.cos(a) * q, 0.006 + 0.012 * p.r(), Math.sin(a) * q], [Math.cos(b), up, Math.sin(b)], [Math.cos(b + 1.6) * 0.3, 1, Math.sin(b + 1.6) * 0.3], L, petal(0.42), 0.9 * (p.r() - 0.3), far ? 1 : 3, 0.3, 0.75);
    }
    if (!far) for (let i = 0; i < 3; i++) { const a = p.r() * 6.283, b = p.r() * 6.283, o: Vec3 = [Math.cos(a) * 0.35, 0.015, Math.sin(a) * 0.35], L = 0.16 + 0.2 * p.r(), d: Vec3 = [Math.cos(b), 0.08, Math.sin(b)]; p.ink([0.09, 0.062, 0.04], 0, 0.9, 0, 1); p.stalk([o, add(mad(o, d, L * 0.5), [0, 0.012, 0]), mad(o, d, L)], 0.007, 0.003, 4); p.stalk([mad(o, d, L * 0.45), add(mad(o, d, L * 0.7), [-d[2] * 0.06, 0.03, d[0] * 0.06])], 0.004, 0.002, 3); } // twigs
  } },
  { name: 'wrack', N: 128, slots: 12, range: 32, H: 1, simple: 9, shadow: false, mesh: (p, far) => { // what the last high water left: weed, shells, a star
    const n = far ? 5 : 11;
    for (let i = 0; i < n; i++) { const x = (i / (n - 1) - 0.5) * 1.5, z = 0.1 * Math.sin(i * 1.9) + 0.12 * (p.r() - 0.5), a = p.r() * 6.283; for (let k = 0; k < (far ? 2 : 4); k++) { const b = a + k * 1.7, L = 0.13 + 0.16 * p.r(); p.ink(p.r() < 0.3 ? [0.075, 0.075, 0.018] : [0.045, 0.028, 0.014], 0.35, 0.8, 0, 1); p.leaf([x, 0.006 + 0.01 * k, z], [Math.cos(b), 0.12, Math.sin(b)], [0, 1, 0], L, (t) => 0.1 * (0.6 + 0.5 * Math.sin(t * 9 + k)) * (1 - 0.7 * t), 0.5 * (p.r() - 0.2), far ? 2 : 5, 0.4, 0.8); } }
    for (let i = 0; i < (far ? 2 : 4); i++) { const x = (p.r() - 0.5) * 1.3, z = 0.16 + 0.26 * p.r() * (i % 2 ? 1 : -1), w = 0.022 + 0.022 * p.r(), c: Vec3 = [x, 0.004, z], a = p.r() * 6.283, kind = i % 3, col: Vec3 = kind === 0 ? [0.72, 0.52, 0.42] : kind === 1 ? [0.75, 0.7, 0.6] : [0.42, 0.24, 0.22];
      if (far || kind === 1) { p.ink(col, 0.1, 1, 0, 1); p.dome(c, [0, 1, 0], w, w * 0.6, far ? 5 : 9, 2); continue; }
      const m = p.m, S = 13, b0 = m.count; for (let j = 0; j <= 4; j++) for (let k = 0; k <= S; k++) { const t = j / 4, f = (k / S - 0.5) * 2.5, rad = w * 1.7 * t, rib = 1 + 0.07 * (k % 2) * t, y = w * 0.75 * Math.sin(t * 2.4) * Math.cos(f * 0.8) + 0.003, x1 = Math.sin(f) * rad * rib, z1 = Math.cos(f) * rad * rib; p.ink(mul(col, (k % 2 ? 0.75 : 1.08) * (0.75 + 0.35 * t)), 0.1, 0.75 + 0.25 * t, 0, 1); m.vert([c[0] + x1 * Math.cos(a) - z1 * Math.sin(a), y, c[2] + x1 * Math.sin(a) + z1 * Math.cos(a)], norm([x1 * 9, 0.6, z1 * 9]), 0, 0); } // ribbed fan
      for (let j = 0; j < 4; j++) for (let k = 0; k < S; k++) { const v = b0 + j * (S + 1) + k; m.quad(v, v + 1, v + S + 2, v + S + 1); } }
    if (!far) { const c: Vec3 = [0.52, 0.01, -0.3]; for (let k = 0; k < 5; k++) { const a = k * 1.2566; p.ink([0.62, 0.22, 0.09], 0.15, 0.95, 0, 1); p.leaf(c, [Math.cos(a), 0.1, Math.sin(a)], [0, 1, 0], 0.075, (t) => 0.2 * (1 - t * 0.75), 0.5, 4, -0.5, 0.85); } }
  } },
  { name: 'thorn', N: 128, slots: 4, range: 60, H: 0.5, simple: 13, shadow: true, mesh: (p, far) => { // a grey thorny cushion with small dry stars
    const n = far ? 44 : 190; p.ink([0.17, 0.155, 0.09], 0, 0.55, 0, 1); p.dome([0, -0.03, 0], [0, 1, 0], 0.225, 0.13, 9, 3);
    for (let i = 0; i < n; i++) { const y = 0.05 + 0.95 * ((i + 0.5) / n), a = i * 2.4, w = Math.sqrt(1 - y * y), d: Vec3 = [Math.cos(a) * w, y, Math.sin(a) * w], e = norm(add(d, [(p.r() - 0.5) * 0.7, 0.15, (p.r() - 0.5) * 0.7])), o: Vec3 = [d[0] * 0.21, d[1] * 0.12 - 0.02, d[2] * 0.21]; p.ink(mul([0.27, 0.25, 0.15], 0.7 + 0.6 * p.r()), 0.4, 0.55 + 0.45 * y, 0, 0.6); p.leaf(o, e, d, 0.13 + 0.07 * p.r(), blade(far ? 0.12 : 0.055), 0.25, far ? 1 : 2, 0.3, 0.6);
      if (i % (far ? 9 : 11) === 0) { p.ink([0.62, 0.42, 0.2], 0.4, 1, 0, 0.6); p.dome(mad(o, e, 0.16), e, 0.02, 0.012, 6, 1); } }
  } },
  { name: 'quill', N: 128, slots: 5, range: 62, H: 1.15, simple: 12, shadow: true, mesh: (p, far) => { // tall dry stalks with round seed heads at the joints
    for (let q = 0; q < 3; q++) { const a = q * 2.2 + p.r(), H = 0.75 + 0.5 * p.r(), s: Vec3[] = [0, 0.35, 0.7, 1].map((t) => [Math.cos(a) * (0.05 + 0.16 * t * t), H * t, Math.sin(a) * (0.05 + 0.16 * t * t)]); p.ink([0.36, 0.25, 0.13], 0.1, 0.9); p.stalk(far ? [s[0], s[2], s[3]] : s, 0.009, 0.004, far ? 3 : 5);
      for (let j = 1; j < 5; j++) { const t = 0.42 + 0.145 * j, i = Math.min(2, Math.floor(t * 3)), f = t * 3 - i, c = add(mul(s[i], 1 - f), mul(s[i + 1], f)), w = 0.034 * (1.35 - t * 0.7); p.ink([0.31, 0.19, 0.09], 0.25, 0.9); p.dome(c, norm([Math.cos(a) * 0.2, 1, Math.sin(a) * 0.2]), w, w * 0.95, far ? 5 : 8, far ? 1 : 2); if (!far) { p.ink([0.2, 0.12, 0.06], 0.15, 0.65); p.dome(c, [0, -1, 0], w, w * 0.6, 8, 1); } } }
    for (let i = 0; i < (far ? 4 : 9); i++) { const a = i * 2.4; p.ink([0.3, 0.27, 0.12], 0.4, 0.8); p.leaf([0, 0.01, 0], [Math.cos(a), 0.5, Math.sin(a)], [0, 1, 0], 0.26 * (0.7 + 0.5 * p.r()), blade(0.07), 1.1, far ? 1 : 3, 0.4, 0.4); }
  } },
  { name: 'snag', N: 128, slots: 3, range: 75, H: 1.3, simple: 16, shadow: true, mesh: (p, far) => { // a leafless grey shrub, bleached by the sun
    const twig = (o: Vec3, d: Vec3, L: number, r: number, depth: number): void => { const m1 = add(mad(o, d, L * 0.5), [(p.r() - 0.5) * 0.1 * L, 0.05 * L, (p.r() - 0.5) * 0.1 * L]), e = mad(m1, norm(add(d, [(p.r() - 0.5) * 0.6, 0.15, (p.r() - 0.5) * 0.6])), L * 0.5); p.ink(mul([0.3, 0.26, 0.215], 0.75 + 0.4 * p.r()), 0, 0.55 + 0.45 * Math.min(1, e[1]), 0, 0.8); p.stalk([o, m1, e], r, r * 0.55, depth > 1 ? (far ? 3 : 6) : 3); if (depth > 0) for (let k = 0; k < (depth > 1 ? 3 : far ? 1 : 2); k++) { const a = p.r() * 6.283, b = norm(add(mul(d, 0.8), [Math.cos(a) * 0.75, 0.25, Math.sin(a) * 0.75])); twig(k ? e : m1, b, L * (0.55 + 0.25 * p.r()), r * 0.55, depth - 1); } };
    for (let i = 0; i < 4; i++) { const a = i * 1.7 + p.r(); twig([Math.cos(a) * 0.04, -0.05, Math.sin(a) * 0.04], norm([Math.cos(a) * 0.65, 1, Math.sin(a) * 0.65]), 0.5 + 0.2 * p.r(), 0.022, 2); }
  } },
];
const K = Object.fromEntries(SPECS.map((s, i) => [s.name, i])), KINDS = SPECS.length;
/** First column of every kind in the verdict texture; kinds of one grid are neighbours. */
const COL = SPECS.map((_, i) => SPECS.slice(0, i).reduce((n, s) => n + s.slots, 0));
function round(p: Plant, pts: Vec3[], rad: number[], sides: number, lump: number, tile = 0.9): void {
  const b = p.m.count; let side = norm(cross(add(pts[1], mul(pts[0], -1)), [0.2, 0.3, 1])), run = 0; const ph = p.r() * 6;
  pts.forEach((c, i) => { const d = norm(add(pts[Math.min(pts.length - 1, i + 1)], mul(pts[Math.max(0, i - 1)], -1))); side = norm(mad(side, d, -(side[0] * d[0] + side[1] * d[1] + side[2] * d[2]))); const u = cross(d, side); if (i) run += Math.hypot(c[0] - pts[i - 1][0], c[1] - pts[i - 1][1], c[2] - pts[i - 1][2]); for (let k = 0; k <= sides; k++) { const a = (k / sides) * 6.2832, n = add(mul(side, Math.cos(a)), mul(u, Math.sin(a))); p.shade(0.65 + 0.35 * Math.max(0, n[1])); p.m.vert(mad(c, n, rad[i] * (1 + lump * Math.sin(a * 3 + ph + i))), n, (k / sides) * Math.max(1, Math.round((6.283 * rad[0]) / tile)), run / tile); } });
  for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k < sides; k++) { const q = b + i * (sides + 1) + k; p.m.quad(q, q + 1, q + sides + 2, q + sides + 1); }
}
function log(p: Plant, L: number, R: number, layer: number, far: boolean): void {
  const S = far ? 7 : 14;
  p.ink([0, 0, 0], 0, 1, layer + 1, 1); const pts = [0, 0.25, 0.5, 0.75, 1].map((t) => [(t - 0.5) * L, R * 0.72 + 0.05 * Math.sin(t * 4), 0.08 * Math.sin(t * 5)] as Vec3); round(p, pts, [R * 1.08, R, R * 0.96, R * 0.9, R * 0.8], S, 0.06, 0.55);
  for (const e of [0, 4]) { const s = e ? 1 : -1, r = e ? R * 0.8 : R * 1.08; p.ink([0, 0, 0], 0, 0.75, MAT.planks + 1, 1); const c = p.m.vert([pts[e][0] + s * 0.02, pts[e][1], pts[e][2]], [s, 0, 0], 0.4, 0.4), q: number[] = []; for (let k = 0; k <= S; k++) { const a = (k / S) * 6.2832; q.push(p.m.vert([pts[e][0], pts[e][1] + Math.sin(a) * r, pts[e][2] + Math.cos(a) * r], [s, 0, 0], 0.4 + Math.cos(a) * 0.12, 0.4 + Math.sin(a) * 0.12)); } for (let k = 0; k < S; k++) p.m.tri(c, q[k], q[k + 1]); }
  p.ink([0, 0, 0], 0, 1, layer + 1, 1); round(p, [[0.5, R * 1.3, 0.05], [0.62, R * 2.2, 0.2], [0.66, R * 2.7, 0.24]], [0.06, 0.045, 0.03], 6, 0);
  if (!far) for (let i = 0; i < 9; i++) { const x = (p.r() - 0.5) * L * 0.8, a = 0.2 + p.r() * 1.2; p.ink([0.42, 0.27, 0.12], 0.4, 0.9, 0, 1); p.dome([x, R * 0.72 + Math.sin(a) * R * 0.92, Math.cos(a) * R * 0.92 + 0.08 * Math.sin((x / L + 0.5) * 5)], norm([0, 0.9, 0.4]), 0.06 + 0.05 * p.r(), 0.025, 8, 1); }
}
/** A needle spray along d, its flat side towards `face`, the tip sagging. */
function spray(p: Plant, o: Vec3, d: Vec3, face: Vec3, w: number, L: number, lay: number, ao0: number, ao1: number, droop: number): void {
  const m = p.m, sd = norm(cross(d, face)), n = cross(sd, d), b = m.count, tone = p.r();
  for (let j = 0; j < 3; j++) { const t = j / 2, c = add(mad(o, d, L * t), [0, -droop * L * t * t, 0]); for (const k of [0, 1]) { m.A = [ao0 + (ao1 - ao0) * t, 0.4, tone, (SPRIG0 + lay + 1) / 255]; m.B = [0.7, 0.78, 0.76, 0]; m.vert(mad(c, sd, (k - 0.5) * w), norm([n[0] + d[0] * 0.6, n[1] + 0.35, n[2] + d[2] * 0.6]), k, t); } }
  for (let j = 0; j < 2; j++) { const q = b + j * 2; m.quad(q, q + 1, q + 3, q + 2); }
}
function bush(p: Plant, layer: number, other: number, H: number, k: Vec3, far: boolean): void {
  const cards = far ? 4 : 9;
  const puffs: Array<[Vec3, number]> = [[[0, 0.55 * H, 0], 0.55]]; for (let i = 0; i < 7; i++) { const a = i * 2.4; puffs.push([[Math.cos(a) * 0.52, (0.34 + 0.32 * p.r()) * H, Math.sin(a) * 0.52], 0.36 + 0.1 * p.r()]); }
  if (!far) for (let i = 0; i < 5; i++) { const a = i * 1.26, t: Vec3 = [Math.cos(a) * 0.4, 0.6 * H, Math.sin(a) * 0.4]; p.ink([0.09, 0.065, 0.04], 0); p.stalk([[0, -0.1, 0], mul(t, 0.5), t], 0.022, 0.008, 5); }
  puffs.forEach(([c, r], q) => { for (let i = 0; i < cards; i++) { const y = 1 - (1.45 * (i + 0.5)) / cards, a = i * 2.4 + q, w = Math.sqrt(Math.max(0, 1 - y * y)), n: Vec3 = [Math.cos(a) * w, y, Math.sin(a) * w], o = mad(c, n, r * 0.62), s = r * (far ? 2.0 : 1.5), d = norm(cross(n, [Math.sin(a * 3), 0.4, Math.cos(a * 3)])), sd = cross(d, n), m = p.m, lay = SPRIG0 + (p.r() > 0.75 ? other : layer); const b = m.count, tone = p.r();
    for (let j = 0; j < 4; j++) { const u = j & 1, v = j >> 1, x = mad(mad(o, sd, (u - 0.5) * s), d, (v - 0.5) * s), nn = norm(add(n, add(mul(sd, (u - 0.5) * 1.5), mul(d, (v - 0.5) * 1.5)))); m.A = [(0.4 + 0.6 * Math.min(1, Math.max(0, x[1] / (0.9 * H)))) * (0.75 + 0.25 * y), 0.6, tone, (lay + 1) / 255]; m.B = [Math.sqrt(k[0]) * 0.8, Math.sqrt(k[1]) * 0.8, Math.sqrt(k[2]) * 0.8, 0]; m.vert(x, nn, u, v); } m.quad(b, b + 1, b + 3, b + 2); } });
}

const WOOD = (k: string): string => `(${k} >= ${K.log} && ${k} <= ${K.drift} || ${k} == ${K.stone} || ${k} == ${K.litter} || ${k} == ${K.wrack})`;
/** Judge: one pixel per slot. r = how well it does there 0..1 (0 = nothing), g = size / 2. */
const JUDGE_VS = `#version 300 es
precision highp float; precision highp int; layout(location=5) in uint aCell; uniform float uRows; flat out uint vCell;
void main() { vCell = aCell; gl_Position = vec4(float(gl_VertexID & 1) * 2.0 - 1.0, (float(gl_InstanceID) + float(gl_VertexID >> 1)) / uRows * 2.0 - 1.0, 0.0, 1.0); }`;
const JUDGE_FS = `#version 300 es
precision highp float; precision highp int; flat in uint vCell; uniform int uCol; uniform float uGrid; uniform highp samplerCube uMask; out vec4 o;
${FIELD_GLSL}${CELL_GLSL}${TURF_GLSL}
float patchy(vec3 p, float off, float lo, float hi) { return smoothstep(lo, hi, textureLod(uNoise, p / 34.0 + off, 0.0).g * 0.65 + textureLod(uNoise, p / 11.0 + off, 0.0).r * 0.35); }
void main() {
  int c = int(gl_FragCoord.x) + uCol, k = ${COL.map((_, i) => (i < KINDS - 1 ? `c < ${COL[i + 1]} ? ${i} : ` : `${i}`)).join('')}, first = ${COL.map((c, i) => (i < KINDS - 1 ? `k == ${i} ? ${c} : ` : `${c}`)).join('')};
  uint id = hU(vCell * 31u + uint(c - first) * 7919u + uint(k) * 104729u); vec4 r = h4(id), q = h4(id ^ 0x3c6ef35fu);
  vec3 up = gridDir(CFACE(vCell), CIJ(vCell) + r.xy, uGrid); vec4 s, l = textureLod(uLifeV, up, 0.0), mk = textureLod(uMask, up, 0.0); vec3 gn = surfNormal(up, 0.7, s), root = up * (PR + s.r); float slope = dot(gn, up);
  vec4 big = textureLod(uNoise, root / 95.0, 0.0), mid = textureLod(uNoise, root / 13.0, 0.0), tf = turf(root, s, l, slope, big, mid);
  float meadow = tf.w < 0.5 ? tf.x : 0.0, dry = step(s.g, 0.02), soil = step(1.8, s.r) * dry, w = 0.0, size = k < ${K.plume} ? 0.72 + 1.25 * tf.y : 1.0;
  if (k == ${K.daisy}) w = meadow * (patchy(root, 0.0, 0.49, 0.56) + 0.03) * (1.0 - l.r * 0.8);
  else if (k == ${K.cup}) w = meadow * patchy(root, 0.31, 0.52, 0.58) * (1.0 - l.r);
  else if (k == ${K.spike}) w = meadow * patchy(root, 0.57, 0.515, 0.58) * (1.0 - l.r * 0.6);
  else if (k == ${K.butter}) w = meadow * (patchy(root, 0.77, 0.48, 0.56) + 0.05) * (1.0 - l.r * 0.5);
  else if (k == ${K.lace}) w = meadow * patchy(root, 0.13, 0.52, 0.6) * (1.0 - l.r * 0.4);
  else if (k == ${K.plume}) { w = max(meadow * (0.12 + 0.8 * patchy(root, 0.91, 0.5, 0.62)) * (0.5 + 0.8 * tf.z), tf.w == 1.0 ? tf.x * 0.8 : 0.0); size = 0.85 * (0.5 + tf.y); }
  else if (k == ${K.mace}) w = tf.w > 1.5 && tf.w < 2.5 ? tf.x * 0.8 : 0.0;
  else if (k == ${K.fern}) w = smoothstep(0.35, 0.8, l.r) * smoothstep(0.35, 0.55, l.g) * (0.25 + patchy(root, 0.2, 0.46, 0.58)) * smoothstep(0.72, 0.86, slope) * dry;
  else if (k == ${K.bush}) { w = (smoothstep(0.03, 0.3, l.r) * smoothstep(1.0, 0.5, l.r) * 0.5 + meadow * 0.09 * patchy(root, 0.44, 0.5, 0.56) + smoothstep(0.6, 1.0, l.r) * 0.12) * smoothstep(0.7, 0.82, slope) * soil; size = 0.8 + 0.6 * q.y; }
  else if (k == ${K.berry}) { w = (smoothstep(0.03, 0.25, l.r) * smoothstep(0.9, 0.45, l.r) * 0.3 + mk.b * 0.22) * smoothstep(0.72, 0.84, slope) * soil; size = 0.75 + 0.5 * q.y; }
  else if (k == ${K.fir}) { float dh = s.r - mix(37.0, -6.0, smoothstep(0.79, 0.965, abs(up.y))) + (big.r - 0.5) * 9.0; w = smoothstep(-15.0, -7.0, dh) * smoothstep(11.0, 3.0, dh) * smoothstep(0.66, 0.8, slope) * smoothstep(1.4, 2.2, s.r) * dry * (0.12 + 0.8 * patchy(root, 0.61, 0.46, 0.56)); size = 0.5 + 1.15 * q.y * q.y; }
  else if (k == ${K.log}) { w = smoothstep(0.35, 0.9, l.r) * 0.09 * smoothstep(0.82, 0.93, slope) * dry; size = 0.75 + 0.6 * q.y; }
  else if (k == ${K.stump}) { w = smoothstep(0.3, 0.9, l.r) * 0.1 * smoothstep(0.75, 0.9, slope) * dry + mk.b * 0.04; size = 0.8 + 0.6 * q.y; }
  else if (k == ${K.drift}) { w = smoothstep(0.1, 0.5, s.r) * smoothstep(2.0, 1.3, s.r) * 0.24 * smoothstep(0.85, 0.95, slope) * step(s.g, 0.05); size = 0.7 + 0.7 * q.y; }
  else if (k == ${K.pad}) { w = smoothstep(0.22, 0.4, s.g) * smoothstep(1.9, 1.2, s.g) * smoothstep(0.6, 1.0, s.r + s.g) * smoothstep(0.86, 0.95, slope) * patchy(root, 0.37, 0.47, 0.54) * (1.0 - smoothstep(0.02, 0.1, s.a)); size = 0.85 + 0.75 * q.y; }
  else if (k == ${K.stone}) { // where water has rolled them: beaches, banks and beds; and under steep ground
    vec3 e1, e2; basis(up, e1, e2); float wet = 0.0; for (int i = 0; i < 4; i++) { vec2 e = vec2(i & 1, i >> 1) * 2.0 - 1.0; wet = max(wet, textureLod(uSurfV, normalize(up + (e1 * e.x + e2 * e.y) * 1.1 / PR), 0.0).g); }
    float shore = smoothstep(-0.4, 0.0, s.r) * smoothstep(1.9, 0.9, s.r), bank = step(0.8, s.r) * smoothstep(0.02, 0.1, max(wet, s.g)) * smoothstep(0.7, 0.35, s.g);
    w = max(max(shore * 0.75 * patchy(root, 0.23, 0.42, 0.56), bank * 0.85), max(smoothstep(0.86, 0.74, slope) * smoothstep(0.6, 0.7, slope) * 0.35, 0.02)) * step(s.g, 0.7); size = 0.7 + 1.0 * q.y * q.y; }
  else if (k == ${K.litter}) { w = smoothstep(0.28, 0.75, l.r) * (0.35 + 0.65 * patchy(root, 0.52, 0.36, 0.5)) * smoothstep(0.7, 0.85, slope) * dry * smoothstep(3.0, 4.2, s.r) * smoothstep(34.0, 26.0, s.r); size = 0.85 + 0.5 * q.y; }
  else if (k == ${K.wrack}) { float line = 0.78 + (mid.r - 0.5) * 0.9 + (big.g - 0.5) * 0.5; w = max(smoothstep(0.13, 0.03, abs(s.r - line)) * 0.8, smoothstep(0.1, 0.02, abs(s.r - line - 0.42)) * 0.28) * smoothstep(0.9, 0.96, slope) * step(s.g, 0.03) * step(s.r, 1.7); size = 0.8 + 0.5 * q.y; }
  else if (k >= ${K.thorn}) { // dry land: where the turf gives up for want of water
    float arid = smoothstep(0.34, 0.2, l.g + (big.b - 0.5) * 0.1) * smoothstep(1.4, 2.4, s.r) * smoothstep(40.0, 28.0, s.r) * smoothstep(0.72, 0.86, slope) * dry * (1.0 - smoothstep(0.1, 0.4, groundSnow(up, s.r, slope))), p1 = patchy(root, k == ${K.thorn} ? 0.12 : k == ${K.quill} ? 0.43 : 0.79, 0.42, 0.56);
    w = arid * (k == ${K.thorn} ? 0.12 + 0.5 * p1 : k == ${K.quill} ? 0.05 + 0.6 * p1 : 0.05 + 0.3 * p1); size = 0.65 + 0.75 * q.y; }
  else w = smoothstep(0.45, 0.9, l.r) * patchy(root, 0.66, 0.5, 0.58) * 0.5 * dry * (1.0 - 0.92 * mk.g);
  // Ledges: a step of soil in a steep face carries a tuft, a small bush, a fern.
  if (k == ${K.bush} || k == ${K.plume} || k == ${K.fern}) { vec4 s3; float cliff = smoothstep(0.82, 0.7, dot(surfNormal(up, 4.5, s3), up)) * smoothstep(0.7, 0.84, slope) * smoothstep(4.0, 7.0, s.r) * smoothstep(38.0, 30.0, s.r) * smoothstep(0.18, 0.4, l.g) * dry; if (cliff > 0.05 && w < cliff * 0.6) { w = cliff * (k == ${K.plume} ? 0.7 : 0.45); size = k == ${K.bush} ? 0.32 + 0.4 * q.y : 0.7 + 0.4 * q.y; } }
  // Where life passes, flowers burst out everywhere the ground can bear them.
  float gift = giftAt(up), bear = smoothstep(1.5, 2.4, s.r) * smoothstep(0.7, 0.8, slope) * dry * (1.0 - smoothstep(0.05, 0.3, s.b)); if (k <= ${K.lace}) w = max(w, gift * bear * 0.55); else if (k == ${K.fern}) w = max(w, gift * bear * 0.3 * smoothstep(0.2, 0.6, l.r));
  float dead = max(smoothstep(0.1, 0.4, l.a) * (1.0 - gift), smoothstep(0.02, 0.1, s.b)), lost = k == ${K.pad} ? max(dead, step(s.g, 0.12)) : k == ${K.stone} ? 0.0 : k >= ${K.litter} ? max(dead, step(0.05, s.g)) : max(dead, step(0.05, s.g) * step(float(k), 5.5));
  w *= (k == ${K.stone} ? 1.0 - smoothstep(0.1, 0.3, s.b) : 1.0 - dead) * (1.0 - smoothstep(0.2, 0.5, mk.r)) * (k >= ${K.fern} && k < ${K.pad} && k != ${K.berry} ? 1.0 - 0.9 * mk.b * step(0.5, mk.g) : 1.0);
  if (k != ${K.stone}) { float dirt = buriedAt(up, (mid.b - 0.5) * 0.7) * (1.0 - gift); w *= 1.0 - dirt; lost = max(lost, dirt); }
  w *= step(mk.a, 0.2);
  o = vec4(smoothstep(0.0, 0.1, w - r.z), size * 0.5, lost, 1.0);
}`;
/** Once per plant and pass. In: cell; slot | kind << 5 | vigour << 10 | size << 18. */
const PLACE_VS = `#version 300 es
precision highp float; precision highp int; layout(location=0) in uvec2 aIn; uniform vec3 uKinds[${KINDS}]; uniform float uPx; out vec4 o0, o1, o2, o3, o4;
${FIELD_GLSL}${CELL_GLSL}
void main() {
  gl_Position = vec4(0.0); gl_PointSize = 1.0;
  int k = int((aIn.y >> 5u) & 31u); bool wood = ${WOOD('k')}; vec3 K = uKinds[k]; uint id = hU(aIn.x * 31u + (aIn.y & 31u) * 7919u + uint(k) * 104729u); vec4 r = h4(id), q = h4(id ^ 0x3c6ef35fu), s;
  float here = float((aIn.y >> 10u) & 255u) / 255.0, size = float(aIn.y >> 18u) / 127.5; vec3 up = gridDir(CFACE(aIn.x), CIJ(aIn.x) + r.xy, K.x), gn = surfNormal(up, 0.7, s), root = up * (PR + s.r); bool pad = k == ${K.pad}; if (pad) { root = up * (PR + s.r + max(s.g, 0.0) + 0.022 + 0.008 * sin(uT * 0.9 + r.z * 40.0)); gn = up; } float dist = distance(root, uEye);
  float fade = 1.0 - smoothstep(K.y * 0.72, K.y, dist + (q.x - 0.5) * K.y * 0.25);
  size *= (wood ? smoothstep(0.0, 0.4, here) : here * (2.0 - here)) * (wood ? step(0.02, fade) : smoothstep(0.0, 0.5, fade)) * (0.78 + 0.44 * q.z);
  vec3 T, B, g = wood ? normalize(gn + up * 0.15) : normalize(up * 1.5 + gn); basis(up, T, B); float a = r.w * 6.2831853; vec3 X = T * cos(a) + B * sin(a); if (wood) X = normalize(X - g * dot(X, g));
  vec3 L = vec3(0.0); if (!wood && !pad) { vec4 wd = windAt(root), pu = pushAt(root); float big = k >= ${K.bush} ? 1.0 : 0.0; L = wd.xyz * mix(0.42, 0.12, big) + cross(up, wd.xyz) * 0.12 * sin(uT * (3.0 + 2.0 * q.x) + a * 3.0) + pu.xyz * mix(0.9, 0.15, big) + (blastAt(up) + pullAt(up)) * mix(1.2, 0.5, big); }
  // Heads never shrink below about a pixel and a half: a far meadow keeps its colour.
  o0 = vec4(root, size); o1 = vec4(g, 1.0 - fade); o2 = vec4(X, q.y); o3 = vec4(L, q.w); float head = k == ${K.daisy} ? 0.034 : k == ${K.cup} ? 0.05 : k == ${K.butter} ? 0.02 : 0.12; o4 = vec4(k < ${K.plume} ? clamp(uPx * dist * 1.25 / head, 1.0, 1.9) : 1.0, k == ${K.fir} ? smoothstep(-13.0, 3.0, s.r - mix(37.0, -6.0, smoothstep(0.79, 0.965, abs(up.y)))) : k == ${K.stone} ? max(smoothstep(0.1, 0.6, textureLod(uLifeV, up, 0.0).a), soilAt(up)) : textureLod(uLifeV, up, 0.0).g, K.z, max(smoothstep(0.05, 0.35, textureLod(uLifeV, up, 0.0).a), singeAt(up) * (0.65 + 0.35 * q.x))); // how burnt; damp for moss, the snow on a fir, soot on a stone
}`;
const VS = `#version 300 es
precision highp float; precision highp int; ${MESH_IN}
layout(location=5) in vec4 i0; layout(location=6) in vec4 i1; layout(location=7) in vec4 i2; layout(location=8) in vec4 i3; layout(location=9) in vec4 i4; uniform mat4 uVP; uniform int uKind; uniform vec3 uEye; ${LENS_GLSL}
out float vVeil; out vec3 vP, vN; out vec2 vUv; out vec4 vA; out vec3 vC; flat out float vLay;
void main() {
  bool wood = ${WOOD('uKind')}; float H = i4.z, size = i0.w; vec3 up = normalize(i0.xyz), g = i1.xyz, X = i2.xyz, Z = cross(X, wood ? g : up), pos = aPos;
  if (i4.x > 1.0 && aPos.y > H * 0.6) { vec3 c = vec3(0.0, H * 0.94, 0.0); pos = c + (aPos - c) * i4.x; }
  pos *= size; vec3 L = aB.w > 0.5 ? vec3(0.0) : i3.xyz;
  float th = length(L); vec3 D = L / max(th, 1e-4); th = clamp(th, 1e-3, 1.5); float hh = H * size, y = clamp(pos.y / max(hh, 1e-3), 0.0, 1.2), an = th * y; vec2 c2 = hh * vec2(1.0 - cos(an), sin(an)) / th; if (pos.y < 0.0) c2.y = pos.y;
  vec3 lat = X * pos.x + Z * pos.z, M = D * cos(an) - g * sin(an), ax = D * sin(an) + g * cos(an); float al = dot(lat, D);
  vP = i0.xyz + D * c2.x + g * c2.y + M * al + (lat - D * al); vec3 nl = X * aNrm.x + Z * aNrm.z; float na = dot(nl, D); vN = normalize(M * na + (nl - D * na) + ax * aNrm.y);
  vec3 col = aB.rgb * aB.rgb; float bloom = max(col.r, col.b) - col.g * 0.75; if (uKind == ${K.cup} && bloom > 0.2) col = mix(col, vec3(0.86, 0.3, 0.1), step(0.75, i2.w)); if (uKind == ${K.spike} && bloom > 0.1) col = mix(col, col.zyx * vec3(1.1, 1.4, 1.1), step(0.7, i2.w));
  vLay = floor(aA.w * 255.0 + 0.5) - 1.0; vC = col * (0.8 + 0.4 * aA.z) * (0.88 + 0.24 * i3.w); if (i4.w > 0.0 && !wood && uKind != ${K.stone} && uKind != ${K.pad}) { vC = mix(vC, vLay >= 0.0 ? vC * vec3(1.15, 0.4, 0.34) : vec3(dot(vC, vec3(0.45, 0.45, 0.1))) * vec3(0.95, 0.62, 0.36), smoothstep(0.0, 0.5, i4.w)) * mix(1.0, 0.3, smoothstep(0.45, 1.0, i4.w)); } // dried brown, then black
  vA = vec4(aA.x, aA.y, i1.w, i4.y); vUv = aUv;
  gl_Position = uVP * vec4(vP, 1.0); vVeil = lensAt(vP);
}`;
const HEAD = `in float vVeil; in vec3 vP, vN; in vec2 vUv; in vec4 vA; in vec3 vC; flat in float vLay; uniform highp sampler2DArray uAtA, uAtB; uniform int uKind; uniform float uJit;`;
const FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int; ${lit}
${HEAD} uniform highp sampler3D uNoise; out vec4 o;
void main() {
  float veil = max(vVeil, uKind >= ${K.fern} ? vA.z : 0.0);
  if (veil > 0.0 && fract(52.9829189 * fract(dot(gl_FragCoord.xy + uJit, vec2(0.06711056, 0.00583715)))) < veil) discard;
  vec3 n = normalize(vN), V = normalize(uCam - vP), a = vC, up = normalize(vP); float ao = vA.x, thin = vA.y, ro = 0.8; bool wood = ${WOOD('uKind')};
  if (vLay >= 0.0) {
    vec3 k = vec3(vUv, vLay); bool leaf = vLay >= ${SPRIG0}.0; vec4 c = texture(uAtA, k, leaf ? -1.0 : 0.0), m = texture(uAtB, k); if (leaf && c.a * (1.0 + 0.2 * max(0.0, log2(max(length(dFdx(vUv)), length(dFdy(vUv))) * 512.0) - 1.0)) < 0.38) discard;
    vec3 dx = dFdx(vP), dy = dFdy(vP); vec2 ux = dFdx(vUv), uy = dFdy(vUv); vec3 px = cross(dy, n), py = cross(n, dx), T = px * ux.x + py * uy.x, B = px * ux.y + py * uy.y; vec2 t = m.xy * 2.0 - 1.0; n = normalize(n + (T * t.x + B * t.y) * inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12)));
    a = c.rgb * c.rgb; if (uKind == ${K.stone}) a = (a * 0.6 + 0.4 * dot(a, vec3(0.33))) * vC * mix(2.4, 0.7, vA.w); if (leaf) { a *= vC * 1.55; ro = 0.97; thin *= m.z; if (uKind == ${K.fir}) { float sn = vA.w * smoothstep(0.62, 0.95, dot(normalize(vN), up) * 0.75 + texture(uNoise, vP * 1.3).g * 0.55); a = mix(a * 0.8, vec3(0.8, 0.85, 0.92), sn); thin *= 1.0 - sn; } } else { thin = 0.0; ro = m.z; ao *= m.a; float moss = smoothstep(0.44, 0.62, texture(uNoise, vP * 0.7).g * 0.6 + dot(n, up) * 0.28) * smoothstep(0.3, 0.6, vA.w) * (uKind == ${K.drift} || uKind == ${K.stone} ? 0.0 : 1.0); a = mix(uKind == ${K.drift} ? vec3(dot(a, vec3(0.45))) * vec3(1.35, 1.25, 1.1) : a, vec3(0.055, 0.085, 0.018) * (0.6 + 0.8 * c.a), moss); }
  } else if (uKind == ${K.pad}) ro = vC.g > vC.b * 1.8 ? 0.42 : 0.8; else if (dot(n, V) < 0.0) n = -n;
  o = vec4(applyAir(litSurface(vP, n, a, ro, thin * 0.75, ao), vP), wood ? 0.95 : 0.6);
}`;

const ROOM = 1024, ROWS = 256; // cells remembered per grid, cells judged per go
/** The cells of one grid around the eye: what the GPU found there, and how far it has come up. */
class Bed {
  readonly cells: Patches; readonly cols: number; readonly col0: number;
  /** Records near to far, their distance; per record: centre + last frame seen; per record and column: verdict, size, present state. */
  order = new Uint16Array(ROOM); near = new Float32Array(ROOM); n = 0; readonly at = new Float32Array(ROOM * 3);
  readonly dark: boolean; private still = new Uint8Array(ROOM); // throws shadows; nothing here is growing or fading
  giving = 0; /** A weak card looks after one bed per frame; the others wait. */ wait(dt: number): void { this.waited += dt; }
   readonly lost: Uint8Array; readonly want: Uint8Array; readonly size: Uint8Array; readonly now: Float32Array; readonly live: Uint8Array; readonly count = new Uint8Array(ROOM); readonly cell = new Uint32Array(ROOM);
  private stamp = new Uint32Array(ROOM); private known = new Uint8Array(ROOM); private where = new Map<number, number>(); private free = Array.from({ length: ROOM }, (_, i) => ROOM - 1 - i); private turn = 0;
  private tex: WebGLTexture; private fbo: WebGLFramebuffer; private vao: WebGLVertexArrayObject; private stream: Stream; private pbo: WebGLBuffer; private bytes: Uint8Array; private asked = new Uint32Array(ROWS); private rows = 0; private sync: WebGLSync | null = null;
  constructor(private gl: GL, readonly N: number, range: number, first: number, last: number) {
    this.cells = new Patches(N, range, ROOM - 24, 2); this.col0 = COL[first]; this.cols = COL[last] + SPECS[last].slots - this.col0; this.dark = SPECS.slice(first, last + 1).some((s) => s.shadow); const m = ROOM * this.cols;
    this.want = new Uint8Array(m); this.lost = new Uint8Array(m); this.size = new Uint8Array(m); this.now = new Float32Array(m); this.live = new Uint8Array(m); this.bytes = new Uint8Array(ROWS * this.cols * 4);
    this.tex = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, this.cols, ROWS);
    this.fbo = gl.createFramebuffer()!; gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.stream = new Stream(gl); this.vao = gl.createVertexArray()!; gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.stream.buf); gl.enableVertexAttribArray(5); gl.vertexAttribIPointer(5, 1, gl.UNSIGNED_INT, 4, 0); gl.vertexAttribDivisor(5, 1); gl.bindVertexArray(null);
    this.pbo = gl.createBuffer()!; gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo); gl.bufferData(gl.PIXEL_PACK_BUFFER, this.bytes.length, gl.STREAM_READ); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  }
  private waited = 0; // s since the last update
  update(f: Frame, H: Heights, range: number, judge: (rows: number, cols: number, col0: number, N: number) => void): void {
    const gl = this.gl, c = this.cells.gather(f.cam.pos, ALL, H, range), t = f.index + 1;
    if (this.sync && gl.getSyncParameter(this.sync, gl.SYNC_STATUS) === gl.SIGNALED) {
      gl.deleteSync(this.sync); this.sync = null; gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.bytes, 0, this.rows * this.cols * 4); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); this.take();
    }
    if (f.index % 32 === 0) for (const [id, r] of this.where) if (this.stamp[r] + 40 < t) { this.where.delete(id); this.free.push(r); }
    this.n = 0;
    for (let i = 0; i < c.n; i++) {
      const id = c.ids[i]; let r = this.where.get(id);
      if (r === undefined) {
        r = this.free.pop(); if (r === undefined) continue;
        this.where.set(id, r); this.cell[r] = id; this.known[r] = 0; this.count[r] = 0; this.now.fill(0, r * this.cols, (r + 1) * this.cols);
        const face = id >>> 24, x = (id & 4095) + 0.5, y = ((id >>> 12) & 4095) + 0.5, d = gridDir(face, x, y, this.N), rr = 300 + H.h[(face * H.n + Math.floor((y * H.n) / this.N)) * H.n + Math.floor((x * H.n) / this.N)]; this.at.set([d[0] * rr, d[1] * rr, d[2] * rr], r * 3);
      }
      this.stamp[r] = t; this.order[this.n] = r; this.near[this.n++] = c.near[i];
    }
    if (!this.sync && this.n) {
      // Cells never seen before first, then the others in turn: what changes (rain, fire, water) shows within a second.
      let k = 0; for (let i = 0; i < this.n && k < ROWS; i++) if (!this.known[this.order[i]]) this.asked[k++] = this.cell[this.order[i]];
      for (let i = 0; i < Math.min(48, this.n) && k < ROWS; i++) this.asked[k++] = this.cell[this.order[(this.turn = (this.turn + 1) % this.n)]];
      this.rows = k; this.stream.set(this.asked, k); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.viewport(0, 0, this.cols, ROWS);
      judge(ROWS, this.cols, this.col0, this.N); gl.bindVertexArray(this.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, k); gl.bindVertexArray(null);
      if (f.index < 2) { gl.readPixels(0, 0, this.cols, k, gl.RGBA, gl.UNSIGNED_BYTE, this.bytes); this.take(); }
      else { gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo); gl.readPixels(0, 0, this.cols, k, gl.RGBA, gl.UNSIGNED_BYTE, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); this.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    // Growing takes about a second and a half (half a second where life passes); what the ground no longer feeds fades over half a minute, what burns or drowns is gone at once.
    const dt = f.dt + this.waited, up = dt * (this.giving > 0.05 ? 480 : 170), w = this.cols; this.waited = 0;
    for (let i = 0; i < this.n; i++) { const r = this.order[i], o = r * w; if (this.still[r]) continue; this.still[r] = 1; for (let j = 0; j < this.count[r]; j++) { const q = o + this.live[o + j], d = this.want[q] - this.now[q]; if (d) this.still[r] = 0; if (d) this.now[q] += Math.max(-dt * (this.lost[q] > 100 ? 600 : 9), Math.min(up, d)); } }
  }
  private take(): void {
    const w = this.cols;
    for (let i = 0; i < this.rows; i++) {
      const r = this.where.get(this.asked[i]); if (r === undefined) continue;
      const o = r * w; let n = 0;
      for (let c = 0; c < w; c++) { const b = (i * w + c) * 4; this.want[o + c] = this.bytes[b]; this.lost[o + c] = this.bytes[b + 2]; if (this.bytes[b]) this.size[o + c] = this.bytes[b + 1]; if (!this.known[r]) this.now[o + c] = this.bytes[b]; if (this.bytes[b] || this.now[o + c] > 0) this.live[o + n++] = c; }
      this.count[r] = n; this.known[r] = 1; this.still[r] = 0;
    }
  }
}
const ALL = new Float32Array(24); for (let i = 3; i < 24; i += 4) ALL[i] = 1; // planes that let everything pass

export class Scatter implements Drawable {
  name = 'scatter';
  private prog: Shader; private depth: Shader; private judge: Shader; private place: Resolve; private beds: Bed[]; private kindOf: Uint8Array; private slotOf: Uint8Array; private mesh: Mesh[][] = [];
  private lists = Array.from({ length: KINDS * 2 }, () => new Uint32Array(8192)); private fill = new Uint32Array(KINDS * 2); private pack = new Uint32Array(65536); private stream: Stream; private planes = new Float32Array(24); private reach = new Float32Array(KINDS * 3); private pass = 0;
  stats = { plants: 0, tris: 0 };
  constructor(private gl: GL, private r: Renderer, private field: Field, private atlas: TexPair, private mask: Mask) {
    this.judge = new Shader(gl, JUDGE_VS, JUDGE_FS, 'scatter.judge'); this.place = new Resolve(gl, PLACE_VS, 2, 5, 'scatter.place'); this.prog = new Shader(gl, VS, FS(r.litGlsl), 'scatter');
    this.depth = new Shader(gl, VS, `#version 300 es\nprecision highp float; precision highp int; ${HEAD}\nvoid main() { if (vLay >= ${SPRIG0}.0 && texture(uAtA, vec3(vUv, vLay)).a < 0.4) discard; }`, 'scatter.depth'); this.stream = new Stream(gl);
    this.beds = [[K.daisy, K.fern], [K.bush, K.drift], [K.cap, K.cap], [K.pad, K.stone], [K.litter, K.snag]].map(([a, b]) => new Bed(gl, SPECS[a].N, Math.max(...SPECS.slice(a, b + 1).map((s) => s.range)), a, b));
    this.kindOf = new Uint8Array(COL[KINDS - 1] + SPECS[KINDS - 1].slots); this.slotOf = this.kindOf.slice(); SPECS.forEach((s, k) => { for (let i = 0; i < s.slots; i++) { this.kindOf[COL[k] + i] = k; this.slotOf[COL[k] + i] = i; } });
    SPECS.forEach((s, i) => whenReady(() => { this.mesh[i] = [false, true].map((far) => { const p = new Plant(rng(5000 + i * 131)); s.mesh(p, far); return new Mesh(gl, p.m); }); }));
  }
  update(f: Frame, H: Heights): void {
    const gl = this.gl, k = { low: 0.6, medium: 0.8, high: 1 }[f.quality as Quality];
    SPECS.forEach((s, i) => this.reach.set([s.N, s.range * k, s.H], i * 3)); this.pass = 0;
    for (const [i, b] of this.beds.entries()) { b.giving = this.field.giving; if (f.lean && b.n && b.giving <= 0.05 && f.index % 5 !== i) { b.wait(f.dt); continue; } b.update(f, H, b.cells.range * k, (rows, _cols, col0, N) => {
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); const p = this.judge.use(); this.field.bind(p, f); p.tex('uMask', 4, this.mask.tex, gl.TEXTURE_CUBE_MAP).f('uRows', rows).i('uCol', col0).f('uGrid', N);
    }); }
  }
  private draw(p: Shader, f: Frame, vp: Float32Array, limit: number, shadow: boolean): void {
    const gl = this.gl, P = this.planes, fill = this.fill.fill(0), z = f.lean ? 0.4 : f.quality === 'high' ? 1 : 0.7;
    for (const b of this.beds) if (!shadow || b.dark) for (let i = 0; i < b.n; i++) {
      const d = b.near[i], r = b.order[i]; if (d > limit) break;
      if (!b.count[r] || !seen(P, b.at[r * 3], b.at[r * 3 + 1], b.at[r * 3 + 2], b.cells.cell * 0.75 + 3)) continue;
      for (let j = 0, o = r * b.cols; j < b.count[r]; j++) {
        const c = b.live[o + j], now = b.now[o + c]; if (now < 1) continue;
        const k = this.kindOf[b.col0 + c], s = SPECS[k]; if (shadow && !s.shadow) continue;
        const q = k * 2 + (d > s.simple * z ? 1 : 0), n = fill[q]; if (n > 4094) continue;
        const L = this.lists[q]; L[n * 2] = b.cell[r]; L[n * 2 + 1] = (this.slotOf[b.col0 + c] | (k << 5) | (Math.round(now) << 10) | (b.size[o + c] << 18)) >>> 0; fill[q] = n + 1;
      }
    }
    let n = 0; for (let q = 0; q < KINDS * 2; q++) { fill[q] = Math.min(fill[q], this.pack.length / 2 - n); this.pack.set(this.lists[q].subarray(0, fill[q] * 2), n * 2); n += fill[q]; } if (!shadow) this.stats = { plants: n, tris: 0 }; if (!n) return;
    this.stream.set(this.pack, n * 2); const R = this.place.use() as Resolve; this.field.bind(R, f); R.f('uPx', (2 * Math.tan(f.cam.fovY / 2)) / f.height); R.v3s('uKinds', this.reach); const buf = R.run(this.stream, n, this.pass++ % 4);
    p.use(); if (!shadow) this.r.bindLit(p, f); this.field.bindLens(p, f); p.v3('uEye', f.cam.pos).tex('uNoise', 2, this.field.noise, gl.TEXTURE_3D).tex('uAtA', 6, this.atlas.a, gl.TEXTURE_2D_ARRAY).tex('uAtB', 7, this.atlas.b, gl.TEXTURE_2D_ARRAY).m4('uVP', vp).f('uJit', 5.588238 * (f.index % 64)); gl.disable(gl.CULL_FACE);
    for (let q = 0, o = 0; q < KINDS * 2; o += fill[q++]) { if (!fill[q]) continue; const m = this.mesh[q >> 1][q & 1]; gl.bindVertexArray(m.vao); instanceVecs(gl, buf, 5, o); p.i('uKind', q >> 1); m.draw(fill[q]); if (!shadow) this.stats.tris += m.tris * fill[q]; }
    gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
  }
  opaque(f: Frame, vp: Float32Array): void { frustum(f.viewProj, this.planes); this.draw(this.prog, f, vp, 1e9, false); }
  shadow(f: Frame, lvp: Float32Array): void { const span = 2 / Math.hypot(lvp[0], lvp[4], lvp[8]); if (span > 90) return; frustum(lvp, this.planes); this.planes[19] += 200; this.draw(this.depth, f, lvp, span < 30 ? 16 : 44, true); }
}
