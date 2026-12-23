/**
 * The way out, top left. The planet is a guest on a site (hosted somewhere under /play/); a visitor who has seen enough goes back
 * to exactly where they were. Anywhere else, and inside an article's frame, there is nothing to go back to and nothing is shown.
 */
import { el } from './dom';
import { ICON } from './icons';

let marked = false;
/**
 * "Back" by accident: Opera reads it out of a drag with the right button, others have it on a thumb button or on Alt + Left. So the visit gets an entry of its
 * own in the browser's history: the first step back only takes that one away and nothing is lost; the next press of anything puts it back. Twice in a row leaves.
 */
export function stay(tell: () => void, now: boolean): void {
  if (window.self !== window.top) return; // (in a frame it would be the article's history)
  const mark = (): void => { removeEventListener('pointerdown', mark, true); removeEventListener('keydown', mark, true); if (!marked) { marked = true; history.pushState({ mote: 1 }, ''); } };
  const soon = (): void => { addEventListener('pointerdown', mark, true); addEventListener('keydown', mark, true); };
  if (now) mark(); else soon(); // a browser only counts entries made by a visitor who has touched the page
  addEventListener('popstate', () => { if (!marked) return; marked = false; tell(); soon(); });
}

export function wayOut(root: HTMLElement): HTMLElement | null {
  if (!location.pathname.includes('/play/') || window.self !== window.top) return null;
  const from = document.referrer, own = from.startsWith(location.origin + '/') && new URL(from).pathname !== location.pathname;
  const box = el('div', { id: 'exit', class: 'glass fade' }, '', root);
  const a = el('a', { href: own ? from : '/', 'aria-label': 'Back', title: 'Back' }, ICON.close, box);
  a.addEventListener('click', (e) => {
    if (!own || history.length < 2 || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    history.go(marked ? -2 : -1); // the page they left is still alive in the browser, scrolled to where it was
  });
  return box;
}
