/**
 * What is this planet drawn with? The name of the card is the first guess; the time it really needs for a known piece of work (the ground
 * of the planet, src/sim/land.ts) has the last word. A graphics card of its own is never called weak, and in doubt everything stays as it
 * is on a good one: high, with the governor watching.
 */
export type Kind = 'card' | 'middle' | 'chip' | 'soft' | 'unknown'; // a card of its own; fast chips; chips inside a processor; no graphics hardware at all
export type Class = 'strong' | 'middle' | 'weak';

export function kindOf(name: string): Kind {
  const n = name.replace(/\((?:R|TM)\)/gi, ' ').replace(/\s+/g, ' ');
  if (/swiftshader|llvmpipe|softpipe|basic render|software|\bwarp\b/i.test(n)) return 'soft';
  if (/tegra/i.test(n)) return 'middle';
  if (/nvidia|geforce|quadro/i.test(n)) return 'card';
  if (/radeon|\bamd\b|\bati\b/i.test(n)) {
    if (/\bor similar/i.test(n)) return /hd 3200/i.test(n) ? 'chip' : 'unknown'; // Firefox tells only the family, and calls the chips by the name of a big card
    if (/\b[6-9]\d0M\b/i.test(n) && !/\bRX\b|\bHD\b|\bR[579]\b/i.test(n)) return 'middle';
    if (/vega \d{1,2} graphics/i.test(n) || /vega (3|6|7|8|9|10|11)\b/i.test(n) || /radeon (r\d )?graphics/i.test(n)) return 'chip';
    return /\b(RX|Pro|FirePro|VII|Vega (56|64|Frontier)|R[79] (2|3|M?\d)\w*|HD [5-8][789]\d0)\b/i.test(n) ? 'card' : 'unknown';
  }
  if (/\barc\b/i.test(n)) return /\barc (pro )?[AB]\d{2,3}M?\b/i.test(n) ? 'card' : 'middle';
  if (/intel|\biris\b|\bu?hd graphics/i.test(n)) return 'chip';
  if (/apple/i.test(n)) return 'middle';
  if (/adreno.*?\b([78]\d\d|X\d)|immortalis|mali-g7\d\d|xclipse/i.test(n)) return 'middle';
  if (/adreno|mali|powervr|videocore|vivante/i.test(n)) return 'chip';
  return 'unknown';
}

/** ratio: how many times longer than an RTX 4060 Ti; 0 = not measured (yet). */
export function classOf(kind: Kind, ratio: number): Class {
  if (kind === 'card') return 'strong';
  if (kind === 'soft') return 'weak';
  if (!ratio) return kind === 'chip' ? 'weak' : kind === 'middle' ? 'middle' : 'strong';
  if (kind === 'unknown') return ratio >= 9 ? 'weak' : 'strong';
  if (kind === 'chip') return ratio >= 6 ? 'weak' : 'middle'; // a chip that measures fast may well climb to the top, but it begins in the middle
  return ratio >= 8 ? 'weak' : ratio >= 3.5 ? 'middle' : 'strong';
}

const GUESS: Record<Kind, number> = { card: 1.5, middle: 6, chip: 25, soft: 60, unknown: 5 };

export const count = (key: string): number => { try { return Number(sessionStorage.getItem(key)) || 0; } catch { return 0; } };

/** A telephone: fingers, a small screen, and no graphics card of its own. `?phone` = treat this computer as one. Asked once, before anything is built. */
function pocket(kind: Kind): boolean {
  if (typeof window === 'undefined') return false;
  if (/[?&]phone\b/.test(location.search)) return true;
  return kind !== 'card' && matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
}

/** One page, one card. main.ts and src/gl fill it in, src/ui reads it. */
export const card = {
  name: '', kind: 'unknown' as Kind, cls: 'strong' as Class,
  ratio: 0, // measured
  factor: 1, // what the start-up reckons with: a guess first, then the measurement
  gone: false, // the graphics are away right now
  built: false, // everything is there, also what comes after the first picture
  seenAt: 0, builtAt: 0, // ms since the page was asked for
  lost: count('mote-lost'), // how often the browser took the graphics away in this tab
  hurt: count('mote-hurt'), // ... while somebody was looking: this card gets the lightest picture
  now: { quality: '', sharp: 1, lean: false, size: '', frame: 0 },
  phone: false, // half the maps, a quarter of the memory, a ladder of its own (governor.ts), a picture that is measured in CSS pixels (main.ts)
  busy: 0, // ms from the start of a frame until the graphics chip was done with it, as far as the page can see (phones only)
  every: 0, // ms that a frame should take at least: 0 = as fast as the screen, 33 = an even thirty for a phone that cannot hold sixty
  meet(name: string): void { this.name = name; this.kind = kindOf(name); this.cls = classOf(this.kind, 0); this.factor = GUESS[this.kind]; this.phone = pocket(this.kind); },
  measured(ratio: number): void { this.ratio = ratio; this.factor = Math.max(0.5, ratio); this.cls = classOf(this.kind, ratio); },
};
