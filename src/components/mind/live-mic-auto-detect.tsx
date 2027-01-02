import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GripVertical, Mic, MicOff, Pause, Play, Square } from "lucide-react";
import { getBearerToken } from "@/lib/auth/client";
import { useMovableFloating } from "@/components/mind/use-movable-floating";
import {
  blobToBase64,
  createDictationRecorder,
  isUsableAudioBlob,
  type DictationRecorder,
} from "@/lib/mind/voice/dictation";
import { sanitizeAudioFilename } from "@/lib/mind/voice/voice-input";
import {
  composeLiveInputValue,
  isEditableInputElement,
  isSecureMicContext,
  mergeSpeechResults,
  resolveMicErrorMessage,
  setNativeInputValue,
  shouldAutoRestartRecognition,
  type SpeechResultListLike,
} from "@/lib/mind/voice/auto-detect-mic";

type SpeechRecInstance = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives?: number;
  start: () => void;
  stop: () => void;
  abort?: () => void;
  onresult: ((ev: { results: SpeechResultListLike }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
};

type SpeechRecCtor = new () => SpeechRecInstance;

function getSpeechCtor(): SpeechRecCtor | null {
  if (typeof window === "undefined") return null;
  const host = window as Window & {
    SpeechRecognition?: SpeechRecCtor;
    webkitSpeechRecognition?: SpeechRecCtor;
  };
  return host.SpeechRecognition ?? host.webkitSpeechRecognition ?? null;
}

function isEmergencyStopActive(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.querySelector('[data-halted="true"], [data-emergency-stop="on"]'),
  );
}

function isLiveSpeakActive(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.querySelector(
      '[data-testid="live-voice-bar"][data-open="true"], [data-testid="speak-stage"][data-open="true"]',
    ),
  );
}

function findPreferredTargetInput(lastFocused: HTMLTextAreaElement | HTMLInputElement | null): HTMLTextAreaElement | HTMLInputElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  if (isEditableInputElement(active) && active.isConnected) return active;
  if (lastFocused && isEditableInputElement(lastFocused) && lastFocused.isConnected) return lastFocused;
  const candidates = [
    '[data-testid="chat-composer-input"]',
    '[data-testid="composer-input"]',
    "#chat-thread form.thread-composer textarea",
    "#chat-thread textarea",
    "textarea.composer-input",
    ".composer textarea",
    "#command-home textarea",
    "#mind-workspace textarea",
  ];
  for (const selector of candidates) {
    const el = document.querySelector(selector);
    if (isEditableInputElement(el) && el.isConnected) return el;
  }
  return null;
}

function syncMicButtons(active: boolean) {
  if (typeof document === "undefined") return;
  document.querySelectorAll<HTMLButtonElement>('[data-testid="composer-mic-dictate"]').forEach((btn) => {
    btn.dataset.state = active ? "recording" : "idle";
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

type MicMode = "idle" | "listening" | "paused" | "transcribing" | "error";

/**
 * Universal auto-detecting microphone bridge for both mobile and desktop.
 * Streams live Web Speech API transcripts directly into the focused input (or main chat composer)
 * with Android Chrome deduplication, mobile Safari premature-onend auto-restart, live RMS level
 * meter feedback, and graceful MediaRecorder -> /api/mind/voice/stt fallback.
 * Mounted inside SilentEdgeRouter so command-app.tsx / chat-pane.tsx stay untouched.
 */
export function LiveMicAutoDetect() {
  const [mode, setMode] = useState<MicMode>("idle");
  const [status, setStatus] = useState("");
  const [level, setLevel] = useState(0);
  const [preview, setPreview] = useState("");
  const [backend, setBackend] = useState<"speech" | "recorder" | null>(null);

  const lastFocusedRef = useRef<HTMLTextAreaElement | HTMLInputElement | null>(null);
  const targetRef = useRef<HTMLTextAreaElement | HTMLInputElement | null>(null);
  const baseValueRef = useRef("");
  const recRef = useRef<SpeechRecInstance | null>(null);
  const recorderRef = useRef<DictationRecorder | null>(null);
  const meterStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restartCountRef = useRef(0);
  const userStoppedRef = useRef(true);
  const modeRef = useRef<MicMode>("idle");
  const backendRef = useRef<"speech" | "recorder" | null>(null);
  const committedTextRef = useRef("");
  const latestPreviewRef = useRef("");
  const micBarRef = useRef<HTMLDivElement>(null);
  const micMovable = useMovableFloating(micBarRef, { id: "live-mic-bar" });

  useEffect(() => {
    modeRef.current = mode;
    syncMicButtons(mode === "listening" || mode === "paused" || mode === "transcribing");
  }, [mode]);

  useEffect(() => {
    backendRef.current = backend;
  }, [backend]);

  const clearTargetHighlight = useCallback(() => {
    const el = targetRef.current;
    if (el) el.classList.remove("mind-mic-active-target");
    targetRef.current = null;
  }, []);

  const stopMeter = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (meterStreamRef.current) {
      try {
        meterStreamRef.current.getTracks().forEach((t) => {
          try { t.stop(); } catch { /* ignore */ }
        });
      } catch { /* ignore */ }
      meterStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      try { void audioCtxRef.current.close().catch(() => undefined); } catch { /* ignore */ }
      audioCtxRef.current = null;
    }
    setLevel(0);
  }, []);

  const stopRecognition = useCallback(() => {
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    const rec = recRef.current;
    recRef.current = null;
    if (!rec) return;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try { rec.abort?.(); } catch { /* ignore */ }
    try { rec.stop(); } catch { /* ignore */ }
  }, []);

  const stopAll = useCallback((nextMode: MicMode = "idle", message = "") => {
    userStoppedRef.current = true;
    stopRecognition();
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder) {
      try { recorder.cancel(); } catch { /* ignore */ }
    }
    stopMeter();
    clearTargetHighlight();
    setBackend(null);
    setMode(nextMode);
    setStatus(message);
    if (nextMode === "idle") setPreview("");
  }, [clearTargetHighlight, stopMeter, stopRecognition]);

  const startLevelMeter = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (userStoppedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      meterStreamRef.current = stream;
      const AudioCtor = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      const ctx = new AudioCtor();
      audioCtxRef.current = ctx;
      void ctx.resume().catch(() => undefined);
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (userStoppedRef.current || !meterStreamRef.current) return;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i]! - 128) / 128;
          sum += v * v;
        }
        const rms = Math.min(1, Math.sqrt(sum / data.length) * 4.5);
        setLevel(rms);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      // Optional visual meter: SpeechRecognition may still run if permission was granted to it directly.
    }
  }, []);

  const startRecorderFallback = useCallback(async () => {
    if (!isSecureMicContext()) {
      stopAll("error", resolveMicErrorMessage("insecure-context"));
      return;
    }
    try {
      stopRecognition();
      const recorder = await createDictationRecorder();
      if (userStoppedRef.current) {
        recorder.cancel();
        return;
      }
      recorderRef.current = recorder;
      setBackend("recorder");
      setMode("listening");
      setStatus("Recording audio — tap Stop to insert transcript into the input.");
      await recorder.start();
      const tick = () => {
        if (userStoppedRef.current || recorderRef.current !== recorder) return;
        setLevel(recorder.getLevel());
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      stopAll("error", resolveMicErrorMessage(name || "NotFoundError"));
    }
  }, [stopAll, stopRecognition]);

  const finishRecorderFallback = useCallback(async () => {
    const recorder = recorderRef.current;
    if (!recorder) {
      stopAll("idle");
      return;
    }
    recorderRef.current = null;
    userStoppedRef.current = true;
    stopMeter();
    setMode("transcribing");
    setStatus("Transcribing audio into input…");
    try {
      const captured = await recorder.stop();
      if (!isUsableAudioBlob(captured.blob, 32)) {
        stopAll("error", "No audio was captured. Speak clearly and try again.");
        return;
      }
      const audioBase64 = await blobToBase64(captured.blob);
      const mime = captured.mime.split(";")[0] || "audio/webm";
      const token = getBearerToken();
      const response = await fetch("/api/mind/voice/stt", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          audioBase64,
          mime,
          filename: sanitizeAudioFilename("dictation", mime),
        }),
      });
      const body = (await response.json().catch(() => ({}))) as { ok?: boolean; text?: string; error?: string };
      if (!response.ok || !body.ok || !body.text?.trim()) {
        stopAll(
          "error",
          response.status === 401
            ? "Sign in for cloud audio transcription, or use Chrome/Edge/Safari for instant on-device mic dictation."
            : body.error || "Could not transcribe that recording.",
        );
        return;
      }
      const target = targetRef.current;
      if (target && target.isConnected) {
        const nextVal = composeLiveInputValue(baseValueRef.current, body.text.trim());
        setNativeInputValue(target, nextVal);
        target.focus();
      }
      stopAll("idle");
    } catch {
      stopAll("error", "Transcription request failed. Check your connection and try again.");
    }
  }, [stopAll, stopMeter]);

  const startSpeechEngine = useCallback((Ctor: SpeechRecCtor) => {
    stopRecognition();
    const rec = new Ctor();
    rec.lang = navigator.language || "en-US";
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    recRef.current = rec;
    setBackend("speech");

    rec.onresult = (event) => {
      if (userStoppedRef.current || recRef.current !== rec || modeRef.current === "paused") return;
      restartCountRef.current = 0;
      const merged = mergeSpeechResults(event.results);
      if (!merged.combined) return;
      latestPreviewRef.current = merged.combined;
      setPreview(merged.combined);
      const target = targetRef.current;
      if (target && target.isConnected) {
        const liveBase = committedTextRef.current
          ? composeLiveInputValue(baseValueRef.current, committedTextRef.current)
          : baseValueRef.current;
        const nextValue = composeLiveInputValue(liveBase, merged.combined);
        if (target.value !== nextValue) {
          setNativeInputValue(target, nextValue);
        }
      }
      setStatus("Detecting speech live into input…");
      if (!meterStreamRef.current) setLevel(merged.interimText ? 0.65 : 0.3);
    };

    rec.onerror = (event) => {
      const code = event?.error ?? "";
      if (userStoppedRef.current || recRef.current !== rec) return;
      if (code === "no-speech" || code === "aborted") {
        setStatus("Listening — speak now…");
        return;
      }
      if (code === "service-not-allowed" || code === "network") {
        setStatus(resolveMicErrorMessage(code));
        void startRecorderFallback();
        return;
      }
      stopAll("error", resolveMicErrorMessage(code));
    };

    rec.onend = () => {
      if (recRef.current !== rec) return;
      recRef.current = null;
      // Preserve text recognized so far before mobile Safari/Android Chrome restarts.
      const target = targetRef.current;
      if (target && target.isConnected && latestPreviewRef.current) {
        baseValueRef.current = target.value;
        committedTextRef.current = "";
        latestPreviewRef.current = "";
      }
      const shouldRestart = shouldAutoRestartRecognition({
        userStopped: userStoppedRef.current || modeRef.current === "paused",
        halted: isEmergencyStopActive(),
        hidden: typeof document !== "undefined" && document.hidden,
        errorCode: null,
        restartCount: restartCountRef.current,
      });
      if (!shouldRestart) {
        if (modeRef.current === "listening") stopAll("idle");
        return;
      }
      restartCountRef.current += 1;
      setStatus("Listening — keeping mic active…");
      restartTimerRef.current = setTimeout(() => {
        if (!userStoppedRef.current && modeRef.current === "listening") {
          startSpeechEngine(Ctor);
        }
      }, 180);
    };

    try {
      rec.start();
    } catch {
      void startRecorderFallback();
    }
  }, [startRecorderFallback, stopAll, stopRecognition]);

  const startListening = useCallback(() => {
    if (isEmergencyStopActive()) {
      setMode("error");
      setStatus("Emergency stop is on. Microphone was not started.");
      return;
    }
    if (isLiveSpeakActive()) {
      setMode("error");
      setStatus("End live Speak conversation before using input dictation.");
      return;
    }
    if (!isSecureMicContext()) {
      setMode("error");
      setStatus(resolveMicErrorMessage("insecure-context"));
      return;
    }
    const target = findPreferredTargetInput(lastFocusedRef.current);
    if (!target) {
      setMode("error");
      setStatus("Tap an input box first, then press Mic.");
      return;
    }

    targetRef.current?.classList.remove("mind-mic-active-target");
    targetRef.current = target;
    target.classList.add("mind-mic-active-target");
    baseValueRef.current = target.value;
    committedTextRef.current = "";
    userStoppedRef.current = false;
    restartCountRef.current = 0;
    setPreview("");
    setMode("listening");
    setStatus("Listening — speak now. Words appear directly in the input.");
    target.focus({ preventScroll: true });

    const Ctor = getSpeechCtor();
    if (Ctor) {
      startSpeechEngine(Ctor);
      void startLevelMeter();
    } else {
      void startRecorderFallback();
    }
  }, [startLevelMeter, startRecorderFallback, startSpeechEngine]);

  const toggleMic = useCallback(() => {
    if (modeRef.current === "listening" || modeRef.current === "paused") {
      if (backendRef.current === "recorder") {
        void finishRecorderFallback();
      } else {
        stopAll("idle");
      }
      return;
    }
    if (modeRef.current === "transcribing") return;
    startListening();
  }, [finishRecorderFallback, startListening, stopAll]);

  const toggleMicRef = useRef(toggleMic);
  toggleMicRef.current = toggleMic;
  const stopAllRef = useRef(stopAll);
  stopAllRef.current = stopAll;

  const togglePause = useCallback(() => {
    if (modeRef.current === "listening") {
      setMode("paused");
      setStatus("Mic paused. Tap Resume to keep dictating.");
      stopRecognition();
      setLevel(0);
    } else if (modeRef.current === "paused") {
      const target = targetRef.current;
      if (target && target.isConnected) {
        baseValueRef.current = target.value;
        committedTextRef.current = "";
      }
      setMode("listening");
      setStatus("Listening — speak now.");
      const Ctor = getSpeechCtor();
      if (Ctor) startSpeechEngine(Ctor);
      else void startRecorderFallback();
    }
  }, [startRecorderFallback, startSpeechEngine, stopRecognition]);

  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      if (isEditableInputElement(e.target)) {
        lastFocusedRef.current = e.target;
      }
    };
    const onClickCapture = (e: MouseEvent) => {
      const el = e.target instanceof Element ? e.target.closest('[data-testid="composer-mic-dictate"]') : null;
      if (!el) return;
      // Take over Mic deterministically so mobile & desktop share the auto-detecting live stream.
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      toggleMicRef.current();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        toggleMicRef.current();
      } else if (e.key === "Escape" && (modeRef.current === "listening" || modeRef.current === "paused")) {
        e.preventDefault();
        stopAllRef.current("idle");
      }
    };
    const onHide = () => {
      if (document.hidden && modeRef.current !== "idle") {
        stopAllRef.current("idle");
      }
    };
    const onPageHide = () => stopAllRef.current("idle");

    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("click", onClickCapture, true);
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("click", onClickCapture, true);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      stopAllRef.current("idle");
    };
  }, []);

  if (mode === "idle" || typeof document === "undefined") return null;

  const barHeights = [0.45, 0.78, 1, 0.72, 0.5];
  const isError = mode === "error";

  const bar = (
    <div
      ref={micBarRef}
      className={`mind-live-mic-bar mind-movable-widget${isError ? " is-error" : ""}${micMovable.dragging ? " is-dragging" : ""}`}
      data-testid="live-mic-auto-bar"
      data-mode={mode}
      data-moved={micMovable.moved ? "true" : "false"}
      style={micMovable.moved ? micMovable.positionStyle : undefined}
      role="status"
      aria-live="polite"
    >
      <button
        type="button"
        data-drag-handle
        className="mind-drag-handle-btn"
        aria-label="Move microphone bar (drag, arrows, or double-click to reset)"
        title="Drag to move · Double-click to reset"
        {...micMovable.dragHandlers}
      >
        <GripVertical size={14} aria-hidden="true" />
      </button>
      <span className="mind-live-mic-bar__icon" aria-hidden="true">
        {isError ? <MicOff size={15} /> : <Mic size={15} />}
      </span>

      {!isError ? (
        <span className="mind-live-mic-bar__meter" aria-hidden="true">
          {barHeights.map((mult, idx) => (
            <i
              key={idx}
              style={{
                transform: `scaleY(${mode === "listening" ? Math.max(0.22, Math.min(1, 0.25 + level * mult)) : 0.2})`,
              }}
            />
          ))}
        </span>
      ) : null}

      <div className="mind-live-mic-bar__copy">
        <strong>
          {mode === "listening"
            ? "Mic live"
            : mode === "paused"
              ? "Mic paused"
              : mode === "transcribing"
                ? "Transcribing…"
                : "Microphone notice"}
        </strong>
        <span>{preview ? `“${preview.slice(-72)}”` : status}</span>
      </div>

      <div className="mind-live-mic-bar__actions">
        {backend === "speech" && (mode === "listening" || mode === "paused") ? (
          <button
            type="button"
            className="mind-live-mic-bar__btn"
            onClick={togglePause}
            aria-label={mode === "paused" ? "Resume listening" : "Pause listening"}
          >
            {mode === "paused" ? <Play size={14} /> : <Pause size={14} />}
          </button>
        ) : null}
        <button
          type="button"
          className="mind-live-mic-bar__btn mind-live-mic-bar__btn--stop"
          data-testid="live-mic-stop"
          onClick={() => (isError ? stopAll("idle") : toggleMic())}
          aria-label={isError ? "Dismiss microphone notice" : "Stop microphone"}
        >
          <Square size={12} />
          <span>{isError ? "Dismiss" : "Stop"}</span>
        </button>
      </div>
    </div>
  );

  return createPortal(bar, document.body);
}
