/**
 * A mountain breaks out of the ground, bursts at the top and runs over. One press, about eighteen seconds:
 * glowing cracks -> the cone climbs, dust running down its flanks -> the summit goes -> ash column, fountain, bombs, rivers of lava -> a mountain that
 * stays, with a red throat. Holding the button keeps it erupting, and stronger.
 */
import { type Drawable, type Frame, MIGHT, type Omen, R } from '../contracts';
import { Jets, type Throw } from '../fx/jets';
import { BALL, CLOD, DISC, DROP, DUST, EMBER, FIRES, FLAME, FLASH, RING, SMOKE, SPARK, STEAM } from '../fx/particles';
import { FULLSCREEN_VS, Program } from '../gl/gl';
import { clamp, cross, dot, invert, len, mad, mix3, mul, norm, rotate, sub, tangent, type Mat4, type Vec3 } from '../math';
import { VILLAGES } from '../world/gen';
import { arc, type Kit, type MakePower, rnd, smooth } from './kit';

const BIRTH = 3.4; // s from the press to the burst
const RUN = 11.5; // s of full eruption (holding adds to it)
const REST = 110; // s after which it is only a mountain
const Z: Vec3 = [0, 0, 0], WIND: Vec3 = norm([0.2, 1, 0.1]);

/** Molten rock as the eye sees it by day: deep red, orange, and yellow only where it is hottest (a black body would wash out to white). */
const LAVA = 'vec3 lava(float t) { t = max(t, 0.0); float h = max(t - 0.78, 0.0) / 0.6; return vec3(5.2, 0.72, 0.035) * t * t * t + vec3(5.5, 3.1, 0.55) * h * h; }';
const HASH = `
uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 h3(int a, int b, int c) { return vec3(pcg(uvec3(a + 9000, b + 9000, c + 9000)) >> 8u) / 16777216.0; }`;

// ---- The ash column, the shock and the clouds that race down the slopes: one distance field, marched with the other clouds.
const COLUMN = `
uniform vec3 uO, uUp, uTx, uTz; uniform vec2 uLean; uniform vec4 uBolt[2]; // uBolt: local place, brightness
uniform float uPow, uTop, uHead, uSpread, uNeck, uWorn, uSurge, uSh, uSoil, uFront, uMid, uReach, uSize, uDim;
float yc, ra, rb;
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
/** Signed distance (m, before scaling) to the billowing surface. ga = height above the ground; lump = height of the billow; low = 1 in the ground clouds. */
float cloud(vec3 q, float ga, int detail, out float lump, out float low) {
  float y = q.y; vec2 x = q.xz - uLean * (y * abs(y) * 0.0011); float rho = length(x); vec2 az = rho > 1e-4 ? x / rho : vec2(1.0, 0.0), k = vec2(rho - ra, y - yc);
  float all = 1e3, amp = 1.0; low = 0.0; lump = 0.0;
  if (uTop > 1.0) {
    float cap = length(k * vec2(1.0, 1.12)) - rb, dome = length(vec2(rho, k.y * (k.y > 0.0 ? 1.45 : 2.2))) - ra - rb * 0.42;
    float rn = uNeck * (8.0 + 0.29 * y + min(5.5, max(y, 0.0) * 0.10) * sin(y * 0.095 - uAge * 3.6));
    all = smin(smin(cap, dome, 13.0), max(rho - rn, max(y - yc, -9.0 - y)), 13.0);
  }
  if (uSh > 0.1) {
    float pr = smoothstep(uSurge - 46.0, uSurge - 12.0, rho), n = length(vec2(max(rho - uSurge + uSh, 0.0), max(ga, 0.0))) - uSh * pr + (1.0 - pr) * 10.0;
    low = smoothstep(6.0, -6.0, n - all); amp = mix(1.0, 0.40 * clamp(uSh / 8.6, 0.30, 1.0), low); all = smin(all, n, 6.0);
  }
  if (all > 17.0) return all - 13.0;
  float up = (1.0 - low) * smoothstep(yc - rb - 16.0, yc - rb * 0.4, y), yy = max(y, 0.0), fine = 1.2 * exp(-yy / 30.0), wide = 48.0 / (ra + rb + 8.0); vec4 A = vec4(0.0), B = vec4(0.0); float C = 0.0;
  for (int i = 0; i < 2; i++) {
    float ph = fract(uAge / 2.7 + 0.5 * float(i)), w = 1.0 - abs(ph * 2.0 - 1.0), s = (ph - 0.5) * 2.7; if (w < 0.02) continue;
    float an = (ph - 0.5) * 3.3 * up * exp(-dot(k, k) / (rb * rb * 3.0)), sn = sin(an), cs = cos(an); vec2 kr = vec2(k.x * cs - k.y * sn, k.x * sn + k.y * cs);
    vec3 head = vec3(az.x * (ra + kr.x), kr.y, az.y * (ra + kr.x)) * wide;
    vec3 stem = vec3(x.x * (1.0 + fine) - az.x * 5.0 * s, y + 36.0 * (1.0 - exp(-yy / 30.0)) - 30.0 * s, x.y * (1.0 + fine) - az.y * 5.0 * s);
    vec3 race = vec3(x.x - az.x * 15.0 * s, y - (4.0 - 9.0 * smoothstep(40.0, 0.0, rho)) * s, x.y - az.y * 15.0 * s) * 1.75;
    vec3 P = mix(mix(stem, head, up), race, low) + uSeed * 17.0 + float(i) * 31.7;
    vec4 a = textureLod(uNoise, P * 0.0098, 0.0); A += a * w;
    if (detail > 0) { vec4 b = textureLod(uNoise, P * 0.029 + a.g * 0.10, 0.0); B += b * w; if (detail > 1) C += textureLod(uNoise, P * 0.085 + b.g * 0.1, 0.0).r * w; }
  }
  lump = (A.r - 0.5) * 38.0 + (A.g - 0.5) * 9.0; if (detail > 0) lump += (B.r - 0.5) * 17.0; if (detail > 1) lump += (B.b - 0.5) * 6.0 + (C - 0.5) * 4.5;
  return all - lump * amp / (1.0 + fine * (1.0 - up) * (1.0 - low)) + uWorn + 1.0;
}
vec3 sunAt(float y) { vec3 p = uO + uUp * y * uSize; float r = length(p), h = max(r - ${R}.0, 0.0); return lit_sunE(h, dot(p / r, uSun)) * lit_far(textureLod(uFar, p / r, 0.0), h + 0.5); }
vec3 skyOver(float y) { vec3 p = uO + uUp * y * uSize; float r = length(p), h = max(r - ${R}.0, 0.0), mu = dot(p / r, uSun); return lit_sky(h, mu, 0.0) + uMoonE * 0.22 + vec3(0.0030, 0.0042, 0.0080); }
void main() {
  vec3 d; float far; ray(d, far); o = vec4(0.0); vec3 col = vec3(0.0); float T = 1.0, mt = 0.0, mw = 0.0;
  vec3 sunLo = sunAt(12.0), sunHi = sunAt(150.0), skyLo = skyOver(12.0), skyHi = skyOver(150.0);
  // The pressure front: a thin veil of condensation.
  if (uFront > 1.0 && uFront < 250.0) {
    vec3 w = uCam - uO; float b = dot(w, d), c = dot(w, w) - uFront * uFront, h = b * b - c;
    if (h > 0.0) { h = sqrt(h); float limb = 1.0 - h / uFront; for (int i = 0; i < 2; i++) { float t = -b + (i == 0 ? -h : h); if (t > 0.0 && t < far) { vec3 p = uCam + d * t; float alt = length(p) - ${R}.0, k = (pow(limb, 5.0) * 0.36 + 0.015) * smoothstep(0.0, 0.10, h / uFront); k *= smoothstep(250.0, 60.0, uFront) * smoothstep(-2.0, 10.0, alt) * smoothstep(6.0, 26.0, uFront) * exp(-max(alt, 0.0) / 90.0); col += T * k * (sunHi * 0.5 + skyHi + vec3(0.9, 0.35, 0.12) * 0.25); T *= 1.0 - k; } } }
  }
  vec3 mid = uO + uUp * uMid; float b = dot(uCam - mid, d), c = dot(uCam - mid, uCam - mid) - uReach * uReach, h = b * b - c;
  if (h > 0.0) {
    h = sqrt(h); float t = max(0.0, -b - h), t1 = min(far, -b + h); yc = uTop - uHead; ra = uSpread; rb = uHead;
    vec3 S = vec3(dot(uSun, uTx), dot(uSun, uUp), dot(uSun, uTz)), D = vec3(dot(d, uTx), dot(d, uUp), dot(d, uTz)), w0 = uCam - uO, C0 = vec3(dot(w0, uTx), dot(w0, uUp), dot(w0, uTz));
    float mu = dot(d, uSun), phase = 0.75 + 0.9 * pow(0.5 + 0.5 * mu, 6.0); t += grain() * 2.0 * uSize;
    for (int i = 0; i < 88 && T > 0.02 && t < t1; i++) {
      vec3 p = uCam + d * t, q = (C0 + D * t) / uSize; float l = length(p), ga = 99.0; if (uSh > 0.1 && l < 380.0) ga = (l - ${R}.0 - textureLod(uSurf, p, 0.0).r) / uSize;
      float lump, low, e = cloud(q, ga, 2, lump, low);
      if (e > 0.25) { t += clamp(e * 0.6, 0.9, 40.0) * uSize; continue; }
      float dt = (e > -1.6 ? 1.05 : 2.4) * uSize + t * 0.003, x, z, den = smoothstep(0.25, -2.2, e), k = 1.0 - exp(-den * 0.70 * mix(1.0, smoothstep(4.0, 30.0, t), low) * dt / uSize);
      vec3 sun = mix(sunLo, sunHi, clamp(q.y / 150.0, 0.0, 1.0)), sky = mix(skyLo, skyHi, clamp(q.y / 150.0, 0.0, 1.0));
      float ls = clamp((cloud(q + S * 2.6, ga + S.y * 2.6, 1, x, z) - e) / 2.6 * 0.75 + 0.20, 0.0, 1.0), lu = clamp((cloud(q + vec3(0, 3.4, 0), ga + 3.4, 1, x, z) - e) / 3.4 * 0.6 + 0.45, 0.0, 1.0);
      float s1 = cloud(q + S * 9.0, ga + S.y * 9.0, 0, x, z), s2 = cloud(q + S * 24.0, ga + S.y * 24.0, 0, x, z), shade = exp(-max(0.0, -s1 - 1.0) * 0.16 - max(0.0, -s2 + 2.0) * 0.07) * 0.94 + 0.06;
      float open = smoothstep(-12.0, 9.0, lump), crack = smoothstep(1.5, -10.0, lump + 1.0), deep = clamp((-e - 0.5) / 9.0, 0.0, 1.0);
      vec3 alb = mix(mix(vec3(0.020, 0.018, 0.018), vec3(0.085, 0.077, 0.073), open * 0.5 + 0.5 * smoothstep(60.0, 210.0, q.y)), mix(vec3(0.115, 0.100, 0.090), vec3(0.42, 0.32, 0.225), uSoil), low);
      vec3 L = alb * (sun * ls * shade * phase + (sky * (0.15 + 0.85 * lu) + (sun * 0.10 + sky * 0.3) * (1.0 - lu) * 0.5) * (0.12 + open * open));
      // Fire from below: the throat shines through the cracks, the fountain lights every fold that looks down at it.
      float hot = uPow * exp(-max(q.y, 0.0) / 24.0) * (1.0 - low); vec3 fd = q - vec3(0.0, 14.0, 0.0);
      L += vec3(5.0, 0.80, 0.05) * pow(hot * (1.25 * crack + 0.5 * deep), 2.0) * 1.6 * uDim + alb * vec3(1.0, 0.27, 0.045) * uPow * uDim * mix(1.0, 0.4, low) * (24.0 / (1.0 + dot(fd, fd) / 420.0) * (0.12 + 0.88 * (1.0 - lu)) + 9.0 / (1.0 + dot(fd, fd) / 5200.0) * (0.08 + 0.92 * (1.0 - lu) * (1.0 - lu))) * (0.12 + open);
      for (int j = 0; j < 2; j++) { vec3 v = q - uBolt[j].xyz; L += (alb + 0.03) * vec3(0.62, 0.66, 1.0) * uBolt[j].w * (0.25 + open) / (1.0 + dot(v, v) / 160.0); }
      col += T * k * L; T *= 1.0 - k; mt += t * k * T; mw += k * T; t += dt;
    }
  }
  float al = 1.0 - T; if (al < 0.003) discard;
  col = applyAir(col / al, uCam + d * (mw > 0.0 ? mt / mw : min(far, 200.0))) * al; o = vec4(col, al);
}`;

// ---- Lava. A river is a line on the ground, found step by step on the way down; the vertex shader lays the skin over the live terrain.
const PTS = 96, ROWS = 24, STEP = 1.5, ACROSS = 12, ALONG = 128, ARMS = 5;
const LAVA_VS = `#version 300 es
precision highp float; precision highp int; precision highp samplerCube; precision highp sampler2D;
uniform mat4 uVP; uniform sampler2D uPath; uniform samplerCube uSurf; uniform vec3 uEye; uniform float uLen, uSink; uniform int uRow; out vec3 vP, vN, vT; out vec4 vQ;
vec4 pt(int i) { return texelFetch(uPath, ivec2(clamp(i, 0, ${PTS - 1}), uRow), 0); }
float hgt(vec3 d) { return textureLod(uSurf, d, 0.0).r; }
void main() {
  int ix = gl_VertexID % ${ACROSS + 1}, iy = gl_VertexID / ${ACROSS + 1}; float x = float(ix) / ${ACROSS}.0 * 2.0 - 1.0, u = float(iy) / ${ALONG}.0, s = uLen * (1.0 - pow(1.0 - u, 1.35)), k = s / ${STEP.toFixed(2)}; int i = int(k); float f = k - float(i);
  vec4 a = pt(i - 1), b = pt(i), c = pt(i + 1), e = pt(i + 2), q = 0.5 * (2.0 * b + (c - a) * f + (2.0 * a - 5.0 * b + 4.0 * c - e) * f * f + (3.0 * b - a - 3.0 * c + e) * f * f * f);
  vec3 up = normalize(q.xyz), t = c.xyz - b.xyz + (e.xyz - a.xyz) * 0.35; t = normalize(t - up * dot(t, up)); vec3 sd = cross(up, t);
  float n = clamp((uLen - s) / (q.w * 1.25), 0.0, 1.0), nose = sqrt(max(0.0, 1.0 - (1.0 - n) * (1.0 - n))), w = q.w * nose * (0.55 + 0.45 * smoothstep(0.0, 7.0, s));
  vec3 d = normalize(up + sd * x * w / ${R}.0); float bulge = pow(max(0.0, 1.0 - x * x), 0.6), thick = (0.55 + 0.26 * q.w) * bulge * nose, r = ${R}.0 + hgt(d) + thick - 0.05 - uSink * 2.6 + distance(d * ${R}.0, uEye) * 0.0025;
  const float E = 0.0035; float hx = (hgt(d + sd * E) - hgt(d - sd * E)) / (2.0 * E * ${R}.0), hy = (hgt(d + t * E) - hgt(d - t * E)) / (2.0 * E * ${R}.0);
  vN = normalize(d - sd * (hx - x * 0.75) - t * (hy - 0.9 * (1.0 - nose))); vT = t; vP = d * r; vQ = vec4(s, x, w, uLen - s); gl_Position = uVP * vec4(vP, 1.0);
}`;
const lavaFs = (lit: string): string => `#version 300 es
precision highp float; precision highp int; precision highp sampler3D; ${lit}
in vec3 vP, vN, vT; in vec4 vQ; out vec4 o; uniform sampler3D uNoise; uniform float uAdv, uCool, uSeed, uDim; ${LAVA}
void main() {
  float s = vQ.x, x = vQ.y, w = vQ.z, behind = vQ.w, x2 = x * x, m = uAdv - s + 0.24 * x2 * s; // m: the piece of lava itself; the middle runs ahead, so bands bend into arrows
  vec3 P = vec3(m, x * w, uSeed * 7.3); float lod = log2(max(length(fwidth(P.xy)) * 0.075 * 96.0, 1.0));
  vec4 a = textureLod(uNoise, P * vec3(0.050, 0.075, 1.0), lod), b = textureLod(uNoise, P * vec3(0.135, 0.19, 1.0) + a.g * 0.12, lod + 1.4), c = textureLod(uNoise, P * vec3(0.37, 0.48, 1.0) + b.g * 0.1, lod + 2.9);
  float thread = textureLod(uNoise, vec3(m * 0.011, x * w * 0.26, uSeed * 3.1), lod).g * 0.6 + textureLod(uNoise, vec3(m * 0.031, x * w * 0.62, uSeed * 5.7), lod + 1.2).g * 0.4; // drawn out by the flow
  float plate = a.r * 0.44 + b.r * 0.34 + c.r * 0.22, old = clamp(0.24 + 0.55 * smoothstep(3.0, 70.0, s) + 0.62 * x2 * x2 + uCool * 0.30 - 0.50 * smoothstep(8.0, 0.5, behind), 0.0, 0.95); // it crusts over, but red cracks stay to the end
  float lo = 0.63 - 0.40 * old, skin = smoothstep(lo - 0.030, lo + 0.035, plate), rim = smoothstep(lo - 0.15, lo, plate) * (1.0 - skin);
  float T = 1.00 - 0.24 * old - 0.30 * rim - uCool * 0.46 + (1.5 - 0.75 * uCool) * (thread - 0.5) + 0.30 * (c.r - 0.5) + 0.05 * sin(uTime * 2.3 + m * 0.7);
  vec3 up = normalize(vP), sd = normalize(cross(up, vT)), n = normalize(vN + (vT * (b.g - 0.5) + sd * (b.a - 0.5)) * 1.5 * skin + (vT * (c.g - 0.5) + sd * (c.a - 0.5)) * 0.9);
  vec3 rock = litSurface(vP + up * 0.1, n, mix(vec3(0.020, 0.018, 0.018), vec3(0.060, 0.052, 0.050), smoothstep(lo, lo + 0.25, plate)), 0.62, 0.0, 0.5 + 0.5 * smoothstep(lo, lo + 0.12, plate));
  vec3 c0 = rock * skin + (lava(T) * mix(1.0, 0.012, skin) + lava(0.62 * (1.0 - uCool)) * skin * (1.0 - smoothstep(lo, lo + 0.10, plate)) * 0.6) * uDim;
  o = vec4(applyAir(c0, vP), 0.25);
}`;

// ---- The skin of the mountain: glowing cracks that run out over the grass, then black rock spreading over them. Lies on the live terrain.
const RINGS = 120, SPOKES = 240;
const SKIN_VS = `#version 300 es
precision highp float; precision highp int; precision highp samplerCube;
uniform mat4 uVP; uniform samplerCube uSurf; uniform vec3 uDir, uTx, uTz, uEye; uniform float uRad; out vec3 vP; out vec3 vL;
void main() {
  int ix = gl_VertexID % ${SPOKES + 1}, iy = gl_VertexID / ${SPOKES + 1}; float a = float(ix) / ${SPOKES}.0 * 6.2831853, r = uRad * pow(float(iy) / ${RINGS}.0, 1.15);
  vec3 d = normalize(uDir * cos(r / ${R}.0) + (uTx * cos(a) + uTz * sin(a)) * sin(r / ${R}.0)); vec4 s = textureLod(uSurf, d, 0.0); vL = vec3(vec2(cos(a), sin(a)) * r, smoothstep(1.6, 0.1, s.g));
  vP = d * (${R}.0 + s.r + max(s.g, 0.0) + 0.20 + distance(d * ${R}.0, uEye) * 0.0035); gl_Position = uVP * vec4(vP, 1.0);
}`;
const skinFs = (lit: string): string => `#version 300 es
precision highp float; precision highp int; precision highp sampler3D; ${lit}
in vec3 vP, vL; out vec4 o; uniform sampler3D uNoise; uniform float uOpen, uGlow, uSeed, uRad, uAsh, uGone, uSpit, uDim; ${LAVA} ${HASH}
float web(vec2 p, int k) { // distance to the nearest border between cells
  ivec2 c = ivec2(floor(p)); vec2 f = fract(p); float a = 9.0, b = 9.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) { vec2 q = vec2(i, j) + h3(c.x + i, c.y + j, k).xy * 0.9 + 0.05 - f; float r = dot(q, q); if (r < a) { b = a; a = r; } else if (r < b) b = r; }
  return sqrt(b) - sqrt(a);
}
void main() {
  vec2 L = vL.xy; float m = length(L), r = m / uRad; if (r > 0.995 || vL.z < 0.05) discard; vec4 n = textureLod(uNoise, vec3(L * 0.031, uSeed), 0.0), n2 = textureLod(uNoise, vec3(L * 0.11, uSeed + 0.3), 0.0);
  float px = length(fwidth(vP)), lod = log2(max(px * 96.0, 1e-4)); vec4 g1 = textureLod(uNoise, vP * 0.060, max(lod - 4.06, 0.0)), g2 = textureLod(uNoise, vP * 0.21 + g1.g * 0.1, max(lod - 2.25, 0.0)), g3 = textureLod(uNoise, vP * 0.83, max(lod - 0.27, 0.0));
  // Cracks
  vec2 p = L + (n.ga - 0.5) * 7.0 + (n2.ga - 0.5) * 2.2; float q = length(fwidth(L)) * 0.8, reach = uOpen * (0.72 + 0.6 * (n.r - 0.3)), live = smoothstep(reach, reach - 0.22, r) * vL.z * step(0.01, uGlow), c = 0.0, halo = 0.0;
  if (live > 0.0) { float w1 = web(p / 7.5, 3) * 4.1, w2 = web(p / 2.6, 5) * 1.43, wide = (0.55 * (1.0 - r) + 0.10) * live * (0.32 + 1.25 * smoothstep(0.36, 0.62, n.r * 0.5 + n2.r * 0.5)); c = max(smoothstep(wide + q, wide * 0.25, w1) * min(1.0, wide * 6.0), smoothstep(wide * 0.45 + q, 0.0, w2) * smoothstep(0.75, 0.2, r) * 0.7 * live); halo = exp(-w1 * 1.3) * live * (1.0 - r); }
  // Black rock: how far it has spread; a ragged rim
  float cover = smoothstep(0.10, -0.10, r + (n.r - 0.5) * 0.42 + (g2.r - 0.5) * 0.22 - uAsh) * vL.z, keep = max(cover, max(c, halo * 0.5) * min(1.0, uGlow * 2.0)) * (1.0 - uGone); if (keep < 0.03 + 0.94 * lit_noise()) discard;
  vec3 d = normalize(vP), t1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))), t2 = cross(d, t1); const float E = 0.0022;
  vec3 gr = (t1 * (textureLod(uSurf, d + t1 * E, 0.0).r - textureLod(uSurf, d - t1 * E, 0.0).r) + t2 * (textureLod(uSurf, d + t2 * E, 0.0).r - textureLod(uSurf, d - t2 * E, 0.0).r)) / (2.0 * E * ${R}.0), nn = normalize(d - gr); float flat1 = dot(nn, d);
  // Grooves run down from the summit; between them ropes and clinker.
  vec2 az = L / max(m, 0.1); vec4 gu = textureLod(uNoise, vec3(az * 2.1 * (0.7 + 0.3 * r), 0.2 + m * 0.006 + g1.g * 0.10), 0.0), gv = textureLod(uNoise, vec3(az * 5.3, 0.6 + m * 0.013 + g1.a * 0.12), 0.0); float rib = gu.r * 0.6 + gv.r * 0.4, tone = g1.r * 0.3 + g2.r * 0.4 + g3.r * 0.3;
  nn = normalize(nn + (t1 * (g1.g - 0.5) + t2 * (g1.a - 0.5)) * 0.9 + (t1 * (g2.g - 0.5) + t2 * (g2.a - 0.5)) * 1.3 + (t1 * (g3.g - 0.5) + t2 * (g3.a - 0.5)) * 1.1 + normalize(cross(d, az.x * t1 + az.y * t2)) * (gv.g - 0.5) * 0.9 * smoothstep(3.0, 12.0, m));
  float pit = smoothstep(0.34, 0.62, tone); vec3 alb = mix(vec3(0.022, 0.020, 0.021), vec3(0.108, 0.097, 0.092), pit * (0.35 + 0.9 * smoothstep(0.35, 0.65, rib))); alb = mix(alb, vec3(0.120, 0.040, 0.022) * (0.4 + pit), smoothstep(0.55, 0.08, r) * smoothstep(0.42, 0.60, g1.b * 0.5 + n2.r * 0.5) * 0.75); alb = mix(alb, vec3(0.072, 0.066, 0.063), smoothstep(0.80, 0.95, flat1) * smoothstep(0.4, 0.6, g2.r) * 0.45);
  vec3 col = litSurface(vP, nn, alb, 0.72, 0.0, 0.30 + 0.70 * pit * smoothstep(0.25, 0.6, rib));
  float T = 1.25 * c * (1.0 - 0.45 * r) + 0.10 * sin(uTime * 9.0 + n.r * 30.0) * c, spit = smoothstep(0.60, 0.70, g3.r * 0.55 + g2.b * 0.45) * smoothstep(0.52, 0.10, r + (n2.r - 0.5) * 0.4) * uSpit;
  col += (lava(T) * 0.8 * uGlow + vec3(1.0, 0.16, 0.02) * halo * 0.35 * uGlow + lava(spit * (0.75 + 0.4 * g2.r)) * 0.8 + lava(0.95 * smoothstep(0.19, 0.12, r) * smoothstep(0.62, 0.42, tone) * min(1.0, uSpit * 1.5))) * uDim;
  o = vec4(applyAir(col, vP), 0.55);
}`;

// ---- The fountain: drops of rock on free paths, thrown in bursts, so that every burst draws an arc.
const BURSTS = 46, DROPS = 120, FLY = 7.4;
const DROP_VS = `#version 300 es
precision highp float; precision highp int; precision highp samplerCube;
uniform mat4 uVP; uniform samplerCube uSurf; uniform vec3 uO, uUp, uTx, uTz, uEye; uniform float uNow, uFrom, uTill, uPow, uSize, uPix; out vec2 vQ; out vec4 vK; out vec3 vP; ${HASH}
void main() {
  int b = gl_InstanceID / ${DROPS}, k = gl_InstanceID % ${DROPS}; float off = (float(b) + h3(b, 7, 1).x * 0.8) / ${BURSTS}.0 * ${FLY.toFixed(1)}, cyc = floor((uNow - off) / ${FLY.toFixed(1)}), t0 = cyc * ${FLY.toFixed(1)} + off; int c = int(cyc);
  vec3 r = h3(b, c, 11), q = h3(gl_InstanceID, c, 23), g = h3(gl_InstanceID, c, 37), j = h3(gl_InstanceID, c, 53) * 2.0 - 1.0; float t = uNow - t0 - q.y * 0.30;
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vQ = vec2(0.0); vK = vec4(0.0); vP = vec3(0.0); if (t < 0.0 || t0 < uFrom || t0 > uTill) return;
  float a = r.x * 6.2831853, el = 0.04 + 0.44 * r.y * r.y, v = (32.0 + 19.0 * r.z) * sqrt(uSize) * (0.80 + 0.25 * uPow), along = 0.40 + 0.62 * sqrt(q.x);
  vec3 axis = uUp * cos(el) + (uTx * cos(a) + uTz * sin(a)) * sin(el), vel = axis * v * along + j * (0.8 + 3.4 * g.x) * (0.4 + 0.6 * along), p = uO + vel * t - uUp * 7.0 * t * t + normalize(j + 1e-3) * 1.6 * uSize * g.y;
  vec3 dir = normalize(p); float ground = ${R}.0 + textureLod(uSurf, dir, 0.0).r; if (length(p) < ground - 0.4 && t > 0.6) return;
  // Drops behind the column stay behind it.
  vec3 now = vel - uUp * 14.0 * t, view = normalize(p - uEye), rel = p - uO; float y = dot(rel, uUp), side = length(rel - uUp * y - view * dot(rel - uUp * y, view)), back = dot(rel - uUp * y, view), neck = (8.0 + 0.29 * y / uSize) * uSize; if (back > 1.0 && side < neck * 0.9 && t > 0.8) return;
  float cool = exp(-t * mix(0.34, 0.16, g.z)), s = (0.10 + 0.52 * g.z * g.z * g.z * g.z + 0.09 * g.x) * uSize * (0.75 + 0.35 * uPow) * smoothstep(0.30, 0.52, cool), dist = distance(p, uEye), px = dist * uPix * 0.8, fade = 1.0; if (s < px) { fade = s / px; s = px; }
  vec2 z = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vec3 al = now - view * dot(now, view); float l = length(al); vec3 yy = l > 0.1 ? al / l : uUp, xx = normalize(cross(yy, view));
  if (cool < 0.31) return; vP = p + xx * z.x * s + yy * z.y * s * (1.15 + l * 0.050 * (1.0 + g.x)); vQ = z; vK = vec4(t, fade, g.z, q.z); gl_Position = uVP * vec4(vP, 1.0);
}`;
const dropFs = (lit: string): string => `#version 300 es
precision highp float; precision highp int; precision highp sampler3D; ${lit}
in vec2 vQ; in vec4 vK; in vec3 vP; out vec4 o; uniform sampler3D uNoise; uniform float uDim; ${LAVA}
void main() {
  vec4 n = textureLod(uNoise, vec3(vQ * vec2(0.09, 0.13), vK.w * 3.1 + vK.x * 0.02), 0.0); vec4 n2 = textureLod(uNoise, vec3(vQ * vec2(0.21, 0.30), vK.w * 7.7), 0.0); float r = length(vQ * vec2(1.0 + 0.45 * vQ.y, 0.95)) + (n.r - 0.5) * 0.95 + (n2.r - 0.5) * 0.45; if (r > 0.92) discard;
  float T = 1.24 * exp(-vK.x * mix(0.22, 0.10, vK.z)) - 0.58 * smoothstep(0.20, 0.92, r) - 0.34 * smoothstep(0.50, 0.70, n.r) * smoothstep(0.6, 3.0, vK.x), al = smoothstep(0.92, 0.70, r) * vK.y;
  o = vec4((lava(T) * 1.15 * uDim + vec3(0.004)) * al, al * 0.95);
}`;

// ---- Lightning inside the column.
const FORKS = 7, BENDS = 22;
const BOLT_VS = `#version 300 es
precision highp float; precision highp int;
uniform mat4 uVP; uniform vec3 uA, uB, uEye; uniform float uPix, uWide; uniform int uKey; out float vX; out float vF; ${HASH}
float n1(float x, int k) { int i = int(floor(x)); float f = x - float(i); return mix(h3(i, k, uKey).x, h3(i + 1, k, uKey).x, f) * 2.0 - 1.0; }
vec3 bend(float u, int k) { vec3 v = vec3(0.0); float a = 1.0, f = 4.0; for (int i = 0; i < 4; i++) { v += a * vec3(n1(u * f, k + i * 3), n1(u * f, k + i * 3 + 1), n1(u * f, k + i * 3 + 2)); a *= 0.55; f *= 2.3; } return v; }
vec3 at(float u, int br) {
  vec3 L = uB - uA; float l = length(L); vec3 p = uA + L * u + bend(u, 10) * l * 0.085 * min(1.0, 6.0 * u * (1.0 - u) + 0.15); if (br == 0) return p;
  float s = 0.10 + 0.80 * h3(br, 3, uKey).x; vec3 q = uA + L * s + bend(s, 10) * l * 0.085 * min(1.0, 6.0 * s * (1.0 - s) + 0.15), g = h3(br, 5, uKey) * 2.0 - 1.0, e = normalize(L / l * 0.75 + g * 0.95) * l * (0.20 + 0.28 * h3(br, 9, uKey).y);
  return q + e * u + bend(u, 40 + br * 13) * l * 0.045 * min(1.0, u * 5.0);
}
void main() {
  int i = gl_VertexID >> 1, br = gl_InstanceID; float u = float(i) / ${BENDS}.0, x = float(gl_VertexID & 1) * 2.0 - 1.0; vec3 p = at(u, br), t = at(u + 0.02, br) - at(u - 0.02, br), view = normalize(p - uEye), s = normalize(cross(t, view));
  float w = uWide * (br == 0 ? 1.0 : 0.55 * (1.0 - 0.75 * u)), px = distance(p, uEye) * uPix; vF = min(1.0, w / (px * 0.7)); w = max(w, px * 0.7); vX = x; gl_Position = uVP * vec4(p + s * x * w, 1.0);
}`;
const BOLT_FS = '#version 300 es\nprecision highp float; in float vX; in float vF; out vec4 o; uniform float uLit; void main() { float k = 1.0 - abs(vX); o = vec4((vec3(0.55, 0.50, 1.0) * k + vec3(1.0) * k * k * k) * uLit * vF, 0.0); }';

interface River { pts: Vec3[]; wide: number[]; head: Vec3; front: number; adv: number; speed: number; sea: number; stuck: number; seed: number; row: number }
interface Spark { a: Vec3; b: Vec3; mid: Vec3; age: number; life: number; key: number; power: number }
interface Eruption {
  dir: Vec3; tx: Vec3; tz: Vec3; age: number; size: number; seed: number; extra: number; vent: number; foot: number; rivers: River[]; sparks: Spark[]; next: number; flashIn: number; tear: number; rumble: number; begun: boolean; ended: boolean; healed?: boolean; room: number; front: number; from: number; slot: number; deep: number;
}

export const createVolcano: MakePower = (kit: Kit) => {
  const { gl, renderer: r, bus } = kit, lit = r.litGlsl, live: Eruption[] = [];
  const pColumn = new Program(gl, FULLSCREEN_VS, kit.volumeGlsl + COLUMN, 'volcano column'), pLava = new Program(gl, LAVA_VS, lavaFs(lit), 'lava river'), pSkin = new Program(gl, SKIN_VS, skinFs(lit), 'volcano skin');
  const pDrop = new Program(gl, DROP_VS, dropFs(lit), 'lava fountain'), pBolt = new Program(gl, BOLT_VS, BOLT_FS, 'ash lightning'), jets = new Jets(gl, r, kit.noise);
  const none = gl.createVertexArray()!, paths = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, paths); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, PTS, ROWS);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
  const grid = (w: number, h: number): { vao: WebGLVertexArrayObject; n: number } => {
    const vao = gl.createVertexArray()!, a = new Uint16Array(w * h * 6);
    for (let y = 0, k = 0; y < h; y++) for (let x = 0; x < w; x++, k += 6) { const i = y * (w + 1) + x; a.set([i, i + 1, i + w + 1, i + 1, i + w + 2, i + w + 1], k); }
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, a, gl.STATIC_DRAW); gl.bindVertexArray(null);
    return { vao, n: a.length };
  };
  const strip = grid(ACROSS, ALONG), disc = grid(SPOKES, RINGS);
  let row = 0, dark = 0;

  const dim = (e: Eruption, f: Frame): number => 0.22 + 0.78 * smooth(-0.02, 0.45, dot(e.dir, f.sun));
  /** The same for molten surfaces, which fill more of the picture. */
  const glow = (e: Eruption, f: Frame): number => 0.10 + 0.90 * smooth(-0.02, 0.45, dot(e.dir, f.sun));
  /** Is any of the mountain in the picture? A cold one behind the horizon or behind the camera costs nothing. */
  const seen = (e: Eruption, f: Frame): boolean => {
    const c = f.cam.pos, v = sub(vent(e), c), l = len(v), wide = 70 * e.size; if (l < wide * 1.6) return true;
    if (arc(norm(c), e.dir) / R > Math.acos(clamp(R / len(c), 0, 1)) + Math.acos(clamp(R / (R + Math.max(4, e.vent)), 0, 1)) + wide / R) return false;
    return dot(v, f.cam.fwd) > l * Math.cos(Math.min(3.1, Math.atan(Math.tan(f.cam.fovY / 2) * Math.hypot(1, f.width / f.height)) + Math.asin(Math.min(1, wide / l))));
  };
  /** Seconds since the summit went; negative while the mountain grows. */
  const clock = (e: Eruption): number => e.age - BIRTH;
  const stop = (e: Eruption): number => RUN + e.extra;
  const might = (e: Eruption): number => { const t = clock(e); return t < 0 ? 0 : smooth(0, 0.2, t) * smooth(stop(e) + 2.5, stop(e) - 1.5, t) * (0.9 + 0.1 * Math.sin(t * 2.3) + 0.35 * smooth(0, 9, e.extra)); };
  const top = (e: Eruption): number => { const t = clock(e); return t <= 0 ? 0 : 20 * smooth(0, 0.5, t) + (175 + 30 * smooth(0, 9, e.extra)) * (1 - Math.exp(-t / 3.4)); };
  const vent = (e: Eruption): Vec3 => mul(e.dir, R + e.vent);
  /** Where it was called: what events report, so that whoever looks at the place does not jump up with the summit. */
  const place = (e: Eruption): Vec3 => mul(e.dir, R + e.foot + Math.max(0, e.deep));

  // ---- Shapes the ray marcher needs, per eruption.
  const shape = (e: Eruption): { head: number; spread: number; neck: number; worn: number; surge: number; sh: number; mid: number; reach: number } => {
    const t = clock(e), end = stop(e), T = Math.max(t, 0), g = smooth(0.15, BIRTH, e.age);
    const head = 7 + 21 * (1 - Math.exp(-T / 3.6)), spread = 3 + 25 * (1 - Math.exp(-T / 4.5)) + 42 * smooth(5, 19, T), surge = Math.min(e.room, t < 0 ? 16 + 40 * g : 56 + 34 * (1 - Math.exp(-T / 3)));
    const sh = (0.42 + 0.58 * smooth(42, 100, e.room)) * (t < 0 ? 4.4 * smooth(0.1, 0.9, e.age) : 4.4 + 4.2 * smooth(0, 0.8, T) - 10 * smooth(1.8, 8, T)), /* low where someone stands close: the mountain is what they came for */ H = top(e) * e.size, wide = (spread + head) * e.size + 26 + e.size * 34;
    return { head, spread, neck: t < 0 ? 0 : smooth(0, 0.35, T) * (1.0 - 0.96 * smooth(end, end + 8, T)), worn: 34 * smooth(end + 1, end + 13, T), surge, sh: Math.max(0, sh), mid: H * 0.5, reach: Math.max(Math.hypot(H * 0.5 + 24 * e.size, wide), sh > 0.1 ? Math.hypot((surge + 20) * e.size, H * 0.5) + 10 : 0) };
  };
  for (let slot = 0; slot < 2; slot++) {
    const mine = (): Eruption | undefined => live.find((e) => e.slot === slot);
    kit.volumes.push({
      program: pColumn,
      bounds(): { pos: Vec3; radius: number } | null {
        const e = mine(); if (!e || e.age < 0.1 || clock(e) > stop(e) + 13) return null;
        const s = shape(e); return { pos: mad(vent(e), e.dir, s.mid), radius: Math.max(s.reach, e.front > 0 && e.front < 250 ? e.front * 1.05 + s.mid : 0) };
      },
      set(p, f) {
        const e = mine()!, s = shape(e), w = cross(WIND, e.dir), soil = (1 - smooth(-0.1, 1.2, clock(e))) * (e.deep > 1 ? 0.3 : 1);
        p.v3('uO', vent(e)).v3('uUp', e.dir).v3('uTx', e.tx).v3('uTz', e.tz).f('uLean', dot(w, e.tx) * 0.9, dot(w, e.tz) * 0.9).f('uAge', Math.max(0, e.age)).f('uSeed', e.seed).f('uPow', might(e)).f('uTop', top(e)).f('uHead', s.head).f('uSpread', s.spread)
          .f('uNeck', s.neck).f('uWorn', s.worn).f('uSurge', s.surge).f('uSh', s.sh).f('uSoil', soil).f('uFront', e.front).f('uMid', s.mid).f('uReach', s.reach).f('uSize', e.size).f('uDim', dim(e, f));
        for (let i = 0; i < 2; i++) { const b = e.sparks[i], k = b ? b.power * flick(b) * dim(e, f) : 0; p.f(`uBolt[${i}]`, b?.mid[0] ?? 0, b?.mid[1] ?? 0, b?.mid[2] ?? 0, k); }
      },
    });
  }
  const flick = (b: Spark): number => Math.max(0, 1 - b.age / b.life) * (0.35 + 0.65 * Math.abs(Math.sin(b.age * 47 + b.key)));

  // ---- Rivers.
  const upload = (v: River): void => {
    const a = new Float32Array(PTS * 4), n = v.pts.length, last = v.pts[n - 1];
    for (let i = 0; i < PTS; i++) { const p = i < n ? v.pts[i] : norm(mad(last, v.head, ((i - n + 1) * STEP) / R)), w = v.wide[Math.min(i, n - 1)]; a.set([p[0], p[1], p[2], w], i * 4); }
    gl.bindTexture(gl.TEXTURE_2D, paths); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, v.row, PTS, 1, gl.RGBA, gl.FLOAT, a);
  };
  /** One more step downhill. */
  const seek = (e: Eruption, v: River, f: Frame): void => {
    const d = v.pts[v.pts.length - 1], here = f.sim.ground(d), look = 4.5 * e.size; let best = -1e9, way = v.head, drop = 0;
    for (let i = -4; i <= 4; i++) {
      const a = i * 0.24, t = rotate(v.head, d, a), g = f.sim.ground(norm(mad(d, t, look / R))), fall = here.h - g.h;
      // Downhill, but with weight behind it; and arms of one mountain keep apart.
      let s = fall + 1.1 * Math.cos(a) * look * 0.16; for (const o of e.rivers) if (o !== v && o.pts.length > 4) { const q = o.pts[Math.min(o.pts.length - 1, v.pts.length)]; s -= 3 * smooth(16, 5, arc(norm(mad(d, t, look / R)), q)); }
      if (s > best) { best = s; way = t; drop = fall; }
    }
    const n = norm(mad(d, way, STEP / R)); v.head = norm(tangent(mix3(v.head, way, 0.6), n)); v.pts.push(n);
    const slope = clamp(drop / look, 0, 1.2), wet = here.water;
    v.wide.push((2.3 + 2.2 * smooth(0, 26, v.pts.length) + 1.9 * (1 - smooth(0.05, 0.45, slope))) * e.size * (0.85 + 0.3 * Math.sin(v.seed + v.pts.length * 0.35)));
    v.speed += ((wet > 0.3 ? 2.2 : 3.0 + 9 * slope) * Math.sqrt(e.size) - v.speed) * 0.3;
    v.stuck = drop < -0.4 && wet < 0.3 ? v.stuck + 1 : Math.max(0, v.stuck - 1); if (wet > 0.3) v.sea++;
  };
  const spring = (e: Eruption, f: Frame): void => {
    // The lava leaves where the rim is lowest; one arm always runs towards the one who watches.
    const eye = norm(tangent(sub(f.player.pos, vent(e)), e.dir)), rim = 13 * e.size, list: Array<{ t: Vec3; s: number }> = [];
    for (let i = 0; i < 16; i++) { const t = rotate(e.tx, e.dir, (i / 16) * 6.283), g = f.sim.ground(norm(mad(e.dir, t, (rim * 1.6) / R))); list.push({ t, s: -g.h * 0.25 + 3.2 * dot(t, eye) + rnd(0, 1.5) }); }
    list.sort((a, b) => b.s - a.s);
    const out: Vec3[] = []; for (const c of list) if (out.length < ARMS && out.every((o) => dot(o, c.t) < 0.62)) out.push(c.t);
    for (const t of out) {
      const v: River = { pts: [], wide: [], head: t, front: 0, adv: 0, speed: 9 * Math.sqrt(e.size), sea: 0, stuck: 0, seed: rnd(0, 50), row: row++ % ROWS };
      for (let i = 0; i < 3; i++) { v.pts.push(norm(mad(e.dir, t, (rim * 0.35 + i * STEP) / R))); v.wide.push(2.1 * e.size); }
      e.rivers.push(v); upload(v);
    }
  };

  function burst(e: Eruption, f: Frame): void {
    const at = vent(e), s = e.size, near = clamp(300 / (80 + len(sub(at, f.cam.pos))), 0.2, 1);
    bus.emit('power', { tool: 'volcano', phase: 'strike', pos: place(e), power: 1 }); bus.emit('shake', { amount: near }); bus.emit('slowmo', { scale: 0.3, seconds: 1.35 }); f.sim.world.shock?.(e.dir, 0.62); bus.emit('thunder', { distance: 60 });
    e.from = f.time; e.front = 4; e.begun = true;
    kit.emit({ kind: FLASH, shape: BALL, count: 1, pos: mad(at, e.dir, 12), size: 0, vel: Z, spread: 0, life: 0.5, scale: 130 * s, heat: 0.45 * dim(e, f) });
    kit.emit({ kind: FLASH, shape: BALL, count: 1, pos: mad(at, e.dir, 8), size: 0, vel: Z, spread: 0, life: 0.45, scale: 48 * s, heat: 5 * dim(e, f) });
    kit.emit({ kind: SPARK, shape: BALL, count: 2200, pos: mad(at, e.dir, 3), size: 5 * s, vel: mul(e.dir, 40), spread: 46, life: 4.4, scale: 0.12, heat: 0.72 + 0.5 * dim(e, f) });
    kit.emit({ kind: CLOD, shape: DISC, count: 4200, pos: at, size: 12 * s, vel: Z, spread: 12, up: 42, out: 20, life: 8, scale: 0.26 * s, heat: 0.7 });
    const list: Throw[] = [];
    for (let i = 0; i < 36; i++) { const t = rotate(e.tx, e.dir, rnd(0, 6.283)), el = rnd(0.62, 1.42), v = rnd(20, 54) * Math.sqrt(s); list.push({ pos: mad(mad(at, t, rnd(2, 9) * s), e.dir, rnd(3, 9)), vel: mad(mul(t, Math.cos(el) * v), e.dir, Math.sin(el) * v), size: rnd(1.5, 3.4) * s, hot: rnd(0.4, 1.3), water: 0 }); }
    jets.launch(f.time, list); hurl(e, f, 20, true);
    // The summit itself, in pieces.
    for (let i = 0; i < 18; i++) { const t = rotate(e.tx, e.dir, rnd(0, 6.283)), el = rnd(0.7, 1.45), v = rnd(20, 42) * Math.sqrt(s); kit.debris.toss('stone', mad(mad(at, t, rnd(2, 8) * s), e.dir, rnd(3, 10)), mad(mul(t, Math.cos(el) * v), e.dir, Math.sin(el) * v), rnd(1.8, 5.2) * s); }
  }
  /** Bombs: most fly anywhere, some to the nearest village and the water in front of it. */
  function hurl(e: Eruption, f: Frame, count: number, first: boolean): void {
    const at = mad(vent(e), e.dir, 6), way = (p: Vec3): Vec3 => { const t = tangent(p, e.dir), l = len(t); return l > 1e-3 ? mul(t, 1 / l) : e.tx; }, town = VILLAGES.map((v) => v[0]).sort((a, b) => dot(b, e.dir) - dot(a, e.dir))[0], list: Throw[] = [];
    for (let i = 0; i < count; i++) {
      const el = rnd(0.75, 1.25); let t = rotate(e.tx, e.dir, rnd(0, 6.283)), far = rnd(45, 150);
      if (i % 5 === 1 && arc(town, e.dir) < 190) { far = arc(town, e.dir) + rnd(-16, 16); t = norm(rotate(way(town), e.dir, rnd(-0.12, 0.12))); }
      if (i % 7 === 3) { const q = arc(f.player.pos, e.dir); if (q < 170) { t = rotate(way(f.player.pos), e.dir, rnd(-0.5, 0.5)); far = q + rnd(12, 30) * (Math.random() < 0.5 ? -1 : 1); } }
      const v = Math.sqrt((14 * Math.max(16, far)) / Math.sin(2 * el)) * 0.86, // never a throw of less than nothing
        vel = mad(mul(t, Math.cos(el) * v), e.dir, Math.sin(el) * v), size = rnd(0.7, 2.3) * Math.sqrt(e.size);
      f.sim.world.block(at, vel, size); list.push({ pos: at, vel, size: 0.5 + size * 0.7, hot: 1.2, water: 0 });
    }
    jets.launch(f.time, list); void first;
  }

  function grow(e: Eruption, f: Frame): void { // the mountain itself
    const w = f.sim.world, s = e.size, k = smooth(0.15, 0.7, e.age) * smooth(BIRTH + 0.15, BIRTH - 0.4, e.age), dt = f.dt, q = s * (1 + Math.min(1, e.deep / 40));
    if (e.age < 0.5) w.heat(e.dir, 5 * s * smooth(0, 0.3, e.age), 0.6);
    if (k > 0) { w.lift(e.dir, 21 * s, 10 * k * q, dt); w.lift(e.dir, 40 * s, 10 * k * q, dt); w.lift(e.dir, 68 * s, 6 * k * q, dt); }
    const t = clock(e); if (t > 0 && t < 0.55) w.lift(e.dir, 11.5 * s, -27 * s, dt);
    if (e.age > 0.4 && t < stop(e) + 6) w.strip(e.dir, (16 + 38 * smooth(0.4, BIRTH, e.age)) * s, 1, 0.92);
    if (e.age > 1 && t < stop(e) + 3) w.heat(e.dir, (t < 0 ? 5 : 8.5) * s, t < 0 ? 0.7 : 1.05); else if (t > 0 && t < REST) { if (t < 70 && !e.healed) w.heat(e.dir, 7 * s, 0.95 * smooth(70, 35, t)); }
    // Everything that stood there comes loose.
    e.tear -= dt;
    if (e.tear < 0 && t < 1.5) {
      e.tear = 0.2; const rr = (10 + 40 * smooth(0.2, BIRTH, e.age)) * s, toss = (list: Array<{ pos: Vec3; size: number }>, kind: 'tree' | 'roof'): void => { for (const x of list) { const up = norm(x.pos), out = norm(tangent(sub(x.pos, vent(e)), up)); kit.debris.toss(kind, x.pos, mad(mul(out, rnd(5, 13)), up, rnd(4, 12)), x.size); } };
      toss(kit.uproot(e.dir, rr * 1.12), 'tree'); toss(kit.wreck(e.dir, (14 + 54 * smooth(0.1, BIRTH * 0.8, e.age)) * s), 'roof');
      if (t < 0 && e.age > 0.7) { const a = rotate(e.tx, e.dir, rnd(0, 6.283)), q = norm(mad(e.dir, a, (rnd(5, 15) * s) / R)); kit.debris.toss('stone', mul(q, R + f.sim.ground(q).h + 2), mad(mul(a, rnd(6, 13)), q, rnd(3, 8)), rnd(0.9, 2.6) * s); } // boulders roll off the rising flanks
    }
    if (e.deep > 1 && e.age < BIRTH + 0.5) { // it comes up out of the sea: a skirt of steam at the water line, the mountain itself stays free
      const rr = (12 + 40 * smooth(0.1, BIRTH, e.age)) * s; kit.emit({ kind: STEAM, shape: RING, count: 80 * dt, pos: e.dir, size: rr, vel: Z, spread: 1.4, up: 3.5, out: 6, life: 2.8, scale: 1.9 * s }); kit.emit({ kind: DROP, shape: RING, count: 2800 * dt, pos: e.dir, size: rr * 0.9, vel: Z, spread: 3, up: 17, out: 6, life: 3, scale: 0.13 * s });
    }
    if (k > 0) {
      const rr = (14 + 40 * smooth(0.2, BIRTH, e.age)) * s;
      kit.emit({ kind: DUST, shape: RING, count: (e.deep > 1 ? 90 : 330) * dt * k, pos: e.dir, size: rr, vel: Z, spread: 1.5, up: 4, out: 11, life: 3.6, scale: 2.4 * s, tint: 0.3 });
      kit.emit({ kind: CLOD, shape: DISC, count: 1500 * dt * k, pos: e.dir, size: rr * 0.9, vel: Z, spread: 2.5, up: 11, out: 7, life: 3, scale: 0.17 * s, heat: 0.2 });
      kit.emit({ kind: EMBER, shape: DISC, count: 500 * dt * k, pos: e.dir, size: rr * 0.6, vel: Z, spread: 2, up: 9, life: 2.6, scale: 0.06 * s, heat: 1 });
    }
  }

  function run(e: Eruption, f: Frame): void { // the rivers
    const t = clock(e), w = f.sim.world, dt = f.dt, flow = smooth(stop(e) + 5, stop(e) - 1, t), eye = f.cam.pos;
    if (t > 0.35 && !e.rivers.length) spring(e, f);
    for (const v of e.rivers) {
      const done = v.stuck > 3 || v.sea > 7 || v.pts.length > PTS - 4, pace = v.speed * flow * (done ? 0.35 : 1);
      v.adv += pace * dt; if (!done) v.front += pace * dt;
      let more = false; while (!done && v.front > (v.pts.length - 3) * STEP && v.pts.length < PTS - 3) { seek(e, v, f); more = true; }
      if (more) upload(v);
      if (flow < 0.02) continue;
      const i = Math.min(v.pts.length - 1, Math.floor(v.front / STEP)), tip = v.pts[i], g = f.sim.ground(tip), at = mul(tip, R + g.h + Math.max(0, g.water) + 1);
      if (v.sea > 0) {
        kit.emit({ kind: STEAM, shape: DISC, count: 62 * dt * flow, pos: at, size: 5 * e.size, vel: Z, spread: 2.2, up: 11, life: 5, scale: 2.5 * e.size });
        kit.emit({ kind: SPARK, shape: DISC, count: 160 * dt * flow, pos: at, size: 4 * e.size, vel: Z, spread: 5, up: 12, life: 1.6, scale: 0.08, heat: 1.1 });
      } else if (!done) {
        kit.emit({ kind: EMBER, shape: BALL, count: 130 * dt, pos: at, size: v.wide[i] * 1.2, vel: mul(norm(tip), 3), spread: 2.4, life: 3, scale: 0.05 * e.size, heat: 1.1 });
        if (Math.random() < 0.3) kit.emit({ kind: SMOKE, shape: BALL, count: 1, pos: at, size: v.wide[i], vel: mul(norm(tip), 2), spread: 1, life: 5, scale: 1.4 * e.size, heat: 0.6 });
      }
    }
    if (flow > 0.05 && e.rivers.length) {
      // The ground under and beside the lava glows and burns: a few places per frame are enough.
      for (let j = 0; j < 2; j++) { const v = e.rivers[Math.floor(Math.random() * e.rivers.length)], i = Math.min(v.pts.length - 1, Math.floor((Math.random() < 0.5 ? 1 - Math.random() * 0.12 : Math.random()) * (v.front / STEP))); if (i > 0 && v.sea < 3) { w.heat(v.pts[i], v.wide[i] * 1.5, 0.62 * flow + 0.06); if (j) w.strip(v.pts[i], v.wide[i] * 2.6, 0.9, 0.95); } }
      // Forest at the edge of the lava burns, however far the camera is.
      for (let j = 0; j < 2; j++) { const v = e.rivers[(f.index * 2 + j) % e.rivers.length], at = v.pts[Math.floor(Math.random() * Math.min(v.pts.length, v.front / STEP + 1))]; kit.emit({ kind: FLAME, shape: FIRES, count: 900 * dt, pos: at, size: 13 * e.size, vel: Z, spread: 1, up: 3, life: 1.1, scale: 1.9 * e.size }); kit.emit({ kind: SMOKE, shape: FIRES, count: 150 * dt, pos: at, size: 13 * e.size, vel: Z, spread: 1, up: 4, life: 5, scale: 2.2 * e.size, heat: 0.6 }); }
      const near = [...e.rivers].map((v) => { const i = Math.min(v.pts.length - 1, Math.floor(v.front / STEP) - 2), d = v.pts[Math.max(0, i)]; return mul(d, R + f.sim.ground(d).h + 3); }).sort((a, b) => len(sub(a, eye)) - len(sub(b, eye)));
      for (const p of near.slice(0, 2)) f.lights.push({ pos: p, color: mul([1, 0.28, 0.05], 3.4 * flow * dim(e, f)), radius: 46 * e.size });
    }
  }

  function storm(e: Eruption, f: Frame): void { // lightning in the column
    const t = clock(e), at = vent(e);
    for (let i = e.sparks.length - 1; i >= 0; i--) if ((e.sparks[i].age += f.dt) > e.sparks[i].life) e.sparks.splice(i, 1);
    if (t > 0.9 && t < stop(e) + 2 && (e.flashIn -= f.dt) < 0 && e.sparks.length < 2) {
      e.flashIn = rnd(0.12, 0.85); const eye = sub(f.cam.pos, at), az = Math.atan2(dot(eye, e.tz), dot(eye, e.tx)) + rnd(-1.0, 1.0), H = top(e), y1 = rnd(0.16, 0.72) * H, y2 = clamp(y1 + rnd(18, 60) * (Math.random() < 0.6 ? 1 : -1), 8, H * 0.95), a2 = az + rnd(-0.7, 0.7);
      const w = cross(WIND, e.dir), on = (y: number, a: number, k: number): Vec3 => { const q = (8 + 0.29 * y) * k + 3, l = y * y * 0.0011 * 0.9; return [Math.cos(a) * q + dot(w, e.tx) * l, y, Math.sin(a) * q + dot(w, e.tz) * l]; };
      const A = on(y1, az, 1.25), B = on(y2, a2, 1.25), out = (q: Vec3): Vec3 => mad(mad(mad(at, e.tx, q[0] * e.size), e.dir, q[1] * e.size), e.tz, q[2] * e.size), P = out(A);
      e.sparks.push({ a: P, b: out(B), mid: on((y1 + y2) / 2, (az + a2) / 2, 0.9), age: 0, life: rnd(0.16, 0.42), key: Math.floor(rnd(0, 9999)), power: rnd(22, 60) });
      bus.emit('lightning', { pos: P }); if (Math.random() < 0.4) bus.emit('thunder', { distance: len(sub(P, f.cam.pos)) });
    }
    for (const b of e.sparks) f.lights.push({ pos: mix3(b.a, b.b, 0.5), color: mul([0.6, 0.66, 1], 7 * dim(e, f) * flick(b)), radius: 240 * e.size });
  }

  const ground: Drawable = {
    name: 'lava',
    opaque(f, vp) {
      if (!live.length) return;
      const near = live.filter((e) => seen(e, f)); gl.disable(gl.CULL_FACE);
      if (near.length) { pSkin.use(); r.bindLit(pSkin, f); pSkin.m4('uVP', vp).tex('uNoise', 1, kit.noise, gl.TEXTURE_3D).v3('uEye', f.cam.pos); gl.bindVertexArray(disc.vao); }
      for (const e of near) {
        const t = clock(e), over = t - stop(e); pSkin.v3('uDir', e.dir).v3('uTx', e.tx).v3('uTz', e.tz).f('uRad', 62 * e.size).f('uSeed', e.seed).f('uOpen', 0.16 + 0.72 * smooth(0, 0.55, e.age)).f('uDim', dim(e, f)).f('uAsh', -0.2 + 1.08 * smooth(0.25, BIRTH + 0.6, e.age)).f('uGone', smooth(REST - 14, REST, t));
        pSkin.f('uGlow', t < 0 ? 0.8 + 0.5 * smooth(1.5, BIRTH, e.age) : Math.max(1.3 * smooth(16, -1, over) * (0.13 + 0.87 * Math.exp(-t * 0.42)), 0.10 * smooth(80, 25, t))).f('uSpit', smooth(0.5, 3, t) * smooth(14, 0, over)); gl.drawElements(gl.TRIANGLES, disc.n, gl.UNSIGNED_SHORT, 0);
      }
      const list = live.filter((e) => e.rivers.length && clock(e) < stop(e) + 92); if (!list.length) { gl.bindVertexArray(null); gl.enable(gl.CULL_FACE); return; }
      pLava.use(); r.bindLit(pLava, f);
      pLava.m4('uVP', vp).tex('uPath', 0, paths).tex('uNoise', 1, kit.noise, gl.TEXTURE_3D).v3('uEye', f.cam.pos); gl.bindVertexArray(strip.vao);
      for (const e of list) for (const v of e.rivers) {
        if (v.front < 1) continue; const t = clock(e) - stop(e);
        pLava.i('uRow', v.row).f('uLen', v.front).f('uAdv', v.adv).f('uSeed', v.seed).f('uCool', 0.62 * smooth(-2, 26, t) + 0.38 * smooth(20, 80, t)).f('uDim', glow(e, f)).f('uSink', smooth(76, 92, t)); gl.drawElements(gl.TRIANGLES, strip.n, gl.UNSIGNED_SHORT, 0);
      }
      gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
    },
  };
  const fire: Drawable = {
    name: 'fountain',
    transparent(f, vp: Mat4) {
      const list = live.filter((e) => e.begun && clock(e) < stop(e) + 10); if (!list.length) return;
      const pix = (2 * Math.tan(f.cam.fovY / 2)) / f.height; gl.disable(gl.CULL_FACE);
      jets.draw(f, vp, invert(vp), kit.depth(), WIND); gl.bindVertexArray(none);
      pDrop.use(); r.bindLit(pDrop, f); pDrop.m4('uVP', vp).tex('uNoise', 1, kit.noise, gl.TEXTURE_3D).v3('uEye', f.cam.pos).f('uPix', pix);
      for (const e of list) { pDrop.v3('uO', mad(vent(e), e.dir, 1)).v3('uUp', e.dir).v3('uTx', e.tx).v3('uTz', e.tz).f('uNow', f.time - e.from + 20).f('uFrom', 20).f('uTill', 20 + stop(e) - 0.8).f('uPow', Math.max(0.5, might(e))).f('uSize', e.size).f('uDim', glow(e, f) * 1.25); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, BURSTS * DROPS); }
      pBolt.use().m4('uVP', vp).v3('uEye', f.cam.pos).f('uPix', pix);
      for (const e of list) for (const b of e.sparks) { pBolt.v3('uA', b.a).v3('uB', b.b).i('uKey', b.key).f('uWide', 0.34 * e.size).f('uLit', b.power * 0.9 * flick(b)); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (BENDS + 1) * 2, FORKS); }
      gl.bindVertexArray(null);
    },
  };

  return {
    id: 'volcano', drawables: [ground, fire],
    use(at, first, f) {
      if (!first) { const e = live[live.length - 1]; if (e && clock(e) < stop(e)) e.extra = Math.min(12, e.extra + f.realDt * smooth(-1.5, 0.5, clock(e))); return; }
      const dir = norm(at), g = f.sim.ground(dir); if (live.length > 3) live.shift();
      const tx = norm(tangent(sub(f.player.pos, mul(dir, R)), dir)), smoking = live.filter((e) => e.slot >= 0 && clock(e) < stop(e) + 13); for (const e of live) if (!smoking.includes(e)) e.slot = -1;
      if (smoking.length > 1) smoking.shift()!.slot = -1;
      const slot = live.some((e) => e.slot === 0) ? 1 : 0;
      live.push({ dir, tx: Number.isFinite(tx[0]) && len(tx) > 0.5 ? tx : norm(cross(dir, [0.3, 0.8, 0.5])), tz: Z, age: 0, size: (1 + 0.65 * clamp(f.zoom, 0, 1) ** 2) * MIGHT.now, seed: rnd(0, 9), extra: 0, vent: g.h, foot: g.h, rivers: [], sparks: [], next: 0, flashIn: 0.4, tear: 0, rumble: 0, begun: false, ended: false, room: 200, front: 0, from: 0, slot, deep: g.water });
      const e = live[live.length - 1]; e.tz = cross(e.dir, e.tx);
      bus.emit('power', { tool: 'volcano', phase: 'gather', pos: at, power: 0.6 }); bus.emit('shake', { amount: 0.35 });
      kit.emit({ kind: DUST, shape: DISC, count: 130, pos: dir, size: 12 * e.size, vel: Z, spread: 2, up: 9, out: 6, life: 2.6, scale: 1.7 * e.size, tint: 0.2 });
      kit.emit({ kind: CLOD, shape: DISC, count: 700, pos: dir, size: 13 * e.size, vel: Z, spread: 2, up: 13, out: 4, life: 2.4, scale: 0.12 * e.size, heat: 0.6 });
      kit.emit({ kind: SPARK, shape: DISC, count: 500, pos: dir, size: 11 * e.size, vel: Z, spread: 4, up: 17, life: 1.5, scale: 0.05 * e.size, heat: 1.1 });
    },
    update(f) {
      dark = Math.max(0, dark - f.dt);
      for (let i = live.length - 1; i >= 0; i--) {
        const e = live[i], was = clock(e); e.age += f.dt;
        // The power of mending: the fire dies within a breath, and the years of cooling pass in seconds while the land goes back.
        if (!e.healed && was > 0) for (const o of f.omens) if (o.kind === 'mend' && o.phase === 'now' && arc(o.dir, e.dir) < o.radius * 1.4) { e.healed = true; e.extra = Math.min(e.extra, was + 1.4 - RUN); }
        if (e.healed && was > stop(e)) e.age += f.dt * 10;
        const t = clock(e), g = f.sim.ground(e.dir), k = might(e), s = e.size, at = vent(e);
        e.vent += (g.h - e.vent) * (1 - Math.exp(-f.dt * 14));
        // The cloud that races over the ground stops in front of whoever watches: a wall before them, never a grey screen.
        { const c = norm(f.cam.pos), low = len(f.cam.pos) - R - f.sim.ground(c).h < 45, d = Math.min(low ? arc(c, e.dir) : 1e3, arc(f.player.pos, e.dir)), want = Math.max(38, d / s - 21); e.room = e.age < 0.1 || want < e.room ? want : e.room + (want - e.room) * (1 - Math.exp(-f.dt * 1.5)); }
        grow(e, f);
        if (was < 0 && t >= 0) burst(e, f);
        if (e.front > 0 && e.front < 400) e.front += f.dt * (60 + 190 * Math.exp(-t * 1.5));
        // The ground never quite stops trembling.
        if ((e.rumble -= f.realDt) < 0 && t < stop(e)) { e.rumble = 0.12; bus.emit('shake', { amount: (t < 0 ? 0.05 + 0.05 * smooth(0, BIRTH, e.age) : 0.045 * k) * clamp(150 / (40 + len(sub(at, f.cam.pos))), 0, 1.3) }); }
        if (t < 0) f.lights.push({ pos: mul(e.dir, R + e.vent + 5), color: mul([1, 0.36, 0.08], 5 * dim(e, f) * smooth(0, 0.12, e.age)), radius: 70 * s });
        if (t > 0) {
          run(e, f); storm(e, f);
          if (k > 0.02) {
            f.lights.push({ pos: mad(at, e.dir, 24 * s), color: mul([1, 0.36, 0.09], dim(e, f) ** 1.4 * (5 * k + 9 * Math.exp(-t * 2.6)) * (0.88 + 0.12 * Math.sin(f.time * 13) * Math.sin(f.time * 7.1))), radius: 330 * s });
            f.sim.world.dust(f.dt * 0.011 * k);
            kit.emit({ kind: EMBER, shape: BALL, count: 620 * f.dt * k, pos: mad(at, e.dir, 16 * s), size: 9 * s, vel: mul(e.dir, 24), spread: 13, life: 7, scale: 0.085 * s, heat: 1.1 });
            // Embers drift down round whoever stands near.
            const alt = len(f.cam.pos) - R, up = norm(f.cam.pos); if (t > 2 && alt < 60 && arc(up, e.dir) < 200 * s) kit.emit({ kind: EMBER, shape: BALL, count: 130 * f.dt * k, pos: mad(mad(f.cam.pos, f.cam.fwd, 9), up, 3.5), size: 11, vel: mad(mul(cross(WIND, up), 2.2), up, -1.6), spread: 1.1, life: 4.5, scale: 0.026, heat: 1 });
            if ((e.next -= f.dt) < 0 && t > 1.6) {
              e.next = rnd(0.55, 1.5); hurl(e, f, Math.random() < 0.4 ? 3 : 2, false); bus.emit('power', { tool: 'volcano', phase: 'strike', pos: place(e), power: 0.45 * k }); bus.emit('shake', { amount: 0.16 * k });
              kit.emit({ kind: SPARK, shape: BALL, count: 420, pos: mad(at, e.dir, 3), size: 3 * s, vel: mul(e.dir, 34), spread: 26, life: 3.6, scale: 0.12, heat: 1.2 });
            }
          } else if (t < REST && !e.healed) {
            // What is left: a red throat and a thread of smoke.
            f.lights.push({ pos: mad(at, e.dir, 7), color: mul([1, 0.28, 0.05], 3 * dim(e, f) * smooth(70, 35, t)), radius: 50 * s });
            if (Math.random() < 9 * f.dt) kit.emit({ kind: SMOKE, shape: BALL, count: 1, pos: mad(at, e.dir, 3), size: 3 * s, vel: mul(e.dir, 9), spread: 0.8, life: 17, scale: 2.4 * s, heat: 0.4 * smooth(REST, 20, t) });
          }
          if (!e.ended && t > stop(e) + 2.5) { e.ended = true; bus.emit('power', { tool: 'volcano', phase: 'end', pos: place(e), power: 0.4 }); }
        }
        if (t > REST) live.splice(i, 1);
      }
      void dark;
    },
    omens(): Omen[] {
      return live.map((e): Omen => {
        const t = clock(e), s = e.size, at = mad(vent(e), e.dir, 10 * s), end = stop(e);
        return {
          kind: 'volcano', dir: e.dir, pos: at, radius: (t < 0 ? 14 + 34 * smooth(0, BIRTH, e.age) : 48) * s, reach: t < end + 4 ? 210 * s : 70 * s, power: t < 0 ? 0.45 + 0.4 * smooth(0, BIRTH, e.age) : t < end ? 1 : smooth(end + 26, end, t), age: e.age, phase: t < 0 ? 'coming' : t < end + 3 ? 'now' : 'after',
          // The burst throws, the slope shakes things off.
          pull: t > -0.05 && t < 1.1 ? (p) => { const v = sub(p, at), l = Math.max(6, len(v)), up = norm(p), k = 1500 * s * smooth(1.1, 0, t) / (l + 14) * smooth(170, 40, l); return mad(mul(tangent(mul(v, 1 / l), up), k), up, k * 0.35); } : undefined,
        };
      });
    },
  };
};
