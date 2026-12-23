/**
 * What the pointer sees: the depth of the picture under it, read back a frame or two late and never waited for.
 * The ray of the camera knows only land and water; a tree, a roof or a villager is found this way, whatever draws them.
 */
import type { Frame, Renderer } from '../contracts';
import { type GL, FULLSCREEN_VS, Program } from '../gl/gl';
import { cross, dot, mad, norm, type Vec3 } from '../math';

interface Eye { pos: Vec3; fwd: Vec3; up: Vec3; fovY: number; near: number; far: number; aspect: number; w: number; h: number }
interface Ask { buf: WebGLBuffer; sync: WebGLSync; at: [number, number]; eye: Eye; time: number }

export class Pick {
  /** The last answer: the point that was seen (null = sky), where in the picture (NDC) and when. */
  seen: { pos: Vec3 | null; at: [number, number]; time: number } | null = null;
  private p: Program;
  private vao: WebGLVertexArrayObject;
  private fbo: WebGLFramebuffer;
  private pool: WebGLBuffer[] = [];
  private open: Ask[] = [];
  private eye: Eye | null = null; // the camera of the picture whose depth is there now
  private out = new Float32Array(4);
  private asked: [number, number] | null = null; // where the last question was put

  constructor(private gl: GL, private r: Renderer) {
    // The nearest thing within a few pixels: a hole between two leaves is still the tree.
    this.p = new Program(gl, FULLSCREEN_VS, `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D uDepth; uniform vec2 uAt; out vec4 o;
void main() {
  ivec2 c = ivec2(uAt), s = textureSize(uDepth, 0) - 1; float d = 1.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) d = min(d, texelFetch(uDepth, clamp(c + ivec2(x, y) * 2, ivec2(0), s), 0).r);
  o = vec4(d, texelFetch(uDepth, clamp(c, ivec2(0), s), 0).r, 0.0, 1.0);
}`, 'pointer depth');
    this.vao = gl.createVertexArray()!;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, 1, 1);
    this.fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    for (let i = 0; i < 4; i++) { const b = gl.createBuffer()!; gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b); gl.bufferData(gl.PIXEL_PACK_BUFFER, 16, gl.STREAM_COPY); this.pool.push(b); }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  }

  /** Once per frame, before anything is drawn: the depth is still that of the last picture, and so is the camera it is measured with. */
  update(f: Frame, at: [number, number] | null): void {
    const gl = this.gl, e = this.eye;
    while (this.open.length && gl.getSyncParameter(this.open[0].sync, gl.SYNC_STATUS) === gl.SIGNALED) this.take(this.open.shift()!);
    // Every answer costs a weak machine half a millisecond of waiting: while neither the pointer nor the camera moves, a fourth of them is enough.
    const c = f.cam, still = f.lean && f.index % 4 !== 0 && this.asked !== null && at !== null && e !== null && Math.hypot(at[0] - this.asked[0], at[1] - this.asked[1]) < 1e-4 && dot(e.fwd, c.fwd) > 0.9999995 && Math.hypot(e.pos[0] - c.pos[0], e.pos[1] - c.pos[1], e.pos[2] - c.pos[2]) < 0.004;
    if (e && at && this.pool.length && !still) {
      this.asked = [...at];
      const buf = this.pool.pop()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.viewport(0, 0, 1, 1);
      gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST);
      this.p.use().tex('uDepth', 0, this.r.sceneDepth).f('uAt', (at[0] * 0.5 + 0.5) * e.w, (at[1] * 0.5 + 0.5) * e.h);
      gl.bindVertexArray(this.vao); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindVertexArray(null);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.open.push({ buf, sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!, at: [...at], eye: e, time: f.time });
    }
    this.eye = { pos: [...c.pos], fwd: [...c.fwd], up: [...c.up], fovY: c.fovY, near: c.near, far: c.far, aspect: f.width / f.height, w: f.width, h: f.height };
  }

  private take(a: Ask): void {
    const gl = this.gl, e = a.eye;
    gl.deleteSync(a.sync);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, a.buf); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.out); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.pool.push(a.buf);
    const d = this.out[0], t = Math.tan(e.fovY / 2), ray = norm(mad(mad(e.fwd, norm(cross(e.fwd, e.up)), a.at[0] * t * e.aspect), e.up, a.at[1] * t));
    const z = (e.near * e.far) / (e.far - d * (e.far - e.near));
    this.seen = { pos: d < 1 && Number.isFinite(z) ? mad(e.pos, ray, z / Math.max(1e-3, dot(ray, e.fwd))) : null, at: a.at, time: a.time };
  }
}
