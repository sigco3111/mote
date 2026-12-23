/** Collects every piece of the figure (grown cloth, turned metal, tubes, ribbons) into one skinned vertex buffer. */
import { cross, dot, len, mad, mul, norm, sub, tangent, type Vec3 } from '../math';
import { polygonise, type Sdf } from './sdf';

/** Up to four [bone, weight] pairs; they need not add up to one. */
export type Skin = Array<[number, number]>;
export type SkinFn = (x: number, y: number, z: number) => Skin;
export const rigid = (bone: number): SkinFn => { const s: Skin = [[bone, 1]]; return () => s; };

export const STRIDE = 36; // bytes: pos 3f, normal 10:10:10:2, joints 4ub, weights 4ubn, material 4ub, uv 2f

export interface Baked { vtx: ArrayBuffer; idx: Uint32Array; vertices: number; triangles: number }
export interface PartOptions { ao?: (x: number, y: number, z: number, nx: number, ny: number, nz: number) => number; uv?: (x: number, y: number, z: number) => [number, number]; lip?: number; wear?: (x: number, y: number, z: number) => number }

export class Builder {
  private pos: number[] = [];
  private nor: number[] = [];
  private bones: number[] = [];
  private wgt: number[] = [];
  private mat: number[] = []; // id, ao, wear per vertex
  private uv: number[] = [];
  private idx: number[] = [];

  /** detail 1 = as designed; larger = coarser cells and fewer sides (distant versions). */
  constructor(readonly detail = 1) {}

  get vertices(): number { return this.pos.length / 3; }

  vertex(p: Vec3, n: Vec3, skin: Skin, mat: number, ao = 1, wear = 0, u = 0, v = 0): number {
    this.pos.push(p[0], p[1], p[2]); this.nor.push(n[0], n[1], n[2]); this.uv.push(u, v); this.mat.push(mat, ao, wear);
    let s = skin;
    if (s.length > 4) s = [...s].sort((a, b) => b[1] - a[1]).slice(0, 4);
    let t = 0;
    for (const q of s) t += q[1];
    for (let i = 0; i < 4; i++) { this.bones.push(s[i]?.[0] ?? 0); this.wgt.push((s[i]?.[1] ?? 0) / (t || 1)); }
    return this.pos.length / 3 - 1;
  }
  tri(a: number, b: number, c: number): void { this.idx.push(a, b, c); }

  /** Grow a surface from a formula. */
  grow(f: Sdf, lo: Vec3, hi: Vec3, cell: number, mat: number, skin: SkinFn, o: PartOptions = {}): void {
    const m = polygonise(f, lo, hi, cell * this.detail, o.lip), base = this.vertices;
    for (let i = 0; i < m.count; i++) {
      const x = m.pos[i * 3], y = m.pos[i * 3 + 1], z = m.pos[i * 3 + 2], nx = m.nor[i * 3], ny = m.nor[i * 3 + 1], nz = m.nor[i * 3 + 2];
      // Occlusion from the piece itself: how much of the space above the surface is taken by its own folds.
      let ao = 1;
      if (o.ao) ao = o.ao(x, y, z, nx, ny, nz);
      else {
        const a = f(x + nx * 0.012, y + ny * 0.012, z + nz * 0.012) / 0.012, b = f(x + nx * 0.045, y + ny * 0.045, z + nz * 0.045) / 0.045;
        ao = Math.max(0.12, Math.min(1, 0.25 + 0.35 * Math.min(1, a) + 0.4 * Math.min(1, b)));
      }
      const [u, v] = o.uv ? o.uv(x, y, z) : [0, 0];
      this.vertex([x, y, z], [nx, ny, nz], skin(x, y, z), mat, ao, o.wear ? o.wear(x, y, z) : 0, u, v);
    }
    for (let i = 0; i < m.idx.length; i++) this.idx.push(base + m.idx[i]);
  }

  /** Change the material of everything added since vertex `from`, by position. */
  repaint(from: number, pick: (x: number, y: number, z: number) => number): void {
    for (let i = from; i < this.vertices; i++) this.mat[i * 3] = pick(this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]);
  }

  /** Sweep a (possibly flattened) round section along a path. r(t): radius; flat(t): second radius for straps. */
  tube(path: Vec3[], r: (t: number) => number, sides: number, mat: number, skin: (t: number, p: Vec3) => Skin, o: { flat?: number; side?: Vec3; caps?: boolean; round?: number; ao?: number } = {}): void {
    const n = path.length, sd = Math.max(5, Math.round(sides / Math.sqrt(this.detail))), base = this.vertices;
    let along = 0, side: Vec3 = o.side ?? (Math.abs(norm(sub(path[1], path[0]))[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
    for (let i = 0; i < n; i++) {
      const d = norm(sub(path[Math.min(n - 1, i + 1)], path[Math.max(0, i - 1)])), t = i / (n - 1), rr = r(t), sk = skin(t, path[i]);
      side = norm(tangent(side, d)); // minimal twist along the way
      const other = cross(d, side);
      if (i) along += len(sub(path[i], path[i - 1]));
      for (let k = 0; k <= sd; k++) {
        const a = (k / sd) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), fl = o.flat ?? 1;
        const nn = norm(mad(mul(side, c / (fl || 1)), other, s));
        this.vertex(mad(mad(path[i], side, c * rr * fl), other, s * rr), nn, sk, mat, o.ao ?? 1, 0, along, k / sd);
      }
    }
    for (let i = 0; i < n - 1; i++) for (let k = 0; k < sd; k++) {
      const a = base + i * (sd + 1) + k, b = a + 1, c = a + sd + 1, d = c + 1;
      this.idx.push(a, b, c, b, d, c);
    }
    if (o.caps !== false) for (const e of [0, n - 1]) {
      const d = norm(sub(path[e ? n - 1 : 0], path[e ? n - 2 : 1])), sk = skin(e ? 1 : 0, path[e]), c = this.vertex(mad(path[e], d, r(e ? 1 : 0) * (o.round ?? 0.4)), d, sk, mat, o.ao ?? 1);
      for (let k = 0; k < sd; k++) { const a = base + e * (sd + 1) + k; if (e) this.idx.push(c, a, a + 1); else this.idx.push(c, a + 1, a); }
    }
  }

  /** Turn a profile [radius, height] around an axis. The profile runs so that the outside is on its right-hand side going up. */
  lathe(profile: Array<[number, number]>, at: Vec3, axis: Vec3, segs: number, mat: number, skin: Skin, o: { ao?: (t: number) => number; sharp?: number; wear?: number } = {}): void {
    const up = norm(axis), sx = norm(tangent(Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1], up)), sz = cross(sx, up), sg = Math.max(6, Math.round(segs / Math.sqrt(this.detail)));
    // Split hard corners so metal keeps its edges.
    const pts: Array<{ r: number; h: number; n: [number, number]; t: number }> = [], m = profile.length;
    const seg = (i: number): [number, number] => { const a = profile[i], b = profile[i + 1], dr = b[0] - a[0], dh = b[1] - a[1], l = Math.hypot(dr, dh) || 1; return [dh / l, -dr / l]; };
    for (let i = 0; i < m; i++) {
      const a = i > 0 ? seg(i - 1) : seg(i), b = i < m - 1 ? seg(i) : a, t = i / (m - 1);
      if (a[0] * b[0] + a[1] * b[1] < (o.sharp ?? 0.8)) pts.push({ r: profile[i][0], h: profile[i][1], n: a, t }, { r: profile[i][0], h: profile[i][1], n: b, t });
      else { const l = Math.hypot(a[0] + b[0], a[1] + b[1]) || 1; pts.push({ r: profile[i][0], h: profile[i][1], n: [(a[0] + b[0]) / l, (a[1] + b[1]) / l], t }); }
    }
    const base = this.vertices;
    for (const p of pts) for (let k = 0; k <= sg; k++) {
      const a = (k / sg) * Math.PI * 2, d = mad(mul(sx, Math.cos(a)), sz, Math.sin(a));
      this.vertex(mad(mad(at, up, p.h), d, p.r), norm(mad(mul(d, p.n[0]), up, p.n[1])), skin, mat, o.ao ? o.ao(p.t) : 1, o.wear ?? 0, k / sg, p.t);
    }
    for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k < sg; k++) {
      const a = base + i * (sg + 1) + k, b = a + 1, c = a + sg + 1, d = c + 1;
      this.idx.push(a, c, b, b, c, d);
    }
  }

  /** A strap: rounded rectangular section following a path, its broad face turned to the given normals. */
  strap(path: Vec3[], face: Vec3[], half: number, thick: number, mat: number, skin: SkinFn, o: { ao?: number; tip?: boolean; taper?: (t: number) => number } = {}): void {
    const n = path.length, base = this.vertices, e = Math.min(thick * 0.45, half * 0.3);
    // corner ring, as [across, out, normal across, normal out]
    const ring: Array<[number, number, number, number]> = [
      [-half, thick / 2 - e, -1, 0.2], [-half + e, thick / 2, -0.3, 1], [half - e, thick / 2, 0.3, 1], [half, thick / 2 - e, 1, 0.2],
      [half, -thick / 2 + e, 1, -0.2], [half - e, -thick / 2, 0.3, -1], [-half + e, -thick / 2, -0.3, -1], [-half, -thick / 2 + e, -1, -0.2],
    ];
    let along = 0;
    for (let i = 0; i < n; i++) {
      const d = norm(sub(path[Math.min(n - 1, i + 1)], path[Math.max(0, i - 1)])), out = norm(tangent(face[i], d)), across = cross(d, out);
      if (i) along += len(sub(path[i], path[i - 1]));
      const w = o.taper ? o.taper(i / (n - 1)) : 1, sk = skin(path[i][0], path[i][1], path[i][2]);
      ring.forEach((q) => this.vertex(mad(mad(path[i], across, q[0] * w), out, q[1]), norm(mad(mul(across, q[2]), out, q[3])), sk, mat, (o.ao ?? 1) * (q[1] < 0 ? 0.55 : 1), 0, along, q[0] / half));
    }
    const m = ring.length;
    for (let i = 0; i < n - 1; i++) for (let k = 0; k < m; k++) {
      const a = base + i * m + k, b = base + i * m + ((k + 1) % m), c = a + m, d = b + m;
      this.idx.push(a, c, b, b, c, d);
    }
    for (const q of [0, n - 1]) for (let k = 1; k < m - 1; k++) { const a = base + q * m; if (q) this.idx.push(a, a + k + 1, a + k); else this.idx.push(a, a + k, a + k + 1); }
  }

  /** Make every triangle's winding agree with its vertex normals (CCW seen from outside), drop slivers, pack. */
  bake(): Baked {
    const { pos, nor, idx } = this, n = this.vertices, out: number[] = [];
    for (let i = 0; i < idx.length; i += 3) {
      const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]], g = (q: number): Vec3 => [pos[q * 3], pos[q * 3 + 1], pos[q * 3 + 2]], pa = g(a), f = cross(sub(g(b), pa), sub(g(c), pa));
      if (dot(f, f) < 1e-16) continue;
      const m: Vec3 = [nor[a * 3] + nor[b * 3] + nor[c * 3], nor[a * 3 + 1] + nor[b * 3 + 1] + nor[c * 3 + 1], nor[a * 3 + 2] + nor[b * 3 + 2] + nor[c * 3 + 2]];
      if (dot(f, m) >= 0) out.push(a, b, c); else out.push(a, c, b);
    }
    const vtx = new ArrayBuffer(n * STRIDE), f32 = new Float32Array(vtx), u32 = new Uint32Array(vtx), u8 = new Uint8Array(vtx);
    const s10 = (x: number): number => Math.max(-511, Math.min(511, Math.round(x * 511))) & 1023, b = (x: number): number => Math.max(0, Math.min(255, Math.round(x * 255)));
    for (let i = 0; i < n; i++) {
      const o = i * 9, q = i * STRIDE;
      f32[o] = pos[i * 3]; f32[o + 1] = pos[i * 3 + 1]; f32[o + 2] = pos[i * 3 + 2];
      u32[o + 3] = (s10(nor[i * 3]) | (s10(nor[i * 3 + 1]) << 10) | (s10(nor[i * 3 + 2]) << 20)) >>> 0;
      let left = 255, big = 0;
      for (let k = 0; k < 4; k++) { u8[q + 16 + k] = this.bones[i * 4 + k]; const w = b(this.wgt[i * 4 + k]); u8[q + 20 + k] = w; left -= w; if (w > u8[q + 20 + big]) big = k; }
      u8[q + 20 + big] += left; // weights add up to exactly one
      u8[q + 24] = this.mat[i * 3]; u8[q + 25] = b(this.mat[i * 3 + 1]); u8[q + 26] = b(this.mat[i * 3 + 2]); u8[q + 27] = 0;
      f32[o + 7] = this.uv[i * 2]; f32[o + 8] = this.uv[i * 2 + 1];
    }
    return { vtx, idx: new Uint32Array(out), vertices: n, triangles: out.length / 3 };
  }
}

/** Points along a smooth curve through the given ones (centripetal enough for our gentle shapes). */
export function curve(p: Vec3[], per: number): Vec3[] {
  const out: Vec3[] = [], g = (i: number): Vec3 => p[Math.max(0, Math.min(p.length - 1, i))];
  for (let i = 0; i < p.length - 1; i++) for (let k = 0; k < per; k++) {
    const t = k / per, a = g(i - 1), b = g(i), c = g(i + 1), d = g(i + 2), t2 = t * t, t3 = t2 * t;
    out.push([0, 1, 2].map((q) => 0.5 * (2 * b[q] + (c[q] - a[q]) * t + (2 * a[q] - 5 * b[q] + 4 * c[q] - d[q]) * t2 + (3 * b[q] - a[q] - 3 * c[q] + d[q]) * t3)) as Vec3);
  }
  out.push([...p[p.length - 1]]);
  return out;
}
/** Put a point onto a surface, `lift` metres above it, and tell the normal there. */
export function onto(f: Sdf, p: Vec3, lift: number): { p: Vec3; n: Vec3 } {
  let q: Vec3 = [...p], n: Vec3 = [0, 1, 0];
  const h = 0.004;
  for (let i = 0; i < 6; i++) {
    n = norm([f(q[0] + h, q[1], q[2]) - f(q[0] - h, q[1], q[2]), f(q[0], q[1] + h, q[2]) - f(q[0], q[1] - h, q[2]), f(q[0], q[1], q[2] + h) - f(q[0], q[1], q[2] - h)]);
    q = mad(q, n, (lift - f(q[0], q[1], q[2])) * 0.9);
  }
  return { p: q, n };
}
