/** Pure helpers for live-voice settings popover (Esc / outside click / pipeline mode selector). */

import type { PipelineMode } from "../../../lib/mind/voice-live/pipecat-session.ts";
import {
  pipelineModeBadge,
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
