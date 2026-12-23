/** Flora plumbing: shader wrapper, mesh builder, and the integer hash + planet grid that agree bit for bit on CPU and GPU. */
import { cubeUv } from '../gl/cube';
import { Program, type GL } from '../gl/gl';
import { cross, norm, sub, type Mat4, type Vec3 } from '../math';

export class Shader extends Program {
  private at = new Map<string, WebGLUniformLocation | null>();
  constructor(private g: GL, vs: string, fs: string, label: string, feedback?: string[]) { super(g, vs, fs, label, feedback); }
  /** A driver that refuses one of these programs costs its layer, not the planet: without a program nothing is drawn. */
  broken = false;
  override finish(): void { try { super.finish(); } catch (e) { this.broken = true; console.error(String(e)); } }
  override use(): this { void this.prog; if (!this.broken) return super.use(); this.g.useProgram(null); return this; }
  private spotOf(n: string): WebGLUniformLocation | null {
    let l = this.at.get(n);
    if (l === undefined) this.at.set(n, (l = this.g.getUniformLocation(this.prog, n)));
    return l;
  }
  /** Arrays of vec4 and vec3. */
  v4s(n: string, v: Float32Array): this { this.g.uniform4fv(this.spotOf(n), v); return this; }
  v3s(n: string, v: Float32Array): this { this.g.uniform3fv(this.spotOf(n), v); return this; }
}

/** Integer hash (32 bit, full avalanche). hash01 keeps 24 bits, which a float32 holds exactly: same value on both sides. */
export function hashU(x: number): number {
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}
export const hash01 = (x: number): number => (hashU(x) >>> 8) / 16777216;
/** Small seeded stream for mesh generation. */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => hash01((s = (s + 0x9e3779b9) >>> 0));
}

/** Planet grid: cube faces cut into n x n cells of nearly equal size (equal angles). c = cell coordinates, may be fractional. */
export const GRID_GLSL = `
uint hU(uint x) { x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; return x ^ (x >> 16u); }
float h01(uint x) { return float(hU(x) >> 8u) / 16777216.0; }
vec4 h4(uint s) { uint a = hU(s), b = hU(s ^ 0x5bd1e995u); return vec4(a & 0xffffu, a >> 16u, b & 0xffffu, b >> 16u) / 65535.0; }
vec3 faceDir(int f, vec2 p) {
  return normalize(f == 0 ? vec3(1.0, -p.y, -p.x) : f == 1 ? vec3(-1.0, -p.y, p.x) : f == 2 ? vec3(p.x, 1.0, p.y)
                 : f == 3 ? vec3(p.x, -1.0, -p.y) : f == 4 ? vec3(p.x, -p.y, 1.0) : vec3(-p.x, -p.y, -1.0));
}
vec3 gridDir(int f, vec2 c, float n) { return faceDir(f, tan((c / n * 2.0 - 1.0) * 0.78539816)); }
void basis(vec3 n, out vec3 t, out vec3 b) {
  float s = n.z >= 0.0 ? 1.0 : -1.0, a = -1.0 / (s + n.z), c = n.x * n.y * a;
  t = vec3(1.0 + s * n.x * n.x * a, s * c, -s * n.x); b = vec3(c, s + n.y * n.y * a, -n.y);
}
vec3 spin(vec3 v, vec3 k, float a) { float c = cos(a), s = sin(a); return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c); }`;

export function faceDir(f: number, px: number, py: number): Vec3 {
  const l = 1 / Math.sqrt(1 + px * px + py * py);
  switch (f) {
    case 0: return [l, -py * l, -px * l];
    case 1: return [-l, -py * l, px * l];
    case 2: return [px * l, l, py * l];
    case 3: return [px * l, -l, -py * l];
    case 4: return [px * l, -py * l, l];
    default: return [-px * l, -py * l, -l];
  }
}
export const warp = (c: number, n: number): number => Math.tan(((c / n) * 2 - 1) * (Math.PI / 4));
export const gridDir = (f: number, i: number, j: number, n: number): Vec3 => faceDir(f, warp(i, n), warp(j, n));
/** Direction -> [face, i, j] (fractional cell coordinates). */
export function gridOf(d: ArrayLike<number>, n: number): [number, number, number] {
  const [f, u, v] = cubeUv(d), k = 4 / Math.PI;
  return [f, ((Math.atan(u * 2 - 1) * k + 1) / 2) * n, ((Math.atan(v * 2 - 1) * k + 1) / 2) * n];
}
/** Same tangent frame as basis() in GRID_GLSL. */
export function basis(n: Vec3): [Vec3, Vec3] {
  const s = n[2] >= 0 ? 1 : -1, a = -1 / (s + n[2]), c = n[0] * n[1] * a;
  return [[1 + s * n[0] * n[0] * a, s * c, -s * n[0]], [c, s + n[1] * n[1] * a, -n[1]]];
}

/** Six planes (inward normals) of a view-projection matrix. */
export function frustum(m: Mat4, out: Float32Array): Float32Array {
  for (let k = 0; k < 6; k++) {
    const r = k >> 1, s = k & 1 ? -1 : 1;
    const a = m[3] + s * m[r], b = m[7] + s * m[4 + r], c = m[11] + s * m[8 + r], d = m[15] + s * m[12 + r], l = 1 / Math.hypot(a, b, c);
    out[k * 4] = a * l; out[k * 4 + 1] = b * l; out[k * 4 + 2] = c * l; out[k * 4 + 3] = d * l;
  }
  return out;
}
/** Sphere against the planes: true when any of it may be inside. */
export function seen(p: Float32Array, x: number, y: number, z: number, r: number): boolean {
  for (let k = 0; k < 24; k += 4) if (p[k] * x + p[k + 1] * y + p[k + 2] * z + p[k + 3] < -r) return false;
  return true;
}

const pack10 = (x: number): number => Math.round(Math.max(-1, Math.min(1, x)) * 511) & 1023;
const u8 = (x: number): number => Math.max(0, Math.min(255, Math.round(x * 255)));

/** Triangle soup with shared vertices. 32 bytes: position f32x3, normal 10-10-10, uv f32x2, a u8x4, b u8x4. */
export class MeshBuilder {
  pos: number[] = []; nrm: number[] = []; uv: number[] = []; a: number[] = []; b: number[] = []; idx: number[] = [];
  /** Eight more numbers per vertex, if any: the piece it breaks off with (shatter.ts). Attributes 9 and 10. */
  part: number[] | null = null;
  /** Current values given to new vertices. */
  A: [number, number, number, number] = [1, 0, 0, 0];
  B: [number, number, number, number] = [0, 0, 0, 0];
  get count(): number { return this.pos.length / 3; }
  vert(p: ArrayLike<number>, n: ArrayLike<number>, u = 0, v = 0): number {
    this.pos.push(p[0], p[1], p[2]); this.nrm.push(n[0], n[1], n[2]); this.uv.push(u, v); this.a.push(...this.A); this.b.push(...this.B);
    return this.count - 1;
  }
  tri(a: number, b: number, c: number): void { this.idx.push(a, b, c); }
  quad(a: number, b: number, c: number, d: number): void { this.idx.push(a, b, c, a, c, d); }
  /** Flat quad with its own vertices (counter-clockwise seen from outside); uv in metres unless given. */
  face(p: Vec3, q: Vec3, r: Vec3, s: Vec3, uv?: number[]): void {
    const n = norm(cross(sub(r, p), sub(s, q))), w = Math.hypot(...sub(q, p)), h = Math.hypot(...sub(s, p)), t = uv ?? [0, 0, w, 0, w, h, 0, h];
    this.quad(this.vert(p, n, t[0], t[1]), this.vert(q, n, t[2], t[3]), this.vert(r, n, t[4], t[5]), this.vert(s, n, t[6], t[7]));
  }
  /** Append another mesh through a point map (normals through a direction map). */
  add(m: MeshBuilder, fp: (p: Vec3) => Vec3 = (p) => p, fn: (n: Vec3) => Vec3 = (n) => n): void {
    const o = this.count;
    for (let i = 0; i < m.count; i++) {
      const p = fp([m.pos[i * 3], m.pos[i * 3 + 1], m.pos[i * 3 + 2]]), n = fn([m.nrm[i * 3], m.nrm[i * 3 + 1], m.nrm[i * 3 + 2]]);
      this.pos.push(...p); this.nrm.push(...n);
    }
    for (const x of m.uv) this.uv.push(x);
    for (const x of m.a) this.a.push(x);
    for (const x of m.b) this.b.push(x);
    for (const x of m.idx) this.idx.push(x + o);
  }
  /** Replace the normals by area-weighted smooth ones (vertices at the same index only). */
  smooth(): void {
    const n = new Float64Array(this.pos.length), p = this.pos;
    for (let i = 0; i < this.idx.length; i += 3) {
      const a = this.idx[i] * 3, b = this.idx[i + 1] * 3, c = this.idx[i + 2] * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      for (const k of [a, b, c]) { n[k] += x; n[k + 1] += y; n[k + 2] += z; }
    }
    for (let i = 0; i < n.length; i += 3) {
      const l = 1 / (Math.hypot(n[i], n[i + 1], n[i + 2]) || 1);
      this.nrm[i] = n[i] * l; this.nrm[i + 1] = n[i + 1] * l; this.nrm[i + 2] = n[i + 2] * l;
    }
  }
}

/** Vertex inputs of Mesh. */
export const MESH_IN = `
layout(location=0) in vec3 aPos; layout(location=1) in vec4 aNrm; layout(location=2) in vec2 aUv; layout(location=3) in vec4 aA; layout(location=4) in vec4 aB;`;

/** Instance data re-uploaded every frame. */
export class Stream {
  readonly buf: WebGLBuffer;
  constructor(private gl: GL) { this.buf = gl.createBuffer()!; }
  set(data: Uint32Array | Float32Array, length: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW, 0, Math.max(1, length));
  }
}

/**
 * Runs a vertex shader once per instance and keeps the vec4s it writes (o0, o1, ...) as instance attributes. A tree has thousands of vertices;
 * where it stands, how it leans and what the wind does to it are the same for all of them, so the planet maps are asked only once.
 */
export class Resolve extends Shader {
  private vao: WebGLVertexArrayObject; private tf: WebGLTransformFeedback; private room: number[] = [];
  readonly out: WebGLBuffer[] = [];
  /** words = uints per instance in the input stream (attribute 0); vecs = vec4s written per instance. */
  constructor(private c: GL, vs: string, private words: number, readonly vecs: number, label: string) {
    super(c, vs, '#version 300 es\nprecision mediump float; void main() {}', label, Array.from({ length: vecs }, (_, i) => `o${i}`));
    this.vao = c.createVertexArray()!; this.tf = c.createTransformFeedback()!;
    c.bindVertexArray(this.vao); c.enableVertexAttribArray(0); c.bindVertexArray(null);
  }
  /** Program in use, uniforms set. `k` picks one of several output buffers, so that passes of one frame do not wait for each other. */
  run(src: Stream, n: number, k = 0): WebGLBuffer {
    const gl = this.c, TF = gl.TRANSFORM_FEEDBACK_BUFFER, buf = (this.out[k] ??= gl.createBuffer()!);
    if (n > (this.room[k] ?? 0)) { this.room[k] = Math.ceil(n * 1.4) + 64; gl.bindBuffer(TF, buf); gl.bufferData(TF, this.room[k] * this.vecs * 16, gl.DYNAMIC_COPY); }
    gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, src.buf); gl.vertexAttribIPointer(0, this.words, gl.UNSIGNED_INT, this.words * 4, 0); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.tf); gl.bindBufferBase(TF, 0, buf);
    gl.enable(gl.RASTERIZER_DISCARD); gl.beginTransformFeedback(gl.POINTS); gl.drawArrays(gl.POINTS, 0, n); gl.endTransformFeedback(); gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindBufferBase(TF, 0, null); gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null); gl.bindBuffer(TF, null); gl.bindVertexArray(null);
    return buf;
  }
}
/** Attributes 5.. of the bound vertex array = `vecs` vec4s per instance, from instance `first` on. */
export function instanceVecs(gl: GL, buf: WebGLBuffer, vecs: number, first = 0): void {
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  for (let i = 0; i < vecs; i++) { gl.enableVertexAttribArray(5 + i); gl.vertexAttribPointer(5 + i, 4, gl.FLOAT, false, vecs * 16, (first * vecs + i) * 16); gl.vertexAttribDivisor(5 + i, 1); }
}

export class Mesh {
  readonly vao: WebGLVertexArrayObject;
  readonly tris: number;
  private n: number; private vb: WebGLBuffer; private ib: WebGLBuffer; private pb: WebGLBuffer | null = null;
  constructor(private gl: GL, m: MeshBuilder) {
    const c = m.count, buf = new ArrayBuffer(c * 32), f = new Float32Array(buf), u = new Uint32Array(buf), b = new Uint8Array(buf);
    for (let i = 0; i < c; i++) {
      const w = i * 8, y = i * 32;
      f[w] = m.pos[i * 3]; f[w + 1] = m.pos[i * 3 + 1]; f[w + 2] = m.pos[i * 3 + 2];
      u[w + 3] = pack10(m.nrm[i * 3]) | (pack10(m.nrm[i * 3 + 1]) << 10) | (pack10(m.nrm[i * 3 + 2]) << 20);
      f[w + 4] = m.uv[i * 2]; f[w + 5] = m.uv[i * 2 + 1];
      for (let k = 0; k < 4; k++) { b[y + 24 + k] = u8(m.a[i * 4 + k]); b[y + 28 + k] = u8(m.b[i * 4 + k]); }
    }
    this.vao = gl.createVertexArray()!;
    this.n = m.idx.length;
    this.tris = this.n / 3;
    this.vb = gl.createBuffer()!; this.ib = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vb);
    gl.bufferData(gl.ARRAY_BUFFER, buf, gl.STATIC_DRAW);
    const at = (loc: number, size: number, type: number, norm: boolean, off: number): void => {
      gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, type, norm, 32, off);
    };
    at(0, 3, gl.FLOAT, false, 0); at(1, 4, gl.INT_2_10_10_10_REV, true, 12); at(2, 2, gl.FLOAT, false, 16);
    at(3, 4, gl.UNSIGNED_BYTE, true, 24); at(4, 4, gl.UNSIGNED_BYTE, true, 28);
    if (m.part) {
      gl.bindBuffer(gl.ARRAY_BUFFER, (this.pb = gl.createBuffer())); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(m.part), gl.STATIC_DRAW);
      for (let i = 0; i < 2; i++) { gl.enableVertexAttribArray(9 + i); gl.vertexAttribPointer(9 + i, 4, gl.FLOAT, false, 32, i * 16); }
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(m.idx), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
  }
  dispose(): void { this.gl.deleteVertexArray(this.vao); this.gl.deleteBuffer(this.vb); this.gl.deleteBuffer(this.ib); this.gl.deleteBuffer(this.pb); }
  /** Per-instance float attributes: locations from 5 up, sizes in floats, starting at instance `first`. */
  instance(s: Stream, sizes: number[], first = 0): this {
    const gl = this.gl, stride = sizes.reduce((x, y) => x + y, 0) * 4;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.buf);
    let off = first * stride;
    sizes.forEach((n, i) => {
      gl.enableVertexAttribArray(5 + i); gl.vertexAttribPointer(5 + i, n, gl.FLOAT, false, stride, off); gl.vertexAttribDivisor(5 + i, 1);
      off += n * 4;
    });
    return this;
  }
  /** One uint per instance at location 5. */
  instanceU(s: Stream, first = 0): this {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.buf);
    gl.enableVertexAttribArray(5); gl.vertexAttribIPointer(5, 1, gl.UNSIGNED_INT, 4, first * 4); gl.vertexAttribDivisor(5, 1);
    return this;
  }
  draw(count: number): void { if (count > 0) this.gl.drawElementsInstanced(this.gl.TRIANGLES, this.n, this.gl.UNSIGNED_INT, 0, count); }
}
