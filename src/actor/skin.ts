/** Draws the explorer: skinned mesh in three levels of detail, cloth / leather / metal shading on top of the renderer's light. */
import type { Drawable, Frame, Renderer } from '../contracts';
import { Program, whenReady, type GL } from '../gl/gl';
import type { Mat4 } from '../math';
import { type Baked, STRIDE } from './build';
import { BONES, M } from './explorer';

const BIND = 7; // uniform buffer slot, high enough to stay out of everyone's way

const RIG = `
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNor; layout(location=2) in uvec4 aJnt; layout(location=3) in vec4 aWgt;
layout(std140) uniform Rig { vec4 uB[${BONES * 3}]; };
void skin(out vec3 p, out vec3 n) {
  vec4 r0 = vec4(0.0), r1 = vec4(0.0), r2 = vec4(0.0);
  for (int i = 0; i < 4; i++) { int j = int(aJnt[i]) * 3; float w = aWgt[i]; r0 += uB[j] * w; r1 += uB[j + 1] * w; r2 += uB[j + 2] * w; }
  vec4 q = vec4(aPos, 1.0);
  p = vec3(dot(r0, q), dot(r1, q), dot(r2, q));
  n = normalize(vec3(dot(r0.xyz, aNor), dot(r1.xyz, aNor), dot(r2.xyz, aNor)));
}`;

const VS = `#version 300 es
precision highp float; precision highp int;
layout(location=4) in vec4 aMat; layout(location=5) in vec2 aUv;
${RIG}
uniform mat4 uVP; out vec3 vP, vN, vB, vBn; out vec2 vUv, vAo; flat out int vId;
void main() { skin(vP, vN); vB = aPos; vBn = aNor; vUv = aUv; vAo = aMat.yz; vId = int(aMat.x * 255.0 + 0.5); gl_Position = uVP * vec4(vP, 1.0); }`;

const VS_DEPTH = `#version 300 es
precision highp float; precision highp int;
${RIG}
uniform mat4 uVP; void main() { vec3 p, n; skin(p, n); gl_Position = uVP * vec4(p, 1.0); }`;

/** Tileable detail: 0 canvas weave, 1 leather grain, 2 knit, 3 soft creases. r = height, g = tone, b = cavity. */
const DETAIL = `#version 300 es
precision highp float; in vec2 vUv; uniform int uLayer; out vec4 o;
float h2(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p, float per) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); vec2 a = mod(i, per), b = mod(i + 1.0, per);
  return mix(mix(h2(a), h2(vec2(b.x, a.y)), f.x), mix(h2(vec2(a.x, b.y)), h2(b), f.x), f.y); }
float fbm(vec2 p, float per) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * vn(p, per); p *= 2.0; per *= 2.0; a *= 0.5; } return s; }
vec2 cell(vec2 p, float per) { vec2 i = floor(p), f = fract(p); float d1 = 9.0, d2 = 9.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(x, y), c = mod(i + g, per), r = g + vec2(h2(c), h2(c + 71.7)) - f; float d = dot(r, r); if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d; }
  return sqrt(vec2(d1, d2)); }
void main() {
  vec2 u = vUv; float h = 0.0, tone = 0.5, cav = 1.0;
  if (uLayer == 0) { // plain weave with uneven yarn
    float N = 48.0; vec2 w = u * N + (vec2(vn(u * 12.0, 12.0), vn(u * 12.0 + 5.0, 12.0)) - 0.5) * 0.55; vec2 i = floor(w), f = fract(w) - 0.5;
    float over = mod(i.x + i.y, 2.0), warp = sqrt(max(0.0, 1.0 - pow(abs(f.x) * 2.1, 2.0))), weft = sqrt(max(0.0, 1.0 - pow(abs(f.y) * 2.1, 2.0)));
    float a = warp * (0.62 + 0.38 * (over > 0.5 ? cos(f.y * 3.0) : -cos(f.y * 3.0) * 0.4)), b = weft * (0.62 + 0.38 * (over < 0.5 ? cos(f.x * 3.0) : -cos(f.x * 3.0) * 0.4));
    h = max(a, b); float yarn = a > b ? h2(vec2(mod(i.x, N), 3.0)) : h2(vec2(mod(i.y, N), 9.0));
    h *= 0.85 + 0.3 * yarn; tone = 0.35 + 0.4 * yarn + 0.25 * fbm(u * 6.0, 6.0); cav = smoothstep(0.15, 0.75, h);
  } else if (uLayer == 1) { // pebbled leather, creased
    vec2 c = cell(u * 34.0 + fbm(u * 8.0, 8.0) * 1.4, 34.0), d = cell(u * 15.0 + 3.0, 15.0); float e = smoothstep(0.02, 0.28, c.y - c.x), k = smoothstep(0.0, 0.1, d.y - d.x);
    h = e * 0.6 + k * 0.4 + 0.25 * fbm(u * 16.0, 16.0); tone = fbm(u * 5.0, 5.0); cav = 0.35 + 0.65 * e * k;
  } else if (uLayer == 2) { // knit: columns of V stitches
    float N = 16.0; vec2 w = vec2(u.x * N, u.y * N * 1.25 + 0.0); float cx = fract(w.x) - 0.5, side = abs(cx) * 2.0, y = fract(w.y - side * 0.62 + 0.5) - 0.5;
    float strand = sqrt(max(0.0, 1.0 - pow(abs(y) * 2.05, 2.0))) * sqrt(max(0.0, 1.0 - pow(abs(side - 0.5) * 1.95, 2.0)));
    float ply = 0.5 + 0.5 * sin((y * 3.0 + side * 2.0 + w.x) * 9.0); h = strand * (0.85 + 0.15 * ply) + 0.12 * vn(u * 90.0, 90.0); tone = 0.3 + 0.4 * vn(floor(w), N) + 0.3 * ply; cav = smoothstep(0.05, 0.6, strand);
  } else { // creases: soft ridges at two scales
    vec2 q = u * 4.0 + (vec2(fbm(u * 3.0, 3.0), fbm(u * 3.0 + 7.0, 3.0)) - 0.5) * 2.2; float r1 = 1.0 - abs(2.0 * vn(q, 4.0) - 1.0), r2 = 1.0 - abs(2.0 * vn(q * 2.0 + 3.0, 8.0) - 1.0), r3 = 1.0 - abs(2.0 * vn(u * 19.0 + q, 19.0) - 1.0);
    h = pow(r1, 1.8) * 0.6 + pow(r2, 2.0) * 0.3 + r3 * 0.1; tone = fbm(u * 7.0, 7.0); cav = 1.0;
  }
  o = vec4(clamp(h, 0.0, 1.0), clamp(tone, 0.0, 1.0), clamp(cav, 0.0, 1.0), 1.0);
}`;
const QUAD = `#version 300 es
out vec2 vUv; void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

const fs = (lit: string): string => `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray;
in vec3 vP, vN, vB, vBn; in vec2 vUv, vAo; flat in int vId; out vec4 o;
${lit}
uniform sampler2DArray uDet; uniform float uWet, uWetLine, uThrust, uHeat, uLamp, uTrust, uFine; uniform vec3 uHeatDir; uniform vec4 uPower;
const int COAT = ${M.coat}, TRIM = ${M.trim}, LINING = ${M.lining}, TROUSERS = ${M.trousers}, BOOT = ${M.boot}, STRAP = ${M.strap}, BRASS = ${M.brass}, CANVAS = ${M.canvas}, ROLL = ${M.roll}, WOOD = ${M.wood}, SKIN = ${M.skin}, EYE = ${M.eye}, LENS = ${M.lens}, CORE = ${M.core}, GLASS = ${M.glass}, SOLE = ${M.sole}, TIN = ${M.tin}, GLOVE = ${M.glove}, HAIR = ${M.hair}, JET = ${M.jet};

vec3 gDx, gDy; // bind-space footprint of the pixel
/** One layer of the detail array, projected along the dominant axis of the pattern's normal. */
vec3 det(vec3 b, int layer, float tile) {
  vec3 a = abs(vBn); vec2 u, dx, dy;
  if (a.x > a.y && a.x > a.z) { u = b.zy; dx = gDx.zy; dy = gDy.zy; } else if (a.y > a.z) { u = b.xz; dx = gDx.xz; dy = gDy.xz; } else { u = b.xy; dx = gDx.xy; dy = gDy.xy; }
  return textureGrad(uDet, vec3(u / tile, float(layer)), dx / tile, dy / tile).rgb;
}
float gauss(float x, float w) { x /= w; return exp(-x * x); }
/** A sewn line at distance d (m) with s running along it: a shallow groove and the thread on top. */
float sewn(float d, float s) { return -0.0011 * gauss(d, 0.0022) + 0.0009 * gauss(d, 0.0011) * smoothstep(0.1, 0.22, abs(fract(s / 0.0088) - 0.5)); }
const vec3 SH = vec3(0.158, 1.34, -0.005); const vec2 ARM = vec2(0.6428, 0.7660);
float armT(vec3 b) { return (abs(b.x) - SH.x) * ARM.x - (b.y - SH.y) * ARM.y; }
float armU(vec3 b) { return (abs(b.x) - SH.x) * ARM.y + (b.y - SH.y) * ARM.x; }
bool onSleeve(vec3 b) { return armT(b) > 0.03 && armU(b) > -0.1 && (b.y > 0.9 || armT(b) > 0.33) && abs(b.x) > 0.17 + 0.1 * smoothstep(0.1, 0.3, armT(b)); }

/** Relief of the surface in metres: weave, grain, seams. Evaluated three times per pixel to bend the normal. */
float relief(vec3 b, int id) {
  float h = 0.0;
  if (id == COAT || id == TRIM) {
    h += 0.00042 * det(b, 0, 0.052).r + 0.0026 * det(b * vec3(1.0, 0.8, 1.0), 3, 0.27).r;
    if (onSleeve(b)) { float t = armT(b), u = armU(b), z = b.z - SH.z, th = atan(z, u); h += sewn(abs(th + 1.9) * 0.065, t) + sewn(t - 0.432, th * 0.065) + sewn(t - 0.474, th * 0.06); }
    else if (id == COAT && b.y < 1.42) {
      float th = atan(b.x, b.z); h += sewn(b.y - 0.652, th * 0.2) + sewn(b.y - 0.644, th * 0.2);
      if (b.z < 0.0) h += sewn(abs(b.x), b.y) + sewn(abs(b.x) - 0.007, b.y); // back seam
      h += sewn(abs(b.z + 0.004), b.y); // side seams
    } else if (id == COAT) { h += sewn(abs(b.x) - 0.0085, b.y + b.z); if (b.z > 0.02) h += sewn(vUv.x - 0.0185, vUv.y) + sewn(vUv.x - 0.0125, vUv.y); } // hood: crown seam, double hem
  } else if (id == TROUSERS) {
    h += 0.00036 * det(b, 0, 0.04).r + 0.0028 * det(b, 3, 0.22).r; h += sewn(abs(b.z), b.y) * step(0.06, abs(b.x));
  } else if (id == CANVAS) {
    h += 0.0006 * det(b, 0, 0.075).r + 0.0022 * det(b, 3, 0.3).r;
  } else if (id == BOOT || id == STRAP || id == GLOVE) {
    h += 0.00055 * det(b, 1, id == BOOT ? 0.085 : 0.055).r + 0.0007 * det(b, 3, 0.09).r;
    if (id == STRAP && abs(vUv.y) > 0.0) h += sewn((abs(vUv.y) - 0.74) * 0.02, vUv.x);
    if (id == BOOT) h += sewn(b.z - 0.082 + 0.5 * (b.y - 0.06), abs(b.x) * 0.9 + b.y) + sewn(b.z - 0.088 + 0.5 * (b.y - 0.06), abs(b.x) * 0.9 + b.y);
  } else if (id == ROLL || id == LINING) h += 0.0011 * det(b, 2, id == ROLL ? 0.07 : 0.05).r + 0.0012 * det(b, 3, 0.16).r;
  else if (id == WOOD) h += 0.0004 * sin(b.y * 90.0 + 4.0 * sin(b.y * 31.0)) + 0.0003 * det(b, 3, 0.05).r;
  else if (id == SOLE) h += 0.0006 * det(b, 1, 0.06).r;
  else if (id == BRASS || id == TIN) h += 0.00035 * det(b, 3, 0.05).r + 0.00012 * det(b, 1, 0.03).r;
  return h;
}

/** What a polished surface mirrors: sky over a horizon as sharp as the polish, sun, moon and the lanterns. */
vec3 shine(vec3 n, vec3 v, vec3 f0, float rough, float ao) {
  vec3 up = normalize(vP), r = reflect(-v, n); float h = length(vP) - 300.0, mu = dot(up, uSun), ru = dot(r, up), nv = max(dot(n, v), 0.03), a = max(rough * rough, 0.012), a2 = a * a, sh = sunShadow(vP);
  vec3 F = f0 + (max(vec3(1.0 - rough) * step(0.001, f0.r), f0) - f0) * pow(1.0 - nv, 5.0), sunE = lit_sunE(max(h, 0.0), mu), zen = lit_sky(h, mu, 0.0);
  vec3 ground = (sunE * max(mu, 0.0) * sh + zen) * vec3(0.20, 0.18, 0.13) + vec3(0.0015, 0.0018, 0.0026), sky = mix(lit_sky(h, mu, 1.0) * 1.25, zen, clamp(ru, 0.0, 1.0)) + vec3(0.002, 0.003, 0.006);
  float w = 0.03 + 0.55 * rough; vec3 c = mix(ground, sky, smoothstep(-w, w, ru)) * F * mix(0.25, 1.0, ao);
  vec3 hv = normalize(v + uSun); float nl = max(dot(n, uSun), 0.0);
  c += sunE * 3.14159 * sh * F * min(lit_ggx(max(dot(n, hv), 0.0), a2), 90.0) * nl * 0.25 / max(nl * (1.0 - a) + a, 0.1) * ao;
  hv = normalize(v + uMoon); c += uMoonE * 3.14159 * F * min(lit_ggx(max(dot(n, hv), 0.0), a2), 60.0) * max(dot(n, uMoon), 0.0) * 0.25;
  for (int i = 0; i < 6; i++) { if (float(i) >= uLitA.w) break; vec3 L = uLP[i].xyz - vP; float d2 = dot(L, L), x2 = d2 / (uLP[i].w * uLP[i].w); if (x2 >= 1.0) continue; L *= inversesqrt(d2 + 1e-4);
    float a3 = max(a2, 0.0012); c += uLC[i].rgb * (1.0 - x2) * (1.0 - x2) / (1.0 + 14.0 * x2) * F * min(lit_ggx(max(dot(n, normalize(v + L)), 0.0), a3), 120.0) * max(dot(n, L), 0.0) * 0.7; }
  return c;
}

void main() {
  vec3 n = normalize(vN), b = vB, v = normalize(uCam - vP); int id = vId;
  if (!gl_FrontFacing) n = -n;
  vec3 px = dFdx(vP), py = dFdy(vP); gDx = dFdx(vB); gDy = dFdy(vB);
  float dist = distance(uCam, vP), ao = vAo.x;
  // bend the normal by the relief's slope across this pixel
  if (uFine > 0.5) { float h0 = relief(b, id), hx = relief(b + gDx, id) - h0, hy = relief(b + gDy, id) - h0; vec3 r1 = cross(py, n), r2 = cross(n, px); float dt = dot(px, r1); vec3 g = sign(dt) * (hx * r1 + hy * r2); vec3 m = abs(dt) * n - g; if (dot(m, m) > 0.0) { m = normalize(m); n = normalize(mix(n, m, smoothstep(0.0, 0.35, dot(m, n)))); } }

  vec3 alb = vec3(0.5), emit = vec3(0.0); float rough = 0.85, sheen = 0.0, metal = 0.0, thin = 0.0, gloss = 0.0;
  vec3 w0 = det(b, 0, 0.052), cr = det(b, 3, 0.27); float big = det(b * 0.31 + 0.7, 3, 0.4).g, dirt = 0.0;
  if (id == COAT) { alb = vec3(0.212, 0.063, 0.027); sheen = 0.35; thin = 0.08; }
  else if (id == TRIM) { alb = vec3(0.090, 0.039, 0.021); sheen = 0.35; thin = 0.03; }
  else if (id == LINING) { alb = vec3(0.62, 0.47, 0.29); sheen = 0.7; }
  else if (id == TROUSERS) { alb = vec3(0.070, 0.085, 0.110); sheen = 0.45; }
  else if (id == CANVAS) { alb = vec3(0.155, 0.165, 0.085); sheen = 0.4; if (vUv.x > 0.5) alb *= vUv.x > 1.5 ? vec3(0.86, 0.88, 0.9) : vec3(1.12, 1.08, 1.0); }
  else if (id == ROLL) { float s = fract(b.x / 0.071 + 0.5), k = smoothstep(0.30, 0.32, s) * smoothstep(0.70, 0.68, s), k2 = smoothstep(0.42, 0.44, s) * smoothstep(0.58, 0.56, s); alb = mix(vec3(0.64, 0.54, 0.38), vec3(0.045, 0.145, 0.150), k); alb = mix(alb, vec3(0.50, 0.17, 0.05), k2); sheen = 0.9; }
  else if (id == LENS) { alb = vec3(0.020, 0.030, 0.032); rough = 0.05; gloss = 1.0; }
  else if (id == BOOT) { alb = vec3(0.135, 0.062, 0.030); rough = 0.55; gloss = 0.35; }
  else if (id == GLOVE) { alb = vec3(0.150, 0.070, 0.034); rough = 0.6; gloss = 0.28; }
  else if (id == STRAP) { alb = vec3(0.235, 0.105, 0.042); rough = 0.52; gloss = 0.35; }
  else if (id == SOLE) { alb = vec3(0.032, 0.028, 0.026); rough = 0.9; }
  else if (id == BRASS) { alb = vec3(0.83, 0.56, 0.22); rough = 0.34; metal = 1.0; }
  else if (id == TIN) { alb = vec3(0.86, 0.85, 0.82); rough = 0.48; metal = 1.0; }
  else if (id == WOOD) { alb = mix(vec3(0.20, 0.095, 0.035), vec3(0.34, 0.18, 0.075), 0.5 + 0.5 * sin(b.y * 90.0 + 4.0 * sin(b.y * 31.0))); rough = 0.5; gloss = 0.3; }
  else if (id == SKIN) { alb = vec3(0.50, 0.27, 0.17); rough = 0.6; thin = 0.25; alb = mix(alb, vec3(0.56, 0.20, 0.13), 0.5 * gauss(length(vec2(abs(b.x) - 0.038, b.y - 1.53)), 0.018)); }
  else if (id == EYE) { alb = vec3(0.012, 0.010, 0.010); rough = 0.08; gloss = 1.0; }
  else if (id == HAIR) { alb = vec3(0.36, 0.33, 0.30); rough = 0.5; gloss = 0.3; thin = 0.1; }

  // cloth is never one flat colour: yarns, cavities, sun-faded ridges, dust from the road
  bool cloth = id == COAT || id == TRIM || id == TROUSERS || id == CANVAS;
  if (cloth) { alb *= (0.80 + 0.36 * w0.g) * mix(0.72, 1.0, w0.b) * (0.86 + 0.28 * big); alb = mix(alb, alb * 1.28 + 0.012, smoothstep(0.35, 0.9, cr.r) * 0.45 * ao); alb *= mix(0.62, 1.0, smoothstep(0.15, 0.75, ao)); }
  if (id == LINING || id == ROLL) { vec3 k = det(b, 2, id == ROLL ? 0.07 : 0.05); alb *= mix(0.55, 1.05, k.b) * (0.85 + 0.3 * k.g); }
  if (id == BOOT || id == STRAP || id == GLOVE) { vec3 k = det(b, 1, id == BOOT ? 0.085 : 0.055); alb *= mix(0.6, 1.08, k.b) * (0.78 + 0.5 * k.g); }
  if (metal > 0.5) { vec3 k = det(b, 1, 0.06); float tar = smoothstep(0.35, 0.75, k.g + 0.35 * (1.0 - ao)); alb *= mix(vec3(1.0), id == BRASS ? vec3(0.45, 0.38, 0.30) : vec3(0.62), tar * 0.7); rough = mix(rough, 0.62, tar * 0.7); }
  if (id == COAT && b.y < 0.95 && !onSleeve(b)) { float mud = smoothstep(0.80, 0.63, b.y + 0.05 * big) * (0.35 + 0.65 * big); alb = mix(alb, vec3(0.135, 0.082, 0.045), mud * 0.5); sheen *= 1.0 - 0.5 * mud; } // dust of the road on the hem
  dirt = smoothstep(0.32, 0.02, b.y) * (0.35 + 0.65 * big) * (id == SOLE ? 0.8 : 1.0); if (b.y < 0.4) { alb = mix(alb, vec3(0.20, 0.145, 0.085), dirt * 0.55); rough = mix(rough, 0.95, dirt); gloss *= 1.0 - 0.8 * dirt; }

  // wet cloth is darker and shines
  float wet = uWet * smoothstep(uWetLine + 0.06, uWetLine - 0.12, b.y) * (id == GLASS || id == EYE ? 0.0 : 1.0);
  if (metal < 0.5) { alb *= mix(1.0, 0.45, wet); rough = mix(rough, 0.32, wet * 0.8); gloss = mix(gloss, 0.6, wet); sheen *= 1.0 - wet; }

  float nv = clamp(dot(n, v), 0.0, 1.0); vec3 c = vec3(0.0); bool glass = id == GLASS || id == CORE;
  if (glass) { alb = vec3(0.42, 0.40, 0.34); rough = 0.2; thin = 0.6; ao = 1.0; gloss = 0.5; }
  // One look at the shared light for everything that is not bare metal, one mirror look for everything that shines.
  if (metal < 0.5) c = litSurface(vP, n, alb + sheen * (alb * 0.9 + 0.05) * pow(1.0 - nv, 3.0) * 0.55, 1.0, thin, ao * 1.38); // fuzz at grazing angles; a little more sky than the land gets, so that he reads against the light
  if (metal > 0.5 || gloss > 0.01) c += shine(n, v, metal > 0.5 ? alb * 1.15 : vec3(id == LENS ? 0.09 : 0.045) * gloss, rough, ao);
  if (glass) { // frosted glass around a floating spark
    float f = pow(nv, 1.6), core = pow(nv, 14.0); vec3 warm = mix(vec3(1.0, 0.52, 0.17), uPower.rgb, 0.75 * min(uPower.a, 1.0));
    emit = (uLamp + 5.0 * uPower.a) * (warm * (0.9 + 3.2 * f) + mix(vec3(1.0, 0.80, 0.50), uPower.rgb * 0.5 + 0.5, min(uPower.a, 1.0)) * core * 16.0) * (0.85 + 0.15 * sin(b.y * 160.0)); c = c * mix(0.75, 0.25, uLamp) + emit;
  }
  // a spell in the hands: the glasses burn with its colour, the gloves take it at their edges
  if (id == LENS) c += uPower.rgb * uPower.a * (0.35 + 3.2 * pow(1.0 - nv, 2.0) + 2.2 * smoothstep(0.55, 0.95, dot(n, normalize(vP)) * 0.6 + nv * 0.5));
  if (id == LENS) c += vec3(1.0, 0.56, 0.22) * uLamp * (0.012 + 0.42 * pow(max(dot(reflect(-v, n), normalize(vP)), 0.0), 5.0)); // his own lantern above him, in the glass: the only eyes one ever sees
  if (id == GLOVE) c += uPower.rgb * uPower.a * (0.05 + 1.1 * pow(1.0 - nv, 2.5));
  if (id == JET) { c *= 0.12; c += uThrust * mix(vec3(1.0, 0.30, 0.06) * 3.0, vec3(1.0, 0.86, 0.66) * 22.0, uThrust * vAo.x); }
  if (id == BRASS && b.y < 0.09) { float t = smoothstep(0.075, 0.040, b.y); c *= mix(vec3(1.0), mix(vec3(0.75, 0.45, 0.55), vec3(0.32, 0.45, 0.80), smoothstep(0.45, 1.0, t)), t * 0.85); } // metal that has been hot is blue
  if (id == BRASS && b.y < 0.18) c += vec3(1.0, 0.22, 0.04) * uThrust * uThrust * smoothstep(0.085, 0.045, b.y) * 1.6;
  if (uHeat > 0.001) { float w = smoothstep(-0.15, 0.9, dot(n, uHeatDir)); c += uHeat * (vec3(1.0, 0.30, 0.07) * w * w * 3.0 + vec3(1.0, 0.45, 0.15) * pow(1.0 - nv, 3.0) * 1.3); }
  o = vec4(applyAir(c, vP), uTrust);
}`;

interface Lod { vao: WebGLVertexArrayObject; depth: WebGLVertexArrayObject; count: number }

export class Figure {
  /** 3 rows of 4 per bone: world = row . (pattern position, 1). Written by the rig. */
  readonly palette = new Float32Array(BONES * 12);
  readonly drawable: Drawable;
  wet = 0; wetLine = 0; thrust = 0; heat = 0; lamp = 0;
  /** Colour and strength of the spell in the hands. */
  power: [number, number, number, number] = [1, 0.5, 0.2, 0];
  heatDir: ArrayLike<number> = [0, 1, 0];
  distance = 3;
  trust = -1; // below zero: this pixel travels with the explorer (post.ts, resolve)
  hidden = false;
  private lean = false;
  private lods: Array<Lod | null> = [null, null, null];
  private ubo: WebGLBuffer;
  private prog: Program;
  private depth: Program;
  private detail: WebGLTexture;

  constructor(private gl: GL, private r: Renderer) {
    this.prog = new Program(gl, VS, fs(r.litGlsl), 'explorer');
    this.depth = new Program(gl, VS_DEPTH, '#version 300 es\nprecision mediump float; void main() {}', 'explorer-depth');
    this.ubo = gl.createBuffer()!;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo);
    gl.bufferData(gl.UNIFORM_BUFFER, this.palette.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.UNIFORM_BUFFER, null);
    this.detail = gl.createTexture()!;
    this.weave();
    whenReady(() => { this.link(this.prog); this.link(this.depth); });
    this.drawable = {
      name: 'explorer',
      shadow: (f, m) => { this.lean = f.lean; if (!this.hidden) this.draw(this.depth.use(), m, true); },
      opaque: (f, m) => { if (!this.hidden) this.shade(f, m); },
    };
  }

  private link(p: Program): void {
    const gl = this.gl, i = gl.getUniformBlockIndex(p.prog, 'Rig');
    if (i !== gl.INVALID_INDEX) gl.uniformBlockBinding(p.prog, i, BIND);
  }

  /** Bake the tileable cloth and leather detail once, with mip levels: it never shimmers. */
  private weave(): void {
    const p = new Program(this.gl, QUAD, DETAIL, 'explorer-detail');
    whenReady(() => this.paint(p.use()));
  }
  private paint(p: Program): void {
    const gl = this.gl, N = 512, L = 4, t = this.detail, fb = gl.createFramebuffer()!, vao = gl.createVertexArray()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 10, gl.RGBA8, N, N, L);
    gl.bindVertexArray(vao); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, N, N);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    for (let i = 0; i < L; i++) { gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, i); p.i('uLayer', i); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.bindVertexArray(null); gl.deleteVertexArray(vao); gl.deleteProgram(p.prog);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
    const an = gl.getExtension('EXT_texture_filter_anisotropic');
    if (an) gl.texParameterf(gl.TEXTURE_2D_ARRAY, an.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
  }

  /** level 0 = close, 2 = far. May be called later than the first frame: until then the next best version is drawn. */
  load(level: number, m: Baked): void {
    const gl = this.gl, vb = gl.createBuffer()!, ib = gl.createBuffer()!;
    const make = (full: boolean): WebGLVertexArrayObject => {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.INT_2_10_10_10_REV, true, STRIDE, 12);
      gl.enableVertexAttribArray(2); gl.vertexAttribIPointer(2, 4, gl.UNSIGNED_BYTE, STRIDE, 16);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, STRIDE, 20);
      if (full) {
        gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 4, gl.UNSIGNED_BYTE, true, STRIDE, 24);
        gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 2, gl.FLOAT, false, STRIDE, 28);
      }
      return vao;
    };
    gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, m.vtx, gl.STATIC_DRAW);
    const vao = make(true);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.idx, gl.STATIC_DRAW);
    const depth = make(false);
    gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.lods[level] = { vao, depth, count: m.idx.length };
  }

  upload(): void {
    const gl = this.gl;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.palette);
    gl.bindBuffer(gl.UNIFORM_BUFFER, null);
  }

  private pick(shadow: boolean): Lod | null {
    const want = this.distance > (this.lean ? 7 : 45) || (this.lean && shadow) ? 2 : this.distance > (this.lean ? 1.7 : 9) || shadow ? 1 : 0;
    return this.lods[want] ?? this.lods[1] ?? this.lods[2] ?? this.lods[0];
  }
  private draw(p: Program, m: Mat4, shadow: boolean): void {
    const gl = this.gl, l = this.pick(shadow);
    if (!l) return;
    p.m4('uVP', m);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, BIND, this.ubo);
    gl.bindVertexArray(shadow ? l.depth : l.vao);
    gl.drawElements(gl.TRIANGLES, l.count, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);
  }
  private shade(f: Frame, m: Mat4): void {
    const gl = this.gl, p = this.prog.use(); this.lean = f.lean;
    this.r.bindLit(p, f); p.f('uFine', f.lean && this.distance > 1.7 ? 0 : 1); // stitches are thinner than a pixel there
    p.tex('uDet', 0, this.detail, gl.TEXTURE_2D_ARRAY);
    p.f('uWet', this.wet).f('uWetLine', this.wetLine).f('uThrust', this.thrust).f('uHeat', this.heat).f('uLamp', this.lamp).f('uTrust', this.trust).v3('uHeatDir', this.heatDir).f('uPower', ...this.power);
    gl.disable(gl.CULL_FACE); // thin cloth shows both faces at its edges
    this.draw(p, m, false);
    gl.enable(gl.CULL_FACE);
  }
}
