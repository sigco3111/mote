/**
 * Ground and water meshes: one cube-sphere quadtree, chosen on the CPU, drawn as instanced 32x32 patches. Vertices geomorph towards the
 * parent grid (both sides of any seam compute the same average), so there are no cracks and no popping.
 */
import { R, type Frame } from '../contracts';
import { CUBE_GLSL } from '../gl/cube';
import type { GL } from '../gl/gl';
import { dot, norm, type Vec3 } from '../math';
import { GROUND_COLOR_GLSL } from '../world/ground';
import { Prog } from './glx';
import { LIT_GLSL } from './lit';
import { MATERIAL_GLSL, type Materials } from './materials';
import { ROCK_GLSL, type Rock } from './rock';
import { CAUSTIC_GLSL, SHORE_GLSL, SWASH_GLSL } from './water';
import type { View } from './view';

const G = 32, FACE = R * Math.PI / 2, MAXN = 1600;
const CUBE_PI4 = Math.PI / 4;

/** Vertex helpers: patch vertex -> direction, with an even angular grid. */
export const PATCH_GLSL = `
layout(location = 0) in vec4 aN; // u, v, size, face
uniform vec4 uLod; // xyz = camera direction, w = height above the local ground
uniform vec2 uLodK; // split distance / patch size, unused
${CUBE_GLSL}
vec3 patchDir(vec2 g) { vec2 uv = tan((aN.xy + aN.z * g / ${G}.0 - 0.5) * ${(CUBE_PI4 * 2).toFixed(8)}) * 0.5 + 0.5; return cubeDir(int(aN.w), uv); }
float patchMorph(vec3 d) {
  float x = length(vec2(length(d - uLod.xyz) * ${R}.0, uLod.w)) / (aN.z * ${FACE.toFixed(4)} * uLodK.x);
  return clamp((x - 1.45) / 0.5, 0.0, 1.0);
}
vec2 gridPos() { return vec2(gl_VertexID % ${G + 1}, gl_VertexID / ${G + 1}); }
vec2 gridOdd(vec2 g) { vec2 o = fract(g * 0.5) * 2.0; return vec2(o.x, -o.y); }
`;

interface Node { u: number; v: number; s: number; f: number }

export class Patches {
  readonly data = new Float32Array(MAXN * 4);
  count = 0;
  split = 6;
  maxLevel = 8;
  readonly lod = new Float32Array(4);
  private vao: WebGLVertexArrayObject;
  private buf: WebGLBuffer;
  private heights = new Map<number, { h: number; t: number }>();

  constructor(private gl: GL) {
    this.vao = gl.createVertexArray()!;
    this.buf = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    const idx = new Uint16Array(G * G * 6);
    for (let y = 0, k = 0; y < G; y++) for (let x = 0; x < G; x++) {
      const a = y * (G + 1) + x;
      idx.set([a, a + G + 1, a + 1, a + 1, a + G + 1, a + G + 2], k); k += 6;
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.bindVertexArray(null);
  }

  private dir(u: number, v: number, face: number): Vec3 {
    const x = Math.tan((u - 0.5) * CUBE_PI4 * 2), y = Math.tan((v - 0.5) * CUBE_PI4 * 2);
    const d: Vec3 = face === 0 ? [1, -y, -x] : face === 1 ? [-1, -y, x] : face === 2 ? [x, 1, y] : face === 3 ? [x, -1, -y] : face === 4 ? [x, -y, 1] : [-x, -y, -1];
    return norm(d);
  }

  update(f: Frame, v: View): void {
    const cam = v.camDir, now = f.index, ground = f.sim.ground(cam), alt = Math.max(0, v.camR - R - ground.h);
    this.lod.set([cam[0], cam[1], cam[2], alt]);
    // frustum side planes through the camera
    const sx = 1 / Math.hypot(1, v.tanX), cx = v.tanX * sx, sy = 1 / Math.hypot(1, v.tanY), cy = v.tanY * sy;
    const horizon = Math.acos(Math.min(1, (R - 2) / Math.max(v.camR, R)));
    const out: Array<Node & { d: number }> = [];
    const height = (key: number, d: Vec3): number => {
      const c = this.heights.get(key);
      if (c && now - c.t < 90) return c.h;
      const g = f.sim.ground(d), h = g.h + Math.max(0, g.water);
      this.heights.set(key, { h, t: now + (key % 30) });
      return h;
    };
    if (this.heights.size > 20000) this.heights.clear();
    const visit = (u: number, w: number, s: number, face: number, level: number, id: number): void => {
      const c = this.dir(u + s / 2, w + s / 2, face), size = s * FACE;
      const chord = Math.hypot(c[0] - cam[0], c[1] - cam[1], c[2] - cam[2]) * R, near = Math.max(0, chord - size * 0.72);
      if (level > 1) {
        // behind the horizon?
        const h = level > 3 ? height(id, c) : 70, slack = Math.min(70, size * 1.5 + 1.5), top = Math.min(70, h + slack);
        const ang = Math.acos(Math.max(-1, Math.min(1, dot(c, cam))));
        if (ang - (size * 0.72) / R > horizon + Math.acos((R - 2) / (R + Math.max(top, 0) + 1))) return;
        // outside the view?
        const hc = level > 3 ? h : 12, rad = size * 0.72 + (level > 3 ? slack : 60);
        const p: Vec3 = [c[0] * (R + hc) - f.cam.pos[0], c[1] * (R + hc) - f.cam.pos[1], c[2] * (R + hc) - f.cam.pos[2]];
        const z = dot(p, v.fwd), x = Math.abs(dot(p, v.right)), y = Math.abs(dot(p, v.up));
        if (z < -rad || x * sx - z * cx > rad || y * sy - z * cy > rad) return;
      }
      if (level < this.maxLevel && Math.hypot(near, alt) < this.split * size) {
        const q = s / 2;
        for (let i = 0; i < 4; i++) visit(u + (i & 1) * q, w + (i >> 1) * q, q, face, level + 1, id * 4 + i + 1);
        return;
      }
      out.push({ u, v: w, s, f: face, d: Math.hypot(near, alt) });
    };
    for (let i = 0; i < 6; i++) visit(0, 0, 1, i, 0, (i + 1) * 1e9);
    out.sort((a, b) => a.d - b.d);
    this.count = Math.min(out.length, MAXN);
    for (let i = 0; i < this.count; i++) { const n = out[i]; this.data[i * 4] = n.u; this.data[i * 4 + 1] = n.v; this.data[i * 4 + 2] = n.s; this.data[i * 4 + 3] = n.f; }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, this.count * 4);
  }

  draw(p: Prog): void {
    const gl = this.gl;
    p.f('uLod', this.lod[0], this.lod[1], this.lod[2], this.lod[3]).f('uLodK', this.split, 0);
    gl.bindVertexArray(this.vao);
    gl.drawElementsInstanced(gl.TRIANGLES, G * G * 6, gl.UNSIGNED_SHORT, 0, this.count);
    gl.bindVertexArray(null);
  }
}

/** Ground coordinates: metres along the two axes of the nearest cube face. One flat projection per face, height as the third axis. */
export const LOC_GLSL = `
void faceLoc(vec3 d, vec3 jit, out vec2 q, out vec3 es, out vec3 et) {
  vec3 a = abs(d) + jit;
  if (a.x >= a.y && a.x >= a.z) { float m = abs(d.x); q = vec2(atan(d.y / m), atan(d.z / m)) * ${R}.0 + (d.x > 0.0 ? vec2(0.0) : vec2(371.7, 113.1)); es = vec3(0, 1, 0); et = vec3(0, 0, 1); }
  else if (a.y >= a.z) { float m = abs(d.y); q = vec2(atan(d.z / m), atan(d.x / m)) * ${R}.0 + (d.y > 0.0 ? vec2(53.3, 201.9) : vec2(717.1, 41.7)); es = vec3(0, 0, 1); et = vec3(1, 0, 0); }
  else { float m = abs(d.z); q = vec2(atan(d.x / m), atan(d.y / m)) * ${R}.0 + (d.z > 0.0 ? vec2(153.9, 87.7) : vec2(29.3, 533.1)); es = vec3(1, 0, 0); et = vec3(0, 1, 0); }
  es = normalize(es - d * dot(es, d)); et = normalize(et - d * dot(et, d));
}
/** Metres to the nearest cube edge, where the projection changes. */
float faceEdge(vec3 d) { vec3 a = abs(d); float m = max(a.x, max(a.y, a.z)), n = a.x + a.y + a.z - m - min(a.x, min(a.y, a.z)); return (m - n) * ${R}.0; }
/** Height through the layers of the rock: tilted, folded beds. */
float bedding(vec3 p, float r) { return r + 0.36 * dot(p, vec3(0.80, 0.12, -0.59)) + 10.0 * gc_n(p * 0.013) + 2.6 * gc_n(p * 0.06); }
const vec4 RS = vec4(34.0, 9.2, 2.3, 0.66); // metres per block of solid rock, at four sizes
`;

export class Terrain {
  private p: Prog;
  constructor(private gl: GL, private mat: Materials, private rock: Rock) {
    this.p = new Prog(gl, `#version 300 es
precision highp float; precision highp samplerCube; precision highp sampler3D; uniform mat4 uVP; uniform samplerCube uSurf, uLife; uniform vec3 uCam; uniform float uTexel; out vec3 vP; ${PATCH_GLSL} ${GROUND_COLOR_GLSL} ${LOC_GLSL} ${MATERIAL_GLSL} ${ROCK_GLSL}
vec3 at(vec2 g) {
  vec3 d = patchDir(g); vec4 s = textureLod(uSurf, d, 0.0); float r = ${R}.0 + s.r; vec3 p = d * r; float near = smoothstep(26.0, 9.0, distance(p, uCam));
  if (near <= 0.0 || aN.z > 0.0202) return p;
  // real relief close to the camera: beds and boulders on rock, small lumps elsewhere
  vec3 t1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))), t2 = cross(d, t1); float e = uTexel;
  float hx = textureLod(uSurf, d + t1 * e, 0.0).r - textureLod(uSurf, d - t1 * e, 0.0).r, hy = textureLod(uSurf, d + t2 * e, 0.0).r - textureLod(uSurf, d - t2 * e, 0.0).r;
  vec3 n = normalize(d - (t1 * hx + t2 * hy) / (2.0 * e * ${R}.0)); float rock = smoothstep(0.80, 0.66, dot(n, d)); near *= smoothstep(0.3, 2.0, faceEdge(d));
  vec2 q; vec3 es, et; faceLoc(d, vec3(0.0), q, es, et); float lod = 1.5;
  float ground = (textureLod(uMatA, vec3(q / MT[1], 1), lod).a - 0.45) * 0.06; if (rock < 0.01) return p + n * near * ground;
  float v = bedding(p, r), stone = (rockAt(vec3(RK1 * q, v + 1.3) / RS.y, 1.5).a - 0.45) * RS.y * 0.045 + (rockAt(vec3(RK2 * q, v) / RS.z, 1.0).a - 0.45) * RS.z * 0.045;
  return p + n * near * mix(ground, stone * 0.85, rock);
}
void main() {
  vec2 g = gridPos(), o = gridOdd(g); vec3 p = at(g); float m = patchMorph(normalize(p));
  if (m > 0.0 && o != vec2(0.0)) p = mix(p, 0.5 * (at(g + o) + at(g - o)), m);
  vP = p; gl_Position = uVP * vec4(p, 1.0);
}`, `#version 300 es
precision highp float; in vec3 vP; out vec4 o; uniform float uTexel, uFocal, uThrift; uniform samplerCube uLow; uniform sampler2D uEye, uHist; uniform mat4 uPrev; // exposure of the frame before, the frame itself and its camera; uThrift = 1 on a weak card
${LIT_GLSL} ${GROUND_COLOR_GLSL} ${LOC_GLSL} ${MATERIAL_GLSL} ${ROCK_GLSL} ${CAUSTIC_GLSL} ${SHORE_GLSL} ${SWASH_GLSL}
struct Mat { vec3 c; float h; vec2 g; float r, ao; };
Mat take(int l, vec2 q, vec2 dx, vec2 dy) { vec4 a = matA(l, q, dx, dy), n = matN(l, q, dx, dy); return Mat(l == 0 ? a.rgb * 2.0 : a.rgb * a.rgb, a.a, n.xy, n.z, n.w); }
/** Glow of hot rock: dull red, orange, yellow; it stops short of white, so a whole lake of it still has colour. */
vec3 lava(float t) { return vec3(1.0, 0.045 + 0.34 * t * t, 0.003 + 0.075 * t * t * t * t) * 12.0 * pow(t, 3.0); }
/** Outline of a snow drift across the wind: a slow rise, a quick fall. */
float drift(vec2 u) { float a = gc_n(vec3(u, 2.7)), b = gc_n(vec3(u.x - a * 0.55, u.y, 2.7)); return b * b * (3.0 - 2.0 * b); }
float gFar = 0.0; // 1 where single stones can no longer be told apart
/** Height blend: b over a with weight w; an even mix from far away. */
Mat over(Mat a, Mat b, float w) { float k = mix(clamp((w * 2.0 - 1.0 + (b.h - a.h) * (1.0 - abs(w * 2.0 - 1.0)) * 1.6) * 2.4 + 0.5, 0.0, 1.0), w, gFar); k = w <= 0.001 ? 0.0 : w >= 0.999 ? 1.0 : k; return Mat(mix(a.c, b.c, k), mix(a.h, b.h, k), mix(a.g, b.g, k), mix(a.r, b.r, k), mix(a.ao, b.ao, k)); }
void main() {
  float r = length(vP); vec3 d = vP / r; float dist = distance(vP, uCam); gFar = smoothstep(80.0, 320.0, dist);
  vec3 t1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))), t2 = cross(d, t1); float e = uTexel;
  vec4 s = texture(uSurf, d), l = texture(uLife, d), fs = texture(uFar, d), low = textureLod(uLow, d, 2.0);
  float hx = textureLod(uSurf, d + t1 * e, 0.0).r - textureLod(uSurf, d - t1 * e, 0.0).r, hy = textureLod(uSurf, d + t2 * e, 0.0).r - textureLod(uSurf, d - t2 * e, 0.0).r;
  vec3 g0 = (t1 * hx + t2 * hy) / (2.0 * e * ${R}.0), n = normalize(d - g0); float fl = dot(n, d);
  float ns = lit_noise(); vec2 q; vec3 es, et; faceLoc(d, vec3(ns, fract(ns * 7.3), fract(ns * 13.7)) * 0.006, q, es, et);
  vec3 px = dFdx(vP), py = dFdy(vP); vec2 dx = vec2(dot(px, es), dot(px, et)), dy = vec2(dot(py, es), dot(py, et));
  float n0 = gc_n(vP * 0.045), n1 = gc_n(vP * 0.31), h = s.r, wetNear = smoothstep(0.0, 0.5, low.g - low.r), warm = smoothstep(0.80, 0.93, dot(d, vec3(-0.92, 0.0, -0.37)) + (n1 - 0.5) * 0.05);

  float near2 = 1.0 - uThrift * smoothstep(110.0, 190.0, dist), near3 = 1.0 - uThrift * smoothstep(50.0, 90.0, dist), n2 = near2 > 0.0 ? gc_n(vP * 1.1) : 0.5, n3 = near3 > 0.0 ? gc_n(vP * 3.7) : 0.5; if (near2 < 1.0) n2 = mix(0.5, n2, near2); if (near3 < 1.0) n3 = mix(0.5, n3, near3); // too fine to see from afar

  // what lies here
  float rough1 = (n1 - 0.5) * 0.09 + (n2 - 0.5) * 0.07, rockA = smoothstep(0.81, 0.69, fl + rough1 + 0.05 * (1.0 - smoothstep(20.0, 45.0, h)));
  float snowA = groundSnow(d, h, fl + (n2 - 0.5) * 0.12 + (n3 - 0.5) * 0.06 - 0.085 * clamp(fs.a * 0.7, -1.0, 1.3)); // lies in the gullies, blown off the ribs
  float sandA = smoothstep(2.5, 1.1, h + (n1 - 0.5) * 1.3 + (n2 - 0.5) * 0.4) * (1.0 - smoothstep(0.93, 0.975, abs(d.y)));
  sandA = max(sandA, warm * smoothstep(0.80, 0.36, n0 * 0.62 + n1 * 0.22 + n2 * 0.16 + l.g * 0.5 + smoothstep(0.97, 0.90, fl) * 0.35)); // sand sea of the west: gathers in the flats
  float soilA = max(smoothstep(0.30, 0.10, l.g + (n2 - 0.5) * 0.25), smoothstep(0.64, 0.78, n1 * 0.6 + n2 * 0.4) * mix(0.75, 0.30, smoothstep(20.0, 70.0, dist))); soilA = max(soilA, l.r * 0.9 * smoothstep(0.25, 0.55, n2 + l.r * 0.4)); soilA = max(soilA, l.b * 0.75 * smoothstep(0.35, 0.6, n2)); soilA = max(soilA, wetNear * smoothstep(0.55, 0.15, abs(low.g - h) + n2 * 0.3) * step(2.0, h));
  float screeA = smoothstep(0.90, 0.80, fl + rough1) * smoothstep(0.75, 0.35, l.g + (n1 - 0.5) * 0.5 - smoothstep(15.0, 32.0, h) * 0.5) * smoothstep(3.0, 9.0, h) + smoothstep(26.0, 42.0, h + n1 * 8.0) * 0.85;
  screeA = clamp(screeA, 0.0, 1.0) * smoothstep(0.74, 0.83, fl + rough1 + 0.06 * (n3 - 0.5)) * (1.0 - 0.9 * warm); float dry = 1.0 - step(0.03, s.g);

  Mat m = take(0, q, dx, dy); vec3 turf = groundColor(d, s, l); m.c *= turf;
  float mead = smoothstep(34.0, 90.0, dist) * smoothstep(620.0, 380.0, dist) * smoothstep(0.22, 0.42, l.g);
  if (mead > 0.001) { // a meadow from above: tussocks and hollows where single blades can no longer be told apart, drifts of flowers between them
    float tu = matA(0, q * 0.23 + 0.37, dx * 0.23, dy * 0.23).a, tv = matA(0, q.yx * 0.071 + 0.11, dx.yx * 0.071, dy.yx * 0.071).a, bed = smoothstep(0.53, 0.66, gc_n(vP * 0.043 + 9.1)) * (1.0 - smoothstep(0.1, 0.4, l.r)), dots = smoothstep(0.565, 0.68, gc_n(vP * 1.45 + 3.3)), kind = gc_n(vP * 0.021 + 5.7);
    float avg = textureLod(uMatA, vec3(0.5, 0.5, 0.0), 12.0).a; m.c *= mix(1.0, clamp(1.0 + 0.95 * (tu - avg) + 0.60 * (tv - avg), 0.45, 1.7), mead); m.c = mix(m.c, m.c * vec3(1.28, 1.10, 0.62), mead * smoothstep(0.50, 0.72, n0 * 0.6 + n1 * 0.4) * 0.55); // sun-dried crowns
    m.c = mix(m.c, kind < 0.47 ? vec3(0.50, 0.47, 0.38) : kind < 0.55 ? vec3(0.46, 0.32, 0.03) : vec3(0.36, 0.05, 0.03), bed * dots * mead * 0.44);
  }
  if (soilA > 0.001) { Mat b = take(1, q, dx, dy); b.c *= mix(vec3(1.0), vec3(0.50, 0.46, 0.38), l.r) * (0.75 + 0.5 * n0); b.c *= mix(vec3(1.0), vec3(0.86, 0.92, 0.88), smoothstep(20.0, 70.0, dist)); m = over(m, b, soilA); }
  if (screeA > 0.001) { Mat b = take(3, q, dx, dy); b.c *= mix(vec3(1.0), vec3(1.75, 1.0, 0.62), warm) * (0.8 + 0.4 * n1); m = over(m, b, screeA); }
  if (sandA > 0.001) { Mat b = take(4, q, dx, dy); b.c *= mix(vec3(1.0), vec3(1.02, 0.72, 0.46), warm) * (0.86 + 0.28 * n1); m = over(m, b, sandA); }
  vec3 nn = n - es * m.g.x - et * m.g.y;
  if (rockA > 0.001) {
    // a cut through the solid block, four sizes laid into each other: buttresses, ledges, broken faces, grain
    float v = bedding(vP, r), lb = log2(max(dist / uFocal / sqrt(max(abs(dot(n, normalize(uCam - vP))), 0.10)) * 128.0, 1e-4)) - 0.35, near = smoothstep(22.0, 7.0, dist); vec3 P = vec3(q, v);
    vec4 r0 = rockAt(P / RS.x, lb - log2(RS.x)), r1 = rockAt(vec3(RK1 * P.xy, v + 1.3) / RS.y, lb - log2(RS.y)), r2 = rockAt(vec3(RK2 * P.xy, v) / RS.z, lb - log2(RS.z)), r3 = near > 0.0 ? rockAt(vec3(RK1 * P.yx, v) / RS.w, lb - log2(RS.w)) : vec4(0.0, 0.0, 0.0, 0.45);
    vec3 G = r0.xyz * (0.55 + 1.3 * n0) + vec3(r1.xy * RK1, r1.z) * (1.1 + 2.0 * n1) + vec3(r2.xy * RK2, r2.z) * (2.0 + 1.8 * n0) + vec3((r3.xy * RK1).yx, r3.z) * 2.6 * near;
    vec3 gw = es * G.x + et * G.y + d * G.z; gw -= n * dot(gw, n); vec3 nr = normalize(n - gw);
    // colour: pale and dark beds, one shade per block, rust along some layers, streaks where water runs, dirt in the joints
    float t = (r0.a - 0.45) * 1.10 + (r1.a - 0.45) * 1.15 + (r2.a - 0.45) * 1.45 + (r3.a - 0.45) * 1.40 * near, beds = gc_n(vec3(v * 0.23, 3.1, 8.7)) * 0.62 + gc_n(vec3(v * 0.93, 7.9, 1.3)) * 0.38, run = gc_n(vec3(q * 0.75, v * 0.055)) * 0.6 + gc_n(vec3(q * 2.3, v * 0.12)) * 0.4;
    vec3 rc = mix(vec3(0.118, 0.112, 0.108), vec3(0.262, 0.240, 0.208), clamp(0.42 + t + (beds - 0.5) * 0.85, 0.0, 1.0)); rc = mix(rc, rc * vec3(1.28, 0.93, 0.66), 0.75 * smoothstep(0.54, 0.74, gc_n(vec3(v * 0.41, 5.5, 2.2)) * 0.7 + n1 * 0.3));
    rc *= 1.0 - 0.42 * smoothstep(0.56, 0.74, run) * smoothstep(0.95, 0.70, fl); float up1 = dot(nr, d), pit = smoothstep(0.14, 0.44, r1.a * 0.45 + r2.a * 0.40 + mix(0.45, r3.a, near) * 0.15);
    rc = mix(rc, vec3(0.190, 0.196, 0.120), 0.50 * smoothstep(0.55, 0.72, n2 * 0.55 + r2.a * 0.5) * smoothstep(0.15, 0.6, up1)); // lichen
    rc = mix(rc, turf * 0.85, smoothstep(0.80, 0.93, up1 + (n3 - 0.5) * 0.16) * smoothstep(0.14, 0.34, l.g) * smoothstep(34.0, 22.0, h) * 0.85); // tufts hold on to the ledges
    if (l.a > 0.02) { rc = mix(rc, rc * vec3(1.24, 1.03, 0.82), l.a * 0.85 * smoothstep(0.50, 0.68, gc_n(vec3(v * 0.62, n0 * 2.0, 4.4)))); rc *= mix(vec3(1.0), vec3(0.50, 0.42, 0.36), l.a * smoothstep(0.1, 2.2, h - low.r + (n2 - 0.5) * 1.6)); } // torn open: bands of clay, dark topsoil along the brink
    rc *= mix(0.45, 1.0, pit) * mix(vec3(1.0), vec3(1.95, 1.02, 0.58), warm); float ao = mix(0.42, 1.0, pit) * mix(0.70, 1.0, smoothstep(0.14, 0.44, r0.a)), hh = r1.a * 0.6 + r2.a * 0.4;
    float w = clamp((rockA * 2.0 - 1.0 + (hh - m.h) * (1.0 - abs(rockA * 2.0 - 1.0)) * 1.5) * 2.0 + 0.5, 0.0, 1.0); m.c = mix(m.c, rc, w); m.r = mix(m.r, 0.86 - 0.14 * r2.a, w); m.ao = mix(m.ao, ao, w); m.h = mix(m.h, hh, w); nn = mix(nn, nr, w);
  }
  // the forest seen from far away
  float far = smoothstep(120.0, 210.0, dist) * smoothstep(0.12, 0.5, l.r + (n3 - 0.5) * 0.25) * (1.0 - snowA * 0.7);
  if (far > 0.001) { Mat b = take(7, q, dx, dy); b.c *= mix(vec3(1.0), turf / vec3(0.055, 0.108, 0.026), 0.35); m.c = mix(m.c, b.c, far); m.ao = mix(m.ao, b.ao, far); nn = mix(nn, n - es * b.g.x - et * b.g.y, far); }
  float ice = 0.0;
  if (snowA > 0.001) {
    Mat b = take(5, q, dx, dy); float w = clamp((snowA * 2.0 - 1.0 + (b.h - m.h * 1.1) * (1.0 - abs(snowA * 2.0 - 1.0)) * 1.5) * 2.2 + 0.5, 0.0, 1.0), near = smoothstep(260.0, 90.0, dist); vec2 dg = vec2(0.0);
    // drifts: long backs lying along the wind, steeper on the lee side; the hollows between them are swept down to old blue ice
    int one = int(step(0.0, uFocal) + 0.5); for (int i = 0; i < 2 * one; i++) { vec2 k = i == 0 ? vec2(0.150, 0.034) : vec2(0.52, 0.105); float a = i == 0 ? 0.95 : 0.24, z = drift(q * k), zx = drift((q + vec2(0.35, 0.0)) * k), zy = drift((q + vec2(0.0, 0.8)) * k); dg += vec2(zx - z, (zy - z) * 0.44) / 0.35 * a; if (i == 0) ice = smoothstep(0.34, 0.20, z) * smoothstep(0.86, 0.96, fl); }
    ice = max(ice * smoothstep(0.80, 0.90, abs(d.y)), smoothstep(0.80, 0.68, fl + (n3 - 0.5) * 0.10) * smoothstep(0.38, 0.60, n1 * 0.6 + n2 * 0.4)) * w; vec2 sg = b.g * mix(1.0, 0.25, ice) + dg * near * (1.0 - ice);
    float vein = smoothstep(0.10, 0.0, abs(gc_n(vP * 0.55 + n2) - 0.5)) * 0.5 + smoothstep(0.07, 0.0, abs(gc_n(vP * 1.7) - 0.5)) * 0.3; b.c = mix(b.c, mix(vec3(0.36, 0.50, 0.58), vec3(0.68, 0.77, 0.82), clamp(0.25 + vein + (n2 - 0.5) * 0.6, 0.0, 1.0)), ice);
    m.c = mix(m.c, b.c, w); m.r = mix(m.r, mix(b.r, 0.13, ice), w); m.ao = mix(m.ao, b.ao, w); nn = mix(nn, n - es * sg.x - et * sg.y, w); snowA = w;
  }
  // burnt ground: everything is blackened, open soil and turf are baked to a cracked crust
  float burnt = smoothstep(0.08, 0.50, l.a + ((n1 - 0.5) * 0.46 + (n2 - 0.5) * 0.10) * smoothstep(0.0, 0.25, l.a) * smoothstep(1.0, 0.7, l.a)) * (1.0 - 0.5 * snowA), heat = s.b; vec3 glow = vec3(0.0);
  if (burnt > 0.02) { Mat b = take(2, q, dx, dy); b.c *= mix(vec3(0.36, 0.34, 0.33), vec3(1.05, 1.00, 0.95), smoothstep(0.32, 0.72, n0 * 0.45 + n1 * 0.35 + n2 * 0.20)); m.c *= mix(vec3(1.0), vec3(0.34, 0.30, 0.27), burnt); float w = clamp((burnt * 2.2 - 1.0 + (b.h - m.h) * 0.45) * 1.1 + 0.5, 0.0, 1.0) * (1.0 - 0.75 * rockA); m.c = mix(m.c, b.c, w); m.r = mix(m.r, b.r, w); m.ao = mix(m.ao, b.ao, w); m.h = mix(m.h, b.h, w); nn = mix(nn, n - es * b.g.x - et * b.g.y, w); }
  if (heat > 0.01) {
    // molten rock: rafts of crust, plates and wrinkles on them, ride on the melt and creep downhill; two phases of the drift take turns so nothing smears
    const float Z = 0.27; vec2 down = -vec2(dot(g0, es), dot(g0, et)); down /= max(length(down), 0.20); float melt = smoothstep(0.62, 1.55, heat), ph = fract(uTime * 0.085 + n0 * 0.7), ph2 = fract(ph + 0.5), k2 = abs(ph * 2.0 - 1.0), go = 1.5 * melt; vec3 V = (uCam - vP) / dist;
    vec2 vv = vec2(dot(V, es), dot(V, et)) / max(dot(V, d), 0.30), qa = q - down * (ph - 0.5) * go, qb = q + 1.7 - down * (ph2 - 0.5) * go; vv *= 0.26 * (matA(6, qa * Z + 2.3, dx * Z, dy * Z).a - 0.75) * smoothstep(60.0, 20.0, dist); qa += vv; qb += vv; // thick edges
    Mat b = take(6, qa, dx, dy), R1 = take(6, qa * Z + 2.3, dx * Z, dy * Z); if (melt > 0.01) { Mat b2 = take(6, qb, dx, dy), R2 = take(6, qb * Z + 2.3, dx * Z, dy * Z); b = Mat(mix(b.c, b2.c, k2), mix(b.h, b2.h, k2), mix(b.g, b2.g, k2), mix(b.r, b2.r, k2), mix(b.ao, b2.ao, k2)); R1.h = mix(R1.h, R2.h, k2); R1.g = mix(R1.g, R2.g, k2); R1.ao = mix(R1.ao, R2.ao, k2); }
    float w = smoothstep(0.10, 0.34, heat + (b.h - 0.5) * 0.10), deep = matA(6, qa.yx * 0.43 + vv * 2.0, dx.yx * 0.43, dy.yx * 0.43).a, crust = mix(b.h, R1.h, 0.45 + 0.35 * melt), level = mix(0.03, 0.44, melt) + 0.18 * melt * (n1 - 0.5), bare = smoothstep(level + 0.06, level - 0.05, crust), rim = smoothstep(level + 0.36, level, crust), thin = smoothstep(0.20, 0.02, b.h) * (1.0 - bare);
    m.c = mix(m.c, b.c * (0.30 + 0.34 * R1.h), w); m.r = mix(m.r, b.r, w); m.ao = mix(m.ao, b.ao * mix(0.5, 1.0, R1.ao), w); m.h = mix(m.h, b.h, w); vec2 bg = b.g * 0.75 + R1.g * 0.85; nn = mix(nn, n - es * bg.x - et * bg.y, w);
    float t = clamp(0.30 + 0.34 * min(heat, 1.5) + 0.60 * (0.45 - deep) * melt + 0.24 * (n1 - 0.5) + 0.05 * sin(uTime * 0.8 + n2 * 11.0), 0.0, 1.0); // skin of the melt: hot upwellings, sunken rafts
    glow = (lava(t) * bare + lava(t * 0.86) * thin * (0.25 + 0.55 * melt) + lava(min(heat, 1.4) * 0.52) * rim * rim * rim * (1.0 - bare) * 0.5 + lava(min(heat, 1.6) * 0.17)) * smoothstep(0.03, 0.22, heat) * pow(0.95 / max(texelFetch(uEye, ivec2(0), 0).r, 0.34), 0.86); // the eye is opened wide at night: molten rock must keep its colour then
  }
  // water darkens and polishes: the wet edge of the sea, the lake shore, rain-soaked soil
  float wl = min(h, 40.0), wet = max(smoothstep(0.16, 0.02, wl + (n2 - 0.5) * 0.10), wetNear * smoothstep(0.35, 0.0, h - low.g)), film = 0.0, beach = 0.0;
  if (h < 0.95 && h > -0.12 && dist < 170.0 && textureLod(uLow, d, 4.0).g > textureLod(uLow, d, 4.0).r + 0.02) { // every wave leaves a sheet that slides back and sand that mirrors the sky until it dries
    vec3 sw = swash(vP, h, uTime) * smoothstep(170.0, 90.0, dist) * step(low.g, 2.5); beach = smoothstep(0.80, 0.93, fl) * (1.0 - rockA) * (1.0 - snowA); film = sw.x * beach; wet = max(wet, sw.z);
    if (sw.y > 0.01) { float tw = shoreNoise(vP * 0.9) * 0.6 + shoreNoise(vP * 3.1) * 0.4, a1 = sw.y * mix(0.45, 1.35, tw); vec4 fo = matA(8, q * 1.45, dx * 1.45, dy * 1.45); float k = smoothstep(1.0 - a1, 1.24 - a1 * 0.5, fo.a) * min(a1 * 1.6, 1.0); m.c = mix(m.c, vec3(0.80, 0.83, 0.84) * (0.75 + 0.25 * fo.r), k * 0.92); m.r = mix(m.r, 0.8, k); film *= 1.0 - k; beach *= 1.0 - k; wet *= 1.0 - k; }
  } wet = max(wet, smoothstep(0.80, 1.0, l.g) * 0.6) * (1.0 - snowA); wet = max(wet, smoothstep(0.004, 0.035, s.g));
  m.c *= mix(1.0, mix(0.50, 0.40, beach), wet); m.c = mix(m.c, m.c * vec3(0.75, 0.86, 0.80), smoothstep(-1.0, -9.0, h)); float drown = smoothstep(0.03, 0.22, s.g); m.r = mix(mix(m.r, mix(0.30, 0.12, beach), wet * 0.90), 0.97, drown); nn = mix(nn, n, wet * mix(0.55, 0.90, beach) * smoothstep(1.5, 0.0, h)); nn += (es * (n3 - 0.5) + et * (n2 - 0.5)) * 0.05 * film;
  nn = normalize(nn); if (dot(nn, uCam - vP) < 0.0) nn = normalize(nn - (uCam - vP) * dot(nn, uCam - vP) / (dist * dist) * 1.02);
  m.c *= 0.90 + 0.22 * n0;
  vec3 c = litSurface(vP, nn, m.c, m.r, 0.0, m.ao) + glow;
  float mir = max(max(film, smoothstep(0.30, 0.90, wet)) * beach, ice * 0.75) * (1.0 - drown);
  if (mir > 0.01 && dist < 170.0) { // wet sand and old ice show the sky behind them, as the frame before saw it
    vec3 V = (uCam - vP) / dist, rd = reflect(-V, nn); rd = normalize(rd + d * max(0.0, 0.05 - dot(rd, d))); float up1 = clamp(dot(rd, d), 0.0, 1.0), mu = dot(d, uSun); vec3 dim = lit_gloom(d), sky = lit_under(mix(lit_sky(h, mu, 1.0) * 1.15, lit_sky(h, mu, 0.0), sqrt(up1)), dim);
    vec4 e4 = uPrev * vec4(rd, 0.0); if (e4.w > 0.0) { vec2 u = e4.xy / e4.w * 0.5 + 0.5, k = smoothstep(vec2(0.0), vec2(0.10), u) * smoothstep(vec2(0.0), vec2(0.10), 1.0 - u); sky = mix(sky, min(textureLod(uHist, u, 0.0).rgb, vec3(8.0)), k.x * k.y); }
    c = mix(c, sky, min(0.96, (0.03 + 1.25 * pow(1.0 - max(dot(nn, V), 0.0), 4.0)) * mir) * mix(1.0, 0.55, ice));
  }
  if (snowA > 0.3 && dist < 75.0) { // snow smoke: threads that run low over the ground with the wind
    float t = uTime * 1.35, gust = smoothstep(0.42, 0.72, gc_n(vec3(q * vec2(0.035, 0.05) - vec2(0.0, t * 0.16), 4.0))), th = gc_n(vec3(q.x * 1.25 + 0.7 * n1, q.y * 0.16 - t, 1.0)) * 0.62 + gc_n(vec3(q.x * 3.6, q.y * 0.42 - t * 1.9, 6.0)) * 0.38;
    c = mix(c, (lit_sunE(h, dot(d, uSun)) * max(dot(d, uSun), 0.0) * lit_far(fs, h + 0.12) + lit_sky(h, dot(d, uSun), 0.0)) * 0.86, smoothstep(0.52, 0.80, th) * gust * snowA * (1.0 - smoothstep(35.0, 75.0, dist)) * 0.62);
  }
  if (s.g > 0.03 && dist < 70.0) { float mu = max(dot(d, uSun), 0.15), k = caustic(vP + uSun * s.g / mu, d, uTime); c *= mix(1.0, 0.72 + 1.15 * k * k, smoothstep(0.03, 0.5, s.g) * exp(-s.g * 0.16) * smoothstep(70.0, 30.0, dist) * step(0.02, dot(d, uSun)) * lit_cloud(vP, uSun)); }
  // sparkling snow crystals
  if (snowA > 0.4 && dist < 60.0) { float z = max(90.0, 420.0 / max(dist, 1.0)); vec3 k = floor(vP * z), fr = fract(vP * z) - 0.5; float a = gc_h(k + 0.5), dotS = smoothstep(0.42, 0.12, length(fr)); if (a > 0.988) { vec3 f = normalize(vec3(gc_h(k + 7.1), gc_h(k + 3.3), gc_h(k + 5.7)) * 2.0 - 1.0 + d * 1.2); c += lit_sunE(h, dot(d, uSun)) * sunShadow(vP) * pow(max(dot(f, normalize(normalize(uCam - vP) + uSun)), 0.0), 60.0) * 5.0 * dotS * smoothstep(60.0, 20.0, dist); } }
  // towns after dark, seen from the air: lamps and windows shrink to points of light
  float night = smoothstep(0.10, -0.05, dot(d, uSun)) * smoothstep(110.0, 260.0, dist);
  if (night > 0.0 && l.b > 0.02) {
    float foot = dist / uFocal, sz = 2.9; vec2 k = q / sz, id = floor(k); vec3 k3 = vec3(id, 3.7), rn = vec3(gc_h(k3), gc_h(k3 + 17.3), gc_h(k3 + 41.9)); float ra = max(0.22, foot * 0.80), x = length((k - id - 0.22 - 0.56 * rn.xy) * sz) / ra, on = step(rn.z, l.b * 1.5);
    c += night * (mix(vec3(1.0, 0.50, 0.17), vec3(1.0, 0.80, 0.52), fract(rn.z * 9.1)) * on * exp(-x * x) * (6.0 + 22.0 * rn.x * rn.x) * pow(0.22 / ra, 1.6) + vec3(1.0, 0.46, 0.14) * 0.055 * l.b);
  }
  o = vec4(applyAir(c, vP), 1.0);
}`, 'terrain');
  }
  draw(f: Frame, v: View, mesh: Patches, low: WebGLTexture, eye: WebGLTexture, hist: WebGLTexture, bind: (p: Prog) => void): void {
    this.p.use(); bind(this.p); this.mat.bind(this.p);
    this.p.m4('uVP', v.vp).f('uFocal', f.height / (2 * v.tanY)).f('uTexel', 2 / f.sim.state.size).f('uThrift', f.lean ? 1 : 0).tex('uLow', 2, low, this.gl.TEXTURE_CUBE_MAP).tex('uRock', 3, this.rock.tex, this.gl.TEXTURE_3D).tex('uEye', 4, eye).tex('uHist', 5, hist).m4('uPrev', v.prevVp);
    mesh.draw(this.p);
  }
}
