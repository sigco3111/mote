/** What every power gets to work with, and what it has to look like. Shared by all files in src/powers. */
import { type Bus, type Drawable, type Frame, MIGHT, type Omen, R, type Renderer, type ToolId } from '../contracts';
import type { TexPair } from '../flora/bake';
import type { Emitter } from '../fx/particles';
import type { VolumeSource } from '../fx/volumes';
import type { GL } from '../gl/gl';
import { dot, len, sub, type Vec3 } from '../math';
import type { Debris } from './debris';

export interface Kit {
  readonly gl: GL;
  readonly renderer: Renderer;
  readonly bus: Bus;
  /** Particles on the GPU, lit, with soft edges: kinds and birth places in src/fx/particles.ts. */
  emit(e: Emitter): void;
  /** Ray-marched clouds share one half-resolution pass: put yours into the list once. Header for the shader: volumeGlsl. */
  readonly volumes: VolumeSource[];
  readonly volumeGlsl: string;
  /** Tiling 3D noise (RGBA) that the volumes and particles use. */
  readonly noise: WebGLTexture;
  /** Bark, stone, wood and leaf sprigs painted at start (src/flora/bake.ts: layers MAT and SPRIG0 + SPRIG). */
  readonly atlas: TexPair;
  /** Scene depth as a plain texture (window z in r), valid inside transparent(). */
  depth(): WebGLTexture;
  /** Planks, roofs, uprooted trees, boats and stones that fly about and obey Omen.pull. */
  readonly debris: Debris;
  /** Big solid things a power has put into the world: each pushes a body of this radius out of itself and returns the corrected place. */
  readonly solids: Array<(pos: Vec3, radius: number) => Vec3>;
  /** Tear out the trees standing here, returned so that they can be thrown about. */
  uproot(dir: Vec3, radius: number): Array<{ pos: Vec3; size: number }>;
  /** Bring down the houses here; returns those that fell just now. */
  wreck(dir: Vec3, radius: number): Array<{ pos: Vec3; size: number }>;
  /** Time turns back within radius m; call it every frame while the ring grows. Ruins fly together again (1.6 s each), fallen, burnt and torn-out trees return, blocks and thrown earth go. Returns how many houses began just now. */
  mend(dir: Vec3, radius: number): number;
}

/** One power of the bar. Created after the first picture is on the screen; it may own several events that run at the same time. */
export interface Power {
  readonly id: ToolId;
  readonly drawables: Drawable[];
  /** The button is down and the pointer is on `at` (world point), every frame; first = the press. The world must answer in the same frame. */
  use(at: Vec3, first: boolean, f: Frame): void;
  /** Every frame, also when nothing is going on: move on, push lights, call f.sim.world, emit particles. */
  update(f: Frame): void;
  /** What people, animals, plants and loose things should know about right now. */
  omens(): Omen[];
}
export type MakePower = (kit: Kit) => Power;

/** Metres along the ground between two directions (or points). */
export const arc = (a: Vec3, b: Vec3): number => R * Math.acos(Math.min(1, Math.max(-1, dot(a, b) / Math.max(1e-9, len(a) * len(b)))));
/** From far out everything has to be bigger to be seen: 1 at the shoulder, 2.4 with the whole planet in view; times what the visitor asks for. */
export const scaleAt = (zoom: number): number => Math.min(3.4, (1 + 1.4 * Math.min(1, Math.max(0, zoom)) ** 2) * MIGHT.now);
export const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export const rnd = (a: number, b: number): number => a + Math.random() * (b - a);
/** Sum of everything that pulls at a loose body at p. */
export function pullAt(omens: Omen[], p: Vec3): Vec3 {
  const a: Vec3 = [0, 0, 0];
  for (const o of omens) if (o.pull && o.power > 0) { const q = o.pull(p); a[0] += q[0]; a[1] += q[1]; a[2] += q[2]; }
  return a;
}
/** Straight distance from the eye, for deciding how much detail is worth it. */
export const away = (f: Frame, p: Vec3): number => len(sub(p, f.cam.pos));
