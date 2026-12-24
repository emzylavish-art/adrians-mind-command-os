/** Shared speaker path for Direct, Orchestrator, and message-level Speak. */

export type PcmFormat = { sampleRate: number; channels?: number };

function decodeBase64(b64: string): Uint8Array {
  if (typeof atob === "function") {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return Uint8Array.from(Buffer.from(b64, "base64"));
}

export class SharedAudioOutput {
  private ctx: AudioContext | null = null;
  private sources: AudioBufferSourceNode[] = [];
  private sourceFinishers = new Map<AudioBufferSourceNode, () => void>();
  private generation = 0;
  private stopped = false;
  private playing = false;
  private onEnded: (() => void) | null = null;
  private htmlAudio: HTMLAudioElement | null = null;
  private htmlFinish: (() => void) | null = null;

  get isPlaying() {
    return this.playing;
  }

  setEndedListener(listener: (() => void) | null) {
    this.onEnded = listener;
  }

  private ensureCtx(sampleRate: number) {
    if (this.ctx && this.ctx.state !== "closed") return this.ctx;
    const Ctx = (globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
      ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) throw new Error("This browser has no audio output.");
    this.ctx = new Ctx({ sampleRate });
    return this.ctx;
  }

  /** Stop buffered PCM playback immediately. */
  stop() {
    this.generation++;
    this.stopped = true;
    this.playing = false;
    const activeSources = [...this.sources];
    this.sources = [];
    const finishers = [...this.sourceFinishers.values()];
    this.sourceFinishers.clear();
    for (const source of activeSources) {
      try {
        source.onended = null;
        source.stop();
      } catch {
        /* already stopped */
      }
    }
    for (const finish of finishers) {
      finish();
    }
  }

  async playPcm16Base64(b64: string, format: PcmFormat = { sampleRate: 24000 }) {
    const bytes = decodeBase64(b64);
    return this.playPcm16(bytes, format);
  }

  async playPcm16(bytes: Uint8Array, format: PcmFormat = { sampleRate: 24000 }) {
    const aligned = bytes.byteOffset % 2 === 0 ? bytes : bytes.slice();
    const sampleCount = Math.floor(aligned.byteLength / 2);
    if (sampleCount <= 0) return;

    this.stopped = false;
    const myGen = this.generation;
    const sampleRate =
      Number.isFinite(format.sampleRate) && format.sampleRate > 0 ? format.sampleRate : 24000;
    const ctx = this.ensureCtx(sampleRate);
    if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);
    if (this.stopped || myGen !== this.generation) return;

    const samples = new Int16Array(aligned.buffer, aligned.byteOffset, sampleCount);
    const buffer = ctx.createBuffer(1, samples.length, sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    this.sources.push(source);
    this.playing = true;
    await new Promise<void>((resolve) => {
      let settled = false;
      const settle = (notifyEnded: boolean) => {
        if (settled) return;
        settled = true;
        source.onended = null;
        this.sourceFinishers.delete(source);
        this.sources = this.sources.filter((item) => item !== source);
        if (this.sources.length === 0 && !this.htmlAudio) {
          this.playing = false;
          if (notifyEnded) this.onEnded?.();
        }
        resolve();
      };
      this.sourceFinishers.set(source, () => settle(false));
      source.onended = () => settle(true);
      try {
        if (this.stopped || myGen !== this.generation) {
          settle(false);
          return;
        }
        source.start();
      } catch {
        settle(false);
      }
    });
  }

  async playMpegBase64(b64: string) {
    // Stop any previous HTML audio first so its blob URL and pending promise never leak.
    if (this.htmlAudio || this.htmlFinish) {
      this.stopHtmlAudio();
    }
    this.stopped = false;
    const myGen = this.generation;
    const bytes = decodeBase64(b64);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: "audio/mpeg" });
    const url = URL.createObjectURL(blob);
    let audio: HTMLAudioElement;
    try {
      audio = new Audio(url);
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }
    this.htmlAudio = audio;
    this.playing = true;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        audio.onended = null;
        audio.onerror = null;
        if (this.htmlAudio === audio) this.htmlAudio = null;
        if (this.htmlFinish === finish) this.htmlFinish = null;
        if (this.sources.length === 0 && !this.htmlAudio) {
          this.playing = false;
        }
        URL.revokeObjectURL(url);
        this.onEnded?.();
        resolve();
      };
      this.htmlFinish = finish;
      if (this.stopped || myGen !== this.generation) {
        finish();
        return;
      }
      audio.onended = finish;
      audio.onerror = finish;
      audio.play().catch(finish);
    });
  }

  stopHtmlAudio() {
    const audio = this.htmlAudio;
    const finish = this.htmlFinish;
    if (audio) {
      try {
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      } catch {
        /* ignore */
      }
      this.htmlAudio = null;
    }
    // Always resolve a pending playMpeg await so Speaking can clear.
    finish?.();
    if (this.htmlFinish === finish) this.htmlFinish = null;
  }

  /** Hard cut used for barge-in / mic stop / Speak cancel. */
  interrupt() {
    this.stop();
    this.stopHtmlAudio();
    this.playing = false;
  }
}

export const sharedAudioOutput = new SharedAudioOutput();
