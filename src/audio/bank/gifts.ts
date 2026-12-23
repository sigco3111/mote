/** The two gifts that are not a tree: time that turns back (mend), and a night of lanterns, strings and fireworks (feast). */
import { type Clip, Drift, Rng, Svf, TAU, ahr, bell, clack, clamp, crunch, db, drive, edges, eq, eqAll, lerp, midi, mix, peak, ping, puff, rms, smooth, spectral, steepen, stereo, sweep } from '../dsp';
import { LOOP, type Recipes } from './nature';
import { thump } from './powers';

export const LUTE = [45, 50, 55, 60, 65, 70, 75, 80, 85];

/* ---------- mend ---------- */
const backwards = (c: Clip): Clip => { for (const a of c.ch) a.reverse(); return c; };
export const REWIND = 0.95; // s until the blow that never was
/** A blow, backwards: first its dust comes home, then its thunder, then the blow itself, and at that moment there is nothing. */
function rewind(rng: Rng, sr: number): Clip {
  const o = stereo(sr, REWIND);
  sweep(o, rng, { dur: 0.9, env: (t) => Math.exp(-t / 0.17), f: (t) => 280 + 3000 * Math.exp(-t / 0.13), q: 0.6, width: 0.8, gain: 1.5 });
  thump(o, 0.002, 0.7, 56, 120, 0.17);
  crunch(o, rng, { dur: 0.92, env: (t) => Math.exp(-t / 0.24), density: 260, decay: 0.006, heavy: 2.2, f: () => 1500, q: 0.4, gain: 2, hp: 200, lp: 6000, wide: 0.9 });
  for (let i = 0; i < 130; i++) { const u = rng.next() ** 1.5 * 0.84; puff(o, rng, u, rng.range(0.03, 0.1), rng.log(2300, 8800), 20, 1.5 * Math.exp(-u / 0.4) * rng.next() ** 1.4, rng.range(-0.95, 0.95), { attack: 0.0008 }); }
  eqAll(o, 'hp', 36, 0.7);
  return peak(edges(backwards(o), 0.06, 0.003), 0.9);
}
/**
 * Five seconds of a village falling down, run backwards: every piece swells out of nowhere, flies in and is suddenly at rest. There, and
 * only there, time runs forwards: stone sits on stone, a beam finds its notch, tiles close, and last the roof comes down on the walls.
 */
function mend(rng: Rng, sr: number): Clip {
  const L = 6.4, o = stereo(sr, L), sit = stereo(sr, L);
  const piece = (at: number, kind: number, g: number): void => { // at = when it is home
    const pan = rng.range(-0.9, 0.9), b = L - at, fly = rng.range(0.22, 0.62), [lo, hi, hard, body, tau] = [[620, 4200, 0.7, 250, 0.05], [230, 1900, 0.5, 178, 0.09], [1700, 7000, 0.85, 620, 0.02]][kind];
    puff(o, rng, b, fly, rng.log(500, 1700), 0.9, 0.5 * g, pan, { attack: 0.0015, f1: rng.log(260, 700) });
    clack(o, rng, b + 0.004, lo, hi, hard, 0.8 * g, pan); if (rng.next() < 0.5) clack(o, rng, b + rng.range(0.06, 0.17), lo, hi, hard, 0.4 * g, clamp(pan * 1.2, -1, 1));
    clack(sit, rng, at, lo, hi, hard, 1.7 * g, pan); puff(sit, rng, at, tau, body * rng.range(0.85, 1.2), 1.7, 2.7 * g, pan, { attack: 0.0014 }); puff(sit, rng, at, tau * 0.7, body * 2.7, 1.5, 0.8 * g, pan, { attack: 0.001 });
    if (kind < 2 && rng.next() < 0.6) crunch(sit, rng, { at, dur: 0.16, env: (t) => Math.exp(-t / 0.04), density: 700, decay: 0.004, f: () => 1800, gain: 0.5 * g, pan, hp: 400, lp: 5200 }); // mortar
  };
  const N = 44;
  for (let i = 0; i < N; i++) { const u = (i + rng.range(-0.4, 0.4)) / N, at = 0.42 + 3.95 * clamp(u, 0, 1) ** 0.78; piece(at, rng.next() < 0.45 ? 0 : rng.next() < 0.55 ? 1 : 2, (0.22 + 0.78 * rng.next() ** 1.7) * lerp(0.55, 1, u)); }
  // the ridge, the last beam, the door
  for (const [at, g, f, pan] of [[4.5, 0.75, 92, -0.25], [4.82, 0.65, 108, 0.35], [5.24, 1, 74, 0]]) {
    puff(o, rng, L - at, 0.5, 420, 0.8, 1.4 * g, pan, { attack: 0.002, f1: 190 });
    puff(sit, rng, at, 0.26, f, 1.5, 4 * g, pan, { attack: 0.003 }); puff(sit, rng, at, 0.1, f * 2.6, 1.4, 2.4 * g, pan, { attack: 0.0015 }); clack(sit, rng, at, 190, 2100, 0.45, 1.7 * g, pan); clack(sit, rng, at + 0.055, 260, 2600, 0.5, 0.5 * g, -pan);
  }
  // earth runs uphill, the hollow fills
  const pour = (t: number): number => smooth(0.05, 1, t) * (1 - smooth(4.2, 5.2, t));
  crunch(o, rng, { dur: L, env: (t) => pour(L - t), density: 70, decay: 0.014, heavy: 2.4, f: (t) => 480 + 130 * (L - t), q: 0.45, gain: 0.9, hp: 140, lp: 2600, wide: 0.9 });
  sweep(o, rng, { dur: L, env: (t) => 0.45 * pour(L - t), f: (t) => 62 + 17 * (L - t), q: 0.9, type: 'lp', gain: 1.6 });
  // golden dust, falling upwards into place: higher and denser until the last piece sits
  for (let t = 0.1; t < 5.2; t += rng.range(0.004, 0.034) * (1.5 - 0.2 * t)) { const u = t / 5.2; puff(o, rng, L - t, rng.range(0.05, 0.22), rng.log(lerp(1500, 2600, u), lerp(4200, 9000, u)), 24, 1.5 * rng.next() ** 2 * smooth(0, 0.3, u), rng.range(-0.95, 0.95), { attack: 0.0008 }); }
  backwards(o);
  for (let c = 0; c < 2; c++) mix(o.ch[c], sit.ch[c]);
  eqAll(o, 'hp', 34, 0.7);
  return peak(drive(peak(edges(o, 0.02, 0.5), 1.25), 1), 0.92);
}

/* ---------- feast: the players ---------- */
/** A pair of gut strings over a small round body: a pick of noise runs round a loop one period long and loses its highs at every turn. */
function lute(rng: Rng, sr: number, m: number): Clip {
  const u = (m - 45) / 40, o = stereo(sr, lerp(2.8, 1.9, u)), n = o.ch[0].length, home = lerp(-0.12, 0.12, u);
  for (let s = 0; s < 2; s++) {
    const f = midi(m) * 2 ** (((s ? 1 : -1) * rng.range(0.9, 2.3)) / 1200), b = lerp(0.42, 0.09, u), P = sr / f, N = Math.floor(P - b - 0.15), fr = P - b - N, c = (1 - fr) / (1 + fr), loss = 10 ** (-3 / (f * lerp(4.4, 2.7, u)));
    const ex = new Float32Array(N), line = new Float32Array(N), pick = Math.max(1, Math.floor(N * rng.range(0.13, 0.19))), at = Math.floor((s ? rng.range(0.003, 0.009) : 0.001) * sr), l = Math.cos((home + (s ? 0.2 : -0.2) + 1) * Math.PI / 4), r = Math.sin((home + (s ? 0.2 : -0.2) + 1) * Math.PI / 4);
    let lp = 0; for (let k = 0; k < 2; k++) for (let i = 0; i < N; i++) { lp += (rng.next() * 2 - 1 - lp) * 0.5; ex[i] = lp; }
    for (let i = 0; i < N; i++) line[i] = ex[i] - 0.9 * ex[(i + pick) % N];
    let i = 0, x1 = 0, ax = 0, ay = 0, dc = 0;
    for (let k = at; k < n; k++) {
      const x = line[i], y = loss * ((1 - b) * x + b * x1), z = c * y + ax - c * ay; x1 = x; ax = y; ay = z; line[i] = z; if (++i === N) i = 0;
      dc += (x - dc) * 0.004; const v = (x - dc) * Math.min(1, (k - at) / 20); o.ch[0][k] += v * l; o.ch[1][k] += v * r;
    }
  }
  for (const [f, q, g] of [[128, 1.6, 4], [236, 2.4, 5], [470, 2, 3], [930, 1.6, 2.5], [2300, 1, -2]]) eqAll(o, 'peak', f, q, g);
  eqAll(o, 'hp', 78, 0.7); eqAll(o, 'high', 5200, 0.6, -5); rms(o, 0.1);
  let e = 0; for (const a of o.ch) for (let i = 0; i < sr * 0.4; i++) e += a[i] * a[i];
  const g = 0.17 / Math.sqrt(e / (sr * 0.8)); for (const a of o.ch) for (let i = 0; i < n; i++) a[i] *= g;
  puff(o, rng, 0, 0.012, 2300, 0.7, 0.18, home, { attack: 0.001 }); for (const a of o.ch) { ping(a, sr, 0.001, 121, 0.05, 0.07, { attack: 0.002 }); ping(a, sr, 0.001, 233, 0.03, 0.06, { attack: 0.002 }); } // nail and belly
  return edges(o, 0.0004, 0.5);
}
/** A wide frame drum, played with the flat hand in the middle (0) and with the fingers at the rim (1, 2). */
function drum(rng: Rng, sr: number, kind: number): Clip {
  const o = stereo(sr, kind ? 0.5 : 1.1), pan = kind ? 0.18 : 0;
  if (!kind) {
    for (const [r, tau, g] of [[1, 0.24, 1], [1.59, 0.13, 0.5], [2.14, 0.08, 0.34], [2.65, 0.06, 0.2], [3.16, 0.045, 0.14]]) for (let c = 0; c < 2; c++) ping(o.ch[c], sr, 0.001, 79 * r * (1 + c * 0.004), tau, g * 0.8, { attack: 0.003, glide: -0.35, phase: rng.next() });
    puff(o, rng, 0, 0.16, 170, 1.2, 1.5, pan, { attack: 0.002 }); puff(o, rng, 0, 0.03, 900, 0.6, 0.7, pan, { attack: 0.001 });
  } else {
    for (const r of [1, 1.31, 1.72, 2.2, 2.9, 3.7]) puff(o, rng, 0, 0.05 / r + 0.02, 395 * r * rng.range(0.96, 1.05), 9, 1.5 / r, pan, { attack: 0.0006 });
    puff(o, rng, 0, 0.018, 3100, 0.6, 1.1, pan, { attack: 0.0005 }); clack(o, rng, 0, 420, 3600, 0.35, 0.7, pan);
  }
  return peak(edges(drive(o, 1.1), 0.0006, 0.1), 0.8);
}
/** Small brass discs that never land together. */
function jingle(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 0.6);
  for (let k = 0; k < 7; k++) { const t = 0.002 + rng.next() ** 1.4 * 0.055, g = rng.range(0.4, 1), pan = rng.range(-0.4, 0.4); for (let i = 0; i < 7; i++) puff(o, rng, t, rng.range(0.05, 0.2), rng.log(4300, 11800), 40, 1.6 * g * rng.next(), pan, { attack: 0.0004 }); puff(o, rng, t, 0.008, 7200, 0.7, 0.4 * g, pan, { attack: 0.0003 }); }
  return peak(edges(eqAll(o, 'hp', 3000, 0.7), 0.0004, 0.2), 0.6);
}
/** The bell of the village: cast with a bright third, slightly out of round, so each of its voices beats. */
function chime(rng: Rng, sr: number): Clip {
  const f = midi(62), o = stereo(sr, 6.5);
  for (const [r, g, tau] of [[0.5, 0.5, 2.6], [1, 0.8, 1.7], [1.257, 0.55, 1.25], [1.503, 0.26, 0.85], [2, 1, 1.15], [2.52, 0.34, 0.5], [3.01, 0.42, 0.55], [4.03, 0.3, 0.36], [5.2, 0.2, 0.22], [6.5, 0.12, 0.14], [8.1, 0.08, 0.09]]) {
    const split = rng.range(0.25, 0.9) * r ** 0.5;
    for (let c = 0; c < 2; c++) { const p = rng.next() * TAU; ping(o.ch[c], sr, 0.001, f * r - split / 2, tau, g * (c ? 0.6 : 1) * 0.5, { attack: 0.002, phase: p }); ping(o.ch[c], sr, 0.001, f * r + split / 2, tau, g * (c ? 1 : 0.6) * 0.5, { attack: 0.002, phase: p + rng.range(-0.8, 0.8) }); }
  }
  clack(o, rng, 0.001, 900, 6400, 0.8, 0.8); puff(o, rng, 0.001, 0.02, 2700, 0.7, 0.5, 0, { attack: 0.0006 });
  return peak(edges(o, 0.0005, 1.6), 0.7);
}

/* ---------- feast: the sky ---------- */
/** A rocket: the cough of its tube, a tearing hiss that climbs away, and in it a whistle that never holds its pitch. */
function rocket(rng: Rng, sr: number): Clip {
  const D = 1.5, o = stereo(sr, D), pan = rng.range(-0.2, 0.2), top = rng.range(2300, 2900), wob = new Drift(Math.ceil(D * sr), sr, 3, 26, rng), n = o.ch[0].length;
  puff(o, rng, 0.003, 0.15, 118, 1.1, 2.6, pan, { attack: 0.002 }); puff(o, rng, 0.003, 0.05, 620, 0.7, 1.4, pan, { attack: 0.001 });
  const hiss = stereo(sr, D), gone = (t: number): number => Math.exp(-t / 0.75) * (1 - smooth(1.1, 1.46, t));
  sweep(hiss, rng, { dur: D, env: (t) => smooth(0, 0.05, t) * gone(t), f: (t) => 2500 + 900 * t, q: 0.5, width: 0.5, gain: 1.1 });
  for (let c = 0; c < 2; c++) mix(o.ch[c], steepen(hiss.ch[c], 7, false));
  crunch(o, rng, { at: 0.02, dur: 1.4, env: gone, density: 420, decay: 0.0016, heavy: 2, f: () => 3300, q: 0.45, gain: 1.3, hp: 900, pan, wide: 0.4 });
  let p = 0; const air = [0, 1].map(() => new Svf()); // the pipe
  for (let i = 0; i < n; i++) {
    const t = i / sr, f = lerp(1150, top, smooth(0.02, 0.8, t)) * (1 - 0.2 * smooth(0.85, 1.5, t)) * (1 + 0.013 * clamp(wob.at(i), -2.5, 2.5)); p += (TAU * f) / sr;
    if ((i & 31) === 0) for (const a of air) a.set(f, 9, sr);
    const e = 0.42 * smooth(0.04, 0.22, t) * gone(t) * (0.72 + 0.28 * Math.sin(TAU * 27 * t + 2 * Math.sin(t * 7))), v = 0.6 * Math.sin(p) + 0.2 * Math.sin(2 * p + 0.6) + 0.07 * Math.sin(3 * p);
    for (let c = 0; c < 2; c++) o.ch[c][i] += e * (v + 1.5 * air[c].run(rng.next() * 2 - 1).bp);
  }
  return peak(edges(eqAll(o, 'high', 5600, 0.6, -6), 0.001, 0.1), 0.85);
}
/** The shell opens: a dry crack, a bark, and a round boom that rolls once. Brighter or heavier from take to take. */
function salute(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 2.4), t0 = 0.004, base = rng.range(52, 70), hard = rng.range(0.6, 1);
  for (let c = 0; c < 2; c++) for (let i = 0; i < sr * 0.02; i++) { const t = i / sr, j = Math.floor((t0 + c * 0.00025) * sr) + i; o.ch[c][j] += 2 * hard * (1 - t / 0.0013) * Math.exp(-t / 0.0013); }
  sweep(o, rng, { at: t0, dur: 0.3, env: (t) => (t < 0.0004 ? t / 0.0004 : Math.exp(-t / 0.01) + 0.2 * Math.exp(-t / 0.05)), f: () => 2100, q: 0.55, type: 'hp', width: 0.5, gain: 2 * hard });
  puff(o, rng, t0, 0.09, rng.range(270, 340), 1, 3, 0, { attack: 0.001 }); puff(o, rng, t0, 0.05, rng.range(620, 820), 0.8, 1.9, 0, { attack: 0.0008 });
  thump(o, t0, 1.1, base, 105, 0.12);
  sweep(o, rng, { at: t0, dur: 2.2, env: ahr(0.006, 0.05, 1), f: (t) => 210 + 900 * Math.exp(-t / 0.1), q: 0.6, type: 'lp', tilt: 0.45, gain: 1.25, width: 0.7 });
  for (let i = 0; i < 3; i++) puff(o, rng, rng.range(0.16, 0.7), rng.range(0.1, 0.2), rng.range(95, 190), 1.1, rng.range(0.4, 1), rng.range(-0.7, 0.7), { attack: 0.012 }); // the slopes answer
  return peak(edges(drive(peak(o, 1.35), 1), 0.0005, 0.7), 0.95);
}
/** What hangs in the sky afterwards. 0: a willow, embers hissing as they sink. 1: hundreds of dry little snaps. 2: fewer and fatter ones. */
function sizzle(rng: Rng, sr: number, kind: number): Clip {
  const o = stereo(sr, 3), [t1, len] = [[0.12, 1.15], [0.3, 0.62], [0.42, 0.5]][kind], env = (t: number): number => smooth(0, t1, t) ** 2 * (t < t1 + 0.35 ? 1 : Math.exp(-(t - t1 - 0.35) / len));
  if (kind === 0) sweep(o, rng, { dur: 3, env: (t) => 0.5 * env(t) * (0.75 + 0.25 * Math.sin(31 * t + 3 * Math.sin(9 * t))), f: (t) => 6200 - 1100 * t, q: 0.5, lag: 0.012, gain: 0.7 });
  crunch(o, rng, { dur: 3, env, density: [260, 330, 75][kind], decay: [0.0007, 0.0009, 0.0021][kind], heavy: [2.6, 1.7, 1.4][kind], f: () => [6400, 4700, 2300][kind], q: 0.45, gain: 3, hp: [2200, 1300, 500][kind], wide: 0.95 });
  if (kind) for (let i = 0, N = kind === 1 ? 170 : 70; i < N; i++) { const t = t1 * 0.8 + rng.next() ** 1.5 * 1.9, g = env(t) * rng.next() ** 1.2, pan = rng.range(-0.95, 0.95); puff(o, rng, t, rng.range(0.002, 0.006) * kind, rng.log(1800, 6800) / kind, 0.7, 2.6 * g, pan, { attack: 0.0002 }); if (kind === 2) puff(o, rng, t, 0.03, rng.range(260, 480), 1.2, 1.4 * g, pan, { attack: 0.0006 }); }
  return peak(drive(peak(edges(o, 0.004, 0.6), 1.2), 1), 0.85);
}
/** Hundreds of paper lanterns: thin skins that flap a little in the night air, a small flame in each, now and then a crease that snaps. */
function paper(rng: Rng, sr: number): Clip {
  const T = LOOP / sr, o = stereo(sr, T), skin = spectral(LOOP, sr, rng, (f) => bell(f, 1500, 0.8) + 0.45 * bell(f, 3900, 0.6), () => 0.1), fire = spectral(LOOP, sr, rng, (f) => bell(f, 120, 0.5) + 0.3 * bell(f, 330, 0.5), () => 0.2);
  for (let c = 0; c < 2; c++) { const flap = [new Drift(LOOP, sr, 5, 17, rng), new Drift(LOOP, sr, 0.3, 1.8, rng), new Drift(LOOP, sr, 7, 13, rng)]; for (let i = 0; i < LOOP; i++) o.ch[c][i] = skin.ch[c][i] * 0.6 * Math.max(0, 0.32 + 0.4 * flap[0].at(i)) ** 1.7 * db(4.5 * clamp(flap[1].at(i), -2, 2)) + fire.ch[c][i] * 0.55 * Math.max(0, 0.5 + 0.35 * flap[2].at(i)); }
  crunch(o, rng, { dur: T, env: () => 1, density: 22, decay: 0.0035, heavy: 2.4, f: () => 2700, q: 0.5, gain: 5, hp: 700, wide: 0.95, wrap: true });
  return rms(o);
}

export const GIFT: Recipes = {
  rewind: [48000, rewind], mend: [48000, mend], 'chime.62': [32000, chime], 'jingle.0': [48000, jingle], paper: [32000, paper],
  'drum.0': [32000, (r, sr) => drum(r, sr, 0)], 'drum.1': [48000, (r, sr) => drum(r, sr, 1)], 'drum.2': [48000, (r, sr) => drum(r, sr, 2)],
  'rocket.0': [48000, rocket], 'rocket.1': [48000, rocket],
  'salute.0': [48000, salute], 'salute.1': [48000, salute], 'salute.2': [48000, salute],
  'sizzle.0': [48000, (r, sr) => sizzle(r, sr, 0)], 'sizzle.1': [48000, (r, sr) => sizzle(r, sr, 1)], 'sizzle.2': [48000, (r, sr) => sizzle(r, sr, 2)],
};
for (const m of LUTE) GIFT[`lute.${m}`] = [32000, (r, sr) => lute(r, sr, m)];
void eq;
