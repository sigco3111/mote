/** Contact shade: horizon search in the depth buffer at half resolution, smoothed along surfaces, multiplied into the opaque scene. */
import type { Frame } from '../contracts';
import { Fullscreen, FULLSCREEN_VS, type GL } from '../gl/gl';
import { Prog, Rt } from './glx';
import type { View } from './view';

const Z = 'float lin(float d) { return d >= 1.0 ? 1e5 : 2.0 * uZ.x * uZ.y / (uZ.y + uZ.x - (2.0 * d - 1.0) * (uZ.y - uZ.x)); }';

export class Occlusion {
  private raw: Rt; private soft: Rt; private p: Prog; private pBlur: Prog; private pOut: Prog;
  constructor(private gl: GL, private tri: Fullscreen) {
    this.raw = new Rt(gl, gl.RG16F, 'nearest'); this.soft = new Rt(gl, gl.RG16F, 'nearest');
    const head = '#version 300 es\nprecision highp float; in vec2 vUv; out vec4 o; uniform vec2 uZ;';
    this.p = new Prog(gl, FULLSCREEN_VS, `${head} uniform sampler2D uD; uniform vec4 uScr; uniform vec2 uTan; uniform float uSeed, uRad, uFade; ${Z}
vec3 pos(ivec2 p) { p = clamp(p, ivec2(0), ivec2(uScr.xy) - 1); float z = lin(texelFetch(uD, p, 0).r); return vec3(((vec2(p) + 0.5) * uScr.zw * 2.0 - 1.0) * uTan * z, z); }
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy) * 2; vec3 P = pos(c); o = vec4(1.0, P.z, 0.0, 1.0); if (P.z > uFade) return;
  vec3 r = pos(c + ivec2(1, 0)) - P, l = P - pos(c - ivec2(1, 0)), u = pos(c + ivec2(0, 1)) - P, d = P - pos(c - ivec2(0, 1)); vec3 ax = abs(r.z) < abs(l.z) ? r : l, ay = abs(u.z) < abs(d.z) ? u : d, n = normalize(cross(ay, ax)); if (n.z > 0.0) n = -n;
  float rad = min(uRad * uScr.y * 0.5 / (uTan.y * P.z), 90.0), world = rad * uTan.y * P.z * 2.0 / uScr.y; if (rad < 2.0) return;
  float ns = fract(52.9829189 * fract(dot(gl_FragCoord.xy + uSeed, vec2(0.06711056, 0.00583715)))), n2 = fract(ns * 17.31 + 0.37), occ = 0.0;
  for (int i = 0; i < 4; i++) {
    float a = (float(i) + ns) * 1.5707963; vec2 dir = vec2(cos(a), sin(a)); float h = 0.0;
    for (int k = 0; k < 5; k++) { float s = (float(k) + n2 + 0.15) / 5.0; vec3 v = pos(c + ivec2(dir * (rad * s * s + 1.5))) - P; float q = length(v), t = max(dot(v, n) / max(q, 1e-4) - 0.07, 0.0) * clamp(1.0 - q / (world * 1.25), 0.0, 1.0); h = max(h, t); }
    occ += h;
  }
  o.r = mix(clamp(1.0 - occ * 0.25 * 1.55, 0.0, 1.0), 1.0, smoothstep(uFade * 0.5, uFade, P.z));
}`, 'ao');
    this.pBlur = new Prog(gl, FULLSCREEN_VS, `${head} uniform sampler2D uT; uniform vec4 uScr;
void main() { ivec2 c = ivec2(gl_FragCoord.xy), hi = ivec2(uScr.xy) - 1; vec2 m = texelFetch(uT, c, 0).rg; float s = 0.0, w = 0.0;
  for (int y = -2; y <= 1; y++) for (int x = -2; x <= 1; x++) { vec2 v = texelFetch(uT, clamp(c + ivec2(x, y), ivec2(0), hi), 0).rg; float k = exp(-abs(v.y - m.y) / (0.02 + m.y * 0.03)); s += v.x * k; w += k; } o = vec4(s / max(w, 1e-3), m.y, 0.0, 1.0); }`, 'ao.blur');
    this.pOut = new Prog(gl, FULLSCREEN_VS, `${head} uniform sampler2D uT, uD; uniform vec4 uScr; ${Z}
void main() { float z = lin(texelFetch(uD, ivec2(gl_FragCoord.xy), 0).r); vec2 p = gl_FragCoord.xy * 0.5 - 0.5, f = fract(p); ivec2 b = ivec2(floor(p)), hi = ivec2(uScr.xy) - 1; float s = 0.0, w = 0.0;
  for (int i = 0; i < 4; i++) { ivec2 k = ivec2(i & 1, i >> 1); vec2 v = texelFetch(uT, clamp(b + k, ivec2(0), hi), 0).rg; float e = ((k.x == 1 ? f.x : 1.0 - f.x) * (k.y == 1 ? f.y : 1.0 - f.y) + 1e-3) / (0.01 + abs(v.y - z) / z); s += v.x * e; w += e; }
  float a = s / w; o = vec4(mix(vec3(a), vec3(1.0), vec3(0.30, 0.26, 0.24) * (1.0 - a)), 1.0); }`, 'ao.out');
  }
  /** Multiplies into the framebuffer the caller hands over. */
  render(f: Frame, v: View, depth: WebGLTexture, into: WebGLFramebuffer): void {
    if (v.alt > 160 || f.quality === 'low') return;
    const gl = this.gl, w = f.width >> 1, h = f.height >> 1; this.raw.resize(w, h); this.soft.resize(w, h);
    this.raw.bind(); this.p.use().tex('uD', 0, depth).f('uZ', f.cam.near, f.cam.far).f('uScr', f.width, f.height, 1 / f.width, 1 / f.height).f('uTan', v.tanX, v.tanY).f('uSeed', 5.588238 * (f.index % 32)).f('uRad', 0.9).f('uFade', 70); this.tri.draw();
    this.soft.bind(); this.pBlur.use().tex('uT', 0, this.raw.tex).f('uScr', w, h, 1 / w, 1 / h); this.tri.draw();
    gl.bindFramebuffer(gl.FRAMEBUFFER, into); gl.viewport(0, 0, f.width, f.height); gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ZERO, gl.SRC_COLOR, gl.ZERO, gl.ONE);
    this.pOut.use().tex('uT', 0, this.soft.tex).tex('uD', 1, depth).f('uZ', f.cam.near, f.cam.far).f('uScr', w, h, 1 / w, 1 / h); this.tri.draw(); gl.disable(gl.BLEND);
  }
}
