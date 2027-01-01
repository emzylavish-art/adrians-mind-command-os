/** Browser-side mic capture helpers for composer dictation (no auto-send). */

export type DictationRecorder = {
  start: () => Promise<void>;
  stop: () => Promise<{ blob: Blob; mime: string }>;
  cancel: () => void;
  getLevel: () => number;
  stream: MediaStream | null;
};

/** Retains the acquired stream when setup and its immediate cleanup both fail. */
export class DictationSetupError extends Error {
  readonly cleanupRecorder: DictationRecorder;
  constructor(cleanupRecorder: DictationRecorder) {
    super("Microphone setup failed and shutdown could not be confirmed.");
    this.name = "DictationSetupError";
    this.cleanupRecorder = cleanupRecorder;
  }
}

function stopAcquiredTracks(stream: MediaStream): void {
  let failed = false;
  try {
    for (const track of stream.getTracks()) {
      try { track.stop(); } catch { failed = true; }
    }
  } catch { failed = true; }
  if (failed) throw new Error("Microphone shutdown could not be confirmed.");
}

export function preferredDictationMime(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4;codecs=mp4a.40.2",
    "audio/mp4",
    "audio/aac",
  ];
  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return "";
}

export function appendDictationText(current: string, transcript: string): string {
  const next = transcript.trim();
  if (!next) return current;
  const base = current.trimEnd();
  if (!base) return next;
  const needsSpace = !/\s$/.test(base);
  return needsSpace ? `${base} ${next}` : `${base}${next}`;
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Guards 0-byte or truncated recordings before uploading to STT. */
export function isUsableAudioBlob(blob: Blob | null | undefined, minBytes = 32): boolean {
  return Boolean(blob && blob.size >= minBytes);
}

/**
 * Create a MediaRecorder-backed capture session with optional RMS level reads.
 * Tests can inject getUserMedia / MediaRecorder factories.
 */
export async function createDictationRecorder(options?: {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  mimeType?: string;
}): Promise<DictationRecorder> {
  const getUserMedia =
    options?.getUserMedia ??
    ((constraints: MediaStreamConstraints) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        return Promise.reject(new Error("Microphone access is not available in this browser."));
      }
      return navigator.mediaDevices.getUserMedia(constraints);
    });

  const stream = await getUserMedia({ audio: true, video: false });
  let mimeType: string;
  let recorder: MediaRecorder;
  try {
    mimeType = options?.mimeType || preferredDictationMime();
    try {
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    } catch {
      recorder = new MediaRecorder(stream);
    }
  } catch (error) {
    try { stopAcquiredTracks(stream); } catch {
      const cleanupRecorder: DictationRecorder = {
        stream,
        cancel: () => stopAcquiredTracks(stream),
        start: async () => { throw new Error("Recorder setup failed."); },
        stop: async () => { throw new Error("Recorder setup failed."); },
        getLevel: () => 0,
      };
      throw new DictationSetupError(cleanupRecorder);
    }
    throw error;
  }
  const chunks: BlobPart[] = [];

  let audioCtx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  const data = new Uint8Array(256);

  try {
    audioCtx = new AudioContext();
    void audioCtx.resume();
    source = audioCtx.createMediaStreamSource(stream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
  } catch {
    // Level meter is optional; recording still works.
  }

  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };

  let stopResolve: ((value: { blob: Blob; mime: string }) => void) | null = null;
  recorder.onstop = () => {
    const detected = recorder.mimeType || mimeType;
    const blob = new Blob(chunks, detected ? { type: detected } : undefined);
    const mime = detected || blob.type || "audio/webm";
    stopResolve?.({ blob, mime });
    stopResolve = null;
  };

  const detachLifecycleCleanup = () => {
    if (typeof window !== "undefined") window.removeEventListener("pagehide", onLifecycleHide);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibilityChange);
  };
  const onLifecycleHide = () => {
    try {
      if (recorder.state !== "inactive") recorder.stop();
    } catch { /* ignore */ }
    try { stopAcquiredTracks(stream); } catch { /* ignore */ }
    try { void audioCtx?.close().catch(() => undefined); } catch { /* ignore */ }
    detachLifecycleCleanup();
  };
  const onVisibilityChange = () => {
    if (typeof document !== "undefined" && document.hidden) onLifecycleHide();
  };

  return {
    stream,
    start: async () => {
      chunks.length = 0;
      if (typeof window !== "undefined") window.addEventListener("pagehide", onLifecycleHide);
      if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibilityChange);
      recorder.start(250);
    },
    stop: () =>
      new Promise((resolve, reject) => {
        detachLifecycleCleanup();
        const inactive = recorder.state === "inactive";
        if (!inactive) stopResolve = resolve;
        let failure: unknown;
        if (!inactive) { try { recorder.stop(); } catch (error) { failure = error; } }
        try { stopAcquiredTracks(stream); } catch (error) { failure ??= error; }
        try { void audioCtx?.close().catch(() => undefined); } catch (error) { failure ??= error; }
        if (failure) { stopResolve = null; reject(failure); return; }
        if (inactive) resolve({ blob: new Blob([], { type: mimeType }), mime: mimeType });
      }),
    cancel: () => {
      detachLifecycleCleanup();
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        /* ignore */
      }
      let failure: unknown;
      try { stopAcquiredTracks(stream); } catch (error) { failure = error; }
      try { void audioCtx?.close().catch(() => undefined); } catch (error) { failure ??= error; }
      chunks.length = 0;
      if (failure) throw failure;
    },
    getLevel: () => {
      if (!analyser) return 0;
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i]! - 128) / 128;
        sum += v * v;
      }
      return Math.min(1, Math.sqrt(sum / data.length) * 4);
    },
  };
}
