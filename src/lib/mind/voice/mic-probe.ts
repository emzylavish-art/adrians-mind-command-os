/** Preflight mic checks and getUserMedia error mapping (no MediaStream kept). */

import { stripControlChars } from "./limits.ts";

export type MicPreflightResult =
  | { ok: true }
  | { ok: false; error: string; code: "unavailable" | "no_device" | "denied" | "not_found" | "not_readable" | "other" };

function safeReadNavigatorMediaDevices(): MediaDevices | undefined {
  try {
    return typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  } catch {
    return undefined;
  }
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  if (!signal || typeof signal !== "object") return false;
  try {
    return signal.aborted === true;
  } catch {
    return false;
  }
}

function extractErrorName(caught: unknown): string {
  if (!caught || typeof caught !== "object") return "";
  try {
    const raw = (caught as { name?: unknown }).name;
    return typeof raw === "string" ? stripControlChars(raw).trim() : "";
  } catch {
    return "";
  }
}

function extractErrorMessage(caught: unknown): string {
  if (typeof caught === "string") {
    return stripControlChars(caught).trim();
  }
  if (caught && typeof caught === "object") {
    try {
      const raw = (caught as { message?: unknown }).message;
      if (typeof raw === "string") return stripControlChars(raw).trim();
    } catch {
      return "";
    }
  }
  return "";
}

function stopStreamTracks(stream: MediaStream | null | undefined): void {
  if (!stream || typeof stream !== "object" || typeof stream.getTracks !== "function") return;
  let tracks: MediaStreamTrack[];
  try {
    tracks = stream.getTracks();
  } catch {
    return;
  }
  if (!Array.isArray(tracks)) return;
  for (const track of tracks) {
    try {
      track?.stop?.();
    } catch {
      // Continue stopping remaining tracks.
    }
  }
}

export async function hasAudioInputDevice(
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>,
): Promise<boolean> {
  const enumerate =
    typeof enumerateDevices === "function"
      ? enumerateDevices
      : () => {
          const mediaDevices = safeReadNavigatorMediaDevices();
          if (!mediaDevices || typeof mediaDevices.enumerateDevices !== "function") {
            return Promise.resolve([] as MediaDeviceInfo[]);
          }
          return mediaDevices.enumerateDevices();
        };
  try {
    const devices = await enumerate();
    if (!Array.isArray(devices)) return false;
    for (const d of devices) {
      if (!d || typeof d !== "object") continue;
      try {
        if (d.kind === "audioinput") return true;
      } catch {
        // Ignore hostile device entries and continue scanning.
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function mapGetUserMediaError(caught: unknown): MicPreflightResult {
  const name = extractErrorName(caught);
  const message = extractErrorMessage(caught);
  if (
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    name === "SecurityError" ||
    /permission|notallowed|denied/i.test(message)
  ) {
    return {
      ok: false,
      code: "denied",
      error: "Microphone permission was denied. Allow mic access in the browser, then Retry.",
    };
  }
  if (
    name === "NotFoundError" ||
    name === "DevicesNotFoundError" ||
    /notfound|no device|requested device not found/i.test(message)
  ) {
    return {
      ok: false,
      code: "not_found",
      error: "No microphone found. Connect a mic (or use ?voiceTestAudio=hello in local preview), then Retry.",
    };
  }
  if (
    name === "NotReadableError" ||
    name === "TrackStartError" ||
    /notreadable|track.*start|could not start/i.test(message)
  ) {
    return {
      ok: false,
      code: "not_readable",
      error: "Microphone is busy or unreadable. Close other apps using the mic, then Retry.",
    };
  }
  return { ok: false, code: "other", error: message || "Microphone could not be opened." };
}

const PROBE_ABORTED = Symbol("probe_aborted");

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | typeof PROBE_ABORTED> {
  if (!signal || typeof signal !== "object") return promise;
  if (isSignalAborted(signal)) return Promise.resolve(PROBE_ABORTED);
  if (typeof signal.addEventListener !== "function") return promise;
  let onAbort: (() => void) | null = null;
  const abortPromise = new Promise<typeof PROBE_ABORTED>((resolve) => {
    onAbort = () => resolve(PROBE_ABORTED);
    try {
      signal.addEventListener("abort", onAbort, { once: true });
    } catch {
      onAbort = null;
    }
  });
  return Promise.race([promise, abortPromise]).finally(() => {
    if (onAbort && typeof signal.removeEventListener === "function") {
      try {
        signal.removeEventListener("abort", onAbort);
      } catch {
        // Ignore hostile removeEventListener.
      }
      onAbort = null;
    }
  });
}

/**
 * Fail fast when no audioinput exists; otherwise open+close a short getUserMedia probe.
 * Avoids hanging 10s when the box has zero capture devices.
 */
export async function probeMicrophone(options?: {
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  signal?: AbortSignal;
}): Promise<MicPreflightResult> {
  const opts = options && typeof options === "object" ? options : undefined;
  const signal = opts?.signal;
  if (isSignalAborted(signal)) {
    return { ok: false, code: "other", error: "Microphone check was cancelled." };
  }
  const mediaDevices = safeReadNavigatorMediaDevices();
  const customGetUserMedia = typeof opts?.getUserMedia === "function" ? opts.getUserMedia : undefined;
  if (!customGetUserMedia && (!mediaDevices || typeof mediaDevices.getUserMedia !== "function")) {
    return { ok: false, code: "unavailable", error: "Microphone access is not available in this browser." };
  }
  const hasInput = await raceWithSignal(hasAudioInputDevice(opts?.enumerateDevices), signal);
  if (hasInput === PROBE_ABORTED || isSignalAborted(signal)) {
    return { ok: false, code: "other", error: "Microphone check was cancelled." };
  }
  if (!hasInput) {
    return {
      ok: false,
      code: "no_device",
      error: "No microphone found. Connect a mic (or use ?voiceTestAudio=hello in local preview), then Retry.",
    };
  }
  const getUserMedia =
    customGetUserMedia ??
    ((constraints: MediaStreamConstraints) => mediaDevices!.getUserMedia(constraints));
  const streamPromise = Promise.resolve().then(() => getUserMedia({ audio: true, video: false }));
  // Ensure any late-resolving stream after abort still has its tracks stopped immediately.
  void streamPromise.then(
    (s) => {
      if (isSignalAborted(signal)) stopStreamTracks(s);
    },
    () => undefined,
  );
  try {
    const stream = await raceWithSignal(streamPromise, signal);
    if (stream === PROBE_ABORTED || isSignalAborted(signal)) {
      if (stream !== PROBE_ABORTED) stopStreamTracks(stream);
      return { ok: false, code: "other", error: "Microphone check was cancelled." };
    }
    if (!stream || typeof stream !== "object") {
      return { ok: false, code: "other", error: "Microphone returned no audio stream." };
    }
    stopStreamTracks(stream);
    return { ok: true };
  } catch (caught) {
    if (isSignalAborted(signal)) {
      return { ok: false, code: "other", error: "Microphone check was cancelled." };
    }
    return mapGetUserMediaError(caught);
  }
}
