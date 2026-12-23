#!/usr/bin/env node
/** The quality governor against made-up machines:  node tools/scripts/governor-test.mjs   (Node 24 reads TypeScript itself) */
import { Governor, LADDER, LAST, LEAN as THIN, POCKET } from '../../src/perf/governor.ts';
import { card } from '../../src/perf/card.ts';

const SCALE = { low: 0.6, medium: 0.8, high: 1 }, FX = { low: 0.45, medium: 0.7, high: 1 }, LEAN = 0.5, MB = 0.55; // lean: half the work per pixel and a little over half of the fixed part
let k = 7; const rnd = () => (k = (k * 16807) % 2147483647) / 2147483647;
/** full = GPU ms for the best grade, base = part that does not depend on the resolution, hz = screen. */
function run(name, { full, base = 1.5, hz = 60, seconds = 240, load = () => 1, cap = 0, start = 'high', best, gaps = () => 0 }, check) {
  const g = new Governor(start, best), beat = 1000 / hz, log = []; let t = 0, change = 0, first = 0, frames = 0, late = 0, n = 0, sum = 0;
  while (t < seconds) {
    const q = g.grade, r = SCALE[q.quality] * q.sharp, gpu = (base * (q.lean ? MB : 1) + (full - base) * r * r * FX[q.quality] * (q.lean ? LEAN : 1)) * load(t) * (0.94 + 0.12 * rnd());
    const ms = Math.max(cap, Math.ceil(Math.max(gpu, 2) / beat - 0.02) * beat) + gaps(t, n); // vertical sync
    t += ms / 1000; n++; sum += ms; if (t > seconds - 60 && ms > 21) late++;
    const c = g.tick(ms); if (c) { change = t; if (!first) { first = t; frames = n; } log.push(`${t.toFixed(0)}s ${c.quality}${c.sharp === 1 ? '' : ' ' + c.sharp}${c.lean ? ' lean' : ''}`); }
  }
  const r = { step: LADDER.indexOf(g.grade), changes: log.length, last: change, late, mean: sum / n, first, frames, lean: !!g.grade.lean }, ok = check(r);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(34)} ends at ${g.grade.quality} ${g.grade.sharp}, ${log.length} changes, late frames in the last minute ${late}   ${log.slice(0, 9).join(', ')}${log.length > 9 ? ' …' : ''}`);
  return ok;
}
const all = [
  run('strong card, 60 Hz', { full: 9 }, (r) => r.step === 0 && r.changes === 0),
  run('strong card, 144 Hz', { full: 9, hz: 144 }, (r) => r.step === 0 && r.changes === 0),
  run('slightly too slow (19 ms of work)', { full: 19 }, (r) => r.step > 0 && r.step < 4 && r.late < 400),
  run('laptop (34 ms)', { full: 34 }, (r) => r.step >= 3 && r.late < 500),
  run('weak (90 ms)', { full: 90, base: 4 }, (r) => r.step >= 5 && r.late < 600),
  run('30 Hz screen', { full: 6, cap: 33.3 }, (r) => r.step === 0 && r.changes < 14),
  run('another program for one minute', { full: 11, load: (t) => (t > 60 && t < 120 ? 2.4 : 1) }, (r) => r.step === 0),
  run('busy moments (a power every 20 s)', { full: 11, load: (t) => (t % 20 < 5 ? 1.7 : 1) }, (r) => r.changes < 40),
  run('phone, starts at medium', { full: 60, base: 3, start: 'medium' }, (r) => r.step >= 4 && r.late < 700),
  run('chip taken for a card, 1 frame/s', { full: 1000, base: 90 }, (r) => r.lean && r.frames <= 5),
  run('chip taken for a card, 3 frames/s', { full: 330, base: 40 }, (r) => r.lean && r.frames <= 5),
  run('6 frames/s', { full: 160, base: 12 }, (r) => r.step >= 5 && r.frames <= 5),
  run('weak chip from the lean step', { full: 330, base: 14, start: THIN, best: 'high' }, (r) => r.lean && r.late < 700),
  run('hopeless: slow whatever it does', { full: 900, base: 400, start: THIN, best: 'high' }, (r) => r.lean),
  run('processor is the limit (90 ms)', { full: 9, cap: 90 }, (r) => r.step === 0),
  run('processor is the limit (160 ms)', { full: 9, cap: 160 }, (r) => r.step === 0 || r.changes < 12),
  run('good card taken for a chip: climbs', { full: 9, start: THIN, best: 'high' }, (r) => r.step === 0 && r.last < 90),
  run('begins at the bottom, climbs a little', { full: 60, base: 5, start: LAST, best: 'high' }, (r) => r.step < LAST && r.late < 700),
  run('one long pause a minute', { full: 9, gaps: (t, n) => (n % 3600 === 1800 ? 5000 : 0) }, (r) => r.step === 0 && r.changes === 0),
];
/** A phone: base + full * sharpness^2 = ms of work; heat makes everything slower with time. The picture comes on a beat of the screen, not before card.every has passed (main.ts). */
function phone(name, { full, base, hz = 120, heat = () => 1, seconds = 300, start = 'medium' }, check) {
  card.phone = true; card.busy = 0; const g = new Governor(start, 'medium'), beat = 1000 / hz, log = []; let t = 0, n = 0, changes = 0, was = card.every, odd = 0, last = 0, lateN = 0, lateMs = 0;
  while (t < seconds) {
    const work = (base + full * g.grade.sharp ** 2) * heat(t) * (0.92 + 0.16 * rnd()); let ms = beat; while (ms < work || (card.every && ms < card.every - 6.5)) ms += beat;
    card.busy = card.busy ? card.busy * 0.9 + work * 0.1 : work; t += ms / 1000; n++; if (Math.abs(ms - last) > 4) odd++; last = ms; if (t > seconds - 60) { lateN++; lateMs += ms; }
    const c = g.tick(ms); if (c || card.every !== was) { changes++; was = card.every; log.push(`${t.toFixed(0)}s ${Math.round(1000 / card.every)} fps ${g.grade.sharp}`); }
  }
  const r = { fps: Math.round(1000 / card.every), sharp: g.grade.sharp, step: POCKET.indexOf(g.grade), changes, uneven: odd / n, real: (1000 * lateN) / lateMs }, ok = check(r); card.phone = false; card.every = 0;
  console.log(`${ok ? 'PASS' : 'FAIL'}  phone: ${name.padEnd(27)} ends at ${r.fps} fps (${r.real.toFixed(0)} real), sharp ${r.sharp}, ${changes} changes, uneven frames ${(r.uneven * 100).toFixed(1)} %   ${log.slice(0, 9).join(', ')}`);
  return ok;
}
all.push(
  phone('fast (8 ms)', { full: 4, base: 4 }, (r) => r.fps === 60 && r.step === 0 && r.uneven < 0.02),
  phone('just sixty (15 ms)', { full: 6, base: 9 }, (r) => r.fps === 60 && r.uneven < 0.06),
  phone('like a good one of 2025 (22 ms)', { full: 8, base: 14 }, (r) => r.fps === 30 && r.real > 29 && r.uneven < 0.03),
  phone('the same at 60 Hz', { full: 8, base: 14, hz: 60 }, (r) => r.fps === 30 && r.real > 29 && r.uneven < 0.03),
  phone('fast, then hot (12 to 21 ms)', { full: 5, base: 7, heat: (t) => 1 + 0.75 * Math.min(1, t / 120) }, (r) => r.fps === 30 && r.uneven < 0.06),
  phone('slow (45 ms)', { full: 25, base: 20, start: THIN }, (r) => r.real > 28 && r.uneven < 0.12),
  phone('hopeless (90 ms)', { full: 40, base: 50, start: THIN }, (r) => r.step === POCKET.length - 1),
  phone('busy moments', { full: 5, base: 8, heat: (t) => (t % 30 < 6 ? 2 : 1) }, (r) => r.changes < 40),
);
process.exit(all.every(Boolean) ? 0 : 1);
