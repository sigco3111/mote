/**
 * The explorer is sewn from formulas when the page opens. That takes a second or two, so it happens in the background, coarse versions
 * first: by the time the camera has come down from space the finest one hangs ready.
 */
import type { Baked } from './build';
import { buildExplorer } from './explorer';
import SewWorker from './sew.worker?worker&inline';

/** Cell size against the design, per level of detail (0 = close up). */
export const DETAIL = [1, 2.1, 4.4] as const;

/** Hired the moment the script runs: once the shaders are being compiled, the browser needs seconds to answer `new Worker`. */
const hands: Worker[] = [];
try { hands.push(new SewWorker(), new SewWorker()); } catch { /* strict sandbox: sew() does it alone */ }

/** Resolves when every level has arrived. `got` is called for each as it does. */
export function sew(got: (level: number, m: Baked) => void): Promise<void> {
  return new Promise((done) => {
    const open = new Set([2, 1, 0]), take = (level: number, m: Baked): void => { if (!open.delete(level)) return; got(level, m); if (!open.size) done(); };
    // No workers here (strict sandbox): one level per breath on this thread.
    const alone = (): void => { const level = [...open][0]; if (level === undefined) return; take(level, buildExplorer(DETAIL[level])); setTimeout(alone, 30); };
    for (const group of [[2, 1], [0]]) {
      try {
        const w = hands.pop() ?? new SewWorker();
        let left = group.length;
        w.onmessage = (e: MessageEvent<{ level: number; m: Baked }>) => { take(e.data.level, e.data.m); if (--left === 0) w.terminate(); };
        w.onerror = (e) => { e.preventDefault(); w.terminate(); alone(); };
        for (const level of group) w.postMessage({ level, detail: DETAIL[level] });
      } catch { alone(); return; }
    }
  });
}
