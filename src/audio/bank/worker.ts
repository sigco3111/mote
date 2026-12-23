/** Renders one sound at a time and hands the samples over without copying. */
import { render } from './index';

self.onmessage = (e: MessageEvent<{ name: string; lite: boolean }>) => {
  const c = render(e.data.name, e.data.lite);
  const ch = c.ch.map((a) => (a.byteOffset === 0 && a.byteLength === a.buffer.byteLength ? a : a.slice()));
  (self as unknown as Worker).postMessage({ name: e.data.name, sr: c.sr, ch }, ch.map((a) => a.buffer));
};
