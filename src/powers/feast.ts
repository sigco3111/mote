/**
 * Festival. One click, and evening comes; the people light paper lanterns and let them go, wave after wave, from the meadow, the doorsteps
 * and the shore. They climb until they are stars among the stars, and the sky answers with fireworks.
 */
import { type Drawable, type Frame, type Omen, R } from '../contracts';
import { BALL, SMOKE } from '../fx/particles';
import { instanceVecs, Shader } from '../flora/kit';
import { clamp, cross, dot, invert, len, mad, mix3, mul, norm, type Mat4, type Vec3 } from '../math';
import { type MakePower, rnd, scaleAt, smooth } from './kit';
import { prime } from './prime';

const Z: Vec3 = [0, 0, 0], DUSK = 1.8, LIFT = 1.15, FIRST = 3.1, LAST = 14.6, END = 37, WAVES = 7; // s
/** A rocket: when it bursts, where, how, in which colours. */
interface Shell { at: number; pos: Vec3; foot: Vec3; kind: number; a: Vec3; b: Vec3; axis: Vec3; size: number; seed: number; stage: number }
interface Party {
  dir: Vec3; pos: Vec3; age: number; size: number; seed: number; struck: boolean; ended: boolean; wind: Vec3;
  night: Vec3; home: Vec3 | null; // where the sun is sent, and where it came from
  lake: number; // radius of the water that mirrors it, 0 = none near
  buf: WebGLBuffer; n: number; data: Float32Array; crowd: Int8Array; shells: Shell[];
}
const PEONY = 0, WILLOW = 1, RING = 2, TWIN = 3, GLITTER = 4, PALM = 5;
/** Colours of the stars in the shells: what strontium, barium, copper, sodium and charcoal burn like. */
const RED: Vec3 = [1, 0.10, 0.055], GREEN: Vec3 = [0.16, 1, 0.24], BLUE: Vec3 = [0.12, 0.30, 1], VIOLET: Vec3 = [0.62, 0.16, 1], GOLD: Vec3 = [1, 0.50, 0.13], SILVER: Vec3 = [0.80, 0.88, 1], ROSE: Vec3 = [1, 0.20, 0.42], AQUA: Vec3 = [0.10, 0.85, 0.85];
const PAIRS: Array<[Vec3, Vec3]> = [[RED, SILVER], [GOLD, BLUE], [VIOLET, GOLD], [ROSE, AQUA], [GREEN, GOLD], [BLUE, SILVER], [AQUA, ROSE], [GOLD, RED]];

const HEAD = '#version 300 es\nprecision highp float; precision highp int; precision highp sampler3D;';
const HASH = `uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 h3(uint a, uint b, uint c) { return vec3(pcg(uvec3(a, b, c)) >> 8u) / 16777216.0; }`;
const WATER = `uniform float uLake; uniform highp sampler2D uZ; uniform highp samplerCube uSurfT; uniform mat4 uInv; uniform vec3 uEye;
/** How much of the mirror is here: only where the pixel shows water, and the more the flatter one looks at it. */
float water() {
  vec4 q = uInv * vec4(gl_FragCoord.xy / vec2(textureSize(uZ, 0)) * 2.0 - 1.0, texelFetch(uZ, ivec2(gl_FragCoord.xy), 0).r * 2.0 - 1.0, 1.0); vec3 P = q.xyz / q.w, d = normalize(P); vec4 f = textureLod(uSurfT, d, 0.0);
  float c = max(dot(normalize(uEye - P), d), 0.0); return smoothstep(0.02, 0.15, f.g) * smoothstep(0.6, 0.25, abs(length(P) - ${R}.0 - f.r - f.g)) * (0.04 + 0.96 * pow(1.0 - c, 4.0));
}
`;
/** Where lantern i is and how it burns; shared by the paper and by the light round it. */
const LANTERN = `layout(location=5) in vec4 i0; layout(location=6) in vec4 i1; uniform mat4 uVP; uniform highp samplerCube uSurfT; uniform vec3 uEye, uWind; uniform float uAge, uT, uSz, uPix; const float R = ${R}.0;
vec3 U, X, Z_; float glow, open_, size_, dim;
bool lantern(out vec3 p) {
  float t = uAge - i0.w, life = mix(25.0, 34.0, i1.y); p = vec3(0.0); if (t <= 0.0 || t >= life) return false;
  float own = step(1.5, i1.w), u = max(t - mix(${LIFT.toFixed(2)}, 0.10, own), 0.0), ph = i1.y * 40.0 + i1.x * 17.0, v = mix(2.1, 4.0, i1.x) * sqrt(uSz), afloat = step(0.5, i1.w) - own, y = (1.0 - afloat) * (mix(1.05, 1.66, own) + v * (u - 1.9 * (1.0 - exp(-u / 1.9)))); /* i1.w: 0 out of a villager's arms, 1 set on the water, 2 out of the hands of the explorer */
  U = i0.xyz; vec4 f = textureLod(uSurfT, U, 0.0); vec3 t1 = normalize(cross(U, vec3(0.3, 0.8, 0.5))), t2 = cross(U, t1);
  // The air carries them all the same way, and each a little its own.
  vec2 w = vec2(sin(u * 0.33 + ph) + 0.5 * sin(u * 0.71 + ph * 1.7), cos(u * 0.29 + ph * 1.3) + 0.5 * cos(u * 0.63 + ph)) * (0.5 + 0.045 * y) * smoothstep(0.0, 5.0, u);
  p = U * (R + f.r + max(f.g, 0.0) + y) + uWind * (u - 2.5 * (1.0 - exp(-u / 2.5))) * (0.35 + 0.012 * y) + t1 * w.x + t2 * w.y; p += U * afloat * (0.04 * sin(uT * 1.7 + ph) - 0.05);
  vec2 lean = vec2(sin(uT * 1.25 + ph), cos(uT * 1.05 + ph * 1.4)) * 0.085 * smoothstep(0.0, 1.5, u); vec3 up = normalize(U + t1 * lean.x + t2 * lean.y + uWind * 0.10); float a = ph + u * (i1.z - 0.5) * 0.9;
  X = normalize(t1 * cos(a) + t2 * sin(a) - up * dot(t1 * cos(a) + t2 * sin(a), up)); Z_ = cross(X, up); U = up;
  open_ = smoothstep(0.0, 0.8, t); glow = smoothstep(-0.05, 0.4, t) * smoothstep(life, life - 5.0, t) * (0.88 + 0.12 * sin(uT * 9.0 + ph * 3.0) * sin(uT * 5.3 + ph)); size_ = mix(0.76, 1.06, i1.z) * mix(1.0, uSz, 0.35) * mix(0.55, 1.0, open_);
  float px = distance(p, uEye) * uPix * 1.5; dim = 1.0; if (size_ * 0.4 < px) { dim = max(0.18, size_ * 0.4 / px); dim *= dim; size_ = px / 0.4; }
  return true;
}`;

export const createFeast: MakePower = (kit) => {
  const { gl } = kit, live: Party[] = [], SEG = 24, STEP = 13, none = gl.createVertexArray()!;

  // The paper: a tube that closes at the top, drawn from two numbers per corner: how far along the side, how far round.
  const vao = gl.createVertexArray()!, corners = new Float32Array((SEG + 1) * (STEP + 1) * 2), index = new Uint16Array(SEG * STEP * 6);
  for (let i = 0, o = 0; i <= STEP; i++) for (let k = 0; k <= SEG; k++) { corners[o++] = i < 7 ? (0.78 * i) / 6 : 0.78 + (0.22 * (i - 6)) / (STEP - 6); corners[o++] = k / SEG; } // half of the rings where it bends
  for (let i = 0, o = 0; i < STEP; i++) for (let k = 0; k < SEG; k++) { const a = i * (SEG + 1) + k, b = a + SEG + 1; index.set([a, a + 1, b, b, a + 1, b + 1], o); o += 6; }
  gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW); gl.bindVertexArray(null);

  const paper = new Shader(gl, `${HEAD} layout(location=0) in vec2 aG; ${LANTERN} out vec3 vP, vN; out vec2 vS; flat out vec4 vF; flat out vec3 vK;
/** Radius and height, from the open foot to the crown. k: 0 = tall and straight .. 1 = round as an onion. */
vec2 prof(float t, float k) { float s = min(t / 0.78, 1.0), q = clamp((t - 0.78) / 0.22, 0.0, 1.0) * 1.5708; return vec2(mix(0.262 + 0.080 * sin(s * 1.5), 0.175 + 0.235 * sin(s * 2.0), k) * pow(max(cos(q), 0.0), 0.72), s * 0.84 + 0.16 * sin(q)); }
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vP = vN = vec3(0.0); vS = vec2(0.0); vF = vec4(0.0); vK = vec3(0.0); vec3 p; if (!lantern(p)) return;
  float k = fract(i1.z * 7.3), a = aG.y * 6.2831853, ribs = 8.0; vec2 c = prof(aG.x, k), e = prof(min(aG.x + 0.02, 1.0), k), b = prof(max(aG.x - 0.02, 0.0), k), g = e - b; float puff = 1.0 - 0.055 * pow(abs(cos(a * ribs * 0.5)), 6.0) * smoothstep(1.0, 0.8, aG.x); c.x *= puff * mix(0.45, 1.0, open_);
  vec3 o = X * cos(a) + Z_ * sin(a), q = o * c.x + U * c.y; vN = normalize(o * g.y - U * g.x + o * 1e-4); vP = p + q * size_; vS = vec2(aG.y * ribs, c.y); vF = vec4(p + U * 0.13 * size_, size_); vK = vec3(glow, i1.z, dim); gl_Position = uVP * vec4(vP, 1.0);
}`, `${HEAD} in vec3 vP, vN; in vec2 vS; flat in vec4 vF; flat in vec3 vK; uniform vec3 uCam; uniform sampler3D uNoise; out vec4 o;
void main() {
  vec3 v = normalize(uCam - vP), n = normalize(vN); float turn = dot(n, v), face = abs(turn), y = vS.y; bool in_ = gl_FrontFacing;
  // The flame shows through the paper wherever the eye's ray passes near it; the rest of the paper glows by its light, less the higher up.
  vec3 w = vF.xyz - uCam; float b = dot(w, -v), d2 = max(dot(w, w) - b * b, 0.0) / (vF.w * vF.w), core = exp(-d2 / 0.0042), warm = exp(-d2 / 0.045), up = 1.0 / (1.0 + 5.5 * max(y - 0.10, 0.0) * max(y - 0.10, 0.0) * 4.0);
  vec4 f = texture(uNoise, vec3(vS.x * 0.55, y * 1.9, vK.y * 9.0)), g = texture(uNoise, vec3(vS.x * 2.3, y * 0.9, vK.y * 5.0)); float fibre = 0.80 + 0.28 * f.r + 0.20 * (g.g - 0.5);
  float r = abs(fract(vS.x) - 0.5), rw = fwidth(vS.x), rib = 1.0 - 0.55 * smoothstep(0.5 - 0.035 - rw, 0.5 - rw * 0.5, r) * smoothstep(0.6, 0.1, rw), hoop = 1.0 - 0.45 * (smoothstep(0.012, 0.004, abs(y - 0.30)) + smoothstep(0.012, 0.004, abs(y - 0.58))) * smoothstep(0.03, 0.004, fwidth(y)), rim = smoothstep(0.012, 0.028, y);
  vec3 low = vK.y < 0.80 ? vec3(1.0, 0.46, 0.10) : vK.y < 0.88 ? vec3(1.0, 0.27, 0.09) : vec3(1.0, 0.64, 0.28), high = vK.y < 0.80 ? vec3(1.0, 0.17, 0.018) : vK.y < 0.88 ? vec3(0.95, 0.09, 0.03) : vec3(1.0, 0.34, 0.08);
  vec3 c = mix(high, low, up) * (0.20 + 1.15 * up) * fibre * rib * hoop * mix(0.72, 1.0, face); c += low * warm * 0.80 * fibre * rib + vec3(1.0, 0.74, 0.36) * core * 2.6; if (in_) c = c * 1.4 + low * 0.35; c = mix(vec3(0.05, 0.03, 0.015) * (0.3 + up), c, in_ ? 1.0 : rim);
  o = vec4(c * vK.x * mix(1.0, vK.z, 0.8) * 1.7 + vec3(0.010, 0.011, 0.015) * fibre, 0.0);
}`, 'feast lantern');

  // The air round every one of them glows a little.
  const halo = new Shader(gl, `${HEAD} ${LANTERN} uniform vec3 uRight, uUpv; uniform float uLake; out vec2 vQ; flat out vec2 vK;
void main() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vQ = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vK = vec2(0.0); vec3 p; if (!lantern(p)) return; vK = vec2(glow * dim, i1.z); float w = size_ * (uLake > 0.0 ? 2.8 : 1.9); vec3 q = p + U * 0.35 * size_, X2 = uRight * w, Y2 = uUpv * w;
  if (uLake > 0.0) { vec3 d = normalize(q); float h = length(q) - uLake, sw = sin(uT * 2.3 + i1.x * 50.0); q = d * (uLake - h) + uRight * sw * 0.10 * size_; X2 *= 0.17; Y2 *= 0.62 + 0.012 * h + 0.10 * sin(uT * 3.1 + i1.y * 60.0); vK.x *= 1.0 / (1.0 + 0.010 * h); } // the small waves draw it out into a stroke
  gl_Position = uVP * vec4(q + X2 * vQ.x + Y2 * vQ.y, 1.0); }`,
    `${HEAD} in vec2 vQ; flat in vec2 vK; ${WATER} uniform float uLap; out vec4 o; void main() { float r = dot(vQ, vQ); if (r > 1.0) discard; float e = (1.0 - r) * (1.0 - r); if (uLake > 0.0) { float k = water(); if (k < 0.004) discard; float s = 0.62 + 0.24 * sin(gl_FragCoord.y * 0.46 + 2.4 * sin(vQ.x * 2.1 + vK.y * 40.0) + uLap * 3.0) + 0.20 * sin(gl_FragCoord.y * 1.13 - vQ.x * 3.0 + vK.y * 90.0 - uLap * 4.0); o = vec4(mix(vec3(1.0, 0.36, 0.07), vec3(1.0, 0.70, 0.32), e * e) * e * s * k * vK.x * 1.5, 0.0); return; } o = vec4((vK.y < 0.88 && vK.y > 0.80 ? vec3(1.0, 0.24, 0.12) : vec3(1.0, 0.40, 0.10)) * e * (0.030 / (r + 0.045)) * vK.x * 0.46, 0.0); }`, 'feast glow');

  // One shell: every star of it is thrown out at once, slowed by the air, and falls; the streak is where it was a moment ago.
  const stars = new Shader(gl, `${HEAD} ${HASH} uniform mat4 uVP; uniform vec3 uC, uFoot, uUp, uAx, uA, uB, uEye; uniform float uTau, uSeed, uS, uPix, uN, uLake, uT; uniform int uKind; out vec2 vQ; out vec3 vC; flat out float vR;
/** In the lake everything hangs head down, and the small waves pull it long. */
vec3 mir(vec3 p, float j) { if (uLake <= 0.0) return p; vec3 d = normalize(p); float h = length(p) - uLake; return d * (uLake - h * (1.0 + 0.10 * j)); }
vec3 o, e1, e2; float S, k, fall, late;
vec3 at(float t) { float e = (1.0 - exp(-k * t)) / k; return uC + o * S * e - uUp * fall * (t - (1.0 - exp(-1.4 * t)) / 1.4); }
vec3 climb(float s) { float q = 1.0 - (1.0 - s) * (1.0 - s); return mix(uFoot, uC, q) + (e1 * sin(s * 9.0 + uSeed * 7.0) + e2 * cos(s * 7.0 + uSeed * 3.0)) * 0.5 * (1.0 - s) * uS; }
void main() {
  int id = gl_InstanceID; uint u = uint(id), sd = uint(uSeed * 977.0); vec3 h = h3(u, 3u, sd), g = h3(u, 5u, sd); vec2 v = vec2(gl_VertexID & 1, gl_VertexID >> 1); gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vQ = v * 2.0 - 1.0; vC = vec3(0.0); vR = 0.0;
  e1 = normalize(cross(uAx, abs(uAx.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))); e2 = cross(uAx, e1); vec3 p0, p1, c; float w = 0.085 * uS, lum = 1.0;
  if (uTau < 0.0) { // on its way up: a head of fire that sheds sparks
    float s = 1.0 + uTau / 1.25; if (s <= 0.0 || id > 110) return;
    if (id < 1) { p1 = climb(s); p0 = climb(max(s - 0.05, 0.0)); w = 0.16 * uS; c = vec3(1.0, 0.72, 0.38); lum = 7.0; }
    else { float b = h.x * 1.02, a = (s - b) * 1.25; if (a < 0.0 || a > 0.75) return; vec3 d = normalize(h * 2.0 - 1.0 + 1e-3); p1 = climb(b) + d * a * 1.6 * uS - uUp * a * a * 4.0; p0 = climb(b) + d * max(a - 0.05, 0.0) * 1.6 * uS; w = 0.05 * uS; c = vec3(1.0, 0.46, 0.13); lum = 2.6 * (1.0 - a / 0.75) * (0.4 + 0.6 * step(0.4, fract(g.x + a * 9.0))); }
  } else if (id == 0) { // the flash
    vR = 1.0; float r = 15.0 * uS; vec3 z = normalize(uEye - uC), x = normalize(cross(uUp, z)); vC = mix(vec3(1.0, 0.92, 0.80), uA, 0.45) * exp(-uTau * 9.0) * 1.5; gl_Position = uVP * vec4(mir(uC, 0.0) + (x * vQ.x + cross(z, x) * vQ.y * (uLake > 0.0 ? 1.8 : 1.0)) * r, 1.0); return;
  } else {
    float f = (float(id) - 0.5) / uN, z = 1.0 - 2.0 * f, a = float(id) * 2.39996323 + uSeed; o = normalize(uAx * z + (e1 * cos(a) + e2 * sin(a)) * sqrt(max(1.0 - z * z, 0.0)) + (h - 0.5) * 0.10); float life = 1.9, tail = 0.15, spread = 0.93 + 0.12 * h.x; S = 50.0; k = 1.9; fall = 4.0; c = uA; if (uKind == 0 && h.y > 0.86) { spread *= 0.34; c = uB; }
    if (uKind == 1) { S = 42.0; k = 1.55; spread = 0.45 + 0.6 * sqrt(h.x); life = mix(2.6, 3.9, h.y); tail = 0.34; fall = 7.5; w *= 0.8; }
    else if (uKind == 2) { if (h.y < 0.74) { a = h.x * 6.2831853; o = normalize(e1 * cos(a) + e2 * sin(a) + (g - 0.5) * 0.05); spread = 0.98 + 0.04 * g.y; } else { spread = 0.30 + 0.10 * h.x; c = uB; } S = 46.0; tail = 0.10; }
    else if (uKind == 3) { if (h.y > 0.58) { spread *= 0.52; c = uB; } }
    else if (uKind == 4) { S = 40.0; spread = 0.35 + 0.75 * h.x; life = mix(1.9, 2.8, h.y); tail = 0.03; }
    else if (uKind == 5) { float arm = floor(h.x * 15.0), za = 1.0 - 2.0 * (arm + 0.5) / 15.0, aa = arm * 2.39996323 + uSeed; o = normalize(uAx * za + (e1 * cos(aa) + e2 * sin(aa)) * sqrt(1.0 - za * za) + (g - 0.5) * 0.09); spread = 0.25 + 0.80 * pow(h.y, 0.6); life = 2.5; tail = 0.26; fall = 6.0; k = 1.5; S = 41.0; }
    S *= spread * uS; fall *= sqrt(uS); if (uTau >= life) return; float x = uTau / life; p1 = at(uTau); p0 = at(max(uTau - tail, 0.0));
    float fl = fract(sin(float(id) * 12.9898 + floor(uTau * 15.0) * 78.233) * 43758.5453); lum = 8.5 * pow(1.0 - x, uKind == 1 || uKind == 5 ? 1.3 : 0.9) * mix(1.0, 0.35 + 1.1 * fl, smoothstep(0.35, 0.8, x)); if (uKind == 4) lum *= mix(1.0, step(0.72, fl) * 3.4, smoothstep(0.25, 0.45, x));
    c = mix(vec3(1.0, 0.95, 0.88), c, smoothstep(0.0, 0.16, uTau)); if (uKind == 4) c = mix(c, vec3(1.0, 0.93, 0.80), smoothstep(0.25, 0.45, x)); if (uKind == 1 || uKind == 5) c = mix(c, vec3(1.0, 0.20, 0.03), smoothstep(0.35, 0.95, x));
  }
  if (uLake > 0.0) { float j = sin(uT * mix(2.0, 5.0, g.x) + h.z * 40.0) + (g.y - 0.5); p0 = mir(p0, j); p1 = mir(p1, j); w *= 1.7; lum *= 0.75; }
  float px = distance(p1, uEye) * uPix; if (w < px * 0.85) { float q = w / (px * 0.85); lum *= max(q, 0.22); w = px * 0.85; } vec3 view = normalize(p1 - uEye), d = p1 - p0; d -= view * dot(d, view); float l = length(d); vec3 y = l > 1e-4 ? d / l : e1, xx = normalize(cross(y, view));
  vC = c * lum; gl_Position = uVP * vec4(mix(p0 - y * w, p1 + y * w, v.y) + xx * vQ.x * w, 1.0);
}`, `${HEAD} in vec2 vQ; in vec3 vC; flat in float vR; ${WATER} out vec4 o;
void main() {
  float k = uLake > 0.0 ? water() : 1.0; if (k < 0.004) discard; if (vR > 0.5) { float r = dot(vQ, vQ); if (r > 1.0) discard; o = vec4(vC * k * (1.0 - r) * (1.0 - r) * (0.25 + 0.05 / (r + 0.03)), 0.0); return; }
  float y = vQ.y * 0.5 + 0.5; o = vec4(vC * k * (1.0 - vQ.x * vQ.x) * y * y * smoothstep(1.0, 0.92, y), 0.0);
}`, 'feast stars');

  prime(gl, [paper, halo, stars]);

  /** The sun goes straight down where it stands, until it is night for the feast and for whoever watches it, but a blue night. */
  function nightfall(g: { dir: Vec3 }, f: Frame): Vec3 {
    const ups = f.zoom < 0.4 ? [g.dir, norm(f.player.pos)] : [g.dir], flat = mad(f.sun, g.dir, -dot(f.sun, g.dir)), h = len(flat) > 0.05 ? norm(flat) : norm(cross(g.dir, [0.3, 0.8, 0.5]));
    if (ups.every((u) => dot(u, f.sun) < -0.14)) return f.sun;
    for (let e = 0.16; e < 0.75; e += 0.02) { const s = mad(mul(h, Math.cos(e)), g.dir, -Math.sin(e)); if (ups.every((u) => dot(u, s) < -0.155)) return s; }
    return mad(mul(h, Math.cos(0.5)), g.dir, -Math.sin(0.5));
  }

  /** A feast is for those who stand in it: called on a far hill by somebody on foot, it comes to about sixty metres before him. */
  function close(at: Vec3, f: Frame): Vec3 {
    const u = norm(at), p = norm(f.player.pos), gap = Math.acos(clamp(dot(u, p), -1, 1)) * R, reach = 58;
    if (f.zoom > 0.3 || gap <= reach) return at;
    const way = norm(mad(u, p, -dot(u, p))), d = norm(mad(mul(p, Math.cos(reach / R)), way, Math.sin(reach / R))), g = f.sim.ground(d); return mul(d, R + g.h + Math.max(0, g.water));
  }
  function begin(at: Vec3, f: Frame): void {
    const dir = norm(at), size = scaleAt(f.zoom), here = norm(f.player.pos), near = f.zoom < 0.4 && len(mad(mul(dir, R), here, -R)) < 130, x = norm(cross(dir, Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), z = cross(dir, x);
    const spot = (c: Vec3, r: number, a: number): Vec3 => { const u = (Math.cos(a) * r) / R, v = (Math.sin(a) * r) / R; return norm([c[0] + x[0] * u + z[0] * v, c[1] + x[1] * u + z[1] * v, c[2] + x[2] * u + z[2] * v]); }, wet = (d: Vec3): number => f.sim.ground(d).water;
    // They come from the shore, from the meadow about the place, and from the hands of those who stand by the explorer.
    const shore: Vec3[] = []; for (let i = 0; i < 700 && shore.length < 60; i++) { const d = spot(dir, (6 + 80 * Math.sqrt(Math.random())) * size, rnd(0, 6.283)), w = wet(d); if (w > 0.02 && w < 0.55) shore.push(d); }
    let lake = 0, deep = 0.3; for (let i = 0; i < 260; i++) { const g = f.sim.ground(spot(dir, 95 * Math.sqrt(Math.random()) * size, rnd(0, 6.283))); if (g.water > deep) { deep = g.water; lake = R + g.h + g.water; } }
    // The villagers hold theirs until they let go, each in his own time (src/folk/people.ts tells where and when).
    const folk = (window as unknown as { __FOLK?: { people?: { lanterns?(at: Vec3, reach: number, by: Vec3): Array<{ dir: Vec3; go: number }> } } }).__FOLK?.people, held = folk?.lanterns?.(dir, 120 * size, here) ?? [];
    const n = Math.round((f.quality === 'high' ? 760 : f.quality === 'medium' ? 430 : 220) * clamp(size, 0.6, 1.4)), data = new Float32Array(n * 8), crowd = new Int8Array(n);
    for (let i = 0; i < n; i++) {
      let d: Vec3, float = 0, start = 0.5 + (i % WAVES) * 1.2 + rnd(0, 1.3); const kind = i / n, own = held[i - 1];
      if (i === 0 && near) { d = norm(mad(f.player.pos, f.player.heading, 0.34)); start = 0.58; float = 2; crowd[i] = 3; } // his own light, the moment he lets it go
      else if (own && i > 0) { d = own.dir; start = Math.max(0.05, own.go - LIFT); crowd[i] = near && len(mad(mul(d, R), here, -R)) < 26 ? 3 : 0; }
      else if (near && kind < 0.045 && !held.length) { d = spot(here, rnd(4, 17), rnd(0, 6.283)); crowd[i] = 3; }
      else if (shore.length > 5 && kind < 0.52) { const s = shore[Math.floor(Math.random() * shore.length)]; d = spot(s, rnd(0, 3.5), rnd(0, 6.283)); crowd[i] = dot(s, x) > dot(dir, x) ? 1 : 2; if (wet(d) > 0.9) d = s; }
      else { d = spot(dir, (3 + 46 * Math.sqrt(Math.random())) * size, rnd(0, 6.283)); if (wet(d) > 0.6) { if (Math.random() < 0.32) float = 1; else for (let k = 0; k < 5 && wet(d) > 0.6; k++) d = spot(dir, (3 + 60 * Math.sqrt(Math.random())) * size, rnd(0, 6.283)); } }
      data.set([d[0], d[1], d[2], start, Math.random(), Math.random(), Math.random(), float], i * 8);
    }
    const buf = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    // The programme of the fireworks: single shells at first, pairs, and three seconds of everything.
    const shells: Shell[] = [], seen = near ? norm(mad(dir, here, -dot(dir, here))) : x;
    for (let t = FIRST, i = 0; t < LAST; i++) {
      const last = t > LAST - 3.1, d = spot(mad(dir, seen, (14 * size) / R), rnd(4, 34) * size, rnd(0, 6.283)), g = f.sim.ground(d), foot = mul(d, R + g.h + Math.max(0, g.water)), h = rnd(44, 70) * (0.6 + 0.4 * size), [a, b] = PAIRS[Math.floor(Math.random() * PAIRS.length)], kind = last ? [PEONY, WILLOW, TWIN, GLITTER, WILLOW, PALM][i % 6] : [PEONY, WILLOW, RING, TWIN, PALM, GLITTER][i % 6];
      shells.push({ at: t + 1.25, pos: mad(foot, d, h), foot, kind, a: kind === WILLOW || kind === PALM ? GOLD : a, b, axis: norm([rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)]), size: rnd(0.75, 1.15) * (last ? 1.1 : 1) * (0.55 + 0.45 * size), seed: rnd(0, 9), stage: 0 });
      t += last ? rnd(0.12, 0.28) : i % 5 === 4 ? 0.12 : rnd(0.45, 0.75);
    }
    const night = nightfall({ dir }, f), old = live[live.length - 1], home = old && !old.ended && old.home ? old.home : dot(night, f.sun) > 0.9999 ? null : f.sun;
    live.push({ dir, pos: [...at], age: 0, size, seed: rnd(0, 9), struck: false, ended: false, wind: mul(norm(mad(cross(dir, seen), seen, 0.5)), 0.75), night, home, lake, buf, n, data, crowd, shells });
    if (live.length > 2) gl.deleteBuffer(live.shift()!.buf);
    kit.bus.emit('dusk', { sun: night, seconds: DUSK, hold: END + 1 });
    kit.bus.emit('power', { tool: 'feast', phase: 'gather', pos: at, power: 1 });
  }

  const glowAt = (g: Party, i: number, out: number[]): void => { // the same sum as in the shader, without the wind: enough to know where the light is
    const D = g.data, o = i * 8, t = g.age - D[o + 3], life = 25 + 9 * D[o + 5]; out[1] = 0; if (t <= 0 || t >= life) return;
    const own = D[o + 7] === 2, u = Math.max(0, t - (own ? 0.1 : LIFT)), v = (2.1 + 1.9 * D[o + 4]) * Math.sqrt(g.size); out[0] = D[o + 7] === 1 ? 0.5 : (own ? 1.66 : 1.05) + v * (u - 1.9 * (1 - Math.exp(-u / 1.9))); out[1] = (smooth(0, 0.8, t) * smooth(life, life - 5, t)) / (1 + (out[0] / 13) ** 2);
  };

  const picture: Drawable = {
    name: 'feast',
    opaque(f, vp) {
      if (!live.length) return; gl.disable(gl.CULL_FACE); paper.use().m4('uVP', vp).v3('uCam', f.cam.pos).tex('uNoise', 1, kit.noise, gl.TEXTURE_3D);
      for (const g of live) { set(paper, g, f, vp); gl.bindVertexArray(vao); instanceVecs(gl, g.buf, 2); gl.drawElementsInstanced(gl.TRIANGLES, index.length, gl.UNSIGNED_SHORT, 0, g.n); }
      gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
    },
    transparent(f, vp) {
      if (!live.length) return; const c = f.cam, right = norm(cross(c.fwd, c.up)), up = cross(right, c.fwd); gl.disable(gl.CULL_FACE);
      halo.use().v3('uRight', right).v3('uUpv', up).f('uLap', f.time).m4('uInv', invert(vp)).tex('uZ', 0, kit.depth());
      for (const g of live) { set(halo, g, f, vp).f('uLake', 0); gl.bindVertexArray(lampVao); instanceVecs(gl, g.buf, 2); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, g.n); if (g.lake > 0 && f.zoom < 0.5) { gl.disable(gl.DEPTH_TEST); halo.f('uLake', g.lake); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, g.n); gl.enable(gl.DEPTH_TEST); } }
      gl.bindVertexArray(none); stars.use().m4('uVP', vp).m4('uInv', invert(vp)).tex('uZ', 0, kit.depth()).tex('uSurfT', 3, f.sim.state.surf, gl.TEXTURE_CUBE_MAP).f('uT', f.time).v3('uEye', c.pos).f('uPix', (2 * Math.tan(c.fovY / 2)) / f.height); const many = f.quality === 'high' ? 1 : f.quality === 'medium' ? 0.6 : 0.35;
      for (const g of live) for (const s of g.shells) {
        const tau = g.age - s.at; if (tau < -1.25 || tau > 4) continue; const n = tau < 0 ? 111 : Math.round([820, 1150, 560, 980, 760, 900][s.kind] * many);
        stars.v3('uC', s.pos).v3('uFoot', s.foot).v3('uUp', norm(s.pos)).v3('uAx', s.axis).v3('uA', s.a).v3('uB', s.b).f('uTau', tau).f('uSeed', s.seed).f('uS', s.size).f('uN', n).f('uLake', 0).i('uKind', s.kind); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
        if (g.lake > 0 && f.zoom < 0.5) { gl.disable(gl.DEPTH_TEST); stars.f('uLake', g.lake); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n); gl.enable(gl.DEPTH_TEST); }
      }
      gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
    },
  };
  const lampVao = gl.createVertexArray()!;
  const set = (p: Shader, g: Party, f: Frame, vp: Mat4): Shader => { p.m4('uVP', vp).tex('uSurfT', 3, f.sim.state.surf, gl.TEXTURE_CUBE_MAP).v3('uEye', f.cam.pos).v3('uWind', g.wind).f('uAge', g.age).f('uT', f.time).f('uSz', g.size).f('uPix', (2 * Math.tan(f.cam.fovY / 2)) / f.height); return p; };

  return {
    id: 'feast', drawables: [picture],
    use(at, first, f) { if (first) begin(close(at, f), f); },
    update(f) {
      const q = [0, 0];
      for (let j = live.length - 1; j >= 0; j--) {
        const g = live[j]; g.age += f.dt;
        if (!g.struck && g.age > 1.2) { g.struck = true; kit.bus.emit('power', { tool: 'feast', phase: 'strike', pos: g.pos, power: 1 }); }
        if (!g.ended && g.age > END) { // the last lantern is a star: day comes back, unless the visitor has moved the sun himself
          g.ended = true; kit.bus.emit('power', { tool: 'feast', phase: 'end', pos: g.pos, power: 1 }); if (g.home && j === live.length - 1 && dot(f.sun, g.night) > 0.9996) kit.bus.emit('dusk', { sun: g.home, seconds: 15, hold: 0 });
        }
        if (g.age > END + 2) { gl.deleteBuffer(g.buf); live.splice(j, 1); continue; }
        // Light of the lanterns near the ground, gathered into four lamps.
        const W = [0, 0, 0, 0], P: Vec3[] = [Z, Z, Z, Z];
        for (let i = 0; i < g.n; i++) { glowAt(g, i, q); if (q[1] < 0.02) continue; const c = g.crowd[i], o = i * 8, r = (R + 2 + q[0]) * q[1]; W[c] += q[1]; P[c] = [P[c][0] + g.data[o] * r, P[c][1] + g.data[o + 1] * r, P[c][2] + g.data[o + 2] * r]; }
        for (let c = 0; c < 4; c++) if (W[c] > 0.3) f.lights.push({ pos: mul(P[c], 1 / W[c]), color: mul([1, 0.50, 0.17], Math.min(1.1, 0.115 * Math.sqrt(W[c]) * (c === 3 ? 1.4 : 1))), radius: (c === 3 ? 34 : 62) * Math.sqrt(g.size) });
        for (const s of g.shells) {
          const tau = g.age - s.at; if (tau < 0 || tau > 2.2) continue;
          if (s.stage < 1) { s.stage = 1; kit.bus.emit('firework', { pos: s.pos, size: s.size }); }
          if (s.stage < 2 && tau > 0.5) { s.stage = 2; kit.emit({ kind: SMOKE, shape: BALL, count: 14, pos: s.pos, size: 7 * s.size, vel: g.wind, spread: 3.5, life: 5, scale: 4.5 * s.size }); } // what the sparks leave behind: in the flash itself it would be a white ball
          f.lights.push({ pos: s.pos, color: mul(mix3(s.a, [1, 0.92, 0.86], 0.2 + 0.25 * Math.exp(-tau * 5)), 1.25 * Math.min(1.2, s.size) * Math.exp(-tau * 2.4)), radius: 175 * Math.min(1.35, s.size) });
        }
      }
    },
    omens: (): Omen[] => live.map((g) => ({ kind: 'feast', dir: g.dir, pos: mul(g.dir, 306), radius: 34 * g.size, reach: 150 * g.size, power: smooth(0, 1, g.age) * smooth(END + 1, END - 4, g.age), age: g.age, phase: g.age < 1.2 ? 'coming' : g.age < END - 3 ? 'now' : 'after' })),
  };
};
