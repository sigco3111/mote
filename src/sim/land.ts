/**
 * The fine grid: terrain height + heat (edited by tools, craters, erosion, fire) and the life map.
 * Edits render into a scratch target and are copied back, so every shader may read the current state and its neighbours.
 */
import { H_MAX, H_MIN, R } from '../contracts';
import { CubeTarget } from '../gl/cube';
import { Fullscreen, FULLSCREEN_VS, Program, whenReady, type GL } from '../gl/gl';
import type { Vec3 } from '../math';
import { WORLDGEN_GLSL } from '../world/gen';
import { capRects, Faces, GRID_GLSL, type Rect } from './grid';
import { NOISE_GLSL } from './noise';
import type { Water } from './water';

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray; precision highp samplerCube;
`;

export interface LifeInput {
  time: number;
  wind: Vec3; // axis of the prevailing wind (it blows along cross(axis, dir))
  rain: Array<{ dir: Vec3; radius: number; rate: number; gift: number }>;
  drizzle: number;
  dust: number;
  scar: Array<{ dir: Vec3; radius: number; power: number; seed: number; ash?: number }>; // stripped ground; ash given = a plain patch that keeps this much ash, else the rays of an impact
  bless: Array<{ dir: Vec3; radius: number; power: number }>; // life returns at once
  seed: Array<{ dir: Vec3; radius: number; power: number }>;
  blast: { dir: Vec3; front: number; power: number } | null;
  pit: Array<{ dir: Vec3; radius: number }>; // craters: the walls stay bare and cool slowly
}

/** Edit kinds understood by the brush shader. */
export const RAISE = 0, DIG = 1, CRATER = 2, PIT = 3, SETTLE = 4, HEAT = 5, HEAL = 6;
/** A face is worked through in this many strips on a weak graphics chip. */
export const BANDS = 2;
const MAX_SCAR = 6, MAX_BLESS = 3, MAX_PIT = 6;

export class Land {
  readonly terrain: Faces; // r = height above R, g = heat
  readonly born: Faces; // the heights the world was born with (time turns back to them: World.mend)
  readonly surf: CubeTarget;
  readonly life: CubeTarget;
  private climate: CubeTarget; // the life map the world was born with
  private scratch: WebGLTexture;
  private scratchLife: WebGLTexture;
  private fboTerr: WebGLFramebuffer;
  private fboLife: WebGLFramebuffer;
  private tri: Fullscreen;
  private pEdit: Program;
  private pMix: Program;
  private pSlow: Program[];
  private slowT: number[] = [0, 0, 0, 0, 0, 0];
  private bandT = new Float64Array(6 * BANDS * 2); // the same per face, band and map (lean)
  /** Faces whose terrain changed since surf was last rebuilt. */
  readonly dirty = [true, true, true, true, true, true];

  constructor(private gl: GL, readonly n: number) {
    this.tri = new Fullscreen(gl);
    this.terrain = new Faces(gl, n, gl.RG32F); this.born = new Faces(gl, n, gl.R32F);
    this.surf = new CubeTarget(gl, n, true);
    this.life = new CubeTarget(gl, n, false);
    this.climate = new CubeTarget(gl, n >> 1, false);
    const tex = (fmt: number): WebGLTexture => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, n, n);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return t;
    };
    this.scratch = tex(gl.RG32F); this.scratchLife = tex(gl.RGBA16F);
    const fbo = (...t: WebGLTexture[]): WebGLFramebuffer => {
      const b = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, b);
      t.forEach((x, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, x, 0));
      gl.drawBuffers(t.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
      return b;
    };
    this.fboTerr = fbo(this.scratch); this.fboLife = fbo(this.scratchLife);

    // The world as generated.
    const gen = (out: string, label: string): Program => new Program(gl, FULLSCREEN_VS, `${HEAD}
in vec2 vUv; uniform int uF; out vec4 o; ${GRID_GLSL} ${WORLDGEN_GLSL}
void main() { vec4 a, b; worldGen(cubeDir(uF, vUv), a, b); o = ${out}; }`, label);
    const g0 = gen('a', 'gen surf'), g1 = gen('b', 'gen life'); // the generator is heavy: it runs once per map, the other two are copies of what it made
    const copy = new Program(gl, FULLSCREEN_VS, `${HEAD}
in vec2 vUv; uniform int uF; uniform float uHeat; uniform samplerCube uT; out vec4 o; ${GRID_GLSL}
void main() { vec4 a = textureLod(uT, cubeDir(uF, vUv), 0.0); o = uHeat > 0.5 ? vec4(a.r, a.b, 0.0, 0.0) : a; }`, 'gen copy');
    whenReady(async () => {
      for (const [p, t, from, full] of [[g0, this.surf, null, 11.8], [g1, this.life, null, 11.3], [copy, this.terrain, this.surf, 0.2], [copy, this.born, this.surf, 0.2], [copy, this.climate, this.life, 0.1]] as const) { // the first two also tell how fast this card is (src/perf/card.ts)
        const cost = full * (n / 1024) ** 2; p.use(); if (from) p.tex('uT', 0, from.tex, gl.TEXTURE_CUBE_MAP).f('uHeat', from === this.surf ? 1 : 0);
        for (let f = 0; f < 6; f++) { t.bind(f); p.i('uF', f); await this.tri.bake(cost, !from); }
      }
    });

    this.pEdit = new Program(gl, FULLSCREEN_VS, `${HEAD}
uniform sampler2DArray uTerr, uBorn; uniform samplerCube uSurf; uniform int uF, uOp; uniform vec4 uAt, uArg, uArg2; uniform vec3 uTilt; out vec4 o;
${GRID_GLSL} ${NOISE_GLSL} const int N = ${n};
float hAt(ivec2 c) { return texelFetch(uTerr, cellAt(c, uF, N), 0).r; }
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy); vec3 d = cellDir(ivec3(c, uF), N), p = d * ${R}.0;
  vec2 t = texelFetch(uTerr, ivec3(c, uF), 0).rg; float h = t.r, heat = t.g;
  float dist = ${R}.0 * 2.0 * asin(clamp(distance(d, uAt.xyz) * 0.5, 0.0, 1.0)), rad = uAt.w;
  if (uOp == ${RAISE}) {
    // Uplift that breaks into ridges: outline and crest lines are bent by the same warp, so spurs run down from the summit.
    vec3 w = vec3(gnoise(p / rad * 1.1), gnoise(p / rad * 1.1 + 19.0), gnoise(p / rad * 1.1 + 41.0));
    float r = (dist + rad * 0.30 * w.x) / rad;
    if (r < 1.0) {
      float e = 1.0 - max(r, 0.0); e = e * e * (3.0 - 2.0 * e);
      float rg = ridged((p + w * rad * 0.35) / (rad * 0.95) + uArg.y, 6);
      float dh = uArg.x * e * (0.30 + 1.25 * rg) * smoothstep(${H_MAX.toFixed(1)}, ${(H_MAX - 22).toFixed(1)}, h);
      // A crest that already stands clear of its surroundings waits for them: however fast it grows, no needles.
      dh *= smoothstep(4.4, 1.7, h - 0.25 * (hAt(c + ivec2(5, 0)) + hAt(c - ivec2(5, 0)) + hAt(c + ivec2(0, 5)) + hAt(c - ivec2(0, 5))));
      h += dh;
    }
  } else if (uOp == ${DIG}) {
    float w = gnoise(p / rad * 1.6) * 0.22 + gnoise(p / rad * 5.0) * 0.07, r = dist / rad + w;
    if (r < 1.0) {
      float e = 1.0 - r * r; e = e * e;
      h -= uArg.x * e * (0.85 + 0.3 * gnoise(p * 0.9)) * smoothstep(${H_MIN.toFixed(1)}, ${(H_MIN + 10).toFixed(1)}, h);
    }
  } else if (uOp == ${CRATER}) {
    // uArg: x = share of the remaining way to the final shape, y = height of the ground before, z = depth, w = seed; uArg2: x = heat now, y = throw-out now, z = height of the rim; uTilt: slope of the ground before
    vec3 q = p / rad + uArg.w, az = normalize(d - uAt.xyz * dot(d, uAt.xyz) + 1e-6); float ang = fbm(q * 1.7, 3), r = dist / rad * (1.0 + 0.18 * ang + 0.07 * gnoise(az * 4.6 + uArg.w));
    float rough = fbm(q * 5.0, 4), rim = uArg2.z * (0.70 + 0.75 * smoothstep(-0.35, 0.45, gnoise(az * 2.6 + uArg.w * 1.7)));
    // A bowl whose wall has slumped in steps, cut by gullies that run down from the rim.
    float z = 1.0 - pow(max(0.0, 1.0 - r * r * 1.02), 0.72), st = z * 3.4 + 0.9 * ang + 0.35 * rough, gully = ridged(az * 7.0 + uArg.w, 3) * smoothstep(0.22, 0.60, r) * smoothstep(1.06, 0.84, r);
    z = mix(z, clamp((floor(st) + smoothstep(0.30, 0.92, fract(st)) - 0.9 * ang - 0.35 * rough) / 3.4, 0.0, 1.0), 0.62 * smoothstep(0.10, 0.35, z) * smoothstep(1.02, 0.86, r));
    float inside = uArg.y + dot(uTilt, p - uAt.xyz * ${R}.0) - uArg.z * (1.0 - z) + rim * smoothstep(0.66, 1.0, r) + rough * uArg.z * 0.15 * smoothstep(0.1, 0.8, r) - gully * uArg.z * 0.13;
    float rays = 0.45 + 1.0 * ridged(az * 3.2 + uArg.w, 3), k = smoothstep(1.16, 0.92, r), lumps = 0.45 + 1.3 * ridged(q * 2.6, 4);
    if (k > 0.0) h = mix(h, inside, k * uArg.x);
    if (r > 0.86) h += uArg2.y * rim * rays * pow(max(r, 1.0), -3.2) * lumps * (1.0 + rough) * smoothstep(0.86, 1.1, r) * smoothstep(3.6, 2.0, r);
    // Melt on the floor; higher up it shines through a net of cracks, and long rifts run out through the rim.
    float net = smoothstep(0.52, 0.80, ridged(q * 3.1, 4)), rift = smoothstep(0.80, 0.97, ridged(az * 4.3 + uArg.w * 2.0 + 0.10 * gnoise(q * 3.0), 2)) * smoothstep(2.1, 1.0, r);
    float melt = smoothstep(0.80, 0.30, r + rough * 0.35) * 1.8 + smoothstep(1.55, 0.70, r) * 1.45 * net + rift * 0.9 * smoothstep(0.35, 0.65, ridged(q * 5.3, 3));
    heat = max(heat, min(melt, 1.9) * uArg2.x);
  } else if (uOp == ${PIT}) {
    float r = dist / rad;
    h += uArg.x * (r < 1.0 ? -(1.0 - r * r) : 0.0) + uArg.x * 0.35 * exp(-(r - 1.05) * (r - 1.05) * 14.0);
    heat = max(heat, uArg.y * smoothstep(1.5, 0.2, r + 0.35 * gnoise(p * 1.3)));
  } else if (uOp == ${HEAT}) {
    float r = dist / rad + 0.28 * gnoise(p / rad * 2.3) + 0.10 * gnoise(p * 0.7);
    heat = max(heat, uArg.x * smoothstep(1.0, 0.35, r));
  } else if (uOp == ${HEAL}) {
    // Back to the shape the world was born with, from the rim inwards. uArg: x = share of the way, y = metres from the middle that still wait, z = share of the heat that goes
    float k = smoothstep(1.0, 0.78, dist / rad + 0.10 * gnoise(p / rad * 2.3)) * smoothstep(uArg.y - 7.0, uArg.y + 5.0, dist);
    h += (texelFetch(uBorn, ivec3(c, uF), 0).r - h) * k * uArg.x; heat *= 1.0 - k * uArg.z;
  } else {
    // Loose ground slides until it stands at its angle of rest (steeper where the rock is firm).
    float sum = 0.0; vec2 q = (vec2(c) + 0.5) * 2.0 / float(N) - 1.0; vec2 l = ${((2 * R) / n).toFixed(8)} * sqrt(1.0 + q.yx * q.yx) / (1.0 + dot(q, q));
    float firm = uArg.y + 0.55 * smoothstep(-0.2, 0.5, gnoise(p * 0.21)) + 0.25 * gnoise(p * 0.8);
    for (int e = 0; e < 4; e++) {
      float g = hAt(c + STEP[e]) - h, m = (e < 2 ? l.x : l.y) * firm;
      sum += sign(g) * max(0.0, abs(g) - m);
    }
    h += sum * 0.2 * uArg.x * smoothstep(1.0, 0.75, dist / rad);
  }
  o = vec4(clamp(h, ${H_MIN.toFixed(1)}, ${H_MAX.toFixed(1)}), clamp(heat, 0.0, 2.5), 0.0, 0.0);
}`, 'terrain edit', undefined, true); // the slowest of all to compile, and nobody digs before the planet is there

    // surf = fine terrain + the smooth level of the coarse water: crisp shores. Just outside the shore the depth goes slightly negative
    // (how far the level lies below the ground), so that linear filtering finds a smooth water line instead of a staircase.
    this.pMix = new Program(gl, FULLSCREEN_VS, `${HEAD}
uniform sampler2DArray uTerr, uS; uniform int uF; out vec4 o; ${GRID_GLSL} const int N = ${n}, M = ${n >> 1};
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy); vec2 t = texelFetch(uTerr, ivec3(c, uF), 0).rg;
  ivec2 b = (c - 1) >> 1; vec2 f = vec2(c - b * 2) * 0.5 - 0.25; // 0.25 or 0.75
  float L = 0.0, k = 0.0, W = 0.0, foam = 0.0;
  for (int i = 0; i < 4; i++) {
    ivec2 q = b + ivec2(i & 1, i >> 1); if ((q.x < 0 || q.x >= M) && (q.y < 0 || q.y >= M)) q = clamp(q, 0, M - 1);
    vec4 s = texelFetch(uS, cellAt(q, uF, M), 0);
    float w = ((i & 1) == 1 ? f.x : 1.0 - f.x) * ((i >> 1) == 1 ? f.y : 1.0 - f.y), wet = w * smoothstep(0.004, 0.02, s.g);
    L += wet * (s.r + s.g); k += wet; W += w * s.g; foam += wet * s.a;
  }
  float g = 0.0;
  if (k > 1e-3) { float film = 0.085 * smoothstep(0.2, 1.2, t.r); g = clamp(L / k - t.r - film, -1.0, max(0.0, (W - film) * 3.0 - 0.01)); foam /= k; } else foam = 0.0;
${this.surf.whole ? '' : `  // In 16 bits ground and depth are rounded each for itself, 1 to 3 cm below 16 m, and the quiet sea above would come out dented. So the depth makes up for what the ground lost.
  float r = unpackHalf2x16(packHalf2x16(vec2(t.r, 0.0))).x; g += g > 0.0 ? t.r - r : 0.0; t.r = r;
`}  o = vec4(t.r, g, t.g, foam);
}`, 'surf mix');

    // Direct3D compiles a shader with two outputs a second time at its first draw, and the page freezes for it: so one program per output.
    this.pSlow = [['life', 'clamp(vec4(forest, wet, town, ash), 0.0, 1.0)'], ['heat', 'vec4(t.r, clamp(heat, 0.0, 2.5), 0.0, 0.0)']].map(([label, out]) => new Program(gl, FULLSCREEN_VS, `${HEAD}
uniform sampler2DArray uTerr; uniform samplerCube uSurf, uLife, uClim; uniform int uF, uRainN, uSeedN; uniform float uDt, uTime, uDrizzle, uDust;
uniform vec3 uWind; uniform vec4 uRain[4], uSeed[4], uBlast; uniform float uRate[4], uGift[4], uSeedP[4], uBlastP; uniform vec4 uScar[${MAX_SCAR}], uScarP[${MAX_SCAR}], uBless[${MAX_BLESS}]; uniform float uBlessP[${MAX_BLESS}]; uniform int uScarN, uBlessN, uPitN; uniform vec4 uPit[${MAX_PIT}];
out vec4 o;
${GRID_GLSL} ${NOISE_GLSL} const int N = ${n};
void main() {
  ivec3 c = ivec3(gl_FragCoord.xy, uF); vec3 d = cellDir(c, N), p = d * ${R}.0;
  vec2 t = texelFetch(uTerr, c, 0).rg; vec4 s = texture(uSurf, d), l = texture(uLife, d), base = texture(uClim, d);
  float heat = t.g, W = max(0.0, s.g), forest = l.r, wet = l.g, town = l.b, ash = l.a;
  vec3 up = d, e0 = normalize(cross(abs(d.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0), d)), e1 = cross(d, e0);
  // Neighbourhood at about 1.2 m and 4 m, with a slowly turning star so nothing grows along the grid.
  float a0 = hash3(ivec3(c.xy, uF)).x * 6.283 + uTime * 0.7, nf = 0.0, nh = 0.0, fire = 0.0, nw = 0.0, hi = -99.0, lo = 99.0;
  vec3 wind = cross(uWind, d);
  for (int i = 0; i < 8; i++) {
    float a = a0 + float(i) * 0.7854, r = (i & 1) == 0 ? 1.3 : 3.6; vec3 o = (e0 * cos(a) + e1 * sin(a)), q = normalize(d + o * r / ${R}.0);
    vec4 qs = texture(uSurf, q), ql = texture(uLife, q);
    nf += ql.r / 8.0; nw += max(ql.g, step(0.05, qs.g)) / 8.0; hi = max(hi, qs.r - t.r); lo = min(lo, qs.r - t.r);
    fire += smoothstep(0.22, 0.5, qs.b) * max(0.0, 0.55 - 1.3 * dot(o, wind)) / 8.0; nh += qs.b / 8.0;
  }
  float steep = smoothstep(0.75, 1.5, (hi - lo) / 5.0), dry = step(W, 0.12), land = step(0.4, t.r) * dry;
  float n05 = gnoise(p * 0.05), n052 = gnoise(p * 0.052) + 0.5 * gnoise(p * 0.15), n16 = gnoise(p * 0.165), n12 = gnoise(p * 0.12), n21 = gnoise(p * 0.21), n50 = gnoise(p * 0.5);
  float rain = uDrizzle * 60.0, gift0 = 0.0; // gift = rain that may lift the land above its climate (the visitor's own)
  for (int i = 0; i < uRainN; i++) { float r = ${R}.0 * distance(d, uRain[i].xyz) / uRain[i].w + 0.30 * n05 + 0.16 * n16; if (r < 1.0) { float a = uRate[i] * 60.0 * (1.0 - max(r, 0.0)); rain += a; gift0 += a * uGift[i]; } }
  // Moisture: rain soaks in, streams wet their banks, the rest drifts back to the climate the world was born with.
  float bare = 0.0; for (int i = 0; i < uPitN; i++) bare = max(bare, smoothstep(1.30, 1.02, ${R}.0 * distance(d, uPit[i].xyz) / uPit[i].w * (1.0 + 0.16 * n12) + 0.14 * n50));
  float want = max(base.g * (1.0 - bare), W > 0.03 ? 0.95 : 0.0);
  if (W < 0.02) wet -= uDt * 0.9 * bare * max(0.0, wet - 0.09); // torn walls shed the rain: no turf there
  float roof = bare > 0.5 ? wet : max(wet, mix(min(base.g + 0.06, 1.0), 1.05, smoothstep(0.02, 0.10, gift0)));
  wet += uDt * (rain * 1.5 * max(0.0, roof - wet) + max(0.0, nw - wet) * 0.05 * step(wet, base.g + 0.1) + (want - wet) * (want > wet ? 0.08 : 0.006) - max(0.0, heat - 0.1) * 0.5);
  wet -= uDt * 0.016 * smoothstep(0.80, 0.90, wet) * step(rain, 0.004) * step(W, 0.02); // above 0.8 the ground shines with rain: that film dries first
  // Fire eats the forest and leaves ash; rain and water put it out.
  float r1 = hash3(ivec3(c.xy, int(uTime * 13.0) + uF * 977)).x, fuel = forest * land;
  float burning = smoothstep(0.18, 0.4, heat) * fuel;
  if (fuel > 0.12 && heat < 0.35 && r1 < uDt * fire * 4.5 * (1.15 - wet * 0.75) * exp(-rain * 14.0)) heat = 0.55;
  float molten = smoothstep(0.58, 0.72, heat);
  heat += uDt * (burning * 0.42 * (1.0 - molten) - mix(0.06 + 0.10 * heat + 0.30 * (1.0 - burning), (0.016 + 0.020 * heat) * (1.0 - 0.42 * bare), molten) - rain * 0.35 * min(heat, 1.0) - (W > 0.1 ? 0.30 : 0.0));
  heat = max(0.0, heat + uDt * 0.35 * (nh - heat) * step(0.6, heat));
  forest -= uDt * (bare * 1.5 + burning * 0.30 + smoothstep(0.5, 0.9, heat) * 2.5 + (1.0 - land) * 0.6 + steep * 0.25);
  ash += uDt * (burning * 0.42 + smoothstep(0.3, 0.8, heat) * 0.8 - ash * (0.006 + min(rain, 0.12) * 0.42 + (W > 0.05 ? 0.4 : 0.0)));
  // An impact strips and chars the ground around it, in rays.
  for (int i = 0; i < uScarN; i++) {
    vec3 c0 = uScar[i].xyz; float r = ${R}.0 * distance(d, c0) / uScar[i].w; if (r > 4.5) continue;
    if (uScarP[i].z > 0.5) { // a power at work: a plain patch with a ragged edge
      float k = smoothstep(1.0, 0.55, r + 0.30 * n21) * min(1.0, uDt * 4.0) * uScarP[i].x;
      forest *= 1.0 - k; town *= 1.0 - k; ash = max(ash, mix(ash, uScarP[i].w, k)); continue;
    }
    vec3 az = normalize(d - c0 * dot(d, c0) + 1e-6); float ray = ridged(az * 3.4 + uScarP[i].y, 3) * 1.5 + 0.45 * n12 + 0.25 * n50, hit = smoothstep(1.0, 0.45, r / (1.35 + 1.5 * ray)) * min(1.0, uDt * 3.5) * uScarP[i].x;
    // Close to the rim everything is torn away; further out the trees catch fire where they stand.
    float torn = smoothstep(1.75, 1.25, r + 0.2 * n50); heat = max(heat, 0.62 * step(0.25, hit / max(min(1.0, uDt * 3.5), 1e-3)) * step(0.10, forest) * step(torn, 0.5) * step(r1, 0.35));
    forest *= 1.0 - hit * torn; wet = mix(wet, min(wet, 0.16), hit); ash = max(ash, mix(ash, mix(0.55, 0.95, torn), hit)); town *= 1.0 - hit;
  }
  // Growth. Left alone, the forest stays as the world was born; rain beyond the climate, seeds and old ash carry it further.
  float cold = smoothstep(26.0, 40.0, t.r + n05 * 5.0), soil = land * (1.0 - steep) * step(heat, 0.12) * (1.0 - bare);
  float gift = smoothstep(0.10, 0.34, wet - base.g + 0.07 * n12) * smoothstep(0.45, 0.65, wet) * (1.0 - cold);
  float patchy = smoothstep(-0.15, 0.30, n052 + (wet - 0.75) * 0.8);
  // Rain greens the land and starts scattered groves; whole forests come from seeds and blessings.
  float goal = soil * max(gift * patchy * 0.42, base.r * smoothstep(0.5, 0.8, wet / max(base.g, 0.05))), seed = 0.0;
  for (int i = 0; i < uSeedN; i++) { float r = ${R}.0 * distance(d, uSeed[i].xyz) / uSeed[i].w + 0.25 * n16; if (r < 1.0) seed += uSeedP[i] * (1.0 - r * r); }
  float vigour = (0.022 + 0.07 * nf + seed * 0.35) * (1.0 - 0.8 * smoothstep(0.25, 0.6, ash)) + 0.05 * smoothstep(0.02, 0.2, ash) * smoothstep(0.35, 0.2, ash);
  forest += uDt * (goal > forest ? vigour * (goal - forest) * 1.4 : (goal - forest) * 0.004);
  forest += uDt * seed * 0.12 * land * (1.0 - steep) * (1.0 - forest);
  wet += uDt * seed * 0.25 * (0.8 - min(wet, 0.8));
  // Life given back by hand: it does not wait for rain, and it does not mind the ash.
  for (int i = 0; i < uBlessN; i++) {
    float r = ${R}.0 * distance(d, uBless[i].xyz) / uBless[i].w + 0.22 * n12; if (r > 1.0) continue;
    bool birth = uBlessP[i] < 0.0; float k = smoothstep(1.0, 0.7, r) * abs(uBlessP[i]) * uDt, D = ${R}.0 * distance(d, uBless[i].xyz), wide = smoothstep(95.0, 130.0, D), grove = land * (1.0 - steep) * (1.0 - cold) * (1.0 - bare) * max(base.r * smoothstep(50.0, 72.0, D), 0.85 * smoothstep(-0.05, 0.25, n052) * wide), rich = mix(min(0.85, base.g + 0.09), 0.85, wide); // the heart stays an open meadow
    if (birth) { grove = land * base.r; rich = base.g; wet += min(0.0, base.g - wet) * min(1.0, k * 0.8); } // power < 0: no gift, only as it was
    heat *= 1.0 - min(1.0, k * 2.5); ash *= 1.0 - min(1.0, k * 2.0); wet += max(0.0, rich - wet) * min(1.0, k * 2.0);
    forest += max(0.0, grove - forest) * min(1.0, k * 1.4); town += max(0.0, base.b * land - town) * min(1.0, k * 0.7);
  }
  // Towns go dark under water, fire, ash and shock; the people come back slowly, house by house.
  float harm = smoothstep(0.25, 0.7, W) + smoothstep(0.12, 0.4, heat) * 2.0 + smoothstep(0.55, 0.9, ash) * 0.3;
  if (uBlastP > 0.0) { float r = ${R}.0 * distance(d, uBlast.xyz); harm += uBlastP * smoothstep(26.0, 4.0, abs(r - uBlast.w)) * smoothstep(320.0, 60.0, r) * 1.5; }
  float back = smoothstep(0.5, 0.2, ash) * land * step(heat, 0.05) * (1.0 - steep) * smoothstep(0.3, 0.0, uDust);
  town += uDt * (-harm * 1.6 * town + back * (harm < 0.05 ? 1.0 : 0.0) * max(0.0, base.b - town) * (0.010 + 0.05 * town));
  o = ${out};
}`, label));
  }

  /** Run one edit over the cap it can touch. Returns the touched cells. */
  edit(op: number, at: Vec3, radius: number, reach: number, arg: [number, number, number, number], arg2: [number, number, number, number] = [0, 0, 0, 0], tilt: Vec3 = [0, 0, 0]): Rect[] {
    const gl = this.gl, p = this.pEdit.use(), rects = capRects(at, reach, this.n);
    p.tex('uTerr', 0, this.terrain.tex, gl.TEXTURE_2D_ARRAY).tex('uBorn', 1, this.born.tex, gl.TEXTURE_2D_ARRAY).i('uOp', op).f('uAt', at[0], at[1], at[2], radius).f('uArg', ...arg).f('uArg2', ...arg2).f('uTilt', ...tilt);
    gl.enable(gl.SCISSOR_TEST);
    for (const r of rects) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboTerr);
      gl.viewport(0, 0, this.n, this.n); gl.scissor(r.x, r.y, r.w, r.h);
      this.dirty[r.face] = true;
      p.i('uF', r.face); this.tri.draw();
      gl.activeTexture(gl.TEXTURE0);
      gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, r.x, r.y, r.face, r.x, r.y, r.w, r.h);
    }
    gl.disable(gl.SCISSOR_TEST);
    return rects;
  }

  /** Slow processes of one face: moisture, growth, fire, ash, towns, cooling. */
  slow(face: number, inp: LifeInput): void {
    const dt = Math.min(0.25, inp.time - this.slowT[face]);
    if (dt <= 0) return;
    this.slowT[face] = inp.time; for (let i = 0; i < BANDS * 2; i++) this.bandT[face * BANDS * 2 + i] = inp.time;
    this.grow(dt, face, inp, [0, 1], 0, this.n);
  }
  /** A small helping of the same (lean): one strip of a face, one of its two maps. map 0 = life, 1 = heat. */
  sip(face: number, band: number, map: number, inp: LifeInput): void {
    const i = (face * BANDS + band) * 2 + map, dt = Math.min(0.4, inp.time - this.bandT[i]), h = this.n / BANDS;
    if (dt <= 0) return;
    this.bandT[i] = inp.time; this.slowT[face] = inp.time;
    this.grow(dt, face, inp, [map], band * h, h);
  }
  /** The rows y0 .. y0 + h of a face, dt seconds further. */
  private grow(dt: number, face: number, inp: LifeInput, maps: number[], y0: number, h: number): void {
    const gl = this.gl, cube = gl.TEXTURE_CUBE_MAP, rain = inp.rain.slice(0, 4), seed = inp.seed.slice(0, 4), b = inp.blast;
    gl.enable(gl.SCISSOR_TEST); gl.scissor(0, y0, this.n, h);
    for (const k of maps) {
      const p = this.pSlow[k].use();
      p.tex('uTerr', 0, this.terrain.tex, gl.TEXTURE_2D_ARRAY).tex('uSurf', 1, this.surf.tex, cube).tex('uLife', 2, this.life.tex, cube).tex('uClim', 3, this.climate.tex, cube);
      p.i('uF', face).f('uDt', dt).f('uTime', inp.time % 1000).f('uDrizzle', inp.drizzle).f('uDust', inp.dust).v3('uWind', inp.wind).i('uRainN', rain.length).i('uSeedN', seed.length);
      rain.forEach((r, i) => p.f(`uRain[${i}]`, r.dir[0], r.dir[1], r.dir[2], r.radius).f(`uRate[${i}]`, r.rate).f(`uGift[${i}]`, r.gift));
      inp.scar.slice(0, MAX_SCAR).forEach((r, i) => p.f(`uScar[${i}]`, r.dir[0], r.dir[1], r.dir[2], r.radius).f(`uScarP[${i}]`, r.power, r.seed, r.ash === undefined ? 0 : 1, r.ash ?? 0));
      p.i('uScarN', Math.min(MAX_SCAR, inp.scar.length));
      inp.bless.slice(0, MAX_BLESS).forEach((r, i) => p.f(`uBless[${i}]`, r.dir[0], r.dir[1], r.dir[2], r.radius).f(`uBlessP[${i}]`, r.power));
      p.i('uBlessN', Math.min(MAX_BLESS, inp.bless.length)).i('uPitN', Math.min(MAX_PIT, inp.pit.length));
      inp.pit.slice(-MAX_PIT).forEach((r, i) => p.f(`uPit[${i}]`, r.dir[0], r.dir[1], r.dir[2], r.radius));
      seed.forEach((r, i) => p.f(`uSeed[${i}]`, r.dir[0], r.dir[1], r.dir[2], r.radius).f(`uSeedP[${i}]`, r.power));
      p.f('uBlast', b ? b.dir[0] : 0, b ? b.dir[1] : 1, b ? b.dir[2] : 0, b ? b.front : 0).f('uBlastP', b ? b.power : 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, k ? this.fboTerr : this.fboLife);
      gl.viewport(0, 0, this.n, this.n);
      this.tri.draw();
    }
    gl.disable(gl.SCISSOR_TEST); gl.activeTexture(gl.TEXTURE0);
    if (maps.includes(1)) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboTerr); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.terrain.tex);
      gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, y0, face, 0, y0, this.n, h);
    }
    if (maps.includes(0)) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboLife); gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.life.tex);
      gl.copyTexSubImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, 0, 0, y0, 0, y0, this.n, h);
    }
  }

  /** Rebuild the public surf cubemap. */
  compose(water: Water, faces: number[] = [0, 1, 2, 3, 4, 5]): void {
    const gl = this.gl, p = this.pMix.use();
    p.tex('uTerr', 0, this.terrain.tex, gl.TEXTURE_2D_ARRAY).tex('uS', 1, water.state[0].tex, gl.TEXTURE_2D_ARRAY);
    for (const f of faces) { this.surf.bind(f); p.i('uF', f); this.tri.draw(); this.dirty[f] = false; }
  }
}
