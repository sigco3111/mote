/**
 * The last stage: a true-peak limiter. Looks 5 ms ahead, estimates the peaks between samples (4x), and never lets one past the
 * ceiling. Runs in an AudioWorklet; where worklets are not allowed a stiff compressor stands in.
 */
const SRC = `
const LOOK = 240, TAPS = 12, DELAY = LOOK + 8, HOLD = LOOK + 16, RING = 512; // the gain is down before the peak leaves the delay
class MoteLimiter extends AudioWorkletProcessor {
  constructor(o) {
    super();
    this.ceil = o.processorOptions.ceil; this.rel = Math.exp(-1 / (0.16 * sampleRate)); this.fast = Math.exp(-1 / (0.045 * sampleRate));
    this.d = [new Float32Array(DELAY), new Float32Array(DELAY)]; this.h = [new Float32Array(TAPS * 2), new Float32Array(TAPS * 2)]; this.o = 0;
    this.w = 0; this.g = 1; this.slow = 1; this.want = new Float32Array(RING).fill(1); this.q = new Int32Array(RING); this.a = 0; this.b = 0; this.n = 0;
    this.box = new Float64Array(LOOK).fill(1); this.sum = LOOK;
    this.fir = [1, 2, 3].map((p) => { const c = new Float32Array(TAPS); let s = 0; for (let i = 0; i < TAPS; i++) { const x = i - TAPS / 2 + 1 - p / 4, w = 0.5 + 0.5 * Math.cos((Math.PI * x) / (TAPS / 2 + 0.5)); c[i] = (Math.abs(x) < 1e-6 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * w; s += c[i]; } for (let i = 0; i < TAPS; i++) c[i] /= s; return c; });
  }
  process(I, O) {
    const x = I[0], y = O[0]; if (!x || !x.length) return true;
    const L = x[0], R = x[1] || x[0], ceil = this.ceil, M = RING - 1;
    for (let i = 0; i < L.length; i++) {
      let p = 0;
      for (let c = 0; c < 2; c++) {
        const h = this.h[c], o = this.o; // written twice, so that the last twelve samples are always in one piece
        h[o] = h[o + TAPS] = c ? R[i] : L[i];
        const a = Math.abs(h[o + TAPS / 2]); if (a > p) p = a;
        if (a > ceil * 0.6) for (const f of this.fir) { let v = 0; for (let k = 0; k < TAPS; k++) v += f[k] * h[o + 1 + k]; v = Math.abs(v); if (v > p) p = v; }
      }
      this.o = (this.o + 1) % TAPS;
      const need = p > ceil ? ceil / p : 1, n = this.n++;
      this.want[n & M] = need; // smallest gain needed inside the window (monotonic queue)
      while (this.b > this.a && this.want[this.q[(this.b - 1) & M] & M] >= need) this.b--;
      this.q[this.b++ & M] = n;
      while (this.q[this.a & M] <= n - HOLD) this.a++;
      const m = this.want[this.q[this.a & M] & M];
      // release: quick after a single hit, slower while the pressure stays
      this.slow = Math.min(m, 1 - (1 - this.slow) * this.rel);
      this.g = Math.min(m, 1 - (1 - this.g) * (this.slow < 0.8 ? this.rel : this.fast));
      const j = n % LOOK; this.sum += this.g - this.box[j]; this.box[j] = this.g;
      const k = Math.min(1, this.sum / LOOK), w = this.w, l = this.d[0][w], r = this.d[1][w];
      this.d[0][w] = L[i]; this.d[1][w] = R[i]; this.w = (w + 1) % DELAY;
      y[0][i] = l * k; if (y[1]) y[1][i] = r * k;
    }
    return true;
  }
}
registerProcessor('mote-limiter', MoteLimiter);`;

export async function limiter(ctx: BaseAudioContext, ceilDb = -1.3): Promise<AudioNode> {
  for (const make of [(): string => URL.createObjectURL(new Blob([SRC], { type: 'text/javascript' })), (): string => 'data:text/javascript;charset=utf-8,' + encodeURIComponent(SRC)]) {
    try {
      const url = make();
      await ctx.audioWorklet.addModule(url);
      if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      return new AudioWorkletNode(ctx, 'mote-limiter', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { ceil: 10 ** (ceilDb / 20) } });
    } catch { /* next way */ }
  }
  const c = ctx.createDynamicsCompressor(), g = ctx.createGain();
  c.threshold.value = -4; c.knee.value = 1; c.ratio.value = 20; c.attack.value = 0.001; c.release.value = 0.14;
  g.gain.value = 0.72; // the native compressor adds make-up gain of its own
  c.connect(g);
  (c as AudioNode & { tail?: AudioNode }).tail = g;
  return c;
}
/** Where to connect the next node: the stand-in has two parts. */
export const tailOf = (n: AudioNode): AudioNode => (n as AudioNode & { tail?: AudioNode }).tail ?? n;
