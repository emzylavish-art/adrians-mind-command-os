/**
 * Output volume / mute for live voice via GainNode.
 * Does not edit SharedAudioOutput; plays live deltas on a local graph and still
 * calls sharedAudioOutput.interrupt() so barge-in cuts message Speak too.
 */

import { sharedAudioOutput } from "../voice/audio-output.ts";
import { REALTIME_SAMPLE_RATE } from "../voice/realtime-session.ts";

export const SPEAKER_VOLUME_KEY = "amcos.voice.output.volume.v1";
export const MAX_STORED_VOLUME_CHARS = 32;
export const MAX_SPEAKER_SAMPLE_RATE = 384_000;
export const MAX_SPEAKER_BASE64_CHARS = 1_398_104; // ~1 MiB decoded PCM16
export const MAX_QUEUED_SPEAKER_SOURCES = 256;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function safeReadProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (obj === null || (typeof obj !== "object" && typeof obj !== "function")) return undefined;
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return undefined;
  }
}

function safeClearSourceOnEnded(source: AudioBufferSourceNode): void {
  try {
    source.onended = null;
  } catch {
    /* ignore hostile/closed source */
  }
}

function safeStopSource(source: AudioBufferSourceNode): void {
  try {
    const stopFn = safeReadProp<() => void>(source, "stop");
    if (typeof stopFn === "function") stopFn.call(source);
  } catch {
    /* ignore */
  }
}

function safeDisconnectNode(node: { disconnect?: () => void } | null | undefined): void {
  try {
    const disconnectFn = safeReadProp<() => void>(node, "disconnect");
    if (typeof disconnectFn === "function") disconnectFn.call(node);
  } catch {
    /* ignore */
  }
}

function clampVolume(value: number): number {
  const clamped = Math.max(0, Math.min(1, typeof value === "number" && Number.isFinite(value) ? value : 1));
  return clamped === 0 ? 0 : clamped;
}

function safeContextState(ctx: AudioContext | null): AudioContextState | "closed" {
  if (!ctx) return "closed";
  try {
    return ctx.state;
  } catch {
    return "closed";
  }
}

function safeCloseContext(ctx: AudioContext | null): void {
  if (!ctx) return;
  try {
    if (safeContextState(ctx) === "closed") return;
    const closeFn = safeReadProp<() => unknown>(ctx, "close");
    if (typeof closeFn === "function") {
      void Promise.resolve(closeFn.call(ctx)).catch(() => undefined);
    }
  } catch {
    /* ignore hostile/closed AudioContext */
  }
}

export function readStoredVolume(storage?: Pick<Storage, "getItem"> | null): number {
  try {
    const getItem = safeReadProp<Storage["getItem"]>(storage, "getItem");
    if (!storage || typeof getItem !== "function") return 1;
    const raw = getItem.call(storage, SPEAKER_VOLUME_KEY);
    if (typeof raw !== "string" || raw.length > MAX_STORED_VOLUME_CHARS || raw.trim() === "") return 1;
    const n = Number(raw);
    if (!Number.isFinite(n)) return 1;
    return clampVolume(n);
  } catch {
    return 1;
  }
}

export function writeStoredVolume(volume: number, storage?: Pick<Storage, "setItem"> | null): number {
  const v = clampVolume(volume);
  try {
    const setItem = safeReadProp<Storage["setItem"]>(storage, "setItem");
    if (storage && typeof setItem === "function") {
      setItem.call(storage, SPEAKER_VOLUME_KEY, String(v));
    }
  } catch {
    /* private mode */
  }
  return v;
}

function decodeBase64(b64: string): Uint8Array | null {
  if (typeof b64 !== "string") return null;
  const cleaned = b64.replace(/\s+/g, "");
  if (!cleaned || cleaned.length % 4 === 1 || !BASE64_RE.test(cleaned)) {
    return null;
  }
  try {
    if (typeof atob === "function") {
      const bin = atob(cleaned);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return Uint8Array.from(Buffer.from(cleaned, "base64"));
  } catch {
    return null;
  }
}

export class LiveSpeakerGain {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private sources: AudioBufferSourceNode[] = [];
  private pendingResolvers: Set<() => void> = new Set();
  private volume = 1;
  private muted = false;
  private playing = false;
  private playGen = 0;
  private nextStartTime = 0;

  constructor(initialVolume = 1) {
    this.volume = clampVolume(initialVolume);
  }

  get isPlaying() {
    return this.playing;
  }

  get isMuted() {
    return this.muted;
  }

  get volumeLevel() {
    return this.volume;
  }

  private clearDeadContextState() {
    this.playGen++;
    this.nextStartTime = 0;
    this.playing = false;
    const oldGain = this.gain;
    this.gain = null;
    this.ctx = null;
    safeDisconnectNode(oldGain);
    const staleSources = this.sources;
    this.sources = [];
    for (const source of staleSources) {
      safeClearSourceOnEnded(source);
      safeStopSource(source);
      safeDisconnectNode(source);
    }
    const staleResolvers = [...this.pendingResolvers];
    this.pendingResolvers.clear();
    for (const resolve of staleResolvers) {
      try {
        resolve();
      } catch {
        /* ignore */
      }
    }
  }

  private ensure() {
    let ctxOpen = false;
    if (this.ctx && this.gain) {
      try {
        ctxOpen = this.ctx.state !== "closed";
      } catch {
        ctxOpen = false;
      }
    }
    if (ctxOpen && this.ctx && this.gain) return { ctx: this.ctx, gain: this.gain };
    if (
      this.ctx ||
      this.gain ||
      this.sources.length > 0 ||
      this.pendingResolvers.size > 0 ||
      this.nextStartTime !== 0
    ) {
      this.clearDeadContextState();
    }
    const Ctx =
      (globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext ??
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) throw new Error("This browser has no audio output.");
    const ctx = new Ctx({ sampleRate: REALTIME_SAMPLE_RATE });
    try {
      const gain = ctx.createGain();
      gain.gain.value = this.muted ? 0 : this.volume;
      gain.connect(ctx.destination);
      this.ctx = ctx;
      this.gain = gain;
      return { ctx, gain };
    } catch (err) {
      safeCloseContext(ctx);
      throw err;
    }
  }

  setMuted(next: boolean) {
    const muted = next === true;
    this.muted = muted;
    if (this.gain) {
      try {
        this.gain.gain.value = muted ? 0 : this.volume;
      } catch {
        /* ignore closed/hostile GainNode */
      }
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  setVolume(next: number, storage?: Pick<Storage, "setItem"> | null) {
    this.volume = writeStoredVolume(next, storage);
    if (this.gain && !this.muted) {
      try {
        this.gain.gain.value = this.volume;
      } catch {
        /* ignore closed/hostile GainNode */
      }
    }
    return this.volume;
  }

  interrupt() {
    this.playGen++;
    this.nextStartTime = 0;
    this.playing = false;
    const activeSources = this.sources;
    this.sources = [];
    for (const source of activeSources) {
      safeClearSourceOnEnded(source);
      safeStopSource(source);
      safeDisconnectNode(source);
    }
    const resolvers = [...this.pendingResolvers];
    this.pendingResolvers.clear();
    for (const resolve of resolvers) {
      try {
        resolve();
      } catch {
        /* ignore */
      }
    }
    try {
      sharedAudioOutput.interrupt();
    } catch {
      /* ignore */
    }
  }

  async playPcm16Base64(b64: string, sampleRate: number = REALTIME_SAMPLE_RATE) {
    if (typeof b64 !== "string" || !b64 || b64.length > MAX_SPEAKER_BASE64_CHARS) return;
    const bytes = decodeBase64(b64);
    if (!bytes || bytes.byteLength < 2) return;
    const { ctx, gain } = this.ensure();
    const myGen = this.playGen;
    if (safeContextState(ctx) === "suspended") {
      try {
        await ctx.resume();
      } catch {
        /* ignore */
      }
    }
    // Barge-in interrupt() or dispose() occurred while waiting for AudioContext.resume().
    if (this.playGen !== myGen || this.ctx !== ctx) return;
    if (safeContextState(ctx) === "closed") {
      this.clearDeadContextState();
      return;
    }
    if (this.sources.length >= MAX_QUEUED_SPEAKER_SOURCES) return;

    const aligned = bytes.byteOffset % 2 === 0 ? bytes : bytes.slice();
    const samples = new Int16Array(aligned.buffer, aligned.byteOffset, Math.floor(aligned.byteLength / 2));
    if (!samples.length) return;
    const rate =
      Number.isFinite(sampleRate) && sampleRate >= 8_000 && sampleRate <= MAX_SPEAKER_SAMPLE_RATE
        ? sampleRate
        : REALTIME_SAMPLE_RATE;
    const buffer = ctx.createBuffer(1, samples.length, rate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i]! / 32768;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);
    this.sources.push(source);
    this.playing = true;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        this.pendingResolvers.delete(finish);
        safeClearSourceOnEnded(source);
        const idx = this.sources.indexOf(source);
        if (idx !== -1) {
          this.sources.splice(idx, 1);
          safeDisconnectNode(source);
        }
        if (this.sources.length === 0) {
          this.nextStartTime = 0;
          this.playing = false;
        }
        resolve();
      };
      this.pendingResolvers.add(finish);
      if (this.playGen !== myGen) {
        finish();
        return;
      }
      let prevNextStartTime: number | null = null;
      try {
        source.onended = finish;
        const now = safeReadProp<unknown>(ctx, "currentTime");
        if (typeof now === "number" && Number.isFinite(now)) {
          const startAt = Math.max(0, now, this.nextStartTime);
          const rawDur = safeReadProp<unknown>(buffer, "duration");
          const duration =
            typeof rawDur === "number" && Number.isFinite(rawDur) && rawDur >= 0
              ? rawDur
              : samples.length / rate;
          prevNextStartTime = this.nextStartTime;
          this.nextStartTime = startAt + duration;
          source.start(startAt);
        } else {
          source.start();
        }
      } catch {
        if (prevNextStartTime !== null && this.playGen === myGen && this.ctx === ctx && !settled) {
          this.nextStartTime = prevNextStartTime;
        }
        finish();
      }
    });
  }

  dispose() {
    this.interrupt();
    const gain = this.gain;
    const ctx = this.ctx;
    this.gain = null;
    this.ctx = null;
    safeDisconnectNode(gain);
    safeCloseContext(ctx);
  }
}
