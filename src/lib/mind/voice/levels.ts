/** Convert PCM float samples to a 0..1 RMS level for waveform bars. */

const MAX_BARS = 128;
const MAX_SAMPLES = 1_048_576;
const MAX_FLOAT_SAMPLE = 1e6;

function safeLength(arr: ArrayLike<number> | null | undefined): number {
  if (!arr || typeof arr !== "object") return 0;
  let raw: unknown;
  try {
    raw = arr.length;
  } catch {
    return 0;
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(MAX_SAMPLES, Math.floor(raw));
}

function normalizeBarCount(bars: number, fallback: number): number {
  if (typeof bars !== "number" || !Number.isFinite(bars)) return fallback;
  if (bars <= 0) return 0;
  return Math.min(MAX_BARS, Math.floor(bars));
}

export function rmsLevel(samples: ArrayLike<number>): number {
  const n = safeLength(samples);
  if (!n) return 0;
  let sum = 0;
  try {
    for (let i = 0; i < n; i++) {
      const raw = samples[i];
      const v =
        typeof raw === "number" && Number.isFinite(raw)
          ? Math.max(-MAX_FLOAT_SAMPLE, Math.min(MAX_FLOAT_SAMPLE, raw))
          : 0;
      sum += v * v;
    }
  } catch {
    return 0;
  }
  const rms = Math.sqrt(sum / n) * 2.2;
  return Number.isFinite(rms) ? Math.min(1, rms) : 0;
}

/** Map a 0..1 level onto bar height percents for a fixed bar count. */
export function levelToBarPercents(level: number, bars = 7): number[] {
  const clamped = typeof level === "number" && Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  const count = normalizeBarCount(bars, 7);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const phase = count === 1 ? Math.PI / 2 : (i / (count - 1)) * Math.PI;
    const shape = 0.35 + 0.65 * Math.sin(phase);
    const height = Math.round((12 + clamped * 88 * shape) * 10) / 10;
    out.push(Math.min(100, height));
  }
  return out;
}
