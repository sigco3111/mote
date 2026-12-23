/**
 * GPU particles: one ring buffer advanced by transform feedback. The CPU only names emitters; birth, flight, bouncing on the live
 * terrain and floating on the live water all happen in the vertex shader.
 */
import { type Frame, R, type Renderer } from '../contracts';
import { Program, type GL } from '../gl/gl';
import type { Mat4, Vec3 } from '../math';
import { bindVeils, NO_VEILS, VEIL_GLSL, type Veils } from './veil';
import { NOISE_GLSL } from '../sim/noise';

export const SPARK = 0, SMOKE = 1, DUST = 2, FLAME = 3, EMBER = 4, CLOD = 5, DROP = 6, STEAM = 7, SEED = 8, FLASH = 9, SPRAY = 10;
/** Birth places: ball around pos; disc on the ground; ring on the ground; line pos..pos+vel; burning ground only; hot wet ground only. */
export const BALL = 0, DISC = 1, RING = 2, LINE = 3, FIRES = 4, BOIL = 5, SHORE = 6;

export interface Emitter {
  kind: number;
  shape: number;
  count: number;
  pos: Vec3; // point, or any vector whose direction names the ground point
  size: number; // spatial size of the birth place, m
  vel: Vec3; // base velocity
  spread: number; // random speed added in every direction, m/s
  up?: number; // speed along local up (random 40..100 %), m/s
  out?: number; // speed away from the axis (DISC, RING), m/s
  life: number;
  scale: number; // particle size, m
  heat?: number;
  tint?: number; // dust colour: 0 = soil, 1 = pale rock
}

const MAX_E = 48;
const PRE = `#version 300 es
precision highp float; precision highp int; precision highp samplerCube; precision highp sampler3D;
`;

export class Particles {
  private buf: WebGLBuffer[] = [];
  private vaoIn: WebGLVertexArrayObject[] = [];
  private vaoDraw: WebGLVertexArrayObject[] = [];
  private tf: WebGLTransformFeedback;
  private step: Program;
  private loc = new Map<string, WebGLUniformLocation | null>();
  private soft: Program;
  private glow: Program;
  private solid: Program;
  private cur = 0;
  private head = 0;
  private queue: Emitter[] = [];
  private aliveUntil = -1;
  private high = 1e9; // slots in use since nothing was alive (weak card: only those are moved and drawn)
  private frame = 0;

  constructor(private gl: GL, private r: Renderer, private noise: WebGLTexture, readonly max = 65536) {
    const step = `${PRE}
layout(location = 0) in vec4 a0; layout(location = 1) in vec4 a1; layout(location = 2) in vec4 a2;
out vec4 v0, v1, v2;
uniform samplerCube uSurf, uLife; uniform float uDt, uTime; uniform vec3 uWind; uniform vec4 uHome; uniform int uN, uMax, uFrame;
uniform ivec4 uRange[${MAX_E}]; uniform vec4 uPos[${MAX_E}], uVel[${MAX_E}], uPar[${MAX_E}], uPar2[${MAX_E}];
${NOISE_GLSL}
vec3 curl(vec3 p) { // a cheap swirl, only sines
  return vec3(sin(p.y * 1.7 + p.z) + cos(p.z * 2.3 - p.x), sin(p.z * 1.9 + p.x) + cos(p.x * 2.1 - p.y), sin(p.x * 1.6 + p.y) + cos(p.y * 2.2 - p.z)) * 0.5;
}
void main() {
  gl_Position = vec4(0.0); int id = gl_VertexID; v0 = a0; v1 = a1; v2 = a2;
  for (int e = 0; e < uN; e++) {
    int k = id - uRange[e].x; if (k < 0) k += uMax;
    if (k >= uRange[e].y) continue;
    vec3 h = hash3(ivec3(id, uFrame, e)), g = hash3(ivec3(id + 77777, uFrame, e + 31)), s = normalize(hash3(ivec3(id + 5555, uFrame, e + 77)) * 2.0 - 1.0 + 1e-4);
    int kind = uRange[e].z, shape = uRange[e].w; vec3 p = uPos[e].xyz, v = uVel[e].xyz; float size = uPos[e].w, life = uPar[e].x * (0.55 + 0.75 * g.x), scale = uPar[e].y * (0.6 + 0.8 * g.y), ok = 1.0;
    vec3 up = normalize(p), t = normalize(cross(abs(up.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0), up)), b = cross(up, t);
    if (shape == ${BALL}) p += s * size * pow(h.x, 0.333);
    else if (shape == ${LINE}) { p += v * uDt * h.x + s * size * sqrt(h.y); v *= 0.0; v += uPar2[e].x * up; }
    else {
      float a = h.x * 6.2831853, q = shape == ${RING} ? size * (0.94 + 0.12 * h.y) : size * sqrt(h.y); vec3 o = t * cos(a) + b * sin(a);
      vec3 d = normalize(up + o * q / ${R}.0); vec4 f = texture(uSurf, d); p = d * (${R}.0 + f.r + max(f.g, 0.0) + 0.05); v += normalize(o - d * dot(o, d)) * uPar2[e].y * (0.5 + 0.7 * g.z); up = d;
      if (kind == ${DUST} || kind == ${CLOD}) ok = step(f.g, 0.15);
      if (shape == ${FIRES}) { vec4 l = texture(uLife, d); ok = step(0.2 + 0.25 * h.z, f.b) * max(step(0.10, l.r) * step(f.b, 0.9), step(0.985, h.x) * step(0.6, f.b)) * step(f.g, 0.1); }
      if (shape == ${BOIL}) ok = step(0.12, f.b) * step(0.01, f.g);
      if (shape == ${SHORE}) ok = step(0.35 + 0.4 * h.z, f.a) * step(0.1, f.g);
    }
    v += up * uPar2[e].x * (0.4 + 0.6 * h.z) * (shape == ${LINE} ? 0.0 : 1.0) + s * uVel[e].w * (0.3 + 0.7 * g.z);
    v0 = vec4(p, uDt * h.y); v1 = vec4(v, ok > 0.5 ? life : -1.0); v2 = vec4(scale, float(kind) + 0.5 * uPar2[e].z, h.z * 100.0, uPar[e].z);
  }
  if (v0.w >= v1.w) { v1.w = -1.0; return; }
  vec3 p = v0.xyz, v = v1.xyz, up = normalize(p); float r = length(p); int kind = int(v2.y); float age = v0.w / v1.w, sc = v2.x, alt = r - ${R}.0, air = exp(-max(alt, 0.0) / 90.0);
  float grav = 14.0, drag = 0.05, lift = 0.0, wob = 0.0, wind = 0.0;
  if (kind == ${SPARK}) { drag = 0.25; }
  else if (kind == ${SMOKE}) { grav = 0.0; drag = 1.1; lift = 3.2 * (1.0 - age) + v2.w * 5.0; wob = 1.5; wind = 1.0; }
  else if (kind == ${DUST}) { grav = 0.6; drag = 1.7; wob = 0.9; wind = 0.8; }
  else if (kind == ${FLAME}) { grav = 0.0; drag = 2.2; lift = 9.0; wob = 2.2; wind = 0.7; }
  else if (kind == ${EMBER}) { grav = 0.7; drag = 0.9; lift = 2.4 * (1.0 - age); wob = 3.4; wind = 1.0; }
  else if (kind == ${DROP}) { drag = 0.12; }
  else if (kind == ${SPRAY}) { grav = 7.0; drag = 0.8; wind = 0.4; }
  else if (kind == ${STEAM}) { grav = 0.0; drag = 1.0; lift = 3.8 * (1.0 - age * 0.6); wob = 1.2; wind = 1.0; }
  else if (kind == ${SEED}) { grav = 9.0; drag = 0.5; wob = 1.2; }
  else if (kind == ${FLASH}) { grav = 0.0; }
  vec3 w = cross(uWind, up) * 3.2 * wind * smoothstep(0.0, 8.0, alt + 2.0);
  v += uDt * (up * (lift - grav) + (w - v) * drag * air + wob * curl(p * 0.23 + v2.z + uTime * 0.35));
  if (uHome.w > 0.0 && (kind == ${SMOKE} || kind == ${DUST} || kind == ${EMBER} || kind == ${STEAM} || kind == ${FLAME})) { // time runs backwards: smoke and embers are drawn home
    vec3 q = uHome.xyz - p; float L = max(length(q), 1.0); if (L < 130.0) { v = mix(v, q / L * min(44.0, 8.0 + L * 0.8) + cross(q / L, up) * 13.0, min(1.0, uDt * 4.0 * uHome.w)); v0.w += uDt * uHome.w * (0.8 + 4.0 * smoothstep(16.0, 4.0, L)); } }
  p += v * uDt; v0.w += uDt;
  // Ground and water.
  if (kind != ${FLASH}) {
    vec3 d = normalize(p); vec4 f = texture(uSurf, d); float top = ${R}.0 + f.r + max(f.g, 0.0), under = top + (kind == ${SMOKE} || kind == ${DUST} || kind == ${STEAM} ? sc * 0.25 : 0.0) - length(p);
    if (under > 0.0) {
      p += d * under; float vn = dot(v, d);
      if (kind == ${DROP} || kind == ${SPRAY} || kind == ${SEED}) { if (vn < 0.0) v1.w = min(v1.w, v0.w + 0.06); v *= 0.2; }
      else if (kind == ${SPARK} || kind == ${CLOD}) { v -= d * vn * 1.32; v *= 0.62; if (f.g > 0.1) v1.w = min(v1.w, v0.w + 0.1); }
      else { v -= d * min(vn, 0.0); }
    }
  }
  if (kind == ${SPARK} || kind == ${EMBER} || kind == ${FLAME}) v2.w = max(0.0, v2.w - uDt * 0.35 * v2.w);
  v0.xyz = p; v1.xyz = v;
}`;
    this.step = new Program(gl, step, '#version 300 es\nprecision highp float; out vec4 o; void main() { o = vec4(0.0); }', 'particles step', ['v0', 'v1', 'v2']);
    const zero = new Float32Array(max * 12);
    for (let i = 0; i < max; i++) zero[i * 12 + 7] = -1;
    for (let i = 0; i < 2; i++) {
      const b = gl.createBuffer()!, attr = (vao: WebGLVertexArrayObject, div: number): WebGLVertexArrayObject => {
        gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, b);
        for (let k = 0; k < 3; k++) { gl.enableVertexAttribArray(k); gl.vertexAttribPointer(k, 4, gl.FLOAT, false, 48, k * 16); gl.vertexAttribDivisor(k, div); }
        return vao;
      };
      gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, zero, gl.DYNAMIC_COPY);
      this.buf.push(b); this.vaoIn.push(attr(gl.createVertexArray()!, 0)); this.vaoDraw.push(attr(gl.createVertexArray()!, 1));
    }
    gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.tf = gl.createTransformFeedback()!;

    const vs = (pick: string): string => `${PRE}
layout(location = 0) in vec4 a0; layout(location = 1) in vec4 a1; layout(location = 2) in vec4 a2;
uniform mat4 uVP; uniform vec3 uEye, uRight, uUp; uniform float uPix;
out vec2 vQ; out vec4 vA; out vec3 vP; flat out vec4 vK; flat out vec3 vC;
${VEIL_GLSL}
void main() {
  int kind = int(a2.y); float age = a0.w / max(a1.w, 1e-3);
  if (a1.w < 0.0 || age >= 1.0 || !(${pick})) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vec3 p = a0.xyz, x = uRight, y = uUp; float s = a2.x;
  if (kind == ${SMOKE}) s *= 0.55 + 2.6 * sqrt(age); else if (kind == ${DUST}) s *= 0.6 + 2.2 * sqrt(age); else if (kind == ${STEAM}) s *= 0.5 + 2.8 * sqrt(age);
  else if (kind == ${FLAME}) s *= (0.55 + 0.9 * age) * smoothstep(0.0, 0.12, age); else if (kind == ${FLASH}) s *= 0.4 + 0.6 * sqrt(age);
  float dist = distance(p, uEye), px = dist * uPix; float w = kind == ${DROP} || kind == ${CLOD} || kind == ${SPARK} ? s * smoothstep(0.5, 3.0, dist) : s, fade = 1.0; // a drop that passes the lens does not become a disc as wide as the picture
  if (kind == ${SPARK} || kind == ${DROP} || kind == ${EMBER} || kind == ${SEED} || kind == ${CLOD}) { // never thinner than a pixel: dim instead
    float m = px * 0.75; if (kind == ${DROP}) { w = min(w, m * 5.0); fade = smoothstep(0.6, 2.2, dist); } if (kind == ${SPARK}) w = min(w, m * 4.0); if (w < m) { fade *= (w / m) * (w / m); w = m; } // water never swells into a disc before the lens
    if (kind == ${SPARK} || kind == ${DROP}) {
      vec3 v = a1.xyz, view = normalize(p - uEye); vec3 al = v - view * dot(v, view); float l = length(al);
      if (l > 0.5) { y = al / l; x = normalize(cross(y, view)); float len = max(w, min(l * (kind == ${SPARK} ? 0.028 : 0.042), m * 90.0)); p += y * q.y * (len - w); fade *= w / len * 0.6 + 0.4; }
    }
  } else { float a = a2.z * 6.28 + (kind == ${FLAME} ? 0.0 : age * (fract(a2.z * 7.1) - 0.5) * 1.6); if (kind == ${FLAME}) { y = normalize(mix(uUp, normalize(p), 0.8)); x = normalize(cross(y, p - uEye)); } else { x = uRight * cos(a) + uUp * sin(a); y = uUp * cos(a) - uRight * sin(a); } }
  if (kind != ${FLASH}) fade *= veil(uEye, p); // dust and fire in front of it
  p += (x * q.x + y * q.y) * w; vQ = q; vP = p; vC = a0.xyz; vA = vec4(age, fade, w, dist); vK = vec4(float(kind), fract(a2.y) * 2.0, a2.z, a2.w);
  gl_Position = uVP * vec4(p, 1.0);
}`;
    const depth = `
uniform sampler2D uDepth; uniform mat4 uInv; uniform vec2 uRes;
float room(float soft) { // 0 at the surface behind .. 1 when further than soft in front of it
  vec2 uv = gl_FragCoord.xy / uRes; float z = texture(uDepth, uv).r; if (z >= 1.0) return 1.0;
  vec4 q = uInv * vec4(uv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0); return clamp((distance(q.xyz / q.w, uCam) - distance(vP, uCam)) / soft, 0.0, 1.0);
}`;
    const FS = `${PRE}${r.litGlsl}
in vec2 vQ; in vec4 vA; in vec3 vP; flat in vec4 vK; flat in vec3 vC; out vec4 o; uniform vec3 uRight, uUp; uniform sampler3D uNoise; ${depth}
/** Next to fire, the blue of the sky in the shadows of smoke turns lilac: keep its brightness, drop the hue. */
vec3 ashen(vec3 c) { return mix(c, dot(c, vec3(0.32, 0.52, 0.16)) * vec3(1.06, 1.0, 0.92), 0.72); }
vec3 ember(float t) { return vec3(1.0, 0.30, 0.055) * t + vec3(1.0, 0.62, 0.20) * t * t * 1.6 + vec3(0.7, 0.8, 0.9) * t * t * t * t * 1.4; }
`;
    this.soft = new Program(gl, vs(`kind == ${SMOKE} || kind == ${DUST} || kind == ${STEAM} || kind == ${SPRAY}`), `${FS}
void main() {
  float r2 = dot(vQ, vQ); if (r2 > 1.0) discard; int kind = int(vK.x); float age = vA.x, w = vA.z, z = sqrt(1.0 - r2);
  vec3 view = normalize(vP - uCam), n = uRight * vQ.x + uUp * vQ.y - view * z;
  // The folds belong to the place, not to the puff: neighbours share them and read as one body. Scale steps by octaves with the size.
  vec3 q = vC + n * w * 0.8 - normalize(vC) * uTime * 0.35; float L = log2(max(w, 0.2)), l = floor(L), f = 0.34 * exp2(-l), k = L - l;
  vec4 a = mix(textureLod(uNoise, q * f, 0.0), textureLod(uNoise, q * f * 0.5, 0.0), k), b = mix(textureLod(uNoise, q * f * 2.9 + a.g * 0.1, 0.0), textureLod(uNoise, q * f * 1.45 + a.g * 0.1, 0.0), k);
  float den = (1.0 - r2) * 1.30 + (a.r - 0.5) * 2.4 + (b.r - 0.5) * 1.2 - 0.34 - age * age * 0.55;
  float al = smoothstep(0.0, 0.62, den) * smoothstep(0.0, 0.08, age) * smoothstep(1.0, 0.55, age);
  vec3 alb = kind == ${SMOKE} ? mix(vec3(0.045, 0.041, 0.038), vec3(0.17, 0.16, 0.152), smoothstep(0.0, 0.8, age)) : kind == ${DUST} ? mix(vec3(0.30, 0.22, 0.14), vec3(0.42, 0.38, 0.33), vK.y) : vec3(kind == ${STEAM} ? 0.64 : 0.90);
  al *= kind == ${SMOKE} ? 0.80 : kind == ${DUST} ? 0.55 : kind == ${STEAM} ? 0.40 : 0.6;
  al *= vA.y * room(w * 0.6 + 0.2) * smoothstep(0.3, 1.0, vA.w / (w * 1.5 + 0.8)); if (al < 0.003) discard;
  n = normalize(n + (vec3(a.g, a.a, b.g) - 0.5) * 2.2);
  float fold = smoothstep(0.30, 0.66, a.r * 0.7 + b.r * 0.3);
  vec3 c = litSurface(vC + n * w * 0.3, n, alb, 1.0, kind == ${SMOKE} ? 0.25 : 0.65, 0.35 + 0.65 * fold); if (kind == ${SMOKE} || kind == ${DUST}) c = ashen(c);
  float hot = vK.w * smoothstep(0.42, 0.0, age); if (kind == ${SMOKE} && hot > 0.01) c += ember(hot * (0.35 + 1.1 * (1.0 - fold))) * 2.2 * hot;
  o = vec4(applyAir(c, vP) * al, al);
}`, 'soft particles');
    this.glow = new Program(gl, vs(`kind == ${SPARK} || kind == ${FLAME} || kind == ${EMBER} || kind == ${SEED} || kind == ${FLASH}`), `${FS}
void main() {
  float r2 = dot(vQ, vQ); int kind = int(vK.x); float age = vA.x, seed = vK.z, k; vec3 c;
  if (kind == ${FLAME}) {
    vec2 u = vQ * vec2(1.15, 1.0); float y = u.y * 0.5 + 0.5; vec3 q = vec3(u.x * 0.16, u.y * 0.12 - uTime * 0.34, seed * 0.31 + uTime * 0.05);
    float n = textureLod(uNoise, q, 0.0).r * 0.65 + textureLod(uNoise, q * vec3(2.6, 2.1, 2.0) - vec3(0.0, uTime * 0.25, 0.0), 0.0).b * 0.35;
    float w = mix(0.85, 0.12, y * y), f = 1.0 - abs(u.x + (n - 0.5) * 0.9 * y) / w; f = min(f, smoothstep(-1.0, -0.55, u.y) * 1.2);
    f = clamp(f * 1.1 + (n - 0.62) * 1.9 - y * 0.55, 0.0, 1.0) * smoothstep(1.0, 0.4, age); k = f * room(0.7) * vA.y; if (k < 0.004) discard;
    c = ember(0.35 + f * 0.95) * 2.6 * k; o = vec4(applyAir(c, vP), k * 0.25); return;
  }
  if (r2 > 1.0) discard;
  if (kind == ${FLASH}) { // the first instant: a small core, spears of light of uneven length, a thin shell running ahead
    float r = sqrt(r2), e = 1.0 - age; vec3 u = vec3(vQ / max(r, 1e-3), 0.0);
    float a = textureLod(uNoise, u * 0.31 + seed, 0.0).r, b = textureLod(uNoise, u * 1.15 + seed, 0.0).r, d = textureLod(uNoise, vec3(vQ * 1.6, seed + uTime), 0.0).r;
    float ray = smoothstep(0.44, 0.74, a * 0.55 + b * 0.45), core = exp(-r2 * 210.0) * 3.0 + 0.0035 / (r2 + 0.004) * (0.35 + 0.65 * ray) * (1.0 - r) * (1.0 - r); // no milk over the whole picture
    float spear = ray * ray * exp(-r * mix(9.0, 2.6, ray)) * smoothstep(0.02, 0.12, r) * 0.55, rim = r - 0.16 - 0.66 * sqrt(age), shell = exp(-rim * rim * 2600.0) * (0.10 + 0.9 * smoothstep(0.42, 0.66, d)) * 0.16;
    k = (core + spear + shell) * e * e * smoothstep(1.0, 0.7, r); o = vec4(mix(ember(0.8), vec3(1.9, 1.75, 1.6), smoothstep(0.35, 0.02, r)) * vK.w * k, 0.0); return;
  }
  k = (1.0 - r2) * vA.y; if (kind == ${SPARK}) k = exp(-4.5 * vQ.x * vQ.x) * pow(vQ.y * 0.5 + 0.5, 1.6) * smoothstep(1.0, 0.8, r2) * 1.5 * vA.y; // the bright end flies ahead of a fading tail
  if (kind == ${SEED}) { float tw = 0.7 + 0.3 * sin(uTime * 9.0 + seed); c = mix(vec3(0.55, 1.0, 0.35), vec3(1.0, 0.95, 0.55), fract(seed)) * 6.0 * tw * smoothstep(1.0, 0.7, age); }
  else { float t = vK.w * smoothstep(1.0, 0.35, age) * (kind == ${EMBER} ? 0.55 + 0.45 * sin(uTime * 7.0 + seed * 6.0) : 1.0); c = kind == ${EMBER} ? ember(t) * 7.0 : mix(vec3(1.0, 0.30, 0.06), vec3(1.0, 0.70, 0.34), min(t, 1.0)) * 9.0 * t * t; }
  o = vec4(c * k, 0.0);
}`, 'glow particles');
    this.solid = new Program(gl, vs(`kind == ${CLOD} || kind == ${DROP}`), `${FS}
void main() {
  float r2 = dot(vQ, vQ); int kind = int(vK.x);
  vec4 lump = vec4(0.5);
  if (kind == ${CLOD}) { // a lump of earth, not a disc: ragged outline, faces that catch the light differently
    lump = textureLod(uNoise, vec3(vQ * 0.24, vK.z * 0.17), 0.0); vec4 crumb = textureLod(uNoise, vec3(vQ * 0.62, vK.z * 0.29), 0.0); if (r2 > 0.05 + lump.r * 1.15 + (crumb.r - 0.5) * 0.7) discard; lump = mix(lump, crumb, 0.45);
  }
  else if (r2 > 1.0) discard;
  vec3 view = normalize(vP - uCam), n = normalize(uRight * vQ.x + uUp * vQ.y - view * sqrt(max(0.05, 1.0 - r2)) + (lump.gar - 0.5) * 3.4);
  float al = vA.y * smoothstep(1.0, 0.9, vA.x) * (kind == ${DROP} ? 0.62 * (1.0 - r2) : 1.0);
  vec3 c = kind == ${DROP} ? litSurface(vC, n, vec3(0.62, 0.74, 0.80), 0.15, 0.85, 1.0) : litSurface(vC, n, mix(vec3(0.095, 0.062, 0.036), vec3(0.155, 0.128, 0.102), vK.y) * (0.6 + 0.8 * lump.r), 0.95, 0.0, 0.8);
  if (kind == ${CLOD}) c += ember(vK.w * smoothstep(0.5, 0.0, vA.x) * smoothstep(0.62, 0.38, lump.r) * 1.6) * 3.0;
  o = vec4(applyAir(c, vP) * al, al);
}`, 'solid particles');
  }

  emit(e: Emitter): void { if (e.count >= 1 && this.queue.length < MAX_E) this.queue.push(e); }

  update(f: Frame, wind: Vec3): void {
    const gl = this.gl;
    if (f.dt <= 0 || (!this.queue.length && f.time > this.aliveUntil)) { this.queue.length = 0; return; }
    if (!f.lean) this.high = this.max; else if (f.time > this.aliveUntil) this.head = this.high = 0; this.high = Math.min(this.high, this.max);
    const loc = (n: string): WebGLUniformLocation | null => { let l = this.loc.get(n); if (l === undefined) this.loc.set(n, (l = gl.getUniformLocation(this.step.prog, n))); return l; };
    this.step.use();
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_CUBE_MAP, f.sim.state.surf); gl.uniform1i(loc('uSurf'), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_CUBE_MAP, f.sim.state.life); gl.uniform1i(loc('uLife'), 1);
    gl.uniform1f(loc('uDt'), f.dt); gl.uniform1f(loc('uTime'), f.time % 1000); gl.uniform3fv(loc('uWind'), wind);
    const h = f.omens.find((o) => o.kind === 'mend' && o.phase === 'now' && o.age < 3.2); gl.uniform4f(loc('uHome'), h ? h.dir[0] * R : 0, h ? h.dir[1] * R : 0, h ? h.dir[2] * R : 0, h ? Math.min(1, (h.age - 0.6) * 2) : 0);
    gl.uniform1i(loc('uMax'), this.max); gl.uniform1i(loc('uFrame'), this.frame++ % 100000); gl.uniform1i(loc('uN'), this.queue.length);
    this.queue.forEach((e, i) => {
      const n = Math.min(this.max >> 1, Math.floor(e.count));
      gl.uniform4i(loc(`uRange[${i}]`), this.head, n, e.kind, e.shape);
      gl.uniform4f(loc(`uPos[${i}]`), e.pos[0], e.pos[1], e.pos[2], e.size);
      gl.uniform4f(loc(`uVel[${i}]`), e.vel[0], e.vel[1], e.vel[2], e.spread);
      gl.uniform4f(loc(`uPar[${i}]`), e.life, e.scale, e.heat ?? 0, 0);
      gl.uniform4f(loc(`uPar2[${i}]`), e.up ?? 0, e.out ?? 0, e.tint ?? 0, 0);
      this.high = this.head + n >= this.max ? this.max : Math.max(this.high, this.head + n);
      this.head = (this.head + n) % this.max;
      this.aliveUntil = Math.max(this.aliveUntil, f.time + e.life * 1.35);
    });
    this.queue.length = 0;
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.bindVertexArray(this.vaoIn[this.cur]);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.tf);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, this.buf[1 - this.cur]);
    gl.beginTransformFeedback(gl.POINTS); gl.drawArrays(gl.POINTS, 0, this.high); gl.endTransformFeedback();
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null); gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.disable(gl.RASTERIZER_DISCARD); gl.bindVertexArray(null);
    this.cur = 1 - this.cur;
  }

  /** Soft bodies first, then solid bits, then everything that glows. */
  draw(f: Frame, viewProj: Mat4, inv: Mat4, w: number, h: number, depth: WebGLTexture, veils: Veils = NO_VEILS): void {
    if (f.time > this.aliveUntil) return;
    const gl = this.gl, c = f.cam, right: Vec3 = [c.fwd[1] * c.up[2] - c.fwd[2] * c.up[1], c.fwd[2] * c.up[0] - c.fwd[0] * c.up[2], c.fwd[0] * c.up[1] - c.fwd[1] * c.up[0]];
    const l = Math.hypot(...right); right[0] /= l; right[1] /= l; right[2] /= l;
    const up: Vec3 = [right[1] * c.fwd[2] - right[2] * c.fwd[1], right[2] * c.fwd[0] - right[0] * c.fwd[2], right[0] * c.fwd[1] - right[1] * c.fwd[0]];
    gl.bindVertexArray(this.vaoDraw[this.cur]);
    for (const p of [this.soft, this.solid, this.glow]) {
      p.use(); this.r.bindLit(p, f);
      p.tex('uNoise', 0, this.noise, gl.TEXTURE_3D).tex('uDepth', 1, depth).f('uRes', w, h).v3('uEye', c.pos).v3('uRight', right).v3('uUp', up).f('uPix', (2 * Math.tan(c.fovY / 2)) / h);
      p.m4('uVP', viewProj).m4('uInv', inv); bindVeils(p, veils);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Math.min(this.high, this.max));
    }
    gl.bindVertexArray(null);
  }
}
