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
import { readStoredVolume } from "./speaker-gain.ts";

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
    readStoredPipelineMode(typeof localStorage === "undefined" ? null : localStorage);

  const [state, setState] = useState<LiveVoicePublicState>(OFF_STATE);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [volume, setVolume] = useState(() =>
    readStoredVolume(typeof localStorage === "undefined" ? null : localStorage),
  );
  const [pipecatWsUrl, setPipecatWsUrlState] = useState(() =>
    options.pipecatWsUrl ??
    readStoredPipecatWsUrl(typeof localStorage === "undefined" ? null : localStorage),
  );
  const [wireSampleRate, setWireSampleRateState] = useState<PipecatWireSampleRate>(() =>
    options.wireSampleRate ??
    readStoredPipecatWireSampleRate(typeof localStorage === "undefined" ? null : localStorage),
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

    const storage = typeof localStorage === "undefined" ? null : localStorage;
    const session = new VoiceTransportController(
      {
        onState: (next) => setState(next),
        onUserTranscript: (text) => optionsRef.current.onUserTranscript?.(text),
        onAssistantTranscript: (text) => optionsRef.current.onAssistantTranscript?.(text),
        onError: (message) => optionsRef.current.onError?.(message),
        onNotice: (message) => optionsRef.current.onNotice?.(message),
        onTransportChange: (res) => {
          setTransportResolution(res);
          optionsRef.current.onTransportChange?.(res);
        },
        onWireConfig: (sampleRate) => {
          optionsRef.current.onWireConfig?.(sampleRate);
        },
        onNegotiatedWireSampleRateChange: (sampleRate) => {
          setNegotiatedWireSampleRate(sampleRate);
        },
      },
      {
        pipelineMode:
          optionsRef.current.pipelineMode ?? readStoredPipelineMode(storage),
        pipecatWsUrl:
          optionsRef.current.pipecatWsUrl ?? readStoredPipecatWsUrl(storage),
        wireSampleRate:
          optionsRef.current.wireSampleRate ?? readStoredPipecatWireSampleRate(storage),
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
        typeof localStorage === "undefined" ? null : localStorage,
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
    (next: PipelineMode) => {
      writeStoredPipelineMode(
        next,
        typeof localStorage === "undefined" ? null : localStorage,
      );
      return ensureSession().setPipelineMode(next);
    },
    [ensureSession],
  );

  const setPipecatWsUrl = useCallback(
    async (nextUrl: string): Promise<string> => {
      const saved = writeStoredPipecatWsUrl(
        nextUrl,
        typeof localStorage === "undefined" ? null : localStorage,
      );
      setPipecatWsUrlState(saved);
      if (sessionRef.current) {
        return sessionRef.current.setPipecatWsUrl(saved);
      }
      return saved;
    },
    [],
  );

  const setWireSampleRate = useCallback(
    async (nextRate: PipecatWireSampleRate): Promise<PipecatWireSampleRate> => {
      const saved = writeStoredPipecatWireSampleRate(
        nextRate,
        typeof localStorage === "undefined" ? null : localStorage,
      );
      setWireSampleRateState(saved);
      if (sessionRef.current) {
        return sessionRef.current.setWireSampleRate(saved);
      }
      return saved;
    },
    [],
  );

  const checkPipecatHealth = useCallback(
    (urlOverride?: string): Promise<PipecatWsHealthResult> =>
      probePipecatWsHealth(urlOverride ?? pipecatWsUrl),
    [pipecatWsUrl],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (!sessionRef.current?.isActive && !isLiveVoiceOccupied()) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('[role="dialog"], [aria-modal="true"], dialog')) return;
      event.preventDefault();
      end();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [end]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "hidden" && isLiveVoiceOccupied()) {
        sessionRef.current?.end();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      sessionRef.current?.end();
      sessionRef.current = null;
    };
  }, []);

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
