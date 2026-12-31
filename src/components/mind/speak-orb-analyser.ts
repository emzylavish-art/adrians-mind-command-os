// Driven by Audio AnalyserNode -> CSS custom properties (zero React re-renders per frame)

type Options = {
  /** Returns the current AnalyserNode or null if audio is not active. */
  getAnalyser: () => AnalyserNode | null;
  /** Whether audio playback or a live call is currently active. */
  active?: boolean;
};

const SILENCE_THRESHOLD = 0.025;
const STATIC_BARS = [0.34, 0.62, 0.92, 0.58, 0.36] as const;

export function attachSpeakOrbAnalyser(
  element: HTMLElement,
  options: Options,
): () => void {
  const { getAnalyser } = options;
  let rafId: number | null = null;
  const media =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
  let reduced = media?.matches ?? false;
  let audioActive = false;

  const maxBins = 2048;
  const freqData = new Uint8Array(maxBins);

  const setVar = (name: string, value: number) =>
    element.style.setProperty(name, value.toFixed(3));

  const setDatasetActive = (value: boolean) => {
    const str = value ? "true" : "false";
    if (element.dataset.audioActive !== str) element.dataset.audioActive = str;
  };

  const applyNeutral = () => {
    setVar("--orb-level", 0);
    setVar("--orb-scale", 1);
    setVar("--orb-glow", 0.35);
    for (let i = 0; i < 5; i++) setVar(`--bar-${i + 1}`, STATIC_BARS[i]);
    audioActive = false;
    setDatasetActive(false);
  };

  const tick = () => {
    if (reduced) {
      rafId = null;
      return;
    }

    const analyser = getAnalyser();
    if (analyser && typeof analyser.getByteFrequencyData === "function") {
      const binCount = Math.min(maxBins, analyser.frequencyBinCount || 32);
      const data = freqData.subarray(0, binCount);
      analyser.getByteFrequencyData(data);

      let max = 0;
      for (let i = 0; i < binCount; i++) {
        const v = data[i];
        if (v > max) max = v;
      }
      const level = max / 255;

      if (level > SILENCE_THRESHOLD) {
        if (!audioActive) {
          audioActive = true;
          setDatasetActive(true);
        }
        const scale = 1 + level * 0.18;
        const glow = 0.3 + level * 0.65;
        setVar("--orb-level", level);
        setVar("--orb-scale", scale);
        setVar("--orb-glow", glow);

        const bandSize = Math.max(1, Math.floor(binCount / 5));
        for (let b = 0; b < 5; b++) {
          let sum = 0;
          const start = b * bandSize;
          const end = b === 4 ? binCount : Math.min(binCount, start + bandSize);
          for (let i = start; i < end; i++) sum += data[i];
          const avg = end > start ? sum / (end - start) : 0;
          const norm = Math.min(1, avg / 255);
          const barVal = 0.2 + norm * 0.8;
          setVar(`--bar-${b + 1}`, barVal);
        }
      } else if (audioActive) {
        applyNeutral();
      }
    } else if (audioActive) {
      applyNeutral();
    }

    rafId = typeof requestAnimationFrame === "function" ? requestAnimationFrame(tick) : null;
  };

  const onReducedChange = (e: MediaQueryListEvent) => {
    reduced = e.matches;
    if (reduced) {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      applyNeutral();
    } else if (rafId === null) {
      tick();
    }
  };

  media?.addEventListener?.("change", onReducedChange);
  applyNeutral();
  if (!reduced && typeof requestAnimationFrame === "function") {
    tick();
  }

  return () => {
    if (rafId !== null) cancelAnimationFrame(rafId);
    media?.removeEventListener?.("change", onReducedChange);
    applyNeutral();
  };
}
