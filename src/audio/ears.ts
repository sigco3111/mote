/**
 * What there is to hear from here. A tiny GPU probe samples the living state (surf + life) at 80 points around the listener a few
 * times a second, so a brook you caused, a forest you planted or a village that went dark sounds the way it is and where it is.
 * The result is plain numbers: a run can be logged and the same sound rendered offline.
 */
import { type Frame, MIGHT, type Omen, R } from '../contracts';
import { Fullscreen, FULLSCREEN_VS, Program, type GL } from '../gl/gl';
import { clamp, cross, dot, len, mad, mul, norm, sub, tangent, type Vec3 } from '../math';

const RINGS = [2.5, 9, 22, 48, 95], AZ = 16, N = RINGS.length * AZ;

/** Level 0..1, pan -1 left..1 right, front -1 behind..1 ahead. */
export type Place = [level: number, pan: number, front: number];
export interface Ears {
  alt: number; // m above whatever is below the listener
  air: number; // 1 = sea level pressure, 0 = vacuum
  rush: number; // m/s of air past the ears
  day: number; // sine of the sun's elevation here
  under: number; // m below the water surface
  high: number; // ground height below the listener, m
  zoom: number;
  meadow: number;
  snow: number;
  open: number; // how much wind this place gets
  forest: Place; sea: Place; brook: Place; town: Place; fire: Place; surge: Place; storm: Place;
  dust: number;
  vit: [forest: number, lights: number, water: number];
  speed: number; climb: number; ground: boolean; swim: boolean; fly: boolean;
  met: [dist: number, closing: number, pan: number, front: number] | null;
  gap: number; // m between the shock front and the listener; negative = still coming; 1e9 = none
  power: number;
  tool: string; using: boolean; toolAt: Place; // level = 1 / distance falloff
  calm: number; // 0 at the title, 1 once walking
  om: Heard[]; // the powers at work, except the meteor
  might?: number; // how big the visitor makes the next one, 0.5..2
}
/** One omen as the ears have it: phase 0 = coming, 1 = now, 2 = after; d = metres to its edge; held = false once a hole has let go of everything. */
export interface Heard { k: Omen['kind']; ph: 0 | 1 | 2; p: number; d: number; pan: number; front: number; age: number; held: boolean }

class Probe {
  private prog: Program;
  private tri: Fullscreen;
  private tex: WebGLTexture;
  private fbo: WebGLFramebuffer;
  private pbo: WebGLBuffer;
  private fence: WebGLSync | null = null;
  private pending: { f: Vec3; r: Vec3 } | null = null;
  readonly data = new Float32Array(N * 8);
  basis: { f: Vec3; r: Vec3 } | null = null;

  constructor(private gl: GL) {
    this.prog = new Program(gl, FULLSCREEN_VS, `#version 300 es
precision highp float; precision highp samplerCube;
uniform samplerCube uSurf, uLife; uniform vec3 uUp, uF, uR; out vec4 o;
const float D[${RINGS.length}] = float[](${RINGS.map((r) => (r / R).toFixed(5)).join(', ')});
void main() {
  int i = int(gl_FragCoord.x), ring = i / ${AZ}; float a = float(i - ring * ${AZ}) * ${((Math.PI * 2) / AZ).toFixed(7)}, d = D[ring];
  vec3 p = normalize(uUp * cos(d) + (uF * cos(a) + uR * sin(a)) * sin(d));
  o = gl_FragCoord.y < 1.0 ? texture(uSurf, p) : texture(uLife, p);
}`, 'ears');
    this.tri = new Fullscreen(gl);
    this.tex = gl.createTexture()!;
    this.fbo = gl.createFramebuffer()!;
    this.pbo = gl.createBuffer()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, N, 2);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, N * 32, gl.STREAM_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  }

  /** Starts a reading, or finishes the running one. sync = wait for it (film: repeatable). */
  run(fr: Frame, up: Vec3, f: Vec3, r: Vec3, sync: boolean): void {
    const gl = this.gl;
    if (!sync && !this.prog.done) return; // still compiling in the background: ask again next frame
    if (this.fence) {
      const s = gl.clientWaitSync(this.fence, 0, 0);
      if (s === gl.TIMEOUT_EXPIRED) return;
      gl.deleteSync(this.fence);
      this.fence = null;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.data);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.basis = this.pending;
      return;
    }
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, N, 2);
    this.prog.use().v3('uUp', up).v3('uF', f).v3('uR', r).tex('uSurf', 0, fr.sim.state.surf, gl.TEXTURE_CUBE_MAP).tex('uLife', 1, fr.sim.state.life, gl.TEXTURE_CUBE_MAP);
    this.tri.draw();
    if (sync) { gl.readPixels(0, 0, N, 2, gl.RGBA, gl.FLOAT, this.data); this.basis = { f, r }; } else {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
      gl.readPixels(0, 0, N, 2, gl.RGBA, gl.FLOAT, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      this.pending = { f, r };
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, fr.width, fr.height);
  }
}

const step = (a: number, b: number, x: number): number => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
interface Around { meadow: number; snow: number; v: Record<'forest' | 'sea' | 'brook' | 'town' | 'fire' | 'surge', { level: number; dir: Vec3 }> }

/** surf + life samples -> levels and world directions of everything that makes noise. */
function analyse(d: Float32Array, f: Vec3, r: Vec3): Around {
  const zero = (): { level: number; dir: Vec3 } => ({ level: 0, dir: [0, 0, 0] }), v: Around['v'] = { forest: zero(), sea: zero(), brook: zero(), town: zero(), fire: zero(), surge: zero() };
  let meadow = 0, snow = 0, wet = 0, nearSea = 0;
  const share = [0.24, 0.3, 0.26, 0.14, 0.06];
  for (let ring = 0; ring < RINGS.length; ring++) for (let a = 0; a < AZ; a++) {
    const i = ring * AZ + a, D = RINGS[ring], q = i * 4, l = (N + i) * 4, an = (a / AZ) * Math.PI * 2, dir = mad(mul(f, Math.cos(an)), r, Math.sin(an));
    const h = d[q], w = d[q + 1], heat = clamp(d[q + 2], 0, 2), foam = clamp(d[q + 3], 0, 1), wood = clamp(d[l], 0, 1), moist = clamp(d[l + 1], 0, 1), town = clamp(d[l + 2], 0, 1), ash = clamp(d[l + 3], 0, 1);
    const g = share[ring] / AZ, dry = w < 0.05 ? 1 : 0, sea = h < 0.3 && w > 0.25 ? 1 : 0;
    const put = (k: keyof Around['v'], x: number): void => { v[k].level += x; v[k].dir = mad(v[k].dir, dir, x); };
    put('forest', wood * dry * g);
    put('town', (town * dry) / AZ / (1 + (D / 34) ** 2) * 0.55);
    put('fire', (heat * (0.4 + 0.6 * ash)) / AZ / (1 + (D / 18) ** 2) * 1.6);
    const cold = step(34, 42, h);
    snow += cold * dry * g;
    meadow += dry * (1 - wood) * (1 - town) * (1 - cold) * (1 - ash) * step(0.12, 0.5, moist) * g;
    if (sea) { const c = 1 / (1 + (D / 30) ** 2) / AZ; put('sea', c); nearSea += 1 / (1 + (D / 14) ** 2) / AZ; }
    if (ring < 4) wet += sea / (4 * AZ);
    if (!sea && w > 0.03 && h > 0.2) put('brook', ((0.3 + 0.7 * foam) * Math.min(1, w * 4)) / AZ / (1 + (D / 8) ** 2) * 1.8);
    if (w > 0.2) put('surge', (foam * Math.min(1, w / 2)) / AZ / (1 + (D / 60) ** 2));
  }
  // Waves are heard where sea meets land; out on open water only a hint of them is left.
  const edge = 4 * wet * (1 - wet);
  v.sea.level = clamp(v.sea.level * 0.62 * (0.35 + 0.65 * Math.max(edge, step(0.02, 0.2, nearSea) * (1 - step(0.85, 1, wet)))), 0, 1);
  for (const k in v) { const p = v[k as keyof Around['v']]; const m = len(p.dir); p.dir = m > 1e-6 ? mul(p.dir, Math.min(1, m / (p.level || 1) * (k === 'sea' ? 0.62 : 1)) / m) : [0, 0, 0]; p.level = clamp(p.level, 0, 1); }
  return { meadow, snow, v };
}

export class Sense {
  private probe: Probe | null = null;
  private around: Around | null = null;
  private last: Vec3 | null = null;
  private rush = 0;
  private wait = 0;
  private broken = false;
  sync = false;

  read(f: Frame): Ears {
    const c = f.cam, up = norm(c.pos), g = f.sim.ground(up), rad = len(c.pos), water = Math.max(0, g.water), alt = rad - (R + g.h + water);
    const fwd = norm(tangent(Math.abs(dot(c.fwd, up)) > 0.985 ? c.up : c.fwd, up)), right = norm(cross(fwd, up));
    const height = rad - R, air = 1 - step(24, 205, height);
    const v = this.last ? len(sub(c.pos, this.last)) / Math.max(1e-3, f.realDt) : 0;
    this.last = [...c.pos];
    this.rush += (Math.min(v < 2500 ? v : 0, 400) - this.rush) * Math.min(1, f.realDt * 9);

    this.wait -= f.realDt;
    if (!this.broken) try { this.probe ??= new Probe(f.gl); } catch { this.broken = true; } // made in the first frame, so nothing compiles at the landing
    if (this.wait <= 0 && this.probe && !this.broken && height < 230) {
      try {
        const before = this.probe.basis;
        this.probe.run(f, up, fwd, right, this.sync);
        if (this.probe.basis && this.probe.basis !== before) { this.around = analyse(this.probe.data, this.probe.basis.f, this.probe.basis.r); this.wait = 0.12; }
      } catch { this.broken = true; }
    }
    if (!this.around) this.around = this.guess(f, up, fwd, right);

    const near = 1 / (1 + (Math.max(0, alt - 2) / 26) ** 2), P = (k: keyof Around['v'], reach = near): Place => { const p = this.around!.v[k]; return [p.level * reach, clamp(dot(p.dir, right), -1, 1), clamp(dot(p.dir, fwd), -1, 1)]; };
    const seen = (p: Vec3): [number, number, number] => { const d = sub(p, c.pos), l = len(d) || 1; return [l, clamp(dot(d, right) / l, -1, 1), dot(d, fwd) / l]; };
    const stormArc = Math.acos(clamp(dot(norm(f.sim.storm), up), -1, 1)) * R, sp = seen(mul(norm(f.sim.storm), R + 30));
    const me = f.sim.meteor;
    let met: Ears['met'] = null;
    if (me) { const s = seen(me.pos); met = [s[0], -dot(me.vel, mul(sub(me.pos, c.pos), 1 / s[0])), s[1], s[2]]; }
    const b = f.sim.blast, arc = b ? Math.acos(clamp(dot(norm(b.dir), up), -1, 1)) * R : 0;
    const ta = f.aim ? seen(f.aim) : [1e4, 0, 1], p = f.player;
    return {
      alt, air, rush: this.rush * air, day: dot(up, f.sun), under: g.water > 0.1 && alt < 0 ? -alt : 0, high: g.h, zoom: f.zoom,
      meadow: this.around.meadow * near, snow: Math.max(this.around.snow, step(36, 46, g.h)) * near, open: 0.45 + 0.55 * step(2, 34, g.h + alt * 0.7),
      forest: P('forest'), sea: P('sea', 1 / (1 + (Math.max(0, alt - 3) / 40) ** 2)), brook: P('brook'), town: P('town'), fire: P('fire'), surge: P('surge', 1 / (1 + (Math.max(0, alt - 3) / 70) ** 2)),
      storm: [f.sim.stormPower * step(105, 30, stormArc) * (1 - step(52, 80, alt)), sp[1], sp[2]],
      dust: f.sim.dust, vit: [f.sim.vitals.forest, f.sim.vitals.lights, f.sim.vitals.water],
      speed: len(tangent(p.vel, p.up)), climb: dot(p.vel, p.up), ground: p.grounded, swim: p.swimming, fly: p.flying,
      met, gap: b ? b.front - arc : 1e9, power: b ? b.power : 0,
      tool: f.tool, using: f.using, toolAt: [1 / (1 + (ta[0] / 24) ** 1.3), ta[1], ta[2]], calm: f.started ? 1 : 0, might: MIGHT.now,
      om: f.omens.filter((o) => o.kind !== 'meteor' && o.power > 0.01).map((o): Heard => {
        const s = seen(o.pos), wide = o.kind === 'wave' ? 0.8 : o.kind === 'storm' ? 1 : 0.35, edge = o.dir.map((v, i) => v * (R + 4) + right[i] * 6) as Vec3;
        return { k: o.kind, ph: o.phase === 'coming' ? 0 : o.phase === 'now' ? 1 : 2, p: o.power, d: Math.max(0, s[0] - o.radius * wide), pan: s[1] * clamp(s[0] / (o.radius * wide + 1), 0, 1), front: s[2], age: o.age, held: o.kind !== 'hole' || (o.phase === 'now' && !!o.pull && len(o.pull(edge)) > 7) };
      }),
    };
  }

  /** Where a sound is, for events that carry a position. */
  static where(f: Frame, p: Vec3): [dist: number, pan: number, front: number] {
    const c = f.cam, up = norm(c.pos), fwd = norm(tangent(Math.abs(dot(c.fwd, up)) > 0.985 ? c.up : c.fwd, up)), right = norm(cross(fwd, up)), d = sub(p, c.pos), l = len(d) || 1;
    return [l, clamp(dot(d, right) / l, -1, 1), dot(d, fwd) / l];
  }

  /** Without the probe: heights from the CPU ground query, plants guessed from height. */
  private guess(f: Frame, up: Vec3, fwd: Vec3, right: Vec3): Around {
    const d = new Float32Array(N * 8);
    for (let ring = 0; ring < RINGS.length; ring++) for (let a = 0; a < AZ; a += 2) {
      const an = (a / AZ) * Math.PI * 2, e = RINGS[ring] / R, g = f.sim.ground(norm(mad(mad(up, fwd, Math.cos(an) * e), right, Math.sin(an) * e)));
      for (let k = 0; k < 2; k++) { const i = (ring * AZ + a + k) * 4, l = i + N * 4; d[i] = g.h; d[i + 1] = g.water; d[l] = g.h > 6 && g.h < 24 ? 0.5 : 0; d[l + 1] = g.h > 1.5 && g.h < 34 ? 0.6 : 0.1; }
    }
    return analyse(d, fwd, right);
  }
}
