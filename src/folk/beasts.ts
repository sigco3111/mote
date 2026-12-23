/** Sheep, whales and the village fire place, grown from formulas like the villagers (same vertex format, their own few bones). */
import { type Baked, Builder, type SkinFn } from '../actor/build';
import { cone, ellipsoid, loft, noise, type Sdf, smax, smin, step01 } from '../actor/sdf';
import { MT } from './tailor';

/** Sheep: 0 body, 1 neck, 2 head, 3-6 upper legs (front left, front right, hind left, hind right), 7-10 lower legs, 11 tail. Joints as x, y, z. */
export const SHEEP_J = [0, 0.62, 0, 0, 0.72, 0.36, 0, 0.86, 0.5, 0.11, 0.5, 0.27, -0.11, 0.5, 0.27, 0.11, 0.52, -0.3, -0.11, 0.52, -0.3, 0.11, 0.26, 0.28, -0.11, 0.26, 0.28, 0.11, 0.27, -0.33, -0.11, 0.27, -0.33, 0, 0.7, -0.47];
/** Whale: a spine of seven bones, 1.6 m apart, nose at +z; 7 and 8 = flippers. Unit length: metres. */
export const WHALE_BONES = 9, whaleJ = (b: number): [number, number, number] => (b < 7 ? [0, 0, 3.4 - b * 1.75] : [b === 7 ? 1.15 : -1.15, -0.55, 2.2]);

const curl = (x: number, y: number, z: number): number => { const n = noise(x * 13, y * 13, z * 13), m = noise(x * 27 + 5, y * 27, z * 27); return 0.052 * Math.min(1, Math.abs(n) * 2.2) + 0.014 * Math.min(1, Math.abs(m) * 2); };
export function sheep(detail: number): Baked {
  const b = new Builder(detail), trunk = loft([[-0.52, 0.12, 0.13], [-0.44, 0.215, 0.215], [-0.25, 0.255, 0.265], [0, 0.262, 0.272], [0.22, 0.24, 0.258], [0.37, 0.19, 0.22], [0.46, 0.1, 0.13]], 0.04);
  const fluff = ellipsoid(0, 0.87, 0.42, 0.105, 0.1, 0.105), wool: Sdf = (x, y, z) => { const d = smin(smin(trunk(x, z, y - 0.66), cone([0, 0.72, 0.3], [0, 0.84, 0.44], 0.16, 0.115)(x, y, z), 0.06), fluff(x, y, z), 0.05); return d > 0.11 ? d - 0.05 : d - curl(x, y, z) + 0.012; };
  const face: Sdf = (x, y, z) => { const ax = Math.abs(x); let d = smin(ellipsoid(0, 0.855, 0.5, 0.068, 0.076, 0.085)(x, y, z), cone([0, 0.835, 0.54], [0, 0.775, 0.665], 0.056, 0.037)(x, y, z), 0.03); d = smin(d, cone([0.05, 0.89, 0.46], [0.165, 0.865, 0.435], 0.024, 0.012)(ax, y, z), 0.012); return smax(d, -ellipsoid(0.052, 0.868, 0.545, 0.012, 0.012, 0.014)(ax, y, z), 0.008); };
  const leg = (x: number, y: number, z: number): number => { const ax = Math.abs(x), f = z > 0; const h = f ? 0.28 : -0.33, k = f ? 0.27 : -0.3; return smin(smin(cone([0.11, 0.55, k], [0.11, 0.27, h], 0.066, 0.026)(ax, y, z), cone([0.11, 0.27, h], [0.11, 0.05, h - 0.005], 0.025, 0.0165)(ax, y, z), 0.01), ellipsoid(0.11, 0.026, h + 0.01, 0.024, 0.028, 0.032)(ax, y, z), 0.01); };
  const bodySkin: SkinFn = (_x, y, z) => { const n = step01(0.22, 0.42, z) * step01(0.6, 0.78, y), h = step01(0.8, 0.9, y) * step01(0.36, 0.48, z); return [[0, 1 - n], [1, n * (1 - h)], [2, n * h]]; };
  b.grow(wool, [-0.36, 0.3, -0.62], [0.36, 1.05, 0.6], 0.017, MT.wool, bodySkin, { lip: 1.7 });
  b.grow(face, [-0.2, 0.7, 0.38], [0.2, 0.97, 0.74], 0.011, MT.hide, () => [[2, 1]], { lip: 1.5 });
  b.grow((x, y, z) => ellipsoid(0.056, 0.869, 0.545, 0.0135, 0.0135, 0.0135)(Math.abs(x), y, z), [-0.08, 0.85, 0.52], [0.08, 0.89, 0.57], 0.007, MT.eye, () => [[2, 1]]);
  b.grow(leg, [-0.2, -0.01, -0.44], [0.2, 0.62, 0.38], 0.0125, MT.hide, (x, y, z) => { const i = (z > 0 ? 0 : 2) + (x > 0 ? 0 : 1), k = step01(0.31, 0.23, y), h = step01(0.42, 0.56, y); return [[0, h], [3 + i, (1 - h) * (1 - k)], [7 + i, (1 - h) * k]]; }, { lip: 1.5 });
  b.grow((x, y, z) => cone([0, 0.72, -0.48], [0, 0.56, -0.58], 0.055, 0.035)(x, y, z) - 0.5 * curl(x, y, z), [-0.1, 0.48, -0.68], [0.1, 0.82, -0.4], 0.018, MT.wool, () => [[11, 1]]);
  return b.bake();
}
/** A humpback of about 11 m, long flippers, grooved throat. */
export function whale(detail: number): Baked {
  const b = new Builder(detail);
  const hull = loft([[-6.9, 0.16, 0.2, 0, 0.05], [-6, 0.27, 0.36, 0, 0.06], [-4.6, 0.55, 0.62, 0, 0.04], [-2.6, 1.02, 1.05], [-0.5, 1.36, 1.32, 0, -0.04], [1.4, 1.44, 1.4, 0, -0.08], [3, 1.24, 1.16, 0, -0.1], [4.2, 0.82, 0.72, 0, -0.04], [4.75, 0.42, 0.34, 0, 0]], 0.3);
  const body: Sdf = (x, y, z) => { let d = hull(x, z, y); const ax = Math.abs(x); if (d < 0.3) { d += 0.034 * step01(-0.25, -0.75, y) * step01(-1.4, 0.4, z) * (0.5 + 0.5 * Math.sin(Math.atan2(x, -y) * 26)) * step01(4.6, 4, z); d += 0.05 * Math.exp(-(((y + 0.12 + 0.35 * step01(1.5, 4.4, z) - 0.3 * step01(3.4, 4.7, z)) / 0.05) ** 2)) * step01(1.6, 2.2, z) * step01(0.2, 0.5, ax); } d = smin(d, cone([0, 1.15, -2.4], [0, 1.42, -3.05], 0.22, 0.05)(x, y, z), 0.45); return smax(d, -ellipsoid(1.02, 0.02, 2.55, 0.1, 0.075, 0.12)(ax, y, z), 0.04); };
  const fluke: Sdf = (x, y, z) => { const ax = Math.abs(x), sweep = z + 7.15 + 0.42 * ax - 0.17 * Math.max(0, 0.5 - ax), chord = 0.62 * (1 - (ax / 2.15) ** 2) ** 0.7 + 0.02, w = ax > 2.1 ? 1 : Math.abs(sweep) - (chord || 0); return smax(Math.max(w, ax - 2.12), Math.abs(y - 0.05 - 0.05 * ax * ax * 0.4) - 0.075 * (1 - 0.4 * ax / 2), 0.09); };
  const flip: Sdf = (x, y, z) => { const ax = Math.abs(x), t = (ax - 1) / 2.9, c = 0.36 * (1 - 0.75 * t) + 0.03 * Math.sin(ax * 9), zz = z - 2.35 + 0.95 * t * t + 0.25 * t, yy = y + 0.6 + 0.85 * t; return smax(smax(Math.abs(zz) - c, Math.abs(yy) - 0.105 * (1 - 0.55 * t), 0.11), Math.max(0.8 - ax, ax - 3.95), 0.12); };
  const spine: SkinFn = (_x, _y, z) => { const u = Math.max(0, Math.min(5.999, (3.4 - z) / 1.75)), i = Math.floor(u), f = step01(0, 1, u - i); return [[i, 1 - f], [i + 1, f]]; };
  b.grow(body, [-1.8, -1.8, -7.2], [1.8, 1.7, 5.1], 0.115, MT.whale, spine, { lip: 1.7 });
  b.grow(fluke, [-2.4, -0.4, -8.4], [2.4, 0.6, -6.2], 0.062, MT.whale, () => [[6, 1]], { lip: 2.2 });
  b.grow(flip, [-4.1, -1.8, 0.4], [4.1, -0.2, 3.0], 0.075, MT.whale, (x) => { const k = step01(0.9, 1.35, Math.abs(x)); return [[1, 1 - k], [x > 0 ? 7 : 8, k]]; }, { lip: 2 });
  return b.bake();
}
/** A ring of stones, a few logs leaning on each other, embers underneath. One bone. */
export function hearth(): Baked {
  const b = new Builder(1), sk: SkinFn = () => [[0, 1]];
  const stones = Array.from({ length: 10 }, (_, i) => { const a = (i / 10) * 6.283 + 0.2 * Math.sin(i * 7), r = 0.56 + 0.04 * Math.sin(i * 5); return ellipsoid(Math.sin(a) * r, 0.05, Math.cos(a) * r, 0.13 + 0.03 * Math.sin(i * 3), 0.095 + 0.03 * Math.cos(i * 4), 0.12 + 0.03 * Math.sin(i * 11)); });
  b.grow((x, y, z) => { let d = 9; for (const s of stones) d = Math.min(d, s(x, y, z)); return d - 0.018 * noise(x * 11, y * 11, z * 11); }, [-0.8, -0.1, -0.8], [0.8, 0.25, 0.8], 0.026, MT.stone, sk, { lip: 1.6 });
  for (let i = 0; i < 6; i++) { const a = (i / 6) * 6.283 + 0.3 * Math.sin(i * 9), c = Math.cos(a), s = Math.sin(a), h = 0.52 + 0.12 * Math.sin(i * 5); b.tube([[s * 0.42, 0.02, c * 0.42], [s * 0.2, h * 0.55, c * 0.2 + 0.02], [-s * 0.05, h, -c * 0.05]], (t) => 0.048 - 0.01 * t, 9, MT.wood, () => [[0, 1]], { round: 0.15 }); }
  b.grow((x, y, z) => ellipsoid(0, 0.0, 0, 0.36, 0.085, 0.36)(x, y, z) - 0.03 * noise(x * 16, y * 16, z * 16), [-0.45, -0.05, -0.45], [0.45, 0.16, 0.45], 0.032, MT.glow, sk, { lip: 1.6 });
  return b.bake();
}
