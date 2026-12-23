/**
 * Volumetric clouds in the shell CLOUD_LO..CLOUD_HI, and a thin veil of ice cloud above them.
 *   noise    tiling 3D textures, made once
 *   map      cube, made once: weather systems, ragged edges, cells, filaments; drawn out by whirls and warped flow
 *   weather  cube: r = cover, g = tower height 0..1, b = storm darkness, a = shock ring; follows sim.storm, torn open by sim.blast
 *   light    cube: sunlight left at four heights of the shell. Channel r also is the shadow the clouds throw on everything below.
 *   march    one pixel in four per frame, in turn; the full-resolution history puts them together
 */
import { CLOUD_HI, CLOUD_LO, R, type Frame } from '../contracts';
import { CUBE_GLSL } from '../gl/cube';
import { Fullscreen, FULLSCREEN_VS, turn, whenReady, type GL } from '../gl/gl';
import { dot, type Vec3 } from '../math';
import { card } from '../perf/card';
import { AIR_GLSL, SKYVIEW_GLSL, type Atmosphere } from './atmo';
import { fromSpawn } from '../world/gen';
import { makeFbo, makeTex, Prog, Rt } from './glx';
import { fireC, fireP, FIRES, LIT_GLSL } from './lit';
import { CubeMap, faceDot } from './maps';
import { smooth, type View } from './view';

const FINE = 32, WEATHER = 256, LIGHT = 224, TH = CLOUD_HI - CLOUD_LO;
const TURNS = [[0, 0], [1, 1], [1, 0], [0, 1]]; // which pixel of a 2x2 block is marched this frame

const NOISE3 = `
uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
`;
/** Periodic noises for the 3D textures. */
const TILED = `${NOISE3}
vec3 h3(ivec3 p, int m, int s) { p = ((p % m) + m) % m; return vec3(pcg(uvec3(p + s * 57)) >> 8u) / 16777216.0; }
float worley(vec3 p, int m, int s) {
  p *= float(m); vec3 fl = floor(p), f = p - fl; float d = 9.0;
  for (int i = 0; i < 27 * uOne; i++) { ivec3 o = ivec3(i % 3, (i / 3) % 3, i / 9) - 1; vec3 r = vec3(o) + h3(ivec3(fl) + o, m, s) - f; d = min(d, dot(r, r)); }
  return 1.0 - clamp(sqrt(d), 0.0, 1.0);
}
float perlin(vec3 p, int m, int s) {
  p *= float(m); vec3 fl = floor(p), f = p - fl, u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); float v = 0.0;
  for (int c = 0; c < 8 * uOne; c++) { ivec3 o = ivec3(c & 1, (c >> 1) & 1, c >> 2); vec3 fo = vec3(o), w = mix(1.0 - u, u, fo); v += dot(h3(ivec3(fl) + o, m, s) * 2.0 - 1.0, f - fo) * w.x * w.y * w.z; }
  return v;
}
float wfbm(vec3 p, int m, int s) { return worley(p, m, s) * 0.625 + worley(p, m * 2, s + 1) * 0.25 + worley(p, m * 4, s + 2) * 0.125; }
`;
/** Endless gradient noise for the maps on the sphere. */
const FREE = `${NOISE3}
float n3(vec3 p, int s) { vec3 fl = floor(p), f = p - fl, u = f * f * (3.0 - 2.0 * f); float v = 0.0; for (int c = 0; c < 8 * uOne; c++) { ivec3 k = ivec3(c & 1, (c >> 1) & 1, c >> 2); vec3 fo = vec3(k), w = mix(1.0 - u, u, fo); v += dot(vec3(pcg(uvec3(ivec3(fl) + k + 4096 + s * 57)) >> 8u) / 8388608.0 - 1.0, f - fo) * w.x * w.y * w.z; } return v; }
float fb(vec3 p, int s, int oct) { float a = 0.5, v = 0.0; for (int i = 0; i < oct * uOne; i++) { v += a * n3(p, s + i); p = p * 2.05 + 3.7; a *= 0.52; } return v; }
`;

/** Density shared by the march and the light map. */
export const CLOUD_GLSL = `
uniform sampler3D uBase, uFine; uniform samplerCube uWeather; uniform vec4 uWind; // cos, sin of the drift angle, evolution, 1 = seen from space
uniform vec2 uShell; // radius of the cloud base, thickness; the deck settles lower and thinner when the camera leaves for space
uniform float uAbove; // 1 = the camera looks down on the deck: its top must have heads and hollows, which nobody sees from below
#define CLO uShell.x
#define CTH uShell.y
float cl_remap(float v, float a, float b) { return clamp((v - a) / (b - a), 0.0, 1.0); }
vec3 cl_turn(vec3 p) { return vec3(p.x * uWind.x - p.z * uWind.y, p.y, p.x * uWind.y + p.z * uWind.x); }
vec3 cl_space(vec3 p, float x) { return cl_turn(p * (${R + CLOUD_LO}.0 + ${TH}.0 * x) / length(p)); }
float cl_shape(vec3 q, vec4 w, float x, float lod) {
  float top = mix(0.34, 1.0, w.g), prof = smoothstep(0.0, 0.09, x) * smoothstep(top, top * 0.42, x), ring = w.a * smoothstep(0.0, 0.16, x);
  if (w.r * prof + ring < 0.02) return 0.0;
  vec4 n = textureLod(uBase, q / 88.0 + vec3(0.0, uWind.z, 0.0), lod); if (uAbove > 0.0) { top *= mix(1.0, min(0.42 + 1.15 * n.g, 1.0), uAbove); prof = smoothstep(0.0, 0.09, x) * smoothstep(top, top * 0.42, x); }
  if (ring > 0.02) { float head = clamp(0.56 + 1.25 * (n.r - 0.58) + 0.55 * (n.b - 0.5), 0.28, 0.98); ring *= smoothstep(head, head - 0.30, x); } // the shock rolls the clouds up into heads of different height
  float s = cl_remap(n.r, dot(n.gba, vec3(0.625, 0.25, 0.125)) - 1.0, 1.0);
  float c = w.r * mix(0.62, 1.0, prof);
  return max(cl_remap(s * mix(0.72, 1.0, prof), 1.0 - c, 1.0) * smoothstep(0.0, 0.25, prof), smoothstep(0.05, 0.70, ring * (0.20 + 1.20 * n.r) - (1.0 - ring) * 0.36 * n.g));
}
float cl_erode(vec3 q, float s, float x, float lod) {
  vec3 n = textureLod(uFine, q / 17.0 + vec3(uWind.z * 3.0, 0.0, 0.0), lod).rgb; float f = dot(n, vec3(0.625, 0.25, 0.125));
  if (lod < 1.6) f += (dot(textureLod(uFine, q / 4.3, lod + 1.9).rgb, vec3(0.625, 0.25, 0.125)) - 0.5) * 0.72 * (1.6 - lod);
  f = mix(1.0 - f, f, clamp(x * 5.0, 0.0, 1.0));
  return smoothstep(0.0, 0.55, cl_remap(s, f * mix(0.66, 0.30, s), 1.0));
}
`;

export class Clouds {
  readonly light: CubeMap;
  private map: CubeMap;
  private weather: CubeMap;
  private base: WebGLTexture;
  private fine: WebGLTexture;
  private pWeather: Prog; private pLight: Prog; private pMarch: Prog; private pBlend: Prog; private pOut: Prog;
  private raw!: { tex: WebGLTexture; fb: WebGLFramebuffer };
  private hist: [Rt, Rt];
  private w = 0; private h = 0; private flip = 0; private tick = 0; private since = 0;
  private tear = { dir: [0, 1, 0] as Vec3, front: 0, power: 0 };
  readonly shell: [number, number] = [R + CLOUD_LO, TH];
  private far = 0; private above = 0;

  constructor(private gl: GL, private tri: Fullscreen) {
    const v = '#version 300 es\nprecision highp float; precision highp int; in vec2 vUv;', cube = gl.TEXTURE_CUBE_MAP, BASE = card.phone ? 96 : 128, MAP = card.phone ? 256 : 512;
    this.base = makeTex(gl, { target: gl.TEXTURE_3D, format: gl.RGBA8, w: BASE, d: BASE, levels: 6, filter: 'mip', wrap: gl.REPEAT });
    this.fine = makeTex(gl, { target: gl.TEXTURE_3D, format: gl.RGBA8, w: FINE, d: FINE, levels: 4, filter: 'mip', wrap: gl.REPEAT });
    const pb = new Prog(gl, FULLSCREEN_VS, `${v} out vec4 o; uniform int uOne; uniform float uZ; ${TILED}
void main() {
  vec3 p = vec3(vUv, uZ); float a = 0.5, s = 0.0; int m = 4;
  for (int i = 0; i < 5 * uOne; i++) { s += a * perlin(p, m, 11 + i); m *= 2; a *= 0.55; }
  float w1 = wfbm(p, 4, 21), w2 = wfbm(p, 8, 31), w3 = wfbm(p, 16, 41);
  float pn = clamp(s * 1.05 + 0.5, 0.0, 1.0); o = vec4(clamp(mix(w1, 1.0, pn) * 1.08 - 0.06, 0.0, 1.0), w1, w2, w3);
}`, 'clouds.base');
    const pf = new Prog(gl, FULLSCREEN_VS, `${v} out vec4 o; uniform int uOne; uniform float uZ; ${TILED}
void main() { vec3 p = vec3(vUv, uZ); o = vec4(wfbm(p, 2, 5), wfbm(p, 4, 9), wfbm(p, 8, 13), 1.0); }`, 'clouds.fine');
    for (const [p, t, n] of [[pb, this.base, BASE], [pf, this.fine, FINE]] as const) whenReady(async () => {
      p.use().i('uOne', 1); gl.viewport(0, 0, n, n);
      const fb = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      for (let i = 0; i < n; i++) { gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, i); p.f('uZ', (i + 0.5) / n); tri.draw(); await turn(t === this.base ? 0.06 : 0.01); }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteProgram(p.prog);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_3D, t); gl.generateMipmap(gl.TEXTURE_3D); gl.bindTexture(gl.TEXTURE_3D, null);
    });
    this.map = new CubeMap(gl, MAP, gl.RGBA16F, 8);
    this.weather = new CubeMap(gl, WEATHER, gl.RGBA16F);
    this.light = new CubeMap(gl, LIGHT, gl.RGBA16F);
    this.hist = [new Rt(gl, gl.RGBA16F), new Rt(gl, gl.RGBA16F)];

    const pm = new Prog(gl, FULLSCREEN_VS, `${v} out vec4 o; uniform int uFace, uOne; ${CUBE_GLSL} ${FREE}
vec3 wv(vec3 p, int s) { return vec3(fb(p, s, 3), fb(p + 17.3, s + 7, 3), fb(p - 11.9, s + 13, 3)); }
vec3 spin(vec3 d, vec3 c, float k, float r) { float x = acos(clamp(dot(d, c), -1.0, 1.0)), a = k * exp(-x / r) * smoothstep(0.0, 0.06, x); return d * cos(a) + cross(c, d) * sin(a) + c * dot(c, d) * (1.0 - cos(a)); }
void main() {
  // whirls wind the cover into spirals; two rounds of warping draw it into fronts and filaments
  vec3 d = cubeDir(uFace, vUv), e = spin(d, normalize(vec3(-0.62, 0.36, 0.70)), 5.2, 0.17);
  e = spin(e, normalize(vec3(0.80, -0.42, 0.42)), -5.6, 0.19); e = spin(e, normalize(vec3(-0.35, -0.38, -0.86)), 4.6, 0.20); e = spin(e, normalize(vec3(0.52, 0.55, -0.65)), 4.4, 0.15);
  vec3 w1 = wv(e * 1.8, 3), w2 = wv(e * 3.7 + 1.9 * w1, 29);
  float big = fb(e * 1.9 + 1.25 * w1, 43, 5), mid = fb(e * 5.2 + 2.6 * w2 + w1, 53, 5), cells = fb(e * 15.0 + 4.0 * w2, 63, 4), ice = fb(vec3(e.x, e.y * 4.4, e.z) * 2.7 + 2.6 * w2 + 1.2 * w1, 73, 6);
  o = vec4(big, mid, cells, ice);
}`, 'clouds.map');
    whenReady(async () => {
      pm.use().i('uOne', 1); for (let i = 0; i < 6; i++) { this.map.bind(i); pm.i('uFace', i); await tri.bake(0.5); }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteProgram(pm.prog); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(cube, this.map.tex); gl.generateMipmap(cube);
    });

    this.pWeather = new Prog(gl, FULLSCREEN_VS, `${v} precision highp samplerCube; out vec4 o; uniform int uFace, uOne; uniform samplerCube uMap; uniform vec4 uWind, uStorm, uTear; uniform float uTearA; ${CUBE_GLSL} ${FREE}
void main() {
  vec3 d = cubeDir(uFace, vUv), q = vec3(d.x * uWind.x - d.z * uWind.y, d.y, d.x * uWind.y + d.z * uWind.x); vec4 m = texture(uMap, q); float lat = abs(q.y), slow = fb(q * 3.1 + vec3(0.0, uWind.z * 5.0, 7.0), 91, 2);
  float cov = 0.185 + m.r * 1.65 + m.g * 0.95 + m.b * 0.60 + slow * 0.35 + 0.10 * exp(-q.y * q.y * 40.0) - 0.10 * exp(-(lat - 0.42) * (lat - 0.42) * 30.0);
  cov = cov > 0.55 ? 0.55 + 0.30 * (1.0 - exp((0.55 - cov) / 0.30)) : cov; // even the thickest deck keeps its cells and gaps
  float tower = clamp(0.60 + m.r * 0.9 + m.g * 0.9, 0.12, 1.0);
  // low deck around the home range, so the peak stands above it
  float hr = acos(clamp(dot(d, normalize(vec3(0.118, 0.827, 0.548))), -1.0, 1.0)); float deck = exp(-hr * hr / 0.045); tower = mix(tower, 0.30, deck * 0.8);
  { float k = acos(clamp(dot(d, vec3(${fromSpawn(74, 2).map((x) => x.toFixed(5)).join(',')})), -1.0, 1.0)) * ${R}.0; cov -= 0.36 * smoothstep(96.0, 44.0, k + m.g * 40.0); } // fair weather over the landing site: the peak stays in sight
  { float k = acos(clamp(dot(d, vec3(${fromSpawn(6, -128).map((x) => x.toFixed(5)).join(',')})), -1.0, 1.0)) * ${R}.0; cov -= 0.24 * smoothstep(104.0, 40.0, k + m.g * 46.0); } // and over the bay, where the sun goes down
  // storm cell
  float sd = acos(clamp(dot(d, uStorm.xyz), -1.0, 1.0)) * ${R}.0, st = 0.0;
  if (uStorm.w > 0.0 && sd < 190.0) { // arms winding out of a dark heart, frayed at the rim
    vec3 sx = normalize(cross(uStorm.xyz, vec3(0.31, 0.87, 0.39))), sy = cross(uStorm.xyz, sx); float an = atan(dot(d, sy), dot(d, sx)), wind = sin(an * 2.0 + log(sd + 9.0) * 3.4 - uWind.z * 160.0);
    float x = sd * (1.0 - 0.20 * wind * smoothstep(8.0, 40.0, sd)) + m.r * 70.0 + m.g * 46.0 + m.b * 26.0; st = uStorm.w * smoothstep(84.0, 26.0, x);
  }
  cov = mix(cov, 0.90 + 0.45 * m.b + 0.25 * m.g, st); tower = mix(tower, 1.0 + 1.2 * m.b, st);
  // shock front: a dense bright ring, swept clean behind it, weather closing in again further back
  float td = acos(clamp(dot(d, uTear.xyz), -1.0, 1.0)) * ${R}.0 + m.g * 7.0; if (uTearA > 0.0) { vec3 az = normalize(d - uTear.xyz * dot(d, uTear.xyz) + 1e-5); td += (fb(az * 2.4 + 3.1, 97, 3) * 62.0 + fb(az * 13.0 + d * 5.0, 103, 3) * 46.0 + fb(d * 26.0, 101, 3) * 44.0) * smoothstep(0.0, 45.0, uTear.w) * mix(1.0, 0.45, uWind.w); } // torn into tongues and threads, up to thirty metres long
  float back = uTear.w - td, hole = uTearA * smoothstep(-12.0, 20.0, back) * mix(1.0, 0.45, smoothstep(140.0, 420.0, back)), rx = back + 6.0 + m.b * 13.0, rk = rx / ((12.0 + m.g * 9.0) * (rx > 0.0 ? 1.75 : 1.0)), ring = uTearA * exp(-rk * rk);
  if (ring > 0.01) ring *= mix(1.0, clamp(0.72 + 3.0 * fb(d * 19.0 + 7.7, 107, 3), 0.05, 1.25), mix(0.90, 0.35, uWind.w)); // heaps with sky between them, not a lid
  cov = cov * (1.0 - hole); tower = mix(tower, 1.0, ring);
  o = vec4(clamp(cov, 0.0, 1.15), tower, st, ring);
}`, 'clouds.weather');

    this.pLight = new Prog(gl, FULLSCREEN_VS, `${v} precision highp sampler3D; precision highp samplerCube; out vec4 o; uniform int uFace, uOne; uniform vec3 uSun; ${CUBE_GLSL} ${CLOUD_GLSL}
void main() {
  vec3 d = cubeDir(uFace, vUv); float mu = dot(d, uSun); vec4 res = vec4(1.0);
  if (mu > -0.55) for (int k = 0; k < 4 * uOne; k++) {
    vec3 p = d * (CLO + CTH * 0.3 * float(k)); float tau = 0.0, t = 0.8, dt = CTH * 0.05;
    for (int i = 0; i < 8 * uOne; i++) {
      vec3 s = p + uSun * (t + dt * 0.5); float r = length(s), x = (r - CLO) / CTH; if (x > 1.0) break;
      if (x > 0.0) { vec4 w = textureLod(uWeather, s, 0.0); tau += cl_shape(cl_space(s, x), w, x, 1.0 + 0.3 * float(i)) * dt * (1.0 + w.b); }
      t += dt; dt *= 1.42;
    }
    res[k] = exp(-tau * mix(0.30, 0.62, uWind.w));
  }
  o = res;
}`, 'clouds.light');

    // light, transparency and distances share one integer target: with two outputs Direct3D would compile this big shader a second time, at the first draw
    this.pMarch = new Prog(gl, FULLSCREEN_VS, `${v} out highp uvec4 o;
${LIT_GLSL} const float uDust = 0.0, uHR = 27.0, uHB = 0.0, uRG = ${R}.0, uNoon = 0.0; ${AIR_GLSL} ${SKYVIEW_GLSL} ${CLOUD_GLSL}
uniform sampler2D uD, uSkyR, uSkyM; uniform samplerCube uMap; uniform vec4 uTear; uniform float uTearA; uniform vec3 uFwd, uRight, uUp, uHere; uniform vec2 uTan, uZ, uOff, uIce; uniform vec4 uScr; uniform int uOne; uniform float uSteps, uFocal, uJit; uniform vec4 uFP[${FIRES}], uFC[${FIRES}]; // great fires below; uHere = sun cosine at the camera, share of a place's own hour, haze
float hg(float c, float g) { float k = 1.0 + g * g - 2.0 * g * c; return 0.0795775 * (1.0 - g * g) / (k * sqrt(k)); }
vec2 shell(vec3 o, vec3 d, float r) { float b = dot(o, d), c = dot(o, o) - r * r, q = b * b - c; if (q < 0.0) return vec2(1e9, -1e9); q = sqrt(q); return vec2(-b - q, -b + q); }
float sunLeft(vec4 l, float x) { x *= 3.3333; return x < 1.0 ? mix(l.x, l.y, x) : x < 2.0 ? mix(l.y, l.z, x - 1.0) : mix(l.z, l.w, min(x - 2.0, 1.0)); }
/** From the ground all clouds share the hour of the observer, as under a wide sky; from space every place has its own. */
float hour(float mu) { return mix(uHere.x, mu, uHere.y); }
/** Sunlight up there. For someone below, the clouds stand deeper in the air than their few metres: they catch the colours of the evening. */
vec3 sunUp(float h, float mu) { return lit_sunE(h * mix(0.40, 1.0, uWind.w), mu) * 3.14159; }
/** Where a blast tears the deck open, the rim must not hang there like a curtain: the lookup is bent with height, so that it bulges, overhangs and frays. */
float gTorn = 0.0;
vec3 torn(vec3 p, float x) {
  vec3 u = normalize(p); float k = uTearA * (1.0 - smoothstep(60.0, 150.0, abs(acos(clamp(dot(u, uTear.xyz), -1.0, 1.0)) * ${R}.0 - uTear.w))); gTorn = k; if (k < 0.01) return p;
  vec3 q = cl_space(p, x) / 57.0 + 0.31, n = vec3(textureLod(uBase, q, 0.7).g, dot(textureLod(uBase, q.yzx, 0.7).gba, vec3(0.625, 0.25, 0.125)), textureLod(uBase, q.zxy * 1.9, 0.7).g) - 0.5;
  return p + (normalize(u - uTear.xyz * dot(u, uTear.xyz) + 1e-5) * (60.0 * x * (1.0 - x) - 4.0) + n * 44.0) * k;
}
/** The lumps of a cloud at a place, for light that comes along its underside. */
float lumps(vec3 p, float x, float lod) {
  vec3 q = cl_space(p, clamp(x, 0.0, 1.0)); const vec3 K = vec3(0.625, 0.25, 0.125); vec4 b = textureLod(uBase, q / 88.0 + vec3(0.0, uWind.z, 0.0), lod);
  return b.r * 0.45 + dot(b.gba, K) * 0.35 + dot(textureLod(uFine, q / 17.0 + vec3(uWind.z * 3.0, 0.0, 0.0), lod).rgb, K) * 0.20;
}
vec3 gSky = vec3(0.0), gHaze = vec3(0.0); // colour of the sky behind, and how fast distance drowns things in it
/** The thin veil of ice high above: combed filaments. Premultiplied light, a = what passes through. */
vec4 ice(float t, vec3 rd, float c) {
  vec3 p = uCam + rd * t, up = normalize(p), q = cl_turn(up); float foot = t / uFocal, mu = hour(dot(up, uSun)), h = length(p) - ${R}.0; vec4 m = textureLod(uMap, q, max(0.0, log2(foot / 0.75)));
  vec3 s = vec3(q.x, q.y * 5.5, q.z) * ${R}.0 + 26.0 * vec3(m.g, m.b, -m.g); float a = textureLod(uBase, s / 173.0, max(0.0, log2(foot / 0.9))).r, b = dot(textureLod(uFine, s.zyx / 41.0, max(0.0, log2(foot / 0.8))).rgb, vec3(0.5, 0.3, 0.2));
  float k = smoothstep(0.02, 0.40, m.a + (a - 0.62) * 0.42) * (0.30 + 1.05 * b), up1 = abs(dot(rd, up)), od = uIce.y * k * k / max(up1, 0.24) * mix(1.0, smoothstep(0.12, 0.5, up1), uWind.w), T = exp(-od);
  vec3 S = sunUp(h * mix(0.62, 1.0, uWind.w), mu) * lit_far(textureLod(uFar, up, 0.0), h) * (0.85 * hg(c, 0.72) + 0.75 * hg(c, 0.2) + 0.05) + lit_sky(h, mu, 0.0) * 0.8 + uMoonE * 0.10;
  return vec4(mix(gSky, S, exp(-t * 0.8 * gHaze)) * (1.0 - T), T);
}
void main() {
  vec2 px = floor(gl_FragCoord.xy) * 2.0 + uOff, q = (px + 0.5) * uScr.zw * 2.0 - 1.0; vec3 dir = uFwd + uRight * q.x * uTan.x + uUp * q.y * uTan.y; float len = length(dir); vec3 rd = dir / len;
  float z0 = texelFetch(uD, min(ivec2(px), ivec2(uScr.xy) - 1), 0).r, tz = 2.0 * uZ.x * uZ.y / (uZ.y + uZ.x - (2.0 * z0 - 1.0) * (uZ.y - uZ.x)), tMax = z0 >= 1.0 ? 1e9 : tz * len;
  float c = dot(rd, uSun), T = 1.0, zSum = 0.0, zW = 0.0; vec3 C = vec3(0.0);
  if (uWind.w < 1.0) { // seen from below a sky's worth of air lies in between: far clouds sink into the colour of the sky behind them
    vec2 su = skyUv(rd); gSky = textureLod(uSkyR, su, 0.0).rgb + textureLod(uSkyM, su, 0.0).rgb * min(phaseM(c), 0.5);
    gHaze = uHere.z * (1.0 - uWind.w) * mix(1.0, 0.45, smoothstep(0.05, 0.55, dot(rd, uSkyUp))) * vec3(0.80, 1.0, 1.28) / 330.0; vec3 gd = lit_gloom(normalize(uCam + rd * min(shell(uCam, rd, CLO).y, 400.0))); gSky *= gd; gHaze *= 0.35 + 0.65 * gd; // under a storm the air itself is dark
  }
  // up to two stretches inside the shell: before and after the hollow below it
  vec2 a = shell(uCam, rd, CLO + CTH), b = shell(uCam, rd, CLO); vec2 s1 = vec2(max(a.x, 0.0), min(a.y, tMax)), s2 = vec2(0.0);
  if (b.y > 0.0) { if (b.x > 0.0) { s2 = vec2(b.y, s1.y); s1.y = min(s1.y, b.x); } else s1.x = max(s1.x, b.y); }
  float l1 = max(s1.y - s1.x, 0.0), l2 = max(s2.y - s2.x, 0.0), L = a.y <= 0.0 ? 0.0 : min(l1 + l2, 420.0);
  if (L > 0.05) {
    float wide = clamp(L / uSteps * 2.4, 0.6, 10.0), s = wide * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uJit);
    float ph0 = mix(hg(c, 0.80), hg(c, -0.18), 0.34), ph1 = mix(hg(c, 0.40), hg(c, -0.09), 0.34), ph2 = hg(c, 0.12), cm = dot(rd, uMoon), phm = mix(hg(cm, 0.6), 0.0796, 0.5);
    float gone = 9.0; // empty samples since the last cloud: long strides outside, short ones inside
    for (int i = 0; i < 120; i++) {
      if (s >= L || T < 0.012) break;
      float t = s < l1 ? s1.x + s : s2.x + s - l1; vec3 p = uCam + rd * t; float r = length(p), x = (r - CLO) / CTH, foot = t / uFocal, dt = clamp(max(L / uSteps * 0.5, foot * 4.0), 0.30, 2.6);
      vec4 w = textureLod(uWeather, uTearA > 0.0 && x > 0.0 && x < 1.0 ? torn(p, x) : p, 0.0); float step = gone > 4.0 ? wide : dt; bool hit = false;
      if (w.r + w.a > 0.05 && x > 0.0 && x < 1.0) {
        // the place itself, then two short probes towards the sun that carve the surface; one loop, so the compiler sees the code only once
        vec3 up = p / r; float lod = max(0.0, log2(max(foot, dt * 0.16) / 0.69)), mu = dot(up, uSun), a1 = max(CTH * 0.034, foot * 2.2), a2 = a1 * 2.7, a3 = max(CTH * 0.15, foot * 4.0), g = 0.0, d = 0.0, n1 = 0.0, n2 = 0.0, n3 = 0.0; vec3 F = vec3(0.0), fd = vec3(0.0);
        for (int k = 0; k < ${FIRES} * uOne; k++) { vec3 l = uFP[k].xyz - p; float y = dot(l, l) / max(uFP[k].w * uFP[k].w, 1.0); if (y < 1.0) { vec3 e = uFC[k].rgb * (1.0 - y) * (1.0 - y) / (1.0 + 11.0 * y); F += e; fd += normalize(l) * e.r; } } // great fires below
        bool lit = F.r > 0.02; if (lit) fd = normalize(fd + 1e-5);
        for (int k = 0; k < 4 * uOne; k++) { // the last probe goes towards the fire
          vec3 to = k == 3 ? fd : uSun; float a = k == 0 ? 0.0 : k == 1 ? a1 : k == 2 ? a2 : a3, xk = k == 0 ? x : clamp(x + a * dot(up, to) / CTH, 0.0, 1.0); vec3 q3 = cl_space(p + to * a, xk); float v = cl_shape(q3, w, xk, k > 1 ? lod + 0.5 : lod);
          if (k == 3) { n3 = v; break; }
          if (k == 2) { n2 = v; if (lit) continue; break; }
          if (k == 0) { g = v; if (g <= 0.0 || gone > 4.0) break; }
          v = cl_erode(q3, v, xk, k == 0 ? max(0.0, log2(max(foot * 0.8, dt * 0.12) / 0.53)) : lod + 1.0);
          if (k == 0) { d = v; if (d <= 0.002) break; } else n1 = v;
        }
        vec3 e0 = cl_space(p, 0.0); hit = g > 0.0; if (hit && gone > 4.0) { s = max(s - wide * 0.75, 0.0); gone = 0.0; continue; }
        if (hit) {
          if (d > 0.002) {
            float h = r - ${R}.0, sg = d * (0.80 + 0.5 * w.b) * mix(1.0, 0.05 + 0.52 * smoothstep(0.0, 0.62, g), uAbove) * (1.0 - 0.62 * gTorn); // from above the thin parts let the sea through; shreds torn off by a blast are gauze, not leather
            vec4 lm = textureLod(uCloudSh, p, 0.0); float tau = -log(max(sunLeft(lm, x), 1e-5)); // the light map carries the long way
            tau = tau * mix(0.62, 0.85, uAbove * (1.0 - uWind.w)) + (n1 * a1 + n2 * (a2 - a1)) * mix(0.85, 1.50, uAbove);
            float far = lit_far(textureLod(uFar, up, 0.0), h);
            float mh = hour(mu); vec3 sun = sunUp(h, mh) * far * (ph0 * exp(-tau) + 0.95 * ph1 * exp(-tau * 0.45) + 0.72 * ph2 * exp(-tau * 0.15)) * (1.0 - 0.45 * exp(-tau * 3.0) * clamp(0.5 - 0.5 * c, 0.0, 1.0));
            vec3 skyU = lit_sky(h, mh, 0.0), low = lit_sunE(0.0, mh) * max(mh, 0.0) * vec3(0.12, 0.12, 0.10) + lit_sky(5.0, mh, 1.0) * 0.45;
            vec3 amb = mix(low, skyU * 1.15, smoothstep(0.0, 0.85, x)) * (0.34 + 0.70 * (1.0 - g) * (1.0 - 0.5 * n1)) + uLitN * 0.22;
            vec3 dale = mix(vec3(1.0), mix(vec3(0.46, 0.56, 0.74), vec3(1.10), smoothstep(0.10, 0.85, x / mix(0.34, 1.0, w.g))), uAbove); // from above: the lows between the towers lie in blue shade
            vec3 S = (sun * (1.0 + 1.1 * w.a + 0.18 * uWind.w) * dale + amb * dale + uMoonE * phm * 1.7 * smoothstep(-0.1, 0.2, dot(up, uMoon)) * exp(-n1 * 1.2 - (1.0 - x) * 2.2 * g)) * mix(vec3(1.0), mix(vec3(0.40), vec3(0.25, 0.28, 0.33), uWind.w), w.b * (1.0 - w.a));
            S *= lit_gloom(up) * mix(1.0, 0.45 + 1.25 * smoothstep(0.25, 0.80, textureLod(uFine, e0 / 52.0 + vec3(0.0, uWind.z * 6.0, 0.0), 0.0).r), w.b * smoothstep(0.55, 0.0, x)); // hanging pouches under a storm
            if (lit) { // fire on the ground paints the bellies of the clouds: what faces it glows, folds stay dark, and none of it outshines the day by much
              F *= 0.34 * mix(1.0, 0.16, smoothstep(0.0, 0.8, x)) * (1.0 - 0.6 * g) * (0.14 + 1.10 * exp(-n3 * a3 * 0.60)); float rel = clamp(0.5 + 3.2 * (lumps(p, x, lod) - lumps(p + fd * 4.5, x + 4.5 * dot(up, fd) / CTH, lod)), 0.0, 1.0); F *= (0.25 + 1.35 * rel) * mix(vec3(1.0, 0.62, 0.42), vec3(1.0), rel); const vec3 LU = vec3(0.3, 0.5, 0.2);
              S += F / (1.0 + dot(F, LU) / (0.40 + 1.2 * dot(sun * 0.4 + amb, LU)));
            }
            float st = exp(-sg * step), wt = T * (1.0 - st);
            C += S * wt; zSum += t * wt; zW += wt; T *= st;
          }
        }
      }
      gone = hit ? 0.0 : gone + 1.0; s += step;
    }
    T = T < 0.02 ? 0.0 : T;
  }
  float z = zW > 1e-4 ? zSum / zW : min(tMax, a.y > 0.0 ? max(a.x, 0.0) + 60.0 : 5000.0);
  vec3 mp = uCam + rd * z; vec4 aq = uAirVP * vec4(mp, 1.0); vec4 air = textureLod(uAir, vec3(aq.xy / aq.w * 0.5 + 0.5, pow(clamp((z - uFrox.x) / uFrox.y, 0.0, 1.0), uFrox.w)), 0.0);
  vec3 Ta = exp(-min(z, 380.0) * gHaze); C = mix(C * Ta + gSky * (1.0 - Ta) * (1.0 - T), C * air.a + air.rgb * (1.0 - T), uWind.w);
  // the veil: behind the towers for someone below, in front of them from above
  vec2 k = shell(uCam, rd, uIce.x); bool over = k.x > 0.0; float ti = over ? k.x : k.y;
  if (ti > 0.0 && ti < min(tMax, 1e8) && (over || T > 0.02)) { vec4 e = ice(ti, rd, c); if (over) { C = e.rgb + e.a * C; } else C += e.rgb * T; T *= e.a; }
  // from space: the last stretch of sea and land before the rim sinks into the glow that stands just outside it, so the ball has no cut edge
  if (uWind.w > 0.0 && tMax < 1e8 && T > 0.0) {
    float m = -dot(uCam, rd), low = sqrt(max(dot(uCam, uCam) - m * m, 0.0)) - RG, k = 0.72 * uWind.w * (low < 0.0 ? smoothstep(-24.0, 0.0, low) : exp(-low / 14.0)) * step(0.0, m) * smoothstep(0.25, 0.60, dot(normalize(uCam + rd * m), uSun)); // by day only: a crescent stays thin and sharp
    if (k > 0.002) { vec3 rim = normalize(rd * m + normalize(uCam + rd * m) * max(5.0 - low, 0.0)); vec2 su = skyUv(rim); C += (textureLod(uSkyR, su, 0.0).rgb + textureLod(uSkyM, su, 0.0).rgb * min(phaseM(dot(rim, uSun)), 0.5)) * k * T; T *= 1.0 - k; }
  }
  C = min(max(C, 0.0), vec3(6e4)); o = uvec4(packHalf2x16(C.rg), packHalf2x16(vec2(C.b, T)), floatBitsToUint(z), floatBitsToUint(min(tMax, 1e6)));
}`, 'clouds.march');

    this.pBlend = new Prog(gl, FULLSCREEN_VS, `${v} precision highp usampler2D; out vec4 o; uniform usampler2D uC; uniform sampler2D uHc, uD; uniform mat4 uPrev; uniform vec3 uCam, uFwd, uRight, uUp; uniform vec2 uTan, uZ, uOff; uniform vec4 uScr; uniform float uCut, uGain;
vec4 sq(vec4 c) { c.rgb /= 1.0 + max(c.r, max(c.g, c.b)); return c; }
vec4 now4(uvec4 u) { return vec4(unpackHalf2x16(u.x), unpackHalf2x16(u.y)); }
vec4 un(vec4 c) { c.rgb /= max(1.0 - max(c.r, max(c.g, c.b)), 1e-3); return c; }
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy), hp = px >> 1, hi = textureSize(uC, 0) - 1; vec2 q = vUv * 2.0 - 1.0; vec3 dir = uFwd + uRight * q.x * uTan.x + uUp * q.y * uTan.y; float len = length(dir); vec3 rd = dir / len;
  float d = texelFetch(uD, px, 0).r, z = d >= 1.0 ? 1e6 : 2.0 * uZ.x * uZ.y / (uZ.y + uZ.x - (2.0 * d - 1.0) * (uZ.y - uZ.x)) * len;
  // neighbours that end at the same distance as this pixel speak for it
  vec4 m1 = vec4(0.0), m2 = vec4(0.0), a = vec4(0.0); float w = 0.0, wa = 0.0, zc = 0.0; vec2 at = (vec2(px) - uOff) * 0.5;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 k = clamp(hp + ivec2(x, y), ivec2(0), hi); uvec4 u = texelFetch(uC, k, 0); vec2 g = uintBitsToFloat(u.zw); vec4 s = sq(now4(u)); float e = 1e-3 + step(abs(g.y - z), 0.12 * z); vec2 f = max(1.0 - abs(vec2(k) - at), 0.0); float b = e * (f.x * f.y + 1e-3);
    m1 += s * e; m2 += s * s * e; zc += g.x * e; w += e; a += s * b; wa += b;
  }
  m1 /= w; m2 /= w; zc /= w; a /= wa; vec4 p = uPrev * vec4(uCam + rd * zc, 1.0); vec2 uv = p.xy / p.w * 0.5 + 0.5; bool mine = px - (hp << 1) == ivec2(uOff + 0.5); vec4 now = mine ? sq(now4(texelFetch(uC, hp, 0))) : a;
  if (uCut > 0.5 || p.w <= 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) { o = un(now); return; }
  vec4 h = sq(texture(uHc, uv)), sd = sqrt(max(m2 - m1 * m1, 0.0)) * 1.8 + 0.006, e = clamp(h, m1 - sd, m1 + sd); float off = clamp(length(h - e) * 6.0, 0.0, 1.0);
  o = un(mix(e, mix(now, a, off), mix(mine ? uGain : uGain * 0.22, 0.35, off))); // where the past is wrong all four pixels of a block move together: no dots
}`, 'clouds.blend');

    this.pOut = new Prog(gl, FULLSCREEN_VS, `${v} out vec4 o; uniform sampler2D uC; void main() { vec4 s = texelFetch(uC, ivec2(gl_FragCoord.xy), 0); o = vec4(s.rgb, 1.0 - s.a); }`, 'clouds.out');
  }

  resize(w: number, h: number): void {
    const gl = this.gl;
    if (w === this.w && h === this.h) return;
    if (this.w) { gl.deleteTexture(this.raw.tex); gl.deleteFramebuffer(this.raw.fb); }
    this.w = w; this.h = h; const hw = (w + 1) >> 1, hh = (h + 1) >> 1, tex = makeTex(gl, { format: gl.RGBA32UI, w: hw, h: hh, filter: 'nearest' });
    this.raw = { tex, fb: makeFbo(gl, [{ tex }]) };
    for (const t of this.hist) t.resize(w, h);
    this.since = 0;
  }

  private back = 0; // s the sky has been turned back (the power of mending)
  private wind(p: Prog, time: number): void {
    const t = time - this.back, a = t * 0.0026;
    p.f('uShell', this.shell[0], this.shell[1]).f('uWind', Math.cos(a), Math.sin(a), t * 0.0009, this.far).f('uAbove', this.above);
  }

  /** Weather, light map: before anything is lit. */
  prepare(f: Frame, v: View): void {
    const gl = this.gl, tri = this.tri, s = f.sim, cube = gl.TEXTURE_CUBE_MAP, first = this.tick === 0 || v.cut, far = (this.far = v.space), tear = this.tear; this.above = Math.max(far, smooth(CLOUD_HI - 2, CLOUD_HI + 28, v.alt));
    this.shell[0] = R + CLOUD_LO - 33 * far; this.shell[1] = TH - 27 * far;
    if (s.blast) { tear.dir = [...s.blast.dir] as Vec3; tear.front = Math.max(s.blast.front, 0); tear.power = Math.max(tear.power, Math.min(1, s.blast.power * 1.5)); }
    else if (tear.power > 0) { tear.power = Math.max(0, tear.power - f.dt / 30); tear.front += f.dt * 40; }
    for (const o of f.omens) if (o.kind === 'mend') { const k = smooth(0.7, 1.8, o.age) * smooth(7.3, 5.6, o.age); this.back += f.dt * (26 - 18 * far) * k; tear.power = Math.max(0, tear.power - f.dt * 0.25 * k); } // time runs backwards: so do the clouds, and the hole a blast tore closes
    const pw = this.pWeather.use(); this.wind(pw, f.time);
    pw.i('uOne', 1).f('uStorm', s.storm[0], s.storm[1], s.storm[2], s.stormPower).f('uTear', tear.dir[0], tear.dir[1], tear.dir[2], tear.front).f('uTearA', tear.power).tex('uMap', 0, this.map.tex, cube);
    const all = [0, 1, 2, 3, 4, 5], near = [...all].sort((a, b) => faceDot(v.camDir, b) - faceDot(v.camDir, a));
    // a weak graphics chip: one small map a frame, weather and light in turn, the face overhead (or under the storm, or the blast) every other time
    if (f.lean && !first) {
      const n = this.tick >> 1, odd = this.tick & 1, storm = s.stormPower > 0.02 ? near.find((i) => faceDot(s.storm, i) > 0.999) ?? near[0] : near[0], busy = tear.power > 0 && tear.front < 400;
      if (!odd || busy) { const m = busy ? this.tick : n, i = m % 2 ? near[1 + ((m >> 1) % (busy ? 4 : 5))] : m % 4 ? storm : near[0]; this.weather.bind(i); pw.i('uFace', i); tri.draw(); }
      if (odd && !(busy && n % 2)) {
        const l = near.filter((i) => faceDot(v.camDir, i) > -0.25 && faceDot(f.sun, i) > -0.72), m = busy ? n >> 1 : n, i = l.length ? (m % 2 && l.length > 1 ? l[1 + ((m >> 1) % (l.length - 1))] : l[0]) : -1;
        if (i >= 0) { const pl = this.pLight.use(); this.wind(pl, f.time); pl.i('uOne', 1).v3('uSun', f.sun).tex('uBase', 0, this.base, gl.TEXTURE_3D).tex('uWeather', 2, this.weather.tex, cube); this.light.bind(i); pl.i('uFace', i); tri.draw(); }
      }
      this.tick++; return;
    }
    // the drift is slow: two faces per frame are plenty, unless a shock front is racing through
    for (const i of first ? all : tear.power > 0 ? near.slice(0, 5) : [near[0], near[1 + (this.tick % 5)]]) { this.weather.bind(i); pw.i('uFace', i); tri.draw(); }
    // light: the faces that matter most, a few per frame
    const order = near.filter((i) => faceDot(v.camDir, i) > -0.25 && faceDot(f.sun, i) > -0.72);
    const now = first ? all : order.length ? [order[0], order[1 + (this.tick % Math.max(1, order.length - 1))]].filter((x, i, l) => x !== undefined && l.indexOf(x) === i) : [];
    const pl = this.pLight.use(); this.wind(pl, f.time);
    pl.i('uOne', 1).v3('uSun', f.sun).tex('uBase', 0, this.base, gl.TEXTURE_3D).tex('uWeather', 2, this.weather.tex, cube);
    for (const i of now) { this.light.bind(i); pl.i('uFace', i); tri.draw(); }
    this.tick++;
  }

  march(f: Frame, v: View, air: Atmosphere, depth: WebGLTexture, bind: (p: Prog) => void): void {
    const gl = this.gl, tri = this.tri, cube = gl.TEXTURE_CUBE_MAP, off = TURNS[f.index & 3], w = this.w, h = this.h, far = this.far;
    if (v.cut) this.since = 0;
    const p = this.pMarch; p.use(); bind(p); this.wind(p, f.time); air.bindSky(p, v); p.tex('uSkyR', 5, air.skyR).tex('uSkyM', 6, air.skyM).i('uOne', 1); p.v4s('uFP[0]', fireP).v4s('uFC[0]', fireC).f('uTear', this.tear.dir[0], this.tear.dir[1], this.tear.dir[2], this.tear.front).f('uTearA', this.tear.power);
    p.tex('uBase', 0, this.base, gl.TEXTURE_3D).tex('uFine', 1, this.fine, gl.TEXTURE_3D).tex('uWeather', 2, this.weather.tex, cube).tex('uD', 3, depth).tex('uMap', 4, this.map.tex, cube);
    p.v3('uFwd', v.fwd).v3('uRight', v.right).v3('uUp', v.up).f('uTan', v.tanX, v.tanY).f('uZ', f.cam.near, f.cam.far).f('uOff', off[0], off[1]).f('uScr', w, h, 1 / w, 1 / h).f('uIce', R + 128 - 92 * far, 0.55 - 0.15 * far);
    p.f('uSteps', f.quality === 'high' ? 72 : f.quality === 'medium' ? 48 : 32).f('uFocal', h / (2 * v.tanY)).f('uJit', (f.index * 0.61803399) % 1).f('uHere', dot(v.camDir, f.sun), v.local, 1 + 2.5 * f.sim.dust);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.raw.fb); gl.viewport(0, 0, (w + 1) >> 1, (h + 1) >> 1); tri.draw();
    const cur = this.hist[this.flip], old = this.hist[this.flip ^ 1], b = this.pBlend; this.flip ^= 1;
    b.use().tex('uC', 0, this.raw.tex).tex('uHc', 2, old.tex).tex('uD', 3, depth).v3('uCam', f.cam.pos).v3('uFwd', v.fwd).v3('uRight', v.right).v3('uUp', v.up);
    b.m4('uPrev', v.prevVp).f('uTan', v.tanX, v.tanY).f('uZ', f.cam.near, f.cam.far).f('uOff', off[0], off[1]).f('uScr', w, h, 1 / w, 1 / h).f('uCut', this.since === 0 ? 1 : 0).f('uGain', Math.max(0.15, 1 / (1 + (this.since >> 2))));
    cur.bind(); tri.draw(); this.since++; this.last = cur.tex;
  }
  private last: WebGLTexture | null = null;

  /** Lay the clouds over the scene (premultiplied blending into the bound target). */
  compose(): void { this.pOut.use().tex('uC', 0, this.last); this.tri.draw(); }
}
