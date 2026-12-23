/** Three random numbers 0..1 from three integers, the same on every GPU. */
export const HASH_GLSL = `
uvec3 pcg3(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 hash3(ivec3 p) { return vec3(pcg3(uvec3(p + 32768))) * (1.0 / 4294967295.0); }
`;

/** Integer-hashed gradient noise: no visible repetition. p in any unit, result about -1..1. */
export const NOISE_GLSL = `${HASH_GLSL}
float gnoise(vec3 p) {
  ivec3 i = ivec3(floor(p)); vec3 f = p - vec3(i), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n[8];
  for (int k = 0; k < 8; k++) { ivec3 o = ivec3(k & 1, (k >> 1) & 1, k >> 2); n[k] = dot(hash3(i + o) * 2.0 - 1.0, f - vec3(o)); }
  return mix(mix(mix(n[0], n[1], u.x), mix(n[2], n[3], u.x), u.y), mix(mix(n[4], n[5], u.x), mix(n[6], n[7], u.x), u.y), u.z);
}
float fbm(vec3 p, int oct) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < oct; i++) { s += a * gnoise(p); p = p * 2.03 + vec3(17.1, 9.2, 5.7); a *= 0.5; }
  return s;
}
/** Ridged multifractal, 0..1: crests sharpen where the coarser octave already has a crest. */
float ridged(vec3 p, int oct) {
  float a = 0.5, s = 0.0, w = 1.0, t = 0.0;
  for (int i = 0; i < oct; i++) {
    float n = 1.0 - abs(gnoise(p)) * 1.9; n = max(n, 0.0); n *= n;
    s += a * n * w; t += a; w = clamp(n * 1.6, 0.0, 1.0);
    p = p * 2.07 + vec3(3.1, 11.7, 7.3); a *= 0.52;
  }
  return s / t;
}
`;
