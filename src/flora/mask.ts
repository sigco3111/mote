/** Where people have cleared the ground: a cubemap painted once from the village layout. r = bare (paths, floors), g = no trees or rocks, b = short lawn,
 * a = crop rows (about 0.5 = greens, 1 = grain). */
import { R } from '../contracts';
import type { GL } from '../gl/gl';
import type { Vec3 } from '../math';
import { GRID_GLSL, Shader, Stream } from './kit';
import { FACE_AXES } from './patches';

export interface Clearing { dir: Vec3; r: number; bare: number; wild: number; lawn: number; /** A field: half size east-west and north-south, m; crop value. */ field?: [number, number, number] }

export class Mask {
  readonly tex: WebGLTexture;
  private size = 512; private prog: Shader;
  constructor(private gl: GL) {
    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.tex); gl.texStorage2D(gl.TEXTURE_CUBE_MAP, 1, gl.RGBA8, this.size, this.size);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_CUBE_MAP, p, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    this.prog = new Shader(gl, `#version 300 es
precision highp float; precision highp int; layout(location=0) in vec4 a; layout(location=1) in vec4 b; layout(location=2) in vec4 c; uniform vec3 uM, uS, uT; out vec2 q; out vec3 vK; flat out vec3 vF; ${GRID_GLSL}
void main() { vec3 t, u; basis(a.xyz, t, u); q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vec2 k = vec2(a.w); vF = c.xyz; if (c.z > 0.0) { t = normalize(cross(vec3(0.0, 1.0, 0.0), a.xyz)); u = cross(a.xyz, t); k = c.xy + a.w; q *= k / c.xy; k = c.xy; } vec3 p = a.xyz + t * q.x * k.x + u * q.y * k.y; vK = b.xyz; gl_Position = vec4(dot(p, uS), dot(p, uT), 0.0, dot(p, uM)); }`, `#version 300 es
precision highp float; in vec2 q; in vec3 vK; flat in vec3 vF; out vec4 o; void main() { if (vF.z > 0.0) { vec2 e = (1.0 - abs(q)) * vF.xy * 300.0; float d = min(e.x, e.y); o = vec4(0.0, smoothstep(-3.0, -1.0, d), 0.0, vF.z * step(0.0, d)); return; } float w = smoothstep(1.0, 0.45, length(q)); o = vec4(vK * w, 0.0); }`, 'flora.mask');
  }
  /** Soft discs, brightest wins. */
  paint(list: Clearing[]): void {
    const gl = this.gl, s = new Stream(gl), vao = gl.createVertexArray(), fb = gl.createFramebuffer(), d = new Float32Array(list.length * 12);
    list.forEach((c, i) => d.set([c.dir[0], c.dir[1], c.dir[2], c.r / R, c.bare, c.wild, c.lawn, 0, (c.field?.[0] ?? 0) / R, (c.field?.[1] ?? 0) / R, c.field?.[2] ?? 0, 0], i * 12));
    s.set(d, d.length);
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, s.buf);
    for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 48, i * 16); gl.vertexAttribDivisor(i, 1); }
    const p = this.prog.use();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, this.size, this.size); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendEquation(gl.MAX); gl.blendFunc(gl.ONE, gl.ONE); gl.clearColor(0, 0, 0, 0);
    for (let f = 0; f < 6; f++) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, this.tex, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      const [M, S, T] = FACE_AXES[f]; p.v3('uM', M).v3('uS', S).v3('uT', T);
      if (list.length) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, list.length);
    }
    gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND); gl.clearColor(0, 0, 0, 0); gl.bindVertexArray(null); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteVertexArray(vao); gl.deleteBuffer(s.buf);
  }
}
