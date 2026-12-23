/** Renderer-side GL helpers on top of src/gl: matrix / array uniforms, texture and framebuffer factories, GPU timers. */
import { Program, type GL } from '../gl/gl';

export class Prog extends Program {
  constructor(private g: GL, vs: string, fs: string, label: string) { super(g, vs, fs, label); }
  /** vec4 array; name it with its [0]. */
  v4s(name: string, a: Float32Array): this { const l = loc(this.g, this, name); if (l) this.g.uniform4fv(l, a); return this; }
}

/** Set a mat4 (array) uniform on a plain Program, with a cached location. */
const cache = new WeakMap<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
export function loc(gl: GL, p: Program, name: string): WebGLUniformLocation | null {
  let m = cache.get(p.prog);
  if (!m) cache.set(p.prog, (m = new Map()));
  let l = m.get(name);
  if (l === undefined) m.set(name, (l = gl.getUniformLocation(p.prog, name)));
  return l;
}

export interface TexSpec {
  target?: number; // default TEXTURE_2D
  format: number; // sized internal format
  w: number;
  h?: number;
  d?: number; // 3D / array
  levels?: number;
  filter?: 'nearest' | 'linear' | 'mip';
  wrap?: number;
  aniso?: number;
  compare?: boolean;
}

export function makeTex(gl: GL, s: TexSpec): WebGLTexture {
  const t = gl.createTexture()!, target = s.target ?? gl.TEXTURE_2D, levels = s.levels ?? 1, h = s.h ?? s.w;
  gl.bindTexture(target, t);
  if (target === gl.TEXTURE_3D || target === gl.TEXTURE_2D_ARRAY) gl.texStorage3D(target, levels, s.format, s.w, h, s.d ?? 1);
  else gl.texStorage2D(target, levels, s.format, s.w, h);
  const f = s.filter ?? 'linear';
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, f === 'nearest' ? gl.NEAREST : f === 'mip' ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, f === 'nearest' ? gl.NEAREST : gl.LINEAR);
  const wrap = s.wrap ?? gl.CLAMP_TO_EDGE;
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap);
  gl.texParameteri(target, gl.TEXTURE_WRAP_R, wrap);
  if (s.aniso) {
    const e = gl.getExtension('EXT_texture_filter_anisotropic');
    if (e) gl.texParameterf(target, e.TEXTURE_MAX_ANISOTROPY_EXT, s.aniso); // the driver clamps it; asking for its limit would make the page wait for the GPU
  }
  if (s.compare) {
    gl.texParameteri(target, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(target, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
  }
  gl.bindTexture(target, null);
  return t;
}

export interface Attach {
  tex: WebGLTexture;
  target?: number; // cube face target or TEXTURE_2D
  layer?: number; // for 3D / array textures
  level?: number;
}

export function makeFbo(gl: GL, colors: Attach[], depth?: Attach): WebGLFramebuffer {
  const fb = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  const put = (slot: number, a: Attach): void => {
    if (a.layer !== undefined) gl.framebufferTextureLayer(gl.FRAMEBUFFER, slot, a.tex, a.level ?? 0, a.layer);
    else gl.framebufferTexture2D(gl.FRAMEBUFFER, slot, a.target ?? gl.TEXTURE_2D, a.tex, a.level ?? 0);
  };
  colors.forEach((c, i) => put(gl.COLOR_ATTACHMENT0 + i, c));
  if (depth) put(gl.DEPTH_ATTACHMENT, depth);
  if (colors.length) gl.drawBuffers(colors.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
  else { gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE); }
  const st = import.meta.env.DEV ? gl.checkFramebufferStatus(gl.FRAMEBUFFER) : gl.FRAMEBUFFER_COMPLETE; // the question makes the page wait for the GPU: visitors are spared it
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`Framebuffer incomplete: 0x${st.toString(16)}`);
  return fb;
}

/** A 2D render target that is recreated on resize. */
export class Rt {
  tex!: WebGLTexture;
  fbo!: WebGLFramebuffer;
  w = 0;
  h = 0;
  constructor(private gl: GL, private format: number, private filter: 'nearest' | 'linear' = 'linear') {}
  resize(w: number, h: number): boolean {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    if (w === this.w && h === this.h) return false;
    const gl = this.gl;
    if (this.w) { gl.deleteTexture(this.tex); gl.deleteFramebuffer(this.fbo); }
    this.w = w; this.h = h;
    this.tex = makeTex(gl, { format: this.format, w, h, filter: this.filter });
    this.fbo = makeFbo(gl, [{ tex: this.tex }]);
    return true;
  }
  bind(): void {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, this.fbo);
    this.gl.viewport(0, 0, this.w, this.h);
  }
}

/** Optional GPU timings (?prof=1): one query in flight per label, smoothed, readable through window.__GPU. */
export class GpuTimer {
  readonly ms: Record<string, number> = {};
  private ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private busy = new Map<string, WebGLQuery>();
  private open = '';
  constructor(private gl: GL, on: boolean) {
    this.ext = on ? (gl.getExtension('EXT_disjoint_timer_query_webgl2') as typeof this.ext) : null;
  }
  begin(label: string): void {
    this.end();
    if (!this.ext) return;
    const gl = this.gl, q = this.busy.get(label);
    if (q) {
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) return;
      const v = (gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6;
      this.ms[label] = this.ms[label] === undefined ? v : this.ms[label] * 0.8 + v * 0.2;
      gl.deleteQuery(q);
      this.busy.delete(label);
    }
    const n = gl.createQuery()!;
    gl.beginQuery(this.ext.TIME_ELAPSED_EXT, n);
    this.busy.set(label, n);
    this.open = label;
  }
  end(): void {
    if (this.ext && this.open) this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.open = '';
  }
}
