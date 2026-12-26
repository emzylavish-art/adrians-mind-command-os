import type { SharedAudioOutput } from "./audio-output.ts";

/** Cancel message-level Speak (TTS fetch + shared speaker + browser speechSynthesis). */
export function interruptMessageSpeak(input: {
  sharedAudio?: Pick<SharedAudioOutput, "interrupt"> | null;
  abortSpeak?: AbortController | null;
  speechSynthesis?: { cancel: () => void } | null;
}): void {
  if (!input || typeof input !== "object") return;
  try {
    const abortSpeak = input.abortSpeak;
    const abort = abortSpeak && typeof abortSpeak === "object" ? abortSpeak.abort : undefined;
    if (typeof abort === "function") {
      abort.call(abortSpeak);
    }
  } catch {
    /* ignore */
  }
  try {
    const speechSynthesis = input.speechSynthesis;
    const cancel =
      speechSynthesis && typeof speechSynthesis === "object" ? speechSynthesis.cancel : undefined;
    if (typeof cancel === "function") {
      cancel.call(speechSynthesis);
    }
  } catch {
    /* ignore */
  }
  try {
    const sharedAudio = input.sharedAudio;
    const interrupt =
      sharedAudio && typeof sharedAudio === "object" ? sharedAudio.interrupt : undefined;
    if (typeof interrupt === "function") {
      interrupt.call(sharedAudio);
    }
  } catch {
    /* ignore */
  }
}

export function shouldIgnoreSpeakResult(generation: number, activeGeneration: number, aborted: boolean): boolean {
  if (aborted !== false) return true;
  if (!Number.isSafeInteger(generation) || !Number.isSafeInteger(activeGeneration)) return true;
  if (generation < 0 || activeGeneration < 0) return true;
  return generation !== activeGeneration;
}
