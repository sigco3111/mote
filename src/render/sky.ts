/** Everything behind and above the planet: air from the sky tables, sun disc, cratered moon, the galaxy, stars as points, aurora. */
import { R, type Frame } from '../contracts';
import { CUBE_GLSL } from '../gl/cube';
import { Fullscreen, FULLSCREEN_VS, whenReady, type GL } from '../gl/gl';
import { norm, type Vec3 } from '../math';
import { NOISE_GLSL } from '../world/noise';
import { AIR_GLSL, AIR_IN, SKYVIEW_GLSL, type Atmosphere } from './atmo';
import { Prog, Rt } from './glx';
import { bindGloom, GLOOM_GLSL } from './lit';
import { CubeMap } from './maps';
import { smooth, type View } from './view';
import { card } from '../perf/card';

const STARS = 7600, DUST = 26000; // single stars; faint ones that make up the band of the galaxy
export const GALAXY_POLE: Vec3 = norm([0.42, 0.55, -0.72]);
const SKY_VS = `#version 300 es
out vec2 vUv; void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 1.0, 1.0); }`;
const TURN = 'uniform vec2 uTurn; vec3 toStars(vec3 d) { return vec3(d.x * uTurn.x - d.z * uTurn.y, d.y, d.x * uTurn.y + d.z * uTurn.x); } vec3 fromStars(vec3 d) { return vec3(d.x * uTurn.x + d.z * uTurn.y, d.y, -d.x * uTurn.y + d.z * uTurn.x); }';

export class Sky {
  private p: Prog; private pStar: Prog; private pAur: Prog; private pAdd: Prog;
  private galaxy: CubeMap;
  private vao: WebGLVertexArrayObject;
  private aur: Rt;
  private aurOn = 0;

  constructor(private gl: GL, private tri: Fullscreen) {
    // the galaxy, painted once
    this.galaxy = new CubeMap(gl, card.phone ? 512 : 1024, gl.R11F_G11F_B10F);
    const pg = new Prog(gl, FULLSCREEN_VS, `#version 300 es
precision highp float; precision highp int; in vec2 vUv; out vec4 o; uniform int uFace; ${CUBE_GLSL} ${NOISE_GLSL}
void main() {
  vec3 d = cubeDir(uFace, vUv), P = vec3(${GALAXY_POLE.join(',')}); wg_one = int(dot(d, d) + 0.5);
  vec3 X = normalize(cross(P, vec3(0.2, 1.0, 0.1))), Y = cross(P, X); float lat = asin(clamp(dot(d, P), -1.0, 1.0)), lon = atan(dot(d, Y), dot(d, X));
  float w = wg_fbm(d * 3.1 + 5.0, 5), f = wg_fbm(d * 9.0 + 0.5 * w, 6), ff = wg_fbm(d * 41.0 + 0.7 * f, 5), y = lat + 0.07 * w + 0.02 * f, core = exp(-lon * lon * 1.1);
  float band = exp(-y * y / (0.010 + 0.034 * core)) * (0.34 + 1.05 * core) + 0.13 * exp(-y * y / 0.11);
  float lane = smoothstep(-0.05, 0.20, wg_fbm(d * 6.3 + vec3(3.0, 1.0, 8.0) + 0.45 * w, 8) + 0.30 * exp(-(y - 0.012) * (y - 0.012) / 0.0016) - 0.03 + 0.10 * ff) * exp(-y * y / 0.030); // dark lanes along the middle
  vec3 c = mix(vec3(0.42, 0.55, 0.95), vec3(0.98, 0.86, 0.74), clamp(core * 1.2 - 0.28 + f * 0.6, 0.0, 1.0)) * band * max(0.60 + 0.65 * f + 1.2 * ff, 0.10) * mix(1.0, 0.20, lane);
  float neb = smoothstep(0.16, 0.5, wg_fbm(d * 4.3 + 21.0, 6)) * exp(-y * y / 0.05); c += vec3(0.62, 0.16, 0.34) * neb * 0.12 * smoothstep(0.0, 0.5, ff + 0.25);
  o = vec4(max(c, 0.0) + vec3(0.0022, 0.0028, 0.0048), 1.0);
}`, 'sky.galaxy');
    whenReady(async () => { pg.use(); for (let i = 0; i < 6; i++) { this.galaxy.bind(i); pg.i('uFace', i); await tri.bake(1.5); } gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteProgram(pg.prog); });

    this.p = new Prog(gl, SKY_VS, `#version 300 es
precision highp float; precision highp samplerCube; in vec2 vUv; out vec4 o; uniform vec3 uCam, uSun, uFwd, uRight, uUp, uMoon; uniform vec2 uTan, uJit; uniform sampler2D uSkyR, uSkyM, uSunT; uniform samplerCube uGalaxy; uniform float uStar, uBand;
${AIR_IN} ${AIR_GLSL} ${SKYVIEW_GLSL} ${TURN} ${GLOOM_GLSL}
float h1(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float n2(vec2 p) { vec2 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f); return mix(mix(h1(i), h1(i + vec2(1, 0)), f.x), mix(h1(i + vec2(0, 1)), h1(i + vec2(1, 1)), f.x), f.y); }
/** Height of the moon's face: bowls with raised rims at three sizes. */
float crater(vec2 p) { float s = 0.0; for (int k = 0; k < 3; k++) { float z = k == 0 ? 3.1 : k == 1 ? 7.3 : 16.0; vec2 q = p * z, i = floor(q); for (int j = 0; j < 9; j++) { vec2 c = i + vec2(j % 3, j / 3) - 1.0; float r = 0.16 + 0.30 * h1(c + 3.1), x = length(q - c - 0.2 - 0.6 * vec2(h1(c), h1(c + 9.7))) / r; s += (x < 1.0 ? x * x * 1.3 - 1.0 : 0.3 * exp(-(x - 1.0) * 5.0)) * r / z * step(0.35, h1(c + 5.5)); } } return s; }
void main() {
  vec2 q = vUv * 2.0 - 1.0 - uJit; vec3 rd = normalize(uFwd + uRight * q.x * uTan.x + uUp * q.y * uTan.y);
  vec2 su = skyUv(rd); vec4 a = texture(uSkyR, su), m = texture(uSkyM, su); float c = dot(rd, uSun), T = a.a;
  vec2 roof = ballHit(uCam, rd, RG + 75.0); vec3 air = (a.rgb + m.rgb * phaseM(c)) * (roof.y > 0.0 && roof.y < 1e8 && length(uCam) < RG + 200.0 ? lit_gloom(normalize(uCam + rd * roof.y)) : vec3(1.0)), col = air; float dim = smoothstep(0.10, 0.004, dot(air, vec3(0.25, 0.5, 0.25)));
  float r = length(uCam); vec3 sunT = texture(uSunT, sunUv(max(r - RG, 0.0), dot(uCam, uSun) / r)).rgb / SUN_TOA; float ang = acos(clamp(c, -1.0, 1.0));
  col += texture(uGalaxy, toStars(rd)).rgb * uBand * T * dim * exp(-uDust * vec3(0.0, 0.7, 1.6) * step(r, RT));
  col += sunT * vec3(1.0, 0.93, 0.84) * (380.0 * smoothstep(0.0140, 0.0118, ang) * (0.55 + 0.45 * sqrt(max(0.0, 1.0 - ang * ang / 1.96e-4))) + 1.3 * exp(-ang * 46.0) + 0.16 * exp(-ang * 9.0));
  float ma = acos(clamp(dot(rd, uMoon), -1.0, 1.0)); const float MR = 0.030;
  if (ma < MR * 1.02) { // a lit ball with a face
    vec3 t = normalize(cross(uMoon, vec3(0, 1, 0))), b = cross(t, uMoon); vec2 p = vec2(dot(rd, t), dot(rd, b)) / sin(MR); float d = dot(p, p);
    if (d < 1.0) {
      vec2 s = p / (1.0 + 0.55 * sqrt(1.0 - d)) * 1.5; float e = 0.012, h = crater(s), mare = smoothstep(0.42, 0.66, n2(s * 1.9 + 4.0) * 0.65 + n2(s * 4.7) * 0.25 + n2(s * 11.0) * 0.1);
      vec3 n = normalize(t * p.x + b * p.y - uMoon * sqrt(1.0 - d) - (t * (crater(s + vec2(e, 0)) - h) + b * (crater(s + vec2(0, e)) - h)) / e * 0.55);
      float lit = max(dot(n, uSun), 0.0) + 0.006; col = mix(col, air + T * mix(vec3(0.74, 0.72, 0.69), vec3(0.36, 0.37, 0.40), mare) * (0.82 + 0.3 * n2(s * 23.0)) * lit * mix(0.62, 2.0, uStar * 0.2), smoothstep(1.0, 0.94, d));
    }
  }
  o = vec4(col, 1.0);
}`, 'sky');

    // stars: more of the faint, more along the galaxy
    let seed = 20261221;
    const rnd = (): number => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
    const data = new Float32Array((STARS + DUST) * 7);
    for (let i = 0; i < STARS + DUST; ) {
      const z = rnd() * 2 - 1, a = rnd() * Math.PI * 2, k = Math.sqrt(1 - z * z), d: Vec3 = [k * Math.cos(a), z, k * Math.sin(a)];
      const g = Math.abs(d[0] * GALAXY_POLE[0] + d[1] * GALAXY_POLE[1] + d[2] * GALAXY_POLE[2]);
      if (i < STARS ? rnd() > 0.36 + 0.64 * Math.exp((-g * g) / 0.05) : rnd() > 0.05 + 0.95 * Math.exp((-g * g) / 0.016)) continue;
      const flux = i < STARS ? Math.min(1, 0.012 * Math.pow(Math.max(rnd(), 1e-5), -0.72)) : 0.0045 * Math.pow(Math.max(rnd(), 0.02), -0.45), t = rnd(), warm = t < 0.18 ? [1, 0.66, 0.42] : t < 0.42 ? [1, 0.88, 0.70] : t < 0.72 ? [1, 0.98, 0.95] : [0.68, 0.80, 1];
      data.set([d[0], d[1], d[2], flux, warm[0], warm[1], warm[2]], i * 7);
      i++;
    }
    this.vao = gl.createVertexArray()!; gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 28, 0); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 16); gl.bindVertexArray(null);
    this.pStar = new Prog(gl, `#version 300 es
precision highp float; layout(location = 0) in vec4 aS; layout(location = 1) in vec3 aC; uniform mat4 uVP; uniform float uTime, uTwinkle, uStar, uPx; uniform sampler2D uSkyR; out vec3 vC; ${AIR_IN} ${AIR_GLSL} ${SKYVIEW_GLSL} ${TURN}
void main() {
  vec3 d = fromStars(aS.xyz); vec4 p = uVP * vec4(d, 0.0), a = textureLod(uSkyR, skyUv(d), 0.0); float dim = smoothstep(0.10, 0.004, dot(a.rgb, vec3(0.25, 0.5, 0.25)));
  float low = 1.0 - clamp(dot(d, uSkyUp) * 1.6, 0.0, 1.0), tw = 1.0 + uTwinkle * (0.12 + 0.5 * low) * sin(uTime * (5.0 + 9.0 * fract(aS.w * 917.0)) + aS.x * 700.0) * sin(uTime * 3.1 + aS.z * 900.0);
  float size = (1.9 + 3.4 * pow(aS.w, 0.42)) * uPx; vC = aC * aS.w * 2.6 * uStar * a.a * dim * tw; gl_PointSize = size; gl_Position = vec4(p.xy, p.w, p.w); if (dim * uStar < 0.002) gl_Position = vec4(3.0, 3.0, 0.0, 1.0);
}`, `#version 300 es
precision highp float; in vec3 vC; out vec4 o; void main() { vec2 p = gl_PointCoord * 2.0 - 1.0; float d = dot(p, p); o = vec4(vC * (exp(-d * 5.5) - 0.004) * step(d, 1.0), 0.0); }`, 'sky.stars');

    this.aur = new Rt(gl, gl.RGBA16F);
    this.pAur = new Prog(gl, FULLSCREEN_VS, `#version 300 es
precision highp float; in vec2 vUv; out vec4 o; uniform vec3 uCam, uSun, uFwd, uRight, uUp; uniform vec2 uTan; uniform float uTime, uSeed; uniform vec2 uShell, uZ; uniform sampler2D uD; uniform int uStep;
float h1(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float n2(vec2 p) { vec2 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f); return mix(mix(h1(i), h1(i + vec2(1, 0)), f.x), mix(h1(i + vec2(0, 1)), h1(i + vec2(1, 1)), f.x), f.y); }
vec2 ball(vec3 o, vec3 d, float r) { float b = dot(o, d), c = dot(o, o) - r * r, q = b * b - c; if (q < 0.0) return vec2(1e9, -1e9); q = sqrt(q); return vec2(-b - q, -b + q); }
void main() {
  vec2 q = vUv * 2.0 - 1.0; vec3 dir = uFwd + uRight * q.x * uTan.x + uUp * q.y * uTan.y; float len = length(dir); vec3 rd = dir / len; float LO = uShell.x, HI = uShell.y;
  float z = texelFetch(uD, ivec2(gl_FragCoord.xy) * uStep, 0).r, far = z >= 1.0 ? 1e9 : 2.0 * uZ.x * uZ.y / (uZ.y + uZ.x - (2.0 * z - 1.0) * (uZ.y - uZ.x)) * len; vec2 a = ball(uCam, rd, HI), b = ball(uCam, rd, LO), g = ball(uCam, rd, ${R}.0); o = vec4(0.0);
  float t0 = max(a.x, 0.0), t1 = min(a.y, far); if (g.x > 0.0 && g.x < 1e8) t1 = min(t1, g.x); if (t1 <= t0) return;
  float g0 = 1e9, g1 = 1e9; if (b.y > 0.0) { g0 = max(b.x, 0.0); g1 = b.y; } // the hollow below the curtains
  vec3 night = normalize(vec3(-uSun.x, 1e-3, -uSun.z)); float gap = max(min(g1, t1) - max(g0, t0), 0.0), L = t1 - t0 - gap; if (L <= 0.5) return;
  float n = 40.0, dt = L / n, s = dt * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uSeed); vec3 C = vec3(0.0);
  for (int i = 0; i < 40; i++) {
    float t = t0 + s; if (t > g0) t += gap; s += dt; vec3 p = uCam + rd * t; float r = length(p); vec3 d = p / r; float dark = smoothstep(0.08, -0.30, dot(d, uSun)); if (dark <= 0.0) continue;
    float sg = d.y > 0.0 ? 1.0 : -1.0; vec3 A = normalize(vec3(0, sg, 0) + night * 0.42), X = normalize(cross(A, vec3(0.3, 0.1, 1.0))), Y = cross(A, X); float co = acos(clamp(dot(d, A), -1.0, 1.0)) * ${R}.0; if (co > 175.0) continue; dark *= smoothstep(175.0, 118.0, co);
    float lon = atan(dot(d, Y), dot(d, X)), k = (r - LO) / (HI - LO); vec2 u = vec2(dot(d, X), dot(d, Y)) * 9.0;
    float fold = (n2(u * 1.1 + uTime * 0.021) - 0.5) * 62.0 + (n2(u * 3.1 - uTime * 0.05) - 0.5) * 19.0 + (n2(u * 8.0 + uTime * 0.09) - 0.5) * 6.0, v = 0.0;
    for (int j = 0; j < 3; j++) { float x = (co - 103.0 - 17.0 * float(j) + fold * (1.0 - 0.25 * float(j))) / (3.4 + 5.5 * k); v += exp(-x * x) * (1.0 - 0.27 * float(j)); }
    if (v < 0.01) continue;
    float ray = 0.40 + 1.15 * pow(n2(vec2(lon * 95.0 + fold * 0.12, uTime * 0.32)), 2.0) + 0.45 * n2(vec2(lon * 31.0 - uTime * 0.12, 3.0)), h = smoothstep(0.0, 0.07, k) * exp(-k * 3.1);
    vec3 c = mix(vec3(0.10, 1.0, 0.42), vec3(0.62, 0.20, 0.95), smoothstep(0.12, 0.75, k)) * h + vec3(1.0, 0.14, 0.34) * 0.35 * smoothstep(0.10, 0.0, k) * smoothstep(0.0, 0.03, k);
    C += c * v * ray * dark * smoothstep(0.35, 0.75, n2(vec2(lon * 1.7, uTime * 0.03)) + 0.35) * dt;
  }
  o = vec4(C * 0.0062 * 60.0 / (HI - LO), 0.0);
}`, 'sky.aurora');
    this.pAdd = new Prog(gl, FULLSCREEN_VS, `#version 300 es
precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D uT; uniform vec2 uPx; void main() { vec3 c = texture(uT, vUv).rgb * 0.34; for (int i = 0; i < 6; i++) { float a = float(i) * 1.0472; c += texture(uT, vUv + vec2(cos(a), sin(a)) * uPx * 1.3).rgb * 0.11; } o = vec4(c, 0.0); }`, 'sky.add');
  }

  private turn(p: Prog, f: Frame): void { const a = Math.atan2(f.sun[0], f.sun[2]); p.f('uTurn', Math.cos(a), Math.sin(a)); }
  /** Stars shine brighter once the camera is out in the open. */
  private star(v: View): number { return 1.5 + 2.9 * v.space; }

  draw(f: Frame, v: View, air: Atmosphere): void {
    const p = this.p, gl = this.gl; p.use().v3('uCam', v.airCam).v3('uSun', f.sun).v3('uFwd', v.fwd).v3('uRight', v.right).v3('uUp', v.up).v3('uMoon', v.moon).f('uTan', v.tanX, v.tanY).f('uJit', v.jitter[0], v.jitter[1]).f('uStar', this.star(v)).f('uBand', 0.15 - 0.118 * v.space);
    p.f('uDust', f.sim.dust).tex('uSkyR', 0, air.skyR).tex('uSkyM', 1, air.skyM).tex('uSunT', 2, air.sunT).tex('uGalaxy', 3, this.galaxy.tex, gl.TEXTURE_CUBE_MAP);
    air.bindSky(p, v); bindGloom(gl, p); this.turn(p, f); this.tri.draw();
    const s = this.pStar; s.use().f('uTime', f.time).f('uTwinkle', 1 - smooth(20, 150, v.alt)).f('uStar', this.star(v)).f('uPx', f.height / 1080).tex('uSkyR', 0, air.skyR);
    s.m4('uVP', v.vp); air.bindSky(s, v); this.turn(s, f);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.bindVertexArray(this.vao); gl.drawArrays(gl.POINTS, 0, STARS + DUST); gl.bindVertexArray(null); gl.disable(gl.BLEND);
  }

  /** Curtains around both poles, displaced towards the night side; quarter resolution from the ground, half from space. */
  aurora(f: Frame, v: View, depth: WebGLTexture): void {
    const night = norm([-f.sun[0], 0, -f.sun[2]]), far = v.space, k = far > 0.4 && f.quality === 'high' ? 2 : 4; let on = 0;
    for (const sg of [1, -1]) { const e = norm([night[0] * 0.95, sg, night[2] * 0.95]); on = Math.max(on, smooth(0.02, -0.12, e[0] * f.sun[0] + e[1] * f.sun[1] + e[2] * f.sun[2])); }
    this.aurOn = on; if (on <= 0) return;
    this.aur.resize(f.width / k, f.height / k); this.aur.bind();
    this.pAur.use().v3('uCam', f.cam.pos).v3('uSun', f.sun).v3('uFwd', v.fwd).v3('uRight', v.right).v3('uUp', v.up).f('uTan', v.tanX, v.tanY).f('uTime', f.time).f('uSeed', (f.index * 0.618034) % 1).tex('uD', 0, depth).i('uStep', k).f('uZ', f.cam.near, f.cam.far).f('uShell', R + 96 - 58 * far, R + 156 - 78 * far);
    this.tri.draw();
  }
  addAurora(): void {
    if (this.aurOn <= 0) return;
    const gl = this.gl; gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
    this.pAdd.use().tex('uT', 0, this.aur.tex).f('uPx', 1 / this.aur.w, 1 / this.aur.h); this.tri.draw();
  }
}
