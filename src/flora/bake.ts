/** Textures painted by code at start: leaf sprigs (rendered from modelled leaves) and seamless materials (bark, stone, wood, plaster, shingle). */
import { Fullscreen, FULLSCREEN_VS, Target, turn, whenReady, type GL } from '../gl/gl';
import { card } from '../perf/card';
import { add, cross, mad, mul, norm, ortho, type Vec3 } from '../math';
import { Mesh, MeshBuilder, rng, Shader } from './kit';

export interface TexPair { a: WebGLTexture; b: WebGLTexture }

function array(gl: GL, size: number, layers: number, wrap: number): WebGLTexture {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(size)) + 1, gl.RGBA8, size, size, layers);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, wrap); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, wrap);
  const an = gl.getExtension('EXT_texture_filter_anisotropic');
  if (an) gl.texParameterf(gl.TEXTURE_2D_ARRAY, an.TEXTURE_MAX_ANISOTROPY_EXT, 4);
  return t;
}

/** Render `layers` pictures at twice the size, then let the mip chain average them down into two texture arrays. part = 0, 1: which of the two (one program each: a shader with two outputs is compiled a second time by Direct3D while the page waits). */
export function bakeLayers(gl: GL, size: number, layers: number, wrap: number, draw: (layer: number, big: number, part: number) => void, thin = 0): TexPair {
  const big = size * 2, out = { a: array(gl, size, layers, wrap), b: array(gl, size >> thin, layers, wrap) }; // thin: how many times the second one is halved
  let tmp: WebGLTexture[] = [], depth: WebGLRenderbuffer, fb: WebGLFramebuffer[] = [], rd: WebGLFramebuffer;
  whenReady(() => {
    tmp = [0, 1].map(() => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 2 + thin, gl.RGBA8, big, big);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return t;
    });
    depth = gl.createRenderbuffer()!; rd = gl.createFramebuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, big, big);
    fb = tmp.map((t) => { const b = gl.createFramebuffer()!; gl.bindFramebuffer(gl.FRAMEBUFFER, b); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth); return b; });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  });
  // One picture per start-up job, so that the page can breathe in between.
  for (let l = 0; l < layers; l++) whenReady(async () => {
    for (let part = 0; part < 2; part++) {
      gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LEQUAL);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb[part]); gl.viewport(0, 0, big, big);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      draw(l, big, part);
      await turn(1.2);
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rd);
    [out.a, out.b].forEach((dst, i) => {
      gl.bindTexture(gl.TEXTURE_2D, tmp[i]); gl.generateMipmap(gl.TEXTURE_2D);
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tmp[i], 1 + i * thin);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, dst);
      gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, l, 0, 0, size >> (i * thin), size >> (i * thin));
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.disable(gl.DEPTH_TEST);
  });
  whenReady(() => {
    for (const t of [out.a, out.b]) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }
    tmp.forEach((t) => gl.deleteTexture(t)); gl.deleteRenderbuffer(depth); fb.forEach((b) => gl.deleteFramebuffer(b)); gl.deleteFramebuffer(rd);
  });
  return out;
}

// ---- Sprigs ---------------------------------------------------------------------------------------------------------------------------------

/** Card space: x -1..1 across, y 0..2 from the twig's foot to its tip, z towards the viewer. */
/** One leaf: a folded, drooping blade of 5 x 3 vertices. shape(t) = half width over length. uv: x across, y along. */
function leaf(m: MeshBuilder, foot: Vec3, dir: Vec3, face: Vec3, len: number, shape: (t: number) => number, fold: number, droop: number, tint: number, rows = 6): void {
  const d = norm(dir), side = norm(cross(d, face)), up = cross(side, d), base = m.count;
  m.A = [tint, 1, 0, 0];
  for (let i = 0; i <= rows; i++) {
    const t = i / rows, w = shape(t) * len, a = droop * t, c = mad(mad(foot, d, len * t * (1 - 0.18 * a * a)), up, -len * t * t * droop * 0.5);
    const n = norm(mad(up, d, a));
    for (let k = -1; k <= 1; k++) m.vert(mad(mad(c, side, k * w), n, Math.abs(k) * w * fold), norm(mad(n, side, -k * fold)), k * 0.5 + 0.5, t);
  }
  for (let i = 0; i < rows; i++) for (let k = 0; k < 2; k++) { const v = base + i * 3 + k; m.quad(v, v + 1, v + 4, v + 3); }
}
function stem(m: MeshBuilder, pts: Vec3[], r0: number, r1: number): void {
  const base = m.count, S = 5;
  m.A = [0.5, 0, 0, 0];
  pts.forEach((p, i) => {
    const d = norm(add(mul(pts[Math.min(pts.length - 1, i + 1)], 1), mul(pts[Math.max(0, i - 1)], -1))), s = norm(cross(d, [0, 0, 1])), u = cross(s, d), r = r0 + ((r1 - r0) * i) / (pts.length - 1);
    for (let k = 0; k < S; k++) { const a = (k / S) * 2 * Math.PI, n = add(mul(s, Math.cos(a)), mul(u, Math.sin(a))); m.vert(mad(p, n, r), n, k / S, i); }
  });
  for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k < S; k++) m.quad(base + i * S + k, base + i * S + ((k + 1) % S), base + (i + 1) * S + ((k + 1) % S), base + (i + 1) * S + k);
}
const ovate = (w: number, tip = 1.25) => (t: number): number => w * Math.pow(Math.sin(Math.PI * Math.pow(Math.min(1, t * 0.97 + 0.03), 1 / tip)), 0.8);

export interface SprigLook { lo: Vec3; hi: Vec3; build: (m: MeshBuilder, r: () => number) => void }

/** A twig that forks, with leaves on alternate sides, turned to the light. */
function leafy(o: { leaves: number; len: number; width: number; tip: number; fold: number; spread: number; droop: number; forks: number }) {
  return (m: MeshBuilder, r: () => number): void => {
    const twig = (foot: Vec3, ang: number, L: number, n: number, z: number, side0 = 0): void => {
      const pts: Vec3[] = [], curve = (r() - 0.5) * 0.9;
      for (let i = 0; i <= 6; i++) { const t = i / 6, a = ang + curve * t; pts.push([foot[0] + Math.sin(a) * L * t, foot[1] + Math.cos(a) * L * t, foot[2] + z * t]); }
      stem(m, pts, 0.012 * L + 0.003, 0.003);
      // Side shoots: small leaves need many places to sit.
      for (let i = 0; i < side0; i++) { const t = 0.28 + (0.6 * (i + r() * 0.7)) / side0, q = Math.min(5, Math.floor(t * 6)), f = t * 6 - q; twig(add(mul(pts[q], 1 - f), mul(pts[q + 1], f)), ang + curve * t + (i % 2 ? 1 : -1) * (0.5 + 0.45 * r()), L * (0.52 - 0.2 * t) * (0.8 + 0.4 * r()), Math.round(n * 0.46), (r() - 0.4) * 0.3); }
      for (let i = 0; i < n; i++) {
        const t = 0.14 + (0.86 * (i + 0.5 * r())) / n, q = Math.min(5, Math.floor(t * 6)), f = t * 6 - q, p = add(mul(pts[q], 1 - f), mul(pts[q + 1], f));
        const side = i % 2 ? 1 : -1, a = ang + curve * t + side * (o.spread * (1.15 - 0.55 * t) + (r() - 0.5) * 0.45), tilt = (r() - 0.5) * 0.9;
        leaf(m, p, [Math.sin(a), Math.cos(a), 0.15 + r() * 0.5], norm([Math.sin(a) * tilt + (r() - 0.5) * 0.7, (r() - 0.5) * 0.7 + 0.15, 1]), o.len * (0.75 + 0.45 * r()) * (1.08 - 0.3 * t), ovate(o.width * (0.88 + 0.24 * r()), o.tip), o.fold, o.droop * (0.5 + r()), r(), 4);
      }
      const a = ang + curve;
      leaf(m, pts[6], [Math.sin(a), Math.cos(a), 0.2], [0, 0.1, 1], o.len, ovate(o.width, o.tip), o.fold, o.droop, r());
    };
    twig([0, 0.02, -0.12], (r() - 0.5) * 0.12, 1.5, o.leaves, 0.12);
    for (let i = 0; i < o.forks; i++) { const s = i % 2 ? 1 : -1, y = 0.12 + (i / o.forks) * 0.92; twig([0.0, y, -0.1 + 0.08 * y], s * (0.62 + 0.4 * r() - y * 0.12), (0.92 - 0.3 * y) * (0.85 + 0.3 * r()), Math.round(o.leaves * (0.62 - 0.2 * y)), (r() - 0.35) * 0.3, 4); }
  };
}
/** Needles all around forking twigs: flat = spruce spray, round = pine tufts at the ends. */
function needled(o: { forks: number; needle: number; count: number; tuft: boolean }) {
  return (m: MeshBuilder, r: () => number): void => {
    const thin = (t: number): number => 0.034 * Math.min(1, (1 - t) * 5 + 0.15);
    const twig = (foot: Vec3, ang: number, L: number, n: number, z: number): void => {
      const pts: Vec3[] = [], c = (r() - 0.5) * 0.4;
      for (let i = 0; i <= 5; i++) { const t = i / 5, a = ang + c * t; pts.push([foot[0] + Math.sin(a) * L * t, foot[1] + Math.cos(a) * L * t, foot[2] + z * t - 0.05 * t * t]); }
      stem(m, pts, 0.016, 0.006);
      for (let i = 0; i < n; i++) {
        const t = o.tuft ? 0.45 + 0.55 * Math.sqrt(r()) : (i + r()) / n, q = Math.min(4, Math.floor(t * 5)), f = t * 5 - q, p = add(mul(pts[q], 1 - f), mul(pts[q + 1], f));
        const s = i % 2 ? 1 : -1, open = o.tuft ? 0.25 + 1.15 * r() : 0.75 + 0.35 * r(), a = ang + c * t + s * open, lift = o.tuft ? (r() - 0.35) * 1.4 : (r() - 0.35) * 0.6;
        leaf(m, p, [Math.sin(a), Math.cos(a), lift], [0, 0, 1], o.needle * (0.75 + 0.5 * r()) * (o.tuft ? 1 : 1.12 - 0.5 * t), thin, 0.25, 0.25 * r(), r(), 2);
      }
    };
    twig([0, 0.02, -0.05], 0, o.tuft ? 1.25 : 1.72, o.count, 0.05);
    for (let i = 0; i < o.forks; i++) { const s = i % 2 ? 1 : -1, y = 0.1 + (i / o.forks) * (o.tuft ? 0.8 : 1.35); twig([0, y, 0], s * (o.tuft ? 0.5 + 0.55 * r() : 0.78 + 0.12 * r()), (o.tuft ? 0.95 : 1.02 - 0.5 * y) * (0.85 + 0.25 * r()), Math.round(o.count * (o.tuft ? 0.8 : 0.72 - 0.28 * y)), (r() - 0.5) * 0.25); }
  };
}
/** A whole clump seen from outside: a dome of leaves with an uneven edge. Stands in for several sprigs on the simpler trees. */
function cushion(o: { n: number; len: number; shape: (t: number) => number; fold: number; droop: number; rows: number; bloom?: number }) {
  return (m: MeshBuilder, r: () => number): void => {
    const a1 = r() * 6.283, a2 = r() * 6.283, edge = (a: number): number => 0.74 + 0.13 * Math.sin(a * 3 + a1) + 0.11 * Math.sin(a * 5 + a2) + 0.06 * Math.sin(a * 9 + a1 * 3);
    for (let i = 0; i < 9; i++) { const a = (i / 9) * 6.283 + r() * 0.5, e = edge(a) * 0.8; stem(m, [[0, 0.75, -0.3], [Math.sin(a) * e * 0.5, 1 + Math.cos(a) * e * 0.5, -0.15], [Math.sin(a) * e, 1 + Math.cos(a) * e, -0.1]], 0.022, 0.006); }
    for (let i = 0; i < o.n; i++) {
      const q = Math.sqrt((i + 0.5) / o.n), a = i * 2.39996 + r() * 0.7, e = edge(a), l = q * e * (0.9 + 0.25 * r()), p: Vec3 = [Math.sin(a) * l, 1 + Math.cos(a) * l * 0.97, (1 - q * q) * 0.42 - 0.12 + (r() - 0.5) * 0.24], out = 0.35 + q, jit = (r() - 0.5) * 1.5;
      leaf(m, p, [Math.sin(a + jit) * out, Math.cos(a + jit) * out - 0.2, 0.5 * (r() - 0.25)], norm([Math.sin(a) * q * 0.7 + (r() - 0.5) * 0.9, Math.cos(a) * q * 0.5 + 0.25 + (r() - 0.5) * 0.7, 1]), o.len * (0.7 + 0.55 * r()), o.shape, o.fold, o.droop * r(), r(), o.rows);
    }
    for (let i = 0; i < (o.bloom ?? 0); i++) { const a = r() * 6.283, l = Math.sqrt(r()) * edge(a) * 0.97; flower(m, r, [Math.sin(a) * l, 1 + Math.cos(a) * l, 0.2 + 0.3 * (1 - l) + 0.1 * r()], 0.046); }
  };
}
function flower(m: MeshBuilder, r: () => number, c: Vec3, size: number): void {
  const n = norm([(r() - 0.5) * 1.2, (r() - 0.3) * 1.1, 1]), t = norm(cross(n, [0.3, 1, 0.1])), b = cross(n, t), sz = size * (0.75 + 0.5 * r()), a = r() * 6.283;
  for (let k = 0; k < 5; k++) { const w = (k / 5) * 6.283 + a, d = add(mul(t, Math.cos(w)), mul(b, Math.sin(w))); leaf(m, c, mad(d, n, 0.35), n, sz, ovate(0.42, 1.5), 0.12, -0.2, r(), 3); for (let v = m.count - 12; v < m.count; v++) m.a[v * 4 + 2] = 1; }
}
/** Blossom sprig: five-petalled flowers crowding small leaves. */
function blossom(m: MeshBuilder, r: () => number): void {
  leafy({ leaves: 16, len: 0.1, width: 0.25, tip: 1.2, fold: 0.2, spread: 0.9, droop: 0.4, forks: 11 })(m, r);
  for (let i = 0; i < 300; i++) { const a = r() * 6.28, q = Math.sqrt(r()) * 0.84; flower(m, r, [Math.sin(a) * q * 0.95, 1.02 + Math.cos(a) * q * 0.96, 0.12 + 0.2 * r()], 0.052); }
}
const thinLeaf = (t: number): number => 0.03 * Math.min(1, (1 - t) * 5 + 0.15);

/** Layers of the sprig arrays (add SPRIG0). `more` = the cushion that stands in for a sprig of this layer on simpler trees. */
export const SPRIG = { pine: [0, 1], pineMore: 2, round: 3, bloom: 4, roundMore: 5, bloomMore: 6, light: [7, 8], lightMore: 9, spruce: [10, 11], roundClump: 12, lightClump: 13 } as const;
const PINE: [Vec3, Vec3] = [[0.028, 0.055, 0.022], [0.1, 0.15, 0.055]], ROUND: [Vec3, Vec3] = [[0.045, 0.085, 0.016], [0.13, 0.2, 0.034]], LIGHT: [Vec3, Vec3] = [[0.045, 0.095, 0.014], [0.14, 0.235, 0.03]], SPRUCE: [Vec3, Vec3] = [[0.02, 0.042, 0.022], [0.075, 0.12, 0.052]];
export const SPRIGS: SprigLook[] = [
  { lo: PINE[0], hi: PINE[1], build: needled({ forks: 9, needle: 0.34, count: 64, tuft: true }) },
  { lo: PINE[0], hi: PINE[1], build: needled({ forks: 7, needle: 0.3, count: 60, tuft: true }) },
  { lo: PINE[0], hi: PINE[1], build: cushion({ n: 620, len: 0.24, shape: thinLeaf, fold: 0.2, droop: 0.2, rows: 2 }) },
  { lo: ROUND[0], hi: ROUND[1], build: leafy({ leaves: 30, len: 0.108, width: 0.3, tip: 1.05, fold: 0.22, spread: 0.95, droop: 0.55, forks: 13 }) },
  { lo: ROUND[0], hi: ROUND[1], build: blossom },
  { lo: ROUND[0], hi: ROUND[1], build: cushion({ n: 640, len: 0.098, shape: ovate(0.31, 1.05), fold: 0.2, droop: 0.6, rows: 3 }) },
  { lo: ROUND[0], hi: ROUND[1], build: cushion({ n: 420, len: 0.09, shape: ovate(0.27, 1.2), fold: 0.2, droop: 0.6, rows: 3, bloom: 380 }) },
  { lo: LIGHT[0], hi: LIGHT[1], build: leafy({ leaves: 32, len: 0.108, width: 0.23, tip: 1.3, fold: 0.16, spread: 0.85, droop: 0.4, forks: 14 }) },
  { lo: LIGHT[0], hi: LIGHT[1], build: leafy({ leaves: 27, len: 0.102, width: 0.225, tip: 1.35, fold: 0.2, spread: 0.8, droop: 0.5, forks: 12 }) },
  { lo: LIGHT[0], hi: LIGHT[1], build: cushion({ n: 700, len: 0.098, shape: ovate(0.235, 1.3), fold: 0.18, droop: 0.5, rows: 3 }) },
  { lo: SPRUCE[0], hi: SPRUCE[1], build: needled({ forks: 17, needle: 0.15, count: 120, tuft: false }) },
  { lo: SPRUCE[0], hi: [0.09, 0.125, 0.048], build: needled({ forks: 14, needle: 0.17, count: 100, tuft: false }) },
  { lo: ROUND[0], hi: ROUND[1], build: cushion({ n: 470, len: 0.115, shape: ovate(0.3, 1.05), fold: 0.24, droop: 0.7, rows: 4 }) },
  { lo: LIGHT[0], hi: LIGHT[1], build: cushion({ n: 520, len: 0.113, shape: ovate(0.232, 1.3), fold: 0.2, droop: 0.6, rows: 4 }) },
];

function sprigPainter(gl: GL): (l: number, part: number) => void {
  const ps = [0, 1].map((part) => new Shader(gl, `#version 300 es
precision highp float; layout(location=0) in vec3 aPos; layout(location=1) in vec4 aNrm; layout(location=2) in vec2 aUv; layout(location=3) in vec4 aA; uniform mat4 uVP;
out vec3 vP, vN; out vec2 vUv; out vec4 vA; void main() { vP = aPos; vN = aNrm.xyz; vUv = aUv; vA = aA; gl_Position = uVP * vec4(aPos, 1.0); }`, `#version 300 es
precision highp float; in vec3 vP, vN; in vec2 vUv; in vec4 vA; uniform vec3 uLo, uHi; out vec4 o;
void main() {
  vec3 n = normalize(vN); if (n.z < 0.0) n = -n; float x = vUv.x * 2.0 - 1.0, t = vUv.y;
  // Leaf: veins branch off the midrib, the blade is paler along them; tint varies leaf by leaf; lower leaves sit in the shade of upper ones.
  float rib = smoothstep(0.1, 0.0, abs(x)), vein = smoothstep(0.35, 0.0, abs(fract(t * 7.0 - abs(x) * 1.6) - 0.5)) * 0.5, deep = smoothstep(-0.35, 0.3, vP.z);
  vec3 c = mix(uLo, uHi, clamp(0.25 + 0.5 * vA.x + 0.3 * rib + 0.12 * vein - 0.12 * abs(x), 0.0, 1.0));
  c = mix(c, uHi * vec3(1.7, 1.05, 0.55), step(0.94, vA.x) * 0.6);
  if (vA.z > 0.5) c = mix(vec3(0.75, 0.45, 0.5), vec3(0.9, 0.82, 0.8), smoothstep(0.0, 0.7, t)) * (0.9 + 0.1 * vA.x);
  float leaf = vA.y; if (leaf < 0.5) c = vec3(0.075, 0.055, 0.035);
  o = ${part ? 'vec4(n.xy * 0.5 + 0.5, leaf, deep)' : 'vec4(sqrt(c * mix(0.5, 1.0, deep)), 1.0)'};
}`, `flora.sprig${part}`));
  const vp = ortho(-1, 1, 0, 2, -2, 2); let mesh: Mesh | null = null;
  return (l, part) => {
    const s = SPRIGS[l], av = mul(add(s.lo, s.hi), 0.5);
    if (!part) { const m = new MeshBuilder(); s.build(m, rng(977 + l * 131)); mesh = new Mesh(gl, m); }
    gl.clearBufferfv(gl.COLOR, 0, part ? [0.5, 0.5, 1, 0.5] : [Math.sqrt(av[0]), Math.sqrt(av[1]), Math.sqrt(av[2]), 0]);
    ps[part].use().m4('uVP', vp).v3('uLo', s.lo).v3('uHi', s.hi);
    gl.bindVertexArray(mesh!.vao); gl.drawElements(gl.TRIANGLES, mesh!.tris * 3, gl.UNSIGNED_INT, 0); gl.bindVertexArray(null); if (part) mesh!.dispose();
  };
}

// ---- Materials ------------------------------------------------------------------------------------------------------------------------------

/** Layers of the material arrays: a = sqrt(albedo) + height, b = normal xy (tangent space) + roughness + cavity. */
export const MAT = { barkOak: 0, barkPale: 1, barkPine: 2, barkSpruce: 3, rock: 4, masonry: 5, planks: 6, plaster: 7, shingle: 8, cobble: 9 } as const;

/** Voronoi grids used by the layers: [cells x, cells y, jitter] twice. */
const GRIDS: number[][] = [[7, 3, 0.95, 15, 7, 0.9], [4, 4, 1, 4, 4, 1], [7, 5, 0.95, 13, 11, 1], [12, 9, 0.95, 4, 4, 1], [4, 4, 1, 9, 9, 1], [6, 9, 0.72, 4, 4, 1], [4, 4, 1, 4, 4, 1], [3, 3, 1, 4, 4, 1], [4, 4, 1, 4, 4, 1], [7, 7, 0.8, 4, 4, 1]];
/** x = distance to the nearest cell border, y = cell hash, z = distance to the centre, w = second hash. Seamless. */
const CELLS_FS = `#version 300 es
precision highp float; precision highp int; in vec2 vUv; uniform vec3 uGrid; uniform float uSeed; out vec4 o;
vec3 h3(vec2 c) { c = mod(c, uGrid.xy); uint x = uint(c.x) + uint(c.y) * 4099u + uint(uSeed) * 65537u; x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return vec3(x & 1023u, (x >> 10u) & 1023u, (x >> 20u) & 1023u) / 1023.0; }
void main() {
  // whose cell is this, and how far is its centre
  vec2 p = vUv * uGrid.xy, home = floor(p), owner = home, near = vec2(9.0); vec3 tone = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 cell = home + vec2(x, y); vec3 rnd = h3(cell); vec2 to = cell + 0.5 + (rnd.xy - 0.5) * uGrid.z - p; if (dot(to, to) < dot(near, near)) { near = to; owner = cell; tone = rnd; } }
  // the border to a neighbour lies half way between two centres: the difference of the squared distances over twice their gap
  float edge = 9.0, nn = dot(near, near);
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { if (x == 0 && y == 0) continue; vec2 cell = owner + vec2(x, y), to = cell + 0.5 + (h3(cell).xy - 0.5) * uGrid.z - p; edge = min(edge, 0.5 * (dot(to, to) - nn) / distance(to, near)); }
  o = vec4(edge, tone.z, sqrt(nn), fract(tone.x * 7.31 + tone.y * 3.7));
}`;

const MATERIAL_FS = (part: number): string => `#version 300 es
precision highp float; precision highp int; in vec2 vUv; uniform int uLayer; uniform highp sampler3D uNoise; uniform highp sampler2D uCellA, uCellB; out vec4 o;
float h1(vec2 c) { uint x = uint(c.x) + uint(c.y) * 4099u; x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return float(x & 65535u) / 65535.0; }
/** Seamless fractal noise with 4k x 4m features across the tile. */
float fb(vec2 uv, float k, float m, float s) { return texture(uNoise, vec3(uv * vec2(k, m), s * 0.137)).r; }
vec4 cA(vec2 uv) { vec4 v = textureLod(uCellA, uv, 0.0), n = texelFetch(uCellA, ivec2(fract(uv) * 1024.0), 0); return vec4(v.x, n.y, v.z, n.w); }
vec4 cB(vec2 uv) { vec4 v = textureLod(uCellB, uv, 0.0), n = texelFetch(uCellB, ivec2(fract(uv) * 1024.0), 0); return vec4(v.x, n.y, v.z, n.w); }
void main() {
  vec2 uv = vUv; float ro = 0.85, n1 = fb(uv, 1.0, 1.0, 1.0), n2 = fb(uv + 0.37, 2.0, 2.0, 2.0), h = 0.5, k = 3.4; vec3 c = vec3(0.2);
  vec2 wob = vec2(fb(uv, 1.0, 1.0, 3.0), fb(uv, 1.0, 1.0, 4.0)) - 0.5, fine = vec2(fb(uv, 10.0, 10.0, 5.0), fb(uv, 6.0, 6.0, 6.0));
  if (uLayer == 0) { // furrowed: long plates split by deep cracks
    vec2 q = uv + vec2(wob.x * 0.2, 0.0); vec4 v = cA(q), w = cB(q + 0.03);
    h = smoothstep(0.02, 0.34, v.x) * 0.68 + smoothstep(0.0, 0.2, w.x) * 0.2 + n2 * 0.1 + fine.x * 0.1;
    c = mix(vec3(0.034, 0.026, 0.02), vec3(0.17, 0.138, 0.108), smoothstep(0.15, 0.95, h)) * (0.8 + 0.4 * v.y); c = mix(c, vec3(0.1, 0.13, 0.05), smoothstep(0.56, 0.75, n1) * 0.5);
  } else if (uLayer == 1) { // pale, thin-skinned: dark sideways marks and peeling edges
    float band = fb(uv, 1.0, 8.0, 7.0), scar = smoothstep(0.6, 0.7, band) * smoothstep(0.35, 0.6, fb(uv, 2.0, 1.0, 8.0)), rough = smoothstep(0.6, 0.8, n1);
    h = 0.6 + 0.18 * n2 - scar * 0.35 + rough * 0.1; c = mix(vec3(0.5, 0.47, 0.41), vec3(0.63, 0.6, 0.54), n2); c = mix(c, vec3(0.33, 0.28, 0.21), smoothstep(0.5, 0.75, n1) * 0.6); c = mix(c, vec3(0.045, 0.036, 0.03), scar); ro = 0.7; k = 1.6;
  } else if (uLayer == 2) { // warm plates, flaking in layers
    vec4 v = cA(uv + wob * 0.16), w = cB(uv + wob * 0.2); float fl = fb(uv, 3.0, 5.0, 9.0), lay = floor(v.y * 3.0 + w.y * 1.5) / 4.0;
    h = smoothstep(0.0, 0.2, v.x) * 0.42 + smoothstep(0.0, 0.14, w.x) * 0.14 + lay * 0.16 + fl * 0.3; c = mix(vec3(0.045, 0.03, 0.024), mix(vec3(0.2, 0.115, 0.075), vec3(0.27, 0.185, 0.13), v.y * 0.6 + w.y * 0.4), smoothstep(0.1, 0.62, h)) * (0.62 + 0.65 * fl);
  } else if (uLayer == 3) { // small grey scales
    vec4 v = cA(uv + (n1 - 0.5) * 0.08); h = smoothstep(0.0, 0.28, v.x) * (0.45 + 0.4 * v.y) + 0.2 * n2; c = mix(vec3(0.035, 0.03, 0.027), vec3(0.15, 0.125, 0.11), h) * (0.8 + 0.4 * v.w); c = mix(c, vec3(0.16, 0.18, 0.13), smoothstep(0.62, 0.74, n2) * 0.5);
  } else if (uLayer == 4) { // weathered rock
    float f = fb(uv + n1 * 0.12, 2.0, 2.0, 10.0), cr = cA(uv + wob * 0.24).x, c2 = cB(uv + wob * 0.2).x;
    h = f * 0.55 + smoothstep(0.0, 0.07, cr) * 0.2 + smoothstep(0.0, 0.05, c2) * 0.07 + fine.x * 0.18; c = mix(vec3(0.1, 0.095, 0.09), vec3(0.29, 0.275, 0.255), smoothstep(0.25, 0.8, h)); c *= 0.85 + 0.35 * fine.x; c = mix(c, vec3(0.3, 0.27, 0.2), smoothstep(0.55, 0.75, n2) * 0.4);
  } else if (uLayer == 5) { // fieldstone wall: rounded stones of many sizes in lime mortar
    vec4 v = cA(uv + wob * 0.07); float st = smoothstep(0.05, 0.13, v.x + (n2 - 0.5) * 0.05), g = fine.y;
    h = mix(0.18 + 0.1 * g, 0.52 + 0.3 * smoothstep(0.05, 0.42, v.x) + 0.18 * g, st);
    vec3 s = mix(vec3(0.23, 0.21, 0.185), vec3(0.4, 0.36, 0.3), v.y); s = mix(s, vec3(0.27, 0.27, 0.28), step(0.62, v.w) * 0.7); s = mix(s, vec3(0.33, 0.265, 0.19), step(0.9, v.w) * 0.7); c = mix(vec3(0.42, 0.385, 0.32) * (0.8 + 0.3 * g), s * (0.7 + 0.55 * g), st);
  } else if (uLayer == 6) { // weathered boards, vertical
    float bd = floor(uv.x * 7.0), fx = fract(uv.x * 7.0), hb = h1(vec2(bd, 71.0)); vec2 g = vec2(uv.x, uv.y + hb);
    float grain = fb(g + vec2(fb(g, 2.0, 1.0, 11.0) * 0.03, 0.0), 18.0, 1.0, 12.0 + hb * 3.0), gap = smoothstep(0.0, 0.05, fx) * smoothstep(1.0, 0.95, fx), nail = smoothstep(0.05, 0.03, length(vec2(fx - 0.5, (fract(uv.y * 2.0) - 0.08) * 3.5)));
    h = gap * (0.55 + 0.32 * grain + 0.1 * hb) - nail * 0.2; c = mix(vec3(0.13, 0.095, 0.065), vec3(0.34, 0.27, 0.2), grain * 0.8 + hb * 0.35) * mix(0.25, 1.0, gap); c = mix(c, vec3(0.05), nail); ro = 0.75;
  } else if (uLayer == 7) { // limewash, brushed and patched
    float br = fb(uv + n1 * 0.05, 2.0, 7.0, 13.0), cr = cA(uv + (n2 - 0.5) * 0.3).x; h = 0.5 + 0.22 * n1 + 0.2 * br - 0.2 * smoothstep(0.012, 0.0, cr) * smoothstep(0.5, 0.65, n1);
    c = mix(vec3(0.66, 0.6, 0.5), vec3(0.8, 0.76, 0.67), br * 0.6 + n1 * 0.5); c *= mix(1.0, 0.86, smoothstep(0.55, 0.8, n2)); ro = 0.9; k = 1.2;
  } else if (uLayer == 8) { // split shingles in staggered courses
    float row = floor(uv.y * 8.0), y = fract(uv.y * 8.0), x = uv.x * 9.0 + mod(row, 2.0) * 0.5 + (h1(vec2(row, 3.0)) - 0.5) * 0.3, id = mod(floor(x), 9.0), k1 = h1(vec2(id, row)), k2 = h1(vec2(id + 40.0, row)); float fx = fract(x), g = fb(vec2(uv.x, uv.y + k1), 15.0, 1.0, 14.0);
    float gap = smoothstep(0.0, 0.06, fx) * smoothstep(1.0, 0.94, fx), lip = smoothstep(0.0, 0.1, y - k2 * 0.08); h = (0.35 + 0.5 * (1.0 - y)) * mix(0.35, 1.0, gap) * mix(0.3, 1.0, lip) + 0.14 * g; c = mix(vec3(0.12, 0.1, 0.09), vec3(0.27, 0.23, 0.2), k1 * 0.7 + g * 0.4) * mix(0.35, 1.0, gap * lip); ro = 0.8;
  } else { // worn cobbles in earth
    vec4 v = cA(uv + wob * 0.05); float st = smoothstep(0.05, 0.16, v.x), g = fine.y; h = mix(0.2 + 0.15 * g, 0.5 + 0.35 * smoothstep(0.05, 0.5, v.x) + 0.1 * g, st); c = mix(vec3(0.15, 0.115, 0.075) * (0.7 + 0.6 * g), mix(vec3(0.22, 0.205, 0.185), vec3(0.36, 0.335, 0.3), v.y) * (0.75 + 0.4 * g), st);
  }
  h = clamp(h, 0.0, 1.0); vec3 n = normalize(vec3(-vec2(dFdx(h), dFdy(h)) * 18.4 * k, 1.0));
  o = ${part ? 'vec4(n.xy * 0.5 + 0.5, ro, smoothstep(0.05, 0.6, h))' : 'vec4(sqrt(c), h)'};
}`;

/** One pair of arrays for every surface in this module: material layers first, then the sprigs (layer SPRIG0 + n). */
export const SPRIG0 = GRIDS.length;
export function bakeAtlas(gl: GL, noise: WebGLTexture): TexPair {
  const cells = new Shader(gl, FULLSCREEN_VS, CELLS_FS, 'flora.cells'), ps = [0, 1].map((k) => new Shader(gl, FULLSCREEN_VS, MATERIAL_FS(k), `flora.material${k}`)), tri = new Fullscreen(gl), grid = [new Target(gl, 1024, 1024), new Target(gl, 1024, 1024)], sprig = sprigPainter(gl);
  for (const g of grid) { gl.bindTexture(gl.TEXTURE_2D, g.tex); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT); }
  const out = bakeLayers(gl, card.phone ? 256 : 512, SPRIG0 + SPRIGS.length, gl.REPEAT, (l, big, part) => {
    if (l >= SPRIG0) return sprig(l - SPRIG0, part);
    const fb = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer;
    gl.disable(gl.DEPTH_TEST);
    if (!part) cells.use(); if (!part) grid.forEach((t, i) => { t.bind(); cells.f('uGrid', GRIDS[l][i * 3], GRIDS[l][i * 3 + 1], GRIDS[l][i * 3 + 2]).f('uSeed', l * 2 + i + 5); tri.draw(); });
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, big, big);
    ps[part].use().i('uLayer', l).tex('uNoise', 2, noise, gl.TEXTURE_3D).tex('uCellA', 0, grid[0].tex).tex('uCellB', 1, grid[1].tex); tri.draw(); gl.enable(gl.DEPTH_TEST);
  });
  whenReady(() => grid.forEach((t) => t.dispose()));
  return out;
}
