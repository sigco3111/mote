/**
 * The mark on the ground under the pointer: a small bright ring with a dot in it, and around it a wide one, as wide as
 * the chosen power reaches. Both lie on the land by construction. They are there only when they have something to say: a power or a size was
 * just chosen, T is held, the button is down. Before the press the wide one leaves out steep rock and the far side, where it would read as a road.
 * The same ring, small and warm, marks the place the explorer is on his way to.
 */
import { type Drawable, type Frame, MIGHT, R, type Renderer, type ToolId } from '../contracts';
import { type GL, Program } from '../gl/gl';
import { invert, type Mat4, mul, type Vec3 } from '../math';
import { damp, sat } from './quat';

const TINT: Record<ToolId, Vec3> = {
  meteor: [1, 0.42, 0.16], volcano: [1, 0.34, 0.1], twister: [0.78, 0.9, 1], storm: [0.5, 0.72, 1], wave: [0.25, 0.86, 1], hole: [0.68, 0.44, 1],
  life: [0.56, 1, 0.46], mend: [1, 0.86, 0.46], feast: [1, 0.66, 0.3], raise: [1, 0.74, 0.36], dig: [1, 0.62, 0.3], rain: [0.4, 0.7, 1], seed: [0.5, 1, 0.42],
};
const WARM: Vec3 = [1, 0.84, 0.6];

/** wide: how strongly slopes and distance take the line away. */
interface Mark { dir: Vec3; radius: number; tint: Vec3; power: number; dot: number; wave: number; wide: number }

export class Ring {
  readonly drawable: Drawable;
  private p: Program;
  private vao: WebGLVertexArrayObject;
  private marks: Mark[] = [];
  private shown = 0;
  private radius = 0;
  private tint: Vec3 = [1, 1, 1];
  private told = 99; // s since another power, or another size, was chosen
  private tool = ''; private might = 1; private wide = 0;
  private dir: Vec3 | null = null; // while it fades it stays where it was
  private since = 9; // s since the press
  private full = 0; // 0..1: the power works
  private was = false;
  private trip = 0;
  private bound: Vec3 | null = null;

  constructor(private gl: GL, private r: Renderer) {
    this.vao = gl.createVertexArray()!;
    this.p = new Program(gl, `#version 300 es
precision highp float; precision highp int;
uniform mat4 uVP; uniform vec4 uA; uniform vec3 uBox; // where (unit), radius of the planet there; half width, down, up
void main() {
  vec3 u = uA.xyz, t = normalize(abs(u.y) < 0.9 ? cross(vec3(0, 1, 0), u) : cross(vec3(1, 0, 0), u)), b = cross(u, t);
  vec3 c = vec3((ivec3(0x287a, 0x02af, 0x31e3) >> gl_VertexID) & 1); // a box in one strip of 14
  gl_Position = uVP * vec4(u * (uA.w + mix(-uBox.y, uBox.z, c.z)) + (t * (c.x * 2.0 - 1.0) + b * (c.y * 2.0 - 1.0)) * uBox.x, 1.0);
}`, `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp samplerCube;
uniform sampler2D uDepth; uniform samplerCube uS; uniform mat4 uInv; uniform vec4 uA, uM; uniform vec3 uEye, uCol; uniform float uPx; uniform vec2 uWide; out vec4 o; // uM: radius, power, dot, ripple. uWide: how much slopes and distance count, m to the middle
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy); float z = texelFetch(uDepth, q, 0).r; if (z >= 1.0) discard;
  vec4 h = uInv * vec4(gl_FragCoord.xy / vec2(textureSize(uDepth, 0)) * 2.0 - 1.0, z * 2.0 - 1.0, 1.0); vec3 p = h.xyz / h.w;
  float r = length(p); vec3 u = p / r; vec4 s = textureLod(uS, u, 0.0);
  float over = r - (${R.toFixed(1)} + s.r + max(s.g, 0.0)), eye = distance(p, uEye), px = eye * uPx; // metres in one pixel, seen straight on
  float ground = smoothstep(0.9 + px * 2.0, 0.35 + px, over); if (ground <= 0.0) discard; // on the land, the water and the grass; not on people, trees and roofs
  float d = length(u - uA.xyz) * ${R.toFixed(1)}, w = max(px, min(fwidth(d), uM.x * 0.12)), x = abs(d - uM.x);
  float line = 1.0 - smoothstep(w * 0.75, w * 1.9, x), halo = exp(-x / (uM.x * 0.055 + 2.5 * w)) * 0.3;
  float fill = d < uM.x ? 0.075 * pow(d / uM.x, 3.0) : 0.0, mid = uM.z * (1.0 - smoothstep(w * 1.6, w * 3.0, d));
  if (uWide.x > 0.0) { // a slope of more than 45 degrees and whatever lies far behind the middle keep only a breath of it
    vec3 t = normalize(abs(u.y) < 0.9 ? cross(vec3(0, 1, 0), u) : cross(vec3(1, 0, 0), u)), b = cross(u, t); float e = 2.0 / ${R.toFixed(1)};
    vec2 g = vec2(textureLod(uS, u + t * e, 0.0).r - s.r, textureLod(uS, u + b * e, 0.0).r - s.r) * 0.5;
    float keep = smoothstep(1.15, 0.6, length(g)) * smoothstep(2.3, 1.25, eye / uWide.y); line *= mix(1.0, keep, uWide.x); halo *= mix(1.0, keep, uWide.x);
  }
  float ripple = uM.w > 0.0 && uM.w < 1.0 ? exp(-abs(d - uM.x * uM.w) / (uM.x * 0.05 + w)) * (1.0 - uM.w) * 0.8 : 0.0;
  float a = (max(line, mid) + halo + fill + ripple) * uM.y * ground;
  o = vec4(uCol * a, 0.4 * clamp(max(line, mid) * uM.y * ground, 0.0, 1.0));
}`, 'aim ring');
    this.drawable = { name: 'aim-ring', transparent: (f, m) => this.draw(f, m) };
  }

  /** on: the pointer is on the planet and the visitor is awake. stay: for fingers, how strongly the marks are there all the time: nobody sees otherwise where the pad will strike. */
  update(dt: number, f: Frame, aim: { dir: Vec3 | null; radius: number; on: boolean; show?: boolean; stay?: number }, bound: Vec3 | null): void {
    this.marks.length = 0;
    const using = f.using && f.aim !== null;
    if (using || aim.on || this.shown < 0.02) this.dir = aim.dir;
    const d = this.dir;
    if (using && !this.was) this.since = 0;
    this.was = using; this.since += dt;
    if (f.tool !== this.tool) { if (this.tool && f.started) this.told = 0; this.tool = f.tool; }
    if (Math.abs(MIGHT.now - this.might) > 1e-3) { this.might = MIGHT.now; this.told = Math.min(this.told, 0.6); }
    if (aim.on && d) this.told += dt; // chosen in the bar: the time begins when the pointer comes back to the world
    // The view belongs to the planet, and the mouse turns the view all the time: so nothing follows the pointer but the pointer itself. The circle comes when it has
    // something to say: another power or size was just chosen, T is held, or the button is down.
    const tell = aim.on && d ? (aim.show ? 1 : Math.max(aim.stay ?? 0, sat((2.4 - this.told) / 0.6))) : 0, want = using ? 1 : 0.9 * tell;
    this.wide = damp(this.wide, using ? 1 : tell, using || tell > this.wide ? 20 : 6, dt);
    this.shown = damp(this.shown, want, want > this.shown ? 18 : 7, dt); this.full = damp(this.full, using ? 1 : 0, using ? 22 : 5, dt);
    const c = TINT[f.tool] ?? WARM;
    this.radius = this.radius > 0 && this.shown > 0.05 ? damp(this.radius, aim.radius, aim.show ? 60 : 16, dt) : aim.radius; // (the wheel has it by the hand)
    this.tint = this.tint.map((v, i) => damp(v, c[i], 14, dt)) as Vec3;
    if (d && this.shown > 0.01) {
      const hit = Math.exp(-this.since / 0.09), glow = 1 + 1.5 * Math.exp(-this.since / 0.16);
      const g = f.sim.ground(d), away = Math.hypot(...f.cam.pos.map((v, i) => v - d[i] * (R + g.h + g.water))), small = Math.min(0.45 + 0.014 * away, this.radius * 0.45);
      this.marks.push({ dir: d, radius: small * (1 - 0.2 * hit), tint: this.tint, power: this.shown * glow, dot: 1, wave: 0, wide: 0 });
      if (this.wide > 0.01) this.marks.push({ dir: d, radius: this.radius * (1 - 0.14 * hit), tint: this.tint, power: this.wide * glow * (0.7 + 0.3 * this.full), dot: 0, wave: this.since < 0.5 ? 1 - (1 - this.since / 0.5) ** 2 : 0, wide: (1 - Math.max(this.full, this.wide)) * (1 - f.zoom) });
    }
    if (bound) this.bound = [...bound];
    this.trip = damp(this.trip, bound ? 1 : 0, bound ? 14 : 5, dt);
    if (this.bound && this.trip > 0.02) this.marks.push({ dir: this.bound, radius: (1.1 + 0.12 * Math.sin(f.time * 5)) * (1 + 14 * f.zoom * f.zoom), tint: WARM, power: this.trip, dot: 0.7, wave: (f.time * 0.9) % 1, wide: 0 });
  }

  private draw(f: Frame, vp: Mat4): void {
    if (!this.marks.length) return;
    const gl = this.gl, p = this.p.use();
    p.m4('uVP', vp).m4('uInv', invert(vp)).v3('uEye', f.cam.pos).f('uPx', (2 * Math.tan(f.cam.fovY / 2)) / f.height).tex('uDepth', 0, this.r.sceneDepth).tex('uS', 1, f.sim.state.surf, gl.TEXTURE_CUBE_MAP);
    gl.bindVertexArray(this.vao); gl.disable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); gl.cullFace(gl.FRONT);
    for (const m of this.marks) {
      const g = f.sim.ground(m.dir), wide = m.radius * 1.4 + 1, sag = (wide * wide) / (2 * R);
      p.f('uA', m.dir[0], m.dir[1], m.dir[2], R + g.h + g.water).f('uBox', wide, sag + 4 + m.radius * 1.2, 4 + m.radius * 1.2).f('uM', m.radius, m.power, m.dot, m.wave).f('uWide', m.wide, Math.max(1, Math.hypot(...f.cam.pos.map((v, i) => v - m.dir[i] * (R + g.h + g.water))))).v3('uCol', mul(m.tint, 2.1));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 14);
    }
    gl.cullFace(gl.BACK); gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.bindVertexArray(null);
  }
}
