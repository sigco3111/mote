/**
 * The sky is pierced and swallows the land. Press: a pinprick of nothing opens above the place, the light bends and drowns, earth breaks
 * loose and flows upwards. Let go: half a second of silence while the hole shuts to a point, then everything it took comes back at once.
 */
import { type Drawable, type Frame, type Omen, R } from '../contracts';
import { FULLSCREEN_VS, Program, whenReady } from '../gl/gl';
import { clamp, cross, dot, len, mad, mix3, mul, norm, rotate, sub, tangent, type Vec3 } from '../math';
import { BALL, CLOD, DISC, DROP, DUST, FLASH, RING, SPRAY } from '../fx/particles';
import { Chunks, qUp, turn, type Chunk } from './chunks';
import { type MakePower, rnd, scaleAt, smooth } from './kit';
import { Lens, type LensState } from './lens';
import { Motes } from './motes';
import { prime } from './prime';

const SHOW = 4, LONGEST = 7, SHUT = 0.42, AFTER = 16; // s: shortest show, longest hold, the silence, how long the wounds are ours
const Z: Vec3 = [0, 0, 0];

interface Hole {
  dir: Vec3; pos: Vec3; n: Vec3; e1: Vec3; e2: Vec3;
  age: number; size: number; seed: number;
  base: number; // radius of the ground (or the sea) below it
  height: number; // m above that
  held: boolean; // the button is still down
  shut: number; // s since it began to close, < 0 while open
  blown: number; // s since the burst, < 0 before
  wet: boolean;
  next: number; torn: number; // time of the next slab, how many so far
  fed: number; // flares up when something falls in
}
interface Slab extends Chunk { of: Hole; quiver: number }

export const createHole: MakePower = (kit) => {
  const { gl } = kit, live: Hole[] = [], lens = new Lens(gl, kit.renderer, kit.noise), chunks = new Chunks(gl, kit.renderer, kit.noise), motes = new Motes(gl, kit.renderer), slabs = chunks.list as Slab[];
  for (let i = 0; i < 5; i++) whenReady(() => { chunks.grow(); });

  /** Radius of the shadow: a pinprick at once, then hungrier and hungrier. */
  const radius = (h: Hole): number => {
    if (h.blown >= 0) return 0;
    const t = h.shut < 0 ? h.age : h.age - h.shut, open = (0.5 + 1.6 * smooth(0, 0.35, t) + 11.9 * (1 - Math.exp(-((t / 3.1) ** 1.5)))) * smooth(-0.02, 0.09, t) * h.size;
    return h.shut < 0 ? open : open * (1 - smooth(0, SHUT * 0.75, h.shut)) ** 1.4 + 0.25 * h.size * smooth(SHUT, SHUT * 0.6, h.shut);
  };
  const strength = (h: Hole): number => (h.blown >= 0 ? 0 : clamp(radius(h) / (11 * h.size), 0, 1) * (h.shut < 0 ? 1 : 0.4));

  // ---- Clouds: the funnel of dust or water, the arms of cloud that spiral in, and the burst.
  const funnel = new Program(gl, FULLSCREEN_VS, `${kit.volumeGlsl}
uniform vec3 uC, uUp, uTx, uTz, uTint; uniform float uH, uRd, uSz, uK, uWet, uBase;
void main() {
  vec3 d; float far; ray(d, far); vec3 w = uCam - uC; float RB = 98.0 * uSz, b = dot(w, d), h = b * b - dot(w, w) + RB * RB; if (h < 0.0) discard; h = sqrt(h);
  float t = max(0.0, -b - h), t1 = min(far, -b + h); if (t1 <= t) discard;
  vec3 sun, sky; lights(uC, sun, sky); vec3 col = vec3(0.0); float T = 1.0, mt = 0.0, mw = 0.0, mu = dot(d, uSun), phase = 0.6 + 0.9 * pow(0.5 + 0.5 * mu, 5.0); t += grain() * 3.0 * uSz;
  for (int i = 0; i < 72 && t < t1 && T > 0.02; i++) {
    vec3 P = uCam + d * t, p = P - uC; float y = dot(p, uUp), rho, alt = (length(P) - uBase) / uSz, hy = y / uSz; vec2 q = vec2(dot(p, uTx), dot(p, uTz)) / uSz; rho = length(q); float R3 = length(vec3(q, hy)), den = 0.0; vec3 alb = vec3(0.0);
    float in_ = smoothstep(uRd / uSz * 0.95, uRd / uSz * 1.6, R3);
    // The funnel: a wall of dust that turns as one body, twisted more the closer it gets.
    float s = clamp(-y / uH, 0.0, 1.0), rf = 4.0 + 6.0 * s + 17.0 * s * s * s, wf = 2.4 + 5.0 * s; float sh = (rho - rf) / wf;
    if (alt > -3.0 && hy < 4.0 && sh < 2.4) {
      float a = uAge * 1.25 + 3.6 * (1.0 - s) * (1.0 - s), ca = cos(a), sa = sin(a); vec2 k = vec2(q.x * ca + q.y * sa, q.y * ca - q.x * sa); vec3 N = vec3(k.x, alt * 0.55 - uAge * 7.0, k.y);
      float n = textureLod(uNoise, N * 0.021 + uSeed, 0.0).r, m = textureLod(uNoise, N * 0.062 + n * 0.1, 0.0).r, e = textureLod(uNoise, N * vec3(0.19, 0.10, 0.19), 0.0).r;
      float body = n * 0.55 + m * 0.33 + e * 0.17 - 0.50; den = smoothstep(0.0, 0.22, body - max(abs(sh) - 0.35, 0.0) * 0.20) * uK * in_ * smoothstep(-2.0, 1.5, alt) * mix(1.0, 0.55, s) * 0.30; alb = uTint;
    }
    // The arms: cloud drawn into threads that follow one spiral, always inwards.
    float band = hy / (3.0 + 0.10 * rho); if (abs(band) < 1.6 && rho > 6.0 && rho < 96.0) {
      float lr = log(rho), a = atan(q.y, q.x) / 6.2831853 + 0.42 * lr - uAge * 0.035; vec4 n = textureLod(uNoise, vec3(a * 3.0, lr * 0.55 + uAge * 0.16, hy * 0.012 + uSeed), 0.0), m = textureLod(uNoise, vec3(a * 9.0, lr * 1.5 + uAge * 0.42 + n.g * 0.2, hy * 0.05), 0.0), e = textureLod(uNoise, vec3(q * 0.09, hy * 0.11) + uAge * 0.05, 0.0);
      float c = n.r * 0.50 + m.r * 0.36 + e.r * 0.20 - 0.545 - 0.10 * band * band; c = smoothstep(0.0, 0.16, c) * smoothstep(96.0, 58.0, rho) * smoothstep(6.0, 16.0, rho) * uK * in_ * 0.34; if (c > 0.002) { alb = mix(alb, vec3(0.93), c / (c + den + 1e-4)); den += c; }
    }
    float dt = (den > 0.002 ? 1.7 : 2.9) * uSz;
    if (den > 0.002) {
      float k = 1.0 - exp(-den * dt / uSz), lift = 0.5 + 0.5 * clamp(hy * 0.15, -1.0, 1.0), near = 10.0 / (R3 + 8.0); vec3 glow = (vec3(1.0, 0.56, 0.30) * near * near * 2.0 + vec3(0.36, 0.20, 0.52) * near * 0.35) * min(1.0, uRd / (5.0 * uSz));
      col += T * k * alb * (sun * phase * 0.55 + sky * (0.6 + 0.5 * lift) + glow * 2.2); T *= 1.0 - k; mt += t * k * T; mw += k * T;
    }
    t += dt;
  }
  float al = 1.0 - T; if (al < 0.004) discard; o = vec4(applyAir(col / al, uCam + d * (mw > 0.0 ? mt / mw : t)) * al, al);
}`, 'hole funnel');
  const blast = new Program(gl, FULLSCREEN_VS, `${kit.volumeGlsl}
uniform vec3 uC, uN, uUp; uniform float uB, uSz, uGr;
void main() {
  vec3 d; float far; ray(d, far); vec3 w = uCam - uC; float RF = uSz * (4.0 + 56.0 * (1.0 - exp(-uB * 1.9))), RG = RF * 1.55, b = dot(w, d), h = b * b - dot(w, w) + RG * RG; if (h < 0.0) discard; h = sqrt(h);
  float t = max(0.0, -b - h), t1 = min(far, -b + h); if (t1 <= t) discard; vec3 sun, sky; lights(uC, sun, sky); vec3 col = vec3(0.0); float T = 1.0, step_ = (t1 - t) / 60.0; t += grain() * step_;
  float hot = exp(-uB * 1.3), life = smoothstep(1.05, 0.22, uB), mt = 0.0, mw = 0.0;
  for (int i = 0; i < 60 && T > 0.02; i++, t += step_) {
    vec3 p = uCam + d * t - uC; float r = length(p), k = r / RF; vec3 n = p / max(r, 1e-3); float den = 0.0, tmp = 0.0;
    if (k < 1.25) { // the ball: a torn shell of bright threads that all point outwards, empty behind it
      vec4 a = textureLod(uNoise, n * 0.42 + k * 0.10 + uSeed, 0.0), m = textureLod(uNoise, n * 0.95 + k * 0.26 - uB * 0.06 + a.g * 0.16, 0.0), e = textureLod(uNoise, n * 2.7 + k * 0.55 + m.g * 0.20 + uSeed, 0.0);
      float ra = max(0.0, 1.0 - abs(m.g * 2.0 - 1.0) * (3.2 + 5.0 * uB)), rb = max(0.0, 1.0 - abs(e.a * 2.0 - 1.0) * (2.2 + 3.0 * uB)), thread = ra * ra * (0.45 + 1.35 * rb * rb) + 0.35 * rb * rb * rb, reach = 0.30 + 0.95 * a.r + 0.42 * (m.r - 0.5) + 0.30 * pow(max(0.0, 1.0 - abs(e.a * 2.0 - 1.0) * 1.6), 4.0), edge = reach - k, thick = mix(0.60, 0.26, smoothstep(0.0, 1.6, uB)), shell = smoothstep(0.0, 0.07, edge) * smoothstep(thick, thick * 0.2, edge);
      den = shell * (0.006 * exp(-uB * 4.0) + thread * thread * thread * 1.25) * 0.24 * life; tmp = hot * (0.13 + 1.15 * thread) * mix(1.35, 0.55, smoothstep(0.0, 0.55, 1.0 - edge / thick));
    }
    if (den > 0.0005) {
      float q = 1.0 - exp(-den * step_ / uSz * 1.6); vec3 fire = (vec3(0.22, 0.055, 0.85) * tmp + vec3(0.68, 0.30, 0.95) * tmp * tmp * 1.5 + vec3(1.0, 0.86, 0.84) * tmp * tmp * tmp * tmp * 1.3) * 3.6;
      col += T * q * (fire + vec3(0.055, 0.040, 0.060) * (sun * 0.5 + sky)); T *= 1.0 - q; mt += t * q * T; mw += q * T;
    }
  }
  // The ring: a hair of light in the plane the disk had, faster than the ball. Met exactly, not marched through.
  float dn = dot(d, uN), ts = dot(uC - uCam, uN) / (abs(dn) < 1e-4 ? 1e-4 : dn);
  if (ts > 0.0 && ts < far) { vec3 q = uCam + d * ts - uC; float qr = length(q), pr = qr / (RF * 1.42), px = 0.004 + 0.0018 * ts / RF; if (pr < 1.3 && pr > 0.5) {
    vec3 a = q / qr; float s = textureLod(uNoise, a * 0.9 + uSeed, 0.0).r, f2 = textureLod(uNoise, a * 4.0 + uSeed * 2.0, 0.0).g, w1 = max(0.012, px), e = (pr - 1.0 + (s - 0.5) * 0.05) / w1, tail = pr < 1.0 ? exp((pr - 1.0) / 0.10) : 0.0;
    col += (ts > -b ? T : 1.0) * (vec3(0.95, 0.88, 1.0) * exp(-e * e) * 5.0 * 0.012 / w1 + vec3(0.42, 0.24, 0.95) * tail * (0.15 + 1.5 * smoothstep(0.4, 0.7, f2))) * (0.25 + 1.6 * smoothstep(0.3, 0.7, s)) * exp(-uB * 1.6) / (0.35 + abs(dn)); } }
  float al = 1.0 - T; if (al < 0.003 && dot(col, vec3(1.0)) < 0.003) discard; o = vec4(al > 0.02 ? applyAir(col / al, uCam + d * (mw > 0.0 ? mt / mw : t)) * al : col, al);
}`, 'hole burst');
  for (let q = 0; q < 2; q++) {
    kit.volumes.push({
      program: funnel, bounds: () => { const h = live[q]; return h && h.blown < 0 && h.age > 0.1 ? { pos: h.pos, radius: 98 * h.size } : null; },
      set(p) { const h = live[q], [x, z] = frame(h.dir); p.v3('uC', h.pos).v3('uUp', h.dir).v3('uTx', x).v3('uTz', z).v3('uTint', h.wet ? [0.80, 0.88, 0.92] : [0.50, 0.375, 0.255]).f('uH', h.height).f('uRd', radius(h)).f('uSz', h.size).f('uK', smooth(0.1, 2.2, h.age) * (h.shut < 0 ? 1 : 1 - smooth(0.05, SHUT, h.shut))).f('uWet', h.wet ? 1 : 0).f('uBase', h.base).f('uAge', h.age).f('uSeed', h.seed); },
    }, {
      program: blast, bounds: () => { const h = live[q]; return h && h.blown >= 0 && h.blown < 1.1 ? { pos: h.pos, radius: (4 + 56 * (1 - Math.exp(-h.blown * 1.9))) * 1.55 * h.size } : null; },
      set(p) { const h = live[q]; p.v3('uC', h.pos).v3('uN', h.n).v3('uUp', h.dir).f('uB', h.blown).f('uSz', h.size).f('uGr', h.base).f('uAge', h.age).f('uSeed', h.seed); },
    });
  }

  prime(gl, [funnel, blast, lens.p, chunks.main, chunks.depth, motes.p]);

  function open(at: Vec3, f: Frame): void {
    const dir = norm(at), g = f.sim.ground(dir), size = scaleAt(f.zoom), eye = f.cam.pos, wet = g.water > 1.2, base = R + g.h + Math.max(0, g.water), far = len(sub(eye, mul(dir, base)));
    const height = clamp(20 + far * 0.42, 38, 56) * (0.55 + 0.45 * size), pos = mul(dir, base + height);
    // The disk leans towards the eye, a few degrees off its edge, and hangs a little askew.
    const see = norm(sub(pos, eye)), side = norm(cross(see, Math.abs(dot(see, dir)) > 0.97 ? f.cam.up : dir)), top = cross(side, see);
    const n = norm(rotate(mad(mul(top, Math.cos(0.27)), see, -Math.sin(0.27)), see, 0.24)), e1 = norm(tangent(side, n));
    live.push({ dir, pos, n, e1, e2: cross(n, e1), age: 0, size, seed: Math.random() * 7, base, height, held: true, shut: -1, blown: -1, wet, next: 0.2, torn: 0, fed: 0 });
    if (live.length > 2) live.shift();
    if (live.length > 1 && live[0].shut < 0) live[0].shut = 0;
    kit.emit({ kind: DUST, shape: DISC, count: 90, pos: dir, size: 9 * size, vel: Z, spread: 1, up: 7, life: 2.2, scale: 1.1 * size });
    kit.emit({ kind: wet ? SPRAY : CLOD, shape: DISC, count: 260, pos: dir, size: 10 * size, vel: Z, spread: 2, up: 11, life: 2, scale: 0.09 * size });
    kit.bus.emit('power', { tool: 'hole', phase: 'gather', pos: mul(dir, base), power: 1 });
    kit.bus.emit('shake', { amount: 0.25 });
  }

  /** A slab breaks out of the ground, larger ones once the hole has grown. */
  function tear(h: Hole, f: Frame): void {
    const [x, z] = frame(h.dir), a = rnd(0, 6.283), big = Math.min(1, h.age / 2.5), rho = rnd(3, 9 + 17 * big) * h.size, home = norm(add3(h.dir, x, (Math.cos(a) * rho) / R, z, (Math.sin(a) * rho) / R)), g = f.sim.ground(home);
    h.torn++;
    if (g.water > 0.3) return;
    const size = (h.torn % 5 === 0 ? rnd(4.2, 7.2) * (0.35 + 0.65 * big) : h.torn % 5 === 2 ? rnd(1.8, 3.4) : rnd(0.5, 1.7)) * h.size, s: Slab = {
      of: h, quiver: rnd(0.25, 0.7), pos: mul(home, R + g.h - 0.03 * size), vel: Z, q: qUp(home, rnd(0, 6.283)), spin: mul(norm([rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)]), rnd(0.15, 0.8) / Math.sqrt(size)), size, home, model: h.torn, seed: rnd(0, 9),
      pull: h.dir, stretch: 1, heat: 0, age: 0, fade: 1, state: 'rise',
    };
    chunks.add(s);
    kit.emit({ kind: DUST, shape: RING, count: 5 + 5 * size, pos: home, size: size * 0.9, vel: Z, spread: 0.7, up: 2.4, out: 1.5, life: 2.4, scale: 0.55 + 0.22 * size });
    kit.emit({ kind: CLOD, shape: RING, count: 14 + 14 * size, pos: home, size, vel: Z, spread: 1.4, up: 6, out: 1.5, life: 2.2, scale: 0.07 + 0.012 * size });
    if (size > 3 * h.size && f.zoom < 0.4) kit.bus.emit('shake', { amount: 0.12 });
  }

  function burst(h: Hole, f: Frame): void {
    h.blown = 0; const many = f.quality === 'high' ? 46 : f.quality === 'medium' ? 26 : 14;
    for (const s of slabs) if (s.of === h && s.state === 'rise') { const o = norm(sub(s.pos, h.pos)); s.state = 'fall'; s.age = 0; s.vel = mad(mul(o, rnd(16, 40) * h.size), h.dir, rnd(2, 12)); s.spin = mul(s.spin, 4); }
    for (let i = 0; i < many; i++) {
      const o = norm([rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)]), up = mad(o, h.dir, 0.35), size = (i % 7 === 0 ? rnd(2, 3.8) : rnd(0.5, 1.7)) * h.size;
      if (!h.wet) chunks.add({ of: h, quiver: 0, pos: mad(h.pos, o, 2 * h.size), vel: mul(up, rnd(20, 62) * h.size), q: qUp(norm(up), rnd(0, 6)), spin: mul(o, rnd(1, 4)), size, home: h.dir, model: i, seed: rnd(0, 9), pull: h.dir, stretch: 1, heat: 0.4, age: 0, fade: 1, state: 'fall' } as Slab);
    }
    kit.emit({ kind: FLASH, shape: BALL, count: 1, pos: h.pos, size: 0, vel: Z, spread: 0, life: 0.5, scale: 20 * h.size, heat: 6 });
    kit.emit({ kind: h.wet ? DROP : CLOD, shape: BALL, count: 110 * many, pos: h.pos, size: 5 * h.size, vel: mul(h.dir, 6), spread: 60 * h.size, life: 8, scale: (h.wet ? 0.07 : 0.075) * h.size, heat: h.wet ? 0 : 0.2 });
    kit.emit({ kind: DUST, shape: RING, count: 260, pos: h.dir, size: 12 * h.size, vel: Z, spread: 3, up: 5, out: 34 * h.size, life: 4, scale: 2.6 * h.size });
    if (h.wet) { // the lake falls back: mist about the drops, and a wave that runs from the place
      kit.emit({ kind: SPRAY, shape: BALL, count: 420, pos: h.pos, size: 7 * h.size, vel: mul(h.dir, 3), spread: 30 * h.size, life: 3.6, scale: 1.5 * h.size }); f.sim.world.ring(h.dir, 1.5 * h.size, 170 * h.size);
    }
    f.sim.world.shock?.(h.dir, 0.6);
    kit.bus.emit('power', { tool: 'hole', phase: 'strike', pos: mul(h.dir, h.base), power: 1 });
    kit.bus.emit('slowmo', { scale: 0.3, seconds: 1.5 });
    kit.bus.emit('shake', { amount: 0.9 });
  }

  function move(s: Slab, f: Frame, dt: number): boolean {
    const h = s.of; s.age += dt;
    if (s.state === 'rise') {
      if (h.blown >= 0) { s.state = 'fall'; return true; }
      const rel = sub(s.pos, h.pos), d = len(rel), r = radius(h), away = mul(rel, 1 / d), hang = h.shut >= 0, near = smooth(58 * h.size, 12 * h.size, d);
      if (s.age < s.quiver) { // still held by its roots: it shakes, tilts and lets go
        const k = s.age / s.quiver; s.pos = mad(mad(s.pos, h.dir, dt * 1.6 * k * h.size), s.home, 0); s.q = turn(s.q, mul(s.spin, 2.2 * Math.sin(s.age * 31)), dt); if (s.age + dt >= s.quiver) s.vel = mul(s.home, 6 * h.size - 0.4 * s.size); return true; // torn loose with a jerk
      }
      const axis = norm(mix3(h.dir, h.n, smooth(36 * h.size, 14 * h.size, d))), way = tangent(cross(axis, away), away), pullIn = (10.5 + 30 * near ** 1.3) * (0.42 + 0.68 * strength(h)) * h.size, round = (2.4 + 21 * near ** 1.2) * h.size;
      const want: Vec3 = hang ? Z : mad(mul(away, -pullIn), way, round), rate = hang ? 9 : 1.7 + 1.6 * near;
      s.vel = mix3(s.vel, want, 1 - Math.exp(-dt * rate)); s.pos = mad(s.pos, s.vel, dt); s.q = turn(s.q, mul(s.spin, 1 + 3 * near), dt);
      s.pull = away; s.stretch = 1 + 2.0 * smooth(2.8 * r, 1.2 * r, d); s.heat = smooth(3.4 * r + 4, 1.25 * r, d);
      if (d < 1.12 * r + 0.3) { h.fed = Math.min(1.4, h.fed + 0.10 * s.size / h.size); return false; }
      return true;
    }
    if (s.state === 'rest') { // they stay where they fell for a while, then the ground takes them back
      s.heat *= Math.exp(-dt * 0.45); s.stretch += (1 - s.stretch) * (1 - Math.exp(-dt * 6));
      if (s.age > s.quiver) s.fade -= dt / 2.2; return s.fade > 0;
    }
    const up = norm(s.pos), drag = Math.exp(-dt * 0.35);
    s.vel = mad(mul(s.vel, drag), up, -14 * dt); s.pos = mad(s.pos, s.vel, dt); s.q = turn(s.q, s.spin, dt); s.stretch += (1 - s.stretch) * (1 - Math.exp(-dt * 6)); s.heat *= Math.exp(-dt * 1.5);
    const d = norm(s.pos), g = f.sim.ground(d), floor = R + g.h + Math.max(0, g.water);
    if (len(s.pos) < floor + 0.2 * s.size && dot(s.vel, up) < 0) {
      const wet = g.water > 0.6, sz = s.size;
      if (wet) kit.bus.emit('splash', { pos: mul(d, floor), size: sz });
      kit.emit({ kind: wet ? SPRAY : DUST, shape: RING, count: 6 + 7 * sz, pos: d, size: sz * 0.7, vel: Z, spread: 1.2, up: wet ? 9 : 2.6, out: 3.5, life: 2.6, scale: 0.5 + 0.35 * sz });
      kit.emit({ kind: wet ? DROP : CLOD, shape: DISC, count: 20 + 34 * sz, pos: d, size: sz * 0.7, vel: Z, spread: 2.5, up: 8, out: 4, life: 2.4, scale: 0.08 + 0.02 * sz });
      if (wet || sz < 0.9 * h.size) return false;
      s.state = 'rest'; s.pos = mul(d, R + g.h + 0.10 * sz); s.vel = Z; s.age = 0; s.quiver = (f.quality === 'high' ? 11 : 4) + rnd(0, 7);
    }
    return s.age < 20;
  }

  // The fallen ones are solid.
  kit.solids.push((p, radius) => {
    for (const s of slabs) {
      if (s.state !== 'rest' || s.size < 1.1) continue;
      const off = sub(p, s.pos), up = norm(s.pos), h = dot(off, up), side = mad(off, up, -h), d = len(side), wall = 0.72 * s.size * s.fade + radius; if (h < 0.5 * s.size && h > -1.8 && d < wall) p = mad(p, side, d > 1e-3 ? (wall - d) / d : 0);
    }
    return p;
  });

  const picture: Drawable = {
    name: 'hole',
    opaque(f, vp) {
      const lit = live.length ? live.reduce((a, b) => (radius(b) / b.size > radius(a) / a.size ? b : a)) : null;
      const flare = live.reduce((m, h) => (h.blown >= 0 ? Math.max(m, Math.exp(-h.blown * 2)) : m), 0);
      chunks.opaque(f, vp, lit ? lit.pos : Z, flare > 0.02 ? -flare : lit ? Math.min(1, radius(lit) / (8 * lit.size)) * (1 + 0.5 * lit.fed) : 0);
      for (const h of live) if (h.blown < 12) motes.opaque(f, vp, { pos: h.pos, dir: h.dir, age: h.age, end: h.shut < 0 ? 1e9 : h.age - h.shut, radius: radius(h), spread: 27 * h.size, wet: h.wet ? 1 : 0, blown: h.blown, seed: h.seed, size: h.size, count: f.quality === 'high' ? 7000 : f.quality === 'medium' ? 4000 : 2000 });
    },
    shadow(f, lvp) { chunks.shadow(f, lvp); },
    transparent(f, vp) {
      for (const h of live) {
        const r = radius(h), b = h.blown, grown = Math.min(1, r / (4 * h.size));
        const s: LensState = {
          pos: h.pos, high: h.height, n: h.n, e1: h.e1, e2: h.e2, radius: r, full: 14 * h.size * (b < 0 ? 1 : 0.30 + 0.70 * Math.exp(-b * 4)), age: h.age, seed: h.seed,
          dark: b < 0 ? smooth(0, 1.6, h.age) * (0.55 + 0.45 * grown) : 1.15 * Math.exp(-b * 1.5), disk: b < 0 ? smooth(0.1, 1.3, h.age) * (h.shut < 0 ? 1 + 0.5 * h.fed : 1 + 2 * h.shut) : 0,
          shock: b < 0 ? 0 : (9 + 190 * (1 - Math.exp(-b * 1.15))) * h.size, punch: b < 0 ? 0 : Math.exp(-b * 1.5),
          flash: b < 0 ? 0.35 * Math.exp(-h.age * 7) : (2.4 * Math.exp(-b * 10) + 0.42 * Math.exp(-b * 2.4)) / h.size,
        };
        if (s.radius > 0.02 || s.dark > 0.01 || s.flash > 0.004 || s.punch > 0.01) lens.draw(f, vp, kit.depth(), s);
      }
    },
  };

  return {
    id: 'hole', drawables: [picture],
    use(at, first, f) {
      if (first) { open(at, f); return; }
      const h = live[live.length - 1];
      if (h && h.shut < 0) h.held = true;
    },
    update(f) {
      const w = f.sim.world, dt = f.dt;
      for (let i = live.length - 1; i >= 0; i--) {
        const h = live[i], r = radius(h), k = h.blown < 0 && h.shut < 0 ? smooth(0, 1.2, h.age) : 0;
        h.age += dt; h.fed *= Math.exp(-dt * 2.5);
        if (h.shut < 0 && (h.age > LONGEST || (!h.held && h.age > SHOW))) h.shut = 0;
        else if (h.shut >= 0 && h.blown < 0 && (h.shut += dt) > SHUT) burst(h, f);
        else if (h.blown >= 0 && (h.blown += dt) > AFTER) { live.splice(i, 1); continue; }
        h.held = false;
        if (k > 0) {
          if (h.wet) w.press(h.dir, 30 * h.size, -16 * k * h.size); else { w.lift(h.dir, 24 * h.size, -3.0 * k, dt); w.strip(h.dir, 25 * h.size, k, 0.06); }
          while (chunks.ready && !h.wet && h.age > h.next) { h.next += (h.torn < 5 ? 0.09 : 0.075) / Math.min(1.6, h.size); tear(h, f); }
          for (const t of kit.uproot(h.dir, 26 * h.size * smooth(0, 2.5, h.age))) kit.debris.toss('tree', t.pos, mul(h.dir, rnd(3, 8)), t.size);
          for (const t of kit.wreck(h.dir, 24 * h.size * smooth(0.6, 3, h.age))) { kit.debris.toss('roof', t.pos, mul(h.dir, rnd(6, 10)), t.size); for (let j = 0; j < 8; j++) kit.debris.toss(j % 3 ? 'plank' : 'stone', mad(t.pos, h.dir, rnd(0, t.size)), mad([rnd(-4, 4), rnd(-4, 4), rnd(-4, 4)], h.dir, rnd(3, 10)), rnd(0.8, 2.4)); }
          kit.emit({ kind: h.wet ? SPRAY : DUST, shape: DISC, count: 70 * k * dt * h.size, pos: h.dir, size: 25 * h.size, vel: Z, spread: 0.8, up: 5, out: -5, life: 3, scale: 1.3 * h.size });
        }
        const out = smooth(0.25, 0.8, f.zoom); // from space a wide light would fill the haze before the hole and wash its black out
        if (h.blown < 0) f.lights.push({ pos: h.pos, color: mul([1, 0.70, 0.48], 2.8 * smooth(0.1, 1.5, h.age) * Math.min(1, r / (6 * h.size)) * (1 + 0.6 * h.fed) * (1 - 0.6 * out)), radius: 230 * h.size * (1 - 0.72 * out) });
        else {
          if (h.blown < 3) f.lights.push({ pos: h.pos, color: mul([0.86, 0.74, 1], (2.6 / h.size) * Math.exp(-h.blown * 8)), radius: 210 * h.size });
          // The wound: burnt dark, and for a while something violet glows at the bottom of it.
          if (h.blown < 1 && !h.wet) w.strip(h.dir, 27 * h.size, 1, 0.5);
          f.lights.push({ pos: mul(h.dir, h.base + 2 * h.size), color: mul([0.46, 0.24, 1], 1.5 * smooth(0.2, 1.5, h.blown) * smooth(AFTER, 5, h.blown)), radius: 38 * h.size });
        }
      }
      if (slabs.length) { for (let i = slabs.length - 1; i >= 0; i--) if (!move(slabs[i], f, dt)) slabs.splice(i, 1); chunks.upload(); }
    },
    omens(): Omen[] {
      return live.map((h) => ({
        kind: 'hole', dir: h.dir, pos: h.pos, radius: 26 * h.size, reach: 130 * h.size, age: h.age,
        power: h.blown < 0 ? smooth(0, 0.3, h.age) : Math.max(smooth(1.3, 0.05, h.blown), 0.2 * smooth(AFTER, 4, h.blown)), phase: h.blown < 1.5 ? 'now' : 'after',
        // Loose things float up and circle below the hole, higher the longer it lasts; they never quite arrive. The burst throws them out.
        pull: h.blown > 0.5 ? undefined : (p) => {
          const rel = sub(p, h.pos), d = len(rel), away = mul(rel, 1 / Math.max(d, 1)), up = norm(p), side = tangent(rel, h.dir), rho = len(side), reach = smooth(46 * h.size, 22 * h.size, rho);
          if (h.blown >= 0) return mul(away, 120 * smooth(90 * h.size, 10, d));
          const alt = len(p) - h.base, hang = 4 + (h.height * 0.62 - 4) * smooth(0.5, 5, h.age), k = reach * strength(h), climb = clamp((hang - alt) * 1.1, -9, 13);
          return mad(mad(mul(up, k * (14 + climb)), cross(h.dir, norm(side)), k * 7), side, (-k * 6) / Math.max(4, rho));
        },
      }));
    },
  };
};

/** Two axes along the ground. */
function frame(up: Vec3): [Vec3, Vec3] { const x = norm(cross(up, Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])); return [x, cross(up, x)]; }
const add3 = (o: Vec3, a: Vec3, s: number, b: Vec3, t: number): Vec3 => mad(mad(o, a, s), b, t);
