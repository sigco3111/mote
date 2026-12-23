/** Flames of the village fires and torches: camera-facing sheets with licking tongues, and the light they throw on faces and walls. */
import { type Drawable, type Frame, R, type Renderer } from '../contracts';
import { type GL, Program } from '../gl/gl';
import { cross, len, mad, mul, norm, sub, tangent, type Vec3 } from '../math';
import { type Actor, type Figures, LOOK, WIDE } from './figures';
import type { Town } from './town';

const VS = `#version 300 es
precision highp float; layout(location=0) in vec4 iA; layout(location=1) in vec4 iB; uniform mat4 uVP; uniform vec3 uEye; out vec2 vUv; out vec4 vI; out vec3 vP;
void main() { vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1); vUv = q; vI = iB; vec3 up = normalize(iA.xyz), s = normalize(cross(up, uEye - iA.xyz)); vP = iA.xyz + s * (q.x - 0.5) * iA.w * 1.3 + up * (q.y - 0.04) * iA.w * 2.2; gl_Position = uVP * vec4(vP, 1.0); }`;
const FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int; ${lit}
in vec2 vUv; in vec4 vI; in vec3 vP; out vec4 o;
float h(vec2 p) { uvec2 b = floatBitsToUint(p + 0.0); uint x = b.x ^ (b.y * 2654435769u + 0x7f4a7c15u); x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return float(x >> 8u) / 16777216.0; }
float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + 1.0), f.x), f.y); }
float fbm(vec2 p) { return 0.52 * n(p) + 0.29 * n(p * 2.1 + 3.0) + 0.19 * n(p * 4.3 + 7.0); }
void main() {
  // vI: seed, power, 1 = torch. Tongues of different height side by side, torn by rising noise; the heat decides the colour.
  float t = uTime, sd = vI.x * 31.0, y = vUv.y / 0.62, x = (vUv.x - 0.5) * 2.0, heat = 0.0; vec3 c = vec3(0.0); float a = 0.0;
  if (y < 1.15 && abs(x) < 0.95) {
    vec2 w = vec2(fbm(vec2(x * 1.4 + sd, y * 1.7 - t * 1.9)), fbm(vec2(x * 1.9 - sd, y * 2.3 - t * 2.3 + 7.0))) - 0.5; float X = x + w.x * (0.12 + 1.15 * y) * 0.62, Y = y + w.y * 0.20;
    for (int i = 0; i < 4; i++) { float k = float(i), p = (k - 1.5) * 0.21 * (1.0 - 0.75 * vI.z), tall = (0.52 + 0.46 * n(vec2(t * (1.7 + 0.35 * k), k * 7.1 + sd))) * (1.0 - 0.22 * abs(k - 1.5)), l = Y / tall; heat = max(heat, (1.0 - l) * 1.05 - abs(X - p * (1.0 - 0.55 * l)) / (0.26 + 0.05 * sin(k * 9.0)) * (0.62 + 0.75 * l)); }
    heat *= smoothstep(-0.02, 0.16, y); heat -= 0.34 * smoothstep(0.42, 0.66, fbm(vec2(X * 3.6 + sd, y * 3.1 - t * 3.1))) * smoothstep(0.05, 0.5, y);
    a = smoothstep(0.015, 0.20, heat); c = mix(vec3(0.95, 0.10, 0.008) * 0.85, vec3(1.0, 0.33, 0.04) * 2.1, smoothstep(0.05, 0.36, heat)); c = mix(c, vec3(1.0, 0.60, 0.17) * 3.7, smoothstep(0.30, 0.74, heat)); c *= 0.82 + 0.36 * n(vec2(X * 5.0, y * 4.0 - t * 4.0));
  }
  for (int i = 0; i < 9; i++) { float k = float(i) + sd, e = h(vec2(k, 1.7)), q = fract(t * (0.30 + 0.32 * e) + h(vec2(k, 3.1))); vec2 at = vec2((h(vec2(k, 5.3 + floor(t * (0.30 + 0.32 * e) + h(vec2(k, 3.1))))) - 0.5) * (0.30 + 0.75 * q) + 0.10 * sin(t * 3.0 + k * 5.0) * q, 0.12 + 0.86 * q), d = (vUv - at) * vec2(1.3, 2.2); float s = smoothstep(0.012, 0.003, length(d * vec2(1.0, 0.5))) * (1.0 - q) * (1.0 - vI.z * 0.6); c = mix(c, vec3(1.0, 0.42, 0.09) * 6.0, s); a = max(a, s); }
  a *= vI.y; if (a < 0.004) discard; o = vec4(applyAir(c * a, vP), a * 0.42);
}`;

export class Fires {
  readonly drawable: Drawable; private data = new Float32Array(8 * 40); private n = 0; private vao: WebGLVertexArrayObject; private buf: WebGLBuffer; private prog: Program; private spots: Array<{ town: Town; me: Actor; heat: number; seed: number }> = [];
  constructor(gl: GL, private r: Renderer, private figs: Figures) {
    this.prog = new Program(gl, VS, FS(r.litGlsl), 'village fires'); this.vao = gl.createVertexArray()!; this.buf = gl.createBuffer()!; gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    for (let i = 0; i < 2; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(i, 1); } gl.bindVertexArray(null);
    this.drawable = { name: 'village fires', transparent: (f, m) => { if (!this.n) return; const p = this.prog.use(); this.r.bindLit(p, f); p.m4('uVP', m).v3('uEye', f.cam.pos); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.STREAM_DRAW, 0, this.n * 8); gl.disable(gl.CULL_FACE); gl.bindVertexArray(this.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n); gl.bindVertexArray(null); } };
  }
  settle(towns: Town[], row: number): void { towns.forEach((town, i) => { const me: Actor = { row: row + i, kind: 5, x: 0, y: 0, z: 0, r: 1.5, on: true }; this.figs.all.push(me); this.spots.push({ town, me, heat: 0, seed: (i * 0.37) % 1 }); }); }
  /** One flame, this frame. */
  add(at: Vec3, size: number, seed: number, power: number): void { if (this.n < 40) { this.data.set([at[0], at[1], at[2], size, seed, power, size < 0.6 ? 1 : 0, 0], this.n * 8); this.n++; } }
  begin(): void { this.n = 0; }
  update(f: Frame): void {
    for (const s of this.spots) {
      const t = s.town, near = t.far < 420, lit = !t.hearth && (t.asleep > 0.25 || t.houses.filter((h) => h.stand > 0.5).length < t.houses.length * 0.6) ? 1 : 0; s.heat += (lit - s.heat) * (1 - Math.exp(-0.7 * f.dt)); s.me.on = !t.hearth; if (!near || t.hearth) continue; const g = f.sim.ground(t.fire), up = t.fire; if (g.water > 0.25) s.heat = 0;
      const at = mul(up, R + g.h), z = norm(tangent(t.tz, g.normal)), x = cross(g.normal, z), D = this.figs.data, o = s.me.row * WIDE * 4; s.me.x = at[0]; s.me.y = at[1]; s.me.z = at[2]; for (let r = 0; r < 3; r++) D.set([x[r], g.normal[r], z[r], at[r]], o + r * 4); const fl = 0.86 + 0.1 * Math.sin(f.time * 11 + s.seed * 40) + 0.08 * Math.sin(f.time * 23.7 + s.seed * 9); D[o + LOOK * 4 + 27] = s.heat * fl; D[o + LOOK * 4 + 24] = s.seed; this.figs.touch(s.me.row);
      if (s.heat > 0.02) { this.add(mad(at, up, 0.06), 1.05 * (0.4 + 0.6 * s.heat), s.seed, s.heat); if (len(sub(at, f.cam.pos)) < 130) f.lights.push({ pos: mad(at, up, 1.05 + 0.1 * Math.sin(f.time * 7)), color: mul([1.0, 0.5, 0.2], 3.0 * s.heat * fl), radius: 15 }); }
    }
  }
}
