/**
 * The planet under two thumbs.
 *
 *   left half    the stick is wherever the thumb comes down, and its base comes along when the thumb runs away. A little: he strolls, to the rim: he runs.
 *   the rest     dragging looks around, out in space it turns the globe. Nothing else: no tap and no rest on the world ever uses a power, for a thumb
 *                comes down there all the time without meaning anything by it.
 *   the pads     the power, at the dot in the middle, from the very press; dragging on the pad aims, and so leads a power that is held. Jump / jet, and in
 *                the air: down.
 *   the line     over the bar: how big the powers are.
 *   the rail     at the right edge: how far away one looks from, from his shoulder to space. It stays where it is left, like the wheel of a mouse.
 *   two fingers  spread or close: the same journey. Both the same way: the sun. A tap of both: go there.
 *
 * A finger decides once what it is and stays that until it leaves. Fingers are followed from
 * their own pointer events and never as a mouse, so everything works at the same time; a mouse beside them still does what it always did.
 */
import type { InputState, ToolId } from '../contracts';
import { fingersOf } from '../actor/input';
import { el } from './dom';
import { ICON, POWER, TOOL_ICON } from './icons';

type Kind = 'ask' | 'look' | 'stick' | 'pinch' | 'sun' | 'cast' | 'jump' | 'down' | 'size' | 'far' | 'spent';
interface Finger { id: number; kind: Kind; x: number; y: number; x0: number; y0: number; px: number; py: number; t0: number; t: number; way: number; mute: boolean }
// t0, t: when the screen felt it, not when a busy page came round to it.
/** Two fingers of which nobody knows yet what they want. */
interface Pair { a: Finger; b: Finger; ax: number; ay: number; bx: number; by: number; t: number; thumbs: boolean; led: boolean }

export interface TouchState { zoom: number; aloft: boolean; dim: boolean; quiet: boolean; live: boolean; tool: ToolId }
export interface Touch {
  readonly layer: HTMLElement;
  /** quiet: the picture is being framed, or the menu is open: fingers may look, nothing else. live: past the title and the fall. */
  update(s: TouchState): void;
  /** Bring the chosen power into view. */
  reveal(i: number): void;
}

const REACH = 50; // px of the stick
const SLOP = 10; // px a finger may tremble before it moves
const TAP = 260; // ms: shorter is a tap
const SKY = 0.56; // from this height on he is too small to be led: one finger has the globe (src/actor/actor.ts, hands)
const RIM = 14, PUSH = 0.22; // px, widths of the screen per s: a thumb that has led its aim to the rim of the screen has no more room; so close to it the view goes on by itself, this fast
const PATIENCE = 170; // frames a press may wait for the ground (src/actor/input.ts) before the pad says no
const TIP = 34; // px at either end of the rail, for its picture (src/ui/ui.css, #away)
const SMALL = 0.5, BIG = 2, RUN = 106, ENDS = 32; // the sizes; px the knob can run, and what is left at either end (src/ui/ui.css, #size)

const buzz = (ms: number): void => { try { navigator.vibrate?.(ms); } catch { /* no motor */ } };
const far = (x: number, y: number): number => Math.hypot(x, y);

export function createTouch(root: HTMLElement, input: InputState, canvas: HTMLElement, wake: () => void, bar: HTMLElement, buttons: HTMLElement[]): Touch {
  const hand = fingersOf(input), layer = el('div', { id: 'touch' }, '', root);
  const stick = el('div', { id: 'stick' }, '<i></i>', layer), knob = stick.firstElementChild as HTMLElement;
  const pads = el('div', { id: 'pads' }, '', layer);
  // How big: a line from a small ring to a big one, on its own over the bar of powers and far from the pad: whoever reaches for the size must never hit the power.
  const size = el('div', { id: 'size', role: 'slider', 'aria-label': 'Size of the powers', 'aria-valuemin': '50', 'aria-valuemax': '200' }, '<i></i><s></s><i></i><u></u><b></b>', layer), sizeKnob = size.children[3] as HTMLElement, sizeText = size.children[4] as HTMLElement;
  // How far away: from his shoulder up to space, one thumb, no steps.
  const away = el('div', { id: 'away', role: 'slider', 'aria-label': 'Distance: from the shoulder to space', 'aria-orientation': 'vertical', 'aria-valuemin': '0', 'aria-valuemax': '100' }, `${ICON.globe}<s></s>${ICON.person}<u></u>`, layer), awayKnob = away.lastElementChild as HTMLElement;
  const pad = (id: string, label: string, icon: string): HTMLElement => el('button', { id, class: 'pad glass', type: 'button', 'aria-label': label, tabindex: '-1' }, icon, pads);
  const cast = pad('cast', 'Use the power', ''), jump = pad('jump', 'Jump, hold to fly', ICON.jump), down = pad('down', 'Come down', ICON.down);

  const fingers = new Map<number, Finger>(), all = (): Finger[] => [...fingers.values()], of = (...k: Kind[]): Finger | undefined => all().find((f) => k.includes(f.kind));
  let now: TouchState = { zoom: 0, aloft: false, dim: false, quiet: false, live: false, tool: 'meteor' };
  let pair: Pair | null = null, owed = false, spun = false, letting = 0, span = 0, mx = 0, my = 0, est = 0, asked = -9e9, base = 1, owing = 0, home = { x: 0, y: 0 };
  const onFoot = (): boolean => now.live && now.zoom < SKY;
  const ndc = (x: number, y: number): [number, number] => { const r = canvas.getBoundingClientRect(); return [((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2]; };

  /* ---------- the stick ---------- */
  const measure = (): void => { const t = stick.style.transform; stick.style.transform = ''; const r = stick.getBoundingClientRect(); home = { x: r.left + r.width / 2, y: r.top + r.height / 2 }; stick.style.transform = t; };
  const rest = (): void => { stick.classList.remove('on', 'run'); stick.style.transform = knob.style.transform = ''; input.move = [0, 0]; input.run = false; };
  const drive = (f: Finger): void => {
    let dx = f.x - f.x0, dy = f.y - f.y0, m = far(dx, dy);
    if (m > REACH) { f.x0 += dx * (1 - REACH / m); f.y0 += dy * (1 - REACH / m); dx *= REACH / m; dy *= REACH / m; m = REACH; } // the base comes along: turning back is felt at once
    stick.style.transform = `translate(${(f.x0 - home.x).toFixed(1)}px, ${(f.y0 - home.y).toFixed(1)}px)`;
    knob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
    // One smooth scale from standing to running: up to 0.62 it is the walk that grows, beyond it the run takes over at the same speed.
    const k = Math.max(0, m / REACH - 0.1) / 0.9, run = k > 0.62, w = run ? 0.32 + (0.68 * (k - 0.62)) / 0.3 : k / 0.62, s = m > 0 ? Math.min(1, w) / m : 0, shaping = input.tool === 'raise' && input.use;
    input.move = [dx * s, -dy * s];
    input.run = run && !shaping; // (running turns "raise" into "sink" with keys; a thumb has the button in the bar for that)
    stick.classList.toggle('run', k > 0.9);
  };

  /* ---------- the size of the powers ---------- */
  const paint = (): void => {
    const v = input.size ?? 1, u = Math.log(v / SMALL) / Math.log(BIG / SMALL);
    sizeKnob.style.transform = `translateX(${(u * RUN).toFixed(1)}px) scale(${(0.44 + 0.56 * u).toFixed(3)})`; size.style.setProperty('--u', u.toFixed(3));
    sizeText.textContent = `${v.toFixed(1).replace('.0', '')}×`; size.setAttribute('aria-valuenow', String(Math.round(v * 100)));
  };
  /** Where on the line the thumb is, 0 to 1. Whoever takes the knob itself keeps it under the thumb, anywhere else it comes there. */
  const slip = (f: Finger, first: boolean): void => {
    const x = f.x - size.getBoundingClientRect().left - ENDS, u = Math.log((input.size ?? 1) / SMALL) / Math.log(BIG / SMALL);
    if (first) base = Math.abs(x - u * RUN) < 24 ? u * RUN - x : 0;
    const to = Math.min(1, Math.max(0, (x + base) / RUN)); setSize(SMALL * (BIG / SMALL) ** to);
  };
  let shut = 0;
  const choosing = (on: boolean, linger = 0): void => { clearTimeout(shut); const go = (): void => { size.classList.toggle('on', on); hand.sizing(on); }; if (linger) shut = window.setTimeout(go, linger); else go(); };
  const setSize = (v: number): void => {
    v = Math.min(BIG, Math.max(SMALL, v));
    if (Math.abs(v - 1) < 0.05) v = 1; // it likes to stop at the usual size
    if (v === (input.size ?? 1)) return;
    if (v === 1 || v === SMALL || v === BIG) buzz(6);
    input.size = v; paint();
  };

  /* ---------- powers ---------- */
  /** No press is ever for nothing: on the sky the power goes to the edge of the land below (src/actor/camera.ts, brink), and if it cannot be used at all the pad shakes its head. */
  const nope = (): void => { owing = 0; buzz(24); cast.animate([0, -6, 5, -3, 0].map((x) => ({ translate: `${x}px 0` })), { duration: 240, easing: 'ease-out' }); };
  const ripple = (x: number, y: number): void => { // "go there": the fingers cover the place, so the answer is drawn round it
    const r = el('div', { class: 'ripple' }, '', layer);
    r.style.translate = `${x}px ${y}px`; // (the finger's colour is the power's)
    r.addEventListener('animationend', () => r.remove());
  };

  /* ---------- two fingers ---------- */
  const couple = (a: Finger, b: Finger, thumbs: boolean): void => { pair = { a, b, ax: a.x, ay: a.y, bx: b.x, by: b.y, t: b.t0, thumbs, led: a.kind === 'look' }; };
  const anchor = (): void => { if (!pair) return; const { a, b } = pair; span = far(a.x - b.x, a.y - b.y) || 1; mx = (a.x + b.x) / 2; my = (a.y + b.y) / 2; };
  const judge = (): void => {
    if (!pair) return;
    const { a, b, thumbs } = pair, ux = pair.bx - pair.ax, uy = pair.by - pair.ay, l = far(ux, uy) || 1, dax = a.x - pair.ax, day = a.y - pair.ay, dbx = b.x - pair.bx, dby = b.y - pair.by;
    const ra = -(dax * ux + day * uy) / l, rb = (dbx * ux + dby * uy) / l, da = far(dax, day), db = far(dbx, dby), open = Math.abs(ra + rb), pan = far(dax + dbx, day + dby) / 2, walks = !thumbs && !!of('stick');
    if (thumbs) { // came down together, one on either side: walking and looking, unless both clearly go for or from one another
      if (Math.max(a.t, b.t) - pair.t > 700 || Math.max(da, db) > 90) { pair = null; return; }
      const need = l > 0.45 * Math.max(innerWidth, innerHeight) ? 30 : 16;
      if (ra * rb <= 0 || Math.min(Math.abs(ra), Math.abs(rb)) < need || Math.abs(ra) < 0.86 * da || Math.abs(rb) < 0.86 * db) return;
    } else if (pair.led && Math.min(Math.abs(ra), Math.abs(rb)) < 6) return; // one of them was looking round already and still is, the other only lies there
    else if (walks) { if (ra * rb <= 0 || Math.min(Math.abs(ra), Math.abs(rb)) < 14 || open < 44) return; } // on foot it takes a clear gesture
    else if (!(open > (now.zoom > SKY ? 10 : 20) && open > 1.8 * pan)) {
      if (pan > 16 && pan > 2 * open && Math.min(da, db) > 12) begin('sun');
      return;
    }
    begin('pinch');
    const real = span; span = Math.max(1, l + Math.sign(ra + rb) * Math.min(open, 20)); widen(span, real); // what went beyond the first 20 px counts already
  };
  const widen = (from: number, to: number): void => { const d = -Math.log(to / from) * 1.8; span = to; if (d) { est = Math.min(1, Math.max(0, est + d)); owed = true; } };
  const begin = (kind: 'pinch' | 'sun'): void => {
    for (const f of [pair!.a, pair!.b]) { if (f.kind === 'stick') rest(); f.kind = kind; f.mute = true; }
    look(); anchor(); est = height();
    // From space the fingers go down to what is between them. About the middle of the picture: to him, or, if the globe has been turned, to what it was turned to.
    const r = canvas.getBoundingClientRect(), aside = far(mx - r.left - r.width / 2, my - r.top - r.height / 2) > 0.2 * Math.min(r.width, r.height), landing = kind === 'pinch' && now.zoom > 0.5;
    hand.aim(landing && aside ? ndc(mx, my) : null, landing && !aside && !spun);
  };
  /** How high he wants to be: while the camera is still on its way there, the place it is going to counts. */
  const height = (): number => (performance.now() - asked < 2600 ? est : now.zoom);
  /** The thumb on the rail. As with the size: the knob itself stays under the thumb, anywhere else it comes there. Very near an end it means the end. */
  const climb = (f: Finger, first: boolean): void => {
    const r = away.getBoundingClientRect(), run = r.height - 2 * TIP, u = (r.bottom - TIP - f.y) / run;
    if (first) { const v = height(); base = Math.abs(u - v) * run < 24 ? v - u : 0; if (now.zoom > 0.5) hand.aim(null, !spun); }
    let to = Math.min(1, Math.max(0, u + base)); if (to < 0.025) to = 0; else if (to > 0.975) to = 1;
    if (to !== est || first) { if ((to === 0 || to === 1) && to !== est) buzz(6); est = to; owed = true; }
  };

  /* ---------- a finger comes, goes along, leaves ---------- */
  /** A finger that only lies on the view has it already: nobody else turns it then. */
  const look = (): void => hand.hold(!!of('look', 'ask'));
  /** The pad under the finger, or so close to it that nothing else can have been meant. The power is no wider than one sees it: beside it is not on it. */
  const padAt = (x: number, y: number): HTMLElement | null => {
    if (!now.live || now.quiet || root.classList.contains('hidden-ui')) return null;
    let best: HTMLElement | null = null, least = 10;
    for (const p of [cast, jump, down]) {
      if (getComputedStyle(p).visibility === 'hidden') continue;
      const r = p.getBoundingClientRect(), d = far(x - r.left - r.width / 2, y - r.top - r.height / 2) - (p === cast ? p.offsetWidth / 2 - 10 : r.width / 2);
      if (d < least) { least = d; best = p; }
    }
    return best;
  };
  const start = (e: PointerEvent, on: Element | null): void => {
    const x = e.clientX, y = e.clientY, t = e.timeStamp, f: Finger = { id: e.pointerId, kind: 'ask', x, y, x0: x, y0: y, px: x, py: y, t0: t, t, way: 0, mute: now.quiet || !now.live }, p = on === size || on === away ? on : (padAt(x, y) ?? on);
    wake();
    if (p === cast) { if (of('cast', 'pinch')) { f.kind = 'spent'; if (!of('cast')) nope(); } else { f.kind = 'cast'; letting = 0; hand.aim(null); hand.press(); owing = 1; cast.classList.add('down'); buzz(8); } }
    else if (p === jump) { f.kind = 'jump'; input.jump = true; jump.classList.add('down'); }
    else if (p === down) { f.kind = 'down'; input.dive = true; down.classList.add('down'); }
    else if (p === away) { if (of('pinch', 'far', 'cast') && now.zoom > 0.5) f.kind = 'spent'; else { f.kind = 'far'; away.classList.add('on'); climb(f, true); } }
    else if (p === size) { f.kind = 'size'; choosing(true); slip(f, true); }
    else {
      const strip = bar.getBoundingClientRect(), near = now.live && y > strip.top - 10 && y < strip.bottom + 14 && x > strip.left && x < strip.right;
      const mates = all().filter((g) => g.kind === 'ask' || g.kind === 'look'), walker = of('stick');
      if (near) f.kind = 'spent'; // just missed the bar
      else if (mates.length && of('cast')) f.kind = 'spent'; // no journey while a power is being held
      else if (of('pinch', 'sun') || mates.length > 1) { f.kind = 'spent'; if (!of('pinch', 'sun')) pair = null; } // three of them: that is not "go there"
      else if (mates.length) {
        const left = onFoot() && !f.mute && !walker && x < innerWidth / 2;
        if (left && (mates[0].way > SLOP || t - mates[0].t0 > 180)) f.kind = 'stick'; // looking about, and now walking as well
        else { if (left) f.kind = 'stick'; else mates[0].mute = f.mute = true; couple(mates[0], f, left); }
      } else if (onFoot() && !f.mute && !walker && x < innerWidth / 2) f.kind = 'stick';
      else if (walker && t - walker.t0 < 180 && walker.way < SLOP) couple(walker, f, true);
    }
    fingers.set(f.id, f);
    if (f.kind === 'ask') look();
    if (f.kind === 'stick') { measure(); stick.classList.add('on'); drive(f); }
  };
  const move = (e: PointerEvent): void => {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    const dt = Math.max(1, e.timeStamp - f.t) / 1000;
    f.px = f.x; f.py = f.y; f.x = e.clientX; f.y = e.clientY; f.t = e.timeStamp;
    f.way = Math.max(f.way, far(f.x - f.x0, f.y - f.y0));
    if (pair && (pair.a === f || pair.b === f)) {
      if (f.kind !== 'pinch' && f.kind !== 'sun') judge();
      else {
        const s0 = span, x0 = mx, y0 = my;
        anchor();
        if (f.kind === 'pinch') widen(s0, span);
        else { input.sunDrag[0] += (mx - x0) * 0.008; input.sunDrag[1] += (my - y0) * 0.008; input.sunHeld = true; }
        return;
      }
    }
    const dx = f.x - f.px, dy = f.y - f.py, two = pair && !pair.thumbs && (pair.a === f || pair.b === f);
    if (two && (f.kind === 'ask' || (f.kind === 'look' && now.zoom > SKY))) { if (f.way < 70) return; pair = null; } // as long as nobody knows what the two of them want, nothing turns: the way down has to begin where they were set
    if (f.kind === 'ask' && f.way > SLOP) { // from here on it looks, and only looks. The few px it took to find that out are not looked: no leap at the start
      f.kind = 'look'; look(); const r = 1 - SLOP / Math.max(SLOP, far(f.x - f.x0, f.y - f.y0)); hand.turn((f.x - f.x0) * r, (f.y - f.y0) * r, dt);
    } else if (f.kind === 'look') { hand.turn(dx, dy, dt); spun ||= now.zoom > 0.5; }
    else if (f.kind === 'stick') drive(f);
    else if (f.kind === 'cast' && f.way > SLOP) { hand.hold(true); hand.turn(dx, dy, dt); spun ||= now.zoom > 0.5; } // the thumb on the pad aims on: that is how a power is led
    else if (f.kind === 'size') { if (f.way > 3) slip(f, false); }
    else if (f.kind === 'far') { if (f.way > 3) climb(f, false); }
  };
  const end = (e: { pointerId: number; type: string; timeStamp: number }): void => {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    fingers.delete(e.pointerId);
    wake();
    const t = e.timeStamp, lifted = e.type === 'pointerup', quick = t - f.t0 < TAP && f.way < SLOP;
    if (f.kind === 'stick') rest();
    else if (f.kind === 'look' || f.kind === 'ask') look();
    else if (f.kind === 'cast') { hand.lift(); cast.classList.remove('down'); hand.hold(!!of('look', 'ask'), false); }
    else if (f.kind === 'jump') { input.jump = false; jump.classList.remove('down'); }
    else if (f.kind === 'down') { input.dive = false; down.classList.remove('down'); }
    else if (f.kind === 'far') { away.classList.remove('on'); letting = 4; }
    else if (f.kind === 'size') choosing(false, quick ? 1100 : 600);
    if (pair && (pair.a === f || pair.b === f)) {
      if (f.kind === 'pinch') letting = 4; // (frames: the last of the way down is still on its way)
      const g = pair.a === f ? pair.b : pair.a;
      if (f.kind === 'sun') input.sunHeld = false;
      else if (f.kind !== 'pinch' && !pair.thumbs && lifted && t - pair.t < 320 && f.way < SLOP && g.way < SLOP && now.live && !now.quiet) { const p = ndc((f.x + g.x) / 2, (f.y + g.y) / 2); hand.aim(null); input.go = p; ripple((f.x + g.x) / 2, (f.y + g.y) / 2); }
      if (!pair.thumbs || f.kind === 'pinch' || f.kind === 'sun') { if (g.kind !== 'look') g.kind = 'spent'; g.mute = true; } // the finger that stays has said what it had to say
      pair = null; look();
    }
  };
  /** Nobody is left hanging: a call comes in, the tab changes, the phone turns, a gesture of the system takes the fingers away. */
  const letGo = (): void => { for (const f of all()) end({ pointerId: f.id, type: 'pointercancel', timeStamp: performance.now() }); pair = null; rest(); hand.hold(false); hand.aim(null); choosing(false); away.classList.remove('on'); owing = 0; input.jump = input.dive = false; };

  const byFinger = (e: PointerEvent): boolean => e.pointerType !== 'mouse';
  canvas.addEventListener('pointerdown', (e) => {
    if (!byFinger(e)) return;
    if (root.classList.contains('gone') || now.live) e.preventDefault(); // no mouse in its shadow
    if (!now.live && root.classList.contains('gone')) { hand.hurry(); return; } // still falling: get on with it
    start(e, null);
  });
  layer.addEventListener('pointerdown', (e) => { if (byFinger(e)) { e.preventDefault(); start(e, (e.target as Element).closest('.pad, #size, #away')); } });
  addEventListener('pointermove', move);
  addEventListener('pointerup', end); addEventListener('pointercancel', end);
  addEventListener('blur', letGo); addEventListener('pagehide', letGo);
  document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); });
  addEventListener('resize', () => { letGo(); shownAt = -1; requestAnimationFrame(() => { measure(); slide(sx, false); reveal(Math.max(0, buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true')), false); }); });
  // The screen itself knows how many fingers there are. If it says none, there are none.
  for (const k of ['touchend', 'touchcancel'] as const) addEventListener(k, (e) => { if (!e.touches.length) setTimeout(() => { if (all().some((f) => f.t0 < e.timeStamp - 1)) letGo(); }, 0); }, { passive: true }); // (not one that has come down since)
  // The browser keeps its hands off: no scrolling, no reload by pulling, no enlarging, no menu after a long press, no "back" from the edge on an iPhone.
  canvas.addEventListener('touchstart', (e) => { if (e.cancelable && root.classList.contains('gone')) e.preventDefault(); }, { passive: false });
  addEventListener('touchmove', (e) => { if (e.cancelable && !(e.target as Element).closest?.('#menu')) e.preventDefault(); }, { passive: false });
  addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });

  /* ---------- the bar: one row that slides under the thumb ---------- */
  // Browsers slide and click only for the one finger that is on the screen. Here the other one is walking: so it is done by hand.
  const rail = el('div', { class: 'rail' }, '', bar); rail.append(...buttons);
  let sx = 0, grab: { id: number; x: number; s: number; way: number; v: number; t: number; last: number; on: HTMLElement | null } | null = null, tapped = -9e9;
  const room = (): number => Math.min(0, bar.clientWidth - rail.offsetWidth);
  const slide = (x: number, soft: boolean): void => { sx = Math.min(0, Math.max(room(), x)); rail.style.transition = soft ? '' : 'none'; rail.style.transform = `translateX(${sx}px)`; bar.classList.toggle('more-l', sx < -4); bar.classList.toggle('more-r', sx > room() + 4); };
  const reveal = (i: number, soft = true): void => { const b = buttons[i]; if (!b || grab) return; const c = b.offsetLeft + b.offsetWidth / 2; if (soft && c + sx > 62 && c + sx < bar.clientWidth - 62) return; slide(bar.clientWidth / 2 - c, soft); };
  rail.addEventListener('pointerdown', (e) => {
    if (!byFinger(e) || grab) return;
    e.preventDefault(); wake();
    sx = new DOMMatrix(getComputedStyle(rail).transform).m41 || 0; // caught in the middle of a slide it stops under the finger
    rail.style.transition = 'none'; rail.style.transform = `translateX(${sx}px)`;
    grab = { id: e.pointerId, x: e.clientX, s: sx, way: 0, v: 0, t: e.timeStamp, last: e.clientX, on: (e.target as Element).closest('button') };
    grab.on?.classList.add('held');
  });
  addEventListener('pointermove', (e) => {
    if (!grab || e.pointerId !== grab.id) return;
    const d = e.clientX - grab.x, dt = Math.max(1, e.timeStamp - grab.t);
    grab.way = Math.max(grab.way, Math.abs(d)); grab.v += ((e.clientX - grab.last) / dt - grab.v) * 0.5; grab.t = e.timeStamp; grab.last = e.clientX;
    if (grab.way < 8) return;
    grab.on?.classList.remove('held'); grab.on = null;
    let x = grab.s + d; const lo = room();
    if (x > 0) x = (1 - Math.exp(-x / 90)) * 34; else if (x < lo) x = lo - (1 - Math.exp((x - lo) / 90)) * 34; // past the end it gives, less and less
    sx = x; rail.style.transform = `translateX(${x.toFixed(1)}px)`;
  });
  const drop = (e: PointerEvent): void => {
    if (!grab || e.pointerId !== grab.id) return;
    const g = grab; grab = null; tapped = performance.now(); g.on?.classList.remove('held');
    if (g.on && e.type === 'pointerup') { const i = buttons.indexOf(g.on), was = input.tool, t = (g.on.dataset.tool ?? 'meteor') as ToolId; input.tool = t === 'raise' && was === 'raise' ? 'dig' : t; reveal(i); } // the land once more: down instead of up
    else slide(sx + (e.timeStamp - g.t < 60 ? g.v * 260 : 0), true);
  };
  addEventListener('pointerup', drop); addEventListener('pointercancel', drop);
  rail.addEventListener('click', (e) => { if (performance.now() - tapped < 700) e.stopPropagation(); }, true);
  // The other buttons (menu, sound): with one thumb on the stick a browser makes no click of a tap.
  let due: { id: number; b: HTMLElement } | null = null, made = -9e9;
  root.addEventListener('pointerdown', (e) => { const b = (e.target as Element).closest<HTMLElement>('button, a'); due = byFinger(e) && b && !e.isPrimary && !b.closest('.rail, #touch') ? { id: e.pointerId, b } : null; });
  root.addEventListener('pointerup', (e) => { if (due && e.pointerId === due.id && document.elementFromPoint(e.clientX, e.clientY)?.closest('button, a') === due.b) { due.b.click(); made = performance.now(); } due = null; });
  root.addEventListener('click', (e) => { if (e.isTrusted && performance.now() - made < 500) { e.stopPropagation(); e.preventDefault(); } }, true);

  requestAnimationFrame(() => { measure(); slide(0, false); });
  paint();
  let was = '', tool: ToolId | null = null, sized = 1, seen = 0, shownAt = -1;
  return {
    layer,
    reveal: (i) => reveal(i),
    update(s) {
      now = s;
      const t = performance.now(), dt = Math.min(50, t - seen), idle = s.dim && fingers.size === 0, key = `${idle}|${s.zoom > SKY}|${s.aloft}|${s.quiet}`;
      hand.veil(s.quiet || root.classList.contains('hidden-ui')); // no mark on the land in a photograph
      const aims = of('cast');
      if (aims && aims.way > SLOP) { // out of room: on it goes
        const x = aims.x > innerWidth - RIM && aims.x > aims.x0 + 20 ? 1 : 0, y = aims.y > innerHeight - RIM && aims.y > aims.y0 + 20 ? 0.5 : 0;
        if (x || y) { const v = (PUSH * innerWidth * dt) / 1000; hand.turn(x * v, y * v, dt / 1000); }
      }
      if (input.use) owing = 0; else if (owing && ++owing > PATIENCE) nope();
      if (s.zoom < 0.3) spun = false;
      if (letting && !--letting && !of('pinch', 'far')) hand.aim(null);
      seen = t; if (owed) { input.zoomTo = est; owed = false; asked = t; } // a frame late on purpose: the camera has to know the place before it hears of the journey
      const u = of('far', 'pinch') ? est : s.zoom; if (Math.abs(u - shownAt) > 0.0015) { shownAt = u; awayKnob.style.transform = `translateY(${(-u * (away.offsetHeight - 2 * TIP)).toFixed(1)}px)`; away.setAttribute('aria-valuenow', String(Math.round(u * 100))); }
      const walker = of('stick'); if (walker && input.run && input.tool === 'raise' && input.use) drive(walker);
      if (input.tool !== tool) { tool = input.tool; cast.innerHTML = TOOL_ICON[tool]; layer.style.setProperty('--c', POWER[tool][2]); }
      if ((input.size ?? 1) !== sized) { sized = input.size ?? 1; paint(); }
      if (key === was) return;
      was = key;
      layer.classList.toggle('dim', idle); layer.classList.toggle('space', s.zoom > SKY);
      if (s.zoom > SKY) { const f = of('stick'); if (f) { f.kind = 'spent'; rest(); } }
      down.classList.toggle('on', s.aloft && s.zoom <= SKY);
      if (!s.aloft && input.dive) { input.dive = false; down.classList.remove('down'); }
    },
  };
}
