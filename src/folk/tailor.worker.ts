/** Sews the villagers and their animals off the main thread, so that the planet keeps turning meanwhile. Rough versions come first. */
import type { Baked } from '../actor/build';
import { hearth, sheep, whale } from './beasts';
import { sew } from './tailor';

export interface Sewn { what: string; level: number; mesh: Baked }
const post = (what: string, level: number, mesh: Baked): void => { (self as unknown as Worker).postMessage({ what, level, mesh } satisfies Sewn, [mesh.vtx, mesh.idx.buffer as ArrayBuffer]); };
const DETAIL = [1.45, 2.5, 4.4];
for (const level of [2, 1, 0]) {
  for (let kind = 0; kind < 3; kind++) post(`folk${kind}`, level, sew(kind, DETAIL[level]));
  if (level) post('sheep', level - 1, sheep(level === 2 ? 3.4 : 1.5));
  if (level === 1) { post('whale', 0, whale(1)); post('hearth', 0, hearth()); }
}
