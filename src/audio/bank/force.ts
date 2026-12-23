/** Big things: tools that move land, lightning, and the meteor. Shocks are built from N-waves, not from filtered noise. */
import { type Clip, Drift, Rng, TAU, ahr, breathing, clack, clamp, convolve, crunch, db, drive, edges, eq, eqAll, lerp, mix, mono, peak, ping, puff, rms, smooth, steepen, stereo, sweep } from '../dsp';
import { LOOP, type Recipes, band, howl } from './nature';

/**
 * Lightning heats a crooked channel kilometres long; every few metres of it send one N-shaped shock. They arrive one after the
 * other because each piece is at another distance. Adding them up IS thunder: the crack, the tearing, the roll.
 */
function thunder(rng: Rng, sr: number, dist: number): Clip {
  const near = dist < 500, o = stereo(sr, near ? 9 : 12), n = o.ch[0].length, layers = [o, stereo(sr, near ? 9 : 12), stereo(sr, near ? 9 : 12)];
  const seg = (p: number[], q: number[], amp: number, r0: number, when: number): void => {
    const m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2], r = Math.hypot(m[0], m[1], m[2]), l = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) || 1;
    const along = Math.abs(((q[0] - p[0]) * m[0] + (q[1] - p[1]) * m[1] + (q[2] - p[2]) * m[2]) / (l * r)), a = (amp * Math.exp(-((along / 0.42) ** 2)) * 200) / r;
    const T = Math.floor(sr * (0.0026 + 0.0024 * rng.next()) * (r / 250) ** 0.28), at = Math.floor(sr * (0.02 + when + (r - r0) / 340)), pan = clamp(m[2] / r, -0.8, 0.8);
    const lay = layers[r < 420 ? 0 : r < 950 ? 1 : 2];
    for (let c = 0; c < 2; c++) { const g = a * (c ? Math.sqrt((1 + pan) / 2) : Math.sqrt((1 - pan) / 2)), i0 = at + (c ? Math.round(pan * 14) : 0); for (let i = 0; i < T && i0 + i < n; i++) if (i0 + i >= 0) lay.ch[c][i0 + i] += g * (1 - (2 * i) / T); }
  };
  const channel = (from: number[], dir: number[], steps: number, amp: number, r0: number, when: number, fork: number): void => {
    let p = from, d = [...dir];
    for (let i = 0; i < steps; i++) {
      const w = 0.62;
      d = [d[0] + rng.gauss() * w, d[1] + rng.gauss() * w * 0.6, d[2] + rng.gauss() * w];
      const l = Math.hypot(d[0], d[1], d[2]) || 1; d = [d[0] / l, d[1] / l, d[2] / l];
      d = [lerp(d[0], dir[0], 0.3), lerp(d[1], dir[1], 0.3), lerp(d[2], dir[2], 0.3)];
      const q = [p[0] + d[0] * 7, Math.max(2, p[1] + d[1] * 7), p[2] + d[2] * 7];
      seg(p, q, amp, r0, when);
      if (rng.next() < fork) channel(q, [rng.gauss() * 0.9, dir[1] * 0.4, rng.gauss() * 0.9], 14 + rng.int(40), amp * 0.4, r0, when, 0);
      p = q;
    }
  };
    for (const [when, amp] of near ? [[0, 1], [0.055, 0.5], [0.13, 0.62], [0.24, 0.24]] : [[0, 1], [0.08, 0.55]]) {
    channel([dist, 4, 0], [0, 1, rng.range(-0.1, 0.1)], 150, amp, dist, when, 0.03);
    channel([dist + 40, 1000, 0], [0.45, 0.06, rng.range(-1, 1)], near ? 150 : 260, amp * 0.8, dist, when, 0.02);
  }
  if (near) { eqAll(layers[1], 'lp', 2300, 0.55); eqAll(layers[2], 'lp', 950, 0.55); }
  for (let c = 0; c < 2; c++) { mix(o.ch[c], layers[1].ch[c]); mix(o.ch[c], layers[2].ch[c]); }
  rms(o, 0.12);
  // hills answer
  for (let c = 0; c < 2; c++) {
    const ir = new Float32Array(Math.floor(sr * 5));
    for (let i = 0; i < ir.length; i++) ir[i] = rng.gauss() * 0.0035 * smooth(0.03, 0.5, i / sr) * Math.exp(-i / sr / 0.85);
    for (let e = 0; e < 16; e++) { const t = rng.range(0.25, 3), len = Math.floor(sr * rng.range(0.05, 0.22)), g = rng.gauss() * 0.05 * Math.exp(-t / 1.5); for (let i = 0; i < len; i++) { const j = Math.floor(t * sr) + i; if (j < ir.length) ir[j] += rng.gauss() * g * Math.sin((Math.PI * i) / len); } }
    eq(ir, sr, 'lp', 700, 0.6); ir[0] = 1;
    o.ch[c] = convolve(o.ch[c], ir).subarray(0, n) as Float32Array;
  }
  eqAll(o, 'lp', near ? 7200 : lerp(1500, 420, clamp((dist - 1200) / 2600, 0, 1)), 0.55);
  if (near) { // the leader's tearing silk just before
    for (let i = 0; i < 90; i++) puff(o, rng, 0.012 + rng.next() * 0.06, rng.range(0.001, 0.004), rng.log(1800, 9000), 0.7, 0.95 * rng.next() ** 1.7, rng.range(-0.6, 0.6), { attack: 0.0001 });
  }
  eqAll(o, 'low', 95, 0.7, near ? 7 : 4);
  peak(o, near ? 2.2 : 1.3); drive(o, 1);
  return peak(edges(o, 0.002, 2.5), 0.95);
}

/**
 * The hit, in the order the body notices it: a crack that has no pitch at all, a blow to the chest, and a tenth of a second later
 * the ground itself, very low, swelling. Then pieces: rock splitting, slabs letting go one after another, groans, long gaps between.
 */
function impact(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 15), n = o.ch[0].length, t0 = 0.13;
  const punch = (at: number, g: number, base: number, top: number, tau: number, cut: number, pan = 0): void => {
    const a = new Float32Array(Math.floor(sr * tau * 7));
    let p = 0;
    for (let i = 0; i < a.length; i++) { const t = i / sr; p += (TAU * (base + top * Math.exp(-t / 0.028) + base * 0.7 * Math.exp(-t / 0.16))) / sr; a[i] = Math.tanh(2.8 * Math.sin(p) * Math.exp(-t / tau) * Math.min(1, t / 0.0012)); }
    if (cut) eq(a, sr, 'lp', cut, 0.6);
    for (let c = 0; c < 2; c++) mix(o.ch[c], a, Math.floor((at + c * 0.0006) * sr), g * (1 + (c ? pan : -pan) * 0.6));
  };
  // the air is pulled away first
  sweep(o, rng, { dur: t0, env: (t) => 0.32 * (t / t0) ** 3, f: (t) => 500 + 5200 * (t / t0) ** 2, q: 0.6 });
  // crack: the front and its torn edge
  for (let c = 0; c < 2; c++) for (let i = 0; i < sr * 0.09; i++) { const t = i / sr, j = Math.floor((t0 + c * 0.0003) * sr) + i; o.ch[c][j] += 2 * (1 - t / 0.007) * Math.exp(-t / 0.007) * Math.min(1, i / 3); }
  sweep(o, rng, { at: t0, dur: 0.16, env: (t) => (t < 0.0006 ? t / 0.0006 : Math.exp(-(t - 0.0006) / 0.013) + 0.22 * Math.exp(-t / 0.05)), f: () => 1900, q: 0.6, type: 'hp', width: 0.5, gain: 3.4 });
  sweep(o, rng, { at: t0, dur: 0.2, env: (t) => Math.min(1, t / 0.001) * Math.exp(-t / 0.026), f: (t) => 3400 * Math.exp(-t / 0.05) + 900, q: 0.9, width: 0.4, gain: 3 });
  for (let i = 0; i < 26; i++) clack(o, rng, t0 + 0.004 + rng.next() ** 1.7 * 0.32, 300, 6500, 0.4, 1.3 * rng.next() ** 1.5, rng.range(-0.8, 0.8));
  // blow
  punch(t0, 1.3, 58, 230, 0.2, 0);
  sweep(o, rng, { at: t0, dur: 2.2, env: ahr(0.003, 0.09, 1.1), f: (t) => 260 + 900 * Math.exp(-t / 0.09), q: 0.8, gain: 1.7, width: 0.5 }); // what a phone can play of it
  // the ground answers
  const sub = new Float32Array(Math.floor(sr * 8)), w = new Drift(sub.length, sr, 0.3, 4, rng);
  for (let i = 0, p = 0, q = 0; i < sub.length; i++) { const t = i / sr, k = 1 + 0.05 * w.at(i); p += (TAU * (30 + 12 * Math.exp(-t / 0.5)) * k) / sr; q += (TAU * 51 * k) / sr; sub[i] = smooth(0.02, 0.26, t) * (1.25 * Math.sin(p) * Math.exp(-Math.max(0, t - 0.3) / 1.5) + 0.6 * Math.sin(q) * Math.exp(-t / 0.9)); }
  for (let c = 0; c < 2; c++) mix(o.ch[c], sub, Math.floor(t0 * sr), 1.05);
  sweep(o, rng, { at: t0, dur: 5, env: ahr(0.005, 0.16, 2.6), f: (t) => 210 + 5200 * Math.exp(-t / 0.34) + 700 * Math.exp(-t / 1.6), q: 0.6, type: 'lp', tilt: 0.24, gain: 1.05, width: 0.7 });
  // slabs let go, left and right, each one farther away and duller
  for (const [at, g, base, cut, pan] of [[0.47, 0.62, 52, 900, -0.5], [0.96, 0.46, 46, 620, 0.55], [1.72, 0.5, 40, 480, -0.2], [2.9, 0.3, 44, 380, 0.5], [4.4, 0.26, 37, 300, -0.6], [6.7, 0.15, 40, 240, 0.3]]) {
    punch(t0 + at, g, base, 90, 0.17, cut, pan);
    sweep(o, rng, { at: t0 + at, dur: 2.2, env: ahr(0.012, 0.05, 1.5), f: (t) => cut * (0.6 + 1.4 * Math.exp(-t / 0.2)), q: 0.6, type: 'lp', tilt: 0.3, gain: g * 0.75, width: 0.9 });
    for (let i = 0; i < 9; i++) clack(o, rng, t0 + at + rng.next() ** 1.5 * 0.5, 180, 2600, 0.3, g * 0.8 * rng.next() ** 1.4, clamp(pan + rng.range(-0.4, 0.4), -1, 1));
  }
  // splitting rock, thick at first, then single and far between
  crunch(o, rng, { at: t0 + 0.02, dur: 11, env: (t) => (Math.exp(-t / 0.7) + 0.13 * Math.exp(-t / 2.4)) * (1 - smooth(6, 10.8, t)), density: 130, decay: 0.012, heavy: 2.6, f: (t) => 1500 * Math.exp(-t / 3) + 420, q: 0.4, gain: 3.4, hp: 120, wide: 0.8 });
  // it groans
  for (const [at, f, d] of [[1.3, 88, 1.5], [3.4, 64, 1.9], [5.6, 76, 1.6]]) { const flt = new Float32Array(Math.floor(sr * d)); let p = 0; for (let i = 0; i < flt.length; i++) { const u = i / flt.length; p += (f * (1 - 0.25 * u) * (1 + 0.12 * rng.gauss() * 0.3)) / sr; const saw = 2 * (p - Math.floor(p)) - 1; flt[i] = saw * Math.sin(Math.PI * u) ** 1.6 * (0.6 + 0.4 * Math.sin(u * 40)); } eq(flt, sr, 'lp', 460, 0.8); eq(flt, sr, 'peak', 210, 2, 6); const pan = rng.range(-0.5, 0.5); for (let c = 0; c < 2; c++) mix(o.ch[c], flt, Math.floor((t0 + at) * sr), 0.11 * (1 + (c ? pan : -pan))); }
  // the ground keeps working, in lumps
  const roll = rms(breathing(2 ** Math.ceil(Math.log2(n)), sr, rng, [band(36, 0.4, 0, 8, 0.35, 2.6), band(70, 0.45, 0, 9, 0.4, 3), band(140, 0.5, -4, 9, 0.5, 3.5), band(300, 0.6, -10, 9, 0.5, 4)], (f) => Math.exp(-f / 120)), 1);
  for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) { const t = i / sr - t0; o.ch[c][i] += roll.ch[c][i] * 0.23 * smooth(0.1, 1, t) * (Math.exp(-Math.max(0, t - 1) / 1.5) + 0.22 * Math.exp(-Math.max(0, t - 1) / 4)) / 1.22; }
  // what lets a blow be a thing and not a tone: the body of the first tenth of a second
  for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) { const t = i / sr - t0; if (t > 0) o.ch[c][i] *= 1 + 0.42 * Math.exp(-((t / 0.085) ** 2)) - 0.2 * smooth(0.12, 0.5, t) * (1 - smooth(1.4, 3, t)); }
  eqAll(o, 'peak', 300, 0.65, -4); eqAll(o, 'peak', 2100, 0.9, 2);
  return peak(edges(drive(peak(o, 1.3), 1), 0.004, 3.5), 0.96);
}

/** Stones coming down: big ones you duck from, a patter of small ones, sand for a long time after. */
function debris(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 10), when = (): number => { for (;;) { const t = rng.next() * 9, d = smooth(0.1, 1.9, t) * Math.exp(-Math.max(0, t - 2.1) / 1.9); if (rng.next() < d) return t; } };
  for (let i = 0; i < 105; i++) {
    const t = when(), s = rng.next() ** 3, pan = rng.range(-0.95, 0.95), a = 0.12 + s;
    puff(o, rng, t, lerp(0.02, 0.13, s), lerp(240, 72, s), 0.9, a * 2, pan * 0.7, { attack: 0.0015 });
    clack(o, rng, t, lerp(900, 300, s), lerp(5200, 2600, s), 0.55, a * 1.9, pan);
    puff(o, rng, t + 0.004, lerp(0.04, 0.22, s), lerp(1300, 520, s), 0.5, a * 0.55, pan, { attack: 0.004 }); // the earth it throws up
    for (let b = rng.int(4), u = t, g = a * 0.4; b > 0; b--) { u += rng.range(0.08, 0.24); g *= 0.55; clack(o, rng, u, lerp(800, 260, s), 3800, 0.35, g, clamp(pan + rng.range(-0.2, 0.2), -1, 1)); }
  }
  crunch(o, rng, { at: 0.2, dur: 9.6, env: (t) => smooth(0, 1.8, t) * Math.exp(-Math.max(0, t - 2) / 2.1), density: 120, decay: 0.0024, heavy: 3, f: () => 3300, q: 0.4, gain: 1.9, hp: 500, wide: 0.9 });
  crunch(o, rng, { at: 0.8, dur: 9, env: (t) => 0.5 * smooth(0, 2.5, t) * Math.exp(-Math.max(0, t - 3) / 2.4), density: 900, decay: 0.0014, heavy: 2.2, f: () => 5600, q: 0.45, gain: 0.3, hp: 1800, wide: 0.9 });
  return peak(edges(o, 0.05, 1), 0.9);
}

/** The shock front going by: a slap of air, then the wind it drags behind, then everything loose. */
function shock(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 5);
  sweep(o, rng, { dur: 0.36, env: (t) => 0.55 * (t / 0.36) ** 3, f: (t) => 180 + 900 * (t / 0.36), q: 0.7 });
  const at = 0.34;
  for (const a of o.ch) { ping(a, sr, at, 74, 0.06, 1.1, { attack: 0.002, glide: -2 }); ping(a, sr, at, 43, 0.14, 0.9, { attack: 0.008 }); }
  sweep(o, rng, { at, dur: 4.4, env: ahr(0.014, 0.1, 3.3), f: (t) => 260 + 4200 * Math.exp(-t / 0.36), q: 0.55, type: 'lp', gain: 0.95, lag: 0.03 });
  sweep(o, rng, { at: at + 0.1, dur: 4, env: (t) => 0.55 * smooth(0, 0.3, t) * Math.exp(-t / 1.1), f: (t) => 1500 * Math.exp(-t / 1.6) + 260, q: 0.8, lag: 0.12 });
  crunch(o, rng, { at: at + 0.02, dur: 4, env: (t) => smooth(0, 0.12, t) * Math.exp(-t / 1), density: 700, decay: 0.006, heavy: 1.9, f: (t) => 4200 - 500 * t, q: 0.38, gain: 0.9, hp: 700, wide: 0.8 });
  sweep(o, rng, { at, dur: 0.12, env: (t) => 1.1 * Math.exp(-t / 0.02), f: () => 1700, q: 0.6, type: 'hp' });
  return peak(drive(edges(o, 0.05, 1.2), 1.3), 0.95);
}

/** Falling through air at many times the speed of sound: a rocket's crackle, only bigger, with something howling inside. */
function meteorLoop(rng: Rng, sr: number): Clip {
  const o = breathing(LOOP, sr, rng, [band(46, 0.4, -3, 4, 2, 9), band(84, 0.4, 0, 4.5, 2, 12), band(160, 0.45, 0, 5, 3, 15), band(330, 0.5, -3, 5, 3, 18), band(760, 0.6, -8, 3, 4, 20), band(1900, 0.7, -16, 3, 4, 22)], (f) => Math.exp(-f / 300));
  rms(o, 1);
  for (let c = 0; c < 2; c++) o.ch[c] = steepen(o.ch[c], 11);
  eqAll(o, 'lp', 3600, 0.5, 0, true);
  howl(o, rng, 146, 0.1, 40, 0.34, -0.3); howl(o, rng, 233, 0.1, 60, 0.22, 0.35); // something howls in it
  // it burns: crusts burst off, single and in volleys
  const volley = new Drift(LOOP, sr, 0.8, 7, rng), T = LOOP / sr;
  crunch(o, rng, { dur: T, env: (t) => db(clamp(volley.at(Math.floor(t * sr) % LOOP), -2, 2) * 7), density: 85, decay: 0.0042, heavy: 2.6, f: () => 1900, q: 0.4, gain: 26, hp: 380, lp: 8000, wide: 0.85, wrap: true });
  return rms(o);
}

/** Rock on rock under enormous load: it sticks, lets go, sticks. Every slip is a rough knock; dozens a second make the growl. */
function raise(rng: Rng, sr: number): Clip {
  const T = LOOP / sr, o = rms(breathing(LOOP, sr, rng, [band(38, 0.4, -5, 5, 1.2, 7), band(66, 0.4, -1, 5, 1.5, 9), band(125, 0.45, 0, 5, 2, 10), band(270, 0.5, -6, 5, 2, 12)], (f) => Math.exp(-f / 150)), 0.15);
  for (const [f0, lo, hi, g, pan] of [[31, 130, 900, 1, -0.35], [23, 90, 620, 1.1, 0.4], [44, 240, 1500, 0.6, 0.05]]) {
    const pace = new Drift(LOOP, sr, 0.5, 5, rng), load = new Drift(LOOP, sr, 0.4, 3, rng);
    for (let t = 0; t < T;) { const i = Math.floor(t * sr), a = g * 1.35 * db(clamp(load.at(i), -2, 2) * 6) * rng.range(0.4, 1); puff(o, rng, t, rng.range(0.014, 0.034), rng.log(lo, hi), rng.range(0.8, 1.8), a, pan + rng.range(-0.2, 0.2), { attack: 0.0012, wrap: true }); t += 1 / (f0 * 2 ** (clamp(pace.at(i), -2, 2) * 0.45)) * rng.range(0.7, 1.3); }
  }
  const e = new Drift(LOOP, sr, 0.4, 4, rng), lumps = (t: number): number => db(clamp(e.at(Math.floor(t * sr) % LOOP), -2, 2) * 5);
  crunch(o, rng, { dur: T, env: lumps, density: 300, decay: 0.007, heavy: 2.2, f: () => 820, q: 0.4, gain: 1.7, hp: 150, lp: 3600, wide: 0.8, wrap: true });
  crunch(o, rng, { dur: T, env: lumps, density: 420, decay: 0.0022, heavy: 2.5, f: () => 2900, q: 0.4, gain: 0.34, hp: 900, lp: 8000, wide: 0.9, wrap: true });
  for (let i = 0; i < T * 3.5; i++) { const t = rng.next() * T, g = rng.range(0.3, 1), pan = rng.range(-0.8, 0.8); clack(o, rng, t, 160, 1900, 0.35, g, pan, true); puff(o, rng, t, 0.12, 110, 1, g * 1.1, pan * 0.5, { wrap: true, attack: 0.003 }); }
  drive(rms(o, 0.3), 1.2);
  return rms(o);
}
/** Earth torn out in long handfuls, and falling back all the while. */
function dig(rng: Rng, sr: number): Clip {
  const T = LOOP / sr, o = rms(breathing(LOOP, sr, rng, [band(64, 0.5, 0, 5, 1, 6), band(150, 0.5, -3, 5, 1.5, 7)], (f) => Math.exp(-f / 150)), 0.05), grabs = [0.02, 0.98, 1.83, 2.95, 3.72, 4.66];
  for (const at of grabs) {
    const d = rng.range(0.5, 0.78), pan = rng.range(-0.35, 0.35), g = rng.range(0.7, 1);
    puff(o, rng, at, 0.2, 92, 1, 1.5 * g, pan, { wrap: true, attack: 0.008 });
    crunch(o, rng, { at, dur: d + 0.25, env: (t) => g * smooth(0, 0.07, t) * (0.55 + 0.45 * Math.sin(t * 21) ** 2) * (1 - smooth(d * 0.75, d + 0.2, t)), density: 520, decay: 0.011, heavy: 1.8, f: (t) => 430 + 520 * t, q: 0.42, gain: 2.9, hp: 90, lp: 2400, pan, wide: 0.6, wrap: true });
    crunch(o, rng, { at: at + 0.04, dur: d + 0.2, env: (t) => g * smooth(0, 0.1, t) * (1 - smooth(d * 0.7, d + 0.15, t)), density: 1200, decay: 0.0026, heavy: 2.1, f: () => 2300, q: 0.42, gain: 0.55, hp: 700, lp: 6000, pan, wide: 0.6, wrap: true });
    for (let i = 0; i < 5; i++) clack(o, rng, (at + rng.next() * d) % T, 260, 2200, 0.3, 0.42 * rng.next(), clamp(pan + rng.range(-0.5, 0.5), -1, 1), true);
  }
  crunch(o, rng, { dur: T, env: () => 1, density: 110, decay: 0.006, heavy: 2.6, f: () => 1000, q: 0.4, gain: 1.1, hp: 220, lp: 4500, wide: 0.95, wrap: true });
  return rms(o);
}
/** You called it. A breath drawn in by something very large. */
function call(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 4.2);
  for (let c = 0; c < 2; c++) for (const [f, g] of [[36.7, 1], [73.4, 0.8], [110, 0.42], [146.8, 0.26], [220, 0.12]]) {
    let p = rng.next() * 6;
    for (let i = 0; i < sr * 4; i++) { const t = i / sr; p += (TAU * f * (1 + 0.0025 * Math.sin(t * 3 + c * 2) + (c ? 0.0016 : -0.0016))) / sr; o.ch[c][i] += Math.sin(p) * g * (t < 1.6 ? (t / 1.6) ** 2.6 : Math.exp(-(t - 1.6) * 1.9)); }
  }
  drive(peak(o, 1.1), 1.2);
  sweep(o, rng, { dur: 1.62, env: (t) => 0.42 * (t / 1.62) ** 3.2, f: (t) => 300 + 3400 * (t / 1.62) ** 2, q: 0.9, lag: 0.03 });
  sweep(o, rng, { at: 1.6, dur: 2.4, env: (t) => 0.34 * Math.exp(-t * 2.6), f: (t) => 3000 * Math.exp(-t * 1.6) + 200, q: 0.7, lag: 0.05 });
  return peak(edges(o, 0.05, 0.8), 0.9);
}
function whoosh(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 2.2);
  sweep(o, rng, { dur: 2.1, env: (t) => Math.sin(Math.PI * Math.min(1, t / 2) ** 0.7) ** 2, f: (t) => 380 + 1500 * Math.sin(Math.PI * Math.min(1, t / 2) ** 0.7), q: 0.9, lag: 0.16 });
  return peak(edges(o, 0.05, 0.3), 0.8);
}
function tick(rng: Rng, sr: number): Clip {
  const o = mono(sr, 0.16), a = o.ch[0];
  ping(a, sr, 0.001, 620, 0.011, 0.6); ping(a, sr, 0.001, 1240, 0.008, 0.35); ping(a, sr, 0.001, 2790, 0.004, 0.16); puff(o, rng, 0, 0.004, 3800, 0.8, 0.25, 0, { attack: 0.0003 });
  return peak(edges(o, 0.0003, 0.04), 0.7);
}
function shutter(rng: Rng, sr: number): Clip {
  const o = mono(sr, 0.3), a = o.ch[0];
  for (const [t, g] of [[0.002, 1], [0.022, 0.4], [0.088, 0.75], [0.101, 0.3]]) { puff(o, rng, t, 0.008, rng.range(2600, 4600), 1, g, 0, { attack: 0.0003 }); ping(a, sr, t, rng.range(1500, 2300), 0.004, 0.5 * g); ping(a, sr, t, 260, 0.008, 0.4 * g); }
  sweep(o, rng, { at: 0.02, dur: 0.07, env: () => 0.05, f: () => 2100, q: 3 });
  return peak(edges(o, 0.0003, 0.05), 0.7);
}

export const FORCE: Recipes = {
  'impact': [48000, impact],
  'debris.0': [48000, debris], 'debris.1': [48000, debris],
  'shock': [48000, shock],
  'meteor': [48000, meteorLoop],
  'call': [32000, call],
  'thunder.near.0': [48000, (r, sr) => thunder(r, sr, 160)], 'thunder.near.1': [48000, (r, sr) => thunder(r, sr, 230)],
  'thunder.far.0': [24000, (r, sr) => thunder(r, sr, 1300)], 'thunder.far.1': [24000, (r, sr) => thunder(r, sr, 2300)], 'thunder.far.2': [24000, (r, sr) => thunder(r, sr, 3600)],
  'raise': [48000, raise], 'dig': [48000, dig], 'whoosh': [32000, whoosh], 'tick': [48000, tick], 'shutter': [48000, shutter],
};
