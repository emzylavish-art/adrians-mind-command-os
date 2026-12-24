import type { SharedAudioOutput } from "./audio-output.ts";
import { createSpeakTurn } from "./one-audio.ts";

export const speakTurn = createSpeakTurn();
let otherSpeechStopUnconfirmed = false;
let synthesisStopUnconfirmed = false;

/** A stop request is not proof of physical silence, even when no exception is raised. */
export function isMessageSpeechStopUnconfirmed(): boolean {
  return otherSpeechStopUnconfirmed || synthesisStopUnconfirmed;
}

/** Keep cancellation failures visible until a later cancellation request succeeds. */
export function cancelBrowserSpeech(synthesis?: { cancel: () => void } | null): boolean {
  if (!synthesis) return !synthesisStopUnconfirmed;
  try {
    synthesis.cancel();
    synthesisStopUnconfirmed = false;
    return true;
  } catch {
    synthesisStopUnconfirmed = true;
    return false;
  }
}

/** Cancel message-level Speak (TTS fetch + shared speaker + browser speechSynthesis). */
export function interruptMessageSpeak(input: {
  sharedAudio: SharedAudioOutput;
  abortSpeak?: AbortController | null;
  speechSynthesis?: { cancel: () => void } | null;
}): boolean {
  let failed = false;
  try { input.abortSpeak?.abort(); } catch { failed = true; }
  const synthesisStopped = cancelBrowserSpeech(input.speechSynthesis);
  try { if (input.sharedAudio.interrupt() === false) failed = true; } catch { failed = true; }
  try { speakTurn.interrupt(); } catch { failed = true; }
  otherSpeechStopUnconfirmed = failed;
  return !failed && synthesisStopped;
}

export function shouldIgnoreSpeakResult(generation: number, activeGeneration: number, aborted: boolean): boolean {
  return aborted || generation !== activeGeneration;
}
