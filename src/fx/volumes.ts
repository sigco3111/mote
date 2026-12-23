/**
 * Ray-marched clouds: the impact (fireball, rolling mushroom, dust wall, shock dome), the smoke a meteor leaves in the sky, shafts of rain,
 * and whatever the powers add (VolumeSource). Each frame marches every fourth pixel; four frames make a full picture, kept sharp while the
 * camera moves by carrying the last result along (reprojected, and clamped to what the new samples allow).
 */
import { AIR_TOP, type Frame, R, type Renderer } from '../contracts';
import { act, Fullscreen, FULLSCREEN_VS, Program, type GL } from '../gl/gl';
import { VEILS, type Veils } from './veil';
import { clamp, cross, dot, invert, len, mad, mul, mul4, norm, sub, type Mat4, type Vec3 } from '../math';

export interface Blast { pos: Vec3; dir: Vec3; age: number; energy: number; seed: number; wet: number; radius: number; front: number }
export interface Trail { head: Vec3; dir: Vec3; length: number; past: number; seed: number; radius: number }
/** A shaft of rain between the cloud base and the ground. */
export interface Curtain { dir: Vec3; radius: number; power: number; age: number; seed: number; lean: Vec3; bow: number }

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp samplerCube; precision highp sampler3D;
`;

/** Another cloud to be marched in the same half-resolution pass (src/powers). Its shader is `${volumes.glsl} void main() { ... }`. */
export interface VolumeSource {
  readonly program: Program;
  /** Sphere around it now, or null while there is nothing to draw. back = metres further away than it is, for the order in which clouds cover each other (a storm sky all around the eye belongs behind the rest). */
  bounds(f: Frame): { pos: Vec3; radius: number; back?: number } | null;
  /** Own uniforms. Texture units 0, 1 (uHalf, uNoise) and 8-15 are taken. */
  set(p: Program, f: Frame): void;
}

export class Volumes {
  /** Header for the shader of a VolumeSource: lighting, ray(), lights(), heat(), grain(); in vUv, out o (premultiplied, alpha = cover). */
  readonly glsl: string;
  readonly sources: VolumeSource[] = [];
  private color: WebGLTexture;
  private near: WebGLTexture;
  private fbo: WebGLFramebuffer;
  private full: WebGLTexture;
  private fullFbo: WebGLFramebuffer;
  private w = 0;
  private h = 0;
  private tri: Fullscreen;
  private pCopy: Program;
  private pHalf: Program;
  private pBlast: Program;
  private pWall: Program;
  private pTrail: Program;
  private pRain: Program;
  private pBlend: Program;
  private pLay: Program;
  private hist: Array<{ tex: WebGLTexture; fbo: WebGLFramebuffer }> = [];
  private flip = 0;
  private warm = false; // does the history hold the previous frame?
  private met = new WeakSet<Program>(); // programs that have drawn before
  private lastVP: Mat4 = new Float32Array(16);
  private lastEye: Vec3 = [0, 0, 0];
  /** Copy of the scene depth that may be sampled while the scene target is bound. */
  get depth(): WebGLTexture { return this.full; }

  constructor(private gl: GL, private r: Renderer, private noise: WebGLTexture) {
    this.tri = new Fullscreen(gl);
    const tex = (): WebGLTexture => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.color = tex(); this.near = tex(); this.full = tex();
    this.fbo = gl.createFramebuffer()!; this.fullFbo = gl.createFramebuffer()!;
    for (let i = 0; i < 2; i++) { const t = tex(); for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR); this.hist.push({ tex: t, fbo: gl.createFramebuffer()! }); }
    this.pCopy = new Program(gl, FULLSCREEN_VS, `${HEAD} uniform sampler2D uD; out vec4 o; void main() { o = vec4(texelFetch(uD, ivec2(gl_FragCoord.xy), 0).r); }`, 'depth copy');
    this.pHalf = new Program(gl, FULLSCREEN_VS, `${HEAD} uniform sampler2D uD; uniform vec2 uOff; uniform int uDiv; out vec4 o; void main() { o = vec4(texelFetch(uD, min(ivec2(gl_FragCoord.xy) * uDiv + ivec2(uOff + 0.5), textureSize(uD, 0) - 1), 0).r); }`, 'depth half');

    const common = `${HEAD}${r.litGlsl}
in vec2 vUv; out vec4 o; uniform sampler2D uHalf; uniform sampler3D uNoise; uniform mat4 uInv; uniform float uAge, uSeed, uFrame, uThrift; // uThrift: 1 on a weak card, which takes longer strides
vec3 heat(float t) { t = max(t, 0.0); return vec3(1.0, 0.27, 0.045) * t * t + vec3(1.0, 0.58, 0.16) * t * t * t + vec3(0.65, 0.85, 1.0) * t * t * t * t * t; }
/** Burning gas: deep orange, yellow, and white only where it is hottest. */
vec3 burn(float t) { t = max(t, 0.0); return vec3(1.0, 0.25, 0.040) * t * t + vec3(1.0, 0.54, 0.13) * t * t * t + vec3(0.65, 0.85, 1.0) * 0.30 * t * t * t * t * t * t; }
float grain() { return fract(52.9829189 * fract(dot(gl_FragCoord.xy + 5.588238 * mod(uFrame, 64.0), vec2(0.06711056, 0.00583715)))); }
void ray(out vec3 d, out float far) {
  vec4 a = uInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0); d = normalize(a.xyz / a.w - uCam);
  float z = texelFetch(uHalf, ivec2(gl_FragCoord.xy), 0).r; far = 1e5;
  if (z < 1.0) { vec4 b = uInv * vec4(vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0); far = distance(b.xyz / b.w, uCam); }
}
/** Light that reaches a point high above the ground there: sun and sky, from the renderer's own model. */
void lights(vec3 p, out vec3 sun, out vec3 sky) { sun = litSurface(p, uSun, vec3(1.0), 1.0, 0.0, 0.0); sky = max(litSurface(p, normalize(p), vec3(1.0), 1.0, 0.0, 1.0) - litSurface(p, normalize(p), vec3(1.0), 1.0, 0.0, 0.0), 0.0); }
/** Smoke keeps the brightness of the sky but hardly its blue: next to fire, blue shadows turn lilac. */
vec3 ashen(vec3 c) { return mix(c, dot(c, vec3(0.30, 0.52, 0.18)) * vec3(1.06, 1.0, 0.92), 0.82); }
`;
    this.glsl = common;
    this.pBlast = new Program(gl, FULLSCREEN_VS, `${common}
uniform vec3 uO, uUp, uTx, uTz; uniform float uR0, uE, uWet; uniform vec4 uCap, uTwo, uBody, uBound, uCrown; // cap: height, ring radius, thickness, fireball | second pulse: height, radius, thickness, strength | roll, wear, warm, white | bounding sphere
float yc, ra, rb; bool water;
vec3 local(vec3 p) { float l = length(p); vec3 d = p / l; float c = clamp(dot(d, uUp), -1.0, 1.0); vec3 h = d - uUp * c; float s = length(h), a = atan(s, c) * uR0; h = s > 1e-5 ? h / s : uTx; return vec3(dot(h, uTx) * a, l - uR0, dot(h, uTz) * a); }
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float pulse(vec3 q) { return length(vec2(length(q.xz) - uTwo.y, (q.y - uTwo.x) * 1.1)) - uTwo.z; }
/** Where a stone hits the sea: a crown of water. It flares, runs out into fingers of uneven length and falls back. uCrown: height, radius at the foot, flare, thickness (0 = none). */
float crown(float y, vec2 az, float rho, out float lump) {
  float s = clamp(y / max(uCrown.x, 1.0), 0.0, 1.5), f = textureLod(uNoise, vec3(az * 0.42, uSeed * 3.1), 0.0).r * 0.5 + textureLod(uNoise, vec3(az * 1.3, uSeed * 3.1 + 0.4), 0.0).g * 0.5;
  vec4 w = textureLod(uNoise, vec3(az * 1.05, y * 0.0095 - uAge * 0.20) + uSeed, 0.0), v = textureLod(uNoise, vec3(az * 3.4, y * 0.030 - uAge * 0.50) + uSeed, 0.0);
  float top = uCrown.x * (0.34 + 1.02 * smoothstep(0.32, 0.74, f + (v.g - 0.5) * 0.34)), end = smoothstep(0.42, 1.0, y / max(top, 1.0)); // every finger ends in a point that comes apart into drops
  float wall = abs(rho - uCrown.y - max(y, 0.0) * uCrown.z * (0.55 + 0.45 * s)) - uCrown.w * (1.2 - 0.62 * s) * (1.0 - 1.05 * end); lump = (w.r - 0.5) * 17.0 + (v.r - 0.5) * 11.0;
  return max(wall, (y - top) * 0.55) - lump * (0.34 - 0.10 * end);
}
/**
 * Signed distance (m) to the billowing surface; negative inside. lump = height of the billow here (crevices are low).
 * detail 0 = big shapes only, 1 = + cauliflower, 2 = + folds, 3 = + the finest curls.
 */
float cloud(vec3 q, int detail, out float lump) {
  float rho = length(q.xz), y = q.y; vec2 az = rho > 1e-4 ? q.xz / rho : vec2(1.0, 0.0), k = vec2(rho - ra, y - yc);
  // Above, the cap is a dome; below, it is hollow: the ring curls in under it towards the stem.
  float cap = length(k * vec2(1.0, 1.10)) - rb, dy = y - yc - rb * 0.34, dome = length(vec2(rho, dy * (dy > 0.0 ? 1.22 : 4.6))) - ra - rb * 0.36;
  cap = smin(cap, dome, 9.0);
  float ball = length(vec2(rho, (y - 5.0) * 0.92)) - uCap.w;
  float neck = (8.0 * uE + 17.0 * exp(-max(y, 0.0) / 10.0) + 6.0 * smoothstep(yc - 26.0, yc, y)) * (0.30 + 0.70 * smoothstep(0.1, 1.8, uAge)) + 1.6 * sin(y * 0.11 - uAge * 0.8), stem = max(rho - neck, y - yc);
  float all = smin(smin(smin(cap, stem, 9.0), pulse(q), 11.0), ball, 14.0); lump = 0.0;
  float cl = 0.0, cr = 1e3; water = false; if (detail > 0 && uCrown.w > 0.0) cr = crown(y, az, rho, cl);
  if (all > 17.0) { water = cr < all - 13.0; if (water) lump = cl; return min(all - 13.0, cr); }
  // The cap rolls: every point is traced back around the ring's core, in two overlapping phases so the folds never wind up.
  float up = smoothstep(yc - rb - 14.0, yc - rb * 0.4, y), wide = 50.0 / (ra + rb + 6.0); vec4 A = vec4(0.0), B = vec4(0.0); float C = 0.0, D = 0.0;
  for (int i = 0; i < 2; i++) {
    float ph = fract(uAge / 3.2 + 0.5 * float(i)), w = 1.0 - abs(ph * 2.0 - 1.0), an = (ph - 0.5) * uBody.x * up * exp(-dot(k, k) / (rb * rb * 3.0)), s = sin(an), c = cos(an); if (w < 0.02) continue;
    vec2 kr = vec2(k.x * c - k.y * s, k.x * s + k.y * c); vec3 P = vec3(az.x * (ra + kr.x), mix(y - yc * 1.25, kr.y, up), az.y * (ra + kr.x)) * mix(1.0, wide, up) + uSeed * 17.0 + float(i) * 31.7;
    vec4 a = textureLod(uNoise, P * 0.0098, 0.0); A += a * w;
    if (detail > 0) { vec4 b = textureLod(uNoise, P * 0.029 + a.g * 0.10, 0.0); B += b * w; if (detail > 1) { C += textureLod(uNoise, P * 0.085 + b.g * 0.1, 0.0).r * w; if (detail > 2) D += textureLod(uNoise, P * 0.23 + b.g * 0.2, 0.0).r * w; } }
  }
  // Blending two phases flattens the noise; the gain restores its contrast.
  lump = (A.r - 0.5) * 36.0 + (A.g - 0.5) * 9.0; if (detail > 0) lump += (B.r - 0.5) * 17.0; if (detail > 1) lump += (B.b - 0.5) * 6.0 + (C - 0.5) * 5.0; if (detail > 2) lump += (D - 0.5) * 1.7;
  float e = all - lump * (0.55 + 0.45 * smoothstep(0.0, 1.6, uAge)) + uBody.y + 1.0; if (cr < e) { water = true; lump = cl; } return smin(e, cr, 2.5);
}
void main() {
  vec3 d; float far; ray(d, far); o = vec4(0.0); vec3 col = vec3(0.0), sun, sky; float T = 1.0, mt = 0.0, mw = 0.0, a = uAge; yc = uCap.x; ra = uCap.y; rb = uCap.z;
  vec3 S = vec3(dot(uSun, uTx), dot(uSun, uUp), dot(uSun, uTz)), D = vec3(dot(d, uTx), dot(d, uUp), dot(d, uTz));
  lights(uUp * (uR0 + yc + 40.0), sun, sky); sky = ashen(sky);
  // Damp air forced over the rising cap condenses into a thin smooth hood.
  float hood = smoothstep(1.1, 2.4, a) * smoothstep(7.5, 4.2, a);
  if (hood > 0.0) {
    vec3 ax = vec3(ra + rb * 1.30, rb * 1.55 + 4.0 + a * 0.7, ra + rb * 1.30), w = uCam - uUp * (uR0 + yc), P = vec3(dot(w, uTx), dot(w, uUp), dot(w, uTz)) / ax, V = D / ax; float A = dot(V, V), B = dot(P, V), H = B * B - A * (dot(P, P) - 1.0);
    if (H > 0.0) { float t = (-B - sqrt(H)) / A; if (t > 0.0 && t < far) { vec3 q = P + V * t, n = normalize(q / ax); float wisp = textureLod(uNoise, q * vec3(0.45, 1.3, 0.45) + uSeed + vec3(0.0, a * 0.02, 0.0), 0.0).r * 0.6 + textureLod(uNoise, q * vec3(1.3, 3.1, 1.3) + uSeed, 0.0).r * 0.4, k = hood * smoothstep(0.30, 0.95, q.y) * smoothstep(0.46, 0.66, wisp) * (0.03 + 0.42 * pow(1.0 - abs(dot(n, D)), 1.5)); col += k * (sun * (0.35 + 0.65 * max(dot(n, S), 0.0)) * 0.85 + sky); T *= 1.0 - k; mt += t * k; mw += k; } }
  }
  float b = dot(uCam - uBound.xyz, d), c = dot(uCam - uBound.xyz, uCam - uBound.xyz) - uBound.w * uBound.w, h = b * b - c;
  if (h > 0.0) {
    h = sqrt(h); float t = max(0.0, -b - h), t1 = min(far, -b + h), warm = uBody.z, white = uBody.w, mu = dot(d, uSun), phase = 0.72 + 1.1 * pow(0.5 + 0.5 * mu, 7.0);
    float young = exp(-0.62 * a), thin = exp(-max(a - 11.0, 0.0) / 6.5); vec3 fire = vec3(1.0, 0.33, 0.08) * (warm + 0.22 * uTwo.w); t += grain() * 1.6;
    for (int i = 0; i < 92 && T > 0.02 && t < t1; i++) {
      vec3 q = local(uCam + d * t); int fine = (t < 110.0 ? 3 : 2) - (uThrift > 0.5 ? 1 : 0); float lump, e = cloud(q, fine, lump), x; bool sea = water;
      if (e > 0.25) { t += clamp(e * 0.62, 0.7, 45.0); continue; }
      float dt = (0.85 + t * 0.0026) * min(1.0 / sqrt(thin), 3.0) * (1.0 + 0.8 * uThrift), den = smoothstep(0.25, -2.0, e), k = 1.0 - exp(-den * 0.70 * dt * thin);
      // Slope of the surface towards the sun and towards the zenith, straight from the distance field.
      float ls = clamp((cloud(q + S * 2.6, fine - 1, x) - e) / 2.6 * 0.80 + 0.18, 0.0, 1.0), lu = clamp((cloud(q + vec3(0, 3.4, 0), 1, x) - e) / 3.4 * 0.6 + 0.45, 0.0, 1.0);
      float s1 = cloud(q + S * 9.0, 0, x), s2 = cloud(q + S * 24.0, 0, x), shade = exp(-max(0.0, -s1 - 1.0) * 0.17 - max(0.0, -s2 + 2.0) * 0.08) * 0.94 + 0.06;
      float open = smoothstep(-12.0, 9.0, lump), crack = smoothstep(1.5 + 13.0 * young, -10.0 + 9.0 * young, lump + 1.0), // a young fireball glows all over; soot closes it until only the crevices are left
         two = uTwo.w * smoothstep(15.0, -5.0, pulse(q)), big = clamp((s2 - e) / 24.0 * 0.55 + 0.5, 0.0, 1.0), soft = smoothstep(150.0, 480.0, t);
      ls = mix(ls, 0.25 + 0.5 * ls, soft * 0.65) * (0.20 + 1.10 * big * big);
      float rho1 = length(q.xz); vec3 alb = mix(mix(vec3(0.080, 0.070, 0.062), vec3(0.37, 0.295, 0.222), smoothstep(1.0, 13.0, a)), sea ? vec3(0.88, 0.91, 0.93) : vec3(0.82, 0.80, 0.78), uWet * (sea ? 1.0 : smoothstep(0.3, 1.8, a)));
      alb *= mix(0.55, 1.0, max(smoothstep(yc - rb * 1.1, yc - rb * 0.1, q.y), step(rho1, ra * 0.5))); // the hollow underside is soot
      vec3 L = alb * (sun * ls * shade * phase * 0.86 + sun * 0.07 * (0.35 + 0.65 * open) + (sky * (0.12 + 0.88 * lu) + (sun * 0.09 + sky * 0.3) * (1.0 - lu) * 0.5) * (mix(0.07, 0.30, soft) + open * open));
      // Light from within: it breaks out of the crevices, strongest where fresh fire rolls up from below.
      float deep = clamp((-e - 0.5) / 9.0, 0.0, 1.0), climb = max(smoothstep(yc + rb, yc - rb * 1.4, q.y), young);
      float tmp = warm * (1.18 * crack * (0.45 + 0.55 * climb) + 0.55 * deep) + young * 0.10 * smoothstep(-6.0, 6.0, -lump) + white * (0.16 + 0.95 * crack * crack + 0.5 * deep) + two * (0.75 * crack + 0.35 * deep + 0.10); tmp *= sea ? 0.0 : 1.0 - 0.32 * uWet * smoothstep(0.1, 1.2, a);
      if (sea) L += alb * vec3(1.0, 0.44, 0.15) * warm * (1.2 + 5.0 * young) * exp(-rho1 / 30.0) + sun * 0.30 * pow(max(mu, 0.0), 6.0) * exp(-max(0.0, -e) * 0.5); // the fire behind it and the low sun shine through the sheet
      L += burn(min(tmp, 1.9)) * (mix(3.0, 1.3, smoothstep(0.25, 0.7, young)) + 8.0 * white * white) + alb * fire * (1.0 - lu) * (0.10 + 0.9 * crack) * 2.2 * climb * (1.0 - uWet * 0.45);
      col += T * k * L; T *= 1.0 - k; mt += t * k * T; mw += k * T; t += dt;
    }
  }
  T = max(T * 1.03 - 0.03, 0.0); float al = 1.0 - T; /* the march stops at 2 %: that much of the sun's disc would still show */ if (al < 0.003) discard;
  o = vec4(applyAir(col / al, uCam + d * (mw > 0.0 ? mt / mw : min(far, 200.0))) * al, al);
}`, 'blast volume');

    this.pWall = new Program(gl, FULLSCREEN_VS, `${common}
uniform vec3 uO, uUp, uTx, uTz; uniform vec4 uRun; uniform float uWet, uFront, uPart, uWarm; // run: distance of the dust front (m), height (m), strength, unused | shock front (m) | 0 = the half behind the axis, 1 = the half in front
float front, fold, high; // where the last point of dust() lay: 0 at the centre .. 1 at the front | height of the billow there (creases are low) | metres above the ground
/** x = density of the dust, y = share of water in it, z = depth below its top (0..1). */
vec3 dust(vec3 p, bool fine) {
  float l = length(p); vec3 e = p / l; float c = clamp(dot(e, uUp), -1.0, 1.0); vec3 h = e - uUp * c; float s = length(h), arc = atan(s, c) * ${R}.0; if (arc > uRun.x * 1.2 + 14.0) return vec3(0.0); h = s > 1e-5 ? h / s : uTx;
  vec4 f = textureLod(uSurf, e, 0.0); float y = l - ${R}.0 - f.r - max(f.g, 0.0), wet = max(uWet, smoothstep(0.1, 0.8, f.g)); if (y > uRun.y * 1.6 + 8.0) return vec3(0.0);
  // The front runs ahead in lobes and rolls over itself; what it leaves behind thins out.
  vec2 x = vec2(dot(h, uTx), dot(h, uTz)); float lobe = textureLod(uNoise, vec3(x * 0.30, 0.13) + uSeed * 0.7, 0.0).g, edge = uRun.x * (0.80 + 0.40 * lobe), q = arc / max(edge, 1.0);
  float top = uRun.y * (0.16 + 0.84 * smoothstep(0.38, 0.88, q)) * sqrt(clamp(1.0 - max(q - 0.86, 0.0) / 0.16, 0.0, 1.0)) * (0.75 + 0.5 * lobe);
  vec3 G = vec3(x * arc * (1.0 - 0.34 * uRun.x / (uRun.x + 40.0)), y * 0.95 - arc * 0.10).xzy + vec3(0.0, uAge * 1.6, 0.0) + uSeed * 9.0;
  float n = textureLod(uNoise, G * 0.017, 0.0).r * 0.58 + (fine ? textureLod(uNoise, G * 0.055, 0.0).r * 0.30 + textureLod(uNoise, G * 0.17, 0.0).r * 0.12 : 0.21), over = (y - top) / max(top * 0.55, 2.0); front = q; fold = n; high = y;
  float den = smoothstep(0.02, 0.36, n - 0.45 - max(over, -0.55) * 0.30) * step(-1.5, y) * uRun.z * mix(0.13, 1.0, smoothstep(0.50, 0.86, q));
  // The shock itself whips a low line of grit (or spray) off the surface.
  float line = exp(-pow((arc - uFront) / 3.2, 2.0)) * smoothstep(3.4, 0.2, y) * step(-1.0, y) * smoothstep(300.0, 120.0, uFront) * (0.2 + n * n);
  return vec3(den + line * 0.9, wet, clamp((top - y) / max(top, 1.0), 0.0, 1.0));
}
void main() {
  vec3 d; float far; ray(d, far); o = vec4(0.0); vec3 col = vec3(0.0), sun, sky; float T = 1.0, mt = 0.0, mw = 0.0, axis = dot(uO - uCam, d);
  lights(uUp * ${R + 60}.0, sun, sky); sky = ashen(sky);
  // The pressure dome: a veil of condensation racing ahead, close to the ground only.
  if (uPart > 0.5 && uFront < 170.0) {
    vec3 w = uCam - uO; float b = dot(w, d), c = dot(w, w) - uFront * uFront, h = b * b - c;
    if (h > 0.0) { h = sqrt(h); float limb = 1.0 - h / uFront; for (int i = 0; i < 2; i++) { float t = -b + (i == 0 ? -h : h); if (t > 0.0 && t < far) { vec3 p = uCam + d * t; float alt = length(p) - ${R}.0, k = (pow(limb, 2.2) * 0.20 + 0.008) * (1.7 * smoothstep(0.42, 0.68, textureLod(uNoise, normalize(p - uO) * vec3(0.7, 0.7, 0.7) + uSeed, 0.0).r)); k *= smoothstep(170.0, 45.0, uFront) * smoothstep(-6.0, 8.0, alt) * smoothstep(8.0, 30.0, uFront) * smoothstep(105.0, 30.0, alt); col += T * k * (sun * 0.55 + sky); T *= 1.0 - k; mt += t * k; mw += k; } } }
  }
  float hi = ${R}.0 + 66.0, b = dot(uCam, d), c = dot(uCam, uCam) - hi * hi, h = b * b - c, rr = uRun.x * 1.2 + 16.0;
  if (h > 0.0 && uRun.z > 0.003) {
    h = sqrt(h); float t0 = max(0.0, -b - h), t1 = min(far, -b + h); vec3 w = uCam - uO; b = dot(w, d); c = dot(w, w) - rr * rr; h = b * b - c;
    if (h > 0.0) {
      h = sqrt(h); t0 = max(t0, -b - h); t1 = min(t1, -b + h); if (uPart > 1.5) t0 = t0; else if (uPart > 0.5) t1 = min(t1, max(axis, 0.0)); else t0 = max(t0, axis);
      if (t1 > t0) {
        float mu = max(dot(uUp, uSun), 0.0), cs = dot(d, uSun), phase = 0.62 + 0.85 * pow(max(cs, 0.0), 5.0), t = t0; const int N = 64; float dt = max((t1 - t0) / (uThrift > 0.5 ? 26.0 : float(N)), 0.7); t += dt * grain();
        for (int i = 0; i < N && T > 0.02 && t < t1; i++, t += dt) {
          vec3 p = uCam + d * t, g = dust(p, t < 260.0); g.x *= max(smoothstep(4.0, 46.0, t), 0.55 * smoothstep(3.2, 0.6, high) * smoothstep(0.6, 7.0, t)); if (g.x < 0.003) continue; // around the eye it streams past at knee height
          // The fire stands behind the wall: it shines over the crest and through the thin parts, the face in front of it stays dark.
          float open = smoothstep(0.42, 0.68, fold), thru = mix(1.0, exp(-g.z * uRun.y * 0.17), smoothstep(0.35, 0.90, front));
          float k = 1.0 - exp(-g.x * 0.23 * dt), g2 = dust(p + uSun * 5.0, false).x, ls = clamp(0.40 + (g.x - g2) * 1.5, 0.0, 1.0), sh = exp(-g.z * uRun.y * 0.055 / max(mu, 0.16));
          vec3 L = mix(vec3(0.262, 0.190, 0.124), vec3(0.34, 0.35, 0.35), g.y) * (sun * ls * sh * phase + sky * (0.06 + 0.80 * (1.0 - g.z)) * (0.28 + 0.72 * open));
          L += vec3(1.0, 0.36, 0.09) * uWarm * exp(-distance(p, uO) / 38.0) * 1.9 * thru * (1.0 - g.y);
          for (int j = 0; j < 2; j++) if (float(j) < uLitA.w) { vec3 v = uLP[j].xyz - p; float z = dot(v, v) / (uLP[j].w * uLP[j].w); if (z < 1.0) L += uLC[j].rgb * (1.0 - z) * (1.0 - z) / (1.0 + 14.0 * z) * 0.075 * (dot(v, uO - p) > 0.0 ? thru : 1.0) * (0.45 + 0.55 * open); }
          col += T * k * L; T *= 1.0 - k; mt += t * k * T; mw += k * T;
        }
      }
    }
  }
  T = max(T * 1.03 - 0.03, 0.0); float al = 1.0 - T; if (al < 0.003) discard;
  o = vec4(applyAir(col / al, uCam + d * (mw > 0.0 ? mt / mw : 100.0)) * al, al);
}`, 'dust wall');

    this.pTrail = new Program(gl, FULLSCREEN_VS, `${common}
uniform vec3 uP, uD; uniform float uLen, uPast, uRad; // head, direction of flight, length behind it, seconds since the impact
void main() {
  vec3 d; float far; ray(d, far); o = vec4(0.0);
  float RM = uRad * 3.2 + 26.0 * smoothstep(0.0, 9.0, uPast + uLen / 165.0) + 3.0;
  // Ray against an infinite cylinder around the path.
  vec3 w = uCam - uP; float dd = dot(d, uD), wd = dot(w, uD), A = 1.0 - dd * dd, B = dot(w, d) - wd * dd, C = dot(w, w) - wd * wd - RM * RM, H = B * B - A * C;
  if (H < 0.0 || A < 1e-5) discard; H = sqrt(H); float t0 = max(0.0, (-B - H) / A), t1 = min(far, (-B + H) / A); if (t1 <= t0) discard;
  // Clip to the length of the trail (s = metres behind the head).
  float s0 = -(wd + t0 * dd), s1 = -(wd + t1 * dd), lo = -uRad * 2.2 * step(uPast, 0.0), hi = uLen;
  if (abs(dd) > 1e-4) { float a = -(wd + lo) / dd, b = -(wd + hi) / dd; t0 = max(t0, min(a, b)); t1 = min(t1, max(a, b)); }
  if (t1 <= t0) discard;
  const int N = 34; float dt = (t1 - t0) / (uThrift > 0.5 ? 18.0 : float(N)), t = t0 + dt * grain(); vec3 col = vec3(0.0); float T = 1.0;
  vec3 mid = uCam + d * (t0 + t1) * 0.5, sun, sky; float lm = max(length(mid), ${R}.0 + 60.0); lights(mid / length(mid) * lm, sun, sky); sky = ashen(sky);
  vec3 e = normalize(cross(uD, vec3(0.3, 0.9, 0.2))), g = cross(uD, e); float phase = 0.55 + 0.8 * pow(0.5 + 0.5 * dot(d, uSun), 4.0);
  for (int i = 0; i < N && T > 0.02 && t < t1; i++, t += dt) {
    vec3 p = uCam + d * t, r = p - uP; float s = -dot(r, uD), age = uPast + max(s, 0.0) / 165.0, alt = length(p) - ${R}.0, air = exp(-max(alt, 0.0) / 75.0) * smoothstep(${(AIR_TOP * 1.5).toFixed(1)}, 60.0, alt);
    vec3 q = r + uD * s; vec4 lo4 = textureLod(uNoise, vec3(s * 0.0045 + uSeed, uSeed, 0.3), 0.0); q -= (e * (lo4.g - 0.5) + g * (lo4.r - 0.5)) * (14.0 + 3.0 * uPast) * smoothstep(0.1, 4.0, age);
    float rad = length(q), wide = s < 0.0 ? uRad * 1.9 * sqrt(max(0.0, 1.0 + s / (uRad * 2.2))) : uRad * 2.5 * (0.34 + 0.66 * exp(-s * 0.0095)) + (6.0 * sqrt(age) + 0.7 * age) * sqrt(air);
    if (rad > wide * 1.3) continue;
    // In flight the flames are torn out into long tongues; what hangs in the air afterwards billows.
    float flow = step(uPast, 0.0), run = flow * uTime; vec4 n = textureLod(uNoise, vec3(dot(q, e), dot(q, g), s * mix(0.42, 0.20, flow) - run * 42.0) * 0.030 + uSeed, 0.0), m = textureLod(uNoise, vec3(dot(q, e), dot(q, g), s * mix(0.45, 0.13, flow) - run * 34.0) * 0.072 + uSeed, 0.0);
    float core = rad / wide, near0 = smoothstep(-uRad * 1.6, uRad * 1.3, s), den = clamp(1.30 - core * 1.55 + (n.r - 0.5) * 2.3 + (m.r - 0.5) * 1.5 - 1.1 * smoothstep(1.5, 11.0, uPast), 0.0, 1.0) * mix(mix(1.0, 0.16, flow), 1.0, near0); // thin before the stone, so that its cracked face shows
    // Incandescent wake: white at the body, through yellow and orange to a dark, lit smoke that hangs in the air.
    float glow = exp(-max(s, 0.0) / mix(190.0, 170.0, air)) * exp(-uPast * 3.0) + 0.30 * exp(-age * 1.1) * air, tmp = pow(glow, 1.15) * (0.38 + 1.25 * (n.r - 0.40) + 0.80 * (m.r - 0.5)) + 0.34 * exp(-max(s, 0.0) / 17.0) * (1.05 - core);
    float smoke = sqrt(air) * smoothstep(0.05, 0.7, age) * smoothstep(15.0, 4.0, age), shade = exp(-max(0.0, wide - rad) * 0.10 * den) * 0.6 + 0.4;
    vec3 L = mix(vec3(0.045, 0.04, 0.038), vec3(0.24, 0.21, 0.185), smoothstep(0.2, 5.0, age)) * (sun * shade * phase + sky * 0.8) * (0.55 + 0.9 * n.r);
    float sig = den * (smoke * 0.34 + glow * 0.22), k = 1.0 - exp(-sig * dt);
    col += T * k * (L * smoke / max(smoke + glow, 0.05) + burn(tmp * 1.12) * 2.9 * min(1.0, glow * 4.0)); T *= 1.0 - k;
  }
  T = max(T * 1.03 - 0.03, 0.0); float al = 1.0 - T; if (al < 0.003 && dot(col, vec3(1.0)) < 0.002) discard;
  o = vec4(al > 0.01 ? applyAir(col / al, mid) * al : col, al);
}`, 'trail volume');

    this.pRain = new Program(gl, FULLSCREEN_VS, `${common}
uniform vec3 uO, uTx, uTz; uniform vec2 uLean; uniform float uRad, uPow, uFall, uBow; // axis of the cell and its frame, drift per metre of fall
/** Primary and secondary rainbow, as a function of the angle (degrees) to the point opposite the sun. */
vec3 bow(float a) { vec3 p = exp(-pow((vec3(a) - vec3(42.4, 41.5, 40.6)) / vec3(0.85, 0.75, 0.75), vec3(2.0))), q = exp(-pow((vec3(a) - vec3(50.6, 51.9, 53.2)) / 1.3, vec3(2.0))); return p + q * 0.30 + 0.10 * smoothstep(41.0, 36.0, a); }
void main() {
  vec3 d; float far; ray(d, far); o = vec4(0.0); float base = uCloudR - ${R}.0 - 1.0, R1 = ${R}.0 + base + 4.0;
  // Below the cloud base, within the footprint.
  float b = dot(uCam, d), c = dot(uCam, uCam) - R1 * R1, h = b * b - c; if (h < 0.0) discard; h = sqrt(h); float t0 = max(0.0, -b - h), t1 = min(far, -b + h);
  vec3 mid = uO * (${R}.0 + base * 0.5); float rr = uRad * 1.2 + base * 0.3 + 10.0; vec3 w = uCam - mid; b = dot(w, d); c = dot(w, w) - rr * rr - base * base * 0.3; h = b * b - c; if (h < 0.0) discard; h = sqrt(h);
  t0 = max(t0, -b - h); t1 = min(t1, -b + h); if (t1 <= t0) discard;
  const int N = 34; float dt = (t1 - t0) / (uThrift > 0.5 ? 17.0 : float(N)), t = t0 + dt * grain(), T = 1.0, mt = 0.0, mw = 0.0; vec3 col = vec3(0.0);
  vec3 up0 = normalize(uCam + d * (t0 + t1) * 0.5); float mu = dot(up0, uSun), cs = dot(d, uSun), phase = 0.16 + 2.6 * pow(max(cs, 0.0), 7.0) + 0.9 * pow(max(cs, 0.0), 60.0);
  vec3 sunE = lit_sunE(4.0, mu) * lit_far(textureLod(uFar, up0, 0.0), 24.0), sky = 0.5 * (lit_sky(14.0, mu, 0.0) + lit_sky(14.0, mu, 1.0)), rainbow = bow(degrees(acos(clamp(-cs, -1.0, 1.0)))) * smoothstep(-0.02, 0.10, mu);
  sky = mix(sky, vec3(dot(sky, vec3(0.3, 0.5, 0.2))), 0.62) * mix(1.0, 0.62, uPow) + uMoonE * 0.2 + 0.004; // under its own cloud the shaft is grey and dim
  for (int i = 0; i < N && T > 0.03 && t < t1; i++, t += dt) {
    vec3 p = uCam + d * t; float l = length(p), y = l - ${R}.0; if (y > base + 4.0) continue; vec3 up = p / l; float ca = dot(up, uO); vec3 e = up - uO * ca; float s = length(e), a = atan(s, ca) * ${R}.0;
    vec2 x = a * vec2(dot(e, uTx), dot(e, uTz)) / max(s, 1e-5) - uLean * (base - y); float r = length(x) / uRad; if (r > 1.25 || y < uFall) continue;
    // Shafts: the same rain seen as sheets, falling and slowly walking with the wind.
    vec4 n = textureLod(uNoise, vec3(x.x * 0.017, y * 0.0042 + uTime * 0.085, x.y * 0.017) + uSeed, 0.0), m = textureLod(uNoise, vec3(x.x * 0.071, y * 0.0085 + uTime * 0.26, x.y * 0.071) + uSeed * 3.1, 0.0);
    float k = smoothstep(1.08, 0.50, r + (n.g - 0.5) * 0.75) * (0.22 + 1.9 * smoothstep(0.34, 0.74, n.r * 0.62 + m.r * 0.38)) * smoothstep(base + 4.0, base - 6.0, y), den = uPow * k * 0.046 * smoothstep(3.0, 46.0, t) + uPow * smoothstep(1.0, 0.7, r) * 0.05 * exp(-max(y - 2.0, 0.0) * 0.35) * step(0.0, y);
    if (den < 1e-4) continue; float q = 1.0 - exp(-den * dt), sh = lit_cloud(p, uSun);
    vec3 L = sky * (0.50 + 0.30 * smoothstep(base, 0.0, y)) + sunE * sh * (phase + rainbow * uBow);
    for (int j = 0; j < 2; j++) if (float(j) < uLitA.w) { vec3 v = uLP[j].xyz - p; float z = dot(v, v) / (uLP[j].w * uLP[j].w); if (z < 1.0) L += uLC[j].rgb * (1.0 - z) * (1.0 - z) / (1.0 + 14.0 * z) * 0.12; }
    col += T * q * L; T *= 1.0 - q; mt += t * q * T; mw += q * T;
  }
  float al = 1.0 - T; if (al < 0.003) discard; o = vec4(applyAir(col / al, uCam + d * (mw > 0.0 ? mt / mw : t0)) * al, al);
}`, 'rain curtain');

    this.pBlend = new Program(gl, FULLSCREEN_VS, `${HEAD} in vec2 vUv; uniform sampler2D uC, uHalf, uFull, uHist; uniform mat4 uInv, uPrev; uniform vec3 uCam; uniform vec2 uOff; uniform float uNear, uFar, uDist, uKeep; uniform int uDiv; out vec4 o;
float lin(float z) { return z >= 1.0 ? 1e5 : 2.0 * uNear * uFar / (uFar + uNear - (z * 2.0 - 1.0) * (uFar - uNear)); }
/** Smooth weight that reaches zero exactly where the search ends: wide blocks melt into each other. */
float bell(float x) { return x < 0.5 ? 0.75 - x * x : 0.5 * (1.5 - x) * (1.5 - x) * step(x, 1.5); }
vec4 sq(vec4 c) { c.rgb /= 1.0 + max(c.r, max(c.g, c.b)); return c; }
vec4 un(vec4 c) { c.rgb = max(c.rgb, 0.0); c.rgb /= max(1.0 - max(c.r, max(c.g, c.b)), 1e-3); return c; }
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy), m = textureSize(uC, 0) - 1, hp = px / uDiv; vec2 at = (vec2(px) - uOff) / float(uDiv); ivec2 b = ivec2(floor(at + 0.5)); float z = lin(texelFetch(uFull, px, 0).r), w = 1e-4, wm = 1e-4; vec4 s = vec4(0.0), m1 = vec4(0.0), m2 = vec4(0.0);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    ivec2 q = clamp(b + ivec2(i, j), ivec2(0), m); vec2 e = abs(vec2(q) - at); float like = 1.0 / (0.02 + abs(lin(texelFetch(uHalf, q, 0).r) - z) / z), k = (uDiv > 2 ? bell(e.x) * bell(e.y) : max(0.0, 1.3 - e.x) * max(0.0, 1.3 - e.y)) * like; vec4 v = sq(texelFetch(uC, q, 0)); if (uDiv > 2) like = k; s += v * k; w += k; m1 += v * like; m2 += v * v * like; wm += like; // the limits for the past must be as smooth as the picture itself
  }
  s /= w; m1 /= wm; m2 /= wm; bool mine = all(equal(px - hp * uDiv, ivec2(uOff + 0.5))); vec4 now = mine && uDiv < 3 ? sq(texelFetch(uC, min(hp, m), 0)) : s;
  vec4 r = uInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0); vec3 d = normalize(r.xyz / r.w - uCam); vec4 p = uPrev * vec4(uCam + d * min(uDist, z), 1.0); vec2 u = p.xy / p.w * 0.5 + 0.5;
  if (uKeep < 0.5 || p.w <= 0.0 || any(lessThan(u, vec2(0.0))) || any(greaterThan(u, vec2(1.0)))) { o = un(now); return; }
  vec4 h = sq(texture(uHist, u)), sd = sqrt(max(m2 - m1 * m1, 0.0)) * 1.5 + 0.006, k = clamp(h, m1 - sd, m1 + sd); float off = clamp(length(h - k) * 5.0, 0.0, 1.0);
  if (uDiv > 2) { vec2 q = abs(at - floor(at + 0.5)) * float(uDiv); o = un(mix(k, s, max(0.07 + 0.20 * max(0.0, 1.0 - 0.6 * q.x) * max(0.0, 1.0 - 0.6 * q.y), 0.40 * off))); return; } // one pixel in nine: all of them follow the smooth picture, those next to a new sample a little faster, so that no grid shows
  o = un(mix(k, now, mine ? max(0.42, 0.7 * off) : max(0.05, 0.35 * off)));
}`, 'volume blend');
    this.pLay = new Program(gl, FULLSCREEN_VS, `${HEAD} uniform sampler2D uC; out vec4 o; void main() { o = texelFetch(uC, ivec2(gl_FragCoord.xy), 0); if (o.a < 0.002 && o.r + o.g + o.b < 0.002) discard; }`, 'volume overlay');
  }

  private div = 2; // one pixel in `div` x `div` is marched per frame
  private resize(w: number, h: number, div: number): void {
    if (w === this.w && h === this.h && div === this.div) return;
    this.w = w; this.h = h; this.div = div;
    const gl = this.gl, hw = Math.ceil(w / div), hh = Math.ceil(h / div);
    gl.bindTexture(gl.TEXTURE_2D, this.color); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, hw, hh, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.bindTexture(gl.TEXTURE_2D, this.near); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, hw, hh, 0, gl.RED, gl.FLOAT, null);
    gl.bindTexture(gl.TEXTURE_2D, this.full); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, w, h, 0, gl.RED, gl.FLOAT, null);
    for (const q of this.hist) {
      gl.bindTexture(gl.TEXTURE_2D, q.tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, q.fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, q.tex, 0);
    }
    this.warm = false;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fullFbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.full, 0);
  }

  /** Call once at the start of transparent(): makes the depth copy, leaves the scene target bound. */
  begin(f: Frame, scene: WebGLFramebuffer | null): void {
    const gl = this.gl;
    this.resize(f.width, f.height, f.lean ? 3 : 2);
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fullFbo); gl.viewport(0, 0, this.w, this.h);
    this.pCopy.use().tex('uD', 0, this.r.sceneDepth); this.tri.draw();
    gl.enable(gl.BLEND); gl.enable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene); gl.viewport(0, 0, f.width, f.height);
  }

  /** Screen rectangle (half-res) of a world sphere, or null when it is out of view. */
  private box(f: Frame, vp: Mat4, c: Vec3, rad: number): [number, number, number, number] | null {
    const v = sub(c, f.cam.pos), z = dot(v, f.cam.fwd), W = Math.ceil(this.w / this.div), H = Math.ceil(this.h / this.div);
    if (z < -rad) return null;
    if (z < rad * 1.2) return [0, 0, W, H];
    const x = vp[0] * c[0] + vp[4] * c[1] + vp[8] * c[2] + vp[12], y = vp[1] * c[0] + vp[5] * c[1] + vp[9] * c[2] + vp[13], w = vp[3] * c[0] + vp[7] * c[1] + vp[11] * c[2] + vp[15];
    const s = (rad / Math.sqrt(Math.max(1, z * z - rad * rad))) / Math.tan(f.cam.fovY / 2) * 1.05, ax = s * H / W;
    const x0 = Math.max(0, Math.floor((x / w - ax) * 0.5 * W + W / 2)), x1 = Math.min(W, Math.ceil((x / w + ax) * 0.5 * W + W / 2));
    const y0 = Math.max(0, Math.floor((y / w - s) * 0.5 * H + H / 2)), y1 = Math.min(H, Math.ceil((y / w + s) * 0.5 * H + H / 2));
    return x1 > x0 && y1 > y0 ? [x0, y0, x1 - x0, y1 - y0] : null;
  }

  draw(f: Frame, scene: WebGLFramebuffer | null, blasts: Blast[], trails: Trail[], rain: Curtain[]): void {
    const gl = this.gl, jobs: Array<{ dist: number; at: number; run: () => void }> = [], eye = f.cam.pos, W = this.w, H = this.h, n = this.div, hw = Math.ceil(W / n), hh = Math.ceil(H / n);
    // This frame's pixel of every 2 x 2 (3 x 3) block, as a shift of the rays.
    const off = n === 2 ? [[0, 0], [1, 1], [1, 0], [0, 1]][f.index & 3] : NINE[f.index % 9], sx = (n * hw) / W, sy = (n * hh) / H, viewProj = f.viewProj, whole = invert(viewProj);
    const inv = mul4(whole, new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, 1, 0, sx - 1 + ((off[0] + 0.5 - n / 2) * 2) / W, sy - 1 + ((off[1] + 0.5 - n / 2) * 2) / H, 0, 1]));
    const setup = (p: Program): Program => {
      p.use(); this.r.bindLit(p, f);
      p.tex('uHalf', 0, this.near).tex('uNoise', 1, this.noise, gl.TEXTURE_3D).f('uFrame', f.index).f('uThrift', f.lean ? 1 : 0);
      p.m4('uInv', inv);
      return p;
    };
    const add = (pos: Vec3, radius: number, run: () => void, nearer = 0): void => {
      const box = this.box(f, viewProj, pos, radius), dist = len(sub(pos, eye));
      if (box) jobs.push({ dist: dist - nearer, at: dist, run: () => { gl.scissor(...box); run(); this.tri.draw(); } });
    };
    for (const b of blasts) {
      const a = b.age, E = b.energy, r0 = len(b.pos), up = b.dir, tx = norm(cross(up, Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), tz = cross(up, tx), { yc, ra, rb, rf, run, tall, force } = shapeOf(b, eye);
      if (a < 42) {
        const two = smooth(2.6, 4.2, a) * smooth(13.5, 9.5, a) * E, hc = b.wet ? E * Math.max(0, 40 * a - 7 * a * a) : 0, foot = 12 + E * 17 * out(a / 1.1), flare = 0.34 + 0.05 * a, thick = hc > 0.5 ? 1.2 + 4.2 * out(a / 0.5) : 0, top = Math.max(yc + rb * 1.35 + 12, rf + 20, hc * 1.5 + 6), wide = Math.max(ra + rb * 1.3 + 14, rf + 12, foot + hc * 1.5 * flare * 1.1 + 10), mid = mul(up, r0 + top * 0.48), reach = Math.hypot(top * 0.52, wide);
        add(mid, reach * (a < 8 ? 1.15 : 1), () => {
          setup(this.pBlast).v3('uO', b.pos).v3('uUp', up).v3('uTx', tx).v3('uTz', tz).f('uR0', r0).f('uE', E).f('uWet', b.wet).f('uAge', a).f('uSeed', b.seed).f('uCap', yc, ra, rb, b.wet ? rf * 0.7 : rf).f('uCrown', hc, foot, flare, thick).f('uBound', mid[0], mid[1], mid[2], reach);
          this.pBlast.f('uTwo', 8 + (yc - 0.3 * rb - 8) * smooth(2.8, 10.5, a), 7 + ra * 0.6 * smooth(4, 11, a), two > 0 ? 7 + 6 * smooth(3, 8, a) : -60, two).f('uBody', 3.8 * Math.exp(-a / 15), 15 * smooth(17, 40, a) - 3 * smooth(0, 1, a), Math.exp(-a / (b.wet ? 8 : 5.6)), Math.exp(-a * 3.4));
        });
      }
      // Seen from high above, the wall lies flat around the foot of the cloud: one piece below it. From the ground it stands half behind and half in front.
      const above = dot(norm(sub(eye, b.pos)), up) > 0.72;
      if (a < 11.5) for (const part of above ? [2] : [0, 1]) add(b.pos, Math.max(run * 1.2 + 16, part && b.front < 170 ? b.front : 0), () => {
        setup(this.pWall).v3('uO', b.pos).v3('uUp', up).v3('uTx', tx).v3('uTz', tz).f('uWet', b.wet).f('uAge', a).f('uSeed', b.seed).f('uRun', run, tall, force, 0).f('uFront', b.front).f('uPart', part).f('uWarm', Math.exp(-a / 4));
      }, part === 1 ? 90 : -90);
    }
    for (const t of trails) if (t.past < 15) add(mad(t.head, t.dir, -t.length / 2), t.length / 2 + 40, () => {
      setup(this.pTrail).v3('uP', t.head).v3('uD', t.dir).f('uLen', t.length).f('uPast', t.past).f('uRad', t.radius).f('uSeed', t.seed).f('uAge', 0);
    });
    for (const c of rain) if (c.power > 0.02) {
      const tx = norm(cross(c.dir, Math.abs(c.dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), tz = cross(c.dir, tx);
      add(mul(c.dir, R + 22), c.radius * 1.2 + 40, () => {
        setup(this.pRain).v3('uO', c.dir).v3('uTx', tx).v3('uTz', tz).f('uLean', dot(c.lean, tx), dot(c.lean, tz)).f('uRad', c.radius).f('uPow', c.power).f('uFall', 50 * (1 - c.age / 0.26)).f('uSeed', c.seed).f('uAge', c.age).f('uBow', c.bow);
      }, c.radius);
    }
    for (const v of this.sources) { const b = v.bounds(f); if (b) add(b.pos, b.radius, () => { v.set(setup(v.program), f); }, -(b.back ?? 0)); }
    // A driver finishes a shader only when it first draws, and the page stops for it: so every volume draws one hidden pixel while nothing is going on.
    if (!jobs.length && act(f.index) > 40 && f.index % 4 === 0) {
      const p = [this.pBlast, this.pWall, this.pTrail, this.pRain, ...this.sources.map((v) => v.program)].find((x) => !this.met.has(x));
      if (p) { this.met.add(p); jobs.push({ dist: 0, at: 100, run: () => { gl.scissor(0, 0, 1, 1); setup(p); this.tri.draw(); gl.clear(gl.COLOR_BUFFER_BIT); } }); }
    }
    if (!jobs.length) { this.warm = false; return; }

    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.viewport(0, 0, hw, hh);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.near, 0);
    this.pHalf.use().tex('uD', 0, this.full).i('uDiv', n).f('uOff', off[0], off[1]); this.tri.draw();
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.color, 0);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.enable(gl.SCISSOR_TEST);
    jobs.sort((a, b) => b.dist - a.dist);
    for (const j of jobs) j.run();
    gl.disable(gl.SCISSOR_TEST); gl.disable(gl.BLEND);

    const cur = this.hist[this.flip], old = this.hist[this.flip ^ 1], moved = len(sub(eye, this.lastEye));
    this.flip ^= 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, cur.fbo); gl.viewport(0, 0, W, H);
    const p = this.pBlend.use().i('uDiv', n);
    p.tex('uC', 0, this.color).tex('uHalf', 1, this.near).tex('uFull', 2, this.full).tex('uHist', 3, old.tex).v3('uCam', eye).f('uOff', off[0], off[1]).f('uNear', f.cam.near).f('uFar', f.cam.far);
    p.f('uDist', clamp(Math.min(...jobs.map((j) => j.at)), 12, 4000)).f('uKeep', this.warm && moved < 6 + (len(eye) - R) * 0.4 ? 1 : 0).m4('uInv', whole).m4('uPrev', this.lastVP);
    this.tri.draw();
    this.warm = true; this.lastVP = viewProj; this.lastEye = [...eye];

    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE_MINUS_SRC_ALPHA); // as the renderer set it: scene alpha = trust in history
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene); gl.viewport(0, 0, f.width, f.height);
    this.pLay.use().tex('uC', 0, cur.tex); this.tri.draw();
    gl.enable(gl.DEPTH_TEST);
  }
}

const NINE = [[1, 1], [0, 0], [2, 2], [2, 0], [0, 2], [1, 0], [1, 2], [0, 1], [2, 1]];
const out = (t: number): number => 1 - Math.exp(-t);
/** Where the parts of a blast are now. First the fireball lifts off; from the fifth second a second pulse climbs the stem and drives the cap higher and wider. The dust runs out to some 130 m and lies down before it can hide the cap from those who stand there. */
function shapeOf(b: Blast, eye: Vec3): { yc: number; ra: number; rb: number; rf: number; run: number; tall: number; force: number } {
  const a = b.age, E = b.energy, D = Math.min(E, 1.25); // a stone twice as mighty makes a cloud twice as high, but its dust must not bury every onlooker
  return {
    yc: 6 + E * (74 * out(a / 5.2) + 44 * smooth(4.5, 15, a)), ra: 4 + E * (34 * out(a / 4.2) + 14 * smooth(5, 16, a)), rb: 9 + E * (11.5 * out(a / 3.2) + 5 * smooth(5, 14, a)), rf: Math.min(44 * E * out(a * 5), Math.max(13, len(sub(eye, b.pos)) * 0.64)) - 52 * smooth(1.3, 5.2, a), // it stops before the one who looks: from inside, fire is only a blank screen
    run: 10 + D * (92 * out(a / 2.3) + 28 * smooth(1.2, 10, a)), tall: 5 + D * (9 * smooth(0, 1.3, a) + 5 * smooth(2.4, 6, a)) * Math.exp(-a / 11), force: smooth(0.02, 0.25, a) * smooth(11.5, 4, a),
  };
}
/** The youngest clouds as plain shapes, for what flies behind and inside them (veil.ts). */
export function veilsOf(blasts: Blast[], eye: Vec3): Veils {
  const v = new Float32Array(VEILS * 12);
  blasts.filter((b) => b.age < 16).slice(-VEILS).forEach((b, i) => {
    const s = shapeOf(b, eye), wet = b.wet ? 0.7 : 1;
    v.set([...b.dir, len(b.pos), s.run, s.tall, s.force, Math.max(s.rf * wet, 0.1), s.yc, s.ra + s.rb * 0.9, s.rb * 1.25, 0.32 * smooth(0, 0.08, b.age) * smooth(16, 11, b.age)], i * 12);
  });
  return v;
}

const smooth = (a: number, b: number, x: number): number => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
