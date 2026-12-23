/** Everything that grows, stands or lives on the planet: grass, flowers, trees, rocks, villages, wildlife. */
import type { Bus, Drawable, Frame, Renderer } from '../contracts';
import type { GL } from '../gl/gl';
import { dot, norm, type Vec3 } from '../math';
import type { SimX } from '../sim/sim';
import { bakeAtlas, type TexPair } from './bake';
import { Ejecta } from './ejecta';
import { Field } from './field';
import { Grass } from './grass';
import { Haze } from './haze';
import { Mask } from './mask';
import { Pits } from './pits';
import { Rocks } from './rocks';
import { Scatter } from './scatter';
import { Sites } from './sites';
import { Trees } from './trees';
import { Villages } from './village';

export interface Flora {
  drawables: Drawable[];
  /** Materials and tree shapes, for whatever tears them out (src/powers/debris.ts). */
  readonly atlas: TexPair;
  readonly trees: Trees;
  update(f: Frame): void;
  /** Push a body of the given radius out of trunks, rocks and houses. Returns the corrected position. */
  collide(pos: Vec3, radius: number): Vec3;
  /** Villages with houses, doors, paths, squares, piers and boats (src/flora/village.ts): where the people live. Filled on the first frame. */
  readonly villages: Villages;
  /** Tear out the trees within radius m (they vanish from the ground); returns where they stood and how tall they were. */
  uproot(dir: Vec3, radius: number): Array<{ pos: Vec3; size: number }>;
  /** Bring down the houses within radius m; returns those that fell just now. */
  wreck(dir: Vec3, radius: number): Array<{ pos: Vec3; size: number }>;
  /** Time turns back within radius m; call it every frame while the ring grows. Ruins fly together again (1.6 s each), torn tiles fly back, fallen and burnt trees rise green, torn-out ones return, blocks, thrown earth and root holes go. Returns how many houses began just now. */
  mend(dir: Vec3, radius: number): number;
}
export function createFlora(gl: GL, r: Renderer, bus: Bus): Flora {
  const field = new Field(gl), mask = new Mask(gl), sites = new Sites(gl, field, mask), grass = new Grass(gl, r, field, mask);
  const atlas = bakeAtlas(gl, field.noise), trees = new Trees(gl, r, field, sites, atlas), villages = new Villages(gl, r, field, sites, atlas);
  const scatter = new Scatter(gl, r, field, atlas, mask), rocks = new Rocks(gl, r, field, atlas, mask), haze = new Haze(gl, r, field, villages), pits = new Pits(gl, r, field), ejecta = new Ejecta(gl, r, field, atlas);
  const drawables: Drawable[] = [villages, rocks, ejecta, trees, pits, scatter, grass, haze];
  haze.smoulder = (f) => ejecta.smoulder(f, sites);
  let settled = false;
  // Nothing is left standing where the rock comes down; what stands further out meets the shock front.
  // The event says only "0..1"; how wide the hole of a chosen, bigger stone is, the simulation knows (src/sim/sim.ts, Impact).
  const struck: Array<{ pos: Vec3; energy: number }> = []; bus.on('impact', ({ pos, energy }) => { struck.push({ pos: [...pos], energy }); });
  const strike = (f: Frame): void => { for (const s of struck.splice(0)) {
    const d = norm(s.pos), all = (f.sim as Partial<SimX>).impacts ?? [], m = all.find((q) => q.age < 1 && dot(q.dir, d) > 0.9999), hole = m?.radius ?? 25 * s.energy ** 0.6;
    sites.uproot(s.pos, hole * 1.2, (id) => trees.tall(id)); villages.wreck(s.pos, hole * 1.7); ejecta.hit(s.pos, hole, m?.energy ?? s.energy); } };
  const api: Flora = {
    drawables, villages,
    uproot(dir, radius) { const out = sites.uproot(dir, radius, (id) => trees.tall(id)); pits.add(out); return out; },
    wreck: (dir, radius) => villages.wreck(dir, radius),
    mend(dir, radius) { sites.mend(dir, radius); ejecta.mend(dir, radius); pits.mend(dir, radius); return villages.mend(dir, radius); },
    update(f) {
      strike(f);
      field.update(f);
      sites.update(f);
      if (!settled) { settled = true; villages.found(f.sim); mask.paint(villages.clearings()); sites.replant(); sites.update(f); }
      villages.update(f);
      rocks.update(f);
      grass.update(f, sites);
      scatter.update(f, sites);
      haze.update(f);
      pits.update(f);
      ejecta.update(f);
    },
    collide: (p, radius) => ejecta.collide(rocks.collide(trees.collide(villages.collide(p, radius), radius), radius), radius),
    atlas, trees,
  };
  Object.assign(window, { __FLORA: { gl, api, field, sites, grass, atlas, trees, villages, rocks, scatter, haze, drawables } }); // test hook, like __MOTE
  return api;
}
