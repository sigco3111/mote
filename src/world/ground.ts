/**
 * Broad ground tint, shared by the terrain and by whatever grows on it: paste GROUND_COLOR_GLSL after `precision highp float;`
 * (vertex or fragment, no uniforms, no textures) and tint grass with groundColor(dir, texture(uSurf, dir), texture(uLife, dir)).
 *   vec3  groundColor(vec3 dir, vec4 surf, vec4 life)      linear albedo of the turf seen from a few metres up
 *   float groundSnow(vec3 dir, float height, float flat01) 0..1 snow cover; flat01 = dot(ground normal, dir)
 */
export const GROUND_COLOR_GLSL = `
float gc_h(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float gc_n(vec3 x) {
  vec3 i = floor(x), f = x - i; f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(gc_h(i), gc_h(i + vec3(1,0,0)), f.x), mix(gc_h(i + vec3(0,1,0)), gc_h(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(gc_h(i + vec3(0,0,1)), gc_h(i + vec3(1,0,1)), f.x), mix(gc_h(i + vec3(0,1,1)), gc_h(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float groundSnow(vec3 d, float h, float flat01) {
  float y = abs(d.y), line = mix(37.0, -6.0, smoothstep(0.79, 0.965, y)), n = gc_n(d * 21.0 + 3.0) * 9.0 + gc_n(d * 75.0) * 4.0 - 6.5, up = h - line + n;
  return smoothstep(-3.0, 7.0, up) * smoothstep(0.52, 0.72, flat01 + 0.24 * smoothstep(3.0, 24.0, up) + 0.10 * smoothstep(0.90, 0.97, y));
}
vec3 groundColor(vec3 d, vec4 surf, vec4 life) {
  float wide = gc_n(d * 17.0 + 7.0), mid = gc_n(d * 62.0), wet = clamp(life.g + (wide - 0.5) * 0.22 + (mid - 0.5) * 0.10, 0.0, 1.0);
  vec3 c = mix(vec3(0.255, 0.190, 0.082), vec3(0.122, 0.140, 0.044), smoothstep(0.16, 0.42, wet));
  c = mix(c, vec3(0.055, 0.108, 0.026), smoothstep(0.38, 0.70, wet));
  c = mix(c, vec3(0.142, 0.132, 0.062), smoothstep(16.0, 34.0, surf.r + wide * 8.0) * 0.8);
  c = mix(c, vec3(0.140, 0.112, 0.066), smoothstep(0.80, 0.91, abs(d.y) + (mid - 0.5) * 0.05) * 0.85);
  c *= 0.86 + 0.28 * mid;
  return mix(c, vec3(0.030, 0.027, 0.025), life.a * 0.92);
}
`;
