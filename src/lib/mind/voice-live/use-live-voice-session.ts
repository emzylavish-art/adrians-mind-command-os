/**
 * React hook wrapping VoiceTransportController (Pipecat primary / whisper-loop
 * and xAI Realtime) for the persistent live-voice bar.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { createVoiceClientSecret } from "../server.ts";
import { getVoiceMode } from "../voice/mode-store.ts";
import { readStoredVoiceChoice } from "../voice/voices.ts";
import type { LiveSessionDeps } from "./live-session.ts";
import type { PipelineMode } from "./pipecat-session.ts";
import {
  VoiceTransportController,
  createSafeVoiceSecretMinter,
  createSessionConfigCoordinator,
  probePipecatWsHealth,
  resolveInitialLiveVoiceConfig,
  transportForPipelineMode,
  writeStoredPipecatWireSampleRate,
  writeStoredPipecatWsUrl,
  writeStoredPipelineMode,
  type PipecatWireSampleRate,
  type PipecatWsHealthResult,
  type VoiceTransportResolution,
} from "./transport-selector.ts";
import { phaseToLabel, phaseToUiAttr, type LiveVoicePublicState } from "./types.ts";
import { isLiveVoiceOccupied } from "./occupancy.ts";
import { shouldEndLiveSessionOnEscape } from "./bar-state.ts";
import { readStoredVolume } from "./speaker-gain.ts";

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined" || localStorage === null) return null;
    return typeof localStorage.getItem === "function" ? localStorage : null;
  } catch {
    return null;
  }
}

function safeAbortController(controller: AbortController | null): void {
  if (!controller) return;
  try {
    controller.abort();
  } catch {
    /* ignore */
  }
}

function safeInvoke<T extends unknown[]>(
  fn: ((...args: T) => void) | undefined,
  ...args: T
): void {
  if (typeof fn !== "function") return;
  try {
    fn(...args);
  } catch {
    /* isolate consumer callback errors from voice session lifecycle */
  }
}

const OFF_STATE: LiveVoicePublicState = {
  phase: "off",
  uiAttr: "off",
  label: "Off",
  level: 0,
  muted: false,
  error: null,
  active: false,
  modeBadge: "Direct",
};

export type UseLiveVoiceSessionOptions = {
  pipelineMode?: PipelineMode;
  pipecatWsUrl?: string;
  wireSampleRate?: PipecatWireSampleRate;
  allowFallback?: boolean;
  isOverlayMicOpen?: () => boolean;
  onUserTranscript?: (text: string) => void;
  onAssistantTranscript?: (text: string) => void;
  onError?: (message: string) => void;
  onNotice?: (message: string) => void;
  onTransportChange?: (resolution: VoiceTransportResolution) => void;
  onWireConfig?: (sampleRate: number) => void;
  mintSecret?: LiveSessionDeps["mintSecret"];
};

export function useLiveVoiceSession(options: UseLiveVoiceSessionOptions = {}) {
  const initialConfig = resolveInitialLiveVoiceConfig(options, getSafeLocalStorage());
  const initialMode: PipelineMode = initialConfig.pipelineMode;

  const [state, setState] = useState<LiveVoicePublicState>(OFF_STATE);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [volume, setVolume] = useState(() =>
    readStoredVolume(getSafeLocalStorage()),
  );
  const [pipecatWsUrl, setPipecatWsUrlState] = useState(() => initialConfig.pipecatWsUrl);
  const [wireSampleRate, setWireSampleRateState] = useState<PipecatWireSampleRate>(
    () => initialConfig.wireSampleRate,
  );
  const [negotiatedWireSampleRate, setNegotiatedWireSampleRate] = useState<number | null>(null);
  const [transportResolution, setTransportResolution] =
    useState<VoiceTransportResolution>(() => ({
      requestedMode: initialMode,
      activeMode: initialMode,
      transport: transportForPipelineMode(initialMode),
      fallbackReason: null,
    }));

  const sessionRef = useRef<VoiceTransportController | null>(null);
  const mountedRef = useRef(true);
  const configCoordinatorRef = useRef(createSessionConfigCoordinator());
  const healthProbeAbortRef = useRef<AbortController | null>(null);
  const transportResolutionRef = useRef(transportResolution);
  transportResolutionRef.current = transportResolution;
  const pipecatWsUrlRef = useRef(pipecatWsUrl);
  pipecatWsUrlRef.current = pipecatWsUrl;
  const wireSampleRateRef = useRef(wireSampleRate);
  wireSampleRateRef.current = wireSampleRate;
  const safeOptions: UseLiveVoiceSessionOptions =
    options && typeof options === "object" ? options : {};
  const optionsRef = useRef<UseLiveVoiceSessionOptions>(safeOptions);
  optionsRef.current = safeOptions;

  const ensureSession = useCallback(() => {
    if (sessionRef.current) return sessionRef.current;
    const mint: LiveSessionDeps["mintSecret"] =
      typeof optionsRef.current.mintSecret === "function"
        ? optionsRef.current.mintSecret
        : createSafeVoiceSecretMinter(() => createVoiceClientSecret());

    const session = new VoiceTransportController(
      {
        onState: (next) => {
          if (!mountedRef.current) return;
          setState(next);
        },
        onUserTranscript: (text) => {
          if (!mountedRef.current) return;
          safeInvoke(optionsRef.current.onUserTranscript, text);
        },
        onAssistantTranscript: (text) => {
          if (!mountedRef.current) return;
          safeInvoke(optionsRef.current.onAssistantTranscript, text);
        },
        onError: (message) => {
          if (!mountedRef.current) return;
          safeInvoke(optionsRef.current.onError, message);
        },
        onNotice: (message) => {
          if (!mountedRef.current) return;
          safeInvoke(optionsRef.current.onNotice, message);
        },
        onTransportChange: (res) => {
          if (!mountedRef.current) return;
          setTransportResolution(res);
          safeInvoke(optionsRef.current.onTransportChange, res);
        },
        onWireConfig: (sampleRate) => {
          if (!mountedRef.current) return;
          safeInvoke(optionsRef.current.onWireConfig, sampleRate);
        },
        onNegotiatedWireSampleRateChange: (sampleRate) => {
          if (!mountedRef.current) return;
          setNegotiatedWireSampleRate(sampleRate);
        },
      },
      {
        pipelineMode: transportResolutionRef.current.requestedMode,
        pipecatWsUrl: pipecatWsUrlRef.current,
        wireSampleRate: wireSampleRateRef.current,
        allowFallback: Boolean(optionsRef.current.allowFallback),
        mintSecret: mint,
        isOverlayMicOpen: () => {
          if (typeof optionsRef.current.isOverlayMicOpen !== "function") return false;
          try {
            return Boolean(optionsRef.current.isOverlayMicOpen());
          } catch {
            return false;
          }
        },
        getMode: () => {
          try {
            return getVoiceMode();
          } catch {
            return "default" as ReturnType<typeof getVoiceMode>;
          }
        },
        getVoiceId: () => {
          try {
            return readStoredVoiceChoice(getSafeLocalStorage());
          } catch {
            return readStoredVoiceChoice(null);
          }
        },
      },
    );
    sessionRef.current = session;
    return session;
  }, []);

  const pressMic = useCallback(() => {
    if (!mountedRef.current) return;
    void ensureSession().pressMic();
  }, [ensureSession]);

  /** @deprecated alias — first tap starts, later taps mute */
  const toggle = pressMic;

  const start = useCallback(() => {
    if (!mountedRef.current) return;
    void ensureSession().start();
  }, [ensureSession]);

  const end = useCallback(() => {
    try {
      sessionRef.current?.end("Live voice ended.");
    } catch {
      /* ignore */
    }
    try {
      sessionRef.current?.speaker?.setMuted?.(false);
    } catch {
      /* ignore */
    }
    if (!mountedRef.current) return;
    setSpeakerMuted(false);
    setNegotiatedWireSampleRate(null);
    setState((prev) => ({ ...OFF_STATE, modeBadge: prev.modeBadge, error: null }));
  }, []);

  const toggleMute = useCallback(() => {
    if (!mountedRef.current) return;
    sessionRef.current?.toggleMute();
  }, []);

  const setMuted = useCallback((next: boolean) => {
    if (!mountedRef.current) return;
    sessionRef.current?.setMuted(next);
  }, []);

  const toggleSpeaker = useCallback(() => {
    if (!mountedRef.current) return;
    const session = ensureSession();
    setSpeakerMuted(session.speaker.toggleMute());
  }, [ensureSession]);

  const setOutputVolume = useCallback(
    (v: number) => {
      if (!mountedRef.current) return;
      const session = ensureSession();
      const applied = session.speaker.setVolume(
        v,
        getSafeLocalStorage(),
      );
      setVolume(applied);
    },
    [ensureSession],
  );

  const sendText = useCallback((text: string) => {
    const session = sessionRef.current;
    if (!session || !session.isActive) return false;
    return session.sendText(text);
  }, []);

  const sendBargeIn = useCallback((id?: string) => {
    const session = sessionRef.current;
    if (!session || !session.isActive) return null;
    return session.sendBargeIn(id);
  }, []);

  const attachImageContext = useCallback(
    (jpegBase64: string, caption?: string) => {
      const session = sessionRef.current;
      if (!session || !session.isActive) {
        return {
          native: false,
          captionSent: false,
          note: "Live voice session is not active; using chat vision fallback.",
        };
      }
      return session.attachImageContext(jpegBase64, caption);
    },
    [],
  );

  const setPipelineMode = useCallback(
    (next: PipelineMode): Promise<VoiceTransportResolution> =>
      configCoordinatorRef.current.pipelineMode.run(
        next,
        async (mode) => {
          if (!mountedRef.current) return transportResolutionRef.current;
          const saved = writeStoredPipelineMode(
            mode,
            getSafeLocalStorage(),
          );
          return ensureSession().setPipelineMode(saved);
        },
        () => transportResolutionRef.current,
      ),
    [ensureSession],
  );

  const setPipecatWsUrl = useCallback(
    (nextUrl: string): Promise<string> =>
      configCoordinatorRef.current.pipecatWsUrl.run(
        nextUrl,
        async (url) => {
          if (!mountedRef.current) return pipecatWsUrlRef.current;
          const saved = writeStoredPipecatWsUrl(
            url,
            getSafeLocalStorage(),
          );
          pipecatWsUrlRef.current = saved;
          if (mountedRef.current) setPipecatWsUrlState(saved);
          if (sessionRef.current && mountedRef.current) {
            const applied = await sessionRef.current.setPipecatWsUrl(saved);
            pipecatWsUrlRef.current = applied;
            if (mountedRef.current) setPipecatWsUrlState(applied);
            return applied;
          }
          return saved;
        },
        () => pipecatWsUrlRef.current,
      ),
    [],
  );

  const setWireSampleRate = useCallback(
    (nextRate: PipecatWireSampleRate): Promise<PipecatWireSampleRate> =>
      configCoordinatorRef.current.wireSampleRate.run(
        nextRate,
        async (rate) => {
          if (!mountedRef.current) return wireSampleRateRef.current;
          const saved = writeStoredPipecatWireSampleRate(
            rate,
            getSafeLocalStorage(),
          );
          wireSampleRateRef.current = saved;
          if (mountedRef.current) setWireSampleRateState(saved);
          if (sessionRef.current && mountedRef.current) {
            const applied = await sessionRef.current.setWireSampleRate(saved);
            wireSampleRateRef.current = applied;
            if (mountedRef.current) setWireSampleRateState(applied);
            return applied;
          }
          return saved;
        },
        () => wireSampleRateRef.current,
      ),
    [],
  );

  const checkPipecatHealth = useCallback(
    async (urlOverride?: string): Promise<PipecatWsHealthResult> => {
      const targetUrl = urlOverride ?? pipecatWsUrlRef.current;
      if (!mountedRef.current) {
        return {
          ok: false,
          url: typeof targetUrl === "string" ? targetUrl.trim() : "",
          latencyMs: 0,
          error: "Health check canceled.",
        };
      }
      safeAbortController(healthProbeAbortRef.current);
      let controller: AbortController | null = null;
      if (typeof AbortController === "function") {
        try {
          controller = new AbortController();
        } catch {
          controller = null;
        }
      }
      healthProbeAbortRef.current = controller;
      try {
        return await probePipecatWsHealth(targetUrl, controller ? { signal: controller.signal } : {});
      } finally {
        if (healthProbeAbortRef.current === controller) {
          healthProbeAbortRef.current = null;
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (typeof document.addEventListener !== "function") return;
    const onKey = (event: KeyboardEvent) => {
      const target = event?.target as HTMLElement | null;
      let hasOpenModalDialog = false;
      try {
        hasOpenModalDialog = Boolean(
          document.querySelector?.('[role="dialog"], [aria-modal="true"], dialog[open]'),
        );
      } catch {
        hasOpenModalDialog = false;
      }
      let targetInsideDialog = false;
      try {
        targetInsideDialog = Boolean(
          target?.closest?.('[role="dialog"], [aria-modal="true"], dialog'),
        );
      } catch {
        targetInsideDialog = false;
      }
      if (
        !shouldEndLiveSessionOnEscape({
          key: event?.key ?? "",
          sessionActive: Boolean(sessionRef.current?.isActive || isLiveVoiceOccupied()),
          targetInsideDialog,
          hasOpenModalDialog,
        })
      ) {
        return;
      }
      try {
        event?.preventDefault?.();
      } catch {
        /* ignore */
      }
      end();
    };
    try {
      document.addEventListener("keydown", onKey, true);
    } catch {
      return;
    }
    return () => {
      if (typeof document.removeEventListener === "function") {
        try {
          document.removeEventListener("keydown", onKey, true);
        } catch {
          /* ignore */
        }
      }
    };
  }, [end]);

  useEffect(() => {
    mountedRef.current = true;
    try {
      configCoordinatorRef.current.dispose();
    } catch {
      /* ignore */
    }
    configCoordinatorRef.current = createSessionConfigCoordinator();
    const doc = typeof document === "undefined" ? null : document;
    const onVis = () => {
      let hidden = false;
      try {
        hidden = doc?.visibilityState === "hidden";
      } catch {
        hidden = false;
      }
      if (hidden && sessionRef.current?.isActive) {
        end();
      }
    };
    if (doc && typeof doc.addEventListener === "function") {
      try {
        doc.addEventListener("visibilitychange", onVis);
      } catch {
        /* ignore */
      }
    }
    return () => {
      mountedRef.current = false;
      safeAbortController(healthProbeAbortRef.current);
      healthProbeAbortRef.current = null;
      try {
        configCoordinatorRef.current.dispose();
      } catch {
        /* ignore */
      }
      if (doc && typeof doc.removeEventListener === "function") {
        try {
          doc.removeEventListener("visibilitychange", onVis);
        } catch {
          /* ignore */
        }
      }
      try {
        sessionRef.current?.dispose();
      } catch {
        /* ignore */
      }
      sessionRef.current = null;
    };
  }, [end]);

  return {
    state,
    uiAttr: state.uiAttr || phaseToUiAttr(state.phase, state.muted),
    label: state.label || phaseToLabel(state.phase, state.muted),
    level: state.level,
    muted: state.muted,
    speakerMuted,
    volume,
    active: state.active || isLiveVoiceOccupied(),
    error: state.error,
    modeBadge: state.modeBadge,
    pipelineMode: transportResolution.activeMode,
    requestedPipelineMode: transportResolution.requestedMode,
    activeTransport: transportResolution.transport,
    fallbackReason: transportResolution.fallbackReason,
    pipecatWsUrl,
    wireSampleRate,
    negotiatedWireSampleRate,
    pressMic,
    toggle,
    start,
    end,
    toggleMute,
    setMuted,
    toggleSpeaker,
    setOutputVolume,
    sendText,
    sendBargeIn,
    attachImageContext,
    setPipelineMode,
    setPipecatWsUrl,
    setWireSampleRate,
    checkPipecatHealth,
    sessionRef,
    lastTranscript: () => {
      try {
        return sessionRef.current?.lastTranscript ?? "";
      } catch {
        return "";
      }
    },
  };
}
