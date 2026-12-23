/** Where a tree was torn out: a dark hollow with thrown-up earth around it and a few broken roots. Rain and grass close it within a minute. */
import { type Drawable, type Frame, R, type Renderer } from '../contracts';
import { whenReady, type GL } from '../gl/gl';
import { dot, mul, norm, type Mat4, type Vec3 } from '../math';
import { FIELD_GLSL, type Field } from './field';
import { frustum, Mesh, MESH_IN, MeshBuilder, rng, seen, Shader, Stream } from './kit';

const LIFE = 60, MAX = 320;

const VS = `#version 300 es
precision highp float; precision highp int; ${MESH_IN} layout(location=5) in vec4 iA; layout(location=6) in vec4 iB; uniform mat4 uVP; out vec3 vP, vN; out vec4 vA;
${FIELD_GLSL}
void main() { // iA = direction, size; iB = turn, age 0..1
  vec3 up = iA.xyz, T, B; basis(up, T, B); float c = cos(iB.x), s = sin(iB.x), z = iA.w * smoothstep(1.0, 0.7, iB.y); vec3 X = T * c + B * s, Z = cross(X, up), o = aPos * z, d = normalize(up * PR + X * o.x + Z * o.z);
  vec4 g; vec3 n = surfNormal(d, 0.8, g); vP = d * (PR + g.r + 0.02 + o.y); vN = normalize(X * aNrm.x + n * aNrm.y + Z * aNrm.z); vA = vec4(aA.xyz, iB.x); gl_Position = uVP * vec4(vP, 1.0); if (g.g > 0.15 || g.b > 0.3) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
}`;
const FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int; ${lit}
in vec3 vP, vN; in vec4 vA; uniform highp sampler3D uNoise; out vec4 o;
void main() {
  vec4 a = texture(uNoise, vP * 0.9), b = texture(uNoise, vP * 3.7); if (vA.y > 0.5 && vA.y - 0.5 > 0.18 + 0.4 * a.g) discard; // ragged outer edge
  vec3 n = normalize(normalize(vN) + (b.rgb - 0.5) * 1.5), c = vA.z > 0.5 ? vec3(0.13, 0.085, 0.05) : mix(vec3(0.05, 0.034, 0.022), vec3(0.15, 0.1, 0.062), smoothstep(0.3, 0.7, a.r * 0.5 + b.g * 0.5)); c = mix(c, vec3(0.03), texture(uLife, normalize(vP)).a * 0.7);
  o = vec4(applyAir(litSurface(vP, n, c * (0.35 + 0.65 * vA.x), 0.96, 0.0, vA.x), vP), 1.0);
}`;

export class Pits implements Drawable {
  name = 'pits';
  private list: Array<{ d: Vec3; size: number; turn: number; born: number; fast?: boolean }> = []; private prog: Shader; private mesh: Mesh | null = null; private stream: Stream; private data = new Float32Array(MAX * 8); private planes = new Float32Array(24); private clock = 0;
  constructor(gl: GL, private r: Renderer, private field: Field) {
    this.prog = new Shader(gl, VS, FS(r.litGlsl), 'pits'); this.stream = new Stream(gl); this.gl = gl;
    whenReady(() => {
      const m = new MeshBuilder(), q = rng(4711), S = 22, rings: Array<[number, number, number, number, number]> = [[0, 0.0, 1, 0.12, 0], [0.45, 0.01, 1, 0.16, -0.8], [0.72, 0.09, 1, 0.4, -1.1], [0.95, 0.2, 1, 1, 0], [1.25, 0.1, 1, 0.95, 0.9], [1.75, -0.03, 1, 0.9, 0.3]]; // radius, height, -, light, slope of the normal
      const wob = Array.from({ length: S }, () => 0.8 + 0.45 * q()), hi = Array.from({ length: S }, () => 0.55 + 0.9 * q());
      rings.forEach(([rad, h, , ao, tilt], j) => { for (let k = 0; k < S; k++) { const a = (k / S) * 6.2832, w = rad * (j > 1 ? wob[k] : 1), n = norm([Math.cos(a) * tilt, 1, Math.sin(a) * tilt]); m.A = [ao, j > 3 ? 0.5 + (j - 3) * 0.3 : 0, 0, 0]; m.vert([Math.cos(a) * w, h * (j > 1 && j < 5 ? hi[k] : 1), Math.sin(a) * w], n, 0, 0); } });
      for (let j = 0; j < rings.length - 1; j++) for (let k = 0; k < S; k++) { const a = j * S + k, b = j * S + ((k + 1) % S); m.quad(b, a, a + S, b + S); }
      for (let i = 0; i < 9; i++) { // broken roots
        const a = i * 0.7 + q(), L = 0.45 + 0.5 * q(), base = m.count; m.A = [0.9, 0, 1, 0];
        for (let j = 0; j <= 4; j++) { const t = j / 4, rr = 0.5 + L * t, y = 0.03 + Math.sin(t * 2.2) * (0.2 + 0.25 * q()), b = a + Math.sin(t * 3 + i) * 0.25, w = 0.035 * (1 - t) + 0.004; for (let k = 0; k < 4; k++) { const e = (k / 4) * 6.2832 + 0.78, side: Vec3 = [-Math.sin(b), 0, Math.cos(b)], n: Vec3 = [side[0] * Math.cos(e), Math.sin(e), side[2] * Math.cos(e)]; m.vert([Math.cos(b) * rr + n[0] * w, y + n[1] * w, Math.sin(b) * rr + n[2] * w], n, 0, 0); } }
        for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) { const v = base + j * 4 + k, u = base + j * 4 + ((k + 1) % 4); m.quad(v, u, u + 4, v + 4); }
      }
      this.mesh = new Mesh(gl, m);
    });
  }
  private gl: GL;
  add(trees: Array<{ pos: Vec3; size: number }>): void { for (const t of trees) { if (this.list.length >= MAX) this.list.shift(); this.list.push({ d: norm(t.pos), size: 0.45 + 0.09 * Math.min(12, t.size), turn: Math.random() * 6.28, born: this.clock }); } }
  /** Time turns back within `radius` m: the hollows close in a second or two. */
  mend(dir: Vec3, radius: number): void { const d = norm(dir), c = Math.cos(Math.min(3, radius / R)); for (const q of this.list) if (dot(q.d, d) > c) q.fast = true; }
  update(f: Frame): void { this.clock = f.time; let old = false; for (const q of this.list) { if (q.fast) q.born -= f.dt * 34; old ||= f.time - q.born > LIFE; } if (old) this.list = this.list.filter((q) => f.time - q.born <= LIFE); }
  opaque(f: Frame, vp: Mat4): void {
    if (!this.list.length || !this.mesh) return;
    const gl = this.gl, d = this.data, eye = f.cam.pos; frustum(f.viewProj, this.planes); let n = 0;
    for (const q of this.list) { const h = R + f.sim.ground(q.d).h, p = mul(q.d, h); if (dot(p, p) - 2 * dot(p, eye) + dot(eye, eye) > 130 * 130 || !seen(this.planes, p[0], p[1], p[2], 3)) continue; d.set([...q.d, q.size, q.turn, (f.time - q.born) / LIFE, 0, 0], n++ * 8); }
    if (!n) return;
    const p = this.prog.use(); this.r.bindLit(p, f); this.field.bind(p, f); p.m4('uVP', vp); this.stream.set(d, n * 8); gl.disable(gl.CULL_FACE); this.mesh.instance(this.stream, [4, 4]).draw(n); gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
  }
}
