/**
 * Sample-level sound kit. Everything the planet can sound like is computed once, at start, into buffers ("the bank") by the
 * recipes in bank/, on worker threads; the live engine only plays, filters and places them. No DOM, no Web Audio in here.
 * Loops are circular by construction (inverse FFT noise, wrapped grains), so they never click and need no crossfade.
 */
export interface Clip { sr: number; ch: Float32Array[] }

export const TAU = Math.PI * 2;
export const db = (x: number): number => 10 ** (x / 20);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x);
export const smooth = (a: number, b: number, x: number): number => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const midi = (m: number): number => 440 * 2 ** ((m - 69) / 12);

export class Rng {
  private spare = NaN;
  constructor(private s: number) {}
  next(): number {
    this.s = (this.s + 0x6d2b79f5) | 0;
    let t = Math.imul(this.s ^ (this.s >>> 15), 1 | this.s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number): number { return a + (b - a) * this.next(); }
  /** Even in octaves. */
  log(a: number, b: number): number { return a * (b / a) ** this.next(); }
  int(n: number): number { return Math.floor(this.next() * n); }
  pick<T>(a: readonly T[]): T { return a[this.int(a.length)]; }
  gauss(): number {
    if (!Number.isNaN(this.spare)) { const g = this.spare; this.spare = NaN; return g; }
    const r = Math.sqrt(-2 * Math.log(1 - this.next())), a = TAU * this.next();
    this.spare = r * Math.sin(a);
    return r * Math.cos(a);
  }
}

export const mono = (sr: number, s: number): Clip => ({ sr, ch: [new Float32Array(Math.ceil(sr * s))] });
export const stereo = (sr: number, s: number): Clip => ({ sr, ch: [new Float32Array(Math.ceil(sr * s)), new Float32Array(Math.ceil(sr * s))] });

/* ---------- levels ---------- */
export function peak(c: Clip, v = 0.9): Clip {
  let m = 0;
  for (const a of c.ch) for (let i = 0; i < a.length; i++) { const x = Math.abs(a[i]); if (x > m) m = x; }
  return gain(c, m > 0 ? v / m : 1);
}
export function rms(c: Clip, v = 0.1): Clip {
  let s = 0, n = 0;
  for (const a of c.ch) { for (let i = 0; i < a.length; i++) s += a[i] * a[i]; n += a.length; }
  return gain(c, s > 0 ? v / Math.sqrt(s / n) : 1);
}
export function gain(c: Clip, g: number): Clip {
  for (const a of c.ch) for (let i = 0; i < a.length; i++) a[i] *= g;
  return c;
}
/** Add src into dst at a sample offset. */
export function mix(dst: Float32Array, src: Float32Array, at = 0, g = 1): void {
  const n = Math.min(src.length, dst.length - at);
  for (let i = Math.max(0, -at); i < n; i++) dst[at + i] += src[i] * g;
}
/** Short cosine fades so one-shots start and end at zero. */
export function edges(c: Clip, inS: number, outS: number): Clip {
  for (const a of c.ch) {
    const i0 = Math.max(1, Math.floor(inS * c.sr)), i1 = Math.max(1, Math.floor(outS * c.sr)), n = a.length;
    for (let i = 0; i < i0 && i < n; i++) a[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / i0);
    for (let i = 0; i < i1 && i < n; i++) a[n - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / i1);
  }
  return c;
}
/** Smooth saturation: rounds peaks, adds the low harmonics that let small speakers suggest deep bass. */
export function drive(c: Clip, g: number, bias = 0): Clip {
  const k = Math.tanh(bias);
  for (const a of c.ch) for (let i = 0; i < a.length; i++) a[i] = Math.tanh(a[i] * g + bias) - k;
  return c;
}

/* ---------- Fourier ---------- */
const twiddles = new Map<number, [Float64Array, Float64Array]>();
export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  let tw = twiddles.get(n);
  if (!tw) {
    tw = [new Float64Array(n / 2), new Float64Array(n / 2)];
    for (let i = 0; i < n / 2; i++) { tw[0][i] = Math.cos((TAU * i) / n); tw[1][i] = -Math.sin((TAU * i) / n); }
    twiddles.set(n, tw);
  }
  const [c, s] = tw, sg = inverse ? -1 : 1;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const h = len >> 1, step = n / len;
    for (let i = 0; i < n; i += len) for (let k = 0, t = 0; k < h; k++, t += step) {
      const a = i + k, b = a + h, wr = c[t], wi = s[t] * sg, xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
      re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
const pow2 = (n: number): number => { let p = 1; while (p < n) p <<= 1; return p; };

export function convolve(x: Float32Array, h: Float32Array): Float32Array {
  const len = x.length + h.length - 1, n = pow2(len), re = new Float64Array(n), im = new Float64Array(n);
  re.set(x); im.set(h); // two real signals in one transform
  fft(re, im);
  const or = new Float64Array(n), oi = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const m = (n - k) & (n - 1), ar = (re[k] + re[m]) / 2, ai = (im[k] - im[m]) / 2, br = (im[k] + im[m]) / 2, bi = (re[m] - re[k]) / 2;
    or[k] = ar * br - ai * bi; oi[k] = ar * bi + ai * br;
  }
  fft(or, oi, true);
  const o = new Float32Array(len);
  for (let i = 0; i < len; i++) o[i] = or[i];
  return o;
}

/** Long signal through a room, in blocks; two blocks share one transform. Silence costs nothing. */
export function overlap(x: Float32Array, h: Float32Array): Float32Array {
  const n = pow2(h.length * 2), step = n - h.length, o = new Float32Array(x.length), hr = new Float64Array(n), hi = new Float64Array(n);
  hr.set(h);
  fft(hr, hi);
  for (let at = 0; at < x.length; at += step * 2) {
    const re = new Float64Array(n), im = new Float64Array(n), a = x.subarray(at, at + step), b = x.subarray(at + step, at + step * 2);
    re.set(a); im.set(b);
    if (!a.some((v) => Math.abs(v) > 1e-7) && !b.some((v) => Math.abs(v) > 1e-7)) continue;
    fft(re, im);
    for (let k = 0; k < n; k++) { const r = re[k], i = im[k]; re[k] = r * hr[k] - i * hi[k]; im[k] = r * hi[k] + i * hr[k]; } // h is real: both blocks stay apart
    fft(re, im, true);
    for (let i = 0; i < n; i++) { if (at + i < o.length) o[at + i] += re[i]; if (at + step + i < o.length) o[at + step + i] += im[i]; }
  }
  return o;
}

/** A bump on a log-frequency axis: centre Hz, half width in octaves. */
export const bell = (f: number, c: number, w: number): number => Math.exp(-0.5 * (Math.log2(f / c) / w) ** 2);

/** Seamless stereo noise with exactly the magnitude curve asked for. coh = how alike the two ears are at f (1 = mono). */
export function spectral(n: number, sr: number, rng: Rng, mag: (f: number) => number, coh: (f: number) => number = (f) => Math.exp(-f / 400)): Clip {
  const lr = new Float64Array(n), li = new Float64Array(n), h = n / 2;
  // Left goes into the real part, right into the imaginary part of one inverse transform.
  for (let k = 1; k < h; k++) {
    const f = (k * sr) / n, m = mag(f);
    if (m < 1e-7) continue;
    const c = clamp(coh(f), -1, 1), a = Math.sqrt((1 + c) / 2) * m, b = Math.sqrt((1 - c) / 2) * m;
    const ar = rng.gauss() * a, ai = rng.gauss() * a, br = rng.gauss() * b, bi = rng.gauss() * b;
    const Lr = ar + br, Li = ai + bi, Rr = ar - br, Ri = ai - bi;
    lr[k] = Lr - Ri; li[k] = Li + Rr;
    lr[n - k] = Lr + Ri; li[n - k] = Rr - Li;
  }
  fft(lr, li, true);
  const o: Clip = { sr, ch: [new Float32Array(n), new Float32Array(n)] };
  for (let i = 0; i < n; i++) { o.ch[0][i] = lr[i]; o.ch[1][i] = li[i]; }
  return rms(o, 1);
}

/** Smooth random curve that closes on itself: unit variance, content between lo and hi Hz. Read with at(). */
export class Drift {
  private v: Float32Array;
  private hop: number;
  constructor(n: number, sr: number, lo: number, hi: number, rng: Rng) {
    this.hop = Math.max(1, Math.floor(sr / (hi * 24)));
    const m = Math.ceil(n / this.hop), T = n / sr, k0 = Math.max(1, Math.round(lo * T)), k1 = Math.max(k0, Math.round(hi * T));
    this.v = new Float32Array(m + 1);
    this.hop = n / m;
    let e = 0;
    const step = Math.max(1, Math.floor((k1 - k0) / 60));
    for (let k = k0; k <= k1; k += step) {
      const a = rng.gauss() / Math.sqrt(k / k0), b = rng.gauss() / Math.sqrt(k / k0);
      e += (a * a + b * b) / 2;
      for (let i = 0; i <= m; i++) { const p = (TAU * k * i) / m; this.v[i] += a * Math.cos(p) + b * Math.sin(p); }
    }
    const g = 1 / Math.sqrt(e || 1);
    for (let i = 0; i <= m; i++) this.v[i] *= g;
  }
  at(i: number): number { const x = i / this.hop, j = Math.floor(x); return this.v[j] + (this.v[Math.min(j + 1, this.v.length - 1)] - this.v[j]) * (x - j); }
}

export interface Band { f: number; w: number; g: number; mod: number; lo: number; hi: number }
/** Natural noise is many bands that breathe on their own. mod = depth in dB of each band's slow swell (lo..hi Hz). */
export function breathing(n: number, sr: number, rng: Rng, bands: Band[], coh?: (f: number) => number): Clip {
  const o: Clip = { sr, ch: [new Float32Array(n), new Float32Array(n)] };
  for (const b of bands) {
    const c = spectral(n, sr, rng, (f) => bell(f, b.f, b.w), coh), dl = new Drift(n, sr, b.lo, b.hi, rng), dr = new Drift(n, sr, b.lo, b.hi, rng), g = db(b.g);
    for (let i = 0; i < n; i += 16) {
      const a = dl.at(i), z = a * 0.6 + dr.at(i) * 0.8, l = db(clamp(a, -2.4, 2.4) * b.mod) * g, r = db(clamp(z, -2.4, 2.4) * b.mod) * g;
      const a2 = dl.at(i + 16), z2 = a2 * 0.6 + dr.at(i + 16) * 0.8, l2 = db(clamp(a2, -2.4, 2.4) * b.mod) * g, r2 = db(clamp(z2, -2.4, 2.4) * b.mod) * g;
      for (let j = 0; j < 16 && i + j < n; j++) { const t = j / 16; o.ch[0][i + j] += c.ch[0][i + j] * (l + (l2 - l) * t); o.ch[1][i + j] += c.ch[1][i + j] * (r + (r2 - r) * t); }
    }
  }
  return o;
}

/* ---------- filters ---------- */
/** Zero-delay state variable filter; stays sane while its cutoff moves. */
export class Svf {
  private a = 0;
  private b = 0;
  private g = 0.1;
  private k = 1;
  lp = 0;
  bp = 0;
  hp = 0;
  set(f: number, q: number, sr: number): this { this.g = Math.tan(Math.PI * clamp(f / sr, 1e-5, 0.49)); this.k = 1 / q; return this; }
  run(x: number): this {
    const { g, k } = this, a1 = 1 / (1 + g * (g + k)), v3 = x - this.b, v1 = a1 * this.a + g * a1 * v3, v2 = this.b + g * a1 * this.a + g * g * a1 * v3;
    this.a = 2 * v1 - this.a; this.b = 2 * v2 - this.b;
    this.lp = v2; this.bp = v1 * k; this.hp = x - k * v1 - v2;
    return this;
  }
}
type Shape = 'lp' | 'hp' | 'bp' | 'peak' | 'low' | 'high';
/** Static RBJ biquad over a whole buffer. circular = run the loop twice so its seam is steady. */
export function eq(a: Float32Array, sr: number, type: Shape, f: number, q = 0.707, gDb = 0, circular = false): Float32Array {
  const w = TAU * clamp(f / sr, 1e-5, 0.495), c = Math.cos(w), s = Math.sin(w), al = s / (2 * q), A = 10 ** (gDb / 40), rA = 2 * Math.sqrt(A) * al;
  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
  if (type === 'lp') { b0 = b2 = (1 - c) / 2; b1 = 1 - c; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (type === 'hp') { b0 = b2 = (1 + c) / 2; b1 = -1 - c; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (type === 'bp') { b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (type === 'peak') { b0 = 1 + al * A; b1 = a1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a2 = 1 - al / A; }
  else if (type === 'low') { b0 = A * (A + 1 - (A - 1) * c + rA); b1 = 2 * A * (A - 1 - (A + 1) * c); b2 = A * (A + 1 - (A - 1) * c - rA); a0 = A + 1 + (A - 1) * c + rA; a1 = -2 * (A - 1 + (A + 1) * c); a2 = A + 1 + (A - 1) * c - rA; }
  else { b0 = A * (A + 1 + (A - 1) * c + rA); b1 = -2 * A * (A - 1 + (A + 1) * c); b2 = A * (A + 1 + (A - 1) * c - rA); a0 = A + 1 - (A - 1) * c + rA; a1 = 2 * (A - 1 - (A + 1) * c); a2 = A + 1 - (A - 1) * c - rA; }
  b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let pass = circular ? 0 : 1; pass < 2; pass++) for (let i = 0; i < a.length; i++) {
    const x = a[i]; let y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    if (y < 1e-15 && y > -1e-15) y = 0; // numbers next to zero cost a hundred times more than ordinary ones
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    if (pass) a[i] = y;
  }
  return a;
}
export function eqAll(c: Clip, type: Shape, f: number, q = 0.707, g = 0, circular = false): Clip { for (const a of c.ch) eq(a, c.sr, type, f, q, g, circular); return c; }

/* ---------- small sources ---------- */
/** Decaying sine written into a buffer (optionally wrapped). glide = relative pitch change per second. */
export function ping(out: Float32Array, sr: number, at: number, f: number, tau: number, amp: number, o: { phase?: number; attack?: number; glide?: number; wrap?: boolean; max?: number } = {}): void {
  const n = out.length, len = Math.min(Math.ceil(sr * Math.min(tau * 7, o.max ?? 99)), o.wrap ? n : 1e9), i0 = Math.floor(at * sr), at0 = Math.max(1, (o.attack ?? 0) * sr);
  const r = Math.exp(-1 / (tau * sr)), gl = (o.glide ?? 0) / sr;
  let e = amp, p = o.phase ?? 0;
  const w = (TAU * f) / sr;
  for (let j = 0; j < len; j++) {
    let i = i0 + j;
    if (i >= n) { if (!o.wrap) break; i -= n; }
    const v = e * Math.sin(p);
    out[i] += j < at0 ? v * (0.5 - 0.5 * Math.cos((Math.PI * j) / at0)) : v;
    e *= r; p += w * (1 + gl * j);
  }
}
/** A short puff of noise through a resonator: leaves, grit, spray, drops. */
export function puff(c: Clip, rng: Rng, at: number, dur: number, f: number, q: number, amp: number, pan: number, o: { attack?: number; f1?: number; wrap?: boolean; hp?: boolean } = {}): void {
  const { sr, ch } = c, n = ch[0].length, len = Math.floor(dur * sr), i0 = Math.floor(at * sr), atk = Math.max(1, (o.attack ?? dur * 0.12) * sr), flt = new Svf().set(f, q, sr);
  const l = amp * Math.cos((pan + 1) * Math.PI / 4), r = amp * Math.sin((pan + 1) * Math.PI / 4), k = 4.6 / len;
  for (let j = 0; j < len; j++) {
    let i = i0 + j;
    if (i >= n) { if (!o.wrap) break; i -= n; }
    if (o.f1 && (j & 31) === 0) flt.set(f * (o.f1 / f) ** (j / len), q, sr);
    const e = j < atk ? j / atk : Math.exp(-k * (j - atk)), y = flt.run(rng.next() * 2 - 1), v = (o.hp ? y.hp : y.bp) * e;
    ch[0][i] += v * l;
    if (ch[1]) ch[1][i] += v * r;
  }
}
/**
 * Hard things touching. A pure decaying sine always sounds like a bubble; a stone has dozens of crowded modes that die within a
 * few cycles, on top of a click. hard 0 = clod of earth, 1 = flint.
 */
export function clack(c: Clip, rng: Rng, at: number, lo: number, hi: number, hard: number, amp: number, pan = 0, wrap = false): void {
  const l = Math.cos((pan + 1) * Math.PI / 4), r = Math.sin((pan + 1) * Math.PI / 4), n = 13;
  for (let i = 0; i < n; i++) {
    const f = rng.log(lo, hi), tau = (lerp(1.6, 7, hard) * rng.range(0.6, 1.5)) / (Math.PI * f), a = (amp * rng.range(0.4, 1)) / Math.sqrt(n), phase = rng.next() * TAU, o = { wrap, phase, attack: 0.0002 };
    ping(c.ch[0], c.sr, at, f, tau, a * l, o);
    if (c.ch[1]) ping(c.ch[1], c.sr, at, f, tau, a * r, o);
  }
  puff(c, rng, at, lerp(0.012, 0.004, hard), Math.sqrt(lo * hi) * 1.3, 0.5, amp * 0.8, pan, { attack: 0.0002, wrap });
}
/**
 * Many small breakages: snow, gravel, dry grass, falling earth. One stream of noise whose loudness jumps at random moments and
 * dies away in between, then one broad filter: crunchy, never pitched. density = breakages per second, heavy = how rare big ones are.
 */
export function crunch(c: Clip, rng: Rng, o: { at?: number; dur: number; env(t: number): number; density: number; decay: number; heavy?: number; f(t: number): number; q?: number; gain?: number; pan?: number; wide?: number; wrap?: boolean; hp?: number; lp?: number }): void {
  const { sr, ch } = c, n = ch[0].length, i0 = Math.floor((o.at ?? 0) * sr), join = o.wrap && o.dur * sr >= n - 1 ? Math.floor(0.03 * sr) : 0, len = join ? n + join : Math.floor(o.dur * sr), heavy = o.heavy ?? 2, pan = o.pan ?? 0, wide = o.wide ?? 0.5, k = Math.exp(-1 / (o.decay * sr)), p = o.density / sr, seed = rng.int(2 ** 30);
  for (let e = 0; e < ch.length; e++) {
    const g = (o.gain ?? 1) * (ch.length === 1 ? 1 : e ? Math.sin((pan + 1) * Math.PI / 4) * 1.41 : Math.cos((pan + 1) * Math.PI / 4) * 1.41), flt = new Svf(), top = new Svf().set(o.hp ?? 60, 0.6, sr), roof = new Svf().set(o.lp ?? 1e5, 0.55, sr), src = new Rng(seed), side = new Rng(rng.int(2 ** 30));
    let a = 0, target = 0, env = 0;
    for (let i = 0; i < len; i++) {
      if ((i & 31) === 0) { const t = i / sr; env = Math.max(0, o.env(t)); flt.set(clamp(o.f(t), 40, sr * 0.45), o.q ?? 0.45, sr); }
      // both ears share most of the breakages; the rest belongs to one side
      if (src.next() < p * (1 - wide)) target = Math.max(target, src.next() ** heavy); else if (side.next() < p * wide) target = Math.max(target, side.next() ** heavy);
      a += (target - a) * 0.35; target *= k; if (target < a) a *= k; if (a < 1e-7) a = 0; if (target < 1e-7) target = 0;
      const x = (side.next() * 2 - 1) * a * env, z = top.run(flt.run(x).bp).hp, y = o.lp ? roof.run(z).lp : z;
      let j = i0 + i; if (j >= n) { if (!o.wrap) break; j %= n; }
      const seam = !join ? 1 : i < join ? Math.sin((Math.PI / 2) * (i / join)) : i >= n ? Math.cos((Math.PI / 2) * ((i - n) / join)) : 1; // a full loop overlaps its own beginning
      ch[e][j] += y * g * seam;
    }
  }
}
/** White noise through a moving filter with a hand-drawn envelope. Curves are functions of seconds. Independent per ear, ear 2 later by `lag`. */
export function sweep(c: Clip, rng: Rng, o: { at?: number; dur: number; env(t: number): number; f(t: number): number; q?: number; type?: 'lp' | 'bp' | 'hp'; gain?: number; lag?: number; width?: number; tilt?: number }): void {
  const { sr, ch } = c, i0 = Math.floor((o.at ?? 0) * sr), len = Math.floor(o.dur * sr), type = o.type ?? 'bp', q = o.q ?? 0.8, width = o.width ?? 1, mid = new Float32Array(len);
  for (let i = 0; i < len; i++) mid[i] = rng.next() * 2 - 1;
  for (let e = 0; e < ch.length; e++) {
    const flt = new Svf(), two = new Svf(), lag = Math.max(0, (o.lag ?? 0) * (e ? 1 : -1));
    let a = 0, da = 0, b = 0;
    for (let i = 0; i < len && i0 + i < ch[e].length; i++) {
      if ((i & 31) === 0) {
        const t = i / sr - lag, f = clamp(o.f(Math.max(0, t)), 20, sr * 0.45), a1 = t < 0 ? 0 : Math.max(0, o.env(t));
        flt.set(f, q, sr); two.set(f * 1.6, 0.6, sr);
        da = (a1 - a) / 32;
      }
      a += da;
      let x = mid[i] * (1 - width) + (rng.next() * 2 - 1) * width;
      if (o.tilt) { b += (x - b) * o.tilt; x = b * (1 / Math.sqrt(o.tilt)); } // towards brown
      const y = flt.run(x), v = type === 'lp' ? two.run(y.lp).lp : type === 'hp' ? y.hp : y.bp;
      ch[e][i0 + i] += v * a * (o.gain ?? 1);
    }
  }
}
/** Attack, hold, release as a function of seconds (cosine in, exponential out). */
export const ahr = (a: number, h: number, r: number) => (t: number): number => (t < 0 ? 0 : t < a ? 0.5 - 0.5 * Math.cos((Math.PI * t) / a) : t < a + h ? 1 : Math.exp((-(t - a - h) * 4.6) / r));

/** Nonlinear propagation: crests run faster than troughs, so loud noise steepens into tiny shocks. That is the crackle of rockets. */
export function steepen(a: Float32Array, amount: number, circular = true): Float32Array {
  const n = a.length, o = new Float32Array(n);
  const src = (i: number): number => a[circular ? ((i % n) + n) % n : clamp(i, 0, n - 1)], at = (i: number): number => i - amount * src(i), run = Math.ceil(amount * 6) + 2;
  // Arrival time of source sample i is at(i); walk the sources monotonically (equal-area is approximated by keeping the front).
  let j = 0, t0 = at(-run), v0 = src(-run);
  for (let i = 1 - run; i < n + run && j < n; i++) {
    const t1 = at(i), v1 = src(i);
    if (t1 <= t0) { v0 = v1; continue; } // overtaken: a shock
    while (j < n && j <= t1) { const u = (j - t0) / (t1 - t0); if (u >= 0) o[j] = v0 + (v1 - v0) * u; j++; }
    t0 = t1; v0 = v1;
  }
  return o;
}
