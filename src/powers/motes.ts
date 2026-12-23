/**
 * The small stuff that streams into the hole: clods, turf, leaves, gravel, or the sea in drops. Nobody keeps track of it - where a bit is
 * follows from its number and the clock, so thousands cost next to nothing. After the burst the same bits rain back.
 */
import { type Frame, R, type Renderer } from '../contracts';
import { Shader } from '../flora/kit';
import type { GL } from '../gl/gl';
import type { Mat4, Vec3 } from '../math';

export interface MoteState {
  pos: Vec3; dir: Vec3; // the hole, and the spot below it
  age: number; end: number; // nothing new leaves the ground after `end`
  radius: number; // of the shadow, now
  spread: number; // m on the ground they come from
  wet: number; // 0 land .. 1 sea
  blown: number; // s since the burst, < 0 before
  seed: number; size: number; count: number;
}

export class Motes {
  readonly p: Shader;
  private readonly none: WebGLVertexArrayObject;
  constructor(private readonly gl: GL, private readonly r: Renderer) {
    this.none = gl.createVertexArray()!;
    this.p = new Shader(gl, `#version 300 es
precision highp float; precision highp int; precision highp samplerCube;
uniform mat4 uVP; uniform samplerCube uSurfT, uLifeT; uniform vec3 uC, uDir, uEye; uniform float uAge, uEnd, uRad, uSpread, uWet, uBlown, uSeed, uSize, uPix;
out vec3 vP, vN, vC; out vec2 vQ; out float vGlow;
uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 h3(uint a, uint b, uint c) { return vec3(pcg(uvec3(a, b, c)) >> 8u) / 16777216.0; }
vec3 T, B; float dist0(vec3 p) { return distance(p, uEye); }
/** The way up: lazily off the ground, then faster and faster, winding round the axis. */
vec3 path(vec3 S, float t, float a0) {
  float u = t * t * (0.30 + 0.70 * t), up = dot(S, uDir), k = 1.0 - u; vec3 h = S - uDir * up; float a = a0 * u + 3.4 * u * u / (1.12 - u), c = cos(a), s = sin(a);
  h = (h * c + cross(uDir, h) * s) * pow(k, 1.35); return uC + h + uDir * up * k;
}
void main() {
  uint id = uint(gl_InstanceID); vec3 h = h3(id, 7u, uint(uSeed * 97.0)), g, k; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vP = vN = vC = vec3(0.0); vQ = vec2(0.0); vGlow = 0.0;
  T = normalize(cross(abs(uDir.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0), uDir)); B = cross(uDir, T); vec3 p, v; float sz = uSize, fade = 1.0;
  if (uBlown < 0.0) {
    float cyc = mix(2.3, 4.4, h.x), at = uAge / cyc + h.y - 1.0, n = floor(at), t = at - n, born = (n + 1.0 - h.y) * cyc; if (n < 0.0 || born > uEnd) return;
    g = h3(id, 11u + uint(n), 3u); k = h3(id, 29u + uint(n), 5u); float rho = uSpread * sqrt(g.x) * smoothstep(0.0, 2.2, born + 0.6), a = g.y * 6.2831853;
    vec3 d = normalize(uDir + (T * cos(a) + B * sin(a)) * rho / ${R}.0); vec4 f = textureLod(uSurfT, d, 0.0); if (mix(step(0.3, f.g), step(f.g, 0.3), uWet) > 0.5) return;
    vec3 S = d * (${R}.0 + f.r + max(f.g, 0.0)) - uC; float a0 = mix(k.x * 2.0 - 0.6, 1.0 + 0.3 * k.x, uWet); /* water runs side by side */ p = path(S, t, a0); v = (path(S, min(t + 0.01, 0.999), a0) - p) / (0.01 * cyc); float dist = distance(p, uC);
    if (dist < uRad * 1.05) return; fade = smoothstep(0.0, 0.04, t); vGlow = smoothstep(uRad * 4.2, uRad * 1.4, dist) * (1.0 - 0.7 * uWet);
  } else {
    // Thrown out of the burst, held by the air, home to the ground.
    g = h3(id, 41u, 9u); k = h3(id, 43u, 13u); vec3 o = normalize(g * 2.0 - 1.0 + uDir * 0.25); float sp = mix(18.0, 95.0, k.x * k.x) * uSize, dr = 0.55, e = (1.0 - exp(-dr * uBlown)) / dr;
    p = uC + o * sp * e - uDir * 7.0 * uBlown * uBlown * 0.62; v = o * sp * exp(-dr * uBlown) - uDir * 8.7 * uBlown; vec3 d = normalize(p); vec4 f = textureLod(uSurfT, d, 0.0); if (length(p) < ${R}.0 + f.r + max(f.g, 0.0)) return;
    vGlow = 0.9 * exp(-uBlown * 1.3) * k.z; fade = smoothstep(12.0, 9.0, uBlown);
  }
  float kind = k.y, w = sz * (kind < 0.12 ? 0.20 : 0.075) * (0.45 + 1.1 * g.z) * fade, px = distance(p, uEye) * uPix; vec3 view = normalize(p - uEye), al = v - view * dot(v, view); float l = length(al);
  w *= smoothstep(1.5, 9.0, dist0(p)); float len = max(w, min(l * 0.018, w * 7.0)); if (uWet > 0.5) { w *= uBlown < 0.0 ? 0.42 : 0.30; len = max(w, uBlown < 0.0 ? min(l * 0.05, 1.5 * sz) : min(l * 0.012, 0.34 * sz)); } w = max(w, px * 0.6); len = max(len, w);
  vec3 y = l > 1e-3 ? al / l : T, x = normalize(cross(y, view)); float spin = uWet > 0.5 ? 1.0 : 0.35 + 0.65 * abs(sin(uAge * mix(3.0, 11.0, h.z) + h.x * 40.0));
  vQ = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vP = p + x * vQ.x * w * spin + y * vQ.y * len; vN = normalize(uWet > 0.5 ? uDir * 0.8 - view * 0.5 + (h - 0.5) * 0.5 : h * 2.0 - 1.0 - view * 0.9);
  vC = kind < 0.45 ? mix(vec3(0.10, 0.066, 0.04), vec3(0.20, 0.14, 0.09), g.y) : kind < 0.72 ? mix(vec3(0.06, 0.12, 0.025), vec3(0.17, 0.21, 0.05), g.y) : kind < 0.84 ? vec3(0.42, 0.22, 0.05) : vec3(0.24, 0.225, 0.205) * (0.6 + 0.7 * g.y);
  if (uWet > 0.5) vC = vec3(0.30, 0.46, 0.52) * (0.6 + 0.8 * g.y);
  gl_Position = uVP * vec4(vP, 1.0);
}`, `#version 300 es
precision highp float; precision highp int; ${r.litGlsl}
in vec3 vP, vN, vC; in vec2 vQ; in float vGlow; uniform float uWet; out vec4 o;
void main() {
  float an = atan(vQ.y, vQ.x), k = fract(dot(vN, vec3(17.3, 5.1, 9.7))) * 6.2831853; if (length(vQ) > (uWet > 0.5 ? 1.0 : 0.74 + 0.17 * sin(an * 2.0 + k) + 0.14 * sin(an * 5.0 + k * 3.0))) discard;
  vec3 c = litSurface(vP, normalize(vN), vC, 1.0, 0.3 + 0.5 * uWet, 1.0) * mix(0.62, 0.9, uWet); float g = vGlow;
  c = mix(c, c * 0.5, g) + (vec3(1.0, 0.27, 0.05) * g + vec3(1.0, 0.70, 0.40) * g * g * g * g) * 2.6 * g; o = vec4(applyAir(c, vP), 0.0);
}`, 'motes');
  }

  opaque(f: Frame, vp: Mat4, s: MoteState): void {
    const gl = this.gl, p = this.p.use(), cube = gl.TEXTURE_CUBE_MAP; this.r.bindLit(p, f);
    p.m4('uVP', vp).tex('uSurfT', 0, f.sim.state.surf, cube).tex('uLifeT', 1, f.sim.state.life, cube).v3('uC', s.pos).v3('uDir', s.dir).v3('uEye', f.cam.pos);
    p.f('uAge', s.age).f('uEnd', s.end).f('uRad', s.radius).f('uSpread', s.spread).f('uWet', s.wet).f('uBlown', s.blown).f('uSeed', s.seed).f('uSize', s.size).f('uPix', (2 * Math.tan(f.cam.fovY / 2)) / f.height);
    gl.disable(gl.CULL_FACE); gl.bindVertexArray(this.none); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, s.count); gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
  }
}
