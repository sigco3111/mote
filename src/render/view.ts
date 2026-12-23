/** Everything about this frame's camera that the passes share: basis, jitter, sky frame, air volume range, moon. */
import { AIR_TOP, R, type Frame } from '../contracts';
import { clamp, cross, dot, len, mix3, mul, mul4, norm, rotate, tangent, type Mat4, type Vec3 } from '../math';

const halton = (i: number, b: number): number => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
export const smooth = (a: number, b: number, x: number): number => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export class View {
  fwd: Vec3 = [0, 0, -1]; right: Vec3 = [1, 0, 0]; up: Vec3 = [0, 1, 0];
  tanX = 1; tanY = 1;
  camR = R; alt = 0; // distance from the centre, height above the sea
  camDir: Vec3 = [0, 1, 0];
  jitter: [number, number] = [0, 0]; // in clip units
  vp: Mat4 = new Float32Array(16); // jittered
  prevVp: Mat4 = new Float32Array(16); // unjittered, last frame
  prevCam: Vec3 = [0, 0, 0];
  skyUp: Vec3 = [0, 1, 0]; skyT: Vec3 = [1, 0, 0]; skyB: Vec3 = [0, 0, 1];
  horizon = 1.6; skyTop = 0;
  airCam: Vec3 = [0, R, 0];
  froxNear = 0; froxLen = 300; froxPow = 2; airThin = 1; skyThin = 1; mist = 0; airHeight = 27; airBase = 0;
  skyR = R; skyCam: Vec3 = [0, R, 0]; skyHorizon = 1.6; space = 0; // the sky near the ground belongs to a much larger planet
  local = 0; // 0: all clouds share the hour of the observer, as under a wide sky; 1: every place on the little globe has its own
  moon: Vec3 = [0, 1, 0]; moonE: Vec3 = [0, 0, 0]; night: Vec3 = [0, 0, 0]; // moonlight, starlight
  dust = 0; // what hangs in the air after an impact or an eruption: it takes the blue out of everything
  clear = 1; // share of it that reaches the sky overhead
  noon = 0; // 1 under a high sun
  day = 1; // sun height at the camera, 0 night .. 1 day
  dusk = 0; // 1 while the sun sits on the horizon
  keyMoon = false; // the shadow cascades follow the moon instead of the sun
  cut = true; // the camera teleported: throw the history away

  update(f: Frame, first: boolean): void {
    const c = f.cam;
    this.prevCam = this.lastCam;
    this.prevVp = this.lastVp;
    this.fwd = norm(c.fwd);
    this.right = norm(cross(this.fwd, c.up));
    this.up = cross(this.right, this.fwd);
    this.tanY = Math.tan(c.fovY / 2);
    this.tanX = (this.tanY * f.width) / f.height;
    const k = (f.index % 16) + 1, jx = (halton(k, 2) - 0.5) * 2 / f.width, jy = (halton(k, 3) - 0.5) * 2 / f.height;
    this.jitter = [jx, jy];
    const j = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, jx, jy, 0, 1]);
    this.vp = mul4(j, f.viewProj);
    this.camR = len(c.pos); this.camDir = norm(c.pos); this.alt = this.camR - R;
    this.cut = first || Math.hypot(c.pos[0] - this.lastCam[0], c.pos[1] - this.lastCam[1], c.pos[2] - this.lastCam[2]) > 6 + this.alt * 0.4;
    if (first) { this.prevCam = c.pos; this.prevVp = f.viewProj; }
    this.lastCam = [...c.pos] as Vec3; this.lastVp = f.viewProj;

    // sky table frame
    this.skyUp = this.camDir;
    let t = tangent(f.sun, this.skyUp);
    if (len(t) < 1e-3) t = tangent(Math.abs(this.skyUp[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], this.skyUp);
    this.skyT = norm(t); this.skyB = cross(this.skyUp, this.skyT);
    const r = Math.max(this.camR, R + 0.6);
    this.airCam = mul(this.camDir, r);
    this.horizon = Math.PI - Math.asin(R / r);
    this.skyTop = r > R + AIR_TOP ? Math.PI - Math.asin((R + AIR_TOP) / r) : 0;

    // air volume: hugs the camera on the ground, brackets the planet from space
    const space = smooth(30, 420, this.alt), topR = R + AIR_TOP;
    const enter = Math.max(0, this.camR - topR), leave = Math.sqrt(Math.max(0, this.camR ** 2 - (R - 30) ** 2)) + 190;
    this.froxNear = enter * 0.98;
    this.froxLen = leave - this.froxNear;
    this.froxPow = 2.1 - 1.0 * space;
    // distant hills stay readable from the ground, continents from space
    const far = (this.space = smooth(90, 430, this.alt)); this.local = 0.22 + 0.78 * smooth(24, 120, this.alt);
    this.airHeight = 27 - 21.6 * far; this.airBase = 15 * far;
    this.airThin = 0.10 + 0.20 * smooth(25, 300, this.alt);
    this.skyThin = 1 + 0.45 * far; // the rim itself may glow
    // summits and clouds are still deep inside the sky; it only thins out above them
    const lift = Math.max(0.6, this.alt * (0.22 + 0.78 * smooth(70, 260, this.alt)));
    this.skyR = Math.exp(Math.log(2800) + (Math.log(R) - Math.log(2800)) * smooth(30, 260, this.alt));
    this.skyCam = mul(this.camDir, this.skyR + lift);
    this.skyHorizon = Math.PI - Math.asin(this.skyR / (this.skyR + lift));
    const mu = dot(this.camDir, f.sun);
    this.day = smooth(-0.12, 0.16, mu); this.dusk = smooth(0.30, 0.05, mu) * smooth(-0.24, -0.04, mu) * (1 - far);
    this.mist = 0.0035 * smooth(0.55, 0.12, mu) * (1 - smooth(20, 90, this.alt)) + 0.0006;

    // the moon keeps the night side company
    const ax = norm(cross(f.sun, Math.abs(f.sun[1]) < 0.95 ? [0, 1, 0] : [1, 0, 0]));
    this.moon = rotate(rotate(mul(f.sun, -1), ax, 0.42), f.sun, 0.9);
    const m = 0.30 - 0.15 * far; // from space the night side is dark, so the towns can glow
    this.noon = smooth(0.24, 0.60, mu) * (1 - far); this.clear = 1 - 0.5 * this.noon; // under a high sun the same dust would turn the whole sky into mustard: there it stays near the ground it came from
    const u = (this.dust = clamp(f.sim.dust, 0, 1.3) * this.clear), dim: Vec3 = [Math.exp(-0.25 * u), Math.exp(-0.75 * u), Math.exp(-1.7 * u)];
    this.moonE = [0.42 * m * dim[0], 0.6 * m * dim[1], m * dim[2]]; this.night = [0.0042 * (1 + 0.5 * u), 0.0062 * dim[1], 0.0125 * dim[2]];
    this.keyMoon = mu < -0.2;
  }
  private lastCam: Vec3 = [0, 0, 0];
  private lastVp: Mat4 = new Float32Array(16);
  /** Point the camera cares about on the way to the ground, for the shadow cascades. */
  focus(k: number): Vec3 { return mix3(this.lastCam, [this.lastCam[0] + this.fwd[0] * k, this.lastCam[1] + this.fwd[1] * k, this.lastCam[2] + this.fwd[2] * k], 1); }
}
