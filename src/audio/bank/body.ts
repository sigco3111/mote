/** What the visitor's body does: boots on six kinds of ground, jumping, landing, the jet, water. */
import { type Clip, Drift, Rng, TAU, ahr, breathing, clack, crunch, edges, eqAll, lerp, mono, peak, ping, puff, rms, smooth, steepen, stereo, sweep } from '../dsp';
import { LOOP, type Recipes, band, bubble, howl } from './nature';

/** The brass lantern on its rod and the pack straps answer some of the steps. */
function gear(o: Clip, rng: Rng, at: number, g: number): void {
  const a = o.ch[0], sr = o.sr;
  for (const [f, tau, v] of [[3170, 0.07, 0.03], [5230, 0.05, 0.022], [7840, 0.035, 0.012], [2110, 0.03, 0.012]]) ping(a, sr, at + rng.range(0, 0.012), f * rng.range(0.99, 1.01), tau, v * g * rng.range(0.4, 1), { attack: 0.0008, phase: rng.next() * 6 });
  puff(o, rng, at + 0.02, 0.12, rng.range(700, 1100), 0.8, 0.045 * g, 0, { attack: 0.03 });
}
/** Weight arriving: felt more than heard, and not a drum. */
function weight(o: Clip, rng: Rng, at: number, f: number, g: number): void {
  puff(o, rng, at, 0.1, f, 1.1, 1.5 * g, 0, { attack: 0.006 }); ping(o.ch[0], o.sr, at, f * 0.9, 0.013, 0.45 * g, { attack: 0.004, glide: -1.5 });
  puff(o, rng, at, 0.055, f * 2.7, 0.7, 0.6 * g, 0, { attack: 0.004 });
}
/** Every step is two events: the heel arrives, the weight rolls over, the toes push off. */
function step(rng: Rng, sr: number, kind: string, v: number): Clip {
  const o = mono(sr, 0.66), a = o.ch[0], roll = rng.range(0.1, 0.15), h = rng.range(0.75, 1), t2 = rng.range(0.5, 0.95);
  const humps = (rise: number, fall: number): ((t: number) => number) => (t) => h * smooth(0, rise, t) * Math.exp(-Math.max(0, t - rise) / fall) + t2 * smooth(roll - rise * 0.6, roll + rise * 1.4, t) * Math.exp(-Math.max(0, t - roll - rise * 1.4) / fall);
  if (kind === 'grass') {
    weight(o, rng, 0.004, rng.range(82, 98), 0.95 * h); weight(o, rng, roll, rng.range(110, 135), 0.3 * t2);
    crunch(o, rng, { dur: 0.5, env: humps(0.028, 0.06), density: 1300, decay: 0.006, heavy: 1.8, f: (t) => 2500 - 2200 * t, q: 0.4, gain: 1.2, hp: 380, lp: 6000 });
    crunch(o, rng, { dur: 0.45, env: humps(0.02, 0.05), density: 90, decay: 0.005, heavy: 2.5, f: () => 1500, q: 0.5, gain: 1, lp: 5000 }); // stems
  } else if (kind === 'rock') {
    weight(o, rng, 0.003, rng.range(112, 136), 0.8 * h);
    clack(o, rng, 0.002, 260, 2600, 0.22, 0.95 * h); clack(o, rng, roll * 0.95, 380, 3200, 0.22, 0.42 * t2);
    crunch(o, rng, { at: 0.004, dur: 0.34, env: humps(0.012, 0.05), density: 260, decay: 0.0026, heavy: 2.3, f: () => 2700, q: 0.4, gain: 1.15, hp: 600, lp: 7000 }); // grit under the sole
    crunch(o, rng, { at: 0.03, dur: 0.18, env: (t) => Math.sin(Math.PI * t / 0.18) ** 2, density: 4000, decay: 0.002, heavy: 1, f: (t) => 1300 + 4000 * t, q: 0.6, gain: 0.16, lp: 6000 });
  } else if (kind === 'sand') {
    weight(o, rng, 0.006, rng.range(66, 80), 0.8 * h);
    crunch(o, rng, { dur: 0.5, env: humps(0.04, 0.07), density: 5000, decay: 0.003, heavy: 1.2, f: (t) => 1500 * Math.exp(-t * 2.4) + 500, q: 0.4, gain: 1.15 });
    crunch(o, rng, { dur: 0.45, env: humps(0.035, 0.06), density: 1400, decay: 0.0014, heavy: 1.8, f: () => 3800, q: 0.45, gain: 0.26, hp: 1100, lp: 8000 });
  } else if (kind === 'snow') {
    // packing down: the breakages crowd together, then it holds, all at once
    const w = rng.range(0.24, 0.32), press = (t: number): number => smooth(0, 0.035, t) * (0.45 + 0.55 * (t / w)) * (1 - smooth(w * 0.86, w, t)) * (1 - 0.35 * Math.exp(-(((t - roll) / 0.03) ** 2)));
    weight(o, rng, 0.012, rng.range(84, 100), 0.6 * h);
    crunch(o, rng, { at: 0.008, dur: 0.4, env: press, density: 420, decay: 0.005, heavy: 1.5, f: (t) => 520 + 1300 * t, q: 0.36, gain: 1.9, hp: 170, lp: 3400 });
    crunch(o, rng, { at: 0.012, dur: 0.4, env: press, density: 900, decay: 0.002, heavy: 1.8, f: () => 3000, q: 0.42, gain: 0.62, hp: 1100, lp: 7500 });
  } else if (kind === 'water') {
    weight(o, rng, 0.01, 96, 0.4);
    crunch(o, rng, { dur: 0.62, env: (t) => h * smooth(0, 0.012, t) * Math.exp(-t / 0.09) + 0.55 * smooth(0.06, 0.2, t) * Math.exp(-Math.max(0, t - 0.2) / 0.12), density: 2600, decay: 0.004, heavy: 1.3, f: (t) => 2300 * Math.exp(-t * 5) + 900, q: 0.4, gain: 1.2, hp: 160 });
    crunch(o, rng, { at: 0.05, dur: 0.55, env: (t) => Math.sin(Math.PI * Math.min(1, t / 0.5)) ** 1.3, density: 260, decay: 0.0024, heavy: 2.2, f: () => 3600, q: 0.45, gain: 0.7, hp: 1100, lp: 8000 }); // drops
    for (let i = 0; i < 9; i++) bubble(a, sr, rng, 0.04 + rng.next() ** 1.4 * 0.4, rng.log(2, 8), 0.12 * rng.next(), false, 0.7);
  }
  if (v % 3 === 1) gear(o, rng, 0.03, 0.8);
  return peak(edges(o, 0.0008, 0.09), 0.9);
}

function land(rng: Rng, sr: number): Clip {
  const o = mono(sr, 1), a = o.ch[0];
  ping(a, sr, 0.002, 60, 0.03, 0.9, { attack: 0.004, glide: -1.5 }); puff(o, rng, 0.001, 0.2, 84, 1, 2.2, 0, { attack: 0.005 }); puff(o, rng, 0.001, 0.13, 230, 0.6, 1.3, 0, { attack: 0.003 });
  crunch(o, rng, { dur: 0.8, env: (t) => smooth(0, 0.02, t) * Math.exp(-t / 0.13), density: 900, decay: 0.006, heavy: 1.8, f: (t) => 1900 - 1100 * t, q: 0.38, gain: 1.6, hp: 220, lp: 5000 });
  gear(o, rng, 0.02, 2.6); gear(o, rng, 0.11, 1.2);
  return peak(edges(o, 0.0005, 0.2), 0.95);
}
function jump(rng: Rng, sr: number): Clip {
  const o = mono(sr, 0.5);
  ping(o.ch[0], sr, 0.002, 96, 0.018, 0.4, { attack: 0.003 }); puff(o, rng, 0.002, 0.06, 420, 0.6, 0.5, 0);
  sweep(o, rng, { at: 0.02, dur: 0.42, env: (t) => 0.32 * Math.sin(Math.PI * Math.min(1, t / 0.36)) ** 1.5, f: (t) => 500 + 1500 * t, q: 0.7 });
  for (let i = 0; i < 16; i++) puff(o, rng, rng.next() * 0.09, 0.014, rng.log(1800, 6000), 1.5, 0.2 * rng.next(), 0);
  gear(o, rng, 0.06, 0.9);
  return peak(edges(o, 0.001, 0.1), 0.8);
}

/** The boots' thrusters: a small rocket and the pump that feeds it. Steady pressure, not weather: a roar with a throat and a note. */
function jet(rng: Rng, sr: number): Clip {
  const T = LOOP / sr, o = breathing(LOOP, sr, rng, [band(58, 0.4, -6, 1.2, 6, 24), band(98, 0.4, 0, 1.2, 6, 28), band(180, 0.45, 0, 1.3, 8, 32), band(340, 0.5, -3, 1.4, 8, 36), band(720, 0.6, -6, 1.4, 8, 40), band(1500, 0.7, -10, 1.4, 8, 40), band(3300, 0.7, -14, 1.4, 8, 40)], (f) => Math.exp(-f / 320));
  rms(o, 1);
  for (let c = 0; c < 2; c++) o.ch[c] = steepen(o.ch[c], 9);
  eqAll(o, 'peak', 98, 3, 4, true); eqAll(o, 'peak', 410, 1.6, 3, true); eqAll(o, 'lp', 7000, 0.5, 0, true);
  for (let c = 0; c < 2; c++) for (let i = 0; i < LOOP; i++) o.ch[c][i] = Math.tanh(o.ch[c][i] * 0.75);
  // pump: a few close, slightly unsteady notes, whole turns per loop
  const w = new Drift(LOOP, sr, 0.4, 5, rng);
  for (const [f, g] of [[98, 0.2], [98.7, 0.16], [196, 0.13], [295, 0.07], [392.6, 0.05], [588, 0.022]]) { const k = Math.round(f * T) / T, p = rng.next() * TAU; for (let i = 0; i < LOOP; i++) { const y = g * Math.sin((TAU * k * i) / sr + p + 0.5 * w.at(i) * Math.min(3, f / 98)); o.ch[0][i] += y; o.ch[1][i] += y; } }
  howl(o, rng, 1720, 0.03, 60, 0.035, -0.2); howl(o, rng, 2290, 0.03, 80, 0.022, 0.25);
  return rms(o);
}
function jetOn(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 1.1);
  sweep(o, rng, { dur: 0.05, env: (t) => 0.5 * (t / 0.05) ** 2, f: () => 2600, q: 0.8 });
  for (const a of o.ch) { ping(a, sr, 0.045, 150, 0.09, 1, { attack: 0.004, glide: -4.5 }); ping(a, sr, 0.045, 64, 0.13, 0.9, { attack: 0.01 }); }
  sweep(o, rng, { at: 0.045, dur: 0.9, env: ahr(0.012, 0.05, 0.65), f: (t) => 260 + 3600 * Math.exp(-t / 0.07), q: 0.7, type: 'lp', gain: 0.9 });
  return peak(edges(o, 0.002, 0.2), 0.9);
}
function jetOff(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 1.6);
  sweep(o, rng, { dur: 0.8, env: (t) => Math.exp(-t * 7), f: (t) => 300 + 2400 * Math.exp(-t * 9), q: 0.7, type: 'lp', gain: 0.6 });
  sweep(o, rng, { at: 0.03, dur: 1, env: (t) => 0.16 * Math.exp(-t * 4), f: (t) => 5200 - 2600 * t, q: 1 });
  for (let i = 0, t = 0.28; i < 6; i++) { ping(o.ch[i % 2], sr, t, rng.range(2300, 4100), 0.016, 0.1 / (1 + i * 0.3)); t += rng.range(0.08, 0.26); } // metal cooling
  return peak(edges(o, 0.002, 0.3), 0.7);
}

function splash(rng: Rng, sr: number, size: number): Clip {
  const o = stereo(sr, 1.5 + size * 0.9), both = (at: number, f: number, tau: number, amp: number, glide: number): void => { for (const a of o.ch) ping(a, sr, at, f, tau, amp, { attack: 0.004, glide }); };
  sweep(o, rng, { dur: 0.9 + size * 0.5, env: ahr(0.004, 0.02 + size * 0.03, 0.3 + size * 0.35), f: (t) => 480 + 5600 * Math.exp(-t / (0.1 + size * 0.06)), q: 0.6, type: 'lp', gain: 0.8, lag: 0.004 });
  both(0.003, 140 / (1 + size * 0.5), 0.045 + size * 0.04, 0.75, -3);
  both(0.1 + size * 0.09, 290 / (1 + size * 0.65), 0.05 + size * 0.05, 0.7, 5); // the hole it made closes: ploomp
  for (let i = 0; i < 60 + size * 90; i++) { const t = 0.03 + rng.next() ** 1.7 * (0.75 + size * 0.6); bubble(o.ch[rng.int(2)], sr, rng, t, rng.log(1.2, 9 + size * 5), 0.36 * rng.next() ** 1.8 * (1 - t / (1.2 + size)), false, 0.7); }
  for (let i = 0; i < 40 + size * 110; i++) { const t = 0.22 + rng.next() * (0.8 + size * 0.7); if (rng.next() < 0.6) bubble(o.ch[rng.int(2)], sr, rng, t, rng.log(0.5, 1.8), 0.2 * rng.next() ** 2, false, 0.3); else puff(o, rng, t, rng.range(0.003, 0.01), rng.log(2500, 8000), 1, 0.12 * rng.next() ** 1.6, rng.range(-1, 1)); }
  return peak(edges(o, 0.0008, 0.35), 0.92);
}
/** Strokes through water, heard by the swimmer. */
function stroke(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 1.4);
  sweep(o, rng, { dur: 1.2, env: (t) => Math.sin(Math.PI * Math.min(1, t / 0.95)) ** 1.6 * 0.5, f: (t) => lerp(380, 1500, t / 1.2), q: 0.8, lag: 0.05 });
  for (let i = 0; i < 46; i++) bubble(o.ch[rng.int(2)], sr, rng, 0.1 + rng.next() * 0.9, rng.log(1.4, 8), 0.3 * rng.next() ** 1.7, false, 0.8);
  return peak(edges(o, 0.05, 0.3), 0.6);
}

export const BODY: Recipes = {};
for (const k of ['grass', 'rock', 'sand', 'snow', 'water']) for (let v = 0; v < 7; v++) BODY[`step.${k}.${v}`] = [k === 'sand' || k === 'water' ? 32000 : 48000, (r, sr) => step(r, sr, k, v)];
for (let v = 0; v < 3; v++) { BODY[`land.${v}`] = [32000, land]; BODY[`jump.${v}`] = [32000, jump]; BODY[`splash.${v}`] = [48000, (r, sr) => splash(r, sr, v)]; BODY[`stroke.${v}`] = [32000, stroke]; }
BODY['jet'] = [48000, jet];
BODY['jet.on'] = [48000, jetOn];
BODY['jet.off'] = [32000, jetOff];
