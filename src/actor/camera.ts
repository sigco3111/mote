/**
 * One camera for everything: from over the explorer's shoulder to the whole planet in a single continuous move.
 *
 * The state is an anchor on the sphere (normally right above the explorer), a heading carried along by parallel transport, a pitch
 * against the *visible horizon* and the zoom. There is no global "north" in it, so there are no poles, and because the frame is
 * built from the heading's right-hand vector the picture can never roll over or flip. Left alone it settles behind him.
 *
 * It also knows what the pointer means: `aim` is the place on the ground under it, steady to the centimetre. While a power is held
 * that place is fixed to the world: a hill growing there does not carry it away, only the visitor's hand does.
 */
import { brushAt, type Bus, type Camera, type InputState, MIGHT, R, type Sim, type ToolId } from '../contracts';
import { add, clamp, cross, dot, len, mad, mix3, mul, norm, rotate, sub, tangent, type Vec3 } from '../math';
import type { Body } from './body';
import { DRAG } from './input';
import { damp, lerp, qarc, qrot, ramp, sat, Spring, Spring3, wobble } from './quat';

const NEAR_LEN = 3.7, SIDE = 0.66, EYE = 1.62; // m: boom, shoulder offset, height of the point the camera turns about
const AIR = { side: 0.72, eye: 0.42, boom: 0.24 }, WORK = 0.42; // in the air he stands further aside and lower, so the way ahead is free; and further still while a power works
const ROOM = 0.78; // m to either side of him that he keeps clear of a resting pointer
const FAR_DIST = 1176; // camera to planet centre at zoom 1
const FOV = 0.96, FOV_FAR = 0.72;
const PITCH_LO = -1.36, PITCH_HI = 1.12;
const HOLD_LO = 0.56, HOLD_HI = 0.86; // zoom range in which the view lets go of the explorer and hangs on to the globe instead
export const FALL = 7.2; // s, from space to the shoulder
const REST = -0.15; // rad, the view he is given when nobody looks around: mostly ground, some sky
const QUIET = 0.8; // s without a look before the view begins to settle behind him
/** m on the ground a power reaches, for the ring under the pointer. The brush that shapes the land has its own rule (brushAt). */
const REACH: Partial<Record<ToolId, number>> = { meteor: 25, volcano: 30, twister: 12, storm: 40, wave: 30, hole: 16, life: 26, mend: 42, feast: 34, rain: 30, seed: 19 };

/** How far below the horizontal the horizon lies, seen from h metres up. */
const dip = (h: number): number => Math.acos(R / (R + Math.max(0, h)));
const smax = (a: number, b: number, k: number): number => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; };
const ease = (t: number): number => { t = sat(t); return t * t * t * (t * (t * 6 - 15) + 10); };
/** Move along the great circle from a to b by the fraction t. */
export function arc(a: Vec3, b: Vec3, t: number, hint: Vec3): Vec3 {
  const d = clamp(dot(a, b), -1, 1), w = Math.acos(d);
  if (w < 1e-6) return norm(mix3(a, b, t));
  let side = tangent(b, a);
  if (len(side) < 1e-4) side = tangent(hint, a);
  return norm(mad(mul(a, Math.cos(w * t)), norm(side), Math.sin(w * t)));
}
const carry = (v: Vec3, from: Vec3, to: Vec3): Vec3 => norm(tangent(qrot(qarc(from, to), v), to));

type Collide = (pos: Vec3, radius: number) => Vec3;
/** A hold on the world: the surface as it was at the press (a sphere through that point, tilted like the land there) and the place held on it. */
interface Grip { centre: Vec3; radius: number; far: number; spot: Vec3; hit: Vec3 }
interface Flight { t: number; dur: number; from: Vec3; head: Vec3; zoom: number; turn: number; hump: number; rate: number; title: boolean }

export class CameraRig {
  readonly cam: Camera = { pos: [0, 0, FAR_DIST], fwd: [0, 0, -1], up: [0, 1, 0], fovY: FOV_FAR, near: 1, far: 6000 };
  heading: Vec3 = [1, 0, 0];
  pitch = -0.1;
  zoom = 1;
  /** The place on the ground (or water) the pointer means; also when it is on the sky: then the nearest edge of the land. */
  aim: Vec3 | null = null;
  aimNormal: Vec3 = [0, 1, 0];
  aimDist = 0; // m from the explorer to it, straight
  aimRadius = 0; // m, how far the chosen power reaches there
  /** The pointer really is on the planet, not on the sky. */
  onWorld = false;
  /** What the picture shows under the pointer (src/actor/pick.ts), a few frames old. */
  seen: { pos: Vec3 | null; at: [number, number]; time: number } | null = null;
  /** Where in the picture the aim is taken (NDC), and whether a pointer is there at all (else it is the middle). */
  pointer: [number, number] = [0, 0];
  pointed = false;
  /** A press has just come in: no gliding now, the exact place counts. Set by the actor before update(). */
  exact = false;
  /** The press is over, only its effect goes on: the view may turn, the place stays. */
  fixed = false;
  /** A power is at work, also when a film or a test holds it: he stands aside for it. */
  working = false;
  /** Set for one frame when the visitor comes down from space over another place: the explorer should be there. */
  summon: Vec3 | null = null;
  /** Walking with the thumb alone: how far the view has swung round behind him since the stick was pushed sideways (rad). The stick goes on meaning what it meant, or he would run in circles;
   *  and as the thumb comes back to the middle that is given back in step with it, so he runs straight on all the while. */
  slip = 0;
  private swung = 0; private swungAt = 0; // all of it, and where the stick was then
  private across = false; // the stick is held well to a side, or back
  private leads = 0; // s for which a held power still follows the dot
  title = true;
  /** For tests: look at the body from anywhere. */
  lens: { yaw: number; pitch: number; dist: number; height: number; side?: number; fov?: number } | null = null;

  private anchor: Vec3 = [0, 0, 1];
  private orbit: Vec3 = [0, 0, 1]; // where the visitor has turned the planet to, used when far out
  private target = 0;
  private zoomV = 0;
  private stroll = false;
  private pace = 0.85;
  private flight: Flight | null = null;
  private lag = new Spring3();
  private radX = R;
  private radV = 0;
  private eye = new Spring(EYE);
  private boom = new Spring(1);
  private wide = new Spring(0);
  private aside = new Spring(SIDE);
  private sky = 0; // 1 = the boots carry him
  private way = 0; // m he has stepped aside for the pointer, + = to the left
  private waySide = 1;
  private hand = 0; // px/s, how fast the pointer moves
  private focus = 0;
  private lift = 0;
  private under = false;
  private dodge = 0;
  private trauma = 0;
  private clock = 0;
  private gaze: { pos: Vec3; target: Vec3; left: number; flying: boolean; power: number; resist: number; pitch: number } | null = null; // pos: what to look at, target: the place it is about
  private keep: { x: number; y: number; left: number } | null = null; // where the pointer was when the view began to move by itself: until the hand moves, the place it meant stays meant
  private steered = false;
  private after: number | null = null; // the pitch to go back to once the show is over
  private quiet = 9; // s since the visitor last looked around
  near = 1; // the arm of the camera as it is, against what it would like to be
  private room = new Spring(1); // share of it that a house in the line of sight leaves
  private sees = 1;
  private high = 0; // 0..1: it has gone up over his head
  private give = new Spring3(); // m by which walls keep the lens from its place
  private shoulder = new Spring(1); // which shoulder the lens looks over: 1 his right, -1 his left, when there is a wall
  private shoulderTo = 1;
  private wasHeading: Vec3 | null = null;
  /** Visitors who asked their system for less motion get no leaning horizon and hardly any shaking. */
  private calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  private goal: Vec3 | null = null; // where the wheel is taking us, and where the pointer was when it was chosen
  private goalAt: [number, number] = [0, 0];
  private grip: Grip | null = null;
  private spot: Vec3 | null = null; // direction of aim
  private still = 0; // s since pointer or view moved
  private ray: Vec3 = [0, 0, 1]; // through the pointer
  private thing: { dir: Vec3; left: number; x: number; y: number } | null = null; // a tree or a house under the pointer: its foot counts
  private was = { x: 9, y: 9, pos: [0, 0, 0] as Vec3, fwd: [0, 0, 0] as Vec3 };
  private open = new Spring(0);
  private openFor = 0;
  private titleTurn = 0;

  constructor(bus: Bus) {
    bus.on('shake', (e) => { this.trauma = Math.min(1, this.trauma + e.amount); });
    const show = (pos: Vec3, target: Vec3, left: number, flying: boolean): void => { const g = this.gaze; this.gaze = { pos: [...pos], target: norm(target), left, flying, power: g?.power ?? 0, resist: g?.resist ?? 0, pitch: g?.pitch ?? this.pitch }; };
    bus.on('meteorLaunch', (e) => show(e.target, e.target, e.eta + 4.5, true));
    bus.on('impact', (e) => { show(mul(e.pos, 1 + 70 / len(e.pos)), e.pos, 4.2, false); this.openFor = 3.6; }); // (what rises from it)
    // The other powers that stand high in the sky are looked at like the meteor.
    bus.on('power', (e) => { if (e.phase === 'gather' && len(e.pos) - R > 24) show(e.pos, e.pos, 5.5, false); });
  }

  /** Hard cut to right behind the body (start without a title, test hooks). */
  cut(body: Body, zoom = 0): void {
    const p = body.info;
    this.title = false; this.flight = null; this.gaze = null; this.after = null; this.grip = null; this.spot = null; this.goal = null; this.keep = null; this.near = 1; this.high = 0; this.room.set(1); this.sees = 1; this.give.set([0, 0, 0]); this.shoulder.set(1); this.shoulderTo = 1; this.wasHeading = null; this.quiet = 9;
    this.anchor = [...p.up]; this.orbit = [...p.up]; this.heading = [...p.heading];
    this.zoom = this.target = zoom; this.zoomV = 0;
    this.lag.set([0, 0, 0]); this.radX = len(p.pos); this.radV = 0; this.boom.set(1); this.wide.set(0); this.eye.set(EYE); this.open.set(0); this.aside.set(SIDE);
    this.lift = this.dodge = this.trauma = this.focus = this.sky = this.way = 0; this.under = false;
  }
  look(yaw: number, pitch: number, zoom: number): void {
    this.heading = norm(rotate(this.heading, this.anchor, yaw));
    this.pitch = pitch; this.zoom = this.target = clamp(zoom, 0, 1); this.zoomV = 0;
  }
  /** Fly to the body from wherever the camera is now, rising on the way if it is far. */
  travel(body: Body, dur: number, title = false): void {
    const to = body.info.up, angle = Math.acos(clamp(dot(this.anchor, to), -1, 1));
    const arrive = carry(this.heading, this.anchor, to), h = body.info.heading;
    this.flight = {
      t: 0, dur, from: [...this.anchor], head: [...this.heading], zoom: this.zoom, rate: 1, title,
      turn: Math.atan2(dot(cross(arrive, h), to), dot(arrive, h)), hump: title ? 0 : Math.min(0.62, 0.12 + angle * 0.3) * (1 - this.zoom),
    };
    this.target = 0; this.gaze = null;
  }
  /** A click during a flight of the camera: get on with it. */
  rush(): void { if (this.flight && this.flight.t > 0.4) this.flight.rate = Math.max(this.flight.rate, 1.001); }
  /** Direction of the aim, or null. */
  get place(): Vec3 | null { return this.spot; }
  get flying(): boolean { return this.flight !== null; }
  /** The title and the fall that follows it: nobody is walking yet. */
  get opening(): boolean { return this.title || !!this.flight?.title; }

  /** aspect and px: shape and height of the picture on the page (a drag moves the globe with the cursor). */
  update(dt: number, body: Body, input: InputState, sim: Sim, sun: Vec3, aspect: number, px: number, collide?: Collide): void {
    const p = body.info, look = input.look;
    this.clock += dt; this.summon = null;
    // Did the visitor move anything? (His own hill lifting the camera is not him.)
    const c = input.cursor, steered = (this.steered = Math.abs(look[0]) + Math.abs(look[1]) > 1e-6 || Math.abs(input.move[0]) + Math.abs(input.move[1]) > 0.05 || input.jump || !!input.dive || !!body.bound || Math.abs(this.zoom - this.target) > 0.01);
    const moved = steered || Math.abs((c?.[0] ?? 0) - this.was.x) + Math.abs((c?.[1] ?? 0) - this.was.y) > 1e-5;
    if (this.title) this.idle(dt, sun, look);
    else if (this.flight) this.fall(dt, body, input);
    else this.steer(dt, body, input, sim, px);
    input.look = [0, 0]; input.zoomDelta = 0; input.zoomTo = null;
    this.compose(dt, body, sim, input, aspect, px, moved, collide);
    if (this.zoom === 0) this.orbit = [...p.up];
  }

  /** Title: far out over the edge of day, drifting. A drag turns the globe. */
  private idle(dt: number, sun: Vec3, look: [number, number]): void {
    const flat = norm([sun[0], 0, sun[2]]);
    this.titleTurn = damp(this.titleTurn, 0, 0.12, dt) - look[0] * 0.8;
    const a = 1.28 + 0.3 * Math.sin(this.clock * 0.07) + this.titleTurn;
    this.anchor = norm(mad(rotate(flat, [0, 1, 0], a), [0, 1, 0], 0.3));
    this.heading = norm(rotate(norm(tangent([0, 1, 0], this.anchor)), this.anchor, -0.2));
    this.zoom = this.target = 1; this.orbit = [...this.anchor];
  }

  private fall(dt: number, body: Body, input: InputState): void {
    const f = this.flight!;
    // Any key hurries the shot along. It never cuts.
    const hurry = f.t > 0.4 && (input.jump || input.use || Math.abs(input.move[0]) + Math.abs(input.move[1]) > 0.3 || input.zoomDelta < -0.02);
    if (hurry) f.rate = Math.max(f.rate, 1.001);
    if (f.rate > 1) f.rate = Math.min(3.6, f.rate + dt * 7);
    f.t += dt * f.rate;
    const u = sat(f.t / f.dur), to = body.info.up;
    const swing = f.title ? ease(u / 0.72) : ease(u / 0.86);
    this.anchor = arc(f.from, to, swing, f.head);
    this.heading = norm(rotate(carry(f.head, f.from, this.anchor), this.anchor, f.turn * ease((u - 0.06) / 0.86)));
    // Constant speed in "how many times closer" is what reads as one steady dive; soft at both ends, longest at the shoulder.
    const e = f.title ? ease(u * 0.94 + 0.06 * u * u) : ease(u);
    this.zoom = this.target = Math.max(0, lerp(f.zoom, 0, e) + f.hump * Math.sin(Math.PI * ease(u)));
    if (f.title) this.pitch = damp(this.pitch, -0.05, 2, dt);
    if (u >= 1) { this.flight = null; this.zoom = this.target = 0; this.zoomV = 0; this.orbit = [...to]; }
  }

  private steer(dt: number, body: Body, input: InputState, sim: Sim, px: number): void {
    const up = body.info.up, z0 = this.zoom, sets = input.zoomTo != null, dz = sets ? clamp(input.zoomTo!, 0, 1) - this.target : input.zoomDelta;
    // Zoom: the wheel moves a target, the camera follows on a critically damped spring with a speed limit.
    if (Math.abs(dz) > 1 && !sets) this.stroll = true; else if (Math.abs(dz) > 0.004) this.stroll = false;
    this.target = clamp(this.target + dz, 0, 1);
    if (dz > 0 || this.stroll) this.goal = null; // on the way out, or home by key
    else if ((sets ? dz < 0 && this.target < z0 - 0.02 : dz < -0.004) && z0 > 0.5 && this.onWorld && this.spot && input.cursor && (!this.goal || Math.hypot(input.cursor[0] - this.goalAt[0], input.cursor[1] - this.goalAt[1]) > 0.02)) { this.goal = [...this.spot]; this.goalAt = [...input.cursor]; } // the wheel goes to what the pointer is on ...
    if (this.goal && this.target < 0.72 && R * Math.acos(clamp(dot(up, this.goal), -1, 1)) > 30) this.summon = this.goal; // ... and so does he
    // Coming home from the far side of the globe takes its time: the turn back to the explorer never whips.
    const astray = this.target < z0 && z0 < 0.94 ? Math.acos(clamp(dot(up, this.orbit), -1, 1)) : 0;
    const limit = Math.min(this.stroll ? 0.44 : 0.7, 0.2 / (astray + 0.02));
    this.pace = damp(this.pace, limit, limit < this.pace ? 14 : 2.6, dt);
    const w = 7, top = this.pace * (2 / w), d = clamp(z0 - this.target, -top, top);
    const goal = z0 - d, x = w * dt, k = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x), t = (this.zoomV + w * d) * dt;
    this.zoomV = (this.zoomV - w * t) * k;
    this.zoom = goal + (d + t) * k;
    if (Math.abs(this.zoom - this.target) < 2e-4 && Math.abs(this.zoomV) < 2e-3) { this.zoom = this.target; this.zoomV = 0; }
    this.zoom = clamp(this.zoom, 0, 1);
    if (this.goal) { // the place under the pointer stays under the pointer while everything grows
      if (this.zoom < z0) this.orbit = arc(this.orbit, this.goal, 1 - Math.exp((this.zoom - z0) * 5.5), this.heading);
      if (this.zoom < HOLD_LO || this.zoom === this.target) this.goal = this.zoom < HOLD_LO ? null : this.goal;
    }

    const z = this.zoom, o = ramp(HOLD_LO, HOLD_HI - 0.08, z), l = input.look, before = this.anchor, looks = Math.abs(l[0]) + Math.abs(l[1]);
    this.watch(dt, body, sim, looks, Math.abs(input.move[0]) + Math.abs(input.move[1]) > 0.1, z);
    if (o > 0) { // far out: the drag grabs the globe, the movement keys push it
      // One pixel of the hand is one pixel of the ground, from any height.
      const right = cross(this.heading, this.anchor), g = (o * 2 * Math.tan(this.cam.fovY / 2) * Math.max(20, len(this.cam.pos) - R)) / (R * Math.max(320, px) * DRAG * (input.lookSpeed ?? 1)), key = 0.95 * o * dt;
      const mv = mad(mul(right, -l[0] * g + input.move[0] * key), this.heading, l[1] * g + input.move[1] * key), a = len(mv);
      if (a > 1e-7) {
        this.goal = null;
        if (z >= HOLD_HI) this.orbit = norm(mad(mul(this.anchor, Math.cos(a)), mul(mv, 1 / a), Math.sin(a)));
        else this.orbit = norm(mad(this.orbit, mv, 1));
      }
    }
    const hold = ramp(HOLD_LO, HOLD_HI, z);
    if (hold === 0) this.orbit = [...up];
    this.anchor = hold === 0 ? [...up] : arc(up, this.orbit, hold, this.heading);
    this.heading = carry(this.heading, before, this.anchor);
    this.heading = norm(rotate(this.heading, this.anchor, -l[0] * (1 - o)));
    this.pitch = clamp(this.pitch - l[1] * (1 - o), PITCH_LO, PITCH_HI);
    this.quiet = looks > 1e-6 || input.use ? 0 : this.quiet + dt;
    if (looks > 1e-6) this.after = null;
    const m = input.level ? Math.hypot(input.move[0], input.move[1]) : 0, stick = m > 0.1 ? Math.atan2(input.move[0], input.move[1]) : 0, out = Math.abs(stick);
    this.across = out > (this.across ? 0.78 : 0.96);
    if (out === 0 || (stick * this.swungAt < 0 && out < 2.4)) this.swung = 0;
    else if (looks > 1e-4 || !this.across) this.swung = damp(this.swung, 0, looks > 1e-4 ? 9 : 2, dt);
    if (this.swung === 0 || out > Math.abs(this.swungAt)) this.swungAt = stick;
    this.slip = this.swung === 0 ? 0 : this.swung * Math.min(1, out / Math.abs(this.swungAt));
    if (z < 0.5) this.settle(dt, body, sim, !!input.caught, !!input.level);
  }

  /** Nobody looks around and he is on his way: the view swings in behind him, and rises and falls with the slope. */
  private settle(dt: number, body: Body, sim: Sim, held: boolean, thumbs: boolean): void {
    const p = body.info, v = tangent(p.vel, p.up), s = len(v), alone = body.bound !== null, ease = (thumbs ? ramp(0.7, 1, this.quiet) : ramp(QUIET, QUIET + 0.8, this.quiet)) * ramp(0.8, 2, s);
    if (this.after !== null && !this.gaze) { // back to where the visitor had it before something came down from the sky
      const e = this.after - this.pitch;
      this.pitch += clamp(e * 2, -0.6, 0.6) * dt;
      if (Math.abs(e) < 0.01) this.after = null;
    }
    if (ease <= 0 || this.gaze || (held && !alone)) return; // with the pointer caught the hand is on the view all the time: nobody else turns it
    const to = mul(v, 1 / s), err = Math.atan2(dot(cross(this.heading, to), p.up), dot(this.heading, to)), a = Math.abs(err);
    // (One thumb has to be enough for the whole planet: a stick pushed a little aside steers him in a wide curve, one held to the side sends him there, and the view comes round behind him.)
    const rate = thumbs && !alone ? (this.across ? clamp(2.8 * a, 0, 1.22) * ramp(2.95, 2.7, a) : a) : clamp(1.5 * a, 0, alone ? 1.5 : 0.8) * (alone ? 1 : ramp(2.5, 1.9, a)); // walking towards the viewer is no reason to turn round
    const by = Math.sign(err) * Math.min(a, rate * ease * dt);
    this.heading = norm(rotate(this.heading, this.anchor, by)); if (this.across) this.swung += by;
    if (body.mode === 'air' && !alone) return; // in the air the pitch steers
    const here = sim.ground(p.up).h, far = 9, ahead = sim.ground(mad(p.up, this.heading, far / R)).h, slope = clamp(Math.atan2(ahead - here, far), -0.6, 0.6);
    const e = REST + 0.42 * slope - this.pitch;
    this.pitch += clamp(e * 1.1, -0.35, 0.35) * ease * dt;
  }

  /** While a meteor falls the view drifts towards it, unless the visitor is looking around, walking, aiming or pressing again: then it is his.
   *  The place it falls on never leaves the picture, and it stays what the resting pointer means. */
  private watch(dt: number, body: Body, sim: Sim, looked: number, walks: boolean, z: number): void {
    const g = this.gaze;
    if (!g) return;
    g.left -= dt;
    if (g.left < 0) { this.after = g.resist < 0.3 ? g.pitch : null; this.gaze = null; return; }
    if (this.exact) g.resist = 1.5; // the next press already
    g.resist = walks ? 1.5 : Math.min(1.5, g.resist + looked * 60 + (this.hand > 60 ? 9 * dt : 0)) * Math.exp(-0.25 * dt); // (nothing may slide away under a pointer that is being aimed)
    const free = 1 - ramp(0.25, 0.7, g.resist);
    g.power = damp(g.power, free * ramp(0, 0.8, g.left), free < 0.5 ? 9 : 1.7, dt);
    const at = g.flying && sim.meteor ? sim.meteor.pos : g.pos;
    if (z > 0.5) { // from space: turn the globe until the target is comfortably on this side
      const a = norm(at), ang = Math.acos(clamp(dot(this.orbit, a), -1, 1));
      if (ang > 0.75) this.orbit = arc(this.orbit, a, Math.min(1, (g.power * Math.min(0.55, (ang - 0.7) * 0.9) * dt) / ang), this.heading);
      return;
    }
    const up = body.info.up, eye = mad(body.info.pos, up, EYE), to = norm(sub(at, eye)), spot = norm(sub(mul(g.target, R + sim.ground(g.target).h), eye)); // seen from him: what comes, and the place it falls on
    const off = (d: Vec3): number => { const n = tangent(d, up); return len(n) > 0.05 ? Math.atan2(dot(cross(this.heading, n), up), dot(this.heading, n)) : 0; }, high = (d: Vec3): number => Math.asin(clamp(dot(d, up), -1, 1));
    const err = off(to), side = off(spot), seen = Math.abs(side) < 0.62, most = seen ? 0.4 : 0.9;
    let turn = clamp((err - clamp(err, -0.2, 0.2)) * 1.5, -most, most) * g.power * dt;
    if (seen && Math.abs(side - turn) > Math.max(0.5, Math.abs(side))) turn = 0;
    if (turn) this.heading = norm(rotate(this.heading, this.anchor, turn));
    // Up, as far as the place itself stays in the lower part of the picture; and never lower than the visitor had it.
    const rise = Math.max(0, dip(this.radX - R) - dip(EYE + 1)) * 0.92, goal = Math.max(g.pitch, Math.min(high(to) - 0.12, high(spot) + 0.3, 0.3) + rise);
    this.pitch += clamp((goal - this.pitch) * 1.3, -0.35, 0.35) * g.power * dt;
  }

  /** Turn the state into an actual view: position, direction, lens, and never inside a hill or under water by accident. */
  private compose(dt: number, body: Body, sim: Sim, input: InputState, aspect: number, px: number, moved: boolean, collide?: Collide): void {
    const p = body.info, z = this.zoom, cam = this.cam, U = this.anchor, F = this.heading, side = cross(F, U), shoulder = 1 - ramp(0, 0.3, z);
    const v = p.vel, speed = len(v), air = body.mode === 'air' ? ramp(0.1, 0.8, body.airTime) : 0;

    // The point the camera turns about: rigidly with the body, plus a soft velocity-dependent trail. Never late, only relaxed.
    const trail = speed > 0.01 ? mul(v, (-0.95 * (1 - Math.exp(-speed / 13)) * (1 + 1.6 * ramp(20, 70, speed))) / speed) : ([0, 0, 0] as Vec3);
    const lag = this.lag.step(trail, 7, 1, dt);
    // Height: a spring that knows the climb rate. Hills do not lag, bumps are ironed out, take-off and touch-down land softly in it.
    const r0 = len(p.pos) - body.bob, om = 16, vr = clamp(dot(v, p.up) + (body.mode === 'ground' ? body.heave : 0), -120, 120);
    if (Math.abs(this.radX - r0) > 5) { this.radX = r0; this.radV = vr; }
    if (body.landed > 14) this.radV = Math.max(this.radV, -14);
    this.radV = (this.radV + dt * (om * om * (r0 - this.radX) + 1.8 * om * vr)) / (1 + 1.8 * om * dt + om * om * dt * dt);
    this.radX += this.radV * dt;
    this.sky = damp(this.sky, air > 0 && body.aloft ? 1 : 0, 3.2, dt);
    this.eye.step(EYE + AIR.eye * this.sky - 0.4 * air * ramp(12, 30, speed) - (body.mode === 'swim' ? 0.05 : 0), 7, 1, dt);
    this.focus = damp(this.focus, (input.use || this.working) && z < 0.2 ? 1 : 0, 7, dt);
    this.aside.step((SIDE + AIR.side * this.sky + WORK * this.focus) * Math.min(1, aspect / 1.5), 5, 1, dt);
    this.makeWay(dt, body, input, aspect);
    this.openFor -= dt;
    this.open.step(this.openFor > 0 ? 1 : 0, this.openFor > 0 ? 5 : 1.6, 1, dt);
    this.boom.step(1 + 0.16 * ramp(4.5, 8, speed) + 0.5 * ramp(14, 60, speed) + AIR.boom * this.sky, 4, 1, dt);
    this.wide.step(0.05 * ramp(4.5, 8, speed) + 0.17 * ramp(14, 70, speed), 5, 1, dt);

    const w = ramp(HOLD_LO, HOLD_HI, z), pivot = mad(mul(U, lerp(this.radX + this.eye.x, R + 12, w)), lag, shoulder);
    const r = len(pivot), alt = r - R;
    // A phone held upright: from further back and looking down a little, so that he stands above the thumbs; and out in space the planet fits the width.
    const tall = input.level ? ramp(0.72, 0.58, aspect) : 0, far = input.level ? Math.max(FOV_FAR, 2 * Math.atan(0.297 / aspect)) : FOV_FAR;
    const L0 = NEAR_LEN * (1 + 0.42 * tall) * this.boom.x * (1 - 0.07 * this.focus) * (1 + 0.38 * this.open.x), L1 = Math.max(260, FAR_DIST - r);
    const L = L0 * Math.exp(z * Math.log(L1 / L0));
    const fov = lerp(FOV + this.wide.x + 0.09 * this.open.x - 0.02 * this.focus, far, ramp(0.1, 1, z));

    // Near the ground the pitch is the visitor's. Going up, the picture hangs on to the horizon instead, until the planet is round.
    const s = ramp(0.02, 0.46, z), rise = Math.max(0, dip(alt) - dip(EYE + 1)) * 0.92;
    const mine = -this.pitch + rise, d = 0.15 * ramp(0.04, 0.36, z) * (1 - ramp(0.6, 0.97, z));
    let bp = mine, alpha = mine, C: Vec3 = pivot;
    for (let i = 0; i < 5; i++) {
      C = mad(mad(pivot, F, -L * Math.cos(bp)), U, L * Math.sin(bp));
      const rc = len(C), hc = rc - R, limb = lerp(0.16, Math.asin(Math.min(1, R / Math.max(rc, R + 1))), ramp(0.42, 1, z));
      alpha = lerp(mine, dip(hc) + limb - (this.pitch + 0.1) * 0.55 * (1 - ramp(0.5, 0.9, z)), s);
      const gamma = Math.acos(clamp(dot(C, U) / rc, -1, 1)) * (Math.cos(bp) >= 0 ? 1 : -1); // local up turns between body and camera
      bp = alpha + d - gamma * ramp(0, 0.3, z);
    }
    const over1 = (this.aside.x * (1 - 0.35 * this.open.x) * (1 + 0.25 * (this.boom.x - 1)) + this.way) * shoulder;
    const plain = mad(C, side, over1), loose = ramp(0.15, 0.3, z);
    if (collide && loose < 1) C = mix3(this.squeeze(dt, collide, pivot, C, U, side, over1), plain, loose); else { C = plain; this.near = 1; this.high = 0; }

    // Stay out of the land and out of the water (unless the explorer dives, then go under cleanly).
    const headUnder = body.mode === 'swim' ? body.depth - 1.5 : -1;
    this.under = this.under ? headUnder > 0.12 : headUnder > 0.5;
    const rc = len(C), dc = mul(C, 1 / rc), g = sim.ground(dc), surface = R + g.h + g.water, clear = 0.42 + 0.03 * L;
    let lo = R + g.h + clear;
    if (g.water > 0.02 && !this.under) lo = Math.max(lo, surface + 0.38 + 0.02 * L);
    let need = smax(rc, lo, 0.5 + 0.08 * L) - rc;
    for (const f of [0.35, 0.65]) { // a ridge between the camera and the explorer: look over it
      const q = mix3(pivot, C, f), rq = len(q), gq = sim.ground(mul(q, 1 / rq));
      need = Math.max(need, (R + gq.h + 0.3 - rq) / f);
    }
    if (this.under && z < 0.1) need = Math.min(need, Math.max(lo, surface - 0.45) - rc);
    this.lift = need > this.lift ? damp(this.lift, need, 26, dt) : damp(this.lift, need, 5, dt);
    if (this.lift < lo - rc - 0.18) this.lift = lo - rc - 0.18;
    if (Math.abs(this.lift) > 1e-4) C = mul(dc, rc + this.lift);

    // Direction: down by alpha from the camera's own horizontal, plus what the lift asks for.
    const uc = norm(C), fc = norm(tangent(F, uc)), over = (Math.atan2(Math.max(0, this.lift), L) * 0.85 + 0.42 * this.high) * (1 - s);
    this.dodge = damp(this.dodge, over, 18, dt);
    const tilt = alpha + this.dodge + (input.level ? 0.07 + 0.03 * tall : 0) * shoulder; // (thumbs aim with the middle of the picture: it has to be land, not sky)
    let fwd = mad(mul(fc, Math.cos(tilt)), uc, -Math.sin(tilt)), upv = mad(mul(fc, Math.sin(tilt)), uc, Math.cos(tilt));
    if (z === 1 && !this.lens) { fwd = mul(uc, -1); upv = fc; }
    const banked = this.calm ? 0 : 0.1 * body.bank * shoulder; // in a turn the horizon leans a little with him
    if (Math.abs(banked) > 1e-4) upv = norm(mad(upv, cross(fwd, upv), -banked));

    const clean: [Vec3, Vec3, Vec3] = [C, fwd, upv];
    // Shake: rotation mostly, squared so small knocks stay small.
    this.trauma = Math.max(0, this.trauma - dt * 0.95);
    const roll = this.flight?.title ? -0.1 * Math.sin(Math.PI * sat(this.flight.t / this.flight.dur)) ** 2 : 0;
    const q = this.trauma * this.trauma * (1 - 0.8 * ramp(0.3, 0.9, z)) * (this.calm ? 0.2 : 1), n = this.clock * 21;
    if (q > 1e-5 || roll) {
      const rt = cross(fwd, upv);
      fwd = norm(mad(mad(fwd, rt, 0.05 * q * wobble(n, 1)), upv, 0.05 * q * wobble(n, 2)));
      upv = norm(tangent(mad(upv, rt, 0.045 * q * wobble(n * 0.8, 3) + roll), fwd));
      C = mad(mad(C, rt, 0.13 * q * wobble(n * 0.9, 4)), upv, 0.13 * q * wobble(n * 0.9, 5));
    }
    cam.pos = C; cam.fwd = norm(fwd); cam.up = norm(upv); cam.fovY = fov;
    if (this.lens) this.portrait(body);
    const gap = Math.max(0.3, len(cam.pos) - (R + g.h));
    const tight = this.near < 0.97 || (loose < 1 && len(this.give.x) > 0.02) ? 0.5 : 1; // beside a wall the picture may not begin behind it
    cam.near = clamp(0.055 * tight * Math.min(L, gap * 2.2), 0.1, 46); cam.far = 6000;
    this.point(clean, L, sim, input, aspect, px, dt, moved, body);
  }

  /** Houses and trunks. The lens is a small body of its own: it wants to be in its place, and where something solid is in the way it slides
   *  along it. So it can never be inside a wall, and it can never leap. A house in the line of sight: over the other shoulder, or closer.
   *  No room at all: up, and over his head. */
  private squeeze(dt: number, collide: Collide, pivot: Vec3, C: Vec3, U: Vec3, side: Vec3, over: number): Vec3 {
    const h = this.heading, h0 = this.wasHeading ?? h, turn = Math.atan2(dot(cross(h0, h), U), dot(h0, h)), g = this.give, back = sub(C, pivot);
    this.wasHeading = [...h];
    const arm = (k: number): Vec3 => mad(back, side, over * k), push = (q: Vec3, r: number): Vec3 => sub(collide(q, r), q);
    const sight = (to: Vec3): number => { let was = false; for (let i = 1; i <= 7; i++) { const on = len(push(mix3(pivot, to, i / 8), 0.06)) > 0.004; if (on && was) return (i - 1.6) / 8; was = on; } return 1; }; // a trunk may pass by, a house may not
    if (Math.abs(turn) > 1e-6) { g.x = rotate(g.x, U, turn); g.v = rotate(g.v, U, turn); } // it turns with the view
    g.step([0, 0, 0], 4.5, 1, dt);
    this.shoulder.step(this.shoulderTo, 4.5, 1, dt); this.room.step(this.sees, this.sees < this.room.x ? 6 : 2.6, 1, dt);
    const place = mad(pivot, arm(this.shoulder.x), clamp(this.room.x, 0.2, 1));
    let q = add(place, g.x);
    q = mad(q, push(q, 1.05), 1 - Math.exp(-8 * dt)); // it feels a wall before it touches it
    for (let i = 0; i < 2; i++) { const p = push(q, 0.28), l = len(p); if (l < 1e-5) break; q = add(q, p); const n = mul(p, 1 / l), into = dot(g.v, n); if (into < 0) g.v = mad(g.v, n, -into); }
    g.x = sub(q, place);
    this.sees = Math.max(0.25, sight(q));
    if (len(g.x) > 0.6 || this.sees < 1 || this.shoulderTo !== 1) {
      const cost = [1, 0.1, -0.85].map((k) => { const to = add(pivot, arm(k)); return len(push(to, 0.3)) + 3 * (1 - sight(to)) - (k === this.shoulderTo ? 0.5 : 0) - (k === 1 ? 0.3 : 0); });
      this.shoulderTo = [1, 0.1, -0.85][cost.indexOf(Math.min(...cost))];
    }
    const arms = sub(q, pivot), k = (this.high = ramp(1.7, 0.35, len(arms))), to = mad(arms, U, 0.95 * k);
    this.near = clamp(len(to) / Math.max(0.1, len(back)), 0.05, 1.2);
    return add(pivot, to);
  }
  /** He never stands in front of what is meant: when the pointer comes to rest on him, he moves over, just far enough. */
  private makeWay(dt: number, body: Body, input: InputState, aspect: number): void {
    const c = input.cursor, cam = this.cam, p = body.info;
    let want = 0;
    if (c && this.zoom < 0.2 && !this.lens) {
      const v = sub(mad(p.pos, p.up, 0.95), cam.pos), k = Math.max(1, dot(v, cam.fwd)) * Math.tan(cam.fovY / 2); // m to the edge of the picture, where he is
      const d = c[0] * aspect * k - dot(v, cross(cam.fwd, cam.up)) - this.way, high = Math.abs(c[1] * k - dot(v, cam.up)); // the pointer beside him, as if he had not moved
      if (d < -0.48) this.waySide = -1; else if (d > -0.22) this.waySide = 1; // outwards if possible: the middle of the picture stays free
      const room = ROOM * ramp(1.5, 1.05, high);
      if (Math.abs(d) < room) want = this.waySide > 0 ? room - d : -room - d;
    }
    this.way = damp(this.way, want, (Math.abs(want) > Math.abs(this.way) ? 6 : 2.2) * ramp(900, 200, this.hand), dt);
    if (want === 0 && Math.abs(this.way) < 1e-3) this.way = 0;
  }

  // ------------------------------------------------------------------------------------------------ what the pointer means
  private point([C, fwd, up]: [Vec3, Vec3, Vec3], L: number, sim: Sim, input: InputState, aspect: number, px: number, dt: number, moved: boolean, body: Body): void {
    if (this.title || this.flight) { this.aim = this.grip = this.spot = null; this.onWorld = false; return; }
    const c = input.cursor ?? [0, 0], t = Math.tan(this.cam.fovY / 2), dir = norm(mad(mad(fwd, cross(fwd, up), c[0] * t * aspect), up, c[1] * t)), one = (2 * t) / Math.max(200, px); // rad per pixel
    const hand = Math.hypot((c[0] - this.was.x) * aspect, c[1] - this.was.y) * px * 0.5, calm = len(sub(C, this.was.pos)) < 2e-4 && len(sub(fwd, this.was.fwd)) < 1e-5 && hand < 0.02;
    this.was = { x: c[0], y: c[1], pos: C, fwd }; this.ray = dir; this.hand = damp(this.hand, hand / Math.max(dt, 1e-3), 14, dt);
    this.still = calm ? this.still + dt : 0; this.pointer = [c[0], c[1]]; this.pointed = !!input.cursor || input.use;

    this.leads = this.steered ? 0.4 : this.leads - dt;
    const led = input.use && !!this.grip && !!input.level && !this.fixed && this.leads > 0; // thumbs aim with the dot alone, walking and turning all the while: what they hold keeps to the dot, at the speed of a storm
    if (input.use && this.grip && !led) { // held: the place belongs to the world now, and moves only with the visitor's hand
      const g = this.grip, h = this.onShell(g, C, dir);
      if (moved && !this.fixed) g.spot = arc(norm(add(g.spot, sub(h, g.hit))), h, 1 - Math.exp(-dt / 0.12), this.heading);
      g.hit = h; this.spot = g.spot;
      this.put(sim, C, body, input);
      return;
    }
    this.grip = null;
    const k = this.keep;
    if (k) { // the view is moving by itself while the pointer rests: a second press means the same place as the first
      if (!this.gaze && this.after === null) k.left -= dt;
      if (led || this.steered || k.left < 0 || Math.hypot((c[0] - k.x) * aspect, c[1] - k.y) * px * 0.5 > 12) this.keep = null;
      else if (this.spot) { this.onWorld = true; if (input.use) this.grasp(sim, C, this.spot, dir); this.put(sim, C, body, input); return; }
    }
    if (this.spot && this.still > 0.2 && !input.use && !this.exact) { this.put(sim, C, body, input); return; } // nothing moves: neither does the aim, whatever the waves do

    const skip = this.zoom < 0.15 ? Math.max(0, L * this.near - 0.7) : 0; // never the ground behind the explorer
    let hit = sim.raycast(mad(C, dir, skip), dir)?.pos ?? null;
    if (!hit) { // a hair above a crest, or beside the globe: that still counts as the land
      const down = tangent(mul(C, -1 / len(C)), dir), l = len(down);
      if (l > 1e-4) hit = sim.raycast(mad(C, dir, skip), norm(mad(dir, down, (11 * one) / l)))?.pos ?? null;
    }
    if (hit) hit = this.touch(sim, C, dir, hit);
    const foot = this.foot(sim, C, hit, c[0], c[1], aspect, px, dt, body);
    if (foot) { const g = sim.ground(foot); hit = mul(foot, R + g.h + g.water); }
    this.onWorld = hit !== null;
    const to = hit ? norm(hit) : this.brink(sim, C, dir, skip);
    if (this.spot && !input.use && !this.exact && hit) { // where one pixel is many metres of ground the place glides instead of leaping; a quick hand is never held back
      const dist = len(sub(hit, C)), metres = (dist * one) / Math.max(0.02, Math.abs(dot(dir, sim.ground(to).normal))), lag = 0.055 * ramp(0.15, 0.7, metres) * ramp(5, 0.6, hand);
      this.spot = lag > 0.002 ? arc(this.spot, to, 1 - Math.exp(-dt / lag), this.heading) : to;
    } else if (led && this.spot) { const a = Math.acos(clamp(dot(this.spot, to), -1, 1)); this.spot = arc(this.spot, to, Math.min(1 - Math.exp(-dt / 0.08), (110 * dt) / Math.max(0.01, R * a)), this.heading); } else this.spot = to;
    if (input.use) this.grasp(sim, C, to, dir);
    this.put(sim, C, body, input);
  }

  /** The last centimetres: the march stops a hair above the ground, and seen flat that hair is a step. */
  private touch(sim: Sim, C: Vec3, dir: Vec3, hit: Vec3): Vec3 {
    let t = dot(sub(hit, C), dir);
    for (let i = 0; i < 3; i++) { const p = mad(C, dir, t), r = len(p), g = sim.ground(mul(p, 1 / r)), n = g.water > 0.05 ? mul(p, 1 / r) : g.normal; t += clamp((r - R - g.h - g.water) / Math.max(0.05, -dot(dir, n)), -0.5, 0.8); }
    return mad(C, dir, t);
  }
  /** The pointer is on something that stands: a tree, a house, a villager. Then the ground under it is meant, not the hill behind. */
  private foot(sim: Sim, C: Vec3, hit: Vec3 | null, x: number, y: number, aspect: number, px: number, dt: number, body: Body): Vec3 | null {
    const s = this.seen, far = (ax: number, ay: number): number => Math.hypot((ax - x) * aspect, ay - y) * px * 0.5;
    if (s && s.pos && far(s.at[0], s.at[1]) < 9) {
      const d = norm(s.pos), g = sim.ground(d), over = len(s.pos) - R - g.h - g.water, dist = len(sub(s.pos, C));
      if (over > 1.1 + 0.004 * dist && over < 80 && (!hit || len(sub(hit, C)) - dist > 1.2) && len(sub(s.pos, mad(body.info.pos, body.info.up, 1))) > 1.7) this.thing = { dir: d, left: 0.12, x, y };
    }
    const t = this.thing;
    if (!t) return null;
    if ((t.left -= dt) < 0 || far(t.x, t.y) > 14) { this.thing = null; return null; }
    return t.dir;
  }
  /** The button went down in this very frame. */
  press(sim: Sim): void { if (this.spot && !this.grip) this.grasp(sim, this.was.pos, this.spot, this.ray); }
  /** The pointer is on the sun, or as good as. */
  atSun(sun: Vec3): boolean { return !this.onWorld && dot(this.ray, sun) > 0.987; }
  /** "Go there": the place at a point of the picture (NDC). Nothing happens on the sky. */
  wish(input: InputState, sim: Sim, aspect: number, go: (to: Vec3) => void): void {
    const c = input.go, t = Math.tan(this.cam.fovY / 2), { fwd, pos } = this.was, up = norm(tangent(this.cam.up, fwd));
    if (!c) return;
    if (this.onWorld && this.aim && Math.hypot(c[0] - this.pointer[0], c[1] - this.pointer[1]) < 0.02) { go(this.aim); return; } // exactly where the ring is
    const dir = norm(mad(mad(fwd, cross(fwd, up), c[0] * t * aspect), up, c[1] * t)), hit = sim.raycast(mad(pos, dir, this.zoom < 0.15 ? 3 : 0), dir);
    if (hit) go(hit.pos);
  }
  /** Take hold of the place under the pointer, exactly there. */
  private grasp(sim: Sim, C: Vec3, spot: Vec3, dir: Vec3): void {
    const g = sim.ground(spot), at = mul(spot, R + g.h + g.water), dist = len(sub(at, C)), e = clamp(dist * 0.2, 2, 9);
    const t = norm(tangent(Math.abs(spot[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], spot)), b = cross(spot, t), h = (d: Vec3, k: number): number => { const q = sim.ground(mad(spot, d, (k * e) / R)); return q.h + q.water; };
    // The slope of the land there, as wide as the hand is coarse; from far out only the globe itself counts.
    const flat = ramp(260, 60, dist), n = norm(mad(mad(spot, t, (-flat * (h(t, 1) - h(t, -1))) / (2 * e)), b, (-flat * (h(b, 1) - h(b, -1))) / (2 * e))), radius = len(at);
    this.grip = { centre: mad(at, n, -radius), radius, far: dist * 4 + 60, spot, hit: spot };
    this.grip.hit = this.onShell(this.grip, C, dir);
    this.spot = spot; this.keep = { x: this.was.x, y: this.was.y, left: 1.5 };
  }
  private onShell(g: Grip, C: Vec3, dir: Vec3): Vec3 {
    const o = sub(C, g.centre), b = dot(o, dir), q = b * b - dot(o, o) + g.radius * g.radius;
    let t = q > 0 ? -b - Math.sqrt(q) : -b; // past the edge: the edge
    if (q > 0 && t < 0.05) t = -b + Math.sqrt(q);
    return norm(mad(C, dir, clamp(t, 0.05, g.far)));
  }
  /** The pointer is on the sky: the edge of the land below it. Near the ground that is the crest one sees there, not the far side of it. */
  private brink(sim: Sim, C: Vec3, dir: Vec3, skip: number): Vec3 {
    const near = -dot(C, dir), down = tangent(mul(C, -1 / len(C)), dir), l = len(down);
    if (this.zoom < 0.3 && l > 1e-4) {
      const cast = (a: number): Vec3 | null => { const d = mad(mul(dir, Math.cos(a)), down, Math.sin(a) / l); return sim.raycast(mad(C, d, skip), d)?.pos ?? null; };
      let lo = 0, hit: Vec3 | null = null;
      for (let hi = 0.05; hi < 1.6; hi *= 1.8) { hit = cast(hi); if (hit) { for (let i = 0; i < 7; i++) { const m = (lo + hi) / 2, q = cast(m); if (q) { hi = m; hit = q; } else lo = m; } return norm(hit); } lo = hi; }
    }
    if (near > 0) return norm(mad(C, dir, near));
    const u = norm(C), f = tangent(dir, u), a = Math.min(Math.acos(R / Math.max(R, len(C))), 0.3);
    return len(f) > 1e-3 ? norm(mad(mul(u, Math.cos(a)), norm(f), Math.sin(a))) : u;
  }
  private put(sim: Sim, C: Vec3, body: Body, input: InputState): void {
    const d = this.spot!, g = sim.ground(d), p = body.info;
    this.aim = mul(d, R + g.h + g.water); this.aimNormal = g.water > 0.05 ? [...d] : g.normal;
    this.aimDist = len(sub(this.aim, mad(p.pos, p.up, 1.2)));
    this.aimRadius = this.reach(input.tool === 'raise' && input.run ? 'dig' : input.tool, this.aim, C);
  }
  /** m on the ground that a power reaches at that place. */
  reach(tool: ToolId, at: Vec3, from: Vec3 = this.was.pos): number {
    return tool === 'raise' || tool === 'dig' ? brushAt(len(sub(at, from)), this.zoom) * (tool === 'dig' ? 0.8 : 1) : (REACH[tool] ?? 20) * (1 + 1.4 * this.zoom ** 2) * MIGHT.now;
  }

  private portrait(body: Body): void {
    const l = this.lens!, p = body.info, h = rotate(p.heading, p.up, l.yaw), at = mad(mad(p.pos, p.up, l.height), cross(p.heading, p.up), l.side ?? 0);
    const d = mad(mul(h, Math.cos(l.pitch)), p.up, Math.sin(l.pitch));
    this.cam.pos = mad(at, d, l.dist); this.cam.fwd = mul(d, -1);
    this.cam.up = norm(tangent(p.up, this.cam.fwd)); this.cam.fovY = l.fov ?? 0.6;
  }
}
