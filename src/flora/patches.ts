/** Camera-centred selection of planet-grid cells for everything small (grass, flowers, undergrowth, pebbles): in range, in view, near to far. */
import { R } from '../contracts';
import type { Vec3 } from '../math';
import { warp } from './kit';

/** Coarse ground heights (m above R) on the site grid; see sites.ts. */
export interface Heights { readonly n: number; readonly h: Float32Array }

/** World axes of each cube face: outward, +i, +j (see faceDir). */
export const FACE_AXES: ReadonlyArray<readonly [Vec3, Vec3, Vec3]> = [
  [[1, 0, 0], [0, 0, -1], [0, -1, 0]], [[-1, 0, 0], [0, 0, 1], [0, -1, 0]], [[0, 1, 0], [1, 0, 0], [0, 0, 1]],
  [[0, -1, 0], [1, 0, 0], [0, 0, -1]], [[0, 0, 1], [1, 0, 0], [0, -1, 0]], [[0, 0, -1], [-1, 0, 0], [0, -1, 0]],
];
const RINGS = 64;

export class Patches {
  /** Packed cells (face << 24 | j << 12 | i), nearest first. */
  readonly ids: Uint32Array; n = 0;
  readonly near: Float32Array; // distance from the eye to the nearest point of each cell, m
  readonly cell: number; // cell edge, m
  private tn: Float32Array; private rawId: Uint32Array; private rawD: Float32Array; private bucket = new Uint32Array(RINGS + 1);
  constructor(readonly N: number, readonly range: number, private cap: number, private tall = 1) {
    this.ids = new Uint32Array(cap); this.near = new Float32Array(cap); this.rawId = new Uint32Array(cap); this.rawD = new Float32Array(cap);
    this.tn = new Float32Array(N); this.cell = (R * Math.PI) / 2 / N;
    for (let i = 0; i < N; i++) this.tn[i] = warp(i + 0.5, N);
  }
  gather(eye: Vec3, planes: Float32Array, H: Heights, range = this.range): this {
    const { N, tn, rawId, rawD, cap } = this, rad = this.cell * 0.75, wide = rad + 1.2 + this.tall, re = Math.hypot(eye[0], eye[1], eye[2]);
    const limb = Math.acos(Math.min(1, R / re)), k = H.n / N, p = new Float64Array(24);
    let n = 0;
    this.n = 0;
    if (re - R > range + 72 || range <= 0) return this;
    for (let f = 0; f < 6; f++) {
      // Everything below happens in the face's own frame (m, s, t): cell centre = r * l * (1, tn[i], tn[j]).
      const [M, S, T] = FACE_AXES[f];
      const m = eye[0] * M[0] + eye[1] * M[1] + eye[2] * M[2], s = eye[0] * S[0] + eye[1] * S[1] + eye[2] * S[2], t = eye[0] * T[0] + eye[1] * T[1] + eye[2] * T[2];
      if (m < re * 0.25) continue;
      const q = (N * 2) / Math.PI, ci = Math.atan(s / m) * q + N / 2, cj = Math.atan(t / m) * q + N / 2, w = (range / (R - 10)) * q * 1.45 + 1;
      const i0 = Math.max(0, Math.floor(ci - w)), i1 = Math.min(N - 1, Math.ceil(ci + w)), j0 = Math.max(0, Math.floor(cj - w)), j1 = Math.min(N - 1, Math.ceil(cj + w));
      if (i0 > i1 || j0 > j1) continue;
      for (let a = 0; a < 24; a += 4) {
        const x = planes[a], y = planes[a + 1], z = planes[a + 2];
        p[a] = x * M[0] + y * M[1] + z * M[2]; p[a + 1] = x * S[0] + y * S[1] + z * S[2]; p[a + 2] = x * T[0] + y * T[1] + z * T[2]; p[a + 3] = planes[a + 3];
      }
      for (let j = j0; j <= j1; j++) {
        const row = (f * H.n + Math.floor((j + 0.5) * k)) * H.n, tj = tn[j];
        cells: for (let i = i0; i <= i1; i++) {
          const ti = tn[i], r = R + H.h[row + Math.floor((i + 0.5) * k)] + 0.3, l = r / Math.sqrt(1 + ti * ti + tj * tj), y = ti * l, z = tj * l;
          const dx = l - m, dy = y - s, dz = z - t, dist = Math.sqrt(dx * dx + dy * dy + dz * dz) - rad;
          if (dist > range) continue;
          for (let a = 0; a < 24; a += 4) if (p[a] * l + p[a + 1] * y + p[a + 2] * z + p[a + 3] < -wide) continue cells;
          if (dist > 12 && Math.acos(Math.min(1, (l * m + y * s + z * t) / (re * r))) > limb + Math.acos(Math.min(1, R / (r + this.tall + 2))) + this.cell / R) continue;
          if (n >= cap) break;
          rawId[n] = ((f << 24) | (j << 12) | i) >>> 0; rawD[n++] = Math.max(0, dist);
        }
      }
    }
    // Counting sort into distance rings, near to far.
    const b = this.bucket.fill(0), sc = (RINGS - 0.001) / this.range;
    for (let i = 0; i < n; i++) b[Math.floor(rawD[i] * sc) + 1]++;
    for (let i = 1; i <= RINGS; i++) b[i] += b[i - 1];
    for (let i = 0; i < n; i++) { const o = b[Math.floor(rawD[i] * sc)]++; this.ids[o] = rawId[i]; this.near[o] = rawD[i]; }
    this.n = n;
    return this;
  }
  /** Number of cells closer than about d (cells are ring-sorted, so this is a prefix length). */
  upTo(d: number): number {
    const sc = (RINGS - 0.001) / this.range, ring = Math.floor(d * sc);
    let i = 0;
    while (i < this.n && Math.floor(this.near[i] * sc) < ring) i++;
    return i;
  }
}
/** Unpack a cell id in a shader. */
export const CELL_GLSL = `
#define CFACE(c) int((c) >> 24u)
#define CIJ(c) vec2((c) & 4095u, ((c) >> 12u) & 4095u)`;
