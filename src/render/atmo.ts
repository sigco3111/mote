/**
 * The air of a 300 m planet. Scattering is integrated on the real little sphere; the light that reaches a point from the sun travels a
 * longer, gentler path (as if the planet were RV wide), so sunsets redden and twilight ends the way we know them.
 * Tables: sun transmittance, multiple scattering, sky light on a surface, sky view from the camera, and a camera volume for applyAir().
 */
import { AIR_TOP, R, type Frame } from '../contracts';
import { Fullscreen, FULLSCREEN_VS, whenReady, type GL } from '../gl/gl';
import { makeFbo, makeTex, Prog } from './glx';
import type { View } from './view';

export const SUN_TOA: [number, number, number] = [9.55, 9.75, 11.0]; // irradiance above the air, tuned so noon light is a warm white

/** Radius of the imaginary planet whose long, low light paths redden the sun, and the depth of air that sunlight on the ground has come through. */
export const SUN_R = 7000, SUN_H = 58;
/**
 * Declare before AIR_GLSL. Dust in the air; scale height of the blue air and the height it starts at (deep for someone on the ground, a
 * thin line resting on the cloud tops from space); radius of the sphere the sky is integrated on.
 */
export const AIR_IN = 'uniform float uDust, uHR, uHB, uRG, uNoon;'; // uNoon: under a high sun dust is grey-brown, under a low one it burns orange
export const AIR_GLSL = `
const float RG = ${R}.0, RT = ${R + AIR_TOP}.0, RV = ${SUN_R}.0, PI = 3.14159265;
const vec3 TAU_R = vec3(0.0464, 0.112, 0.258);
const vec3 SUN_TOA = vec3(${SUN_TOA.join(',')});
float gDust = 1.0; // share of the dust that hangs here: seen from space it stays around the place it rose from
/** Scattering and extinction per metre at height h. */
void airAt(float h, out vec3 sr, out vec3 sm, out vec3 ex) {
  h = max(h - uHB, 0.0); float du = uDust * gDust;
  sr = TAU_R * (1.75 / (uHR + uHB)) * exp(-h / uHR - du * mix(vec3(0.45, 2.35, 5.0), vec3(0.5, 1.2, 2.0), uNoon)); // red light on blue air is mauve: where dust hangs, the blue goes out first
  float hm = min(6.5, uHR * 0.42), m = 0.085 / (hm + uHB) * exp(-h / hm);
  float hd = uHR * (1.48 - 0.062 * uHB), dn = du * (0.95 / hd) * exp(-h / hd); vec3 dust = mix(vec3(0.96, 0.67, 0.36), vec3(0.90, 0.77, 0.63), uNoon) * dn;
  sm = m * vec3(1.0, 0.95, 0.87) + dust;
  vec3 oz = vec3(0.65, 1.88, 0.085) * 2.6e-4 * max(0.0, 1.0 - abs(h - 55.0) / 40.0) * step(20.0, uHR);
  ex = sr + vec3(m) * 1.08 + mix(vec3(1.0, 1.20, 1.85), vec3(1.0, 1.10, 1.38), uNoon) * dn + oz;
}
float phaseR(float c) { return 0.0596831 * (1.0 + c * c); }
float phaseM(float c) { const float g = 0.78; float k = 1.0 + g * g - 2.0 * g * c; return 0.0795775 * mix((1.0 - g * g) / (k * sqrt(k)), 1.0, 0.22); }
/** Table coordinates of the sunlight that arrives at height h under a sun of cosine mu. */
float sunDip(float h) { float r = RV / (RV + max(h, 0.0)); return -sqrt(max(0.0, 1.0 - r * r)); }
vec2 sunUv(float h, float mu) {
  float d = sunDip(h) - 0.05;
  return vec2(sqrt(clamp((mu - d) / (1.0 - d), 0.0, 1.0)), clamp(h / ${AIR_TOP}.0, 0.0, 1.0));
}
vec2 ballHit(vec3 o, vec3 d, float r) { float b = dot(o, d), c = dot(o, o) - r * r, q = b * b - c; if (q < 0.0) return vec2(1e9, -1e9); q = sqrt(q); return vec2(-b - q, -b + q); }
`;

/** March the air. uSunT = sun transmittance table, uMs = multiple scattering table. Mie comes back without its phase. */
export const MARCH_GLSL = `
uniform sampler2D uSunT, uMs;
void airMarch(vec3 ro, vec3 rd, float t0, float t1, int n, float thin, vec3 sun, out vec3 Lr, out vec3 Lm, out vec3 T) {
  Lr = vec3(0.0); Lm = vec3(0.0); T = vec3(1.0);
  if (t1 <= t0) return;
  float dt = (t1 - t0) / float(n), pr = phaseR(dot(rd, sun));
  for (int i = 0; i < n; i++) {
    vec3 p = ro + rd * (t0 + dt * (float(i) + 0.5));
    float r = length(p), h = r - uRG, mu = dot(p, sun) / r;
    vec3 sr, sm, ex; airAt(h, sr, sm, ex); sr *= thin; sm *= thin; ex *= thin;
    vec3 s = texture(uSunT, sunUv(h, mu)).rgb, ms = texture(uMs, vec2(mu * 0.5 + 0.5, clamp(h / ${AIR_TOP}.0, 0.0, 1.0))).rgb;
    vec3 st = exp(-ex * dt), w = T * (1.0 - st) / max(ex, 1e-7);
    Lr += w * (sr * (s * pr + ms) + sm * ms); Lm += w * sm * s;
    T *= st;
  }
}
`;

/** Sky view table: vertical axis packed around the horizon, valid from the ground to open space. */
export const SKYVIEW_GLSL = `
uniform vec3 uSkyUp, uSkyT, uSkyB; uniform vec3 uSkyA; // up, sun azimuth frame; x = horizon angle, y = top angle, z = unused
vec2 skyUv(vec3 rd) {
  float c = clamp(dot(rd, uSkyUp), -1.0, 1.0), th = acos(c), v;
  if (th < uSkyA.x) v = 0.5 + 0.5 * sqrt(clamp((uSkyA.x - th) / (uSkyA.x - uSkyA.y), 0.0, 1.0));
  else v = 0.5 - 0.5 * sqrt(clamp((th - uSkyA.x) / (PI - uSkyA.x), 0.0, 1.0));
  float az = atan(abs(dot(rd, uSkyB)), dot(rd, uSkyT));
  return vec2(clamp(az / PI, 0.002, 0.998), clamp(v, 0.003, 0.997));
}
vec3 skyDir(vec2 uv) {
  float w = abs(uv.y * 2.0 - 1.0), th = uv.y > 0.5 ? uSkyA.x - (uSkyA.x - uSkyA.y) * w * w : uSkyA.x + (PI - uSkyA.x) * w * w, az = uv.x * PI;
  return uSkyUp * cos(th) + (uSkyT * cos(az) + uSkyB * sin(az)) * sin(th);
}
`;

const W = 128, H = 72, SL = 7, PASSES = 7;
export const AIR_SLICES = SL * PASSES;

export class Atmosphere {
  readonly sunT: WebGLTexture; // sunlight inside the sky
  readonly ms: WebGLTexture;
  readonly irr: WebGLTexture;
  readonly table: WebGLTexture; // sunlight on things (lower 64 rows) + sky light (upper 32), for the lit chunk
  readonly skyR: WebGLTexture;
  readonly skyM: WebGLTexture;
  readonly vol: WebGLTexture;
  private fb: Record<string, WebGLFramebuffer> = {};
  private volFb: WebGLFramebuffer[] = [];
  private acc: WebGLTexture[] = [];
  private pT: Prog; private pMs: Prog; private pIrr: Prog; private pSky: Prog; private pVol: Prog;
  private lastDust = -1;
  private key = '';

  constructor(private gl: GL, private tri: Fullscreen, shadeGlsl: string) {
    const F = gl.RGBA16F;
    this.sunT = makeTex(gl, { format: F, w: 256, h: 64 });
    this.ms = makeTex(gl, { format: F, w: 48, h: 32 });
    this.irr = makeTex(gl, { format: F, w: 256, h: 32 });
    this.table = makeTex(gl, { format: F, w: 256, h: 96 });
    this.skyR = makeTex(gl, { format: F, w: 192, h: 160 });
    this.skyM = makeTex(gl, { format: F, w: 192, h: 160 });
    this.vol = makeTex(gl, { target: gl.TEXTURE_3D, format: F, w: W, h: H, d: AIR_SLICES });
    this.fb.t = makeFbo(gl, [{ tex: this.sunT }]);
    this.fb.ms = makeFbo(gl, [{ tex: this.ms }]);
    this.fb.irr = makeFbo(gl, [{ tex: this.irr }]);
    this.fb.sky = makeFbo(gl, [{ tex: this.skyR }, { tex: this.skyM }]);
    for (let i = 0; i < 2; i++) this.acc.push(makeTex(gl, { target: gl.TEXTURE_3D, format: F, w: W, h: H, d: 1, filter: 'nearest' })); // 3D like the slices: D3D11 wants one kind per pass
    for (let i = 0; i < PASSES; i++) {
      const at = Array.from({ length: SL }, (_, k) => ({ tex: this.vol, layer: i * SL + k }));
      this.volFb.push(makeFbo(gl, [...at, { tex: this.acc[i & 1], layer: 0 }]));
    }
    const head = `#version 300 es\nprecision highp float; precision highp sampler3D; in vec2 vUv;\n${AIR_IN} ${AIR_GLSL}`;
    this.pT = new Prog(gl, FULLSCREEN_VS, `${head} out vec4 o; uniform vec2 uLow; // depth of the blue air, extra redness of a low sun
void main() {
  float h = vUv.y * ${AIR_TOP}.0, d = sunDip(h) - 0.05, mu = d + (1.0 - d) * vUv.x * vUv.x;
  float r = RV + h, b = r * mu, q = b * b - r * r + (RV + ${AIR_TOP}.0) * (RV + ${AIR_TOP}.0), len = -b + sqrt(max(q, 0.0));
  vec3 tau = vec3(0.0);
  for (int i = 0; i < 64; i++) {
    float a = (float(i) + 0.5) / 64.0, t = len * a * a, dt = len * 2.0 * a / 64.0;
    float hh = sqrt(r * r + t * t + 2.0 * t * b) - RV;
    float z = max(hh, 0.0); tau += (TAU_R * (1.12 / uLow.x) * exp(-z / uLow.x) + vec3(0.052, 0.058, 0.068) / 16.0 * exp(-z / 16.0) + vec3(0.65, 1.88, 0.085) * 2.6e-4 * max(0.0, 1.0 - abs(z - 55.0) / 40.0) + uDust * mix(vec3(0.82, 1.05, 1.55), vec3(0.80, 0.92, 1.12), uNoon) * (0.95 / 40.0) * exp(-z / 40.0)) * dt;
  }
  tau *= 1.0 + uLow.y * smoothstep(0.28, 0.0, mu);
  o = vec4(SUN_TOA * exp(-tau) * smoothstep(-0.045, 0.012, mu - sunDip(h)), 1.0);
}`, 'air.sun');
    this.pMs = new Prog(gl, FULLSCREEN_VS, `${head} out vec4 o; uniform sampler2D uSunT;
void main() {
  float mu = vUv.x * 2.0 - 1.0, h = max(vUv.y * ${AIR_TOP}.0, 0.5); vec3 ro = vec3(0.0, RG + h, 0.0), sun = vec3(sqrt(max(0.0, 1.0 - mu * mu)), mu, 0.0);
  vec3 L = vec3(0.0), F = vec3(0.0);
  for (int k = 0; k < 64; k++) {
    float z = 1.0 - (float(k) + 0.5) / 32.0, a = float(k) * 2.39996323; vec3 rd = vec3(cos(a) * sqrt(1.0 - z * z), z, sin(a) * sqrt(1.0 - z * z));
    vec2 g = ballHit(ro, rd, RG), t = ballHit(ro, rd, RT); bool hit = g.x > 0.0 && g.x < 1e8; float t1 = hit ? g.x : t.y, dt = t1 / 20.0; vec3 T = vec3(1.0);
    for (int i = 0; i < 20; i++) {
      vec3 p = ro + rd * dt * (float(i) + 0.5); float r = length(p), hh = r - RG; vec3 sr, sm, ex; airAt(hh, sr, sm, ex);
      vec3 s = texture(uSunT, sunUv(hh, dot(p, sun) / r)).rgb, st = exp(-ex * dt), w = T * (1.0 - st) / max(ex, 1e-7);
      L += w * (sr + sm) * s * 0.0795775; F += w * (sr + sm); T *= st;
    }
    if (hit) { vec3 p = normalize(ro + rd * t1); float m = dot(p, sun); L += T * texture(uSunT, sunUv(0.0, m)).rgb * max(m, 0.0) * 0.25 / PI; }
  }
  o = vec4(L / 64.0 / (1.0 - min(F / 64.0, vec3(0.93))), 1.0);
}`, 'air.ms');
    this.pIrr = new Prog(gl, FULLSCREEN_VS, `${head} ${MARCH_GLSL} out vec4 o;
void main() { // left to right: sun cosine; lower half: light on an upward face, upper half: on an upright one. Already divided by pi.
  bool side = vUv.y > 0.5; float v = fract(vUv.y * 2.0), h = max(v * v * ${AIR_TOP}.0, 1.0), mu = vUv.x * 2.0 - 1.0;
  vec3 ro = vec3(0.0, uRG + h, 0.0), sun = vec3(sqrt(max(0.0, 1.0 - mu * mu)), mu, 0.0), E = vec3(0.0); float W = 0.0;
  for (int k = 0; k < 48; k++) {
    float z = side ? 0.8 * (float(k) + 0.5) / 48.0 : sqrt((float(k) + 0.5) / 48.0), a = float(k) * 2.39996323, s = sqrt(1.0 - z * z), w = side ? s : 1.0;
    vec3 rd = vec3(cos(a) * s, z, sin(a) * s), Lr, Lm, T; vec2 t = ballHit(ro, rd, uRG + ${AIR_TOP}.0);
    airMarch(ro, rd, 0.0, t.y, 14, 1.0, sun, Lr, Lm, T);
    E += (Lr + Lm * phaseM(dot(rd, sun))) * w; W += w;
  }
  o = vec4(E / W, 1.0);
}`, 'air.irr');
    this.pSky = new Prog(gl, FULLSCREEN_VS, `${head} ${MARCH_GLSL} ${SKYVIEW_GLSL} uniform vec3 uCam, uSun; uniform float uThin; layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1;
void main() {
  vec3 rd = skyDir(vUv), ro = uCam, Lr, Lm, T; vec2 g = ballHit(ro, rd, uRG), t = ballHit(ro, rd, uRG + ${AIR_TOP}.0);
  float t0 = max(t.x, 0.0), t1 = t.y; if (vUv.y < 0.5 && g.x > 0.0 && g.x < 1e8) t1 = g.x;
  if (t.y < 0.0) t1 = t0;
  airMarch(ro, rd, t0, t1, 56, uThin, uSun, Lr, Lm, T);
  float a = dot(T, vec3(0.3, 0.5, 0.2)); o0 = vec4(Lr, a); o1 = vec4(Lm, a);
}`, 'air.sky');
    // camera volume: each pass marches SL slices and hands the running integral to the next one
    this.pVol = new Prog(gl, FULLSCREEN_VS, `${head} precision highp sampler2DArrayShadow;
uniform sampler2D uSunT, uMs; uniform sampler3D uAcc; uniform int uPass; uniform vec3 uCam, uSun, uFwd, uRight, uUp, uMoon, uMoonE; uniform vec2 uTan; uniform vec4 uFrox; uniform float uThin, uMist, uTime, uJit; uniform vec4 uDustAt;
${shadeGlsl}
${Array.from({ length: SL + 1 }, (_, k) => `layout(location = ${k}) out vec4 o${k};`).join(' ')}
float zAt(float w) { return uFrox.x + uFrox.y * pow(clamp(w, 0.0, 1.0), uFrox.z); }
void main() {
  vec2 p2 = vUv * 2.0 - 1.0; vec3 rd = normalize(uFwd + uRight * p2.x * uTan.x + uUp * p2.y * uTan.y);
  vec4 A = uPass == 0 ? vec4(0.0, 0.0, 0.0, 1.0) : texelFetch(uAcc, ivec3(gl_FragCoord.xy, 0), 0);
  float c = dot(rd, uSun), pr = phaseR(c), pm = phaseM(c), cm = dot(rd, uMoon), pmr = phaseR(cm), pmm = phaseM(cm), n = ${AIR_SLICES}.0;
  vec4 outv[${SL}];
  for (int k = 0; k < ${SL}; k++) {
    float i = float(uPass * ${SL} + k), z0 = i < 0.5 ? uFrox.x : zAt((i - 0.5) / n), z1 = zAt((i + 0.5) / n);
    for (int j = 0; j < 2; j++) {
      float dt = (z1 - z0) * 0.5; vec3 p = uCam + rd * (z0 + dt * (float(j) + uJit)); float r = length(p), h = r - RG, mu = dot(p, uSun) / r;
      if (r > RT) continue;
      gDust = mix(1.0, smoothstep(0.98, 0.26, distance(p / r, uDustAt.xyz)), uDustAt.w); // from space a brown stain round the wound: the far seas stay blue
      vec3 sr, sm, ex; airAt(h, sr, sm, ex);
      float haze = uMist * exp(-max(h, 0.0) / 5.0) * smoothstep(-0.16, 0.05, mu); sm += haze; ex += haze;
      float zc = z0 + dt * (float(j) + uJit), thin1 = uThin * mix(1.0, mix(0.14, 1.0, smoothstep(4.0, 80.0, zc)), min(uDust * 1.6, 1.0)); // in a dust storm the things next to you stay readable
      sr *= thin1; sm *= thin1; ex *= thin1;
      vec3 s = texture(uSunT, sunUv(h, mu)).rgb * airSun(p, r, h), ms = texture(uMs, vec2(mu * 0.5 + 0.5, clamp(h / ${AIR_TOP}.0, 0.0, 1.0))).rgb;
      vec3 e = sr * (s * pr + ms) + sm * (s * pm + ms) + uMoonE * (sr * pmr + sm * pmm) * smoothstep(-0.1, 0.1, dot(p, uMoon) / r), gl = lit_gloom(p / r); e *= gl * mix(vec3(1.12, 0.98, 0.66), vec3(1.0), gl); // haze in the dark of a storm goes grey-green
      e += airLights(p) * (sm + sr) * 0.6 * mix(0.10, 1.0, smoothstep(6.0, 95.0, zc));
      float x = dot(ex, vec3(0.3, 0.45, 0.25)), st = exp(-x * dt);
      A.rgb += A.a * e * (1.0 - st) / max(x, 1e-7); A.a *= st;
    }
    outv[k] = A;
  }
  ${Array.from({ length: SL }, (_, k) => `o${k} = outv[${k}];`).join(' ')} o${SL} = A;
}`, 'air.vol');
    // Direct3D finishes a shader with several outputs only when it is first drawn: do that behind the loading line, not in the first frame
    whenReady(() => { this.pSky.use(); this.pass(this.fb.sky, 1, 1); this.tri.draw(); });
    whenReady(() => { this.pVol.use().i('uFar', 11).i('uCloudSh', 12).tex('uAcc', 2, this.acc[1], gl.TEXTURE_3D); this.pass(this.volFb[0], 1, 1); this.tri.draw(); gl.bindFramebuffer(gl.FRAMEBUFFER, null); });
  }

  private pass(fb: WebGLFramebuffer, w: number, h: number): void {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, fb);
    this.gl.viewport(0, 0, w, h);
  }

  /** Tables that only change with the dust in the air. */
  tables(all: number, v: View): void {
    const dust = all * (1 - 0.97 * v.space) * v.clear; // one table serves the whole planet: from space it must not turn the far side into Mars
    const key = `${v.airHeight.toFixed(1)} ${v.airBase.toFixed(1)} ${Math.log(v.skyR).toFixed(2)} ${v.space.toFixed(2)} ${dust > 0.01 ? v.noon.toFixed(2) : ''}`;
    if (Math.abs(dust - this.lastDust) < 0.004 && key === this.key) return;
    this.lastDust = dust; this.key = key;
    const gl = this.gl;
    // Things under a low sun may turn redder than the textbook says; the sky that is lit by the same sun must not, or its blue would go out.
    const far = v.space, pt = this.pT.use().f('uDust', dust).f('uNoon', v.noon); this.pass(this.fb.t, 256, 64);
    pt.f('uLow', SUN_H, 1.35 - 1.0 * far); this.tri.draw();
    gl.bindTexture(gl.TEXTURE_2D, this.table); gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, 256, 64);
    pt.f('uLow', 27 + (SUN_H - 27) * far, 0.55 * far); this.tri.draw();
    this.air(this.pMs.use(), dust, v).tex('uSunT', 0, this.sunT); this.pass(this.fb.ms, 48, 32); this.tri.draw();
    this.air(this.pIrr.use(), dust, v).f('uRG', v.skyR).tex('uSunT', 0, this.sunT).tex('uMs', 1, this.ms); this.pass(this.fb.irr, 256, 32); this.tri.draw();
    gl.bindTexture(gl.TEXTURE_2D, this.table); gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 64, 0, 0, 256, 32);
  }

  /** Direction of the last great impact or eruption. */
  dustAt: [number, number, number] = [0, 1, 0];

  /** What airAt() needs to know. */
  air(p: Prog, dust: number, v: View): Prog { p.f('uDust', dust).f('uNoon', v.noon).f('uHR', v.airHeight).f('uHB', v.airBase).f('uRG', R); return p; }

  bindSky(p: Prog, v: View): void {
    p.v3('uSkyUp', v.skyUp).v3('uSkyT', v.skyT).v3('uSkyB', v.skyB).f('uSkyA', v.horizon, v.skyTop, 0);
  }

  sky(f: Frame, v: View): void {
    const p = this.pSky;
    this.air(p.use(), f.sim.dust * (1 - 0.97 * v.space) * v.clear, v).f('uRG', v.skyR).tex('uSunT', 0, this.sunT).tex('uMs', 1, this.ms).v3('uCam', v.skyCam).v3('uSun', f.sun).f('uThin', v.skyThin);
    this.bindSky(p, v); p.f('uSkyA', v.skyHorizon, v.skyTop, 0); // same table rows, stretched to the horizon of the larger sphere
    this.pass(this.fb.sky, 192, 160);
    this.tri.draw();
  }

  volume(f: Frame, v: View, bindShade: (p: Prog) => void): void {
    const p = this.pVol, gl = this.gl;
    this.air(p.use(), f.sim.dust * (1 - 0.35 * v.space) * v.clear, v).tex('uSunT', 0, this.sunT).tex('uMs', 1, this.ms).v3('uCam', f.cam.pos).v3('uSun', f.sun).f('uDustAt', this.dustAt[0], this.dustAt[1], this.dustAt[2], v.space);
    p.v3('uFwd', v.fwd).v3('uRight', v.right).v3('uUp', v.up).f('uTan', v.tanX, v.tanY).f('uFrox', v.froxNear, v.froxLen, v.froxPow, 0);
    p.f('uThin', v.airThin).f('uMist', v.mist).f('uTime', f.time).f('uJit', 0.5).v3('uMoon', v.moon).v3('uMoonE', v.moonE);
    bindShade(p);
    for (let i = 0; i < PASSES; i++) {
      p.i('uPass', i);
      p.tex('uAcc', 2, this.acc[(i + 1) & 1], gl.TEXTURE_3D);
      this.pass(this.volFb[i], W, H);
      this.tri.draw();
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
}
