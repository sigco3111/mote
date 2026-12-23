/** The planet when nothing happens: wind, grass, leaves, rain, brook, surf, fire, village, insects, frogs, birds, whales. */
import { type Band, type Clip, Drift, Rng, Svf, TAU, ahr, breathing, clamp, clack, convolve, crunch, db, edges, eq, eqAll, gain, lerp, mix, mono, peak, ping, puff, rms, smooth, spectral, stereo, sweep } from '../dsp';

export type Make = (rng: Rng, sr: number) => Clip;
export type Recipes = Record<string, [rate: number, make: Make]>;

const LOOP = 2 ** 18; // 5.5 s at 48 kHz, 10.9 s at 24 kHz
const band = (f: number, w: number, g: number, mod: number, lo: number, hi: number): Band => ({ f, w, g, mod, lo, hi });
/** Loudness of things scattered over the ground around you: a few near ones, a mist of far ones. */
const scatter = (rng: Rng, near: number, far: number): number => near / Math.max(near, Math.sqrt(rng.next()) * far);

/** Narrow noise whose pitch wanders: air singing over an edge. Phase closes on itself, so it loops. */
function howl(o: Clip, rng: Rng, f0: number, oct: number, bw: number, amp: number, pan: number): void {
  const { sr, ch } = o, n = ch[0].length, wander = new Drift(n, sr, 0.09, 0.6, rng), I = new Drift(n, sr, 0.5, bw, rng), Q = new Drift(n, sr, 0.5, bw, rng), swell = new Drift(n, sr, 0.09, 0.5, rng);
  let total = 0;
  for (let i = 0; i < n; i++) total += f0 * 2 ** (wander.at(i) * oct);
  const fix = (Math.round(total / sr) - total / sr) / n;
  const l = amp * Math.cos((pan + 1) * Math.PI / 4), r = amp * Math.sin((pan + 1) * Math.PI / 4);
  let p = 0;
  for (let i = 0; i < n; i++) {
    p += (f0 * 2 ** (wander.at(i) * oct)) / sr + fix;
    const v = (I.at(i) * Math.cos(TAU * p) + Q.at(i) * Math.sin(TAU * p)) * db(clamp(swell.at(i), -2, 2) * 7);
    ch[0][i] += v * l; ch[1][i] += v * r;
  }
}

/* ---------- liquid: a bubble is a small bell (Minnaert 1933; van den Doel 2005) ---------- */
function bubble(out: Float32Array, sr: number, rng: Rng, at: number, mm: number, amp: number, wrap: boolean, rise = 0.4): void {
  const r = mm / 1000, f = 3.26 / r, d = 0.13 / r + 0.0072 * r ** -1.5, xi = rng.next() < rise ? rng.range(0.03, 0.16) : 0.005;
  ping(out, sr, at, f, 1 / d, amp, { glide: xi * d, attack: 0.0006, wrap });
}

/** A brook is thousands of quiet bubbles a second over a dark rush of water; single ones are only now and then heard. */
function brook(rng: Rng, sr: number): Clip {
  const o = rms(breathing(LOOP, sr, rng, [band(170, 0.5, -5, 3, 0.5, 5), band(360, 0.5, -1, 3, 0.6, 6), band(760, 0.5, -2, 3, 0.6, 7), band(1600, 0.55, -7, 3, 0.8, 8), band(3400, 0.6, -13, 3, 1, 9), band(7000, 0.5, -17, 3, 1, 10)], (f) => Math.exp(-f / 350)), 0.06), T = LOOP / sr;
  for (let c = 0; c < 2; c++) {
    const flow = new Drift(LOOP, sr, 0.5, 6, rng);
    for (let i = 0; i < T * 1500; i++) {
      const at = rng.next() * T, f = 420 * 13 ** rng.next() ** 1.25, tau = rng.range(2.2, 5) / (Math.PI * f);
      ping(o.ch[c], sr, at, f, tau, 0.05 * (520 / f) ** 0.35 * rng.range(0.3, 1) * db(flow.at(Math.floor(at * sr)) * 3), { attack: 0.0008, phase: rng.next() * TAU, wrap: true, glide: rng.range(0, 6) });
    }
  }
  for (let i = 0; i < T * 7; i++) bubble(o.ch[rng.int(2)], sr, rng, rng.next() * T, rng.log(1.6, 7), 0.13 * rng.next() ** 1.5, true, 0.7);
  return rms(o);
}

function waveBreak(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 8.6), tb = rng.range(1.5, 2.1), lag = rng.range(0.18, 0.42) * (rng.next() < 0.5 ? 1 : -1), big = rng.range(0.8, 1.1);
  sweep(o, rng, { dur: tb + 1.2, env: (t) => (t < tb ? (t / tb) ** 2.4 : Math.exp(-(t - tb) * 2.6)) * 0.85, f: (t) => 120 + 190 * smooth(0, tb, t), q: 0.7, type: 'lp', tilt: 0.08, width: 0.6 });
  // the lip comes down: all frequencies at once, then the big bubbles sink and it darkens
  sweep(o, rng, { at: tb - 0.45, dur: 5.6, env: ahr(rng.range(0.55, 0.8), 0.1, 3.2), f: (t) => 420 + 1500 * smooth(0, 0.6, t) + 3100 * smooth(0.1, 0.6, t) * Math.exp(-Math.max(0, t - 0.6) / 0.75), q: 0.6, type: 'lp', gain: 0.95 * big, lag: lag, width: 0.75 });
  sweep(o, rng, { at: tb + 0.03, dur: 2.4, env: ahr(0.09, 0.08, 1.5), f: (t) => 70 + 90 * Math.exp(-t * 2.4), q: 0.9, type: 'lp', tilt: 0.03, gain: 1.35 * big, width: 0.4 });
  crunch(o, rng, { at: tb - 0.1, dur: 6.4, env: (t) => smooth(0, 0.7, t) * Math.exp(-Math.max(0, t - 0.7) / 1.9), density: 2600, decay: 0.0011, heavy: 1.6, f: () => 7600, q: 0.45, gain: 0.55, hp: 3000 });
  sweep(o, rng, { at: tb - 0.5, dur: 4.2, env: ahr(0.9, 0.2, 2.6), f: () => 4200, q: 0.6, type: 'hp', gain: 0.085, lag: lag * 1.3 });
  // up the sand, and back
  sweep(o, rng, { at: tb + 0.7, dur: 4.6, env: (t) => smooth(0, 1.5, t) * (1 - smooth(1.7, 4.4, t)), f: (t) => 850 + 1750 * smooth(0, 2.4, t), q: 0.5, type: 'bp', gain: 0.24, lag, tilt: 0.75 });
  sweep(o, rng, { at: tb + 3.2, dur: 3.2, env: (t) => smooth(0, 0.9, t) * (1 - smooth(0.9, 3.1, t)), f: (t) => 2100 * Math.exp(-t / 1.9) + 300, q: 0.6, type: 'bp', gain: 0.12, lag: -lag, tilt: 0.8 });
  for (let i = 0; i < 520; i++) { const t = tb + 0.3 + rng.next() ** 1.4 * 5; bubble(o.ch[rng.int(2)], sr, rng, t, rng.log(0.5, 2.2), 0.05 * rng.next() ** 2 * Math.exp(-(t - tb) / 3), false); }
  for (let i = 0; i < 150; i++) clack(o, rng, tb + 3 + rng.next() * 2.7, 900, 5200, 0.7, 0.085 * rng.next() ** 2.5, rng.range(-0.9, 0.9));
  return peak(edges(o, 0.3, 0.8), 0.85);
}

function waveBig(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 13), tb = 3.1;
  sweep(o, rng, { dur: tb + 4, env: (t) => (t < tb ? (t / tb) ** 2 : Math.exp(-(t - tb) * 0.9)), f: (t) => 60 + 130 * smooth(0, tb, t), q: 0.8, type: 'lp', tilt: 0.03, width: 0.5, gain: 1.1 });
  sweep(o, rng, { dur: tb + 1, env: (t) => 0.32 * smooth(0.3, tb, t) ** 2 * (1 - smooth(tb, tb + 1, t)), f: (t) => 300 + 900 * smooth(0, tb, t), q: 0.5, type: 'bp', tilt: 0.4 });
  for (const [d, g] of [[0, 1], [0.34, 0.55], [0.9, 0.7], [1.7, 0.42]]) {
    sweep(o, rng, { at: tb + d, dur: 7, env: ahr(0.1 + d * 0.1, 0.25, 5), f: (t) => 320 + 6500 * Math.exp(-t / 0.85), q: 0.55, type: 'lp', gain: 0.55 * g, lag: rng.range(-0.2, 0.2) });
    sweep(o, rng, { at: tb + d, dur: 4, env: ahr(0.05, 0.1, 2.6), f: (t) => 45 + 85 * Math.exp(-t * 2), q: 1, type: 'lp', tilt: 0.02, gain: 1.25 * g, width: 0.3 });
  }
  sweep(o, rng, { at: tb + 1.2, dur: 8, env: (t) => smooth(0, 1.4, t) * (1 - smooth(2.2, 7.8, t)), f: (t) => 600 + 1500 * smooth(0, 3, t), q: 0.45, type: 'bp', gain: 0.34, lag: 0.3, tilt: 0.6 });
  for (let i = 0; i < 900; i++) { const t = tb + 0.2 + rng.next() ** 1.3 * 8; bubble(o.ch[rng.int(2)], sr, rng, t, rng.log(0.6, 9), 0.16 * rng.next() ** 2 * Math.exp(-(t - tb) / 4), false); }
  return peak(edges(o, 0.6, 1.4), 0.95);
}

function rainNear(rng: Rng, sr: number): Clip {
  const n = 2 ** 19, o = rms(breathing(n, sr, rng, [band(1500, 0.6, -2, 1, 0.5, 4), band(3000, 0.6, 0, 1, 0.5, 4), band(6200, 0.5, -11, 1, 0.5, 4)], () => 0), 0.011), T = n / sr;
  for (let i = 0; i < T * 430; i++) {
    const d = scatter(rng, 0.35, 5), big = rng.next(), at = rng.next() * T;
    puff(o, rng, at, rng.range(0.002, 0.006), lerp(4300, 1500, big) * rng.range(0.8, 1.25), rng.range(0.7, 2), d * (0.35 + big) * 0.5, rng.range(-1, 1), { attack: 0.0003, wrap: true });
  }
  // heavy ones that burst on leaves, stone and puddles
  for (let i = 0; i < T * 26; i++) bubble(o.ch[rng.int(2)], sr, rng, rng.next() * T, rng.log(1.1, 3.4), 0.5 * rng.next() ** 1.5, true, 0.6); // puddles
  for (let i = 0; i < T * 85; i++) { const at = rng.next() * T, g = rng.next() ** 1.9, pan = rng.range(-1, 1), f = rng.log(520, 3000); puff(o, rng, at, 0.0022, 4600, 0.6, 1.7 * g, pan, { attack: 0.0001, wrap: true }); puff(o, rng, at + 0.0015, lerp(0.01, 0.034, g), f, 0.9, 1.3 * g, pan, { attack: 0.001, wrap: true }); }
  // drops on the hood, close to the ears
  for (let i = 0; i < T * 7; i++) {
    const at = rng.next() * T, a = rng.range(0.15, 0.6), pan = rng.range(-0.95, 0.95);
    puff(o, rng, at, rng.range(0.008, 0.018), rng.log(500, 1500), 1.1, a, pan, { attack: 0.0006, wrap: true });
    ping(o.ch[pan < 0 ? 0 : 1], sr, at, rng.log(170, 330), 0.007, a * 0.35, { attack: 0.0008, wrap: true });
  }
  eqAll(o, 'high', 6000, 0.6, -5, true);
  return rms(o);
}

function rainSea(rng: Rng, sr: number): Clip {
  const o = rms(breathing(LOOP, sr, rng, [band(3000, 0.6, -5, 1, 0.5, 4), band(7000, 0.6, 0, 1, 0.5, 4)], () => 0), 0.02), T = LOOP / sr;
  for (let i = 0; i < T * 420; i++) bubble(o.ch[rng.int(2)], sr, rng, rng.next() * T, rng.log(0.38, 1.9), scatter(rng, 0.4, 5) * rng.range(0.1, 0.5), true, 0.5);
  return rms(o);
}

function fire(rng: Rng, sr: number): Clip {
  const o = rms(breathing(LOOP, sr, rng, [band(85, 0.5, 0, 4, 0.8, 7), band(190, 0.5, -2, 5, 1, 10), band(460, 0.6, -8, 5, 1.5, 12), band(1100, 0.7, -15, 5, 2, 14), band(5200, 0.7, -25, 4, 2, 14)]), 0.07), T = LOOP / sr;
  let t = 0;
  while (t < T) {
    t += -Math.log(1 - rng.next()) / 16;
    for (let k = rng.next() < 0.25 ? rng.int(5) + 2 : 1; k > 0; k--) { // sap pockets go in little volleys
      const at = (t + k * rng.range(0.006, 0.03)) % T, a = rng.next() ** 3 * 0.95 + 0.04, pan = rng.range(-0.8, 0.8);
      puff(o, rng, at, rng.range(0.002, 0.007), rng.log(1100, 4200), 1.4, a, pan, { attack: 0.0002, wrap: true });
      ping(o.ch[pan < 0 ? 0 : 1], sr, at, rng.log(500, 1900), rng.range(0.0015, 0.005), a * 0.5, { wrap: true });
      if (a > 0.4) puff(o, rng, at, rng.range(0.02, 0.07), 6500, 0.7, a * 0.08, pan, { wrap: true });
    }
  }
  return rms(o);
}

/** Far voices: rhythm and vowels of talk, never a word. */
function town(rng: Rng, sr: number): Clip {
  const o = stereo(sr, LOOP / sr), n = o.ch[0].length, T = n / sr, vowels = [[300, 870, 2240], [530, 1840, 2480], [660, 1720, 2410], [570, 840, 2410], [440, 1020, 2240], [270, 2290, 3010]];
  for (let v = 0; v < 6; v++) {
    const f0 = [108, 124, 146, 188, 214, 238][v] * rng.range(0.95, 1.05), pan = rng.range(-0.7, 0.7), L = Math.cos((pan + 1) * Math.PI / 4), R = Math.sin((pan + 1) * Math.PI / 4), lev = rng.range(0.5, 1);
    let t = rng.next() * 2;
    while (t < T) {
      const words = 3 + rng.int(6), top = f0 * rng.range(1.05, 1.3);
      for (let s = 0; s < words; s++) {
        const dur = rng.range(0.11, 0.24), len = Math.floor(dur * sr), i0 = Math.floor(t * sr), a = rng.pick(vowels), b = rng.pick(vowels), bank = [new Svf(), new Svf(), new Svf()], f1 = lerp(top, f0 * 0.82, s / words) * rng.range(0.86, 1.2);
        let p = 0;
        const bend = rng.range(-0.3, 0.22);
        for (let i = 0; i < len; i++) {
          const u = i / len;
          if ((i & 63) === 0) for (let k = 0; k < 3; k++) bank[k].set(lerp(a[k], b[k], smooth(0.2, 0.9, u)), [6, 9, 11][k], sr);
          p += (f1 * (1 + bend * (u - 0.5))) / sr;
          const saw = 2 * (p - Math.floor(p)) - 1 + rng.gauss() * 0.35, e = Math.sin(Math.PI * Math.min(1, u * 1.15)) ** 0.7 * lev;
          const y = (bank[0].run(saw).bp + bank[1].run(saw).bp * 0.45 + bank[2].run(saw).bp * 0.16) * (u < 0.87 ? e : 0), j = (i0 + i) % n;
          o.ch[0][j] += y * L; o.ch[1][j] += y * R;
        }
        t += dur + (rng.next() < 0.3 ? rng.range(0.03, 0.12) : 0.012);
      }
      t += rng.range(0.7, 3.2);
    }
  }
  eqAll(o, 'lp', 1500, 0.6, 0, true); eqAll(o, 'hp', 170, 0.7, 0, true);
  // someone splits wood, a pail is put down
  for (let i = 0; i < 5; i++) { const at = rng.next() * T, c = rng.int(2); ping(o.ch[c], sr, at, rng.range(420, 760), 0.02, 0.2, { wrap: true, attack: 0.001 }); ping(o.ch[c], sr, at, rng.range(230, 300), 0.02, 0.16, { wrap: true, attack: 0.001 }); }
  const wash = new Float32Array(Math.floor(sr * 0.7));
  for (let i = 0; i < wash.length; i++) wash[i] = rng.gauss() * Math.exp(-i / sr / 0.16) * 0.05;
  eq(wash, sr, 'lp', 1200); wash[0] = 0.6;
  for (let c = 0; c < 2; c++) { const w = convolve(o.ch[c], wash); for (let i = 0; i < w.length; i++) if (i < n) o.ch[c][i] = w[i]; else o.ch[c][i - n] += w[i]; }
  return rms(o);
}

/* ---------- night ---------- */
function cricket(rng: Rng, sr: number, v: number): Clip {
  const trill = v === 3, T = rng.range(3.4, 5.6), o = mono(sr, T), a = o.ch[0], f = trill ? rng.range(2500, 2900) : rng.range(4000, 5100), beat = rng.range(0.027, 0.034);
  if (trill) { for (let t = 0; t < T - 0.02; t += 1 / 46) ping(a, sr, t, f * rng.range(0.997, 1.003), 0.006, 0.4 * (0.75 + 0.25 * Math.sin((TAU * t) / T)), { attack: 0.006, wrap: true }); return peak(o, 0.5); }
  const every = T / Math.round(T / rng.range(0.42, 0.78)), pulses = 3 + rng.int(2);
  for (let c = 0; c * every < T - 0.05; c++) {
    if (rng.next() < 0.07) continue;
    const t0 = c * every + rng.range(0, 0.02), amp = rng.range(0.75, 1);
    for (let p = 0; p < pulses; p++) {
      const len = Math.floor(0.019 * sr), i0 = Math.floor((t0 + p * beat) * sr);
      for (let i = 0, ph = 0; i < len; i++) {
        const u = i / len; ph += (TAU * f * (1.012 - 0.03 * u)) / sr;
        a[(i0 + i) % a.length] += Math.sin(Math.PI * u) ** 1.5 * (Math.sin(ph) + 0.07 * Math.sin(2 * ph)) * amp * (0.6 + 0.2 * p);
      }
    }
  }
  return peak(o, 0.6);
}
function frog(rng: Rng, sr: number, v: number): Clip {
  const o = mono(sr, 1.1), a = o.ch[0];
  if (v === 0) sing(a, sr, rng, [{ t: 0.02, d: 0.14, f: [2650, 3050, 3100], a: 0.8 }]);
  else for (let t = 0.02, i = 0; t < (v === 1 ? 0.42 : 0.7); t += v === 1 ? 0.021 : 0.033, i++) {
    const e = Math.sin(Math.PI * Math.min(1, t / (v === 1 ? 0.44 : 0.72))) ** 0.6;
    ping(a, sr, t, (v === 1 ? 720 : 410) * (1 + 0.01 * i), 0.006, e * 0.6, { attack: 0.0008 }); ping(a, sr, t, v === 1 ? 1580 : 1130, 0.004, e * 0.28, { attack: 0.0006 }); ping(a, sr, t, v === 1 ? 230 : 150, 0.01, e * 0.3, { attack: 0.001 });
  }
  return peak(o, 0.8);
}

/** Breath in a whistle: its loudness flutters far too fast to follow, which blurs the line into something with feathers. */
function airy(a: Float32Array, sr: number, rng: Rng, depth: number): void {
  const f = new Svf().set(420, 0.6, sr), g = new Svf().set(60, 0.7, sr);
  for (let i = 0; i < a.length; i++) a[i] *= clamp(1 + depth * (2.6 * f.run(rng.next() * 2 - 1).lp + 3.4 * g.run(rng.next() * 2 - 1).lp), 0.05, 2.4);
}

/* ---------- voices with a syrinx: one or two pure, very agile tones ---------- */
interface Note { t: number; d: number; f: number[]; a: number; vib?: number; rate?: number; air?: number }
function sing(out: Float32Array, sr: number, rng: Rng, notes: Note[]): void {
  for (const n of notes) {
    const len = Math.floor(n.d * sr), i0 = Math.floor(n.t * sr), k = n.f.length - 1, flt = new Svf();
    let p = 0, wob = 0, shake = 0;
    for (let i = 0; i < len && i0 + i < out.length; i++) {
      const u = i / len, x = u * k, j = Math.min(k - 1, Math.floor(x)), s = smooth(0, 1, x - j);
      wob += (rng.gauss() - wob) * 0.004; shake += (rng.gauss() - shake) * 0.02;
      const f = n.f[j] * (n.f[j + 1] / n.f[j]) ** s * (1 + (n.vib ?? 0) * Math.sin(TAU * (n.rate ?? 24) * i / sr) + wob * 0.05 + shake * 0.012);
      p += (TAU * f) / sr;
      const e = Math.min(1, i / (0.007 * sr), (len - i) / (0.012 * sr)) * (0.55 + 0.45 * Math.sin(Math.PI * u)) * n.a;
      let y = (Math.sin(p) + (0.05 + 0.1 * e) * Math.sin(2 * p + 0.4) + 0.035 * Math.sin(3 * p)) * (1 + shake * 1.6);
      if ((i & 63) === 0) flt.set(f * 1.02, 4.5, sr);
      y += flt.run(rng.gauss()).bp * (n.air ?? 0.16);
      out[i0 + i] += y * e;
    }
  }
}
/** Every bird sings from a little way off: a few reflections from trunks, the top end gone. */
function outdoors(c: Clip, rng: Rng, far: number): Clip {
  const { sr } = c, ir = new Float32Array(Math.floor(sr * 1.8));
  // tree trunks: nothing, then thousands of tiny late reflections that lose their highs, no single one of them an echo
  for (let i = 0; i < ir.length; i++) { const t = i / sr; ir[i] = rng.gauss() * 0.0135 * far * smooth(0.008, 0.09, t) * Math.exp(-t / 0.3); }
  eq(ir, sr, 'lp', 3600, 0.55); eq(ir, sr, 'hp', 260, 0.6);
  const near = new Float32Array(ir.length); near[0] = 1; eq(near, sr, 'lp', lerp(9500, 4200, far), 0.55);
  for (let i = 0; i < ir.length; i++) ir[i] += near[i];
  const y = convolve(c.ch[0], ir);
  return peak({ sr, ch: [y] }, 0.8);
}
function bird(rng: Rng, sr: number, kind: number): Clip {
  const o = mono(sr, 3), a = o.ch[0], notes: Note[] = [];
  let t = 0.02;
  if (kind === 0) { // flute-like, unhurried, with a silvery afterthought
    let f = rng.range(1800, 2500);
    for (let i = 3 + rng.int(3); i > 0; i--) { const d = rng.range(0.12, 0.32), g = f * rng.pick([0.79, 0.84, 1, 1.19, 1.26, 1.33]); notes.push({ t, d, f: rng.next() < 0.5 ? [f, f * 1.03, g] : [f * 0.9, f, f * 0.98], a: rng.range(0.6, 1), vib: rng.next() < 0.3 ? 0.03 : 0.003, rate: 28 }); t += d + rng.range(0.03, 0.1); f = clamp(g, 1500, 3300); }
    for (let i = 4 + rng.int(6); i > 0; i--) { const d = rng.range(0.025, 0.05), h = rng.range(4800, 7600); notes.push({ t, d, f: [h, h * rng.range(0.75, 1.3)], a: rng.range(0.1, 0.24) }); t += d + rng.range(0.008, 0.025); }
  } else if (kind === 1) { // two notes, tireless
    const h = rng.range(4000, 4700), l = h * 0.76;
    for (let i = 4 + rng.int(3); i > 0; i--) { notes.push({ t, d: 0.085, f: [h * 1.02, h, h * 0.98], a: 0.7 }); t += 0.12; notes.push({ t, d: 0.11, f: [l * 1.04, l, l * 0.97], a: 0.9 }); t += 0.19; }
  } else if (kind === 2) { // falling trill
    const n = 15 + rng.int(12), top = rng.range(5600, 7200), rate = rng.range(0.052, 0.07);
    for (let i = 0; i < n; i++) { const g = 1 - 0.18 * (i / n); notes.push({ t, d: rate * 0.7, f: [top * g, top * 0.62 * g, top * 0.55 * g], a: 0.35 + 0.65 * Math.sin((Math.PI * (i + 1)) / (n + 1)) }); t += rate * (1 + 0.15 * (i / n)); }
  } else if (kind === 3) { // dove in the warm hours
    const f = rng.range(430, 500);
    for (const [d, g, amp, gap] of [[0.34, 1, 0.55, 0.05], [0.62, 1.13, 1, 0.12], [0.3, 1, 0.6, 0.09], [0.36, 0.97, 0.5, 0]]) { notes.push({ t, d, f: [f * g * 0.93, f * g * 1.02, f * g, f * g * 0.94], a: amp, vib: 0.008, rate: 17, air: 0.12 }); t += d + gap; }
  } else if (kind === 4) { // hedge-singer: breathless
    let f = rng.range(3500, 5200);
    for (let i = 0; i < 26 && t < 2.2; i++) { const d = rng.range(0.03, 0.085), g = clamp(f * rng.range(0.65, 1.5), 2700, 7400), rep = 1 + rng.int(3); for (let r = 0; r < rep; r++) { notes.push({ t, d, f: rng.next() < 0.5 ? [f, g] : [g, f, g], a: rng.range(0.4, 0.95) }); t += d + rng.range(0.012, 0.03); } f = g; }
  } else if (kind === 5) { // one long thin line and a flick
    const f = rng.range(3000, 3700);
    notes.push({ t, d: 0.75, f: [f * 1.04, f, f * 0.86, f * 0.83], a: 0.8, vib: 0.004, rate: 31 }); t += 0.82;
    notes.push({ t, d: 0.09, f: [f * 0.9, f * 1.35], a: 0.6 });
  } else { // owl
    const f = rng.range(330, 380);
    for (const [d, gap] of [[0.42, 0.62], [0.2, 0.13], [0.2, 0.12], [0.7, 0]]) { notes.push({ t, d, f: [f * 0.94, f * 1.03, f, f * 0.95], a: 0.9, vib: 0.006, rate: 9, air: 0.1 }); t += d + gap; }
  }
  sing(a, sr, rng, notes);
  airy(a, sr, rng, kind === 3 ? 0.25 : 0.5);
  return outdoors({ sr, ch: [a.subarray(0, Math.min(a.length, Math.ceil((t + 0.15) * sr)))] }, rng, kind === 6 ? 1 : rng.range(0.35, 0.8));
}
function gull(rng: Rng, sr: number): Clip {
  const o = mono(sr, 2.9), a = o.ch[0], n = 3 + rng.int(3), base = rng.range(880, 1050);
  let t = 0.03;
  for (let c = 0; c < n; c++) {
    const d = c === 0 ? 0.62 : rng.range(0.24, 0.34), len = Math.floor(d * sr), i0 = Math.floor(t * sr), f1 = new Svf().set(1900, 2.2, sr), f2 = new Svf().set(3300, 3, sr);
    let p = 0, w = 0;
    for (let i = 0; i < len; i++) {
      const u = i / len, f = base * (1 - 0.05 * c) * (0.82 + 0.5 * Math.sin(Math.PI * Math.min(1, u * 1.25 + 0.05)) ** 0.8);
      w += (rng.gauss() - w) * 0.03; p += (f * (1 + 0.04 * w)) / sr;
      const x = Math.tanh(1.5 * Math.sin(TAU * p) + 0.35 * Math.sin(2 * TAU * p + 0.6)) * (1 + 0.9 * w) + rng.gauss() * 0.1, e = Math.min(1, i / (0.02 * sr), (len - i) / (0.05 * sr));
      a[i0 + i] += (x * 0.4 + f1.run(x).bp + f2.run(x).bp * 0.3) * e * (1 - 0.13 * c);
    }
    t += d + rng.range(0.05, 0.1);
  }
  return outdoors({ sr, ch: [a.subarray(0, Math.ceil((t + 0.1) * sr))] }, rng, 0.9);
}
function whale(rng: Rng, sr: number, v: number): Clip {
  const o = mono(sr, 6), a = o.ch[0], f = [165, 240, 118][v], moves = [[1, 1.5, 1.42, 0.8], [1, 0.72, 1.7, 1.9, 1.2], [1, 1.12, 0.94, 2.1, 1.6]][v];
  const len = Math.floor(4.2 * sr), trem = rng.range(5, 8);
  let p = 0;
  for (let i = 0; i < len; i++) {
    const u = i / len, x = u * (moves.length - 1), j = Math.min(moves.length - 2, Math.floor(x)), fr = f * lerp(moves[j], moves[j + 1], smooth(0, 1, x - j)) * (1 + 0.006 * Math.sin((TAU * trem * i) / sr));
    p += (TAU * fr) / sr;
    const e = smooth(0, 0.12, u) * (1 - smooth(0.7, 1, u)) * (0.8 + 0.2 * Math.sin((TAU * trem * i) / sr));
    a[Math.floor(0.1 * sr) + i] += e * (Math.sin(p) + 0.5 * Math.sin(2 * p + 0.6 * u) + 0.28 * Math.sin(3 * p) + 0.12 * Math.sin(4 * p + u * 2) + 0.06 * Math.sin(5 * p));
  }
  // the sea carries it for a very long time
  const wet: Clip = { sr, ch: [] };
  for (let c = 0; c < 2; c++) {
    const ir = new Float32Array(Math.floor(sr * 4.5));
    for (let i = 0; i < ir.length; i++) ir[i] = rng.gauss() * Math.exp(-i / sr / 1.05) * smooth(0, 0.05, i / sr);
    eq(ir, sr, 'lp', 900, 0.6); ir[0] += 9;
    wet.ch.push(convolve(a, ir));
  }
  return peak(edges(wet, 0.1, 1), 0.8);
}

/* ---------- the visitor's own breath, inside the hood ---------- */
function breath(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 4.4), a = 1.15 * rng.range(0.92, 1.1), gap = rng.range(0.22, 0.4), b = 1.75 * rng.range(0.9, 1.15), run = (at: number, dur: number, env: (u: number) => number, forms: number[][]): void => {
    for (const [f, q, g] of forms) sweep(o, rng, { at, dur, env: (t) => env(t / dur), f: (t) => f * (1 + 0.06 * Math.sin((t / dur) * 2.6)), q, gain: g, width: 0.25 });
  };
  run(0.05, a, (u) => Math.sin(Math.PI * Math.min(1, u) ** 1.4) ** 1.3, [[1050, 1.8, 0.5], [2300, 2.4, 0.42], [3900, 1.5, 0.16]]);
  run(0.05 + a + gap, b, (u) => smooth(0, 0.12, u) * (1 - u) ** 1.25, [[430, 1.6, 0.75], [1250, 2, 0.42], [2500, 2, 0.13]]);
  eqAll(o, 'peak', 210, 1.4, 5); eqAll(o, 'lp', 4300, 0.6);
  return peak(edges(o, 0.05, 0.2), 0.7);
}

const two = (name: string, n: number, rate: number, make: (rng: Rng, sr: number, v: number) => Clip): Recipes => {
  const r: Recipes = {};
  for (let i = 0; i < n; i++) r[`${name}.${i}`] = [rate, (g, sr) => make(g, sr, i)];
  return r;
};

export const NATURE: Recipes = {
  'wind.low': [24000, (r, sr) => rms(breathing(LOOP, sr, r, [band(62, 0.5, -2, 4.5, 0.1, 0.8), band(130, 0.5, 0, 4.5, 0.1, 0.9), band(270, 0.55, -3, 4.5, 0.1, 1.2), band(560, 0.6, -9, 4.5, 0.15, 1.6)], (f) => Math.exp(-f / 260)))],
  'wind.mid': [24000, (r, sr) => rms(breathing(LOOP, sr, r, [band(420, 0.5, 0, 5, 0.12, 1.6), band(800, 0.5, -2, 5, 0.15, 2.2), band(1500, 0.55, -6, 5, 0.2, 3), band(2900, 0.6, -12, 5, 0.2, 4)], () => 0.15))],
  // air tearing past the ears: broad, fluttering a little, no colour of its own
  'rush': [48000, (r, sr) => rms(breathing(LOOP, sr, r, [band(80, 0.6, -1, 1.8, 2, 11), band(190, 0.6, 0, 1.6, 2, 13), band(430, 0.6, -2, 1.4, 2, 15), band(950, 0.65, -5, 1.2, 2, 16), band(2200, 0.7, -9, 1.2, 2, 18), band(5200, 0.7, -15, 1.2, 2, 20)], (f) => 0.5 * Math.exp(-f / 300)))],
  'wind.howl': [24000, (r, sr) => { const o = stereo(sr, LOOP / sr); howl(o, r, 330, 0.26, 85, 1, -0.5); howl(o, r, 545, 0.24, 120, 0.72, 0.45); howl(o, r, 880, 0.22, 170, 0.4, 0.05); return rms(o); }],
  'grass': [48000, (r, sr) => {
    const n = 2 ** 19, T = n / sr, o = rms(breathing(n, sr, r, [band(2100, 0.5, -9, 4, 0.6, 7), band(3900, 0.5, -1, 4, 0.7, 9), band(6600, 0.5, 0, 4, 0.8, 11), band(10500, 0.5, -6, 4, 1, 12)], () => 0.05), 0.07);
    for (let i = 0; i < T * 260; i++) puff(o, r, r.next() * T, r.range(0.004, 0.024), r.log(2300, 8800), r.range(0.8, 2.6), scatter(r, 0.3, 4) * r.next() * 0.7, r.range(-1, 1), { wrap: true, attack: 0.002 });
    return rms(o);
  }],
  'leaves': [48000, (r, sr) => {
    const n = 2 ** 19, T = n / sr, o = rms(breathing(n, sr, r, [band(650, 0.5, -11, 5, 0.3, 4), band(1400, 0.5, -5, 5, 0.4, 6), band(2900, 0.5, 0, 5, 0.5, 8), band(5600, 0.5, -2, 5, 0.6, 9), band(9800, 0.5, -10, 5, 0.6, 9)], () => 0.05), 0.075);
    for (let i = 0; i < T * 280; i++) puff(o, r, r.next() * T, r.range(0.006, 0.034), r.log(1300, 6400), r.range(1.2, 4.5), scatter(r, 0.3, 4) * r.next() * 0.75, r.range(-1, 1), { wrap: true, attack: 0.002, f1: r.log(1300, 6400) });
    return rms(o);
  }],
  'under': [24000, (r, sr) => {
    const o = rms(breathing(LOOP, sr, r, [band(55, 0.5, 0, 3, 0.09, 0.6), band(120, 0.5, -3, 3, 0.09, 0.7), band(280, 0.6, -13, 4, 0.1, 1)], (f) => Math.exp(-f / 150)), 0.1), T = LOOP / sr;
    for (let s = 0; s < 7; s++) { let t = r.next() * T, mm = r.range(6, 11); const c = r.int(2); for (let i = 6 + r.int(14); i > 0; i--) { bubble(o.ch[c], sr, r, t % T, mm, r.range(0.05, 0.2), true, 1); t += r.range(0.03, 0.12); mm *= r.range(0.85, 1.02); } }
    return rms(o);
  }],
  'rain.far': [48000, (r, sr) => rms(breathing(LOOP, sr, r, [band(420, 0.6, -9, 1.6, 0.4, 3), band(1000, 0.6, -5, 1.4, 0.4, 3), band(2200, 0.6, -2, 1.2, 0.4, 3), band(4600, 0.6, -8, 1, 0.4, 4), band(8800, 0.5, -20, 1, 0.4, 4)], () => 0))],
  'rain.near': [48000, rainNear],
  'rain.sea': [48000, rainSea],
  'brook.0': [48000, brook],
  'brook.1': [48000, brook],
  'surf': [48000, (r, sr) => rms(breathing(2 ** 19, sr, r, [band(95, 0.6, -1, 3, 0.09, 0.3), band(230, 0.6, 0, 3.5, 0.09, 0.35), band(520, 0.6, -2, 4, 0.09, 0.4), band(1150, 0.6, -6, 4, 0.09, 0.5), band(2600, 0.6, -11, 4, 0.09, 0.6), band(6000, 0.6, -18, 4, 0.1, 0.8)], (f) => Math.exp(-f / 220)))],
  ...two('wave', 5, 48000, (r, sr) => waveBreak(r, sr)),
  'wave.big': [48000, waveBig],
  'fire': [48000, fire],
  'town': [24000, town],
  ...two('cricket', 5, 48000, cricket),
  ...two('frog', 3, 24000, frog),
  ...two('bird.flute', 3, 24000, (r, sr) => bird(r, sr, 0)),
  ...two('bird.two', 2, 24000, (r, sr) => bird(r, sr, 1)),
  ...two('bird.trill', 3, 24000, (r, sr) => bird(r, sr, 2)),
  ...two('bird.dove', 2, 24000, (r, sr) => bird(r, sr, 3)),
  ...two('bird.hedge', 3, 24000, (r, sr) => bird(r, sr, 4)),
  ...two('bird.thin', 2, 24000, (r, sr) => bird(r, sr, 5)),
  ...two('owl', 2, 24000, (r, sr) => bird(r, sr, 6)),
  ...two('gull', 2, 24000, gull),
  ...two('whale', 3, 24000, whale),
  ...two('breath', 4, 24000, breath),
};
export { bubble, scatter, howl, band, LOOP, mix, gain, spectral };
