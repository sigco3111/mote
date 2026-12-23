![A small figure by a lake. On the far shore a meteor has just hit, and burning rock flies over the village.](docs/impact.jpg)

# MOTE

A tiny living planet in a browser tab. You walk on it, fly around it, and change it: throw meteors, raise volcanoes, open a black hole, then turn back time and bring it all back.

Everything you see and hear is made by code. There are no models, no textures, no sound files and no runtime libraries: only TypeScript, WebGL2 and Web Audio, built into one HTML file.

**[Play it](https://lab.edizegemercan.com/play/mote/)** · **[Watch the film](https://lab.edizegemercan.com/posts/mote/#film)**

![The same impact from high above: the planet curves away under a mushroom cloud.](docs/from-space.jpg)

## Run it

You need Node 20.19 or newer in the 20 line, or 22.12 and up (this is what Vite asks for).

```sh
npm ci
npm run dev      # http://127.0.0.1:5190
npm run build    # writes dist/index.html
```

The build is a single HTML file of about 1.6 MB (0.6 MB gzipped). Put it on any web server.

`npm test` checks the quality governor and the graphics card detection. It runs in plain Node, without a browser, and needs Node 22.18 or newer.

## Controls

| Input | What it does |
|---|---|
| `W` `A` `S` `D` or arrows | Walk, `Shift` runs |
| `Space` | Jump, hold to fly. Let go in the air and you hover |
| `C` | Come down |
| Left button | Use the chosen power. Hold it for the twister, the storm, the black hole and shaping |
| Right or middle button | Drag to look around |
| Right click or `G` | Go to that place |
| Wheel, or `Z` | From the ground to space and back |
| `1` to `0`, or `Q` `E` | Choose a power: meteor, volcano, twister, storm, great wave, black hole, life, rewind, festival, shape |
| `T` and wheel, or `[` `]` | Size of a power |
| Drag the sky, or hold `N` | Move the sun |
| `F` `M` `H` | Full screen, sound, hide the interface |
| `P` `V` | Photo, video clip |
| `R` | Back to the start |

On a phone the left thumb walks and the right thumb looks. The large button uses the power at the dot in the middle of the screen. A gamepad works too.

## Address parameters

| Parameter | Effect |
|---|---|
| `?play` | Skip the title and start on the ground |
| `?clean` | No interface, for pictures. Best with `?play&clean` |
| `?q=high`, `medium`, `low`, `auto` | Picture quality. `auto` adapts to your machine |
| `?lean` | Use the cheaper render passes |
| `?phone` | Treat this computer as a phone |
| `?seed=7` | Replace chance with a fixed sequence |
| `?info` | Show the graphics card, frame rate and start-up times |

`window.__MOTE` in the browser console gives you the simulation, the camera and helpers such as `setSun`, `tool` and `advance`.

![Night over the village. Paper lanterns rise, fireworks open above them.](docs/festival.jpg)

## How it works

**A planet that bends and breaks.** The ground is a height map on the six faces of a cube, wrapped around a sphere with a radius of 300 m. A crater, a volcano or a hill is a shader pass that rewrites those heights. The mesh is a quadtree of 32×32 patches that reads the heights in the vertex shader, so it follows at once. Patches blend into the next coarser level, so there are no cracks and no popping. See [`src/sim/land.ts`](src/sim/land.ts) and [`src/render/terrain.ts`](src/render/terrain.ts).

**The explosion and its mushroom cloud.** The cloud is ray marched. Its shape is a signed distance field: a ring, a dome, a stem and a fireball melted together, with several layers of noise on top. The noise is traced backwards around the ring, so the cap really rolls. Only a quarter of the pixels is marched each frame, and older frames are carried along to fill in the rest. See [`src/fx/volumes.ts`](src/fx/volumes.ts).

**Clouds with a hole in them.** The clouds are a ray marched shell around the planet. A small weather map says where they are and how tall they grow. An impact cuts a hole into that map and pushes a ring outwards. Near the edge of the hole the lookup is also bent with height, so the rim bulges and frays instead of looking cut out with scissors. See [`src/render/clouds.ts`](src/render/clouds.ts).

**The black hole.** Every pixel near it sends a ray through curved space, step by step. That ray can cross the glowing disk more than once, which is why you see the back of the disk above and below the shadow. Rays that escape look up the already finished picture in their new direction, so the real landscape bends around the hole. See [`src/powers/lens.ts`](src/powers/lens.ts) and [`src/powers/hole.ts`](src/powers/hole.ts).

**Water.** A shallow water simulation runs on the same cube faces, at half the resolution of the ground. Each cell sends water to its four neighbours, and what leaves one cell enters exactly one other. So craters fill, rivers run and floods go around the planet. A height field cannot curl over, so the great wave is a separate mesh that moves at the speed of the simulated flood behind it. See [`src/sim/water.ts`](src/sim/water.ts), [`src/render/water.ts`](src/render/water.ts) and [`src/powers/wave.ts`](src/powers/wave.ts).

**Villages that come apart.** Houses are built by code from beams, planks, walls and roofs. A second step cuts walls and roofs into slabs and gives every vertex the number and centre of its piece. The vertex shader can then let each piece fall on its own, and the rewind brings each one home again. See [`src/flora/housegen.ts`](src/flora/housegen.ts), [`src/flora/shatter.ts`](src/flora/shatter.ts) and [`src/powers/mend.ts`](src/powers/mend.ts).

**Cloth and villagers.** Clothes are formulas. A coat is a signed distance field with folds, turned into a mesh by web workers while the planet loads. The skirt of the explorer's coat is a small cloth simulation that collides with the legs. No animation is recorded: feet are planted on the ground and the body is solved from there. The villagers have daily errands, and drop them when something comes from the sky. See [`src/actor/sdf.ts`](src/actor/sdf.ts), [`src/actor/dangle.ts`](src/actor/dangle.ts), [`src/actor/animate.ts`](src/actor/animate.ts) and [`src/folk/people.ts`](src/folk/people.ts).

**Sound without sound files.** Workers compute every sound at the start: thunder from shock waves, brooks from thousands of small bubbles, voices from a model of throat and vowels. A tiny shader then samples the planet at 80 points around you, so a forest you planted or a stream you caused is heard where it is. The music is composed while you play. See [`src/audio/dsp.ts`](src/audio/dsp.ts), [`src/audio/ears.ts`](src/audio/ears.ts) and [`src/audio/score.ts`](src/audio/score.ts).

**Phones and weak graphics cards.** At the start the page reads the name of the card and measures how long it needs for a known piece of work. After that a governor watches the time between frames. It lowers the resolution in small steps, and tries a step back up when things are calm. A phone gets smaller maps, and builds a finer picture out of several small ones. See [`src/perf/card.ts`](src/perf/card.ts) and [`src/perf/governor.ts`](src/perf/governor.ts).

**One HTML file.** A short Vite plugin moves the script and the style into the page. The script comes last, so the title is painted while the rest still loads. Shaders are all handed to the driver at once, and nothing waits for a single one of them. See [`vite.config.ts`](vite.config.ts) and [`src/gl/gl.ts`](src/gl/gl.ts).

![A black hole over a hill. The sky bends around it and the people below are pulled off the ground.](docs/black-hole.jpg)

## Folders

| Folder | What is in it |
|---|---|
| [`src/contracts.ts`](src/contracts.ts) | Units, state textures and the interfaces between modules. Start here |
| [`src/main.ts`](src/main.ts) | Wires the modules together, runs the frame loop |
| [`src/world`](src/world) | The world generator: continents, mountains, lakes, villages |
| [`src/sim`](src/sim) | Ground, water, weather, forests, fire, the meteor |
| [`src/render`](src/render) | Terrain, sea, sky, clouds, light, post processing |
| [`src/powers`](src/powers) | One file per power, and what they share |
| [`src/fx`](src/fx) | Particles, explosion volumes, rain |
| [`src/flora`](src/flora) | Grass, trees, rocks, houses |
| [`src/folk`](src/folk) | Villagers and animals |
| [`src/actor`](src/actor) | The explorer: body, animation, camera, input |
| [`src/audio`](src/audio) | Sound synthesis, mixer, music |
| [`src/ui`](src/ui), [`src/capture`](src/capture) | Interface, touch controls, video clips |
| [`src/perf`](src/perf), [`src/gl`](src/gl) | Adapting to the machine, WebGL2 plumbing |
| [`tools/scripts`](tools/scripts) | The two tests behind `npm test` |

## How it was made

MOTE was directed by Ediz Ege Mercan. The code was written by Claude Opus 5.6 in Claude Code, on 21 to 23 December 2026, over many rounds of playing, looking at pictures and correcting. The source is 26,397 lines of TypeScript and CSS in 137 files, shaders included.

## Browser

You need WebGL2 with floating point render targets (`EXT_color_buffer_float`) and eight draw buffers. Software rendering (SwiftShader) does not have those, so a headless browser needs a real graphics card. It was developed and tested mainly in Chrome on Windows with an RTX 4060 Ti. Integrated graphics and phones get a lighter picture. If your laptop has two graphics cards, let the browser use the fast one.

## Credits

There are no libraries in the page, but the code stands on published work.

Code taken from, or closely following, published snippets. Their notices are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md):

- **Dave Hoskins**, Hash without Sine.
- **Benjamin Wrensch**, minimal AgX, after **Troy Sobotka**'s AgX: the tone mapping.
- **Inigo Quilez**, distance functions and smooth minimum.
- **Mark Jarzynski and Marc Olano**, `pcg3d`, from *Hash Functions for GPU Rendering* (JCGT 2020).
- **Allen Chou**, numeric springing.
- **Matt Pettineo**, the short Catmull-Rom filter.

Small published functions:

- **Chris Wellons**, `lowbias32` integer hash (public domain).
- **Tommy Ettinger**, `mulberry32` random numbers.
- **Tom Duff and others**, *Building an Orthonormal Basis, Revisited* (JCGT 2017).
- **Robert Bristow-Johnson**, Audio EQ Cookbook filters. **Andrew Simper**, the state variable filter. **Martin Roberts**, the R2 sequence.

Techniques:

- **Ken Perlin**, gradient noise. **Steven Worley**, cellular noise.
- **Sébastien Hillaire**, sky and multiple scattering tables, after **Eric Bruneton and Fabrice Neyret**.
- **Andrew Schneider**, Perlin-Worley cloud shapes from the *Horizon Zero Dawn* talks.
- **Ares Lagae and others**, sparse Gabor noise. **Clay John**, **Felix Westin** and **Rune Skovbo Johansen**, the idea of letting its stripes follow the slope, so that they read as erosion.
- **Jorge Jimenez**, interleaved gradient noise and the bloom downsample. **Brian Karis** and **Marco Salvi**, temporal anti-aliasing. **AMD** FidelityFX CAS, the idea behind the sharpening.
- **Louis Bavoil and Miguel Sainz**, horizon-based ambient occlusion. **Morten Mikkelsen**, bump mapping without a surface parametrisation. **Christian Schüler**, normal maps without stored tangents.
- **Filip Strugar**, continuous distance-dependent level of detail for the ground.
- **Bruce Walter and others**, the GGX highlight. **Christophe Schlick**, the Fresnel approximation. **Henyey and Greenstein**, the phase function.
- **James O'Brien and Jessica Hodgins**, and **Xing Mei and others**, the pipe model for shallow water.
- **Adam Runions, Brendan Lane and Przemyslaw Prusinkiewicz**, space colonisation trees. **Ryan Brucks**, octahedral impostors. **Sarah Gibson**, surface nets.
- **Kevin Karplus and Alex Strong**, the plucked string. **Marcel Minnaert** and **Kees van den Doel**, the sound of bubbles. **Dennis Klatt**, the voice out of resonances. **Roger Shepard**, the tone that falls for ever.

## License

[MIT](LICENSE). Use it, change it and share it for any purpose, also commercially.

The licence has one condition: keep the copyright line and the licence text together with the code.

If you publish something made with it, I would also be glad if you named the source somewhere people can see it. This is a request, not a condition. You can copy this line:

> Based on MOTE by Ediz Ege Mercan, https://github.com/EddizEge/mote
