/** Presentational twin of voice bot `levelToBarPercents` — same signature for wiring. */

const MAX_BARS = 128;

/** Clamp an untrusted audio level to a finite 0..1 number (non-finite / non-number → 0). */
export function clampVoiceLevel(level: unknown): number {
  if (typeof level !== "number" || !Number.isFinite(level)) return 0;
  return Math.max(0, Math.min(1, level));
}

/** Resolve a finite 0..1 level, falling back to a default when omitted or non-finite. */
export function resolveVoiceLevel(level: unknown, fallback: number): number {
  if (typeof level === "number" && Number.isFinite(level)) {
    return Math.max(0, Math.min(1, level));
  }
  return clampVoiceLevel(fallback);
}

/** Format a safe `data-level` attribute string (clamped finite 0..1, 3 decimal places). */
export function formatVoiceLevelAttr(level: unknown): string {
  return clampVoiceLevel(level).toFixed(3);
}

/** Format dictation elapsed seconds as `m:ss`, guarding negative, fractional, and non-finite inputs. */
export function formatDictationElapsed(elapsedSec: unknown): string {
  const totalSec =
    typeof elapsedSec === "number" && Number.isFinite(elapsedSec) && elapsedSec > 0
      ? Math.floor(elapsedSec)
      : 0;
  const mm = Math.floor(totalSec / 60);
  const ss = String(totalSec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function normalizeBarCount(bars: unknown, fallback: number): number {
  if (typeof bars !== "number" || !Number.isFinite(bars)) return fallback;
  if (bars <= 0) return 0;
  return Math.min(MAX_BARS, Math.floor(bars));
}

export function levelToBarPercents(level: number, bars = 7): number[] {
  const clamped = clampVoiceLevel(level);
  const count = normalizeBarCount(bars, 7);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const phase = (i / Math.max(1, count - 1)) * Math.PI;
    const shape = 0.35 + 0.65 * Math.sin(phase);
    const height = Math.round((12 + clamped * 88 * shape) * 10) / 10;
    out.push(Math.min(100, height));
  }
  return out;
}
