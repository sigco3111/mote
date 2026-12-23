/** Sews one version of the explorer and hands it over without copying. */
import { buildExplorer } from './explorer';

self.onmessage = (e: MessageEvent<{ level: number; detail: number }>) => {
  const m = buildExplorer(e.data.detail);
  (self as unknown as Worker).postMessage({ level: e.data.level, m }, [m.vtx, m.idx.buffer as ArrayBuffer]);
};
