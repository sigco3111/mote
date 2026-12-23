/** Cuts a building into the pieces it breaks into: beams, planks and small things stay whole, walls and roofs crack into slabs. */
import { hash01, MeshBuilder } from './kit';

const EDGE = 1.15, CELL = 1.5; // m: longest edge left inside a slab, size of the slabs

/**
 * The same mesh with 8 more numbers per vertex (MeshBuilder.part): middle of the piece, its number; the direction it lies on (outside of a sheet,
 * thin side of a block), its radius. The vertex shader lets every piece fall for itself (village.ts), so nothing is ever stretched.
 */
export function shatter(m: MeshBuilder, seed: number): MeshBuilder {
  const n0 = m.count, nt = m.idx.length / 3, idx = m.idx, out = new MeshBuilder(), pos = (out.pos = m.pos.slice()), nrm = (out.nrm = m.nrm.slice()), uv = (out.uv = m.uv.slice()), A = (out.a = m.a.slice()), B = (out.b = m.b.slice());
  // Connected parts: everything that shares vertices.
  const root = new Int32Array(n0).map((_, i) => i), find = (i: number): number => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
  for (let i = 0; i < idx.length; i += 3) { const a = find(idx[i]); root[find(idx[i + 1])] = a; root[find(idx[i + 2])] = a; }
  const id = new Int32Array(n0).fill(-1), comp = new Int32Array(n0); let nc = 0; for (let i = 0; i < n0; i++) { const r = find(i); comp[i] = id[r] < 0 ? (id[r] = nc++) : id[r]; }
  const lo = new Float32Array(nc * 3).fill(1e9), hi = new Float32Array(nc * 3).fill(-1e9), N = new Float32Array(nc * 3), area = new Float32Array(nc), first = new Int32Array(nc + 1), tri = new Int32Array(nt), fill = new Int32Array(nc);
  for (let i = 0; i < n0; i++) for (let d = 0, c = comp[i] * 3; d < 3; d++) { const x = pos[i * 3 + d]; if (x < lo[c + d]) lo[c + d] = x; if (x > hi[c + d]) hi[c + d] = x; }
  const face = (a: number, b: number, c: number, o: Float64Array): number => {
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2], bx = pos[b * 3] - ax, by = pos[b * 3 + 1] - ay, bz = pos[b * 3 + 2] - az, cx = pos[c * 3] - ax, cy = pos[c * 3 + 1] - ay, cz = pos[c * 3 + 2] - az;
    o[0] = by * cz - bz * cy; o[1] = bz * cx - bx * cz; o[2] = bx * cy - by * cx; return Math.sqrt(o[0] * o[0] + o[1] * o[1] + o[2] * o[2]);
  }, q = new Float64Array(3);
  for (let t = 0; t < nt; t++) { const c = comp[idx[t * 3]], s = face(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2], q); N[c * 3] += q[0]; N[c * 3 + 1] += q[1]; N[c * 3 + 2] += q[2]; area[c] += s; first[c + 1]++; }
  for (let c = 0; c < nc; c++) first[c + 1] += first[c]; for (let t = 0; t < nt; t++) { const c = comp[idx[t * 3]]; tri[first[c] + fill[c]++] = t; }
  /** Which way it lies: a sheet on its back, a block on its thin side. */
  const lies = (sum: ArrayLike<number>, at: number, whole: number, faces: ArrayLike<number>, f0: number, f1: number): [number, number, number] => {
    const l = Math.hypot(sum[at], sum[at + 1], sum[at + 2]) || 1; if (l > 0.4 * whole) return [sum[at] / l, sum[at + 1] / l, sum[at + 2] / l];
    let thin = 1e9, best: [number, number, number] = [0, 1, 0]; const step = Math.max(1, Math.floor((f1 - f0) / 14)), hop = Math.max(1, Math.floor((f1 - f0) / 24));
    for (let f = f0; f < f1; f += step) { const s = face(faces[f * 3], faces[f * 3 + 1], faces[f * 3 + 2], q); if (s < 1e-9) continue; const x = q[0] / s, y = q[1] / s, z = q[2] / s; let a = 1e9, b = -1e9; for (let g = f0; g < f1; g += hop) for (let e = 0; e < 3; e++) { const v = faces[g * 3 + e] * 3, w = pos[v] * x + pos[v + 1] * y + pos[v + 2] * z; if (w < a) a = w; if (w > b) b = w; } if (b - a < thin - 1e-4) { thin = b - a; best = [x, y, z]; } }
    return best;
  };
  const part = new Array<number>(n0 * 8).fill(0), slab = new Uint8Array(nc), axis = new Float32Array(nc * 3), own: number[] = [];
  const rad = new Float32Array(nc);
  for (let c = 0; c < nc; c++) {
    const x = hi[c * 3] - lo[c * 3], y = hi[c * 3 + 1] - lo[c * 3 + 1], z = hi[c * 3 + 2] - lo[c * 3 + 2], L = Math.sqrt(x * x + y * y + z * z), a = first[c], b = first[c + 1]; rad[c] = L / 2;
    if (L < 0.8) { // shingles, stones, leaves: thousands of them, a rough answer will do
      const nx = N[c * 3], ny = N[c * 3 + 1], nz = N[c * 3 + 2], l = Math.sqrt(nx * nx + ny * ny + nz * nz); if (l > 0.4 * area[c] && l > 0) { axis[c * 3] = nx / l; axis[c * 3 + 1] = ny / l; axis[c * 3 + 2] = nz / l; } else axis[c * 3 + (x < y ? (x < z ? 0 : 2) : y < z ? 1 : 2)] = 1; continue; }
    own.length = 0; for (let t = a; t < b; t++) own.push(idx[tri[t] * 3], idx[tri[t] * 3 + 1], idx[tri[t] * 3 + 2]);
    if (L >= 1.7) { // long: a beam, or a wall? How far does it reach away from its longest line?
      const far = (p: number): number => { let k = p, w = 0; for (const v of own) { const s = (pos[v * 3] - pos[p * 3]) ** 2 + (pos[v * 3 + 1] - pos[p * 3 + 1]) ** 2 + (pos[v * 3 + 2] - pos[p * 3 + 2]) ** 2; if (s > w) { w = s; k = v; } } return k; }, p = far(own[0]), e = far(p), l = Math.hypot(pos[e * 3] - pos[p * 3], pos[e * 3 + 1] - pos[p * 3 + 1], pos[e * 3 + 2] - pos[p * 3 + 2]) || 1, u = [0, 1, 2].map((d) => (pos[e * 3 + d] - pos[p * 3 + d]) / l);
      let wide = 0; for (const v of own) { const x = pos[v * 3] - pos[p * 3], y = pos[v * 3 + 1] - pos[p * 3 + 1], z = pos[v * 3 + 2] - pos[p * 3 + 2], s = x * u[0] + y * u[1] + z * u[2]; wide = Math.max(wide, x * x + y * y + z * z - s * s); } if (wide > 0.2) { slab[c] = 1; continue; }
    }
    axis.set(lies(N, c * 3, area[c], own, 0, own.length / 3), c * 3);
  }
  for (let i = 0; i < n0; i++) { const c = comp[i] * 3, o = i * 8; for (let d = 0; d < 3; d++) { part[o + d] = (lo[c + d] + hi[c + d]) / 2; part[o + 4 + d] = axis[c + d]; } part[o + 3] = comp[i]; part[o + 7] = rad[comp[i]]; }
  // Slabs: halve every edge that is too long (both neighbours do the same, so no cracks), then share the triangles out among scattered cells.
  const copy = (a: number, b: number): number => { const k = pos.length / 3; for (const [l, n] of [[pos, 3], [nrm, 3], [uv, 2], [A, 4], [B, 4]] as const) for (let e = 0; e < n; e++) l.push((l[a * n + e] + l[b * n + e]) / 2); part.push(0, 0, 0, 0, 0, 0, 0, 0); return k; };
  const mids = new Map<number, number>(), mid = (a: number, b: number): number => { const k = a < b ? a * 1048576 + b : b * 1048576 + a; let v = mids.get(k); if (v === undefined) mids.set(k, (v = copy(a, b))); return v; };
  const cellOf = (x: number, y: number, z: number): number => {
    const i = Math.floor(x / CELL), j = Math.floor(y / CELL), k = Math.floor(z / CELL); let best = 1e9, r = 0;
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) for (let c = k - 1; c <= k + 1; c++) { const g = (a + 64) * 16384 + (b + 64) * 128 + c + 64, h = (g + seed * 7919) >>> 0, d = (a + hash01(h) - x / CELL) ** 2 + (b + hash01(h ^ 0x5bd1) - y / CELL) ** 2 + (c + hash01(h ^ 0x9e37) - z / CELL) ** 2; if (d < best) { best = d; r = g; } }
    return r;
  };
  const bits = new Map<string, number[]>(), len2 = (a: number, b: number): number => (pos[a * 3] - pos[b * 3]) ** 2 + (pos[a * 3 + 1] - pos[b * 3 + 1]) ** 2 + (pos[a * 3 + 2] - pos[b * 3 + 2]) ** 2;
  const cut = (r: number, a: number, b: number, c: number, deep: number): void => {
    const ab = len2(a, b), bc = len2(b, c), ca = len2(c, a), l = Math.max(ab, bc, ca);
    if (l > EDGE * EDGE && deep < 9) { if (l === ab) { const v = mid(a, b); cut(r, a, v, c, deep + 1); cut(r, v, b, c, deep + 1); } else if (l === bc) { const v = mid(b, c); cut(r, a, b, v, deep + 1); cut(r, a, v, c, deep + 1); } else { const v = mid(c, a); cut(r, a, b, v, deep + 1); cut(r, v, b, c, deep + 1); } return; }
    const key = `${r}:${cellOf((pos[a * 3] + pos[b * 3] + pos[c * 3]) / 3, (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1]) / 3, (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2]) / 3)}`, l0 = bits.get(key); if (l0) l0.push(a, b, c); else bits.set(key, [a, b, c]);
  };
  for (let t = 0; t < nt; t++) { const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2]; if (slab[comp[a]]) cut(comp[a], a, b, c, 0); else out.idx.push(a, b, c); }
  for (const list of bits.values()) { // every bit of a slab gets vertices of its own
    const at = new Map<number, number>(), L = [1e9, 1e9, 1e9], H = [-1e9, -1e9, -1e9], S = [0, 0, 0]; let whole = 0; const mine = list.map((v) => { let k = at.get(v); if (k === undefined) { at.set(v, (k = copy(v, v))); for (let d = 0; d < 3; d++) { L[d] = Math.min(L[d], pos[v * 3 + d]); H[d] = Math.max(H[d], pos[v * 3 + d]); } } return k; });
    for (let i = 0; i < mine.length; i += 3) { whole += face(mine[i], mine[i + 1], mine[i + 2], q); S[0] += q[0]; S[1] += q[1]; S[2] += q[2]; out.idx.push(mine[i], mine[i + 1], mine[i + 2]); }
    const a = lies(S, 0, whole, mine, 0, mine.length / 3), num = nc++, reach = Math.hypot(H[0] - L[0], H[1] - L[1], H[2] - L[2]) / 2; for (const k of at.values()) { const o = k * 8; for (let d = 0; d < 3; d++) { part[o + d] = (L[d] + H[d]) / 2; part[o + 4 + d] = a[d]; } part[o + 3] = num; part[o + 7] = reach; }
  }
  out.part = part;
  return out;
}
