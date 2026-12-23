/**
 * What a black hole does to the picture. Every ray that passes near it is traced through curved space: the land and the clouds behind flow
 * around it, a hair of trapped light rims the shadow, and a disk of glowing matter is seen over and under it at once. It also drinks the
 * daylight: the sky about it goes down to night, with stars that drift along the bent rays.
 */
import type { Frame, Renderer } from '../contracts';
import { Fullscreen, FULLSCREEN_VS, Program, type GL } from '../gl/gl';
import { invert, type Mat4, type Vec3 } from '../math';

/** All lengths in metres, uniform names in the shader follow these. */
export interface LensState {
  pos: Vec3;
  high: number; // m above the ground
  /** Axis of the disk and two axes in its plane. */
  n: Vec3; e1: Vec3; e2: Vec3;
  radius: number; // of the shadow, now
  full: number; // the radius it is growing to: size of the darkness
  dark: number; // 0..1 how much daylight it drinks
  disk: number; // brightness of the disk
  age: number; seed: number;
  /** After the release: radius of the shock, its strength, the flash, 0..1 how far the last light has spread. */
  shock: number; punch: number; flash: number;
}

export class Lens {
  readonly p: Program;
  private readonly tri: Fullscreen;
  private readonly tex: WebGLTexture;
  private readonly fbo: WebGLFramebuffer;
  private w = 0;
  private h = 0;

  constructor(private readonly gl: GL, private readonly r: Renderer, private readonly noise: WebGLTexture) {
    this.tri = new Fullscreen(gl);
    this.tex = gl.createTexture()!;
    this.fbo = gl.createFramebuffer()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    this.p = new Program(gl, FULLSCREEN_VS, `#version 300 es
precision highp float; precision highp int; precision highp sampler3D;
in vec2 vUv; out vec4 o;
uniform sampler2D uScene, uZ; uniform sampler3D uNoise; uniform mat4 uInv, uVP;
uniform vec3 uCam, uC, uN, uE1, uE2; uniform float uHigh, uRad, uFull, uDark, uDisk, uAge, uSeed, uPix, uSteps; uniform vec3 uBlow; // shock radius, strength, flash
const float RI = 15.0, RIN = 2.75, ROUT = 10.6; // in horizon radii: reach of the bending, inner and outer edge of the disk
vec3 h33(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
vec3 stars(vec3 d) {
  vec3 c = vec3(0.0);
  for (int k = 0; k < 2; k++) {
    vec3 p = d * (k == 0 ? 46.0 : 110.0), i = floor(p), h = h33(i + float(k) * 17.0), f = p - i - 0.5 - (h - 0.5) * 0.6; float on = step(k == 0 ? 0.90 : 0.86, h.x);
    c += mix(vec3(0.62, 0.72, 1.0), vec3(1.0, 0.82, 0.66), h.y) * on * exp(-dot(f, f) * (k == 0 ? 130.0 : 90.0)) * (k == 0 ? 2.6 : 0.9) * (0.3 + h.z);
  }
  return c;
}
/** Light of the disk where a ray crosses its plane at x (horizon radii), travelling along v. a = how much it hides. */
vec4 disk(vec3 x, vec3 v, float lift) {
  float r = length(x), lr = log(r), k = smoothstep(RIN, RIN + 0.35, r) * smoothstep(ROUT, ROUT * 0.62, r), ang = atan(dot(x, uE2), dot(x, uE1)) / 6.2831853, t = clamp((r - RIN) / (ROUT - RIN), 0.0, 1.0);
  float om = 0.62 * pow(r / RIN, -1.5), web = 0.0, fine = 0.0, broad = 0.0;
  // The gas shears as it orbits: two overlapping phases, so the strands never wind up.
  for (int i = 0; i < 2; i++) {
    float ph = fract(uAge / 5.0 + 0.5 * float(i)), wt = 1.0 - abs(ph * 2.0 - 1.0), a = ang - om * (ph - 0.5) * 5.0 * 0.8 - uAge * 0.045 + float(i) * 0.37 + 0.10 * lr;
    vec4 b = textureLod(uNoise, vec3(a * 2.0, lr * 0.8, uSeed + lift), 0.0), m = textureLod(uNoise, vec3(a * 3.0, lr * 3.2 + b.g * 0.35, uSeed + 0.31 + lift), 0.0), s = textureLod(uNoise, vec3(a * 5.0, lr * 9.5 + m.g * 0.30, uSeed + 0.67), 0.0);
    broad += b.g * wt; web += (1.0 - abs(m.g * 2.0 - 1.0) * 2.4) * wt; fine += (1.0 - abs(s.a * 2.0 - 1.0) * 2.0) * wt;
  }
  float strand = clamp(web * 0.75 + fine * 0.55 - 0.32, 0.0, 1.4), body = clamp((broad - 0.36) * 2.6, 0.0, 1.0);
  float den = k * clamp(mix(0.55 + 0.75 * strand, strand * (0.35 + body), smoothstep(0.12, 0.75, t)), 0.0, 1.3);
  // One side rushes towards the eye and burns brighter.
  float beam = pow(1.0 / (1.0 + 0.38 * pow(RIN / r, 0.5) * dot(normalize(cross(uN, x)), v)), 2.8);
  vec3 c = mix(vec3(1.0, 0.84, 0.66), vec3(1.0, 0.40, 0.10), smoothstep(0.02, 0.30, t)); c = mix(c, vec3(0.86, 0.20, 0.30), smoothstep(0.34, 0.60, t)); c = mix(c, vec3(0.36, 0.13, 0.78), smoothstep(0.56, 0.92, t));
  float e = 6.2 * exp(-3.4 * t) + 0.95 * (1.0 - t);
  return vec4(c * e * (0.10 + 1.45 * strand * strand + 0.28 * body) * beam * k * uDisk, clamp(den * 0.92, 0.0, 0.97) * min(1.0, uDisk * 2.0));
}
float reach(vec2 uv) { float z = textureLod(uZ, uv, 0.0).r; if (z >= 1.0) return 1e5; vec4 b = uInv * vec4(uv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0); return distance(b.xyz / b.w, uCam); }
/** What stands between a place on the ground and the burning disk: every shadow turns to point away from it. 0 = lit .. 1 = in the shade. */
float shade(vec3 P, vec3 L, float most) {
  float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)) + uAge * 7.0));
  for (int i = 0; i < 16; i++) {
    float k = (float(i) + 0.2 + jit) / 16.2, t = most * k * sqrt(k); vec3 Q = P + L * (t + 0.06); vec4 c = uVP * vec4(Q, 1.0); vec2 u = c.xy / c.w * 0.5 + 0.5; if (c.w <= 0.0 || any(greaterThan(abs(u - 0.5), vec2(0.5)))) return 0.0;
    float b = distance(Q, uCam) - reach(u); if (b > 0.05 + 0.02 * t && b < 0.7 + 0.35 * t) return 1.0 - 0.55 * k * k;
  }
  return 0.0;
}
void main() {
  vec4 a = uInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0); vec3 d = normalize(a.xyz / a.w - uCam); vec2 uv = vUv; float far = reach(uv);
  vec3 w = uCam - uC; float tc = -dot(w, d), D = length(w); vec3 q = w + d * tc; float b = length(q);
  // The shock front bends light too: a shell that runs outwards.
  float shell = 0.0;
  if (uBlow.y > 0.0 && tc > 0.0) {
    float wide = 1.4 + 0.035 * uBlow.x; shell = exp(-pow((b - uBlow.x + wide) / wide, 2.0)) * uBlow.y * smoothstep(tc - uBlow.x * 1.2, tc - uBlow.x * 0.2, far);
    vec4 c = uVP * vec4(uCam + d * tc + q / max(b, 1e-3) * shell * (1.2 + 0.05 * uBlow.x), 1.0); if (c.w > 0.0) uv = 1.0 - abs(1.0 - mod(c.xy / c.w * 0.5 + 0.5, 2.0));
  }
  vec4 src = textureLod(uScene, uv, 0.0); vec3 col = src.rgb, glow = vec3(0.0), dir = d; float T = 1.0, trust = src.a; bool gone = false;
  float seen = shell > 0.02 ? reach(uv) : far; // how far away the thing is whose light arrives here, which the bending may have changed
  float rs = uRad / 2.598, bb = b / max(rs, 1e-4), near = smoothstep(D - 1.1 * uRad, D - 0.25 * uRad, far);
  if (uRad > 0.03 && bb < RI && (tc > 0.0 || D < RI * rs) && near > 0.0) {
    float W = smoothstep(RI, 5.5, bb) * near, half_ = sqrt(RI * RI - bb * bb); vec3 x = w / rs, v = d; x += v * max(0.0, tc / rs - half_);
    vec3 L = cross(x, v); float h2 = dot(L, L), y0 = dot(x, uN);
    for (int i = 0; i < 110; i++) { if (float(i) >= uSteps) break;
      float r2 = dot(x, x), r = sqrt(r2); if (r < 1.0) { gone = true; break; } if (r > RI && dot(x, v) > 0.0) break;
      float dt = r * mix(0.065, 0.15, smoothstep(2.0, 7.0, r)) * 110.0 / uSteps; v -= x * (1.5 * h2 / (r2 * r2 * r)) * dt; vec3 nx = x + v * dt; float y1 = dot(nx, uN);
      if (y0 * y1 < 0.0 && T > 0.02) {
        vec3 p = mix(x, nx, y0 / (y0 - y1)); float pr = dot(p, p);
        if (pr > RIN * RIN && pr < ROUT * ROUT && distance(uCam, uC + p * rs) < far + 1.0) { vec4 k = disk(p, normalize(v), 0.0); glow += T * k.rgb; T *= 1.0 - k.a; }
      }
      x = nx; y0 = y1;
    }
    if (!gone) {
      dir = normalize(mix(d, normalize(v), W)); vec3 out_ = uC + mix(w + d * (tc + half_ * rs), x * rs, W); vec4 c = uVP * vec4(out_ + dir * (far > 9e4 ? 500.0 : max(far - tc, 8.0)), 1.0);
      vec2 u = c.xy / c.w * 0.5 + 0.5, e = abs(u - 0.5) * 2.0; float lost = c.w <= 0.0 ? 1.0 : smoothstep(1.0, 1.7, max(e.x, e.y)); u = 1.0 - abs(1.0 - mod(u, 2.0));
      // Nothing that stands in front of the hole may show up behind it.
      float fu = reach(u); for (int i = 1; i < 5 && fu < D - uRad; i++) { u = mix(u, vUv, 0.3); fu = reach(u); }
      col = mix(textureLod(uScene, u, 0.0).rgb, vec3(0.05, 0.04, 0.10), lost); if (near > 0.5) seen = fu;
      col = mix(src.rgb, col * mix(1.0, 0.012 + 0.988 * smoothstep(3.4, 8.0, bb), min(1.0, uDark * 1.2)), near);
    } else col = mix(src.rgb, vec3(0.0), near);
    trust = min(trust, mix(1.0, 0.25, smoothstep(RI, 8.0, bb)));
    // The photon ring: light that went round and round.
    float px = uPix * D / rs, wr = max(0.022, px * 0.8), ring = exp(-pow((bb - 2.635) / wr, 2.0)) * 0.022 / wr * 1.0 + 0.014 * exp(-max(0.0, bb - 2.6) / 0.30) * step(2.6, bb);
    glow += vec3(1.0, 0.86, 0.78) * ring * 34.0 * near * min(1.0, uDisk * 1.5) * T;
  }
  bool sky = seen > 9e4;
  if (!gone) {
    // Daylight drowns in it: an absorbing haze, thickest at the hole, integrated along the ray up to whatever it meets.
    float s = 3.1 * uFull, m = sqrt(s * s + b * b), end = min(seen, 2e4), aloft = 0.0, g = 0.0;
    if (!sky) { // once it has burst, what flies high up there (torn out trees, with cloud before them) stays as dark as the sky it is seen against
      vec3 rel = uCam + d * seen - uC; g = length(rel); aloft = step(1e-4, uBlow.y) * smoothstep(-0.62, -0.25, dot(rel, normalize(uC)) / uHigh) * smoothstep(2.6 * uHigh, 1.5 * uHigh, g); end = mix(end, 2e4, aloft);
    }
    float tau = uDark * 1.25 * s / m * (atan((end - tc) / m) + atan(tc / m)); vec3 ext = vec3(1.05, 1.10, 0.80);
    if (!sky) { tau = mix(tau * 0.36 + uDark * 0.70 * exp(-g * g / (2.0 * 49.0 * uFull * uFull)) * smoothstep(1.2 * uFull, 3.4 * uFull, g), tau, aloft); ext = mix(vec3(0.98, 1.02, 0.90), ext, aloft); }
    vec3 keep = exp(-tau * ext); col = col * keep;
    float size = uFull / 14.0, lit = min(1.0, uRad / (7.0 * size)) * min(1.0, uDisk);
    if (!sky && lit > 0.02) {
      // The disk lights the land; the shadows it throws are only looked for where the picture is not bent.
      vec3 P = uCam + d * seen, L = uC - P; float l = length(L), gain = lit * smoothstep(120.0 * size, 45.0 * size, l) * smoothstep(1.3 * uRad, 2.2 * uRad, l), clean = seen == far && uSteps > 70.0 ? 1.0 - (bb < RI ? smoothstep(0.0, 0.5, near) : 0.0) : 0.0;
      if (gain > 0.01) col *= 1.0 + 0.55 * gain * (1.0 - 2.0 * (clean > 0.01 ? clean * shade(P, L / l, min(14.0 * size, 0.35 * l)) : 0.0));
    }
    if (sky) col += (stars(dir) * 0.9 + vec3(0.010, 0.006, 0.026)) * pow(1.0 - keep.g, 3.0);
  }
  col = glow + T * col;
  // Haze lit by the disk, and the flash.
  float haze = uRad / (b + 0.8 * uRad) ; col += vec3(0.85, 0.42, 0.62) * 0.018 * uDisk * haze * haze * smoothstep(0.0, 1.0, bb / 2.6) * near;
  if (uBlow.z > 0.0 && tc > 0.0) {
    float ang = atan(dot(q, uE2), dot(q, uE1)), ray = 0.6 + 0.8 * textureLod(uNoise, vec3(ang * 1.2732, uSeed, uAge * 0.05), 0.0).g + 0.5 * textureLod(uNoise, vec3(ang * 3.8197, uSeed + 0.4, uAge * 0.1), 0.0).a, k = uBlow.z * 0.05 * D, g = k * k / (b * b + 0.05 * k * k);
    col += vec3(0.78, 0.62, 1.0) * uBlow.z * min(g * ray, 30.0) * smoothstep(tc - 40.0, tc, far);
  }
  col += vec3(0.70, 0.52, 1.0) * shell * shell * 0.22;
  o = vec4(min(col, vec3(3000.0)), trust);
}`, 'black hole');
  }

  /** Bends what is in the bound scene target. Leaves blending and depth test as the transparent pass expects them. */
  draw(f: Frame, vp: Mat4, depth: WebGLTexture, s: LensState): void {
    const gl = this.gl, scene = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    if (this.w !== f.width || this.h !== f.height) {
      this.w = f.width; this.h = f.height;
      gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, this.w, this.h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, scene); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.fbo);
    gl.blitFramebuffer(0, 0, this.w, this.h, 0, 0, this.w, this.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene);
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    this.p.use().tex('uScene', 0, this.tex).tex('uZ', 1, depth).tex('uNoise', 2, this.noise, gl.TEXTURE_3D).m4('uInv', invert(vp)).m4('uVP', vp)
      .v3('uCam', f.cam.pos).v3('uC', s.pos).v3('uN', s.n).v3('uE1', s.e1).v3('uE2', s.e2)
      .f('uHigh', s.high).f('uRad', s.radius).f('uFull', s.full).f('uDark', s.dark).f('uDisk', s.disk).f('uAge', s.age).f('uSeed', s.seed).f('uPix', (2 * Math.tan(f.cam.fovY / 2)) / f.height).f('uBlow', s.shock, s.punch, s.flash).f('uSteps', f.quality === 'high' ? 110 : f.quality === 'medium' ? 84 : 62);
    this.tri.draw();
    gl.enable(gl.BLEND); gl.enable(gl.DEPTH_TEST);
    void this.r;
  }
}
