/** Villages: found where the settlement map says so, laid out on the real terrain, then kept in step with it (floors follow the ground, lights follow life.b). */
import { type Drawable, type Frame, R, type Renderer, type Sim } from '../contracts';
import { whenReady, type GL } from '../gl/gl';
import { add, clamp, cross, dot, len, mad, mul, norm, sub, tangent, type Mat4, type Vec3 } from '../math';
import { MAT, SPRIG0, type TexPair } from './bake';
import { SPAWN_DIR, SPAWN_HEADING } from '../world/gen';
import { FIELD_GLSL, type Field } from './field';
import { cart, haystack, hearth, HUB, hives, scaffold, washing, windmill } from './farm';
import { BARN, boat, house, HOUSES, type HouseModel, LIGHT_Y, lighthouse, pier, YARD } from './housegen';
import { frustum, Mesh, MESH_IN, MeshBuilder, rng, seen, Shader, Stream } from './kit';
import type { Clearing } from './mask';
import { shatter } from './shatter';
import { card } from '../perf/card';
import { largest } from './thin';
import { SN, type Sites } from './sites';

/** The landing view stays an open meadow: nothing farmed, fenced or hung out in front of the visitor. */
const onStage = (p: Vec3, margin: number): boolean => {
  const v = sub(p, SPAWN_DIR), d = len(v) * R - margin;
  return d < 30 || (d < 50 && dot(norm(tangent(v, SPAWN_DIR)), SPAWN_HEADING) > 0.1);
};
type Kind = 'house' | 'light' | 'pier' | 'boat' | 'yard' | 'barn' | 'mill';
/** Index of a yard thing (Item.type). */
export const YARDS = { post: 0, barrel: 1, wood: 2, fence: 3, well: 4, crate: 5, hay: 6, hives: 7, washing: 8, hearth: 9, cart: 10, scaffold: 11 } as const; // scaffold + type of the house, the barn last
export interface Item {
  kind: Kind; type: number; dir: Vec3; fwd: Vec3; right: Vec3; scale: number; seed: number;
  y: number; // height of the origin above R, eased
  want: number; // where the ground wants it
  steep?: number; low?: number; // fall of the land under its corners per metre; its level when it came down
  fell?: number; // when it began to come down
  stand: number; // 1 = upright, 0 = heap of rubble
  town: number; // live settlement value under it, or in the middle of the village for what stands outside
  home?: number; far?: boolean; // that value when the village was founded; stands outside
  rest: number; // s before anybody starts to rebuild
  rad: number; half: [number, number]; // bounding radius, footprint half sizes along right / fwd
  lamp?: Vec3; chimney?: Vec3; tilt?: Vec3;
  spin: number; whirl: number; // angle and speed of the mill's wheel
  frame?: Item; // scaffolding while it is being put up again
  back?: boolean; calm?: number; // time turns back for it (the power of mending); until when nothing knocks it over again
  gold?: number; gilt?: number; // 1..0: gold in its joints after time has turned back; when it was last touched by it
  shed?: number; torn?: number; gust?: number; // share of the tiles and shutters a shock tore off, s since then, which way they flew (angle from fwd towards right)
}
/** A ploughed field: rows run east-west. half = half sizes along east / north, m. */
export interface Field2 { dir: Vec3; east: Vec3; north: Vec3; half: [number, number]; crop: 'grain' | 'greens' }
/** Everything the people need to know about their place. Directions are unit vectors; the ground height comes from sim.ground. */
export interface Village {
  dir: Vec3; rad: number; items: Item[]; paths: Vec3[][]; sea: Vec3 | null; square: Vec3;
  /** Doorstep of every house, in the order of the houses in `items`, and the way out of it. */
  doors: Array<{ dir: Vec3; out: Vec3; house: Item }>;
  fields: Field2[]; barn: Item | null; mill: Item | null; hearth: Item | null; well: Item | null; washing: Item[]; hay: Item[];
}

/** Houses that have just come together again: middle of the foot, size. The power of mending empties the list. */
export const HOMES: Array<{ pos: Vec3; size: number }> = [];

const NEAR = 44, FLOATS = 16;

const VS = `#version 300 es
precision highp float; precision highp int; ${MESH_IN}
uniform vec3 uHub;
layout(location=5) in vec4 iA; layout(location=6) in vec4 iB; layout(location=7) in vec4 iC; layout(location=8) in vec4 iD;
layout(location=9) in vec4 aPc; layout(location=10) in vec4 aPa; // the piece it breaks off with: middle, number; side it lies on, radius
uniform mat4 uVP; uniform vec2 uLod; out vec3 vP, vN; out vec2 vUv; out vec4 vA; flat out vec2 vL; flat out vec4 vI; flat out vec3 vPaint; out vec2 vFade; out float vY;
${FIELD_GLSL}
vec3 pick(vec3 a, vec3 b, vec3 c, vec3 d, float r) { return r < 0.25 ? a : r < 0.5 ? b : r < 0.75 ? c : d; }
void main() {
  vec3 up = iC.xyz, f = iB.xyz, r = cross(up, f), q = aPos, nr = aNrm.xyz, pc = aPc.xyz, pa = aPa.xyz; float st = iC.w, sd = iB.w;
  if (aB.z > 0.5) { float c = cos(iD.z), s = sin(iD.z); mat2 m = mat2(c, s, -s, c); q.xy = uHub.xy + m * (q.xy - uHub.xy); nr.xy = m * nr.xy; pc.xy = uHub.xy + m * (pc.xy - uHub.xy); pa.xy = m * pa.xy; } // the mill's wheel
  q *= iA.w;
  int skin = int(aB.x * 255.0 + 0.5); float fly = 0.0; // > 0: time turns back, the piece swings home on an arc
  if (st < 0.999) { // every piece falls for itself, beams whole, walls and roofs in slabs; put up again they find their places one after the other
    uint id = uint(aPc.w) * 37u + uint(sd * 4096.0) * 131u; vec3 h = vec3(h01(id + 7u), h01(id + 91u), h01(id + 577u)) - 0.5, c = pc * iA.w, e = q - c;
    float late = 0.42 * (h.y + 0.5), go = clamp((1.02 - 1.02 * st - late) / (1.0 - late), 0.0, 1.0), g = go * go, loose = 0.35 + 1.1 * smoothstep(2.4, 0.5, aPa.w) + 2.6 * step(0.445, abs(h.z)) * step(aPa.w, 2.1);
    vec3 a = dot(pa, pa) > 0.5 ? pa : vec3(0.0, 1.0, 0.0), b = normalize(vec3(h.x * loose, 1.0, h.z * loose)), x = cross(a, b); float s = length(x), turn = atan(s, dot(a, b)) * smoothstep(0.0, 0.9, go), yaw = (h.x + h.z) * 2.6 * go; if (iD.w < 0.0) { fly = 4.0 * go * (1.0 - go); yaw += fly * (1.0 + 5.0 * h.y); } x = s > 1e-3 ? x / s : vec3(1.0, 0.0, 0.0);
    float beam = skin == ${MAT.planks} || skin == ${MAT.barkOak} ? smoothstep(1.3, 1.6, aPa.w) : 0.0, sheet = smoothstep(0.6, 1.0, aPa.w) * (1.0 - beam) * g; e *= 1.0 - 0.42 * sheet; // roof and wall crumble and sag, beams stay long and end on top
    e = spin(spin(e, x, turn), b, yaw); nr = spin(spin(nr, x, turn), b, yaw); float sag = sheet * (0.1 + 0.34 * (h.x + 0.5)); nr = normalize(nr + vec3(e.x, 0.0, e.z) * 2.0 * sag * sign(nr.y + 1e-3)); e.y -= sag * dot(e.xz, e.xz);
    c.xz = c.xz * (1.0 + 0.2 * g) + h.xz * (1.0 + 0.25 * max(0.0, c.y)) * g; c.y = mix(c.y, 0.08 + (0.14 * max(0.0, c.y) + 0.55 * (h.y + 0.5)) * (0.45 + 0.9 * smoothstep(3.6, 0.6, length(c.xz))), g); c.y += g * 0.3 * beam - 0.16 * sheet; if (fly > 0.0) { float w = fly * (0.7 + 1.2 * h.x), cs = cos(w), sn = sin(w); c.xz = mat2(cs, sn, -sn, cs) * c.xz * (1.0 + 0.5 * fly * (h.z + 0.7)); c.y += fly * (0.8 + 3.2 * (h.z + 0.5)); } q = c + e; }
  float shed = 0.0;
  if (iD.w > 0.0 && st > 0.999 && aPc.y > 1.5 && aPa.w < 0.8 && (skin == ${MAT.shingle} || int(aB.y * 255.0 + 0.5) == 2)) { // the house stands, but the shock tears tiles and shutters off it
    uint id = uint(aPc.w) * 37u + uint(sd * 4096.0) * 131u; float lot = floor(iD.w) / 255.0 - h01(id + 313u);
    if (lot > 0.0) {
      vec3 h = vec3(h01(id + 7u), h01(id + 91u), h01(id + 577u)), c = pc * iA.w, e = (q - c) * min(1.0, lot * 40.0), a = dot(pa, pa) > 0.5 ? pa : vec3(0.0, 1.0, 0.0), x = vec3(-a.z, 0.0, a.x);
      float rise = 1.2 + 5.2 * h.x, T = (rise + sqrt(rise * rise + 19.6 * c.y)) / 9.8, t = clamp(fract(iD.w) * 8.0 - 0.3 * h.y, 0.0, T), s = length(x), turn = (atan(s, a.y) + 6.28319 * (1.0 + floor(2.9 * h.y))) * t / T; x = s > 1e-3 ? x / s : vec3(1.0, 0.0, 0.0);
      e = spin(e, x, turn); nr = spin(nr, x, turn); c += (vec3(sin(iD.y), 0.0, cos(iD.y)) * (2.0 + 8.0 * h.z * h.z) + vec3(h.y - 0.5, 0.0, h.x - 0.5) * 3.5) * t; c.y += rise * t - 4.9 * t * t; q = c + e; shed = t / T; } }
  vP = iA.xyz + r * q.x + up * q.y + f * q.z; vN = normalize(r * nr.x + up * nr.y + f * nr.z);
  if (shed > 0.7) { vec3 d = normalize(vP); vec4 sf = textureLod(uSurfV, d, 0.0); vP = mix(vP, d * (PR + sf.r + sf.g + 0.05 + q.y), smoothstep(0.7, 1.0, shed)); }
  if (st < 0.999) { vec4 sf; vec3 d = normalize(vP), gn = surfNormal(d, 1.6, sf); float k = (1.0 - st) * (1.0 - st) * (1.0 - fly), fl = dot(vN, d); vP = mix(vP, d * (PR + sf.r + 0.06 + max(q.y, 0.0) - (1.5 + q.y) * smoothstep(0.15, 0.6, sf.b)), k); vN = normalize(vN - d * fl * k + gn * fl * k); } // rubble lies on the land as it is now; lava swallows it
  if (uBlastK.x > 0.001 && q.y > 0.3) { vec3 b = blastAt(up); vP += (b * 0.03 + cross(up, b) * 0.012 * sin(uT * 34.0 + sd * 40.0)) * min(q.y, 9.0); } // the shock front shakes what it does not bring down
  if (aB.w > 0.0) { vec3 w = windAt(iA.xyz).xyz * 0.62 + pullAt(up) * 1.1 + blastAt(up); float rp = sin(uT * 5.5 + q.x * 4.0 - q.y * 5.0 + sd * 40.0) * 0.5 + 0.5 * sin(uT * 8.3 + q.x * 7.0); vec3 o = w * aB.w * (0.62 + 0.14 * rp) + f * rp * aB.w * (0.03 + 0.07 * length(w)); vP += o + up * dot(o, o) * 0.42; vN = normalize(vN + r * rp * 0.25 * aB.w); } vUv = aUv; vA = aA; vY = aPos.y;
  int slot = int(aB.y * 255.0 + 0.5); float a = fract(sd * 7.13), b = fract(sd * 23.7);
  vec3 p = vec3(1.0);
  if (slot == 1) p = pick(vec3(1.0, 0.97, 0.9), vec3(0.98, 0.86, 0.68), vec3(0.93, 0.79, 0.7), vec3(0.86, 0.92, 0.92), a);
  else if (slot == 2) p = pick(vec3(0.32, 0.62, 0.72), vec3(0.95, 0.36, 0.22), vec3(0.4, 0.66, 0.42), vec3(1.25, 0.95, 0.45), b) * 1.15;
  else if (slot == 3) p = pick(vec3(0.95, 0.88, 0.85), vec3(1.25, 0.8, 0.62), vec3(0.72, 0.8, 0.95), vec3(1.05, 1.0, 0.8), fract(sd * 3.9));
  else if (slot == 4) p = vec3(1.1, 1.0, 0.85); else if (slot == 5) p = mix(vec3(0.12, 0.2, 0.05), vec3(0.2, 0.28, 0.07), aA.z); else if (slot == 6) p = pick(vec3(1.0, 0.2, 0.15), vec3(1.0, 0.75, 0.3), vec3(0.95, 0.5, 0.75), vec3(1.0, 0.95, 0.9), a);
  else if (slot == 7) p = vec3(0.6, 0.43, 0.16); else if (slot == 8) p = pick(vec3(0.78, 0.75, 0.68), vec3(0.72, 0.66, 0.52), vec3(0.8, 0.78, 0.74), vec3(0.66, 0.7, 0.74), b); else if (slot == 9) p = pick(vec3(0.55, 0.12, 0.06), vec3(0.1, 0.25, 0.4), vec3(0.62, 0.38, 0.07), vec3(0.16, 0.3, 0.12), a); else if (slot == 10) p = pick(vec3(0.12, 0.2, 0.34), vec3(0.3, 0.2, 0.12), vec3(0.42, 0.1, 0.1), vec3(0.2, 0.22, 0.2), b);
  vPaint = p; vL = vec2(floor(aB.x * 255.0 + 0.5), float(slot)); vI = vec4(iD.x, sd, iD.w > 0.0 ? min(st, 0.998) : st, iD.w > -1e-3 ? 0.0 : st < 0.999 ? -0.12 - fly : -iD.w);
  float dist = distance(iA.xyz, uEye); vFade = vec2(uLod.x > 0.0 ? smoothstep(uLod.x * 0.92, uLod.x * 1.08, dist) : 1.0, uLod.y > 0.0 ? smoothstep(uLod.y * 0.92, uLod.y * 1.08, dist) : 0.0);
  gl_Position = uVP * vec4(vP, 1.0);
}`;
const FADE_GLSL = `uniform float uJit; float ign(vec2 p) { return fract(52.9829189 * fract(dot(p + uJit, vec2(0.06711056, 0.00583715)))); }
bool gone(vec2 f) { float d = ign(gl_FragCoord.xy); return d >= f.x || d < f.y; }`;
const FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int; ${lit}
in vec3 vP, vN; in vec2 vUv; in vec4 vA; flat in vec2 vL; flat in vec4 vI; flat in vec3 vPaint; in vec2 vFade; in float vY; uniform highp sampler2DArray uAtA, uAtB; uniform highp sampler3D uNoise; uniform float uHeat; out vec4 o; ${FADE_GLSL}
void main() {
  if (gone(vFade)) discard;
  vec3 N = normalize(vN), up = normalize(vP), V = normalize(uCam - vP); if (vI.z < 0.999 && !gl_FrontFacing) N = -N; float day = dot(up, uSun), night = smoothstep(0.2, 0.02, day), t = vI.x;
  float own = fract(vA.y * 91.7 + vI.y * 13.3), on = smoothstep(0.0, 0.025, mix(0.27, 0.07, fract(own * 7.7 + vI.y)) - day) * step(own * 0.86 + 0.04, t) * step(0.995, vI.z);
  if (vA.w > 0.75) { // window: by day it holds a dark room and the sky, by night a lit one with a lamp, a shelf, sometimes somebody walking past
    vec3 T = normalize(cross(up, N)), c = litSurface(vP, N, vec3(0.012, 0.014, 0.016), 0.12, 0.0, 0.8);
    // Old glass, every pane a little askew: sky and drifting clouds above, the land below.
    float hg = max(length(vP) - 300.0, 0.0); vec3 warp = texture(uNoise, vP * 0.9).rgb - 0.5, rd = reflect(-V, normalize(N + (T * (fract(own * 3.3) - 0.5) + up * (fract(own * 5.9) - 0.5)) * 0.09 + warp * 0.07)), sideL = lit_sky(hg, day, 1.0) * lit_gloom(up), topL = lit_sky(hg, day, 0.0) * lit_gloom(up);
    float ru = dot(rd, up), puff = smoothstep(0.44, 0.62, texture(uNoise, rd * 0.55 + vec3(uTime * 0.0012, 0.0, own * 0.2)).g); vec3 sky = mix(sideL * 1.3, topL * 0.9, clamp(ru * 1.4, 0.0, 1.0)) * (0.8 + 0.9 * puff * smoothstep(0.0, 0.25, ru)); sky = mix(sideL * vec3(0.16, 0.2, 0.1), sky, smoothstep(-0.05, 0.04, ru + warp.r * 0.06));
    float glare = 0.16 + 0.75 * pow(1.0 - max(dot(N, V), 0.0), 3.0), close = smoothstep(70.0, 45.0, distance(uCam, vP));
    if (on > 0.0 || close > 0.0) {
      vec3 p = vec3((vUv.x - 0.5) * 0.74, (vUv.y - 0.5) * 0.88, 0.0), d = vec3(-dot(V, T), -dot(V, up), max(0.06, dot(V, N))), wall = vec3(1.25 + 0.7 * own, 1.15, 2.3), side = (sign(d) * vec3(wall.xy, wall.z) - p) / (d + step(abs(d), vec3(1e-4)) * 1e-4); float tt = min(side.x, min(side.y, side.z)); vec3 h = p + d * tt, L = vec3((fract(own * 5.3) - 0.5) * 1.3, 0.42, 1.25);
      float back = step(side.z, tt + 1e-3), low = step(h.y, -1.1), q = distance(h, L), lum = 0.42 / (0.22 + q * q); vec3 tone = mix(vec3(0.62, 0.42, 0.26), vec3(0.5, 0.3, 0.2), fract(own * 9.1)); tone = mix(tone, vec3(0.32, 0.18, 0.09), low);
      vec2 b = vec2(h.x + 0.35 - 0.7 * own, h.y - 0.28); float shelf = back * step(abs(b.x), 0.42) * max(step(abs(b.y), 0.025), step(0.0, b.y) * step(b.y, 0.1 + 0.13 * fract(sin(floor(b.x * 13.0) * 91.7 + own * 40.0) * 437.5)) * step(0.25, fract(sin(floor(b.x * 13.0) * 17.3 + own * 9.0) * 91.3)));
      tone = mix(tone, vec3(0.13, 0.07, 0.05) + 0.16 * fract(vec3(3.1, 7.7, 5.3) * floor(b.x * 13.0 + 7.0)) , shelf);
      float who = (fract(uTime * 0.021 + own * 3.0) - 0.5) * 9.0 * (own > 0.5 ? 1.0 : -1.0), zt = (1.7 - p.z) / d.z; vec2 man = p.xy + d.xy * zt - vec2(who, -0.55); float body = smoothstep(0.03, -0.02, min(length(man * vec2(1.0, 0.42)) - 0.23, length(man - vec2(0.0, 0.72)) - 0.12)); // legs are below the sill
      vec2 toL = L.xy - p.xy - d.xy * ((L.z - p.z) / d.z); float lamp = exp(-dot(toL, toL) * 90.0) * 5.0 + exp(-dot(toL, toL) * 9.0) * 0.35, flick = 0.94 + 0.06 * sin(uTime * (2.0 + own * 3.0) + own * 40.0) * sin(uTime * 5.3 + own * 11.0);
      vec3 lit = tone * lum * mix(1.0, 0.12, body) * 2.2 * vec3(1.0, 0.62, 0.3) + vec3(1.0, 0.66, 0.3) * lamp * mix(1.0, 0.1, body * step(1.7, L.z)); float fold = sin(vUv.x * 46.0 + sin(vUv.y * 5.0) * 1.3) * 0.5 + 0.5, cloth = smoothstep(0.31, 0.36, abs(vUv.x - 0.5) + 0.05 * sin(vUv.y * 3.4 + own * 9.0)) * step(0.3, fract(own * 13.7));
      vec3 drape = mix(vec3(0.75, 0.24, 0.09), vec3(0.8, 0.5, 0.2), fract(own * 21.0)) * (0.28 + 0.4 * fold), dayl = tone * sideL * mix(1.0, 0.3, body) * 0.75 / (0.7 + h.z * h.z);
      c += (mix(lit, drape, cloth) * on * flick * 1.25 + mix(dayl, drape * sideL * 1.3, cloth) * close) * (1.0 - glare); }
    c += sky * glare * vI.z;
    o = vec4(applyAir(c, vP), 1.0); return; }
  if (vA.w > 0.25) { float fl = 0.9 + 0.1 * sin(uTime * 7.0 + vI.y * 50.0) * sin(uTime * 3.1); bool big = vA.y < 0.01; vec3 c = vec3(0.35, 0.3, 0.2) * 0.4 + vec3(1.0, 0.62, 0.26) * (big ? 14.0 : 3.6) * fl * night * step(0.12, t); o = vec4(applyAir(c, vP), 1.0); return; }
  vec3 k = vec3(vUv, vL.x); vec4 c = texture(uAtA, k), m = texture(uAtB, k); bool leaf = vL.x >= ${SPRIG0}.0; if (leaf && c.a < 0.4) discard;
  vec3 dx = dFdx(vP), dy = dFdy(vP); vec2 ux = dFdx(vUv), uy = dFdy(vUv); vec3 px = cross(dy, N), py = cross(N, dx), T = px * ux.x + py * uy.x, B = px * ux.y + py * uy.y; float iv = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12)); vec2 tn = m.xy * 2.0 - 1.0;
  vec3 n = normalize(N + (T * tn.x + B * tn.y) * iv * 0.9), a = c.rgb * c.rgb;
  if (leaf) { a *= vec3(0.56, 0.62, 0.62); if (vL.y > 0.5) a = mix(a, vPaint * (0.35 + dot(a, vec3(0.6))), smoothstep(0.1, 0.22, min(a.r, a.b))); } else if (vL.y > 0.5) { vec3 g = vec3(dot(a, vec3(0.3, 0.5, 0.2))); float worn = smoothstep(0.35, 0.6, texture(uNoise, vP * 0.8).g + c.a * 0.25 - 0.1); vec3 pa = vL.y > 3.5 && vL.y < 6.5 && vL.x > 6.5 ? vPaint * 0.62 : vPaint; a = vL.y > 6.5 && vL.y < 7.5 ? vPaint * (0.5 + 0.55 * vA.z) * (0.75 + 0.5 * c.a) : vL.y > 4.5 ? vPaint * (0.6 + 0.5 * vA.z) : vL.y > 1.5 && vL.y < 2.5 ? mix(a, g * vPaint * 1.35, worn * 0.92) : a * pa; }
  a *= 0.72 + 0.56 * vA.z;
  if (leaf) { o = vec4(applyAir(litSurface(vP, n, a * mix(1.0, 0.6, 1.0 - vI.z), 0.97, 0.55 * m.z, vA.x * m.a), vP), 0.8); return; }
  // Weather: rain streaks and splashed earth low on the walls, moss where it is damp and flat.
  float h = vY, dn = texture(uNoise, vP * 0.33).r, wetl = texture(uLife, up).g, flatn = dot(n, up); a = mix(a, a * vec3(0.62, 0.56, 0.46), smoothstep(0.7, 0.0, h + (dn - 0.5) * 0.9) * step(vL.y, 1.5) * 0.7); bool cloth = vL.y > 7.5;
  float moss = smoothstep(0.52, 0.72, texture(uNoise, vP * 0.55).b + (flatn - 0.5) * 0.35 + (wetl - 0.5) * 0.3) * smoothstep(0.1, 0.5, flatn) * step(vL.y, 3.5); a = mix(a, vec3(0.05, 0.075, 0.018) * (0.7 + 0.6 * c.a), moss * 0.85);
  a *= mix(1.0, 0.7, 1.0 - vI.z) * mix(1.0, 0.3, texture(uLife, up).a); float ao = vA.x * mix(1.0, m.a, 0.6);
  vec3 col = litSurface(vP, n, a, cloth || (vL.y > 6.5 && vL.y < 7.5) ? 0.96 : clamp(m.z, 0.4, 0.95), cloth ? 0.55 : 0.0, ao);
  if (vI.w != 0.0) { // time turns back: a warm edge while a piece flies home, then gold in the joints, as in a mended bowl
    vec3 q = vP * 0.075, sx = normalize(cross(N, up + vec3(1e-3, 0.0, 0.0))), sy = cross(N, sx); float w = 0.014 + 0.0008 * distance(uCam, vP), k = 0.22 + 0.78 * smoothstep(0.0, 0.45, day), s0 = textureLod(uNoise, q, 0.0).g, gx = textureLod(uNoise, q + sx * 0.009, 0.0).g - s0, gy = textureLod(uNoise, q + sy * 0.009, 0.0).g - s0;
    float off = abs(s0 - 0.5) * 0.12 / (length(vec2(gx, gy)) + 1e-4), sweep = vY - (1.0 - vI.w) * 17.0, seam = exp(-off * off / (w * w)) + 1.6 * exp(-sweep * sweep / (w * w * 9.0)) + 0.16 * exp(-abs(sweep) * 1.4); // off = metres to the nearest joint; one line of light climbs from the doorstep to the ridge
    col += k * (vI.w < 0.0 ? vec3(1.0, 0.5, 0.12) * -vI.w * (0.10 + 0.9 * pow(1.0 - abs(dot(n, V)), 2.0)) : mix(vec3(1.0, 0.5, 0.1), vec3(1.0, 0.86, 0.52), vI.w * vI.w) * vI.w * (4.0 * seam + 0.10 * vI.w * vI.w)); }
  o = vec4(applyAir(col, vP), 1.0);
}`;
const FS_DEPTH = `#version 300 es
precision highp float; in vec2 vFade; void main() {}`;

const PATH_VS = `#version 300 es
precision highp float; precision highp int; layout(location=0) in vec3 aDir; layout(location=1) in vec4 aUv; uniform mat4 uVP; out vec3 vP; out vec4 vU; out vec3 vN; out float vGone;
${FIELD_GLSL}
void main() { vec4 s; vec3 n = surfNormal(aDir, 0.8, s); vP = aDir * (PR + s.r) + n * 0.045; vU = aUv; vN = n; gl_Position = uVP * vec4(vP, 1.0); vGone = max(step(0.12, s.g), smoothstep(0.12, 0.3, s.b)); } // under water, under lava`;
const PATH_FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int; ${lit}
in vec3 vP, vN; in vec4 vU; in float vGone; uniform highp sampler2DArray uAtA, uAtB; uniform highp sampler3D uNoise; out vec4 o;
void main() {
  if (vGone > 0.5) discard; vec2 uv = vU.xy / 1.5; vec4 c = texture(uAtA, vec3(uv, 9.0)), m = texture(uAtB, vec3(uv, 9.0)); float n = texture(uNoise, vP * 0.6).r, e = 1.0 - abs(vU.z); vec3 d = normalize(vP); vec4 l = texture(uLife, d);
  if (vU.w > 1.5) { // ploughed soil: furrows along the parallels
    if (e * 6.0 + (n - 0.5) * 1.2 < 0.25) discard;
    float S = vU.w > 2.5 ? 0.3 : 0.62, ph = asin(d.y) * ${R}.0 / S * 6.2831853, n2 = texture(uNoise, vP * 2.3).g; vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), d)), north = cross(d, east), gn = normalize(normalize(vN) + north * sin(ph) * 0.55 + (east * (n2 - 0.5) + north * (texture(uNoise, vP * 3.1).r - 0.5)) * 0.9);
    vec3 a = mix(vec3(0.075, 0.05, 0.032), vec3(0.16, 0.112, 0.07), smoothstep(0.25, 0.75, n2 * 0.6 + n * 0.4)) * (0.8 - 0.25 * cos(ph)); a = mix(a, vec3(0.03), l.a * 0.8);
    o = vec4(applyAir(litSurface(vP, gn, a, 0.95, 0.0, 0.85 - 0.2 * cos(ph)), vP), 1.0); return; }
  if (e * 1.5 + (n - 0.5) * 1.6 + (c.a - 0.45) * 0.9 < 0.42 || l.b * vU.w < 0.05) discard;
  vec3 dx = dFdx(vP), dy = dFdy(vP), N = normalize(vN); vec2 ux = dFdx(uv), uy = dFdy(uv); vec3 px = cross(dy, N), py = cross(N, dx), T = px * ux.x + py * uy.x, B = px * ux.y + py * uy.y; float iv = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12)); vec2 t = m.xy * 2.0 - 1.0;
  vec3 a = c.rgb * c.rgb; a = mix(a, vec3(0.045, 0.06, 0.018), smoothstep(0.5, 0.2, c.a) * smoothstep(0.45, 0.65, n)); a = mix(a, vec3(0.03), l.a * 0.8);
  o = vec4(applyAir(litSurface(vP, normalize(N + (T * t.x + B * t.y) * iv), a, 0.85, 0.0, m.a), vP), 1.0);
}`;

export class Villages implements Drawable {
  name = 'villages';
  list: Village[] = [];
  private houses: HouseModel[]; private near: Mesh[] = []; private far: Mesh[] = []; private base: Record<Kind, number>; private lengths: Record<Kind, number>;
  private prog: Shader; private depth: Shader; private path: Shader; private streams: Stream[] = []; private data = new Float32Array(FLOATS * 1024); private planes = new Float32Array(24);
  private makers: Array<() => MeshBuilder> = []; private thin: Array<Mesh | undefined> = []; private sewn = -1;
  /** Far away on a weak card: whole houses (no pieces to fall apart into) without their pegs and trims. A card known to be weak gets them with the other meshes; otherwise one is built per frame, until then the far mesh serves. */
  private lighter(ty: number, f: Frame): Mesh | undefined {
    if (this.thin[ty] || this.sewn === f.index) return this.thin[ty]; this.sewn = f.index;
    return (this.thin[ty] = this.sew(this.makers[ty]()));
  }
  private sew(m: MeshBuilder): Mesh { const all = m.idx; m.idx = Array.from(largest(m.pos, all, 0.93)); const t = new Mesh(this.gl, m); m.idx = all; return t; }
  private pathVao: WebGLVertexArrayObject | null = null; private pathN = 0; private tick = 0; private settled = 0; private prevFront = 0;
  constructor(private gl: GL, private r: Renderer, private field: Field, private sites: Sites, private atlas: TexPair) {
    // Layout needs the sizes at once; the meshes themselves are built one per start-up job.
    const size = (h: (typeof HOUSES)[number]): HouseModel => ({ near: null!, far: null!, W: h.W, L: h.L, top: h.H + h.rise, chimney: [0, 0, 0], door: [0, 0, 0], lamp: [0, 0, 0] });
    this.houses = HOUSES.map(size);
    const things = [YARD.post, YARD.barrel, YARD.wood, YARD.fence, YARD.well, YARD.crate, haystack, hives, washing, hearth, cart, ...[...HOUSES, BARN].map((h) => scaffold(h.W, h.L, h.H, h.rise))];
    const sets: Array<[Kind, Array<() => [MeshBuilder, MeshBuilder]>]> = [
      ['house', HOUSES.map((h, i) => () => { const m = house(h, 100 + i * 17); this.houses[i] = m; return [m.near, m.far]; })], ['light', [() => [lighthouse(true), lighthouse(false)]]], ['pier', [1, 2, 3].map((i) => () => { const m = pier(i); return [m, m]; })],
      ['boat', [() => boat(5, false), () => boat(6, true)].map((f) => () => { const m = f(); return [m, m]; })], ['yard', things.map((f, i) => () => { const m = f(rng(300 + i)); return [m, m]; })],
      ['barn', [() => { const m = house(BARN, 211); return [m.near, m.far]; }]], ['mill', [() => [windmill(true), windmill(false)]]],
    ];
    this.base = {} as Record<Kind, number>; this.lengths = {} as Record<Kind, number>; let slot = 0;
    for (const [k, l] of sets) { this.base[k] = slot; this.lengths[k] = l.length; for (const make of l) { const q = slot++; this.streams[q] = new Stream(gl); this.makers[q] = () => make()[1]; whenReady(() => { const [a, b] = make(); if (card.cls !== 'strong') this.thin[q] = this.sew(b); const n = new Mesh(gl, shatter(a, q)); this.near[q] = n; this.far[q] = a === b ? n : new Mesh(gl, shatter(b, q)); }); } }
    this.prog = new Shader(gl, VS, FS(r.litGlsl), 'village'); this.depth = new Shader(gl, VS, FS_DEPTH, 'village.depth'); this.path = new Shader(gl, PATH_VS, PATH_FS(r.litGlsl), 'village.path');
  }

  // ---- Layout -------------------------------------------------------------------------------------------------------------------------------
  /** Group neighbouring settled cells into villages, then build each one. */
  found(sim: Sim): void {
    const S = this.sites, mark = new Uint8Array(S.h.length), groups: Array<{ c: Vec3; n: number }> = [];
    for (let id = 0; id < mark.length; id++) {
      if (mark[id] || S.life[id * 4 + 2] < 90) continue;
      const todo = [id]; let c: Vec3 = [0, 0, 0], n = 0; mark[id] = 1;
      while (todo.length) {
        const q = todo.pop()!, f = Math.floor(q / SN / SN), j = Math.floor(q / SN) % SN, i = q % SN, w = S.life[q * 4 + 2] / 255; c = mad(c, [S.dir[q * 3], S.dir[q * 3 + 1], S.dir[q * 3 + 2]], w); n += w;
        for (const [a, b] of [[i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]]) if (a >= 0 && b >= 0 && a < SN && b < SN) { const k = (f * SN + b) * SN + a; if (!mark[k] && S.life[k * 4 + 2] >= 90) { mark[k] = 1; todo.push(k); } }
      }
      const g = groups.find((x) => dot(norm(x.c), norm(c)) > Math.cos(24 / R)); if (g) { g.c = add(g.c, c); g.n += n; } else groups.push({ c, n });
    }
    groups.sort((a, b) => b.n - a.n);
    this.list = groups.filter((g) => g.n > 5).slice(0, 16).map((g, i) => this.lay(sim, norm(g.c), Math.sqrt((g.n * 12.5) / Math.PI), i));
    this.buildPaths();
  }
  private lay(sim: Sim, C: Vec3, rad: number, index: number): Village {
    const r = rng(7001 + index * 97), t0 = norm(cross(Math.abs(C[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], C)), b0 = cross(C, t0), items: Item[] = [], paths: Vec3[][] = [];
    const at = (a: number, d: number, from: Vec3 = C): Vec3 => { const w = tangent(add(mul(t0, Math.cos(a)), mul(b0, Math.sin(a))), from); return norm(add(mul(from, Math.cos(d / R)), mul(norm(w), Math.sin(d / R)))); };
    // Nearest open water, averaged over the bearings that reach it.
    let best = 1e9; const reach: number[] = [];
    for (let k = 0; k < 36; k++) { let d = 3; while (d < 62 && sim.ground(at((k / 36) * 6.2832, d)).water < 0.3) d += 1.5; reach.push(d); best = Math.min(best, d); }
    let sx = 0, sy = 0; if (best < 58) reach.forEach((d, k) => { if (d < best + 6) { const w = 1 / (1 + d - best); sx += Math.cos((k / 36) * 6.2832) * w; sy += Math.sin((k / 36) * 6.2832) * w; } });
    const sea = best < 58 ? Math.atan2(sy, sx) : null, face = sea ?? r() * 6.283, seaDir = sea === null ? null : norm(tangent(sub(at(sea, 5), C), C));
    const put = (kind: Kind, type: number, dir: Vec3, fwd: Vec3, half: [number, number], rad2: number, extra: Partial<Item> = {}): Item => { const f = norm(tangent(fwd, dir)), it: Item = { kind, type, dir, fwd: f, right: cross(dir, f), scale: 1, seed: r(), y: 0, want: 0, stand: 1, town: 1, rest: 0, spin: r() * 6, whirl: 0.6, rad: rad2, half, ...extra }; it.want = it.y = this.level(sim, it); items.push(it); return it; };
    const clear = (dir: Vec3, need: number): boolean => items.every((o) => len(sub(o.dir, dir)) * R > need + Math.hypot(...o.half) * 0.92);
    const tryHouse = (a: number, d: number, look: number): boolean => {
      const ty = Math.floor(r() * this.houses.length), m = this.houses[ty], dir = at(a, d), g = sim.ground(dir), hd = Math.hypot(m.W, m.L) / 2;
      if (g.water > 0.02 || g.h < 1.1 || dot(g.normal, dir) < 0.93 || !clear(dir, hd * 0.92 + 0.9)) return false;
      let lo = 1e9, hi = -1e9; for (let k = 0; k < 6; k++) { const q = sim.ground(at((k / 6) * 6.283, hd, dir)); lo = Math.min(lo, q.h); hi = Math.max(hi, q.h); if (q.water > 0.05) return false; }
      if (hi - lo > 1.9) return false;
      // The door looks at the square: +x for houses entered from the long side, +z for the others.
      const f = norm(tangent(sub(at(look, 1), C), dir)), turn = (r() - 0.5) * 0.3, F = norm(add(f, mul(cross(dir, f), turn))), fwd = HOUSES[ty].doorSide ? cross(F, dir) : F;
      put('house', ty, dir, mul(fwd, 1), [m.W / 2 + 0.15, m.L / 2 + 0.15], 6.5, { lamp: m.lamp, chimney: m.chimney });
      return true;
    };
    const toC = (dir: Vec3): number => { const v = tangent(sub(C, dir), C); return Math.atan2(dot(v, b0), dot(v, t0)); }, gate: number[] = [];
    for (let k = 0; k < 7; k++) { const a = face + 0.62 + ((6.283 - 1.24) * (k + 0.5)) / 7 + (r() - 0.5) * 0.12, d = 9.1 + r() * 1.3; if (tryHouse(a, d, toC(at(a, d)))) gate.push(a); }
    for (let k = 0; k < 12; k++) { const a = face + 0.42 + ((6.283 - 0.84) * (k + 0.5)) / 12 + (r() - 0.5) * 0.16, d = clamp(rad * 1.28, 15.5, 19.5) + r() * 2.2; if (items.length < 13) tryHouse(a, d, toC(at(a, d))); }
    // Square, well, lamp posts, and trodden ways to every door.
    const square = C, doorOf = (h: Item): Vec3 => { const m = this.houses[h.type], q = add(mul(h.right, m.door[0] * 1.18), mul(h.fwd, m.door[2] * 1.18)); return norm(mad(h.dir, q, 1 / R)); };
    for (const h of [...items]) { const d = doorOf(h), a = Math.atan2(dot(sub(d, C), b0), dot(sub(d, C), t0)), dd = len(sub(d, C)) * R; const mid = dd > 9 ? at(a + (r() - 0.5) * 0.25, dd * 0.55) : norm(add(C, d)); paths.push([at(a, 2.6), mid, d]); }
    paths.push(Array.from({ length: 13 }, (_, k) => at((k / 12) * 6.2832, 2.7)));
    if (clear(at(face + 3.1, 1.1), 0.6)) put('yard', 4, at(face + 3.1, 1.1), seaDir ?? t0, [0.75, 0.75], 1.6);
    for (const a of [0.55, 2.4, 4.3]) { const d = at(face + a, 4.4); if (clear(d, 0.4)) put('yard', 0, d, sub(C, d), [0.1, 0.1], 1.6, { lamp: [0.5, 1.96, 0] }); }
    // Harbour: a lane to the shore, a jetty into deeper water, boats alongside.
    if (sea !== null && seaDir) {
      let d = 5; while (d < 60 && (() => { const g = sim.ground(at(sea, d)); return g.water < 0.06 && g.h > 0.5; })()) d += 0.5;
      const shore = at(sea, d), out = norm(tangent(sub(at(sea, d + 4), at(sea, d)), shore)), w = sim.ground(at(sea, d + 3)), lvl = w.water > 0.02 ? w.h + w.water : 0; let n = 0;
      paths.push(Array.from({ length: Math.max(2, Math.ceil((d - 3) / 5)) }, (_, k, a = 0) => { void a; return at(sea + 0.1 * Math.sin(k * 1.4) * (k ? 1 : 0), 3 + ((d - 3.4) * k) / Math.max(1, Math.ceil((d - 3) / 5) - 1)); }));
      for (let k = 0; k < 9; k++) { const p = norm(mad(shore, out, (k * 2 - 1.4) / R)), g = sim.ground(norm(mad(p, out, 1 / R))); if (k > 3 && g.water > 1.5 && n > 4) break; put('pier', k % this.lengths.pier, p, out, [0.7, 1], 1.8, { y: lvl + 0.72, want: lvl + 0.72, scale: 1, tilt: [0, 0, 1] }); n++; }
      const side = cross(shore, out);
      for (let k = 0; k < 4; k++) { const s = k % 2 ? 1 : -1, d2 = n * 2 - 3.2 - (k >> 1) * 5 - (k % 2) * 1.4, p = norm(add(shore, mul(add(mul(out, d2), mul(side, s * (2.05 + 0.3 * r()))), 1 / R))); if (d2 > 1 && sim.ground(p).water > 0.45 && sim.ground(norm(mad(p, out, -1.9 / R))).water > 0.25) put('boat', k === 1 ? 1 : 0, p, add(out, mul(side, (r() - 0.5) * 0.16)), [0.8, 2], 2.4); }
      for (const k of [0.6, 0.98]) { const p = norm(add(shore, mul(add(mul(out, n * 2 * k - 1.6), mul(side, 0.62)), 1 / R))); put('yard', 0, p, side, [0.1, 0.1], 1.6, { y: lvl + 0.72, want: lvl + 0.72, tilt: [0, 0, 1], lamp: [0.5, 1.96, 0] }); }
      const cr = norm(add(shore, mul(add(mul(out, -2.4), mul(side, 1.7)), 1 / R))); if (clear(cr, 0.4)) { put('yard', 5, cr, out, [0.6, 0.4], 1); put('yard', 1, norm(mad(cr, side, 0.95 / R)), out, [0.3, 0.3], 0.8); }
      // Lighthouse on the best headland around.
      let pick: Vec3 | null = null, score = 0;
      for (let k = 0; k < 48; k++) for (let q = 20; q < 78; q += 4) { const p = at((k / 48) * 6.2832, q), g = sim.ground(p); if (g.water > 0 || g.h < 2.2 || g.h > 26 || dot(g.normal, p) < 0.9) continue; let open = 0; for (let j = 0; j < 8; j++) { const w = sim.ground(at((j / 8) * 6.2832, 16, p)); if (w.water > 0.6 && Math.abs(w.h + w.water) < 0.8) open++; } const s = open * 2.1 + Math.min(g.h, 14) * 0.45 - q * 0.05; if (open > 1 && s > score && clear(p, 5)) { score = s; pick = p; } }
      if (pick) { const L = put('light', 0, pick, tangent(sub(C, pick), pick), [1.9, 1.9], 9); L.fwd = norm(tangent(sub(C, pick), pick)); L.right = cross(pick, L.fwd); [L.fwd, L.right] = [mul(L.right, -1), L.fwd]; }
    }
    // Yards: firewood against walls, barrels by doors, fences behind.
    for (const h of items.filter((i) => i.kind === 'house')) {
      const m = this.houses[h.type], P = (x: number, z: number): Vec3 => norm(add(h.dir, mul(add(mul(h.right, x), mul(h.fwd, z)), 1 / R)));
      const s = HOUSES[h.type].doorSide ? P(-m.W / 2 - 0.45, m.L * 0.12) : P(-m.W / 2 - 0.45, -m.L * 0.1); put('yard', 2, s, h.right, [0.3, 0.8], 1.1); items[items.length - 1].fwd = mul(h.right, -1); items[items.length - 1].right = cross(items[items.length - 1].dir, items[items.length - 1].fwd);
      if (r() > 0.35) put('yard', 1, HOUSES[h.type].doorSide ? P(m.W / 2 + 0.42, m.L * 0.2) : P(m.W * 0.34, m.L / 2 + 0.42), h.fwd, [0.3, 0.3], 0.8);
      if (r() > 0.3) { const bx = HOUSES[h.type].doorSide; for (let k = -2; k < 2; k++) { const p = bx ? P(-m.W / 2 - 3.4, k * 2) : P(k * 2, -m.L / 2 - 3.2); if (!onStage(p, 1) && clear(p, 0.2) && sim.ground(p).water < 0.01) put('yard', 3, p, bx ? mul(h.right, 1) : mul(h.fwd, -1), [0.1, 0.1], 1.2, bx ? {} : {}); } }
    }
    // Round the square: a hearth with logs to sit on. Behind some houses: a washing line.
    let hearthIt: Item | null = null; for (const [a, d] of [[1.3, 4.6], [-1.4, 4.8], [3.0, 5.2], [0, 5]]) { const p = at(face + a, d); if (!hearthIt && clear(p, 1.6)) hearthIt = put('yard', YARDS.hearth, p, t0, [0.7, 0.7], 2.4, { lamp: [0, 0.45, 0] }); }
    const lines: Item[] = [], hay: Item[] = []; for (const h of items.filter((i) => i.kind === 'house')) { if (lines.length > 2) break; const out = norm(tangent(sub(h.dir, C), h.dir)), p = norm(add(h.dir, mul(add(mul(out, 5.2), mul(cross(h.dir, out), (r() - 0.5) * 3)), 1 / R))), g = sim.ground(p); if (g.water < 0.01 && g.h > 1.2 && dot(g.normal, p) > 0.93 && !onStage(p, 2) && clear(p, 1.9)) lines.push(put('yard', YARDS.washing, p, out, [0.15, 0.15], 2.6)); }
    // Out in the open: fields, a barn beside the first one, the mill where the wind gets at it.
    const fields: Field2[] = [], frame = (p: Vec3): [Vec3, Vec3] => { const e = norm(cross([0, 1, 0], p)); return [e, cross(p, e)]; };
    const even = (p: Vec3, hx: number, hz: number, min: number): number => { const [e, n] = frame(p); let lo = 1e9, hi = -1e9; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const q = norm(add(p, mul(add(mul(e, i * hx), mul(n, j * hz)), 1 / R))), g = sim.ground(q); if (g.water > 0.01 || g.h < 1.7 || dot(g.normal, q) < min) return 1e9; lo = Math.min(lo, g.h); hi = Math.max(hi, g.h); } return hi - lo; };
    const apart = (p: Vec3, need: number): boolean => fields.every((q) => len(sub(q.dir, p)) * R > need + Math.hypot(...q.half) * 0.82), offSea = (a: number): boolean => sea === null || Math.cos(a - sea) < 0.72;
    if (Math.abs(C[1]) < 0.9) for (let n = 0; n < 3; n++) {
      const half: [number, number] = [6.4 - n * 0.7, 4.6 - n * 0.4]; let pick: Vec3 | null = null, score = 1e9;
      for (let k = 0; k < 30; k++) for (let d = 21; d < 50; d += 3) { const a = (k / 30) * 6.2832, p = at(a, d); if (!offSea(a) || onStage(p, 9) || !clear(p, 6.6) || !apart(p, 7.4)) continue; const s = even(p, half[0], half[1], 0.9) + d * 0.07 + r() * 0.3; if (s < score) { score = s; pick = p; } }
      if (!pick || score > 9) break;
      const [east, north] = frame(pick), P = (x: number, z: number): Vec3 => norm(add(pick!, mul(add(mul(east, x), mul(north, z)), 1 / R))); fields.push({ dir: pick, east, north, half, crop: n === 1 ? 'greens' : 'grain' });
      for (const s of [-1, 1]) for (let k = -3; k < 3; k++) { const p = P(k * 2 + 2, s * (half[1] + 0.75)); if ((s > 0 || k !== 0) && clear(p, 0.3) && sim.ground(p).water < 0.01) put('yard', YARDS.fence, p, mul(north, 1), [0.1, 0.1], 1.4); }
      const stack = P(half[0] + 1.6, -half[1] * 0.4); if (n !== 1 && clear(stack, 1.1)) hay.push(put('yard', YARDS.hay, stack, east, [1, 1], 2.4, { scale: 0.85 + 0.3 * r() })); const more = P(half[0] + 2.0, half[1] * 0.5); if (n === 0 && clear(more, 1.4)) put('yard', YARDS.cart, more, add(north, mul(east, 0.4)), [0.8, 1.6], 2.6);
      const hv = P(-half[0] - 1.3, 0); if (n === 1 && clear(hv, 1.2)) put('yard', YARDS.hives, hv, east, [1.0, 0.4], 1.5);
    }
    let barnIt: Item | null = null, millIt: Item | null = null;
    if (fields.length) { let score = 1e9, pick: Vec3 | null = null; for (let k = 0; k < 24; k++) for (let d = 9; d < 17; d += 2) { const p = at((k / 24) * 6.2832, d, fields[0].dir); if (onStage(p, 5) || !clear(p, 4.6) || !apart(p, 4.4) || items.some((i) => i.kind === 'light' && len(sub(i.dir, p)) * R < 15)) continue; const s = even(p, 2.8, 3.8, 0.93) + len(sub(p, C)) * R * 0.05; if (s < score) { score = s; pick = p; } } if (pick && score < 5) barnIt = put('barn', 0, pick, cross(norm(tangent(sub(fields[0].dir, pick), pick)), pick), [BARN.W / 2 + 0.15, BARN.L / 2 + 0.15], 7.5); }
    { let score = -1e9, pick: Vec3 | null = null; for (let k = 0; k < 36; k++) for (let d = 24; d < 62; d += 4) { const p = at((k / 36) * 6.2832, d), g = sim.ground(p); if (g.water > 0 || g.h < 2.5 || g.h > 24 || dot(g.normal, p) < 0.955 || onStage(p, 3) || !clear(p, 5.5) || !apart(p, 4)) continue; const s = g.h * 0.55 - d * 0.1 - even(p, 2, 2, 0.9); if (s > score) { score = s; pick = p; } }
      if (pick) { const w = this.field.breeze(mul(pick, R)); millIt = put('mill', 0, pick, add(mul(norm(w), -1), mul(norm(tangent(sub(C, pick), pick)), 0.9)), [2.0, 2.0], 10.5); } }
    const homes = items.filter((i) => i.kind === 'house');
    return { dir: C, rad: rad + 14, items, paths, sea: seaDir, square, fields, barn: barnIt, mill: millIt, hearth: hearthIt, well: items.find((i) => i.kind === 'yard' && i.type === YARDS.well) ?? null, washing: lines, hay, doors: homes.map((h) => { const d = doorOf(h); return { dir: d, out: norm(tangent(sub(d, h.dir), d)), house: h }; }) };
  }
  /** Ground level an item should stand on (m above R): houses take the highest corner, the plinth hides the rest. */
  private level(sim: Sim, it: Item): number {
    if (it.tilt) return it.want || it.y;
    const g = sim.ground(it.dir);
    if (it.kind === 'boat') return g.h + Math.max(0, g.water);
    if (it.kind === 'yard') return g.h;
    let h = g.h, lo = 1e9, hi = -1e9; for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) { const c = sim.ground(norm(add(it.dir, mul(add(mul(it.right, x * it.half[0] * 0.92), mul(it.fwd, z * it.half[1] * 0.92)), 1 / R)))).h; lo = Math.min(lo, c); hi = Math.max(hi, c); h = Math.max(h, c - (it.kind === 'light' || it.kind === 'mill' ? 0.5 : 0)); }
    it.steep = (hi - lo) / (1.84 * Math.hypot(...it.half));
    return h + 0.1;
  }
  /** Ribbons of trodden stones, 5 vertices across, pinned to the live terrain by the vertex shader. */
  private buildPaths(): void {
    const v: number[] = [], idx: number[] = []; let run = 0;
    for (const vil of this.list) for (const p of vil.paths) {
      const pts: Vec3[] = [];
      for (let i = 0; i < p.length - 1; i++) { const a = p[Math.max(0, i - 1)], b = p[i], c = p[i + 1], d = p[Math.min(p.length - 1, i + 2)], n = Math.max(1, Math.round((len(sub(c, b)) * R) / 0.45)); for (let k = 0; k < n + (i === p.length - 2 ? 1 : 0); k++) { const t = k / n, q = (e: 0 | 1 | 2): number => 0.5 * (2 * b[e] + (c[e] - a[e]) * t + (2 * a[e] - 5 * b[e] + 4 * c[e] - d[e]) * t * t + (3 * b[e] - a[e] - 3 * c[e] + d[e]) * t * t * t); pts.push(norm([q(0), q(1), q(2)])); } }
      const base = v.length / 7, w = p.length > 12 ? 2.6 : 0.95; run += 3.7;
      pts.forEach((q, i) => { const t = norm(sub(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)])), s = cross(q, t), end = Math.min(1, Math.min(i, pts.length - 1 - i) / 2 + 0.55); if (i) run += len(sub(q, pts[i - 1])) * R; for (let k = -2; k <= 2; k++) { const d = norm(mad(q, s, (k * 0.5 * w) / R)); v.push(d[0], d[1], d[2], k * 0.5 * w, run, (k / 2) * (1 / end), 1); } });
      for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k < 4; k++) { const a = base + i * 5 + k; idx.push(a, a + 1, a + 6, a, a + 6, a + 5); }
    }
    for (const vil of this.list) for (const q of vil.fields) {
      const nx = 22, nz = 16, base = v.length / 7, hx = q.half[0] + 0.5, hz = q.half[1] + 0.5;
      for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) { const x = (i / nx) * 2 - 1, z = (j / nz) * 2 - 1, d = norm(add(q.dir, mul(add(mul(q.east, x * hx), mul(q.north, z * hz)), 1 / R))); v.push(d[0], d[1], d[2], x * hx, z * hz, Math.max(Math.abs(x), Math.abs(z)), q.crop === 'grain' ? 3 : 2); }
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const a = base + j * (nx + 1) + i; idx.push(a, a + 1, a + nx + 2, a, a + nx + 2, a + nx + 1); }
    }
    const gl = this.gl; this.pathVao = gl.createVertexArray(); gl.bindVertexArray(this.pathVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW); gl.bindVertexArray(null); this.pathN = idx.length;
  }

  // ---- Every frame --------------------------------------------------------------------------------------------------------------------------
  update(f: Frame): void {
    if (!this.list.length) return;
    this.tick++; this.settled += f.dt;
    const S = this.sites, front = this.field.front, power = f.sim.blast?.power ?? 0, bd = f.sim.blast?.dir;
    this.list.forEach((v, vi) => {
      const close = len(sub(mul(v.dir, R + 5), f.cam.pos)) < 90, hot = bd !== undefined && front > this.prevFront, heart = S.at(v.dir); // what stands far out lives with the middle of the village
      const built: Item[] = [];
      v.items.forEach((it, k) => {
        const calm = (it.calm ?? 0) > f.time; if ((this.tick + k + vi * 7) % (calm ? 3 : close ? 12 : 90) === 0) {
          it.want = this.level(f.sim, it);
          // Land that lifts slowly carries its houses along; land that leaps up, drops away or tips over brings them down.
          const leap = it.tilt ? Math.max(0, f.sim.ground(it.dir).h - it.y) * 3 : it.kind === 'boat' ? 0 : Math.abs(it.want - it.y); if (it.stand >= 1 && it.scale > 0 && !calm && this.settled > 3 && (leap > 3 || (it.steep ?? 0) > 0.72)) { it.stand = 0.97; it.rest = 20 + 25 * it.seed; it.low = it.y; }
          if (leap > 3) it.y = it.want;
        }
        if (it.stand >= 1) { it.low = it.y; it.fell = undefined; } else if (it.scale > 0) it.fell ??= f.time;
        const lift = f.dt * (calm ? 45 : 9); it.y += clamp(it.want - it.y, -lift, lift);
        if (it.kind === 'mill') { // slow in a breeze, mad in a storm
          let a = f.sim.stormPower * 1.5; const p = mul(it.dir, R + it.y + HUB[1]); if (close) for (const o of f.omens) if (o.pull && o.power > 0.02) { const g = len(o.pull(p)); if (g < 1e3) a += Math.min(5, g * 0.14); }
          it.whirl += (0.55 + a - it.whirl) * Math.min(1, f.dt * 0.8); it.spin = (it.spin + it.whirl * f.dt) % (Math.PI * 2);
        }
        const id = S.at(it.dir); it.far ??= it.kind === 'light' || it.kind === 'mill' || it.kind === 'barn' || S.life[id * 4 + 2] < 110; const town = S.life[(it.far ? heart : id) * 4 + 2] / 255; it.home ??= Math.max(0.3, town); it.town += clamp(town - it.town, -f.dt * 0.8, f.dt * 0.25);
        // Shock, lava and deep water bring walls down; the village puts them up again once life is back.
        let harm = S.life[id * 4 + 3] > 200 && S.life[id * 4 + 3] < 256 && town < 0.05 ? 0.4 : 0; if (S.water[id] > 28) harm += 0.5; if (calm) harm = 0;
        if (hot) { const s = R * Math.acos(clamp(dot(bd, it.dir), -1, 1)); if (s >= this.prevFront && s < front) {
          const p = power * Math.exp(-s / 170), loss = clamp(p * 1.7, 0, 0.7);
          if (p > 0.3 + 0.35 * it.seed) { it.stand = Math.min(it.stand, 0.98); it.rest = Math.max(it.rest, 18 + 25 * it.seed); }
          else if (loss > 0.06 + (it.shed ?? 0) && it.stand >= 1 && it.kind !== 'boat' && it.kind !== 'pier' && it.kind !== 'yard') { const away = tangent(mul(bd, -1), it.dir); it.shed = loss; it.torn = 0; it.gust = Math.atan2(dot(away, it.right), dot(away, it.fwd)); } } }
        if (it.shed) { it.torn = (it.torn ?? 0) + f.dt; if (it.torn > 20 + 25 * it.seed && it.town > 0.3 * it.home) it.shed = Math.max(0, it.shed - f.dt / 16); if (it.stand < 1) it.shed = 0; } // nailed on again, one after the other
        if (it.kind === 'boat') return;
        it.rest = Math.max(0, it.rest - f.dt); if (it.gold) it.gold = Math.max(0, it.gold - f.dt / 3.6);
        if (it.back) { // walls and roof fly together again in 1.6 s, torn tiles fly back up
          it.calm = Math.max(it.calm ?? 0, f.time + 8); it.fell = undefined;
          if (it.stand < 1) { it.scale = -1; it.stand = Math.min(1, it.stand + f.dt / 1.6); if (it.stand >= 1) { it.scale = 1; it.whirl = 0; it.low = it.y; it.fell = undefined; it.back = false; it.gold = 1; if (it.kind !== 'yard' && it.kind !== 'pier') HOMES.push({ pos: mul(it.dir, R + it.y), size: it.half[0] + it.half[1] }); } }
          else { it.torn = Math.min(it.torn ?? 0, 2.2) - f.dt * 1.5; if (!it.shed || it.torn <= 0) { it.shed = 0; it.back = false; } }
          if (it.frame) { it.frame.scale = 0; it.frame = undefined; } return; }
        if (harm > 0 || (it.stand < 1 && it.stand > 0.02 && it.scale > 0)) { if (harm > 0 || it.stand > 0.02) it.stand = Math.max(0.02, it.stand - f.dt * (0.3 + 1.35 * (1 - it.stand))); if (it.stand <= 0.02) it.scale = -1; }
        else if (it.scale < 0 && it.rest <= 0 && it.town > (0.35 + 0.4 * it.seed) * it.home && (it.steep ?? 0) < 0.55) { // house by house, wherever the land still bears one
          if (!it.frame && (it.kind === 'house' || it.kind === 'barn')) { it.frame = { ...it, kind: 'yard', type: YARDS.scaffold + (it.kind === 'barn' ? HOUSES.length : it.type), scale: 1, stand: 1, half: [0, 0], lamp: undefined, chimney: undefined, tilt: [0, 0, 1], frame: undefined }; built.push(it.frame); }
          it.stand += f.dt / 14; if (it.stand >= 1) { it.stand = 1; it.scale = 1; it.whirl = 8; }
        }
        if (it.frame) { it.frame.y = it.y; if (it.scale > 0 ? (it.whirl -= f.dt) <= 0 : it.stand <= 0.0201) { it.frame.scale = 0; it.frame = undefined; } } // taken down a while after the last nail
      });
      v.items.push(...built);
    });
    this.prevFront = front;
    if (this.tick % 60 === 0) for (const v of this.list) if (v.items.some((i) => i.scale === 0)) v.items = v.items.filter((i) => i.scale !== 0);
    // Lamps near the camera light the ground at dusk.
    const eye = f.cam.pos, dusk = 1 - clamp(dot(norm(eye), f.sun) / 0.2, 0, 1);
    if (dusk > 0) for (const v of this.list) if (len(sub(mul(v.dir, R + 5), eye)) < 95) for (const it of v.items) if (it.lamp && it.town > 0.12 && it.stand > 0.99) { const p = this.point(it, it.lamp), d = len(sub(p, eye)); if (d < 60) f.lights.push({ pos: p, color: mul([1.0, 0.5, 0.17], (it.kind === 'yard' && it.type === YARDS.hearth ? 3.4 + 0.5 * Math.sin(f.time * 11 + it.seed * 9) * Math.sin(f.time * 7.3) + 0.35 * Math.sin(f.time * 23) : 2.4) * dusk * clamp((60 - d) / 15, 0, 1)), radius: 8.5 }); }
  }
  /** Time turns back within `radius` m (call it again while the ring grows): every ruin flies together again in about 1.6 s. Returns how many began just now. */
  mend(dir: Vec3, radius: number): number {
    const d = norm(dir), c = Math.cos(Math.min(3, radius / R)); let n = 0;
    for (const v of this.list) if (dot(v.dir, d) > Math.cos(Math.min(3, (v.rad + 80 + radius) / R))) for (const it of v.items) if (!it.back && it.kind !== 'boat' && it.scale !== 0 && dot(it.dir, d) > c) {
      if (it.stand < 1 || it.shed) { it.back = true; it.rest = 0; it.gilt = this.settled; n++; } else if (this.settled - (it.gilt ?? -99) > 14) { it.gilt = this.settled; it.gold = 0.55; } } // what stands only gleams as the rim passes
    return n;
  }
  /** Bring down everything built within `radius` m; returns the houses that start to fall now (middle of the walls, height). */
  wreck(dir: Vec3, radius: number): Array<{ pos: Vec3; size: number }> {
    const out: Array<{ pos: Vec3; size: number }> = [], d = norm(dir);
    for (const v of this.list) {
      if (dot(v.dir, d) < Math.cos(Math.min(3, (v.rad + 80 + radius) / R))) continue;
      for (const it of v.items) {
        if (it.kind === 'boat' || it.stand < 1 || it.scale < 0 || dot(it.dir, d) < Math.cos(Math.min(3, (radius + it.half[0] * 0.5) / R))) continue;
        it.stand = 0.97; it.rest = 20 + 25 * it.seed;
        if (it.kind !== 'yard' && it.kind !== 'pier') out.push({ pos: mul(it.dir, R + it.y + 2), size: it.kind === 'light' ? 11 : it.kind === 'mill' ? 8 : 5.5 });
      }
    }
    return out;
  }
  /** Local point of an item in world space. */
  point(it: Item, q: Vec3): Vec3 { return add(mul(it.dir, R + it.y), add(mul(it.right, q[0]), add(mul(it.dir, q[1]), mul(it.fwd, q[2])))); }

  private sets: Array<[number[], number[], boolean, number[]]> = []; // near, far, some of them in pieces, very far (weak cards)
  private pass(p: Shader, f: Frame, planes: Float32Array, shadow: boolean): void {
    const gl = this.gl, eye = f.cam.pos, z = f.lean ? 0.42 : f.quality === 'low' ? 0.6 : 1, lod = NEAR * z, d = this.data, sets = this.sets;
    for (let ty = 0; ty < this.near.length; ty++) { const s = (sets[ty] ??= [[], [], false, []]); s[0].length = s[1].length = s[3].length = 0; s[2] = false; }
    for (const v of this.list) {
      const c = mul(v.dir, R + 6); if (!seen(planes, c[0], c[1], c[2], v.rad + 70)) continue;
      for (const it of v.items) {
        const kind = it.kind, ty = this.base[kind] + it.type, set = sets[ty]; if (!set) continue;
        const o = R + it.y, x = it.dir[0] * o, y = it.dir[1] * o, w = it.dir[2] * o, dist = Math.hypot(x - eye[0], y - eye[1], w - eye[2]);
        if (dist > (kind === 'yard' ? 110 : kind === 'pier' || kind === 'boat' ? 900 : 1e9) || !seen(planes, x, y, w, it.rad + 4) || (it.stand < 0.03 && Math.abs(it.y - (it.low ?? it.y)) > 2)) continue; // the last one: buried
        let up = it.dir, oy = 0; if (kind === 'boat') { const a = f.time * 0.9 + it.seed * 20; up = norm(add(it.dir, add(mul(it.right, 0.05 * Math.sin(a)), mul(it.fwd, 0.035 * Math.sin(a * 0.73 + 1))))); oy = 0.05 * Math.sin(a * 1.3) - 0.03; }
        const fw = norm(tangent(it.fwd, up)), twin = this.near[ty] !== this.far[ty], put = (s: number[]): void => { s.push(x + up[0] * oy, y + up[1] * oy, w + up[2] * oy, Math.abs(it.scale), fw[0], fw[1], fw[2], it.seed, up[0], up[1], up[2], it.stand, it.town, it.gust ?? 0, it.spin, it.back && it.stand < 1 ? -1 : it.gold ? -0.98 * it.gold : it.shed ? Math.floor(it.shed * 255) + Math.min(7.9, it.torn ?? 0) / 8 : 0); };
        if (it.stand < 0.999 || it.shed) set[2] = true;
        if (f.lean && (shadow || dist > (twin ? 48 : 22)) && it.stand >= 0.999 && !it.shed && !it.gold && this.lighter(ty, f)) { put(set[3]); continue; }
        if (shadow) put(set[1]); else { if (!twin || dist < lod * 1.09) put(set[0]); if (twin && dist > lod * 0.91) put(set[1]); }
      }
    }
    for (let ty = 0; ty < this.near.length; ty++) {
      const [a, b, open, c] = sets[ty], na = a.length / FLOATS, nb = b.length / FLOATS, nc = c.length / FLOATS, twin = this.near[ty] !== this.far[ty]; if ((!na && !nb && !nc) || a.length + b.length + c.length > d.length) continue;
      d.set(a); d.set(b, a.length); d.set(c, a.length + b.length); this.streams[ty].set(d, a.length + b.length + c.length); if (open && !shadow) gl.disable(gl.CULL_FACE);
      if (na) { p.f('uLod', 0, twin ? lod : 0); this.near[ty].instance(this.streams[ty], [4, 4, 4, 4]).draw(na); }
      if (nb) { p.f('uLod', shadow || !twin ? 0 : lod, 0); this.far[ty].instance(this.streams[ty], [4, 4, 4, 4], na).draw(nb); }
      if (nc) { p.f('uLod', 0, 0); this.thin[ty]!.instance(this.streams[ty], [4, 4, 4, 4], na + nb).draw(nc); }
      if (open && !shadow) gl.enable(gl.CULL_FACE);
    }
    gl.bindVertexArray(null);
  }
  opaque(f: Frame, vp: Mat4): void {
    if (!this.list.length) return;
    const gl = this.gl, p = this.prog.use(); this.r.bindLit(p, f); this.field.bind(p, f); p.f('uJit', 5.588238 * (f.index % 64)).v3('uHub', HUB).m4('uVP', vp).tex('uAtA', 6, this.atlas.a, gl.TEXTURE_2D_ARRAY).tex('uAtB', 7, this.atlas.b, gl.TEXTURE_2D_ARRAY);
    this.pass(p, f, frustum(f.viewProj, this.planes), false);
    if (this.pathVao && this.pathN) { const q = this.path.use(); this.r.bindLit(q, f); this.field.bind(q, f); q.m4('uVP', vp).tex('uAtA', 6, this.atlas.a, gl.TEXTURE_2D_ARRAY).tex('uAtB', 7, this.atlas.b, gl.TEXTURE_2D_ARRAY); gl.disable(gl.CULL_FACE); gl.bindVertexArray(this.pathVao); gl.drawElements(gl.TRIANGLES, this.pathN, gl.UNSIGNED_INT, 0); gl.bindVertexArray(null); gl.enable(gl.CULL_FACE); }
  }
  shadow(f: Frame, lvp: Mat4): void {
    if (!this.list.length) return;
    const p = this.depth.use(); this.field.bind(p, f); p.v3('uHub', HUB).m4('uVP', lvp); frustum(lvp, this.planes); this.planes[19] += 200;
    this.gl.disable(this.gl.CULL_FACE); this.pass(p, f, this.planes, true); this.gl.enable(this.gl.CULL_FACE);
  }
  get lampY(): number { return LIGHT_Y; }
  /** Ground the people keep clear: paths and floors bare, a lawn around, no trees between the houses. */
  clearings(): Clearing[] {
    const out: Clearing[] = [];
    for (const v of this.list) {
      out.push({ dir: v.dir, r: 19, bare: 0, wild: 0, lawn: 0.8 }, { dir: v.dir, r: 13, bare: 0, wild: 1, lawn: 0.8 });
      for (const it of v.items) {
        if (it.kind === 'house') { const n = 3; for (let k = 0; k < n; k++) out.push({ dir: norm(mad(it.dir, it.fwd, ((k / (n - 1) - 0.5) * it.half[1] * 1.1) / R)), r: it.half[0] * 1.28, bare: 1, wild: 0, lawn: 0 }); out.push({ dir: it.dir, r: 11.5, bare: 0, wild: 1, lawn: 0.7 }); }
        else if (it.kind === 'light') out.push({ dir: it.dir, r: 3, bare: 1, wild: 0, lawn: 0 }, { dir: it.dir, r: 13, bare: 0, wild: 1, lawn: 0.4 });
        else if (it.kind === 'barn') { for (let k = 0; k < 4; k++) out.push({ dir: norm(mad(it.dir, it.fwd, ((k / 3 - 0.5) * it.half[1] * 1.2) / R)), r: it.half[0] * 1.2, bare: 1, wild: 0, lawn: 0 }); out.push({ dir: it.dir, r: 9, bare: 0, wild: 1, lawn: 0.6 }); }
        else if (it.kind === 'mill') out.push({ dir: it.dir, r: 3.2, bare: 1, wild: 0, lawn: 0 }, { dir: it.dir, r: 12, bare: 0, wild: 1, lawn: 0.5 });
        else if (it.kind === 'yard') out.push({ dir: it.dir, r: 0.9, bare: 0.7, wild: 1, lawn: 1 });
      }
      for (const q of v.fields) out.push({ dir: q.dir, r: 3, bare: 0, wild: 1, lawn: 0, field: [q.half[0], q.half[1], q.crop === 'grain' ? 1 : 0.5] });
      for (const p of v.paths) { const wide = p.length > 12 ? 3.2 : 1.5; for (let i = 0; i < p.length - 1; i++) { const n = Math.max(1, Math.ceil((len(sub(p[i + 1], p[i])) * R) / 0.8)); for (let k = 0; k <= n; k++) { const d = norm(mad(p[i], sub(p[i + 1], p[i]), k / n)); out.push({ dir: d, r: wide, bare: 1, wild: 0, lawn: 0 }); if (k % 3 === 0) out.push({ dir: d, r: 5.5, bare: 0, wild: 1, lawn: 0.5 }); } } }
    }
    return out;
  }
  /** Push a body out of walls and posts. */
  collide(pos: Vec3, radius: number): Vec3 {
    const d = norm(pos), alt = len(pos) - R;
    for (const v of this.list) {
      if (dot(v.dir, d) < Math.cos((v.rad + 80) / R)) continue;
      for (const it of v.items) {
        if (it.stand < 0.5 || it.kind === 'pier' || it.kind === 'boat') continue;
        const q = mul(sub(d, it.dir), R), x = dot(q, it.right), z = dot(q, it.fwd), hx = it.half[0] + radius, hz = it.half[1] + radius; if (Math.abs(x) > hx || Math.abs(z) > hz || Math.abs(dot(q, it.dir)) > 3 || alt > it.y + (it.kind === 'house' || it.kind === 'barn' ? 5 : it.kind === 'light' ? 12 : it.kind === 'mill' ? 7 : 1.3) || (it.kind === 'yard' && it.type === YARDS.washing)) continue;
        let dx = 0, dz = 0;
        if (it.kind === 'house' || it.kind === 'barn') { if (hx - Math.abs(x) < hz - Math.abs(z)) dx = Math.sign(x) * hx - x; else dz = Math.sign(z) * hz - z; }
        else { const l = Math.hypot(x, z), rr = Math.max(...it.half) + radius; if (l >= rr) continue; dx = (x / (l || 1)) * (rr - l); dz = (z / (l || 1)) * (rr - l); }
        pos = add(pos, add(mul(it.right, dx), mul(it.fwd, dz)));
      }
    }
    return pos;
  }
}
