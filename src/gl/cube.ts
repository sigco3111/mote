/** Cubemap render targets. Face order and orientation follow the GL spec, so textures sample correctly by direction. */
import type { GL } from './gl';

export const CUBE_GLSL = `
vec3 cubeDir(int face, vec2 uv) {
  vec2 p = uv * 2.0 - 1.0;
  vec3 d = face == 0 ? vec3(1.0, -p.y, -p.x) : face == 1 ? vec3(-1.0, -p.y, p.x) : face == 2 ? vec3(p.x, 1.0, p.y)
         : face == 3 ? vec3(p.x, -1.0, -p.y) : face == 4 ? vec3(p.x, -p.y, 1.0) : vec3(-p.x, -p.y, -1.0);
  return normalize(d);
}`;

/** Direction -> [face, u, v] with the same convention. */
export function cubeUv(d: ArrayLike<number>): [number, number, number] {
  const x = d[0], y = d[1], z = d[2], ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  let f: number, s: number, t: number, m: number;
  if (ax >= ay && ax >= az) { m = ax; if (x > 0) { f = 0; s = -z; t = -y; } else { f = 1; s = z; t = -y; } }
  else if (ay >= az) { m = ay; if (y > 0) { f = 2; s = x; t = z; } else { f = 3; s = x; t = -z; } }
  else { m = az; if (z > 0) { f = 4; s = x; t = -y; } else { f = 5; s = -x; t = -y; } }
  return [f, (s / m + 1) / 2, (t / m + 1) / 2];
}

export class CubeTarget {
  readonly tex: WebGLTexture;
  readonly fbo: WebGLFramebuffer[] = [];
  /** 32 bits a value, or 16 where the card cannot blend between them. */
  readonly whole: boolean;
  constructor(private gl: GL, readonly size: number, full: boolean) {
    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.tex);
    // Most phones cannot blend between the values of a 32 bit texture: it would read as 0 everywhere, a flat and dry planet. Half floats they can: steps of 1 to 6 cm in height.
    this.whole = full && !!gl.getExtension('OES_texture_float_linear');
    gl.texStorage2D(gl.TEXTURE_CUBE_MAP, 1, this.whole ? gl.RGBA32F : gl.RGBA16F, size, size);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_CUBE_MAP, p, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (let i = 0; i < 6; i++) {
      const fb = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, this.tex, 0);
      this.fbo.push(fb);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  bind(face: number): void {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, this.fbo[face]);
    this.gl.viewport(0, 0, this.size, this.size);
  }
}
