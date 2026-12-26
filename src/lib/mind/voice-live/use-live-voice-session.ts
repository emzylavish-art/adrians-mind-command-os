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
import {
  INACTIVE_IMAGE_CONTEXT_RESULT,
  OFF_STATE,
  createCanceledHealthResult,
  getSafeDocument,
  getSafeLocalStorage,
  readSafeOptionBoolean,
  readSafeOptionFn,
  resolveHealthCheckUrl,
  safeAbortController,
  safeInvoke,
  safeInvokeAsync,
  safeReadAbortSignal,
  safeReadLastTranscript,
  safeReadProp,
  safeReadSessionActive,
} from "./use-live-voice-session-guards.ts";

export {
  INACTIVE_IMAGE_CONTEXT_RESULT,
  OFF_STATE,
  createCanceledHealthResult,
  getSafeDocument,
  getSafeLocalStorage,
  readSafeOptionBoolean,
  readSafeOptionFn,
  resolveHealthCheckUrl,
  safeAbortController,
  safeReadAbortSignal,
  safeReadLastTranscript,
  safeReadSessionActive,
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
    useState<VoiceTransportResolution>(() =>
      Object.freeze({
        requestedMode: initialMode,
        activeMode: initialMode,
        transport: transportForPipelineMode(initialMode),
        fallbackReason: null,
      }),
    );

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
    options && typeof options === "object" && !Array.isArray(options) ? options : {};
  const optionsRef = useRef<UseLiveVoiceSessionOptions>(safeOptions);
  optionsRef.current = safeOptions;

  const ensureSession = useCallback(() => {
    if (sessionRef.current) return sessionRef.current;
    const customMint = readSafeOptionFn<LiveSessionDeps["mintSecret"]>(
      optionsRef.current,
      "mintSecret",
    );
    const mint: LiveSessionDeps["mintSecret"] =
      customMint ?? createSafeVoiceSecretMinter(() => createVoiceClientSecret());

    const session = new VoiceTransportController(
      {
        onState: (next) => {
          if (!mountedRef.current) return;
          setState(next);
        },
        onUserTranscript: (text) => {
          if (!mountedRef.current) return;
          safeInvoke(readSafeOptionFn<(text: string) => void>(optionsRef.current, "onUserTranscript"), text);
        },
        onAssistantTranscript: (text) => {
          if (!mountedRef.current) return;
          safeInvoke(readSafeOptionFn<(text: string) => void>(optionsRef.current, "onAssistantTranscript"), text);
        },
        onError: (message) => {
          if (!mountedRef.current) return;
          safeInvoke(readSafeOptionFn<(message: string) => void>(optionsRef.current, "onError"), message);
        },
        onNotice: (message) => {
          if (!mountedRef.current) return;
          safeInvoke(readSafeOptionFn<(message: string) => void>(optionsRef.current, "onNotice"), message);
        },
        onTransportChange: (res) => {
          if (!mountedRef.current) return;
          setTransportResolution(res);
          safeInvoke(
            readSafeOptionFn<(resolution: VoiceTransportResolution) => void>(
              optionsRef.current,
              "onTransportChange",
            ),
            res,
          );
        },
        onWireConfig: (sampleRate) => {
          if (!mountedRef.current) return;
          safeInvoke(readSafeOptionFn<(sampleRate: number) => void>(optionsRef.current, "onWireConfig"), sampleRate);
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
        allowFallback: readSafeOptionBoolean(optionsRef.current, "allowFallback"),
        mintSecret: mint,
        isOverlayMicOpen: () => {
          const checkOpen = readSafeOptionFn<() => boolean>(
            optionsRef.current,
            "isOverlayMicOpen",
          );
          if (!checkOpen) return false;
          try {
            return checkOpen.call(optionsRef.current) === true;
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
    safeInvokeAsync(() => ensureSession().pressMic());
  }, [ensureSession]);

  /** @deprecated alias — first tap starts, later taps mute */
  const toggle = pressMic;

  const start = useCallback(() => {
    if (!mountedRef.current) return;
    safeInvokeAsync(() => ensureSession().start());
  }, [ensureSession]);

  const end = useCallback(() => {
    const session = sessionRef.current;
    if (session) {
      const endFn = safeReadProp(session, "end");
      if (typeof endFn === "function") {
        try {
          (endFn as (reason?: string) => void).call(session, "Live voice ended.");
        } catch {
          /* ignore */
        }
      }
      const speaker = safeReadProp(session, "speaker");
      const setSpeakerMutedFn = safeReadProp(speaker, "setMuted");
      if (typeof setSpeakerMutedFn === "function") {
        try {
          (setSpeakerMutedFn as (muted: boolean) => void).call(speaker, false);
        } catch {
          /* ignore */
        }
      }
    }
    if (!mountedRef.current) return;
    setSpeakerMuted(false);
    setNegotiatedWireSampleRate(null);
    setState((prev) =>
      Object.freeze({ ...OFF_STATE, modeBadge: prev.modeBadge, error: null }),
    );
  }, []);

  const toggleMute = useCallback(() => {
    if (!mountedRef.current) return;
    sessionRef.current?.toggleMute();
  }, []);

  const setMuted = useCallback((next: boolean) => {
    if (!mountedRef.current || typeof next !== "boolean") return;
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
    if (!session || !safeReadSessionActive(session)) return false;
    return session.sendText(text);
  }, []);

  const sendBargeIn = useCallback((id?: string) => {
    const session = sessionRef.current;
    if (!session || !safeReadSessionActive(session)) return null;
    return session.sendBargeIn(id);
  }, []);

  const attachImageContext = useCallback(
    (jpegBase64: string, caption?: string) => {
      const session = sessionRef.current;
      if (!session || !safeReadSessionActive(session)) {
        return INACTIVE_IMAGE_CONTEXT_RESULT;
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
          const session = sessionRef.current;
          if (session && mountedRef.current) {
            const applied = await session.setPipecatWsUrl(saved);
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
          const session = sessionRef.current;
          if (session && mountedRef.current) {
            const applied = await session.setWireSampleRate(saved);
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
      const targetUrl = resolveHealthCheckUrl(urlOverride, pipecatWsUrlRef.current);
      if (!mountedRef.current) {
        return createCanceledHealthResult(targetUrl);
      }
      safeAbortController(healthProbeAbortRef.current);
      let controller: AbortController | null = null;
      const AbortCtor = safeReadProp(globalThis, "AbortController");
      if (typeof AbortCtor === "function") {
        try {
          controller = new (AbortCtor as typeof AbortController)();
        } catch {
          controller = null;
        }
      }
      healthProbeAbortRef.current = controller;
      const signal = safeReadAbortSignal(controller);
      try {
        return await probePipecatWsHealth(targetUrl, signal ? { signal } : {});
      } finally {
        if (healthProbeAbortRef.current === controller) {
          healthProbeAbortRef.current = null;
        }
      }
    },
    [],
  );

  useEffect(() => {
    const doc = getSafeDocument();
    if (!doc) return;
    const addListener = safeReadProp(doc, "addEventListener");
    if (typeof addListener !== "function") return;
    const onKey = (event: KeyboardEvent) => {
      const target = safeReadProp(event, "target");
      let hasOpenModalDialog = false;
      const querySelector = safeReadProp(doc, "querySelector");
      if (typeof querySelector === "function") {
        try {
          hasOpenModalDialog = Boolean(
            (querySelector as (sel: string) => unknown).call(
              doc,
              '[role="dialog"], [aria-modal="true"], dialog[open]',
            ),
          );
        } catch {
          hasOpenModalDialog = false;
        }
      }
      let targetInsideDialog = false;
      const closest = safeReadProp(target, "closest");
      if (typeof closest === "function") {
        try {
          targetInsideDialog = Boolean(
            (closest as (sel: string) => unknown).call(
              target,
              '[role="dialog"], [aria-modal="true"], dialog',
            ),
          );
        } catch {
          targetInsideDialog = false;
        }
      }
      const rawKey = safeReadProp(event, "key");
      const key = typeof rawKey === "string" ? rawKey : "";
      const sessionActive = safeReadSessionActive(sessionRef.current) || isLiveVoiceOccupied();
      if (
        !shouldEndLiveSessionOnEscape({
          key,
          sessionActive,
          targetInsideDialog,
          hasOpenModalDialog,
        })
      ) {
        return;
      }
      const preventDefault = safeReadProp(event, "preventDefault");
      if (typeof preventDefault === "function") {
        try {
          (preventDefault as () => void).call(event);
        } catch {
          /* ignore */
        }
      }
      end();
    };
    try {
      (addListener as Document["addEventListener"]).call(doc, "keydown", onKey, true);
    } catch {
      return;
    }
    return () => {
      const removeListener = safeReadProp(doc, "removeEventListener");
      if (typeof removeListener === "function") {
        try {
          (removeListener as Document["removeEventListener"]).call(doc, "keydown", onKey, true);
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
    const doc = getSafeDocument();
    const onVis = () => {
      const hidden = safeReadProp(doc, "visibilityState") === "hidden";
      if (hidden && safeReadSessionActive(sessionRef.current)) {
        end();
      }
    };
    if (doc) {
      const addListener = safeReadProp(doc, "addEventListener");
      if (typeof addListener === "function") {
        try {
          (addListener as Document["addEventListener"]).call(doc, "visibilitychange", onVis);
        } catch {
          /* ignore */
        }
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
      if (doc) {
        const removeListener = safeReadProp(doc, "removeEventListener");
        if (typeof removeListener === "function") {
          try {
            (removeListener as Document["removeEventListener"]).call(doc, "visibilitychange", onVis);
          } catch {
            /* ignore */
          }
        }
      }
      const session = sessionRef.current;
      if (session) {
        const disposeFn = safeReadProp(session, "dispose");
        if (typeof disposeFn === "function") {
          try {
            (disposeFn as () => void).call(session);
          } catch {
            /* ignore */
          }
        }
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
    lastTranscript: () => safeReadLastTranscript(sessionRef.current),
  };
}
