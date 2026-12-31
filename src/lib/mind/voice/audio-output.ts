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
  private pcmFinishes = new Map<AudioBufferSourceNode, () => void>();
  private stopped = false;
  private outputGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private outputVolume = 1;
  private pcmRate = 1;
  private readAloudRate: number | null = null;
  private nextChunkAt = 0;
  private generation = 0;
  private onEnded: (() => void) | null = null;
  private htmlAudio: HTMLAudioElement | null = null;
  private htmlFinish: (() => void) | null = null;
  private htmlStopFailed: (() => void) | null = null;
  private htmlUrl: string | null = null;
  private htmlShutdownUnconfirmed = false;
  private clockListeners = new Set<(clock: { playing: boolean; current: number; duration: number }) => void>();

  onClock(listener: (clock: { playing: boolean; current: number; duration: number }) => void): () => void {
    this.clockListeners.add(listener);
    listener(this.clock());
    return () => this.clockListeners.delete(listener);
  }

  private clock() {
    const audio = this.htmlAudio;
    const duration = audio && Number.isFinite(audio.duration) ? audio.duration : 0;
    return { playing: this.isPlaying, current: audio?.currentTime ?? 0, duration };
  }

  private emitClock() {
    const clock = this.clock();
    for (const listener of this.clockListeners) listener(clock);
  }

  getAnalyser(): AnalyserNode | null {
    return this.ctx && this.ctx.state !== "closed" ? this.analyser : null;
  }

  get isPlaying() {
    return this.sources.length > 0 || this.htmlAudio !== null;
  }

  get recordedAudioShutdownUnconfirmed() {
    return this.htmlShutdownUnconfirmed;
  }

  setEndedListener(listener: (() => void) | null) {
    this.onEnded = listener;
  }

  setPcmRate(rate: number) {
    if (Number.isFinite(rate)) this.pcmRate = Math.max(0.7, Math.min(1.5, rate));
  }

  /** A temporary playback choice, separate from the account-owned voice settings. */
  setReadAloudRate(rate: number | null, fallback = 1): boolean {
    if (rate !== null && (!Number.isFinite(rate) || rate < 0.75 || rate > 3)) return false;
    if (!Number.isFinite(fallback) || fallback < 0.75 || fallback > 3) return false;
    if (this.htmlAudio) {
      const audio = this.htmlAudio;
      let previous: number | undefined;
      try {
        previous = audio.playbackRate;
        const next = rate ?? fallback;
        audio.playbackRate = next;
        if (!Number.isFinite(audio.playbackRate) || Math.abs(audio.playbackRate - next) > 0.0001) throw new Error("Playback speed was not accepted");
      } catch {
        if (previous !== undefined && Number.isFinite(previous)) {
          try { audio.playbackRate = previous; } catch { /* Current playback speed remains unconfirmed. */ }
        }
        return false;
      }
    }
    this.readAloudRate = rate;
    return true;
  }

  clearReadAloudRate() { this.readAloudRate = null; }

  getReadAloudRate(fallback = 1): number {
    return this.readAloudRate ?? fallback;
  }

  setOutputVolume(level: number) {
    if (!Number.isFinite(level)) return;
    // Do not restore audible output while a detached player still needs cleanup.
    this.outputVolume = this.htmlShutdownUnconfirmed ? 0 : Math.max(0, Math.min(1, level));
    if (this.outputGain) this.outputGain.gain.value = this.outputVolume;
    if (this.htmlAudio) this.htmlAudio.volume = this.outputVolume;
  }

  private ensureCtx(sampleRate: number) {
    if (this.ctx && this.ctx.state !== "closed") return this.ctx;
    const Ctx = (globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
      ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) throw new Error("This browser has no audio output.");
    this.ctx = new Ctx({ sampleRate });
    this.outputGain = this.ctx.createGain();
    this.outputGain.gain.value = this.outputVolume;
    if (typeof this.ctx.createAnalyser === "function") {
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.8;
      this.outputGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    } else {
      this.analyser = null;
      this.outputGain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  /** Called from the Start conversation gesture so mobile browsers can unlock playback. */
  async preparePlayback() {
    const ctx = this.ensureCtx(24000);
    if (ctx.state !== "running") await ctx.resume();
  }

  /** Stop buffered PCM playback immediately. */
  stop() {
    this.stopped = true;
    this.generation++;
    this.nextChunkAt = 0;
    for (const source of this.sources) {
      const finish = this.pcmFinishes.get(source);
      try {
        source.stop();
      } catch {
        /* already stopped or unable to signal completion */
      } finally {
        try { source.disconnect(); } catch { /* already disconnected */ }
        finish?.();
        this.pcmFinishes.delete(source);
      }
    }
    this.sources = [];
    this.emitClock();
  }

  async playPcm16Base64(b64: string, format: PcmFormat = { sampleRate: 24000 }) {
    const bytes = decodeBase64(b64);
    return this.playPcm16(bytes, format);
  }

  async playPcm16(bytes: Uint8Array, format: PcmFormat = { sampleRate: 24000 }) {
    this.stopped = false;
    const sampleRate = format.sampleRate || 24000;
    const ctx = this.ensureCtx(sampleRate);
    const generation = this.generation;
    if (ctx.state === "suspended") await ctx.resume();
    if (generation !== this.generation) return;
    const aligned = bytes.byteOffset % 2 === 0 ? bytes : bytes.slice();
    const samples = new Int16Array(aligned.buffer, aligned.byteOffset, Math.floor(aligned.byteLength / 2));
    const buffer = ctx.createBuffer(1, samples.length, sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = this.pcmRate;
    source.connect(this.outputGain!);
    this.sources.push(source);
    await new Promise<void>((resolve, reject) => {
      this.pcmFinishes.set(source, resolve);
      const removeSource = () => {
        this.pcmFinishes.delete(source);
        this.sources = this.sources.filter((item) => item !== source);
        if (generation === this.generation && this.sources.length === 0) {
          this.emitClock();
        }
      };
      source.onended = () => {
        this.pcmFinishes.delete(source);
        this.sources = this.sources.filter((item) => item !== source);
        if (generation === this.generation && this.sources.length === 0) {
          if (!this.isPlaying) this.onEnded?.();
          this.emitClock();
        }
        resolve();
      };
      try {
        if (this.stopped) {
          removeSource();
          resolve();
          return;
        }
        const start = Math.max(this.nextChunkAt, ctx.currentTime);
        source.start(start);
        this.nextChunkAt = start + buffer.duration / this.pcmRate;
        this.emitClock();
      } catch (error) {
        source.onended = null;
        removeSource();
        reject(error instanceof Error ? error : new Error("Audio playback could not start."));
      }
    });
  }

  async playMpegBase64(b64: string, options?: { rate?: number; volume?: number }) {
    // Detached Audio elements are not found by document.querySelectorAll. Settle the
    // previous playback before replacing its references, so it cannot keep playing
    // or leave its awaiting caller pending indefinitely.
    if (!this.stopHtmlAudio()) throw new Error("Previous audio shutdown could not be confirmed. Check your device and retry stopping it before playing another reply.");
    this.stopped = false;
    if (typeof document !== "undefined") {
      document.querySelectorAll("audio").forEach((element) => {
        try {
          element.pause();
        } catch {
          /* another player already stopped */
        }
      });
    }
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    const bytes = decodeBase64(b64);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: "audio/mpeg" });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    if (options?.rate && Number.isFinite(options.rate)) {
      try {
        const requested = Math.min(3, Math.max(0.75, options.rate));
        audio.playbackRate = requested;
        if (!Number.isFinite(audio.playbackRate) || Math.abs(audio.playbackRate - requested) > 0.0001) throw new Error();
      } catch { URL.revokeObjectURL(url); throw new Error("This browser could not use that playback speed."); }
    }
    audio.volume = options?.volume != null && Number.isFinite(options.volume) ? Math.min(this.outputVolume, Math.max(0, options.volume)) : this.outputVolume;
    this.htmlAudio = audio;
    this.htmlUrl = url;
    this.emitClock();
    return await new Promise<"ended" | "interrupted">((resolve, reject) => {
      let settled = false;
      const finish = (outcome: "ended" | "interrupted") => {
        if (settled) return;
        settled = true;
        if (this.htmlAudio === audio) this.htmlAudio = null;
        this.htmlFinish = null;
        this.htmlStopFailed = null;
        if (this.htmlUrl === url) this.htmlUrl = null;
        URL.revokeObjectURL(url);
        if (outcome === "ended" && !this.isPlaying) this.onEnded?.();
        this.emitClock();
        resolve(outcome);
      };
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        if (this.htmlAudio === audio) this.htmlAudio = null;
        this.htmlFinish = null;
        this.htmlStopFailed = null;
        if (this.htmlUrl === url) this.htmlUrl = null;
        URL.revokeObjectURL(url);
        this.emitClock();
        reject(err);
      };
      this.htmlFinish = () => finish("interrupted");
      this.htmlStopFailed = () => {
        if (settled) return;
        settled = true;
        this.htmlFinish = null;
        this.htmlStopFailed = null;
        reject(new Error("Recorded audio shutdown could not be confirmed. Check your device audio and retry stopping it."));
      };
      if (this.stopped) {
        finish("interrupted");
        return;
      }
      audio.onended = () => finish("ended");
      audio.ontimeupdate = () => this.emitClock();
      audio.onerror = () => fail(new Error("The browser blocked playback."));
      let played: Promise<void>;
      try { played = audio.play(); }
      catch (err) { fail(err instanceof Error ? err : new Error("The browser blocked playback.")); return; }
      if (!played || typeof (played as Promise<void>).catch !== "function") {
        fail(new Error("The browser blocked playback."));
        return;
      }
      void (played as Promise<void>).catch((err) => fail(err instanceof Error ? err : new Error("The browser blocked playback.")));
    });
  }

  /** Request every cleanup step; retain the detached player if any step fails. */
  stopHtmlAudio(): boolean {
    const audio = this.htmlAudio;
    if (!audio) return true;
    const finish = this.htmlFinish;
    let failed = false;
    const attempt = (action: () => void) => {
      try { action(); } catch { failed = true; }
    };
    attempt(() => { audio.onended = null; });
    attempt(() => { audio.onerror = null; });
    attempt(() => { audio.ontimeupdate = null; });
    attempt(() => audio.pause());
    attempt(() => audio.removeAttribute("src"));
    attempt(() => audio.load());
    if (failed) {
      this.htmlShutdownUnconfirmed = true;
      this.outputVolume = 0;
      try { if (this.outputGain) this.outputGain.gain.value = 0; } catch { /* Silence cannot be confirmed. */ }
      try { audio.volume = 0; } catch { /* Silence cannot be confirmed. */ }
      this.htmlStopFailed?.();
      this.emitClock();
      return false;
    }
    this.htmlShutdownUnconfirmed = false;
    if (finish) finish();
    else {
      this.htmlAudio = null;
      if (this.htmlUrl) URL.revokeObjectURL(this.htmlUrl);
      this.htmlUrl = null;
      this.emitClock();
    }
    return true;
  }

  /** Hard cut used for barge-in / mic stop / Speak cancel. */
  interrupt(): boolean {
    this.stop();
    const stopped = this.stopHtmlAudio();
    this.emitClock();
    return stopped;
  }
}

export const sharedAudioOutput = new SharedAudioOutput();
