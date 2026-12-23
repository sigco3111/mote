/**
 * The body language of the powers. A spell is a row of key poses; every part of the body follows its key through a spring of its own, so
 * a move starts in the frame of the press, parts overlap and overshoot a little, and the next spell can cut in at any moment.
 *
 * Space of a key: the body frame with the origin between the feet, metres: x = left, y = up, z = ahead (towards the target).
 * The pole leaves the pack and is the staff: `at` = the point of its grip, `up` = towards the lantern, `hook` = where its crook bends to.
 */
import type { ToolId } from '../contracts';
import { mul, type Vec3 } from '../math';
import { lerp, ramp, sat } from './quat';

/** The colour of each power: lantern, palms, thread, glasses. */
export const TOOL_LIGHT: Record<ToolId, Vec3> = { volcano: [1.0, 0.36, 0.08], twister: [0.72, 0.82, 0.92], storm: [0.55, 0.72, 1.0], wave: [0.2, 0.75, 0.95], hole: [0.62, 0.36, 1.0], life: [0.5, 1.0, 0.42], mend: [1.0, 0.84, 0.42], feast: [1.0, 0.62, 0.24], raise: [1.0, 0.55, 0.2], dig: [0.95, 0.72, 0.36], rain: [0.3, 0.62, 1.0], seed: [0.42, 1.0, 0.38], meteor: [1.0, 0.27, 0.1] };

/** One foot: left, height of the sole, ahead, heel up (rad). */
type Sole = [number, number, number, number];
/** A hand: a place for the palm, or a number = holding the staff this far above (+) or below its grip. */
type Hand = Vec3 | number;
export interface Key {
  /** The whole figure hangs this far above the ground. */
  lift: number;
  hip: Vec3;
  /** The trunk: bowed forward, twisted to the left, tipped to the left; the head on top of the gaze: forward. */
  bow: number; twist: number; tip: number; nod: number;
  hands: [Hand, Hand];
  /** Where the open palms face. */
  palms: [Vec3, Vec3];
  fists: [number, number];
  feet: [Sole, Sole];
  staff: { at: Vec3; up: Vec3; hook: Vec3 };
}
export type Eyes = 'at' | 'sky' | 'omen' | 'hands' | 'crown' | 'orb' | 'free';
/** What a spell wants in this moment. */
export interface Shot {
  key: Key;
  /** Spring of the body (rad/s) and its damping. */
  w: number; z?: number;
  eyes: Eyes;
  /** How much of his power shows: lantern, palms, thread, updraught. 0..1 and beyond in a flash. */
  power: number;
  /** Light thread from the lantern: 0 none, 1 taut. `sky`: it goes up to the thing that is coming instead of to the spot. */
  thread?: number; sky?: boolean; palm?: 0 | 1; // palm: it starts in the left (0) or right (1) hand
  spin?: number; // rad/s, the staff twirls about the upright
  shake?: number; // m, straining muscles
  slip?: number; // m, pushed back on the soles
  /** The staff stands or floats by itself. */
  free?: boolean;
  /** The pole stays on the pack: hands only. */
  pack?: boolean;
  /** Places are meant along the tilted body (flying), not upright. */
  prone?: boolean;
  /** A light of its own between his hands (0), or s since he let it go: it rises, see `loft`. */
  loft?: number;
  /** Light runs from the hand into the soil, 0..1. */
  soak?: number;
  /** How much of the turn off the line (CANT) he takes: 1 = all of it. */
  cant?: number;
  over?: boolean;
}
/** Clocks of a running spell. */
export interface Tale {
  u: number; // s since the press
  held: boolean;
  free: number; // s since the release
  strike: number; // s since the power last struck (99 = not yet)
  impact: number; // s since the stone hit (99 = not yet)
  kick: number; // s since the mountain last coughed: the small bursts after the great one
  coming: number; // 0..1 how near the stone is, 0 = none
  to: Vec3; // unit, body frame: where the stone (or the spot) is, seen from his shoulder
  work: Vec3 | null; // the heart of what he called, as long as it rages
  after: number; // s since his part was done while it still does
  time: number;
  might: number; // how big a power he was asked for: 1 = as it was made, 0.5..2
}
/** How high the light has risen, s after he let it go: a lantern first, then a star. Meanwhile it drifts DRIFT times as far towards the place. */
export const loft = (s: number): number => 1.2 * s + 5 * s * s, DRIFT = 0.85;

const V = (x: number, y: number, z: number): Vec3 => [x, y, z];
const G: [Sole, Sole] = [[0.108, 0, 0.035, 0], [-0.108, 0, -0.045, 0]];
const HANG: [Sole, Sole] = [[0.088, -0.05, 0.02, 0.85], [-0.082, 0.13, -0.1, 1.15]];
const LUNGE: [Sole, Sole] = [[0.15, 0, 0.25, 0], [-0.15, 0, -0.33, 0.75]];
const KNEEL: [Sole, Sole] = [[0.15, 0, 0.23, 0], [-0.1, 0, -0.37, 1.05]];
const UPRIGHT = { at: V(0.41, 0.69, 0.17), up: V(0.02, 1, 0.02), hook: V(-0.3, 0, 1) };
const STAND: Key = {
  lift: 0, hip: V(0, 0.905, 0.01), bow: 0.02, twist: 0, tip: 0, nod: 0, hands: [0.34, V(-0.31, 0.85, 0.05)], palms: [V(-1, 0, 0), V(1, 0, 0)], fists: [1, 0.4], feet: G, staff: UPRIGHT,
};
const key = (o: Partial<Key>, base = STAND): Key => ({ ...base, ...o });
/** Between two keys. A hand that changes from the staff to a place just takes the nearer one: the springs do the way. */
function mix(a: Key, b: Key, t: number): Key {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const v = (p: Vec3, q: Vec3): Vec3 => [lerp(p[0], q[0], t), lerp(p[1], q[1], t), lerp(p[2], q[2], t)], h = (p: Hand, q: Hand): Hand => (typeof p === 'number' ? (typeof q === 'number' ? lerp(p, q, t) : t < 0.5 ? p : q) : typeof q === 'number' ? (t < 0.5 ? p : q) : v(p, q));
  const s = (p: Sole, q: Sole): Sole => p.map((x, i) => lerp(x, q[i], t)) as Sole;
  return {
    lift: lerp(a.lift, b.lift, t), hip: v(a.hip, b.hip), bow: lerp(a.bow, b.bow, t), twist: lerp(a.twist, b.twist, t), tip: lerp(a.tip, b.tip, t), nod: lerp(a.nod, b.nod, t),
    hands: [h(a.hands[0], b.hands[0]), h(a.hands[1], b.hands[1])], palms: [v(a.palms[0], b.palms[0]), v(a.palms[1], b.palms[1])], fists: [lerp(a.fists[0], b.fists[0], t), lerp(a.fists[1], b.fists[1], t)],
    feet: [s(a.feet[0], b.feet[0]), s(a.feet[1], b.feet[1])], staff: { at: v(a.staff.at, b.staff.at), up: v(a.staff.up, b.staff.up), hook: v(a.staff.hook, b.staff.hook) },
  };
}
const beat = (t: number, len: number): number => (t % len) / len;
/** The same pose with left and right changed over. */
const across = (v: Vec3): Vec3 => [-v[0], v[1], v[2]];
function flip(k: Key): Key {
  const h = (a: Hand): Hand => (typeof a === 'number' ? a : across(a)), o = ([l, u, a, p]: Sole): Sole => [-l, u, a, p];
  return {
    lift: k.lift, hip: across(k.hip), bow: k.bow, twist: -k.twist, tip: -k.tip, nod: k.nod, hands: [h(k.hands[1]), h(k.hands[0])], palms: [across(k.palms[1]), across(k.palms[0])], fists: [k.fists[1], k.fists[0]],
    feet: [o(k.feet[1]), o(k.feet[0])], staff: { at: across(k.staff.at), up: across(k.staff.up), hook: across(k.staff.hook) },
  };
}

// ------------------------------------------------------------------------------------------------ the powers

/**
 * He hooks the sky with the staff, takes the rope of light in both hands and hauls it down with his whole weight, on the side the camera
 * sees. Then the staff goes to the far hand, and the near one stays stretched out towards the stone.
 */
const M_REACH = flip(key({ lift: 0.1, hip: V(0, 0.95, 0), bow: -0.14, twist: -0.12, hands: [0.02, 0.3], fists: [1, 0.7], feet: [[0.1, 0, 0.04, 0.5], [-0.1, 0.02, -0.1, 0.9]], staff: { at: V(0.09, 1.62, 0.2), up: V(-0.04, 1, 0.16), hook: V(-0.2, -0.16, 1) } }));
const M_HANG = flip(key({ lift: 0.5, hip: V(0, 0.94, -0.04), bow: -0.3, twist: -0.18, nod: -0.1, hands: [0.0, 0.26], fists: [1, 1], feet: [[0.07, 0.02, -0.12, 1.05], [-0.09, 0.2, -0.2, 1.2]], staff: { at: V(0.04, 1.7, 0.06), up: V(-0.03, 1, -0.12), hook: V(-0.2, 0.12, 1) } }));
const M_PULL = flip(key({ hip: V(0.03, 0.6, -0.1), bow: 0.98, twist: 0.3, tip: 0.08, nod: -0.45, hands: [-0.1, 0.2], fists: [1, 1], feet: LUNGE, staff: { at: V(0.13, 0.66, 0.36), up: V(-0.1, 0.66, 0.75), hook: V(-0.15, -0.75, 0.66) } }));
const BESIDE = { at: V(0.5, 0.69, 0.12), up: V(0.05, 1, 0.0), hook: V(1, 0, 0.05) };
const M_WATCH = key({ hip: V(0.02, 0.89, 0), bow: -0.05, twist: -0.1, nod: -0.05, hands: [0.36, V(-0.33, 0.9, 0.12)], fists: [1, 0.95], feet: [[0.12, 0, 0.1, 0], [-0.13, 0, -0.12, 0]], staff: BESIDE });
const M_BRACE = key({ hip: V(0, 0.72, -0.1), bow: 0.46, twist: 0.32, nod: 0.3, hands: [0.3, V(-0.02, 1.36, 0.5)], palms: [V(-1, 0, 0), V(0, 0, 1)], fists: [1, 0.75], feet: [[0.17, 0, 0.27, 0], [-0.17, 0, -0.36, 0.45]], staff: { at: V(0.5, 0.64, 0.2), up: V(0.05, 0.95, 0.24), hook: V(1, -0.05, 0.1) } });
function meteor(t: Tale): Shot {
  const { u } = t;
  if (t.impact < 2.6) { // the flash, the wall of air: arm before the eyes, pushed back on both soles
    const i = t.impact, hit = ramp(0, 0.1, i), calm = ramp(1.5, 2.6, i), slip = 0.22 * (1 - Math.exp(-3.2 * Math.max(0, i - 0.12))) * (1 - calm);
    return { key: mix(M_BRACE, M_WATCH, calm), w: hit < 1 ? 34 : 15, eyes: 'omen', power: 0.7 * (1 - calm), shake: 0.012 * (1 - calm), slip };
  }
  if (u < 0.13) return { key: M_REACH, w: 42, z: 0.95, eyes: 'sky', power: 0.4 + 5 * u, thread: ramp(0.02, 0.12, u), sky: true };
  if (u < 0.36) return { key: M_HANG, w: 27, z: 0.85, eyes: 'sky', power: 1.25, thread: 1, sky: true, shake: 0.006 };
  if (u < 0.95) return { key: M_PULL, w: u < 0.62 ? 25 : 20, z: 0.72, eyes: u < 0.6 ? 'sky' : 'omen', power: u < 0.62 ? 1.5 : 1.1, thread: 1 - ramp(0.66, 0.8, u), sky: true, shake: 0.008 };
  // then he rises, stretches out his hand and brings the stone down with it, on a last thread of light, until it is too near to look at
  const wait = ramp(0.95, 1.5, u), near = ramp(0.55, 0.95, t.coming), hold = t.coming > 0 ? ramp(1.15, 1.7, u) * (1 - near) : 0, r = 0.55, wide = V(t.to[0] - 0.42, t.to[1] + 0.14, t.to[2] * 0.85), e = mul(wide, 1 / Math.hypot(...wide)); // held out wide of his head
  const guide = key({
    hip: V(0.03, 0.89, -0.01), bow: 0.05 - 0.26 * Math.max(0, e[1]), twist: 0.24, tip: 0.05, hands: [0.36, V(-0.17 + e[0] * r, 1.39 + e[1] * r, 0.02 + e[2] * r)], palms: [V(-1, 0, 0), V(e[0] - 0.1, e[1] + 0.12, e[2])], fists: [1, 0.06],
    feet: [[0.13, 0, 0.13, 0], [-0.14, 0, -0.16, 0.15]], staff: BESIDE,
  });
  return { key: mix(mix(mix(M_PULL, M_WATCH, wait), guide, hold), M_BRACE, 0.8 * near), w: 11 + 6 * near, eyes: 'omen', power: 0.65 + 0.45 * near, thread: 0.5 * hold, sky: true, palm: 1, shake: 0.004 + 0.006 * near, over: t.coming === 0 && u > 2.2 };
}

/** The staff is driven into the ground with both hands; then he lifts the mountain out of the earth, arms wide, shaking. */
const V_RAISE = key({ lift: 0.34, hip: V(0, 0.92, -0.02), bow: -0.2, hands: [0.05, 0.3], fists: [1, 1], feet: HANG, staff: { at: V(0.03, 1.48, 0.3), up: V(0, 1, 0.04), hook: V(-0.1, 0, 1) } });
const V_PLANT = key({ hip: V(0, 0.47, -0.02), bow: 0.6, nod: 0.25, hands: [0.12, 0.34], fists: [1, 1], feet: KNEEL, staff: { at: V(0.03, 0.62, 0.5), up: V(0, 1, 0.02), hook: V(-0.1, 0, 1) } });
const V_LOW = key({ hip: V(0, 0.52, -0.06), bow: 0.62, nod: -0.35, hands: [V(0.52, 0.42, 0.34), V(-0.52, 0.42, 0.34)], palms: [V(-0.25, 1, 0), V(0.25, 1, 0)], fists: [0.35, 0.35], feet: KNEEL, staff: V_PLANT.staff });
const V_HIGH = key({ hip: V(0, 0.76, -0.1), bow: -0.1, nod: -0.2, hands: [V(0.6, 1.24, 0.3), V(-0.6, 1.24, 0.3)], palms: [V(-0.3, 1, -0.1), V(0.3, 1, -0.1)], fists: [0.45, 0.45], feet: [[0.19, 0, 0.2, 0], [-0.17, 0, -0.32, 0.5]], staff: V_PLANT.staff });
const V_BURST = key({ lift: 0.5, hip: V(0, 0.92, -0.12), bow: -0.42, nod: -0.1, hands: [V(0.56, 1.72, 0.12), V(-0.64, 1.6, -0.22)], // the far arm well clear of the hood: a glove peeping out behind it looks like an ear
  palms: [V(0.2, 0.8, 0.6), V(-0.2, 0.8, 0.6)], fists: [0.05, 0.05], feet: HANG, staff: { at: V(0.03, 1.1, 0.62), up: V(0, 1, 0), hook: V(-0.1, 0, 1) } });
const jolt = (t: Tale): number => ramp(0, 0.05, t.kick) * Math.exp(-4.5 * t.kick);
function volcano(t: Tale): Shot {
  const { u } = t, over = !t.held && t.free > 1.1 && t.strike > 1.8 && u > 4.2; // it bursts 3.4 s after the press
  if (t.strike < 1.7) return { key: mix(V_BURST, V_HIGH, ramp(1.0, 1.7, t.strike)), w: t.strike < 0.25 ? 28 : 12, z: 0.7, eyes: 'crown', power: 1.6 - 0.5 * t.strike, thread: 1, free: true, shake: 0.006 };
  if (u < 0.13) return { key: V_RAISE, w: 40, z: 0.95, eyes: 'at', power: 0.4 + 5 * u, thread: ramp(0.02, 0.12, u) };
  if (u < 0.62) return { key: V_PLANT, w: 32, z: 0.78, eyes: 'at', power: 1.3, thread: 1, soak: ramp(0.2, 0.4, u) };
  const heave = u < 2.2 ? ramp(0.72, 2.1, u) : 1 - 0.55 * Math.sin(Math.PI * beat(u - 2.2, 1.7)) ** 2;
  return { key: mix(V_LOW, V_HIGH, heave), w: 13, z: 0.85, eyes: 'at', power: 1 + 0.25 * heave + 0.5 * jolt(t), thread: 1, free: true, shake: 0.013 + 0.02 * jolt(t), soak: 1, over };
}

/** The staff whirls above his head, faster and faster; the body winds itself the other way. */
const T_UP = key({ lift: 0.3, hip: V(0, 0.92, 0), bow: -0.05, twist: -0.3, hands: [V(0.5, 1.16, 0.3), 0], palms: [V(0.1, -0.3, 1), V(0, 1, 0)], fists: [0.08, 0.7], feet: HANG, staff: { at: V(-0.13, 1.88, 0.06), up: V(0.96, 0.24, 0), hook: V(0, 0.2, 1) } });
function twister(t: Tale): Shot {
  const { u } = t, a = 5.5 * u + 3.2 * Math.min(u, 3) ** 2, c = Math.cos(a), s = Math.sin(a), go = ramp(0.1, 0.8, u);
  const k = key({ lift: 0.3 + 0.18 * go, hip: V(-0.07 * c * go, 0.92, -0.07 * s * go), twist: -0.42 - 0.16 * s * go, tip: -0.1 * c * go, bow: 0.02 + 0.07 * s, staff: { at: V(-0.13 + 0.07 * c, 1.88, 0.06 + 0.07 * s), up: T_UP.staff.up, hook: T_UP.staff.hook }, feet: [[0.1, -0.02, 0.1, 0.8], [-0.02, 0.1, -0.16, 1.2]] }, T_UP);
  return { key: k, w: u < 0.2 ? 38 : 20, z: 0.85, eyes: 'at', power: 0.7 + 0.6 * go, thread: 0.8, spin: Math.min(5.5 + 6.4 * u, 17), over: !t.held && t.free > 0.25 && u > 0.9 };
}

/** The staff stands upright in the sky; with every stroke of lightning his arm comes down. */
const S_UP = key({ lift: 0.42, hip: V(0.02, 0.92, 0), bow: -0.14, twist: 0.2, tip: 0.06, nod: -0.05, hands: [0, V(-0.42, 1.68, -0.08)], palms: [V(-1, 0, 0), V(0.3, 0.2, 1)], fists: [1, 0.15], feet: HANG, staff: { at: V(0.2, 1.84, 0.06), up: V(-0.03, 1, 0), hook: V(-0.2, 0, 1) } });
const S_DOWN = key({ lift: 0.3, hip: V(0.02, 0.8, -0.04), bow: 0.36, twist: 0.42, nod: -0.2, hands: [0, V(-0.2, 0.92, 0.52)], palms: [V(-1, 0, 0), V(0, -0.7, 0.7)], fists: [1, 0.05], feet: [[0.1, -0.02, 0.1, 0.6], [-0.12, 0.1, -0.24, 1.1]], staff: { at: V(0.2, 1.78, 0.04), up: V(-0.03, 1, -0.06), hook: V(-0.2, 0, 1) } });
function storm(t: Tale): Shot {
  const { u } = t, a = u * 3.9, own = u > 0.3 && t.strike > 1.4 ? beat(u - 0.3, 1.25) * 1.25 : 9, hit = Math.min(t.strike, own), down = hit < 0.42 ? 1 - ramp(0.2, 0.42, hit) : 0;
  const up = key({ staff: { at: V(0.2, 1.84, 0.06), up: V(-0.03 + 0.12 * Math.cos(a), 1, 0.12 * Math.sin(a)), hook: S_UP.staff.hook } }, S_UP);
  return { key: mix(up, S_DOWN, down), w: down > 0.5 ? 38 : u < 0.2 ? 36 : 15, z: down > 0.5 ? 0.75 : 0.85, eyes: down ? 'at' : 'crown', power: 0.95 + 1.1 * down, thread: 0.35 + 0.65 * down, over: !t.held && t.free > 0.2 && u > 0.85 };
}

/** He takes hold of the sea with both arms, draws it back with all his weight, and throws it forward. */
const W_OUT = key({ hip: V(0, 0.84, 0.08), bow: 0.3, hands: [V(0.36, 1.12, 0.46), V(-0.36, 1.12, 0.46)], palms: [V(0, -1, 0.2), V(0, -1, 0.2)], fists: [0.1, 0.1], feet: LUNGE, staff: { at: V(0.55, 1.0, 0.1), up: V(0.12, 0.9, 0.42), hook: V(-0.2, -0.4, 0.9) } });
const W_BACK = key({ hip: V(0, 0.7, -0.24), bow: -0.2, nod: 0.1, hands: [V(0.44, 1.02, -0.14), V(-0.44, 1.02, -0.14)], palms: [V(-0.2, 0.7, -0.7), V(0.2, 0.7, -0.7)], fists: [0.55, 0.55], feet: [[0.15, 0, 0.3, 0], [-0.19, 0, -0.3, 0]], staff: { at: V(0.6, 1.05, -0.2), up: V(0.2, 0.86, -0.5), hook: V(-0.2, 0.5, 0.9) } });
const W_PUSH = key({ lift: 0.3, hip: V(0, 0.84, 0.2), bow: 0.38, nod: -0.25, hands: [V(0.25, 1.36, 0.66), V(-0.25, 1.36, 0.66)], palms: [V(0, 0.15, 1), V(0, 0.15, 1)], fists: [0, 0], feet: [[0.12, -0.02, 0.2, 0.4], [-0.12, 0.12, -0.42, 1.2]], staff: { at: V(0.5, 1.25, 0.35), up: V(-0.1, 0.62, 0.78), hook: V(-0.2, -0.75, 0.6) } });
const W_LIFT = key({ lift: 0.42, hip: V(0, 0.9, 0.04), bow: -0.12, hands: [V(0.5, 1.7, 0.36), V(-0.5, 1.7, 0.36)], palms: [V(0, 0.5, 0.9), V(0, 0.5, 0.9)], fists: [0, 0], feet: HANG, staff: { at: V(0.55, 1.35, 0.1), up: V(-0.05, 1, 0.1), hook: V(-0.2, -0.1, 1) } });
function wave(t: Tale): Shot {
  const { u } = t, push = Math.min(t.strike, u > 3 && t.strike > 90 ? u - 3 : 9, !t.held && t.strike > 90 && u - t.free < 3 ? Math.max(0, Math.min(t.free, u - 0.95)) : 9);
  if (push < 1.9 && u > 0.5) return { key: push < 0.42 ? W_PUSH : mix(W_LIFT, STAND, ramp(1.2, 1.9, push)), w: push < 0.42 ? 24 : 10, z: 0.75, eyes: 'at', power: 1.5 - 0.5 * push, thread: 1 - ramp(0.4, 0.9, push), free: true, shake: 0.004, over: push > 1.5 };
  if (u < 0.15) return { key: W_OUT, w: 34, z: 0.9, eyes: 'at', power: 0.4 + 4 * u, thread: ramp(0.02, 0.12, u), free: true };
  const pull = ramp(0.15, 1.9, u), strain = 0.5 + 0.5 * Math.sin(u * 5.2);
  return { key: mix(W_OUT, W_BACK, pull * (0.96 + 0.04 * strain)), w: 9, z: 0.95, eyes: 'at', power: 0.9 + 0.3 * pull, thread: 1, free: true, shake: 0.004 + 0.008 * pull, over: !t.held && t.free > 2.4 };
}

/** Palms together, then he forces them apart and space tears between them. */
const H_SHUT = key({ lift: 0.28, hip: V(0, 0.9, -0.02), bow: 0.12, hands: [V(0.03, 1.36, 0.42), V(-0.03, 1.36, 0.42)], palms: [V(-1, 0, 0), V(1, 0, 0)], fists: [0.05, 0.05], feet: HANG, staff: { at: V(0.5, 1.0, -0.28), up: V(0, 1, 0.12), hook: V(-0.3, -0.1, 1) } });
const H_TEAR = key({ lift: 0.36, hip: V(0, 0.84, -0.12), bow: -0.06, nod: -0.1, hands: [V(0.17, 1.4, 0.44), V(-0.17, 1.4, 0.44)], palms: [V(1, 0, 0.1), V(-1, 0, 0.1)], fists: [0.6, 0.6], feet: [[0.14, -0.03, 0.08, 0.7], [-0.14, 0.08, -0.16, 1.1]], staff: { at: V(0.52, 1.05, -0.2), up: V(-0.05, 1, 0.2), hook: V(-0.3, -0.2, 1) } });
const H_OPEN = key({ lift: 0.45, hip: V(0, 0.86, -0.18), bow: -0.26, hands: [V(0.58, 1.46, 0.3), V(-0.58, 1.46, 0.3)], palms: [V(0.8, 0.1, 0.6), V(-0.8, 0.1, 0.6)], fists: [0.35, 0.35], feet: [[0.17, -0.02, 0.16, 0.5], [-0.15, 0.06, -0.06, 0.8]], staff: { at: V(0.62, 1.1, 0.0), up: V(-0.1, 1, 0.42), hook: V(-0.3, -0.4, 1) } });
function hole(t: Tale): Shot {
  const { u } = t, shut = !t.held && u > 1.7 && t.free < 0.5;
  if (u < 0.15) return { key: H_SHUT, w: 38, z: 0.95, eyes: 'hands', power: 0.4 + 4 * u, thread: ramp(0.02, 0.12, u), free: true };
  if (shut) return { key: H_SHUT, w: 30, z: 0.8, eyes: 'omen', power: 1.4, thread: 0.4, free: true, over: t.free > 0.42 };
  const tear = ramp(0.2, 0.6, u), open = ramp(0.75, 1.5, u);
  return { key: mix(mix(H_SHUT, H_TEAR, tear), H_OPEN, open), w: 16, z: 0.7, eyes: open < 0.4 ? 'hands' : 'omen', power: 0.9 + 0.5 * open, thread: 1, free: true, shake: 0.006 + 0.014 * tear * (1 - 0.5 * open), over: !t.held && t.free > 0.5 };
}

/** He kneels, sets the lantern and his palm on the soil, lets the light run out of them, and then looks up at what has grown. */
const L_KNEEL = key({ hip: V(-0.03, 0.4, -0.08), bow: 1.12, twist: 0.4, tip: -0.3, nod: 0.1, hands: [0.02, V(-0.2, 0.04, 0.36)], palms: [V(-1, 0, 0), V(0, -1, 0)], fists: [1, 0], feet: KNEEL, staff: { at: V(0.3, 0.44, 0.36), up: V(-0.12, 0.4, 0.9), hook: V(-0.15, -0.9, 0.4) } });
const L_LOOK = key({ hip: V(0, 0.5, -0.06), bow: 0.1, twist: -0.06, nod: -0.12, hands: [0.3, V(-0.4, 0.86, 0.36)], palms: [V(-1, 0, 0), V(0.25, 1, 0.1)], fists: [1, 0.1], feet: KNEEL, staff: { at: V(0.36, 0.67, 0.3), up: V(0, 1, 0.05), hook: V(-0.3, 0, 1) } });
const L_RISE = key({ lift: 0.36, hip: V(0, 0.92, -0.04), bow: -0.2, hands: [0.12, V(-0.52, 1.6, 0.2)], palms: [V(-1, 0, 0), V(0.1, 0.9, 0.5)], fists: [1, 0], feet: HANG, staff: { at: V(0.53, 1.52, -0.12), up: V(0.1, 1, 0.04), hook: V(-0.3, 0, 1) } });
function life(t: Tale): Shot {
  const { u } = t, pour = t.held ? u : Math.max(0, u - t.free), look = !t.held ? ramp(Math.max(1.5 - pour, 0), Math.max(1.5 - pour, 0) + 0.5, t.free) : 0;
  const breath = Math.sin(u * 2.6), bowed = key({ hip: V(-0.03, 0.4 + 0.01 * breath, -0.08), bow: 1.12 - 0.03 * breath }, L_KNEEL), since = t.free - Math.max(1.5 - pour, 0);
  if (look <= 0) return { key: bowed, w: u < 0.5 ? 17 : 12, z: 0.9, eyes: 'hands', power: 0.5 + 0.8 * ramp(0.05, 0.4, u), thread: ramp(0.2, 0.6, u), soak: ramp(0.24, 0.6, u) };
  if (since < 1.7) return { key: mix(bowed, L_LOOK, look), w: 9, z: 0.9, eyes: 'crown', power: 1 - 0.3 * look, thread: 1 - look, soak: 1 - look };
  return { key: L_RISE, w: 7, z: 0.85, eyes: 'crown', power: 0.7 * (1 - ramp(3.0, 3.8, since)), over: since > 3.6 };
}

/**
 * He gathers what lies scattered with both arms, holds it together for a breath, and nails it down with the foot of the staff (0.7 s: that is
 * when the power lets its ring go). Then the shoulders drop, and he looks at what was broken.
 */
const N_STAFF = { at: V(0.04, 0.69, 0.46), up: V(0, 1, 0.02), hook: V(-0.1, 0, 1) };
const N_OPEN = key({ lift: 0.12, hip: V(0, 0.91, -0.04), bow: -0.12, nod: 0.05, hands: [0.3, V(-0.66, 1.24, 0.08)], palms: [V(-1, 0, 0.3), V(0.75, 0.15, 0.65)], fists: [1, 0.05], feet: [[0.11, -0.02, 0.06, 0.6], [-0.11, 0.03, -0.1, 0.9]], staff: { at: V(0.62, 1.0, 0.12), up: V(0.12, 1, 0.02), hook: V(-0.6, 0, 0.8) } });
const N_HOLD = key({ lift: 0.26, hip: V(0, 0.92, -0.05), bow: 0.05, nod: 0.12, hands: [0.36, 0.14], fists: [1, 1], feet: [[0.09, -0.02, 0.02, 0.8], [-0.09, 0.08, -0.12, 1.05]], staff: { at: V(0.04, 1.1, 0.42), up: V(0, 1, 0.03), hook: V(-0.1, 0, 1) } });
const N_HIT = key({ hip: V(0, 0.64, -0.08), bow: 0.46, nod: -0.2, hands: [0.3, 0.08], fists: [1, 1], feet: [[0.18, 0, 0.14, 0], [-0.18, 0, -0.3, 0.45]], staff: N_STAFF });
const N_LEAN = key({ hip: V(0.01, 0.82, -0.04), bow: 0.24, nod: 0, hands: [0.46, 0.3], fists: [1, 0.95], feet: [[0.15, 0, 0.13, 0], [-0.15, 0, -0.22, 0.2]], staff: N_STAFF });
const N_EASE = key({ hip: V(0.02, 0.885, -0.02), bow: 0.14, twist: -0.05, tip: 0.04, nod: 0.06, hands: [0.4, V(-0.35, 0.8, 0.1)], palms: [V(-1, 0, 0), V(0.8, 0, 0.4)], fists: [1, 0.25], feet: [[0.13, 0, 0.1, 0], [-0.13, 0, -0.12, 0]], staff: N_STAFF });
function mend(t: Tale): Shot {
  const { u } = t, calm = t.held ? 0 : ramp(0, 0.7, Math.min(t.free, u - 1.5)), breath = 0.012 * Math.sin(t.time * 2.1);
  if (u < 0.2) return { key: N_OPEN, w: 34, z: 0.9, eyes: 'at', power: 0.4 + 3 * u };
  if (u < 0.64) return { key: mix(N_OPEN, N_HOLD, ramp(0.2, 0.46, u)), w: 18, z: 0.95, eyes: 'hands', power: 0.9 + 0.4 * ramp(0.4, 0.64, u), shake: 0.004 * ramp(0.4, 0.6, u) };
  if (u < 1.1) return { key: N_HIT, w: 44, z: 0.62, eyes: 'at', power: 1.6 - ramp(0.7, 1.1, u), thread: 1 - ramp(0.8, 1.1, u), soak: 1, shake: 0.012 * ramp(1.0, 0.7, u) };
  return { key: mix(key({ hip: V(0.01, 0.82 + breath, -0.04) }, N_LEAN), N_EASE, calm), w: 9, z: 0.9, eyes: 'at', power: 0.6 * (1 - 0.8 * calm), soak: 1 - calm, over: !t.held && u > 2.9 && t.free > 0.9 };
}

/** He takes the light out of the lantern, holds it to his heart in both hands, and lets it go. Then he stands at ease, and the sky answers. */
const F_STAFF = { at: V(0.55, 0.69, 0.0), up: V(0.04, 1, 0), hook: V(1, 0, 0.05) };
const F_HEART = key({ hip: V(0, 0.885, -0.02), bow: 0.14, nod: 0.25, hands: [V(0.08, 1.2, 0.32), V(-0.08, 1.2, 0.32)], palms: [V(-0.75, 0.65, 0), V(0.75, 0.65, 0)], fists: [0.3, 0.3], feet: [[0.1, 0, 0.05, 0], [-0.1, 0, -0.06, 0]], staff: F_STAFF });
const F_GIVE = key({ lift: 0.2, hip: V(0, 0.93, 0), bow: -0.2, hands: [V(0.17, 1.76, 0.28), V(-0.17, 1.76, 0.28)], palms: [V(-0.35, 1, 0.1), V(0.35, 1, 0.1)], fists: [0.03, 0.03], feet: [[0.09, -0.02, 0.03, 0.8], [-0.09, 0.05, -0.1, 1.05]], staff: F_STAFF });
const F_OPEN = key({ lift: 0.12, hip: V(0, 0.92, -0.03), bow: -0.18, hands: [V(0.42, 1.6, 0.26), V(-0.52, 1.5, 0.2)], palms: [V(-0.1, 1, 0.2), V(0.1, 1, 0.2)], fists: [0.05, 0.05], feet: [[0.1, -0.02, 0.04, 0.6], [-0.1, 0.03, -0.1, 0.9]], staff: F_STAFF });
const F_EASE = key({ hip: V(0.045, 0.895, -0.01), bow: -0.06, twist: -0.05, tip: -0.06, hands: [0.38, V(-0.33, 0.92, 0.14)], palms: [V(-1, 0, 0), V(0.6, 0.6, 0.4)], fists: [1, 0.2], feet: [[0.12, 0, 0.08, 0], [-0.15, 0, -0.03, 0.25]], staff: F_STAFF });
function feast(t: Tale): Shot {
  const { u } = t, up = Math.max(1e-3, u - 0.62), rest = ramp(1.5, 2.4, u), sway = Math.sin(t.time * 1.9);
  if (u < 0.5) return { key: F_HEART, w: u < 0.16 ? 32 : 15, z: 0.9, eyes: 'hands', power: 0.5, free: true, loft: 0 };
  if (u < 0.95) return { key: F_GIVE, w: 17, z: 0.85, eyes: u < 0.62 ? 'hands' : 'orb', power: 0.8, free: true, loft: u < 0.62 ? 0 : up };
  return { key: mix(F_OPEN, key({ hip: V(0.045 + 0.025 * sway, 0.895 + 0.008 * Math.cos(t.time * 3.8), -0.01), tip: -0.06 - 0.03 * sway }, F_EASE), rest), w: 9, z: 0.9, eyes: 'orb', power: 0.7 - 0.45 * rest, free: rest < 0.3, loft: up, over: !t.held && t.free > 0.3 && u > 4.2 };
}

/** The land hangs from his open palm, or gives way under it; the other hand leans on the staff. */
const R_LOW = key({ hip: V(0.02, 0.76, -0.02), bow: 0.36, twist: 0.14, hands: [0.3, V(-0.3, 0.66, 0.42)], palms: [V(-1, 0, 0), V(0, 1, 0.1)], fists: [1, 0.3], feet: LUNGE });
const R_HIGH = key({ hip: V(0.03, 0.86, -0.08), bow: -0.14, twist: -0.12, tip: 0.05, hands: [0.36, V(-0.34, 1.5, 0.4)], palms: [V(-1, 0, 0), V(0, 1, 0.15)], fists: [1, 0.35], feet: [[0.15, 0, 0.2, 0], [-0.16, 0, -0.24, 0.2]] });
const D_HIGH = key({ hip: V(0.02, 0.88, -0.02), bow: -0.04, twist: -0.1, hands: [0.34, V(-0.28, 1.44, 0.42)], palms: [V(-1, 0, 0), V(0, -1, 0.35)], fists: [1, 0.05], feet: LUNGE });
const D_LOW = key({ hip: V(0.02, 0.68, 0.02), bow: 0.46, twist: 0.16, nod: -0.2, hands: [0.26, V(-0.26, 0.64, 0.5)], palms: [V(-1, 0, 0), V(0, -1, 0.1)], fists: [1, 0], feet: LUNGE });
const shape = (a: Key, b: Key) => (t: Tale): Shot => {
  const { u } = t, go = u < 0.12 ? 0 : u < 1.7 ? ramp(0.12, 1.5, u) : 1 - 0.32 * Math.sin(Math.PI * beat(u - 1.7, 1.5)) ** 2;
  return { key: mix(a, b, go), w: u < 0.16 ? 34 : 14, z: 0.85, eyes: 'at', power: 0.35 + 4 * Math.min(u, 0.14), thread: ramp(0.02, 0.12, u), shake: 0.009 * sat(u * 2), over: !t.held && t.free > 0.12 && u > 0.6 };
};

/**
 * What he has called goes on without him, but he does not take his eyes off it: the staff planted on his far side, the near hand still on the
 * leash. He stirs the funnel, holds the fire and the cloud up on his palm, keeps the sea going; after a while the arm gets tired.
 */
export const HEEDS: Partial<Record<ToolId, true>> = { twister: true, storm: true, volcano: true, wave: true };
export function heed(t: Tale & { tool: ToolId }): Shot {
  const lift = t.tool === 'volcano' || t.tool === 'storm' ? 1 : 0, stir = t.tool === 'twister' ? 0.075 : 0.012, a = t.time * (stir > 0.05 ? 5.2 : 1.7), tired = ramp(6, 8, t.after), r = 0.5 - 0.04 * lift, hit = jolt(t); // every cough of the mountain goes through his arm
  const wide = V(t.to[0] - 0.42, Math.min(0.55, t.to[1]) + 0.1 + 0.2 * lift, Math.max(0.2, t.to[2]) * 0.85), e = mul(wide, 1 / Math.hypot(...wide));
  const come = t.after < 0.42; // the staff floats over to the far side, where the hand waits for it
  const on = key({
    hip: V(0.03 + 0.012 * Math.sin(t.time * 0.8), 0.88 - 0.07 * hit, 0.01 - 0.05 * hit), bow: 0.1 - 0.12 * Math.max(0, e[1]) - 0.12 * hit, twist: 0.22, tip: 0.05, hands: [come ? V(0.5, 1.05, 0.13) : 0.36, V(-0.17 + e[0] * r + stir * Math.cos(a), 1.38 + e[1] * r + stir * Math.sin(a) + 0.12 * hit, 0.02 + e[2] * r - 0.06 * hit)],
    palms: [V(-1, 0, 0), lift ? V(e[0] * 0.5, 1, 0.1) : V(e[0] - 0.1, e[1] + 0.12, e[2])], fists: [1, 0.12 + 0.06 * Math.sin(t.time * 2.3)], feet: [[0.14, 0, 0.15, 0], [-0.14, 0, -0.18, 0.12]], staff: BESIDE,
  });
  return { key: mix(on, M_WATCH, tired), w: come ? 13 : t.kick < 0.3 ? 20 : 9, z: 0.92, free: come, eyes: 'omen', power: (0.55 + 0.07 * Math.sin(t.time * 6.1) + 0.5 * hit) * (1 - tired), thread: 0.34 * (1 - tired), sky: true, palm: 1, shake: 0.003 + 0.003 * lift, over: t.after > 8.4 };
}

/** The same move with left and right changed over: the staff in the right hand. */
const swap = (f: (t: Tale) => Shot) => (t: Tale): Shot => { const s = f(t); return { ...s, spin: s.spin && -s.spin, key: flip(s.key) }; };
/**
 * He never stands square to his work: from behind, where the visitor looks from, the pack would hide all of it. The camera stands behind
 * his right shoulder, so he turns this far to his right (rad): the near hand and the staff come out beside him, the head stays on the target.
 */
export const CANT: Record<ToolId, number> = { meteor: 0.52, volcano: 0.5, twister: 0.4, storm: 0.52, wave: 0.5, hole: 0.5, life: 0.55, mend: 0.5, feast: 0.45, raise: 0.55, dig: 0.55, rain: 0.52, seed: 0.55 };

export const SPELLS: Record<ToolId, (t: Tale) => Shot> = { meteor, volcano: swap(volcano), twister: swap(twister), storm, wave: swap(wave), hole: swap(hole), life, mend: swap(mend), feast, raise: shape(R_LOW, R_HIGH), dig: shape(D_HIGH, D_LOW), rain: storm, seed: life };

/** A tiny power, done from the wrist: where the near hand goes from and to, where its palm looks, and how far it is closed. */
const FLICKS: Partial<Record<ToolId, [Vec3, Vec3, Vec3, Vec3, number, number]>> = {
  meteor: [V(-0.36, 1.62, 0.3), V(-0.38, 1.08, 0.42), V(0, 0.2, 1), V(0, -1, 0.2), 0.1, 0.5], // come down
  volcano: [V(-0.34, 0.98, 0.4), V(-0.38, 1.36, 0.42), V(0.2, 1, 0), V(0.2, 1, 0), 0.5, 0.15], // up with you
  twister: [V(-0.36, 1.18, 0.38), V(-0.38, 1.32, 0.42), V(0, -1, 0.2), V(0, -1, 0.3), 0.4, 0.3], // stirred with a finger
  storm: [V(-0.36, 1.64, 0.26), V(-0.38, 1.14, 0.44), V(0, 0, 1), V(0, -0.7, 0.7), 0.3, 0.1],
  wave: [V(-0.34, 1.16, 0.2), V(-0.36, 1.3, 0.5), V(0, 0.2, 1), V(0, 0.2, 1), 0.2, 0], // off you go
  hole: [V(-0.34, 1.28, 0.34), V(-0.38, 1.36, 0.46), V(0, 0.3, 1), V(0, 0.2, 1), 1, 0], // the fist springs open
  life: [V(-0.34, 1.0, 0.36), V(-0.38, 1.2, 0.42), V(0, -1, 0.1), V(0.2, 1, 0.1), 0.2, 0.1], // the palm turned up, and there it is
  mend: [V(-0.4, 1.22, 0.3), V(-0.26, 1.06, 0.44), V(0.6, 0.2, 0.7), V(0.2, -1, 0.2), 0, 0.95],
};
function flick(t: Tale & { tool: ToolId }): Shot {
  const { u } = t, [a, b, pa, pb, f0, f1] = FLICKS[t.tool]!, on = t.tool === 'storm' && t.held ? 1 - ramp(0.15, 0.5, Math.min(t.strike, beat(u, 1.25) * 1.25)) : ramp(0.1, 0.22, u), c = t.time * 7, r = t.tool === 'twister' ? 0.05 : 0;
  const v = (p: Vec3, q: Vec3): Vec3 => [lerp(p[0], q[0], on), lerp(p[1], q[1], on), lerp(p[2], q[2], on)], h = v(a, b);
  return {
    key: key({ hip: V(0.03, 0.9 - 0.02 * on, 0), bow: 0.03 + 0.05 * on, twist: 0.18, hands: [0.36, V(h[0] + r * Math.cos(c), h[1], h[2] + r * Math.sin(c))], palms: [V(-1, 0, 0), v(pa, pb)], fists: [1, lerp(f0, f1, on)], feet: [[0.12, 0, 0.08, 0], [-0.13, 0, -0.1, 0]], staff: BESIDE }),
    w: u < 0.12 ? 32 : 24, z: 0.72, eyes: t.tool === 'meteor' ? 'omen' : 'at', power: 0.5, thread: 0.5 * (1 - ramp(0.4, 0.7, u)), sky: t.tool === 'meteor', palm: 1, cant: 0.8, over: !t.held && t.free > 0.3 && u > 0.85,
  };
}
const HEAVY: Partial<Record<ToolId, true>> = { meteor: true, volcano: true, twister: true, storm: true, wave: true, hole: true, mend: true };
/** 0..1: how far beyond the ordinary a power is. */
export const giant = (t: Tale): number => ramp(1.15, 1.9, t.might);
/**
 * What the size of a power does to the man. A great one takes all of him: he hangs higher, winds up further, leans deeper, and the knees
 * give way when it strikes. A tiny one is no work: he stays as he stands and does it from the wrist.
 */
export function play(t: Tale & { tool: ToolId }): Shot {
  if (t.might < 0.7 && FLICKS[t.tool]) return flick(t);
  const s = SPELLS[t.tool](t), g = HEAVY[t.tool] ? giant(t) : 0;
  if (!g) return s;
  const k = s.key, low = k.hip[1] < 0.55, hit = Math.min(t.strike, t.impact, t.tool === 'mend' && t.u > 0.7 ? t.u - 0.7 : 9), give = 0.11 * g * ramp(0, 0.05, hit) * Math.exp(-4.5 * hit);
  return {
    ...s, power: s.power * (1 + 0.35 * g), shake: (s.shake ?? 0) * (1 + g), slip: (s.slip ?? 0) * (1 + 0.8 * g),
    key: { ...k, lift: k.lift * (1 + 0.45 * g), hip: V(k.hip[0] * (1 + 0.4 * g), low ? k.hip[1] : Math.max(0.55, k.hip[1] - give - 0.03 * g), k.hip[2] * (1 + 0.6 * g)), bow: low ? k.bow : k.bow * (1 + (k.bow < 0 ? 0.08 : 0.28) * g), twist: k.twist * (1 + 0.3 * g), tip: k.tip * (1 + 0.4 * g) },
  };
}

// ------------------------------------------------------------------------------------------------ the body's own business

const NONE = STAND.staff;
/** Down on one knee and one fist, the other arm thrown back; the head comes up first. */
const DOWN = key({ hip: V(-0.01, 0.4, -0.08), bow: 1.08, twist: 0.42, tip: -0.28, nod: 0.12, hands: [V(0.55, 0.98, -0.3), V(-0.2, 0.07, 0.36)], palms: [V(0, -0.3, -1), V(0, -1, 0)], fists: [0.25, 0.95], feet: [[0.17, 0, 0.27, 0], [-0.1, 0, -0.36, 1.05]], staff: NONE });
const DOWN_UP = key({ hip: V(0.02, 0.62, -0.02), bow: 0.5, twist: 0.1, nod: -0.25, hands: [V(0.42, 0.72, -0.16), V(-0.3, 0.5, 0.34)], palms: [V(-1, 0, 0), V(0.4, -1, 0)], fists: [0.35, 0.5], feet: [[0.15, 0, 0.23, 0], [-0.11, 0, -0.26, 0.6]], staff: NONE });
/** Against a wind that would throw anybody else: low, leaning into it, the forearm before the glasses. */
const LEAN = key({ hip: V(0, 0.73, -0.02), bow: 0.62, twist: 0.26, nod: 0.22, hands: [V(0.46, 0.78, -0.2), V(0.0, 1.32, 0.5)], palms: [V(-0.2, -0.4, 1), V(0, 0, 1)], fists: [0.8, 0.7], feet: [[0.17, 0, 0.3, 0], [-0.17, 0, -0.38, 0.4]], staff: NONE });
/** Idle life. The staff stands beside him, its crook turned in, so that the lantern hangs before his face: he rubs the glass clean. */
const POLISH = { at: V(0.44, 0.7, 0.08), up: V(-0.02, 1, 0.02), hook: V(-0.74, 0, 0.67) };
const SIT = key({ hip: V(0, 0.13, -0.2), bow: 0.3, nod: -0.34, hands: [V(0.05, 0.44, 0.3), V(-0.07, 0.42, 0.32)], palms: [V(-0.5, 0, -1), V(0.5, 0, -1)], fists: [0.6, 0.5], feet: [[0.13, 0, 0.27, 0], [-0.13, 0, 0.22, 0]], staff: NONE });
const REST = key({ hands: [V(0.31, 0.85, 0.05), V(-0.31, 0.85, 0.05)], staff: NONE });
const SHADE = key({ hip: V(-0.03, 0.905, 0.02), bow: 0.05, twist: -0.12, nod: -0.04, hands: [V(0.3, 0.98, 0.0), V(-0.1, 1.63, 0.2)], palms: [V(-0.8, 0, -0.4), V(0.1, -1, 0.1)], fists: [0.7, 0.02], feet: [[0.12, 0, 0.06, 0], [-0.1, 0, -0.06, 0]], staff: NONE });
const HITCH = key({ hip: V(0, 0.88, 0.03), bow: 0.14, nod: 0.1, hands: [V(0.13, 1.2, 0.19), V(-0.13, 1.2, 0.19)], palms: [V(-0.4, 0.2, -1), V(0.4, 0.2, -1)], fists: [0.95, 0.95], staff: NONE });
const HITCHED = key({ hip: V(0, 0.925, -0.01), bow: -0.1, nod: -0.12, hands: [V(0.14, 1.27, 0.17), V(-0.14, 1.27, 0.17)], palms: [V(-0.4, 0.2, -1), V(0.4, 0.2, -1)], fists: [0.95, 0.95], feet: [[0.108, 0, 0.035, 0.3], [-0.108, 0, -0.045, 0.3]], staff: NONE });
const STRETCH = key({ hip: V(0, 0.925, 0.03), bow: -0.26, nod: -0.2, hands: [V(0.24, 1.86, 0.02), V(-0.2, 1.88, 0.0)], palms: [V(0.2, 1, 0), V(-0.2, 1, 0)], fists: [0.5, 0.7], feet: [[0.12, 0, 0.03, 0.45], [-0.12, 0, -0.04, 0.45]], staff: NONE });
/** A greeting: hand on the heart, head and shoulders bowed. */
const BOW = key({ hip: V(0, 0.885, -0.05), bow: 0.62, nod: 0.3, hands: [V(0.27, 0.86, -0.12), V(0.03, 1.12, 0.38)], palms: [V(0, 0, 1), V(0, 0.1, -1)], fists: [0.35, 0.1], feet: [[0.1, 0, 0.09, 0], [-0.11, 0, -0.1, 0.1]], staff: NONE });
/** In and out of a little scene of this length. */
const during = (u: number, len: number, a = 0.35, b = 0.45): number => ramp(0, a, u) * (1 - ramp(len - b, len, u));
export type Deed = 'land' | 'brace' | 'sit' | 'wipe' | 'shade' | 'hitch' | 'stretch' | 'bow';
/** The little scenes he plays when nobody asks anything of him; sitting down comes last. */
export const PASTIME: Deed[] = ['shade', 'wipe', 'hitch', 'stretch', 'wipe', 'shade'];
/** u = s since it began, k = its strength 0..1 (brace: how hard it blows right now). */
export const DEEDS: Record<Deed, (u: number, k: number, time: number) => Shot> = {
  land(u, k) {
    const hold = 0.16 + 0.3 * k, up = ramp(hold, hold + 0.35 + 0.15 * k, u);
    return { key: mix(mix(DOWN_UP, DOWN, 0.35 + 0.65 * k), DOWN_UP, up * 0.9), w: u < 0.14 ? 40 : 17, z: 0.8, eyes: 'free', power: 0, pack: true, over: u > hold + 0.42 + 0.15 * k };
  },
  sit: (u, _k, time) => ({ key: mix(REST, key({ hip: V(0.012 * Math.sin(time * 0.5), 0.13, -0.2), bow: 0.3 + 0.015 * Math.sin(time * 1.4) }, SIT), ramp(0, 1.1, u)), w: 8, z: 0.95, eyes: 'free', power: 0, pack: true }),
  wipe(u, _k, time) {
    const a = time * 7.5, rub = during(u, 4.4, 0.5, 0.6), look = ramp(3.1, 3.5, u), H = V(0.03 - 0.03 + 0.03 * Math.cos(a), 1.46 + 0.035 * Math.sin(a), 0.4);
    return { key: key({ hip: V(0.03, 0.9, 0.0), bow: 0.1 * rub, twist: 0.06, nod: 0.05 - 0.1 * look, hands: [0.3, look > 0.5 ? V(-0.24, 1.2, 0.3) : H], palms: [V(-1, 0, 0), V(0.75, 0, 0.5)], fists: [1, 0.2], staff: POLISH }), w: 11, z: 0.9, eyes: 'hands', power: 0.12 * look, over: u > 4.4 };
  },
  shade: (u) => ({ key: mix(REST, SHADE, during(u, 3.4)), w: 11, z: 0.85, eyes: 'free', power: 0, pack: true, over: u > 3.4 }),
  hitch: (u) => ({ key: mix(REST, u < 0.55 ? HITCH : mix(HITCHED, HITCH, 0.5 * ramp(0.9, 1.3, u)), during(u, 1.9, 0.3, 0.4)), w: 15, z: 0.75, eyes: 'free', power: 0, pack: true, over: u > 1.9 }),
  stretch: (u, _k, time) => ({ key: mix(REST, STRETCH, during(u, 2.6, 0.7, 0.6)), w: 8, z: 0.85, eyes: 'free', power: 0, pack: true, shake: 0.005 * ramp(0.7, 1.2, u) * (1 - ramp(1.8, 2.1, u)) * (0.6 + 0.4 * Math.sin(time * 40)), over: u > 2.6 }),
  bow: (u) => ({ key: mix(REST, BOW, during(u, 2.3, 0.4, 0.55)), w: 9, z: 0.9, eyes: 'free', power: 0, pack: true, over: u > 2.3 }),
  brace: (u, k, time) => ({ key: mix(STAND, LEAN, Math.min(1, k * 1.5)), w: u < 0.2 ? 30 : 16, z: 0.75, eyes: 'free', power: 0, pack: true, shake: 0.016 * k * (0.7 + 0.3 * Math.sin(time * 13)), over: k < 0.05 && u > 0.4 }),
};
/** Flying fast: the staff along his left side, the lantern ahead; braking: both arms thrown wide. Places along the tilted body. */
const GLIDE = key({ hands: [0.0, V(-0.27, 0.82, -0.1)], palms: [V(-1, 0, 0), V(0.3, 0, -1)], fists: [1, 0.35], staff: { at: V(0.31, 0.96, 0.02), up: V(-0.03, 1, 0.1), hook: V(-0.25, 0, 1) } });
const HALT = key({ hands: [0.02, V(-0.56, 1.36, 0.34)], palms: [V(-1, 0, 0), V(-0.2, 0.1, 1)], fists: [1, 0], staff: { at: V(0.56, 1.24, 0.26), up: V(0.12, 1, -0.05), hook: V(-0.3, 0, 1) } });
export const glide = (fast: number, brake: number): Shot => ({ key: mix(GLIDE, HALT, brake), w: 15 + 10 * brake, z: 0.8, eyes: 'free', power: 0, prone: true, over: fast < 0.02 && brake < 0.05 });

/** The sun between two fingers: the arm stretched along its light, the other hand over the glasses. d = the sun's direction in the body frame. */
export function sunHeld(d: Vec3, time: number): Shot {
  const y = Math.max(-0.12, d[1]), h = Math.hypot(d[0], d[2]) || 1, s = Math.sqrt(1 - y * y) / h, e = V(d[0] * s, y, d[2] * s), high = ramp(0.25, 0.9, y), low = ramp(0.2, -0.1, y), r = 0.56;
  return {
    key: key({
      hip: V(0.02, 0.905 - 0.1 * low + 0.02 * high, -0.02 - 0.04 * low), bow: 0.1 * low - 0.24 * high, twist: 0.16, tip: 0.04, nod: 0,
      hands: [V(0.1, 1.615 + 0.03 * high, 0.2 - 0.04 * high), V(-0.17 + e[0] * r, 1.38 + e[1] * r, 0.02 + e[2] * r + 0.004 * Math.sin(time * 9))], palms: [V(-0.1, -1, 0.1), V(e[0] + 0.35, e[1], e[2])], fists: [0.05, 0.5],
      feet: [[0.13, 0, 0.12, 0.25 * high], [-0.13, 0, -0.13, 0.5 * high]], staff: NONE,
    }), w: 15, z: 0.85, eyes: 'at', power: 0, pack: true,
  };
}

/** Heavy steps of a spell on the ground: at these moments the boots or the staff hit it (s after the press, strength 0..1). */
export const SLAMS: Partial<Record<ToolId, Array<[number, number]>>> = { meteor: [[0.5, 1]], volcano: [[0.24, 0.9]], mend: [[0.7, 0.9]] };

// ------------------------------------------------------------------------------------------------ keys as numbers, for the springs

export const N = 42;
/** hip 0, bow 3, twist 4, tip 5, nod 6, left palm 7, right palm 10, normals 13 16, fists 19, feet 21 25, staff 29 32 35, holding 38, where 40 */
export function flat(k: Key, slip: number, out: number[]): number[] {
  const put = (i: number, v: readonly number[]): void => { for (let q = 0; q < v.length; q++) out[i + q] = v[q]; }, y = k.lift, back = -slip;
  put(0, [k.hip[0], k.hip[1] + y, k.hip[2] + back, k.bow, k.twist, k.tip, k.nod]);
  const up = mul(k.staff.up, 1 / Math.hypot(...k.staff.up));
  for (let i = 0; i < 2; i++) {
    const h = k.hands[i], on = typeof h === 'number', p: Vec3 = on ? [k.staff.at[0] + up[0] * (h as number), k.staff.at[1] + up[1] * (h as number), k.staff.at[2] + up[2] * (h as number)] : (h as Vec3);
    put(7 + i * 3, [p[0], p[1] + y, p[2] + back]); put(13 + i * 3, k.palms[i]); out[19 + i] = k.fists[i]; out[38 + i] = +on; out[40 + i] = on ? (h as number) : 0;
    const f = k.feet[i]; put(21 + i * 4, [f[0], f[1] + y, f[2] + back, f[3]]);
  }
  put(29, [k.staff.at[0], k.staff.at[1] + y, k.staff.at[2] + back]); put(32, up); put(35, k.staff.hook);
  return out;
}
/** How quick each number is against the spell's own pace: the head leads, the hips are heavy. */
export const PACE: number[] = Array.from({ length: N }, (_, i) => (i < 3 ? 0.82 : i < 6 ? 0.92 : i === 6 ? 1.25 : i < 19 ? 1.08 : i < 21 ? 1.5 : i < 29 ? 1.15 : i < 38 ? 1.08 : 1.9));
