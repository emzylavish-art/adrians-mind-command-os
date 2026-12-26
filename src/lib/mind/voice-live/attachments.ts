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

function sanitizeAttachmentName(name: unknown): string {
  if (typeof name !== "string") return "";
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
    return { ok: false, error: "That file was empty." };
  }
  let size: unknown;
  let rawType: unknown;
  let rawName: unknown;
  try {
    size = file.size;
    rawType = file.type;
    rawName = file.name;
  } catch {
    return { ok: false, error: "That file could not be read." };
  }
  if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) {
    return { ok: false, error: "That file was empty." };
  }
  if (size > MAX_ATTACH_BYTES) {
    return { ok: false, error: `That file is too large (${Math.round(size / 1024)} KB). Max is ${Math.round(MAX_ATTACH_BYTES / 1024)} KB.` };
  }
  const rawMime = typeof rawType === "string" ? rawType.replace(CONTROL_AND_BIDI_RE, "").trim().toLowerCase() : "";
  const mime = rawMime.split(";")[0]?.trim() ?? "";
  const safeName = sanitizeAttachmentName(rawName);
  const ext = extOf(safeName || "file");

  if (expect === "photo" || expect === "camera") {
    if (!hasMimePrefix(mime, "image/") && !/\.(png|jpe?g|gif|webp|bmp)$/i.test(ext)) {
      return { ok: false, error: "Only image files can be attached as a photo." };
    }
    return { ok: true, kind: "image", mime: hasMimePrefix(mime, "image/") ? mime : "image/jpeg", name: safeName || "photo.jpg", size };
  }
  if (expect === "video") {
    if (!hasMimePrefix(mime, "video/") && !/\.(mp4|webm|mov|mkv)$/i.test(ext)) {
      return { ok: false, error: "Only video files can be attached here." };
    }
    return { ok: true, kind: "video", mime: hasMimePrefix(mime, "video/") ? mime : "video/mp4", name: safeName || "video.mp4", size };
  }
  if (expect !== "files") {
    return { ok: false, error: "Unsupported attachment kind." };
  }
  // files
  if (TEXT_FILE_EXTS.has(ext) || hasMimePrefix(mime, "text/") || mime === "application/json") {
    return { ok: true, kind: "text", mime: (hasMimePrefix(mime, "text/") || mime === "application/json") ? mime : "text/plain", name: safeName || "file.txt", size };
  }
  return {
    ok: false,
    error: "That file type is not supported in live voice. Use text-like files (txt, md, csv, json, code).",
  };
}

/** One-in-flight frame gate: drop extras while a send is pending. */
export type FrameGate = { inflight: boolean; dropped: number };

export function createFrameGate(): FrameGate {
  return { inflight: false, dropped: 0 };
}

function safeDropped(gate: FrameGate): number {
  try {
    const d = gate?.dropped;
    return Number.isSafeInteger(d) && d >= 0 ? d : 0;
  } catch {
    return 0;
  }
}

export function beginFrame(gate: FrameGate): boolean {
  if (!gate || typeof gate !== "object" || Array.isArray(gate)) return false;
  try {
    if (gate.inflight === true) {
      try {
        gate.dropped = Number.isSafeInteger(gate.dropped) && gate.dropped >= 0 ? gate.dropped + 1 : 1;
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
  if (!url) return;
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
  const prompt = buildVisionFallbackPrompt(params.caption, params.analysis);
  let sent = false;
  try {
    sent = params.sendText(prompt) === true;
  } catch {
    sent = false;
  }
  const safeFileName = sanitizeAttachmentName(params.fileName) || "live-attach.jpg";
  if (!sent) {
    params.onChatAttachText?.(prompt, safeFileName);
    params.onNotice?.("Attached to normal chat (live session was not open).");
    return { deliveredTo: "chat", prompt, captionSent: false };
  }
  // Pass caption=undefined so transports do not emit a duplicate "(Attached image) ..." turn.
  try {
    params.attachImageContext?.(params.jpegBase64);
  } catch {
    /* ignore non-fatal image-context hook errors after text turn succeeded */
  }
  return { deliveredTo: "live", prompt, captionSent: true };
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
  const safeFileName = sanitizeAttachmentName(params.fileName) || "file.txt";
  const safeText = typeof params.text === "string" ? params.text : "";
  const payload = `Attached file ${safeFileName}:\n${safeText}`;
  let sent = false;
  if (params.liveActive === true) {
    try {
      sent = params.sendText(payload) === true;
    } catch {
      sent = false;
    }
  }
  if (sent) {
    params.onNotice?.(`Attached ${safeFileName} into the live session as text context.`);
    return { deliveredTo: "live", payload };
  }
  params.onChatAttachText?.(payload, safeFileName);
  params.onNotice?.(
    params.liveActive === true
      ? `Attached ${safeFileName} to normal chat (live session is still connecting).`
      : `Attached ${safeFileName} to normal chat (live was off).`,
  );
  return { deliveredTo: "chat", payload };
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
  const gate = params.gate ?? createFrameGate();
  const prompt = params.prompt ?? SCREEN_FRAME_PROMPT;
  let lastSentFrame: string | null = null;

  return {
    gate,
    dispatch(jpegBase64: string): ScreenFrameDispatchResult {
      if (typeof jpegBase64 !== "string" || !jpegBase64.trim()) {
        return { sent: false, reason: "empty", dropped: safeDropped(gate) };
      }
      let liveState: { active: boolean; phase: LiveVoicePhase } | null | undefined;
      try {
        liveState = params.getLiveState();
      } catch {
        return { sent: false, reason: "inactive", dropped: safeDropped(gate) };
      }
      const active = liveState?.active === true;
      const phase = liveState?.phase ?? "off";
      if (!active) return { sent: false, reason: "inactive", dropped: safeDropped(gate) };
      if (!isScreenFramePhaseReady(phase)) {
        return { sent: false, reason: "phase_busy", dropped: safeDropped(gate) };
      }
      if (jpegBase64 === lastSentFrame) {
        return { sent: false, reason: "unchanged", dropped: safeDropped(gate) };
      }
      if (!beginFrame(gate)) {
        return { sent: false, reason: "inflight", dropped: safeDropped(gate) };
      }
      try {
        let ok = false;
        try {
          ok = params.sendText(prompt) === true;
        } catch {
          ok = false;
        }
        if (!ok) return { sent: false, reason: "send_failed", dropped: safeDropped(gate) };
        lastSentFrame = jpegBase64;
        try {
          params.attachImageContext?.(jpegBase64);
        } catch {
          /* ignore non-fatal image-context hook errors after text turn succeeded */
        }
        return { sent: true, dropped: safeDropped(gate) };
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
  const timeoutMs =
    typeof params.timeoutMs === "number" && Number.isFinite(params.timeoutMs)
      ? Math.max(0, params.timeoutMs)
      : 1500;
  const pollMs =
    typeof params.pollMs === "number" && Number.isFinite(params.pollMs)
      ? Math.max(1, params.pollMs)
      : 25;
  const sleep = params.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = params.now ?? Date.now;

  const readLiveState = (): { active: boolean; phase: LiveVoicePhase } => {
    try {
      const s = params.getLiveState();
      if (!s || typeof s !== "object") return { active: false, phase: "off" };
      return { active: s.active === true, phase: s.phase ?? "off" };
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
    return { ok: true, status: "already_ready", phase: initial.phase, started: false };
  }

  let started = false;
  let sawConnecting = initial.phase === "connecting" || initial.phase === "reconnecting";
  if (!initial.active && !sawConnecting) {
    if (params.isOverlayMicOpen?.()) params.stopOverlayMic?.();
    params.pressMic();
    started = true;
  }

  const startNow = safeNow();
  let deadline = Number.isFinite(startNow) ? startNow + timeoutMs : Number.NaN;
  let polled = false;
  while (true) {
    const cur = readLiveState();
    if (cur.phase === "connecting" || cur.phase === "reconnecting") {
      sawConnecting = true;
    }
    if (cur.active && isLivePhaseReadyForSend(cur.phase)) {
      return { ok: true, status: "ready", phase: cur.phase, started };
    }
    if (polled) {
      if (cur.phase === "error") {
        return { ok: false, status: "failed", phase: "error", started };
      }
      if (sawConnecting && !cur.active && cur.phase === "off") {
        return { ok: false, status: "failed", phase: "off", started };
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
    return { ok: true, status: "ready", phase: finalState.phase, started };
  }
  if (finalState.active || finalState.phase === "connecting" || finalState.phase === "reconnecting") {
    return { ok: true, status: "connecting", phase: finalState.phase, started };
  }
  return { ok: false, status: "failed", phase: finalState.phase, started };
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
  const text = typeof params.rawText === "string" ? params.rawText.trim() : "";
  if (!text) return { outcome: "empty" };

  let reason: AskSubmitFallbackReason = "inactive";
  if (params.active === true && isLivePhaseReadyForSend(params.phase)) {
    let ok = false;
    try {
      ok = params.sendText(text) === true;
    } catch {
      ok = false;
    }
    if (ok) {
      params.clearAsk?.();
      params.onNotice?.("Sent into the live session.");
      return { outcome: "live", text };
    }
    reason = "send_failed";
    if (params.onChatSend) {
      params.onError?.("Could not send into the live session. Sending via chat instead.");
    }
  } else if (params.phase === "connecting" || params.phase === "reconnecting") {
    reason = params.phase;
    if (params.onChatSend) {
      params.onNotice?.(
        params.phase === "reconnecting"
          ? "Live voice is reconnecting — sending via normal chat so your message is not lost."
          : "Live voice is still connecting — sending via normal chat so your message is not lost.",
      );
    }
  }

  if (!params.onChatSend) {
    params.onError?.("Chat send is unavailable.");
    return { outcome: "unavailable", text, reason };
  }
  params.onChatSend(text);
  params.clearAsk?.();
  return { outcome: "chat", text, reason };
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
  if (params.dictating || params.isOverlayMicOpen?.()) {
    params.stopOverlayMic?.();
  }
  if (params.phase === "reconnecting") {
    params.onNotice?.("Live voice is reconnecting…");
    return { action: "already_reconnecting" };
  }
  if (params.phase === "connecting") {
    params.onNotice?.("Live voice is already connecting…");
    return { action: "already_connecting" };
  }
  if (params.active) {
    return { action: "already_active" };
  }
  params.pressMic();
  return { action: "started" };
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
  if (params.phase === "connecting" || params.phase === "reconnecting") {
    params.onNotice?.("End the live call before using dictation.");
    return { allowed: false, reason: "live_connecting" };
  }
  if (params.active) {
    params.onNotice?.("End the live call before using dictation.");
    return { allowed: false, reason: "live_active" };
  }
  if (params.isLiveOccupied?.()) {
    params.onNotice?.("End the live call before using dictation.");
    return { allowed: false, reason: "live_occupied" };
  }
  params.onDictateToggle?.();
  return { allowed: true };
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
  if (!Array.isArray(params.frames) || params.frames.length === 0) {
    return { sent: 0, aborted: true, reason: "empty" };
  }
  if (params.isCancelled()) {
    return { sent: 0, aborted: true, reason: "cancelled" };
  }

  params.onNotice?.(`Sampled ${params.frames.length} video frame(s).`);

  const maxFrames =
    typeof params.maxFrames === "number" && Number.isFinite(params.maxFrames)
      ? Math.max(1, Math.floor(params.maxFrames))
      : 3;
  const safeFileName = sanitizeAttachmentName(params.fileName) || "video.mp4";
  const batch = params.frames.slice(0, maxFrames);
  let sent = 0;
  let wasLiveActive = params.getLiveActive();

  for (let i = 0; i < batch.length; i += 1) {
    if (params.isCancelled()) {
      return { sent, aborted: true, reason: "cancelled" };
    }
    const frame = batch[i];
    if (typeof frame !== "string" || !frame.trim()) {
      continue;
    }
    if (sent > 0 && wasLiveActive && !params.getLiveActive()) {
      params.onNotice?.("Stopped sending remaining video frames because live voice ended.");
      return { sent, aborted: true, reason: "live_ended" };
    }
    await params.pushFrame(frame, `Video frame from ${safeFileName}`);
    sent += 1;
    if (params.getLiveActive()) {
      wasLiveActive = true;
    }
  }

  return { sent, aborted: false };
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
  let tracks: ReadonlyArray<{ stop(): void }>;
  try {
    if (typeof stream.getTracks !== "function") return;
    tracks = stream.getTracks() ?? [];
  } catch {
    return;
  }
  for (const track of tracks) {
    try {
      track?.stop();
    } catch {
      /* ignore track stop errors */
    }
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
      target.stop();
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
      params.onScreenOnChange(false);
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
    if (disposed) return { status: "cancelled" };
    if (active || starting) {
      stop();
      return { status: "stopped" };
    }

    const mySeq = ++seq;
    starting = true;
    const isCancelled = () => disposed || seq !== mySeq;

    let opened: { ok: true; stream: S } | { ok: false; error?: string };
    try {
      opened = await params.openScreenStream();
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : "Screen share was cancelled or isn't available.";
      if (!isCancelled()) {
        starting = false;
        params.onAttachMsg?.(msg);
        params.onError?.(msg);
        params.onNotice?.(msg);
      }
      return { status: "open_failed", error: msg };
    }
    if (!opened || !opened.ok) {
      const msg = opened?.error || "Screen share was cancelled or isn't available.";
      if (!isCancelled()) {
        starting = false;
        params.onAttachMsg?.(msg);
        params.onError?.(msg);
        params.onNotice?.(msg);
      }
      return { status: "open_failed", error: msg };
    }

    if (isCancelled()) {
      stopStreamTracks(opened.stream);
      return { status: "cancelled" };
    }

    if (!params.getLiveActive()) {
      params.onNotice?.("Starting live voice for screen share…");
      let started: EnsureLiveResult;
      try {
        started = await params.ensureLive();
      } catch (err) {
        stopStreamTracks(opened.stream);
        const msg = err instanceof Error && err.message ? err.message : "Could not start live voice for screen share.";
        if (!isCancelled()) {
          starting = false;
          params.onAttachMsg?.(msg);
          params.onError?.(msg);
        }
        return { status: "live_failed", error: msg };
      }
      if (isCancelled()) {
        stopStreamTracks(opened.stream);
        return { status: "cancelled" };
      }
      if (!started || !started.ok) {
        starting = false;
        stopStreamTracks(opened.stream);
        const msg = "Could not start live voice for screen share.";
        params.onAttachMsg?.(msg);
        params.onError?.(msg);
        return { status: "live_failed", error: msg };
      }
    }

    let nextHandle: ScreenShareHandleLike;
    try {
      nextHandle = await params.startFrameStream(opened.stream);
    } catch (err) {
      stopStreamTracks(opened.stream);
      const msg = err instanceof Error && err.message ? err.message : "Could not start screen share stream.";
      if (!isCancelled()) {
        starting = false;
        params.onAttachMsg?.(msg);
        params.onError?.(msg);
      }
      return { status: "stream_failed", error: msg };
    }

    if (isCancelled()) {
      safeStopHandle(nextHandle);
      stopStreamTracks(opened.stream);
      return { status: "cancelled" };
    }

    handle = nextHandle;
    starting = false;
    active = true;
    params.onScreenOnChange(true);
    if (isCancelled()) {
      return { status: "cancelled" };
    }
    try {
      const videoTrack = opened.stream.getVideoTracks?.()[0];
      if (videoTrack && typeof videoTrack.addEventListener === "function") {
        const onEnded = () => {
          if (!disposed && seq === mySeq) stop();
        };
        videoTrack.addEventListener("ended", onEnded);
        detachEndedListener = () => {
          videoTrack.removeEventListener?.("ended", onEnded);
        };
      }
    } catch {
      /* ignore non-fatal video track listener errors */
    }
    return { status: "started" };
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
  if (params.isCancelled()) {
    return { status: "cancelled", stage: "before_start" };
  }

  const nativeImage = params.realtimeNativeInputImage ?? REALTIME_NATIVE_INPUT_IMAGE;
  if (!params.getLiveActive()) {
    params.onNotice?.(
      "Not live yet — starting live voice, then attaching via chat/vision fallback (realtime has no native input_image).",
    );
    let started: EnsureLiveResult;
    try {
      started = await params.ensureLive();
    } catch {
      started = { ok: false, status: "failed", phase: "error", started: false };
    }
    if (params.isCancelled()) {
      return { status: "cancelled", stage: "after_ensure_live" };
    }
    if (!started?.ok && !params.onChatAttachText) {
      return { status: "live_failed" };
    }
  } else if (!nativeImage) {
    params.onNotice?.(
      "Realtime ignores input_image — using chat/vision fallback and speaking the reply on the same output.",
    );
  }

  let analysis = "";
  try {
    analysis = await params.analyzeImage(params.jpegBase64);
  } catch {
    analysis = "Vision analysis was unavailable.";
  }

  if (params.isCancelled()) {
    return { status: "cancelled", stage: "after_analyze" };
  }

  const result = dispatchVisionAttachment({
    jpegBase64: params.jpegBase64,
    caption: params.caption,
    analysis,
    sendText: params.sendText,
    attachImageContext: params.attachImageContext,
    onChatAttachText: params.onChatAttachText,
    onNotice: params.onNotice,
    fileName: params.fileName,
  });

  return { status: "dispatched", result };
}
