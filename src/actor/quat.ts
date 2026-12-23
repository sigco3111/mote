/** Quaternions [x,y,z,w], unconditionally stable springs and the small scalar helpers the rig is written in. */
import { cross, dot, len, type Vec3 } from '../math';

export type Quat = [number, number, number, number];

export const qid = (): Quat => [0, 0, 0, 1];
export const qmul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const qconj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
export const qrot = (q: Quat, v: Vec3): Vec3 => {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
};
export const qx = (a: number): Quat => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
export const qy = (a: number): Quat => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
export const qz = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];
export const qaxis = (k: Vec3, a: number): Quat => {
  const s = Math.sin(a / 2);
  return [k[0] * s, k[1] * s, k[2] * s, Math.cos(a / 2)];
};
export const qnorm = (q: Quat): Quat => {
  const l = 1 / (Math.hypot(q[0], q[1], q[2], q[3]) || 1);
  return [q[0] * l, q[1] * l, q[2] * l, q[3] * l];
};
export function qslerp(a: Quat, b: Quat, t: number): Quat {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3], s = 1;
  if (d < 0) { d = -d; s = -1; }
  let u = 1 - t, v = t;
  if (d < 0.9995) {
    const w = Math.acos(d), k = 1 / Math.sin(w);
    u = Math.sin(u * w) * k; v = Math.sin(v * w) * k;
  }
  v *= s;
  return qnorm([a[0] * u + b[0] * v, a[1] * u + b[1] * v, a[2] * u + b[2] * v, a[3] * u + b[3] * v]);
}
/** Rotation whose matrix has the orthonormal columns x, y, z. */
export function qbasis(x: Vec3, y: Vec3, z: Vec3): Quat {
  const t = x[0] + y[1] + z[2];
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    return [(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4];
  }
  if (x[0] > y[1] && x[0] > z[2]) {
    const s = Math.sqrt(1 + x[0] - y[1] - z[2]) * 2;
    return [s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s];
  }
  if (y[1] > z[2]) {
    const s = Math.sqrt(1 + y[1] - x[0] - z[2]) * 2;
    return [(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s];
  }
  const s = Math.sqrt(1 + z[2] - x[0] - y[1]) * 2;
  return [(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s];
}
/** Shortest rotation taking unit vector a to unit vector b. */
export function qarc(a: Vec3, b: Vec3): Quat {
  const d = dot(a, b);
  if (d < -0.99999) {
    const k: Vec3 = Math.abs(a[0]) < 0.8 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0]), l = 1 / len(k);
    return [k[0] * l, k[1] * l, k[2] * l, 0];
  }
  const c = cross(a, b);
  return qnorm([c[0], c[1], c[2], 1 + d]);
}

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const sat = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
/** Smoothstep that also accepts a > b. */
export const ramp = (a: number, b: number, x: number): number => {
  const t = sat((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** Exponential approach, independent of the frame rate. */
export const damp = (x: number, target: number, rate: number, dt: number): number => target + (x - target) * Math.exp(-rate * dt);
export const damp3 = (x: Vec3, t: Vec3, rate: number, dt: number): Vec3 => {
  const k = Math.exp(-rate * dt);
  return [t[0] + (x[0] - t[0]) * k, t[1] + (x[1] - t[1]) * k, t[2] + (x[2] - t[2]) * k];
};
/** Wrap to -PI..PI. */
export const wrap = (a: number): number => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));

/** Damped spring on one number, implicit Euler: stable for any dt. omega = rad/s, zeta 1 = no overshoot. */
export class Spring {
  v = 0;
  constructor(public x = 0) {}
  step(target: number, omega: number, zeta: number, dt: number): number {
    const f = 1 + 2 * dt * zeta * omega, oo = omega * omega, h = dt * oo, hh = dt * h, k = 1 / (f + hh);
    const x = (f * this.x + dt * this.v + hh * target) * k;
    this.v = (this.v + h * (target - this.x)) * k;
    this.x = x;
    return x;
  }
  set(x: number): void { this.x = x; this.v = 0; }
}
export class Spring3 {
  v: Vec3 = [0, 0, 0];
  constructor(public x: Vec3 = [0, 0, 0]) {}
  step(target: Vec3, omega: number, zeta: number, dt: number): Vec3 {
    const f = 1 + 2 * dt * zeta * omega, oo = omega * omega, h = dt * oo, hh = dt * h, k = 1 / (f + hh);
    const x: Vec3 = [0, 0, 0], v: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      x[i] = (f * this.x[i] + dt * this.v[i] + hh * target[i]) * k;
      v[i] = (this.v[i] + h * (target[i] - this.x[i])) * k;
    }
    this.v = v;
    return (this.x = x);
  }
  set(x: Vec3): void { this.x = [...x]; this.v = [0, 0, 0]; }
}

/** Smooth 1D noise, -1..1, for shake, flicker and idle drift. */
export function wobble(t: number, seed: number): number {
  const i = Math.floor(t), f = t - i, u = f * f * f * (f * (f * 6 - 15) + 10);
  const h = (n: number): number => { const s = Math.sin((n + seed * 57.31) * 127.1) * 43758.5453; return (s - Math.floor(s)) * 2 - 1; };
  return h(i) * (1 - u) + h(i + 1) * u;
}
