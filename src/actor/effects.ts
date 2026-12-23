/**
 * What the explorer leaves in the world: jet flames, dust, spray, footprints, the glow of the lantern and of a fast return from space.
 * Small numbers of everything, drawn carefully: flames and the entry sheath are marched volumes, puffs are lit like the ground is.
 */
import type { Bus, Drawable, Frame, Renderer } from '../contracts';
import { FULLSCREEN_VS, Program, whenReady, type GL } from '../gl/gl';
import { add, cross, dot, len, mad, mul, norm, sub, tangent, type Mat4, type Vec3 } from '../math';
import type { Animator } from './animate';
import { type Body, surfaceOf, type Surface } from './body';
import type { Dangle } from './dangle';
import { B, J } from './explorer';
import { damp, lerp, qrot, ramp, sat, wobble } from './quat';

const MAX = 420, PRINTS = 72, BAND = 3000; // particles, footprints, corners of light ribbons
const PUFF = 0, DROP = 1, SPARK = 2, MOTE = 3, BUBBLE = 4;
interface Bit { on: boolean; p: Vec3; v: Vec3; age: number; life: number; s0: number; s1: number; kind: number; seed: number; c: Vec3; a: number; drag: number; rise: number; floor: number }

const clampTo = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
const DUST: Record<Surface, Vec3> = { sand: [0.56, 0.44, 0.29], grass: [0.3, 0.27, 0.16], rock: [0.36, 0.33, 0.3], snow: [0.86, 0.89, 0.94], water: [0.8, 0.87, 0.92] };
import { DRIFT, loft } from './spells';
export { TOOL_LIGHT } from './spells';

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler3D;
`;
const DEPTH = `uniform highp sampler2D uDepth; uniform vec2 uNF, uPx;
float sceneZ() { float d = texelFetch(uDepth, ivec2(gl_FragCoord.xy), 0).r; return uNF.x * uNF.y / (uNF.y - d * (uNF.y - uNF.x)); }`;

const BIT_VS = `${HEAD}
layout(location=0) in vec4 iA; layout(location=1) in vec4 iB; layout(location=2) in vec4 iC; layout(location=3) in vec4 iD;
uniform mat4 uVP; uniform vec3 uEye, uRt, uUpv, uFw; out vec2 vQ; out vec3 vP; out vec4 vC; flat out vec4 vK; out float vZ;
void main() {
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; int kind = int(iD.x + 0.5); vec3 rt = uRt, up = uUpv; vec2 s = vec2(iA.w);
  if (kind == ${DROP} || kind == ${SPARK}) { vec3 v = iB.xyz; vec2 d = vec2(dot(v, uRt), dot(v, uUpv)); float l = length(d); if (l > 0.05) { d /= l; up = uRt * d.x + uUpv * d.y; rt = uRt * d.y - uUpv * d.x; } s.y *= 1.0 + min(9.0, l * (kind == ${SPARK} ? 0.9 : 0.35)); }
  else { float a = iD.y * 6.2831 + iB.w * (iD.y - 0.5) * 1.6; rt = uRt * cos(a) + uUpv * sin(a); up = uUpv * cos(a) - uRt * sin(a); }
  vP = iA.xyz + rt * q.x * s.x + up * q.y * s.y; vQ = q; vC = iC; vK = vec4(iD.xy, iB.w, iA.w); vZ = dot(vP - uEye, uFw); gl_Position = uVP * vec4(vP, 1.0);
}`;
const bitFs = (lit: string): string => `${HEAD}${lit}
in vec2 vQ; in vec3 vP; in vec4 vC; flat in vec4 vK; in float vZ; out vec4 o; uniform sampler3D uN; uniform vec3 uRt, uUpv, uFw; ${DEPTH}
void main() {
  int kind = int(vK.x + 0.5); float r2 = dot(vQ, vQ); if (r2 >= 1.0) discard;
  float soft = clamp((sceneZ() - vZ) / max(0.02, vK.w * 0.55), 0.0, 1.0) * clamp((vZ - 0.25) * 2.5, 0.0, 1.0); if (soft <= 0.0) discard;
  if (kind == ${SPARK} || kind == ${MOTE}) { float g = pow(1.0 - r2, 3.0); o = vec4(vC.rgb * vC.a * g * soft, 0.0); return; }
  float z = sqrt(1.0 - r2); vec3 n = normalize(uRt * vQ.x + uUpv * vQ.y - uFw * z);
  // one lit colour for all of them; what differs is the normal and how much of it covers the background
  vec3 alb = vC.rgb, add = vec3(0.0); float cover, thin = 0.55, open = 1.0;
  if (kind == ${DROP}) { alb *= 0.7; thin = 0.8; cover = smoothstep(1.0, 0.45, r2); add = vec3(pow(max(dot(n, normalize(uSun - uFw)), 0.0), 60.0) * 6.0); }
  else if (kind == ${BUBBLE}) { alb = vec3(0.9); cover = smoothstep(0.55, 0.95, r2) * smoothstep(1.0, 0.95, r2) + 0.6 * smoothstep(0.12, 0.0, length(vQ - vec2(-0.35, 0.4))); }
  else { // a puff: a ball of noise that is eaten away from the outside as it ages
    vec3 q = vec3(vQ * 0.32, vK.y * 9.0 + vK.z * 0.35) + vK.y; float a1 = textureLod(uN, q, 0.0).r, a2 = textureLod(uN, q * 2.3 + 0.4, 0.0).g, nz = a1 * 0.65 + a2 * 0.35;
    cover = smoothstep(0.0, 0.62, (1.0 - r2) * 1.15 - (1.0 - nz) * (0.55 + 0.9 * vK.z)); n = normalize(normalize(n + (uRt * (a2 - 0.5) + uUpv * (a1 - 0.5)) * 1.3) + normalize(vP) * 0.35); open = mix(0.6, 1.0, cover);
  }
  float a = cover * vC.a * soft; if (a <= 0.002) discard;
  vec3 c = litSurface(vP, n, alb, 1.0, thin, open) * (1.0 + add); o = vec4(applyAir(c, vP) * a, kind == ${BUBBLE} ? a * 0.4 : a);
}`;

const PRINT_VS = `${HEAD}
layout(location=0) in vec4 iA; layout(location=1) in vec4 iB; layout(location=2) in vec4 iC; uniform mat4 uVP; out vec2 vQ; out vec3 vP, vN, vD; flat out vec2 vK;
void main() { vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vec3 n = iB.xyz, f = iC.xyz, s = cross(n, f); vQ = q * vec2(0.095, 0.19) + vec2(0.0, 0.055);
  vP = iA.xyz + s * vQ.x * iC.w + f * vQ.y + n * 0.012; vN = n; vD = f; vK = vec2(iA.w, iB.w); gl_Position = uVP * vec4(vP, 1.0); gl_Position.z -= 0.00004 * gl_Position.w; }`;
const printFs = (lit: string): string => `${HEAD}${lit}
in vec2 vQ; in vec3 vP, vN, vD; flat in vec2 vK; out vec4 o;
float sole(vec2 p) { float a = length(p - vec2(0.0, -0.03)) - 0.049, b = length(p - vec2(0.004, 0.118)) - 0.058, c = length(p - vec2(0.002, 0.142)) - 0.051, w = max(abs(p.x) - 0.038, abs(p.y - 0.04) - 0.08);
  float k = 0.03, h = max(k - abs(a - min(b, c)), 0.0); a = min(a, min(b, c)) - h * h / (4.0 * k); h = max(0.02 - abs(a - w), 0.0); return min(a, w) - h * h / 0.08; }
float deep(vec2 p) { float d = sole(p), in_ = smoothstep(0.006, -0.012, d), rim = exp(-pow((d - 0.011) / 0.009, 2.0)), arch = 1.0 - 0.8 * smoothstep(0.028, 0.02, abs(p.y - 0.034));
  return -in_ * arch * (0.8 + 0.2 * smoothstep(0.2, 0.3, abs(fract(p.y * 46.0) - 0.5))) + 0.35 * rim; }
void main() { float e = 0.004, h = deep(vQ), hx = deep(vQ + vec2(e, 0.0)) - h, hy = deep(vQ + vec2(0.0, e)) - h; vec3 s = cross(vN, vD);
  vec3 n = normalize(vN - (s * hx + vD * hy) * 1.5); float a = vK.x * smoothstep(0.0, 0.12, abs(h)); if (a < 0.004) discard;
  // light on the dented ground against light on the flat ground: brighter on the far rim, darker in the hollow
  float mu = max(dot(vN, uSun), 0.0), sh = sunShadow(vP), g = length(vP) - 300.0; vec3 sunE = lit_sunE(max(g, 0.0), dot(normalize(vP), uSun)) * sh, sky = lit_sky(g, dot(normalize(vP), uSun), 0.0) + vec3(0.004, 0.006, 0.012), W = vec3(0.3, 0.6, 0.1);
  float base = dot(sunE * mu + sky, W), dent = dot(sunE * max(dot(n, uSun), 0.0) + sky * (1.0 + 0.55 * min(h, 0.0)), W);
  for (int i = 0; i < 6; i++) { if (float(i) >= uLitA.w) break; vec3 L = uLP[i].xyz - vP; float d2 = dot(L, L), x2 = d2 / (uLP[i].w * uLP[i].w); if (x2 >= 1.0) continue; L *= inversesqrt(d2 + 1e-4); float at = (1.0 - x2) * (1.0 - x2) / (1.0 + 14.0 * x2) * dot(uLC[i].rgb, W); base += at * max(dot(vN, L), 0.0); dent += at * max(dot(n, L), 0.0); }
  float k = dent / max(1e-5, base) * (1.0 + 0.16 * min(h, 0.0)); o = k < 1.0 ? vec4(0.0, 0.0, 0.0, (1.0 - k) * a) : vec4((sunE * mu + sky) * 0.5 * min(k - 1.0, 0.8) * a * vK.y, 0.0); }`;

/** A box around a jet (or around the whole body), its inside marched in the pixel shader. */
const BOX_VS = `${HEAD}
uniform mat4 uVP; uniform vec4 uJ[8]; uniform vec3 uBox; out vec3 vP; flat out int vI;
void main() {
  int i = gl_InstanceID, k = gl_VertexID; vec3 o = uJ[i * 2].xyz, w = uJ[i * 2 + 1].xyz, u = normalize(cross(abs(w.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0), w)), v = cross(w, u);
  int f = k / 6, c = k % 6; vec2 q = c == 0 ? vec2(-1, -1) : c == 1 || c == 3 ? vec2(1, -1) : c == 2 || c == 5 ? vec2(-1, 1) : vec2(1, 1); if (c == 4) q = vec2(1, 1);
  float s = f % 2 == 0 ? 1.0 : -1.0; q.x *= s; vec3 p = f < 2 ? vec3(s, q.x, q.y) : f < 4 ? vec3(q.y, s, q.x) : vec3(q.x, q.y, s);
  vec3 h = vec3(uBox.x, uBox.x, 0.5 * (uBox.z - uBox.y)); p = p * h + vec3(0.0, 0.0, 0.5 * (uBox.y + uBox.z)); vP = o + u * p.x + v * p.y + w * p.z; vI = i; gl_Position = uVP * vec4(vP, 1.0);
}`;
const BOX_FS = `${HEAD}
in vec3 vP; flat in int vI; out vec4 o; uniform vec4 uJ[8]; uniform vec3 uBox, uEye, uFw; uniform float uT, uSpace; uniform int uMode, uSteps; uniform sampler3D uN; ${DEPTH}
void main() {
  vec3 a = uJ[vI * 2].xyz, w = uJ[vI * 2 + 1].xyz, u = normalize(cross(abs(w.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0), w)), v = cross(w, u); float pw = uJ[vI * 2].w;
  vec3 dw = normalize(vP - uEye), e = uEye - a, ro = vec3(dot(e, u), dot(e, v), dot(e, w)), rd = vec3(dot(dw, u), dot(dw, v), dot(dw, w));
  vec3 lo = vec3(-uBox.x, -uBox.x, uBox.y), hi = vec3(uBox.x, uBox.x, uBox.z), t1 = (lo - ro) / rd, t2 = (hi - ro) / rd, tn = min(t1, t2), tf = max(t1, t2);
  float t0 = max(max(tn.x, max(tn.y, tn.z)), 0.0), te = min(min(tf.x, min(tf.y, tf.z)), sceneZ() / max(1e-3, dot(dw, uFw))); if (te <= t0) discard;
  float dt = (te - t0) / float(uSteps), j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uT * 7.13); vec3 sum = vec3(0.0); float len = uBox.z;
  for (int i = 0; i < uSteps; i++) {
    vec3 p = ro + rd * (t0 + (float(i) + j) * dt); float r = length(p.xy);
    if (uMode == 0) { // boot jet: a needle of white fire, shock diamonds, a ragged orange tail
      float z = p.z / len; if (z < 0.0 || z > 1.0) continue;
      float n = textureLod(uN, vec3(p.xy * 2.6 + a.xy, p.z * 1.5 - uT * 5.5 + float(vI) * 0.37), 0.0).g, n2 = textureLod(uN, vec3(p.xy * 6.0, p.z * 3.5 - uT * 9.0), 0.0).a;
      float rb = mix(0.021, 0.096 + 0.30 * uSpace, pow(z, 0.8)) * (1.0 - 0.55 * z * z), edge = r / rb + (n - 0.5) * 3.4 * z + (n2 - 0.5) * 1.9 * z, body = smoothstep(1.0, 0.1, edge) * pow(1.0 - z, 1.5) * (0.55 + 0.9 * n);
      float rc = 0.0105 * (1.0 + 0.4 * uSpace) * sqrt(max(0.0, 1.0 - z * 1.25)) + 1e-4, core = exp(-r * r / (rc * rc)) * exp(-z * (4.6 - 2.4 * uSpace)) * (1.0 + 0.95 * cos(p.z * 62.0) * exp(-p.z * 3.2));
      vec3 hot = mix(vec3(1.0, 0.24, 0.045), vec3(1.0, 0.60, 0.22), body * body), cold = vec3(0.30, 0.46, 1.0);
      sum += (mix(hot * 58.0, cold * 9.0, uSpace) * body * body + mix(vec3(1.0, 0.86, 0.66), vec3(0.75, 0.86, 1.0), uSpace) * core * 420.0) * dt * pw;
    } else { // coming home fast: a bow shock ahead of the body, streaming back into a tail
      float z = p.z; float sh = 0.62 * sqrt(max(0.0, z + 0.95)) * (1.0 + 0.10 * z), d = r - sh, th = 0.10 + 0.11 * max(0.0, z);
      float ang = atan(p.y, p.x), n = textureLod(uN, vec3(ang * 0.477 + 0.02 * z, z * 0.10 - uT * 3.1, 0.3), 0.0).r, n2 = textureLod(uN, vec3(ang * 1.432, z * 0.23 - uT * 5.7, 0.7), 0.0).g, st = pow(clamp(n * 0.9 + n2 * 0.5 - 0.22, 0.0, 1.4), 2.4);
      float tail = smoothstep(uBox.z, 0.5, z), nose = smoothstep(0.9, -0.9, z), g = exp(-d * d / (th * th)) * (nose * 1.3 + tail * st * 1.9) + 0.22 * tail * exp(-r * r * 2.2) * st;
      sum += mix(vec3(1.0, 0.22, 0.05), vec3(1.0, 0.70, 0.42), clamp(nose * 0.9 + st * 0.35, 0.0, 1.0)) * g * tail * dt * pw * 5.2;
    }
  }
  o = vec4(min(sum, vec3(90.0)), 0.0);
}`;
const GLOW_VS = `${HEAD}
uniform mat4 uVP; uniform vec4 uAt; uniform vec3 uRt, uUpv, uEye, uFw; out vec2 vQ; out float vZ; void main() { vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vQ = q; vec3 p = uAt.xyz + (uRt * q.x + uUpv * q.y) * uAt.w; vZ = dot(uAt.xyz - uEye, uFw); gl_Position = uVP * vec4(p, 1.0); }`;
const GLOW_FS = `${HEAD}
in vec2 vQ; in float vZ; out vec4 o; uniform vec3 uCol; uniform float uSoft, uStar; ${DEPTH}
void main() { float r2 = dot(vQ, vQ); if (r2 >= 1.0) discard; float g = (1.0 - r2); g = g * g * (0.12 + 0.88 / (1.0 + 34.0 * r2));
  if (uStar > 0.0) { float r = sqrt(r2); g = pow(1.0 - r, 3.6) * 0.16 + (1.0 - r2) * (1.0 - r2) * 0.8 / (1.0 + 110.0 * r2); vec2 a = abs(vQ), b = abs(vec2(vQ.x + vQ.y, vQ.x - vQ.y)) * 0.7071; float k = pow(1.0 - sqrt(r2), 2.2); g += uStar * k * (0.5 * exp(-a.x * 60.0) + exp(-a.y * 60.0) + 0.3 * k * (exp(-b.x * 46.0) + exp(-b.y * 46.0))); } o = vec4(uCol * g * clamp((sceneZ() - vZ) / uSoft + 1.0, 0.0, 1.0), 0.0); }`;
/** Bands of light that always face the eye: the thread from the lantern, its trail, veins in the soil. */
const BAND_VS = `${HEAD}
layout(location=0) in vec3 aP; layout(location=1) in vec2 aT; layout(location=2) in vec3 aC; uniform mat4 uVP; uniform vec3 uEye, uFw; out vec2 vT; out vec3 vC; out float vZ;
void main() { vT = aT; vC = aC; vZ = dot(aP - uEye, uFw); gl_Position = uVP * vec4(aP, 1.0); }`;
const BAND_FS = `${HEAD}
in vec2 vT; in vec3 vC; in float vZ; out vec4 o; uniform float uT; uniform sampler3D uN; ${DEPTH}
void main() {
  float e = abs(vT.y), k = 1.0 - e, soft = clamp((sceneZ() - vZ) * 6.0 + 0.6, 0.0, 1.0) * clamp((vZ - 0.2) * 3.0, 0.0, 1.0); if (soft <= 0.0) discard;
  float a = textureLod(uN, vec3(vT.x * 0.31 - uT * 1.9, vT.y * 0.05, uT * 0.21), 0.0).a, b = textureLod(uN, vec3(vT.x * 1.7 - uT * 5.3, 0.4 + vT.y * 0.08, 0.7), 0.0).b, run = 0.45 + 2.6 * pow(smoothstep(0.45, 0.85, a), 2.0) + 1.6 * pow(smoothstep(0.55, 0.9, b), 2.0);
  float core = exp(-e * e * 34.0), halo = k * k * k * 0.22, m = max(vC.r, max(vC.g, vC.b));
  o = vec4((mix(vC, vec3(m), 0.34) * core * run + vC * halo * (0.6 + 0.4 * run)) * soft, 0.0);
}`;
const NOISE_FS = `${HEAD}
in vec2 vUv; out vec4 o; uniform float uZ;
float h(vec3 p, float n) { p = mod(p, n); p = fract(p * 0.1031 + 0.11); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float v(vec3 p, float n) { p *= n; vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h(i, n), h(i + vec3(1,0,0), n), f.x), mix(h(i + vec3(0,1,0), n), h(i + vec3(1,1,0), n), f.x), f.y), mix(mix(h(i + vec3(0,0,1), n), h(i + vec3(1,0,1), n), f.x), mix(h(i + vec3(0,1,1), n), h(i + vec3(1,1,1), n), f.x), f.y), f.z); }
void main() { vec3 p = vec3(vUv, uZ); float a = v(p, 4.0) * 0.5 + v(p + 0.3, 8.0) * 0.3 + v(p + 0.7, 16.0) * 0.2, b = v(p + 0.5, 5.0) * 0.5 + v(p + 0.1, 10.0) * 0.3 + v(p + 0.9, 20.0) * 0.2;
  o = vec4(1.0 - abs(2.0 * a - 1.0) * 1.35, b, a, v(p, 16.0) * 0.6 + v(p + 0.2, 24.0) * 0.4); }`;

export class Effects {
  readonly drawable: Drawable;
  private bits: Bit[] = Array.from({ length: MAX }, () => ({ on: false, p: [0, 0, 0], v: [0, 0, 0], age: 0, life: 1, s0: 1, s1: 1, kind: 0, seed: 0, c: [1, 1, 1], a: 1, drag: 1, rise: 0, floor: 0 }) as Bit);
  private next = 0;
  private data = new Float32Array(MAX * 16);
  private count = 0;
  private prints: Array<{ p: Vec3; n: Vec3; f: Vec3; mirror: number; age: number; strength: number; bright: number }> = [];
  private printData = new Float32Array(PRINTS * 12);
  private due = { jet: 0, slide: 0, breath: 0, bubble: 0, cast: 0, mote: 0, wake: 0 };
  private jets = new Float32Array(32);
  private jetPower = 0;
  private sheath = new Float32Array(8);
  private heat = 0;
  private space = 0;
  private orb: { at: Vec3; up: Vec3; side: Vec3; way: Vec3; c: Vec3; age: number; paper: boolean } | null = null; // the light he let go
  private glows: Array<{ at: Vec3; size: number; color: Vec3; soft: number; star?: number }> = [];
  private band = new Float32Array(BAND * 8);
  private corners = 0;
  private trail: Array<{ p: Vec3; age: number; k: number }> = [];
  private veins: Vec3[][] = [];
  private veined = 0; // s since they began to run
  private soak = 0;
  private thread = 0;
  private threadAge = 0;
  private threadTo: Vec3 = [0, 0, 0];
  private seed = 1;
  private vao: Record<'bits' | 'prints' | 'none' | 'band', WebGLVertexArrayObject>;
  private bandBuf: WebGLBuffer;
  private buf: WebGLBuffer;
  private printBuf: WebGLBuffer;
  private noise: WebGLTexture;
  private pBit: Program; private pPrint: Program; private pBox: Program; private pGlow: Program; private pBand: Program;

  constructor(private gl: GL, private r: Renderer, private bus: Bus) {
    this.pBit = new Program(gl, BIT_VS, bitFs(r.litGlsl), 'explorer-bits'); this.pPrint = new Program(gl, PRINT_VS, printFs(r.litGlsl), 'explorer-prints');
    this.pBox = new Program(gl, BOX_VS, BOX_FS, 'explorer-fire'); this.pGlow = new Program(gl, GLOW_VS, GLOW_FS, 'explorer-glow'); this.pBand = new Program(gl, BAND_VS, BAND_FS, 'explorer-band');
    this.noise = gl.createTexture()!;
    { const p = new Program(gl, FULLSCREEN_VS, NOISE_FS, 'explorer-noise'); whenReady(() => this.bake(p.use(), 32)); }
    this.buf = gl.createBuffer()!; this.printBuf = gl.createBuffer()!;
    const inst = (b: WebGLBuffer, size: number, n: number): WebGLVertexArrayObject => {
      const v = gl.createVertexArray()!;
      gl.bindVertexArray(v); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, size, gl.DYNAMIC_DRAW);
      for (let i = 0; i < n; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, n * 16, i * 16); gl.vertexAttribDivisor(i, 1); }
      return v;
    };
    const band = gl.createVertexArray()!; this.bandBuf = gl.createBuffer()!;
    gl.bindVertexArray(band); gl.bindBuffer(gl.ARRAY_BUFFER, this.bandBuf); gl.bufferData(gl.ARRAY_BUFFER, this.band.byteLength, gl.DYNAMIC_DRAW);
    for (const [i, n, o] of [[0, 3, 0], [1, 2, 12], [2, 3, 20]] as const) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 32, o); }
    this.vao = { band, bits: inst(this.buf, this.data.byteLength, 4), prints: inst(this.printBuf, this.printData.byteLength, 3), none: gl.createVertexArray()! };
    gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    bus.on('splash', (e) => this.splash(e.pos, e.size));
    this.drawable = { name: 'explorer-effects', transparent: (f, m) => this.draw(f, m) };
  }

  private bake(p: Program, n: number): void {
    const gl = this.gl, t = this.noise, fb = gl.createFramebuffer()!, vao = gl.createVertexArray()!;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_3D, t); gl.texStorage3D(gl.TEXTURE_3D, 1, gl.RGBA8, n, n, n);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, n, n); gl.bindVertexArray(vao);
    for (let z = 0; z < n; z++) { gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, z); p.f('uZ', (z + 0.5) / n); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.bindVertexArray(null); gl.deleteVertexArray(vao);
  }

  // ------------------------------------------------------------------------------------------------ births

  private rnd(): number { this.seed = (Math.imul(this.seed, 1664525) + 1013904223) | 0; return (this.seed >>> 0) / 4294967296; }
  private spread(k: number): Vec3 { return [(this.rnd() * 2 - 1) * k, (this.rnd() * 2 - 1) * k, (this.rnd() * 2 - 1) * k]; }
  private spawn(b: Partial<Bit> & { p: Vec3; v: Vec3 }): void {
    const o = this.bits[this.next];
    this.next = (this.next + 1) % MAX;
    Object.assign(o, { on: true, age: 0, life: 1, s0: 0.1, s1: 0.4, kind: PUFF, seed: this.rnd(), c: [1, 1, 1], a: 0.5, drag: 2.5, rise: 0.25, floor: 0 }, b);
  }
  /** Dust rolling outwards over the ground. */
  private ring(at: Vec3, up: Vec3, n: number, speed: number, size: number, c: Vec3, a: number, life = 1.4): void {
    const t = norm(tangent(Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], up)), b = cross(up, t), o = this.rnd() * 6.28;
    for (let i = 0; i < n; i++) {
      const k = o + (i / n) * Math.PI * 2 + (this.rnd() - 0.5) * 0.7, d = mad(mul(t, Math.cos(k)), b, Math.sin(k)), s = speed * (0.55 + 0.7 * this.rnd());
      this.spawn({ p: mad(mad(at, d, 0.24 + 0.22 * this.rnd()), up, 0.04), v: mad(mul(d, s), up, s * (0.04 + 0.13 * this.rnd())), life: life * (0.6 + 0.7 * this.rnd()), s0: size * (0.35 + 0.3 * this.rnd()), s1: size * (1.2 + 1.1 * this.rnd()), c: mul(c, 0.85 + 0.3 * this.rnd()) as Vec3, a, drag: 3.2, rise: 0.22 });
    }
  }
  private splash(at: Vec3, size: number): void {
    const up = norm(at), t = norm(tangent(Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], up)), b = cross(up, t), n = Math.round(12 + 62 * size), v = 1.6 + 6.2 * Math.sqrt(size), floor = len(at) - 0.1;
    for (let i = 0; i < n; i++) {
      const k = this.rnd() * 6.283, crown = i % 3, d = mad(mul(t, Math.cos(k)), b, Math.sin(k)), s = v * (0.6 + 0.6 * this.rnd());
      this.spawn({ kind: DROP, p: mad(at, d, 0.15 + 0.3 * size * this.rnd()), v: mad(mul(d, s * (crown ? 0.42 : 0.16)), up, s * (crown ? 0.8 : 1.15)), life: 1.6, s0: 0.012 + 0.03 * this.rnd() * (0.5 + size), s1: 0.01, c: [0.75, 0.85, 0.9], a: 0.8, drag: 0.35, rise: -13, floor });
    }
    this.ring(mad(at, up, 0.02), up, Math.round(5 + 12 * size), 0.8 + 2.6 * size, 0.22 + 0.5 * size, [0.82, 0.88, 0.92], 0.4, 0.8);
  }

  // ------------------------------------------------------------------------------------------------ per frame

  update(dt: number, f: Frame, body: Body, an: Animator, d: Dangle, lamp: number): void {
    const p = body.info, up = p.up, fwd = p.heading, g = body.ground, here = surfaceOf(g, up), tint = DUST[here], v = p.vel, speed = body.speed, near = f.zoom < 0.45;
    this.space = ramp(70, 190, body.altitude); this.glows.length = 0; // even if the last picture was never drawn

    // steps: a small kick of dust behind the heel, and a print where the ground takes one
    for (const s of an.prints) {
      const i = an.feet[0].planted && len(sub(an.feet[0].at, s.at)) < 0.02 ? 0 : 1, n = s.surface === 'grass' ? (s.speed > 5 ? 1 : 0) : Math.round(1 + s.speed * 0.45);
      if (near) for (let k = 0; k < n; k++) this.spawn({ p: mad(mad(s.at, fwd, -0.05 + 0.1 * this.rnd()), up, 0.03), v: add(add(mul(fwd, -0.12 * s.speed * this.rnd()), mul(up, 0.25 + 0.05 * s.speed * this.rnd())), this.spread(0.22)), life: 0.5 + 0.5 * this.rnd(), s0: 0.05, s1: 0.2 + 0.022 * s.speed, c: DUST[s.surface], a: s.surface === 'water' ? 0.35 : 0.3, drag: 3.5 });
      if (s.surface === 'water' && near) for (let k = 0; k < 3 + s.speed; k++) this.spawn({ kind: DROP, p: mad(s.at, up, 0.05 + body.depth), v: add(add(mul(up, 1 + 1.6 * this.rnd()), mul(fwd, 0.3 * s.speed * this.rnd())), this.spread(0.9)), life: 0.9, s0: 0.01 + 0.014 * this.rnd(), s1: 0.008, c: [0.75, 0.85, 0.9], a: 0.75, drag: 0.4, rise: -13, floor: len(s.at) + body.depth - 0.05 });
      if (s.surface === 'sand' || s.surface === 'snow') {
        this.prints.push({ p: [...s.at], n: an.feet[i].n, f: an.feet[i].dir, mirror: i === 0 ? 1 : -1, age: 0, strength: s.surface === 'snow' ? 0.95 : 0.8, bright: s.surface === 'snow' ? 0.5 : 0.8 });
        if (this.prints.length > PRINTS) this.prints.shift();
      }
    }
    for (const q of this.prints) q.age += dt;

    if (body.landed > 3.5 && here !== 'water') { const k = sat(body.landed / 26); this.ring(p.pos, up, Math.round(6 + 26 * k), 1.6 + 7.5 * k, 0.17 + 0.3 * k, tint, 0.28 + 0.2 * k, 0.8 + 0.9 * k); } // low and outwards: he stays in sight
    // sliding, skidding, rolling
    const scrape = body.mode === 'ground' ? Math.max(body.slide * sat(speed / 3), body.skid) : body.mode === 'tumble' && body.clearance < 0.15 ? sat(speed / 5) : 0;
    this.due.slide += dt * 26 * scrape;
    while (this.due.slide > 1) { this.due.slide--; if (here !== 'water') this.spawn({ p: add(mad(p.pos, up, 0.05), this.spread(0.16)), v: add(add(mul(v, 0.25), mul(up, 0.5)), this.spread(0.5)), life: 0.9 + 0.5 * this.rnd(), s0: 0.1, s1: 0.55, c: tint, a: 0.34 }); }

    // jets
    const th = body.thrust, along = 1.5 * ramp(8, 24, len(v)) * ramp(-0.5, 0.2, dot(v, body.thrustDir) / Math.max(1, len(v))), push = norm(mad(body.thrustDir, v, along / Math.max(1, len(v)))), // at speed it streams out behind him, but braking blows forwards
      foot = (k: number, x: number): { o: Vec3; w: Vec3 } => {
      const b = k === 0 ? B.footL : B.footR, j = J[b], q = an.rot[b], w = norm([x * 0.1, -0.95, -0.3]), o: Vec3 = [(k === 0 ? 1 : -1) * 0.094 + x * 0.0585, 0.102, -0.05];
      let e = norm(mad(qrot(q, w), push, -2.6)); // the exhaust is steered inside the nozzle: whatever the foot does, it pushes him where he goes,
      const rise = dot(e, up); if (rise > -0.14) e = norm(mad(e, up, (-0.14 - rise) * (1 - this.space))); // and it always carries some of his weight
      return { o: add(p.pos, add(an.pos[b], qrot(q, sub(mad(o, w, 0.06), j)))), w: e };
    };
    this.jetPower = th;
    if (th > 0.02) {
      let c: Vec3 = [0, 0, 0], w: Vec3 = [0, 0, 0];
      for (let i = 0; i < 4; i++) { const n = foot(i >> 1, i & 1 ? 1 : -1); this.jets.set([...n.o, th * (0.86 + 0.2 * wobble(f.time * 27, i)), ...n.w, 0], i * 8); c = mad(c, n.o, 0.25); w = mad(w, n.w, 0.25); }
      w = norm(w);
      const flick = 0.85 + 0.15 * wobble(f.time * 31, 9);
      f.lights.push({ pos: mad(c, w, 0.35), color: mul([1.0, 0.46, 0.17], 5.5 * th * flick) as Vec3, radius: 8 });
      this.glows.push({ at: mad(c, w, 0.12), size: 0.75 * (0.8 + 0.3 * th), color: mul([1.0, 0.42, 0.13], 0.9 * th * flick) as Vec3, soft: 0.4 });
      // blast on the ground below: dust, or spray over water
      const wet = g.water > 0.3, h = body.clearance, k = th * ramp(7.5, 0.8, h) * (near ? 1 : 0);
      this.due.jet += dt * 90 * k;
      while (this.due.jet > 1) {
        this.due.jet--;
        const t = norm(tangent(this.spread(1), up)), at = mad(mad(p.pos, up, -h + 0.06), t, 0.25 + 0.5 * this.rnd()), s = (3 + 6 * this.rnd()) * (0.35 + 0.65 * k);
        if (wet && this.rnd() < 0.6) this.spawn({ kind: DROP, p: at, v: mad(mul(t, s * 0.7), up, 0.8 + 2.2 * this.rnd()), life: 1.1, s0: 0.012 + 0.02 * this.rnd(), s1: 0.01, c: [0.78, 0.87, 0.92], a: 0.7, drag: 0.6, rise: -13, floor: len(at) - 0.08 });
        else this.spawn({ p: at, v: mad(mul(t, s), up, 0.35 + 0.7 * this.rnd()), life: 0.9 + 1.1 * this.rnd(), s0: 0.16, s1: 0.75 + 0.75 * this.rnd(), c: wet ? DUST.water : tint, a: (wet ? 0.26 : 0.34) * k, drag: 2.3, rise: 0.5 });
      }
      if (this.rnd() < dt * 9 * th) this.spawn({ kind: SPARK, p: mad(c, w, 0.5), v: add(add(v, mul(w, 9 + 5 * this.rnd())), this.spread(0.9)), life: 0.18 + 0.25 * this.rnd(), s0: 0.006, s1: 0.002, c: [1, 0.42, 0.1], a: 9, drag: 2.5, rise: -6 });
    }

    // coming back from space
    this.heat = body.heat;
    if (body.heat > 0.01) {
      const w = mul(v, -1 / Math.max(1, len(v))), at = mad(p.pos, up, 1.0);
      this.sheath.set([...at, body.heat, ...w, 0]);
      f.lights.push({ pos: mad(at, w, -1.4), color: mul([1.0, 0.36, 0.12], 60 * body.heat) as Vec3, radius: 16 });
      if (this.rnd() < dt * 60 * body.heat) this.spawn({ kind: SPARK, p: add(mad(at, w, 1.5), this.spread(0.8)), v: mad(add(mul(v, 0.55), this.spread(3)), w, 6), life: 0.5 + 0.5 * this.rnd(), s0: 0.02, s1: 0.006, c: [1, 0.5, 0.2], a: 20, drag: 0.7, rise: -4 });
      if (this.rnd() < dt * 5 * body.heat) this.bus.emit('shake', { amount: 0.05 * body.heat });
    }

    // water: breath under it, ripples of foam on it, drips after it
    if (body.mode === 'swim') {
      const under = body.depth > 1.62;
      if (under) { this.due.bubble += dt * 7; while (this.due.bubble > 1) { this.due.bubble--; const m = add(p.pos, add(an.pos[B.head], qrot(an.rot[B.head], [0, 0.08, 0.13]))); this.spawn({ kind: BUBBLE, p: add(m, this.spread(0.04)), v: add(mul(up, 0.7), this.spread(0.25)), life: 1.5, s0: 0.01 + 0.012 * this.rnd(), s1: 0.03, a: 0.8, drag: 1.5, rise: 1.4 }); } }
      else { this.due.wake += dt * (1.5 + 3.2 * speed); while (this.due.wake > 1) { this.due.wake--; const at = mad(p.pos, up, body.depth + 0.03); this.spawn({ p: add(mad(at, fwd, 0.25), tangent(this.spread(0.35), up)), v: add(mul(v, 0.15), tangent(this.spread(0.4), up)), life: 1.3, s0: 0.08, s1: 0.4, c: [0.85, 0.92, 0.95], a: 0.2, drag: 2, rise: 0 }); } }
    } else if (body.wet > 0.35 && near && this.rnd() < dt * 14 * body.wet) {
      const y = body.wetLine * this.rnd() * 0.9;
      this.spawn({ kind: DROP, p: add(mad(p.pos, up, 0.25 + y), tangent(this.spread(0.22), up)), v: mul(v, 0.8), life: 0.8, s0: 0.006, s1: 0.006, c: [0.75, 0.85, 0.9], a: 0.7, drag: 0.2, rise: -13, floor: len(p.pos) });
    }
    // breath in the cold
    if (body.altitude > 40 && body.altitude < 90 && near && body.mode === 'ground') { this.due.breath += dt / (2.6 - 1.2 * sat(speed / 8)); if (this.due.breath > 1) { this.due.breath = 0; const m = add(p.pos, add(an.pos[B.head], qrot(an.rot[B.head], [0, 0.07, 0.16]))), out = qrot(an.rot[B.head], [0, -0.1, 0.7]); for (let i = 0; i < 4; i++) this.spawn({ p: add(m, this.spread(0.015)), v: add(add(mul(v, 0.8), out), this.spread(0.1)), life: 0.9 + 0.5 * this.rnd(), s0: 0.03, s1: 0.17, c: [0.9, 0.93, 0.97], a: 0.16, drag: 2.2, rise: 0.35 }); } }

    this.corners = 0;
    this.spell(dt, f, body, an, d);

    // lantern: a warm pool of light at night, a spark you can still find from orbit
    const away = len(sub(d.flame, f.cam.pos)), flick = 1 + 0.05 * wobble(f.time * 7, 21) + 0.03 * wobble(f.time * 19, 22);
    if (lamp > 0.02) f.lights.push({ pos: d.flame, color: mul([1.0, 0.56, 0.22], 0.75 * lamp * flick) as Vec3, radius: 12 });
    const px = (2 * away * Math.tan(f.cam.fovY / 2)) / f.height, far = ramp(60, 260, away), size = Math.max(0.2 + 0.24 * lamp, px * (2.4 + 2.2 * far));
    this.glows.push({ at: d.flame, size, color: mul([1.0, 0.58, 0.24], (0.3 * lamp + far * (0.75 + 0.5 * lamp + 0.2 * Math.sin(f.time * 2.1))) * flick) as Vec3, soft: Math.max(0.15, size * 0.5 + away * 0.004 * far) });

    this.advance(dt, f, up);
  }

  // ------------------------------------------------------------------------------------------------ his powers at work

  /** A band of light through these points. Never thinner than a pixel and a bit: beyond that it gets dimmer instead. */
  private ribbon(f: Frame, pts: Vec3[], width: (t: number) => number, c: Vec3, gain: (t: number, s: number) => number): void {
    const n = pts.length, eye = f.cam.pos, px = (2 * Math.tan(f.cam.fovY / 2)) / f.height, o = this.band, far = ramp(0.25, 0.6, f.zoom); // from high up it stays a line of light
    if (n < 2 || this.corners + n * 2 + 2 > BAND) return;
    let s = 0, side: Vec3 = [1, 0, 0];
    const put = (p: Vec3, y: number, g: number): void => { o.set([p[0], p[1], p[2], s, y, c[0] * g, c[1] * g, c[2] * g], this.corners++ * 8); };
    for (let i = 0; i < n; i++) {
      const p = pts[i], t = i / (n - 1), along = sub(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)]), q = cross(along, sub(eye, p)), l = len(q);
      if (l > 1e-6) side = mul(q, 1 / l);
      if (i) s += len(sub(p, pts[i - 1]));
      const w = width(t), least = Math.max(0.2, dot(sub(p, eye), f.cam.fwd)) * px * (1.6 + 0.9 * far), W = Math.max(w, least), g = gain(t, s) * Math.max(0.6 * far, Math.min(1, w / least)), a = mad(p, side, -W), b = mad(p, side, W);
      if (i === 0 && this.corners) { o.copyWithin(this.corners * 8, (this.corners - 1) * 8, this.corners * 8); this.corners++; put(a, -1, 0); } // a seam without area to the band before
      put(a, -1, g); put(b, 1, g);
    }
  }
  /** Smooth line through a few points (Catmull-Rom). */
  private smooth(p: Vec3[], k: number): Vec3[] {
    if (p.length < 3) return p;
    const out: Vec3[] = [];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[Math.max(0, i - 1)], b = p[i], c = p[i + 1], d = p[Math.min(p.length - 1, i + 2)];
      for (let j = 0; j < k; j++) { const t = j / k, t2 = t * t, t3 = t2 * t; out.push([0, 1, 2].map((x) => 0.5 * (2 * b[x] + (c[x] - a[x]) * t + (2 * a[x] - 5 * b[x] + 4 * c[x] - d[x]) * t2 + (3 * b[x] - a[x] - 3 * c[x] + d[x]) * t3)) as Vec3); }
    }
    out.push(p[p.length - 1]);
    return out;
  }

  /** Lantern -> hand -> place: the one chain of light that says "he does it", the same for every power. */
  private spell(dt: number, f: Frame, body: Body, an: Animator, d: Dangle): void {
    const k = an.power, t = an.tale, shot = an.shot, c = an.hue, p = body.info, up = p.up, night = f.omens.reduce((m, o) => (o.kind === 'hole' ? Math.max(m, o.power * ramp(0.7, 0.9, dot(up, o.dir))) : m), 0), day = ramp(-0.08, 0.3, dot(up, f.sun)) * (1 - 0.6 * f.sim.dust) * (1 - 0.9 * Math.min(1, night)), lux = lerp(0.4, 3.2, day), pulse = 1 + 0.1 * wobble(f.time * 17, 40) + 0.05 * wobble(f.time * 37, 41), here = surfaceOf(body.ground, up);
    this.soak = damp(this.soak, shot?.soak ?? 0, shot?.soak ? 7 : 2.2, dt);
    this.thread = damp(this.thread, shot ? (shot.thread ?? 0) * Math.min(1, k) : 0, 20, dt); this.threadAge = this.thread > 0.02 && shot?.thread ? this.threadAge + dt : this.thread > 0.02 ? this.threadAge : 0;
    for (const s of this.trail) s.age += dt;
    const last = t?.tool === 'twister' ? 0.5 : 0.3; // s that the lantern's trail stays in the air
    while (this.trail.length && this.trail[0].age > last) this.trail.shift();
    if (k > 0.12) { const e = this.trail[this.trail.length - 2]; if (e && e.age < 0.007) this.trail.pop(); this.trail.push({ p: [...d.flame], age: 0, k }); } // in slow motion too no more points than the eye needs
    for (const s of an.slams) {
      this.ring(mad(s.at, up, 0.05), up, Math.round(26 * s.power), 5.5 * s.power, 0.34, DUST[here], 0.4, 1.5);
      for (let i = 0; i < 34 * s.power; i++) { const o = norm(tangent(this.spread(1), up)); this.spawn({ kind: SPARK, p: mad(s.at, up, 0.08), v: mad(mul(o, 4 + 7 * this.rnd()), up, 1 + 4.5 * this.rnd()), life: 0.35 + 0.4 * this.rnd(), s0: 0.011, s1: 0.003, c: c as Vec3, a: 9 * lux, drag: 1.8, rise: -13 }); }
      this.bus.emit('shake', { amount: 0.22 * s.power });
    }
    // the feast: the light leaves the lantern, lies between his palms, and rises: slowly like a lantern, then away like a star
    const lent = shot?.loft !== undefined ? 0.3 : 1; // what is left in the lantern meanwhile
    if (shot?.loft !== undefined && (shot.loft === 0 || !this.orb)) this.orb = { at: mul(add(an.palms[0], an.palms[1]), 0.5), up, side: norm(cross(up, an.fwd)), way: t ? norm(tangent(sub(t.at, p.pos), up)) : an.fwd, c: [...c], age: 0, paper: t !== null && f.zoom < 0.4 && len(sub(t.at, p.pos)) < 130 };
    if (this.orb) {
      // (near the feast a paper lantern leaves his hands, src/powers/feast.ts: then this light is its flame, and goes into it)
      const o = this.orb, held = shot?.loft === 0, at = (s: number): Vec3 => o.paper ? mad(o.at, o.up, 0.9 * s) : mad(mad(mad(o.at, o.up, loft(s)), o.way, DRIFT * loft(s)), o.side, 0.13 * s * Math.sin(2.2 * s));
      if (!held) o.age += dt;
      const fade = (o.paper ? ramp(0.55, 0.12, o.age) : ramp(5, 2.8, o.age)) * (held && t ? ramp(0.05, 0.35, t.u) : 1), warm = mad(mul(o.c, 0.8), [1, 0.9, 0.7], 0.25), here = at(o.age), px = (2 * len(sub(here, f.cam.pos)) * Math.tan(f.cam.fovY / 2)) / f.height;
      if (o.age > 5) this.orb = null;
      else {
        this.glows.push({ at: here, size: Math.max(0.42 + 0.5 * Math.min(1, o.age), px * 9), color: mul(warm, 2.4 * lux * fade * pulse) as Vec3, soft: held ? 0.12 : 0.4, star: o.paper ? 0.2 : 0.35 + 0.4 * Math.min(1, o.age) });
        f.lights.push({ pos: here, color: mul(warm, lerp(2.2, 6, day) * fade * pulse) as Vec3, radius: 13 });
        if (o.age > 0.06 && !o.paper) this.ribbon(f, Array.from({ length: 16 }, (_, i) => at(Math.max(0, o.age - 0.6 * (1 - i / 15)))), (u) => 0.01 + 0.05 * u, o.c, (u) => 1.3 * lux * fade * u * u);
      }
    }
    if (k < 0.01 && this.trail.length < 2 && this.soak < 0.01) { this.veins.length = 0; return; }

    // the lantern blazes; a second light from below while he hangs in the air
    // (a whiter light than the glow itself, and from a little further out: his coat keeps its own colour)
    const pale = mad(mul(c, 0.62), [1, 0.92, 0.82], 0.3), off = norm(sub(d.flame, mad(p.pos, up, 1.1)));
    f.lights.push({ pos: mad(d.flame, off, 0.7), color: mul(pale, lerp(1.7, 3.6, day) * k * pulse) as Vec3, radius: 16 });
    if (an.aloft > 0.05) f.lights.push({ pos: mad(p.pos, up, 0.12), color: mul(pale, lerp(0.8, 2.0, day) * k * an.aloft * pulse) as Vec3, radius: 5 });
    const dot1 = (2 * len(sub(d.flame, f.cam.pos)) * Math.tan(f.cam.fovY / 2)) / f.height; // one pixel there, m: from orbit he is still a spark
    // (pale colours carry more light than deep ones: every power's star is as bright as the meteor's red, and the staff stays visible in it)
    const even = Math.min(1, 0.46 / (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]));
    this.glows.push({ at: d.flame, size: Math.max(1.15 + 0.35 * k * even, dot1 * lerp(6 + 5 * k, 15 + 9 * k, ramp(0.4, 0.8, f.zoom))), color: mul(mad(mul(c, 0.9), [1, 1, 1], 0.1), (1.7 + 1.5 * ramp(0.4, 0.8, f.zoom)) * lux * k * lent * even * pulse) as Vec3, soft: 0.5, star: 0.85 });
    for (const h of an.palms) this.glows.push({ at: h, size: 0.3 + 0.05 * wobble(f.time * 13, 4), color: mul(c, 0.85 * lux * k) as Vec3, soft: 0.14 });

    // its trail: whirling draws a ring in the air, hauling down an arc
    if (this.trail.length > 2) {
      const raw = this.trail, pts = this.smooth(raw.map((s) => s.p), 3), at = (u: number): { age: number; k: number } => raw[Math.min(raw.length - 1, Math.round(u * (raw.length - 1)))];
      this.ribbon(f, pts, (u) => 0.008 + 0.055 * sat(1 - at(u).age / last), c as Vec3, (u) => 1.7 * lux * at(u).k * sat(1 - at(u).age / last) ** 2);
    }

    // the thread: thick at the lantern, a hair at the far end, sparks running along it
    if (this.thread > 0.02 && t && shot) {
      const m = f.sim.meteor, A = shot.palm !== undefined ? an.palms[shot.palm] : d.flame, B: Vec3 = shot.sky ? (t.after > 0 && t.work ? t.work : m ? m.pos : mad(A, norm(mad(up, an.fwd, 0.4)), 140)) : mad(t.at, up, 0.3);
      this.threadTo = this.threadAge <= dt * 1.5 ? B : ([0, 1, 2].map((i) => damp(this.threadTo[i], B[i], 18, dt)) as Vec3);
      const T = this.threadTo, D = sub(T, A), dist = len(D), arch = shot.sky ? 0 : 0.09 * dist + 0.5, slack = shot.sky && t.u < 0.36 ? 1 : 0.35, grown = ramp(0, 0.14, this.threadAge), pts: Vec3[] = [], sd = norm(cross(D, up)), hi = norm(cross(sd, D)), N = 52;
      for (let i = 0; i < N; i++) {
        const u = (i / (N - 1)) ** 1.7 * grown, w = Math.sin(Math.PI * Math.min(1, u * 1.02)) * slack, amp = Math.min(1.6, 0.012 * dist + 0.05);
        pts.push(mad(mad(mad(mad(A, D, u), up, arch * 4 * u * (1 - u)), sd, w * amp * wobble(u * 9 - f.time * 6, 50)), hi, w * amp * wobble(u * 8 + f.time * 5, 51)));
      }
      const g = 2.4 * lux * this.thread * k * pulse;
      this.ribbon(f, pts, (u) => lerp(0.055, 0.014, u ** 0.45) * (0.8 + 0.2 * k), c as Vec3, (u) => g * lerp(1, 0.3, u));
      const tip = pts[N - 1];
      if (grown < 1 || !shot.sky) this.glows.push({ at: tip, size: Math.max(0.35, 0.02 * dist), color: mul(c, 1.1 * lux * this.thread) as Vec3, soft: 0.6 });
      if (!shot.sky && t.held && this.threadAge < 1.2) f.lights.push({ pos: mad(t.at, up, 2.2), color: mul(c, lerp(1.5, 9, day) * this.thread * (1 - ramp(0.5, 1.2, this.threadAge))) as Vec3, radius: 14 });
      this.due.cast += dt * 46 * k;
      const v0 = mul(norm(sub(pts[3], pts[0])), clampTo(dist / 0.4, 14, 70));
      while (this.due.cast > 1) { this.due.cast--; this.spawn({ kind: SPARK, p: add(A, this.spread(0.05)), v: add(v0, this.spread(2.2)), life: 0.22 + 0.2 * this.rnd(), s0: 0.012, s1: 0.004, c: c as Vec3, a: 6 * lux, drag: 0.6, rise: 0 }); }
    } else this.due.cast = 0;

    // motes drawn up round him, embers circling the hands
    this.due.mote += dt * k * (16 + 74 * an.aloft) * (f.zoom < 0.4 ? 1 : 0);
    while (this.due.mote > 1) {
      this.due.mote--;
      if (this.rnd() < 0.35) { const h = an.palms[this.rnd() < 0.5 ? 0 : 1], o = norm(this.spread(1)); this.spawn({ kind: MOTE, p: mad(h, o, 0.12 + 0.1 * this.rnd()), v: add(add(mul(o, -0.45), mul(cross(o, up), 1.3)), add(p.vel, mul(up, 0.35))), life: 0.4 + 0.35 * this.rnd(), s0: 0.011, s1: 0.003, c: c as Vec3, a: 3.2 * lux, drag: 1.5, rise: 0.4 }); }
      else { const o = tangent(this.spread(1), up), r = 0.25 + 0.75 * this.rnd(); this.spawn({ kind: this.rnd() < 0.5 ? MOTE : SPARK, p: mad(mad(p.pos, norm(o), r), up, 0.05 + 0.3 * this.rnd()), v: add(mul(up, 1.6 + 3.6 * this.rnd()), mul(cross(up, norm(o)), 1.4 * this.rnd())), life: 0.45 + 0.5 * this.rnd(), s0: 0.008 + 0.007 * this.rnd(), s1: 0.002, c: c as Vec3, a: 3.2 * lux, drag: 1.1, rise: 1.5 }); }
    }

    // light running out of the hand into the soil: veins that creep over the ground
    if (shot?.soak && !this.veins.length && t) {
      const from = t.tool === 'life' || t.tool === 'seed' ? an.palms[1] : mad(p.pos, an.fwd, 0.5), left = cross(up, an.fwd); this.veined = 0;
      for (let i = 0; i < 13; i++) {
        let a = (i / 13) * Math.PI * 2 + (this.rnd() - 0.5) * 0.3, q = tangent(sub(from, p.pos), up); const path: Vec3[] = [], steps = 13 + Math.floor(9 * this.rnd()) + (Math.cos(a) > 0.3 ? 7 : 0);
        for (let j = 0; j < steps; j++) { const at = norm(add(p.pos, q)), h = f.sim.ground(at); path.push(mul(at, 300 + h.h + h.water + 0.035)); a += (this.rnd() - 0.5) * 0.85; q = add(q, mul(add(mul(an.fwd, Math.cos(a)), mul(left, Math.sin(a))), 0.26 + 0.02 * j)); }
        this.veins.push(this.smooth(path, 2));
      }
    }
    if (this.veins.length) {
      this.veined += dt;
      if (this.soak < 0.01) this.veins.length = 0;
      const front = 0.3 + 7.5 * this.veined ** 0.8;
      this.veins.forEach((v, i) => this.ribbon(f, v, (u) => 0.1 * (1 - u) + 0.016, c as Vec3, (u, s) => 0.5 * lux * this.soak * ramp(front, front - 1.1, s) * (1 - 0.75 * u) * (0.35 + 0.95 * (0.5 + 0.5 * Math.sin(s * 2.3 - f.time * 8.5 + i * 1.7)) ** 3)));
      const h = t && (t.tool === 'life' || t.tool === 'seed') ? an.palms[1] : mad(p.pos, an.fwd, 0.5);
      f.lights.push({ pos: mad(h, up, 0.25), color: mul(c, lerp(1.6, 8, day) * this.soak * pulse) as Vec3, radius: 7 });
    }
  }

  private advance(dt: number, f: Frame, up: Vec3): void {
    let n = 0;
    const o = this.data, list: Array<{ b: Bit; z: number }> = [];
    for (const b of this.bits) {
      if (!b.on) continue;
      b.age += dt;
      if (b.age >= b.life) { b.on = false; continue; }
      const k = Math.exp(-b.drag * dt);
      b.v = mad(mul(b.v, k), up, b.rise * dt); b.p = mad(b.p, b.v, dt);
      if (b.floor && len(b.p) < b.floor) { b.on = false; continue; }
      list.push({ b, z: dot(sub(b.p, f.cam.pos), f.cam.fwd) });
    }
    list.sort((a, b) => b.z - a.z);
    for (const { b } of list) {
      const t = b.age / b.life, grow = 1 - (1 - t) ** 2.2, s = b.s0 + (b.s1 - b.s0) * grow, fade = b.kind === PUFF ? Math.min(1, t * 9) * (1 - t) ** 1.3 : b.kind === SPARK || b.kind === MOTE ? 1 - t * t : Math.min(1, (1 - t) * 4);
      o.set([b.p[0], b.p[1], b.p[2], s, b.v[0], b.v[1], b.v[2], t, b.c[0], b.c[1], b.c[2], b.a * fade, b.kind, b.seed, 0, 0], n * 16);
      n++;
    }
    this.count = n;
  }

  // ------------------------------------------------------------------------------------------------ drawing

  private common(p: Program, f: Frame, m: Mat4): Program {
    const c = f.cam;
    p.use().m4('uVP', m);
    const rt = norm(cross(c.fwd, c.up));
    p.v3('uEye', c.pos).v3('uRt', rt).v3('uUpv', cross(rt, c.fwd)).v3('uFw', c.fwd).f('uNF', c.near, c.far).tex('uDepth', 0, this.r.sceneDepth);
    return p;
  }
  private draw(f: Frame, m: Mat4): void {
    const gl = this.gl, away = len(sub(f.cam.pos, f.player.pos));
    if (this.prints.length && away < 60) {
      let n = 0;
      for (const q of this.prints) { const a = q.strength * ramp(75, 45, q.age); if (a > 0) { this.printData.set([...q.p, a, ...q.n, q.bright, ...q.f, q.mirror], n * 12); n++; } }
      if (n) {
        this.r.bindLit(this.pPrint.use(), f); this.common(this.pPrint, f, m);
        gl.bindVertexArray(this.vao.prints); gl.bindBuffer(gl.ARRAY_BUFFER, this.printBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.printData, 0, n * 12);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
      }
    }
    if (this.count && away < 400) {
      this.r.bindLit(this.pBit.use(), f); this.common(this.pBit, f, m).tex('uN', 1, this.noise, gl.TEXTURE_3D);
      gl.bindVertexArray(this.vao.bits); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, this.count * 16);
      gl.disable(gl.DEPTH_TEST);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
      gl.enable(gl.DEPTH_TEST);
    }
    if ((this.jetPower > 0.02 || this.heat > 0.01) && away < 400) {
      const p = this.common(this.pBox, f, m).tex('uN', 1, this.noise, gl.TEXTURE_3D).f('uT', f.time % 97).f('uSpace', this.space);
      gl.bindVertexArray(this.vao.none); gl.disable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); gl.cullFace(gl.FRONT);
      if (this.jetPower > 0.02) {
        gl.uniform4fv(gl.getUniformLocation(p.prog, 'uJ'), this.jets);
        const L = (0.42 + 0.75 * this.jetPower) * (1 + 0.8 * this.space);
        p.f('uBox', 0.13 + 0.34 * this.space, 0, L).i('uMode', 0).i('uSteps', 18);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, 4);
      }
      if (this.heat > 0.01) {
        gl.uniform4fv(gl.getUniformLocation(p.prog, 'uJ'), this.sheath);
        p.f('uBox', 2.6, -1.3, 9.5).i('uMode', 1).i('uSteps', 30);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, 1);
      }
      gl.cullFace(gl.BACK); gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST);
    }
    if (this.corners) {
      this.common(this.pBand, f, m).tex('uN', 1, this.noise, gl.TEXTURE_3D).f('uT', f.time % 97);
      gl.bindVertexArray(this.vao.band); gl.bindBuffer(gl.ARRAY_BUFFER, this.bandBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.band, 0, this.corners * 8);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.drawArrays(gl.TRIANGLE_STRIP, 0, this.corners); gl.enable(gl.DEPTH_TEST);
    }
    if (this.glows.length) {
      const p = this.common(this.pGlow, f, m), at = gl.getUniformLocation(p.prog, 'uAt');
      gl.bindVertexArray(this.vao.none); gl.disable(gl.DEPTH_TEST);
      for (const g of this.glows) { gl.uniform4f(at, g.at[0], g.at[1], g.at[2], g.size); p.v3('uCol', g.color).f('uSoft', g.soft).f('uStar', g.star ?? 0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
      gl.enable(gl.DEPTH_TEST);
    }
    gl.bindVertexArray(null);
    this.glows.length = 0;
  }
  clear(): void { for (const b of this.bits) b.on = false; this.prints.length = this.trail.length = this.veins.length = 0; this.thread = this.soak = 0; this.orb = null; }
}
