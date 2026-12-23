# Third-party notices

MOTE has no runtime dependencies and ships no third-party files. A few small functions in the source are taken from, or closely follow,
published code whose licence asks for its notice to be kept. They are listed here with those notices.

## Hash without Sine, by Dave Hoskins

The `fract(p * 0.1031)` hashes in `src/render/post.ts`, `src/render/sky.ts`, `src/render/water.ts`, `src/powers/lens.ts`, `src/world/ground.ts`,
`src/folk/figures.ts`, `src/actor/skin.ts` and `src/actor/effects.ts`.
Source: https://www.shadertoy.com/view/4djSRW

    Copyright (c) 2014 David Hoskins

MIT License, text below.

## Minimal AgX, by Benjamin Wrensch

The contrast polynomial and the matrices of `agx()` in `src/render/post.ts`.
Source: "Minimal AgX Implementation" on the blog of the IOLITE engine (offline in December 2026), derived from AgX by Troy Sobotka
(https://github.com/sobotka/AgX).

    Copyright (c) 2024 Missing Deadlines (Benjamin Wrensch)

MIT License, text below.

## Distance functions, by Inigo Quilez

The round cone, the ellipsoid bound and the rounded box in `src/actor/sdf.ts` and `src/fx/volumes.ts`. The polynomial smooth minimum and maximum
there and in `src/actor/camera.ts`, `src/powers/volcano.ts`, `src/powers/wave.ts` and `src/world/gen.ts`.
Source: https://iquilezles.org/articles/distfunctions/ and https://iquilezles.org/articles/smin/. The code snippets of his articles are published under the MIT License.

    Copyright (c) Inigo Quilez

MIT License, text below.

## pcg3d, by Mark Jarzynski and Marc Olano

The integer hash with the factor `1664525u` in `src/sim/noise.ts`, `src/world/noise.ts`, `src/fx/noise3d.ts`, and in several files of `src/render`
and `src/powers`. From "Hash Functions for GPU Rendering" (JCGT 2020). Source: https://github.com/markjarzynski/PCG3D

    Copyright 2020 Mark Jarzynski & Marc Olano

MIT License, text below.

## Numeric springing, by Allen Chou

The implicit Euler step of `Spring` and `Spring3` in `src/actor/quat.ts`. Source: https://github.com/TheAllenChou/numeric-springing

    Copyright (c) 2016 Allen Chou

MIT License, text below.

## Catmull-Rom history filter, by Matt Pettineo

The weights and the merged taps of `history()` in `src/render/post.ts` closely follow his `SampleTextureCatmullRom`.
Source: https://gist.github.com/TheRealMJP/c83b8c0f46b63f3a88a5986f4fa982b1

    Copyright (c) 2019 MJP

MIT License, text below.

## MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
