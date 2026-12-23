/** Solid things: the meteor itself, its fragments and the blocks thrown out of the crater. One displaced icosphere, instanced. */
import type { Frame, Renderer } from '../contracts';
import { Program, type GL } from '../gl/gl';
import type { Mat4, Vec3 } from '../math';
import { NOISE_GLSL } from '../sim/noise';

export interface Rock { pos: Vec3; size: number; heat: number; seed: number; spin: number }

export function icosphere(n: number): { v: Float32Array; i: Uint16Array } {
  const t = (1 + Math.sqrt(5)) / 2, V: Vec3[] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((p) => { const l = Math.hypot(...p); return p.map((x) => x / l) as Vec3; });
  let F = [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1];
  for (let s = 0; s < n; s++) {
    const m = new Map<number, number>(), G: number[] = [];
    const mid = (a: number, b: number): number => { const k = Math.min(a, b) * 65536 + Math.max(a, b); let i = m.get(k); if (i === undefined) { const p = V[a].map((x, j) => x + V[b][j]) as Vec3, l = Math.hypot(...p); i = V.push([p[0] / l, p[1] / l, p[2] / l]) - 1; m.set(k, i); } return i; };
    for (let i = 0; i < F.length; i += 3) { const [a, b, c] = [F[i], F[i + 1], F[i + 2]], x = mid(a, b), y = mid(b, c), z = mid(c, a); G.push(a, x, z, b, y, x, c, z, y, x, y, z); }
    F = G;
  }
  return { v: new Float32Array(V.flat()), i: new Uint16Array(F) };
}

export class Bodies {
  private vao: WebGLVertexArrayObject[] = [];
  private count: number[] = [];
  private inst: WebGLBuffer;
  private data = new Float32Array(160 * 7);
  private p: Program;

  constructor(private gl: GL, private r: Renderer) {
    this.inst = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst); gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    for (const n of [2, 4]) {
      const g = icosphere(n), vao = gl.createVertexArray()!, vb = gl.createBuffer()!, ib = gl.createBuffer()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, g.v, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, g.i, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.inst);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 0); gl.vertexAttribDivisor(1, 1);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 28, 16); gl.vertexAttribDivisor(2, 1);
      this.vao.push(vao); this.count.push(g.i.length);
    }
    gl.bindVertexArray(null);
    this.p = new Program(gl, `#version 300 es
precision highp float; precision highp int;
layout(location = 0) in vec3 aP; layout(location = 1) in vec4 aI; layout(location = 2) in vec3 aJ; uniform mat4 uVP; out vec3 vP, vO; flat out vec3 vJ; ${NOISE_GLSL}
void main() {
  vec3 q = aP; float s = aJ.y * 13.7; q *= 1.0 + 0.55 * gnoise(q * 1.15 + s) + 0.28 * gnoise(q * 2.7 + s) + 0.12 * gnoise(q * 6.1 + s);
  q *= vec3(1.0, 0.82, 0.9); vO = q; float a = aJ.z, b = aJ.z * 0.63 + s; mat2 A = mat2(cos(a), sin(a), -sin(a), cos(a)), B = mat2(cos(b), sin(b), -sin(b), cos(b)); q.xy = A * q.xy; q.yz = B * q.yz;
  vP = aI.xyz + q * aI.w; vJ = aJ; gl_Position = uVP * vec4(vP, 1.0);
}`, `#version 300 es
precision highp float; precision highp int; precision highp samplerCube; ${r.litGlsl}
in vec3 vP, vO; flat in vec3 vJ; out vec4 o; ${NOISE_GLSL}
void main() {
  vec3 n = normalize(cross(dFdx(vP), dFdy(vP))); if (dot(n, uCam - vP) < 0.0) n = -n;
  float crack = ridged(vO * 2.1 + vJ.y, 4), k = smoothstep(0.42, 0.75, crack) * (0.18 + 0.82 * smoothstep(-0.28, 0.34, gnoise(vO * 1.2 + vJ.y * 2.3))), hot = vJ.x; // the crust is torn here and closed there: no even net
  vec3 cold = mix(vec3(0.115, 0.102, 0.088), vec3(0.235, 0.212, 0.182), 0.5 + 0.5 * gnoise(vO * 3.0 + vJ.y)) * (0.55 + 0.6 * crack); // plain country rock
  vec3 c = litSurface(vP, n, mix(cold, vec3(0.055, 0.047, 0.042) * (0.6 + crack), step(0.02, hot)), 0.9, 0.0, 0.8);
  float skin = 0.05 + 0.36 * pow(min(hot, 1.0), 9.0), t = hot * (skin * (0.55 + 0.9 * crack) + 0.74 * k * k); t = mix(t, hot * (0.50 + 0.24 * crack + 0.14 * k), smoothstep(0.82, 1.02, hot)); /* in the air it is molten all over: a glowing stone, not a net of lines */ c += // the skin darkens within two seconds of flight, the cracks stay hot
    (vec3(1.0, 0.27, 0.045) * t * t + vec3(1.0, 0.58, 0.16) * t * t * t + vec3(0.6, 0.8, 1.0) * pow(t, 5.0) * 0.45) * 5.5 * smoothstep(0.05, 0.4, hot);
  o = vec4(applyAir(c, vP), 0.0);
}`, 'rocks');
  }

  /** big = the detailed mesh. */
  draw(f: Frame, vp: Mat4, rocks: Rock[], big: boolean): void {
    if (!rocks.length) return;
    const gl = this.gl, n = Math.min(160, rocks.length), d = this.data, k = big ? 1 : 0;
    for (let i = 0; i < n; i++) { const r = rocks[i]; d.set([r.pos[0], r.pos[1], r.pos[2], r.size, r.heat, r.seed, r.spin], i * 7); }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst); gl.bufferSubData(gl.ARRAY_BUFFER, 0, d, 0, n * 7); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.p.use(); this.r.bindLit(this.p, f);
    this.p.m4('uVP', vp);
    gl.bindVertexArray(this.vao[k]);
    gl.drawElementsInstanced(gl.TRIANGLES, this.count[k], gl.UNSIGNED_SHORT, 0, n);
    gl.bindVertexArray(null);
  }
}
