/**
 * MOTE - the shared contract. Every module is built against this file and talks to the others only through it.
 *
 * Space: planet centre = origin, metres, right-handed. Sea level = radius R. "dir" = unit vector from the centre.
 * Local up at p = normalize(p). The planet does not rotate; the sun direction moves instead.
 */
import type { GL, Program } from './gl/gl';
import type { Mat4, Vec3 } from './math';

export const R = 300; // sea level radius, m
export const H_MIN = -45; // deepest sea floor
export const H_MAX = 70; // highest peak
export const CLOUD_LO = 48; // cloud shell bottom, m above sea level (peaks pierce it)
export const CLOUD_HI = 92;
export const AIR_TOP = 170; // visual top of the atmosphere
export const GRAVITY = 14;

/**
 * Planet state on the GPU: two seamless cubemaps, sampled by dir with linear filtering.
 *   surf (RGBA32F): r = ground height above R (m)   g = water depth above the ground (m, 0 = dry; sea included)
 *                   b = heat (0..1 glowing rock, >1 molten)   a = foam / turbulence of the water (0..1)
 *   life (RGBA16F): r = forest density 0..1   g = moisture 0..1   b = settlement 0..1 (houses, night lights)
 *                   a = scorch / ash 0..1
 * Water surface radius at dir = R + surf.r + surf.g where surf.g > 0.
 */
export interface PlanetState {
  surf: WebGLTexture;
  life: WebGLTexture;
  size: number; // texels per cube face edge
}

export interface Ground {
  h: number; // ground height above R
  water: number; // water depth there
  normal: Vec3; // ground normal
}

/** What the visitor can do to the world. 'raise' is the bar's "Shape" (Shift held = 'dig'); 'rain' and 'seed' are small old tools, no longer in the bar. */
export type ToolId = 'meteor' | 'volcano' | 'twister' | 'storm' | 'wave' | 'hole' | 'life' | 'mend' | 'feast' | 'raise' | 'dig' | 'rain' | 'seed';
/** The powers, in the order of the bar and of the keys 1-9, 0. */
export const POWERS: ToolId[] = ['meteor', 'volcano', 'twister', 'storm', 'wave', 'hole', 'life', 'mend', 'feast', 'raise'];
/** Gifts, not disasters: nobody runs from them. */
export const isGift = (t: ToolId): boolean => t === 'life' || t === 'mend' || t === 'feast' || t === 'rain' || t === 'seed';
/** How big the visitor wants the next power (T and wheel): 1 = as it was made, 0.5..2. main.ts sets it every step; read it when something is born, never later. */
export const MIGHT = { now: 1 };

/**
 * Something mighty is going on. Every power (src/powers) shows one of these per event in Frame.omens, every frame; people, animals, plants,
 * houses, loose things, the explorer, the camera and the sound react to them, whatever the power is.
 */
export interface Omen {
  kind: ToolId;
  dir: Vec3; // the spot on the ground it is about (unit vector)
  pos: Vec3; // its heart in the world: the stone in the sky, the middle of the funnel, the hole
  radius: number; // m on the ground: inside it things are burnt, drowned, torn up, lifted (life: blessed)
  reach: number; // m on the ground: within it people notice and act: they run away, or (life) come and dance
  power: number; // 0..1 right now
  age: number; // s since it began
  phase: 'coming' | 'now' | 'after'; // announced (a stone in the sky, the sea drawing back) | at work | over, the wounds still fresh
  /** Acceleration (m/s2) it puts on a loose body at p: a person, a sheep, a plank, a tree. */
  pull?(p: Vec3): Vec3;
}

/**
 * What a power may do to the planet. "Every frame" calls are held for this frame only: keep calling while it should last.
 * Everything is clamped inside, works at any place and may be mixed freely.
 */
export interface World {
  /** Lift (speed > 0) or sink (< 0) the ground, m/s in the middle. Rises in ridges; loose slopes slide to rest by themselves. */
  lift(dir: Vec3, radius: number, speed: number, dt: number): void;
  /** Make the ground glow, at least this much: 0.5 burning, 1 glowing rock, 1.75 molten. It cools by itself and sets the forest alight. */
  heat(dir: Vec3, radius: number, heat: number): void;
  /** Strip forest, grass and houses, every frame. power 0..1 = how fast, ash 0..1 = what is left on the ground. */
  strip(dir: Vec3, radius: number, power: number, ash: number): void;
  /** Let life come back at once, every frame: soil, grass, forest, houses; ash and embers go. power 0..1. */
  bless(dir: Vec3, radius: number, power: number): void;
  /** Time turns back, every frame: ground, water and life within radius go to how the world was born, from the rim inwards.
   *  inner = metres from dir that still wait; speed = share of the remaining way per second. Craters and mountains made since are forgotten. */
  mend?(dir: Vec3, radius: number, inner: number, speed: number, dt: number): void;
  /** Push water away (head > 0) or draw it in (< 0), m of water, every frame. */
  press(dir: Vec3, radius: number, head: number): void;
  /** Send off a ring wave of this height (m); it runs round the planet by itself, or as far as reach (m). */
  ring(dir: Vec3, height: number, reach?: number): void;
  /** Dark cloud and rain, every frame. power 0..1. haste = how many times faster than usual the sky closes (1 = two seconds). */
  rain(dir: Vec3, radius: number, power: number, haste?: number): void;
  /** Throw dust into the air of the whole planet (added, 0..1). */
  dust(amount: number): void;
  /** One stroke of lightning, from the clouds to the ground here. */
  bolt(dir: Vec3): void;
  /** Throw a glowing block that flies on its own and burns where it lands. size 0.5..3 m. */
  block(pos: Vec3, vel: Vec3, size: number): void;
  /** Once: a shock front runs out over the ground from here (Sim.blast): grass and trees bend, clouds tear, people fall. power 0..1, 1 = the meteor. */
  shock?(dir: Vec3, power: number): void;
}

export interface Sim {
  readonly state: PlanetState; // textures may ping-pong: read this every frame, never cache them
  readonly storm: Vec3; // direction of the strongest rain cell (unit) ...
  readonly stormPower: number; // ... and its strength 0..1 (clouds darken and thicken around it)
  readonly dust: number; // 0..1 global dust / ash in the air after an impact (sky reddens, sun dims)
  /** Shock front racing over the ground: bends grass and trees, tears the clouds open, throws the player. */
  readonly blast: { dir: Vec3; front: number; power: number } | null; // front = metres along the surface from dir
  readonly meteor: { pos: Vec3; vel: Vec3; radius: number } | null; // the incoming one, while in flight
  /** Slow global read-outs, 0..1 (share of the land / of the starting value). */
  readonly vitals: { forest: number; lights: number; water: number };
  /** The hands of the powers. */
  readonly world: World;
  /** CPU ground query for physics; up to a few frames late near fresh edits. */
  ground(dir: Vec3): Ground;
  /** March a ray against ground + water. null = missed the planet. */
  raycast(origin: Vec3, dir: Vec3): { pos: Vec3; dist: number; water: boolean } | null;
  /** Hold a tool on a point; called every frame while the button is down. meteor: only on the first frame. */
  useTool(tool: ToolId, target: Vec3, dt: number, first: boolean): void;
  update(f: Frame): void;
}

export interface Camera {
  pos: Vec3;
  fwd: Vec3;
  up: Vec3;
  fovY: number;
  near: number;
  far: number;
}

export interface PlayerInfo {
  pos: Vec3; // feet
  vel: Vec3;
  up: Vec3;
  heading: Vec3; // unit tangent the body faces
  grounded: boolean;
  swimming: boolean;
  flying: boolean; // jet pack thrust on
}

export type Quality = 'low' | 'medium' | 'high';

/** Local light for litSurface(). Push into Frame.lights in your update(); main.ts clears the list every frame. */
export interface PointLight {
  pos: Vec3;
  color: Vec3; // linear, already multiplied by intensity
  radius: number; // m, light is zero beyond it
}

/** Rebuilt by main.ts every frame, then handed to every module in the order actor -> sim -> flora -> fx -> render -> sound -> ui. */
export interface Frame {
  gl: GL;
  time: number; // s, scaled by slow motion
  dt: number; // s, clamped, scaled
  realDt: number;
  index: number;
  width: number; // internal render size, px
  height: number;
  cam: Camera;
  viewProj: Mat4; // unjittered
  sun: Vec3; // unit, towards the sun
  zoom: number; // 0 = over the shoulder ... 1 = whole planet in view (continuous)
  player: PlayerInfo;
  quality: Quality;
  lean: boolean; // a weak graphics chip: the same world and every power, worked out more sparingly. Never true on a card that can do without (src/perf)
  sim: Sim;
  lights: PointLight[]; // the renderer uses the strongest few near the camera
  aim: Vec3 | null; // world point under the crosshair
  tool: ToolId;
  using: boolean; // tool button is down
  started: boolean; // false while the title screen shows the planet from space
  omens: Omen[]; // everything mighty that is going on now, strongest first
  /** The power in the explorer's hands: held = s since the press, free = s since the release (0 while held). null = none in the last 4 s. */
  cast: { tool: ToolId; at: Vec3; held: number; free: number } | null;
}

/** Something that draws itself into the shared HDR scene. Texture units 0-7 are free to use; 8-15 belong to the renderer. */
export interface Drawable {
  name: string;
  /** Depth only, from the light. Render exactly the geometry of opaque(). */
  shadow?(f: Frame, lightViewProj: Mat4): void;
  /**
   * Depth test + write on, culling on (CCW front). Output linear HDR colour, already lit and with applyAir().
   * viewProj may be jittered. Alpha = trust in history for temporal filtering: 1 = still, 0 = moves by itself, -1 = travels with the explorer.
   */
  opaque?(f: Frame, viewProj: Mat4): void;
  /** After sky, sea and clouds. Premultiplied alpha blending on, depth write off. */
  transparent?(f: Frame, viewProj: Mat4): void;
}

export interface Renderer {
  add(d: Drawable): void;
  resize(w: number, h: number): void;
  /**
   * GLSL ES 3.00 chunk to paste after `precision highp float;` in any fragment shader. It declares its uniforms and:
   *   vec3 litSurface(vec3 wpos, vec3 n, vec3 albedo, float rough, float translucency, float ao)  sun + shadow + sky light
   *   vec3 applyAir(vec3 colour, vec3 wpos)   aerial perspective between the camera and wpos
   *   float sunShadow(vec3 wpos)              0..1
   *   samplerCube uSurf, uLife; vec3 uCam, uSun; float uTime
   */
  readonly litGlsl: string;
  /** Set the uniforms / textures that litGlsl declares. Call after program.use(), every frame. */
  bindLit(p: Program, f: Frame): void;
  /** Scene depth (window-space, DEPTH_COMPONENT32F) and size; valid during transparent(). */
  readonly sceneDepth: WebGLTexture;
  render(f: Frame): void;
}

/** Everything that audio, camera shake, UI and wildlife may react to. */
export interface Events {
  loading: { done: number }; // 0..1 while the shaders compile and the world is made; the page stays responsive
  ready: object; // the first frame is about to be drawn
  begin: object; // the visitor pressed start: camera falls from space to the walker in one shot
  step: { surface: 'grass' | 'rock' | 'sand' | 'snow' | 'water'; speed: number };
  jump: object;
  land: { speed: number };
  splash: { pos: Vec3; size: number };
  tool: { tool: ToolId; pos: Vec3; first: boolean };
  toolSelect: { tool: ToolId };
  meteorLaunch: { target: Vec3; eta: number }; // eta = s until impact
  meteorEntry: { pos: Vec3 }; // hits the air
  impact: { pos: Vec3; energy: number }; // energy 0..1
  wave: { pos: Vec3; height: number }; // big wave breaking near the player
  lightning: { pos: Vec3 };
  thunder: { distance: number };
  shake: { amount: number };
  /** A turning point of a power other than the meteor: it gathers, strikes (may repeat), ends. power 0..1. */
  power: { tool: ToolId; phase: 'gather' | 'strike' | 'end'; pos: Vec3; power: number };
  /** Voices of a group of people. */
  crowd: { mood: 'gasp' | 'scream' | 'cheer' | 'pray' | 'mourn' | 'work' | 'play'; pos: Vec3; count: number };
  slowmo: { scale: number; seconds: number };
  /** A power asks the sun to glide there and to stay for `hold` seconds. The visitor's own hand on the sun ends it at once. */
  dusk: { sun: Vec3; seconds: number; hold: number };
  /** A shell of the feast has burst in the sky. size about 1. */
  firework: { pos: Vec3; size: number };
}
export class Bus {
  private m = new Map<string, Array<(e: never) => void>>();
  on<K extends keyof Events>(k: K, fn: (e: Events[K]) => void): void {
    const l = this.m.get(k) ?? [];
    l.push(fn as (e: never) => void);
    this.m.set(k, l);
  }
  emit<K extends keyof Events>(k: K, e: Events[K]): void {
    for (const fn of this.m.get(k) ?? []) (fn as (e: Events[K]) => void)(e);
  }
}

/** Input is collected in src/actor/input.ts and read by the actor; the UI may write to it (touch, buttons). */
export interface InputState {
  move: [number, number]; // x = right, y = forward, -1..1
  look: [number, number]; // accumulated radians since last frame; consumer resets to 0
  zoomDelta: number; // wheel, consumer resets
  jump: boolean; // held (jet pack while in the air)
  run: boolean;
  use: boolean; // tool button held
  tool: ToolId;
  sunDrag: [number, number]; // accumulated 0.005 per CSS pixel (right, down), consumer (main.ts) resets
  // Optional extras for the figure (src/actor). Absent = not used.
  cursor?: [number, number] | null; // free pointer in NDC (-1..1, y up): tools aim there; null = screen centre
  home?: boolean; // set once to bring the explorer home, consumer resets
  dive?: boolean; // held: swim downwards
  // Optional extras (the menu in src/ui writes them, nobody resets them). Absent = default.
  mouseLook?: boolean; // true: the game holds the pointer (moving looks, a dot aims). The interface sets it: the default for a mouse, off with "Free pointer"
  caught?: boolean; // the pointer is held right now
  paused?: boolean; // left the full screen with Esc: keys and mouse rest until the next click on the picture (src/ui sets it)
  loose?: boolean; // the visitor has it back for a moment (Esc, Tab, another window): the next click on the world only takes it again
  dot?: boolean; // nobody sees a pointer, yet something is aimed at: a dot belongs at `cursor` (caught pointer, game pad)
  lookSpeed?: number; // factor on every look gesture, 0.3..3, 1 = normal
  // Optional extras for the controls (src/actor/input.ts).
  go?: [number, number] | null; // set once: go to the place at this point of the picture (NDC), consumer resets
  edgeLook?: number; // how strongly a pointer resting at the edge of the picture turns the view, 0..2, 1 = normal, 0 = never
  sunHeld?: boolean; // the visitor has the sun (or the sky) in the hand
  size?: number; // how big the powers are, 0.5..2 (T held and wheel); absent = 1
  sizing?: boolean; // T is down: show where the power would land and how far it reaches
  // Optional extra for touch (src/ui/touch.ts).
  zoomTo?: number | null; // set: the camera goes to this height and stays there, 0 = his shoulder, 1 = space; consumer resets
  level?: boolean; // fingers: in the air only the two pads change his height, never the view. True only while the hand on the game is a finger
}

/** Radius (m) of the brush that shapes the land: small close to the eye, so that the hill is not bigger than the view; wide from space. */
export const brushAt = (distance: number, zoom: number): number => {
  const near = Math.min(14, Math.max(4.5, 1.8 + 0.3 * distance)), k = Math.min(1, Math.max(0, (zoom - 0.1) / 0.25));
  return (near + (14 * (1 + 4.2 * zoom * zoom) - near) * k * k * (3 - 2 * k)) * MIGHT.now;
};
