/** How a body travels once its feet are off the ground: carried round a funnel, hung under the hole, thrown by a blast. Same for people and sheep. */
import { type Frame, GRAVITY, type Omen } from '../contracts';
import { add, cross, dot, len, mad, mul, norm, sub, tangent, type Vec3 } from '../math';
import { arc, pullAt } from '../powers/kit';

/** The whirl or the hole that has hold of this place, if any. */
function holder(f: Frame, p: Vec3): Omen | null { let best: Omen | null = null, d = 60; for (const o of f.omens) if ((o.kind === 'twister' || o.kind === 'hole') && o.pull && o.phase !== 'after') { const a = arc(p, o.dir); if (a < d) { d = a; best = o; } } return best; }

/** The first velocity: into the whirl sideways, not straight through its middle; otherwise the way it pushes. */
export function start(f: Frame, pos: Vec3, vel: Vec3, pull: Vec3, seed: number): Vec3 {
  const up = norm(pos), o = holder(f, pos); if (!o || o.kind !== 'twister') return add(vel, add(mul(pull, 0.055 * (0.7 + 0.6 * seed)), mul(up, 1.2 + 2.4 * seed * seed)));
  const out = norm(tangent(sub(up, o.dir), up)), round = cross(up, out), s = dot(pull, round) < 0 ? -1 : 1, r = Math.max(2, arc(up, o.dir)), inn = Math.max(1, -dot(pull, out)), v = Math.min(20, 0.62 * Math.sqrt(inn * r)); return add(mul(round, s * v), add(mul(out, -2.5), mul(up, 3 + 3 * seed)));
}

/** One step through the air: pull, weight, drag. seed makes some climb faster than others; much = how hard a blast takes hold of this body. */
export function ride(f: Frame, pos: Vec3, vel: Vec3, seed: number, dt: number, much = 1): { vel: Vec3; pull: number } {
  let pull = pullAt(f.omens, pos); const a0 = len(pull), up = norm(pos), sp = len(vel), rise = dot(vel, up), o = a0 > 3 ? holder(f, pos) : null;
  if (a0 > 3 && !o && f.omens.some((b) => (b.kind === 'meteor' || b.kind === 'volcano') && b.pull && b.phase !== 'after')) { const h = dot(pull, up), flat = tangent(pull, up); pull = add(mul(flat, much * (0.4 + 0.75 * ((seed * 3.7) % 1))), mul(up, h * much * (0.25 + 1.5 * ((seed * 9.1) % 1)))); } // the front passes everybody within a moment: what differs is how each one meets it
  let a = mad(mad(pull, up, -GRAVITY * 0.9), vel, -0.05 - 0.006 * sp);
  if (o?.kind === 'twister') { if (rise > 0) a = mad(a, up, -(1.4 + 2.6 * seed) * rise); const lim = 18 + 10 * ((seed * 7.7) % 1); if (sp > lim) a = mad(a, vel, (-7 * (sp - lim)) / sp); } // as fast as the wind, no faster: that keeps them in the round
  else if (o) a = mad(a, vel, -0.55);
  if (rise < -12) a = mad(a, up, (-12 - rise) * 5); // nobody falls harder than this
  let v = mad(vel, a, dt); const s = len(v); if (s > 44) v = mul(v, 44 / s); return { vel: v, pull: a0 };
}
