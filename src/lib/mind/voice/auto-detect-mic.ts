/**
 * Pure helpers for universal auto-detecting microphone input across desktop and mobile.
 * Handles Android Chrome SpeechRecognition final-segment deduplication, premature mobile
 * `onend` restarts, safe spacing when appending to active inputs, and clear error copy.
 */

export type SpeechResultRow = {
  isFinal?: boolean;
  0?: { transcript?: string };
} | undefined;

export type SpeechResultListLike = ArrayLike<SpeechResultRow>;

export interface MergedSpeechOutput {
  finalText: string;
  interimText: string;
  combined: string;
}

/**
 * Merges a Web Speech API `event.results` list while deduplicating overlapping final
 * chunks emitted by Android Chrome when `continuous = true` and `interimResults = true`.
 */
export function mergeSpeechResults(results: SpeechResultListLike): MergedSpeechOutput {
  const finalParts: string[] = [];
  const interimParts: string[] = [];
  const len = results?.length ?? 0;

  for (let i = 0; i < len; i++) {
    const row = results[i];
    const raw = (row?.[0]?.transcript ?? "").replace(/\s+/g, " ").trim();
    if (!raw) continue;
    if (row?.isFinal) {
      const prev = finalParts[finalParts.length - 1];
      if (!prev) {
        finalParts.push(raw);
        continue;
      }
      const prevLower = prev.toLowerCase();
      const rawLower = raw.toLowerCase();
      // Android Chrome sometimes repeats the previous final phrase verbatim or as a prefix.
      if (rawLower === prevLower || prevLower.endsWith(rawLower)) continue;
      if (rawLower.startsWith(prevLower)) {
        finalParts[finalParts.length - 1] = raw;
        continue;
      }
      finalParts.push(raw);
    } else {
      interimParts.push(raw);
    }
  }

  const finalText = finalParts.join(" ").trim();
  const interimRaw = interimParts.join(" ").trim();
  // Avoid repeating trailing final words when a browser mirrors them into interim.
  const interimText =
    finalText && interimRaw.toLowerCase() === finalText.toLowerCase()
      ? ""
      : interimRaw;
  const combined = [finalText, interimText].filter(Boolean).join(" ").trim();
  return { finalText, interimText, combined };
}

/**
 * Combines the text already present in the input before recording started with the
 * latest live speech transcript without dropping or smashing words together.
 */
export function composeLiveInputValue(baseText: string, transcript: string): string {
  const next = String(transcript ?? "").trim();
  if (!next) return String(baseText ?? "");
  const base = String(baseText ?? "").trimEnd();
  if (!base) return next;
  return `${base} ${next}`;
}

export interface AutoRestartDecisionInput {
  userStopped: boolean;
  halted: boolean;
  hidden: boolean;
  errorCode?: string | null;
  restartCount: number;
  maxRestarts?: number;
}

const FATAL_SPEECH_ERRORS = new Set([
  "not-allowed",
  "service-not-allowed",
  "audio-capture",
  "language-not-supported",
]);

/**
 * Mobile Safari and Android Chrome frequently fire `onend` after brief pauses even when
 * `continuous = true`. Restart automatically unless stopped, halted, backgrounded, or fatally errored.
 */
export function shouldAutoRestartRecognition(input: AutoRestartDecisionInput): boolean {
  if (input.userStopped || input.halted || input.hidden) return false;
  if (input.errorCode && FATAL_SPEECH_ERRORS.has(input.errorCode)) return false;
  const cap = input.maxRestarts ?? 12;
  return input.restartCount < cap;
}

/** Maps Web Speech / getUserMedia error codes to concise user-facing messages. */
export function resolveMicErrorMessage(code: string): string {
  switch (code) {
    case "not-allowed":
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "Microphone permission is blocked. Allow microphone access in browser settings and tap Mic again.";
    case "audio-capture":
    case "NotFoundError":
      return "No working microphone was detected. Connect a mic or check device audio input.";
    case "NotReadableError":
      return "Microphone is busy in another app or tab. Close the other recorder and try again.";
    case "SecurityError":
    case "insecure-context":
      return "Microphone requires HTTPS (or localhost). Open the secure site URL to use live dictation.";
    case "service-not-allowed":
      return "Browser live speech service is disabled here. Switching to recorded audio fallback.";
    case "network":
      return "Browser speech service lost connection. Switching to audio fallback.";
    case "no-speech":
      return "Listening — speak clearly near your microphone.";
    default:
      return "Microphone stopped unexpectedly. Tap Mic to resume.";
  }
}

export function isEditableInputElement(el: unknown): el is HTMLTextAreaElement | HTMLInputElement {
  if (!el || typeof el !== "object") return false;
  const node = el as HTMLElement & { readOnly?: boolean; disabled?: boolean; type?: string };
  if (node.disabled || node.readOnly) return false;
  const tag = String(node.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const type = String(node.type ?? "text").toLowerCase();
    return type === "text" || type === "search" || type === "url" || type === "email" || type === "";
  }
  return false;
}

/**
 * Updates a React-controlled `<input>` or `<textarea>` value via its native prototype setter
 * so React's `onChange` / state updates immediately with zero dropped characters.
 */
export function setNativeInputValue(
  el: HTMLTextAreaElement | HTMLInputElement,
  nextValue: string,
): void {
  const proto =
    el.tagName.toUpperCase() === "TEXTAREA"
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  if (descriptor?.set) {
    descriptor.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

export function isSecureMicContext(): boolean {
  if (typeof window === "undefined") return false;
  if (window.isSecureContext) return true;
  const host = window.location.hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}
