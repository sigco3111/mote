/**
 * Clothes grown from formulas: a small signed-distance kit and a sparse surface-nets mesher.
 * The mesher only looks at cells near the surface (octree descent), then slides every vertex exactly onto the surface, so a coat with
 * 40 000 vertices takes a few dozen milliseconds and has no stair steps.
 */
import type { Vec3 } from '../math';

export type Sdf = (x: number, y: number, z: number) => number;

export const smin = (a: number, b: number, k: number): number => {
  const h = k - Math.abs(a - b);
  return h > 0 ? (a < b ? a : b) - (h * h) / (4 * k) : a < b ? a : b;
};
export const smax = (a: number, b: number, k: number): number => {
  const h = k - Math.abs(a - b);
  return h > 0 ? (a > b ? a : b) + (h * h) / (4 * k) : a > b ? a : b;
};
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
export const step01 = (a: number, b: number, x: number): number => {
  let t = (x - a) / (b - a);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};
export const bell = (x: number, c: number, w: number): number => { const t = (x - c) / w; return Math.exp(-t * t); };

export const ellipsoid = (cx: number, cy: number, cz: number, rx: number, ry: number, rz: number): Sdf => (x, y, z) => {
  const a = (x - cx) / rx, b = (y - cy) / ry, c = (z - cz) / rz, k0 = Math.sqrt(a * a + b * b + c * c);
  if (k0 < 1e-6) return -Math.min(rx, ry, rz);
  const p = a / rx, q = b / ry, r = c / rz;
  return (k0 * (k0 - 1)) / Math.sqrt(p * p + q * q + r * r);
};
export const sphere = (cx: number, cy: number, cz: number, r: number): Sdf => (x, y, z) => Math.sqrt((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2) - r;
/** Capsule whose radius goes from ra to rb. */
export function cone(a: Vec3, b: Vec3, ra: number, rb: number): Sdf {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2], l2 = bx * bx + by * by + bz * bz, rr = ra - rb, a2 = l2 - rr * rr, il2 = 1 / l2, sr = Math.sign(rr) * rr * rr;
  return (x, y, z) => {
    const px = x - a[0], py = y - a[1], pz = z - a[2], t = px * bx + py * by + pz * bz, u = t - l2;
    const vx = px * l2 - bx * t, vy = py * l2 - by * t, vz = pz * l2 - bz * t, x2 = vx * vx + vy * vy + vz * vz, y2 = t * t * l2, z2 = u * u * l2, k = sr * x2;
    if (Math.sign(u) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - rb;
    if (Math.sign(t) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - ra;
    return (Math.sqrt(x2 * a2 * il2) + t * rr) * il2 - ra;
  };
}
export const box = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, r: number): Sdf => (x, y, z) => {
  const qx = Math.abs(x - cx) - hx + r, qy = Math.abs(y - cy) - hy + r, qz = Math.abs(z - cz) - hz + r;
  const ax = qx > 0 ? qx : 0, ay = qy > 0 ? qy : 0, az = qz > 0 ? qz : 0;
  return Math.sqrt(ax * ax + ay * ay + az * az) + Math.min(Math.max(qx, qy, qz), 0) - r;
};

/** One station of a loft: at height t the section is an ellipse with half axes a (x) and b (z) around (u, v); n > 2 squares it off. */
export type Ring = [t: number, a: number, b: number, u?: number, v?: number];
export interface Loft { (x: number, y: number, z: number): number; at(t: number): { a: number; b: number; u: number; v: number } }
/** Smooth stack of ellipses along y, closed by rounded caps. The work horse for coats, sleeves, legs and hoods. */
export function loft(rings: Ring[], round = 0.02, square = 0): Loft {
  const N = 128, t0 = rings[0][0], t1 = rings[rings.length - 1][0], tab = new Float64Array((N + 1) * 4), up = t1 > t0 ? 1 : -1;
  const val = (i: number, k: number): number => rings[Math.max(0, Math.min(rings.length - 1, i))][k] ?? 0;
  for (let i = 0; i <= N; i++) {
    const t = t0 + ((t1 - t0) * i) / N;
    let j = 0;
    while (j < rings.length - 2 && (rings[j + 1][0] - t) * up < 0) j++;
    const x0 = rings[j][0], x1 = rings[j + 1][0], h = x1 - x0, s = (t - x0) / h;
    for (let k = 0; k < 4; k++) { // monotone cubic, no overshoot
      const p0 = val(j, k + 1), p1 = val(j + 1, k + 1), d = (p1 - p0) / h;
      const dl = j > 0 ? (p0 - val(j - 1, k + 1)) / (x0 - rings[j - 1][0]) : d, dr = j < rings.length - 2 ? (val(j + 2, k + 1) - p1) / (rings[j + 2][0] - x1) : d;
      const m0 = dl * d <= 0 ? 0 : (2 * dl * d) / (dl + d), m1 = dr * d <= 0 ? 0 : (2 * dr * d) / (dr + d), s2 = s * s, s3 = s2 * s;
      tab[i * 4 + k] = (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * h * m0 + (-2 * s3 + 3 * s2) * p1 + (s3 - s2) * h * m1;
    }
  }
  const lo = Math.min(t0, t1), hi = Math.max(t0, t1), inv = N / (t1 - t0);
  const f = ((x: number, y: number, z: number): number => {
    let q = (y - t0) * inv;
    q = q < 0 ? 0 : q > N - 0.0001 ? N - 0.0001 : q;
    const i = q | 0, s = q - i, o = i * 4, e = 1 - s;
    const a = tab[o] * e + tab[o + 4] * s, b = tab[o + 1] * e + tab[o + 5] * s;
    const px = (x - (tab[o + 2] * e + tab[o + 6] * s)) / a, pz = (z - (tab[o + 3] * e + tab[o + 7] * s)) / b, r2 = px * px + pz * pz;
    let d: number;
    if (r2 < 1e-9) d = -Math.min(a, b);
    else {
      let k0 = Math.sqrt(r2);
      if (square > 0) { const c = (px * px * pz * pz) / (r2 * r2); k0 *= 1 - square * c; } // corners swell, sides stay
      const gx = px / a, gz = pz / b;
      d = (k0 * (k0 - 1) * (k0 > 0 ? Math.sqrt(r2) / k0 : 1)) / Math.sqrt(gx * gx + gz * gz);
    }
    const cap = Math.max(lo - y, y - hi);
    return cap > -round ? smax(d, cap, round * 2) : d;
  }) as Loft;
  f.at = (t) => {
    let q = (t - t0) * inv;
    q = q < 0 ? 0 : q > N - 0.0001 ? N - 0.0001 : q;
    const i = q | 0, s = q - i, g = (k: number): number => tab[i * 4 + k] * (1 - s) + tab[i * 4 + 4 + k] * s;
    return { a: g(0), b: g(1), u: g(2), v: g(3) };
  };
  return f;
}

/** Smooth 3D value noise, -1..1. */
export function noise(x: number, y: number, z: number): number {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), fx = x - i, fy = y - j, fz = z - k;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const h = (a: number, b: number, c: number): number => {
    let n = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 1274126177)) | 0;
    n = Math.imul(n ^ (n >>> 13), 1103515245);
    return ((n ^ (n >>> 16)) >>> 0) / 2147483648 - 1;
  };
  const m = (a: number, b: number, t: number): number => a + (b - a) * t;
  return m(m(m(h(i, j, k), h(i + 1, j, k), u), m(h(i, j + 1, k), h(i + 1, j + 1, k), u), v), m(m(h(i, j, k + 1), h(i + 1, j, k + 1), u), m(h(i, j + 1, k + 1), h(i + 1, j + 1, k + 1), u), v), w);
}
/** A cloth fold as a height, 0..1: broad soft ridge, tight valley. p counts folds. */
export const fold = (p: number): number => { const s = Math.sin(p * Math.PI), a = s < 0 ? -s : s; return a * (1.6 - 0.6 * a); };

export interface RawMesh { pos: Float32Array; nor: Float32Array; idx: Uint32Array; count: number }

/**
 * Sparse surface nets. `lip` guards the octree descent against formulas that overestimate distance.
 * Normals come from the formula itself, so detail finer than a cell still catches the light.
 */
export function polygonise(f: Sdf, lo: Vec3, hi: Vec3, cell: number, lip = 1.25): RawMesh {
  const B = 8, n = [0, 1, 2].map((i) => Math.ceil((hi[i] - lo[i]) / cell / B) * B), [nx, ny, nz] = n, sx = nx + 1, sxy = sx * (ny + 1);
  const val = new Float32Array(sxy * (nz + 1)).fill(NaN), vert = new Int32Array(nx * ny * nz).fill(-1), cells: number[] = [], pos: number[] = [], nor: number[] = [], idx: number[] = [];
  const ox = lo[0], oy = lo[1], oz = lo[2];
  const at = (i: number, j: number, k: number): number => {
    const q = k * sxy + j * sx + i;
    let v = val[q];
    if (v !== v) { v = f(ox + i * cell, oy + j * cell, oz + k * cell); if (v === 0) v = 1e-7; val[q] = v; }
    return v;
  };
  const c = new Float64Array(8);
  const leaf = (i: number, j: number, k: number): void => {
    let m = 0;
    for (let q = 0; q < 8; q++) if ((c[q] = at(i + (q & 1), j + ((q >> 1) & 1), k + (q >> 2))) < 0) m |= 1 << q;
    if (m === 0 || m === 255) return;
    let x = 0, y = 0, z = 0, e = 0;
    for (let q = 0; q < 8; q++) for (let a = 1; a < 8; a <<= 1) {
      const r = q | a;
      if (r === q || (c[q] < 0) === (c[r] < 0)) continue;
      const t = c[q] / (c[q] - c[r]);
      x += (q & 1) + (a === 1 ? t : 0); y += ((q >> 1) & 1) + (a === 2 ? t : 0); z += (q >> 2) + (a === 4 ? t : 0); e++;
    }
    let px = ox + (i + x / e) * cell, py = oy + (j + y / e) * cell, pz = oz + (k + z / e) * cell;
    const h = cell * 0.42;
    let gx = 0, gy = 1, gz = 0;
    for (let s = 0; s < 2; s++) { // slide onto the surface, then take the normal there
      const a = f(px + h, py - h, pz - h), b = f(px - h, py - h, pz + h), d = f(px - h, py + h, pz - h), g = f(px + h, py + h, pz + h);
      gx = a - b - d + g; gy = -a - b + d + g; gz = -a + b - d + g;
      const l = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
      gx /= l; gy /= l; gz /= l;
      if (s === 0) {
        let o = ((a + b + d + g) / 4) / Math.max(0.5, l / (4 * h));
        o = Math.max(-0.7 * cell, Math.min(0.7 * cell, o));
        px -= gx * o; py -= gy * o; pz -= gz * o;
      }
    }
    vert[(k * ny + j) * nx + i] = pos.length / 3;
    cells.push(i, j, k); pos.push(px, py, pz); nor.push(gx, gy, gz);
  };
  const visit = (i: number, j: number, k: number, s: number): void => {
    const h = s / 2, d = f(ox + (i + h) * cell, oy + (j + h) * cell, oz + (k + h) * cell);
    if (Math.abs(d) > 0.8661 * s * cell * lip + cell * 0.3) return;
    if (s === 2) { for (let q = 0; q < 8; q++) leaf(i + (q & 1), j + ((q >> 1) & 1), k + (q >> 2)); return; }
    for (let q = 0; q < 8; q++) visit(i + (q & 1) * h, j + ((q >> 1) & 1) * h, k + (q >> 2) * h, h);
  };
  for (let k = 0; k < nz; k += B) for (let j = 0; j < ny; j += B) for (let i = 0; i < nx; i += B) visit(i, j, k, B);
  const vid = (i: number, j: number, k: number): number => (i < 0 || j < 0 || k < 0 ? -1 : vert[(k * ny + j) * nx + i]);
  const quad = (a: number, b: number, d: number, e: number, flip: boolean): void => {
    if (a < 0 || b < 0 || d < 0 || e < 0) return;
    // split along the shorter diagonal
    const l = (p: number, q: number): number => (pos[p * 3] - pos[q * 3]) ** 2 + (pos[p * 3 + 1] - pos[q * 3 + 1]) ** 2 + (pos[p * 3 + 2] - pos[q * 3 + 2]) ** 2;
    if (l(a, d) <= l(b, e)) { if (flip) idx.push(a, d, b, a, e, d); else idx.push(a, b, d, a, d, e); } else if (flip) idx.push(a, e, b, b, e, d); else idx.push(a, b, e, b, d, e);
  };
  for (let q = 0; q < cells.length; q += 3) {
    const i = cells[q], j = cells[q + 1], k = cells[q + 2], v = at(i, j, k) < 0, me = vid(i, j, k);
    if ((at(i + 1, j, k) < 0) !== v) quad(vid(i, j - 1, k - 1), vid(i, j, k - 1), me, vid(i, j - 1, k), !v);
    if ((at(i, j + 1, k) < 0) !== v) quad(vid(i - 1, j, k - 1), vid(i - 1, j, k), me, vid(i, j, k - 1), !v);
    if ((at(i, j, k + 1) < 0) !== v) quad(vid(i - 1, j - 1, k), vid(i, j - 1, k), me, vid(i - 1, j, k), !v);
  }
  return { pos: new Float32Array(pos), nor: new Float32Array(nor), idx: new Uint32Array(idx), count: pos.length / 3 };
}
