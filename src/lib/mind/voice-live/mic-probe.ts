/**
 * Mic preflight for live voice (box has no physical mic).
 * Ideas credited to Voice Integration Bot mic-probe.ts on voice-integration.
 */

export type MicPreflightResult =
  | { ok: true }
  | {
      ok: false;
      error: string;
      code: "unavailable" | "no_device" | "denied" | "not_found" | "not_readable" | "other";
    };

export async function hasAudioInputDevice(
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>,
): Promise<boolean> {
  const enumerate =
    enumerateDevices ??
    (() => {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
        return Promise.resolve([] as MediaDeviceInfo[]);
      }
      return navigator.mediaDevices.enumerateDevices();
    });
  try {
    const devices = await enumerate();
    return Array.isArray(devices) && devices.some((d) => d?.kind === "audioinput");
  } catch {
    return false;
  }
}

function safeToString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  try {
    return String(value);
  } catch {
    return "";
  }
}

function extractErrorFields(caught: unknown): { name: string; message: string } {
  if (caught instanceof Error) {
    return { name: safeToString(caught.name), message: safeToString(caught.message) };
  }
  if (caught && typeof caught === "object") {
    const obj = caught as { name?: unknown; message?: unknown };
    let rawName: unknown;
    let rawMessage: unknown;
    try {
      rawName = obj.name;
    } catch {
      rawName = "";
    }
    try {
      rawMessage = obj.message;
    } catch {
      rawMessage = "";
    }
    return { name: safeToString(rawName), message: safeToString(rawMessage) };
  }
  if (typeof caught === "string") {
    return { name: "", message: caught };
  }
  return { name: "", message: "" };
}

export function mapGetUserMediaError(caught: unknown): MicPreflightResult {
  const { name, message } = extractErrorFields(caught);
  if (
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    name === "SecurityError" ||
    /permission|notallowed|denied|security/i.test(message)
  ) {
    return {
      ok: false,
      code: "denied",
      error: "Microphone permission was denied. Allow the mic for this site, then try live voice again.",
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
      error: "No microphone was found. Connect a mic, then try live voice again.",
    };
  }
  if (
    name === "NotReadableError" ||
    name === "TrackStartError" ||
    name === "HardwareError" ||
    name === "AbortError" ||
    /notreadable|track.*start|could not start/i.test(message)
  ) {
    return {
      ok: false,
      code: "not_readable",
      error: "Microphone is busy or unreadable. Close other apps using the mic, then try again.",
    };
  }
  if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError") {
    return {
      ok: false,
      code: "other",
      error: "Microphone settings are not supported by the selected device. Try another mic.",
    };
  }
  return {
    ok: false,
    code: "other",
    error: message.trim() || "Microphone could not be opened.",
  };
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
      /* isolate individual track stop failures so remaining tracks still release */
    }
  }
}

export async function probeMicrophone(options?: {
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  signal?: AbortSignal;
}): Promise<MicPreflightResult> {
  if (options?.signal?.aborted) {
    return { ok: false, code: "other", error: "Microphone check was canceled." };
  }
  if (!options?.getUserMedia && (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia)) {
    return { ok: false, code: "unavailable", error: "Microphone access is not available in this browser." };
  }
  const hasInput = await hasAudioInputDevice(options?.enumerateDevices);
  if (options?.signal?.aborted) {
    return { ok: false, code: "other", error: "Microphone check was canceled." };
  }
  if (!hasInput) {
    return {
      ok: false,
      code: "no_device",
      error: "No microphone was found. Connect a mic, then try live voice again.",
    };
  }
  const getUserMedia =
    options?.getUserMedia ??
    ((constraints: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(constraints));
  let stream: MediaStream | null = null;
  try {
    stream = await getUserMedia({ audio: true, video: false });
    if (options?.signal?.aborted) {
      return { ok: false, code: "other", error: "Microphone check was canceled." };
    }
    return { ok: true };
  } catch (caught) {
    if (options?.signal?.aborted) {
      return { ok: false, code: "other", error: "Microphone check was canceled." };
    }
    return mapGetUserMediaError(caught);
  } finally {
    stopStreamTracks(stream);
  }
}
