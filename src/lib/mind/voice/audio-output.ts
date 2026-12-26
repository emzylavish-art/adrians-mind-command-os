/** Shared speaker path for Direct, Orchestrator, and message-level Speak. */

export type PcmFormat = { sampleRate: number; channels?: number };

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const MIN_SAMPLE_RATE = 3000;
const MAX_SAMPLE_RATE = 384000;
export const MAX_AUDIO_PCM_BYTES = 1_048_576;
export const MAX_PCM_BASE64_CHARS = 1_398_104;
export const MAX_MPEG_BASE64_CHARS = 13_981_016;
export const MAX_QUEUED_AUDIO_SOURCES = 256;

function decodeBase64(b64: string, maxChars: number): Uint8Array {
  if (typeof b64 !== "string" || b64.length > maxChars * 2) return new Uint8Array(0);
  const cleaned = b64.replace(/\s+/g, "");
  if (!cleaned || cleaned.length > maxChars || cleaned.length % 4 === 1 || !BASE64_RE.test(cleaned)) {
    return new Uint8Array(0);
  }
  if (typeof atob === "function") {
    try {
      const bin = atob(cleaned);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch {
      return new Uint8Array(0);
    }
  }
  try {
    return Uint8Array.from(Buffer.from(cleaned, "base64"));
  } catch {
    return new Uint8Array(0);
  }
}

function normalizeSampleRate(format?: PcmFormat | null): number {
  let raw: unknown = 24000;
  if (format && typeof format === "object" && !Array.isArray(format)) {
    try {
      raw = format.sampleRate;
    } catch {
      raw = 24000;
    }
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 24000;
  return Math.min(MAX_SAMPLE_RATE, Math.max(MIN_SAMPLE_RATE, Math.round(raw)));
}

function safeReadCtxState(ctx: AudioContext | null): string {
  if (!ctx) return "closed";
  try {
    return typeof ctx.state === "string" ? ctx.state : "closed";
  } catch {
    return "closed";
  }
}

function safeClearAndStopSource(source: AudioBufferSourceNode, disconnect: boolean) {
  try {
    source.onended = null;
  } catch {
    /* ignore hostile setter */
  }
  try {
    source.stop();
  } catch {
    /* already stopped */
  }
  if (disconnect) {
    try {
      source.disconnect?.();
    } catch {
      /* ignore */
    }
  }
}

export class SharedAudioOutput {
  private ctx: AudioContext | null = null;
  private sources: AudioBufferSourceNode[] = [];
  private sourceFinishers = new Map<AudioBufferSourceNode, () => void>();
  private generation = 0;
  private nextStartTime = 0;
  private stopped = false;
  private playing = false;
  private onEnded: (() => void) | null = null;
  private htmlAudio: HTMLAudioElement | null = null;
  private htmlFinish: ((notifyEnded?: boolean) => void) | null = null;

  get isPlaying() {
    return this.playing;
  }

  setEndedListener(listener: (() => void) | null) {
    this.onEnded = typeof listener === "function" ? listener : null;
  }

  private safeNotifyEnded() {
    try {
      this.onEnded?.();
    } catch {
      /* ignore listener errors */
    }
  }

  private clearDeadContextState() {
    this.generation++;
    this.nextStartTime = 0;
    this.ctx = null;
    const staleSources = [...this.sources];
    this.sources = [];
    const finishers = [...this.sourceFinishers.values()];
    const tracked = new Set(this.sourceFinishers.keys());
    this.sourceFinishers.clear();
    for (const source of staleSources) {
      safeClearAndStopSource(source, !tracked.has(source));
    }
    this.playing = Boolean(this.htmlAudio);
    for (const finish of finishers) {
      finish();
    }
  }

  private ensureCtx(sampleRate: number) {
    if (this.ctx && safeReadCtxState(this.ctx) !== "closed") return this.ctx;
    if (this.ctx) {
      this.clearDeadContextState();
    }
    let Ctx: unknown;
    try {
      Ctx = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    } catch {
      Ctx = undefined;
    }
    if (typeof Ctx !== "function") {
      try {
        Ctx = (globalThis as unknown as { webkitAudioContext?: unknown }).webkitAudioContext;
      } catch {
        Ctx = undefined;
      }
    }
    if (typeof Ctx !== "function") throw new Error("This browser has no audio output.");
    const AudioCtxCtor = Ctx as typeof AudioContext;
    this.ctx = new AudioCtxCtor({ sampleRate });
    return this.ctx;
  }

  /** Stop buffered PCM playback immediately. */
  stop() {
    this.generation++;
    this.nextStartTime = 0;
    this.stopped = true;
    this.playing = Boolean(this.htmlAudio);
    const activeSources = [...this.sources];
    this.sources = [];
    const finishers = [...this.sourceFinishers.values()];
    const tracked = new Set(this.sourceFinishers.keys());
    this.sourceFinishers.clear();
    for (const source of activeSources) {
      safeClearAndStopSource(source, !tracked.has(source));
    }
    for (const finish of finishers) {
      finish();
    }
  }

  async playPcm16Base64(b64: string, format: PcmFormat = { sampleRate: 24000 }) {
    const bytes = decodeBase64(b64, MAX_PCM_BASE64_CHARS);
    return this.playPcm16(bytes, format);
  }

  async playPcm16(bytes: Uint8Array, format: PcmFormat = { sampleRate: 24000 }) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_AUDIO_PCM_BYTES) return;
    const aligned = bytes.byteOffset % 2 === 0 ? bytes : bytes.slice();
    const sampleCount = Math.floor(aligned.byteLength / 2);
    if (sampleCount <= 0) return;

    this.stopped = false;
    const sampleRate = normalizeSampleRate(format);
    const ctx = this.ensureCtx(sampleRate);
    const myGen = this.generation;
    if (safeReadCtxState(ctx) === "suspended" && typeof ctx.resume === "function") {
      try {
        await ctx.resume();
      } catch {
        /* ignore autoplay/resume errors */
      }
    }
    if (
      this.stopped ||
      myGen !== this.generation ||
      this.ctx !== ctx ||
      safeReadCtxState(ctx) === "closed" ||
      this.sources.length >= MAX_QUEUED_AUDIO_SOURCES
    ) {
      return;
    }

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
        try {
          source.onended = null;
        } catch {
          /* ignore hostile setter */
        }
        try {
          source.disconnect?.();
        } catch {
          /* ignore */
        }
        this.sourceFinishers.delete(source);
        this.sources = this.sources.filter((item) => item !== source);
        if (this.sources.length === 0) {
          this.nextStartTime = 0;
          if (!this.htmlAudio) {
            this.playing = false;
            if (notifyEnded) this.safeNotifyEnded();
          }
        }
        resolve();
      };
      this.sourceFinishers.set(source, () => settle(false));
      try {
        if (this.stopped || myGen !== this.generation) {
          settle(false);
          return;
        }
        source.onended = () => settle(true);
        const now = (ctx as { currentTime?: unknown }).currentTime;
        if (typeof now === "number" && Number.isFinite(now)) {
          const startAt = Math.max(0, now, this.nextStartTime);
          const rawDur = (buffer as { duration?: unknown }).duration;
          const duration =
            typeof rawDur === "number" && Number.isFinite(rawDur) && rawDur >= 0
              ? rawDur
              : samples.length / sampleRate;
          const prevNextStartTime = this.nextStartTime;
          this.nextStartTime = startAt + duration;
          try {
            source.start(startAt);
          } catch (err) {
            if (!settled && myGen === this.generation) {
              this.nextStartTime = prevNextStartTime;
            }
            throw err;
          }
        } else {
          source.start();
        }
      } catch {
        settle(false);
      }
    });
  }

  async playMpegBase64(b64: string) {
    const bytes = decodeBase64(b64, MAX_MPEG_BASE64_CHARS);
    if (bytes.byteLength === 0) return;

    // Stop any previous HTML audio first so its blob URL and pending promise never leak.
    if (this.htmlAudio || this.htmlFinish) {
      this.stopHtmlAudio();
    }
    this.stopped = false;
    const myGen = this.generation;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: "audio/mpeg" });
    const url = URL.createObjectURL(blob);
    let audio: HTMLAudioElement;
    try {
      audio = new Audio(url);
    } catch (err) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
      throw err;
    }
    this.htmlAudio = audio;
    this.playing = true;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (notifyEnded = true) => {
        if (settled) return;
        settled = true;
        try {
          audio.onended = null;
          audio.onerror = null;
        } catch {
          /* ignore hostile setters */
        }
        if (this.htmlAudio === audio) this.htmlAudio = null;
        if (this.htmlFinish === finish) this.htmlFinish = null;
        const allIdle = this.sources.length === 0 && !this.htmlAudio;
        if (allIdle) {
          this.playing = false;
        }
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* ignore */
        }
        if (notifyEnded && allIdle) this.safeNotifyEnded();
        resolve();
      };
      this.htmlFinish = finish;
      if (this.stopped || myGen !== this.generation) {
        finish(false);
        return;
      }
      try {
        audio.onended = () => finish(true);
        audio.onerror = () => finish(true);
        const result = audio.play();
        if (result && typeof (result as Promise<unknown>).catch === "function") {
          (result as Promise<unknown>).catch(() => finish(true));
        }
      } catch {
        finish(true);
      }
    });
  }

  stopHtmlAudio() {
    const audio = this.htmlAudio;
    const finish = this.htmlFinish;
    if (audio) {
      try {
        audio.onended = null;
        audio.onerror = null;
      } catch {
        /* ignore */
      }
      try {
        audio.pause();
      } catch {
        /* ignore */
      }
      try {
        audio.removeAttribute("src");
      } catch {
        /* ignore */
      }
      try {
        audio.load();
      } catch {
        /* ignore */
      }
      this.htmlAudio = null;
    }
    if (this.htmlFinish === finish) this.htmlFinish = null;
    // Always resolve a pending playMpeg await so Speaking can clear.
    finish?.(false);
    if (this.sources.length === 0 && !this.htmlAudio) {
      this.playing = false;
    }
  }

  /** Hard cut used for barge-in / mic stop / Speak cancel. */
  interrupt() {
    this.stop();
    this.stopHtmlAudio();
    this.playing = false;
  }

  /** Stop all playback and close the owned AudioContext to release browser audio resources. */
  dispose() {
    this.interrupt();
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && typeof ctx.close === "function") {
      try {
        const res = ctx.close();
        if (res && typeof (res as Promise<void>).catch === "function") {
          void (res as Promise<void>).catch(() => undefined);
        }
      } catch {
        /* ignore close races */
      }
    }
  }
}

export const sharedAudioOutput = new SharedAudioOutput();
