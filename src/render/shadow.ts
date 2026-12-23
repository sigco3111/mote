/** Shadow cascades for near geometry (trees, houses, the walker). Mountains are handled by the far-shadow map in maps.ts. */
import type { Drawable, Frame } from '../contracts';
import type { GL } from '../gl/gl';
import { cross, dot, mad, mul4, norm, ortho, type Mat4, type Vec3 } from '../math';
import { makeFbo, makeTex } from './glx';
import { CASCADES } from './lit';
import { smooth, type View } from './view';
import { card } from '../perf/card';

const RADIUS = [9, 32, 112], EVERY = [1, 2, 4], PHASE = [0, 0, 1], RARE = [1, 4, 8]; // RARE: on a weak card

export class Shadows {
  readonly tex: WebGLTexture;
  readonly size: number;
  readonly casc = new Float32Array(16 * CASCADES);
  readonly info = new Float32Array(4 * CASCADES);
  strength = 1;
  private fbo: WebGLFramebuffer[] = [];
  private centre: Vec3[] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  private last: Vec3 = [0, 1, 0];

  constructor(private gl: GL, size = card.phone ? 1024 : 2048) {
    this.size = size;
    this.tex = makeTex(gl, { target: gl.TEXTURE_2D_ARRAY, format: card.phone ? gl.DEPTH_COMPONENT16 : gl.DEPTH_COMPONENT32F, w: size, d: CASCADES, compare: true });
    for (let i = 0; i < CASCADES; i++) this.fbo.push(makeFbo(gl, [], { tex: this.tex, layer: i }));
  }

  update(f: Frame, v: View, list: Drawable[]): void {
    const gl = this.gl, L = v.keyMoon ? v.moon : f.sun, S = this.size;
    this.strength = 1 - smooth(130, 210, v.alt);
    if (this.strength <= 0) return;
    const turned = Math.hypot(L[0] - this.last[0], L[1] - this.last[1], L[2] - this.last[2]) > 0.01;
    if (turned) this.last = L;
    const x = norm(cross(Math.abs(L[1]) < 0.95 ? [0, 1, 0] : [1, 0, 0], L)), y = cross(L, x);
    const grow = Math.max(1, v.alt / 22);
    let bound = false;
    for (let i = 0; i < CASCADES; i++) {
      const r = RADIUS[i] * (i === 2 ? Math.min(grow, 1.8) : grow), c = mad(f.cam.pos, v.fwd, r * 0.72);
      const far = Math.hypot(c[0] - this.centre[i][0], c[1] - this.centre[i][1], c[2] - this.centre[i][2]) > r * 0.12;
      if (!(turned || far || v.cut || f.index < 4 || f.index % (f.lean ? RARE : EVERY)[i] === PHASE[i])) continue;
      this.centre[i] = c;
      const texel = (2 * r) / S, cx = Math.round(dot(c, x) / texel) * texel, cy = Math.round(dot(c, y) / texel) * texel, cz = dot(c, L);
      const reach = r + 90, view: Mat4 = new Float32Array([x[0], y[0], L[0], 0, x[1], y[1], L[1], 0, x[2], y[2], L[2], 0, -cx, -cy, -cz - reach, 1]);
      const m = mul4(ortho(-r, r, -r, r, 0, 2 * reach), view);
      this.casc.set(m, i * 16);
      this.info.set([texel, r, (i === 0 ? 2.6 : i === 1 ? 1.9 : 1.5) / S, (0.012 + texel * 0.8) / (2 * reach)], i * 4);
      if (!bound) {
        gl.viewport(0, 0, S, S); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND);
        gl.enable(gl.CULL_FACE); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.6, 2.5);
        bound = true;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[i]);
      gl.viewport(0, 0, S, S);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      for (const d of list) d.shadow?.(f, m);
    }
    if (bound) { gl.disable(gl.POLYGON_OFFSET_FILL); gl.disable(gl.CULL_FACE); gl.bindFramebuffer(gl.FRAMEBUFFER, null); }
  }
}
