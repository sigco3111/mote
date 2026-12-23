/**
 * The composer. One theme, five notes and an answer (A D E A F#, E F# D B A), and everything the planet goes through happens to
 * it: open and slow in space, plain by day, nostalgic at dusk, thinned out at night, broken after the impact, whole again when
 * things grow. It leaves long pauses; the planet should be heard too. Every note is scheduled ahead, with a player's unevenness.
 */
import { Rng, clamp, db, lerp, midi, smooth } from './dsp';
import { LUTE } from './bank/gifts';
import { GLASS, HALO, PIANO, STRINGS } from './bank/music';
import type { Ears } from './ears';
import { type Engine, MUSIC } from './engine';

interface Chord { b: number; pad: number[] }
const X = (b: number, ...pad: number[]): Chord => ({ b, pad });
const D9 = X(38, 50, 57, 64, 66), G9 = X(31, 50, 59, 66, 69), Bm7 = X(35, 50, 57, 62, 66), As = X(33, 50, 55, 59, 64), DF = X(30, 50, 57, 62, 69), Em9 = X(28, 50, 55, 59, 66), A9 = X(33, 52, 55, 59, 62);
const Clyd = X(36, 52, 55, 59, 66), GB = X(35, 50, 55, 62, 67), Gm6 = X(31, 50, 55, 58, 64), DA = X(33, 50, 57, 62, 66), Bm9 = X(35, 50, 54, 61, 66), Fsm = X(30, 52, 57, 61, 64), Em11 = X(28, 50, 55, 57, 66);
const S1 = X(26, 57, 61, 64, 66, 76), S2 = X(26, 56, 59, 64, 68, 76), S3 = X(26, 54, 59, 62, 69, 73), S4 = X(26, 55, 59, 62, 66, 74);
const Dm = X(26, 50, 57, 60, 64), Bb7 = X(34, 50, 53, 57, 62), Gm9 = X(31, 53, 58, 62, 69), Ab9 = X(33, 52, 55, 58, 62), Bb9 = X(34, 53, 57, 60, 62), C69 = X(36, 52, 57, 62, 67);
const ION = [0, 2, 4, 5, 7, 9, 11], LYD = [0, 2, 4, 6, 7, 9, 11], AEO = [0, 2, 3, 5, 7, 8, 10];

export type SceneName = 'space' | 'day' | 'gold' | 'night' | 'after' | 'rebirth';
interface Scene { bpm: number; mode: number[]; theme: Chord[]; plans: Chord[][]; left: number; right: number; bow: number; glass: number; halo: number; oct: number; soft: number; pause: [number, number] }
const SCENES: Record<SceneName, Scene> = {
  day: { bpm: 63, mode: ION, theme: [D9, G9, Bm7, As, DF, G9, A9, D9], plans: [[D9, G9, Bm7, As], [G9, DF, Em9, A9], [D9, Bm7, G9, G9]], left: 0.8, right: 0.8, bow: 0.2, glass: 0.12, halo: 0, oct: 0, soft: 0.55, pause: [16, 34] },
  gold: { bpm: 57, mode: ION, theme: [D9, Clyd, GB, Gm6, DA, Em9, A9, D9], plans: [[D9, Clyd, GB, Gm6], [G9, Gm6, DF, Em9], [Bm7, G9, D9, A9]], left: 0.7, right: 0.85, bow: 0.34, glass: 0.2, halo: 0.12, oct: 0, soft: 0.48, pause: [12, 26] },
  night: { bpm: 49, mode: ION, theme: [Bm9, G9, Em11, Fsm, Bm9, G9, DF, Em11], plans: [[Bm9, G9], [Em11, Fsm], [G9, DF]], left: 0.4, right: 0.6, bow: 0.26, glass: 0.55, halo: 0.3, oct: 0, soft: 0.36, pause: [14, 30] },
  space: { bpm: 46, mode: LYD, theme: [S1, S1, S2, S2, S3, S4, S2, S1], plans: [[S1, S2], [S3, S4], [S1, S4]], left: 0.3, right: 0.62, bow: 0.6, glass: 0.8, halo: 0.62, oct: 0, soft: 0.5, pause: [0, 3] },
  after: { bpm: 44, mode: AEO, theme: [Dm, Bb7, Gm9, Ab9, Dm, Bb7, Ab9, Dm], plans: [[Dm, Bb7], [Gm9, Ab9]], left: 0.2, right: 0.42, bow: 0.42, glass: 0.1, halo: 0.18, oct: -7, soft: 0.4, pause: [3, 8] },
  rebirth: { bpm: 60, mode: ION, theme: [Bb9, C69, D9, DF, G9, Em9, A9, D9], plans: [[Bb9, C69, D9, D9]], left: 0.85, right: 1, bow: 0.66, glass: 0.4, halo: 0.25, oct: 0, soft: 0.66, pause: [14, 24] },
};
/** [scale degree from D4, beat, beats held]. Four phrases of eight beats: question, answer, higher question, home. */
type Tone = [deg: number, at: number, len: number];
const THEME: Tone[] = [[4, 0, 1], [7, 1, 1], [8, 2, 1], [11, 3, 2], [9, 5, 3], [8, 8, 1], [9, 9, 0.5], [7, 9.5, 1.5], [5, 11, 2], [4, 13, 3], [4, 16, 1], [7, 17, 1], [8, 18, 1], [11, 19, 2], [12, 21, 3], [11, 24, 1], [9, 25, 1], [8, 26, 2], [7, 28, 4]];
const LEFT = [[0, -1, 2, 3, -1, 4, -1, 3], [0, 2, -1, 3, 4, -1, 3, -1], [0, -1, 2, -1, 3, -1, 4, -1], [0, 2, 3, 4, 3, 2, -1, -1]], THIN = [[0, -1, -1, 3, -1, -1, 4, -1], [0, -1, 2, -1, -1, -1, 3, -1]];

/** The same theme with a skip in its step, for the feast: two lines of eight bars, six eighths each. [scale degree from D4, eighth, eighths held] */
const DANCE: Tone[][] = [
  [[4, 0, 2], [7, 2, 1], [8, 3, 2], [9, 5, 1], [11, 6, 3], [9, 9, 2], [8, 11, 1], [9, 12, 2], [8, 14, 1], [7, 15, 3], [5, 18, 2], [7, 20, 1], [4, 21, 3], [4, 24, 2], [7, 26, 1], [8, 27, 2], [9, 29, 1], [11, 30, 2], [12, 32, 1], [11, 33, 2], [9, 35, 1], [8, 36, 2], [6, 38, 1], [8, 39, 3], [7, 42, 5]],
  [[10, 0, 2], [9, 2, 1], [10, 3, 2], [12, 5, 1], [11, 6, 3], [9, 9, 3], [8, 12, 2], [9, 14, 1], [10, 15, 2], [8, 17, 1], [11, 18, 3], [8, 21, 3], [10, 24, 2], [9, 26, 1], [10, 27, 2], [12, 29, 1], [11, 30, 2], [12, 32, 1], [14, 33, 3], [13, 36, 2], [12, 38, 1], [11, 39, 2], [8, 41, 1], [7, 42, 5]],
];
const STEPS: Chord[][] = [[X(38, 57, 62, 66), X(38, 57, 62, 66), X(35, 54, 62, 66), X(31, 55, 59, 62), X(38, 57, 62, 66), X(31, 55, 59, 62), X(33, 57, 61, 64), X(38, 57, 62, 66)], [X(31, 55, 59, 62), X(38, 57, 62, 66), X(28, 55, 59, 64), X(33, 57, 61, 64), X(31, 55, 59, 62), X(38, 57, 62, 66), X(33, 57, 61, 64), X(38, 57, 62, 66)]];
const EIGHTH = 0.208;

const nearest = (set: number[], m: number): number => set.reduce((a, b) => (Math.abs(b - m) < Math.abs(a - m) ? b : a));

interface Bow { g: GainNode; src: AudioBufferSourceNode; level: number }
interface Bar { chord: Chord; tones: Tone[]; kind: 'theme' | 'echo' | 'wander' | 'breathe'; last: boolean }

export class Score {
  private rng = new Rng(20261221);
  private scene: SceneName = 'space';
  private bars: Bar[] = [];
  private next = 0; // time of the next bar line
  private pads: Bow[] = [];
  private halos: Bow[] = [];
  private chord: Chord = S1;
  private statement = 0;
  private state: 'off' | 'fall' | 'play' | 'dread' | 'hush' | 'feast' = 'off';
  private mark = 0;
  private stage = 0;
  private hit = -1e9;
  private healed = true;
  private busy = new Set<AudioScheduledSourceNode>();
  /** Everything of the score passes here; the engine places it in the mix. */
  readonly dry: GainNode;
  readonly piano: GainNode;
  readonly wet: GainNode;

  constructor(private e: Engine) {
    const c = e.ctx;
    this.dry = c.createGain(); this.piano = c.createGain(); this.wet = c.createGain();
    this.piano.connect(this.dry);
  }

  /* ---------- instruments ---------- */
  private strike(set: number[], name: string, m: number, t: number, vel: number, o: { to: AudioNode; wet: number; cut: number; pan?: number; hold?: number }): void {
    const near = nearest(set, m), buf = this.e.lib.get(`${name}.${near}`);
    if (!buf) return;
    const c = this.e.ctx, s = c.createBufferSource(), g = c.createGain(), lp = c.createBiquadFilter(), w = c.createGain();
    s.buffer = buf; s.playbackRate.value = midi(m) / midi(near) * 2 ** (this.rng.gauss() * 0.7 / 1200);
    lp.type = 'lowpass'; lp.Q.value = 0.4; lp.frequency.value = clamp(o.cut, 200, 16000);
    g.gain.value = vel; w.gain.value = o.wet;
    s.connect(lp).connect(g).connect(o.to); g.connect(w).connect(this.wet);
    const at = Math.max(t, c.currentTime);
    s.start(at);
    if (o.hold) { g.gain.setValueAtTime(vel, at + o.hold); g.gain.setTargetAtTime(0, at + o.hold, 0.22); s.stop(at + o.hold + 1.6); }
    this.busy.add(s);
    s.onended = () => { this.busy.delete(s); s.disconnect(); w.disconnect(); g.disconnect(); lp.disconnect(); };
  }
  /** vel 0..1: louder is also brighter, as with real felt. */
  key(m: number, t: number, vel: number, hold = 0): void {
    const v = clamp(vel * (1 + this.rng.gauss() * 0.06), 0.04, 1);
    this.strike(PIANO, 'piano', m, t + this.rng.gauss() * 0.007, 1.9 * v ** 1.35, { to: this.piano, wet: 0.34, cut: midi(m) * 1.5 + 380 + 7200 * v ** 1.6, hold });
  }
  bell(m: number, t: number, vel: number): void { this.strike(GLASS, 'glass', m, t + this.rng.gauss() * 0.009, 0.42 * vel, { to: this.dry, wet: 1.15, cut: 9000 * (0.4 + 0.6 * vel) }); }
  /** The lute of the feast; hard = how much nail there is in it. */
  private string(m: number, t: number, vel: number): void { this.strike(LUTE, 'lute', m, t + this.rng.gauss() * 0.006, vel * (1 + this.rng.gauss() * 0.08), { to: this.dry, wet: 0.3, cut: 1500 + 9000 * vel }); }
  private beat(kind: number, t: number, vel: number): void { if (kind === 2 && !this.e.lib.get('drum.2')) kind = 1; this.strike([0, 1, 2], 'drum', kind, t + this.rng.gauss() * 0.005, 0.6 * vel * this.rng.range(0.82, 1.1), { to: this.dry, wet: 0.32, cut: 3000 + 9000 * vel }); }
  /** One bar of the feast. Bars 0-1 only feet and strings, then the two lines in turn, each time with more company. */
  private skip(n: number, t: number): number {
    const E = EIGHTH, intro = n < 2, k = n - 2, line = intro ? 0 : (k >> 3) & 1, bar = intro ? 0 : k & 7, ch = STEPS[line][bar], full = clamp(n / 14, 0, 1), sway = (i: number): number => t + (i + (i % 3 === 2 ? 0.1 : 0)) * E;
    this.beat(0, sway(0), 0.62 + 0.16 * full); this.beat(1, sway(3), 0.34); if (n > 0) { this.beat(2, sway(2), 0.16); this.beat(2, sway(5), 0.24); } if (bar === 7 || (bar === 3 && full > 0.5)) { this.beat(1, sway(4), 0.26); this.beat(0, sway(5), 0.4); }
    for (const i of n > 1 ? [0, 2, 3, 5] : [3]) this.strike([0], 'jingle', 0, sway(i) + 0.004, (i === 3 ? 0.17 : 0.075) * (0.6 + 0.6 * full), { to: this.dry, wet: 0.25, cut: 12000 });
    // the strings: bass on the feet, the chord in between
    this.string(ch.b + 12, sway(0), 0.36); this.string((ch.b < 34 ? ch.b + 19 : ch.b + 7), sway(3), 0.26);
    for (const i of [1, 2, 4, 5]) ch.pad.forEach((m, j) => { if (this.rng.next() < 0.82) this.string(m, sway(i) + j * 0.011, i % 3 === 2 ? 0.16 : 0.1); });
    if (!intro) for (const [d, at, l] of DANCE[line]) if (at >= bar * 6 && at < bar * 6 + 6) {
      const m = this.degree(d, ION), i = at - bar * 6, v = (i % 3 === 0 ? 0.5 : 0.38) + (l > 2 ? 0.05 : 0);
      this.string(m, sway(i), v); if (k >= 16) this.string(m - 12, sway(i) + 0.012, v * 0.6); if (l >= 3 && this.rng.next() < 0.7) { this.string(m, sway(i + 1) + E * 0.5, v * 0.34); this.string(m, sway(i + 2), v * 0.42); } // a long note is kept alive
      if (line === 1 || k >= 16) this.bell(m + (m > 80 ? 0 : 12), sway(i) + 0.01, (l > 1 ? 0.42 : 0.26) * (0.6 + 0.4 * full));
    }
    if (n >= 2) this.pad(ch, t, 0.24 + 0.22 * full, 0.7, line ? 0.3 : 0.12, E * 6); else this.chord = ch;
    if (!intro && bar === 0) this.strike([62], 'chime', 62, sway(0), 0.16, { to: this.dry, wet: 1, cut: 6000 });
    return E * 6;
  }
  private bow(set: number[], name: string, m: number, t: number, level: number, attack: number, wet: number): Bow | null {
    const near = nearest(set, m), buf = this.e.lib.get(`${name}.${near}`);
    if (!buf) return null;
    const c = this.e.ctx, src = c.createBufferSource(), g = c.createGain(), w = c.createGain(), at = Math.max(t, c.currentTime);
    src.buffer = buf; src.loop = true; src.playbackRate.value = midi(m) / midi(near);
    g.gain.setValueAtTime(0, at); g.gain.setTargetAtTime(level, at, attack / 2.6); w.gain.value = wet;
    src.connect(g).connect(this.dry); g.connect(w).connect(this.wet);
    src.start(at, this.rng.next() * buf.duration * 0.9);
    this.busy.add(src);
    src.onended = () => { this.busy.delete(src); g.disconnect(); w.disconnect(); };
    return { g, src, level };
  }
  private lift(b: Bow, t: number, tau: number): void { b.g.gain.setTargetAtTime(0, t, tau); b.src.stop(t + tau * 7); }

  /** New harmony under everything: the players change bows, a little apart from each other. */
  private pad(ch: Chord, t: number, level: number, attack: number, halo: number, len: number): void {
    for (const p of this.pads) this.lift(p, t + this.rng.range(0, 0.18), 0.75);
    this.pads = [];
    for (const h of this.halos) this.lift(h, t + 0.3, 1.3);
    this.halos = [];
    this.chord = ch;
    if (level > 0.02) {
      const n = ch.pad.length;
      ch.pad.forEach((m, i) => {
        const b = this.bow(STRINGS, 'strings', m, t + this.rng.range(0, 0.22), level * 0.3 * lerp(1.05, 0.72, i / n), attack, 0.75);
        if (!b) return;
        // a slow swell inside the bar, never a flat organ
        b.g.gain.setTargetAtTime(b.level * 1.28, t + len * 0.42, len * 0.16); b.g.gain.setTargetAtTime(b.level * 0.86, t + len * 0.72, len * 0.2);
        this.pads.push(b);
      });
      const low = this.bow(STRINGS, 'strings', Math.max(ch.b, 31), t, level * 0.3, attack * 1.2, 0.4);
      if (low) this.pads.push(low);
    }
    if (halo > 0.02) for (const m of [ch.pad[1] + 12, ch.pad[ch.pad.length - 1] + (ch.pad[ch.pad.length - 1] < 70 ? 12 : 0)]) { const h = this.bow(HALO, 'halo', m, t + 0.2, halo * 0.14, attack * 1.7, 1.2); if (h) this.halos.push(h); }
  }
  /** Stop everything that is sounding. */
  private silence(t: number, tau: number): void {
    for (const p of [...this.pads, ...this.halos]) this.lift(p, t, tau);
    this.pads = []; this.halos = [];
    this.fade(t, 0, tau);
    this.bars = [];
  }
  private open(t: number, tau = 0.02): void { this.fade(t, 1, tau); }
  private fade(t: number, v: number, tau: number): void { for (const [g, k] of [[this.dry.gain, 1], [this.e.hallGate.gain, MUSIC]] as const) { g.cancelScheduledValues(t); g.setTargetAtTime(v * k, t, tau); } }

  /** Pitches that fit right now, low to high; tools play in the key of the moment. */
  tones(lo: number, hi: number): number[] {
    const pc = new Set(this.chord.pad.map((m) => m % 12)), mode = SCENES[this.scene].mode, r: number[] = [];
    for (let m = lo; m <= hi; m++) { const k = (m - 62 + 120) % 12; if (pc.has(m % 12) || (mode.includes(k) && [0, 2, 4, 7, 9].includes(k))) r.push(m); }
    return r;
  }

  /** The tone of the chord under everything that lies closest to m, in any octave. */
  near(m: number): number { let r = m, d = 99; for (const p of [this.chord.b, ...this.chord.pad]) for (let q = (p % 12) + 12; q < 100; q += 12) if (Math.abs(q - m) < d) { d = Math.abs(q - m); r = q; } return r; }

  /* ---------- form ---------- */
  private degree(d: number, mode: number[]): number { return 62 + 12 * Math.floor(d / 7) + mode[((d % 7) + 7) % 7]; }
  private pick(x: Ears): SceneName {
    if (x.zoom > 0.5 || x.air < 0.16) return 'space';
    const since = this.e.now - this.hit;
    if (since < 600 && !this.healed) return since > 34 && (x.dust < 0.3 || since > 75) ? 'rebirth' : 'after';
    return x.day > 0.4 ? 'day' : x.day > -0.1 ? 'gold' : 'night';
  }
  /** Lays out the next stretch of bars: usually theme, echo, wandering, breathing; then a pause. */
  private plan(s: Scene, first: boolean): void {
    const slow = this.scene === 'space' || this.scene === 'after' || this.scene === 'night', name = this.scene;
    const themeBars = (from: number, to: number): void => { for (let b = from; b < to; b++) this.bars.push({ chord: s.theme[b], kind: 'theme', last: b === to - 1, tones: THEME.filter((n) => n[1] >= b * 4 && n[1] < b * 4 + 4).map(([d, at, len]) => [d + s.oct, at - b * 4, len]) }); };
    const free = (kind: 'echo' | 'wander' | 'breathe'): void => {
      const prog = this.rng.pick(s.plans), at = this.rng.int(4) * 8, phrase = THEME.filter((n) => n[1] >= at && n[1] < at + 8).map(([d, a, l]) => [d, a - at, l] as Tone), shift = kind === 'echo' ? 0 : this.rng.pick([-3, -2, 1, 2, 3]);
      prog.forEach((chord, b) => {
        const tones = kind === 'breathe' || b >= 2 && kind === 'echo' ? [] : phrase.filter((n) => n[1] >= (b % 2) * 4 && n[1] < (b % 2) * 4 + 4).map(([d, a, l]) => {
          let q = d + s.oct + shift + (b >= 2 ? this.rng.pick([0, 1, -1]) : 0);
          if (l >= 2) for (const k of [0, -1, 1, -2, 2]) if (chord.pad.some((m) => m % 12 === this.degree(q + k, s.mode) % 12)) { q += k; break; } // long notes belong to the chord
          return [q, a % 4, l] as Tone;
        });
        this.bars.push({ chord, kind, tones, last: b === prog.length - 1 });
      });
    };
    if (name === 'rebirth') { themeBars(0, 8); free('echo'); this.healed = true; return; }
    if (name === 'after') { if (first) free('breathe'); themeBars(0, 2); free('breathe'); return; }
    if (first && name !== 'space') themeBars(0, 8);
    else if (this.statement++ % 2 === (name === 'space' ? 0 : 1)) themeBars(0, slow ? 4 : 8);
    else free('echo');
    free(slow ? 'breathe' : 'wander');
    if (this.rng.next() < 0.5) free('breathe');
  }

  private bar(b: Bar, t: number, s: Scene, x: Ears): number {
    const stretch = 1 + (b.last ? 0.09 : 0) + 0.018 * this.rng.gauss(), beat = (60 / s.bpm) * stretch, len = beat * 4, theme = b.kind === 'theme', quiet = b.kind === 'breathe' ? 0.75 : 1;
    this.pad(b.chord, t, s.bow * (theme ? 1.12 : 0.92) * quiet, Math.min(2.6, len * 0.55), s.halo, len);
    // left hand
    const arp = [b.chord.b < 36 ? b.chord.b + 12 : b.chord.b, ...b.chord.pad], pat = this.rng.pick(s.left > 0.6 ? LEFT : THIN);
    if (s.left > 0.05) pat.forEach((i, k) => { if (i < 0 || (i > 0 && this.rng.next() > s.left) || i >= arp.length) return; this.key(arp[i], t + k * beat * 0.5 + (k % 2 ? 0.012 : 0), s.soft * (i === 0 ? 0.62 : 0.4 + 0.05 * k * (k < 4 ? 1 : 0.4)) * (b.kind === 'breathe' ? 0.9 : 1)); });
    if (this.rng.next() < (this.scene === 'space' || this.scene === 'after' ? 0.7 : 0.22)) this.key(Math.max(26, b.chord.b), t + 0.006, s.soft * 0.72);
    // right hand
    for (const [d, at, l] of b.tones) {
      if (!theme && this.rng.next() > s.right) continue;
      const m = this.degree(d, s.mode), when = t + at * beat + 0.014, arch = 0.86 + 0.24 * smooth(0, 3, at) + (l >= 2 ? 0.08 : 0), v = s.soft * arch * (theme ? 1.12 : 0.86);
      if (this.scene !== 'space' || this.rng.next() < 0.75) this.key(m, when, v);
      if (this.rng.next() < s.glass * (theme ? 0.95 : 0.6)) this.bell(m + (m < 70 ? 24 : 12), when + 0.02, (this.scene === 'space' ? 0.75 : 0.4) * v);
      if (this.scene === 'rebirth' || (this.scene === 'space' && theme)) { const h = this.bow(STRINGS, 'strings', m - (m > 81 ? 12 : 0), when - 0.05, 0.15 * s.bow, 0.5, 0.9); if (h) this.lift(h, when + l * beat + 0.1, 0.28); }
      if (this.scene === 'gold' && l >= 2 && this.rng.next() < 0.3) this.key(m - 5, when + 0.03, v * 0.55); // a second voice now and then
    }
    // stars: rare high glass between the lines
    if (s.glass > 0.3) for (let k = 0; k < 6; k++) if (this.rng.next() < s.glass * 0.34) this.bell(this.rng.pick(b.chord.pad) + this.rng.pick([24, 24, 36]), t + (k + 0.5) * (len / 6) + this.rng.gauss() * 0.05, this.rng.range(0.12, 0.34));
    void x;
    return len;
  }

  private wide = 1;
  /** A cut in a film: the fear of the last shot does not follow into the next. Somewhere peaceful the music is back at once, under a catastrophe it keeps quiet. */
  cut(t: number, wild: boolean): void {
    if (!wild && this.state !== 'dread' && this.state !== 'hush') return;
    this.silence(t, 0.2); this.state = 'hush'; this.mark = t + (wild ? 7 : 0.3); if (!wild) this.healed = true;
  }
  /* ---------- the story ---------- */
  cue(name: string, t: number, d: { eta?: number; wait?: number; space?: boolean; ago?: number } = {}): void {
    if (name === 'fall') { // the camera lets go of space; about seven seconds until the grass
      this.state = 'fall'; this.mark = t; this.stage = 0; this.open(t); this.scene = 'space';
      this.pad(S1, t, 0.62, 2.4, 0.5, 3);
      this.key(26, t + 0.02, 0.62); this.key(38, t + 0.05, 0.5); this.key(57, t + 0.09, 0.3);
      const run = [90, 88, 85, 81, 78, 76, 73, 69, 66, 64, 61, 57, 54, 52, 50];
      let at = t + 0.5, gap = 0.62;
      run.forEach((m, i) => { this.bell(m + (m < 62 ? 12 : 0), at, 0.3 + 0.3 * (i / run.length)); if (i > 5) this.key(m, at + 0.01, 0.16 + 0.018 * i); at += gap; gap = Math.max(0.24, gap * 0.92); });
    } else if (name === 'launch') {
      this.silence(t, 0.5);
      this.state = 'dread'; this.mark = t;
      const low = [this.bow(STRINGS, 'strings', 38, t + 0.7, 0, 1, 0.6), this.bow(STRINGS, 'strings', 39, t + 1.4, 0, 1, 0.6), this.bow(STRINGS, 'strings', 32, t + 0.7, 0, 1, 0.5)];
      this.open(t + 0.65, 0.25);
      const eta = d.eta ?? 6;
      low.forEach((b, i) => { if (!b) return; b.g.gain.cancelScheduledValues(t); b.g.gain.setValueAtTime(0.0001, t + 0.7); b.g.gain.exponentialRampToValueAtTime([0.55, 0.4, 0.6][i], t + Math.max(1.5, eta)); b.src.playbackRate.setTargetAtTime(b.src.playbackRate.value * 1.06, t + eta * 0.35, eta * 0.5); this.pads.push(b); });
    } else if (name === 'impact') {
      this.silence(t, 0.012);
      for (const s of this.busy) try { s.stop(t + 0.12); } catch { /* already over */ }
      this.state = 'hush'; this.hit = t; this.healed = false; this.stage = 0;
      this.mark = t + (d.space ? 3.6 : 6.5 + (d.wait ?? 0));
      if (d.space) { this.open(t + 0.13, 0.005); this.key(26, t + 0.16, 1); this.key(38, t + 0.16, 0.9); this.key(33, t + 0.17, 0.7); } // space carries no sound: only the score knows
    } else if (name === 'mend') { // the wound closes: one wide warm chord, and out of it the theme that belongs to things that grow again
      this.silence(this.e.now, 0.12); this.open(t, 0.02); this.scene = 'rebirth'; this.state = 'play'; this.healed = true;
      this.pad(D9, t, 0.95, 1.1, 0.6, 5); [[26, 0.55, 0], [38, 0.55, 0.02], [45, 0.36, 0.05], [50, 0.36, 0.09], [57, 0.34, 0.14], [62, 0.34, 0.2], [66, 0.36, 0.27], [69, 0.34, 0.35], [76, 0.36, 0.45]].forEach(([m, v, dt]) => this.key(m, t + dt, v));
      this.next = t + 6.45; this.plan(SCENES.rebirth, true); // when the light has come home
    } else if (name === 'feast') {
      this.silence(this.e.now, 0.3); this.scene = 'night'; this.state = 'feast'; this.healed = true; this.stage = d.ago ? 18 : 0; // a film that opens in the middle of it finds everybody playing, at the beginning of the tune
      this.next = Math.max(t, this.e.ctx.currentTime + 0.02); this.open(this.next); this.mark = this.next;
    } else if (name === 'rebirth' || name in SCENES) {
      if (t > this.e.now + 0.5) this.silence(this.e.now, 0.35); // make room first
      this.scene = name as SceneName; this.bars = []; this.state = 'play'; this.next = Math.max(t + 0.05, this.e.ctx.currentTime); this.open(t); this.plan(SCENES[this.scene], true);
    }
  }

  tick(t: number, x: Ears): void {
    const ahead = t + 0.24, wide = this.scene === 'space' && x.air < 0.5 ? 1.9 : 1;
    if (wide !== this.wide) { this.wide = wide; this.wet.gain.setTargetAtTime(wide, t, 0.5); } // out there the hall has no walls
    if (this.state === 'off') { if (x.calm) { this.state = 'play'; this.scene = this.pick(x); this.next = t + 1.2; this.plan(SCENES[this.scene], true); } return; }
    if (this.state === 'fall') {
      const u = t - this.mark, down = x.zoom < 0.035 && x.alt < 9;
      if (this.stage === 0 && u > 2.5) { this.stage = 1; this.pad(G9, t, 0.7, 1.3, 0.4, 2.2); this.key(31, t, 0.5); this.key(43, t + 0.03, 0.4); }
      if (this.stage === 1 && u > 4.7) { this.stage = 2; this.pad(A9, t, 0.78, 1, 0.3, 2.2); this.key(33, t, 0.55); this.key(45, t + 0.03, 0.44); }
      if ((down && u > 1) || u > 11) { // feet on the ground: home
        this.scene = this.pick(x); this.pad(this.scene === 'night' ? Bm9 : D9, t, 0.5, 0.8, 0.2, 4);
        for (const [m, v, dt] of [[26, 0.6, 0], [38, 0.56, 0.02], [50, 0.34, 0.05], [57, 0.3, 0.09], [66, 0.32, 0.14]]) this.key(m, t + dt, v);
        this.state = 'play'; this.bars = []; this.plan(SCENES[this.scene], true); this.next = t + (60 / SCENES[this.scene].bpm) * 3;
      }
      return;
    }
    if (this.state === 'feast') {
      const on = x.om.some((o) => o.k === 'feast' && o.ph < 2) || t - this.mark < 2;
      while (this.next < ahead) {
        if (on) { this.next += this.skip(this.stage++, this.next); continue; }
        // the last lantern is out of sight: one chord, and the night has the valley back
        this.pad(D9, this.next, 0.4, 0.5, 0.4, 5); this.beat(0, this.next, 0.7); [38, 50, 57, 62, 66, 74].forEach((m, i) => this.string(m, this.next + i * 0.035, 0.34)); this.bell(86, this.next + 0.25, 0.4);
        this.state = 'hush'; this.mark = this.next + 6; for (const q of [...this.pads, ...this.halos]) this.lift(q, this.next + 2.4, 1.2); this.pads = []; this.halos = []; return;
      }
      return;
    }
    if (this.state === 'dread') { if (t - this.mark > 22) { this.silence(t, 1); this.state = 'hush'; this.mark = t + 2; this.healed = true; } return; } // it missed us
    // Who leaves the burning place for space while the ears still ring: up there the score opens at once.
    if (this.state === 'hush' && t < this.mark && t - this.hit > 1.6 && x.air < 0.34 && x.alt > 90) { this.state = 'play'; this.open(t, 0.05); this.scene = 'space'; this.bars = []; this.pad(S1, t, 0.8, 2.2, 0.6, 5); this.key(26, t + 0.05, 0.75); this.key(38, t + 0.09, 0.6); this.key(57, t + 0.16, 0.32); this.next = t + 2.4; this.plan(SCENES.space, true); return; }
    if (this.state === 'hush') { if (t < this.mark) return; this.state = 'play'; this.open(t); this.scene = this.pick(x); this.next = t; this.bars = []; this.plan(SCENES[this.scene], true); }
    const want = this.pick(x);
    if (want !== this.scene && (this.bars.length === 0 || want === 'space' || this.scene === 'space' || want === 'rebirth')) {
      // leaving or entering space answers at once; the light of the day changes the music only between two thoughts
      this.scene = want; this.bars = []; this.next = Math.min(this.next, t + 1.1); this.plan(SCENES[want], want === 'rebirth' || want === 'after');
    }
    while (this.next < ahead) {
      const s = SCENES[this.scene], b = this.bars.shift();
      if (b) { this.next += this.bar(b, this.next, s, x); continue; }
      const p = this.rng.range(s.pause[0], s.pause[1]);
      if (p > 4) { for (const q of this.pads) this.lift(q, this.next + 0.5, 1.6); for (const q of this.halos) this.lift(q, this.next + 1, 2); this.pads = []; this.halos = []; }
      this.next += p;
      this.plan(s, false);
    }
  }
  get now(): SceneName { return this.scene; }
  static readonly level = db(0);
}
