/** What a meteor throws out: blocks that fly in arcs, tumble, land and glow in their cracks while they cool; clods between them; and a sheet of dark earth with rays over the grass. */
import { type Drawable, type Frame, R, type Renderer } from '../contracts';
import { whenReady, type GL } from '../gl/gl';
import { add, cross, dot, len, mad, mul, norm, sub, type Mat4, type Vec3 } from '../math';
import { MAT, type TexPair } from './bake';
import { FIELD_GLSL, Field, HIT_GLSL, HITS, RAYS } from './field';
import { basis, frustum, GRID_GLSL, hash01, Mesh, MESH_IN, rng, seen, Shader, Stream } from './kit';
import { boulder } from './rocks';
import { CHARRED, FALLEN, type Sites } from './sites';

const COUNT = 760, SHAPES = 4, FLOATS = 12, LIFE = 300, RINGS = 92, TURNS = 264; // the sheet has to follow every ridge of the rim, or it dips under them

const VS = `#version 300 es
precision highp float; precision highp int; ${MESH_IN} layout(location=5) in vec4 iA; layout(location=6) in vec4 iB; layout(location=7) in vec4 iC; uniform mat4 uVP; out vec3 vP, vN, vO; out vec4 vA; flat out vec4 vB; flat out vec3 vX, vY, vZ;
${FIELD_GLSL}
void main() { // iA = where it comes to rest, radius; iB = seconds in the air, height of the arc, heat, seed; iC = where it starts, age
  float age = iC.w, s = clamp(age / iB.x, 0.0, 1.0), fly = 1.0 - s, old = 1.0 - smoothstep(${LIFE - 50}.0, ${LIFE}.0, age + iB.w * 30.0); uint id = uint(iB.w * 16000000.0); vec4 r = h4(id), q = h4(id ^ 0x51f3u), sf;
  vec3 rest = iA.xyz, gn = surfNormal(rest, 1.1, sf), up = normalize(mix(iC.xyz, rest, s)), ax = normalize(rest + gn * 1.2 + (q.xyz - 0.5) * 1.3), T, B; basis(ax, T, B); float a = r.w * 6.2831853, size = iA.w * smoothstep(0.0, 0.12, age) * old; vec3 X = T * cos(a) + B * sin(a), Z = cross(X, ax);
  vec3 o = aPos * vec3(1.0, 0.62 + 0.5 * q.w, 0.7 + 0.5 * q.z) * size, p = X * o.x + ax * (o.y + size * (0.14 - 0.34 * r.y)) + Z * o.z, n = X * aNrm.x + ax * aNrm.y + Z * aNrm.z;
  if (fly > 0.0) { vec3 k = normalize(r.xyz - 0.5 + 1e-3); float w = fly * iB.x * (2.5 + 7.0 * q.y); p = spin(p, k, w); n = spin(n, k, w); X = spin(X, k, w); ax = spin(ax, k, w); Z = spin(Z, k, w); }
  float g0 = textureLod(uSurfV, iC.xyz, 0.0).r; vec3 c = up * (PR + mix(g0, sf.r, s) + 4.0 * iB.y * s * fly);
  vP = c + p; vN = normalize(n); vO = o + vec3(q.xyz) * 23.0; float cool = fly > 0.0 ? 1.0 : exp((iB.x - age) / (7.0 + 13.0 * r.x)); vA = vec4(aA.x, aA.z, iB.z * cool, fly); vB = vec4(q.x, iA.w, r.z, sf.g); vX = X; vY = ax; vZ = Z; gl_Position = uVP * vec4(vP, 1.0);
}`;
const FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int; ${lit}
in vec3 vP, vN, vO; in vec4 vA; flat in vec4 vB; flat in vec3 vX, vY, vZ; uniform highp sampler2DArray uAtA, uAtB; uniform highp sampler3D uNoise; out vec4 o;
void main() {
  vec3 N = normalize(vN), up = normalize(vP), M = vec3(dot(N, vX), dot(N, vY), dot(N, vZ)), w = pow(abs(M), vec3(4.0)); w /= w.x + w.y + w.z; vec3 q = vO / 1.3; const float K = ${MAT.rock}.0;
  vec4 a0 = texture(uAtA, vec3(q.yz, K)) * w.x + texture(uAtA, vec3(q.zx, K)) * w.y + texture(uAtA, vec3(q.xy, K)) * w.z, b0 = texture(uAtB, vec3(q.yz, K)) * w.x + texture(uAtB, vec3(q.zx, K)) * w.y + texture(uAtB, vec3(q.xy, K)) * w.z; vec2 t = b0.xy * 2.0 - 1.0;
  vec4 c0 = texture(uNoise, vO * 0.45), c1 = texture(uNoise, vO * 1.3 + 0.37), c2 = texture(uNoise, vO * 3.1); float crack = min(abs(c0.r - 0.5 + (c2.g - 0.5) * 0.1) * 1.7, abs(c1.b - 0.5 + (c2.r - 0.5) * 0.12) * 2.4), wide = 0.03 + 0.06 * vA.z, lava = smoothstep(wide, wide * 0.2, crack), near = smoothstep(0.32, 0.0, crack);
  vec3 sg = sign(M), dn = vec3(0.0, t.x, t.y) * w.x * sg.x + vec3(t.y, 0.0, t.x) * w.y * sg.y + vec3(t.x, t.y, 0.0) * w.z * sg.z, n = normalize(N + vX * dn.x + vY * dn.y + vZ * dn.z + (c2.rgb - 0.5) * 0.7);
  bool clod = vB.y < 0.3 && vB.x < 0.62; vec3 a = clod ? mix(vec3(0.045, 0.03, 0.019), vec3(0.135, 0.09, 0.055), c1.g) : mix(vec3(0.075, 0.07, 0.068), vec3(0.23, 0.205, 0.18), smoothstep(0.3, 0.7, c0.g)) * (0.4 + 1.2 * a0.a);
  a *= 1.0 - 0.75 * smoothstep(0.02, 0.0, crack - 0.012) * (clod ? 0.3 : 1.0); a = mix(a, vec3(0.016, 0.014, 0.013), 0.65 * smoothstep(0.55, 0.35, c0.b + 0.15 * c2.g) * (0.4 + 0.6 * vB.z)); a = mix(a, vec3(0.17, 0.125, 0.085), smoothstep(0.45, 0.9, dot(n, up)) * smoothstep(0.35, 0.6, c1.r) * 0.75 * (1.0 - vA.w)); // soot, then the dust that settles on top
  float h = vA.z; vec3 hot = vec3(1.0, 0.2, 0.022) * h + vec3(1.0, 0.5, 0.1) * h * h * h * 1.3, glow = hot * (lava * 7.0 + near * near * 0.55 * h) + hot * vA.w * (0.35 + 0.9 * c1.g);
  o = vec4(applyAir(litSurface(vP, n, a, 0.93, 0.0, vA.x * (0.6 + 0.4 * b0.w)) + glow, vP), 1.0);
}`;

/** The sheet of earth: a disc of rings laid over the live ground; what the shared rule does not cover is cut away. */
const SHEET_VS = `#version 300 es
precision highp float; precision highp int; uniform mat4 uVP; uniform vec4 uMe; out vec3 vP, vN; out vec2 vK;
${FIELD_GLSL}
void main() {
  int j = gl_InstanceID + (gl_VertexID & 1); float a = (float(gl_VertexID >> 1) / ${TURNS}.0 - 0.5) * 6.2831853, d = mix(0.72, 3.38, pow(float(j) / ${RINGS}.0, 1.12)), x = d * uMe.w / PR; vec3 T, B; basis(uMe.xyz, T, B);
  vec3 up = uMe.xyz * cos(x) + (T * cos(a) + B * sin(a)) * sin(x); vec4 s; vN = surfNormal(up, 0.9, s); vP = up * (PR + s.r) + vN * (0.075 + 0.0014 * distance(up * PR, uEye)); vK = vec2(s.g, s.b); gl_Position = uVP * vec4(vP, 1.0);
}`;
const SHEET_FS = (lit: string): string => `#version 300 es
precision highp float; precision highp int; ${lit}
${GRID_GLSL}${HIT_GLSL}
in vec3 vP, vN; in vec2 vK; uniform highp sampler3D uNoise; uniform int uI; out vec4 o;
/** Height of the crumbs, m: clods a hand wide, smaller ones between them, grit. */
float crumbs(vec3 p) { return texture(uNoise, p * 0.55).a * 0.062 + texture(uNoise, p * 1.7 + 0.31).a * 0.028 + texture(uNoise, p * 5.3 + 0.7).a * 0.010; }
void main() {
  if (vK.x > 0.12 || vK.y > 0.35) discard; vec3 up = normalize(vP); vec4 a = texture(uNoise, vP * 0.16), b = texture(uNoise, vP * 0.71), c = texture(uNoise, vP * 2.9), e = texture(uNoise, vP * 9.0);
  float k = soilOf(uHit[uI], uHitK[uI], up), cover = k * 1.5 + (a.g - 0.5) * 0.9 + (b.r - 0.5) * 1.1 + (c.g - 0.5) * 0.9 + (e.r - 0.5) * 0.5 - 0.55; if (cover < 0.0) discard;
  vec3 N = normalize(vN), T, B; basis(N, T, B); float d = distance(vP, uCam), st = max(0.012, d * 0.0016), h = crumbs(vP), near = smoothstep(60.0, 12.0, d);
  vec2 g = vec2(crumbs(vP + T * st), crumbs(vP + B * st)) - h; vec3 n = normalize(N - (T * g.x + B * g.y) / st * (0.55 + 0.45 * near) + ((b.rgb - 0.5) * 0.45 + (c.rgb - 0.5) * 0.35));
  float top = smoothstep(0.04, 0.078, h), gap = smoothstep(0.03, 0.062, h); // dry on top, dark and damp in between
  vec3 s = mix(vec3(0.036, 0.025, 0.017), vec3(0.088, 0.061, 0.04), 0.65 * top + 0.35 * smoothstep(0.35, 0.65, b.g)); s = mix(s, vec3(0.15, 0.125, 0.1), smoothstep(0.66, 0.74, e.b) * 0.3 * top); s = mix(s, vec3(0.019, 0.017, 0.016), smoothstep(0.46, 0.68, a.b) * 0.65);
  o = vec4(applyAir(litSurface(vP, n, s, 0.96, 0.0, mix(0.8, 0.35 + 0.65 * gap, near)), vP), 1.0);
}`;

interface Hit { dir: Vec3; r: number; seed: number; born: number; fast?: number; n: number; to: Float32Array; how: Float32Array; from: Float32Array; heat: Float32Array; alt: Float32Array; next: number; vents: number[]; stumps: Vec3[] } // alt = ground under every block, looked up a few at a time

export class Ejecta implements Drawable {
  name = 'ejecta';
  private hits: Hit[] = []; private prog: Shader; private depth: Shader; private sheet: Shader; private meshes: Mesh[][] = []; private stream: Stream; private data = new Float32Array(COUNT * HITS * FLOATS); private bare: WebGLVertexArrayObject; private planes = new Float32Array(24); private clock = 0;
  constructor(private gl: GL, private r: Renderer, private field: Field, private atlas: TexPair) {
    this.prog = new Shader(gl, VS, FS(r.litGlsl), 'ejecta'); this.depth = new Shader(gl, VS, '#version 300 es\nprecision mediump float; void main() {}', 'ejecta.depth'); this.sheet = new Shader(gl, SHEET_VS, SHEET_FS(r.litGlsl), 'ejecta.sheet'); this.stream = new Stream(gl); this.bare = gl.createVertexArray()!;
    for (let s = 0; s < SHAPES; s++) whenReady(() => { this.meshes[s] = [3, 1].map((k) => new Mesh(gl, boulder(4100 + s * 57, k, 0.75, 34))); });
  }
  /** r = crater radius, m. */
  /** Time turns back within `radius` m: blocks and thrown earth are gone in about two seconds. */
  mend(dir: Vec3, radius: number): void { const d = norm(dir), c = Math.cos(Math.min(3, radius / R)); this.field.mend(d, radius); for (const h of this.hits) if (!h.fast && dot(h.dir, d) > c) h.fast = 140; }
  hit(dir: Vec3, r: number, energy: number): void {
    const c = norm(dir), [T, B] = basis(c), seed = Math.floor(Math.random() * 1e6), q = rng(seed), at = (d: number, turn: number): Vec3 => { const a = (turn - 0.5) * Math.PI * 2, x = (d * r) / R; return add(mul(c, Math.cos(x)), mul(add(mul(T, Math.cos(a)), mul(B, Math.sin(a))), Math.sin(x))); };
    this.field.hit(c, r, seed);
    const h: Hit = { dir: c, r, seed, born: this.clock, n: COUNT, to: new Float32Array(COUNT * 4), how: new Float32Array(COUNT * 4), from: new Float32Array(COUNT * 3), heat: new Float32Array(COUNT), alt: new Float32Array(COUNT), next: 0, vents: [], stumps: [] }, scale = 0.55 + 0.45 * Math.cbrt(energy);
    for (let i = 0; i < COUNT; i++) {
      // Two thirds follow the rays of earth, the rest fall anywhere; the big ones do not get far.
      let turn = q(), d = 1.0 + 1.75 * q() ** 1.55; if (q() < 0.66) { const ray = Math.floor(q() * RAYS), id = ray * 13 + seed, l = hash01(id + 1), L = 1.6 + 1.75 * l * l; d = 1.02 + (L - 0.95) * q() ** 1.2; turn = (ray + 0.2 + 0.6 * hash01(id) + ((q() - 0.5) * (0.1 + 0.16 * hash01(id + 2)) * RAYS) / (6.2832 * d)) / RAYS; }
      const top = Math.max(0.22, 1.75 - 0.95 * (d - 1)), size = (0.07 + top * q() ** 5.5) * scale, arc = (2 + (3 + 13 * q()) * Math.sqrt(d)) * scale, T0 = Math.sqrt((8 * arc) / 11) * (0.9 + 0.2 * q());
      h.to.set([...at(d, turn), size], i * 4); h.from.set(at(0.25 + 0.4 * q(), turn), i * 3); h.heat[i] = size > 0.16 && q() < 0.3 + 0.3 * Math.min(1, size) ? 0.55 + 0.45 * q() : 0.12 * q(); h.how.set([T0, arc, h.heat[i], q()], i * 4);
    }
    h.vents = Array.from({ length: COUNT }, (_, i) => i).filter((i) => h.heat[i] > 0.5 && h.to[i * 4 + 3] > 0.45).sort((a, b) => h.to[b * 4 + 3] - h.to[a * 4 + 3]).slice(0, 6); for (let i = 0; i < 34; i++) h.stumps.push(at(1.1 + 2.6 * q(), q()));
    // Older blocks that lay in the new hole are gone.
    for (const o of this.hits) for (let i = 0; i < o.n; i++) if (o.to[i * 4] * c[0] + o.to[i * 4 + 1] * c[1] + o.to[i * 4 + 2] * c[2] > Math.cos((r * 1.05) / R)) o.to[i * 4 + 3] = 0;
    this.hits.unshift(h); this.hits.length = Math.min(this.hits.length, HITS);
  }
  update(f: Frame): void {
    this.clock = f.time; for (const h of this.hits) if (h.fast) h.born -= h.fast * f.dt; while (this.hits.length && f.time - this.hits[this.hits.length - 1].born > LIFE) this.hits.pop();
    for (const h of this.hits) for (let k = 0; k < 64; k++) { const i = h.next = (h.next + 1) % h.n, o = i * 4; h.alt[i] = f.sim.ground([h.to[o], h.to[o + 1], h.to[o + 2]]).h; }
    // The hottest blocks close by throw a little light of their own.
    const eye = f.cam.pos, best: Array<{ p: Vec3; k: number; s: number }> = [];
    for (const h of this.hits) { const age = f.time - h.born; if (age > 45 || len(sub(mul(h.dir, R), eye)) > 200) continue; for (let i = 0; i < h.n; i++) { const s = h.to[i * 4 + 3], t = h.how[i * 4]; if (s < 0.45 || h.heat[i] < 0.3 || age < t) continue; const d: Vec3 = [h.to[i * 4], h.to[i * 4 + 1], h.to[i * 4 + 2]], p = mul(d, R + h.alt[i] + s * 0.8), l = len(sub(p, eye)), k = h.heat[i] * Math.exp((t - age) / 13); if (l < 45 && k > 0.05) best.push({ p, k: (k * s) / (1 + l * 0.05), s }); } }
    best.sort((a, b) => b.k - a.k); for (const b of best.slice(0, 3)) f.lights.push({ pos: b.p, color: mul([1, 0.3, 0.06], 5 * b.k), radius: 3 + 4 * b.s });
  }
  /** Where thin dark smoke rises for a minute and a half: the hottest blocks, and burnt trunks around the hole. */
  smoulder(f: Frame, sites: Sites): Array<{ p: Vec3; seed: number; k: number }> {
    const out: Array<{ p: Vec3; seed: number; k: number }> = [];
    for (const h of this.hits) {
      const age = f.time - h.born; if (age > 100) continue;
      for (const i of h.vents) { const o = i * 4, s = h.to[o + 3], t = age - h.how[o]; if (s > 0 && t > 0.4) out.push({ p: mul([h.to[o], h.to[o + 1], h.to[o + 2]], R + h.alt[i] + s * 0.7), seed: h.how[o + 3], k: 0.5 * h.heat[i] * Math.exp(-t / 24) * Math.min(1, t - 0.4) }); }
      let left = 9; if (age > 3) h.stumps.forEach((d, i) => { const id = sites.at(d); if (left && sites.code[id] & CHARRED && !(sites.code[id] & FALLEN)) { left--; const g = R + sites.h[id] + 0.8 + 2.2 * hash01(i + h.seed); out.push({ p: [sites.dir[id * 3] * g, sites.dir[id * 3 + 1] * g, sites.dir[id * 3 + 2] * g], seed: hash01(i * 7 + h.seed), k: 0.55 * Math.min(1, (age - 3) / 4) * Math.min(1, (100 - age) / 45) }); } });
    }
    return out;
  }
  private draw(p: Shader, f: Frame, planes: Float32Array, limit: number): void {
    const eye = f.cam.pos, D = this.data, bins: number[][] = Array.from({ length: SHAPES * 2 }, () => []);
    this.hits.forEach((h, j) => {
      const age = f.time - h.born, mid = mul(h.dir, R + 4); if (!seen(planes, mid[0], mid[1], mid[2], h.r * 3.4 + 26)) return;
      for (let i = 0; i < h.n; i++) {
        const o = i * 4, s = h.to[o + 3]; if (s <= 0) continue; const x = h.to[o] * R, y = h.to[o + 1] * R, z = h.to[o + 2] * R, d = Math.hypot(x - eye[0], y - eye[1], z - eye[2]); if (d > Math.min(limit, 60 + s * 420)) continue;
        if (age > h.how[o]) { const k = 1 + h.alt[i] / R; if (!seen(planes, x * k, y * k, z * k, s * 1.5 + 0.5)) continue; }
        bins[(i % SHAPES) * 2 + (d < 9 + s * 16 ? 0 : 1)].push(j * COUNT + i);
      }
    });
    let n = 0; const first = bins.map((b) => { const at = n; for (const q of b) { const h = this.hits[Math.floor(q / COUNT)], i = q % COUNT, w = n++ * FLOATS; for (let k = 0; k < 4; k++) { D[w + k] = h.to[i * 4 + k]; D[w + 4 + k] = h.how[i * 4 + k]; } for (let k = 0; k < 3; k++) D[w + 8 + k] = h.from[i * 3 + k]; D[w + 11] = f.time - h.born; } return at; });
    if (!n) return; this.stream.set(D, n * FLOATS); bins.forEach((b, i) => { if (b.length) this.meshes[i >> 1][i & 1].instance(this.stream, [4, 4, 4], first[i]).draw(b.length); }); this.gl.bindVertexArray(null); void p;
  }
  opaque(f: Frame, vp: Mat4): void {
    if (!this.hits.length) return; const gl = this.gl, planes = frustum(f.viewProj, this.planes), p = this.prog.use(); this.r.bindLit(p, f); this.field.bind(p, f); p.m4('uVP', vp).tex('uAtA', 6, this.atlas.a, gl.TEXTURE_2D_ARRAY).tex('uAtB', 7, this.atlas.b, gl.TEXTURE_2D_ARRAY); this.draw(p, f, planes, 1e9);
    if (this.hits.every((h) => Field.cover(f.time - h.born) <= 0)) return;
    const q = this.sheet.use(); this.r.bindLit(q, f); this.field.bind(q, f); q.m4('uVP', vp); gl.disable(gl.CULL_FACE); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-1, -6); gl.bindVertexArray(this.bare);
    this.hits.forEach((h, i) => { const m = mul(h.dir, R + 4); if (!seen(planes, m[0], m[1], m[2], h.r * 3.4 + 8) || (dot(h.dir, f.cam.pos) < 0 && len(f.cam.pos) < R * 2)) return; q.f('uMe', h.dir[0], h.dir[1], h.dir[2], h.r).i('uI', i); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (TURNS + 1) * 2, RINGS); });
    gl.bindVertexArray(null); gl.disable(gl.POLYGON_OFFSET_FILL); gl.enable(gl.CULL_FACE);
  }
  shadow(f: Frame, lvp: Mat4): void {
    if (!this.hits.length) return; const span = 2 / Math.hypot(lvp[0], lvp[4], lvp[8]), p = this.depth.use(); this.field.bind(p, f); p.m4('uVP', lvp); frustum(lvp, this.planes); this.planes[19] += 200; this.draw(p, f, this.planes, span < 90 ? 60 : 130);
  }
  /** Push a body off the larger blocks. */
  collide(pos: Vec3, radius: number): Vec3 {
    const d = norm(pos), alt = len(pos) - R;
    for (const h of this.hits) { if (dot(h.dir, d) < Math.cos((h.r * 3) / R)) continue; const age = this.clock - h.born; if (age > LIFE - 40) continue;
      for (let i = 0; i < h.n; i++) { const o = i * 4, s = h.to[o + 3]; if (s < 0.42 || age < h.how[o]) continue; const c: Vec3 = [h.to[o], h.to[o + 1], h.to[o + 2]], v = mul(sub(d, c), R), l = len(v), rr = s * 0.8 + radius; if (l >= rr || alt > 60) continue; pos = mad(pos, l > 1e-3 ? mul(v, 1 / l) : norm(cross(d, [0.3, 0.9, 0.1])), rr - l); } }
    return pos;
  }
}
