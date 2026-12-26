/**
 * Attachment validation + frame throttling for live-voice bar.
 * Image input is NOT natively supported by xAI grok-voice realtime (accepted but ignored);
 * callers must use chat/vision fallback.
 */

import type { LiveVoicePhase } from "./types.ts";

export const MAX_ATTACH_BYTES = 4_000_000;
export const MAX_TEXT_FILE_CHARS = 4_000;
export const MAX_VIDEO_FRAMES = 8;
export const VIDEO_SAMPLE_FPS = 1;
export const SCREEN_FRAME_INTERVAL_MS = 2_000;
export const MAX_ATTACH_NAME_CHARS = 512;
export const MAX_ATTACH_MIME_CHARS = 256;

const MAX_STREAM_TRACKS = 64;
const MAX_ENSURE_LIVE_POLLS = 10_000;

export const TEXT_FILE_EXTS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".json",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".html",
  ".css",
  ".yml",
  ".yaml",
  ".toml",
  ".xml",
  ".log",
]);

export type AttachKind = "camera" | "photo" | "video" | "files";

export type AttachValidation =
  | { ok: true; kind: "image" | "video" | "text"; mime: string; name: string; size: number }
  | { ok: false; error: string };

const CONTROL_AND_BIDI_RE = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

function safeReadProp(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function freezeResult<T extends object>(value: T): T {
  return Object.freeze(value);
}

function safeErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object") {
    const msg = safeReadProp(err, "message");
    if (typeof msg === "string" && msg) return msg;
  }
  return fallback;
}

function sanitizeAttachmentName(name: unknown): string {
  if (typeof name !== "string" || name.length > MAX_ATTACH_NAME_CHARS) return "";
  return name.replace(CONTROL_AND_BIDI_RE, "").trim();
}

function hasMimePrefix(mime: string, prefix: string): boolean {
  return mime.startsWith(prefix) && mime.length > prefix.length;
}

export function extOf(name: string): string {
  const trimmed = sanitizeAttachmentName(name);
  if (!trimmed) return "";
  const base = trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i).toLowerCase() : "";
}

export function validateAttachment(file: { name: string; type: string; size: number }, expect: AttachKind): AttachValidation {
  if (!file || typeof file !== "object" || Array.isArray(file)) {
    return freezeResult({ ok: false, error: "That file was empty." });
  }
  let size: unknown;
  let rawType: unknown;
  let rawName: unknown;
  try {
    size = file.size;
    rawType = file.type;
    rawName = file.name;
  } catch {
    return freezeResult({ ok: false, error: "That file could not be read." });
  }
  if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) {
    return freezeResult({ ok: false, error: "That file was empty." });
  }
  if (size > MAX_ATTACH_BYTES) {
    return freezeResult({
      ok: false,
      error: `That file is too large (${Math.round(size / 1024)} KB). Max is ${Math.round(MAX_ATTACH_BYTES / 1024)} KB.`,
    });
  }
  const rawMime =
    typeof rawType === "string" && rawType.length <= MAX_ATTACH_MIME_CHARS
      ? rawType.replace(CONTROL_AND_BIDI_RE, "").trim().toLowerCase()
      : "";
  const mime = rawMime.split(";")[0]?.trim() ?? "";
  const safeName = sanitizeAttachmentName(rawName);
  const ext = extOf(safeName || "file");

  if (expect === "photo" || expect === "camera") {
    if (!hasMimePrefix(mime, "image/") && !/\.(png|jpe?g|gif|webp|bmp)$/i.test(ext)) {
      return freezeResult({ ok: false, error: "Only image files can be attached as a photo." });
    }
    return freezeResult({
      ok: true,
      kind: "image",
      mime: hasMimePrefix(mime, "image/") ? mime : "image/jpeg",
      name: safeName || "photo.jpg",
      size,
    });
  }
  if (expect === "video") {
    if (!hasMimePrefix(mime, "video/") && !/\.(mp4|webm|mov|mkv)$/i.test(ext)) {
      return freezeResult({ ok: false, error: "Only video files can be attached here." });
    }
    return freezeResult({
      ok: true,
      kind: "video",
      mime: hasMimePrefix(mime, "video/") ? mime : "video/mp4",
      name: safeName || "video.mp4",
      size,
    });
  }
  if (expect !== "files") {
    return freezeResult({ ok: false, error: "Unsupported attachment kind." });
  }
  // files
  if (TEXT_FILE_EXTS.has(ext) || hasMimePrefix(mime, "text/") || mime === "application/json") {
    return freezeResult({
      ok: true,
      kind: "text",
      mime: (hasMimePrefix(mime, "text/") || mime === "application/json") ? mime : "text/plain",
      name: safeName || "file.txt",
      size,
    });
  }
  return freezeResult({
    ok: false,
    error: "That file type is not supported in live voice. Use text-like files (txt, md, csv, json, code).",
  });
}

/** One-in-flight frame gate: drop extras while a send is pending. */
export type FrameGate = { inflight: boolean; dropped: number };

export function createFrameGate(): FrameGate {
  return { inflight: false, dropped: 0 };
}

function safeDropped(gate: FrameGate): number {
  const d = safeReadProp(gate, "dropped");
  return typeof d === "number" && Number.isSafeInteger(d) && d >= 0 ? d : 0;
}

export function beginFrame(gate: FrameGate): boolean {
  if (!gate || typeof gate !== "object" || Array.isArray(gate)) return false;
  try {
    if (gate.inflight === true) {
      try {
        const prev = safeReadProp(gate, "dropped");
        gate.dropped = typeof prev === "number" && Number.isSafeInteger(prev) && prev >= 0 ? prev + 1 : 1;
      } catch {
        /* ignore non-writable dropped counter */
      }
      return false;
    }
    gate.inflight = true;
    return true;
  } catch {
    return false;
  }
}

export function endFrame(gate: FrameGate): void {
  if (!gate || typeof gate !== "object" || Array.isArray(gate)) return;
  try {
    gate.inflight = false;
  } catch {
    /* ignore frozen/non-writable frame gate */
  }
}

export function revokeUrl(url: string | null | undefined) {
  if (typeof url !== "string" || !url) return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    /* ignore */
  }
}

/** Whether xAI realtime natively understands input_image (documented: no — ignored). */
export const REALTIME_NATIVE_INPUT_IMAGE = false;

export type ImageContextResult = {
  native: boolean;
  note: string;
  captionSent?: boolean;
};

export function buildVisionFallbackPrompt(caption: string, analysis: string): string {
  const safeCaption = typeof caption === "string" ? caption.trim() : "";
  const safeAnalysis = typeof analysis === "string" ? analysis.trim() : "";
  return [
    safeCaption || "Describe this attached image briefly for the live conversation.",
    safeAnalysis ? `Vision summary: ${safeAnalysis}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Route an image/camera/video-frame vision fallback into either the live voice
 * session or normal chat without double-sending a duplicate caption turn.
 *
 * When `sendText(prompt)` succeeds, `prompt` already carries `caption` and the
 * vision summary, so `attachImageContext` is invoked with `caption: undefined`
 * (preserving any future native-image hook without emitting a second
 * `(Attached image) ...` user turn).
 */
export type VisionAttachmentResult = {
  deliveredTo: "live" | "chat";
  prompt: string;
  captionSent: boolean;
};

export function dispatchVisionAttachment(params: {
  jpegBase64: string;
  caption: string;
  analysis: string;
  sendText: (text: string) => boolean;
  attachImageContext?: (jpegBase64: string, caption?: string) => ImageContextResult;
  onChatAttachText?: (text: string, name: string) => void;
  onNotice?: (message: string) => void;
  fileName?: string;
}): VisionAttachmentResult {
  const caption = safeReadProp(params, "caption") as string;
  const analysis = safeReadProp(params, "analysis") as string;
  const jpegBase64 = safeReadProp(params, "jpegBase64") as string;
  const sendText = safeReadProp(params, "sendText");
  const attachImageContext = safeReadProp(params, "attachImageContext");
  const onChatAttachText = safeReadProp(params, "onChatAttachText");
  const onNotice = safeReadProp(params, "onNotice");
  const fileName = safeReadProp(params, "fileName");

  const prompt = buildVisionFallbackPrompt(caption, analysis);
  let sent = false;
  try {
    sent = typeof sendText === "function" && sendText(prompt) === true;
  } catch {
    sent = false;
  }
  const safeFileName = sanitizeAttachmentName(fileName) || "live-attach.jpg";
  if (!sent) {
    if (typeof onChatAttachText === "function") onChatAttachText(prompt, safeFileName);
    if (typeof onNotice === "function") onNotice("Attached to normal chat (live session was not open).");
    return freezeResult({ deliveredTo: "chat", prompt, captionSent: false });
  }
  // Pass caption=undefined so transports do not emit a duplicate "(Attached image) ..." turn.
  try {
    if (typeof attachImageContext === "function") attachImageContext(jpegBase64);
  } catch {
    /* ignore non-fatal image-context hook errors after text turn succeeded */
  }
  return freezeResult({ deliveredTo: "live", prompt, captionSent: true });
}

/**
 * Route a text file attachment into either the live voice session or normal chat.
 * Falls back cleanly to chat if the live session is inactive or still connecting /
 * in a reconnect backoff so the file is never silently dropped.
 */
export function dispatchTextFileAttachment(params: {
  fileName: string;
  text: string;
  liveActive: boolean;
  sendText: (text: string) => boolean;
  onChatAttachText?: (text: string, name: string) => void;
  onNotice?: (message: string) => void;
}): { deliveredTo: "live" | "chat"; payload: string } {
  const fileName = safeReadProp(params, "fileName");
  const text = safeReadProp(params, "text");
  const liveActive = safeReadProp(params, "liveActive") === true;
  const sendText = safeReadProp(params, "sendText");
  const onChatAttachText = safeReadProp(params, "onChatAttachText");
  const onNotice = safeReadProp(params, "onNotice");

  const safeFileName = sanitizeAttachmentName(fileName) || "file.txt";
  const safeText = typeof text === "string" ? text : "";
  const payload = `Attached file ${safeFileName}:\n${safeText}`;
  let sent = false;
  if (liveActive) {
    try {
      sent = typeof sendText === "function" && sendText(payload) === true;
    } catch {
      sent = false;
    }
  }
  if (sent) {
    if (typeof onNotice === "function") onNotice(`Attached ${safeFileName} into the live session as text context.`);
    return freezeResult({ deliveredTo: "live", payload });
  }
  if (typeof onChatAttachText === "function") onChatAttachText(payload, safeFileName);
  if (typeof onNotice === "function") {
    onNotice(
      liveActive
        ? `Attached ${safeFileName} to normal chat (live session is still connecting).`
        : `Attached ${safeFileName} to normal chat (live was off).`,
    );
  }
  return freezeResult({ deliveredTo: "chat", payload });
}

export const SCREEN_FRAME_PROMPT = "(Live screen frame received — describe if relevant.)";

export type ScreenFrameSkipReason =
  | "empty"
  | "inactive"
  | "phase_busy"
  | "inflight"
  | "unchanged"
  | "send_failed";

export type ScreenFrameDispatchResult =
  | { sent: true; dropped: number }
  | { sent: false; reason: ScreenFrameSkipReason; dropped: number };

/**
 * Only dispatch periodic screen frames while the live session is open and idle
 * (`"listening"` or `"muted"`). Avoids spamming during `"connecting"` /
 * `"reconnecting"` (including 1013 retry backoffs) or interrupting active turns.
 */
export function isScreenFramePhaseReady(phase: LiveVoicePhase): boolean {
  return phase === "listening" || phase === "muted";
}

/**
 * Stateful, ref-friendly dispatcher for periodic live screen-share frames.
 * - Reads live `active` / `phase` via getter on every frame (prevents stale React closures).
 * - Gates concurrent sends with `FrameGate` (`beginFrame` / `endFrame`).
 * - Skips identical consecutive frames so a static screen does not flood the speak path.
 * - Passes the captured JPEG to `attachImageContext(b64)` with no caption (no double-send).
 */
export function createScreenFrameDispatcher(params: {
  gate?: FrameGate;
  getLiveState: () => { active: boolean; phase: LiveVoicePhase };
  sendText: (text: string) => boolean;
  attachImageContext?: (jpegBase64: string, caption?: string) => ImageContextResult;
  prompt?: string;
}): {
  readonly gate: FrameGate;
  dispatch: (jpegBase64: string) => ScreenFrameDispatchResult;
  reset: () => void;
} {
  const rawGate = safeReadProp(params, "gate");
  const gate = (rawGate && typeof rawGate === "object" && !Array.isArray(rawGate)
    ? rawGate
    : createFrameGate()) as FrameGate;
  const rawPrompt = safeReadProp(params, "prompt");
  const prompt = typeof rawPrompt === "string" ? rawPrompt : SCREEN_FRAME_PROMPT;
  const getLiveState = safeReadProp(params, "getLiveState");
  const sendText = safeReadProp(params, "sendText");
  const attachImageContext = safeReadProp(params, "attachImageContext");
  let lastSentFrame: string | null = null;

  return {
    gate,
    dispatch(jpegBase64: string): ScreenFrameDispatchResult {
      if (typeof jpegBase64 !== "string" || !jpegBase64.trim()) {
        return freezeResult({ sent: false, reason: "empty", dropped: safeDropped(gate) });
      }
      let liveState: unknown;
      try {
        liveState = typeof getLiveState === "function" ? getLiveState() : undefined;
      } catch {
        return freezeResult({ sent: false, reason: "inactive", dropped: safeDropped(gate) });
      }
      const active = safeReadProp(liveState, "active") === true;
      const rawPhase = safeReadProp(liveState, "phase");
      const phase = (typeof rawPhase === "string" ? rawPhase : "off") as LiveVoicePhase;
      if (!active) return freezeResult({ sent: false, reason: "inactive", dropped: safeDropped(gate) });
      if (!isScreenFramePhaseReady(phase)) {
        return freezeResult({ sent: false, reason: "phase_busy", dropped: safeDropped(gate) });
      }
      if (jpegBase64 === lastSentFrame) {
        return freezeResult({ sent: false, reason: "unchanged", dropped: safeDropped(gate) });
      }
      if (!beginFrame(gate)) {
        return freezeResult({ sent: false, reason: "inflight", dropped: safeDropped(gate) });
      }
      try {
        let ok = false;
        try {
          ok = typeof sendText === "function" && sendText(prompt) === true;
        } catch {
          ok = false;
        }
        if (!ok) return freezeResult({ sent: false, reason: "send_failed", dropped: safeDropped(gate) });
        lastSentFrame = jpegBase64;
        try {
          if (typeof attachImageContext === "function") attachImageContext(jpegBase64);
        } catch {
          /* ignore non-fatal image-context hook errors after text turn succeeded */
        }
        return freezeResult({ sent: true, dropped: safeDropped(gate) });
      } finally {
        endFrame(gate);
      }
    },
    reset() {
      lastSentFrame = null;
      endFrame(gate);
    },
  };
}

/**
 * Whether the live voice session phase is connected and ready to accept an
 * outbound text turn (excludes "off", "error", "connecting", and "reconnecting"
 * such as 1013 retry backoffs).
 */
export function isLivePhaseReadyForSend(phase: LiveVoicePhase): boolean {
  return (
    phase === "listening" ||
    phase === "user_speaking" ||
    phase === "thinking" ||
    phase === "assistant_speaking" ||
    phase === "interrupted" ||
    phase === "muted"
  );
}

export type EnsureLiveStatus = "already_ready" | "ready" | "connecting" | "failed";

export type EnsureLiveResult = {
  ok: boolean;
  status: EnsureLiveStatus;
  phase: LiveVoicePhase;
  started: boolean;
};

/**
 * Ensure a live voice session is active without stale React closures, blind
 * fixed sleeps, or accidental double-`pressMic()` cancellation during an
 * in-progress handshake or `1013` reconnect backoff.
 */
export async function ensureLiveSession(params: {
  getLiveState: () => { active: boolean; phase: LiveVoicePhase };
  pressMic: () => void;
  isOverlayMicOpen?: () => boolean;
  stopOverlayMic?: () => void;
  timeoutMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<EnsureLiveResult> {
  const rawTimeoutMs = safeReadProp(params, "timeoutMs");
  const timeoutMs =
    typeof rawTimeoutMs === "number" && Number.isFinite(rawTimeoutMs)
      ? Math.max(0, rawTimeoutMs)
      : 1500;
  const rawPollMs = safeReadProp(params, "pollMs");
  const pollMs =
    typeof rawPollMs === "number" && Number.isFinite(rawPollMs)
      ? Math.max(1, rawPollMs)
      : 25;
  const rawSleep = safeReadProp(params, "sleep");
  const sleep =
    typeof rawSleep === "function"
      ? (rawSleep as (ms: number) => Promise<void>)
      : (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const rawNow = safeReadProp(params, "now");
  const now = typeof rawNow === "function" ? (rawNow as () => number) : Date.now;
  const getLiveState = safeReadProp(params, "getLiveState");
  const pressMic = safeReadProp(params, "pressMic");
  const isOverlayMicOpen = safeReadProp(params, "isOverlayMicOpen");
  const stopOverlayMic = safeReadProp(params, "stopOverlayMic");

  const readLiveState = (): { active: boolean; phase: LiveVoicePhase } => {
    try {
      const s = typeof getLiveState === "function" ? getLiveState() : undefined;
      if (!s || typeof s !== "object") return { active: false, phase: "off" };
      const active = safeReadProp(s, "active") === true;
      const rawPhase = safeReadProp(s, "phase");
      const phase = (typeof rawPhase === "string" ? rawPhase : "off") as LiveVoicePhase;
      return { active, phase };
    } catch {
      return { active: false, phase: "off" };
    }
  };
  const safeNow = (): number => {
    try {
      const t = now();
      return typeof t === "number" && Number.isFinite(t) ? t : Number.NaN;
    } catch {
      return Number.NaN;
    }
  };

  const initial = readLiveState();
  if (initial.active && isLivePhaseReadyForSend(initial.phase)) {
    return freezeResult({ ok: true, status: "already_ready", phase: initial.phase, started: false });
  }

  let started = false;
  let sawConnecting = initial.phase === "connecting" || initial.phase === "reconnecting";
  if (!initial.active && !sawConnecting) {
    if (typeof isOverlayMicOpen === "function" && isOverlayMicOpen()) {
      if (typeof stopOverlayMic === "function") stopOverlayMic();
    }
    if (typeof pressMic === "function") pressMic();
    started = true;
  }

  const startNow = safeNow();
  let deadline = Number.isFinite(startNow) ? startNow + timeoutMs : Number.NaN;
  let polled = false;
  let polls = 0;
  while (polls < MAX_ENSURE_LIVE_POLLS) {
    polls += 1;
    const cur = readLiveState();
    if (cur.phase === "connecting" || cur.phase === "reconnecting") {
      sawConnecting = true;
    }
    if (cur.active && isLivePhaseReadyForSend(cur.phase)) {
      return freezeResult({ ok: true, status: "ready", phase: cur.phase, started });
    }
    if (polled) {
      if (cur.phase === "error") {
        return freezeResult({ ok: false, status: "failed", phase: "error", started });
      }
      if (sawConnecting && !cur.active && cur.phase === "off") {
        return freezeResult({ ok: false, status: "failed", phase: "off", started });
      }
    }
    const curNow = safeNow();
    if (Number.isFinite(curNow) && Number.isFinite(deadline) && curNow + timeoutMs < deadline) {
      deadline = curNow + timeoutMs;
    }
    const remaining = deadline - curNow;
    if (!Number.isFinite(remaining) || remaining <= 0) break;
    await sleep(Math.min(pollMs, remaining));
    polled = true;
  }

  const finalState = readLiveState();
  if (finalState.active && isLivePhaseReadyForSend(finalState.phase)) {
    return freezeResult({ ok: true, status: "ready", phase: finalState.phase, started });
  }
  if (finalState.active || finalState.phase === "connecting" || finalState.phase === "reconnecting") {
    return freezeResult({ ok: true, status: "connecting", phase: finalState.phase, started });
  }
  return freezeResult({ ok: false, status: "failed", phase: finalState.phase, started });
}

export type AskSubmitFallbackReason = "inactive" | "connecting" | "reconnecting" | "send_failed";

export type AskSubmitResult =
  | { outcome: "empty" }
  | { outcome: "live"; text: string }
  | { outcome: "chat"; text: string; reason: AskSubmitFallbackReason }
  | { outcome: "unavailable"; text: string; reason: AskSubmitFallbackReason };

/**
 * Route a composer text submission into the live voice session when connected
 * and ready, or cleanly fall back to normal chat during inactive, connecting,
 * `1013` reconnecting, or transport send-failure states.
 */
export function dispatchAskSubmit(params: {
  rawText: string;
  active: boolean;
  phase: LiveVoicePhase;
  sendText: (text: string) => boolean;
  onChatSend?: (text: string) => void;
  clearAsk?: () => void;
  onNotice?: (message: string) => void;
  onError?: (message: string) => void;
}): AskSubmitResult {
  const rawText = safeReadProp(params, "rawText");
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (!text) return freezeResult({ outcome: "empty" });

  const active = safeReadProp(params, "active") === true;
  const phase = safeReadProp(params, "phase") as LiveVoicePhase;
  const sendText = safeReadProp(params, "sendText");
  const onChatSend = safeReadProp(params, "onChatSend");
  const clearAsk = safeReadProp(params, "clearAsk");
  const onNotice = safeReadProp(params, "onNotice");
  const onError = safeReadProp(params, "onError");

  let reason: AskSubmitFallbackReason = "inactive";
  if (active && isLivePhaseReadyForSend(phase)) {
    let ok = false;
    try {
      ok = typeof sendText === "function" && sendText(text) === true;
    } catch {
      ok = false;
    }
    if (ok) {
      if (typeof clearAsk === "function") clearAsk();
      if (typeof onNotice === "function") onNotice("Sent into the live session.");
      return freezeResult({ outcome: "live", text });
    }
    reason = "send_failed";
    if (typeof onChatSend === "function" && typeof onError === "function") {
      onError("Could not send into the live session. Sending via chat instead.");
    }
  } else if (phase === "connecting" || phase === "reconnecting") {
    reason = phase;
    if (typeof onChatSend === "function" && typeof onNotice === "function") {
      onNotice(
        phase === "reconnecting"
          ? "Live voice is reconnecting — sending via normal chat so your message is not lost."
          : "Live voice is still connecting — sending via normal chat so your message is not lost.",
      );
    }
  }

  if (typeof onChatSend !== "function") {
    if (typeof onError === "function") onError("Chat send is unavailable.");
    return freezeResult({ outcome: "unavailable", text, reason });
  }
  onChatSend(text);
  if (typeof clearAsk === "function") clearAsk();
  return freezeResult({ outcome: "chat", text, reason });
}

export type StartSpeakResult =
  | { action: "started" }
  | { action: "already_connecting" }
  | { action: "already_reconnecting" }
  | { action: "already_active" };

/**
 * Handle clicking the composer "Speak" button safely.
 * Stops any open dictation / overlay mic first, then starts a live session ONLY
 * when inactive and not already in a `connecting` or `1013` `reconnecting`
 * handshake — avoiding calling `pressMic()` on an active/reconnecting session
 * (which would accidentally toggle mute).
 */
export function dispatchStartSpeak(params: {
  active: boolean;
  phase: LiveVoicePhase;
  dictating?: boolean;
  isOverlayMicOpen?: () => boolean;
  stopOverlayMic?: () => void;
  pressMic: () => void;
  onNotice?: (message: string) => void;
}): StartSpeakResult {
  const active = safeReadProp(params, "active") === true;
  const phase = safeReadProp(params, "phase") as LiveVoicePhase;
  const dictating = safeReadProp(params, "dictating") === true;
  const isOverlayMicOpen = safeReadProp(params, "isOverlayMicOpen");
  const stopOverlayMic = safeReadProp(params, "stopOverlayMic");
  const pressMic = safeReadProp(params, "pressMic");
  const onNotice = safeReadProp(params, "onNotice");

  if (dictating || (typeof isOverlayMicOpen === "function" && isOverlayMicOpen())) {
    if (typeof stopOverlayMic === "function") stopOverlayMic();
  }
  if (phase === "reconnecting") {
    if (typeof onNotice === "function") onNotice("Live voice is reconnecting…");
    return freezeResult({ action: "already_reconnecting" });
  }
  if (phase === "connecting") {
    if (typeof onNotice === "function") onNotice("Live voice is already connecting…");
    return freezeResult({ action: "already_connecting" });
  }
  if (active) {
    return freezeResult({ action: "already_active" });
  }
  if (typeof pressMic === "function") pressMic();
  return freezeResult({ action: "started" });
}

export type DictateToggleResult =
  | { allowed: true }
  | { allowed: false; reason: "live_active" | "live_connecting" | "live_occupied" };

/**
 * Guard dictation toggle so it never opens while a live voice session is active,
 * connecting, in a `1013` reconnect backoff, or occupying the shared mic slot.
 */
export function dispatchDictateToggle(params: {
  active: boolean;
  phase: LiveVoicePhase;
  isLiveOccupied?: () => boolean;
  onDictateToggle?: () => void;
  onNotice?: (message: string) => void;
}): DictateToggleResult {
  const active = safeReadProp(params, "active") === true;
  const phase = safeReadProp(params, "phase") as LiveVoicePhase;
  const isLiveOccupied = safeReadProp(params, "isLiveOccupied");
  const onDictateToggle = safeReadProp(params, "onDictateToggle");
  const onNotice = safeReadProp(params, "onNotice");

  if (phase === "connecting" || phase === "reconnecting") {
    if (typeof onNotice === "function") onNotice("End the live call before using dictation.");
    return freezeResult({ allowed: false, reason: "live_connecting" });
  }
  if (active) {
    if (typeof onNotice === "function") onNotice("End the live call before using dictation.");
    return freezeResult({ allowed: false, reason: "live_active" });
  }
  if (typeof isLiveOccupied === "function" && isLiveOccupied()) {
    if (typeof onNotice === "function") onNotice("End the live call before using dictation.");
    return freezeResult({ allowed: false, reason: "live_occupied" });
  }
  if (typeof onDictateToggle === "function") onDictateToggle();
  return freezeResult({ allowed: true });
}

export type VideoAttachmentAbortReason = "empty" | "cancelled" | "live_ended";

export type VideoAttachmentResult =
  | { sent: number; aborted: false }
  | { sent: number; aborted: true; reason: VideoAttachmentAbortReason };

/**
 * Dispatch sampled video frames (up to `maxFrames`, default 3) into the live
 * vision fallback without leaking past unmount, overlapping newer video
 * uploads, or restarting a live session that the user ended mid-loop.
 */
export async function dispatchVideoAttachment(params: {
  fileName: string;
  frames: readonly string[];
  maxFrames?: number;
  isCancelled: () => boolean;
  getLiveActive: () => boolean;
  pushFrame: (frameBase64: string, caption: string) => Promise<void>;
  onNotice?: (message: string) => void;
}): Promise<VideoAttachmentResult> {
  const frames = safeReadProp(params, "frames");
  if (!Array.isArray(frames) || frames.length === 0) {
    return freezeResult({ sent: 0, aborted: true, reason: "empty" });
  }
  const isCancelled = safeReadProp(params, "isCancelled");
  const getLiveActive = safeReadProp(params, "getLiveActive");
  const pushFrame = safeReadProp(params, "pushFrame");
  const onNotice = safeReadProp(params, "onNotice");
  const fileName = safeReadProp(params, "fileName");
  const rawMaxFrames = safeReadProp(params, "maxFrames");

  if (typeof isCancelled === "function" && isCancelled()) {
    return freezeResult({ sent: 0, aborted: true, reason: "cancelled" });
  }

  if (typeof onNotice === "function") onNotice(`Sampled ${frames.length} video frame(s).`);

  const maxFrames =
    typeof rawMaxFrames === "number" && Number.isFinite(rawMaxFrames)
      ? Math.max(1, Math.floor(rawMaxFrames))
      : 3;
  const safeFileName = sanitizeAttachmentName(fileName) || "video.mp4";
  const batch = frames.slice(0, maxFrames);
  let sent = 0;
  let wasLiveActive = typeof getLiveActive === "function" && getLiveActive() === true;

  for (let i = 0; i < batch.length; i += 1) {
    if (typeof isCancelled === "function" && isCancelled()) {
      return freezeResult({ sent, aborted: true, reason: "cancelled" });
    }
    const frame = batch[i];
    if (typeof frame !== "string" || !frame.trim()) {
      continue;
    }
    if (sent > 0 && wasLiveActive && !(typeof getLiveActive === "function" && getLiveActive())) {
      if (typeof onNotice === "function") onNotice("Stopped sending remaining video frames because live voice ended.");
      return freezeResult({ sent, aborted: true, reason: "live_ended" });
    }
    if (typeof pushFrame === "function") {
      await pushFrame(frame, `Video frame from ${safeFileName}`);
    }
    sent += 1;
    if (typeof getLiveActive === "function" && getLiveActive() === true) {
      wasLiveActive = true;
    }
  }

  return freezeResult({ sent, aborted: false });
}

export interface ScreenShareTrackLike {
  stop(): void;
  addEventListener?(type: "ended", listener: () => void): void;
  removeEventListener?(type: "ended", listener: () => void): void;
}

export interface ScreenShareStreamLike {
  getTracks(): ReadonlyArray<{ stop(): void }>;
  getVideoTracks(): ReadonlyArray<ScreenShareTrackLike>;
}

export interface ScreenShareHandleLike {
  stop(): void;
}

export type ScreenShareToggleResult =
  | { status: "started" }
  | { status: "stopped" }
  | { status: "cancelled" }
  | { status: "open_failed"; error: string }
  | { status: "live_failed"; error: string }
  | { status: "stream_failed"; error: string };

function stopStreamTracks(stream: ScreenShareStreamLike | null | undefined): void {
  if (!stream || typeof stream !== "object") return;
  let tracks: Iterable<{ stop(): void }>;
  try {
    const getTracks = safeReadProp(stream, "getTracks");
    if (typeof getTracks !== "function") return;
    const rawTracks = getTracks.call(stream);
    if (!rawTracks || typeof (rawTracks as Iterable<unknown>)[Symbol.iterator] !== "function") return;
    tracks = rawTracks as Iterable<{ stop(): void }>;
  } catch {
    return;
  }
  let count = 0;
  try {
    for (const track of tracks) {
      if (count >= MAX_STREAM_TRACKS) break;
      count += 1;
      try {
        const stopFn = safeReadProp(track, "stop");
        if (typeof stopFn === "function") stopFn.call(track);
      } catch {
        /* ignore track stop errors */
      }
    }
  } catch {
    /* ignore hostile track iterator errors */
  }
}

/**
 * Coordinates screen-share start/stop across async `openScreenStream()`,
 * `ensureLive()`, and `startFrameStream()` boundaries so concurrent clicks,
 * `endEverything()`, or component unmount never leak a `MediaStream` or
 * `FrameStreamHandle` or write React state after unmount.
 */
export function createScreenShareController<S extends ScreenShareStreamLike>(params: {
  openScreenStream: () => Promise<{ ok: true; stream: S } | { ok: false; error?: string }>;
  getLiveActive: () => boolean;
  ensureLive: () => Promise<EnsureLiveResult>;
  startFrameStream: (stream: S) => Promise<ScreenShareHandleLike>;
  onScreenOnChange: (on: boolean) => void;
  onAttachMsg?: (message: string) => void;
  onError?: (message: string) => void;
  onNotice?: (message: string) => void;
}) {
  const openScreenStream = safeReadProp(params, "openScreenStream") as typeof params.openScreenStream;
  const getLiveActive = safeReadProp(params, "getLiveActive") as typeof params.getLiveActive;
  const ensureLive = safeReadProp(params, "ensureLive") as typeof params.ensureLive;
  const startFrameStream = safeReadProp(params, "startFrameStream") as typeof params.startFrameStream;
  const onScreenOnChange = safeReadProp(params, "onScreenOnChange") as typeof params.onScreenOnChange;
  const onAttachMsg = safeReadProp(params, "onAttachMsg") as typeof params.onAttachMsg;
  const onError = safeReadProp(params, "onError") as typeof params.onError;
  const onNotice = safeReadProp(params, "onNotice") as typeof params.onNotice;

  let active = false;
  let starting = false;
  let disposed = false;
  let seq = 0;
  let handle: ScreenShareHandleLike | null = null;
  let detachEndedListener: (() => void) | null = null;

  const clearEndedListener = (): void => {
    if (!detachEndedListener) return;
    const detach = detachEndedListener;
    detachEndedListener = null;
    try {
      detach();
    } catch {
      /* ignore listener detach errors */
    }
  };

  const safeStopHandle = (target: ScreenShareHandleLike): void => {
    try {
      const stopFn = safeReadProp(target, "stop");
      if (typeof stopFn === "function") stopFn.call(target);
    } catch {
      /* ignore handle stop errors */
    }
  };

  const stop = (): void => {
    seq += 1;
    starting = false;
    active = false;
    clearEndedListener();
    if (handle) {
      const current = handle;
      handle = null;
      safeStopHandle(current);
    }
    if (!disposed) {
      onScreenOnChange(false);
    }
  };

  const dispose = (): void => {
    disposed = true;
    seq += 1;
    starting = false;
    active = false;
    clearEndedListener();
    if (handle) {
      const current = handle;
      handle = null;
      safeStopHandle(current);
    }
  };

  const toggle = async (): Promise<ScreenShareToggleResult> => {
    if (disposed) return freezeResult({ status: "cancelled" });
    if (active || starting) {
      stop();
      return freezeResult({ status: "stopped" });
    }

    const mySeq = ++seq;
    starting = true;
    const isCancelled = () => disposed || seq !== mySeq;

    let opened: { ok: true; stream: S } | { ok: false; error?: string };
    try {
      opened = await openScreenStream();
    } catch (err) {
      const msg = safeErrorMessage(err, "Screen share was cancelled or isn't available.");
      if (!isCancelled()) {
        starting = false;
        onAttachMsg?.(msg);
        onError?.(msg);
        onNotice?.(msg);
      }
      return freezeResult({ status: "open_failed", error: msg });
    }
    const openedOk = safeReadProp(opened, "ok") === true;
    if (!openedOk) {
      const rawErr = safeReadProp(opened, "error");
      const msg = typeof rawErr === "string" && rawErr ? rawErr : "Screen share was cancelled or isn't available.";
      if (!isCancelled()) {
        starting = false;
        onAttachMsg?.(msg);
        onError?.(msg);
        onNotice?.(msg);
      }
      return freezeResult({ status: "open_failed", error: msg });
    }

    const openedStream = safeReadProp(opened, "stream") as S;

    if (isCancelled()) {
      stopStreamTracks(openedStream);
      return freezeResult({ status: "cancelled" });
    }

    if (!getLiveActive()) {
      onNotice?.("Starting live voice for screen share…");
      let started: EnsureLiveResult;
      try {
        started = await ensureLive();
      } catch (err) {
        stopStreamTracks(openedStream);
        const msg = safeErrorMessage(err, "Could not start live voice for screen share.");
        if (!isCancelled()) {
          starting = false;
          onAttachMsg?.(msg);
          onError?.(msg);
        }
        return freezeResult({ status: "live_failed", error: msg });
      }
      if (isCancelled()) {
        stopStreamTracks(openedStream);
        return freezeResult({ status: "cancelled" });
      }
      if (safeReadProp(started, "ok") !== true) {
        starting = false;
        stopStreamTracks(openedStream);
        const msg = "Could not start live voice for screen share.";
        onAttachMsg?.(msg);
        onError?.(msg);
        return freezeResult({ status: "live_failed", error: msg });
      }
    }

    let nextHandle: ScreenShareHandleLike;
    try {
      nextHandle = await startFrameStream(openedStream);
    } catch (err) {
      stopStreamTracks(openedStream);
      const msg = safeErrorMessage(err, "Could not start screen share stream.");
      if (!isCancelled()) {
        starting = false;
        onAttachMsg?.(msg);
        onError?.(msg);
      }
      return freezeResult({ status: "stream_failed", error: msg });
    }

    if (isCancelled()) {
      safeStopHandle(nextHandle);
      stopStreamTracks(openedStream);
      return freezeResult({ status: "cancelled" });
    }

    handle = nextHandle;
    starting = false;
    active = true;
    onScreenOnChange(true);
    if (isCancelled()) {
      return freezeResult({ status: "cancelled" });
    }
    try {
      const getVideoTracks = safeReadProp(openedStream, "getVideoTracks");
      const videoTracks = typeof getVideoTracks === "function" ? getVideoTracks.call(openedStream) : undefined;
      const videoTrack = Array.isArray(videoTracks) ? (videoTracks[0] as ScreenShareTrackLike | undefined) : undefined;
      const addListener = safeReadProp(videoTrack, "addEventListener");
      if (videoTrack && typeof addListener === "function") {
        const onEnded = () => {
          if (!disposed && seq === mySeq) stop();
        };
        addListener.call(videoTrack, "ended", onEnded);
        detachEndedListener = () => {
          const removeListener = safeReadProp(videoTrack, "removeEventListener");
          if (typeof removeListener === "function") {
            removeListener.call(videoTrack, "ended", onEnded);
          }
        };
      }
    } catch {
      /* ignore non-fatal video track listener errors */
    }
    return freezeResult({ status: "started" });
  };

  const rearm = (): void => {
    disposed = false;
  };

  return {
    toggle,
    stop,
    rearm,
    dispose,
    isActive: () => active,
    isStarting: () => starting,
  };
}

export type VisionFallbackResult =
  | { status: "dispatched"; result: VisionAttachmentResult }
  | { status: "cancelled"; stage: "before_start" | "after_ensure_live" | "after_analyze" }
  | { status: "live_failed" };

/**
 * Runs the live vision fallback flow (`ensureLive` -> `analyzeImage` ->
 * `dispatchVisionAttachment`) with cancellation checks at every async boundary
 * so unmounting or ending the call mid-flight never wastes a vision API call
 * or dispatches into a closed session.
 */
export async function runVisionFallback(params: {
  jpegBase64: string;
  caption: string;
  isCancelled: () => boolean;
  getLiveActive: () => boolean;
  ensureLive: () => Promise<EnsureLiveResult>;
  analyzeImage: (jpegBase64: string) => Promise<string>;
  sendText: (text: string) => boolean;
  attachImageContext?: (jpegBase64: string, caption?: string) => ImageContextResult;
  onChatAttachText?: (text: string, name: string) => void;
  onNotice?: (message: string) => void;
  realtimeNativeInputImage?: boolean;
  fileName?: string;
}): Promise<VisionFallbackResult> {
  const isCancelled = safeReadProp(params, "isCancelled") as typeof params.isCancelled;
  const getLiveActive = safeReadProp(params, "getLiveActive") as typeof params.getLiveActive;
  const ensureLive = safeReadProp(params, "ensureLive") as typeof params.ensureLive;
  const analyzeImage = safeReadProp(params, "analyzeImage") as typeof params.analyzeImage;
  const sendText = safeReadProp(params, "sendText") as typeof params.sendText;
  const attachImageContext = safeReadProp(params, "attachImageContext") as typeof params.attachImageContext;
  const onChatAttachText = safeReadProp(params, "onChatAttachText") as typeof params.onChatAttachText;
  const onNotice = safeReadProp(params, "onNotice") as typeof params.onNotice;
  const jpegBase64 = safeReadProp(params, "jpegBase64") as string;
  const caption = safeReadProp(params, "caption") as string;
  const rawNativeImage = safeReadProp(params, "realtimeNativeInputImage");
  const fileName = safeReadProp(params, "fileName") as string | undefined;

  if (isCancelled()) {
    return freezeResult({ status: "cancelled", stage: "before_start" });
  }

  const nativeImage = rawNativeImage === true;
  if (!getLiveActive()) {
    onNotice?.(
      "Not live yet — starting live voice, then attaching via chat/vision fallback (realtime has no native input_image).",
    );
    let started: EnsureLiveResult;
    try {
      started = await ensureLive();
    } catch {
      started = { ok: false, status: "failed", phase: "error", started: false };
    }
    if (isCancelled()) {
      return freezeResult({ status: "cancelled", stage: "after_ensure_live" });
    }
    if (safeReadProp(started, "ok") !== true && !onChatAttachText) {
      return freezeResult({ status: "live_failed" });
    }
  } else if (!nativeImage) {
    onNotice?.(
      "Realtime ignores input_image — using chat/vision fallback and speaking the reply on the same output.",
    );
  }

  let analysis = "";
  try {
    analysis = await analyzeImage(jpegBase64);
  } catch {
    analysis = "Vision analysis was unavailable.";
  }

  if (isCancelled()) {
    return freezeResult({ status: "cancelled", stage: "after_analyze" });
  }

  const result = dispatchVisionAttachment({
    jpegBase64,
    caption,
    analysis,
    sendText,
    attachImageContext,
    onChatAttachText,
    onNotice,
    fileName,
  });

  return freezeResult({ status: "dispatched", result });
}
