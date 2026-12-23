/**
 * A funnel from the cloud to the ground that tears everything up. The body is ray-marched: a skin of helical ribs that wind down it, a dark core
 * behind them, a wide skirt of dust (spray over water) and the wheel of cloud it hangs from. Its axis is a chain: the foot follows the hand, the
 * rest trails behind, so it leans and snakes. Loose things obey pull(): round, inwards, up, and out over the top.
 */
import { type Drawable, type Frame, GRAVITY, type Omen, R } from '../contracts';
import { CLOD, DUST, RING, SPRAY } from '../fx/particles';
import { FULLSCREEN_VS, Program } from '../gl/gl';
import { add, clamp, cross, dot, len, mad, mix3, mul, norm, rotate, sub, tangent, type Vec3 } from '../math';
import type { SimX } from '../sim/sim';
import { arc, away, type Kit, type MakePower, rnd, scaleAt, smooth } from './kit';
import { prime } from './prime';

const NODES = 9, LINKS = 7, FREE = 14, FADE = 3.2, MOST = 2, BITS = 2400;
const TURN = 0.40; // turns per second of the skin

interface Twist {
  dir: Vec3; vel: Vec3; goal: Vec3; age: number; held: boolean; free: number; size: number; seed: number;
  node: Vec3[]; h: number; tall: number; wet: number; reach: number; // reach = how far down the funnel has come, 0..1
  dust: number; wheel: number; body: number; struck: boolean; flash: number; flashAt: number; nextFlash: number; nextToss: number; nextTear: number; own: number; bend: number;
}

/**
 * A turning wheel of cloud, for the funnel to hang from and for the thunderstorm: arms that wind into the middle, towers on them, gaps between them
 * further out, a sunken eye. o = m from the axis, y = m above the base. k: height inside the cloud, 0 base .. 1 top.
 */
export const WHIRL = `
/** Coming and going: the thin parts tear open first. */
float thin(float g, float k) { return clamp(g * (1.6 - 0.6 * k) - (1.0 - k) * 1.5, 0.0, 1.0) * smoothstep(0.0, 0.35, k); }
float whirl(vec2 o, float y, float R1, float thick, float turn, float gaps, bool fine, out float k) {
  float rho = length(o), s = rho / R1; k = 0.0; if (s > 1.12 || y < -13.0 || y > thick * 1.25) return 0.0;
  float a = atan(o.y, o.x) / 6.2831853 - turn, far = gaps, w = a + mix(0.72, 0.54, far) * log2(s + 0.13); vec4 n = textureLod(uNoise, vec3(w, s * 0.42, uSeed), 0.0);
  // From above the middle is one full disc round the eye, and only further out it falls apart into arms.
  float arm = mix(0.5 + 0.5 * cos(6.2831853 * (2.0 * w + (n.g - 0.5) * mix(0.9, 1.5, far))), 0.86, far * smoothstep(0.62, 0.24, s)), v = n.r * 0.50 + arm * 0.50, lump = 0.0;
  if (fine) {
    // Billows that turn with the wheel; drawn-out streaks between them.
    float t = turn * 6.2831853, c = cos(t), e = sin(t); vec3 q = vec3(c * o.x + e * o.y, y * 0.75, c * o.y - e * o.x);
    vec4 m = textureLod(uNoise, vec3(5.0 * w + n.g * 0.3, s * 2.3, y * 0.011 + uSeed), 0.0), l = textureLod(uNoise, q * mix(0.034, 0.0195, far) + uSeed, 0.0);
    lump = ((l.r - 0.50) * 0.70 + (l.b - 0.5) * mix(0.18, 0.30, far)) * mix(1.0, 0.55 + 0.45 * smoothstep(0.05, 0.5, s), far); v += (m.r - 0.5) * mix(0.34, 0.55, far) + (m.g - 0.5) * mix(0.26, 0.40, far) + lump * 0.70;
  }
  float open = gaps * smoothstep(0.24, 0.90, s), rim = s * mix(1.0, 1.13 - 0.26 * arm, far) + (n.r - 0.5) * mix(0.12, 0.22, far), body = smoothstep(0.12 + 0.40 * open, 0.24 + 0.42 * open, v) * smoothstep(1.0, 0.86, rim);
  // From above: an eye one can look into, and the wall of towers round it.
  float wall = exp(-(s - 0.19) * (s - 0.19) / 0.006) * far; body *= mix(1.0, smoothstep(0.060, 0.115, s + lump * 0.03), far);
  float rise = thick * clamp(0.28 + 0.62 * v * smoothstep(1.05, 0.35, s) + lump * 0.55 + 0.50 * wall, 0.08, 1.2) * (1.0 - 0.62 * exp(-s * s / 0.0035) * (1.0 - far)), base = ((0.42 - v) * mix(9.5, 6.5, far) - lump * 9.0 * (1.0 - far)) * smoothstep(0.0, 0.1, s); // seen from below, pouches hang out of it
  k = clamp((y - base) / max(rise - base, 1.0), 0.0, 1.0); return body * smoothstep(base - 0.5, base + 2.2, y) * smoothstep(rise, rise - 2.0 - mix(0.16, 0.07, far) * thick, y);
}`;
/** The light that shapes the clouds: the sun, at night the moon; and what the sky itself gives, less where light runs out. */
export const KEY = `
void key(vec3 up, float h, out vec3 K, out vec3 sun, out vec3 sky) {
  float mu = dot(up, uSun); bool moon = uLitA.x > 0.5; K = moon ? uMoon : uSun;
  sun = moon ? uMoonE * smoothstep(-0.05, 0.12, dot(up, uMoon)) : lit_sunE(h, mu) * smoothstep(-0.10, 0.02, mu); sky = (lit_sky(h + 40.0, mu, 0.0) * mix(vec3(1.0), lit_gloom(up), 0.7) + uLitN) * 0.88;
}`;
const MARCH = `
uniform vec3 uUp, uTx, uTz; uniform float uR0, uTall, uSize, uT, uHigh, uGrow; uniform vec4 uAx[${NODES}]; // axis offset (m) and radius at equal steps of height
uniform vec4 uA; /* how far down it has come, dust, wheel, body */ uniform vec4 uB; /* water, flash, height of the flash, bounding radius */
uniform vec4 uBeam; /* light from elsewhere: where from, 0..1 a storm over it */ uniform vec3 uBeamC;
const float TAU = 6.2831853;
${KEY}
vec3 axisAt(float y) { float s = clamp(y / uTall * ${LINKS}.0, 0.0, ${NODES - 1}.49 - 0.5) + 0.5; int i = int(s); float t = s - float(i); return uAx[max(i - 1, 0)].xyz * (0.5 * (1.0 - t) * (1.0 - t)) + uAx[i].xyz * (0.5 + t * (1.0 - t)) + uAx[min(i + 1, ${NODES - 1})].xyz * (0.5 * t * t); }
/** Distance (m) to the ribbed skin, negative inside. relief: -1 deep in a groove .. 1 on a crest. */
float skin(vec3 q, bool fine, out float relief, out float deep) {
  vec3 ax = axisAt(q.y); vec2 o = q.xz - ax.xy; float rho = length(o), r = ax.z, d = rho - r; relief = 0.0; deep = clamp(-d / max(r, 0.5), 0.0, 1.0);
  if (d > 4.0 + 0.45 * r || q.y < -3.0 || q.y > uTall + 14.0) return max(d - 0.35 * r - 1.0, max(-q.y - 3.0, q.y - uTall - 14.0) * 0.8);
  // Texture space winds round the body: x across the ribs, y along them; whole turns keep the seam closed.
  float a = atan(o.y, o.x) / TAU - uT * ${TURN.toFixed(3)}, y = q.y / uSize, amp = 0.55 + 0.21 * r;
  vec4 n = textureLod(uNoise, vec3(-2.0 * a + y * 0.046 + uT * 0.26, a + y * 0.007, uSeed + rho * 0.012), 0.0);
  float l = (n.g - 0.5) * 1.75 + (n.r - 0.5) * 1.05;
  if (fine) { float b = a - uT * 0.13; vec4 m = textureLod(uNoise, vec3(-6.0 * b + y * 0.145 + n.g * 0.22 + uT * 0.5, 2.0 * b + y * 0.02, uSeed * 1.7 + rho * 0.03), 0.0); l += (m.g - 0.5) * 0.85 + (m.r - 0.5) * 0.45; }
  relief = l; return d - l * amp;
}
/** Dust that is whirled up round the foot. */
float skirt(vec3 q) {
  float R1 = (10.0 + 17.0 * uA.y) * uSize, top = (4.0 + 12.0 * uA.y) * uSize; vec2 o = q.xz - axisAt(q.y).xy * 0.7; float rho = length(o); if (rho > R1 * 1.15 || q.y > top * 1.5 || q.y < -4.0) return 0.0;
  float a = atan(o.y, o.x) / TAU - uT * 0.30, s = rho / uSize, y = q.y / uSize;
  vec4 n = textureLod(uNoise, vec3(2.0 * a + s * 0.050, s * 0.034 - a, y * 0.030 - uT * 0.05 + uSeed), 0.0), m = textureLod(uNoise, vec3(5.0 * a + s * 0.13 + n.g * 0.2, 2.0 * a - s * 0.09, y * 0.09 - uT * 0.16 + uSeed), 0.0);
  float lift = top * (0.30 + 0.70 * exp(-max(s - 5.0, 0.0) / 6.5)) , edge = max((rho / R1 - 0.55) * 1.5, q.y / lift - 0.55);
  return smoothstep(0.0, 0.42, n.r * 0.62 + m.r * 0.5 - 0.38 - 0.60 * edge) * uA.y * smoothstep(1.15, 0.8, rho / R1);
}
${WHIRL}
/** The wheel of cloud above, sunk into a collar round the mouth of the funnel. */
float wheel(vec3 q, bool fine, out float k) {
  float R1 = (56.0 + 34.0 * (uSize - 1.0)) * (0.35 + 0.65 * uGrow); vec2 o = q.xz - axisAt(uTall).xy * 0.8; float r2 = dot(o, o) / (uSize * uSize);
  return thin(whirl(o, q.y - uTall + 2.0 + 10.0 * uSize * exp(-r2 / 420.0) * (1.0 - uHigh) + 2.5 * exp(-r2 / 1600.0), R1, 20.0 + 12.0 * uHigh, uT * 0.045, 0.12 + 0.88 * uHigh, fine, k), uA.z);
}
void main() {
  vec3 d; float far; ray(d, far); o = vec4(0.0); vec3 col = vec3(0.0); float T = 1.0, mt = 0.0, mw = 0.0;
  float mid0 = uR0 + uTall * 0.5; vec3 mid = uUp * mid0, w = uCam - mid; float b = dot(w, d), c = dot(w, w) - uB.w * uB.w, h = b * b - c; if (h < 0.0) discard;
  h = sqrt(h); float t = max(0.0, -b - h), t1 = min(far, -b + h); if (t1 <= t) discard;
  vec3 K, sun, sky; key(uUp, 40.0, K, sun, sky); vec3 S = vec3(dot(K, uTx), dot(K, uUp), dot(K, uTz)); float mu = dot(d, K), up = S.y;
  // Its own cloud darkens the land, but a low sun shines in under it.
  sun *= mix(1.0, 0.5, smoothstep(0.35, 0.85, up)) * 1.15; float dusk = smoothstep(0.38, 0.08, up); // the last sun colours it, but must not bleach it
  sun = max(mix(vec3(dot(sun, vec3(0.3, 0.5, 0.2))), sun, 1.0 + 0.30 * dusk), 0.0) * (1.0 - 0.55 * dusk) * (1.0 - 0.88 * uBeam.w); sky = mix(sky, vec3(dot(sky, vec3(0.3, 0.5, 0.2))) * vec3(0.96, 1.0, 1.03), 0.72 - 0.34 * dusk) * mix(0.62, 1.0, 1.0 - uA.z) * (1.0 - 0.45 * uBeam.w);
  float ph = 0.62 + 0.55 * pow(0.5 + 0.5 * mu, 3.0) + (1.6 - 0.6 * dusk) * pow(max(mu, 0.0), 14.0), jit = grain(); t += jit * 1.6;
  vec3 dustC = mix(vec3(0.36, 0.275, 0.19), vec3(0.86, 0.90, 0.92), uB.x), bolt = vec3(0.72, 0.82, 1.0) * uB.y; vec2 fl = axisAt(uB.z).xy;
  for (int i = 0; i < 96 && T > 0.015 && t < t1; i++) {
    vec3 p = uCam + d * t; float l = length(p); vec3 dir = p / l, q = vec3(dot(dir, uTx) * uR0, l - uR0, dot(dir, uTz) * uR0); float rel, deep, k = 0.0;
    float e = uA.w > 0.01 ? skin(q, true, rel, deep) : 20.0, low = max(q.y - 24.0 * uSize, length(q.xz) - 31.0 * uSize), high = uTall - 16.0 * uSize - q.y, g = low < 0.0 ? skirt(q) * smoothstep(2.0, 20.0, t) : 0.0, u = high < 0.0 ? wheel(q, true, k) : 0.0;
    // Below its tip there is no funnel yet. Right before the eye both dust and funnel give way: he who stands inside still sees.
    float tip = (1.0 - uA.x) * uTall, there = uA.w * smoothstep(tip - 5.0, tip + 3.0, q.y) * smoothstep(uTall + 3.0, uTall - 7.0, q.y);
    float dt = 0.7 + t * 0.0035;
    if (e > 0.35 && g < 0.003 && u < 0.003) { t += clamp(min(e * 0.62, min(low > 0.0 ? low * 0.8 : 2.0, high > 0.0 ? high * 0.8 : 2.6)), dt, 16.0); continue; }
    if (e < 0.35 && there > 0.0) {
      float den = smoothstep(0.35, -0.9 - 0.05 * uSize, e) * there * smoothstep(0.5, 9.0, t), kk = 1.0 - exp(-den * mix(1.25, 0.55, smoothstep(0.0, 1.0, q.y / uTall)) * dt), x, y;
      float near = skin(q + S * 1.7 * uSize, false, x, y), ls = clamp((near - e) / (1.7 * uSize) * 0.62 + 0.30, 0.0, 1.0), open = smoothstep(-0.55, 0.45, rel);
      float foot = exp(-max(q.y, 0.0) / (7.0 * uSize)); vec3 alb = mix(vec3(0.80, 0.755, 0.69), dustC * 1.35, foot * 0.8) * mix(0.10, 1.0, smoothstep(0.42, 0.02, deep)) * (0.42 + 0.58 * open);
      float thin = exp(-max(-e, 0.0) * 1.1), under = 1.0 - 0.62 * smoothstep(0.45, 1.0, q.y / uTall) * (1.0 - ls);
      vec3 L = alb * (sun * (ls * ls * 1.25 * ph + thin * 1.1 * pow(max(mu, 0.0), 6.0)) + sky * (0.20 + 0.65 * open) * under + (sun * 0.055 + sky * 0.10) * foot);
      vec3 z = q - vec3(fl.x, uB.z, fl.y); L += bolt * (0.20 + 0.95 * open) * exp(-dot(z, z) / 120.0) * 1.35;
      vec2 side = q.xz - axisAt(q.y).xy; L += alb * uBeamC * (0.12 + 0.88 * pow(clamp(0.5 + 0.55 * dot(side, uBeam.xz) / max(length(side), 0.1), 0.0, 1.0), 2.0)) * (0.35 + 0.65 * open);
      col += T * kk * L; T *= 1.0 - kk; mt += t * kk * T; mw += kk * T;
    }
    if (g > 0.003) {
      float kk = 1.0 - exp(-g * 0.34 * dt), g1 = skirt(q + S * 3.5), ls = 0.25 + 0.75 * exp(-(g1 + g * 0.3) * 2.6), y = clamp(q.y / (9.0 * uSize), 0.0, 1.0);
      vec3 L = dustC * (sun * ls * ph * 0.72 + sky * (0.30 + 0.5 * y)) * (0.55 + 0.45 * y) * (1.0 - 0.45 * g) + dustC * uBeamC * 0.45;
      col += T * kk * L; T *= 1.0 - kk; mt += t * kk * T; mw += kk * T;
    }
    if (u > 0.003) {
      float kk = 1.0 - exp(-u * 0.30 * dt), k2; vec3 S2 = normalize(vec3(S.x, clamp(S.y, 0.15, mix(1.0, 0.42, uHigh)), S.z)); float u2 = wheel(q + S2 * mix(5.0, 7.0, uHigh), true, k2), u3 = wheel(q + S2 * mix(14.0, 20.0, uHigh), uHigh > 0.5, k2), ls = exp(-u2 * mix(1.3, 2.2, uHigh) - u3 * mix(1.1, 1.5, uHigh) - (1.0 - k) * 1.8 * max(S.y, 0.0)) * (0.30 + 0.70 * k + 0.5 * (1.0 - max(S.y, 0.0)) * exp(-u * 2.0)) * mix(1.0, 1.6, uHigh);
      ls *= mix(mix(mix(0.15, 1.0, smoothstep(0.50, 0.16, S.y)), 1.0, uHigh), 1.0, k); // a high sun leaves the underside black, a low one shines in under it
      vec3 L = mix(vec3(0.74, 0.75, 0.78), vec3(0.92), uHigh) * (sun * ls * ph + sky * (0.16 + 0.75 * k * k)); vec3 z = q - vec3(fl.x, uTall, fl.y); L += bolt * exp(-dot(z.xz, z.xz) / (420.0 * uSize)) * 0.85 * (0.4 + 0.9 * (1.0 - u)) + uBeamC * 0.35 * (1.0 - 0.7 * k);
      col += T * kk * L; T *= 1.0 - kk; mt += t * kk * T; mw += kk * T;
    }
    t += dt * (e > 0.35 ? 1.7 : 1.0);
  }
  float al = 1.0 - T; if (al < 0.004) discard;
  vec3 at = uCam + d * (mw > 0.0 ? mt / mw : t), haze = applyAir(vec3(0.0), at); col = (applyAir(col / al, at) - haze * 0.75 + vec3(dot(haze, vec3(0.3, 0.5, 0.2))) * vec3(0.38, 0.40, 0.40)) * al; o = vec4(col, al);
}`;

/** Leaves, straw and grit that ride round the funnel; where each one is follows from its number and the time. */
const BITS_VS = `#version 300 es
precision highp float; precision highp int;
uniform mat4 uVP; uniform vec3 uUp, uTx, uTz, uEye; uniform float uR0, uTall, uSize, uT, uPix; uniform vec4 uAx[${NODES}], uA, uB; out vec3 vP, vN; out vec2 vQ; flat out vec4 vK;
vec3 axisAt(float y) { float s = clamp(y / uTall * ${LINKS}.0, 0.0, ${NODES - 1}.49 - 0.5) + 0.5; int i = int(s); float t = s - float(i); return uAx[max(i - 1, 0)].xyz * (0.5 * (1.0 - t) * (1.0 - t)) + uAx[i].xyz * (0.5 + t * (1.0 - t)) + uAx[min(i + 1, ${NODES - 1})].xyz * (0.5 * t * t); }
float h(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
void main() {
  float id = float(gl_InstanceID), a = h(id + 1.0), b = h(id + 2.3), c = h(id + 4.7), e = h(id + 9.1), life = 3.5 + 5.0 * a, k = fract(uT / life + b), y = (0.02 + 0.98 * k * k * (0.35 + 0.65 * c)) * uTall * 0.95;
  vec3 ax = axisAt(y); float out1 = 1.15 + 1.5 * e * e + 2.2 * smoothstep(0.75, 1.0, k), rho = ax.z * out1 + (1.5 + 5.0 * e * exp(-y / 9.0)) * uSize;
  // The angle must not jump when the radius breathes: turn at the pace of a typical radius for this one.
  float an = b * 44.0 + uT * 27.0 / (4.0 + 9.0 * e + 5.0 * c); vec2 o = ax.xy + rho * vec2(cos(an), sin(an));
  float bob = sin(uT * (2.0 + 3.0 * c) + a * 40.0) * 0.8; vec3 dir = normalize(uUp + (uTx * o.x + uTz * o.y) / uR0), p = dir * (uR0 + y + bob * uSize);
  // True to life in size, whatever the scale of the funnel, and none right before the eye: a leaf as large as a door gives everything away.
  float dist = distance(p, uEye), s = (0.055 + 0.13 * a * a) * smoothstep(2.0, 9.0, dist), m = dist * uPix * 0.7 * step(9.0, dist), dim = min(1.0, s * 1.6 / max(m, 1e-4)); s = max(s, m);
  float sp = uT * (6.0 + 9.0 * c) + a * 60.0, sq = uT * (4.0 + 7.0 * a) + c * 30.0; vec3 X = normalize(uTx * cos(sp) + uTz * sin(sp) + dir * sin(sq)), Y = normalize(cross(X, dir * cos(sq) + uTx * sin(sq) + 0.01)); vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vec3 Z = cross(X, Y); // straw is long and thin, a leaf catches the light as if it were curled along its middle
  vP = p + (c > 0.6 ? X * q.x * 0.10 + Y * q.y * 1.9 : X * q.x * 0.62 + Y * q.y) * s; vN = Z + X * q.x * 0.8 * step(c, 0.6); vQ = q; vK = vec4(c, e, dim, a); gl_Position = uVP * vec4(vP, 1.0);
  float tip = (1.0 - uA.x) * uTall; if (k > 0.985 || y < tip - 2.0 && y > 9.0 * uA.y || a > uA.y * 1.1 || (uB.x > 0.6 && b < 0.7)) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
}`;
const BITS_FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int; ${lit}
in vec3 vP, vN; in vec2 vQ; flat in vec4 vK; out vec4 o;
void main() {
  if ((vK.x < 0.6 && abs(vQ.x) > (1.0 - vQ.y * vQ.y) * (0.82 - 0.22 * vQ.y)) || fract(vK.w * 91.7 + dot(floor(gl_FragCoord.xy), vec2(0.754878, 0.569840))) > vK.z * 1.3) discard;
  vec3 a = vK.x > 0.6 ? vec3(0.42, 0.32, 0.14) : vK.x > 0.25 ? mix(vec3(0.05, 0.085, 0.02), vec3(0.16, 0.17, 0.04), vK.y) : vec3(0.10, 0.07, 0.045);
  a *= 0.75 + 0.5 * vK.y; if (vK.x < 0.6) a *= 0.72 + 0.38 * smoothstep(0.03, 0.14, abs(vQ.x)); vec3 n = normalize(vN); if (dot(n, uCam - vP) < 0.0) n = -n; o = vec4(applyAir(litSurface(vP, n, a, 0.95, 0.6, 1.0), vP), 0.0);
}`;

export const createTwister: MakePower = (kit: Kit) => {
  kit.debris.prepare(kit);
  const gl = kit.gl, live: Twist[] = [], program = new Program(gl, FULLSCREEN_VS, `${kit.volumeGlsl}${MARCH}`, 'twister'), bits = new Program(gl, BITS_VS, BITS_FS(kit.renderer.litGlsl), 'twister.bits'), none = gl.createVertexArray();
  prime(gl, [program, bits]);
  const inner = new WeakSet<object>(); // the lights this power sets itself
  let shakeIn = 0, trees = false;

  const axes = (e: Twist): [Vec3, Vec3] => { const x = norm(cross(e.dir, Math.abs(e.dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])); return [x, cross(e.dir, x)]; };
  /** Half width of the funnel at height u = 0..1 (at 1 it opens into the cloud). */
  const wide = (e: Twist, u: number): number => (2.7 + 3.6 * u + 7.6 * u * u + 6.5 * Math.exp((u - 1) * 7.5)) * e.size * (0.25 + 0.75 * e.body) * (1 + 0.05 * Math.sin(u * 9 - e.age * 3.1));
  const uniforms = (p: Program, e: Twist, f: Frame): void => {
    const [tx, tz] = axes(e), r0 = R + e.h;
    p.v3('uUp', e.dir).v3('uTx', tx).v3('uTz', tz).f('uR0', r0).f('uTall', e.tall).f('uSize', e.size).f('uT', e.age + e.seed * 7).f('uSeed', e.seed).f('uHigh', smooth(70, 190, len(f.cam.pos) - R)).f('uGrow', smooth(0, 1.1, e.age));
    for (let i = 0; i < NODES; i++) {
      const u = i / LINKS, bow = Math.sin(Math.min(1, u) * Math.PI * 0.9) * (3.4 + 2.2 * e.bend) * e.size, s = e.seed * 9, o = sub(e.node[i], e.dir);
      p.f(`uAx[${i}]`, dot(o, tx) * r0 + bow * Math.sin(u * 5.2 - e.age * 1.15 + s), dot(o, tz) * r0 + bow * Math.cos(u * 4.3 - e.age * 0.93 + s * 1.7), wide(e, u), 0);
    }
    p.f('uA', e.reach, e.dust, e.wheel, e.body).f('uB', e.wet, e.flash, e.flashAt * e.tall, bound(e));
    // Bolts, fire and lava beside it; the dark of a thunderstorm above it.
    const mid = mul(e.dir, r0 + e.tall * 0.45), lit = [0, 0, 0], c: Vec3 = [0, 0, 0]; let sum = 0;
    for (const l of f.lights) {
      if (inner.has(l)) continue;
      const v = sub(l.pos, mid), z = dot(v, v) / (l.radius * l.radius); if (z >= 1 || l.radius < 40) continue;
      const k = ((1 - z) * (1 - z)) / (1 + 14 * z) * 0.55, w = k * (l.color[0] + l.color[1] + l.color[2]), n = 1 / Math.max(1, len(v));
      for (let i = 0; i < 3; i++) c[i] += l.color[i] * k; lit[0] += dot(v, tx) * n * w; lit[1] += dot(v, e.dir) * n * w; lit[2] += dot(v, tz) * n * w; sum += w;
    }
    const m = Math.max(1e-3, Math.hypot(lit[0], lit[2])), top = Math.max(1, Math.max(...c) / 2.2), shade = f.omens.reduce((k, o) => (o.kind === 'storm' ? Math.max(k, o.power * smooth(130, 60, arc(o.dir, e.dir))) : k), 0);
    p.f('uBeam', sum > 0 ? lit[0] / m : 0, 0, sum > 0 ? lit[2] / m : 0, shade).v3('uBeamC', mul(c, 1 / top));
  };
  const bound = (e: Twist): number => Math.hypot(e.tall * 0.5 + 33, 58 + 35 * (e.size - 1)) + 14 + 0.35 * arc(e.node[LINKS], e.dir);
  for (let i = 0; i <= MOST; i++) kit.volumes.push({ // one more than may live: the one that has to go is still being drawn up
    program,
    bounds: () => { const e = live[i]; return e ? { pos: mul(e.dir, R + e.h + e.tall * 0.5), radius: bound(e) } : null; },
    set: (p, f) => uniforms(p, live[i], f),
  });
  const chaff: Drawable = {
    name: 'twister.bits',
    opaque(f, vp) {
      for (const e of live) {
        if (e.dust < 0.05 || away(f, mul(e.dir, R + e.h)) > 190) continue;
        bits.use(); kit.renderer.bindLit(bits, f); uniforms(bits, e, f);
        bits.m4('uVP', vp).v3('uEye', f.cam.pos).f('uPix', (2 * Math.tan(f.cam.fovY / 2)) / f.height);
        gl.disable(gl.CULL_FACE); gl.bindVertexArray(none); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, BITS); gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
      }
    },
  };

  /** Where the axis is at height y above the foot (unit vector). */
  const spine = (e: Twist, y: number): Vec3 => { const s = clamp(y / e.tall, 0, 1.12) * LINKS, i = Math.min(NODES - 2, Math.floor(s)); return norm(mix3(e.node[i], e.node[i + 1], s - i)); };
  const pull = (e: Twist) => (p: Vec3): Vec3 => {
    const up = norm(p), y = len(p) - R - e.h;
    if (y > e.tall + 24 || y < -8) return [0, 0, 0];
    const c = spine(e, y), o = mul(tangent(sub(up, c), up), R + e.h), r = len(o), span = 36 * e.size, k = e.body * e.reach * smooth(span, span * 0.5, r);
    if (k <= 0) return [0, 0, 0];
    const out: Vec3 = r > 0.05 ? mul(o, 1 / r) : tangent([1, 0, 0], up), round = cross(up, out), core = 5 * e.size, v = 35;
    const inn = ((v * v * r) / (r * r + core * core)) * smooth(e.tall + 12, e.tall * 0.7, y), lift = (GRAVITY + 11) * smooth(26 * e.size, 9 * e.size, r) * smooth(e.tall + 6, e.tall * 0.55, y);
    return mul(mad(mad(mul(round, 25), out, -inn), up, lift), k);
  };
  /** Speed of the wind at a place beside the funnel, for things that are just being torn loose. */
  const wind = (e: Twist, p: Vec3, v: number, rise: number): Vec3 => { const up = norm(p), o = norm(tangent(sub(up, e.dir), up)); return mad(mad(mul(cross(up, o), v), up, rise), o, -3); };

  function tear(e: Twist, f: Frame): void {
    const deb = kit.debris, r = 7 * e.size, d = e.dir;
    const felled = kit.uproot(d, r), broken = kit.wreck(d, r + 2);
    if (felled.length) trees = true;
    for (const t of felled.slice(0, 14)) deb.toss('tree', t.pos, wind(e, t.pos, rnd(9, 16), rnd(9, 15)), t.size);
    for (const b of broken.slice(0, 4)) {
      const up = norm(b.pos), side = norm(tangent([rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)], up)), put = (y: number, s: number): Vec3 => mad(mad(b.pos, up, y), rotate(side, up, Math.random() * 6.283), s);
      const big = clamp(b.size / 5.5, 0.6, 2.2);
      for (let i = 0; i < 5 * big; i++) { const q = put(rnd(2.5, 4.5) * big, rnd(0.3, 2) * big); deb.toss('roof', q, wind(e, q, rnd(8, 16), rnd(10, 18)), rnd(2.2, 3.6)); }
      for (let i = 0; i < 10 * big; i++) { const q = put(rnd(0.6, 3.5) * big, rnd(0.5, 2.6)); deb.toss('plank', q, wind(e, q, rnd(8, 18), rnd(6, 16)), rnd(1.4, 2.9)); }
      for (let i = 0; i < 2; i++) { const q = put(0.8, rnd(1, 3)); deb.toss(i ? 'barrel' : 'fence', q, wind(e, q, rnd(8, 15), rnd(7, 13)), i ? 0.9 : 2.1); }
      kit.emit({ kind: DUST, shape: RING, count: 60, pos: b.pos, size: 2.5, vel: [0, 0, 0], spread: 2, up: 5, out: 3, life: 3.4, scale: 1.7, tint: 1 });
    }
    // Something is always lying about.
    for (let n = e.own < 42 ? 3 : 1; n > 0 && e.own < 90 && (e.nextToss -= 1) <= 0; n--) { // at first three at a time: the air has to be full soon
      e.nextToss = e.own < 48 ? 0 : 2; e.own++;
      const q0 = norm(mad(d, rotate(norm(tangent([0.3, 0.8, 0.5], d)), d, Math.random() * 6.283), ((e.own % 3 ? rnd(6, 13) : rnd(2, 8)) * e.size) / R)), g = f.sim.ground(q0), q = mul(q0, R + g.h + Math.max(0, g.water) + 1.2), x = Math.random();
      const kind = g.water > 0.4 ? (x < 0.3 ? 'boat' : x < 0.4 ? 'barrel' : 'plank') : x < 0.32 ? 'plank' : x < 0.42 ? 'fence' : x < 0.48 ? 'stone' : x < 0.54 ? 'barrel' : x < 0.78 ? 'roof' : trees ? 'plank' : 'tree';
      deb.toss(kind, q, wind(e, q, rnd(11, 18), rnd(9, 15)), kind === 'tree' ? rnd(5, 8.5) : kind === 'boat' ? 4.3 : kind === 'roof' ? rnd(2.6, 4.8) : kind === 'stone' ? rnd(0.6, 1.4) : kind === 'barrel' ? 0.95 : rnd(2, 3.4));
    }
  }

  return {
    id: 'twister', drawables: [chaff],
    use(at, first, f) {
      const d = norm(at);
      if (first) {
        // Pressing on a funnel, or right beside it, takes hold of that one again.
        const same = live.find((o) => o.free < FREE && arc(o.dir, d) < 34 * o.size);
        if (same) { live.splice(live.indexOf(same), 1); live.push(same); same.goal = d; same.held = true; same.free = 0; return; }
        if (live.length > MOST) { const o = live.shift()!; kit.bus.emit('power', { tool: 'twister', phase: 'end', pos: mul(o.dir, R + o.h), power: 0 }); }
        if (live.length >= MOST) live[0].free = Math.max(live[0].free, FREE);
        for (const o of live) o.held = false;
        const g = f.sim.ground(d), e: Twist = {
          dir: d, vel: [0, 0, 0], goal: d, age: 0, held: true, free: 0, size: scaleAt(f.zoom), seed: rnd(0, 6), node: Array.from({ length: NODES }, () => d), h: g.h + Math.max(0, g.water), tall: 50, wet: g.water > 0.6 ? 1 : 0,
          reach: 0, dust: 0.25, wheel: 0.05, body: 0, struck: false, flash: 0, flashAt: 0.7, nextFlash: 1.6, nextToss: 0, nextTear: 0.4, own: 0, bend: 0,
        };
        live.push(e);
        kit.bus.emit('power', { tool: 'twister', phase: 'gather', pos: mul(d, R + e.h), power: 1 });
        // The ground answers at once.
        const pos = mul(d, R + e.h + 0.5);
        if (e.wet > 0.5) kit.emit({ kind: SPRAY, shape: RING, count: 260, pos, size: 6 * e.size, vel: [0, 0, 0], spread: 2, up: 6, out: 2, life: 1.4, scale: 0.7 });
        else kit.emit({ kind: DUST, shape: RING, count: 90, pos, size: 6 * e.size, vel: [0, 0, 0], spread: 1.5, up: 3.5, out: 2.5, life: 2.2, scale: 1.3 });
        return;
      }
      const e = live[live.length - 1];
      if (e) { e.goal = d; e.held = true; e.free = 0; }
    },
    update(f: Frame) {
      const w = f.sim.world, dt = f.dt;
      shakeIn -= dt;
      for (let i = live.length - 1; i >= 0; i--) {
        const e = live[i];
        e.age += dt;
        if (!e.held) e.free += dt;
        const done = smooth(FREE, FREE + FADE, e.free), old = i < live.length - 1 && live.length >= MOST ? 1 : 0; e.free += old * dt * 2;
        if (e.free > FREE + FADE + 0.4) { live.splice(i, 1); kit.bus.emit('power', { tool: 'twister', phase: 'end', pos: mul(e.dir, R + e.h), power: 0 }); continue; }
        // The foot runs after the hand; let go, it wanders.
        const gap = tangent(sub(e.goal, e.dir), e.dir), dist = arc(e.goal, e.dir), going = smooth(0.35, 1.2, e.age);
        let want: Vec3;
        if (e.held) want = dist > 0.05 ? mul(norm(gap), Math.min(28 * Math.sqrt(e.size), dist / 0.3) * going) : [0, 0, 0];
        else { const v = len(e.vel), a = (Math.sin(e.age * 0.63 + e.seed) + Math.sin(e.age * 0.27 + e.seed * 2.1)) * 0.9 * dt, base = v > 0.5 ? mul(e.vel, 1 / v) : norm(tangent([0.6, 0.1, -0.7], e.dir)); want = mul(rotate(base, e.dir, a), (8.5 + 2.5 * Math.sin(e.age * 0.5)) * (1 - done)); }
        e.vel = tangent(mix3(e.vel, want, 1 - Math.exp(-dt * (e.held ? 5 : 1.6))), e.dir);
        e.dir = norm(mad(e.dir, e.vel, dt / (R + e.h)));
        e.node[0] = e.dir;
        for (let k = 1; k < NODES; k++) {
          const n = norm(mix3(e.node[k], e.node[k - 1], 1 - Math.exp(-dt / 0.15))), off = arc(n, e.node[k - 1]), max = 6.5 * e.size;
          e.node[k] = off > max ? norm(mix3(e.node[k - 1], n, max / off)) : n;
        }
        e.bend += (Math.min(1, len(e.vel) / 25) - e.bend) * (1 - Math.exp(-dt));
        const g = f.sim.ground(e.dir), top = g.h + Math.max(0, g.water);
        e.h += (top - e.h) * (1 - Math.exp(-dt * 9)); e.tall = clamp(54 - e.h, 30, 62) * (1 + 0.12 * (e.size - 1));
        e.wet += ((g.water > 0.6 ? 1 : 0) - e.wet) * (1 - Math.exp(-dt * 2.5));
        // Three acts: dust at once, the wheel gathers, the funnel comes down; at the end it is drawn up again.
        e.wheel = smooth(0, 1.1, e.age) * (1 - smooth(0.4, 1, done)); e.body = smooth(0.05, 0.75, e.age) * (1 - done * 0.75) * (1 - smooth(0.85, 1, done));
        e.reach = smooth(0.15, 1.12, e.age) * (1 - smooth(0, 0.85, done)); e.dust = Math.max(0.22 * smooth(0, 0.12, e.age), smooth(0.6, 1.7, e.age)) * (1 - smooth(0.1, 0.8, done));
        const at = mul(e.dir, R + e.h), dcam = away(f, at), power = e.body * e.reach;
        if (!e.struck && e.reach > 0.97) { e.struck = true; kit.bus.emit('power', { tool: 'twister', phase: 'strike', pos: at, power: 1 }); kit.bus.emit('shake', { amount: 0.5 * smooth(180, 20, dcam) }); }
        if (dt <= 0) continue;
        w.rain(norm(e.node[LINKS]), 46 * e.size, 0.34 * e.wheel, 2); for (const c of (f.sim as SimX).cells) if (c.own) c.next = 5; // a shower: the dark comes from the funnel, the lightning from inside it
        if (power > 0.25) {
          w.strip(e.dir, 6.5 * e.size, power, 0.12);
          if (e.wet > 0.4) w.press(e.dir, 7 * e.size, -2.2 * power);
          e.nextTear -= dt; if (e.nextTear <= 0) { e.nextTear = 0.13; tear(e, f); }
          // Grit thrown off the rim, tangentially.
          for (let k = 0; k < 2; k++) {
            const a = Math.random() * 6.283, o = rotate(norm(tangent([0.3, 0.8, 0.5], e.dir)), e.dir, a), r = rnd(4, 8) * e.size, p = norm(mad(e.dir, o, r / R)), v = mad(mul(cross(e.dir, o), rnd(14, 24)), e.dir, rnd(2, 8));
            if (e.wet > 0.5) kit.emit({ kind: SPRAY, shape: RING, count: 420 * dt, pos: p, size: 1.6 * e.size, vel: v, spread: 3, up: 7, life: 1.5, scale: 0.55 });
            else { kit.emit({ kind: CLOD, shape: RING, count: 520 * dt, pos: p, size: 1.8 * e.size, vel: v, spread: 4, up: 8, life: 2.2, scale: 0.06 * e.size }); if (k) kit.emit({ kind: DUST, shape: RING, count: 26 * dt * e.size, pos: p, size: 3 * e.size, vel: mul(v, 0.8), spread: 2, up: 3, life: 3.2, scale: 1.5 * e.size }); }
          }
          if (shakeIn <= 0 && dcam < 90) { shakeIn = 0.12; kit.bus.emit('shake', { amount: 0.16 * smooth(90, 8, dcam) * power }); }
        }
        // Lightning inside, now and then.
        e.flash *= Math.exp(-dt * 9); e.nextFlash -= dt;
        if (e.nextFlash <= 0 && power > 0.4) { e.nextFlash = Math.random() < 0.5 ? rnd(0.07, 0.16) : rnd(1.1, 2.8); e.flash = rnd(0.5, 1.1); e.flashAt = rnd(0.45, 0.95); }
        if (e.flash > 0.03) { const l = { pos: mul(spine(e, e.flashAt * e.tall), R + e.h + e.flashAt * e.tall), color: mul([0.72, 0.82, 1], 4.5 * e.flash), radius: 90 }; inner.add(l); f.lights.push(l); }
      }
      for (const e of live) e.held = false; // use() says so again next frame while the button is down
    },
    omens(): Omen[] {
      return live.map((e) => {
        const power = clamp(e.body * Math.max(0.35, e.reach), 0, 1);
        return { kind: 'twister', dir: e.dir, pos: mul(spine(e, e.tall * 0.4), R + e.h + e.tall * 0.4), radius: 9 * e.size, reach: 140 * Math.sqrt(e.size), power, age: e.age, phase: e.age < 1 ? 'coming' : e.free > FREE ? 'after' : 'now', pull: pull(e) };
      });
    },
  };
};
void add;
