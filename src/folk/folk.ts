/** The people and animals of the planet. Built after the first picture; the clothes are sewn in a worker. */
import { type Bus, type Drawable, type Frame, type Renderer } from '../contracts';
import type { Flora } from '../flora/flora';
import type { GL } from '../gl/gl';
import { Birds } from './birds';
import { Dust } from './dust';
import { Figures, ROWS } from './figures';
import { Fires } from './fires';
import { Herd } from './herd';
import { People } from './people';
import type { Sewn } from './tailor.worker';
import { Town } from './town';
import { Whales } from './whales';
import Tailor from './tailor.worker?worker&inline';

export interface Folk { drawables: Drawable[]; update(f: Frame): void }

/** Rows of the bone texture: people, then sheep, then fire places, then the whale. */
const PEOPLE = 256, FIRES = 16, WHALE = ROWS - 1, FIRE0 = WHALE - FIRES;

export function createFolk(gl: GL, r: Renderer, bus: Bus, flora: Flora): Folk {
  const figs = new Figures(gl, r), fires = new Fires(gl, r, figs), people = new People(figs, bus, 0, PEOPLE), herd = new Herd(figs, bus, PEOPLE, FIRE0), birds = new Birds(gl, r), whales = new Whales(figs, bus, WHALE), dust = new Dust(gl, r); people.dust = herd.dust = dust;
  const tailor = new Tailor();
  let left = 3 * 3 + 2 + 2, settled = false, cost = 0; const parts = [0, 0, 0, 0, 0, 0];
  tailor.onmessage = (e: MessageEvent<Sewn>) => { figs.load(e.data); if (--left === 0) tailor.terminate(); };
  people.torch = (at, power, seed) => fires.add(at, 0.34, seed, power);
  Object.assign(window, { __FOLK: { figs, people, herd, birds, whales, fires, get ms() { return cost; }, parts, get ready() { return left === 0; } } }); // test hook, like __MOTE
  return {
    drawables: [figs.drawable, birds.drawable, dust.drawable, fires.drawable],
    update(f) {
      if (!settled) {
        if (!flora.villages.list.length) return; settled = true; const towns = flora.villages.list.map((v, i) => new Town(v, f.sim, i));
        people.settle(towns, f.sim); herd.settle(towns, f.sim); birds.settle(towns, (d) => f.sim.ground(d).h); fires.settle(towns.slice(0, FIRES), FIRE0);
      }
      const t0 = performance.now(); let t = t0; const part = (i: number): void => { const n = performance.now(); parts[i] += (n - t - parts[i]) * 0.05; t = n; };
      fires.begin(); people.update(f); part(0); herd.update(f); part(1); birds.update(f); part(2); whales.update(f); part(3); fires.update(f); dust.update(f); part(4); figs.flush(); part(5); cost += (performance.now() - t0 - cost) * 0.05;
    },
  };
}
