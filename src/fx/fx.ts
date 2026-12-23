/** Everything that flies, burns, falls or glows for a moment. Reads the simulation, feeds the particles, draws the volumes. */
import { AIR_TOP, type Bus, type Drawable, type Frame, R, type Renderer } from '../contracts';
import { act, type GL } from '../gl/gl';
import { clamp, cross, dot, invert, len, mad, mul, norm, rotate, sub, tangent, type Vec3 } from '../math';
import type { Impact, SimX } from '../sim/sim';
import { Bodies, type Rock } from './bodies';
import { Jets, type Throw } from './jets';
import { bakeNoise } from './noise3d';
import { BALL, BOIL, CLOD, DISC, DROP, DUST, EMBER, type Emitter, FIRES, FLAME, FLASH, LINE, Particles, RING, SHORE, SMOKE, SPARK, SPRAY, STEAM } from './particles';
import { Rubble } from './rubble';
import { type Blast, type Curtain, type Trail, veilsOf, Volumes } from './volumes';
import { Weather } from './weather';

export interface Fx { drawables: Drawable[]; update(f: Frame): void; readonly parts: Particles; readonly vols: Volumes; readonly noise: WebGLTexture }

const Z: Vec3 = [0, 0, 0];
const smooth = (a: number, b: number, x: number): number => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export function createFx(gl: GL, r: Renderer, _bus: Bus): Fx {
  const noise = bakeNoise(gl), parts = new Particles(gl, r, noise), vols = new Volumes(gl, r, noise), bodies = new Bodies(gl, r), jets = new Jets(gl, r, noise), weather = new Weather(gl, r, noise), rubble = new Rubble(gl, r);
  const trails: Trail[] = [], blasts: Blast[] = [];
  const seen = new Map<Impact, { trail: Trail; blast: Blast; from?: number; back?: number }>(), told = new WeakSet<Impact>();
  let shed = 0, rehearsal = 0;
  /** Rocks shaken loose: they tumble down whatever slope they are on and sink into the ground once they lie still. */
  const rolls: Array<{ pos: Vec3; vel: Vec3; size: number; seed: number; spin: number; age: number; life: number }> = [];

  const rnd = (a: number, b: number): number => a + Math.random() * (b - a);
  /** A steady stream: a rate of less than one per frame comes out as one now and then, at any frame rate. */
  const drip = (e: Emitter): void => { const count = Math.floor(e.count + Math.random()); if (count > 0) parts.emit({ ...e, count }); };
  function begin(m: Impact, s: SimX, now: number): void {
    const wet = m.depth > 3 ? 1 : 0, up = m.dir;
    const trail: Trail = { head: m.pos, dir: m.incoming, length: 520, past: 0, seed: m.seed, radius: 7 * m.energy ** 0.8 };
    const blast: Blast = { pos: mul(up, R + m.ground + m.depth), dir: up, age: 0, energy: m.energy, seed: m.seed, wet, radius: m.radius, front: 0 };
    trails.push(trail); blasts.push(blast); seen.set(m, { trail, blast });
    parts.emit({ kind: FLASH, shape: BALL, count: 1, pos: mad(m.pos, up, 14), size: 0, vel: Z, spread: 0, life: 0.36, scale: 150, heat: 60 });
    parts.emit({ kind: SPARK, shape: BALL, count: 900, pos: mad(m.pos, up, 4), size: 7, vel: mul(up, 26), spread: 78, life: 4.2, scale: 0.17, heat: 1.25 });
    parts.emit({ kind: SPARK, shape: BALL, count: 1300, pos: mad(m.pos, up, 4), size: 12, vel: mul(up, 30), spread: 34, life: 5, scale: 0.12, heat: 1.1 });
    if (wet) {
      parts.emit({ kind: DROP, shape: RING, count: 15000, pos: m.pos, size: 20, vel: Z, spread: 11, up: 50, out: 25, life: 7, scale: 0.095 });
      parts.emit({ kind: DROP, shape: RING, count: 1500, pos: m.pos, size: 24, vel: Z, spread: 8, up: 38, out: 30, life: 6, scale: 0.22 });
      parts.emit({ kind: SPRAY, shape: RING, count: 900, pos: m.pos, size: 26, vel: Z, spread: 11, up: 30, out: 32, life: 4.5, scale: 2.3 });
      parts.emit({ kind: STEAM, shape: DISC, count: 500, pos: m.pos, size: 24, vel: Z, spread: 3, up: 9, out: 6, life: 13, scale: 5 });
    } else {
      parts.emit({ kind: CLOD, shape: RING, count: 2600, pos: m.pos, size: 19, vel: Z, spread: 13, up: 42, out: 34, life: 9, scale: 0.21, heat: 0.5 });
      parts.emit({ kind: CLOD, shape: RING, count: 500, pos: m.pos, size: 17, vel: Z, spread: 9, up: 36, out: 24, life: 9, scale: 0.42, heat: 0.7 });
    }
    // Every block draws a jet behind it; between them shorter fingers of loose ground (or water) fill the fan.
    const list: Throw[] = wet ? [] : s.chunks.filter((c) => c.alive && c.age < 0.1).map((c) => ({ pos: c.pos, vel: c.vel, size: 0.34 + c.size * 0.52, hot: 1.1, water: 0 }));
    const t0 = norm(tangent([0.2, 0.6, 0.7], up));
    for (let i = 0; i < (wet ? 70 : 38); i++) {
      const az = rotate(t0, up, rnd(0, 6.283)), el = wet ? rnd(0.95, 1.4) : rnd(0.7, 1.25), v = wet ? rnd(24, 52) : rnd(15, 38);
      list.push({ pos: mad(mad(m.pos, az, rnd(8, 20)), up, 0.5), vel: mad(mul(az, Math.cos(el) * v), up, Math.sin(el) * v), size: wet ? rnd(1.4, 2.8) : rnd(1.4, 3.0), hot: 0.25, water: wet });
    }
    jets.launch(now, list);
    if (!wet) rubble.strew(m.dir, m.radius, now);
  }

  const body: Drawable = {
    name: 'meteor',
    shadow(f, vp) { const n = act(f.index); rubble.draw(f, vp, true, n >= 44 && n < 48); },
    opaque(f, vp) {
      const s = f.sim as SimX, big: Rock[] = [], small: Rock[] = [];
      for (const m of s.meteors) {
        big.push({ pos: m.pos, size: m.radius, heat: 0.75 + 0.55 * clamp(1 - (len(m.pos) - R) / (AIR_TOP * 1.6), 0, 1), seed: m.seed, spin: m.t * 1.7 });
        const open = Math.max(0, m.t / m.eta - 0.45) * 46;
        for (const b of m.bits) small.push({ pos: mad(mad(m.pos, b.off, m.radius * 1.2 + open), m.vel, -0.03 - b.size * 0.25), size: m.radius * b.size, heat: 1.15, seed: b.size * 90, spin: m.t * (3 + b.size * 9) });
      }
      for (const q of rolls) (len(sub(q.pos, f.cam.pos)) < 8 + 30 * q.size ? big : small).push({ pos: q.pos, size: q.size * smooth(0, 0.25, q.age) * smooth(0, 1.2, q.life - q.age), heat: 0, seed: q.seed, spin: q.spin });
      for (const c of s.chunks) if (c.alive) (len(sub(c.pos, f.cam.pos)) < 12 + 40 * c.size ? big : small).push({ pos: c.pos, size: c.size, heat: c.heat, seed: c.seed, spin: c.age * 4 }); // no corners on what flies past the lens
      // Everything solid is drawn once in the middle of the planet, where nobody sees it: the first draw of a shader is slow.
      const n = act(f.index), first = n >= 44 && n < 48; if (first) { const grain: Rock = { pos: [0, 0, 1], size: 0.01, heat: 0, seed: 0, spin: 0 }; big.push(grain); small.push(grain); }
      gl.disable(gl.CULL_FACE);
      bodies.draw(f, vp, big, true); bodies.draw(f, vp, small, false);
      gl.enable(gl.CULL_FACE);
      rubble.draw(f, vp, false, first);
    },
  };

  const air: Drawable = {
    name: 'fx',
    transparent(f, vp) {
      const s = f.sim as SimX, scene = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null, inv = invert(vp);
      const live: Trail[] = s.meteors.map((m) => ({ head: m.pos, dir: norm(m.vel), length: Math.min(620, len(sub(m.pos, m.from))), past: 0, seed: m.seed, radius: m.radius }));
      const rain: Curtain[] = s.cells.filter((c) => !c.own).map((c) => ({ dir: c.dir, radius: c.radius, power: Math.min(1, c.power * 1.3) * (c.heavy > 0.005 ? 1 : 0.45), age: c.age, seed: c.seed, lean: mul(cross(s.wind, c.dir), 0.22), bow: 0.45 * smooth(0.25, 0.02, s.dust) * smooth(60, 25, len(f.cam.pos) - R) }));
      vols.begin(f, scene);
      weather.pools(f, s, inv, vols.depth);
      vols.draw(f, scene, blasts, [...live, ...trails], rain);
      if (rehearsal >= 0 && f.index % 4 === 2 && act(f.index) > 40) rehearsal = weather.rehearse(rehearsal, f, s, vp, inv, vols.depth) ? rehearsal + 1 : -1;
      gl.disable(gl.CULL_FACE);
      const veils = veilsOf(blasts, f.cam.pos);
      jets.draw(f, vp, inv, vols.depth, s.wind, veils);
      parts.draw(f, vp, inv, f.width, f.height, vols.depth, veils);
      weather.draw(f, s, vp);
    },
  };

  return {
    drawables: [body, air], parts, vols, noise,
    update(f) {
      const s = f.sim as SimX, dt = f.dt;
      s.debug.fx ??= [body, air];
      if (act(f.index) === 50) { for (const kind of [SMOKE, SPARK, CLOD]) parts.emit({ kind, shape: BALL, count: 1, pos: [0, 0, 1], size: 0, vel: Z, spread: 0, life: 0.1, scale: 0.01 }); jets.launch(f.time, [{ pos: [0, 9, 0], vel: [0, 1, 0], size: 0.01, hot: 0, water: 0 }]); }
      for (const m of s.impacts) if (!told.has(m)) { told.add(m); begin(m, s, f.time); }
      for (const [m, v] of seen) {
        if (v.back === undefined) { v.trail.past = m.age; v.blast.age = m.age; } v.blast.front = m.blast;
        if (m.age > 90 || !s.impacts.includes(m)) { seen.delete(m); trails.splice(trails.indexOf(v.trail), 1); blasts.splice(blasts.indexOf(v.blast), 1); continue; }
        const e = m.energy, pos = mad(m.pos, m.dir, 6);
        // The power of mending: the same film backwards. The cloud folds into its own fireball, the fireball into a point, and the falling star climbs back into the sky.
        if (v.back === undefined) for (const o of f.omens) if (o.kind === 'mend' && o.phase === 'now' && m.age > 1.2 && dot(o.dir, m.dir) > Math.cos((o.radius * 1.5) / R)) { v.back = 0; v.from = m.age; }
        if (v.back !== undefined && v.from !== undefined) {
          const t = (v.back += dt), T = 2.3, young = v.from < 16, up = Math.max(0, t - T), climb = 70 * up + 60 * up * up;
          v.blast.age = young && t < T ? Math.max(0.45, v.from * (1 - t / T)) : 89; v.trail.past = young && t < T ? v.blast.age : 89;
          if (young && t < T) f.lights.push({ pos: mad(m.pos, m.dir, 24), color: mul([1, 0.5, 0.18], 4 + 9 * smooth(T * 0.5, T, t)), radius: 260 });
          else if (young && climb < 420) { v.trail.past = 0; v.trail.head = mad(m.pos, m.incoming, -climb); v.trail.length = Math.max(30, 520 - climb); f.lights.push({ pos: v.trail.head, color: mul([1, 0.7, 0.4], 16 * smooth(420, 200, climb)), radius: 300 }); drip({ kind: SPARK, shape: LINE, count: 420 * dt, pos: v.trail.head, size: v.trail.radius * 0.8, vel: mul(m.incoming, 40), spread: 9, life: 1.3, scale: 0.11, heat: 1 }); }
          continue;
        }
        // One blink of white, then the fireball itself lights the country for some seconds, rising and reddening.
        if (m.age < 0.5) f.lights.push({ pos: mad(m.pos, m.dir, 26), color: mul([1, 0.86, 0.68], 110 * e * Math.exp(-m.age * 11)), radius: 620 });
        if (m.age < 14) { const k = e * (15 * Math.exp(-m.age * 0.55) + 5.5 * smooth(3.5, 7, m.age) * smooth(14, 9, m.age)); f.lights.push({ pos: mad(m.pos, m.dir, 24 + 46 * (1 - Math.exp(-m.age / 6))), color: mul([1, 0.46, 0.15], k), radius: 420 }); }
        if (m.age < 45 && m.depth <= 3) f.lights.push({ pos, color: mul([1, 0.32, 0.08], 7 * e * Math.exp(-m.age * 0.07) * smooth(45, 25, m.age)), radius: 80 });
        if (m.age < 7) drip({ kind: EMBER, shape: DISC, count: 420 * dt * smooth(7, 2, m.age), pos: m.pos, size: 18, vel: Z, spread: 6, up: 26, out: 8, life: 6, scale: 0.09, heat: 1.1 });
        // Once the great cloud thins, smoke still rises from the walls; it leaves the molten floor in view. (Earlier it would hang as a grey lid before the fire.)
        if (m.age > 10 && m.age < 40 && m.depth <= 3) drip({ kind: SMOKE, shape: RING, count: 20 * dt * smooth(10, 15, m.age) * smooth(40, 22, m.age), pos: m.pos, size: m.radius * 0.82, vel: Z, spread: 0.8, up: 4, out: -1.5, life: 6, scale: 1.5, heat: 0.5 * Math.exp(-m.age * 0.1) });
        if (m.age > 1 && m.age < 45 && m.depth <= 3) drip({ kind: EMBER, shape: DISC, count: 70 * dt * smooth(45, 10, m.age), pos: m.pos, size: m.radius * 0.6, vel: Z, spread: 1.5, up: 7, life: 5, scale: 0.05, heat: 1 });
        if (m.age > 8 && m.age < 90) drip({ kind: STEAM, shape: BOIL, count: 420 * dt, pos: m.pos, size: m.radius * 0.95, vel: Z, spread: 0.6, up: 3, life: 6.5, scale: 1.7 });
        // The front passing the camera: a gust full of grit.
        const near = m.blast - R * 2 * Math.asin(Math.min(1, len(sub(norm(f.cam.pos), m.dir)) / 2));
        if (Math.abs(near) < 22 && f.zoom < 0.25) {
          const eye = norm(f.cam.pos), out = norm(tangent(sub(eye, m.dir), eye));
          drip({ kind: CLOD, shape: DISC, count: 1500 * dt, pos: norm(mad(eye, out, -14 / R)), size: 26, vel: mul(out, 30), spread: 8, up: 7, life: 2.2, scale: 0.035 });
          drip({ kind: DUST, shape: DISC, count: 70 * dt, pos: norm(mad(eye, out, -20 / R)), size: 30, vel: mul(out, 26), spread: 4, up: 4, life: 2.6, scale: 1.1 });
          drip({ kind: SPRAY, shape: SHORE, count: 900 * dt, pos: norm(mad(eye, out, -20 / R)), size: 34, vel: mul(out, 24), spread: 4, up: 5, life: 1.6, scale: 0.5 });
        }
      }
      for (const m of s.meteors) {
        const alt = len(m.pos) - R, inAir = clamp(1 - alt / (AIR_TOP * 1.3), 0, 1), back = mul(m.vel, -1);
        // Its light runs over the land ahead of it and swells until it hits.
        const close = smooth(1.9, 0, m.eta - m.t); f.lights.push({ pos: m.pos, color: mul([1, 0.68, 0.38], 1.5 + 12 * inAir + 26 * close * close), radius: 330 + 430 * close });
        drip({ kind: SPARK, shape: LINE, count: (260 + 700 * inAir) * dt, pos: m.pos, size: m.radius * 1.3, vel: back, spread: 20 + 16 * inAir, life: 1.9, scale: 0.15, heat: 1.2 });
        drip({ kind: EMBER, shape: LINE, count: 160 * dt, pos: m.pos, size: m.radius * 1.6, vel: back, spread: 7, life: 4.5, scale: 0.13, heat: 1.1 });
      }
      let n = 0;
      for (const c of s.chunks) {
        if (!c.alive || ++n > 30) continue;
        if (n % 2 === f.index % 2) drip({ kind: SPARK, shape: LINE, count: 1.6, pos: c.pos, size: c.size * 0.6, vel: mul(c.vel, -1), spread: 3, life: 1.1, scale: 0.07, heat: 1 });
      }
      // Fires near the camera: births are proposed at random places, the shader keeps those that burn.
      if (s.stats.burning > 0.002) {
        const c = f.cam.pos, view = norm(c), far = 26 + 200 * f.zoom, mid = norm(mad(view, tangent(f.cam.fwd, view), (0.8 * far) / R));
        for (const [size, k] of [[far * 0.5, 1], [far * 2.2, 2.2]]) {
          drip({ kind: FLAME, shape: FIRES, count: 5200 * dt, pos: mid, size, vel: Z, spread: 0.8, up: 1.5, life: 0.95, scale: 0.9 * k });
          drip({ kind: SMOKE, shape: FIRES, count: 700 * dt, pos: mid, size, vel: Z, spread: 0.6, up: 3, life: 6, scale: 1.5 * k, heat: 0.55 });
          drip({ kind: EMBER, shape: FIRES, count: 1200 * dt, pos: mid, size, vel: Z, spread: 1.5, up: 5, life: 3.2, scale: 0.035, heat: 1 });
        }
      }
      // Tools throw earth about.
      const b = s.brush;
      if (b.power > 0.05 && (b.tool === 'raise' || b.tool === 'dig')) {
        const g = b.tool === 'raise', q = b.power * dt * Math.min(3, b.radius / 14), sc = Math.sqrt(b.radius / 14);
        drip({ kind: CLOD, shape: DISC, count: 420 * q, pos: b.dir, size: b.radius * (g ? 0.75 : 0.5), vel: Z, spread: 1.6, up: g ? 8 : 12, out: g ? 2.5 : 5, life: 2.6, scale: 0.12 * sc });
        drip({ kind: DUST, shape: DISC, count: 60 * q, pos: b.dir, size: b.radius * (g ? 0.9 : 0.6), vel: Z, spread: 0.6, up: g ? 1.6 : 3.5, out: g ? 1.5 : 2, life: 3.2, scale: 1.3 * sc });
        // Avalanches of dust run off the flanks, and rocks come down with them.
        if (g) drip({ kind: DUST, shape: RING, count: 95 * q, pos: b.dir, size: b.radius * rnd(0.55, 1.05), vel: Z, spread: 0.8, up: 0.9, out: 6.5 * sc, life: 4.6, scale: 1.9 * sc });
        for (shed += (g ? 13 : 9) * q; shed > 1; shed--) if (rolls.length < 80) {
          const t = rotate(norm(tangent([0.31, 0.77, 0.55], b.dir)), b.dir, rnd(0, 6.2832)), d = norm(mad(b.dir, t, (b.radius * rnd(0.15, g ? 0.75 : 0.9)) / R)), w = s.ground(d), size = rnd(0.32, 1) ** 2 * 1.15 * sc;
          if (w.water < 0.3) rolls.push({ pos: mul(d, R + w.h + size * 0.4), vel: mad(mul(t, rnd(1.5, 4) * sc), d, g ? rnd(2, 5.5) : rnd(5, 9)), size, seed: rnd(0, 100), spin: rnd(0, 6), age: 0, life: rnd(5, 9) });
        }
      }
      for (let i = rolls.length - 1; i >= 0; i--) {
        const q = rolls[i], d = norm(q.pos), w = s.ground(d), low = R + w.h + q.size * 0.45, r = len(q.pos); q.age += dt;
        q.vel = mad(q.vel, d, -14 * dt); q.pos = mad(q.pos, q.vel, dt); q.spin += (len(q.vel) / Math.max(0.3, q.size)) * dt * 0.8;
        if (r < low + 0.05) {
          const into = dot(q.vel, w.normal); if (r < low) q.pos = mul(d, low);
          if (into < 0) { if (into < -5) parts.emit({ kind: DUST, shape: DISC, count: 3, pos: d, size: q.size, vel: Z, spread: 1, up: 1.5, life: 1.8, scale: 0.5 + q.size * 0.5 }); q.vel = mad(q.vel, w.normal, -into * 1.32); }
          q.vel = mul(q.vel, Math.exp(-dt * (len(q.vel) < 2.5 ? 2.6 : 0.55)));
        }
        if (q.age > q.life || w.water > q.size) rolls.splice(i, 1);
      }
      weather.update(f, s);
      parts.update(f, s.wind);
    },
  };
}
