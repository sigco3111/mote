/**
 * What a villager's body does: every act writes the pose it would like to have; the figure eases into it. Walking is worked out from the
 * distance travelled, so feet stay where they stand. Angles: + pitch bows forward, + yaw turns left, arms forward / outward / turn / elbow.
 */
import { type Build, P, type Pose, stand, type Targets } from './rig';

export type Act =
  | 'stand' | 'talk' | 'listen' | 'stare' | 'point' | 'gasp' | 'cower' | 'panic' | 'chop' | 'sweep' | 'hoe' | 'fish' | 'hammer' | 'carry' | 'pour' | 'sit' | 'warm' | 'wave' | 'pray' | 'kneel'
  | 'dance' | 'cheer' | 'mourn' | 'air' | 'lie' | 'prone' | 'daze' | 'getup' | 'tread' | 'trip' | 'lead' | 'led' | 'brace' | 'peer' | 'perch' | 'pick' | 'lantern' | 'offer';

const TAU = Math.PI * 2, { sin, cos, max, min, abs } = Math;
const smooth = (a: number, b: number, x: number): number => { let t = (x - a) / (b - a); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };
/** Smooth noise, -1..1. */
export const drift = (t: number, s: number): number => sin(t * 1.0 + s * 17.3) * 0.5 + sin(t * 2.17 + s * 31.7) * 0.32 + sin(t * 0.43 + s * 7.9) * 0.4;

//             speed cadence stance lift  bob    sink   lean  arms  elbow
const GAIT = [[0, 0.6, 0.72, 0.03, 0.004, 0.012, 0.0, 0.1, 0.24], [0.8, 0.8, 0.67, 0.045, 0.012, 0.018, 0.02, 0.24, 0.26], [1.5, 1.05, 0.61, 0.06, 0.02, 0.026, 0.04, 0.42, 0.32], [2.4, 1.38, 0.52, 0.1, 0.02, 0.045, 0.08, 0.55, 0.6], [3.5, 1.5, 0.4, 0.17, -0.02, 0.055, 0.14, 0.7, 1.15], [5.5, 1.66, 0.31, 0.34, -0.034, 0.07, 0.22, 0.95, 1.45], [8, 1.95, 0.25, 0.46, -0.036, 0.08, 0.28, 1.1, 1.5]];
export const G = new Float64Array(9);
function gait(v: number): void { let i = 0; while (i < GAIT.length - 2 && v > GAIT[i + 1][0]) i++; const a = GAIT[i], b = GAIT[i + 1], t = min(1.2, (v - a[0]) / (b[0] - a[0])); for (let k = 0; k < 9; k++) G[k] = a[k] + (b[k] - a[k]) * t; }

/** The part of a villager that moves. */
export interface Mover { phase: number; act: Act; since: number; clock: number; seed: number; old: number; kind: number; lead: number; beat: number }

/** Legs and swing for a speed v (m/s of the pattern) in direction (vx, vz) of the body's own frame. Returns the new phase. */
export function walk(m: Mover, g: Build, q: Pose, t: Targets, v: number, vx: number, vz: number, turning: number, dt: number): void {
  const quick = g.kind === 2 ? 1.28 : 1, ve = v * (g.kind === 2 ? 1.5 : g.kind === 1 ? 1.06 : 1); gait(ve);
  const f = G[1] * quick, duty = G[2], go = smooth(0.08, 0.6, v), shuffle = smooth(0.35, 1.6, abs(turning)) * (1 - go), move = max(go, shuffle); m.phase = (m.phase + dt * f * move) % 1;
  const c = min(1.5, (v * duty) / f), ph = m.phase, run = smooth(2.4, 4.6, ve), S = t.slopeX, Z = t.slopeZ; let need = 0;
  for (let i = 0; i < 2; i++) {
    const s = i ? -1 : 1, a = (ph + i * 0.5) % 1, o = i * 4; let along: number, up = 0, pitch: number;
    if (a < duty) { const k = a / duty, off = (0.9 + 0.2 * run) * smooth(0, 1.4, ve), rise = 0.54 - 0.14 * run; along = c * (0.52 - k); pitch = k < 0.16 ? -0.28 * (1 - 0.8 * run) * (1 - k / 0.16) ** 2 * smooth(0, 1.2, ve) : k > rise ? off * ((k - rise) / (1 - rise)) ** 1.7 : 0; }
    else { const k = (a - duty) / (1 - duty), e = k * k * (3 - 2 * k); along = c * (-0.48 + e); up = G[3] * sin(Math.PI * k ** 0.8) * (g.kind === 2 ? 0.8 : 1); pitch = (0.9 + 0.2 * run) * smooth(0, 1.4, ve) * (1 - smooth(0, 0.7, k)) - 0.28 * (1 - 0.8 * run) * smooth(0.6, 1, k); }
    const idle = 1 - move, wide = (0.86 + 0.24 * idle - 0.35 * run) * g.leg, x = s * wide + along * vx * go, z = along * vz * go + s * 0.03 * idle;
    t.foot[o] = x; t.foot[o + 2] = z; t.foot[o + 1] = x * S + z * Z + up * move; t.foot[o + 3] = pitch * go;
    // hips come down until the longer leg reaches
    const cp = cos(pitch * go), sp = sin(pitch * go), piv = pitch > 0 ? 0.095 * g.r : -0.055 * g.r, hx = x - s * g.leg, hz = z + piv + g.J[49] * sp - piv * cp, hy = g.J[40] + q[P.hy] - t.foot[o + 1] - g.J[49] * cp - piv * sp, can = Math.sqrt(max(0.02, (g.thigh + g.shin) ** 2 * 0.992 - hx * hx - hz * hz)); if (a < duty || a > 0.94 || move < 0.5) need = max(need, hy - can);
  }
  const w = TAU * ph, mid = duty / 2, bob = G[4] * cos(2 * (w - TAU * mid)) * go;
  q[P.hy] += bob - G[5] * go; q[P.hy] -= max(0, need + bob); q[P.hx] += 0.02 * cos(w - TAU * mid) * go * (1 - 0.5 * run) + 0.012 * sin(m.clock * 0.5 + m.seed * 9) * (1 - go); q[P.hz] += 0.03 * run;
  q[P.px] += G[6] * 0.6 * go; q[P.cx] += G[6] * 0.4 * go; q[P.py] += -0.1 * cos(w) * go; q[P.sy] += 0.1 * cos(w) * go; q[P.cy] += 0.13 * cos(w - 0.3) * go; q[P.pz] -= 0.04 * cos(w - 1.2) * go * (g.kind === 1 ? 1.6 : 1); q[P.nx] -= G[6] * 0.7 * go;
  for (let i = 0; i < 2; i++) { const s = i ? -1 : 1, a = i ? P.aR : P.aL, sw = -s * cos(w - 0.28), hang = go * (1 - smooth(0.8, 1.8, max(q[a], q[a + 1]))); q[a] += (G[7] * sw * 0.85 - 0.08 * run) * hang; q[a + 3] += (G[8] - 0.24) * hang + 0.25 * G[7] * (0.5 + 0.5 * sw) * hang; if (hang > 0.01) { q[a + 1] += -0.03 * run + 0.04 * go; q[a + 2] += 0.3 * run; } } // raised arms do not pump
}

/** Write the act into q (starting from a quiet stand) and into the hand targets. k = s since it began. */
export function perform(m: Mover, g: Build, q: Pose, t: Targets): void {
  stand(q); const T = m.clock, k = m.since, s = m.seed, L = P.aL, A = P.aR, br = sin(T * 1.7 + s * 9), d = (n: number): number => drift(T, s + n), old = m.old;
  t.hand[3] = 0; t.hand[7] = 0;
  q[P.cx] = 0.02 - 0.014 * br; q[L + 1] += 0.01 * br; q[A + 1] += 0.01 * br; q[P.pz] = 0.03 * sin(T * 0.45 + s * 20);
  if (old) { q[P.px] += 0.1; q[P.sx] += 0.16; q[P.cx] += 0.2; q[P.nx] -= 0.34; q[P.hy] -= 0.035; q[L + 3] += 0.25; }
  switch (m.act) {
    case 'talk': { // hands do half of the talking
      const e = 0.5 + 0.5 * sin(T * 0.9 + s * 40), b = sin(T * 5.1 + s * 9), c = sin(T * 3.7 + s * 5); q[A] = 0.55 + 0.35 * e + 0.12 * b; q[A + 1] = 0.22 + 0.2 * c * e; q[A + 3] = 1.25 + 0.35 * c; q[A + 5] = 0.3 * b; q[L] = 0.25 + 0.4 * (1 - e) + 0.1 * c; q[L + 1] = 0.2; q[L + 3] = 0.75 + 0.55 * (1 - e) + 0.2 * b * (1 - e); q[P.nx] += 0.05 * b; q[P.nz] = 0.06 * c; q[P.cy] = 0.08 * c; break;
    }
    case 'listen': { const f = s * 7 % 1; if (f < 0.4) { q[L] = 0.5; q[L + 1] = 0.12; q[L + 2] = 0.95; q[L + 3] = 1.75; q[A] = 0.42; q[A + 1] = 0.12; q[A + 2] = 0.95; q[A + 3] = 1.85; } else if (f < 0.75) { q[A] = -0.12; q[A + 1] = 0.62; q[A + 2] = 0.75; q[A + 3] = 1.75; } q[P.nx] += 0.07 * max(0, sin(T * 2.2 + s * 9)) * smooth(0.2, 0.8, d(1)); q[P.nz] = 0.09 * sin(T * 0.6 + s * 4); break; }
    case 'stare': q[P.px] -= 0.05; q[P.cx] -= 0.1; q[L] = 0.2; q[L + 1] = 0.3; q[L + 3] = 0.65; q[A] = 0.16; q[A + 1] = 0.32; q[A + 3] = 0.6; q[P.hz] = -0.03; q[L + 4] = -0.3; q[A + 4] = -0.3; break;
    case 'point': q[P.px] -= 0.03; q[P.cx] -= 0.06; q[P.hz] = 0.02; q[L] = 0.12; q[L + 1] = 0.42; q[L + 3] = 0.85; t.hand[7] = 1; q[P.cy] = 0.12; q[A + 5] = 0.2; break;
    case 'gasp': q[P.px] -= 0.06; q[P.cx] -= 0.05; for (const a of [L, A]) { q[a] = 1.28; q[a + 1] = 0.12; q[a + 2] = 0.5; q[a + 3] = 2.35; } q[P.hz] = -0.05; q[P.hy] -= 0.02; break;
    case 'cower': { const u = 0.02 * sin(T * 17 + s * 9); q[P.free] = 1; q[P.slope] = 1; q[P.hy] = -(g.J[1] - g.y(0.33)); q[P.px] = 0.5; q[P.sx] = 0.45; q[P.cx] = 0.42 + u; q[P.nx] = 0.5; for (const l of [P.lL, P.lR]) { q[l] = 2.0; q[l + 1] = 0.13; q[l + 2] = 2.42; q[l + 3] = -0.1; } for (const a of [L, A]) { q[a] = 2.05 + u; q[a + 1] = 0.28; q[a + 2] = 0.9; q[a + 3] = 2.25; } break; }
    case 'panic': { const e = s * 13 % 1; if (e < 0.62) for (const a of [L, A]) { const w = sin(T * 8.5 + (a === L ? 0 : 2.2) + s * 9); q[a] = 0.3 + 0.3 * w; q[a + 1] = 2.58 + 0.32 * sin(T * 7.1 + a); q[a + 3] = 0.4 + 0.4 * abs(w); q[a + 4] = 0.35 * w; } else if (e < 0.8) for (const a of [L, A]) { q[a] = 2.0; q[a + 1] = 0.45; q[a + 2] = 0.8; q[a + 3] = 2.3; } q[P.nx] -= 0.05; q[P.cx] += 0.08; break; }
    case 'chop': { const c = (k * 0.62 + s) % 1, up = smooth(0, 0.42, c) * (1 - smooth(0.5, 0.6, c)), hit = smooth(0.5, 0.6, c) * (1 - smooth(0.75, 1, c)); q[P.px] = 0.16 - 0.2 * up + 0.28 * hit; q[P.cx] = 0.12 - 0.3 * up + 0.35 * hit; q[P.hy] = -0.05 - 0.11 * hit; q[P.nx] = 0.2; q[A] = 0.75 + 1.95 * up - 0.12 * hit; q[A + 1] = 0.05; q[A + 2] = 0.45; q[A + 3] = 0.5 + 0.95 * up - 0.3 * hit; q[A + 4] = 0.3 * up - 0.55 * hit; q[L] = q[A] - 0.05; q[L + 1] = 0.02; q[L + 2] = 0.62; q[L + 3] = q[A + 3] + 0.12; break; }
    case 'hammer': { const c = (k * 1.5 + s) % 1, up = smooth(0, 0.5, c) * (1 - smooth(0.6, 0.72, c)); q[P.cx] = 0.06; q[A] = 1.05 + 0.5 * up; q[A + 1] = 0.12; q[A + 3] = 0.75 + 1.05 * up; q[A + 4] = 0.2 - 0.4 * (1 - up); q[L] = 1.15; q[L + 1] = 0.05; q[L + 2] = 0.3; q[L + 3] = 0.55; q[P.cy] = -0.1 + 0.1 * up; break; }
    case 'sweep': { const w = sin(k * 3.1 + s * 9); q[P.px] = 0.12; q[P.cx] = 0.2; q[P.cy] = 0.32 * w; q[P.sy] = 0.12 * w; q[P.nx] = 0.32; q[A] = 0.62; q[A + 1] = 0.05 - 0.12 * w; q[A + 2] = 0.3; q[A + 3] = 1.0; q[A + 4] = -0.25; q[A + 5] = 0.3 * w; q[L] = 1.0; q[L + 1] = -0.05; q[L + 2] = 0.85; q[L + 3] = 1.35; break; }
    case 'hoe': { const c = (k * 0.55 + s) % 1, up = smooth(0, 0.45, c) * (1 - smooth(0.52, 0.64, c)), pull = smooth(0.66, 0.95, c); q[P.px] = 0.34 - 0.18 * up; q[P.cx] = 0.32 - 0.22 * up + 0.08 * pull; q[P.nx] = 0.1; q[P.hy] = -0.05; q[A] = 0.8 + 0.95 * up - 0.35 * pull; q[A + 1] = 0.08; q[A + 2] = 0.3; q[A + 3] = 0.55 + 0.5 * up + 0.4 * pull; q[A + 4] = -0.35; q[L] = q[A] + 0.12; q[L + 1] = 0.02; q[L + 2] = 0.6; q[L + 3] = 0.75 + 0.35 * up; break; }
    case 'fish': { const c = smooth(0.93, 0.98, sin(k * 0.31 + s * 9)); sit(q, g, 0.02, 0.95, 1.2); q[A] = 0.62 + 0.5 * c; q[A + 1] = 0.12; q[A + 3] = 1.15; q[A + 4] = 0.05 * sin(T * 1.3); q[L] = 0.62; q[L + 1] = 0.05; q[L + 2] = 0.6; q[L + 3] = 1.25; q[P.nx] = 0.15; q[P.cx] += 0.14 - 0.12 * c; break; }
    // a paper lantern as wide as the chest: both hands at its rim, then up after it until it is out of reach
    case 'lantern': for (const [o, x] of [[0, 0.24], [4, -0.24]]) { t.hand[o] = x; t.hand[o + 1] = 1.09 + 0.012 * sin(k * 2.1 + s * 9); t.hand[o + 2] = 0.42; t.hand[o + 3] = smooth(0, 0.45, k); } q[P.px] += 0.02; q[P.cx] += 0.03; q[P.nx] += 0.05; break;
    case 'offer': { const u = smooth(0, 0.75, k); for (const [o, x] of [[0, 0.24], [4, -0.24]]) { t.hand[o] = x * (1 + 0.5 * u); t.hand[o + 1] = 1.09 + 0.68 * u; t.hand[o + 2] = 0.42 - 0.08 * u; t.hand[o + 3] = 1 - smooth(1.0, 1.6, k); } q[P.px] -= 0.05 * u; q[P.cx] -= 0.1 * u; q[P.hy] += 0.012 * u; break; }
    case 'carry': q[A] = 0.03; q[A + 1] = 0.2; q[A + 3] = 0.08; q[P.sz] = 0.05; q[P.cz] = 0.05; q[L + 1] = 0.36; q[L + 3] = 0.4; break;
    case 'pour': { const c = (k * 0.75) % 1, back = smooth(0, 0.35, c) * (1 - smooth(0.42, 0.55, c)), out = smooth(0.42, 0.56, c) * (1 - smooth(0.7, 1, c)); q[P.cy] = -0.55 * back + 0.35 * out; q[P.sx] = 0.12 * out; q[P.hy] = -0.05; for (const a of [L, A]) { q[a] = 0.3 + 1.05 * out + 0.1 * back; q[a + 1] = 0.02; q[a + 2] = 0.45; q[a + 3] = 1.2 - 0.95 * out; q[a + 4] = 0.7 * out; } break; }
    case 'sit': sit(q, g, 0.03, 1.55, 1.75); q[L] = 0.85; q[L + 1] = 0.1; q[L + 2] = 0.35; q[L + 3] = 0.85; q[A] = 0.8; q[A + 1] = 0.12; q[A + 2] = 0.4; q[A + 3] = 0.95; q[P.cx] += 0.12; q[P.nz] = 0.08 * d(3); break;
    case 'perch': { // on a log: feet on the ground, elbows on the knees or hands towards the fire
      const u = 0.04 * sin(T * 1.1 + s * 9), w = s * 19 % 1; sit(q, g, 0.475 - g.y(0.115), 1.42, 1.38); q[P.px] = 0.02; for (const a of [L, A]) { if (w < 0.45) { q[a] = 0.98 + u; q[a + 1] = 0.06; q[a + 2] = 0.3; q[a + 3] = 0.62; q[a + 4] = 0.5; } else { q[a] = 0.62; q[a + 1] = 0.12; q[a + 2] = 0.45; q[a + 3] = 0.95 + u; } } q[P.cx] += w < 0.45 ? 0.16 : 0.24; q[P.nz] = 0.1 * d(3); q[P.nx] = -0.12; break;
    }
    case 'pick': { const c = (T * 0.16 + s) % 1, dn = smooth(0.1, 0.3, c) * (1 - smooth(0.62, 0.8, c)), w = 0.12 * sin(T * 3.3) * dn; q[P.px] = 0.62 * dn; q[P.sx] = 0.3 * dn; q[P.cx] = 0.25 * dn; q[P.nx] = 0.3 - 0.25 * dn; q[P.hy] = -0.2 * dn * g.y(1); q[P.hz] = -0.1 * dn; q[A] = 0.35 + 1.15 * dn + w; q[A + 1] = 0.12 + w; q[A + 3] = 0.7 - 0.5 * dn; q[L] = 0.35 + 0.5 * dn; q[L + 1] = 0.3; q[L + 2] = 0.3; q[L + 3] = 1.45; break; } // flowers into the basket
    case 'warm': { const u = 0.05 * sin(T * 1.3 + s * 9); sit(q, g, 0.03, 1.5, 1.7); for (const a of [L, A]) { q[a] = 1.15 + u; q[a + 1] = 0.12; q[a + 2] = 0.2; q[a + 3] = 0.55; q[a + 4] = 0.7; } q[P.cx] += 0.2; break; }
    case 'wave': { const w = sin(k * 8.2); q[A] = 0.22; q[A + 1] = 2.36 + 0.3 * w; q[A + 2] = 0; q[A + 3] = 0.42; q[A + 5] = 0.35 * w; q[P.pz] = 0.05; q[P.cz] = 0.07; q[P.hy] += 0.012 * abs(w); break; }
    case 'pray': { // down on the knees, arms to the one who came from the sky, then the forehead towards the ground
      const c = ((k + s * 5) * 0.21) % 1, bow = k < 1.6 ? 0 : smooth(0.5, 0.66, c) * (1 - smooth(0.82, 0.97, c)); knee(q, g, bow); for (const a of [L, A]) { q[a] = 2.45 - 1.05 * bow + 0.06 * d(a); q[a + 1] = 0.27 - 0.1 * bow; q[a + 2] = 0; q[a + 3] = 0.28 + 0.15 * bow; q[a + 4] = 0.45 * (1 - bow); } q[P.nx] -= 0.3 * (1 - bow); break;
    }
    case 'kneel': knee(q, g, 0.16); q[L] = 0.55; q[L + 1] = 0.04; q[L + 2] = 0.85; q[L + 3] = 1.55; q[A] = 0.55; q[A + 1] = 0.04; q[A + 2] = 0.85; q[A + 3] = 1.55; q[P.nx] = 0.35; break;
    case 'dance': { // everybody on the same beat: hop, sway, heads back when the arms go up
      const w = m.beat * 5, b = abs(sin(w)), in01 = smooth(0, 0.85, sin(m.beat * 1.15)); q[P.hy] = -0.05 + 0.075 * b; q[P.cz] = 0.1 * sin(w); q[P.pz] = 0.06 * sin(w); q[P.cx] = -0.06 - 0.1 * in01; q[P.nx] = -0.08 - 0.22 * in01; q[P.nz] = 0.1 * sin(w + 0.5); for (const a of [L, A]) { q[a] = 0.3 + 0.1 * in01; q[a + 1] = 1.15 + 1.1 * in01; q[a + 3] = 0.22; } break;
    }
    case 'cheer': { const h = max(0, sin(k * 6.3 + s * 9)); q[P.hy] = -0.07 * (1 - h) + 0.02 * h; for (const a of [L, A]) { q[a] = 0.2 + 0.18 * sin(k * 9 + a + s * 9); q[a + 1] = 2.6 + 0.2 * sin(k * 7 + a); q[a + 3] = 0.22 + 0.25 * (1 - h); q[a + 4] = 0.25 * sin(k * 11 + a); } q[P.cx] = -0.12; q[P.nx] = -0.2; break; }
    case 'mourn': q[P.px] = 0.06; q[P.sx] = 0.12; q[P.cx] = 0.2; q[P.nx] = 0.52; q[P.hy] = -0.02; if (s * 11 % 1 < 0.5) { q[A] = 1.02; q[A + 1] = 0.05; q[A + 2] = 0.7; q[A + 3] = 2.3; q[L] = 0.35; q[L + 1] = 0.05; q[L + 2] = 0.95; q[L + 3] = 1.5; } else { q[L] = 0.3; q[L + 2] = 0.7; q[L + 3] = 1.05; q[A] = 0.3; q[A + 2] = 0.7; q[A + 3] = 1.05; } break;
    case 'peer': q[P.px] = 0.16; q[P.sx] = 0.12; q[P.cx] = 0.12; q[P.nx] = 0.32; q[P.hy] = -0.03; q[P.hz] = 0.03; if (s * 17 % 1 < 0.45) { q[A] = 1.62; q[A + 1] = 0.55; q[A + 2] = 0.9; q[A + 3] = 2.15; } else { q[A + 1] = 0.35; q[A + 3] = 0.7; q[L + 1] = 0.35; q[L + 3] = 0.7; } break;
    case 'air': { // thrown about: limbs trail loosely, now and then a kick
      const f = 5.2 + 3 * s; q[P.free] = 1; q[P.px] = 0; q[P.sx] = 0.25 * sin(T * f * 0.5 + 1); q[P.cx] = 0.2 * sin(T * f * 0.6); q[P.cz] = 0.25 * sin(T * f * 0.4 + s * 9); q[P.nx] = 0.3 * sin(T * f * 0.7 + 2); q[P.ny] = 0.4 * sin(T * f * 0.5 + 4);
      for (const a of [L, A]) { const o = a === L ? 0 : 2.1; q[a] = 0.25 + 0.75 * sin(T * f + o); q[a + 1] = 1.6 + 0.85 * sin(T * f * 0.83 + o * 2); q[a + 3] = 0.55 + 0.45 * sin(T * f * 1.2 + o); q[a + 4] = 0.4 * sin(T * f * 1.4 + o); }
      for (const l of [P.lL, P.lR]) { const o = l === P.lL ? 0 : 2.6; q[l] = 0.45 + 0.75 * sin(T * f * 0.9 + o); q[l + 1] = 0.28 + 0.16 * sin(T * f * 0.7 + o); q[l + 2] = 0.75 + 0.6 * sin(T * f * 1.05 + o + 1); q[l + 3] = 0.5; } break;
    }
    case 'lie': lie(q, g, -1.5, br); break;
    case 'prone': lie(q, g, 1.45, br); break;
    case 'daze': { const w = sin(T * 2.6 + s * 9); sit(q, g, 0.03, 1.35, 0.9); q[P.cx] += 0.22; q[P.nx] = 0.32 + 0.14 * cos(T * 2.6 + s * 9); q[P.nz] = 0.26 * w; q[P.ny] = 0.2 * w; q[A] = 1.5; q[A + 1] = 0.3; q[A + 2] = 0.75; q[A + 3] = 2.2; q[L] = -0.35; q[L + 1] = 0.4; q[L + 3] = 0.15; q[P.sz] = 0.06 * w; break; }
    case 'getup': { const e = 1 - smooth(0.1, 1, k); q[P.hy] -= 0.42 * e * g.y(1); q[P.px] = 0.75 * e; q[P.cx] = 0.3 * e; q[P.nx] = -0.35 * e; for (const a of [L, A]) { q[a] = 0.9 * e + 0.05; q[a + 1] = 0.35; q[a + 3] = 0.3; } break; }
    case 'tread': { const w = T * 4.2 + s * 9; q[P.free] = 1; q[P.px] = 0.16; q[P.nx] = -0.3; for (const a of [L, A]) { const o = a === L ? 0 : Math.PI; q[a] = 1.15 + 0.35 * sin(w + o); q[a + 1] = 0.85 + 0.35 * cos(w + o); q[a + 3] = 0.55 + 0.3 * sin(w + o + 1); } for (const l of [P.lL, P.lR]) { const o = l === P.lL ? 0 : Math.PI; q[l] = 0.6 + 0.4 * sin(w * 0.8 + o); q[l + 1] = 0.25; q[l + 2] = 0.9 - 0.45 * sin(w * 0.8 + o); q[l + 3] = 0.5; } break; }
    case 'trip': { const e = smooth(0, 0.28, k) * (1 - smooth(0.55, 1.15, k)); q[P.free] = 0; q[P.hy] -= 0.5 * e * g.y(1); q[P.px] = 0.95 * e; q[P.cx] = 0.25 * e; q[P.nx] = -0.7 * e; for (const a of [L, A]) { q[a] = 1.75 * e + 0.4; q[a + 1] = 0.4; q[a + 3] = 0.3 + 0.5 * (1 - e); q[a + 4] = 0.8 * e; } break; }
    case 'lead': t.hand[3] = 0; q[A] = 0.4; q[A + 3] = 1.1; break;
    case 'led': q[P.nx] -= 0.1; break;
    case 'brace': q[P.px] = 0.28; q[P.cx] = 0.25; q[P.hy] = -0.13; q[P.nx] = 0.1; q[A] = 1.7; q[A + 1] = 0.05; q[A + 2] = 0.9; q[A + 3] = 1.7; q[L] = 0.4; q[L + 1] = 0.35; q[L + 3] = 1.0; break;
    default: { const e = smooth(0.35, 0.8, d(7)); if (m.kind !== 2) { q[A] = 0.04 - 0.16 * e; q[A + 1] += 0.45 * e; q[A + 2] += 0.55 * e; q[A + 3] += 1.45 * e; } q[P.nz] = 0.05 * d(3); }
  }
}
function sit(q: Pose, g: Build, h: number, thigh: number, kneeB: number): void { q[P.free] = 1; q[P.slope] = 0.8; q[P.hy] = -(g.J[1] - g.y(0.115) - h); q[P.px] = -0.12; q[P.sx] = 0.16; q[P.cx] = 0.12; q[P.nx] = 0; for (const [l, o] of [[P.lL, 0], [P.lR, 0.12]] as const) { q[l] = thigh + o - 0.12; q[l + 1] = 0.16; q[l + 2] = kneeB + o; q[l + 3] = 0.25; } }
function knee(q: Pose, g: Build, bow: number): void { q[P.free] = 1; q[P.slope] = 1; q[P.hy] = -(g.J[1] - g.thigh - (g.J[1] - g.J[40]) - 0.055 * g.r) - 0.17 * bow * g.r; q[P.hz] = -0.09 * bow; q[P.px] = 0.04 + 0.7 * bow; q[P.sx] = 0.02 + 0.3 * bow; q[P.cx] = 0.32 * bow - 0.05; for (const l of [P.lL, P.lR]) { q[l] = 0.06 + 1.1 * bow; q[l + 1] = 0.11; q[l + 2] = 1.58 + 0.42 * bow; q[l + 3] = 1.05; } }
function lie(q: Pose, g: Build, pitch: number, br: number): void { q[P.free] = 1; q[P.slope] = 1; q[P.hy] = -(g.J[1] - 0.125 * g.r); q[P.px] = pitch; q[P.cx] = 0.02 * br; q[P.nx] = pitch < 0 ? 0.12 : -0.1; q[P.ny] = 0.35; for (const a of [P.aL, P.aR]) { q[a] = pitch < 0 ? 0.1 : 2.3; q[a + 1] = a === P.aL ? 1.25 : 0.7; q[a + 3] = 0.35; } q[P.lL] = 0.06; q[P.lL + 1] = 0.22; q[P.lL + 2] = 0.1; q[P.lR] = 0.35; q[P.lR + 1] = 0.12; q[P.lR + 2] = 0.65; q[P.lL + 3] = q[P.lR + 3] = 0.55; }
/** How fast each act is taken up (1/s). */
export const RATE: Partial<Record<Act, number>> = { stare: 11, lantern: 8, offer: 14, point: 9, gasp: 13, cower: 9, panic: 10, air: 14, lie: 9, prone: 9, daze: 4.2, getup: 7, trip: 13, chop: 16, hammer: 18, hoe: 14, pour: 14, cheer: 14, dance: 12, brace: 12, pray: 4.6, kneel: 5, sit: 4, warm: 4, perch: 4, pick: 5, fish: 4, talk: 7 };
