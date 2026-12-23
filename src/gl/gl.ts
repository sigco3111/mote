/**
 * WebGL2 plumbing shared by every module: context, shader programs, half-float targets, the full-screen triangle, start-up.
 *
 * Direct3D may need seconds for one shader, so nobody waits for the compiler: a Program only hands its sources over, and the driver
 * works on all of them at once. Whatever draws or reads back while the page starts (baking, world generation) belongs in whenReady();
 * start() runs those jobs, in order, as soon as every program is linked. Using a Program earlier also works, but it freezes the page
 * until that one is done - fifty of them in a row took 25 seconds, all at once they take three.
 *
 * A chip inside a processor is up to fifty times slower than the card this was made on. Work for a minute, handed over in a second, blocks
 * the whole browser until it gives up on the page. So start-up jobs say what they cost (turn, Fullscreen.bake), and only a few
 * hundredths of a second of work are ever on their way.
 */
import { card } from '../perf/card';

export type GL = WebGL2RenderingContext;

const linking = new Set<Program>(), patient = new Set<Program>();
/**
 * A phone compiles one shader after the other, some for half a second, and the picture stands still meanwhile. So there the compiler does not even
 * hear of these before the planet is on the screen, nor of the powers and the people: afterwards they come a few at a time (start). Whoever needs one earlier gets it, and waits for that one.
 */
const AFTER = new Set(('explorer-depth,grass.depth,tree.depth,tree.imp.depth,village.depth,rock.depth,scatter.judge,scatter.place,scatter,scatter.depth,smoke,hearth,motes,butterflies,explorer-bits,explorer-prints,explorer-fire,explorer-band,'
  + 'pointer depth,aim ring,flora.sites.hole,pits,water.murk,post.rays,ao,ao.blur,ao.out,terrain edit,heat,ejecta,ejecta.depth,ejecta.sheet,particles step,soft particles,glow particles,solid particles,depth half,blast volume,dust wall,trail volume,'
  + 'rain curtain,volume blend,volume overlay,rocks,jets,rain streaks,rain splashes,puddles,lightning,ash,rubble,rubble shadow').split(','));
let shown = false; // the planet is on the screen
const jobs: Array<() => unknown> = [], after: Array<() => unknown> = [];
let boot: GL | null = null, completion = 0; // COMPLETION_STATUS_KHR, where the browser can tell without waiting

export function createContext(canvas: HTMLCanvasElement): GL {
  const gl = canvas.getContext('webgl2', { alpha: false, depth: false, stencil: false, antialias: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error('This browser has no WebGL 2, and the planet cannot be drawn without it.');
  if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('This graphics card cannot draw into floating point textures.');
  // All of them now: switched on later, in the middle of the compiling, each one makes the page wait until the graphics process has time (2.7 s).
  for (const extra of ['OES_texture_float_linear', 'EXT_float_blend', 'EXT_texture_filter_anisotropic']) gl.getExtension(extra);
  const tell = gl.getExtension('WEBGL_debug_renderer_info');
  card.meet(String(gl.getParameter(tell ? tell.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ''));
  boot = gl;
  completion = gl.getExtension('KHR_parallel_shader_compile')?.COMPLETION_STATUS_KHR ?? 0;
  return gl;
}

/**
 * A phone computes in 16 bits wherever a shader does not say otherwise, and by default samplers and the whole numbers of a fragment shader do not:
 * depths, positions and random numbers fall apart there, while every desktop card uses 32 bits anyway. So every shader begins with this, on
 * the line after the version, and keeps its line numbers.
 */
const EXACT = ['float', 'int', ...['2D', '3D', 'Cube', '2DArray'].flatMap((k) => [`sampler${k}`, `isampler${k}`, `usampler${k}`]), 'sampler2DShadow', 'samplerCubeShadow', 'sampler2DArrayShadow'].map((t) => `precision highp ${t};`).join(' ');
const exact = (source: string): string => source.replace(/^#version 300 es[ \t]*\r?\n(?=(\s*#)?)/, (head, more?: string) => head + EXACT + (more ? '\n' : ' '));

export class Program {
  private readonly handle: WebGLProgram;
  private readonly stages: WebGLShader[] = [];
  private asleep: (() => void) | null = null;
  private readonly spots = new Map<string, WebGLUniformLocation | null>();
  /** Writes depth only: it may not be drawn into a picture. */
  readonly blind: boolean;

  /** feedback: vertex outputs to capture (interleaved) with transform feedback. late: compiled from the start like all others, but the first picture does not wait for it. */
  constructor(private readonly ctx: GL, vs: string, fs: string, readonly label: string, feedback?: string[], late = false) {
    this.handle = ctx.createProgram()!; this.blind = !/(?:^|[;})\n])\s*out\s+[^;(){}]*;/.test(fs);
    const rest = card.phone && AFTER.has(label);
    if (rest || (card.phone && shown)) this.asleep = () => this.compile(vs, fs, feedback); else this.compile(vs, fs, feedback);
    (late || (rest && !shown) ? patient : linking).add(this);
  }

  private compile(vs: string, fs: string, feedback?: string[]): void {
    const ctx = this.ctx;
    for (const [kind, source] of [[ctx.VERTEX_SHADER, vs], [ctx.FRAGMENT_SHADER, fs]] as const) {
      const stage = ctx.createShader(kind)!;
      ctx.shaderSource(stage, exact(source));
      ctx.compileShader(stage);
      ctx.attachShader(this.handle, stage);
      this.stages.push(stage);
    }
    if (feedback) ctx.transformFeedbackVaryings(this.handle, feedback, ctx.INTERLEAVED_ATTRIBS);
    ctx.linkProgram(this.handle);
  }
  /** Hand the sources over, if that has not happened yet. */
  wake(): void { const go = this.asleep; this.asleep = null; go?.(); }
  get sleeping(): boolean { return this.asleep !== null; }

  /** Has the driver finished? Never waits; a browser that cannot tell says yes, and finish() does the waiting. */
  get done(): boolean { return !this.asleep && (!completion || this.ctx.getProgramParameter(this.handle, completion) === true); }

  get prog(): WebGLProgram {
    if (this.asleep || this.stages.length) this.finish();
    return this.handle;
  }

  /** Collect the result, or throw with the offending source lines. */
  finish(): void {
    this.wake();
    const gl = this.ctx, stages = this.stages.splice(0);
    linking.delete(this); patient.delete(this);
    if (!stages.length) return;
    if (!gl.getProgramParameter(this.handle, gl.LINK_STATUS) && !gl.isContextLost()) {
      const notes = stages.map((s) => {
        const rows = (gl.getShaderSource(s) ?? '').split('\n');
        return (gl.getShaderInfoLog(s) ?? '').replace(/^\w+: \d+:(\d+).*$/gm, (hit, n: string) => `${hit}\n    ${n} | ${rows[+n - 1]?.trim()}`);
      });
      throw new Error([`Shader "${this.label}" failed.`, gl.getProgramInfoLog(this.handle), ...notes].filter(Boolean).join('\n'));
    }
    for (const s of stages) { gl.detachShader(this.handle, s); gl.deleteShader(s); }
  }

  use(): this { this.ctx.useProgram(this.prog); return this; }

  private spot(name: string): WebGLUniformLocation | null {
    let at = this.spots.get(name);
    if (at === undefined) this.spots.set(name, (at = this.ctx.getUniformLocation(this.prog, name)));
    return at;
  }

  /** float, vec2, vec3 or vec4, by the number of values. Names the shader does not use are ignored, here and below. */
  f(name: string, x: number, y?: number, z?: number, w?: number): this {
    const gl = this.ctx, at = this.spot(name);
    if (!at) return this;
    if (w !== undefined) gl.uniform4f(at, x, y!, z!, w);
    else if (z !== undefined) gl.uniform3f(at, x, y!, z);
    else if (y !== undefined) gl.uniform2f(at, x, y);
    else gl.uniform1f(at, x);
    return this;
  }
  i(name: string, x: number): this { const at = this.spot(name); if (at) this.ctx.uniform1i(at, x); return this; }
  v3(name: string, v: ArrayLike<number>): this { const at = this.spot(name); if (at) this.ctx.uniform3f(at, v[0], v[1], v[2]); return this; }
  m3(name: string, m: Float32Array): this { const at = this.spot(name); if (at) this.ctx.uniformMatrix3fv(at, false, m); return this; }
  m4(name: string, m: Float32Array): this { const at = this.spot(name); if (at) this.ctx.uniformMatrix4fv(at, false, m); return this; }

  /** Bind a texture to a unit and point the sampler at it. */
  tex(name: string, unit: number, texture: WebGLTexture | null, target: number = this.ctx.TEXTURE_2D): this {
    this.ctx.activeTexture(this.ctx.TEXTURE0 + unit);
    this.ctx.bindTexture(target, texture);
    return this.i(name, unit);
  }
}

/** Start-up work that draws or reads back. Runs in the order it was registered, after all shaders are linked. A promise is waited for. */
export function whenReady(job: () => unknown, late = false): void { (late ? after : jobs).push(job); }

/** The planet is on the screen: from now on start() also waits for what was late. */
export function rest(): void { shown = true; patient.forEach((p) => linking.add(p)); patient.clear(); jobs.push(...after.splice(0)); }

let zero = -1;
/** The number of a frame as rehearsals count it (effects drawn once where nobody sees them, because the first draw of a shader is slow): on a phone they begin when the last shader is there, or they would wait for every one of them. */
export function act(index: number): number {
  if (!card.phone) return index;
  if (zero < 0 && shown && !linking.size) zero = index;
  return zero < 0 ? -1 : index - zero;
}

const breathe = (ms = 8): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
/** The browser took the graphics away: whoever waits for them waits for ever, and src/perf/lost.ts loads the page again. */
const gone = (): Promise<never> => new Promise(() => {});

/* Work on its way to the graphics card. All costs are ms on an RTX 4060 Ti; card.factor makes them ms on this one. */
const BATCH = 20, AHEAD = 2, PIECE = 3.5; // ms here, batches, ms there
const flights: Array<{ sync: WebGLSync; at: number; cost: number; probe: boolean }> = [], probes: Array<[ms: number, cost: number]> = [];
let owed = 0, probing = false, landed = 0, rested = 0;

/** The best long stretch of the measured work: at the beginning the driver still prepares its shaders and the card wakes up, and a page that was busy itself sees several batches land at once. */
function speed(): number {
  const over = (a: typeof probes): number => a.reduce((s, x) => s + x[0], 0) / Math.max(1e-3, a.reduce((s, x) => s + x[1], 0));
  let best = Infinity;
  for (let i = 0; i < probes.length; i++) for (let j = i, cost = 0; j < probes.length; j++) if ((cost += probes[j][1]) >= 60) { best = Math.min(best, over(probes.slice(i, j + 1))); break; }
  return best < Infinity ? best : over(probes);
}

function takeOff(gl: GL): void {
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  if (sync) flights.push({ sync, at: performance.now(), cost: owed, probe: probing });
  owed = 0;
}
/** Until at most `most` batches are still being worked on. Only asks, never makes the browser wait. */
async function land(gl: GL, most: number): Promise<void> {
  while (flights.length > most) {
    await breathe(1); rested = performance.now();
    if (gl.isContextLost()) await gone();
    while (flights.length && gl.getSyncParameter(flights[0].sync, gl.SYNC_STATUS) === gl.SIGNALED) {
      const f = flights.shift()!, now = performance.now();
      gl.deleteSync(f.sync);
      if (f.probe) { probes.push([now - Math.max(f.at, landed), f.cost]); card.measured(speed()); }
      landed = now;
    }
  }
}
/** After a draw of a start-up job: what it cost. Goes on at once while the card keeps up. The state of the context stays as it is, except in jobs that are late. */
export async function turn(cost: number, probe = false): Promise<void> {
  if (probe !== probing && owed && boot) takeOff(boot);
  probing = probe; owed += cost;
  if (!boot || owed * card.factor < BATCH) return;
  takeOff(boot);
  await land(boot, AHEAD - 1);
}
/** Everything handed over so far is done: reading back does not make anybody wait now. */
export async function settled(): Promise<void> { if (!boot) return; takeOff(boot); await land(boot, 0); }

/** Wait for the compiler without freezing the page, then run the start-up jobs. progress goes from 0 to 1. */
export async function start(progress: (share: number) => void = () => {}): Promise<void> {
  let done = 0;
  const tell = (): void => progress(done / Math.max(1, done + linking.size + jobs.length));
  // Every question goes to the GPU process, which is busy compiling: a dozen at a time in turn, or the page only asks and stands still.
  for (let turn = 0, before = performance.now(); linking.size; turn += 12) {
    const all = [...linking].filter((p) => !p.sleeping), t = performance.now(), few = Math.min(12, 3 * Math.ceil((t - before) / 40)); // where the turns come rarely, more of them at once
    before = t;
    for (const p of linking) { if (all.length >= few) break; if (p.sleeping) { p.wake(); all.push(p); } }
    for (let i = 0; i < Math.min(12, all.length); i++) {
      const p = all[(turn + i) % all.length];
      if (!p.done) continue;
      p.finish(); done++;
      if (!completion && performance.now() - t > (shown ? 6 : 60)) break; // each one may have blocked for a while: let the page breathe in between
    }
    tell();
    await breathe(shown && card.phone ? 24 : 8);
  }
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    if (boot?.isContextLost()) await gone();
    await job(); done++; tell();
    await turn(1);
    if (performance.now() - rested > 12) { await breathe(); rested = performance.now(); }
  }
  await settled();
}

/** Half-float colour target. Texture and framebuffer stay the same objects when it is resized. */
export class Target {
  readonly tex: WebGLTexture;
  readonly fbo: WebGLFramebuffer;
  w = 0;
  h = 0;

  constructor(private readonly ctx: GL, w: number, h: number, linear = true) {
    const gl = ctx, filter = linear ? gl.LINEAR : gl.NEAREST;
    this.tex = gl.createTexture()!;
    this.fbo = gl.createFramebuffer()!;
    this.resize(w, h);
    for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, filter);
    for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  resize(w: number, h: number): void {
    const gl = this.ctx, nw = Math.max(1, Math.floor(w)), nh = Math.max(1, Math.floor(h));
    if (nw === this.w && nh === this.h) return;
    this.w = nw; this.h = nh;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, nw, nh, 0, gl.RGBA, gl.HALF_FLOAT, null);
  }

  bind(): void {
    this.ctx.bindFramebuffer(this.ctx.FRAMEBUFFER, this.fbo);
    this.ctx.viewport(0, 0, this.w, this.h);
  }

  dispose(): void { this.ctx.deleteTexture(this.tex); this.ctx.deleteFramebuffer(this.fbo); }
}

/** One triangle that covers the screen; it needs no buffers, the corners come from gl_VertexID. */
export class Fullscreen {
  private readonly none: WebGLVertexArrayObject;
  constructor(private readonly ctx: GL) { this.none = ctx.createVertexArray()!; }
  draw(): void {
    this.ctx.bindVertexArray(this.none);
    this.ctx.drawArrays(this.ctx.TRIANGLES, 0, 3);
  }
  /** draw() for a start-up job: the same triangle, a tile of the target at a time if it costs much, so no single draw keeps the card busy for long. */
  async bake(cost: number, probe = false): Promise<void> {
    const gl = this.ctx, n = Math.min(64, Math.ceil(Math.max(cost / PIECE, card.factor > 2 ? (cost * card.factor) / 50 : 0)));
    if (n < 2) { this.draw(); return turn(cost, probe); }
    const [x, y, w, h] = gl.getParameter(gl.VIEWPORT) as Int32Array, nx = Math.ceil(Math.sqrt(n)), ny = Math.ceil(n / nx), cut = (size: number, i: number, of: number): number => Math.round((size * i) / of);
    gl.enable(gl.SCISSOR_TEST);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const a = cut(w, i, nx), b = cut(h, j, ny);
      gl.scissor(x + a, y + b, cut(w, i + 1, nx) - a, cut(h, j + 1, ny) - b);
      this.draw();
      await turn(cost / (nx * ny), probe);
    }
    gl.disable(gl.SCISSOR_TEST);
  }
}

export const FULLSCREEN_VS = `#version 300 es
out vec2 vUv;
void main() {
  vUv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; // (0,0) (2,0) (0,2)
  gl_Position = vec4(vUv * 2.0 - 1.0, 0.0, 1.0);
}`;
