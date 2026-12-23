/** One tiling 3D noise volume, baked on the GPU at start: r = billowy (inverted Worley fbm), g = Perlin fbm, b = fine Worley, a = fine Perlin. */
import { Fullscreen, FULLSCREEN_VS, Program, turn, whenReady, type GL } from '../gl/gl';

export function bakeNoise(gl: GL, size = 96): WebGLTexture {
  const tex = gl.createTexture()!, fbo = gl.createFramebuffer()!, tri = new Fullscreen(gl);
  gl.bindTexture(gl.TEXTURE_3D, tex);
  gl.texStorage3D(gl.TEXTURE_3D, Math.floor(Math.log2(size)) + 1, gl.RGBA8, size, size, size);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.REPEAT);
  const p = new Program(gl, FULLSCREEN_VS, `#version 300 es
precision highp float; precision highp int; in vec2 vUv; uniform float uZ; out vec4 o;
uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 h(ivec3 p, int n) { p = ((p % n) + n) % n; return vec3(pcg(uvec3(p) + uvec3(n * 131))) / 4294967295.0; }
float perlin(vec3 p, int n) {
  p *= float(n); ivec3 i = ivec3(floor(p)); vec3 f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); float r = 0.0;
  for (int k = 0; k < 8; k++) { ivec3 q = ivec3(k & 1, (k >> 1) & 1, k >> 2); vec3 w = mix(1.0 - u, u, vec3(q)); r += w.x * w.y * w.z * dot(h(i + q, n) * 2.0 - 1.0, f - vec3(q)); }
  return r;
}
float worley(vec3 p, int n) {
  p *= float(n); ivec3 i = ivec3(floor(p)); vec3 f = fract(p); float d = 9.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec3 q = vec3(x, y, z); vec3 r = q + h(i + ivec3(q), n) - f; d = min(d, dot(r, r)); }
  return 1.0 - sqrt(d);
}
void main() {
  vec3 p = vec3(vUv, uZ);
  float w = worley(p, 4) * 0.6 + worley(p, 9) * 0.28 + worley(p, 18) * 0.12;
  float g = perlin(p, 4) * 0.55 + perlin(p, 8) * 0.28 + perlin(p, 16) * 0.17;
  o = vec4(w, 0.5 + g * 0.9, worley(p, 14) * 0.65 + worley(p, 28) * 0.35, 0.5 + (perlin(p, 16) * 0.6 + perlin(p, 32) * 0.4) * 0.9);
}`, 'noise3d');
  whenReady(async () => {
  p.use(); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, size, size);
  for (let z = 0; z < size; z++) {
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, z);
    p.f('uZ', (z + 0.5) / size); tri.draw(); await turn(0.09);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fbo);
  gl.bindTexture(gl.TEXTURE_3D, tex); gl.generateMipmap(gl.TEXTURE_3D);
  });
  return tex;
}
