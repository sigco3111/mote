/** Temporal anti-aliasing, bloom, eye adaptation, tone mapping. */
import type { Frame } from '../contracts';
import { Fullscreen, FULLSCREEN_VS, type GL } from '../gl/gl';
import type { Vec3 } from '../math';
import { makeFbo, makeTex, Prog, Rt } from './glx';
import { smooth, type View } from './view';
import { card } from '../perf/card';

const LEVELS = 7;
/**
 * A phone has three real pixels for every one it can afford to draw. So there the memory of the last pictures is finer than the pictures themselves: each
 * of them is shifted by a part of a pixel, falls between the others, and what stands still becomes as sharp as if it had been drawn in full.
 */
const finer = (): boolean => card.phone;

export class Post {
  private hist: [Rt, Rt];
  private mips: Rt[] = [];
  private ups: Rt[] = [];
  private exp: { tex: WebGLTexture; fbo: WebGLFramebuffer }[] = [];
  private rays: [Rt, Rt]; private pRay: Prog;
  private pTaa: Prog; private pDown: Prog; private pUp: Prog; private pExp: Prog; private pOut: Prog;
  gloom = 0; // how dark a storm or a hole makes it here: the eye does not make up for all of it
  W = 1; H = 1; // size of the memory and of the picture on the screen
  private flip = 0; private fresh = true;
  private glare = { pos: [0, 0, 0] as Vec3, power: 0, age: 9, seen: -1 };

  constructor(private gl: GL, private tri: Fullscreen) {
    this.hist = [new Rt(gl, gl.RGBA16F), new Rt(gl, gl.RGBA16F)]; this.rays = [new Rt(gl, gl.RGBA16F), new Rt(gl, gl.RGBA16F)];
    for (let i = 0; i < LEVELS; i++) { this.mips.push(new Rt(gl, gl.RGBA16F)); this.ups.push(new Rt(gl, gl.RGBA16F)); }
    for (let i = 0; i < 2; i++) { const tex = makeTex(gl, { format: gl.RGBA16F, w: 1, filter: 'nearest' }); this.exp.push({ tex, fbo: makeFbo(gl, [{ tex }]) }); }
    const head = '#version 300 es\nprecision highp float; in vec2 vUv; out vec4 o;';
    this.pTaa = new Prog(gl, FULLSCREEN_VS, `${head}
uniform sampler2D uCur, uDepth, uHist; uniform mat4 uPrev; uniform vec3 uCam, uFwd, uRight, uUp; uniform vec2 uTan, uJit, uZ; uniform vec4 uScr; uniform float uCut;
${finer() ? 'uniform vec4 uOut;' : ''}
uniform vec3 uRide; // how far the explorer has come since the last picture: his pixels (alpha below zero) find themselves there, so his edges stay smooth on the move
vec3 enc(vec3 c) { c /= 1.0 + max(c.r, max(c.g, c.b)); return vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25))); }
vec3 dec(vec3 y) { vec3 c = vec3(y.x + y.y - y.z, y.x + y.z, y.x - y.y - y.z); c = max(c, 0.0); return c / max(1.0 - max(c.r, max(c.g, c.b)), 1e-3); }
/** A broken number anywhere in the frame would spread through the bloom and blind the whole picture. */
bool broken(vec3 c) { return (floatBitsToUint(c.r + c.g + c.b) & 0x7f800000u) == 0x7f800000u; }
vec3 history(vec2 uv) { // Catmull-Rom in five taps
  ${finer() ? 'vec4 uScr = uOut; ' : ''}vec2 p = uv * uScr.xy, c = floor(p - 0.5) + 0.5, f = p - c, f2 = f * f, f3 = f2 * f;
  vec2 w0 = -0.5 * f3 + f2 - 0.5 * f, w1 = 1.5 * f3 - 2.5 * f2 + 1.0, w2 = -1.5 * f3 + 2.0 * f2 + 0.5 * f, w3 = 0.5 * f3 - 0.5 * f2, w12 = w1 + w2;
  vec2 t0 = (c - 1.0) * uScr.zw, t3 = (c + 2.0) * uScr.zw, t12 = (c + w2 / w12) * uScr.zw;
  vec4 s = vec4(texture(uHist, vec2(t12.x, t0.y)).rgb, 1.0) * (w12.x * w0.y) + vec4(texture(uHist, vec2(t0.x, t12.y)).rgb, 1.0) * (w0.x * w12.y)
    + vec4(texture(uHist, t12).rgb, 1.0) * (w12.x * w12.y) + vec4(texture(uHist, vec2(t3.x, t12.y)).rgb, 1.0) * (w3.x * w12.y) + vec4(texture(uHist, vec2(t12.x, t3.y)).rgb, 1.0) * (w12.x * w3.y);
  return max(s.rgb / s.a, 0.0);
}
void main() {
  ${finer() ? 'vec2 here = vUv * uScr.xy, rest = floor(here) + 0.5 - here; ivec2 px = ivec2(here); float K = -2.2 * clamp(uOut.x * uOut.x / (uScr.x * uScr.x), 1.0, 3.2);' : 'ivec2 px = ivec2(gl_FragCoord.xy);'} ivec2 hi = ivec2(uScr.xy) - 1; vec2 j = uJit * 0.5 * uScr.xy;
  vec3 sum = vec3(0.0), m1 = vec3(0.0), m2 = vec3(0.0), lo = vec3(1e9), up = vec3(-1e9); ${finer() ? 'vec3 soft = vec3(0.0), soft2 = vec3(0.0); float ws = 0.0; ' : ''}float wt = 0.0, trust = 1.0, zn = 1.0; ivec2 zp = px;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 q = clamp(px + ivec2(x, y), ivec2(0), hi); vec4 c = texelFetch(uCur, q, 0); if (broken(c.rgb)) c.rgb = vec3(0.0); vec3 e = enc(clamp(c.rgb, 0.0, 4000.0));
    ${finer() ? 'vec2 o = vec2(x, y) + rest - j; float w = exp(K * dot(o, o)), wide = exp(-1.7 * dot(o, o)); soft += e * wide; soft2 += e * e * wide; ws += wide;' : 'vec2 o = vec2(x, y) - j; float w = exp(-2.2 * dot(o, o));'} sum += e * w; wt += w; m1 += e; m2 += e * e; lo = min(lo, e); up = max(up, e); trust = min(trust, c.a + 0.0001 * float(x * x + y * y));
    float z = texelFetch(uDepth, q, 0).r; if (z < zn) { zn = z; zp = q; }
  }
  vec3 cur = sum / wt;${finer() ? ' soft /= ws; m1 = soft * 9.0; m2 = soft2 / ws * 9.0; // what the memory may be changes smoothly from pixel to pixel, or its limits would show as blocks' : ''}
  float d = texelFetch(uDepth, zp, 0).r; vec2 ndc = (vec2(zp) + 0.5) * uScr.zw * 2.0 - 1.0 - uJit;
  vec3 ray = uFwd + uRight * ndc.x * uTan.x + uUp * ndc.y * uTan.y;
  float vz = 2.0 * uZ.x * uZ.y / (uZ.y + uZ.x - (2.0 * d - 1.0) * (uZ.y - uZ.x));
  vec4 pc = d >= 1.0 ? uPrev * vec4(ray, 0.0) : uPrev * vec4(uCam + ray * vz - (trust < -0.25 ? uRide : vec3(0.0)), 1.0);
  vec2 off = (pc.xy / pc.w - ndc) * 0.5, uv = vUv + off;
  if (uCut > 0.5 || pc.w <= 0.0 || uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { o = vec4(dec(${finer() ? 'soft' : 'cur'}), 1.0); return; }
  m1 /= 9.0; vec3 sd = sqrt(max(m2 / 9.0 - m1 * m1, 0.0)); float speed = length(off * uScr.xy);
  vec3 h = enc(history(uv)), half1 = sd * mix(1.35, 0.9, clamp(speed * 0.2, 0.0, 1.0)) + 0.0008, dl = h - m1; vec3 u = abs(dl / half1); float mx = max(u.x, max(u.y, u.z));
  if (mx > 1.0) h = m1 + dl / mx;
  float a = trust < -0.25 ? 0.13 : mix(0.36, 0.065, clamp(trust, 0.0, 1.0)); a = max(a, clamp(speed * 0.012, 0.0, 0.12));${finer() ? '\n  float now = smoothstep(0.066, 0.125, a); cur = mix(cur, soft, now); a *= mix(clamp(wt * 1.5, 0.3, 1.15), 1.0, now); // where nothing of this picture fell close by, the memory counts; what moves is soft instead of blocky' : ''}
  o = vec4(dec(mix(h, cur, a)), 1.0);
}`, 'post.taa');
    this.pDown = new Prog(gl, FULLSCREEN_VS, `${head} uniform sampler2D uT; uniform vec2 uPx; uniform float uFirst;
vec4 t(float x, float y) { vec4 c = texture(uT, vUv + vec2(x, y) * uPx); return uFirst > 0.5 ? vec4(min(c.rgb, vec3(900.0)), 1.0) : c; }
float k(vec4 c) { return uFirst > 0.5 ? 1.0 / (1.0 + max(c.r, max(c.g, c.b)) * 0.25) : 1.0; }
vec4 sum = vec4(0.0); float weight = 0.0;
void box(vec4 four, float share) { vec4 mean = four * 0.25; float w = share * k(mean); sum += mean * w; weight += w; }
void main() { // five boxes of four taps: one around the middle with half of the say, one towards each corner with an eighth
  vec4 mid = t(0.0, 0.0), west = t(-2.0, 0.0), east = t(2.0, 0.0), north = t(0.0, 2.0), south = t(0.0, -2.0);
  box(t(-1.0, 1.0) + t(1.0, 1.0) + t(-1.0, -1.0) + t(1.0, -1.0), 0.5);
  box(north + west + mid + t(-2.0, 2.0), 0.125); box(north + east + mid + t(2.0, 2.0), 0.125); box(south + west + mid + t(-2.0, -2.0), 0.125); box(south + east + mid + t(2.0, -2.0), 0.125);
  o = sum / weight;
}`, 'post.down');
    this.pUp = new Prog(gl, FULLSCREEN_VS, `${head} uniform sampler2D uT, uB; uniform vec2 uPx; uniform float uMix;
void main() {
  vec4 s = texture(uB, vUv) * 4.0; vec2 p = uPx;
  s += (texture(uB, vUv + vec2(p.x, 0)) + texture(uB, vUv - vec2(p.x, 0)) + texture(uB, vUv + vec2(0, p.y)) + texture(uB, vUv - vec2(0, p.y))) * 2.0;
  s += texture(uB, vUv + p) + texture(uB, vUv - p) + texture(uB, vUv + vec2(p.x, -p.y)) + texture(uB, vUv + vec2(-p.x, p.y));
  o = mix(texture(uT, vUv), s / 16.0, uMix);
}`, 'post.up');
    // shafts of light: the bright sky around the sun is drawn out away from it, and whatever stands in front leaves its shadow in them (glints on water are no source: they would hang a curtain over the meadow)
    this.pRay = new Prog(gl, FULLSCREEN_VS, `${head} uniform sampler2D uT, uExp, uDepth; uniform vec4 uSunAt; uniform float uLen, uFirst; // xy = the sun on the screen, z = aspect
void main() {
  float ex = texelFetch(uExp, ivec2(0), 0).r, w = 0.0; vec3 s = vec3(0.0); vec2 d = (uSunAt.xy - vUv) * uLen;
  for (int i = 0; i < 12; i++) {
    float k = (float(i) + 0.5) / 12.0; vec2 p = vUv + d * k; vec3 c = textureLod(uT, p, 0.0).rgb;
    if (uFirst > 0.5) { vec2 e = (p - uSunAt.xy) * vec2(uSunAt.z, 1.0); c = min(max(c - 0.55 / ex, 0.0), vec3(9.0 / ex)) * exp(-dot(e, e) * 5.0) * step(1.0, textureLod(uDepth, p, 0.0).r); }
    float g = 1.0 - 0.6 * k; s += c * g; w += g;
  }
  o = vec4(s / w, 1.0);
}`, 'post.rays');
    this.pExp = new Prog(gl, FULLSCREEN_VS, `${head} uniform sampler2D uT, uOld; uniform float uDt, uSnap; uniform vec2 uEye; // bias, longest exposure
void main() {
  float s = 0.0, w = 0.0;
  for (int y = 0; y < 12; y++) for (int x = 0; x < 16; x++) {
    vec2 p = (vec2(x, y) + 0.5) / vec2(16.0, 12.0); float l = dot(textureLod(uT, p, 0.0).rgb, vec3(0.2126, 0.7152, 0.0722)), k = 1.0 - 0.75 * dot(p * 2.0 - 1.0, p * 2.0 - 1.0) * 0.5;
    k *= 0.02 + smoothstep(0.0015, 0.02, l); k *= pow(max(l, 1e-4), 0.30); s += log(clamp(l, 0.0006, 6.0)) * k; w += k; // empty space does not count, bright things count more
  }
  float want = clamp(0.92 * uEye.x / pow(exp(s / w), 0.52), 0.34, uEye.y), old = texelFetch(uOld, ivec2(0), 0).r;
  float r = want < old ? 3.2 : 1.1;
  o = vec4(uSnap > 0.5 || !(old > 0.0) ? want : mix(old, want, 1.0 - exp(-uDt * r)), 0.0, 0.0, 1.0);
}`, 'post.exposure');
    this.pOut = new Prog(gl, FULLSCREEN_VS, `${head} uniform sampler2D uT, uBloom, uExp, uRays; uniform vec3 uDim, uBal; uniform float uRayK, uSat; uniform vec4 uScr; uniform float uTime, uGlow; uniform vec2 uFlash; // white-out, share of light the clenched iris lets through
vec3 agx(vec3 c) {
  c = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104) * c;
  c = clamp((log2(max(c, 1e-10)) + 10.55) / 13.65, 0.0, 1.0); vec3 x2 = c * c, x4 = x2 * x2;
  c = 15.5 * x4 * x2 - 40.14 * x4 * c + 31.96 * x4 - 6.868 * x2 * c + 0.4298 * x2 + 0.1191 * c - 0.00232;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); c = pow(max(c, 0.0), vec3(1.30)); l = pow(max(l, 0.0), 1.30); c = l + (c - l) * uSat; // look: more contrast, a little more colour
  c = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116) * c;
  return clamp(c, 0.0, 1.0);
}
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main() {
  vec2 px = uScr.zw; vec3 c = texture(uT, vUv).rgb;
  // gentle contrast-aware sharpening
  vec3 n = texture(uT, vUv + vec2(0, px.y)).rgb, s = texture(uT, vUv - vec2(0, px.y)).rgb, e = texture(uT, vUv + vec2(px.x, 0)).rgb, w = texture(uT, vUv - vec2(px.x, 0)).rgb;
  vec3 mn = min(c, min(min(n, s), min(e, w))), mx = max(c, max(max(n, s), max(e, w))), amp = sqrt(clamp(min(mn, 2.0 * mx - mx) / max(mx, 1e-4), 0.0, 1.0)) * -0.115;
  c = max((c + (n + s + e + w) * amp) / (1.0 + 4.0 * amp), 0.0);
  float ex = texelFetch(uExp, ivec2(0), 0).r; vec3 b = texture(uBloom, vUv).rgb;
  c = mix(c, b, uGlow); c += b * uFlash.x * 0.5; if (uRayK > 0.0) c += texture(uRays, vUv).rgb * uRayK;
  float ln = dot(c, vec3(0.2126, 0.7152, 0.0722)); c = mix(c, ln * uDim, 0.78 * smoothstep(0.075, 0.004, ln) * smoothstep(2.4, 6.0, ex)); // eyes that got used to the dark lose colour
  c *= ex * uFlash.y * uBal;
  vec2 q = vUv * 2.0 - 1.0; q.x *= 0.9; c *= 1.0 - 0.20 * smoothstep(0.35, 1.7, dot(q, q));
  c = mix(c, vec3(1.0, 0.93, 0.82) * 14.0, clamp(uFlash.x, 0.0, 1.0));
  c = agx(c);
  c += (hash(gl_FragCoord.xy + fract(uTime) * 61.7) + hash(gl_FragCoord.xy + 17.0 + fract(uTime) * 37.3) - 1.0) / 255.0;
  o = vec4(c, 1.0);
}`, 'post.out');
  }

  /** w, h = the pictures; W, H = what is put together from them. */
  resize(nw: number, nh: number, w = nw, h = nh): void {
    if (!this.fresh && w === this.W && h === this.H) return; // a phone changes the pictures alone: nothing is forgotten
    this.W = w; this.H = h;
    for (const r of this.hist) r.resize(w, h);
    for (const r of this.rays) r.resize(w >> 3, h >> 3);
    for (let i = 0; i < LEVELS; i++) { this.mips[i].resize(w >> (i + 1), h >> (i + 1)); this.ups[i].resize(w >> (i + 1), h >> (i + 1)); }
    this.fresh = true;
  }

  /** Something blinding went off: white for a blink, then the iris clamps down and slowly opens again. */
  blind(pos: Vec3, power: number): void { this.glare = { pos: [...pos] as Vec3, power, age: 0, seen: -1 }; }
  private flash(f: Frame): [number, number] {
    const g = this.glare, c = f.cam.pos;
    if (g.age > 6) return [0, 1];
    if (g.seen < 0) { // is the planet in the way?
      const d: Vec3 = [g.pos[0] - c[0], g.pos[1] - c[1], g.pos[2] - c[2]], l = Math.hypot(...d) || 1, t = Math.max(0, Math.min(1, -(c[0] * d[0] + c[1] * d[1] + c[2] * d[2]) / (l * l)));
      const near = Math.hypot(c[0] + d[0] * t, c[1] + d[1] * t, c[2] + d[2] * t);
      g.seen = Math.min(1, g.power * 1.15) * (near < 0.985 * Math.hypot(...g.pos) ? 0.22 : 1) / (1 + (l / 900) ** 2);
    }
    g.age += f.realDt;
    return [g.seen * (g.age < 0.05 ? 1 : Math.exp((0.05 - g.age) / 0.035)), 1 - 0.86 * g.seen * smooth(0.03, 0.10, g.age) * (1 - smooth(0.7, 3.8, g.age) ** 0.7)];
  }

  private stood: Vec3 = [0, 0, 0]; // where the explorer was in the last picture

  /** Last frame, resolved: what reflections look into. */
  get eye(): WebGLTexture { return this.exp[this.flip].tex; } // its exposure
  get previous(): WebGLTexture { return this.hist[this.flip ^ 1].tex; }

  render(f: Frame, v: View, color: WebGLTexture, depth: WebGLTexture): void {
    const gl = this.gl, tri = this.tri, cur = this.hist[this.flip], old = this.hist[this.flip ^ 1], w = f.width, h = f.height, snap = this.fresh || v.cut;
    const p = this.pTaa; p.use().tex('uCur', 0, color).tex('uDepth', 1, depth).tex('uHist', 2, old.tex);
    p.m4('uPrev', v.prevVp).v3('uCam', f.cam.pos).v3('uFwd', v.fwd).v3('uRight', v.right).v3('uUp', v.up).f('uTan', v.tanX, v.tanY).f('uJit', v.jitter[0], v.jitter[1]).f('uZ', f.cam.near, f.cam.far);
    const { W, H } = this; p.f('uScr', w, h, 1 / w, 1 / h).f('uOut', W, H, 1 / W, 1 / H).f('uCut', snap ? 1 : 0);
    const at = f.player.pos, was = this.stood, ride: Vec3 = [at[0] - was[0], at[1] - was[1], at[2] - was[2]]; this.stood = [at[0], at[1], at[2]];
    p.v3('uRide', Math.hypot(...ride) < 4 ? ride : [0, 0, 0]);
    cur.bind(); tri.draw();
    this.flip ^= 1;

    this.pDown.use();
    for (let i = 0; i < LEVELS; i++) {
      const src = i ? this.mips[i - 1] : cur;
      this.pDown.tex('uT', 0, src.tex).f('uPx', 1 / src.w, 1 / src.h).f('uFirst', i ? 0 : 1);
      this.mips[i].bind(); tri.draw();
    }
    this.pUp.use();
    for (let i = LEVELS - 2; i >= 0; i--) {
      const low = i === LEVELS - 2 ? this.mips[LEVELS - 1] : this.ups[i + 1];
      this.pUp.tex('uT', 0, this.mips[i].tex).tex('uB', 1, low.tex).f('uPx', 1 / low.w, 1 / low.h).f('uMix', 0.60);
      this.ups[i].bind(); tri.draw();
    }
    const e = this.exp[this.flip], eo = this.exp[this.flip ^ 1];
    this.pExp.use().tex('uT', 0, this.mips[4].tex).tex('uOld', 1, eo.tex).f('uDt', f.realDt).f('uSnap', snap ? 1 : 0).f('uEye', (1 - 0.27 * v.space) * (1 - 0.30 * this.gloom) * (1 - 0.18 * v.dusk), 9.5 - 6.3 * v.space);
    gl.bindFramebuffer(gl.FRAMEBUFFER, e.fbo); gl.viewport(0, 0, 1, 1); tri.draw();

    // is the sun on the screen, or just outside it?
    const m = f.viewProj, S = f.sun, cw = m[3] * S[0] + m[7] * S[1] + m[11] * S[2], sx = (m[0] * S[0] + m[4] * S[1] + m[8] * S[2]) / cw, sy = (m[1] * S[0] + m[5] * S[1] + m[9] * S[2]) / cw;
    let fire = 0; for (const l of f.lights) if (l.radius > 150) fire = Math.max(fire, (l.color[0] + l.color[1] + l.color[2]) / 3); // the shafts belong to the sun: a fireball in front of it must not send them over the meadow
    const rayK = cw > 0.02 && f.quality !== 'low' ? (1 - 0.85 * smooth(0.8, 5, fire)) * 0.42 * (1 - smooth(1.0, 1.7, Math.max(Math.abs(sx), Math.abs(sy)))) * (1 - v.space) * (1 - f.omens.reduce((m, o) => (o.kind === 'hole' ? Math.max(m, Math.min(1, o.power)) : m), 0)) : 0; // a black hole drinks them, and its burning disk must not be drawn out over it
    if (rayK > 0) {
      const pr = this.pRay.use().f('uSunAt', sx * 0.5 + 0.5, sy * 0.5 + 0.5, w / h, 0).tex('uExp', 1, e.tex).tex('uDepth', 2, depth);
      this.rays[0].bind(); pr.tex('uT', 0, this.mips[2].tex).f('uLen', 0.62).f('uFirst', 1); tri.draw();
      this.rays[1].bind(); pr.tex('uT', 0, this.rays[0].tex).f('uLen', 0.62 / 12).f('uFirst', 0); tri.draw();
    }
    const [white, iris] = this.flash(f), warm = smooth(0, 0.45, v.dust) * (1 - 0.8 * v.space), tired = smooth(0.05, 0.60, v.dust) * (1 - v.space); // an eye that has looked at red dust for a while finds the colours in it again
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    this.pOut.use().tex('uT', 0, cur.tex).tex('uBloom', 1, this.ups[0].tex).tex('uExp', 2, e.tex).tex('uRays', 3, this.rays[1].tex).f('uRayK', rayK).f('uDim', 0.62 + 0.42 * warm, 0.84 + 0.02 * warm, 1.30 - 0.66 * warm).f('uBal', 1 - 0.05 * tired, 1, 1 + 0.12 * tired).f('uSat', 1.26 + 0.14 * v.dusk - 0.16 * tired).f('uScr', W, H, 1 / W, 1 / H).f('uTime', f.time).f('uFlash', white, iris).f('uGlow', 0.055 - 0.02 * v.space);
    tri.draw();
    this.fresh = false;
  }
}
