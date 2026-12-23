/** Trees: modelled near the camera, simpler at middle distance, eight-by-eight baked views (octahedral impostors) out to orbit. All follow sites.ts. */
import { type Drawable, type Frame, R, type Renderer } from '../contracts';
import { whenReady, type GL } from '../gl/gl';
import { clamp, cross, mad, mul4, norm, ortho, view, type Mat4, type Vec3 } from '../math';
import { card } from '../perf/card';
import { bakeLayers, type TexPair } from './bake';
import { FIELD_GLSL, type Field, LENS_GLSL } from './field';
import { frustum, gridOf, hashU, instanceVecs, Mesh, MESH_IN, Resolve, Shader, Stream } from './kit';
import { FALLEN, SITE_GLSL, SITE_SALT, SITES, type Sites, SN, TILE } from './sites';
import { forestTree, highTree, meadowTree, shoreTree, type TreeModel } from './treegen';

const KINDS = [shoreTree, meadowTree, forestTree, highTree], VAR = 3, MODELS = 16, GRID = 8;
const NEAR = 24, FAR = 64, FADE = 0.1; // mesh LOD distances, m, and the relative width of the dithered change-over

/** Once per tree and pass: where it stands, how it leans, what colour it has. Meshes and impostors read the result as instance attributes. */
const PLACE_VS = `#version 300 es
precision highp float; precision highp int; layout(location=0) in uint aSite; out vec4 o0, o1, o2, o3, o4, o5;
${FIELD_GLSL}${SITE_GLSL}
void main() {
  gl_Position = vec4(0.0); gl_PointSize = 1.0;
  Site t = siteAt(aSite); vec4 s = textureLod(uSurfV, t.d, 0.0); vec3 up = t.d, T, B; basis(up, T, B);
  float grow = clamp(t.s0.x, 0.0, 1.0), rot = fract(t.s1.x) / 0.99, th = t.s0.z, yaw = fract(t.r.z * 17.31 + t.r.x * 3.7) * 6.2831853; int model = int(t.s1.x) - 1;
  vec3 root = up * (PR + s.r), bl = blastAt(up); vec4 wd = windAt(root); vec3 pl = pullAt(up); bl += pl * 0.55; wd.xyz += pl * 1.2;
  if (th > 0.0) { // lying down along the slope, not into it
    vec4 sg; vec3 gn = surfNormal(up, 1.5, sg), way = cos(t.s1.y) * T + sin(t.s1.y) * B, ax = cross(up, way), gt = normalize(way - gn * dot(way, gn));
    th *= acos(clamp(dot(up, gt), -1.0, 1.0)) / 1.53; up = spin(up, ax, th); T = spin(T, ax, th); B = spin(B, ax, th); wd *= 0.2; bl *= 0.0;
  }
  root -= t.d * (0.05 + 1.6 * rot * rot * (th > 1.0 ? 0.6 : 1.0));
  // Character: a slow colour field over the planet, a personal shade, and golden stands among the pale trees.
  vec4 n = textureLod(uNoise, root / 130.0, 0.0); float own = fract(t.r.w * 31.7);
  vec3 tint = mix(vec3(0.86, 0.9, 0.95), vec3(1.18, 1.08, 0.82), smoothstep(0.3, 0.7, n.b * 0.7 + own * 0.3)) * (0.82 + 0.36 * own);
  if (model / 4 == 2) tint = mix(tint, vec3(2.5, 1.12, 0.5) * (0.8 + 0.4 * own), smoothstep(0.62, 0.66, n.g + (own - 0.5) * 0.12));
  tint = mix(tint, vec3(1.3, 0.44, 0.28) * (0.45 + 0.55 * own), singeAt(t.d) * smoothstep(-0.15, 0.25, own - 0.1) * 0.9); // scorched by the blast
  o0 = vec4(root, model < 0 ? 0.0 : (0.74 + 0.5 * t.r.w) * pow(grow, 0.8)); o1 = vec4(up, max(0.0, t.s1.z)); o2 = vec4(T * cos(yaw) + B * sin(yaw), float(max(0, model)) + min(t.s0.y, 0.99));
  o3 = vec4(wd.xyz, rot); o4 = vec4(bl, grow); o5 = vec4(tint, smoothstep(35.0, 42.0, s.r + (n.r - 0.5) * 8.0));
}`;
/** i0 = root, size   i1 = up, ember   i2 = side, model + char   i3 = wind, rot   i4 = blast, growth   i5 = tint, snow. Model index = code - 1. */
const TREE_IN = `
layout(location=5) in vec4 i0; layout(location=6) in vec4 i1; layout(location=7) in vec4 i2; layout(location=8) in vec4 i3; layout(location=9) in vec4 i4; layout(location=10) in vec4 i5;
uniform mat4 uVP; uniform vec4 uLod, uDim[${MODELS}]; uniform vec3 uEye; uniform float uT;
vec3 toWorld(vec3 v) { return i2.xyz * v.x + i1.xyz * v.y + cross(i2.xyz, i1.xyz) * v.z; }`;

/** Shared look of leaves and bark in fragment shaders: burning, soot, snow. */
const LOOK_GLSL = `
vec3 cinder(vec3 a, float leaf, float ch) { return mix(a, mix(vec3(0.018, 0.016, 0.015), vec3(0.03, 0.02, 0.012), leaf), smoothstep(0.0, 0.7, ch)); }
vec3 glow(float ember, float n) { float e = ember * smoothstep(0.35, 0.8, n + ember * 0.25); return vec3(7.0, 1.7, 0.25) * e * e; }`;

const VS = `#version 300 es
precision highp float; precision highp int; ${MESH_IN}${TREE_IN}${LENS_GLSL}
out float vVeil; out vec3 vP, vN; out vec2 vUv; out vec4 vA; flat out vec4 vB; flat out vec3 vTint; out vec2 vFade;
void main() {
  float H = uDim[int(i2.w)].z, size = i0.w, leaf = aA.w, y = aPos.y / H, lift = max(0.0, y), ch = fract(i2.w), sw = length(i3.xyz), ph = dot(i0.xyz, vec3(0.31, 0.17, 0.23));
  vec3 up = normalize(i0.xyz), p = toWorld(aPos * size), n = normalize(toWorld(aNrm.xyz));
  p += i3.xyz * (lift * lift * (0.2 + 0.1 * sin(uT * 1.15 + ph)) * size * H * 0.12);
  p += (i3.xyz * sin(uT * (1.7 + aA.z) + aA.z * 6.3 + ph) + up * sin(uT * 2.1 + aA.z * 11.0 + ph) * sw * 0.7) * aA.y * 0.15 * size;
  p += n * leaf * aB.z * (0.012 + 0.05 * sw) * sin(uT * (5.5 + 3.0 * aA.z) + aA.z * 40.0 + dot(aPos, vec3(2.1, 1.3, 1.7)));
  p += i4.xyz * lift * (0.4 + 0.6 * lift) * H * 0.3 * size - up * dot(i4.xyz, i4.xyz) * lift * lift * H * 0.1 * size;
  vP = i0.xyz + p; vN = n; vUv = aUv; vVeil = max(lensAt(vP), leaf * smoothstep(3.4, 1.6, distance(vP, uEye)));
  float dist = distance(i0.xyz, uEye);
  vFade = vec2(uLod.x > 0.0 ? smoothstep(uLod.x * ${(1 - FADE).toFixed(2)}, uLod.x * ${(1 + FADE).toFixed(2)}, dist) : 1.0, uLod.y > 0.0 ? smoothstep(uLod.y * ${(1 - FADE).toFixed(2)}, uLod.y * ${(1 + FADE).toFixed(2)}, dist) : 0.0);
  float fill = leaf * (1.0 - smoothstep(aB.y * 0.6, aB.y * 0.6 + 0.3, i4.w)); // a young tree has fewer sprigs
  vA = vec4(aA.x, leaf, aB.w, leaf > 0.5 ? max(fill, clamp(ch * 1.5 + i3.w * 3.0, 0.0, 1.2)) : aPos.y * size); // wood: height above the root, m
  vB = vec4(floor(aB.x * 255.0 + 0.5), i1.w, ch, i5.w); vTint = mix(vec3(1.0), i5.rgb, leaf);
  gl_Position = uVP * vec4(vP, 1.0);
}`;
/** Dithered LOD change: this level keeps the pixels below `come` and above `go`, so two neighbours always add up to one tree. */
const DITHER = `uniform float uJit; float ign(vec2 p) { return fract(52.9829189 * fract(dot(p + uJit, vec2(0.06711056, 0.00583715)))); }
bool gone(float come, float go) { float d = ign(gl_FragCoord.xy); return d >= come || d < go; }`;
const FS_HEAD = `in float vVeil; in vec3 vP, vN; in vec2 vUv; in vec4 vA; flat in vec4 vB; flat in vec3 vTint; in vec2 vFade; uniform highp sampler2DArray uAtA, uAtB;
${DITHER}
/** Alpha test that keeps far foliage as dense as near foliage. */
float leafCut(vec4 c, vec2 uv) { vec2 q = max(abs(dFdx(uv)), abs(dFdy(uv))) * 512.0; return c.a * (1.0 + 0.2 * max(0.0, log2(max(q.x, q.y) + 1e-4) - 1.1)); }`;
const FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int; ${lit}
${FS_HEAD}${LOOK_GLSL} uniform highp sampler3D uNoise; out vec4 o;
void main() {
  float leaf = vA.y; if (gone(min(vFade.x, 1.0 - vVeil), vFade.y)) discard;
  vec3 k = vec3(vUv, vB.x); vec4 c = texture(uAtA, k, -1.1 * leaf), m = texture(uAtB, k, -0.8 * leaf);
  float n3 = texture(uNoise, vP * 0.9).a;
  vec3 dx = dFdx(vP), dy = dFdy(vP); float edge = abs(dot(normalize(cross(dx, dy)), normalize(uCam - vP))); // sheets seen edge-on would smear: let them go
  if (leaf > 0.5 && leafCut(c, vUv) < 0.38 + vA.w * (0.4 + 0.75 * n3) + 0.9 * smoothstep(0.32, 0.06, edge)) discard;
  vec3 N = normalize(vN); vec2 ux = dFdx(vUv), uy = dFdy(vUv);
  vec3 px = cross(dy, N), py = cross(N, dx), T = px * ux.x + py * uy.x, B = px * ux.y + py * uy.y; float iv = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12));
  vec2 t = (m.xy * 2.0 - 1.0) * (leaf > 0.5 ? 0.85 : 1.0); vec3 n = normalize(N + (T * t.x + B * t.y) * iv);
  vec3 a = c.rgb * c.rgb * vTint, up = normalize(vP); float ao = vA.x * mix(m.a * 0.5 + 0.5, 1.0, leaf), wood = 1.0 - leaf * m.z;
  if (leaf > 0.5) { a *= 0.78 + 0.44 * vA.z; float back = max(0.0, dot(-n, uSun)); a = mix(a, a * vec3(1.5, 1.25, 0.6), back * m.z); }
  else { // the foot of a trunk: damp, stained by the soil, moss climbing highest on the side away from the noon sun
    float hr = max(vA.w, 0.0), damp = texture(uLife, up).g, shade = dot(n, normalize(vec3(0.0, up.y > 0.0 ? 1.0 : -1.0, 0.0) - up * abs(up.y) + 1e-4)), nm = texture(uNoise, vP * 0.55).g, moss = smoothstep(0.46, 0.62, nm * 0.55 + n3 * 0.3 + shade * 0.12 + 0.34 * exp(-hr * 1.7) - 0.045 * hr - 0.06) * smoothstep(0.25, 0.5, damp);
    a *= mix(vec3(0.42, 0.36, 0.3), vec3(1.0), smoothstep(0.0, 0.55, hr + (nm - 0.5) * 0.5)); a = mix(a, mix(vec3(0.035, 0.058, 0.012), vec3(0.1, 0.135, 0.03), smoothstep(0.35, 0.7, n3)) * (0.6 + 0.6 * m.a), moss * 0.92); ao *= mix(0.6, 1.0, smoothstep(0.0, 0.6, hr)); }
  a = cinder(a, leaf, vB.z);
  float snow = vB.w * smoothstep(0.25, 0.7, dot(n, up) + 0.25 * n3) * (1.0 - vB.z); a = mix(a, vec3(0.8, 0.84, 0.9), snow * 0.92);
  vec3 col = litSurface(vP, n, a, leaf > 0.5 ? 0.97 : m.z, (1.0 - wood) * 0.7 * (1.0 - snow), ao) + glow(vB.y, n3 * 0.6 + (1.0 - m.a) * 0.6) ;
  o = vec4(applyAir(col, vP), leaf > 0.5 ? 0.75 : 0.95);
}`;
const FS_DEPTH = `#version 300 es
precision highp float; precision highp int; ${FS_HEAD}
void main() { if (vA.y > 0.5 && leafCut(texture(uAtA, vec3(vUv, vB.x)), vUv) < 0.38 + vA.w * 0.9) discard; }`;

// ---- Impostors ------------------------------------------------------------------------------------------------------------------------------
const OCT_GLSL = `
vec2 hemiEnc(vec3 d) { d.y = max(d.y, 0.0); d /= abs(d.x) + d.y + abs(d.z); return vec2(d.x + d.z, d.x - d.z); }
vec3 hemiDec(vec2 e) { vec2 p = vec2(e.x + e.y, e.x - e.y) * 0.5; return normalize(vec3(p.x, 1.0 - abs(p.x) - abs(p.y), p.y)); }
vec2 octEnc(vec3 n) { n /= abs(n.x) + abs(n.y) + abs(n.z); vec2 p = n.xz; if (n.y < 0.0) p = (1.0 - abs(p.yx)) * vec2(p.x >= 0.0 ? 1.0 : -1.0, p.y >= 0.0 ? 1.0 : -1.0); return p * 0.5 + 0.5; }
vec3 octDec(vec2 e) { e = e * 2.0 - 1.0; vec3 n = vec3(e.x, 1.0 - abs(e.x) - abs(e.y), e.y); if (n.y < 0.0) n.xz = (1.0 - abs(n.zx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.z >= 0.0 ? 1.0 : -1.0); return normalize(n); }
void frameAxes(vec3 d, out vec3 r, out vec3 u) { r = normalize(cross(vec3(0.0, 1.0, 1e-3), d)); u = cross(d, r); }`;
const IMP_VS = `#version 300 es
precision highp float; precision highp int; ${TREE_IN} uniform vec4 uLight; // w = 1: shadow pass, face the light
out vec3 vP; out vec4 vQa; out vec2 vQb; flat out ivec3 vF; flat out vec3 vW; flat out vec4 vSa; flat out vec2 vSb; flat out vec4 vB; flat out vec3 vTint, vT, vU, vD; flat out vec2 vR; flat out float vFade;
${OCT_GLSL}
void main() {
  vec4 D = uDim[int(i2.w)]; vec3 c = i0.xyz + i1.xyz * D.x * i0.w; float rb = D.y * i0.w, dist = distance(i0.xyz, uEye);
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0); vP = vW = vTint = vT = vU = vD = vec3(0.0); vQa = vSa = vB = vec4(0.0); vQb = vSb = vR = vec2(0.0); vF = ivec3(0);
  vFade = uLight.w > 0.5 ? 2.0 : smoothstep(uLod.x * ${(1 - FADE).toFixed(2)}, uLod.x * ${(1 + FADE).toFixed(2)}, dist);
  if (i0.w <= 0.0 || vFade <= 0.0) return;
  vec3 to = uLight.w > 0.5 ? uLight.xyz : normalize(uEye - c), rt = normalize(cross(abs(dot(to, i1.xyz)) > 0.98 ? i2.xyz : i1.xyz, to)), uu = cross(to, rt);
  vec2 k = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vec3 w = (rt * k.x + uu * k.y) * rb;
  mat3 L = mat3(i2.xyz, i1.xyz, cross(i2.xyz, i1.xyz)); vec3 q = (w / rb) * L, v = to * L; // tree space, bounding radius = 1
  vec2 g = clamp(hemiEnc(normalize(vec3(v.x, max(v.y, 0.0), v.z))) * 0.5 + 0.5, 0.0, 1.0) * ${GRID - 1}.0, i = min(floor(g), ${GRID - 2}.0), f = g - i;
  vec2 fr[3]; fr[0] = i; fr[1] = i + (f.x > f.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0)); fr[2] = i + 1.0;
  vW = vec3(min(1.0 - f.x, 1.0 - f.y), abs(f.x - f.y), min(f.x, f.y));
  vec2 uv[3], sl[3];
  for (int j = 0; j < 3; j++) {
    vec3 d = hemiDec(fr[j] / ${GRID - 1}.0 * 2.0 - 1.0), r, u; frameAxes(d, r, u); float vd = max(0.25, dot(v, d));
    sl[j] = vec2(dot(v, r), dot(v, u)) / vd; uv[j] = vec2(dot(q, r), dot(q, u)) - sl[j] * dot(q, d);
  }
  vQa = vec4(uv[0], uv[1]); vQb = uv[2]; vSa = vec4(sl[0], sl[1]); vSb = sl[2]; vF = ivec3(fr[0].x + fr[0].y * 8.0, fr[1].x + fr[1].y * 8.0, fr[2].x + fr[2].y * 8.0);
  vec3 p = c + w; float y = (q.y + D.x / D.y); p += i3.xyz * y * y * 0.05 * rb + i4.xyz * max(0.0, y) * rb * 0.4;
  vP = p; vT = i2.xyz; vU = i1.xyz; vD = to; vR = vec2(rb, dist); vTint = i5.rgb;
  vB = vec4(floor(i2.w), i1.w, max(fract(i2.w), min(1.0, i3.w * 3.0)), i5.w);
  gl_Position = uVP * vec4(p, 1.0);
}`;
/** Side of one page of tree pictures, 8 x 8 views of a tree. */
const impSize = (): number => (card.phone ? 512 : 1024);
/** On a phone the second array (which way the leaves face, how deep they lie) is half as fine as the colours: its level that matches. */
const lower = (): string => (card.phone ? 'max(mip - 1.0, 0.0)' : 'mip');
const IMP_FS_HEAD = `in vec3 vP; in vec4 vQa; in vec2 vQb; flat in ivec3 vF; flat in vec3 vW; flat in vec4 vSa; flat in vec2 vSb; flat in vec4 vB; flat in vec3 vTint, vT, vU, vD; flat in vec2 vR; flat in float vFade;
uniform highp sampler2DArray uImA, uImB; ${DITHER}${OCT_GLSL}
vec3 at(vec2 q, int f) { q = clamp(q, -0.985, 0.985) * 0.5 + 0.5; return vec3((vec2(f % 8, f / 8) + q) / ${GRID}.0, vB.x); }`;
const IMP_FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int; ${lit}
${IMP_FS_HEAD}${LOOK_GLSL} uniform highp sampler3D uNoise; out vec4 o;
void main() {
  if (gone(vFade, 0.0)) discard;
  vec2 q[3]; q[0] = vQa.xy; q[1] = vQa.zw; q[2] = vQb; vec2 s[3]; s[0] = vSa.xy; s[1] = vSa.zw; s[2] = vSb; int fr[3]; fr[0] = vF.x; fr[1] = vF.y; fr[2] = vF.z;
  float w[3]; w[0] = vW.x; w[1] = vW.y; w[2] = vW.z; vec4 A = vec4(0.0), B = vec4(0.0); vec3 N = vec3(0.0); float mip = max(0.0, log2(max(length(dFdx(vQa.xy)), length(dFdy(vQa.xy))) * ${impSize() / 16}.0) - 0.7);
  for (int i = 0; i < 3; i++) {
    float h = (textureLod(uImB, at(q[i], fr[i]), ${lower()}).z * 2.0 - 1.0) * step(mip, 3.0); vec3 k = at(q[i] + s[i] * h, fr[i]); vec4 a = textureLod(uImA, k, mip), b = textureLod(uImB, k, ${lower()});
    float e = w[i] * a.a; A += vec4(a.rgb * a.rgb * e, e); B += b * e; N += octDec(b.xy) * e;
  }
  if (A.a * (1.0 + 0.16 * mip) < 0.42) discard;
  A.rgb /= A.a; B /= A.a; N = normalize(N); mat3 L = mat3(vT, vU, cross(vT, vU));
  vec3 n = normalize(L * N), p = vP + vD * (B.z * 2.0 - 1.0) * vR.x, a = A.rgb, up = normalize(vP); float leaf = smoothstep(0.0, 0.02, a.g - a.b * 1.25) * step(a.r, a.g * 1.35), n3 = texture(uNoise, p * 0.4).a;
  if (vB.z > 0.0 && leaf > 0.5 && n3 < vB.z * 1.3) discard;
  a *= mix(vec3(1.0), vTint, leaf); float back = max(0.0, dot(-n, uSun)); a = mix(a, a * vec3(1.5, 1.25, 0.6), back * leaf); a = cinder(a, leaf, vB.z);
  float snow = vB.w * smoothstep(0.25, 0.7, dot(n, up) + 0.2) * (1.0 - vB.z); a = mix(a, vec3(0.8, 0.84, 0.9), snow * 0.92);
  o = vec4(applyAir(litSurface(p, n, a, 0.97, 0.7 * leaf * (1.0 - snow), B.w) + glow(vB.y, n3), p), 0.85);
}`;
const IMP_FS_DEPTH = (): string => `#version 300 es
precision highp float; precision highp int; ${IMP_FS_HEAD}
void main() { float mip = max(0.0, log2(max(length(dFdx(vQa.xy)), length(dFdy(vQa.xy))) * ${impSize() / 16}.0)); int f = vW.x > vW.y ? (vW.x > vW.z ? 0 : 2) : (vW.y > vW.z ? 1 : 2);
  float a = textureLod(uImA, at(f == 0 ? vQa.xy : f == 1 ? vQa.zw : vQb, f == 0 ? vF.x : f == 1 ? vF.y : vF.z), mip).a; if (a * (1.0 + 0.16 * mip) < 0.42 || (vB.z > 0.4 && ign(gl_FragCoord.xy) < vB.z * 0.8)) discard; }`;

interface Lists { near: Uint32Array[]; nearN: Uint32Array; far: Uint32Array; farN: number }

export class Trees implements Drawable {
  name = 'trees';
  private models: Array<TreeModel | null> = []; private near: Array<Mesh | null> = []; private mid: Array<Mesh | null> = [];
  private dim = new Float32Array(MODELS * 4); private imp: TexPair; private main: Shader; private depth: Shader; private impMain: Shader; private impDepth: Shader; private place: Resolve; private impVao: WebGLVertexArrayObject;
  private a: Lists = this.lists(); private b: Lists = this.lists(); private pack = new Uint32Array(SITES); private dist = new Float32Array(SITES); private planes = new Float32Array(24);
  private stream: Stream; private pass = 0; private drawn = -1;
  stats = { near: 0, mid: 0, far: 0, tris: 0 };
  /** The grown models (four slots per kind: shore, meadow, forest, high slopes; the last of each is empty), for uprooted trees in the air. */
  readonly count = MODELS;
  model(i: number, near: boolean): Mesh | null { return (near ? this.near : this.mid)[i] ?? null; }
  size(i: number): { height: number; radius: number } | null { const m = this.models[i]; return m ? { height: m.height, radius: m.radius } : null; }

  constructor(private gl: GL, private r: Renderer, private field: Field, private sites: Sites, private atlas: TexPair) {
    for (let m = 0; m < MODELS; m++) whenReady(() => {
      const v = m % 4, t = v < VAR ? KINDS[m >> 2](v) : null;
      this.models[m] = t; this.near[m] = t && new Mesh(gl, t.near); this.mid[m] = t && new Mesh(gl, t.mid);
      if (t) { let rb = 0; const c = t.height * 0.5; for (let i = 0; i < t.near.count; i++) if (t.near.pos[i * 3 + 1] > -0.1) rb = Math.max(rb, Math.hypot(t.near.pos[i * 3], t.near.pos[i * 3 + 1] - c, t.near.pos[i * 3 + 2])); this.dim.set([c, rb * 1.02, t.height, t.trunk], m * 4); }
    });
    this.main = new Shader(gl, VS, FS(r.litGlsl), 'tree'); this.depth = new Shader(gl, VS, FS_DEPTH, 'tree.depth');
    this.impMain = new Shader(gl, IMP_VS, IMP_FS(r.litGlsl), 'tree.imp'); this.impDepth = new Shader(gl, IMP_VS, IMP_FS_DEPTH(), 'tree.imp.depth');
    this.stream = new Stream(gl); this.place = new Resolve(gl, PLACE_VS, 1, 6, 'tree.place');
    this.impVao = gl.createVertexArray()!;
    this.imp = this.bake();
  }
  private lists(): Lists { return { near: Array.from({ length: MODELS * 2 }, () => new Uint32Array(1024)), nearN: new Uint32Array(MODELS * 2), far: new Uint32Array(SITES), farN: 0 }; }

  /** Photograph every model from GRID x GRID directions of the upper hemisphere: colour + coverage, normal + depth + occlusion. */
  private bake(): TexPair {
    const gl = this.gl, ps = [0, 1].map((part) => new Shader(gl, `#version 300 es
precision highp float; ${MESH_IN} uniform mat4 uVP; uniform vec4 uC; out vec3 vN; out vec2 vUv; out vec4 vA; flat out float vL; out float vZ; out float vY;
void main() { vN = aNrm.xyz; vUv = aUv; vA = vec4(aA.x, aA.w, aB.w, 0.0); vL = floor(aB.x * 255.0 + 0.5); vY = aPos.y; gl_Position = uVP * vec4(aPos, 1.0); vZ = -gl_Position.z; }`, `#version 300 es
precision highp float; precision highp int; in vec3 vN; in vec2 vUv; in vec4 vA; flat in float vL; in float vZ, vY; uniform highp sampler2DArray uAtA, uAtB; out vec4 o; ${OCT_GLSL}
void main() { vec4 c = texture(uAtA, vec3(vUv, vL)), m = texture(uAtB, vec3(vUv, vL)); if (vY < -0.05 || (vA.y > 0.5 && c.a < 0.4)) discard;
  vec3 a = c.rgb * c.rgb * (vA.y > 0.5 ? 0.78 + 0.44 * vA.z : 1.0); o = ${part ? 'vec4(octEnc(normalize(vN)), vZ * 0.5 + 0.5, vA.x * mix(m.a, 1.0, vA.y))' : 'vec4(sqrt(a), 1.0)'}; }`, `tree.bake${part}`));
    return bakeLayers(gl, impSize(), MODELS, gl.CLAMP_TO_EDGE, (l, big, part) => {
      const mesh = this.near[l], f = big / GRID, c = this.dim[l * 4], rb = this.dim[l * 4 + 1], leaf = [0.24, 0.32, 0.12, 0];
      gl.clearBufferfv(gl.COLOR, 0, part ? [0.5, 0.5, 0.5, 0.8] : l >> 2 === 3 ? [0.2, 0.27, 0.17, 0] : l >> 2 === 0 ? [0.25, 0.32, 0.19, 0] : leaf); const p = ps[part];
      if (!mesh) return;
      p.use().tex('uAtA', 0, this.atlas.a, gl.TEXTURE_2D_ARRAY).tex('uAtB', 1, this.atlas.b, gl.TEXTURE_2D_ARRAY); gl.bindVertexArray(mesh.vao);
      for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
        const e = [(i / (GRID - 1)) * 2 - 1, (j / (GRID - 1)) * 2 - 1], x = (e[0] + e[1]) / 2, z = (e[0] - e[1]) / 2, d = norm([x, 1 - Math.abs(x) - Math.abs(z), z]);
        const rt = norm(cross([0, 1, 1e-3], d)), up = cross(d, rt), eye = mad([0, c, 0], d, 2 * rb);
        gl.viewport(i * f, j * f, f, f); p.m4('uVP', mul4(ortho(-rb, rb, -rb, rb, rb, 3 * rb), view(eye, norm([-d[0], -d[1], -d[2]]), up)));
        gl.drawElements(gl.TRIANGLES, mesh.tris * 3, gl.UNSIGNED_INT, 0);
      }
      gl.bindVertexArray(null);
    }, card.phone ? 1 : 0);
  }

  /** Split the visible trees into near / middle meshes per model and one far list. d1 < 0: no meshes at all. */
  private sort(L: Lists, planes: Float32Array, eye: Vec3, horizon: boolean, d0: number, d1: number): void {
    const { ids, count, dir, h, code } = this.sites, n1 = d1 * (1 + FADE), n0 = d0 * (1 + FADE), m1 = d0 * (1 - FADE), f1 = d1 * (1 - FADE);
    L.nearN.fill(0); L.farN = 0;
    this.sites.visit(planes, eye, horizon, (t, near) => {
      const o = t * TILE * TILE, n = count[t];
      if (near > n1) { L.far.set(ids.subarray(o, o + n), L.farN); L.farN += n; return; }
      for (let i = 0; i < n; i++) {
        const id = ids[o + i], r = R + h[id], dist = Math.hypot(dir[id * 3] * r - eye[0], dir[id * 3 + 1] * r - eye[1], dir[id * 3 + 2] * r - eye[2]), m = (code[id] & 63) - 1;
        if (dist > f1 - 0.6) L.far[L.farN++] = id;
        if (m < 0 || !this.near[m]) continue; this.dist[id] = dist;
        for (let k = 0; k < 2; k++) if (k ? dist > m1 - 0.6 && dist < n1 + 0.6 : dist < n0 + 0.6) { const q = m + k * MODELS; if (L.nearN[q] < 1024) L.near[q][L.nearN[q]++] = id; }
      }
    });
    // Front to back: leaves hide the leaves behind them before those are lit.
    if (d0 > 0) for (let q = 0; q < MODELS * 2; q++) if (L.nearN[q] > 1) L.near[q].subarray(0, L.nearN[q]).sort((a, b) => this.dist[a] - this.dist[b]);
  }
  /** Resolve the mesh trees of L (levels k0..k1) followed by its far ones into one instance buffer. Returns it and the index of the first far tree. */
  private resolve(f: Frame, L: Lists, k0: number, k1: number): [WebGLBuffer, number] {
    let o = 0;
    for (let q = k0 * MODELS; q < k1 * MODELS; q++) { this.pack.set(L.near[q].subarray(0, L.nearN[q]), o); o += L.nearN[q]; }
    this.pack.set(L.far.subarray(0, Math.min(L.farN, this.pack.length - o)), o);
    const p = this.place.use() as Resolve; this.field.bind(p, f); this.sites.bindState(p); this.stream.set(this.pack, o + L.farN);
    if (this.drawn !== f.index) { this.drawn = f.index; this.pass = 0; }
    return [this.place.run(this.stream, o + L.farN, this.pass++ % 5), o];
  }
  private meshes(L: Lists, buf: WebGLBuffer, k: number, from: number): number {
    const gl = this.gl; let o = from;
    for (let m = 0; m < MODELS; m++) {
      const n = L.nearN[m + k * MODELS], mesh = (k ? this.mid : this.near)[m];
      if (n && mesh) { gl.bindVertexArray(mesh.vao); instanceVecs(gl, buf, 6, o); mesh.draw(n); this.stats.tris += mesh.tris * n; }
      o += n;
    }
    return o;
  }
  private quads(buf: WebGLBuffer, n: number, first: number): void {
    const gl = this.gl;
    if (!n) return;
    gl.bindVertexArray(this.impVao); instanceVecs(gl, buf, 6, first); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
  }
  private common(p: Shader, f: Frame, vp: Mat4): Shader {
    p.m4('uVP', vp); p.v4s('uDim[0]', this.dim); p.v3('uEye', f.cam.pos); this.field.bindLens(p, f); p.f('uT', f.time); p.f('uJit', 5.588238 * (f.index % 64)); p.tex('uNoise', 2, this.field.noise, this.gl.TEXTURE_3D); return p;
  }

  opaque(f: Frame, vp: Mat4): void {
    const gl = this.gl, z = clamp(0.57 / Math.tan(f.cam.fovY / 2), 0.8, 2) * (f.quality === 'low' ? 0.6 : f.quality === 'medium' ? 0.8 : 1), d0 = NEAR * z, d1 = FAR * z, L = this.a;
    this.sort(L, frustum(f.viewProj, this.planes), f.cam.pos, true, d0, d1);
    this.stats = { near: 0, mid: 0, far: L.farN, tris: L.farN * 2 };
    for (let m = 0; m < MODELS; m++) { this.stats.near += L.nearN[m]; this.stats.mid += L.nearN[m + MODELS]; }
    const [buf, first] = this.resolve(f, L, 0, 2);
    gl.disable(gl.CULL_FACE);
    const p = this.main.use(); this.r.bindLit(p, f); this.common(p, f, vp); p.tex('uAtA', 6, this.atlas.a, gl.TEXTURE_2D_ARRAY).tex('uAtB', 7, this.atlas.b, gl.TEXTURE_2D_ARRAY);
    p.f('uLod', 0, d0, 0, 0); const o = this.meshes(L, buf, 0, 0);
    p.f('uLod', d0, d1, 0, 0); this.meshes(L, buf, 1, o);
    const q = this.impMain.use(); this.r.bindLit(q, f); this.common(q, f, vp); q.tex('uImA', 6, this.imp.a, gl.TEXTURE_2D_ARRAY).tex('uImB', 7, this.imp.b, gl.TEXTURE_2D_ARRAY);
    q.f('uLod', d1, 0, 0, 0).f('uLight', 0, 0, 0, 0); this.quads(buf, L.farN, first);
    gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
  }
  shadow(f: Frame, lvp: Mat4): void {
    const gl = this.gl, span = 2 / Math.hypot(lvp[0], lvp[4], lvp[8]), L = this.b, close = span < 130, to = norm([-lvp[2], -lvp[6], -lvp[10]]); // towards the sun, or the moon at night
    frustum(lvp, this.planes); this.planes[4 * 4 + 3] += 200; // casters in front of the light volume still count
    this.sort(L, this.planes, f.cam.pos, false, -10, close ? 46 : -10);
    const [buf, first] = this.resolve(f, L, 1, 2);
    gl.disable(gl.CULL_FACE);
    if (close) { const p = this.common(this.depth.use(), f, lvp); p.tex('uAtA', 6, this.atlas.a, gl.TEXTURE_2D_ARRAY).f('uLod', 0, 0, 0, 0); this.meshes(L, buf, 1, 0); }
    const q = this.common(this.impDepth.use(), f, lvp); q.tex('uImA', 6, this.imp.a, gl.TEXTURE_2D_ARRAY).f('uLod', 0, 0, 0, 0).f('uLight', to[0], to[1], to[2], 1); this.quads(buf, L.farN, first);
    gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
  }
  /** Height of the tree on a site, m (0 = none, or lying). */
  tall(id: number): number {
    const S = this.sites, c = S.code[id], t = this.models[(c & 63) - 1]; if (!t || c & FALLEN) return 0;
    return t.height * (0.74 + (0.5 * (hashU((((id ^ SITE_SALT) >>> 0) ^ 0x5bd1e995) >>> 0) >>> 16)) / 65535) * Math.pow(S.grow[id] / 255, 0.8);
  }
  /** Push a body away from standing trunks (living or charred). */
  collide(pos: Vec3, radius: number): Vec3 {
    const S = this.sites, [f, i, j] = gridOf(pos, SN), alt = Math.hypot(...pos) - R;
    for (let y = Math.floor(j) - 1; y <= j + 1; y++) for (let x = Math.floor(i) - 1; x <= i + 1; x++) {
      if (x < 0 || y < 0 || x >= SN || y >= SN) continue;
      const id = (f * SN + y) * SN + x, g = S.grow[id] / 255, c = S.code[id], t = this.models[(c & 63) - 1];
      if (g < 0.15 || c & FALLEN || !t || alt > S.h[id] + t.height * 0.8 || alt < S.h[id] - 3) continue;
      // Size as in treeAt(): the fourth hash value of the site.
      const w = (hashU((((id ^ SITE_SALT) >>> 0) ^ 0x5bd1e995) >>> 0) >>> 16) / 65535, r = t.trunk * 1.15 * (0.74 + 0.5 * w) * Math.pow(g, 0.8) + radius, l = R + alt;
      const v: Vec3 = [pos[0] - S.dir[id * 3] * l, pos[1] - S.dir[id * 3 + 1] * l, pos[2] - S.dir[id * 3 + 2] * l], d = Math.hypot(...v);
      if (d < r) pos = mad(pos, d > 1e-3 ? [v[0] / d, v[1] / d, v[2] / d] : norm(cross([0.3, 0.9, 0.1], pos)), r - d);
    }
    return pos;
  }
}
