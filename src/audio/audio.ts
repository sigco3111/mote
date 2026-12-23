/** The planet's sound: public face. Listens to the bus, turns frames into numbers, runs the engine live or logs them (?film) for an offline render. */
import type { Bus, Events, Frame } from '../contracts';
import type { Vec3 } from '../math';
import { type Ears, Sense } from './ears';
import { overlap } from './dsp';
import { type Data, Engine, type Happening, ROOM, finish, fit } from './engine';
import { Library } from './library';

export interface Sound {
  start(): Promise<void>;
  setMuted(m: boolean): void;
  update(f: Frame): void;
  readonly stream: MediaStream | null;
  /** Small interface sounds and score cues by name. */
  cue?(name: string, data?: Data): void;
}
export interface Take { t: number; x: Ears; ev: Happening[] }

const HEARD: Array<keyof Events> = ['begin', 'step', 'jump', 'land', 'splash', 'tool', 'toolSelect', 'meteorLaunch', 'meteorEntry', 'impact', 'wave', 'lightning', 'thunder', 'power', 'firework', 'crowd', 'slowmo'];

export function createSound(bus: Bus): Sound {
  const q = new URLSearchParams(location.search), film = q.has('film'), lite = !film && matchMedia('(pointer: coarse)').matches;
  const lib = new Library(lite), sense = new Sense();
  let ctx: AudioContext | null = null, engine: Engine | null = null, master: GainNode | null = null, tap: MediaStreamAudioDestinationNode | null = null, muted = false, last: Frame | null = null, log: Take[] | null = null, clock = 0, held = false, waited = 0, told = false, missed: Array<[name: string, d: Data, at: number]> = [];
  let queue: Happening[] = [];
  sense.sync = film;

  for (const k of HEARD) bus.on(k, (e) => {
    if (!engine && !log) return;
    const d: Data = {};
    for (const [n, v] of Object.entries(e as Record<string, unknown>)) {
      if (Array.isArray(v) && last) { const [dist, pan, front] = Sense.where(last, v as Vec3); d.dist = dist; d.pan = pan; d.front = front; } else if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') d[n] = v;
    }
    if (k === 'tool' && d.first !== true) return; // holding is already in the ears
    if (held) missed.push([k, d, waited]); else queue.push([k, d]);
  });
  // Rendering the bank starts with the page, so that it is ready when the visitor lands.
  // Not while a film is shot: its sound is rendered afterwards on a page of its own, and the frames need the processor.
  if (!film) { if (!q.has('clean')) setTimeout(() => lib.fill(true), 0); bus.on('ready', () => lib.more()); }

  const sound: Sound = {
    async start() {
      if (film) return; // the film's sound is rendered afterwards
      if (ctx) { await ctx.resume(); return; }
      try { ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 }); } catch { ctx = new AudioContext(); }
      lib.fill();
      engine = new Engine(ctx, lib);
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 1;
      engine.out.connect(master).connect(ctx.destination);
      if (ctx.createMediaStreamDestination) { tap = ctx.createMediaStreamDestination(); engine.out.connect(tap); }
      const c = ctx;
      document.addEventListener('visibilitychange', () => {
        const m = master!.gain;
        if (document.hidden) { m.setTargetAtTime(0, c.currentTime, 0.06); setTimeout(() => { if (document.hidden) void c.suspend(); }, 350); } else void c.resume().then(() => m.setTargetAtTime(muted ? 0 : 1, c.currentTime, 0.25));
      });
      // The sound card can go away for a moment (headphones pulled, another program takes it). The browser stops the context then and says so once: keep asking.
      let left = 0;
      const again = (): void => { if (c.state === 'running' || c.state === 'closed' || --left < 0) return; if (!document.hidden) c.resume().catch(() => {}); setTimeout(again, 800); };
      c.addEventListener('error', () => { left = 40; setTimeout(again, 250); });
      navigator.mediaDevices?.addEventListener?.('devicechange', () => { left = Math.max(left, 5); setTimeout(again, 400); });
      await Promise.all([ctx.resume(), engine.ready]);
    },
    setMuted(m) { muted = m; if (ctx && master) master.gain.setTargetAtTime(m ? 0 : 1, ctx.currentTime, 0.03); },
    cue(name, data = {}) { if (engine || log) queue.push([name, data]); },
    update(f) {
      last = f;
      if (!engine && !log) return;
      const x = sense.read(f), ev = queue;
      queue = [];
      if (held) waited += f.realDt; else if (log) { log.push({ t: clock, x, ev }); clock += f.realDt; }
      // Whatever goes wrong in here, the planet must go on turning.
      if (engine && ctx && ctx.state === 'running') try { engine.frame(ctx.currentTime + 0.004, x, ev); } catch (e) { if (!told) { told = true; console.error('sound', e); } }
    },
    get stream() { return tap?.stream ?? null; },
  };

  /** Hooks for scripts: log a run, render it offline with the very same engine. */
  window.__SOUND = {
    lib, sound,
    get engine() { return engine; },
    record() { log = []; clock = 0; queue = []; },
    /** Time that passes unseen between two shots. Letting go tells the engine what is under way when the next one opens; cut: elsewhere, or later. */
    hold(v: boolean, cut = false) {
      held = v; queue = []; waited = v ? 0 : waited;
      if (!v) { if (cut) queue.push(['cut', {}]); for (const [name, d, at] of missed) queue.push(['joined', { ...d, name, ago: waited - at }]); }
      missed = [];
    },
    takes: () => log ?? [],
    async ready() { lib.fill(); await lib.done; return lib.ms; },
    async render(takes: Take[], seconds: number, tail = 0) {
      lib.fill();
      await lib.done;
      const rate = 48000, len = Math.ceil((seconds + tail) * rate), off = new OfflineAudioContext(8, len, rate), e = new Engine(off, lib, true);
      off.destination.channelInterpretation = 'discrete';
      e.out.connect(off.destination);
      const quantum = 128 / rate;
      let prev = -1;
      for (const k of takes) {
        const at = Math.max(prev + 1, Math.ceil(k.t / quantum - 1e-6));
        prev = at;
        if (at * quantum >= seconds + tail) break;
        if (at === 0) e.frame(0, k.x, k.ev); else void off.suspend(at * quantum).then(() => { e.frame(Math.max(k.t, off.currentTime), k.x, k.ev); void off.resume(); });
      }
      const s = await off.startRendering(), mix = new AudioBuffer({ numberOfChannels: 2, length: len, sampleRate: rate });
      for (let c = 0; c < 2; c++) mix.copyToChannel(s.getChannelData(c) as Float32Array<ArrayBuffer>, c);
      for (const [name, at, gate, g] of [['hall', 2, 6, ROOM.hall], ['valley', 4, 7, ROOM.valley]] as const) {
        const ir = fit(lib.get(name)!, rate), k = s.getChannelData(gate);
        for (let c = 0; c < 2; c++) { const w = overlap(s.getChannelData(at + c), ir.getChannelData(c)), d = mix.getChannelData(c); for (let i = 0; i < len; i++) d[i] += w[i] * k[i] * g; await new Promise((ok) => setTimeout(ok, 0)); }
      }
      const last = new OfflineAudioContext(2, len + 248, rate), src = last.createBufferSource();
      src.buffer = mix;
      await finish(last, src, last.destination);
      src.start();
      const b = await last.startRendering(), l = b.getChannelData(0).subarray(248), r = b.getChannelData(1).subarray(248), o = new Float32Array(l.length * 2); // 248 = the limiter's look-ahead
      for (let i = 0; i < l.length; i++) { o[i * 2] = l[i]; o[i * 2 + 1] = r[i]; }
      return o;
    },
  };
  return sound;
}

interface SoundHooks { lib: Library; sound: Sound; engine: Engine | null; record(): void; hold(v: boolean, cut?: boolean): void; takes(): Take[]; ready(): Promise<number>; render(takes: Take[], seconds: number, tail?: number): Promise<Float32Array> }
declare global { interface Window { __SOUND: SoundHooks } }
