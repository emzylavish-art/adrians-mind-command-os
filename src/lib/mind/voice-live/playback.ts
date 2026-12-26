/**
 * Gapless live playback via LiveSpeakerGain (GainNode mute/volume).
 * Barge-in also interrupts SharedAudioOutput so message Speak shares cutoff.
 */

import { LiveSpeakerGain, readStoredVolume } from "./speaker-gain.ts";

/** Upper bound on base64 PCM16 audio delta accepted by LivePlayback (~1 MiB decoded). */
export const MAX_PLAYBACK_DELTA_BASE64_CHARS = 1_398_104;

export type LivePlayback = {
  playDeltaBase64: (b64: string, sampleRate?: number) => Promise<void>;
  interrupt: () => void;
  get isPlaying(): boolean;
  reset: () => void;
  dispose?: () => void;
  speaker: LiveSpeakerGain;
};

function safeReadProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (obj === null || (typeof obj !== "object" && typeof obj !== "function")) return undefined;
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return undefined;
  }
}

function freezeResult<T extends object>(value: T): T {
  return Object.freeze(value);
}

function getSafeLocalStorage(): Pick<Storage, "getItem"> | null {
  try {
    const storage = safeReadProp<Storage>(globalThis, "localStorage");
    if (!storage || typeof storage !== "object" || Array.isArray(storage)) return null;
    const getItem = safeReadProp<Storage["getItem"]>(storage, "getItem");
    if (typeof getItem !== "function") return null;
    return storage;
  } catch {
    /* Sandboxed iframes / strict privacy browsers can throw SecurityError on getter access */
    return null;
  }
}

export function createLivePlayback(speaker?: LiveSpeakerGain): LivePlayback {
  const validSpeaker =
    speaker && typeof speaker === "object" && !Array.isArray(speaker) ? speaker : undefined;
  const sp = validSpeaker ?? new LiveSpeakerGain(readStoredVolume(getSafeLocalStorage()));
  let disposed = false;
  return freezeResult({
    speaker: sp,
    async playDeltaBase64(b64: string, sampleRate?: number) {
      if (
        disposed ||
        typeof b64 !== "string" ||
        b64.length > MAX_PLAYBACK_DELTA_BASE64_CHARS ||
        !b64.trim()
      ) {
        return;
      }
      const safeRate =
        typeof sampleRate === "number" && Number.isFinite(sampleRate) && sampleRate > 0
          ? sampleRate
          : undefined;
      const playFn = safeReadProp<LiveSpeakerGain["playPcm16Base64"]>(sp, "playPcm16Base64");
      if (typeof playFn !== "function") return;
      try {
        await playFn.call(sp, b64, safeRate);
      } catch {
        /* isolate hostile speaker.playPcm16Base64() */
      }
    },
    interrupt() {
      if (disposed) return;
      try {
        const interruptFn = safeReadProp<LiveSpeakerGain["interrupt"]>(sp, "interrupt");
        if (typeof interruptFn === "function") interruptFn.call(sp);
      } catch {
        /* isolate hostile speaker.interrupt() */
      }
    },
    get isPlaying() {
      if (disposed) return false;
      try {
        return Boolean(safeReadProp<boolean>(sp, "isPlaying"));
      } catch {
        return false;
      }
    },
    reset() {
      if (disposed) return;
      try {
        const interruptFn = safeReadProp<LiveSpeakerGain["interrupt"]>(sp, "interrupt");
        if (typeof interruptFn === "function") interruptFn.call(sp);
      } catch {
        /* isolate hostile speaker.interrupt() */
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        const disposeFn = safeReadProp<LiveSpeakerGain["dispose"]>(sp, "dispose");
        if (typeof disposeFn === "function") disposeFn.call(sp);
      } catch {
        /* isolate hostile speaker.dispose() */
      }
    },
  });
}
