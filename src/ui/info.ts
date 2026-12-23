/** ?info: a small box with everything that is needed to understand how the planet runs on somebody's computer, as text to copy. Nobody else ever sees it. */
import { card } from '../perf/card';
import { el } from './dom';

export function infoBox(root: HTMLElement): void {
  const box = el('div', { id: 'info' }, '<pre></pre><button type="button">Copy</button>', root), text = box.firstElementChild as HTMLElement, copy = box.lastElementChild as HTMLButtonElement;
  const frames: Array<[at: number, ms: number]> = []; let last = 0, moving = true;
  const s = (ms: number): string => (ms ? `${(ms / 1000).toFixed(1)} s` : 'not yet');
  const report = (): string => {
    const now = performance.now(), n = card.now, five = frames.filter((f) => now - f[0] < 5000), one = five.filter((f) => now - f[0] < 1000), rate = (a: typeof five): string => (a.length ? (1000 / (a.reduce((x, f) => x + f[1], 0) / a.length)).toFixed(a.length < 12 ? 1 : 0) : '0');
    return [
      `card     ${card.name || 'unknown'}`,
      `class    ${card.cls} (${card.kind})`,
      `measured ${card.ratio ? `${card.ratio.toFixed(1)} x the time of an RTX 4060 Ti` : 'not yet'}`,
      `grade    ${n.quality ? `${n.quality} / sharp ${n.sharp} / ${n.lean ? 'lean' : 'full'}` : 'not yet'}`,
      `picture  ${n.size || '-'}, window ${innerWidth}x${innerHeight} @${+devicePixelRatio.toFixed(2)}`,
      `speed    ${rate(one)} fps, ${rate(five)} over 5 s, longest frame ${Math.round(Math.max(0, ...five.map((f) => f[1])))} ms`,
      `start    first picture ${s(card.seenAt)}, all ready ${s(card.builtAt)}`,
      `lost     ${card.lost} x${card.gone ? ', just now' : ''}`,
      `browser  ${navigator.userAgent.replace(/^Mozilla\/5\.0 /, '')}`,
    ].join('\n');
  };
  const beat = (t: number): void => { if (last) frames.push([t, t - last]); last = t; while (frames.length && t - frames[0][0] > 5000) frames.shift(); requestAnimationFrame(beat); };
  requestAnimationFrame(beat);
  document.addEventListener('visibilitychange', () => { last = 0; });
  const show = (): void => { if (moving) text.textContent = report(); };
  show(); setInterval(show, 500);
  // The game would take the press, and new numbers would undo the selection.
  for (const e of ['mousedown', 'pointerdown', 'click', 'wheel', 'touchstart']) box.addEventListener(e, (x) => x.stopPropagation(), { passive: true });
  document.addEventListener('selectionchange', () => { const q = getSelection(); moving = !q || q.isCollapsed || !box.contains(q.anchorNode); });
  box.addEventListener('keydown', (e) => e.stopPropagation());
  copy.addEventListener('click', () => {
    const say = (t: string): void => { copy.textContent = t; setTimeout(() => { copy.textContent = 'Copy'; }, 1400); };
    const byHand = (): void => { const r = document.createRange(); r.selectNodeContents(text); const q = getSelection(); q?.removeAllRanges(); q?.addRange(r); say(document.execCommand('copy') ? 'Copied' : 'Press Ctrl + C'); };
    if (navigator.clipboard) navigator.clipboard.writeText(report()).then(() => say('Copied'), byHand); else byHand();
    copy.blur();
  });
}
