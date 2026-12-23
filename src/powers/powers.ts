/**
 * The powers: loads them one by one once the planet is on the screen, hands them the visitor's button, and tells the rest of the world
 * what is going on (Frame.omens). Each power lives in its own file.
 */
import type { Drawable, Frame, Omen, ToolId } from '../contracts';
import { len, mad, mul, norm, type Vec3 } from '../math';
import { R } from '../contracts';
import { createFeast } from './feast';
import { createHole } from './hole';
import { arc, type Kit, type MakePower, type Power, smooth } from './kit';
import { createLife } from './life';
import { createMend } from './mend';
import { createStorm } from './storm';
import { createTwister } from './twister';
import { createVolcano } from './volcano';
import { createWave } from './wave';

const MAKERS: MakePower[] = [createTwister, createStorm, createVolcano, createWave, createHole, createLife, createMend, createFeast];

export class Powers {
  private readonly list: Power[] = [];
  private waiting: { tool: ToolId; at: Vec3 } | null = null; // pressed before that power was there

  constructor(private readonly kit: Kit) {}

  /** Build the powers one after the other; settle() waits for the compiler without freezing the page. */
  async load(settle: () => Promise<void>, add: (d: Drawable) => void): Promise<void> {
    for (const d of this.kit.debris.drawables) add(d);
    const made = MAKERS.map((make) => make(this.kit));
    await settle();
    for (const p of made) { for (const d of p.drawables) add(d); this.list.push(p); }
  }

  use(tool: ToolId, at: Vec3, first: boolean, f: Frame): void {
    if (tool === 'meteor' || tool === 'raise' || tool === 'dig' || tool === 'rain' || tool === 'seed') { f.sim.useTool(tool, at, f.dt, first); return; }
    const p = this.list.find((x) => x.id === tool);
    if (p) p.use(at, first, f); else if (first) this.waiting = { tool, at };
  }

  update(f: Frame): void {
    if (this.waiting && this.list.length) { const w = this.waiting; this.waiting = null; this.use(w.tool, w.at, true, f); }
    for (const p of this.list) p.update(f);
    f.omens.length = 0;
    f.omens.push(...this.stones(f));
    for (const p of this.list) f.omens.push(...p.omens());
    f.omens.sort((a, b) => b.power - a.power);
    this.kit.debris.update(f);
  }

  // ---- The meteor belongs to src/sim; this is how the world hears of it.
  private marks: Array<{ dir: Vec3; age: number; energy: number }> = [];
  private struck: Array<{ dir: Vec3; energy: number }> = [];
  private aim: { dir: Vec3; age: number } | null = null;
  listen(): void {
    this.kit.bus.on('meteorLaunch', (e) => { this.aim = { dir: norm(e.target), age: 0 }; });
    this.kit.bus.on('impact', (e) => { this.aim = null; this.struck.push({ dir: norm(e.pos), energy: e.energy }); });
  }
  private stones(f: Frame): Omen[] {
    for (const s of this.struck.splice(0)) this.marks.push({ dir: s.dir, age: 0, energy: s.energy });
    for (const m of this.marks) m.age += f.dt;
    this.marks = this.marks.filter((m) => m.age < 45).slice(-4);
    const out: Omen[] = [];
    if (this.aim) {
      this.aim.age += f.dt;
      out.push({ kind: 'meteor', dir: this.aim.dir, pos: f.sim.meteor?.pos ?? mul(this.aim.dir, R + 300), radius: 45, reach: 260, power: 0.9, age: this.aim.age, phase: 'coming' });
    }
    const blast = f.sim.blast;
    for (const m of this.marks) {
      const dir = m.dir, now = m.age < 6;
      out.push({
        kind: 'meteor', dir, pos: mul(dir, R + f.sim.ground(dir).h + 6), radius: 45, reach: now ? 260 : 90, power: smooth(45, 20, m.age) * m.energy, age: m.age, phase: now ? 'now' : 'after',
        // The shock front throws what it passes, outwards and up.
        pull: blast && now ? (p) => {
          const d = arc(p, dir), near = Math.abs(d - blast.front);
          if (near > 14) return [0, 0, 0];
          const up = norm(p), out = norm(mad(mad(up, dir, -1), up, -(1 - (up[0] * dir[0] + up[1] * dir[1] + up[2] * dir[2])))), k = blast.power * (1 - near / 14) * 130 * smooth(260, 40, d) * smooth(70, 5, len(p) - R);
          return mad(mul(out, k), up, k * 0.55);
        } : undefined,
      });
    }
    return out;
  }
}
