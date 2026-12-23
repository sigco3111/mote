/** What a villager knows about the village: doors, square, well, wood piles, pier, fields, and which walls are in the way. */
import { type Frame, R, type Sim } from '../contracts';
import type { Village } from '../flora/village';
import { add, clamp, cross, dot, len, mad, mul, norm, sub, tangent, type Vec3 } from '../math';

type Item = Village['items'][number];
export interface Spot { dir: Vec3; look: Vec3 } // where to stand, what to face (unit vectors)
export const rand = (a = 0, b = 1): number => a + Math.random() * (b - a);
export const pick = <T>(l: T[]): T => l[Math.floor(Math.random() * l.length)];
/** Metres between two points or directions, straight. */
export const gap = (a: Vec3, b: Vec3): number => len(sub(a, b)) * (dot(a, a) < 4 ? R : 1);
/** Walk m metres from d along the unit tangent t. */
export const step = (d: Vec3, t: Vec3, m: number): Vec3 => norm(mad(d, t, m / R));

/** Can one walk from a to b without swimming? */
export const dry = (sim: Sim, a: Vec3, b: Vec3): boolean => { for (let i = 1; i < 9; i++) if (sim.ground(norm(add(mul(a, 1 - i / 9), mul(b, i / 9)))).water > 0.35) return false; return true; };

export class Town {
  readonly dir: Vec3; readonly tx: Vec3; readonly tz: Vec3;
  readonly houses: Item[]; readonly doors: Spot[] = []; readonly piles: Spot[] = []; readonly fields: Spot[] = []; readonly benches: Spot[] = []; /** Places out in the meadows one walks to: a view, flowers, the flock. */ readonly outs: Spot[] = [];
  readonly well: Spot; readonly rad: number; private camp: Vec3; /** Round the hearth: six on the logs, the others on the ground; and the same round the fire they light when the hearth is gone. */ readonly seats: Array<Spot & { log: boolean }> = [];
  pier: { a: Vec3; out: Vec3; long: number; item: Item; spots: Spot[] } | null = null;
  /** Straight distance from the eye, m; day = height of the sun, sine. */
  far = 1e9; day = 1; asleep = 0;

  constructor(readonly v: Village, sim: Sim, readonly id: number) {
    this.dir = v.dir; this.rad = v.rad; const c = v.dir; this.tx = norm(cross(Math.abs(c[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], c)); this.tz = cross(c, this.tx);
    this.houses = v.items.filter((i) => i.kind === 'house');
    this.houses.forEach((h, i) => { const at = v.doors?.[i], p = v.paths[i], d = at ? at.dir : p[p.length - 1], out = at ? at.out : norm(tangent(sub(d, h.dir), d)); this.doors.push({ dir: step(d, out, 0.35), look: step(d, out, 6) }); const s = cross(d, out); this.benches.push({ dir: step(step(d, s, 1.35), out, -0.1), look: step(d, out, 8) }); });
    const well = v.items.find((i) => i.kind === 'yard' && i.type === 4), wd = well ? well.dir : this.at(1, 0), wo = norm(tangent(sub(c, wd), wd)); this.well = { dir: step(wd, wo, 1.15), look: wd };
    for (const y of v.items) if (y.kind === 'yard' && y.type === 2) { const o = norm(tangent(y.fwd, y.dir)); const s = step(y.dir, o, 1.5); if (sim.ground(s).water < 0.02) this.piles.push({ dir: s, look: step(s, norm(tangent(sub(y.dir, s), s)), 1) }); }
    const deck = v.items.filter((i) => i.kind === 'pier');
    if (deck.length > 1) {
      const a = deck[0].dir, e = deck[deck.length - 1].dir, out = norm(tangent(sub(e, a), a)), side = cross(a, out), long = gap(a, e); this.pier = { a: step(a, out, -1), out, long: long + 1.9, item: deck[0], spots: [] };
      this.pier.spots.push({ dir: step(step(a, out, long + 0.55), side, 0.1), look: step(e, out, 20) }); for (const s of [1, -1]) this.pier.spots.push({ dir: step(step(a, out, long * (s > 0 ? 0.55 : 0.8)), side, s * 0.55), look: step(step(a, out, long * (s > 0 ? 0.55 : 0.8)), side, s * 12) });
    }
    for (const q of v.fields ?? []) for (let k = 0; k < 4; k++) { const x = rand(-0.8, 0.8) * q.half[0], z = rand(-0.8, 0.8) * q.half[1], d = norm(add(q.dir, add(mul(q.east, x / R), mul(q.north, z / R)))); if (q.crop === 'greens' || k < 1) this.fields.push({ dir: d, look: step(d, q.east, Math.random() < 0.5 ? 4 : -4) }); }
    for (let k = 0; k < 40 && this.fields.length < 4; k++) { const a = rand(0, 6.283), d = this.at(Math.cos(a) * rand(17, 27), Math.sin(a) * rand(17, 27)), g = sim.ground(d); if (g.water < 0.01 && g.h > 1.2 && dot(g.normal, d) > 0.94 && !this.wall(d, 1)) this.fields.push({ dir: d, look: this.near(d, 5) }); }
    for (let k = 0; k < 90 && this.outs.length < 12; k++) { const a = rand(0, 6.283), m = rand(23, 54), d = this.at(Math.cos(a) * m, Math.sin(a) * m), g = sim.ground(d); if (g.water < 0.01 && g.h > 1.2 && dot(g.normal, d) > 0.92 && !this.wall(d, 1.5) && dry(sim, this.dir, d) && this.outs.every((o) => gap(o.dir, d) > 7)) this.outs.push({ dir: d, look: Math.random() < 0.6 ? step(d, norm(tangent(sub(d, this.dir), d)), 30) : this.near(d, 20) }); }
    let f = this.at(2.2, 3.4); for (let k = 0; k < 12; k++) { const a = k * 0.55 + 0.4, q = this.at(Math.cos(a) * 4.6, Math.sin(a) * 4.6); if (!this.wall(q, 1.6) && gap(q, wd) > 2.6) { f = q; break; } } this.camp = f; this.settle(); 
  }
  /** Is the village's own hearth still there? */
  get hearth(): Item | null { const h = this.v.hearth; return h && h.stand > 0.99 ? h : null; }
  get fire(): Vec3 { return this.hearth?.dir ?? this.camp; }
  private had: Item | null = null;
  private settle(): void {
    this.seats.length = 0; const h = (this.had = this.hearth), c = this.fire;
    if (h) for (let i = 0; i < 3; i++) for (const s of [0.36, -0.36]) { const a = 0.6 + i * 2.1, x = Math.cos(a) * 1.75 - Math.sin(a) * s, z = Math.sin(a) * 1.75 + Math.cos(a) * s; this.seats.push({ dir: norm(add(h.dir, add(mul(h.right, x / R), mul(h.fwd, z / R)))), look: c, log: true }); }
    for (let i = 0; i < 10; i++) { const a = i * 0.628 + 0.25, m = h ? 2.75 + 0.35 * (i % 2) : 1.75 + 0.4 * (i % 2); this.seats.push({ dir: norm(add(c, add(mul(this.tx, (Math.cos(a) * m) / R), mul(this.tz, (Math.sin(a) * m) / R)))), look: c, log: false }); }
  }
  /** A place x, z metres from the middle of the square. */
  at(x: number, z: number): Vec3 { return norm(add(this.dir, add(mul(this.tx, x / R), mul(this.tz, z / R)))); }
  near(d: Vec3, m: number): Vec3 { const a = rand(0, 6.283); return norm(add(d, add(mul(this.tx, (Math.cos(a) * m) / R), mul(this.tz, (Math.sin(a) * m) / R)))); }
  /** A free, dry spot not far from d. */
  free(sim: Sim, d: Vec3, lo: number, hi: number): Vec3 { for (let k = 0; k < 9; k++) { const q = this.near(d, rand(lo, hi)); if (!this.wall(q, 0.7) && sim.ground(q).water < 0.05) return q; } return d; }

  /** The house whose walls (plus margin m) enclose d. */
  wall(d: Vec3, m: number): Item | null {
    for (const h of this.houses) { if (h.stand < 0.4) continue; const x = ((d[0] - h.dir[0]) * h.right[0] + (d[1] - h.dir[1]) * h.right[1] + (d[2] - h.dir[2]) * h.right[2]) * R; if (Math.abs(x) > h.half[0] + m) continue; const z = ((d[0] - h.dir[0]) * h.fwd[0] + (d[1] - h.dir[1]) * h.fwd[1] + (d[2] - h.dir[2]) * h.fwd[2]) * R; if (Math.abs(z) < h.half[1] + m) return h; }
    return null;
  }
  /** Room for a circle of dancers: nothing standing about, no crops. */
  open(d: Vec3, m: number): boolean {
    for (const q of this.v.fields ?? []) { const x = Math.abs(dot(sub(d, q.dir), q.east)) * R, z = Math.abs(dot(sub(d, q.dir), q.north)) * R; if (x < q.half[0] + m && z < q.half[1] + m) return false; }
    return this.v.items.every((i) => i.stand < 0.4 || gap(i.dir, d) > m + Math.min(i.rad, Math.max(...i.half)));
  }
  /** Height of the pier's planks at d, or null beside it. */
  deck(d: Vec3): number | null {
    const p = this.pier; if (!p) return null; const q = mul(sub(d, p.a), R), along = dot(q, p.out); if (along < -0.2 || along > p.long + 0.4) return null;
    return Math.abs(dot(q, cross(p.a, p.out))) < 1.15 ? p.item.y + 0.02 : null;
  }
  /** The next point on the way from a to b: on and off the pier only by its landward end. */
  via(a: Vec3, b: Vec3): Vec3 { const p = this.pier; if (!p) return b; const on = this.deck(a) !== null; return on === (this.deck(b) !== null) ? b : step(p.a, p.out, on ? -1 : 0.15); }
  /** Behind which house can one hide from a point? */
  shelter(from: Vec3, me: Vec3, danger: number): Spot | null {
    let best: Spot | null = null, score = 1e9;
    for (const h of this.houses) { if (h.stand < 0.98) continue; const away = norm(tangent(sub(h.dir, from), h.dir)), side = cross(h.dir, away), ax = Math.abs(dot(away, h.right)) * h.half[0] + Math.abs(dot(away, h.fwd)) * h.half[1], spot = step(step(h.dir, away, ax + 0.75), side, rand(-1.3, 1.3)), s = gap(spot, me) + rand(0, 8); if (gap(spot, from) > danger && s < score) { score = s; best = { dir: spot, look: h.dir }; } }
    return score < 42 ? best : null;
  }
  get ruins(): Item[] { return this.houses.filter((h) => h.stand < 0.97); }
  sense(f: Frame): void { this.far = len(sub(mul(this.dir, R + 6), f.cam.pos)); this.day = dot(this.dir, f.sun); this.asleep = clamp((0.04 - this.day) / 0.1, 0, 1); if (this.hearth !== this.had) this.settle(); }
}
