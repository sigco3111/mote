/**
 * The explorer's body as physics: walking on a sphere, jumping, flying and hovering on the boots from the grass
 * to orbit, swimming, going to a place by himself. No drawing and no camera in here. "Up" is always away from the planet's centre, so
 * poles and laps are nothing special.
 *
 * Two rules. What the visitor asks for is a speed, not a force: he moves at once, stops at once, and let go in the air he stays where
 * he is for as long as you like. And this is his own place: nothing throws him. He leans into the wind, gives a step or two,
 * and stands; a wave lifts him onto its back, a mountain growing underneath takes him along.
 */
import { AIR_TOP, type Bus, GRAVITY, type Ground, type Omen, type PlayerInfo, R, type Sim } from '../contracts';
import { add, clamp, cross, dot, len, mad, mix3, mul, norm, rotate, sub, tangent, type Vec3 } from '../math';
import { damp, qid, type Quat, ramp, sat } from './quat';

/** ('tumble' is history: nothing throws the explorer any more. The name stays until the last reader has dropped it.) */
export type Mode = 'ground' | 'air' | 'swim' | 'tumble';
export type Surface = 'grass' | 'rock' | 'sand' | 'snow' | 'water';
type Collide = (pos: Vec3, radius: number) => Vec3;

export const WALK = 2.7, RUN = 8.4, SWIM = 2.6, SWIM_FAST = 5, CRUISE = 9, FAST = 3;
const JUMP = 5.9, FLOAT = 1.3, V_MAX = 90;
const HOLD = 0.2; // s: Space held longer than this is no longer a jump, the boots take over without a break
const AHEAD = [0.2, 0.45, 0.8, 1.25, 1.8]; // s: how far ahead the boots look for hills

/** What the player wants this frame, already turned into world directions by the camera. */
export interface Intent {
  wish: Vec3; // tangent, length 0..1
  fwd: Vec3; // camera heading, unit tangent
  pitch: number; // camera pitch against the horizon, rad
  run: boolean;
  jump: boolean; // held
  dive: boolean; // held: down, in the air and in the water
  face: Vec3 | null; // a point to turn to: the place a power works on
  reach: number; // 1 at the shoulder, more from further away: seen small, he has to move faster to move at all
}

/** On his way to a place by himself. */
interface Trip { to: Vec3; fly: boolean; hurry: number; from: number; best: number; idle: number }

/** Gravity fades with the square of the distance, like the real thing. */
export const gravityAt = (r: number): number => GRAVITY * (R / r) ** 2;
export const airAt = (altitude: number): number => (altitude > 260 ? 0 : Math.exp(-Math.max(0, altitude) / 52) * ramp(230, 150, altitude));
const arc = (a: Vec3, b: Vec3): number => R * Math.acos(clamp(dot(a, b), -1, 1));
const NONE: Vec3 = [0, 0, 0];

export class Body {
  readonly info: PlayerInfo;
  mode: Mode = 'ground';
  ground: Ground = { h: 0, water: 0, normal: [0, 1, 0] };
  /** Feet above whatever is below them (ground or water), m. */
  clearance = 0;
  /** Water above the feet, m. */
  depth = 0;
  altitude = 0;
  speed = 0; // along the ground
  climb = 0; // radial speed
  thrust = 0; // jets, 0..1, smoothed
  thrustDir: Vec3 = [0, 1, 0];
  heat = 0; // re-entry glow
  airTime = 0;
  slide = 0; // 0..1 on slopes too steep to stand on
  turn = 0; // rad/s, signed about up
  skid = 0;
  diving = false;
  wet = 0; // cloth still dripping, 0..1
  wetLine = 0; // how high up the body the water reached, m
  accel: Vec3 = [0, 0, 0]; // smoothed, for leaning
  landed = 0; // speed of the last touch-down, consumed by the animation
  jumped = false; // set for one frame, consumed by the animation

  // ---- for the animation (animate.ts)
  /** The boots carry him: hovering, gliding or letting him down. */
  aloft = false;
  /** 0..1: in the air, nothing asked, nothing moving. */
  hover = 0;
  /** 0..1: in the air and losing speed because the keys were let go or reversed. */
  brake = 0;
  /** 0..1: leaning into a wind that would throw anybody else, and where it comes from (unit, along the ground). */
  brace = 0;
  braceFrom: Vec3 = [1, 0, 0];
  /** He gives way at this speed while bracing, m/s. Not part of info.vel: the boots slide, they do not walk. */
  shove: Vec3 = [0, 0, 0];
  /** Rad, + = left side down: how far a turn in flight tips him over. */
  bank = 0;
  /** The land itself may rise or sink under the boots: its speed here (m/s), and how far the footing is ahead of the read-out (m). */
  heave = 0;
  footing = 0;
  /** The boots are never quite steady: how far above his true height he hangs just now, m. Part of info.pos; the camera takes it out. */
  bob = 0;
  // Left over from the days when he could be knocked down.
  readonly rise: number = 1;
  readonly spin: Quat = qid();
  thrown = 0;

  private down = false; // the boots are letting him down by themselves; Space holds him
  private ride = false; // a flood came to him: he stands on it until it has gone
  private level = 0; // radius to keep while nothing is asked, 0 = not yet decided
  private over = 0; // s left of a hop over something solid
  private push = 0; // s that up or down has been asked of the boots: they begin softly, so a short touch is a small step
  private trip: Trip | null = null;
  private jumpWas = false;
  private buffer = 9;
  private held = 0;
  private free = false; // Space was released since take-off: the next press lights the boots at once
  private coast = 0; // speed at the moment the keys were let go
  private tide = 0; // m/s, how fast water rises at the spot where he stands
  private given = 0; // m given way so far
  private stuck = 0; // s of walking without getting anywhere
  private along = 0; // which way round a wall
  private wall: Vec3 | null = null;
  private floor = 0; // radius of the ground where the body stands, as read last time
  private clock = 0;
  private wasVel: Vec3 = [0, 0, 0];

  constructor(private bus: Bus, dir: Vec3, heading: Vec3) {
    const up = norm(dir);
    this.info = { pos: mul(up, R), vel: [0, 0, 0], up, heading: norm(tangent(heading, up)), grounded: true, swimming: false, flying: false };
  }

  place(dir: Vec3, heading: Vec3 | undefined, sim: Sim | null): void {
    const p = this.info, up = norm(dir);
    let h = tangent(heading ?? p.heading, up);
    if (len(h) < 1e-3) h = tangent(Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], up);
    p.up = up; p.heading = norm(h); p.vel = [0, 0, 0];
    this.accel = [0, 0, 0]; this.wasVel = [0, 0, 0]; this.shove = [0, 0, 0];
    this.thrust = this.heat = this.airTime = this.slide = this.turn = this.skid = this.hover = this.brake = this.brace = this.bank = 0;
    this.heave = this.footing = this.floor = this.bob = this.level = this.over = this.push = this.given = this.tide = this.stuck = this.landed = this.wet = 0;
    this.mode = 'ground'; this.jumped = this.diving = this.aloft = this.down = this.ride = false; this.trip = this.wall = null;
    p.pos = mul(up, R);
    if (sim) this.settle(sim);
  }

  /** Stand on the ground, or float if there is deep water. */
  private settle(sim: Sim): void {
    const p = this.info, g = (this.ground = sim.ground(p.up)), swim = g.water > FLOAT;
    p.pos = mul(p.up, R + g.h + (swim ? g.water - FLOAT : 0));
    this.mode = swim ? 'swim' : 'ground';
    p.grounded = !swim; p.swimming = swim; p.flying = false;
    this.depth = Math.min(g.water, FLOAT); this.clearance = 0; this.altitude = len(p.pos) - R;
  }

  update(dt: number, it: Intent, sim: Sim, collide: Collide, omens: Omen[] = []): void {
    const p = this.info, n = Math.max(1, Math.ceil(dt / 0.0125)), h = dt / n;
    this.clock += dt;
    p.pos = mad(p.pos, p.up, -this.bob); this.bob = 0;
    this.jumped = false;
    if (it.jump && !this.jumpWas) { this.buffer = 0; this.held = 0; }
    if (!it.jump) this.free = true;
    this.jumpWas = it.jump;
    this.bear(dt, sim, omens);
    it = this.journey(dt, it, sim);
    for (let i = 0; i < n; i++) {
      this.buffer += h; this.held += it.jump ? h : 0;
      if (this.mode === 'swim') this.swim(h, it, sim, collide);
      else if (this.mode === 'air') this.fly(h, it, sim, collide);
      else this.walk(h, it, sim, collide);
    }
    const v = p.vel;
    this.altitude = len(p.pos) - R;
    this.climb = dot(v, p.up);
    this.speed = len(tangent(v, p.up));
    p.grounded = this.mode === 'ground'; p.swimming = this.mode === 'swim'; p.flying = this.thrust > 0.3;
    const a = mul(sub(v, this.wasVel), 1 / Math.max(dt, 1e-4)), k = 1 - Math.exp(-14 * dt), all = len(v);
    this.wasVel = [...v];
    this.accel = mix3(this.accel, len(a) > 60 ? mul(a, 60 / len(a)) : a, k);
    // How the flight looks, for the figure.
    const w = len(it.wish), asked = w > 0.05 || it.jump || it.dive || this.trip !== null, fly = this.mode === 'air' && this.aloft;
    const back = w > 0.05 && dot(v, it.wish) < -0.15 * all * w;
    this.hover = damp(this.hover, fly && !asked && !this.down && all < 1.4 ? 1 : 0, asked ? 14 : 5, dt);
    this.brake = damp(this.brake, fly && (!asked || back) ? ramp(2.5, 11, all) : 0, 16, dt);
    this.bank = damp(this.bank, fly ? clamp(this.turn * this.speed * 0.016, -0.75, 0.75) : 0, 5, dt);
    this.bob = this.hover * (0.028 * Math.sin(this.clock * 2.6) + 0.014 * Math.sin(this.clock * 4.3 + 1));
    p.pos = mad(p.pos, p.up, this.bob);
    const soaked = this.depth > 0.12 || this.mode === 'swim';
    if (soaked) { this.wet = Math.min(1, this.wet + dt * 6); this.wetLine = Math.max(this.wetLine, this.depth); }
    else { this.wet = Math.max(0, this.wet - dt / 26); if (this.wet === 0) this.wetLine = 0; }
  }

  // ---------------------------------------------------------------- standing firm
  /** Everything mighty that pulls or pushes here. Others are swept away by it; he leans against it and gives way two metres at most. */
  private bear(dt: number, sim: Sim, omens: Omen[]): void {
    const p = this.info, up = p.up, chest = mad(p.pos, up, 1), b = sim.blast;
    let wind: Vec3 = [0, 0, 0];
    for (const o of omens) if (o.kind !== 'meteor' && o.pull && o.power > 0) wind = add(wind, o.pull(chest));
    wind = tangent(wind, up);
    if (b && b.power > 0) {
      const d = arc(up, b.dir), x = (b.front - d) / 11, away = tangent(mul(b.dir, -1), up);
      if (d > 0.5) wind = mad(wind, norm(away), 70 * b.power * Math.exp(-x * x) * Math.exp(-Math.max(0, this.altitude - 20) / 90));
    }
    this.gust(wind, dt);
  }
  private gust(wind: Vec3, dt: number): void {
    const l = len(wind), s = sat(l / 24);
    this.brace = damp(this.brace, s, s > this.brace ? 24 : 1.6, dt);
    if (l > 1) { const from = mul(wind, -1 / l); this.braceFrom = norm(this.brace < 0.1 ? from : mad(this.braceFrom, from, dt * 16)); }
    this.shove = mul(this.shove, Math.exp(-dt / 0.3));
    if (l > 2) this.shove = mad(this.shove, wind, 0.5 * dt * (1 - sat(this.given / 1.4)));
    else this.given = Math.max(0, this.given - 0.7 * dt);
    const v = len(this.shove);
    if (v > 3.6) this.shove = mul(this.shove, 3.6 / v);
    if (v < 0.01) this.shove = [0, 0, 0];
    this.given += Math.min(v, 3.6) * dt;
  }
  /** Test hook: a gust along `away`; power 0..1. */
  throw(away: Vec3, power: number): void {
    const t = tangent(away, this.info.up), l = len(t) || 1;
    this.gust(mul(t, (70 * power) / l), 0.1);
  }

  // ---------------------------------------------------------------- going somewhere by himself
  /** Go to that place: on foot if it is near and dry, else through the air. Any key of the visitor's ends it. hurry > 1: seen from far away. */
  go(to: Vec3, sim: Sim, hurry = 1): void {
    const p = this.info, dir = norm(to), d = arc(p.up, dir), way = tangent(dir, p.up);
    if (d < 0.8) return;
    let walk = d < 60 && hurry < 1.5 && (this.mode === 'ground' || (this.mode === 'air' && !this.aloft)), last = this.ground.h;
    if (walk) {
      const t = norm(way);
      for (let s = 2.5; walk && s <= d + 1; s += 2.5) { const g = sim.ground(mad(p.up, t, s / R)); if (g.water > 0.9 || Math.abs(g.h - last) > 2.6) walk = false; last = g.h; }
    }
    this.trip = { to: dir, fly: !walk, hurry, from: d, best: d, idle: 0 };
  }
  /** Where he is going by himself, or null. */
  get bound(): Vec3 | null { return this.trip?.to ?? null; }
  stay(): void { if (this.trip) { this.trip = null; this.level = 0; } }

  private journey(dt: number, it: Intent, sim: Sim): Intent {
    const t = this.trip, p = this.info;
    if (!t) return it;
    if (len(it.wish) > 0.1 || it.jump || it.dive) { this.stay(); return it; }
    const d = arc(p.up, t.to), way = tangent(t.to, p.up), to = len(way) > 1e-6 ? norm(way) : p.heading;
    if (d < t.best - 0.05) { t.best = d; t.idle = 0; } else t.idle += dt;
    if (d < 0.7 || t.idle > 4) { this.trip = null; this.level = 0; if (this.aloft && this.ground.water < FLOAT) this.down = true; return it; } // on land he is set down; over the sea he stays in the air above it
    if (!t.fly) {
      if (t.idle > 0.7 || this.mode === 'swim') t.fly = true;
      else return { ...it, wish: mul(to, clamp(d * 0.8, 0.45, 1)), run: d > 4, fwd: to, pitch: 0 };
    }
    if (!this.aloft) { this.lightUp(false); p.vel = mad(p.vel, p.up, Math.max(0, 4 - dot(p.vel, p.up))); this.airTime = Math.max(this.airTime, 0.2); }
    void sim;
    return { ...it, wish: NONE, fwd: to };
  }

  // ---------------------------------------------------------------- ground
  private walk(dt: number, it: Intent, sim: Sim, collide: Collide): void {
    const p = this.info;
    let g = sim.ground(p.up);
    const n = g.normal, cosS = clamp(dot(n, p.up), 0, 1), grav = gravityAt(len(p.pos));
    // The sea comes to him: he does not go under, the boots lift him onto it.
    this.tide = damp(this.tide, Math.max(0, g.water - this.depth) / dt, 9, dt);
    if (g.water > 0.45 && this.tide > 0.7) { this.lightUp(true); this.ride = true; this.airTime = 0.4; return; }

    const w = Math.min(1, len(it.wish));
    this.slide = damp(this.slide, g.water > 0.6 ? 0 : ramp(0.56, 0.42, cosS), 9, dt);
    const wade = 1 - 0.55 * sat(g.water / FLOAT);
    let dir = w > 0.02 ? mul(it.wish, 1 / w) : p.heading;
    if (this.wall && w > 0.3) { // head-on against something solid: walk round it, on the side that is a little nearer
      const side = cross(this.wall, p.up), lean = dot(dir, side);
      if (dot(dir, this.wall) < -0.8) { if (!this.along) this.along = lean < 0 ? -1 : 1; dir = norm(mad(mul(side, this.along), dir, 0.35)); }
    } else if (!this.wall) this.along = 0;
    const uphill = norm(mad(dir, n, -dot(dir, n))), grade = dot(uphill, p.up); // + = uphill
    let top = (it.run ? RUN : WALK) * it.reach * wade * (grade > 0 ? 1 - 0.6 * grade : 1 - 0.18 * grade);
    if (w > 0 && w < 1) top *= w; // an analogue stick covers everything between a stroll and a run
    const flat = tangent(p.vel, p.up), v = len(flat), back = v > 3.6 && w > 0.1 && dot(flat, dir) < -0.25 * v;
    this.skid = damp(this.skid, back ? 1 : 0, back ? 16 : 7, dt);
    const grip = 1 - 0.93 * this.slide;
    let next: Vec3;
    if (w > 0.02) { // full speed within 0.15 s; only a sharp turn at a run is a touch heavier
      this.coast = 0;
      next = mix3(flat, mul(dir, top), 1 - Math.exp((-dt * grip) / (v > 4 && dot(flat, dir) < 0.5 * v ? 0.1 : 0.06)));
    } else { // standing still again 0.12 s after the key, whatever the speed was
      if (!this.coast) this.coast = Math.max(v, 1.5);
      const less = (this.coast / 0.115) * grip * dt;
      next = v > less ? mul(flat, 1 - less / v) : [0, 0, 0];
    }
    if (this.slide > 0.02) { // gravity wins: down the fall line, with some steering
      const fall = tangent(mad(mul(p.up, -1), n, cosS), p.up);
      next = mad(mad(next, fall, grav * 1.05 * this.slide * dt), flat, -0.35 * this.slide * dt);
    }
    p.vel = next;

    // Turning: at once at a walk, wider at a run. With a power in his hands he faces the place it works on.
    const speed = len(p.vel), at = it.face ? tangent(sub(it.face, p.pos), p.up) : null;
    let aim: Vec3 | null = null;
    if (at && len(at) > 0.6 && speed < 4.5) aim = norm(at);
    else if (w > 0.05 && this.skid < 0.5) aim = speed > 1.2 && dot(p.vel, dir) > 0 ? norm(mix3(p.vel, mul(dir, speed), 0.6)) : dir;
    else if (this.slide > 0.4 && speed > 1) aim = mul(p.vel, 1 / speed);
    this.face(aim, 17 - 6 * sat(speed / RUN), 14 - 5 * sat(speed / RUN), dt);

    // The land's own movement goes through a small tracking filter, so a mountain growing underneath lifts the body evenly even though
    // the read-out is late and arrives in steps. On resting ground the filter is exactly zero: hills are followed without any lag.
    const moved = this.floor ? R + g.h - this.floor : 0;
    this.footing = Math.abs(moved) < 4 ? this.footing - moved + this.heave * dt : 0;
    const late = -this.footing;
    this.footing = clamp(this.footing + late * (1 - Math.exp(-26 * dt)), -0.3, 0.3); this.heave = clamp(this.heave + late * 170 * dt, -30, 30);
    if (Math.abs(late) < 1e-4 && Math.abs(this.heave) < 1e-3) this.footing = this.heave = 0;

    // Step, then follow the ground: up at once, down unless it drops away faster than we fall.
    const r0 = R + g.h, want = mad(mad(p.pos, p.vel, dt), this.shove, dt), pos = this.solid(want, collide(want, 0.3), dt), up = norm(pos), was = p.pos;
    g = this.ground = sim.ground(up);
    const hr = R + g.h, drop = r0 - hr;
    this.floor = hr;
    if (g.water > FLOAT + 0.02) { this.enterWater(up, hr + g.water, 0); return; }
    this.transport(up);
    if (drop > Math.max(0.16, speed * dt * 1.25) + 0.02) { // walked off an edge
      p.pos = mul(up, Math.max(hr, r0) + this.footing); this.leave(false);
      return;
    }
    p.pos = mul(up, hr + this.footing);
    this.depth = g.water; this.clearance = 0; this.airTime = 0; this.held = 0;
    this.thrust = damp(this.thrust, 0, 16, dt); this.heat = damp(this.heat, 0, 2, dt);
    // Too steep, or a wall without an end: after a moment the boots take him over it, and set him down behind.
    const gain = dot(sub(p.pos, was), dir) / dt;
    this.stuck = w > 0.5 && gain < 0.3 * top ? this.stuck + dt : Math.max(0, this.stuck - 3 * dt);
    if (this.stuck > (this.wall ? 1.1 : 0.28)) { this.lightUp(true); this.over = 0.5; this.stuck = 0; this.airTime = 0.4; return; }
    if (this.buffer < 0.14) this.jump();
  }
  /** Something solid pushed him from `want` to `to`: the speed that points into it is gone, the rest slides along. Never a leap sideways. */
  private solid(want: Vec3, to: Vec3, dt: number): Vec3 {
    const p = this.info, off = tangent(sub(to, want), p.up), l = len(off);
    if (l < 1e-5) { this.wall = null; return want; }
    const n = (this.wall = mul(off, 1 / l)), into = dot(p.vel, n), most = 0.02 + Math.max(7, 1.1 * len(p.vel)) * dt;
    if (into < 0) p.vel = mad(p.vel, n, -into);
    return l > most ? mad(want, n, most) : to;
  }

  private jump(): void {
    const p = this.info;
    p.vel = mad(p.vel, p.up, JUMP + Math.max(0, this.heave) - dot(p.vel, p.up));
    this.buffer = 9; this.jumped = true;
    this.leave(true);
    this.bus.emit('jump', {});
  }
  private leave(jumped: boolean): void {
    this.floor = this.footing = this.heave = this.skid = this.held = this.tide = this.stuck = 0;
    this.mode = 'air'; this.airTime = jumped ? 0.2 : 0; this.free = this.aloft = this.down = this.ride = false; this.wall = null;
  }
  /** The boots take over. letDown: they only set him down gently, unless Space is pressed. */
  private lightUp(letDown: boolean): void {
    if (this.mode !== 'air') { this.leave(true); this.free = true; }
    this.aloft = true; this.down = letDown; this.ride = false; this.level = 0;
  }

  private face(to: Vec3 | null, rate: number, max: number, dt: number): void {
    const p = this.info;
    let step = 0;
    if (to) {
      const t = norm(tangent(to, p.up)), err = Math.atan2(dot(cross(p.heading, t), p.up), dot(p.heading, t));
      step = clamp(err * (1 - Math.exp(-rate * dt)), -max * dt, max * dt);
      p.heading = norm(rotate(p.heading, p.up, step));
    }
    this.turn = damp(this.turn, step / Math.max(dt, 1e-5), 12, dt);
  }
  /** Carry the heading (and the tangential velocity) along to a new "up". */
  private transport(up: Vec3): void {
    const p = this.info, v = tangent(p.vel, up), l0 = len(tangent(p.vel, p.up)), l1 = len(v), radial = dot(p.vel, p.up);
    p.vel = mad(l1 > 1e-5 ? mul(v, l0 / l1) : v, up, this.mode === 'ground' ? 0 : radial);
    p.heading = norm(tangent(p.heading, up));
    p.up = up;
  }

  // ---------------------------------------------------------------- air and space
  private fly(dt: number, it: Intent, sim: Sim, collide: Collide): void {
    const p = this.info, up0 = p.up, r = len(p.pos), alt = r - R, space = ramp(80, 210, alt), w = Math.min(1, len(it.wish));
    this.airTime += dt;
    if (this.buffer < 0.12 && this.airTime < 0.13 && !this.aloft) this.jump(); // a step too late over the edge still counts
    let vu = dot(p.vel, up0), flat = tangent(p.vel, up0);
    if (!this.aloft) {
      if (it.jump && (this.free || this.held > HOLD)) this.lightUp(false);
      else if (vu < -1.5 && this.airTime > 0.3 && (this.clearance > 2.3 || vu < -9)) this.lightUp(true); // a real drop: the boots let him down
    } else if (this.down && it.jump && (this.free || this.held > HOLD)) { this.down = this.ride = false; this.level = 0; }

    let face: Vec3 | null = null, power = 0;
    if (!this.aloft) { // a jump: short, crisp, steerable
      vu -= gravityAt(r) * (vu < 0 ? 1.25 : 1) * dt;
      const top = Math.max(WALK, len(flat), it.run ? RUN : 0) * it.reach;
      flat = mix3(flat, mul(it.wish, Math.min(top, RUN * it.reach)), 1 - Math.exp(-dt / (w > 0.02 ? 0.16 : 0.45)));
      face = w > 0.1 ? it.wish : null;
    } else {
      this.push = it.jump || it.dive ? this.push + dt : Math.max(0, this.push - 4 * dt);
      const go = this.steer(it, sim, collide, r, vu);
      const s0 = len(flat), th = w > 0.02 || this.trip ? 0.15 + 0.14 * space : 0.14 + 0.08 * sat(s0 / 70), tu = this.lag(alt);
      flat = mix3(flat, go.flat, 1 - Math.exp(-dt / th)); vu += (go.up - vu) * (1 - Math.exp(-dt / tu));
      if (len(flat) < 0.01 && len(go.flat) < 0.01) flat = [0, 0, 0];
      const push = sub(go.flat, flat), lean = mad(mul(push, 0.03), flat, 0.014);
      this.thrustDir = norm(mad(mad(up0, lean, 1), up0, 0));
      power = it.jump ? 1 : it.dive ? 0.22 : this.down ? 0.5 : clamp(0.42 + 0.012 * len(flat) + 0.03 * Math.max(0, go.up), 0.42, 0.95);
      // Slowly he drifts like somebody standing on air, facing the way the visitor looks; fast he turns to where he is going.
      const s = len(flat);
      face = s > 14 ? flat : go.to ?? (w > 0.05 ? it.fwd : null);
    }
    const target = it.face ? tangent(sub(it.face, p.pos), up0) : null;
    if (target && len(target) > 0.6 && len(flat) < 16) face = target;
    this.face(face && len(tangent(face, up0)) > 1e-3 ? face : null, 8, 6.5, dt);
    this.thrust = damp(this.thrust, power, power > this.thrust ? 12 : 9, dt);
    p.vel = mad(flat, up0, vu);

    const v = len(p.vel), rho = airAt(alt), rush = Math.max(-vu, 0.62 * v);
    const q = Math.sqrt(rho) * sat((rush - 33) / 24) * ramp(AIR_TOP + 40, AIR_TOP - 40, alt) * ramp(16, 48, alt);
    this.heat = damp(this.heat, sat(q * 2.6), q > this.heat ? 3.2 : 1.5, dt);

    let pos = mad(mad(p.pos, p.vel, dt), this.shove, dt);
    if (alt < 90) {
      const free = collide(pos, 0.32), off = sub(free, pos), l = len(off);
      if (l > 0.3 && len(sub(collide(mad(pos, up0, 0.5), 0.32), mad(pos, up0, 0.5))) < 0.02) { // from above onto a roof: that is as low as it goes
        pos = mul(norm(pos), Math.max(r, len(pos))); if (vu < 0) { p.vel = mad(p.vel, up0, -vu); this.level = r; this.down = false; }
      } else {
        pos = this.solid(pos, free, dt);
        if (l > 1e-4 && this.aloft && len(flat) > 1 && !it.dive) this.over = 0.35; // up and over it
      }
    }
    const up = norm(pos), rn = len(pos);
    this.transport(up);
    p.pos = pos;
    const gr = (this.ground = sim.ground(up)), hr = R + gr.h, hw = hr + gr.water;
    this.clearance = rn - (gr.water > 0.4 ? hw : hr);
    this.depth = Math.max(0, hw - rn);
    if (this.ride && gr.water < 0.35) this.ride = false;
    if (gr.water > FLOAT && !this.ride && rn < hw - (dot(p.vel, up) < -5 ? 0.2 : FLOAT - 0.1)) { this.enterWater(up, hw, Math.max(0, -dot(p.vel, up))); return; }
    if (rn <= hr) this.land(up, hr, gr, it);
  }

  /** s the boots need to change how fast he rises or sinks: a touch heavier out in space. */
  private lag(alt: number): number { return 0.11 + 0.08 * ramp(80, 210, alt); }

  /** The boots' own pilot: turns what the visitor asks for into a velocity that never meets a hillside. */
  private steer(it: Intent, sim: Sim, collide: Collide, r: number, vu: number): { flat: Vec3; up: number; to: Vec3 | null } {
    const p = this.info, up = p.up, alt = r - R, c = Math.max(0, this.clearance), side = cross(it.fwd, up), t = this.trip;
    let flat: Vec3, climb: number, to: Vec3 | null = null;
    if (t) { // by himself: up, across, and down onto the spot
      const d = arc(up, t.to), v = Math.min((12 + 0.15 * t.from) * t.hurry, 2 + 1.6 * d, 260);
      to = it.fwd; flat = mul(to, v);
      const goal = R + this.ground.h + this.ground.water + Math.min(2 + 0.2 * d, 5 + 0.1 * t.from, 45);
      climb = clamp((goal - r) * 1.8, -24, 28);
    } else {
      // The view leads: look up and fly up, look at a village and fly down to it. An almost level view (the one he is given at rest is)
      // means level flight, so the height never has to be watched.
      const wf = dot(it.wish, it.fwd), ws = dot(it.wish, side);
      const e = clamp(it.pitch > 0.1 ? (it.pitch - 0.1) * 1.25 : it.pitch < -0.24 ? (it.pitch + 0.24) * 1.35 : 0, -1.4, 1.4);
      const v = Math.min(V_MAX, CRUISE * (it.run ? FAST : 1) * (1 + clamp((alt - 60) / 70, 0, 2.3)) * it.reach);
      flat = mad(mul(it.fwd, wf * Math.cos(e) * v), side, ws * v); climb = wf * Math.sin(e) * v;
      const more = ramp(0.05, 1.15, this.push);
      if (it.jump) climb += Math.min(V_MAX, (3.4 + (4.6 + 0.36 * c) * more) * (it.run ? 1.7 : 1));
      if (it.dive) climb -= Math.min(V_MAX, (3 + (2 + 0.55 * c) * more) * (it.run ? 1.8 : 1));
    }
    const asked = t !== null || it.jump || it.dive || Math.abs(climb) > 0.4;
    if (asked) this.level = 0;
    else if (this.down) climb = -clamp(2 + 0.9 * c, 2, 8);
    else { // nothing asked: the boots brake, and where that leaves him he stays, for as long as it takes. Never on too far and back again
      if (!this.level && Math.abs(vu) < 2) this.level = r + vu * this.lag(alt);
      climb = this.level ? clamp((this.level - r) * 5, -8, 10) : 0;
    }
    // Never into the ground: soft on the feet, and hard only on purpose (Shift).
    const keep = this.ride ? 0.3 : 0;
    climb = Math.max(climb, -(it.dive && it.run ? 13 + 3 * c : 2.4 + 2.6 * Math.max(0, c - keep)));
    if (this.ride) climb = Math.max(climb, (keep - this.clearance) * 14);
    if (climb > 0) climb *= ramp(2.65 * R, 2.2 * R, r); // the far edge of the world. Nobody gets lost
    // Hills ahead: climb in time, and take the speed off if there is not enough of it left.
    const s = len(flat), down = it.dive || (asked && climb < -0.5 && !t); // (sinking back to his own height is not asking to land)
    if (!down) {
      let need = -1e3;
      const d = s > 0.3 ? mul(flat, 1 / s) : p.heading, here = R + this.ground.h + this.ground.water;
      if (!this.down && !t) need = (here + 0.7 - r) / 0.15; // the land rises under him: it takes him along
      if (s > 0.3) for (const a of AHEAD) {
        const g = sim.ground(mad(up, d, (s * a) / r)), top = R + g.h + g.water, x = top - r;
        if (this.down ? x < 0.9 * s * a : x < -40) continue; // on the way down only what he could not walk up counts
        need = Math.max(need, (x + (this.down ? 0.6 : 1.4 + 0.02 * s)) / a);
      }
      if (alt < 90 && s > 7) for (const a of [0.15, 0.4, 0.7]) { const q = mad(mad(p.pos, d, s * a), up, 0.2); if (len(sub(collide(q, 0.7), q)) > 0.05) this.over = Math.max(this.over, 0.25); }
      if (this.over > 0) { this.over -= 1 / 90; need = Math.max(need, s > 12 ? 17 : 8); if (this.level) this.level = Math.max(this.level, r + 0.6); }
      if (need > climb) { const can = 24 + 0.5 * s; climb = Math.min(need, can); if (need > can) flat = mul(flat, clamp(can / need, 0.15, 1)); }
    }
    return { flat, up: climb, to };
  }

  private land(up: Vec3, hr: number, g: Ground, it: Intent): void {
    const p = this.info, into = -dot(p.vel, up);
    if (into < -0.5) { p.pos = mul(up, hr); return; } // brushing the ground on the way up
    p.pos = mul(up, hr); this.mode = 'ground'; this.airTime = 0; this.clearance = 0; this.depth = g.water; this.floor = hr;
    this.free = this.aloft = this.down = this.ride = false; this.level = 0;
    const flat = tangent(p.vel, up), v = len(flat), most = (len(it.wish) > 0.05 ? RUN : WALK) * it.reach;
    p.vel = v > most ? mul(flat, most / v) : flat; // he runs on, or stands
    this.landed = Math.max(this.landed, into);
    this.bus.emit('land', { speed: into });
    if (g.water > 0.15) this.bus.emit('splash', { pos: mul(up, hr + g.water), size: clamp(into / 22, 0.08, 1) });
    if (into > 12) this.bus.emit('shake', { amount: clamp((into - 9) / 50, 0.08, 0.5) });
  }

  // ---------------------------------------------------------------- water
  private enterWater(up: Vec3, surface: number, into: number): void {
    const p = this.info;
    this.transport(up);
    if (into > 2) this.bus.emit('splash', { pos: mul(up, surface), size: clamp(into / 26, 0.12, 1) });
    this.mode = 'swim'; this.airTime = 0; this.diving = into > 12; this.skid = this.slide = this.floor = this.footing = this.heave = this.stuck = 0; this.wall = null;
    this.free = this.aloft = this.down = this.ride = false; this.level = 0;
    p.vel = mul(p.vel, into > 2 ? 0.5 : 0.85);
    this.depth = Math.max(0, surface - len(p.pos));
  }

  private swim(dt: number, it: Intent, sim: Sim, collide: Collide): void {
    const p = this.info, r = len(p.pos), g0 = sim.ground(p.up), surface = R + g0.h + g0.water, under = surface - r - FLOAT; // > 0: head below water
    const w = Math.min(1, len(it.wish)), side = cross(it.fwd, p.up), top = (it.run ? SWIM_FAST : SWIM) * it.reach;
    const wf = dot(it.wish, it.fwd), ws = dot(it.wish, side), sp = Math.sin(it.pitch), cp = Math.cos(it.pitch);
    const steep = it.dive || (wf > 0.3 && it.pitch < -0.75);
    if (steep) this.diving = true;
    if (this.diving && under < 0.12 && !steep) this.diving = false;
    this.thrust = damp(this.thrust, 0, 12, dt); this.heat = damp(this.heat, 0, 6, dt);
    const flat = tangent(p.vel, p.up), vu = dot(p.vel, p.up);
    let want: Vec3, lift: number;
    if (this.diving) {
      const d = it.dive ? it.wish : mad(mad(mul(it.fwd, wf * cp), p.up, wf * sp), side, ws);
      want = mul(tangent(d, p.up), top);
      lift = (dot(d, p.up) * top + (it.jump ? 3.4 : it.dive ? -3 : 0) - vu) * 3.6;
    } else {
      want = mul(it.wish, top);
      lift = under * (it.jump ? 30 : 17) - vu * (4.6 + 2 * sat(vu)); // cork on a damped spring
    }
    p.vel = mad(add(p.vel, mul(sub(want, flat), 1 - Math.exp(-(w > 0.02 ? 5 : 3.2) * dt))), p.up, lift * dt);
    const at = it.face ? tangent(sub(it.face, p.pos), p.up) : null;
    this.face(at && len(at) > 0.6 ? at : w > 0.05 ? it.wish : null, 6, 5, dt);

    const goal = mad(mad(p.pos, p.vel, dt), this.shove, dt * 0.6);
    let pos = this.solid(goal, collide(goal, 0.32), dt);
    const up = norm(pos);
    this.transport(up);
    const g = (this.ground = sim.ground(up)), hr = R + g.h, hw = hr + g.water;
    let rn = len(pos);
    if (rn < hr + 0.05) { rn = hr + 0.05; pos = mul(up, rn); const u = dot(p.vel, up); if (u < 0) p.vel = mad(p.vel, up, -u); }
    p.pos = pos;
    this.depth = Math.max(0, hw - rn); this.clearance = 0;
    if (g.water < FLOAT - 0.12) { // feet touch the bottom: walk out
      p.pos = mul(up, hr); this.mode = 'ground'; this.depth = g.water; this.diving = false; this.floor = hr;
      return;
    }
    if (this.depth < 0.05) { this.lightUp(true); return; } // the wave has gone from under him
    if (this.buffer < 0.14 && under < 0.35) {
      p.vel = mad(p.vel, p.up, 6.6 - dot(p.vel, p.up));
      p.pos = mul(up, rn + 0.5);
      this.buffer = 9; this.jumped = true; this.leave(true);
      this.bus.emit('jump', {}); this.bus.emit('splash', { pos: mul(up, hw), size: 0.16 });
    }
  }
}

/** What the boots are on, from height, slope and water alone. */
export function surfaceOf(g: Ground, up: Vec3): Surface {
  if (g.water > 0.05) return 'water';
  if (dot(g.normal, up) < 0.78) return 'rock';
  if (g.h > 42) return 'snow';
  return g.h < 1.9 ? 'sand' : 'grass';
}
