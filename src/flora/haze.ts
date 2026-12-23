/** What hangs and drifts in the air around homes and meadows: chimney smoke, hearth fires, the lighthouse beam, fireflies by night, seeds and butterflies by day. */
import { type Drawable, type Frame, R, type Renderer } from '../contracts';
import type { GL } from '../gl/gl';
import { add, clamp, cross, dot, len, mad, mul, norm, sub, tangent, type Mat4, type Vec3 } from '../math';
import { FIELD_GLSL, type Field } from './field';
import { LIGHT_Y } from './housegen';
import { Shader, Stream } from './kit';
import type { Villages } from './village';

const PUFFS = 36, SPARKS = 9, MOTES = 560, FLIES = 30, BEAM = 210;

const HEAD = (frag = ''): string => `#version 300 es
precision highp float; precision highp int; ${frag}`;
/** Fades where the sprite touches something solid. uNF = near, far. */
const SOFT = `uniform highp sampler2D uDepth; uniform vec2 uNF;
float eyeZ(float z) { z = z * 2.0 - 1.0; return 2.0 * uNF.x * uNF.y / (uNF.y + uNF.x - z * (uNF.y - uNF.x)); }
float soft(float m) { return clamp((eyeZ(texelFetch(uDepth, ivec2(gl_FragCoord.xy), 0).r) - eyeZ(gl_FragCoord.z)) / m, 0.0, 1.0); }`;

const SMOKE_VS = `${HEAD()}
layout(location=5) in vec4 iA; layout(location=6) in vec4 iB; // where it leaves + seed; wind m/s + amount
uniform mat4 uVP; uniform vec3 uRt, uUpv; out vec2 q; out vec3 vP; flat out vec4 vS;
${FIELD_GLSL}
void main() {
  if (iA.w < 0.0) { // walls have come down (seconds ago = -w): dust rolls out low and wide, then thins
    int j = gl_InstanceID % ${PUFFS}; float age = -iA.w; uint k = uint(j) * 977u + uint(fract(dot(iA.xyz, vec3(0.37, 0.71, 0.13))) * 65535.0); vec3 up = normalize(iA.xyz), T, B, r3 = vec3(h01(k), h01(k + 1u), h01(k + 2u)); basis(up, T, B);
    float a = (float(j) + r3.x) * 2.39996, wide = (1.2 + 5.6 * r3.y) * (1.0 - exp(-age * 1.5)) + 0.25 * age, high = (0.5 + 4.2 * r3.z * r3.z) * (1.0 - exp(-age * 1.0)) + 0.18 * age, size = (0.8 + 1.3 * r3.x) * (0.55 + 1.0 * (1.0 - exp(-age * 0.8)));
    vec3 p = iA.xyz + (T * cos(a) + B * sin(a)) * wide + up * high + iB.xyz * age * 0.14 + (pullAt(up) * 1.4 + blastAt(up)) * age; p += (textureLod(uNoise, p * 0.05 + vec3(0.0, uT * 0.01, 0.0), 0.0).rgb - 0.5) * (0.8 + age * 0.4);
    float fade = smoothstep(0.0, 0.22, age) * pow(max(0.0, 1.0 - age / (5.0 + 3.0 * r3.z)), 1.5); q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vS = vec4(min(1.0, age / 9.0), h01(k + 5u), iB.w * fade * 1.25, -size);
    vP = p + (uRt * q.x + uUpv * q.y) * size; gl_Position = uVP * vec4(vP, 1.0); return; }
  bool soot = iA.w > 1.5; int i = gl_InstanceID % ${PUFFS}; float s = soot ? iA.w - 2.0 : iA.w, life = 10.0 + 5.0 * s, at = uT / life + (float(i) + 0.6 * h01(uint(i) * 7919u + uint(s * 65535.0))) / ${PUFFS}.0, a = fract(at), t = a * life;
  uint k = uint(floor(at)) * 31u + uint(i) * 977u + uint(s * 9973.0); vec3 up = normalize(iA.xyz), rnd = vec3(h01(k), h01(k + 1u), h01(k + 2u)) - 0.5;
  float gust = 0.75 + 0.5 * textureLod(uNoise, vec3(uT * 0.013, s * 7.0, 0.3), 0.0).g;
  vec3 p = iA.xyz + up * (4.2 * (1.0 - exp(-t * 0.34)) + 0.26 * t) + iB.xyz * gust * (t - 1.9 * (1.0 - exp(-t / 1.9))) * 0.26;
  p += (textureLod(uNoise, p * 0.045 + vec3(0.0, uT * 0.012, 0.0), 0.0).rgb - 0.5) * (0.5 + t * 0.42) + rnd * (0.1 + 0.12 * t) + pullAt(up) * t * 1.6 + blastAt(up) * t * 1.2;
  float r = (0.2 + 0.23 * t * (1.0 - 0.022 * t)) * (0.75 + 0.45 * s) * (0.8 + 0.5 * h01(k + 9u)); q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  float fade = smoothstep(0.0, 0.05, a) * pow(1.0 - a, 1.6); vS = vec4(a, h01(k + 5u) + (soot ? 10.0 : 0.0), iB.w * fade, r);
  vP = p + (uRt * q.x + uUpv * q.y) * r; gl_Position = uVP * vec4(vP, 1.0); if (iB.w * fade < 0.004) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
}`;
const SMOKE_FS = (lit: string): string => `${HEAD(lit)} ${SOFT}
in vec2 q; in vec3 vP; flat in vec4 vS; uniform vec3 uRt, uUpv; uniform sampler3D uNoise; out vec4 o;
void main() {
  float r2 = dot(q, q); if (r2 > 1.0) discard; float ang = vS.y * 6.28 + vS.x * 1.1; vec2 w = mat2(cos(ang), sin(ang), -sin(ang), cos(ang)) * q;
  vec3 k = vec3(w * 0.21 + vS.y * 7.0, vS.x * 0.55 + vS.y); vec4 n = texture(uNoise, k), n2 = texture(uNoise, k * 2.7 + 0.3);
  float f = n.r * 0.65 + n2.g * 0.35, d = smoothstep(0.62, 0.0, r2 * 0.95 + (0.5 - f) * 1.5 - 0.16); if (d < 0.004) discard;
  float al = clamp(d * d * vS.z * (vS.w < 0.0 ? 0.62 : 0.44), 0.0, 0.8) * soft(abs(vS.w) * 0.7); vec3 v = normalize(uCam - vP);
  vec3 N = normalize(uRt * (q.x + (n2.r - 0.5) * 1.3) + uUpv * (q.y + (n2.b - 0.5) * 1.3) + v * sqrt(1.0 - r2) * 0.9);
  vec3 c = litSurface(vP, N, vS.w < 0.0 ? mix(vec3(0.36, 0.28, 0.2), vec3(0.58, 0.5, 0.41), n2.g) : vS.y > 5.0 ? mix(vec3(0.085, 0.08, 0.08), vec3(0.34, 0.33, 0.33), vS.x) : mix(vec3(0.6, 0.62, 0.68), vec3(0.8, 0.82, 0.86), vS.x), 1.0, 0.9, 0.8 + 0.2 * d);
  o = vec4(applyAir(c, vP) * al, al);
}`;

const FIRE_VS = `${HEAD()}
layout(location=5) in vec4 iA; layout(location=6) in vec4 iB; // foot of the fire + seed; size, strength
uniform mat4 uVP; out vec2 q; out vec3 vP; flat out vec4 vS;
${FIELD_GLSL}
void main() {
  int i = gl_InstanceID % ${SPARKS + 3}; vec3 up = normalize(iA.xyz), v = normalize(uEye - iA.xyz), rt = normalize(cross(up, v)); q = vec2(gl_VertexID & 1, gl_VertexID >> 1); float s = iA.w; vec3 w = windAt(iA.xyz).xyz * 0.35 + pullAt(up);
  if (i < 3) { // tongues, one behind the other
    float z = float(i) - 1.0; q.x = q.x * 2.0 - 1.0; vS = vec4(float(i) * 0.37 + s, iB.y, 0.0, 1.0 - 0.18 * abs(z));
    vP = iA.xyz + rt * (q.x * 0.62 + z * 0.13) * iB.x + v * z * 0.16 * iB.x + up * (q.y * 1.12 * vS.w - 0.06) * iB.x + w * q.y * q.y * 0.7 * iB.x;
  } else { // sparks
    float at = uT * 0.42 + float(i) * 0.37 + s * 5.0, a = fract(at); uint k = uint(floor(at)) * 91u + uint(i) * 7u; vec3 r = vec3(h01(k), h01(k + 1u), h01(k + 2u)) - 0.5;
    vec3 p = iA.xyz + up * (0.4 + a * 2.6 * (0.7 + r.y)) * iB.x + (r - up * dot(r, up)) * (0.35 + a * 1.3) + rt * sin(a * 17.0 + r.x * 30.0) * 0.07 + w * a * 1.4; q = q * 2.0 - 1.0;
    float px = distance(p, uEye) * 0.0016; vS = vec4(a, iB.y, 1.0, 1.0); vP = p + (rt * q.x + cross(v, rt) * q.y) * max(0.016 * (1.0 - a * 0.6), px);
  }
  gl_Position = uVP * vec4(vP, 1.0);
}`;
const FIRE_FS = `${HEAD()} ${SOFT}
in vec2 q; in vec3 vP; flat in vec4 vS; uniform highp sampler3D uNoise; uniform float uT; out vec4 o;
void main() {
  if (vS.z > 0.5) { float d = max(0.0, 1.0 - dot(q, q)); o = vec4(vec3(1.0, 0.42, 0.1) * d * 9.0 * vS.y * (1.0 - vS.x) * (1.0 - vS.x), 0.0); return; }
  float y = q.y, t = uT * 1.15; vec2 u = vec2(q.x * 0.42, y * 0.36);
  float a = texture(uNoise, vec3(u.x + vS.x * 3.0, u.y - t * 0.5, t * 0.13 + vS.x)).r, b = texture(uNoise, vec3(u.x * 2.1 + vS.x, u.y * 1.7 - t * 0.93, 0.4 + t * 0.2)).g;
  float x = q.x + (a - 0.5) * 1.5 * y, w = 0.62 * pow(max(0.0, 1.0 - y * 0.96), 0.62) * smoothstep(-0.06, 0.16, y) + 0.05, h = 1.0 - abs(x) / w - (b - 0.42) * (0.5 + 1.5 * y) - y * y * 0.35;
  float f = smoothstep(0.0, 0.75, h); if (f <= 0.0) discard;
  vec3 c = vec3(1.0, 0.2, 0.02) * f + vec3(1.0, 0.45, 0.07) * f * f * 1.1 + vec3(1.0, 0.75, 0.3) * pow(f, 5.0) * 0.7; o = vec4(c * 0.85 * vS.y * soft(0.25), f * 0.35 * vS.y);
}`;

/** One beam per instance, plus (kind 1) the star of the lamp itself. */
const BEAM_VS = `${HEAD()}
layout(location=5) in vec4 iA; layout(location=6) in vec4 iB; // lamp + strength; axis + kind
uniform mat4 uVP; uniform vec3 uEye, uRt, uUpv; out vec2 q; out vec3 vP; flat out vec4 vA, vL; flat out float vFar;
void main() { // the farther the eye, the smaller the halo: from space a lighthouse is a pinprick
  q = vec2(gl_VertexID >> 1, gl_VertexID & 1); q.y = q.y * 2.0 - 1.0; vA = iB; vL = iA; float D = distance(uEye, iA.xyz); vFar = smoothstep(110.0, 420.0, D);
  if (iB.w < 0.5) { float x = q.x * ${BEAM}.0; vec3 p = iA.xyz + iB.xyz * x, s = normalize(cross(iB.xyz, uEye - p)); vP = p + s * q.y * (0.55 + 0.095 * x); }
  else { q.x = q.x * 2.0 - 1.0; vP = iA.xyz + (uRt * q.x + uUpv * q.y) * max(1.6, D * mix(0.075, 0.0055, vFar)); }
  gl_Position = uVP * vec4(vP, 1.0);
}`;
const BEAM_FS = `${HEAD()} ${SOFT}
in vec2 q; in vec3 vP; flat in vec4 vA, vL; flat in float vFar; uniform highp sampler3D uNoise; uniform vec3 uEye; uniform float uT; out vec4 o;
void main() {
  vec3 d = normalize(vP - uEye), warm = vec3(1.0, 0.8, 0.5);
  if (vA.w > 0.5) { float r = length(q), f = pow(max(dot(vA.xyz, normalize(uEye - vL.xyz)), 0.0), 90.0), ray = pow(max(0.0, 1.0 - abs(q.y) * 7.0), 3.0) * max(0.0, 1.0 - abs(q.x)); if (r > 1.0) discard; float g = (1.0 - r) * (1.0 - r);
    o = vec4(warm * vL.w * soft(2.0) * (g * g * mix(0.5 + 9.0 * f, 1.1 + 1.5 * f, vFar) + (1.0 - vFar) * (0.03 * g / (0.01 + r * r) * (0.1 + f) + ray * f * 1.6)), 0.0); return; }
  float x = q.x * ${BEAM}.0, c = dot(d, vA.xyz), s = max(0.34, sqrt(max(0.0, 1.0 - c * c))), n = texture(uNoise, vP * 0.017 + vec3(uT * 0.012, 0.0, 0.0)).r * 0.6 + texture(uNoise, vP * 0.06 - uT * 0.01).g * 0.4;
  float wide = 0.55 + 0.095 * x, k = exp(-5.5 * q.y * q.y) * (1.0 - q.y * q.y) / (0.75 + wide * 0.5) * pow(1.0 - q.x, 1.5) * smoothstep(0.0, 0.004, q.x), phase = 0.32 + 2.2 * pow(max(-c, 0.0), 5.0) + 0.35 * max(c, 0.0);
  o = vec4(warm * vL.w * k * phase * (0.12 + 1.5 * smoothstep(0.25, 0.75, n)) / s * 0.62 * soft(4.0) * smoothstep(5.0, 55.0, distance(vP, uEye)) * (1.0 - vFar), 0.0);
}`;

/** Specks in the air round the camera: a box of points that wraps with the walker. By night they glow, by day the sun finds them. */
const MOTE_VS = `${HEAD()}
uniform mat4 uVP; uniform vec3 uRt, uUpv, uSunV, uDrift; uniform float uPix; out vec2 q; out vec3 vP; flat out vec4 vS;
${FIELD_GLSL}
void main() {
  uint id = uint(gl_InstanceID); vec3 h = vec3(h01(id * 5u + 1u), h01(id * 5u + 2u), h01(id * 5u + 3u)); float s = h01(id * 5u + 4u), L = 44.0;
  vec3 w = vec3(sin(uT * 0.23 + s * 40.0), sin(uT * 0.19 + h.x * 50.0), sin(uT * 0.21 + h.y * 60.0)) * 1.3, eye = normalize(uEye); float night = smoothstep(0.03, -0.1, dot(eye, uSunV));
  vec3 p = uEye + (fract(h + (w + uDrift * (1.0 - night) - uEye) / L) - 0.5) * L, up = normalize(p); vec4 f = textureLod(uSurfV, up, 0.0), l = textureLod(uLifeV, up, 0.0);
  float alt = night > 0.5 ? 0.35 + 1.9 * h.z * h.z + 0.3 * sin(uT * 0.9 + s * 70.0) + l.r * 1.4 * h.x : 0.3 + 3.2 * h.z + 0.5 * sin(uT * 0.3 + s * 30.0); p = up * (PR + f.r + max(f.g, 0.0) + alt);
  float d = distance(p, uEye), ok = smoothstep(0.2, 0.45, l.g) * step(f.g, 0.25) * (1.0 - smoothstep(0.1, 0.4, l.a)) * (1.0 - smoothstep(55.0, 80.0, f.r)) * smoothstep(21.0, 14.0, d) * smoothstep(0.35, 1.1, d) * (1.0 - min(1.0, uGale * 5.0));
  float b = pow(max(0.0, sin(uT * (0.55 + 0.5 * h.x) + s * 90.0)), 5.0) * night * step(h.y, 0.25 + 0.5 * l.g + l.r * 0.3), day = 1.0 - night;
  float size = night > 0.5 ? max(0.085, d * uPix * 2.6) : max(0.0075 + 0.01 * h.x * h.x, d * uPix * 0.8); vS = vec4(night > 0.5 ? b * 1.0 : (0.0075 + 0.01 * h.x * h.x) / size, night, s, 0.0);
  q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vP = p + (uRt * q.x + uUpv * q.y) * size; gl_Position = uVP * vec4(vP, 1.0); vS.x *= ok; if (vS.x < 0.003) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
}`;
const MOTE_FS = (lit: string): string => `${HEAD(lit)}
in vec2 q; in vec3 vP; flat in vec4 vS; out vec4 o;
void main() {
  float r = dot(q, q); if (r > 1.0) discard;
  if (vS.y > 0.5) { float g = 1.0 - sqrt(r); vec3 c = mix(vec3(0.62, 1.0, 0.16), vec3(1.0, 0.86, 0.2), vS.z); o = vec4((c * (g * g * g * 0.5) + vec3(1.0, 1.0, 0.7) * smoothstep(0.06, 0.0, r) * 2.6) * vS.x, 0.0); return; }
  float t = max(dot(normalize(vP - uCam), uSun), 0.0), a = vS.x * vS.x * (1.0 - r) * (0.06 + 0.94 * pow(t, 5.0)); vec3 c = litSurface(vP, uSun, vec3(0.75, 0.7, 0.55), 1.0, 0.6, 1.0) * (0.5 + 5.0 * pow(t, 8.0)); o = vec4(applyAir(c, vP) * a, a * 0.6);
}`;

/** Butterflies: two wings and a thin body, on a path of their own over the flowers. */
const FLY_VS = `${HEAD()}
uniform mat4 uVP; uniform vec3 uSunV; out vec2 q; out vec3 vP, vN; flat out vec3 vK;
${FIELD_GLSL}
vec3 roam(vec3 h, float s, float t) { float a = t * (0.32 + 0.2 * h.x) + s * 60.0; return vec3(sin(a) + 0.45 * sin(a * 2.7 + h.y * 9.0) + 0.12 * sin(a * 9.1), sin(a * 0.83 + h.z * 7.0) + 0.45 * sin(a * 3.1) + 0.1 * sin(a * 8.3), cos(a * 0.91 + h.x * 5.0) + 0.4 * cos(a * 2.3)) * 2.1; }
void main() {
  uint id = uint(gl_InstanceID); vec3 h = vec3(h01(id * 7u + 11u), h01(id * 7u + 12u), h01(id * 7u + 13u)); float s = h01(id * 7u + 14u), L = 36.0;
  vec3 a = fract(h - uEye / L) - 0.5, p = uEye + a * L, up = normalize(p); vec4 l = textureLod(uLifeV, up, 0.0); vec3 o0 = roam(h, s, uT), o1 = roam(h, s, uT + 0.12);
  float bob = sin(uT * 2.1 + s * 20.0) * 0.16 + sin(uT * 5.3 + s * 50.0) * 0.05; vec3 w = p + o0, wu = normalize(w); vec4 f = textureLod(uSurfV, wu, 0.0); w = wu * (PR + f.r + 0.55 + 0.85 * h.z + bob);
  vec3 fw = o1 - o0; fw = normalize(fw - wu * dot(fw, wu)); vec3 rt = cross(fw, wu); float sleep = step(dot(wu, uSunV), 0.06), d = distance(w, uEye);
  float ok = step(0.3, l.g) * step(l.r, 0.6) * step(f.g, 0.05) * step(l.a, 0.1) * step(f.r, 60.0) * (1.0 - sleep) * step(max(abs(a.x), max(abs(a.y), abs(a.z))), 0.46) * step(uGale, 0.06) * step(2.2, d);
  int v = gl_VertexID % 6; q = v == 0 ? vec2(0.0) : v == 1 || v == 3 ? vec2(1.0, 0.0) : v == 2 || v == 5 ? vec2(0.0, 1.0) : vec2(1.0); float side = gl_VertexID < 6 ? 1.0 : -1.0;
  float gl = smoothstep(0.55, 0.8, sin(uT * 0.9 + s * 33.0)), fl = mix(0.55 + 0.95 * sin(uT * (46.0 + 9.0 * h.x) + s * 100.0), 0.32, gl * 0.85), z = (0.056 + 0.026 * h.y) * smoothstep(2.2, 4.0, d); vec3 out0 = rt * side * cos(fl) + wu * sin(fl);
  vP = w + (out0 * q.x + fw * (q.y - 0.5) * 1.45) * z * ok; vN = normalize(wu * cos(fl) - rt * side * sin(fl)); vK = vec3(s, h.x, 0.0); gl_Position = uVP * vec4(vP, 1.0); if (ok < 0.5) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
}`;
const FLY_FS = (lit: string): string => `${HEAD(lit)}
in vec2 q; in vec3 vP, vN; flat in vec3 vK; out vec4 o;
void main() { // a forewing and a hindwing, dark at the edge, with a pale spot
  float x = q.x, y = q.y * 2.0 - 1.0, py = y * 0.725 - 0.02, r = length(vec2(x + 0.02, py)), an = atan(py, x + 0.02), s = vK.x; // both wings grow from one joint: a pointed one in front, a round scalloped one behind
  float fore = pow(max(cos(clamp((an - 0.5) * 1.55, -1.57, 1.57)), 0.0), 0.62) * 0.98, hind = pow(max(cos(clamp((an + 0.62) * 1.45, -1.57, 1.57)), 0.0), 0.45) * (0.68 + 0.022 * sin(an * 21.0)), w = max(fore, hind) - r, body = step(x, 0.045) * step(abs(y + 0.03), 0.48);
  if (w < 0.0 && body < 0.5) discard; vec3 c = s < 0.3 ? vec3(0.66, 0.2, 0.025) : s < 0.5 ? vec3(0.62, 0.46, 0.07) : s < 0.72 ? vec3(0.5, 0.47, 0.37) : s < 0.9 ? vec3(0.08, 0.2, 0.52) : vec3(0.42, 0.055, 0.035);
  float front = step(hind, fore), rim = max(smoothstep(0.13, 0.05, w), front * smoothstep(0.62, 0.8, r)), vein = smoothstep(0.03, 0.0, abs(fract(an * 3.1 + 0.2) - 0.5) - 0.02) * smoothstep(0.15, 0.35, r), spot = smoothstep(0.06, 0.035, length(vec2(x - 0.66, py - 0.36))) + smoothstep(0.065, 0.04, length(vec2(x - 0.4, py + 0.3)));
  c *= (1.0 - 0.45 * vein) * (0.55 + 0.6 * smoothstep(0.05, 0.4, r)); c = mix(c, vec3(0.02, 0.014, 0.012), rim * 0.92); c = mix(c, vec3(0.5, 0.42, 0.25), min(spot, 1.0) * 0.7); if (body > 0.5) c = vec3(0.02, 0.016, 0.013);
  vec3 n = gl_FrontFacing ? vN : -vN; o = vec4(applyAir(litSurface(vP, normalize(vN), c, 0.96, 0.45, 1.0) + n * 0.0, vP), 0.0);
}`;

export class Haze implements Drawable {
  name = 'haze';
  private smoke: Shader; private fire: Shader; private beam: Shader; private mote: Shader; private fly: Shader;
  private vao: Record<'smoke' | 'fire' | 'beam', WebGLVertexArrayObject>; private none: WebGLVertexArrayObject; private st: Record<'smoke' | 'fire' | 'beam', Stream>;
  private n = { smoke: 0, fire: 0, beam: 0 }; private data = { smoke: new Float32Array(8 * 220), fire: new Float32Array(8 * 24), beam: new Float32Array(8 * 48) };
  private drift: Vec3 = [0, 0, 0];
  /** Things that smoulder after a fire from the sky (src/flora/ejecta.ts): place, a number of their own 0..1, strength. */
  smoulder: (f: Frame) => Array<{ p: Vec3; seed: number; k: number }> = () => [];
  constructor(private gl: GL, private r: Renderer, private field: Field, private villages: Villages) {
    this.smoke = new Shader(gl, SMOKE_VS, SMOKE_FS(r.litGlsl), 'smoke'); this.fire = new Shader(gl, FIRE_VS, FIRE_FS, 'hearth'); this.beam = new Shader(gl, BEAM_VS, BEAM_FS, 'beam');
    this.mote = new Shader(gl, MOTE_VS, MOTE_FS(r.litGlsl), 'motes'); this.fly = new Shader(gl, FLY_VS, FLY_FS(r.litGlsl), 'butterflies');
    this.none = gl.createVertexArray()!;
    const make = (div: number): [WebGLVertexArrayObject, Stream] => { const s = new Stream(gl), v = gl.createVertexArray()!; gl.bindVertexArray(v); gl.bindBuffer(gl.ARRAY_BUFFER, s.buf); for (let i = 0; i < 2; i++) { gl.enableVertexAttribArray(5 + i); gl.vertexAttribPointer(5 + i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(5 + i, div); } gl.bindVertexArray(null); return [v, s]; };
    const a = make(PUFFS), b = make(SPARKS + 3), c = make(1); this.vao = { smoke: a[0], fire: b[0], beam: c[0] }; this.st = { smoke: a[1], fire: b[1], beam: c[1] };
  }

  update(f: Frame): void {
    const eye = f.cam.pos, V = this.villages, D = this.data, n = this.n; n.smoke = n.fire = n.beam = 0;
    this.drift = mad(this.drift, this.field.breeze(eye), f.dt * 0.35);
    const plumes: Array<{ d: number; row: number[] }> = [], puff = (p: Vec3, seed: number, amount: number): void => { const d = len(sub(p, eye)), k = amount * clamp((300 - d) / 60, 0, 1); if (k > 0.02) plumes.push({ d, row: [...p, seed, ...this.field.breeze(p), k] }); };
    for (const q of this.smoulder(f)) puff(q.p, 2 + q.seed, q.k);
    for (const v of V.list) {
      const away = len(sub(mul(v.dir, R + 5), eye)); if (away > 1500) continue;
      const day = dot(v.dir, f.sun), dusk = 1 - clamp((day - 0.05) / 0.2, 0, 1);
      if (away < 340) for (const it of v.items) if (it.kind === 'house' && it.chimney && it.stand > 0.99 && it.scale > 0 && it.town > 0.15) { const on = it.seed < 0.35 + 0.5 * dusk ? 1 : it.seed < 0.75 ? 0.4 : 0; if (on) puff(V.point(it, it.chimney), it.seed, on * Math.min(1, it.town * 1.4)); }
      if (away < 340) for (const it of v.items) if (it.fell !== undefined && f.time - it.fell < 8 && it.kind !== 'yard' && it.kind !== 'pier') { const age = f.time - it.fell; puff(mul(it.dir, R + it.y + 0.5), -Math.max(0.01, age), it.kind === 'mill' || it.kind === 'light' ? 1 : 0.9); }
      const h = v.hearth;
      if (h && h.stand > 0.99 && h.town > 0.15 && away < 260) {
        const wet = clamp(1 - f.sim.stormPower * 1.2, 0, 1), k = Math.min(1, h.town * 2) * wet * (0.18 + 0.82 * dusk), foot = V.point(h, [0, 0.12, 0]);
        puff(V.point(h, [0, 0.9, 0]), h.seed, 0.5 * k); if (n.fire < 24) D.fire.set([...foot, h.seed, 0.55 + 0.45 * dusk, k, 0, 0], n.fire++ * 8);
      }
      const L = v.items.find((i) => i.kind === 'light');
      if (L && L.stand > 0.99 && L.scale > 0 && L.town > 0.12 && day < 0.16) {
        const p = V.point(L, [0, LIGHT_Y, 0]), k = clamp((0.16 - day) / 0.12, 0, 1) * Math.min(1, L.town * 2) * f.omens.reduce((m, o) => (o.kind === 'feast' && len(sub(p, o.pos)) < o.reach ? Math.min(m, 1 - 0.94 * o.power) : m), 1), a = f.time * 0.5 + L.seed * 6, ax = norm(mad(add(mul(L.fwd, Math.cos(a)), mul(L.right, Math.sin(a))), L.dir, -0.13));
        const back = norm(mad(mul(tangent(ax, L.dir), -1), L.dir, -0.13)); for (const q of [ax, back]) if (n.beam < 45) { if (len(sub(p, eye)) < 420) D.beam.set([...p, k, ...q, 0], n.beam++ * 8); D.beam.set([...p, k, ...q, 1], n.beam++ * 8); }
        // (The keeper turns the lamp down for a festival: the lanterns are the light of that night.) Where it sweeps over the water something should shine back.
        for (const q of [ax, back]) { const e = norm(mad(p, q, 52)), g = f.sim.ground(e), at = mul(e, R + g.h + Math.max(0, g.water) + 5), d = len(sub(at, eye)); if (d < 220) f.lights.push({ pos: at, color: mul([1, 0.78, 0.46], 5 * k), radius: 34 }); }
      }
    }
    plumes.sort((a, b) => b.d - a.d); for (const q of plumes.slice(-220)) D.smoke.set(q.row, n.smoke++ * 8);
  }

  private common(p: Shader, f: Frame, vp: Mat4): Shader {
    const c = f.cam, rt = norm(cross(c.fwd, c.up)), up = cross(rt, c.fwd);
    p.m4('uVP', vp).v3('uRt', rt).v3('uUpv', up).f('uNF', c.near, c.far).tex('uDepth', 4, this.r.sceneDepth); return p;
  }
  opaque(f: Frame, vp: Mat4): void {
    const gl = this.gl, up = norm(f.cam.pos); if (len(f.cam.pos) - R > 90 || dot(up, f.sun) < 0 || f.quality === 'low') return;
    const p = this.fly.use(); this.r.bindLit(p, f); this.field.bind(p, f); p.m4('uVP', vp).v3('uSunV', f.sun); gl.disable(gl.CULL_FACE); gl.bindVertexArray(this.none); gl.drawArraysInstanced(gl.TRIANGLES, 0, 12, FLIES); gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
  }
  transparent(f: Frame, vp: Mat4): void {
    const gl = this.gl, n = this.n;
    if (n.beam) { const p = this.beam.use(); this.field.bind(p, f); this.common(p, f, vp); this.st.beam.set(this.data.beam, n.beam * 8); gl.bindVertexArray(this.vao.beam); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n.beam); }
    if (n.smoke) { const p = this.smoke.use(); this.r.bindLit(p, f); this.field.bind(p, f); this.common(p, f, vp); this.st.smoke.set(this.data.smoke, n.smoke * 8); gl.bindVertexArray(this.vao.smoke); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n.smoke * PUFFS); }
    if (n.fire) { const p = this.fire.use(); this.field.bind(p, f); this.common(p, f, vp); this.st.fire.set(this.data.fire, n.fire * 8); gl.bindVertexArray(this.vao.fire); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n.fire * (SPARKS + 3)); }
    if (len(f.cam.pos) - R < 100) { const p = this.mote.use(); this.r.bindLit(p, f); this.field.bind(p, f); this.common(p, f, vp); p.v3('uSunV', f.sun).v3('uDrift', this.drift).f('uPix', (2 * Math.tan(f.cam.fovY / 2)) / f.height); gl.bindVertexArray(this.none); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, f.quality === 'low' ? MOTES / 2 : MOTES); }
    gl.bindVertexArray(null);
  }
}
