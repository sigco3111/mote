/**
 * Black sky, downpour, lightning exactly where the hand points; afterwards a rainbow.
 *   bolts    forked channels built on the CPU at the moment they strike, drawn as ribbons that never get thinner than a pixel
 *   sky      ray-marched: a dark wheel of cloud with the flashes inside it, grey shafts of rain below, the light taken from everything under it
 *   wet      the bolt mirrored in puddles, in wet ground and on the sea; a ring of light that runs out from every strike
 *   drops    streaks, splashes and the puddles themselves come from the rain cell this storm keeps in the simulation (src/fx/weather.ts)
 *   bow      a full half circle opposite the sun
 */
import { type Drawable, type Frame, type Omen, R } from '../contracts';
import { BALL, CLOD, DISC, DROP, DUST, EMBER, FLASH, RING, SMOKE, SPARK, SPRAY, STEAM } from '../fx/particles';
import { FULLSCREEN_VS, Fullscreen, Program } from '../gl/gl';
import { add, clamp, cross, dot, invert, len, mad, mix3, mul, norm, rotate, sub, tangent, type Mat4, type Vec3 } from '../math';
import type { SimX } from '../sim/sim';
import { arc, away, type Kit, type MakePower, rnd, scaleAt, smooth } from './kit';
import { prime } from './prime';
import { KEY, WHIRL } from './twister';

const CLOUD = 60; // m above the sea where bolts come from
const WET = 12, GONE = 30; // s after the release: rain stops, all is over
const MOST = 2, JOINTS = 24, SLOTS = 8;

interface Cell {
  dir: Vec3; goal: Vec3; age: number; held: boolean; free: number; size: number; seed: number; n: number; next: number;
  gloom: number; rain: number; wheel: number; glow: Array<{ dir: Vec3; k: number; s?: Strike }>; // s = the strike that lights it
}
interface Strike { at: Vec3; age: number; life: number; beats: number[]; power: number; slot: number; count: number; line: number[]; wet: boolean; big: boolean; heat: number; size: number }

const wander = (k: number): Vec3 => [rnd(-k, k), rnd(-k, k), rnd(-k, k)];

// ---- Shape of a bolt ------------------------------------------------------------------------------------------------------------------------
/** A jagged channel from a to b: every level halves the pieces and the kinks. */
function channel(a: Vec3, b: Vec3, rough: number, levels: number): Vec3[] {
  let pts = [a, b], amp = len(sub(b, a)) * rough;
  for (let l = 0; l < levels; l++) {
    const q: Vec3[] = [pts[0]];
    for (let i = 1; i < pts.length; i++) q.push(add(mix3(pts[i - 1], pts[i], rnd(0.4, 0.6)), wander(amp)), pts[i]);
    pts = q; amp *= 0.54;
  }
  return pts;
}
/** Collects the ribbons of one strike in a buffer that all of them share: no garbage at the very moment everything has to run smoothly. */
class Shape {
  private static readonly room = new Float32Array(12 * 6 * 4096);
  private n = 0;
  get data(): Float32Array { return Shape.room.subarray(0, this.n); }
  private put(p: Vec3, s: number, t: Vec3, r: number, l: number, u: number, soft: number): void {
    const a = Shape.room, n = this.n;
    a[n] = p[0]; a[n + 1] = p[1]; a[n + 2] = p[2]; a[n + 3] = s; a[n + 4] = t[0]; a[n + 5] = t[1]; a[n + 6] = t[2]; a[n + 7] = r; a[n + 8] = l; a[n + 9] = u; a[n + 10] = soft; a[n + 11] = 0;
    this.n = n + 12;
  }
  /** Ribbon along pts; r and light run from the first to the last value. soft = the wide glow around it. rise = share of its length over which it comes out of nothing. */
  ribbon(pts: Vec3[], r0: number, r1: number, l0: number, l1: number, soft: number, rise = 0): void {
    const m = pts.length - 1, along = (i: number): Vec3 => norm(sub(pts[Math.min(m, i + 1)], pts[Math.max(0, i - 1)]));
    if (this.n + m * 72 > Shape.room.length) return;
    let ta = along(0);
    for (let i = 0; i < m; i++) {
      const p = pts[i], q = pts[i + 1], tb = along(i + 1), u = i / m, v = (i + 1) / m, ga = rise ? smooth(rise * 0.25, rise, u) : 1, gb = rise ? smooth(rise * 0.25, rise, v) : 1, ra = (r0 + (r1 - r0) * u) * (0.4 + 0.6 * ga), rb = (r0 + (r1 - r0) * v) * (0.4 + 0.6 * gb), la = (l0 + (l1 - l0) * u) * ga, lb = (l0 + (l1 - l0) * v) * gb;
      this.put(p, -1, ta, ra, la, u, soft); this.put(p, 1, ta, ra, la, u, soft); this.put(q, -1, tb, rb, lb, v, soft);
      this.put(q, -1, tb, rb, lb, v, soft); this.put(p, 1, ta, ra, la, u, soft); this.put(q, 1, tb, rb, lb, v, soft);
      ta = tb;
    }
  }
  /** Trunk with side branches that thin out and die in the air. rise: see ribbon(). Returns the trunk. */
  tree(a: Vec3, b: Vec3, power: number, branches: number, down: Vec3, rise = 0): Vec3[] {
    const L = len(sub(b, a)), pts = channel(a, b, 0.115, 6), wide = 0.34 * Math.sqrt(power);
    this.ribbon(pts, wide * 0.8, wide, 0.75, 1, 0, rise);
    const coarse = pts.filter((_, i) => i % 8 === 0);
    this.ribbon(pts.filter((_, i) => i % 2 === 0), 1.0 * Math.sqrt(power), 1.1 * Math.sqrt(power), 0.5, 0.6, 1, rise); this.ribbon(coarse, 6.5 * Math.sqrt(power), 5.0 * Math.sqrt(power), 0.05, 0.062, 1, rise);
    for (let k = 0; k < branches; k++) {
      const u = 0.10 + rise * 0.6 + (0.72 - rise * 0.6) * ((k + Math.random()) / branches), i = Math.floor(u * (pts.length - 1)), l = L * rnd(0.16, 0.46) * (1.1 - u * 0.6);
      const way = norm(add(mul(down, rnd(0.35, 0.95)), wander(0.95))), tip = mad(pts[i], way, l), q = channel(pts[i], tip, 0.16, 4);
      this.ribbon(q, wide * 0.42, wide * 0.10, 0.62, 0.10, 0); this.ribbon(q.filter((_, j) => j % 2 === 0), 0.85, 0.3, 0.30, 0.0, 1);
      for (let j = 0, m = Math.random() < 0.7 ? 2 : 1; j < m; j++) { const s = Math.floor(rnd(0.25, 0.8) * (q.length - 1)), e = mad(q[s], norm(add(mul(way, 0.7), wander(1))), l * rnd(0.25, 0.5)); this.ribbon(channel(q[s], e, 0.18, 3), wide * 0.22, wide * 0.06, 0.36, 0.04, 0); }
    }
    return pts;
  }
}
const BOLT_VS = `#version 300 es
precision highp float; layout(location=0) in vec4 aP; layout(location=1) in vec4 aT; layout(location=2) in vec4 aL; uniform mat4 uVP; uniform vec3 uEye; uniform float uPix; out vec3 vP; out vec4 vL; out float vS;
void main() {
  vec3 v = normalize(aP.xyz - uEye), s = cross(aT.xyz, v); s /= max(length(s), 0.15); float m = distance(aP.xyz, uEye) * uPix * 1.15, w = aT.w, dim = 1.0;
  if (aL.z < 0.5 && w < m) { dim = 0.35 + 0.65 * w / m; w = m; }
  vP = aP.xyz + s * aP.w * w; vS = aP.w; vL = vec4(aL.x * dim, aL.y, aL.z, w); gl_Position = uVP * vec4(vP, 1.0);
}`;
const BOLT_FS = `#version 300 es
precision highp float; in vec3 vP; in vec4 vL; in float vS; uniform float uI; uniform sampler2D uDepth; uniform mat4 uInv; uniform vec2 uRes; uniform vec3 uEye; out vec4 o;
void main() {
  float k = vL.x * uI, x2 = vS * vS;
  if (vL.z < 0.5) { float c = (1.0 - x2) * (1.0 - x2); o = vec4(mix(vec3(0.45, 0.60, 1.0), vec3(1.0, 0.97, 0.95), c) * (0.15 + c) * k * 95.0, min(1.0, c * k * 4.0)); return; }
  vec2 uv = gl_FragCoord.xy / uRes; float z = texture(uDepth, uv).r, room = 1.0; if (z < 1.0) { vec4 q = uInv * vec4(uv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0); room = clamp((distance(q.xyz / q.w, uEye) - distance(vP, uEye)) / (vL.w * 0.7) + 0.35, 0.0, 1.0); }
  float g = exp(-x2 * 4.0) * (1.0 - x2) * (1.0 - x2); o = vec4(vec3(0.26, 0.38, 1.0) * g * k * 2.4 * room, min(0.35, g * k * 0.3) * room); // close to the line white, far out blue: one broad band looks like a neon tube at night
}`;

// ---- Sky ------------------------------------------------------------------------------------------------------------------------------------
const SKY = `
uniform vec3 uUp, uTx, uTz; uniform float uT, uSize, uHigh, uWide; uniform vec4 uS; /* wheel, rain, gloom, bounding radius */ uniform vec4 uGlow[4]; uniform vec2 uLean;
const float TAU = 6.2831853, R0 = ${R}.0, LOW = 45.0, TOP = 76.0;
${WHIRL} ${KEY}
float wheel(vec3 q, bool fine, out float k) { return thin(whirl(q.xz, q.y - LOW, uWide, TOP - LOW, uT * 0.030, 0.12 + 0.88 * uHigh, fine, k), uS.x); }
/** Curtains of rain, leaning with the wind. */
float shafts(vec3 q) {
  float rho = length(q.xz) * 74.0 / (0.80 * uWide); if (rho > 74.0) return 0.0; q.xz += uLean * q.y;
  vec4 n = textureLod(uNoise, vec3(q.x * 0.0085, q.y * 0.0016 + uT * 0.02, q.z * 0.0085) + uSeed, 0.0), m = textureLod(uNoise, vec3(q.x * 0.042, q.y * 0.0035 + uT * 0.16, q.z * 0.042), 0.0);
  return (0.45 + 1.5 * smoothstep(0.42, 0.70, n.g * 0.75 + n.r * 0.25)) * (0.30 + 1.3 * smoothstep(0.36, 0.68, m.g)) * smoothstep(74.0, 48.0, rho + (n.r - 0.5) * 40.0) * uS.y;
}
void main() {
  vec3 d; float far; ray(d, far); o = vec4(0.0); vec3 col = vec3(0.0); float T = 1.0, mt = 0.0, mw = 0.0, h0 = length(uCam);
  // Light taken away from whatever stands under the storm; the open sky beyond it only a little.
  float gloom; { vec3 p = uCam + d * min(far, 400.0); float r = R0 * acos(clamp(dot(normalize(p), uUp), -1.0, 1.0)); float in1 = smoothstep(120.0 * uSize, 45.0 * uSize, r) * smoothstep(110.0, 40.0, length(p) - R0); float inEye = smoothstep(130.0 * uSize, 60.0 * uSize, R0 * acos(clamp(dot(uCam / h0, uUp), -1.0, 1.0))) * smoothstep(70.0, 40.0, h0 - R0); gloom = far > 1e4 ? 0.60 * inEye : 0.36 * in1; }
  float flash = 0.0; for (int i = 0; i < 4; i++) flash += uGlow[i].z;
  gloom *= uS.z * (1.0 - 0.5 * clamp(flash, 0.0, 1.0));
  vec3 mid = uUp * (R0 + 36.0), w = uCam - mid; float b = dot(w, d), c = dot(w, w) - uS.w * uS.w, h = b * b - c;
  if (h > 0.0) {
    h = sqrt(h); float t = max(0.0, -b - h), t1 = min(far, -b + h);
    vec3 K, sun, sky; key(uUp, 60.0, K, sun, sky); vec3 S = vec3(dot(K, uTx), dot(K, uUp), dot(K, uTz)); float lum = dot(sky, vec3(0.3, 0.5, 0.2)); sky = mix(sky, vec3(lum) * vec3(0.90, 1.0, 1.08), 0.6);
    float mu = dot(d, K), ph = 0.55 + 0.9 * pow(max(mu, 0.0), 6.0), len1 = t1 - t, jit = grain(), night = smoothstep(0.02, -0.14, dot(uUp, uSun));
    if (len1 > 0.0) {
      // Rain first: long even steps below the cloud.
      const int N = 22; float dt = min(len1, 230.0 * uSize) / float(N); vec3 rc = (sky * 0.13 + sun * 0.022 * ph) * vec3(0.82, 0.97, 1.12);
      float thick = 0.050 * mix(1.0, 0.28, smoothstep(0.22, 0.58, dot(d, uCam / h0)) * (1.0 - uHigh));
      for (int i = 0; i < N && uS.y > 0.01 && T > 0.03; i++) {
        float tt = t + (float(i) + jit) * dt; vec3 p = uCam + d * tt; float l = length(p); vec3 dir = p / l, q = vec3(dot(dir, uTx) * R0, l - R0, dot(dir, uTz) * R0); if (q.y > LOW + 6.0 || q.y < -2.0) continue;
        // Thin nearby and overhead, where the turning cloud should be seen; a wall in the distance.
        float g = shafts(q) * smoothstep(3.0, 12.0, tt) * mix(0.14, 1.0, smoothstep(22.0, 95.0, tt)) * (1.0 - 0.8 * uHigh); if (g < 0.004) continue; float k = 1.0 - exp(-g * thick * dt); vec3 L = rc * (0.55 + 0.45 * smoothstep(0.0, LOW, q.y));
        for (int j = 0; j < 4; j++) { vec2 z = q.xz - uGlow[j].xy; L += vec3(0.60, 0.74, 1.0) * uGlow[j].z * 0.30 * exp(-dot(z, z) / 300.0); }
        col += T * k * L; T *= 1.0 - k; mt += tt * k * T; mw += k * T;
      }
      // The slab of cloud: only where the ray crosses it.
      float lo = R0 + LOW - 11.0, hi = R0 + LOW + 1.22 * (TOP - LOW), B = dot(uCam, d), C0 = h0 * h0, qh = B * B - C0 + hi * hi, ql = B * B - C0 + lo * lo;
      if (qh > 0.0 && uS.x > 0.01) {
        qh = sqrt(qh); float a0 = max(t, -B - qh), a1 = min(t1, -B + qh);
        if (ql > 0.0) { ql = sqrt(ql); float in0 = -B - ql, in1 = -B + ql; if (h0 < lo) a0 = max(a0, in1); else if (in0 > 0.0) a1 = min(a1, in0); }
        const int M = 34; float du = clamp((a1 - a0) / float(M), 0.0, 7.0), u = a0 + jit * du;
        for (int i = 0; i < M && u < a1 && T > 0.02; i++, u += du) {
          vec3 p = uCam + d * u; float l = length(p); vec3 dir = p / l, q = vec3(dot(dir, uTx) * R0, l - R0, dot(dir, uTz) * R0); float k, g = wheel(q, true, k); if (g < 0.004) continue;
          float k2; vec3 S2 = normalize(vec3(S.x, clamp(S.y, 0.2, mix(1.0, 0.42, uHigh)), S.z)); float g2 = wheel(q + S2 * mix(5.0, 7.0, uHigh), true, k2), g3 = wheel(q + S2 * mix(15.0, 21.0, uHigh), uHigh > 0.5, k2), ls = exp(-g2 * mix(1.4, 2.4, uHigh) - g3 * mix(1.3, 1.7, uHigh) - (1.0 - k) * 2.2 * max(S.y, 0.1)) * mix(1.0, 1.5, uHigh), kk = 1.0 - exp(-g * 0.26 * du);
          vec3 L = mix(vec3(0.60, 0.62, 0.66), vec3(0.46, 0.49, 0.55), uHigh) * (sun * ls * ph * (0.25 + 0.75 * k) + sky * (0.030 + 0.60 * k * k + (0.09 + 0.55 * night) * (1.0 - g) + 0.12 * night));
          for (int j = 0; j < 4; j++) { vec2 z = q.xz - uGlow[j].xy; float z2 = dot(z, z) / (uSize * uSize); L += vec3(0.62, 0.72, 1.0) * uGlow[j].z * (1.9 * exp(-z2 / 70.0) + 0.30 * exp(-z2 / 700.0)) * (0.35 + 0.85 * (1.0 - g)) * (1.0 + 7.0 * uHigh); }
          col += T * kk * L; T *= 1.0 - kk; mt += u * kk * T; mw += kk * T;
        }
      }
    }
  }
  float al = 1.0 - T; if (al > 0.003) { vec3 at = uCam + d * (mw > 0.0 ? mt / mw : min(far, 200.0)), haze = applyAir(vec3(0.0), at); float dull = uS.z * 0.85; col = (applyAir(col / al, at) - haze * dull + vec3(dot(haze, vec3(0.3, 0.5, 0.2))) * vec3(0.30, 0.34, 0.38) * dull) * al; }
  al = 1.0 - T * (1.0 - gloom); if (al < 0.003) discard; o = vec4(col, al);
}`;

// ---- Wet ground -----------------------------------------------------------------------------------------------------------------------------
const PRE = `#version 300 es
precision highp float; precision highp int; precision highp samplerCube; precision highp sampler3D;`;
const WET_FS = (lit: string): string => `${PRE} ${lit}
in vec2 vUv; out vec4 o; uniform sampler2D uDepth; uniform sampler3D uNoise; uniform mat4 uInv; uniform float uWet, uCellR; uniform vec3 uCell; uniform vec4 uRing[4]; uniform vec4 uJoint[${JOINTS}]; uniform int uJoints;
void main() {
  float z = texelFetch(uDepth, ivec2(gl_FragCoord.xy), 0).r; o = vec4(0.0); if (z >= 1.0) discard;
  vec4 h = uInv * vec4(vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0); vec3 p = h.xyz / h.w, V = p - uCam; float dist = length(V); if (dist > 260.0) discard; V /= dist;
  float r = length(p); vec3 d = p / r, add = vec3(0.0); vec4 s = textureLod(uSurf, d, 0.0); float above = r - ${R}.0 - s.r - max(s.g, 0.0), low = smoothstep(1.6, 0.1, above), here = uWet * smoothstep(1.0, 0.7, ${R}.0 * acos(clamp(dot(d, uCell), -1.0, 1.0)) / uCellR);
  for (int i = 0; i < 4; i++) { float a = uRing[i].w; if (a < 0.0 || a > 1.0) continue; float q = distance(p, uRing[i].xyz), w = q - 4.0 - 66.0 * a * (1.0 - 0.35 * a), n = textureLod(uNoise, p * 0.11, 0.0).r; w += (n - 0.5) * 3.0; add += vec3(0.30, 0.50, 1.0) * (exp(-w * w / (0.5 + 5.0 * a)) * 1.3 + 0.10 * exp(-max(-w, 0.0) / 4.0) * step(w, 0.0)) * exp(-a * 5.5) * (0.30 + 0.70 * low) * (0.4 + 1.1 * n); }
  // The bolt in the mirror: sharp in puddles, a long smear on everything else that is wet. The puddles lie where src/fx/weather.ts puts them.
  if (uJoints > 1 && low > 0.0) {
    vec3 t1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))), t2 = cross(d, t1); const float e = 0.0034; float sea = step(0.03, s.g);
    float x0 = textureLod(uSurf, d + t1 * e, 0.0).r, x1 = textureLod(uSurf, d - t1 * e, 0.0).r, y0 = textureLod(uSurf, d + t2 * e, 0.0).r, y1 = textureLod(uSurf, d - t2 * e, 0.0).r;
    vec2 g = vec2(x0 - x1, y0 - y1) / (2.0 * e * ${R}.0); float soak = smoothstep(0.83, 0.99, textureLod(uLife, d, 0.0).g), flat1 = smoothstep(0.24, 0.05, length(g)), bowl = clamp(((x0 + x1 + y0 + y1) * 0.25 - s.r) * 5.0, -0.2, 0.25);
    float pn = textureLod(uNoise, p * 0.027, 0.0).g * 0.62 + textureLod(uNoise, p * 0.083, 0.0).g * 0.30 + textureLod(uNoise, p * 0.31, 0.0).a * 0.08 + bowl, th = mix(0.80, 0.515, soak * flat1), pud = smoothstep(th, th + 0.022, pn) * flat1 * step(0.02, soak) * (1.0 - sea);
    vec2 rg = (textureLod(uNoise, vec3(dot(p, t1), dot(p, t2), uTime * 0.6) * 0.34, 0.0).ga - 0.5) * 0.10; float near1 = smoothstep(70.0, 8.0, dist); rg += (textureLod(uNoise, vec3(dot(p, t1), dot(p, t2), uTime * 0.9) * 1.3, 0.0).ag - 0.5) * 0.055 * near1;
    vec3 n = normalize((sea > 0.5 ? d : mix(normalize(d - t1 * g.x - t2 * g.y), d, pud)) + (t1 * rg.x + t2 * rg.y) * (1.0 + 2.0 * (1.0 - pud)));
    float F = 0.02 + 0.98 * pow(1.0 - clamp(dot(-V, n), 0.0, 1.0), 5.0), wet = max(soak, here * 0.7) * (1.0 - sea), m = 0.0; vec3 Rf = reflect(V, n); Rf = normalize(Rf + d * max(0.0, 0.02 - dot(Rf, d))); vec3 side = normalize(cross(V, d));
    for (int i = 1; i < uJoints; i++) {
      vec4 a = uJoint[i - 1], b = uJoint[i]; if (b.w <= 0.0) continue; vec3 U = b.xyz - a.xyz, W = a.xyz - p; float A = dot(U, U), B = dot(U, Rf), D = dot(U, W), E = dot(Rf, W), s1 = clamp((B * E - D) / max(A - B * B, 1e-3), 0.0, 1.0); vec3 c = W + U * s1;
      float t = max(dot(Rf, c), 0.5); vec3 gg = (c - Rf * t) / t; float gs = dot(gg, side), gv = length(gg - side * gs), wd = sea > 0.5 ? 0.010 : mix(0.012, 0.007, pud), wv = sea > 0.5 ? 0.16 : mix(0.20, 0.030, pud), x = gs * gs / (wd * wd) + gv * gv / (wv * wv); m = max(m, b.w * (exp(-1.6 * x) + 0.03 * exp(-0.55 * sqrt(x + 0.01)))); // a thin line that ripples break up; anything wider bleaches into a slab
    }
    float glit = sea < 0.5 ? 1.0 : mix(1.0, smoothstep(0.36, 0.62, textureLod(uNoise, vec3(dot(p, side) * 0.11, dot(cross(d, side), p) * 0.24, uTime * 0.10), 0.0).g * 0.5 + textureLod(uNoise, vec3(dot(p, side) * 0.45, dot(cross(d, side), p) * 1.17, uTime * 0.25), 0.0).r * 0.5), 0.8);
    add += vec3(0.70, 0.82, 1.0) * m * (pud * 4.0 * (0.25 + F) * low + sea * 1.6 * (0.10 + F) * glit * smoothstep(0.6, 0.15, above) + (1.0 - pud) * wet * 0.10 * smoothstep(0.12, 0.02, above) * (0.30 + F));
  }
  if (dot(add, vec3(1.0)) < 0.002) discard; o = vec4(add * exp(-dist / 320.0), 0.0);
}`;

const BOW_FS = (lit: string): string => `${PRE} ${lit}
in vec2 vUv; out vec4 o; uniform sampler2D uDepth; uniform mat4 uInv; uniform vec3 uAnti; uniform float uK, uFit;
vec3 hue(float x) { // 0 = red edge .. 1 = violet edge
  vec3 c = clamp(vec3(1.6 - abs(x - 0.08) * 4.2, 1.25 - abs(x - 0.42) * 3.6, 1.25 - abs(x - 0.76) * 3.4), 0.0, 1.0); c.r += 0.45 * smoothstep(0.80, 1.0, x); return c * smoothstep(-0.10, 0.06, x) * smoothstep(1.12, 0.92, x); }
void main() {
  float z = texelFetch(uDepth, ivec2(gl_FragCoord.xy), 0).r; vec4 h = uInv * vec4(vUv * 2.0 - 1.0, min(z, 0.99999) * 2.0 - 1.0, 1.0); vec3 V = h.xyz / h.w - uCam; float dist = z >= 1.0 ? 1e4 : length(V); V = normalize(V);
  float a = degrees(acos(clamp(dot(V, uAnti), -1.0, 1.0))) / uFit, k = uK * smoothstep(60.0, 190.0, dist); vec3 up = uCam / length(uCam); k *= smoothstep(-0.16, 0.02, dot(V, up) + (dist < 9e3 ? 0.12 : 0.0));
  float e = lit_noise() * 0.12; vec3 c = hue((36.6 - a + e) / 3.3) + 0.16 * hue((a - 43.6 + e) / 5.0) + 0.10 * hue((33.2 - a + e) / 1.4) + 0.05 * hue((31.7 - a + e) / 1.2); c = mix(vec3(dot(c, vec3(0.33))), c, 0.62) + vec3(0.10, 0.105, 0.115) * smoothstep(34.5, 20.0, a); // a little tighter than the real 42 degrees: the whole half circle fits into one look
  vec3 sun = lit_sunE(30.0, max(dot(up, uSun), 0.05)); o = vec4(c * (sun * 0.15 + vec3(0.012)) * k, dot(c, vec3(0.33)) * k * 0.10);
}`;

export const createStorm: MakePower = (kit: Kit) => {
  const gl = kit.gl, lit = kit.renderer.litGlsl, tri = new Fullscreen(gl);
  const pSky = new Program(gl, FULLSCREEN_VS, `${kit.volumeGlsl}${SKY}`, 'storm.sky'), pBolt = new Program(gl, BOLT_VS, BOLT_FS, 'storm.bolt');
  const pWet = new Program(gl, FULLSCREEN_VS, WET_FS(lit), 'storm.wet'), pBow = new Program(gl, FULLSCREEN_VS, BOW_FS(lit), 'storm.bow');
  prime(gl, [pSky, pBolt, pWet, pBow]); // the first bolt must not wait for the driver
  const live: Cell[] = [], strikes: Strike[] = [];
  const slots = Array.from({ length: SLOTS }, () => {
    const buf = gl.createBuffer()!, vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 48, i * 16); }
    return { buf, vao };
  });
  gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
  let slot = 0;

  /** Brightness of a strike now: a hard first stroke, then a few weaker ones down the same channel. */
  const shine = (s: Strike): number => { let k = 0; s.beats.forEach((b, i) => { const t = s.age - b; if (t >= 0) k = Math.max(k, (i ? 0.75 : 1) * Math.exp(-Math.max(0, t - 0.05) * 13)); }); return k * s.power * smooth(s.life, s.life * 0.6, s.age); };

  /** Returns where in the cloud it came from: there the cloud lights up, for as long as the channel burns. */
  function strike(f: Frame, d: Vec3, power: number, arms: number, mine: boolean, big: number): { dir: Vec3; s: Strike } {
    const g = f.sim.ground(d), wet = g.water > 0.25, at = mul(d, R + g.h + Math.max(0, g.water)), side = norm(tangent(wander(1), d)), up = d, shape = new Shape(), line: number[] = [], size = clamp(big, 0.5, 2);
    const top = norm(mad(d, side, rnd(8, 20) / R)), from = mul(top, R + CLOUD + rnd(8, 14)), down = mul(up, -1), RISE = 0.30; // it starts well inside the cloud and shows only where it leaves it
    const joints = (pts: Vec3[], k: number, most: number): void => { const n = Math.min(most, pts.length); for (let i = 0; i < n; i++) { const p = pts[Math.round((i * (pts.length - 1)) / (n - 1))]; line.push(p[0], p[1], p[2], i ? k * (k < 1 ? 1 : smooth(0.05, 0.35, i / (n - 1))) : 0); } };
    const trunk = shape.tree(from, at, power * size * (arms > 1 ? 1.25 : 1.1), arms > 1 ? 11 : 9, down, RISE), on = (u: number): Vec3 => trunk[Math.round(u * (trunk.length - 1))];
    joints(trunk, 1, 9);
    // Discharges that creep along under the cloud.
    if (power > 0.5) for (let i = 0; i < 4; i++) { const a = on(rnd(0.20, 0.33)), o = norm(tangent(wander(1), d)), q = channel(a, mad(mad(a, o, rnd(13, 30)), up, rnd(-3, 5)), 0.13, 4); shape.ribbon(q, 0.13, 0.03, 0.5, 0.02, 0); shape.ribbon(q.filter((_, j) => j % 2 === 0), 0.9, 0.4, 0.26, 0, 1); }
    const turn = Math.random() * 6.283;
    for (let i = 1; i < arms; i++) { // the others leave the trunk high up and come down around it
      const o = rotate(norm(tangent([0.3, 0.8, 0.5], d)), d, turn + (i / (arms - 1)) * 6.283 + rnd(-0.4, 0.4)), q = norm(mad(d, o, (rnd(16, 40) * (0.5 + 0.5 * size)) / R)), h = f.sim.ground(q), p = mul(q, R + h.h + Math.max(0, h.water)), a = on(rnd(0.24, 0.46));
      joints(shape.tree(a, p, 0.55 * power * size, 5, down), 0.55, 4);
      if (mine && i < 4) burst(f, p, q, 0.4, h.water > 0.25);
    }
    // Creeping discharge along the ground.
    if (away(f, at) < 160) for (let i = 0, n = power > 0.6 ? 9 : 4; i < n; i++) {
      let o = rotate(side, d, (i / n) * 6.283 + rnd(-0.3, 0.3)), q = d; const pts: Vec3[] = [at], L = rnd(4, 11) * Math.sqrt(power) * size, S = 12;
      for (let k = 1; k <= S; k++) { o = rotate(norm(tangent(o, q)), q, rnd(-0.75, 0.75)); q = norm(mad(q, o, L / S / R)); const h = f.sim.ground(q); pts.push(mul(q, R + h.h + Math.max(0, h.water) + rnd(0.08, 0.3))); }
      shape.ribbon(pts, 0.09, 0.02, 0.6, 0.12, 0); shape.ribbon(pts.filter((_, k) => k % 3 === 0), 0.8, 0.3, 0.32, 0, 1);
    }
    const k = slots[slot], data = shape.data;
    gl.bindBuffer(gl.ARRAY_BUFFER, k.buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    const old = strikes.findIndex((s) => s.slot === slot); if (old >= 0) strikes.splice(old, 1);
    const b1 = rnd(0.10, 0.16), b2 = b1 + rnd(0.08, 0.15);
    const s: Strike = { at, age: 0, life: rnd(0.5, 0.68) * (0.7 + 0.3 * power), beats: [0, b1, b2], power, slot, count: data.length / 12, line, wet, big: arms > 1, heat: mine && !wet ? 0.22 : 0, size }; strikes.push(s);
    slot = (slot + 1) % SLOTS;
    if (mine) { burst(f, at, d, power, wet); kit.bus.emit('lightning', { pos: at }); kit.bus.emit('thunder', { distance: away(f, at) }); if (power >= 1) kit.bus.emit('power', { tool: 'storm', phase: 'strike', pos: at, power }); /* only what the hand throws: eyes and arms follow this event, not the stragglers afterwards */ kit.bus.emit('shake', { amount: 0.75 * power * smooth(170, 12, away(f, at)) }); }
    return { dir: top, s };
  }
  /** What a strike does to the spot: flash, sparks, earth or water thrown up, smoke. */
  function burst(f: Frame, at: Vec3, d: Vec3, power: number, wet: boolean): void {
    const Z: Vec3 = [0, 0, 0], p = mad(at, d, 0.4), cell = live[live.length - 1], s = cell?.size ?? 1, k = power * (len(f.cam.pos) - R > 110 && cell && cell.wheel > 0.5 ? 0.12 : 1); // seen from above the cloud hides it
    kit.emit({ kind: FLASH, shape: BALL, count: 1, pos: mad(at, d, 2), size: 0, vel: Z, spread: 0, life: 0.24, scale: 15 * k * s, heat: 2.6 });
    kit.emit({ kind: SPARK, shape: BALL, count: 420 * k, pos: p, size: 0.5, vel: mul(d, 11), spread: 15, life: 1.5, scale: 0.05 * s, heat: 1.3 });
    if (wet) {
      kit.emit({ kind: SPRAY, shape: RING, count: 420 * k, pos: at, size: 2 * s, vel: Z, spread: 2, up: 17, out: 5, life: 1.6, scale: 0.45 * s }); kit.emit({ kind: DROP, shape: DISC, count: 900 * k, pos: at, size: 2.5 * s, vel: Z, spread: 5, up: 17, out: 6, life: 2.2, scale: 0.09 * s });
      kit.emit({ kind: STEAM, shape: DISC, count: 8 * k, pos: at, size: 3 * s, vel: Z, spread: 1.4, up: 3, life: 2.4, scale: 0.55 * s }); f.sim.world.ring(d, 0.35 * k); kit.bus.emit('splash', { pos: at, size: 2 * k });
      return;
    }
    kit.emit({ kind: CLOD, shape: DISC, count: 700 * k, pos: at, size: 1.6 * s, vel: Z, spread: 4, up: 15, out: 7, life: 2.6, scale: 0.075 * s, heat: 0.9 }); kit.emit({ kind: DUST, shape: DISC, count: 60 * k, pos: at, size: 2 * s, vel: Z, spread: 2, up: 7, out: 5, life: 3.4, scale: 1.3 * s });
    kit.emit({ kind: SMOKE, shape: DISC, count: 11 * k, pos: at, size: 1.2 * s, vel: Z, spread: 0.5, up: 3, life: 4.5, scale: 0.6 * s, heat: 0.35 }); kit.emit({ kind: EMBER, shape: DISC, count: 220 * k, pos: at, size: 2 * s, vel: Z, spread: 4, up: 9, out: 3, life: 3.4, scale: 0.035 * s, heat: 1.2 });
    if (k > 0.6) for (let i = 0; i < 3; i++) kit.debris.toss('stone', mad(p, d, 0.5), add(mul(d, rnd(8, 14)), mul(norm(tangent(wander(1), d)), rnd(3, 8))), rnd(0.25, 0.5));
    // A house that is hit loses its roof.
    for (const b of kit.wreck(d, 2.4 * s).slice(0, 2)) for (let i = 0; i < 9; i++) kit.debris.toss(i < 3 ? 'roof' : 'plank', mad(b.pos, d, rnd(2, 4)), add(mul(d, rnd(9, 17)), mul(norm(tangent(wander(1), d)), rnd(4, 12))), i < 3 ? rnd(1.8, 3) : rnd(1.3, 2.6));
    for (const t of kit.uproot(d, 2.2 * s).slice(0, 3)) kit.debris.toss('tree', t.pos, add(mul(d, rnd(7, 11)), mul(norm(tangent(wander(1), d)), rnd(2, 6))), t.size);
  }

  // ---- Drawing
  const span = (e: Cell): number => 96 + 26 * (e.size - 1), bulk = (e: Cell): number => Math.max(108, span(e) + 14, 74 * e.size + 10) + 8;
  const cellSky = (i: number): { pos: Vec3; radius: number; back?: number } | null => { const e = live[i]; return e && e.gloom + e.wheel + e.rain > 0.004 ? { pos: mul(e.dir, R + 36), radius: bulk(e) } : null; };
  for (let i = 0; i <= MOST; i++) kit.volumes.push({ // one more than may live: the one that has to go still fades
    program: pSky,
    // The dark lies over the whole picture while the eye is under the storm.
    bounds: (f) => { const b = cellSky(i); return b && arc(f.cam.pos, b.pos) < 150 * live[i].size && len(f.cam.pos) < R + 90 ? { pos: f.cam.pos, radius: 5, back: 300 } : b; }, // behind the funnels, fires and clouds that stand under it
    set: (p, f) => {
      const e = live[i], tx = norm(cross(e.dir, Math.abs(e.dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), tz = cross(e.dir, tx);
      p.v3('uUp', e.dir).v3('uTx', tx).v3('uTz', tz).f('uT', e.age).f('uSeed', e.seed).f('uSize', e.size).f('uS', e.wheel, e.rain, e.gloom, bulk(e)).f('uLean', 0.16, 0.07).f('uHigh', smooth(70, 190, len(f.cam.pos) - R)).f('uWide', span(e) * (0.30 + 0.70 * smooth(0.02, 0.9, e.age)));
      for (let k = 0; k < 4; k++) { const g = e.glow[k]; p.f(`uGlow[${k}]`, g ? dot(g.dir, tx) * R : 0, g ? dot(g.dir, tz) * R : 0, g ? g.k : 0, 0); }
    },
  });

  const weather: Drawable = {
    name: 'storm',
    transparent(f, vp: Mat4) {
      if (!live.length && !strikes.length) return;
      const inv = invert(vp), depth = kit.depth(), pix = (2 * Math.tan(f.cam.fovY / 2)) / f.height;
      gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.CULL_FACE);
      const near = live.reduce<Cell | null>((a, e) => (!a || arc(f.cam.pos, e.dir) < arc(f.cam.pos, a.dir) ? e : a), null), hot = strikes.filter((s) => shine(s) > 0.02);
      const rings = strikes.filter((s) => s.age < 0.9 && s.power > 0.5).slice(-4);
      if (f.zoom < 0.75 && (hot.length || rings.length)) {
        gl.disable(gl.DEPTH_TEST);
        const p = pWet.use(); kit.renderer.bindLit(p, f);
        p.tex('uDepth', 0, depth).tex('uNoise', 1, kit.noise, gl.TEXTURE_3D).m4('uInv', inv).f('uWet', near ? near.rain * smooth(0.75, 0.4, f.zoom) : 0).f('uCellR', 80 * (near?.size ?? 1)).v3('uCell', near?.dir ?? [0, 1, 0]);
        for (let i = 0; i < 4; i++) { const s = rings[i]; p.f(`uRing[${i}]`, s ? s.at[0] : 0, s ? s.at[1] : 0, s ? s.at[2] : 0, s ? s.age : -1); }
        let n = 0;
        for (const s of hot.slice(-2)) { const k = shine(s); for (let i = 0; i + 3 < s.line.length && n < JOINTS; i += 4) p.f(`uJoint[${n++}]`, s.line[i], s.line[i + 1], s.line[i + 2], s.line[i + 3] * k); }
        p.i('uJoints', n); tri.draw(); gl.enable(gl.DEPTH_TEST);
      }
      if (hot.length) {
        const p = pBolt.use(); p.m4('uVP', vp).m4('uInv', inv).v3('uEye', f.cam.pos).f('uPix', pix).f('uRes', f.width, f.height).tex('uDepth', 0, depth);
        for (const s of hot) { p.f('uI', shine(s) * (1 - smooth(75, 130, len(f.cam.pos) - R) * Math.min(1, live.reduce((k, e) => Math.max(k, e.wheel * 1.6), 0)))); gl.bindVertexArray(slots[s.slot].vao); gl.drawArrays(gl.TRIANGLES, 0, s.count); }
        gl.bindVertexArray(null);
      }
      const bow = live.reduce((k, e) => Math.max(k, smooth(6, 12, e.free) * smooth(GONE - 1, GONE - 8, e.free) * smooth(170, 110, arc(f.cam.pos, e.dir))), 0) * smooth(0.45, 0.2, f.zoom) * (1 - live.reduce((k, e) => Math.max(k, e.gloom), 0)), up = norm(f.cam.pos), high = dot(up, f.sun);
      if (bow > 0.005 && high > -0.06) {
        // Opposite the sun; a high sun would sink it below the ground, so its centre never goes far under the horizon.
        const flat = norm(tangent(mul(f.sun, -1), up)), drop = -Math.min(Math.max(high, 0), 0.10), anti = norm(add(mul(flat, Math.sqrt(1 - drop * drop)), mul(up, drop)));
        gl.disable(gl.DEPTH_TEST);
        const p = pBow.use(); kit.renderer.bindLit(p, f); p.tex('uDepth', 0, depth).m4('uInv', inv).v3('uAnti', anti).f('uK', bow).f('uFit', clamp((Math.atan(Math.tan(f.cam.fovY / 2) * (f.width / f.height)) * 57.3 * 1.03) / 36.6, 0.6, 1)); tri.draw(); // an upright screen gets a smaller bow, so that it spans the picture from edge to edge
        gl.enable(gl.DEPTH_TEST);
      }
    },
  };

  return {
    id: 'storm', drawables: [weather],
    use(point, first, f) {
      const d = norm(point);
      if (first) {
        // Another click under the same cloud is another bolt, not another storm.
        const same = live.find((o) => arc(o.dir, d) < 120 * o.size);
        if (same) {
          live.splice(live.indexOf(same), 1); live.push(same);
          same.goal = d; same.held = true; same.free = 0; same.n++; same.next = rnd(0.35, 0.6); same.glow.unshift({ ...strike(f, d, 1, same.n % 3 === 0 ? 5 : 1, true, same.size), k: 1 });
          return;
        }
        if (live.length > MOST) { const o = live.shift()!; kit.bus.emit('power', { tool: 'storm', phase: 'end', pos: mul(o.dir, R), power: 0 }); }
        if (live.length >= MOST) live[0].free = Math.max(live[0].free, WET - 2);
        const e: Cell = { dir: d, goal: d, age: 0, held: true, free: 0, size: scaleAt(f.zoom), seed: rnd(0, 5), n: 0, next: rnd(0.35, 0.6), gloom: 0, rain: 0, wheel: 0, glow: [] };
        live.push(e);
        kit.bus.emit('power', { tool: 'storm', phase: 'gather', pos: point, power: 1 });
        e.n++; e.glow.unshift({ ...strike(f, d, 1, 1, true, e.size), k: 1 });
        return;
      }
      const e = live[live.length - 1];
      if (e) { e.goal = d; e.held = true; e.free = 0; }
    },
    update(f: Frame) {
      const dt = f.dt, w = f.sim.world;
      for (let i = live.length - 1; i >= 0; i--) {
        const e = live[i];
        e.age += dt; if (!e.held) e.free += dt * (i < live.length - 1 ? 2 : 1);
        if (e.free > GONE) { live.splice(i, 1); kit.bus.emit('power', { tool: 'storm', phase: 'end', pos: mul(e.dir, R), power: 0 }); continue; }
        e.dir = norm(mix3(e.dir, e.goal, 1 - Math.exp(-dt * 1.6)));
        const out = smooth(WET, WET - 5, e.free), near = (v: number, to: number, up: number): number => v + clamp(to - v, -dt * 0.8, dt * up); // no jumps when an old storm is taken up again
        e.gloom = near(e.gloom, smooth(0, 0.5, e.age) * smooth(WET - 1, WET - 7, e.free), 4); e.wheel = near(e.wheel, smooth(0.02, 0.9, e.age) * smooth(WET + 3, WET - 4, e.free), 2.2); e.rain = near(e.rain, smooth(0.2, 0.9, e.age) * (0.25 * smooth(WET + 9, WET, e.free) + 0.75 * out), 2.6);
        if (dt > 0 && e.free < WET - 3) { w.rain(e.dir, 58 * e.size, smooth(0, 0.2, e.age), 4); for (const c of (f.sim as SimX).cells) if (c.own) c.next = 5; } // the bolts are ours
        for (const g of e.glow) g.k = Math.max(g.k * Math.exp(-dt * 7), g.s ? shine(g.s) * 0.9 : 0);
        e.glow = e.glow.filter((g) => g.k > 0.02).slice(0, 4);
        e.next -= dt;
        if (e.next <= 0 && dt > 0 && e.free < WET - 4) {
          e.n++;
          const five = e.held && e.n % 3 === 0, hand = e.held, spot = hand ? e.goal : norm(mad(e.dir, norm(tangent(wander(1), e.dir)), (rnd(0, 46) * e.size) / R));
          e.glow.unshift({ ...strike(f, spot, hand ? 1 : rnd(0.55, 0.85), five ? 5 : 1, true, e.size), k: five ? 1.3 : 1 });
          if (five) for (let k = 0; k < 2; k++) e.glow.push({ dir: norm(mad(spot, norm(tangent(wander(1), spot)), (rnd(10, 30) * e.size) / R)), k: 0.7 });
          e.next = hand ? rnd(0.3, 0.9) : rnd(1.3, 3.6);
        } else if (e.wheel > 0.5 && Math.random() < dt * 1.6) e.glow.push({ dir: norm(mad(e.dir, norm(tangent(wander(1), e.dir)), (rnd(5, 75) * e.size) / R)), k: rnd(0.25, 0.7) }); // sheet lightning
        e.held = false;
      }
      for (let i = strikes.length - 1; i >= 0; i--) {
        const s = strikes[i];
        s.age += dt;
        if (s.age > Math.max(s.life, 1)) { strikes.splice(i, 1); continue; }
        const k = shine(s), d = norm(s.at);
        if (s.heat > 0 && dt > 0) { s.heat -= dt; w.heat(d, 5.2 * s.size, 0.55); w.heat(d, 2.1 * s.size, 1.7 * s.power); w.lift(d, 2.6 * s.size, -5.5 * s.power, dt); w.strip(d, 4.4 * s.size, 1, 0.9); }
        if (k > 0.02) {
          f.lights.push({ pos: mad(s.at, d, 9), color: mul([0.70, 0.82, 1.0], 11 * k * Math.sqrt(s.size)), radius: 130 });
          f.lights.push({ pos: mul(d, R + CLOUD - 6), color: mul([0.66, 0.78, 1.0], 5 * k), radius: 120 });
        }
      }
    },
    omens(): Omen[] {
      return live.filter((e) => e.free < WET).map((e) => {
        const hit = strikes.filter((s) => s.age < 0.22 && s.heat !== 0 || s.age < 0.22 && s.wet).slice(-2);
        return {
          kind: 'storm', dir: e.dir, pos: mul(e.dir, R + 40), radius: 11 * e.size, reach: 110 * Math.sqrt(e.size), power: clamp(smooth(0, 0.3, e.age) * smooth(WET, WET - 5, e.free), 0, 1), age: e.age, phase: e.held || e.free < 4 ? 'now' : 'after',
          // Each strike throws what stands next to it.
          pull: hit.length ? (p: Vec3): Vec3 => { let a: Vec3 = [0, 0, 0]; for (const s of hit) { const v = sub(p, s.at), l = len(v); if (l < 13) a = add(a, add(mul(v, (95 * (1 - l / 13)) / Math.max(l, 1)), mul(norm(p), 46 * (1 - l / 13)))); } return a; } : undefined,
        };
      });
    },
  };
};
