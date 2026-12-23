/**
 * Everything comes back. A drop of light sinks into the soil; from there a wave of green runs over ash and ruins, flowers open behind it,
 * and in the middle the world tree climbs into the sky. The tree stays. There are never more than three: the oldest turns into light.
 */
import { type Drawable, type Frame, MIGHT, type Omen, R } from '../contracts';
import { BALL, CLOD, DISC, DUST, FLASH, RING, SEED } from '../fx/particles';
import { Mesh, MESH_IN, MeshBuilder, rng, Shader } from '../flora/kit';
import { Fullscreen, FULLSCREEN_VS, Program } from '../gl/gl';
import { clamp, cross, dot, invert, len, mad, mix3, mul, norm, type Mat4, type Vec3 } from '../math';
import { GreatTree, Grove, LOOKS, Nursery, REACH } from './greattree';
import { arc, type MakePower, rnd, scaleAt, smooth } from './kit';
import { prime } from './prime';

const Z: Vec3 = [0, 0, 0], WAVE = 9, GROW = 3.75, LEAVE = 4; // s: how long the wave runs, the tree grows, an old tree dissolves
interface Gift { tree: GreatTree; dir: Vec3; age: number; size: number; front: number; far: number; burst: boolean; leaving: number; islet: number; heart: Vec3; spot: Vec3 }

/** Blooms of three kinds, foot at the origin, about 1 m tall before scaling. Channel A: ao, part (0 stem, 1 petal, .5 heart), sway, own. */
function bloom(kind: number): MeshBuilder {
  const m = new MeshBuilder(), r = rng(300 + kind), n = [9, 5, 6][kind], wide = [0.30, 0.34, 0.24][kind], cup = [0.10, 0.45, 0.75][kind];
  const stem = (x: number): Vec3 => [0.09 * x * x, x * 0.92, 0.05 * Math.sin(x * 3)];
  for (let q = 0; q < 2; q++) for (let i = 0; i < 4; i++) {
    const a = stem(i / 4), b = stem((i + 1) / 4), w = 0.011, s: Vec3 = q ? [0, 0, w] : [w, 0, 0], v = m.count;
    m.A = [0.4 + 0.5 * (i / 4), 0, i / 4, 0]; m.vert(mad(a, s, -1), [q ? 1 : 0, 0.3, q ? 0 : 1]); m.vert(mad(a, s, 1), [q ? 1 : 0, 0.3, q ? 0 : 1]); m.A[0] = 0.4 + 0.5 * ((i + 1) / 4); m.A[2] = (i + 1) / 4; m.vert(mad(b, s, 1), [q ? 1 : 0, 0.3, q ? 0 : 1]); m.vert(mad(b, s, -1), [q ? 1 : 0, 0.3, q ? 0 : 1]); m.quad(v, v + 1, v + 2, v + 3);
  }
  for (let i = 0; i < 3; i++) { // leaves on the stem
    const a = i * 2.4 + r(), o: Vec3 = [Math.cos(a), 0, Math.sin(a)], s: Vec3 = [-o[2], 0, o[0]], f = stem(0.12 + 0.2 * i), v = m.count, L = 0.34 - 0.06 * i; m.A = [0.6, 0, 0.3, r()];
    m.vert(f, [0, 1, 0]); m.vert(mad(mad(mad(f, o, L * 0.5), [0, 1, 0], L * 0.42), s, -0.045), [0, 1, 0]); m.vert(mad(mad(mad(f, o, L * 0.5), [0, 1, 0], L * 0.42), s, 0.045), [0, 1, 0]); m.vert(mad(mad(f, o, L), [0, 1, 0], L * 0.3), [0, 1, 0]); m.tri(v, v + 1, v + 2); m.tri(v + 1, v + 3, v + 2);
  }
  const c = stem(1);
  for (let k = 0; k < n * (kind === 1 ? 1 : 2); k++) {
    const lay = k < n ? 0 : 1, a = (k / n) * 6.283 + lay * 0.35 + (r() - 0.5) * 0.12, o: Vec3 = [Math.cos(a), 0, Math.sin(a)], s: Vec3 = [-o[2], 0, o[0]], L = wide * (1 - 0.25 * lay) * (0.9 + 0.2 * r()), w = ((L * 3.1) / n) * (kind === 1 ? 1.15 : 0.9), up = cup + 0.35 * lay, v = m.count, own = r();
    for (const [t, q] of [[0.05, 0.25], [0.55, 1], [0.9, 0.7]] as const) { const h = t * t * up * L + (kind === 0 ? 0.05 * L * Math.sin(t * 3) : 0), p = mad(mad(c, o, t * L), [0, 1, 0], h), nn = norm(mad([0, 1, 0], o, -up * 1.2)); m.A = [0.7 + 0.3 * t, 1, 1, own]; m.vert(mad(p, s, -w * q * 0.5), nn); m.vert(mad(p, s, w * q * 0.5), nn); }
    m.vert(mad(mad(c, o, L), [0, 1, 0], up * L), norm(mad([0, 1, 0], o, -up)));
    m.quad(v, v + 1, v + 3, v + 2); m.quad(v + 2, v + 3, v + 5, v + 4); m.tri(v + 4, v + 5, v + 6);
  }
  for (let k = 0, v = m.count; k < 7; k++) { m.A = [1, 0.5, 1, 0]; if (!k) m.vert(mad(c, [0, 1, 0], 0.055), [0, 1, 0]); else { const a = (k / 6) * 6.283; m.vert([c[0] + Math.cos(a) * 0.05, c[1] + 0.015, c[2] + Math.sin(a) * 0.05], norm([Math.cos(a), 0.8, Math.sin(a)])); m.tri(v, v + k, v + (k % 6) + 1); } }
  return m;
}

const HASH = `uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 h3(uint a, uint b, uint c) { return vec3(pcg(uvec3(a, b, c)) >> 8u) / 16777216.0; }
uniform mat4 uVP; uniform highp samplerCube uSurfT, uLifeT; uniform vec3 uDir, uX, uZ, uEye, uNear; uniform vec3 uSpot; uniform float uFront, uEnd, uSize, uT, uAge, uSeed, uPix, uHere; const float R = ${R}.0;
float arc(vec3 a, vec3 b) { return R * 2.0 * asin(clamp(distance(a, b) * 0.5, 0.0, 1.0)); }
/** A place on the ground: r metres from the tree, or from the visitor. */
vec3 spot(vec3 c, float r, float a) { vec3 t = normalize(cross(abs(c.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0), c)), b = cross(c, t); return normalize(c + (t * cos(a) + b * sin(a)) * r / R); }`;
const HEAD = '#version 300 es\nprecision highp float; precision highp int;';

export const createLife: MakePower = (kit) => {
  const { gl } = kit, r = kit.renderer, gifts: Gift[] = [], grove = new Grove(gl, r, kit.noise, kit.atlas), nursery = new Nursery(), tri = new Fullscreen(gl), none = gl.createVertexArray()!, blooms = [0, 1, 2].map((k) => new Mesh(gl, bloom(k)));
  let last = -1;

  // The wave: light in the grass. A bright brim, and behind it threads that run through the soil like roots.
  const wave = new Program(gl, FULLSCREEN_VS, `${HEAD} precision highp sampler3D;
in vec2 vUv; out vec4 o; uniform sampler2D uZ; uniform sampler3D uNoise; uniform highp samplerCube uSurfT; uniform mat4 uInv; uniform vec3 uCam, uDir, uGlow; uniform float uFront, uAmp, uSize, uAge, uFar;
void main() {
  float z = texelFetch(uZ, ivec2(gl_FragCoord.xy), 0).r; if (z >= 1.0) discard; vec4 q = uInv * vec4(vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0); vec3 P = q.xyz / q.w, n = normalize(P);
  float s = ${R}.0 * 2.0 * asin(clamp(distance(n, uDir) * 0.5, 0.0, 1.0)), w = uSize; vec3 g = n * ${R}.0 / w; vec4 a = textureLod(uNoise, g * 0.021, 0.0), l = textureLod(uNoise, g * 0.0068 + 0.31, 0.0); float d = (s - uFront) / w + (a.g - 0.5) * 11.0 + (l.g - 0.5) * 16.0 * smoothstep(4.0, 30.0, uFront / w); if (d > 2.5 || d < -34.0) discard;
  vec4 b = textureLod(uNoise, g * 0.075 + a.g * 0.12, 0.0), c = textureLod(uNoise, g * 0.23, 0.0); float thread = pow(max(0.0, 1.0 - abs(b.g * 2.0 - 1.0) * 3.2), 6.0) + 0.6 * pow(max(0.0, 1.0 - abs(c.a * 2.0 - 1.0) * 2.6), 6.0);
  float brim = (exp(-d * d / mix(0.9, 0.35, uFar)) + mix(0.42, 0.17, uFar) * exp(-(d + 11.0) * (d + 11.0) / 1.3) + mix(0.20, 0.05, uFar) * exp(-(d + 23.0) * (d + 23.0) / 2.2)) * mix(0.5 + 1.1 * c.r, 2.6 * b.r * c.r + 0.35, uFar), tail = d < 0.0 ? exp(d / 7.0) : 0.0, run = 0.5 + 0.5 * sin(d * 1.6 + a.r * 14.0);
  vec4 f = textureLod(uSurfT, n, 0.0); float high = length(P) - ${R}.0 - f.r - max(f.g, 0.0), air = mix(max(exp(-max(high - 0.25, 0.0) * 4.5), 0.035 * exp(-max(high, 0.0) / 6.0)), max(exp(-max(high - 0.5, 0.0) * 1.6), 0.16 * exp(-max(high, 0.0) / 9.0)), uFar); vec3 col = mix(uGlow, vec3(1.0, 0.97, 0.75), mix(0.40, 0.25, uFar)) * brim * mix(1.9, 4.6, uFar) + uGlow * (tail * mix(0.07, 0.34 * a.r * b.r * 2.2, uFar) + thread * tail * (0.5 + 1.3 * run) * mix(1.5, 0.7, uFar)); // From space the ring first drinks a little daylight, or its green would drown in the blue.
  float veil = uFar * air * uAmp * clamp(0.75 * exp(-d * d / 1.2) + 0.42 * (d < 0.0 ? exp(d / 7.0) : 0.0) * (0.25 + a.r), 0.0, 0.8); col += uFar * uGlow * (d < 0.0 ? exp(d / 8.0) : 0.0) * (0.02 + 0.9 * a.r * b.r * b.r + thread * 1.1) * 0.75; o = vec4(col * uAmp * air, veil);
}`, 'life wave');

  // Sparks that rise where the wave has passed: half of them about the tree, half about the visitor.
  const sparks = new Shader(gl, `${HEAD} ${HASH} uniform vec3 uRight, uUpv; out vec2 vQ; out vec4 vC;
void main() {
  uint id = uint(gl_InstanceID); vec3 h = h3(id, 1u, uint(uSeed * 91.0)), g = h3(id, 2u, 7u); bool here = (id & 1u) == 1u; vec3 d = here ? spot(uNear, 46.0 * sqrt(h.x), h.y * 6.2831853) : spot(uDir, 78.0 * uSize * sqrt(h.x), h.y * 6.2831853); gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vQ = vec2(0.0); vC = vec4(0.0); if ((here && uHere < 0.5) || arc(d, uDir) > uEnd) return;
  float speed = 17.0 * uSize, t = (uFront - arc(d, uDir)) / speed - g.x * 0.8, life = mix(2.2, 5.5, g.y); if (t < 0.0) return; if (!here && uAge < 26.0) t = mod(t, life + 2.5 * g.z); if (t > life) return; float k = t / life; vec4 f = textureLod(uSurfT, d, 0.0);
  float rise = (1.0 - exp(-t * 1.1)) * mix(1.5, 9.0, g.z * g.z) * uSize; vec3 p = d * (R + f.r + max(f.g, 0.0) + 0.1 + rise), t1 = normalize(cross(d, vec3(0.3, 0.8, 0.5))), t2 = cross(d, t1); p += (t1 * sin(t * 1.7 + h.z * 40.0) + t2 * cos(t * 1.4 + h.x * 40.0)) * 0.7 * min(t, 2.0) * uSize;
  float px = distance(p, uEye) * uPix, s = mix(0.022, 0.055, g.x) * uSize * smoothstep(0.8, 6.0, distance(p, uEye)), dim = 1.0; if (s < px * 1.3) { dim = s / (px * 1.3); s = px * 1.3; dim *= dim; } vQ = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vC = vec4(h.z, (0.65 + 0.35 * sin(uT * 7.0 + h.x * 60.0)) * smoothstep(0.0, 0.08, k) * smoothstep(1.0, 0.5, k) * max(dim, 0.05 * uHere), 0.0, 0.0);
  gl_Position = uVP * vec4(p + (uRight * vQ.x + uUpv * vQ.y) * s * 2.2, 1.0);
}`, `${HEAD} in vec2 vQ; in vec4 vC; uniform vec3 uGlow; out vec4 o; void main() { float r = dot(vQ, vQ); if (r > 1.0) discard; float k = exp(-r * 9.0) * 5.0 + 0.35 * (1.0 - r) * (1.0 - r); o = vec4(mix(uGlow, vec3(1.0, 0.86, 0.5), vC.x * 0.7) * k * vC.y * 1.7, 0.0); }`, 'life sparks');

  const flowers = new Shader(gl, `${HEAD} ${MESH_IN} ${HASH} uniform int uKind; out vec3 vP, vN, vC; out vec3 vA;
void main() {
  uint id = uint(gl_InstanceID * 3 + uKind); vec3 h = h3(id, 21u, uint(uSeed * 91.0)), g = h3(id, 22u, 7u), k = h3(id, 23u, 11u); float rho = 3.5 + 50.0 * pow(h.x, 0.62), a = h.y * 6.2831853; a += 0.5 * sin(rho * 0.35 + uSeed); vec3 d = gl_InstanceID % 3 == 1 ? spot(uSpot, 1.6 + 30.0 * pow(h.x, 0.60), a) : spot(uDir, rho * uSize, a); gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vP = vN = vC = vA = vec3(0.0);
  float t = (uFront - arc(d, uDir)) / (17.0 * uSize) - 0.25 - g.x * 1.6; if (t <= 0.0 || arc(d, uDir) > uEnd) return; vec4 f = textureLod(uSurfT, d, 0.0); if (f.g > 0.05 || f.b > 0.12) return; float e = clamp(t / 0.9, 0.0, 1.0), pop = e * (1.0 + 0.9 * (1.0 - e) * sin(e * 3.14159)) * uHere;
  float s = mix(0.24, 0.52, g.y * g.y) * mix(1.0, 0.8, float(uKind == 1)) * pop, y = g.z * 6.2831853, c = cos(y), n = sin(y); vec3 up = d, t1 = normalize(cross(up, vec3(0.31, 0.84, 0.44))), t2 = cross(up, t1); vec3 q = aPos * s; q.xz = vec2(q.x * c - q.z * n, q.x * n + q.z * c); vec3 m = aNrm.xyz; m.xz = vec2(m.x * c - m.z * n, m.x * n + m.z * c);
  q.xz += vec2(sin(uT * 1.5 + dot(d, vec3(90.0))), cos(uT * 1.2 + d.x * 130.0)) * 0.07 * aA.z * aA.z * s; vP = d * (R + f.r + q.y - 0.02) + t1 * q.x + t2 * q.z; vN = normalize(up * m.y + t1 * m.x + t2 * m.z); vA = vec3(aA.x, aA.y, aA.w);
  vec3 c0 = uKind == 0 ? (k.x < 0.6 ? vec3(0.86, 0.84, 0.76) : vec3(0.84, 0.62, 0.10)) : uKind == 1 ? (k.x < 0.45 ? vec3(0.80, 0.13, 0.045) : k.x < 0.75 ? vec3(0.86, 0.36, 0.50) : vec3(0.88, 0.50, 0.12)) : (k.x < 0.55 ? vec3(0.34, 0.22, 0.72) : vec3(0.66, 0.24, 0.58)); vC = c0 * (0.8 + 0.35 * k.y); gl_Position = uVP * vec4(vP, 1.0);
}`, `${HEAD} ${r.litGlsl} in vec3 vP, vN, vC, vA; out vec4 o;
void main() { vec3 n = normalize(vN), v = normalize(uCam - vP); if (dot(n, v) < 0.0) n = -n; vec3 a = vA.y < 0.25 ? vec3(0.075, 0.13, 0.028) : vA.y < 0.75 ? vec3(0.72, 0.46, 0.05) : vC * (0.62 + 0.45 * vA.x) * (0.88 + 0.24 * vA.z); o = vec4(applyAir(litSurface(vP, n, a, 0.97, 0.8, vA.x), vP), 0.35); }`, 'life flowers');

  const butterflies = new Shader(gl, `${HEAD} ${HASH} out vec3 vP, vN; out vec2 vQ; flat out vec3 vK;
void main() {
  uint id = uint(gl_InstanceID); vec3 h = h3(id, 31u, 3u), g = h3(id, 32u, 7u), k = h3(id, 33u, 5u); bool here = (id % 3u) != 0u; vec3 d0 = here ? spot(uNear, 3.0 + 19.0 * h.x, h.y * 6.2831853) : spot(uDir, (6.0 + 34.0 * h.x) * uSize, h.y * 6.2831853); gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vP = vN = vec3(0.0); vQ = vec2(0.0); vK = k; if ((here && uHere < 0.5) || arc(d0, uDir) > uEnd) return;
  float t = (uFront - arc(d0, uDir)) / (17.0 * uSize) - 0.4 - g.x * 1.5, on = smoothstep(0.0, 0.7, t) * smoothstep(75.0 + 20.0 * g.y, 70.0, uAge); if (on <= 0.0) return; float w = uT * mix(0.5, 0.9, g.z) + h.z * 60.0; vec3 t1 = normalize(cross(d0, vec3(0.31, 0.84, 0.44))), t2 = cross(d0, t1);
  vec2 c = vec2(sin(w) + 0.45 * sin(w * 2.7 + 1.0), cos(w * 0.83) + 0.45 * cos(w * 2.3)) * 2.2, e = vec2(sin(w + 0.05) + 0.45 * sin(w * 2.7 + 1.135), cos((w + 0.05) * 0.83) + 0.45 * cos((w + 0.05) * 2.3)) * 2.2; vec3 d = normalize(d0 + (t1 * c.x + t2 * c.y) / R); vec4 f = textureLod(uSurfT, d, 0.0);
  vec3 fw = normalize(t1 * (e.x - c.x) + t2 * (e.y - c.y)), sd = cross(fw, d); float beat = sin(uT * mix(17.0, 26.0, k.x) + h.x * 30.0) * 0.95 + 0.25, up = 0.5 + 2.6 * g.y * (0.6 + 0.4 * sin(w * 1.3)) + 0.10 * sin(uT * 20.0 + h.x * 30.0) + min(t, 1.0) * 0.4;
  vec3 p = d * (R + f.r + max(f.g, 0.0) + up); int v = gl_VertexID; float side = v < 6 ? 1.0 : -1.0; int i = v % 6; vec2 q = i == 0 || i == 3 ? vec2(0.0, 0.0) : i == 1 ? vec2(0.0, 1.0) : i == 2 || i == 4 ? vec2(1.0, 1.0) : vec2(1.0, 0.0); float s = mix(0.036, 0.062, k.y) * on; s = max(s, distance(p, uEye) * uPix * 4.0 * on); vec3 wing = normalize(sd * side * cos(beat) + d * sin(beat));
  vP = p + wing * q.x * s + fw * (q.y - 0.5) * s * 1.5; vN = normalize(cross(wing, fw)); vQ = q; gl_Position = uVP * vec4(vP, 1.0);
}`, `${HEAD} ${r.litGlsl} in vec3 vP, vN; in vec2 vQ; flat in vec3 vK; out vec4 o;
void main() {
  vec2 q = vQ; float fore = length((q - vec2(0.42, 0.68)) * vec2(1.0, 1.35) * mat2(0.8, 0.6, -0.6, 0.8)) - 0.46, hind = length((q - vec2(0.34, 0.27)) * vec2(1.05, 1.2)) - 0.34, e = min(fore, hind); if (e > 0.0) discard; vec3 n = normalize(vN); if (dot(n, uCam - vP) < 0.0) n = -n;
  vec3 c = vK.x < 0.34 ? vec3(0.82, 0.36, 0.05) : vK.x < 0.62 ? vec3(0.10, 0.32, 0.80) : vK.x < 0.82 ? vec3(0.86, 0.80, 0.40) : vec3(0.88, 0.86, 0.86); c = mix(c, vec3(0.03, 0.022, 0.02), smoothstep(-0.10, -0.03, e) * 0.9); c = mix(c, vec3(0.9), step(length(q - vec2(0.72, 0.82)), 0.05)); o = vec4(applyAir(litSurface(vP, n, c, 0.9, 0.8, 1.0), vP), 0.0);
}`, 'life butterflies');

  // The front stands up: light that shoots out of the soil in threads, as high as a house, wherever the wave is just passing. Three of them, one behind the other.
  const RIM = 640, curtain = new Shader(gl, `${HEAD} precision highp sampler3D; ${HASH} uniform sampler3D uNoise; out vec3 vG, vK;
vec3 walk(float s, float a) { vec3 t = normalize(cross(abs(uDir.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0), uDir)), b = cross(uDir, t); float q = clamp(s / R, 0.001, 2.6); return uDir * cos(q) + (t * cos(a) + b * sin(a)) * sin(q); }
void main() {
  float a = float(gl_VertexID >> 1) / ${RIM}.0 * 6.2831853, y = float(gl_VertexID & 1), k = float(gl_InstanceID), w = uSize, s = uFront; vec3 d = walk(s, a);
  for (int i = 0; i < 4; i++) { vec3 g = d * R / w; s = uFront - w * ((textureLod(uNoise, g * 0.021, 0.0).g - 0.5) * 11.0 + (textureLod(uNoise, g * 0.0068 + 0.31, 0.0).g - 0.5) * 16.0 * smoothstep(4.0, 30.0, uFront / w) + k * 1.5); d = walk(s, a); }
  vec4 f = textureLod(uSurfT, d, 0.0); float H = mix(5.4, 3.0, k * 0.5) * w * smoothstep(1.0, 16.0, uFront / w); vec3 p = d * (R + f.r + max(f.g, 0.0) - 0.15 + H * y);
  vG = d * R / w; vK = vec3(y, k, smoothstep(0.8, 5.5, distance(p, uEye) / w) * smoothstep(0.5, 6.0, s / w)); gl_Position = uVP * vec4(p, 1.0);
}`, `${HEAD} precision highp sampler3D; in vec3 vG, vK; uniform sampler3D uNoise; uniform vec3 uGlow; uniform float uT, uAmp; out vec4 o;
void main() {
  vec3 q = vG + vK.y * 7.0; float a = texture(uNoise, q * 0.050).r, b = texture(uNoise, q * 0.21 + vK.x * 0.030 - uT * 0.02).g, c = texture(uNoise, q * 0.83 + vK.x * 0.05).g, top = clamp(0.12 + 1.25 * a * (0.35 + b), 0.1, 1.0), y = vK.x / top; if (y >= 1.0) discard;
  float thread = pow(max(0.0, 1.0 - abs(b * 2.0 - 1.0) * 1.9), 2.0) + 1.3 * pow(max(0.0, 1.0 - abs(c * 2.0 - 1.0) * 2.2), 3.0), body = (1.0 - y) * (1.0 - y) * (0.16 + 1.0 * thread), foot = exp(-vK.x * 11.0) * (0.4 + thread), k = uAmp * vK.z;
  o = vec4((uGlow * body * 1.35 + mix(uGlow, vec3(1.0, 0.97, 0.70), 0.38) * (foot * 1.15 + body * thread * 0.35)) * k, clamp(body * 0.5 * k, 0.0, 0.55));
}`, 'life curtain');

  // What it throws up: petals and young leaves that shoot up with the light, turn over and sail down behind it.
  const petals = new Shader(gl, `${HEAD} ${HASH} uniform vec3 uPetal; out vec3 vP, vN, vC; out vec3 vQ;
void main() {
  uint id = uint(gl_InstanceID); vec3 h = h3(id, 41u, uint(uSeed * 91.0)), g = h3(id, 42u, 7u), k = h3(id, 43u, 5u); bool here = (id & 1u) == 1u; vec3 d = here ? spot(uSpot, 44.0 * sqrt(h.x), h.y * 6.2831853) : spot(uDir, 150.0 * uSize * sqrt(h.x), h.y * 6.2831853); gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vP = vN = vC = vQ = vec3(0.0);
  float far = arc(d, uDir), t = (uFront - far) / (17.0 * uSize) + 0.10 - 0.35 * g.x; if (t <= 0.0 || t > 14.0 || far > uEnd || (here && uHere < 0.5)) return;
  float A = mix(1.3, 7.0, g.y * g.y) * uSize, y = A * (1.0 - exp(-2.6 * t)) - mix(0.45, 0.95, g.z) * uSize * t * smoothstep(0.0, 1.4, t); if (y < 0.0) return; vec4 f = textureLod(uSurfT, d, 0.0);
  float w = uT * mix(1.3, 2.8, k.x) + h.z * 40.0; vec3 off = normalize(d - uDir * dot(d, uDir) + vec3(1e-4)), t1 = normalize(cross(d, vec3(0.3, 0.8, 0.5))), t2 = cross(d, t1); vec3 p = d * (R + f.r + max(f.g, 0.0) + 0.12 + y) + (off * (3.4 * (1.0 - exp(-1.7 * t)) + 0.4 * t) + (t1 * sin(w) + t2 * cos(w * 0.83)) * 0.4 * min(t, 1.0)) * uSize;
  float dist = distance(p, uEye), s = max(mix(0.026, 0.052, k.y) * uSize, dist * uPix * 1.05) * smoothstep(0.0, 0.12, t) * smoothstep(1.2, 5.0, dist); vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; float r = w * 1.7, e = w * 1.27; vec3 X = normalize(t1 * cos(r) + d * sin(e) * 0.6 + t2 * sin(r)), Y = normalize(cross(X, t1 * sin(e) + d * 0.7 + t2 * cos(e)));
  p += X * q.x * s * (k.z < 0.34 ? 0.55 : 0.85) + Y * q.y * s; vP = p; vN = cross(X, Y) + X * q.x * 0.9 + Y * q.y * 0.45; vQ = vec3(q, k.z < 0.34 ? 1.5 : 0.5); // cupped, not flat
  vC = (k.z < 0.34 ? vec3(0.17, 0.30, 0.045) : k.z < 0.62 ? vec3(0.86, 0.82, 0.74) : k.z < 0.82 ? mix(uPetal, vec3(0.86, 0.46, 0.56), 0.6) : vec3(0.84, 0.58, 0.12)) * (0.8 + 0.3 * h.z); vQ.z += 2.0 * floor(clamp(exp(-t * 2.2), 0.0, 0.99) * 64.0); gl_Position = uVP * vec4(p, 1.0);
}`, `${HEAD} ${r.litGlsl} in vec3 vP, vN, vC, vQ; uniform vec3 uGlow; out vec4 o;
void main() { float kind = mod(vQ.z, 2.0), hot = floor(vQ.z * 0.5) / 64.0; if (kind > 1.0 ? abs(vQ.x) > 1.0 - vQ.y * vQ.y : dot(vQ.xy, vQ.xy) > 1.0 - 0.3 * vQ.y) discard; vec3 n = normalize(vN), c = vC * (0.62 + 0.38 * smoothstep(-1.0, 0.5, vQ.y)) * (1.0 - 0.22 * exp(-vQ.x * vQ.x * 40.0)); if (dot(n, uCam - vP) < 0.0) n = -n; o = vec4(applyAir(litSurface(vP, n, c, 0.9, 0.8, 1.0) + uGlow * c * hot * 2.2, vP), 0.0); }`, 'life petals');

  // Seen from far above, a living tree is a small sun of its own colour.
  const halo = new Shader(gl, `${HEAD} uniform mat4 uVP; uniform vec3 uC, uRight, uUpv; uniform float uW; out vec2 vQ; void main() { vQ = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; gl_Position = uVP * vec4(uC + (uRight * vQ.x + uUpv * vQ.y) * uW, 1.0); }`,
    `${HEAD} in vec2 vQ; uniform vec3 uGlow; uniform float uK; out vec4 o; void main() { float r = dot(vQ, vQ); if (r > 1.0) discard; float e = (1.0 - r) * (1.0 - r); o = vec4((uGlow * (exp(-r * 6.0) * 0.46 + 0.010 / (r + 0.03)) + vec3(1.0, 0.95, 0.8) * exp(-r * 60.0) * 0.18) * e * uK, 0.0); }`, 'life halo');

  prime(gl, [wave, curtain, petals, halo, sparks, flowers, butterflies, ...grove.programs]);

  // Nobody walks through the trunk or through the roots; under an arch there is a way.
  let land: Frame['sim'] | null = null;
  kit.solids.push((p, radius) => {
    for (const g of gifts) {
      if (g.leaving > LEAVE * 0.5 || g.age < 0.8) continue;
      const s = g.tree.s, off = mad(p, g.dir, -(p[0] * g.dir[0] + p[1] * g.dir[1] + p[2] * g.dir[2])), d = len(off), h = len(p) - s.base; if (d > 30 * s.size || h > 30 * s.size || h < -12) continue;
      if (d < 28 * s.size && s.grow > 34 && land) { const up = norm(p), [dx, dz] = g.tree.aside(dot(off, g.tree.x) / s.size, dot(off, g.tree.z) / s.size, h / s.size, (len(p) - R - land.ground(up).h) / s.size, radius / s.size); if (dx || dz) p = mad(mad(p, g.tree.x, dx * s.size), g.tree.z, dz * s.size); }
      const wall = (2.6 + 2.2 * Math.exp(-Math.max(0, h) / 2.2)) * s.size * smooth(0.8, 2.2, g.age) + radius; if (d < wall) p = mad(p, off, d > 1e-3 ? (wall - d) / d : 0);
    }
    return p;
  });

  function plant(at: Vec3, f: Frame): void {
    const dir = norm(at), g = f.sim.ground(dir), size = scaleAt(f.zoom), wide = (1 + 0.5 * smooth(0.3, 1, f.zoom)) * Math.min(1.5, MIGHT.now), sapling = nursery.take(), alive = gifts.filter((x) => x.leaving < 0);
    let look = Math.floor(Math.random() * LOOKS.length); if (look === last) look = (look + 1) % LOOKS.length; last = look;
    // A tree that stands here already is given way to; the oldest of three leaves as light.
    for (const x of alive) if (arc(x.dir, dir) < 30 * wide) x.leaving = 0;
    const rest = alive.filter((x) => x.leaving < 0); if (rest.length >= 3) rest[0].leaving = 0;
    while (gifts.length > 4) gifts.shift()!.tree.dispose(); // somebody clicks and clicks
    const heart = mul(dir, R + g.h + Math.max(0, g.water));
    gifts.push({ tree: new GreatTree(gl, { dir, base: R + Math.max(g.h, g.water > 0.4 ? g.h + g.water + 1 : -99), size: wide, look, grow: 0, gone: 0, vein: 1, night: 0, age: 0, seed: sapling.seed, gust: 0 }, sapling), dir, age: 0, size, front: 0, far: 150 * size, burst: false, leaving: -1, islet: g.water > 0.4 ? g.water + 2.5 : 0, heart, spot: norm(f.player.pos) });
    const pos = mul(dir, R + g.h + g.water + 1);
    kit.emit({ kind: FLASH, shape: BALL, count: 1, pos, size: 0, vel: Z, spread: 0, life: 0.7, scale: 14 * size, heat: 9 });
    kit.emit({ kind: SEED, shape: DISC, count: 260, pos: dir, size: 3 * size, vel: Z, spread: 2.5, up: 9, out: 5, life: 2.2, scale: 0.07 * size });
    kit.bus.emit('shake', { amount: 0.2 });
    kit.bus.emit('power', { tool: 'life', phase: 'gather', pos: heart, power: 1 });
  }

  const visible = (g: Gift): boolean => g.front > 0;
  /** How far the wave would be if nothing stopped it: what it woke goes on living where it ends. */
  const run = (g: Gift): number => 1.5 + 17 * g.size * Math.max(0, g.age - 0.05);
  const bits = (p: Shader, f: Frame, vp: Mat4, g: Gift, lit: boolean): Shader => {
    p.use(); if (lit) r.bindLit(p, f);
    const t = g.tree, eye = f.cam.pos, cube = gl.TEXTURE_CUBE_MAP; p.m4('uVP', vp).tex('uSurfT', 3, f.sim.state.surf, cube).tex('uLifeT', 4, f.sim.state.life, cube).v3('uDir', g.dir).v3('uX', t.x).v3('uZ', t.z).v3('uEye', eye).v3('uNear', norm(f.player.pos)).v3('uGlow', LOOKS[t.s.look].glow);
    return p.v3('uSpot', g.spot).f('uFront', run(g)).f('uEnd', g.far).f('uSize', g.size).f('uT', f.time).f('uAge', g.age).f('uSeed', t.s.seed).f('uPix', (2 * Math.tan(f.cam.fovY / 2)) / f.height).f('uHere', f.zoom < 0.4 ? 1 : 0) as Shader;
  };
  const picture: Drawable = {
    name: 'life',
    opaque(f, vp) {
      if (!gifts.length) return;
      grove.opaque(f, vp, gifts.map((g) => g.tree));
      gl.disable(gl.CULL_FACE);
      for (const g of gifts) {
        const far = len(mad(f.cam.pos, g.tree.world([0, 0, 0]), -1)); if (!visible(g) || far > 330 * g.size) continue;
        const n = Math.round((f.quality === 'high' ? 2600 : 1100) * clamp(1.5 - far / 150, 0.12, 1)), k = 1 - smooth(0, 1, g.leaving / LEAVE); bits(flowers, f, vp, g, true).f('uHere', k);
        for (let q = 0; q < 3; q++) { flowers.i('uKind', q); gl.bindVertexArray(blooms[q].vao); gl.drawElementsInstanced(gl.TRIANGLES, blooms[q].tris * 3, gl.UNSIGNED_INT, 0, n); }
        if (g.age < 22) { bits(petals, f, vp, g, true).v3('uPetal', LOOKS[g.tree.s.look].petal); gl.bindVertexArray(none); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, f.quality === 'high' ? 11000 : f.quality === 'medium' ? 6000 : 3000); }
        if (g.age < 96) { bits(butterflies, f, vp, g, true); gl.bindVertexArray(none); gl.drawArraysInstanced(gl.TRIANGLES, 0, 12, 150); }
      }
      gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
    },
    shadow(f, lvp) { if (gifts.length) grove.shadow(f, lvp, gifts.map((g) => g.tree)); },
    transparent(f, vp) {
      if (!gifts.length) return;
      const c = f.cam, right = norm(cross(c.fwd, c.up)), up = cross(right, c.fwd); gl.disable(gl.CULL_FACE);
      for (const g of gifts) {
        const amp = smooth(WAVE + 1.2, WAVE - 2.5, g.age) * smooth(0, 0.15, g.age), day = 0.22 + 0.78 * smooth(0, 0.45, dot(g.dir, f.sun)), above = smooth(110, 420, len(c.pos) - R) * smooth(0.6, 3, g.age) * (1 - g.tree.s.gone);
        if (above > 0.01) { halo.use(); halo.m4('uVP', vp).v3('uC', g.tree.world([0, 40, 0])).v3('uRight', right).v3('uUpv', up).v3('uGlow', LOOKS[g.tree.s.look].glow).f('uW', 105 * g.tree.s.size).f('uK', above * (0.55 + 0.9 * smooth(0.25, 0.9, day)) * (g.age < WAVE ? 1.25 : 1)); gl.bindVertexArray(none); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
        if (amp > 0) { gl.disable(gl.DEPTH_TEST); wave.use().tex('uZ', 0, kit.depth()).tex('uNoise', 1, kit.noise, gl.TEXTURE_3D).tex('uSurfT', 3, f.sim.state.surf, gl.TEXTURE_CUBE_MAP).m4('uInv', invert(vp)).v3('uCam', c.pos).v3('uDir', g.dir).v3('uGlow', mix3(LOOKS[g.tree.s.look].glow, [0.36, 1, 0.30], 0.7)).f('uFront', run(g)).f('uAmp', amp * day).f('uSize', g.size).f('uAge', g.age).f('uFar', smooth(0.3, 0.8, f.zoom)); tri.draw(); gl.enable(gl.DEPTH_TEST);
          if (f.zoom < 0.7) { bits(curtain, f, vp, g, false).tex('uNoise', 1, kit.noise, gl.TEXTURE_3D).v3('uGlow', mix3(LOOKS[g.tree.s.look].glow, [0.30, 1, 0.26], 0.75)).f('uAmp', amp * day * smooth(0.7, 0.45, f.zoom)); gl.bindVertexArray(none); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (RIM + 1) * 2, f.quality === 'low' ? 1 : 3); } }
        if (g.age < 30) { bits(sparks, f, vp, g, false).v3('uRight', right).v3('uUpv', up); gl.bindVertexArray(none); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, f.quality === 'high' ? 5000 : 2400); }
      }
      grove.transparent(f, vp, gifts.map((g) => g.tree)); gl.bindVertexArray(null);
    },
  };

  return {
    id: 'life', drawables: [picture],
    use(at, first, f) {
      if (first) plant(at, f);
      else { // held: life goes on wherever the hand goes
        const d = norm(at); f.sim.world.bless(d, 14 * scaleAt(f.zoom), 1);
        kit.emit({ kind: SEED, shape: DISC, count: 90 * f.dt, pos: d, size: 9 * scaleAt(f.zoom), vel: Z, spread: 0.8, up: 5, life: 2.4, scale: 0.06 * scaleAt(f.zoom) });
      }
    },
    update(f) {
      const dt = f.dt, w = f.sim.world; nursery.tick(); land = f.sim;
      for (let i = gifts.length - 1; i >= 0; i--) {
        const g = gifts[i], t = g.tree, s = t.s, x = clamp((g.age - 0.25) / GROW, 0, 1); g.age += dt; s.age = g.age;
        g.front = Math.min(g.far, 1.5 + 17 * g.size * Math.max(0, g.age - 0.05));
        if (g.age < WAVE) w.dust(-0.4 * dt); // the air clears as well
        if (g.age < WAVE + 1) w.bless(g.dir, g.front + 6 * g.size, 1); else if (g.age < 24) w.bless(g.dir, 55 * g.size, 0.7);
        if (g.islet > 0 && g.age < 2.4) w.lift(g.dir, 26, (g.islet / 2.2) * 1.5, dt);
        // The front climbs the wood, slower at first; the last stretch is the leaves.
        s.grow = (REACH + 13) * (0.55 * x * x + 0.45 * x) * (1 + 0.35 * x * (1 - x)); s.vein = g.age < GROW + 2 ? 1 : 0.16 + 0.84 * Math.exp(-(g.age - GROW - 2) / 13); s.night = smooth(0.10, -0.14, g.dir[0] * f.sun[0] + g.dir[1] * f.sun[1] + g.dir[2] * f.sun[2]);
        if (s.grow > 4 && s.grow < 34) { // the roots break out of the ground
          const reach = clamp(s.grow - 6, 2, 23) * s.size; kit.emit({ kind: CLOD, shape: RING, count: 420 * dt, pos: g.dir, size: reach, vel: Z, spread: 1.6, up: 7, out: 2, life: 2.2, scale: 0.10 * s.size }); kit.emit({ kind: DUST, shape: RING, count: 34 * dt, pos: g.dir, size: reach, vel: Z, spread: 0.7, up: 2, out: 1.5, life: 2.2, scale: 1.0 * s.size });
        }
        const q = f.sim.ground(g.dir), base = R + q.h + (q.water > 1 ? Math.min(q.water, 1) : 0); s.base += (base - s.base) * (1 - Math.exp(-dt * (g.islet > 0 && g.age < 4 ? 6 : 2.5)));
        if (!g.burst && x > 0.86) {
          g.burst = true; const top = t.world([0, 48, 0]);
          kit.emit({ kind: SEED, shape: BALL, count: 1500, pos: top, size: 30 * s.size, vel: Z, spread: 9, life: 5, scale: 0.09 * s.size });
          kit.bus.emit('power', { tool: 'life', phase: 'strike', pos: g.heart, power: 1 }); kit.bus.emit('shake', { amount: 0.35 });
        }
        let gust = 0; for (const o of f.omens) if (o.kind !== 'life' && o.phase === 'now') gust = Math.max(gust, o.power * smooth(o.reach * 1.1, o.reach * 0.35, arc(o.dir, g.dir))); s.gust += (Math.max(gust, 0.6 * f.sim.stormPower * smooth(150, 60, arc(f.sim.storm, g.dir))) - s.gust) * (1 - Math.exp(-dt * 1.4));
        if (g.leaving < 0 && g.age > 6) for (const o of f.omens) if ((o.kind === 'meteor' || o.kind === 'hole' || o.kind === 'volcano') && o.phase === 'now' && o.power > 0.4 && arc(o.dir, g.dir) < o.radius * 0.8) g.leaving = 0;
        if (g.leaving >= 0) {
          g.leaving += dt; s.gone = clamp(g.leaving / LEAVE, 0, 1);
          kit.emit({ kind: SEED, shape: BALL, count: 900 * dt * (1 - s.gone), pos: t.world([0, 44, 0]), size: 30 * s.size, vel: mul(g.dir, 3), spread: 2.5, life: 4, scale: 0.09 * s.size });
          if (s.gone >= 1) { t.dispose(); gifts.splice(i, 1); continue; }
        }
        const glow = LOOKS[s.look].glow, on = smooth(0, 0.5, g.age) * (1 - s.gone), hot = Math.exp(-Math.max(0, g.age - GROW + 1) * 0.35);
        f.lights.push({ pos: t.world([0, g.age < 5 ? 3 + 26 * x : 20, 0]), color: mul(mix3(glow, [1, 0.95, 0.8], 0.45), on * (1.7 * hot + 1.7 * s.night + 0.1)), radius: (60 + 30 * hot) * s.size });
        if (s.night > 0.1 && t.lampAt.length) { const p = f.player.pos, near = t.lampAt.reduce((a, b) => (len(mad(b, p, -1)) < len(mad(a, p, -1)) ? b : a)); f.lights.push({ pos: near, color: mul([1, 0.74, 0.42], 1.5 * s.night * on), radius: 34 }); }
      }
    },
    omens(): Omen[] {
      return gifts.filter((g) => g.age < 60 && g.leaving < 0).map((g) => ({
        kind: 'life', dir: g.dir, pos: g.tree.world([0, 12, 0]), radius: Math.min(g.front, 90 * g.size), reach: 150 * g.size, age: g.age, power: g.age < WAVE ? 1 : 0.45 * smooth(60, 40, g.age), phase: g.age < 14 ? 'now' : 'after',
      }));
    },
  };
};
void rnd;
