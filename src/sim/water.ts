/**
 * Shallow water on the sphere. A coarse grid (half the resolution of the terrain) carries the water column and the flow through
 * each of the four cell edges; whatever leaves one cell enters exactly one other, so no water is ever lost, not even across the
 * edges of the cube. The surface is driven only by differences of its level: a lake at rest stays at rest to the last bit.
 *
 *   state: r = bed (m above R)  g = water column (m)  b = d(column)/dt (m/s)  a = foam 0..1
 *   flux:  outflow (m3/s) through +i, -i, +j, -j; only one of a pair is ever non-zero
 */
import { GRAVITY, R } from '../contracts';
import { Fullscreen, FULLSCREEN_VS, Program, whenReady, type GL } from '../gl/gl';
import type { Vec3 } from '../math';
import { Faces, GRID_GLSL } from './grid';

export const MAX_RAIN = 4, MAX_PUSH = 4, MAX_WAVE = 3;
const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray; precision highp samplerCube;
`;

export interface WaterInput {
  /** Rain cells: direction, radius (m), rate (m/s). */
  rain: Array<{ dir: Vec3; radius: number; rate: number }>;
  /** Pressure pushing the water away from a point: direction, radius (m), head (m of water). */
  push: Array<{ dir: Vec3; radius: number; head: number }>;
  /** Travelling ring waves kept alive until they have crossed the planet: origin, distance of the crest (m), height (m). */
  wave: Array<{ dir: Vec3; front: number; height: number }>;
  /** Ground too hot for springs (fresh craters): direction, radius (m). */
  dry: Array<{ dir: Vec3; radius: number }>;
  /** Time turns back here: the water goes to where it stood when the world was born. speed = share of the way per second. */
  mend?: { dir: Vec3; radius: number; speed: number } | null;
  drizzle: number; // rain everywhere, m/s
  sea: number; // correction of the sea level, m/s
}

export class Water {
  state: [Faces, Faces];
  flux: [Faces, Faces];
  readonly table: Faces; // level the ground water rises to
  private first: Faces; // bed and water column the world was born with
  private pFlux: Program;
  private pDepth: Program;
  private tri: Fullscreen;

  constructor(private gl: GL, readonly n: number, terrain: Faces, surf0: WebGLTexture) {
    this.tri = new Fullscreen(gl);
    this.state = [new Faces(gl, n, gl.RGBA32F), new Faces(gl, n, gl.RGBA32F)];
    this.flux = [new Faces(gl, n, gl.RGBA16F), new Faces(gl, n, gl.RGBA16F)];
    this.table = new Faces(gl, n, gl.R32F); this.first = new Faces(gl, n, gl.RG16F);
    const metric = `
const int N = ${n};
const float DS = ${((2 * R) / n).toFixed(8)}, G = ${GRAVITY.toFixed(1)};
/** Edge length and centre distance (m) across edge e of cell c. */
vec2 edgeMetric(ivec2 c, int e) {
  vec2 p = (vec2(c) + 0.5) * 2.0 / float(N) - 1.0, h = vec2(STEP[e]) / float(N);
  p += h;
  float k = DS / (1.0 + dot(p, p)); vec2 q = sqrt(1.0 + p * p) * k;
  return e < 2 ? q.xy : q.yx;
}`;
    // First state: level = mean level of the wet texels, so shores start in balance.
    const init = new Program(gl, FULLSCREEN_VS, `${HEAD}
uniform sampler2DArray uTerr; uniform samplerCube uSurf; uniform int uF; out vec4 o; ${GRID_GLSL} const int N = ${n};
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy); float b = 0.0, l = 0.0, k = 0.0;
  for (int i = 0; i < 4; i++) {
    ivec3 t = ivec3(c * 2 + ivec2(i & 1, i >> 1), uF);
    float h = texelFetch(uTerr, t, 0).r, w = texture(uSurf, cellDir(t, N * 2)).g;
    b += h * 0.25; if (w > 0.001) { l += h + w; k += 1.0; }
  }
  o = vec4(b, k > 0.0 ? max(0.0, l / k - b) : 0.0, 0.0, 0.0);
}`, 'water init');
    whenReady(async () => {
      init.use().tex('uTerr', 0, terrain.tex, gl.TEXTURE_2D_ARRAY).tex('uSurf', 1, surf0, gl.TEXTURE_CUBE_MAP);
      for (const t of [this.state[0], this.first]) for (let f = 0; f < 6; f++) { t.bind(f); init.i('uF', f); await this.tri.bake(0.1); }
    });
    const table = new Program(gl, FULLSCREEN_VS, `${HEAD}
uniform sampler2DArray uS; uniform samplerCube uSurf; uniform int uF; out vec4 o; ${GRID_GLSL} const int N = ${n};
void main() {
  ivec3 c = ivec3(gl_FragCoord.xy, uF); vec4 s = texelFetch(uS, c, 0); vec3 d = cellDir(c, N);
  vec3 t = normalize(cross(abs(d.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0), d)), b = cross(d, t); float h = 0.0;
  for (int i = 0; i < 24; i++) { float a = float(i) * 2.39996, r = sqrt((float(i) + 0.5) / 24.0) * ${(18 / R).toFixed(5)}; h += texture(uSurf, normalize(d + (t * cos(a) + b * sin(a)) * r)).r; }
  o = vec4(s.g > 0.001 ? s.r + s.g : max(-0.3, min(h / 24.0, s.r) - 5.0));
}`, 'water table');
    whenReady(async () => {
      table.use().tex('uS', 0, this.state[0].tex, gl.TEXTURE_2D_ARRAY).tex('uSurf', 1, surf0, gl.TEXTURE_CUBE_MAP);
      for (let f = 0; f < 6; f++) { this.table.bind(f); table.i('uF', f); await this.tri.bake(0.4); }
    });

    this.pFlux = new Program(gl, FULLSCREEN_VS, `${HEAD}
uniform sampler2DArray uS, uQ; uniform int uF, uPushN, uWaveN; uniform float uDt;
uniform vec4 uPush[${MAX_PUSH}]; uniform float uHead[${MAX_PUSH}]; uniform vec4 uWave[${MAX_WAVE}]; uniform float uCrest[${MAX_WAVE}];
out vec4 o; ${GRID_GLSL} ${metric}
float arc(vec3 a, vec3 b) { return ${R}.0 * 2.0 * asin(clamp(distance(a, b) * 0.5, 0.0, 1.0)); }
float press(vec3 d) {
  float p = 0.0;
  for (int i = 0; i < uPushN; i++) { float r = arc(d, uPush[i].xyz) / uPush[i].w; if (r < 1.0) p += uHead[i] * (1.0 - r * r) * (1.0 - r * r); }
  return p;
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy); ivec3 me = ivec3(c, uF);
  vec4 s = texelFetch(uS, me, 0), q = texelFetch(uQ, me, 0);
  float H = s.x + s.y, total = 0.0;
  vec3 d = uPushN + uWaveN > 0 ? cellDir(me, N) : vec3(0.0);
  float p0 = uPushN > 0 ? press(d) : 0.0;
  vec4 u = vec4(0.0);
  for (int e = 0; e < 4; e++) {
    ivec3 n = cellAt(c + STEP[e], uF, N);
    vec4 t = texelFetch(uS, n, 0);
    float Hn = t.x + t.y, hs = max(H, Hn) - max(s.x, t.x);
    if (hs < 1e-4) continue;
    vec2 m = edgeMetric(c, e);
    float net = q[e] - texelFetch(uQ, n, 0)[backEdge(c, uF, N, e)];
    // Stiffness of the fastest ripple this cell can carry; the explicit scheme is stable below 4 (kept under 3.2 by slowing it down).
    float unit = 4.0 * G * uDt * uDt * (1.0 / (m.x * m.x) + 1.0 / (m.y * m.y)), deep = min(hs, 3.2 / unit);
    // The rate term looks ahead: it drains ripples of a few cells, leaves long waves alone, and never exceeds what stability allows.
    float ahead = uDt * clamp(0.5 * (3.4 / max(unit * deep, 1e-3) - 1.0), 0.0, 1.2);
    float fall = H - Hn + (s.z - t.z) * ahead;
    if (abs(fall) < 1e-5) fall = 0.0;
    if (uPushN > 0) fall += p0 - press(cellDir(n, N));
    net += uDt * G * deep * m.x / m.y * fall;
    for (int i = 0; i < uWaveN; i++) {
      vec3 dn = cellDir(n, N), w = uWave[i].xyz; float r = arc(normalize(d + dn), w), k = (r - uWave[i].w) / 17.0;
      if (abs(k) < 1.0 && hs > 1.5) {
        vec3 rad = normalize(d - w * dot(d, w) + 1e-6), to = normalize(dn - d); float al = dot(rad, to);
        float want = uCrest[i] * sqrt(G / deep) * al * hs * m.x * (1.0 - k * k);
        if (al * (want - net) > 0.0) net += (want - net) * min(1.0, uDt * 3.0) * al * al * (1.0 - k * k);
      }
    }
    float v = net / (hs * m.x), a = abs(v);
    net /= 1.0 + uDt * (0.006 + 0.25 * exp(-a * 60.0) + G * 0.0018 * a / pow(hs + 0.004, 1.3333));
    float cap = 0.6 * m.y / uDt * hs * m.x;
    net = clamp(net, -cap, cap);
    u[e] = max(net, 0.0); total += u[e];
  }
  // Never pour out more than there is.
  vec2 p = (vec2(c) + 0.5) * 2.0 / float(N) - 1.0; float area = DS * DS * pow(1.0 + dot(p, p), -1.5);
  o = total > 0.0 ? u * min(1.0, s.y * area * 0.98 / (total * uDt)) : u;
}`, 'water flux');

    this.pDepth = new Program(gl, FULLSCREEN_VS, `${HEAD}
uniform sampler2DArray uS, uQ, uTerr, uTab, uFirst; uniform vec4 uMend; uniform float uMendK; uniform int uF, uRainN; uniform float uDt, uSea, uDrizzle, uTime;
uniform vec4 uRain[${MAX_RAIN}], uDry[3]; uniform float uRate[${MAX_RAIN}]; uniform int uDryN;
out vec4 o; ${GRID_GLSL} ${metric}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy); ivec3 me = ivec3(c, uF);
  vec4 s = texelFetch(uS, me, 0), q = texelFetch(uQ, me, 0);
  float flow = 0.0, foam = 0.0, H = s.x + s.y; vec4 lev;
  for (int e = 0; e < 4; e++) {
    ivec3 n = cellAt(c + STEP[e], uF, N); vec4 t = texelFetch(uS, n, 0);
    float f = texelFetch(uQ, n, 0)[backEdge(c, uF, N, e)];
    flow += f; foam += f * t.w; lev[e] = t.y > 0.01 ? t.x + t.y : H;
  }
  vec2 p = (vec2(c) + 0.5) * 2.0 / float(N) - 1.0; float area = DS * DS * pow(1.0 + dot(p, p), -1.5);
  float gone = q.x + q.y + q.z + q.w, rate = (flow - gone) / area, W = max(0.0, s.y + uDt * rate);
  foam = W > 1e-4 ? (s.w * max(0.0, s.y - uDt * gone / area) + foam * uDt / area) / W : 0.0;
  // Bed and heat come straight from the fine terrain.
  vec2 g = vec2(0.0);
  for (int i = 0; i < 4; i++) g += 0.25 * texelFetch(uTerr, ivec3(c * 2 + ivec2(i & 1, i >> 1), uF), 0).rg;
  // White water: steep fronts and fast shallow flow.
  vec2 len = DS * sqrt(1.0 + p.yx * p.yx) / (1.0 + dot(p, p));
  float slope = length(vec2(lev.x - lev.y, lev.z - lev.w) / (2.0 * len));
  float speed = length(vec2(q.x + q.y, q.z + q.w)) / (max(W, 0.05) * len.x);
  float open = smoothstep(1.0, 5.0, W), make = smoothstep(mix(0.10, 0.20, open), mix(0.42, 0.62, open), slope) * smoothstep(0.04, 0.25, W) * smoothstep(0.4, 2.5, speed + abs(rate));
  foam = clamp(foam + uDt * (make * 3.2 * (1.0 - foam) - foam * mix(0.24, 0.50, open)), 0.0, 1.0);
  // Rain, springs that fill dug ground, seepage, boiling on hot rock, and the slow correction that keeps the ocean's volume.
  float table = texelFetch(uTab, me, 0).r, lvl = g.x + W, src = uDrizzle;
  if (uRainN > 0) {
    vec3 d = cellDir(me, N);
    for (int i = 0; i < uRainN; i++) { float r = ${R}.0 * distance(d, uRain[i].xyz) / uRain[i].w; if (r < 1.0) src += uRate[i] * (1.0 - r * r); }
  }
  float cold = smoothstep(0.35, 0.1, g.y);
  for (int i = 0; i < uDryN; i++) if (${R}.0 * distance(cellDir(me, N), uDry[i].xyz) < uDry[i].w) { cold = 0.0; g.y = max(g.y, 0.5); }
  if (lvl < table - 0.01 && g.x < table - 0.05) src += cold * min(0.35, (table - lvl) * 0.5);
  else if (g.x > -0.5 && W > 0.0 && lvl > table + 0.05) src -= mix(0.006, 0.0012, smoothstep(0.05, 0.6, W));
  src -= (1.0 - cold) * smoothstep(0.0, 0.4, W) * 0.25 * g.y;
  if (g.x < -2.0) src += uSea;
  W = max(0.0, W + src * uDt);
  if (uMendK > 0.0) { float r = ${R}.0 * distance(cellDir(me, N), uMend.xyz) / uMend.w; if (r < 1.0) W = mix(W, texelFetch(uFirst, me, 0).g, min(1.0, uMendK * uDt) * smoothstep(1.0, 0.75, r)); }
  o = vec4(g.x, W, rate, foam);
}`, 'water depth');
  }

  /** One explicit step; dt must stay at or below 1/60 s. */
  step(dt: number, terrain: Faces, inp: WaterInput, time: number): void { this.flow(dt, inp); this.settle(dt, terrain, inp, time); }

  private due = 0; // s that have passed since the last step (lean)
  private span = 0; private part = 0; // length of the step under way, how many of its four parts are done (three faces each: flow, flow, levels, levels)
  /**
   * The same water for a weak graphics chip: the cost of a frame must not grow when the frames get slow, or they get slower still. While something big moves
   * it, one step a frame of up to 1/15 s; otherwise one step in several frames, `parts` quarters of it in each: first the flow and then the levels, three faces at a time. The scheme stays stable by itself
   * (see `deep`): in long steps only the deep, fast swell runs a little slower, and the great waves are driven along anyway.
   */
  lean(dt: number, terrain: Faces, inp: WaterInput, time: number, parts: number): void {
    this.due += dt;
    if (!this.part) { if (parts > 3) { this.step(Math.min(this.due, 1 / 15), terrain, inp, time); this.due = 0; return; } this.span = Math.min(this.due, 0.2); this.due = 0; }
    do { const k = this.part, f0 = k & 1 ? 3 : 0; if (k < 2) this.flow(this.span, inp, f0, f0 + 3); else this.settle(this.span, terrain, inp, time, f0, f0 + 3); this.part = (k + 1) & 3; } while (--parts > 0 && this.part);
  }

  private list(p: Program, name: string, list: Array<{ dir: Vec3 }>, w: (i: number) => number, max: number): void {
    for (let i = 0; i < Math.min(max, list.length); i++) p.f(`${name}[${i}]`, list[i].dir[0], list[i].dir[1], list[i].dir[2], w(i));
  }
  /** First half: how much runs through every edge. */
  private flow(dt: number, inp: WaterInput, f0 = 0, f1 = 6): void {
    const gl = this.gl, arr = gl.TEXTURE_2D_ARRAY, a = this.pFlux.use(), wave = inp.wave.slice(0, MAX_WAVE), push = inp.push.slice(0, MAX_PUSH);
    a.tex('uS', 0, this.state[0].tex, arr).tex('uQ', 1, this.flux[0].tex, arr).f('uDt', dt).i('uPushN', push.length).i('uWaveN', wave.length);
    this.list(a, 'uPush', push, (i) => push[i].radius, MAX_PUSH); push.forEach((p, i) => a.f(`uHead[${i}]`, p.head));
    this.list(a, 'uWave', wave, (i) => wave[i].front, MAX_WAVE); wave.forEach((p, i) => a.f(`uCrest[${i}]`, p.height));
    for (let f = f0; f < f1; f++) { this.flux[1].bind(f); a.i('uF', f); this.tri.draw(); }
    if (f1 === 6) this.flux.reverse();
  }
  /** Second half: the new levels. */
  private settle(dt: number, terrain: Faces, inp: WaterInput, time: number, f0 = 0, f1 = 6): void {
    const gl = this.gl, arr = gl.TEXTURE_2D_ARRAY, rain = inp.rain.slice(0, MAX_RAIN), b = this.pDepth.use();
    b.tex('uS', 0, this.state[0].tex, arr).tex('uQ', 1, this.flux[0].tex, arr).tex('uTerr', 2, terrain.tex, arr).tex('uTab', 3, this.table.tex, arr).tex('uFirst', 4, this.first.tex, arr);
    const m = inp.mend; b.f('uMend', m ? m.dir[0] : 0, m ? m.dir[1] : 1, m ? m.dir[2] : 0, m ? m.radius : 1).f('uMendK', m ? m.speed : 0);
    b.f('uDt', dt).f('uSea', inp.sea).f('uDrizzle', inp.drizzle).f('uTime', time).i('uRainN', rain.length);
    this.list(b, 'uRain', rain, (i) => rain[i].radius, MAX_RAIN); rain.forEach((p, i) => b.f(`uRate[${i}]`, p.rate));
    inp.dry.slice(0, 3).forEach((d, i) => b.f(`uDry[${i}]`, d.dir[0], d.dir[1], d.dir[2], d.radius)); b.i('uDryN', Math.min(3, inp.dry.length));
    for (let f = f0; f < f1; f++) { this.state[1].bind(f); b.i('uF', f); this.tri.draw(); }
    if (f1 === 6) this.state.reverse();
  }
}
