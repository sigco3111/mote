/**
 * The living planet: water, weather, forests, fire, towns, the tools and the meteor. All state lives on the GPU; this file is the
 * conductor. Extra read-outs for src/fx are in SimX.
 */
import './seed';
import { AIR_TOP, brushAt, type Bus, type Frame, MIGHT, type PlanetState, R, type Sim, type ToolId, type World } from '../contracts';
import { whenReady, type GL } from '../gl/gl';
import { clamp, cross, dot, len, mad, mix3, mul, norm, rotate, sub, tangent, type Vec3 } from '../math';
import { cubeUv } from '../gl/cube';
import { card } from '../perf/card';
import { BANDS, CRATER, DIG, HEAL, HEAT, Land, type LifeInput, PIT, RAISE, SETTLE } from './land';
import { capRects } from './grid';
import { Mirror, type PlanetStats } from './mirror';
import { Water, type WaterInput } from './water';

export interface RainCell { dir: Vec3; radius: number; power: number; held: number; age: number; next: number; gift: number; seed: number; swift: number; heavy: number; own?: boolean } // own = a power draws the curtain and the lightning of this one itself
export interface Chunk { pos: Vec3; vel: Vec3; size: number; heat: number; age: number; alive: boolean; seed: number }
export interface Meteor { from: Vec3; pos: Vec3; vel: Vec3; radius: number; target: Vec3; t: number; eta: number; entered: boolean; seed: number; energy: number; bits: Array<{ off: Vec3; size: number }> }
export interface Impact { dir: Vec3; pos: Vec3; incoming: Vec3; age: number; energy: number; radius: number; depth: number; ground: number; tilt: Vec3; seed: number; wave: number; blast: number; done: number; waved: boolean }
export interface Bolt { from: Vec3; to: Vec3; age: number; life: number; seed: number }
export interface SimX extends Sim {
  readonly stone: { side: number };
  readonly cells: RainCell[];
  readonly chunks: Chunk[];
  readonly meteors: Meteor[];
  readonly impacts: Impact[];
  readonly bolts: Bolt[];
  readonly drizzle: number;
  readonly wind: Vec3;
  readonly brush: { dir: Vec3; radius: number; tool: ToolId; power: number };
  readonly stats: PlanetStats;
  at(d: Vec3): [number, number];
  readonly debug: { water: Water; land: Land; mirror: Mirror; cubeUv: typeof cubeUv; fx?: unknown[] };
}

const rnd = (a = 1, b = 0): number => b + Math.random() * (a - b);
const arc = (a: Vec3, b: Vec3): number => R * 2 * Math.asin(Math.min(1, len(sub(a, b)) / 2));

export function createSim(gl: GL, bus: Bus): Sim {
  const N = card.phone ? 512 : 1024; // a phone: 1.2 m between two points of the ground instead of 0.6, a quarter of the memory and of the work
  const clean = (): void => { gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST); gl.colorMask(true, true, true, true); };
  whenReady(clean);
  const land = new Land(gl, N), water = new Water(gl, N >> 1, land.terrain, land.surf.tex);
  whenReady(() => land.compose(water));
  whenReady(() => { land.edit(SETTLE, [0, 1, 0], 1, 1, [0, 1, 0, 0]); }, true); // a stroke that changes nothing: the first draw of a shader is slow
  const mirror = new Mirror(gl, land, water), start: PlanetStats = { ...mirror.stats };
  whenReady(() => Object.assign(start, mirror.stats));
  const state: PlanetState = { surf: land.surf.tex, life: land.life.tex, size: N };

  const cells: RainCell[] = [], chunks: Chunk[] = [], meteors: Meteor[] = [], impacts: Impact[] = [], bolts: Bolt[] = [];
  const seeds: Array<{ dir: Vec3; radius: number; power: number }> = [];
  const wind: Vec3 = norm([0.2, 1, 0.1]);
  /** Tools have weight: they swell when pressed and ease out after release. */
  const stroke = { tool: 'raise' as ToolId, dir: [0, 1, 0] as Vec3, radius: 14, power: 0, held: 0, seed: 1, told: true, rumble: 0 };
  const settle: Array<{ dir: Vec3; radius: number; left: number }> = [];
  /** Craters the planet remembers: their walls stay bare. */
  const pits: Array<{ dir: Vec3; radius: number }> = [];
  const zero: Vec3 = [0, 1, 0];
  let time = 0, dust = 0, haze = 0, drizzle = 0, zoom = 0, turn = 0, pick = 0, storm: Vec3 = zero, stormPower = 0;
  let blast: { dir: Vec3; front: number; power: number } | null = null, eye: Vec3 = [0, R, 0], view = { fwd: [0, 0, -1] as Vec3, up: [0, 1, 0] as Vec3, fov: 1, aspect: 1.6 };

  // ---- The hands of the powers. Ground edits wait for the next update, lists last for one frame.
  type Spot = { dir: Vec3; radius: number; power: number };
  const work: Array<() => void> = [], strips: Array<Spot & { seed: number; ash: number }> = [], gifts: Spot[] = [], pushes: Array<{ dir: Vec3; radius: number; head: number }> = [];
  const rings: Array<{ dir: Vec3; front: number; height: number; reach: number }> = [], shocks: Array<{ dir: Vec3; front: number; power: number; age: number }> = [];
  let heal: { dir: Vec3; radius: number; speed: number } | null = null;
  const slide = (dir: Vec3, radius: number): void => { settle.push({ dir, radius: radius * 1.6, left: 1.5 }); mirror.touch(dir, radius); };
  const world: World = {
    lift(dir, radius, speed, dt) {
      const d = norm(dir), r = clamp(radius, 2, 90);
      work.push(() => {
        if (speed > 0) land.edit(RAISE, d, r, r * 1.5, [speed * dt, 7.3, 0, 0]); else land.edit(DIG, d, r, r * 1.3, [-speed * dt, 0, 0, 0]);
        slide(d, r);
      });
    },
    heat(dir, radius, heat) { const d = norm(dir), r = clamp(radius, 1, 90); work.push(() => { land.edit(HEAT, d, r, r * 1.5, [clamp(heat, 0, 2.2), 0, 0, 0]); }); },
    strip(dir, radius, power, ash) { strips.push({ dir: norm(dir), radius, power: clamp(power, 0, 1), seed: 0, ash: clamp(ash, 0, 1) }); },
    bless(dir, radius, power) { gifts.push({ dir: norm(dir), radius, power: clamp(power, 0, 1) }); },
    press(dir, radius, head) { pushes.push({ dir: norm(dir), radius: clamp(radius, 4, 120), head: clamp(head, -60, 70) }); },
    ring(dir, height, reach = 905) { if (rings.length > 2) rings.shift(); rings.push({ dir: norm(dir), front: 20, height: clamp(height, 0.2, 12), reach: clamp(reach, 60, 905) }); },
    rain(dir, radius, power, haste = 1) {
      const d = norm(dir);
      let c = cells.find((x) => arc(x.dir, d) < radius * 1.5);
      if (!c) { if (cells.length >= 4) cells.shift(); c = { dir: d, radius, power: 0.02, held: 0, age: 0, next: 1.4, gift: 0, seed: rnd(9), swift: 0.55 * haste, heavy: 0.014 }; cells.push(c); }
      c.swift = 0.55 * haste; c.own = haste > 1; c.dir = norm(mix3(c.dir, d, 0.06)); c.radius += (radius - c.radius) * 0.05; c.held = Math.max(c.held, 0.25); if (c.power > power) c.power = Math.max(power, c.power - 0.01);
    },
    dust(amount) { haze = clamp(haze + amount, 0, 1.25); },
    mend(dir, radius, inner, speed, dt) {
      const d = norm(dir), r = clamp(radius, 4, 170);
      work.push(() => { land.edit(HEAL, d, r, r * 1.12, [1 - Math.exp(-speed * dt), inner, 1 - Math.exp(-2.5 * dt), 0]); mirror.touch(d, r); });
      gifts.push({ dir: d, radius: r, power: -1 }); heal = { dir: d, radius: Math.min(190, r * 1.7 + 25), speed: 1.6 }; // the water calms ahead of the land
      for (const list of [pits, settle]) for (let i = list.length - 1; i >= 0; i--) if (arc(list[i].dir, d) < r) list.splice(i, 1); // forgotten
      for (const m of impacts) if (m.wave < 905 && arc(m.dir, d) < r + 60) m.wave = 905; // nothing drives the great wave any more: it stops and sinks back
    },
    bolt(dir) { strikeAt(norm(dir)); },
    shock(dir, power) { if (shocks.length > 3) shocks.shift(); shocks.push({ dir: norm(dir), front: 0, power: clamp(power, 0, 1), age: 0 }); },
    block(pos, vel, size) { if (chunks.length < 160) chunks.push({ pos, vel, size: clamp(size, 0.2, 4), heat: 1, age: 0, alive: true, seed: rnd(100) }); },
  };

  const stone = { side: 0 }; // a film wants it from the left (-1) or from the right (1); 0 = as it comes
  function launch(target: Vec3): void {
    if (meteors.length >= 6) return;
    const dir = norm(target), [h, w] = mirror.at(dir), hit = mul(dir, R + h + w);
    // Comes in obliquely from beyond the target and to one side, so that it crosses the sky in front of the viewer.
    let away = tangent(sub(hit, eye), dir);
    if (len(away) < 1) away = cross(dir, [0.3, 0.9, 0.2]);
    const chance = Math.random() < 0.5 ? -1 : 1, side = stone.side || chance, az = rotate(norm(away), dir, side * rnd(1.15, 0.7)), up = rnd(0.85, 0.65);
    let back = norm(mad(mul(az, Math.cos(up)), dir, Math.sin(up))), eta = rnd(6.4, 5.9), speed = 165, from = mad(hit, back, speed * eta);
    if (zoom > 0.42) {
      // From space the stone starts close to the viewer, in an upper corner. A picture is convex: with both ends inside it, so is the whole path.
      const far = len(sub(hit, eye)), v = view, high = Math.tan(v.fov / 2), wide = high * Math.min(v.aspect, 1), deep = clamp(far * 0.16, 34, 120), right = norm(cross(v.fwd, v.up)), top = cross(right, v.fwd);
      from = mad(mad(mad(eye, v.fwd, deep), right, side * wide * deep * 0.66), top, high * deep * 0.70);
      back = norm(sub(from, hit)); eta = clamp(len(sub(from, hit)) / 165, 3.4, 5.2); speed = len(sub(from, hit)) / eta;
    }
    const bits = Array.from({ length: 7 }, () => ({ off: [rnd(1, -1), rnd(1, -1), rnd(1, -1)] as Vec3, size: rnd(0.35, 0.12) }));
    meteors.push({ from, pos: from, vel: mul(back, -speed), radius: 7 * MIGHT.now ** 0.8, target: dir, t: 0, eta, entered: false, seed: rnd(100), energy: MIGHT.now, bits });
    bus.emit('meteorLaunch', { target: hit, eta });
  }

  function strike(m: Meteor): void {
    const [h, w] = mirror.at(m.target), pos = mul(m.target, R + h + w), e = m.energy, radius = 25 * e ** 0.6;
    // The ground is hardly ever level. A plane through eight places round the middle: a wide hole in a slope stays a hole and does not pile up its lower side into a hill.
    const side = norm(tangent([0.31, 0.77, 0.55], m.target)); let tilt: Vec3 = [0, 0, 0], mean = 0;
    for (let i = 0; i < 8; i++) { const t = rotate(side, m.target, (i * Math.PI) / 4), [q] = mirror.at(norm(mad(m.target, t, radius / R))); mean += q / 8; tilt = mad(tilt, t, q / (4 * radius)); }
    tilt = mul(tilt, Math.min(1, 0.5 / Math.max(1e-6, len(tilt))));
    impacts.push({ dir: m.target, pos, incoming: norm(m.vel), age: 0, energy: e, radius, depth: w, ground: Math.min(h, mean), tilt, seed: rnd(50), wave: 26, blast: 0, done: 0, waved: false });
    if (impacts.length > 6) impacts.shift();
    if (w < 3) { pits.push({ dir: m.target, radius }); if (pits.length > 6) pits.shift(); }
    haze = Math.min(1.25, haze + 0.76 * e);
    // Glowing blocks thrown out on ballistic arcs; where they land they burn.
    const t0 = norm(tangent([0.31, 0.77, 0.55], m.target)), n = w > 6 ? 18 : 46;
    for (let i = 0; i < n; i++) {
      const az = rotate(t0, m.target, rnd(Math.PI * 2)), el = rnd(1.25, 0.6), v = rnd(66, 24) * (0.75 + 0.25 * e);
      const lean = mad(az, tangent(m.vel, m.target), 0.0022);
      chunks.push({ pos: mad(mad(pos, az, rnd(14, 3)), m.target, 2), vel: mad(mul(lean, Math.cos(el) * v), m.target, Math.sin(el) * v), size: rnd(1.9, 0.5) ** 1.3, heat: 1, age: 0, alive: true, seed: rnd(100) });
    }
    bus.emit('impact', { pos, energy: Math.min(1, e) });
    bus.emit('shake', { amount: 1 * clamp(260 / (60 + len(sub(pos, eye))), 0.15, 1) });
  }

  function flash(c: RainCell): void {
    const t = norm(tangent([rnd(1, -1), rnd(1, -1), rnd(1, -1)], c.dir));
    strikeAt(norm(mad(c.dir, t, (rnd(0.8) * c.radius) / R)));
  }

  function strikeAt(d: Vec3): void {
    const t = norm(tangent([rnd(1, -1), rnd(1, -1), rnd(1, -1)], d)), [h, w] = mirror.at(d);
    const to = mul(d, R + h + w), from = mul(norm(mad(d, t, rnd(0.05, -0.05))), R + 62);
    bolts.push({ from, to, age: 0, life: rnd(0.55, 0.35), seed: rnd(100) });
    bus.emit('lightning', { pos: to });
    bus.emit('thunder', { distance: len(sub(to, eye)) });
  }

  function edits(dt: number): void {
    for (const job of work.splice(0)) job();
    const s = stroke;
    s.held -= dt;
    s.power = clamp(s.power + dt * (s.held > 0 ? 4.5 : -3.2), 0, 1);
    if (s.power > 0 && dt > 0) {
      const k = s.power * s.power * (3 - 2 * s.power), big = s.radius / 14;
      if (s.tool === 'raise' || s.tool === 'dig') {
        const pos = mul(s.dir, R + mirror.at(s.dir)[0]);
        if (!s.told && s.power > 0.85) { s.told = true; bus.emit('power', { tool: s.tool, phase: 'strike', pos, power: 0.6 }); }
        if ((s.rumble -= dt) < 0) { s.rumble = 0.3; bus.emit('shake', { amount: 0.16 * k * Math.sqrt(big) * clamp(40 / (20 + len(sub(pos, eye))), 0, 1) }); }
      }
      if (s.tool === 'raise') {
        land.edit(RAISE, s.dir, s.radius, s.radius * 1.5, [k * 7.5 * dt * Math.sqrt(big), s.seed, 0, 0]);
        settle.push({ dir: s.dir, radius: s.radius * 1.6, left: 1.5 });
      } else if (s.tool === 'dig') {
        land.edit(DIG, s.dir, s.radius * 0.8, s.radius * 1.2, [k * 6 * dt * Math.sqrt(big), 0, 0, 0]);
        settle.push({ dir: s.dir, radius: s.radius * 1.5, left: 1.5 });
      }
    }
    for (const m of impacts) {
      if (m.age > 2.2) continue;
      const wet = clamp(m.depth / 14, 0, 0.6), k = 1 - Math.exp(-dt * 5.5), grow = clamp(m.age / 0.5, 0, 1);
      land.edit(CRATER, m.dir, m.radius, m.radius * 3.6, [k * grow, m.ground, 14 * m.energy ** 0.42 * (1 - wet), m.seed], [clamp(m.age * 3, 0, 1) * (1 - wet), dt * 1.25 * Math.exp(-m.age * 1.4), 4.8 * Math.min(1, m.energy ** 0.42) * (1 - wet), 0], m.tilt); // twice the stone: a wider hole, not a higher wall
      if (m.age + dt > 2.2) settle.push({ dir: m.dir, radius: m.radius * 2, left: 3 });
    }
    // Loose ground keeps sliding for a moment; overlapping spots are merged.
    if (settle.length) {
      const last = settle[settle.length - 1];
      for (let i = settle.length - 2; i >= 0; i--) if (arc(settle[i].dir, last.dir) < last.radius * 0.35) settle.splice(i, 1);
      for (const q of settle.slice(-3)) land.edit(SETTLE, q.dir, q.radius, q.radius, [1, 1.05, 0, 0]);
      for (let i = settle.length - 1; i >= 0; i--) if ((settle[i].left -= dt) <= 0) settle.splice(i, 1);
    }
  }

  function heavens(dt: number, player: Vec3, sun: Vec3): void {
    for (let i = meteors.length - 1; i >= 0; i--) {
      const m = meteors[i];
      m.t += dt;
      const [h, w] = mirror.at(m.target), hit = mul(m.target, R + h + w), k = clamp(m.t / m.eta, 0, 1);
      m.pos = mix3(m.from, hit, k);
      if (!m.entered && len(m.pos) < R + AIR_TOP * 1.15) { m.entered = true; bus.emit('meteorEntry', { pos: m.pos }); }
      if (k >= 1) { meteors.splice(i, 1); strike(m); }
    }
    blast = null;
    while (impacts.length && impacts[0].age > 100) impacts.shift();
    for (const m of impacts) {
      // The blinding flash passes at full speed; time slows when there is something to see.
      if (m.age < 0.22 && m.age + dt >= 0.22) bus.emit('slowmo', { scale: 0.28, seconds: 1.5 });
      m.age += dt;
      m.blast += dt * (55 + 165 * Math.exp(-m.age * 1.6));
      if (m.age > 0.35) m.wave += dt * 20.5;
      if (m.blast < Math.PI * R) { const p = Math.min(1.5, m.energy) / Math.sqrt(1 + (m.blast / 85) ** 2); if (!blast || p > blast.power) blast = { dir: m.dir, front: m.blast, power: p }; }
      if (!m.waved && m.wave > arc(m.dir, player) - 24 && m.wave < 900) {
        for (let a = 0; a < 8 && !m.waved; a++) {
          const d = norm(mad(player, rotate(norm(tangent([0.3, 0.8, 0.5], player)), player, a * 0.785), 26 / R)), [h, w] = mirror.at(d);
          if (h + w > 0.9 && w > 0.6 && h < 3) { m.waved = true; bus.emit('wave', { pos: mul(d, R + h + w), height: h + w }); }
        }
      }
    }
    for (let i = shocks.length - 1; i >= 0; i--) {
      const s = shocks[i], p = s.power / Math.sqrt(1 + (s.front / 85) ** 2); s.age += dt; s.front += dt * (55 + 165 * Math.exp(-s.age * 1.6));
      if (s.front > Math.PI * R) shocks.splice(i, 1); else if (!blast || p > blast.power) blast = { dir: s.dir, front: s.front, power: p };
    }
    for (const c of chunks) {
      if (!c.alive) continue;
      c.age += dt;
      const up = norm(c.pos);
      c.vel = mad(c.vel, up, -14 * dt); c.pos = mad(c.pos, c.vel, dt); c.heat = Math.exp(-c.age * 0.12);
      const d = norm(c.pos), [h, w] = mirror.at(d);
      if (len(c.pos) < R + h + w && dot(c.vel, up) < 0) {
        c.alive = false;
        c.pos = mul(d, R + h + w);
        if (w > 0.8) bus.emit('splash', { pos: c.pos, size: c.size });
        else { land.edit(PIT, d, 1.2 + c.size * 1.3, 4 + c.size * 3, [0.5 + c.size * 0.55, 1.25, 0, 0]); mirror.touch(d, 5); }
      }
    }
    for (let i = chunks.length - 1; i >= 0; i--) if (!chunks[i].alive && (chunks[i].age += dt) > 30) chunks.splice(i, 1);
    // Dust climbs after an impact, hangs, then rain washes it out.
    haze *= Math.exp(-dt * (haze > 0 ? 0.022 + 0.030 * smooth(0, 1, drizzle / 0.002) : 0));
    // The first seconds stay clear: the cloud has to climb before it spreads round the planet.
    const young = impacts.reduce((a, m) => Math.min(a, m.age), 99);
    dust += (Math.min(1, haze) - dust) * (1 - Math.exp(-dt * (haze > dust ? 0.008 + 0.11 * smooth(6, 19, young) : 0.5)));
    let wet = 0;
    for (const m of impacts) wet = Math.max(wet, m.energy * smooth(27, 38, m.age) * smooth(74, 58, m.age));
    drizzle += (wet * 0.0009 - drizzle) * (1 - Math.exp(-dt * 0.5));
    for (const m of impacts) if (m.done === 0 && m.age > 26) {
      m.done = 1;
      cells.push({ dir: m.dir, radius: 85, power: 0.05, held: 26, age: 0, next: 2, gift: 0, seed: rnd(9), swift: 0.4, heavy: 0.004 });
      cells.push({ dir: norm(mad(player, tangent(sub(m.dir, player), player), 0.12)), radius: 60, power: 0.05, held: 20, age: 0, next: 4, gift: 0, seed: rnd(9), swift: 0.4, heavy: 0.004 });
      if (cells.length > 4) cells.splice(0, cells.length - 4);
    }
    // Rain cells.
    stormPower = 0;
    for (let i = cells.length - 1; i >= 0; i--) {
      const c = cells[i];
      c.age += dt; c.held -= dt;
      // The visitor's rain is there at once; the weather after an impact gathers slowly.
      c.power = clamp(c.power + dt * (c.held > 0 ? (c.power < 0.6 ? c.swift : Math.min(c.swift, 0.7)) : -0.18), 0, 1);
      if (c.held <= 0) c.dir = norm(mad(c.dir, cross(wind, c.dir), (dt * 1.5) / R));
      if (c.power > 0.55 && (c.next -= dt) < 0) { c.next = rnd(5.5, 1.6); flash(c); }
      if (c.power > stormPower) {
        // The cloud leans towards the sun, so that its shadow falls where it rains.
        const h = dot(sun, c.dir), t = tangent(sun, c.dir), l = len(t), far = h > 0.03 ? Math.min(40, (38 * l) / h) : 0;
        stormPower = c.power; storm = l > 1e-3 ? norm(mad(c.dir, t, far / (l * R))) : c.dir;
      }
      if (c.power <= 0 && c.held <= 0) cells.splice(i, 1);
    }
    for (let i = bolts.length - 1; i >= 0; i--) if ((bolts[i].age += dt) > bolts[i].life) bolts.splice(i, 1);
    for (let i = seeds.length - 1; i >= 0; i--) if ((seeds[i].power -= dt * 0.11) <= 0) seeds.splice(i, 1);
  }

  // ---- The same slow life for a weak graphics chip (Frame.lean): every frame a small, even helping, first where something happens.
  const taken: Array<Spot & { seed: number; ash?: number; left: number }> = [], given: Array<Spot & { left: number }> = [], late = [0, 0, 0, 0, 0, 0];
  let scene: number[] = []; // faces on which something happens
  /** What a power does in one frame only would miss the strip of ground that has its turn a moment later: it is kept until every strip has seen it. */
  const keep = <T extends Spot & { left: number }>(list: T[], x: T): void => { const i = list.findIndex((o) => arc(o.dir, x.dir) < x.radius * 0.4 && Math.sign(o.power) === Math.sign(x.power)); if (i >= 0) list.splice(i, 1); list.unshift(x); };
  function thrifty(dt: number, mine: number, player: Vec3, inp: WaterInput, restless: boolean, wet: boolean[]): void {
    for (const list of [taken, given]) for (let i = list.length - 1; i >= 0; i--) if ((list[i].left -= dt) <= 0) list.splice(i, 1);
    for (const s of strips) keep(taken, { ...s, left: 0.45 });
    for (const g of gifts) keep(given, { ...g, left: 0.45 });
    const edited = land.dirty.slice(), hot = new Set<number>(), at = (d: Vec3, r: number): void => { for (const q of capRects(d, r, N)) for (let b = Math.floor((q.y * BANDS) / N); b <= Math.floor(((q.y + q.h - 1) * BANDS) / N); b++) hot.add(q.face * BANDS + b); };
    at(player, 20);
    for (const m of impacts) if (m.age < 40) at(m.dir, m.radius * (m.age < 6 ? 4 : 2));
    for (const l of [taken, given, seeds, cells]) for (const s of l) at(s.dir, s.radius);
    for (let i = 0; i < 6; i++) if (mirror.hot[i]) for (let b = 0; b < BANDS; b++) hot.add(i * BANDS + b);
    scene = [...new Set([...hot].map((k) => Math.floor(k / BANDS)))];
    if (restless || turn % 4 === 0) {
      // Three helpings go to the places where something happens, the fourth round the planet; the two maps of a strip follow each other.
      const n = pick >> 1, list = [...hot], k = n % 4 < 3 ? list[(n - (n >> 2)) % list.length] : (n >> 2) % (6 * BANDS), face = Math.floor(k / BANDS);
      const life: LifeInput = { time, wind, rain: cells.map((c, i) => ({ ...inp.rain[i], gift: c.gift })), drizzle, dust, seed: seeds, blast, scar: [...impacts.filter((m) => m.age < 2.5 && m.depth < 6).slice(-3).map((m) => ({ dir: m.dir, radius: m.radius, power: m.energy, seed: m.seed })), ...taken], bless: given, pit: pits };
      land.sip(face, k % BANDS, pick & 1, life);
      if (restless && pick & 1) land.dirty[face] = true;
      pick++;
    }
    turn++;
    strips.length = gifts.length = pushes.length = 0; heal = null;
    // The picture of the ground: at once under the visitor and where it has just been shaped, the other faces one after the other.
    const now = new Set<number>(), want = (i: number): boolean => land.dirty[i] || mirror.busy[i] || wet[i];
    for (let i = 0; i < 6; i++) { late[i]++; if (edited[i] && now.size < 2) now.add(i); }
    if (want(mine) && (edited[mine] || turn % 2)) now.add(mine);
    let old = -1; for (let i = 0; i < 6; i++) if (!now.has(i) && (want(i) || late[i] > 240) && (old < 0 || late[i] > late[old])) old = i;
    if (old >= 0 && now.size < 2) now.add(old);
    for (const i of now) late[i] = 0;
    land.compose(water, [...now]);
  }

  const sim: SimX = {
    state, stone, cells, chunks, meteors, impacts, bolts, wind, brush: stroke, stats: mirror.stats,
    get drizzle() { return drizzle; },
    get storm() { return storm; }, get stormPower() { return stormPower; }, get dust() { return dust; }, get blast() { return blast; },
    get meteor() { const m = meteors[0]; return m ? { pos: m.pos, vel: m.vel, radius: m.radius } : null; },
    get vitals() {
      const s = mirror.stats;
      return { forest: clamp(s.forest / (start.forest || 1), 0, 1), lights: clamp(s.lights / (start.lights || 1), 0, 1), water: clamp(s.water / (start.water || 1), 0, 1) };
    },
    world,
    debug: { water, land, mirror, cubeUv },
    at: (d) => mirror.at(d),
    ground: (d) => mirror.ground(d),
    raycast: (o, d) => mirror.raycast(o, d),
    useTool(tool, target, _dt, first) {
      const dir = norm(target), size = 1 + 4.2 * zoom * zoom;
      if (tool === 'meteor') { if (first) launch(target); return; }
      if (first) { stroke.seed = rnd(40); if (stroke.tool !== tool || arc(stroke.dir, dir) > 25) stroke.power = 0; if (tool === 'raise' || tool === 'dig') { stroke.told = false; bus.emit('power', { tool, phase: 'gather', pos: target, power: 0.5 }); } }
      stroke.dir = first || stroke.tool !== tool ? dir : norm(mix3(stroke.dir, dir, 0.35));
      stroke.tool = tool; stroke.radius = brushAt(len(sub(target, eye)), zoom); stroke.held = 0.05;
      if (tool === 'rain') {
        // The cloud (src/render) is about 70 m wide, so the rain under it stays between 40 m and that.
        const wide = Math.min(72, 40 * size);
        let c = cells.find((x) => arc(x.dir, dir) < wide * 1.1);
        if (!c) { if (cells.length >= 4) cells.shift(); c = { dir, radius: wide, power: 0.02, held: 0, age: 0, next: 1.1, gift: 1, seed: rnd(9), swift: 2.6, heavy: 0.018 }; cells.push(c); }
        c.gift = 1; c.dir = norm(mix3(c.dir, dir, 0.06)); c.radius += (wide - c.radius) * 0.05; c.held = 7;
      } else if (tool === 'seed') {
        let c = seeds.find((x) => arc(x.dir, dir) < 8 * size);
        if (!c) { if (seeds.length >= 4) seeds.shift(); c = { dir, radius: 19 * size, power: 0 }; seeds.push(c); }
        c.power = Math.min(1, c.power + 0.05);
      }
    },
    update(f: Frame) {
      const dt = f.dt;
      time += dt; zoom = f.zoom; eye = f.cam.pos; view = { fwd: f.cam.fwd, up: f.cam.up, fov: f.cam.fovY, aspect: f.width / Math.max(1, f.height) };
      clean();
      gl.activeTexture(gl.TEXTURE0);
      mirror.poll();
      const player = norm(f.player.pos);
      heavens(dt, player, f.sun);
      for (let i = rings.length - 1; i >= 0; i--) if ((rings[i].front += dt * 20.5) > rings[i].reach) rings.splice(i, 1);
      edits(dt);
      const inp: WaterInput = {
        rain: cells.map((c) => ({ dir: c.dir, radius: c.radius, rate: c.heavy * c.power })),
        push: [...pushes, ...impacts.filter((m) => m.age < 0.9 && m.depth > 1).map((m) => ({ dir: m.dir, radius: m.radius * 1.25, head: 70 * m.energy * smooth(0.9, 0.3, m.age) }))],
        wave: [...impacts.filter((m) => m.age > 0.35 && m.wave < 905).map((m) => ({ dir: m.dir, front: m.wave, height: m.energy * (7.6 - 4.6 * clamp((m.wave - 60) / 460, 0, 1)) * smooth(905, 760, m.wave) })), ...rings.map((g) => ({ dir: g.dir, front: g.front, height: g.height * smooth(g.reach, g.reach * 0.773, g.front) }))],
        dry: impacts.filter((m) => m.age < 36 && m.depth < 3).map((m) => ({ dir: m.dir, radius: m.radius * 1.05 })),
        mend: heal, drizzle, sea: clamp((start.water - mirror.stats.water) / (start.water || 1), -0.02, 0.02) * 0.6,
      };
      const rainOn = [0, 1, 2, 3, 4, 5].map((f) => drizzle > 1e-5 || inp.push.length + inp.wave.length > 0 || cells.some((c) => capRects(c.dir, c.radius, N).some((q) => q.face === f)));
      if (f.lean) { if (dt > 0) water.lean(dt, land.terrain, inp, time, inp.push.length > 0 || heal !== null || inp.wave.some((w) => zoom < 0.5 && Math.abs(arc(w.dir, player) - w.front) < 110) ? 4 : inp.wave.length > 0 || stroke.power > 0 || strips.length > 0 || impacts.some((m) => m.age < 40) ? 2 : 1); }
      else if (dt > 0) {
        const n = Math.min(4, Math.max(1, Math.ceil(dt * 60 - 0.05)));
        for (let i = 0; i < n; i++) water.step(dt / n, land.terrain, inp, time);
      }
      const mine = faceOf(player), restless = cells.length + seeds.length + impacts.length + chunks.length + strips.length + gifts.length > 0 || drizzle > 1e-5 || mirror.stats.burning > 0;
      if (f.lean) thrifty(dt, mine, player, inp, restless, rainOn);
      else {
      if (restless || turn % 4 === 0) {
        const face = pick % 2 === 0 ? mine : (pick >> 1) % 6;
        pick++;
        land.slow(face, { time, wind, rain: cells.map((c, i) => ({ ...inp.rain[i], gift: c.gift })), drizzle, dust, seed: seeds, blast, scar: [...impacts.filter((m) => m.age < 2.5 && m.depth < 6).slice(-3).map((m) => ({ dir: m.dir, radius: m.radius, power: m.energy, seed: m.seed })), ...strips], bless: gifts, pit: pits });
        if (restless) land.dirty[face] = true;
      }
      turn++;
      strips.length = gifts.length = pushes.length = 0; heal = null;
      // Faces at rest keep their picture; every face is still renewed now and then.
      land.compose(water, [0, 1, 2, 3, 4, 5].filter((f) => land.dirty[f] || mirror.busy[f] || rainOn[f] || turn % 90 === f * 15));
      }
      const near: Array<[Vec3, number]> = [[player, 9]];
      if (stroke.power > 0) near.push([stroke.dir, 12]);
      mirror.request(time, near, f.lean ? { first: scene[turn % scene.length] ?? mine, restless: stroke.power > 0 || impacts.some((m) => m.age < 4) } : undefined);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    },
  };
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return sim;
}

const smooth = (a: number, b: number, x: number): number => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
function faceOf(d: Vec3): number {
  const x = Math.abs(d[0]), y = Math.abs(d[1]), z = Math.abs(d[2]);
  return x >= y && x >= z ? (d[0] > 0 ? 0 : 1) : y >= z ? (d[1] > 0 ? 2 : 3) : d[2] > 0 ? 4 : 5;
}
