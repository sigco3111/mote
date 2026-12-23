/**
 * Grows the tree models at start. Broadleaved kinds use space colonisation: twigs compete for points scattered in a crown made of billows,
 * limbs get the thickness their twigs need. The spruce of the high slopes is built whorl by whorl. Local space: y up, foot at the origin, metres.
 */
import { add, clamp, cross, dot, len, mad, mix3, mul, norm, sub, type Vec3 } from '../math';
import { MAT, SPRIG, SPRIG0 } from './bake';
import { MeshBuilder, rng } from './kit';

export interface TreeModel { near: MeshBuilder; mid: MeshBuilder; height: number; radius: number; trunk: number; bark: number }
interface Blob { c: Vec3; r: Vec3 }
type Rand = () => number;

const V = (x: number, y: number, z: number): Vec3 => [x, y, z];
const ball = (r: Rand): Vec3 => { for (;;) { const p = V(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1), l = len(p); if (l < 1 && l > 0.02) return p; } };
const inBlob = (p: Vec3, b: Blob): number => Math.hypot((p[0] - b.c[0]) / b.r[0], (p[1] - b.c[1]) / b.r[1], (p[2] - b.c[2]) / b.r[2]);

/** Vertex channels: A = ao, sway of the limb, phase, leaf flag. B = texture layer / 255, own random (fills the crown while growing), flutter, clump tone. */
function tube(m: MeshBuilder, pts: Vec3[], rad: number[], sides: number, layer: number, sway: (p: Vec3) => number, phase: number, flare = 0): void {
  const base = m.count, rep = Math.max(1, Math.round((2 * Math.PI * rad[0]) / 0.75));
  let side = norm(cross(sub(pts[1], pts[0]), Math.abs(pts[1][1] - pts[0][1]) > 0.8 * len(sub(pts[1], pts[0])) ? [0, 0, 1] : [0, 1, 0])), run = 0;
  for (let i = 0; i < pts.length; i++) {
    const d = norm(sub(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)])), p = pts[i];
    side = norm(mad(side, d, -dot(side, d)));
    const up = cross(d, side);
    if (i) run += len(sub(p, pts[i - 1]));
    m.A = [flare ? clamp(0.45 + p[1] * 0.5, 0.45, 1) : 0.75, sway(p), phase, 0]; m.B = [layer / 255, 0, 0, 0.5];
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * 2 * Math.PI, n = add(mul(side, Math.cos(a)), mul(up, -Math.sin(a)));
      // Buttress roots: lobes that fade within half a metre.
      const root = flare * Math.exp(-Math.max(0, p[1]) / 0.38) * (0.55 + 0.45 * Math.cos(a * 5 + phase * 6) + 0.25 * Math.cos(a * 3 + phase * 11));
      m.vert(mad(p, n, rad[i] * (1 + root)), norm(mad(n, d, i && i < pts.length - 1 ? -(rad[i + 1] - rad[i - 1]) / Math.max(0.05, len(sub(pts[i + 1], pts[i - 1]))) : 0)), (k / sides) * rep, run / 0.9);
    }
  }
  for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k < sides; k++) { const a = base + i * (sides + 1) + k, b = a + sides + 1; m.quad(a, a + 1, b + 1, b); }
}

/** A leaf card: bent sheet n x n, foot at `foot`, growing along dir. Normals are pushed outwards from the clump, so a crown shades like a volume. */
function card(m: MeshBuilder, foot: Vec3, dir: Vec3, face: Vec3, w: number, l: number, n: number, bend: number, droop: number, layer: number, own: number, sway: number, phase: number, puff: (p: Vec3) => Vec3, ao: (p: Vec3) => number, keep: number, tone: number): void {
  const d = norm(dir), f = norm(mad(face, d, -dot(face, d))), s = cross(d, f), base = m.count;
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    const u = i / n, v = j / n, x = u * 2 - 1, p = mad(mad(mad(foot, d, v * l), s, x * w * 0.5), f, -bend * w * x * x * 0.5);
    p[1] -= droop * l * v * v;
    m.A = [ao(p), sway, phase, 1]; m.B = [(SPRIG0 + layer) / 255, own, 0.25 + 0.75 * v, tone];
    m.vert(p, norm(mix3(norm(add(f, add(mul(s, x * 1.05), mul(d, (v * 2 - 1) * 0.95)))), puff(p), keep)), u, v);
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = base + j * (n + 1) + i, b = a + n + 1; m.quad(a, a + 1, b + 1, b); }
}

/** Disc of earth and torn roots under the trunk: only seen once the tree has been thrown over. */
function rootPlate(m: MeshBuilder, r: Rand, R: number, layer: number): void {
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * 6.283 + r() * 0.4, L = R * (1.6 + r() * 1.6), dy = 0.25 + r() * 0.5, pts: Vec3[] = [];
    for (let k = 0; k <= 3; k++) { const t = k / 3; pts.push(V(Math.cos(a + t * 0.5) * L * t, -0.05 - dy * t * (1.3 - 0.4 * t), Math.sin(a + t * 0.5) * L * t)); }
    tube(m, pts, [R * 0.34, R * 0.26, R * 0.16, R * 0.04], 5, layer, () => 0, r());
  }
}

interface Broad {
  height: number; trunk: Vec3[]; trunkR: number; blobs: Blob[]; points: number; step: number; reach: number; kill: number; lift: number; wobble: number;
  bark: number; sprigs: readonly number[]; more: readonly number[]; card: number; cardsPerTip: number; flat: number; droop: number; tip: number;
}
function broad(o: Broad, seed: number): TreeModel {
  const r = rng(seed), px: Vec3[] = [], par: number[] = [], kids: number[] = [];
  const node = (p: Vec3, q: number): number => { px.push(p); par.push(q); kids.push(0); if (q >= 0) kids[q]++; return px.length - 1; };
  o.trunk.forEach((p, i) => node(p, i - 1));
  const vol = o.blobs.map((b) => Math.pow(b.r[0] * b.r[1] * b.r[2], 0.75)), sum = vol.reduce((a, b) => a + b, 0);
  const at: Vec3[] = [], near: number[] = [], nd: number[] = [];
  for (let i = 0; i < o.points; i++) {
    let k = 0, w = r() * sum; while (k < vol.length - 1 && (w -= vol[k]) > 0) k++;
    const b = o.blobs[k], q = ball(r), l = len(q), s = Math.pow(l, 0.35) / l; at.push(V(b.c[0] + q[0] * s * b.r[0], b.c[1] + q[1] * s * b.r[1], b.c[2] + q[2] * s * b.r[2])); near.push(0); nd.push(1e9);
  }
  const look = (from: number): void => { for (let a = 0; a < at.length; a++) for (let n = from; n < px.length; n++) { const p = px[n], q = at[a], d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2; if (d < nd[a]) { nd[a] = d; near[a] = n; } } };
  look(2);
  for (let it = 0; it < 90 && at.length; it++) {
    const pull = new Map<number, Vec3>(), first = px.length;
    let any = false;
    for (let a = 0; a < at.length; a++) if (nd[a] < o.reach * o.reach) { const n = near[a], v = mul(sub(at[a], px[n]), 1 / Math.sqrt(nd[a])), s = pull.get(n); pull.set(n, s ? add(s, v) : v); any = true; }
    if (!any) { let b = 0; for (let a = 1; a < at.length; a++) if (nd[a] < nd[b]) b = a; pull.set(near[b], sub(at[b], px[near[b]])); }
    for (const [n, v] of pull) {
      if (kids[n] > 3) continue;
      const back = par[n] >= 0 ? norm(sub(px[n], px[par[n]])) : V(0, 1, 0);
      node(mad(px[n], norm(add(add(norm(v), mul(back, 0.45)), add(V(0, o.lift, 0), mul(ball(r), o.wobble)))), o.step), n);
    }
    if (px.length === first) break;
    look(first);
    for (let a = at.length - 1; a >= 0; a--) if (nd[a] < o.kill * o.kill) { at.splice(a, 1); near.splice(a, 1); nd.splice(a, 1); }
  }
  // Limb thickness from the twigs it carries; the thickest child continues a limb, the others start new ones.
  const N = px.length, e = 2.05, rad = new Array<number>(N).fill(0), main = new Array<number>(N).fill(-1);
  for (let i = N - 1; i >= 0; i--) { rad[i] = kids[i] ? Math.pow(rad[i], 1 / e) : o.tip; if (par[i] >= 0) rad[par[i]] += Math.pow(rad[i], e); }
  for (let i = N - 1; i > 0; i--) { const q = par[i]; if (main[q] < 0 || rad[i] > rad[main[q]]) main[q] = i; }
  const fix = o.trunkR / rad[0], T = o.trunk.length;
  for (let i = 0; i < N; i++) rad[i] = Math.max(o.tip * 0.8, rad[i] * (1 + (fix - 1) * clamp((rad[i] - o.tip) / (rad[0] - o.tip), 0, 1)));
  for (let k = 0; k < 2; k++) for (let i = T; i < N; i++) if (main[i] >= 0) px[i] = mix3(px[i], mul(add(px[par[i]], px[main[i]]), 0.5), 0.5);
  const near0 = new MeshBuilder(), mid = new MeshBuilder(), reachX = Math.max(...px.map((p) => Math.hypot(p[0], p[2])));
  const sway = (p: Vec3): number => clamp(Math.hypot(p[0] - o.trunk[0][0], p[2] - o.trunk[0][2]) / reachX, 0, 1) ** 1.3 * 0.9;
  const starts = [0]; for (let i = 1; i < N; i++) if (main[par[i]] !== i) starts.push(i);
  for (const s of starts) {
    const pts: Vec3[] = [], rr: number[] = [];
    if (s) { pts.push(px[par[s]]); rr.push(rad[s]); }
    for (let i = s; i >= 0; i = main[i]) { pts.push(px[i]); rr.push(rad[i]); if (rad[i] < 0.014) break; }
    if (pts.length < 2) continue;
    const ph = r(), R0 = rr[s ? 0 : 0];
    if (R0 > 0.017) tube(near0, pts, rr, s === 0 ? 12 : R0 > 0.09 ? 8 : R0 > 0.04 ? 5 : 3, o.bark, sway, ph, s === 0 ? 0.55 : 0);
    if (R0 > 0.05) {
      const q = pts.map((_, i) => i).filter((i) => i === pts.length - 1 || i % (s ? 3 : 2) === 0);
      if (q.length > 1) tube(mid, q.map((i) => pts[i]), q.map((i) => rr[i]), s === 0 ? 7 : 4, o.bark, sway, ph, s === 0 ? 0.5 : 0);
    }
  }
  rootPlate(near0, r, o.trunkR, o.bark); rootPlate(mid, r, o.trunkR, o.bark);
  // Leaves.
  const top = Math.max(...o.blobs.map((b) => b.c[1] + b.r[1])), low = Math.min(...o.blobs.map((b) => b.c[1] - b.r[1])), cc = mul(o.blobs.reduce((a, b) => add(a, b.c), V(0, 0, 0)), 1 / o.blobs.length);
  const ao = (p: Vec3): number => { let d = 0; for (const b of o.blobs) d = Math.max(d, 1 - inBlob(p, b)); return (0.34 + 0.66 * (1 - clamp(d / 0.75, 0, 1)) ** 1.2) * (0.66 + 0.34 * clamp((p[1] - low) / (top - low) + 0.15, 0, 1)); };
  let n = 0;
  for (let i = T; i < N; i++) {
    const tip = kids[i] === 0; if (!tip && (rad[i] > 0.03 || r() > 0.3)) continue;
    let b = o.blobs[0], bd = 1e9; for (const q of o.blobs) { const d = inBlob(px[i], q); if (d < bd) { bd = d; b = q; } }
    const puff = (p: Vec3): Vec3 => norm(add(norm(V((p[0] - b.c[0]) / b.r[0] ** 2, (p[1] - b.c[1]) / b.r[1] ** 2 + 0.12, (p[2] - b.c[2]) / b.r[2] ** 2)), mul(norm(sub(p, mad(cc, V(0, 1, 0), -1))), 0.55)));
    const out = puff(px[i]), grow = norm(sub(px[i], px[par[i]]));
    for (let c = 0; c < (tip ? o.cardsPerTip : 1); c++) {
      const d = norm(add(add(mul(grow, 0.7), mul(out, 0.45)), add(V(0, 0.1 - o.droop * 0.3, 0), mul(ball(r), 0.55 + c * 0.45)))), size = o.card * (0.78 + 0.44 * r()), f = norm(add(add(mul(out, 0.55), V(0, o.flat, 0)), mul(ball(r), 0.95)));
      const pick = r(), layer = o.sprigs[Math.floor(pick * o.sprigs.length)], more = o.more[Math.floor(pick * o.more.length)], own = r(), ph = r(), tone = clamp(0.5 + (r() - 0.5) * 0.7, 0, 1), foot = mad(px[i], d, -0.3 * size);
      card(near0, foot, d, f, size, size, 2, 0.3 + r() * 0.35, o.droop * (0.2 + 0.5 * r()), layer, own, sway(px[i]), ph, puff, ao, 0.5, tone);
      if (n++ % 2 === 0) card(mid, mad(px[i], d, -0.45 * size), d, norm(mad(f, out, 0.7)), size * 1.36, size * 1.36, 1, 0.2, o.droop * 0.3, more, own, sway(px[i]), ph, puff, ao, 0.5, tone);
    }
  }
  return finish(near0, mid, o.trunkR, o.bark);
}
function finish(near: MeshBuilder, mid: MeshBuilder, trunk: number, bark: number): TreeModel {
  let h = 0, w = 0;
  for (let i = 0; i < near.count; i++) { h = Math.max(h, near.pos[i * 3 + 1]); w = Math.max(w, Math.hypot(near.pos[i * 3], near.pos[i * 3 + 2])); }
  return { near, mid, height: h, radius: Math.hypot(Math.max(w, h / 2), 0) , trunk, bark };
}
/** Billows spread over an ellipsoid (its lower part left open). */
function billows(r: Rand, c: Vec3, e: Vec3, n: number, size: number, from: number): Blob[] {
  const out: Blob[] = [{ c, r: mul(e, 0.62) }];
  for (let i = 0; i < n; i++) {
    const y = from + ((1 - from) * (i + 0.5)) / n, q = Math.sqrt(Math.max(0, 1 - y * y)), a = i * 2.39996 + r() * 0.7, s = size * (0.78 + 0.5 * r());
    out.push({ c: V(c[0] + Math.cos(a) * q * e[0] * 0.72, c[1] + y * e[1] * 0.72, c[2] + Math.sin(a) * q * e[2] * 0.72), r: V(s, s * 0.8, s) });
  }
  return out;
}
/** Trunk line with a lean and a couple of slow bends. */
function trunkLine(r: Rand, h: number, step: number, lean: number, wob: number): Vec3[] {
  const a = r() * 6.283, b = r() * 6.283, out: Vec3[] = [];
  for (let y = -0.35; y <= h; y += step) { const t = Math.max(0, y) / h, w = wob * Math.sin(t * 5 + b) * t; out.push(V(Math.cos(a) * lean * t ** 1.4 + Math.cos(b) * w, y, Math.sin(a) * lean * t ** 1.4 + Math.sin(b) * w)); }
  return out;
}

/** Wide, round, solitary: the tree of the meadows. */
export function meadowTree(v: number): TreeModel {
  const r = rng(4200 + v * 77), H = [2.3, 2.0, 2.6][v], t = trunkLine(r, H, 0.33, 0.35 + 0.3 * r(), 0.16), top = t[t.length - 1], e = V(3.5 - v * 0.15, 2.7 + v * 0.2, 3.5 - v * 0.1);
  const c = V(top[0], H + e[1] * 0.86, top[2]);
  return broad({ height: 8, trunk: t, trunkR: 0.34, blobs: billows(r, c, e, 11, 1.42, -0.42), points: 640, step: 0.32, reach: 4.2, kill: 0.5, lift: 0.12, wobble: 0.32, bark: MAT.barkOak, sprigs: v === 2 ? [SPRIG.round, SPRIG.bloom, SPRIG.bloom, SPRIG.bloom] : [SPRIG.round, SPRIG.roundClump, SPRIG.roundClump], more: v === 2 ? [SPRIG.roundMore, SPRIG.bloomMore, SPRIG.bloomMore, SPRIG.bloomMore] : [SPRIG.roundMore], card: 1.12, cardsPerTip: 1, flat: 0.45, droop: 0.35, tip: 0.012 }, 9100 + v);
}
/** Tall and slender with a pale trunk: stands close, carries its crown high. */
export function forestTree(v: number): TreeModel {
  const r = rng(5200 + v * 91), H = [6.4, 7.2, 5.8][v], t = trunkLine(r, H, 0.4, 0.3 + 0.3 * r(), 0.14), at = (y: number): Vec3 => t[Math.min(t.length - 1, Math.round((y + 0.35) / 0.4))];
  const blobs: Blob[] = [], tiers = 5;
  for (let i = 0; i < tiers; i++) {
    const f = i / (tiers - 1), y = H * 0.5 + f * (H * 0.52 + 1.2), p = at(y), w = 1.55 * Math.sin(0.55 + f * 2.05), k = i === tiers - 1 ? 1 : 3;
    for (let q = 0; q < k; q++) { const a = i * 1.1 + (q / k) * 6.283 + r() * 0.6, s = (0.98 + 0.3 * r()) * (1 - 0.22 * f); blobs.push({ c: V(p[0] + Math.cos(a) * w * (k > 1 ? 0.92 : 0), y + (r() - 0.5) * 0.5, p[2] + Math.sin(a) * w * (k > 1 ? 0.92 : 0)), r: V(s * 1.12, s * 0.78, s * 1.12) }); }
  }
  return broad({ height: 9, trunk: t, trunkR: 0.2, blobs, points: 520, step: 0.3, reach: 3.2, kill: 0.47, lift: 0.22, wobble: 0.26, bark: MAT.barkPale, sprigs: [SPRIG.light[0], SPRIG.lightClump, SPRIG.light[1], SPRIG.lightClump, SPRIG.lightClump], more: [SPRIG.lightMore], card: 0.98, cardsPerTip: 1, flat: 0.75, droop: 0.4, tip: 0.01 }, 9300 + v);
}
/** Leaning over the water, foliage in wind-combed layers. */
export function shoreTree(v: number): TreeModel {
  const r = rng(6200 + v * 53), H = [3.4, 2.9, 4.1][v], lean = [1.9, 2.6, 1.2][v], a0 = r() * 6.283, t: Vec3[] = [];
  for (let y = -0.35; y <= H; y += 0.3) { const q = Math.max(0, y) / H; t.push(V(Math.cos(a0) * lean * q ** 1.25 + 0.28 * Math.sin(q * 6.5), y, Math.sin(a0) * lean * q ** 1.25 + 0.24 * Math.sin(q * 5 + 2))); }
  const top = t[t.length - 1], blobs: Blob[] = [], n = 7 + v;
  for (let i = 0; i < n; i++) {
    const a = i * 2.39996 + r() * 0.5, q = Math.sqrt((i + 0.3) / n) * 2.75, y = H + 1.5 - q * 0.42 + (r() - 0.5) * 0.55 + (i % 3 === 2 ? -0.75 : 0), s = 1.0 + 0.4 * r();
    blobs.push({ c: V(top[0] + Math.cos(a) * q, y, top[2] + Math.sin(a) * q), r: V(s * 1.25, 0.42, s * 1.25) });
  }
  return broad({ height: 6, trunk: t, trunkR: 0.27, blobs, points: 470, step: 0.28, reach: 3.6, kill: 0.42, lift: 0.06, wobble: 0.42, bark: MAT.barkPine, sprigs: SPRIG.pine, more: [SPRIG.pineMore], card: 0.9, cardsPerTip: 1, flat: 1.1, droop: -0.1, tip: 0.012 }, 9500 + v);
}
/** Spruce of the high slopes: whorls of drooping boughs that turn up at the ends. */
export function highTree(v: number): TreeModel {
  const r = rng(7200 + v * 37), H = [10.5, 8.6, 12][v], R0 = 0.24, near = new MeshBuilder(), mid = new MeshBuilder(), a = r() * 6.283, pts: Vec3[] = [], rr: number[] = [];
  for (let i = 0; i <= 14; i++) { const t = i / 14, y = -0.35 + t * (H + 0.35); pts.push(V(Math.cos(a) * 0.18 * Math.sin(t * 4), y, Math.sin(a) * 0.18 * Math.sin(t * 4))); rr.push(R0 * (1 - t) ** 0.85 + 0.012); }
  const sway = (p: Vec3): number => clamp(Math.hypot(p[0], p[2]) / 2.6, 0, 1) * 0.55, axis = (y: number): Vec3 => { const f = clamp((y + 0.35) / (H + 0.35), 0, 1) * 14, i = Math.min(13, Math.floor(f)); return mix3(pts[i], pts[i + 1], f - i); };
  tube(near, pts, rr, 10, MAT.barkSpruce, sway, r(), 0.4); tube(mid, pts.filter((_, i) => i % 2 === 0), rr.filter((_, i) => i % 2 === 0), 5, MAT.barkSpruce, sway, 0.3, 0.4);
  rootPlate(near, r, R0, MAT.barkSpruce); rootPlate(mid, r, R0, MAT.barkSpruce);
  let y = H * (0.1 + 0.05 * v), az = r() * 6.283, n = 0;
  while (y < H - 0.12) {
    const f = y / H, L = (2.55 - 0.15 * v) * (1 - f) ** 0.82 * (0.85 + 0.3 * r()) + 0.18, k = f > 0.9 ? 4 : f > 0.6 ? 5 : 6;
    for (let i = 0; i < k; i++) {
      const b = az + ((i + 0.5 * r()) / k) * 6.283, o = V(Math.cos(b), 0, Math.sin(b)), l = L * (0.78 + 0.4 * r()), pitch = 0.75 * f ** 2 * 1.1 - 0.3 * (1 - f) + (r() - 0.5) * 0.16, foot = axis(y + (r() - 0.5) * 0.2), sag = 0.16 + 0.12 * (1 - f);
      const bough = (t: number): Vec3 => V(foot[0] + o[0] * l * t, foot[1] + l * (pitch * t - sag * Math.sin(t * 3.0) + 0.1 * t * t), foot[2] + o[2] * l * t);
      const own = clamp(1 - f + (r() - 0.5) * 0.3, 0, 1), ph = r(), tone = r(), s = V(-o[2], 0, o[0]);
      if (l > 0.8) tube(near, [0, 0.35, 0.7, 0.95].map(bough), [0.034, 0.026, 0.016, 0.006].map((q) => q * (0.5 + l * 0.35)), 3, MAT.barkSpruce, sway, ph);
      // Each bough is a roof of two hanging sheets, so it reads from above, from the side and from below.
      const roof = (m: MeshBuilder, rows: number, wide: number, tilt: number, sheets: number): void => {
        for (let q = 0; q < sheets; q++) {
          const sg = q ? -1 : 1, base = m.count, w = l * wide * 0.5 + 0.16;
          for (let j = 0; j <= rows; j++) for (let e = 0; e <= 1; e++) {
            const t = j / rows, c = bough(0.02 + t * 1.04), wd = w * (sheets === 1 ? 1 : 1), p = add(c, add(mul(s, sg * (e * 2 - 1) * wd * (sheets === 1 ? 1 : 0.94)), V(0, (sheets === 1 ? 0 : (e ? -1 : 1) * tilt * wd * 0.62) + 0.02, 0)));
            const inner = clamp(Math.hypot(p[0], p[2]) / (L + 0.2), 0, 1);
            m.A = [(0.3 + 0.7 * inner ** 1.2) * (0.72 + 0.28 * f), sway(p), ph, 1]; m.B = [(SPRIG0 + SPRIG.spruce[n % 2]) / 255, own, 0.2 + 0.5 * t, tone];
            m.vert(p, norm(add(mul(o, 0.55 + 0.35 * t), V(s[0] * sg * (e ? 0.5 : -0.2), 0.8, s[2] * sg * (e ? 0.5 : -0.2)))), e, t);
          }
          for (let j = 0; j < rows; j++) { const c = base + j * 2; m.quad(c, c + 1, c + 3, c + 2); }
        }
      };
      roof(near, 4, 1.02, 0.75, 2);
      if (n++ % 2 === 0) roof(mid, 2, 1.55, 0, 1);
    }
    az += 0.55 + r() * 0.5; y += (0.36 + 0.16 * (1 - f)) * (0.8 + 0.4 * r());
  }
  for (const [m, q] of [[near, 3], [mid, 2]] as const) for (let i = 0; i < q; i++) { const b = (i / q) * 3.1416; card(m, V(pts[14][0], H - 0.75, pts[14][2]), V(0, 1, 0), V(Math.cos(b), 0, Math.sin(b)), 0.62, 1.0, 1, 0, 0, SPRIG.spruce[0], 0.3, 0.3, 0.5, (p) => norm(V(p[0], 0.7, p[2])), () => 1, 0.8, 0.6); }
  return finish(near, mid, R0, MAT.barkSpruce);
}
