import type { CircuitRegistry } from "../integration-resilience.ts";

export type VoiceStage = "session" | "tts" | "stt";

export function voiceStageKey(userId: string, stage: VoiceStage): string {
  return "owner:" + userId + ":voice:" + stage;
}

export function voiceStagePausedMessage(stage: VoiceStage, retryAt: string | null): string {
  const label = stage === "tts" ? "Voice speech" : stage === "stt" ? "Voice transcription" : "Voice realtime session";
  return label + " is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + (retryAt ?? "the cooldown") + ".";
}

function upstreamFailureText(error: string | undefined): boolean {
  return /returned 429|returned 5\d\d|did not answer|could not be reached|timed out|network/i.test(error ?? "");
}

export type VoiceStageAdmission =
  | { allowed: true; finish: (outcome: { ok: boolean; error?: string; code?: string }) => void }
  | { allowed: false; retryAt: string | null; error: string };

/**
 * Admit one voice stage call through the shared owner circuit and return a
 * recorder for its outcome. A stage refusal, validation error or missing key
 * never counts as an upstream failure; 429/5xx/transport text and the
 * rate_limited/network_failure transcription codes do.
 */
export function admitVoiceStage(circuits: CircuitRegistry | null | undefined, userId: string, stage: VoiceStage): VoiceStageAdmission {
  const key = voiceStageKey(userId, stage);
  if (!circuits) {
    return { allowed: true, finish: () => {} };
  }
  const admitted = circuits.admit(key);
  if (!admitted.allowed) {
    return { allowed: false, retryAt: admitted.retryAt, error: voiceStagePausedMessage(stage, admitted.retryAt) };
  }
  return {
    allowed: true,
    finish: ({ ok, error, code }) => {
      if (ok) circuits.success(key);
      else if (code === "rate_limited" || code === "network_failure" || upstreamFailureText(error)) {
        circuits.failure(key, { status: null });
      }
    },
  };
}
