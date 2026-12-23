/**
 * Solid stone. A tiling block of bedded, jointed rock is carved once at start into a 3D texture; every cliff, boulder field and crater wall is a
 * cut through that same block at several sizes. Nothing is projected, so nothing is ever stretched, whatever way a wall faces.
 *   rgb = slope of the broken surface (packed), a = how far the stone stands out
 */
import { Fullscreen, FULLSCREEN_VS, turn, whenReady, type GL } from '../gl/gl';
import { makeTex, Prog } from './glx';

const N = 128;

/** p in tiles: xy along the beds, z across them. Returns slope xyz (relief of 4.5 % of a tile) and height 0..1. */
export const ROCK_GLSL = `
uniform sampler3D uRock;
vec4 rockAt(vec3 p, float lod) { vec4 t = textureLod(uRock, p, max(lod, 0.0)); vec3 g = t.rgb * 2.0 - 1.0; return vec4(g / max(1.0 - length(g), 0.12), t.a); }
const mat2 RK1 = mat2(0.80, 0.60, -0.60, 0.80), RK2 = mat2(0.28, 0.96, -0.96, 0.28);
`;

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler3D; in vec2 vUv; uniform int uOne; uniform float uZ; out vec4 o;
uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 rnd(ivec3 p, ivec3 per, int s) { p = ((p % per) + per) % per; return vec3(pcg(uvec3(p + s * 61)) >> 8u) / 16777216.0; }
`;

const CARVE = `${HEAD}
/** Periodic value noise 0..1 on a lattice of per cells. */
float vn(vec3 u, ivec3 per, int s) {
  vec3 p = u * vec3(per), fl = floor(p), f = p - fl; f = f * f * (3.0 - 2.0 * f); float v = 0.0;
  for (int c = 0; c < 8 * uOne; c++) { ivec3 k = ivec3(c & 1, (c >> 1) & 1, c >> 2); vec3 w = mix(1.0 - f, f, vec3(k)); v += rnd(ivec3(fl) + k, per, s).x * w.x * w.y * w.z; }
  return v;
}
/** Stone broken along its beds and across them. n = blocks per tile. x = stands out, y = distance to the nearest joint in tiles. */
vec2 blocks(vec3 u, ivec3 n, int s, float bend) {
  vec3 w = vec3(vn(u, ivec3(4, 4, 3), s + 8), vn(u, ivec3(4, 4, 3), s + 9), vn(u, ivec3(3, 3, 2), s + 7)) - 0.5, w2 = vec3(vn(u, ivec3(13, 13, 11), s + 10), vn(u, ivec3(13, 13, 11), s + 11), vn(u, ivec3(13, 13, 11), s + 12)) - 0.5; u += bend * w + bend * 0.16 * w2;
  float z = u.z * float(n.z), k = floor(z); ivec3 one = ivec3(1, 1, n.z);
  // beds of uneven thickness
  if (z - k < 0.62 * rnd(ivec3(0, 0, int(k)), one, s).x) k -= 1.0;
  float lo = k + 0.62 * rnd(ivec3(0, 0, int(k)), one, s).x, hi = k + 1.0 + 0.62 * rnd(ivec3(0, 0, int(k) + 1), one, s).x; vec3 bed = rnd(ivec3(0, 0, int(k)), one, s + 1);
  // each bed is split by its own joints
  vec2 p = u.xy * vec2(n.xy), fl = floor(p), f = p - fl, at = vec2(0.0); float d1 = 9.0, d2 = 9.0; vec3 id = vec3(0.5);
  for (int i = 0; i < 9 * uOne; i++) { ivec3 c = ivec3(int(fl.x) + i % 3 - 1, int(fl.y) + i / 3 - 1, int(k)); vec3 h = rnd(c, n, s + 2); vec2 e = vec2(i % 3, i / 3) - 1.0 + 0.08 + 0.84 * h.xy - f; float d = max(abs(e.x * 0.9 + e.y * 0.25), abs(e.y * 0.9 - e.x * 0.25)) * 0.65 + length(e) * 0.4; if (d < d1) { d2 = d1; d1 = d; at = e; id = rnd(c, n, s + 3); } else d2 = min(d2, d); }
  float across = (z - lo) / max(hi - lo, 0.05), edge = min((d2 - d1) * 0.5 / float(n.x), min(z - lo, hi - z) / float(n.z));
  float h = 0.5 + (bed.x - 0.5) * 0.42 + (id.x - 0.5) * 0.44 + dot(at, id.yz * 2.0 - 1.0) * 0.30 + (across - 0.5) * (bed.y - 0.35) * 0.26;
  return vec2(h, edge);
}
void main() {
  vec3 u = vec3(vUv, uZ); float a = 0.5, rough = 0.0; ivec3 per = ivec3(7, 7, 10);
  for (int i = 0; i < 5 * uOne; i++) { float n = vn(u, per, 31 + i); rough += a * (1.0 - abs(n * 2.0 - 1.0)); per *= 2; a *= 0.55; } // broken faces: sharp little ridges
  vec2 A = blocks(u, ivec3(4, 4, 7), 41, 0.19), B = blocks(u.yxz + 0.31, ivec3(9, 9, 15), 53, 0.13); float soft = vn(u, ivec3(3), 71), soft2 = vn(u, ivec3(5), 73);
  float h = 0.46 * A.x + 0.26 * mix(0.5, B.x, smoothstep(0.30, 0.55, soft2)) + 0.44 * rough - 0.08;
  h -= (0.05 + 0.20 * smoothstep(0.45, 0.75, soft)) * smoothstep(0.016, 0.0, A.y) + 0.07 * smoothstep(0.05, 0.0, A.y) + 0.06 * smoothstep(0.012, 0.0, B.y) * smoothstep(0.42, 0.66, soft2); // open joints here and there, worn edges everywhere
  o = vec4(clamp(h, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;

const SLOPE = `${HEAD} uniform sampler3D uH;
float H(vec3 u) { return textureLod(uH, u, 0.0).r; }
void main() {
  const float e = 1.0 / ${N}.0; vec3 u = vec3(vUv, uZ), g = vec3(H(u + vec3(e, 0, 0)) - H(u - vec3(e, 0, 0)), H(u + vec3(0, e, 0)) - H(u - vec3(0, e, 0)), H(u + vec3(0, 0, e)) - H(u - vec3(0, 0, e))) * 0.5 / e * 0.045;
  o = vec4(g / (1.0 + length(g)) * 0.5 + 0.5, H(u));
}`;

export class Rock {
  readonly tex: WebGLTexture;
  constructor(gl: GL, tri: Fullscreen) {
    const T3 = gl.TEXTURE_3D;
    this.tex = makeTex(gl, { target: T3, format: gl.RGBA8, w: N, d: N, levels: 7, filter: 'mip', wrap: gl.REPEAT });
    const raw = makeTex(gl, { target: T3, format: gl.R16F, w: N, d: N, filter: 'linear', wrap: gl.REPEAT }), p1 = new Prog(gl, FULLSCREEN_VS, CARVE, 'rock.carve'), p2 = new Prog(gl, FULLSCREEN_VS, SLOPE, 'rock.slope');
    const slices = async (p: Prog, t: WebGLTexture, from: number, to: number): Promise<void> => {
      const fb = gl.createFramebuffer()!; gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, N, N); p.i('uOne', 1);
      for (let i = from; i < to; i++) { gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, i); p.f('uZ', (i + 0.5) / N); tri.draw(); await turn(0.04); }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
    };
    for (let k = 0; k < 2; k++) whenReady(() => slices(p1.use(), raw, (k * N) / 2, ((k + 1) * N) / 2));
    whenReady(async () => {
      await slices(p2.use().tex('uH', 0, raw, T3), this.tex, 0, N); gl.deleteTexture(raw); gl.deleteProgram(p1.prog); gl.deleteProgram(p2.prog);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(T3, this.tex); gl.generateMipmap(T3); gl.bindTexture(T3, null);
    });
  }
}
