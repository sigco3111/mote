/** The catalogue: every sound by name, in the order it is wanted. Rendering one is pure and repeatable (seeded by its name). */
import { type Clip, Rng } from '../dsp';
import { BODY } from './body';
import { CROWD } from './crowd';
import { FORCE } from './force';
import { GIFT } from './gifts';
import { MUSIC } from './music';
import { NATURE, type Recipes } from './nature';
import { POWER } from './powers';

const ALL: Recipes = { ...NATURE, ...BODY, ...FORCE, ...POWER, ...GIFT, ...CROWD, ...MUSIC };

/** First what the fall from space needs, then what stands around the landing place, then the rest. */
const FIRST = [/^hall$/, /^strings\./, /^piano\./, /^halo/, /^glass/, /^wind|^rush/, /^breath/, /^whoosh/, /^grass/, /^step\.grass/, /^land/, /^leaves/, /^bird/, /^surf|^wave\.\d/, /^step/, /^jump|^jet/, /^raise|^dig|^pluck|^tick/, /^valley/, /^call|^meteor|^impact|^weight|^debris|^clods|^boulder|^shock/, /^rain|^thunder|^bolt|^ringing/, /^quake|^burst|^embers|^fountain|^chuff/, /^twister|^grit|^whistle|^splinter/, /^hole|^implode|^tremble/, /^shingle|^wall|^crash/, /^roots|^choir/, /^rewind|^mend/, /^chime|^lute|^drum|^jingle|^paper/, /^rocket|^salute|^sizzle/, /^gasp|^scream|^cheer/, /^brook|^splash|^stroke/, /^lava|^pray|^mourn|^laugh|^labour/, /^cricket|^frog|^owl/, /^fire/];
const rank = (n: string): number => { const i = FIRST.findIndex((r) => r.test(n)); return i < 0 ? 99 : i; };
export const NAMES = Object.keys(ALL).sort((a, b) => rank(a) - rank(b));

const seed = (s: string): number => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h | 0; };

/** lite: phones get every buffer at two thirds of its rate, never below 22 kHz. */
export function render(name: string, lite = false): Clip {
  const [rate, make] = ALL[name];
  return make(new Rng(seed(name)), lite ? Math.max(22050, Math.round(rate * 0.667)) : rate);
}
