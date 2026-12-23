/**
 * A clip of whatever the visitor is looking at, taken straight from the canvas (so without the interface) together with the
 * planet's sound. The browser's own encoder does the work while the planet keeps running.
 */
export interface Clip { file: Blob; ext: 'mp4' | 'webm'; seconds: number }

const FPS = 60;

/** The weakest H.264 level that still allows this picture at 60 frames a second; asking for less makes the encoder refuse. */
function level(w: number, h: number): string {
  const load = Math.ceil(w / 16) * Math.ceil(h / 16) * FPS; // macroblocks per second
  return load <= 245_760 ? '28' : load <= 522_240 ? '2a' : load <= 983_040 ? '33' : '34';
}

/** Best container this browser can write: MP4 first, because every phone and every site takes it. plain = only what needs no help from the graphics card. */
function format(w: number, h: number, plain = false): string | null {
  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) return null;
  const l = level(w, h), sound = ['mp4a.40.2', 'opus'];
  const wish = [...['6400', '4d40'].flatMap((profile) => sound.map((s) => `video/mp4;codecs=avc1.${profile}${l},${s}`)), 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return wish.find((m) => (!plain || m.includes('vp8')) && MediaRecorder.isTypeSupported(m)) ?? null;
}

export const canRecord = (): boolean => format(1920, 1080) !== null;

export class Reel {
  private tape: MediaRecorder | null = null;
  private parts: Blob[] = [];
  private since = 0;
  private spent = 0;
  private bytes = 0;
  private ended: Promise<void> = Promise.resolve();

  /** True from the first frame until cut() has handed the clip over. */
  get running(): boolean { return this.tape !== null; }

  /**
   * Waits for the first pictures. The graphics card's encoder may need seconds to wake, or never do so; until then only sound is written,
   * and that can be told from the size. Answers how long it took, or null.
   */
  async flows(patience: number): Promise<number | null> {
    for (;;) {
      const t = (performance.now() - this.since) / 1000;
      if (this.bytes - t * 36_000 > 40_000) return t;
      if (t > patience || !this.tape || this.tape.state === 'inactive') return null;
      await new Promise((r) => setTimeout(r, 80));
    }
  }

  /** False when this browser, or this picture size, cannot be recorded. */
  roll(canvas: HTMLCanvasElement, sound: MediaStream | null, plain = false): boolean {
    const mime = this.tape ? null : format(canvas.width, canvas.height, plain);
    if (!mime) return false;
    const film = canvas.captureStream(FPS);
    for (const t of sound?.getAudioTracks() ?? []) film.addTrack(t.clone()); // a copy: stopping it must not mute the planet
    const bits = Math.min(40e6, Math.max(8e6, canvas.width * canvas.height * FPS * 0.16)); // grass and rain are hard on an encoder
    try { this.tape = new MediaRecorder(film, { mimeType: mime, videoBitsPerSecond: bits, audioBitsPerSecond: 256_000 }); } catch { for (const t of film.getTracks()) t.stop(); return false; }
    this.parts = [];
    this.spent = this.bytes = 0;
    this.since = performance.now();
    const tape = this.tape;
    tape.ondataavailable = (e) => { this.bytes += e.data.size; if (e.data.size) this.parts.push(e.data); };
    this.ended = new Promise((done) => { tape.onstop = () => { this.spent = (performance.now() - this.since) / 1000; for (const t of film.getTracks()) t.stop(); done(); }; });
    tape.start(500); // hand over twice a second: if the tab dies in the middle, little is lost
    return true;
  }

  /** Ends the clip. Null when nothing arrived. Also fine when the encoder has given up by itself: what it wrote is kept. */
  async cut(): Promise<Clip | null> {
    const tape = this.tape;
    if (!tape) return null;
    if (tape.state !== 'inactive') tape.stop();
    await this.ended;
    const type = tape.mimeType.split(';')[0] || 'video/webm', file = new Blob(this.parts, { type });
    this.tape = null;
    this.parts = [];
    return file.size ? { file, ext: type.endsWith('mp4') ? 'mp4' : 'webm', seconds: this.spent } : null;
  }
}

/** Hands a file to the visitor. */
export function save(file: Blob, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000); // some browsers ask where to put it first
}
