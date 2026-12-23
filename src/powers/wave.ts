/**
 * The sea draws back, stands up and comes over the land. Wherever the visitor presses, the wave comes from the nearest open water.
 *
 * Everything is measured from the point O out at sea where it is born: rho = metres from O, theta = bearing. The crest is an arc of a circle round O
 * that runs outwards exactly as fast as the ring waves of the simulation (20.5 m/s), so the real water and the painted wall travel together and
 * the flood behind it is the simulation's own. A height field cannot curl over: the wall is a mesh, a cross-section swept along the arc, whose 48
 * columns (height, curl, foam, ground) are moved on the CPU, each one breaking when its own piece of the shore comes up.
 */
import { type Drawable, type Frame, MIGHT, type Omen, R } from '../contracts';
import { BALL, DISC, DROP, RING, SPRAY, STEAM } from '../fx/particles';
import { FULLSCREEN_VS, Program } from '../gl/gl';
import { clamp, cross, dot, len, mad, mix3, mul, norm, sub, tangent, type Mat4, type Vec3 } from '../math';
import type { SimX } from '../sim/sim';
import { arc, type Kit, type MakePower, rnd, smooth } from './kit';

const DRAW = 2.7; // s the sea takes to draw back
const PACE = 20.5; // m/s, as in src/sim
const COLS = 48, ACROSS = 112, SIDE = 14, FINE = 5; // columns of state; mesh quads along the arc, control points of the section - 1, quads between them
const Z: Vec3 = [0, 0, 0];

/** Cross-section (forward, up) in units of the height: a steep wall, the lip thrown forward, the lip fallen shut. */
const SECTION = [
  [-2.6, -0.02, -1.9, 0.05, -1.3, 0.20, -0.8, 0.48, -0.42, 0.78, -0.15, 0.95, 0.02, 1.0, 0.10, 0.975, 0.14, 0.90, 0.155, 0.80, 0.165, 0.64, 0.20, 0.46, 0.30, 0.24, 0.52, 0.055, 0.95, -0.03],
  [-2.6, -0.02, -1.9, 0.05, -1.25, 0.22, -0.72, 0.52, -0.30, 0.82, 0.03, 0.98, 0.34, 1.01, 0.60, 0.91, 0.72, 0.73, 0.54, 0.81, 0.26, 0.80, 0.07, 0.62, 0.05, 0.36, 0.24, 0.075, 0.85, -0.03],
  [-2.6, -0.02, -1.8, 0.05, -1.1, 0.22, -0.55, 0.52, -0.10, 0.79, 0.28, 0.91, 0.64, 0.85, 0.93, 0.60, 1.06, 0.05, 0.90, 0.50, 0.50, 0.72, 0.18, 0.56, 0.12, 0.30, 0.34, 0.06, 1.12, -0.03],
].flat();

const PLACE = `
uniform vec3 uO, uTx, uTz; uniform float uRho, uArc, uLag; uniform sampler2D uState; uniform int uRow;
vec4 col(float x, int k) { float a = clamp(x * 0.5 + 0.5, 0.0, 1.0) * ${COLS - 1}.0; int i = min(int(a), ${COLS - 2}); return mix(texelFetch(uState, ivec2(i, uRow + k), 0), texelFetch(uState, ivec2(i + 1, uRow + k), 0), a - float(i)); }
vec3 dirAt(float x, float r) { float t = x * uArc; vec3 e = uTx * cos(t) + uTz * sin(t); return uO * cos(r / ${R}.0) + e * sin(r / ${R}.0); }`;

const WALL_VS = `#version 300 es
precision highp float; precision highp int; precision highp samplerCube; precision highp sampler2D;
precision highp sampler3D; uniform mat4 uVP; uniform samplerCube uSurf; uniform sampler3D uNoise; uniform float uAge, uSeed; uniform vec2 uProf[45]; ${PLACE} out vec3 vP, vN, vF; out vec4 vQ, vS;
vec2 ctl(int j, float c) { j = clamp(j, 0, ${SIDE}); return uProf[j] * max(1.0 - c, 0.0) + uProf[15 + j] * (1.0 - min(abs(c - 1.0), 1.0)) + uProf[30 + j] * max(c - 1.0, 0.0); }
vec2 section(float v, float c) {
  int i = min(int(v), ${SIDE - 1}); float f = v - float(i); vec2 a = ctl(i - 1, c), b = ctl(i, c), d = ctl(i + 1, c), e = ctl(i + 2, c); if (i == 0) a = 2.0 * b - d; if (i == ${SIDE - 1}) e = 2.0 * d - b;
  return 0.5 * (2.0 * b + (d - a) * f + (2.0 * a - 5.0 * b + 4.0 * d - e) * f * f + (3.0 * b - a - 3.0 * d + e) * f * f * f);
}
vec3 at(float x, float v) {
  vec4 s = col(x, 0); vec2 q = section(v, s.y); if (q.x < 0.0) q.x *= min(1.0, uRho * 0.16 / max(s.x, 1.0)); /* the back never reaches in to where the wave was born */
  float wild = smoothstep(4.0, 7.0, v) * smoothstep(11.0, 8.6, v); // no two metres of the lip are thrown alike
  if (wild > 0.0) { float y = x * uArc * uRho; vec4 m = textureLod(uNoise, vec3(y * 0.015, uAge * 0.04, uSeed * 0.37), 0.0), k = textureLod(uNoise, vec3(y * 0.036, uAge * 0.08, uSeed * 0.71 + 0.3), 0.0); q += vec2((m.g - 0.5) * 0.48 + (k.g - 0.5) * 0.22, (m.r - 0.46) * 0.30 + (k.r - 0.46) * 0.13) * wild * smoothstep(3.0, 12.0, s.x); }
  vec3 d = dirAt(x, max(uRho - uLag * x * x + q.x * s.x, 1.0)); vec4 u = textureLod(uSurf, d, 0.0); float here = u.r + max(u.g, 0.0) - 0.6;
  return d * (${R}.0 + mix(here, s.w, smoothstep(0.0, 0.20, q.y)) + q.y * s.x);
}
void main() {
  int ix = gl_VertexID % ${ACROSS + 1}, iy = gl_VertexID / ${ACROSS + 1}; float x = float(ix) / ${ACROSS}.0 * 2.0 - 1.0, v = float(iy) / ${FINE}.0;
  vP = at(x, v); const float E = 0.012, F = 0.12; vec3 a = at(min(x + E, 1.0), v) - at(max(x - E, -1.0), v), b = at(x, min(v + F, ${SIDE}.0)) - at(x, max(v - F, 0.0));
  vN = normalize(cross(b, a) + 1e-6); vF = normalize(b + 1e-6); vQ = vec4(x, v, x * uArc * uRho, col(x, 1).w); vS = col(x, 0); gl_Position = uVP * vec4(vP, 1.0);
}`;
const wallFs = (lit: string): string => `#version 300 es
precision highp float; precision highp int; precision highp sampler3D; ${lit}
in vec3 vP, vN, vF; in vec4 vQ, vS; out vec4 o; uniform sampler3D uNoise; uniform float uAge, uSeed;
vec3 bump(vec3 p, vec3 n, float h) { vec3 dx = dFdx(p), dy = dFdy(p), a = cross(dy, n), b = cross(n, dx); float k = dot(dx, a); return normalize(abs(k) * n - sign(k) * (dFdx(h) * a + dFdy(h) * b) + n * 1e-9); }
/** Shadow of something that swims towards +x in the lit water, about 1 long; 0..1. soft = blur. kind 0 dolphin, 1 whale. */
float swimmer(vec2 p, float kind, float t, float soft) {
  if (abs(p.x) > 0.7 || abs(p.y) > 0.45) return 0.0; p.y += 0.07 * sin(p.x * 5.5 + t) * smoothstep(0.35, -0.5, p.x) + 0.05 * p.x * p.x; float x = p.x + 0.5; // 0 tail .. 1 nose
  float girth = mix(0.105, 0.150, kind) * pow(clamp(x * 1.25, 0.0, 1.0), 0.85) * sqrt(clamp((1.02 - x) * mix(3.2, 5.5, kind), 0.0, 1.0)) + 0.012 * step(0.0, x), beak = kind < 0.5 ? 0.024 * smoothstep(1.10, 1.02, x) * step(0.9, x) : 0.0;
  float body = max(girth, beak) - abs(p.y), fluke = 0.13 - abs(p.y) * 0.9 - abs(x + 0.02 + abs(p.y) * 0.55) * 2.6, fin = min(0.10 - abs(x - 0.50 + (p.y - 0.10) * 0.9) * 1.5, 0.20 * (1.0 - 0.45 * kind) - p.y), limb = min(0.07 - abs(x - 0.66 - (p.y + 0.10) * 0.7) * 1.3, p.y + mix(0.19, 0.30, kind));
  float d = max(max(body, fluke * 0.35), max(min(fin, p.y), min(limb, -p.y + 0.02))); return smoothstep(-soft, soft, d);
}
void main() {
  float x = vQ.x, v = vQ.y, y = vQ.z, H = vS.x, c = vS.y, white = vS.z; if (H < 0.3) discard; vec3 up = normalize(vP), V = normalize(uCam - vP), n = normalize(vN); if (dot(n, V) < 0.0) n = -n;
  float front = smoothstep(7.2, 8.6, v), L = v * H * 0.17, rise = uAge * mix(3.0, 9.0, front); // the water of the face is drawn up into the lip
  float fine = log2(max(length(fwidth(vec2(y, L))) * 96.0, 1e-4)); vec4 lod = max(vec4(fine) - vec4(4.84, 3.25, 1.69, 0.07), 0.0);
  vec4 a = textureLod(uNoise, vec3(y * 0.035, (L - rise) * 0.0075, 0.13 + uAge * 0.010), lod.x), b = textureLod(uNoise, vec3(y * 0.105, (L - rise) * 0.018, 0.57 + a.g * 0.10 + uAge * 0.02), lod.y), d = textureLod(uNoise, vec3(y * 0.31, (L - rise * 1.2) * 0.062, 0.21 + b.g * 0.12), lod.z), k = textureLod(uNoise, vec3(y * 0.95, (L - rise * 1.3) * 0.27, 0.77 + d.g * 0.15), lod.w);
  // The torn edge of the lip, and the curtain that falls from it.
  float tip = 1.0 - smoothstep(0.0, mix(0.7, 1.9, clamp(c - 0.8, 0.0, 1.0)), abs(v - 8.0)), hole = b.r * 0.30 + d.r * 0.40 + k.r * 0.30; float tear = c > 0.35 ? tip * mix(0.50, 0.66, clamp(c - 1.0, 0.0, 1.0)) : 0.0, fray = smoothstep(0.0, 0.05, tear) * smoothstep(0.11, 0.0, hole - tear); if (hole < tear) discard; if (hole < max(smoothstep(12.4, 14.0, v), smoothstep(1.6, 0.2, v)) * 0.78 || hole < vQ.w * (0.95 + smoothstep(6.0, 2.0, v)) || distance(vP, uCam) < 3.0 + 9.0 * lit_noise()) discard;
  if (v > 9.5) { vec4 g0 = textureLod(uSurf, up, 0.0); if (length(vP) - ${R}.0 - g0.r - max(g0.g, 0.0) < (0.75 - hole) * 2.6) discard; }
  vec3 side = normalize(cross(vF, n)), g = side * ((a.g - 0.5) * 0.9 + (b.g - 0.5) * 1.0 + (d.g - 0.5) * 0.7) + vF * ((a.a - 0.5) * 0.35 + (b.a - 0.5) * 0.45 + (d.a - 0.5) * 0.45); n = normalize(n + g * mix(0.45, 0.85, front));
  float r = length(vP), h = max(r - ${R}.0, 0.0), mu = dot(up, uSun), sh = lit_far(textureLod(uFar, up, 0.0), h + 0.5) * lit_cloud(vP, uSun); vec3 sunE = lit_sunE(h, mu) * sh, skyU = lit_sky(h, mu, 0.0), skyS = lit_sky(h, mu, 1.0), light = sunE * max(mu, 0.0) + skyU + uMoonE * 0.4;
  // How much water the light has to come through: a hand's breadth at the lip, a house at the foot.
  float up01 = clamp(dot(vP, up) - ${R}.0 - vS.w, 0.0, 99.0) / max(H, 1.0), thick = H * (0.05 + 0.80 * pow(1.0 - clamp(up01, 0.0, 1.0), 1.1)) * mix(1.0, 0.75, a.r) + 0.8; thick = mix(thick, min(thick, H * 0.065 + abs(v - 8.0) * H * 0.050), smoothstep(11.6, 8.8, v) * smoothstep(4.2, 6.4, v));
  // Whoever lived in this water is carried up with it: a pod of dolphins near the crest, one whale deeper in.
  float who = 0.0; if (front > 0.5 && v > 8.4 && H > 14.0 && c < 1.7) {
    vec2 q = vec2(y, up01 * H); for (int i = 0; i < 6; i++) { float k = float(i), g = fract(sin(k * 12.99 + uSeed) * 43758.5), l = 3.4 + 1.5 * g; vec2 at = vec2(-26.0 + 6.4 * k + 7.0 * g + uAge * 4.5 - 14.0, H * (0.60 + 0.17 * sin(k * 2.1 + uSeed) + 0.05 * sin(uAge * 1.1 + k))), r0 = q - at; float a = 0.22 + 0.28 * sin(uAge * 0.9 + k * 1.7); r0 = vec2(r0.x * cos(a) + r0.y * sin(a), r0.y * cos(a) - r0.x * sin(a)); who = max(who, swimmer(r0 / l, 0.0, uAge * 7.0 + k * 2.0, 0.018) * 0.85); }
    vec2 w0 = q - vec2(20.0 - uAge * 1.6 + 6.0 * sin(uSeed), H * 0.43); w0.x = -w0.x; float a = 0.30; w0 = vec2(w0.x * cos(a) + w0.y * sin(a), w0.y * cos(a) - w0.x * sin(a)); who = max(who, swimmer(w0 / 17.0, 1.0, uAge * 1.8, 0.030) * 0.72);
  }
  thick = mix(thick * (0.72 + 0.75 * a.g), 30.0, who);
  const vec3 A = vec3(0.46, 0.105, 0.096); float back = clamp(dot(-V, uSun) * 0.5 + 0.5, 0.0, 1.0); back = (0.16 + 1.10 * back * back * back) * (0.42 + 1.20 * smoothstep(0.28, 0.72, b.r * 0.55 + d.r * 0.45)); float thru = clamp(dot(-V, uSun) * 0.5 + 0.5, 0.0, 1.0); thru = thru * thru * thru * thru * smoothstep(4.5, 1.0, abs(v - 7.8)) * 0.34; float cave = smoothstep(0.35, 1.2, c) * smoothstep(8.4, 9.5, v) * smoothstep(13.0, 10.2, v), day = 1.0 - 0.55 * cave; // the light comes through in ropes; the lip shades the wall behind it
  vec3 c0 = light * vec3(0.0032, 0.024, 0.034) * day + sunE * exp(-A * thick) * back * vec3(0.55, 0.95, 0.80) * 0.62 * (1.0 - 0.35 * cave) + (skyU * exp(-A * thick * 0.8) * 0.34 * vec3(0.7, 1.0, 0.95) + (skyU + sunE * 0.10) * vec3(0.004, 0.072, 0.080) * exp(-thick * 0.10) * (1.0 - 0.6 * who)) * day;
  float nv = clamp(dot(n, V), 0.0, 1.0), F = 0.02 + 0.98 * pow(1.0 - nv, 5.0); vec3 rd = reflect(-V, n); float ru = dot(rd, up);
  c0 = mix(c0, ru > 0.0 ? mix(skyS * 1.1, skyU, clamp(ru, 0.0, 1.0)) : skyS * 0.25 + c0 * 0.4, F * 0.85);
  vec3 hv = normalize(V + uSun); c0 += sunE * 3.14159 * min(lit_ggx(max(dot(n, hv), 0.0), 0.012), 60.0) * (0.02 + 0.98 * pow(1.0 - max(dot(V, hv), 0.0), 5.0)) * 0.25;
  for (int i = 0; i < 6; i++) { if (float(i) >= uLitA.w) break; vec3 l = uLP[i].xyz - vP; float x2 = dot(l, l) / (uLP[i].w * uLP[i].w); if (x2 < 1.0) c0 += uLC[i].rgb * (1.0 - x2) * (1.0 - x2) / (1.0 + 14.0 * x2) * vec3(0.03, 0.10, 0.10); }
  // Lace: thin foam stretched up the face.
  float vein = smoothstep(0.80, 1.0, 1.0 - abs(a.g - 0.5) * 5.0) * 0.55 + smoothstep(0.78, 1.0, 1.0 - abs(b.g - 0.5) * 4.2) * 0.75, lace = vein * smoothstep(0.30, 0.62, d.r + 0.25 * b.r), grit = b.r * 0.30 + d.r * 0.38 + k.r * 0.32;
  float amt = lace * mix(0.40, 0.90, front) * smoothstep(0.02, 0.5, up01 + 0.2) + smoothstep(3.0, 6.8, v) * (1.0 - front) * smoothstep(0.2, 1.0, c) * 0.45 + front * smoothstep(10.2, 13.0, v) * 0.34 + 0.34 * smoothstep(3.2, 0.6, abs(v - 8.2)), thin = smoothstep(0.98 - amt * 0.62, 1.12 - amt * 0.52, 0.30 + grit) * min(1.0, amt * 1.8);
  if (thin > 0.004) { float pit = smoothstep(0.30, 0.62, grit); c0 = mix(c0, litSurface(vP, bump(vP, n, (d.r * 0.5 + k.r * 0.25)), mix(vec3(0.30, 0.52, 0.58), vec3(0.72, 0.80, 0.82), pit), 1.0, 0.6, 0.35 + 0.65 * pit) * 0.85 + c0 * 0.55 + dot(c0, vec3(0.25, 0.5, 0.25)) * vec3(0.55), clamp(thin, 0.0, 0.88)); }
  // White water: billows that tumble down the front, thick enough to throw shadows on themselves. The lip, the foot, everything once it has broken.
  float ragged = v + (a.r - 0.42) * 2.6 + (b.r - 0.42) * 2.6 + (d.r - 0.42) * 1.4, cover = max(max(mix(smoothstep(13.0, 14.3, ragged) * 0.8, smoothstep(11.5, 13.5, ragged) * 0.95, clamp(c - 0.9, 0.0, 1.0)), smoothstep(2.0, 0.3, abs(v - 7.8) + (a.r - 0.45) * 1.5 + (b.r - 0.45) * 1.9 + (d.r - 0.45) * 1.1) * smoothstep(0.02, 0.6, c + 0.35 * a.r) * 0.95), max(fray, white * (0.75 + 0.35 * a.r)));
  if (cover > 0.02) {
    vec4 p1 = textureLod(uNoise, vec3(y * 0.045, (L + uAge * 5.0) * 0.050, 0.31 + uAge * 0.05), max(fine - 4.4, 0.0)), p2 = textureLod(uNoise, vec3(y * 0.135, (L + uAge * 7.0) * 0.150, 0.71 + p1.g * 0.25), max(fine - 2.8, 0.0)), p3 = textureLod(uNoise, vec3(y * 0.46, (L + uAge * 8.0) * 0.50, 0.11 + p2.g * 0.25), max(fine - 1.0, 0.0));
    float bill = p1.r * 0.36 + p2.r * 0.38 + p3.r * 0.26, thr = clamp((0.72 - bill) * 2.3, 0.02, 0.95), wm = smoothstep(thr * 0.92, thr * 0.92 + 0.14, cover), cav = smoothstep(0.28, 0.64, bill);
    if (wm > 0.004) { vec3 fn = bump(vP, n, (p1.r * 4.2 + p2.r * 1.9 + p3.r * 0.65) * min(1.0, H / 14.0)); vec3 w = litSurface(vP, fn, mix(vec3(0.24, 0.46, 0.53), vec3(0.80, 0.85, 0.87), cav), 1.0, 0.45, 0.16 + 0.84 * cav); c0 = mix(c0, w * 0.90 + sunE * thru * (0.35 + 0.65 * cav) /* the sun behind a torn lip sets it alight */, wm * 0.97); }
  }
  o = vec4(applyAir(c0, vP), 0.25);
}`;
const SHADE_FS = '#version 300 es\nprecision highp float; in vec4 vS, vQ; out vec4 o; void main() { if (vS.x < 0.3 || vQ.w > 0.55) discard; o = vec4(1.0); }';

// ---- White water that has left the wave: the boil at its foot, the wall of spray where it meets the shore.
const FOAM = `
precision highp int; ${PLACE} uniform float uSize, uWide;
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
vec3 polar(vec3 p) { float l = length(p); vec3 d = p / l; float t = atan(dot(d, uTz), dot(d, uTx) + 1e-7); return vec3(t / uArc, ${R}.0 * acos(clamp(dot(d, uO), -1.0, 1.0)), l - ${R}.0); }
/** q: x = bearing -1..1, y = metres from O, z = height. Distance to the billows, m. */
float cloud(vec3 q, int detail, out float lump) {
  lump = 0.0; if (abs(q.x) > 1.12) return max(6.0, (abs(q.x) - 1.05) * uWide); vec4 s = col(q.x, 0), z = col(q.x, 1); float H = s.x, f = q.y - uRho + uLag * q.x * q.x, y = q.z - s.w, c = s.y;
  float foot = length(vec2(f - H * (0.42 + 0.30 * c), max(y, 0.0) * 0.9)) - H * 0.17 * smoothstep(0.15, 0.9, c) * (1.0 + 0.7 * s.z), b = z.x, wall = length(vec2((f - H * 0.50 - 5.0 * b) * 1.55, max(y, 0.0) * 0.44)) - z.y * b;
  float wake = length(vec2(max(abs(f + H * 0.55) - H * 0.75, 0.0), max(y - H * 0.22, 0.0) * 1.3)) - H * 0.10 * s.z, all = smin(smin(foot, wall, 5.0), wake, 5.0) + (H < 1.5 ? 6.0 : 0.0);
  // The mane: spray that the wind combs back off the crest.
  float mane = length(vec2(max(abs(f + H * 0.30) - H * 0.22, 0.0) * 0.8, (y - H * 1.03) * 1.5)) - H * 0.045 * smoothstep(0.25, 0.9, c) * (1.0 - s.z) + (c < 0.3 || H < 8.0 ? 9.0 : 0.0); all = smin(all, mane, 3.0); if (all > 9.0 * uSize) return all - 6.0 * uSize;
  float A = 0.0, B = 0.0, C = 0.0, g = 0.0; vec3 m = vec3(q.x * uArc * uRho, y, f) / uSize;
  for (int i = 0; i < 2; i++) {
    float ph = fract(uAge / 1.5 + 0.5 * float(i)), w = 1.0 - abs(ph * 2.0 - 1.0), k = (ph - 0.5) * 1.5; if (w < 0.02) continue;
    vec3 P = m - vec3(0.0, mix(6.0, 15.0, b), -4.0) * k + float(i) * 31.7; vec4 a = textureLod(uNoise, P * 0.020, 0.0); A += a.r * w; g += a.g * w; if (detail > 0) { vec4 e = textureLod(uNoise, P * 0.060 + a.g * 0.12, 0.0); B += e.r * w; if (detail > 1) C += textureLod(uNoise, P * 0.17 + e.g * 0.1, 0.0).r * w; }
  }
  lump = ((A - 0.5) * 20.0 + (g - 0.5) * 7.0 + (detail > 0 ? (B - 0.5) * 13.0 : 0.0) + (detail > 1 ? (C - 0.5) * 7.0 : 0.0)) * uSize; return all - lump * (0.6 + 0.5 * b) + 1.2 + z.z;
}
void main() {
  vec3 d; float far; ray(d, far); o = vec4(0.0); vec3 col0 = vec3(0.0); float T = 1.0, mt = 0.0, mw = 0.0;
  vec3 mid = dirAt(0.0, uRho) * ${R}.0; float R0 = uWide + 45.0 * uSize, b = dot(uCam - mid, d), c = dot(uCam - mid, uCam - mid) - R0 * R0, h = b * b - c; if (h < 0.0) discard; h = sqrt(h);
  float t = max(0.0, -b - h) + grain() * 1.5, t1 = min(far, -b + h); vec3 up = normalize(mid); float mu = dot(up, uSun); vec3 sun = lit_sunE(15.0, mu) * lit_far(textureLod(uFar, up, 0.0), 12.0) * lit_cloud(mid + up * 8.0, uSun), sky = lit_sky(12.0, mu, 0.0) + uMoonE * 0.5 + 0.003; float phase = 0.72 + 1.9 * pow(0.5 + 0.5 * dot(d, uSun), 7.0);
  for (int i = 0; i < 56 && T > 0.02 && t < t1; i++) {
    vec3 p = uCam + d * t, q = polar(p); float lump, x, e = cloud(q, 2, lump); if (e > 0.25) { t += clamp(e * 0.62, 0.8, 30.0); continue; }
    float dt = (e > -1.4 ? 0.95 : 2.2) * uSize + t * 0.004, k = 1.0 - exp(-smoothstep(0.25, -2.6, e) * 0.55 * smoothstep(1.0, 14.0, t) * dt / uSize);
    float ls = clamp((cloud(polar(p + uSun * 2.4), 1, x) - e) / 2.4 * 0.7 + 0.32, 0.0, 1.0), lu = clamp((cloud(q + vec3(0, 0, 3.0), 1, x) - e) / 3.0 * 0.6 + 0.5, 0.0, 1.0), s1 = cloud(polar(p + uSun * 9.0), 0, x), shade = exp(-max(0.0, -s1 + 0.5) * 0.10) * 0.85 + 0.15, open = smoothstep(-8.0, 6.0, lump / uSize);
    vec3 L = mix(vec3(0.34, 0.54, 0.60), vec3(0.88, 0.92, 0.93), open) * (sun * ls * shade * phase * 1.15 + sky * (0.14 + 0.80 * lu) * (0.30 + 0.70 * open) + sun * vec3(0.03, 0.09, 0.09) * (1.0 - shade * 0.5)); for (int j = 0; j < 3; j++) { if (float(j) >= uLitA.w) break; vec3 l = uLP[j].xyz - p; float x2 = dot(l, l) / (uLP[j].w * uLP[j].w); if (x2 < 1.0) L += uLC[j].rgb * (1.0 - x2) * (1.0 - x2) / (1.0 + 14.0 * x2) * 0.3; }
    col0 += T * k * L; T *= 1.0 - k; mt += t * k * T; mw += k * T; t += dt;
  }
  float al = 1.0 - T; if (al < 0.003) discard; al *= 0.97; col0 = applyAir(col0 / (1.0 - T), uCam + d * (mw > 0.0 ? mt / mw : min(far, 200.0))) * al; o = vec4(col0, al);
}`;

// ---- Drops torn off the crest, on free paths.
const DROPS = 15000, FALL = 3.2;
const RAIN_VS = `#version 300 es
precision highp float; precision highp int; precision highp samplerCube; precision highp sampler2D;
uniform mat4 uVP; uniform samplerCube uSurf; uniform vec3 uEye; uniform float uAge, uPix, uSize; ${PLACE} out vec2 vQ; out vec4 vK; out vec3 vP;
uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 h3(int a, int b, int c) { return vec3(pcg(uvec3(a + 9000, b + 9000, c + 9000)) >> 8u) / 16777216.0; }
void main() {
  int id = gl_InstanceID; float off = h3(id, 1, 5).x * ${FALL.toFixed(1)}, cyc = floor((uAge - off) / ${FALL.toFixed(1)}), age = uAge - off - cyc * ${FALL.toFixed(1)}; int c = int(cyc) + 3; vec3 r = h3(id, c, 11), q = h3(id, c, 23), g = h3(id, c, 31);
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vQ = vec2(0.0); vK = vec4(0.0); vP = vec3(0.0); float x = r.x * 2.0 - 1.0, life = 0.9 + 2.2 * r.y; if (age > life) return;
  vec4 s = col(x, 0), z = col(x, 1); float H = s.x, blast = z.x; if (H < 4.0 || q.x > 0.10 + 0.55 * s.y + s.z + blast) return;
  // Torn from the lip and blown back, or thrown up where it hits the shore.
  bool hit = q.y < blast * 0.75; float vf = hit ? mix(-4.0, 22.0, g.x) : ${PACE.toFixed(1)} * mix(0.30, 1.22, g.x), vu = hit ? sqrt(28.0 * H) * mix(0.35, 1.05, g.y) : mix(1.0, 11.0, g.y * g.y), f0 = hit ? H * mix(0.2, 1.0, q.z) : H * (0.02 + 0.32 * s.y * q.z), y0 = hit ? 1.0 : H * mix(0.86, 1.02, q.z);
  vec3 d0 = dirAt(x, uRho - uLag * x * x - ${PACE.toFixed(1)} * age + f0), up = normalize(d0), fw = normalize(dirAt(x, uRho + 1.0) - dirAt(x, uRho - 1.0)); vec3 j = h3(id, c, 47) * 2.0 - 1.0, v = fw * vf + up * vu + j * 2.4; float drag = 0.35;
  vec3 p = d0 * (${R}.0 + s.w + y0) + v * (1.0 - exp(-drag * age)) / drag - up * 7.0 * age * age * 0.85, w = v * exp(-drag * age) - up * 11.9 * age; vec3 dp = normalize(p); vec4 sf = textureLod(uSurf, dp, 0.0); if (length(p) < ${R}.0 + sf.r + max(sf.g, 0.0)) return;
  float puff = step(0.72, g.z), sc = (puff > 0.5 ? mix(0.5, 1.7, q.z) * (0.5 + 0.9 * age) : mix(0.04, 0.17, q.z * q.z)) * uSize, dist = distance(p, uEye), px = dist * uPix * 0.75, fade = 1.0; if (sc < px) { fade = sc / px; sc = px; }
  vec3 view = normalize(p - uEye), al = w - view * dot(w, view); float l = length(al); vec3 yy = l > 0.5 ? al / l : up, xx = normalize(cross(yy, view)); vec2 e = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vP = p + xx * e.x * sc + yy * e.y * (puff > 0.5 ? sc * 1.1 + l * 0.085 : sc + l * 0.014); vQ = e; vK = vec4(puff, fade * smoothstep(life, life * 0.5, age) * smoothstep(0.0, 0.12, age) * (puff > 0.5 ? smoothstep(6.0, 16.0, dist) : smoothstep(3.0, 8.0, dist)), r.z, sc); gl_Position = uVP * vec4(vP, 1.0);
}`;
const rainFs = (lit: string): string => `#version 300 es
precision highp float; precision highp int; precision highp sampler3D; ${lit}
in vec2 vQ; in vec4 vK; in vec3 vP; out vec4 o; uniform sampler3D uNoise;
void main() {
  float r2 = dot(vQ, vQ); if (r2 > 1.0) discard; float a = 1.0 - r2;
  if (vK.x > 0.5) { vec4 n = textureLod(uNoise, vec3(vQ * 0.16, vK.z * 5.0), 0.0); a = smoothstep(0.0, 0.9, a * 1.4 + (n.r - 0.5) * 2.4 + (n.b - 0.6) * 1.2 - 0.35) * 0.26; } else a *= 0.85;
  a *= vK.y; if (a < 0.004) discard; vec3 up = normalize(vP), V = normalize(uCam - vP); float mu = dot(up, uSun), h = max(length(vP) - ${R}.0, 0.0); vec3 sun = lit_sunE(h, mu) * lit_far(textureLod(uFar, up, 0.0), h + 0.5) * lit_cloud(vP, uSun), c = vec3(0.90, 0.94, 0.95) * (sun * (0.45 + 1.7 * pow(max(dot(-V, uSun), 0.0), 6.0)) + lit_sky(h, mu, 0.0) + uMoonE * 0.5 + 0.002);
  o = vec4(applyAir(c, vP) * a, a);
}`;

// ---- The call: a ring of light where the visitor pressed, a second one that runs out to the sea.
const CALL_VS = `#version 300 es
precision highp float; precision highp int; precision highp samplerCube;
uniform mat4 uVP; uniform samplerCube uSurf; uniform vec3 uDir, uTx, uTz, uEye; uniform float uRad; out vec3 vP; out vec2 vL;
void main() {
  int ix = gl_VertexID % 97, iy = gl_VertexID / 97; float a = float(ix) / 96.0 * 6.2831853, r = uRad * float(iy) / 24.0; vL = vec2(cos(a), sin(a)) * r;
  vec3 d = normalize(uDir * cos(r / ${R}.0) + (uTx * cos(a) + uTz * sin(a)) * sin(r / ${R}.0)); vec4 s = textureLod(uSurf, d, 0.0); vP = d * (${R}.0 + s.r + max(s.g, 0.0) + 0.12 + distance(d * ${R}.0, uEye) * 0.004); gl_Position = uVP * vec4(vP, 1.0);
}`;
const callFs = (lit: string): string => `#version 300 es
precision highp float; precision highp int; precision highp sampler3D; ${lit}
in vec3 vP; in vec2 vL; out vec4 o; uniform sampler3D uNoise; uniform float uAge, uRad;
void main() {
  float r = length(vL); vec4 n = textureLod(uNoise, vec3(vL * 0.05, uAge * 0.15), 0.0); r += (n.g - 0.5) * 1.6; float s = 0.0;
  for (int i = 0; i < 3; i++) { float a = uAge - 0.16 * float(i), q = uRad * 0.92 * (1.0 - exp(-max(a, 0.0) * 3.4)), w = 0.16 + a * 0.45; s += step(0.0, a) * exp(-pow((r - q) / w, 2.0)) * exp(-a * 2.2) * (1.0 - 0.25 * float(i)); }
  s += exp(-r * 0.45) * exp(-uAge * 5.0) * 0.8; s *= 0.5 + n.r; if (s < 0.004) discard; o = vec4(applyAir((vec3(0.10, 0.62, 0.80) * s + vec3(0.7, 1.0, 1.0) * s * s * 0.8) * 5.0, vP), min(1.0, s) * 0.3);
}`;

interface Surge {
  aim: Vec3; o: Vec3; tx: Vec3; tz: Vec3; age: number; size: number; shore: number; end: number; half: number; rho: number; slot: number; called: boolean; landed: boolean; boat: boolean; heard: boolean; next: number; tear: number; ended: boolean;
  h: Float32Array; curl: Float32Array; white: Float32Array; base: Float32Array; hit: Float32Array; seed: number;
}

export const createWave: MakePower = (kit: Kit) => {
  const { gl, renderer: r, bus } = kit, lit = r.litGlsl, live: Surge[] = [];
  const pWall = new Program(gl, WALL_VS, wallFs(lit), 'tidal wave'), pShade = new Program(gl, WALL_VS, SHADE_FS, 'tidal wave shadow'), pFoam = new Program(gl, FULLSCREEN_VS, kit.volumeGlsl + FOAM, 'white water');
  const pRain = new Program(gl, RAIN_VS, rainFs(lit), 'wave spray'), pCall = new Program(gl, CALL_VS, callFs(lit), 'call of the sea');
  const none = gl.createVertexArray()!, state = gl.createTexture()!, texels = new Float32Array(COLS * 8), prof = new Float32Array(SECTION);
  gl.bindTexture(gl.TEXTURE_2D, state); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, COLS, 4);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
  const grid = (w: number, h: number): { vao: WebGLVertexArrayObject; n: number } => {
    const vao = gl.createVertexArray()!, a = new Uint16Array(w * h * 6);
    for (let y = 0, k = 0; y < h; y++) for (let x = 0; x < w; x++, k += 6) { const i = y * (w + 1) + x; a.set([i, i + 1, i + w + 1, i + 1, i + w + 2, i + w + 1], k); }
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, a, gl.STATIC_DRAW); gl.bindVertexArray(null);
    return { vao, n: a.length };
  };
  const sheet = grid(ACROSS, SIDE * FINE), disc = grid(96, 24);

  const point = (e: Surge, x: number, rho: number): Vec3 => { const t = x * e.half, a = rho / R; return norm(mad(mul(e.o, Math.cos(a)), mad(mul(e.tx, Math.cos(t)), e.tz, Math.sin(t)), Math.sin(a))); };
  const lag = (e: Surge): number => 11 * e.size;
  const crest = (e: Surge, x: number): number => { const k = (x * 0.5 + 0.5) * (COLS - 1), i = Math.min(COLS - 2, Math.max(0, Math.floor(k))), f = clamp(k - i, 0, 1); return e.h[i] * (1 - f) + e.h[i + 1] * f; };
  /** The nearest open sea: where it meets the land, and the point out there where the wave is born. */
  function sea(aim: Vec3, f: Frame, size: number): { o: Vec3; shore: number } {
    const t0 = norm(tangent(sub(f.player.pos, mul(aim, R)), aim)), t = len(t0) > 0.5 ? t0 : norm(cross(aim, [0.3, 0.8, 0.5])), s = cross(aim, t), look = (f.sim as SimX).at, wet = (d: Vec3): boolean => { const [h, deep] = look(d); return deep > 1 && Math.abs(h + deep) < 1.6; };
    let best = { o: norm(mad(aim, t, 100 / R)), shore: 90 }, score = 1e9; const inSea = wet(aim), me = norm(f.player.pos), ahead = tangent(f.cam.fwd, me), sight = f.zoom < 0.3 && len(ahead) > 0.05 ? norm(ahead) : null;
    for (let i = 0; i < 40; i++) {
      const a = (i / 40) * 6.283, w = mad(mul(t, Math.cos(a)), s, Math.sin(a)), on = (m: number): Vec3 => norm(mad(mul(aim, Math.cos(m / R)), w, Math.sin(m / R)));
      let m = 0; if (!inSea) while (m < 420 && !(wet(on(m)) && wet(on(m + 7)))) m += 5;
      if (m >= 420) continue;
      let open = 0; const want = 118 * Math.sqrt(size); while (open < want && wet(on(m + open + 6))) open += 7;
      // Deep water behind a near shore wins; a pond or a narrow strait does not.
      const o = on(m + open), to = tangent(sub(o, me), me), behind = sight && len(to) > 1e-3 ? 26 * (1 - dot(sight, norm(to))) : 0; // of two seas about as near, the one the visitor is looking at
      const cost = m + (open < 70 ? (70 - open) * 5 : 0) - open * 0.25 + behind; if (cost < score) { score = cost; best = { o, shore: Math.max(48, open) }; }
    }
    return best;
  }

  /** Every column looks at the ground in front of it and rises, curls and falls by itself. */
  function roll(e: Surge, f: Frame): void {
    const t = e.age - DRAW, dt = f.dt, up = smooth(0, 2.3, t), size = e.size, look = (f.sim as SimX).at;
    for (let i = 0; i < COLS; i++) {
      const x = (i / (COLS - 1)) * 2 - 1, rho = e.rho - lag(e) * x * x, [gh, gw] = look(point(e, x, rho)), [ah] = look(point(e, x, rho + 9 * size)), n = Math.sin(x * 9 + e.seed) * 0.05 + Math.sin(x * 23 + e.seed * 3) * 0.025;
      const taper = smooth(1, 0.3, Math.abs(x)), land = gh > -0.9, wasHit = e.hit[i] > 0;
      if (land && !wasHit && t > 0.8) e.hit[i] = 1e-3;
      if (wasHit) e.hit[i] += dt;
      const fell = e.hit[i], past = smooth(e.end - 12, e.end + 10, rho), tall = 33 * size * up * taper * (0.97 + n) * (1 + 0.10 * smooth(-10, -2, ah) * (fell ? 0 : 1)) * (fell ? 1 - 0.74 * smooth(0.1, 2.0, fell) : 1) * (1 - past) * smooth(30, 18, gh);
      e.h[i] += (tall - e.h[i]) * (1 - Math.exp(-dt * 9));
      const want = fell ? 2 : (0.12 + 1.05 * smooth(-11, -3.5, ah)) * up * (0.25 + 0.75 * taper) * (0.90 + 0.20 * Math.sin(x * 6.1 + e.seed * 2)); e.curl[i] += clamp(want - e.curl[i], -1 * dt, (fell ? 2.6 : 1.15) * dt);
      e.white[i] += ((fell ? 1 : 0.10 * smooth(0.6, 1.1, e.curl[i])) - e.white[i]) * (1 - Math.exp(-dt * (fell ? 3.2 : 2)));
      const lvl = gw > 0.5 && gh < 0 ? clamp(gh + gw, -4, 7) * 0.6 : gh + gw * 0.7; e.base[i] += (lvl - e.base[i]) * (1 - Math.exp(-dt * 5));
      const burst = fell ? smooth(0, 0.22, fell) * Math.exp(-fell / 1.25) * (0.42 + 0.75 * Math.abs(Math.sin(i * 0.83 + e.seed * 5) * Math.sin(i * 0.37 + e.seed))) : 0;
      texels.set([e.h[i], e.curl[i], e.white[i], e.base[i]], i * 4); texels.set([burst, 16 * size * (0.6 + 0.4 * taper), 9 * smooth(1.4, 4, fell) + 12 * past, smooth(0.35, 1.45, fell)], (COLS + i) * 4);
    }
    gl.bindTexture(gl.TEXTURE_2D, state); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, e.slot * 2, COLS, 2, gl.RGBA, gl.FLOAT, texels);
  }
  const wall = (e: Surge): boolean => e.age > DRAW && e.rho - lag(e) < e.end + 12;
  const where = (p: Program, e: Surge): Program => p.v3('uO', e.o).v3('uTx', e.tx).v3('uTz', e.tz).f('uRho', e.rho).f('uArc', e.half).f('uLag', lag(e)).i('uRow', e.slot * 2);

  for (let slot = 0; slot < 2; slot++) {
    const mine = (): Surge | undefined => live.find((e) => e.slot === slot);
    kit.volumes.push({
      program: pFoam,
      bounds() { const e = mine(); return e && wall(e) ? { pos: mul(point(e, 0, e.rho), R), radius: e.half * e.rho + 45 * e.size } : null; },
      set(p) { const e = mine()!; where(p, e).tex('uState', 2, state).f('uAge', e.age).f('uSeed', e.seed).f('uSize', e.size).f('uWide', e.half * e.rho); },
    });
  }

  const body = (p: Program, f: Frame, vp: Mat4): void => {
    p.m4('uVP', vp).tex('uState', 0, state); const at = gl.getUniformLocation(p.prog, 'uProf[0]'); if (at) gl.uniform2fv(at, prof);
    gl.disable(gl.CULL_FACE); gl.bindVertexArray(sheet.vao);
    for (const e of live) if (wall(e)) { where(p, e).f('uAge', e.age).f('uSeed', e.seed); gl.drawElements(gl.TRIANGLES, sheet.n, gl.UNSIGNED_SHORT, 0); }
    gl.bindVertexArray(null); gl.enable(gl.CULL_FACE); void f;
  };
  const water: Drawable = {
    name: 'tidal wave',
    shadow(f, vp) { if (!live.some(wall)) return; pShade.use().tex('uSurf', 8, f.sim.state.surf, gl.TEXTURE_CUBE_MAP).tex('uNoise', 1, kit.noise, gl.TEXTURE_3D); body(pShade, f, vp); },
    opaque(f, vp) { if (!live.some(wall)) return; pWall.use(); r.bindLit(pWall, f); pWall.tex('uNoise', 1, kit.noise, gl.TEXTURE_3D); body(pWall, f, vp); },
    transparent(f, vp) {
      const pix = (2 * Math.tan(f.cam.fovY / 2)) / f.height; gl.disable(gl.CULL_FACE);
      if (live.some(wall)) {
        pRain.use(); r.bindLit(pRain, f); pRain.m4('uVP', vp).tex('uState', 0, state).tex('uNoise', 1, kit.noise, gl.TEXTURE_3D).v3('uEye', f.cam.pos).f('uPix', pix); gl.bindVertexArray(none);
        for (const e of live) if (wall(e)) { where(pRain, e).f('uAge', e.age).f('uSize', e.size); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, DROPS); }
      }
      if (live.some((e) => e.age < 2.2)) {
        pCall.use(); r.bindLit(pCall, f); pCall.m4('uVP', vp).tex('uNoise', 1, kit.noise, gl.TEXTURE_3D).v3('uEye', f.cam.pos); gl.bindVertexArray(disc.vao);
        for (const e of live) if (e.age < 2.2) { const x = norm(cross(e.aim, [0.3, 0.8, 0.5])); pCall.v3('uDir', e.aim).v3('uTx', x).v3('uTz', cross(e.aim, x)).f('uRad', 17 * e.size).f('uAge', e.age); gl.drawElements(gl.TRIANGLES, disc.n, gl.UNSIGNED_SHORT, 0); }
      }
      gl.bindVertexArray(null);
    },
  };

  return {
    id: 'wave', drawables: [water],
    use(at, first, f) {
      if (!first) return;
      const aim = norm(at), size = (1 + 0.9 * clamp(f.zoom, 0, 1) ** 2) * MIGHT.now, s = sea(aim, f, size); if (live.length > 1) live.shift();
      let tx = tangent(aim, s.o); if (len(tx) < 1e-3) tx = tangent(f.player.pos, s.o); tx = norm(tx);
      const far = arc(s.o, aim), z = (): Float32Array => new Float32Array(COLS);
      live.push({ aim, o: s.o, tx, tz: cross(s.o, tx), age: 0, size, shore: s.shore, end: clamp(far + 14, s.shore + 45, s.shore + 150), half: Math.min(1.3, (96 * size ** 2) / s.shore), rho: 20, slot: live.some((e) => e.slot === 0) ? 1 : 0, called: false, landed: false, boat: false, heard: false, next: 0, tear: 0, ended: false, h: z(), curl: z(), white: z(), base: z(), hit: z(), seed: rnd(0, 9) });
      // Fishing boats: afloat now, on their sides on the bare sea bed in a moment, in the wave after that.
      const e = live[live.length - 1], look = (f.sim as SimX).at; let boats = 0;
      for (let i = 0; i < 24 && boats < 4; i++) { const d = point(e, rnd(-0.4, 0.4), s.shore - rnd(9, 48)), [h, deep] = look(d); if (deep > 0.9 && h + deep < 2) { boats++; kit.debris.toss('boat', mul(d, R + h + deep + 0.2), Z, rnd(4, 6.5)); } }
      bus.emit('power', { tool: 'wave', phase: 'gather', pos: at, power: 0.5 });
      kit.emit({ kind: DROP, shape: RING, count: 900, pos: aim, size: 7 * size, vel: Z, spread: 0.8, up: 9, out: 3, life: 2, scale: 0.05 * size });
      kit.emit({ kind: SPRAY, shape: DISC, count: 60, pos: aim, size: 6 * size, vel: Z, spread: 1, up: 5, out: 3, life: 1.2, scale: 0.8 * size });
    },
    update(f) {
      const w = f.sim.world, dt = f.dt, me = f.player.pos;
      for (let i = live.length - 1; i >= 0; i--) {
        const e = live[i], s = e.size, t = e.age - DRAW; e.age += dt;
        if (e.age < 0.9) f.lights.push({ pos: mul(e.aim, R + f.sim.ground(e.aim).h + 4), color: mul([0.25, 0.9, 1], 7 * Math.exp(-e.age * 3)), radius: 40 * s });
        // A handful of glittering water flies from the explorer's hand out to the sea.
        if (e.age < 0.6) {
          const k = e.age / 0.6, a = norm(me), b = point(e, 0, e.shore * 0.6), d = norm(mix3(a, b, k * k)), g = f.sim.ground(d), p = mul(d, R + g.h + Math.max(0, g.water) + 1.6 + 16 * Math.sin(Math.PI * Math.min(1, k * k * 1.05)));
          kit.emit({ kind: DROP, shape: BALL, count: 2600 * dt, pos: p, size: 0.6, vel: mul(norm(tangent(sub(b, a), d)), 12), spread: 2.5, life: 0.9, scale: 0.035 }); f.lights.push({ pos: p, color: [1.2, 5, 6], radius: 26 });
        }
        // The sea goes out: towards the place where the wave is born.
        if (e.age > 0.1 && e.age < DRAW) w.press(point(e, 0, e.shore * 0.42), clamp(e.shore * 1.15, 60, 120), -30 * smooth(0.1, 0.7, e.age) * smooth(DRAW, DRAW - 0.9, e.age));
        if (e.age > 0.05 && e.age < DRAW - 0.1 && e === live[live.length - 1]) w.press(point(e, 0, e.shore - 4), 42, -26 * smooth(0.05, 0.4, e.age) * smooth(DRAW - 0.1, DRAW - 0.8, e.age)); // the beach itself runs dry
        if (e.age > 0.5 && e.age < DRAW + 1.5) w.press(point(e, 0, -e.shore * 0.12), 120, -50 * smooth(0.5, 1.6, e.age) * smooth(DRAW + 1.5, DRAW + 0.4, e.age)); // it piles up out there: the horizon rises
        if (t > 0.75 && !e.called) { e.called = true; w.ring(e.o, 8, e.end + 45); bus.emit('power', { tool: 'wave', phase: 'strike', pos: mul(point(e, 0, 20), R), power: 0.5 }); }
        if (t > 0) {
          e.rho += PACE * dt;
          if (wall(e)) {
            roll(e, f);
            const near = arc(me, point(e, 0, e.rho)), loud = smooth(230, 40, near);
            if ((e.next -= f.realDt) < 0) { e.next = 0.11; bus.emit('shake', { amount: 0.055 * loud * smooth(0, 1.5, t) }); }
            if (!e.landed && e.hit.reduce((a, b) => a + (b > 0 ? 1 : 0), 0) > COLS * 0.22) {
              e.landed = true; const at = mul(point(e, 0, e.rho), R + 8); bus.emit('power', { tool: 'wave', phase: 'strike', pos: at, power: 1 }); bus.emit('shake', { amount: 0.9 * clamp(130 / (40 + near), 0.1, 1) }); bus.emit('slowmo', { scale: 0.38, seconds: 1.5 });
            }
            // The sun that shines through the water paints the beach and whoever stands there.
            if (near < 120) {
              const n0 = norm(me), x = clamp(Math.atan2(dot(n0, e.tz), dot(n0, e.tx)) / e.half, -0.7, 0.7), ix = Math.round((x * 0.5 + 0.5) * (COLS - 1)), h = e.h[ix], d = point(e, x, e.rho - lag(e) * x * x + h * 0.75), p = mul(d, R + e.base[ix] + h * 0.5), toIt = norm(sub(p, f.cam.pos)), k = (0.5 + 0.5 * dot(toIt, f.sun)) ** 3 * smooth(-0.04, 0.25, dot(n0, f.sun)) * smooth(8, 24, h) * (1 - e.white[ix]);
              if (k > 0.02) f.lights.push({ pos: p, color: [0.10 * k, 1.15 * k, 1.25 * k], radius: 62 * s });
            }
            // A boat goes over with the lip.
            if (!e.boat && t > 1.6 && e.curl[COLS >> 1] > 0.45) {
              e.boat = true; const x = rnd(-0.28, 0.28), h = crest(e, x), d = point(e, x, e.rho - lag(e) * x * x + h * 0.15), fw = norm(tangent(sub(d, e.o), d)); kit.debris.toss('boat', mul(d, R + e.base[COLS >> 1] + h * 1.02), mad(mul(fw, PACE + 5), d, 5), 5.5 * s);
            }
            if (!e.heard && near < 75) { e.heard = true; bus.emit('wave', { pos: mul(point(e, 0, e.rho), R), height: 30 * s }); }
            // White water keeps boiling out of the lip while it falls.
            for (let k = 0; k < 4; k++) {
              const x = rnd(-0.9, 0.9), h = crest(e, x), ix = Math.round((x * 0.5 + 0.5) * (COLS - 1)); if (h < 5) continue; const d = point(e, x, e.rho - lag(e) * x * x + h * 0.5), fw = norm(tangent(sub(d, e.o), d)), fell = e.hit[ix];
              kit.emit({ kind: DROP, shape: BALL, count: (fell > 0 && fell < 1.6 ? 2600 : 500 * e.curl[ix]) * dt, pos: mul(d, R + e.base[ix] + (fell > 0 ? 3 : h * 0.95)), size: 7 * s, vel: mad(mul(fw, fell > 0 ? 14 : 19), d, fell > 0 ? 21 : 4), spread: 8, life: 3, scale: 0.13 * s });
            }
          }
          // Behind the front the sea is pushed after it, so that the flood is real.
          const over = e.rho - e.shore; if (over > -14 && over < 62) w.press(point(e, 0, e.rho - 34), 78 * Math.min(1.4, s), 30 * smooth(-14, 6, over) * smooth(62, 34, over));
          if (over > -4 && e.rho < e.end + 6 && (e.tear -= dt) < 0) {
            e.tear = 0.14; const x = rnd(-0.75, 0.75), d = point(e, x, e.rho - lag(e) * x * x + 6), g = f.sim.ground(d), fw = norm(tangent(sub(d, e.o), d));
            if (g.h > 0) {
              w.strip(d, 15 * s, 0.55, 0.12); const go = (): Vec3 => mad(mul(fw, rnd(10, 20)), d, rnd(5, 13));
              for (const q of kit.uproot(d, 15 * s)) kit.debris.toss('tree', q.pos, go(), q.size);
              for (const q of kit.wreck(d, 15 * s)) { kit.debris.toss('roof', q.pos, go(), q.size); for (let k = 0; k < 5; k++) kit.debris.toss('plank', q.pos, go(), rnd(1, 2.6)); }
              kit.emit({ kind: DROP, shape: DISC, count: 260, pos: d, size: 9 * s, vel: mul(fw, 12), spread: 3, up: 8, life: 2, scale: 0.07 });
            }
            if (Math.random() < 0.3) kit.debris.toss(Math.random() < 0.4 ? 'boat' : 'plank', mul(point(e, x, e.rho), R + Math.max(0, g.h) + 0.5 * crest(e, x)), mad(mul(fw, 19), d, 4), rnd(2, 4));
          }
          if (!e.ended && e.rho > e.end + 30) { e.ended = true; bus.emit('power', { tool: 'wave', phase: 'end', pos: mul(e.aim, R), power: 0.4 }); }
        }
        if (e.rho > e.end + 260) live.splice(i, 1);
      }
      void STEAM; void mix3;
    },
    omens(): Omen[] {
      return live.map((e): Omen => {
        const on = e.age > DRAW, d = on ? point(e, 0, Math.min(e.rho, e.end)) : point(e, 0, e.shore), H = crest(e, 0), over = e.rho - e.shore, wide = e.half * e.rho;
        return {
          kind: 'wave', dir: d, pos: mul(d, R + Math.max(4, H * 0.8)), radius: (on ? Math.min(74, wide) : 50) * e.size, reach: over < e.end - e.shore + 20 ? 230 * e.size : 90, power: !on ? 0.4 + 0.4 * smooth(0, DRAW, e.age) : smooth(e.end + 230, e.end + 40, e.rho), age: e.age, phase: over < -6 ? 'coming' : e.rho < e.end + 30 ? 'now' : 'after',
          pull: on && e.rho < e.end + 34 ? (p) => {
            const n = norm(p), r1 = arc(n, e.o), x = Math.atan2(dot(n, e.tz), dot(n, e.tx)) / e.half; if (Math.abs(x) > 1) return [0, 0, 0];
            const h = crest(e, x), front = e.rho - lag(e) * x * x + h * 0.9 - r1, y = len(p) - R; if (front < -2 || front > 46 || y > h + 8) return [0, 0, 0];
            const fw = norm(tangent(sub(n, e.o), n)), k = smooth(-2, 3, front) * smooth(46, 22, front) * clamp(h / 10, 0.35, 1); return mad(mul(fw, 46 * k), n, 26 * k * smooth(h + 6, h * 0.5, y) * smooth(14, 4, front));
          } : undefined,
        };
      });
    },
  };
};
