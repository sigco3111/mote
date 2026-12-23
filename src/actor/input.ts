/**
 * Keyboard, mouse and game pad -> InputState. Every source writes only when it changes, so touch controls
 * (src/ui/touch.ts) can write into the same object and simply win while they are being used. What a finger means is decided there; how a look by
 * finger turns the view, and what a power held by a finger works on, is in here (Fingers, at the end of the mouse part).
 *
 * With a mouse the game holds the pointer, like any game on this machine: moving it turns the view, a dot a little above the middle aims.
 *   left    the power, from the very frame of the press. On the sky it strikes the edge of the land below: no press is ever for nothing.
 *   right   held and moved: the sun. Clicked in place: go there.        wheel   from the shoulder to space and back.
 *   Some browsers (Opera) keep the right button for gestures of their own, so nothing depends on it: T held has the sun too, G goes there.
 *   Out in space the dot is a pointer that wanders over the picture; pushed against the edge it turns the globe.
 *   Esc or Tab give the pointer back, a click on the world (or Esc again) takes it once more; that click does nothing else.
 * Where the browser does not lend the pointer (some frames, Safari), or the visitor chose "Free pointer" in the menu, it stays free: it means
 * what it points at, the right button turns the view, and a drag on the sky has the sun. Nothing else changes.
 * No click is ever lost: one shorter than a frame still counts as one, two quick ones count as two.
 *
 * Keys go by their place on the keyboard (e.code), so WASD sits right on Turkish Q and F, French and German boards too.
 */
import { type InputState, POWERS, type ToolId } from '../contracts';
import { clamp } from '../math';

export const TOOLS: ToolId[] = POWERS;

export const DRAG = 0.0042; // rad per px, a look by dragging
const CAUGHT = 0.0016, SUN = 0.005; // the same with a caught pointer; what sunDrag counts in
const SLOP = 5, CLICK = 0.32; // px and s: a right press within both is a click ("go there"), beyond them a look
const TAP = 0.2; // s, the shortest use of a power: enough to see what a click does
const STILL = 0.18; // s: a press that rests on the open sky longer than this means a power, not the sun
const SWEEP = 1.92, STEEP = 0.75, CALM = 0.045; // a look by finger: rad for half the width of the screen, always the same however fast the thumb goes; up and down that much of it; s over which the steps of the touch screen are smoothed
const FAR = 0.42; // zoom beyond which a drag turns the globe
const COOL = 1.35; // s after Esc in which Chrome does not lend the pointer again

type Spot = [number, number];
/** Where a caught pointer aims: above the middle, clear of his head and shoulders. */
export const AIM: Readonly<Spot> = [0, 0.16];
const LOW = 0, TALL = 0.06; // ... for thumbs, on a phone on its side and upright: the pad is the only way to use a power, so from the start the dot has to lie on the land, not on the sky over it
/** One press of the main button, from the event to the end of its effect. */
interface Stroke { at: Spot | null; dx: number; dy: number; up: boolean; sure?: boolean; waits?: number }
interface Look { button: number; at: Spot | null; dx: number; dy: number; way: number; since: number }
interface Inner { poll(zoom: number, dt: number, aloft: boolean, opening: boolean): void; take(ask: boolean): void; done(): boolean; fresh(): boolean; settle(on: Under): void; points(): boolean }
/** What a press is on: the world, the sun, the open sky (false), or nobody is down there yet (null). */
export type Under = boolean | 'sun' | null;
const inner = new WeakMap<InputState, Inner>();
/** The way in for fingers. Places are in the picture (NDC); null is its middle, where the dot stands. */
export interface Fingers {
  /** The finger on the view went this far (px) in this time (s): a look near the ground, a hold on the globe out in space. */
  turn(dx: number, dy: number, dt: number): void;
  /** A finger lies on the view (nobody else turns it meanwhile), or the last one has left: near the ground the view stands still at once, out in space the globe swings on. */
  hold(on: boolean, swings?: boolean): void; // swings: false = it was aiming, the globe stops with it
  /** What a power would work on, and works on while it is held: under the finger, or (null) the dot. nowhere: nothing is meant, a way down from space leads back to him. */
  aim(at: Spot | null, nowhere?: boolean): void;
  press(): void;
  lift(): void;
  /** A picture is being framed, or the menu is open: no dot, no ring. */
  veil(on: boolean): void;
  /** A tap during the fall: get on with it. */
  hurry(): void;
  /** The size of the powers is being chosen: show how far one reaches. */
  sizing(on: boolean): void;
}
const hands = new WeakMap<InputState, Fingers>();
export const fingersOf = (s: InputState): Fingers => hands.get(s)!;

/** Called by the actor once per frame, before it reads the state. zoom < 0: the camera is on its own way, leave the pointer alone. */
export function pollInput(s: InputState, zoom: number, dt: number, aloft = false, opening = false): void { inner.get(s)?.poll(zoom, dt, aloft, opening); }
/** The visitor lands (call it from the click or the key itself): from now on the game has the mouse, if the browser lends it, and the browser's shortcuts sleep.
 *  ask = false: it was no gesture the browser accepts; the first click on the world will ask. */
export function takeMouse(s: InputState, ask = true): void { inner.get(s)?.take(ask); }
/** The button is already up again: what the click began stays on its spot, wherever the view turns meanwhile. */
export function released(s: InputState): boolean { return inner.get(s)?.done() ?? false; }
/** A press has just come in and nobody has said yet what it is on. Its place is in s.cursor. */
export function freshPress(s: InputState): boolean { return inner.get(s)?.fresh() ?? false; }
/** ... on the world: the power works from this frame on. On the sun: the hand has it. On the open sky: a drag has the sun, a press in place comes back as
 *  a fresh one that means a power. null: the hand turns the globe. */
export function settlePress(s: InputState, on: Under): void { inner.get(s)?.settle(on); }

/** Somebody is pointing at the picture right now: not at a button, not from outside the window. Fingers, sticks and a caught pointer always point: with its middle. */
export function pointing(s: InputState): boolean { return inner.get(s)?.points() ?? false; }

export function createInput(el: HTMLElement): InputState {
  const s: InputState = {
    move: [0, 0], look: [0, 0], zoomDelta: 0, jump: false, run: false, use: false, tool: 'meteor', sunDrag: [0, 0],
    cursor: null, home: false, dive: false, go: null, sunHeld: false,
  };
  const now = (): number => performance.now() / 1000;
  const caught = (): boolean => document.pointerLockElement === el;
  let zoomed = 0, flying = false, live = false, cmd = false; // live: past the title. cmd: Ctrl or Cmd is down right now
  let aimAt: Spot = [...AIM], sticks = false; // where a caught pointer (or a game pad) aims
  let touched = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches, touchedAt = -9, tip: Spot | null = null, nowhere = false, laid = false, choosing = false, veiled = false, restX = 0, restY = 0, goX = 0, goY = 0, wentAt = -9; // fingers: they are in charge, when last, where one points, one lies on the view, ...
  const far = (): number => clamp((zoomed - 0.34) / 0.12, 0, 1), here = (): Spot | null => (caught() || sticks ? [...aimAt] : touched ? (nowhere ? null : tip ? [...tip] : [0, (innerHeight > innerWidth ? TALL : LOW) * (1 - far())]) : cursor);

  // ------------------------------------------------------------------------------------------------ the main button
  // Presses wait in line: each is on for at least one frame, with at least one frame off before the next, however fast they come.
  const line: Stroke[] = [];
  let cur: Stroke | null = null, hand: 'fresh' | 'power' | 'sun' | 'sky' | 'globe' = 'fresh', left = 0, still = 0, way = 0;
  const press = (at: Spot | null, sure = false): void => { line.push({ at, dx: 0, dy: 0, up: false, sure }); if (line.length > 3) line.splice(0, line.length - 3); };
  const latest = (): Stroke | null => { const p = line[line.length - 1] ?? cur; return p && !p.up ? p : null; };
  const lift = (): void => { const p = latest(); if (p) p.up = true; };
  const drop = (): void => { if (cur && hand === 'power') s.use = false; cur = null; s.sunHeld = false; };
  const strokes = (dt: number): void => {
    if (cur) {
      left -= dt;
      if (hand === 'sun') { if (cur.up) drop(); else { s.sunDrag[0] += cur.dx * SUN; s.sunDrag[1] += cur.dy * SUN; cur.dx = cur.dy = 0; } }
      else if (hand === 'sky') {
        const w = Math.hypot(cur.dx, cur.dy); still = w === way ? still + dt : 0; way = w;
        if (w > SLOP) { hand = 'sun'; s.sunHeld = true; } else if (cur.up || still > STILL) { hand = 'fresh'; cur.sure = true; left = TAP; }
      } else if (hand === 'globe') { if (cur.dx || cur.dy) turn(cur.dx, cur.dy, DRAG); cur.dx = cur.dy = 0; if (cur.up) { drop(); swing(); } }
      else if (cur.up && (left <= 0 || line.length)) drop();
    } else if (line.length) { cur = line.shift()!; hand = 'fresh'; left = TAP; }
  };

  // ------------------------------------------------------------------------------------------------ keyboard
  const keys = new Set<string>(), has = (...k: string[]): number => +k.some((c) => keys.has(c));
  let keyed = false, leapt = true, leapEnd = false;
  const walk = (): void => {
    const x = has('KeyD', 'ArrowRight') - has('KeyA', 'ArrowLeft'), y = has('KeyW', 'ArrowUp') - has('KeyS', 'ArrowDown'), l = Math.hypot(x, y) || 1;
    s.move = [x / l, y / l];
    s.run = has('ShiftLeft', 'ShiftRight') > 0; s.dive = has('KeyC', 'ControlLeft', 'ControlRight') > 0;
    keyed = keys.size > 0;
  };
  const leap = (down: boolean): void => { if (down) { s.jump = true; leapt = leapEnd = false; } else leapEnd = true; }; // a tap within one frame is still a jump
  const field = (t: EventTarget | null): boolean => { const e = t as HTMLInputElement | null; return !!e?.tagName && (/^(TEXTAREA|SELECT)$/.test(e.tagName) || (e.tagName === 'INPUT' && !/^(range|button|checkbox|radio)$/.test(e.type))); };
  /** Someone walks through the buttons with Tab: Space, Enter and the arrows are theirs. After a click they are the game's again. */
  const tabbed = (): boolean => { const a = document.activeElement as HTMLElement | null; try { return !!a && a !== el && a !== document.body && a.matches('button, a, input, [role]') && a.matches(':focus-visible'); } catch { return false; } };
  const put = (code: string, down: boolean): void => { if (down ? keys.has(code) : !keys.delete(code)) return; if (down) keys.add(code); if (code === 'Space') leap(down); if (code === 'KeyX') { if (down) press(here()); else lift(); } if (code === 'KeyN' && !down && hand !== 'sun') s.sunHeld = false; walk(); };
  /** Shift and Ctrl can change while another window has the keyboard: every real event says how they are. */
  const honest = (e: MouseEvent | KeyboardEvent): void => {
    if (!e.isTrusted) return;
    if (!e.shiftKey) for (const k of ['ShiftLeft', 'ShiftRight']) if (!('code' in e) || e.code !== k) put(k, false);
    if (!e.ctrlKey) for (const k of ['ControlLeft', 'ControlRight']) if (!('code' in e) || e.code !== k) put(k, false);
  };
  // In the capture phase: no button of the interface can swallow a key that belongs to the explorer.
  addEventListener('keydown', (e) => {
    cmd = e.ctrlKey || e.metaKey || /^(Control|Meta|OS)/.test(e.code);
    if (field(e.target)) return;
    if (live ? asleep(e) || bare(e) : bare(e) && !(e.ctrlKey || e.metaKey || e.altKey)) e.preventDefault(); // on the title the shortcuts with Ctrl are still the browser's
    if (live && !e.repeat && (e.code === 'Escape' || e.code === 'Tab')) {
      if (caught()) { e.preventDefault(); letGo(); return; }
      if (e.code === 'Escape' && loose() && !panel()) { e.preventDefault(); capture(false); return; }
    }
    if (s.paused) return;
    if (e.metaKey) return; // (a Mac does not tell when a key is let go while Cmd is down)
    const steer = /^(Key[WASDCXN]|Arrow\w+|Space|Shift\w+|Control\w+)$/.test(e.code), n = /^(?:Digit|Numpad)([0-9])$/.exec(e.code), side = e.code === 'KeyQ' ? -1 : e.code === 'KeyE' ? 1 : 0;
    if ((e.ctrlKey || e.altKey) && !steer && !(live && (n || side))) return; // on the title the browser's shortcuts are the browser's
    if (/^(Space|Arrow\w+)$/.test(e.code) && tabbed()) return;
    if (/^(Space|Arrow|Page)/.test(e.code)) e.preventDefault(); // no scrolling
    honest(e);
    if (steer) { put(e.code, true); return; } // also when it only repeats: a key held through a change of window goes on working
    if (e.repeat) return;
    if (n) s.tool = TOOLS[(Number(n[1]) + 9) % 10] ?? s.tool;
    if (side) s.tool = TOOLS[(TOOLS.indexOf(s.tool === 'dig' ? 'raise' : s.tool) + side + TOOLS.length) % TOOLS.length];
    if (e.code === 'KeyR') s.home = true;
    if (e.code === 'KeyG') s.go = here() ?? [0, 0];
    if (e.code === 'KeyZ') s.zoomDelta += zoomed < 0.5 ? 4 : -4; // one key for the whole journey, there or back
    if (/^(Equal|Minus|Numpad(Add|Subtract)|Page(Up|Down)|KeyT)$/.test(e.code)) keys.add(e.code);
    if (/^Bracket(Left|Right)$/.test(e.code)) s.size = clamp((s.size ?? 1) * (e.code === 'BracketLeft' ? 0.87 : 1.15), 0.5, 2);
  }, true);
  addEventListener('keyup', (e) => { cmd = e.ctrlKey || e.metaKey; if (live && /^Alt/.test(e.code)) e.preventDefault(); put(e.code, false); keys.delete(e.code); }, true);
  /** Bare keys too: Opera changes tabs with 1 and 2, zooms with 6 to 0 and goes back with Z, Firefox searches with / and '. Only F5, F11, F12, Tab and the keys that make a sound are left. */
  const bare = (e: KeyboardEvent): boolean => /^(Key|Digit|Numpad|Bracket|Minus|Equal|Comma|Period|Slash|Backslash|Semicolon|Quote|Backquote|Intl|Home|End|Insert|Delete|Backspace|Alt|ContextMenu|F(?:[1346789]|10)$)/.test(e.code);
  /** What a browser would do with a key in the middle of a flight: save the page, go back, open its menu. F5, F11, F12 and Tab stay as they are. */
  const asleep = (e: KeyboardEvent): boolean => ((e.ctrlKey || e.metaKey || e.altKey) && /^(Key|Digit|Numpad|Arrow|Equal|Minus|Bracket|Comma|Period|Slash|Backslash|Semicolon|Quote|Backquote|Intl)/.test(e.code))
    || /^(F1|F3|F6|F7|F10|Backspace|BrowserBack|BrowserForward|Alt(Left|Right)|Slash|Quote)$/.test(e.code);
  const panel = (): boolean => !!document.querySelector?.('#menu.open, #photo.open');
  // Ctrl + W closes the tab, and outside full screen no page can stop that key: whoever leaves with Ctrl (or Cmd) down is always asked first. Closing
  // the tab with the mouse asks nothing.
  // Some browsers (Opera) read a pull with the right button as "back" or "close": the same accident, the same question.
  addEventListener('beforeunload', (e) => { if (live && (cmd || look?.button === 2 || now() - pulled < 0.6)) { e.preventDefault(); e.returnValue = 'stay'; } });

  /** The keyboard belongs to the planet from the start, inside an article's frame too, and comes back after every click on a button. */
  el.tabIndex = -1; el.style.outline = 'none';
  const listen = (): void => {
    try { if (!document.hasFocus()) window.focus(); } catch { /* a strict frame: the first click will do */ }
    const a = document.activeElement;
    if (a !== el && !field(a) && !tabbed()) el.focus({ preventScroll: true });
  };
  addEventListener('load', listen); addEventListener('focus', listen);
  addEventListener('click', (e) => { if (e.detail > 0) setTimeout(() => { const a = document.activeElement as HTMLElement | null; if (a && a !== el && !field(a)) el.focus({ preventScroll: true }); }); });
  const release = (): void => {
    for (const k of [...keys]) put(k, false);
    keys.clear(); line.length = 0; lift(); drop(); look = null; flingX = flingY = restX = restY = 0; cmd = s.sunHeld = laid = choosing = nowhere = false; tip = null;
  };
  addEventListener('blur', release);
  document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });

  // ------------------------------------------------------------------------------------------------ mouse
  let cursor: Spot | null = null, over = false, middle = false, look: Look | null = null;
  let lastX = 0, lastY = 0, flingX = 0, flingY = 0, edgeFor = 0, beyond = false, pulled = -9;
  let trail: Array<{ t: number; x: number; y: number }> = []; // the last moments of a look, for the swing at its end
  const spot = (e: MouseEvent): Spot => {
    const r = el.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * 2 - 1, y = 1 - ((e.clientY - r.top) / r.height) * 2;
    beyond = Math.abs(x) > 1.001 || Math.abs(y) > 1.001; // a drag may leave the window
    return [clamp(x, -1, 1), clamp(y, -1, 1)];
  };
  const turn = (dx: number, dy: number, k: number): void => {
    k *= s.lookSpeed ?? 1;
    s.look[0] += dx * k; s.look[1] += dy * k;
    const t = now();
    trail.push({ t, x: dx * k, y: dy * k });
    trail = trail.filter((q) => t - q.t < 0.09);
  };
  const swing = (): void => {
    const t = now(), q = trail.filter((x) => t - x.t < 0.07);
    trail = [];
    if (q.length > 1) { flingX = q.reduce((a, x) => a + x.x, 0) / 0.07; flingY = q.reduce((a, x) => a + x.y, 0) / 0.07; }
  };
  /** A move of the caught hand: the view, near the ground; out in space the aim itself, and at the edge of the picture the globe. */
  const sway = (dx: number, dy: number): void => {
    const f = far();
    if (f < 1) turn(dx * (1 - f), dy * (1 - f), CAUGHT);
    if (f <= 0) return;
    const r = el.getBoundingClientRect(), hw = r.width / 2, hh = r.height / 2, x = aimAt[0] + (f * dx * 1.15) / hw, y = aimAt[1] - (f * dy * 1.15) / hh, cx = clamp(x, -0.97, 0.97), cy = clamp(y, -0.94, 0.94);
    aimAt = [cx, cy];
    if (x !== cx || y !== cy) turn((cx - x) * hw, (y - cy) * hh, DRAG);
  };
  el.addEventListener('mousedown', (e) => {
    lastX = e.clientX; lastY = e.clientY; flingX = flingY = 0;
    e.preventDefault(); // no text selection, no scrolling with the middle button ...
    listen(); honest(e); // ... but the keyboard comes along
    if (e.isTrusted && s.paused) { cursor = spot(e); return; } // src/ui goes on with the click
    if (e.isTrusted && loose()) { cursor = spot(e); if (e.button === 0) capture(true); return; } // "Click to play on": that is all this click does
    const lk = caught(), at = lk ? here() : (cursor = spot(e));
    if (!lk) sticks = false;
    if (e.button === 0) { press(at); if (!lk && s.mouseLook && live && fails < 2) capture(true); } // (refused at the landing: once more, by the way)
    else if (e.button < 3 && !look) { look = { button: e.button, at, dx: 0, dy: 0, way: 0, since: now() }; trail = []; }
  });
  addEventListener('mousemove', (e) => {
    if (now() - touchedAt < 1) return; // the shadow of a tap on a button: browsers send a mouse after every finger
    touched = false;
    const lk = caught(), dx = lk ? e.movementX : e.clientX - lastX, dy = lk ? e.movementY : e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    honest(e);
    if (!lk) { cursor = spot(e); over = e.target === el; middle = false; if (dx || dy) { sticks = false; edgeFor = Math.min(edgeFor, 0.21); } if (!document.hasFocus()) listen(); } else if (Math.abs(dx) + Math.abs(dy) > 900) return; // Chrome sometimes reports one huge jump
    const p = latest();
    if (p) { if (e.isTrusted && !(e.buttons & 1) && !has('KeyX')) p.up = true; else { p.dx += dx; p.dy += dy; } } // released where nobody told us
    if (look && e.isTrusted && !(e.buttons & (look.button === 1 ? 4 : 2))) { if (look.button === 2) pulled = now(); look = null; }
    if (look) { look.dx += dx; look.dy += dy; look.way = Math.max(look.way, Math.hypot(look.dx, look.dy)); }
    if (has('KeyN') || (lk && look && look.way > SLOP)) { if (dx || dy) s.sunHeld = true; s.sunDrag[0] += dx * SUN; s.sunDrag[1] += dy * SUN; }
    else if (lk) { if (!look) sway(dx, dy); }
    else if (look && look.way > SLOP) turn(dx, dy, DRAG);
  });
  addEventListener('mouseup', (e) => {
    if (e.button === 0) lift();
    if (!look || e.button !== look.button) return;
    if (look.way <= SLOP) { if (now() - look.since < CLICK) s.go = look.at; } else if (!caught()) swing();
    if (look.button === 2 && look.way > SLOP) pulled = now();
    look = null; if (hand !== 'sun') s.sunHeld = false;
  });
  document.addEventListener('mouseout', (e) => { if (!e.relatedTarget) over = false; }); // out of the window: the edge no longer turns the view
  document.addEventListener('mouseover', () => { if (!document.hasFocus()) listen(); });
  addEventListener('touchstart', () => { cursor = null; over = sticks = false; middle = touched = true; touchedAt = now(); }, { passive: true, capture: true }); // fingers aim with the middle of the picture
  addEventListener('touchend', () => { touchedAt = now(); }, { passive: true, capture: true });
  addEventListener('contextmenu', (e) => { if (!field(e.target)) e.preventDefault(); }); // also over a button: it would take the keyboard away in the middle of a look
  el.addEventListener('auxclick', (e) => e.preventDefault());
  for (const k of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick'] as const) addEventListener(k, (e) => { const b = (e as MouseEvent).button; if (b > 2 || (b === 2 && !/^pointer/.test(k) && !field(e.target))) e.preventDefault(); }, true); // the thumb buttons would leave the page, the right one may start a gesture (cancelling its pointerdown would swallow the mousedown as well)
  el.addEventListener('dragstart', (e) => e.preventDefault());
  // The wheel works wherever the pointer is, also over the bar of powers; only the open menu scrolls by itself.
  addEventListener('wheel', (e) => {
    if (e.target !== el && (e.target as HTMLElement | null)?.closest?.('#menu, input')) return;
    e.preventDefault();
    if (!caught() && !sticks) cursor = spot(e);
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1, y = e.shiftKey && !e.deltaY ? e.deltaX : e.deltaY; // with Shift held (running) browsers turn the wheel sideways
    if (keys.has('KeyT')) { s.size = clamp((s.size ?? 1) * Math.exp(-clamp(y * unit, -240, 240) * 0.0011), 0.5, 2); return; } // T and wheel: how big the powers are
    if (!e.shiftKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.6) turn(clamp(e.deltaX * unit, -120, 120), 0, DRAG * 0.5); // two fingers sideways on a track pad
    else s.zoomDelta += clamp(y * unit, -260, 260) * (e.ctrlKey && !keys.has('ControlLeft') ? 0.005 : 0.0009);
  }, { passive: false });

  // Two fingers pinching on the track pad: Chrome and Firefox call it a wheel with Ctrl, Safari has events of its own (and would enlarge the page).
  let pinch = 1;
  if (!(navigator.maxTouchPoints > 1)) for (const k of ['gesturestart', 'gesturechange', 'gestureend']) addEventListener(k, (e) => {
    e.preventDefault();
    const z = (e as unknown as { scale: number }).scale;
    if (k === 'gesturechange' && z > 0) s.zoomDelta -= Math.log(z / pinch) * 0.62;
    pinch = k === 'gesturechange' && z > 0 ? z : 1;
  }, { passive: false });

  // ------------------------------------------------------------------------------------------------ fingers
  hands.set(s, {
    turn(dx, dy, dt) {
      if (far() > 0.5) { // the globe stays under the finger. How fast it goes is kept for the swing: by the clock of the screen, a slow page may see only two of its steps
        const t = clamp(dt, 0.004, 0.1), a = 1 - Math.exp(-t / 0.04), k = DRAG * (s.lookSpeed ?? 1);
        turn(dx, dy, DRAG); goX += ((dx * k) / t - goX) * a; goY += ((dy * k) / t - goY) * a; wentAt = now(); return;
      }
      const k = (SWEEP / (0.5 * Math.max(240, innerWidth))) * (s.lookSpeed ?? 1);
      restX += dx * k; restY += dy * k * STEEP;
    },
    hold(on, swings = true) {
      if (on && !laid) { flingX = flingY = goX = goY = 0; trail = []; }
      if (!on && laid && swings && far() > 0.5 && now() - wentAt < 0.12) { flingX = goX; flingY = goY; }
      laid = on;
    },
    aim(at, none = false) { tip = at; nowhere = none; const p = latest(); if (p && at) p.at = [...at]; },
    press() { press(here(), true); },
    veil(on) { veiled = on; },
    hurry() { press(null); lift(); },
    lift,
    sizing(on) { choosing = on; },
  });

  // ------------------------------------------------------------------------------------------------ the pointer, lent by the browser
  let ours = false, asking = false, askedAt = -9, promised = false, counts = false, had = false, fails = 0, freed = -9, again = 0;
  /** The browser does not lend it here: then the free pointer does everything. */
  const refused = (): boolean => fails > (had ? 1 : 0);
  /** Ours to have, but just now the visitor has it: Esc, Tab, another window. */
  const loose = (): boolean => !!s.mouseLook && live && !refused() && !caught();
  /** click: from a real click, which may be granted. Esc again may be too, but if not, that says nothing about the next click. */
  function capture(click: boolean): void {
    if (caught() || (asking && now() - askedAt < 2)) return;
    if (asking && counts) fails++; // no answer at all is a no
    asking = true; askedAt = now(); counts = click;
    const ask = (raw: boolean): void => {
      try {
        const r = (raw ? el.requestPointerLock({ unadjustedMovement: true }) : el.requestPointerLock()) as unknown as Promise<void> | undefined; // as the hand moves, without the system's acceleration
        promised = !!r?.catch;
        r?.catch?.((e: unknown) => { if (raw && (e as Error)?.name === 'NotSupportedError') ask(false); else denied(); });
      } catch { denied(); }
    };
    ask(true);
  }
  function denied(): void {
    if (!asking) return;
    asking = false;
    const soon = COOL - (now() - freed);
    if (soon > 0) { if (counts) { clearTimeout(again); again = setTimeout(() => { if (loose()) capture(true); }, soon * 1000 + 30) as unknown as number; } } // too soon after Esc: the same click is good for a moment longer
    else if (counts) fails++;
  }
  function letGo(): void { if (caught()) { ours = true; document.exitPointerLock(); } }
  document.addEventListener('pointerlockerror', () => { if (!promised) denied(); });
  document.addEventListener('pointerlockchange', () => {
    asking = false; clearTimeout(again);
    if (caught()) { had = true; fails = 0; over = sticks = false; if (!s.mouseLook) letGo(); return; }
    freed = ours ? -9 : now(); ours = false; lift(); look = null; if (hand !== 'sun') s.sunHeld = false;
  });

  // ------------------------------------------------------------------------------------------------ game pad (standard mapping)
  let padMove = false, padRun = false;
  const was: boolean[] = [];
  const pad = (dt: number): void => {
    const g = navigator.getGamepads?.().find((p) => p && p.connected && p.axes.length >= 4);
    if (!g) return;
    const stick = (x: number, y: number): Spot => {
      const m = Math.hypot(x, y), d = 0.15;
      if (m < d) return [0, 0];
      const k = (Math.min(1, m) - d) / (1 - d) / m;
      return [x * k, y * k];
    };
    const edge = (i: number): number => { const on = (g.buttons[i]?.value ?? 0) > 0.4, r = on === !!was[i] ? 0 : on ? 1 : -1; was[i] = on; return r; };
    const [mx, my] = stick(g.axes[0], g.axes[1]), moving = mx !== 0 || my !== 0;
    if (moving || padMove) s.move = [mx, -my];
    padMove = moving;
    const [lx, ly] = stick(g.axes[2], g.axes[3]), sun = (g.buttons[4]?.value ?? 0) > 0.4, k = s.lookSpeed ?? 1;
    if (lx || ly) { cursor = null; over = false; middle = sticks = true; } // whoever steers with the sticks aims with the dot
    if (sun) { s.sunDrag[0] += lx * 1.4 * dt; s.sunDrag[1] += ly * 1.4 * dt; } else { s.look[0] += lx * Math.abs(lx) * 3.1 * k * dt; s.look[1] += ly * Math.abs(ly) * 2.2 * k * dt; }
    const a = edge(0); if (a) leap(a > 0);
    const b = edge(1); if (b) s.dive = b > 0;
    if (edge(2) > 0) s.go = here() ?? [0, 0];
    if (edge(3) > 0) s.home = true;
    const rt = edge(7); if (rt > 0) press(here()); else if (rt) lift();
    if (edge(10) > 0) { padRun = !padRun; s.run = padRun; }
    const lt = edge(6); if (lt) s.run = lt > 0;
    if (!moving && padRun) { padRun = false; s.run = false; }
    const step = +(edge(5) > 0 || edge(15) > 0) - +(edge(14) > 0);
    if (step) s.tool = TOOLS[(TOOLS.indexOf(s.tool) + step + TOOLS.length) % TOOLS.length];
    s.zoomDelta += ((g.buttons[13]?.value ?? 0) - (g.buttons[12]?.value ?? 0)) * 0.6 * dt;
  };

  /** A pointer resting at the edge of the picture turns the view that way: looking around works with the bare mouse, no button needed. It begins
   *  gently, never hurries, ends the moment the pointer leaves, and after a whole turn without a stir of the hand (a mouse merely parked there).
   *  On the way through the air the sides are wider: there the pointer steers. */
  let edgeX = 0, edgeY = 0, rested = false;
  const edges = (dt: number): void => {
    const side = (v: number, from: number): number => { const t = clamp((Math.abs(v) - from) / (0.995 - from), 0, 1); return Math.sign(v) * t * t * (3 - 2 * t); }, steers = flying && s.move[1] > 0.3;
    const held = !!look && look.way > SLOP; // (dragged out of a window the pointer still has room: its own movement is enough)
    const x = !cursor ? 0 : held ? (beyond ? 0 : side(cursor[0], 0.985)) : side(cursor[0], steers ? 0.75 : 0.94), y = !cursor ? 0 : held ? (beyond ? 0 : side(cursor[1], 0.985)) : cursor[1] < 0 && Math.abs(cursor[0]) < 0.66 ? 0 : side(cursor[1], 0.95); // (not around the bar of powers)
    const on = !caught() && !sticks && !loose() && !s.paused && zoomed < FAR && (x !== 0 || y !== 0) && (held || (over && !cur && !line.length && !look));
    edgeFor = on ? edgeFor + dt : 0;
    if (on && held) { s.look[0] += x * 1.5 * dt; s.look[1] -= y * 0.75 * dt; edgeX = edgeY = 0; return; } // pushed against the edge in the middle of a look it goes on turning: the pointer has no more room
    const k = on && edgeFor > 0.2 && edgeFor < 9 ? (steers ? 0.9 : 0.65) * (s.edgeLook ?? 1) : 0, a = 1 - Math.exp(-dt / (k ? 0.32 : 0.07));
    edgeX += (x * k - edgeX) * a; edgeY += (y * k * 0.55 - edgeY) * a;
    if (!k && Math.abs(edgeX) + Math.abs(edgeY) < 0.004) edgeX = edgeY = 0;
    s.look[0] += edgeX * dt; s.look[1] -= edgeY * dt;
  };

  inner.set(s, {
    poll(zoom, dt, aloft, opening) {
      if (zoom >= 0) zoomed = zoom;
      if (!opening) live = true;
      if (s.paused && !rested) release();
      rested = !!s.paused;
      if (far() < 1) { const k = 1 - Math.exp(-6 * (1 - far()) * dt); aimAt = [aimAt[0] + (AIM[0] - aimAt[0]) * k, aimAt[1] + (AIM[1] - aimAt[1]) * k]; } // on the way down the dot comes home
      flying = aloft;
      const zk = has('Equal', 'NumpadAdd', 'PageUp') - has('Minus', 'NumpadSubtract', 'PageDown');
      if (zk) s.zoomDelta -= zk * 0.55 * dt;
      if (restX || restY) { // what the finger did reaches the view within a few frames, and so does the last of it after it has left: a soft stop, no drifting on
        const a = 1 - Math.exp(-dt / CALM);
        s.look[0] += restX * a; s.look[1] += restY * a; restX *= 1 - a; restY *= 1 - a;
        if (Math.abs(restX) + Math.abs(restY) < 1e-5) restX = restY = 0;
      }
      if (laid && !s.look[0] && !s.look[1]) s.look[0] = 2e-6; // a thumb at rest on the view still has it: it does not settle behind him by itself
      s.level = touched;
      pad(dt);
      if (zoom >= 0) edges(dt);
      strokes(dt);
      if (leapEnd && leapt) { s.jump = false; leapEnd = false; }
      leapt = true;
      if (flingX || flingY) {
        s.look[0] += flingX * dt; s.look[1] += flingY * dt;
        const k = Math.exp(-(zoomed > FAR ? 2.4 : 8) * dt);
        flingX *= k; flingY *= k;
        if (Math.hypot(flingX, flingY) < 0.004) flingX = flingY = 0;
      }
      // While a click is still having its effect it stays where it was made, even if the pointer has long gone elsewhere.
      s.cursor = cur && (hand === 'fresh' || (hand === 'power' && cur.up)) ? cur.at : here();
      s.sizing = keys.has('KeyT') || choosing; s.caught = caught(); s.loose = loose() || !!s.paused; s.dot = caught() || sticks || (touched && !tip && !veiled);
      const doing = look ? (look.way > SLOP ? 'look' : '') : cur ? (hand === 'sun' ? 'sun' : hand === 'globe' ? 'look' : hand === 'sky' ? '' : 'power') : '';
      if (el.dataset && el.dataset.hand !== doing) el.dataset.hand = doing; // for the drawn pointer (src/ui)
    },
    fresh: () => cur !== null && hand === 'fresh',
    points: () => caught() || (!loose() && !s.paused && (over || middle)),
    done: () => !!cur && cur.up,
    take(ask) { live = true; if (ask && s.mouseLook) capture(true); },
    settle(on) {
      if (!cur || hand !== 'fresh') return;
      if (on === null && cur.sure && (cur.waits = (cur.waits ?? 0) + 1) < 150) { left = TAP; return; } // a finger was quicker than the last metre of the landing: its power waits for the ground
      if (on === null) hand = 'globe';
      else if (on === true || cur.sure || caught()) { hand = 'power'; s.use = true; cur.dx = cur.dy = 0; } // (with a caught pointer the right button has the sun)
      else if (on === 'sun') { hand = 'sun'; s.sunHeld = true; } else { hand = 'sky'; still = way = 0; }
    },
  });
  void keyed;
  listen();
  return s;
}
