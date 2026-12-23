/**
 * What hangs between the eye and something that flies near an impact: the dust wall, the fireball and its cap, as cheap round shapes.
 * The clouds are composed before the jets and the sparks, so those dim themselves by whatever stands in front of them; without this they
 * would be painted over dust that hides everything else, and hills in front of them would look like cut paper.
 */
import type { Program } from '../gl/gl';

export const VEILS = 2;
/** Vertex shader part. veil(eye, p) = share of light that gets through from p to the eye. */
export const VEIL_GLSL = `
uniform vec4 uVeilO[${VEILS}], uVeilA[${VEILS}], uVeilB[${VEILS}]; // direction of the impact, radius of the ground there (0 = none) | dust: run, height, strength; radius of the fireball | cap: height, radius, half height; density
float veil(vec3 eye, vec3 p) {
  float tau = 0.0;
  for (int i = 0; i < ${VEILS}; i++) {
    vec4 O = uVeilO[i], A = uVeilA[i], B = uVeilB[i];
    if (O.w > 1.0) {
      vec3 v = p - eye, c = eye - O.xyz * O.w; float L = length(v) + 1e-3, rb = max(A.x * 1.05, length(vec2(B.y, B.x + B.z))) + 6.0; v /= L;
      float b = dot(c, v), h = sqrt(max(b * b - dot(c, c) + rb * rb, 0.0)), t0 = max(-b - h, 0.0), dt = max(min(-b + h, L) - t0, 0.0) / 14.0, sum = 0.0;
      for (int k = 0; k < 14; k++) {
        vec3 s = eye + v * (t0 + (float(k) + 0.5) * dt); float l = length(s), y = l - O.w, arc = acos(clamp(dot(s, O.xyz) / l, -1.0, 1.0)) * 300.0, q = arc / max(A.x, 1.0);
        float top = A.y * (0.16 + 0.84 * smoothstep(0.38, 0.88, q)) * sqrt(clamp(1.0 - max(q - 0.86, 0.0) / 0.16, 0.0, 1.0));
        sum += (1.0 - smoothstep(top * 0.5, top * 1.25 + 0.1, y)) * A.z * mix(0.13, 1.0, smoothstep(0.50, 0.86, q)) * 0.15;
        float ball = 1.0 - smoothstep(0.74, 1.0, length(vec2(arc, y - 5.0)) / max(A.w, 0.1)), cap = 1.0 - smoothstep(0.74, 1.0, length(vec2(arc / max(B.y, 1.0), (y - B.x) / max(B.z, 1.0))));
        sum += max(ball, cap) * B.w;
      }
      tau += sum * dt;
    }
  }
  return exp(-tau);
}
`;

/** The shapes of the clouds that stand now: twelve numbers each (see the uniforms), zero = none. */
export type Veils = Float32Array;
export const NO_VEILS: Veils = new Float32Array(VEILS * 12);
export function bindVeils(p: Program, v: Veils): void {
  for (let i = 0; i < VEILS; i++) {
    const k = i * 12;
    p.f(`uVeilO[${i}]`, v[k], v[k + 1], v[k + 2], v[k + 3]).f(`uVeilA[${i}]`, v[k + 4], v[k + 5], v[k + 6], v[k + 7]).f(`uVeilB[${i}]`, v[k + 8], v[k + 9], v[k + 10], v[k + 11]);
  }
}
