/** Always-on mic capture → pcm16 @ session rate, with mute (stop appending, keep tracks). */

import { rmsFromFloatSamples } from "../voice/level.ts";

export type MicStreamHandlers = {
  onPcm16?: (pcm: ArrayBuffer) => void;
  onLevel?: (level: number) => void;
  onError?: (err: unknown) => void;
};

export type MicStreamOptions = {
  sampleRate?: number;
  getUserMediaImpl?: typeof navigator.mediaDevices.getUserMedia;
};

function floatTo16BitPCM(input: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(input.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < input.length; i++) {
    const raw = input[i]!;
    const s = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
}

export const MAX_MIC_SAMPLE_RATE = 384_000;
export const MAX_MEDIA_TRACKS = 64;
export const MAX_MIC_FRAME_SAMPLES = 262_144;
export const MAX_MIC_PCM_BYTES = 1_048_576;
const MAX_DOWNSAMPLE_OUTPUT_SAMPLES = MAX_MIC_FRAME_SAMPLES;

function safeReadProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (obj === null || (typeof obj !== "object" && typeof obj !== "function")) return undefined;
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return undefined;
  }
}

function normalizeMicSampleRate(rate: unknown, fallback = 24_000): number {
  return typeof rate === "number" && Number.isFinite(rate) && rate > 0 && rate <= MAX_MIC_SAMPLE_RATE
    ? rate
    : fallback;
}

function downsample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (input.length === 0) return new Float32Array(0);
  if (
    !Number.isFinite(fromRate) ||
    fromRate <= 0 ||
    !Number.isFinite(toRate) ||
    toRate <= 0 ||
    toRate > MAX_MIC_SAMPLE_RATE
  ) {
    return input;
  }
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  if (!Number.isFinite(ratio) || ratio <= 0) return input;
  const rawOutLen = Math.floor(input.length / ratio);
  if (!Number.isFinite(rawOutLen) || rawOutLen <= 0) return input;
  const outLen = Math.min(MAX_DOWNSAMPLE_OUTPUT_SAMPLES, Math.max(1, rawOutLen));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const idx = Math.floor(i * ratio);
    out[i] = input[idx] ?? 0;
  }
  return out;
}

function safeGetDefaultGetUserMedia(): typeof navigator.mediaDevices.getUserMedia | undefined {
  try {
    const nav = safeReadProp<Navigator>(globalThis, "navigator");
    const mediaDevices = safeReadProp<MediaDevices>(nav, "mediaDevices");
    const gum = safeReadProp<typeof navigator.mediaDevices.getUserMedia>(mediaDevices, "getUserMedia");
    if (!mediaDevices || typeof gum !== "function") return undefined;
    return gum.bind(mediaDevices);
  } catch {
    return undefined;
  }
}

function safeAudioContextState(ctx: AudioContext | null | undefined): AudioContextState | "unknown" {
  if (!ctx) return "closed";
  try {
    return ctx.state;
  } catch {
    return "unknown";
  }
}

function extractMediaTracks(media: MediaStream | null | undefined): MediaStreamTrack[] {
  if (!media || typeof media !== "object" || Array.isArray(media)) return [];
  try {
    const getTracks = safeReadProp<() => Iterable<MediaStreamTrack>>(media, "getTracks");
    if (typeof getTracks !== "function") return [];
    const raw = getTracks.call(media);
    if (!raw || typeof (raw as Iterable<MediaStreamTrack>)[Symbol.iterator] !== "function") return [];
    const out: MediaStreamTrack[] = [];
    for (const track of raw) {
      out.push(track);
      if (out.length >= MAX_MEDIA_TRACKS) break;
    }
    return out;
  } catch {
    return [];
  }
}

function isTrackEnded(track: MediaStreamTrack | null | undefined): boolean {
  if (!track) return false;
  try {
    return track.readyState === "ended";
  } catch {
    return false;
  }
}

function safeCloseAudioContext(ctx: AudioContext | null | undefined): void {
  if (!ctx) return;
  try {
    if (safeAudioContextState(ctx) === "closed") return;
    const closeFn = safeReadProp<() => unknown>(ctx, "close");
    if (typeof closeFn !== "function") return;
    const res = closeFn.call(ctx);
    const catchFn = safeReadProp<(fn: () => void) => unknown>(res, "catch");
    if (typeof catchFn === "function") {
      void catchFn.call(res, () => undefined);
    }
  } catch {
    /* ignore */
  }
}

function stopMediaTracks(media: MediaStream | null | undefined) {
  const tracks = extractMediaTracks(media);
  for (const track of tracks) {
    try {
      const stopFn = safeReadProp<() => void>(track, "stop");
      if (typeof stopFn === "function") stopFn.call(track);
    } catch {
      /* ignore */
    }
  }
}

export class LiveMicStream {
  private media: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private trackCleanups: Array<() => void> = [];
  private muted = false;
  private running = false;
  private runGen = 0;
  private startPromise: Promise<void> | null = null;
  private handlers: MicStreamHandlers;
  private sampleRate: number;
  private getUserMediaImpl?: typeof navigator.mediaDevices.getUserMedia;
  /** Bound rolling PCM append bytes to avoid unbounded growth (30-min sessions). */
  private appendedBytes = 0;
  static readonly MAX_APPENDED_BYTES_HINT = 24_000 * 2 * 60; // ~1 min of pcm16 — reset counter only

  constructor(handlers: MicStreamHandlers = {}, options: MicStreamOptions = {}) {
    this.handlers = handlers && typeof handlers === "object" && !Array.isArray(handlers) ? handlers : {};
    const safeOptions = options && typeof options === "object" && !Array.isArray(options) ? options : {};
    const rawRate = safeReadProp<unknown>(safeOptions, "sampleRate");
    const rawGum = safeReadProp<typeof navigator.mediaDevices.getUserMedia>(safeOptions, "getUserMediaImpl");
    this.sampleRate = normalizeMicSampleRate(rawRate, 24_000);
    this.getUserMediaImpl = typeof rawGum === "function" ? rawGum : undefined;
  }

  get isRunning() {
    return this.running;
  }

  get isMuted() {
    return this.muted;
  }

  get targetSampleRate() {
    return this.sampleRate;
  }

  setMuted(next: boolean) {
    this.muted = Boolean(next);
  }

  /** Update downsampling target rate in-place without restarting getUserMedia. */
  setSampleRate(nextRate: number) {
    if (Number.isFinite(nextRate) && nextRate > 0 && nextRate <= MAX_MIC_SAMPLE_RATE) {
      this.sampleRate = nextRate;
    }
  }

  start(): Promise<void> {
    if (this.running) return Promise.resolve();
    if (this.startPromise) return this.startPromise;
    const myGen = ++this.runGen;
    const pending = this.startInternal(myGen).finally(() => {
      if (this.startPromise === pending) {
        this.startPromise = null;
      }
    });
    this.startPromise = pending;
    return pending;
  }

  private async startInternal(myGen: number): Promise<void> {
    const gum = this.getUserMediaImpl ?? safeGetDefaultGetUserMedia();
    if (!gum) {
      const err = Object.assign(new Error("No microphone API in this environment."), { name: "NotFoundError" });
      if (this.runGen === myGen) {
        try {
          this.handlers.onError?.(err);
        } catch {
          /* ignore */
        }
      }
      throw err;
    }
    let media: MediaStream;
    try {
      media = await gum({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      if (this.runGen === myGen) {
        try {
          this.handlers.onError?.(err);
        } catch {
          /* ignore */
        }
      }
      throw err;
    }

    // Cancelled via stop() while getUserMedia was pending — release tracks immediately.
    if (this.runGen !== myGen) {
      stopMediaTracks(media);
      return;
    }

    let ctx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let processor: ScriptProcessorNode | null = null;
    let silent: GainNode | null = null;
    const trackCleanups: Array<() => void> = [];

    try {
      if (!media || typeof media !== "object" || Array.isArray(media)) {
        throw Object.assign(new Error("Microphone stream unavailable."), { name: "NotReadableError" });
      }
      const tracks = extractMediaTracks(media);
      if (tracks.length > 0 && tracks.every((t) => isTrackEnded(t))) {
        throw Object.assign(new Error("Microphone track already ended."), { name: "NotReadableError" });
      }

      const Ctx =
        safeReadProp<typeof AudioContext>(globalThis, "AudioContext") ??
        safeReadProp<typeof AudioContext>(globalThis, "webkitAudioContext");
      if (typeof Ctx !== "function") throw new Error("This browser has no AudioContext.");
      ctx = new Ctx();
      if (safeAudioContextState(ctx) === "suspended") {
        try {
          await ctx.resume();
        } catch {
          /* ignore */
        }
      }

      // Cancelled via stop() while AudioContext.resume() was pending.
      if (this.runGen !== myGen) {
        stopMediaTracks(media);
        safeCloseAudioContext(ctx);
        return;
      }

      if (safeAudioContextState(ctx) === "closed") {
        throw Object.assign(new Error("AudioContext closed before microphone capture started."), {
          name: "InvalidStateError",
        });
      }

      if (tracks.length > 0 && tracks.every((t) => isTrackEnded(t))) {
        throw Object.assign(new Error("Microphone track ended before capture started."), { name: "NotReadableError" });
      }

      source = ctx.createMediaStreamSource(media);
      // ScriptProcessor fallback (AudioWorklet needs a separate module URL).
      processor = ctx.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (ev) => {
        if (!this.running || this.runGen !== myGen) return;
        let input: Float32Array;
        try {
          const ch = ev?.inputBuffer?.getChannelData?.(0);
          if (!ch || ch.length === 0) return;
          input = ch.length > MAX_MIC_FRAME_SAMPLES ? ch.subarray(0, MAX_MIC_FRAME_SAMPLES) : ch;
        } catch {
          return;
        }
        const level = rmsFromFloatSamples(input);
        try {
          this.handlers.onLevel?.(level);
        } catch {
          /* ignore */
        }
        if (!this.running || this.runGen !== myGen || this.muted) return;
        let fromRate = this.sampleRate;
        try {
          const rawRate = this.audioCtx?.sampleRate;
          if (
            typeof rawRate === "number" &&
            Number.isFinite(rawRate) &&
            rawRate > 0 &&
            rawRate <= MAX_MIC_SAMPLE_RATE
          ) {
            fromRate = rawRate;
          }
        } catch {
          fromRate = this.sampleRate;
        }
        const down = downsample(input, fromRate, this.sampleRate);
        if (down.length === 0) return;
        const pcm = floatTo16BitPCM(down);
        this.appendedBytes += pcm.byteLength;
        // Cap accounting so a 30-minute session does not grow counters unboundedly in tests/metrics.
        if (this.appendedBytes > LiveMicStream.MAX_APPENDED_BYTES_HINT * 30) this.appendedBytes = 0;
        try {
          this.handlers.onPcm16?.(pcm);
        } catch {
          /* ignore */
        }
      };
      source.connect(processor);
      // Keep processor alive without audible feedback loop.
      silent = ctx.createGain();
      silent.gain.value = 0;
      processor.connect(silent);
      silent.connect(ctx.destination);

      const onTrackEnded = () => {
        if (this.runGen !== myGen || !this.running) return;
        this.stop();
        // If onLevel(0) inside stop() re-entrantly restarted the mic, do not emit stale error.
        if (this.runGen !== myGen + 1) return;
        try {
          this.handlers.onError?.(
            Object.assign(new Error("Microphone track ended unexpectedly."), { name: "NotReadableError" }),
          );
        } catch {
          /* ignore */
        }
      };
      for (const track of tracks) {
        const addListener = safeReadProp<(type: string, fn: () => void) => void>(track, "addEventListener");
        if (track && typeof addListener === "function") {
          addListener.call(track, "ended", onTrackEnded);
          trackCleanups.push(() => {
            try {
              const removeListener = safeReadProp<(type: string, fn: () => void) => void>(
                track,
                "removeEventListener",
              );
              if (typeof removeListener === "function") removeListener.call(track, "ended", onTrackEnded);
            } catch {
              /* ignore */
            }
          });
        }
      }

      this.media = media;
      this.audioCtx = ctx;
      this.source = source;
      this.processor = processor;
      this.silentGain = silent;
      this.trackCleanups = trackCleanups;
      this.running = true;
    } catch (err) {
      for (const cleanup of trackCleanups) {
        try {
          cleanup();
        } catch {
          /* ignore */
        }
      }
      if (processor) {
        try {
          processor.onaudioprocess = null;
        } catch {
          /* ignore */
        }
        try {
          processor.disconnect();
        } catch {
          /* ignore */
        }
      }
      if (source) {
        try {
          source.disconnect();
        } catch {
          /* ignore */
        }
      }
      if (silent) {
        try {
          silent.disconnect();
        } catch {
          /* ignore */
        }
      }
      stopMediaTracks(media);
      safeCloseAudioContext(ctx);
      if (this.runGen === myGen) {
        try {
          this.handlers.onError?.(err);
        } catch {
          /* ignore */
        }
      }
      throw err;
    }
  }

  stop() {
    this.runGen++;
    this.startPromise = null;
    this.running = false;
    this.muted = false;
    this.appendedBytes = 0;
    const cleanups = this.trackCleanups;
    this.trackCleanups = [];
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch {
        /* ignore */
      }
    }

    if (this.processor) {
      const proc = this.processor;
      this.processor = null;
      try {
        proc.onaudioprocess = null;
      } catch {
        /* ignore */
      }
      try {
        proc.disconnect();
      } catch {
        /* ignore */
      }
    }
    if (this.source) {
      try {
        this.source.disconnect();
      } catch {
        /* ignore */
      }
      this.source = null;
    }
    if (this.silentGain) {
      try {
        this.silentGain.disconnect();
      } catch {
        /* ignore */
      }
      this.silentGain = null;
    }
    stopMediaTracks(this.media);
    this.media = null;
    const ctx = this.audioCtx;
    this.audioCtx = null;
    safeCloseAudioContext(ctx);
    try {
      this.handlers.onLevel?.(0);
    } catch {
      /* ignore */
    }
  }
}

export function bufferToBase64(buffer: ArrayBuffer): string {
  let bytes: Uint8Array;
  try {
    if (buffer instanceof ArrayBuffer) {
      bytes = new Uint8Array(buffer);
    } else if (ArrayBuffer.isView(buffer)) {
      bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    } else {
      return "";
    }
  } catch {
    return "";
  }
  if (bytes.length === 0 || bytes.byteLength > MAX_MIC_PCM_BYTES) return "";
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  try {
    const encodeBase64 = safeReadProp<(data: string) => string>(globalThis, "btoa");
    if (typeof encodeBase64 !== "function") return "";
    return encodeBase64(binary);
  } catch {
    return "";
  }
}
