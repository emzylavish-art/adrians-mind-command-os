/**
 * Presentational mapping for the persistent live-voice bar root attrs.
 */
import type { LiveVoiceUiAttr } from "./types.ts";

export type LiveVoiceBarUiState = LiveVoiceUiAttr;

function freezeResult<T extends object>(value: T): T {
  return Object.freeze(value);
}

export function clampLiveLevel(n: number | undefined | null): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, Math.round(n * 100) / 100)) || 0;
}

export function muteButtonAria(active: boolean, muted: boolean): {
  label: "Mute" | "Unmute" | "Start live voice";
  pressed: boolean;
} {
  if (active !== true) return freezeResult({ label: "Start live voice", pressed: false });
  if (muted === true) return freezeResult({ label: "Unmute", pressed: true });
  return freezeResult({ label: "Mute", pressed: false });
}

export function barRootStyle(level: number | undefined | null): Record<string, string> {
  return freezeResult({ ["--live-level"]: String(clampLiveLevel(level)) });
}

export function shouldEndLiveSessionOnEscape(options: {
  key: string;
  sessionActive: boolean;
  targetInsideDialog: boolean;
  hasOpenModalDialog: boolean;
}): boolean {
  if (!options || typeof options !== "object" || Array.isArray(options)) return false;
  try {
    const key = options.key;
    if (key !== "Escape") return false;
    const sessionActive = options.sessionActive;
    if (sessionActive !== true) return false;
    const targetInsideDialog = options.targetInsideDialog;
    if (targetInsideDialog) return false;
    const hasOpenModalDialog = options.hasOpenModalDialog;
    if (hasOpenModalDialog) return false;
    return true;
  } catch {
    return false;
  }
}
