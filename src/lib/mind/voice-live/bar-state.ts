/**
 * Presentational mapping for the persistent live-voice bar root attrs.
 */
import type { LiveVoiceUiAttr } from "./types.ts";

export type LiveVoiceBarUiState = LiveVoiceUiAttr;

export function clampLiveLevel(n: number | undefined | null): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, Math.round(n * 100) / 100));
}

export function muteButtonAria(active: boolean, muted: boolean): {
  label: "Mute" | "Unmute" | "Start live voice";
  pressed: boolean;
} {
  if (!active) return { label: "Start live voice", pressed: false };
  if (muted) return { label: "Unmute", pressed: true };
  return { label: "Mute", pressed: false };
}

export function barRootStyle(level: number | undefined | null): Record<string, string> {
  return { ["--live-level"]: String(clampLiveLevel(level)) };
}

export function shouldEndLiveSessionOnEscape(options: {
  key: string;
  sessionActive: boolean;
  targetInsideDialog: boolean;
  hasOpenModalDialog: boolean;
}): boolean {
  if (options.key !== "Escape") return false;
  if (!options.sessionActive) return false;
  if (options.targetInsideDialog) return false;
  if (options.hasOpenModalDialog) return false;
  return true;
}
