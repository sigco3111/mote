/**
 * Mend: time turns back, the exact opposite of the meteor. A golden clock opens on the ground and its wheels run backwards; wherever its rim passes,
 * what was broken flies together again: houses, hills, meadows, trees. Sparks and rubble travel their way home, slow at first, fast at the end, as a
 * blast does when it is played in reverse.
 */
import { type Drawable, type Frame, type Omen, R } from '../contracts';
import { Shader } from '../flora/kit';
import { HOMES } from '../flora/village';
import { prime } from './prime';
import { BALL, DISC, DUST, FLASH, RING, SPARK } from '../fx/particles';
import { Fullscreen, FULLSCREEN_VS } from '../gl/gl';
import { add, cross, dot, invert, len, mad, mul, norm, sub, tangent, type Mat4, type Vec3 } from '../math';
import { arc, type Kit, type MakePower, rnd, scaleAt, smooth } from './kit';

const HUSH = 0.7; // s the world holds its breath
const REACH = 60, RUN = 3.5; // m, and s the rim takes to get there
const HOME = 5.5, SHUT = 6.4, GONE = 9; // s after the strike: the rim turns round; it is back in the middle; nothing is left
const RIM = 512, Z: Vec3 = [0, 0, 0];

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler3D;
uniform mat4 uVP; uniform highp samplerCube uSurfT; uniform sampler3D uNoise; uniform vec3 uDir, uX, uY, uEye; uniform float uFront, uEnd, uSize, uSince, uT, uPix, uSeed, uAmp, uBack;
const float PR = ${R}.0, TAU = 6.2831853; const vec3 GOLD = vec3(1.0, 0.56, 0.14), PALE = vec3(1.0, 0.88, 0.58);
uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 h3(uint a, uint b, uint c) { return vec3(pcg(uvec3(a, b, c)) >> 8u) / 16777216.0; }
vec3 at(float s, float a) { return uDir * cos(s / PR) + (uX * cos(a) + uY * sin(a)) * sin(s / PR); }
float land(vec3 d) { vec4 f = textureLod(uSurfT, d, 0.0); return PR + f.r + max(f.g, 0.0); }`;

// ---- The clock: light that lies on whatever is there.
const CLOCK = `${HEAD}
in vec2 vUv; out vec4 o; uniform sampler2D uZ; uniform mat4 uInv; uniform float uPulse;
float tick(float a, float n, float s) { return abs(fract(a / TAU * n + 0.5) - 0.5) / n * TAU * s; }
float line(float d, float w) { return exp(-d * d / (w * w)); }
void main() {
  float z = texelFetch(uZ, ivec2(gl_FragCoord.xy), 0).r; if (z >= 1.0) discard;
  vec4 q = uInv * vec4(vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0); vec3 P = q.xyz / q.w, n = normalize(P);
  float s = PR * 2.0 * asin(clamp(distance(n, uDir) * 0.5, 0.0, 1.0)); if (s > max(uFront, 24.0 * uSize * step(0.001, uPulse)) + 8.0 * uSize) discard;
  float a = atan(dot(n, uY), dot(n, uX)), r = s / uEnd, high = max(length(P) - land(n), 0.0), far = distance(P, uEye), w = max(0.05 * uSize, far * uPix * 0.75), here = land(n), steep = length(vec2(land(normalize(n + uX * 0.004)) - here, land(normalize(n + uY * 0.004)) - here)) / 1.2;
  float lies = max(exp(-max(high - 0.35, 0.0) * 1.3), 0.20 * exp(-high / 7.0)); vec3 g = n * PR;
  float grain = textureLod(uNoise, g * 0.11, 0.0).r, fine = textureLod(uNoise, g * 0.70, 0.0).b, L = 0.0;
  // Three wheels, the inner ones faster, all of them backwards.
  float a1 = a - uBack * 0.30, a2 = a - uBack * 0.80, a3 = a - uBack * 1.70;
  L += 1.2 * line(s - 0.965 * uEnd, w * 1.4) + 0.7 * line(s - 0.895 * uEnd, w) + 0.8 * line(s - 0.62 * uEnd, w) + 0.5 * line(s - 0.55 * uEnd, w) + 0.8 * line(s - 0.30 * uEnd, w) + 0.7 * line(s - 0.10 * uEnd, w);
  L += line(tick(a1, 60.0, s), w) * step(0.895, r) * step(r, 0.965) + 1.5 * line(tick(a1, 12.0, s), w * 2.4) * step(0.815, r) * step(r, 0.965);
  L += line(tick(a2, 48.0, s), w) * step(0.55, r) * step(r, 0.62) + 0.8 * line(tick(a2, 8.0, s), w * 1.7) * step(0.34, r) * step(r, 0.55) + line(tick(a3, 24.0, s), w) * step(0.235, r) * step(r, 0.30);
  // Light sweeps round backwards and wipes the years away.
  float b1 = mod(uBack * 1.25 - a, TAU), b2 = mod(uBack * 0.42 - a, TAU); L *= smoothstep(1.0, 0.45, steep) * smoothstep(2.0, 16.0, far) * (0.35 + 1.0 * fine);
  float wake = (exp(-b1 * 1.5) * step(r, 0.88) + exp(-b2 * 2.6) * step(r, 0.52)) * (0.25 + 1.1 * grain * grain), shown = smoothstep(0.0, 3.0 * uSize, uFront - s);
  float d = (s - uFront) / uSize + (grain - 0.47) * 4.0, brim = exp(-d * d / 1.6) * (0.45 + 1.7 * fine) + (d < 0.0 ? exp(d / 6.0) * 0.34 * (0.25 + grain) : 0.0);
  vec3 c = mix(GOLD, PALE, clamp(L * 0.35, 0.0, 0.7)) * L * shown * (0.45 + 1.0 * grain) * 1.5 + GOLD * wake * shown * 0.30 + mix(GOLD, PALE, 0.4) * brim * 2.4 * smoothstep(0.0, 2.0, uFront) + mix(GOLD, PALE, 0.35) * uPulse * exp(-s * s / (260.0 * uSize * uSize)) * 2.2;
  o = vec4(c * lies * uAmp, 0.0);
}`;

// ---- The rim stands up: a curtain of light whose threads run down into the ground.
const CURTAIN_VS = `${HEAD} out vec2 vG; out vec2 vK;
void main() {
  float a = float(gl_VertexID >> 1) / ${RIM}.0 * TAU, y = float(gl_VertexID & 1), s = uFront; vec3 d = at(s, a); s -= (textureLod(uNoise, d * PR * 0.11, 0.0).r - 0.47) * 4.0 * uSize; d = at(max(s, 0.1), a);
  float H = 12.0 * uSize * smoothstep(0.0, 9.0, uFront / uSize); vec3 p = d * (land(d) - 0.2 + H * y); vG = vec2(a * uEnd * 0.6, H * y / uSize); vK = vec2(y, smoothstep(1.0, 8.0, distance(p, uEye) / uSize)); gl_Position = uVP * vec4(p, 1.0);
}`;
const CURTAIN_FS = `${HEAD} in vec2 vG; in vec2 vK; out vec4 o;
void main() {
  float b = textureLod(uNoise, vec3(vG.x * 0.055, vG.y * 0.018 + uT * 0.13, 0.37), 0.0).g, c = textureLod(uNoise, vec3(vG.x * 0.21, vG.y * 0.040 + uT * 0.26, 0.71), 0.0).g, y = vK.x;
  float thread = pow(max(0.0, 1.0 - abs(b * 2.0 - 1.0) * 2.2), 3.0) + 1.2 * pow(max(0.0, 1.0 - abs(c * 2.0 - 1.0) * 2.6), 4.0), body = pow(1.0 - y, 1.8) * (0.07 + 0.95 * thread), foot = exp(-y * 9.0) * (0.35 + thread);
  o = vec4((GOLD * body * 1.5 + mix(GOLD, PALE, 0.6) * (foot * 0.9 + body * thread * 0.35)) * uAmp * vK.y, clamp(body * 0.55 + foot * 0.35, 0.0, 0.6) * min(uAmp, 1.0) * vK.y);
}`;

// ---- Sparks on their way home: from high up and far out, in a spiral, to the place they once left.
const GRAIN_VS = `${HEAD} out vec2 vQ; out vec2 vB;
vec3 way(vec3 h, vec3 k, float t) { float e = 1.0 - pow(clamp(t, 0.0, 1.0), 2.3); vec3 d = at(uEnd * sqrt(h.x) + e * (12.0 + 34.0 * k.x) * uSize, h.y * TAU - e * (1.2 + 1.5 * k.y)); return d * (land(d) + 0.15 + pow(e, 1.3) * (7.0 + 44.0 * k.z * k.z) * uSize); }
void main() {
  uint id = uint(gl_InstanceID); vec3 h = h3(id, 1u, uint(uSeed * 91.0)), g = h3(id, 2u, 7u), k = h3(id, 3u, 5u); gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vQ = vec2(0.0); vB = vec2(0.0);
  float life = mix(1.2, 2.4, g.y), home = sqrt(h.x) * ${RUN.toFixed(1)} + 0.35 + 2.4 * g.x * g.x, t = (uSince - home + life) / life; if (t <= 0.0 || t >= 1.0) return;
  vec3 p = way(h, k, t), b = way(h, k, t - 0.013), v = p - b, side = normalize(cross(v, p - uEye)); float dist = distance(p, uEye), px = dist * uPix, l = length(v), lim = min(1.0, 15.0 * px / max(l, 1e-4)); v *= lim; l *= lim; b = p - v; float w = mix(0.030, 0.075, g.z * g.z) * uSize, dim = 1.0; if (w < px * 1.1) { dim = sqrt(w / (px * 1.1)); w = px * 1.1; } w = min(w, px * 1.9);
  vQ = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vB = vec2(smoothstep(0.0, 0.15, t) * (0.35 + 1.4 * t * t) * max(dim, 0.12) * smoothstep(7.0, 30.0, dist), g.z);
  gl_Position = uVP * vec4(mix(b, p, vQ.y * 0.5 + 0.5) + v / max(l, 1e-4) * vQ.y * w * 2.0 + side * vQ.x * w * 2.2, 1.0);
}`;
const GRAIN_FS = `${HEAD} in vec2 vQ; in vec2 vB; out vec4 o; void main() { float r = vQ.x * vQ.x, e = 1.0 - vQ.y * vQ.y; if (r > 1.0) discard; float k = exp(-r * 7.0) * 3.4 + 0.3 * (1.0 - r); float w = min(vB.x, 1.0) * e * (0.5 + 0.5 * vQ.y); o = vec4(mix(GOLD, PALE, 0.1 + 0.45 * vB.y) * k * vB.x * e * (0.5 + 0.5 * vQ.y) * uAmp * 1.7, clamp(k * 0.4, 0.0, 0.75) * w * min(uAmp, 1.0)); }`;

// ---- Splinters and pebbles (the big things are real ones, see Debris.recall) that rise out of the grass, turn over in the air and sit down where they belong.
const PIECE_VS = `${HEAD} out vec3 vP; out vec3 vL; flat out vec3 vC; out float vG;
void main() {
  uint id = uint(gl_InstanceID); vec3 h = h3(id, 11u, uint(uSeed * 91.0)), g = h3(id, 12u, 7u), k = h3(id, 13u, 5u); gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vP = vL = vC = vec3(0.0); vG = 0.0;
  float s0 = uEnd * (0.30 + 0.72 * sqrt(h.x)), T = mix(1.7, 2.8, g.y), t = (uSince - s0 / uEnd * ${RUN.toFixed(1)} * 0.8 - 0.7 * g.x) / T; if (t <= 0.0 || t >= 1.0) return;
  int f = gl_VertexID / 6, c = int[6](0, 1, 2, 2, 1, 3)[gl_VertexID % 6], ax = f >> 1; vec3 e = vec3(ax == 0, ax == 1, ax == 2), q = e * float((f & 1) * 2 - 1) + e.zxy * float((c & 1) * 2 - 1) + e.yzx * float((c >> 1) * 2 - 1);
  uint corner = uint(q.x > 0.0) + 2u * uint(q.y > 0.0) + 4u * uint(q.z > 0.0); vec3 size; vL = q;
  if (k.x < 0.45) { size = mix(vec3(0.20), vec3(0.62), g * g); q *= 0.62 + 0.55 * h3(id, corner, 17u); vC = mix(vec3(0.20, 0.19, 0.18), vec3(0.34, 0.31, 0.27), k.y); }
  else if (k.x < 0.78) { size = vec3(0.09, 0.10, mix(0.7, 1.7, k.y)); vC = mix(vec3(0.16, 0.10, 0.055), vec3(0.27, 0.18, 0.10), k.z); }
  else { size = vec3(0.42, 0.045, mix(0.35, 0.75, k.y)); vC = mix(vec3(0.34, 0.12, 0.06), vec3(0.24, 0.16, 0.10), k.z); }
  size *= 0.42;
  float x = pow(t, 1.6), s = s0 * mix(1.0, 0.35 + 0.4 * h.z, x), a = h.y * TAU + x * (0.7 + 0.9 * k.z), turn = (1.0 - t) * (1.0 - t) * mix(7.0, 16.0, g.z); vec3 d = at(s, a), t1 = normalize(cross(d, vec3(0.31, 0.84, 0.44))), t2 = cross(d, t1);
  q *= size * uSize * smoothstep(0.0, 0.10, t) * smoothstep(1.0, 0.94, t); vec3 w = normalize(h3(id, 14u, 3u) - 0.5); q = q * cos(turn) + cross(w, q) * sin(turn) + w * dot(w, q) * (1.0 - cos(turn));
  vP = d * (land(d) + 0.2 + 4.0 * t * (1.0 - t) * mix(5.0, 21.0, k.y * k.y + 0.2 * g.x) * uSize) + t1 * q.x + d * q.y + t2 * q.z; vG = smoothstep(0.55, 1.0, t) + 0.25; gl_Position = uVP * vec4(vP, 1.0);
}`;
const pieceFs = (lit: string): string => `#version 300 es
precision highp float; precision highp int; precision highp sampler3D; ${lit} in vec3 vP; in vec3 vL; flat in vec3 vC; in float vG; out vec4 o; uniform sampler3D uNoise; uniform float uAmp;
void main() {
  vec3 n = normalize(cross(dFdx(vP), dFdy(vP))), v = normalize(uCam - vP); if (dot(n, v) < 0.0) n = -n; float g = textureLod(uNoise, vL * 0.23 + vC * 3.0, 0.0).r, rim = pow(1.0 - max(dot(n, v), 0.0), 2.5);
  o = vec4(applyAir(litSurface(vP, n, vC * (0.6 + 0.85 * g), 0.9, 0.0, 1.0) + vec3(1.0, 0.56, 0.14) * vG * uAmp * (0.10 + 0.9 * rim + 0.7 * smoothstep(0.86, 1.0, max(abs(vL.x), abs(vL.z)) * abs(vL.y))), vP), 0.0);
}`;

// ---- The stroke of the staff.
const BEAM_VS = `${HEAD} uniform vec3 uA, uB; uniform vec2 uGo; out vec2 vQ;
vec3 arc(float s) { return normalize(mix(normalize(uA), normalize(uB), s)) * (mix(length(uA), length(uB), s) + distance(uA, uB) * 0.8 * s * (1.0 - s)); }
void main() { float y = float(gl_VertexID >> 1) / 48.0, s = mix(uGo.x, uGo.y, y), x = float(gl_VertexID & 1) * 2.0 - 1.0; vec3 p = arc(s), d = normalize(cross(arc(s + 0.01) - p, p - uEye)); float px = distance(p, uEye) * uPix; vQ = vec2(x, y); gl_Position = uVP * vec4(p + d * x * clamp(mix(0.04, 0.5, y * y) * uSize, px * mix(1.0, 5.0, y * y), px * 9.0), 1.0); }`;
const BEAM_FS = `${HEAD} in vec2 vQ; out vec4 o; void main() { float r = vQ.x * vQ.x, y = vQ.y, n = textureLod(uNoise, vec3(y * 1.3 - uT * 1.4, vQ.x * 0.25, 0.2), 0.0).g; o = vec4((PALE * exp(-r * 14.0) * 5.0 * y * y * y + GOLD * exp(-r * 4.0) * (0.2 + 1.4 * n) * y) * (1.0 - r) * uAmp, 0.0); }`;

// ---- The wheels of the clock tip up out of the ground and turn over the place like the rings of an old star globe, backwards.
const ORB = [0.60, 0.50, 0.41], TIP = [1.34, 0.98, 0.52], HALF = [0.95, 0.70, 0.55];
const ORB_VS = `${HEAD} uniform vec3 uC, uN[3], uE[3], uRad, uHalf, uSpin; out vec4 vK; flat out vec2 vS;
void main() {
  int i = gl_InstanceID % 3; float a = float(gl_VertexID >> 1) / 256.0 * TAU, v = float(gl_VertexID & 1) * 2.0 - 1.0; vec3 n = uN[i], e = uE[i], o = e * cos(a) + cross(n, e) * sin(a), p = uC + o * uRad[i];
  float px = distance(p, uEye) * uPix, w = max(uHalf[i] * (gl_InstanceID < 3 ? 1.0 : 0.34), px * 1.3); p += (gl_InstanceID < 3 ? n : o) * v * w; // a hoop, and a flange that shows when the hoop is seen from the side
  vK = vec4(a, v, w / px, length(p) - PR); vS = vec2(uSpin[i], float(gl_InstanceID)); gl_Position = uVP * vec4(p, 1.0);
}`;
const ORB_FS = `${HEAD} in vec4 vK; flat in vec2 vS; out vec4 o;
float mark(float q, float half_, float f) { float d = abs(fract(q + 0.5) - 0.5); return mix(smoothstep(half_ + f, half_ - f * 0.5, d), 2.0 * half_, smoothstep(0.35, 0.9, f)); }
void main() {
  float v = abs(vK.y), aa = 1.1 / vK.z, q = (vK.x + vS.x) / TAU, f = fwidth(vK.x) / TAU; bool hoop = vS.y < 2.5; float small = smoothstep(3.0, 7.0, vK.z), L = 0.0;
  L += smoothstep(0.10 + aa, 0.10, abs(v - 0.88)) * 1.1; // the two edges
  if (hoop) { L += smoothstep(0.03 + aa, 0.03, abs(v - 0.40)) * 0.45 * small + mark(q * 180.0, 0.10, f * 180.0) * step(0.40, v) * 0.8 * small + mark(q * 36.0, 0.05, f * 36.0) * step(0.14, v) * 0.9 * small + mark(q * 12.0, 0.035, f * 12.0) * 1.6 + 0.05; }
  float c1 = fract(vK.x / TAU * 2.0 + vS.x * 0.62), run = exp(-c1 * 7.0) + 0.02 / (0.004 + c1 * c1) * 0.03, n = textureLod(uNoise, vec3(vK.x * 0.9, vK.y * 0.05, vS.y * 0.17 + uT * 0.05), 0.0).g; // light runs along them, backwards
  float gone = smoothstep(-1.0, 3.0, vK.w); L = mix(0.55, L, smoothstep(1.2, 2.6, vK.z)); vec3 c = mix(GOLD, PALE, clamp(run * 0.8 + 0.12, 0.0, 1.0)) * (L * (0.35 + 0.9 * n) * (0.75 + 2.6 * run) + (hoop ? 0.10 * run : 0.0));
  o = vec4(c * uAmp * gone * (hoop ? 0.8 : 0.65), clamp(L * 0.62, 0.0, 0.8) * gone * min(uAmp, 1.0)); // light that only adds turns white before a bright sky; what covers a little stays gold
}`;

interface Turn { dir: Vec3; pos: Vec3; x: Vec3; y: Vec3; owed: number; age: number; size: number; seed: number; struck: boolean; shut: boolean; front: number }

export const createMend: MakePower = (kit: Kit) => {
  const { gl, renderer: r, bus } = kit, live: Turn[] = [], tri = new Fullscreen(gl), none = gl.createVertexArray()!;
  const clock = new Shader(gl, FULLSCREEN_VS, CLOCK, 'mend clock'), curtain = new Shader(gl, CURTAIN_VS, CURTAIN_FS, 'mend curtain'), grains = new Shader(gl, GRAIN_VS, GRAIN_FS, 'mend sparks'), pieces = new Shader(gl, PIECE_VS, pieceFs(r.litGlsl), 'mend pieces'), beam = new Shader(gl, BEAM_VS, BEAM_FS, 'mend beam'), orb = new Shader(gl, ORB_VS, ORB_FS, 'mend wheels');
  prime(gl, [clock, curtain, grains, pieces, beam, orb]);
  /** Fallen houses and torn-out trees within reach stand up again (src/flora), what lies about flies back to where it was torn off. */
  const back = (dir: Vec3, radius: number): void => { kit.mend(dir, radius); kit.debris.mend(dir, radius); };
  /** The last board sits: a ring of dust jumps from the foot of the house, a few sparks from its joints. */
  const seated = (f: Frame): void => {
    for (const h of HOMES.splice(0)) {
      const up = norm(h.pos), near = arc(h.pos, f.player.pos) < 90 ? 1 : 0.4, w = Math.max(2, h.size * 0.62);
      kit.emit({ kind: DUST, shape: RING, count: 26 * near, pos: mad(h.pos, up, 0.2), size: w, vel: Z, spread: 0.5, up: 0.9, out: 2.6, life: 1.7, scale: 0.75 });
      kit.emit({ kind: SPARK, shape: RING, count: 70 * near, pos: mad(h.pos, up, 1.4), size: w * 0.8, vel: Z, spread: 1.6, up: 4.5, out: 1.4, life: 1.1, scale: 0.035, heat: 0.7 });
    }
  };
  /** Pieces of roof, boards, stones, fences and barrels come up where the rim passes and sail back towards the middle. */
  const spot = (g: Turn, s: number, a: number, f: Frame, up: number): Vec3 => { const d = norm(add(mul(g.dir, Math.cos(s / R)), mul(add(mul(g.x, Math.cos(a)), mul(g.y, Math.sin(a))), Math.sin(s / R)))), w = f.sim.ground(d); return mul(d, R + w.h + Math.max(0, w.water) + up); };
  const recall = (g: Turn, f: Frame): void => {
    for (g.owed += f.dt * 30; g.owed > 1; g.owed--) {
      const s = Math.min(g.front, REACH * g.size) * rnd(0.72, 1.02), a = rnd(0, 6.2832), k = Math.random(), kind = k < 0.36 ? 'stone' : k < 0.66 ? 'plank' : k < 0.84 ? 'roof' : k < 0.93 ? 'fence' : 'barrel';
      const size = (kind === 'stone' ? rnd(0.35, 1.25) : kind === 'plank' ? rnd(1.1, 2.3) : kind === 'roof' ? rnd(1.4, 2.7) : kind === 'fence' ? 1.9 : 0.9) * Math.sqrt(g.size);
      const from = spot(g, s, a, f, -0.3), to = spot(g, s * rnd(0.25, 0.7), a - rnd(0.4, 1.1), f, 1.5), mid = mul(add(from, to), 0.5); if (Math.min(len(sub(from, f.cam.pos)), len(sub(to, f.cam.pos)), len(sub(mid, f.cam.pos))) < 20) continue; // nothing big across the lens
      kit.debris.recall(kind, from, to, size, rnd(1.6, 2.7), rnd(6, 22) * g.size);
    }
  };
  const since = (g: Turn): number => g.age - HUSH;
  const pulse = (g: Turn): number => { const t = since(g) - SHUT; return t < -0.25 ? 0 : t < 0 ? smooth(-0.25, 0, t) : Math.exp(-t * 2.4); };
  const amp = (g: Turn, f: Frame): number => (0.20 + 0.80 * smooth(0, 0.45, dot(g.dir, f.sun))) * smooth(GONE, SHUT, since(g));

  const set = (p: Shader, f: Frame, vp: Mat4, g: Turn): Shader => {
    p.use(); const t = since(g);
    p.m4('uVP', vp).tex('uSurfT', 3, f.sim.state.surf, gl.TEXTURE_CUBE_MAP).tex('uNoise', 1, kit.noise, gl.TEXTURE_3D).v3('uDir', g.dir).v3('uX', g.x).v3('uY', g.y).v3('uEye', f.cam.pos).f('uFront', g.front).f('uEnd', REACH * g.size).f('uSize', g.size).f('uSince', t);
    return p.f('uT', f.time % 600).f('uPix', (2 * Math.tan(f.cam.fovY / 2)) / f.height).f('uSeed', g.seed).f('uAmp', amp(g, f)).f('uBack', 15 * smooth(-0.6, HOME + 0.6, t)) as Shader;
  };
  /** Three wheels: flat in the grass, then tipped up one after the other, each about a hinge that wanders backwards; in the end they fold together again. */
  const wheels = (f: Frame, vp: Mat4, g: Turn): void => {
    const t = since(g), N: number[] = [], E: number[] = [], rad: number[] = [], spin: number[] = [], back = 9 * smooth(-0.4, HOME + 0.8, t);
    for (let i = 0; i < 3; i++) {
      const open = smooth(0.15 + 0.22 * i, 1.7 + 0.25 * i, t) * smooth(SHUT + 0.1, HOME - 0.7, t), grow = 1 - (1 - Math.min(1, Math.max(0, t / (1.2 + 0.2 * i)))) ** 3, a = 0.7 + i * 2.2 - back * (0.16 + 0.07 * i), tip = TIP[i] * open;
      const e = add(mul(g.x, Math.cos(a)), mul(g.y, Math.sin(a))), n = add(mul(g.dir, Math.cos(tip)), mul(cross(e, g.dir), Math.sin(tip)));
      N.push(...n); E.push(...e); rad.push(Math.max(0.01, REACH * g.size * ORB[i] * grow * (0.04 + 0.96 * smooth(SHUT, HOME, t)))); spin.push(back * (0.55 + 0.35 * i));
    }
    const rise = smooth(0.2, 2, t) * smooth(SHUT, HOME - 0.4, t), p = set(orb, f, vp, g); p.v3s('uN[0]', new Float32Array(N)).v3s('uE[0]', new Float32Array(E));
    p.f('uAmp', amp(g, f) * 2.1 * smooth(0, 0.35, t)).v3('uC', mad(g.pos, g.dir, (0.6 + 7 * rise) * g.size)).v3('uRad', rad as unknown as Vec3).v3('uSpin', spin as unknown as Vec3).v3('uHalf', mul(HALF as unknown as Vec3, g.size));
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 514, 6);
  };
  const picture: Drawable = {
    name: 'mend',
    opaque(f, vp) {
      const list = live.filter((g) => since(g) > 0 && since(g) < 7.5); if (!list.length || f.zoom > 0.85) return;
      gl.disable(gl.CULL_FACE); gl.bindVertexArray(none);
      for (const g of list) { pieces.use(); r.bindLit(pieces, f); set(pieces, f, vp, g); gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, f.quality === 'low' ? 110 : 260); }
      gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
    },
    transparent(f, vp) {
      if (!live.length) return; gl.disable(gl.CULL_FACE);
      for (const g of live) {
        const t = since(g); if (t > GONE) continue;
        if (g.front > 0.5 || pulse(g) > 0) { gl.disable(gl.DEPTH_TEST); set(clock, f, vp, g).tex('uZ', 0, kit.depth()).m4('uInv', invert(vp)).f('uPulse', pulse(g)); tri.draw(); gl.enable(gl.DEPTH_TEST); }
        gl.bindVertexArray(none);
        if (g.front > 1) { set(curtain, f, vp, g).f('uAmp', amp(g, f) * 1.5); gl.drawArrays(gl.TRIANGLE_STRIP, 0, (RIM + 1) * 2); }
        if (t > 0 && t < SHUT) wheels(f, vp, g);
        if (t > -0.5 && t < 7) { set(grains, f, vp, g); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, f.quality === 'high' ? 9000 : f.quality === 'medium' ? 5000 : 2500); }
        if (t < 0.4) { const u = norm(f.player.pos), head = Math.min(1, Math.max(0, (g.age - 0.08) / (HUSH - 0.08))) ** 1.2, tail = t < 0 ? Math.max(0, head - 0.5) : 0.5 + 0.5 * smooth(0, 0.4, t); set(beam, f, vp, g).f('uAmp', 1.7 * amp(g, f)).f('uGo', tail, head).v3('uA', mad(f.player.pos, u, 2.1)).v3('uB', g.pos); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 98); }
      }
      gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
    },
  };

  return {
    id: 'mend', drawables: [picture],
    use(at, first, f) {
      if (!first) return;
      const dir = norm(at), size = scaleAt(f.zoom); if (live.length > 1) live.shift();
      let x = tangent(sub(f.player.pos, mul(dir, R)), dir); if (len(x) < 1e-3) x = cross(dir, [0.3, 0.8, 0.5]); x = norm(x);
      live.push({ dir, pos: [...at], x, y: cross(dir, x), owed: 0, age: 0, size, seed: rnd(1, 9), struck: false, shut: false, front: 0 });
      bus.emit('power', { tool: 'mend', phase: 'gather', pos: at, power: 1 }); bus.emit('slowmo', { scale: 0.16, seconds: 0.6 });
      kit.emit({ kind: SPARK, shape: DISC, count: 160, pos: at, size: 4 * size, vel: Z, spread: 0.8, up: 6, out: -2, life: 1.5, scale: 0.045 * size, heat: 0.7 });
    },
    update(f) {
      if (HOMES.length) seated(f);
      for (let i = live.length - 1; i >= 0; i--) {
        const g = live[i], s = g.size, w = f.sim.world; g.age += g.age < HUSH ? f.realDt : f.dt; const t = since(g), day = 0.25 + 0.75 * smooth(0, 0.45, dot(g.dir, f.sun));
        if (t >= 0 && !g.struck) {
          g.struck = true; bus.emit('power', { tool: 'mend', phase: 'strike', pos: g.pos, power: 1 }); bus.emit('shake', { amount: 0.25 });
          kit.emit({ kind: FLASH, shape: BALL, count: 1, pos: mad(g.pos, g.dir, 1.5), size: 0, vel: Z, spread: 0, life: 0.5, scale: 11 * s, heat: 3 * day });
        }
        // A mountain sinks, a crater fills: the middle of the clock stays on the ground.
        const q = f.sim.ground(g.dir), high = len(g.pos); g.pos = mul(g.dir, high + (R + q.h + Math.max(0, q.water) - high) * (1 - Math.exp(-f.dt * 5)));
        const x = Math.min(1, Math.max(0, t / RUN));
        g.front = t <= 0 ? 0 : t < HOME ? REACH * s * (1 - (1 - x) ** 1.7) : REACH * s * smooth(SHUT, HOME, t);
        if (t > 0.15 && t < 3.6) recall(g, f);
        if (t > 0 && t < SHUT) {
          const far = t < HOME ? g.front : REACH * s;
          w.mend?.(g.dir, far * 1.18 + 5, -99, 0.7 + 2.6 * smooth(0.4, 3, t), f.dt); w.dust(-0.22 * f.dt); back(g.dir, far);
        }
        if (t >= SHUT && !g.shut) { g.shut = true; bus.emit('power', { tool: 'mend', phase: 'end', pos: g.pos, power: 0.6 }); kit.emit({ kind: FLASH, shape: BALL, count: 1, pos: mad(g.pos, g.dir, 2), size: 0, vel: Z, spread: 0, life: 0.8, scale: 16 * s, heat: 2.2 * day }); }
        const glow = t < 0 ? 1.4 * smooth(0, 0.3, g.age) : 1.5 * smooth(SHUT, HOME, t) + 5 * Math.exp(-t * 3) + 6 * pulse(g);
        if (glow > 0.01) f.lights.push({ pos: mad(g.pos, g.dir, (t < 0 ? 3 : 12) * s), color: mul([1, 0.62, 0.22], glow * day), radius: (t < 0 ? 26 : 85) * s });
        if (t > GONE) live.splice(i, 1);
      }
    },
    omens: (): Omen[] => live.map((g) => ({ kind: 'mend', dir: g.dir, pos: mul(g.dir, R + 6), radius: 42 * g.size, reach: 130 * g.size, power: smooth(0, 0.6, g.age) * smooth(HUSH + GONE, HUSH + SHUT, g.age), age: g.age, phase: g.age < HUSH ? 'coming' : since(g) < SHUT ? 'now' : 'after' })),
  };
};
