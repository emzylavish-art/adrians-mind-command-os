/** Preflight mic checks and getUserMedia error mapping (no MediaStream kept). */

import { clampWithoutSplitSurrogate, stripControlChars } from "./limits.ts";

export type MicPreflightResult =
  | { ok: true }
  | { ok: false; error: string; code: "unavailable" | "no_device" | "denied" | "not_found" | "not_readable" | "other" };

export const MAX_MIC_ERROR_RAW_CHARS = 4_096;
export const MAX_MIC_ERROR_NAME_CHARS = 128;
export const MAX_MIC_ERROR_MESSAGE_CHARS = 300;

const MAX_ENUMERATED_DEVICES = 256;
const MAX_STREAM_TRACKS = 64;

function freezeResult<T extends MicPreflightResult>(res: T): T {
  return Object.freeze(res);
}

function safeReadProp<T>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return (obj as Record<string, unknown>)[key] as T | undefined;
  } catch {
    return undefined;
  }
}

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
    if (typeof raw !== "string") return "";
    const bounded = clampWithoutSplitSurrogate(raw, MAX_MIC_ERROR_NAME_CHARS);
    return stripControlChars(bounded).trim();
  } catch {
    return "";
  }
}

function extractErrorMessage(caught: unknown): string {
  let raw: unknown;
  if (typeof caught === "string") {
    raw = caught;
  } else if (caught && typeof caught === "object") {
    try {
      raw = (caught as { message?: unknown }).message;
    } catch {
      return "";
    }
  }
  if (typeof raw !== "string") return "";
  const bounded = clampWithoutSplitSurrogate(raw, MAX_MIC_ERROR_RAW_CHARS);
  return stripControlChars(bounded).trim();
}

function stopStreamTracks(stream: MediaStream | null | undefined): void {
  const getTracks = safeReadProp<unknown>(stream, "getTracks");
  if (typeof getTracks !== "function") return;
  let tracks: unknown;
  try {
    tracks = (getTracks as (this: MediaStream) => MediaStreamTrack[]).call(stream as MediaStream);
  } catch {
    return;
  }
  if (!Array.isArray(tracks)) return;
  const limit = Math.min(tracks.length, MAX_STREAM_TRACKS);
  for (let i = 0; i < limit; i++) {
    let track: unknown;
    try {
      if (!(i in tracks)) continue;
      track = tracks[i];
    } catch {
      continue;
    }
    const stop = safeReadProp<unknown>(track, "stop");
    if (typeof stop !== "function") continue;
    try {
      (stop as (this: MediaStreamTrack) => void).call(track as MediaStreamTrack);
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
          const nativeEnumerate = safeReadProp<unknown>(mediaDevices, "enumerateDevices");
          if (typeof nativeEnumerate !== "function") {
            return Promise.resolve([] as MediaDeviceInfo[]);
          }
          return (nativeEnumerate as (this: MediaDevices) => Promise<MediaDeviceInfo[]>).call(
            mediaDevices as MediaDevices,
          );
        };
  try {
    const devices = await enumerate();
    if (!Array.isArray(devices)) return false;
    const limit = Math.min(devices.length, MAX_ENUMERATED_DEVICES);
    for (let i = 0; i < limit; i++) {
      try {
        if (!(i in devices)) continue;
        const d = devices[i];
        if (!d || typeof d !== "object") continue;
        if (d.kind === "audioinput") return true;
      } catch {
        // Ignore hostile device entries/getters and continue scanning.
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
    return freezeResult({
      ok: false,
      code: "denied",
      error: "Microphone permission was denied. Allow mic access in the browser, then Retry.",
    });
  }
  if (
    name === "NotFoundError" ||
    name === "DevicesNotFoundError" ||
    /notfound|no device|requested device not found/i.test(message)
  ) {
    return freezeResult({
      ok: false,
      code: "not_found",
      error: "No microphone found. Connect a mic (or use ?voiceTestAudio=hello in local preview), then Retry.",
    });
  }
  if (
    name === "NotReadableError" ||
    name === "TrackStartError" ||
    /notreadable|track.*start|could not start/i.test(message)
  ) {
    return freezeResult({
      ok: false,
      code: "not_readable",
      error: "Microphone is busy or unreadable. Close other apps using the mic, then Retry.",
    });
  }
  const safeMsg = clampWithoutSplitSurrogate(message, MAX_MIC_ERROR_MESSAGE_CHARS);
  return freezeResult({ ok: false, code: "other", error: safeMsg || "Microphone could not be opened." });
}

const PROBE_ABORTED = Symbol("probe_aborted");

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | typeof PROBE_ABORTED> {
  if (!signal || typeof signal !== "object") return promise;
  if (isSignalAborted(signal)) return Promise.resolve(PROBE_ABORTED);
  const addListener = safeReadProp<unknown>(signal, "addEventListener");
  if (typeof addListener !== "function") return promise;
  let onAbort: (() => void) | null = null;
  const abortPromise = new Promise<typeof PROBE_ABORTED>((resolve) => {
    onAbort = () => resolve(PROBE_ABORTED);
    try {
      (addListener as AbortSignal["addEventListener"]).call(signal, "abort", onAbort, { once: true });
      if (isSignalAborted(signal)) {
        resolve(PROBE_ABORTED);
      }
    } catch {
      onAbort = null;
    }
  });
  return Promise.race([promise, abortPromise]).finally(() => {
    if (onAbort) {
      const removeListener = safeReadProp<unknown>(signal, "removeEventListener");
      if (typeof removeListener === "function") {
        try {
          (removeListener as AbortSignal["removeEventListener"]).call(signal, "abort", onAbort);
        } catch {
          // Ignore hostile removeEventListener.
        }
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
  const signal = safeReadProp<AbortSignal>(options, "signal");
  if (isSignalAborted(signal)) {
    return freezeResult({ ok: false, code: "other", error: "Microphone check was cancelled." });
  }
  const mediaDevices = safeReadNavigatorMediaDevices();
  const rawCustomGetUserMedia = safeReadProp<unknown>(options, "getUserMedia");
  const customGetUserMedia =
    typeof rawCustomGetUserMedia === "function"
      ? (rawCustomGetUserMedia as (constraints: MediaStreamConstraints) => Promise<MediaStream>)
      : undefined;
  const nativeGetUserMedia = !customGetUserMedia ? safeReadProp<unknown>(mediaDevices, "getUserMedia") : undefined;
  if (!customGetUserMedia && typeof nativeGetUserMedia !== "function") {
    return freezeResult({
      ok: false,
      code: "unavailable",
      error: "Microphone access is not available in this browser.",
    });
  }
  const rawEnumerate = safeReadProp<unknown>(options, "enumerateDevices");
  const enumerateDevices =
    typeof rawEnumerate === "function" ? (rawEnumerate as () => Promise<MediaDeviceInfo[]>) : undefined;
  const hasInput = await raceWithSignal(hasAudioInputDevice(enumerateDevices), signal);
  if (hasInput === PROBE_ABORTED || isSignalAborted(signal)) {
    return freezeResult({ ok: false, code: "other", error: "Microphone check was cancelled." });
  }
  if (!hasInput) {
    return freezeResult({
      ok: false,
      code: "no_device",
      error: "No microphone found. Connect a mic (or use ?voiceTestAudio=hello in local preview), then Retry.",
    });
  }
  const getUserMedia =
    customGetUserMedia ??
    ((constraints: MediaStreamConstraints) =>
      (nativeGetUserMedia as (this: MediaDevices, c: MediaStreamConstraints) => Promise<MediaStream>).call(
        mediaDevices as MediaDevices,
        constraints,
      ));
  let probeAborted = false;
  const streamPromise = Promise.resolve().then(() => getUserMedia({ audio: true, video: false }));
  // Ensure any late-resolving stream after abort still has its tracks stopped immediately.
  void streamPromise.then(
    (s) => {
      if (probeAborted || isSignalAborted(signal)) stopStreamTracks(s);
    },
    () => undefined,
  );
  try {
    const stream = await raceWithSignal(streamPromise, signal);
    if (stream === PROBE_ABORTED || isSignalAborted(signal)) {
      probeAborted = true;
      if (stream !== PROBE_ABORTED) stopStreamTracks(stream);
      return freezeResult({ ok: false, code: "other", error: "Microphone check was cancelled." });
    }
    if (!stream || typeof stream !== "object") {
      return freezeResult({ ok: false, code: "other", error: "Microphone returned no audio stream." });
    }
    stopStreamTracks(stream);
    return freezeResult({ ok: true });
  } catch (caught) {
    if (probeAborted || isSignalAborted(signal)) {
      return freezeResult({ ok: false, code: "other", error: "Microphone check was cancelled." });
    }
    return mapGetUserMediaError(caught);
  }
}
