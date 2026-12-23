/** Fills the bank in the background, most wanted sounds first. Whatever is not ready yet simply does not sound yet. */
import BankWorker from './bank/worker?worker&inline';
import { NAMES, render } from './bank';

export class Library {
  private m = new Map<string, AudioBuffer>();
  private waiting = new Map<string, Array<(b: AudioBuffer) => void>>();
  private variants = new Map<string, number>();
  readonly done: Promise<void>;
  private started = false;
  private finish!: () => void;
  ms = 0;

  /** A telephone gets two takes of everything that has more (four of a step): nearly a third less to compute and to keep in memory. */
  private readonly names: string[];
  constructor(private lite: boolean) { this.done = new Promise((r) => (this.finish = r)); this.names = lite ? NAMES.filter((n) => !(n.startsWith('step.') ? /\.[4-9]$/ : /\.[2-9]$/).test(n) || /^(splash|thunder|cricket)\./.test(n)) : NAMES; }

  /** Safe to call twice. gentle = one worker only, until more(): while the shaders compile the planet needs the processor more than we do. */
  fill(gentle = false): void {
    if (this.started) { if (!gentle) this.more(); return; }
    this.started = true;
    const t0 = performance.now(), todo = [...this.names], n = Math.max(1, Math.min(this.lite ? 2 : 4, (navigator.hardwareConcurrency || 4) - 2));
    let open = todo.length, alive = 0;
    const got = (name: string, sr: number, ch: Float32Array[]): void => {
      const b = new AudioBuffer({ length: ch[0].length, numberOfChannels: ch.length, sampleRate: sr });
      ch.forEach((a, i) => b.copyToChannel(a as Float32Array<ArrayBuffer>, i));
      this.m.set(name, b);
      for (const f of this.waiting.get(name) ?? []) f(b);
      this.waiting.delete(name);
      if (--open === 0) { this.ms = performance.now() - t0; this.finish(); }
    };
    // No workers (strict sandbox): one sound per idle slice on this thread. Slower, still complete.
    const alone = (): void => { const name = todo.shift(); if (!name) return; const c = render(name, this.lite); got(name, c.sr, c.ch); setTimeout(alone, 60); };
    const lost = (name?: string): void => { if (name) todo.unshift(name); if (--alive === 0) alone(); };
    const hire = (): void => {
      if (!todo.length) return;
      let cur: string | undefined;
      alive++;
      try {
        const w = new BankWorker(), next = (): void => { cur = todo.shift(); if (cur) w.postMessage({ name: cur, lite: this.lite }); else w.terminate(); };
        w.onmessage = (e: MessageEvent<{ name: string; sr: number; ch: Float32Array[] }>) => { got(e.data.name, e.data.sr, e.data.ch); next(); };
        w.onerror = (e) => { e.preventDefault(); w.terminate(); lost(cur); };
        next();
      } catch { lost(cur); }
    };
    this.more = () => { this.more = () => {}; for (let i = 1; i < n; i++) hire(); };
    hire();
    if (!gentle) this.more();
  }
  /** Everybody to work. */
  more = (): void => {};

  get(name: string): AudioBuffer | undefined { return this.m.get(name); }
  when(name: string, fn: (b: AudioBuffer) => void): void {
    const b = this.m.get(name);
    if (b) fn(b); else this.waiting.set(name, [...(this.waiting.get(name) ?? []), fn]);
  }
  /** How many takes 'step.grass' has. */
  takes(base: string): number {
    let n = this.variants.get(base);
    if (n === undefined) { n = this.names.filter((x) => x.startsWith(base + '.') && !Number.isNaN(Number(x.slice(base.length + 1)))).length; this.variants.set(base, n); }
    return n;
  }
  get size(): number { return this.m.size; }
}
