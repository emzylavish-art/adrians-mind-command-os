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

const MAX_MEDIA_DEVICES = 128;
const MAX_MEDIA_TRACKS = 64;
const MAX_ERROR_TEXT_LEN = 512;

function safeReadProp(obj: unknown, key: string): unknown {
  if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return undefined;
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function freezeResult<T extends object>(value: T): T {
  return Object.freeze(value);
}

function safeIsSignalAborted(signal?: AbortSignal): boolean {
  if (!signal) return false;
  return safeReadProp(signal, "aborted") === true;
}

function getNavigatorMediaDevices(): MediaDevices | null {
  try {
    const nav = safeReadProp(globalThis, "navigator");
    if (!nav || typeof nav !== "object") return null;
    const md = safeReadProp(nav, "mediaDevices");
    return md && typeof md === "object" ? (md as MediaDevices) : null;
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
      const enumerateFn = safeReadProp(mediaDevices, "enumerateDevices");
      if (!mediaDevices || typeof enumerateFn !== "function") {
        return false;
      }
      devices = await (enumerateFn as () => Promise<MediaDeviceInfo[]>).call(mediaDevices);
    }
    if (!Array.isArray(devices)) return false;
    const limit = Math.min(devices.length, MAX_MEDIA_DEVICES);
    for (let i = 0; i < limit; i++) {
      let device: unknown;
      try {
        device = devices[i];
      } catch {
        continue;
      }
      if (safeReadProp(device, "kind") === "audioinput") {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function safeToString(value: unknown): string {
  if (typeof value === "string") {
    return value.length > MAX_ERROR_TEXT_LEN ? value.slice(0, MAX_ERROR_TEXT_LEN) : value;
  }
  if (value == null) return "";
  try {
    const str = String(value);
    return str.length > MAX_ERROR_TEXT_LEN ? str.slice(0, MAX_ERROR_TEXT_LEN) : str;
  } catch {
    return "";
  }
}

function extractErrorFields(caught: unknown): { name: string; message: string } {
  if (caught && typeof caught === "object") {
    const rawName = safeReadProp(caught, "name");
    const rawMessage = safeReadProp(caught, "message");
    return { name: safeToString(rawName), message: safeToString(rawMessage) };
  }
  if (typeof caught === "string") {
    return { name: "", message: safeToString(caught) };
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
    return freezeResult({
      ok: false,
      code: "denied",
      error: "Microphone permission was denied. Allow the mic for this site, then try live voice again.",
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
      error: "No microphone was found. Connect a mic, then try live voice again.",
    });
  }
  if (
    name === "NotReadableError" ||
    name === "TrackStartError" ||
    name === "HardwareError" ||
    name === "AbortError" ||
    /notreadable|track.*start|could not start/i.test(message)
  ) {
    return freezeResult({
      ok: false,
      code: "not_readable",
      error: "Microphone is busy or unreadable. Close other apps using the mic, then try again.",
    });
  }
  if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError") {
    return freezeResult({
      ok: false,
      code: "other",
      error: "Microphone settings are not supported by the selected device. Try another mic.",
    });
  }
  return freezeResult({
    ok: false,
    code: "other",
    error: message.trim() || "Microphone could not be opened.",
  });
}

function stopStreamTracks(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  const tracks: MediaStreamTrack[] = [];
  try {
    const getTracksFn = safeReadProp(stream, "getTracks");
    if (typeof getTracksFn !== "function") return;
    const raw = (getTracksFn as () => unknown).call(stream);
    if (!raw || (typeof raw !== "object" && typeof raw !== "function")) return;
    const iterFn = (raw as Record<symbol, unknown>)[Symbol.iterator];
    if (typeof iterFn !== "function") return;
    const iterator = (iterFn as () => Iterator<MediaStreamTrack>).call(raw);
    for (let i = 0; i < MAX_MEDIA_TRACKS; i++) {
      const step = iterator.next();
      if (!step || step.done) break;
      tracks.push(step.value);
    }
  } catch {
    return;
  }
  for (const track of tracks) {
    try {
      const stopFn = safeReadProp(track, "stop");
      if (typeof stopFn === "function") {
        (stopFn as () => void).call(track);
      }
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
  const safeOptions = options && typeof options === "object" && !Array.isArray(options) ? options : undefined;
  const signal = safeReadProp(safeOptions, "signal") as AbortSignal | undefined;
  if (safeIsSignalAborted(signal)) {
    return freezeResult({ ok: false, code: "other", error: "Microphone check was canceled." });
  }
  const rawGum = safeReadProp(safeOptions, "getUserMedia");
  const customGetUserMedia =
    typeof rawGum === "function"
      ? (rawGum as (constraints: MediaStreamConstraints) => Promise<MediaStream>)
      : null;
  const customEnumerateDevices = safeReadProp(safeOptions, "enumerateDevices") as
    | (() => Promise<MediaDeviceInfo[]>)
    | undefined;
  let mediaDevices: MediaDevices | null = null;
  let defaultGetUserMediaFn: ((constraints: MediaStreamConstraints) => Promise<MediaStream>) | null = null;
  if (!customGetUserMedia) {
    mediaDevices = getNavigatorMediaDevices();
    const gumFn = safeReadProp(mediaDevices, "getUserMedia");
    if (mediaDevices && typeof gumFn === "function") {
      defaultGetUserMediaFn = gumFn as (constraints: MediaStreamConstraints) => Promise<MediaStream>;
    }
    if (!defaultGetUserMediaFn) {
      return freezeResult({
        ok: false,
        code: "unavailable",
        error: "Microphone access is not available in this browser.",
      });
    }
  }
  const hasInput = await hasAudioInputDevice(customEnumerateDevices);
  if (safeIsSignalAborted(signal)) {
    return freezeResult({ ok: false, code: "other", error: "Microphone check was canceled." });
  }
  if (!hasInput) {
    return freezeResult({
      ok: false,
      code: "no_device",
      error: "No microphone was found. Connect a mic, then try live voice again.",
    });
  }
  const getUserMedia =
    customGetUserMedia ??
    ((constraints: MediaStreamConstraints) => defaultGetUserMediaFn!.call(mediaDevices, constraints));
  let stream: MediaStream | null = null;
  try {
    stream = await getUserMedia({ audio: true, video: false });
    if (safeIsSignalAborted(signal)) {
      return freezeResult({ ok: false, code: "other", error: "Microphone check was canceled." });
    }
    return freezeResult({ ok: true });
  } catch (caught) {
    if (safeIsSignalAborted(signal)) {
      return freezeResult({ ok: false, code: "other", error: "Microphone check was canceled." });
    }
    return mapGetUserMediaError(caught);
  } finally {
    stopStreamTracks(stream);
  }
}
