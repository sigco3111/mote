/**
 * Weather within reach: streaks of rain, splashes and rings where they land, puddles that mirror the sky, lightning, and the ash that
 * drifts down after an impact. No drop is remembered: all of them sit on lattices that scroll past the camera, thinned out by how hard
 * it rains on each spot. The grey curtain seen from afar is a volume (volumes.ts).
 */
import { CLOUD_LO, type Frame, R, type Renderer } from '../contracts';
import { Fullscreen, FULLSCREEN_VS, Program, type GL } from '../gl/gl';
import { clamp, cross, dot, len, mad, mul, norm, sub, tangent, type Mat4, type Vec3 } from '../math';
import { HASH_GLSL } from '../sim/noise';
import type { Bolt, SimX } from '../sim/sim';

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp samplerCube; precision highp sampler3D;
`;
/** Strength of the rain (0..1) on the column through direction d. y = height above the sea: the first drops come down as a front. */
const RAIN_GLSL = `
uniform vec4 uCell[4]; uniform vec2 uCellP[4]; uniform int uCells; uniform float uDrizzle;
float rainAt(vec3 d, float y) {
  float k = uDrizzle;
  for (int i = 0; i < uCells; i++) { float r = ${R}.0 * distance(d, uCell[i].xyz) / uCell[i].w; k = max(k, uCellP[i].x * smoothstep(1.0, 0.5, r) * step(uCellP[i].y, y)); }
  return k;
}`;
/** The lattice: instance -> place near the camera. uUp, uX, uZ = local frame at the camera, uBox = period (m), uMid = centre of the box. */
const PLACE_GLSL = `
uniform mat4 uVP; uniform vec3 uEye, uUp, uX, uZ, uBox, uMid, uShift; uniform float uPix, uAlt;
vec3 lattice(vec3 h) { return mod(h * uBox + uShift - uMid + uBox * 0.5, uBox) + uMid - uBox * 0.5; }
vec3 dirAt(vec2 q) { return normalize(uUp * (${R}.0 + uAlt) + uX * q.x + uZ * q.y); }
`;

interface Layer { n: number; box: Vec3; speed: number; lean: number; wide: number; time: number; ahead: number; shift: Vec3 }

export class Weather {
  private pRain: Program;
  private pSplash: Program;
  private pPool: Program;
  private pBolt: Program;
  private pAsh: Program;
  private tri: Fullscreen;
  private none: WebGLVertexArrayObject;
  private boltVao: WebGLVertexArrayObject;
  private boltBuf: WebGLBuffer;
  private segs: number[] = [];
  private known = new Map<Bolt, { born: number; segs: number[] }>();
  private x: Vec3 = [1, 0, 0];
  private z: Vec3 = [0, 0, 1];
  private up: Vec3 = [0, 1, 0];
  private eye: Vec3 | null = null;
  private camV: Vec3 = [0, 0, 0];
  private soak = 0; // s since the ground near the camera was last rained on
  /** Fine drops at arm's length, drops across the clearing, sheets of rain over the valley. */
  private layers: Layer[] = [
    { n: 7000, box: [16, 12, 16], speed: 15, lean: 2.6, wide: 0.0026, time: 0.046, ahead: 0.40, shift: [0, 0, 0] },
    { n: 17000, box: [48, 30, 48], speed: 18, lean: 3.2, wide: 0.0060, time: 0.085, ahead: 0.42, shift: [0, 0, 0] },
    { n: 26000, box: [170, 56, 170], speed: 24, lean: 4.0, wide: 0.0170, time: 0.170, ahead: 0.44, shift: [0, 0, 0] },
  ];
  private ground: Layer[] = [
    { n: 2600, box: [17, 1, 17], speed: 0, lean: 0, wide: 0.13, time: 0.30, ahead: 0.36, shift: [0, 0, 0] },
    { n: 4200, box: [58, 1, 58], speed: 0, lean: 0, wide: 0.27, time: 0.36, ahead: 0.40, shift: [0, 0, 0] },
  ];
  private flakes: Layer = { n: 2200, box: [22, 14, 22], speed: 0.9, lean: 0.8, wide: 0.013, time: 0, ahead: 0.38, shift: [0, 0, 0] };

  constructor(private gl: GL, private r: Renderer, private noise: WebGLTexture) {
    this.tri = new Fullscreen(gl);
    this.none = gl.createVertexArray()!;
    const light = `
/** Light caught by water in the air at p, seen along v: sky all around, sun from behind, lanterns and lightning. */
vec3 caught(vec3 p, vec3 v) {
  float r = length(p), h = r - ${R}.0; vec3 up = p / r; float mu = dot(up, uSun), c = max(dot(v, uSun), 0.0);
  vec3 dim = mix(vec3(1.0), lit_gloom(up), 0.85), sk = 0.5 * (lit_sky(h, mu, 0.0) + lit_sky(h, mu, 1.0)) * dim, L = mix(sk, vec3(dot(sk, vec3(0.3, 0.5, 0.2))), 0.45) + lit_sunE(max(h, 0.0), mu) * lit_far(textureLod(uFar, up, 0.0), h) * lit_cloud(p, uSun) * (0.07 + 1.1 * c * c * c * c * c * c) * dim + uMoonE * 0.25 + 0.004;
  for (int i = 0; i < 6; i++) { if (float(i) >= uLitA.w) break; vec3 l = uLP[i].xyz - p; float x = dot(l, l) / (uLP[i].w * uLP[i].w); if (x < 1.0) L += uLC[i].rgb * (1.0 - x) * (1.0 - x) / (1.0 + 14.0 * x) * 0.22; }
  return L;
}`;
    this.pRain = new Program(gl, `${HEAD}${HASH_GLSL}${RAIN_GLSL}${PLACE_GLSL}
uniform vec3 uFall, uCamV; uniform float uWide, uTime2, uTop, uClose; uniform int uLayer; out vec2 vQ; out vec3 vP; flat out float vA;
void main() {
  vec3 h = hash3(ivec3(gl_InstanceID, uLayer, 7)), g = hash3(ivec3(gl_InstanceID, uLayer, 91)), q = lattice(h), d = dirAt(q.xz); float y = uAlt + q.y, k = rainAt(d, y);
  if (g.x > k || y > uTop) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 p = d * (${R}.0 + y), v = uX * uFall.x + uZ * uFall.z - d * uFall.y * (0.85 + 0.3 * g.y) - uCamV, view = normalize(p - uEye); float dist = distance(p, uEye), px = dist * uPix;
  float w = uWide * (0.7 + 0.7 * g.z), m = px * 0.62, fade = min(1.0, w / m); w = max(w, m); vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  // Seen end on, a streak is a round drop.
  vec3 al = v - view * dot(v, view); float l = length(al); vec3 side = normalize(cross(v, view));
  p += side * (c.x * 2.0 - 1.0) * w - v * uTime2 * (c.y - 0.5) + (l > 1e-3 ? al / l : side) * (c.y * 2.0 - 1.0) * w;
  vQ = c * 2.0 - 1.0; vP = p; vA = fade * smoothstep(uClose, uClose * 2.8, dist) * smoothstep(0.5, 0.38, max(abs(q.x - uMid.x) / uBox.x, abs(q.z - uMid.z) / uBox.z)); gl_Position = uVP * vec4(p, 1.0);
}`, `${HEAD}${r.litGlsl}${light}
in vec2 vQ; in vec3 vP; flat in float vA; out vec4 o; uniform float uBright;
void main() {
  float e = 1.0 - vQ.y * vQ.y, a = (1.0 - vQ.x * vQ.x) * e * e * vA; if (a < 0.006) discard;
  vec3 v = normalize(vP - uCam); o = vec4(applyAir(caught(vP, v) * uBright, vP) * a, a * 0.62);
}`, 'rain streaks');

    this.pSplash = new Program(gl, `${HEAD}${HASH_GLSL}${RAIN_GLSL}${PLACE_GLSL}
uniform samplerCube uSurf; uniform float uTime, uLife2, uSize; uniform int uLayer, uFlat; out vec2 vQ; out vec3 vP; flat out vec4 vK;
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vec3 s = hash3(ivec3(gl_InstanceID, uLayer, 5)); float t = uTime / uLife2 * (0.8 + 0.4 * s.y) + s.x * 17.0; int turn = int(floor(t)); float age = t - float(turn);
  vec3 h = hash3(ivec3(gl_InstanceID, turn, uLayer + 11)), g = hash3(ivec3(gl_InstanceID, turn, uLayer + 23)), q = lattice(vec3(h.x, 0.5, h.y)), d = dirAt(q.xz);
  vec4 f = textureLod(uSurf, d, 0.0); float wet = step(0.02, f.g), y = f.r + max(f.g, 0.0); if (g.x > rainAt(d, y) || f.b > 0.25) return;
  vec3 p = d * (${R}.0 + y + 0.012); float dist = distance(p, uEye), size = uSize * (0.55 + 0.9 * g.y) * mix(1.0, 1.35, wet), px = dist * uPix; if (size < px * 0.8) return;
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1); vQ = c * 2.0 - 1.0; vK = vec4(age, g.z, wet, smoothstep(0.5, 0.40, max(abs(q.x - uMid.x), abs(q.z - uMid.z)) / uBox.x) * smoothstep(0.4, 1.2, dist));
  if (uFlat == 1) { // the ring, lying on the ground
    vec3 a = normalize(cross(d, uX + uZ * 0.37)), b = cross(d, a); float e = 0.0021;
    if (wet < 0.5) { float hx = textureLod(uSurf, d + a * e, 0.0).r - textureLod(uSurf, d - a * e, 0.0).r, hy = textureLod(uSurf, d + b * e, 0.0).r - textureLod(uSurf, d - b * e, 0.0).r; a = normalize(a * (2.0 * e * ${R}.0) + d * hx); b = normalize(b * (2.0 * e * ${R}.0) + d * hy); }
    p += (a * vQ.x + b * vQ.y) * size * mix(0.8, 2.4, wet) + d * 0.015;
  } else { // the crown, facing the viewer
    vec3 x = normalize(cross(p - uEye, d)); p += x * vQ.x * size + d * c.y * size * 1.5; vQ.y = c.y;
  }
  vP = p; gl_Position = uVP * vec4(p, 1.0);
}`, `${HEAD}${HASH_GLSL}${r.litGlsl}${light}
in vec2 vQ; in vec3 vP; flat in vec4 vK; out vec4 o; uniform int uFlat;
void main() {
  float age = vK.x, a = 0.0;
  if (uFlat == 1) { float x = length(vQ), w = mix(0.10, 0.07, vK.z), r = age * (1.0 - w); a = (smoothstep(w, 0.0, abs(x - r)) + 0.5 * vK.z * smoothstep(w, 0.0, abs(x - r * 0.62))) * (1.0 - age) * mix(0.30, 0.55, vK.z); }
  else {
    int id = int(vK.y * 4096.0);
    for (int i = 0; i < 7; i++) { vec3 h = hash3(ivec3(i, id, 3)); float an = (float(i) + h.x) * 0.8976; vec2 v = vec2(cos(an) * (0.75 + 0.5 * h.y), 2.1 + 1.5 * h.z), p = vec2(v.x * age, (v.y * age - 2.9 * age * age) * 0.72); float r = 0.062 * (1.0 - 0.55 * age) * (0.6 + 0.7 * h.y); a = max(a, smoothstep(r, r * 0.35, length((vQ - p) * vec2(1.0, 1.4)))); }
    float wall = 0.12 + 0.55 * age; a = max(a, 0.55 * smoothstep(0.10, 0.0, abs(abs(vQ.x) - wall * (0.8 + 0.5 * vQ.y))) * smoothstep(0.42 * age + 0.12, 0.0, vQ.y) * smoothstep(0.55, 0.15, age)); a *= smoothstep(1.0, 0.7, age);
  }
  a *= vK.w; if (a < 0.012) discard;
  o = vec4(applyAir(caught(vP, normalize(vP - uCam)) * 0.85, vP) * a, a * 0.7);
}`, 'rain splashes');

    this.pPool = new Program(gl, FULLSCREEN_VS, `${HEAD}${HASH_GLSL}${r.litGlsl}${RAIN_GLSL}
in vec2 vUv; out vec4 o; uniform sampler2D uDepth; uniform sampler3D uNoise; uniform mat4 uInv;
/** Slope of the rings that falling drops leave on standing water: staggered grids, one drop per cell and beat. */
vec2 rings(vec2 x, float k) {
  vec2 g = vec2(0.0);
  for (int l = 0; l < 3; l++) {
    vec2 u = x * (2.1 + 0.8 * float(l)) + float(l) * 17.3; ivec2 c = ivec2(floor(u)); float T = uTime * 1.5 + hash3(ivec3(c, l)).x * 9.0, a = fract(T); vec3 h = hash3(ivec3(c, int(T) * 3 + l + 40)); if (h.z > k * 1.2) continue;
    vec2 e = u - vec2(c) - (0.32 + 0.36 * h.xy); float r = length(e), w = r - a * 0.42; g += e / max(r, 1e-3) * sin(w * 52.0) * exp(-abs(w) * 26.0) * (1.0 - a) * smoothstep(0.5, 0.40, r);
  }
  return g;
}
void main() {
  float z = texelFetch(uDepth, ivec2(gl_FragCoord.xy), 0).r; if (z >= 1.0) discard; vec4 q = uInv * vec4(vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0); vec3 P = q.xyz / q.w; float dist = distance(P, uCam); if (dist > 90.0) discard;
  float r = length(P); vec3 d = P / r; float soak = smoothstep(0.83, 0.99, textureLod(uLife, d, 0.0).g); if (soak < 0.02) discard;
  vec4 s = textureLod(uSurf, d, 0.0); float over = r - ${R}.0 - s.r; if (s.g > 0.015 || s.b > 0.08 || abs(over) > 0.10) discard;
  vec3 a = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))), b = cross(d, a); const float e = 0.0034;
  float x0 = textureLod(uSurf, d + a * e, 0.0).r, x1 = textureLod(uSurf, d - a * e, 0.0).r, y0 = textureLod(uSurf, d + b * e, 0.0).r, y1 = textureLod(uSurf, d - b * e, 0.0).r;
  float tilt = length(vec2(x0 - x1, y0 - y1)) / (2.0 * e * ${R}.0), bowl = ((x0 + x1 + y0 + y1) * 0.25 - s.r) * 5.0, flat1 = smoothstep(0.24, 0.05, tilt);
  float n = textureLod(uNoise, P * 0.027, 0.0).g * 0.62 + textureLod(uNoise, P * 0.083, 0.0).g * 0.30 + textureLod(uNoise, P * 0.31, 0.0).a * 0.08 + clamp(bowl, -0.2, 0.25), th = mix(0.80, 0.515, soak * flat1), m = smoothstep(th, th + 0.022, n) * flat1;
  if (m < 0.02) discard;
  vec3 V = normalize(uCam - P); vec2 g = rings(vec2(dot(P, a), dot(P, b)), rainAt(d, 1.0)) * smoothstep(26.0, 6.0, dist) + (textureLod(uNoise, vec3(dot(P, a), dot(P, b), uTime * 0.6) * 0.21, 0.0).ga - 0.5) * 0.05; vec3 N = normalize(d + (a * g.x + b * g.y) * 0.5), rd = reflect(-V, N);
  float h = r - ${R}.0, mu = dot(d, uSun), nv = max(dot(N, V), 0.0), F = 0.02 + 0.98 * pow(1.0 - nv, 5.0), up = clamp(dot(rd, d), 0.0, 1.0), sh = lit_far(textureLod(uFar, d, 0.0), h + 0.2) * lit_cloud(P, uSun);
  vec3 sky = mix(lit_sky(h, mu, 1.0) * 1.25, lit_sky(h, mu, 0.0), up), c = sky * F + lit_sunE(max(h, 0.0), mu) * sh * 3.14159 * min(lit_ggx(max(dot(N, normalize(V + uSun)), 0.0), 0.0009), 900.0) * 0.012 + (lit_sky(h, mu, 0.0) + lit_sunE(max(h, 0.0), mu) * sh * max(mu, 0.0)) * vec3(0.016, 0.014, 0.010);
  for (int i = 0; i < 6; i++) { if (float(i) >= uLitA.w) break; vec3 l = uLP[i].xyz - P; float x = dot(l, l) / (uLP[i].w * uLP[i].w); if (x < 1.0) c += uLC[i].rgb * (1.0 - x) * (1.0 - x) / (1.0 + 14.0 * x) * min(lit_ggx(max(dot(N, normalize(V + normalize(l))), 0.0), 0.004), 40.0) * 0.03; }
  m *= smoothstep(90.0, 45.0, dist) * soak; float al = m * clamp(0.62 + F, 0.0, 1.0); o = vec4(applyAir(c, P) * m, al);
}`, 'puddles');

    this.pBolt = new Program(gl, `${HEAD}
layout(location = 0) in vec4 aA; layout(location = 1) in vec4 aB; layout(location = 2) in vec2 aC; uniform mat4 uVP; uniform vec3 uEye; uniform float uPix, uNow; out vec2 vQ; flat out float vI;
void main() {
  float t = uNow - aC.y; vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1); vQ = c * 2.0 - 1.0;
  // Three strokes down the same channel, each weaker.
  vI = aC.x * (exp(-t * 26.0) + (t > 0.11 ? 0.75 * exp((0.11 - t) * 24.0) : 0.0) + (t > 0.24 ? 0.5 * exp((0.24 - t) * 13.0) : 0.0)); if (t < 0.0 || t > 0.7) { gl_Position = vec4(2.0); return; }
  vec3 p = mix(aA.xyz, aB.xyz, c.y), al = normalize(aB.xyz - aA.xyz), s = normalize(cross(al, p - uEye)); float w = max(mix(aA.w, aB.w, c.y), distance(p, uEye) * uPix * 0.9) * 12.0;
  vI *= smoothstep(${R + CLOUD_LO + 22}.0, ${R + CLOUD_LO}.0, length(p)); gl_Position = uVP * vec4(p + s * vQ.x * w + al * vQ.y * w * 0.06, 1.0);
}`, `${HEAD}
in vec2 vQ; flat in float vI; out vec4 o;
void main() { float x = abs(vQ.x), core = smoothstep(0.13, 0.05, x), halo = pow(1.0 - x, 3.0); o = vec4(vec3(0.80, 0.88, 1.0) * core * 150.0 * vI + vec3(0.42, 0.50, 1.0) * halo * 3.2 * vI, 1.0); }`, 'lightning');
    this.boltVao = gl.createVertexArray()!; this.boltBuf = gl.createBuffer()!;
    gl.bindVertexArray(this.boltVao); gl.bindBuffer(gl.ARRAY_BUFFER, this.boltBuf);
    for (const [i, size, at] of [[0, 4, 0], [1, 4, 16], [2, 2, 32]]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, 40, at); gl.vertexAttribDivisor(i, 1); }
    gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);

    this.pAsh = new Program(gl, `${HEAD}${HASH_GLSL}${PLACE_GLSL}
uniform samplerCube uSurf; uniform float uTime, uAmount, uGlow, uSize; out vec2 vQ; out vec3 vP; flat out vec3 vK;
void main() {
  vec3 h = hash3(ivec3(gl_InstanceID, 3, 7)), g = hash3(ivec3(gl_InstanceID, 3, 91)); gl_Position = vec4(2.0, 2.0, 2.0, 1.0); if (g.x > uAmount) return;
  vec3 q = lattice(h) + vec3(sin(uTime * (0.7 + g.y) + h.x * 40.0), 0.35 * sin(uTime * (1.1 + g.z) + h.z * 40.0), cos(uTime * (0.6 + g.z) + h.y * 40.0)) * 0.55, d = dirAt(q.xz), p = d * (${R}.0 + uAlt + q.y); vec4 f = textureLod(uSurf, d, 0.0); if (length(p) < ${R}.0 + f.r + max(f.g, 0.0) + 0.04) return;
  float a = h.x * 6.28 + uTime * (g.y - 0.5) * 5.0, turn = cos(uTime * (1.5 + 3.0 * g.z) + h.y * 30.0), dist = distance(p, uEye), w = uSize * (0.35 + 1.5 * g.y * g.y), m = dist * uPix * 0.7, fade = min(1.0, w * w / (m * m)); w = max(w, m);
  vec3 view = normalize(p - uEye), x = normalize(cross(view, d)), y = cross(x, view); vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vQ = c; c = vec2(c.x * cos(a) - c.y * sin(a), (c.x * sin(a) + c.y * cos(a)) * mix(0.25, 1.0, abs(turn))) * w; p += x * c.x + y * c.y;
  float hot = step(g.z, uGlow); vP = p; vK = vec3(fade * smoothstep(0.3, 1.2, dist) * smoothstep(0.5, 0.40, max(abs(q.x - uMid.x), abs(q.z - uMid.z)) / uBox.x), h.z * 40.0, hot * (0.5 + 0.5 * sin(uTime * 6.0 + h.x * 90.0))); gl_Position = uVP * vec4(p, 1.0);
}`, `${HEAD}${r.litGlsl}
in vec2 vQ; in vec3 vP; flat in vec3 vK; out vec4 o; uniform sampler3D uNoise;
void main() {
  float n = textureLod(uNoise, vec3(vQ * 0.09, vK.y * 0.11), 0.0).r, a = smoothstep(0.0, 0.25, 1.0 - dot(vQ, vQ) - (0.62 - n) * 1.4) * vK.x; if (a < 0.01) discard;
  vec3 c = litSurface(vP, normalize(uCam - vP), vec3(0.23, 0.21, 0.195) * (0.5 + n), 1.0, 0.5, 1.0) + vec3(9.0, 2.6, 0.45) * vK.z; o = vec4(applyAir(c, vP) * a, a * 0.9);
}`, 'ash');
  }

  /** A branching channel, bent again and again at its middle. */
  private branch(a: Vec3, b: Vec3, depth: number, wide: number, bright: number, born: number, forks: number): void {
    let pts: Vec3[] = [a, b];
    for (let k = 0; k < depth; k++) {
      const out: Vec3[] = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1], q = pts[i], l = len(sub(q, p)) * 0.17, t = norm(tangent([Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5], norm(sub(q, p))));
        out.push(mad([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2], t, l * (0.4 + Math.random())), q);
      }
      pts = out;
    }
    const n = pts.length - 1;
    for (let i = 0; i < n; i++) { const w = (x: number): number => wide * (forks ? 1 : 1 - 0.8 * x); this.segs.push(...pts[i], w(i / n), ...pts[i + 1], w((i + 1) / n), bright * (forks ? 1 : 1 - 0.7 * (i / n)), born); }
    for (let i = 0; i < forks; i++) {
      const k = Math.floor(n * (0.12 + 0.62 * Math.random())), p = pts[k], down = norm(sub(b, a)), side = norm(tangent([Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5], down)), l = len(sub(b, p)) * (0.25 + 0.4 * Math.random());
      this.branch(p, mad(mad(p, down, l * 0.8), side, l * 0.7), depth - 1, wide * 0.5, bright * 0.45, born, 0);
    }
  }

  update(f: Frame, s: SimX): void {
    const eye = f.cam.pos, up = norm(eye), dt = Math.max(f.dt, 1e-4), was = this.eye ?? eye, step = sub(eye, was);
    // Carry the frame along the sphere, so that nothing turns or jumps while the camera travels.
    this.x = norm(tangent(this.x, up)); if (!(len(this.x) > 0.5)) this.x = norm(tangent([0.3, 0.2, 0.9], up));
    this.z = cross(this.x, up); this.up = up; this.eye = [...eye];
    const jump = len(step) > 25, dx = dot(step, this.x), dz = dot(step, this.z), dy = len(eye) - len(was), v = jump || f.dt <= 0 ? ([0, 0, 0] as Vec3) : mul(step, 1 / dt), l = len(v);
    this.camV = mul(v, l > 30 ? 30 / l : 1);
    const w = cross(s.wind, up), wx = dot(w, this.x), wz = dot(w, this.z);
    for (const y of [...this.layers, ...this.ground, this.flakes]) {
      const q = y.shift; q[0] += wx * y.lean * f.dt - dx; q[1] -= y.speed * f.dt + dy; q[2] += wz * y.lean * f.dt - dz;
      for (let i = 0; i < 3; i++) q[i] -= Math.floor(q[i] / y.box[i]) * y.box[i];
    }
    const near = s.drizzle > 2e-5 || s.cells.some((c) => c.power > 0.02 && R * len(sub(c.dir, up)) < c.radius + 95);
    this.soak = near ? 0 : this.soak + f.dt;
    // Lightning: build each new channel once, light the ground and the inside of the cloud.
    for (const b of s.bolts) {
      if (!this.known.has(b)) { this.segs = []; this.branch(b.from, b.to, 5, 0.085, 1, f.time - b.age, 5); this.known.set(b, { born: f.time - b.age, segs: this.segs }); }
      const t = b.age, k = Math.exp(-t * 26) + (t > 0.11 ? 0.75 * Math.exp((0.11 - t) * 24) : 0) + (t > 0.24 ? 0.5 * Math.exp((0.24 - t) * 13) : 0);
      if (k > 0.02) { f.lights.push({ pos: mad(b.to, norm(b.to), 9), color: mul([0.72, 0.82, 1], 26 * k), radius: 210 }); f.lights.push({ pos: mul(norm(b.from), R + CLOUD_LO + 10), color: mul([0.66, 0.78, 1], 60 * k), radius: 120 }); }
    }
    for (const [b, k] of this.known) if (f.time - k.born > 1 || f.time < k.born) this.known.delete(b);
  }

  private frame(p: Program, f: Frame, vp: Mat4, y: Layer, mid: Vec3): void {
    const gl = this.gl, c = f.cam;
    p.use(); this.r.bindLit(p, f);
    p.v3('uEye', c.pos).v3('uUp', this.up).v3('uX', this.x).v3('uZ', this.z).v3('uBox', y.box).v3('uMid', mid).v3('uShift', y.shift).f('uPix', (2 * Math.tan(c.fovY / 2)) / f.height).f('uAlt', len(c.pos) - R);
    gl.uniformMatrix4fv(gl.getUniformLocation(p.prog, 'uVP'), false, vp);
  }
  private cells(p: Program, s: SimX): void {
    const list = s.cells.slice(0, 4);
    p.i('uCells', list.length).f('uDrizzle', clamp(s.drizzle / 0.0009, 0, 1) * 0.42);
    list.forEach((c, i) => p.f(`uCell[${i}]`, c.dir[0], c.dir[1], c.dir[2], c.radius).f(`uCellP[${i}]`, Math.min(1, c.power * 1.5), CLOUD_LO * (1 - c.age / 0.26)));
  }
  /** Raining, or something left of it, near enough to draw? */
  get wet(): boolean { return this.soak < 40; }
  get raining(): boolean { return this.soak === 0; }

  /** Puddles lie on the ground, so they come before everything that floats above it. */
  pools(f: Frame, s: SimX, inv: Mat4, depth: WebGLTexture): void {
    if (!this.wet || len(f.cam.pos) - R > 130) return;
    const gl = this.gl, p = this.pPool.use();
    this.r.bindLit(p, f); this.cells(p, s);
    p.tex('uDepth', 0, depth).tex('uNoise', 1, this.noise, gl.TEXTURE_3D);
    gl.uniformMatrix4fv(gl.getUniformLocation(p.prog, 'uInv'), false, inv);
    gl.disable(gl.DEPTH_TEST); this.tri.draw(); gl.enable(gl.DEPTH_TEST);
  }

  /** Draw each shader once without a visible drop: the first draw is the slow one. Returns false when all have been seen. */
  rehearse(step: number, f: Frame, s: SimX, vp: Mat4, inv: Mat4, depth: WebGLTexture): boolean {
    const gl = this.gl, dry = { ...s, cells: [], drizzle: 0 } as unknown as SimX, L = this.layers[0];
    gl.bindVertexArray(this.none);
    if (step === 0) { this.frame(this.pRain, f, vp, L, [0, 0, 0]); this.cells(this.pRain, dry); }
    else if (step === 1) { this.frame(this.pSplash, f, vp, this.ground[0], [0, 0, 0]); this.cells(this.pSplash, dry); }
    else if (step === 2) { this.frame(this.pAsh, f, vp, this.flakes, [0, 0, 0]); this.pAsh.tex('uNoise', 0, this.noise, gl.TEXTURE_3D).f('uAmount', 0); }
    else if (step === 3) { const wet = this.soak; this.soak = 0; this.pools(f, dry, inv, depth); this.soak = wet; }
    else if (step === 4) { gl.bindVertexArray(this.boltVao); gl.bindBuffer(gl.ARRAY_BUFFER, this.boltBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(10), gl.STREAM_DRAW); this.pBolt.use().m4('uVP', vp).f('uNow', 1e6); gl.bindBuffer(gl.ARRAY_BUFFER, null); }
    if (step !== 3 && step < 5) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);
    gl.bindVertexArray(null);
    return step < 5;
  }

  draw(f: Frame, s: SimX, vp: Mat4): void {
    const gl = this.gl, c = f.cam, alt = len(c.pos) - R, q = f.quality === 'high' ? 1 : f.quality === 'medium' ? 0.6 : 0.35, look: Vec3 = [dot(c.fwd, this.x), dot(c.fwd, this.up), dot(c.fwd, this.z)];
    const mid = (y: Layer): Vec3 => [look[0] * y.box[0] * y.ahead, look[1] * y.box[1] * y.ahead, look[2] * y.box[2] * y.ahead];
    gl.disable(gl.CULL_FACE); gl.bindVertexArray(this.none);
    // Fast thin things must not be averaged away by the temporal filter: where they are, history is not trusted.
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ZERO);
    if (this.raining && alt < 260) {
      for (const [i, y] of this.ground.entries()) for (const flat of i ? [0] : [1, 0]) {
        if (alt > (i ? 45 : 14)) continue;
        const m = mid(y); m[1] = 0; this.frame(this.pSplash, f, vp, y, m); this.cells(this.pSplash, s);
        this.pSplash.f('uLife2', y.time).f('uSize', y.wide).i('uLayer', i).i('uFlat', flat).f('uTime', f.time % 1000);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Math.floor(y.n * q));
      }
      gl.bindVertexArray(this.none);
      for (const [i, y] of this.layers.entries()) {
        const m = mid(y); if (i === 2) m[1] = y.box[1] / 2 - 3 - alt; // the sheets fill the space between ground and cloud
        this.frame(this.pRain, f, vp, y, m); this.cells(this.pRain, s);
        const w = cross(s.wind, this.up);
        this.pRain.f('uFall', dot(w, this.x) * y.lean, y.speed, dot(w, this.z) * y.lean).v3('uCamV', this.camV).f('uWide', y.wide).f('uTime2', y.time).f('uTop', CLOUD_LO + 5).f('uClose', [1, 3.6, 13][i]).i('uLayer', i).f('uBright', [1.1, 0.95, 0.80][i]);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Math.floor(y.n * q));
      }
    }
    const ash = clamp((s.dust - 0.10) / 0.45, 0, 1);
    if (ash > 0 && alt < 60 && !this.underRain(s)) {
      this.frame(this.pAsh, f, vp, this.flakes, mid(this.flakes));
      const young = s.impacts.reduce((a, m) => Math.min(a, m.age), 99);
      this.pAsh.tex('uNoise', 0, this.noise, gl.TEXTURE_3D).f('uAmount', ash).f('uGlow', 0.16 * clamp(1 - young / 26, 0, 1)).f('uSize', this.flakes.wide).f('uTime', f.time % 1000);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Math.floor(this.flakes.n * q));
    }
    if (this.known.size) {
      const data = new Float32Array([...this.known.values()].flatMap((k) => k.segs)), p = this.pBolt.use();
      gl.bindVertexArray(this.boltVao); gl.bindBuffer(gl.ARRAY_BUFFER, this.boltBuf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
      p.v3('uEye', c.pos).f('uPix', (2 * Math.tan(c.fovY / 2)) / f.height).f('uNow', f.time); gl.uniformMatrix4fv(gl.getUniformLocation(p.prog, 'uVP'), false, vp);
      gl.blendEquationSeparate(gl.MAX, gl.FUNC_ADD);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, data.length / 10);
      gl.blendEquation(gl.FUNC_ADD); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    }
    gl.bindVertexArray(null);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** Rain washes the flakes out of the air. */
  private underRain(s: SimX): boolean { return s.cells.some((c) => c.power > 0.5 && R * len(sub(c.dir, this.up)) < c.radius * 0.7); }
}
