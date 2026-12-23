/**
 * World generator: a hand-laid small planet. The map (continents, ranges, lakes, villages, the opening view) is placed by hand in the
 * tables below; noise, terraces and a slope-aligned erosion filter only weather it. Pure function of direction, no state, no textures:
 *   void worldGen(vec3 dir, out vec4 surf, out vec4 life)
 */
import { cross, mad, mul, norm, tangent, type Vec3 } from '../math';
import { NOISE_GLSL } from './noise';

const PLANET = 300;
const RAD = Math.PI / 180;

/** Where the visitor lands, and which way they look: meadow in front, bay on the left, snow peak behind the lake. */
export const SPAWN_DIR: Vec3 = norm([0.3, 0.5, 0.8]);
const NORTH: Vec3 = norm(tangent([0, 1, 0], SPAWN_DIR));
const EAST: Vec3 = cross(NORTH, SPAWN_DIR);
export const SPAWN_HEADING: Vec3 = norm(mad(NORTH, EAST, -0.16));

/** n metres north and e metres east of the landing site, along a great circle. */
export function fromSpawn(n: number, e: number): Vec3 {
  const l = Math.hypot(n, e);
  if (l < 1e-6) return SPAWN_DIR;
  const t = mad(mul(NORTH, n / l), EAST, e / l), a = l / PLANET;
  return norm(mad(mul(SPAWN_DIR, Math.cos(a)), t, Math.sin(a)));
}
/** Degrees; longitude 0 = +z, 90 = +x. */
export const latLon = (lat: number, lon: number): Vec3 => [Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD), Math.cos(lat * RAD) * Math.cos(lon * RAD)];
const s = fromSpawn, g = latLon;

/** Land: overlapping discs, radius in metres. Negative radius = bite out (bay, strait). */
const LAND: Array<[Vec3, number]> = [
  // home continent
  [s(0, 46), 86], [s(72, 52), 80], [s(132, 24), 92], [s(20, 142), 92], [s(112, 152), 88], [s(192, 74), 58], [s(-78, 72), 58], [s(-122, 108), 40], [s(122, -52), 27],
  // west: mesa and desert
  [g(8, -112), 104], [g(-20, -98), 84], [g(27, -128), 70], [g(-6, -140), 66], [g(-34, -112), 50],
  // south-east: volcano and rain forest
  [g(-34, 128), 98], [g(-14, 146), 74], [g(-50, 98), 62], [g(-28, 98), 58], [g(2, 160), 40],
  // the far north and south
  [g(88, 60), 74], [g(-86, 20), 60], [g(-74, -80), 36],
  // island chain, from the home bay towards the south-west
  [s(58, -152), 21], [s(16, -186), 15], [s(-30, -206), 24], [s(-78, -214), 12], [s(-116, -240), 19], [g(-14, -26), 26], [g(-24, -20), 14], [g(-33, -12), 20], [g(-40, 2), 12],
  // loners
  [g(10, 92), 26], [g(18, 101), 12], [g(-8, 60), 24], [g(-16, 52), 13], [g(48, 165), 34], [g(40, 178), 18], [g(56, -60), 24],
];
const BITE: Array<[Vec3, number]> = [
  [s(56, -74), 43], [s(-48, -28), 20], [s(70, 208), 34], [g(20, -108), 22], [g(-8, -84), 24], [g(-40, 146), 26], [g(-22, 112), 20],
];
/** Mountain ridges: [from, to, height from, height to, half width]. */
const RIDGE: Array<[Vec3, Vec3, number, number, number]> = [
  [s(118, -30), s(130, 14), 26, 66, 68], [s(130, 14), s(149, 62), 66, 44, 74], [s(149, 62), s(161, 112), 44, 60, 72], [s(161, 112), s(136, 168), 60, 36, 62],
  [s(136, 168), s(92, 212), 38, 25, 50], [s(130, 14), s(96, 40), 56, 15, 40], [s(161, 112), s(118, 104), 55, 18, 42], [s(130, 14), s(98, -14), 52, 14, 34],
  [g(20, -136), g(6, -128), 34, 54, 48], [g(6, -128), g(-12, -122), 54, 44, 50], [g(-12, -122), g(-26, -108), 44, 30, 40],
  [g(-22, 132), g(-12, 148), 24, 42, 42], [g(-12, 148), g(1, 160), 42, 20, 34], [g(-46, 102), g(-30, 100), 22, 34, 36],
  [g(47, 163), g(50, 168), 26, 30, 26], [g(-33, -114), g(-30, -104), 20, 26, 28], [g(84, 40), g(86, 120), 12, 17, 34],
  [s(58, -152), s(60, -146), 17, 13, 20], [s(-30, -206), s(-24, -200), 20, 15, 22], [g(-14, -26), g(-13, -22), 18, 22, 24],
];
/** Lakes: [centre, radius, water level, depth]. */
const LAKE: Array<[Vec3, number, number, number]> = [
  [s(43, 9), 17, 4.1, 3.6], [s(92, 78), 13, 9.5, 4], [g(-36, 120), 21, 6, 6], [g(-26, -100), 13, 9, 4], [s(-26, 152), 16, 6.5, 5], [s(66, 128), 9, 10, 3], [g(12, -120), 9, 14, 3],
];
/** Villages: [centre, radius, ground level]. Coast, lake shore and valley mouths. */
export const VILLAGES: Array<[Vec3, number, number]> = [
  [s(40, -21), 15, 3.4], [s(-14, 129), 14, 8.2], [s(-88, 40), 14, 3.6], [s(118, -56), 11, 9], [g(-20, -84), 15, 4], [g(27, -115), 14, 4.5], [g(-40, 116), 15, 7.4], [g(-36, 107), 12, 4], [g(-9, 158), 13, 4], [g(-14, -30), 10, 4.5], [g(9, 94), 10, 4],
];
/** Trodden paths, as metres north / east of the landing site: from the rise to the village, the beach, the lake, the foot of the mountain, the neighbours. */
const PATHS: Array<Array<[number, number]>> = [
  [[-7, 2], [3, 0], [12, -6], [21, -9], [29, -15], [38, -20]], [[36, -23], [28, -33], [19, -41], [8, -44]], [[42, -16], [52, -13], [66, -11], [80, -3], [95, 2], [106, 8]],
  [[-7, 2], [-20, 9], [-34, 20], [-52, 24], [-70, 34], [-86, 40]], [[-7, 2], [-10, 18], [-3, 36], [4, 58], [-4, 80], [-2, 102], [-13, 122]],
];
const STEPS = PATHS.flatMap((p) => p.slice(1).map((b, i): [Vec3, Vec3] => [fromSpawn(p[i][0], p[i][1]), fromSpawn(b[0], b[1])]));
const VOLCANO: Vec3 = g(-40, 134);

const f = (x: number): string => { const t = x.toFixed(6); return t; };
const v4 = (d: Vec3, w: number): string => `vec4(${f(d[0])},${f(d[1])},${f(d[2])},${f(w)})`;
const arr = (name: string, a: string[]): string => `const vec4 ${name}[${a.length}] = vec4[${a.length}](${a.join(',')});\n`;

export const WORLDGEN_GLSL = `
${NOISE_GLSL}
${arr('wg_LAND', LAND.map(([d, r]) => v4(d, r)))}${arr('wg_BITE', BITE.map(([d, r]) => v4(d, r)))}
${arr('wg_RA', RIDGE.map((r) => v4(r[0], r[2])))}${arr('wg_RB', RIDGE.map((r) => v4(r[1], r[3])))}
const float wg_RW[${RIDGE.length}] = float[${RIDGE.length}](${RIDGE.map((r) => f(r[4])).join(',')});
${arr('wg_LK', LAKE.map((l) => v4(l[0], l[1])))}const vec2 wg_LL[${LAKE.length}] = vec2[${LAKE.length}](${LAKE.map((l) => `vec2(${f(l[2])},${f(l[3])})`).join(',')});
${arr('wg_VL', VILLAGES.map((l) => v4(l[0], l[1])))}const float wg_VH[${VILLAGES.length}] = float[${VILLAGES.length}](${VILLAGES.map((l) => f(l[2])).join(',')});
${arr('wg_PA', STEPS.map((p) => v4(p[0], 0)))}${arr('wg_PB', STEPS.map((p) => v4(p[1], 0)))}const vec3 wg_SPAWN = vec3(${SPAWN_DIR.map(f).join(',')});
const vec3 wg_VOLC = vec3(${VOLCANO.map(f).join(',')});

float wg_arc(vec3 a, vec3 b) { return ${PLANET}.0 * acos(clamp(dot(a, b), -1.0, 1.0)); }
/** Distance to a lake's shoreline centre, bent into bays; x < radius is water. */
float wg_lake(vec3 d, vec4 k, float fine) {
  float x = wg_arc(d, k.xyz); if (x > k.w * 2.2 + 34.0) return 1e3;
  return max(x + wg_n(d * ${PLANET}.0 / (k.w * 0.95) + k.w) * k.w * 0.85 + fine, 0.0);
}
float wg_smax(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return max(a, b) + h * h * k * 0.25; }

/** 1 on a trodden path, 0 beside it. */
float wg_path(vec3 d) {
  if (wg_arc(d, wg_SPAWN) > 150.0) return 0.0;
  vec3 q = d * ${PLANET}.0, e = normalize(q + wg_v3(q / 10.0 + 7.3) * 1.9 + wg_v3(q / 3.3) * 0.30); float x = 9.0;
  for (int i = 0; i < ${STEPS.length} * wg_one; i++) { vec3 a = wg_PA[i].xyz, ab = wg_PB[i].xyz - a; x = min(x, ${PLANET}.0 * length(e - normalize(a + ab * clamp(dot(e - a, ab) / dot(ab, ab), 0.0, 1.0)))); }
  return smoothstep(1.35, 0.55, x);
}

/* Direct3D copies a function into every place that calls it, so noise is asked for in lists: one loop, one copy, a third of the compile time. xy = wavelength, offset. */
const vec2 wg_TN[10] = vec2[10](vec2(14.0, 3.0), vec2(6.5, 0.0), vec2(3.0, 0.0), vec2(74.0, 9.0), vec2(19.0, 0.0), vec2(41.0, 3.0), vec2(5.0, 0.0), vec2(21.0, 0.0), vec2(26.0, 0.0), vec2(7.0, 2.0));
const vec2 wg_TV[4] = vec2[4](vec2(58.0, 0.0), vec2(22.0, 5.1), vec2(36.0, 2.0), vec2(13.0, 0.0));
const vec3 wg_TF[3] = vec3[3](vec3(34.0, 0.0, 4.0), vec3(46.0, 4.0, 5.0), vec3(17.0, 0.0, 3.0)); // z = octaves
/** Metres from the coast, positive inland. */
float wg_coast(vec3 d, float calm, vec3 w, vec3 n) {
  vec3 e = normalize(d * ${PLANET}.0 + w);
  float c = -400.0;
  for (int i = 0; i < ${LAND.length} * wg_one; i++) c = wg_smax(c, wg_LAND[i].w - wg_arc(e, wg_LAND[i].xyz), 22.0);
  for (int i = 0; i < ${BITE.length} * wg_one; i++) c = -wg_smax(-c, wg_BITE[i].w - wg_arc(e, wg_BITE[i].xyz), 12.0);
  return c + n.x * mix(5.5, 2.0, calm) + n.y * 2.3 + n.z * 0.7;
}

/** Height before erosion. m: x inland metres, y mountain mass 0..1, z nearness to the crest line of a range, w calm (near the landing site / villages). */
float wg_base(vec3 d, out vec4 m) {
  vec3 q = d * ${PLANET}.0;
  float ds = wg_arc(d, wg_SPAWN), calm = smoothstep(95.0, 30.0, ds);
  float n[10], fb[3]; vec3 v[4];
  for (int i = 0; i < 10 * wg_one; i++) n[i] = wg_n(q / wg_TN[i].x + wg_TN[i].y);
  for (int i = 0; i < 4 * wg_one; i++) v[i] = wg_v3(q / wg_TV[i].x + wg_TV[i].y);
  for (int i = 0; i < 3 * wg_one; i++) fb[i] = wg_fbm(q / wg_TF[i].x + wg_TF[i].y, int(wg_TF[i].z));
  float c = wg_coast(d, calm, v[0] * mix(21.0, 6.0, calm) + v[1] * mix(8.0, 3.2, calm), vec3(n[0], n[1], n[2]));
  float vil = 0.0, vh = 0.0;
  for (int i = 0; i < ${VILLAGES.length} * wg_one; i++) { float k = smoothstep(wg_VL[i].w * 1.9, wg_VL[i].w * 0.8, wg_arc(d, wg_VL[i].xyz)); if (k > vil) { vil = k; vh = wg_VH[i]; } }

  // sea floor: gentle shelf, then a drop
  float o = max(-c, 0.0);
  float sea = -0.10 * o - 1.6 * smoothstep(10.0, 26.0, o) - 9.0 * smoothstep(22.0, 58.0, o) - 17.0 * smoothstep(50.0, 130.0, o);
  sea += (fb[0] * 7.0) * smoothstep(20.0, 60.0, o);

  // lowland: beach, then rolling ground
  float cliff = smoothstep(0.12, 0.42, n[3] + 0.25 * n[4]) * (1.0 - calm) * (1.0 - vil);
  cliff = max(cliff, smoothstep(34.0, 20.0, wg_arc(d, vec3(${s(128, -62).map(f).join(',')}))));
  float l = max(c, 0.0);
  float land = 0.12 * l / (1.0 + l / 18.0) + 5.5 * smoothstep(7.0, 72.0, l);
  land += cliff * (7.0 + 6.0 * n[5]) * smoothstep(1.0, 4.5, l + n[6] * 1.6);
  float roll = fb[1];
  land += (roll * 9.0 + 2.2 * max(roll, 0.0)) * smoothstep(8.0, 46.0, l) * mix(1.0, 0.35, max(calm, vil));
  { float k = wg_arc(d, vec3(${s(-9, 0).map(f).join(',')})); land += 3.6 * exp(-k * k / 460.0); } // the rise we land on

  // mountains
  vec3 wq = v[2] * 8.0 + v[3] * 2.3;
  vec3 e = normalize(q + wq);
  float mt = 0.0, crest = 0.0;
  for (int i = 0; i < ${RIDGE.length} * wg_one; i++) {
    vec3 a = wg_RA[i].xyz, ab = wg_RB[i].xyz - a;
    float t = clamp(dot(e - a, ab) / dot(ab, ab), 0.0, 1.0);
    float x = ${PLANET}.0 * length(e - normalize(a + ab * t)) / wg_RW[i];
    float hh = mix(wg_RA[i].w, wg_RB[i].w, t);
    float p = max(1.0 - x, 0.0);
    mt = wg_smax(mt, hh * p * sqrt(p) * (0.82 + 0.18 * p), 5.0); crest = max(crest, smoothstep(0.74, 0.97, p));
  }
  float rid = wg_ridge(q / 47.0 + 1.7, 5);
  mt *= 0.80 + 0.36 * rid;
  // volcano: a cone with a crater
  float vd = wg_arc(e, wg_VOLC), vx = max(1.0 - vd / 62.0, 0.0);
  float cone = 62.0 * vx * vx * (0.55 + 0.45 * vx) - 17.0 * smoothstep(9.5, 3.0, vd);
  mt = wg_smax(mt, cone, 5.0);
  land = land * (1.0 - 0.35 * smoothstep(10.0, 40.0, mt)) + mt * smoothstep(-2.0, 24.0, c);

  // mesas in the west: stepped plateaus with sheer walls
  float mesa = smoothstep(0.80, 0.93, dot(d, vec3(${g(-2, -116).map(f).join(',')})));
  float st = land + fb[2] * 5.0, k = 8.5, fl = floor(st / k), fr = st / k - fl;
  float ter = (fl + smoothstep(0.62, 0.94, fr) + 0.12 * fr) * k;
  land = mix(land, ter, mesa * 0.85 * smoothstep(5.0, 9.0, land) * (1.0 - vil));

  land = mix(land, vh + (land - vh) * 0.12, vil * smoothstep(3.0, 12.0, c));
  float h = c > 0.0 ? land : sea;

  // ice sheet with a broken edge
  float ice = smoothstep(0.945, 0.965, d.y + 0.012 * n[7]) + smoothstep(0.962, 0.975, -d.y + 0.012 * n[7]);
  h = mix(h, max(h, 0.0) + 2.6 + 1.2 * n[8], ice * smoothstep(-0.8, 0.8, c + 3.0));

  // lakes: a bowl inside a closed rim
  for (int i = 0; i < ${LAKE.length} * wg_one; i++) {
    float r = wg_LK[i].w, x = wg_lake(d, wg_LK[i], n[9] * 2.4 + n[2] * 0.7); if (x > 500.0) continue;
    float rim = x < r ? -wg_LL[i].y * (1.0 - pow(x / r, 2.6)) : 0.20 * (x - r), lv = wg_LL[i].x + rim;
    h = mix(h, min(h, lv), smoothstep(r + 30.0, r + 12.0, x)); // the valley it lies in
    h = mix(h, lv, smoothstep(r + 9.0, r + 2.5, x));
  }
  m = vec4(c, clamp(mt / 36.0, 0.0, 1.0), crest, max(calm, vil));
  return h;
}

/**
 * Gullies: sparse Gabor noise (Lagae and others, 2009) whose stripes run down the slope. Each cell of a grid holds one wave packet, a cosine
 * with the wave vector k under a round window, and the packets are blended by their windows. Returns the gradient (xyz) and the wave itself (w, -1..1).
 */
vec4 wg_gully(vec3 x, vec3 k) {
  ivec3 home = ivec3(floor(x)); vec3 here = x - vec3(home), slope = vec3(0.0); float wave = 0.0, total = 1e-4;
  for (int n = 0; n < 27 * wg_one; n++) {
    ivec3 cell = ivec3(n % 3, (n / 3) % 3, n / 9) - 1;
    vec3 r = here - (vec3(cell) + 0.25 + 0.5 * wg_h3(home + cell)); // from the middle of the packet to here
    float window = max(0.0, 1.0 - 0.64 * dot(r, r)), phase = 6.2831853 * dot(k, r); window *= window * window;
    wave += window * cos(phase); slope -= window * sin(phase) * k; total += window;
  }
  return vec4(slope, wave) / total;
}

const vec2 wg_UN[7] = vec2[7](vec2(11.0, 40.0), vec2(9.0, 5.0), vec2(5.0, 0.0), vec2(9.0, 0.0), vec2(12.0, 0.0), vec2(7.0, 2.0), vec2(3.0, 0.0));
const vec3 wg_UF[3] = vec3[3](vec3(6.5, 8.0, 3.0), vec3(58.0, 40.0, 4.0), vec3(39.0, 13.0, 4.0));
void worldGen(vec3 d, out vec4 surf, out vec4 life) {
  wg_one = int(dot(d, d) + 0.5);
  vec3 q = d * ${PLANET}.0; float n1[7], f1[3];
  for (int i = 0; i < 7 * wg_one; i++) n1[i] = wg_n(q / wg_UN[i].x + wg_UN[i].y);
  for (int i = 0; i < 3 * wg_one; i++) f1[i] = wg_fbm(q / wg_UF[i].x + wg_UF[i].y, int(wg_UF[i].z));
  // height and slope of the un-eroded ground
  vec3 t1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))), t2 = cross(d, t1), hs = vec3(0.0); vec4 m = vec4(0.0);
  for (int i = 0; i < 3 * wg_one; i++) {
    vec4 mm; float a = wg_base(normalize(d + (i == 1 ? t1 : i == 2 ? t2 : vec3(0.0)) * (1.2 / ${PLANET}.0)), mm);
    if (i == 0) { hs.x = a; m = mm; } else if (i == 1) hs.y = a; else hs.z = a;
  }
  float h = hs.x; vec3 gr = (t1 * (hs.y - h) + t2 * (hs.z - h)) / 1.2;
  float slope = length(gr);

  // erosion: only where there is a slope and mass to cut into
  float mass = smoothstep(3.0, 20.0, h) * (1.0 - 0.9 * m.w);
  vec3 dir = cross(d, gr) * 1.25; // across the slope: stripes run downhill
  dir *= min(1.0, 1.5 / max(length(dir), 1e-3));
  float amp = 1.0, fq = 1.0, cut = 0.0; vec3 acc = vec3(0.0);
  for (int i = 0; i < 6 * wg_one; i++) {
    vec3 a = dir + cross(d, acc) * 0.55;
    vec4 n = wg_gully(q / 40.0 * fq + 0.37, a);
    cut += (1.25 - 2.0 * sqrt(max(0.502 - 0.5 * n.w, 0.0))) * amp; acc += (n.xyz - d * dot(n.xyz, d)) * amp; // sharp crests, round valley floors
    amp *= i < 2 ? 0.54 : 0.44; fq *= 2.0;
  }
  float steep = smoothstep(0.10, 0.75, slope);
  h += (cut - 0.35) * mix(3.2, 6.6, m.y) * mass * steep * (1.0 - 0.62 * m.z); // gullies die out towards the crest: a ridge, not a comb
  // crags on the high ground, small lumps everywhere on land
  h += (wg_ridge(q / 12.0, 3) - 0.35) * 2.1 * m.y * smoothstep(12.0, 34.0, h);
  h += f1[0] * 0.55 * smoothstep(2.0, 6.0, h) * (1.0 - 0.6 * m.w);
  h += n1[0] * 0.35 * smoothstep(-1.0, -4.0, h);
  h = h > 60.0 ? 60.0 + 9.5 * (1.0 - exp((60.0 - h) / 9.5)) : max(h, -45.0); // peaks stay below the ceiling

  // water: the sea, and the lakes up to their level
  float w = max(0.0, -h);
  for (int i = 0; i < ${LAKE.length} * wg_one; i++) if (wg_lake(d, wg_LK[i], n1[5] * 2.4 + n1[6] * 0.7) < wg_LK[i].w + 2.2) w = max(w, wg_LL[i].x - h);
  float path = wg_path(d) * step(w, 0.01) * smoothstep(0.9, 1.5, h); h -= 0.09 * path;
  surf = vec4(h, w, 0.0, 0.0);

  // climate
  float lat = abs(d.y), landm = smoothstep(0.7, 2.6, h) * step(w, 0.02);
  float desert = smoothstep(0.86, 0.95, dot(d, vec3(${g(2, -118).map(f).join(',')})));
  float wet = 0.52 + 0.55 * f1[1] + 0.10 * smoothstep(40.0, 0.0, abs(m.x)) - 0.44 * desert + 0.16 * smoothstep(0.80, 0.93, dot(d, vec3(${g(-26, 122).map(f).join(',')})));
  wet -= 0.22 * smoothstep(20.0, 44.0, h);
  wet = clamp(wet * (1.0 - 0.88 * smoothstep(27.0, 43.0, h + 5.0 * n1[1])), 0.03, 0.98); // summits are bare
  float vil = 0.0;
  for (int i = 0; i < ${VILLAGES.length} * wg_one; i++) { float a = wg_arc(d, wg_VL[i].xyz) / wg_VL[i].w; vil = max(vil, smoothstep(1.15, 0.45, a + 0.22 * n1[2])); }
  vil *= smoothstep(1.0, 1.8, h) * step(w, 0.02) * smoothstep(0.55, 0.25, slope);
  // forest: belts on moist slopes and valley floors; the meadow in front of the landing site stays open
  float open = max(smoothstep(46.0, 26.0, wg_arc(d, vec3(${s(20, -2).map(f).join(',')}))), smoothstep(30.0, 16.0, wg_arc(d, vec3(${s(48, 4).map(f).join(',')}))));
  float belt = f1[2] + 0.35 * n1[3] * 0.5;
  float forest = smoothstep(-0.03, 0.16, belt + (wet - 0.52) * 0.9) * landm * smoothstep(1.6, 4.0, h) * smoothstep(33.0, 24.0, h + 4.0 * n1[4]);
  forest *= smoothstep(0.95, 0.55, slope) * smoothstep(0.93, 0.84, lat) * (1.0 - open) * (1.0 - smoothstep(0.02, 0.3, vil)) * smoothstep(0.14, 0.32, wet);
  life = vec4(forest * (1.0 - path), mix(wet, 0.05, path), vil, 0.0);
}
`;
