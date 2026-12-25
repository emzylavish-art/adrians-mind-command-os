/**
 * Camera / screen frame capture for live-voice bar.
 * One frame in flight at a time; stop tracks on toggle-off.
 */
import {
  beginFrame,
  createFrameGate,
  endFrame,
  SCREEN_FRAME_INTERVAL_MS,
  type FrameGate,
} from "../../../lib/mind/voice-live/attachments.ts";

export type FrameSink = (jpegBase64: string) => Promise<void> | void;

export type FrameStreamHandle = {
  stop: () => void;
  active: () => boolean;
  gate: FrameGate;
};

export type StartMediaFrameStreamOptions = {
  onEnded?: () => void;
};

export type CaptureCameraOptions = {
  warmupMs?: number;
};

export type SampleVideoFramesOptions = {
  loadTimeoutMs?: number;
  seekTimeoutMs?: number;
};

const MAX_TIMER_MS = 2_147_483_647;

function clampTimerMs(value: number | undefined, fallback: number, min: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(MAX_TIMER_MS, Math.max(min, Math.floor(value)));
}

function getErrorName(caught: unknown): string {
  if (typeof caught === "object" && caught !== null && "name" in caught) {
    const name = (caught as { name?: unknown }).name;
    if (typeof name === "string") return name;
  }
  return "";
}

function stopStreamTracks(stream: MediaStream | null | undefined): void {
  if (!stream || typeof stream.getTracks !== "function") return;
  let tracks: MediaStreamTrack[] = [];
  try {
    tracks = stream.getTracks() ?? [];
  } catch {
    return;
  }
  for (const track of tracks) {
    try {
      track?.stop?.();
    } catch {
      /* ignore */
    }
  }
}

function detachVideo(video: HTMLVideoElement | null | undefined, clearSrc = false): void {
  if (!video) return;
  try {
    video.pause();
  } catch {
    /* ignore */
  }
  try {
    video.onloadeddata = null;
    video.onerror = null;
  } catch {
    /* ignore */
  }
  try {
    video.srcObject = null;
  } catch {
    /* ignore */
  }
  if (clearSrc) {
    try {
      video.removeAttribute?.("src");
    } catch {
      /* ignore */
    }
    try {
      video.src = "";
    } catch {
      /* ignore */
    }
    try {
      video.load?.();
    } catch {
      /* ignore */
    }
  }
}

function canvasJpeg(video: HTMLVideoElement, quality = 0.7): string | null {
  const w = video.videoWidth || 0;
  const h = video.videoHeight || 0;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  const safeQuality = Number.isFinite(quality) ? Math.min(1, Math.max(0, quality)) : 0.7;
  try {
    const canvas = document.createElement("canvas");
    const max = 1280;
    const scale = Math.min(1, max / Math.max(w, h));
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", safeQuality);
    const comma = dataUrl.indexOf(",");
    return comma >= 0 ? dataUrl.slice(comma + 1) : null;
  } catch {
    return null;
  }
}

function getWatchedTracks(stream: MediaStream | null | undefined): MediaStreamTrack[] {
  if (!stream) return [];
  try {
    if (typeof stream.getVideoTracks === "function") {
      const videoTracks = stream.getVideoTracks() ?? [];
      if (videoTracks.length > 0) return videoTracks;
    }
  } catch {
    /* ignore and fall back to getTracks */
  }
  try {
    if (typeof stream.getTracks === "function") {
      return stream.getTracks() ?? [];
    }
  } catch {
    /* ignore */
  }
  return [];
}

export async function startMediaFrameStream(
  stream: MediaStream,
  onFrame: FrameSink,
  intervalMs = SCREEN_FRAME_INTERVAL_MS,
  options?: StartMediaFrameStreamOptions,
): Promise<FrameStreamHandle> {
  const gate = createFrameGate();
  let video: HTMLVideoElement;
  try {
    video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
  } catch (err) {
    stopStreamTracks(stream);
    throw err;
  }

  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const watchedTracks = getWatchedTracks(stream);

  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
    for (const track of watchedTracks) {
      try {
        track.removeEventListener?.("ended", handleTrackEnded);
      } catch {
        /* ignore */
      }
    }
    detachVideo(video);
    stopStreamTracks(stream);
  };

  const handleTrackEnded = () => {
    if (stopped) return;
    cleanup();
    try {
      options?.onEnded?.();
    } catch {
      /* ignore */
    }
  };

  for (const track of watchedTracks) {
    try {
      track.addEventListener?.("ended", handleTrackEnded);
    } catch {
      /* ignore */
    }
  }

  try {
    await Promise.resolve(video.play());
  } catch {
    /* ignore autoplay / non-Promise / sync play failures */
  }

  const allTracksEnded =
    watchedTracks.length > 0 && watchedTracks.every((track) => track.readyState === "ended");
  if (stopped || allTracksEnded) {
    const notifyEnded = !stopped && allTracksEnded;
    cleanup();
    if (notifyEnded) {
      try {
        options?.onEnded?.();
      } catch {
        /* ignore */
      }
    }
    return {
      gate,
      active: () => false,
      stop: cleanup,
    };
  }

  const tick = async () => {
    if (stopped) return;
    if (!beginFrame(gate)) return;
    try {
      const b64 = canvasJpeg(video);
      if (b64 && !stopped) await onFrame(b64);
    } catch {
      /* keep frame gate healthy and avoid unhandled rejections */
    } finally {
      endFrame(gate);
    }
  };

  timer = setInterval(() => {
    void tick();
  }, clampTimerMs(intervalMs, SCREEN_FRAME_INTERVAL_MS, 500));
  void tick();

  return {
    gate,
    active: () => !stopped,
    stop: cleanup,
  };
}

/** Snapshot one JPEG from getUserMedia camera (attach menu Camera). */
export async function captureCameraJpeg(
  options?: CaptureCameraOptions,
): Promise<{ ok: true; base64: string } | { ok: false; error: string }> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return { ok: false, error: "Camera is not available in this browser." };
  }
  const warmupMs = clampTimerMs(options?.warmupMs, 250, 0);
  let stream: MediaStream | null = null;
  let video: HTMLVideoElement | null = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user" },
      audio: false,
    });
    video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    if (warmupMs > 0) {
      await new Promise((r) => setTimeout(r, warmupMs));
    }
    const b64 = canvasJpeg(video, 0.85);
    if (!b64) return { ok: false, error: "Could not capture a camera frame." };
    return { ok: true, base64: b64 };
  } catch (caught) {
    const name = getErrorName(caught);
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      return { ok: false, error: "Camera permission was denied." };
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return { ok: false, error: "No camera was found." };
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      return { ok: false, error: "Camera is busy or already in use." };
    }
    if (name === "AbortError" || name === "NotSupportedError") {
      return { ok: false, error: "Camera capture was cancelled." };
    }
    return { ok: false, error: "Camera capture failed." };
  } finally {
    detachVideo(video);
    stopStreamTracks(stream);
  }
}

export async function openCameraStream(): Promise<{ ok: true; stream: MediaStream } | { ok: false; error: string }> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return { ok: false, error: "Camera is not available in this browser." };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    return { ok: true, stream };
  } catch (caught) {
    const name = getErrorName(caught);
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      return { ok: false, error: "Camera permission was denied." };
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return { ok: false, error: "No camera was found." };
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      return { ok: false, error: "Camera is busy or already in use." };
    }
    if (name === "AbortError") return { ok: false, error: "Camera was cancelled." };
    return { ok: false, error: "Could not open the camera." };
  }
}

export async function openScreenStream(): Promise<{ ok: true; stream: MediaStream } | { ok: false; error: string }> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) {
    return { ok: false, error: "Screen share was cancelled or isn't available." };
  }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    return { ok: true, stream };
  } catch (caught) {
    const name = getErrorName(caught);
    if (name === "NotAllowedError" || name === "AbortError") {
      return { ok: false, error: "Screen share was cancelled or isn't available." };
    }
    return { ok: false, error: "Screen share was cancelled or isn't available." };
  }
}

/** Sample up to maxFrames from a video File at ~1 fps. */
export async function sampleVideoFrames(
  file: File,
  maxFrames: number,
  options?: SampleVideoFramesOptions,
): Promise<{ ok: true; frames: string[] } | { ok: false; error: string }> {
  const loadTimeoutMs = clampTimerMs(options?.loadTimeoutMs, 10_000, 50);
  const seekTimeoutMs = clampTimerMs(options?.seekTimeoutMs, 5_000, 50);
  let url: string | null = null;
  let video: HTMLVideoElement | null = null;
  try {
    url = URL.createObjectURL(file);
    const el = document.createElement("video");
    video = el;
    el.muted = true;
    el.playsInline = true;
    el.preload = "auto";

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        el.onloadeddata = null;
        el.onerror = null;
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(() => finish(new Error("video load timeout")), loadTimeoutMs);
      el.onloadeddata = () => finish();
      el.onerror = () => finish(new Error("bad video"));
      try {
        el.src = url;
      } catch (err) {
        finish(err instanceof Error ? err : new Error("bad video"));
      }
    });

    const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 1;
    const cappedMax = Math.max(1, Math.floor(Number.isFinite(maxFrames) ? maxFrames : 1));
    const count = Math.max(1, Math.min(cappedMax, Math.ceil(duration)));
    const frames: string[] = [];

    for (let i = 0; i < count; i++) {
      const targetTime = Math.max(0, Math.min(Math.max(0, duration - 0.05), (i + 0.5) * (duration / count)));
      if (Math.abs((el.currentTime || 0) - targetTime) >= 0.001) {
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const done = (err?: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            el.removeEventListener("seeked", onSeeked);
            el.removeEventListener("error", onError);
            if (err) reject(err);
            else resolve();
          };
          const onSeeked = () => done();
          const onError = () => done(new Error("video seek error"));
          const timer = setTimeout(() => done(new Error("video seek timeout")), seekTimeoutMs);
          el.addEventListener("seeked", onSeeked);
          el.addEventListener("error", onError);
          try {
            el.currentTime = targetTime;
          } catch (err) {
            done(err instanceof Error ? err : new Error("video seek error"));
          }
        });
      }
      const b64 = canvasJpeg(el, 0.7);
      if (b64) frames.push(b64);
    }

    if (!frames.length) return { ok: false, error: "Could not sample frames from that video." };
    return { ok: true, frames };
  } catch {
    return { ok: false, error: "Could not read that video file." };
  } finally {
    detachVideo(video, true);
    if (url) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
    }
  }
}

export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error("read failed"));
    reader.onabort = () => reject(new Error("read aborted"));
    reader.readAsDataURL(file);
  });
}

export function readTextFile(file: File, maxChars: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "");
      const limit = Number.isFinite(maxChars)
        ? Math.max(0, Math.floor(maxChars))
        : maxChars === Infinity
          ? text.length
          : 0;
      resolve(text.slice(0, limit));
    };
    reader.onerror = () => reject(new Error("read failed"));
    reader.onabort = () => reject(new Error("read aborted"));
    reader.readAsText(file);
  });
}
