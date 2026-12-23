/**
 * The browser may take the graphics away: a driver that was reset because one picture took too long, a computer that slept. Then the
 * canvas stays black for ever. So the page loads itself once more, with the lightest picture; if that is not enough either, it says so
 * and leaves the next try to the visitor.
 */
import { card, count } from './card';

const put = (key: string, n: number): void => { try { sessionStorage.setItem(key, String(n)); } catch { /* then every loss is the first, see `again` */ } };
const keeps = (): boolean => { try { sessionStorage.setItem('mote-try', '1'); return sessionStorage.getItem('mote-try') === '1'; } catch { return false; } };

export function watch(canvas: HTMLCanvasElement, stop: () => void): void {
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault(); stop();
    card.gone = true;
    put('mote-lost', ++card.lost);
    // Taken from a page nobody looks at (phones do that to save power): fresh again when somebody does, and nothing is held against the card.
    if (document.hidden) { document.addEventListener('visibilitychange', () => { if (!document.hidden) location.reload(); }); return; }
    const before = count('mote-hurt');
    put('mote-hurt', ++card.hurt);
    if (!before && keeps()) setTimeout(() => location.reload(), 400); // the browser has to start its graphics process again first
    else sorry();
  });
}

/** Also for a browser that gives no graphics at all after it has lost them. */
export function sorry(): void {
  if (document.getElementById('sorry')) return;
  document.getElementById('oops')?.remove();
  const box = document.createElement('div'), p = document.createElement('p'), b = document.createElement('button');
  box.id = 'sorry'; box.setAttribute('role', 'alert');
  p.textContent = 'The graphics chip gave up on the planet. Closing other tabs and programs can help.';
  b.type = 'button'; b.textContent = 'Try again';
  b.addEventListener('click', () => location.reload());
  box.append(p, b); document.getElementById('ui')!.append(box); b.focus({ preventScroll: true });
}
