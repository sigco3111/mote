/**
 * Reading back without waiting, for phones. Several modules read small things from the graphics card (ground, water, trees, the pointer) into a
 * pixel buffer and take it when its fence says so. But taking it is a question to the graphics process, and that one is still busy with the
 * pictures in between: with two or three questions a frame the page stood still for 3 to 6 ms every time. So at the end of a frame all of
 * them go into one bag (a copy on the card), the bag is fetched with one question in the quiet moment after the frame is done (main.ts), and
 * whoever asks later gets the copy. Until then a fence that belongs to such a buffer does not count as reached. Nobody else has to know:
 * only this context answers a little differently.
 */
import type { GL } from './gl';

interface Letter { bytes: number; copy: Uint8Array | null; state: 'idle' | 'asked' | 'sent' | 'here'; at: number }

export interface Mail {
  /** At the end of a frame: everything that was read goes into the bag. */
  post(): void;
  /** When the card is done with that frame. */
  fetch(): void;
}

export function openMail(gl: GL): Mail {
  const letters = new Map<WebGLBuffer, Letter>(), ties = new WeakMap<WebGLSync, WebGLBuffer[]>(), PACK = gl.PIXEL_PACK_BUFFER, FROM = gl.COPY_READ_BUFFER, TO = gl.COPY_WRITE_BUFFER;
  let bound: WebGLBuffer | null = null, loose: WebGLBuffer[] = [], room = 0, full = 0, inside = new Uint8Array(0); // loose: read into since the last fence
  const bind = gl.bindBuffer.bind(gl), data = gl.bufferData.bind(gl) as (...a: unknown[]) => void, read = gl.readPixels.bind(gl) as (...a: unknown[]) => void, sub = gl.getBufferSubData.bind(gl);
  const fence = gl.fenceSync.bind(gl), ask = gl.getSyncParameter.bind(gl), wait = gl.clientWaitSync.bind(gl), drop = gl.deleteBuffer.bind(gl), bag = gl.createBuffer()!;
  const waiting = (s: WebGLSync): boolean => !!ties.get(s)?.some((b) => { const l = letters.get(b)?.state; return l === 'asked' || l === 'sent'; });
  Object.assign(gl, {
    bindBuffer(t: number, b: WebGLBuffer | null) { if (t === PACK) bound = b; bind(t, b); },
    bufferData(...a: unknown[]) { if (a[0] === PACK && bound) letters.set(bound, { bytes: 0, copy: null, state: 'idle', at: 0 }); if (a[0] === PACK) a[2] = gl.STREAM_COPY; /* never looked into: *_READ would make the browser keep a second copy */ data(...a); },
    readPixels(...a: unknown[]) {
      const l = bound && letters.get(bound);
      if (l && bound && a[6] === 0) { l.state = 'asked'; l.bytes = (a[2] as number) * (a[3] as number) * (a[5] === gl.FLOAT ? 16 : 4); loose.push(bound); } // all of them read RGBA
      read(...a);
    },
    fenceSync(c: number, f: number) { const s = fence(c, f); if (s && loose.length) { ties.set(s, loose); loose = []; } return s; },
    getSyncParameter(s: WebGLSync, k: number) { return k === gl.SYNC_STATUS && waiting(s) ? gl.UNSIGNALED : ask(s, k); },
    clientWaitSync(s: WebGLSync, f: number, t: number) { return waiting(s) ? gl.TIMEOUT_EXPIRED : wait(s, f, t); },
    deleteBuffer(b: WebGLBuffer | null) { if (b) letters.delete(b); drop(b); },
    getBufferSubData(t: number, from: number, to: ArrayBufferView, at = 0, n = 0) {
      const l = t === PACK && bound ? letters.get(bound) : null, size = (to as Uint8Array).BYTES_PER_ELEMENT, bytes = (n || (to as Uint8Array).length - at) * size;
      if (l?.state === 'here' && l.copy && from + bytes <= l.copy.length) { new Uint8Array(to.buffer, to.byteOffset + at * size, bytes).set(l.copy.subarray(from, from + bytes)); return; }
      if (l) l.state = 'idle'; // somebody who cannot wait any longer
      sub(t, from, to, at, n);
    },
  });
  return {
    post(): void {
      const list = [...letters].filter(([, l]) => l.state === 'asked'), need = list.reduce((s, [, l]) => s + l.bytes, 0);
      if (!need || full) return;
      bind(TO, bag); if (need > room) { room = Math.ceil(need * 1.5); data(TO, room, gl.STREAM_COPY); inside = new Uint8Array(room); }
      for (const [b, l] of list) { bind(FROM, b); gl.copyBufferSubData(FROM, TO, 0, full, l.bytes); l.at = full; l.state = 'sent'; full += l.bytes; }
      bind(FROM, null); bind(TO, null);
    },
    fetch(): void {
      if (!full) return;
      bind(TO, bag); sub(TO, 0, inside, 0, full); bind(TO, null); full = 0;
      for (const l of letters.values()) if (l.state === 'sent') { if (l.copy?.length !== l.bytes) l.copy = new Uint8Array(l.bytes); l.copy.set(inside.subarray(l.at, l.at + l.bytes)); l.state = 'here'; }
    },
  };
}
