/** What the visitor's powers set loose: fire, wind, sea, the hole in the sky, and a tree. Same rules as in force.ts: shocks, breakages, crowds of small events; no naked tones. */
import { type Clip, Drift, Rng, Svf, TAU, ahr, bell, breathing, clack, clamp, crunch, db, drive, edges, eq, eqAll, lerp, mix, peak, ping, puff, rms, smooth, spectral, steepen, stereo, sweep } from '../dsp';
import { LOOP, type Recipes, band, howl } from './nature';

/** A blow: a low tone that drops into place within a few hundredths of a second, squeezed so that small speakers show it too. */
export function thump(o: Clip, at: number, g: number, base: number, top: number, tau: number, cut = 0, pan = 0): void {
  const { sr } = o, a = new Float32Array(Math.floor(sr * tau * 7));
  let p = 0;
  for (let i = 0; i < a.length; i++) { const t = i / sr; p += (TAU * (base + top * Math.exp(-t / 0.03) + base * 0.6 * Math.exp(-t / 0.17))) / sr; a[i] = Math.tanh(2.6 * Math.sin(p) * Math.exp(-t / tau) * Math.min(1, t / 0.0016)); }
  if (cut) eq(a, sr, 'lp', cut, 0.6);
  for (let c = 0; c < 2; c++) mix(o.ch[c], a, Math.floor((at + c * 0.0005) * sr), g * (1 + (c ? pan : -pan) * 0.6));
}
/** Slow loudness curve that closes on itself, in dB. */
const swell = (sr: number, rng: Rng, lo: number, hi: number, dB: number): ((t: number) => number) => { const d = new Drift(LOOP, sr, lo, hi, rng); return (t) => db(clamp(d.at(Math.floor(t * sr) % LOOP), -2.2, 2.2) * dB); };

/* ---------- fire ---------- */
/** The mountain clears its throat: magma pushing at rock from below. Nothing regular in it. */
function quake(rng: Rng, sr: number): Clip {
  const T = LOOP / sr, o = rms(breathing(LOOP, sr, rng, [band(29, 0.35, 0, 7, 0.4, 3), band(52, 0.4, 0, 8, 0.4, 4), band(98, 0.4, -4, 8, 0.5, 5), band(210, 0.5, -11, 8, 0.6, 6), band(460, 0.5, -18, 7, 0.8, 7)], (f) => Math.exp(-f / 110)), 0.3);
  for (const [every, g, pan] of [[0.13, 1, -0.4], [0.21, 1.3, 0.35]]) for (let t = 0; t < T; t += every * rng.range(0.3, 1.9)) { const a = g * rng.next() ** 2; puff(o, rng, t, rng.range(0.03, 0.09), rng.log(70, 420), 1.1, a, pan + rng.range(-0.3, 0.3), { attack: 0.003, wrap: true }); }
  for (let i = 0; i < T * 2; i++) clack(o, rng, rng.next() * T, 110, 1100, 0.25, 0.5 * rng.next() ** 2, rng.range(-0.8, 0.8), true);
  crunch(o, rng, { dur: T, env: swell(sr, rng, 0.3, 2.5, 6), density: 90, decay: 0.012, heavy: 2.6, f: () => 520, q: 0.4, gain: 0.9, hp: 130, lp: 2400, wide: 0.8, wrap: true });
  return rms(drive(rms(o, 0.32), 1.3));
}
/** The fountain: gas tears through a throat of rock faster than sound, in gusts, and clots of melt rain back. */
function fountain(rng: Rng, sr: number): Clip {
  const T = LOOP / sr, o = rms(breathing(LOOP, sr, rng, [band(44, 0.4, -1, 5, 0.8, 6), band(86, 0.4, 0, 5, 1, 8), band(175, 0.45, 0, 5, 1.2, 10), band(380, 0.5, -3, 5, 1.5, 12), band(880, 0.6, -8, 4, 2, 14), band(2200, 0.7, -15, 4, 2, 16)], (f) => Math.exp(-f / 260)), 1);
  const gusts = swell(sr, rng, 0.7, 4, 3.4);
  for (let c = 0; c < 2; c++) { o.ch[c] = steepen(o.ch[c], 9); for (let i = 0; i < LOOP; i++) o.ch[c][i] *= gusts(i / sr); }
  crunch(o, rng, { dur: T, env: swell(sr, rng, 0.5, 4, 5), density: 26, decay: 0.03, heavy: 1.6, f: () => 560, q: 0.6, gain: 11, hp: 150, lp: 2600, wide: 0.9, wrap: true });
  crunch(o, rng, { dur: T, env: swell(sr, rng, 0.5, 4, 4), density: 150, decay: 0.0045, heavy: 3, f: () => 2300, q: 0.4, gain: 5.5, hp: 600, lp: 8000, wide: 0.95, wrap: true });
  eqAll(o, 'lp', 7000, 0.5, 0, true); eqAll(o, 'peak', 300, 0.7, -4, true);
  return rms(drive(rms(o, 0.22), 1.4));
}
/** The mountain opens. Less crack than a meteor, more chest: a cork, then the breath behind it that does not end. */
function burst(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 12), t0 = 0.16;
  sweep(o, rng, { dur: t0, env: (t) => 0.3 * (t / t0) ** 3, f: (t) => 260 + 1400 * (t / t0), q: 0.6 });
  // rock breaks first: a hard edge, then splinters of it
  for (let c = 0; c < 2; c++) for (let i = 0; i < sr * 0.05; i++) { const t = i / sr, j = Math.floor((t0 + c * 0.0003) * sr) + i; o.ch[c][j] += 2.6 * (1 - t / 0.004) * Math.exp(-t / 0.004) * Math.min(1, i / 3); }
  sweep(o, rng, { at: t0, dur: 0.4, env: (t) => (t < 0.0006 ? t / 0.0006 : Math.exp(-t / 0.014) + 0.3 * Math.exp(-t / 0.07)), f: () => 2600, q: 0.6, type: 'hp', width: 0.6, gain: 3.6 });
  for (let i = 0; i < 40; i++) clack(o, rng, t0 + 0.004 + rng.next() ** 1.8 * 0.5, 420, 7000, 0.5, 1.7 * rng.next() ** 1.5, rng.range(-0.85, 0.85));
  thump(o, t0, 1.1, 52, 190, 0.16); thump(o, t0 + 0.23, 0.6, 44, 90, 0.2, 500, -0.4); thump(o, t0 + 0.55, 0.45, 40, 70, 0.22, 400, 0.45);
  sweep(o, rng, { at: t0, dur: 2, env: ahr(0.004, 0.1, 0.9), f: (t) => 420 + 1500 * Math.exp(-t / 0.12), q: 0.7, gain: 1.3, width: 0.6 });
  // the breath: steepened, because it is louder than air can carry
  const n = o.ch[0].length, jet = rms(breathing(2 ** Math.ceil(Math.log2(n)), sr, rng, [band(40, 0.4, 1, 4, 0.5, 4), band(80, 0.4, 0, 5, 0.6, 6), band(170, 0.5, 0, 5, 1, 9), band(400, 0.6, -4, 5, 1.2, 12), band(1100, 0.7, -10, 4, 2, 14)], (f) => Math.exp(-f / 220)), 1);
  for (let c = 0; c < 2; c++) {
    const a = steepen(jet.ch[c], 12); let lp = 0, lq = 0;
    for (let i = 0; i < n; i++) { const t = i / sr - t0, k = 1 - Math.exp((-TAU * (320 + 5200 * Math.exp(-Math.max(0, t) / 1.1))) / sr); lp += (a[i] - lp) * k; lq += (lp - lq) * k; o.ch[c][i] += lq * 0.36 * smooth(0, 0.22, t) * (Math.exp(-Math.max(0, t) / 1.15) + 0.17 * Math.exp(-Math.max(0, t) / 3.4)) * (1 - smooth(7, 11.6, t)); }
  }
  for (let i = 0; i < 60; i++) { const t = rng.next() ** 1.6 * 4; clack(o, rng, t0 + t, 170, 2400, 0.35, 1.1 * rng.next() ** 1.8 * Math.exp(-t / 2.4), rng.range(-0.9, 0.9)); }
  crunch(o, rng, { at: t0, dur: 10, env: (t) => Math.exp(-t / 0.9) + 0.12 * Math.exp(-t / 4), density: 90, decay: 0.014, heavy: 2.9, f: (t) => 1300 * Math.exp(-t / 3) + 380, q: 0.4, gain: 2.6, hp: 110, wide: 0.85 });
  eqAll(o, 'peak', 340, 0.75, -8);
  return peak(edges(drive(peak(o, 1.25), 1), 0.004, 3), 0.95);
}
/** One gulp of the fountain: a whoomp, and later the clots slap down. */
function chuff(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 3), pan = rng.range(-0.3, 0.3);
  thump(o, 0.02, 0.4, rng.range(40, 58), 30, 0.2, 300, pan);
  for (let i = 0; i < 22; i++) clack(o, rng, 0.005 + rng.next() ** 1.7 * 0.3, 260, 3800, 0.4, 0.8 * rng.next() ** 1.6, clamp(pan + rng.range(-0.5, 0.5), -1, 1));
  puff(o, rng, 0, 0.02, 2600, 0.6, 1.1, pan, { attack: 0.0006 });
  sweep(o, rng, { dur: 1.8, env: ahr(0.02, 0.07, 1.2), f: (t) => 230 + 1500 * Math.exp(-t / 0.13), q: 0.6, type: 'lp', tilt: 0.5, gain: 1.5, width: 0.7 });
  crunch(o, rng, { dur: 1.2, env: (t) => Math.exp(-t / 0.38), density: 150, decay: 0.012, heavy: 1.8, f: (t) => 1500 * Math.exp(-t / 0.5) + 350, q: 0.4, gain: 3.6, hp: 180, lp: 6000, wide: 0.9 });
  for (let i = 0; i < 13; i++) { const t = rng.range(0.8, 2.6), g = rng.next() ** 1.6, p = rng.range(-0.9, 0.9); puff(o, rng, t, 0.07, lerp(520, 190, g), 0.8, 0.8 * g, p, { attack: 0.002 }); crunch(o, rng, { at: t, dur: 0.12, env: (u) => Math.exp(-u / 0.04), density: 900, decay: 0.004, f: () => 1500, gain: 0.7 * g, pan: p, lp: 3200 }); }
  return peak(edges(drive(o, 1.1), 0.002, 0.6), 0.92);
}
/** Lava close by: a glass skin that cracks all the time, gas sighing under it. */
function lava(rng: Rng, sr: number): Clip {
  const T = LOOP / sr, o = rms(breathing(LOOP, sr, rng, [band(120, 0.5, 0, 5, 0.4, 3), band(320, 0.5, -4, 6, 0.4, 4), band(900, 0.6, -13, 6, 0.6, 5)], (f) => Math.exp(-f / 200)), 0.1);
  crunch(o, rng, { dur: T, env: swell(sr, rng, 0.3, 3, 6), density: 75, decay: 0.0018, heavy: 3, f: () => 4200, q: 0.5, gain: 2.6, hp: 1500, wide: 0.95, wrap: true });
  crunch(o, rng, { dur: T, env: swell(sr, rng, 0.3, 3, 6), density: 26, decay: 0.006, heavy: 2.4, f: () => 1300, q: 0.5, gain: 2.6, hp: 300, lp: 5000, wide: 0.95, wrap: true });
  for (let i = 0; i < T * 5; i++) clack(o, rng, rng.next() * T, 1900, 7800, 1, 0.5 * rng.next() ** 2.5, rng.range(-0.9, 0.9), true);
  for (let i = 0; i < T * 1.1; i++) { const t = rng.next() * T, p = rng.range(-0.7, 0.7); puff(o, rng, t, 0.2, 130, 1.4, 0.8 * rng.range(0.4, 1), p, { f1: 260, attack: 0.05, wrap: true }); crunch(o, rng, { at: (t + 0.15) % T, dur: 0.16, env: (u) => Math.exp(-u / 0.05), density: 700, decay: 0.005, f: () => 800, gain: 0.7, pan: p, lp: 2400, wrap: true }); }
  return rms(drive(rms(o, 0.2), 1.6));
}

/* ---------- wind ---------- */
const TURNS = 10; // of the funnel in one loop
/** People who lived through one all say it: a freight train that does not pass. */
function twister(rng: Rng, sr: number): Clip {
  const o = rms(breathing(LOOP, sr, rng, [band(41, 0.32, 7, 7, 0.4, 2.2), band(66, 0.32, 7, 7, 0.5, 2.6), band(118, 0.4, 2, 6, 0.6, 4), band(250, 0.5, -4, 5, 1, 8), band(600, 0.6, -10, 5, 1.4, 11), band(1500, 0.7, -19, 4, 2, 13)], (f) => Math.exp(-f / 180)), 1), heave = [0, 1].map(() => new Drift(LOOP, sr, 0.4, 2.4, rng));
  for (let c = 0; c < 2; c++) {
    o.ch[c] = steepen(o.ch[c], 6);
    for (let i = 0; i < LOOP; i++) { const p = (TAU * TURNS * i) / LOOP + (c ? 2.2 : 0); o.ch[c][i] *= db(clamp(heave[c].at(i) * 0.7 + heave[0].at(i) * 0.5, -2, 2) * 3.4) * (1 + 0.24 * Math.sin(p) + 0.12 * Math.sin(3 * p + 1)); }
  }
  // loose sheets and beams knocking around inside
  const T = LOOP / sr;
  for (let i = 0; i < T * 2.4; i++) clack(o, rng, rng.next() * T, 130, 1700, 0.45, 1.5 * rng.next() ** 2, rng.range(-0.9, 0.9), true);
  eqAll(o, 'peak', 240, 0.7, 4, true); eqAll(o, 'high', 3200, 0.6, -5, true);
  return rms(o);
}
function grit(rng: Rng, sr: number): Clip {
  const T = LOOP / sr, o = stereo(sr, T), a = spectral(LOOP, sr, rng, (f) => bell(f, 2700, 0.75) + 0.3 * bell(f, 6500, 0.5), () => 0.1);
  for (let c = 0; c < 2; c++) for (let i = 0; i < LOOP; i++) { const p = (TAU * TURNS * i) / LOOP + (c ? 2.4 : 0); o.ch[c][i] = a.ch[c][i] * 0.5 * (0.55 + 0.45 * Math.sin(p)) ** 1.5; }
  crunch(o, rng, { dur: T, env: (t) => 0.5 + 0.5 * Math.sin((TAU * TURNS * t) / T), density: 1500, decay: 0.002, heavy: 2.4, f: () => 3600, q: 0.45, gain: 2.4, hp: 900, wide: 0.9, wrap: true });
  return rms(o);
}
/** Air tearing at edges: wide moaning bands that wander and swell each at its own pace. */
function whistle(rng: Rng, sr: number): Clip {
  const o = stereo(sr, LOOP / sr);
  for (const [f, oct, bw, g, pan] of [[165, 0.3, 48, 1, -0.5], [290, 0.35, 80, 0.9, 0.55], [470, 0.4, 130, 0.7, -0.2], [760, 0.4, 210, 0.5, 0.35], [1240, 0.35, 320, 0.3, -0.6]]) howl(o, rng, f, oct, bw, g, pan);
  return rms(o);
}
/** Wood under load: its fibres stick and slip, r0 to r1 times a second, inside a body that rings at f and a few uneven multiples. */
function creak(o: Clip, rng: Rng, at: number, dur: number, r0: number, r1: number, f: number, g: number, pan: number): void {
  const { sr } = o, res = [f, f * 2.3, f * 4.1, f * 6.6].map((x, k) => new Svf().set(Math.min(x, sr * 0.4), [9, 11, 9, 7][k], sr)), n = Math.floor(dur * sr), i0 = Math.floor(at * sr), L = Math.cos((pan + 1) * Math.PI / 4), R = Math.sin((pan + 1) * Math.PI / 4), fall = Math.exp(-1 / (0.0016 * sr));
  let ph = 1, jit = 1, kick = 0;
  for (let i = 0; i < n && i0 + i < o.ch[0].length; i++) {
    const u = i / n; ph += (lerp(r0, r1, u) * jit) / sr;
    if (ph >= 1) { ph -= 1; jit = rng.range(0.55, 1.7); kick = rng.range(0.4, 1); }
    const x = kick * (rng.next() * 2 - 1); kick = kick > 1e-7 ? kick * fall : 0;
    let y = 0; for (let k = 0; k < 4; k++) y += res[k].run(x + 1e-12).bp * [1, 0.8, 0.5, 0.3][k];
    y *= g * 3.4 * Math.sin(Math.PI * u) ** 0.8; o.ch[0][i0 + i] += y * L; o.ch[1][i0 + i] += y * R;
  }
}
/** Beams, trunks, roofs: it bends, groans, a long fibre goes first, the rest follows all at once, and the pieces have weight. */
function splinter(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 2.4), pan = rng.range(-0.2, 0.2), f = rng.log(170, 300), t0 = rng.range(0.24, 0.42);
  creak(o, rng, 0, t0 + 0.03, 28, 95, f * 1.15, 1.5, pan);
  clack(o, rng, t0, f, f * 9, 0.8, 1.7, pan); puff(o, rng, t0, 0.14, f * 0.8, 1.6, 2.4, pan, { attack: 0.0012 }); puff(o, rng, t0, 0.09, f * 2.1, 1.8, 1.7, pan, { attack: 0.001 });
  for (let i = 0; i < 20; i++) { const u = rng.next() ** 1.9 * 0.55, g = 1.1 * rng.next() ** 1.6 * Math.exp(-u / 0.35), p = clamp(pan + rng.range(-0.5, 0.5), -1, 1), q = rng.log(230, 900); clack(o, rng, t0 + 0.012 + u, q, q * 6, 0.75, g, p); puff(o, rng, t0 + 0.012 + u, rng.range(0.03, 0.08), q, 2, g * 1.1, p, { attack: 0.001 }); }
  crunch(o, rng, { at: t0, dur: 1, env: (t) => Math.exp(-t / 0.16), density: 260, decay: 0.006, heavy: 2, f: (t) => 1500 - 700 * t, q: 0.45, gain: 1.4, hp: 220, lp: 5000, pan, wide: 0.7 });
  for (let i = 0; i < 4; i++) { const t = rng.range(0.9, 1.9), g = rng.range(0.3, 0.8); clack(o, rng, t, 150, 1500, 0.4, g, rng.range(-0.6, 0.6)); puff(o, rng, t, 0.09, 120, 0.9, g, pan, { attack: 0.003 }); }
  return peak(drive(peak(edges(o, 0.001, 0.3), 3.2), 1), 0.92);
}

/* ---------- lightning, right here ---------- */
/** The tearing "chack" that is over before you flinch. The roll that follows is thunder's business. */
function bolt(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 1.5);
  let t = 0.004;
  for (let i = 0; i < 70; i++) { const u = rng.next(); puff(o, rng, u * 0.05, rng.range(0.0006, 0.0022), rng.log(2400, 11000), 0.7, 0.6 * u * rng.next(), rng.range(-0.7, 0.7), { attack: 0.0001 }); }
  // cloth being ripped: hundreds of tiny shocks, closer and closer, each from another bend of the channel
  for (let u = 0, s = 1; u < 0.13; u += rng.range(0.0003, 0.0021) * (1.4 - u * 6)) { s = rng.next() < 0.5 ? -s : s; const a = 0.95 * (0.12 + (u / 0.13) ** 2.2) * rng.range(0.3, 1), w = rng.range(0.00012, 0.0004), p = rng.range(-0.6, 0.6); for (let c = 0; c < 2; c++) for (let i = 0; i < sr * w * 6; i++) { const q = i / sr; o.ch[c][Math.floor((u + c * 0.0001) * sr) + i] += s * a * (c ? 1 + p : 1 - p) * (1 - q / w) * Math.exp(-q / w); } }
  t = 0.135;
  for (let k = 0, g = 1; k < 4; k++) {
    for (let c = 0; c < 2; c++) for (let i = 0; i < sr * 0.03; i++) { const s = i / sr, j = Math.floor((t + c * 0.0002) * sr) + i; o.ch[c][j] += g * 2.2 * (1 - s / 0.0011) * Math.exp(-s / 0.0011); }
    sweep(o, rng, { at: t, dur: 0.22, env: (s) => (s < 0.0003 ? s / 0.0003 : Math.exp(-s / 0.009) + 0.2 * Math.exp(-s / 0.045)), f: () => 2300, q: 0.55, type: 'hp', width: 0.6, gain: 3 * g });
    sweep(o, rng, { at: t, dur: 0.12, env: (s) => Math.min(1, s / 0.0008) * Math.exp(-s / 0.02), f: (s) => 5200 * Math.exp(-s / 0.03) + 1500, q: 1.1, width: 0.4, gain: 3.4 * g });
    for (let i = 0; i < 16; i++) clack(o, rng, t + rng.next() ** 1.5 * 0.05, 500, 7000, 0.6, g * rng.next(), rng.range(-0.8, 0.8));
    thump(o, t, 0.75 * g, 74, 130, 0.07, 1200);
    t += rng.range(0.035, 0.085); g *= rng.range(0.4, 0.75);
  }
  crunch(o, rng, { at: 0.14, dur: 1.2, env: (s) => Math.exp(-s / 0.2), density: 500, decay: 0.0012, heavy: 2.4, f: () => 4300, q: 0.4, gain: 1.6, hp: 1200, wide: 0.9 });
  return peak(edges(drive(o, 1.4), 0.0005, 0.4), 0.97);
}

/* ---------- sea ---------- */
/** The sea draws back: a million pebbles are dragged down the beach, faster and faster, until none is left to roll. */
function shingle(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 4), pull = (t: number): number => smooth(0, 0.5, t) * (1 - smooth(1.9, 2.75, t)) * (0.75 + 0.25 * Math.sin(t * 9 + Math.sin(t * 4))); // it is all over when the wave sets out
  crunch(o, rng, { dur: 4, env: pull, density: 420, decay: 0.0034, heavy: 1.9, f: (t) => 2500 - 330 * t, q: 0.6, gain: 2.4, hp: 420, lp: 7500, wide: 0.95 });
  crunch(o, rng, { dur: 4, env: pull, density: 260, decay: 0.0065, heavy: 2, f: (t) => 1050 - 150 * t, q: 0.6, gain: 1.6, hp: 220, lp: 3800, wide: 0.9 });
  for (let i = 0; i < 620; i++) { const t = rng.next() * 2.8; if (rng.next() < pull(t)) { const s = rng.next() ** 2, pan = rng.range(-0.95, 0.95), g = (0.35 + 1.5 * s) * rng.next() ** 1.3; clack(o, rng, t, lerp(1300, 480, s), lerp(6500, 3000, s), 0.85, g, pan); if (rng.next() < 0.4) clack(o, rng, t + rng.range(0.02, 0.07), lerp(1500, 600, s), 5200, 0.85, g * 0.5, pan); } }
  sweep(o, rng, { dur: 4, env: (t) => 0.22 * pull(t), f: (t) => 3800 * Math.exp(-t / 2.4), q: 0.55, lag: 0.05 });
  return peak(edges(o, 0.1, 0.3), 0.85);
}
/** A wall of water that stays standing while it comes. */
function wall(rng: Rng, sr: number): Clip {
  const T = LOOP / sr, o = rms(breathing(LOOP, sr, rng, [band(33, 0.35, 0, 5, 0.4, 3), band(60, 0.4, 0, 5, 0.5, 4), band(115, 0.45, -1, 5, 0.6, 6), band(240, 0.5, -3, 4, 0.8, 7), band(520, 0.5, -6, 4, 1, 8), band(1150, 0.55, -10, 4, 1, 9), band(2700, 0.6, -15, 4, 1.4, 10)], (f) => Math.exp(-f / 240)), 1);
  for (let c = 0; c < 2; c++) o.ch[c] = steepen(o.ch[c], 4);
  crunch(o, rng, { dur: T, env: swell(sr, rng, 0.4, 3, 4), density: 700, decay: 0.0045, heavy: 2.6, f: () => 2700, q: 0.4, gain: 4, hp: 700, lp: 9000, wide: 0.95, wrap: true });
  crunch(o, rng, { dur: T, env: swell(sr, rng, 0.4, 3, 5), density: 30, decay: 0.05, heavy: 1.6, f: () => 360, q: 0.5, gain: 11, hp: 80, lp: 1800, wide: 0.9, wrap: true });
  eqAll(o, 'peak', 240, 0.7, 4, true); eqAll(o, 'high', 3200, 0.6, -6, true);
  return rms(drive(rms(o, 0.24), 1.4));
}
/** ... and falls. The first slam, a second from the other side, then houses, foam, water looking for its way back. */
function crash(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 11), t0 = 0.3;
  sweep(o, rng, { dur: 1.2, env: (t) => 0.75 * smooth(0, 0.3, t) ** 2 * Math.exp(-Math.max(0, t - 0.3) / 0.4), f: (t) => 500 + 2600 * smooth(0, 0.3, t), q: 0.5, lag: 0.02 });
  for (const [at, g, base, pan] of [[0, 1, 43, -0.1], [0.42, 0.72, 39, 0.5], [0.95, 0.6, 46, -0.55], [1.9, 0.36, 40, 0.2]]) {
    thump(o, t0 + at, 1.9 * g, base, 95, 0.2, 900, pan); puff(o, rng, t0 + at, 0.3, 92, 1.1, 4.2 * g, pan, { attack: 0.004 }); // a slab of water weighs a thousand tons
    puff(o, rng, t0 + at, 0.07, 3100, 0.5, 4 * g, pan, { attack: 0.0012 }); puff(o, rng, t0 + at + 0.012, 0.16, 1900, 0.6, 1.7 * g, pan, { attack: 0.004 }); // the slap of the flat of it
    sweep(o, rng, { at: t0 + at, dur: 3, env: ahr(0.012, 0.1, 1.2), f: (t) => 320 + 5200 * Math.exp(-t / 0.3), q: 0.5, type: 'lp', tilt: 0.45, gain: 1.35 * g, width: 0.8 });
    crunch(o, rng, { at: t0 + at, dur: 3, env: (t) => Math.exp(-t / 0.6), density: 150, decay: 0.028, heavy: 1.6, f: (t) => 1300 * Math.exp(-t) + 380, q: 0.4, gain: 5.5 * g, hp: 100, pan, wide: 0.8 });
  }
  for (let i = 0; i < 44; i++) { const t = 0.25 + rng.next() ** 1.4 * 3.4; clack(o, rng, t0 + t, rng.log(160, 420), rng.log(1400, 3600), 0.55, 0.8 * rng.next() ** 2, rng.range(-0.9, 0.9)); }
  // foam and drops
  crunch(o, rng, { at: t0 + 0.15, dur: 10, env: (t) => smooth(0, 0.8, t) * Math.exp(-t / 2.8), density: 420, decay: 0.0045, heavy: 2.4, f: (t) => 3000 - 160 * t, q: 0.4, gain: 2.2, hp: 700, lp: 6500, wide: 0.95 });
  sweep(o, rng, { at: t0 + 0.5, dur: 9.6, env: (t) => 0.34 * smooth(0, 1.5, t) * Math.exp(-t / 2.4) * (0.8 + 0.2 * Math.sin(t * 2.3 + Math.sin(t))), f: (t) => 1500 * Math.exp(-t / 5) + 260, q: 0.5, lag: 0.11 });
  sweep(o, rng, { at: t0 + 0.6, dur: 8, env: (t) => 0.6 * smooth(0, 1, t) * Math.exp(-t / 1.6), f: () => 100, q: 0.7, type: 'lp', gain: 1.7 });
  for (let c = 0; c < 2; c++) for (let i = Math.floor((t0 + 0.5) * sr); i < o.ch[c].length; i++) { const t = i / sr - t0; o.ch[c][i] *= 1 - 0.5 * smooth(0.5, 1.6, t) * (0.5 + 0.5 * Math.sin(TAU * (0.9 * t + 0.16 * Math.sin(t * 1.7)) + c * 1.3)); o.ch[c][i] *= 1 - 0.32 * smooth(0.7, 1.4, t) * (1 - smooth(4, 6, t)); }
  eqAll(o, 'high', 3400, 0.6, -5);
  return peak(edges(drive(peak(o, 1.3), 1), 0.02, 2.5), 0.95);
}

/* ---------- the hole ---------- */
/**
 * A sound that falls and never arrives: narrow bands of noise an octave apart slide down together, fading in at the top and out at
 * the bottom. Each trembles on its own like a ship's hull giving way. Under it, something breathes in, again and again.
 */
function hole(rng: Rng, sr: number): Clip {
  const o = stereo(sr, LOOP / sr);
  for (const [f0, g] of [[1244.5, 1], [1811, 0.7], [930, 0.6]]) for (let k = 0; k < 7; k++) {
    // the noise that shakes a band is the same at its end and at the next band's beginning, so the loop has no seam
    const top = f0 * 2 ** -k, wide = clamp(top * 0.05, 3, 26), I = [0, 1].map(() => new Drift(LOOP, sr, 0.4, wide, rng)), Q = [0, 1].map(() => new Drift(LOOP, sr, 0.4, wide, rng)), swell = new Drift(LOOP, sr, 0.15, 1.4, rng), step = 2 ** (-1 / LOOP);
    let p = rng.next() * TAU, v = (TAU * top) / sr;
    for (let i = 0; i < LOOP; i++) {
      const x = k + i / LOOP, e = g * Math.sin((Math.PI * x) / 7) ** 2 * (0.2 + 0.8 * Math.exp(-0.5 * ((x - 3.6) / 1.2) ** 2)) * db(clamp(swell.at(i), -2, 2) * 5) * Math.min(1, i / 2400, (LOOP - i) / 2400 + 0.0), s = Math.sin(p), c = Math.cos(p);
      o.ch[0][i] += e * (I[0].at(i) * s + Q[0].at(i) * c); o.ch[1][i] += e * ((0.6 * I[0].at(i) + 0.8 * I[1].at(i)) * s + (0.6 * Q[0].at(i) + 0.8 * Q[1].at(i)) * c);
      p += v; v *= step;
    }
  }
  rms(o, 0.5);
  const T = LOOP / sr, breath = spectral(LOOP, sr, rng, (f) => bell(f, 480, 0.8) + 0.5 * bell(f, 1500, 0.6), (f) => Math.exp(-f / 900)), pulls = Math.round(T * 0.75);
  for (let c = 0; c < 2; c++) for (let i = 0; i < LOOP; i++) { const u = ((i / LOOP) * pulls + (c ? 0.03 : 0)) % 1; o.ch[c][i] += breath.ch[c][i] * 0.6 * u ** 3 * (1 - smooth(0.965, 1, u)); }
  const deep = rms(breathing(LOOP, sr, rng, [band(30, 0.3, 0, 5, 0.4, 3), band(52, 0.35, -3, 6, 0.4, 4)], () => 0.9), 0.55);
  for (let c = 0; c < 2; c++) mix(o.ch[c], deep.ch[c]);
  crunch(o, rng, { dur: T, env: swell2(rng, sr), density: 24, decay: 0.02, heavy: 2, f: () => 700, q: 0.5, gain: 5, hp: 150, lp: 3000, wide: 0.9, wrap: true });
  eqAll(o, 'lp', 2600, 0.6, 0, true);
  return rms(o);
}
const swell2 = (rng: Rng, sr: number): ((t: number) => number) => swell(sr, rng, 0.2, 1.5, 6);
/** Everything is pulled in, backwards, and cut off with a pair of scissors. */
function implode(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 0.72), d = 0.7;
  sweep(o, rng, { dur: d, env: (t) => (t / d) ** 3.4, f: (t) => 240 + 6800 * (t / d) ** 2.6, q: 0.6, width: 0.8, gain: 1.5 });
  for (let c = 0; c < 2; c++) { let p = 0; for (let i = 0; i < d * sr; i++) { const u = i / (d * sr); p += (TAU * (190 - 145 * u ** 1.6) * (1 + c * 0.004)) / sr; o.ch[c][i] += 0.75 * Math.tanh(2 * Math.sin(p)) * u ** 2.6; } }
  for (let i = 0; i < 80; i++) { const u = rng.next() ** 0.4; clack(o, rng, u * d * 0.97, 400, 5200, 0.6, 0.5 * u ** 4 * rng.next(), rng.range(-0.9, 0.9)); }
  return peak(edges(drive(peak(o, 1.5), 1), 0.02, 0.004), 0.95);
}

/* ---------- the tree ---------- */
/** Wood that grows a hundred years in five seconds: fibres stick and slip, earth crumbles away, at last the leaves. */
function roots(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 7);
  for (const [at, dur, r0, r1, f, g, pan] of [[0.05, 1.5, 24, 52, 240, 1, -0.3], [0.7, 1.9, 34, 19, 330, 0.8, 0.45], [1.5, 1.7, 17, 60, 190, 1, 0.1], [2.3, 1.6, 48, 26, 420, 0.6, -0.6], [3, 1.6, 22, 70, 280, 0.75, 0.6], [3.9, 1.2, 60, 34, 520, 0.4, -0.2]]) {
    creak(o, rng, at, dur, r0, r1, f, g, pan);
  }
  const T = 7, grow = (t: number): number => smooth(0, 0.4, t) * (1 - smooth(3.6, 5.6, t));
  crunch(o, rng, { dur: T, env: grow, density: 170, decay: 0.009, heavy: 2.4, f: () => 700, q: 0.45, gain: 1.2, hp: 130, lp: 3000, wide: 0.9 });
  crunch(o, rng, { dur: T, env: grow, density: 420, decay: 0.0022, heavy: 2.6, f: () => 2700, q: 0.45, gain: 0.7, hp: 900, lp: 8000, wide: 0.9 });
  crunch(o, rng, { at: 2, dur: 5, env: (t) => smooth(0, 2.3, t) * (1 - smooth(2.8, 4.9, t)) * (0.7 + 0.3 * Math.sin(t * 9)), density: 3800, decay: 0.002, heavy: 1.6, f: () => 5200, q: 0.45, gain: 0.6, hp: 1900, wide: 0.95 });
  sweep(o, rng, { dur: 4.6, env: (t) => 0.55 * grow(t), f: () => 95, q: 0.8, type: 'lp', gain: 1.6 });
  return peak(edges(o, 0.03, 0.8), 0.85);
}

/** What stays in the ear after a blow: not a test tone but a thin, slightly unsteady band, different on each side. */
function ringing(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 7);
  for (let c = 0; c < 2; c++) for (const [f, g] of [[4180, 1], [4207, 0.7], [6090, 0.42], [2790, 0.2]]) { const a = o.ch[c], v = new Drift(2 ** 19, sr, 0.3, 2, rng); let p = rng.next() * 6; for (let i = 0; i < a.length; i++) { const t = i / sr; p += (TAU * (f + c * 11) * (1 + 0.0006 * v.at(i))) / sr; a[i] += g * Math.sin(p) * smooth(0, 0.25, t) * Math.exp(-t / 1.9); } }
  sweep(o, rng, { dur: 7, env: (t) => 0.7 * smooth(0, 0.2, t) * Math.exp(-t / 1.4), f: () => 4300, q: 7 });
  return peak(edges(o, 0.1, 1.5), 0.6);
}

/** One of the big stones comes down: the ground takes it, earth sprays, it rolls over once more. */
function boulder(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 1.9), pan = rng.range(-0.15, 0.15), f = rng.range(58, 84);
  puff(o, rng, 0.004, 0.34, f, 1.5, 3.4, pan, { attack: 0.006 }); puff(o, rng, 0.004, 0.16, f * 2.7, 0.9, 2, pan, { attack: 0.003 }); puff(o, rng, 0.004, 0.5, 42, 1.6, 2.2, pan, { attack: 0.01 });
  clack(o, rng, 0.004, 210, 1900, 0.5, 1.5, pan); clack(o, rng, 0.012, 420, 3600, 0.6, 0.8, pan);
  crunch(o, rng, { at: 0.01, dur: 1.2, env: (t) => smooth(0, 0.05, t) * Math.exp(-t / 0.24), density: 620, decay: 0.005, heavy: 2, f: (t) => 1500 - 700 * t, q: 0.42, gain: 1.7, hp: 220, lp: 5200, pan, wide: 0.8 });
  const t = rng.range(0.42, 0.62); puff(o, rng, t, 0.16, f * 1.3, 1.2, 1.3, pan, { attack: 0.004 }); clack(o, rng, t, 260, 2200, 0.45, 0.6, pan);
  return peak(edges(drive(peak(o, 1.3), 1), 0.0006, 0.3), 0.92);
}
/** The weight under every great blow: one clean falling tone, felt more than heard. Nothing else is allowed down there at that moment. */
function weight(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 6); let p = 0; void rng;
  for (let i = 0; i < o.ch[0].length; i++) { const t = i / sr; p += (TAU * (28 + 38 * Math.exp(-t / 0.4) + 74 * Math.exp(-t / 0.075))) / sr; const v = (Math.sin(p) + 0.16 * Math.sin(2 * p) + 0.05 * Math.sin(3 * p)) * Math.min(1, t / 0.005) * (0.85 * Math.exp(-t / 0.16) + Math.exp(-t / 1.4)); o.ch[0][i] = v; o.ch[1][i] = v; }
  return peak(edges(o, 0.0005, 1), 0.95);
}

/** Glowing stones out of the sky, never evenly: a hard knock each, a body, and where the grass is wet it hisses. */
function embers(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 9);
  for (let t = 0.08; t < 8.3; t += rng.range(0.04, 0.52) * (1 + t * 0.11)) {
    const s = rng.next() ** 1.6, pan = rng.range(-0.95, 0.95), g = (0.32 + s) * (1 - 0.7 * smooth(4, 8.6, t));
    clack(o, rng, t, lerp(900, 360, s), lerp(6800, 4200, s), 0.75, 1.5 * g, pan); puff(o, rng, t, lerp(0.012, 0.03, s), lerp(4600, 2300, s), 0.8, 1.5 * g, pan, { attack: 0.0006 }); puff(o, rng, t + 0.002, lerp(0.06, 0.2, s), lerp(210, 84, s), 1.1, 2.4 * g * (0.3 + s), pan, { attack: 0.003 });
    if (rng.next() < 0.45) puff(o, rng, t + 0.03, rng.range(0.25, 0.8), rng.log(3600, 6500), 0.9, 0.2 * g, pan, { attack: 0.05, f1: 2300 });
    for (let u = t, k = rng.int(3), h = g; k > 0; k--) { u += rng.range(0.08, 0.26); h *= 0.45; clack(o, rng, u, lerp(1000, 420, s), 5200, 0.7, 1.4 * h, clamp(pan + rng.range(-0.2, 0.2), -1, 1)); }
  }
  return peak(drive(peak(edges(o, 0.004, 0.8), 1.15), 1), 0.92);
}
/** Earth coming home: soft and heavy, many at once, then single ones, farther and farther apart. */
function clods(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 10);
  for (let t = 0.05, gap = 0.085; t < 9; t += gap * rng.range(0.35, 1.9), gap *= 1.058) {
    const s = rng.next() ** 1.4, pan = rng.range(-0.95, 0.95), g = (0.3 + s) * Math.exp(-t / 8);
    puff(o, rng, t, lerp(0.1, 0.3, s), lerp(205, 72, s), 1.2, 2.8 * g, pan * 0.7, { attack: 0.005 }); puff(o, rng, t, lerp(0.04, 0.11, s), lerp(430, 200, s), 0.8, 1.7 * g, pan, { attack: 0.003 });
    clack(o, rng, t, 150, 1300, 0.25, 0.9 * g, pan);
    crunch(o, rng, { at: t + 0.005, dur: 0.5, env: (u) => Math.exp(-u / 0.12), density: 500, decay: 0.005, f: () => 900, gain: 0.9 * g, pan, hp: 150, lp: 2600, wide: 0.6 });
  }
  return peak(drive(peak(edges(o, 0.004, 1), 1.25), 1), 0.92);
}
/** Where the hole was the air keeps trembling: dark, between 80 and 250 a second, three seconds long. */
function tremble(rng: Rng, sr: number): Clip {
  const o = rms(breathing(2 ** 17, sr, rng, [band(82, 0.13, 0, 6, 2, 8), band(128, 0.11, -1, 6, 2, 10), band(191, 0.1, -4, 7, 3, 12), band(247, 0.12, -7, 7, 3, 13)], () => 0.35), 0.3);
  for (const a of o.ch) for (let i = 0; i < a.length; i++) { const t = i / sr; a[i] *= smooth(0, 0.09, t) * Math.exp(-t / 1.25); }
  return peak(edges(o, 0.01, 0.8), 0.9);
}

export const POWER: Recipes = {
  'embers': [48000, embers], 'clods': [32000, clods], 'tremble': [24000, tremble],
  'weight': [24000, weight], 'boulder.0': [48000, boulder], 'boulder.1': [48000, boulder], 'boulder.2': [48000, boulder],
  'quake': [32000, quake], 'fountain': [48000, fountain], 'burst': [48000, burst], 'chuff.0': [32000, chuff], 'chuff.1': [32000, chuff], 'chuff.2': [32000, chuff], 'lava': [48000, lava],
  'twister': [32000, twister], 'grit': [48000, grit], 'whistle': [24000, whistle], 'splinter.0': [48000, splinter], 'splinter.1': [48000, splinter], 'splinter.2': [48000, splinter],
  'bolt.0': [48000, bolt], 'bolt.1': [48000, bolt], 'bolt.2': [48000, bolt],
  'shingle': [48000, shingle], 'wall': [48000, wall], 'crash': [48000, crash],
  'hole': [24000, hole], 'implode': [48000, implode], 'roots': [48000, roots], 'ringing': [32000, ringing],
};
void ping;
