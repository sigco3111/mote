/**
 * How the explorer moves: every pose is computed, none is recorded.
 *
 * On the ground the feet come first. A planted foot is nailed to the world; the body travels over it, the heel rolls up, the foot swings
 * to where the next step has to land, and the hips, spine and arms follow from that. Everything else (air, jets, water, being thrown)
 * is a pose built from the state of flight. When the state changes, the difference to the new pose is remembered and melts away, so
 * reactions start in the same frame and nothing ever pops.
 */
import { type Bus, type Frame, isGift, MIGHT, type Omen, R, type Sim, type ToolId } from '../contracts';
import { add, clamp, cross, dot, len, mad, mul, norm, sub, tangent, type Vec3 } from '../math';
import { type Body, surfaceOf } from './body';
import { ARM_TILT, B, BONES, GRIP, J, LEG_X } from './explorer';
import { damp, lerp, qarc, qbasis, qconj, qid, qmul, qrot, qslerp, type Quat, qx, qy, qz, ramp, sat, Spring, wobble } from './quat';
import { CANT, type Deed, DEEDS, flat, giant, glide, heed, HEEDS, DRIFT, loft, N, PACE, PASTIME, play, type Shot, SLAMS, sunHeld, type Tale, TOOL_LIGHT } from './spells';

const TAU = Math.PI * 2;
const L1 = len(sub(J[B.kneeL], J[B.thighL])), L2 = len(sub(J[B.footL], J[B.kneeL])), REACH = L1 + L2 - 0.006;
const UP = len(sub(J[B.elbL], J[B.armL])), FO = len(sub(J[B.handL], J[B.foreL]));
/** In the pattern the crook of the pole bends forward and to the pack's middle: this brings that direction onto +Z. */
const CROOK = ((): Quat => { const z = norm([J[B.lantern][0] - GRIP[0], 0, J[B.lantern][2] - GRIP[2]]); return qconj(qbasis(cross([0, 1, 0], z), [0, 1, 0], z)); })();
const ANKLE = J[B.footL][1], ANKLE_Z = J[B.footL][2], HEEL = -0.072, BALL = J[B.toeL][2], HIP_Y = J[B.thighL][1];

/** Everything the figure can do, as numbers. Limbs are described hanging straight down; index 0 = left, 1 = right. */
interface Pose {
  hip: Vec3; // pelvis against the body frame (left, up, forward), absolute, m
  pelvis: Quat; spine: Quat; chest: Quat; neck: Quat; head: Quat;
  clav: [Quat, Quat]; arm: [Quat, Quat]; elbow: [number, number]; roll: [number, number]; hand: [Quat, Quat]; grip: [number, number];
  thigh: [Quat, Quat]; knee: [number, number]; foot: [Quat, Quat]; toe: [number, number];
}
const rest = (): Pose => ({
  hip: [...J[B.pelvis]], pelvis: qid(), spine: qid(), chest: qid(), neck: qid(), head: qid(), clav: [qid(), qid()], arm: [qid(), qid()], elbow: [0.25, 0.25], roll: [0, 0], hand: [qid(), qid()], grip: [0.35, 0.35],
  thigh: [qid(), qid()], knee: [0.1, 0.1], foot: [qid(), qid()], toe: [0, 0],
});
const side = (i: number): number => (i === 0 ? 1 : -1);
/** Upper arm: raise forward, out to the side, and turn the elbow's bend inwards. */
const armQ = (i: number, fwd: number, out: number, turn = 0): Quat => qmul(qmul(qz(side(i) * out), qx(-fwd)), qy(-side(i) * turn));
const legQ = (i: number, fwd: number, out: number, turn = 0): Quat => qmul(qmul(qz(side(i) * out), qx(-fwd)), qy(side(i) * turn));
const wristQ = (i: number, palm: number, up = 0): Quat => qmul(qz(-side(i) * palm), qx(-up));
const bend = (pitch: number, yaw = 0, left = 0): Quat => qmul(qmul(qy(yaw), qx(pitch)), qz(-left));

/** Linear table over speed. */
const table = (rows: number[][]) => (v: number, k: number): number => {
  let i = 0;
  while (i < rows.length - 2 && v > rows[i + 1][0]) i++;
  const a = rows[i], b = rows[i + 1], t = sat((v - a[0]) / (b[0] - a[0]));
  return a[k] + (b[k] - a[k]) * t;
};
//                 speed  strides/s stance  lift   bob    sink   lean   arms   elbow  yaw   sway
const GAIT = table([
  [0.0, 0.55, 0.72, 0.035, 0.008, 0.012, 0.02, 0.1, 0.24, 0.04, 0.012],
  [0.8, 0.78, 0.67, 0.045, 0.014, 0.018, 0.03, 0.22, 0.28, 0.07, 0.022],
  [1.6, 1.08, 0.6, 0.06, 0.022, 0.028, 0.045, 0.36, 0.32, 0.1, 0.024],
  [2.6, 1.4, 0.52, 0.09, 0.02, 0.045, 0.07, 0.5, 0.48, 0.13, 0.02],
  [3.6, 1.5, 0.4, 0.15, -0.018, 0.05, 0.11, 0.55, 0.95, 0.14, 0.014],
  [5.5, 1.62, 0.3, 0.27, -0.034, 0.062, 0.18, 0.72, 1.35, 0.16, 0.01],
  [8.2, 1.9, 0.24, 0.37, -0.04, 0.075, 0.25, 0.92, 1.5, 0.19, 0.008],
  [11, 2.15, 0.21, 0.41, -0.038, 0.085, 0.3, 1.0, 1.55, 0.2, 0.008],
]);

interface Foot {
  planted: boolean;
  at: Vec3; // point on the ground under the ankle, world
  n: Vec3; // ground normal there
  dir: Vec3; // where the toes point, unit, tangent
  pitch: number; // + = heel up
  s: number; // progress of the swing
  rel: [number, number]; // take-off point in the body's frame (forward, left)
  from: number; // foot height at take-off
  pitch0: number;
  dir0: Vec3;
  lift: number;
  time: number; // 0 = driven by the gait clock, otherwise the length of a standing step in s
  ankle: Vec3; // result, world
  rot: Quat; // result, world
  toe: number;
}
const newFoot = (): Foot => ({ planted: true, at: [0, 0, 0], n: [0, 1, 0], dir: [0, 0, 1], pitch: 0, s: 1, rel: [0, 0], from: 0, pitch0: 0, dir0: [0, 0, 1], lift: 0.05, time: 0, ankle: [0, 0, 0], rot: qid(), toe: 0 });

export interface Scene { time: number; sim: Sim; cast: Frame['cast']; omens: Omen[]; camFwd: Vec3; sun: Vec3; zoom: number; /** The visitor holds the sun. */ grasp?: boolean }
/** A hand that has somewhere to be: palm centre and facing in the body frame, or round the staff. */
interface Hold { at: Vec3; n: Vec3; on: number; fist: number }
type State = 'spell' | 'ground' | 'jump' | 'fall' | 'jet' | 'swim' | 'tumble' | 'rise';

export class Animator {
  /** Bone frames relative to the feet position `body.info.pos`, world axes. */
  readonly rot: Quat[] = Array.from({ length: BONES }, qid);
  readonly pos: Vec3[] = Array.from({ length: BONES }, () => [0, 0, 0] as Vec3);
  readonly feet = [newFoot(), newFoot()] as const;
  phase = 0; // of the left foot, 0 = heel strike
  state: State = 'ground';
  /** The middle of both palms, world. */
  readonly palms: [Vec3, Vec3] = [[0, 0, 0], [0, 0, 0]];
  /** Which way he faces: the heading of the body, or the target of a spell. */
  fwd: Vec3 = [0, 0, 1];
  /** The running spell and what it shows right now. */
  tale: (Tale & { tool: ToolId; at: Vec3 }) | null = null;
  shot: Shot | null = null;
  /** Strength and colour of the spell's light, eased; how far he hangs above the ground, 0..1. */
  power = 0;
  hue: Vec3 = [1, 0.5, 0.2];
  aloft = 0;
  /** The pole as a staff: 0 = on the pack .. 1 = where `at` / `rot` say (relative to the feet, world axes; at = its grip). */
  readonly staff = { w: 0, at: [0, 0, 0] as Vec3, rot: qid() };
  /** Moments when boots or staff hit the ground, for this frame. */
  readonly slams: Array<{ at: Vec3; power: number }> = [];
  /** What the spell and the omens do to everything loose on him, m/s2: upwards, round him, and a push (world). */
  readonly gale = { lift: 0, swirl: 0, push: [0, 0, 0] as Vec3 };
  squash = new Spring(0);
  /** Set by the last steps: where dust should rise. */
  readonly prints: Array<{ at: Vec3; speed: number; surface: ReturnType<typeof surfaceOf> }> = [];

  private out = rest();
  private off = rest();
  private melt = 9; // s since the last change of state
  private meltRate = 15;
  private drop = new Spring(0);
  private leanF = new Spring(0);
  private leanL = new Spring(0);
  private heave: { x: Vec3; v: Vec3 } = { x: [0, 0, 0], v: [0, 0, 0] }; // how he throws his weight about, rad towards where he pushes himself: in the world, for he may spin round meanwhile
  private reachDown = 0; // 0..1, about to touch down
  private pace = 0; // m/s, his speed of a moment ago
  private gaze = [new Spring(0), new Spring(0)] as const;
  private glance = [0, 0];
  private glanceIn = 2;
  private stroke = 0;
  private stillFor = 0;
  private walked = 0;
  private breath = 0;
  private jumpLeg = 0;
  private settled = false;
  private dive = 0;
  private yaw = 0;
  private x: number[] = new Array<number>(N).fill(0); // the spell's body, spring by spring
  private v: number[] = new Array<number>(N).fill(0);
  private goal: number[] = new Array<number>(N).fill(0);
  private reach = 0; // how far the arms belong to the spell
  private loosed = false; // they have just been given back
  private eyes = 0;
  private whirl = 0;
  private tug: Vec3 = [0, 0, 0];
  private grip: Vec3 = [0, 1, 0]; // of the staff, body frame
  private holds: [Hold, Hold] = [{ at: [0, 0, 0], n: [0, 0, 1], on: 0, fist: 0 }, { at: [0, 0, 0], n: [0, 0, 1], on: 0, fist: 0 }];
  private neck0: Vec3 = [0, 0, 0]; // where the spell's own trunk would carry the neck: the arms follow the difference
  private wasDown = false;
  private sun = 0; // the sun in his hand: 0..1
  private footing = 0; // the body's correction for land that moves by itself, shared by the boots
  /** Whole-body business of his own: landing on one knee, standing against the wind. */
  private deed: { kind: Deed; u: number; k: number } | null = null;
  private fly = { aloft: false, hover: 0, brake: 0, bank: 0, fast: 0, hang: 0 }; // hang: s of hovering
  private bored = 0; // s of standing about with nothing to do
  private next = 6;
  private pastime = 0;
  private guest: { at: Vec3; t: number } | null = null; // people have just knelt down here
  private wind = { k: 0, from: [1, 0, 0] as Vec3 };
  private basis: Quat = qid(); // how much the places of the hands tilt with the body
  private eta = -1;
  /** s of his own time in this frame; his clothes live in it too. */
  tick = 0;
  private tilt: Quat = qid();

  constructor(private bus: Bus) {
    bus.on('power', (e) => {
      const t = this.tale; if (e.phase !== 'strike' || t?.tool !== e.tool) return;
      if (e.tool === 'volcano' && e.power < 0.6) t.kick = 0; // the many small bursts after the great one only shake his arm
      else if (t.strike > 0.3) t.strike = 0;
    });
    bus.on('lightning', () => { if (this.tale && (this.tale.tool === 'storm' || this.tale.tool === 'rain') && this.tale.strike > 0.5) this.tale.strike = 0; });
    bus.on('meteorLaunch', (e) => { this.eta = e.eta; });
    bus.on('crowd', (e) => { if (e.mood === 'pray' && !this.guest) this.guest = { at: e.pos, t: 0 }; });
    bus.on('impact', () => { this.eta = -1; if (this.tale?.tool === 'meteor') this.tale.impact = 0; });
  }

  /** Cut: stand still right where the body is. */
  reset(): void { this.settled = false; this.deed = null; this.fly.hover = this.fly.brake = this.fly.fast = this.fly.hang = this.wind.k = 0; this.basis = qid(); this.state = 'ground'; this.melt = 9; this.phase = 0; this.tale = this.shot = null; this.power = this.reach = this.eyes = this.yaw = this.staff.w = 0; this.squash.set(0); this.drop.set(0); this.leanF.set(0); this.leanL.set(0); this.heave = { x: [0, 0, 0], v: [0, 0, 0] }; this.pace = 0; this.tilt = qid(); this.dive = 0; }

  update(dt: number, body: Body, w: Scene): void {
    // The rewind (mend) makes the whole world hold its breath, except him: up to the blow (0.7 s) he goes by the power's own clock, which runs in real time.
    const my = this.tale, age = my?.tool === 'mend' ? w.omens.reduce((m, o) => (o.kind === 'mend' ? Math.min(m, o.age) : m), 9) : 9, own = my && age < 0.7 ? Math.max(dt, Math.min(age - my.u, 0.05)) : dt;
    if (body.speed < 0.6) dt = own; // (his legs stay with the ground if he is on his way)
    this.tick = dt;
    this.sense(dt, body, w);
    this.clock(own, body, w);
    const p = body.info, up = p.up, fwd = this.fwd, left = cross(up, fwd), root = qbasis(left, up, fwd);
    if (!this.settled) { this.settled = true; for (let i = 0; i < 2; i++) this.stand(i, body, w.sim); }
    this.prints.length = 0; this.footing = body.mode === 'ground' ? body.footing : 0;
    this.breath += dt * (1.5 + 2.4 * sat(body.speed / 8) + (body.mode === 'air' ? 0.8 : 0));
    this.squash.step(0, 13, 0.62, dt);
    if (body.landed > 0) this.squash.v += clamp(body.landed, 2, 26) * 0.21;

    const s = this.classify(body), was = this.state;
    if (s !== was) { this.state = s; this.enter(s, was, body, w.sim); }
    const q = rest();
    if (s === 'spell') { /* the whole body belongs to it, see act() */ }
    else if (s === 'ground' || s === 'rise') this.walk(dt, q, body, w, root);
    else if (s === 'jump' || s === 'fall') this.airborne(dt, q, body, w, root);
    else if (s === 'jet') this.jet(dt, q, body, w, root);
    else if (s === 'swim') this.swim(dt, q, body, w, root);
    else this.tumble(q, body, w);
    if (s === 'rise') this.getUp(q, body.rise);
    this.look(dt, q, body, w, root);
    this.act(own, q, body, w, root, s === 'spell');
    if (s !== was || this.loosed) { this.offset(this.out, q, this.off); this.melt = 0; this.loosed = false; this.meltRate = s === was ? 10 : s === 'jump' ? 20 : s === 'spell' ? 22 : s === 'ground' ? (was === 'swim' || was === 'spell' ? 9 : 17) : s === 'jet' ? 9 : 10; }
    this.melt += dt;
    const t = this.melt * this.meltRate, k = (1 + t) * Math.exp(-t);
    const o = this.out = k > 0.002 ? this.blend(q, this.off, k) : q;
    this.pose(o, root, body, s === 'ground' || s === 'rise' || s === 'spell');
  }

  private classify(b: Body): State {
    if (b.mode === 'tumble') return 'tumble';
    if (b.mode === 'swim') return 'swim';
    if (b.mode === 'ground') return b.rise < 1 ? 'rise' : (this.tale || this.deed || this.sun > 0.5) && b.speed < (this.state === 'spell' ? 0.7 : 0.35) && b.slide < 0.2 ? 'spell' : 'ground';
    if (this.fly.aloft) return 'jet';
    return b.climb > 0.4 || (this.state === 'jump' && b.climb > -4.5) ? 'jump' : 'fall';
  }
  private enter(s: State, was: State, b: Body, sim: Sim): void {
    if (s === 'jump') this.jumpLeg = this.feet[0].planted && !this.feet[1].planted ? 1 : this.feet[1].planted && !this.feet[0].planted ? 0 : this.jumpLeg ^ 1;
    if ((s === 'ground' || s === 'spell') && (was === 'jet' || was === 'fall' || was === 'jump') && !this.tale && b.landed > (was === 'jet' ? 2.2 : 8) && b.speed < 1.2) { this.deed = { kind: 'land', u: 0, k: sat((b.landed - 3) / 13) }; this.slams.push({ at: b.info.pos, power: 0.25 + 0.6 * this.deed.k }); }
    if (s === 'spell') return;
    if (s === 'ground' && was === 'spell') { // out of a stance: both feet go home on their own clocks
      const p = b.info, left = cross(p.up, this.fwd);
      this.feet.forEach((f, i) => { const d = sub(f.at, p.pos); f.planted = false; f.s = 0; f.time = 0.24 + 0.1 * i; f.rel = [dot(d, this.fwd), dot(d, left)]; f.pitch0 = f.pitch; f.dir0 = f.dir; f.from = len(f.ankle); f.lift = 0.03; });
      return;
    }
    if ((s === 'ground' && was !== 'rise') || s === 'rise') for (let i = 0; i < 2; i++) { this.stand(i, b, sim); if (b.speed > 0.6 && s === 'ground') this.phase = GAIT(b.speed, 2) * 0.25; }
    if (s === 'swim') this.stroke = 0;
  }

  // ------------------------------------------------------------------------------------------------ feet

  private home(i: number, b: Body): { f: number; l: number; turn: number } {
    const idle = sat(1 - b.speed / 0.6);
    return { f: idle * (i === 0 ? 0.035 : -0.045), l: side(i) * lerp(0.075, LEG_X + 0.012, idle), turn: side(i) * lerp(0.05, 0.2, idle) };
  }
  private ground(sim: Sim, at: Vec3): { p: Vec3; n: Vec3; water: number } {
    const d = norm(at), g = sim.ground(d);
    return { p: mul(d, R + g.h + this.footing), n: g.normal, water: g.water };
  }
  private stand(i: number, b: Body, sim: Sim): void {
    const p = b.info, left = cross(p.up, this.fwd), h = this.home(i, b), f = this.feet[i], g = this.ground(sim, mad(mad(p.pos, this.fwd, h.f), left, h.l));
    f.planted = true; f.at = g.p; f.n = g.n; f.dir = norm(tangent(add(mul(this.fwd, Math.cos(h.turn)), mul(left, Math.sin(h.turn))), p.up)); f.pitch = 0; f.s = 1; f.time = 0;
  }
  /** Sole on the ground, rolled over heel (pitch < 0) or ball (pitch > 0): where that puts the ankle. */
  private roll(at: Vec3, n: Vec3, dir: Vec3, pitch: number): { ankle: Vec3; rot: Quat } {
    const z = norm(tangent(dir, n)), x = cross(n, z), rot = qmul(qbasis(x, n, z), qx(pitch)), piv = pitch >= 0 ? BALL : HEEL;
    return { ankle: add(mad(at, z, piv - 0), qrot(rot, [0, ANKLE, ANKLE_Z - piv])), rot };
  }

  private step(dt: number, i: number, body: Body, w: Scene, v: number, vdir: Vec3, freq: number, duty: number): void {
    const p = body.info, f = this.feet[i], up = p.up, left = cross(up, this.fwd), moving = v > 0.22;
    const ph = (this.phase + (i === 0 ? 0 : 0.5)) % 1, contact = (Math.min(v, 9.5) * duty) / Math.max(freq, 0.1), h = this.home(i, body);
    if (moving && f.time === 0) {
      const inStance = ph < duty;
      if (f.planted && (i === 0 ? 1 : -1) * dot(sub(f.at, p.pos), left) < -0.055) this.liftOff(f, body, 0.12); // he has turned across this foot: no crossed legs
      else if (f.planted && !inStance) this.liftOff(f, body, 0);
      else if (!f.planted && inStance && f.s > 0.35) this.touchDown(f, body, w.sim, v);
    } else if (!moving && !f.planted && f.time === 0) { // stopped in mid-step: finish it on its own clock, from where the foot is now
      const d = sub(f.at, p.pos);
      f.time = 0.22; f.s = 0; f.rel = [dot(d, this.fwd), dot(d, left)]; f.pitch0 = f.pitch; f.dir0 = f.dir; f.from = len(f.ankle); f.lift = 0.012;
    }
    if (f.planted) {
      const g = this.ground(w.sim, f.at); // the ground may be rising under the boot
      f.at = g.p; f.n = g.n;
      const run = ramp(2.4, 4.5, v), q = moving ? clamp(ph / duty, 0, 1) : 0.3;
      const strike = lerp(-0.3, -0.06, run) * sat(v / 1.2), off = lerp(0.95, 1.05, run) * ramp(0, 1.4, v), rise = lerp(0.54, 0.4, run);
      const goal = !moving ? 0 : q < 0.16 ? strike * (1 - q / 0.16) ** 2 : q > rise ? off * ((q - rise) / (1 - rise)) ** 1.7 : 0;
      f.pitch = moving ? goal : damp(f.pitch, 0, 16, dt);
      const r = this.roll(f.at, f.n, f.dir, f.pitch);
      f.ankle = r.ankle; f.rot = r.rot; f.toe = Math.max(0, f.pitch) * 0.85;
      // Standing: shuffle a foot home when the body has turned or drifted away from it, one at a time.
      const o = this.feet[1 - i];
      if (!moving && o.planted) {
        const d = sub(f.at, p.pos), e = Math.hypot(dot(d, this.fwd) - h.f, dot(d, left) - h.l), t = add(mul(this.fwd, Math.cos(h.turn)), mul(left, Math.sin(h.turn))), a = Math.acos(clamp(dot(t, f.dir), -1, 1));
        const eo = (() => { const q2 = this.home(1 - i, body), d2 = sub(o.at, p.pos); return Math.hypot(dot(d2, this.fwd) - q2.f, dot(d2, left) - q2.l); })();
        if ((e > 0.085 || a > 0.5) && e + a * 0.2 >= eo - 0.02) { this.liftOff(f, body, 0.27); f.lift = 0.045 + 0.05 * sat(e); }
      }
      return;
    }
    // Swinging: a path in the body's frame, so it lands right whatever the body does meanwhile.
    f.s = f.time > 0 ? Math.min(1, f.s + dt / f.time) : Math.max(f.s, sat((ph - duty) / (1 - duty)));
    const s = f.s, vf = dot(vdir, this.fwd), vl = dot(vdir, left), ahead = f.time > 0 && !moving ? 0 : contact * 0.41;
    const f1 = moving ? ahead * vf : h.f, l1 = h.l * (moving ? 1 : 1) + (moving ? ahead * vl : 0), T = f.time > 0 ? 0 : -(v * (1 - duty)) / Math.max(freq, 0.1);
    const s2 = s * s, s3 = s2 * s, h0 = 2 * s3 - 3 * s2 + 1, h1 = s3 - 2 * s2 + s, h2 = -2 * s3 + 3 * s2, h3 = s3 - s2;
    const b0 = lerp(0.5, 0.2, ramp(2.4, 5.5, v)), rf = h0 * f.rel[0] + h1 * T * b0 * vf + h2 * f1 + h3 * T * 0.3 * vf, rl = h0 * f.rel[1] + h1 * T * b0 * vl + h2 * l1 + h3 * T * 0.3 * vl;
    const g = this.ground(w.sim, mad(mad(p.pos, this.fwd, rf), left, rl));
    f.at = g.p; f.n = g.n;
    const run = ramp(2.4, 4.5, v), pk = lerp(0.85, 0.72, run), bump = (s ** pk * (1 - s) ** 1.2) / (((pk / (pk + 1.2)) ** pk) * ((1.2 / (pk + 1.2)) ** 1.2)), strike = f.time > 0 ? 0 : lerp(-0.3, -0.06, run) * sat(v / 1.2);
    const toe = add(mul(this.fwd, Math.cos(h.turn)), mul(left, Math.sin(h.turn)));
    f.dir = norm(tangent(add(mul(f.dir0, 1 - h2), mul(toe, h2)), up));
    f.pitch = lerp(f.pitch0, strike, ramp(0, lerp(0.75, 0.9, run), s));
    const r = this.roll(f.at, norm(add(mul(up, 0.4), mul(f.n, 0.6))), f.dir, f.pitch);
    const high = len(r.ankle) + f.lift * bump + Math.max(0, f.from - len(r.ankle)) * (1 - s) ** 2.2;
    f.ankle = mul(norm(r.ankle), high); f.rot = r.rot; f.toe = Math.max(0, f.pitch0) * 0.85 * (1 - ramp(0, 0.3, s));
    if (f.s >= 1 && (f.time > 0 || (moving && ph < duty))) this.touchDown(f, body, w.sim, v);
  }
  private liftOff(f: Foot, b: Body, time: number): void {
    const p = b.info, d = sub(f.at, p.pos);
    f.planted = false; f.s = 0; f.time = time; f.pitch0 = f.pitch; f.dir0 = f.dir; f.lift = GAIT(b.speed, 3); f.from = len(f.ankle);
    f.rel = [dot(d, this.fwd), dot(d, cross(p.up, this.fwd))];
  }
  private touchDown(f: Foot, b: Body, sim: Sim, v: number): void {
    const g = this.ground(sim, f.at);
    f.planted = true; f.at = g.p; f.n = g.n; f.time = 0; f.s = 1;
    if (v < 0.35) return;
    const surface = g.water > 0.05 ? 'water' : surfaceOf(b.ground, b.info.up);
    this.bus.emit('step', { surface, speed: v });
    this.prints.push({ at: [...g.p], speed: v, surface });
  }

  // ------------------------------------------------------------------------------------------------ on the ground

  private walk(dt: number, q: Pose, body: Body, w: Scene, root: Quat): void {
    const p = body.info, up = p.up, fwd = this.fwd, left = cross(up, fwd), vel = tangent(p.vel, up), v = len(vel), slide = body.slide;
    const vdir = v > 0.05 ? mul(vel, 1 / v) : fwd, G = (k: number): number => GAIT(v, k), moving = v > 0.22;
    const freq = G(1) * (1 - 0.65 * slide), duty = G(2);
    if (moving) {
      if (this.stillFor > 0.12 || this.walked === 0) { // first step: the foot that is further back goes
        const d = [0, 1].map((i) => dot(sub(this.feet[i].at, p.pos), vdir)), i = d[0] <= d[1] ? 0 : 1;
        this.phase = (duty + (i === 0 ? 0 : 0.5)) % 1;
      }
      this.stillFor = 0; this.walked += v * dt;
      this.phase = (this.phase + freq * dt) % 1;
    } else { this.stillFor += dt; if (this.stillFor > 0.12) this.walked = 0; }
    for (let i = 0; i < 2; i++) this.step(dt, i, body, w, v, vdir, freq, duty);

    const ph = this.phase, run = ramp(2.6, 5, v), go = ramp(0.15, 1.1, v), idle = 1 - go, mid = duty / 2, c1 = Math.cos(TAU * (ph - 0.02)), c2 = Math.cos(2 * TAU * (ph - mid)), sway = Math.cos(TAU * (ph - mid));
    // Leaning into speed, slopes and bends.
    this.pace = Math.max(v, damp(this.pace, v, 3.5, dt));
    const most = lerp(0.17, 0.4, ramp(3, 6.5, this.pace)), al = len(body.accel), pushed = mul(tangent(body.accel, up), Math.min(0.0135, most / Math.max(al, 1e-3))), hv = this.heave;
    hv.v = mad(mad(hv.v, sub(pushed, hv.x), 260 * dt), hv.v, -Math.min(0.9, 26 * dt)); hv.x = tangent(mad(hv.x, hv.v, dt), up); const thrown = len(hv.x); if (!(thrown < 0.6)) { hv.x = thrown > 0 ? mul(hv.x, 0.6 / thrown) : [0, 0, 0]; hv.v = [0, 0, 0]; }
    const aF = dot(hv.x, fwd), aL = dot(hv.x, left), grade = -dot(body.ground.normal, fwd), dig = Math.max(0, len(hv.x) - 0.16);
    const lf = clamp(aF, -0.34, 0.34) + this.leanF.step(G(6) * go + clamp(grade * 0.32, -0.16, 0.24) * (0.4 + 0.6 * go) - 0.3 * body.skid - 0.22 * slide, 9, 0.75, dt);
    const ll = clamp(aL, -0.36, 0.36) + this.leanL.step(clamp(body.turn * v * 0.0022, -0.2, 0.2), 9, 0.8, dt);
    const sq = clamp(this.squash.x, -0.12, 1.15), t = w.time, br = Math.sin(this.breath), shift = 1.5 * idle * Math.sin(t * 0.43) * (0.55 + 0.45 * wobble(t * 0.11, 5));

    q.pelvis = qmul(bend(lf * 0.55 + sq * 0.16, -G(9) * c1 * go, ll * 0.7), bend(0.02 + 0.05 * run, 0, -0.045 * go * (1 - 0.4 * run) * Math.cos(TAU * (ph - 0.2)) + 0.035 * shift));
    q.spine = bend(lf * 0.2 + sq * 0.22 + 0.03 * idle, G(9) * 1.0 * c1 * go, ll * 0.2 + 0.03 * go * sway - 0.03 * shift);
    q.chest = bend(lf * 0.25 + sq * 0.3 - 0.015 * br * (1 - 0.5 * run) + 0.025 * run * c2, G(9) * 1.15 * Math.cos(TAU * (ph - 0.05)) * go, ll * 0.1 + 0.02 * go * sway);
    q.neck = bend(-lf * 0.35 - sq * 0.2, -G(9) * 0.5 * c1 * go, -ll * 0.35);
    q.head = bend(-lf * 0.4 - sq * 0.12 + 0.012 * br, -G(9) * 0.6 * c1 * go, -ll * 0.4);
    const bob = G(4) * c2 * go + 0.0035 * br * idle;
    const lx = ll * 0.55 * HIP_Y;
    q.hip = [G(10) * sway * go + 0.03 * shift + lx * 0.6, J[B.pelvis][1] - 0.014 - G(5) * go + bob - 0.38 * sq - 0.1 * slide - 0.02 * run - 0.42 * dig, 0.012 + lf * 0.2 - 0.05 * sq + 0.03 * run * go];

    for (let i = 0; i < 2; i++) {
      const sg = i === 0 ? 1 : -1, sw = -sg * Math.cos(TAU * (ph - 0.045)), amp = G(7) * go; // arm against leg
      const wind = slide + body.skid * 0.7, el = G(8) * go + 0.3 * idle;
      const fl = amp * sw - 0.1 * run * go + 0.05 * idle + 0.03 * br * idle, out = 0.2 - 0.03 * run + 0.35 * sq + 0.9 * wind + 0.12 * run * Math.abs(sw) - (i === 0 ? 1 : -1) * ll * 0.4;
      q.arm[i] = armQ(i, fl + 0.35 * sq, out, 0.1 + 0.35 * run * (0.5 + 0.5 * sw) + 0.15 * idle);
      q.elbow[i] = el + (0.18 + 0.16 * run) * amp * (0.5 + 0.5 * sw) * 1.4 + 0.35 * sq + 0.4 * wind;
      q.hand[i] = wristQ(i, 0.08 + 0.06 * sw * go, -0.05 + 0.1 * sw * go);
      q.grip[i] = lerp(0.42, 0.95, run) + 0.05 * Math.sin(t * 0.7 + i * 2);
      q.clav[i] = qz(sg * (0.018 * br * (0.6 + 0.4 * idle) + 0.02 * run - 0.05 * sq));
    }

    // Never stretch a leg further than it is: the hips come down until every standing foot is in reach.
    const target = this.frame(q, root);
    let need = 0;
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i], hip = add(p.pos, qrot(target.r, sub(this.hipJoint(i), J[B.pelvis]))), a = add(hip, target.t), d = sub(a, f.ankle), hy = dot(d, up), hx = len(tangent(d, up)), late = f.planted ? 1 : ramp(0.75, 1, f.s);
      const can = Math.sqrt(Math.max(0.09, REACH * REACH - hx * hx));
      need = Math.max(need, (hy - can) * late);
    }
    const dropped = this.drop.step(clamp(need, 0, 0.34), 26, 1, dt);
    q.hip[1] -= Math.max(dropped, clamp(need, 0, 0.34) * 0.75);
  }
  private hipJoint(i: number): Vec3 { return J[i === 0 ? B.thighL : B.thighR]; }

  /** Pelvis frame (relative to the feet, world axes) that a pose asks for. */
  private frame(q: Pose, root: Quat): { r: Quat; t: Vec3 } { return { r: qmul(root, q.pelvis), t: qrot(root, q.hip) }; }

  /** From lying flat to standing: push up, kneel, rise. Overlays the standing pose. */
  private getUp(q: Pose, r: number): void {
    const k = (a: number, b: number): number => ramp(a, b, r), lie = 1 - k(0.12, 0.5), push = Math.sin(Math.PI * sat((r - 0.02) / 0.5)), crouch = (1 - k(0.45, 1)) * k(0.1, 0.4);
    q.hip = [q.hip[0], lerp(q.hip[1] - 0.42 * crouch, 0.17 + 0.12 * push, lie), q.hip[2] - 0.62 * lie * 0.4 - 0.12 * crouch];
    q.pelvis = qmul(q.pelvis, qx(1.45 * lie + 0.45 * crouch)); q.chest = qmul(q.chest, qx(-0.4 * push + 0.3 * crouch)); q.head = qmul(q.head, qx(-0.7 * lie - 0.25 * crouch + 0.25 * lie * (1 - push)));
    for (let i = 0; i < 2; i++) { const a = lie + 0.4 * crouch; q.arm[i] = qslerp(q.arm[i], armQ(i, 1.1 + 0.5 * push, 0.5, 0.2), sat(a)); q.elbow[i] = lerp(q.elbow[i], 1.5 - 1.1 * push, sat(a)); }
  }

  // ------------------------------------------------------------------------------------------------ in the air

  private airborne(dt: number, q: Pose, body: Body, w: Scene, root: Quat): void {
    const vu = body.climb, t = body.airTime, up = body.info.up, near = body.clearance, v = len(body.info.vel), deep = ramp(9, 24, -vu) * ramp(3, 9, near);
    const rising = ramp(-1.5, 3.5, vu), falling = 1 - rising, reach = falling * ramp(0.28, 0.02, near / Math.max(1.2, -vu)); // getting the legs ready for the ground
    const k = this.jumpLeg, vf = sat(body.speed / 8), flap = (n: number): number => wobble(w.time * 5.5, n) * deep;
    // Long falls turn into a dive: belly first, arms and legs spread, or head first when steering down.
    const lookDown = ramp(-0.35, -0.95, dot(w.camFwd, up)), head = deep * lookDown * sat(body.speed / 6);
    this.dive = damp(this.dive, head, 4, dt);
    const flat = deep * (1 - this.dive), pitch = 1.28 * flat + 2.35 * this.dive + 0.12 * vf * (1 - deep) + 0.05 * rising;
    q.pelvis = qmul(qx(pitch), qz(0.12 * flap(1)));
    const piv = 1.0;
    q.hip = this.swing(q.pelvis, piv); q.hip[1] += 0.03 * rising;
    q.spine = bend(0.05 - 0.22 * flat + 0.06 * reach); q.chest = bend(0.04 - 0.24 * flat + 0.1 * reach - 0.1 * rising);
    q.neck = bend(-0.3 * flat - 0.35 * this.dive); q.head = bend(-0.1 * rising + 0.14 * falling * (1 - deep) + 0.3 * reach - 0.35 * flat - 0.4 * this.dive);
    for (let i = 0; i < 2; i++) {
      const lead = i === k ? 1 : 0, loose = 1 - deep, trail = Math.sin(w.time * 3.2 + i * 2.4) * 0.08;
      // legs: one knee drives up at take-off, both hang and then reach for the ground
      const hf = loose * (rising * (lead ? 1.0 : -0.32) + falling * (lead ? 0.42 : 0.12) + trail) * (1 - reach) + reach * (0.34 + 0.1 * vf + (lead ? 0.08 : -0.04));
      const kn = loose * (rising * (lead ? 1.25 : 0.42) + falling * (lead ? 0.75 : 0.55)) * (1 - reach) + reach * 0.42;
      q.thigh[i] = legQ(i, hf - 0.18 * flat - 0.08 * this.dive, 0.06 + 0.42 * flat + 0.03 * this.dive + 0.05 * flap(i + 3), 0.1);
      q.knee[i] = kn + 0.55 * flat + 0.15 * this.dive + 0.12 * flap(i + 6);
      q.foot[i] = qx(-(-0.42 * (1 - reach) + 0.02 * reach - 0.35 * deep)); q.toe[i] = 0;
      // arms: thrown up with the jump, floating down, spread in a long fall
      const af = rising * (lead ? -0.35 : 1.0) * sat(1.2 - t) + falling * loose * (0.45 + 0.2 * vf), ab = 0.32 + 0.28 * rising + falling * loose * (0.62 + 0.25 * Math.sin(w.time * 6 + i) * ramp(3, 8, -vu));
      q.arm[i] = qslerp(armQ(i, af + 0.12 * flap(i + 9), ab, 0.25), qslerp(armQ(i, 0.25 + 0.1 * flap(i + 11), 1.42 + 0.12 * flap(i + 13)), armQ(i, -0.35, 0.22), this.dive), deep);
      q.elbow[i] = lerp(0.65 + 0.25 * rising, 0.55 - 0.35 * this.dive, deep) - 0.15 * reach; q.hand[i] = wristQ(i, -0.2 * falling, -0.1); q.grip[i] = 0.25;
      q.clav[i] = qz(side(i) * (0.1 * rising + 0.12 * flat));
    }
    void v; void root;
  }
  /** Rotating the pelvis about a point `h` above the feet: where the pelvis ends up. */
  private swing(r: Quat, h: number): Vec3 { return add([0, h, 0], qrot(r, sub(J[B.pelvis], [0, h, 0]))); }

  /** Carried by the boots: lounging in the air when nothing is asked, leaning into a glide, lying flat when fast, sitting back to brake. */
  private jet(dt: number, q: Pose, body: Body, w: Scene, root: Quat): void {
    const p = body.info, up = p.up, v = p.vel, speed = len(v), inv = qconj(root), th = body.thrust, fly = this.fly, t = w.time, space = ramp(90, 230, body.altitude);
    const br = fly.brake, hv = fly.hover * (1 - br), fast = fly.fast * (1 - br) * (1 - hv), slow = Math.max(0, 1 - br - hv - fast), along = speed > 0.5 ? mul(v, 1 / speed) : up, vu = dot(along, up);
    // the axis of the body: upright, tipped towards where he is going, or thrown back against it
    const fl = tangent(along, up), axis = norm(add(add(mul(up, 1 - 0.86 * fly.fast * (1 - br)), mul(fl, 0.44 * ramp(0.8, 8, speed) * (1 - br) + 1.35 * fly.fast * (1 - br) - 0.62 * br)), mul(up, vu * 1.2 * fly.fast * (1 - br))));
    const a = qrot(inv, axis), target = qarc([0, 1, 0], norm([clamp(a[0], -0.75, 0.75), Math.max(a[1], -0.75), a[2]]));
    this.tilt = qslerp(this.tilt, qmul(target, qy(0)), 1 - Math.exp(-(br > 0.3 ? 12 : 7.5) * dt));
    const lie = Math.acos(clamp(qrot(this.tilt, [0, 1, 0])[1], -1, 1)), bank = clamp(fly.bank, -0.95, 0.95), sit = hv * ramp(7, 9, fly.hang);
    const s = (n: number, f: number): number => Math.sin(t * f + n * 1.9), buzz = (n: number): number => wobble(t * 17, n) * 0.014 * Math.max(th, 0.35 * fast);
    // Banking: round the way he is going, so a lying body rolls and a standing one leans.
    const roll = qrot(inv, fl), rl = len(roll) > 0.05 ? norm(roll) : ([0, 0, 1] as Vec3), rollQ = qmul(qmul(qarc([0, 0, 1], rl), qz(-bank)), qconj(qarc([0, 0, 1], rl)));
    q.pelvis = qmul(rollQ, qmul(this.tilt, bend(-0.2 * hv - 0.1 * sit - 0.12 * br, 0.05 * hv * s(1, 0.5), 0.05 * hv * s(2, 0.7)))); q.hip = this.swing(q.pelvis, 1.0); q.hip[1] += hv * (0.03 * s(0, 1.7) + 0.015 * s(3, 2.9));
    q.spine = bend(-0.05 * fast + 0.16 * hv + 0.2 * br + 0.06 * sit + buzz(1), 0, buzz(2) + 0.03 * hv * s(4, 0.6)); q.chest = bend(-0.12 * fast + 0.12 * hv + 0.16 * br + 0.02 * Math.sin(this.breath), 0, 0.12 * bank * fast);
    q.neck = bend(-0.36 * Math.min(1.3, lie) * (1 - br) + 0.1 * br); q.head = bend(-0.42 * Math.min(1.3, lie) * (1 - br) + 0.1 * br + 0.04 * hv);
    // coming down he reaches for the ground in the last half second: one boot ahead, arms out, eyes on the spot
    const ln = this.reachDown = damp(this.reachDown, ramp(0.5, 0.16, body.clearance / Math.max(0.6, -body.climb)) * ramp(-0.5, -1.6, body.climb) * (1 - fast), 16, dt);
    q.spine = qmul(q.spine, qx(0.1 * ln)); q.neck = qmul(q.neck, qx(0.16 * ln)); q.head = qmul(q.head, qx(0.16 * ln));
    const mixW = (S: number, F: number, H: number, K: number, L: number): number => lerp(S * slow + F * fast + H * hv + K * br, L, ln);
    for (let i = 0; i < 2; i++) {
      const g = side(i), over = i === 1, sway = 0.05 * hv * s(i + 5, 1.1) + 0.05 * slow * s(i + 6, 1.7), kick = 0.05 * fast * s(i * 1.7, 5.1);
      // hovering: one leg slung over the other, as if on a wall in the sun; after a while he draws both up and sits on nothing
      const hf = lerp(over ? 0.98 : 0.6, 1.42, sit), ho = lerp(over ? -0.3 : -0.04, 0.62, sit), hk = lerp(over ? 1.3 : 0.95, 2.15, sit);
      q.thigh[i] = legQ(i, mixW(over ? -0.22 : 0.12, -0.05, hf, over ? 1.0 : 0.72, over ? 0.62 : 0.14) + sway + kick, mixW(0.07, 0.035, ho, 0.26, 0.1) + buzz(i + 4) - 0.1 * g * bank * fast, mixW(0.06, 0.02, lerp(0.1, 0.5, sit), 0.12, 0.08));
      q.knee[i] = mixW(over ? 0.5 : 0.62, over ? 0.16 : 0.08, hk, over ? 0.85 : 1.05, over ? 0.52 : 0.4) + Math.abs(sway) * 1.5 - kick; q.foot[i] = qx(mixW(0.14, 0.82, lerp(0.5, 0.75, sit), -0.25, over ? -0.18 : 0.3) + 0.1 * space); q.toe[i] = 0;
      const scull = s(i * 2.2, 1.3) * 0.08;
      // the left hand rests on the air, the right thumb hooks into the strap
      q.arm[i] = armQ(i, mixW(-0.12, -0.4, lerp(over ? 0.34 : -0.06, 0.62, sit), 0.75, 0.05) + scull * hv + 0.4 * space * slow, mixW(0.52, 0.2, lerp(over ? 0.3 : 0.62, 0.5, sit), 1.15, 0.95) + 0.6 * scull - g * bank * 0.35 * (slow + fast), mixW(0.1, 0.1, lerp(over ? 0.95 : 0.2, 0.35, sit), 0.1, 0.1));
      q.elbow[i] = mixW(0.42, 0.14, lerp(over ? 2.0 : 0.62, 0.95, sit), 0.42, 0.55); q.hand[i] = wristQ(i, mixW(-0.3, 0, lerp(over ? 0.1 : -0.55, 0.2, sit), -0.9, -0.35), mixW(-0.2, 0, lerp(over ? 0 : 0.35, 0.1, sit), 0.7, 0.1)); q.grip[i] = mixW(0.15, 0.4, over ? 0.9 : 0.2, 0.02, 0.1);
      q.clav[i] = qz(g * (0.05 * slow + 0.12 * br - 0.03 * hv));
    }
  }

  /** What the body tells about flying and wind; where it says nothing it is worked out. */
  private sense(dt: number, body: Body, w: Scene): void {
    const b = body, f = this.fly, v = len(body.info.vel), air = body.mode === 'air';
    f.aloft = b.aloft;
    const was = this.state === 'jet';
    f.fast = air ? damp(f.fast, ramp(10, 27, v), 6, dt) : damp(f.fast, 0, 10, dt);
    f.hover = b.hover; f.brake = b.brake; f.bank = damp(f.bank, b.bank, 12, dt);
    f.hang = was && f.hover > 0.6 && !this.tale ? f.hang + dt : 0;
    this.sun = damp(this.sun, w.grasp && !this.tale ? 1 : 0, w.grasp ? 40 : 7, dt); if (this.sun > 0.5) this.deed = null;
    if (body.speed > 1.2 || body.mode !== 'ground') { if (this.deed) this.deed = null; }
    const k = b.brace, from = b.braceFrom;
    this.wind.k = damp(this.wind.k, k, k > this.wind.k ? 24 : 1.8, dt); if (k > 0.05) this.wind.from = from;
    if (this.wind.k > 0.14 && !this.tale && this.state !== 'tumble' && body.mode === 'ground' && body.speed < 1.2 && !this.deed) this.deed = { kind: 'brace', u: 0, k: 0 };
    if (this.deed?.kind === 'brace') this.deed.k = this.wind.k;
    // idle life: a greeting for people who come and kneel, otherwise small scenes, and at last he sits down and looks at his world
    const calm = body.mode === 'ground' && body.speed < 0.2 && !this.tale && this.wind.k < 0.05 && !w.sim.meteor && !w.sim.blast && w.zoom < 0.5 && this.sun < 0.1 && !w.omens.some((o) => !isGift(o.kind) && o.power > 0.15 && o.phase !== 'after' && len(sub(o.pos, body.info.pos)) < 200);
    this.bored = calm ? this.bored + dt : 0;
    if (!calm) { this.next = 5.5; this.pastime = 0; }
    if (this.guest) { this.guest.t += dt; if (calm && !this.deed && this.guest.t < 1 && len(sub(this.guest.at, body.info.pos)) < 16 && this.bored > 0.8) this.deed = { kind: 'bow', u: 0, k: 1 }; if (this.guest.t > 24) this.guest = null; }
    if (calm && !this.deed && this.bored > this.next) {
      const sit = this.pastime >= 3 || this.bored > 30;
      this.deed = { kind: sit ? 'sit' : PASTIME[(this.pastime + Math.floor(3 * (1 + wobble(w.time * 0.37, 77)))) % PASTIME.length], u: 0, k: 1 };
      this.pastime++; this.next = this.bored + 7 + 3 * wobble(w.time, 78);
    }
  }

  private swim(dt: number, q: Pose, body: Body, w: Scene, root: Quat): void {
    const p = body.info, up = p.up, v = len(p.vel), go = ramp(0.35, 1.8, v), under = body.diving ? 1 : 0, inv = qconj(root);
    this.stroke = (this.stroke + dt * lerp(0.42, 0.62 + 0.09 * v, go)) % 1;
    const s = this.stroke, pull = ramp(0, 0.32, s) * (1 - ramp(0.4, 0.66, s)), glide = ramp(0.66, 0.92, s) + (1 - ramp(0, 0.1, s)), kick = ramp(0.36, 0.52, s) * (1 - ramp(0.55, 0.7, s)), draw = ramp(0.12, 0.4, s) * (1 - ramp(0.44, 0.58, s));
    let pitch = lerp(0.16, 0.92 - 0.16 * pull, go);
    if (under && v > 0.5) { const a = qrot(inv, mul(p.vel, 1 / v)); pitch = lerp(0.3, Math.acos(clamp(a[1], -1, 1)), go); }
    this.tilt = qslerp(this.tilt, qx(pitch), 1 - Math.exp(-5 * dt));
    q.pelvis = this.tilt; q.hip = this.swing(this.tilt, 1.12); q.hip[1] += (1 - under) * (0.05 * go + 0.045 * (pull - 0.4) * go + 0.022 * Math.sin(TAU * s) * (1 - go));
    const lie = Math.min(1.5, pitch);
    q.spine = bend(-0.12 * go); q.chest = bend(-0.2 * go * (0.5 + pull)); q.neck = bend(-0.32 * lie); q.head = bend(-0.42 * lie * (1 - 0.5 * under) + 0.1 * glide * go);
    for (let i = 0; i < 2; i++) {
      // breast stroke: reach, sweep out and round, hands in, shoot forward; treading water: slow figures of eight
      const reach = lerp(2.5, 1.25, pull), sweep = 0.12 + 1.05 * pull;
      const c = Math.cos(TAU * s + i * 0.6), sn = Math.sin(TAU * s + i * 0.6);
      q.arm[i] = qslerp(armQ(i, 0.62 + 0.16 * sn, 0.62 + 0.2 * c, 0.5), armQ(i, reach, sweep, 0.15), go);
      q.elbow[i] = lerp(0.95 + 0.25 * c, 0.15 + 1.35 * Math.max(0, pull - 0.25) + 0.5 * draw * (1 - pull), go);
      q.hand[i] = wristQ(i, lerp(0.15 + 0.3 * sn, 0.1 + 0.4 * pull, go)); q.grip[i] = 0.1;
      const e = Math.sin(TAU * s * 1 + i * Math.PI);
      q.thigh[i] = qslerp(legQ(i, 0.55 + 0.3 * e, 0.24, 0.3), legQ(i, 1.05 * draw - 0.12, 0.1 + 0.55 * draw + 0.28 * kick, 0.5 * draw), go);
      q.knee[i] = lerp(0.85 - 0.4 * e, 1.85 * draw + 0.12, go); q.foot[i] = qx(lerp(0.25, 0.75 - 1.0 * draw, go));
    }
    void up; void w;
  }

  private tumble(q: Pose, body: Body, w: Scene): void {
    const t = w.time, n = (k: number): number => wobble(t * 4.2, k), low = ramp(1.2, 0.2, body.clearance) * ramp(6, 2, body.speed);
    // body.spin turns in world axes; bring it into the body frame
    const p = body.info, root = qbasis(cross(p.up, this.fwd), p.up, this.fwd), spin = qmul(qmul(qconj(root), body.spin), root);
    q.pelvis = spin; q.hip = this.swing(spin, 0.95); q.hip[1] = lerp(q.hip[1], 0.34, ramp(1.1, 0.1, body.clearance)) + 0.12 * (1 - low);
    q.spine = bend(0.3 + 0.2 * n(1), 0.2 * n(2)); q.chest = bend(0.25 + 0.2 * n(3), 0.2 * n(4)); q.head = bend(0.25 + 0.3 * n(5), 0.4 * n(6));
    for (let i = 0; i < 2; i++) {
      q.arm[i] = armQ(i, 0.7 + 0.9 * n(7 + i), 0.9 + 0.5 * n(9 + i)); q.elbow[i] = 0.9 + 0.5 * n(11 + i);
      q.thigh[i] = legQ(i, 0.7 + 0.6 * n(13 + i), 0.25 + 0.2 * n(15 + i)); q.knee[i] = 1.0 + 0.6 * n(17 + i); q.foot[i] = qx(0.4);
    }
  }

  // ------------------------------------------------------------------------------------------------ head and hands

  /** Eyes lead: towards the crosshair while acting, towards the camera's view while moving, wandering when idle, up at a meteor. */
  private look(dt: number, q: Pose, body: Body, w: Scene, root: Quat): void {
    const p = body.info, m = w.sim.meteor, inv = qconj(root), eyes = mad(p.pos, p.up, 1.5);
    if (this.eyes > 0.5) return; // a spell has them
    let to: Vec3 | null = null, k = 1;
    const omen = w.omens.find((o) => o.power > 0.15 && o.phase !== 'after' && len(sub(o.pos, eyes)) < 260);
    if (m && body.mode !== 'tumble') to = sub(m.pos, eyes);
    else if (omen) { to = sub(omen.pos, eyes); k = 0.9; }
    else if (body.speed > 0.4 || body.mode !== 'ground') { to = w.camFwd; k = 0.65; }
    let yaw = 0, pitch = 0;
    if (to && len(to) > 0.01) {
      const d = qrot(inv, norm(to)); yaw = Math.atan2(d[0], d[2]); pitch = -Math.asin(clamp(d[1], -1, 1));
      if (Math.abs(yaw) > 2.3) { yaw = 0; pitch = 0; }
      yaw = clamp(yaw, -1.25, 1.25) * k; pitch = clamp(pitch, -0.8, 0.55) * k * (m ? 1 : 0.6);
    } else {
      this.glanceIn -= dt;
      if (this.glanceIn < 0) { const r = (n: number): number => wobble(w.time * 3.7 + 0.5, n); this.glanceIn = 1.4 + 2.2 * (1 + r(1)); this.glance = Math.abs(r(4)) < 0.18 ? [0, 0] : [r(2) * 0.95, r(3) * 0.3 - 0.05]; }
      [yaw, pitch] = this.deed && /land|brace|bow|hitch|stretch/.test(this.deed.kind) ? [0, 0] : this.glance;
    }
    const f = m ? 11 : 6.5, y = this.gaze[0].step(yaw, f, 0.85, dt), x = this.gaze[1].step(pitch, f, 0.85, dt);
    if (this.state === 'tumble' || this.state === 'rise') return;
    q.chest = qmul(q.chest, qy(y * 0.16)); q.neck = qmul(q.neck, bend(x * 0.35, y * 0.3)); q.head = qmul(q.head, bend(x * 0.55, y * 0.48, -y * 0.06));
  }

  // ------------------------------------------------------------------------------------------------ spells

  /** The clocks of the spell in his hands, and which way he turns for it. */
  private clock(dt: number, body: Body, w: Scene): void {
    const p = body.info, up = p.up, c = w.cast, down = c !== null && c.free === 0;
    this.slams.length = 0;
    if (c && down) {
      const t = this.tale, swap = t && t.held && t.tool !== c.tool; // Shift turns raising into sinking without a new press
      if (!this.wasDown || !t || (c.held === 0 && t.u > 0.05)) this.tale = { tool: c.tool, at: c.at, u: 0, held: true, free: 0, strike: 99, impact: 99, kick: 99, coming: 0, to: [0, 0.5, 0.86], time: w.time, might: MIGHT.now, work: null, after: 0 };
      else if (swap) { t.tool = c.tool; t.u = Math.min(t.u, 0.2); }
      this.tale!.at = c.at;
    }
    this.wasDown = down;
    if (this.tale) { const c = TOOL_LIGHT[this.tale.tool], k = 1 - Math.exp(-28 * dt); this.hue = [lerp(this.hue[0], c[0], k), lerp(this.hue[1], c[1], k), lerp(this.hue[2], c[2], k)]; }
    const t = this.tale;
    let yaw = 0;
    if (t) {
      const was = t.u;
      if (was > 0 || !down) { t.u += dt; t.strike += dt; t.impact += dt; t.kick += dt; } else t.u = 1e-4;
      t.held = down; t.free = down ? 0 : t.free + dt; t.time = w.time;
      if (this.eta > 0) { this.eta -= dt; t.coming = Math.max(0.01, 1 - this.eta / 1.5); } else t.coming = w.sim.meteor ? 0.01 : 0;
      for (const [at, power] of (t.might < 0.7 ? null : SLAMS[t.tool]) ?? []) if (was < at && t.u >= at && this.state === 'spell') this.slams.push({ at: mad(p.pos, this.fwd, 0.3), power: power * (1 + 0.5 * giant(t)) });
      const m = w.sim.meteor, own = HEEDS[t.tool] && t.might >= 0.7 && !down ? w.omens.find((o) => o.kind === t.tool && o.power > 0.15 && o.phase !== 'after' && o.age < t.u + 1 && len(sub(o.pos, p.pos)) < 260) : undefined;
      t.work = own ? own.pos : null;
      const to = tangent(sub(t.tool === 'meteor' && m && t.u > 1.3 ? m.pos : t.after > 0 && t.work ? t.work : t.at, p.pos), up);
      if (len(to) > 1.2) { const d = norm(to), l = cross(up, p.heading); yaw = Math.atan2(dot(d, l), dot(d, p.heading)) - CANT[t.tool] * (this.shot?.cant ?? 1); if (body.speed > 3.6 || body.mode !== 'ground') yaw = clamp(yaw, -1.0, 1.0); }
      // the world has moved under him since the last frame: keep looking the same way, then turn on
      const f0 = norm(tangent(this.fwd, up)), now = Math.atan2(dot(f0, cross(up, p.heading)), dot(f0, p.heading));
      let d = yaw - now; d -= TAU * Math.round(d / TAU);
      this.yaw = now + d * (1 - Math.exp(-15 * dt));
    } else if (this.sun > 0.5 || this.deed?.kind === 'brace' || (this.deed?.kind === 'bow' && this.guest)) {
      const to = this.sun > 0.5 ? norm(add(tangent(w.sun, up), mul(this.fwd, 0.02))) : this.deed!.kind === 'brace' ? this.wind.from : norm(tangent(sub(this.guest!.at, p.pos), up)), l = cross(up, p.heading), a = Math.atan2(dot(to, l), dot(to, p.heading)) - (this.sun > 0.5 ? 0.42 : 0), f0 = norm(tangent(this.fwd, up)), now = Math.atan2(dot(f0, l), dot(f0, p.heading));
      let d = a - now; d -= TAU * Math.round(d / TAU); this.yaw = now + d * (1 - Math.exp(-(this.deed?.kind === 'brace' ? 14 : this.sun > 0.5 ? 9 : 6) * dt));
    } else { this.yaw -= TAU * Math.round(this.yaw / TAU); this.yaw = damp(this.yaw, 0, 7, dt); }
    this.fwd = Math.abs(this.yaw) < 1e-3 ? p.heading : norm(add(mul(p.heading, Math.cos(this.yaw)), mul(cross(up, p.heading), Math.sin(this.yaw))));
  }

  /** The spell's key pose, followed by springs. `whole`: standing still, so hips and feet belong to it too; otherwise it plays from the chest up. */
  private act(dt: number, q: Pose, body: Body, w: Scene, root: Quat, whole: boolean): void {
    const t = this.tale, x = this.x, v = this.v, p = body.info, inv = qconj(root);
    this.winds(dt, w, p.pos);
    const quit = !t || this.state === 'tumble' || this.state === 'rise', deed = this.deed;
    let shot: Shot | null = quit ? null : play(t);
    if (shot && t && !t.held && (shot.over || t.after > 0)) { // his part is done; but while it rages he stays with it, unless he is on his way
      if (t.work && (whole || (this.state === 'jet' && len(p.vel) < 3.2))) { t.after += dt; shot = heed(t); } else shot = { ...shot, over: true };
    }
    if (shot && deed) this.deed = null;
    if (!shot && deed && whole) { deed.u += dt; shot = DEEDS[deed.kind](deed.u, deed.k, w.time); if (shot.over) this.deed = null; }
    else if (!shot && this.sun > 0.5 && this.state !== 'tumble') shot = sunHeld(qrot(inv, w.sun), w.time);
    else if (!shot && this.state === 'jet') { shot = glide(this.fly.fast, this.fly.brake); if (shot.over) shot = null; }
    this.shot = shot;
    // on the move a spell ends with its stroke; but hovering or strolling he brings his stone all the way down
    const stays = t && (t.after > 0 || t.work !== null || (t.tool === 'meteor' && (t.coming > 0 || t.impact < 2.4))) && len(p.vel) < 3.2;
    if (shot && t && (shot.over || (!whole && !stays && !t.held && t.u > 0.95 && t.free > 0.3))) this.tale = null;
    if (quit && this.tale) this.tale = null;
    const on = shot !== null && (t ? this.tale !== null : !shot.over), held = on && !shot!.pack;
    this.power = damp(this.power, on ? shot!.power : 0, on && t ? 30 : 5, dt);
    if (on) this.begin(inv, p.pos, this.reach < 0.02, held && this.staff.w < 0.02);
    if (!on && this.reach > 0) this.loosed = true; // from here the difference melts, see update(): an arm held high has no shortest way down to follow
    this.reach = on ? Math.min(1, damp(this.reach, 1.02, 26, dt)) : 0;
    this.staff.w = held ? Math.min(1, damp(this.staff.w, 1.02, 34, dt)) : Math.max(0, damp(this.staff.w, -0.02, 8, dt));
    if (!on) this.shot = null;
    if (!on && this.staff.w <= 0) return;

    this.basis = qslerp(this.basis, on && shot!.prone ? q.pelvis : qid(), 1 - Math.exp(-13 * dt));
    if (on && shot) {
      const goal = flat(shot.key, whole ? shot.slip ?? 0 : 0, this.goal), n = Math.max(1, Math.ceil((dt * shot.w) / 0.22)), h = dt / n, z = shot.z ?? 0.82;
      for (let s = 0; s < n; s++) {
        for (let k = 0; k < N; k++) {
          const hop = (k === 22 || k === 26) && Math.abs(goal[k] - x[k]) < 0.14, o = shot.w * (hop ? 0.55 : PACE[k]), f = 1 + 2 * h * z * o + h * h * o * o; // a stance is changed with a little hop, not by sliding
          v[k] = (v[k] + h * o * o * (goal[k] - x[k])) / f;
        }
        for (const k of [7, 10, 29]) { const q = 15 / Math.max(15, Math.hypot(v[k], v[k + 1], v[k + 2])); v[k] *= q; v[k + 1] *= q; v[k + 2] *= q; } // hands and staff: fast, but the eye can follow
        for (let k = 0; k < N; k++) x[k] += v[k] * h;
      }
      for (let k = 0; k < N; k++) if (!(Math.abs(x[k] - goal[k]) < 12)) { x[k] = goal[k]; v[k] = 0; }
      for (const k of [22, 26]) if (goal[k] >= 0 && x[k] < 0) { x[k] = 0; v[k] = Math.max(0, v[k]); } // no sole under the ground
    }
    if (t) { const m = w.sim.meteor, d = sub(m && t.tool === 'meteor' ? m.pos : t.after > 0 && t.work ? t.work : mad(t.at, norm(t.at), t.tool === 'meteor' ? 60 : 1), mad(p.pos, p.up, 1.4)); if (len(d) > 0.5) t.to = qrot(inv, norm(d)); }
    const strain = on ? shot!.shake ?? 0 : 0, jit = (n: number): number => (wobble(w.time * 23, n) + 0.6 * wobble(w.time * 41, n + 7)) * strain, br = Math.sin(this.breath), k = this.reach;
    const bow = x[3] + jit(1) * 0.8, twist = x[4], tip = x[5];
    const trunk = [bend(bow * 0.34, twist * 0.25, tip * 0.4), bend(bow * 0.3, twist * 0.3, tip * 0.3), bend(bow * 0.36 - 0.02 * br, twist * 0.45, tip * 0.3)] as const, hip: Vec3 = [x[0], x[1], x[2]];
    let land = 0;
    if (whole) {
      const float = ramp(0.1, 0.3, x[22]) * ramp(0.1, 0.3, x[26]); // hanging in the air he sways a little
      q.hip = [hip[0] + 0.02 * float * Math.sin(w.time * 1.9), hip[1] + 0.022 * float * Math.sin(w.time * 2.7), hip[2]]; q.pelvis = trunk[0]; q.spine = trunk[1]; q.chest = trunk[2];
      for (let i = 0; i < 2; i++) land += 0.5 * this.sole(i, body, w, x[21 + i * 4], x[22 + i * 4], x[23 + i * 4], x[24 + i * 4], dt);
      land = clamp(land, -0.12, 0.12); q.hip[1] += land; // on a slope he stands between his feet
      this.phase = 0; this.stillFor = 1;
    } else { q.spine = qmul(q.spine, bend(bow * 0.3 * k, twist * 0.35 * k, tip * 0.4 * k)); q.chest = qmul(q.chest, bend(bow * 0.35 * k, twist * 0.5 * k, tip * 0.4 * k)); }
    // where the neck would be if the trunk were the spell's own
    let r = trunk[0], at = hip;
    at = add(at, qrot(r, sub(J[B.spine], J[B.pelvis]))); r = qmul(r, trunk[1]); at = add(at, qrot(r, sub(J[B.chest], J[B.spine]))); r = qmul(r, trunk[2]); this.neck0 = add(at, qrot(r, sub(J[B.neck], J[B.chest])));

    // staff
    const up: Vec3 = norm([x[32], x[33], x[34]]), hook = norm(tangent([x[35], x[36], x[37]], up));
    this.whirl += (on ? shot!.spin ?? 0 : 0) * dt;
    if (!on || !shot!.spin) { this.whirl -= TAU * Math.round(this.whirl / TAU); this.whirl *= Math.exp(-9 * dt); } // the last part of a turn, not all of them back
    this.staff.rot = qmul(qmul(root, this.basis), qmul(qmul(qy(-this.whirl), qbasis(cross(up, hook), up, hook)), CROOK)); this.grip = [x[29] + jit(2), x[30] + jit(3), x[31] + jit(4)];
    if (whole && on) { const foot = mad(this.grip, up, -0.68); if (foot[1] < 0.2) this.grip[1] += (this.rise(body, w, foot[0], foot[2]) - land) * ramp(0.2, 0.04, foot[1]); } // the staff stands on the land as it is

    const goalOn = [this.goal[38] > 0.5, this.goal[39] > 0.5];
    for (let i = 0; i < 2; i++) {
      const o = 7 + i * 3, hd = this.holds[i];
      hd.at = [x[o] + jit(5 + i), x[o + 1] + jit(7 + i), x[o + 2] + jit(9 + i)]; hd.n = norm([x[13 + i * 3], x[14 + i * 3], x[15 + i * 3]]); hd.fist = x[19 + i];
      const s = add(this.grip, mul(up, x[40 + i])), gap = len(sub(s, hd.at)); // the hand closes when it has reached the staff, and then stays on it
      hd.on = on && goalOn[i] ? (hd.on > 0.98 ? 1 : Math.min(1, damp(hd.on, 1.04, 4 + 50 * ramp(0.3, 0.04, gap), dt))) : hd.on < 0.02 ? 0 : damp(hd.on, 0, on ? 26 : 12, dt);
      if (whole && on && hd.on < 1 && hd.at[1] < 0.2) hd.at[1] += (this.rise(body, w, hd.at[0], hd.at[2]) - land) * ramp(0.2, 0.08, hd.at[1]); // a palm on the soil too
      if (hd.on > 0) { hd.at = [lerp(hd.at[0], s[0], hd.on), lerp(hd.at[1], s[1], hd.on), lerp(hd.at[2], s[2], hd.on)]; }
      const high = hd.at[1] - this.neck0[1], ahead = hd.at[2] - this.neck0[2];
      q.clav[i] = qslerp(q.clav[i], qmul(qz(side(i) * (0.34 * ramp(-0.05, 0.5, high) - 0.08 * ramp(-0.4, -0.8, high))), qy(-side(i) * 0.24 * clamp(ahead * 2, -1, 1))), k);
    }
    if (on && shot!.eyes === 'free') q.head = qmul(q.head, qx(x[6] * k * (1 - this.eyes)));
    this.gazeAt(dt, q, w, root, p.pos, on);
  }

  /** Loose things: the updraught of his own power, the whirl of the twister, and whatever the omens pull with. */
  private winds(dt: number, w: Scene, at: Vec3): void {
    const t = this.tale, g = this.gale, up = norm(at), hung = this.aloft, aloft = this.aloft = damp(this.aloft, this.state === 'spell' ? ramp(0.05, 0.3, Math.min(this.x[22], this.x[26])) : 0, 14, dt), gust = 0.75 + 0.35 * wobble(w.time * 3.1, 61) + 0.2 * wobble(w.time * 9, 62);
    if (hung > 0.07 && aloft <= 0.07 && this.state === 'ground') { this.squash.v += 6.5; this.slams.push({ at, power: 0.16 }); } // let down again: the knees take it
    g.lift = damp(g.lift, t ? Math.min(1.5, this.power) * (4 + 15 * aloft) * gust : 0, 9, dt);
    g.swirl = damp(g.swirl, t?.tool === 'twister' ? 70 * ramp(0.1, 1.2, t.u) : 0, 5, dt);
    let push: Vec3 = [0, 0, 0];
    for (const o of w.omens) if (o.pull && o.power > 0) push = add(push, o.pull(mad(at, up, 1)));
    const l = len(push); if (!(l < 1e6)) push = [0, 0, 0]; else if (l > 70) push = mul(push, 70 / l);
    g.push = [damp(g.push[0], push[0], 8, dt), damp(g.push[1], push[1], 8, dt), damp(g.push[2], push[2], 8, dt)];
  }

  /** Start from where everything is now: no part jumps, the first frame already moves. */
  private begin(inv: Quat, feet: Vec3, body: boolean, pole: boolean): void {
    const x = this.x, v = this.v, put = (i: number, a: readonly number[]): void => a.forEach((n, q) => { x[i + q] = n; }), B0 = (b: number): Vec3 => qrot(inv, this.pos[b]);
    if (body) { v.fill(0, 0, 29); v.fill(0, 38); put(0, B0(B.pelvis)); put(3, [0, 0, 0, 0]); this.neck0 = B0(B.neck); }
    if (body) for (let i = 0; i < 2; i++) {
      put(7 + i * 3, qrot(inv, sub(this.palms[i], feet))); put(13 + i * 3, [-side(i), 0, 0]); x[19 + i] = 0.4; x[38 + i] = 0; x[40 + i] = 0; this.holds[i].on = 0;
      const f = this.feet[i], a = qrot(inv, sub(f.at, feet)); put(21 + i * 4, [a[0], 0, a[2], f.pitch]); v[22 + i * 4] = 3.4; // both boots leave the ground together
    }
    if (!pole) return;
    v.fill(0, 29, 38);
    const r = qmul(inv, this.rot[B.pack]), g = add(this.pos[B.pack], qrot(this.rot[B.pack], sub(GRIP, J[B.pack])));
    put(29, qrot(inv, g)); put(32, qrot(r, [0, 1, 0])); put(35, qrot(r, [0, 0, 1])); v[29] = 13; v[30] = 11; // out of the pack over the left shoulder
    this.whirl = 0;
  }

  /** A foot of the spell: on the ground or hanging above it. */
  private sole(i: number, body: Body, w: Scene, l: number, u: number, f: number, pitch: number, dt: number): number {
    const p = body.info, up = p.up, left = cross(up, this.fwd), foot = this.feet[i], flat0 = mad(mad(p.pos, this.fwd, f), left, l), g = this.ground(w.sim, flat0), hang = ramp(0.03, 0.3, u);
    const h = (len(g.p) - len(p.pos)) * (1 - hang), at = mul(norm(flat0), len(p.pos) + h + u), turn = side(i) * lerp(0.16, 0.05, hang);
    foot.at = at; foot.n = norm(add(mul(up, hang), mul(g.n, 1 - hang))); foot.dir = norm(tangent(add(mul(this.fwd, Math.cos(turn)), mul(left, Math.sin(turn))), up)); foot.pitch = pitch; foot.planted = u < 0.02; foot.s = 1; foot.time = 0;
    const r = this.roll(at, foot.n, foot.dir, pitch);
    foot.ankle = r.ankle; foot.rot = r.rot; foot.toe = damp(foot.toe, Math.max(0, pitch) * 0.85 * (1 - hang), 30, dt);
    return h;
  }
  /** How much higher the land is there (left, ahead of him) than under him. */
  private rise(body: Body, w: Scene, l: number, f: number): number {
    const p = body.info; return clamp(len(this.ground(w.sim, mad(mad(p.pos, this.fwd, f), cross(p.up, this.fwd), l)).p) - len(p.pos), -0.3, 0.3);
  }

  /** Eyes on the work: the head finds its target whatever the trunk does. */
  private gazeAt(dt: number, q: Pose, w: Scene, root: Quat, feet: Vec3, on: boolean): void {
    const see = on && this.shot !== null && this.shot.eyes !== 'free' && (this.tale !== null || this.shot.eyes === 'hands' || this.sun > 0.5);
    this.eyes = damp(this.eyes, see ? 1 : 0, see ? 20 : 6, dt);
    const t = this.tale ?? { tool: 'raise' as ToolId, at: this.sun > 0.5 ? mad(feet, w.sun, 900) : add(feet, qrot(root, [0, 1, 4])) };
    if (this.eyes < 0.01 || !this.shot || (!see && !this.tale)) return;
    const chest = qmul(qmul(q.pelvis, q.spine), q.chest), me = mad(feet, norm(feet), 1.45), e = this.shot.eyes, m = w.sim.meteor, own = w.omens.find((o) => o.kind === t.tool), work = this.tale && this.tale.after > 0 ? this.tale.work : null;
    const spot = e === 'crown' ? mad(t.at, norm(t.at), 0.36 * len(sub(t.at, feet))) : e === 'omen' ? (m && t.tool === 'meteor' ? m.pos : work ?? (own && t.tool === 'hole' ? own.pos : t.at)) : t.at;
    const rose = e === 'orb' ? loft(this.shot.loft ?? 0) : 0, way = this.tale ? norm([this.tale.to[0], 0, this.tale.to[2]]) : [0, 0, 1], d = e === 'sky' ? norm([0, 1, 0.55]) : e === 'orb' ? norm([way[0] * DRIFT * rose, 0.12 + rose, 0.3 + way[2] * DRIFT * rose]) : e === 'hands' ? norm(sub(mul(add(this.holds[0].at, this.holds[1].at), 0.5), sub(this.neck0, [0, -0.1, 0]))) : qrot(qconj(root), norm(sub(spot, me)));
    const l = qrot(qconj(chest), d), yaw = clamp(Math.atan2(l[0], Math.max(l[2], 0.02)), -1.2, 1.2), pitch = clamp(-Math.asin(clamp(l[1], -1, 1)), -1.05, 0.85) + this.x[6];
    const y = this.gaze[0].step(yaw, 15, 0.85, dt), a = this.gaze[1].step(pitch, 15, 0.85, dt);
    q.neck = qslerp(q.neck, bend(a * 0.4, y * 0.4), this.eyes); q.head = qslerp(q.head, bend(a * 0.6, y * 0.6), this.eyes);
  }

  /** How to get a palm out of the trunk, or null if it is outside. */
  private clear(H: Vec3): Vec3 | null {
    const a = this.pos[B.pelvis], ab = sub(this.pos[B.neck], a), k = clamp(dot(sub(H, a), ab) / dot(ab, ab), 0, 1), d = sub(H, mad(a, ab, k)), l = len(d), r = 0.205;
    return l >= r || l < 1e-4 ? null : mul(d, (r - l) / l);
  }

  /** Two bones and a wrist: brings the palm to its place, or closes the hand round the staff. Written into the pose as angles. */
  private arm(o: Pose, i: number, S: Vec3, clav: Quat, base: Quat, shift: Vec3): void {
    const h = this.holds[i], s = side(i), up = qrot(base, [0, 1, 0]), out = qrot(base, [s, 0, 0]), fwd = qrot(base, [0, 0, 1]);
    let H = add(add(qrot(base, h.at), shift), mul(this.tug, h.on));
    const free = h.on < 0.9 ? this.clear(H) : null; if (free) H = add(H, free);
    const axis = qrot(this.staff.rot, [0, 1, 0]), n = qrot(base, h.n), hi = ramp(-0.1, 0.4, dot(sub(H, S), up));
    const pole = add(add(mul(out, 0.62 + 0.35 * hi), mul(up, -0.85 + 0.65 * hi)), mul(fwd, -0.4 + 0.5 * hi));
    const hint = norm(mad(mul(fwd, 0.8), out, -0.45)); // where the fingers point when the forearm runs along the staff
    let along = norm(sub(H, S)), hand: Quat | null = null, u = qid(), e = 0, tw = 0, sw = qid();
    for (let k = 0; k < 6; k++) {
      const y1 = mul(norm(tangent(mad(along, hint, 0.6), axis)), -1), z1 = axis, held = qbasis(cross(y1, z1), y1, z1);
      const x2 = mul(n, -s), y2 = mul(norm(tangent(along, n)), -1), open = qbasis(x2, y2, cross(x2, y2)), want = h.on >= 1 ? held : h.on <= 0 ? open : qslerp(open, held, h.on);
      const W = sub(H, qrot(hand ?? want, [-s * 0.026 * h.on, -0.078, 0.004]));
      const to = sub(W, S), d = clamp(len(to), 0.1, UP + FO - 0.002), dir = norm(to), cosA = clamp((UP * UP + d * d - FO * FO) / (2 * UP * d), -1, 1), sinA = Math.sqrt(1 - cosA * cosA), side1 = norm(tangent(pole, dir));
      const d1 = add(mul(dir, cosA), mul(side1, sinA)), d2 = norm(sub(mul(dir, d), mul(d1, UP))), bendTo = tangent(d2, d1), z = len(bendTo) > 1e-3 ? norm(bendTo) : mul(norm(tangent(pole, d1)), -1), y = mul(d1, -1);
      along = d2; u = qbasis(cross(y, z), y, z); e = Math.acos(clamp(dot(d1, d2), -1, 1));
      // The wrist turns in the forearm and bends only so far; where that is not enough the staff lies across the palm.
      const fo = qmul(u, qx(-e));
      let l = qmul(qconj(fo), want);
      if (l[3] < 0) l = [-l[0], -l[1], -l[2], -l[3]];
      const tn = Math.hypot(l[1], l[3]) || 1; tw = 2 * Math.atan2(l[1] / tn, l[3] / tn);
      const swing = qmul(l, qy(-tw)), ang = 2 * Math.acos(clamp(Math.abs(swing[3]), 0, 1)), cap = 0.9 + 0.42 * ramp(0.2, 0.08, h.at[1]) * (1 - h.on); // leaning on the ground bends it further
      sw = ang > cap ? qslerp(qid(), swing, cap / ang) : swing; const got = qmul(fo, qmul(sw, qy(tw))); hand = hand && k < 5 ? qslerp(hand, got, 0.7) : got;
    }
    const k = this.reach, roll = clamp(tw, -1.9, 1.9);
    o.arm[i] = qslerp(o.arm[i], qmul(qconj(clav), u), k); o.elbow[i] = lerp(o.elbow[i], e, k); o.roll[i] = lerp(o.roll[i], roll, k); o.hand[i] = qslerp(o.hand[i], qmul(qy(-roll), qmul(sw, qy(tw))), k); o.grip[i] = lerp(o.grip[i], 1.35 * h.fist, k);
  }

  // ------------------------------------------------------------------------------------------------ change of state

  private each(fn: (get: (p: Pose) => Quat, set: (p: Pose, q: Quat) => void) => void): void {
    for (const k of ['pelvis', 'spine', 'chest', 'neck', 'head'] as const) fn((p) => p[k], (p, q) => { p[k] = q; });
    for (const k of ['clav', 'arm', 'hand', 'thigh', 'foot'] as const) for (const i of [0, 1] as const) fn((p) => p[k][i], (p, q) => { p[k][i] = q; });
  }
  private offset(from: Pose, to: Pose, off: Pose): void {
    this.each((g, s) => s(off, qmul(g(from), qconj(g(to)))));
    off.hip = sub(from.hip, to.hip);
    for (const k of ['elbow', 'roll', 'grip', 'knee', 'toe'] as const) for (const i of [0, 1] as const) off[k][i] = from[k][i] - to[k][i];
  }
  private blend(to: Pose, off: Pose, k: number): Pose {
    const o = rest(), id = qid();
    this.each((g, s) => s(o, qmul(qslerp(id, g(off), k), g(to))));
    o.hip = mad(to.hip, off.hip, k);
    for (const n of ['elbow', 'roll', 'grip', 'knee', 'toe'] as const) for (const i of [0, 1] as const) o[n][i] = to[n][i] + off[n][i] * k;
    return o;
  }

  // ------------------------------------------------------------------------------------------------ bones

  private child(b: number, parent: number, local: Quat): void {
    this.rot[b] = qmul(this.rot[parent], local);
    this.pos[b] = add(this.pos[parent], qrot(this.rot[parent], sub(J[b], J[parent])));
  }

  /** Pose -> bones. Legs on the ground are solved from the feet, and the solution is written back so the next state starts from it. */
  private pose(o: Pose, root: Quat, body: Body, planted: boolean): void {
    const { rot, pos } = this, f = this.frame(o, root);
    rot[B.pelvis] = f.r; pos[B.pelvis] = f.t;
    this.child(B.spine, B.pelvis, o.spine); this.child(B.chest, B.spine, o.chest); this.child(B.neck, B.chest, o.neck); this.child(B.head, B.neck, o.head);
    const base = qmul(root, this.basis), shift = sub(pos[B.neck], qrot(base, this.neck0)); // the trunk may do something else (flying, walking): hands and staff come along
    this.staff.at = add(qrot(base, this.grip), shift);
    if (this.reach > 0.004) { // held higher than his arms are long, or into his coat: the staff comes to the hands, never the other way round
      const S = [0, 1].map((i) => { const k = i === 0 ? B.clavL : B.clavR; this.child(k, B.chest, o.clav[i]); return add(pos[k], qrot(rot[k], sub(J[k + 1], J[k]))); });
      let d: Vec3 = [0, 0, 0];
      for (let n = 0; n < 5; n++) for (let i = 0; i < 2; i++) if (this.holds[i].on > 0.05) {
        const H = add(add(qrot(base, this.holds[i].at), shift), d), l = len(sub(H, S[i])), far = l - (UP + FO + 0.022), out = this.clear(H);
        if (far > 0) d = mad(d, sub(S[i], H), (far / l) * this.holds[i].on); else if (out) d = mad(d, out, this.holds[i].on);
      }
      this.tug = mul(d, this.reach); this.staff.at = add(this.staff.at, this.tug);
    } else { this.tug = mul(this.tug, 0.8); this.staff.at = add(this.staff.at, this.tug); }
    for (let i = 0; i < 2; i++) {
      const k = i === 0 ? B.clavL : B.clavR, s = side(i), hang = qz(-s * ARM_TILT); // from the pattern's raised arm to a hanging one
      this.child(k, B.chest, o.clav[i]);
      const put = (b: number, q: Quat, at: Vec3): void => { rot[b] = qmul(q, hang); pos[b] = at; };
      const S = add(pos[k], qrot(rot[k], sub(J[k + 1], J[k])));
      if (this.reach > 0.004) this.arm(o, i, S, rot[k], base, shift);
      const u = qmul(rot[k], o.arm[i]), e = qmul(u, qx(-o.elbow[i] * 0.5)), fo = qmul(u, qx(-o.elbow[i])), h = qmul(qmul(fo, qy(o.roll[i])), o.hand[i]);
      put(k + 1, u, S);
      const E = add(S, qrot(rot[k + 1], sub(J[k + 3], J[k + 1])));
      put(k + 2, e, E); put(k + 3, qmul(fo, qy(o.roll[i] * 0.6)), E);
      const H = add(E, qrot(rot[k + 3], sub(J[k + 4], J[k + 3])));
      put(k + 4, h, H); put(k + 5, qmul(h, qz(-s * o.grip[i])), add(H, qrot(rot[k + 4], sub(J[k + 5], J[k + 4]))));
      this.palms[i] = add(body.info.pos, add(H, qrot(rot[k + 4], mul(norm(sub(J[k + 5], J[k + 4])), 0.078))));
    }
    const up = body.info.up;
    for (let i = 0; i < 2; i++) {
      const t = i === 0 ? B.thighL : B.thighR, hip = add(pos[B.pelvis], qrot(rot[B.pelvis], sub(J[t], J[B.pelvis])));
      if (planted) {
        const foot = this.feet[i], A = sub(foot.ankle, body.info.pos), toA = sub(A, hip), d = clamp(len(toA), 0.2, REACH), n = norm(toA);
        const toe = qrot(foot.rot, [0, 0, 1]), front = qrot(rot[B.pelvis], [side(i) * 0.12, 0, 1]), pole0 = norm(add(mul(norm(tangent(front, up)), 1), mul(norm(tangent(toe, up)), 0.6)));
        const pole = norm(tangent(add(pole0, mul(up, 0.35)), n)), cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1), a = Math.acos(cosA);
        const dir1 = add(mul(n, Math.cos(a)), mul(pole, Math.sin(a))), knee = mad(hip, dir1, L1), dir2 = norm(sub(mad(hip, n, d), knee));
        const thigh = this.legBasis(dir1, pole, 0), shin = this.legBasis(dir2, pole, 1);
        rot[t] = thigh; pos[t] = hip; rot[t + 2] = shin; pos[t + 2] = knee; rot[t + 1] = qslerp(thigh, shin, 0.5); pos[t + 1] = knee;
        // in the middle of a fast swing the foot trails the shin instead of being held level
        const loose = foot.planted ? 0 : ramp(0.02, 0.22, foot.s) * ramp(0.98, 0.62, foot.s) * ramp(1.6, 5, body.speed), hang = qmul(shin, qx(lerp(0.75, 0.05, ramp(0.1, 0.7, foot.s))));
        rot[t + 3] = qslerp(foot.rot, hang, loose); pos[t + 3] = mad(hip, n, d);
        o.thigh[i] = qmul(qconj(rot[B.pelvis]), thigh); o.knee[i] = Math.acos(clamp(dot(dir1, dir2), -1, 1)); o.foot[i] = qmul(qconj(shin), rot[t + 3]); o.toe[i] = foot.toe;
      } else {
        rot[t] = qmul(rot[B.pelvis], o.thigh[i]); pos[t] = hip;
        const knee = add(hip, qrot(rot[t], sub(J[t + 2], J[t])));
        rot[t + 2] = qmul(rot[t], qx(o.knee[i])); pos[t + 2] = knee; rot[t + 1] = qmul(rot[t], qx(o.knee[i] * 0.5)); pos[t + 1] = knee;
        rot[t + 3] = qmul(rot[t + 2], o.foot[i]); pos[t + 3] = add(knee, qrot(rot[t + 2], sub(J[t + 3], J[t + 2])));
        this.feet[i].ankle = add(body.info.pos, pos[t + 3]);
      }
      rot[t + 4] = qmul(rot[t + 3], qx(-o.toe[i])); pos[t + 4] = add(pos[t + 3], qrot(rot[t + 3], sub(J[t + 4], J[t + 3])));
    }
  }
  /** Rotation that takes the pattern's thigh (0) or shin (1) onto direction d with the knee facing `pole`. */
  private legBasis(d: Vec3, pole: Vec3, part: number): Quat {
    const b0 = part === 0 ? THIGH0 : SHIN0, y = mul(d, -1), z = norm(tangent(pole, y)), x = cross(y, z);
    return qmul(qbasis(x, y, z), b0);
  }
}
const bindBasis = (d: Vec3): Quat => { const y = mul(norm(d), -1), z = norm(tangent([0, 0, 1], y)); return qconj(qbasis(cross(y, z), y, z)); };
const THIGH0 = bindBasis(sub(J[B.kneeL], J[B.thighL])), SHIN0 = bindBasis(sub(J[B.footL], J[B.kneeL]));
