/**
 * The mixer. Fed once a frame with what the ears notice (numbers) and what happened (events), it plays, filters and places the
 * bank. It never looks at the clock of the page, only at the time it is given, so the same code runs live and offline.
 *
 *   amb  (weather, plants, animals) \
 *   fx   (powers, thunder, people)   > world -> air -> water -\
 *   body (boots, breath, jet, tools) ------------------------- > glue -> limiter -> out
 *   score (music) ------------------------------------------- /
 */
import { Rng, clamp, db, lerp, midi, smooth } from './dsp';
import { CHOIR } from './bank/crowd';
import { REWIND } from './bank/gifts';
import type { Ears, Heard, Place } from './ears';
import type { Library } from './library';
import { limiter, tailOf } from './limiter';
import { Score } from './score';

export type Data = Record<string, number | string | boolean>;
export type Happening = [name: string, data: Data];

/** A bed: one loop played twice at slightly different speeds, one copy towards each side, so it never repeats audibly and gusts can cross. */
class Bed {
  private v: Array<{ s: AudioBufferSourceNode; g: GainNode; p: StereoPannerNode }> | null = null;
  private lp: BiquadFilterNode;
  private quiet = 0;
  private was = [0, 0, 0, 0, 0, 0];
  constructor(private e: Engine, private name: string, to: AudioNode, private o: { spread?: number; single?: boolean; send?: number; second?: string; hall?: number } = {}) {
    this.lp = e.ctx.createBiquadFilter();
    this.lp.type = 'lowpass'; this.lp.Q.value = 0.3; this.lp.frequency.value = 18000;
    this.lp.connect(to);
    for (const [k, to] of [[o.send, e.valley], [o.hall, e.score?.wet]] as const) if (k && to) { const s = e.ctx.createGain(); s.gain.value = k; this.lp.connect(s).connect(to); }
  }
  set(t: number, a: number, o: { b?: number; pan?: number; cut?: number; rate?: number; tau?: number } = {}): void {
    const b = o.b ?? a, pan = clamp(o.pan ?? 0, -1, 1), cut = clamp(o.cut ?? 18000, 40, 18000), rate = o.rate ?? 1, tau = o.tau ?? 0.09;
    if (!this.v) {
      if (Math.max(a, b) < 2e-4) return;
      const buf = this.e.lib.get(this.name), buf2 = this.o.second ? this.e.lib.get(this.o.second) ?? buf : buf;
      if (!buf || !buf2) return;
      this.v = (this.o.single ? [0] : [0, 1]).map((i) => {
        const c = this.e.ctx, s = c.createBufferSource(), g = c.createGain(), p = c.createStereoPanner();
        s.buffer = i ? buf2 : buf; s.loop = true; s.playbackRate.value = rate * (i ? 0.931 : 1); g.gain.value = 0;
        s.connect(g).connect(p).connect(this.lp);
        s.start(t, this.e.rng.next() * buf.duration * 0.98);
        return { s, g, p };
      });
      this.was = [-1, -1, 9, 0, 0, 0];
    }
    if (Math.max(a, b) < 1e-4) { if ((this.quiet += 1) > 400) { for (const x of this.v) { x.s.stop(t); x.s.disconnect(); x.g.disconnect(); x.p.disconnect(); } this.v = null; this.quiet = 0; return; } } else this.quiet = 0;
    const k = this.o.single ? 1 : 0.72, w = this.was, spread = this.o.single ? 0 : (this.o.spread ?? 0.5) * (1 - Math.abs(pan) * 0.7);
    if (Math.abs(a - w[0]) > 1e-4 + w[0] * 0.012) { this.v[0].g.gain.setTargetAtTime(a * k, t, tau); w[0] = a; }
    if (this.v[1] && Math.abs(b - w[1]) > 1e-4 + w[1] * 0.012) { this.v[1].g.gain.setTargetAtTime(b * k, t, tau); w[1] = b; }
    if (Math.abs(pan - w[2]) > 0.012) { this.v.forEach((x, i) => x.p.pan.setTargetAtTime(clamp(pan + (i ? spread : -spread), -1, 1), t, 0.07)); w[2] = pan; }
    if (Math.abs(cut - w[3]) > w[3] * 0.015) { this.lp.frequency.setTargetAtTime(cut, t, tau); w[3] = cut; }
    if (Math.abs(rate - w[4]) > 0.002) { this.v.forEach((x, i) => x.s.playbackRate.setTargetAtTime(rate * (i ? 0.931 : 1), t, tau)); w[4] = rate; }
  }
}

export const MUSIC = db(-8);
const NATURE = db(8);
export const ROOM = { hall: 0.62, valley: 0.5 };
/** Convolvers insist on the context's own sample rate. */
export function fit(b: AudioBuffer, sr: number): AudioBuffer {
  if (b.sampleRate === sr) return b;
  const k = b.sampleRate / sr, n = Math.floor(b.length / k), o = new AudioBuffer({ numberOfChannels: b.numberOfChannels, length: n, sampleRate: sr }), g = Math.sqrt(k);
  for (let c = 0; c < b.numberOfChannels; c++) { const a = b.getChannelData(c), d = o.getChannelData(c); for (let i = 0; i < n; i++) { const x = i * k, j = Math.floor(x); d[i] = (a[j] + ((a[j + 1] ?? 0) - a[j]) * (x - j)) * g; } }
  return o;
}
/** Glue compressor and limiter: the same last stage live and in a film. */
export async function finish(c: BaseAudioContext, from: AudioNode, to: AudioNode): Promise<void> {
  const l = await limiter(c), glue = c.createDynamicsCompressor(), trim = c.createGain();
  trim.gain.value = db(0.6);
  glue.threshold.value = -20; glue.knee.value = 16; glue.ratio.value = 1.9; glue.attack.value = 0.028; glue.release.value = 0.32;
  from.connect(glue).connect(trim).connect(l);
  tailOf(l).connect(to);
}
interface Singer { kind: string; pan: number; far: number; rate: number; next: number; left: number }

/** Nobody is afraid of these. */
const KIND = /^(life|mend|feast)$/;
/** The clocks of src/powers/mend.ts and feast.ts, s: the breath before time turns; its rim is back in the middle; first and last rocket. */
const HUSH = 0.7, SHUT = 6.4, ROCKETS = [3.1, 14.6];

export class Engine {
  readonly rng = new Rng(4711);
  readonly valley: GainNode;
  readonly score: Score;
  readonly out: GainNode;
  private amb: GainNode;
  private dull: BiquadFilterNode;
  private fx: GainNode;
  private rig: GainNode; // the beds of the powers: whatever lasts makes room for whatever hits
  private world: GainNode;
  private air: BiquadFilterNode;
  private water: BiquadFilterNode;
  private body: GainNode;
  private suit: BiquadFilterNode;
  private ui: GainNode;
  private pre: GainNode;
  private musicLp: BiquadFilterNode;
  private musicGain: GainNode;
  private gate: GainNode;
  readonly hallGate: GainNode;
  private twin: { world: AudioParam; air: AudioParam; water: AudioParam };
  private beds = new Map<string, Bed>();
  private knobs = new Map<string, number>();
  private takes = new Map<string, number>();
  private x: Ears | null = null;
  private foot = 1;
  private flock: Singer[] = [];
  private nextGull = 0;
  private nextWhale = 0;
  private nextBreath = 0;
  private nextWave = 0;
  private nextFrog = 0;
  private nextStroke = 0;
  private nextBreak = 0;
  private nextRocket = 0;
  private sent = -1e9; // the wall of water left the horizon
  private slow = -1e9; // time runs slowly until then
  private loud = 0; // how much of the ear the powers take, 0..1
  private gripped = false; // the hole has hold of something
  private mouths = new Map<string, number>(); // when the crowd may call out again
  private nextBell = 0;
  private scare = 0; // animals are silent until then
  private hit = -1e9;
  private hush = -1e9;
  private gapWas = 1e9;
  private jetting = false;
  private dunk = false;
  private lastFlash = -1e9;
  now = 0;
  /** Resolves when the limiter is in place; before that nothing reaches the output. */
  readonly ready: Promise<void>;

  /** stems: no convolvers, no limiter; 8 channels out: dry L R, hall send L R, valley send L R, hall gate, valley gate. */
  constructor(readonly ctx: BaseAudioContext, readonly lib: Library, stems = false) {
    const c = ctx, G = (v = 1): GainNode => { const g = c.createGain(); g.gain.value = v; return g; }, LP = (f = 20000): BiquadFilterNode => { const b = c.createBiquadFilter(); b.type = 'lowpass'; b.frequency.value = f; b.Q.value = 0.5; return b; };
    this.amb = G(); this.fx = G(); this.rig = G(); this.world = G(0); this.air = LP(); this.water = LP(); this.body = G(); this.suit = LP(); this.ui = G(); this.pre = G(); this.out = G(); this.valley = G(); this.musicLp = LP(); this.musicGain = G(MUSIC); this.gate = G(); this.hallGate = G(MUSIC);
    this.dull = LP(); this.amb.connect(this.dull).connect(this.world); this.fx.connect(this.world); this.rig.connect(this.world);
    this.world.connect(this.air).connect(this.water).connect(this.pre);
    this.body.connect(this.suit).connect(this.pre);
    this.ui.connect(this.pre);
    this.score = new Score(this);
    this.score.dry.connect(this.musicLp).connect(this.musicGain).connect(this.pre);
    // what goes to the valley has already been through the air and the water
    const out = G(), airV = LP(), waterV = LP();
    this.valley.connect(out).connect(airV).connect(waterV);
    this.twin = { world: out.gain, air: airV.frequency, water: waterV.frequency };
    out.gain.value = 0;
    if (stems) {
      const m = c.createChannelMerger(8), put = (n: AudioNode, at: number): void => { const s = c.createChannelSplitter(2), u = G(); u.channelCount = 2; u.channelCountMode = 'explicit'; n.connect(u).connect(s); s.connect(m, 0, at); s.connect(m, 1, at + 1); };
      put(this.pre, 0); put(this.score.wet, 2); put(waterV, 4);
      for (const [g, at] of [[this.hallGate, 6], [this.gate, 7]] as const) { const one = c.createConstantSource(); one.start(); one.connect(g).connect(m, 0, at); }
      m.connect(this.out);
      this.out.channelCount = 8; this.out.channelCountMode = 'explicit'; this.out.channelInterpretation = 'discrete';
      this.ready = Promise.resolve();
      return;
    }
    const room = (name: string, from: AudioNode, gate: AudioNode, g: number): void => {
      const v = c.createConvolver(), r = G(g);
      v.normalize = false;
      from.connect(v); v.connect(r).connect(gate).connect(this.pre);
      lib.when(name, (b) => { v.buffer = fit(b, c.sampleRate); });
    };
    room('valley', waterV, this.gate, ROOM.valley);
    room('hall', this.score.wet, this.hallGate, ROOM.hall);
    this.ready = finish(c, this.pre, this.out);
  }

  /* ---------- players ---------- */
  private take(base: string): string {
    const n = Math.max(1, this.lib.takes(base)), last = this.takes.get(base) ?? -1;
    let i = this.rng.int(n);
    if (i === last) i = (i + 1 + this.rng.int(Math.max(1, n - 1))) % n;
    this.takes.set(base, i);
    return `${base}.${i}`;
  }
  shot(name: string, t: number, o: { gain?: number; pan?: number; rate?: number; cut?: number; to?: AudioNode; valley?: number; hall?: number; offset?: number; fade?: number } = {}): void {
    const buf = this.lib.get(name);
    if (!buf || (o.gain ?? 1) < 1e-4) return;
    const c = this.ctx, s = c.createBufferSource(), g = c.createGain(), lp = c.createBiquadFilter(), p = c.createStereoPanner(), at = Math.max(t, c.currentTime);
    s.buffer = buf; s.playbackRate.value = o.rate ?? 1; p.pan.value = clamp(o.pan ?? 0, -1, 1);
    lp.type = 'lowpass'; lp.Q.value = 0.3; lp.frequency.value = clamp(o.cut ?? 20000, 60, 20000);
    if (o.fade) { g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(o.gain ?? 1, at + o.fade); } else g.gain.value = o.gain ?? 1;
    s.connect(lp).connect(g).connect(p).connect(o.to ?? this.fx);
    let v: GainNode | null = null, h: GainNode | null = null;
    if (o.valley) { v = c.createGain(); v.gain.value = o.valley; g.connect(v).connect(this.valley); }
    if (o.hall) { h = c.createGain(); h.gain.value = o.hall; g.connect(h).connect(this.score.wet); }
    s.start(at, o.offset ?? 0);
    this.live.add(g);
    s.onended = () => { this.live.delete(g); s.disconnect(); lp.disconnect(); g.disconnect(); p.disconnect(); v?.disconnect(); h?.disconnect(); };
  }
  /** How big each power was when it was made: twice the size speaks deeper and heavier, half of it lighter and quicker. */
  private made = new Map<string, number>();
  private deep(tool: string): number { return clamp((this.made.get(tool) ?? 1) ** -0.32, 0.78, 1.26); }
  private bulk(tool: string): number { return clamp((this.made.get(tool) ?? 1) ** 0.42, 0.72, 1.34); }
  private already = false; // it has just happened: no waiting for the sound to arrive
  private live = new Set<GainNode>();
  private cutAt = -1e9;
  /** A cut in a film: what still rings from the last place lets go within a third of a second, the new place opens a little later. */
  private cut(t: number, x: Ears): void {
    const tail = t - this.hit < 14 ? 0.62 : 0.3; // a great explosion is not switched off: it rolls on under the next picture for two seconds
    for (const g of this.live) { g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(0, t, tail); }
    for (const g of [this.fx.gain, this.gate.gain]) { g.cancelScheduledValues(t); g.setTargetAtTime(1, t, 0.03); }
    this.cutAt = t; this.hit = Math.min(this.hit, t - 7); this.hush = Math.min(this.hush, t); this.slow = Math.min(this.slow, t); // nobody's ears ring from the last shot
    this.score.cut(t, x.om.some((o) => !KIND.test(o.k) && o.ph < 2));
  }
  private bed(name: string, to: AudioNode = this.amb, o: ConstructorParameters<typeof Bed>[3] = {}, key = name): Bed {
    let b = this.beds.get(key);
    if (!b) this.beds.set(key, (b = new Bed(this, name, to, o)));
    return b;
  }
  private turn(key: string, p: AudioParam, v: number, t: number, tau = 0.08): void {
    const w = this.knobs.get(key);
    if (w !== undefined && Math.abs(v - w) <= 1e-4 + Math.abs(w) * 0.008) return;
    this.knobs.set(key, v);
    p.setTargetAtTime(v, t, tau);
  }

  /* ---------- once a frame ---------- */
  frame(t: number, x: Ears, happened: Happening[]): void {
    this.now = t;
    this.x = x;
    for (const [n, d] of happened) this.event(n, d, t, x);
    this.places(t, x);
    this.nature(t, x);
    this.animals(t, x);
    this.self(t, x);
    this.sky(t, x);
    this.powers(t, x);
    this.score.tick(t, x);
  }

  /** Gusts: slow swells that arrive on one side first. */
  private gust(t: number): number {
    const s = 0.5 + 0.24 * Math.sin(t * 0.23 + 1) + 0.17 * Math.sin(t * 0.57 + 2.2) + 0.12 * Math.sin(t * 1.27 + 0.4) + 0.07 * Math.sin(t * 2.9 + 1.7);
    return clamp(s, 0.05, 1.1);
  }

  private places(t: number, x: Ears): void {
    const deaf = t - this.hit < 0 ? 0 : smooth(0, 7, t - this.hit), under = x.under > 0.05;
    this.turn('world', this.world.gain, x.air < 0.02 ? 0 : x.air ** 1.15 * (1 - 0.45 * Math.exp((this.cutAt - t) / 0.45)), t, 0.1);
    this.turn('airV', this.twin.world, x.air < 0.02 ? 0 : x.air ** 1.15, t, 0.1);
    for (const [k, p] of [['air', this.air.frequency], ['airW', this.twin.air]] as const) this.turn(k, p, 150 + 19850 * x.air ** 2.1, t, 0.12);
    this.turn('dull', this.dull.frequency, Math.min(t < this.slow ? 900 : 20000, lerp(700, 20000, deaf ** 2)), t, 0.1);
    for (const [k, p] of [['water', this.water.frequency], ['waterV', this.twin.water]] as const) this.turn(k, p, under ? 430 : 20000, t, 0.035);
    this.turn('suit', this.suit.frequency, under ? 620 : lerp(330, 20000, smooth(0.02, 0.5, x.air)), t, 0.07);
    this.turn('amb', this.amb.gain, t < this.hush ? 0 : NATURE * lerp(0.18, 1, deaf) * (t - this.scare < 0 ? 0.75 : 1) * (1 - 0.6 * this.loud), t, t < this.hush ? 0.012 : 0.5);
    this.turn('rig', this.rig.gain, t < this.hush ? 0 : lerp(0.14, 1, smooth(0.2, 3, t - this.hit)), t, t < this.hush ? 0.012 : 0.12);
    this.turn('body', this.body.gain, 1 - 0.93 * smooth(0.03, 0.4, x.zoom), t, 0.12);
    this.turn('musicLp', this.musicLp.frequency, under ? 760 : 20000, t, 0.12);
    this.turn('music', this.musicGain.gain, MUSIC * (under ? 0.75 : 1) * (1 - 0.45 * this.loud), t, 0.3);
    if (under !== this.dunk) { this.dunk = under; this.shot('splash.0', t, { gain: 0.3, cut: under ? 700 : 5000, rate: under ? 0.8 : 1.15, to: this.body }); }
  }

  private nature(t: number, x: Ears): void {
    const u = this.gust(t), v = this.gust(t - 0.7), m = this.gust(t * 0.83 + 31), o2 = this.gust(t * 0.83 + 30.1), storm = x.storm[0], blow = 0.62 + 0.3 * storm + 0.35 * x.dust, near = 1 / (1 + (Math.max(0, x.alt - 2) / 30) ** 2);
    const W = (g: number, k: number): number => (g * blow) ** k;
    // the air itself
    const high = smooth(26, 90, x.alt), open = x.open;
    this.bed('wind.low', this.amb, { spread: 0.45 }).set(t, db(-13) * open * W(u, 1.4) + db(-15) * high, { b: db(-13) * open * W(v, 1.4) + db(-15) * high, tau: 0.3 });
    this.bed('wind.mid', this.amb, { spread: 0.7 }).set(t, db(-22) * open * W(m, 1.7) + db(-22) * high, { b: db(-22) * open * W(o2, 1.7) + db(-22) * high, cut: 5200, tau: 0.35 });
    const ridge = smooth(20, 40, x.high) * near;
    this.bed('wind.howl', this.amb, { spread: 0.6, send: 0.3 }).set(t, db(-27) * ridge * W(u, 2.4), { b: db(-27) * ridge * W(v, 2.4), rate: 0.86 + 0.24 * u, tau: 0.35 });
    // falling and flying through it
    const r = smooth(5, 170, x.rush);
    this.bed('rush', this.amb, { spread: 0.5 }).set(t, db(-4) * r ** 0.85, { cut: 1500 + 12000 * r, tau: 0.12 });
    // plants
    const [f, fp] = x.forest;
    this.bed('grass', this.amb, { spread: 0.75 }).set(t, db(-19) * x.meadow * W(u, 2.1), { b: db(-19) * x.meadow * W(v, 2.1), cut: 11000, tau: 0.16 });
    this.bed('leaves', this.amb, { spread: 0.6, send: 0.12 }).set(t, db(-15.5) * f ** 0.8 * (0.16 + W(u, 1.9)), { b: db(-15.5) * f ** 0.8 * (0.16 + W(v, 1.9)), pan: fp * 0.8, cut: 12000, tau: 0.18 });
    // water
    const [sea, sp] = x.sea, [bk, bp, bf] = x.brook, [sg, sgp] = x.surge;
    this.bed('surf', this.amb, { spread: 0.55 }).set(t, db(-15) * sea ** 0.75 + db(1) * sg ** 1.1 * 1.5, { pan: lerp(sp, sgp, clamp(sg * 3, 0, 1)) * 0.85, cut: 900 + 9000 * Math.max(sea, sg * 1.4), rate: 1 - 0.22 * clamp(sg * 2, 0, 1), tau: 0.3 });
    if (sea > 0.05 && t > this.nextWave && x.alt < 60) {
      const g = sea ** 0.7;
      this.shot(this.take('wave'), t, { gain: db(-14.5) * g * this.rng.range(0.6, 1.1), pan: clamp(sp * 0.9 + this.rng.range(-0.35, 0.35), -1, 1), rate: this.rng.range(0.86, 1.08), cut: 1600 + 12000 * sea, to: this.amb, fade: 0.2 });
      this.nextWave = t + this.rng.range(4.2, 8) + (this.rng.next() < 0.25 ? 4 : 0);
    }
    this.bed('brook.0', this.amb, { spread: 0.45, second: 'brook.1' }).set(t, db(-15.5) * bk ** 0.7, { pan: bp * 0.95, cut: lerp(1800, 12000, clamp(bk * 2.5, 0, 1)) * (bf < 0 ? 0.75 : 1) });
    this.bed('under', this.amb, { spread: 0.5 }).set(t, x.under > 0.05 ? db(-6) : 0, { tau: 0.15 });
    // fire, village
    const [fi, fip] = x.fire, [tw, twp] = x.town;
    this.bed('fire', this.amb, { spread: 0.4 }).set(t, db(-13) * clamp(fi * 2.4, 0, 1) ** 0.8, { pan: fip * 0.85, cut: 1500 + 11000 * clamp(fi * 3, 0, 1) });
    const awake = x.vit[1] * smooth(-0.45, 0, x.day);
    this.bed('town', this.amb, { spread: 0.35, send: 0.5 }).set(t, db(-24) * clamp(tw * 2.6, 0, 1) * awake, { pan: twp * 0.8, tau: 0.4 });
    if (tw * awake > 0.08 && t > this.nextBell) { if (this.nextBell > 0) this.shot('glass.62', t, { gain: db(-27) * clamp(tw * 3, 0, 1), rate: this.rng.pick([0.4454, 0.5, 0.5946]), pan: twp * 0.8, cut: 2400, valley: 0.4, to: this.amb }); this.nextBell = t + this.rng.range(24, 60); }
    // rain
    const [st, stp] = x.storm, here = smooth(0.35, 0.9, st) * near, wet = clamp(x.sea[0] * 1.6, 0, 1);
    this.bed('rain.far', this.amb, { spread: 0.7 }).set(t, db(-26) * st ** 1.2 * near, { pan: stp * (1 - here) * 0.7, cut: 1400 + 6000 * here, tau: 0.3 });
    this.bed('rain.near', this.amb, { spread: 0.25 }).set(t, db(-16) * here * (1 - wet * 0.7), { tau: 0.4 });
    this.bed('rain.sea', this.amb, { spread: 0.4 }).set(t, db(-20) * here * wet, { tau: 0.4 });
  }

  private animals(t: number, x: Ears): void {
    const calm = t > this.scare ? smooth(0, 14, t - this.scare) : 0, dry = 1 - smooth(0.15, 0.5, x.storm[0]), day = smooth(-0.12, 0.18, x.day), dawn = smooth(-0.14, 0.02, x.day) * (1 - smooth(0.12, 0.5, x.day)), near = 1 / (1 + (Math.max(0, x.alt - 3) / 34) ** 2);
    // a handful of individuals, each with its own tree, voice and habits
    if (this.flock.length === 0) for (let i = 0; i < 6; i++) this.flock.push(this.singer(t, x, i));
    this.flock.forEach((b, i) => {
      if (t < b.next) return;
      const wood = x.forest[0], home = b.kind === 'owl' ? wood * (1 - day) : /flute|hedge|two|dove/.test(b.kind) ? wood * day : Math.max(wood * 0.6, x.meadow * 0.5) * day, g = clamp(home * 2.4, 0, 1) * calm * dry * near * (1 - x.dust);
      if (g > 0.04 && this.rng.next() < 0.35 + 0.65 * g) this.shot(this.take(b.kind), t, { gain: db(b.kind === 'dove' || b.kind === 'owl' ? -26 : -30) * g ** 0.6 * lerp(1, 0.35, b.far) * (1 + 0.5 * dawn), pan: b.pan, rate: b.rate, cut: lerp(8000, 3000, b.far), valley: 0.25 + 0.5 * b.far, to: this.amb });
      if (--b.left > 0) b.next = t + this.rng.range(2.6, 5.2);
      else if (this.rng.next() < 0.4) this.flock[i] = this.singer(t + this.rng.range(3, 12), x, i);
      else { b.left = 1 + this.rng.int(4); b.next = t + this.rng.range(11, 34) * lerp(1, 0.45, dawn); }
    });
    if (t > this.nextGull) { const g = clamp(x.sea[0] * 2, 0, 1) * day * calm * dry * near; if (g > 0.05 && this.nextGull > 0) this.shot(this.take('gull'), t, { gain: db(-31) * g, pan: this.rng.range(-0.9, 0.9), rate: this.rng.range(0.9, 1.12), cut: this.rng.range(2200, 4200), valley: 0.7, to: this.amb }); this.nextGull = t + this.rng.range(5, 17); }
    // night
    const dark = (1 - smooth(-0.2, 0.02, x.day)) * calm * dry * near * (1 - x.snow), green = clamp(x.meadow * 1.5 + x.forest[0] * 0.8, 0, 1);
    for (let i = 0; i < 5; i++) this.bed(`cricket.${i}`, this.amb, { single: true }).set(t, db(i === 3 ? -38 : -31 + (i % 3)) * dark * green, { pan: [-0.75, 0.6, 0.15, -0.3, 0.9][i], cut: [9000, 12000, 6000, 7000, 5200][i], tau: 0.8 });
    if (t > this.nextFrog) { const g = dark * clamp(x.brook[0] * 2 + x.sea[0] * 0.5, 0, 1); if (g > 0.05) this.shot(this.take('frog'), t, { gain: db(-24) * g, pan: clamp(x.brook[1] + this.rng.range(-0.6, 0.6), -1, 1), rate: this.rng.range(0.92, 1.08), cut: 5200, valley: 0.15, to: this.amb }); this.nextFrog = t + this.rng.range(0.7, 5); }
    if (t > this.nextWhale) { if (this.nextWhale > 0 && x.under > 0.4) this.shot(this.take('whale'), t, { gain: db(-9), pan: this.rng.range(-0.7, 0.7), rate: this.rng.range(0.85, 1.1), to: this.amb }); this.nextWhale = t + this.rng.range(11, 30); }
  }
  private singer(t: number, x: Ears, i: number): Singer {
    const kind = i === 0 ? 'owl' : this.rng.pick(['bird.flute', 'bird.flute', 'bird.hedge', 'bird.hedge', 'bird.two', 'bird.trill', 'bird.thin', 'bird.thin', 'bird.dove'].filter((k) => !this.flock.some((b) => b.kind === k && k !== 'bird.flute')));
    return { kind, pan: clamp((x.forest[1] || 0) * 0.5 + this.rng.range(-0.95, 0.95), -1, 1), far: this.rng.next(), rate: this.rng.range(0.92, 1.09), next: t + this.rng.range(0.4, 9), left: 1 + this.rng.int(4) };
  }

  private self(t: number, x: Ears): void {
    // breath: the only thing left out there
    const lone = 1 - smooth(0.04, 0.4, x.air), work = clamp(x.speed / 12, 0, 1);
    if (t > this.nextBreath) { if (lone > 0.1 && x.calm) { this.shot(this.take('breath'), t, { gain: db(-24) * lone, cut: 3200, rate: 1 + work * 0.15, to: this.ui }); this.nextBreath = t + this.rng.range(4.5, 5.6); } else this.nextBreath = t + 0.5; }
    // jet
    if (x.fly !== this.jetting) { this.jetting = x.fly; this.shot(x.fly ? 'jet.on' : 'jet.off', t, { gain: db(x.fly ? -10 : -13), to: this.body, valley: 0.06 }); }
    this.bed('jet', this.body, { spread: 0.3 }).set(t, x.fly ? db(-10) : 0, { rate: 0.92 + clamp(x.climb / 70, -0.08, 0.22), cut: 7500, tau: x.fly ? 0.05 : 0.09 });
    // swimming
    if (x.swim && x.speed > 0.7 && t > this.nextStroke) { this.shot(this.take('stroke'), t, { gain: db(-15) * clamp(0.5 + x.speed / 8, 0, 1), pan: (this.foot = -this.foot) * 0.22, rate: this.rng.range(0.92, 1.1), to: this.body }); this.nextStroke = t + lerp(1.15, 0.72, clamp(x.speed / 6, 0, 1)); }
    // tools: heavy ones shake the listener's bones, so a trace remains even from orbit
    const on = (n: string): boolean => x.using && x.tool === n, [lv, pn] = x.toolAt, g = 0.2 + 0.8 * lv;
    this.bed('raise', this.body, { spread: 0.3 }).set(t, on('raise') ? db(-6.5) * g : 0, { pan: pn * 0.5, cut: 700 + 9000 * lv, tau: on('raise') ? 0.12 : 0.3, rate: 0.92 });
    this.bed('dig', this.body, { spread: 0.3 }).set(t, on('dig') ? db(-7) * g : 0, { pan: pn * 0.5, cut: 900 + 11000 * lv, tau: on('dig') ? 0.03 : 0.12 });
    this.bed('halo.50', this.body, { spread: 0.6 }, 'hum').set(t, on('raise') ? db(-21) : 0, { rate: 0.5, cut: 1400, tau: 0.6 });
  }

  private sky(t: number, x: Ears): void {
    // the one that is coming: far mumble, then the sky tears
    const m = x.met;
    if (m) {
      const [d, v, pan, front] = m, doppler = clamp(1 + v / 420, 0.62, 1.72), a = clamp((150 / (d + 60)) ** 1.5, 0, 1.15);
      this.bed('meteor', this.rig, { single: true, send: 0.35 }).set(t, db(11) * a * this.bulk('meteor'), { pan: pan * 0.8, rate: 0.72 * doppler * this.deep('meteor'), cut: (260 + 15000 * clamp(120 / (d + 20), 0, 1) ** 1.6) * (front < 0 ? 0.8 : 1), tau: 0.05 });
      this.scare = Math.max(this.scare, t + 26);
    } else this.bed('meteor', this.rig, { single: true, send: 0.35 }).set(t, 0, { tau: 0.012 });
    // the front of the shock reaches the listener
    const gap = x.gap, speed = this.gapWas < 1e8 && gap < 1e8 ? Math.max(20, (gap - this.gapWas) * 60) : 80;
    if (gap < 1e8 && gap > -speed * 0.36 && gap < 30 && !this.passed) { this.passed = true; this.shot('shock', t, { gain: db(-6) * clamp(0.35 + x.power * 0.8, 0, 1.1), cut: 2600 + 14000 * clamp(x.power, 0, 1), valley: 0.25 }); }
    if (gap > 1e8 || gap < -speed) this.passed = false;
    this.gapWas = gap;
  }
  private passed = false;

  /* ---------- things that happen ---------- */
  event(name: string, d: Data, t: number, x: Ears): void {
    const n = (k: string, or = 0): number => (typeof d[k] === 'number' ? (d[k] as number) : or), near = 1 - smooth(0.02, 0.35, x.zoom), born = name === 'joined' ? d.name : name;
    if (born === 'meteorLaunch') this.made.set('meteor', x.might ?? 1); else if (born === 'power' && d.phase === 'gather') this.made.set(String(d.tool), x.might ?? 1);
    switch (name) {
      case 'begin': this.score.cue('fall', t); this.shot('whoosh', t + 0.05, { gain: db(-15), rate: 0.6, to: this.ui }); break;
      case 'step': {
        const s = String(d.surface ?? 'grass'), v = clamp(n('speed', 5) / 11, 0.2, 1.15);
        this.foot = -this.foot;
        this.shot(this.take('step.' + s), t + this.rng.next() * 0.012, { gain: db({ grass: -13, rock: -11.5, sand: -14, snow: -15.5, water: -13.5 }[s] ?? -13) * (0.55 + 0.55 * v) * near * this.rng.range(0.66, 1.1), rate: this.rng.range(0.9, 1.09) * lerp(0.97, 1.06, v), pan: this.foot * 0.16, cut: 5200 + 9000 * v, valley: s === 'rock' ? 0.12 : 0.04, to: this.body });
        break;
      }
      case 'jump': this.shot(this.take('jump'), t, { gain: db(-16) * near, to: this.body }); break;
      case 'land': { const v = clamp(n('speed', 6) / 16, 0.15, 1.2); this.shot(this.take('land'), t, { gain: db(-9) * v ** 0.8 * near, rate: lerp(1.12, 0.9, clamp(v, 0, 1)), valley: 0.1 * v, to: this.body }); break; }
      case 'splash': { const s = n('size', 0.5), k = s < 0.45 ? 0 : s < 1.6 ? 1 : 2; this.shot(`splash.${k}`, t, { gain: db(-9) * clamp(0.35 + s * 0.5, 0, 1.3) / (1 + n('dist', 3) / 40), pan: n('pan') * 0.8, rate: this.rng.range(0.9, 1.1), cut: 16000 / (1 + n('dist') / 60), valley: 0.1 }); break; }
      case 'toolSelect': this.shot('tick', t, { gain: db(-20), rate: { meteor: 0.63, volcano: 0.7, twister: 0.94, storm: 1.06, wave: 0.84, hole: 0.56, life: 1.26, mend: 1.12, feast: 1.41, raise: 0.75, dig: 0.75 }[String(d.tool)] ?? 1, to: this.ui }); break;
      case 'tool': {
        if (d.first !== true) break;
        const tl = String(d.tool), g = 0.35 + 0.65 / (1 + n('dist') / 40);
        if (tl === 'raise') this.shot('thunder.far.2', t, { gain: db(-17) * g, rate: 1.5, cut: 500, to: this.body });
        if (tl === 'meteor') this.shot('call', t, { gain: db(-7), to: this.ui });
        break;
      }
      case 'meteorLaunch': this.scare = t + n('eta', 6) + 24; this.score.cue('launch', t, { eta: n('eta', 6) }); break;
      case 'meteorEntry': if (x.air > 0.05) this.shot('thunder.far.0', t + clamp(n('dist', 200) / 343, 0, 0.9), { gain: db(-9), rate: 0.8, pan: n('pan') * 0.7, cut: 1500, valley: 0.4 }); break;
      case 'impact': this.impact(t, n('dist', 150), n('pan'), n('energy', 1), x); break;
      case 'wave': {
        const h = n('height', 1), g = 1 / (1 + n('dist', 10) / 60);
        if (h > 18) break; // the great wall of the power: it has a voice of its own
        if (h > 2) this.shot('wave.big', t, { gain: db(-3) * clamp(0.5 + h / 12, 0, 1.15) * g, offset: 2.75, fade: 0.05, pan: n('pan') * 0.6, rate: lerp(1.05, 0.78, clamp(h / 14, 0, 1)), valley: 0.3 });
        else this.shot(this.take('wave'), t, { gain: db(-8) * clamp(0.4 + h / 2, 0, 1) * g, offset: 1.3, fade: 0.05, pan: n('pan') * 0.8 });
        break;
      }
      case 'lightning': this.lastFlash = t; this.boom(t, n('dist', 200), n('pan')); break;
      case 'thunder': if (t - this.lastFlash > 7) this.boom(t, n('distance', 400), 0); break;
      case 'power': this.power(t, String(d.tool), String(d.phase), n('power', 1), n('dist', 80), n('pan'), x); break;
      case 'firework': { // a shell opens over the lake
        const D = n('dist', 90), size = n('size', 1), g = (0.45 + 0.55 * size) / (1 + (D / 130) ** 1.6), T = t + clamp(D / 343, 0.02, 0.9), cut = 1500 + 17000 * Math.exp(-D / 170), side = n('pan') * 0.7;
        if (x.air < 0.06) { this.shot('glass.87', t, { gain: db(-24) * this.rng.range(0.5, 1), rate: midi(this.rng.pick(this.score.tones(74, 98))) / midi(87), pan: side, to: this.score.dry, hall: 1.4 }); break; } // from space: a spark, and a small glass note
        this.shot(this.take('salute'), T, { gain: db(-1.5) * g * this.rng.range(0.7, 1), pan: side, rate: this.rng.range(0.86, 1.14), cut, valley: 0.4 });
        this.shot(this.take('sizzle'), T + 0.06, { gain: db(-7) * g * this.rng.range(0.55, 1), pan: side, rate: this.rng.range(0.85, 1.12), cut: cut * 0.9, valley: 0.16 });
        break;
      }
      case 'crowd': this.crowd(t, String(d.mood), n('dist', 40), n('pan'), n('count', 1)); break;
      case 'slowmo': this.slow = Math.max(this.slow, t + n('seconds', 1)); break;
      case 'cut': this.cut(t, x); break;
      case 'joined': { // the shot opens in the middle of something
        const ago = n('ago'), what = String(d.name), tl = String(d.tool), gather = what === 'power' && d.phase === 'gather';
        if (what === 'impact' || (what === 'power' && d.phase === 'strike' && n('power') > 0.85 && !KIND.test(tl))) { if (ago < 1.2) { this.already = true; this.event(what, d, t, x); this.already = false; } }
        else if (what === 'meteorLaunch' || (gather && /volcano|wave|hole/.test(tl))) { const left = (what === 'meteorLaunch' ? n('eta', 6) : tl === 'volcano' ? 3.5 : 6.6) - ago; if (left > 0.7) this.score.cue('launch', t, { eta: left }); }
        else if (what === 'firework') { if (ago < 0.9) this.event(what, d, t - Math.min(ago, n('dist', 90) / 343), x); } // it hangs open in the sky when the shot begins
        else if (gather && tl === 'feast' && ago < 30) { this.score.cue('feast', t + 0.05, { ago: Math.max(0, ago - 1.4) }); this.hit = Math.min(this.hit, t - 7); }
        else if (gather && tl === 'mend' && ago < SHUT) { this.hit = Math.min(this.hit, t - 7); this.score.cue('mend', t + Math.max(0.05, HUSH - ago)); if (ago > HUSH) { this.shot('whoosh', t, { gain: db(-13), rate: 0.8, hall: 0.4 }); this.shot('mend', t, { gain: 0.94 / (1 + (n('dist', 60) / 170) ** 1.5), offset: ago - HUSH, fade: 0.12, valley: 0.12 }); } }
        else if (gather && tl === 'life' && ago < 6) { this.score.cue('rebirth', t + Math.max(0.25, 2.1 - ago)); this.hit = Math.min(this.hit, t - 5); this.shot('roots', t, { gain: db(-1) / (1 + (n('dist', 60) / 170) ** 1.5), offset: ago, fade: 0.12, valley: 0.1 }); }
        break;
      }
      case 'shutter': this.shot('shutter', t, { gain: db(-15), to: this.ui }); break;
      case 'music': this.score.cue(String(d.scene), t); break;
    }
  }

  /** Lightning. Close by, the tearing "chack" is one thing and the roll another; far away only the roll is left. */
  private boom(t: number, dist: number, pan: number): void {
    if ((this.x?.air ?? 1) < 0.05) return;
    const close = dist < 130, T = t + clamp(dist / 343, 0.03, 4);
    if (dist < 170) this.shot(this.take('bolt'), T, { gain: db(4) / (1 + (dist / 75) ** 2), pan: pan * 0.7, rate: this.rng.range(0.92, 1.1), cut: 3000 + 17000 * Math.exp(-dist / 90), valley: 0.3 });
    this.shot(this.take(close ? 'thunder.near' : 'thunder.far'), T + (close ? 0.05 : 0), { gain: db(close ? -9 : lerp(-9, -15, clamp((dist - 130) / 500, 0, 1))), pan: pan * 0.6, rate: this.rng.range(0.9, 1.08), cut: 16000 / (1 + dist / 110), valley: close ? 0.12 : 0.3 });
    if (dist < 110) this.shot('weight', T, { gain: db(-7) / (1 + (dist / 70) ** 2), rate: 1.45 });
    if (close && this.rng.next() < 0.45) this.shot(this.take('thunder.far'), T + this.rng.range(1.3, 2.4), { gain: db(-16), pan: -pan * 0.6, rate: this.rng.range(0.82, 1), valley: 0.4 });
  }

  /** Nothing at all between t and T, except music. The ear opens wide; then it is hit. */
  private stillness(t: number, T: number, early: number): void {
    this.hush = Math.max(this.hush, T);
    for (const g of [this.fx.gain, this.gate.gain]) { g.cancelScheduledValues(t); g.setTargetAtTime(0, t, 0.012); g.setValueAtTime(0, Math.max(t + 0.06, T - early - 0.012)); g.linearRampToValueAtTime(1, Math.max(t + 0.07, T - early)); }
  }

  /** The beds of the powers: what goes on for as long as they do. */
  private powers(t: number, x: Ears): void {
    const far = (d: number, half: number): number => 1 / (1 + (Math.max(0, d) / half) ** 1.5), dull = (d: number): number => 700 + 17000 * Math.exp(-d / 85), away = (d: number): number => 380 + 17000 * Math.exp(-d / 27);
    const top = (k: string, f: (o: Heard) => number): [number, Heard] => { let b = 0, w: Heard = { k: 'raise', ph: 2, p: 0, d: 999, pan: 0, front: 1, age: 0, held: true }; for (const o of x.om) if (o.k === k) { const v = f(o); if (v > b) { b = v; w = o; } } return [b, w]; };
    const [q, qo] = top('volcano', (o) => (o.ph === 0 ? 0.35 + 0.9 * o.p : o.ph === 1 ? 0.8 : 0.3 * o.p) * far(o.d, 110)), [f, fo] = top('volcano', (o) => (o.ph === 1 && o.p > 0.86 ? 1 : 0.25 * o.p * +(o.ph === 2)) * far(o.d, 95));
    const V = this.deep('volcano');
    this.bed('quake', this.rig, { spread: 0.4, send: 0.15 }).set(t, db(1) * q, { pan: qo.pan * 0.4, cut: dull(qo.d), rate: (0.9 + 0.12 * qo.p) * V, tau: 0.25 });
    this.bed('fountain', this.rig, { spread: 0.35, send: 0.25 }).set(t, db(-4.5) * f * (0.7 + 0.6 * this.gust(t * 2.1)), { pan: fo.pan * 0.6, cut: dull(fo.d), rate: 0.94 * V, tau: 0.3 });
    const [l, lo] = top('volcano', (o) => +(o.ph > 0) * (0.4 + 0.6 * o.p) * far(o.d, 26)), hot = clamp(x.fire[0] * 1.8, 0, 1);
    this.bed('lava', this.rig, { spread: 0.6 }).set(t, db(-8) * Math.max(l, hot * 0.6), { pan: (l > hot * 0.6 ? lo.pan : x.fire[1]) * 0.5, cut: 9000, tau: 0.4 });
    const [w, wo] = top('twister', (o) => o.p * far(o.d, 52)), [g] = top('twister', (o) => o.p * far(o.d, 20)), [h] = top('twister', (o) => o.p * far(o.d, 85));
    this.bed('twister', this.rig, { spread: 0.3, send: 0.15 }).set(t, db(3.5) * w * (0.8 + 0.4 * this.gust(t * 1.9 + 3)), { pan: wo.pan * 0.75, cut: away(wo.d), rate: (0.84 + 0.2 * wo.p) * this.deep('twister'), tau: 0.12 });
    this.bed('grit', this.rig, { spread: 0.5 }).set(t, db(-14) * g, { pan: wo.pan * 0.6, tau: 0.1 });
    this.bed('whistle', this.rig, { spread: 0.5, send: 0.4 }).set(t, db(-19) * h * (0.35 + 0.9 * this.gust(t * 1.7)), { b: db(-19) * h * (0.35 + 0.9 * this.gust(t * 2.3 + 9)), pan: wo.pan * 0.6, cut: away(wo.d) * 1.3, rate: 0.8 + 0.3 * this.gust(t * 1.3 + 4) * wo.p, tau: 0.2 });
    const [s, so] = top('wave', (o) => (o.p > 0.82 || o.ph === 1 ? 1 : o.ph === 2 ? 0.35 * o.p : 0) * far(o.d, 62));
    this.bed('wall', this.rig, { spread: 0.5, send: 0.25 }).set(t, db(1.5) * s * smooth(0.2, 2.3, t - this.sent), { pan: so.pan * 0.5, cut: dull(so.d), rate: (0.86 + 0.14 * far(so.d, 60)) * this.deep('wave'), tau: 0.18 });
    const [n, no] = top('hole', (o) => (o.ph === 1 && (o.held || o.age < 1.6) ? o.p * smooth(0, 2.2, o.age) ** 0.7 : 0) * far(o.d, 130));
    this.bed('hole', this.rig, { spread: 0.35, send: 0.3 }).set(t, db(1.5) * n, { pan: no.pan * 0.4, cut: 600 + 2600 * smooth(0, 5, no.age), rate: (1.12 - 0.34 * smooth(0, 7, no.age)) * this.deep('hole'), tau: n > 0 ? 0.16 : x.om.some((o) => o.k === 'hole') ? 0.02 : 0.15 }); // let go: gone at once. A cut in a film is softer
    const grip = x.om.find((o) => o.k === 'hole' && o.ph === 1);
    if (this.gripped && (!grip || !grip.held)) { this.gripped = false; if (grip) this.shot('implode', t, { gain: db(0) * far(grip.d, 150), offset: 0.3, pan: grip.pan * 0.3 }); } else if (grip?.held && grip.age > 1) this.gripped = true; // it lets go: everything rushes in
    // the lanterns, and the rockets on their way up
    const party = x.om.find((o) => o.k === 'feast'), pa = party ? party.p * far(party.d, 34) : 0;
    this.bed('paper', this.rig, { spread: 0.75 }).set(t, party ? db(-15) * pa * smooth(1, 6, party.age) * (0.7 + 0.5 * this.gust(t * 0.9 + 5)) : 0, { pan: (party?.pan ?? 0) * 0.4, cut: 2500 + 9000 * pa, tau: 0.4 });
    if (party && party.age > ROCKETS[0] && party.age < ROCKETS[1] && t > this.nextRocket) {
      const D = party.d + this.rng.range(0, 40);
      if (x.air > 0.06) this.shot(this.take('rocket'), t + D / 343, { gain: db(-9) * far(D, 75) * this.rng.range(0.35, 1), pan: clamp(party.pan * 0.6 + this.rng.range(-0.5, 0.5), -1, 1), rate: this.rng.range(0.84, 1.2), cut: 1800 + 14000 * Math.exp(-D / 90), valley: 0.3 });
      this.nextRocket = t + (party.age > ROCKETS[1] - 3 ? this.rng.range(0.16, 0.4) : this.rng.range(0.5, 1.15));
    }
    // the choir of the tree belongs to the music: it sings in its key, and in space too
    const [c, co] = top('life', (o) => (o.ph === 2 ? 0 : o.p));
    CHOIR.forEach((m, i) => { const on = c * smooth(1.1 + i * 0.5, 3 + i * 0.5, co.age) * (1 - smooth(7, 13.5, co.age)); this.bed(`choir.${m}`, this.score.dry, { spread: 0.5, hall: 1.3 }).set(t, db([-16, -15, -17, -20, -25][i]) * on, { rate: midi(this.score.near(m)) / midi(m), cut: 650 + 1900 * smooth(1.5, 6, co.age), tau: 0.3 }); });
    const wild = Math.max(q, f, w, s, n);
    this.loud += (clamp(wild * 1.1, 0, 1) - this.loud) * 0.05;
    if (wild > 0.08) this.scare = Math.max(this.scare, t + 12);
    // whatever stands there breaks
    if (t > this.nextBreak) {
      const o = x.om.find((o) => o.ph === 1 && o.d < 130 && (o.k === 'twister' || o.k === 'wave' || (o.k === 'hole' && o.held) || (o.k === 'volcano' && o.age < 9)));
      if (o && this.nextBreak > 0) this.shot(this.take('splinter'), t, { gain: db(-7) * far(o.d, 45) * this.rng.range(0.35, 1), pan: clamp(o.pan * 0.8 + this.rng.range(-0.35, 0.35), -1, 1), rate: this.rng.range(0.78, 1.15), cut: dull(o.d), valley: 0.2 });
      this.nextBreak = t + this.rng.range(0.28, 1.1);
    }
  }

  /** Moments of a power. The picture is always first; the sound needs its time to get here. */
  private power(t: number, tool: string, phase: string, p: number, dist: number, pan: number, x: Ears): void {
    if (tool === 'meteor' || tool === 'storm' && phase !== 'gather') return; // both have their own events
    const g = 1 / (1 + (dist / 170) ** 1.5), wait = clamp(dist / 343, 0.01, 0.9), T = t + wait, cut = 1000 + 18000 * Math.exp(-dist / 240), big = p > 0.85;
    const late = this.already ? 0.17 : clamp(dist / 343 + 0.12, 0.2, 0.9), blow = (name: string, gain: number, early: number, o: { rate?: number } = {}): void => {
      if (x.air < 0.06) { this.shot('impact', t + 0.1, { gain: db(-16), cut: 170, to: this.ui }); return; } // out there one only feels it
      const k = this.deep(tool) * (o.rate ?? 1), b = this.bulk(tool);
      this.stillness(t, t + late, early / k); this.hit = t + late;
      this.shot(name, t + late - early / k, { gain: gain * b * lerp(0.6, 1, g) * g ** 0.35, pan: pan * 0.3, cut, valley: 0.28, rate: k });
      this.shot('weight', t + late + 0.009, { gain: db(4.5) * b * lerp(0.5, 1, g), rate: this.deep(tool) }); this.stones(t + late, g, pan, cut);
      if (dist < 260) this.shot('ringing', t + late + 0.3, { gain: db(-27) * g, to: this.ui });
    };
    if (phase === 'gather') {
      if (tool === 'volcano') { this.shot('shock', T, { gain: db(-7) * g, rate: 0.6, cut: 1500, pan: pan * 0.4, valley: 0.3 }); this.shot('thunder.far.2', T + 0.1, { gain: db(-9) * g, rate: 0.72, valley: 0.3 }); this.score.cue('launch', t, { eta: 3.6 }); }
      if (tool === 'twister') { this.shot('whoosh', T, { gain: db(-5) * g, rate: 0.5, pan: pan * 0.6, valley: 0.2 }); this.shot('shock', T + 0.1, { gain: db(-13) * g, rate: 0.75, cut: 3000, pan: pan * 0.6 }); }
      if (tool === 'storm') this.shot('whoosh', T, { gain: db(-10) * g, rate: 0.55, pan: pan * 0.6, valley: 0.2 });
      if (tool === 'wave') { this.shot('shingle', T, { gain: db(-7) * lerp(0.4, 1, g), pan: pan * 0.5, cut: 2500 + cut, valley: 0.08 }); this.score.cue('launch', t, { eta: 5 }); }
      if (tool === 'hole') { this.shot('whoosh', T, { gain: db(-7) * g, rate: 0.42, valley: 0.4 }); this.shot('thunder.far.1', T, { gain: db(-10) * g, rate: 0.55, valley: 0.4 }); this.score.cue('launch', t, { eta: 5.5 }); }
      if (tool === 'mend') { // the world holds its breath, and what can be heard runs backwards into one point
        this.stillness(t + 0.02, t + HUSH, 0); this.hit = Math.min(this.hit, t - 7); this.scare = t + 4;
        this.shot('rewind', t, { gain: db(-6) * lerp(0.6, 1, g), cut: 9000, offset: REWIND - HUSH, pan: pan * 0.3, to: this.ui, hall: 0.25 }); this.score.cue('mend', t + HUSH + 0.02);
      }
      if (tool === 'feast') { // the sun lies down; one bell
        this.shot('chime.62', T + 0.12, { gain: db(-9) * lerp(0.45, 1, g), pan: pan * 0.5, cut: 7000, valley: 0.5, hall: 0.6 }); this.shot('whoosh', t, { gain: db(-13), rate: 0.5, hall: 0.5 });
        this.score.cue('feast', t + 1.55); this.hit = Math.min(this.hit, t - 7);
      }
      if (tool === 'life') { this.shot('roots', T, { gain: db(0) * lerp(0.35, 1, g), pan: pan * 0.4, cut: 3000 + cut, valley: 0.1 }); this.shot('whoosh', T, { gain: db(-14) * g, rate: 1.1, hall: 0.5 }); this.score.cue('rebirth', t + 2.3); this.scare = t + 3; this.hit = Math.min(this.hit, t - 5); }
    } else if (phase === 'strike') {
      if (tool === 'volcano' && big) { blow('burst', db(1), 0.16); this.score.cue('impact', t, { wait: late, space: x.air < 0.06 }); if (dist < 300) this.shot('embers', t + late + 1.1, { gain: db(-4) * g, cut, valley: 0.15 }); }
      else if (tool === 'volcano') this.shot(this.take('chuff'), T, { gain: db(-4) * (0.5 + p) * g * this.rng.next() ** 1.2, pan: pan * 0.5 + this.rng.range(-0.25, 0.25), rate: this.rng.range(0.7, 1.15), cut, valley: 0.35 });
      if (tool === 'twister') { this.shot('shock', T, { gain: db(-6) * g, rate: 0.85, pan: pan * 0.5, cut, valley: 0.2 }); this.shot('debris.1', T + 0.2, { gain: db(-13) * g, rate: 1.1, pan: pan * 0.5, cut }); }
      if (tool === 'wave' && !big) { this.sent = t; this.hush = Math.max(this.hush, t + 0.4); this.shot('thunder.far.2', t + 0.3, { gain: db(-15), rate: 0.6, cut: 300, pan: pan * 0.3 }); } // the beach is empty. For a moment there is nothing to hear
      if (tool === 'wave' && big) { this.shot('weight', T, { gain: db(3) * lerp(0.5, 1, g), rate: 1.12, fade: 0.09 }); this.shot('crash', Math.max(t, T - 0.3), { gain: db(1) * this.bulk(tool) * lerp(0.5, 1, g) * g ** 0.4, rate: this.deep(tool), pan: pan * 0.4, cut, valley: 0.3 }); this.hit = t - 3.4; this.score.cue('impact', t, { wait: 0 }); }
      if (tool === 'hole') { blow('impact', db(0), 0.13, { rate: 0.84 }); this.shot('shock', t + late + 0.12, { gain: db(-5) * g, rate: 0.7, valley: 0.3 }); this.score.cue('impact', t, { wait: late, space: x.air < 0.06 }); this.shot('tremble', t + late + 0.05, { gain: db(-2) * g, valley: 0.3 }); if (dist < 300) for (let i = 0, at = t + late + 1.1; i < 5; i++) { this.shot(this.take(i % 2 ? 'boulder' : 'splinter'), at, { gain: db(-6 - i * 1.4) * g, pan: clamp(pan + this.rng.range(-0.8, 0.8), -1, 1), rate: this.rng.range(0.7, 0.95), cut: cut * 0.6, valley: 0.3 }); at += this.rng.range(0.4, 0.9) * (1 + i * 0.3); } } // what it had swallowed falls down again: roofs, beams
      if (tool === 'mend') { // no blow: a warm push of air from the middle outwards, and everything that lay about gets up
        this.shot('weight', t, { gain: db(-10) * lerp(0.6, 1, g), rate: 1.42, fade: 0.05 }); this.shot('whoosh', t, { gain: db(-11) * lerp(0.5, 1, g), rate: 0.72, pan: pan * 0.4, valley: 0.25, hall: 0.4 });
        this.shot('mend', t, { gain: db(-4.5) * lerp(0.35, 1, g), pan: pan * 0.35, cut: Math.min(7000, 2500 + cut), valley: 0.12 });
        this.shot('rewind', t + SHUT - REWIND / 1.25, { gain: db(-13) * lerp(0.5, 1, g), rate: 1.25, hall: 0.4 }); // the rim comes home
      }
      if (tool === 'life') {
        const set = this.score.tones(62, 98);
        for (let i = 0; i < 16; i++) { const m = set[Math.min(set.length - 1, Math.floor((i / 15) * set.length))] ?? 74, base = [62, 67, 72, 77, 82, 87, 92].reduce((a, b) => (Math.abs(b - m) < Math.abs(a - m) ? b : a)); this.shot(`glass.${base}`, t + i * 0.07 + this.rng.next() * 0.03, { gain: db(-21) * lerp(0.6, 1, this.rng.next()), rate: midi(m) / midi(base), pan: this.rng.range(-0.8, 0.8), to: this.score.dry, hall: 1.2 }); }
        this.shot('whoosh', T, { gain: db(-9) * g, rate: 1.25, hall: 0.4 }); this.scare = Math.min(this.scare, t);
        for (let i = 0; i < 9; i++) this.shot(this.take(this.rng.pick(['bird.flute', 'bird.hedge', 'bird.thin', 'bird.two', 'bird.trill'])), t + this.rng.range(0.4, 5.5), { gain: db(-20) * this.rng.range(0.3, 1) * g, pan: this.rng.range(-0.95, 0.95), rate: this.rng.range(0.92, 1.12), cut: this.rng.range(4000, 9000), valley: 0.4 });
      }
    } else if (phase === 'end' && tool === 'mend') { // one last warm pulse of light: it is as it was
      this.shot('weight', t, { gain: db(-9) * lerp(0.5, 1, g), rate: 1.5, fade: 0.02 });
      [62, 69, 74, 78, 81, 86].forEach((m, i) => { const b = [62, 67, 72, 77, 82, 87, 92].reduce((a, c) => (Math.abs(c - m) < Math.abs(a - m) ? c : a)); this.shot(`glass.${b}`, t + i * 0.045, { gain: db(-15 - i * 0.6), rate: midi(m) / midi(b), pan: -0.5 + i * 0.2, to: this.score.dry, hall: 1.3 }); });
      if (x.day > 0) for (let i = 0; i < 6; i++) this.shot(this.take(this.rng.pick(['bird.flute', 'bird.hedge', 'bird.thin', 'bird.trill'])), t + this.rng.range(0.6, 5), { gain: db(-22) * this.rng.range(0.3, 1) * g, pan: this.rng.range(-0.95, 0.95), rate: this.rng.range(0.92, 1.12), cut: this.rng.range(4000, 9000), valley: 0.4 });
    }
  }

  /** The people: a whole crowd at a time (bank/crowd.ts), louder and nearer the more of them there are. */
  private crowd(t: number, mood: string, dist: number, pan: number, count: number): void {
    const kinds: Record<string, [name: string, level: number, rest: number]> = { gasp: ['gasp', -13, 2], scream: ['scream', -14, 2.2], cheer: ['cheer', -12, 2.8], mourn: ['mourn', -13, 4], play: ['laugh', -17, 3], work: ['labour', -17, 1], pray: ['pray', -12, 6] }, k = kinds[mood];
    if (!k || (this.x?.air ?? 1) < 0.05) return;
    const [name, level, rest] = k, air = 1 / (1 + (dist / 40) ** 1.4);
    if (air < 0.012 || t < (this.mouths.get(name) ?? -1)) return; // the last cry still hangs in the air
    this.mouths.set(name, t + rest);
    this.shot(this.take(name), t + dist / 343, {
      gain: db(level) * air * (0.45 + 0.55 * clamp(count / 9, 0, 1)), pan: clamp(pan, -1, 1) * 0.75, rate: name === 'pray' ? midi(this.score.near(45)) / 110 : this.rng.range(0.92, 1.09), cut: name === 'labour' ? 6000 : 6800 / (1 + dist / 60), valley: 0.1 + Math.min(0.35, dist / 220), hall: name === 'pray' ? 0.5 : 0,
    });
  }

  /** After everything else: the last of the big stones, one here, one there, longer and longer apart. */
  private stones(T: number, g: number, pan: number, cut: number): void {
    let at = T + this.rng.range(1.3, 1.9);
    for (let i = 0; i < 6; i++) { this.shot(this.take('boulder'), at, { gain: db(-3 - i * 1.6) * g * this.rng.range(0.5, 1), pan: clamp(pan + this.rng.range(-0.8, 0.8), -1, 1), rate: this.rng.range(0.74, 1.12), cut, valley: 0.22 }); at += this.rng.range(0.35, 0.8) * (1 + i * 0.35); }
  }

  private impact(t: number, dist: number, pan: number, energy: number, x: Ears): void {
    const inAir = x.air > 0.06, wait = inAir ? (this.already ? 0.14 : clamp(dist / 343 + 0.06, 0.32, 1.3)) : 0, T = t + wait, near = clamp(1.12 - dist / 900, 0.3, 1.1) * lerp(0.62, 1, clamp(energy, 0, 1)), k = this.deep('meteor'), b = this.bulk('meteor');
    this.score.cue('impact', t, { wait, space: !inAir });
    this.scare = Math.max(this.scare, T + 24);
    if (!inAir) { this.shot('impact', t + 0.14, { gain: db(-15), cut: 170, to: this.ui }); return; }
    // light first. Then nothing at all. Then this.
    this.stillness(t, T, 0.13 / k); this.hit = T;
    if (dist < 320) this.shot('ringing', T + 0.4, { gain: db(-25) * near, to: this.ui });
    this.shot('weight', T + 0.009, { gain: db(5) * near * b, rate: k }); if (dist < 420) this.stones(T, near, pan * 0.3, 2000 + 14000 * Math.exp(-dist / 200));
    this.shot('impact', T - 0.13 / k, { gain: db(1) * near * b, rate: k, pan: pan * 0.3, cut: 1400 + 18600 * Math.exp(-dist / 480), valley: 0.3 });
    this.shot('thunder.far.1', T + 1.1, { gain: db(-10) * near, pan: -pan * 0.5, rate: 0.72, valley: 0.5 }); // the far side of the valley
    if (dist < 420) { this.shot('debris.0', T + 0.55 + dist / 420, { gain: db(-7.5) * near, rate: k, pan: pan * 0.2, cut: 3000 + 15000 * Math.exp(-dist / 200), valley: 0.1 }); this.shot('clods', T + 2.7 + dist / 300, { gain: db(-4) * near, rate: k, cut: 7000, valley: 0.2 }); }
  }
  cue(name: string): void { this.event(name, {}, this.ctx.currentTime, this.x ?? ({ zoom: 0, air: 1 } as Ears)); }
  /** Debug: what plays now. */
  get playing(): string[] { return [...this.beds.keys()]; }
}
export type { Place };
