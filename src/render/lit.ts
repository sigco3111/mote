/**
 * The light every surface shares. litGlsl is pasted into other modules' fragment shaders, so all helpers carry the lit_ prefix and only
 * units 8-15 are used. Sun = tabled sunlight x far shadow (mountains, any distance) x cloud shadow x cascades (trees, bodies, houses).
 */
import { AIR_TOP, R, type Frame, type PointLight } from '../contracts';
import type { GL, Program } from '../gl/gl';
import { SUN_R } from './atmo';
import { loc } from './glx';
import { smooth, type View } from './view';

export const CASCADES = 3;
export const MAX_LIGHTS = 6;

/** Far shadow (cube: r = height up to which the sun is blocked, g = penumbra half width, b = sky openness) and cloud shadow. */
export const FAR_GLSL = `
uniform samplerCube uFar, uCloudSh; uniform float uCloudR;
float lit_far(vec4 v, float h) { return smoothstep(v.r - v.g, v.r + v.g, h); }
/** Cloud shade for a point below or inside the cloud shell: looked up where the sun ray meets the cloud base. */
float lit_cloud(vec3 p, vec3 sun) {
  float b = dot(p, sun), c = dot(p, p) - uCloudR * uCloudR, q = b * b - c;
  vec3 e = c < 0.0 ? p + sun * (sqrt(q) - b) : p;
  return texture(uCloudSh, e).r;
}
`;

/**
 * Places where light runs out: under a thunderstorm, beside a hole in the world, below a pall of ash. xyz = direction, w = reach in metres;
 * the colour is what is left of the light in the heart of it.
 */
export const GLOOMS = 3;
export const GLOOM_GLSL = `
uniform vec4 uGl[${GLOOMS}]; uniform vec3 uGlC[${GLOOMS}];
vec3 lit_gloom(vec3 up) { vec3 g = vec3(1.0); for (int i = 0; i < ${GLOOMS}; i++) if (uGl[i].w > 0.0) g = min(g, mix(vec3(1.0), uGlC[i], smoothstep(1.0, 0.28, distance(up, uGl[i].xyz) * ${R}.0 / uGl[i].w))); return g; } // the darkest thing overhead counts: two of them do not make a night
/** Skylight in such a place: less of it, and grey, because what hangs overhead is cloud and not blue air. */
vec3 lit_under(vec3 c, vec3 g) { return mix(vec3(dot(c, vec3(0.30, 0.50, 0.20))) * vec3(1.02, 1.0, 0.94), c, smoothstep(0.24, 0.96, g.g)) * g; }
`;

export const LIT_GLSL = `
precision highp samplerCube; precision highp sampler3D; precision highp sampler2DArrayShadow;
uniform samplerCube uSurf, uLife; uniform vec3 uCam, uSun; uniform float uTime;
uniform sampler2DArrayShadow uShadowMap; uniform sampler2D uAtm; uniform sampler3D uAir;
uniform mat4 uCasc[${CASCADES}]; uniform vec4 uCascInfo[${CASCADES}];
uniform vec4 uLitA; // x = 1 when the cascades follow the moon, y = noise phase, z = cascade strength, w = point light count
uniform vec3 uMoon, uMoonE, uLitN; uniform mat4 uAirVP; uniform vec4 uFrox; uniform vec4 uLP[${MAX_LIGHTS}], uLC[${MAX_LIGHTS}];
${FAR_GLSL} ${GLOOM_GLSL}
float lit_noise() { return fract(52.9829189 * fract(dot(gl_FragCoord.xy + uLitA.y, vec2(0.06711056, 0.00583715)))); }
float lit_dip(float h) { float r = ${SUN_R}.0 / (${SUN_R}.0 + max(h, 0.0)); return -sqrt(max(0.0, 1.0 - r * r)); }
/** Sunlight arriving at height h (before any shadow). */
vec3 lit_sunE(float h, float mu) {
  float d = lit_dip(h) - 0.05, u = sqrt(clamp((mu - d) / (1.0 - d), 0.0, 1.0));
  return texture(uAtm, vec2(u, (0.5 + 63.0 * clamp(h / ${AIR_TOP}.0, 0.0, 1.0)) / 96.0)).rgb * 0.3183;
}
/** Sunlight on solid ground. Light that reaches a summit has only grazed the dense air: the last of it is rose, never ember red. */
vec3 lit_ground(float h, float mu) {
  vec3 e = lit_sunE(max(h, 0.0), mu);
  return mix(e, max(e, e.r * vec3(0.94, 0.52, 0.38)), smoothstep(22.0, 60.0, h) * smoothstep(0.14, -0.02, mu) * 0.8);
}
/** Light of the whole sky on an upward (side 0) or upright (side 1) face. Summits get their share: the air above them counts as thicker than it is. */
vec3 lit_sky(float h, float mu, float side) {
  float v = sqrt(clamp(h * 0.25 / ${AIR_TOP}.0, 0.0, 1.0));
  return texture(uAtm, vec2(mu * 0.5 + 0.5, (64.5 + 16.0 * side + 15.0 * v) / 96.0)).rgb;
}
/** Shadow cascades (near geometry only). */
float lit_casc(vec3 p, vec3 n) {
  if (uLitA.z <= 0.0) return 1.0;
  float ns = lit_noise(), k = -1.0; vec3 q = vec3(0.0); vec4 ci = vec4(0.0);
  for (int i = 0; i < ${CASCADES}; i++) {
    vec4 c = uCascInfo[i]; vec3 t = (uCasc[i] * vec4(p + n * c.x * 1.7, 1.0)).xyz * 0.5 + 0.5; vec2 e = abs(t.xy * 2.0 - 1.0);
    if (max(e.x, e.y) < 0.90 + 0.09 * ns && t.z < 1.0) { k = float(i); q = t; ci = c; break; }
  }
  if (k < 0.0) return 1.0;
  float a = ns * 6.2831853, s = 0.0; vec2 cs = vec2(cos(a), sin(a));
  for (int i = 0; i < 8; i++) {
    float r = sqrt((float(i) + 0.5) / 8.0) * ci.z; vec2 o = vec2(cs.x, cs.y) * r;
    s += textureGrad(uShadowMap, vec4(q.xy + o, k, q.z - ci.w), vec2(0.0), vec2(0.0));
    cs = vec2(cs.x * -0.7373688 - cs.y * 0.6754903, cs.x * 0.6754903 + cs.y * -0.7373688);
  }
  return mix(1.0, s / 8.0, uLitA.z);
}
float sunShadow(vec3 p) {
  float r = length(p); vec3 d = p / r;
  float s = lit_far(textureLod(uFar, d, 0.0), r - ${R}.0) * lit_cloud(p, uSun);
  return uLitA.x > 0.5 || s < 0.004 ? s : s * lit_casc(p, d);
}
float lit_ggx(float nh, float a2) { float d = nh * nh * (a2 - 1.0) + 1.0; return a2 / (3.14159 * d * d); }
vec3 litSurface(vec3 p, vec3 n, vec3 alb, float rough, float trans, float ao) {
  float r = length(p), h = r - ${R}.0; vec3 up = p / r, v = normalize(uCam - p);
  float mu = dot(up, uSun), nl = dot(n, uSun), nu = dot(n, up); vec4 fs = textureLod(uFar, up, 0.0);
  float far = lit_far(fs, h + 0.12) * lit_cloud(p, uSun), open = mix(1.0, fs.b, 0.72) * ao;
  float near = (nl > 0.0 || trans > 0.0) && (far > 0.004 || uLitA.x > 0.5) ? lit_casc(p, n) : 1.0;
  float sh = uLitA.x > 0.5 ? far : far * near;
  vec3 dim = lit_gloom(up), sunE = lit_ground(h, mu) * (0.35 + 0.65 * dim), skyU = lit_under(lit_sky(h, mu, 0.0), dim), skyS = lit_under(lit_sky(h, mu, 1.0), dim);
  // direct light, with light leaking through thin things
  float back = max(-dot(v, uSun), 0.0); back *= back;
  float dif = max(nl, 0.0) + trans * (max(-nl, 0.0) * 0.6 + 0.12 + 0.75 * back * back);
  vec3 c = alb * sunE * sh * dif;
  // sky and bounce
  vec3 ground = (sunE * max(mu, 0.0) * far + skyU) * vec3(0.150, 0.140, 0.092) + uLitN * 0.22;
  vec3 amb = nu > 0.0 ? mix(0.5 * (skyS + ground), skyU, nu) : mix(0.5 * (skyS + ground), ground, -nu);
  amb += uLitN; // starlight, enough to walk by
  c += alb * amb * open * (0.86 + 0.25 * trans);
  // moon
  float ml = dot(n, uMoon); c += alb * uMoonE * (max(ml, 0.0) + trans * 0.25) * smoothstep(-0.05, 0.12, dot(up, uMoon)) * (uLitA.x > 0.5 ? near : 1.0) * mix(0.4, 1.0, fs.b);
  // gloss
  if (rough < 0.95) {
    float a = max(rough * rough, 0.02), nv = max(dot(n, v), 0.02), F0 = 0.04; vec3 hv = normalize(v + uSun);
    float nh = max(dot(n, hv), 0.0), vh = max(dot(v, hv), 0.0), F = F0 + (1.0 - F0) * pow(1.0 - vh, 5.0), l = max(nl, 0.0);
    float G = 0.5 / max(l * (nv * (1.0 - a) + a) + nv * (l * (1.0 - a) + a), 1e-3);
    c += sunE * 3.14159 * sh * l * min(lit_ggx(nh, a * a) * G * F, 40.0);
    vec3 rd = reflect(-v, n); float ru = dot(rd, up), Fe = F0 + (max(1.0 - rough, F0) - F0) * pow(1.0 - nv, 5.0);
    c += mix(ground, mix(skyS * 1.25, skyU, clamp(ru, 0.0, 1.0)), smoothstep(-0.25, 0.2, ru)) * Fe * open;
  }
  // lanterns, meteors, lava
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (float(i) >= uLitA.w) break;
    vec3 L = uLP[i].xyz - p; float d2 = dot(L, L), x2 = d2 / (uLP[i].w * uLP[i].w); if (x2 >= 1.0) continue;
    L *= inversesqrt(d2 + 1e-4); float at = (1.0 - x2) * (1.0 - x2) / (1.0 + 14.0 * x2), ln = dot(n, L);
    c += alb * uLC[i].rgb * at * (max(ln, 0.0) * 0.9 + 0.1 + trans * max(-ln, 0.0) * 0.5) * mix(0.55, 1.0, ao);
  }
  return c;
}
vec3 applyAir(vec3 c, vec3 p) {
  vec4 q = uAirVP * vec4(p, 1.0);
  float w = pow(clamp((distance(p, uCam) - uFrox.x) / uFrox.y, 0.0, 1.0), uFrox.w);
  vec4 a = textureLod(uAir, vec3(q.xy / q.w * 0.5 + 0.5, w), 0.0);
  return c * a.a + a.rgb;
}
`;

export interface LitState {
  far: WebGLTexture;
  cloud: WebGLTexture;
  shadow: WebGLTexture;
  table: WebGLTexture;
  air: WebGLTexture;
  casc: Float32Array; // CASCADES mat4
  cascInfo: Float32Array; // CASCADES vec4
  cascStrength: number;
  shell: [number, number]; // cloud base radius, thickness
  airVp?: Float32Array; // the camera the air volume was made for
}

const lp = new Float32Array(MAX_LIGHTS * 4), lc = new Float32Array(MAX_LIGHTS * 4), gl4 = new Float32Array(GLOOMS * 4), gl3 = new Float32Array(GLOOMS * 3);
/** The great fires alone, for the clouds above them: position + radius, colour. */
export const FIRES = 3;
export const fireP = new Float32Array(FIRES * 4), fireC = new Float32Array(FIRES * 4);
let lightCount = 0;

/** Keep the strongest few lights near the camera. */
export function gatherLights(list: PointLight[], cam: ArrayLike<number>): void {
  const w = (l: PointLight): number => {
    const d = Math.hypot(l.pos[0] - cam[0], l.pos[1] - cam[1], l.pos[2] - cam[2]);
    return ((l.color[0] + l.color[1] + l.color[2]) * l.radius) / (1 + Math.max(0, d - l.radius));
  };
  // The first n by weight. One that is about to lose its place has already faded, so nothing blinks when embers and lamps change ranks.
  const best = (from: PointLight[], n: number, weight: (l: PointLight) => number, p: Float32Array, c: Float32Array): number => {
    const a = from.map((l) => ({ l, w: weight(l) })).filter((x) => x.w > 0).sort((x, y) => y.w - x.w), floor = a.length > n ? a[n].w : 0, m = Math.min(n, a.length);
    for (let i = 0; i < m; i++) { const { l, w: y } = a[i], k = floor > 0 ? 0.2 + 0.8 * smooth(1, 1.3, y / floor) : 1; p.set([l.pos[0], l.pos[1], l.pos[2], l.radius], i * 4); c.set([l.color[0] * k, l.color[1] * k, l.color[2] * k, 0], i * 4); }
    return m;
  };
  lightCount = best(list, MAX_LIGHTS, w, lp, lc);
  fireP.fill(0); best(list.filter((l) => l.radius > 45), FIRES, (l) => (l.color[0] + l.color[1] + l.color[2]) * l.radius, fireP, fireC);
}

export function bindFar(gl: GL, p: Program, s: LitState): void {
  p.tex('uFar', 11, s.far, gl.TEXTURE_CUBE_MAP).tex('uCloudSh', 12, s.cloud, gl.TEXTURE_CUBE_MAP).f('uCloudR', s.shell[0] + 3);
}
export function bindLights(gl: GL, p: Program): void {
  const a = loc(gl, p, 'uLP[0]'), b = loc(gl, p, 'uLC[0]');
  if (a) gl.uniform4fv(a, lp);
  if (b) gl.uniform4fv(b, lc);
}
export const lightsNow = (): number => lightCount;

/** Read the frame: where does light run out? Returns how much of it the camera itself has lost, 0..1. */
export function gatherGloom(f: Frame): number {
  const s: Array<{ d: ArrayLike<number>; r: number; k: number; c: [number, number, number] }> = [];
  const called = f.omens.find((o) => o.kind === 'storm'); // the storm somebody called is the storm the weather tells about: it must not count twice
  const wheel = f.omens.find((o) => o.kind === 'twister' && Math.hypot(o.dir[0] - f.sim.storm[0], o.dir[1] - f.sim.storm[1], o.dir[2] - f.sim.storm[2]) * R < 130); // a twister brings rain of its own: its darkness is the wheel's, below
  if ((f.sim.stormPower > 0.01 && !wheel) || called) s.push({ d: called ? called.dir : f.sim.storm, r: Math.max(175, called ? called.reach * 1.3 : 0), k: Math.min(1, Math.max(f.sim.stormPower, called ? called.power : 0)), c: [0.20, 0.20, 0.165] });
  for (const o of f.omens) {
    if (o.kind === 'hole') s.push({ d: o.dir, r: Math.max(120, o.reach * 1.25), k: o.power, c: [0.13, 0.12, 0.17] });
    else if (o.kind === 'twister') s.push({ d: o.dir, r: Math.max(130, o.reach * 1.2), k: o.power, c: [0.36, 0.39, 0.36] });
    else if (o.kind === 'volcano') s.push({ d: o.dir, r: Math.max(130, o.reach * 1.2), k: o.power, c: [0.42, 0.35, 0.31] });
  }
  s.sort((a, b) => b.k * (1 - b.c[1]) - a.k * (1 - a.c[1]));
  gl4.fill(0); gl3.fill(1);
  s.slice(0, GLOOMS).forEach((g, i) => { const k = Math.max(0, Math.min(1, g.k)); gl4.set([g.d[0], g.d[1], g.d[2], g.r], i * 4); gl3.set(g.c.map((x) => 1 - k * (1 - x)), i * 3); });
  const c = f.cam.pos, l = Math.hypot(c[0], c[1], c[2]); let left = 1;
  for (let i = 0; i < GLOOMS; i++) if (gl4[i * 4 + 3] > 0) { const x = (Math.hypot(c[0] / l - gl4[i * 4], c[1] / l - gl4[i * 4 + 1], c[2] / l - gl4[i * 4 + 2]) * R) / gl4[i * 4 + 3], t = Math.max(0, Math.min(1, (1 - x) / 0.72)); left = Math.min(left, 1 - t * t * (3 - 2 * t) * (1 - gl3[i * 3 + 1])); }
  return (1 - left) * Math.max(0, 1 - Math.max(0, l - R - 60) / 200);
}
export function bindGloom(gl: GL, p: Program): void {
  const a = loc(gl, p, 'uGl[0]'), b = loc(gl, p, 'uGlC[0]');
  if (a) gl.uniform4fv(a, gl4);
  if (b) gl.uniform3fv(b, gl3);
}

export function bindLit(gl: GL, p: Program, f: Frame, v: View, s: LitState): void {
  p.tex('uSurf', 8, f.sim.state.surf, gl.TEXTURE_CUBE_MAP).tex('uLife', 9, f.sim.state.life, gl.TEXTURE_CUBE_MAP);
  p.tex('uShadowMap', 10, s.shadow, gl.TEXTURE_2D_ARRAY).tex('uAtm', 13, s.table).tex('uAir', 14, s.air, gl.TEXTURE_3D);
  bindFar(gl, p, s);
  p.v3('uCam', f.cam.pos).v3('uSun', f.sun).f('uTime', f.time).v3('uMoon', v.moon).v3('uMoonE', v.moonE).v3('uLitN', v.night);
  p.f('uLitA', v.keyMoon ? 1 : 0, 5.588238 * (f.index % 64), s.cascStrength, lightCount);
  p.f('uFrox', v.froxNear, v.froxLen, v.froxPow, 1 / v.froxPow);
  const set = (n: string, m: Float32Array): void => { const l = loc(gl, p, n); if (l) gl.uniformMatrix4fv(l, false, m); };
  set('uAirVP', s.airVp ?? f.viewProj); set('uCasc[0]', s.casc);
  const ci = loc(gl, p, 'uCascInfo[0]');
  if (ci) gl.uniform4fv(ci, s.cascInfo);
  bindLights(gl, p); bindGloom(gl, p);
}
