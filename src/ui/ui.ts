/** Loading line, title, tool bar, corner menu, way out, hints, touch controls, photo and clip. Quiet, and gone when left alone. */
import './ui.css';
import { type Bus, type Frame, type InputState, POWERS, type Quality, type ToolId } from '../contracts';
import { takeMouse } from '../actor/input';
import type { Sound } from '../audio/audio';
import { Reel, canRecord, save } from '../capture/recorder';
import { card } from '../perf/card';
import { Governor, LAST, LEAN } from '../perf/governor';
import { el, stamp, store } from './dom';
import { createHints } from './hints';
import { infoBox } from './info';
import { stay, wayOut } from './exit';
import { ICON, POWER, TOOL_ICON } from './icons';
import { createTouch, type Touch } from './touch';

export interface UiDeps { root: HTMLElement; canvas: HTMLCanvasElement; bus: Bus; input: InputState; sound: Sound; setQuality(q: Quality | 'auto', sharp?: number, lean?: boolean): void }
export interface Ui { update(f: Frame): void }

const TOOLS: ToolId[] = POWERS;
const TIERS: Array<Quality | 'auto'> = ['auto', 'high', 'medium', 'low'];
const CLIP = 15; // s
/** In full screen these reach the game and not the browser: Ctrl + W walks on instead of closing the tab. Alt, Tab and the keys of the system stay free. */
const OURS = ['Escape', 'Space', 'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'F1', 'F3', ...[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => 'Key' + c), ...[...'0123456789'].map((c) => 'Digit' + c)];

export function createUi(d: UiDeps): Ui {
  const { root, canvas, bus, input, sound } = d, q = new URLSearchParams(location.search), html = document.documentElement;
  const skip = q.has('play'), clean = q.has('clean'), film = q.has('film');
  if (clean) root.classList.add('clean');
  if (film) root.classList.add('film'); // ?film: the tool bar stays, everything that talks to the visitor is gone

  /* ---------- loading and title ---------- */
  let veil = document.getElementById('veil'), mark = document.getElementById('mark');
  const load = document.getElementById('load'), tag = document.getElementById('tag'), line = load?.firstElementChild as HTMLElement | null;
  const land = el('button', { id: 'land', type: 'button' }, '착륙하기', root);
  let begun = skip, beganAt = 0, revealed = skip, lit = false, ready = false, frames = 0;
  root.classList.toggle('live', skip);
  bus.on('loading', (e) => { if (line) line.style.transform = `scaleX(${Math.max(0, Math.min(1, e.done))})`; load?.setAttribute('aria-valuenow', String(Math.round(e.done * 100))); });
  bus.on('ready', () => { ready = true; });
  const GESTURES = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'] as const; // (a finger that comes down is no gesture yet to a browser, one that leaves is: ask until the sound is there)
  const wakeSound = (): void => { sound.start().then(() => { for (const g of GESTURES) removeEventListener(g, wakeSound); }, () => {}); }, listen = (): void => { for (const g of GESTURES) addEventListener(g, wakeSound); };
  let screen = false, been = false, tries = 0, pulled = -9e9; // screen: it is asked for right now, or the visitor chose the window (F). Refused, the next gesture may try again (three times in all)
  const whole = (): void => { screen = true; void fill().then((ok) => { if (ok || ++tries < 3) screen = false; }); };
  /** A phone: the whole screen, and lying on its side. Where the browser says no to either, the game is played as it is held. */
  async function lieDown(): Promise<void> {
    try { if (!document.fullscreenElement) await html.requestFullscreen?.({ navigationUI: 'hide' }); } catch { /* as it is */ }
    try { if (document.fullscreenElement) await (window.screen.orientation as ScreenOrientation & { lock?(o: string): Promise<void> }).lock?.('landscape'); } catch { /* as it is held */ }
  }
  const begin = (e?: Event): void => {
    if (begun || !lit) return;
    begun = true;
    // With a mouse it is a game from here on: the pointer first (it needs this very click), then the whole screen. Either may be refused.
    if (!coarse && !clean && !film && (e as PointerEvent | undefined)?.pointerType !== 'touch') { screen = e?.type !== 'wheel'; takeMouse(input, screen); if (screen && !document.fullscreenElement) whole(); }
    else if (!clean && !film) void lieDown();
    beganAt = performance.now();
    void sound.start().catch(() => { /* no audio device: the planet is still there */ });
    listen(); // who came with the wheel has not touched anything yet, and until then the browser keeps the sound back
    bus.emit('begin', {});
    root.classList.add('gone');
    land.blur();
    setTimeout(() => { land.remove(); mark?.remove(); tag?.remove(); veil?.remove(); veil = mark = null; }, 1900);
  };
  land.addEventListener('click', begin);
  // The first click of a stranger goes to the big shining thing; so does the wheel. A drag still only turns the globe.
  let grip: [x: number, y: number, t: number] | null = null;
  const grasp = (e: PointerEvent): void => { grip = begun || !e.isPrimary || e.button ? null : [e.clientX, e.clientY, performance.now()]; }, letGo = (e: PointerEvent): void => { if (grip && Math.hypot(e.clientX - grip[0], e.clientY - grip[1]) < 6 && performance.now() - grip[2] < 450) begin(e); grip = null; }, dive = (e: WheelEvent): void => { if (e.deltaY < 0) begin(e); };
  if (!skip && !clean) { canvas.addEventListener('pointerdown', grasp); canvas.addEventListener('pointerup', letGo); canvas.addEventListener('wheel', dive, { passive: true }); bus.on('begin', () => { canvas.removeEventListener('pointerdown', grasp); canvas.removeEventListener('pointerup', letGo); canvas.removeEventListener('wheel', dive); }); }
  // Only a full screen keeps Ctrl + W and its like away from the browser. Who came down with the wheel (no gesture to a browser) gets it with the first click or key.
  // Esc really leaves it: the game rests until a click takes both back. F leaves it and plays on in the window.
  if (!skip && !clean && !film) {
    const first = (): void => { if (begun && !been && !screen && !coarse && !touch && !document.fullscreenElement) whole(); }, resume = (): void => { input.paused = false; whole(); };
    canvas.addEventListener('click', () => { if (input.paused) resume(); else first(); });
    document.addEventListener('fullscreenchange', () => { if (document.fullscreenElement) been = true; input.paused = begun && been && !document.fullscreenElement && !screen && !coarse && !touch && !input.mouseLook; });
    addEventListener('pointerdown', (e) => { if (e.button === 2) pulled = performance.now(); }, true);
    let taught = false; // Opera reads "back" out of a pull with the right button, and no page can stop it: here it leads nowhere, and one sentence says what else turns the view
    bus.on('begin', () => stay(() => { if (performance.now() - pulled > 4000) say('한 번 더 누르면 나갑니다', 3); else if (!taught) { taught = true; say('오른쪽 버튼이 브라우저 제스처에 쓰입니다. 휠 버튼을 누른 채 끌어서 시점을 바꾸세요.', 6); } }, screen));
    addEventListener('keydown', (e) => { if (input.paused) { if (/^(Enter|Space)$/.test(e.code) && !e.repeat) { e.preventDefault(); resume(); } return; } if (!e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey && /^(Key[WASDCXQE]|Arrow\w+|Space|Digit\d)$/.test(e.code) && !(e.target as HTMLElement).closest?.('input, button')) first(); });
  }
  if (skip || clean) { land.remove(); mark?.remove(); load?.remove(); tag?.remove(); }
  if (clean || (film && skip)) veil?.remove();
  if (skip) listen(); // no title to click: sound starts with the first gesture of any kind
  const exit = clean || film ? null : wayOut(root);
  if (q.has('info')) infoBox(root);

  /* ---------- a word to those who have to wait, or play on the slower of two cards ---------- */
  const soft = card.kind === 'soft', onWindows = /Windows/.test(navigator.userAgent), FAST = '설정 › 시스템 › 디스플레이 › 그래픽';
  if (!skip && !clean && !film) {
    const wait = el('p', { id: 'wait', role: 'status' }, '', root);
    setTimeout(() => {
      if (ready) { wait.remove(); return; }
      wait.textContent = soft ? '브라우저가 그래픽 카드를 사용하지 않고 있어요. 설정에서 그래픽 가속을 켜면 훨씬 빨라집니다.'
        : card.cls === 'weak' ? '그래픽 성능이 낮아 행성을 만드는 데 시간이 걸립니다.' : '아직 행성을 만들고 있어요. 처음 접속할 때 가장 오래 걸립니다.';
      wait.classList.add('show');
    }, Math.max(0, (soft ? 3000 : 13000) - performance.now()));
    bus.on('ready', () => { wait.classList.remove('show'); setTimeout(() => wait.remove(), 300); });
    bus.on('ready', () => {
      if (card.cls !== 'weak' || soft || !onWindows || store.get('cards') === '1') return;
      const two = el('p', { id: 'two' }, `그래픽 카드가 두 개라면 ${FAST}에서 브라우저를 고성능으로 설정하세요.`, root);
      store.set('cards', '1');
      setTimeout(() => two.classList.add('show'), 2600); // after the title and its button
      bus.on('begin', () => { two.classList.remove('show'); setTimeout(() => two.remove(), 300); });
    });
  }

  /* ---------- the bar of powers ---------- */
  const tools = el('div', { id: 'tools', class: 'fade' }, '<div class="name" aria-hidden="true"><b></b><span></span><small></small></div><div class="bar glass" role="radiogroup" aria-label="능력"></div>', root);
  const name = tools.firstElementChild as HTMLElement, bar = tools.lastElementChild as HTMLElement;
  let over = -1, nameUntil = 0;
  let sized = 1, knows = store.get('size') === '1'; // T and wheel: said with every power until the visitor has done it once
  const BY_THUMB: Record<ToolId, string> = {
    meteor: '발동 버튼을 누르고 하늘을 보세요', volcano: '버튼을 누른 뒤 뒤로 물러나세요',
    twister: '버튼을 누른 채 끌어서 회오리 방향을 정하세요', storm: '버튼을 길게 눌러 조준점에 번개를 떨어뜨리세요',
    wave: '바닷물이 물러난 뒤 거대한 파도가 밀려와요', hole: '발동 버튼을 길게 눌렀다 떼세요',
    life: '버튼을 누르면 생명이 다시 자라나요', mend: '폐허를 조준하고 버튼을 누르면 시간이 거꾸로 흘러요',
    feast: '밤이 되면 등불이 떠올라요', raise: '버튼을 길게 눌러 땅을 높이세요. 지형 빚기를 다시 누르면 낮추기로 바뀝니다.',
    dig: '버튼을 길게 눌러 땅을 낮추세요. 지형 빚기를 다시 누르면 높이기로 바뀝니다.',
    rain: '발동 버튼을 눌러 소나기를 내리게 하세요', seed: '발동 버튼을 눌러 나무 씨앗을 뿌리세요',
  };
  const tell = (i: number): void => { let [n, line, c] = POWER[TOOLS[i]]; name.children[1].textContent = root.classList.contains('touch') ? BY_THUMB[TOOLS[i] === 'raise' && input.tool === 'dig' ? 'dig' : TOOLS[i]] : line; if (TOOLS[i] === 'raise' && input.tool === 'dig') n = '낮추기'; name.children[0].textContent = n; name.style.setProperty('--c', c); name.children[2].innerHTML = root.classList.contains('touch') ? '' : !knows ? '<kbd class="key">T</kbd>를 누른 채 휠로 크기 조절' : sized !== 1 ? `크기 ${Math.round(sized * 100)}%` : ''; };
  const buttons = TOOLS.map((t, i) => {
    const b = el('button', { type: 'button', role: 'radio', 'aria-label': `${POWER[t][0]}: ${POWER[t][1]} (${(i + 1) % 10})`, 'aria-checked': 'false', tabindex: '-1', 'data-tool': t, style: `--c: ${POWER[t][2]}` }, `${TOOL_ICON[t]}<kbd aria-hidden="true">${(i + 1) % 10}</kbd>`, bar);
    b.addEventListener('click', () => { input.tool = t; });
    b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { over = i; tell(i); } });
    b.addEventListener('pointerleave', () => { over = -1; nameUntil = 0; });
    return b;
  });
  bar.addEventListener('keydown', (e) => {
    const step = e.code === 'ArrowRight' || e.code === 'ArrowDown' ? 1 : e.code === 'ArrowLeft' || e.code === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    const i = (TOOLS.indexOf(input.tool) + step + TOOLS.length) % TOOLS.length;
    input.tool = TOOLS[i];
    buttons[i].focus();
    e.preventDefault();
  });
  /* The pointer over the world is a small ring in the colour of the power. It is the system's own pointer, so it never lags behind the hand. */
  const ring = (c: string, down: boolean): string => {
    const r = down ? 6.2 : 9.5, w = down ? 2.6 : 1.7, svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="${r}" fill="${c}" fill-opacity="${down ? 0.28 : 0.001}" stroke="#0b0d12" stroke-opacity=".5" stroke-width="${w + 1.7}"/><circle cx="16" cy="16" r="${r}" fill="none" stroke="${c}" stroke-width="${w}"/><circle cx="16" cy="16" r="2.7" fill="#0b0d12" fill-opacity=".5"/><circle cx="16" cy="16" r="1.700" fill="#fff"/></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 16 16, crosshair`;
  };

  /* ---------- corner and menu ---------- */
  const corner = el('div', { id: 'corner', class: 'glass fade' }, '', root);
  const mute = el('button', { type: 'button', 'aria-label': '소리', 'aria-pressed': 'true', title: '소리 (M)' }, ICON.sound, corner);
  const more = el('button', { type: 'button', 'aria-label': '메뉴', 'aria-expanded': 'false', 'aria-controls': 'menu' }, ICON.menu, corner);
  const menu = el('div', { id: 'menu' }, '', corner);
  const row = (icon: string, label: string, key: string, fn: () => void): HTMLButtonElement => {
    const b = el('button', { type: 'button', class: 'row' }, `${icon}<span>${label}</span><kbd>${key}</kbd>`, menu);
    b.addEventListener('click', () => { open(false); fn(); });
    return b;
  };
  let menuOpen = false;
  const open = (v: boolean): void => { menuOpen = v; menu.classList.toggle('open', v); more.setAttribute('aria-expanded', String(v)); };
  more.addEventListener('click', () => open(!menuOpen));
  addEventListener('pointerdown', (e) => { if (menuOpen && !corner.contains(e.target as Node)) open(false); }, true);

  let muted = store.get('muted') === '1';
  const setMuted = (m: boolean): void => {
    muted = m;
    sound.setMuted(m);
    store.set('muted', m ? '1' : '0');
    mute.classList.toggle('muted', m);
    mute.setAttribute('aria-pressed', String(!m));
  };
  setMuted(muted);
  mute.addEventListener('click', () => setMuted(!muted));

  row(ICON.photo, '사진', 'P', () => photo(true));
  if (canRecord()) row(ICON.clip, `${CLIP}초 영상 녹화`, 'V', () => void clip());
  if (document.fullscreenEnabled) row(ICON.full, '전체 화면', 'F', full);
  row(ICON.hide, 'UI 숨기기', 'H', () => hideAll(true));
  el('div', { class: 'cap' }, '화질', menu);
  const seg = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': '화질' }, '', menu);
  const segs = TIERS.map((t) => {
    const b = el('button', { type: 'button', role: 'radio', 'aria-checked': 'false' }, ({ auto: '자동', low: '낮음', medium: '보통', high: '높음' })[t], seg);
    b.addEventListener('click', () => { choice = t; pick(t, true); });
    return b;
  });
  const slowNote = el('p', { class: 'why', hidden: '' }, '', menu);
  const explain = (): void => {
    const text = card.cls !== 'weak' ? '' : soft ? '그래픽 가속이 꺼져 있습니다. 브라우저 설정에서 켜면 화면이 더 부드럽고 선명해집니다.'
      : onWindows ? `별도 그래픽 카드가 있다면 Windows의 ${FAST}에서 브라우저를 고성능으로 설정한 뒤 다시 시작하세요.` : '';
    slowNote.textContent = text; slowNote.hidden = !text;
  };
  explain(); bus.on('ready', explain);
  // how the view turns: speed for every kind of hand, and a pointer that stays free for those who would rather point
  const speed = el('label', { class: 'slide' }, '<span>시점 이동 속도</span><input type="range" min="-10" max="10" step="1" />', menu).lastElementChild as HTMLInputElement;
  const setSpeed = (v: number): void => { speed.value = String(v); speed.style.setProperty('--v', String((v + 10) / 20)); input.lookSpeed = 2.7 ** (v / 10); };
  setSpeed(Math.max(-10, Math.min(10, Math.round(Number(store.get('look') ?? 0)) || 0)));
  speed.addEventListener('change', () => speed.blur());
  speed.addEventListener('input', () => { setSpeed(Number(speed.value)); store.set('look', speed.value); });
  const free = el('button', { type: 'button', class: 'row switch', role: 'switch', title: '포인터를 화면에 표시합니다. 가리킨 곳에 능력을 쓰고 오른쪽 버튼으로 시점을 돌릴 수 있어요.' }, '<span>포인터 표시</span><i></i>', menu);
  const setFree = (on: boolean): void => { input.mouseLook = !on; free.setAttribute('aria-checked', String(on)); };
  setFree(skip || clean || film || store.get('pointer') !== 'held'); // by default a pointer that is always there and means what it points at; the caught mouse is for who asks for it
  free.addEventListener('click', () => { setFree(!!input.mouseLook); store.set('pointer', input.mouseLook ? 'held' : 'free'); if (!input.mouseLook) document.exitPointerLock?.(); });

  const k = (t: string): string => `<kbd class="key">${t}</kbd>`;
  const help = (held: boolean): string => ([
    [`${k('W')} ${k('A')} ${k('S')} ${k('D')}`, `걷기, ${k('Shift')}로 달리기`], [k('Space'), '점프, 길게 누르면 비행'], [k('C'), '아래로 내려가기'],
    ...(held ? [['마우스', '시점 이동과 조준'], ['왼쪽 버튼', '능력 사용'], [`오른쪽 버튼, ${k('N')}`, '해를 끌어서 옮기기'], [k('G'), '조준한 곳으로 이동']]
      : [['왼쪽 버튼', '능력 사용'], ['오른쪽·휠 버튼', '끌어서 시점 이동'], ['화면 가장자리', '포인터를 두면 시점 회전'], [`하늘, ${k('N')}`, '해를 끌어서 옮기기'], [`오른쪽 버튼, ${k('G')}`, '클릭한 곳으로 이동']]), ['휠', '우주로 나가거나 돌아오기'],
    [`${k('1')} ~ ${k('0')}`, `능력 선택, ${k('Q')} ${k('E')}도 가능`], [`${k('T')} + 휠`, '능력 크기 조절'], ...(held ? [[`${k('Esc')} ${k('Tab')}`, '마우스 돌려받기']] : []), [k('F'), '전체 화면'], [k('R'), '처음으로 돌아가기'],
  ] as Array<[string, string]>).map(([a, b]) => `<div>${a}</div><div>${b}</div>`).join('');
  const keys = el('div', { class: 'keys' }, help(!!input.mouseLook), menu);
  free.addEventListener('click', () => { keys.innerHTML = help(!!input.mouseLook); });

  /* ---------- quality ---------- */
  const coarse = matchMedia('(pointer: coarse)').matches;
  let governor: Governor | null = null, judged = card.cls;
  const pick = (t: Quality | 'auto', save: boolean): void => {
    if (t === 'auto') {
      const best = coarse ? 'medium' : 'high', weak = card.cls === 'weak';
      governor = new Governor(card.hurt ? LAST : weak ? (card.kind === 'soft' ? LAST : LEAN) : card.cls === 'middle' ? 'medium' : best, best);
      d.setQuality(governor.grade.quality, governor.grade.sharp, governor.grade.lean); judged = card.cls;
    } else { governor = null; d.setQuality(t, 1, t === 'low' && (card.cls === 'weak' || card.hurt > 0)); }
    if (save) store.set('quality', t);
    const i = TIERS.indexOf(t);
    seg.style.setProperty('--i', String(i));
    segs.forEach((b, j) => b.setAttribute('aria-checked', String(j === i)));
  };
  const asked = (q.get('q') ?? store.get('quality') ?? 'auto') as Quality | 'auto';
  let choice: Quality | 'auto' = TIERS.includes(asked) ? asked : 'auto';
  pick(choice, false);
  bus.on('ready', () => { if (card.cls !== judged) pick(choice, false); }); // by now the card has been measured, not only read

  /* ---------- small things ---------- */
  const aim = el('div', { id: 'aim' }, '', root), back = el('div', { id: 'loose', class: 'glass', role: 'status' }, '클릭해 계속하기', root), note = el('div', { id: 'note', class: 'glass', role: 'status' }, '', root);
  let noteTimer = 0;
  const say = (text: string, seconds = 3): void => {
    clearTimeout(noteTimer);
    note.innerHTML = text;
    note.classList.add('show');
    if (seconds > 0) noteTimer = window.setTimeout(() => note.classList.remove('show'), seconds * 1000);
  };
  const hints = createHints(root, bus);
  let hidden = false;
  const hideAll = (v: boolean): void => {
    hidden = v;
    root.classList.toggle('hidden-ui', v);
    if (v) { open(false); say(touch ? '세 손가락으로 탭하면 UI가 다시 나타납니다' : `${k('H')}를 누르면 UI가 다시 나타납니다`, 2.4); } else wake();
  };
  async function hold(): Promise<void> {
    try { await (navigator as Navigator & { keyboard?: { lock?(keys: string[]): Promise<void> } }).keyboard?.lock?.(input.mouseLook ? OURS : OURS.filter((c) => c !== 'Escape')); } catch { /* the browser keeps its keys: leaving with Ctrl held asks first (src/actor/input.ts) */ }
  }
  async function fill(): Promise<boolean> {
    const asked = html.requestFullscreen({ navigationUI: 'hide' }); void hold(); // the keys at the same moment: half a second without them is enough for a Ctrl + W
    try { await asked; } catch { return false; }
    // (with a free pointer Esc has nothing to give back: it leaves the full screen)
    await hold();
    return true;
  }
  function full(): void {
    const had = !!input.caught, back = (): void => { if (had && !document.pointerLockElement) takeMouse(input); }; // a browser that drops the mouse on the way gives it right back
    screen = !!document.fullscreenElement; // left with F: the window is what they want
    if (document.fullscreenElement) void document.exitFullscreen().then(back); else void fill().then((ok) => { if (!ok) say('이 환경에서는 전체 화면을 사용할 수 없어요'); back(); });
  }

  /* ---------- photo ---------- */
  const deck = el('div', { id: 'photo' }, '<b></b><b></b><b></b><b></b><div class="deck"><span></span><button type="button" class="shutter" aria-label="사진 찍기"></button><button type="button" class="glass">완료</button></div><div id="flash"></div>', root);
  const shutter = deck.querySelector<HTMLButtonElement>('.shutter')!, flash = deck.querySelector<HTMLElement>('#flash')!;
  let photoOpen = false, wantPhoto = false;
  const photo = (v: boolean): void => {
    if (v === photoOpen || !begun) return;
    photoOpen = v;
    deck.classList.toggle('open', v);
    root.classList.toggle('hidden-ui', v || hidden);
    if (v) { open(false); say(touch ? '구도를 잡고 둥근 버튼을 누르세요' : `클릭해 촬영, ${k('P')}로 나가기`, 2.6); }
  };
  const snap = (): void => {
    wantPhoto = true; // taken right after the next render, while the drawing buffer is still intact
    sound.cue?.('shutter');
    flash.animate([{ opacity: 0.5 }, { opacity: 0 }], { duration: 260, easing: 'cubic-bezier(.23,1,.32,1)' });
  };
  shutter.addEventListener('click', snap);
  deck.querySelector('.deck button:last-child')!.addEventListener('click', () => photo(false));
  // While framing, a click on the picture is the shutter and must not reach the tools.
  addEventListener('mousedown', (e) => { if (photoOpen && e.button === 0 && !(e.target as HTMLElement).closest?.('button')) { e.stopImmediatePropagation(); e.preventDefault(); snap(); } }, true);
  document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement) { if (photoOpen) photo(false); wake(); } });

  /* ---------- clip ---------- */
  const reel = new Reel();
  let clipLeft = -2, rolling = false;
  const clip = async (): Promise<void> => {
    if (rolling || !begun) return;
    if (reel.running) { clipLeft = 0; return; }
    rolling = true;
    say('<i></i>준비 중', 0);
    // The count starts with the first picture. A slow start is thrown away and begun again, now that the encoder is awake; if it never
    // wakes, the browser's own does the work.
    let going = false;
    for (const plain of [false, true]) {
      for (let go = 0; go < 2 && !going; go++) {
        if (!reel.roll(canvas, sound.stream, plain)) break;
        const woke = await reel.flows(plain ? 8 : 4);
        if (woke !== null && (woke < 1.2 || go)) going = true; else await reel.cut();
        if (woke === null) break;
      }
      if (going) break;
    }
    rolling = false;
    if (!going) { say('이 브라우저는 영상 녹화를 지원하지 않습니다'); return; }
    clipLeft = CLIP; seconds = -1;
  };
  const clipDone = async (): Promise<void> => {
    say('영상 저장 중', 0);
    const r = await reel.cut();
    if (!r) { say('녹화한 영상이 없습니다'); return; }
    const file = `mote-${stamp()}.${r.ext}`;
    save(r.file, file);
    say(`저장됨: ${file}`);
  };

  /* ---------- waking and sleeping ---------- */
  let awake = 0, zoom = 1, touch: Touch | null = null;
  function wake(seconds = 4): void { awake = Math.max(awake, performance.now() + seconds * 1000); }
  const goTouch = (): void => {
    if (touch) return;
    input.mouseLook = false; // fingers have no pointer to hold
    root.classList.add('touch');
    touch = createTouch(root, input, canvas, wake, bar, buttons);
    root.insertBefore(touch.layer, root.firstChild); // under every button
    document.addEventListener('visibilitychange', () => { if (!document.hidden) listen(); }); // after a call or another app the sound may need a finger again
    keys.innerHTML = [['왼쪽 엄지', '이동, 가장자리에서는 달리기'], ['오른쪽 엄지', '시점 이동'], ['큰 버튼', '조준점에 능력 사용'], ['누른 채 끌기', '조준하거나 능력 방향 바꾸기'], ['가로 슬라이더', '능력 크기 조절'], ['세로 슬라이더', '가까이에서 우주까지 시점 거리 조절'], ['두 손가락', '벌리거나 모아 시점 거리 조절'], ['두 손가락을 나란히', '끌어서 해 이동, 탭해서 해당 위치로 이동']].map(([a, b]) => `<div>${a}</div><div>${b}</div>`).join('');
    mute.removeAttribute('title');
    // a thumb wants no fine scale: three speeds
    const thumb = el('div', { class: 'seg three', role: 'radiogroup', 'aria-label': '시점 이동 속도' }), paces = ['느림', '보통', '빠름'].map((t, i) => { const b = el('button', { type: 'button', role: 'radio' }, t, thumb); b.addEventListener('click', () => { choose(i); store.set('thumb', String(i)); }); return b; });
    const choose = (i: number): void => { input.lookSpeed = [0.62, 1, 1.55][i]; thumb.style.setProperty('--i', String(i)); paces.forEach((b, j) => b.setAttribute('aria-checked', String(i === j))); };
    const was = Number(store.get('thumb') ?? 1); choose(was === 0 || was === 2 ? was : 1);
    speed.parentElement!.remove(); menu.prepend(el('div', { class: 'cap' }, '시점 이동 속도'), thumb); // on top: a phone on its side does not show the whole menu
  };
  if (coarse && !clean) goTouch();
  addEventListener('touchstart', (e) => { if (!clean) goTouch(); if (hidden && e.touches.length >= 3) hideAll(false); }, { passive: true });
  addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && !document.pointerLockElement) wake(); });
  root.addEventListener('click', (e) => { if (e.detail > 0) (document.activeElement as HTMLElement | null)?.blur?.(); wake(); }); // a mouse click must not leave Space bound to the button
  // A press on the interface leaves the keyboard with the game: no button may swallow Space or a letter afterwards.
  root.addEventListener('mousedown', (e) => { if (!(e.target as HTMLElement).closest('input')) e.preventDefault(); });
  root.addEventListener('focusin', () => wake());
  root.addEventListener('keydown', (e) => { if (/^(Space|Enter|Arrow)/.test(e.code)) e.stopPropagation(); });
  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (!begun) { if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); begin(e); } return; }
    switch (e.code) {
      case 'KeyM': setMuted(!muted); say(muted ? '소리 끔' : '소리 켬', 1.4); break;
      case 'KeyF': if (document.fullscreenEnabled) full(); break;
      case 'KeyP': photo(!photoOpen); break;
      case 'KeyV': void clip(); break;
      case 'KeyH': if (!photoOpen) hideAll(!hidden); break;
      case 'Enter': if (photoOpen) snap(); break;
      case 'Escape': if (photoOpen) photo(false); else open(false); break;
      case 'Tab': wake(8); break;
    }
  });

  /* ---------- per frame ---------- */
  let tool: ToolId | null = null, heard: ToolId | null = null, busy = false, last = 0, hudOn = false, aimOn = false, dotAt = '', looseOn = false, told = clean || film || store.get('esc') === '1', seconds = -1, aloft = 0;
  bus.on('toolSelect', (e) => { heard = e.tool; });
  document.addEventListener('visibilitychange', () => { last = 0; }); // the time in a hidden tab is no slow frame
  return {
    update(f) {
      const now = performance.now();
      if (wantPhoto) {
        wantPhoto = false;
        canvas.toBlob((b) => { if (!b) return; const file = `mote-${stamp()}.png`; save(b, file); say(`저장됨: ${file}`); }, 'image/png');
      }
      if (reel.running && clipLeft > -1) {
        clipLeft -= last ? (now - last) / 1000 : 0;
        const s = Math.max(0, Math.ceil(clipLeft));
        if (s !== seconds) { seconds = s; if (s > 0) say(`<i></i>${s}`, 0); }
        if (clipLeft <= 0) { clipLeft = -2; seconds = -1; void clipDone(); }
      }
      // The title counts as well, except on a card that was measured to be good: what stutters there is only the rest being built.
      if (governor && last && (f.started || card.cls !== 'strong' || card.ratio > 3.5) && !document.hidden && !reel.running && !rolling) { const g = governor.tick(now - last); if (g) d.setQuality(g.quality, g.sharp, g.lean); }
      last = now;

      // The planet exists: lift the veil once a few real frames have gone by.
      if (!lit && ready && ++frames > 3) { lit = true; root.classList.add('lit'); load?.setAttribute('aria-hidden', 'true'); setTimeout(() => load?.remove(), 700); if (skip) setTimeout(() => veil?.remove(), 2300); }
      if (!begun && f.started) { begun = true; beganAt = now; root.classList.add('gone'); } // someone else pressed start (a script)
      if (!revealed && begun && ((f.zoom < 0.04 && now - beganAt > 3000) || now - beganAt > 10000)) { revealed = true; root.classList.add('live'); wake(6); }
      if (revealed && input.caught && !told && now - beganAt > 9000 && !f.using) { told = true; store.set('esc', '1'); say(`${k('Esc')}로 마우스 돌려받기`, 4.5); } // once, above everything, when the browser's own notes are gone

      if (f.tool !== tool) {
        const first = tool === null, was = tool;
        tool = f.tool;
        const i = TOOLS.indexOf(tool === 'dig' ? 'raise' : tool), c = POWER[tool][2];
        if (i >= 0) {
          bar.style.setProperty('--i', String(i)); bar.style.setProperty('--x', String(i % 5)); bar.style.setProperty('--y', String(Math.floor(i / 5))); // one row, or two of five
          bar.style.setProperty('--c', c);
          if (over < 0) tell(i);
          if (touch) { buttons[TOOLS.indexOf('raise')].firstElementChild!.outerHTML = TOOL_ICON[input.tool === 'dig' ? 'dig' : 'raise']; touch.reveal(i); }
        }
        buttons.forEach((b, j) => { b.setAttribute('aria-checked', String(i === j)); b.tabIndex = i === j ? 0 : -1; });
        aim.style.setProperty('--c', c);
        canvas.style.setProperty('--ring', ring(c, false));
        canvas.style.setProperty('--ring-down', ring(c, true));
        if (!first && i >= 0 && (touch ? tool === input.tool : !(tool === 'raise' && was === 'dig') && tool !== 'dig')) { nameUntil = now + (knows ? 1500 : 3400); wake(3); if (heard !== tool) bus.emit('toolSelect', { tool }); }
        heard = null;
      }
      if (f.using !== busy) { busy = f.using; tools.classList.toggle('busy', busy); aim.classList.toggle('busy', busy); }
      if (busy) wake(1.2);
      aloft = f.player.grounded ? 0 : aloft + f.realDt; // longer than a jump
      const showName = over >= 0 || now < nameUntil ? '1' : '0';
      if (name.dataset.on !== showName) { name.dataset.on = showName; tools.classList.toggle('named', showName === '1'); }

      const on = revealed && (!!touch || film || menuOpen || !!input.loose || now < awake || corner.matches(':hover') || bar.matches(':hover') || !!exit?.matches(':hover'));
      if (on !== hudOn) { hudOn = on; for (const e of [tools, corner, exit]) e?.classList.toggle('show', on); if (!on) open(false); }
      if ((input.size ?? 1) !== sized) { sized = input.size ?? 1; if (!knows) { knows = true; store.set('size', '1'); } if (!touch) say(`능력 크기 ${Math.round(sized * 100)}%`, 1.1); if (over >= 0 || now < nameUntil) tell(over >= 0 ? over : TOOLS.indexOf(f.tool === 'dig' ? 'raise' : f.tool)); }
      // Nobody sees a pointer (it is caught, or there is a game pad): a dot stands where the power will work. Out in space it wanders like one.
      const a = revealed && !photoOpen && !film && !!input.dot && !!input.cursor, at = a ? `${(50 * (1 + input.cursor![0])).toFixed(2)}% ${(50 * (1 - input.cursor![1])).toFixed(2)}%` : dotAt;
      if (at !== dotAt) { dotAt = at; [aim.style.left, aim.style.top] = at.split(' '); }
      if (a !== aimOn) { aimOn = a; aim.classList.toggle('show', a); }
      aim.classList.toggle('far', f.zoom > 0.4);
      const l = (revealed || !!input.paused) && !!input.loose && !menuOpen && !photoOpen && !touch && !hidden;
      if (l !== looseOn) { looseOn = l; back.classList.toggle('show', l); canvas.classList.toggle('loose', l); }
      zoom = f.zoom;
      touch?.update({ zoom, aloft: f.player.swimming || aloft > 0.7, dim: now > awake, quiet: menuOpen || photoOpen, live: revealed, tool: f.tool });
      if (touch) { const h = hints.now(); if (touch.layer.dataset.hint !== h) touch.layer.dataset.hint = h; }
      if (!clean && !film) hints.update(f, touch ? 'touch' : input.caught || input.loose ? 'held' : 'free', !revealed || hidden || photoOpen || menuOpen || !!input.loose, !!input.dive);
    },
  };
}
