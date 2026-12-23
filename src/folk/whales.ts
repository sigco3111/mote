/** Now and then, out where the sea is deep, a whale throws itself out of the water, turns over and comes down like a falling house. */
import { type Bus, type Frame, R } from '../contracts';
import { add, clamp, cross, mad, mul, norm, rotate, sub, tangent, type Vec3 } from '../math';
import { WHALE_BONES, whaleJ } from './beasts';
import { type Actor, type Figures, WIDE } from './figures';
import { rand, step } from './town';

const TIME = 4.3;
export class Whales {
  private me: Actor; private t = -1; private next = 14; private spot: Vec3 = [0, 1, 0]; private way: Vec3 = [1, 0, 0]; private roll = 1; private wet = 0; private size = 1;
  constructor(private figs: Figures, private bus: Bus, row: number) { this.me = { row, kind: 4, x: 0, y: 0, z: 0, r: 9, on: false }; figs.all.push(this.me); }

  /** Start one now, about there (test hook and director's cue). */
  breach(at: Vec3, way: Vec3): void { this.spot = norm(at); this.way = norm(tangent(way, this.spot)); this.t = 0; this.roll = Math.random() < 0.5 ? 1 : -1; this.size = rand(0.85, 1.1); this.wet = 0; }

  update(f: Frame): void {
    if (this.t < 0) {
      this.next -= f.dt; if (this.next > 0 || !f.started || f.zoom > 0.7) return; this.next = 5;
      const eye = norm(f.cam.pos), ahead = norm(tangent(f.cam.fwd, eye)); // somewhere in view, deep enough, not too far
      for (let k = 0; k < 10; k++) { const d = step(eye, rotate(ahead, eye, rand(-0.6, 0.6)), rand(65, 150)); if ([0, 1.57, 3.14, 4.71].every((a) => f.sim.ground(step(d, rotate(norm(tangent(ahead, d)), d, a), 7)).water > 7)) { this.breach(d, rotate(norm(tangent(ahead, d)), d, (Math.random() < 0.5 ? 1 : -1) * rand(1.1, 2))); this.next = rand(32, 75); break; } }
      if (this.t < 0) return;
    }
    this.t += f.dt; const t = this.t, k = t / TIME, s = this.size, g = f.sim.ground(this.spot), sea = R + g.h + g.water, y = -9 * s + 17.4 * s * t - 4.55 * s * t * t, along = (t - TIME / 2) * 3.1 * s, pos0 = step(this.spot, this.way, along), up = pos0, fw = norm(tangent(this.way, up));
    if (t > TIME) { this.t = -1; this.me.on = false; return; } this.me.on = true;
    const pitch = 1.25 - 1.95 * clamp((k - 0.08) / 0.84, 0, 1) ** 1.25, nose = norm(add(mul(fw, Math.cos(pitch)), mul(up, Math.sin(pitch)))), side0 = norm(cross(up, nose)), rl = this.roll * 1.5 * clamp((k - 0.25) / 0.6, 0, 1), side = rotate(side0, nose, rl), top = cross(nose, side), at = mul(up, sea + y);
    // water: a dome before it breaks, a crown when it does, the big one when it falls
    if (t > 0.25 && t < 0.75) f.sim.world.press(pos0, 6 * s, 1.6); if (y > -3 * s && this.wet === 0) { this.wet = 1; for (let i = 0; i < 3; i++) this.bus.emit('splash', { pos: mad(mul(up, sea), side0, (i - 1) * 2.2), size: 1 }); }
    if (this.wet === 1 && t > 1 && y < 1.8 * s) { this.wet = 2; for (let i = 0; i < 7; i++) this.bus.emit('splash', { pos: add(mul(up, sea), add(mul(side0, rand(-3, 3)), mul(fw, rand(-5, 5)))), size: 1 }); } if (this.wet === 2 && y < 1 && y > -4) f.sim.world.press(pos0, 8 * s, 2.4);
    this.me.x = at[0]; this.me.y = at[1]; this.me.z = at[2]; const D = this.figs.data; let o = this.me.row * WIDE * 4;
    const P: Vec3[] = [], X: Vec3[] = [], Y: Vec3[] = [], Z: Vec3[] = [], curve = 0.085 * Math.sin(k * 4.2 + 0.4), beat = 0.16 * Math.sin(t * 3.6);
    for (let b = 0; b < WHALE_BONES; b++) {
      const j = whaleJ(b), flip = b > 6, par = flip ? 1 : b - 1; if (b === 0) { P[0] = mad(at, nose, 3.4 * s); X[0] = side; Y[0] = top; Z[0] = nose; } else { const q = whaleJ(par), d = sub(j, q); P[b] = add(P[par], add(mul(X[par], d[0] * s), add(mul(Y[par], d[1] * s), mul(Z[par], d[2] * s)))); if (flip) { const e = (b === 7 ? 1 : -1) * (0.55 * Math.sin(t * 2.2 + 0.6) - 0.25); X[b] = rotate(X[par], Z[par], e); Y[b] = rotate(Y[par], Z[par], e); Z[b] = Z[par]; } else { const e = curve + beat * (b / 6) ** 2; X[b] = X[par]; Y[b] = rotate(Y[par], X[par], e); Z[b] = rotate(Z[par], X[par], e); } }
      const x = X[b], yy = Y[b], z = Z[b], p = P[b]; for (let r = 0; r < 3; r++, o += 4) { D[o] = x[r] * s; D[o + 1] = yy[r] * s; D[o + 2] = z[r] * s; D[o + 3] = p[r] - s * (x[r] * j[0] + yy[r] * j[1] + z[r] * j[2]); }
    }
    this.figs.touch(this.me.row);
  }
}
