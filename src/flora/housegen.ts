/** Village architecture, built by code: crooked cottages with sagging shingle roofs, a lighthouse, piers, boats and small yard things. Local space: y up, floor at 0, metres. */
import { add, clamp, cross, dot, len, mad, mul, norm, sub, type Vec3 } from '../math';
import { MAT, SPRIG, SPRIG0 } from './bake';
import { ivy } from './farm';
import { MeshBuilder, rng } from './kit';

type Rand = () => number;
/** Vertex channels: A = ao, window id, own tone, kind (0 plain, 0.5 lamp, 1 window). B = layer / 255, paint slot / 255, 1 = turns with the mill's wheel, how freely it blows (cloth). */
export const PAINT = { none: 0, wash: 1, trim: 2, roof: 3, cloth: 4, leaf: 5, bloom: 6, straw: 7, linen: 8, dye: 9, dye2: 10 } as const;
const SIZE: Record<number, number> = { [MAT.masonry]: 1.7, [MAT.planks]: 1.3, [MAT.plaster]: 2.4, [MAT.shingle]: 1.9, [MAT.rock]: 1.6, [MAT.barkOak]: 0.9, [MAT.cobble]: 1.6, [MAT.barkPine]: 1 };

export class Build {
  m = new MeshBuilder(); private k = 1; flag: [number, number] = [0, 0];
  constructor(readonly r: Rand) {}
  use(layer: number, paint = 0, tone = 0.5, kind = 0, id = 0): this { this.k = 1 / (SIZE[layer] ?? 1); this.m.A = [1, id, tone, kind]; this.m.B = [layer / 255, paint / 255, this.flag[0], this.flag[1]]; return this; }
  ao(v: number): this { this.m.A = [v, this.m.A[1], this.m.A[2], this.m.A[3]]; return this; }
  /** Quad, counter-clockwise from outside; texture runs along p->q, up p->s. ao per corner optional. */
  quad(p: Vec3, q: Vec3, r: Vec3, s: Vec3, ao?: [number, number, number, number], u0 = 0, v0 = 0, turn = false): void {
    const n = norm(cross(sub(r, p), sub(s, q))), w = len(sub(q, p)) * this.k, h = len(sub(s, p)) * this.k, t: Array<[number, number]> = [[u0, v0], [u0 + w, v0], [u0 + w, v0 + h], [u0, v0 + h]], a0 = this.m.A[0];
    const v = [p, q, r, s].map((c, i) => { if (ao) this.ao(ao[i] * a0); return this.m.vert(c, n, turn ? t[i][1] : t[i][0], turn ? t[i][0] : t[i][1]); });
    this.ao(a0); this.m.quad(v[0], v[1], v[2], v[3]);
  }
  /** Chamfered bar from a to b; w across, h along `up`. Grain runs along the bar. */
  bar(a: Vec3, b: Vec3, w: number, h: number, up: Vec3 = [0, 1, 0], ch = 0.012, ends = true): void {
    const d = norm(sub(b, a)), s = norm(cross(Math.abs(dot(d, up)) > 0.98 ? [1, 0, 0] : up, d)), u = cross(d, s), L = len(sub(b, a)), x = w / 2, y = h / 2, c = Math.min(ch, x * 0.6, y * 0.6), o = this.r() * 3, k = this.k;
    const ring: Array<[number, number]> = c > 0 ? [[x, -y + c], [x, y - c], [x - c, y], [-x + c, y], [-x, y - c], [-x, -y + c], [-x + c, -y], [x - c, -y]] : [[x, -y], [x, y], [-x, y], [-x, -y]];
    const at = (e: Vec3, q: [number, number]): Vec3 => add(e, add(mul(s, q[0]), mul(u, q[1])));
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length], n = norm(add(mul(s, q[1] - p[1]), mul(u, p[0] - q[0]))), g = i * 0.13 + o, e = g + Math.hypot(p[0] - q[0], p[1] - q[1]) * k, m = this.m;
      m.quad(m.vert(at(a, p), n, g, o), m.vert(at(a, q), n, e, o), m.vert(at(b, q), n, e, o + L * k), m.vert(at(b, p), n, g, o + L * k));
    }
    if (ends) for (const [e, sg] of [[a, -1], [b, 1]] as const) { const n = mul(d, sg), v = ring.map((q) => this.m.vert(at(e, q), n, q[0] * k + o, q[1] * k)); for (let i = 1; i < v.length - 1; i++) if (sg > 0) this.m.tri(v[0], v[i], v[i + 1]); else this.m.tri(v[0], v[i + 1], v[i]); }
  }
  /** Round column / cone between two points. */
  round(a: Vec3, b: Vec3, r0: number, r1: number, sides = 10, cap = true, ao0 = 1): void {
    const d = norm(sub(b, a)), s = norm(cross(Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], d)), u = cross(d, s), L = len(sub(b, a)), m = this.m, base = m.count, rep = Math.max(1, Math.round(2 * Math.PI * r0 * this.k)), a0 = m.A[0];
    for (let i = 0; i <= sides; i++) { const t = (i / sides) * 2 * Math.PI, n = add(mul(s, Math.cos(t)), mul(u, Math.sin(t))), nn = norm(mad(n, d, (r0 - r1) / L)); this.ao(a0 * ao0); m.vert(mad(a, n, r0), nn, (i / sides) * rep, 0); this.ao(a0); m.vert(mad(b, n, r1), nn, (i / sides) * rep, L * this.k); }
    for (let i = 0; i < sides; i++) { const q = base + i * 2; m.quad(q, q + 2, q + 3, q + 1); }
    if (cap && r1 > 0.01) { const c = m.vert(b, d, 0, 0), v: number[] = []; for (let i = 0; i <= sides; i++) { const t = (i / sides) * 2 * Math.PI, n = add(mul(s, Math.cos(t)), mul(u, Math.sin(t))); v.push(m.vert(mad(b, n, r1), d, Math.cos(t) * r1 * this.k, Math.sin(t) * r1 * this.k)); } for (let i = 0; i < sides; i++) m.tri(c, v[i], v[i + 1]); }
  }
}

interface Hole { u0: number; u1: number; v0: number; v1: number; door?: boolean; open?: boolean }
export interface HouseSpec { W: number; L: number; H: number; rise: number; stone: number; upper: 'plaster' | 'planks' | 'stone'; frame: boolean; doorSide: boolean; porch: boolean; chimney: -1 | 1; hip: number; barn?: boolean }
export interface HouseModel { near: MeshBuilder; far: MeshBuilder; W: number; L: number; top: number; chimney: Vec3; door: Vec3; lamp: Vec3 }

export const HOUSES: HouseSpec[] = [
  { W: 4.3, L: 5.6, H: 2.35, rise: 2.7, stone: 2.35, upper: 'plaster', frame: true, doorSide: true, porch: false, chimney: 1, hip: 0 },
  { W: 4.0, L: 4.9, H: 2.3, rise: 2.5, stone: 0.95, upper: 'plaster', frame: true, doorSide: false, porch: true, chimney: -1, hip: 0 },
  { W: 4.7, L: 6.6, H: 3.7, rise: 2.8, stone: 1.9, upper: 'plaster', frame: true, doorSide: true, porch: true, chimney: 1, hip: 0 },
  { W: 3.8, L: 4.6, H: 2.2, rise: 2.4, stone: 0.7, upper: 'planks', frame: false, doorSide: false, porch: false, chimney: -1, hip: 0 },
  { W: 4.4, L: 5.3, H: 2.5, rise: 2.9, stone: 2.5, upper: 'planks', frame: false, doorSide: true, porch: false, chimney: -1, hip: 0 },
];

/** Barn: board walls on a stone foot, a wide opening on the long side, a loft hatch. */
export const BARN: HouseSpec = { W: 5.0, L: 7.2, H: 2.7, rise: 3.0, stone: 0.7, upper: 'planks', frame: false, doorSide: true, porch: false, chimney: 1, hip: 0, barn: true };

export function house(o: HouseSpec, seed: number): HouseModel {
  const near = houseMesh(o, rng(seed), true), far = houseMesh(o, rng(seed), false);
  const cz = o.chimney * o.L * 0.27, top = o.H + o.rise;
  return { near, far, W: o.W, L: o.L, top, chimney: [-o.W * 0.2, top + 0.75, cz], door: o.doorSide ? [o.W / 2, 0, -o.L * 0.1] : [0, 0, o.L / 2], lamp: o.doorSide ? [o.W / 2 + 0.35, 1.95, -o.L * 0.1 + 0.85] : [0.85, 1.95, o.L / 2 + 0.35] };
}

/** What grows in a window box: small sprigs standing close together, some of them in bloom. */
function posy(b: Build, r: Rand, P: (u: number, v: number, out?: number) => Vec3, U: Vec3, N: Vec3, u0: number, u1: number, v: number): void {
  for (let i = 0; i < 11; i++) {
    const w = 0.24 + 0.1 * r(), k = (r() - 0.5) * 1.5, o = P(u0 + (u1 - u0) * ((i + 0.5 * r() + 0.25) / 11), v - 0.03, 0.08 + 0.1 * r()), X = add(mul(U, Math.cos(k)), mul(N, Math.sin(k))), Y = norm(add([0, 1, 0], add(mul(N, 0.15 + 0.5 * r()), mul(U, (r() - 0.5) * 0.5)))), nn = norm(add(mul(N, 0.6), [0, 0.8, 0]));
    b.use(SPRIG0 + (i % 3 === 1 ? SPRIG.lightClump : SPRIG.bloomMore), PAINT.bloom, r()).ao(0.8 + 0.2 * r());
    const Q = [[-0.5, 0], [0.5, 0], [0.5, 1], [-0.5, 1]].map(([x, y]) => mad(mad(o, X, x * w), Y, y * w)), id = Q.map((p, j) => b.m.vert(p, nn, j === 1 || j === 2 ? 1 : 0, j > 1 ? 1 : 0)); b.m.quad(id[0], id[1], id[2], id[3]); b.m.quad(id[1], id[0], id[3], id[2]);
  }
}
function houseMesh(o: HouseSpec, r: Rand, fine: boolean): MeshBuilder {
  const b = new Build(r), hw = o.W / 2, hl = o.L / 2, ov = 0.42, og = 0.38, yE = o.H - 0.12, sag = 0.3;
  const wallMat = (y: number): [number, number] => (y < o.stone ? [MAT.masonry, PAINT.none] : o.upper === 'plaster' ? [MAT.plaster, PAINT.wash] : o.upper === 'planks' ? [MAT.planks, PAINT.trim] : [MAT.masonry, PAINT.none]);
  /** Roof surface: t = 0 ridge .. 1 eave, side = +-1. Steep at the ridge, flaring at the eave; the ridge sags between lifted gable ends. */
  const roof = (side: number, t: number, z: number): Vec3 => { const e = z / (hl + og); return [side * (hw + ov) * t, yE - 0.18 + (o.rise + 0.18) * Math.pow(Math.max(0, 1 - t), 1.28) + sag * e * e * (1 - 0.35 * t) - sag * 0.4 + 0.1 * t ** 6, z]; };
  const under = (x: number, z: number): number => roof(1, clamp(Math.abs(x) / (hw + ov), 0, 1), z)[1] - 0.09;

  // Walls: a grid cut around the openings. origin at the foot, u to the right seen from outside.
  let side = 0; const green = rng(9000 + Math.round(o.W * 100 + o.L * 10));
  const wall = (O: Vec3, U: Vec3, N: Vec3, width: number, holes: Hole[], topAt: (u: number) => number): void => {
    const P = (u: number, v: number, out = 0): Vec3 => { const batter = Math.max(0, 1 - Math.max(0, v) / 1.1) * 0.07; return add(mad(O, U, u), add(mul(N, batter + out), [0, v, 0])); };
    const us = new Set<number>([0, width]), vs = new Set<number>([0, o.stone]);
    holes.forEach((h) => { us.add(h.u0); us.add(h.u1); vs.add(h.v0); vs.add(h.v1); });
    const n = Math.ceil(width / (fine ? 0.8 : 2.4)); for (let i = 1; i < n; i++) { const u = (i / n) * width; if ([...us].every((x) => Math.abs(x - u) > 0.25) && !holes.some((h) => u > h.u0 && u < h.u1)) us.add(u); }
    if (topAt(width / 2) > topAt(0) + 0.5) us.add(width / 2);
    const ul = [...us].sort((a, c) => a - c), vl = [...vs].filter((v) => v >= 0).sort((a, c) => a - c);
    // Plinth reaching into the slope below the floor.
    b.use(MAT.masonry, 0, 0.35);
    for (let i = 0; i < ul.length - 1; i++) b.quad(P(ul[i], -2.6, 0.16), P(ul[i + 1], -2.6, 0.16), P(ul[i + 1], 0, 0.12), P(ul[i], 0, 0.12), [0.4, 0.4, 0.75, 0.75], ul[i] / 1.7);
    if (fine) b.use(MAT.rock, 0, 0.6).ao(0.9).bar(P(-0.05, 0.02, 0.09), P(width + 0.05, 0.02, 0.09), 0.2, 0.1, [0, 1, 0], 0.03);
    const cellAo = (u: number, v: number): number => (0.62 + 0.38 * clamp(v / 0.7, 0, 1)) * (0.5 + 0.5 * clamp((topAt(u) - v) / 0.75, 0, 1));
    for (let i = 0; i < ul.length - 1; i++) {
      const u0 = ul[i], u1 = ul[i + 1], um = (u0 + u1) / 2, t0 = topAt(u0), t1 = topAt(u1), lv = [...vl.filter((v) => v < Math.max(t0, t1) - 0.02), 1e9];
      for (let j = 0; j < lv.length - 1; j++) {
        const v0 = lv[j], v1 = lv[j + 1], vm = v1 > 1e8 ? v0 + 0.3 : (v0 + v1) / 2;
        if (holes.some((h) => um > h.u0 && um < h.u1 && vm > h.v0 && vm < h.v1)) continue;
        const [mat, paint] = wallMat(vm), a = Math.min(v0, t0), c = Math.min(v0, t1), d = Math.min(v1, t1), e = Math.min(v1, t0), k = 1 / SIZE[mat]; b.use(mat, paint, 0.5);
        b.quad(P(u0, a), P(u1, c), P(u1, d), P(u0, e), [cellAo(u0, a), cellAo(u1, c), cellAo(u1, d), cellAo(u0, e)], u0 * k + N[0] * 0.37 + N[2] * 0.71, v0 * k);
      }
    }
    // Openings: deep reveals, panes, bars, sill, lintel, shutters or a plank door.
    for (const h of holes) {
      const dp = h.door ? 0.14 : 0.17, w = h.u1 - h.u0, id = r(), cu = (h.u0 + h.u1) / 2, stone = (h.v0 + h.v1) / 2 < o.stone;
      b.use(stone ? MAT.masonry : MAT.planks, 0, 0.4).ao(0.55);
      const q: Array<[number, number]> = [[h.u0, h.v0], [h.u1, h.v0], [h.u1, h.v1], [h.u0, h.v1]];
      if (!h.open) for (let i = 0; i < 4; i++) { const x = q[i], y = q[(i + 1) % 4]; b.quad(P(x[0], x[1], 0), P(y[0], y[1], 0), P(y[0], y[1], -dp), P(x[0], x[1], -dp)); }
      if (h.open) { // a dark bay with straw on the floor, both leaves folded back against the wall
        const D = 2.1, Q = (u: number, v: number, d: number): Vec3 => P(u, v, -d); b.use(MAT.planks, 0, 0.3).ao(0.5);
        b.quad(Q(h.u0, h.v0, D), Q(h.u1, h.v0, D), Q(h.u1, h.v1, D), Q(h.u0, h.v1, D), [0.4, 0.4, 0.15, 0.15]); b.quad(Q(h.u0, h.v0, -0.01), Q(h.u0, h.v0, D), Q(h.u0, h.v1, D), Q(h.u0, h.v1, -0.01), [1, 0.4, 0.15, 0.6]); b.quad(Q(h.u1, h.v0, D), Q(h.u1, h.v0, -0.01), Q(h.u1, h.v1, -0.01), Q(h.u1, h.v1, D), [0.4, 1, 0.6, 0.15]); b.quad(Q(h.u0, h.v1, D), Q(h.u1, h.v1, D), Q(h.u1, h.v1, -0.01), Q(h.u0, h.v1, -0.01), [0.15, 0.15, 0.4, 0.4]);
        b.use(MAT.planks, PAINT.straw, 0.3).ao(0.7).quad(Q(h.u0, h.v0 + 0.02, -0.1), Q(h.u1, h.v0 + 0.02, -0.1), Q(h.u1, h.v0 + 0.02, D), Q(h.u0, h.v0 + 0.02, D), [1, 1, 0.35, 0.35]);
        if (fine) for (let i = 0; i < 150; i++) { const d = D * r() ** 1.3 - 0.35 * r(), u = h.u0 + 0.05 + (w - 0.1) * r(), a = r() * 6.28, l = 0.12 + 0.16 * r(), y = h.v0 + 0.03 + 0.24 * Math.max(0, d / D - 0.3) * r(), x: Vec3 = add(mul(U, Math.cos(a) * l), mul(N, Math.sin(a) * l)), t: Vec3 = add(mul(U, -Math.sin(a) * 0.014), mul(N, Math.cos(a) * 0.014)), c = Q(u, y, d); b.use(MAT.planks, PAINT.straw, r()).ao(0.95 - 0.5 * clamp(d / D, 0, 1)); const p = [add(c, add(x, t)), add(c, add(mul(x, -1), t)), add(c, add(mul(x, -1), mul(t, -1))), add(c, add(x, mul(t, -1)))]; if (cross(sub(p[1], p[0]), sub(p[3], p[0]))[1] > 0) b.quad(p[0], p[1], p[2], p[3]); else b.quad(p[3], p[2], p[1], p[0]); }
        for (const s of [-1, 1]) { const x = s < 0 ? h.u0 - w * 0.27 : h.u1 + w * 0.27, k = w * 0.24; b.use(MAT.planks, PAINT.trim, 0.4).ao(0.95).bar(P(x, h.v0 + 0.08, 0.08), P(x, h.v1, 0.08), k * 2, 0.05, N, 0.01); b.use(MAT.planks, 0, 0.25); for (const v of [0.35, h.v1 - 0.3]) b.bar(P(x - k, v, 0.12), P(x + k, v, 0.12), 0.035, 0.13, [0, 1, 0], 0.008); b.bar(P(x - k * 0.9, 0.42, 0.115), P(x + k * 0.9, h.v1 - 0.37, 0.115), 0.12, 0.035, N, 0.008); }
      } else if (h.door) {
        b.use(MAT.planks, PAINT.trim, 0.45).ao(0.72); b.quad(P(h.u0, h.v0, -dp), P(h.u1, h.v0, -dp), P(h.u1, h.v1, -dp), P(h.u0, h.v1, -dp), [0.8, 0.8, 0.6, 0.6]);
        if (fine) { b.use(MAT.barkOak, 0, 0.1).ao(0.8); for (const v of [0.45, 1.45]) b.bar(P(h.u0 + 0.04, v, -dp + 0.02), P(h.u1 - 0.14, v, -dp + 0.02), 0.03, 0.07, [0, 1, 0], 0.006); b.round(P(h.u1 - 0.13, 1.02, -dp), P(h.u1 - 0.13, 1.02, -dp + 0.07), 0.025, 0.03, 6); }
        b.use(MAT.rock, 0, 0.6).ao(0.85).bar(P(h.u0 - 0.15, -0.09, 0.42), P(h.u1 + 0.15, -0.09, 0.42), 0.62, 0.16, [0, 1, 0], 0.04); b.bar(P(h.u0 - 0.3, -0.28, 0.72), P(h.u1 + 0.3, -0.28, 0.72), 0.7, 0.2, [0, 1, 0], 0.05);
      } else {
        b.use(MAT.plaster, 0, 0.5, 1, id); b.m.A = [1, id, 0.5, 1];
        const n = N, v = [P(h.u0, h.v0, -dp + 0.02), P(h.u1, h.v0, -dp + 0.02), P(h.u1, h.v1, -dp + 0.02), P(h.u0, h.v1, -dp + 0.02)].map((c, i) => b.m.vert(c, n, i === 1 || i === 2 ? 1 : 0, i > 1 ? 1 : 0)); b.m.quad(v[0], v[1], v[2], v[3]);
        if (fine) {
          b.use(MAT.planks, PAINT.trim, 0.55).ao(0.8); const e = -dp + 0.045;
          b.bar(P(cu, h.v0, e), P(cu, h.v1, e), 0.045, 0.04, N, 0.008, false); for (const f of [0.36, 0.7]) b.bar(P(h.u0, h.v0 + (h.v1 - h.v0) * f, e), P(h.u1, h.v0 + (h.v1 - h.v0) * f, e), 0.032, 0.035, N, 0.006, false);
          for (const [x0, y0, x1, y1] of [[h.u0, h.v0, h.u0, h.v1], [h.u1, h.v0, h.u1, h.v1], [h.u0, h.v1, h.u1, h.v1], [h.u0, h.v0, h.u1, h.v0]]) b.bar(P(x0, y0, e), P(x1, y1, e), 0.07, 0.06, N, 0.01, false);
          for (const s of [-1, 1]) { const x = s < 0 ? h.u0 - w * 0.29 : h.u1 + w * 0.29; b.use(MAT.planks, PAINT.trim, 0.3 + 0.4 * r()).ao(0.95); b.bar(P(x, h.v0 - 0.02, 0.045), P(x, h.v1 + 0.02, 0.045 + 0.01 * r()), w * 0.5, 0.035, N, 0.008); b.bar(P(x - w * 0.22, h.v0 + 0.16, 0.075), P(x + w * 0.22, h.v0 + 0.16, 0.075), 0.02, 0.06, [0, 1, 0], 0.005); b.bar(P(x - w * 0.22, h.v1 - 0.16, 0.075), P(x + w * 0.22, h.v1 - 0.16, 0.075), 0.02, 0.06, [0, 1, 0], 0.005); }
          // Flower box under some windows.
          if (id > 0.45) { b.use(MAT.planks, 0, 0.4).ao(0.9).bar(P(h.u0 - 0.04, h.v0 - 0.17, 0.13), P(h.u1 + 0.04, h.v0 - 0.17, 0.13), 0.2, 0.17, [0, 1, 0], 0.012); posy(b, r, P, U, N, h.u0, h.u1, h.v0 - 0.08); }
        }
        b.use(MAT.rock, 0, 0.7).ao(0.95).bar(P(h.u0 - 0.1, h.v0 - 0.045, 0.05), P(h.u1 + 0.1, h.v0 - 0.045, 0.05), 0.18, 0.09, [0, 1, 0], fine ? 0.02 : 0);
      }
      b.use(stone ? MAT.rock : MAT.planks, 0, 0.35).ao(0.85).bar(P(h.u0 - 0.16, h.v1 + 0.09, 0.02), P(h.u1 + 0.16, h.v1 + 0.09, 0.02), 0.14, 0.2, [0, 1, 0], fine ? 0.02 : 0);
    }
    // Something green climbs the walls that have no door.
    if (!holes.some((h) => h.door || h.open) && [1, 2, 3][side % 3] !== 2) ivy(b, green, SPRIG0 + SPRIG.roundClump, SPRIG0 + (o.barn ? SPRIG.lightClump : SPRIG.bloomMore), P, U, N, width * (green() < 0.5 ? 0.06 : 0.94), 1.3, topAt(width * 0.1) * 0.95, fine ? 7 : 3, (u, v) => u > 0.02 && u < width - 0.02 && !holes.some((h) => u > h.u0 - 0.2 && u < h.u1 + 0.2 && v > h.v0 - 0.15 && v < h.v1 + 0.2));
    side++;
    // Timber frame proud of the plaster.
    if (o.frame && o.upper === 'plaster') {
      const T = (u0: number, v0: number, u1: number, v1: number, w = 0.15): void => { b.use(MAT.planks, 0, 0.12 + 0.12 * r()).ao(0.88); b.bar(P(u0, v0, 0.015), P(u1, v1, 0.015), w, 0.075, N, fine ? 0.014 : 0, false); };
      const lo = o.stone < o.H - 0.3 ? o.stone : o.H, gable = topAt(width / 2) > topAt(0) + 0.5;
      // Timbers stop at doors and windows.
      const across = (u0: number, u1: number, v: number, w: number): void => { let u = u0; for (const h of holes.filter((q) => v > q.v0 - 0.1 && v < q.v1 + 0.1).sort((x, y) => x.u0 - y.u0)) { if (h.u0 - 0.02 > u + 0.1) T(u, v, h.u0 - 0.02, v, w); u = Math.max(u, h.u1 + 0.02); } if (u1 > u + 0.1) T(u, v, u1, v, w); };
      const brace = (u0: number, v0: number, u1: number, v1: number, w: number): void => { for (let i = 0; i <= 10; i++) { const u = u0 + ((u1 - u0) * i) / 10, v = v0 + ((v1 - v0) * i) / 10; if (holes.some((h) => u > h.u0 - 0.34 && u < h.u1 + 0.34 && v > h.v0 - 0.12 && v < h.v1 + 0.2)) return; } T(u0, v0, u1, v1, w); };
      across(0, width, lo + 0.02, 0.18);
      if (lo < o.H) { const posts = Math.max(2, Math.round(width / 1.5)); for (let i = 0; i <= posts; i++) { const u = clamp((i / posts) * width, 0.07, width - 0.07); if (!holes.some((h) => u > h.u0 - 0.12 && u < h.u1 + 0.12 && h.v1 > lo)) T(u, lo, u, Math.min(topAt(u), o.H + 0.02)); } const e = Math.min(0.95, width * 0.2); brace(0.08, o.H - 0.05, e, lo + 0.05, 0.11); brace(width - 0.08, o.H - 0.05, width - e, lo + 0.05, 0.11); }
      if (gable) { across(0, width, o.H + 0.02, 0.17); const y = o.H + (topAt(width / 2) - o.H) * 0.62, over = Math.max(o.H, ...holes.filter((h) => width / 2 > h.u0 && width / 2 < h.u1).map((h) => h.v1 + 0.16)); if (topAt(width / 2) - 0.12 > over + 0.15) T(width / 2, over, width / 2, topAt(width / 2) - 0.12); if (!holes.some((h) => y > h.v0 - 0.1 && y < h.v1 + 0.3)) across(width * 0.3, width * 0.7, y, 0.13); brace(width * 0.14, o.H + 0.05, width * 0.3, y, 0.11); brace(width * 0.86, o.H + 0.05, width * 0.7, y, 0.11); }
    }
  };
  const win = (u: number, v: number, w = 0.72, h = 0.86): Hole => ({ u0: u - w / 2, u1: u + w / 2, v0: v, v1: v + h }), two = o.H > 3.2;
  const eave = (): number => yE + 0.12, gab = (z: number) => (u: number): number => under(u - hw, z) + 0.02;
  const dz = -o.L * 0.1, front: Hole[] = [], gf: Hole[] = [], back: Hole[] = [win(o.L * 0.3, 0.95), win(o.L * 0.72, 0.95)], gb: Hole[] = [win(hw * 1.0, 0.95)];
  if (o.doorSide) { front.push({ u0: hl - dz - 0.5, u1: hl - dz + 0.5, v0: 0, v1: 1.95, door: true }, win(o.L * 0.18, 0.95), win(o.L * 0.86, 0.95, 0.66)); gf.push(win(hw * 0.62, 0.95), win(hw * 1.38, 0.95)); }
  else { gf.push({ u0: hw - 0.5, u1: hw + 0.5, v0: 0, v1: 1.95, door: true }, win(hw * 0.38, 0.98, 0.56, 0.74), win(hw * 1.62, 0.98, 0.56, 0.74)); front.push(win(o.L * 0.3, 0.95), win(o.L * 0.7, 0.95)); }
  if (two) { for (const u of [0.2, 0.5, 0.8]) { front.push(win(o.L * u, 2.45, 0.64, 0.78)); back.push(win(o.L * u, 2.45, 0.64, 0.78)); } gf.push(win(hw, 2.45, 0.7, 0.8)); gb.push(win(hw, 2.45, 0.7, 0.8)); }
  if (o.barn) { front.length = gf.length = gb.length = back.length = 0; front.push({ u0: hl - 1.3, u1: hl + 1.3, v0: 0, v1: 2.2, open: true }); back.push(win(o.L * 0.3, 1.2, 0.6, 0.5)); gb.push(win(hw, 1.2, 0.6, 0.5)); }
  gf.push(win(hw, o.H + 0.32, 0.5, 0.6)); gb.push(win(hw, o.H + 0.32, 0.5, 0.6));
  wall([hw, 0, hl], [0, 0, -1], [1, 0, 0], o.L, front, eave); wall([-hw, 0, -hl], [0, 0, 1], [-1, 0, 0], o.L, back, eave);
  wall([-hw, 0, hl], [1, 0, 0], [0, 0, 1], o.W, gf, gab(hl)); wall([hw, 0, -hl], [-1, 0, 0], [0, 0, -1], o.W, gb, gab(-hl));
  if (fine) for (const [x, z] of [[hw, hl], [hw, -hl], [-hw, hl], [-hw, -hl]]) for (let y = 0, i = 0; y < Math.min(o.stone, o.H) - 0.1; i++) { const h = 0.26 + 0.12 * r(), l = i % 2 ? 0.44 : 0.3, m = i % 2 ? 0.3 : 0.44; b.use(MAT.rock, 0, 0.45 + 0.4 * r()).ao(0.75 + 0.25 * clamp(y, 0, 1)); const c: Vec3 = [x - Math.sign(x) * (l / 2 - 0.09), y + h / 2, z - Math.sign(z) * (m / 2 - 0.09)]; b.bar(add(c, [0, -h / 2 + 0.012, 0]), add(c, [0, h / 2 - 0.012, 0]), l, m, [0, 0, 1], 0.035); y += h; }

  // Roof.
  const Z0 = -(hl + og), Z1 = hl + og;
  for (const s of [-1, 1]) {
    const nz = fine ? 8 : 5, nt = fine ? 6 : 4;
    for (let i = 0; i < nt; i++) for (let j = 0; j < nz; j++) {
      const t0 = i / nt, t1 = (i + 1) / nt, z0 = Z0 + ((Z1 - Z0) * j) / nz, z1 = Z0 + ((Z1 - Z0) * (j + 1)) / nz, lift = (p: Vec3, d: number): Vec3 => [p[0], p[1] + d, p[2]];
      const A = roof(s, t1, z0), B = roof(s, t1, z1), C = roof(s, t0, z1), D = roof(s, t0, z0), k = 1 / SIZE[MAT.shingle];
      b.use(MAT.shingle, PAINT.roof, 0.5).ao(fine ? 0.6 : 0.95); const dv = (1 - t1) * 3.4 * k; if (s > 0) b.quad(B, A, D, C, undefined, -z1 * k, dv); else b.quad(A, B, C, D, undefined, z0 * k, dv);
      b.use(MAT.planks, 0, 0.3).ao(0.34); if (s > 0) b.quad(lift(A, -0.08), lift(B, -0.08), lift(C, -0.08), lift(D, -0.08), undefined, 0, 0, true); else b.quad(lift(B, -0.08), lift(A, -0.08), lift(D, -0.08), lift(C, -0.08), undefined, 0, 0, true);
    }
    if (fine) {
      // Split shingles laid one by one: every course overlaps the one below, none is quite straight.
      const rows = Math.round((o.rise + hw) / 0.27), wob = r() * 9;
      for (let i = 0; i < rows; i++) {
        const t1 = (i + 1) / rows + 0.02, t0 = Math.max(0, t1 - 1.75 / rows);
        for (let z = Z0 - 0.02 - r() * 0.12; z < Z1 - 0.04;) {
          const w = 0.15 + 0.15 * r(), z0 = Math.max(Z0, z), z1 = Math.min(Z1 + 0.02, z + w - 0.012), j = (r() - 0.5) * 0.035, up = 0.035 + 0.03 * r(), th = 0.028 + 0.012 * r(); z += w;
          if (z1 - z0 < 0.05) continue;
          const slip = r() > 0.985 ? 0.09 : 0, e = t1 + j + slip + Math.sin(z * 1.7 + wob) * 0.008, P = (t: number, zz: number, y: number): Vec3 => { const p = roof(s, Math.min(1.03, t), zz), q = roof(s, Math.min(1.03, t) - 0.02, zz), d = norm(sub(p, q)), n: Vec3 = [s * -d[1] * -1 * -1, 0, 0]; void n; const nn = norm(cross(s > 0 ? [0, 0, 1] : [0, 0, -1], d)); return mad(p, nn[1] < 0 ? mul(nn, -1) : nn, y); };
          const a = P(e, z0, up + th), c = P(e, z1, up + th * (0.8 + 0.4 * r())), d = P(t0, z1, 0.012), f = P(t0, z0, 0.012), a1 = P(e, z0, up - 0.012), c1 = P(e, z1, up - 0.012), tone = r();
          b.use(MAT.shingle, PAINT.roof, tone).ao(0.86 + 0.14 * r());
          const u = Math.floor(r() * 9) / 9 + 0.012, v = Math.floor(r() * 8) / 8 + 0.02, face = (p: Vec3[], uv: number[], ao: number[]): void => { const n = norm(cross(sub(p[2], p[0]), sub(p[3], p[1]))), q = p.map((x, i2) => { b.ao(ao[i2]); return b.m.vert(x, n, uv[i2 * 2], uv[i2 * 2 + 1]); }); b.m.quad(q[0], q[1], q[2], q[3]); };
          const U = [u, v, u + 0.085, v, u + 0.085, v + 0.09, u, v + 0.09];
          if (s > 0) { face([c, a, f, d], U, [1, 1, 0.55, 0.55]); face([c1, a1, a, c], U, [0.45, 0.45, 0.8, 0.8]); face([a, a1, f, f], U, [0.6, 0.4, 0.4, 0.4]); face([c1, c, d, d], U, [0.4, 0.6, 0.4, 0.4]); }
          else { face([a, c, d, f], U, [1, 1, 0.55, 0.55]); face([a1, c1, c, a], U, [0.45, 0.45, 0.8, 0.8]); face([a1, a, f, f], U, [0.4, 0.6, 0.4, 0.4]); face([c, c1, d, d], U, [0.6, 0.4, 0.4, 0.4]); }
        }
      }
      // Rafter ends under the eave.
      for (let i = 0; i < 9; i++) { const z = Z0 + 0.3 + ((Z1 - Z0 - 0.6) * i) / 8, p = roof(s, 0.8, z), q = roof(s, 0.985, z); b.use(MAT.planks, 0, 0.2).ao(0.5).bar([p[0], p[1] - 0.15, z], [q[0], q[1] - 0.15, z], 0.08, 0.11, [0, 1, 0], 0.012); }
    }
    for (const z of [Z0, Z1]) for (let i = 0, n = fine ? 7 : 4; i < n; i++) { const p = roof(s, i / n, z), q = roof(s, (i + 1.04) / n, z), d = Math.sign(z) * 0.02; b.use(MAT.planks, PAINT.trim, 0.35).ao(0.95).bar([p[0], p[1] - 0.06, z + d], [q[0], q[1] - 0.06, z + d], 0.05, 0.24, [0, 1, 0], fine ? 0.012 : 0, i === n - 1); }
  }
  for (let i = 0, n = fine ? 16 : 5; i < n; i++) { const z0 = Z0 + ((Z1 - Z0) * i) / n, z1 = Z0 + ((Z1 - Z0) * (i + 1.12)) / n, y = (z: number): number => roof(1, 0, clamp(z, Z0, Z1))[1] + 0.05; b.use(MAT.shingle, PAINT.roof, 0.3 + 0.5 * r()).ao(1); for (const s of [-1, 1]) { const w = 0.19, A: Vec3 = [0, y(z0) + 0.06, z0], B: Vec3 = [0, y(z1) + 0.045, z1], C: Vec3 = [s * w, y(z1) - 0.12, z1], D: Vec3 = [s * w, y(z0) - 0.105, z0]; if (s > 0) b.quad(D, A, B, C); else b.quad(A, D, C, B); } }

  // Chimney: a crooked stack of fieldstones with a capping slab and a clay pot.
  if (!o.barn) { const cx = -o.W * 0.2, cz = o.chimney * o.L * 0.27, y0 = roof(-1, 0.45, cz)[1] - 0.8, top = o.H + o.rise + 0.45, n = 5; b.use(MAT.masonry, 0, 0.45);
    for (let i = 0; i < n; i++) { const p: Vec3 = [cx + 0.05 * Math.sin(i * 1.9), y0 + ((top - y0) * i) / n, cz + 0.04 * Math.cos(i * 2.3)], q: Vec3 = [cx + 0.05 * Math.sin((i + 1) * 1.9), y0 + ((top - y0) * (i + 1)) / n, cz + 0.04 * Math.cos((i + 1) * 2.3)]; const d = mul(norm(sub(q, p)), 0.07); b.bar(sub(p, d), add(q, d), 0.66 - 0.03 * i, 0.72 - 0.03 * i, [0, 0, 1], fine ? 0.05 : 0, false); }
    b.use(MAT.rock, 0, 0.5).bar([cx, top - 0.02, cz], [cx, top + 0.11, cz], 0.76, 0.82, [0, 0, 1], 0.035); b.use(MAT.barkPine, 0, 0.7).round([cx, top + 0.1, cz], [cx, top + 0.42, cz], 0.15, 0.115, 8); }
  if (o.porch) {
    const g = !o.doorSide, base: Vec3 = g ? [0, 0, hl] : [hw, 0, dz], out: Vec3 = g ? [0, 0, 1] : [1, 0, 0], along: Vec3 = g ? [1, 0, 0] : [0, 0, -1], P = (a: number, y: number, d: number): Vec3 => add(base, add(mul(along, a), add([0, y, 0], mul(out, d))));
    for (const s of [-1, 1]) { b.use(MAT.planks, 0, 0.25).ao(0.9).bar(P(s * 0.95, -1.4, 1.25), P(s * 0.95, 2.05, 1.25), 0.13, 0.13, out, 0.02); b.bar(P(s * 0.95, 1.55, 1.25), P(s * 0.5, 2.05, 1.25), 0.08, 0.09, out, 0.012); }
    b.bar(P(-1.2, 2.1, 1.25), P(1.2, 2.1, 1.25), 0.13, 0.15, [0, 1, 0], 0.02); b.use(MAT.shingle, PAINT.roof, 0.5).ao(0.95); const q = (a: number, d: number): Vec3 => P(a, 2.72 - d * 0.36 + (d > 1.5 ? 0.04 : 0), d);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) { const a0 = -1.35 + 2.7 * (i / 4), a1 = -1.35 + 2.7 * ((i + 1) / 4), d0 = 0.02 + 0.56 * j, d1 = d0 + 0.58; b.use(MAT.shingle, PAINT.roof, 0.3 + 0.5 * r()).ao(0.95).quad(q(a0, d1), q(a1, d1), q(a1, d0), q(a0, d0), undefined, a0 / 1.9, -d1 / 1.9); b.use(MAT.planks, 0, 0.25).ao(0.4).quad(mad(q(a1, d1), [0, 1, 0], -0.05), mad(q(a0, d1), [0, 1, 0], -0.05), mad(q(a0, d0), [0, 1, 0], -0.05), mad(q(a1, d0), [0, 1, 0], -0.05)); }
  }
  // Lamp by the door.
  if (!o.barn) { const l: Vec3 = o.doorSide ? [hw + 0.32, 1.95, dz + 0.85] : [0.85, 1.95, hl + 0.32], wallP: Vec3 = o.doorSide ? [hw, 2.2, dz + 0.85] : [0.85, 2.2, hl]; b.use(MAT.barkOak, 0, 0.05).ao(0.8).bar(wallP, [l[0], 2.2, l[2]], 0.03, 0.04); b.bar([l[0], 2.2, l[2]], [l[0], 2.08, l[2]], 0.02, 0.02); b.round([l[0], 2.06, l[2]], [l[0], 2.12, l[2]], 0.1, 0.02, 6); b.round([l[0], 1.83, l[2]], [l[0], 1.86, l[2]], 0.07, 0.075, 6); b.use(MAT.plaster, 0, 0.5, 0.5, 0.02); b.m.A = [1, 0.02, 0.5, 0.5]; b.round([l[0], 1.86, l[2]], [l[0], 2.06, l[2]], 0.06, 0.075, 6, false); }

  // Hand-built: nothing is plumb.
  const a = rng(777)() * 6, m = b.m;
  for (let i = 0; i < m.count; i++) {
    const x = m.pos[i * 3], y = m.pos[i * 3 + 1], z = m.pos[i * 3 + 2], w = clamp(y / 3, 0, 1.6);
    m.pos[i * 3] = x + w * 0.045 * Math.sin(z * 0.8 + a) + 0.018 * Math.sin(y * 2.1 + z * 1.7); m.pos[i * 3 + 1] = y + w * 0.035 * Math.sin(x * 0.9 + z * 0.7 + a); m.pos[i * 3 + 2] = z + w * 0.04 * Math.sin(x * 0.9 + a * 2) + 0.018 * Math.sin(y * 2.4 + x * 1.9);
  }
  return m;
}

/** Tapered stone tower with a gallery, a glazed lamp room and a shingled cap. Lamp centre at LIGHT_Y. */
export const LIGHT_Y = 10.15;
export function lighthouse(fine: boolean): MeshBuilder {
  const b = new Build(rng(31)), S = fine ? 28 : 12, H = 9, rad = (y: number): number => 1.28 + 0.85 * Math.pow(1 - clamp(y / H, 0, 1), 1.7), m = b.m;
  b.use(MAT.masonry, 0, 0.55); const rows = fine ? 14 : 5, base = m.count, k = 1 / SIZE[MAT.masonry];
  for (let j = 0; j <= rows; j++) { const y = -2.5 + ((H + 2.5) * j) / rows, R0 = rad(Math.max(0, y)) + (y < 0 ? 0.12 : 0); for (let i = 0; i <= S; i++) { const a = (i / S) * 2 * Math.PI, n: Vec3 = [Math.cos(a), 0.12, -Math.sin(a)]; b.ao(0.55 + 0.45 * clamp(y / 1.2, 0, 1)); m.B = [(y > 5.4 && y < 7.4 ? MAT.plaster : MAT.masonry) / 255, (y > 5.4 && y < 7.4 ? PAINT.trim : 0) / 255, 0, 0]; m.vert([Math.cos(a) * R0, y, -Math.sin(a) * R0], norm(n), (i / S) * 6, y * k); } }
  for (let j = 0; j < rows; j++) for (let i = 0; i < S; i++) { const q = base + j * (S + 1) + i; m.quad(q, q + 1, q + S + 2, q + S + 1); }
  b.use(MAT.rock, 0, 0.6); b.round([0, H - 0.05, 0], [0, H + 0.12, 0], 1.75, 1.8, S); b.round([0, H - 0.4, 0], [0, H - 0.05, 0], 1.34, 1.75, S, false, 0.6);
  for (let i = 0; i < (fine ? 16 : 8); i++) { const a = (i / (fine ? 16 : 8)) * 6.2832, p: Vec3 = [Math.cos(a) * 1.68, H + 0.1, Math.sin(a) * 1.68]; b.use(MAT.barkOak, 0, 0.1).bar(p, add(p, [0, 0.85, 0]), 0.04, 0.04); const a2 = ((i + 1) / (fine ? 16 : 8)) * 6.2832; for (const y of [0.5, 0.85]) b.bar(add(p, [0, y, 0]), [Math.cos(a2) * 1.68, H + 0.1 + y, Math.sin(a2) * 1.68], 0.035, 0.035, [0, 1, 0], 0.006, false); }
  for (let i = 0; i < 8; i++) { const a = (i / 8) * 6.2832, c = (y: number): Vec3 => [Math.cos(a) * 0.86, y, Math.sin(a) * 0.86]; b.use(MAT.planks, PAINT.trim, 0.3).bar(c(H + 0.1), c(H + 2.0), 0.075, 0.075, [Math.cos(a), 0, Math.sin(a)], 0.012, false); }
  b.use(MAT.rock, 0, 0.5).round([0, H + 0.1, 0], [0, H + 0.45, 0], 0.9, 0.9, 16); m.A = [1, 0.0, 0.5, 0.5]; m.B = [MAT.plaster / 255, 0, 0, 0]; b.round([0, LIGHT_Y - 0.33, 0], [0, LIGHT_Y + 0.33, 0], 0.26, 0.26, 12);
  for (let j = 0; j < 4; j++) { b.use(MAT.shingle, PAINT.roof, 0.3 + 0.12 * j).ao(j ? 1 : 0.9); const f = (t: number): [number, number] => [1.22 * Math.pow(1 - t, 0.72) + 0.03, H + 1.95 + 1.35 * t]; const [r0, y0] = f(j / 4), [r1, y1] = f((j + 1) / 4); b.round([0, y0, 0], [0, y1 + 0.02, 0], r0 + 0.05, r1, S, false); }
  b.use(MAT.planks, 0, 0.2).ao(0.5).round([0, H + 2.0, 0], [0, H + 1.93, 0], 1.22, 1.2, S); b.use(MAT.barkOak, 0, 0.1).ao(1).round([0, H + 3.2, 0], [0, H + 4.0, 0], 0.045, 0.015, 6);
  if (fine) { const a = -0.0, R0 = rad(0.9); b.use(MAT.planks, PAINT.trim, 0.4).ao(0.8).bar([Math.cos(a) * (R0 + 0.02), 0, 0], [Math.cos(a) * (rad(1.9) + 0.02), 1.9, 0], 0.95, 0.14, [1, 0, 0], 0.02); b.use(MAT.rock, 0, 0.6).bar([R0 + 0.35, -0.1, -0.7], [R0 + 0.35, -0.1, 0.7], 0.9, 0.18, [0, 1, 0], 0.04); for (const [y, t] of [[3.2, 2.2], [5.0, 4.1], [7.6, 0.6]]) { const p: Vec3 = [Math.cos(t) * rad(y), y, Math.sin(t) * rad(y)], n: Vec3 = [Math.cos(t), 0, Math.sin(t)]; m.A = [1, t / 7, 0.5, 1]; m.B = [MAT.plaster / 255, 0, 0, 0]; const s: Vec3 = [-Math.sin(t), 0, Math.cos(t)], q = [[-1, 0], [1, 0], [1, 1], [-1, 1]].map(([u, v]) => m.vert(add(mad(mad(p, s, -u * 0.22), n, 0.03), [0, v * 0.7, 0]), n, u * 0.5 + 0.5, v)); m.quad(q[0], q[1], q[2], q[3]); b.use(MAT.rock, 0, 0.6).bar(add(mad(mad(p, s, -0.34), n, 0.05), [0, -0.05, 0]), add(mad(mad(p, s, 0.34), n, 0.05), [0, -0.05, 0]), 0.2, 0.1); } }
  return m;
}

/** Two metres of jetty: loose boards on cross beams and driven posts. Runs along +z, deck top at y = 0. */
export function pier(seed: number): MeshBuilder {
  const r = rng(seed), b = new Build(r);
  for (let z = 0.02; z < 1.98; z += 0.235) b.use(MAT.planks, 0, r()).ao(0.9 + 0.1 * r()).bar([-0.78 + r() * 0.07, -0.03 + r() * 0.012, z + 0.1], [0.78 - r() * 0.07, -0.03 + r() * 0.012, z + 0.1 + (r() - 0.5) * 0.03], 0.2, 0.05, [0, 1, 0], 0.01);
  for (const s of [-1, 1]) { b.use(MAT.planks, 0, 0.15).ao(0.5).bar([s * 0.55, -0.14, 0], [s * 0.55, -0.14, 2], 0.12, 0.15, [0, 1, 0], 0.015, false); const x = s * (0.78 + r() * 0.04), up = 0.28 + r() * 0.35, lean = (r() - 0.5) * 0.12; b.use(MAT.barkOak, 0, 0.35).ao(0.85).round([x + lean, -4.2, 0.35], [x, up, 0.35], 0.12, 0.1, 9); b.use(MAT.planks, 0, 0.75).round([x + lean * 0.05, up - 0.22, 0.35], [x, up - 0.1, 0.35], 0.125, 0.125, 9, false); }
  return b.m;
}
/** Open boat, 4 m, lapped planks, thwarts and a pair of oars. Bow towards +z, waterline at y = 0. */
export function boat(seed: number, mast: boolean): MeshBuilder {
  const r = rng(seed), b = new Build(r), m = b.m, L = 4.1, NS = 14, NP = 6;
  const hull = (s: number, z: number, p: number): Vec3 => { const f = z * 2 - 1, beam = 0.78 * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(f + 0.12) / 1.12, 2.4)), 0.62), rise = 0.42 + 0.32 * f * f * (f > 0 ? 1.35 : 0.8), a = p ** 0.8 * 1.45; return [s * beam * Math.sin(a) * (0.85 + 0.15 * p), -0.28 + (rise + 0.28) * (1 - Math.cos(a)) * 1.13 + (f > 0 ? 0.25 : 0.12) * f * f * (1 - p), f * L * 0.5]; };
  for (const s of [-1, 1]) for (let j = 0; j < NP; j++) for (let i = 0; i < NS; i++) {
    const z0 = i / NS, z1 = (i + 1) / NS, p0 = j / NP, p1 = (j + 1) / NP, lap = 0.025, O = (z: number, p: number, d: number): Vec3 => { const q = hull(s, z, p); return [q[0] + s * d, q[1] - d * 0.4, q[2]]; };
    b.use(MAT.planks, j === NP - 1 ? PAINT.trim : j < 2 ? PAINT.roof : 0, 0.35 + 0.3 * ((j * 7) % 3) / 3).ao(0.6 + 0.4 * p1);
    const A = O(z0, p0, lap), B = O(z1, p0, lap), C = O(z1, p1, 0.004), D = O(z0, p1, 0.004); if (s > 0) b.quad(B, A, D, C, undefined, j * 0.14, z0 * 3, false); else b.quad(A, B, C, D, undefined, j * 0.14, z0 * 3, false);
    b.use(MAT.planks, 0, 0.3).ao(0.35 + 0.5 * p1); const a = O(z0, p0, -0.03), c = O(z1, p0, -0.03), d = O(z1, p1, -0.03), e = O(z0, p1, -0.03); if (s > 0) b.quad(a, c, d, e); else b.quad(c, a, e, d);
  }
  for (const s of [-1, 1]) for (let i = 0; i < NS; i++) { const p = hull(s, i / NS, 1), q = hull(s, (i + 1) / NS, 1); b.use(MAT.planks, PAINT.trim, 0.4).ao(1).bar(p, q, 0.07, 0.06, [0, 1, 0], 0.012, false); }
  for (const f of [0.28, 0.5, 0.72]) { const p = hull(1, f, 0.72); b.use(MAT.planks, 0, 0.6).ao(0.85).bar([-p[0], p[1], p[2]], [p[0], p[1], p[2]], 0.24, 0.04); }
  if (mast) { b.use(MAT.planks, 0, 0.5).round([0, 0, 0.35], [0.03, 3.4, 0.3], 0.055, 0.03, 8); b.round([0.04, 1.0, -1.35], [0.04, 3.15, 1.05], 0.03, 0.022, 6); const n = 14, w = (t: number, o = 0): Vec3 => [0.04 + 0.03 * Math.sin(t * 11) * o, 0.965 + 2.15 * t - 0.055 - 0.035 * o - 0.03 * Math.abs(Math.sin(t * Math.PI * 6)), -1.35 + 2.4 * t]; // the sail, rolled along its yard and tied
    b.use(MAT.plaster, PAINT.cloth, 0.55).ao(0.92); for (const o of [0, 1]) for (let i = 0; i < n; i++) { const t0 = 0.03 + (0.94 * i) / n, t1 = 0.03 + (0.94 * (i + 1.06)) / n, h = (t: number): number => (o ? 0.05 : 0.068) * Math.min(1, 6 * Math.min(t, 1 - t) + 0.35) * (0.82 + 0.18 * Math.abs(Math.sin(t * Math.PI * 6))); b.round(w(t0, o), w(t1, o), h(t0), h(t1), 7, false); }
    b.use(MAT.barkOak, 0, 0.1).ao(0.7); for (let k = 0; k < 6; k++) { const t = 0.085 + k * 0.166, p = w(t, 0.5), q = w(t + 0.012, 0.5); b.round(p, q, 0.078, 0.078, 8, false); } }
  else for (const s of [-1, 1]) { b.use(MAT.planks, 0, 0.7).bar([s * 0.18, 0.22, -1.2], [s * 0.3, 0.3, 1.25], 0.045, 0.045, [0, 1, 0], 0.01); b.bar([s * 0.3, 0.3, 1.2], [s * 0.33, 0.32, 1.75], 0.15, 0.025, [0, 1, 0], 0.005); }
  return m;
}
/** Small yard things, one mesh each: lamp post, barrel, firewood, fence bay, well, crates. */
export const YARD: Record<'post' | 'barrel' | 'wood' | 'fence' | 'well' | 'crate', (r: Rand) => MeshBuilder> = {
  post: (r) => { const b = new Build(r); b.use(MAT.planks, 0, 0.2).bar([0, -0.6, 0], [0.03, 2.35, 0], 0.12, 0.12, [0, 0, 1], 0.02); b.bar([0.02, 2.2, 0], [0.55, 2.3, 0], 0.07, 0.08, [0, 1, 0], 0.012); b.bar([0.02, 1.85, 0], [0.32, 2.24, 0], 0.05, 0.05, [0, 1, 0], 0.01); b.use(MAT.barkOak, 0, 0.05).round([0.5, 2.1, 0], [0.5, 2.2, 0], 0.13, 0.02, 6); b.round([0.5, 1.79, 0], [0.5, 1.83, 0], 0.09, 0.1, 6); b.m.A = [1, 0.03, 0.5, 0.5]; b.m.B = [MAT.plaster / 255, 0, 0, 0]; b.round([0.5, 1.83, 0], [0.5, 2.1, 0], 0.075, 0.1, 6, false); return b.m; },
  barrel: (r) => { const b = new Build(r), f = [0.24, 0.285, 0.3, 0.285, 0.24]; b.use(MAT.planks, 0, 0.35); for (let i = 0; i < 4; i++) b.round([0, 0.2 * i - 0.02, 0], [0, 0.2 * i + 0.18, 0], f[i], f[i + 1], 14, i === 3, i ? 1 : 0.6); b.use(MAT.barkOak, 0, 0.05); for (const y of [0.12, 0.6]) b.round([0, y, 0], [0, y + 0.05, 0], 0.285, 0.29, 14, false); return b.m; },
  wood: (r) => { const b = new Build(r); for (let y = 0; y < 5; y++) for (let x = 0; x < 9 - (y % 2); x++) { const q = 0.07 + 0.02 * r(), c: Vec3 = [-0.62 + x * 0.15 + (y % 2) * 0.075, 0.08 + y * 0.135, 0]; b.use(MAT.barkOak, 0, r()).ao(0.6 + 0.08 * y).round([c[0], c[1], -0.24 + r() * 0.05], [c[0], c[1], 0.24 + r() * 0.05], q, q, 7, false); b.use(MAT.planks, 0, 0.6 + 0.4 * r()).round([c[0], c[1], 0.25], [c[0], c[1], 0.262 + r() * 0.03], q * 0.98, q * 0.96, 7); } for (const s of [-1, 1]) b.use(MAT.planks, 0, 0.2).bar([s * 0.74, -0.3, 0], [s * 0.76, 0.95, 0], 0.07, 0.07); return b.m; },
  fence: (r) => { const b = new Build(r); for (const x of [0, 1.0]) b.use(MAT.barkOak, 0, r()).round([x, -0.5, 0], [x + (r() - 0.5) * 0.08, 0.95 + r() * 0.12, (r() - 0.5) * 0.08], 0.06, 0.05, 7); for (const y of [0.35, 0.7]) b.use(MAT.planks, 0, r()).bar([-0.12, y + (r() - 0.5) * 0.08, 0.05], [1.95, y + (r() - 0.5) * 0.1, 0.05], 0.04, 0.09, [0, 1, 0], 0.012); return b.m; },
  well: (r) => { const b = new Build(r), n = 12; for (let y = 0; y < 3; y++) for (let i = 0; i < n; i++) { const a0 = ((i + (y % 2) * 0.5) / n) * 6.2832, a1 = a0 + 6.2832 / n - 0.03, P = (a: number): Vec3 => [Math.cos(a) * 0.72, 0.14 + y * 0.26, Math.sin(a) * 0.72]; b.use(MAT.rock, 0, 0.3 + 0.6 * r()).ao(0.7 + 0.15 * y).bar(P(a0), P(a1), 0.26, 0.25, [0, 1, 0], 0.035); } b.use(MAT.rock, 0, 0.1).ao(0.12).round([0, 0.2, 0], [0, 0.22, 0], 0.6, 0.6, n); for (const s of [-1, 1]) b.use(MAT.planks, 0, 0.2).ao(0.95).bar([s * 0.78, -0.4, 0], [s * 0.74, 1.95, 0], 0.11, 0.11, [0, 0, 1], 0.015); b.round([-0.8, 1.5, 0], [0.8, 1.5, 0], 0.07, 0.07, 9); for (const s of [-1, 1]) { b.use(MAT.shingle, PAINT.roof, 0.5); const A: Vec3 = [-1.05, 1.85, s * 0.72], B: Vec3 = [1.05, 1.85, s * 0.72], C: Vec3 = [1.05, 2.42, 0], D: Vec3 = [-1.05, 2.42, 0]; if (s > 0) { b.quad(A, B, C, D); b.ao(0.4).quad(mad(B, [0, 1, 0], -0.04), mad(A, [0, 1, 0], -0.04), mad(D, [0, 1, 0], -0.04), mad(C, [0, 1, 0], -0.04)); } else { b.quad(B, A, D, C); b.ao(0.4).quad(mad(A, [0, 1, 0], -0.04), mad(B, [0, 1, 0], -0.04), mad(C, [0, 1, 0], -0.04), mad(D, [0, 1, 0], -0.04)); } } return b.m; },
  crate: (r) => { const b = new Build(r), one = (c: Vec3, s: number): void => { for (let i = 0; i < 4; i++) for (const z of [-1, 1]) { b.use(MAT.planks, 0, 0.3 + 0.5 * r()).bar([c[0] - s, c[1] + s * (0.25 + 0.5 * i), c[2] + z * s * 0.96], [c[0] + s, c[1] + s * (0.25 + 0.5 * i), c[2] + z * s * 0.96], 0.03, s * 0.46, [0, 1, 0], 0.008); b.bar([c[0] + z * s * 0.96, c[1] + s * (0.25 + 0.5 * i), c[2] - s], [c[0] + z * s * 0.96, c[1] + s * (0.25 + 0.5 * i), c[2] + s], 0.03, s * 0.46, [0, 1, 0], 0.008); } b.use(MAT.planks, 0, 0.6).bar([c[0] - s, c[1] + s * 1.92, c[2]], [c[0] + s, c[1] + s * 1.92, c[2]], s * 1.9, 0.03); }; one([0, 0, 0], 0.3); one([0.55, 0, 0.12], 0.24); one([0.1, 0.58, 0.03], 0.22); return b.m; },
};
