/**
 * What an impact tears out of the ground and leaves around the crater: slabs of sod with grass still on them, lumps of soil hanging from
 * roots, stones. They lie on the live terrain (the vertex shader puts them there), so they sink and rise with it.
 */
import { type Frame, R, type Renderer } from '../contracts';
import { Program, type GL } from '../gl/gl';
import { mad, norm, rotate, tangent, type Mat4, type Vec3 } from '../math';
import { NOISE_GLSL } from '../sim/noise';
import { icosphere } from './bodies';

const PER = 130, MAX = PER * 6, STRIDE = 12;

export class Rubble {
  private data = new Float32Array(MAX * STRIDE);
  private born = new Float64Array(6).fill(-1);
  private next = 0;
  private inst: WebGLBuffer;
  private vao: WebGLVertexArrayObject;
  private parts: Array<[number, number]>; // how many corners, where they start (bytes): fine, coarse, plain
  private p: Program;
  private pShadow: Program;
  private stale = false;

  constructor(private gl: GL, private r: Renderer) {
    const g = icosphere(3), vb = gl.createBuffer()!, ib = gl.createBuffer()!;
    const coarse = icosphere(2).i, plain = icosphere(1).i, idx = new Uint16Array(g.i.length + coarse.length + plain.length); idx.set(g.i); idx.set(coarse, g.i.length); idx.set(plain, g.i.length + coarse.length); // the same corners, fewer of them: for weak cards
    this.parts = [[g.i.length, 0], [coarse.length, g.i.length * 2], [plain.length, (g.i.length + coarse.length) * 2]]; this.inst = gl.createBuffer()!; this.vao = gl.createVertexArray()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst); gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, g.v, gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst);
    for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i + 1); gl.vertexAttribPointer(i + 1, 4, gl.FLOAT, false, STRIDE * 4, i * 16); gl.vertexAttribDivisor(i + 1, 1); }
    gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    // aA: direction, size | aB: up axis of the slab, kind (0 sod, 1 soil, 2 stone) | aC: seed, birth, scorch, yaw
    const vs = `#version 300 es
precision highp float; precision highp int; precision highp samplerCube;
layout(location = 0) in vec3 aP; layout(location = 1) in vec4 aA; layout(location = 2) in vec4 aB; layout(location = 3) in vec4 aC; uniform mat4 uVP; uniform samplerCube uSurf; uniform float uNow; uniform vec3 uEye; out vec3 vP, vO, vUp; flat out vec4 vK; ${NOISE_GLSL}
void main() {
  float age = uNow - aC.y; vec4 f = textureLod(uSurf, aA.xyz, 0.0); vec3 at = aA.xyz * (${R}.0 + f.r);
  if (age < 0.0 || f.g > 0.6 || f.b > 0.55 || distance(at, uEye) > 260.0 * aA.w) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 q = aP; float s = aC.x; q *= 1.0 + 0.34 * gnoise(q * 1.3 + s) + 0.20 * gnoise(q * 3.1 + s) + 0.09 * gnoise(q * 7.3 + s);
  float flat1 = aB.w < 0.5 ? 0.42 : aB.w < 1.5 ? 0.66 : 0.80; q.y *= flat1; if (aB.w < 0.5) q.y = min(q.y, flat1 * (0.50 + 0.10 * gnoise(vec3(q.xz * 2.7, s)))); // sod: the meadow side stays flat
  vO = q; vec3 y = aB.xyz, x = normalize(cross(y, abs(y.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))), z = cross(x, y); float c = cos(aC.w), n = sin(aC.w); vec3 x1 = x * c + z * n, z1 = z * c - x * n;
  float grow = smoothstep(0.0, 0.35, age); vP = at + aA.xyz * aA.w * flat1 * 0.22 + (x1 * q.x + y * q.y + z1 * q.z) * aA.w * grow; vUp = y; vK = vec4(aB.w, s, aC.z, aA.w); gl_Position = uVP * vec4(vP, 1.0);
}`;
    this.p = new Program(gl, vs, `#version 300 es
precision highp float; precision highp int; precision highp samplerCube; ${r.litGlsl}
in vec3 vP, vO, vUp; flat in vec4 vK; out vec4 o; ${NOISE_GLSL}
void main() {
  vec3 n = normalize(cross(dFdx(vP), dFdy(vP))); if (dot(n, uCam - vP) < 0.0) n = -n;
  vec3 q = vO * vK.w * 5.0 + vK.y; float a = gnoise(q), b = gnoise(q * 2.7), c = gnoise(q * 7.1), top = smoothstep(0.55, 0.85, dot(n, vUp)) * step(vK.x, 0.5) * smoothstep(0.10, 0.16, vO.y + 0.03 * b);
  vec3 soil = mix(vec3(0.105, 0.066, 0.038), vec3(0.205, 0.145, 0.092), 0.5 + 0.5 * a) * (0.80 + 0.35 * b + 0.25 * c);
  soil = mix(soil, vec3(0.045, 0.030, 0.019), smoothstep(0.30, 0.52, 1.0 - abs(gnoise(vec3(q.xz * 1.4, q.y * 0.25))) * 3.0) * 0.6); // roots
  vec3 stone = mix(vec3(0.115, 0.105, 0.095), vec3(0.24, 0.22, 0.195), 0.5 + 0.5 * a) * (0.85 + 0.3 * c), turf = mix(vec3(0.060, 0.098, 0.024), vec3(0.165, 0.150, 0.055), 0.5 + 0.5 * a) * (0.65 + 0.7 * smoothstep(-0.4, 0.5, gnoise(vec3(q.xz * 6.0, q.y))));
  vec3 alb = vK.x > 1.5 ? stone : mix(soil, turf, top); alb = mix(alb, vec3(0.030, 0.027, 0.025), clamp(vK.z * (0.75 + 0.5 * b), 0.0, 0.92));
  n = normalize(n + (vec3(a, b, c)) * 0.35); o = vec4(applyAir(litSurface(vP, n, alb, 0.92, 0.0, 0.62 + 0.38 * smoothstep(-0.35, 0.15, vO.y)), vP), 1.0);
}`, 'rubble');
    this.pShadow = new Program(gl, vs, '#version 300 es\nprecision highp float; out vec4 o; void main() { o = vec4(1.0); }', 'rubble shadow');
  }

  /** Strew the surroundings of a new crater. radius = of its rim. */
  strew(dir: Vec3, radius: number, now: number): void {
    const t0 = norm(tangent([0.31, 0.77, 0.55], dir)), base = this.next * PER;
    for (let i = 0; i < PER; i++) {
      const u = i / PER, big = i % 9 === 0, r = radius * (0.86 + 1.9 * u ** 1.7) * (big ? 0.9 : 1), a = Math.random() * 6.2832, d = norm(mad(dir, rotate(t0, dir, a), Math.tan(r / R)));
      const kind = Math.random() < 0.46 ? 0 : Math.random() < 0.62 ? 1 : 2, size = (big ? 0.95 + 0.95 * Math.random() : 0.22 + 0.55 * Math.random() ** 2) * (1.15 - 0.45 * u), tilt = kind === 0 ? 0.55 : 1.4;
      const up = norm(mad(d, norm(tangent([Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5], d)), tilt * Math.random()));
      this.data.set([...d, size, ...up, kind, Math.random() * 60, now + 0.4 + 1.6 * u, Math.max(0, 0.85 - 1.5 * u + 0.5 * (Math.random() - 0.5)), Math.random() * 6.2832], (base + i) * STRIDE);
    }
    this.born[this.next] = now; this.next = (this.next + 1) % 6; this.stale = true;
  }

  /** all = also when nothing lies about (the first draw of a shader takes long: better at the start than at an impact). */
  draw(f: Frame, vp: Mat4, shadow = false, all = false): void {
    let live = all ? 1 : 0;
    for (let i = 0; i < 6; i++) if (this.born[i] >= 0) live = i + 1;
    if (!live) return;
    const gl = this.gl, p = shadow ? this.pShadow : this.p;
    if (this.stale) { gl.bindBuffer(gl.ARRAY_BUFFER, this.inst); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data); gl.bindBuffer(gl.ARRAY_BUFFER, null); this.stale = false; }
    p.use();
    if (shadow) p.tex('uSurf', 0, f.sim.state.surf, gl.TEXTURE_CUBE_MAP); else this.r.bindLit(p, f);
    p.f('uNow', f.time).v3('uEye', f.cam.pos).m4('uVP', vp);
    const [n, from] = this.parts[!f.lean ? 0 : shadow ? 2 : 1];
    gl.bindVertexArray(this.vao); gl.drawElementsInstanced(gl.TRIANGLES, n, gl.UNSIGNED_SHORT, from, live * PER); gl.bindVertexArray(null);
  }
}
