/**
 * Smoke (or water) drawn out behind everything thrown from an impact. Each jet is one ribbon along a flight path that the CPU flew once
 * at launch; the shader ages every point of it: it widens, drifts, frays and fades from the root up.
 */
import { type Frame, R, type Renderer } from '../contracts';
import { Program, type GL } from '../gl/gl';
import { bindVeils, NO_VEILS, VEIL_GLSL, type Veils } from './veil';
import { len, mad, norm, sub, type Mat4, type Vec3 } from '../math';

const PTS = 32, ROWS = 192, SEG = 48;
export interface Throw { pos: Vec3; vel: Vec3; size: number; hot: number; water: number }

export class Jets {
  private tex: WebGLTexture;
  private inst: WebGLBuffer;
  private vao: WebGLVertexArrayObject;
  private p: Program;
  private row = 0;
  private born = new Float64Array(ROWS).fill(-1e9);
  private data = new Float32Array(ROWS * 6); // birth, flight time, size, hot, water, row

  constructor(private gl: GL, private r: Renderer, private noise: WebGLTexture) {
    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, PTS, ROWS);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    this.inst = gl.createBuffer()!; this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.inst); gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 24, 0); gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 16); gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.p = new Program(gl, `#version 300 es
precision highp float; precision highp int; precision highp sampler3D; precision highp sampler2D;
layout(location = 0) in vec4 aA; layout(location = 1) in vec2 aB; uniform mat4 uVP; uniform sampler2D uPath; uniform sampler3D uNoise; uniform vec3 uEye, uWind; uniform float uNow;
out vec3 vP; out vec4 vQ; out vec3 vS, vT; out float vE, vO; flat out vec3 vK;
${VEIL_GLSL}vec4 path(float t) { float x = clamp(t / aA.y, 0.0, 1.0) * ${PTS - 1}.0; int i = min(int(x), ${PTS - 2}), r = int(aB.y); return mix(texelFetch(uPath, ivec2(i, r), 0), texelFetch(uPath, ivec2(i + 1, r), 0), x - float(i)); } // w = metres flown
/** Drift of smoke of a given age: slow and broad, so that a wide ribbon never folds over itself. */
vec3 drift(vec3 p, float age) {
  vec3 up = normalize(p), k = p * 0.0085 + vec3(aB.y * 0.13, 0.0, age * 0.012), n = textureLod(uNoise, k, 1.0).rga - 0.5; float free = 1.0 - exp(-age * 0.6);
  return n * 17.0 * free * sqrt(aA.z) * 0.8 + cross(uWind, up) * age * 1.7 * free + up * age * (aB.x > 0.5 ? -2.6 * age : 0.9) * free;
}
void main() {
  float now = uNow - aA.x, flown = min(now, aA.y), u = float(gl_VertexID >> 1) / ${SEG}.0, side = float(gl_VertexID & 1) * 2.0 - 1.0, t = flown * u, age = now - t;
  float e = max(flown * 0.03, aA.y / ${PTS - 1}.0), t0 = max(t - e, 0.0), t1 = min(t + e, flown); vec4 q = path(t); vec3 p = q.xyz + drift(q.xyz, age), a = path(t0).xyz, b = path(t1).xyz; a += drift(a, now - t0); b += drift(b, now - t1);
  vec3 tan = normalize(b - a + 1e-5), view = normalize(p - uEye), s = normalize(cross(tan, view));
  float w = aA.z * (0.30 + 1.15 * sqrt(age) + 0.24 * age) * smoothstep(0.0, 0.05, u + 0.012);
  // A flat ribbon must not be caught at its tricks: it goes where one looks along it, where it is wider than its bend, and right before the lens.
  float la = distance(a, p), lb = distance(b, p), bend = min(la, lb) < 0.05 ? 0.0 : length((b - p) / lb - (p - a) / la) / (0.5 * (la + lb)); // measured across a whole step of the stored path, or its corners would count as bends
  vO = smoothstep(0.12, 0.42, length(cross(tan, view))) * (1.0 - smoothstep(0.20, 0.40, w / max(distance(p, uEye), 0.1))) * (1.0 - smoothstep(0.55, 1.1, w * bend)) * veil(uEye, p);
  p += s * side * w; vP = p; vQ = vec4(side, q.w, age, w); vE = aB.x > 0.5 ? 1.0 : exp(-0.55 * max(t - 0.7, 0.0)); /* what is thrown smokes less and less as it cools */ vS = s; vT = tan; vK = vec3(aA.w, aB.x, aB.y);
  float life = aB.x > 0.5 ? 3.4 : 3.2; if (now < 0.0 || now - flown > life) p = vec3(1e6);
  gl_Position = uVP * vec4(p, 1.0);
}`, `#version 300 es
precision highp float; precision highp int; precision highp samplerCube; precision highp sampler3D; ${r.litGlsl}
in vec3 vP; in vec4 vQ; in vec3 vS, vT; in float vE, vO; flat in vec3 vK; out vec4 o; uniform sampler3D uNoise; uniform sampler2D uDepth; uniform mat4 uInv; uniform vec2 uRes;
void main() {
  float x = vQ.x, age = vQ.z, w = vQ.w, water = vK.y, life = water > 0.5 ? 2.8 : 2.9;
  // Noise lives in the ribbon's own metres; two fixed scales cross over as the smoke spreads.
  float big = clamp(log2(max(w, 0.3)) * 0.5 + 0.35, 0.0, 1.0); vec3 m = vec3(vQ.y, x * w, vK.z * 7.31 + age * 0.35);
  vec4 a = mix(textureLod(uNoise, m * vec3(0.060, 0.10, 0.06) + 0.21, 0.0), textureLod(uNoise, m * vec3(0.019, 0.034, 0.03), 0.0), big), b = mix(textureLod(uNoise, m * vec3(0.17, 0.26, 0.11) + a.g * 0.12, 0.0), textureLod(uNoise, m * vec3(0.056, 0.092, 0.06) + a.g * 0.12, 0.0), big);
  float den = 1.05 - 0.55 * (1.0 - vE) - x * x * 1.25 + (a.r - 0.5) * 2.3 + (b.r - 0.5) * 1.1 - age / life * 1.15 + (water > 0.5 ? (b.b - 0.6) * 1.2 : 0.0);
  float al = smoothstep(0.05, 0.75, den) * smoothstep(life, life * 0.35, age) * (water > 0.5 ? 0.85 : 0.66) * (0.25 + 0.75 * vE) * vO * smoothstep(0.8, 5.0, distance(vP, uCam));
  vec2 uv = gl_FragCoord.xy / uRes; float z = texture(uDepth, uv).r; if (z < 1.0) { vec4 k = uInv * vec4(uv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0); al *= clamp((distance(k.xyz / k.w, uCam) - distance(vP, uCam)) / (w * 0.5 + 0.1), 0.0, 1.0); }
  if (al < 0.004) discard;
  vec3 view = normalize(vP - uCam), n = normalize(vS * x - normalize(cross(cross(vT, view), vT)) * sqrt(max(0.0, 1.0 - x * x)) + (vec3(a.g, b.g, a.a) - 0.5) * 2.0);
  vec3 alb = water > 0.5 ? vec3(0.90, 0.94, 0.96) : mix(vec3(0.070, 0.060, 0.052), vec3(0.205, 0.168, 0.132), smoothstep(0.1, 2.6, age));
  vec3 c = litSurface(vP, n, alb, 1.0, water > 0.5 ? 0.8 : 0.35, 0.55 + 0.45 * smoothstep(0.35, 0.7, a.r)); if (water < 0.5) c = mix(c, dot(c, vec3(0.32, 0.52, 0.16)) * vec3(1.06, 1.0, 0.92), 0.75); // no lilac shadows next to fire
  float hot = vK.x * exp(-age * 2.7) * (0.12 + 1.30 * smoothstep(0.70, 0.32, a.r * 0.6 + b.r * 0.4 + 0.22 * x * x)); c += (vec3(1.0, 0.22, 0.030) * hot * hot + vec3(1.0, 0.50, 0.11) * hot * hot * hot) * 1.35 + vec3(1.0, 0.70, 0.36) * vK.x * exp(-age * 14.0) * (1.0 - x * x) * (1.0 - x * x) * 5.0; // flames in tongues, not a painted bar
  o = vec4(applyAir(c, vP) * al, al);
}`, 'jets');
  }

  launch(now: number, list: Throw[]): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    for (const t of list.slice(0, ROWS / 2)) {
      // Fly it once, exactly as src/sim does (central gravity), until it is back at the height it came from.
      const pts: Vec3[] = [t.pos], h = 1 / 30, r0 = len(t.pos);
      let p = t.pos, v = t.vel;
      for (let i = 0; i < 420; i++) { v = mad(v, norm(p), -14 * h); p = mad(p, v, h); pts.push(p); if (len(p) < Math.min(r0, R + 14) - 3 && i > 4) break; }
      const row = new Float32Array(PTS * 4), n = pts.length - 1, far = [0];
      for (let i = 1; i <= n; i++) far.push(far[i - 1] + len(sub(pts[i], pts[i - 1])));
      for (let i = 0; i < PTS; i++) { const x = (i / (PTS - 1)) * n, k = Math.min(n - 1, Math.floor(x)), f = x - k; for (let c = 0; c < 3; c++) row[i * 4 + c] = pts[k][c] * (1 - f) + pts[k + 1][c] * f; row[i * 4 + 3] = far[k] * (1 - f) + far[k + 1] * f; }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, this.row, PTS, 1, gl.RGBA, gl.FLOAT, row);
      this.data.set([now, n * h, t.size, t.hot, t.water, this.row], this.row * 6);
      this.born[this.row] = now + n * h + 9;
      this.row = (this.row + 1) % ROWS;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data); gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  draw(f: Frame, vp: Mat4, inv: Mat4, depth: WebGLTexture, wind: Vec3, veils: Veils = NO_VEILS): void {
    let live = 0;
    for (let i = 0; i < ROWS; i++) if (this.born[i] > f.time) live = i + 1;
    if (!live) return;
    const gl = this.gl, p = this.p.use();
    this.r.bindLit(p, f);
    p.tex('uNoise', 0, this.noise, gl.TEXTURE_3D).tex('uPath', 1, this.tex).tex('uDepth', 2, depth).f('uNow', f.time).v3('uEye', f.cam.pos).v3('uWind', wind).f('uRes', f.width, f.height);
    p.m4('uVP', vp).m4('uInv', inv); bindVeils(p, veils);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (SEG + 1) * 2, live);
    gl.bindVertexArray(null);
  }
}
