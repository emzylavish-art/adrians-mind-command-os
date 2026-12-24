/** Browser-side mic capture helpers for composer dictation (no auto-send). */

export type DictationRecorder = {
  start: () => Promise<void>;
  stop: () => Promise<{ blob: Blob; mime: string }>;
  cancel: () => void;
  getLevel: () => number;
  stream: MediaStream | null;
};

export function preferredDictationMime(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "audio/webm";
  }
  const safeSupported = (mime: string): boolean => {
    try {
      return MediaRecorder.isTypeSupported(mime);
    } catch {
      return false;
    }
  };
  if (safeSupported("audio/webm;codecs=opus")) return "audio/webm;codecs=opus";
  if (safeSupported("audio/webm")) return "audio/webm";
  if (safeSupported("audio/mp4")) return "audio/mp4";
  return "audio/webm";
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
  const stopTracks = () => {
    try {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  };

  const mimeType = options?.mimeType || preferredDictationMime();
  const chunks: BlobPart[] = [];
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  } catch {
    try {
      recorder = new MediaRecorder(stream);
    } catch (error) {
      stopTracks();
      throw error;
    }
  }

  let audioCtx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  const data = new Uint8Array(256);

  const closeAudioGraph = () => {
    try {
      source?.disconnect();
    } catch {
      /* ignore */
    }
    const ctx = audioCtx;
    audioCtx = null;
    analyser = null;
    source = null;
    if (ctx) {
      try {
        void Promise.resolve(ctx.close()).catch(() => undefined);
      } catch {
        /* ignore */
      }
    }
  };

  try {
    audioCtx = new AudioContext();
    void Promise.resolve(audioCtx.resume()).catch(() => undefined);
    source = audioCtx.createMediaStreamSource(stream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
  } catch {
    // Level meter is optional; clean up any partial AudioContext and continue recording.
    closeAudioGraph();
  }

  let cleanedUp = false;
  let cancelled = false;
  let stopResolve: ((value: { blob: Blob; mime: string }) => void) | null = null;
  let stopReject: ((reason?: unknown) => void) | null = null;
  let stopPromise: Promise<{ blob: Blob; mime: string }> | null = null;

  const resolveMime = () => recorder.mimeType || mimeType || "audio/webm";

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    stopTracks();
    closeAudioGraph();
  };

  const clearStopWaiter = () => {
    stopResolve = null;
    stopReject = null;
    stopPromise = null;
  };

  recorder.ondataavailable = (event) => {
    if (cancelled) return;
    if (event.data && event.data.size > 0) chunks.push(event.data);
  };

  recorder.onstop = () => {
    const mime = resolveMime();
    const resolve = stopResolve;
    clearStopWaiter();
    const blob = cancelled ? new Blob([], { type: mime }) : new Blob(chunks, { type: mime });
    chunks.length = 0;
    cleanup();
    resolve?.({ blob, mime });
  };

  recorder.onerror = (event) => {
    const reject = stopReject;
    clearStopWaiter();
    chunks.length = 0;
    cleanup();
    if (reject) {
      const err =
        (event as { error?: unknown } | null)?.error instanceof Error
          ? (event as { error: Error }).error
          : new Error("Dictation recording failed.");
      reject(err);
    }
  };

  return {
    stream,
    start: async () => {
      if (cancelled || cleanedUp) {
        throw new Error("Dictation recorder has been stopped or cancelled.");
      }
      if (recorder.state === "recording") return;
      chunks.length = 0;
      recorder.start(250);
    },
    stop: () => {
      if (stopPromise) return stopPromise;
      if (recorder.state === "inactive") {
        const mime = resolveMime();
        const blob = cancelled ? new Blob([], { type: mime }) : new Blob(chunks, { type: mime });
        chunks.length = 0;
        cleanup();
        return Promise.resolve({ blob, mime });
      }
      stopPromise = new Promise((resolve, reject) => {
        stopResolve = resolve;
        stopReject = reject;
        try {
          recorder.stop();
        } catch (error) {
          clearStopWaiter();
          cleanup();
          reject(error);
          return;
        }
        cleanup();
      });
      return stopPromise;
    },
    cancel: () => {
      cancelled = true;
      chunks.length = 0;
      const resolve = stopResolve;
      clearStopWaiter();
      if (resolve) {
        const mime = resolveMime();
        resolve({ blob: new Blob([], { type: mime }), mime });
      }
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        /* ignore */
      }
      cleanup();
    },
    getLevel: () => {
      if (!analyser || cleanedUp) return 0;
      try {
        analyser.getByteTimeDomainData(data);
      } catch {
        return 0;
      }
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i]! - 128) / 128;
        sum += v * v;
      }
      const level = Math.sqrt(sum / data.length) * 4;
      if (!Number.isFinite(level) || level <= 0) return 0;
      return Math.min(1, level);
    },
  };
}
