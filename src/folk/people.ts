/**
 * The people: who they are, what they do all day, and above all how they take what comes from the sky. Daily life is a string of small errands;
 * an omen (Frame.omens) breaks it: a wave of heads turns, hands point, then they run, are thrown, sit up dazed and come back to look.
 */
import { type Bus, type Events, type Frame, isGift, type Omen, R, type Sim } from '../contracts';
import { add, clamp, cross, dot, len, mad, mul, norm, rotate, sub, tangent, type Vec3 } from '../math';
import { arc, pullAt } from '../powers/kit';
import { type Act, type Mover, perform, RATE, walk } from './acts';
import type { Dust } from './dust';
import type { Actor, Figures } from './figures';
import { LOOK, WIDE } from './figures';
import { B, BONES, BUILDS, type Build, CHILD, emit, MAN, newPose, newTargets, P, type Pose, solve, type Targets, TILT, WOMAN } from './rig';
import { PT } from './tailor';
import { ride, start } from './ride';
import { dry, gap, pick, rand, type Spot, step, Town } from './town';

type Mode = 'live' | 'gawk' | 'alarm' | 'flee' | 'hide' | 'air' | 'down' | 'swim' | 'rite' | 'feast' | 'after';
type Mood = Events['crowd']['mood'];
interface Party { dir: Vec3; rings: Vec3[]; face: Vec3; wide: number; out: number } // out = metres from the tree to the first circle
interface Job { act: Act; spot: Spot; prop: number; secs: number; pace: number }

export interface Person extends Actor, Mover {
  id: number; g: Build; size: number; town: Town; home: number; mask: number; prop: number;
  pos: Vec3; up: Vec3; fwd: Vec3; vel: Vec3; h: number; n: Vec3; water: number; basis: Float64Array; upright: number;
  mode: Mode; t: number; goal: Vec3 | null; pace: number; look: Vec3 | null; turn: number; job: Job | null; jobT: number;
  q: Pose; hands: Targets; yaw: number; pitch: number; brave: number; wake: number; hold: number; next: number; tripAt: number;
  friend: Person | null; axis: Vec3; rate: number; dust: number; wet: number; slot: number; side: number; blink: number; gawk: number; stunned: number; seen: number; circle: number; many: number; lag: number; shown: Vec3; loose: number; grip: number; much: number; flat: number; part: number; sad: number; hurt: Omen | null; veer: number; stuck: number; lamp: number; lampAt: Vec3; mates: Person[]; // much = how hard a blast takes hold; flat = lies flat until then; part = number in a staged group; sad = mourns until then, hurt = over what; veer = turned aside by water; mates = everybody of the village, shared
}

const T = newPose(), B0 = new Float64Array(9);
const smooth = (a: number, b: number, x: number): number => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const SKINS: Vec3[] = [[0.56, 0.33, 0.215], [0.5, 0.285, 0.18], [0.42, 0.225, 0.135], [0.32, 0.165, 0.095], [0.6, 0.37, 0.26], [0.22, 0.11, 0.062]];
const HAIRS: Vec3[] = [[0.03, 0.017, 0.011], [0.07, 0.034, 0.016], [0.14, 0.066, 0.026], [0.26, 0.14, 0.05], [0.2, 0.06, 0.02], [0.012, 0.01, 0.01]], GREY: Vec3 = [0.46, 0.45, 0.43];
const EYES: Vec3[] = [[0.07, 0.035, 0.015], [0.05, 0.09, 0.05], [0.05, 0.1, 0.16], [0.035, 0.02, 0.012]];
/** One warm family of dyes per village: shirts, skirts and trousers, accents. */
const DYES: Array<{ a: Vec3[]; b: Vec3[]; c: Vec3[] }> = [
  { a: [[0.62, 0.55, 0.42], [0.55, 0.36, 0.14], [0.66, 0.6, 0.5]], b: [[0.36, 0.075, 0.03], [0.17, 0.09, 0.05], [0.44, 0.2, 0.05]], c: [[0.6, 0.27, 0.035], [0.09, 0.19, 0.2], [0.42, 0.06, 0.035]] },
  { a: [[0.64, 0.58, 0.47], [0.3, 0.4, 0.42], [0.6, 0.46, 0.27]], b: [[0.05, 0.12, 0.2], [0.13, 0.095, 0.065], [0.1, 0.19, 0.22]], c: [[0.62, 0.22, 0.06], [0.6, 0.45, 0.12], [0.05, 0.1, 0.17]] },
  { a: [[0.66, 0.6, 0.48], [0.5, 0.17, 0.09], [0.58, 0.5, 0.33]], b: [[0.13, 0.17, 0.065], [0.2, 0.12, 0.06], [0.28, 0.24, 0.08]], c: [[0.5, 0.09, 0.05], [0.62, 0.42, 0.1], [0.15, 0.2, 0.07]] },
  { a: [[0.63, 0.55, 0.46], [0.52, 0.27, 0.24], [0.55, 0.45, 0.3]], b: [[0.24, 0.07, 0.11], [0.12, 0.08, 0.075], [0.34, 0.14, 0.11]], c: [[0.1, 0.17, 0.24], [0.62, 0.36, 0.12], [0.3, 0.08, 0.13]] },
];
const bit = (p: number): number => 1 << p; const v2 = (v: Vec3): number => dot(v, v);

export class People {
  readonly list: Person[] = []; towns: Town[] = []; private parties = new Map<Town, Party>(); private trunks: Array<{ dir: Vec3; r: number }> = [];
  /** Someone holds a burning torch there. */
  torch: (at: Vec3, power: number, seed: number) => void = () => {};
  dust: Dust | null = null;
  private rows: number; private said = new Map<string, number>(); private count = 0; private rites = 0; private riteOff = 0; private still = 0; private high = 0; private wasPlayer: Vec3 = [0, 0, 0]; private calls: Array<{ town: Town; mood: Mood; pos: Vec3; n: number }> = [];

  constructor(private figs: Figures, private bus: Bus, firstRow: number, readonly max = 256) { this.rows = firstRow; bus.on('begin', () => { this.greet = true; }); }
  private greet = false; private sim: Sim | null = null; private now = 0; private staged = new Map<Person, number>(); private span = 0; // seconds since this person last thought: villages far away think a few times a second

  /**
   * Put some of the nearest village's people here, in front of whoever stands at `at` facing `heading`: near..far metres away, within `wide` rad
   * to either side. Used when the visitor comes down for the first time, and to stage a film (window.__FOLK.people.gather).
   */
  gather(at: Vec3, heading: Vec3, count = 7, near = 7, far = 15, wide = 1.1): number {
    const sim = this.sim; if (!sim || !this.towns.length) return 0; const o = norm(at), t = [...this.towns].sort((a, b) => gap(a.dir, o) - gap(b.dir, o))[0], ahead = norm(tangent(heading, o)); let n = 0;
    for (const p of this.list.filter((q) => q.town === t && q.mode !== 'air' && !q.old && this.now - (this.staged.get(q) ?? -99) > 12).sort((a, b) => Number(a.mode !== 'live') - Number(b.mode !== 'live') || (a.id * 7) % 11 - (b.id * 7) % 11)) {
      if (n >= count) break; let spot: Vec3 | null = null; for (let k = 0; k < 24 && !spot; k++) { const q = step(o, rotate(ahead, o, ((n + rand(0.1, 0.9)) / count - 0.5) * 2 * wide), rand(near, far) + k * 0.2), g = sim.ground(q); if (g.water < 0.02 && dot(g.normal, q) > 0.8 && !t.wall(q, 0.8)) spot = q; } if (!spot) continue;
      this.staged.set(p, this.now); p.part = n; p.up = spot; p.h = sim.ground(spot).h; p.pos = mul(spot, R + p.h); p.on = true; p.t = 0; p.vel = [0, 0, 0]; p.goal = null; if (p.friend) { p.friend.friend = null; p.friend = null; } p.fwd = norm(tangent([rand(-1, 1), rand(-1, 1), rand(-1, 1)], spot)); this.hold(p, 0); p.upright = 1; p.look = null; p.wake = 0;
      if (p.hurt && (['after', 'down', 'flee', 'hide', 'swim', 'alarm'].includes(p.mode) || t.ruins.length)) { // they have just been through something: they stand and kneel before it
        this.set(p, 'after', 'stare'); if (arc(p.hurt.dir, spot) > 2) p.fwd = norm(tangent(sub(p.hurt.dir, spot), spot)); p.job = { act: (['stare', 'mourn', 'kneel', 'stare', 'peer'] as Act[])[n % 5], spot: { dir: spot, look: p.hurt.dir }, prop: 0, secs: 20, pace: 1.2 }; p.jobT = 0.01; n++; continue;
      }
      this.set(p, 'live', 'stand'); p.job = p.kind === CHILD ? { act: 'pick', spot: { dir: spot, look: o }, prop: 0, secs: 20, pace: 1.5 } : this.outing(p, { dir: spot, look: step(spot, p.fwd, 12) }); p.jobT = 0.01; p.job.secs = rand(18, 40); n++;
    }
    return n;
  }

  /**
   * A festival begins at `at` (unit vector): everybody within `reach` metres takes a paper lantern. Returns, for each, the point of the ground (unit vector)
   * over which it is held, its open foot 1.05 m up, and `go`, the seconds from now until the hands let it rise. They stand still until then and
   * look after it. The first rise far off, those by the visitor last. Called by the power that draws the lanterns: window.__FOLK.people.lanterns(...).
   */
  lanterns(at: Vec3, reach: number, by: Vec3 = at): Array<{ dir: Vec3; go: number }> {
    const out: Array<{ dir: Vec3; go: number }> = [], c = norm(at), me = norm(by), low = new Set<Mode>(['air', 'down', 'swim', 'flee', 'hide']);
    for (const p of this.list.filter((q) => !low.has(q.mode) && arc(q.up, c) < reach).sort((a, b) => gap(a.up, me) - gap(b.up, me))) {
      if (!p.on) { const d = p.town.doors[p.home]; if (!d) continue; p.on = true; p.up = [...d.dir]; p.pos = mul(p.up, len(p.pos)); }
      const to = arc(p.up, c) > 3 ? norm(tangent(sub(c, p.up), p.up)) : p.fwd, go = 2 + 3.4 * Math.max(0, 1 - gap(p.up, me) / 70) + rand(0, 0.9); const at0 = [0, 0.5, -0.5, 1, -1, 1.6, -1.6].map((a) => step(norm(mad(p.up, p.vel, 1 / (6 * R))), rotate(to, p.up, a + rand(-0.25, 0.25)), 0.42 * p.size)).find((q) => !out.some((l) => gap(l.dir, q) < 0.85)); if (!at0) continue; p.lampAt = at0; // room for the paper, there where he comes to a stop
      if (p.friend) { p.friend.friend = null; p.friend = null; } this.set(p, 'feast', 'stare'); this.hold(p, 0); p.job = null; p.goal = null; p.wake = 0; p.hold = 0; p.slot = -1; p.lamp = this.now + go; out.push({ dir: p.lampAt, go });
    }
    return out;
  }

  /** Settle the villages: about four people to a house. */
  settle(towns: Town[], sim: Sim): void {
    this.towns = towns; const houses = towns.reduce((n, t) => n + t.houses.length, 0), per = Math.min(4.3, this.max / Math.max(1, houses));
    towns.forEach((t, ti) => { const n = Math.min(this.max - this.list.length, Math.round(t.houses.length * per)); const mates: Person[] = []; for (let i = 0; i < n; i++) this.born(t, ti, i, sim, mates); });
  }
  private born(town: Town, ti: number, i: number, sim: Sim, mates: Person[]): void {
    const id = this.list.length, r = Math.random, kind = i % 4 === 3 ? CHILD : i % 2 ? WOMAN : MAN, old = kind !== CHILD && r() < 0.17 ? 0.6 + 0.4 * r() : 0, home = i % Math.max(1, town.houses.length), g = BUILDS[kind], size = kind === CHILD ? rand(0.9, 1.14) : (kind === WOMAN ? rand(0.92, 0.99) : rand(0.97, 1.05)) * (old ? 0.95 : 1);
    const out = r() < 0.27 && town.outs.length ? pick(town.outs) : null, d = out ? town.free(sim, out.dir, 0.4, 2.2) : town.free(sim, town.dir, 3, 15), row = this.rows + id, dye = DYES[ti % DYES.length], skin = SKINS[Math.min(5, Math.floor(r() * r() * 6 + ((ti * 5) % 3)))];
    let mask = 0;
    if (kind === MAN) { mask |= r() < 0.5 && !old ? bit(PT.hat) : 0; if (r() < 0.9) mask |= bit(PT.short); if (old) mask |= bit(r() < 0.7 ? PT.longBeard : PT.beard); else if (r() < 0.42) mask |= bit(PT.beard); if (r() < 0.6) mask |= bit(PT.vest); else if (r() < 0.4) mask |= bit(PT.apron); }
    else if (kind === WOMAN) { const x = r(); mask |= x < 0.4 ? bit(PT.scarf) : x < 0.72 ? bit(PT.bun) : bit(PT.braid); if (x < 0.4) mask |= bit(PT.short); else if (r() < 0.22) mask = bit(PT.hat) | bit(PT.braid); if (r() < 0.6) mask |= bit(PT.apron); if (r() < (old ? 0.9 : 0.25)) mask |= bit(PT.shawl); else if (r() < 0.55) mask |= bit(PT.vest); }
    else mask |= r() < 0.12 ? bit(PT.braid) | bit(PT.hat) : bit(r() < 0.45 ? PT.braid : PT.wild);
    const up: Vec3 = [...d], p: Person = {
      id, row, kind, g, size, town, home, mask, prop: 0, x: 0, y: 0, z: 0, r: 1.6, on: true, pos: mul(d, R + sim.ground(d).h), up, fwd: norm(tangent([r() - 0.5, r() - 0.5, r() - 0.5], d)), vel: [0, 0, 0], h: sim.ground(d).h, n: [...d], water: 0, basis: new Float64Array(9), upright: 1,
      mode: 'live', t: 0, goal: null, pace: 1.2, look: null, turn: 0, job: null, jobT: 0, q: newPose(), hands: newTargets(), yaw: 0, pitch: 0, brave: r(), wake: 0, hold: 0, next: r() * 2, tripAt: 0, friend: null, axis: [1, 0, 0], rate: 0, dust: 0, wet: 0, slot: 0, side: r() < 0.5 ? 1 : -1, blink: r() * 4, gawk: r() * 3, stunned: 0, seen: 0, circle: 0, many: 1, lag: 0, shown: [0, 0, 0], loose: 0, grip: r(), much: 1, flat: 0, part: 0, sad: 0, hurt: null, veer: 0, stuck: 0, lamp: 0, lampAt: [...d], mates, beat: 0,
      phase: r(), act: 'stand', since: 0, clock: r() * 50, seed: r(), old, lead: 0,
    };
    const L = (row * WIDE + LOOK) * 4, D = this.figs.data, put = (k: number, c: ArrayLike<number>, w = 0): void => { D[L + k * 4] = c[0]; D[L + k * 4 + 1] = c[1]; D[L + k * 4 + 2] = c[2]; D[L + k * 4 + 3] = w; }, tone = (c: Vec3): Vec3 => { const k = rand(0.82, 1.15); return [c[0] * k * rand(0.94, 1.06), c[1] * k * rand(0.94, 1.06), c[2] * k * rand(0.94, 1.06)]; };
    put(0, tone(skin), mask); put(1, old ? mul(GREY, rand(0.75, 1.15)) : tone(pick(HAIRS))); put(2, tone(pick(kind === CHILD && r() < 0.7 ? (r() < 0.6 ? dye.c : dye.b) : r() < 0.24 ? dye.c : dye.a)), r() < 0.25 ? 1 + Math.floor(r() * 3) : 0); put(3, tone(pick(dye.b)), r() < 0.22 ? 1 + Math.floor(r() * 3) : 0); put(4, tone(pick(dye.c)), 0); put(5, [0, 0, 0.2], 0); put(6, [p.seed, old, 0], 0); put(7, pick(EYES), 0);
    if (out && kind !== CHILD) p.job = this.outing(p, { dir: d, look: out.look });
    this.list.push(p); mates.push(p); this.figs.all.push(p);
  }

  /** Out in the meadow: sit and look, pick flowers into a basket, lean on nothing in particular. */
  private outing(p: Person, spot: Spot): Job { const x = Math.random(), basket = p.kind === WOMAN && x < 0.5; if (basket) this.hold(p, PT.basket); return { act: basket ? 'pick' : x < 0.62 ? 'sit' : x < 0.8 ? 'stand' : 'stare', spot, prop: basket ? PT.basket : 0, secs: rand(18, 48), pace: 1.35 }; }

  // ------------------------------------------------------------------------------------------------ every frame

  update(f: Frame): void {
    this.count++; this.sim = f.sim; this.now = f.time; if (this.greet) { this.greet = false; this.gather(f.player.pos, f.player.heading, 7); }
    const near = f.zoom > 0.75 ? 0 : 150; for (const t of this.towns) t.sense(f);
    this.worship(f); if (this.trunks.length) this.trunks = this.trunks.filter((t) => !f.omens.some((o) => (o.kind === 'meteor' || o.kind === 'hole' || o.kind === 'volcano') && o.phase === 'now' && arc(o.dir, t.dir) < o.radius * 0.8));
    const e = f.cam.pos, w = f.cam.fwd, wide = Math.tan(f.cam.fovY / 2) * 2.3;
    for (const p of this.list) {
      const far = p.town.far, x = p.pos[0] - e[0], y = p.pos[1] - e[1], z = p.pos[2] - e[2], d2 = x * x + y * y + z * z, close = far < near || d2 < 8100, every = close ? 1 : far < 320 ? 6 : 30; if ((this.count + p.id) % every) continue;
      const dt = Math.min(0.34, f.dt * every); p.clock += dt; p.since += dt; p.t += dt; p.lag += dt; this.span = dt;
      this.think(p, f, dt); this.move(p, f, dt, close);
      const deep = x * w[0] + y * w[1] + z * w[2], side = d2 - deep * deep, reach = (deep + 4) * wide + 4, hidden = deep < -4 || side > reach * reach; // not in the picture: the body can wait a few frames
      if (!close) { if (p.on && !hidden && d2 < 53000) { this.show(p, f, Math.min(0.34, p.lag), false); p.lag = 0; } else { p.x = p.pos[0]; p.y = p.pos[1]; p.z = p.pos[2]; } continue; }
      if (hidden && (this.count + p.id) % 4) continue; if (p.on && (f.lean ? d2 > 90 && (this.count + p.id) % (d2 > 2500 ? 4 : d2 > 480 ? 3 : 2) : d2 > 480 && (this.count + p.id) & 1)) { this.slide(p); continue; } this.show(p, f, Math.min(0.34, p.lag), true); p.lag = 0;
    }
    if (this.count % 6 === 0) this.speak(f);
  }

  private set(p: Person, mode: Mode, act?: Act): void { if (p.mode !== mode) { if (mode === 'after') p.sad = this.now + (p.town.ruins.length ? 30 : 13) + 14 * p.seed; p.mode = mode; p.t = 0; p.stuck = 0; p.veer = 0; p.lamp = 0; } if (act) this.act(p, act); }
  private act(p: Person, a: Act): void { if (p.act !== a) { p.act = a; p.since = 0; } }
  private hold(p: Person, prop: number): void { p.prop = prop; this.figs.data[(p.row * WIDE + LOOK) * 4 + 3] = p.mask | (prop ? bit(prop) : 0); }
  private say(p: Person, mood: Mood): void { const c = this.calls.find((x) => x.town === p.town && x.mood === mood); if (c) { c.n++; if (Math.random() < 1 / c.n) c.pos = p.pos; } else this.calls.push({ town: p.town, mood, pos: p.pos, n: 1 }); }
  private speak(f: Frame): void {
    for (const c of this.calls) { const key = c.town.id + c.mood, last = this.said.get(key) ?? -9, wait = c.mood === 'scream' ? 1.1 : c.mood === 'gasp' ? 2.2 : 3.2; if (f.time - last < wait || c.town.far > 420) continue; this.said.set(key, f.time); this.bus.emit('crowd', { mood: c.mood, pos: [...c.pos] as Vec3, count: c.n }); }
    this.calls.length = 0;
  }

  /** The omen that matters most here. */
  private omen(p: Person, f: Frame): { o: Omen; d: number; w: number } | null {
    let best: { o: Omen; d: number; w: number } | null = null;
    for (const o of f.omens) { const d = arc(p.pos, o.dir), w = o.power * smooth(o.reach * 1.15, o.reach * 0.45, d) * (o.phase === 'after' ? 0.35 : 1); if (w > 0.03 && (!best || w > best.w)) best = { o, d, w }; }
    return best;
  }

  private think(p: Person, f: Frame, dt: number): void {
    if (p.mode === 'air' || p.mode === 'down') return;
    const om = this.omen(p, f);
    if (!p.on && p.town.houses[p.home]?.stand < 0.6) { p.on = true; this.set(p, 'flee', 'panic'); p.job = null; p.goal = null; p.tripAt = rand(0.6, 3); } // the roof came down: out they come
    if (om) {
      const pull = om.o.phase !== 'after' ? pullAt(f.omens, mad(p.pos, p.up, 0.9)) : null, a = pull ? len(pull) : 0;
      const lift = pull ? dot(pull, p.up) : 0, slow = om.o.kind === 'twister' || om.o.kind === 'hole'; // a blast throws at once; wind has to work at it: some hold on longer
      if (pull && a > 7.5 && (slow ? lift > 3.5 + 8 * p.grip : lift > 3.5 || a > 17)) { p.loose += dt * (0.7 + lift / 16); if (!slow || p.loose > 0.15 + 2.8 * p.grip) { if (om.o.kind === 'meteor' || om.o.kind === 'volcano') this.struck(p, om.d, pull, f); else { p.much = 1; this.launch(p, pull, f); } return; } if (p.mode !== 'swim') { p.goal = null; p.look = om.o.pos; p.turn = 1; if (p.mode !== 'flee') this.set(p, 'flee'); this.act(p, 'brace'); this.hold(p, 0); p.vel = mad(p.vel, tangent(pull, p.up), dt * 0.12); return; } } else p.loose = Math.max(0, p.loose - dt);
      if (pull && a > 1.2) { p.vel = mad(p.vel, tangent(pull, p.up), dt * 0.5); if (p.mode === 'flee' && a > 4.5) this.act(p, 'brace'); }
    }
    if (p.water > 0.95 * p.size * (p.kind === CHILD ? 0.66 : 1)) { if (p.mode !== 'swim') { this.set(p, 'swim', 'tread'); this.hold(p, 0); this.bus.emit('splash', { pos: [...p.pos] as Vec3, size: 0.5 }); } }
    switch (p.mode) {
      case 'swim': { if (!p.goal || f.time > p.next) { p.next = f.time + rand(2, 3.5); p.goal = this.shore(p, f); } p.pace = 1.45; if (om && om.d < 40 && om.o.phase !== 'after' && !isGift(om.o.kind)) p.goal = this.away(p, om.o.dir, 30); if (p.water < 0.62 * p.size) { const gift = !!om && isGift(om.o.kind) && om.o.phase !== 'after'; this.set(p, gift ? 'feast' : om && om.o.phase !== 'after' ? 'flee' : p.town.ruins.length ? 'after' : 'live', 'stand'); if (gift) { p.slot = -1; p.hold = 0.3; } } if (Math.random() < dt * 0.2) this.say(p, 'scream'); return; }
      case 'live': case 'gawk': case 'rite': case 'feast': case 'after': if (om && this.notice(p, om, f)) return; break;
      case 'alarm': this.alarm(p, om); return;
      case 'flee': case 'hide': this.flee(p, om, f); return;
    }
    if (p.mode === 'feast') { this.feast(p, om, f); return; }
    if (p.mode === 'after') { this.after(p, om, f); return; }
    if (p.mode === 'rite') { this.rite(p, f); return; }
    if (p.mode === 'gawk') { // at the one who does it, or at what the ground is doing over there
      const at = f.cast && f.cast.free < 4 ? arc(p.pos, f.cast.at) : 99, g = f.cast ? f.sim.ground(norm(f.cast.at)) : null; p.goal = at < 7 && f.cast ? this.away(p, norm(f.cast.at), 6) : null; p.pace = 1.6; p.look = at < 45 && f.cast && g ? mul(norm(f.cast.at), R + g.h + 2) : mad(f.player.pos, f.player.up, 1.2); p.turn = 1; if (p.t > p.hold) { this.set(p, 'live', p.seed > 0.7 ? 'wave' : 'stand'); p.next = f.time + rand(0.8, 2.4); } return; }
    this.live(p, f);
  }

  // ---- What comes from the sky

  private notice(p: Person, om: { o: Omen; d: number; w: number }, f: Frame): boolean {
    const o = om.o; if (!p.on && o.kind === 'storm') return false;
    if (isGift(o.kind)) { if (p.mode !== 'feast' && o.phase !== 'after' && om.d < o.reach) { if (!p.wake) p.wake = f.time + 0.15 + om.d / 90 + rand(0, 0.5); if (f.time < p.wake) return false; p.wake = 0; this.set(p, 'feast', 'cheer'); this.hold(p, 0); p.on = true; p.hold = rand(0.8, 2); p.slot = -1; this.say(p, 'cheer'); return true; } return false; }
    if (o.phase === 'after') { if (p.mode === 'live' && om.d < 95 && f.time > p.seen && p.on) { p.seen = f.time + 60; if (Math.random() < 0.72) { this.set(p, 'after', 'stand'); p.job = null; p.next = 0; return true; } } return false; }
    p.hurt = o; if (p.mode === 'after' && o.age > 3 && om.w < 0.2) return false;
    if (!p.wake) { p.wake = f.time + rand(0.12, 0.4) + Math.min(0.75, om.d / 170) + (p.old ? 0.25 : 0); return false; } // the wave of turning heads
    if (f.time < p.wake) return false;
    p.wake = 0; p.job = null; p.on = true; this.hold(p, 0); this.set(p, 'alarm'); const x = p.seed * 7.7 % 1; p.friend = null;
    this.act(p, x < 0.36 ? 'point' : x < 0.62 ? 'gasp' : 'stare'); this.say(p, 'gasp'); p.goal = null;
    p.hurt = o; p.hold = o.phase === 'now' ? rand(0.15, 0.9) : rand(0.9, 2.4) + (p.brave > 0.9 ? 4 : p.brave > 0.8 ? 1.6 : 0); // a few stand rooted to the spot until it is too late
    if (o.phase === 'coming' && f.time - (this.staged.get(p) ?? -99) < 12) { const k = p.part % 6; this.act(p, (['point', 'gasp', 'stare', 'point', 'gasp', 'stare'] as Act[])[k]); p.hold = [6.4, 5.4, 0.9, 1.5, 2.1, 7][k] + rand(0, 0.5); } // in front of the camera everybody has a part of his own
    p.side = Math.random() < 0.5 ? 1 : -1;
    if (p.kind === CHILD) { const near = p.mates.filter((q) => q.kind !== CHILD && !q.old && q.mode !== 'air' && gap(q.pos, p.pos) < 7 && !p.mates.some((c) => c.friend === q)); if (near.length && Math.random() < 0.75) p.friend = near[0]; }
    return true;
  }
  /** So near, in metres, that people run instead of only looking. What falls from the sky or splits the ground is run from a long way off. */
  private danger(o: Omen): number { return Math.max(38, o.radius * 1.7) + (o.kind === 'meteor' || o.kind === 'volcano' ? 52 : 14); }
  private alarm(p: Person, om: { o: Omen; d: number; w: number } | null): void {
    if (!om) { this.set(p, p.town.ruins.length && p.hurt ? 'after' : 'live', 'stand'); p.job = null; return; }
    p.look = om.o.pos; p.turn = 1;
    const o = om.o, threatened = om.d < this.danger(o);
    if (p.act === 'point' && p.since > 2.2 + p.seed) this.act(p, p.seed > 0.5 ? 'stare' : 'gasp'); if (p.act === 'gasp' && p.since > 3 + p.seed * 2) this.act(p, 'point');
    if (o.phase === 'after') { this.set(p, 'after', 'stand'); return; }
    if (isGift(o.kind)) { this.set(p, 'feast', 'cheer'); p.slot = -1; p.hold = 0.5; return; }
    if (p.t > p.hold && (threatened || (o.phase === 'now' && p.brave < 0.75 && p.t > p.hold + 1.2) || (p.friend && p.friend.mode === 'flee'))) {
      this.set(p, 'flee', 'panic'); p.tripAt = Math.random() < 0.3 && !p.friend ? rand(0.8, 4) : 99; this.say(p, 'scream');
      if (o.kind === 'storm' && Math.random() < 0.5 && p.town.houses[p.home]?.stand > 0.9) { p.job = { act: 'cower', spot: p.town.doors[p.home], prop: -2, secs: 8, pace: 4 }; return; }
      const s = Math.random() < (p.old ? 0.6 : 0.3) ? p.town.shelter(o.dir, p.up, Math.max(16, o.radius * 0.9)) : null; if (s) { p.job = { act: 'cower', spot: s, prop: 0, secs: 8, pace: 4 }; }
    } else if (!threatened && p.t > 2) { p.goal = p.t < 4.5 ? this.away(p, o.dir, 6) : null; p.pace = 0.7; } // a few steps back without looking away
  }
  /** The nearest dry land, home if it is as near. */
  private shore(p: Person, f: Frame): Vec3 { const home = norm(tangent(sub(p.town.dir, p.up), p.up)); for (const m of [7, 14, 24, 38, 60]) for (let i = 0; i < 9; i++) { const q = step(p.up, rotate(home, p.up, (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 0.72), m); if (f.sim.ground(q).water < 0.25) return q; } return p.town.dir; }
  /** From the sea one runs to the highest ground in reach. */
  private uphill(p: Person, from: Vec3, f: Frame): Vec3 { let best = p.up, top = -1e9; const out = norm(tangent(sub(p.up, from), p.up)); for (let i = 0; i < 10; i++) { const d = rotate(out, p.up, i * 0.628), q = step(p.up, d, 26), g = f.sim.ground(q), s = g.h - (g.water > 0.1 ? 20 : 0) + 3 * dot(d, out) + 2 * p.seed * Math.sin(i * 3 + p.id); if (s > top) { top = s; best = q; } } return best; }
  private away(p: Person, from: Vec3, m: number): Vec3 { const out = norm(tangent(sub(p.up, from), p.up)); return step(p.up, rotate(out, p.up, p.side * 0.35 * Math.sin(p.clock * 0.7 + p.seed * 9)), m); }
  private flee(p: Person, om: { o: Omen; d: number; w: number } | null, f: Frame): void {
    if (om && isGift(om.o.kind) && om.o.phase !== 'after') { this.set(p, 'feast', 'cheer'); p.slot = -1; p.hold = 0.5 + p.seed; p.job = null; p.goal = null; return; } // nothing to run from
    const calm = !om || om.o.phase === 'after' || isGift(om.o.kind);
    if (p.act === 'trip') { p.pace = 0.6; if (p.since > 1.15) this.act(p, 'panic'); return; }
    if (p.mode === 'hide') { p.goal = null; this.act(p, 'cower'); if (om) p.look = om.o.pos; p.turn = 0; if ((calm && p.t > 1.5 + p.seed * 4) || p.t > 16) { this.set(p, calm ? 'after' : 'alarm', 'getup'); p.job = null; p.hold = 1; } return; }
    p.look = null; p.turn = 0;
    if (p.job) { p.goal = p.job.spot.dir; p.pace = this.sprint(p); if (gap(p.up, p.goal) < 0.7) { if (p.job.prop === -2) { p.on = false; p.vel = [0, 0, 0]; this.set(p, 'live', 'stand'); p.next = f.time + rand(14, 26); } else this.set(p, 'hide', 'cower'); p.job = null; return; } if (p.t > 12) p.job = null; }
    else if (om && om.o.kind === 'wave') { if (!p.goal || f.time > p.next || gap(p.up, p.goal) < 3) { p.next = f.time + 2.5; p.goal = this.uphill(p, om.o.dir, f); } } else if (om) p.goal = this.away(p, om.o.dir, 14); else if (!p.goal) p.goal = this.away(p, p.town.dir, 14);
    p.pace = this.sprint(p); if (p.act !== 'panic' && p.act !== 'brace') this.act(p, 'panic'); if (p.act === 'brace' && p.since > 0.8) this.act(p, 'panic');
    if (p.t > p.tripAt) { p.tripAt = 99; this.act(p, 'trip'); p.dust = Math.min(1, p.dust + 0.4); return; }
    if (Math.random() < 0.012) this.say(p, 'scream');
    // far enough: turn round and look
    const out = om ? om.d > Math.max(this.danger(om.o) + 14, 90) : true; if ((out && p.t > 2.5) || (calm && p.t > 3 + p.seed * 2)) { p.job = null; if (calm) this.set(p, 'after', 'stand'); else { this.set(p, 'alarm', p.seed > 0.5 ? 'stare' : 'point'); p.hold = 4 + p.seed * 5; } p.goal = null; p.next = 0; }
  }
  private sprint(p: Person): number { return (p.kind === CHILD ? 4.1 : 4.9) * (p.old ? 0.62 : 1) * (0.88 + 0.3 * p.seed); }

  /** A blast: about a third fly, a third are bowled over, a third thrown flat on their faces. Close by nobody stays down; far away few leave the ground. */
  private struck(p: Person, d: number, pull: Vec3, f: Frame): void {
    let x = (p.seed * 5.77 + p.grip) % 1; x = d < 40 ? x * 0.66 : d > 110 ? 0.26 + 0.74 * x : x; if (x < 0.68) { p.much = x < 0.35 ? 1 : 0.3; this.launch(p, pull, f); return; }
    const out = norm(tangent(pull, p.up)); this.set(p, 'down', 'prone'); this.hold(p, 0); p.goal = p.look = null; p.friend = null; p.job = null; p.on = true; p.fwd = out; p.vel = mul(out, 3 + 3 * p.grip); p.flat = f.time + 2; p.stunned = rand(1.6, 3.6); p.dust = Math.min(1, p.dust + 0.5); this.dust?.thud(p.pos, p.up, 4); this.say(p, 'scream');
  }
  /** Off the ground: from now on only the forces count. */
  private launch(p: Person, pull: Vec3, f: Frame): void {
    this.set(p, 'air', 'air'); this.hold(p, 0); p.friend = null; p.job = null; p.look = null; p.on = true;
    p.vel = start(f, p.pos, p.vel, pull, p.grip); p.loose = 0; p.axis = norm(add(cross(p.up, norm(mad(p.vel, p.up, 0.001))), mul([rand(-1, 1), rand(-1, 1), rand(-1, 1)], 0.7))); p.rate = rand(3, 8); p.pos = mad(p.pos, p.up, 0.12);
    this.frameOf(p, B0); p.basis.set(B0); p.pos = mad(p.pos, p.up, 0.95 * p.size); // from here pos is the middle of the body
    p.stunned = rand(1.4, 3.2); this.say(p, 'scream');
  }

  // ---- Life comes back: they run to the tree. Its roots reach far, so they join hands on the open ground beside it, towards whoever is watching

  private party(t: Town, o: Omen, f: Frame): Party {
    const had = this.parties.get(t); if (had && arc(had.dir, o.dir) < 3) return had;
    const tree = o.kind === 'life', wide = tree ? 1 + 0.36 * Math.max(0, o.reach / 150 - 1) : 1, me = norm(f.player.pos), far = arc(me, o.dir), seen = far < 80 && f.zoom < 0.6, toward = (to: Vec3): Vec3 => (arc(to, o.dir) > 6 ? norm(tangent(sub(to, o.dir), o.dir)) : norm(tangent(t.tx, o.dir))), face = toward(seen ? me : t.dir), rings: Vec3[] = [], taken = [...this.parties.values()].filter((p) => arc(p.dir, o.dir) < 3).flatMap((p) => p.rings); // taken = where the next village dances already
    const fits = (c: Vec3, room: number): boolean => { const g = f.sim.ground(c); if (g.water > 0.05 || dot(g.normal, c) < 0.9 || !t.open(c, room) || [...rings, ...taken].some((r) => gap(r, c) < 9.5)) return false; for (let i = 0; i < 5; i++) if (f.sim.ground(step(c, rotate(face, c, i * 1.257), 2.2)).water > 0.12) return false; return true; };
    const find = (face: Vec3, places: Array<[number, number]>): void => { for (const room of [4.4, 3]) for (const [m, a] of places) { const c = step(o.dir, rotate(face, o.dir, a), m); if (fits(c, room)) { rings.push(c); return; } } };
    // where the visitor sees them best: some steps in front, the tree behind them
    const ahead: Array<[number, number]> = [], about: Array<[number, number]> = []; if (seen) { // seen from a few steps behind the visitor: near the middle of the picture, not behind his back, and not down where the grass hides them
      const spots: Array<[number, number, number]> = [], level = f.sim.ground(me).h, off = ([a, b, low]: [number, number, number]): number => Math.abs(Math.atan(b / (a + 8))) + 0.012 * Math.abs(a - 8) + 0.5 * low; for (const front of [8, 6.5, 10, 12, 5, 3.5, 15, 19, 24]) for (const side of [3.6, -3.6, 4.8, -4.8, 6, -6, 7.5, -7.5, 10, -10, 13, -13]) if (Math.hypot(front, side) > 5 && far - front > 17 * wide) spots.push([front, side, Math.max(0, level - 0.15 - f.sim.ground(step(o.dir, rotate(face, o.dir, side / (far - front)), far - front)).h)]);
      for (const [front, side] of spots.sort((u, v) => off(u) - off(v))) ahead.push([far - front, side / (far - front)]);
    }
    for (const a of [0.12, -0.34, 0.6, -0.8, 1.06, -1.3, 1.6, -2.1, 2.4, 3.1]) for (const m of tree ? [16, 18, 21, 25] : [5, 8, 11, 15, 20]) about.push([m * wide, a]);
    // whoever stands with the visitor dances there; a village across the water by its own side of the tree
    const around = seen ? this.list.filter((p) => p.on && gap(p.pos, f.player.pos) < 24) : [], here = around.filter((p) => p.town === t).length, home = dry(f.sim, t.dir, me), mine = here > 4 || (seen && home && around.length - here < 5), own = toward(t.dir); find(mine ? face : own, mine ? ahead.concat(about) : about);
    const split = mine && !home && t.houses.length * 4 - here > 8; find(mine && !split ? face : own, mine && !split ? ahead.concat(about) : about);
    if (!rings.length) rings.push(step(o.dir, own, 20 * wide)); const p: Party = { dir: o.dir, rings, face: toward(rings[0]), wide, out: arc(rings[0], o.dir) }; this.parties.set(t, p); if (tree) this.trunks.push({ dir: o.dir, r: 5.2 * wide }); if (this.trunks.length > 6) this.trunks.shift(); return p;
  }
  private feast(p: Person, om: { o: Omen; d: number; w: number } | null, f: Frame): void {
    if (p.lamp > 0) { // the lantern: wait for the dusk, hold it while the paper fills, let go, look after it
      const left = p.lamp - f.time, kid = p.kind === CHILD; p.goal = null; p.turn = 1; p.look = mul(p.lampAt, len(p.pos) + (left > 0 ? 1.5 : 1.7 + 2.5 * Math.max(0, -left - 0.4)));
      if (left > 1.15) this.act(p, 'stand'); else if (left > 0) this.act(p, 'lantern'); else if (left > -1.3) { if (p.act !== 'offer') { this.act(p, 'offer'); this.say(p, 'cheer'); } } else this.act(p, kid ? 'cheer' : p.seed < 0.5 ? 'wave' : 'stare');
      if (left < -5 - 3 * p.seed) { p.lamp = 0; p.slot = -1; } return;
    }
    const o = om?.o; if (!o || !isGift(o.kind)) { if (p.t > 6) { this.set(p, 'live', 'stand'); p.job = null; } return; }
    if (o.kind === 'mend') { // what was broken flies together again: nobody can believe it, then they shout for joy
      const h = p.town.ruins[0] ?? p.town.houses[p.home]; p.goal = null; p.turn = 1; p.look = mul(h.dir, R + f.sim.ground(h.dir).h + 3); const late = o.age - 1.5 - 3 * p.seed; this.act(p, late < 0 ? (p.seed < 0.5 ? 'gasp' : 'stare') : p.old || p.seed > 0.75 ? 'pray' : 'cheer'); if (late > 0 && Math.random() < 0.004) this.say(p, 'cheer'); return;
    }
    p.look = o.pos; p.turn = 1; const y = this.party(p.town, o, f); p.beat = f.time;
    if (p.t < p.hold) { this.act(p, p.seed < 0.5 ? 'cheer' : 'gasp'); p.goal = null; if (o.kind === 'life' && om.d < 9 * y.wide) { p.goal = this.away(p, o.dir, 10); p.pace = this.sprint(p); this.act(p, 'panic'); } return; }
    if (p.stuck > 2.5) { p.goal = null; this.act(p, p.seed < 0.45 ? 'cheer' : p.seed < 0.75 ? 'wave' : 'pray'); return; } // water in the way: they rejoice from the other shore
    if (p.kind !== CHILD && (p.old || p.seed * 7.3 % 1 > 0.8)) { // some go down on their knees before it
      const m = Math.max(12.5 * y.wide, y.out - 11) + 4 * (p.seed * 5.1 % 1) * y.wide, q0 = step(o.dir, rotate(y.face, o.dir, (p.seed - 0.5) * 2.1 * Math.min(1, (15 * y.wide) / m)), m), r0 = this.nearest(p, y), q = f.sim.ground(q0).water < 0.05 && gap(q0, r0) < 24 ? q0 : step(r0, rotate(norm(tangent(sub(r0, o.dir), r0)), r0, (p.seed - 0.5) * 3), 4.6 + 1.6 * (p.seed * 5.1 % 1)), d = gap(p.up, q), low: Act = o.kind === 'feast' ? 'sit' : 'pray', down = p.act === low; if (low === 'sit') p.look = mad(mul(r0, len(p.pos)), r0, 1.2); if (down ? d > 5 : d > 0.9) { p.goal = q; p.pace = this.sprint(p) * 0.7; this.act(p, 'cheer'); } else { p.goal = null; this.act(p, low); if (Math.random() < 0.003) this.say(p, low === 'pray' ? 'pray' : 'cheer'); } return;
    }
    if (p.slot < 0 || this.count % 90 === 0) { // a place in one of the circles, in the order in which they stand round it already
      const all = p.mates.filter((q) => q.mode === 'feast' && q.kind !== CHILD && !(q.old || q.seed * 7.3 % 1 > 0.8)), k = y.rings.length > 1 && all.length > 9 ? 2 : 1, apart = k > 1 && gap(y.rings[0], y.rings[1]) > 24, cut = apart ? clamp(all.filter((u) => gap(u.up, y.rings[0]) <= gap(u.up, y.rings[1])).length, 4, all.length - 4) : Math.ceil(all.length / k); all.sort((u, v) => (gap(u.up, y.rings[0]) - gap(u.up, y.rings[k - 1])) - (gap(v.up, y.rings[0]) - gap(v.up, y.rings[k - 1])) || u.id - v.id);
      for (let i = 0; i < k; i++) { const c = y.rings[i], e = norm(tangent(p.town.tx, c)), s = cross(c, e), part = i ? all.slice(cut) : all.slice(0, cut), turn = this.whirl(f, part.length); part.map((q) => { const d = sub(q.up, c); return { q, a: ((Math.atan2(dot(d, s), dot(d, e)) - turn) % 6.283185 + 6.283185) % 6.283185 }; }).sort((u, v) => u.a - v.a).forEach((x, j) => { x.q.slot = j; x.q.circle = i; x.q.many = part.length; }); }
    }
    const kid = p.kind === CHILD, c = kid ? (y.rings.length > 1 && gap(y.rings[0], y.rings[1]) < 24 ? y.rings[p.id % 2] : this.nearest(p, y)) : y.rings[Math.min(p.circle, y.rings.length - 1)], e = norm(tangent(p.town.tx, c)), s = cross(c, e), n = Math.max(1, p.many), r = this.ringSize(n), into = Math.max(0, Math.sin(f.time * 1.15)); p.look = mad(mul(c, len(p.pos)), c, 1.3);
    if (kid) { const a = p.seed * 6.283 + f.time * 0.9 * p.side, q = step(c, add(mul(e, Math.cos(a)), mul(s, Math.sin(a))), 0.9 + 0.5 * p.seed); p.goal = q; p.pace = gap(p.up, q) > 3 ? 4 : 1.7; p.look = null; this.act(p, 'cheer'); if (Math.random() < 0.01) this.say(p, 'play'); return; }
    const a = this.whirl(f, n) + ((p.slot + 0.5) / n) * 6.283185, goal = step(c, add(mul(e, Math.cos(a)), mul(s, Math.sin(a))), r * (1 - 0.2 * into)), away = gap(p.up, goal); p.goal = goal; p.pace = away > 2.5 ? this.sprint(p) * 0.9 : 0.6 + away * 3.2;
    this.act(p, away < 1.5 ? 'dance' : 'cheer'); if (Math.random() < 0.006) this.say(p, 'cheer');
  }
  private nearest(p: Person, y: Party): Vec3 { return y.rings.reduce((a, b) => (gap(b, p.up) < gap(a, p.up) ? b : a)); }
  private ringSize(n: number): number { return clamp((n * 1.3) / 6.283, 1.5, 5); }
  private whirl(f: Frame, n: number): number { return (f.time * 1.05) / this.ringSize(n); }

  // ---- Afterwards

  private after(p: Person, om: { o: Omen; d: number; w: number } | null, f: Frame): void {
    if (om && om.o.phase !== 'after' && !isGift(om.o.kind)) { this.notice(p, om, f); return; }
    if (p.job) { this.errand(p, f); if (!p.job) p.next = 0; return; }
    if (om && !isGift(om.o.kind)) p.hurt = om.o; const o = p.hurt; if (!o || f.time > p.sad + (om ? 14 : 0)) { this.set(p, 'live', 'stand'); p.job = null; return; }
    if (p.t < 0.8 + p.seed) { p.goal = null; p.look = o.pos; p.turn = 1; if (p.act !== 'getup') this.act(p, 'stare'); return; }
    const ruins = p.town.ruins, x = p.seed * 13.7 % 1, dir = o.dir;
    if (ruins.length && (x < 0.62 || gap(p.up, dir) > o.radius + 50)) { // by what is left of the houses: some work, some kneel, some only stand there
      const near = [...ruins].sort((u, v) => gap(u.dir, p.up) - gap(v.dir, p.up)).slice(0, 3), h = pick(near), side = rotate(norm(tangent(sub(p.up, h.dir), h.dir)), h.dir, rand(-0.7, 0.7)), edge = Math.max(...h.half), works = p.kind !== CHILD && x < 0.26 && f.time > p.sad - 24;
      p.job = works ? { act: 'hammer', spot: { dir: step(h.dir, side, edge + 0.5), look: h.dir }, prop: PT.hammer, secs: rand(6, 12), pace: 2.4 } : { act: x < 0.36 ? 'kneel' : x < 0.62 ? 'mourn' : p.kind !== CHILD && x < 0.8 ? 'pour' : 'stare', spot: { dir: step(h.dir, side, edge + rand(1, 2.6)), look: h.dir }, prop: x >= 0.62 && x < 0.8 && p.kind !== CHILD ? PT.bucket : 0, secs: rand(8, 16), pace: p.old ? 1.2 : x >= 0.62 && x < 0.8 ? 3 : 1.6 };
      this.hold(p, p.job.prop); this.say(p, works ? 'work' : 'mourn'); return;
    }
    const from = norm(tangent(sub(p.up, o.dir), o.dir)), way = rotate(from, o.dir, rand(-0.5, 0.5)); let rim = Math.max(8, o.radius * 0.5), top = -1e9; // the edge of the wound: the highest ground on the way in
    for (let d = Math.max(6, o.radius * 0.35); d < o.radius * 1.15; d += 1.6) { const g = f.sim.ground(step(o.dir, way, d)); if (g.h + (g.water > 0.3 ? -9 : 0) > top) { top = g.h; rim = d; } }
    if (x < 0.55 && p.kind !== CHILD) { p.job = { act: 'pour', spot: { dir: step(o.dir, way, rim + rand(0.8, 2.6)), look: o.dir }, prop: PT.bucket, secs: rand(3.5, 5), pace: 3.1 }; this.hold(p, PT.bucket); this.say(p, 'work'); }
    else { p.job = { act: p.seed < 0.35 ? 'mourn' : p.seed < 0.72 ? 'peer' : 'kneel', spot: { dir: step(o.dir, way, rim + rand(0.3, 1.3)), look: o.dir }, prop: 0, secs: rand(9, 18), pace: p.old ? 1.2 : 1.9 }; if (p.seed < 0.35) this.say(p, 'mourn'); }
  }

  // ---- The one with the lantern stands among them

  private worship(f: Frame): void {
    const g = f.player, moved = len(sub(g.pos, this.wasPlayer)) / Math.max(1e-3, f.dt); this.wasPlayer = [...g.pos] as Vec3; this.still = moved < (g.grounded ? 0.7 : 1.6) && f.started && f.zoom < 0.5 ? this.still + f.dt : 0; this.high = Math.max(0, len(g.pos) - R - f.sim.ground(g.up).h);
    if (f.omens.some((o) => !isGift(o.kind) && o.power > 0.25 && o.phase !== 'after' && arc(g.pos, o.dir) < o.reach)) { this.riteOff = f.time + 8; return; }
    if (this.rites && f.time > this.rites) { this.rites = 0; this.riteOff = f.time + 26; }
    if (this.still < 1.1 || this.high > 26 || f.time < this.riteOff) return;
    const near = this.list.filter((p) => (p.mode === 'live' || p.mode === 'gawk') && p.on && gap(p.pos, g.pos) < 26 + this.high).sort((a, b) => gap(a.pos, g.pos) - gap(b.pos, g.pos)).slice(0, 11);
    if (near.length < 6 && !this.rites && g.grounded && this.still > 1.8) for (const p of this.list.filter((q) => q.mode === 'live' && q.on && !q.old && gap(q.pos, g.pos) < 58 && !near.includes(q)).sort((a, b) => gap(a.pos, g.pos) - gap(b.pos, g.pos)).slice(0, 14)) { if (near.length > 6) break; if (dry(f.sim, p.up, g.up)) near.push(p); }
    if (near.length < 3) return;
    if (!this.rites) this.rites = f.time + 24; let taken = this.list.filter((p) => p.mode === 'rite').length; if (taken > 9) return;
    for (const p of near) { if (p.kind !== CHILD && p.brave > 0.88) continue; this.set(p, 'rite', taken % 3 === 1 ? 'wave' : 'gasp'); p.job = null; this.hold(p, 0); p.hold = 0.35 + taken * 0.16 + rand(0, 0.5); p.slot = taken++; if (taken > 10) break; } this.say(near[0], 'pray');
  }
  private rite(p: Person, f: Frame): void {
    const g = f.player, eyes = mad(g.pos, g.up, 1.45), d = gap(p.pos, g.pos); p.look = eyes; p.turn = 1; if (p.t < p.hold) { p.goal = null; return; }
    if (!this.rites || d > 62 + this.high) { this.set(p, 'live', d < 9 && p.seed > 0.4 ? 'wave' : 'stand'); p.job = null; p.next = f.time + 2.2; p.goal = null; return; }
    const ahead = norm(tangent(g.heading, g.up)), k = Math.ceil(p.slot / 2), row = k > 3 ? 1 : 0, a = (p.slot % 2 ? 1 : -1) * (0.22 + (row ? k - 3.5 : k) * 0.5), r = 3.0 + row * 1.7 + (p.slot % 3) * 0.6 + (p.kind === CHILD ? -0.5 : 0) + Math.min(5, this.high * 0.3), spot = step(g.up, rotate(ahead, g.up, a), r), away = gap(p.up, spot);
    const down = p.act === 'pray' || p.act === 'kneel'; if (down ? away > 5.5 : away > 0.8) { p.goal = spot; p.pace = away > 4 ? 3.6 * (p.old ? 0.5 : 1) : 1.5; this.act(p, p.seed > 0.7 ? 'cheer' : 'stand'); } else { p.goal = null; if (!down) this.act(p, p.seed < 0.82 ? 'pray' : 'kneel'); if (Math.random() < 0.004) this.say(p, 'pray'); }
  }

  // ---- An ordinary day

  private live(p: Person, f: Frame): void {
    const t = p.town, night = t.asleep; p.turn = 0; p.look = null;
    if (night > 0.5 + 0.4 * p.seed && !(p.job && p.job.prop === -1)) { // evening: some sit round the fire, a few walk about with a torch, the rest go in
      const sits = p.seed * 5.3 % 1; const seat = sits < 0.5 || t.houses[p.home]?.stand < 0.5 ? t.seats.find((s, i) => (i < 6 || i % 2 === p.id % 2) && !p.mates.some((q) => q !== p && q.job?.spot === s)) : undefined;
      if (seat) { p.job = { act: seat.log ? 'perch' : p.seed < 0.3 ? 'warm' : p.seed < 0.42 ? 'talk' : 'sit', spot: seat, prop: -1, secs: 1e9, pace: 1.3 }; this.hold(p, 0); }
      else if (sits < 0.62 && p.kind !== CHILD) { if (!p.job || p.prop !== PT.torch) { p.job = { act: 'stand', spot: { dir: t.free(f.sim, t.dir, 6, 16), look: t.dir }, prop: PT.torch, secs: rand(1, 5), pace: 1 }; this.hold(p, PT.torch); } }
      else if (p.on) { const d = t.doors[p.home]; if (!p.job || p.job.act !== 'stand' || p.job.secs !== 1) { p.job = { act: 'stand', spot: { dir: d.dir, look: t.houses[p.home].dir }, prop: 0, secs: 1, pace: 1.6 }; this.hold(p, 0); } if (gap(p.up, d.dir) < 0.6) { p.on = false; p.job = null; } }
      if (!p.on) return;
    } else if (night < 0.35) { if (!p.on) { if (f.time > p.next && Math.random() < 0.02) { p.on = true; p.job = null; p.up = [...t.doors[p.home].dir]; } return; } if (p.job?.prop === -1) p.job = null; if (p.prop === PT.torch) this.hold(p, 0); }
    if (!p.on) return;
    // the visitor passes by: look up, wave
    const g = f.player, d = gap(p.pos, g.pos), work = f.cast && f.cast.free < 1.5 && arc(p.pos, f.cast.at) < 38, awe = (f.cast && f.cast.free < 1.2 && d < 40) || work, aloft = !g.grounded && d < 48; if (((d < 13 || aloft) && f.started && f.zoom < 0.5) || awe) {
      p.look = mad(g.pos, g.up, 1.4); if (d < 9 && !p.job && f.time > p.next - 1) p.turn = 1;
      if ((awe || (aloft && d < 26 && this.high > 2.5)) && f.time > p.gawk) { p.gawk = f.time + rand(9, 22); if (p.job) p.job.secs = Math.min(p.job.secs, p.jobT); p.goal = null; this.set(p, 'gawk', p.seed < 0.4 ? 'point' : p.seed < 0.62 ? 'gasp' : 'stare'); p.hold = rand(2.2, 4.5); return; }
    }
    if (p.kind === CHILD && night < 0.5 && !p.job) { this.play(p, f); return; }
    if (p.job) { this.errand(p, f); return; }
    if (f.time < p.next) { if (p.act !== 'wave' || p.since > 2.4) this.act(p, 'stand'); return; }
    const x = Math.random(), door = t.doors[p.home], ok = t.houses[p.home]?.stand > 0.9; let j: Job | null = null;
    if (x < 0.3) { const q = p.mates.find((o) => o !== p && o.mode === 'live' && o.on && !o.friend && o.kind !== CHILD && gap(o.pos, p.pos) < 26 && (!o.job || o.job.act === 'stand')); if (q && !p.friend) { const c = t.free(f.sim, t.dir, 2.8, 7.5), e = norm(tangent([rand(-1, 1), rand(-1, 1), rand(-1, 1)], c)), secs = rand(11, 26); p.friend = q; q.friend = p; p.job = { act: 'talk', spot: { dir: step(c, e, 0.46), look: c }, prop: 0, secs, pace: 1.15 }; q.job = { act: 'listen', spot: { dir: step(c, e, -0.46), look: c }, prop: 0, secs, pace: 1.15 }; this.hold(p, 0); this.hold(q, 0); return; } }
    if (x < 0.46 && !p.old) { const w = p.prop === PT.bucket; j = w ? { act: 'stand', spot: ok ? door : t.well, prop: PT.bucket, secs: 2, pace: 1.05 } : { act: 'carry', spot: t.well, prop: PT.bucket, secs: 2.6, pace: 1.25 }; }
    else if (x > 0.84 && !p.old && t.outs.length) { const o = pick(t.outs); j = this.outing(p, { dir: t.free(f.sim, o.dir, 0.3, 2.4), look: o.look }); }
    else if (x < 0.6 && p.kind === MAN && !p.old && t.piles.length) j = { act: 'chop', spot: pick(t.piles), prop: PT.axe, secs: rand(9, 20), pace: 1.25 };
    else if (x < 0.72 && t.pier) j = { act: 'fish', spot: pick(t.pier.spots), prop: PT.rod, secs: rand(24, 50), pace: 1.2 };
    else if (x < 0.8 && p.kind === WOMAN && ok) j = { act: 'sweep', spot: { dir: step(door.dir, norm(tangent(sub(door.look, door.dir), door.dir)), rand(0.4, 1.4)), look: door.look }, prop: PT.broom, secs: rand(9, 18), pace: 1.15 };
    else if (x < 0.9 && t.fields.length) j = { act: 'hoe', spot: pick(t.fields), prop: PT.hoe, secs: rand(14, 28), pace: 1.2 };
    else if (p.old && ok) j = { act: 'sit', spot: t.benches[p.home], prop: 0, secs: rand(18, 40), pace: 0.8 };
    else j = { act: 'stand', spot: { dir: t.free(f.sim, t.dir, 3, 14), look: t.dir }, prop: p.kind === WOMAN && x < 0.96 ? PT.basket : p.old ? PT.cane : 0, secs: rand(2, 6), pace: 1.1 };
    if (j.act === 'fish' && p.mates.some((o) => o !== p && o.job?.spot === j!.spot)) return;
    p.job = j; this.hold(p, j.prop > 0 ? j.prop : 0); if (j.act === 'chop' || j.act === 'hoe') this.say(p, 'work');
  }
  /** Go there, do it for a while, be done. */
  private errand(p: Person, f: Frame): void {
    const j = p.job!, d = gap(p.up, j.spot.dir);
    if (p.jobT === 0 && d > 0.32) { p.goal = j.spot.dir; p.pace = j.pace * (p.old ? 0.75 : 1) * (0.9 + 0.2 * p.seed); this.act(p, j.prop === PT.bucket || j.prop === PT.basket ? 'carry' : 'stand'); if (p.t > 95 && p.mode === 'live') { p.job = null; p.t = 0; } return; }
    p.goal = null; const near = gap(p.pos, f.player.pos) < 9 && (j.act === 'talk' || j.act === 'sit' || j.act === 'stand'); p.look = near ? p.look : mul(j.spot.look, len(p.pos) + (j.act === 'talk' || j.act === 'listen' ? 1.5 * p.size : j.act === 'fish' ? 0 : 0.7)); p.turn = 1; if (j.act === 'talk' || j.act === 'listen') { if (p.friend && p.friend.mode === 'live') p.look = mad(p.friend.pos, p.friend.up, 1.48 * p.friend.size); const speaks = (Math.floor(f.time / 3.1 + p.seed * 0.01) + (j.act === 'talk' ? 0 : 1)) % 2 === 0; this.act(p, speaks ? 'talk' : 'listen'); } else this.act(p, j.act);
    p.jobT += this.span; if (p.jobT > j.secs) { p.jobT = 0; p.job = null; p.t = 0; p.next = f.time + rand(0.4, 2.5); if (p.friend && (j.act === 'talk' || j.act === 'listen')) { p.friend = null; } if (p.prop !== PT.bucket || j.act !== 'carry') this.hold(p, 0); this.act(p, 'stand'); }
  }
  /** Children: one runs, the others are after them. */
  private play(p: Person, f: Frame): void {
    const t = p.town, kids = p.mates.filter((q) => q.kind === CHILD && q.mode === 'live' && q.on), lead = kids[0]; if (kids.length < 2) { if (f.time > p.next) { p.next = f.time + rand(3, 7); p.goal = t.free(f.sim, t.dir, 2, 10); p.pace = 1.3; } this.act(p, 'stand'); return; }
    if (p === lead) { if (!p.goal || gap(p.up, p.goal) < 1.2 || f.time > p.next) { p.goal = t.free(f.sim, t.dir, 3, 13); p.next = f.time + 6; } p.pace = Math.sin(f.time * 0.4 + t.id) > -0.45 ? 3.3 : 0.4; this.act(p, p.pace < 1 ? 'cheer' : 'stand'); if (Math.random() < 0.004) this.say(p, 'play'); }
    else { const d = gap(p.pos, lead.pos); p.goal = d > 1.7 ? step(lead.up, norm(tangent([p.seed - 0.5, 0.3, 0.5 - p.seed], lead.up)), 1) : null; p.pace = d > 6 ? 3.7 : 3.0; if (d < 1.7) p.look = mad(lead.pos, lead.up, 1); this.act(p, d < 2.2 ? 'cheer' : 'stand'); }
  }

  // ------------------------------------------------------------------------------------------------ bodies

  private frameOf(p: Person, b: Float64Array): void { const u = p.up, f = p.fwd, l = cross(u, f); b[0] = l[0]; b[3] = l[1]; b[6] = l[2]; b[1] = u[0]; b[4] = u[1]; b[7] = u[2]; b[2] = f[0]; b[5] = f[1]; b[8] = f[2]; }

  private move(p: Person, f: Frame, dt: number, close: boolean): void {
    if (p.mode === 'air') { this.fly(p, f, dt); return; }
    if (!p.on) return;
    if (p.mode === 'down') { this.lieThere(p, f); }
    let want: Vec3 = [0, 0, 0]; const grip = p.mode === 'swim' ? 1.6 : p.mode === 'flee' ? 5 : 6;
    const calm = p.mode === 'live' || p.mode === 'rite' || p.mode === 'after' || p.mode === 'gawk';
    if (p.goal && p.mode !== 'down') { const d = tangent(sub(calm || p.mode === 'feast' ? p.town.via(p.up, p.goal) : p.goal, p.up), p.up), m = len(d) * R; if (m > 0.12) want = mul(d, (p.pace * Math.min(1, m / 0.6 + 0.15)) / (len(d) || 1)); }
    if (p.friend && p.kind === CHILD && p.mode === 'flee' && p.friend.mode === 'flee') { const q = p.friend, side = cross(q.up, q.fwd), spot = add(q.pos, add(mul(side, 0.52), mul(q.fwd, -0.25))), d = tangent(sub(spot, p.pos), p.up); want = add(q.vel, mul(d, 3.5)); const v = len(want); if (v > 6.5) want = mul(want, 6.5 / v); }
    if ((calm || p.mode === 'feast') && (want[0] || want[1] || want[2])) want = this.ashore(p, f, want, dt); else p.veer = 0;
    if (close && p.mode !== 'down') { // keep out of each other and out of walls
      for (const q of p.mates) { if (q === p || !q.on || q.mode === 'air') continue; const dx = p.pos[0] - q.pos[0], dy = p.pos[1] - q.pos[1], dz = p.pos[2] - q.pos[2], d2 = dx * dx + dy * dy + dz * dz, m = p.friend === q || q.friend === p ? 0.42 : p.mode === 'feast' ? 0.5 : 0.72; if (d2 < m * m && d2 > 1e-6) { const d = Math.sqrt(d2), k = ((m - d) / d) * 4; want[0] += dx * k; want[1] += dy * k; want[2] += dz * k; } }
    }
    if (p.mode !== 'down') {
      const g = f.player; if (gap(p.pos, g.pos) < 0.95 && p.mode !== 'rite') want = add(want, mul(norm(tangent(sub(p.pos, g.pos), p.up)), 1.6));
      if (close && v2(p.vel) > 1) { const c = tangent(sub(f.cam.pos, p.pos), p.up), d = len(c); if (d < 3.4 && d > 0.01 && dot(c, p.vel) > 0 && Math.abs(len(f.cam.pos) - len(p.pos)) < 3.2) { const s = cross(p.up, mul(c, 1 / d)); want = mad(want, s, (dot(p.vel, s) >= 0 ? 1 : -1) * 6 * (1 - d / 3.4)); } } // round the camera, not into it
      for (const t of this.trunks) { const d = gap(p.up, t.dir); if (d < t.r + 1.5) { const out = norm(tangent(sub(p.up, t.dir), p.up)), into = dot(want, out); if (into < 0) { const al = cross(p.up, out), v = len(want), s = dot(want, al) >= 0 ? 1 : -1; want = mul(al, s * v); } want = mad(want, out, Math.max(0, t.r + 0.4 - d) * 4); } }
      const h = p.town.wall(p.up, 0.42);
      if (h) { const x = dot(sub(p.up, h.dir), h.right) * R, z = dot(sub(p.up, h.dir), h.fwd) * R, ex = h.half[0] + 0.42 - Math.abs(x), ez = h.half[1] + 0.42 - Math.abs(z), out = ex < ez ? mul(h.right, Math.sign(x)) : mul(h.fwd, Math.sign(z)), along = ex < ez ? h.fwd : h.right, v = len(want); const into = dot(want, out); if (into < 0) { let s = dot(want, along); if (Math.abs(s) < 0.35 * v) s = (s || p.side) > 0 ? v : -v; want = mul(along, (Math.sign(s) || 1) * Math.max(Math.abs(s), v * 0.8)); } want = add(want, mul(out, Math.min(3, Math.min(ex, ez) * 7))); }
    }
    if (p.lamp > f.time) want = [0, 0, 0]; // whoever holds a lantern stands still
    const pier = p.town.pier; if (calm && pier && p.town.deck(p.up) !== null) { const v = len(want), q = v > 0.05 ? step(p.up, mul(want, 1 / v), 0.45) : p.up; if (p.town.deck(q) === null && f.sim.ground(q).water > 0.35) want = mul(pier.out, dot(want, pier.out)); } // nobody is jostled off the planks
    const k = 1 - Math.exp(-grip * dt); p.vel = tangent([p.vel[0] + (want[0] - p.vel[0]) * k, p.vel[1] + (want[1] - p.vel[1]) * k, p.vel[2] + (want[2] - p.vel[2]) * k], p.up);
    // the ground under the feet: asked now and then, carried on along its slope in between
    const v = len(p.vel); p.up = norm(add(p.up, mul(p.vel, dt / R)));
    if (!close || (this.count + p.id) % (v > 2 ? 2 : 4) === 0 || p.t < 0.05) { const s = f.sim.ground(p.up), deck = p.town.deck(p.up); p.h = deck !== null && deck > s.h ? deck : s.h; p.water = deck !== null && deck > s.h ? 0 : s.water; p.n = deck !== null && deck > s.h ? p.up : s.normal; if (dot(p.n, p.up) < 0.35) p.n = norm(add(p.n, p.up)); }
    else p.h -= (dot(p.n, p.vel) / Math.max(0.35, dot(p.n, p.up))) * dt;
    const now = len(p.pos) - R, float = p.mode === 'swim' ? p.h + p.water - (p.kind === CHILD ? 0.86 : 1.34) * p.size + 0.05 * Math.sin(p.clock * 1.9 + p.seed * 9) : p.h, ease = 1 - Math.exp(-(Math.abs(float - now) > 0.6 ? 7 : 22) * dt); p.pos = mul(p.up, R + now + (float - now) * ease);
    // which way to face
    let face: Vec3 | null = v > 0.25 && !(p.mode === 'alarm') && p.mode !== 'feast' ? p.vel : null; if (!face && p.look && p.turn) face = tangent(sub(p.look, p.pos), p.up); if (p.mode === 'feast' && p.look) face = p.act === 'dance' || v < 0.4 ? tangent(sub(p.look, p.pos), p.up) : p.vel;
    let w = 0; if (face && len(face) > 1e-3) { const a = norm(face), l = cross(p.up, p.fwd), an = Math.atan2(dot(a, l), dot(a, p.fwd)); w = clamp(an * (p.mode === 'alarm' ? 9 : 7), -9, 9); if (Math.abs(an) < 0.25 && v < 0.2) w *= 0.5; p.fwd = rotate(p.fwd, p.up, w * dt); } p.fwd = norm(tangent(p.fwd, p.up)); p.lead = w;
  }

  /** Nobody walks into deep water: along the shore until the way is dry again, and if that takes too long, something else to do. */
  private ashore(p: Person, f: Frame, want: Vec3, dt: number): Vec3 {
    const v = len(want), t = p.town, most = Math.max(0.28, p.water - 0.05), wet = (a: number): boolean => { const q = step(p.up, a ? rotate(mul(want, 1 / v), p.up, a) : mul(want, 1 / v), 1.7); return t.deck(q) === null && f.sim.ground(q).water > most; }; // from where one stands only towards the shallows
    if ((this.count + p.id) % 7 === 0) { const s = p.veer ? Math.sign(p.veer) : p.side; p.veer = wet(0) ? [0.6, 1.1, 1.6, -0.6, -1.1, -1.6, 2.3, -2.3].map((a) => a * s).find((a) => !wet(a)) ?? 3.1 : 0; }
    if (!p.veer) { p.stuck = Math.max(0, p.stuck - dt * 0.5); return want; } p.stuck += dt; if (p.stuck > 9 && p.mode === 'live') { p.stuck = 0; p.job = null; p.goal = null; p.jobT = 0; p.next = f.time + 1; if (p.friend) { p.friend.friend = null; p.friend = null; } this.hold(p, 0); return [0, 0, 0]; }
    return rotate(want, p.up, p.veer);
  }

  /** In the air: pull, weight, drag, spin; bounce, roll, stop. */
  private fly(p: Person, f: Frame, dt: number): void {
    const r = len(p.pos), go = ride(f, p.pos, p.vel, p.grip, dt, p.much); p.vel = go.vel; p.pos = mad(p.pos, p.vel, dt); p.up = norm(p.pos);
    const s = f.sim.ground(p.up), rest = 0.34 * p.size, floor = R + s.h + rest; p.water = s.water; const inAir = r > floor + 0.4;
    if (s.water > 0.9 && len(p.pos) < R + s.h + s.water + 0.1) { this.bus.emit('splash', { pos: [...p.pos] as Vec3, size: 0.9 }); p.vel = tangent(mul(p.vel, 0.35), p.up); this.fwdFrom(p); this.set(p, 'swim', 'tread'); p.upright = 0; p.wet = 1; return; }
    if (len(p.pos) < floor) {
      p.pos = mul(p.up, floor); const vn = dot(p.vel, p.up); let vt = tangent(p.vel, p.up); const hard = Math.max(0, -vn); vt = mul(vt, Math.exp(-dt * 2.2) * (hard > 2 ? 0.72 : 1)); p.vel = mad(vt, p.up, hard > 3 ? hard * 0.32 : 0); const v = len(vt); p.dust = Math.min(1, p.dust + 0.25 * Math.min(1, hard / 6) + dt * 0.5); if (v > 0.4) { p.axis = norm(add(mul(p.axis, 0.6), mul(cross(p.up, mul(vt, 1 / v)), 1))); p.rate = v / 0.42; } if (hard > 2.5) this.dust?.thud(mad(p.pos, p.up, -rest), p.up, hard); else if (v > 2 && Math.random() < dt * 14) this.dust?.puff(mad(p.pos, p.up, -rest * 0.6), mul(p.vel, 0.3), 0.3, 0.35);
      if (v < 1.5 && hard < 3 && go.pull < 5) { p.vel = [0, 0, 0]; this.fwdFrom(p); this.set(p, 'down', p.seed < 0.5 ? 'lie' : 'prone'); p.upright = 0; p.pos = mul(p.up, R + s.h); p.h = s.h; p.n = s.normal; return; }
    } else if (inAir) p.rate += (5.5 - p.rate) * dt * 0.4;
    for (let c = 0; c < 3; c++) { const q = rotate([p.basis[c], p.basis[c + 3], p.basis[c + 6]], p.axis, p.rate * dt); p.basis[c] = q[0]; p.basis[c + 3] = q[1]; p.basis[c + 6] = q[2]; }
    this.square(p.basis);
  }
  private fwdFrom(p: Person): void { const u: Vec3 = [p.basis[1], p.basis[4], p.basis[7]], back = p.basis[2] * p.up[0] + p.basis[5] * p.up[1] + p.basis[8] * p.up[2] > 0; let h = tangent(mul(u, back ? -1 : 1), p.up); if (len(h) < 0.1) h = tangent([p.basis[2], p.basis[5], p.basis[8]], p.up); p.fwd = norm(h); p.seed = back ? (p.seed % 0.5) : 0.5 + (p.seed % 0.5); }
  private square(b: Float64Array): void { let u: Vec3 = [b[1], b[4], b[7]], z: Vec3 = [b[2], b[5], b[8]]; u = norm(u); z = norm(tangent(z, u)); const x = cross(u, z); b[0] = x[0]; b[3] = x[1]; b[6] = x[2]; b[1] = u[0]; b[4] = u[1]; b[7] = u[2]; b[2] = z[0]; b[5] = z[1]; b[8] = z[2]; }
  private lieThere(p: Person, f: Frame): void {
    const pull = pullAt(f.omens, mad(p.pos, p.up, 0.4)); if (f.time > p.flat && len(pull) > 9 && dot(pull, p.up) > 3.5) { p.much = p.flat > 0 ? 0.3 : p.much; this.launch(p, pull, f); return; }
    if ((p.act === 'lie' || p.act === 'prone') && p.since > p.stunned * 0.7) this.act(p, 'daze'); else if (p.act === 'daze' && p.since > p.stunned) this.act(p, 'getup'); else if (p.act === 'getup' && p.since > 0.9) { const om = this.omen(p, f); this.set(p, om && om.o.phase !== 'after' && !isGift(om.o.kind) ? 'flee' : 'after', 'stand'); p.tripAt = 99; p.next = 0; }
  }

  /** Some way off every other frame only carries the last pose along. */
  private slide(p: Person): void { const x = p.pos[0] - p.shown[0], y = p.pos[1] - p.shown[1], z = p.pos[2] - p.shown[2]; this.figs.shift(p.row, BONES, x, y, z); p.shown[0] = p.pos[0]; p.shown[1] = p.pos[1]; p.shown[2] = p.pos[2]; p.x += x; p.y += y; p.z += z; }
  /** Ease into the pose, find feet and hands, write the bones. */
  private show(p: Person, f: Frame, dt: number, close: boolean): void {
    p.x = p.pos[0] + p.up[0] * 0.8; p.y = p.pos[1] + p.up[1] * 0.8; p.z = p.pos[2] + p.up[2] * 0.8; if (!p.on) return;
    const g = p.g, t = p.hands, flying = p.mode === 'air', l = cross(p.up, p.fwd); perform(p, g, T, t);
    const nu = Math.max(0.3, dot(p.n, p.up)); t.slopeX = flying ? 0 : -dot(p.n, l) / nu; t.slopeZ = flying ? 0 : -dot(p.n, p.fwd) / nu;
    const v = len(p.vel) / p.size, vx = v > 0.02 ? dot(p.vel, l) / (v * p.size) : 0, vz = v > 0.02 ? dot(p.vel, p.fwd) / (v * p.size) : 1;
    const was = p.phase; if (!flying) walk(p, g, T, t, p.mode === 'down' || p.mode === 'swim' ? 0 : v, vx, vz, p.lead, dt);
    if (close && v > 2.4 && !flying && p.water < 0.05 && Math.floor(was * 2) !== Math.floor(p.phase * 2)) this.dust?.puff(mad(p.pos, p.fwd, -0.1), add(mul(p.vel, 0.16), mul(p.up, 0.4)), 0.13 + 0.02 * v, 0.17 + 0.04 * v); // running feet
    // eyes lead, head follows, shoulders a little
    let yaw = 0, pitch = 0; if (p.look && !flying && p.act !== 'cower' && p.act !== 'daze' && p.mode !== 'down') { const e = sub(p.look, mad(p.pos, p.up, 1.5 * p.size)), d = norm(e), z = dot(d, p.fwd), x = dot(d, l); yaw = Math.atan2(x, z); pitch = -Math.asin(clamp(dot(d, p.up), -1, 1)); if (Math.abs(yaw) > 2) { yaw = 0; pitch *= 0.3; } yaw = clamp(yaw, -1.2, 1.2); pitch = clamp(pitch, -1.05, 0.7); } else if (p.mode === 'live' && !flying) { yaw = 0.5 * Math.sin(p.clock * 0.31 + p.seed * 40) * smooth(0.2, 0.8, Math.sin(p.clock * 0.47 + p.seed * 9)); }
    if (p.mode === 'flee' && Math.sin(p.clock * 1.7 + p.seed * 30) > 0.72) yaw = 1.15 * p.side; const hk = 1 - Math.exp(-(p.mode === 'alarm' ? 12 : 6) * dt); p.yaw += (yaw - p.yaw) * hk; p.pitch += (pitch - p.pitch) * hk; T[P.ny] += p.yaw * 0.8; T[P.cy] += p.yaw * 0.16; T[P.sy] += p.yaw * 0.08; T[P.nx] += p.pitch * 0.85; T[P.cx] += Math.min(0, p.pitch) * 0.14;
    const rate = RATE[p.act] ?? 8, k = 1 - Math.exp(-rate * dt), q = p.q; for (let i = 0; i < P.len; i++) q[i] += (T[i] - q[i]) * k; if (v > 1 && !flying && q[P.free] < 0.3) { q[P.hy] = T[P.hy]; for (const a of [P.aL, P.aR]) { q[a] += (T[a] - q[a]) * 0.6; } }
    if (!flying) { // from any position of the body back to upright
      this.frameOf(p, B0); if (p.upright < 1) { p.upright = Math.min(1, p.upright + dt * 3.2); const e = 1 - Math.exp(-9 * dt - p.upright * 0.25); for (let i = 0; i < 9; i++) p.basis[i] += (B0[i] - p.basis[i]) * e; this.square(p.basis); if (p.upright >= 1) p.basis.set(B0); } else p.basis.set(B0);
    }
    if (p.prop === PT.torch) { q[P.aR] += (0.42 - q[P.aR]) * k; q[P.aR + 1] = 0.3; q[P.aR + 3] = 1.35; q[P.aR + 4] = -0.12; } // the forearm level, the torch upright
    if (p.prop === PT.cane && q[P.free] < 0.3) { const w = 0.1 * Math.sin(p.phase * 6.283) * Math.min(1, v * 2); q[P.aR] += (0.24 + w - q[P.aR]) * k; q[P.aR + 1] = 0.16; q[P.aR + 3] = 0.72; q[P.aR + 4] = 0.6 - w; } // leaning on the stick
    this.reach(p, f, t);
    for (let c = 0; c < 8; c++) { const an = (c / 8) * 6.283, back = -(vx * Math.sin(an) + vz * Math.cos(an)) * Math.min(1, v * 0.09); t.sway[c] += ((flying ? 0.5 + 0.35 * Math.sin(p.clock * 9 + c * 1.9) : 0.03 * Math.sin(p.clock * 1.6 + c) + Math.max(0, back) * 0.34) - t.sway[c]) * (1 - Math.exp(-7 * dt)); }
    solve(g, q, t); const at: Vec3 = flying ? mad(p.pos, [p.basis[1], p.basis[4], p.basis[7]], -0.95 * p.size) : p.pos, D = this.figs.data, L = (p.row * WIDE + LOOK) * 4; emit(D, p.row * WIDE * 4, g, p.basis, at, p.size); p.shown[0] = p.pos[0]; p.shown[1] = p.pos[1]; p.shown[2] = p.pos[2];
    // face: brows, mouth, blinking; dust, wet, torch
    const fear = p.mode === 'alarm' || p.mode === 'flee' || p.mode === 'air' || p.mode === 'swim' || p.act === 'cower' ? 1 : 0, joy = p.lamp > 0 ? 0.7 : p.mode === 'feast' || p.act === 'cheer' || p.act === 'wave' ? 1 : p.mode === 'after' || p.mode === 'down' ? -0.6 : p.kind === CHILD ? 0.5 : 0.3; p.blink -= dt; if (p.blink < -0.13) p.blink = rand(1.6, 5); D[L + 20] = clamp(p.yaw * 0.6, -0.8, 0.8); D[L + 21] = clamp(-p.pitch * 0.7, -0.8, 0.8); D[L + 22] += ((fear ? -1 : joy) - D[L + 22]) * hk; D[L + 23] += ((fear ? 0.72 + 0.28 * Math.sin(p.clock * 5 + p.seed * 9) : p.act === 'talk' ? 0.35 + 0.35 * Math.sin(p.clock * 11) : p.act === 'cheer' ? 0.7 : 0) - D[L + 23]) * hk; D[L + 26] = p.blink < 0 || p.act === 'lie' || p.act === 'prone' ? 1 : 0; D[L + 27] = 0.85 + 0.15 * Math.sin(p.clock * 17 + p.seed * 9);
    p.dust = Math.max(0, p.dust - dt * 0.02); p.wet = p.mode === 'swim' ? 1 : Math.max(0, p.wet - dt * 0.03); D[L + 7] = p.wet; D[L + 31] = p.dust; D[L + 19] = v < 0.12 && !flying ? 0.55 : 0; this.figs.touch(p.row);
    if (p.prop === PT.torch) { const e = p.row * WIDE * 4 + B.handR * 12, k = this.tip(p, D, e); this.torch(k, 1, p.seed); f.lights.push({ pos: mad(k, p.up, 0.2), color: mul([1.0, 0.46, 0.15], 2.6 * D[L + 27]), radius: 9 }); }
  }

  /** The burning end of a torch, from the bones of the hand that holds it. */
  private tip(p: Person, D: Float32Array, e: number): Vec3 { const g = p.g, L = g.up + g.fore + 0.062 * g.arm, S = Math.sin(TILT), C = Math.cos(TILT), x = -(g.shoulder[0] + S * L), y = g.shoulder[1] - C * L, z = g.shoulder[2] + 0.36; return [0, 1, 2].map((r) => D[e + r * 4] * x + D[e + r * 4 + 1] * y + D[e + r * 4 + 2] * z + D[e + r * 4 + 3]) as Vec3; }
  /** Hands that have a goal: a finger at the sky, another hand. */
  private reach(p: Person, f: Frame, t: Targets): void {
    const inv = 1 / p.size, b = p.basis, local = (w: Vec3, o: number, k: number): void => { const d = sub(w, p.pos); t.hand[o] = (d[0] * b[0] + d[1] * b[3] + d[2] * b[6]) * inv; t.hand[o + 1] = (d[0] * b[1] + d[1] * b[4] + d[2] * b[7]) * inv; t.hand[o + 2] = (d[0] * b[2] + d[1] * b[5] + d[2] * b[8]) * inv; t.hand[o + 3] = k; };
    if (p.act === 'point' && p.look) { const g = p.g, sh: Vec3 = add(p.pos, add(mul(p.up, g.shoulder[1] * p.size), mul(cross(p.up, p.fwd), -g.shoulder[0] * p.size))), d = norm(sub(p.look, sh)); local(mad(sh, d, (g.up + g.fore) * p.size * 0.97), 4, smooth(0, 0.25, p.since)); }
    const kid = p.kind === CHILD && p.friend && p.mode === 'flee' ? p.friend : null; if (kid && kid.mode === 'flee' && gap(kid.pos, p.pos) < 1.3) { const m = this.between(p, kid); local(m, 4, 1); } else if (p.kind !== CHILD && p.mode === 'flee') { const c = p.mates.find((q) => q.friend === p && q.kind === CHILD && q.mode === 'flee'); if (c && gap(c.pos, p.pos) < 1.3) local(this.between(p, c), 0, 1); }
    if (p.lamp > 0 && p.act === 'stare' && f.time > p.lamp) { const q = this.beside(p, f); if (q && this.beside(q, f) === p) local(this.between(p, q), dot(sub(q.pos, p.pos), cross(p.up, p.fwd)) > 0 ? 0 : 4, smooth(0.2, 1.1, p.since)); } // two who look after their lanterns take each other's hand
    if (p.act === 'dance' && p.slot >= 0) { let l: Person | null = null, r: Person | null = null; const left = cross(p.up, p.fwd); for (const q of p.mates) { if (q === p || q.act !== 'dance') continue; const d = sub(q.pos, p.pos), m = len(d); if (m > 2.1) continue; if (dot(d, left) > 0) { if (!l || m < gap(l.pos, p.pos)) l = q; } else if (!r || m < gap(r.pos, p.pos)) r = q; } const swing = 0.05 * Math.sin(f.time * 5) + 0.52 * smooth(0, 0.85, Math.sin(f.time * 1.15)) - 0.02; if (l) local(mad(this.between(p, l), p.up, swing), 0, smooth(0, 0.6, p.since)); if (r) local(mad(this.between(p, r), p.up, swing), 4, smooth(0, 0.6, p.since)); }
  }
  private beside(p: Person, f: Frame): Person | null { let b: Person | null = null, m = 1.35; for (const q of p.mates) if (q !== p && q.lamp > 0 && q.act === 'stare' && f.time > q.lamp) { const d = gap(q.pos, p.pos); if (d < m) { m = d; b = q; } } return b; }
  private between(a: Person, b: Person): Vec3 { const h = (q: Person): Vec3 => mad(q.pos, q.up, (q.kind === CHILD ? 0.72 : 0.98) * q.size); return mul(add(h(a), h(b)), 0.5); }
}
