/**
 * Runtime voice transport selector bridging Pipecat primary / whisper-loop
 * WebSocket sessions (PipecatVoiceSession) and xAI Realtime sessions
 * (LiveVoiceSession) behind a single controller with honest fallback reporting.
 */

import { getVoiceMode } from "../voice/mode-store.ts";
import { readStoredVoiceChoice } from "../voice/voices.ts";
import {
  LiveVoiceSession,
  type LiveSessionDeps,
  type LiveSessionHandlers,
} from "./live-session.ts";
import {
  DEFAULT_PIPECAT_WS_URL,
  PipecatVoiceSession,
  type PipecatSessionDeps,
  type PipecatSessionHandlers,
  type PipelineMode,
} from "./pipecat-session.ts";
import { setLiveVoiceOccupied } from "./occupancy.ts";
import { createLivePlayback } from "./playback.ts";
import { LiveSpeakerGain, readStoredVolume } from "./speaker-gain.ts";
import type { LiveVoicePublicState } from "./types.ts";

export const PIPELINE_MODE_STORAGE_KEY = "amcos.voice.pipeline.mode.v1";
export const PIPECAT_WS_URL_STORAGE_KEY = "amcos.voice.pipecat.wsUrl.v1";

export type VoiceTransportKind = "pipecat" | "xai_realtime";

export type VoiceTransportResolution = {
  requestedMode: PipelineMode;
  activeMode: PipelineMode;
  transport: VoiceTransportKind;
  fallbackReason: string | null;
};

export function isValidPipelineMode(value: unknown): value is PipelineMode {
  return value === "pipecat" || value === "whisper_loop" || value === "xai_realtime";
}

export function transportForPipelineMode(mode: PipelineMode): VoiceTransportKind {
  return mode === "xai_realtime" ? "xai_realtime" : "pipecat";
}

export function pipelineModeBadge(mode: PipelineMode): string {
  if (mode === "whisper_loop") return "Whisper";
  if (mode === "pipecat") return "Pipecat";
  return "Direct";
}

export function readStoredPipelineMode(
  storage?: Pick<Storage, "getItem"> | null,
  fallback: PipelineMode = "xai_realtime",
): PipelineMode {
  try {
    const raw = storage?.getItem(PIPELINE_MODE_STORAGE_KEY);
    return isValidPipelineMode(raw) ? raw : fallback;
  } catch {
    return fallback;
  }
}

export function writeStoredPipelineMode(
  mode: PipelineMode,
  storage?: Pick<Storage, "setItem"> | null,
): PipelineMode {
  try {
    storage?.setItem(PIPELINE_MODE_STORAGE_KEY, mode);
  } catch {
    /* private mode */
  }
  return mode;
}

export function readStoredPipecatWsUrl(
  storage?: Pick<Storage, "getItem"> | null,
  fallback: string = DEFAULT_PIPECAT_WS_URL,
): string {
  try {
    const raw = storage?.getItem(PIPECAT_WS_URL_STORAGE_KEY)?.trim();
    if (!raw) return fallback;
    if (!/^wss?:\/\//i.test(raw)) return fallback;
    return raw;
  } catch {
    return fallback;
  }
}

export function writeStoredPipecatWsUrl(
  url: string,
  storage?: Pick<Storage, "setItem"> | null,
): string {
  const trimmed = url.trim();
  const valid = /^wss?:\/\//i.test(trimmed) ? trimmed : DEFAULT_PIPECAT_WS_URL;
  try {
    storage?.setItem(PIPECAT_WS_URL_STORAGE_KEY, valid);
  } catch {
    /* private mode */
  }
  return valid;
}

export type PipecatSessionLike = Pick<
  PipecatVoiceSession,
  | "isActive"
  | "mode"
  | "currentPhase"
  | "start"
  | "stop"
  | "setMuted"
  | "sendText"
  | "setPipelineMode"
  | "sendBargeIn"
>;

export type XaiSessionLike = Pick<
  LiveVoiceSession,
  | "speaker"
  | "isActive"
  | "lastTranscript"
  | "pressMic"
  | "start"
  | "end"
  | "toggleMute"
  | "sendText"
  | "attachImageContext"
>;

export type VoiceTransportHandlers = {
  onState?: (state: LiveVoicePublicState) => void;
  onUserTranscript?: (text: string) => void;
  onAssistantTranscript?: (text: string) => void;
  onError?: (message: string) => void;
  onNotice?: (message: string) => void;
  onTransportChange?: (resolution: VoiceTransportResolution) => void;
  onAudioChunk?: PipecatSessionHandlers["onAudioChunk"];
  onInterrupted?: PipecatSessionHandlers["onInterrupted"];
};

export type VoiceTransportDeps = {
  pipelineMode?: PipelineMode;
  pipecatWsUrl?: string;
  allowFallback?: boolean;
  mintSecret: LiveSessionDeps["mintSecret"];
  isOverlayMicOpen?: () => boolean;
  getMode?: LiveSessionDeps["getMode"];
  getVoiceId?: LiveSessionDeps["getVoiceId"];
  speaker?: LiveSpeakerGain;
  pipecatDeps?: Omit<PipecatSessionDeps, "url">;
  createPipecatSession?: (
    handlers: PipecatSessionHandlers,
    deps: PipecatSessionDeps,
  ) => PipecatSessionLike;
  createXaiSession?: (
    handlers: LiveSessionHandlers,
    deps: LiveSessionDeps,
  ) => XaiSessionLike;
};

export class VoiceTransportController {
  readonly speaker: LiveSpeakerGain;
  private handlers: VoiceTransportHandlers;
  private deps: VoiceTransportDeps;
  private requestedMode: PipelineMode;
  private activeMode: PipelineMode;
  private activeTransport: VoiceTransportKind;
  private fallbackReason: string | null = null;
  private pipecatSession: PipecatSessionLike | null = null;
  private xaiSession: XaiSessionLike | null = null;
  private pipecatMuted = false;
  private lastUserTranscript = "";
  private lastPipecatError: string | null = null;

  constructor(handlers: VoiceTransportHandlers = {}, deps: VoiceTransportDeps) {
    this.handlers = handlers;
    this.deps = deps;
    this.speaker =
      deps.speaker ??
      new LiveSpeakerGain(
        readStoredVolume(typeof localStorage === "undefined" ? null : localStorage),
      );
    this.requestedMode = deps.pipelineMode ?? "xai_realtime";
    this.activeMode = this.requestedMode;
    this.activeTransport = transportForPipelineMode(this.requestedMode);
  }

  get resolution(): VoiceTransportResolution {
    return {
      requestedMode: this.requestedMode,
      activeMode: this.activeMode,
      transport: this.activeTransport,
      fallbackReason: this.fallbackReason,
    };
  }

  get mode(): PipelineMode {
    return this.activeMode;
  }

  get transport(): VoiceTransportKind {
    return this.activeTransport;
  }

  get isActive(): boolean {
    if (this.activeTransport === "pipecat") {
      return Boolean(this.pipecatSession?.isActive);
    }
    return Boolean(this.xaiSession?.isActive);
  }

  get lastTranscript(): string {
    if (this.activeTransport === "xai_realtime" && this.xaiSession) {
      return this.xaiSession.lastTranscript || this.lastUserTranscript;
    }
    return this.lastUserTranscript;
  }

  private emitResolution() {
    this.handlers.onTransportChange?.(this.resolution);
  }

  private ensurePipecatSession(): PipecatSessionLike {
    if (this.pipecatSession) return this.pipecatSession;
    const factory =
      this.deps.createPipecatSession ??
      ((h, d) => new PipecatVoiceSession(h, d));
    const url = this.deps.pipecatWsUrl ?? DEFAULT_PIPECAT_WS_URL;
    const playback = this.deps.pipecatDeps?.playback ?? createLivePlayback(this.speaker);
    const session = factory(
      {
        onState: (next) => {
          setLiveVoiceOccupied(next.active);
          this.handlers.onState?.({
            ...next,
            modeBadge: pipelineModeBadge(this.activeMode),
          });
        },
        onPipelineMode: (serverMode) => {
          this.activeMode = serverMode;
          this.emitResolution();
        },
        onUserTranscript: (text) => {
          this.lastUserTranscript = text;
          this.handlers.onUserTranscript?.(text);
        },
        onAudioChunk: (pcm16) => {
          this.handlers.onAudioChunk?.(pcm16);
        },
        onInterrupted: (info) => {
          this.handlers.onInterrupted?.(info);
        },
        onError: (msg) => {
          this.lastPipecatError = msg;
          if (!this.deps.allowFallback) {
            this.handlers.onError?.(msg);
          }
        },
      },
      {
        ...(this.deps.pipecatDeps ?? {}),
        url,
        playback,
      },
    );
    this.pipecatSession = session;
    return session;
  }

  private ensureXaiSession(): XaiSessionLike {
    if (this.xaiSession) return this.xaiSession;
    const factory =
      this.deps.createXaiSession ??
      ((h, d) => new LiveVoiceSession(h, d));
    const session = factory(
      {
        onState: (next) => this.handlers.onState?.(next),
        onUserTranscript: (text) => {
          this.lastUserTranscript = text;
          this.handlers.onUserTranscript?.(text);
        },
        onAssistantTranscript: (text) => this.handlers.onAssistantTranscript?.(text),
        onError: (msg) => this.handlers.onError?.(msg),
        onNotice: (msg) => this.handlers.onNotice?.(msg),
      },
      {
        mintSecret: this.deps.mintSecret,
        isOverlayMicOpen: this.deps.isOverlayMicOpen,
        getMode: this.deps.getMode ?? (() => getVoiceMode()),
        getVoiceId:
          this.deps.getVoiceId ??
          (() =>
            readStoredVoiceChoice(
              typeof localStorage === "undefined" ? null : localStorage,
            )),
        speaker: this.speaker,
      },
    );
    this.xaiSession = session;
    return session;
  }

  async start(): Promise<void> {
    this.fallbackReason = null;
    this.lastPipecatError = null;
    const targetTransport = transportForPipelineMode(this.requestedMode);

    if (targetTransport === "pipecat") {
      this.xaiSession?.end();
      this.activeTransport = "pipecat";
      this.activeMode = this.requestedMode;
      this.emitResolution();

      const pipecat = this.ensurePipecatSession();
      const ok = await pipecat.start();
      if (ok) {
        if (this.requestedMode === "whisper_loop") {
          pipecat.setPipelineMode("whisper_loop");
        }
        return;
      }

      const reason =
        this.lastPipecatError ??
        `Pipecat WebSocket unavailable (${this.deps.pipecatWsUrl ?? DEFAULT_PIPECAT_WS_URL})`;

      if (this.deps.allowFallback) {
        this.fallbackReason = reason;
        this.activeTransport = "xai_realtime";
        this.activeMode = "xai_realtime";
        this.emitResolution();
        this.handlers.onNotice?.(`Pipecat unavailable (${reason}); falling back to xAI Realtime.`);
        const xai = this.ensureXaiSession();
        await xai.start();
        return;
      }

      // No fallback: ensure error was surfaced even if transport failed silently
      if (!this.lastPipecatError) {
        this.handlers.onError?.(reason);
      }
      return;
    }

    // xai_realtime requested
    this.pipecatSession?.stop();
    this.activeTransport = "xai_realtime";
    this.activeMode = "xai_realtime";
    this.emitResolution();
    const xai = this.ensureXaiSession();
    await xai.start();
  }

  async pressMic(): Promise<void> {
    if (this.isActive) {
      this.toggleMute();
      return;
    }
    await this.start();
  }

  toggleMute(): void {
    if (this.activeTransport === "pipecat") {
      const session = this.ensurePipecatSession();
      this.pipecatMuted = !this.pipecatMuted;
      session.setMuted(this.pipecatMuted);
      return;
    }
    this.ensureXaiSession().toggleMute();
  }

  sendText(text: string): boolean {
    if (this.activeTransport === "pipecat") {
      return this.pipecatSession?.sendText(text) ?? false;
    }
    return this.xaiSession?.sendText(text) ?? false;
  }

  sendBargeIn(id?: string): string | null {
    if (this.activeTransport === "pipecat" && this.pipecatSession) {
      return this.pipecatSession.sendBargeIn(id);
    }
    return null;
  }

  attachImageContext(jpegBase64: string, caption?: string): { native: boolean; note: string } {
    if (this.activeTransport === "xai_realtime" && this.xaiSession) {
      return this.xaiSession.attachImageContext(jpegBase64, caption);
    }
    void jpegBase64;
    if (caption?.trim()) {
      this.sendText(`(Attached image) ${caption.trim()}`);
    }
    return {
      native: false,
      note: "Voice pipeline does not accept images natively; using chat vision fallback.",
    };
  }

  end(notice?: string): void {
    this.pipecatMuted = false;
    if (this.pipecatSession) {
      this.pipecatSession.stop();
    }
    if (this.xaiSession) {
      this.xaiSession.end(notice);
    } else if (notice) {
      this.handlers.onNotice?.(notice);
    }
    setLiveVoiceOccupied(false);
  }

  /**
   * Change the requested pipeline mode at runtime.
   * - Switching between "pipecat" and "whisper_loop" while active on Pipecat
   *   sends pipeline.mode in-place over the open WebSocket without dropping the call.
   * - Switching across transports (pipecat <-> xai_realtime) ends the current
   *   transport cleanly and reconnects if a session was active.
   */
  async setPipelineMode(next: PipelineMode): Promise<VoiceTransportResolution> {
    const wasActive = this.isActive;
    const prevTransport = this.activeTransport;
    const nextTransport = transportForPipelineMode(next);
    this.requestedMode = next;
    this.fallbackReason = null;

    if (wasActive && prevTransport === "pipecat" && nextTransport === "pipecat") {
      this.activeMode = next;
      this.pipecatSession?.setPipelineMode(next);
      this.emitResolution();
      return this.resolution;
    }

    if (wasActive && prevTransport !== nextTransport) {
      this.end();
      await this.start();
      return this.resolution;
    }

    this.activeMode = next;
    this.activeTransport = nextTransport;
    this.emitResolution();
    return this.resolution;
  }
}
