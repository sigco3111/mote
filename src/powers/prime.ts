/**
 * The driver finishes a shader only when it is first drawn with. For a power that would be a frozen picture at the very moment something
 * great begins, so every program draws one triangle that nobody sees, while the title is still up.
 */
import { type GL, type Program, whenReady } from '../gl/gl';

let room: { fbo: WebGLFramebuffer; dark: WebGLFramebuffer; none: WebGLVertexArrayObject; unit: Map<number, number>; blanks: Array<[target: number, bound: number, tex: WebGLTexture]> } | null = null;

/** A tiny copy of the scene target, and one blank texture of every kind, each on a unit of its own. */
function makeRoom(gl: GL): NonNullable<typeof room> {
  const fbo = gl.createFramebuffer()!, dark = gl.createFramebuffer()!, unit = new Map<number, number>(), blanks: NonNullable<typeof room>['blanks'] = [];
  const bound: Record<number, number> = { [gl.TEXTURE_2D]: gl.TEXTURE_BINDING_2D, [gl.TEXTURE_3D]: gl.TEXTURE_BINDING_3D, [gl.TEXTURE_CUBE_MAP]: gl.TEXTURE_BINDING_CUBE_MAP, [gl.TEXTURE_2D_ARRAY]: gl.TEXTURE_BINDING_2D_ARRAY };
  const blank = (type: number, target: number, fill: () => void): void => {
    const u = unit.size, tex = gl.createTexture()!; blanks.push([target, bound[target], tex]); gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(target, tex); fill();
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(target, k, gl.NEAREST);
    unit.set(type, u);
  };
  const px = new Uint8Array(4), compare = (target: number): void => { gl.texParameteri(target, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); };
  blank(gl.SAMPLER_2D, gl.TEXTURE_2D, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, px));
  blank(gl.SAMPLER_3D, gl.TEXTURE_3D, () => gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, px));
  blank(gl.SAMPLER_CUBE, gl.TEXTURE_CUBE_MAP, () => { for (let i = 0; i < 6; i++) gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, px); });
  blank(gl.SAMPLER_2D_ARRAY, gl.TEXTURE_2D_ARRAY, () => gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, px));
  blank(gl.SAMPLER_2D_ARRAY_SHADOW, gl.TEXTURE_2D_ARRAY, () => { gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.DEPTH_COMPONENT24, 1, 1, 1, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null); compare(gl.TEXTURE_2D_ARRAY); });
  blank(gl.SAMPLER_2D_SHADOW, gl.TEXTURE_2D, () => { gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, 1, 1, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null); compare(gl.TEXTURE_2D); });
  const c = gl.createTexture()!, z = gl.createRenderbuffer()!; gl.activeTexture(gl.TEXTURE0 + unit.size); gl.bindTexture(gl.TEXTURE_2D, c); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null); gl.bindTexture(gl.TEXTURE_2D, null);
  gl.bindRenderbuffer(gl.RENDERBUFFER, z); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, 4, 4); gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, c, 0); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, z);
  // Every attribute reads zeros: some drivers refuse a program that waits for attributes when no array is there at all, and then nothing is warm.
  const none = gl.createVertexArray()!, zero = gl.createBuffer(); gl.bindVertexArray(none); gl.bindBuffer(gl.ARRAY_BUFFER, zero); gl.bufferData(gl.ARRAY_BUFFER, 64, gl.STATIC_DRAW);
  for (let i = 0; i < 16; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 0, 0); }
  gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, dark); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, z); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fbo, dark, none, unit, blanks };
}

/** One start-up job per program, so that the page can breathe in between. */
export function prime(gl: GL, programs: Program[]): void {
  for (const p of programs) whenReady(() => {
    const r = (room ??= makeRoom(gl)), g = p.use().prog, back: Array<[WebGLUniformLocation, number]> = [];
    // The page has drawn since the last one of these: every unit gets its blank again, and what was there comes back afterwards.
    const kept = r.blanks.map(([target, key, tex], i) => { gl.activeTexture(gl.TEXTURE0 + i); const was = gl.getParameter(key) as WebGLTexture | null; gl.bindTexture(target, tex); return was; });
    for (let i = 0, n = gl.getProgramParameter(g, gl.ACTIVE_UNIFORMS) as number; i < n; i++) {
      const u = gl.getActiveUniform(g, i)!, unit = r.unit.get(u.type), at = unit === undefined || u.size > 1 ? null : gl.getUniformLocation(g, u.name);
      if (at) { back.push([at, gl.getUniform(g, at) as number]); gl.uniform1i(at, unit!); }
    }
    const flags = [gl.CULL_FACE, gl.DEPTH_TEST, gl.BLEND], was = flags.map((k) => gl.isEnabled(k)), view = gl.getParameter(gl.VIEWPORT) as Int32Array;
    for (const k of flags) gl.disable(k);
    gl.bindFramebuffer(gl.FRAMEBUFFER, p.blind ? r.dark : r.fbo); gl.viewport(0, 0, 4, 4);
    gl.bindVertexArray(r.none); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindVertexArray(null); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(view[0], view[1], view[2], view[3]); flags.forEach((k, i) => { if (was[i]) gl.enable(k); });
    for (const [at, unit] of back) gl.uniform1i(at, unit); // some modules set their units only once
    r.blanks.forEach(([target], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(target, kept[i]); });
  });
}
