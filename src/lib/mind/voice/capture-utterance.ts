/** One bounded microphone take for Speak. Tests inject getUserMedia and MediaRecorder. No provider calls. */

import { blobToBase64, preferredDictationMime } from "./dictation.ts";
import { speakCanceled, speakFailure, type SpeakCanceled, type SpeakFailure } from "./speak-failures.ts";

export type CaptureOk = { ok: true; audioBase64: string; mime: string };
export type CaptureResult = CaptureOk | SpeakFailure | SpeakCanceled;

type RecorderLike = {
  state: string;
  mimeType?: string;
  start: (timeslice?: number) => void;
  stop: () => void;
  ondataavailable: ((event: { data?: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
};

export async function captureSpeakUtterance(options?: {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  MediaRecorder?: new (stream: MediaStream, init?: MediaRecorderOptions) => MediaRecorder;
  signal?: AbortSignal;
  maxMs?: number;
  mimeType?: string;
}): Promise<CaptureResult> {
  if (options?.signal?.aborted) return speakCanceled();
  const getUserMedia =
    options?.getUserMedia ??
    ((constraints: MediaStreamConstraints) => {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        return Promise.reject(Object.assign(new Error("No microphone was found."), { name: "NotFoundError" }));
      }
      return navigator.mediaDevices.getUserMedia(constraints);
    });
  const signal = options?.signal;
  let stream: MediaStream | null;
  let cancelPermission: () => void = () => {};
  try {
    // getUserMedia cannot be aborted by the browser API. Return on cancellation,
    // and release any stream that arrives after the permission request was abandoned.
    const canceled = new Promise<null>((resolve) => {
      cancelPermission = () => resolve(null);
      signal?.addEventListener("abort", cancelPermission, { once: true });
    });
    const requested = getUserMedia({ audio: true, video: false }).then((granted) => {
      if (signal?.aborted) {
        granted.getTracks().forEach((track) => track.stop());
        return null;
      }
      return granted;
    });
    if (signal?.aborted) cancelPermission();
    stream = await Promise.race([requested, canceled]);
  } catch (error) {
    return signal?.aborted ? speakCanceled() : captureMicFailure(error);
  } finally {
    signal?.removeEventListener("abort", cancelPermission);
  }
  if (!stream) return speakCanceled();
  const captureStream = stream;
  let released = false;
  const releaseTracks = () => {
    if (released) return;
    released = true;
    captureStream.getTracks().forEach((track) => track.stop());
  };
  if (signal?.aborted) {
    releaseTracks();
    return speakCanceled();
  }
  const Recorder = options?.MediaRecorder ?? (typeof MediaRecorder !== "undefined" ? MediaRecorder : undefined);
  if (!Recorder) {
    releaseTracks();
    return speakFailure("mic_unusable");
  }
  const mimeType = options?.mimeType || preferredDictationMime();
  let recorder: RecorderLike;
  try {
    recorder = new Recorder(stream, mimeType ? { mimeType } : undefined) as unknown as RecorderLike;
  } catch {
    try {
      recorder = new Recorder(stream) as unknown as RecorderLike;
    } catch {
      releaseTracks();
      return speakFailure("mic_unusable");
    }
  }
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) chunks.push(event.data);
  };
  type Completion = "stopped" | "failed" | "canceled";
  let finish: (value: Completion) => void = () => {};
  const stopped = new Promise<Completion>((resolve) => { finish = resolve; });
  recorder.onstop = () => finish("stopped");
  recorder.onerror = () => {
    releaseTracks();
    finish("failed");
  };
  let stopDeadline: ReturnType<typeof setTimeout> | undefined;
  const requestStop = () => {
    // A recorder may become inactive or throw without ever emitting `stop`.
    // Never wait forever for the last data event with a live microphone.
    stopDeadline = setTimeout(() => {
      releaseTracks();
      finish("failed");
    }, 1000);
    try {
      if (recorder.state !== "inactive") recorder.stop();
    } catch {
      releaseTracks();
      finish("failed");
    }
  };
  const timer = setTimeout(requestStop, options?.maxMs ?? 6000);
  const onAbort = () => {
    // Discard the take and release the microphone immediately, even if the
    // recorder is unresponsive. An abort must not submit partial audio.
    finish("canceled");
    releaseTracks();
    try {
      if (recorder.state !== "inactive") recorder.stop();
    } catch {
      /* cancellation already settled */
    }
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  let completion: Completion;
  try {
    if (signal?.aborted) onAbort();
    else recorder.start(200);
    completion = await stopped;
  } catch {
    completion = "failed";
  } finally {
    clearTimeout(timer);
    if (stopDeadline !== undefined) clearTimeout(stopDeadline);
    signal?.removeEventListener("abort", onAbort);
    recorder.ondataavailable = null;
    recorder.onstop = null;
    recorder.onerror = null;
    releaseTracks();
  }
  if (signal?.aborted || completion === "canceled") return speakCanceled();
  if (completion === "failed") return speakFailure("mic_unusable");
  const mime = recorder.mimeType || chunks[0]?.type || mimeType;
  const blob = new Blob(chunks, { type: mime });
  if (blob.size < 32) return speakFailure("empty_transcript");
  const audioBase64 = await blobToBase64(blob);
  if (signal?.aborted) return speakCanceled();
  if (!audioBase64) return speakFailure("empty_transcript");
  return { ok: true, audioBase64, mime };
}

function captureMicFailure(error: unknown) {
  const name = error && typeof error === "object" && "name" in error ? String((error as { name?: string }).name) : "";
  if (name === "NotAllowedError" || name === "SecurityError") return speakFailure("mic_denied");
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return speakFailure("mic_missing");
  if (name === "NotReadableError" || name === "TrackStartError") return speakFailure("mic_busy");
  if (name === "OverconstrainedError" || name === "AbortError") return speakFailure("mic_unusable");
  return speakFailure("mic_unusable");
}
