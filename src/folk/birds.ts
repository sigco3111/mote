/**
 * Birds. Starlings sit unseen in the trees around a village until something frightens them: then the whole crown bursts, and they wheel in a
 * dense, breathing cloud until it is over. Gulls hang about over the pier all day. Every bird steers for itself; the wings beat in the shader.
 */
import { type Drawable, type Frame, isGift, type Omen, R, type Renderer } from '../contracts';
import { frustum, seen } from '../flora/kit';
import { type GL, Program } from '../gl/gl';
import { add, clamp, len, mad, mul, norm, sub, tangent, type Vec3 } from '../math';
import { arc, pullAt } from '../powers/kit';
import { rand, type Town } from './town';

interface Flock { town: Town; gull: boolean; home: Vec3; from: number; n: number; up: number; until: number; heart: Vec3; wind: number; spin: number }
const STRIDE = 12;

const VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 aPos; layout(location=1) in vec4 iA; layout(location=2) in vec4 iB; layout(location=3) in vec4 iC;
uniform mat4 uVP; out vec3 vP, vN; out vec3 vC;
void main() {
  // aPos: x = along the wing (0 body .. 1 tip, signed), y = height, z = along the body, w = part (0 body, 1 wing)
  vec3 f = normalize(iB.xyz), up = normalize(iA.xyz), l = normalize(cross(up, f)), u = cross(f, l); float bank = iC.y; vec3 l2 = l * cos(bank) + u * sin(bank), u2 = u * cos(bank) - l * sin(bank);
  float beat = sin(iB.w), s = abs(aPos.x), a = aPos.w > 0.5 ? iC.x * (beat * 0.95 + 0.12) : 0.0, b = aPos.w > 0.5 ? iC.x * (sin(iB.w - 0.9) * 0.75 - 0.1) * smoothstep(0.42, 0.5, s) : 0.0, i = min(s, 0.46), o = max(0.0, s - 0.46);
  vec2 w = vec2(cos(a) * i + cos(a + b) * o, sin(a) * i + sin(a + b) * o); vec3 q = vec3(sign(aPos.x) * w.x, aPos.y + w.y, aPos.z - 0.16 * o * (1.0 + 0.4 * beat));
  vP = iA.xyz + (l2 * q.x + u2 * q.y + f * q.z) * iA.w; vN = normalize(aPos.w > 0.5 ? u2 * cos(a) - l2 * sign(aPos.x) * sin(a) : normalize(l2 * aPos.x * 4.0 + u2 * aPos.y * 4.0 + f * 0.1)); vC = iC.z > 0.5 ? (aPos.w > 0.5 && s > 0.8 ? vec3(0.05) : vec3(0.62, 0.63, 0.64)) : vec3(0.022, 0.02, 0.026);
  gl_Position = uVP * vec4(vP, 1.0);
}`;
const FS = (lit: string): string => `#version 300 es
precision highp float; ${lit}
in vec3 vP, vN, vC; out vec4 o; void main() { vec3 n = normalize(vN), v = normalize(uCam - vP); if (dot(n, v) < 0.0) n = -n; o = vec4(applyAir(litSurface(vP, n, vC, 0.8, 0.25, 1.0), vP), 0.0); }`;

export class Birds {
  readonly drawable: Drawable; private flocks: Flock[] = []; private p: Float32Array; private v: Float32Array; private seed: Float32Array; private phase: Float32Array; private total = 0; private out: Float32Array; private vao: WebGLVertexArrayObject; private buf: WebGLBuffer; private prog: Program; private tris = 0; private planes = new Float32Array(24); private far = 420;

  constructor(private gl: GL, private r: Renderer, readonly max = 420) {
    this.p = new Float32Array(max * 3); this.v = new Float32Array(max * 3); this.seed = new Float32Array(max); this.phase = new Float32Array(max); this.out = new Float32Array(max * STRIDE);
    this.prog = new Program(gl, VS, FS(r.litGlsl), 'birds'); this.vao = gl.createVertexArray()!; this.buf = gl.createBuffer()!; const m: number[] = [], tri = (...c: number[][]): void => { for (const x of c) m.push(...x); };
    const ring = (z: number, w: number): number[][] => [[w, 0, z, 0], [0, w * 0.9, z, 0], [-w, 0, z, 0], [0, -w * 0.9, z, 0]], rs = [ring(0.42, 0.0), ring(0.33, 0.055), ring(0.12, 0.085), ring(-0.18, 0.06), ring(-0.34, 0.018)];
    for (let i = 0; i < 4; i++) for (let k = 0; k < 4; k++) { const a = rs[i][k], b = rs[i][(k + 1) % 4], c = rs[i + 1][k], d = rs[i + 1][(k + 1) % 4]; tri(a, c, b, b, c, d); }
    tri([0.0, 0.01, -0.3, 0], [0.13, 0.01, -0.56, 0], [-0.13, 0.01, -0.56, 0]); // tail
    for (const s of [1, -1]) for (const [x0, x1, a0, a1, b0, b1] of [[0.03, 0.46, 0.2, -0.13, 0.24, -0.1], [0.46, 0.8, 0.24, -0.1, 0.1, -0.12], [0.8, 1.05, 0.1, -0.12, -0.14, -0.17]]) { const A = [s * x0, 0.02, a0, 1], B = [s * x0, 0.02, a1, 1], C = [s * x1, 0.02, b0, 1], D = [s * x1, 0.02, b1, 1]; tri(A, C, B, B, C, D); }
    this.tris = m.length / 4; gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(m), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(1 + i); gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, STRIDE * 4, i * 16); gl.vertexAttribDivisor(1 + i, 1); } gl.bindVertexArray(null);
    this.drawable = { name: 'birds', opaque: (f, m4) => this.draw(f, m4) };
  }
  settle(towns: Town[], ground: (d: Vec3) => number): void {
    towns.forEach((t) => { for (const gull of [false, true]) { if (gull && !t.pier) continue; const n = gull ? 7 : 30; if (this.total + n > this.max) return; const a = rand(0, 6.283), home = gull ? t.pier!.spots[0].dir : t.at(Math.cos(a) * 24, Math.sin(a) * 24), h = R + ground(home); const f: Flock = { town: t, gull, home: mul(home, h + (gull ? 9 : 5)), from: this.total, n, up: gull ? 1 : 0, until: gull ? 1e9 : 0, heart: mul(home, h + (gull ? 9 : 5)), wind: rand(0, 6), spin: Math.random() < 0.5 ? 1 : -1 }; for (let i = f.from; i < f.from + n; i++) { this.seed[i] = Math.random(); this.phase[i] = rand(0, 6); this.perch(i, f); } this.total += n; this.flocks.push(f); } });
  }
  private perch(i: number, f: Flock): void { const a = rand(0, 6.283), m = (f.gull ? 7 : 11) * Math.sqrt(Math.random()), t = f.town, q = add(f.home, add(mul(t.tx, Math.cos(a) * m), mul(t.tz, Math.sin(a) * m))), u = norm(q), h = mad(q, u, rand(-1.5, 2.5)); this.p.set(h, i * 3); this.v.set([0, 0, 0], i * 3); }

  update(f: Frame): void {
    const dt = Math.min(0.05, f.dt), P = this.p, V = this.v;
    for (const k of this.flocks) {
      if (len(sub(k.home, f.cam.pos)) > this.far) continue; let om: Omen | null = null, w = 0.12;
      for (const o of f.omens) { const d = arc(k.home, o.dir), q = o.power * (isGift(o.kind) ? 0.3 : 1) * clamp((o.reach * 1.2 - d) / (o.reach * 0.6), 0, 1); if (q > w && o.phase !== 'after') { w = q; om = o; } }
      const walk = !k.gull && len(sub(f.player.pos, k.home)) < 13 && len(f.player.vel) > 3; if (om || walk) { if (!k.up) { for (let i = k.from; i < k.from + k.n; i++) this.perch(i, k); k.heart = [...k.home]; } k.up = 1; k.until = Math.max(k.until, f.time + (om ? 16 : 11)); }
      if (!k.up) continue; const u = norm(k.heart), back = !k.gull && f.time > k.until; k.wind += dt * (k.gull ? 0.16 : 0.42) * k.spin;
      // the heart of the cloud drifts round, away from trouble, and rises; the birds chase it
      const t = k.town, away = om ? norm(tangent(sub(u, om.dir), u)) : ([0, 0, 0] as Vec3), rr = k.gull ? 12 : 17, base = add(k.home, mul(away, om && !k.gull ? 34 : 0)), hi = k.gull ? 5 + 3 * Math.sin(k.wind * 1.3) : om ? 20 : 15, goal = back ? k.home : add(base, add(add(mul(t.tx, Math.cos(k.wind) * rr), mul(t.tz, Math.sin(k.wind) * rr)), mul(u, hi + 4 * Math.sin(k.wind * 2.1)))); k.heart = add(k.heart, mul(sub(goal, k.heart), 1 - Math.exp(-1.6 * dt)));
      let left = 0;
      for (let i = k.from; i < k.from + k.n; i++) {
        const j = i * 3, s = this.seed[i], x = k.heart[0] - P[j], y = k.heart[1] - P[j + 1], z = k.heart[2] - P[j + 2], d = Math.hypot(x, y, z) || 1, a = f.time * (0.9 + 0.5 * s) + s * 40, sp = k.gull ? 4.6 : back ? 6 : 10.5;
        // swirl: everyone also circles the heart on a tilted ring that breathes
        const e: Vec3 = [Math.cos(a) * t.tx[0] + Math.sin(a) * t.tz[0], Math.cos(a) * t.tx[1] + Math.sin(a) * t.tz[1], Math.cos(a) * t.tx[2] + Math.sin(a) * t.tz[2]], wide = (k.gull ? 6 : back ? 2 : 5.5 + 2.5 * Math.sin(f.time * 0.8)) * (0.45 + 0.8 * ((s * 7.3) % 1)), lift = Math.sin(a * 1.7 + s * 9) * wide * 0.42;
        let ax = x + e[0] * wide + u[0] * lift, ay = y + e[1] * wide + u[1] * lift, az = z + e[2] * wide + u[2] * lift; const al = Math.hypot(ax, ay, az) || 1, q = sp / al; ax = ax * q - V[j]; ay = ay * q - V[j + 1]; az = az * q - V[j + 2]; const g = k.gull ? 1.3 : 3.4; V[j] += ax * g * dt; V[j + 1] += ay * g * dt; V[j + 2] += az * g * dt;
        if (om && om.pull) { const pl = pullAt(f.omens, [P[j], P[j + 1], P[j + 2]]), m = len(pl); if (m > 1) { const c = Math.min(1, 40 / m) * 0.55 * dt; V[j] += pl[0] * c; V[j + 1] += pl[1] * c; V[j + 2] += pl[2] * c; } }
        P[j] += V[j] * dt; P[j + 1] += V[j + 1] * dt; P[j + 2] += V[j + 2] * dt; const v = Math.hypot(V[j], V[j + 1], V[j + 2]); this.phase[i] += dt * (k.gull ? 5.5 : 19) * (0.85 + 0.3 * s) * (0.7 + 0.05 * v); if (d > 5) left++;
      }
      if (back && left < 3) k.up = 0;
    }
  }
  private draw(f: Frame, vp: Float32Array): void {
    const o = this.out, P = this.p, V = this.v, pl = frustum(f.viewProj, this.planes); let n = 0;
    for (const k of this.flocks) {
      if (!k.up || len(sub(k.home, f.cam.pos)) > this.far) continue;
      for (let i = k.from; i < k.from + k.n; i++) {
        const j = i * 3; if (!seen(pl, P[j], P[j + 1], P[j + 2], 1)) continue; const s = this.seed[i], v = Math.hypot(V[j], V[j + 1], V[j + 2]) || 1, u = norm([P[j], P[j + 1], P[j + 2]]), rise = (V[j] * u[0] + V[j + 1] * u[1] + V[j + 2] * u[2]) / v, glide = k.gull ? clamp(0.35 + 0.65 * Math.sin(f.time * 0.6 + s * 30) + rise, 0.12, 0.8) : clamp(0.75 + rise, 0.35, 1), c = n * STRIDE;
        o[c] = P[j]; o[c + 1] = P[j + 1]; o[c + 2] = P[j + 2]; o[c + 3] = (k.gull ? 0.5 : 0.24) * (0.85 + 0.3 * s); o[c + 4] = V[j] / v; o[c + 5] = V[j + 1] / v; o[c + 6] = V[j + 2] / v; o[c + 7] = this.phase[i]; o[c + 8] = glide; o[c + 9] = 0.45 * Math.sin(f.time * 1.3 + s * 20) + 0.25 * k.spin; o[c + 10] = k.gull ? 1 : 0; o[c + 11] = 0; n++;
      }
    }
    if (!n) return; const gl = this.gl, p = this.prog.use(); this.r.bindLit(p, f); p.m4('uVP', vp); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); gl.bufferData(gl.ARRAY_BUFFER, o, gl.STREAM_DRAW, 0, n * STRIDE); gl.disable(gl.CULL_FACE); gl.bindVertexArray(this.vao); gl.drawArraysInstanced(gl.TRIANGLES, 0, this.tris, n); gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
  }
}
