import type { SharedAudioOutput } from "./audio-output.ts";

/** Cancel message-level Speak (TTS fetch + shared speaker + browser speechSynthesis). */
export function interruptMessageSpeak(input: {
  sharedAudio?: Pick<SharedAudioOutput, "interrupt"> | null;
  abortSpeak?: AbortController | null;
  speechSynthesis?: { cancel: () => void } | null;
}): void {
  if (!input || typeof input !== "object") return;
  try {
    if (typeof input.abortSpeak?.abort === "function") {
      input.abortSpeak.abort();
    }
  } catch {
    /* ignore */
  }
  try {
    if (typeof input.speechSynthesis?.cancel === "function") {
      input.speechSynthesis.cancel();
    }
  } catch {
    /* ignore */
  }
  try {
    if (typeof input.sharedAudio?.interrupt === "function") {
      input.sharedAudio.interrupt();
    }
  } catch {
    /* ignore */
  }
}

export function shouldIgnoreSpeakResult(generation: number, activeGeneration: number, aborted: boolean): boolean {
  if (aborted) return true;
  if (!Number.isFinite(generation) || !Number.isFinite(activeGeneration)) return true;
  if (generation < 0 || activeGeneration < 0) return true;
  return generation !== activeGeneration;
}
