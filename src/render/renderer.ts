/** The picture: derived maps -> air tables -> shadows -> ground, things, sky, water -> temporal resolve -> film. */
import type { Bus, Drawable, Renderer } from '../contracts';
import { Fullscreen, type GL } from '../gl/gl';
import { card } from '../perf/card';
import { Occlusion } from './ao';
import { Atmosphere } from './atmo';
import { Clouds } from './clouds';
import { GpuTimer, makeFbo, makeTex, type Prog } from './glx';
import { bindFar, bindGloom, bindLights, bindLit, FAR_GLSL, gatherGloom, GLOOM_GLSL, gatherLights, lightsNow, LIT_GLSL, MAX_LIGHTS, type LitState } from './lit';
import { PlanetMaps } from './maps';
import { Materials } from './materials';
import { Post } from './post';
import { Rock } from './rock';
import { Shadows } from './shadow';
import { Sky } from './sky';
import { Patches, Terrain } from './terrain';
import { View } from './view';
import { Water } from './water';

/** Light and shade inside the camera air volume. */
const AIR_SHADE = `
precision highp samplerCube; ${FAR_GLSL} ${GLOOM_GLSL}
uniform vec4 uLP[${MAX_LIGHTS}], uLC[${MAX_LIGHTS}]; uniform float uLN;
float airSun(vec3 p, float r, float h) { return lit_far(textureLod(uFar, p / r, 0.0), h) * lit_cloud(p, uSun); }
vec3 airLights(vec3 p) {
  vec3 s = vec3(0.0);
  for (int i = 0; i < ${MAX_LIGHTS}; i++) { if (float(i) >= uLN) break; vec3 L = uLP[i].xyz - p; float x2 = dot(L, L) / (uLP[i].w * uLP[i].w); if (x2 < 1.0) { vec3 c = uLC[i].rgb; s += c / (1.0 + max(c.r, max(c.g, c.b)) * 0.55) * (1.0 - x2) * (1.0 - x2) / (1.0 + 14.0 * x2); } } // a fireball lights the haze, it does not turn it into milk
  return s / (1.0 + max(s.r, max(s.g, s.b)) * 0.40);
}`;

export function createRenderer(gl: GL, bus: Bus): Renderer {
  const list: Drawable[] = [], tri = new Fullscreen(gl), view = new View(), q = new URLSearchParams(location.search), prof = q.has('prof'), bare = q.has('bare'), timer = new GpuTimer(gl, prof);
  const maps = new PlanetMaps(gl, tri), air = new Atmosphere(gl, tri, AIR_SHADE), shadows = new Shadows(gl), mesh = new Patches(gl), mat = new Materials(gl, tri), terrain = new Terrain(gl, mat, new Rock(gl, tri)), water = new Water(gl, tri), sky = new Sky(gl, tri), post = new Post(gl, tri);
  const clouds = new Clouds(gl, tri), ao = new Occlusion(gl, tri);

  let w = 0, h = 0, first = true, under = false, level = 0, skyAlt = 0;
  let color: WebGLTexture, sceneC: WebGLTexture, main: WebGLFramebuffer, copy: WebGLFramebuffer;
  const depth = gl.createTexture()!, sceneDepth = gl.createTexture()!;
  const lit: LitState = { far: maps.far.tex, cloud: clouds.light.tex, shadow: shadows.tex, table: air.table, air: air.vol, casc: shadows.casc, cascInfo: shadows.info, cascStrength: 1, shell: clouds.shell };
  if (prof) (window as unknown as { __GPU: unknown }).__GPU = timer.ms;

  bus.on('impact', (e) => { post.blind(e.pos, e.energy); const l = Math.hypot(e.pos[0], e.pos[1], e.pos[2]); if (e.energy > 0.3 && l > 1) air.dustAt = [e.pos[0] / l, e.pos[1] / l, e.pos[2] / l]; });

  const resize = (nw: number, nh: number): void => {
    if (nw === w && nh === h && (!card.phone || (post.W === gl.drawingBufferWidth && post.H === gl.drawingBufferHeight))) return;
    if (w) { gl.deleteTexture(color); gl.deleteTexture(sceneC); gl.deleteFramebuffer(main); gl.deleteFramebuffer(copy); }
    w = nw; h = nh;
    color = makeTex(gl, { format: gl.RGBA16F, w, h, filter: 'nearest' });
    sceneC = makeTex(gl, { format: gl.RGBA16F, w, h });
    for (const t of [depth, sceneDepth]) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT32F, w, h, 0, gl.DEPTH_COMPONENT, gl.FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    main = makeFbo(gl, [{ tex: color }], { tex: depth });
    copy = makeFbo(gl, [{ tex: sceneC }], { tex: sceneDepth });
    if (card.phone) post.resize(w, h, gl.drawingBufferWidth, gl.drawingBufferHeight); else post.resize(w, h);
    clouds.resize(w, h);
  };
  const snapshot = (withColor: boolean, withDepth = true): void => {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, main); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, copy);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, (withDepth ? gl.DEPTH_BUFFER_BIT : 0) | (withColor ? gl.COLOR_BUFFER_BIT : 0), gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, main);
  };

  const r: Renderer = {
    litGlsl: LIT_GLSL, sceneDepth,
    add: (d) => { if (!bare) list.push(d); }, // ?bare=1 shows only what src/render draws itself
    resize,
    bindLit: (p, f) => bindLit(gl, p, f, view, lit),
    render(f) {
      resize(f.width, f.height);
      view.update(f, first);
      gatherLights(f.lights, f.cam.pos); post.gloom = gatherGloom(f);
      const bind = (p: Prog): void => bindLit(gl, p, f, view, lit);
      gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.depthMask(true); gl.colorMask(true, true, true, true); gl.disable(gl.SCISSOR_TEST);

      mat.slant(f.lean ? 2 : 8);
      timer.begin('maps'); maps.update(f, view);
      timer.begin('weather'); clouds.prepare(f, view);
      timer.begin('waves'); water.animate(f, view.alt / 160);
      timer.begin('air');
      for (const o of f.omens) if (o.kind === 'volcano' && o.power > 0.25) air.dustAt = [o.dir[0], o.dir[1], o.dir[2]];
      // a weak graphics chip renews the sky in one frame and the air before the camera in the next; the air is looked up through the camera it was made for
      const both = !f.lean || first || view.cut || !lit.airVp || Math.abs(view.alt - skyAlt) > 0.02 * Math.max(4, view.alt), turn = f.index & 1; if (both || turn) lit.airVp = f.viewProj;
      air.tables(f.sim.dust, view); if (both || !turn) { air.sky(f, view); skyAlt = view.alt; }
      if (both || turn) air.volume(f, view, (p) => { bindFar(gl, p, lit); bindLights(gl, p); bindGloom(gl, p); p.f('uLN', lightsNow()); });
      timer.begin('shadow'); shadows.update(f, view, list); lit.cascStrength = shadows.strength;

      timer.begin('ground');
      mesh.maxLevel = f.quality === 'high' ? 8 : f.lean ? (card.phone ? 5 : 6) : 7; mesh.split = f.lean ? (card.phone ? 1.9 : 2.7) : 6; // 23 cm between two corners is still twice as fine as the state maps
      mesh.update(f, view);
      gl.bindFramebuffer(gl.FRAMEBUFFER, main); gl.viewport(0, 0, w, h);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT);
      timer.begin('things');
      gl.enable(gl.CULL_FACE);
      for (const d of list) d.opaque?.(f, view.vp);
      gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND);
      timer.begin('terrain');
      terrain.draw(f, view, mesh, maps.low.tex, post.eye, post.previous, bind);
      timer.begin('sky');
      gl.depthMask(false); sky.draw(f, view, air); gl.depthMask(true);
      timer.begin('ao'); snapshot(false); gl.disable(gl.DEPTH_TEST); ao.render(f, view, sceneDepth, main); gl.enable(gl.DEPTH_TEST);
      timer.begin('water');
      { const g = f.sim.ground(view.camDir); level = g.h + g.water; under = g.water > 0.05 && view.alt < level; }
      snapshot(true, false);
      water.draw(f, view, mesh, air, mat, maps.low.tex, sceneC, sceneDepth, post.previous, clouds.shell, under, bind);
      gl.disable(gl.DEPTH_TEST);
      if (under) { snapshot(true); gl.depthMask(false); water.murk(f, view, level, sceneC, sceneDepth, bind); gl.depthMask(true); }

      gl.disable(gl.DEPTH_TEST);
      snapshot(false);
      timer.begin('aurora'); sky.aurora(f, view, sceneDepth);
      timer.begin('clouds'); clouds.march(f, view, air, sceneDepth, bind);
      gl.bindFramebuffer(gl.FRAMEBUFFER, main); gl.viewport(0, 0, w, h);
      const above = view.alt > 70; if (!above) sky.addAurora();
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); clouds.compose(); if (above) sky.addAurora();
      timer.begin('soft');
      gl.enable(gl.DEPTH_TEST); gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      for (const d of list) d.transparent?.(f, view.vp);
      gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);

      timer.begin('post'); post.render(f, view, color, depth);
      timer.end();
      first = false;
    },
  };
  return r;
}
