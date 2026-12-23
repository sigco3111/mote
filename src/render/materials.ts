/**
 * Ground materials, painted by code once at start: two tiling texture arrays.
 *   A  rgb = square root of albedo (turf: tint factor, mean 0.5), a = height
 *   N  rg = slope, b = roughness, a = cavity
 * Layers: 0 turf 1 soil 2 burnt ground 3 scree 4 sand 5 snow 6 lava crust 7 forest canopy 8 foam lace. Bare rock is solid: see rock.ts
 */
import { Fullscreen, FULLSCREEN_VS, whenReady, type GL } from '../gl/gl';
import { makeTex, Prog } from './glx';
import { card } from '../perf/card';

const size = (): number => (card.phone ? 512 : 1024), LAYERS = 9;
/** Metres per tile and height range in metres, per layer. */
export const TILE_M = [2.8, 2.7, 3.3, 3.6, 4.4, 6.0, 5.2, 27.0, 3.7];
const DEPTH_M = [0.034, 0.07, 0.09, 0.17, 0.035, 0.15, 0.30, 2.6, 0.05];

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray; in vec2 vUv; uniform int uOne, uLayer;
uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 rnd(ivec2 p, ivec2 per, int s) { p = ((p % per) + per) % per; return vec3(pcg(uvec3(uint(p.x), uint(p.y), uint(s))) >> 8u) / 16777216.0; }
/** Periodic value noise 0..1; p runs over 0..per. */
float vn(vec2 p, ivec2 per, int s) { vec2 fl = floor(p), f = p - fl; f = f * f * (3.0 - 2.0 * f); ivec2 i = ivec2(fl); return mix(mix(rnd(i, per, s).x, rnd(i + ivec2(1, 0), per, s).x, f.x), mix(rnd(i + ivec2(0, 1), per, s).x, rnd(i + ivec2(1, 1), per, s).x, f.x), f.y); }
float fbm(vec2 u, ivec2 per, int oct, int s) { float a = 0.5, v = 0.0, w = 0.0; for (int i = 0; i < oct * uOne; i++) { v += a * vn(u * vec2(per), per, s + i); w += a; per *= 2; a *= 0.55; } return v / w; }
float rid(vec2 u, ivec2 per, int oct, int s) { float a = 0.5, v = 0.0, w = 0.0; for (int i = 0; i < oct * uOne; i++) { float n = 1.0 - abs(vn(u * vec2(per), per, s + i) * 2.0 - 1.0); v += a * n * n; w += a; per *= 2; a *= 0.52; } return v / w; }
/** Periodic cells: x = nearest distance, y = second nearest, zw = random of the nearest cell. */
vec4 cell(vec2 u, ivec2 per, int s) {
  vec2 p = u * vec2(per), fl = floor(p), f = p - fl; vec4 r = vec4(9.0);
  for (int i = 0; i < 9 * uOne; i++) { ivec2 o = ivec2(i % 3, i / 3) - 1; vec3 h = rnd(ivec2(fl) + o, per, s); vec2 e = vec2(o) + 0.12 + 0.76 * h.xy - f; float d = dot(e, e); if (d < r.x) { r.y = r.x; r.x = d; r.zw = vec2(h.z, fract(h.x * 7.13 + h.y * 3.7)); } else r.y = min(r.y, d); }
  r.xy = sqrt(r.xy); return r;
}
/** Broken rock: every cell is a tilted plane. x = height, y = distance to the crack, z = random of the cell. */
vec3 facet(vec2 u, ivec2 per, int s, float tilt) {
  vec2 p = u * vec2(per), fl = floor(p), f = p - fl, at = vec2(0.0); float d1 = 9.0, d2 = 9.0; vec3 id = vec3(0.5);
  for (int i = 0; i < 9 * uOne; i++) { ivec2 o = ivec2(i % 3, i / 3) - 1; vec3 h = rnd(ivec2(fl) + o, per, s); vec2 e = vec2(o) + 0.10 + 0.80 * h.xy - f; float d = dot(e, e); if (d < d1) { d2 = d1; d1 = d; at = e; id = rnd(ivec2(fl) + o, per, s + 101); } else d2 = min(d2, d); }
  return vec3(0.5 + dot(at, id.xy * 2.0 - 1.0) * tilt + (id.z - 0.5) * 0.55, sqrt(d2) - sqrt(d1), id.z);
}
`;

/** One small program per layer: together they took seven seconds to compile, apart they are built side by side. u = place on the tile; sets c and h. */
const PAINT: string[] = [
  // 0 turf: overlapping blades in many directions, gaps, clover
  `float top = 0.0, tone = 0.0;
    for (int i = 0; i < 9 * uOne; i++) {
      ivec2 k = i == 0 ? ivec2(1, 0) : i == 1 ? ivec2(1, 1) : i == 2 ? ivec2(2, 1) : i == 3 ? ivec2(1, 2) : i == 4 ? ivec2(1, -1) : i == 5 ? ivec2(2, -1) : i == 6 ? ivec2(1, -2) : i == 7 ? ivec2(0, 1) : ivec2(3, 2);
      vec2 v = vec2(float(k.x) * u.x - float(k.y) * u.y, float(k.y) * u.x + float(k.x) * u.y); float len = length(vec2(k));
      ivec2 per = ivec2(int(250.0 / len), int(24.0 / len) + 3); vec2 q = v * vec2(per); q.x += 1.3 * vn(v * vec2(24.0), ivec2(24), 60 + i);
      float n = vn(q, per, 70 + i), e = pow(n, 3.0) * (0.75 + 0.25 * vn(v * 30.0, ivec2(30), 90 + i)); if (e > top) { top = e; tone = float(i % 3) * 0.5; }
    }
    float cl = fbm(u, ivec2(9), 4, 5); h = clamp(top * 0.9 + cl * 0.35 - 0.1, 0.0, 1.0);
    c = mix(vec3(0.20, 0.17, 0.13), mix(vec3(0.50, 0.56, 0.44), vec3(0.62, 0.60, 0.48), tone), smoothstep(0.12, 0.62, h)) * (0.78 + 0.45 * cl);`,
  // 1 soil: crumbs and clods, a few half-buried stones in loose groups
  `vec2 w = 0.03 * (vec2(fbm(u, ivec2(17), 3, 3), fbm(u, ivec2(17), 3, 4)) - 0.5); vec3 a = facet(u + w, ivec2(19), 8, 0.9), b = facet(u + w, ivec2(47), 9, 0.8); vec4 ca = cell(u + w, ivec2(19), 8), cb = cell(u + w * 0.5, ivec2(47), 9); float n = fbm(u, ivec2(7), 6, 21), crumb = rid(u, ivec2(38), 4, 23), group = smoothstep(0.50, 0.66, fbm(u, ivec2(4), 3, 25));
    float p1 = smoothstep(0.46, 0.30, ca.x) * step(1.0 - 0.42 * group, ca.z), p2 = smoothstep(0.46, 0.26, cb.x) * step(1.0 - 0.12 - 0.40 * group, cb.z); h = 0.16 + 0.42 * n + 0.20 * crumb; h = mix(h, 0.52 + 0.34 * (a.x - 0.3), p1); h = max(h, mix(h, 0.46 + 0.20 * b.x, p2));
    c = mix(vec3(0.098, 0.066, 0.041), vec3(0.205, 0.150, 0.098), n * 0.8 + crumb * 0.35); c = mix(c, vec3(0.215, 0.200, 0.178) * (0.55 + 0.7 * a.z), p1); c = mix(c, vec3(0.205, 0.182, 0.150) * (0.55 + 0.7 * b.z), p2 * 0.85);`,
  // 2 burnt ground: charred clods and cinders, ash blown into the hollows, baked cracks here and there
  `vec2 w = 0.05 * (vec2(fbm(u, ivec2(5), 5, 131), fbm(u, ivec2(5), 5, 132)) - 0.5); vec4 a = cell(u + w, ivec2(7), 133), k = cell(u + w * 0.5, ivec2(27), 134), g = cell(u, ivec2(64), 138); float n = fbm(u, ivec2(6), 7, 136), cin = rid(u, ivec2(37), 5, 137), open = smoothstep(0.50, 0.64, fbm(u, ivec2(3), 3, 135)), e = mix(1.0, smoothstep(0.0, 0.05, a.y - a.x), open);
    float clod = sqrt(max(0.0, 1.0 - k.x * k.x * 3.4)) * step(0.52, k.z) * (0.30 + 0.70 * k.w), grit = sqrt(max(0.0, 1.0 - g.x * g.x * 3.6)) * step(0.40, g.z); h = 0.10 + 0.42 * n + 0.30 * clod + 0.13 * grit + 0.14 * cin - 0.15 * (1.0 - e);
    c = mix(vec3(0.017, 0.015, 0.014), vec3(0.056, 0.048, 0.042), clamp(n * 0.7 + 0.5 * cin - 0.1, 0.0, 1.0)); c = mix(c, vec3(0.082, 0.074, 0.067) * (0.55 + 0.9 * k.z * k.w), min(clod * 1.3, 1.0) * 0.7); c = mix(c, vec3(0.150, 0.142, 0.133), 0.65 * smoothstep(0.50, 0.30, h) * smoothstep(0.46, 0.60, fbm(u, ivec2(4), 4, 139))); c *= mix(0.40, 1.0, e);`,
  // 3 scree
  `vec2 q = u + 0.012 * vec2(fbm(u, ivec2(20), 3, 11), fbm(u, ivec2(20), 3, 12)); vec4 a = cell(q, ivec2(13), 14), b = cell(q, ivec2(31), 15), d = cell(q, ivec2(70), 16);
    float A = (1.0 - smoothstep(0.0, 0.60, a.x)) * step(0.35, a.z) * (0.6 + 0.5 * a.w) * smoothstep(0.0, 0.10, a.y - a.x), B = (1.0 - smoothstep(0.0, 0.62, b.x)) * (0.45 + 0.3 * b.w) * smoothstep(0.0, 0.12, b.y - b.x), D = (1.0 - smoothstep(0.0, 0.7, d.x)) * 0.25;
    h = max(max(A, B), D); float id = h == A ? a.w : h == B ? b.w : d.w; h = clamp(h * 0.95 + 0.12 * rid(u, ivec2(24), 4, 17), 0.0, 1.0);
    c = mix(vec3(0.10, 0.090, 0.080), mix(vec3(0.165, 0.150, 0.134), vec3(0.285, 0.262, 0.230), id), smoothstep(0.05, 0.35, h)) * (0.8 + 0.3 * vn(u * 200.0, ivec2(200), 18));`,
  // 4 wind-rippled sand
  `float w = fbm(u, ivec2(4), 5, 23), ph = u.y * 19.0 + 3.2 * w + 0.8 * vn(u * vec2(9.0), ivec2(9), 25), s = fract(ph), rip = s < 0.68 ? s / 0.68 : (1.0 - s) / 0.32; rip = smoothstep(0.0, 1.0, rip);
    float gr = vn(u * 340.0, ivec2(340), 27); h = 0.28 + 0.40 * rip * smoothstep(0.38, 0.66, fbm(u, ivec2(3), 4, 29)) + 0.22 * w + 0.05 * gr;
    c = mix(vec3(0.42, 0.325, 0.205), vec3(0.60, 0.49, 0.33), 0.35 * w + 0.4 * rip * 0.6 + 0.35 * gr); c = mix(c, vec3(0.20, 0.16, 0.12), step(0.985, rnd(ivec2(u * 512.0), ivec2(512), 28).x) * 0.7);`,
  // 5 snow carved by the wind: ridges that lean over their sharp lee side, scoured ground between them; x runs across the wind
  `float w = fbm(u, ivec2(4, 3), 5, 33), field = smoothstep(0.36, 0.62, fbm(u, ivec2(3, 2), 3, 37)); vec2 q = u + vec2(0.030, 0.10) * (w - 0.5); float a = rid(q, ivec2(11, 3), 4, 35), b = rid(q + vec2(0.034 * a, 0.0), ivec2(11, 3), 4, 35), fine = rid(q + vec2(0.012 * b, 0.0), ivec2(47, 11), 3, 36);
    h = 0.14 + 0.26 * w + 0.52 * b * mix(0.30, 1.0, field) + 0.10 * fine * (1.0 - 0.6 * field) + 0.03 * vn(u * 300.0, ivec2(300), 38); c = vec3(0.885, 0.890, 0.905) * (0.86 + 0.16 * smoothstep(0.15, 0.75, h));`,
  // 6 lava crust: plates that drifted apart and froze, wrinkled like cloth; a = 0 where the melt lies open
  `vec2 w = vec2(fbm(u, ivec2(4), 5, 43), fbm(u, ivec2(4), 5, 44)) - 0.5, q = u + 0.075 * w; vec4 a = cell(q, ivec2(5), 45), b = cell(q + 0.02 * w, ivec2(14), 46); float gap = 0.05 + 0.13 * a.z, e = smoothstep(gap * 0.35, gap + 0.16, a.y - a.x), e2 = smoothstep(0.0, 0.10 + 0.10 * b.w, b.y - b.x);
    float rope = 1.0 - abs(2.0 * fract((u.x * 3.0 + u.y * 5.0) * 4.0 + 5.0 * w.x + 3.2 * w.y + a.w * 7.0) - 1.0), n = rid(u + 0.03 * w, ivec2(21), 5, 47); float dome = 1.0 - smoothstep(0.0, 0.75, a.x);
    h = e * (0.40 + 0.20 * dome + 0.13 * rope * (0.4 + 0.6 * a.w) + 0.15 * n) * mix(0.55, 1.0, max(e2, smoothstep(0.35, 0.75, a.w))); c = mix(vec3(0.017, 0.015, 0.015), vec3(0.066, 0.058, 0.055), n * 0.6 + 0.4 * rope * a.w);`,
  // 7 forest from above: crowns
  `vec2 q = u + 0.010 * vec2(vn(u * 40.0, ivec2(40), 1), vn(u * 40.0, ivec2(40), 2)); vec4 a = cell(q, ivec2(8), 55), b = cell(q + 0.31, ivec2(11), 56); float A = sqrt(max(0.0, 1.0 - a.x * a.x * 2.1)) * (0.65 + 0.35 * a.z), B = sqrt(max(0.0, 1.0 - b.x * b.x * 2.4)) * (0.42 + 0.35 * b.z);
    h = max(A, B); float id = A > B ? a.w : b.w, leaf = fbm(u, ivec2(60), 4, 57); h = clamp(h * (0.78 + 0.34 * leaf), 0.0, 1.0);
    c = mix(vec3(0.012, 0.022, 0.008), mix(vec3(0.034, 0.066, 0.018), vec3(0.082, 0.112, 0.030), id), smoothstep(0.12, 0.75, h)) * (0.65 + 0.7 * leaf);`,
  // 8 foam: a = how early this spot turns white, r = bubbles
  `vec2 q = u + 0.045 * (vec2(fbm(u, ivec2(5), 5, 101), fbm(u, ivec2(5), 5, 102)) - 0.5); float v = 0.0, w = 0.0, a = 1.0; ivec2 per = ivec2(7);
    for (int i = 0; i < 4 * uOne; i++) { vec4 k = cell(q, per, 103 + i); v += a * (1.0 - smoothstep(0.0, 0.42, k.y - k.x)); w += a; per *= 2; a *= 0.62; }
    v /= w; h = clamp(v * 1.35 + 0.5 * (fbm(u, ivec2(4), 4, 111) - 0.42), 0.0, 1.0); c = vec3(0.80 + 0.2 * vn(u * 260.0, ivec2(260), 112));`,
];
const paint = (i: number): string => `${HEAD} out vec4 o; void main() { vec2 u = vUv; vec3 c = vec3(0.5); float h = 0.5; ${PAINT[i]} o = vec4(${i === 0 ? 'c' : 'sqrt(clamp(c, 0.0, 1.0))'}, h); }`;

const RELIEF = (): string => `${HEAD} out vec4 o; uniform sampler2DArray uA; uniform float uSlope;
float H(vec2 u, float l) { return textureLod(uA, vec3(u, uLayer), l).a; }
void main() {
  float e = 1.0 / ${size()}.0; vec2 g = vec2(H(vUv + vec2(e, 0), 0.0) - H(vUv - vec2(e, 0), 0.0), H(vUv + vec2(0, e), 0.0) - H(vUv - vec2(0, e), 0.0)) * 0.5 / e * uSlope;
  float h = H(vUv, 0.0), cav = 0.0, w = 0.0;
  for (int i = 0; i < 24 * uOne; i++) { float a = float(i) * 2.39996, r = sqrt(float(i) + 0.5) * 0.0055; cav += max(H(vUv + r * vec2(cos(a), sin(a)), 1.5) - h, 0.0) / (r * 9.0 + 0.10); w += 1.0; }
  float ao = 1.0 / (1.0 + 1.5 * cav / w), ro = uLayer == 0 ? 0.92 : uLayer < 3 ? 0.95 : uLayer == 5 ? 0.62 : uLayer == 6 ? 0.62 - 0.22 * h : 0.89;
  o = vec4(g / (1.0 + length(g)) * 0.5 + 0.5, ro, ao);
}`;

/** Sampling helpers: call after LIT_GLSL. matN unpacks to slope xy, roughness, cavity. */
export const MATERIAL_GLSL = `
precision highp sampler2DArray; uniform sampler2DArray uMatA, uMatN;
const float MT[${LAYERS}] = float[${LAYERS}](${TILE_M.map((x) => x.toFixed(2)).join(',')});
const float MD[${LAYERS}] = float[${LAYERS}](${DEPTH_M.map((x) => x.toFixed(3)).join(',')});
vec4 matA(int l, vec2 q, vec2 dx, vec2 dy) { float k = 1.0 / MT[l]; return textureGrad(uMatA, vec3(q * k, l), dx * k, dy * k); }
vec4 matN(int l, vec2 q, vec2 dx, vec2 dy) { float k = 1.0 / MT[l]; vec4 n = textureGrad(uMatN, vec3(q * k, l), dx * k, dy * k); vec2 g = n.xy * 2.0 - 1.0; g /= max(1.0 - length(g), 0.08); return vec4(g, n.zw); }
`;

export class Materials {
  readonly a: WebGLTexture;
  readonly n: WebGLTexture;
  constructor(private gl: GL, tri: Fullscreen) {
    const S = size(), spec = { target: gl.TEXTURE_2D_ARRAY, format: gl.RGBA8, w: S, d: LAYERS, levels: Math.log2(S) + 1, filter: 'mip' as const, wrap: gl.REPEAT, aniso: 8 };
    this.a = makeTex(gl, spec); this.n = makeTex(gl, spec);
    const fb = gl.createFramebuffer()!, p1 = PAINT.map((_, i) => new Prog(gl, FULLSCREEN_VS, paint(i), `mat.paint${i}`)), p2 = new Prog(gl, FULLSCREEN_VS, RELIEF(), 'mat.relief');
    const run = async (pick: (i: number) => Prog, t: WebGLTexture, each: (i: number) => void): Promise<void> => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, S, S);
      for (let i = 0; i < LAYERS; i++) { gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, i); pick(i).use().i('uOne', 1).i('uLayer', i); each(i); await tri.bake(t === this.a ? 1.1 : 0.3); }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    };
    whenReady(() => run((i) => p1[i], this.a, () => {}));
    whenReady(async () => {
      await run(() => p2, this.n, (i) => { p2.tex('uA', 0, this.a, gl.TEXTURE_2D_ARRAY).f('uSlope', DEPTH_M[i] / TILE_M[i]); });
      gl.deleteFramebuffer(fb); for (const p of [...p1, p2]) gl.deleteProgram(p.prog);
    });
  }
  private taps = 8;
  /** How many times a texture is read along a slanted surface. Eight are almost free on a real card; on a chip that shares the memory of the processor they are what the ground costs most. */
  slant(taps: number): void {
    if (taps === this.taps) return; const gl = this.gl, e = gl.getExtension('EXT_texture_filter_anisotropic'); this.taps = taps; if (!e) return;
    gl.activeTexture(gl.TEXTURE0); for (const t of [this.a, this.n]) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.texParameterf(gl.TEXTURE_2D_ARRAY, e.TEXTURE_MAX_ANISOTROPY_EXT, taps); }
  }
  bind(p: Prog, a = 0, n = 1): void {
    p.tex('uMatA', a, this.a, this.gl.TEXTURE_2D_ARRAY).tex('uMatN', n, this.n, this.gl.TEXTURE_2D_ARRAY);
  }
}
