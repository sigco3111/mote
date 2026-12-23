/**
 * People. Every voice is a glottis (air pulses that never repeat exactly) and a throat (five resonances that move with the vowel);
 * nobody ever says a word. One such voice alone will always give the machine away. Twenty of them, each with another throat, pitch,
 * place and moment, half of it breath, between the walls of a village: that is what a crowd is, so whole crowds are what we render.
 */
import { type Clip, Rng, Svf, TAU, clack, clamp, convolve, crunch, edges, eq, eqAll, lerp, peak, puff, rms, smooth, stereo } from '../dsp';
import type { Recipes } from './nature';

/** The first five formants (Hz) and their widths, of an adult man; women and children have shorter throats, so theirs lie higher. */
type Mouth = [f1: number, f2: number, f3: number, f4: number, f5: number];
const A: Mouth = [740, 1180, 2560, 3500, 4400], E: Mouth = [560, 1750, 2500, 3550, 4500], I: Mouth = [300, 2200, 2900, 3600, 4600], O: Mouth = [480, 820, 2450, 3400, 4300], U: Mouth = [330, 740, 2300, 3300, 4200], M: Mouth = [270, 980, 2100, 3100, 4100], AH: Mouth = [880, 1350, 2650, 3600, 4500];
const WIDTH = [80, 95, 130, 190, 250];
type Curve = (t: number) => number;
interface Voice {
  dur: number;
  f0: Curve; // Hz
  amp: Curve; // 0..1
  vowel: Array<[at: number, m: Mouth]>; // seconds
  size: number; // 1 = man, 1.17 = woman, 1.35 = child
  effort: number; // 0 = murmur, 1 = scream: how hard the glottis slams shut, i.e. how bright it is
  breath?: number | Curve; // air rushing through
  rough?: number; // vocal folds out of step: what makes a scream alarming
  shake?: [hz: number, depth: number]; // vibrato or sobbing
  inward?: boolean; // breathing in
  loose?: number; // wider resonances: an open, shouting mouth rings less
  rasp?: number; // the false folds join in: fast, uneven beating, 45 to 90 a second. This is what the ear takes for terror
}

/** One person, dry, close. Adds into `out` from `at`. */
export function speak(out: Float32Array, sr: number, rng: Rng, at: number, v: Voice, gain = 1): void {
  const n = Math.floor(v.dur * sr), i0 = Math.floor(at * sr), y1 = new Float64Array(6), y2 = new Float64Array(6), b = new Float64Array(6), c = new Float64Array(6), a = new Float64Array(6), T = 1 / sr;
  let ph = 0, f = v.f0(0), jit = 1, shim = 1, sub = 0, odd = false, last = 0, hiss = 0, wander = 0, crack = 1, beat = rng.next(), pace = rng.range(50, 75), gate = 1, soft = 0, softer = 0;
  const dark = 1 - Math.exp((-TAU * lerp(1400, 3400, v.effort)) / sr); // above this a throat gives breath, not tone; harmonics up there are what makes a machine buzz
  const oq = lerp(0.72, 0.46, v.effort), shut = lerp(0.3, 0.1, v.effort); // open part of a cycle; how long the closing takes
  for (let i = 0; i < n; i++) {
    const t = i * T;
    if ((i & 31) === 0) {
      wander += (rng.gauss() * (0.011 + 0.16 * (v.rasp ?? 0)) - wander) * (0.08 + 0.12 * (v.rasp ?? 0));
      f = v.f0(t) * (1 + wander + (v.shake ? Math.sin(TAU * v.shake[0] * t + 1.3) * v.shake[1] * smooth(0.1, 0.5, t) : 0));
      let k = 0; while (k < v.vowel.length - 1 && v.vowel[k + 1][0] <= t) k++;
      const p = v.vowel[k], q = v.vowel[Math.min(k + 1, v.vowel.length - 1)], u = q === p ? 0 : smooth(0, 1, (t - p[0]) / Math.max(1e-3, q[0] - p[0]));
      for (let j = 0; j < 5; j++) {
        // a loud high voice opens the mouth so far that the first resonance follows the pitch
        let F = lerp(p[1][j], q[1][j], u) * v.size;
        if (j === 0) F = Math.max(F, f * 1.02);
        const w = WIDTH[j] * (1 + 0.9 * (1 - v.effort) * (j ? 0.5 : 0.3)) * v.size * (v.loose ?? 1.5), r = Math.exp(-Math.PI * w * T);
        c[j] = -r * r; b[j] = 2 * r * Math.cos(TAU * Math.min(F, sr * 0.46) * T); a[j] = 1 - b[j] - c[j];
      }
    }
    ph += f * jit * T;
    if (ph >= 1) {
      ph -= 1; odd = !odd;
      jit = 1 + rng.gauss() * (0.006 + 0.035 * (v.rough ?? 0)); shim = 1 + rng.gauss() * (0.04 + 0.2 * (v.rough ?? 0));
      // now and then the folds beat in pairs for a while: a crack in the voice
      if (v.rough && rng.next() < 0.03) crack = rng.next() < 0.55 ? 1 : 1 - v.rough * rng.range(0.4, 0.95);
      sub = odd ? crack : 1;
    }
    // flow rises slowly and is cut off quickly; what we hear is how fast it changes
    let flow = 0;
    if (ph < oq) { const u = ph / oq, k = 1 - shut; flow = u < k ? 0.5 - 0.5 * Math.cos((Math.PI * u) / k) : Math.cos((Math.PI / 2) * ((u - k) / shut)); }
    flow *= shim * sub;
    const pulse = (flow - last) * (sr / f) * 0.16; last = flow;
    hiss += ((rng.next() * 2 - 1) - hiss) * 0.72;
    if (v.rasp) { beat += pace * T; if (beat >= 1) { beat -= 1; pace = clamp(pace + rng.gauss() * 9, 42, 92); gate = 1 - v.rasp * rng.range(0.35, 1); } }
    const air = typeof v.breath === 'function' ? v.breath(t) : v.breath ?? 0.05, e = v.amp(t) * (v.rasp ? 1 - (1 - gate) * (0.5 - 0.5 * Math.cos(TAU * beat)) : 1);
    soft += (pulse - soft) * dark; softer += (soft - softer) * dark;
    let x = (v.inward ? softer * 0.2 : softer * 1.25) + hiss * air * (v.inward ? 1 : 0.35 + 0.9 * flow);
    for (let j = 0; j < 5; j++) { const y = a[j] * x + b[j] * y1[j] + c[j] * y2[j]; y2[j] = y1[j]; y1[j] = y; x = y; }
    if (i0 + i < out.length) out[i0 + i] += x * e * gain;
  }
}

/** An envelope from corner points [seconds, value], rounded. */
const line = (...p: Array<[number, number]>): Curve => (t) => { let i = 0; while (i < p.length - 1 && p[i + 1][0] <= t) i++; const q = p[Math.min(i + 1, p.length - 1)], u = q === p[i] ? 0 : (t - p[i][0]) / (q[0] - p[i][0]); return lerp(p[i][1], q[1], u * u * (3 - 2 * u)); };
const bump = (inS: number, dur: number, outS: number): Curve => (t) => smooth(0, inS, t) * (1 - smooth(dur - outS, dur, t));
interface Body { f: number; size: number }
const MAN = (r: Rng): Body => ({ f: r.range(98, 150), size: r.range(0.94, 1.05) }), WOMAN = (r: Rng): Body => ({ f: r.range(185, 255), size: r.range(1.1, 1.22) }), CHILD = (r: Rng): Body => ({ f: r.range(275, 340), size: r.range(1.26, 1.4) });
const someone = (r: Rng, i: number): Body => [WOMAN, MAN, WOMAN, MAN, CHILD, WOMAN, MAN][i % 7](r);

/**
 * Many at once. Everybody stands somewhere: the first rows are heard themselves, the ones behind mostly as what the walls make of
 * them, later, duller, quieter. Copies at other speeds are the last rows; one never hears them, only that there are more.
 */
function throng(rng: Rng, sr: number, dur: number, n: number, within: number, one: (r: Rng, i: number, out: Float32Array, at: number) => void, o: { front?: number; walls?: number; bias?: number; copies?: number } = {}): Clip {
  const c = stereo(sr, dur), back = stereo(sr, dur), len = c.ch[0].length;
  for (let i = 0; i < n; i++) {
    const a = new Float32Array(len), far = i < (o.front ?? 2) ? rng.range(0, 0.25) : rng.range(0.3, 1), pan = clamp(rng.gauss() * 0.45, -0.95, 0.95), at = 0.01 + rng.next() ** (o.bias ?? 1.5) * within + far * 0.05;
    one(rng, i, a, at);
    let pk = 1e-6; for (let j = 0; j < len; j++) pk = Math.max(pk, Math.abs(a[j]));
    const g = lerp(1, 0.34, far) / pk, L = Math.cos((pan + 1) * Math.PI / 4) * g, R = Math.sin((pan + 1) * Math.PI / 4) * g, k = 1 - Math.exp((-TAU * lerp(5200, 1900, far)) / sr), off = Math.round(pan * 0.0005 * sr), near = 0.8 * (1 - far) ** 1.3, wet = 0.3 + 0.6 * far;
    let y = 0;
    for (let j = 0; j < len; j++) {
      y += (a[j] - y) * k; if (y < 1e-12 && y > -1e-12) { y = 0; continue; }
      const l = Math.min(len - 1, Math.max(0, j + off)), r = Math.min(len - 1, Math.max(0, j - off));
      c.ch[0][l] += y * L * near; c.ch[1][r] += y * R * near; back.ch[0][l] += y * L * wet; back.ch[1][r] += y * R * wet;
    }
  }
  if (o.copies !== 0) {
    const src = back.ch.map((a) => a.slice());
    for (const [rate, late, g, flip] of [[0.9, 0.34, 0.45, 1], [1.09, 0.71, 0.4, 0]]) {
      const i0 = Math.floor(late * Math.min(1, within) * sr);
      for (let e = 0; e < 2; e++) { const a = src[flip ? 1 - e : e], d = back.ch[e]; for (let i = 0; i + i0 < len; i++) { const x = i * rate, j = Math.floor(x); if (j + 1 >= len) break; d[i + i0] += (a[j] + (a[j + 1] - a[j]) * (x - j)) * g; } }
    }
  }
  for (let e = 0; e < 2; e++) {
    const ir = new Float32Array(Math.floor(sr * 1.5));
    for (let j = 0; j < ir.length; j++) { const t = j / sr; ir[j] = rng.gauss() * 0.045 * smooth(0.016, 0.08, t) * Math.exp(-t / 0.36); }
    for (let k = 0; k < 9; k++) ir[Math.floor(rng.range(0.013, 0.09) * sr)] += rng.range(0.4, 1) * (rng.next() < 0.5 ? -1 : 1);
    eq(ir, sr, 'lp', 2500, 0.6);
    let sum = 0; for (const v of ir) sum += v * v;
    const g = (o.walls ?? 1) / Math.sqrt(sum); for (let j = 0; j < ir.length; j++) ir[j] *= g;
    ir[0] += 0.4;
    const w = convolve(back.ch[e], ir), d = c.ch[e]; for (let i = 0; i < len; i++) d[i] += w[i];
  }
  eqAll(c, 'hp', 150, 0.7); eqAll(c, 'peak', 3400, 0.8, -4); eqAll(c, 'lp', 5200, 0.6);
  return peak(edges(c, 0.004, 0.25), 0.9);
}

/** Something called out: one to three syllables. No words, but each begins the way words do: with breath, closed lips or a glide. */
function call(out: Float32Array, sr: number, r: Rng, at: number, w: Body, hi: number, o: { n?: number; effort: number; rasp: number; end?: number }): void {
  const n = o.n ?? 1 + r.int(3), top = r.int(n);
  for (let k = 0, t = at; k < n; k++) {
    const last = k === n - 1, d = last ? r.range(0.22, 0.52) : r.range(0.1, 0.19), f = hi * (k === top ? 1 : r.range(0.7, 0.88)), way = r.int(4), v = r.pick([A, AH, E, O, A]);
    speak(out, sr, r, t, {
      dur: d, f0: line([0, f * r.range(0.72, 0.9)], [d * 0.22, f], [d * 0.55, f * r.range(0.84, 1.05)], [d, f * (last ? o.end ?? 0.5 : 0.78)]), amp: (u) => smooth(0, way ? 0.045 : 0.07, u) * (1 - smooth(d * 0.42, d, u) ** 1.3),
      vowel: [[0, [O, M, U, I][way]], [way ? 0.075 : 0.03, v], [d * 0.6, v], [d, r.pick([E, O, U, A])]], size: w.size, effort: o.effort, breath: (u) => 1 + (way ? 0.8 : 3.4) * (1 - smooth(0.02, 0.1, u)) + smooth(d * 0.5, d, u), rough: 0.6, rasp: o.rasp, loose: 2.3,
    }, k === top ? 1 : 0.7);
    t += d + (last ? 0 : r.range(0.012, 0.055));
  }
}

/** Everybody saw it. A few draw their breath, sharply; the rest cannot help an "oh" that falls and dies away. */
const gasp = (rng: Rng, sr: number): Clip => throng(rng, sr, 2.7, 22, 0.3, (r, i, out, at) => {
  const w = someone(r, i);
  if (i % 3 === 0) {
    const d = r.range(0.17, 0.32), a = new Svf(), b = new Svf(), c = new Svf(), i0 = Math.floor(at * sr), n = Math.floor(d * sr), hi = w.f * r.range(1.9, 2.6);
    for (let j = 0; j < n; j++) { // a throat drawing air: hoarse, rising, cut off
      const u = j / n; if ((j & 31) === 0) { a.set(lerp(560, 980, u) * w.size, 3, sr); b.set(lerp(1350, 1900, u) * w.size, 3.5, sr); c.set(lerp(2600, 3300, u) * w.size, 2.5, sr); }
      const x = rng.next() * 2 - 1, y = a.run(x).bp + b.run(x).bp * 0.9 + c.run(x).bp * 0.4; if (i0 + j < out.length) out[i0 + j] += y * smooth(0, 0.3, u) * (1 - smooth(0.84, 1, u));
    }
    speak(out, sr, r, at + d * 0.25, { dur: d * 0.75, f0: line([0, hi * 0.8], [d * 0.75, hi * 1.15]), amp: bump(0.05, d * 0.75, 0.05), vowel: [[0, A], [d, E]], size: w.size, effort: 0.3, breath: 1.2, inward: true, rough: 0.7, loose: 2 }, 0.5);
    return;
  }
  const d = r.range(0.32, 0.85), hi = w.f * r.range(1.3, 1.85), t = at + r.range(0.2, 0.46);
  speak(out, sr, r, t, { dur: d, f0: line([0, hi * 0.86], [0.07, hi], [d * 0.4, hi * 0.88], [d, hi * 0.52]), amp: (u) => smooth(0, 0.035, u) * (1 - smooth(d * 0.2, d, u)), vowel: [[0, r.pick([A, AH, O])], [0.12, r.pick([O, A])], [d, U]], size: w.size, effort: 0.3, breath: (u) => 2.4 - 1.2 * smooth(0, 0.08, u), rough: 0.35, loose: 2.3 });
}, { front: 4, walls: 1, copies: 1 });

/** Panic. Most of it is calling: short, high, over each other. A few just scream, torn rather than sung, until the air is gone. */
const scream = (rng: Rng, sr: number): Clip => throng(rng, sr, 4.4, 22, 2.5, (r, i, out, at) => {
  const w = someone(r, i), man = w.size < 1.08;
  if (i % 4 !== 2) {
    call(out, sr, r, at, w, w.f * (man ? r.range(1.7, 2.7) : r.range(1.6, 2.4)), { effort: 0.6, rasp: r.range(0.15, 0.6) });
    if (r.next() < 0.4) call(out, sr, r, at + r.range(0.7, 1.3), w, w.f * r.range(1.5, 2.2), { effort: 0.6, rasp: r.range(0.2, 0.6) });
    return;
  }
  const d = r.range(0.5, 1.15), top = w.f * r.range(2.3, 3.4) * (w.size > 1.25 ? 0.85 : 1), rise = r.range(0.05, 0.12), wob = r.range(5, 11), deep = r.range(0.02, 0.05), p0 = r.next() * 6, pitch = line([0, top * 0.62], [rise, top], [d * 0.45, top * r.range(0.9, 1.12)], [d, top * 0.45]);
  speak(out, sr, r, at, { dur: d, f0: (t) => pitch(t) * (1 + deep * Math.sin(TAU * wob * t + p0 + 2 * Math.sin(t * 13))), amp: (t) => smooth(0, 0.03, t) * (1 - smooth(d * 0.4, d, t) ** 1.2), vowel: [[0, r.pick([E, O, A])], [rise * 1.5, AH], [d, r.pick([A, E, O])]], size: w.size, effort: 0.8, breath: 2.4, rough: 0.9, rasp: r.range(0.6, 0.95), loose: 2.8 });
}, { front: 5, walls: 1, bias: 0.9 });

/** A village square that has just been saved: "hey", "yeah", somebody whoops, and hands. */
const cheer = (rng: Rng, sr: number): Clip => {
  const c = throng(rng, sr, 4.8, 24, 2, (r, i, out, at) => {
    const w = someone(r, i), man = w.size < 1.08, hi = w.f * (man ? r.range(1.5, 2.2) : r.range(1.35, 1.9));
    if (i % 5 === 1) { const d = r.range(0.5, 0.95), up = r.range(1.45, 1.9); speak(out, sr, r, at, { dur: d, f0: line([0, hi * 0.7], [d * 0.55, hi * up], [d * 0.8, hi * up * 0.96], [d, hi * 0.8]), amp: (t) => smooth(0, 0.08, t) * (1 - smooth(d * 0.6, d, t)), vowel: [[0, U], [d * 0.6, [U, O][r.int(2)]], [d, U]], size: w.size, effort: 0.4, breath: 1.1, rough: 0.3, loose: 1.9 }); return; }
    call(out, sr, r, at, w, hi, { n: 1 + r.int(2), effort: 0.5, rasp: r.range(0.05, 0.4), end: r.range(0.5, 0.8) });
    if (r.next() < 0.5) call(out, sr, r, at + r.range(0.6, 1.4), w, hi * r.range(0.85, 1.1), { n: 1, effort: 0.45, rasp: 0.2 });
  }, { front: 5, walls: 1, bias: 0.9 }), k = claps(rng, sr);
  for (let e = 0; e < 2; e++) for (let i = 0; i < k.ch[e].length && i + 0.25 * sr < c.ch[e].length; i++) c.ch[e][i + Math.floor(0.25 * sr)] += k.ch[e][i] * 0.5;
  return peak(edges(c, 0.004, 0.4), 0.9);
};
/** Grief: long, falling, with sobs in it; not many, not together. */
const mourn = (rng: Rng, sr: number): Clip => throng(rng, sr, 5.6, 8, 3, (r, i, out, at) => {
  const w = someone(r, i), d = r.range(1.1, 2.3), hi = w.f * r.range(1.3, 1.75), sob = r.range(3.6, 5.4);
  speak(out, sr, r, at, { dur: d, f0: (t) => line([0, hi * 0.9], [d * 0.15, hi], [d, hi * 0.58])(t) * (1 + 0.035 * Math.sin(TAU * sob * t)), amp: (t) => bump(0.1, d, d * 0.55)(t) * (0.45 + 0.55 * Math.max(0, Math.sin(TAU * sob * 0.5 * t + 0.6)) ** 0.7), vowel: [[0, O], [d * 0.4, r.pick([A, U, O])], [d, U]], size: w.size, effort: 0.35, breath: 1.3, rough: 0.35, loose: 2.4 });
}, { front: 2, walls: 0.8, bias: 1 });
/** Kneeling: an open fifth, hummed. Built on A so that the engine can bring it into the key of the moment. */
const pray = (rng: Rng, sr: number): Clip => throng(rng, sr, 7.5, 15, 0.7, (r, i, out, at) => {
  const woman = i % 3 === 0, d = r.range(4.4, 6), f = (woman ? [220, 330][r.int(2)] : [110, 110, 165][r.int(3)]) * 2 ** (r.gauss() * 13 / 1200), start = r.range(0.94, 0.985);
  speak(out, sr, r, at, { dur: d, f0: line([0, f * start], [r.range(0.3, 0.8), f], [d, f * 0.99]), amp: (t) => smooth(0, 0.9, t) * (1 - smooth(d - 1.9, d, t)) * (0.85 + 0.15 * Math.sin(t * 2.3 + i)), vowel: [[0, M], [1.1, U], [2.7, O], [4, U], [d, M]], size: woman ? 1.15 : 0.98, effort: 0.15, breath: 0.7, shake: [r.range(4.2, 5.8), r.range(0.004, 0.012)], loose: 2 });
}, { front: 3, walls: 1, bias: 1, copies: 0 });
/** Children running about, one after the other laughing. */
const laugh = (rng: Rng, sr: number): Clip => throng(rng, sr, 3.6, 5, 1.6, (r, i, out, at) => {
  const w = i === 3 ? WOMAN(r) : CHILD(r), n = 3 + r.int(5); let t = at;
  for (let k = 0; k < n; k++) { const d = r.range(0.09, 0.15), f = w.f * lerp(1.7, 1.1, k / n) * r.range(0.9, 1.12); speak(out, sr, r, t, { dur: d + 0.04, f0: line([0, f * 1.08], [d, f * 0.86]), amp: bump(0.02, d + 0.04, 0.08), vowel: [[0, r.pick([E, A, AH])], [d, A]], size: w.size, effort: 0.5, breath: (u) => 2.2 - 1.3 * smooth(0, 0.06, u), rough: 0.4, loose: 2.6 }, lerp(1, 0.4, k / n)); t += r.range(0.15, 0.22); }
}, { front: 2, walls: 0.6, bias: 1, copies: 0 });

/** Hands. Two palms never land flat: the fingers first, the pocket of air a few thousandths later, with a pitch of its own size. */
function claps(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 4.4), far = stereo(sr, 4.4);
  for (let p = 0; p < 17; p++) {
    const near = p < 3, c = near ? o : far, pan = rng.range(-0.9, 0.9), home = rng.log(720, 1900), rate = rng.range(2.6, 4.7), g = near ? rng.range(0.55, 1) : 0.5, till = rng.range(2.4, 4.1), flam = rng.range(0.004, 0.011);
    for (let t = rng.next() * 0.9; t < till; t += (1 / rate) * rng.range(0.78, 1.26)) {
      const e = g * rng.range(0.5, 1.1) * (1 - 0.75 * smooth(till - 1.3, till, t)), f = home * rng.range(0.86, 1.16);
      puff(c, rng, t, 0.012, f * 1.7, 1.2, e * 0.55, pan, { attack: 0.0012 }); puff(c, rng, t + flam, rng.range(0.024, 0.042), f, 1.7, e * 1.5, pan, { attack: 0.0018 }); puff(c, rng, t + flam, 0.03, f * 0.42, 1.5, e * 0.8, pan, { attack: 0.002 });
      if (rng.next() < 0.5) puff(c, rng, t + flam + rng.range(0.006, 0.013), 0.018, f * 1.25, 1.6, e * 0.6, pan, { attack: 0.0015 });
    }
  }
  for (let e = 0; e < 2; e++) {
    const ir = new Float32Array(Math.floor(sr * 0.5)); for (let j = 0; j < ir.length; j++) { const t = j / sr; ir[j] = rng.gauss() * 0.05 * smooth(0.008, 0.04, t) * Math.exp(-t / 0.11); }
    ir[0] = 0.35; eq(ir, sr, 'lp', 2600, 0.6); const w = convolve(far.ch[e], ir); for (let i = 0; i < o.ch[e].length; i++) o.ch[e][i] += w[i];
  }
  eqAll(o, 'high', 2600, 0.6, -9); eqAll(o, 'lp', 5200, 0.6);
  return peak(edges(o, 0.002, 0.3), 0.8);
}
/** Building again: a mallet on a peg, a plank set down, a saw for two strokes. */
function labour(rng: Rng, sr: number, i: number): Clip {
  const o = stereo(sr, 2);
  if (i === 2) { for (let k = 0; k < 4; k++) crunch(o, rng, { at: k * 0.42, dur: 0.34, env: (t) => Math.sin(Math.PI * clamp(t / 0.34, 0, 1)) * (k % 2 ? 0.7 : 1), density: 900, decay: 0.0016, heavy: 1.3, f: (t) => (k % 2 ? 1500 : 1900) + 900 * t, q: 1.3, gain: 1, hp: 500, lp: 5200, wide: 0.2 }); return peak(edges(o, 0.004, 0.1), 0.7); }
  const f = rng.log(260, 420), n = i ? 2 : 4;
  for (let k = 0, t = 0; k < n; k++) { clack(o, rng, t, f, f * 6, 0.7, 1.2 * rng.range(0.7, 1)); clack(o, rng, t + 0.002, f * 0.5, f * 1.7, 0.5, 0.9); puff(o, rng, t, 0.03, 190, 0.9, 0.9, 0, { attack: 0.001 }); t += i ? rng.range(0.5, 0.7) : rng.range(0.34, 0.4); }
  eqAll(o, 'lp', 4200, 0.6);
  return peak(edges(o, 0.001, 0.2), 0.8);
}

/**
 * The tree's choir: fourteen people holding one vowel, forever. They are up to a sixth of a semitone apart, each swells and breathes
 * when it pleases, and there is as much air as voice in it; otherwise it turns into an organ.
 */
function choir(rng: Rng, sr: number, f: number): Clip {
  const len = 2 ** 18 / sr, lap = 0.9, o = stereo(sr, len), n = o.ch[0].length, full = len + lap, low = f < 170, m = Math.floor(lap * sr);
  for (let k = 0; k < 14; k++) {
    const one = new Float32Array(Math.floor(full * sr)), pan = rng.range(-0.95, 0.95), size = (low ? 1 : 1.16) * rng.range(0.92, 1.08), F = f * 2 ** (clamp(rng.gauss() * 9, -17, 17) / 1200), late = rng.int(400), open = rng.next(), p0 = rng.next() * 6, slow = rng.range(0.13, 0.31), drift = rng.range(0.002, 0.006);
    const breathe = rng.range(3.3, 5.4), when = rng.next(), phrase = (t: number): number => (t / breathe + when) % 1; // everybody takes breath in his own time, and slides into the note again
    speak(one, sr, rng, 0, { dur: full, f0: (t) => F * (1 + drift * Math.sin(t * 1.3 + p0)) * (1 - 0.024 * Math.exp((-phrase(t) * breathe) / 0.13)), amp: (t) => { const u = phrase(t); return smooth(0, 0.24, u) * (1 - smooth(0.8, 0.97, u)) * (0.7 + 0.3 * Math.sin(TAU * slow * t + p0)); }, vowel: open < 0.5 ? [[0, A], [full * 0.5, O], [full, A]] : [[0, O], [full * 0.5, A], [full, O]], size, effort: 0.12, breath: 1.5, shake: [rng.range(4.5, 6), rng.range(0.006, 0.011)], loose: 2.2 });
    const L = Math.cos((pan + 1) * Math.PI / 4), R = Math.sin((pan + 1) * Math.PI / 4), g = rng.range(0.5, 1);
    for (let i = 0; i < n; i++) { const w = i < m ? Math.sin((Math.PI / 2) * (i / m)) : 1, y = one[i] * w + (i < m ? one[n + i] * Math.cos((Math.PI / 2) * (i / m)) : 0); o.ch[0][i] += y * L * g; o.ch[1][(i + late) % n] += y * R * g; }
  }
  eqAll(o, 'hp', f * 0.7, 0.7, 0, true); eqAll(o, 'peak', 3600, 0.8, -7, true); eqAll(o, 'peak', 1300, 0.7, -5, true); eqAll(o, 'high', 3300, 0.5, -9, true);
  return rms(o, 0.2);
}

const many = (name: string, n: number, make: (r: Rng, sr: number, i: number) => Clip, rate = 32000): Recipes => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${name}.${i}`, [rate, (r: Rng, sr: number) => make(r, sr, i)]])) as Recipes;
export const CHOIR = [45, 57, 64, 69, 76];
export const CROWD: Recipes = {
  ...many('gasp', 2, gasp), ...many('scream', 4, scream), ...many('cheer', 3, cheer), ...many('mourn', 2, mourn), ...many('laugh', 2, laugh), ...many('labour', 3, labour), ...many('pray', 2, pray),
  ...Object.fromEntries(CHOIR.map((m) => [`choir.${m}`, [32000, (r: Rng, sr: number) => choir(r, sr, 440 * 2 ** ((m - 69) / 12))]])) as Recipes,
};
