/** What moves plants: wind with travelling gusts, the meteor's shock front, and whatever steps on them. One GLSL chunk for every flora shader. */
import { type Frame, isGift, type Omen, R } from '../contracts';
import { Fullscreen, FULLSCREEN_VS, Target, turn, whenReady, type GL } from '../gl/gl';
import { clamp, cross, dot, len, mul, norm, sub, tangent, type Vec3 } from '../math';
import { basis, GRID_GLSL, Shader, Stream } from './kit';

const WIND_AXIS: Vec3 = norm([0.26, 1, 0.24]);
const WIND_SPEED = 8.5; // m/s of the gust pattern
export const PUSH_SPAN = 48; // m covered by the push map around the player
const PN = 32, PULLS = 3; // side of a pull tile, number of omens that may pull at the plants at a time (tiles sit above the push map in the same texture)

export const HITS = 3, RAYS = 17;
/** Needs GRID_GLSL. Earth that a meteor threw out: a blanket round the rim that breaks up into rays, 0..1. uHit = where + crater radius; uHitK = how much, seed, cos of the reach. */
export const HIT_GLSL = `
uniform vec4 uHit[${HITS}]; uniform vec3 uHitK[${HITS}];
float soilOf(vec4 h, vec3 k, vec3 up) {
  float cd = dot(up, h.xyz); if (k.x <= 0.0 || cd < k.z) return 0.0;
  vec3 T, B; basis(h.xyz, T, B); float d = ${R}.0 * acos(min(cd, 1.0)) / h.w, x = (atan(dot(up, B), dot(up, T)) / 6.2831853 + 0.5) * ${RAYS}.0, best = smoothstep(1.7, 1.12, d);
  for (int j = -1; j <= 1; j++) {
    float c = floor(x) + float(j); uint id = uint(mod(c, ${RAYS}.0)) * 13u + uint(k.y); float l = h01(id + 1u), L = 1.6 + 1.75 * l * l, w = 0.06 + 0.1 * h01(id + 2u), off = abs(x - c - 0.2 - 0.6 * h01(id)) * ${(6.2831853 / 17).toFixed(6)} * d, t = clamp((L - d) / (L - 0.8), 0.0, 1.0);
    best = max(best, smoothstep(w * (0.4 + t), 0.0, off) * smoothstep(0.0, 0.3, t));
  }
  return best * k.x;
}
float soilAt(vec3 up) { float m = 0.0; for (int i = 0; i < ${HITS}; i++) if (uHitK[i].x > 0.0) m = max(m, soilOf(uHit[i], uHitK[i], up)); return m; }
/** What the heat of the blast did to the green around a crater: 1 near the rim, 0 beyond three radii. */
float singeAt(vec3 up) { float m = 0.0; for (int i = 0; i < ${HITS}; i++) if (uHitK[i].x > 0.0) { float cd = dot(up, uHit[i].xyz); if (cd > uHitK[i].z) m = max(m, uHitK[i].x * smoothstep(3.2, 1.7, ${R}.0 * acos(min(cd, 1.0)) / uHit[i].w)); } return m; }
/** Share of the plants that lies buried under it, 0..1. n = noise around 0 that roughens the edge; where no earth fell nothing changes. */
float buriedAt(vec3 up, float n) { float k = soilAt(up); return k <= 0.0 ? 0.0 : smoothstep(0.25, 0.6, k + n * smoothstep(0.0, 0.2, k)); }`;

/** Needs `uniform vec3 uEye;` */
export const LENS_GLSL = `
uniform vec4 uLens;
/** Nothing green may stand before the lens: 0 = stays, 1 = clears away. Close to the camera, and along its line to the explorer. */
float lensAt(vec3 p) {
  if (uLens.w <= 0.0) return 0.0;
  vec3 e = p - uEye, a = uLens.xyz - uEye; float d = length(e); if (d > 12.0) return 0.0; float L = length(a); a /= max(L, 1e-3); float t = dot(e, a), off = length(e - a * t);
  return uLens.w * max(smoothstep(1.5, 0.55, d), smoothstep(0.85, 0.35, off) * smoothstep(L - 0.15, L - 0.8, t) * smoothstep(0.0, 0.4, t));
}`;

/** Needs `precision highp float/int;` first. Declares uniforms with its own names, so it can sit next to litGlsl. */
export const FIELD_GLSL = `
uniform highp samplerCube uSurfV, uLifeV; uniform highp sampler3D uNoise; uniform highp sampler2D uPush;
uniform vec3 uEye; uniform float uT, uGale; uniform mat3 uWindM; uniform vec4 uBlast, uStorm; uniform vec2 uBlastK; uniform vec3 uPushO, uPushT, uPushB;
uniform vec4 uPullC[${PULLS}]; uniform vec3 uPullT[${PULLS}], uPullB[${PULLS}]; uniform vec4 uGift; uniform float uGiftK;
${GRID_GLSL}${HIT_GLSL}${LENS_GLSL}
#define WAXIS vec3(${WIND_AXIS.map((x) => x.toFixed(6)).join(',')})
#define PR ${R}.0
/** xyz = wind, tangent to the ground, ~0.15 calm .. 1.4 gust; w = gust 0..1. The pattern travels as a rigid rotation, so it never shears. */
vec4 windAt(vec3 p) {
  vec3 up = normalize(p), w = cross(WAXIS, up); float l = length(w); w /= max(l, 1e-3);
  vec3 q = uWindM * p;
  vec4 a = textureLod(uNoise, q / 170.0, 0.0), b = textureLod(uNoise, q / 46.0 + a.b * 0.35, 0.0);
  float gust = smoothstep(0.42, 0.68, a.r * 0.55 + b.g * 0.45), storm = uStorm.w * smoothstep(0.86, 0.99, dot(up, uStorm.xyz));
  w = normalize(w + cross(up, w) * (a.b - 0.5) * 1.8);
  return vec4(w * (0.16 + (0.85 + uGale) * gust + storm * (0.7 + 0.5 * b.r)) * smoothstep(0.02, 0.3, l), min(1.0, gust + storm * 0.6));
}
/** Shock front: xyz = push away from the impact (0..~1.4, springs back with a wobble). */
vec3 blastAt(vec3 up) {
  if (uBlastK.x <= 0.001) return vec3(0.0);
  float c = dot(up, uBlast.xyz), s = PR * acos(clamp(c, -1.0, 1.0)), t = (uBlast.w - s) * uBlastK.y;
  if (t <= 0.0) return vec3(0.0);
  vec3 away = up * c - uBlast.xyz; away /= max(length(away), 1e-4);
  return away * uBlastK.x * smoothstep(0.0, 0.07, t) * (1.35 * exp(-t * 1.15) + 0.5 * exp(-t * 0.8) * cos(t * 7.5));
}
/** Feet and hooves: xyz = push in metres-ish, w = flattened 0..1. */
vec4 pushAt(vec3 p) {
  vec3 q = p - uPushO; vec2 u = vec2(dot(q, uPushT), dot(q, uPushB)) / ${PUSH_SPAN}.0;
  if (max(abs(u.x), abs(u.y)) > 0.49) return vec4(0.0);
  vec4 s = textureLod(uPush, vec2(u.x + 0.5, (u.y + 0.5) * ${(256 / (256 + PN)).toFixed(8)}), 0.0); float l = length(s.xy); s.xy *= min(1.0, 1.0 / max(l, 1e-4));
  return vec4(uPushT * s.x + uPushB * s.y, min(1.0, s.w));
}
/** Where the power of life passes: 0..1. */
float giftAt(vec3 up) { return uGiftK <= 0.0 ? 0.0 : uGiftK * smoothstep(uGift.w, mix(uGift.w, 1.0, 0.35), dot(up, uGift.xyz)); }
/** What the powers (Frame.omens) pull at: which way plants lean and how far, 0..~1.6. */
vec3 pullAt(vec3 up) {
  vec3 s = vec3(0.0);
  for (int i = 0; i < ${PULLS}; i++) {
    vec4 c = uPullC[i]; if (c.w <= 0.0 || dot(up, c.xyz) < 0.0) continue;
    vec2 u = vec2(dot(up, uPullT[i]), dot(up, uPullB[i])) * c.w; if (max(abs(u.x), abs(u.y)) > 0.97) continue;
    s += textureLod(uPush, vec2((float(i * ${PN}) + (u.x * 0.5 + 0.5) * ${PN}.0) / 256.0, (256.0 + (u.y * 0.5 + 0.5) * ${PN}.0) / ${256 + PN}.0), 0.0).xyz;
  }
  return s;
}
vec3 surfNormal(vec3 d, float e, out vec4 s) {
  vec3 t, b; basis(d, t, b); e /= PR;
  s = textureLod(uSurfV, d, 0.0);
  float x = textureLod(uSurfV, normalize(d + t * e), 0.0).r - textureLod(uSurfV, normalize(d - t * e), 0.0).r;
  float y = textureLod(uSurfV, normalize(d + b * e), 0.0).r - textureLod(uSurfV, normalize(d - b * e), 0.0).r;
  return normalize(d - (t * x + b * y) / (2.0 * e * PR));
}`;

const NOISE_FS = `#version 300 es
precision highp float; precision highp int; in vec2 vUv; uniform float uZ; out vec4 o; ${GRID_GLSL}
vec3 gr(ivec3 c, int per, uint s) { c = ((c % per) + per) % per; uint h = hU(uint(c.x) + uint(c.y) * 131u + uint(c.z) * 17161u + s * 7919u);
  return normalize(vec3(h & 1023u, (h >> 10u) & 1023u, (h >> 20u) & 1023u) / 511.5 - 1.0); }
float pn(vec3 p, int per, uint s) {
  ivec3 i = ivec3(floor(p)); vec3 f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); float r[8];
  for (int k = 0; k < 8; k++) { ivec3 q = ivec3(k & 1, (k >> 1) & 1, k >> 2); r[k] = dot(gr(i + q, per, s), f - vec3(q)); }
  return mix(mix(mix(r[0], r[1], u.x), mix(r[2], r[3], u.x), u.y), mix(mix(r[4], r[5], u.x), mix(r[6], r[7], u.x), u.y), u.z);
}
float fb(vec3 p, int per, uint s) { float a = 1.0, v = 0.0; for (int k = 0; k < 4; k++) { v += a * pn(p * float(per), per, s + uint(k)); a *= 0.5; per *= 2; } return 0.5 + v * 0.62; }
float wo(vec3 p, int per) { p *= float(per); ivec3 i = ivec3(floor(p)); float m = 9.0;
  for (int k = 0; k < 27; k++) { ivec3 q = i + ivec3(k % 3, (k / 3) % 3, k / 9) - 1; ivec3 w = ((q % per) + per) % per;
    uint h = hU(uint(w.x) + uint(w.y) * 131u + uint(w.z) * 17161u + 77u); vec3 c = vec3(q) + vec3(h & 1023u, (h >> 10u) & 1023u, (h >> 20u) & 1023u) / 1023.0 - p; m = min(m, dot(c, c)); }
  return 1.0 - sqrt(m); }
void main() { vec3 p = vec3(vUv, uZ); o = clamp(vec4(fb(p, 4, 1u), fb(p, 6, 31u), fb(p, 3, 71u), wo(p, 7)), 0.0, 1.0); }`;

/** For powers that do not say how they pull: a sensible push or drag by kind. */
function guess(o: Omen, p: Vec3): Vec3 {
  const up = norm(p), v = tangent(sub(p, mul(o.dir, len(p))), up), d = len(v), out = mul(v, 1 / Math.max(d, 1)), k = o.power * 34 * Math.exp(-((d / Math.max(8, o.radius * 1.4)) ** 2));
  if (o.kind === 'twister') return mul(sub(cross(up, out), mul(out, 0.6)), k * 1.3);
  return mul(out, o.kind === 'hole' ? -k * 1.3 : o.kind === 'volcano' || o.kind === 'wave' ? k : 0);
}

interface Stamp { p: Vec3; r: number; k: number; born: number; dir: Vec3 }

export class Field {
  readonly noise: WebGLTexture;
  private map: Target; private stampVao: WebGLVertexArrayObject; private stamps: Stream; private stampProg: Shader;
  private trail: Stamp[] = []; private now: Stamp[] = [];
  private blast = { dir: [0, 1, 0] as Vec3, front: 0, power: 0, speed: 140, live: false };
  private hits: Array<{ dir: Vec3; r: number; seed: number; born: number; fast?: number }> = []; private clock = 0; private hitV = new Float32Array(HITS * 4); private hitK = new Float32Array(HITS * 3);
  private T: Vec3 = [1, 0, 0]; private B: Vec3 = [0, 0, 1]; private O: Vec3 = [0, 0, 0]; private rot = new Float32Array(9); private angle = 0;
  private data = new Float32Array(8 * 256);
  private tile = new Float32Array(PN * PN * 4); private pullC = new Float32Array(PULLS * 4); private pullT = new Float32Array(PULLS * 3); private pullB = new Float32Array(PULLS * 3);

  constructor(private gl: GL) {
    const N = 64, tri = new Fullscreen(gl), fbo = gl.createFramebuffer();
    this.noise = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, this.noise);
    gl.texStorage3D(gl.TEXTURE_3D, 7, gl.RGBA8, N, N, N);
    const p = new Shader(gl, FULLSCREEN_VS, NOISE_FS, 'flora.noise');
    whenReady(async () => {
    p.use(); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, N, N);
    for (let z = 0; z < N; z++) { gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.noise, 0, z); p.f('uZ', (z + 0.5) / N); tri.draw(); await turn(0.02); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fbo);
    gl.bindTexture(gl.TEXTURE_3D, this.noise); gl.generateMipmap(gl.TEXTURE_3D);
    });
    gl.bindTexture(gl.TEXTURE_3D, this.noise);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    this.map = new Target(gl, 256, 256 + PN);
    this.stamps = new Stream(gl);
    this.stampVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.stampVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stamps.buf);
    for (let i = 0; i < 2; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(i, 1); }
    gl.bindVertexArray(null);
    this.stampProg = new Shader(gl, `#version 300 es
precision highp float; layout(location=0) in vec4 a; layout(location=1) in vec4 b; out vec2 q; flat out vec4 vb;
void main() { q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vb = vec4(b.xy, a.w, 0.0); gl_Position = vec4((a.xy + q * a.z) / ${PUSH_SPAN / 2}.0, 0.0, 1.0); }`, `#version 300 es
precision highp float; in vec2 q; flat in vec4 vb; out vec4 o;
void main() { float l = length(q); if (l > 1.0) discard; float w = vb.z * (1.0 - l * l); w *= 2.0 - w;
  o = vec4((q / max(l, 0.05) * min(1.0, l * 2.0) * 0.5 + vb.xy * 0.75) * w, 0.0, w); }`, 'flora.push');
  }

  /** Time turns back within `radius` m: the scars there age by themselves in about two seconds. */
  mend(dir: Vec3, radius: number): void { const d = norm(dir), c = Math.cos(Math.min(3, radius / R)); for (const h of this.hits) if (!h.fast && dot(h.dir, d) > c) h.fast = 140; }
  /** A meteor came down: its thrown-out earth covers the ground for some minutes. */
  hit(dir: Vec3, r: number, seed: number): void { this.hits.unshift({ dir: norm(dir), r, seed, born: this.clock }); this.hits.length = Math.min(this.hits.length, HITS); }
  /** Share of the thrown-out earth that lies there now. */
  static cover(age: number): number { return clamp((age - 0.7) / 2.2, 0, 1) * clamp((270 - age) / 90, 0, 1); }
  /** Something heavy stands here this frame. */
  press(p: Vec3, r: number, k: number, dir: Vec3 = [0, 0, 0]): void { if (this.now.length < 160) this.now.push({ p, r, k, born: 0, dir }); }

  update(f: Frame): void {
    const gl = this.gl, pl = f.player, B = this.blast, sb = f.sim.blast; this.clock = f.time;
    this.hitK.fill(0); this.hits.forEach((h, i) => { if (h.fast) h.born -= h.fast * f.dt; this.hitV.set([...h.dir, h.r], i * 4); this.hitK.set([Field.cover(f.time - h.born), h.seed, Math.cos((3.4 * h.r) / R)], i * 3); });
    if (sb) {
      if (!B.live || sb.front < B.front - 1 || dot(sb.dir, B.dir) < 0.9999) { B.speed = 140; B.live = true; }
      else if (f.dt > 0) B.speed += (Math.max(20, (sb.front - B.front) / f.dt) - B.speed) * 0.2;
      B.dir = sb.dir; B.front = sb.front; B.power = Math.max(sb.power, B.power * 0.98);
    } else if (B.live) { B.front += B.speed * f.dt; B.power *= Math.exp(-f.dt * 0.25); if (B.power < 0.01) { B.live = false; B.power = 0; } }

    this.angle = (this.angle + (WIND_SPEED / R) * f.dt) % (Math.PI * 2);
    const c = Math.cos(-this.angle), s = Math.sin(-this.angle), a = WIND_AXIS, k = 1 - c;
    this.rot.set([c + a[0] * a[0] * k, a[0] * a[1] * k + a[2] * s, a[0] * a[2] * k - a[1] * s, a[0] * a[1] * k - a[2] * s, c + a[1] * a[1] * k, a[1] * a[2] * k + a[0] * s,
      a[0] * a[2] * k + a[1] * s, a[1] * a[2] * k - a[0] * s, c + a[2] * a[2] * k]);

    const last = this.trail[this.trail.length - 1], up = norm(pl.pos);
    if (pl.grounded && !pl.swimming && (!last || len(sub(last.p, pl.pos)) > 0.38)) {
      const v = tangent(pl.vel, up), l = len(v);
      this.trail.push({ p: pl.pos, r: 0.42, k: 0.8, born: f.time, dir: l > 0.3 ? mul(v, 1 / l) : [0, 0, 0] });
      if (this.trail.length > 60) this.trail.shift();
    }
    while (this.trail.length && f.time - this.trail[0].born > 9) this.trail.shift();
    this.press(pl.pos, 0.46, pl.swimming ? 0 : 0.9);
    const alt = len(pl.pos) - R - f.sim.ground(up).h;
    if (pl.flying && alt < 9) for (let i = 0; i < 3; i++) {
      const w = f.time * (9 + i * 3.1) + i * 2; this.press([pl.pos[0] + Math.sin(w) * 0.5, pl.pos[1] + Math.cos(w * 1.3) * 0.5, pl.pos[2] + Math.sin(w * 0.7) * 0.5], 1.6 + alt * 0.35 + i * 0.5, 0.5 * (1 - alt / 9));
    }

    [this.T, this.B] = basis(up); this.O = pl.pos;
    let n = 0; const d = this.data;
    const put = (q: Stamp, w: number): void => {
      const e = sub(q.p, this.O), x = dot(e, this.T), y = dot(e, this.B);
      if (w < 0.01 || Math.abs(x) > PUSH_SPAN / 2 || Math.abs(y) > PUSH_SPAN / 2 || Math.abs(dot(e, up)) > 12 || n > 250) return;
      d.set([x, y, q.r, w, dot(q.dir, this.T), dot(q.dir, this.B), 0, 0], n++ * 8);
    };
    for (const q of this.trail) { const t = (f.time - q.born) / 9; put(q, q.k * (1 - t) * (1 - t)); }
    for (const q of this.now) put(q, q.k);
    this.now.length = 0;
    this.stamps.set(d, n * 8);
    this.map.bind(); gl.viewport(0, 0, 256, 256); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.blendEquationSeparate(gl.FUNC_ADD, gl.MAX);
    this.stampProg.use(); gl.bindVertexArray(this.stampVao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND); gl.bindVertexArray(null); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.pulls(f);
  }

  private tiles: Array<{ kind: string; dir: Vec3; seen: number; t: Vec3; b: Vec3; w: number } | null> = Array.from({ length: PULLS }, () => null);
  private gift = { dir: [0, 1, 0] as Vec3, r: 1, k: 0 };
  /** Ask the strongest omens how they pull, on a coarse grid over their reach (one tile per frame is refreshed). Plants lean with it, whatever the power is. */
  private pulls(f: Frame): void {
    const gl = this.gl, a = this.tile, T = this.tiles;
    let n = 0;
    for (const o of f.omens) {
      if (o.power < 0.01 || o.kind === 'meteor' || isGift(o.kind) || o.kind === 'storm' || (!o.pull && o.phase !== 'now') || n >= PULLS) continue; // the meteor's push is the shock front above
      const c = norm(o.dir), known = T.findIndex((t) => t && t.kind === o.kind && dot(t.dir, c) > Math.cos(30 / R)), i = known >= 0 ? known : T.findIndex((t) => !t || t.seen < f.index - 3);
      if (i < 0) continue;
      n++;
      if (known >= 0 && f.index % 2 !== i % 2) { T[i]!.seen = f.index; continue; }
      const [t, b] = basis(c), half = clamp(Math.max(o.reach * 0.8, o.radius * 2), 20, 150) / R, h = f.sim.ground(c).h;
      for (let y = 0; y < PN; y++) for (let x = 0; x < PN; x++) {
        const u = (((x + 0.5) / PN) * 2 - 1) * half, v = (((y + 0.5) / PN) * 2 - 1) * half, w = Math.sqrt(Math.max(0.05, 1 - u * u - v * v)), d: Vec3 = [c[0] * w + t[0] * u + b[0] * v, c[1] * w + t[1] * u + b[1] * v, c[2] * w + t[2] * u + b[2] * v], p = mul(d, R + h + 3);
        const g = tangent(o.pull ? o.pull(p) : guess(o, p), d), l = len(g), k = l < 1e4 ? 1.15 / (l + 12) : 0, q = (y * PN + x) * 4, e = Math.min(1, (PN / 2 - Math.max(Math.abs(x + 0.5 - PN / 2), Math.abs(y + 0.5 - PN / 2))) / 4);
        a[q] = g[0] * k * e || 0; a[q + 1] = g[1] * k * e || 0; a[q + 2] = g[2] * k * e || 0; a[q + 3] = 1;
      }
      gl.bindTexture(gl.TEXTURE_2D, this.map.tex); gl.texSubImage2D(gl.TEXTURE_2D, 0, i * PN, 256, PN, PN, gl.RGBA, gl.FLOAT, a);
      T[i] = { kind: o.kind, dir: c, seen: f.index, t, b, w: 1 / half };
    }
    T.forEach((t, i) => { const on = t && t.seen >= f.index - 1; this.pullC.set(on ? [...t.dir, t.w] : [0, 0, 0, 0], i * 4); if (on) { this.pullT.set(t.t, i * 3); this.pullB.set(t.b, i * 3); } });
    // Life: the strongest one counts; it fades over a second after the power has let go.
    const life = f.omens.find((o) => (o.kind === 'life' || o.kind === 'mend') && o.power > 0.02 && o.phase !== 'after'), G = this.gift;
    if (life) { G.dir = norm(life.dir); G.r = life.radius; G.k = Math.min(1, G.k + f.dt * 4, life.power * 2); } else G.k = Math.max(0, G.k - f.dt * 0.8);
  }
  /** 0..1: how strongly life is being given right now, anywhere. */
  get giving(): number { return this.gift.k; }

  /** Units 0-3. Call after program.use(). */
  bind(p: Shader, f: Frame): void {
    const gl = this.gl, B = this.blast, st = f.sim.storm;
    p.tex('uSurfV', 0, f.sim.state.surf, gl.TEXTURE_CUBE_MAP).tex('uLifeV', 1, f.sim.state.life, gl.TEXTURE_CUBE_MAP).tex('uNoise', 2, this.noise, gl.TEXTURE_3D).tex('uPush', 3, this.map.tex);
    p.v3('uEye', f.cam.pos).f('uT', f.time).f('uGale', f.sim.stormPower * 0.25).m3('uWindM', this.rot);
    p.f('uBlast', B.dir[0], B.dir[1], B.dir[2], B.front).f('uBlastK', B.live ? B.power : 0, 1 / Math.max(20, B.speed)).f('uStorm', st[0], st[1], st[2], f.sim.stormPower);
    p.v3('uPushO', this.O).v3('uPushT', this.T).v3('uPushB', this.B);
    this.bindLens(p, f); this.bindHits(p);
    const G = this.gift; p.f('uGift', G.dir[0], G.dir[1], G.dir[2], Math.cos(Math.min(3, G.r / R))).f('uGiftK', G.k);
    p.v4s('uPullC', this.pullC).v3s('uPullT', this.pullT).v3s('uPullB', this.pullB);
  }
  /** For shaders that use LENS_GLSL without the rest: the explorer's chest, and how much it counts (nothing from far out). */
  bindLens(p: Shader, f: Frame): void { const q = f.player.pos, up = norm(q); p.f('uLens', q[0] + up[0] * 1.1, q[1] + up[1] * 1.1, q[2] + up[2] * 1.1, clamp((0.3 - f.zoom) / 0.1, 0, 1)); }
  /** For fragment shaders that use HIT_GLSL without the rest. */
  bindHits(p: Shader): void { p.v4s('uHit', this.hitV).v3s('uHitK', this.hitK); }
  /** Metres the live shock front has travelled (0 = none). */
  get front(): number { return this.blast.live ? this.blast.front : 0; }
  /** Wind at a point for CPU things (smoke, birds, boats): steady part only. */
  breeze(p: Vec3): Vec3 { return mul(norm(cross(WIND_AXIS, norm(p))), WIND_SPEED); }
}
