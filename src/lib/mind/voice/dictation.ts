/** Browser-side mic capture helpers for composer dictation (no auto-send). */

import { clampWithoutSplitSurrogate } from "./limits.ts";
import { MAX_AUDIO_DECODED_BYTES } from "./voice-input.ts";

export type DictationRecorder = {
  start: () => Promise<void>;
  stop: () => Promise<{ blob: Blob; mime: string }>;
  cancel: () => void;
  getLevel: () => number;
  stream: MediaStream | null;
};

export const MAX_DICTATION_AUDIO_BYTES = MAX_AUDIO_DECODED_BYTES;
export const MAX_DICTATION_CHUNKS = 4_096;
export const MAX_DICTATION_TEXT_CHARS = 32_768;
export const MAX_DICTATION_MIME_CHARS = 128;
const MAX_STOP_TIMEOUT_MS = 600_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function safeReadGlobal(key: string): unknown {
  try {
    return (globalThis as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function clampMime(raw: string): string {
  const bounded = raw.length > MAX_DICTATION_MIME_CHARS ? clampWithoutSplitSurrogate(raw, MAX_DICTATION_MIME_CHARS) : raw;
  return bounded.trim();
}

function safeReadOption<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

export function preferredDictationMime(): string {
  const MediaRecorderCtor = safeReadGlobal("MediaRecorder") as
    | { isTypeSupported?: (mime: string) => boolean }
    | undefined;
  let isTypeSupported: ((mime: string) => boolean) | undefined;
  try {
    if (typeof MediaRecorderCtor === "function" && typeof MediaRecorderCtor.isTypeSupported === "function") {
      isTypeSupported = MediaRecorderCtor.isTypeSupported.bind(MediaRecorderCtor);
    }
  } catch {
    return "audio/webm";
  }
  if (!isTypeSupported) {
    return "audio/webm";
  }
  const safeSupported = (mime: string): boolean => {
    try {
      return isTypeSupported(mime) === true;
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
  const baseRaw =
    typeof current === "string"
      ? current.length > MAX_DICTATION_TEXT_CHARS
        ? clampWithoutSplitSurrogate(current, MAX_DICTATION_TEXT_CHARS)
        : current
      : "";
  const nextRaw =
    typeof transcript === "string"
      ? transcript.length > MAX_DICTATION_TEXT_CHARS
        ? clampWithoutSplitSurrogate(transcript, MAX_DICTATION_TEXT_CHARS)
        : transcript
      : "";
  const next = nextRaw.trim();
  if (!next) return baseRaw;
  const base = baseRaw.trimEnd();
  if (!base) return next;
  const needsSpace = !/\s$/.test(base);
  return needsSpace ? `${base} ${next}` : `${base}${next}`;
}

export async function blobToBase64(
  blob: Blob,
  maxBytes: number = MAX_DICTATION_AUDIO_BYTES,
): Promise<string> {
  if (!isPlainObject(blob) || typeof blob.arrayBuffer !== "function") return "";
  const limit =
    typeof maxBytes === "number" && Number.isFinite(maxBytes) && maxBytes > 0
      ? Math.min(MAX_DICTATION_AUDIO_BYTES, Math.trunc(maxBytes))
      : MAX_DICTATION_AUDIO_BYTES;
  try {
    const size = blob.size;
    if (typeof size === "number" && Number.isFinite(size)) {
      if (size <= 0) return "";
      if (size > limit) {
        throw new Error(`Dictation audio is too large (${size} bytes; max ${limit}).`);
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Dictation audio is too large")) {
      throw error;
    }
    /* fall back to arrayBuffer() */
  }
  const buffer = await blob.arrayBuffer();
  let bytes: Uint8Array;
  if (buffer instanceof ArrayBuffer) {
    bytes = new Uint8Array(buffer);
  } else if (ArrayBuffer.isView(buffer)) {
    bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  } else {
    return "";
  }
  if (bytes.length === 0) return "";
  if (bytes.length > limit) {
    throw new Error(`Dictation audio is too large (${bytes.length} bytes; max ${limit}).`);
  }
  const btoaFn = safeReadGlobal("btoa");
  if (typeof btoaFn === "function") {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return (btoaFn as (s: string) => string)(binary);
  }
  const BufferCtor = safeReadGlobal("Buffer") as
    | { from?: (data: Uint8Array) => { toString: (enc: string) => string } }
    | undefined;
  if (BufferCtor && typeof BufferCtor.from === "function") {
    return BufferCtor.from(bytes).toString("base64");
  }
  return "";
}

/**
 * Create a MediaRecorder-backed capture session with optional RMS level reads.
 * Tests can inject getUserMedia / MediaRecorder factories.
 */
export async function createDictationRecorder(options?: {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  mimeType?: string;
  stopTimeoutMs?: number;
}): Promise<DictationRecorder> {
  const safeOptions = isPlainObject(options) ? options : null;
  const customGetUserMedia = safeReadOption(
    () => (safeOptions && typeof safeOptions.getUserMedia === "function" ? (safeOptions.getUserMedia as (constraints: MediaStreamConstraints) => Promise<MediaStream>) : undefined),
    undefined,
  );
  const requestedMime = safeReadOption(
    () => (safeOptions && typeof safeOptions.mimeType === "string" ? clampMime(safeOptions.mimeType) : ""),
    "",
  );
  const rawStopTimeoutMs = safeReadOption(
    () => (safeOptions ? safeOptions.stopTimeoutMs : undefined),
    undefined,
  );
  const stopTimeoutMs =
    typeof rawStopTimeoutMs === "number" &&
    Number.isFinite(rawStopTimeoutMs) &&
    rawStopTimeoutMs > 0
      ? Math.min(MAX_STOP_TIMEOUT_MS, Math.max(1, Math.trunc(rawStopTimeoutMs)))
      : 5_000;

  const getUserMedia =
    customGetUserMedia ??
    ((constraints: MediaStreamConstraints) => {
      try {
        const nav = safeReadGlobal("navigator") as { mediaDevices?: { getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream> } } | undefined;
        const devices = nav && typeof nav === "object" ? nav.mediaDevices : undefined;
        const fn = devices && typeof devices === "object" ? devices.getUserMedia : undefined;
        if (typeof fn !== "function") {
          return Promise.reject(new Error("Microphone access is not available in this browser."));
        }
        return fn.call(devices, constraints);
      } catch {
        return Promise.reject(new Error("Microphone access is not available in this browser."));
      }
    });

  const stream = await getUserMedia({ audio: true, video: false });
  if (!stream || typeof stream.getTracks !== "function") {
    throw new Error("Microphone stream is unavailable.");
  }

  const stopTracks = () => {
    try {
      const tracks = stream.getTracks();
      if (!tracks || typeof (tracks as Iterable<MediaStreamTrack>)[Symbol.iterator] !== "function") return;
      for (const track of tracks) {
        try {
          if (track && typeof track.stop === "function") track.stop();
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  };

  const mimeType = requestedMime || preferredDictationMime();
  const chunks: BlobPart[] = [];
  let totalChunkBytes = 0;
  let chunkCapExceeded = false;
  const MediaRecorderCtor = safeReadGlobal("MediaRecorder") as (new (s: MediaStream, opts?: MediaRecorderOptions) => MediaRecorder) | undefined;
  if (typeof MediaRecorderCtor !== "function") {
    stopTracks();
    throw new Error("MediaRecorder is not available in this browser.");
  }
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorderCtor(stream, mimeType ? { mimeType } : undefined);
  } catch {
    try {
      recorder = new MediaRecorderCtor(stream);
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
    const rawAudioCtx = safeReadGlobal("AudioContext");
    const AudioCtxCtor = (
      typeof rawAudioCtx === "function" ? rawAudioCtx : safeReadGlobal("webkitAudioContext")
    ) as (new () => AudioContext) | undefined;
    if (typeof AudioCtxCtor === "function") {
      audioCtx = new AudioCtxCtor();
      if (typeof audioCtx.resume === "function") {
        try {
          void Promise.resolve(audioCtx.resume()).catch(() => undefined);
        } catch {
          /* ignore sync resume throw; keep analyser alive */
        }
      }
      source = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
    }
  } catch {
    // Level meter is optional; clean up any partial AudioContext and continue recording.
    closeAudioGraph();
  }

  let cleanedUp = false;
  let cancelled = false;
  let recorderError: Error | null = null;
  let finishedResult: { blob: Blob; mime: string } | null = null;
  let stopTimer: ReturnType<typeof setTimeout> | null = null;
  let stopResolve: ((value: { blob: Blob; mime: string }) => void) | null = null;
  let stopReject: ((reason?: unknown) => void) | null = null;
  let stopPromise: Promise<{ blob: Blob; mime: string }> | null = null;

  const safeRecorderState = (): RecordingState | "inactive" => {
    try {
      return recorder.state;
    } catch {
      return "inactive";
    }
  };

  const resolveMime = (): string => {
    try {
      const recMime = typeof recorder.mimeType === "string" ? clampMime(recorder.mimeType) : "";
      if (recMime) return recMime;
    } catch {
      /* ignore */
    }
    return mimeType || "audio/webm";
  };

  const detachRecorderHandlers = () => {
    try {
      recorder.ondataavailable = null;
    } catch {
      /* ignore */
    }
    try {
      recorder.onstop = null;
    } catch {
      /* ignore */
    }
    try {
      recorder.onerror = null;
    } catch {
      /* ignore */
    }
  };

  const resetChunks = () => {
    chunks.length = 0;
    totalChunkBytes = 0;
    chunkCapExceeded = false;
  };

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    stopTracks();
    closeAudioGraph();
  };

  const finalizeBlob = (mime: string, empty: boolean): Blob => {
    const parts = empty ? [] : chunks.splice(0, chunks.length);
    resetChunks();
    cleanup();
    return new Blob(parts, { type: mime });
  };

  const clearStopWaiter = () => {
    if (stopTimer !== null) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
    stopResolve = null;
    stopReject = null;
    stopPromise = null;
  };

  try {
    recorder.ondataavailable = (event) => {
      if (cancelled || chunkCapExceeded) return;
      try {
        const dataPart = event?.data;
        if (!dataPart) return;
        const partSize = dataPart.size;
        if (typeof partSize !== "number" || !Number.isFinite(partSize) || partSize <= 0) return;
        if (
          chunks.length >= MAX_DICTATION_CHUNKS ||
          totalChunkBytes + partSize > MAX_DICTATION_AUDIO_BYTES
        ) {
          chunkCapExceeded = true;
          return;
        }
        chunks.push(dataPart);
        totalChunkBytes += partSize;
      } catch {
        /* ignore hostile BlobEvent getters */
      }
    };

    recorder.onstop = () => {
      const mime = resolveMime();
      const resolve = stopResolve;
      const reject = stopReject;
      clearStopWaiter();
      detachRecorderHandlers();
      let blob: Blob;
      try {
        blob = finalizeBlob(mime, cancelled);
      } catch (error) {
        const err = error instanceof Error ? error : new Error("Dictation recording failed.");
        if (reject) {
          reject(err);
        } else if (!cancelled) {
          recorderError = err;
        }
        return;
      }
      if (resolve) {
        resolve({ blob, mime });
      } else if (!cancelled) {
        finishedResult = { blob, mime };
      }
    };

    recorder.onerror = (event) => {
      const reject = stopReject;
      clearStopWaiter();
      detachRecorderHandlers();
      resetChunks();
      cleanup();
      let err: Error = new Error("Dictation recording failed.");
      try {
        const rawErr = (event as { error?: unknown } | null)?.error;
        if (rawErr instanceof Error) err = rawErr;
      } catch {
        /* ignore hostile error event getters */
      }
      if (reject) {
        reject(err);
      } else if (!cancelled) {
        recorderError = err;
      }
    };
  } catch (error) {
    detachRecorderHandlers();
    resetChunks();
    cleanup();
    throw error;
  }

  return {
    stream,
    start: async () => {
      if (cancelled || cleanedUp) {
        throw new Error("Dictation recorder has been stopped or cancelled.");
      }
      if (stopPromise) {
        throw new Error("Dictation recorder is currently stopping.");
      }
      if (safeRecorderState() === "recording") return;
      resetChunks();
      try {
        recorder.start(250);
      } catch (error) {
        detachRecorderHandlers();
        resetChunks();
        cleanup();
        throw error;
      }
    },
    stop: () => {
      if (stopPromise) return stopPromise;
      if (cancelled || cleanedUp || safeRecorderState() === "inactive") {
        if (recorderError && !cancelled) {
          const err = recorderError;
          recorderError = null;
          finishedResult = null;
          resetChunks();
          detachRecorderHandlers();
          cleanup();
          return Promise.reject(err);
        }
        if (!cancelled && finishedResult) {
          const res = finishedResult;
          finishedResult = null;
          resetChunks();
          detachRecorderHandlers();
          cleanup();
          return Promise.resolve(res);
        }
        const mime = resolveMime();
        finishedResult = null;
        detachRecorderHandlers();
        try {
          const blob = finalizeBlob(mime, cancelled);
          return Promise.resolve({ blob, mime });
        } catch (error) {
          return Promise.reject(error instanceof Error ? error : new Error("Dictation recording failed."));
        }
      }
      let settled = false;
      const pending = new Promise<{ blob: Blob; mime: string }>((resolve, reject) => {
        stopResolve = (value) => {
          settled = true;
          resolve(value);
        };
        stopReject = (reason) => {
          settled = true;
          reject(reason);
        };
        try {
          recorder.stop();
        } catch (error) {
          settled = true;
          clearStopWaiter();
          detachRecorderHandlers();
          resetChunks();
          cleanup();
          reject(error);
          return;
        }
        if (!settled) {
          stopTimer = setTimeout(() => {
            const mime = resolveMime();
            const res = stopResolve;
            const rej = stopReject;
            clearStopWaiter();
            detachRecorderHandlers();
            try {
              const blob = finalizeBlob(mime, cancelled);
              res?.({ blob, mime });
            } catch (error) {
              rej?.(error instanceof Error ? error : new Error("Dictation recording failed."));
            }
          }, stopTimeoutMs);
          (stopTimer as { unref?: () => void } | null)?.unref?.();
        }
      });
      if (!settled) {
        stopPromise = pending;
      }
      return pending;
    },
    cancel: () => {
      cancelled = true;
      recorderError = null;
      finishedResult = null;
      resetChunks();
      const resolve = stopResolve;
      clearStopWaiter();
      detachRecorderHandlers();
      try {
        if (safeRecorderState() !== "inactive") recorder.stop();
      } catch {
        /* ignore */
      }
      cleanup();
      if (resolve) {
        const mime = resolveMime();
        resolve({ blob: new Blob([], { type: mime }), mime });
      }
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
        const sample = data[i];
        const v = Number.isFinite(sample) ? (sample! - 128) / 128 : 0;
        sum += v * v;
      }
      const level = Math.sqrt(sum / data.length) * 4;
      if (!Number.isFinite(level) || level <= 0) return 0;
      return Math.min(1, level);
    },
  };
}
