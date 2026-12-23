/**
 * Keeps the planet fluid on the machine it finds itself on, by the only honest measure: the time between two frames the visitor
 * really gets, averaged over two seconds.
 *  - Above 20 ms the picture is computed a little coarser, one small step at a time (several when it is bad); effects go only after that.
 *  - Below ten frames a second nobody waits two seconds: four such frames in a row are enough, and the step is a big one.
 *  - When it has been comfortable for a while it tries one step back up. If that step fails, the next try waits three times as long,
 *    so it settles instead of swinging.
 *  - If coarser pictures buy nothing (a 30 Hz screen, a battery limit, another program), it gives the sharpness back and rests.
 * Pure logic, no DOM: tools/scripts/governor-test.mjs runs it against simulated machines. A hidden tab must not be fed (src/ui sees to it).
 */
import type { Quality } from '../contracts';
import { card } from './card.ts';

export interface Grade { quality: Quality; sharp: number; lean?: boolean } // sharp = resolution on top of what the quality itself uses; lean = Frame.lean
/** From best to cheapest. No neighbour differs by more than about a tenth in sharpness, so a change is hard to see. The lean ones are for chips inside a processor. */
export const LADDER: Grade[] = [
  { quality: 'high', sharp: 1 }, { quality: 'high', sharp: 0.9 }, { quality: 'high', sharp: 0.81 }, { quality: 'high', sharp: 0.73 },
  { quality: 'medium', sharp: 0.82 }, { quality: 'medium', sharp: 0.73 }, { quality: 'low', sharp: 0.87 }, { quality: 'low', sharp: 0.75 },
  { quality: 'low', sharp: 0.81, lean: true }, { quality: 'low', sharp: 0.72, lean: true }, { quality: 'low', sharp: 0.64, lean: true }, { quality: 'low', sharp: 0.57, lean: true }, // 0.49, 0.39, 0.31 and 0.24 megapixels on a full HD screen
];
/** Where a weak chip begins, and where one that has already failed once does. */
export const LEAN = LADDER.findIndex((g) => g.lean), LAST = LADDER.length - 1;
const stepOf = (q: Quality): number => Math.max(0, LADDER.findIndex((g) => g.quality === q));

/** A phone: the sparing passes always, sharp = share of a CSS pixel; src/render/post.ts makes a finer picture of it. A tenth more or less is hard to see, heat and stutter are not. */
export const POCKET: Grade[] = [1.1, 1, 0.92, 0.84, 0.76, 0.68, 0.6].map((sharp) => ({ quality: 'low', sharp, lean: true }));
const SIXTY = 16.6, THIRTY = 33.3;
/**
 * A phone warms up: what ran at sixty in the first minute does not in the fifth, and frames that come unevenly look worse than fewer even ones.
 * So: sixty while it can be held at a decent sharpness, else an even thirty (main.ts leaves out every other picture of the screen), and only
 * when thirty cannot be held either the picture gets coarser. card.busy tells how long a frame really took, so there is a way back up.
 */
class Pocket {
  at: number;
  private sum = 0; private count = 0; private settle = 2; private calm = 0; private bad = 0; private holes = 0; private late = 0;
  private wait = 12; private finer = 12; private tried: '' | 'sixty' | 'finer' = ''; private since = 0;
  constructor(start: number) { this.at = start; card.every = SIXTY; }
  get grade(): Grade { return POCKET[this.at]; }
  tick(ms: number): Grade | null {
    if (!(ms > 0)) return null;
    if (ms > HOLE && ++this.holes === 1) { this.sum = this.count = this.late = 0; return null; } else if (ms <= HOLE) this.holes = 0;
    const s = Math.min(ms, 2000) / 1000;
    this.bad = ms > BAD ? this.bad + 1 : 0;
    if (this.bad >= 4) { this.bad = 0; card.every = THIRTY; return this.go(this.at + (ms > 250 ? 4 : 2)); }
    if (this.settle > 0) { this.settle -= s; return null; }
    const even = card.every === THIRTY; if (ms > (even ? 39 : 21.5)) this.late++;
    this.since += s; this.sum += ms; this.count++;
    if (this.sum < WINDOW * 1000) return null;
    const mean = this.sum / this.count, uneven = this.late / this.count > 0.12; this.sum = this.count = this.late = 0;
    if (uneven || mean > (even ? 36 : 18.6)) {
      this.calm = 0;
      const early = this.tried && this.since < 9; // the last try was too much: back, and wait three times as long before the next
      if (early && this.tried === 'finer') { this.finer = Math.min(600, this.finer * 3); this.tried = ''; return this.go(this.at + 1); }
      if (early) this.wait = Math.min(600, this.wait * 3);
      this.tried = '';
      if (even) return this.go(this.at + (mean > 70 ? 3 : mean > 46 ? 2 : 1));
      if (mean < 21.5 && this.at < 4) return this.go(this.at + 1); // nearly: a little coarser may be all it takes
      card.every = THIRTY; this.settle = 0.5; return null;
    }
    this.calm += WINDOW;
    if (even && card.busy > 0 && this.calm >= this.wait * (card.busy < 13.5 ? 1 : card.busy < 25 ? 3 : 1e9)) /* a chip with little to do runs slowly, so its answer is only half the truth */ { this.calm = this.since = 0; this.tried = 'sixty'; card.every = SIXTY; this.settle = 0.5; return null; }
    if (this.at > 0 && this.calm >= this.finer && card.busy > 0 && card.busy < (even ? 24 : 12.5)) { this.calm = this.since = 0; this.tried = 'finer'; return this.go(this.at - 1); }
    return null;
  }
  private go(to: number): Grade | null { const was = this.at; this.at = Math.max(0, Math.min(POCKET.length - 1, to)); if (this.at === was) return null; this.settle = 0.5; return this.grade; }
}

const WINDOW = 2, LIMIT = 20, EASY = 17.6, BAD = 100, HOLE = 400; // s, then ms

export class Governor {
  private at: number;
  private readonly top: number;
  private sum = 0;
  private count = 0;
  private settle = 1.5; // s that do not count: start-up, new picture size
  private calm = 0;
  private wait: number[]; // s of calm needed before trying this step again
  private climbed = false; // the last change was a try upwards
  private mark: { step: number; ms: number; tries: number } | null = null; // where the descent began, to see whether it helps at all
  private rest = 0;
  private restNext = 30;
  private bad: number[] = []; // very slow frames in a row
  private holes = 0; // frames so long that one alone means nothing: a file dialog, a sleeping computer

  private readonly pocket: Pocket | null = null;

  /** start: a quality, or a step of the LADDER. best: the quality it may climb to. */
  constructor(start: Quality | number, best?: Quality) {
    card.every = 0; if (card.phone) this.pocket = new Pocket(start === LAST ? POCKET.length - 2 : start === LEAN ? 3 : 2); // failed once, measured weak, or a good one
    this.at = typeof start === 'number' ? Math.max(0, Math.min(LAST, start)) : stepOf(start);
    this.top = Math.min(this.at, best ? stepOf(best) : this.at);
    this.wait = LADDER.map(() => (this.at > this.top ? 4 : 10)); // begun low on a guess: find out soon what it can really do
  }

  get grade(): Grade { return this.pocket?.grade ?? LADDER[this.at]; }

  /** Feed the time between two frames in ms. Returns the new grade when it changes, else null. */
  tick(ms: number): Grade | null {
    if (this.pocket) return this.pocket.tick(ms);
    if (!(ms > 0)) return null;
    if (ms <= HOLE) this.holes = 0; else if (++this.holes === 1) { this.sum = this.count = 0; this.bad.length = 0; return null; }
    const s = Math.min(ms, 2000) / 1000;
    if (this.rest > 0) { this.rest -= s; return null; }
    if (ms > BAD) this.bad.push(ms); else this.bad.length = 0;
    if (this.bad.length >= 4) { // the first one may still be the change itself
      const mean = (this.bad[1] + this.bad[2] + this.bad[3]) / 3;
      this.bad.length = this.sum = this.count = 0;
      return this.slow(mean, this.at >= LEAN ? (mean > 250 ? 3 : 2) : mean > 250 ? LEAN - this.at : 5);
    }
    if (this.settle > 0) { this.settle -= s; return null; }
    this.sum += ms; this.count++;
    if (this.sum < WINDOW * 1000) return null;
    const mean = this.sum / this.count;
    this.sum = this.count = 0;

    if (mean > LIMIT) return this.slow(mean, mean > 42 ? 3 : mean > 28 ? 2 : 1);
    this.climbed = false;
    this.mark = null;
    if (mean < EASY && this.at > this.top) { if ((this.calm += WINDOW) >= this.wait[this.at - 1]) { this.climbed = true; return this.go(this.at - 1); } } else this.calm = 0;
    return null;
  }

  private slow(mean: number, steps: number): Grade | null {
    this.calm = 0;
    if (this.climbed) { this.wait[this.at] = Math.min(Math.max(30, this.wait[this.at] * 3), 600); this.climbed = false; return this.go(this.at + 1); } // too early: back at once
    if (!this.mark) this.mark = { step: this.at, ms: mean, tries: 0 };
    else if (++this.mark.tries >= 2 && mean > this.mark.ms * 0.94) { // nothing gained: the graphics card is not what is slow
      const back = this.mark.step;
      this.mark = null; this.rest = this.restNext; this.restNext = Math.min(this.restNext * 4, 1800);
      return this.go(back);
    }
    return this.go(this.at + steps);
  }

  private go(step: number): Grade | null {
    const to = Math.max(this.top, Math.min(LAST, step));
    this.calm = 0;
    if (to === this.at) return null;
    this.at = to;
    this.settle = 0.4;
    return this.grade;
  }
}
