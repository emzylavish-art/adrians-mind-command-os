/** MediaRecorder capture with timeslice chunks for Whisper Flow. */

import { WHISPER_FLOW_CHUNK_MS } from "./types.ts";
import { mapWhisperMicError, whisperFlowSupported } from "./errors.ts";

export type WhisperChunk = { blob: Blob; mime: string; sequence: number };

export type WhisperCapture = {
  start: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  stop: () => Promise<WhisperChunk | null>;
  cancel: () => void;
  getLevel: () => number;
  stream: MediaStream | null;
  mime: string;
};

export function preferredWhisperMime(): string {
  if (typeof MediaRecorder === "undefined") return "audio/webm";
  if (MediaRecorder.isTypeSupported("audio/webm;codecs=opus")) return "audio/webm;codecs=opus";
  if (MediaRecorder.isTypeSupported("audio/webm")) return "audio/webm";
  if (MediaRecorder.isTypeSupported("audio/mp4")) return "audio/mp4";
  return "audio/webm";
}

export async function createWhisperCapture(options?: {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  mimeType?: string;
  chunkMs?: number;
  stopTimeoutMs?: number;
  signal?: AbortSignal;
  onChunk?: (chunk: WhisperChunk) => void;
  onTrackEnded?: () => void;
  onError?: (message: string) => void;
}): Promise<WhisperCapture> {
  const support = whisperFlowSupported();
  if (!support.ok) throw new Error(support.error);
  const signal = options?.signal;
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const getUserMedia = options?.getUserMedia ?? ((constraints: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(constraints));
  let stream: MediaStream;
  try {
    stream = await getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
  } catch (err) {
    throw new Error(mapWhisperMicError(err));
  }
  // Permission requests cannot reliably be canceled by browsers. Release a late grant.
  const releaseTracks = () => {
    for (const track of stream.getTracks()) {
      try { track.stop(); } catch { /* already stopped */ }
    }
  };
  if (signal?.aborted) {
    releaseTracks();
    throw new DOMException("Aborted", "AbortError");
  }

  const mimeType = options?.mimeType || preferredWhisperMime();
  const chunkMs = options?.chunkMs ?? WHISPER_FLOW_CHUNK_MS;
  const pendingParts: BlobPart[] = [];
  let sequence = 0;
  let recorder: MediaRecorder;
  try {
    try { recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined); }
    catch { recorder = new MediaRecorder(stream); }
  } catch (error) {
    releaseTracks();
    throw error;
  }

  let audioCtx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  const data = new Uint8Array(256);
  try {
    audioCtx = new AudioContext();
    void audioCtx.resume().catch(() => {});
    const source = audioCtx.createMediaStreamSource(stream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
  } catch { /* level optional */ }

  let closed = false;
  let stopping = false;
  let stopPromise: Promise<WhisperChunk | null> | null = null;
  let settle: ((value: WhisperChunk | null) => void) | null = null;
  let rejectStop: ((error: Error) => void) | null = null;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const tracks = stream.getAudioTracks();
  function cleanup() {
    if (closed) return;
    closed = true;
    if (timeout !== undefined) clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
    for (const track of tracks) track.removeEventListener("ended", trackEnded);
    recorder.ondataavailable = null;
    recorder.onstop = null;
    recorder.onerror = null;
    releaseTracks();
    if (audioCtx) void audioCtx.close().catch(() => {});
    analyser = null;
  }
  function finish(value: WhisperChunk | null, error?: Error) {
    const resolve = settle;
    const reject = rejectStop;
    settle = null;
    rejectStop = null;
    cleanup();
    if (error) reject?.(error);
    else resolve?.(value);
  }
  function cancel() {
    if (closed) return;
    pendingParts.length = 0;
    // Detach callbacks before stopping: cancellation must never submit a final chunk.
    const active = recorder.state !== "inactive";
    finish(null);
    if (active) { try { recorder.stop(); } catch { /* best effort */ } }
  }
  function fail(message: string) {
    if (closed) return;
    const active = recorder.state !== "inactive";
    pendingParts.length = 0;
    finish(null, new Error(message));
    if (active) { try { recorder.stop(); } catch { /* best effort */ } }
    options?.onError?.(message);
  }
  function trackEnded() {
    if (closed) return;
    cancel();
    options?.onTrackEnded?.();
  }
  for (const track of tracks) track.addEventListener("ended", trackEnded);
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) { cancel(); throw new DOMException("Aborted", "AbortError"); }

  const flushChunk = (): WhisperChunk | null => {
    if (!pendingParts.length) return null;
    const mime = recorder.mimeType || mimeType || "audio/webm";
    const blob = new Blob(pendingParts, { type: mime });
    if (blob.size < 32) return null;
    pendingParts.length = 0;
    return { blob, mime, sequence: ++sequence };
  };
  recorder.ondataavailable = (event) => {
    if (closed) return;
    if (event.data && event.data.size > 0) pendingParts.push(event.data);
    if (!stopping && recorder.state === "recording") {
      const chunk = flushChunk();
      if (chunk) options?.onChunk?.(chunk);
    }
  };
  recorder.onstop = () => {
    if (closed) return;
    if (!stopping) {
      fail("The microphone recorder stopped unexpectedly.");
      return;
    }
    // The final chunk is returned to the caller exactly once, not also emitted.
    finish(flushChunk());
  };
  recorder.onerror = () => fail("The microphone recorder encountered an error.");

  return {
    stream,
    mime: mimeType,
    start: async () => {
      if (closed) throw new DOMException("Aborted", "AbortError");
      pendingParts.length = 0;
      sequence = 0;
      try { recorder.start(chunkMs); } catch (error) { cleanup(); throw error; }
    },
    pause: () => { if (!closed && recorder.state === "recording") recorder.pause(); },
    resume: () => { if (!closed && recorder.state === "paused") recorder.resume(); },
    stop: () => {
      if (stopPromise) return stopPromise;
      if (closed) return Promise.resolve(null);
      stopping = true;
      stopPromise = new Promise((resolve, reject) => {
        settle = resolve;
        rejectStop = reject;
        if (recorder.state === "inactive") { finish(flushChunk()); return; }
        timeout = setTimeout(() => {
          fail("The microphone recorder did not finish stopping.");
        }, options?.stopTimeoutMs ?? 4000);
        try { recorder.stop(); }
        catch { fail("The microphone recorder could not stop."); }
      });
      return stopPromise;
    },
    cancel,
    getLevel: () => {
      if (!analyser || closed || stopping || recorder.state !== "recording") return 0;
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
