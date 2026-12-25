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

function safeIsSignalAborted(signal?: AbortSignal): boolean {
  if (!signal) return false;
  try {
    return signal.aborted === true;
  } catch {
    return false;
  }
}

function getNavigatorMediaDevices(): MediaDevices | null {
  try {
    if (typeof navigator === "undefined") return null;
    return navigator.mediaDevices ?? null;
  } catch {
    return null;
  }
}

export async function hasAudioInputDevice(
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>,
): Promise<boolean> {
  if (enumerateDevices !== undefined && typeof enumerateDevices !== "function") {
    return false;
  }
  try {
    let devices: MediaDeviceInfo[];
    if (typeof enumerateDevices === "function") {
      devices = await enumerateDevices();
    } else {
      const mediaDevices = getNavigatorMediaDevices();
      if (!mediaDevices || typeof mediaDevices.enumerateDevices !== "function") {
        return false;
      }
      devices = await mediaDevices.enumerateDevices();
    }
    if (!Array.isArray(devices)) return false;
    return devices.some((d) => {
      try {
        return d?.kind === "audioinput";
      } catch {
        return false;
      }
    });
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
  if (!stream) return;
  let tracks: MediaStreamTrack[] = [];
  try {
    if (typeof stream.getTracks !== "function") return;
    const raw = stream.getTracks();
    if (!raw || typeof raw[Symbol.iterator] !== "function") return;
    tracks = Array.from(raw);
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
  const safeOptions = options && typeof options === "object" ? options : undefined;
  let signal: AbortSignal | undefined;
  try {
    signal = safeOptions?.signal;
  } catch {
    signal = undefined;
  }
  if (safeIsSignalAborted(signal)) {
    return { ok: false, code: "other", error: "Microphone check was canceled." };
  }
  let customGetUserMedia: ((constraints: MediaStreamConstraints) => Promise<MediaStream>) | null = null;
  try {
    customGetUserMedia = typeof safeOptions?.getUserMedia === "function" ? safeOptions.getUserMedia : null;
  } catch {
    customGetUserMedia = null;
  }
  let customEnumerateDevices: (() => Promise<MediaDeviceInfo[]>) | undefined;
  try {
    customEnumerateDevices = safeOptions?.enumerateDevices;
  } catch {
    customEnumerateDevices = undefined;
  }
  let mediaDevices: MediaDevices | null = null;
  if (!customGetUserMedia) {
    mediaDevices = getNavigatorMediaDevices();
    let hasGum = false;
    try {
      hasGum = typeof mediaDevices?.getUserMedia === "function";
    } catch {
      hasGum = false;
    }
    if (!hasGum) {
      return { ok: false, code: "unavailable", error: "Microphone access is not available in this browser." };
    }
  }
  const hasInput = await hasAudioInputDevice(customEnumerateDevices);
  if (safeIsSignalAborted(signal)) {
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
    customGetUserMedia ??
    ((constraints: MediaStreamConstraints) => mediaDevices!.getUserMedia(constraints));
  let stream: MediaStream | null = null;
  try {
    stream = await getUserMedia({ audio: true, video: false });
    if (safeIsSignalAborted(signal)) {
      return { ok: false, code: "other", error: "Microphone check was canceled." };
    }
    return { ok: true };
  } catch (caught) {
    if (safeIsSignalAborted(signal)) {
      return { ok: false, code: "other", error: "Microphone check was canceled." };
    }
    return mapGetUserMediaError(caught);
  } finally {
    stopStreamTracks(stream);
  }
}
