/**
 * Planet-wide maps derived from the live state, all cubemaps indexed by direction:
 *   low  RGBA16F 256 + mips   r = ground height, g = top of water or ground, b = forest, a = ash
 *   far  RGBA16F 512          r = height up to which the sun is hidden behind terrain, g = penumbra, b = sky openness, a = local relief
 */
import { R, type Frame } from '../contracts';
import { CUBE_GLSL } from '../gl/cube';
import { Fullscreen, FULLSCREEN_VS, type GL } from '../gl/gl';
import { dot, norm, type Vec3 } from '../math';
import { card } from '../perf/card';
import { makeFbo, makeTex, Prog } from './glx';
import type { View } from './view';

const LOW = 256;

export class CubeMap {
  readonly tex: WebGLTexture;
  readonly fbo: WebGLFramebuffer[] = [];
  constructor(private gl: GL, readonly size: number, format: number, levels = 1) {
    this.tex = makeTex(gl, { target: gl.TEXTURE_CUBE_MAP, format, w: size, levels, filter: levels > 1 ? 'mip' : 'linear' });
    for (let i = 0; i < 6; i++) this.fbo.push(makeFbo(gl, [{ tex: this.tex, target: gl.TEXTURE_CUBE_MAP_POSITIVE_X + i }]));
  }
  bind(face: number): void {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, this.fbo[face]);
    this.gl.viewport(0, 0, this.size, this.size);
  }
}

/** Cosine of the angle between a direction and the nearest point of a cube face. */
export function faceDot(c: Vec3, face: number): number {
  const ax = face >> 1, sg = face & 1 ? -1 : 1, m = Math.max(c[ax] * sg, 1e-3), p: Vec3 = [0, 0, 0];
  for (let i = 0; i < 3; i++) p[i] = i === ax ? sg : Math.max(-1, Math.min(1, c[i] / m));
  return dot(norm(p), c);
}

export class PlanetMaps {
  readonly low: CubeMap;
  readonly far: CubeMap;
  private pLow: Prog; private pSun: Prog; private pAo: Prog;
  private tick = 0;
  private lastSun: Vec3 = [0, 0, 0];

  constructor(private gl: GL, private tri: Fullscreen) {
    this.low = new CubeMap(gl, LOW, gl.RGBA16F, 9);
    this.far = new CubeMap(gl, card.phone ? 256 : 512, gl.RGBA16F);
    const head = `#version 300 es\nprecision highp float; precision highp samplerCube; in vec2 vUv; out vec4 o; uniform int uFace; uniform samplerCube uSurf, uLife, uLow; ${CUBE_GLSL}`;
    this.pLow = new Prog(gl, FULLSCREEN_VS, `${head}
void main() { vec3 d = cubeDir(uFace, vUv); vec4 s = texture(uSurf, d), l = texture(uLife, d); o = vec4(s.r, s.r + s.g, l.r, l.a); }`, 'maps.low');
    this.pSun = new Prog(gl, FULLSCREEN_VS, `${head} uniform vec3 uSun; uniform float uTexel;
void main() {
  vec3 d = cubeDir(uFace, vUv); float c = clamp(dot(d, uSun), -0.99999, 0.99999), s = sqrt(1.0 - c * c), cot = c / s;
  vec3 t = (uSun - d * c) / s; float S = -60.0, w = 0.3;
  if (c < 0.0) { S = ${R}.0 / s - ${R}.0; w = 0.4 + 5.0 * -cot; }
  float el = atan(cot), far = clamp(acos(clamp(0.805 * cos(el), -1.0, 1.0)) - el, 0.0, 1.2);
  int N = clamp(int(6.0 + far * 52.0), 8, 36); float fn = float(N); // a high sun needs only a short look
  if (S < 90.0) for (int i = 0; i < N; i++) {
    float x = (float(i) + 0.5) / fn, a = uTexel * 1.15 + far * x * sqrt(x) * x; if (a > far + uTexel) break;
    vec3 e = d * cos(a) + t * sin(a); float da = far * 2.5 / fn * x * sqrt(x);
    float h = da < uTexel * 2.0 ? texture(uSurf, e).r : textureLod(uLow, e, max(0.0, log2(da / uTexel) - 1.0)).r;
    float q = (${R}.0 + h) * (cos(a) - cot * sin(a)) - ${R}.0;
    if (q > S) { S = q; w = 0.10 + 0.020 * a * ${R}.0 / max(s, 0.15); }
  }
  o = vec4(S, w, 0.0, 0.0);
}`, 'maps.sun');
    this.pAo = new Prog(gl, FULLSCREEN_VS, `${head}
void main() {
  vec3 d = cubeDir(uFace, vUv); float h0 = texture(uSurf, d).r; vec3 t1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))), t2 = cross(d, t1);
  float vis = 0.0, rel = 0.0;
  for (int i = 0; i < 10; i++) {
    float a = (float(i) + 0.5) * 0.6283185; vec3 t = t1 * cos(a) + t2 * sin(a); float hor = 0.0, dist = 1.6;
    for (int k = 0; k < 6; k++) {
      float h = textureLod(uLow, normalize(d + t * dist / ${R}.0), clamp(log2(dist / 5.0), 0.0, 5.0)).r;
      hor = max(hor, (h - h0 - dist * dist / ${2 * R}.0) / dist); if (k == 2) rel += h0 - h; dist *= 1.9;
    }
    vis += 1.0 - hor / sqrt(1.0 + hor * hor);
  }
  o = vec4(0.0, 0.0, clamp(vis / 10.0, 0.0, 1.0), rel / 10.0);
}`, 'maps.ao');
  }

  update(f: Frame, v: View): void {
    const gl = this.gl, st = f.sim.state, cube = gl.TEXTURE_CUBE_MAP, first = this.tick === 0, thin = f.lean && !first && !v.cut; // thin: one face of one map per frame, the nearest twice as often
    // which faces can the camera see at all?
    const cap = Math.cos(Math.min(Math.PI, Math.acos(Math.min(1, R / Math.max(v.camR, R + 1))) + 0.75));
    const seen = [0, 1, 2, 3, 4, 5].filter((i) => first || faceDot(v.camDir, i) > cap).sort((a, b) => faceDot(v.camDir, b) - faceDot(v.camDir, a));
    this.pLow.use().tex('uSurf', 8, st.surf, cube).tex('uLife', 9, st.life, cube);
    if (thin) {
      if (this.tick % 3 === 0) {
        const n = this.tick / 3, i = n % 2 ? seen[0] : seen.length > 1 ? seen[1 + ((n >> 1) % (seen.length - 1))] : 0, g = n % 12 ? i : (n / 12) % 6;
        this.low.bind(g); this.pLow.i('uFace', g); this.tri.draw(); gl.activeTexture(gl.TEXTURE7); gl.bindTexture(cube, this.low.tex); if (n % 2) gl.generateMipmap(cube);
      }
    } else if (first || v.cut || this.tick % 2 === 0) {
      for (let i = 0; i < 6; i++) { this.low.bind(i); this.pLow.i('uFace', i); this.tri.draw(); }
      gl.activeTexture(gl.TEXTURE7); gl.bindTexture(cube, this.low.tex); gl.generateMipmap(cube);
    }

    const moved = Math.hypot(f.sun[0] - this.lastSun[0], f.sun[1] - this.lastSun[1], f.sun[2] - this.lastSun[2]);
    this.lastSun = [...f.sun] as Vec3;
    const now = thin ? (moved > 0.0015 ? [this.tick % 2 ? seen[0] : seen[(this.tick >> 1) % seen.length]] : this.tick % 3 === 1 ? [this.tick % 2 ? seen[0] : seen[(this.tick >> 1) % seen.length]] : []) : first || v.cut || moved > 0.0015 ? seen : [this.tick % 2 || seen.length < 2 ? seen[0] : seen[1 + ((this.tick >> 1) % (seen.length - 1))]];
    this.pSun.use().tex('uSurf', 8, st.surf, cube).tex('uLow', 7, this.low.tex, cube).v3('uSun', f.sun).f('uTexel', 2 / this.far.size);
    gl.colorMask(true, true, false, false);
    for (const i of now) { this.far.bind(i); this.pSun.i('uFace', i); this.tri.draw(); }
    gl.colorMask(false, false, true, true);
    this.pAo.use().tex('uSurf', 8, st.surf, cube).tex('uLow', 7, this.low.tex, cube);
    for (const i of first ? seen : thin ? (this.tick % 6 === 2 ? [seen[Math.floor(this.tick / 6) % seen.length]] : []) : this.tick % 2 ? [seen[(this.tick >> 1) % seen.length]] : []) { this.far.bind(i); this.pAo.i('uFace', i); this.tri.draw(); }
    gl.colorMask(true, true, true, true);
    this.tick++;
  }
}
