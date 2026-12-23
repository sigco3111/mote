/**
 * Loose things in the air: planks, pieces of roof, uprooted trees, boats, fences, barrels, stones. Every one is a rigid body on the CPU
 * (true tumbling, Omen.pull, drag that knows a flat side from an edge, bouncing on the live ground, floating on the live water) and an instance
 * of a mesh that wears the same materials as the villages and forests it was torn from.
 */
import { type Drawable, type Frame, GRAVITY, R, type Renderer } from '../contracts';
import { MAT } from '../flora/bake';
import type { Flora } from '../flora/flora';
import { boat, Build, PAINT, YARD } from '../flora/housegen';
import { Mesh, MESH_IN, MeshBuilder, rng, Shader, Stream } from '../flora/kit';
import { CLOD, DISC, DUST, SPRAY } from '../fx/particles';
import type { GL } from '../gl/gl';
import { add, clamp, cross, dot, len, mad, mul, norm, sub, type Mat4, type Vec3 } from '../math';
import { type Kit, pullAt, rnd } from './kit';
import { prime } from './prime';

export type Loose = 'plank' | 'roof' | 'tree' | 'boat' | 'stone' | 'fence' | 'barrel';
type Quat = [number, number, number, number];

const MOST = 260, LIFE = 25, FLOATS = 12;

/** How a shape behaves. Lengths in mesh units; `dim` mesh units make up the size asked for. */
interface Model {
  mesh: Mesh | null; near: Mesh | null; tree: boolean; dim: number; com: Vec3; pts: Vec3[]; inertia: Vec3;
  axis: Vec3; // across its broad side: the way it is thinnest (a tree: along the trunk)
  drag: number; flat: number; // air resistance 1/m broadside, and how much of it is left edge-on
  bounce: number; floats: number;
}
interface Body {
  m: Model; kind: Loose; pos: Vec3; vel: Vec3; q: Quat; w: Vec3; k: number; size: number; seed: number; age: number;
  still: number; sink: number; h: number; water: number; n: Vec3; look: number; lost: number; wet: boolean; landed: boolean;
  from: Vec3; home?: { t: number; T: number; at: Vec3; lift: number; w: Vec3; fresh?: boolean }; // where it was torn off; time turns back for it (the power of mending)
}

const spin = (q: Quat, v: Vec3): Vec3 => {
  const u: Vec3 = [q[0], q[1], q[2]], t = mul(cross(u, v), 2);
  return add(mad(v, t, q[3]), cross(u, t));
};
const back = (q: Quat, v: Vec3): Vec3 => spin([-q[0], -q[1], -q[2], q[3]], v);

const VS = `#version 300 es
precision highp float; precision highp int; ${MESH_IN}
layout(location=5) in vec4 iP; layout(location=6) in vec4 iQ; layout(location=7) in vec4 iS; // place + scale, turn, seed + leaves lost + speed + kind
uniform mat4 uVP; uniform float uTree, uT; out vec3 vP, vN; out vec2 vUv; out vec4 vA; flat out vec4 vB; flat out vec3 vPaint;
vec3 turn(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
vec3 pick(vec3 a, vec3 b, vec3 c, vec3 d, float r) { return r < 0.25 ? a : r < 0.5 ? b : r < 0.75 ? c : d; }
void main() {
  vec3 p = turn(iQ, aPos * iP.w), n = turn(iQ, aNrm.xyz); float leaf = uTree * aA.w;
  // Foliage thrashes in the wind of its own flight; limbs whip.
  float s = clamp(iS.z * 0.05, 0.0, 1.0); p += uTree * (n * aA.y * 0.35 * s * sin(uT * (9.0 + aA.z * 5.0) + aA.z * 6.3) + n * leaf * aB.z * 0.10 * s * sin(uT * (21.0 + 9.0 * aA.z) + aA.z * 40.0)) * iP.w;
  vP = iP.xyz + p; vN = n; vUv = aUv; vA = vec4(aA.x, leaf, uTree > 0.5 ? aB.w : aA.z, leaf * smoothstep(aB.y - 0.15, aB.y + 0.15, iS.y));
  int slot = uTree > 0.5 ? 0 : int(aB.y * 255.0 + 0.5); float a = fract(iS.x * 7.13), b = fract(iS.x * 23.7); vec3 c = vec3(1.0);
  if (slot == 2) c = pick(vec3(0.32, 0.62, 0.72), vec3(0.95, 0.36, 0.22), vec3(0.4, 0.66, 0.42), vec3(1.25, 0.95, 0.45), b) * 1.15;
  else if (slot == 3) c = pick(vec3(0.95, 0.88, 0.85), vec3(1.25, 0.8, 0.62), vec3(0.72, 0.8, 0.95), vec3(1.05, 1.0, 0.8), a);
  else if (slot == 4) c = vec3(1.1, 1.0, 0.85);
  vPaint = c; vB = vec4(floor(aB.x * 255.0 + 0.5), float(slot), iS.x, iS.z); gl_Position = uVP * vec4(vP, 1.0);
}`;
const HEAD = `in vec3 vP, vN; in vec2 vUv; in vec4 vA; flat in vec4 vB; flat in vec3 vPaint; uniform highp sampler2DArray uAtA, uAtB;
float cut(vec4 c) { vec2 q = max(abs(dFdx(vUv)), abs(dFdy(vUv))) * 512.0; return c.a * (1.0 + 0.2 * max(0.0, log2(max(q.x, q.y) + 1e-4) - 1.1)); }`;
const FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int; ${lit}
${HEAD} uniform highp sampler3D uNoise; out vec4 o;
void main() {
  float leaf = vA.y; vec3 k = vec3(vUv, vB.x); vec4 c = texture(uAtA, k, -leaf), m = texture(uAtB, k, -leaf);
  if (leaf > 0.5 && cut(c) < 0.38 + vA.w * 0.9) discard;
  vec3 N = normalize(vN); if (!gl_FrontFacing && leaf < 0.5) N = -N;
  vec3 dx = dFdx(vP), dy = dFdy(vP); vec2 ux = dFdx(vUv), uy = dFdy(vUv); vec3 px = cross(dy, N), py = cross(N, dx), T = px * ux.x + py * uy.x, B = px * ux.y + py * uy.y; float iv = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12));
  vec2 t = m.xy * 2.0 - 1.0; vec3 n = normalize(N + (T * t.x + B * t.y) * iv * 0.9), a = c.rgb * c.rgb;
  if (vB.y > 0.5) { vec3 g = vec3(dot(a, vec3(0.3, 0.5, 0.2))); a = vB.y > 1.5 && vB.y < 2.5 ? mix(a, g * vPaint * 1.35, 0.7) : a * vPaint; }
  a *= 0.74 + 0.52 * vA.z; float rough = clamp(m.z, 0.4, 0.95);
  if (leaf > 0.5) { a *= 1.1; rough = 0.97; } else a *= 0.8 + 0.4 * texture(uNoise, vP * 0.0 + vec3(vUv * 0.21, vB.z)).r;
  vec3 col = litSurface(vP, n, a, rough, leaf * 0.7, vA.x * mix(m.a * 0.5 + 0.5, 1.0, leaf));
  o = vec4(applyAir(col, vP), clamp(1.0 - vB.w * 0.5, 0.0, 0.9));
}`;
const FS_DEPTH = `#version 300 es
precision highp float; precision highp int; ${HEAD}
void main() { if (vA.y > 0.5 && cut(texture(uAtA, vec3(vUv, vB.x))) < 0.38 + vA.w * 0.9) discard; }`;

/** A sheet of shingled roof, torn out of its house: ragged outline, boards below, broken rafters. */
function roofPiece(seed: number): MeshBuilder {
  const r = rng(seed), b = new Build(r), NX = 7, NZ = 5, W = 2.6, D = 1.9, T = 0.07, tone = 0.35 + 0.4 * r();
  const at = (i: number, j: number, y: number): Vec3 => [(i / NX - 0.5) * W, y + 0.05 * Math.sin(i * 1.3 + seed) * Math.cos(j * 0.9), (j / NZ - 0.5) * D];
  const here = Array.from({ length: NX * NZ }, (_, c) => { const i = c % NX, j = Math.floor(c / NX), e = Math.max(Math.abs((i + 0.5) / NX - 0.5), Math.abs((j + 0.5) / NZ - 0.5)) * 2; return e < 0.55 || r() > (e - 0.45) * 0.95; });
  const on = (i: number, j: number): boolean => i >= 0 && j >= 0 && i < NX && j < NZ && here[j * NX + i];
  for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
    if (!on(i, j)) continue;
    const lift = r() < 0.12 ? 0.05 : 0, y = T / 2, A = at(i, j, y), B = at(i + 1, j, y), C = at(i + 1, j + 1, y + lift), E = at(i, j + 1, y + lift), a = at(i, j, -y), c = at(i + 1, j, -y), d = at(i + 1, j + 1, -y), e = at(i, j + 1, -y);
    b.use(MAT.shingle, PAINT.roof, tone + (r() - 0.5) * 0.25).ao(1).quad(E, C, B, A, undefined, i * 0.2, j * 0.2);
    b.use(MAT.planks, 0, 0.35).ao(0.7).quad(a, c, d, e, undefined, i * 0.29, j * 0.29);
    b.use(MAT.planks, 0, 0.6).ao(0.85);
    if (!on(i, j - 1)) b.quad(A, B, c, a); if (!on(i, j + 1)) b.quad(C, E, e, d); if (!on(i - 1, j)) b.quad(E, A, a, e); if (!on(i + 1, j)) b.quad(B, C, d, c);
  }
  for (const x of [-0.32, 0.02, 0.34]) { const l = 0.42 + 0.22 * r(), q = 0.4 + 0.25 * r(); b.use(MAT.planks, 0, 0.45).ao(0.8).bar([x * W, -T - 0.05, -D * l], [x * W + 0.05, -T - 0.05, D * q], 0.09, 0.13); }
  b.bar([-W * 0.4, -T - 0.16, -0.1], [W * 0.38, -T - 0.15, 0.02], 0.08, 0.08);
  return b.m;
}
/** One board, or two still nailed together; an end is splintered. */
function plank(seed: number): MeshBuilder {
  const r = rng(seed), b = new Build(r), n = seed % 3 === 2 ? 3 : 1;
  for (let i = 0; i < n; i++) {
    const x = (i - (n - 1) / 2) * 0.21, l0 = 0.5 + 0.1 * r(), l1 = 0.42 + 0.12 * r();
    b.use(MAT.planks, seed % 4 === 1 ? PAINT.trim : 0, 0.3 + 0.5 * r()).bar([x, 0, -l0 * 2], [x + 0.02, 0.01, l1 * 2], 0.19, 0.045);
    for (let s = 0; s < 3; s++) { const u = x - 0.06 + s * 0.06; b.use(MAT.planks, 0, 0.9).bar([u, 0.005, l1 * 2 - 0.03], [u + (r() - 0.5) * 0.05, 0.01, l1 * 2 + 0.1 + 0.28 * r()], 0.045, 0.03, [0, 1, 0], 0); }
  }
  if (n > 1) for (const z of [-0.6, 0.5]) b.use(MAT.planks, 0, 0.4).bar([-0.34, -0.045, z], [0.34, -0.045, z + 0.08], 0.12, 0.045);
  return b.m;
}
function stone(seed: number): MeshBuilder {
  const r = rng(seed), m = new MeshBuilder(), N = 9, S = 14, cut = Array.from({ length: 11 }, () => ({ n: norm([r() - 0.5, r() - 0.5, r() - 0.5]), d: 0.32 + 0.16 * r() }));
  m.A = [1, 0, 0.5, 0]; m.B = [MAT.rock / 255, 0, 0, 0];
  for (let j = 0; j <= N; j++) for (let i = 0; i <= S; i++) {
    const a = (i / S) * 2 * Math.PI, e = (j / N) * Math.PI, d: Vec3 = [Math.sin(e) * Math.cos(a), Math.cos(e), Math.sin(e) * Math.sin(a)];
    let l = 0.52; for (const c of cut) { const k = dot(d, c.n); if (k > 0.05) l = Math.min(l, c.d / k); }
    m.vert([d[0] * l, d[1] * l * 0.8, d[2] * l * 0.92], d, (i / S) * 2, j / N);
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < S; i++) { const a = j * (S + 1) + i, b = a + S + 1; m.quad(a, a + 1, b + 1, b); }
  m.smooth();
  return m;
}

export class Debris {
  readonly drawables: Drawable[] = [];
  private readonly models: Record<Loose, Model[]> = { plank: [], roof: [], tree: [], boat: [], stone: [], fence: [], barrel: [] };
  private bodies: Body[] = [];
  private kit: Kit | null = null;
  private main: Shader | null = null;
  private depth: Shader | null = null;
  private stream: Stream | null = null;
  private data = new Float32Array(MOST * FLOATS);
  private order: Array<{ m: Model; near: boolean; from: number; n: number }> = [];
  private puffs = 0;
  /** What is lying or flying about right now. */
  get count(): number { return this.bodies.length; }

  constructor(private readonly gl?: GL, private readonly r?: Renderer, private readonly flora?: Pick<Flora, 'atlas' | 'trees'>) {
    this.drawables.push({
      name: 'debris',
      shadow: (f, m) => this.draw(f, m, true),
      opaque: (f, m) => this.draw(f, m, false),
    });
  }

  /** Shapes and shaders; called once while the powers are loading (their shaders are compiled together). */
  prepare(kit: Kit): void {
    const { gl, r, flora } = this;
    if (this.kit || !gl || !r || !flora) return;
    this.kit = kit;
    this.stream = new Stream(gl);
    this.main = new Shader(gl, VS, FS(r.litGlsl), 'debris'); this.depth = new Shader(gl, VS, FS_DEPTH, 'debris.depth'); prime(gl, [this.main, this.depth]);
    const make = (kind: Loose, m: MeshBuilder, o: { drag: number; flat: number; bounce: number; floats: number }): void => {
      const lo: Vec3 = [1e9, 1e9, 1e9], hi: Vec3 = [-1e9, -1e9, -1e9];
      for (let i = 0; i < m.pos.length; i++) { lo[i % 3] = Math.min(lo[i % 3], m.pos[i]); hi[i % 3] = Math.max(hi[i % 3], m.pos[i]); }
      const h = mul(sub(hi, lo), 0.5), com = mul(add(hi, lo), 0.5), pts: Vec3[] = [], thin = Math.min(...h), axis: Vec3 = h[1] === thin ? [0, 1, 0] : h[0] === thin ? [1, 0, 0] : [0, 0, 1];
      for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) pts.push([x * h[0] * 0.94, y * h[1] * 0.94, z * h[2] * 0.94]);
      // A long thin board would roll about its length like a needle: that way it is given a little more weight than it has.
      const turn = [(h[1] ** 2 + h[2] ** 2) / 3, (h[0] ** 2 + h[2] ** 2) / 3, (h[0] ** 2 + h[1] ** 2) / 3], slow = turn.map((x) => Math.max(x, 0.07 * Math.max(...turn))) as unknown as Vec3;
      this.models[kind].push({ mesh: new Mesh(gl, m), near: null, tree: false, dim: 2 * Math.max(...h), com, pts, axis, inertia: slow, ...o });
    };
    for (let i = 0; i < 4; i++) make('plank', plank(11 + i), { drag: 0.034, flat: 0.25, bounce: 0.34, floats: 1 });
    for (let i = 0; i < 3; i++) make('roof', roofPiece(31 + i), { drag: 0.030, flat: 0.22, bounce: 0.18, floats: 1 });
    for (let i = 0; i < 2; i++) make('stone', stone(51 + i), { drag: 0.004, flat: 1, bounce: 0.3, floats: 0 });
    make('boat', boat(5, false), { drag: 0.014, flat: 0.5, bounce: 0.22, floats: 1.6 }); make('boat', boat(8, true), { drag: 0.018, flat: 0.5, bounce: 0.22, floats: 1.6 });
    make('fence', YARD.fence(rng(71)), { drag: 0.026, flat: 0.4, bounce: 0.25, floats: 1 });
    make('barrel', YARD.barrel(rng(72)), { drag: 0.012, flat: 1, bounce: 0.42, floats: 1.3 });
    for (let i = 0; i < flora.trees.count; i++) {
      const mid = flora.trees.model(i, false), size = flora.trees.size(i);
      if (!mid || !size) continue;
      // A tree is heavy at the foot and soft at the crown: it turns about a point low in the trunk and lands on its boughs.
      const H = size.height, w = size.radius * 0.42, pts: Vec3[] = [[0, H, 0]];
      for (let k = 0; k < 4; k++) { const a = k * 1.571 + 0.4; pts.push([Math.cos(a) * w, H * 0.66, Math.sin(a) * w], [Math.cos(a) * 0.55, -0.1, Math.sin(a) * 0.55]); }
      const com: Vec3 = [0, H * 0.38, 0];
      this.models.tree.push({ mesh: mid, near: flora.trees.model(i, true), tree: true, dim: H, com, pts: pts.map((p) => sub(p, com)), axis: [0, 1, 0], inertia: [H * H * 0.075, H * H * 0.012, H * H * 0.075], drag: 0.013, flat: 0.6, bounce: 0.12, floats: 1 });
    }
  }

  /** Throw one thing. size = metres across (tree: height). It tumbles, obeys Omen.pull, falls, bounces, lies about for a while and fades. */
  toss(kind: Loose, pos: Vec3, vel: Vec3, size: number): void {
    const list = this.models[kind];
    if (!list.length || !(size > 0) || !pos.concat(vel).every(Number.isFinite)) return;
    if (this.bodies.length >= MOST) { // the one that has been lying longest makes room
      let k = 0, best = -1;
      this.bodies.forEach((b, i) => { const v = b.age + (b.still > 0.5 ? 100 : 0); if (v > best) { best = v; k = i; } });
      this.bodies.splice(k, 1);
    }
    let m = list[Math.floor(Math.random() * list.length)];
    if (kind === 'tree') { // models come in fours: shore, meadow, forest, high slopes
      const h = len(pos) - R, zone = h < 4 ? 0 : h > 26 ? 3 : Math.random() < 0.4 ? 1 : 2, some = list.filter((_, i) => Math.floor(i / 3) === zone);
      if (some.length) m = some[Math.floor(Math.random() * some.length)];
    }
    const up = norm(pos), side = norm(cross(up, Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    // Trees and boats start upright, the rest any way round.
    const a = Math.random() * 6.283, y: Vec3 = kind === 'tree' || kind === 'boat' ? up : norm([rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)]), x = norm(cross(y, Math.abs(dot(y, side)) < 0.9 ? side : up)), z = cross(x, y), xr = add(mul(x, Math.cos(a)), mul(z, Math.sin(a)));
    const flip = kind === 'tree' ? 1.4 : kind === 'boat' ? 2 : kind === 'stone' ? 4 : 6;
    this.bodies.push({
      m, kind, pos: kind === 'tree' ? mad(pos, up, (m.com[1] * size) / m.dim) : [...pos], vel: [...vel], q: frameQuat(xr, y, cross(xr, y)), w: [rnd(-flip, flip), rnd(-flip, flip), rnd(-flip, flip)], k: size / m.dim, size,
      seed: Math.random(), age: 0, still: 0, sink: 0, h: 0, water: 0, n: up, look: 0, lost: 0, wet: false, landed: false, from: [...pos],
    });
  }

  /** Time turns back within `radius` m (call it again while the ring grows): what lies there, or was torn from there, flies home, slowly at first, fast at the end. Returns how many set off just now. */
  mend(dir: Vec3, radius: number): number {
    const d = norm(dir), c = Math.cos(Math.min(3, radius / R)); let n = 0;
    for (const b of this.bodies) {
      if (b.home || (dot(norm(b.pos), d) < c && dot(norm(b.from), d) < c)) continue;
      const way = len(sub(b.from, b.pos)); b.sink = 0; b.still = 0; n++;
      b.home = { t: 0, T: clamp(way / 32, 1.4, 2.8) * rnd(0.9, 1.15), at: [...b.pos], lift: 2.5 + Math.min(15, way * 0.24) * rnd(0.7, 1.2), w: mul(norm([rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)]), b.m.tree ? 2.2 : 7) };
    }
    return n;
  }

  /** Something that time brings back: it comes up out of the ground at `at`, turns over in the air and is gone where it belongs, at `to`, after T seconds. */
  recall(kind: Loose, at: Vec3, to: Vec3, size: number, T: number, lift: number): void {
    const was = this.bodies[this.bodies.length - 1]; this.toss(kind, at, [0, 0, 0], size); const b = this.bodies[this.bodies.length - 1]; if (!b || b === was) return;
    b.from = [...to]; b.home = { t: 0, T, at: [...b.pos], lift, w: mul(norm([rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)]), rnd(3, 7)), fresh: true };
  }

  update(f: Frame): void {
    this.puffs = 0;
    const steps = Math.min(4, Math.max(1, Math.ceil(f.dt / 0.018))), h = f.dt / steps, list = this.bodies;
    if (f.dt <= 0 || !list.length) return;
    const pulls = f.omens.filter((o) => o.pull && o.power > 0);
    for (let i = list.length - 1; i >= 0; i--) {
      const b = list[i], d = norm(b.pos);
      b.age += f.dt;
      if (b.home) {
        const g = b.home, was = b.pos; g.t += f.dt / g.T; if (g.t >= 1) { list.splice(i, 1); continue; }
        const e = g.t ** 2.2, s = add(mul(g.at, 1 - e), mul(b.from, e)), high = len(g.at) * (1 - e) + len(b.from) * e + g.lift * Math.sin(Math.PI * g.t ** 1.25);
        b.pos = mul(norm(s), high); b.vel = mul(sub(b.pos, was), 1 / f.dt); turnBy(b.q, mul(g.w, Math.sin(Math.PI * Math.min(1, g.t * 1.1 + 0.05))), f.dt); continue;
      }
      // The ground below: always when it is near, now and then when high up or asleep.
      if (--b.look <= 0) {
        const g = f.sim.ground(d), clear = len(b.pos) - R - g.h - b.size - Math.abs(dot(b.vel, d)) * 0.2;
        if (b.still > 0.6 && !b.wet) b.pos = mad(b.pos, d, g.h - b.h); // carried by rising or sinking land
        b.h = g.h; b.water = Math.max(0, g.water); b.n = g.normal; b.look = b.still > 0.6 ? 6 : clear > 6 ? 5 : clear > 0 ? 2 : 1;
      }
      const a = pulls.length && (b.still < 0.6 || (f.index + i) % 6 === 0) ? pullAt(pulls, b.pos) : ([0, 0, 0] as Vec3), force = len(a);
      if (b.still > 0.6 && force > 9 && b.sink <= 0) b.still = 0;
      if (b.still <= 0.6) for (let s = 0; s < steps; s++) this.step(b, a, force, h);
      if (b.m.tree) b.lost = Math.min(0.75, b.lost + f.dt * Math.max(0, len(b.vel) - 12) * 0.0022);
      if ((b.age > LIFE && b.still > 0.6) || b.age > LIFE * 2.2 || b.sink > 0) b.sink += f.dt / 3.5;
      if (b.sink >= 1 || !Number.isFinite(b.pos[0] + b.q[0] + b.vel[0]) || len(b.pos) > R + 900) list.splice(i, 1);
    }
  }

  private step(b: Body, a: Vec3, force: number, h: number): void {
    const m = b.m, up = norm(b.pos), top = R + b.h, alt = len(b.pos) - top, k2 = b.k * b.k;
    // Air: a plate is held back by its broad side only, which makes boards glide, stall and flutter.
    const sp = len(b.vel), broad = spin(b.q, m.axis), vn = dot(b.vel, broad), thin = m.drag * Math.sqrt(Math.min(4, 2.2 / Math.max(b.size, 0.5)));
    let acc = mad(mad(a, up, -GRAVITY), b.vel, -thin * m.flat * sp);
    acc = mad(acc, broad, -thin * (1 - m.flat) * vn * sp);
    if (m.flat < 0.5 && sp > 2) b.w = mad(b.w, cross(broad, b.vel), clamp(vn * 0.018, -0.4, 0.4) * h);
    if (force > 6) { const g = Math.min(2.4, force * 0.05); b.w = add(b.w, mul([rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)], g * Math.sqrt(h) * 1.6)); } // gusts
    const under = b.water > 0.15 ? top + b.water - len(b.pos) : -1;
    b.wet = b.water > 0.15 && under > -0.2 * b.size;
    if (under > -0.15 * b.size && b.water > 0.15) { // afloat, or sinking if it is a stone
      const deep = clamp(0.5 + under / Math.max(0.25, 0.3 * b.size), 0, 1), slow = Math.exp(-h * (1.2 + 2.2 * deep));
      acc = mad(acc, up, GRAVITY * (m.floats > 0 ? 2.0 * deep * Math.min(1.3, m.floats) : 0.35 * deep));
      b.vel = mul(b.vel, slow); b.w = mul(b.w, slow);
      if (!m.tree) b.w = mad(b.w, cross(broad, dot(broad, up) < 0 ? mul(up, -1) : up), 3 * h * deep); // comes to lie flat
    }
    b.vel = mad(b.vel, acc, h); b.pos = mad(b.pos, b.vel, h);
    // Free rotation of an uneven body: the axis wanders by itself (Euler's equations).
    const I = m.inertia, l = back(b.q, b.w), gy: Vec3 = [((I[1] - I[2]) * l[1] * l[2]) / I[0], ((I[2] - I[0]) * l[2] * l[0]) / I[1], ((I[0] - I[1]) * l[0] * l[1]) / I[2]];
    const fast = m.tree ? 5 : 13, w1 = add(l, mul(gy, h)), lw = len(w1), ww = lw > fast ? mul(w1, fast / lw) : w1;
    b.w = mul(spin(b.q, ww), Math.exp(-h * (0.12 + sp * 0.004)));
    turnBy(b.q, b.w, h);
    // Ground.
    if (alt > b.size * 1.1) { b.still = 0; return; }
    const g0 = mul(up, top), at = b.m.pts;
    let deepest = 0, hit = 0;
    for (const p0 of at) {
      const arm = mul(spin(b.q, p0), b.k), depth = -dot(sub(add(b.pos, arm), g0), b.n);
      if (depth <= 0) continue;
      deepest = Math.max(deepest, depth);
      const v = add(b.vel, cross(b.w, arm)), into = dot(v, b.n);
      if (into >= 0) continue;
      const heavy = (n: Vec3): number => { const t = back(b.q, cross(arm, n)), u: Vec3 = [t[0] / (I[0] * k2), t[1] / (I[1] * k2), t[2] / (I[2] * k2)]; return 1 / (1 + dot(cross(spin(b.q, u), arm), n)); };
      const push = (n: Vec3, j: number): void => { b.vel = mad(b.vel, n, j); const t = back(b.q, cross(arm, mul(n, j))); b.w = add(b.w, spin(b.q, [t[0] / (I[0] * k2), t[1] / (I[1] * k2), t[2] / (I[2] * k2)])); };
      const jn = -(1 + (into < -1.6 ? m.bounce : 0)) * into * heavy(b.n);
      push(b.n, jn); hit = Math.max(hit, -into);
      const slip = mad(v, b.n, -into), s = len(slip);
      if (s > 0.02) { const t = mul(slip, -1 / s); push(t, Math.min(0.62 * jn, s * heavy(t))); }
    }
    if (deepest > 0) b.pos = mad(b.pos, b.n, deepest * 0.6);
    if (hit > 5 && this.puffs < 5 && this.kit) { // it strikes
      this.puffs++;
      const at0 = mul(up, top + b.water), wet = b.water > 0.2, q = Math.min(1, b.size / 4) * Math.min(1, hit / 16);
      if (wet) { this.kit.emit({ kind: SPRAY, shape: DISC, count: 40 + 160 * q, pos: at0, size: b.size * 0.4, vel: [0, 0, 0], spread: 1.5, up: 5 + 6 * q, out: 3, life: 1.3, scale: 0.35 + 0.4 * q }); if (!b.landed) this.kit.bus.emit('splash', { pos: at0, size: Math.min(3, b.size * 0.5) }); }
      else { this.kit.emit({ kind: DUST, shape: DISC, count: 5 + 14 * q, pos: at0, size: b.size * 0.4, vel: mul(b.vel, 0.15), spread: 1.2, up: 2.2, out: 2.4, life: 2.6, scale: 0.7 + 0.8 * q }); this.kit.emit({ kind: CLOD, shape: DISC, count: 8 + 40 * q, pos: at0, size: b.size * 0.3, vel: mul(b.vel, 0.2), spread: 1.5, up: 4.5, out: 2.5, life: 1.6, scale: 0.06 }); }
      b.landed = true;
    }
    if (deepest > 0 || b.wet) {
      // What hardly moves any more is left in peace, or thin boards would rattle for ever.
      const calm = deepest > 0 && len(b.vel) < 0.8 && len(b.w) < 3.5, drag = Math.exp(-h * (calm ? 9 : deepest > 0 ? 1.6 : 0.3)); b.w = mul(b.w, drag); if (calm) b.vel = mul(b.vel, Math.exp(-h * 4));
      // A sheet, a boat or a tree that is left standing on its edge topples over before it may rest.
      const lean = dot(broad, b.n), stands = m.tree ? Math.abs(lean) > 0.5 : m.flat < 0.6 && Math.abs(lean) < 0.8;
      if (stands && deepest > 0) {
        const flat = norm(mad(broad, b.n, -lean)), axis = m.tree ? cross(broad, flat) : cross(broad, lean < 0 ? mul(b.n, -1) : b.n), l = len(axis);
        b.w = l > 0.05 ? mad(b.w, axis, (16 * h) / l) : add(b.w, mul([rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)], 0.4));
      }
      if (force < 9 && len(b.vel) < 0.55 && len(b.w) < 0.6 && !b.wet) b.still += stands ? h * 0.12 : h; else b.still = Math.max(0, b.still - h);
    }
  }

  /** Sort the bodies by mesh into one instance buffer. */
  private pack(f: Frame): void {
    this.order.length = 0;
    const eye = f.cam.pos, sets = new Map<Mesh, { m: Model; near: boolean; list: Body[] }>();
    for (const b of this.bodies) {
      const near = b.m.near !== null && len(sub(b.pos, eye)) < 26, mesh = near ? b.m.near : b.m.mesh;
      if (!mesh) continue;
      let s = sets.get(mesh); if (!s) sets.set(mesh, (s = { m: b.m, near, list: [] }));
      s.list.push(b);
    }
    let n = 0;
    for (const s of sets.values()) {
      this.order.push({ m: s.m, near: s.near, from: n, n: s.list.length });
      for (const b of s.list) {
        const up = norm(b.pos), e = b.sink * b.sink * (3 - 2 * b.sink), p = mad(sub(b.pos, mul(spin(b.q, b.m.com), b.k)), up, -e * (b.m.tree ? 1.6 : Math.min(1.2, b.size * 0.6)));
        this.data.set([p[0], p[1], p[2], b.k * (1 - 0.35 * e) * (b.home ? Math.min(1, (1 - b.home.t) * 14, b.home.fresh ? b.home.t * 9 : 1) : 1), b.q[0], b.q[1], b.q[2], b.q[3], b.seed, b.lost + b.sink * 0.9, b.still > 0.6 ? 0 : len(b.vel), 0], n * FLOATS); n++;
      }
    }
    this.stream!.set(this.data, n * FLOATS);
  }

  private packed = -1;
  private draw(f: Frame, vp: Mat4, shadow: boolean): void {
    if (!this.bodies.length || !this.stream || !this.main || !this.depth || !this.kit || !this.flora) return;
    const gl = this.kit.gl, p = (shadow ? this.depth : this.main).use() as Shader;
    if (this.packed !== f.index) { this.packed = f.index; this.pack(f); }
    if (!shadow) { this.kit.renderer.bindLit(p, f); p.tex('uNoise', 2, this.kit.noise, gl.TEXTURE_3D); }
    p.m4('uVP', vp).f('uT', f.time % 1000).tex('uAtA', 6, this.flora.atlas.a, gl.TEXTURE_2D_ARRAY).tex('uAtB', 7, this.flora.atlas.b, gl.TEXTURE_2D_ARRAY);
    gl.disable(gl.CULL_FACE);
    for (const o of this.order) { const mesh = o.near ? o.m.near : o.m.mesh; if (!mesh) continue; p.f('uTree', o.m.tree ? 1 : 0); mesh.instance(this.stream, [4, 4, 4], o.from).draw(o.n); }
    gl.bindVertexArray(null); gl.enable(gl.CULL_FACE);
  }
}

/** Quaternion of the rotation that carries the axes onto x, y, z. */
function frameQuat(x: Vec3, y: Vec3, z: Vec3): Quat {
  const t = x[0] + y[1] + z[2];
  let q: Quat;
  if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4]; }
  else if (x[0] > y[1] && x[0] > z[2]) { const s = Math.sqrt(1 + x[0] - y[1] - z[2]) * 2; q = [s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s]; }
  else if (y[1] > z[2]) { const s = Math.sqrt(1 + y[1] - x[0] - z[2]) * 2; q = [(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s]; }
  else { const s = Math.sqrt(1 + z[2] - x[0] - y[1]) * 2; q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s]; }
  return unit(q);
}
function unit(q: Quat): Quat { const l = 1 / (Math.hypot(q[0], q[1], q[2], q[3]) || 1); q[0] *= l; q[1] *= l; q[2] *= l; q[3] *= l; return q; }
/** Turn q by the angular velocity w (world axes) for h seconds, in place. */
function turnBy(q: Quat, w: Vec3, h: number): void {
  const [x, y, z, s] = q, a = w[0] * h * 0.5, b = w[1] * h * 0.5, c = w[2] * h * 0.5;
  q[0] = x + a * s + b * z - c * y; q[1] = y + b * s + c * x - a * z; q[2] = z + c * s + a * y - b * x; q[3] = s - a * x - b * y - c * z;
  unit(q);
}
