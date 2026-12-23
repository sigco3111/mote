/**
 * The explorer, as a tailor's pattern. Local space: metres, y up, +z = the way the body faces, +x = its left; soles at y = 0.
 * Arms are built 40 degrees off the body so sleeves deform well both hanging and raised.
 *
 * Look: a heavy hooded field coat belted at the waist, its skirt to mid-thigh, a high collar buttoned up over the chin, round brass
 * goggles in the shadow of the hood; trousers stuffed into big boots with two small brass jets at each heel; a stout canvas pack with
 * a bedroll, a spade and a tin mug; and, rooted in the pack, a thin springy pole that arches over the head and carries the lantern.
 */
import { add, mad, mul, norm, sub, type Vec3 } from '../math';
import { type Baked, Builder, curve, onto, rigid, type Skin, type SkinFn } from './build';
import { bell, box, cone, ellipsoid, fold, loft, mix, noise, type Sdf, smax, smin, step01 } from './sdf';

export const SKIRT_COLS = 10;
export const B = {
  pelvis: 0, spine: 1, chest: 2, neck: 3, head: 4, hood: 5,
  clavL: 6, armL: 7, elbL: 8, foreL: 9, handL: 10, gripL: 11, clavR: 12, armR: 13, elbR: 14, foreR: 15, handR: 16, gripR: 17,
  thighL: 18, kneeL: 19, shinL: 20, footL: 21, toeL: 22, thighR: 23, kneeR: 24, shinR: 25, footR: 26, toeR: 27,
  pack: 28, pole: 29, lantern: 33, mug: 34, strapL: 35, strapR: 38, skirt: 41, staff: 41 + SKIRT_COLS * 2, shaft: 42 + SKIRT_COLS * 2,
} as const;
export const BONES = B.shaft + 1;

const S40 = Math.sin(0.698), C40 = Math.cos(0.698);
const SH: Vec3 = [0.158, 1.34, -0.005], UPPER = 0.252, FORE = 0.232;
const onArm = (t: number): Vec3 => [SH[0] + S40 * t, SH[1] - C40 * t, SH[2]];
export const ARM_TILT = 0.698;
export const LEG_X = 0.094;

const TIP: Vec3 = [0.0, 2.115, 0.3];
/** The pole's line from the pack to the lantern. */
const POLE = curve([[0.142, 0.98, -0.262], [0.146, 1.22, -0.262], [0.148, 1.45, -0.268], [0.138, 1.68, -0.25], [0.108, 1.88, -0.175], [0.062, 2.045, -0.035], [0.02, 2.12, 0.13], TIP], 9);
const poleAt = (y: number): Vec3 => POLE.reduce((a, b) => (Math.abs(b[1] - y) < Math.abs(a[1] - y) ? b : a));

/** Joint positions in the pattern pose. */
export const J: Vec3[] = [];
{
  const m = (v: Vec3): Vec3 => [-v[0], v[1], v[2]], set = (i: number, v: Vec3): void => { J[i] = v; };
  set(B.pelvis, [0, 0.925, 0]); set(B.spine, [0, 1.03, -0.006]); set(B.chest, [0, 1.165, -0.008]); set(B.neck, [0, 1.385, -0.012]); set(B.head, [0, 1.465, 0]); set(B.hood, [0, 1.6, -0.1]);
  const arm: Array<[number, Vec3]> = [[0, [0.03, 1.35, 0]], [1, SH], [2, onArm(UPPER)], [3, onArm(UPPER)], [4, onArm(UPPER + FORE)], [5, onArm(UPPER + FORE + 0.088)]];
  for (const [k, v] of arm) { set(B.clavL + k, v); set(B.clavR + k, m(v)); }
  const leg: Array<[number, Vec3]> = [[0, [LEG_X, 0.875, 0]], [1, [LEG_X, 0.475, 0.01]], [2, [LEG_X, 0.475, 0.01]], [3, [LEG_X, 0.105, -0.005]], [4, [LEG_X, 0.035, 0.098]]];
  for (const [k, v] of leg) { set(B.thighL + k, v); set(B.thighR + k, m(v)); }
  set(B.pack, [0, 1.3, -0.13]);
  set(B.pole, poleAt(1.45)); set(B.pole + 1, poleAt(1.72)); set(B.pole + 2, poleAt(1.93)); set(B.pole + 3, [0.045, 2.08, 0.03]);
  set(B.staff, POLE[0]); set(B.shaft, POLE[0]);
  set(B.lantern, TIP); set(B.mug, [-0.215, 1.13, -0.2]);
  for (let i = 0; i < 3; i++) { set(B.strapL + i, [0.1, 0.99 - i * 0.075, -0.335]); set(B.strapR + i, [-0.1, 0.99 - i * 0.075, -0.335]); }
}
/** Where a hand takes the pole when it is a staff, and how far the inner rod slides out of its foot then. */
export const GRIP: Vec3 = poleAt(1.2), SHAFT = 0.46;
/** Skirt: columns of two links hanging from the belt. Column c is centred at (c + 0.5) * 36 degrees from the front opening. */
export const SKIRT_TOP = 0.955, SKIRT_LOW = 0.64;
const HEM = { a: 0.226, b: 0.186 };
export const skirtPoint = (c: number, row: number): Vec3 => {
  const t = ((c + 0.5) / SKIRT_COLS) * Math.PI * 2, k = row / 2, a = mix(0.166, HEM.a, k ** 0.8), b = mix(0.126, HEM.b, k ** 0.8);
  return [Math.sin(t) * a, mix(SKIRT_TOP, SKIRT_LOW, k), Math.cos(t) * b];
};
for (let c = 0; c < SKIRT_COLS; c++) for (let s = 0; s < 2; s++) J[B.skirt + c * 2 + s] = skirtPoint(c, s);

/** Material numbers shared with the shader. */
export const M = { coat: 0, trim: 1, lining: 2, trousers: 3, boot: 4, strap: 5, brass: 6, canvas: 7, roll: 8, wood: 9, skin: 10, eye: 11, lens: 12, core: 13, glass: 14, sole: 15, tin: 16, glove: 17, hair: 18, jet: 19 } as const;

// ------------------------------------------------------------------------------------------------ shapes

const angle = (a: number, b: number): number => Math.atan2(a, b);
/** Cell size of the version being sewn, against the design. Cloth must stay thicker than a cell is wide, or the mesh tears. */
let coarse = 1;
const thick = (t: number, cell: number): number => Math.max(t, 2.05 * cell * coarse);
const armT = (ax: number, y: number): number => (ax - SH[0]) * S40 - (y - SH[1]) * C40;
const armU = (ax: number, y: number): number => (ax - SH[0]) * C40 + (y - SH[1]) * S40; // + = away from the body

const torsoLoft = loft([[1.45, 0.086, 0.086, 0, -0.004], [1.425, 0.1, 0.094, 0, -0.004], [1.375, 0.142, 0.114, 0, -0.006], [1.3, 0.171, 0.132, 0, -0.004], [1.2, 0.178, 0.138, 0, 0.002], [1.09, 0.171, 0.13, 0, 0], [0.985, 0.158, 0.119, 0, 0], [0.93, 0.166, 0.127], [0.82, 0.194, 0.153, 0, -0.004], [0.7, 0.218, 0.178, 0, -0.008], [0.62, 0.229, 0.189, 0, -0.01], [0.48, 0.245, 0.205, 0, -0.012]], 0.006, 0.12);
const sleeveLoft = loft([[-0.09, 0.07, 0.08], [0, 0.083, 0.087], [0.09, 0.077, 0.08], [0.18, 0.07, 0.074], [0.255, 0.068, 0.071], [0.33, 0.069, 0.071], [0.42, 0.064, 0.066], [0.478, 0.056, 0.058]], 0.008);

/** Broad cloth folds of the coat, as a height to add (m). */
function coatFolds(x: number, y: number, z: number, onSleeve: number): number {
  const s = x < 0 ? -1 : 1, ax = Math.abs(x), n = noise(x * 9 + 3, y * 9, z * 9);
  let h = 0;
  if (onSleeve > 0.01) {
    const t = armT(ax, y), th = angle(z, armU(ax, y)), c = Math.cos(th), si = Math.sin(th);
    // elbow: tight folds inside the bend; cuff: the sleeve is too long and stacks up; above: slack diagonals
    h += onSleeve * 0.0085 * bell(t, 0.262, 0.05) * (0.45 + 0.55 * si) * (fold(t / 0.03 + 0.5 * c + 0.5 * n + s) - 0.6);
    h += onSleeve * 0.0082 * bell(t, 0.395, 0.05) * (0.55 + 0.45 * Math.sin(th * 1 + 2.2 * s + t * 30)) * (fold(t / 0.034 + 0.75 * Math.sin(th + s) + 0.45 * Math.sin(2 * th + 2) + 0.9 * n) - 0.6);
    h += onSleeve * 0.005 * bell(t, 0.12, 0.09) * (fold(t / 0.06 + 0.9 * c * s + 0.6 * si + 0.8 * n) - 0.6);
  }
  const body = 1 - onSleeve;
  if (body > 0.01) {
    const th = angle(x, z), belt = bell(y, 1.03, 0.055) + 0.85 * bell(y, 0.925, 0.045);
    h += body * 0.0062 * belt * (fold((13 * th) / (2 * Math.PI) + 0.5 + 0.7 * noise(x * 14, y * 3, z * 14) + 0.25 * s) - 0.55); // gathers above and below the belt
    h += body * 0.0045 * bell(y, 1.17, 0.09) * (fold(y / 0.075 + 1.3 * ax * 6 + 0.9 * n) - 0.6); // drag lines from the shoulders
    const sk = step01(0.93, 0.68, y);
    h += body * sk * (0.0115 * Math.sin(8 * th + 1.3 + 0.9 * noise(x * 5, y * 4, z * 5)) + 0.004 * Math.sin(17 * th + 2 * n)); // flutes of the skirt
  }
  return h;
}
const sleeve = (x: number, y: number, z: number): number => { const ax = Math.abs(x); return sleeveLoft(armU(ax, y), armT(ax, y), z - SH[2]); };
const armShare = (x: number, y: number, z: number): number => step01(-0.045, 0.045, torsoLoft(x, y, z) - sleeve(x, y, z));
/** Outside of the coat, closed, with folds. */
const coatOuter: Sdf = (x, y, z) => {
  const a = torsoLoft(x, y, z), b = sleeve(x, y, z), d = smin(a, b, 0.075);
  if (d > 0.06) return d - 0.012;
  return d - coatFolds(x, y, z, step01(-0.045, 0.045, a - b));
};
const slitHalf = (y: number): number => 0.002 + 0.03 * step01(0.94, 0.62, y);
const HEM_Y = 0.634;
/** Cells of the hollow pieces, m. */
const CELL = { coat: 0.0066, hood: 0.0062, collar: 0.0052 };
const coat: Sdf = (x, y, z) => {
  const o = coatOuter(x, y, z);
  let d = o;
  if (y < 1.0) {
    d = smax(d, -(o + thick(0.0125, CELL.coat) + 0.16 * step01(0.935, 0.985, y)), 0.004); // hollow below the belt: a real sheet of canvas
    d = smax(d, HEM_Y + 0.004 * Math.sin(9 * angle(x, z) + 1) - y, 0.005);
    if (z > 0 && y < 0.96) d = smax(d, slitHalf(y) - Math.abs(x + 0.012), 0.006); // it opens in front
  }
  const ax = Math.abs(x), t = armT(ax, y);
  if (t > 0.4) { const u = armU(ax, y), w = z - SH[2]; d = smax(d, -smax(Math.sqrt(u * u + w * w) - 0.046, 0.43 - t, 0.01), 0.005); }
  return d;
};

// The hood is cut too large: it stands out over the forehead, hangs in folds round the neck and opens downwards to the collar button.
const hoodSkull = ellipsoid(0, 1.577, 0.002, 0.129, 0.143, 0.16), hoodPeak = ellipsoid(0, 1.652, 0.094, 0.073, 0.036, 0.092);
const hoodTip = cone([0, 1.625, -0.088], [0, 1.552, -0.236], 0.084, 0.024);
const hoodCowl = loft([[1.368, 0.118, 0.1, 0, -0.012], [1.4, 0.132, 0.113, 0, -0.01], [1.432, 0.13, 0.122, 0, -0.004], [1.475, 0.12, 0.128, 0, 0], [1.54, 0.122, 0.142, 0, 0.002]], 0.012);
const holeTop = ellipsoid(0, 1.583, 0, 0.0835, 0.074, 9), holeLow = cone([0, 1.558, 0], [-0.004, 1.418, 0], 0.07, 0.01);
/** < 0 inside the opening for the face. */
const faceHole: Sdf = (x, y, z) => smax(smin(holeTop(x, y, 0), holeLow(x, y, 0), 0.03), 0.02 - z, 0.03);
const hoodOuter: Sdf = (x, y, z) => {
  let d = smin(smin(smin(hoodSkull(x, y, z), hoodPeak(x, y, z), 0.05), hoodTip(x, y, z), 0.075), hoodCowl(x, y, z), 0.05);
  if (d > 0.05) return d - 0.01;
  const ax = Math.abs(x), th = angle(x, z), n = noise(x * 9, y * 6, z * 9), b = faceHole(x, y, z);
  // cloth hanging from the crown: long folds that swing round the neck, sagging rolls above the shoulders, the seam over the head
  d -= 0.0066 * bell(y, 1.45, 0.05) * step01(0.012, 0.05, b) * (fold((9 * th) / (2 * Math.PI) + 5 * (y - 1.45) * (x < 0 ? -1.4 : 1) + 0.9 * n) - 0.55);
  d -= 0.0055 * bell(y, 1.418, 0.03) * step01(0.0, 0.05, b) * (0.5 + 0.5 * Math.sin(2 * th + 0.8)) * (fold((y - 1.38) / 0.03 + 0.8 * n) - 0.5);
  d -= 0.005 * step01(0.04, -0.12, z) * bell(y, 1.54, 0.075) * (fold(y / 0.046 - z * 5 + 0.9 * noise(x * 8, y * 8, z * 8 + 4)) - 0.6);
  d -= 0.0026 * Math.exp(-((ax / 0.006) ** 2)) * step01(1.47, 1.55, y);
  return d - 0.0022 * step01(0.027, 0.021, b); // the hem round the face is folded double
};
const HOOD_T = 0.0125;
const hood: Sdf = (x, y, z) => {
  const o = hoodOuter(x, y, z);
  return smax(smax(o, -(o + thick(HOOD_T, CELL.hood)), 0.004), -faceHole(x, y, z), 0.006);
};
const hoodRim: Sdf = (x, y, z) => { const a = hoodOuter(x, y, z) + HOOD_T * 0.42, b = faceHole(x, y, z) - 0.001; return Math.sqrt(a * a + b * b) - 0.0078; };

/** The collar stands up to the nose, one side buttoned over the other. */
const collarLoft = loft([[1.372, 0.118, 0.104, 0, -0.006], [1.4, 0.102, 0.1, 0, 0.0], [1.44, 0.094, 0.1, 0, 0.006], [1.49, 0.094, 0.103, 0, 0.012], [1.53, 0.097, 0.107, 0, 0.014]], 0.006);
const collarOuter: Sdf = (x, y, z) => {
  const d = collarLoft(x, y, z);
  if (d > 0.04) return d - 0.006;
  const lap = z > 0 ? 0.005 * step01(-0.019, -0.0145, x + 0.12 * (y - 1.44)) : 0;
  return d - lap - 0.0036 * (fold((7 * angle(x, z)) / (2 * Math.PI) + 0.5 + 1.1 * noise(x * 12, y * 9, z * 12)) - 0.5) * step01(1.5, 1.43, y) - 0.0015 * step01(1.492, 1.5, y + 0.001);
};
const collarTop = (x: number, z: number): number => 1.503 + 0.011 * step01(0.0, 0.065, Math.abs(x + 0.012)) - 0.03 * step01(0.03, -0.07, z);
const collarRim: Sdf = (x, y, z) => { const a = collarOuter(x, y, z) + 0.0054, b = y - collarTop(x, z) + 0.004; return Math.sqrt(a * a + b * b) - 0.0068; };
const collar: Sdf = (x, y, z) => { const o = collarOuter(x, y, z); return smax(smax(o, -(o + thick(0.0108, CELL.collar)), 0.004), y - collarTop(x, z), 0.007); };

/** A flat piece of cloth or leather lying on the coat: |outline| < 0 inside, from `from` to `to` above the surface. */
const patch = (outline: Sdf, from: number, to: number, r = 0.005): Sdf => (x, y, z) => {
  const q = outline(x, y, z);
  if (q > 0.05) return q;
  const o = coatOuter(x, y, z);
  return smax(Math.max(o - to, Math.min(from, to - 0.0115 * coarse) - o), q, r); // its underside may lie as deep as it likes: nobody sees it
};
const rect2 = (a: number, b: number, ha: number, hb: number, r: number): number => {
  const p = Math.abs(a) - ha + r, q = Math.abs(b) - hb + r, u = p > 0 ? p : 0, v = q > 0 ? q : 0;
  return Math.sqrt(u * u + v * v) + Math.min(Math.max(p, q), 0) - r;
};
/** Arc length around the skirt, measured from the front. */
const around = (x: number, z: number): number => angle(x, z) * 0.175;
const pocketAt = (x: number, y: number, z: number): [number, number] => [Math.abs(around(x, z)) - 0.2, y - 0.8 + 0.06 * (Math.abs(around(x, z)) - 0.2)];
const pocket = patch((x, y, z) => { const [a, b] = pocketAt(x, y, z); return Math.max(rect2(a, b, 0.062, 0.074, 0.018), -(z + 0.12)); }, -0.004, 0.013, 0.012);
const pocketFlap = patch((x, y, z) => { const [a, b] = pocketAt(x, y, z), c = b - 0.052 + 0.012 * (1 - (a / 0.066) ** 2); return Math.max(rect2(a, c, 0.067, 0.031, 0.01), -(z + 0.12)); }, 0.006, 0.0185);
const placket = patch((x, y, z) => (z < 0.02 ? 0.2 : Math.max(Math.abs(x + 0.006) - 0.027, y - 1.42, 0.98 - y)), -0.002, 0.0062);
/** Leather where the pack straps sit. */
const saddle = patch((x, y, z) => (y < 1.24 ? 0.2 : rect2(Math.abs(x) - 0.124, Math.atan2(z + 0.004, y - 1.275) * 0.125, 0.036, 0.108, 0.022)), -0.002, 0.0062, 0.004);
const belt = patch((_x, y, z) => Math.abs(y - 0.981 - 0.006 * z * 8) - 0.0205, -0.002, 0.0078, 0.003);
const cuff: Sdf = (x, y, z) => { const ax = Math.abs(x), t = armT(ax, y), o = coatOuter(x, y, z); return smax(Math.max(o - 0.0095, -0.012 * coarse - o), Math.max(t - 0.482, 0.424 + 0.004 * Math.sin(angle(z, armU(ax, y)) * 2) - t), 0.007); };
const elbowPatch: Sdf = patch((x, y, z) => { const ax = Math.abs(x), t = armT(ax, y), th = angle(z, armU(ax, y)) + 0.7; return Math.sqrt(((t - 0.262) / 0.062) ** 2 + (Math.atan2(Math.sin(th), Math.cos(th)) / 0.62) ** 2) * 0.05 - 0.05; }, -0.004, 0.0066, 0.004);

const legLoft = loft([[0.96, 0.078, 0.086, 0, -0.004], [0.86, 0.084, 0.093, 0, -0.004], [0.74, 0.081, 0.088], [0.6, 0.074, 0.08], [0.48, 0.067, 0.073, 0, 0.006], [0.4, 0.067, 0.072, 0, -0.004], [0.345, 0.071, 0.076, 0, -0.008], [0.31, 0.058, 0.062, 0, -0.008], [0.26, 0.046, 0.05, 0, -0.01], [0.22, 0.036, 0.04, 0, -0.01]], 0.02);
const hips = ellipsoid(0, 0.93, -0.004, 0.134, 0.1, 0.098);
const trousers: Sdf = (x, y, z) => {
  const ax = Math.abs(x), s = x < 0 ? -1 : 1, d0 = legLoft(ax - LEG_X, y, z);
  let d = y > 0.72 ? smin(d0, hips(x, y, z), 0.05) : d0;
  if (y > 0.7) d = smax(d, -(ax - 0.002 - 0.02 * step01(0.86, 0.74, y)), 0.01) < d ? d : d;
  if (d > 0.04) return d - 0.01;
  d += 0.012 * step01(0.66, 0.76, y);
  const th = angle(z, ax - LEG_X), si = Math.sin(th), c = Math.cos(th), n = noise(x * 10 + 7, y * 10, z * 10);
  d -= 0.0105 * bell(y, 0.37, 0.045) * step01(0.315, 0.345, y) * (fold(y / 0.036 + 0.45 * Math.sin(th + 1 + s) + 0.25 * Math.sin(2 * th) + 0.5 * n) - 0.55); // stacked on the boots
  d -= 0.0075 * bell(y, 0.49, 0.055) * (0.6 - 0.4 * si) * (fold(y / 0.034 + 0.6 * c * s + 0.5 * n) - 0.6); // behind the knee
  d -= 0.005 * bell(y, 0.66, 0.1) * (fold(y / 0.085 + 0.8 * si - 0.7 * c + 0.9 * n) - 0.6);
  return d;
};
const kneePatch: Sdf = (x, y, z) => {
  const ax = Math.abs(x) - LEG_X, q = z < 0 ? 0.1 : rect2(ax, y - 0.492, 0.043, 0.066, 0.02);
  if (q > 0.04) return q;
  const o = trousers(x, y, z);
  return smax(Math.max(o - 0.0072, -0.004 * coarse - 0.002 - o), q, 0.004);
};

const bootShaft = loft([[0.06, 0.046, 0.05, 0, -0.012], [0.11, 0.047, 0.054, 0, -0.012], [0.17, 0.053, 0.058, 0, -0.01], [0.24, 0.061, 0.066, 0, -0.008], [0.3, 0.07, 0.076, 0, -0.008], [0.325, 0.072, 0.078, 0, -0.008]], 0.008);
const bootHeel = ellipsoid(0, 0.066, -0.03, 0.046, 0.052, 0.054), bootInstep = cone([0, 0.108, -0.002], [0.002, 0.06, 0.098], 0.05, 0.041), bootToe = ellipsoid(0.003, 0.056, 0.128, 0.053, 0.043, 0.07);
const local = (f: Sdf): Sdf => (x, y, z) => f(Math.abs(x) - LEG_X, y, z);
const bootBody: Sdf = (x, y, z) => {
  let d = smin(smin(smin(bootHeel(x, y, z), bootInstep(x, y, z), 0.03), bootToe(x, y, z), 0.035), bootShaft(x, y, z), 0.04);
  if (d < 0.03) {
    const n = noise(x * 16, y * 16, z * 16 + 9);
    d -= 0.0048 * bell(y, 0.125, 0.028) * step01(-0.03, 0.05, z) * (fold(y / 0.021 + z * 9 + 0.5 * n) - 0.6); // creases over the instep
    d -= 0.0035 * bell(y, 0.19, 0.04) * (fold(y / 0.03 + 0.6 * Math.sin(angle(x, z) * 2) + 0.7 * n) - 0.6);
    d -= 0.002 * bell(z, 0.082, 0.02) * step01(0.05, 0.09, y) * (fold(z / 0.014 + 0.5 * n) - 0.5); // where the toes bend
  }
  return smax(d, 0.026 - y, 0.004);
};
const bootCollar: Sdf = (x, y, z) => { const o = bootShaft(x, Math.min(y, 0.32), z); return smax(Math.max(o - 0.011, -0.016 * coarse - o), Math.max(y - 0.326, 0.272 + 0.012 * Math.cos(angle(x, z)) - y), 0.008); };
const soleOutline = (x: number, z: number): number => {
  const a = Math.sqrt(x * x + (z + 0.03) ** 2) - 0.0545, b = Math.sqrt((x - 0.004) ** 2 + (z - 0.118) ** 2) - 0.063, c = Math.sqrt((x - 0.002) ** 2 + (z - 0.146) ** 2) - 0.058, w = Math.abs(x) - 0.04;
  return smin(smin(a, smin(b, c, 0.02), 0.03), Math.max(w, Math.abs(z - 0.04) - 0.08), 0.02);
};
const sole: Sdf = (x, y, z) => {
  const yy = y - 0.03 * step01(0.1, 0.2, z) ** 2; // the toe lifts a little
  let d = smax(soleOutline(x, z) - 0.0025 * bell(yy, 0.036, 0.006), Math.max(yy - 0.0415, -yy), 0.006); // a welt runs round its upper edge
  d = smax(d, -(Math.max(Math.abs(z - 0.034) - 0.024, yy - 0.012)), 0.006); // arch in front of the heel
  const g = Math.abs(((z * 46 + 0.25 * Math.sin(x * 60) + 100) % 1) - 0.5) - 0.17;
  return smax(d, -Math.max(g / 46, yy - 0.006), 0.002);
};
const jetBand: Sdf = (x, y, z) => { const o = bootBody(x, y, z); return smax(Math.max(o - 0.0065, -0.006 * coarse - o), Math.abs(y - 0.098 + 0.35 * (z + 0.03) * step01(-0.02, 0.06, z)) - 0.0095, 0.002); };

const handAt = (x: number, y: number, z: number): [number, number, number] => { const ax = Math.abs(x); return [armT(ax, y) - UPPER - FORE, armU(ax, y), z - SH[2]]; };
const FINGERS: Array<[number, number, number]> = [[0.031, 0.062, 0.0132], [0.0105, 0.07, 0.0136], [-0.0105, 0.066, 0.0132], [-0.03, 0.052, 0.012]];
const fingerSdf = FINGERS.map(([v, l, r]): Sdf => {
  const a: Vec3 = [0.08, 0, v * 0.92], b: Vec3 = [0.08 + l * 0.52, -0.01, v], c: Vec3 = [0.08 + l * 0.92, -0.031, v * 0.97], p = cone(a, b, r * 1.04, r), q = cone(b, c, r, r * 0.84);
  return (x, y, z) => smin(p(x, y, z), q(x, y, z), 0.004);
});
const palm = ellipsoid(0.045, 0, 0, 0.056, 0.024, 0.043), thumbA = cone([0.022, -0.002, 0.03], [0.057, -0.014, 0.058], 0.0185, 0.0148), thumbB = cone([0.057, -0.014, 0.058], [0.088, -0.026, 0.062], 0.0148, 0.0118), wrist = cone([-0.06, 0, 0], [0.02, 0, 0], 0.033, 0.029);
const glove: Sdf = (x, y, z) => {
  const [t, u, v] = handAt(x, y, z);
  let d = smin(smin(palm(t, u, v), wrist(t, u, v), 0.02), smin(thumbA(t, u, v), thumbB(t, u, v), 0.005), 0.014);
  for (const f of fingerSdf) d = smin(d, f(t, u, v), 0.0075);
  if (d < 0.02) d -= 0.0014 * step01(0.0, 0.05, t) * step01(-0.004, 0.012, u) * (fold(t / 0.013 + v * 20) - 0.5);
  return d;
};
const gauntlet: Sdf = (x, y, z) => { const [t, u, v] = handAt(x, y, z), r = Math.sqrt(u * u + v * v); return smax(Math.abs(r - 0.0385 - 0.05 * Math.max(0, -t) - 0.0015 * Math.sin(t * 420)) - 0.0042, Math.max(t - 0.006, -0.05 - t), 0.004); };

const skull = ellipsoid(0, 1.552, 0.006, 0.078, 0.1, 0.09), jaw = ellipsoid(0, 1.503, 0.024, 0.056, 0.05, 0.062), nose = cone([0, 1.572, 0.09], [0, 1.5385, 0.1045], 0.007, 0.0105), wing = ellipsoid(0.0085, 1.535, 0.0985, 0.0062, 0.0055, 0.0068), cheekL = ellipsoid(0.036, 1.527, 0.064, 0.03, 0.026, 0.027), brow = ellipsoid(0, 1.6, 0.066, 0.056, 0.014, 0.026);
const face: Sdf = (x, y, z) => {
  const ax = Math.abs(x);
  return smin(smin(smin(smin(smin(skull(x, y, z), jaw(x, y, z), 0.04), cheekL(ax, y, z), 0.022), brow(x, y, z), 0.016), nose(x, y, z), 0.013), wing(ax, y, z), 0.006);
};
/** Goggles: one cup, its axis turned a little outwards. */
const GOGGLE: Vec3 = [0.0365, 1.5715, 0.078], GAZE: Vec3 = norm([0.2, -0.04, 1]);
/** A fringe swept to one side: root, bend and tip of each lock. */
const LOCKS: Array<[Vec3, Vec3, Vec3]> = [
  [[-0.05, 1.652, 0.036], [-0.034, 1.646, 0.088], [0.004, 1.622, 0.112]], [[-0.036, 1.658, 0.04], [-0.012, 1.65, 0.093], [0.032, 1.62, 0.108]], [[-0.02, 1.662, 0.04], [0.012, 1.65, 0.09], [0.056, 1.613, 0.092]],
  [[0.0, 1.662, 0.036], [0.038, 1.644, 0.078], [0.077, 1.598, 0.062]], [[-0.056, 1.645, 0.03], [-0.064, 1.628, 0.066], [-0.07, 1.594, 0.066]], [[-0.066, 1.63, 0.012], [-0.074, 1.605, 0.04], [-0.077, 1.56, 0.046]],
];
const hairCap = ellipsoid(0, 1.574, -0.002, 0.087, 0.1, 0.094);
const locks = LOCKS.map(([a, b, c]) => { const p = cone(a, b, 0.021, 0.0165), q = cone(b, c, 0.0165, 0.0062); return (x: number, y: number, z: number): number => smin(p(x, y, z), q(x, y, z), 0.01); });
const hair: Sdf = (x, y, z) => {
  let d = smax(hairCap(x, y, z), 1.608 - y + 0.9 * (z - 0.05) * (z > 0.05 ? 1 : 0.2), 0.02);
  for (const f of locks) d = smin(d, f(x, y, z), 0.007);
  return d - 0.0008 * Math.sin((y * 1.0 + x * 0.42) * 640 + 60 * z);
};

const packBox = box(0, 1.185, -0.243, 0.166, 0.212, 0.094, 0.062);
const packMain: Sdf = (x, y, z) => {
  const d = packBox(x, y, z);
  if (d > 0.05) return d - 0.012;
  const low = step01(1.35, 1.02, y), n = noise(x * 7, y * 7, z * 7 + 2);
  return d - 0.012 * low - 0.0075 * n * step01(-0.12, -0.2, z) - 0.004 * bell(Math.abs(x), 0.155, 0.03) * (fold(y / 0.06 + n) - 0.5) - 0.004 * bell(y, 1.0, 0.03) * (fold(x / 0.05 + n) - 0.5);
};
const packFlap: Sdf = (x, y, z) => {
  const o = packMain(x, y, z), edge = 1.215 + 0.03 * Math.cos(x * 9.5) - 0.012;
  const reg = z < -0.27 ? edge - y : Math.max(1.33 - y, edge - y);
  return smax(Math.max(o - 0.0137, -0.012 * coarse - o), reg, 0.007);
};
const packPocketBox = box(0, 1.085, -0.345, 0.112, 0.078, 0.036, 0.03);
const packPocket: Sdf = (x, y, z) => { const d = packPocketBox(x, y, z); return d > 0.03 ? d : d - 0.005 * noise(x * 11 + 5, y * 11, z * 11) - 0.003 * bell(y, 1.135, 0.012) * (fold(x / 0.03) - 0.5); };
const sidePocketBox = box(0.178, 1.075, -0.243, 0.034, 0.082, 0.062, 0.03);
const sidePocket: Sdf = (x, y, z) => { const d = sidePocketBox(Math.abs(x), y, z); return d > 0.03 ? d : smax(d - 0.004 * noise(x * 11, y * 11, z * 11 + 3), y - 1.146 + 0.012 * Math.cos(z * 30), 0.006); };
const ROLL: Vec3 = [0, 1.474, -0.246];
const bedroll: Sdf = (x, y, z) => {
  const dy = y - ROLL[1], dz = z - ROLL[2], r = Math.sqrt(dy * dy + dz * dz), th = Math.atan2(dy, dz), pinch = bell(Math.abs(x), 0.115, 0.018);
  const R0 = 0.0675 - 0.0085 * pinch + 0.0022 * noise(x * 16, th * 2, 3) + 0.0045 * (th / Math.PI);
  let d = smax(r - R0, Math.abs(x) - 0.213, 0.012);
  if (Math.abs(x) > 0.19) { const s = (r / 0.0135 - th / (2 * Math.PI) + 10) % 1; d = Math.max(d, -(Math.max(Math.abs(s - 0.5) * 0.0135 - 0.0022, 0.203 - Math.abs(x)))); } // the spiral at its ends
  return d;
};

// ------------------------------------------------------------------------------------------------ skinning

const coatSkin: SkinFn = (x, y, z) => {
  const o = x >= 0 ? B.clavL : B.clavR, ax = Math.abs(x), arm = y > 0.93 ? armShare(x, y, z) : armT(ax, y) > 0.33 && armU(ax, y) > -0.09 ? 1 : 0, s: Skin = [];
  if (arm > 0.004) {
    const t = armT(ax, y), a = step01(-0.055, 0.085, t), e = step01(0.185, 0.245, t), f = step01(0.262, 0.322, t);
    s.push([o, arm * (1 - a)], [o + 1, arm * a * (1 - e)], [o + 2, arm * e * (1 - f)], [o + 3, arm * f]);
  }
  const body = 1 - arm;
  if (body > 0.004) {
    if (y < SKIRT_TOP + 0.01) {
      const v = (SKIRT_TOP + 0.01 - y) / (SKIRT_TOP - SKIRT_LOW), hang = step01(0, 0.2, v), low = step01(0.36, 0.74, v);
      const u = (angle(x + 0.012 * step01(0, 0.1, z), z) / (2 * Math.PI)) * SKIRT_COLS - 0.5, c = Math.floor(u), f = step01(0, 1, u - c);
      const col = (i: number): number => B.skirt + ((i + SKIRT_COLS * 2) % SKIRT_COLS) * 2;
      const pair: Array<[number, number]> = c === -1 ? [[u + 0.5 < 0 ? -1 : 0, 1]] : [[c, 1 - f], [c + 1, f]]; // never sewn across the front opening
      s.push([B.pelvis, body * (1 - hang)]);
      for (const [i, w] of pair) s.push([col(i), body * hang * w * (1 - low)], [col(i) + 1, body * hang * w * low]);
    } else {
      const c = step01(1.08, 1.2, y), p = 1 - step01(0.975, 1.05, y), n = step01(1.38, 1.47, y) * 0.65, k = step01(0.07, 0.16, ax) * step01(1.2, 1.33, y) * 0.75;
      s.push([B.pelvis, body * p], [B.spine, body * (1 - p) * (1 - c)], [B.chest, body * c * (1 - n) * (1 - k)], [B.neck, body * c * n], [o, body * c * (1 - n) * k]);
    }
  }
  return s;
};
const legSkin: SkinFn = (x, y) => {
  const l = step01(-0.022, 0.022, x), hip = step01(0.79, 0.93, y), a = step01(0.55, 0.488, y), b = step01(0.466, 0.4, y), s: Skin = [[B.pelvis, hip]];
  for (const [o, w] of [[B.thighL, l], [B.thighR, 1 - l]] as const) if (w > 0.004) s.push([o, w * (1 - hip) * (1 - a)], [o + 1, w * (1 - hip) * a * (1 - b)], [o + 2, w * (1 - hip) * b]);
  return s;
};
const bootSkin: SkinFn = (x, y, z) => {
  const o = x >= 0 ? B.shinL : B.shinR, foot = step01(0.195, 0.1, y), toe = foot * step01(0.075, 0.122, z) * step01(0.15, 0.1, y);
  return [[o, 1 - foot], [o + 1, foot - toe], [o + 2, toe]];
};
const gloveSkin: SkinFn = (x, y) => {
  const o = x >= 0 ? B.foreL : B.foreR, t = armT(Math.abs(x), y) - UPPER - FORE, f = step01(0.004, -0.034, t), g = step01(0.074, 0.104, t);
  return [[o, f], [o + 1, (1 - f) * (1 - g)], [o + 2, (1 - f) * g]];
};
const hoodSkin: SkinFn = (x, y, z) => {
  const h = step01(1.41, 1.53, y), tip = h * step01(-0.07, -0.19, z) * step01(1.46, 1.55, y), side = step01(0.08, 0.15, Math.abs(x)) * step01(1.45, 1.37, y);
  return [[B.chest, (1 - h) * (1 - side) * 0.55], [B.neck, (1 - h) * (1 - side) * 0.45], [x >= 0 ? B.clavL : B.clavR, (1 - h) * side], [B.head, h - tip], [B.hood, tip]].filter((q) => q[1] > 0.004) as Skin;
};
const collarSkin: SkinFn = (_x, y) => { const h = step01(1.4, 1.5, y); return [[B.chest, (1 - h) * 0.75], [B.neck, 0.35 + 0.3 * h], [B.head, h * 0.35]]; };
const poleSkin = (t: number): Skin => {
  const k = Math.max(0, (t - 0.42) / 0.58) * 4, i = Math.min(3, Math.floor(k)), f = step01(0, 1, k - i);
  if (t < 0.42) return [[B.staff, 1]];
  return [[i === 0 ? B.staff : B.pole + i - 1, 1 - f], [B.pole + i, f]];
};

// ------------------------------------------------------------------------------------------------ assembly

/** Rough body for occlusion between pieces: how much sky a point of the coat, trousers or face can see past the other pieces. */
const proxies: Sdf[] = [
  ellipsoid(0, 1.19, 0, 0.165, 0.2, 0.125), box(0, 1.2, -0.245, 0.17, 0.24, 0.1, 0.06), ellipsoid(0, 1.56, -0.01, 0.12, 0.13, 0.13),
  loft([[0.95, 0.15, 0.11], [0.64, 0.215, 0.175]], 0.01), cone([0.158, 1.34, 0], [0.47, 0.965, 0], 0.075, 0.05), cone([-0.158, 1.34, 0], [-0.47, 0.965, 0], 0.075, 0.05), cone([LEG_X, 0.8, 0], [LEG_X, 0.1, 0], 0.08, 0.06), cone([-LEG_X, 0.8, 0], [-LEG_X, 0.1, 0], 0.08, 0.06),
];
const nearBody: Sdf = (x, y, z) => { let d = 9; for (const f of proxies) { const v = f(x, y, z); if (v < d) d = v; } return d; };
const occlusion = (f: Sdf, floor = 0.1) => (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
  const own = (h: number): number => Math.max(0, Math.min(1, f(x + nx * h, y + ny * h, z + nz * h) / h)), far = (h: number): number => Math.max(0, Math.min(1, (nearBody(x + nx * h, y + ny * h, z + nz * h) + 0.02) / h));
  const a = 0.3 + 0.3 * own(0.01) + 0.4 * own(0.035), b = 0.35 + 0.3 * far(0.08) + 0.35 * far(0.2);
  return Math.max(floor, a * b);
};

/** Build the whole figure. detail 1 for close views; 2 and 4 make the versions for the distance and for shadows. */
export function buildExplorer(detail = 1, only: RegExp | null = null, log: ((name: string, ms: number, vertices: number) => void) | null = null): Baked {
  const b = new Builder(detail), fine = detail < 1.5;
  coarse = detail;
  const up: Vec3 = [0, 1, 0];
  /** Named pieces, so that a test can sew just one of them. */
  const part = (name: string, make: () => void): void => { if (only && !only.test(name)) return; const t = performance.now(), n = b.vertices; make(); log?.(name, performance.now() - t, b.vertices - n); };
  const lined = (f: Sdf, th: number, outside: number, inside: number) => (x: number, y: number, z: number): number => (f(x, y, z) < -th ? inside : outside);
  const both = (fn: (s: number) => void): void => { fn(1); fn(-1); };
  /** Grow, then give the inner sheet of a hollow garment the lining's material. */
  const grow = (f: Sdf, lo: Vec3, hi: Vec3, cell: number, mat: number, skin: SkinFn, o: Parameters<Builder['grow']>[6] = {}, pick?: (x: number, y: number, z: number) => number): void => {
    const from = b.vertices;
    b.grow(f, lo, hi, cell, mat, skin, { ao: occlusion(f), ...o });
    if (pick) b.repaint(from, pick);
  };

  // coat
  part('coat', () => grow(coat, [-0.56, 0.6, -0.23], [0.56, 1.47, 0.21], CELL.coat, M.coat, coatSkin, { lip: 1.45 }, (x, y, z) => (y < 1.0 && armT(Math.abs(x), y) < 0.3 ? lined(coatOuter, 0.007, M.coat, M.lining)(x, y, z) : M.coat)));
  if (fine) {
    part('pockets', () => {
      grow(pocket, [-0.26, 0.7, -0.14], [0.26, 0.9, 0.22], 0.006, M.coat, coatSkin, { lip: 1.7 });
      grow(pocketFlap, [-0.26, 0.78, -0.14], [0.26, 0.91, 0.22], 0.0055, M.trim, coatSkin, { lip: 1.7 });
    });
    part('placket', () => grow(placket, [-0.045, 0.965, 0.05], [0.035, 1.44, 0.2], 0.0048, M.coat, coatSkin, { lip: 1.6 }));
    part('patches', () => {
      grow(elbowPatch, [-0.45, 1.02, -0.13], [0.45, 1.26, 0.09], 0.0055, M.trim, coatSkin, { lip: 1.7 });
      grow(saddle, [-0.19, 1.24, -0.13], [0.19, 1.46, 0.12], 0.0055, M.boot, coatSkin, { lip: 1.7 });
    });
  }
  part('cuffs', () => grow(cuff, [-0.56, 0.93, -0.1], [0.56, 1.13, 0.1], 0.0056, M.trim, coatSkin, { lip: 1.7 }));
  part('belt', () => grow(belt, [-0.2, 0.94, -0.16], [0.2, 1.02, 0.16], 0.005, M.strap, coatSkin, { lip: 1.6 }));

  // hood, collar and the face in their shadow
  const inHood = (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
    const o = occlusion(hood)(x, y, z, nx, ny, nz), deep = hoodOuter(x, y, z);
    return deep < -0.006 ? o * mix(0.08, 0.7, step01(0.0, 0.16, z)) : o;
  };
  part('hood', () => {
    grow(hood, [-0.19, 1.35, -0.28], [0.19, 1.74, 0.21], CELL.hood, M.coat, hoodSkin, { ao: inHood, lip: 1.4, uv: (x, y, z) => [faceHole(x, y, z), Math.atan2(x, y - 1.54) * 0.09] }, lined(hoodOuter, HOOD_T * 0.5, M.coat, M.lining));
    grow(hoodRim, [-0.12, 1.38, 0], [0.12, 1.69, 0.21], 0.0048, M.strap, hoodSkin, { lip: 1.7 });
  });
  part('collar', () => grow(collar, [-0.14, 1.36, -0.13], [0.14, 1.54, 0.15], CELL.collar, M.trim, collarSkin, { lip: 1.5 }, lined(collarOuter, 0.0054, M.trim, M.lining)));
  part('collar', () => grow(collarRim, [-0.13, 1.44, -0.12], [0.13, 1.54, 0.15], 0.0048, M.strap, collarSkin, { lip: 1.5 }));
  const shade = (f: Sdf) => (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => occlusion(f, 0.05)(x, y, z, nx, ny, nz) * mix(0.12, 0.75, step01(0.02, 0.12, z)) * mix(0.4, 1, step01(1.625, 1.54, y)), hd: Skin = [[B.head, 1]];
  part('face', () => {
    grow(face, [-0.09, 1.46, -0.02], [0.09, 1.66, 0.13], 0.0044, M.skin, rigid(B.head), { ao: shade(face) });
    if (fine) grow(hair, [-0.1, 1.55, -0.02], [0.1, 1.69, 0.13], 0.0044, M.hair, rigid(B.head), { ao: shade(hair), lip: 1.5 });
    both((s) => { // goggles: a leather cushion, a turned brass rim, a slightly domed lens
      const at: Vec3 = [s * GOGGLE[0], GOGGLE[1], GOGGLE[2]], ax: Vec3 = [s * GAZE[0], GAZE[1], GAZE[2]];
      b.lathe([[0.03, -0.016], [0.0355, -0.011], [0.0372, -0.004], [0.036, 0.004], [0.0325, 0.0085], [0.0312, 0.016]], at, ax, 34, M.glove, hd, { ao: (t) => 0.5 + 0.4 * t, sharp: -1 }); // cushion and leather cup
      b.lathe([[0.0305, 0.0145], [0.0325, 0.0155], [0.0332, 0.0175], [0.0325, 0.0195], [0.0312, 0.0205], [0.0312, 0.0225], [0.0322, 0.024], [0.0318, 0.0285], [0.0296, 0.0308], [0.0262, 0.0304], [0.0246, 0.0268]], at, ax, 44, M.brass, hd, { ao: () => 0.9, sharp: 0.55 });
      b.lathe([[0.0248, 0.0262], [0.019, 0.0288], [0.0125, 0.0304], [0.006, 0.0312], [0, 0.0314]], at, ax, 34, M.lens, hd, { ao: () => 0.9, sharp: -1 });
      if (fine) for (let i = 0; i < 3; i++) { const a = i * 2.094 + 0.5, u: Vec3 = norm([ax[2], 0, -ax[0]]), c = Math.cos(a) * 0.0325, q = Math.sin(a) * 0.0325; b.lathe([[0, 0.0275], [0.0018, 0.0268], [0.0026, 0.0245], [0.0026, 0.0205]].reverse() as Array<[number, number]>, [at[0] + u[0] * c, at[1] + q, at[2] + u[2] * c], ax, 8, M.brass, hd); }
      const band = curve([[s * 0.069, 1.572, 0.077], [s * 0.081, 1.575, 0.052], [s * 0.0885, 1.579, 0.016], [s * 0.0895, 1.582, -0.02]], 5);
      b.strap(band, band.map((q): Vec3 => norm([q[0], 0, q[2] * 0.9])), 0.0125, 0.0046, M.strap, rigid(B.head), { ao: 0.5 });
    });
    const bridge = curve([[-0.011, 1.576, 0.1], [-0.004, 1.5785, 0.1045], [0.004, 1.5785, 0.1045], [0.011, 1.576, 0.1]], 3);
    b.strap(bridge, bridge.map((): Vec3 => [0, 0.15, 1]), 0.0065, 0.0052, M.strap, rigid(B.head), { ao: 0.7 });
  });

  // legs
  part('trousers', () => grow(trousers, [-0.2, 0.18, -0.13], [0.2, 1.04, 0.13], 0.0084, M.trousers, legSkin, { lip: 1.45 }));
  if (fine) part('knees', () => grow(kneePatch, [-0.16, 0.41, 0], [0.16, 0.58, 0.1], 0.0055, M.trim, legSkin, { lip: 1.6 }));
  part('boots', () => {
    grow(local(bootBody), [-0.18, 0.02, -0.1], [0.18, 0.34, 0.21], 0.0068, M.boot, bootSkin, { lip: 1.4 });
    grow(local(bootCollar), [-0.19, 0.25, -0.11], [0.19, 0.335, 0.1], 0.005, M.strap, bootSkin, { lip: 1.5 });
    grow(local(sole), [-0.17, -0.004, -0.09], [0.17, 0.07, 0.21], 0.0058, M.sole, bootSkin, { lip: 1.6 });
    grow(local(jetBand), [-0.16, 0.05, -0.1], [0.16, 0.13, 0.12], 0.0048, M.brass, bootSkin, { lip: 1.6 });
    both((s) => {
      const foot: Skin = [[s > 0 ? B.footL : B.footR, 1]], X = s * LEG_X, back: Vec3 = [X, 0.128, -0.1];
      // a flask of fuel across the heel, and a pipe from it to each of the two jets
      b.lathe([[0, -0.0365], [0.0075, -0.036], [0.0135, -0.0325], [0.0155, -0.027], [0.0155, -0.0085], [0.017, -0.0075], [0.017, 0.0075], [0.0155, 0.0085], [0.0155, 0.027], [0.0135, 0.0325], [0.0075, 0.036], [0, 0.0365]], back, [1, 0, 0], 22, M.tin, foot, { sharp: 0.6 });
      b.lathe([[0.005, 0], [0.005, 0.007], [0.0078, 0.0075], [0.0078, 0.0125], [0, 0.0135]], add(back, [0, 0.0145, 0]), up, 12, M.brass, foot);
      both((q) => {
        const at: Vec3 = [X + q * 0.0585, 0.102, -0.05], ax: Vec3 = norm([q * 0.1, -0.95, -0.3]);
        b.tube(curve([add(back, [q * 0.034, 0, 0.002]), add(back, [q * 0.05, 0.004, 0.012]), add(at, [q * 0.001, 0.028, -0.004]), add(at, [0, 0.008, 0.002])], 5), () => 0.0044, 8, M.brass, () => foot);
        b.lathe([[0.0235, 0.064], [0.0245, 0.062], [0.0222, 0.052], [0.0165, 0.034], [0.0125, 0.023], [0.0152, 0.021], [0.0165, 0.018], [0.0165, 0.002], [0.0152, -0.002], [0.011, -0.0075], [0, -0.0085]].reverse() as Array<[number, number]>, at, ax, 22, M.brass, foot, { sharp: 0.7 });
        b.lathe([[0.0222, 0.0625], [0.0195, 0.05], [0.0145, 0.034], [0.0085, 0.022], [0, 0.02]], at, ax, 22, M.jet, foot, { ao: (t) => 1 - t });
      });
    });
  });
  // hands
  part('hands', () => {
    const cellG = 0.0047;
    both((s) => {
      const lo = (p: Vec3, q: Vec3): [Vec3, Vec3] => (s > 0 ? [p, q] : [[-q[0], p[1], p[2]], [-p[0], q[1], q[2]]]);
      const [p, q] = lo([0.42, 0.8, -0.06], [0.64, 1.04, 0.08]);
      grow(glove, p, q, cellG, M.glove, gloveSkin, { lip: 1.4 });
      if (fine) grow(gauntlet, p, q, cellG, M.strap, gloveSkin, { lip: 1.6 });
    });
  });

  // pack
  const pk = rigid(B.pack);
  part('pack', () => {
    grow(packMain, [-0.2, 0.94, -0.37], [0.2, 1.43, -0.12], 0.0084, M.canvas, pk);
    grow(packFlap, [-0.21, 1.16, -0.38], [0.21, 1.44, -0.12], 0.006, M.canvas, pk, { lip: 1.6, uv: () => [1, 0] });
    grow(packPocket, [-0.14, 0.98, -0.4], [0.14, 1.19, -0.29], 0.006, M.canvas, pk, { uv: () => [2, 0] });
    grow(sidePocket, [-0.23, 0.97, -0.33], [0.23, 1.17, -0.16], 0.006, M.canvas, pk, { uv: () => [2, 0] });
    grow(bedroll, [-0.23, 1.38, -0.335], [0.23, 1.56, -0.155], 0.006, M.roll, pk, { lip: 1.3 });
  });

  // leather: shoulder straps laid onto the coat, straps over flap and bedroll, buckles
  const lay = (f: Sdf, pts: Vec3[], lift: number, per = 8): { p: Vec3[]; n: Vec3[] } => { 
    const q = curve(pts, per).map((v) => onto(f, v, lift)), p = q.map((v) => v.p), n = q.map((v) => v.n), m = p.length;
    for (let k = 0; k < 10; k++) for (const a of [p, n]) { const c = a.map((v) => [...v] as Vec3); for (let i = 1; i < m - 1; i++) a[i] = mad(mul(c[i], 0.4), add(c[i - 1], c[i + 1]), 0.3); } // leather does not follow every fold
    for (let i = 0; i < m; i++) { n[i] = norm(n[i]); const gap = f(p[i][0], p[i][1], p[i][2]); if (gap < lift) p[i] = mad(p[i], n[i], lift - gap); }
    return { p, n };
  };
  const dressed: Sdf = (x, y, z) => coatOuter(x, y, z) - 0.0062 * step01(1.3, 1.34, y);
  const load: Sdf = (x, y, z) => Math.min(packMain(x, y, z), packFlap(x, y, z), packPocket(x, y, z));
  part('straps', () =>   both((s) => {
    const m = lay(dressed, [[s * 0.1, 1.365, -0.145], [s * 0.108, 1.39, -0.115], [s * 0.115, 1.42, -0.07], [s * 0.119, 1.43, 0.0], [s * 0.12, 1.4, 0.07], [s * 0.12, 1.33, 0.12], [s * 0.121, 1.23, 0.15], [s * 0.13, 1.13, 0.13], [s * 0.152, 1.06, 0.08], [s * 0.172, 1.04, 0.0], [s * 0.17, 1.03, -0.08]], 0.0036);
    m.p.unshift([s * 0.098, 1.325, -0.2], [s * 0.099, 1.352, -0.172]); m.n.unshift([0, 1, 0.1], [0, 1, 0.1]); // sewn into the pack
    b.strap(m.p, m.n, 0.021, 0.0085, M.strap, (x, y, z) => (z < -0.15 ? [[B.pack, 1]] : coatSkin(x, y, z)), { ao: 0.9 });
    const f = lay(load, [[s * 0.083, 1.412, -0.16], [s * 0.083, 1.43, -0.24], [s * 0.083, 1.38, -0.34], [s * 0.083, 1.28, -0.36], [s * 0.083, 1.2, -0.37], [s * 0.083, 1.12, -0.4], [s * 0.083, 1.06, -0.4]], 0.0045, 6);
    b.strap(f.p, f.n, 0.0145, 0.006, M.strap, pk, { ao: 0.9 });
    // roll straps: once round the bedroll and down to the pack
    const ring: Vec3[] = [], rn: Vec3[] = [];
    for (let i = 0; i <= 28; i++) { const a = -2.1 + (i / 28) * 4.2 + Math.PI / 2, c = Math.cos(a), si = Math.sin(a); ring.push([s * 0.115, ROLL[1] + si * 0.0635, ROLL[2] + c * 0.0635]); rn.push([0, si, c]); }
    b.strap(ring, rn, 0.0125, 0.0055, M.strap, pk, { ao: 0.95 });
    const buckle = (p: Vec3, n: Vec3, up: Vec3, w: number, h: number, sk: SkinFn): void => {
      const x = norm([n[1] * up[2] - n[2] * up[1], n[2] * up[0] - n[0] * up[2], n[0] * up[1] - n[1] * up[0]]), pt = (u: number, v: number): Vec3 => add(p, add(mul(x, u), mul(up, v)));
      const loop: Vec3[] = [];
      for (let i = 0; i <= 24; i++) { const a = (i / 24) * Math.PI * 2, c = Math.cos(a), q = Math.sin(a), k = 1 / Math.max(Math.abs(c), Math.abs(q)) ** 0.75; loop.push(pt(c * w * k, q * h * k)); }
      b.tube(loop, () => 0.0026, 7, M.brass, () => sk(p[0], p[1], p[2]), { caps: false });
      b.tube([pt(-w, 0), pt(w * 0.2, 0.002)], () => 0.0018, 6, M.brass, () => sk(p[0], p[1], p[2]));
    };
    if (fine) {
      const at = onto(load, [s * 0.083, 1.186, -0.4], 0.0095); buckle(at.p, at.n, [0, 1, 0], 0.0195, 0.0155, pk);
      const r = onto(dressed, [s * 0.1215, 1.22, 0.15], 0.0125); buckle(r.p, r.n, [0, 1, 0], 0.0265, 0.017, coatSkin);
      buckle([s * 0.115, ROLL[1] + 0.02, ROLL[2] - 0.0675], [0, 0.2, -0.98], [0, 1, 0], 0.017, 0.013, pk);
    }
    // the loose ends that flutter
    const o = (s > 0 ? B.strapL : B.strapR) as number, tail: Vec3[] = [], tn: Vec3[] = [];
    for (let i = 0; i <= 14; i++) { tail.push([s * 0.1, 0.99 - i * 0.0158, -0.336 - 0.002 * Math.sin(i)]); tn.push([0, 0, -1]); }
    b.strap(tail, tn, 0.0125, 0.0045, M.strap, (_x, y) => { const k = Math.max(0, Math.min(2.999, (0.99 - y) / 0.075)), i = Math.floor(k), f2 = step01(0.6, 1, k - i); return i < 2 ? [[o + i, 1 - f2], [o + i + 1, f2]] : [[o + 2, 1]]; });
    b.lathe([[0.0135, -0.006], [0.0135, 0.006]], tail[14], [1, 0, 0], 8, M.brass, [[o + 2, 1]]);
  }));
  // belt buckle, coat buttons, collar studs
  if (fine) part('brass', () => {
    const bb = onto(coatOuter, [-0.006, 0.983, 0.14], 0.0115), sk = (): Skin => [[B.pelvis, 0.8], [B.spine, 0.2]];
    const loop: Vec3[] = [];
    for (let i = 0; i <= 28; i++) { const a = (i / 28) * Math.PI * 2, c = Math.cos(a), q = Math.sin(a), k = 1 / Math.max(Math.abs(c), Math.abs(q)) ** 0.8; loop.push([bb.p[0] + c * 0.024 * k, bb.p[1] + q * 0.0225 * k, bb.p[2]]); }
    b.tube(loop, () => 0.0035, 8, M.brass, sk, { caps: false });
    b.tube([[bb.p[0] - 0.022, bb.p[1], bb.p[2]], [bb.p[0] + 0.02, bb.p[1], bb.p[2] + 0.002]], () => 0.0024, 7, M.brass, sk);
    for (const [x, y] of [[-0.004, 1.472], [-0.002, 1.425]]) {
      const q = onto(collarOuter, [x, y, 0.15], 0.0015);
      b.lathe([[0, 0.0046], [0.004, 0.0042], [0.0068, 0.0026], [0.0074, 0.0004], [0.0066, -0.002]].reverse() as Array<[number, number]>, q.p, q.n, 16, M.brass, collarSkin(q.p[0], q.p[1], q.p[2]));
    }
    for (const y of [1.355, 1.275, 1.19, 1.105, 1.04]) {
      const q = onto(coatOuter, [-0.006, y, 0.15], 0.0062);
      b.lathe([[0, 0.0052], [0.004, 0.005], [0.0085, 0.0032], [0.0102, 0.0008], [0.0098, -0.002], [0, -0.002]].reverse() as Array<[number, number]>, q.p, q.n, 18, M.brass, coatSkin(q.p[0], q.p[1], q.p[2]));
    }
  });

  // pole
  part('pole', () => {
  const pole = fine ? POLE : POLE.filter((_, i) => i % 3 === 0 || i === POLE.length - 1);
  b.tube(pole, (t) => mix(0.0098, 0.0042, t ** 0.8), 10, M.wood, (t) => poleSkin(t));
  for (const [y, r] of [[1.02, 0.0155], [1.28, 0.0155], [1.45, 0.0145]] as const) {
    const p = poleAt(y);
    b.lathe([[r - 0.004, -0.013], [r, -0.011], [r, 0.011], [r - 0.004, 0.013]], p, [0, 1, 0], 14, M.brass, [[B.pack, 1]]);
    b.lathe([[0.006, -0.03], [0.006, 0.03]], [p[0] - 0.016, p[1], p[2] + 0.016], [-0.7, 0, 0.7], 8, M.brass, [[B.pack, 1]]);
  }
  // the inner rod: hidden in the pole on the pack, slides out when the pole is a staff
  const rod: Skin = [[B.shaft, 1]], foot = POLE[0], along = norm(sub(poleAt(1.45), foot));
  b.tube([foot, mad(foot, along, 0.24), mad(foot, along, 0.468)], () => 0.0074, 10, M.brass, () => rod);
  b.lathe([[0, -0.03], [0.0035, -0.027], [0.0085, -0.006], [0.0118, 0], [0.0118, 0.012], [0.0098, 0.015]], foot, along, 14, M.brass, rod);
  b.lathe([[0.0098, -0.002], [0.0126, 0], [0.0126, 0.022], [0.0098, 0.026]], foot, along, 14, M.brass, [[B.staff, 1]]);
  b.lathe([[0.0035, -0.012], [0.0068, -0.01], [0.0068, 0.004], [0.0045, 0.009], [0, 0.01]], TIP, [0, -0.1, 1], 12, M.brass, [[B.pole + 3, 1]]);

  // lantern, hung from the tip
  const ln: Skin = [[B.lantern, 1]], T = TIP;
  const circle = (c: Vec3, r: number, ax: Vec3, bx: Vec3, n = 20): Vec3[] => Array.from({ length: n + 1 }, (_, i) => { const a = (i / n) * Math.PI * 2; return mad(mad(c, ax, Math.cos(a) * r), bx, Math.sin(a) * r); });
  b.tube(circle(add(T, [0, -0.014, 0]), 0.0135, [1, 0, 0], up), () => 0.002, 6, M.brass, () => ln, { caps: false });
  b.tube(circle(add(T, [0, -0.0345, 0]), 0.0095, [0, 0, 1], up), () => 0.0018, 6, M.brass, () => ln, { caps: false });
  const segs = 28;
  b.lathe([[0, -0.196], [0.005, -0.194], [0.0075, -0.186], [0.005, -0.18], [0.026, -0.178], [0.035, -0.173], [0.036, -0.164], [0.031, -0.159], [0, -0.158]], T, up, segs, M.brass, ln);
  b.lathe([[0, -0.079], [0.03, -0.079], [0.0385, -0.076], [0.0385, -0.071], [0.03, -0.0655], [0.019, -0.0585], [0.0135, -0.052], [0.0145, -0.0475], [0.009, -0.044], [0.005, -0.042], [0, -0.042]], T, up, segs, M.brass, ln);
  b.lathe([[0.02, -0.1585], [0.0305, -0.146], [0.0345, -0.129], [0.0345, -0.11], [0.0305, -0.092], [0.02, -0.0785]], T, up, segs, M.glass, ln, { sharp: -1 });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4, c = Math.cos(a), s = Math.sin(a), pt = (r: number, h: number): Vec3 => [T[0] + c * r, T[1] + h, T[2] + s * r];
    b.tube(curve([pt(0.031, -0.162), pt(0.0375, -0.14), pt(0.0392, -0.119), pt(0.0375, -0.098), pt(0.031, -0.076)], 4), () => 0.0019, 6, M.brass, () => ln);
  }
  b.tube(circle(add(T, [0, -0.119, 0]), 0.0395, [1, 0, 0], [0, 0, 1], 28), () => 0.0016, 6, M.brass, () => ln, { caps: false });

  });

  // spade on the right, mug on the left hip of the pack
  if (fine) part('tools', () => {
    const sp = (y: number, dx = 0, dz = 0): Vec3 => [-0.196 + dx, y, -0.292 + dz];
    b.tube([sp(1.0), sp(1.2), sp(1.44), sp(1.5)], () => 0.0105, 10, M.wood, () => [[B.pack, 1]]);
    b.tube(curve([sp(1.5, 0, -0.035), sp(1.512, 0, -0.02), sp(1.515), sp(1.512, 0, 0.02), sp(1.5, 0, 0.035)], 4), () => 0.0095, 9, M.wood, () => [[B.pack, 1]]);
    const blade: Sdf = (x, y, z) => {
      const u = x + 0.2, v = y - 0.925, w = 0.056 - 0.02 * step01(0.0, -0.085, v) ** 2, bend = z + 0.296 - 2.4 * u * u - 0.02 * step01(-0.02, -0.1, v);
      const shape = smax(Math.max(Math.abs(u) - w, v - 0.062), -v - 0.098 + 9 * u * u, 0.02);
      return smin(smax(shape, Math.abs(bend) - 0.0026, 0.002), Math.max(Math.abs(Math.abs(u) - 0.034) - 0.0022, Math.abs(v - 0.02) - 0.05, Math.abs(bend + 0.003) - 0.004), 0.004);
    };
    grow(blade, [-0.27, 0.8, -0.34], [-0.13, 1.0, -0.24], 0.0042, M.tin, pk, { lip: 1.8, ao: () => 0.9 });
    b.lathe([[0.0135, -0.03], [0.0165, -0.028], [0.0135, 0.03]], sp(1.02), up, 12, M.tin, [[B.pack, 1]]);
    const mg = J[B.mug], ms: Skin = [[B.mug, 1]], c: Vec3 = [mg[0] - 0.008, mg[1] - 0.062, mg[2]], ax: Vec3 = norm([0.12, 0.25, 0.96]);
    b.lathe([[0, -0.036], [0.032, -0.036], [0.035, -0.033], [0.0365, 0.034], [0.0385, 0.037], [0.0375, 0.039], [0.0345, 0.036], [0.0325, -0.03], [0, -0.031]], c, ax, 24, M.tin, ms);
    b.tube(curve([add(c, [0.012, 0.036, -0.018]), add(c, [0.012, 0.062, -0.012]), add(c, [0.008, 0.066, 0.008]), add(c, [0.002, 0.037, 0.022])], 5), () => 0.0032, 7, M.tin, () => ms);
  });
  coarse = 1;
  return b.bake();
}
