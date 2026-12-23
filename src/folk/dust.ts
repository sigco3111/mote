/** Puffs of dust: under running feet, where a body hits the ground, behind the flock. A small ring of soft, lit sprites. */
import type { Drawable, Frame, Renderer } from '../contracts';
import { type GL, Program } from '../gl/gl';
import { add, cross, mad, mul, norm, type Vec3 } from '../math';

const VS = `#version 300 es
precision highp float; layout(location=0) in vec4 iA; layout(location=1) in vec4 iB; uniform mat4 uVP; uniform vec3 uRight, uUpv; out vec2 vUv; out vec3 vP; flat out vec4 vI;
void main() { vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; float a = iB.y * 6.283 + iB.x * 0.7, c = cos(a), s = sin(a); vP = iA.xyz + (uRight * q.x + uUpv * q.y) * iA.w; vUv = mat2(c, s, -s, c) * q; vI = iB; gl_Position = uVP * vec4(vP, 1.0); }`;
const FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int; ${lit}
in vec2 vUv; in vec3 vP; flat in vec4 vI; out vec4 o; uniform vec3 uRight, uUpv;
float dh(vec2 c) { uvec2 u = uvec2(ivec2(c) + 512); uint x = u.x + u.y * 1024u; x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return float(x >> 8u) / 16777216.0; }
float dn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(dh(i), dh(i + vec2(1, 0)), f.x), mix(dh(i + vec2(0, 1)), dh(i + 1.0), f.x), f.y); }
void main() {
  float d = length(vUv), n = 0.6 * dn(vUv * 1.9 + vI.y * 37.0) + 0.4 * dn(vUv * 4.3 - vI.y * 19.0 + vI.x), a = smoothstep(1.0, 0.25, d + (n - 0.5) * 1.1) * smoothstep(1.0, 0.86, d) * vI.z; if (a < 0.004) discard;
  vec3 nor = normalize(normalize(vP) * 1.2 + uRight * vUv.x + uUpv * vUv.y); o = vec4(applyAir(litSurface(vP, nor, vec3(0.36, 0.285, 0.2) * (0.8 + 0.4 * n), 1.0, 0.45, 1.0), vP) * a, a * 0.92);
}`;

const MAX = 128;
export class Dust {
  readonly drawable: Drawable; private pos = new Float64Array(MAX * 3); private vel = new Float64Array(MAX * 3); private age = new Float32Array(MAX).fill(9); private life = new Float32Array(MAX).fill(1); private size = new Float32Array(MAX); private dim = new Float32Array(MAX); private seed = new Float32Array(MAX); private next = 0; private n = 0; private out = new Float32Array(MAX * 8);
  constructor(gl: GL, r: Renderer) {
    const prog = new Program(gl, VS, FS(r.litGlsl), 'folk dust'), vao = gl.createVertexArray()!, buf = gl.createBuffer()!; gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf); for (let i = 0; i < 2; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(i, 1); } gl.bindVertexArray(null);
    this.drawable = { name: 'folk dust', transparent: (f, vp) => {
      if (!this.n) return; const p = prog.use(), right = norm(cross(f.cam.fwd, f.cam.up)); r.bindLit(p, f); p.m4('uVP', vp).v3('uRight', right).v3('uUpv', norm(cross(right, f.cam.fwd))); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, this.out, gl.STREAM_DRAW, 0, this.n * 8); gl.disable(gl.CULL_FACE); gl.bindVertexArray(vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n); gl.bindVertexArray(null);
    } };
  }
  /** One puff; size in metres when it is born, dim = how thick. */
  puff(at: Vec3, vel: Vec3, size: number, dim: number, life = 1.1): void {
    const i = this.next, j = i * 3; this.next = (i + 1) % MAX; for (let k = 0; k < 3; k++) { this.pos[j + k] = at[k]; this.vel[j + k] = vel[k]; } this.age[i] = 0; this.life[i] = life * (0.8 + 0.4 * Math.random()); this.size[i] = size; this.dim[i] = dim; this.seed[i] = Math.random();
  }
  /** A body comes down: a low ring of dust. */
  thud(at: Vec3, up: Vec3, force: number): void {
    const n = Math.min(7, 2 + Math.floor(force * 0.7)), x = norm(cross(up, Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), z = cross(up, x), a0 = Math.random() * 6.28;
    for (let i = 0; i < n; i++) { const a = a0 + (i / n) * 6.283, d = add(mul(x, Math.cos(a)), mul(z, Math.sin(a))); this.puff(add(at, add(mul(d, 0.2), mul(up, 0.1))), add(mul(d, 0.9 + 0.12 * force), mul(up, 0.35 + 0.05 * force)), 0.24 + 0.025 * force, Math.min(0.6, 0.25 + 0.05 * force), 1.5); }
  }
  update(f: Frame): void {
    this.n = 0; const e = f.cam.pos, dt = f.dt, slow = Math.exp(-2.6 * dt);
    for (let i = 0; i < MAX; i++) {
      if (this.age[i] >= this.life[i]) continue; const j = i * 3, k = (this.age[i] += dt) / this.life[i]; if (k >= 1) continue;
      for (let c = 0; c < 3; c++) { this.vel[j + c] *= slow; this.pos[j + c] += this.vel[j + c] * dt; }
      if (Math.abs(this.pos[j] - e[0]) + Math.abs(this.pos[j + 1] - e[1]) + Math.abs(this.pos[j + 2] - e[2]) > 160) continue; const o = this.n * 8, at = mad([this.pos[j], this.pos[j + 1], this.pos[j + 2]], norm([this.pos[j], this.pos[j + 1], this.pos[j + 2]]), this.size[i] * 0.45);
      this.out[o] = at[0]; this.out[o + 1] = at[1]; this.out[o + 2] = at[2]; this.out[o + 3] = this.size[i] * (0.7 + 2.1 * Math.sqrt(k)); this.out[o + 4] = this.age[i]; this.out[o + 5] = this.seed[i]; this.out[o + 6] = this.dim[i] * Math.min(1, k * 9) * (1 - k) ** 1.6; this.out[o + 7] = 0; this.n++;
    }
  }
}
