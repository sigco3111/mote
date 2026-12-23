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
  meteor: '운석 떨어뜨리기', volcano: '화산 만들기', twister: '회오리 일으키기', storm: '폭풍 일으키기', wave: '거대한 파도 일으키기', hole: '블랙홀 열기', life: '생명 되살리기', mend: '시간 되감기', feast: '밤하늘 밝히기',
  raise: '땅 높이기', dig: '땅 낮추기', rain: '비 내리기', seed: '나무 심기',
};
const TIPS: Tip[] = [
  { id: 'move', at: 'stick', text: () => '여기를 끌어서 이동하세요', when: () => true, done: (s) => s.walked > 4 },
  { id: 'look', at: 'look', text: () => '여기를 끌어서 시점을 바꾸세요', when: () => true, done: (s) => s.looked > 0.5 },
  { id: 'power', at: 'cast', text: (t) => `화면 중앙으로 조준하고 ${/^(twister|storm|hole|raise|dig)$/.test(t) ? '버튼 길게 누르기' : '버튼 누르기'}: ${DEED[t]}`, when: () => true, done: (s) => s.used > 0 },
  { id: 'down', at: 'down', text: () => '길게 눌러 아래로 내려가세요', when: (s) => s.aloft > 4, done: (s) => s.dived > 0.2 || s.back > 0 },
  { id: 'fly', at: 'jump', text: () => '짧게 누르면 점프, 길게 누르면 비행', when: (s) => s.aloft === 0 && s.ground > 12, done: (s) => s.back > 0 || s.aloft > 1.5 },
  { id: 'zoom', at: 'away', text: () => '위로 밀면 행성 전체가 보여요', when: (s) => s.ground > 18, done: (s) => s.zoom > 0.45 },
  { id: 'size', at: 'size', text: () => '밀어서 능력 크기를 키우세요', when: (s) => s.used > 0, done: (s) => s.sized },
];
/** Six sentences are all a visitor ever gets, the best one first: a power, its size, move, fly, down, leave. The rest is in the menu. */
const HINTS: Hint[] = [
  { id: 'power', text: (_, t) => `클릭해서 능력 사용: ${DEED[t]}`, when: () => true, done: (s) => s.used > 0 },
  { id: 'size', text: () => `${k('T')}를 누른 채 휠로 능력 크기 조절`, when: (s) => s.used > 0, done: (s) => s.sized },
  { id: 'move', text: (h) => `${k('W')}${k('A')}${k('S')}${k('D')} 이동 ${dot} ${h === 'held' ? '마우스' : /\bOPR\//.test(navigator.userAgent) ? '휠 버튼 또는 화면 가장자리' : '오른쪽 버튼 또는 화면 가장자리'}로 시점 이동`, when: () => true, done: (s) => s.walked > 5 },
  { id: 'down', text: () => `${k('C')}로 아래로 내려가기`, when: (s) => s.aloft > 4, done: (s) => s.dived > 0.2 || s.back > 0 }, // also for whoever hangs in the air by accident
  { id: 'fly', text: () => `${k('Space')}를 길게 눌러 비행, ${k('C')}로 내려가기`, when: (s) => s.aloft === 0 && s.ground > 14, done: (s) => s.back > 0 },
  { id: 'zoom', text: () => '휠을 뒤로 굴리면 행성 전체가 보여요', when: (s) => s.ground > 26, done: (s) => s.zoom > 0.45 },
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
