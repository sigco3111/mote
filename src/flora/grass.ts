/** Grass: three nested levels of blades on the planet grid. Every blade keeps its place; it only grows wider with distance and sinks into the ground at the end of its level. */
import type { Drawable, Frame, Quality, Renderer } from '../contracts';
import type { GL } from '../gl/gl';
import { card } from '../perf/card';
import { FIELD_GLSL, type Field } from './field';
import { frustum, Shader, Stream } from './kit';
import type { Mask } from './mask';
import { CELL_GLSL, type Heights, Patches } from './patches';
import { GROUND_COLOR_GLSL } from '../world/ground';

const K = 640; // blades per cell
const LEVELS = [
  { N: 512, range: 9, fade: [4.8, 8.4], cap: 900 }, // the dense mat around the walker's feet
  { N: 256, range: 17, fade: [9.5, 16.5], cap: 600 },
  { N: 128, range: 46, fade: [29, 45], cap: 1200 },
  { N: 64, range: 118, fade: [72, 116], cap: 2200 },
] as const;
const SEGS = [5, 3, 2, 1], SEG_DIST = [5, 15, 38, 1e9], LEAN_DIST = [0, 4, 12, 1e9]; // on a weak card: fewer, broader blades with fewer bends
const POCKET = [0.24, 0.2, 0.15, 0.12]; // on a phone, per level: far away a blade is a fraction of a pixel wide, fewer and broader ones cover the same
const DENSITY: Record<Quality, number> = { low: 0.35, medium: 0.65, high: 1 };

/** What grows where. Shared by grass, flowers and undergrowth so that they agree with each other and with the terrain's own materials. */
export const TURF_GLSL = `
${GROUND_COLOR_GLSL}
/** x = cover 0..1, y = height m, z = dryness 0..1, w = kind (0 meadow, 1 dune grass, 2 reeds; fields 3 grain, 4 greens; 5 charred stubble). big, mid = noise at 95 m and 13 m. */
vec4 turf(vec3 p, vec4 s, vec4 l, float slope, vec4 big, vec4 mid) {
  vec3 d = normalize(p); float kill = (1.0 - smoothstep(0.12, 0.5, l.a)) * (1.0 - smoothstep(0.02, 0.12, s.b));
  float moist = l.g + (big.b - 0.5) * 0.12, h = s.r + (mid.r - 0.5) * 1.1, rocky = smoothstep(0.69, 0.79, slope + (mid.g - 0.5) * 0.08);
  float cover = smoothstep(0.17, 0.4, moist) * smoothstep(1.35, 2.5, h) * rocky * (1.0 - smoothstep(0.1, 0.5, groundSnow(d, s.r, slope))) * mix(1.0, 0.45, smoothstep(24.0, 40.0, s.r + (big.g - 0.5) * 10.0));
  float dry = smoothstep(0.58, 0.26, moist);
  float tall = mix(0.2, 0.46, smoothstep(0.34, 0.66, big.g * 0.55 + mid.b * 0.45)) * mix(0.7, 1.12, smoothstep(0.28, 0.6, moist)) * mix(1.0, 0.6, l.r) * mix(1.0, 0.5, smoothstep(16.0, 34.0, s.r));
  float dune = smoothstep(0.45, 1.1, s.r) * smoothstep(3.0, 1.9, h) * smoothstep(0.5, 0.64, mid.a * 0.5 + big.g * 0.5) * smoothstep(0.75, 0.9, slope);
  vec4 t = dune * 0.45 > cover ? vec4(dune * 0.45, 0.6, 0.55, 1.0) : vec4(cover * mix(1.0, 0.6, smoothstep(0.5, 1.0, l.r)), tall, dry, 0.0);
  // Reeds stand in the shallows of lakes and slow water, a few feet up the bank at most (the depth runs slightly negative just outside a shore line).
  float edge = s.g > 0.01 ? smoothstep(0.75, 0.4, s.g) : s.g < -0.002 ? smoothstep(-0.2, -0.04, s.g) : 0.0, reed = edge * step(0.8, s.r + max(s.g, 0.0)) * smoothstep(0.5, 0.58, big.b * 0.6 + mid.b * 0.4) * smoothstep(0.82, 0.74, abs(d.y));
  if (reed > 0.05) t = vec4(reed * 0.5, 1.5, 0.35, 2.0); else t.x *= smoothstep(0.25, 0.06, s.g);
  t.x *= kill;
  // What a fire leaves: thin black stalks in tufts, fewest where nothing but cinders is left; the first green comes up between them.
  float burnt = smoothstep(0.1, 0.32, l.a) * mix(1.0, 0.25, smoothstep(0.7, 0.95, l.a)) * smoothstep(1.35, 2.2, h) * rocky * step(s.g, 0.03) * (1.0 - smoothstep(0.03, 0.12, s.b)) * smoothstep(0.42, 0.62, mid.b * 0.6 + big.g * 0.4 + 0.08) * 0.5;
  if (burnt > t.x) t = vec4(burnt, 0.2, 1.0, 5.0);
  return t;
}
/** Root and tip albedo (linear): the terrain's turf colour, pushed towards sap or straw blade by blade. */
void turfColor(vec4 t, vec3 d, vec4 s, vec4 l, vec4 mid, float clump, float r, out vec3 lo, out vec3 hi) {
  vec3 g = groundColor(d, s, l); float sap = clamp(1.0 - t.z, 0.0, 1.0);
  hi = g * mix(vec3(1.25, 1.2, 1.1), vec3(1.2, 1.42, 1.0), sap);
  hi = mix(hi, hi * vec3(0.72, 0.95, 1.25), smoothstep(0.52, 0.7, mid.b) * 0.7 * sap); hi = mix(hi, hi * vec3(1.35, 1.1, 0.62), smoothstep(0.5, 0.7, clump) * 0.65);
  hi = mix(hi, vec3(0.34, 0.27, 0.12), step(0.9, r) * 0.75);
  if (t.w > 4.5) { hi = mix(vec3(0.02, 0.018, 0.018), vec3(0.075, 0.055, 0.04), r * r) * (0.7 + 0.6 * clump); lo = hi * 0.6; return; }
  if (t.w > 3.5) { hi = mix(vec3(0.075, 0.15, 0.05), vec3(0.17, 0.26, 0.1), r) * (0.85 + 0.3 * clump); lo = hi * vec3(0.4, 0.42, 0.4); return; }
  if (t.w > 2.5) { hi = mix(vec3(0.46, 0.31, 0.1), vec3(0.62, 0.45, 0.19), r) * (0.8 + 0.4 * clump); lo = hi * vec3(0.42, 0.45, 0.4); return; }
  if (t.w > 1.5) hi = mix(vec3(0.1, 0.14, 0.04), vec3(0.27, 0.22, 0.11), r * 0.6); else if (t.w > 0.5) hi = mix(vec3(0.2, 0.22, 0.1), vec3(0.34, 0.3, 0.17), r);
  hi *= 0.78 + 0.44 * clump; lo = hi * vec3(0.4, 0.36, 0.42);
}`;

const VS = `#version 300 es
precision highp float; precision highp int;
layout(location=5) in uint aCell;
uniform mat4 uVP; uniform int uSegs; uniform vec4 uLvl; uniform float uPx, uWide; uniform highp samplerCube uMask;
out vec3 vP, vN, vS, vC; out vec3 vA;
${FIELD_GLSL}${CELL_GLSL}${TURF_GLSL}
void main() {
  int nv = uSegs * 2 + 1, b = gl_VertexID / nv, k = gl_VertexID - b * nv;
  float t = float(k >> 1) / float(uSegs), x = k == nv - 1 ? 0.0 : (k & 1) == 0 ? -1.0 : 1.0;
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0); vP = vN = vS = vC = vA = vec3(0.0);
  uint cs = hU(aCell ^ uint(uLvl.x) * 0x9e3779b9u); vec4 r = h4(cs + uint(b) * 2654435769u);
  vec2 o = fract(vec2(b) * vec2(0.7548776662, 0.5698402910) + vec2(cs & 0xffffu, cs >> 16u) / 65536.0 + (r.xy - 0.5) * 0.04);
  vec3 up = gridDir(CFACE(aCell), CIJ(aCell) + o, uLvl.x);
  // Ploughed fields: the same blades stand in rows along the parallels, as grain or as leafy greens.
  float crop = textureLod(uMask, up, 0.0).a, grain = step(0.75, crop), row = 0.0;
  if (crop > 0.02 && crop < 0.75) { // half way between two values lies the edge of a grain field, not a bed of greens
    vec3 e = normalize(vec3(-up.z, 0.0, up.x)) * (1.3 / PR), n = cross(up, e); float m = max(max(textureLod(uMask, up + e, 0.0).a, textureLod(uMask, up - e, 0.0).a), max(textureLod(uMask, up + n, 0.0).a, textureLod(uMask, up - n, 0.0).a));
    if (m > 0.75) { grain = step(0.45, crop); crop = grain; } } vec3 plant = vec3(0.0);
  if (crop > 0.3) {
    float S = mix(0.62, 0.3, grain), y = asin(up.y) * PR, y1 = (floor(y / S) + 0.5) * S + (r.y - 0.5) * mix(0.3, 0.1, grain), lat = y1 / PR, lon = atan(up.z, up.x), k = cos(lat) * PR; row = floor(y / S);
    if (grain < 0.5) { float cell = 0.52, x = lon * k, x0 = (floor(x / cell) + 0.5) * cell; vec3 a0 = vec3(cos(x0 / k) * cos(lat), sin(lat), sin(x0 / k) * cos(lat)); lon = (x0 + (x - x0) * 0.22) / k; y1 = (row + 0.5) * S + (y1 - (row + 0.5) * S) * 0.35; lat = y1 / PR; up = vec3(cos(lon) * cos(lat), sin(lat), sin(lon) * cos(lat)); plant = up - a0; }
    else up = vec3(cos(lon) * cos(lat), sin(lat), sin(lon) * cos(lat));
  }
  vec4 s; vec3 gn = surfNormal(up, 0.7, s); vec4 l = textureLod(uLifeV, up, 0.0);
  vec3 root = up * (PR + s.r); float dist = distance(root, uEye);
  vec4 big = textureLod(uNoise, root / 95.0, 0.0), mid = textureLod(uNoise, root / 13.0, 0.0), c = textureLod(uNoise, root / 3.7, 0.0);
  // A trodden path is dry in the middle of a green meadow: its grass gets thin, not yellow. What counts for the colour is the land around.
  float bare = 1.0, worn = 1.0; if (l.g < 0.46) { vec3 e1, e2; basis(up, e1, e2); e1 *= 2.6 / PR; e2 *= 2.6 / PR; float g = 0.92 * max(max(textureLod(uLifeV, up + e1, 0.0).g, textureLod(uLifeV, up - e1, 0.0).g), max(textureLod(uLifeV, up + e2, 0.0).g, textureLod(uLifeV, up - e2, 0.0).g)); if (g > l.g + 0.04) { float k = l.g + (c.r - 0.5) * 0.12; bare = smoothstep(0.05, 0.2, k); worn = smoothstep(0.1, 0.42, k); l.g = g; } }
  vec4 tf = turf(root, s, l, dot(gn, up), big, mid), mk = textureLod(uMask, up, 0.0); float gift = giftAt(up); if (gift > 0.0 && tf.w < 0.5) { float soil = smoothstep(1.35, 2.2, s.r) * smoothstep(0.66, 0.76, dot(gn, up)) * step(s.g, 0.05) * (1.0 - smoothstep(0.1, 0.4, s.b)); tf.x = max(tf.x, gift * soil); tf.y = max(tf.y, 0.3 * soil) * (1.0 + 0.55 * gift * (0.75 + 0.25 * sin(uT * 5.0 + dist))); }
  if (tf.w < 4.5) tf.x *= 1.0 - (1.0 - gift) * buriedAt(up, (mid.b - 0.5) * 0.7 + (r.y - 0.5) * 0.25);
  if (tf.w < 0.5) { tf.x *= bare; tf.y *= 0.4 + 0.6 * worn; } // short but close right up to the bare earth
  tf.x *= 1.0 - smoothstep(0.25, 0.7, mk.r + (r.y - 0.5) * 0.3); tf.y *= 1.0 - 0.6 * mk.b;
  if (crop > 0.3) { float ok = (1.0 - smoothstep(0.1, 0.4, l.a)) * (1.0 - smoothstep(0.02, 0.1, s.b)) * step(s.g, 0.3); tf = grain > 0.5 ? vec4(ok, 0.74, 0.8, 3.0) : vec4(ok, 0.34, 0.1, 4.0); }
  // Thin grass grows in tufts: blades far from the middle of one are the first to go, those that stay lean outwards.
  float TS = floor(1280.0 / uLvl.x + 0.6), thin = tf.w < 1.5 ? smoothstep(0.8, 0.35, tf.x) : 0.0; vec2 tc = floor(o * TS), tj = h4(cs ^ (uint(tc.x) * 73u + uint(tc.y) * 1973u + 77u)).xy; tc += 0.5 + (tj - 0.5) * 0.44; float td = length(o * TS - tc);
  float f = smoothstep(uLvl.w, uLvl.z, dist + (r.z - 0.5) * 0.5 * (uLvl.w - uLvl.z)) * smoothstep(0.0, 0.12, tf.x - mix(r.w, clamp(0.2 * r.w + 2.6 * td * td, 0.0, 0.995), thin));
  tf.y *= 1.0 + thin * (0.25 - 0.75 * td);
  float thatch = step(r.y, uLvl.x > 300.0 ? 0.72 : 0.36) * step(tf.w, 0.5); // short, broad, sprawling blades that hide the soil
  float H = (tf.w > 2.5 ? tf.y * (0.82 + 0.3 * r.z) : tf.y * (0.5 + 0.75 * r.z * r.z + 0.55 * c.a)) * f * (tf.w > 1.5 ? 0.75 + 0.5 * r.x : 1.0) * mix(1.0, 0.46, thatch);
  float cut = max(max(lensAt(root + up * H), lensAt(root + up * H * 0.5)), tf.w > 1.5 && tf.w < 2.5 ? uLens.w * smoothstep(3.4, 1.8, dist) : 0.0); H *= 1.0 - 0.86 * cut;
  if (H < 0.03) return;
  // Lean: a slow field gives neighbouring blades the same mood, then every blade adds its own.
  bool leafy = tf.w > 3.5 && tf.w < 4.5; vec3 T, B; basis(up, T, B); float ph = r.x * 6.2832, stiff = tf.w > 3.5 ? 0.35 : tf.w > 2.5 ? 0.75 : tf.w > 1.5 ? 0.3 : tf.w > 0.5 ? 0.6 : 1.0;
  vec3 F = (T * (c.r - 0.5) + B * (c.g - 0.5)) * 4.5 * (1.0 - 0.8 * thin) + (T * cos(ph) + B * sin(ph)) * 0.55; if (thin > 0.0) F += (up - gridDir(CFACE(aCell), CIJ(aCell) + tc / TS, uLvl.x)) * PR * 11.0 * thin; F /= max(length(F), 1e-3); if (leafy) F = normalize(plant * 60.0 + (T * cos(ph) + B * sin(ph)) * 0.7);
  vec4 w = windAt(root), pu = pushAt(root); vec3 bl = blastAt(up), pl = pullAt(up); pl *= 0.85 + 0.3 * sin(uT * (9.0 + 5.0 * r.x) + ph * 2.0 + dot(root, vec3(0.7))) + 0.25 * (r.z - 0.5); bl += pl;
  float fl = sin(uT * (4.0 + 4.0 * r.y) + ph + dot(root, vec3(1.7))) * (0.03 + 0.1 * w.w);
  vec3 L = F * (tf.w > 4.5 ? 0.15 + 0.9 * r.y * r.y : leafy ? 0.55 + 0.75 * r.y : tf.w > 2.5 ? 0.12 + 0.3 * r.y : (0.25 + 0.75 * r.y * r.y + 0.95 * thatch) * mix(1.0, 0.5, step(1.5, tf.w))) + (w.xyz * (0.7 + 0.5 * r.x) + cross(up, w.xyz) * fl) * stiff + pu.xyz * 1.2 + bl * 1.5;
  float lie = clamp(pu.w * 0.8 + length(bl), 0.0, 1.0), th = length(L); vec3 dir = L / max(th, 1e-4); th = clamp(th, 0.03, 1.75);
  float a0 = min(1.45, th * 0.2 + lie * 0.95), a1 = min(1.75, a0 + th * 0.95), kb = max(a1 - a0, 0.02), a = a0 + kb * t;
  vec3 grow = normalize(up * 1.6 + gn);
  vec3 p = root + (dir * (cos(a0) - cos(a)) + grow * (sin(a) - sin(a0))) * (H / kb) - up * 0.02, tg = normalize(dir * sin(a) + grow * cos(a));
  vec3 V = normalize(uEye - p), sd = cross(up, F), vs = cross(tg, V);
  sd = normalize(sd - tg * dot(sd, tg)); vs /= max(length(vs), 1e-3); vs *= dot(vs, sd) < 0.0 ? -1.0 : 1.0;
  sd = normalize(mix(sd, vs, 0.25 + 0.6 * smoothstep(6.0, 40.0, dist)));
  float wd = (tf.w > 1.5 ? 0.015 : 0.0085 + 0.0065 * thatch) * (0.65 + 0.7 * r.x) * (1.0 - 0.55 * t * t);
  if (tf.w > 4.5) wd = 0.0075 * (0.7 + 0.6 * r.x) * (1.0 - 0.6 * t); else if (leafy) wd = 0.12 * (0.7 + 0.6 * r.x) * pow(max(sin(3.1416 * min(1.0, t * 0.88 + 0.1)), 0.0), 0.62); else if (tf.w > 2.5) wd = (t > 0.66 ? 0.017 : 0.006) * (0.8 + 0.4 * r.x); // cabbage-broad, or a thin straw with an ear
  wd = max(wd * (1.0 - 0.45 * cut), uPx * dist * (1.15 - 0.4 * t)) * uWide; float open = max(cut, 0.75 * lie) * step(tf.w, 2.5); // cut short or pressed flat it lets the light in down to the roots
  p += sd * x * wd * 0.5;
  vec3 n = normalize(cross(sd, tg)); if (dot(n, V) < 0.0) n = -n;
  float far = smoothstep(8.0, 70.0, dist);
  vN = normalize(mix(n, gn, 0.3 + 0.45 * far)); vS = sd * 0.5 * (1.0 - far); vP = p;
  vec3 lo, hi; turfColor(tf, up, s, l, mid, c.a, r.z, lo, hi); float singe = tf.w < 4.5 ? singeAt(up) * (0.6 + 0.4 * r.y) : 0.0; if (singe > 0.0) { hi = mix(hi, vec3(0.15, 0.09, 0.035) * (0.45 + 1.0 * r.z), singe * 0.9); lo = mix(lo, vec3(0.045, 0.03, 0.016), singe * 0.9); } float deep = mix(1.0, 0.55, thatch * (1.0 - far));
  vC = mix(lo, hi, smoothstep(0.0, 0.8, t + 0.45 * open)) * (0.85 + 0.3 * r.w) * mix(deep, 1.0, 0.6 * open);
  vA = vec3(x, mix(0.14 + 0.46 * open, 1.0, smoothstep(-0.05, 0.75, t * mix(1.0, 0.5, thatch) + far * 0.45)), 1.0 - 0.5 * far);
  gl_Position = uVP * vec4(p, 1.0);
}`;

export class Grass implements Drawable {
  name = 'grass';
  private prog: Shader; private depth: Shader; private levels = LEVELS.map((l) => ({ ...l, cells: new Patches(l.N, l.range, l.cap, 1.7) }));
  private vaos: WebGLVertexArrayObject[] = []; private stream: Stream[]; private planes = new Float32Array(24);
  stats = { blades: 0, tris: 0 };
  constructor(private gl: GL, private r: Renderer, private field: Field, private mask: Mask) {
    this.prog = new Shader(gl, VS, `#version 300 es
precision highp float; precision highp int; ${r.litGlsl}
in vec3 vP, vN, vS, vC; in vec3 vA; out vec4 o;
void main() {
  vec3 n = normalize(vN + vS * vA.x);
  vec3 a = vC * (1.0 + 0.22 * smoothstep(0.35, 0.0, abs(vA.x)) * vA.z) * vA.y;
  o = vec4(applyAir(litSurface(vP, n, a, mix(0.97, 0.72, vA.z), 0.75 * vA.y, vA.y), vP), 0.55);
}`, 'grass');
    this.depth = new Shader(gl, VS, '#version 300 es\nprecision mediump float; void main() {}', 'grass.depth');
    this.stream = LEVELS.map(() => new Stream(gl));
    for (const s of SEGS) {
      const nv = s * 2 + 1, idx = new Uint16Array(K * (s * 2 - 1) * 3);
      for (let b = 0, q = 0; b < K; b++) for (let k = 0; k < s * 2 - 1; k++, q += 3) {
        const v = b * nv + k;
        if (k & 1) { idx[q] = v + 1; idx[q + 1] = v; idx[q + 2] = v + 2; } else { idx[q] = v; idx[q + 1] = v + 1; idx[q + 2] = v + 2; }
      }
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(5); gl.vertexAttribDivisor(5, 1);
      this.vaos.push(vao);
    }
    gl.bindVertexArray(null);
  }
  update(f: Frame, H: Heights): void {
    frustum(f.viewProj, this.planes);
    this.levels.forEach((l, i) => { l.cells.gather(f.cam.pos, this.planes, H); this.stream[i].set(l.cells.ids, l.cells.n); });
  }
  /** Blades close by throw real shadows into the two finest cascades. */
  shadow(f: Frame, lvp: Float32Array): void {
    const span = 2 / Math.hypot(lvp[0], lvp[4], lvp[8]), gl = this.gl;
    if (span > 90 || f.quality === 'low') return;
    const p = this.depth.use(), near = span < 30, px = (2 * Math.tan(f.cam.fovY / 2)) / f.height, k = Math.round(K * DENSITY[f.quality] * (near ? 0.62 : 0.5));
    this.field.bind(p, f); p.tex('uMask', 4, this.mask.tex, gl.TEXTURE_CUBE_MAP).m4('uVP', lvp).f('uPx', px).f('uWide', near ? 1.5 : 2.6).i('uSegs', 2);
    gl.disable(gl.CULL_FACE); gl.bindVertexArray(this.vaos[2]);
    for (const i of near ? [1, 2] : [2]) {
      const l = this.levels[i], n = l.cells.upTo(near ? 14 : 30); if (!n) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.stream[i].buf); gl.vertexAttribIPointer(5, 1, gl.UNSIGNED_INT, 4, 0);
      p.f('uLvl', l.N, K, l.fade[0], l.fade[1]); gl.drawElementsInstanced(gl.TRIANGLES, k * 9, gl.UNSIGNED_SHORT, 0, n);
    }
    gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
  }
  opaque(f: Frame, vp: Float32Array): void {
    const gl = this.gl, p = this.prog.use(), px = (2 * Math.tan(f.cam.fovY / 2)) / f.height, share = f.lean ? 0.28 : DENSITY[f.quality], few = f.lean && card.phone, dist = f.lean ? LEAN_DIST : SEG_DIST;
    this.r.bindLit(p, f); this.field.bind(p, f);
    p.tex('uMask', 4, this.mask.tex, gl.TEXTURE_CUBE_MAP).m4('uVP', vp).f('uPx', px).f('uWide', 1 / Math.sqrt(share));
    gl.disable(gl.CULL_FACE);
    this.stats.blades = this.stats.tris = 0;
    for (let q = 0; q < SEGS.length; q++) this.levels.forEach((l, i) => {
      const a = q ? l.cells.upTo(dist[q - 1]) : 0, b = q === SEGS.length - 1 ? l.cells.n : l.cells.upTo(dist[q]);
      if (b <= a) return;
      const k = Math.round(K * (few ? POCKET[i] : share)); if (few) p.f('uWide', 1 / Math.sqrt(POCKET[i]));
      gl.bindVertexArray(this.vaos[q]);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.stream[i].buf); gl.vertexAttribIPointer(5, 1, gl.UNSIGNED_INT, 4, a * 4);
      p.i('uSegs', SEGS[q]).f('uLvl', l.N, K, l.fade[0], l.fade[1]);
      gl.drawElementsInstanced(gl.TRIANGLES, k * (SEGS[q] * 2 - 1) * 3, gl.UNSIGNED_SHORT, 0, b - a);
      this.stats.blades += k * (b - a); this.stats.tris += k * (b - a) * (SEGS[q] * 2 - 1);
    });
    gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
  }
}
