/** Sheep on the meadows by the villages: they graze, drift together, bolt as one flock, and fly like everybody else when something pulls. */
import { type Bus, type Frame, isGift, type Omen, R, type Sim } from '../contracts';
import { add, clamp, cross, dot, len, mad, mul, norm, rotate, sub, tangent, type Vec3 } from '../math';
import { arc, pullAt } from '../powers/kit';
import { SHEEP_J } from './beasts';
import type { Dust } from './dust';
import { type Actor, type Figures, LOOK, WIDE } from './figures';
import { ride, start } from './ride';
import { gap, rand, step, type Town } from './town';

interface Sheep extends Actor { pos: Vec3; up: Vec3; fwd: Vec3; vel: Vec3; h: number; n: Vec3; size: number; seed: number; phase: number; head: number; air: boolean; axis: Vec3; rate: number; basis: Float64Array; lying: number; fear: number; goal: Vec3 | null; next: number; black: boolean; shown: Vec3; lag: number }
interface Flock { home: Vec3; all: Sheep[]; calm: number }

export class Herd {
  readonly flocks: Flock[] = []; private count = 0; dust: Dust | null = null;
  constructor(private figs: Figures, private bus: Bus, private row: number, private rows: number) {}

  settle(towns: Town[], sim: Sim): void {
    for (const t of towns) {
      if (this.row + 7 > this.rows) break;
      let best: Vec3 | null = null, score = -1; for (let k = 0; k < 26; k++) { const a = rand(0, 6.283), m = rand(24, 40), d = t.at(Math.cos(a) * m, Math.sin(a) * m), g = sim.ground(d); if (g.water > 0 || g.h < 1.6 || t.wall(d, 3)) continue; const s = dot(g.normal, d) - m * 0.002; if (s > score) { score = s; best = d; } }
      if (!best || score < 0.9) continue; const f: Flock = { home: best, all: [], calm: 0 }, n = 6 + Math.floor(rand(0, 3.9));
      for (let i = 0; i < n && this.row < this.rows; i++) {
        const d = step(best, norm(tangent([rand(-1, 1), rand(-1, 1), rand(-1, 1)], best)), rand(0.5, 6)), lamb = i > n - 3, black = i === 2, s: Sheep = { row: this.row++, kind: 3, x: 0, y: 0, z: 0, r: 1.3, on: true, pos: mul(d, R + sim.ground(d).h), up: d, fwd: norm(tangent([rand(-1, 1), rand(-1, 1), rand(-1, 1)], d)), vel: [0, 0, 0], h: sim.ground(d).h, n: d, size: lamb ? rand(0.58, 0.68) : rand(0.92, 1.12), seed: Math.random(), phase: Math.random(), head: 1, air: false, axis: [1, 0, 0], rate: 0, basis: new Float64Array(9), lying: 0, fear: 0, goal: null, next: rand(0, 6), black, shown: [0, 0, 0], lag: 0 };
        const L = (s.row * WIDE + LOOK) * 4, D = this.figs.data; D[L + 8] = black ? -0.75 : rand(0.5, 1); D[L + 12] = black ? 0.02 : 0.06; D[L + 13] = black ? 0.018 : 0.045; D[L + 14] = black ? 0.016 : 0.036; D[L + 24] = s.seed; if (!black && Math.random() < 0.3) { D[L + 12] = 0.34; D[L + 13] = 0.26; D[L + 14] = 0.19; }
        f.all.push(s); this.figs.all.push(s);
      }
      this.flocks.push(f);
    }
  }

  update(f: Frame): void {
    this.count++;
    for (const k of this.flocks) {
      const far = len(sub(mul(k.home, R + 4), f.cam.pos)), close = far < 130 && f.zoom < 0.8, every = close ? 1 : far < 340 ? 8 : 40; if (this.count % every) continue; const dt = Math.min(0.4, f.dt * every);
      let om: Omen | null = null, w = 0.05; for (const o of f.omens) { if (isGift(o.kind) || o.phase === 'after') continue; const d = arc(k.home, o.dir), q = o.power * clamp((o.reach - d) / (o.reach * 0.5), 0, 1); if (q > w) { w = q; om = o; } }
      let c: Vec3 = [0, 0, 0]; for (const s of k.all) c = add(c, s.up); c = norm(c); k.calm = om ? 0 : k.calm + dt; const dog = gap(c, f.player.pos) < 9 || len(sub(f.player.pos, mul(c, R + 3))) < 7;
      for (const s of k.all) { this.one(s, k, c, om, dog, f, dt, close); }
    }
  }
  private one(s: Sheep, k: Flock, mid: Vec3, om: Omen | null, near: boolean, f: Frame, dt: number, close: boolean): void {
    s.lag += dt; if (s.air) { this.fly(s, f, dt); this.show(s, f, dt); return; }
    const pull = om ? pullAt(f.omens, mad(s.pos, s.up, 0.6)) : null; if (pull && len(pull) > 7 && (dot(pull, s.up) > 3 || len(pull) > 16)) { s.air = true; s.vel = start(f, s.pos, s.vel, pull, s.seed); s.axis = norm(add(cross(s.up, norm(mad(s.vel, s.up, 0.01))), [rand(-0.5, 0.5), rand(-0.5, 0.5), rand(-0.5, 0.5)])); s.rate = rand(3, 7); return; }
    if (s.lying > 0) { s.lying -= dt; this.show(s, f, dt); return; }
    const me = f.player.pos, scare = near && len(sub(me, s.pos)) < 6.5 && len(f.player.vel) > 1.2; s.fear = clamp(s.fear + (om ? dt * (1.2 + s.seed * 2) : scare ? dt * 1.5 : -dt * 0.35), 0, 1);
    let want: Vec3 = [0, 0, 0], v = 0;
    if (s.fear > 0.35) { const from = om ? om.dir : norm(me), out = norm(tangent(sub(s.up, from), s.up)); want = add(out, mul(tangent(sub(mid, s.up), s.up), R * 0.06)); want = rotate(want, s.up, 0.5 * Math.sin(f.time * 0.9 + k.all.length)); v = 6.2 * (0.8 + 0.4 * s.seed); }
    else { if (f.time > s.next) { s.next = f.time + rand(4, 13); s.goal = Math.random() < 0.55 ? null : step(k.home, norm(tangent([rand(-1, 1), rand(-1, 1), rand(-1, 1)], k.home)), rand(1, k.calm < 20 ? 5 : 9)); } if (s.goal && gap(s.goal, s.up) > 0.5) { want = tangent(sub(s.goal, s.up), s.up); v = gap(s.goal, s.up) > 14 ? 1.9 : 0.62; } }
    for (const o of k.all) { if (o === s) continue; const d = sub(s.pos, o.pos), m = len(d), r = 0.95 * (s.size + o.size) * 0.62; if (m < r && m > 1e-3) { want = add(want, mul(d, (1.3 * (r - m)) / m)); v = Math.max(v, 0.5); } }
    if (gap(s.pos, me) < 1) { want = add(want, sub(s.pos, me)); v = Math.max(v, 1.5); }
    const wl = len(want), goalV = wl > 1e-3 ? mul(want, v / wl) : ([0, 0, 0] as Vec3), a = 1 - Math.exp(-(s.fear > 0.35 ? 4.5 : 2.5) * dt); s.vel = tangent([s.vel[0] + (goalV[0] - s.vel[0]) * a, s.vel[1] + (goalV[1] - s.vel[1]) * a, s.vel[2] + (goalV[2] - s.vel[2]) * a], s.up);
    const next = norm(add(s.up, mul(s.vel, dt / R))); if (!close || (this.count + s.row) % 3 === 0) { const g = f.sim.ground(next); if (g.water > 0.35) { s.vel = mul(s.vel, -0.4); s.goal = k.home; } s.h = g.h; s.n = dot(g.normal, next) > 0.4 ? g.normal : next; } else s.h -= (dot(s.n, s.vel) / Math.max(0.4, dot(s.n, next))) * dt;
    s.up = next; const now = len(s.pos) - R; s.pos = mul(next, R + now + (s.h - now) * (1 - Math.exp(-20 * dt))); const sp = len(s.vel);
    if (sp > 0.12) { const d = norm(s.vel), l = cross(s.up, s.fwd), an = Math.atan2(dot(d, l), dot(d, s.fwd)); s.fwd = rotate(s.fwd, s.up, clamp(an * 6, -6, 6) * dt); } s.fwd = norm(tangent(s.fwd, s.up));
    if (close && sp > 3 && Math.random() < dt * 5) this.dust?.puff(s.pos, add(mul(s.vel, 0.15), mul(s.up, 0.5)), 0.24, 0.3);
    s.phase = (s.phase + dt * (sp > 2.5 ? 2.5 : 0.7 + sp * 1.1) * Math.min(1, sp * 3)) % 1; if (close && len(sub(s.pos, f.cam.pos)) > 20 && (this.count + s.row) & 1) { this.figs.shift(s.row, 12, s.pos[0] - s.shown[0], s.pos[1] - s.shown[1], s.pos[2] - s.shown[2]); s.shown = [...s.pos]; } else if (close || this.count % 24 === 0) this.show(s, f, Math.min(0.3, s.lag));
  }
  private fly(s: Sheep, f: Frame, dt: number): void {
    const go = ride(f, s.pos, s.vel, s.seed, dt); s.vel = go.vel; s.pos = mad(s.pos, s.vel, dt); s.up = norm(s.pos);
    const g = f.sim.ground(s.up), floor = R + g.h + g.water * 0.8 + 0.2; if (len(s.pos) < floor) { s.pos = mul(s.up, floor); const vn = Math.max(0, -dot(s.vel, s.up)), vt = mul(tangent(s.vel, s.up), Math.exp(-dt * 3) * (vn > 2 ? 0.7 : 1)); if (g.water < 0.1 && vn > 2.5) this.dust?.thud(s.pos, s.up, vn); if (g.water > 0.6 && vn > 2) this.bus.emit('splash', { pos: [...s.pos] as Vec3, size: 0.8 }); s.vel = mad(vt, s.up, vn > 3 ? vn * 0.35 : 0); s.rate = len(vt) / 0.4; if (len(vt) < 1.4 && vn < 3 && go.pull < 5) { s.air = false; s.lying = rand(1.2, 3); s.vel = [0, 0, 0]; s.fear = 1; s.h = g.h; s.n = g.normal; s.fwd = norm(tangent([s.basis[2], s.basis[5], s.basis[8]], s.up)); s.pos = mul(s.up, R + g.h); return; } }
    for (let c = 0; c < 3; c++) { const q = rotate([s.basis[c], s.basis[c + 3], s.basis[c + 6]], s.axis, s.rate * dt); s.basis[c] = q[0]; s.basis[c + 3] = q[1]; s.basis[c + 6] = q[2]; }
  }

  private show(s: Sheep, f: Frame, dt: number): void {
    const J = SHEEP_J, sp = len(s.vel), run = clamp((sp - 1.5) / 2.5, 0, 1), go = clamp(sp * 2.5, 0, 1), w = s.phase * 6.2832, t = f.time, graze = s.air || s.lying > 0 || s.fear > 0.2 || sp > 0.3 ? 0 : Math.sin(t * 0.21 + s.seed * 30) > -0.35 ? 1 : 0; s.head += (graze - s.head) * (1 - Math.exp(-3 * dt)); s.x = s.pos[0]; s.y = s.pos[1]; s.z = s.pos[2]; s.shown = [...s.pos]; s.lag = 0;
    if (!s.air) { const n = norm(mad(s.up, s.n, 1.2)), z = norm(tangent(s.fwd, n)), x = cross(n, z), b = s.basis, k = s.lying > 0.6 ? 0.15 : 1 - Math.exp(-(s.lying > 0 ? 5 : 20) * dt), want = s.lying > 0.6 ? [n[0], -x[0], z[0], n[1], -x[1], z[1], n[2], -x[2], z[2]] : [x[0], n[0], z[0], x[1], n[1], z[1], x[2], n[2], z[2]]; for (let i = 0; i < 9; i++) b[i] += (want[i] - b[i]) * k; const u = norm([b[1], b[4], b[7]]), zz = norm(tangent([b[2], b[5], b[8]], u)), xx = cross(u, zz); b[0] = xx[0]; b[3] = xx[1]; b[6] = xx[2]; b[1] = u[0]; b[4] = u[1]; b[7] = u[2]; b[2] = zz[0]; b[5] = zz[1]; b[8] = zz[2]; }
    const D = this.figs.data, o0 = s.row * WIDE * 4, kick = s.air ? 1 : 0, P: number[][] = [], Rm: number[][] = [], hop = (0.05 * Math.abs(Math.sin(w)) + 0.08) * run, rock = 0.13 * Math.sin(w + 0.6) * run;
    const rx = (a: number): number[] => { const c = Math.cos(a), q = Math.sin(a); return [1, 0, 0, 0, c, -q, 0, q, c]; }, ry = (a: number): number[] => { const c = Math.cos(a), q = Math.sin(a); return [c, 0, q, 0, 1, 0, -q, 0, c]; }, mm = (a: number[], b: number[]): number[] => { const r = new Array<number>(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[j + 3] + a[i * 3 + 2] * b[j + 6]; return r; };
    const bone = (b: number, parent: number, m: number[]): void => { if (parent < 0) { P[b] = [0, J[1] + hop - J[1], 0]; Rm[b] = m; P[b] = [0, J[1] + hop, 0]; return; } const a = Rm[parent], x = J[b * 3] - J[parent * 3], y = J[b * 3 + 1] - J[parent * 3 + 1], z = J[b * 3 + 2] - J[parent * 3 + 2]; P[b] = [P[parent][0] + a[0] * x + a[1] * y + a[2] * z, P[parent][1] + a[3] * x + a[4] * y + a[5] * z, P[parent][2] + a[6] * x + a[7] * y + a[8] * z]; Rm[b] = mm(a, m); };
    const chew = 0.05 * Math.sin(t * 5 + s.seed * 9) * s.head, look = (1 - s.head) * 0.5 * Math.sin(t * 0.6 + s.seed * 20); bone(0, -1, rx(rock)); bone(1, 0, mm(ry(look * 0.4), rx(1.05 * s.head - 0.15 * run))); bone(2, 1, mm(ry(look), rx(0.35 * s.head + chew + 0.12 * run - 0.1)));
    for (let i = 0; i < 4; i++) { const front = i < 2, ph = run > 0.5 ? (front ? 0 : 3.4) + (i % 2) * 0.55 : (front ? 0 : 1.57) + (i % 2) * 3.1416, sw = Math.sin(w + ph), a = (0.32 + 0.4 * run) * sw * go + kick * 0.8 * Math.sin(t * 9 + i * 1.9 + s.seed * 9), k = Math.max(0, Math.cos(w + ph)) * (0.55 + 0.5 * run) * go + kick * 0.5; bone(3 + i, 0, rx(-a)); bone(7 + i, 3 + i, rx(front ? k : k * 0.8)); }
    bone(11, 0, rx(0.25 + 0.2 * Math.sin(t * 7 + s.seed * 9) * (s.fear > 0.3 ? 1 : 0.2)));
    const at = s.air ? mad(s.pos, [s.basis[1], s.basis[4], s.basis[7]], -0.6 * s.size) : s.lying > 0.6 ? mad(s.pos, s.up, 0.24 * s.size) : s.pos, B = s.basis, q = s.size, lay = s.lying > 0.6 ? -0.6 : 0; let o = o0;
    for (let b = 0; b < 12; b++) { const a = Rm[b], jx = J[b * 3], jy = J[b * 3 + 1], jz = J[b * 3 + 2], tx = P[b][0] - (a[0] * jx + a[1] * jy + a[2] * jz), ty = P[b][1] - (a[3] * jx + a[4] * jy + a[5] * jz) + lay, tz = P[b][2] - (a[6] * jx + a[7] * jy + a[8] * jz); for (let r = 0; r < 3; r++, o += 4) { const x = B[r * 3] * q, y = B[r * 3 + 1] * q, z = B[r * 3 + 2] * q; D[o] = x * a[0] + y * a[3] + z * a[6]; D[o + 1] = x * a[1] + y * a[4] + z * a[7]; D[o + 2] = x * a[2] + y * a[5] + z * a[8]; D[o + 3] = at[r] + x * tx + y * ty + z * tz; } }
    this.figs.touch(s.row);
  }
}
