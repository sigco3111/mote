/**
 * The simulation works on the six cube faces stored as layers of 2D array textures, so that every shader can fetch exact
 * integer cells. This file owns the edge table that glues the faces together (no seams, no lost water) and the metric.
 */
import { CUBE_GLSL, cubeUv } from '../gl/cube';
import type { GL } from '../gl/gl';
import { R } from '../contracts';
import { norm, type Vec3 } from '../math';

/** Unnormalised direction of face coordinates s, t in -1..1 (same convention as cubeDir in gl/cube.ts). */
export function faceDir(f: number, s: number, t: number): Vec3 {
  return f === 0 ? [1, -t, -s] : f === 1 ? [-1, -t, s] : f === 2 ? [s, 1, t] : f === 3 ? [s, -1, -t] : f === 4 ? [s, -t, 1] : [-s, -t, -1];
}
/** Face coordinates of a direction on a given face (gnomonic; w <= 0 means behind the face). */
export function onFace(f: number, d: ArrayLike<number>): [number, number, number] {
  const x = d[0], y = d[1], z = d[2];
  const [s, t, w] = f === 0 ? [-z, -y, x] : f === 1 ? [z, -y, -x] : f === 2 ? [x, z, y] : f === 3 ? [x, -z, -y] : f === 4 ? [x, -y, z] : [-x, -y, -z];
  return [s / w, t / w, w];
}

/** edges: 0 = +i, 1 = -i, 2 = +j, 3 = -j. Entry = neighbour face | its edge that points back << 3 | flipped << 5. */
export const EDGE: number[] = [];
for (let f = 0; f < 6; f++) for (let e = 0; e < 4; e++) {
  const at = (k: number): [number, number, number] => {
    const o = 1.0001, [s, t] = e === 0 ? [o, k] : e === 1 ? [-o, k] : e === 2 ? [k, o] : [k, -o];
    const [nf, u, v] = cubeUv(faceDir(f, s, t));
    return [nf, u * 2 - 1, v * 2 - 1];
  };
  const [nf, s, t] = at(0.5), onS = Math.abs(s) > 0.9;
  const back = onS ? (s > 0 ? 0 : 1) : t > 0 ? 2 : 3;
  EDGE.push(nf | (back << 3) | ((onS ? t : s) < 0 ? 32 : 0));
}

export const GRID_GLSL = `
${CUBE_GLSL}
const int EDGE[24] = int[24](${EDGE.join(',')});
/** Cell (may lie outside along one axis) of face f -> the real cell and face. */
ivec3 cellAt(ivec2 c, int f, int n) {
  if (c.x >= 0 && c.y >= 0 && c.x < n && c.y < n) return ivec3(c, f);
  int e = c.x >= n ? 0 : c.x < 0 ? 1 : c.y >= n ? 2 : 3;
  int o = e == 0 ? c.x - n : e == 1 ? -1 - c.x : e == 2 ? c.y - n : -1 - c.y;
  int k = clamp(e < 2 ? c.y : c.x, 0, n - 1), code = EDGE[f * 4 + e], nf = code & 7, b = (code >> 3) & 3;
  if ((code & 32) != 0) k = n - 1 - k;
  return b == 0 ? ivec3(n - 1 - o, k, nf) : b == 1 ? ivec3(o, k, nf) : b == 2 ? ivec3(k, n - 1 - o, nf) : ivec3(k, o, nf);
}
/** Edge index, seen from the neighbour across edge e, that points back at us. */
int backEdge(ivec2 c, int f, int n, int e) {
  ivec2 q = c + (e == 0 ? ivec2(1, 0) : e == 1 ? ivec2(-1, 0) : e == 2 ? ivec2(0, 1) : ivec2(0, -1));
  if (q.x >= 0 && q.y >= 0 && q.x < n && q.y < n) return e ^ 1;
  return (EDGE[f * 4 + e] >> 3) & 3;
}
const ivec2 STEP[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
vec3 cellDir(ivec3 c, int n) { return cubeDir(c.z, (vec2(c.xy) + 0.5) / float(n)); }
`;

/** Array texture with one framebuffer per layer. */
export class Faces {
  readonly tex: WebGLTexture;
  readonly fbo: WebGLFramebuffer[] = [];
  constructor(private gl: GL, readonly size: number, format: number, filter: number = gl.NEAREST) {
    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, format, size, size, 6);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    for (let i = 0; i < 6; i++) {
      const fb = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.tex, 0, i);
      this.fbo.push(fb);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  bind(face: number): void {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, this.fbo[face]);
    this.gl.viewport(0, 0, this.size, this.size);
  }
}

export interface Rect { face: number; x: number; y: number; w: number; h: number }

/** Cells of every face that a spherical cap (centre direction, radius in metres along the ground) may touch. */
export function capRects(centre: Vec3, metres: number, n: number, pad = 2): Rect[] {
  const a = metres / R, out: Rect[] = [];
  if (a > 1.2) return [0, 1, 2, 3, 4, 5].map((face) => ({ face, x: 0, y: 0, w: n, h: n }));
  const c = norm(centre), t = norm(Math.abs(c[1]) < 0.9 ? [c[2], 0, -c[0]] : [0, -c[2], c[1]]);
  const b: Vec3 = [c[1] * t[2] - c[2] * t[1], c[2] * t[0] - c[0] * t[2], c[0] * t[1] - c[1] * t[0]];
  for (let f = 0; f < 6; f++) {
    let x0 = 9, x1 = -9, y0 = 9, y1 = -9, hits = 0;
    for (const rr of [0, 0.5, 1]) for (let i = 0; i < (rr ? 32 : 1); i++) {
      const w = (i / 32) * Math.PI * 2, sa = Math.sin(a * rr), ca = Math.cos(a * rr), cw = Math.cos(w) * sa, sw = Math.sin(w) * sa;
      const p = onFace(f, [c[0] * ca + t[0] * cw + b[0] * sw, c[1] * ca + t[1] * cw + b[1] * sw, c[2] * ca + t[2] * cw + b[2] * sw]);
      if (p[2] <= 0.15) continue;
      hits++;
      x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
    }
    if (!hits) continue;
    const px = (v: number): number => ((v + 1) / 2) * n;
    const i0 = Math.max(0, Math.floor(px(x0)) - pad), i1 = Math.min(n, Math.ceil(px(x1)) + pad);
    const j0 = Math.max(0, Math.floor(px(y0)) - pad), j1 = Math.min(n, Math.ceil(px(y1)) + pad);
    if (i1 > i0 && j1 > j0) out.push({ face: f, x: i0, y: j0, w: i1 - i0, h: j1 - j0 });
  }
  return out;
}
