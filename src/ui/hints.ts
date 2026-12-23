/** One short sentence at a time, gone the moment the visitor has done the thing. Never talks while the world is ending. */
import { type Bus, type Frame, MIGHT, type ToolId } from '../contracts';
import { len } from '../math';
import { el, store } from './dom';

interface Seen { looked: number; ground: number; walked: number; used: number; aloft: number; back: number; dived: number; zoom: number; calm: number; sized: boolean }
/** What is in the visitor's hand: fingers, a mouse the game holds, or a pointer that stays free. */
export type Hand = 'touch' | 'held' | 'free';
interface Hint { id: string; text(hand: Hand, tool: ToolId): string; when(s: Seen): boolean; done(s: Seen): boolean }
/** For thumbs: shorter, said once, and standing where the thumb belongs (`at`; src/ui/ui.css). */
interface Tip { id: string; at: string; text(tool: ToolId): string; when(s: Seen): boolean; done(s: Seen): boolean }

const k = (t: string): string => `<kbd class="key">${t}</kbd>`, dot = '<i>·</i>';
const DEED: Record<ToolId, string> = {
  meteor: 'call down a meteor', volcano: 'raise a volcano', twister: 'let a twister loose', storm: 'gather a storm', wave: 'call a great wave', hole: 'open a black hole', life: 'make everything grow', mend: 'turn back time', feast: 'light up the night',
  raise: 'raise the land', dig: 'sink the land', rain: 'let it rain', seed: 'plant trees',
};
const TIPS: Tip[] = [
  { id: 'move', at: 'stick', text: () => 'Drag here to walk', when: () => true, done: (s) => s.walked > 4 },
  { id: 'look', at: 'look', text: () => 'Drag here to look around', when: () => true, done: (s) => s.looked > 0.5 },
  { id: 'power', at: 'cast', text: (t) => `Aim with the middle of the screen, ${/^(twister|storm|hole|raise|dig)$/.test(t) ? 'hold' : 'press'} to ${t === 'meteor' ? 'drop a meteor' : DEED[t]}`, when: () => true, done: (s) => s.used > 0 },
  { id: 'down', at: 'down', text: () => 'Hold to come down', when: (s) => s.aloft > 4, done: (s) => s.dived > 0.2 || s.back > 0 },
  { id: 'fly', at: 'jump', text: () => 'Tap to jump, hold to fly', when: (s) => s.aloft === 0 && s.ground > 12, done: (s) => s.back > 0 || s.aloft > 1.5 },
  { id: 'zoom', at: 'away', text: () => 'Slide up to see the whole planet', when: (s) => s.ground > 18, done: (s) => s.zoom > 0.45 },
  { id: 'size', at: 'size', text: () => 'Slide for bigger powers', when: (s) => s.used > 0, done: (s) => s.sized },
];
/** Six sentences are all a visitor ever gets, the best one first: a power, its size, move, fly, down, leave. The rest is in the menu. */
const HINTS: Hint[] = [
  { id: 'power', text: (_, t) => `Click anywhere to ${DEED[t]}`, when: () => true, done: (s) => s.used > 0 },
  { id: 'size', text: () => `Hold ${k('T')} and scroll: bigger or smaller powers`, when: (s) => s.used > 0, done: (s) => s.sized },
  { id: 'move', text: (h) => `${k('W')}${k('A')}${k('S')}${k('D')} to walk ${dot} ${h === 'held' ? 'mouse' : /\bOPR\//.test(navigator.userAgent) ? 'wheel button or screen edge' : 'right button or screen edge'} to look`, when: () => true, done: (s) => s.walked > 5 },
  { id: 'down', text: () => `${k('C')} to come down`, when: (s) => s.aloft > 4, done: (s) => s.dived > 0.2 || s.back > 0 }, // also for whoever hangs in the air by accident
  { id: 'fly', text: () => `Hold ${k('Space')} to fly, ${k('C')} to come down`, when: (s) => s.aloft === 0 && s.ground > 14, done: (s) => s.back > 0 },
  { id: 'zoom', text: () => 'Scroll out to see your whole planet', when: (s) => s.ground > 26, done: (s) => s.zoom > 0.45 },
];

/** quiet: the picture belongs to something else now. dives: the way down is being asked for. */
export interface Hints { update(f: Frame, hand: Hand, quiet: boolean, dives: boolean): void; /** Which one is up, '' = none. */ now(): string }

export function createHints(root: HTMLElement, bus: Bus): Hints {
  const box = el('div', { id: 'hint', class: 'glass', role: 'status', 'aria-live': 'polite' }, '', root);
  const known = new Set((store.get('hints') ?? '').split(',').filter(Boolean));
  const shown = new Map<string, number>(), times = (h: Hint): number => shown.get(h.id) ?? 0;
  const s: Seen = { looked: 0, ground: 0, walked: 0, used: 0, aloft: 0, back: 0, dived: 0, zoom: 0, calm: 99, sized: store.get('size') === '1' };
  let cur: Hint | Tip | null = null, was: number[] | null = null, age = 0, rest = 0;
  const hush = (): void => { s.calm = 0; }; // from the press on, the picture belongs to the power
  bus.on('meteorLaunch', hush); bus.on('impact', hush); bus.on('power', hush);

  const hide = (): void => { box.classList.remove('show'); cur = null; };
  return {
    now: () => cur?.id ?? '',
    update(f, hand, quiet, dives) {
      const dt = f.realDt, landed = f.started && f.zoom < 0.06, thumbs = hand === 'touch';
      if (thumbs && landed) { const v = f.cam.fwd; if (was && s.ground > 0.5) s.looked += Math.max(0, Math.hypot(v[0] - was[0], v[1] - was[1], v[2] - was[2]) - 0.004); was = [...v]; }
      if (landed) s.ground += dt;
      s.calm += dt;
      if (MIGHT.now !== 1) s.sized = true;
      if (f.player.grounded && landed) s.walked += Math.min(len(f.player.vel), 14) * dt;
      if (f.using) { s.used += dt; s.calm = 0; }
      if (!f.player.grounded && !f.player.swimming && landed) { s.aloft += dt; if (dives) s.dived += dt; } else { if (s.aloft > 2.5 && f.player.grounded) s.back++; s.aloft = 0; }
      if (s.ground > 3) s.zoom = Math.max(s.zoom, f.zoom);
      quiet ||= f.omens?.some((o) => o.power > 0.05) ?? false; // while the sky is busy nobody reads

      // Hanging in the air without knowing the way down cannot wait for its turn.
      const stuck = s.aloft > 4 && !known.has('down') && (shown.get('down') ?? 0) < 2;
      if (stuck) { if (cur && cur.id !== 'down') hide(); rest = Math.min(rest, 0); }
      if (thumbs && !landed) { if (cur) { hide(); rest = 1.5; } return; } // out in space these sentences point at nothing
      if (cur) {
        age += dt;
        if (cur.done(s)) { known.add(cur.id); store.set('hints', [...known].join(',')); hide(); rest = thumbs ? 0.7 : 2.6; }
        else if (age > (thumbs ? 6 : 9) || quiet || s.calm < 6 || (cur.id === 'down' && s.aloft === 0)) { if (thumbs && age > 3) { known.add(cur.id); store.set('hints', [...known].join(',')); } hide(); rest = thumbs ? 1.5 : 4; }
        return;
      }
      rest -= dt;
      if (rest > 0 || quiet || !f.started || s.ground < 1.2 || s.calm < 10) return;
      if (thumbs) {
        for (const h of TIPS) {
          if (known.has(h.id) || (stuck && h.id !== 'down')) continue;
          if (h.done(s)) { known.add(h.id); continue; }
          if (!h.when(s)) continue;
          cur = h; age = 0; box.textContent = h.text(f.tool); box.dataset.at = h.at; box.classList.add('show');
          return;
        }
        return;
      }
      const fresh = HINTS.some((h) => !known.has(h.id) && h.id !== 'down' && times(h) === 0); // nothing is said twice before everything was said once
      for (const h of HINTS) {
        if (known.has(h.id) || (stuck ? h.id !== 'down' : times(h) > (fresh ? 0 : 1))) continue;
        if (h.done(s)) { known.add(h.id); continue; }
        if (!h.when(s)) continue;
        cur = h; age = 0;
        shown.set(h.id, times(h) + 1);
        box.innerHTML = h.text(hand, f.tool);
        box.classList.add('show');
        return;
      }
    },
  };
}
