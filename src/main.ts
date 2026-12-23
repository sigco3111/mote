/** Wires the modules together and runs the frame loop. */
import { createActor } from './actor/actor';
import { createInput } from './actor/input';
import { createSound } from './audio/audio';
import { Bus, type Drawable, type Frame, MIGHT, type Omen, type PointLight, type Quality } from './contracts';
import { createFlora } from './flora/flora';
import { createFolk } from './folk/folk';
import { createFx } from './fx/fx';
import { createContext, rest as nowTheRest, start } from './gl/gl';
import { openMail } from './gl/mail';
import { clamp, cross, dot, mad, mul4, norm, perspective, rotate, view, type Vec3 } from './math';
import { card } from './perf/card';
import { sorry, watch } from './perf/lost';
import { report, weigh } from './perf/report';
import { Debris } from './powers/debris';
import { Powers } from './powers/powers';
import { createRenderer } from './render/renderer';
import { createSim } from './sim/sim';
import { createUi } from './ui/ui';

const q = new URLSearchParams(location.search);
let paused = false;
const canvas = document.getElementById('view') as HTMLCanvasElement;
navigator.getGamepads?.(); // the first call waits for the browser: now it is quick, during the shader compile it took two seconds
watch(canvas, () => { paused = true; });
const gl = ((): ReturnType<typeof createContext> => { try { return createContext(canvas); } catch (e) { if (card.hurt) sorry(); throw e; } })(), bus = new Bus();
const mail = card.phone ? openMail(gl) : null;
const weight = q.has('info') ? weigh(gl) : null;
const sim = createSim(gl, bus), renderer = createRenderer(gl, bus), actor = createActor(gl, renderer, bus), input = createInput(canvas);
const flora = createFlora(gl, renderer, bus), fx = createFx(gl, renderer, bus), sound = createSound(bus);
let quality: Quality = (q.get('q') as Quality) || 'high', sharp = 1, lean = q.has('lean') || card.phone; // sharp: finer steps of resolution, lean: sparing passes; both moved by the governor (src/perf)
const SCALE: Record<Quality, number> = card.phone ? { low: 1, medium: 1.2, high: 1.5 } : { low: 0.6, medium: 0.8, high: 1 }; // a phone: of its CSS pixels, never all three times three real ones
const ui = createUi({ root: document.getElementById('ui')!, canvas, bus, input, sound, setQuality: (v, fine = 1, thin = false) => { if (v !== 'auto') { quality = v; sharp = fine; lean = thin || q.has('lean') || (card.phone && v !== 'high'); } } });
if (weight) report(gl, sim, weight);
const spell = (d: Drawable): boolean => d.name === 'explorer-effects'; // his magic burns right before the eye: over smoke and funnels, not under them
for (const d of [...actor.drawables.filter((d) => !spell(d)), ...flora.drawables, ...fx.drawables, ...actor.drawables.filter(spell)]) renderer.add(d);

const solids: Array<(pos: Vec3, radius: number) => Vec3> = [], collide = (p: Vec3, radius: number): Vec3 => solids.reduce((q, push) => push(q, radius), flora.collide(p, radius));
const powers = new Powers({
  gl, renderer, bus, emit: (e) => fx.parts.emit(e), volumes: fx.vols.sources, volumeGlsl: fx.vols.glsl, noise: fx.noise, atlas: flora.atlas, solids, depth: () => fx.vols.depth,
  debris: new Debris(gl, renderer, flora), uproot: flora.uproot, wreck: flora.wreck, mend: flora.mend,
});
powers.listen();
/** What the title screen can do without is built while the planet is already turning on it: first the powers, then the people. */
const late: Array<{ drawables: Drawable[]; update(f: Frame): void }> = [];
async function rest(): Promise<void> {
  const add = (d: Drawable): void => renderer.add(d);
  nowTheRest();
  await powers.load(() => start(), add);
  const folk = createFolk(gl, renderer, bus, flora);
  await start();
  folk.drawables.forEach(add); late.push(folk);
}

let sun: Vec3 = norm([0.75, 0.45, 0.5]), slow = 1, slowLeft = 0, time = 0, index = 0, last = performance.now(), size = '', wasUse = false;
bus.on('slowmo', (e) => { slow = e.scale; slowLeft = e.seconds; });
/** The sun on its way to where a power wants it (feast: into the evening, and back). */
let glide: { from: Vec3; to: Vec3; t: number; seconds: number; hold: number } | null = null;
bus.on('dusk', (e) => { glide = { from: sun, to: norm(e.sun), t: 0, seconds: Math.max(0.1, e.seconds), hold: e.hold }; });
function glideSun(dt: number): void {
  if (glide && (input.sunDrag[0] || input.sunDrag[1])) glide = null;
  if (!glide) return;
  glide.t += dt;
  const { from, to, t, seconds, hold } = glide, k = clamp(t / seconds, 0, 1), axis = cross(from, to), a = Math.acos(clamp(dot(from, to), -1, 1));
  sun = Math.hypot(...axis) > 1e-5 && k < 1 ? norm(rotate(from, norm(axis), a * k * k * (3 - 2 * k))) : to;
  if (t > seconds + hold) glide = null;
}
let started = q.has('play');
bus.on('begin', () => { started = true; });
const lights: PointLight[] = [], omens: Omen[] = [];
let cast: Frame['cast'] = null, forced: { tool: typeof input.tool; at: Vec3 } | null = null;

/**
 * The visitor moves the sun by hand. In view it sticks to the pointer. Out of view the whole sky turns with the pointer, and from
 * far out the lit side of the globe does. A drag keeps the way it started, so nothing flips halfway.
 */
let grip: 'sun' | 'sky' | 'globe' = 'sky', still = 1;
function dragSun(dt: number): void {
  const [x, y] = input.sunDrag.map((v) => v / 0.005); // CSS px, right and down
  input.sunDrag = [0, 0];
  still = x || y ? still : still + dt;
  if (!x && !y) return;
  const { fwd, up, fovY } = actor.cam, right = norm(cross(fwd, up)), head = cross(right, fwd), px = (2 * Math.tan(fovY / 2)) / Math.max(1, canvas.clientHeight);
  const ahead = dot(sun, fwd), sx = dot(sun, right) / ahead, sy = dot(sun, head) / ahead, wide = canvas.clientWidth * px * 0.55;
  if (still > 0.2) grip = ahead > 0 && Math.abs(sx) < wide && Math.abs(sy) < Math.tan(fovY / 2) * 1.1 ? 'sun' : actor.zoom > 0.5 ? 'globe' : 'sky';
  still = 0;
  if (grip === 'sun' && ahead > 0.05) sun = norm(mad(mad(fwd, right, sx + x * px), head, sy - y * px));
  else {
    const k = grip === 'globe' ? 2.4 / Math.max(1, canvas.clientHeight) : -4 * px;
    sun = norm(rotate(rotate(sun, head, x * k), right, y * k));
  }
}

function step(realDt: number): void {
  slowLeft -= realDt;
  const dt = realDt * (slowLeft > 0 ? slow : 1);
  time += dt;
  sun = norm(rotate(sun, [0, 1, 0], -dt * 0.004));
  glideSun(dt); dragSun(realDt);
  const dpr = card.phone ? 1 : Math.min(devicePixelRatio, 2), full = canvas.clientWidth * canvas.clientHeight * dpr * dpr;
  // A weak chip behind a 4K screen is still a weak chip: it never counts more than a full HD picture. (A good card gets every pixel.)
  const s = SCALE[quality] * sharp * (lean || card.cls === 'weak' ? Math.min(1, Math.sqrt((1920 * 1080) / Math.max(1, full))) : 1);
  const w = Math.max(2, Math.round(canvas.clientWidth * dpr * s)), h = Math.max(2, Math.round(canvas.clientHeight * dpr * s));
  // A phone puts its small pictures together into a finer one (src/render/post.ts), always of the same size.
  const up = card.phone ? Math.max(SCALE[quality], Math.min(devicePixelRatio, 1.6)) : 0, W = up ? Math.max(2, Math.round(canvas.clientWidth * up)) : w, H = up ? Math.max(2, Math.round(canvas.clientHeight * up)) : h;
  if (size !== `${w}x${h}` || canvas.width !== W || canvas.height !== H) { size = `${w}x${h}`; if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; } renderer.resize(w, h); }
  card.now.quality = quality; card.now.sharp = sharp; card.now.lean = lean; card.now.size = up ? `${size} into ${W}x${H}` : size; card.now.frame = index;
  actor.update(dt, input, sim, collide, omens);
  lights.length = 0; // the omens stay until powers.update: he who is animated before it has to see them as well
  const at = forced?.at ?? (input.use && started ? actor.aim : null), tool = forced?.tool ?? (input.tool === 'raise' && input.run ? 'dig' : input.tool), using = at !== null, first = using && !wasUse;
  if (using) cast = { tool, at, held: first || !cast ? 0 : cast.held + realDt, free: 0 };
  else if (cast) { cast.free += realDt; if (cast.free > 4) cast = null; }
  wasUse = using;
  const c = actor.cam;
  const f: Frame = {
    gl, time, dt, realDt, index: index++, width: w, height: h, cam: c,
    viewProj: mul4(perspective(c.fovY, w / h, c.near, c.far), view(c.pos, c.fwd, c.up)),
    sun, zoom: actor.zoom, player: actor.info, quality, lean, sim, lights, aim: at ?? actor.aim, tool, using, started, omens, cast,
  };
  MIGHT.now = input.size ?? 1;
  if (using) { powers.use(tool, at, first, f); bus.emit('tool', { tool, pos: at, first }); }
  if (import.meta.env.DEV && location.search.includes('trace')) { // who was at work when the page died? (for scripts)
    const say = (n: string): void => console.log('TRACE', index, n, Math.round(((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1e6));
    say('actor'); actor.animate(f); say('sim'); sim.update(f); say('powers'); powers.update(f); say('flora'); flora.update(f); for (const p of late) { say('folk'); p.update(f); }
    say('fx'); fx.update(f); say('render'); renderer.render(f); say('sound'); sound.update(f); say('ui'); ui.update(f); say('end'); return;
  }
  actor.animate(f); sim.update(f); powers.update(f); flora.update(f); for (const p of late) p.update(f);
  fx.update(f); renderer.render(f); sound.update(f); ui.update(f);
}
/** Phones: how long a frame keeps processor and graphics chip busy, for the way back up (src/perf/governor.ts). */
let sent = false;
function busy(at: number): void {
  if (sent) return;
  if (index & 1) mail?.post(); // every second frame is often enough for ground, water and trees
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); if (!sync) return;
  sent = true; gl.flush();
  const ask = (): void => {
    const ms = performance.now() - at;
    if (gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.SIGNALED && ms < 500) { setTimeout(ask, 3); return; }
    gl.deleteSync(sync); sent = false; mail?.fetch(); card.busy = card.busy ? card.busy * 0.9 + ms * 0.1 : ms;
  };
  setTimeout(ask, 1);
}
function loop(now: number): void {
  if (card.every && now - last < card.every - 6.5) { requestAnimationFrame(loop); return; } // an even beat on a phone: every other call of the screen, every fourth at 120 Hz
  const dt = clamp((now - last) / 1000, 0.001, 0.05);
  last = now;
  const at = performance.now();
  if (!paused) { step(dt); if (card.phone) busy(at); }
  requestAnimationFrame(loop);
}

/** Hooks for scripts and the console: window.__MOTE. ?play skips the title screen. */
const hooks = {
  card, bus, sim, actor, input,
  stats: () => ({ frames: index, time, size, quality, lean, player: actor.info, zoom: actor.zoom }),
  sun: () => sun,
  setSun: (v: Vec3) => { sun = norm(v); glide = null; },
  setQuality: (v: Quality, fine = 1, thin = false) => { quality = v; sharp = fine; lean = thin; },
  pause: (p: boolean) => { paused = p; },
  /** Advance deterministically: n fixed steps of dt seconds. */
  advance: (n: number, dt = 1 / 60) => { for (let i = 0; i < n; i++) step(dt); },
  /** Use a power at a world point for some seconds, as if the pointer were there: the explorer casts it too. */
  tool: (tool: typeof input.tool, at: Vec3, seconds = 0.5) => { forced = { tool, at }; for (let t = 0; t < seconds; t += 1 / 60) step(1 / 60); forced = null; },
  /** The same for a film, which advances the frames itself: held down until the next call. null = let go. */
  hold: (tool: typeof input.tool | null, at: Vec3 = [0, 1, 0]) => { forced = tool ? { tool, at } : null; },
  powers, omens: () => omens, cast: () => cast,
};
declare global { interface Window { __MOTE: typeof hooks; __ready: boolean } }
window.__MOTE = hooks;
/** __ready = everything is there (tools wait for it); the visitor sees the planet before that. */
start((done) => bus.emit('loading', { done })).then(
  () => {
    card.seenAt = performance.now();
    bus.emit('ready', {});
    requestAnimationFrame((t) => { last = t; loop(t); });
    return rest();
  },
).then(
  () => { window.__ready = card.built = true; card.builtAt = performance.now(); },
  (e: unknown) => { if (card.gone) return; setTimeout(() => { throw e; }); }, // one place for all fatal errors: window 'error'
);
