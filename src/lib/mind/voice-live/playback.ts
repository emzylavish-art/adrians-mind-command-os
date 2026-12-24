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
    return typeof localStorage === "undefined" ? null : localStorage;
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
      await sp.playPcm16Base64(b64, sampleRate);
    },
    interrupt() {
      sp.interrupt();
    },
    get isPlaying() {
      return sp.isPlaying;
    },
    reset() {
      sp.interrupt();
    },
    dispose() {
      sp.dispose();
    },
  };
}
