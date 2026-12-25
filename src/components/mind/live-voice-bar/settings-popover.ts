/** Pure helpers for live-voice settings popover (Esc / outside click / pipeline mode selector). */

import type { PipelineMode } from "../../../lib/mind/voice-live/pipecat-session.ts";
import {
  pipelineModeBadge,
  type PipecatWireSampleRate,
  type VoiceTransportKind,
} from "../../../lib/mind/voice-live/transport-selector.ts";

export type PipelineModeOption = {
  id: PipelineMode;
  label: string;
  subtitle: string;
};

export const PIPELINE_MODE_OPTIONS: readonly PipelineModeOption[] = [
  {
    id: "pipecat",
    label: "Pipecat",
    subtitle: "Primary WS pipeline",
  },
  {
    id: "whisper_loop",
    label: "Whisper",
    subtitle: "Low-latency local loop",
  },
  {
    id: "xai_realtime",
    label: "xAI Realtime",
    subtitle: "Direct realtime voice",
  },
] as const;

export type PipelineTransportStatus = {
  badge: string;
  transportLabel: string;
  fallbackMessage: string | null;
  isFallback: boolean;
};

export function formatPipelineTransportStatus(input: {
  pipelineMode: PipelineMode;
  requestedPipelineMode?: PipelineMode;
  activeTransport: VoiceTransportKind;
  fallbackReason: string | null;
}): PipelineTransportStatus {
  const badge = pipelineModeBadge(input.pipelineMode);
  const transportLabel =
    input.activeTransport === "pipecat"
      ? "Local WS (Pipecat)"
      : "Direct (xAI Realtime)";
  const trimmedReason = input.fallbackReason?.trim() || null;
  const requested = input.requestedPipelineMode ?? input.pipelineMode;
  const isFallback = Boolean(trimmedReason) || requested !== input.pipelineMode;
  let fallbackMessage: string | null = null;
  if (trimmedReason) {
    fallbackMessage =
      requested !== input.pipelineMode
        ? `Fallback from ${pipelineModeBadge(requested)} to ${badge}: ${trimmedReason}`
        : `Fallback active (${badge}): ${trimmedReason}`;
  } else if (requested !== input.pipelineMode) {
    fallbackMessage = `Fallback from ${pipelineModeBadge(requested)} to ${badge}.`;
  }
  return {
    badge,
    transportLabel,
    fallbackMessage,
    isFallback,
  };
}

export type PipecatWsUrlValidation =
  | { ok: true; url: string }
  | { ok: false; error: string };

export function validatePipecatWsUrl(raw: string): PipecatWsUrlValidation {
  if (typeof raw !== "string") {
    return { ok: false, error: "Enter a ws:// or wss:// endpoint URL." };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a ws:// or wss:// endpoint URL." };
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    return { ok: false, error: "URL must not contain control characters." };
  }
  if (!/^wss?:\/\//i.test(trimmed)) {
    return { ok: false, error: "URL must start with ws:// or wss://." };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      return { ok: false, error: "URL must start with ws:// or wss://." };
    }
    if (!parsed.hostname) {
      return { ok: false, error: "URL must include a hostname." };
    }
    return { ok: true, url: trimmed };
  } catch {
    return { ok: false, error: "Enter a valid WebSocket URL." };
  }
}

export type PipecatHealthUiState =
  | { status: "idle" }
  | { status: "checking"; url: string }
  | { status: "ok"; url: string; latencyMs: number }
  | { status: "error"; url: string; error: string; latencyMs?: number };

export type FormattedPipecatHealthStatus = {
  label: string;
  tone: "idle" | "checking" | "ok" | "error";
  detail: string | null;
};

export function formatPipecatHealthStatus(
  state: PipecatHealthUiState,
): FormattedPipecatHealthStatus {
  if (state.status === "idle") {
    return { label: "Not tested", tone: "idle", detail: null };
  }
  if (state.status === "checking") {
    return { label: "Checking...", tone: "checking", detail: state.url };
  }
  if (state.status === "ok") {
    const hasLatency =
      typeof state.latencyMs === "number" && Number.isFinite(state.latencyMs) && state.latencyMs >= 0;
    return {
      label: hasLatency ? `Reachable (${Math.round(state.latencyMs)} ms)` : "Reachable",
      tone: "ok",
      detail: state.url,
    };
  }
  const detail = state.error.trim() || "Connection failed";
  return {
    label: "Unreachable",
    tone: "error",
    detail,
  };
}

export type WireSampleRateOption = {
  rate: PipecatWireSampleRate;
  label: string;
  subtitle: string;
  kbps: number;
};

export const WIRE_SAMPLE_RATE_OPTIONS: readonly WireSampleRateOption[] = [
  {
    rate: 16_000,
    label: "16 kHz",
    subtitle: "Wideband (256 kbps)",
    kbps: 256,
  },
  {
    rate: 8_000,
    label: "8 kHz",
    subtitle: "Phone-width 4G (128 kbps)",
    kbps: 128,
  },
] as const;

export type WireNegotiationTone = "idle" | "pending" | "confirmed" | "mismatch";

export type FormattedWireSampleRateStatus = {
  label: string;
  kbps: number;
  detail: string;
  negotiationLabel: string | null;
  negotiationTone: WireNegotiationTone;
};

export function formatWireSampleRateStatus(
  rate: PipecatWireSampleRate,
  options?: {
    negotiatedRate?: number | null;
    active?: boolean;
    activeTransport?: VoiceTransportKind;
  },
): FormattedWireSampleRateStatus {
  const base =
    rate === 8_000
      ? {
          label: "8 kHz",
          kbps: 128,
          detail: "Phone-width narrowband (128 kbps PCM16)",
        }
      : {
          label: "16 kHz",
          kbps: 256,
          detail: "Wideband (256 kbps PCM16)",
        };

  const isPipecatActive =
    Boolean(options?.active) && (options?.activeTransport ?? "pipecat") === "pipecat";
  if (!isPipecatActive) {
    return { ...base, negotiationLabel: null, negotiationTone: "idle" };
  }

  const rawNegotiated = options?.negotiatedRate ?? null;
  const negotiated =
    typeof rawNegotiated === "number" && Number.isFinite(rawNegotiated) && rawNegotiated > 0
      ? rawNegotiated
      : null;
  if (negotiated === null) {
    return {
      ...base,
      negotiationLabel: "Negotiating...",
      negotiationTone: "pending",
    };
  }
  if (negotiated === rate) {
    return {
      ...base,
      negotiationLabel: "Server confirmed",
      negotiationTone: "confirmed",
    };
  }
  const khz = Number((negotiated / 1000).toFixed(1));
  return {
    ...base,
    negotiationLabel: `Server @ ${khz} kHz`,
    negotiationTone: "mismatch",
  };
}

export function shouldCloseSettingsOnEscape(key: string, settingsOpen: boolean): boolean {
  return settingsOpen && key === "Escape";
}

export function shouldCloseSettingsOnOutsideClick(options: {
  settingsOpen: boolean;
  clickInsideSettings: boolean;
  clickOnSettingsButton: boolean;
}): boolean {
  if (!options.settingsOpen) return false;
  if (options.clickInsideSettings) return false;
  if (options.clickOnSettingsButton) return false;
  return true;
}

export type AsyncRequestToken = {
  readonly seq: number;
  readonly isCurrent: () => boolean;
};

export type WsConfigGuard = {
  beginHealthCheck: () => AsyncRequestToken;
  invalidateHealthChecks: () => void;
  invalidatePending: () => void;
  beginUrlSave: () => AsyncRequestToken;
  rearm: () => void;
  dispose: () => void;
};

/**
 * Epoch guard for Pipecat WS URL save & health-check requests.
 * Prevents stale in-flight `checkPipecatHealth` responses (after URL edits,
 * saves, newer checks, or unmount) and overlapping `setPipecatWsUrl` saves
 * from clobbering newer UI state.
 */
export function createWsConfigGuard(): WsConfigGuard {
  let healthSeq = 0;
  let saveSeq = 0;
  let disposed = false;

  return {
    beginHealthCheck() {
      healthSeq += 1;
      const seq = healthSeq;
      return {
        seq,
        isCurrent: () => !disposed && seq === healthSeq,
      };
    },
    invalidateHealthChecks() {
      healthSeq += 1;
    },
    invalidatePending() {
      healthSeq += 1;
      saveSeq += 1;
    },
    beginUrlSave() {
      saveSeq += 1;
      healthSeq += 1;
      const seq = saveSeq;
      return {
        seq,
        isCurrent: () => !disposed && seq === saveSeq,
      };
    },
    rearm() {
      disposed = false;
    },
    dispose() {
      disposed = true;
      healthSeq += 1;
      saveSeq += 1;
    },
  };
}
