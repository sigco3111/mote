/**
 * The villagers' skeleton. A pose is a short list of numbers (angles in radians, metres of the pattern), so poses can be mixed and
 * smoothed like plain numbers; solve() turns one into bone matrices. Pattern space: feet at y = 0, y up, +z ahead, +x = the left side.
 * Nothing in here allocates: a whole village is solved in a fraction of a millisecond.
 */
import type { Vec3 } from '../math';

export const COLS = 8; // columns of a skirt, apron or shirt tail
export const B = {
  pelvis: 0, spine: 1, chest: 2, neck: 3, head: 4, armL: 5, elbL: 6, foreL: 7, handL: 8, armR: 9, elbR: 10, foreR: 11, handR: 12,
  thighL: 13, kneeL: 14, shinL: 15, footL: 16, thighR: 17, kneeR: 18, shinR: 19, footR: 20, skirt: 21, hem: 21 + COLS,
} as const;
export const BONES = B.hem + COLS;
export const TILT = 0.698; // the pattern's arms stand this far off the body
const ST = Math.sin(TILT), CT = Math.cos(TILT);

export const MAN = 0, WOMAN = 1, CHILD = 2;
/** Key heights of a grown-up; every pattern is drawn with these numbers and mapped to the other builds. */
const ADULT = [0, 0.105, 0.475, 0.875, 0.925, 1.03, 1.165, 1.34, 1.385, 1.465, 1.7];
const KID = [0, 0.078, 0.292, 0.522, 0.556, 0.628, 0.716, 0.824, 0.852, 0.9, 1.1];
export interface Build { kind: number; J: Float64Array; r: number; arm: number; head: number; up: number; fore: number; shoulder: Vec3; leg: number; thigh: number; shin: number; y(adult: number): number }

function build(kind: number): Build {
  const kid = kind === CHILD, r = kid ? 0.7 : kind === WOMAN ? 0.93 : 1, arm = kid ? 0.625 : kind === WOMAN ? 0.95 : 1.02;
  const y = (a: number): number => { if (!kid) return a; let i = 0; while (i < ADULT.length - 2 && a > ADULT[i + 1]) i++; return KID[i] + ((KID[i + 1] - KID[i]) * (a - ADULT[i])) / (ADULT[i + 1] - ADULT[i]); };
  const sx = kid ? 0.106 : kind === WOMAN ? 0.143 : 0.17, lx = kid ? 0.062 : 0.09, up = 0.252 * arm, fore = 0.232 * arm, sh: Vec3 = [sx, y(1.34), -0.005];
  const J = new Float64Array(BONES * 3), set = (b: number, x: number, h: number, z: number): void => { J[b * 3] = x; J[b * 3 + 1] = h; J[b * 3 + 2] = z; };
  set(B.pelvis, 0, y(0.925), 0); set(B.spine, 0, y(1.03), -0.004); set(B.chest, 0, y(1.165), -0.006); set(B.neck, 0, y(1.385), -0.01); set(B.head, 0, y(1.465), 0);
  for (const [b, s] of [[B.armL, 1], [B.armR, -1]] as const) {
    const at = (t: number): [number, number, number] => [s * (sx + ST * t), sh[1] - CT * t, sh[2]];
    set(b, ...at(0)); set(b + 1, ...at(up)); set(b + 2, ...at(up)); set(b + 3, ...at(up + fore));
  }
  for (const [b, s] of [[B.thighL, 1], [B.thighR, -1]] as const) { set(b, s * lx, y(0.875), 0); set(b + 1, s * lx, y(0.475), 0.006); set(b + 2, s * lx, y(0.475), 0.006); set(b + 3, s * lx, y(0.105), -0.004); }
  for (let c = 0; c < COLS; c++) { const a = (c / COLS) * Math.PI * 2; set(B.skirt + c, Math.sin(a) * 0.12 * r, y(0.955), Math.cos(a) * 0.1 * r); set(B.hem + c, Math.sin(a) * 0.265 * r, y(0.53), Math.cos(a) * 0.245 * r); }
  const d = (a: number, b: number): number => Math.hypot(J[a * 3] - J[b * 3], J[a * 3 + 1] - J[b * 3 + 1], J[a * 3 + 2] - J[b * 3 + 2]);
  return { kind, J, r, arm, head: kid ? 0.93 : kind === WOMAN ? 1.0 : 1.05, up, fore, shoulder: sh, leg: lx, thigh: d(B.thighL, B.shinL), shin: d(B.shinL, B.footL), y };
}
export const BUILDS: Build[] = [build(MAN), build(WOMAN), build(CHILD)];

/** Where each number of a pose lives. Arms: forward, outward, turn, elbow, wrist, palm. Legs (used where `free` > 0): forward, outward, knee, foot. */
export const P = { hx: 0, hy: 1, hz: 2, px: 3, py: 4, pz: 5, sx: 6, sy: 7, sz: 8, cx: 9, cy: 10, cz: 11, nx: 12, ny: 13, nz: 14, aL: 15, aR: 21, lL: 27, lR: 31, free: 35, slope: 36, len: 37 } as const;
export type Pose = Float32Array;
export const newPose = (): Pose => { const p = new Float32Array(P.len); stand(p); return p; };
export function stand(p: Pose): void {
  p.fill(0);
  for (const a of [P.aL, P.aR]) { p[a] = 0.04; p[a + 1] = 0.16; p[a + 2] = 0.2; p[a + 3] = 0.28; }
}

/** What solve() needs besides the pose. Feet and hands are given in pattern space. */
export interface Targets {
  foot: Float64Array; // per foot: x, y, z of the ankle's rest point on the sole, pitch
  hand: Float64Array; // per hand: x, y, z, weight
  slopeX: number; slopeZ: number; // height of the ground per metre to the left / ahead
  sway: Float64Array; // per skirt column: extra swing outwards, rad
}
export const newTargets = (): Targets => ({ foot: new Float64Array(8), hand: new Float64Array(8), slopeX: 0, slopeZ: 0, sway: new Float64Array(COLS) });

export const M = new Float64Array(BONES * 9); // rotation (row major) of every bone, pattern space
export const Q = new Float64Array(BONES * 3); // position of every joint

/** M[o] = M[a] * Ry * Rx * Rz */
function turn(o: number, a: number, x: number, y: number, z: number): void {
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z);
  const r00 = cy * cz + sy * sx * sz, r01 = -cy * sz + sy * sx * cz, r02 = sy * cx, r10 = cx * sz, r11 = cx * cz, r12 = -sx, r20 = -sy * cz + cy * sx * sz, r21 = sy * sz + cy * sx * cz, r22 = cy * cx;
  times(o * 9, a * 9, r00, r01, r02, r10, r11, r12, r20, r21, r22);
}
function times(o: number, a: number, r00: number, r01: number, r02: number, r10: number, r11: number, r12: number, r20: number, r21: number, r22: number): void {
  for (let i = 0; i < 9; i += 3) {
    const x = M[a + i], y = M[a + i + 1], z = M[a + i + 2];
    M[o + i] = x * r00 + y * r10 + z * r20; M[o + i + 1] = x * r01 + y * r11 + z * r21; M[o + i + 2] = x * r02 + y * r12 + z * r22;
  }
}
/** Joint b hangs on bone a. */
function place(J: Float64Array, b: number, a: number): void {
  const m = a * 9, x = J[b * 3] - J[a * 3], y = J[b * 3 + 1] - J[a * 3 + 1], z = J[b * 3 + 2] - J[a * 3 + 2];
  Q[b * 3] = Q[a * 3] + M[m] * x + M[m + 1] * y + M[m + 2] * z; Q[b * 3 + 1] = Q[a * 3 + 1] + M[m + 3] * x + M[m + 4] * y + M[m + 5] * z; Q[b * 3 + 2] = Q[a * 3 + 2] + M[m + 6] * x + M[m + 7] * y + M[m + 8] * z;
}
/** Rotation with columns x = y x z, y, z from a limb pointing along -y and a rough z. */
function frame(o: number, yx: number, yy: number, yz: number, zx: number, zy: number, zz: number): void {
  const d = zx * yx + zy * yy + zz * yz; zx -= yx * d; zy -= yy * d; zz -= yz * d;
  const l = 1 / (Math.sqrt(zx * zx + zy * zy + zz * zz) || 1); zx *= l; zy *= l; zz *= l;
  const m = o * 9;
  M[m] = yy * zz - yz * zy; M[m + 1] = yx; M[m + 2] = zx; M[m + 3] = yz * zx - yx * zz; M[m + 4] = yy; M[m + 5] = zy; M[m + 6] = yx * zy - yy * zx; M[m + 7] = yz; M[m + 8] = zz;
}
/** Halfway bone for elbows and knees, so that they keep their volume. */
function half(o: number, a: number, b: number): void {
  const i = a * 9, j = b * 9;
  const yx = M[i + 1] + M[j + 1], yy = M[i + 4] + M[j + 4], yz = M[i + 7] + M[j + 7], l = 1 / (Math.sqrt(yx * yx + yy * yy + yz * yz) || 1);
  frame(o, yx * l, yy * l, yz * l, M[i + 2] + M[j + 2], M[i + 5] + M[j + 5], M[i + 8] + M[j + 8]);
}
const el = [0, 0, 0]; // middle joint found by bend()
/** Two links from a to t (moved into reach): the middle joint, bulging towards the pole. */
function bend(ax: number, ay: number, az: number, t: number[], l1: number, l2: number, px: number, py: number, pz: number): void {
  let dx = t[0] - ax, dy = t[1] - ay, dz = t[2] - az, d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
  const max = (l1 + l2) * 0.9985, min = Math.abs(l1 - l2) + 0.04; dx /= d; dy /= d; dz /= d; d = d > max ? max : d < min ? min : d;
  t[0] = ax + dx * d; t[1] = ay + dy * d; t[2] = az + dz * d;
  const c = (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), s = Math.sqrt(Math.max(0, 1 - c * c)), k = px * dx + py * dy + pz * dz; px -= dx * k; py -= dy * k; pz -= dz * k;
  const l = 1 / (Math.sqrt(px * px + py * py + pz * pz) || 1);
  el[0] = ax + (dx * c + px * l * s) * l1; el[1] = ay + (dy * c + py * l * s) * l1; el[2] = az + (dz * c + pz * l * s) * l1;
}
const end = [0, 0, 0];
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Pose -> M, Q. */
export function solve(g: Build, p: Pose, t: Targets): void {
  const J = g.J, slope = p[P.slope];
  // pelvis: height above the ground, own turn, leaning with the ground where the pose lies or kneels on it
  M[0] = 1; M[1] = 0; M[2] = 0; M[3] = 0; M[4] = 1; M[5] = 0; M[6] = 0; M[7] = 0; M[8] = 1;
  if (slope > 0.001) { const l = 1 / Math.sqrt(1 + (t.slopeX * t.slopeX + t.slopeZ * t.slopeZ) * slope * slope); frame(0, -t.slopeX * slope * l, l, -t.slopeZ * slope * l, 0, 0, 1); }
  const hx = p[P.hx], hy = J[1] + p[P.hy], hz = p[P.hz];
  Q[0] = M[0] * hx + M[1] * hy + M[2] * hz; Q[1] = M[3] * hx + M[4] * hy + M[5] * hz; Q[2] = M[6] * hx + M[7] * hy + M[8] * hz;
  turn(0, 0, p[P.px], p[P.py], p[P.pz]);
  place(J, 1, 0); turn(1, 0, p[P.sx], p[P.sy], p[P.sz]); place(J, 2, 1); turn(2, 1, p[P.cx], p[P.cy], p[P.cz]);
  place(J, 3, 2); turn(3, 2, p[P.nx] * 0.4, p[P.ny] * 0.42, p[P.nz] * 0.4); place(J, 4, 3); turn(4, 3, p[P.nx] * 0.6, p[P.ny] * 0.58, p[P.nz] * 0.6);

  for (let i = 0; i < 2; i++) {
    const s = i ? -1 : 1, a = i ? P.aR : P.aL, b = i ? B.armR : B.armL, w = t.hand[i * 4 + 3];
    place(J, b, 2);
    // Rz(side * out) * Rx(-forward) * Ry(turn): the hanging arm raised ahead, then away from the body
    const cz = Math.cos(s * p[a + 1]), sz = Math.sin(s * p[a + 1]), cx = Math.cos(-p[a]), sx = Math.sin(-p[a]), cy = Math.cos(-s * p[a + 2]), sy = Math.sin(-s * p[a + 2]);
    times(b * 9, 18, cz * cy - sz * sx * sy, -sz * cx, cz * sy + sz * sx * cy, sz * cy + cz * sx * sy, cz * cx, sz * sy - cz * sx * cy, -cx * sy, sx, cx * cy);
    turn(b + 2, b, -p[a + 3], 0, 0);
    let m = b * 9; const bx = b * 3, S0 = Q[bx], S1 = Q[bx + 1], S2 = Q[bx + 2];
    let e0 = S0 - M[m + 1] * g.up, e1 = S1 - M[m + 4] * g.up, e2 = S2 - M[m + 7] * g.up;
    m = (b + 2) * 9; let h0 = e0 - M[m + 1] * g.fore, h1 = e1 - M[m + 4] * g.fore, h2 = e2 - M[m + 7] * g.fore;
    if (w > 0.003) { // the hand has somewhere to be
      end[0] = lerp(h0, t.hand[i * 4], w); end[1] = lerp(h1, t.hand[i * 4 + 1], w); end[2] = lerp(h2, t.hand[i * 4 + 2], w);
      const q0 = e0 - (S0 + h0) / 2, q1 = e1 - (S1 + h1) / 2, q2 = e2 - (S2 + h2) / 2; // keep the elbow where the pose had it, and rather low
      bend(S0, S1, S2, end, g.up, g.fore, q0 * 6 + s * 0.35 * w, q1 * 6 - 0.75 * w, q2 * 6 - 0.25 * w);
      e0 = el[0]; e1 = el[1]; e2 = el[2]; h0 = end[0]; h1 = end[1]; h2 = end[2];
      const u = 1 / g.up, f = 1 / g.fore, ux = (S0 - e0) * u, uy = (S1 - e1) * u, uz = (S2 - e2) * u, fx = (e0 - h0) * f, fy = (e1 - h1) * f, fz = (e2 - h2) * f;
      frame(b, ux, uy, uz, -fx, -fy, -fz); m = (b + 2) * 9; frame(b + 2, fx, fy, fz, M[b * 9 + 2] + ux, M[b * 9 + 5] + uy, M[b * 9 + 8] + uz);
    }
    Q[bx + 3] = Q[bx + 6] = e0; Q[bx + 4] = Q[bx + 7] = e1; Q[bx + 5] = Q[bx + 8] = e2; Q[bx + 9] = h0; Q[bx + 10] = h1; Q[bx + 11] = h2;
    half(b + 1, b, b + 2); turn(b + 3, b + 2, -p[a + 4], 0, s * p[a + 5]);
    for (let k = 0; k < 4; k++) times((b + k) * 9, (b + k) * 9, CT, s * ST, 0, -s * ST, CT, 0, 0, 0, 1); // back to the pattern's raised arm
  }

  const free = p[P.free];
  for (let i = 0; i < 2; i++) {
    const s = i ? -1 : 1, b = i ? B.thighR : B.thighL, l = i ? P.lR : P.lL, bx = b * 3; place(J, b, 0);
    const H0 = Q[bx], H1 = Q[bx + 1], H2 = Q[bx + 2], ankle = J[b * 3 + 10];
    // on its foot: sole on the ground at the given spot, rolled over heel or ball
    let a0 = 0, a1 = 0, a2 = 0, k0 = 0, k1 = 0, k2 = 0; const pitch = t.foot[i * 4 + 3], fx = t.foot[i * 4], fz = t.foot[i * 4 + 2], cp = Math.cos(pitch), sp = Math.sin(pitch), piv = pitch > 0 ? 0.095 * g.r : -0.055 * g.r;
    if (free < 0.999) { a0 = fx; a1 = t.foot[i * 4 + 1] + ankle * cp + piv * sp; a2 = fz + piv + ankle * sp - piv * cp; }
    if (free > 0.001) { // hanging, sitting, kneeling, lying: angles against the pelvis
      const cz = Math.cos(s * p[l + 1]), sz = Math.sin(s * p[l + 1]), cx = Math.cos(-p[l]), sx = Math.sin(-p[l]);
      times(b * 9, 0, cz, -sz * cx, sz * sx, sz, cz * cx, -cz * sx, 0, sx, cx); turn(b + 2, b, p[l + 2], 0, 0);
      const m = b * 9, n = (b + 2) * 9; k0 = H0 - M[m + 1] * g.thigh; k1 = H1 - M[m + 4] * g.thigh; k2 = H2 - M[m + 7] * g.thigh;
      const e0 = k0 - M[n + 1] * g.shin, e1 = k1 - M[n + 4] * g.shin, e2 = k2 - M[n + 7] * g.shin;
      a0 = lerp(a0, e0, free); a1 = lerp(a1, e1, free); a2 = lerp(a2, e2, free);
    }
    end[0] = a0; end[1] = a1; end[2] = a2;
    const px = lerp(M[2] + s * 0.16, (k0 - (H0 + a0) / 2) * 12 + M[2] * 0.02, free), py = lerp(M[5], (k1 - (H1 + a1) / 2) * 12 + M[5] * 0.02, free), pz = lerp(M[8], (k2 - (H2 + a2) / 2) * 12 + M[8] * 0.02, free);
    bend(H0, H1, H2, end, g.thigh, g.shin, px, py, pz);
    const u = 1 / g.thigh, f = 1 / g.shin, ux = (H0 - el[0]) * u, uy = (H1 - el[1]) * u, uz = (H2 - el[2]) * u, vx = (el[0] - end[0]) * f, vy = (el[1] - end[1]) * f, vz = (el[2] - end[2]) * f;
    frame(b, ux, uy, uz, px, py, pz); frame(b + 2, vx, vy, vz, px, py, pz); half(b + 1, b, b + 2);
    Q[bx + 3] = Q[bx + 6] = el[0]; Q[bx + 4] = Q[bx + 7] = el[1]; Q[bx + 5] = Q[bx + 8] = el[2]; Q[bx + 9] = end[0]; Q[bx + 10] = end[1]; Q[bx + 11] = end[2];
    // foot: flat on the slope and rolled, or following the shin
    const o = (b + 3) * 9;
    if (free > 0.5) turn(b + 3, b + 2, p[l + 3], 0, 0);
    else {
      const nl = 1 / Math.sqrt(1 + t.slopeX * t.slopeX + t.slopeZ * t.slopeZ), out = s * 0.14, zx = Math.sin(out), zz = Math.cos(out); frame(b + 3, -t.slopeX * nl, nl, -t.slopeZ * nl, zx, 0, zz);
      times(o, o, 1, 0, 0, 0, cp, -sp, 0, sp, cp);
    }
  }

  // Skirt columns, two links each: the upper one rides on the thighs, the lower one hangs from there and gives way to the shins; when the
  // body goes down the cloth piles up instead of piercing the ground.
  const down = Math.max(0.3, Math.min(1, (Q[1] - 0.02) / (J[1] - 0.02))), tight = Math.min(1, slope * 1.2 + (free > 0.5 ? 0 : 1)), lift = lerp(1, down, tight), wide = 1 + 0.42 * (1 - lift);
  for (let c = 0; c < COLS; c++) {
    const b = B.skirt + c, h = B.hem + c, an = (c / COLS) * Math.PI * 2, cx = Math.sin(an), cz = Math.cos(an); place(J, b, 0);
    const wx = M[0] * cx + M[2] * cz, wy = M[3] * cx + M[5] * cz, wz = M[6] * cx + M[8] * cz; // outwards, and how far knees and feet reach that way
    let knee = -1, kneeD = 1, foot = -1, footD = 1, footY = 0;
    for (let i = 0; i < 2; i++) {
      const k = (i ? B.shinR : B.shinL) * 3, f = (i ? B.footR : B.footL) * 3, o = (i ? B.thighR : B.thighL) * 3;
      const ko = (Q[k] - Q[o]) * wx + (Q[k + 1] - Q[o + 1]) * wy + (Q[k + 2] - Q[o + 2]) * wz, kd = -((Q[k] - Q[o]) * M[1] + (Q[k + 1] - Q[o + 1]) * M[4] + (Q[k + 2] - Q[o + 2]) * M[7]), fo = (Q[f] - Q[o]) * wx + (Q[f + 1] - Q[o + 1]) * wy + (Q[f + 2] - Q[o + 2]) * wz, fd = -((Q[f] - Q[o]) * M[1] + (Q[f + 1] - Q[o + 1]) * M[4] + (Q[f + 2] - Q[o + 2]) * M[7]);
      // only the cloth right in front of a leg is pushed all the way, beside it less and less
      const kl = Math.sqrt((Q[k] - Q[o]) ** 2 + (Q[k + 1] - Q[o + 1]) ** 2 + (Q[k + 2] - Q[o + 2]) ** 2 - kd * kd), fl = Math.sqrt(Math.max(0, (Q[f] - Q[o]) ** 2 + (Q[f + 1] - Q[o + 1]) ** 2 + (Q[f + 2] - Q[o + 2]) ** 2 - fd * fd)), kc = ko / (kl || 1), fc = fo / (fl || 1), k2 = ko * (ko > 0 ? 0.36 + 0.64 * kc * kc : 1), f2 = fo * (fo > 0 ? 0.42 + 0.58 * fc * fc : 1);
      if (k2 > knee) { knee = k2; kneeD = kd; } if (f2 > foot) { foot = f2; footD = fd; footY = Q[f + 1]; }
    }
    const over = free > 0.5 ? Math.min(1, Math.max(0, knee / 0.3)) ** 2 : 0; // sitting: cloth lies over the thighs, up to the knees if they are drawn up
    const a = Math.min(over ? 2.1 : 1.5, Math.max(0, Math.atan2(knee - 0.035 + (g.kind === CHILD ? 0.13 * Math.max(0, Math.min(1, (knee - 0.07) / 0.18)) : 0), lerp(Math.max(0.1, kneeD), kneeD, over)) - 0.3 * over) * (g.kind === WOMAN || free > 0.5 ? 1 : g.kind === MAN ? 0.8 : 1.06) + t.sway[c]); swing(b, 0, cz, -cx, a, wide, lift);
    // lower link: from where the upper one ends towards straight down, unless a foot is further out
    place(J, h, b); const out = (Q[h * 3] - Q[b * 3]) * wx + (Q[h * 3 + 1] - Q[b * 3 + 1]) * wy + (Q[h * 3 + 2] - Q[b * 3 + 2]) * wz, deep = Math.max(0.16, lerp(footD - 0.36 * lift, Q[h * 3 + 1] - footY, over));
    const e = Math.max(-0.12, Math.min(1.3, Math.atan2(foot * 0.8 - (out - 0.13), deep))), l = Math.max(e, lerp(a * 0.12, -0.1, over) + t.sway[c] * 1.5);
    if (lift < 0.97) { // near the ground every fold is as short as it has to be, and no shorter: first at full length, then what fits above the grass
      swing(b, 0, cz, -cx, a, 1, 1); place(J, h, b); swing(h, 0, cz, -cx, Math.min(1.4, l), 1, 1); const y0 = Q[b * 3 + 1], y1 = Q[h * 3 + 1], hang = Math.max(0.05, M[h * 9 + 4] * J[h * 3 + 1] * 0.86 - (M[h * 9 + 3] * cx + M[h * 9 + 5] * cz) * 0.07);
      const lc = y0 > y1 ? lerp(1, Math.max(0.3, Math.min(1, (y0 - 0.015) / (y0 - y1 + hang))), tight) : 1; swing(b, 0, cz, -cx, a, 1 + 0.42 * (1 - lc), lc); place(J, h, b);
      const lh = lerp(1, Math.max(0.22, Math.min(1, (Q[h * 3 + 1] - 0.015) / hang)), tight); swing(h, 0, cz, -cx, Math.min(1.4, l), 1 + 0.42 * (1 - Math.max(lc, lh)), lh); continue;
    }
    swing(h, 0, cz, -cx, Math.min(1.4, l), wide, lift * (free > 0.5 ? 1 : 1 + 0.55 * (1 - Math.cos(a)))); // cloth slides over a raised knee and still hangs down to the ground
  }
}
/** Bone o = bone a, tilted by an angle about the horizontal axis (kx, 0, kz) and squeezed along its length. */
function swing(o: number, a: number, kx: number, kz: number, angle: number, wide: number, lift: number): void {
  const c = Math.cos(angle), s = -Math.sin(angle), C = 1 - c;
  times(o * 9, a * 9, (c + kx * kx * C) * wide, -kz * s * lift, kx * kz * C * wide, kz * s * wide, c * lift, -kx * s * wide, kx * kz * C * wide, kx * s * lift, (c + kz * kz * C) * wide);
}

/** M, Q -> rows of (pattern -> world) for one figure: basis = columns left, up, ahead (row major), at = feet, s = size. */
export function emit(out: Float32Array, o: number, g: Build, basis: ArrayLike<number>, at: ArrayLike<number>, s: number): void {
  const J = g.J, a = basis;
  for (let b = 0; b < BONES; b++) {
    const m = b * 9, j = b * 3, jx = J[j], jy = J[j + 1], jz = J[j + 2];
    const tx = Q[j] - (M[m] * jx + M[m + 1] * jy + M[m + 2] * jz), ty = Q[j + 1] - (M[m + 3] * jx + M[m + 4] * jy + M[m + 5] * jz), tz = Q[j + 2] - (M[m + 6] * jx + M[m + 7] * jy + M[m + 8] * jz);
    for (let r = 0; r < 3; r++, o += 4) {
      const x = a[r * 3] * s, y = a[r * 3 + 1] * s, z = a[r * 3 + 2] * s;
      out[o] = x * M[m] + y * M[m + 3] + z * M[m + 6]; out[o + 1] = x * M[m + 1] + y * M[m + 4] + z * M[m + 7]; out[o + 2] = x * M[m + 2] + y * M[m + 5] + z * M[m + 8]; out[o + 3] = at[r] + x * tx + y * ty + z * tz;
    }
  }
}
/** A joint in the world. */
export function jointAt(b: number, basis: ArrayLike<number>, at: ArrayLike<number>, s: number): Vec3 {
  const x = Q[b * 3] * s, y = Q[b * 3 + 1] * s, z = Q[b * 3 + 2] * s;
  return [at[0] + basis[0] * x + basis[1] * y + basis[2] * z, at[1] + basis[3] * x + basis[4] * y + basis[5] * z, at[2] + basis[6] * x + basis[7] * y + basis[8] * z];
}
