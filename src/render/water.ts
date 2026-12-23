/**
 * The sea and every other body of water. Small waves: three tiling slope textures, each a sum of 48 travelling waves, laid on the sphere
 * from three sides. Large ones: the simulation itself moves the surface. Refraction and thickness come from the finished opaque scene.
 */
import { R, type Frame } from '../contracts';
import { Fullscreen, FULLSCREEN_VS, type GL } from '../gl/gl';
import { AIR_GLSL, SKYVIEW_GLSL, type Atmosphere } from './atmo';
import { makeFbo, makeTex, Prog } from './glx';
import { GROUND_COLOR_GLSL } from '../world/ground';
import { LIT_GLSL, MAX_LIGHTS } from './lit';
import { MATERIAL_GLSL, type Materials } from './materials';
import { LOC_GLSL, PATCH_GLSL, type Patches } from './terrain';
import type { View } from './view';

const N = 256, WAVES = 48, TILE = [46.3, 11.7, 2.9], RMS = [0.060, 0.085, 0.095];

export const WAVE_GLSL = `
uniform sampler2DArray uWave;
const vec3 WTILE = vec3(${TILE.map((x) => x.toFixed(2)).join(',')});
/** Slope vector (3D, tangent) and height of the small waves at q. s = strength per scale. */
vec4 waveAt(vec3 q, vec3 d, vec3 s, float lod) {
  vec3 w = abs(d); w = max(w - 0.32, 0.0); w *= w; w /= w.x + w.y + w.z; vec4 g = vec4(0.0);
  for (int i = 0; i < 3; i++) {
    if (s[i] < 0.01) continue; float t = WTILE[i]; vec4 a;
    if (w.x > 0.004) { a = textureLod(uWave, vec3(q.zy / t, i), lod - float(i) * -2.0); g += vec4(0.0, a.y, a.x, a.z) * (w.x * s[i]); }
    if (w.y > 0.004) { a = textureLod(uWave, vec3(q.xz / t, i), lod - float(i) * -2.0); g += vec4(a.x, 0.0, a.y, a.z) * (w.y * s[i]); }
    if (w.z > 0.004) { a = textureLod(uWave, vec3(q.xy / t, i), lod - float(i) * -2.0); g += vec4(a.x, a.y, 0.0, a.z) * (w.z * s[i]); }
  }
  g.xyz -= d * dot(g.xyz, d); return g;
}
`;

/** Rollers that follow the depth contours towards the beach. x = swell of the crest, y = foam (sharp front, lacy wake). */
export const SHORE_GLSL = `
float shoreHash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float shoreNoise(vec3 x) { vec3 i = floor(x), f = x - i; f = f * f * (3.0 - 2.0 * f); return mix(mix(mix(shoreHash(i), shoreHash(i + vec3(1,0,0)), f.x), mix(shoreHash(i + vec3(0,1,0)), shoreHash(i + vec3(1,1,0)), f.x), f.y), mix(mix(shoreHash(i + vec3(0,0,1)), shoreHash(i + vec3(1,0,1)), f.x), mix(shoreHash(i + vec3(0,1,1)), shoreHash(i + vec3(1,1,1)), f.x), f.y), f.z); }
vec2 breaker(vec3 p, float depth, float time) {
  if (depth > 2.4 || depth <= 0.0) return vec2(0.0);
  float n = shoreNoise(p * 0.085), ph = depth * 1.55 + time * 0.115 + n * 1.5 + shoreNoise(p * 0.45) * 0.10, s = fract(ph), set = smoothstep(0.25, 0.62, shoreNoise(p * 0.05 + vec3(0.0, floor(ph) * 3.7, 0.0)));
  float zone = smoothstep(2.4, 1.1, depth) * smoothstep(0.05, 0.25, depth) * set, front = smoothstep(0.0, 0.035, s);
  return vec2(exp(-pow((s - 0.10) / 0.075, 2.0)) * zone, front * (0.98 * exp(-s * 13.0) + 0.52 * exp(-s * 3.4)) * zone);
}
`;

/**
 * The beach under the last three waves, in step with breaker(). h = height of the place above the sea. x = sheet of water on it now 0..1,
 * y = foam on the sheet and where it turned back, z = how wet the sand still is.
 */
export const SWASH_GLSL = `
vec3 swash(vec3 p, float h, float time) {
  float u = time * 0.115 + shoreNoise(p * 0.085) * 1.5 + shoreNoise(p * 0.45) * 0.10, k0 = floor(u), s = (u - k0) * 8.7, fine = shoreNoise(p * 1.3) * 0.7 + shoreNoise(p * 3.9) * 0.3; vec3 r = vec3(0.0); int one = int(step(-1.0, time) + 0.5); // always 1, but the compiler must not unroll
  for (int i = 0; i < 3 * one; i++) {
    float k = k0 - float(i), age = s + 8.7 * float(i), big = smoothstep(0.25, 0.62, shoreNoise(p * 0.05 + vec3(0.0, k * 3.7, 0.0))), H = 0.07 + (0.26 + 0.44 * shoreNoise(p * 0.11 + k * 7.31)) * (0.35 + 0.65 * big) + 0.10 * (fine - 0.5);
    float z = age < 1.8 ? H * (1.0 - (1.0 - age / 1.8) * (1.0 - age / 1.8)) : H * (1.0 - pow(clamp((age - 1.8) / 5.2, 0.0, 1.0), 1.4)), d = z - h, on = smoothstep(0.0, 0.010, d) * step(age, 7.0), off = 1.8 + 5.2 * pow(clamp(1.0 - h / H, 0.0, 1.0), 0.714);
    float lip = on * smoothstep(0.055, 0.008, d) * mix(1.0, 0.35, smoothstep(1.4, 3.5, age)), sheet = on * 0.62 * exp(-age * 0.42), line = smoothstep(0.016, 0.0, abs(h - H + 0.006)) * step(1.8, age) * 0.75 * exp(-(age - 1.8) * 0.30);
    r = max(r, vec3(on, max(lip, max(sheet, line)), h < H ? step(1.8 * (1.0 - sqrt(clamp(1.0 - h / H, 0.0, 1.0))), age) * exp(-max(age - off, 0.0) / 7.0) : 0.0));
  }
  return r;
}
`;

/** Light net on the bed: two crossing wave slopes focus the sun. q = point on the surface above. */
export const CAUSTIC_GLSL = `
float caustic(vec3 q, vec3 d, float t) {
  vec3 w = abs(d); vec2 u = w.x > w.y && w.x > w.z ? q.zy : w.y > w.z ? q.xz : q.xy; vec2 a = u * 0.42, b = u * 0.57 + 11.3; float v = 0.0; mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 3; i++) { a += 0.55 * sin(a.yx * 1.9 + t * vec2(0.9, 1.1) + float(i) * 1.7); b = m * b * 1.35 + 0.45 * sin(b.yx * 2.3 - t * vec2(1.2, 0.8)); v += pow(1.0 - abs(sin(a.x * 2.1 + b.y) * cos(a.y * 1.9 - b.x)), 6.0); }
  return v * 0.42;
}
`;

export class Water {
  private pWave: Prog; private p: Prog; private pFog: Prog;
  readonly wave: WebGLTexture;
  private fb: WebGLFramebuffer[] = [];
  private k = new Float32Array(WAVES * 4 * 3);

  constructor(private gl: GL, private tri: Fullscreen) {
    this.wave = makeTex(gl, { target: gl.TEXTURE_2D_ARRAY, format: gl.RGBA16F, w: N, d: 3, levels: 9, filter: 'mip', wrap: gl.REPEAT, aniso: 8 });
    for (let i = 0; i < 3; i++) this.fb.push(makeFbo(gl, [{ tex: this.wave, layer: i }]));
    // integer wave vectors, so every tile repeats exactly; amplitudes normalised to a wanted slope
    let seed = 7;
    const rnd = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let c = 0; c < 3; c++) {
      const lo = c === 0 ? 1.8 : 2.4, hi = c === 0 ? 9 : c === 1 ? 13 : 20, list: number[][] = [];
      let sum = 0;
      while (list.length < WAVES) {
        const m = lo * Math.pow(hi / lo, rnd()), a = 0.7 + (rnd() + rnd() + rnd() - 1.5) * (1.1 + 0.5 * c), x = Math.round(m * Math.cos(a)), y = Math.round(m * Math.sin(a)), l = Math.hypot(x, y);
        if (l < 1) continue;
        const slope = Math.pow(l, c === 0 ? -0.55 : -0.25) * (0.4 + rnd());
        sum += slope * slope * 0.5;
        list.push([x, y, slope, rnd() * 6.2831853]);
      }
      const s = RMS[c] / Math.sqrt(sum);
      list.forEach((w, i) => this.k.set([w[0], w[1], w[2] * s, w[3]], (c * WAVES + i) * 4));
    }
    this.pWave = new Prog(gl, FULLSCREEN_VS, `#version 300 es
precision highp float; in vec2 vUv; out vec4 o; uniform vec4 uK[${WAVES}]; uniform float uTime, uTile;
void main() {
  vec4 s = vec4(0.0);
  for (int i = 0; i < ${WAVES}; i++) {
    vec4 k = uK[i]; float l = length(k.xy), kk = 6.2831853 * l / uTile, a = 6.2831853 * dot(k.xy, vUv) - sqrt(9.0 * kk) * uTime + k.w, c = cos(a), n = sin(a);
    float pinch = 1.0 + 0.55 * n; // crests sharper than troughs
    s.xy += k.xy / l * k.z * c * pinch; s.z += k.z / kk * n; s.w += k.z * n;
  }
  o = s;
}`, 'water.waves');
    this.p = new Prog(gl, `#version 300 es
precision highp float; precision highp samplerCube; precision highp sampler2DArray; uniform mat4 uVP; uniform samplerCube uSurf, uLow; uniform float uTexel, uTime; uniform vec3 uCam; out vec3 vP; out float vLevel; ${PATCH_GLSL} ${WAVE_GLSL}
${SHORE_GLSL}
/** Water level around a direction, carried a little way under the beach so the shoreline is a clean cut. */
float level(vec3 d, out float wet) {
  vec4 s = textureLod(uSurf, d, 0.0); wet = 1.0; if (s.g > 0.6) return s.r + min(s.g, 62.0);
  vec4 lo = textureLod(uLow, d, 3.0); if (s.g <= 0.0 && lo.g - lo.r < 1e-4) { wet = -1.0; return s.r - 2.0; } // dry land, far from any water
  vec3 t1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))), t2 = cross(d, t1); float sum = 0.0, w = 0.0;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 2.39996, r = uTexel * (0.5 + 0.28 * float(i)); vec4 c = textureLod(uSurf, d + (t1 * cos(a) + t2 * sin(a)) * r, 0.0);
    float k = smoothstep(0.02, 0.25, c.g) / (1.0 + 0.4 * float(i)); sum += (c.r + c.g) * k; w += k;
  }
  if (w < 0.02) { wet = 0.0; return s.r - 0.6; }
  return sum / w;
}
float gWet = 1.0;
vec4 at(vec2 g) { vec3 d = patchDir(g); float w, l = level(d, w); gWet = w; return vec4(d * (${R}.0 + l), l); }
void main() {
  vec2 g = gridPos(), o = gridOdd(g); vec4 p = at(g); vec3 d = normalize(p.xyz); float m = patchMorph(d); vP = p.xyz; vLevel = p.w;
  if (gWet < 0.0) { gl_Position = uVP * vec4(p.xyz, 1.0); return; } // stays hidden under the ground
  if (m > 0.0 && o != vec2(0.0)) p = mix(p, 0.5 * (at(g + o) + at(g - o)), m);
  vec4 s = textureLod(uSurf, d, 0.0); float deep = p.w - s.r, near = smoothstep(130.0, 40.0, distance(p.xyz, uCam)), sea = smoothstep(1.4, 0.5, abs(p.w));
  if (near > 0.0) {
    float lift = waveAt(p.xyz, d, vec3(1.0, 0.8, 0.0) * smoothstep(0.1, 3.0, deep) * mix(0.35, 1.0, sea) * near, 1.0).w;
    vec2 b = breaker(p.xyz, deep, uTime); lift += sea * near * (0.17 * b.x * smoothstep(0.12, 0.5, deep) + 0.055 * sin(uTime * 0.55 + 1.7 * shoreNoise(p.xyz * 0.05)) * smoothstep(0.9, 0.0, deep));
    p.xyz += d * lift;
  }
  vP = p.xyz; vLevel = p.w; gl_Position = uVP * vec4(p.xyz, 1.0);
}`, `#version 300 es
precision highp float; precision highp sampler2DArray; in vec3 vP; in float vLevel; out vec4 o; uniform float uTexel; uniform sampler2D uSceneC, uSceneD, uSkyR, uSkyM, uHist; uniform samplerCube uLow; uniform vec4 uScr; uniform vec3 uFwd, uRight, uUp; uniform vec2 uZ, uShellW; uniform mat4 uVPn, uPrev; uniform float uSpace, uFocal, uUnder;
${LIT_GLSL} const float uDust = 0.0, uHR = 27.0, uHB = 0.0, uRG = ${R}.0, uNoon = 0.0; ${AIR_GLSL} ${SKYVIEW_GLSL} ${WAVE_GLSL} ${GROUND_COLOR_GLSL} ${LOC_GLSL} ${MATERIAL_GLSL} ${SHORE_GLSL}
float viewZ(float d) { return 2.0 * uZ.x * uZ.y / (uZ.y + uZ.x - (2.0 * d - 1.0) * (uZ.y - uZ.x)); }
/** Last frame's picture at a world point: rgb, a = how far it can be trusted. sky = the point must be open sky. */
vec4 seen(vec3 p, bool sky) {
  vec4 c = uVPn * vec4(p, 1.0); if (c.w <= 0.0) return vec4(0.0); vec2 u = c.xy / c.w * 0.5 + 0.5; vec2 e = smoothstep(vec2(0.0), vec2(0.07), u) * smoothstep(vec2(0.0), vec2(0.07), 1.0 - u); float w = e.x * e.y; if (w <= 0.0) return vec4(0.0);
  float z = textureLod(uSceneD, u, 0.0).r; if (sky ? z < 1.0 : abs(viewZ(z) - c.w) > 1.2 + c.w * 0.05) return vec4(0.0);
  vec4 h = uPrev * vec4(p, 1.0); vec2 v = h.xy / h.w * 0.5 + 0.5; return vec4(min(textureLod(uHist, v, 0.0).rgb, vec3(6.0)), w);
}
vec3 skyAt(vec3 rd) { vec2 su = skyUv(rd); return textureLod(uSkyR, su, 0.0).rgb + textureLod(uSkyM, su, 0.0).rgb * phaseM(dot(rd, uSun)); }
/** Walk the picture itself: trees, houses, boats and rocks near the shore. a = trust. */
vec4 onScreen(vec3 p, vec3 rd, float ns) {
  float t = 0.20 + ns * 0.30, last = 0.0;
  for (int i = 0; i < 24; i++) {
    vec4 c = uVPn * vec4(p + rd * t, 1.0); vec2 u = c.xy / c.w * 0.5 + 0.5; if (c.w < 0.05 || u.x < 0.0 || u.y < 0.0 || u.x > 1.0 || u.y > 1.0) break;
    float z = viewZ(textureLod(uSceneD, u, 0.0).r), dz = c.w - z;
    if (dz > 0.0 && dz < (t - last) * 1.5 + 0.4) {
      float a = last, b = t; for (int k = 0; k < 4; k++) { float m = 0.5 * (a + b); c = uVPn * vec4(p + rd * m, 1.0); u = c.xy / c.w * 0.5 + 0.5; if (c.w > viewZ(textureLod(uSceneD, u, 0.0).r)) b = m; else a = m; }
      c = uVPn * vec4(p + rd * b, 1.0); u = c.xy / c.w * 0.5 + 0.5; vec2 e = smoothstep(vec2(0.0), vec2(0.06), u) * smoothstep(vec2(0.0), vec2(0.06), 1.0 - u); return vec4(min(textureLod(uSceneC, u, 0.0).rgb, vec3(8.0)), e.x * e.y);
    }
    last = t; t += 0.22 + t * 0.155;
  }
  return vec4(0.0);
}
/** What the mirror shows: things on the screen, then the height field, then the clouds overhead. */
vec3 mirror(vec3 p, vec3 rd, vec3 d, vec3 skyU, vec3 skyS, float ns) {
  vec4 near = distance(p, uCam) < 160.0 ? onScreen(p, rd, ns) : vec4(0.0); if (near.a > 0.98) return near.rgb;
  float t = 0.6 + ns * 0.8, r0 = length(p), up = dot(rd, d); vec3 hit = vec3(0.0); bool land = false; float last = 0.0;
  if (up < 0.75) for (int i = 0; i < 26; i++) {
    vec3 q = p + rd * t; float r = length(q), h = r - ${R}.0; if (h > 72.0) break; float g = textureLod(uLow, q, clamp(log2(t * 0.02), 0.0, 3.0)).r;
    if (h < g) { float a = last, b = t; for (int k = 0; k < 4; k++) { float c = 0.5 * (a + b); vec3 z = p + rd * c; if (length(z) - ${R}.0 < textureLod(uLow, z, 0.0).r) b = c; else a = c; } hit = p + rd * b; land = true; break; }
    last = t; t += max(0.35, (h - g) * 0.42) + t * 0.045;
  }
  vec3 far = mix(lit_under(skyAt(rd), lit_gloom(normalize(p + rd * 60.0))), mix(skyS, skyU, clamp(up, 0.0, 1.0)), uSpace);
  if (land) {
    vec4 s = seen(hit, false); if (s.a > 0.98) return s.rgb;
    vec3 e = normalize(hit), t1 = normalize(cross(e, vec3(0.31, 0.9, 0.2))), t2 = cross(e, t1); float k = 0.012; vec4 su = textureLod(uSurf, e, 0.0), l = textureLod(uLife, e, 0.0);
    float gx = (textureLod(uLow, e + t1 * k, 0.0).r - textureLod(uLow, e - t1 * k, 0.0).r) / (2.0 * k * ${R}.0), gy = (textureLod(uLow, e + t2 * k, 0.0).r - textureLod(uLow, e - t2 * k, 0.0).r) / (2.0 * k * ${R}.0);
    vec3 n = normalize(e - t1 * gx - t2 * gy); float fl = dot(n, e), mu = dot(e, uSun); vec3 a = mix(groundColor(e, su, l), vec3(0.17, 0.155, 0.138), smoothstep(0.80, 0.68, fl)); a = mix(a, vec3(0.035, 0.055, 0.018), l.r * 0.8); a = mix(a, vec3(0.80), groundSnow(e, su.r, fl)); a = mix(a, vec3(0.42, 0.33, 0.21), smoothstep(2.3, 1.2, su.r));
    vec3 c = a * (lit_sunE(max(su.r, 0.0), mu) * max(dot(n, uSun), 0.0) * lit_far(textureLod(uFar, e, 0.0), su.r + 0.3) * lit_cloud(hit, uSun) + mix(skyS * 0.6, skyU, 0.5 + 0.5 * fl) + uMoonE * max(dot(n, uMoon), 0.0) + 0.004);
    return mix(mix(applyAir(c, hit), s.rgb, s.a), near.rgb, near.a);
  }
  float b = dot(p, rd), R2 = uShellW.x + uShellW.y * 0.30, c = r0 * r0 - R2 * R2, q = b * b - c; vec4 s = q > 0.0 ? seen(p + rd * (sqrt(q) - b), true) : vec4(0.0);
  return mix(mix(far, s.rgb, s.a), near.rgb, near.a);
}
void main() {
  float r = length(vP); vec3 d = vP / r, toCam = uCam - vP; float dist = length(toCam); vec3 V = toCam / dist;
  vec4 s = texture(uSurf, d); float depth = max(vLevel - s.r, 0.0), mu = dot(d, uSun), ns = lit_noise(), sea = smoothstep(1.4, 0.5, abs(vLevel));
  vec3 t1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))), t2 = cross(d, t1); float e = uTexel * 1.5;
  // the simulated surface tilts the small waves
  vec4 a = textureLod(uSurf, d + t1 * e, 0.0), b = textureLod(uSurf, d - t1 * e, 0.0), c0 = textureLod(uSurf, d + t2 * e, 0.0), c1 = textureLod(uSurf, d - t2 * e, 0.0);
  float wetAll = step(0.05, min(min(a.g, b.g), min(c0.g, c1.g)));
  vec3 big = (t1 * (a.r + a.g - b.r - b.g) + t2 * (c0.r + c0.g - c1.r - c1.g)) / (2.0 * e * ${R}.0) * wetAll, bedG = (t1 * (a.r - b.r) + t2 * (c0.r - c1.r)) / (2.0 * e * ${R}.0);
  float bend = ((a.r + a.g + b.r + b.g + c0.r + c0.g + c1.r + c1.g) * 0.25 - s.r - s.g) * wetAll, churn = smoothstep(0.10, 0.65, bend) * 1.15 + smoothstep(0.18, 0.90, -bend) * 0.55; // white water where a wall of it stands on the flat, and along its crest
  float foot = dist / uFocal / max(abs(dot(V, d)), 0.12), lod = log2(max(foot * 256.0 / 46.3, 1.0));
  vec3 str = vec3(smoothstep(0.2, 3.5, depth), smoothstep(0.03, 1.2, depth), smoothstep(0.0, 0.5, depth)) * mix(vec3(0.16, 0.30, 0.50), vec3(1.0, 0.95, 0.85), sea);
  vec4 wv = waveAt(vP, d, str, lod); vec2 br = breaker(vP, depth, uTime) * sea * smoothstep(420.0, 120.0, dist);
  vec3 slope = wv.xyz + big - normalize(bedG + 1e-5) * br.x * 0.38 * smoothstep(0.1, 0.5, depth), n = normalize(d - slope);
  bool under = uUnder > 0.5; if (under) n = -n; float rough = clamp(0.040 + 0.045 * lod, 0.045, 0.32);
  vec2 uv = gl_FragCoord.xy * uScr.zw; float zw = viewZ(gl_FragCoord.z), zs = viewZ(texture(uSceneD, uv).r), k = dist / max(zw, 1e-3); vec3 tilt = slope - d * dot(slope, d);
  vec3 dim = lit_gloom(d), sunE = lit_sunE(max(r - RG, 0.0), mu) * lit_far(texture(uFar, d), r - RG + 0.2) * lit_cloud(vP, uSun) * (0.35 + 0.65 * dim), skyU = lit_under(lit_sky(r - RG, mu, 0.0), dim), skyS = lit_under(lit_sky(r - RG, mu, 1.0), dim), light = sunE * max(mu, 0.0) + skyU + uMoonE * max(dot(d, uMoon), 0.0);
  vec2 off = vec2(-dot(tilt, uRight), -dot(tilt, uUp)) * (under ? 0.30 : 0.16 * clamp((zs - zw) * 0.6, 0.0, 1.0)) / (1.0 + dist * 0.03); float zr = viewZ(texture(uSceneD, uv + off).r); if (zr < zw) { off = vec2(0.0); zr = zs; }
  vec3 bed = texture(uSceneC, uv + off).rgb, c; vec3 rd = reflect(-V, n);
  if (under) { // from below: a bright window straight up, a mirror of the deep around it
    float ci = max(dot(n, V), 0.0), k2 = 1.0 - 1.77 * (1.0 - ci * ci), F = k2 <= 0.0 ? 1.0 : 0.02 + 0.98 * pow(1.0 - sqrt(k2), 5.0); vec3 deep = light * vec3(0.012, 0.075, 0.088);
    vec3 th = normalize(-V * 1.33 + n * (1.33 * ci - sqrt(max(k2, 0.0)))); vec3 out1 = mix(bed, skyAt(th) + sunE * 30.0 * smoothstep(0.985, 0.999, dot(th, uSun)), 0.5); c = mix(out1, deep, F); o = vec4(c, 0.7); return;
  }
  float path = max(zr - zw, 0.0) * k; path = mix(path, depth * 2.0, uSpace); path = min(path, 60.0);
  // rain on dry land: a film, not a pond. It gathers into puddles on the flat and only shines on the slopes
  float land = smoothstep(0.7, 1.6, vLevel), thin = 1.0 - smoothstep(0.04, 0.13, depth), body1 = 1.0 - land * thin * max(smoothstep(0.10, 0.34, length(bedG)), 1.0 - smoothstep(0.010, 0.050, depth - 0.050 * (shoreNoise(vP * 0.55) * 0.65 + shoreNoise(vP * 1.9) * 0.35))); path = mix(depth, path, body1);
  // the sea is blue; mountain lakes are steel green, ponds in the woods brown-green, desert pools milky turquoise; a fresh crater holds mud that clears as the ash goes
  vec4 lw = textureLod(uLow, d, 3.6); float fresh = smoothstep(0.8, 1.8, vLevel), dry = smoothstep(0.80, 0.93, dot(d, vec3(-0.92, 0.0, -0.37))), mud = max(smoothstep(0.08, 0.42, lw.a), smoothstep(0.05, 0.5, s.b)) * smoothstep(-0.5, 0.6, vLevel + lw.a), wood = smoothstep(0.10, 0.45, lw.b);
  vec3 ex = mix(vec3(0.46, 0.098, 0.068), mix(mix(vec3(0.42, 0.135, 0.165), vec3(0.62, 0.30, 0.52), wood), vec3(0.50, 0.10, 0.085), dry), fresh), sh = mix(vec3(0.012, 0.066, 0.070), mix(mix(vec3(0.010, 0.050, 0.043), vec3(0.026, 0.044, 0.018), wood), vec3(0.030, 0.098, 0.092), dry), fresh), dp = mix(vec3(0.0032, 0.021, 0.038), mix(vec3(0.0030, 0.019, 0.022), vec3(0.006, 0.016, 0.008), wood), fresh);
  ex = mix(ex, vec3(1.0, 1.5, 2.6), mud); sh = mix(sh, vec3(0.112, 0.074, 0.038), mud); dp = mix(dp, vec3(0.074, 0.047, 0.023), mud);
  vec3 absorb = exp(-path * ex), body = light * mix(sh, dp, smoothstep(1.0, 14.0, path));
  absorb = mix(vec3(1.0), absorb, body1); vec3 keep = absorb; // share of the bed's own picture, which already has the air in it
  c = bed * absorb + body * (1.0 - exp(-path * mix(vec3(0.22, 0.20, 0.17), vec3(1.1), mud))) * body1;
  // light through the crests
  float crest = clamp(wv.w * 2.2 * sea + 0.22 + br.x * 0.9, 0.0, 1.2) * smoothstep(0.2, 2.0, depth); c += sunE * vec3(0.008, 0.070, 0.055) * crest * pow(clamp(dot(-V, uSun) * 0.5 + 0.5, 0.0, 1.0), 4.0) * 1.6;
  // sky, hills and clouds in the mirror
  rd = normalize(rd + d * max(0.0, 0.03 - dot(rd, d))); float nv = clamp(dot(n, V), 0.0, 1.0), F = (0.02 + 0.98 * pow(1.0 - nv, 5.0)) / (1.0 + 2.5 * rough) * mix(0.06, 1.0, body1);
  vec3 sky = F > 0.012 && uSpace < 0.99 ? mirror(vP, normalize(mix(rd, reflect(-V, normalize(d - slope * 0.35)), 0.35)), d, skyU, skyS, ns) : mix(skyS, skyU, clamp(dot(rd, d), 0.0, 1.0)); c = mix(c, sky, F); keep *= 1.0 - F;
  vec3 h = normalize(V + uSun); float a2 = max(rough * rough * rough * rough, 2e-5); c += sunE * 3.14159 * min(lit_ggx(max(dot(n, h), 0.0), a2), 3e3) * (0.02 + 0.98 * pow(1.0 - max(dot(V, h), 0.0), 5.0)) * 0.25 * smoothstep(0.0, 0.1, mu);
  vec3 hm = normalize(V + uMoon); c += uMoonE * 3.0 * min(lit_ggx(max(dot(n, hm), 0.0), max(a2, 1e-4)), 1e3) * (0.02 + 0.98 * pow(1.0 - max(dot(V, hm), 0.0), 5.0)) * 0.25;
  for (int i = 0; i < ${MAX_LIGHTS}; i++) { if (float(i) >= uLitA.w) break; vec3 L = uLP[i].xyz - vP; float x2 = dot(L, L) / (uLP[i].w * uLP[i].w); if (x2 < 1.0) c += uLC[i].rgb * (1.0 - x2) * (1.0 - x2) / (1.0 + 14.0 * x2) * min(lit_ggx(max(dot(n, normalize(V + normalize(L))), 0.0), 0.002), 60.0) * 0.03; }
  // foam lace: breakers and their wake, the lip of the beach, whatever the simulation stirs up
  vec2 q; vec3 es, et; faceLoc(d, vec3(0.0), q, es, et); vec3 px = dFdx(vP), py = dFdy(vP); vec2 dx = vec2(dot(px, es), dot(px, et)), dy = vec2(dot(py, es), dot(py, et)), flow = vec2(dot(tilt, es), dot(tilt, et)) * 0.5;
  float lip = smoothstep(0.13, 0.03, depth + 0.03 * sin(uTime * 0.9 + shoreNoise(vP * 0.3) * 9.0)) * smoothstep(0.0, 0.035, depth), cap = smoothstep(0.17, 0.30, wv.w) * 0.45 * sea * smoothstep(2.0, 6.0, depth) * smoothstep(210.0, 60.0, dist), amt = br.y + lip * mix(0.30, 0.75, sea) + cap + churn + 0.80 * (1.0 - exp(-s.a * 1.5)); amt *= mix(1.0, 0.6, uSpace) * mix(0.35, 1.0, body1); // churned water keeps dark gaps, however wild it gets
  if (amt > 0.02) { // lace that tears into rafts and strings; below it the water turns milky with air
    vec4 b1 = matA(8, q * 1.45 + flow, dx * 1.45, dy * 1.45); float l2 = matA(8, q.yx * 0.37 + flow + uTime * 0.02, dx.yx * 0.37, dy.yx * 0.37).a, fe = faceEdge(d);
    if (fe < 4.0) { // the pattern turns at a cube edge: the laces of both faces fade into each other
      vec3 ad = abs(d); vec2 q2; vec3 e1, e2; faceLoc(d, ad.x >= ad.y && ad.x >= ad.z ? vec3(-0.05, 0.0, 0.0) : ad.y >= ad.z ? vec3(0.0, -0.05, 0.0) : vec3(0.0, 0.0, -0.05), q2, e1, e2);
      vec2 dx2 = vec2(dot(px, e1), dot(px, e2)), dy2 = vec2(dot(py, e1), dot(py, e2)), fl2 = vec2(dot(tilt, e1), dot(tilt, e2)) * 0.5; float w2 = 0.5 * smoothstep(4.0, 0.0, fe);
      b1 = mix(b1, matA(8, q2 * 1.45 + fl2, dx2 * 1.45, dy2 * 1.45), w2); l2 = mix(l2, matA(8, q2.yx * 0.37 + fl2 + uTime * 0.02, dx2.yx * 0.37, dy2.yx * 0.37).a, w2);
    }
    float torn = shoreNoise(vP * 0.50 + vec3(0.0, uTime * 0.06, 0.0)) * 0.6 + shoreNoise(vP * 1.7 - vec3(uTime * 0.10, 0.0, 0.0)) * 0.4, a1 = amt * mix(0.35, 1.45, torn);
    float f = smoothstep(1.0 - a1, 1.26 - a1 * 0.50, b1.a * 0.52 + l2 * 0.48) * min(a1 * 1.4, 1.0) * (0.72 + 0.28 * b1.r); vec3 white = vec3(0.84, 0.87, 0.89) * (light * 0.90 + 0.002);
    float milk = 0.30 * min(amt, 1.0) * smoothstep(0.0, 0.4, depth); f = clamp(f, 0.0, 0.92); c = mix(c, white * vec3(0.55, 0.80, 0.80), milk); c = mix(c, white, f); keep *= (1.0 - milk) * (1.0 - f);
  }
  o = vec4(max(applyAir(c - bed * keep, vP) + (bed - applyAir(vec3(0.0), vP)) * keep, vec3(0.0)), 0.82);
}`, 'water');
    this.pFog = new Prog(gl, FULLSCREEN_VS, `#version 300 es
precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D uSceneC, uSceneD; uniform vec2 uZ, uTan; uniform vec3 uFwd, uRight, uUp; uniform float uLevel; ${LIT_GLSL} ${CAUSTIC_GLSL}
void main() {
  vec2 q = vUv * 2.0 - 1.0; vec3 dir = uFwd + uRight * q.x * uTan.x + uUp * q.y * uTan.y; float len = length(dir), z = texture(uSceneD, vUv).r; vec3 rd = dir / len; float t = 2.0 * uZ.x * uZ.y / (uZ.y + uZ.x - (2.0 * z - 1.0) * (uZ.y - uZ.x)) * len;
  float r0 = length(uCam), R2 = ${R}.0 + uLevel, b = dot(uCam, rd), c0 = r0 * r0 - R2 * R2, top = b * b - c0 > 0.0 ? -b + sqrt(b * b - c0) : 1e6; t = min(t, max(top, 0.05)); // the ray leaves the water at the surface
  vec3 up = uCam / r0; float mu = max(dot(up, uSun), 0.02); vec3 sunE = lit_sunE(1.0, dot(up, uSun)) * lit_cloud(uCam, uSun) * lit_far(textureLod(uFar, up, 0.0), uLevel + 0.2), sky = lit_sky(1.0, dot(up, uSun), 0.0);
  const vec3 A = vec3(0.34, 0.078, 0.056), Sc = vec3(0.007, 0.021, 0.027); vec3 col = texture(uSceneC, vUv).rgb * exp(-A * 0.72 * t), L = vec3(0.0), T = vec3(1.0); float n = 14.0, far = min(t, 34.0), dt = far / n, j = lit_noise();
  float ph = 0.35 + 1.9 * pow(max(dot(rd, uSun), 0.0), 5.0);
  for (int i = 0; i < 14; i++) { float s = (float(i) + j) * dt; vec3 p = uCam + rd * s; float dep = max(R2 - length(p), 0.0); vec3 e = p + uSun * (dep / mu); float k = caustic(e * 0.55, up, uTime * 0.8); L += T * Sc * (sunE * exp(-A * dep / mu) * ph * (0.25 + 1.5 * k * k) + sky * exp(-A * dep) * 0.9 + uMoonE * 0.5) * dt; T *= exp(-A * dt); }
  L += T * Sc / A * (sunE * 0.18 + sky * 0.6) * exp(-A * max(R2 - r0, 0.0)) * smoothstep(20.0, 34.0, t);
  o = vec4(col + L * 1.15, 0.85);
}`, 'water.murk');
  }

  /** The water itself, once the camera is in it: colour lost with distance, shafts of sun. Reads the finished scene, writes all of it. */
  murk(f: Frame, v: View, level: number, sceneC: WebGLTexture, sceneD: WebGLTexture, bind: (p: Prog) => void): void {
    const p = this.pFog; p.use(); bind(p);
    p.tex('uSceneC', 1, sceneC).tex('uSceneD', 2, sceneD).f('uZ', f.cam.near, f.cam.far).v3('uFwd', v.fwd).v3('uRight', v.right).v3('uUp', v.up).f('uTan', v.tanX, v.tanY).f('uLevel', level);
    this.tri.draw();
  }

  /** high = 1 from space, where no single wave can be told apart. */
  animate(f: Frame, high: number): void {
    const gl = this.gl, p = this.pWave.use().f('uTime', f.time);
    for (let i = 0; i < 3; i++) {
      // a weak card: the long slow waves take turns, from space all three do
      if (f.lean && f.index > 3 && (high >= 1 ? f.index % 3 !== i : i < 2 && (f.index & 1) !== i)) continue;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb[i]); gl.viewport(0, 0, N, N);
      (p as Prog).f('uTile', TILE[i]);
      this.pWave.v4s('uK[0]', this.k.subarray(i * WAVES * 4, (i + 1) * WAVES * 4));
      this.tri.draw();
    }
    if (f.lean && high >= 1 && f.index > 3 && f.index % 3) return;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.wave); gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  }

  draw(f: Frame, v: View, mesh: Patches, air: Atmosphere, mat: Materials, low: WebGLTexture, sceneC: WebGLTexture, sceneD: WebGLTexture, hist: WebGLTexture, shell: [number, number], under: boolean, bind: (p: Prog) => void): void {
    const p = this.p; p.use(); bind(p); air.bindSky(p, v);
    p.m4('uVP', v.vp).f('uTexel', 2 / f.sim.state.size).tex('uWave', 0, this.wave, this.gl.TEXTURE_2D_ARRAY).tex('uSceneC', 1, sceneC).tex('uSceneD', 2, sceneD);
    p.tex('uSkyR', 3, air.skyR).tex('uSkyM', 4, air.skyM).f('uScr', f.width, f.height, 1 / f.width, 1 / f.height).v3('uFwd', v.fwd).f('uZ', f.cam.near, f.cam.far);
    mat.bind(p, 5, 6); p.tex('uLow', 7, low, this.gl.TEXTURE_CUBE_MAP).tex('uHist', 15, hist).v3('uRight', v.right).v3('uUp', v.up).m4('uVPn', f.viewProj).m4('uPrev', v.prevVp).f('uShellW', shell[0], shell[1]).f('uUnder', under ? 1 : 0);
    p.f('uSpace', Math.min(1, Math.max(0, (v.alt - 60) / 160))).f('uFocal', f.height / (2 * v.tanY));
    mesh.draw(p);
  }
}
