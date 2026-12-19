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
  return /returned (?:HTTP )?(?:429|408|5\d\d)|did not answer|could not be reached|timed out|network/i.test(error ?? "");
}

/** Recover the HTTP status from an upstream error message when the caller did not pass one. */
function statusFromErrorText(error: string | undefined): number | null {
  const match = /(?:returned|HTTP)\s+(\d{3})/i.exec(error ?? "");
  return match ? Number(match[1]) : null;
}

export type VoiceStageAdmission =
  | { allowed: true; finish: (outcome: { ok: boolean; error?: string; code?: string; status?: number | null; retryAfterHeader?: string | null }) => void }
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
    finish: ({ ok, error, code, status, retryAfterHeader }) => {
      if (ok) circuits.success(key);
      else if (code === "rate_limited" || code === "network_failure" || upstreamFailureText(error)) {
        const resolvedStatus = status ?? (code === "rate_limited" ? 429 : statusFromErrorText(error));
        circuits.failure(key, {
          status: resolvedStatus,
          retryAfterHeader: resolvedStatus === 429 ? retryAfterHeader ?? null : null,
        });
      } else {
        // A validation refusal or a missing key is not an upstream outage, but it
        // still means the stage was reachable: close a half-open trial instead of
        // leaving the lease held and blocking the next attempt after the cooldown.
        circuits.success(key);
      }
    },
  };
}
