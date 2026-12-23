/**
 * Draws everybody: one mesh per build and distance, instanced; bones and colours of each figure sit in one row of a float texture.
 * Cloth, skin, faces and hair are painted in the pattern's own space, so nothing swims when they move.
 */
import type { Drawable, Frame, Renderer } from '../contracts';
import type { Baked } from '../actor/build';
import { STRIDE } from '../actor/build';
import { frustum, seen } from '../flora/kit';
import { clustered } from '../flora/thin';
import { type GL, Program } from '../gl/gl';
import type { Mat4 } from '../math';
import { BONES, BUILDS } from './rig';
import type { Sewn } from './tailor.worker';
import { MT, PT } from './tailor';

export const WIDE = BONES * 3 + 8, LOOK = BONES * 3; // texels per row; where the looks start
export const ROWS = 420;
const KINDS = ['folk0', 'folk1', 'folk2', 'sheep', 'whale', 'hearth'] as const;
const LEVELS = [3, 3, 3, 2, 1, 1], THIN = 2, BINS = 3 + THIN; // THIN: lighter still, only on a weak card
const THIN_CELL = [0.055, 0.12], THIN_FROM = [16, 48]; // m: size of the boxes whose corners fall together, distance from which it is good enough

const VS = (depth: boolean): string => `#version 300 es
precision highp float; precision highp int;
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNor; layout(location=2) in uvec4 aJnt; layout(location=3) in vec4 aWgt; layout(location=4) in vec4 aMat; layout(location=5) in vec2 aUv; layout(location=6) in uint aWho;
uniform highp sampler2D uRig; uniform mat4 uVP; uniform float uNear;
${depth ? '' : `out vec3 vP, vN, vB, vBn; out vec3 vUa; flat out ivec3 vId;`}
void main() {
  int y = int(aWho), part = int(aMat.z * 255.0 + 0.5), id = int(aMat.x * 255.0 + 0.5), mask = int(texelFetch(uRig, ivec2(${LOOK}, y), 0).w);
  if (part > 0 && (mask & (1 << part)) == 0) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
  if (uNear > 0.5 && ((id == ${MT.zoneA} && (mask & ${1 << PT.vest}) != 0) || ((id == ${MT.zoneB} || id == ${MT.zoneC}) && (mask & ${1 << PT.apron}) != 0))) { gl_Position = vec4(uintBitsToFloat(0x7fc00000u)); return; } // cloth under cloth: not a number = the triangle goes
  vec4 a = vec4(0.0), b = vec4(0.0), c = vec4(0.0);
  for (int i = 0; i < 4; i++) { float w = aWgt[i]; if (w <= 0.0) continue; int j = int(aJnt[i]) * 3; a += texelFetch(uRig, ivec2(j, y), 0) * w; b += texelFetch(uRig, ivec2(j + 1, y), 0) * w; c += texelFetch(uRig, ivec2(j + 2, y), 0) * w; }
  vec4 q = vec4(aPos, 1.0); vec3 p = vec3(dot(a, q), dot(b, q), dot(c, q));
  ${depth ? '' : `vP = p; vN = vec3(dot(a.xyz, aNor), dot(b.xyz, aNor), dot(c.xyz, aNor)); vB = aPos; vBn = aNor; vUa = vec3(aUv, aMat.y); vId = ivec3(id, part, y);`}
  gl_Position = uVP * vec4(p, 1.0);
}`;

const FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int;
in vec3 vP, vN, vB, vBn, vUa; flat in ivec3 vId; out vec4 o; vec4 vLook[8];
${lit}
#define vUv vUa.xy
#define vAo vUa.z
uniform highp sampler2D uRig; uniform float uFine; uniform vec3 uHead; // height of the head joint, size of the head, kind
const int ${Object.entries(MT).map(([k, v]) => `${k.replace(/([A-Z])/g, '_$1').toUpperCase()} = ${v}`).join(', ')};
float h3(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float vnoise(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h3(i), h3(i + vec3(1, 0, 0)), f.x), mix(h3(i + vec3(0, 1, 0)), h3(i + vec3(1, 1, 0)), f.x), f.y), mix(mix(h3(i + vec3(0, 0, 1)), h3(i + vec3(1, 0, 1)), f.x), mix(h3(i + vec3(0, 1, 1)), h3(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
float gauss(float x, float w) { x /= w; return exp(-x * x); }
vec2 flat2(vec3 b) { vec3 a = abs(vBn); return a.x > a.y && a.x > a.z ? b.zy : a.y > a.z ? b.xz : b.xy; }
float px; // size of this pixel in the pattern, m
/** Small relief in metres; asked three times per pixel to bend the normal. */
float relief(vec3 b, int id) {
  float h = 0.0; vec2 u = flat2(b);
  if (id == CLOTH_A || id == CLOTH_B || id == CLOTH_C || id == LINEN || id == ZONE_A || id == ZONE_B) {
    float fine = smoothstep(0.0022, 0.0007, px), mid = smoothstep(0.012, 0.004, px);
    h += fine * 0.00030 * (sin(u.x * 1650.0) * sin(u.y * 1650.0)) + mid * 0.0022 * vnoise(b * vec3(62.0, 40.0, 62.0)) + 0.0034 * vnoise(b * vec3(24.0, 13.0, 24.0) + 7.0);
  } else if (id == HAIR) { h += smoothstep(0.006, 0.002, px) * 0.0022 * vnoise(vec3(atan(b.x, b.z - 0.02) * 26.0, b.y * 24.0, 1.0)); }
  else if (id == LEATHER) h += 0.0016 * vnoise(b * 70.0) + 0.0008 * vnoise(b * 190.0) * smoothstep(0.004, 0.0015, px);
  else if (id == STRAW) { float r = vUv.x > 0.0 ? vUv.x : b.y * 1.2; h += smoothstep(0.007, 0.002, px) * 0.0011 * abs(sin(r * 520.0)); }
  else if (id == WICKER) h += 0.004 * sin(b.y * 260.0) * sin(atan(b.x, b.z) * 40.0 + 3.14159 * floor(b.y * 41.0));
  else if (id == WOOL) h += 0.034 * min(0.32, abs(vnoise(b * 27.0) - 0.5)) + 0.016 * abs(vnoise(b * 61.0) - 0.5) * smoothstep(0.012, 0.004, px) + 0.004 * vnoise(b * 150.0) * smoothstep(0.005, 0.0015, px);
  else if (id == SKIN) h += 0.0006 * vnoise(b * 160.0) * smoothstep(0.004, 0.001, px);
  return h;
}
vec3 dye(vec3 c, float pat, vec3 b, float th) { // woven patterns: 1 stripes, 2 checks, 3 fine lines
  if (pat < 0.5) return c;
  float a = pat < 1.5 ? step(0.62, fract(th * 14.0)) : pat < 2.5 ? 0.5 * step(0.5, fract(b.x * 17.0 + 0.25)) + 0.5 * step(0.5, fract(b.y * 17.0)) : step(0.8, fract(b.y * 32.0));
  return mix(c, pat < 2.5 ? c * 0.52 + 0.02 : c * 1.5 + 0.05, a * 0.8);
}
void main() {
  for (int i = 0; i < 8; i++) vLook[i] = texelFetch(uRig, ivec2(${LOOK} + i, vId.z), 0);
  int id = vId.x; if (id == ZONE_C) id = (int(vLook[0].w) & ${1 << PT.apron}) != 0 ? ZONE_B : CLOTH_A; vec3 b = vB, n = normalize(vN), v = normalize(uCam - vP), up = normalize(vP); if (!gl_FrontFacing) n = -n;
  float mask = vLook[0].w; bool vest = (int(mask) & ${1 << PT.vest}) != 0, apron = (int(mask) & ${1 << PT.apron}) != 0;
  vec3 dxP = dFdx(vP), dyP = dFdy(vP), dxB = dFdx(vB), dyB = dFdy(vB); px = max(length(dxB), length(dyB));
  if (id != EYE && px < uFine) { float h0 = relief(b, id), hx = relief(b + dxB, id) - h0, hy = relief(b + dyB, id) - h0; vec3 r1 = cross(dyP, n), r2 = cross(n, dxP); float dt = dot(dxP, r1); vec3 m = abs(dt) * n - sign(dt) * (hx * r1 + hy * r2); if (dot(m, m) > 0.0) { m = normalize(m); n = normalize(mix(n, m, smoothstep(0.0, 0.4, dot(m, n)) * 0.9)); } }
  vec3 alb = vec3(0.5), emit = vec3(0.0); float rough = 0.9, thin = 0.04, sheen = 0.0, ao = vAo, th = atan(b.x, b.z), y = b.y / uHead.x * 1.465, seed = vLook[6].x;
  vec3 h = vec3(b.x, b.y - uHead.x, b.z) / uHead.y + vec3(0.0, 1.465, 0.0); // the face as it was written
  float blotch = vnoise(b * 9.0 + seed * 50.0), grit = vnoise(b * 31.0 + seed * 20.0);
  if (id == CLOTH_A || (id == ZONE_A && !vest)) { alb = dye(vLook[2].rgb, vLook[2].w, b, th); sheen = 0.4; if (uHead.z > 0.5) alb = mix(alb, vLook[4].rgb, 0.85 * step(abs(y - (uHead.z > 1.5 ? 0.62 : 9.0)), 0.016)); }
  else if (id == CLOTH_B || (id == ZONE_B && !apron)) { alb = dye(vLook[3].rgb, vLook[3].w, b, th); sheen = 0.45; if (uHead.z > 0.5 && uHead.z < 1.5) { float e = abs(b.y - 0.2); alb = mix(alb, vLook[4].rgb, step(e, 0.018) * 0.9); alb = mix(alb, vec3(0.62, 0.55, 0.42), step(abs(e - 0.026), 0.0035) + step(abs(b.y - 0.2 - 0.011 * sin(th * 60.0)), 0.004) * step(e, 0.017)); } }
  else if (id == CLOTH_C || id == ZONE_A) { alb = dye(vLook[4].rgb, id == CLOTH_C && vId.y == ${PT.shawl} ? 2.0 : 0.0, b, th); sheen = 0.55; if (vId.y == ${PT.scarf}) { vec2 d = fract(flat2(b) * 34.0) - 0.5; alb = mix(alb, vec3(0.7, 0.64, 0.5), smoothstep(0.17, 0.12, length(d)) * 0.8); } }
  else if (id == LINEN || id == ZONE_B) { alb = vec3(0.56, 0.52, 0.44); sheen = 0.4; if (uHead.z < 0.5 && id == ZONE_B) alb = vec3(0.19, 0.10, 0.052); if (vId.y == ${PT.apron}) { float e = abs(y - 0.47); alb = mix(alb, vLook[4].rgb, step(e, 0.006) + step(abs(e - 0.018), 0.0025)); } }
  else if (id == LEATHER) { alb = vec3(0.115, 0.058, 0.03); if (vId.y == ${PT.apron}) alb = vec3(0.21, 0.115, 0.06); rough = 0.62; }
  else if (id == SKIN) {
    alb = vLook[0].rgb; rough = 0.58; thin = 0.16; float ax = abs(h.x), front = smoothstep(0.02, 0.06, h.z) * step(1.44, h.y);
    alb = mix(alb, alb * vec3(1.18, 0.72, 0.66), front * (0.75 * gauss(length(vec2(ax - 0.041, h.y - 1.534)), 0.022) + 0.6 * gauss(length(h - vec3(0.0, 1.54, 0.112)), 0.016)) + 0.5 * smoothstep(0.075, 0.09, ax) * step(1.5, h.y) * step(h.y, 1.59));
    float open = vLook[5].w, dread = max(-vLook[5].z, 0.0) * open, mouth = gauss(h.x, 0.021 - 0.005 * dread), line = gauss(h.y - 1.5075 + 0.005 * dread - 7.0 * h.x * h.x * vLook[5].z, 0.0024 + 0.007 * open + 0.0062 * dread);
    alb = mix(alb, alb * vec3(0.92, 0.52, 0.48), front * smoothstep(0.35, 0.7, gauss(h.x, 0.026) * gauss(h.y - 1.507, 0.0095)));
    alb = mix(alb, vec3(0.06, 0.018, 0.014), front * smoothstep(0.3, 0.75, mouth * line) * step(ax, 0.026));
    float arch = 1.5955 + 0.0045 * cos((ax - 0.036) * 60.0) + min(vLook[5].z, 0.0) * 0.5 * (ax - 0.036) + 0.0035 * abs(vLook[5].z) + 0.0028 * dread; // brows
    alb = mix(alb, vLook[1].rgb * 0.8, front * 0.9 * smoothstep(0.0046, 0.0022, abs(h.y - arch) + 0.05 * max(0.0, ax - 0.034)) * smoothstep(0.012, 0.018, ax) * smoothstep(0.054, 0.042, ax));
    alb = mix(alb, alb * vec3(0.55, 0.42, 0.38), front * 0.75 * gauss(length(vec2((ax - 0.0325) / 1.35, h.y - 1.569)), 0.0135)); // lids and lashes
    float old = vLook[6].y; if (old > 0.01) { float wr = gauss(fract(h.y * 95.0 + 0.4 * sin(h.x * 50.0)) - 0.5, 0.13) * smoothstep(1.6, 1.615, h.y); wr += gauss(ax - 0.046 - 0.35 * (1.545 - h.y), 0.003) * step(1.49, h.y) * step(h.y, 1.545); alb *= 1.0 - front * old * 0.17 * clamp(wr, 0.0, 1.0); }
    alb *= 0.9 + 0.2 * blotch;
  }
  else if (id == EYE) {
    vec2 e = vec2(abs(h.x) - 0.0318, h.y - 1.5675), g = vec2(vLook[5].x * sign(h.x), vLook[5].y) * 0.0048; if (uHead.z > 2.5) { alb = vec3(0.01); rough = 0.1; }
    else { float r = length(e - g); alb = mix(vec3(0.60, 0.57, 0.53), vLook[7].rgb, smoothstep(0.0078, 0.0068, r)); alb = mix(alb, vec3(0.006), smoothstep(0.0038, 0.0030, r)); rough = 0.12; ao *= mix(0.55, 1.0, smoothstep(0.011, 0.002, e.y)); float lid = 0.0058 + 0.006 * max(0.0, -vLook[5].z) + 0.25 * vLook[5].y * 0.0048 - 30.0 * e.x * e.x; if (e.y > lid || vLook[6].z > 0.5) { alb = vLook[0].rgb * vec3(0.78, 0.66, 0.62); rough = 0.6; } else alb *= mix(1.0, 0.35, smoothstep(lid - 0.0024, lid, e.y)); emit += vec3(0.9) * smoothstep(0.0019, 0.0011, length(e - vec2(0.0028 * sign(h.x), 0.0040))) * max(0.0, dot(up, uSun) + 0.15) * step(vLook[6].z, 0.5) * 0.35; } }
  else if (id == HAIR) { float s = vnoise(vec3(atan(h.x, h.z - 0.02) * 30.0, h.y * 26.0, 3.0)) * 0.7 + 0.3 * vnoise(vec3(atan(h.x, h.z - 0.02) * 75.0, h.y * 30.0, 9.0)); alb = vLook[1].rgb * (0.62 + 0.75 * s); rough = 0.52; thin = 0.08; }
  else if (id == STRAW) { float r = vUv.x > 0.0 ? vUv.x : b.y * 1.2; alb = mix(vec3(0.46, 0.33, 0.13), vec3(0.66, 0.51, 0.24), 0.5 + 0.5 * sin(r * 520.0)) * (0.78 + 0.45 * vnoise(vec3(vUv.y * 30.0, r * 160.0, seed))); thin = 0.22; rough = 0.72; }
  else if (id == WOOD) { alb = mix(vec3(0.17, 0.09, 0.045), vec3(0.32, 0.19, 0.1), vnoise(b * vec3(50.0, 9.0, 50.0))); rough = 0.7; }
  else if (id == IRON) { alb = vec3(0.12, 0.12, 0.13); rough = 0.38; }
  else if (id == WICKER) { alb = mix(vec3(0.18, 0.1, 0.045), vec3(0.42, 0.27, 0.13), 0.5 + 0.5 * sin(b.y * 260.0) * sin(atan(b.x, b.z) * 40.0)); }
  else if (id == FOOD) { float k = vnoise(b * 34.0); alb = mix(vec3(0.5, 0.08, 0.04), vec3(0.62, 0.36, 0.08), step(0.5, k)) * (0.7 + 0.5 * grit); rough = 0.5; }
  else if (id == WATER) { alb = vec3(0.03, 0.06, 0.07); rough = 0.08; }
  else if (id == WOOL) { alb = mix(vec3(0.36, 0.33, 0.28), vec3(0.66, 0.62, 0.54), vLook[2].r) * mix(0.52, 1.08, smoothstep(0.0, 0.2, abs(vnoise(b * 27.0) - 0.5))) * mix(0.8, 1.05, smoothstep(0.0, 0.18, abs(vnoise(b * 61.0) - 0.5))) * mix(0.62, 1.05, smoothstep(0.35, 0.7, b.y)); sheen = 0.9; thin = 0.1; }
  else if (id == HIDE) { alb = vLook[3].rgb * (0.85 + 0.3 * grit); rough = 0.7; }
  else if (id == ${MT.whale}) { float belly = smoothstep(-0.2, -0.75, b.y + 0.25 * vnoise(b * 1.6)); alb = mix(vec3(0.030, 0.040, 0.052), vec3(0.42, 0.44, 0.44), belly) * (0.8 + 0.4 * vnoise(b * 5.0)); alb = mix(alb, vec3(0.5, 0.48, 0.42), smoothstep(0.78, 0.86, vnoise(b * 7.0)) * step(2.0, b.z) * 0.7); rough = 0.16; }
  else if (id == DARK) { alb = vec3(0.012); }
  else if (id == STONE) { alb = mix(vec3(0.16, 0.155, 0.15), vec3(0.3, 0.29, 0.27), blotch) * (0.8 + 0.4 * grit); alb = mix(alb, vec3(0.02), smoothstep(0.62, 0.45, length(b.xz)) * 0.8); }
  else if (id == GLOW) { float e = smoothstep(0.35, 0.75, vnoise(b * 13.0 + vec3(0.0, uTime * 0.25, 0.0))); alb = vec3(0.02); emit = (uHead.z > 4.5 ? mix(vec3(0.5, 0.05, 0.01), vec3(1.0, 0.42, 0.1) * 6.0, e) : vec3(1.0, 0.45, 0.12) * 14.0) * vLook[6].w; }
  bool cloth = id == CLOTH_A || id == CLOTH_B || id == CLOTH_C || id == LINEN || id == ZONE_A || id == ZONE_B;
  if (cloth) alb *= (0.80 + 0.4 * blotch) * (0.9 + 0.2 * grit);
  // the road's dust on hems and shoes; soot, dust and water after what happened to them
  float low = smoothstep(0.34, 0.03, b.y) * (id == HAIR ? 0.0 : 0.6), dust = clamp(vLook[7].w * (0.4 + 0.9 * blotch), 0.0, 1.0); if (id != EYE && id != ${MT.whale} && id != GLOW) { alb = mix(alb, vec3(0.20, 0.15, 0.092), clamp(low * (0.3 + 0.7 * grit) + dust * 0.75, 0.0, 0.9)); float wet = vLook[1].w; alb *= mix(1.0, 0.5, wet); rough = mix(rough, 0.3, wet * 0.8); }
  float nv = clamp(dot(n, v), 0.0, 1.0); alb += sheen * (alb * 0.9 + 0.03) * pow(1.0 - nv, 3.0) * 0.5;
  vec3 c = litSurface(vP, n, alb, rough, thin, ao) + emit;
  o = vec4(applyAir(c, vP), vLook[4].w);
}`;

interface Lod { vao: WebGLVertexArrayObject; depth: WebGLVertexArrayObject; count: number; mesh?: Baked }
/** What the drawing needs to know about one figure. */
export interface Actor { row: number; kind: number; x: number; y: number; z: number; r: number; on: boolean }

export class Figures {
  readonly data = new Float32Array(WIDE * ROWS * 4);
  readonly all: Actor[] = [];
  /** Distances at which the finer meshes give way. */
  near = 6.5; mid = 22; far = 210;
  private lods: Array<Array<Lod | null>> = LEVELS.map((n) => Array.from({ length: n }, () => null));
  private tex: WebGLTexture; private prog: Program; private depth: Program; private planes = new Float32Array(24); private dirty = new Uint8Array(ROWS + 1);
  private ids = new Uint16Array(ROWS); private bins: number[][] = []; private list: WebGLBuffer; // who is drawn, all levels one after the other: one small upload per pass
  readonly drawable: Drawable;

  constructor(private gl: GL, private r: Renderer) {
    this.prog = new Program(gl, VS(false), FS(r.litGlsl), 'folk'); this.depth = new Program(gl, VS(true), '#version 300 es\nprecision mediump float; void main() {}', 'folk-depth');
    this.list = gl.createBuffer()!; this.tex = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, WIDE, ROWS);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.drawable = { name: 'folk', opaque: (f, m) => this.opaque(f, m), shadow: (f, m) => this.shadow(f, m) };
  }
  /** A finished mesh from the worker. */
  load(s: Sewn): void { const k = KINDS.indexOf(s.what as (typeof KINDS)[number]); if (k >= 0) this.lods[k][s.level] = this.upload(s.mesh); }
  get ready(): boolean { return this.lods[0][2] !== null && this.lods[1][2] !== null && this.lods[2][2] !== null; }

  private upload(m: Baked): Lod {
    const gl = this.gl, vb = gl.createBuffer()!, ib = gl.createBuffer()!;
    const make = (full: boolean): WebGLVertexArrayObject => {
      const vao = gl.createVertexArray()!; gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
      gl.enableVertexAttribArray(2); gl.vertexAttribIPointer(2, 4, gl.UNSIGNED_BYTE, STRIDE, 16); gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, STRIDE, 20); gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 4, gl.UNSIGNED_BYTE, true, STRIDE, 24);
      if (full) { gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.INT_2_10_10_10_REV, true, STRIDE, 12); gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 2, gl.FLOAT, false, STRIDE, 28); }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.list); gl.enableVertexAttribArray(6); gl.vertexAttribIPointer(6, 1, gl.UNSIGNED_SHORT, 2, 0); gl.vertexAttribDivisor(6, 1); return vao;
    };
    gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, m.vtx, gl.STATIC_DRAW);
    const vao = make(true); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.idx, gl.STATIC_DRAW); const depth = make(false); gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return { vao, depth, count: m.idx.length, mesh: m };
  }
  private thin: Array<Array<Lod | null>> = LEVELS.map(() => []);
  /** The coarsest mesh of a kind with fewer corners; built the first time a weak card asks for it. */
  private lighter(kind: number, step: number): Lod | null {
    const have = this.thin[kind][step]; if (have !== undefined) return have; const from = this.lods[kind][LEVELS[kind] - 1], m = from?.mesh; if (!m) return null;
    const f = new Float32Array(m.vtx), b = new Uint8Array(m.vtx), n = new Int32Array(m.vtx), big = kind === 3 ? 1.3 : 1, oct = (v: number): number => (((v << 22) >> 22) > 0 ? 1 : 0) | (((v << 12) >> 22) > 0 ? 2 : 0) | (((v << 2) >> 22) > 0 ? 4 : 0);
    // Only corners of the same cloth, the same garment and the same side of it may meet.
    const idx = clustered((i) => [f[i * 9], f[i * 9 + 1], f[i * 9 + 2]], (i) => b[i * STRIDE + 24] * 65536 + b[i * STRIDE + 26] * 256 + (step ? 0 : oct(n[i * 9 + 3])), m.vertices, m.idx, THIN_CELL[step] * big);
    return (this.thin[kind][step] = this.upload({ ...m, idx }));
  }

  /** This row changed. */
  touch(row: number): void { this.dirty[row] = 1; }
  /** Carry a figure along without working out its pose again. */
  shift(row: number, bones: number, x: number, y: number, z: number): void { const D = this.data; let o = row * WIDE * 4 + 3; for (let b = 0; b < bones; b++, o += 12) { D[o] += x; D[o + 4] += y; D[o + 8] += z; } this.dirty[row] = 1; }
  flush(): void { // rows in one go where they are close together
    const gl = this.gl, d = this.dirty; let from = -1, last = -1; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    for (let r = 0; r <= ROWS; r++) { if (d[r] && r < ROWS) { d[r] = 0; if (from < 0) from = r; last = r; } else if (from >= 0 && (r - last > 12 || r === ROWS)) { gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, from, WIDE, last - from + 1, gl.RGBA, gl.FLOAT, this.data, from * WIDE * 4); from = -1; } }
  }

  private pass(p: Program, f: Frame, vp: Mat4, shadow: boolean, planes: Float32Array): void {
    const gl = this.gl, e = f.cam.pos, q = f.lean ? 0.34 : f.quality === 'low' ? 0.6 : f.quality === 'medium' ? 0.8 : 1, n1 = this.near * q, n2 = this.mid * q, zoomed = Math.tan(f.cam.fovY / 2) / 0.5, bins = this.bins; for (const b of bins) if (b) b.length = 0;
    for (const a of this.all) {
      if (!a.on || !seen(planes, a.x, a.y, a.z, a.r)) continue; const d = Math.hypot(a.x - e[0], a.y - e[1], a.z - e[2]) * zoomed, big = a.kind === 4 ? 8 : 1; if (d > this.far * big) continue;
      let l = a.kind < 3 ? (d < n1 ? 0 : d < n2 ? 1 : 2) : a.kind === 3 ? (d < n2 ? 0 : 1) : 0; if (shadow && a.kind < 3) l = Math.min(2, l + 1); const set = this.lods[a.kind]; const thin = d > THIN_FROM[1] ? 1 : 0; if (f.lean && a.kind < 4 && l === LEVELS[a.kind] - 1 && (d > THIN_FROM[0] || shadow) && this.lighter(a.kind, thin)) { (bins[a.kind * BINS + 3 + thin] ??= []).push(a.row); continue; } if (!set[l]) { l = set.findIndex((x) => x); if (l < 0) continue; } (bins[a.kind * BINS + l] ??= []).push(a.row);
    }
    let n = 0; for (const b of bins) if (b?.length) { this.ids.set(b, n); n += b.length; } if (!n) return;
    p.m4('uVP', vp).tex('uRig', 0, this.tex); gl.bindBuffer(gl.ARRAY_BUFFER, this.list); gl.bufferData(gl.ARRAY_BUFFER, this.ids, gl.STREAM_DRAW, 0, n); n = 0;
    for (let k = 0; k < bins.length; k++) {
      const b = bins[k]; if (!b?.length) continue; const kind = (k / BINS) | 0, lv = k % BINS, l = lv < 3 ? this.lods[kind][lv]! : this.lighter(kind, lv - 3)!, g = BUILDS[kind]; if (!shadow) { p.f('uNear', g && lv < 2 ? 1 : 0); if (g) p.f('uHead', g.y(1.465), g.head, kind); else p.f('uHead', 1.465, 1, kind); }
      gl.bindVertexArray(shadow ? l.depth : l.vao); gl.vertexAttribIPointer(6, 1, gl.UNSIGNED_SHORT, 2, n * 2); n += b.length; gl.drawElementsInstanced(gl.TRIANGLES, l.count, gl.UNSIGNED_INT, 0, b.length);
    }
    gl.bindVertexArray(null);
  }
  private opaque(f: Frame, vp: Mat4): void { if (!this.ready) return; const p = this.prog.use(); this.r.bindLit(p, f); p.f('uFine', f.lean ? 0.0035 : 0.02); this.gl.disable(this.gl.CULL_FACE); this.pass(p, f, vp, false, frustum(f.viewProj, this.planes)); this.gl.enable(this.gl.CULL_FACE); }
  private shadow(f: Frame, vp: Mat4): void { if (!this.ready) return; const pl = frustum(vp, this.planes); pl[19] += 200; this.pass(this.depth.use(), f, vp, true, pl); }
}
