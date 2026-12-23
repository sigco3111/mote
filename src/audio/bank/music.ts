/** Instruments and rooms. Each note is a small physical model rendered once: felt piano, muted strings, glass, thumb piano. */
import { type Clip, convolve, Drift, Rng, Svf, TAU, bell, clamp, db, drive, edges, eq, eqAll, lerp, midi, mono, peak, ping, puff, rms, smooth, spectral, stereo } from '../dsp';
import type { Recipes } from './nature';

export const PIANO = [26, 31, 36, 41, 45, 49, 53, 57, 61, 65, 69, 73, 77, 81, 85, 89];
export const STRINGS = [31, 36, 41, 45, 49, 53, 57, 61, 65, 69, 73, 77, 81];
export const GLASS = [62, 67, 72, 77, 82, 87, 92];
export const HALO = [50, 57, 62, 69, 74, 81];
export const PLUCK = [62, 68, 74, 80, 86];

/** One soundboard for the whole instrument: gentle, fixed hills and valleys that every partial of every note runs into. */
const BOARD = ((): ((f: number) => number) => {
  const r = new Rng(77), bumps: number[][] = [];
  for (let i = 0; i < 26; i++) bumps.push([r.log(70, 6000), r.range(0.06, 0.2), r.gauss() * 2.3]);
  return (f) => { let g = 0; for (const [c, w, a] of bumps) g += a * bell(f, c, w); return db(clamp(g, -5, 4.5)); };
})();

/**
 * Felt piano, the lid off, microphones close. Stiff-string partials (sharper the higher they are), two or three strings a note
 * that slowly disagree, a fast first decay and a long quiet second one, a soft wide hammer, and the wood of the action.
 */
function piano(rng: Rng, sr: number, m: number): Clip {
  const u = clamp((m - 26) / 63, 0, 1), f0 = midi(m), dur = lerp(10.5, 3.8, u ** 0.85), o = stereo(sr, dur), n = o.ch[0].length;
  const B = Math.max(9e-5, 3.1e-4 * 2 ** ((m - 60) / 9.5)), many = m < 33 ? 1 : m < 43 ? 2 : 3, fc = lerp(560, 2100, u ** 1.1), at = Math.floor(sr * lerp(0.0075, 0.0026, u)), home = (m - 60) / 95;
  const L = o.ch[0], R = o.ch[1];
  for (let k = 1; k < 60; k++) {
    const f = k * f0 * Math.sqrt(1 + B * k * k);
    if (f > Math.min(8200, sr * 0.44)) break;
    // a hammer gives the string velocity: the first partials come out nearly equal, the eighth is missing (it was struck at its node)
    const y0 = Math.PI * k * 0.121, strike = 0.05 + 0.95 * Math.abs(Math.sin(y0) / y0), amp = (strike / (1 + (f / fc) ** 2.3)) * ((f * f) / (f * f + 58 * 58)) * BOARD(f);
    if (amp < 2e-5) break;
    const T1 = (13 * 2 ** (-(m - 36) / 17.5)) / (1 + (f / 2300) ** 1.35 + 0.05 * (k - 1)), e1 = Math.exp(-6.91 / (T1 * 0.62 * sr)), e2 = Math.exp(-6.91 / (T1 * 2.3 * sr));
    const pan = clamp(home + rng.gauss() * 0.2, -0.75, 0.75), gl = Math.cos((pan + 1) * Math.PI / 4), gr = Math.sin((pan + 1) * Math.PI / 4);
    for (let s = 0; s < many; s++) {
      const cents = many === 1 ? 0 : (s - (many - 1) / 2) * rng.range(0.55, 1.1) + rng.gauss() * 0.15, w = (TAU * f * 2 ** (cents / 1200)) / sr, c = Math.cos(w), sn = Math.sin(w), a = (amp / many) * rng.range(0.75, 1.25);
      const ph = rng.gauss() * 0.3, dph = f > 180 ? clamp(rng.gauss() * 0.6, -0.95, 0.95) : 0;
      let x = Math.cos(ph), y = Math.sin(ph), p1 = a * 0.86, p2 = a * 0.14;
      const cd = Math.cos(dph), sd = Math.sin(dph), len = Math.min(n, Math.ceil((Math.log(p2 / 1.5e-6) / 6.91) * T1 * 2.3 * sr));
      for (let i = 0; i < len; i++) {
        let e = p1 + p2;
        if (i < at) e *= 0.5 - 0.5 * Math.cos((Math.PI * i) / at);
        L[i] += y * e * gl; R[i] += (y * cd + x * sd) * e * gr;
        const nx = x * c - y * sn; y = y * c + x * sn; x = nx;
        p1 *= e1; p2 *= e2;
      }
    }
  }
  let ref = 0;
  for (let i = 0; i < sr * 0.35; i++) ref += L[i] * L[i] + R[i] * R[i];
  ref = Math.sqrt(ref / (sr * 0.7));
  // key bed, hammer felt, the case: this is what tells the ear that it is wood and not a formula
  const wood = ref * lerp(0.7, 0.4, u);
  for (const [f, tau, g] of [[58, 0.05, 0.5], [97, 0.042, 0.62], [146, 0.036, 0.5], [214, 0.026, 0.36], [331, 0.018, 0.22], [540, 0.011, 0.12]]) for (const a of o.ch) ping(a, sr, 0.0005, f * rng.range(0.95, 1.05), tau, g * wood * rng.range(0.6, 1.1), { attack: 0.004, phase: rng.next() * 6 });
  puff(o, rng, 0, 0.03, 1500, 0.5, wood * 0.42, home, { attack: 0.004 }); puff(o, rng, 0.001, 0.012, 3600, 0.6, wood * 0.16, home, { attack: 0.002 });
  eqAll(o, 'peak', 230, 0.8, 1.6); eqAll(o, 'high', 3400, 0.6, -3.5); eqAll(o, 'hp', 32, 0.7);
  const hum = (PEDAL ??= pedal(new Rng(5150), sr));
  for (let c = 0; c < 2; c++) { const w = convolve(o.ch[c], hum.ch[c]); for (let i = 0; i < n; i++) o.ch[c][i] += w[i] * 0.06; }
  // even loudness along the keyboard, a little less at the very top
  let s = 0; const c0 = L.slice(0, Math.floor(sr * 0.6)), c1 = R.slice(0, c0.length);
  for (const a of [c0, c1]) { eq(a, sr, 'hp', 110, 0.6); eq(a, sr, 'high', 1600, 0.6, 3); for (let i = 0; i < a.length; i++) s += a[i] * a[i]; }
  const g = (0.115 * lerp(1.12, 0.8, u)) / Math.sqrt(s / (2 * c0.length));
  for (const a of o.ch) for (let i = 0; i < n; i++) a[i] *= g;
  return edges(o, 0.0004, Math.min(1.6, dur * 0.3));
}

/** Twelve players at desks, muted, near the fingerboard. They agree on the note, not on much else. */
function strings(rng: Rng, sr: number, m: number): Clip {
  const T = 8.2 + (m % 5) * 0.31, fade = 1.9, n = Math.floor(T * sr), x = Math.floor(fade * sr), full = n + x, f0 = midi(m), low = m < 55, N = low ? 8 : 12;
  const size = 2048, table = new Float32Array(size + 1), dark = low ? 1500 : 2300;
  for (let k = 1; k * f0 < Math.min(9000, sr * 0.45); k++) { const f = k * f0, a = (1 / k) * (1 / (1 + (f / dark) ** 2)) * (0.75 + 0.25 * Math.cos(k * 1.9)); for (let i = 0; i <= size; i++) table[i] += a * Math.sin((TAU * k * i) / size); }
  const l = new Float32Array(full), r = new Float32Array(full), air = new Svf(), air2 = new Svf();
  air.set(clamp(f0 * 6, 900, 3400), 0.7, sr); air2.set(clamp(f0 * 6, 900, 3400), 0.7, sr);
  for (let p = 0; p < N; p++) {
    const drift = new Drift(full, sr, 0.12, 1.3, rng), swell = new Drift(full, sr, 0.15, 2.2, rng), warm = new Drift(full, sr, 0.1, 0.6, rng);
    const cents = rng.gauss() * 4.2, rate = rng.range(4.5, 6.1), depth = rng.range(0.0028, 0.0062) * (low ? 0.75 : 1), wide = low ? 0.45 : m < 67 ? 0.65 : 0.8, pan = lerp(-wide, wide, (p + 0.5) / N) + rng.gauss() * 0.06, gl = Math.cos((clamp(pan, -1, 1) + 1) * Math.PI / 4), gr = Math.sin((clamp(pan, -1, 1) + 1) * Math.PI / 4), g = rng.range(0.75, 1.15) / Math.sqrt(N), dl = Math.floor(rng.range(0, 0.0005) * sr); // width comes from where they sit, not from phase
    let ph = rng.next(), vp = rng.next() * TAU, inc = 0, amp = g;
    for (let i = 0; i < full; i++) {
      if ((i & 15) === 0) {
        vp += (TAU * rate * (1 + 0.06 * drift.at(i)) * 16) / sr;
        inc = (f0 * 2 ** ((cents + drift.at(i) * 3.4) / 1200) * (1 + depth * clamp(0.75 + 0.45 * warm.at(i), 0, 1.5) * Math.sin(vp))) / sr;
        amp = g * db(swell.at(i) * 1.7);
      }
      ph += inc; if (ph >= 1) ph -= 1;
      const q = ph * size, j = q | 0, v = (table[j] + (table[j + 1] - table[j]) * (q - j)) * amp;
      l[i] += v * gl; if (i + dl < full) r[i + dl] += v * gr;
    }
  }
  for (let i = 0; i < full; i++) { const b = Math.abs(l[i]) + Math.abs(r[i]); l[i] += air.run(rng.gauss()).bp * (0.004 + b * 0.011); r[i] += air2.run(rng.gauss()).bp * (0.004 + b * 0.011); } // rosin, only while the bow pulls
  const body = low ? [[108, 2.4, 3], [205, 3, 4.5], [410, 2.4, 3], [690, 2, 2.5], [1500, 1, -3]] : [[282, 3, 3.5], [455, 4, 4.5], [720, 2, -2], [1080, 2, 2.6], [2500, 1.2, 2]];
  for (const a of [l, r]) { eq(a, sr, 'hp', low ? 48 : 170, 0.7); for (const [f, q, g] of body) eq(a, sr, 'peak', f, q, g); }
  const o = stereo(sr, 0); o.ch = [new Float32Array(n), new Float32Array(n)];
  [l, r].forEach((a, c) => { for (let i = 0; i < n; i++) { const t = i / x; o.ch[c][i] = i < x ? a[i] * Math.sin((Math.PI / 2) * t) + a[n + i] * Math.cos((Math.PI / 2) * t) : a[i]; } });
  return rms(o);
}

/** A glass bowl touched with a soft mallet: every mode is a pair that beats, one towards each ear. */
function glass(rng: Rng, sr: number, m: number): Clip {
  const f0 = midi(m), u = (m - 62) / 30, o = stereo(sr, 6.5 - 2.2 * u);
  for (const [r, a, tau] of [[1, 1, 2.3], [2.003, 0.1, 1.2], [2.74, 0.26, 1.1], [5.31, 0.1, 0.42], [8.6, 0.035, 0.16]]) {
    const f = f0 * r, split = rng.range(0.3, 1), t = tau * lerp(1, 0.55, u);
    if (f > sr * 0.44) continue;
    for (let c = 0; c < 2; c++) { const phase = (r * 7 + c * rng.range(0.2, 1.1)) % TAU; ping(o.ch[c], sr, 0.001, f - split / 2, t, a * (c ? 0.45 : 1), { attack: 0.006, phase }); ping(o.ch[c], sr, 0.001, f + split / 2, t, a * (c ? 1 : 0.45), { attack: 0.006, phase: phase + rng.range(-0.5, 0.5) }); }
  }
  puff(o, rng, 0, 0.016, 1900, 0.6, 0.12, 0, { attack: 0.004 });
  return peak(edges(o, 0.0005, 1.4), 0.6);
}
/** The same glass, stroked round its rim: no beginning, some breath. */
function halo(rng: Rng, sr: number, m: number): Clip {
  const n = 2 ** 18, T = n / sr, f0 = midi(m), o = stereo(sr, T), close = (f: number): number => Math.round(f * T) / T;
  for (const [r, a] of [[1, 1], [2, 0.2], [2.74, 0.05], [3, 0.09], [4, 0.03]]) for (let v = 0; v < 3; v++) {
    const f = close(f0 * r * 2 ** (rng.gauss() * 3 / 1200)), e = new Drift(n, sr, 0.09, 0.5, rng), pan = rng.range(-0.8, 0.8), gl = Math.cos((pan + 1) * Math.PI / 4) * a, gr = Math.sin((pan + 1) * Math.PI / 4) * a, w = (TAU * f) / sr, p = rng.next() * TAU;
    for (let i = 0; i < n; i++) { const s = Math.sin(w * i + p) * (0.5 + 0.28 * e.at(i)); o.ch[0][i] += s * gl; o.ch[1][i] += s * gr; }
  }
  const air = rms(spectral(n, sr, rng, (f) => bell(f, f0, 0.035) + 0.35 * bell(f, f0 * 2, 0.03), () => 0), 0.16);
  for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) o.ch[c][i] += air.ch[c][i];
  return rms(o);
}
function pluck(rng: Rng, sr: number, m: number): Clip {
  const f0 = midi(m), o = mono(sr, 1.9), a = o.ch[0];
  for (const [r, g, tau] of [[1, 1, 0.42], [2.01, 0.12, 0.2], [5.9, 0.2, 0.05], [9.6, 0.06, 0.022]]) if (f0 * r < sr * 0.44) ping(a, sr, 0.002, f0 * r, tau * (74 / m) ** 2, g, { attack: 0.0012, phase: rng.next() });
  ping(a, sr, 0.001, 196, 0.03, 0.16, { attack: 0.002 }); ping(a, sr, 0.001, 312, 0.02, 0.1, { attack: 0.002 }); puff(o, rng, 0, 0.009, 2400, 0.7, 0.2, 0, { attack: 0.001 });
  return peak(edges(o, 0.0005, 0.4), 0.7);
}

/* ---------- rooms ---------- */
/** A wooden hall of about 28 x 19 x 13 m. Mirrors for the first echoes, then diffuse sound that loses its highs first. */
function hall(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 4), n = o.ch[0].length, dim = [28, 19, 13], src = [8, 9.1, 1.4], ear = [17, 9.8, 2.1], P = 2 ** 19;
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) {
    const order = Math.abs(i) + Math.abs(j) + Math.abs(k);
    if (!order || order > 4) continue;
    const q = [i, j, k].map((v, a) => (v % 2 ? (v + 1) * dim[a] - src[a] : v * dim[a] + src[a]));
    for (let c = 0; c < 2; c++) {
      const d = Math.hypot(q[0] - ear[0], q[1] - ear[1] - (c ? 0.35 : -0.35), q[2] - ear[2]), t = Math.floor(((d - 9) / 343) * sr), side = clamp((q[1] - ear[1]) / d, -1, 1) * (c ? 1 : -1), g = (0.76 ** order * 7 * (1 + 0.45 * side)) / d;
      if (t < 1 || t > n - 12) continue;
      for (let s = 0; s < 9; s++) o.ch[c][t + s] += (g * [0.08, 0.2, 0.3, 0.2, 0.12, 0.06, 0.04, 0, 0][s] * 1.5) ; // walls are not mirrors
    }
  }
  for (const [f, t60, g] of [[90, 3.6, 0.5], [180, 3.7, 0.74], [360, 3.6, 0.95], [720, 3.4, 1], [1440, 2.9, 0.92], [2880, 2.2, 0.7], [5760, 1.35, 0.42], [11000, 0.7, 0.2]]) {
    const b = spectral(P, sr, rng, (x) => bell(x, f, 0.42), (x) => Math.exp(-x / 230)), k = 6.91 / t60;
    for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) { const t = i / sr; o.ch[c][i] += b.ch[c][i] * g * 0.02 * smooth(0.004, 0.075, t) * Math.exp(-k * t); }
  }
  return energy(edges(o, 0, 1));
}
/** Outdoors nothing comes back at once: slopes and tree lines answer later, one by one, dull and smeared. */
function valley(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 2.9), n = o.ch[0].length;
  for (let c = 0; c < 2; c++) {
    const a = o.ch[c];
    for (let i = 0; i < n; i++) { const t = i / sr; a[i] = rng.gauss() * 0.012 * smooth(0.01, 0.2, t) * Math.exp(-t / 0.42); }
    for (let e = 0; e < 13; e++) { const t = rng.range(0.16, 2.6), len = Math.floor(sr * rng.range(0.03, 0.14)), g = 0.05 * Math.exp(-t / 1.15) * rng.range(0.5, 1.2), b = new Float32Array(len); for (let i = 0; i < len; i++) b[i] = rng.gauss() * g * Math.sin((Math.PI * i) / len) ** 2; eq(b, sr, 'lp', 2600 * Math.exp(-t / 1.4) + 350, 0.6); for (let i = 0; i < len; i++) if (Math.floor(t * sr) + i < n) a[Math.floor(t * sr) + i] += b[i] * 2; }
    eq(a, sr, 'lp', 4200, 0.6); eq(a, sr, 'hp', 90, 0.6);
  }
  return energy(edges(o, 0, 0.8));
}
let PEDAL: Clip | null = null;
/** The other strings of the piano, free while the pedal is down, humming along with whatever is played. */
function pedal(rng: Rng, sr: number): Clip {
  const o = stereo(sr, 3), n = o.ch[0].length;
  for (let m = 33; m <= 88; m++) for (let k = 1; k <= 4; k++) {
    const f = midi(m) * k * Math.sqrt(1 + 3e-4 * k * k); if (f > 5200) continue;
    const tau = 1.25 * 2 ** (-(m - 48) / 30) / k ** 0.5, g = (1 / k) * BOARD(f) * rng.range(0.5, 1), r = Math.exp(-1 / (tau * sr)), w = (TAU * f * 2 ** (rng.gauss() * 1.6 / 1200)) / sr;
    const ph = rng.next() * TAU, side = rng.gauss() * 0.35, turn = clamp(rng.gauss() * 0.4, -0.8, 0.8); // both ears hear the same string, not two
    for (let c = 0; c < 2; c++) { let x = g * (1 + (c ? side : -side)) * Math.cos(ph + c * turn), y = g * (1 + (c ? side : -side)) * Math.sin(ph + c * turn); const cs = Math.cos(w) * r, sn = Math.sin(w) * r, a = o.ch[c]; for (let i = 0; i < n; i++) { a[i] += x; const nx = x * cs - y * sn; y = y * cs + x * sn; x = nx; } }
  }
  for (const a of o.ch) for (let i = 0; i < n; i++) a[i] *= smooth(0.002, 0.03, i / sr);
  return energy(edges(o, 0, 1));
}
function energy(c: Clip): Clip {
  let e = 0;
  for (const a of c.ch) for (let i = 0; i < a.length; i++) e += a[i] * a[i];
  const g = 1 / Math.sqrt(e / c.ch.length);
  for (const a of c.ch) for (let i = 0; i < a.length; i++) a[i] *= g;
  return c;
}

export const MUSIC: Recipes = { hall: [48000, hall], valley: [32000, valley] };
for (const m of PIANO) MUSIC[`piano.${m}`] = [32000, (r, sr) => piano(r, sr, m)];
for (const m of STRINGS) MUSIC[`strings.${m}`] = [32000, (r, sr) => strings(r, sr, m)];
for (const m of GLASS) MUSIC[`glass.${m}`] = [32000, (r, sr) => glass(r, sr, m)];
for (const m of HALO) MUSIC[`halo.${m}`] = [24000, (r, sr) => halo(r, sr, m)];
for (const m of PLUCK) MUSIC[`pluck.${m}`] = [32000, (r, sr) => pluck(r, sr, m)];
void drive;
