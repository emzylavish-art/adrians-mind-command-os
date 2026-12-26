/** Mic input level helpers for the voice level meter (AnalyserNode time-domain → 0..1). */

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

export function rmsFromTimeDomain(bytes: ArrayLike<number>): number {
  const n = safeLength(bytes);
  if (!n) return 0;
  let sum = 0;
  try {
    for (let i = 0; i < n; i++) {
      // AnalyserNode getByteTimeDomainData: 128 is silence, valid byte range 0..255.
      const raw = bytes[i];
      const byte = typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.min(255, raw)) : 128;
      const centered = (byte - 128) / 128;
      sum += centered * centered;
    }
  } catch {
    return 0;
  }
  const rms = Math.sqrt(sum / n) * 2.5;
  return Number.isFinite(rms) ? Math.min(1, rms) : 0;
}

export function rmsFromFloatSamples(samples: ArrayLike<number>): number {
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

/** Idle meter is flat zero; while listening use the live RMS. */
export function meterValue(listening: boolean, level: number): number {
  if (listening !== true) return 0;
  if (typeof level !== "number" || !Number.isFinite(level)) return 0;
  return Math.max(0, Math.min(1, level));
}

export function levelToBarPercents(level: number, bars = 5): number[] {
  const clamped = meterValue(true, level);
  const count = normalizeBarCount(bars, 5);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const phase = count === 1 ? Math.PI / 2 : (i / (count - 1)) * Math.PI;
    const shape = 0.35 + 0.65 * Math.sin(phase);
    out.push(Math.min(100, Math.round((8 + clamped * 92 * shape) * 10) / 10));
  }
  return out;
}
