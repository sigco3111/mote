/**
 * ?info: everything that is needed to understand how the planet runs on somebody else's phone or computer, made to fit one photo of the
 * screen, and as text to copy. It asks the graphics card questions that make the page wait, so it only exists with ?info in the address.
 */
import type { Sim } from '../contracts';
import type { GL } from '../gl/gl';
import { card } from './card';

/** What the planet uses if it is there, and what is lost without it. */
const EXTRAS: Array<[name: string, without: string]> = [
  ['OES_texture_float_linear', 'ground in 16 bits'], ['EXT_float_blend', 'nothing lost'], ['EXT_texture_filter_anisotropic', 'softer ground'],
  ['KHR_parallel_shader_compile', 'the page stops while it starts'], ['EXT_disjoint_timer_query_webgl2', 'nothing lost'],
];
interface Memory { textures: number; buffers: number }

export function report(gl: GL, sim: Sim, memory: Memory): void {
  document.getElementById('info')?.remove(); // the smaller box of src/ui
  const box = document.createElement('div'), text = document.createElement('pre'), copy = document.createElement('button'), fold = document.createElement('button');
  box.id = 'report';
  box.style.cssText = 'position:fixed;z-index:60;left:max(6px,env(safe-area-inset-left));top:calc(52px + env(safe-area-inset-top));max-width:calc(100vw - 12px);max-height:calc(100dvh - 110px);overflow:auto;padding:7px 9px;border-radius:8px;background:rgba(6,10,16,.78);color:#dfe8f2;pointer-events:auto;user-select:text;-webkit-user-select:text;touch-action:pan-y';
  text.style.cssText = 'margin:0 0 6px;font:10.5px/1.36 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere';
  for (const [b, t] of [[copy, 'Copy'], [fold, 'Hide']] as const) { b.type = 'button'; b.textContent = t; b.style.cssText = 'font:12px system-ui;min-height:32px;padding:4px 14px;margin-right:8px;border:1px solid #ffffff44;border-radius:7px;background:#ffffff18;color:inherit'; }
  box.append(text, copy, fold); document.body.append(box);

  const list = gl.getSupportedExtensions() ?? [], missing = EXTRAS.filter(([n]) => !list.includes(n)), num = (k: number): number => { const v = gl.getParameter(k) as number | Int32Array; return typeof v === 'number' ? v : v?.[0] ?? 0; };
  const limits = `fragment ${num(gl.MAX_FRAGMENT_UNIFORM_VECTORS)} vertex ${num(gl.MAX_VERTEX_UNIFORM_VECTORS)} varying ${num(gl.MAX_VARYING_VECTORS)} units ${num(gl.MAX_TEXTURE_IMAGE_UNITS)}/${num(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS)} draw ${num(gl.MAX_DRAW_BUFFERS)} size ${num(gl.MAX_TEXTURE_SIZE)} 3D ${num(gl.MAX_3D_TEXTURE_SIZE)} cube ${num(gl.MAX_CUBE_MAP_TEXTURE_SIZE)} layers ${num(gl.MAX_ARRAY_TEXTURE_LAYERS)} block ${num(gl.MAX_UNIFORM_BLOCK_SIZE) / 1024}K`;
  const bits = [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].map((s) => [gl.HIGH_FLOAT, gl.MEDIUM_FLOAT].map((p) => gl.getShaderPrecisionFormat(s, p)?.precision ?? 0).join('/')).join(' ');
  const errors = new Map<number, number>(), frames: Array<[at: number, ms: number]> = []; let last = 0, moving = true, ground = 'not yet', count = 0;
  const s = (ms: number): string => (ms ? `${(ms / 1000).toFixed(1)} s` : 'not yet');

  /** The ground as the page itself reads it back: 0 everywhere is what a phone showed that could not read its own maps. */
  const look = (): void => {
    if (!card.built) return;
    let lo = 1e9, hi = -1e9, wet = 0, bad = 0, n = 0;
    for (let i = 0; i < 6000; i++) {
      const y = 1 - (2 * (i + 0.5)) / 6000, r = Math.sqrt(1 - y * y), a = i * 2.399963, g = sim.ground([Math.cos(a) * r, y, Math.sin(a) * r]);
      n++; if (!Number.isFinite(g.h + g.water)) { bad++; continue; }
      lo = Math.min(lo, g.h); hi = Math.max(hi, g.h); if (g.water > 0.1) wet++;
    }
    ground = `${lo.toFixed(1)} to ${hi.toFixed(1)} m, sea ${((wet / n) * 100).toFixed(0)} %${bad ? `, BROKEN ${bad}` : ''}${hi - lo < 5 ? ', FLAT: the maps cannot be read' : ''}`;
  };
  const report = (): string => {
    const now = performance.now(), n = card.now, five = frames.filter((f) => now - f[0] < 5000), one = five.filter((f) => now - f[0] < 1000), rate = (a: typeof five): string => (a.length ? (1000 / (a.reduce((x, f) => x + f[1], 0) / a.length)).toFixed(a.length < 12 ? 1 : 0) : '0');
    const slow = [...five].sort((a, b) => b[1] - a[1]), at99 = slow[Math.floor(slow.length / 100)]?.[1] ?? 0;
    return [
      `card     ${card.name || 'unknown'}`,
      `class    ${card.cls} (${card.kind})${card.phone ? ', phone' : ''}, ${card.ratio ? `${card.ratio.toFixed(1)} x the time of an RTX 4060 Ti` : 'not measured yet'}`,
      `picture  ${n.quality ? `${n.quality} ${n.sharp}${n.lean ? ' lean' : ''}` : '-'}, ${n.size || '-'} on ${innerWidth}x${innerHeight} @${+devicePixelRatio.toFixed(2)}`,
      `speed    ${rate(one)} fps, ${rate(five)} over 5 s${card.every ? `, meant ${Math.round(1000 / card.every)}` : ''}; worst ${Math.round(slow[0]?.[1] ?? 0)} ms, 99 % under ${Math.round(at99)}${card.busy ? `; busy ${card.busy.toFixed(0)} ms` : ''}`,
      `ground   ${ground}`,
      `missing  ${missing.length ? missing.map(([a, b]) => `${a} (${b})`).join(', ') : 'nothing'}`,
      `errors   ${count ? [...errors].map(([e, k]) => `${k} x 0x${e.toString(16)}`).join(', ') : 'none'}; lost ${card.lost} x${card.gone ? ', just now' : ''}`,
      `memory   textures ${Math.round(memory.textures / 1e6)} MB, buffers ${Math.round(memory.buffers / 1e6)} MB`,
      `limits   ${limits}`,
      `bits     vertex, fragment (high/medium) ${bits}`,
      `start    first picture ${s(card.seenAt)}, all ready ${s(card.builtAt)}`,
      `browser  ${navigator.userAgent.replace(/^Mozilla\/5\.0 /, '')}`,
    ].join('\n');
  };
  const beat = (t: number): void => {
    const f = card.now.frame; // pictures of the planet, not calls of the screen
    if (f !== seen) { if (last) frames.push([t, t - last]); last = t; seen = f; }
    while (frames.length && t - frames[0][0] > 5000) frames.shift();
    requestAnimationFrame(beat);
  };
  let seen = -1; requestAnimationFrame(beat);
  document.addEventListener('visibilitychange', () => { last = 0; });
  const show = (): void => {
    if (card.built && !gl.isContextLost()) for (let e = gl.getError(), i = 0; e && i < 8; e = gl.getError(), i++) { errors.set(e, (errors.get(e) ?? 0) + 1); count++; }
    if (moving) text.textContent = report();
  };
  show(); setInterval(show, 500); setInterval(look, 4000);
  for (const e of ['mousedown', 'pointerdown', 'click', 'wheel', 'touchstart', 'touchmove']) box.addEventListener(e, (x) => x.stopPropagation(), { passive: true });
  box.addEventListener('keydown', (e) => e.stopPropagation());
  document.addEventListener('selectionchange', () => { const q = getSelection(); moving = !q || q.isCollapsed || !box.contains(q.anchorNode); });
  fold.addEventListener('click', () => { const off = text.hidden = !text.hidden; copy.hidden = off; fold.textContent = off ? 'Info' : 'Hide'; });
  copy.addEventListener('click', () => {
    const say = (t: string): void => { copy.textContent = t; setTimeout(() => { copy.textContent = 'Copy'; }, 1400); };
    const byHand = (): void => { const r = document.createRange(); r.selectNodeContents(text); const q = getSelection(); q?.removeAllRanges(); q?.addRange(r); say(document.execCommand('copy') ? 'Copied' : 'Hold the text to copy it'); };
    if (navigator.clipboard) navigator.clipboard.writeText(report()).then(() => say('Copied'), byHand); else byHand();
  });
}

/** Counts what is asked of the graphics memory. Has to be there before the first texture. */
export function weigh(gl: GL): Memory {
  const sum: Memory = { textures: 0, buffers: 0 }, tex = new WeakMap<WebGLTexture, number>(), buf = new WeakMap<WebGLBuffer, number>(), g = gl as unknown as Record<string, (...a: unknown[]) => unknown>;
  const BYTES: Record<number, number> = { [gl.RGBA32F]: 16, [gl.RGBA32UI]: 16, [gl.RG32F]: 8, [gl.RGBA16F]: 8, [gl.RG16F]: 4, [gl.R32F]: 4, [gl.R16F]: 2, [gl.R8]: 1, [gl.RG8]: 2 };
  const BINDING: Record<number, number> = { [gl.TEXTURE_2D]: gl.TEXTURE_BINDING_2D, [gl.TEXTURE_3D]: gl.TEXTURE_BINDING_3D, [gl.TEXTURE_CUBE_MAP]: gl.TEXTURE_BINDING_CUBE_MAP, [gl.TEXTURE_2D_ARRAY]: gl.TEXTURE_BINDING_2D_ARRAY };
  const put = (target: number, format: number, levels: number, w: number, h: number, d: number): void => {
    const t = gl.getParameter(BINDING[target] ?? 0) as WebGLTexture | null; if (!t) return;
    let n = 0; for (let l = 0; l < levels; l++) n += Math.max(1, w >> l) * Math.max(1, h >> l) * (target === gl.TEXTURE_3D ? Math.max(1, d >> l) : d);
    n *= BYTES[format] ?? 4; sum.textures += n - (tex.get(t) ?? 0); tex.set(t, n);
  };
  const wrap = (name: string, after: (a: number[]) => void): void => { const f = g[name]; g[name] = function (this: unknown, ...a: unknown[]) { const r = f.apply(gl, a); after(a as number[]); return r; }; };
  wrap('texStorage2D', (a) => put(a[0], a[2], a[1], a[3], a[4], a[0] === gl.TEXTURE_CUBE_MAP ? 6 : 1));
  wrap('texStorage3D', (a) => put(a[0], a[2], a[1], a[3], a[4], a[5]));
  wrap('texImage2D', (a) => { if (a.length >= 9 && a[1] === 0 && a[0] === gl.TEXTURE_2D) put(a[0], a[2], 1, a[3], a[4], 1); });
  wrap('bufferData', (a) => {
    const b = gl.getParameter(a[0] === gl.ELEMENT_ARRAY_BUFFER ? gl.ELEMENT_ARRAY_BUFFER_BINDING : a[0] === gl.PIXEL_PACK_BUFFER ? gl.PIXEL_PACK_BUFFER_BINDING : a[0] === gl.UNIFORM_BUFFER ? gl.UNIFORM_BUFFER_BINDING : gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
    const x = a[1] as unknown as number | ArrayBufferView, n = typeof x === 'number' ? x : x?.byteLength ?? 0; if (b) { sum.buffers += n - (buf.get(b) ?? 0); buf.set(b, n); }
  });
  const gone = <T extends object>(name: string, map: WeakMap<T, number>, key: keyof Memory): void => { const f = g[name]; g[name] = function (this: unknown, x: unknown) { if (x) { sum[key] -= map.get(x as T) ?? 0; map.delete(x as T); } return f.call(gl, x); }; };
  gone('deleteTexture', tex, 'textures'); gone('deleteBuffer', buf, 'buffers');
  return sum;
}
