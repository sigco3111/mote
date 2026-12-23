/**
 * Everything that hangs, swings or flaps: pack, pole, lantern, mug, hood, coat skirt and strap ends.
 * All of it is simulated relative to the body and driven by the body's *acceleration*, so it behaves the same at a stroll and at
 * orbital speed. The skirt is a small cloth (10 columns of 2 links) that collides with the thighs.
 */
import { add, clamp, cross, dot, len, mad, mul, norm, sub, tangent, type Vec3 } from '../math';
import type { Animator } from './animate';
import { airAt, type Body, gravityAt } from './body';
import { B, GRIP, J, SHAFT, SKIRT_COLS, skirtPoint } from './explorer';
import { damp, damp3, lerp, qarc, qbasis, qconj, qid, qmul, qnorm, qrot, qslerp, type Quat, qx, qy, wobble } from './quat';

const TIP = J[B.lantern], ALONG = norm(sub(J[B.pole], J[B.staff]));
/** World acceleration and velocity of a point, from its positions. */
class Track {
  v: Vec3 = [0, 0, 0];
  a: Vec3 = [0, 0, 0];
  private p: Vec3 | null = null;
  step(p: Vec3, dt: number, cap = 160): void {
    if (!this.p) { this.p = p; this.v = [0, 0, 0]; this.a = [0, 0, 0]; return; }
    const v = mul(sub(p, this.p), 1 / dt);
    let a = mul(sub(v, this.v), 1 / dt);
    const l = len(a);
    if (l > cap) a = mul(a, cap / l);
    this.p = p; this.v = v; this.a = damp3(this.a, a, 55, dt);
  }
  reset(): void { this.p = null; }
}
const turnBy = (t: Vec3): Quat => { const l = len(t); return l < 1e-6 ? qid() : qnorm([(t[0] / l) * Math.sin(l / 2), (t[1] / l) * Math.sin(l / 2), (t[2] / l) * Math.sin(l / 2), Math.cos(l / 2)]); };
/** Spring in a turning frame: offset d, pushed by the frame's own acceleration. */
class Sway {
  d: Vec3 = [0, 0, 0];
  v: Vec3 = [0, 0, 0];
  constructor(private w: number, private z: number, private max: number) {}
  step(push: Vec3, dt: number, stiff = 1): Vec3 {
    const w = this.w * stiff, f = 1 + 2 * dt * this.z * w + dt * dt * w * w;
    for (let i = 0; i < 3; i++) { this.v[i] = (this.v[i] + dt * (push[i] - w * w * this.d[i])) / f; this.d[i] += this.v[i] * dt; }
    const l = len(this.d);
    if (l > this.max) { const k = this.max / l; this.d = mul(this.d, k); this.v = mul(this.v, 0.6); }
    return this.d;
  }
  reset(): void { this.d = [0, 0, 0]; this.v = [0, 0, 0]; }
}

interface Link { x: Vec3; v: Vec3; r: number }
const N = SKIRT_COLS, at = (c: number, r: number): number => c * 2 + r - 1;
const hang0 = (c: number, r: number): Vec3 => sub(skirtPoint(c, r), J[B.pelvis]);
const linkLen = Array.from({ length: N }, (_, c) => [1, 2].map((r) => len(sub(hang0(c, r), hang0(c, r - 1)))));
const across = Array.from({ length: N - 1 }, (_, c) => [1, 2].map((r) => len(sub(hang0(c, r), hang0(c + 1, r)))));
const panel = (a: Vec3, b: Vec3, l: Vec3, r: Vec3): Quat => { const y = norm(sub(a, b)), z = norm(cross(sub(r, l), y)), x = cross(y, z); return qbasis(x, y, z); };
/** Reference frames of the skirt links in the pattern. */
const panel0 = Array.from({ length: N }, (_, c) => [0, 1].map((s) => qconj(panel(hang0(c, s), hang0(c, s + 1), hang0(Math.min(N - 1, c + 1), s + 1), hang0(Math.max(0, c - 1), s + 1)))));

export class Dangle {
  /** Lantern flame centre, world. */
  flame: Vec3 = [0, 0, 0];
  private pelvis = new Track();
  private base = new Track();
  private tip = new Track();
  private hip = new Track();
  private head = new Track();
  private packs = new Sway(26, 0.32, 0.03);
  private pole = new Sway(10.5, 0.15, 0.42);
  private hood = new Sway(15, 0.32, 0.12);
  private lamp: Vec3 = [0, -1, 0];
  private lampV: Vec3 = [0, 0, 0];
  private mug: Vec3 = [0, -1, 0];
  private mugV: Vec3 = [0, 0, 0];
  private cloth: Link[] = [];
  private leg = new Float64Array(40);
  private side = new Float64Array(2 * N * 4);
  private tails: Link[] = [];
  private fresh = true;
  private ext = 0; // the inner rod, 0 in .. 1 out

  reset(): void { this.fresh = true; }

  update(dt: number, an: Animator, body: Body, wind: Vec3, time: number): void {
    if (an.tick > dt) dt = an.tick; // while the world stands still for him, his clothes move with him
    const { rot, pos } = an, P = body.info.pos, up = body.info.up, g = gravityAt(len(P)), air = Math.max(0.04, airAt(body.altitude)) * (body.mode === 'swim' ? 3 : 1);
    if (this.fresh) for (const t of [this.pelvis, this.base, this.tip, this.hip, this.head]) t.reset();
    const world = (p: Vec3): Vec3 => add(P, p);
    /** Air rushing past, tamed so that 90 m/s flaps harder than 9 but does not tear anything off. */
    const rush = (v: Vec3, k: number, cap: number): Vec3 => { const w = sub(wind, v), l = len(w); return mul(w, (k * air) / (1 + l / cap)); };

    // pack: heavy, strapped to the chest, half a beat late
    this.base.step(world(add(pos[B.chest], qrot(rot[B.chest], [0, 0.1, -0.24]))), dt);
    const d = this.packs.step(mul(qrot(qconj(rot[B.chest]), this.base.a), -0.42), dt);
    rot[B.pack] = qmul(rot[B.chest], qmul(qx(-d[2] * 2.2 + d[1] * 1.2), qy(d[0] * 2)));
    pos[B.pack] = add(pos[B.chest], qrot(rot[B.chest], add(sub(J[B.pack], J[B.chest]), [d[0], d[1], Math.min(0.006, d[2])])));

    // pole: in its loops on the pack, or drawn as a staff; it flies over the left shoulder on its way back
    const st = an.staff, k0 = st.w, home = add(pos[B.pack], qrot(rot[B.pack], sub(GRIP, J[B.pack]))), sr = k0 > 0 ? qslerp(rot[B.pack], st.rot, k0) : rot[B.pack], hump = 4 * k0 * (1 - k0) * (this.ext > 0.5 || !an.tale ? 1 : 0);
    const grip: Vec3 = k0 > 0 ? mad(mad([lerp(home[0], st.at[0], k0), lerp(home[1], st.at[1], k0), lerp(home[2], st.at[2], k0)], up, 0.34 * hump), qrot(rot[B.chest], [1, 0, 0]), 0.24 * hump) : home;
    this.ext = damp(this.ext, an.tale ? 1 : 0, an.tale ? 17 : 12, dt);
    rot[B.staff] = rot[B.shaft] = sr; pos[B.staff] = add(grip, qrot(sr, sub(J[B.staff], GRIP))); pos[B.shaft] = mad(pos[B.staff], qrot(sr, ALONG), -SHAFT * this.ext);
    // a springy rod, bent by its own inertia, the lantern's pull and the air
    const inv = qconj(sr), lever = sub(TIP, J[B.pole]);
    this.tip.step(world(add(pos[B.staff], qrot(sr, sub(TIP, J[B.staff])))), dt);
    const push = add(mul(this.tip.a, -0.75), rush(this.tip.v, 0.32, 30));
    const b = this.pole.step(qrot(inv, push), dt, 1 + 0.75 * k0), th = mul(cross(lever, b), 1 / dot(lever, lever)), share = [0.24, 0.26, 0.28, 0.3];
    let parent: number = B.staff;
    for (let i = 0; i < 4; i++) {
      const k = B.pole + i;
      rot[k] = qmul(rot[parent], turnBy(mul(th, share[i] * 1.25)));
      pos[k] = add(pos[parent], qrot(rot[parent], sub(J[k], J[parent])));
      parent = k;
    }

    // lantern: a free pendulum on the ring at the tip
    const top = add(pos[parent], qrot(rot[parent], sub(TIP, J[parent])));
    this.hip.step(world(top), dt);
    const drive = (track: Track, k: number): Vec3 => add(add(mul(up, -g), mul(track.a, -0.5)), rush(track.v, k, 34));
    [this.lamp, this.lampV] = this.swing(this.lamp, this.lampV, add(drive(this.hip, 0.3), mad(mul(an.gale.push, 0.8), up, an.gale.lift * 0.1)), 0.125, 1.5 + 5 * (body.mode === 'swim' ? 1 : 0), dt);
    rot[B.lantern] = qmul(qarc(qrot(rot[parent], [0, -1, 0]), this.lamp), rot[parent]); pos[B.lantern] = top;
    this.flame = world(mad(top, this.lamp, 0.119));

    // mug on its hook, kept outside the pack
    const hook = add(pos[B.pack], qrot(rot[B.pack], sub(J[B.mug], J[B.pack])));
    [this.mug, this.mugV] = this.swing(this.mug, this.mugV, add(add(mul(up, -g + 0.5 * an.gale.lift), mul(this.base.a, -1)), add(rush(this.base.v, 0.2, 30), an.gale.push)), 0.07, 2.2, dt);
    const outw = qrot(rot[B.pack], [-1, 0, 0]), inwd = -dot(this.mug, outw);
    if (inwd > 0.05) { this.mug = norm(mad(this.mug, outw, inwd - 0.05)); this.mugV = mad(this.mugV, outw, Math.max(0, -dot(this.mugV, outw)) * 1.25); }
    rot[B.mug] = qmul(qarc(qrot(rot[B.pack], [0, -1, 0]), this.mug), rot[B.pack]); pos[B.mug] = hook;

    // hood: its tip drags behind the head
    this.head.step(world(pos[B.head]), dt);
    const hq = rot[B.head], h = this.hood.step(qrot(qconj(hq), add(add(mul(this.head.a, -0.55), rush(this.head.v, 1.5, 16)), mad(mul(an.gale.push, 0.55), up, 0.16 * an.gale.lift))), dt), hl: Vec3 = [0, -0.05, -0.13];
    rot[B.hood] = qmul(hq, turnBy(mul(cross(hl, h), 1 / dot(hl, hl)))); pos[B.hood] = add(pos[B.head], qrot(hq, sub(J[B.hood], J[B.head])));

    this.skirt(dt, an, body, wind, g, air, time);
    this.straps(dt, an, body, wind, g, air, time);
    this.fresh = false;
  }

  private swing(u: Vec3, v: Vec3, force: Vec3, l: number, damping: number, dt: number): [Vec3, Vec3] {
    if (this.fresh) return [norm(force), [0, 0, 0]];
    const n = Math.max(1, Math.ceil(dt / 0.005)), h = dt / n;
    for (let i = 0; i < n; i++) {
      v = mul(mad(v, tangent(force, u), h / l), Math.exp(-damping * h));
      const s = len(v);
      if (s > 26) v = mul(v, 26 / s);
      u = norm(mad(u, v, h)); v = tangent(v, u);
    }
    return [u, v];
  }

  /**
   * Two thighs and two shins as capsules, relative to the pelvis: for this frame, plain numbers (the cloth asks for them hundreds of times).
   * Per limb: 0 upper end, 3 along, 6 1/length^2, 7 radii, 9 a thigh? Per thigh and column: does the seam's side count (0/1), and which way that is.
   */
  private limbs(an: Animator, outs: Vec3[]): void {
    const o = an.pos[B.pelvis], L = this.leg, S = this.side;
    LIMBS.forEach(([a, b, ra, rb], i) => {
      const A = sub(an.pos[a], o), ab = sub(an.pos[b], an.pos[a]), l2 = dot(ab, ab) || 1e-6;
      L.set([A[0], A[1], A[2], ab[0], ab[1], ab[2], 1 / l2, ra, rb, +(ra > 0.1)], i * 10);
      if (ra > 0.1) {
        const y = mul(ab, 1 / Math.sqrt(l2));
        outs.forEach((out, c) => { const par = dot(out, y), side = norm(mad(out, y, -par)); S.set([+(Math.abs(par) < 0.75), side[0], side[1], side[2]], (i * N + c) * 4); });
      }
    });
  }
  /**
   * Out of the legs, in place. A thigh that rises or kneels passes the cloth; the way out is then the side this column's seam is on, not the
   * shortest one, or a flap would stay caught between the legs for good.
   */
  private push(p: Vec3, c: number, extra: number): void {
    const L = this.leg, S = this.side;
    for (let i = 0; i < 4; i++) {
      const k = i * 10, px = p[0] - L[k], py = p[1] - L[k + 1], pz = p[2] - L[k + 2], t = clamp((px * L[k + 3] + py * L[k + 4] + pz * L[k + 5]) * L[k + 6], 0, 1);
      const dx = px - L[k + 3] * t, dy = py - L[k + 4] * t, dz = pz - L[k + 5] * t, r = L[k + 7] + (L[k + 8] - L[k + 7]) * t + extra, l2 = dx * dx + dy * dy + dz * dz;
      if (L[k + 9]) {
        const q = (i * N + c) * 4;
        if (S[q]) {
          const s = dx * S[q + 1] + dy * S[q + 2] + dz * S[q + 3], off = l2 - s * s;
          if (off < r * r) { const need = Math.sqrt(r * r - Math.max(0, off)) - s; if (need > 0) { const m = Math.min(0.03, need); p[0] += S[q + 1] * m; p[1] += S[q + 2] * m; p[2] += S[q + 3] * m; } }
          continue;
        }
      }
      if (l2 < r * r && l2 > 1e-10) { const f = r / Math.sqrt(l2) - 1; p[0] += dx * f; p[1] += dy * f; p[2] += dz * f; }
    }
  }

  private skirt(dt: number, an: Animator, body: Body, wind: Vec3, g: number, air: number, time: number): void {
    const R = an.rot[B.pelvis], o = an.pos[B.pelvis], up = body.info.up, c0 = this.cloth;
    this.pelvis.step(add(body.info.pos, o), dt);
    if (this.fresh || !c0.length) { c0.length = 0; for (let c = 0; c < N; c++) for (const r of [1, 2]) c0.push({ x: qrot(R, hang0(c, r)), v: [0, 0, 0], r }); }
    const n = Math.max(1, Math.min(4, Math.ceil(dt / 0.0085))), h = dt / n;
    // Gravity counts only as far as it differs from hanging straight down: the canvas is cut to flare, not to droop.
    const sag = add(mul(up, -g), qrot(R, [0, 14, 0])), frame = add(sag, mul(this.pelvis.a, -0.85)), w0 = sub(wind, this.pelvis.v), gust = len(w0);
    const gale = an.gale, wave = Math.min(1, (gust / 25) ** 1.7 + gale.lift / 90 + len(gale.push) / 80) * air;
    const dn = qrot(R, [0, -1, 0]), soil = body.mode === 'ground' ? 0.015 - dot(o, up) : -9; // the coat spreads on the ground instead of sinking in
    const outs = Array.from({ length: N }, (_, c) => norm(tangent(hang0(c, 1), [0, 1, 0]))).map((v) => qrot(R, v));
    this.limbs(an, outs);
    for (let s = 0; s < n; s++) {
      for (let c = 0; c < N; c++) for (const r of [1, 2]) {
        const q = c0[at(c, r)], goal = qrot(R, hang0(c, r)), k = r === 1 ? 210 : 120, w = sub(w0, q.v), l = len(w), drag = (r === 1 ? 0.9 : 1.6) * air / (1 + l / 18);
        const out = norm(tangent(goal, qrot(R, [0, 1, 0]))), flap = wobble(time * 13 + c * 0.63, r + 20) * wave * 46 * (r / 2);
        let a = add(frame, mul(w, drag));
        a = mad(mad(mad(a, sub(goal, q.x), k), q.v, -(r === 1 ? 11 : 8)), out, flap + 0.3 * gale.lift + 0.3 * Math.abs(gale.swirl));
        a = mad(mad(add(a, mul(gale.push, 1.1)), up, gale.lift * (r === 1 ? 0.6 : 1.0) + 0.25 * Math.abs(gale.swirl)), cross(up, out), gale.swirl);
        const old = q.x;
        q.v = mad(q.v, a, h);
        const nx = mad(old, q.v, h);
        q.x = nx; (q as Link & { old?: Vec3 }).old = old;
      }
      for (let it = 0; it < 3; it++) {
        for (let c = 0; c < N - 1; c++) for (const r of [1, 2]) { // neighbours: may bunch up, may not tear
          const a = c0[at(c, r)], b = c0[at(c + 1, r)], d = sub(b.x, a.x), l = len(d), m = across[c][r - 1] * 1.03, lo = across[c][r - 1] * 0.55;
          const k = l > m ? (l - m) / l / 2 : l < lo ? (l - lo) / l / 2 : 0;
          if (k) { a.x = mad(a.x, d, k); b.x = mad(b.x, d, -k); }
        }
        for (let c = 0; c < N; c++) {
          const a = c0[at(c, 1)], b = c0[at(c, 2)], top = qrot(R, hang0(c, 0));
          this.push(a.x, c, 0.016); this.push(b.x, c, 0.02);
          a.x = mad(top, flare(sub(a.x, top), dn, 0.56), linkLen[c][0]);
          b.x = mad(a.x, flare(sub(b.x, a.x), dn, 0.34), linkLen[c][1]);
          const ha = dot(a.x, up), hb = dot(b.x, up); if (ha < soil) a.x = mad(a.x, up, soil - ha); if (hb < soil) b.x = mad(b.x, up, soil - hb);
        }
      }
      for (const q of c0) { const v = mul(sub(q.x, (q as Link & { old: Vec3 }).old), 1 / h), l = len(v); q.v = l > 14 ? mul(v, 14 / l) : v; }
    }
    for (let c = 0; c < N; c++) {
      const top = qrot(R, hang0(c, 0)), pt = (cc: number, r: number): Vec3 => c0[at(clamp(cc, 0, N - 1), r)].x;
      for (let s = 0; s < 2; s++) {
        const a = s === 0 ? top : pt(c, 1), b = pt(c, s + 1), k = B.skirt + c * 2 + s;
        an.rot[k] = qmul(panel(a, b, pt(c + 1, s + 1), pt(c - 1, s + 1)), panel0[c][s]); an.pos[k] = add(o, a);
      }
    }
  }

  private straps(dt: number, an: Animator, body: Body, wind: Vec3, g: number, air: number, time: number): void {
    const R = an.rot[B.pack], o = an.pos[B.pack], up = body.info.up, L = 0.075, t = this.tails;
    const root = (k: number): Vec3 => qrot(R, sub(J[k === 0 ? B.strapL : B.strapR], J[B.pack]));
    if (this.fresh || !t.length) { t.length = 0; for (let k = 0; k < 2; k++) for (let i = 1; i <= 3; i++) t.push({ x: mad(root(k), up, -L * i), v: [0, 0, 0], r: i }); }
    const n = Math.max(1, Math.min(4, Math.ceil(dt / 0.0085))), h = dt / n, pel = sub(an.pos[B.pelvis], o), dn = qrot(an.rot[B.pelvis], [0, -1, 0]), back = qrot(R, [0, 0, -1]);
    for (let s = 0; s < n; s++) for (let k = 0; k < 2; k++) {
      let prev = root(k), pdir = qrot(R, [0, -1, 0]);
      for (let i = 0; i < 3; i++) {
        const q = t[k * 3 + i], w = sub(sub(wind, this.base.v), q.v), l = len(w), old = q.x;
        const side = cross(up, norm(tangent(sub(q.x, pel), up)));
        let a = add(add(add(mul(up, -g + 0.62 * an.gale.lift), mul(this.base.a, -0.9)), mul(w, Math.min(0.022 * l, 1.1) * air)), mad(an.gale.push, side, 0.7 * an.gale.swirl)); // heavy leather: a breeze hardly stirs it, a dive makes it stream
        a = mad(mad(a, back, wobble(time * 15 + i * 0.8, k + 30) * Math.min(1, (l / 24) ** 2 + an.gale.lift / 80) * 60 * air), q.v, -1.6);
        a = mad(a, sub(mad(prev, pdir, L), q.x), 60); // a little stiffness: it is leather
        let x = mad(old, mad(q.v, a, h), h);
        const c = sub(x, pel), y = clamp(dot(c, dn), -0.1, 0.36), ax = mad(pel, dn, y), e = sub(x, ax), m = len(e), rr = 0.17 + 0.16 * Math.max(0, y); // stay outside the coat
        if (m < rr) x = mad(ax, e, rr / m);
        const f = sub(x, prev);
        x = mad(prev, f, L / len(f));
        q.v = mul(sub(x, old), 1 / h); const sp = len(q.v); if (sp > 16) q.v = mul(q.v, 16 / sp);
        q.x = x; pdir = norm(f); prev = x;
      }
    }
    for (let k = 0; k < 2; k++) for (let i = 0; i < 3; i++) {
      const b = (k === 0 ? B.strapL : B.strapR) + i, from = i === 0 ? root(k) : t[k * 3 + i - 1].x, dir = norm(sub(t[k * 3 + i].x, from));
      an.rot[b] = qmul(qarc(qrot(R, [0, -1, 0]), dir), R); an.pos[b] = add(o, from);
    }
  }
}

const LIMBS = [[B.thighL, B.shinL, 0.118, 0.1], [B.thighR, B.shinR, 0.118, 0.1], [B.shinL, B.footL, 0.092, 0.092], [B.shinR, B.footR, 0.092, 0.092]] as const;
/** Heavy canvas: whatever blows, it opens like a bell and never like a plate. Unit direction, at least `least` of it downwards. */
function flare(d: Vec3, down: Vec3, least: number): Vec3 {
  const u = norm(d), c = dot(u, down);
  if (c >= least) return u;
  return norm(mad(mul(norm(tangent(u, down)), Math.sqrt(1 - least * least)), down, least));
}
/** Bones -> the 3x4 matrices the vertex shader wants. */
export function writePalette(an: Animator, P: Vec3, out: Float32Array): void {
  for (let b = 0; b < J.length; b++) {
    const [x, y, z, w] = an.rot[b], j = J[b], p = an.pos[b], o = b * 12;
    const a = 1 - 2 * (y * y + z * z), c = 2 * (x * y - w * z), d = 2 * (x * z + w * y), e = 2 * (x * y + w * z), f = 1 - 2 * (x * x + z * z), h = 2 * (y * z - w * x), i = 2 * (x * z - w * y), k = 2 * (y * z + w * x), l = 1 - 2 * (x * x + y * y);
    out[o] = a; out[o + 1] = c; out[o + 2] = d; out[o + 3] = P[0] + p[0] - (a * j[0] + c * j[1] + d * j[2]);
    out[o + 4] = e; out[o + 5] = f; out[o + 6] = h; out[o + 7] = P[1] + p[1] - (e * j[0] + f * j[1] + h * j[2]);
    out[o + 8] = i; out[o + 9] = k; out[o + 10] = l; out[o + 11] = P[2] + p[2] - (i * j[0] + k * j[1] + l * j[2]);
  }
}
/** Calm to gusty wind at a place, blowing the same way as the meadow's (axis shared with the flora). */
export function breeze(up: Vec3, time: number): Vec3 {
  const d = cross(norm([0.26, 1, 0.24]), up), l = len(d), gust = 0.5 + 0.5 * wobble(time * 0.45 + dot(up, [9, 4, 7]), 3);
  return mul(d, l > 0.05 ? (2.2 + 4.2 * gust * gust) / l : 0);
}
