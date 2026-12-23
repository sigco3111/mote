/** The explorer: ties input, body, camera and the drawn figure together. */
import { type Bus, type Camera, type Drawable, type Frame, type InputState, type Omen, type PlayerInfo, type Renderer, type Sim, type ToolId } from '../contracts';
import { whenReady, type GL } from '../gl/gl';
import { cross, dot, len, mad, mul, norm, rotate, tangent, type Vec3 } from '../math';
import * as gen from '../world/gen';
import { Body, type Intent } from './body';
import { CameraRig, FALL } from './camera';
import { Animator } from './animate';
import { breeze, Dangle, writePalette } from './dangle';
import { Effects } from './effects';
import { freshPress, pointing, pollInput, released, settlePress } from './input';
import { Pick } from './pick';
import { damp, ramp } from './quat';
import { Ring } from './ring';
import { sew } from './sew';
import { Figure } from './skin';

export interface Actor {
  info: PlayerInfo;
  cam: Camera;
  zoom: number;
  drawables: Drawable[];
  /** World point the crosshair is on, or null. */
  aim: Vec3 | null;
  /** Test hooks: put the player / camera somewhere exact. */
  place(dir: Vec3, heading?: Vec3): void;
  setView(yaw: number, pitch: number, zoom: number): void;
  /** Runs before Frame exists: moves the body, then the camera. */
  update(dt: number, input: InputState, sim: Sim, collide: (pos: Vec3, radius: number) => Vec3, omens?: Omen[]): void;
  /** Runs once Frame exists: animation, lantern light (f.lights), anything that needs the frame. */
  animate(f: Frame): void;
  /** For tests: the parts themselves. */
  readonly rig: CameraRig;
  readonly body: Body;
  readonly anim: Animator;
}

/** Where the explorer lives: the world generator may name the place and the view; otherwise a decent default. */
const place = gen as { SPAWN_DIR?: Vec3; SPAWN_HEADING?: Vec3 };
const HOME: Vec3 = norm(place.SPAWN_DIR ?? [0.3, 0.5, 0.8]);
const HOME_LOOK: Vec3 = norm(tangent(place.SPAWN_HEADING ?? [0, 1, 0], HOME));

export function createActor(gl: GL, r: Renderer, bus: Bus): Actor {
  const body = new Body(bus, HOME, HOME_LOOK), rig = new CameraRig(bus), figure = new Figure(gl, r), anim = new Animator(bus), dangle = new Dangle(), fx = new Effects(gl, r, bus);
  const dressed = sew((level, m) => figure.load(level, m));
  const pick = new Pick(gl, r), ring = new Ring(gl, r);
  let lamp = 0.1, sun: Vec3 = norm([0.75, 0.45, 0.5]), settled = false, slow = 1, slowLeft = 0, tool: ToolId | null = null, last: Sim | null = null, points = false, sunny = false, sizing = false, stay = 0, work: Vec3 | null = null;
  bus.on('slowmo', (e) => { slow = e.scale; slowLeft = e.seconds; });
  bus.on('begin', () => { if (rig.title) { rig.title = false; rig.travel(body, FALL, true); } });
  if (new URLSearchParams(location.search).has('play')) { rig.cut(body); whenReady(() => dressed); } // no fall from space to wait behind: hold the first frame until the clothes are on

  const bare = /[?&](film|clean)\b/.test(location.search); // pictures without an interface: no ring where nobody points
  const awake = (): boolean => !rig.title && !rig.flying;
  const a: Actor = {
    info: body.info, cam: rig.cam, zoom: 1, drawables: [figure.drawable, fx.drawable, ring.drawable], aim: null, rig, body, anim,
    place(dir, heading) { body.place(dir, heading, last); anim.reset(); dangle.reset(); fx.clear(); rig.cut(body, rig.zoom); },
    setView(yaw, pitch, zoom) { rig.look(yaw, pitch, zoom); },
    update(dt, input, sim, collide, omens) {
      last = sim; sunny = input.sunHeld === true; sizing = input.sizing === true; stay = !bare && input.level && input.dot ? 0.4 : 0;
      // The camera and the timing of presses run in real time, the body in the world's (slow motion) time.
      const slowed = slowLeft > 0, real = slowed ? dt / Math.max(0.02, slow) : dt;
      slowLeft -= real;
      pollInput(input, rig.opening ? 1 : rig.flying ? -1 : rig.zoom, real, body.aloft, rig.opening);
      if (!settled) { settled = true; body.place(HOME, HOME_LOOK, sim); if (!rig.title) rig.cut(body, rig.zoom); }
      if (input.tool !== tool) { if (tool) bus.emit('toolSelect', { tool: input.tool }); tool = input.tool; }
      if (input.home) {
        input.home = false;
        if (awake() && len(mad(body.info.up, HOME, -1)) > 0.004) { body.place(HOME, HOME_LOOK, sim); rig.travel(body, 2.6); }
      }
      // The keys move him as long as he can be seen; from further out they turn the globe (rig).
      const hands = awake() && rig.zoom < 0.56, up = body.info.up, fwd = norm(tangent(rig.heading, up)), right = cross(fwd, up), away = ramp(0.28, 0.56, rig.zoom);
      const ahead = rig.slip ? norm(rotate(fwd, up, -rig.slip)) : fwd, aside = rig.slip ? cross(ahead, up) : right;
      let wish = hands ? mad(mul(ahead, input.move[1]), aside, input.move[0]) : ([0, 0, 0] as Vec3);
      if (len(wish) > 1) wish = norm(wish);
      const it: Intent = {
        wish, fwd, pitch: input.level ? 0 : rig.pitch, run: input.run, jump: hands && input.jump, dive: hands && !!input.dive, reach: 1 + 1.6 * away,
        face: work ?? (input.use && awake() ? rig.aim : null),
      };
      body.update(dt, it, sim, collide, omens);
      const c = gl.canvas as HTMLCanvasElement;
      rig.exact = freshPress(input); rig.fixed = released(input); rig.seen = pick.seen;
      rig.update(real, body, input, sim, sun, c.width / Math.max(1, c.height), c.clientHeight, collide);
      // A press works in the very frame it is made, on what is under the pointer now: the world, the sun, or the open sky (then the edge of the land).
      if (freshPress(input)) { if (awake()) { settlePress(input, rig.onWorld || (rig.atSun(sun) ? 'sun' : false)); if (input.use) rig.press(sim); } else { settlePress(input, null); rig.rush(); } }
      points = pointing(input) || input.use;
      if (input.go) { if (awake()) rig.wish(input, sim, c.width / Math.max(1, c.height), (to) => body.go(to, sim, 1 + 3 * away)); input.go = null; }
      if (rig.summon && !body.bound) body.go(rig.summon, sim, 6);
      a.zoom = rig.zoom; a.aim = rig.aim;
    },
    animate(f) {
      sun = f.sun; rig.working = f.using;
      work = f.cast && (f.using || f.cast.free < 0.7) ? f.cast.at : null; // he turns to what his hands are doing, also when a test or a film does it for him
      const p = body.info, wind = breeze(p.up, f.time);
      anim.update(Math.max(1e-4, f.dt), body, { time: f.time, sim: f.sim, cast: f.cast, omens: f.omens, camFwd: rig.cam.fwd, sun: f.sun, zoom: f.zoom, grasp: sunny });
      dangle.update(Math.max(1e-4, f.dt), anim, body, wind, f.time);
      writePalette(anim, p.pos, figure.palette);
      figure.distance = len(mad(f.cam.pos, p.pos, -1)); figure.thrust = body.thrust; figure.wet = body.wet; figure.wetLine = body.wetLine; figure.heat = body.heat;
      const s = len(p.vel); figure.heatDir = s > 1 ? mul(p.vel, 1 / s) : p.up; 
      // The lantern lights itself at dusk, in storms and dust, under water and in the shade of the planet.
      const day = dot(p.up, f.sun), gloom = Math.max(ramp(0.16, -0.05, day), 0.8 * f.sim.dust, 0.7 * f.sim.stormPower * ramp(0.95, 0.995, dot(p.up, f.sim.storm)), body.depth > 1.7 ? 1 : 0);
      lamp = damp(lamp, 0.1 + 0.9 * gloom, 1.6, f.dt); figure.lamp = lamp; figure.power = [...anim.hue, anim.power];
      figure.upload();
      fx.update(Math.max(1e-4, f.dt), f, body, anim, dangle, Math.max(0, lamp - 0.1) / 0.9);
      body.landed = 0;
      pick.update(f, awake() ? rig.pointer : null);
      const told = f.using && f.aim !== null && (!a.aim || len(mad(f.aim, a.aim, -1)) > 0.5); // a film or a test holds the power somewhere else than the pointer
      ring.update(f.realDt, f, told ? { dir: bare ? null : norm(f.aim!), radius: rig.reach(f.tool, f.aim!), on: !bare } : { dir: rig.place, radius: rig.aimRadius, on: awake() && points && (rig.onWorld || !rig.atSun(sun)), show: sizing, stay }, body.bound);
      if (f.started && rig.title) { rig.title = false; rig.cut(body); }
    },
  };
  return a;
}
