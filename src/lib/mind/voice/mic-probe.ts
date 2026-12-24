/** Preflight mic checks and getUserMedia error mapping (no MediaStream kept). */

import { stripControlChars } from "./limits.ts";

export type MicPreflightResult =
  | { ok: true }
  | { ok: false; error: string; code: "unavailable" | "no_device" | "denied" | "not_found" | "not_readable" | "other" };

function extractErrorMessage(caught: unknown): string {
  if (caught instanceof Error) {
    return stripControlChars(caught.message).trim();
  }
  if (typeof caught === "string") {
    return stripControlChars(caught).trim();
  }
  if (caught && typeof caught === "object" && "message" in caught) {
    const raw = (caught as { message?: unknown }).message;
    if (typeof raw === "string") return stripControlChars(raw).trim();
  }
  return "";
}

function stopStreamTracks(stream: MediaStream | null | undefined): void {
  if (!stream || typeof stream.getTracks !== "function") return;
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
    enumerateDevices ??
    (() => {
      const mediaDevices = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
      if (!mediaDevices?.enumerateDevices) return Promise.resolve([] as MediaDeviceInfo[]);
      return mediaDevices.enumerateDevices();
    });
  try {
    const devices = await enumerate();
    return Array.isArray(devices) && devices.some((d) => Boolean(d && d.kind === "audioinput"));
  } catch {
    return false;
  }
}

export function mapGetUserMediaError(caught: unknown): MicPreflightResult {
  const name =
    caught && typeof caught === "object" && "name" in caught && typeof (caught as { name?: unknown }).name === "string"
      ? stripControlChars((caught as { name: string }).name).trim()
      : "";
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

/**
 * Fail fast when no audioinput exists; otherwise open+close a short getUserMedia probe.
 * Avoids hanging 10s when the box has zero capture devices.
 */
export async function probeMicrophone(options?: {
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  signal?: AbortSignal;
}): Promise<MicPreflightResult> {
  if (options?.signal?.aborted) {
    return { ok: false, code: "other", error: "Microphone check was cancelled." };
  }
  const mediaDevices = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  if (!options?.getUserMedia && !mediaDevices?.getUserMedia) {
    return { ok: false, code: "unavailable", error: "Microphone access is not available in this browser." };
  }
  const hasInput = await hasAudioInputDevice(options?.enumerateDevices);
  if (options?.signal?.aborted) {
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
    options?.getUserMedia ??
    ((constraints: MediaStreamConstraints) => mediaDevices!.getUserMedia(constraints));
  try {
    const stream = await getUserMedia({ audio: true, video: false });
    stopStreamTracks(stream);
    if (options?.signal?.aborted) {
      return { ok: false, code: "other", error: "Microphone check was cancelled." };
    }
    return { ok: true };
  } catch (caught) {
    if (options?.signal?.aborted) {
      return { ok: false, code: "other", error: "Microphone check was cancelled." };
    }
    return mapGetUserMediaError(caught);
  }
}
