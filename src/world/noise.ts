/** Integer-hashed noise for GLSL ES 3.00. Same bits on every GPU, no sine tricks. Prefix: wg_ (shared by the world generator). */
export const NOISE_GLSL = `
/* Loop bounds are multiplied by wg_one (always 1, but the shader compiler cannot know): HLSL would otherwise unroll everything for minutes. */
int wg_one = 1;
uvec3 wg_pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v;
}
vec3 wg_h3(ivec3 p) { return vec3(wg_pcg(uvec3(p + 32768)) >> 8u) / 16777216.0; }
/** Gradient noise, about -1..1. */
float wg_n(vec3 x) {
  vec3 fl = floor(x), f = x - fl, u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); ivec3 i = ivec3(fl); float s = 0.0;
  for (int c = 0; c < 8 * wg_one; c++) {
    ivec3 o = ivec3(c & 1, (c >> 1) & 1, c >> 2); vec3 fo = vec3(o), w = mix(1.0 - u, u, fo);
    s += dot(wg_h3(i + o) * 2.0 - 1.0, f - fo) * w.x * w.y * w.z;
  }
  return s;
}
/** Three independent value noises at once, -1..1: cheap domain warps. */
vec3 wg_v3(vec3 x) {
  vec3 fl = floor(x), f = x - fl, u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0), s = vec3(0.0); ivec3 i = ivec3(fl);
  for (int c = 0; c < 8 * wg_one; c++) {
    ivec3 o = ivec3(c & 1, (c >> 1) & 1, c >> 2); vec3 w = mix(1.0 - u, u, vec3(o));
    s += (wg_h3(i + o) * 2.0 - 1.0) * w.x * w.y * w.z;
  }
  return s;
}
float wg_fbm(vec3 p, int oct) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < oct * wg_one; i++) { s += a * wg_n(p); p = p * 2.03 + vec3(17.3, 9.1, 4.7); a *= 0.5; }
  return s;
}
/** Ridged multifractal, 0..1, sharp crests. */
float wg_ridge(vec3 p, int oct) {
  float a = 0.5, s = 0.0, w = 1.0;
  for (int i = 0; i < oct * wg_one; i++) { float n = 1.0 - abs(wg_n(p) * 1.4); n = max(n, 0.0); n *= n * w; w = clamp(n * 1.6, 0.0, 1.0); s += n * a; p = p * 2.07 + vec3(3.1, 11.7, 6.4); a *= 0.5; }
  return s;
}
`;
