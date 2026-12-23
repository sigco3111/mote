/** What people build besides houses: a windmill, haystacks, straw hives, a washing line, a hearth, a hay cart. Local space as in housegen.ts: y up, floor at 0, metres. */
import { add, cross, mad, mul, norm, type Vec3 } from '../math';
import { MAT } from './bake';
import { Build, PAINT } from './housegen';
import { type MeshBuilder, rng } from './kit';

type Rand = () => number;
const TAU = Math.PI * 2;
/** Straws lying over a body of revolution r(y): what makes it read as hay instead of as clay. */
function thatch(b: Build, r: Rand, n: number, y0: number, y1: number, rad: (y: number) => number, len: number, hang: number, at: Vec3 = [0, 0, 0]): void {
  for (let i = 0; i < n; i++) {
    const y = y0 + (y1 - y0) * r(), a = r() * TAU, R0 = rad(y), up = Math.max(y0 - 0.1, y - len * hang), R1 = rad(up) + 0.03 + 0.05 * r(), o: Vec3 = [Math.cos(a), 0, Math.sin(a)], a2 = a + (r() - 0.5) * 0.35, e: Vec3 = [Math.cos(a2), 0, Math.sin(a2)], w = 0.012 + 0.014 * r();
    const p = add(at, [o[0] * (R0 + 0.01), y, o[2] * (R0 + 0.01)]), q = add(at, [e[0] * (R1 + (hang < 0.2 ? len : 0)), up, e[2] * (R1 + (hang < 0.2 ? len : 0))]), s: Vec3 = [-o[2] * w, 0, o[0] * w];
    b.use(MAT.planks, PAINT.straw, 0.25 + 0.75 * r()).ao(0.65 + 0.35 * r()); b.quad(add(q, s), add(q, mul(s, -1)), add(p, mul(s, -1)), add(p, s)); // seen from outside
  }
}
export function haystack(r: Rand): MeshBuilder {
  const b = new Build(r), rad = (y: number): number => (y < 0.35 ? 0.92 + 0.3 * y : 1.03 * Math.sqrt(Math.max(0, 1 - ((y - 0.35) / 1.75) ** 1.7))), n = 9;
  for (let i = 0; i < n; i++) { const y0 = (2.05 * i) / n, y1 = (2.05 * (i + 1)) / n; b.use(MAT.planks, PAINT.straw, 0.35).ao(0.5 + 0.35 * (i / n)).round([0, y0 - (i ? 0 : 0.4), 0], [0, y1, 0], rad(y0), rad(y1), 14, false); }
  thatch(b, r, 520, 0.06, 1.98, rad, 0.34, 0.9); b.use(MAT.barkOak, 0, 0.3).ao(1).round([0, 1.7, 0], [0.05, 2.5, 0.03], 0.035, 0.025, 6);
  return b.m;
}
export function hives(r: Rand): MeshBuilder {
  const b = new Build(r); for (const x of [-0.85, 0.85]) b.use(MAT.planks, 0, 0.2).ao(0.8).bar([x, -0.5, -0.1], [x, 0.42, 0], 0.1, 0.1); b.use(MAT.planks, 0, 0.5).ao(0.95).bar([-1.1, 0.46, 0], [1.1, 0.46, 0], 0.5, 0.06);
  for (const [x, k] of [[-0.68, 1], [0.02, 1.12], [0.7, 0.92]]) {
    const H = 0.52 * k, R = 0.25 * k, n = 8, f = (t: number): number => R * Math.sqrt(Math.max(0, 1 - Math.max(0, t - 0.25) ** 1.8 * 1.35));
    for (let i = 0; i < n; i++) { const t0 = i / n, t1 = (i + 1) / n, m = (t0 + t1) / 2, y = (t: number): number => 0.49 + H * t; b.use(MAT.planks, PAINT.straw, 0.35 + 0.4 * r()).ao(0.55).round([x, y(t0), 0], [x, y(m), 0], f(t0), f(m) + 0.018, 14, false); b.ao(0.95).round([x, y(m), 0], [x, y(t1), 0], f(m) + 0.018, f(t1), 14, i === n - 1); }
    b.use(MAT.barkOak, 0, 0).ao(0.08).round([x, 0.54, R - 0.03], [x, 0.54, R + 0.025], 0.05, 0.05, 8); b.use(MAT.planks, 0, 0.6).ao(0.9).bar([x - 0.1, 0.495, R + 0.06], [x + 0.1, 0.495, R + 0.06], 0.1, 0.02);
  }
  return b.m;
}
/** Cloth hangs from a rope; the shader lets it blow (B.w = how freely). */
export function washing(r: Rand): MeshBuilder {
  const b = new Build(r), L = 1.95, rope = (x: number): number => 1.86 - 0.13 * (1 - (x / L) ** 2);
  for (const s of [-1, 1]) { b.use(MAT.barkOak, 0, 0.35).ao(0.95).round([s * L, -0.6, 0], [s * (L + 0.06), 1.95, 0], 0.055, 0.045, 7); b.use(MAT.planks, 0, 0.3).bar([s * (L + 0.05), 1.86, -0.28], [s * (L + 0.05), 1.86, 0.28], 0.06, 0.06); }
  for (let i = 0; i < 12; i++) { const x0 = -L + (2 * L * i) / 12, x1 = -L + (2 * L * (i + 1)) / 12; b.use(MAT.planks, PAINT.cloth, 0.8).ao(1).round([x0, rope(x0), 0], [x1, rope(x1), 0], 0.012, 0.012, 4, false); }
  /** One piece: a grid cut to an outline (half width at height v, 0 top .. 1 hem). */
  const piece = (cx: number, H: number, half: (v: number) => number, paint: number, tone: number, gap = 0): void => {
    const nx = 6, ny = 6;
    for (const side of [1, -1]) {
      const base = b.m.count; b.use(MAT.plaster, paint, tone);
      for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) { const v = j / ny, u = (i / nx) * 2 - 1, x = cx + half(v) * u; b.m.B = [MAT.plaster / 255, paint / 255, 0, v * v * 0.9 + v * 0.1]; b.ao(0.78 + 0.22 * Math.abs(Math.sin(u * 4.4 + cx * 9))); b.m.vert([x, rope(x) - 0.02 - H * v, 0.02 * Math.sin(u * 7 + cx * 5) * (0.4 + v)], norm([0.25 * Math.cos(u * 7 + cx * 5), 0, side]), x * 0.5, v * H * 0.5); }
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { if (gap && j / ny >= gap && (i === 2 || i === 3)) continue; const q = base + j * (nx + 1) + i; if (side > 0) b.m.quad(q, q + nx + 1, q + nx + 2, q + 1); else b.m.quad(q, q + 1, q + nx + 2, q + nx + 1); }
    }
    for (const s of [-1, 1]) { const x = cx + s * half(0) * 0.8; b.use(MAT.planks, 0, 0.8).ao(1).bar([x, rope(x) + 0.05, 0], [x, rope(x) - 0.06, 0], 0.018, 0.035, [0, 0, 1], 0.003); }
  };
  piece(-1.28, 0.98, () => 0.5, PAINT.linen, 0.85); // sheet
  piece(-0.38, 0.72, (v) => (v < 0.34 ? 0.36 : 0.215 + 0.03 * v), PAINT.dye, 0.7); // smock with sleeves
  piece(0.38, 0.86, (v) => 0.2 + 0.1 * v, PAINT.dye2, 0.6, 0.35); // breeches
  piece(1.22, 0.7, () => 0.44, PAINT.linen, 0.6);
  return b.m;
}
export const HEARTH_Y = 0.25;
export function hearth(r: Rand): MeshBuilder {
  const b = new Build(r), n = 10; for (let i = 0; i < n; i++) { const a = (i / n) * TAU + r() * 0.2, c: Vec3 = [Math.cos(a) * 0.62, 0.03 + 0.05 * r(), Math.sin(a) * 0.62], t: Vec3 = [-Math.sin(a), 0.1 * (r() - 0.5), Math.cos(a)], l = 0.12 + 0.05 * r(); b.use(MAT.rock, 0, 0.2 + 0.6 * r()).ao(0.85).bar(mad(c, t, -l), mad(c, t, l), 0.2 + 0.08 * r(), 0.2 + 0.1 * r(), [0, 1, 0], 0.06); }
  b.use(MAT.barkOak, 0, 0).ao(0.25).round([0, -0.1, 0], [0, 0.035, 0], 0.58, 0.52, 12);
  for (let i = 0; i < 6; i++) { const a = (i / 6) * TAU + r() * 0.5; b.use(MAT.barkOak, 0, 0.05).ao(0.4).round([Math.cos(a) * 0.42, 0.05, Math.sin(a) * 0.42], [Math.cos(a) * -0.05, 0.42 + 0.1 * r(), Math.sin(a) * -0.05], 0.05, 0.035, 6); }
  for (let i = 0; i < 9; i++) { const a = r() * TAU, q = 0.3 * Math.sqrt(r()); b.use(MAT.plaster, 0, 0.5); b.m.A = [1, 0.05 + 0.1 * r(), 0.5, 0.5]; b.round([Math.cos(a) * q, 0.03, Math.sin(a) * q], [Math.cos(a) * q, 0.09 + 0.04 * r(), Math.sin(a) * q], 0.055, 0.02, 5); }
  for (let i = 0; i < 3; i++) { const a = 0.6 + i * 2.1, c: Vec3 = [Math.cos(a) * 1.75, 0.2, Math.sin(a) * 1.75], t: Vec3 = [-Math.sin(a), 0, Math.cos(a)]; b.use(MAT.barkOak, 0, 0.5).ao(0.9).round(mad(c, t, -0.75), mad(c, t, 0.75), 0.2, 0.18, 9); for (const s of [-1, 1]) b.use(MAT.planks, 0, 0.8).round(mad(c, t, s * 0.75), mad(c, t, s * 0.762), 0.185, 0.18, 9); }
  return b.m;
}
export function cart(r: Rand): MeshBuilder {
  const b = new Build(r), W = 0.55, y = 0.72;
  for (const s of [-1, 1]) {
    const x = s * (W + 0.16), n = 14; for (let i = 0; i < n; i++) { const a0 = (i / n) * TAU, a1 = ((i + 1) / n) * TAU, P = (a: number): Vec3 => [x, 0.56 + Math.sin(a) * 0.52, Math.cos(a) * 0.52]; b.use(MAT.planks, 0, 0.35).ao(0.9).bar(P(a0), P(a1), 0.07, 0.09, [1, 0, 0], 0.012, false); if (i % 2 === 0) b.bar([x, 0.56, 0], [x, 0.56 + Math.sin(a0) * 0.5, Math.cos(a0) * 0.5], 0.05, 0.05, [1, 0, 0], 0.01, false); }
    b.use(MAT.barkOak, 0, 0.2).round([x - 0.08, 0.56, 0], [x + 0.08, 0.56, 0], 0.09, 0.08, 9); b.round([x + s * 0.08, 0.56, 0], [x + s * 0.09, 0.56, 0], 0.08, 0.06, 9);
    b.use(MAT.planks, 0, 0.5).ao(0.95).bar([s * W, y - 0.12, -1.05], [s * W * 0.6, 0.12, 2.35], 0.08, 0.09, [0, 1, 0], 0.015); for (const z of [-1, 0, 0.95]) b.bar([s * W, y - 0.1, z], [s * (W + 0.1), y + 0.5, z], 0.06, 0.06, [0, 0, 1], 0.01); for (const h of [0.2, 0.42]) b.bar([s * (W + 0.05 + h * 0.1), y + h, -1.05], [s * (W + 0.05 + h * 0.1), y + h, 1.0], 0.035, 0.11, [0, 1, 0], 0.01);
  }
  b.use(MAT.barkOak, 0, 0.2).round([-W - 0.1, 0.56, 0], [W + 0.1, 0.56, 0], 0.05, 0.05, 7); for (let i = 0; i < 8; i++) b.use(MAT.planks, 0, r()).ao(0.8).bar([-W, y, -0.95 + i * 0.265], [W, y, -0.95 + i * 0.265], 0.24, 0.04, [0, 1, 0], 0.01);
  // The load.
  const heap = (q: number): number => 0.62 * Math.sqrt(Math.max(0, 1 - ((q - y) / 0.75) ** 2)); for (let i = 0; i < 6; i++) { const y0 = y + 0.75 * (i / 6), y1 = y + 0.75 * ((i + 1) / 6), base = b.m.count; b.use(MAT.planks, PAINT.straw, 0.4).ao(0.6 + 0.05 * i).round([0, y0, 0], [0, y1, 0], heap(y0), heap(y1), 12, false); for (let v = base; v < b.m.count; v++) b.m.pos[v * 3 + 2] *= 1.55; }
  const base = b.m.count; thatch(b, r, 260, y + 0.04, y + 0.72, heap, 0.3, 0.8); for (let v = base; v < b.m.count; v++) b.m.pos[v * 3 + 2] *= 1.55;
  return b.m;
}

/** Tower mill: stone foot, boarded body, shingled cap; the wheel of four sails turns about the hub (B.z = 1 marks it). */
export const HUB: Vec3 = [0, 6.95, 1.95];
export function windmill(fine: boolean): MeshBuilder {
  const r = rng(61), b = new Build(r), S = 8, m = b.m, rad = (y: number): number => 1.95 - 0.13 * Math.min(y, 6.4) - 0.1 * Math.max(0, 1 - y / 0.8);
  const ring = (y0: number, y1: number, k0: number, k1: number, a0: number, a1: number): void => { for (let i = 0; i < S; i++) { const t0 = ((i + 0.5) / S) * TAU, t1 = ((i + 1.5) / S) * TAU, P = (t: number, y: number, k: number): Vec3 => [Math.sin(t) * rad(y) * k, y, Math.cos(t) * rad(y) * k]; b.quad(P(t0, y0, k0), P(t1, y0, k0), P(t1, y1, k1), P(t0, y1, k1), [a0, a0, a1, a1], i * 0.8, y0 / 1.6); } };
  b.use(MAT.masonry, 0, 0.5); ring(-2.4, 0, 1.06, 1.06, 0.4, 0.6); ring(0, 1.3, 1.05, 1.05, 0.6, 1); ring(1.3, 2.7, 1.05, 1.04, 1, 1); b.use(MAT.rock, 0, 0.6); ring(2.7, 2.82, 1.1, 1.1, 0.9, 1);
  b.use(MAT.planks, 0, 0.55); ring(2.82, 4.4, 1, 1, 0.7, 1); b.use(MAT.planks, 0, 0.7); ring(4.4, 6.2, 1, 1, 1, 0.75);
  if (fine) for (let i = 0; i < S; i++) { const t = ((i + 0.5) / S) * TAU, P = (y: number, d: number): Vec3 => [Math.sin(t) * (rad(y) + d), y, Math.cos(t) * (rad(y) + d)]; b.use(MAT.planks, PAINT.trim, 0.3).ao(1).bar(P(2.85, 0.02), P(6.2, 0.02), 0.13, 0.1, [Math.sin(t), 0, Math.cos(t)], 0.015); }
  for (const y of [6.2]) { b.use(MAT.planks, PAINT.trim, 0.4).ao(0.9); ring(y, y + 0.22, 1.14, 1.14, 0.6, 1); }
  // Cap: a blunt keel of shingles, a little longer than wide.
  const cap = (t: number, a: number): Vec3 => { const q = 1.32 * Math.pow(1 - t, 0.62), u = Math.cos(a), v = Math.sin(a); return [v * q, 6.38 + 1.55 * t + 0.0 * u, u * q * 1.18 + 0.12 * (1 - t)]; }, nt = fine ? 6 : 3, na = fine ? 20 : 10;
  for (let j = 0; j < nt; j++) for (let i = 0; i < na; i++) { const t0 = j / nt, t1 = Math.min(0.999, (j + 1) / nt), a0 = (i / na) * TAU, a1 = ((i + 1) / na) * TAU; b.use(MAT.shingle, PAINT.roof, 0.35 + 0.3 * ((i * 7 + j * 3) % 5) / 5).ao(1).quad(cap(t0, a0), cap(t0, a1), cap(t1, a1), cap(t1, a0), undefined, a0 * 0.7, t0 * 1.1); }
  b.use(MAT.planks, 0, 0.2).ao(0.45).round([0, 6.44, 0.1], [0, 6.36, 0.1], 1.34, 1.3, 14); b.use(MAT.barkOak, 0, 0.1).ao(1).round([0, 7.8, 0], [0, 8.35, 0], 0.04, 0.02, 6);
  // Door, steps, windows.
  const dr = rad(1) * 0.965; b.use(MAT.planks, PAINT.trim, 0.45).ao(0.85).bar([dr + 0.06, 0, 0], [dr + 0.0, 1.95, 0], 0.95, 0.12, [1, 0, 0], 0.02); b.use(MAT.rock, 0, 0.6).ao(0.9).bar([dr + 0.42, -0.08, -0.7], [dr + 0.42, -0.08, 0.7], 0.7, 0.18, [0, 1, 0], 0.04); b.use(MAT.rock, 0, 0.4).bar([dr + 0.05, 2.05, -0.65], [dr + 0.05, 2.05, 0.65], 0.16, 0.2, [0, 1, 0], 0.02);
  for (const [y, t] of [[3.6, 0], [5.2, TAU / 4], [3.8, TAU / 2], [5.3, (3 * TAU) / 4], [1.2, TAU / 2]]) { const R0 = rad(y) * (y < 2.8 ? 0.975 : 0.93), n: Vec3 = [Math.sin(t), 0, Math.cos(t)], s: Vec3 = [Math.cos(t), 0, -Math.sin(t)], p: Vec3 = [n[0] * R0, y, n[2] * R0]; m.A = [1, t / 7 + y / 10, 0.5, 1]; m.B = [MAT.plaster / 255, 0, 0, 0]; const q = [[-1, 0], [1, 0], [1, 1], [-1, 1]].map(([u, v]) => m.vert(add(mad(mad(p, s, u * 0.25), n, 0.035), [0, v * 0.72, 0]), n, u * 0.5 + 0.5, v)); m.quad(q[0], q[1], q[2], q[3]); if (fine) { b.use(MAT.planks, PAINT.trim, 0.5).ao(0.95); for (const [u0, v0, u1, v1] of [[-0.28, -0.03, 0.28, -0.03], [-0.28, 0.75, 0.28, 0.75], [-0.28, -0.03, -0.28, 0.75], [0.28, -0.03, 0.28, 0.75], [0, 0, 0, 0.72]]) b.bar(add(mad(mad(p, s, u0), n, 0.06), [0, v0, 0]), add(mad(mad(p, s, u1), n, 0.06), [0, v1, 0]), 0.06, 0.05, n, 0.008); } }
  // Shaft and sails.
  b.use(MAT.barkOak, 0, 0.3).ao(0.9).round([0, HUB[1] - 0.12, 0.6], [0, HUB[1], HUB[2] - 0.1], 0.13, 0.12, 9); b.flag = [1, 0];
  b.use(MAT.barkOak, 0, 0.25).round([0, HUB[1], HUB[2] - 0.14], [0, HUB[1], HUB[2] + 0.18], 0.24, 0.2, 10);
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * TAU + 0.2, d: Vec3 = [Math.sin(a), Math.cos(a), 0], s: Vec3 = [Math.cos(a), -Math.sin(a), 0], P = (l: number, w: number, z: number): Vec3 => add(add([0, HUB[1], HUB[2] + z], mul(d, l)), mul(s, w)), pitch = (w: number): number => 0.03 - w * 0.22;
    b.use(MAT.planks, 0, 0.45).ao(1).bar(P(0.1, 0, 0.02), P(4.25, 0, 0.02), 0.13, 0.11, [0, 0, 1], 0.015);
    b.use(MAT.planks, 0, 0.6); for (let i = 0; i <= (fine ? 9 : 4); i++) { const l = 0.95 + (3.2 * i) / (fine ? 9 : 4); b.bar(P(l, -0.12, pitch(-0.12)), P(l, 1.02, pitch(1.02)), 0.045, 0.045, [0, 0, 1], 0.006, false); } for (const w of [0.5, 1.0]) b.bar(P(0.9, w, pitch(w)), P(4.2, w, pitch(w)), 0.04, 0.04, [0, 0, 1], 0.006, false);
    for (const side of [1, -1]) for (let i = 0; i < 5; i++) for (let j = 0; j < 2; j++) { const l0 = 1.0 + 3.0 * (i / 5), l1 = 1.0 + 3.0 * ((i + 1) / 5), w0 = 0.08 + 0.9 * (j / 2), w1 = 0.08 + 0.9 * ((j + 1) / 2), Z = (l: number, w: number): Vec3 => P(l, w, pitch(w) + 0.035 * side + 0.05 * Math.sin(((l - 1) / 3) * Math.PI) * Math.sin(((w - 0.08) / 0.9) * Math.PI)); b.use(MAT.plaster, PAINT.linen, 0.55 + 0.2 * r()).ao(0.95); if (side > 0) b.quad(Z(l0, w1), Z(l0, w0), Z(l1, w0), Z(l1, w1), undefined, w0, l0); else b.quad(Z(l0, w0), Z(l0, w1), Z(l1, w1), Z(l1, w0), undefined, w0, l0); }
  }
  b.flag = [0, 0];
  return m;
}
/** Climbing leaves on a wall: cards along wandering stems. `at(u, v)` = point on the wall, n = its outside. */
export function ivy(b: Build, r: Rand, layer: number, alt: number, at: (u: number, v: number, out: number) => Vec3, U: Vec3, n: Vec3, u0: number, reach: number, top: number, stems: number, free: (u: number, v: number) => boolean): void {
  for (let s = 0; s < stems; s++) {
    let u = u0 + (r() - 0.5) * 0.5, v = 0.05, a = (r() - 0.5) * 0.7; const H = top * (0.45 + 0.6 * r());
    while (v < H) {
      const w = (0.34 + 0.2 * r()) * (1 - 0.35 * (v / H)) * (stems < 5 ? 1.35 : 1), k = r() * TAU, c = Math.cos(k), q = Math.sin(k), o = at(u, v, 0.05 + 0.05 * r()), X = add(mul(U, c), [0, q, 0]), Y = add(mul(U, -q), [0, c, 0]), nn = norm(add(n, mul(add(mul(U, r() - 0.5), [0, r() - 0.2, 0]), 0.8)));
      if (free(u, v)) {
      b.use(r() > 0.86 ? alt : layer, 0, 0.3 + 0.7 * r()).ao(0.55 + 0.45 * Math.min(1, v / 1.2)); const P = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => mad(mad(mad(o, X, x * w * 0.5), Y, y * w * 0.5), n, 0.03 * (x * y))), id = P.map((p, i) => b.m.vert(p, nn, i === 1 || i === 2 ? 1 : 0, i > 1 ? 1 : 0));
      if (cross(add(P[1], mul(P[0], -1)), add(P[3], mul(P[0], -1)))[0] * n[0] + cross(add(P[1], mul(P[0], -1)), add(P[3], mul(P[0], -1)))[2] * n[2] > 0) b.m.quad(id[0], id[1], id[2], id[3]); else b.m.quad(id[0], id[3], id[2], id[1]);
      }
      a += (r() - 0.5) * 0.9; a *= 0.9; u += Math.sin(a) * 0.17; v += (0.15 + 0.05 * r()) * (stems < 5 ? 1.5 : 1); if (Math.abs(u - u0) > reach) a = -a * 0.6;
    }
  }
}
/** Poles, decks and a ladder round a house that is being put up again. */
export function scaffold(W: number, L: number, H: number, rise: number) {
  return (r: Rand): MeshBuilder => {
    const b = new Build(r), x = W / 2 + 0.72, z = L / 2 + 0.72, top = H + rise * 0.5, wood = (): Build => b.use(MAT.planks, 0, 0.35 + 0.5 * r()).ao(0.95), levels = [1.75, 3.35].filter((y) => y < top - 0.3), ends: Array<[Vec3, Vec3, Vec3]> = [[[x, 0, -z], [x, 0, z], [1, 0, 0]], [[-x, 0, z], [-x, 0, -z], [-1, 0, 0]], [[-x, 0, z], [x, 0, z], [0, 0, 1]], [[x, 0, -z], [-x, 0, -z], [0, 0, -1]]];
    ends.forEach(([A, B, N], s) => {
      const n = Math.max(2, Math.round(Math.hypot(B[0] - A[0], B[2] - A[2]) / 1.9)), at = (t: number, y: number, o = 0): Vec3 => [A[0] + (B[0] - A[0]) * t + N[0] * o, y, A[2] + (B[2] - A[2]) * t + N[2] * o];
      for (let i = s < 2 ? 0 : 1; i <= (s < 2 ? n : n - 1); i++) { const t = i / n; wood().bar(at(t, -1.8), add(at(t, top + 0.2 + 0.7 * r()), [(r() - 0.5) * 0.12, 0, (r() - 0.5) * 0.12]), 0.085, 0.085, [0, 0, 1], 0.02); }
      for (const y of levels) { wood().bar(at(-0.03, y - 0.08, 0.06), at(1.03, y - 0.05, 0.06), 0.06, 0.08, [0, 1, 0], 0.015); wood().bar(at(-0.02, y + 0.95, 0.05), at(1.02, y + 0.98, 0.05), 0.05, 0.07, [0, 1, 0], 0.012); if (s < 3) for (let k = 0; k < 3; k++) wood().bar(at(0.01 + 0.03 * r(), y, -0.08 - 0.19 * k), at(0.97 + 0.04 * r(), y + 0.015, -0.08 - 0.19 * k), 0.17, 0.035, [0, 1, 0], 0.008); }
      wood().bar(at(0.02, 0.1, 0.1), at(0.98 / Math.max(1, n / 2), Math.min(top, 3.2), 0.1), 0.05, 0.07, N, 0.012); wood().bar(at(0.98, 0.1, 0.1), at(1 - 0.98 / Math.max(1, n / 2), Math.min(top, 3.2), 0.1), 0.05, 0.07, N, 0.012);
    });
    for (const o of [-0.2, 0.2]) wood().bar([x + 1.0, -0.5, o + z * 0.5], [x + 0.12, top + 0.1, o + z * 0.5], 0.06, 0.06, [0, 0, 1], 0.012); for (let y = 0.1; y < top; y += 0.32) { const t = (y + 0.5) / (top + 0.6); wood().bar([x + 1.0 - 0.88 * t, y, z * 0.5 - 0.22], [x + 1.0 - 0.88 * t, y, z * 0.5 + 0.22], 0.035, 0.05, [0, 1, 0], 0.01); }
    return b.m;
  };
}
