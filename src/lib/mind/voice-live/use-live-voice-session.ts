/**
 * React hook wrapping VoiceTransportController (Pipecat primary / whisper-loop
 * and xAI Realtime) for the persistent live-voice bar.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { createVoiceClientSecret } from "../server.ts";
import { getVoiceMode } from "../voice/mode-store.ts";
import { readStoredVoiceChoice } from "../voice/voices.ts";
import { formatVoiceClientError } from "../voice/errors.ts";
import type { LiveSessionDeps, MintSecretResult } from "./live-session.ts";
import type { PipelineMode } from "./pipecat-session.ts";
import {
  VoiceTransportController,
  createSessionConfigCoordinator,
  probePipecatWsHealth,
  readStoredPipecatWireSampleRate,
  readStoredPipecatWsUrl,
  readStoredPipelineMode,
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
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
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
  const initialMode: PipelineMode =
    options.pipelineMode ??
    readStoredPipelineMode(getSafeLocalStorage());

  const [state, setState] = useState<LiveVoicePublicState>(OFF_STATE);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [volume, setVolume] = useState(() =>
    readStoredVolume(getSafeLocalStorage()),
  );
  const [pipecatWsUrl, setPipecatWsUrlState] = useState(() =>
    options.pipecatWsUrl ??
    readStoredPipecatWsUrl(getSafeLocalStorage()),
  );
  const [wireSampleRate, setWireSampleRateState] = useState<PipecatWireSampleRate>(() =>
    options.wireSampleRate ??
    readStoredPipecatWireSampleRate(getSafeLocalStorage()),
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
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const ensureSession = useCallback(() => {
    if (sessionRef.current) return sessionRef.current;
    const mint: LiveSessionDeps["mintSecret"] =
      optionsRef.current.mintSecret ??
      (async (signal?: AbortSignal): Promise<MintSecretResult> => {
        try {
          if (signal?.aborted) return { ok: false, error: "Voice start canceled." };
          const secret = await createVoiceClientSecret();
          if (signal?.aborted) return { ok: false, error: "Voice start canceled." };
          if (!secret || typeof secret !== "object" || !("ok" in secret)) {
            return { ok: false, error: formatVoiceClientError(secret) };
          }
          if (!secret.ok) return { ok: false, error: formatVoiceClientError(secret) };
          return { ok: true, value: secret.value, expiresAt: secret.expiresAt ?? 0 };
        } catch (caught) {
          return { ok: false, error: formatVoiceClientError(caught) };
        }
      });

    const storage = getSafeLocalStorage();
    const session = new VoiceTransportController(
      {
        onState: (next) => {
          if (!mountedRef.current) return;
          setState(next);
        },
        onUserTranscript: (text) => {
          if (!mountedRef.current) return;
          optionsRef.current.onUserTranscript?.(text);
        },
        onAssistantTranscript: (text) => {
          if (!mountedRef.current) return;
          optionsRef.current.onAssistantTranscript?.(text);
        },
        onError: (message) => {
          if (!mountedRef.current) return;
          optionsRef.current.onError?.(message);
        },
        onNotice: (message) => {
          if (!mountedRef.current) return;
          optionsRef.current.onNotice?.(message);
        },
        onTransportChange: (res) => {
          if (!mountedRef.current) return;
          setTransportResolution(res);
          optionsRef.current.onTransportChange?.(res);
        },
        onWireConfig: (sampleRate) => {
          if (!mountedRef.current) return;
          optionsRef.current.onWireConfig?.(sampleRate);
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
        allowFallback: optionsRef.current.allowFallback ?? false,
        mintSecret: mint,
        isOverlayMicOpen: () => optionsRef.current.isOverlayMicOpen?.() ?? false,
        getMode: () => getVoiceMode(),
        getVoiceId: () => readStoredVoiceChoice(storage),
      },
    );
    sessionRef.current = session;
    return session;
  }, []);

  const pressMic = useCallback(() => {
    void ensureSession().pressMic();
  }, [ensureSession]);

  /** @deprecated alias — first tap starts, later taps mute */
  const toggle = pressMic;

  const start = useCallback(() => {
    void ensureSession().start();
  }, [ensureSession]);

  const end = useCallback(() => {
    sessionRef.current?.end("Live voice ended.");
    sessionRef.current?.speaker.setMuted(false);
    setSpeakerMuted(false);
    setNegotiatedWireSampleRate(null);
    setState((prev) => ({ ...OFF_STATE, modeBadge: prev.modeBadge, error: null }));
  }, []);

  const toggleMute = useCallback(() => {
    sessionRef.current?.toggleMute();
  }, []);

  const setMuted = useCallback((next: boolean) => {
    sessionRef.current?.setMuted(next);
  }, []);

  const toggleSpeaker = useCallback(() => {
    const session = ensureSession();
    setSpeakerMuted(session.speaker.toggleMute());
  }, [ensureSession]);

  const setOutputVolume = useCallback(
    (v: number) => {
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
          writeStoredPipelineMode(
            mode,
            getSafeLocalStorage(),
          );
          return ensureSession().setPipelineMode(mode);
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
            return sessionRef.current.setPipecatWsUrl(saved);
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
            return sessionRef.current.setWireSampleRate(saved);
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
      healthProbeAbortRef.current?.abort();
      const controller = new AbortController();
      healthProbeAbortRef.current = controller;
      try {
        return await probePipecatWsHealth(targetUrl, { signal: controller.signal });
      } finally {
        if (healthProbeAbortRef.current === controller) {
          healthProbeAbortRef.current = null;
        }
      }
    },
    [],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const hasOpenModalDialog = Boolean(
        document.querySelector?.('[role="dialog"], [aria-modal="true"], dialog[open]'),
      );
      if (
        !shouldEndLiveSessionOnEscape({
          key: event.key,
          sessionActive: Boolean(sessionRef.current?.isActive || isLiveVoiceOccupied()),
          targetInsideDialog: Boolean(
            target?.closest?.('[role="dialog"], [aria-modal="true"], dialog'),
          ),
          hasOpenModalDialog,
        })
      ) {
        return;
      }
      event.preventDefault();
      end();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [end]);

  useEffect(() => {
    mountedRef.current = true;
    configCoordinatorRef.current = createSessionConfigCoordinator();
    const onVis = () => {
      if (document.visibilityState === "hidden" && sessionRef.current?.isActive) {
        end();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      mountedRef.current = false;
      healthProbeAbortRef.current?.abort();
      healthProbeAbortRef.current = null;
      configCoordinatorRef.current.dispose();
      document.removeEventListener("visibilitychange", onVis);
      sessionRef.current?.dispose();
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
    lastTranscript: () => sessionRef.current?.lastTranscript ?? "",
  };
}
