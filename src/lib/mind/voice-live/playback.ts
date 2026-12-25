/**
 * Gapless live playback via LiveSpeakerGain (GainNode mute/volume).
 * Barge-in also interrupts SharedAudioOutput so message Speak shares cutoff.
 */

import { LiveSpeakerGain, readStoredVolume } from "./speaker-gain.ts";

export type LivePlayback = {
  playDeltaBase64: (b64: string, sampleRate?: number) => Promise<void>;
  interrupt: () => void;
  get isPlaying(): boolean;
  reset: () => void;
  dispose?: () => void;
  speaker: LiveSpeakerGain;
};

function getSafeLocalStorage(): Pick<Storage, "getItem"> | null {
  try {
    if (typeof localStorage === "undefined" || !localStorage || typeof localStorage.getItem !== "function") {
      return null;
    }
    return localStorage;
  } catch {
    /* Sandboxed iframes / strict privacy browsers can throw SecurityError on getter access */
    return null;
  }
}

export function createLivePlayback(speaker?: LiveSpeakerGain): LivePlayback {
  const sp = speaker ?? new LiveSpeakerGain(readStoredVolume(getSafeLocalStorage()));
  return {
    speaker: sp,
    async playDeltaBase64(b64: string, sampleRate?: number) {
      if (typeof b64 !== "string" || !b64.trim()) return;
      const safeRate =
        typeof sampleRate === "number" && Number.isFinite(sampleRate) && sampleRate > 0
          ? sampleRate
          : undefined;
      await sp.playPcm16Base64(b64, safeRate);
    },
    interrupt() {
      sp.interrupt();
    },
    get isPlaying() {
      return Boolean(sp.isPlaying);
    },
    reset() {
      sp.interrupt();
    },
    dispose() {
      sp.dispose();
    },
  };
}
