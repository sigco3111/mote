/** Lighter versions of finished meshes for weak graphics chips: only a new list of corners over the same vertices, made when it is first asked for. */

/** The largest triangles that together make up `share` of the surface: a house keeps its walls and roof, and loses pegs and trims. */
export function largest(pos: ArrayLike<number>, idx: ArrayLike<number>, share: number): Uint32Array {
  const n = idx.length / 3, area = new Float32Array(n), order = new Uint32Array(n); let all = 0;
  for (let t = 0; t < n; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3, ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    all += area[t] = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx); order[t] = t;
  }
  order.sort((a, b) => area[b] - area[a]); let k = 0; for (let sum = 0; k < n && sum < share * all; k++) sum += area[order[k]];
  const keep = order.slice(0, k).sort(), out = new Uint32Array(k * 3); keep.forEach((t, i) => { for (let j = 0; j < 3; j++) out[i * 3 + j] = idx[t * 3 + j]; });
  return out;
}

/** All vertices that lie in one box of `cell` metres and carry the same `kind` fall together; triangles that collapse go. */
export function clustered(at: (i: number) => readonly [number, number, number], kind: (i: number) => number, vertices: number, idx: ArrayLike<number>, cell: number): Uint32Array {
  const first = new Map<string, number>(), to = new Uint32Array(vertices), out: number[] = [], seen = new Set<string>();
  for (let i = 0; i < vertices; i++) { const p = at(i), k = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)},${Math.floor(p[2] / cell)},${kind(i)}`, f = first.get(k); if (f === undefined) { first.set(k, i); to[i] = i; } else to[i] = f; }
  for (let t = 0; t < idx.length; t += 3) { const a = to[idx[t]], b = to[idx[t + 1]], c = to[idx[t + 2]]; if (a === b || b === c || c === a) continue; const k = [a, b, c].sort((x, y) => x - y).join(); if (seen.has(k)) continue; seen.add(k); out.push(a, b, c); }
  return new Uint32Array(out);
}
