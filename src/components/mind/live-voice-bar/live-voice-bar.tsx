/**
 * Wired Grok composer + live-call chrome.
 * DOM mirrors Visual Polish voice-ui (pass 10c/d) so styles.css skins apply after merge.
 * Do not edit styles.css. Tailwind kept to layout/safety only where VP CSS is absent.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { analyzeImageFile } from "@/lib/mind/server";
import { useLiveVoiceSession } from "@/lib/mind/voice-live/use-live-voice-session";
import { isLiveVoiceOccupied } from "@/lib/mind/voice-live/occupancy";
import {
  MAX_TEXT_FILE_CHARS,
  MAX_VIDEO_FRAMES,
  REALTIME_NATIVE_INPUT_IMAGE,
  SCREEN_FRAME_INTERVAL_MS,
  createScreenFrameDispatcher,
  createScreenShareController,
  dispatchAskSubmit,
  dispatchDictateToggle,
  dispatchStartSpeak,
  dispatchTextFileAttachment,
  dispatchVideoAttachment,
  ensureLiveSession,
  runVisionFallback,
  validateAttachment,
} from "@/lib/mind/voice-live/attachments";
import { barRootStyle } from "@/lib/mind/voice-live/bar-state";
import { getVoiceMode, setVoiceModeStore } from "@/lib/mind/voice/mode-store";
import { toggleVoiceMode, type VoiceRoutingMode } from "@/lib/mind/voice/mode";
import {
  readStoredVoiceChoice,
  writeStoredVoiceChoice,
  type XaiBuiltinVoice,
} from "@/lib/mind/voice/voices";
import { VoicePicker } from "@/components/mind/voice-picker";
import { VoiceModeBadge } from "@/components/mind/voice-mode-badge";
import { matchesVoiceToggleShortcut } from "@/lib/mind/voice/shortcut";
import type { LiveVoiceUiAttr } from "@/lib/mind/voice-live/types";
import {
  captureCameraJpeg,
  fileToBase64,
  openScreenStream,
  readTextFile,
  sampleVideoFrames,
  startMediaFrameStream,
} from "./frame-capture";
import {
  PIPELINE_MODE_OPTIONS,
  WIRE_SAMPLE_RATE_OPTIONS,
  createWsConfigGuard,
  formatPipecatHealthStatus,
  formatPipelineTransportStatus,
  formatWireSampleRateStatus,
  shouldCloseSettingsOnEscape,
  validatePipecatWsUrl,
  type PipecatHealthUiState,
} from "./settings-popover";
import "./mobile-nav-clearance.css";

export type LiveVoiceBarProps = {
  isOverlayMicOpen: () => boolean;
  stopOverlayMic: () => void;
  onUserTranscript: (text: string) => void;
  onAssistantTranscript: (text: string) => void;
  onError?: (message: string) => void;
  onNotice?: (message: string) => void;
  onChatSend?: (text: string) => void;
  onChatAttachText?: (text: string, name: string) => void;
  dictating?: boolean;
  onDictateToggle?: () => void;
  askValue?: string;
  onAskChange?: (value: string) => void;
  /** Existing model picker (Logic-owned) — wrapped in .composer-bar__model. */
  modelPickerSlot?: ReactNode;
};

function speakAttr(ui: LiveVoiceUiAttr): LiveVoiceUiAttr {
  return ui || "off";
}

export function LiveVoiceBar(props: LiveVoiceBarProps) {
  const live = useLiveVoiceSession({
    isOverlayMicOpen: props.isOverlayMicOpen,
    onUserTranscript: props.onUserTranscript,
    onAssistantTranscript: props.onAssistantTranscript,
    onError: props.onError,
    onNotice: props.onNotice,
  });

  const inCall = live.active;
  const uiAttr = speakAttr(live.uiAttr || "off");
  const dictationState = props.dictating ? "recording" : "idle";

  const [localAsk, setLocalAsk] = useState("");
  const ask = props.askValue !== undefined ? props.askValue : localAsk;
  const setAsk = (value: string) => {
    if (props.onAskChange) props.onAskChange(value);
    else setLocalAsk(value);
  };

  const [attachOpen, setAttachOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [attachMsg, setAttachMsg] = useState<string | null>(null);
  const [screenOn, setScreenOn] = useState(false);
  const [voiceMode, setVoiceMode] = useState<VoiceRoutingMode>(() => getVoiceMode());
  const [wsUrlDraft, setWsUrlDraft] = useState(() => live.pipecatWsUrl);
  const [wsUrlError, setWsUrlError] = useState<string | null>(null);
  const [wsHealth, setWsHealth] = useState<PipecatHealthUiState>({ status: "idle" });
  const [voiceChoice, setVoiceChoice] = useState<XaiBuiltinVoice>(() =>
    readStoredVoiceChoice(typeof localStorage === "undefined" ? null : localStorage),
  );

  const liveStateRef = useRef({
    active: live.active,
    phase: live.state.phase,
    pressMic: live.pressMic,
    sendText: live.sendText,
    attachImageContext: live.attachImageContext,
  });
  liveStateRef.current = {
    active: live.active,
    phase: live.state.phase,
    pressMic: live.pressMic,
    sendText: live.sendText,
    attachImageContext: live.attachImageContext,
  };
  const callbacksRef = useRef({
    onError: props.onError,
    onNotice: props.onNotice,
    onChatAttachText: props.onChatAttachText,
  });
  callbacksRef.current = {
    onError: props.onError,
    onNotice: props.onNotice,
    onChatAttachText: props.onChatAttachText,
  };
  const wsConfigGuardRef = useRef(createWsConfigGuard());
  const photoInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const videoDispatchSeqRef = useRef(0);
  const visionDispatchSeqRef = useRef(0);

  const ensureLive = useCallback(async () => {
    return ensureLiveSession({
      getLiveState: () => ({
        active: liveStateRef.current.active,
        phase: liveStateRef.current.phase,
      }),
      pressMic: () => liveStateRef.current.pressMic(),
      isOverlayMicOpen: props.isOverlayMicOpen,
      stopOverlayMic: props.stopOverlayMic,
    });
  }, [props.isOverlayMicOpen, props.stopOverlayMic]);

  const ensureLiveRef = useRef(ensureLive);
  ensureLiveRef.current = ensureLive;

  const screenControllerRef = useRef<ReturnType<typeof createScreenShareController<MediaStream>> | null>(null);
  if (!screenControllerRef.current) {
    screenControllerRef.current = createScreenShareController<MediaStream>({
      openScreenStream,
      getLiveActive: () => liveStateRef.current.active,
      ensureLive: () => ensureLiveRef.current(),
      startFrameStream: (stream) => {
        const screenDispatcher = createScreenFrameDispatcher({
          getLiveState: () => ({
            active: liveStateRef.current.active,
            phase: liveStateRef.current.phase,
          }),
          sendText: (text) => liveStateRef.current.sendText(text),
          attachImageContext: (jpeg, caption) => liveStateRef.current.attachImageContext(jpeg, caption),
        });
        return startMediaFrameStream(
          stream,
          async (b64) => {
            screenDispatcher.dispatch(b64);
          },
          SCREEN_FRAME_INTERVAL_MS,
        );
      },
      onScreenOnChange: (on) => {
        if (mountedRef.current) setScreenOn(on);
      },
      onAttachMsg: (msg) => {
        if (mountedRef.current) setAttachMsg(msg);
      },
      onError: (msg) => callbacksRef.current.onError?.(msg),
      onNotice: (msg) => callbacksRef.current.onNotice?.(msg),
    });
  }

  const stopScreen = useCallback(() => {
    screenControllerRef.current?.stop();
  }, []);

  const endEverything = useCallback(() => {
    stopScreen();
    videoDispatchSeqRef.current += 1;
    visionDispatchSeqRef.current += 1;
    live.end();
    setAttachOpen(false);
    setSettingsOpen(false);
  }, [live, stopScreen]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!matchesVoiceToggleShortcut(event)) return;
      if (!live.active && !isLiveVoiceOccupied()) return;
      event.preventDefault();
      event.stopPropagation();
      endEverything();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [live.active, endEverything]);

  useEffect(() => {
    if (!live.active) stopScreen();
  }, [live.active, stopScreen]);

  useEffect(() => () => {
    mountedRef.current = false;
    videoDispatchSeqRef.current += 1;
    visionDispatchSeqRef.current += 1;
    screenControllerRef.current?.dispose();
    wsConfigGuardRef.current.dispose();
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (!shouldCloseSettingsOnEscape(event.key, true)) return;
      event.preventDefault();
      event.stopPropagation();
      setSettingsOpen(false);
    };
    const onPointer = (event: MouseEvent) => {
      const root = settingsRef.current;
      const target = event.target as Node | null;
      if (!root || !target) return;
      if (root.contains(target)) return;
      setSettingsOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onPointer, true);
    };
  }, [settingsOpen]);

  const pushVisionFallback = useCallback(
    async (jpegBase64: string, caption: string, isCancelled?: () => boolean) => {
      const seq = visionDispatchSeqRef.current;
      const cancelled =
        isCancelled ?? (() => !mountedRef.current || visionDispatchSeqRef.current !== seq);
      await runVisionFallback({
        jpegBase64,
        caption,
        isCancelled: cancelled,
        getLiveActive: () => liveStateRef.current.active,
        ensureLive,
        analyzeImage: async (b64) => {
          const result = await analyzeImageFile({
            data: {
              name: "live-attach.jpg",
              bytes: Math.ceil((b64.length * 3) / 4),
              imageBase64: b64.slice(0, 180_000),
            },
          });
          if (result && typeof result === "object" && "text" in result && result.text) {
            return String(result.text).slice(0, 1500);
          }
          if (result && typeof result === "object" && "error" in result && result.error) {
            return `Vision note: ${String(result.error)}`;
          }
          return "";
        },
        sendText: (text) => liveStateRef.current.sendText(text),
        attachImageContext: (jpeg, cap) => liveStateRef.current.attachImageContext(jpeg, cap),
        onChatAttachText: props.onChatAttachText,
        onNotice: props.onNotice,
        realtimeNativeInputImage: REALTIME_NATIVE_INPUT_IMAGE,
      });
    },
    [ensureLive, props.onChatAttachText, props.onNotice],
  );

  const onAskSubmit = (event: FormEvent) => {
    event.preventDefault();
    dispatchAskSubmit({
      rawText: ask,
      active: liveStateRef.current.active,
      phase: liveStateRef.current.phase,
      sendText: (text) => liveStateRef.current.sendText(text),
      onChatSend: props.onChatSend,
      clearAsk: () => setAsk(""),
      onNotice: props.onNotice,
      onError: props.onError,
    });
  };

  const startSpeak = () => {
    dispatchStartSpeak({
      active: liveStateRef.current.active,
      phase: liveStateRef.current.phase,
      dictating: props.dictating,
      isOverlayMicOpen: props.isOverlayMicOpen,
      stopOverlayMic: props.stopOverlayMic,
      pressMic: () => liveStateRef.current.pressMic(),
      onNotice: props.onNotice,
    });
  };

  const onDictate = () => {
    dispatchDictateToggle({
      active: liveStateRef.current.active,
      phase: liveStateRef.current.phase,
      isLiveOccupied: isLiveVoiceOccupied,
      onDictateToggle: props.onDictateToggle,
      onNotice: props.onNotice,
    });
  };

  const toggleScreen = async () => {
    await screenControllerRef.current?.toggle();
  };

  const onPlusItem = async (id: "camera" | "photo" | "video" | "files") => {
    setAttachOpen(false);
    if (id === "camera") {
      const seq = visionDispatchSeqRef.current;
      const isCancelled = () => !mountedRef.current || visionDispatchSeqRef.current !== seq;
      const snap = await captureCameraJpeg();
      if (isCancelled()) return;
      if (!snap.ok) {
        setAttachMsg(snap.error);
        props.onError?.(snap.error);
        return;
      }
      await pushVisionFallback(snap.base64, "Camera snapshot", isCancelled);
      return;
    }
    if (id === "photo") photoInputRef.current?.click();
    else if (id === "video") videoInputRef.current?.click();
    else fileInputRef.current?.click();
  };

  const handlePhotoFiles = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const seq = visionDispatchSeqRef.current;
    const isCancelled = () => !mountedRef.current || visionDispatchSeqRef.current !== seq;
    try {
      const check = validateAttachment(file, "photo");
      if (!check.ok) {
        setAttachMsg(check.error);
        return;
      }
      const b64 = await fileToBase64(file);
      if (isCancelled()) return;
      await pushVisionFallback(b64, `Photo: ${file.name}`, isCancelled);
    } catch {
      if (mountedRef.current) setAttachMsg("Could not read that photo.");
    } finally {
      if (photoInputRef.current) photoInputRef.current.value = "";
    }
  };

  const handleVideoFiles = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const seq = ++videoDispatchSeqRef.current;
    const isCancelled = () => !mountedRef.current || videoDispatchSeqRef.current !== seq;
    try {
      const check = validateAttachment(file, "video");
      if (!check.ok) {
        setAttachMsg(check.error);
        return;
      }
      const sampled = await sampleVideoFrames(file, MAX_VIDEO_FRAMES);
      if (isCancelled()) return;
      if (!sampled.ok) {
        setAttachMsg(sampled.error);
        return;
      }
      await dispatchVideoAttachment({
        fileName: file.name,
        frames: sampled.frames,
        maxFrames: 3,
        isCancelled,
        getLiveActive: () => liveStateRef.current.active,
        pushFrame: (frame, caption) => pushVisionFallback(frame, caption, isCancelled),
        onNotice: props.onNotice,
      });
    } catch {
      if (mountedRef.current) setAttachMsg("Could not read that video.");
    } finally {
      if (videoInputRef.current) videoInputRef.current.value = "";
    }
  };

  const handleTextFiles = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const check = validateAttachment(file, "files");
      if (!check.ok) {
        setAttachMsg(check.error);
        return;
      }
      const text = await readTextFile(file, MAX_TEXT_FILE_CHARS);
      if (!mountedRef.current) return;
      dispatchTextFileAttachment({
        fileName: file.name,
        text,
        liveActive: liveStateRef.current.active,
        sendText: (payload) => liveStateRef.current.sendText(payload),
        onChatAttachText: props.onChatAttachText,
        onNotice: props.onNotice,
      });
    } catch {
      if (mountedRef.current) setAttachMsg("Could not read that file.");
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  useLayoutEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia("(max-width: 767.98px)");
    const apply = () => {
      if (!mq.matches) {
        root.style.removeProperty("--spv-f1-clearance");
        return;
      }
      const nav = document.querySelector('nav[aria-label="Primary"]');
      if (!nav) return;
      const plus = nav.querySelector('button[aria-label="New chat"]');
      const navTop = nav.getBoundingClientRect().top;
      const plusTop = plus?.getBoundingClientRect().top ?? navTop;
      const obstruct = Math.min(navTop, plusTop);
      const px = Math.max(0, Math.ceil(window.innerHeight - obstruct + 8));
      root.style.setProperty("--spv-f1-clearance", `${px}px`);
    };
    apply();
    const nav = document.querySelector('nav[aria-label="Primary"]');
    const ro = new ResizeObserver(apply);
    if (nav) ro.observe(nav);
    const plus = nav?.querySelector('button[aria-label="New chat"]');
    if (plus) ro.observe(plus);
    window.addEventListener("resize", apply);
    mq.addEventListener("change", apply);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", apply);
      mq.removeEventListener("change", apply);
      root.style.removeProperty("--spv-f1-clearance");
    };
  }, []);

  const style = barRootStyle(live.level) as CSSProperties;
  const muted = live.muted || uiAttr === "muted";
  const pipelineStatus = formatPipelineTransportStatus({
    pipelineMode: live.pipelineMode,
    requestedPipelineMode: live.requestedPipelineMode,
    activeTransport: live.activeTransport,
    fallbackReason: live.fallbackReason,
  });
  const wsHealthStatus = formatPipecatHealthStatus(wsHealth);
  const wireRateStatus = formatWireSampleRateStatus(live.wireSampleRate, {
    negotiatedRate: live.negotiatedWireSampleRate,
    active: live.active,
    activeTransport: live.activeTransport,
  });

  const onSaveWsUrl = async () => {
    const validated = validatePipecatWsUrl(wsUrlDraft);
    if (!validated.ok) {
      setWsUrlError(validated.error);
      return;
    }
    setWsUrlError(null);
    const token = wsConfigGuardRef.current.beginUrlSave();
    setWsHealth({ status: "idle" });
    const saved = await live.setPipecatWsUrl(validated.url);
    if (!token.isCurrent()) return;
    setWsUrlDraft(saved);
  };

  const onCheckWsHealth = async () => {
    const validated = validatePipecatWsUrl(wsUrlDraft);
    if (!validated.ok) {
      wsConfigGuardRef.current.invalidateHealthChecks();
      setWsUrlError(validated.error);
      setWsHealth({ status: "error", url: wsUrlDraft.trim(), error: validated.error });
      return;
    }
    setWsUrlError(null);
    const token = wsConfigGuardRef.current.beginHealthCheck();
    setWsHealth({ status: "checking", url: validated.url });
    const res = await live.checkPipecatHealth(validated.url);
    if (!token.isCurrent()) return;
    if (res.ok) {
      setWsHealth({ status: "ok", url: res.url, latencyMs: res.latencyMs });
    } else {
      setWsHealth({
        status: "error",
        url: res.url,
        error: res.error,
        latencyMs: res.latencyMs,
      });
    }
  };

  const settingsPopover = settingsOpen ? (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Live voice settings"
      className="absolute right-0 bottom-16 z-50 w-72 rounded-2xl border border-white/10 bg-zinc-900 p-3 shadow-2xl"
    >
      <VoiceModeBadge
        mode={voiceMode}
        listening={uiAttr === "listening" || uiAttr === "user-speaking" || uiAttr === "assistant-speaking"}
        onToggle={() => setVoiceMode(setVoiceModeStore(toggleVoiceMode(voiceMode)))}
      />
      <div className="mt-3" data-testid="live-voice-bar-pipeline-section">
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-zinc-400">
          <span>Speak pipeline</span>
          <span data-testid="live-voice-bar-pipeline-badge" className="font-medium text-zinc-200">
            {pipelineStatus.badge}
          </span>
        </div>
        <div
          role="group"
          aria-label="Speak pipeline mode"
          className="grid grid-cols-3 gap-1 rounded-xl border border-white/10 bg-zinc-950/70 p-1"
        >
          {PIPELINE_MODE_OPTIONS.map((opt) => {
            const selected = live.pipelineMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`live-voice-bar-pipeline-${opt.id}`}
                aria-pressed={selected}
                title={opt.subtitle}
                onClick={() => void live.setPipelineMode(opt.id)}
                className={`rounded-lg px-1.5 py-1 text-[11px] font-medium transition-colors ${
                  selected
                    ? "bg-white/15 text-white"
                    : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <p className="mt-1 text-[11px] text-zinc-400" data-testid="live-voice-bar-transport-label">
          Transport: {pipelineStatus.transportLabel}
        </p>
        <div className="mt-2 space-y-1.5" data-testid="live-voice-bar-ws-config">
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <label htmlFor="live-voice-pipecat-ws-url">Pipecat WS URL</label>
            <span
              data-testid="live-voice-bar-ws-health-status"
              data-health-tone={wsHealthStatus.tone}
              className={
                wsHealthStatus.tone === "ok"
                  ? "font-medium text-emerald-300"
                  : wsHealthStatus.tone === "error"
                    ? "font-medium text-amber-300"
                    : "text-zinc-400"
              }
            >
              {wsHealthStatus.label}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <input
              id="live-voice-pipecat-ws-url"
              type="url"
              value={wsUrlDraft}
              onChange={(e) => {
                wsConfigGuardRef.current.invalidateHealthChecks();
                setWsUrlDraft(e.target.value);
                if (wsUrlError) setWsUrlError(null);
                if (wsHealth.status !== "idle") setWsHealth({ status: "idle" });
              }}
              placeholder="ws://127.0.0.1:8765/ws"
              data-testid="live-voice-bar-ws-url-input"
              className="min-w-0 flex-1 rounded-lg border border-white/10 bg-zinc-950/80 px-2 py-1 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:border-white/30 focus:outline-none"
            />
            <button
              type="button"
              data-testid="live-voice-bar-ws-url-save"
              onClick={() => void onSaveWsUrl()}
              className="rounded-lg border border-white/10 bg-white/10 px-2 py-1 text-[11px] font-medium text-zinc-100 hover:bg-white/15"
            >
              Save
            </button>
            <button
              type="button"
              data-testid="live-voice-bar-ws-health-btn"
              disabled={wsHealth.status === "checking"}
              onClick={() => void onCheckWsHealth()}
              className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] font-medium text-zinc-200 hover:bg-white/15 disabled:opacity-50"
            >
              Test
            </button>
          </div>
          {wsUrlError ? (
            <p className="text-[11px] text-amber-300" role="alert" data-testid="live-voice-bar-ws-url-error">
              {wsUrlError}
            </p>
          ) : wsHealthStatus.tone === "error" && wsHealthStatus.detail ? (
            <p className="text-[11px] text-amber-300" role="status" data-testid="live-voice-bar-ws-health-detail">
              {wsHealthStatus.detail}
            </p>
          ) : null}
        </div>
        <div className="mt-2 space-y-1" data-testid="live-voice-bar-wire-rate-section">
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span>Wire bandwidth</span>
            <span data-testid="live-voice-bar-wire-rate-badge" className="font-medium text-zinc-200">
              {wireRateStatus.label} · {wireRateStatus.kbps} kbps
            </span>
          </div>
          <div
            role="group"
            aria-label="Pipecat wire sample rate"
            className="grid grid-cols-2 gap-1 rounded-xl border border-white/10 bg-zinc-950/70 p-1"
          >
            {WIRE_SAMPLE_RATE_OPTIONS.map((opt) => {
              const selected = live.wireSampleRate === opt.rate;
              return (
                <button
                  key={opt.rate}
                  type="button"
                  data-testid={`live-voice-bar-wire-rate-${opt.rate}`}
                  aria-pressed={selected}
                  title={opt.subtitle}
                  onClick={() => void live.setWireSampleRate(opt.rate)}
                  className={`rounded-lg px-1.5 py-1 text-[11px] font-medium transition-colors ${
                    selected
                      ? "bg-white/15 text-white"
                      : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {wireRateStatus.negotiationLabel ? (
            <p
              data-testid="live-voice-bar-wire-rate-negotiation"
              role="status"
              className={`text-[11px] ${
                wireRateStatus.negotiationTone === "confirmed"
                  ? "text-emerald-300"
                  : wireRateStatus.negotiationTone === "mismatch"
                    ? "text-amber-300"
                    : "text-zinc-400"
              }`}
            >
              {wireRateStatus.negotiationLabel}
            </p>
          ) : null}
        </div>
        {pipelineStatus.fallbackMessage ? (
          <p
            className="mt-1.5 rounded-lg border border-amber-400/25 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200"
            role="status"
            data-testid="live-voice-bar-fallback-reason"
          >
            {pipelineStatus.fallbackMessage}
          </p>
        ) : null}
      </div>
      <div className="mt-3">
        <VoicePicker
          value={voiceChoice}
          onChange={(v) => {
            setVoiceChoice(v);
            writeStoredVoiceChoice(v, typeof localStorage === "undefined" ? null : localStorage);
          }}
        />
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <button type="button" className="text-xs" onClick={live.toggleSpeaker} aria-pressed={live.speakerMuted}>
          Output {live.speakerMuted ? "muted" : "on"}
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={live.volume}
          aria-label="Output volume"
          onChange={(e) => live.setOutputVolume(Number(e.target.value))}
        />
      </div>
    </div>
  ) : null;

  const fileInputs = (
    <>
      <input ref={photoInputRef} type="file" accept="image/*" className="hidden" onChange={(e) => void handlePhotoFiles(e.target.files)} />
      <input ref={videoInputRef} type="file" accept="video/*" className="hidden" onChange={(e) => void handleVideoFiles(e.target.files)} />
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.md,.markdown,.csv,.json,.ts,.tsx,.js,.jsx,.py,.rs,.go,.java,.c,.cpp,.h,.html,.css,.yml,.yaml,.toml,.xml,.log,text/*,application/json"
        className="hidden"
        onChange={(e) => void handleTextFiles(e.target.files)}
      />
    </>
  );

  if (!inCall) {
    return (
      <div
        className="composer-bar is-fixed composer-bar--clear-nav"
        data-testid="composer-bar"
        data-model-menu="closed"
        role="region"
        aria-label="Message composer"
        style={style}
      >
        <div className="composer-bar__safe">
          <div className="composer-bar__card">
            <form onSubmit={onAskSubmit}>
              <div className="composer-bar__ask" data-testid="composer-bar-ask">
                <input
                  data-testid="live-voice-bar-input"
                  value={ask}
                  onChange={(e) => setAsk(e.target.value)}
                  placeholder="Ask Anything"
                  aria-label="Ask Anything"
                  className="composer-bar__ask-input w-full bg-transparent outline-none"
                />
              </div>

              <div className="composer-bar__row">
                <div className="composer-bar__left">
                  <div className="relative">
                    <button
                      type="button"
                      className="composer-bar__plus"
                      data-testid="composer-bar-plus"
                      aria-label="Add attachment"
                      aria-expanded={attachOpen}
                      onClick={() => {
                        setAttachOpen((v) => !v);
                        setAttachMsg(null);
                      }}
                    >
                      <span className="composer-bar__plus-glyph" aria-hidden="true" />
                    </button>
                    {attachOpen ? (
                      <ul className="live-voice-bar__plus-menu absolute bottom-12 left-0 z-50 min-w-[12rem] rounded-2xl border border-white/10 bg-zinc-900 p-1 shadow-2xl" role="menu" aria-label="Add media">
                        {(["camera", "photo", "video", "files"] as const).map((id) => (
                          <li key={id} role="none">
                            <button
                              type="button"
                              role="menuitem"
                              className="live-voice-bar__plus-item flex w-full px-3 py-2 text-left text-sm"
                              data-testid={`live-voice-bar-attach-${id}`}
                              onClick={() => void onPlusItem(id)}
                            >
                              <span className={`lvb-ico lvb-ico--${id}`} aria-hidden="true" />
                              {id[0]!.toUpperCase() + id.slice(1)}
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>

                  <div className="composer-bar__model-wrap">
                    <div className="composer-bar__model" data-testid="composer-bar-model">
                      {props.modelPickerSlot ?? (
                        <span className="composer-bar__model-label">Model</span>
                      )}
                    </div>
                  </div>
                </div>

                <div
                  className="composer-voice-btns"
                  data-testid="composer-voice-buttons"
                  data-dictation={dictationState}
                  data-speak={uiAttr}
                  role="group"
                  aria-label="Voice input"
                >
                  <button
                    type="button"
                    className="composer-mic-dictation composer-mic-dictate"
                    data-testid="composer-mic-dictate"
                    data-state={dictationState}
                    aria-label="Dictate"
                    aria-pressed={dictationState === "recording"}
                    onClick={onDictate}
                  >
                    <span className="composer-mic-dictation__glyph" aria-hidden="true" />
                    <span className="composer-mic-dictation__dot" aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    className="composer-speak-live composer-speak-pill"
                    data-testid="composer-speak"
                    data-live-voice={uiAttr}
                    data-state={uiAttr}
                    aria-label="Start voice conversation"
                    aria-pressed={false}
                    onClick={startSpeak}
                  >
                    <span className="composer-speak-live__bars" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                      <i />
                    </span>
                    <span className="composer-speak-live__label">Speak</span>
                  </button>
                </div>
              </div>
            </form>
            {live.error ? (
              <p className="mt-2 px-2 text-xs text-red-300" role="alert" data-testid="live-voice-bar-error">
                {live.error}
              </p>
            ) : null}
            {attachMsg ? (
              <p className="mt-2 px-2 text-xs text-amber-300" role="alert" data-testid="live-voice-bar-attach-msg">
                {attachMsg}
              </p>
            ) : null}
          </div>
        </div>
        {fileInputs}
      </div>
    );
  }

  return (
    <div
      className="live-voice-bar live-voice-control"
      data-live-voice={uiAttr}
      data-state={uiAttr}
      data-pipeline-mode={live.pipelineMode}
      data-voice-transport={live.activeTransport}
      data-testid="live-voice-bar"
      role="region"
      aria-label={`Live voice bar — ${live.label}`}
      style={style}
    >
      <div className="live-voice-bar__glass" aria-hidden="true" />

      <div className="live-voice-bar__controls live-call-grid" role="group" aria-label="Live voice tools">
        <button
          type="button"
          className="live-voice-bar__round live-call-pill"
          data-testid="live-voice-bar-screen"
          aria-label="Screen share"
          aria-pressed={screenOn}
          onClick={() => void toggleScreen()}
        >
          <span className="lvb-ico lvb-ico--screen" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="live-voice-bar__round live-call-pill"
          data-testid="live-voice-bar-speaker"
          aria-label="Speaker"
          aria-pressed={live.speakerMuted}
          onClick={live.toggleSpeaker}
        >
          <span className="lvb-ico lvb-ico--speaker" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="live-voice-bar__round live-voice-bar__mic live-call-pill"
          data-testid="live-voice-bar-mute"
          aria-label={muted ? "Unmute microphone" : "Mute microphone"}
          aria-pressed={muted}
          onClick={() => live.toggleMute()}
        >
          <span className="live-voice-bar__mic-ring" aria-hidden="true" />
          <span className={`lvb-ico lvb-ico--mic${muted ? " is-slashed" : ""}`} aria-hidden="true" />
          <span className="live-voice-bar__mic-dot" aria-hidden="true" />
          <span className="live-voice-bar__mic-dots" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
        </button>
        <div className="relative" ref={settingsRef}>
          <button
            type="button"
            className="live-voice-bar__round live-call-pill"
            data-testid="live-voice-bar-settings"
            aria-label="Voice settings"
            aria-pressed={settingsOpen}
            onClick={() => {
              setSettingsOpen((v) => !v);
              setAttachOpen(false);
            }}
          >
            <span className="lvb-ico lvb-ico--settings" aria-hidden="true" />
          </button>
          {settingsPopover}
        </div>
      </div>

      <div className="live-voice-bar__composer">
        <div className="live-voice-bar__plus-wrap">
          <button
            type="button"
            className="live-voice-bar__plus"
            data-testid="live-voice-bar-plus"
            aria-label="Add attachment"
            aria-expanded={attachOpen}
            onClick={() => {
              setAttachOpen((v) => !v);
              setSettingsOpen(false);
              setAttachMsg(null);
            }}
          >
            <span className="lvb-ico lvb-ico--plus" aria-hidden="true" />
          </button>
          {attachOpen ? (
            <ul className="live-voice-bar__plus-menu" role="menu" aria-label="Add media">
              {(["camera", "photo", "video", "files"] as const).map((id) => (
                <li key={id} role="none">
                  <button
                    type="button"
                    role="menuitem"
                    className="live-voice-bar__plus-item"
                    data-testid={`live-voice-bar-attach-${id}`}
                    onClick={() => void onPlusItem(id)}
                  >
                    <span className={`lvb-ico lvb-ico--${id}`} aria-hidden="true" />
                    {id[0]!.toUpperCase() + id.slice(1)}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        <form className="live-voice-bar__ask" data-testid="live-voice-bar-input" onSubmit={onAskSubmit}>
          <input
            value={ask}
            onChange={(e) => setAsk(e.target.value)}
            placeholder="Ask Anything"
            aria-label="Ask Anything"
            className="live-voice-bar__ask-input w-full bg-transparent outline-none"
          />
        </form>

        <button
          type="button"
          className="live-voice-bar__end live-call-end"
          data-testid="live-voice-bar-end"
          aria-label="End call"
          onClick={endEverything}
        >
          <span className="lvb-ico lvb-ico--hangup" aria-hidden="true" />
        </button>
      </div>

      <span className="live-voice-bar__sr" role="status" aria-live="polite">
        {live.label}
      </span>
      {attachMsg ? (
        <p className="px-3 text-xs text-amber-300" role="alert" data-testid="live-voice-bar-attach-msg">
          {attachMsg}
        </p>
      ) : null}
      {pipelineStatus.fallbackMessage ? (
        <p className="px-3 text-xs text-amber-300" role="status" data-testid="live-voice-bar-fallback-banner">
          {pipelineStatus.fallbackMessage}
        </p>
      ) : null}
      {live.error ? (
        <p className="px-3 text-xs text-red-300" role="alert" data-testid="live-voice-bar-error">
          {live.error}
        </p>
      ) : null}
      {fileInputs}
    </div>
  );
}
