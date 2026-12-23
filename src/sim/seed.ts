/**
 * ?seed=7 replaces chance by a fixed sequence, for every module: the same input then gives the same pictures (the film can be shot twice).
 * Import this before anything that rolls dice while it loads.
 */
const q = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('seed');
export const seeded = q !== null;
if (q !== null) {
  let s = (parseInt(q, 10) || 1) >>> 0;
  Math.random = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
