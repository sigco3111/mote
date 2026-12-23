/**
 * The villagers' bodies and clothes, grown from formulas (runs in a worker, see tailor.worker.ts). Three builds - man, woman, child - and
 * for each one mesh that holds every hat, beard, apron and tool it may ever carry: a part number per vertex lets the shader leave out what
 * this one does not wear. All shapes are written in the measures of a grown man and mapped onto the other builds.
 */
import { type Baked, Builder, curve, type Skin, type SkinFn } from '../actor/build';
import { bell, cone, ellipsoid, fold, loft, mix, noise, type Ring, type Sdf, smax, smin, step01 } from '../actor/sdf';
import { add, mul, norm, type Vec3 } from '../math';
import { B, BUILDS, CHILD, COLS, MAN, TILT, WOMAN } from './rig';

/** Material numbers shared with the shader. zoneA: shirt under a vest, zoneB / zoneC: skirt / shirt under an apron: near by it is left out when the vest or apron is worn, far away it is painted in its colour. */
export const MT = { skin: 0, eye: 1, hair: 2, clothA: 3, clothB: 4, clothC: 5, linen: 6, leather: 7, straw: 8, wood: 9, iron: 10, wicker: 11, zoneA: 12, zoneB: 13, dark: 14, glow: 15, water: 16, food: 17, wool: 18, hide: 19, whale: 20, stone: 21, zoneC: 22 } as const;
/** Optional parts; a person's mask has bit (1 << part) set for everything worn or held. 0 is always there. */
export const PT = { base: 0, hat: 1, scarf: 2, short: 3, bun: 4, braid: 5, wild: 6, beard: 7, vest: 8, apron: 9, shawl: 10, bucket: 11, axe: 12, broom: 13, hoe: 14, rod: 15, hammer: 16, basket: 17, cane: 18, torch: 19, longBeard: 20, tie: 21 } as const;

const S = Math.sin(TILT), C = Math.cos(TILT), TAU = Math.PI * 2;
const angle = (a: number, b: number): number => Math.atan2(a, b);

/** Heads are the same for all, a little larger on children. Written around the grown-up's head joint (0, 1.465, 0). */
const skull = ellipsoid(0, 1.574, -0.006, 0.083, 0.099, 0.095), jaw = ellipsoid(0, 1.512, 0.022, 0.0575, 0.053, 0.063), cheek = ellipsoid(0.0375, 1.5405, 0.058, 0.0255, 0.0185, 0.0265);
const nose = cone([0, 1.566, 0.09], [0, 1.5385, 0.1105], 0.0065, 0.0128), brow = ellipsoid(0, 1.593, 0.065, 0.058, 0.014, 0.03), socket = ellipsoid(0.0325, 1.5675, 0.1, 0.0195, 0.0135, 0.0155);
const ear = ellipsoid(0.0845, 1.5475, -0.006, 0.0105, 0.025, 0.017), lips = ellipsoid(0, 1.507, 0.0845, 0.0205, 0.0085, 0.0098), chin = ellipsoid(0, 1.4745, 0.069, 0.0225, 0.0185, 0.021);
const neck = cone([0, 1.33, -0.014], [0, 1.5, -0.004], 0.058, 0.05);
const button = cone([0, 1.561, 0.088], [0, 1.5445, 0.1005], 0.005, 0.0098), chub = ellipsoid(0.036, 1.523, 0.058, 0.034, 0.031, 0.034); // a child's nose and cheeks
const face = (nose: Sdf, cheek: Sdf): Sdf => (x, y, z) => {
  const ax = Math.abs(x);
  let d = smin(smin(skull(x, y, z), jaw(x, y, z), 0.045), cheek(ax, y, z), 0.022);
  d = smin(smin(d, brow(x, y, z), 0.016), chin(x, y, z), 0.024);
  d = smax(d, -socket(ax, y, z), 0.011);
  d = smin(smin(d, nose(x, y, z), 0.013), lips(x, y, z), 0.008);
  return smin(smin(d, ear(ax, y, z), 0.008), neck(x, y, z), 0.03);
};
const head = face(nose, cheek), headKid = face(button, chub);
const eye = ellipsoid(0.0318, 1.5675, 0.0775, 0.0142, 0.0138, 0.0108);

const strands = (x: number, y: number, z: number, k: number): number => Math.sin((angle(x, z - 0.02) * 17 + y * 22 + 3 * noise(x * 14, y * 14, z * 14)) * k);
/** The bare head without its features, and the hairline: over the brow, back at the temples, a short sideburn, round the ear, down to the nape. < 0 = hair. */
const pate = (x: number, y: number, z: number): number => smin(smin(skull(x, y, z), jaw(x, y, z), 0.045), neck(x, y, z), 0.03);
const hairline = (x: number, y: number, z: number, ears: number): number => {
  const ax = Math.abs(x), front = z - (0.021 + 1.05 * Math.max(0, y - 1.592) + 0.06 * step01(1.624, 1.652, y - 0.004 * bell(ax, 0.05, 0.022) + 0.003 * bell(ax, 0, 0.016))), low = 1.499 - 0.013 * bell(ax, 0, 0.03) * step01(-0.02, -0.06, z) + 0.04 * step01(-0.022, 0.016, z) - y;
  const l = smax(front, low, 0.012); return ax > 0.04 ? smax(l, ears - Math.hypot(y - 1.5475, (z + 0.008) * 1.5), 0.008) : l;
};
const pelt = (x: number, y: number, z: number, line: number, thick: number): number => smax(pate(x, y, z) + 0.003 - (thick + 0.003) * step01(0.005, -0.024, line), line - 0.007, 0.004);
const crop = (top0: number, lock: number, quiff: number): Sdf => (x, y, z) => { // cut short at the sides, longer on top, combed in locks that start at the whorl
  const near = pate(x, y, z); if (near > 0.055) return near - 0.04; const line = hairline(x, y, z, 0.03) - 0.0045 * step01(0.075, 0.04, z) * noise(x * 60, y * 45, z * 60), top = step01(1.575, 1.645, y), in1 = step01(0, -0.03, line);
  const d = pelt(x, y, z, line, 0.0078 + top0 * top + quiff * Math.exp(-(((x - 0.014) / 0.046) ** 2)) * step01(0.0, 0.055, z) * step01(1.634, 1.658, y)), th = angle(x - 0.014, z + 0.034), out = Math.hypot(x - 0.014, z + 0.034);
  return d - in1 * ((0.0018 + lock * top) * (fold((13 * th) / TAU + 9 * out + 1.3 * noise(x * 15, y * 15, z * 15)) - 0.5) + 0.0022 * noise(x * 48, y * 26, z * 48));
};
const hairShort = crop(0.0132, 0.006, 0.0085), hairUnder = crop(0.004, 0.002, 0); // hairUnder: a woman's, under scarf or hat
const LOCKS: Array<[Vec3, Vec3, Vec3]> = [];
for (let i = 0; i < 26; i++) { // tousled: tufts all over the crown, some falling over the forehead
  const u = (i * 0.618034) % 1, a = u * TAU, h = 0.25 + 0.75 * (((i * 7) % 26) / 26), k = Math.sqrt(1 - h * h * 0.86), p: Vec3 = [Math.sin(a) * 0.088 * k, 1.583 + 0.094 * h, -0.012 + Math.cos(a) * 0.095 * k];
  if (Math.cos(a) > 0.2 && h < 0.72) continue;
  const o: Vec3 = norm([Math.sin(a + 0.9) * 0.9, Math.cos(a) > 0.1 ? -0.5 : 0.25, Math.cos(a + 0.9) * 0.9 + 0.2]); LOCKS.push([p, add(p, mul(add(o, [0, 0.45, 0]), 0.022)), add(p, mul(o, 0.047))]);
}
const locks = LOCKS.map(([a, b, c]) => { const p = cone(a, b, 0.021, 0.015), q = cone(b, c, 0.015, 0.0035); return (x: number, y: number, z: number): number => smin(p(x, y, z), q(x, y, z), 0.008); });
const hairWild: Sdf = (x, y, z) => { let d = pate(x, y, z); if (d > 0.09) return d - 0.05; d = pelt(x, y, z, hairline(x, y, z, 0.028) - 0.005 * noise(x * 60, y * 45, z * 60), 0.013); for (const f of locks) d = smin(d, f(x, y, z), 0.011); return d > 0.03 ? d : d - 0.001 * strands(x, y, z, 1.2) - 0.002 * noise(x * 40, y * 40, z * 40); };
const parted = (x: number, y: number, z: number): number => { // combed back flat from a parting, over the tops of the ears
  const near = pate(x, y, z); if (near > 0.045) return near - 0.03; const line = hairline(x, y, z, 0.017) - 0.0035 * noise(x * 60, y * 45, z * 60), d = pelt(x, y, z, line, 0.0125);
  return d - step01(0, -0.025, line) * (0.0017 * Math.sin(angle(y - 1.56, z + 0.02) * 24 + Math.abs(x) * 70 + 2 * noise(x * 12, y * 12, z * 12)) + 0.0014 * noise(x * 50, y * 30, z * 50)) + 0.0045 * Math.exp(-((x / 0.006) ** 2)) * step01(1.63, 1.662, y);
};
const bunAt = ellipsoid(0, 1.61, -0.132, 0.043, 0.04, 0.034);
const hairBun: Sdf = (x, y, z) => { const b = bunAt(x, y, z) - 0.0035 * Math.sin(angle(x, y - 1.61) * 2 + Math.hypot(x, y - 1.61) * 210); return smin(parted(x, y, z), b, 0.012); };
const beard: Sdf = (x, y, z) => { const ax = Math.abs(x), o = smin(jaw(x, y, z), cheek(ax, y, z), 0.03) - 0.0095, l = 1.512 + 0.5 * Math.max(0, ax - 0.03), mouth = Math.hypot(x / 0.022, (y - 1.505) / 0.0075, 1) - 1.42; let d = smax(smax(o, y - l - 0.012 * step01(0.045, 0.075, ax), 0.012), 0.012 - z - 0.3 * ax, 0.012); d = smin(d, cone([0, 1.49, 0.07], [0, 1.452, 0.074], 0.032, 0.014)(x, y, z), 0.022); return smax(d, -mouth * 0.01, 0.005) - 0.0022 * Math.sin(x * 330 + 40 * Math.sin(y * 40)); };
const longBeard: Sdf = (x, y, z) => smin(beard(x, y, z), cone([0, 1.485, 0.07], [0, 1.35, 0.088], 0.042, 0.011)(x, y, z) - 0.003 * Math.sin(x * 260 + 30 * Math.sin(y * 45)), 0.03);
const kerchief: Sdf = (x, y, z) => { // tied over the hair from the forehead past the ears to the nape: knot, two ends, a corner down the back
  const o = pate(x, y, z); if (Math.min(o, 0.2) > 0.09) return o - 0.04; const edge = smax((z + 0.066 - 1.02 * (y - 1.5)) / 1.43, 1.494 - y, 0.01), th = angle(x, y - 1.515), top = step01(1.575, 1.645, y);
  const pleat = step01(0.05, -0.07, z) * (fold((15 * th) / TAU + 0.6 * noise(x * 20, y * 20, z * 20)) - 0.45), t = 0.0142 + 0.0055 * top + 0.0045 * pleat + 0.0016 * noise(x * 22, y * 22, z * 22);
  let d = smax(Math.max(o - t, -0.03 - o), edge, 0.005); d = smin(d, smax(Math.max(o - t - 0.0028, -0.03 - o), Math.abs(edge + 0.007) - 0.007, 0.004), 0.003);
  const w = 0.058 * step01(1.375, 1.53, y); d = smin(d, smax(Math.abs(z + 0.104 - 0.034 * step01(1.5, 1.4, y)) - 0.0075 + 0.003 * Math.sin(x * 90), Math.max(Math.abs(x) - w, 1.39 - y, y - 1.545), 0.006), 0.01);
  d = smin(d, ellipsoid(0, 1.508, -0.117, 0.018, 0.014, 0.013)(x, y, z), 0.006); const ax = Math.abs(x); return smin(d, cone([0.008, 1.506, -0.12], [0.034, 1.474, -0.126], 0.009, 0.011)(ax, y, z), 0.006);
};
const crown = ellipsoid(0, 1.66, -0.01, 0.101, 0.07, 0.111);

/** Shapes of the three builds, as [height, half width, half depth, offset x, offset z]. */
const TORSO: Ring[][] = [
  [[1.47, 0.06, 0.06, 0, -0.008], [1.42, 0.079, 0.074, 0, -0.008], [1.385, 0.12, 0.094, 0, -0.008], [1.345, 0.16, 0.114, 0, -0.006], [1.28, 0.179, 0.128, 0, -0.002], [1.19, 0.18, 0.133, 0, 0.002], [1.09, 0.17, 0.13, 0, 0.004], [0.985, 0.16, 0.123, 0, 0.002], [0.93, 0.176, 0.135], [0.86, 0.202, 0.158, 0, -0.004], [0.74, 0.214, 0.172, 0, -0.006], [0.5, 0.206, 0.168, 0, -0.006]],
  [[1.47, 0.055, 0.056, 0, -0.008], [1.42, 0.071, 0.068, 0, -0.008], [1.385, 0.108, 0.088, 0, -0.008], [1.345, 0.143, 0.106, 0, -0.004], [1.28, 0.158, 0.122, 0, 0.006], [1.21, 0.156, 0.138, 0, 0.016], [1.12, 0.134, 0.113, 0, 0.005], [1.04, 0.122, 0.101], [0.985, 0.142, 0.118, 0, -0.004], [0.93, 0.17, 0.138, 0, -0.008], [0.88, 0.186, 0.152, 0, -0.01]],
  [[1.47, 0.07, 0.068, 0, -0.006], [1.42, 0.09, 0.084, 0, -0.006], [1.385, 0.128, 0.106, 0, -0.006], [1.345, 0.156, 0.12], [1.28, 0.172, 0.136], [1.19, 0.178, 0.148, 0, 0.004], [1.09, 0.186, 0.158, 0, 0.006], [0.985, 0.198, 0.17, 0, 0.004], [0.88, 0.222, 0.194], [0.74, 0.25, 0.226], [0.6, 0.272, 0.252], [0.5, 0.288, 0.27]],
];
const SKIRT: Ring[] = [[1.07, 0.122, 0.102], [1.02, 0.13, 0.112], [0.96, 0.176, 0.146, 0, -0.006], [0.88, 0.208, 0.178, 0, -0.01], [0.74, 0.238, 0.21, 0, -0.012], [0.5, 0.276, 0.254, 0, -0.012], [0.28, 0.31, 0.288, 0, -0.012], [0.085, 0.336, 0.318, 0, -0.012]];
const SLEEVE: Ring[][] = [
  [[-0.09, 0.056, 0.076], [0, 0.066, 0.084], [0.09, 0.071, 0.08], [0.18, 0.073, 0.077], [0.255, 0.071, 0.074], [0.305, 0.064, 0.067]],
  [[-0.09, 0.052, 0.068], [0, 0.063, 0.078], [0.1, 0.08, 0.088], [0.19, 0.084, 0.09], [0.245, 0.071, 0.075], [0.28, 0.054, 0.057]],
  [[-0.09, 0.062, 0.078], [0, 0.074, 0.088], [0.1, 0.08, 0.088], [0.2, 0.081, 0.085], [0.26, 0.08, 0.083], [0.33, 0.076, 0.079]],
];

export function sew(kind: number, detail: number): Baked {
  const g = BUILDS[kind], r = g.r, Y = g.y, SH = g.shoulder, ka = g.arm, hs = g.head, HY = Y(1.465), b = new Builder(detail), fine = detail < 2, far = detail > 3.5, man = kind === MAN, woman = kind === WOMAN, kid = kind === CHILD;
  const rings = (l: Ring[]): Ring[] => l.map(([t, a, c, u = 0, v = 0]) => [Y(t), a * r, c * r, u * r, v * r]);
  const armT = (ax: number, y: number): number => ((ax - SH[0]) * S - (y - SH[1]) * C) / ka, armU = (ax: number, y: number): number => (ax - SH[0]) * C + (y - SH[1]) * S;
  const onHead = (f: Sdf): Sdf => (x, y, z) => f(x / hs, (y - HY) / hs + 1.465, z / hs) * hs;
  const back = (y: number): number => { let lo = 0, hi = 1.8; for (let i = 0; i < 22; i++) { const m = (lo + hi) / 2; if (Y(m) < y) lo = m; else hi = m; } return (lo + hi) / 2; }; // real height -> grown-up's height
  const YA = new Float64Array(257); for (let i = 0; i <= 256; i++) YA[i] = back((i / 256) * 1.8);
  const ya = (y: number): number => { const q = Math.max(0, Math.min(255.99, (y / 1.8) * 256)), i = q | 0; return YA[i] + (YA[i + 1] - YA[i]) * (q - i); };

  // ---- body and cloth
  const torso = loft(rings(TORSO[kind]), 0.006, 0.1), sleeveL = loft(SLEEVE[kind].map(([t, a, c]) => [t * ka, a * r, c * r] as Ring), 0.008), skirtL = loft(rings(SKIRT), 0.006);
  const sleeve: Sdf = (x, y, z) => { const ax = Math.abs(x); return sleeveL(armU(ax, y), armT(ax, y) * ka, z - SH[2]); };
  const share = (x: number, y: number, z: number): number => step01(-0.04, 0.04, torso(x, y, z) - sleeve(x, y, z));
  const folds = (x: number, y: number, z: number, onArm: number): number => {
    const s = x < 0 ? -1 : 1, ax = Math.abs(x), n = noise(x * 9 + 3, y * 9, z * 9), Ay = ya(y); let h = 0;
    if (onArm > 0.01) {
      const t = armT(ax, y), th = angle(z, armU(ax, y)), c = Math.cos(th), si = Math.sin(th);
      if (woman) h += 0.0075 * (0.35 + bell(t, 0.24, 0.06) + 0.7 * bell(t, 0.0, 0.06)) * (fold((9 * th) / TAU + 0.4 * n + s) - 0.55); // gathered puff
      else h += 0.0095 * bell(t, 0.25, 0.06) * (fold(t / 0.032 + 0.5 * c + 0.5 * n + s) - 0.6);
      h += 0.0058 * bell(t, 0.11, 0.09) * (fold(t / 0.056 + 0.9 * c * s + 0.6 * si + 0.8 * n) - 0.6); h *= onArm;
    }
    const k = 1 - onArm;
    if (k > 0.01) {
      const th = angle(x, z), waist = kid ? 0 : woman ? bell(Ay, 1.04, 0.05) : bell(Ay, 1.035, 0.05) + 0.9 * bell(Ay, 0.93, 0.045);
      h += k * 0.007 * waist * (fold((12 * th) / TAU + 0.5 + 0.8 * n) - 0.55);
      h += k * 0.0055 * bell(Ay, 1.2, 0.1) * (fold(Ay / 0.08 + 1.5 * ax * 6 + 0.9 * n) - 0.6);
      const low = kid ? step01(1.0, 0.55, Ay) : step01(0.92, 0.76, Ay); h += k * low * (0.0105 * Math.sin((kid ? 9 : 7) * th + 1.3 + 0.9 * n) + 0.004 * Math.sin(16 * th + 2 * n));
      h -= k * 0.012 * step01(1.36, 1.43, Ay) * step01(0.0, 0.05, z); // the collar lies open
    }
    return h * (kid ? 0.72 : 1);
  };
  const hem = kid ? 0.545 : woman ? 0.99 : 0.775;
  const collar = ellipsoid(0, Y(1.45), 0.052 * r, 0.062 * r, 0.085 * r, 0.07 * r), scoop = ellipsoid(0, Y(1.5), -0.004, 0.066 * r, 0.09 * r, 0.066 * r);
  const shirt: Sdf = (x, y, z) => {
    const a = torso(x, y, z), c = sleeve(x, y, z); let d = smin(a, c, 0.06); if (d > 0.055) return d - 0.012;
    d -= folds(x, y, z, step01(-0.04, 0.04, a - c)); const t = armT(Math.abs(x), y);
    if (a < c + 0.02) d = smax(d, Y(hem) + (kid ? 0.006 : 0.004) * Math.sin(7 * angle(x, z) + 1) - y, 0.006);
    if (a > c - 0.02 && t > 0.15) d = smax(d, (t - (woman ? 0.272 : kid ? 0.318 : 0.3)) * ka, 0.006);
    return smax(smax(d, -collar(x, y, z), 0.01), -scoop(x, y, z), 0.01);
  };
  const cuff: Sdf = (x, y, z) => { const ax = Math.abs(x), t = armT(ax, y), o = sleeve(x, y, z); return smax(Math.max(o - (man ? 0.009 : 0.0065), -deep(0.0075, 0.0065, 0.02) - o), (Math.abs(t - (woman ? 0.27 : kid ? 0.312 : 0.29)) - (man ? 0.024 : 0.011)) * ka, 0.01); };
  const chest: Sdf = (x, y, z) => { const ax = Math.abs(x); return smin(smax(torso(x, y, z) + 0.0085, Y(1.2) - y, 0.02), cone([0, Y(1.34), -0.012], [0, Y(1.47), -0.006], 0.057 * r, 0.05 * r)(ax, y, z), 0.03); };
  const skirtOut: Sdf = (x, y, z) => {
    const d = skirtL(x, y, z); if (d > 0.06) return d - 0.02;
    const th = angle(x, z), k = step01(1.0, 0.2, y), n = noise(x * 4.5, y * 3, z * 4.5);
    return d - 0.0065 * bell(y, 0.985, 0.045) * (fold((17 * th) / TAU + 0.6 * n) - 0.5) - k * (0.021 * Math.sin(9 * th + 1.1 + 1.5 * n) + 0.0075 * Math.sin(19 * th + 3 * n)) - 0.0035 * noise(x * 12, y * 9, z * 12);
  };
  const skirt: Sdf = (x, y, z) => smax(skirtOut(x, y, z), 0.098 + 0.007 * Math.sin(5 * angle(x, z)) - y, 0.007);
  const dress: Sdf = woman ? (x, y, z) => Math.min(shirt(x, y, z), skirtOut(x, y, z)) : shirt;

  const LX = g.leg;
  const legL = loft(rings([[0.96, 0.084, 0.092, 0, -0.004], [0.86, 0.092, 0.1, 0, -0.004], [0.74, 0.09, 0.096], [0.6, 0.084, 0.09], [0.48, 0.078, 0.084, 0, 0.006], [0.36, 0.076, 0.082, 0, -0.002], [0.24, 0.074, 0.08, 0, -0.006], [0.165, 0.071, 0.077, 0, -0.006]]), 0.008);
  const hips = ellipsoid(0, Y(0.93), -0.004, 0.138 * r, 0.1 * r, 0.102 * r);
  const cutLeg = kid ? 0.42 : 0.185, slit = Math.max(0.005, 0.0062 * detail); // half the gap between the legs: wide enough for the cells to see it
  const trousers: Sdf = (x, y, z) => {
    const ax = Math.abs(x), s = x < 0 ? -1 : 1, Ay = ya(y); let d = legL(ax - LX, y, z); if (Ay > 0.72) d = smin(d, hips(x, y, z), 0.05); if (d > 0.04) return d - 0.01; d = smax(d + 0.016 * step01(0.79, 0.9, Ay), y - Y(0.955), 0.01);
    const th = angle(z, ax - LX), si = Math.sin(th), c = Math.cos(th), n = noise(x * 10 + 7, y * 10, z * 10);
    d -= 0.0095 * bell(Ay, 0.27, 0.07) * (fold(Ay / 0.044 + 0.5 * Math.sin(th + 1 + s) + 0.6 * n) - 0.55) + 0.0085 * bell(Ay, 0.49, 0.06) * (0.6 - 0.4 * si) * (fold(Ay / 0.036 + 0.6 * c * s + 0.5 * n) - 0.6) + 0.006 * bell(Ay, 0.68, 0.11) * (fold(Ay / 0.085 + 0.8 * si - 0.7 * c + 0.9 * n) - 0.6);
    if (Ay < 0.84) d = smax(d, (slit + 0.012) * step01(0.835, 0.775, Ay) - 0.012 - ax, 0.003);
    return smax(d, Y(cutLeg) + 0.004 * Math.sin(3 * th) - y, 0.006);
  };
  const shinA = cone([LX, Y(0.48), 0.004], [LX, Y(0.12), -0.006], 0.047 * r, 0.034 * r), calf = ellipsoid(LX, Y(0.36), -0.018 * r, 0.043 * r, 0.1 * r, 0.043 * r), leg: Sdf = (x, y, z) => { const ax = Math.abs(x); return smin(shinA(ax, y, z), calf(ax, y, z), 0.03); };
  const kf = kid ? 0.72 : woman ? 0.93 : 1, shoeA = ellipsoid(0, 0.05 * kf, -0.028 * kf, 0.043 * kf, 0.048 * kf, 0.05 * kf), shoeB = cone([0, 0.09 * kf, 0], [0.002, 0.046 * kf, 0.09 * kf], 0.044 * kf, 0.034 * kf), shoeC = ellipsoid(0.004, 0.042 * kf, 0.115 * kf, 0.045 * kf, 0.034 * kf, 0.062 * kf), shaft = loft([[0.06 * kf, 0.041 * kf, 0.046 * kf, 0, -0.01], [0.13 * kf, 0.045 * kf, 0.05 * kf, 0, -0.01], [0.19 * kf, 0.052 * kf, 0.057 * kf, 0, -0.008]], 0.006);
  const shoe: Sdf = (x, y, z) => { const lx = Math.abs(x) - LX; let d = smin(smin(smin(shoeA(lx, y, z), shoeB(lx, y, z), 0.03), shoeC(lx, y, z), 0.03), shaft(lx, y, z), 0.03); if (d < 0.02) d -= 0.003 * bell(y, 0.115 * kf, 0.03) * (fold(y / 0.02 + z * 9) - 0.6); d = smax(d, 0.004 - y, 0.004); return smin(d, smax(smin(shoeA(lx, 0.03, z), shoeC(lx, 0.035, z), 0.03) - 0.006, Math.abs(y - 0.009) - 0.009, 0.004), 0.003); };

  // ---- arms and hands, in a frame that runs down the arm
  const L = (g.up + g.fore) / ka, hk = kid ? 0.74 : woman ? 0.9 : 1.04, inArm = (f: Sdf): Sdf => (x, y, z) => { const ax = Math.abs(x); return f((armT(ax, y) - L) * ka / hk, armU(ax, y) / hk, (z - SH[2]) / hk) * hk; };
  const FING: Array<[number, number, number, number]> = [[0.03, 0.066, 0.0112, 0.014], [0.0105, 0.07, 0.0116, 0.034], [-0.0095, 0.066, 0.0112, 0.04], [-0.028, 0.052, 0.01, 0.042]];
  const fing = FING.map(([v, l, q, curl]) => { const A: Vec3 = [0.078, 0, v * 0.92], M: Vec3 = [0.078 + l * 0.55, -curl * 0.42, v], E: Vec3 = [0.078 + l * 0.98 - curl * 0.25, -curl * 1.25, v * 0.97], p = cone(A, M, q * 1.06, q), o = cone(M, E, q, q * 0.78); return (x: number, y: number, z: number): number => smin(p(x, y, z), o(x, y, z), 0.004); });
  const palm = ellipsoid(0.044, 0, 0, 0.052, 0.0205, 0.039), thA = cone([0.022, -0.002, 0.028], [0.056, -0.014, 0.054], 0.016, 0.0126), thB = cone([0.056, -0.014, 0.054], [0.085, -0.026, 0.058], 0.0126, 0.0096), wrist = cone([-0.06, 0, 0], [0.02, 0, 0], 0.0285, 0.0235);
  const hand: Sdf = (t, u, v) => { let d = smin(smin(palm(t, u, v), wrist(t, u, v), 0.02), smin(thA(t, u, v), thB(t, u, v), 0.005), 0.012); if (!fine) return smin(d, ellipsoid(0.096, -0.014, 0, 0.05, 0.02, 0.037)(t, u, v), 0.02); for (const f of fing) d = smin(d, f(t, u, v), 0.0065); return d; };
  const foreA = cone([-0.25, 0, 0], [-0.13, 0, 0], 0.04, 0.0425), foreB = cone([-0.13, 0, 0], [0, 0, 0], 0.0425, 0.0268), arm = inArm((t, u, v) => smin(smin(foreA(t, u, v), foreB(t, u, v), 0.02), hand(t, u, v), 0.016));

  // ---- skinning
  const column = (x: number, y: number, z: number, w: number, s: Skin): void => { const low = step01(Y(0.62), Y(0.44), y); const u = (angle(x, z) / TAU) * COLS, c = Math.floor(u), f = step01(0, 1, u - c), id = (i: number): number => B.skirt + ((i + COLS * 2) % COLS); if (low < 0.996) s.push([id(c), w * (1 - f) * (1 - low)], [id(c + 1), w * f * (1 - low)]); if (low > 0.004) s.push([id(c) + COLS, w * (1 - f) * low], [id(c + 1) + COLS, w * f * low]); };
  const WAIST = Y(0.965), DROP = Y(0.965) - Y(0.74);
  const dressed = (arm: number): SkinFn => (x, y, z) => { // arm = how much of the sleeve's movement the cloth joins in
    const o = x >= 0 ? B.armL : B.armR, ax = Math.abs(x), t = armT(ax, y), s: Skin = [], a = ya(y) > 0.97 ? arm * share(x, y, z) : 0;
    if (a > 0.004) { const q = step01(-0.055, 0.085, t), e = step01(0.185, 0.245, t), f = step01(0.262, 0.322, t); s.push([B.chest, a * (1 - q)], [o, a * q * (1 - e)], [o + 1, a * e * (1 - f)], [o + 2, a * f]); }
    const body = 1 - a;
    if (body > 0.004) {
      if (y < WAIST) { const h = step01(0, 0.7, (WAIST - y) / DROP); s.push([B.pelvis, body * (1 - h)]); if (h > 0.004) column(x, y, z, body * h, s); }
      else { const Ay = ya(y), c = step01(1.08, 1.2, Ay), p = 1 - step01(0.975, 1.05, Ay), n = step01(1.38, 1.47, Ay) * 0.65; s.push([B.pelvis, body * p], [B.spine, body * (1 - p) * (1 - c)], [B.chest, body * c * (1 - n)], [B.neck, body * c * n]); }
    }
    return s;
  };
  const clothSkin = dressed(1), vestSkin = dressed(0.3); // a vest has no sleeves: raised arms leave it on the shoulders
  const armSkin: SkinFn = (x, y) => { const o = x >= 0 ? B.armL : B.armR, t = armT(Math.abs(x), y), e = step01(0.185, 0.245, t), f = step01(0.262, 0.322, t), h = step01(L - 0.026, L + 0.006, t); return [[o, 1 - e], [o + 1, e * (1 - f)], [o + 2, f * (1 - h)], [o + 3, h]]; };
  const legSkin: SkinFn = (x, y) => { const Ay = ya(y), m = 0.003 + 0.016 * step01(0.76, 0.84, Ay), l = step01(-m, m, x), hip = step01(0.79, 0.93, Ay), a = step01(0.55, 0.488, Ay), c = step01(0.466, 0.4, Ay), f = step01(0.135, 0.095, Ay), s: Skin = [[B.pelvis, hip]]; for (const [o, w] of [[B.thighL, l], [B.thighR, 1 - l]] as const) if (w > 0.004) s.push([o, w * (1 - hip) * (1 - a)], [o + 1, w * (1 - hip) * a * (1 - c)], [o + 2, w * (1 - hip) * c * (1 - f)], [o + 3, w * f]); return s; };
  const shoeSkin: SkinFn = (x, y) => { const o = x >= 0 ? B.shinL : B.shinR, f = step01(0.185 * kf, 0.11 * kf, y); return [[o, 1 - f], [o + 1, f]]; };
  const headSkin: SkinFn = (_x, y) => { const a = (y - HY) / hs + 1.465, h = step01(1.43, 1.5, a), n = (1 - h) * step01(1.33, 1.42, a); return [[B.head, h], [B.neck, n], [B.chest, 1 - h - n]]; };

  // ---- light that gets lost between the pieces
  const prox: Sdf[] = [torso, onHead(ellipsoid(0, 1.56, 0, 0.088, 0.11, 0.1)), cone([SH[0], SH[1], 0], [SH[0] + S * L * ka, SH[1] - C * L * ka, 0], 0.06 * r, 0.035 * r), cone([-SH[0], SH[1], 0], [-SH[0] - S * L * ka, SH[1] - C * L * ka, 0], 0.06 * r, 0.035 * r), woman ? skirtL : cone([LX, Y(0.85), 0], [LX, 0.05, 0], 0.085 * r, 0.05 * r), woman ? skirtL : cone([-LX, Y(0.85), 0], [-LX, 0.05, 0], 0.085 * r, 0.05 * r)];
  const near: Sdf = (x, y, z) => { let d = 9; for (const f of prox) { const v = f(x, y, z); if (v < d) d = v; } return d; }, c01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
  const shade = (f: Sdf) => (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => { const own = (h: number): number => c01(f(x + nx * h, y + ny * h, z + nz * h) / h), all = (h: number): number => c01((near(x + nx * h, y + ny * h, z + nz * h) + 0.015) / h); return Math.max(0.12, (0.3 + 0.3 * own(0.012) + 0.4 * own(0.04)) * (0.4 + 0.3 * all(0.08) + 0.3 * all(0.2))); };
  const grow = (f: Sdf, box: [number, number, number, number, number, number], cell: number, mat: number, skin: SkinFn, part = 0, lip = 1.45, pick?: (x: number, y: number, z: number) => number): void => {
    const from = b.vertices, k = kid ? 0.82 : 1; b.grow(f, [box[0], box[1], box[2]], [box[3], box[4], box[5]], cell * k, mat, skin, { ao: shade(f), wear: () => part / 255, lip }); if (pick) b.repaint(from, pick);
  };
  const deep = (cell: number, out: number, least: number): number => Math.max(least, 2 * cell * (kid ? 0.82 : 1) * detail - out); // cloth thinner than two cells would tear: its inner side goes deeper into the body
  const W = SH[0] + S * 0.63 * ka + 0.06, hb = (x: number, y0: number, z0: number, y1: number, z1: number): [number, number, number, number, number, number] => [-x * hs, HY + (y0 - 1.465) * hs, z0 * hs, x * hs, HY + (y1 - 1.465) * hs, z1 * hs];

  // ---- everybody
  grow(onHead(kid ? headKid : head), hb(0.11, 1.36, -0.12, 1.69, 0.14), fine ? 0.0068 : 0.0078, MT.skin, headSkin);
  if (!far) grow(onHead((x, y, z) => eye(Math.abs(x), y, z)), hb(0.055, 1.548, 0.06, 1.588, 0.1), 0.0048, MT.eye, headSkin);
  grow(chest, [-0.13 * r, Y(1.2), -0.12, 0.13 * r, Y(1.45), 0.14], 0.0125, MT.skin, clothSkin);
  grow(arm, [-W, SH[1] - C * 0.66 * ka - 0.03, -0.09, W, SH[1] - 0.05, 0.1], fine ? 0.0072 : 0.0088, MT.skin, armSkin);
  // Outlines of vest and apron on the body, metres to the edge (< 0 = covered).
  const vestCut: Sdf = (x, y, z) => { const a = ya(y), ax = Math.abs(x), hole = Math.max(z > 0 ? (man ? 0.045 : 0.034) * r + 0.045 * r * step01(1.22, 1.37, a) : 0, 0.088 * r * step01(1.33, 1.385, a)); return Math.max(ax - SH[0] + 0.008 - 0.042 * r * step01(1.235, 1.17, a), Y(man ? 0.905 : 1.0) - y, hole > 0.002 ? hole - ax : -1); };
  const apronCut: Sdf = (x, y, z) => {
    const a = ya(y), ax = Math.abs(x), th = Math.abs(angle(x, z));
    if (man) { // leather: wide below, a bib, straps over the shoulders that cross on the back
      const low = Math.max((th - 1.08 + 0.3 * step01(0.66, 0.565, a)) * 0.17, y - Y(1.03), Y(0.56) - y, -z), bib = Math.max(ax - (0.108 - 0.022 * step01(1.03, 1.24, a)) * r, y - Y(1.24), Y(1.0) - y, -z), c = (z < 0 ? mix(0.02, 0.086, step01(1.0, 1.38, a)) : 0.082) * r, strap = Math.max(Math.abs(ax - c) - Math.max(0.0135, 0.0088 * detail), z < 0 ? Y(1.0) - y : Y(1.21) - y, y - Y(1.47));
      return Math.min(low, bib, strap);
    }
    return Math.max(a > 1.03 ? ax - (0.088 - 0.02 * step01(1.05, 1.26, a)) * r : (th - 0.74 - 0.05 * Math.sin(a * 11)) * 0.2, y - Y(1.27), Y(woman ? 0.36 : 0.7) - y, -z);
  };
  const inset = far ? 0 : -0.0125 * detail;
  const down = (y: number, h: number): boolean => y < Y(h) + 0.012;
  grow(shirt, [-W, Y(hem) - 0.02, -0.29 * r, W, Y(1.5), 0.31 * r], 0.0098, MT.clothA, clothSkin, 0, 1.5, (x, y, z) => { if (armT(Math.abs(x), y) < 0.2 && down(y, hem) && torso(x, y, z) < -0.02) return MT.dark; if (!kid && share(x, y, z) < 0.5 && vestCut(x, y, z) < inset) return MT.zoneA; if (!kid && apronCut(x, y, z) < inset) return MT.zoneC; return MT.clothA; });
  if (!far) grow(cuff, [-W, SH[1] - C * 0.36 * ka, -0.12, W, SH[1] - 0.05, 0.12], 0.0075, MT.clothA, clothSkin, 0, 1.7);
  if (woman) grow(skirt, [-0.4 * r, 0.07, -0.4 * r, 0.4 * r, 1.08, 0.4 * r], 0.0125, MT.clothB, clothSkin, 0, 1.45, (x, y, z) => (y < 0.115 && skirtL(x, y, z) < -0.02 ? MT.dark : apronCut(x, y, z) < inset ? MT.zoneB : MT.clothB));
  else grow(trousers, [-0.2 * r, Y(cutLeg) - 0.02, -0.14, 0.2 * r, Y(1.04), 0.14], 0.0095, MT.clothB, legSkin, 0, 1.45, (x, y, z) => (y < Y(cutLeg) + 0.008 && legL(Math.abs(x) - LX, y + 0.01, z) < -0.014 ? MT.dark : MT.clothB));
  grow((x, y, z) => smax(leg(x, y, z), y - Y(kid ? 0.5 : 0.36), 0.01), [-0.16, 0.03, -0.09, 0.16, Y(kid ? 0.52 : 0.38), 0.09], 0.01, kid || man ? MT.skin : MT.linen, legSkin);
  grow(shoe, [-0.19, -0.004, -0.1, 0.19, 0.22, 0.2], fine ? 0.0082 : 0.0088, MT.leather, shoeSkin, 0, 1.6);
  if (!kid) { // belt or sash
    const y0 = woman ? 1.035 : 0.985; grow((x, y, z) => { const o = dress(x, y, z); return smax(Math.max(o - 0.0085, -deep(0.0078, 0.0085, 0.006) - o), Math.abs(y - y0 - 0.05 * z) - Math.max(woman ? 0.021 : 0.018, 0.0078 * detail), 0.004); }, [-0.2, y0 - 0.05, -0.18, 0.2, y0 + 0.05, 0.18], 0.0078, woman ? MT.clothC : MT.leather, clothSkin, 0, 1.6);
  }

  // ---- hair, hats
  const hair = (f: Sdf, part: number, box = hb(0.125, 1.45, -0.18, 1.73, 0.13)): void => grow(onHead(f), box, 0.0076, MT.hair, headSkin, part, 3.6); // the field is steep where hair rises from the forehead
  if (kid) hair(hairWild, PT.wild); else hair(man ? hairShort : hairUnder, PT.short);
  if (!man) { hair(hairBun, PT.bun); hair(parted, PT.braid); braid(kid ? [1, -1] : [1]); }
  function braid(sides: number[]): void {
    for (const s of sides) {
      const p = curve(kid ? [[s * 0.072, 1.545, -0.06], [s * 0.115, 1.53, -0.062], [s * 0.128, 1.47, -0.05], [s * 0.124, 1.41, -0.04]] : [[0.035, 1.56, -0.098], [0.02, 1.5, -0.115], [0.03, 1.42, -0.122], [0.05, 1.32, -0.142], [0.055, 1.22, -0.142], [0.052, 1.14, -0.13]], 9).map((q): Vec3 => [q[0] * hs, HY + (q[1] - 1.465) * hs, q[2] * hs]), n = p.length;
      const from = b.vertices, k = kid ? 0.7 : 1;
      b.tube(p, (t) => k * mix(0.021, 0.011, t) * (0.8 + 0.3 * Math.abs(Math.sin(t * (kid ? 9 : 16)))), 9, MT.hair, (t, q) => (kid ? [[B.head, 1]] : [[B.head, 1 - step01(0.1, 0.5, t)], [B.chest, step01(0.1, 0.5, t) * (q[1] > 0 ? 1 : 1)]]), { ao: 0.75 }); tag(from, PT.braid);
      const q = p[n - 1]; const f2 = b.vertices; b.lathe([[0.004, -0.02], [0.014 * k, -0.01], [0.015 * k, 0.008], [0.004, 0.018]], q, [0, 1, 0], 9, MT.clothC, [[kid ? B.head : B.chest, 1]]); tag(f2, PT.braid);
    }
  }
  function tag(from: number, part: number): void { // tubes and turned pieces do not take a part number: write it afterwards
    const m = (b as unknown as { mat: number[] }).mat; for (let i = from; i < b.vertices; i++) m[i * 3 + 2] = part / 255;
  }
  if (man) { hair(beard, PT.beard, hb(0.1, 1.42, -0.01, 1.56, 0.13)); hair(longBeard, PT.longBeard, hb(0.1, 1.32, -0.01, 1.56, 0.14)); }
  if (woman) grow(onHead(far ? (x, y, z) => kerchief(x, y, z) - 0.006 : kerchief), hb(0.13, 1.37, -0.15, 1.72, 0.13), 0.0072, MT.clothC, headSkin, PT.scarf, 2);
  { // straw hat: grown crown, brim laid out ring by ring
    grow(onHead((x, y, z) => smax(crown(x, y, z), 1.628 - y, 0.006)), hb(0.12, 1.61, -0.14, 1.74, 0.11), 0.0092, MT.straw, headSkin, PT.hat);
    const from = b.vertices, sg = far ? 14 : 36, rr = far ? [0.07, 0.2] : [0.075, 0.105, 0.14, 0.17, 0.2, 0.206], hgt = (a: number, q: number): number => 1.634 - 1.15 * Math.max(0, q - 0.09) ** 2 * (1 + 0.55 * Math.sin(2 * a + 0.6)) + 0.007 * Math.sin(3 * a + 1) * (q / 0.2);
    for (const top of [1, -1]) { const base = b.vertices; for (const q of rr) for (let i = 0; i <= sg; i++) { const a = (i / sg) * TAU, x = Math.sin(a) * q * (1 + 0.02 * Math.sin(5 * a)), z = Math.cos(a) * q * 1.05 - 0.014, y = hgt(a, q) + top * 0.0028; b.vertex([x * hs, HY + (y - 1.465) * hs, z * hs], norm([Math.sin(a) * 0.35 * top, top, Math.cos(a) * 0.35 * top]), [[B.head, 1]], MT.straw, top > 0 ? 1 : 0.42, 0, q, a); }
      for (let i = 0; i < rr.length - 1; i++) for (let k = 0; k < sg; k++) { const p = base + i * (sg + 1) + k; b.tri(p, p + sg + 1, p + 1); b.tri(p + 1, p + sg + 1, p + sg + 2); } }
    tag(from, PT.hat);
    if (!far) grow(onHead((x, y, z) => smax(Math.max(crown(x, y, z) - 0.0075, -deep(0.0085, 0.0075, 0.004) - crown(x, y, z)), Math.abs(y - 1.642) - Math.max(0.0135, 0.0085 * detail), 0.004)), hb(0.12, 1.62, -0.14, 1.665, 0.11), 0.0085, MT.clothC, headSkin, PT.hat, 1.7);
  }

  // ---- vest, apron, shawl: sheets lying on what is underneath
  if (!far) {
    if (!kid) grow((x, y, z) => { const o = shirt(x, y, z); return smax(Math.max(o - 0.012, -deep(0.0092, 0.012, 0.008) - o), vestCut(x, y, z), 0.007); }, [-0.24, Y(0.88), -0.17, 0.24, Y(1.45), 0.19], 0.0092, MT.clothC, vestSkin, PT.vest, 2.6);
    if (!kid) grow((x, y, z) => { const o = man ? Math.min(torso(x, y, z) - 0.006, shirt(x, y, z)) : dress(x, y, z), th = Math.abs(angle(x, z)), a = ya(y); return smax(Math.max(o - 0.0135 - 0.004 * Math.sin(th * 13 + a * 5) * step01(1.0, 0.7, a), -deep(0.0145, 0.0135, 0.008) - o), apronCut(x, y, z), 0.007); }, [-0.28, Y(man ? 0.54 : 0.34), -0.2, 0.28, Y(1.48), 0.38], 0.0098, man ? MT.leather : MT.linen, clothSkin, PT.apron, 3);
    if (woman) grow((x, y, z) => { const o = shirt(x, y, z), a = ya(y), th = angle(x, z), ax = Math.abs(x), back = z < 0 ? 0.13 * (1 - Math.min(1, ax / 0.17)) : 0, edge = 1.21 - back + 0.05 * step01(0.1, 0.2, ax) * (z > 0 ? 1 : 0.6) - (z > 0 ? 0.1 * step01(0.075, 0.02, ax) : 0); return smax(Math.max(o - 0.017 - 0.005 * fold((9 * th) / TAU + a * 9), -deep(0.0095, 0.017, 0.006) - o), Math.max(Y(edge) - y, y - Y(1.42), armT(ax, y) * ka - 0.13 - 0.5 * step01(0.0, -0.03, torso(x, y, z) - sleeve(x, y, z))), 0.008); }, [-0.3, Y(1.04), -0.17, 0.3, Y(1.44), 0.2], 0.0095, MT.clothC, clothSkin, PT.shawl, 2.6);
  }

  // ---- things in the hands. Written for an arm that hangs straight down, then put into the pattern's raised hand.
  const pin = (s: number) => { // hanging arm -> pattern
    const O: Vec3 = [s * SH[0], SH[1], SH[2]], fist = -(L + 0.062) * ka, rot = (v: Vec3): Vec3 => [v[0] * C - s * v[1] * S, s * v[0] * S + v[1] * C, v[2]];
    return { p: (x: number, y: number, z: number): Vec3 => add(O, rot([x * s, fist + y, z])), d: (x: number, y: number, z: number): Vec3 => rot([x * s, y, z]), sk: [[s > 0 ? B.handL : B.handR, 1]] as Skin };
  };
  const R0 = pin(-1), L0 = pin(1), k = kid ? 0.75 : 1;
  const put = (part: number, fn: () => void): void => { const from = b.vertices; fn(); tag(from, part); };
  const pole = (h: typeof R0, pts: Vec3[], q: number, mat: number, sides = 8): void => b.tube(pts.map((v) => h.p(...v)), () => q, sides, mat, () => h.sk);
  for (const [h, part] of [[R0, PT.bucket], [L0, PT.basket]] as const) put(part, () => {
    const up = h.d(0, 1, 0), wick = part === PT.basket, y0 = -0.34 * k, w = (wick ? 0.15 : 0.115) * k, H = (wick ? 0.15 : 0.215) * k;
    b.lathe([[0, 0.0], [w * 0.82, 0.0], [w * 0.92, H * 0.45], [w, H], [w - 0.012, H], [w * 0.84, H * 0.4], [w * 0.74, 0.02], [0, 0.02]].map(([a, c]) => [a, c] as [number, number]), h.p(0.03, y0 - H * 0.4, 0), up, far ? 8 : 18, wick ? MT.wicker : MT.wood, h.sk, { ao: (t) => (t > 0.6 ? 0.35 : 0.9) });
    if (!wick) for (const y of [0.25, 0.8]) b.lathe([[w * (0.87 + 0.13 * y) + 0.002, -0.01], [w * (0.87 + 0.13 * y) + 0.005, 0.01]], h.p(0.03, y0 - H * 0.4 + H * y, 0), up, far ? 8 : 18, MT.iron, h.sk);
    const loop: Vec3[] = []; for (let i = 0; i <= 14; i++) { const a = (i / 14) * Math.PI; loop.push([0.03 - 0.03 * Math.sin(a), y0 + H * 0.6 + Math.sin(a) * (-(y0 + H * 0.6)), Math.cos(a) * w * 0.98]); } pole(h, loop, wick ? 0.007 : 0.0045, wick ? MT.wicker : MT.iron, 6);
    b.lathe([[0, 0], [w * 0.9, 0], [w * 0.88, 0.004], [0, wick ? 0.05 : 0.002]], h.p(0.03, y0 - H * 0.4 + H * 0.78, 0), up, far ? 7 : 14, wick ? MT.food : MT.water, h.sk);
  });
  if (!kid) {
    put(PT.axe, () => { pole(R0, [[0, 0, -0.16], [0, 0, 0.2], [0.004, 0, 0.56]], 0.0125, MT.wood); b.tube([R0.p(0, 0.03, 0.51), R0.p(0, -0.02, 0.512), R0.p(0, -0.1, 0.515), R0.p(0, -0.15, 0.52)], (t) => mix(0.022, 0.05, t ** 1.5), 8, MT.iron, () => R0.sk, { flat: 0.18, side: R0.d(1, 0, 0) }); });
    put(PT.hammer, () => { pole(R0, [[0, 0, -0.08], [0, 0, 0.1], [0, 0, 0.27]], 0.0115, MT.wood); b.tube([R0.p(0, -0.055, 0.27), R0.p(0, 0.05, 0.27)], () => 0.022, 8, MT.iron, () => R0.sk, { round: 0.1 }); });
    put(PT.broom, () => { pole(R0, [[0, 0, 0.42], [0, 0, 0], [0, 0, -0.72]], 0.0115, MT.wood); b.lathe([[0.012, 0.03], [0.026, -0.02], [0.03, -0.07], [0.055, -0.2], [0.072, -0.3], [0, -0.3]].reverse() as Array<[number, number]>, R0.p(0, 0, -0.7), R0.d(0, 0, 1), far ? 8 : 16, MT.straw, R0.sk); });
    put(PT.hoe, () => { pole(R0, [[0, 0, -0.35], [0, 0, 0.2], [0, 0, 0.95]], 0.0125, MT.wood); b.tube([R0.p(0, 0.01, 0.94), R0.p(0, -0.06, 0.93), R0.p(0, -0.16, 0.9)], (t) => mix(0.012, 0.062, step01(0.2, 0.6, t)), 8, MT.iron, () => R0.sk, { flat: 1, side: R0.d(1, 0, 0) }); });
    put(PT.rod, () => { const p: Vec3[] = curve([[0, 0.18, -0.12], [0, 0, 0], [0, -0.75, 0.55], [0, -1.5, 0.98], [0, -2.1, 1.22]], 5); b.tube(p.map((v) => R0.p(...v)), (t) => mix(0.011, 0.0028, t), 7, MT.wood, () => R0.sk); pole(R0, [[0, -2.1, 1.22], [0, -2.24, 0.4], [0, -2.36, -0.62]], 0.0016, MT.linen, 5); });
    put(PT.cane, () => { pole(R0, curve([[0, 0.035, 0.055], [0, 0.012, 0.075], [0, -0.004, 0.045], [0, 0, 0], [0, 0.0, -0.45], [0, 0.0, -0.87]], 4), 0.0125, MT.wood); });
    put(PT.torch, () => { pole(R0, [[0, 0, -0.26], [0, 0, 0.1], [0, 0, 0.32]], 0.0145, MT.wood); b.lathe([[0, -0.05], [0.03, -0.045], [0.036, 0], [0.03, 0.05], [0, 0.055]], R0.p(0, 0, 0.36), R0.d(0, 0, 1), 10, MT.glow, R0.sk); });
  }
  return b.bake();
}
