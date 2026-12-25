/**
 * Persistent two-way live voice session (server VAD, barge-in, reconnect).
 * Browser auth: ephemeral client secret only (never the voice API key).
 */

import type { SharedAudioOutput } from "../voice/audio-output.ts";
import { LiveSpeakerGain, readStoredVolume } from "./speaker-gain.ts";
import {
  REALTIME_ENDPOINT,
  REALTIME_SAMPLE_RATE,
} from "../voice/realtime-session.ts";
import { resolveXaiVoiceId } from "../voice/voices.ts";
import { formatMicCaptureError, formatVoiceClientError } from "../voice/errors.ts";
import { OLLAMA_UNREACHABLE, runOllamaConductor } from "../voice/ollama-conductor.ts";
import { getVoiceMode } from "../voice/mode-store.ts";
import type { VoiceRoutingMode } from "../voice/mode.ts";
import { voiceModeLabel } from "../voice/mode.ts";
import { sanitizeVoiceTranscript } from "../voice/limits.ts";
import {
  phaseToLabel,
  phaseToUiAttr,
  throttleLiveLevel,
  type LiveVoicePhase,
  type LiveVoicePublicState,
} from "./types.ts";
import {
  allowCancel,
  beginFlight,
  createCancelBudget,
  createFlightGate,
  createTranscriptDedupe,
  endFlight,
  isCurrentFlight,
  MAX_RECONNECT_ATTEMPTS,
  nextReconnectDelayMs,
  shouldAcceptTranscript,
  type CancelBudget,
  type FlightGate,
  type TranscriptDedupe,
} from "./spam-guard.ts";
import { decideBargeInCutoff } from "./barge-in.ts";
import { bufferToBase64, LiveMicStream } from "./mic-stream.ts";
import { createLivePlayback, type LivePlayback } from "./playback.ts";
import {
  acquireLiveVoiceOccupancy,
  LIVE_VOICE_BUSY_MESSAGE,
  OVERLAY_MIC_BUSY_MESSAGE,
  releaseLiveVoiceOccupancy,
} from "./occupancy.ts";
import { probeMicrophone } from "./mic-probe.ts";
import {
  ConnectTimeoutError,
  isAbortError,
  MIC_PROBE_TIMEOUT_MS,
  MIC_START_TIMEOUT_MS,
  MINT_TIMEOUT_MS,
  WS_OPEN_TIMEOUT_MS,
  withTimeout,
} from "./connect-timeout.ts";

export type MintSecretResult =
  | { ok: true; value: string; expiresAt: number }
  | { ok: false; error: string };

export type LiveSessionHandlers = {
  onState?: (state: LiveVoicePublicState) => void;
  onUserTranscript?: (text: string) => void;
  onAssistantTranscript?: (text: string) => void;
  onError?: (message: string) => void;
  onNotice?: (message: string) => void;
};

export type LiveSessionDeps = {
  mintSecret: (signal?: AbortSignal) => Promise<MintSecretResult>;
  /** True when overlay/PTT mic is already open. */
  isOverlayMicOpen?: () => boolean;
  getMode?: () => VoiceRoutingMode;
  getVoiceId?: () => string;
  output?: SharedAudioOutput; // unused for playback; kept for API compat
  speaker?: LiveSpeakerGain;
  socketFactory?: (url: string, protocols: string[]) => WsLike;
  runConductor?: typeof runOllamaConductor;
  now?: () => number;
  /** Injected mic preflight (tests / headless). */
  probeMic?: (options?: { signal?: AbortSignal }) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Skip opening getUserMedia (tests driving WS only). */
  skipMic?: boolean;
};

type WsLike = {
  readyState: number;
  send: (data: string) => void;
  close: () => void;
  addEventListener: (type: string, listener: (event: MessageEvent | Event) => void) => void;
};

function defaultSocketFactory(url: string, protocols: string[]): WsLike {
  if (typeof WebSocket !== "function") {
    throw new Error("WebSocket is not available in this environment.");
  }
  return new WebSocket(url, protocols) as unknown as WsLike;
}

const INTERRUPTED_FLASH_MS = 350;
const MAX_PENDING_ASSISTANT_TEXT_CHARS = 65_536;
const INVALID_WS_TOKEN_RE = /[\s,\x00-\x1f\x7f]/;

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined" || localStorage === null) return null;
    return typeof localStorage.getItem === "function" ? localStorage : null;
  } catch {
    return null;
  }
}

let liveSessionOccupancySeq = 0;

export class LiveVoiceSession {
  private readonly occupancyOwner = `live-session:${++liveSessionOccupancySeq}`;
  private handlers: LiveSessionHandlers;
  private deps: Required<
    Pick<LiveSessionDeps, "mintSecret">
  > &
    LiveSessionDeps;
  private phase: LiveVoicePhase = "off";
  private error: string | null = null;
  private muted = false;
  private level = 0;
  private levelAt = 0;
  private flight: FlightGate = createFlightGate();
  private cancelBudget: CancelBudget = createCancelBudget();
  private dedupe: TranscriptDedupe = createTranscriptDedupe();
  private ws: WsLike | null = null;
  private mic: LiveMicStream | null = null;
  private playback: LivePlayback;
  private readonly ownsSpeaker: boolean;
  private intentionalClose = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private interruptTimer: ReturnType<typeof setTimeout> | null = null;
  private errorSettleTimer: ReturnType<typeof setTimeout> | null = null;
  private mintAbort: AbortController | null = null;
  private connectAbort: AbortController | null = null;
  private assistantPlaying = false;
  private speakingStartedAtMs: number | null = null;
  private pendingAssistantText = "";
  private lastUserTranscript = "";
  private open = false;
  private generation = 0;
  private conductorSeq = 0;
  private dropCancelledResponseOutput = false;

  constructor(handlers: LiveSessionHandlers = {}, deps: LiveSessionDeps) {
    this.handlers = handlers && typeof handlers === "object" ? handlers : {};
    const safeDeps = (deps && typeof deps === "object" ? deps : {}) as LiveSessionDeps;
    this.deps = safeDeps;
    this.ownsSpeaker = !safeDeps.speaker;
    this.playback = createLivePlayback(
      safeDeps.speaker ?? new LiveSpeakerGain(readStoredVolume(getSafeLocalStorage())),
    );
  }

  get state(): LiveVoicePublicState {
    return this.buildState();
  }

  get isActive() {
    return this.phase !== "off" && this.phase !== "error";
  }

  private safeGetMode(): VoiceRoutingMode {
    if (typeof this.deps.getMode === "function") {
      try {
        return this.deps.getMode();
      } catch {
        /* fall back to stored mode */
      }
    }
    return getVoiceMode();
  }

  private safeNow(): number {
    if (typeof this.deps.now === "function") {
      try {
        const value = this.deps.now();
        if (typeof value === "number" && Number.isFinite(value)) return value;
      } catch {
        /* fall back to Date.now() */
      }
    }
    return Date.now();
  }

  private buildState(): LiveVoicePublicState {
    const mode = this.safeGetMode();
    return {
      phase: this.phase,
      uiAttr: phaseToUiAttr(this.phase, this.muted),
      label: phaseToLabel(this.phase, this.muted),
      level: this.level,
      muted: this.muted,
      error: this.error,
      active: this.phase !== "off",
      modeBadge: voiceModeLabel(mode),
    };
  }

  private emit() {
    this.handlers.onState?.(this.buildState());
  }

  private setPhase(phase: LiveVoicePhase) {
    this.phase = phase;
    if (phase === "off" || phase === "error") {
      releaseLiveVoiceOccupancy(this.occupancyOwner);
    } else {
      acquireLiveVoiceOccupancy(this.occupancyOwner);
    }
    this.emit();
  }

  private clearErrorSettle() {
    if (this.errorSettleTimer) {
      clearTimeout(this.errorSettleTimer);
      this.errorSettleTimer = null;
    }
  }

  private fail(message: string) {
    this.clearErrorSettle();
    this.clearReconnect();
    this.error = message;
    this.handlers.onError?.(message);
    this.teardownMedia(true);
    this.setPhase("error");
    // Settle to off so the button can restart; keep error text visible via handlers.
    this.errorSettleTimer = setTimeout(() => {
      this.errorSettleTimer = null;
      if (this.phase === "error") {
        this.setPhase("off");
      }
    }, 50);
  }

  async start() {
    const ticket = beginFlight(this.flight);
    if (!ticket) {
      this.handlers.onNotice?.("Live voice is already starting.");
      return;
    }
    try {
      if (this.phase !== "off" && this.phase !== "error") {
        this.handlers.onNotice?.("Live voice is already on.");
        return;
      }
      if (this.deps.isOverlayMicOpen?.()) {
        this.error = OVERLAY_MIC_BUSY_MESSAGE;
        this.handlers.onError?.(OVERLAY_MIC_BUSY_MESSAGE);
        this.emit();
        return;
      }
      if (!acquireLiveVoiceOccupancy(this.occupancyOwner)) {
        this.handlers.onNotice?.(LIVE_VOICE_BUSY_MESSAGE);
        return;
      }
      this.clearErrorSettle();
      this.intentionalClose = false;
      this.error = null;
      this.reconnectAttempt = 0;
      this.generation = ticket.generation;
      this.connectAbort?.abort();
      const connectAbort = new AbortController();
      this.connectAbort = connectAbort;
      this.setPhase("connecting");
      let probe;
      const probeAbort = new AbortController();
      const onConnectAbort = () => probeAbort.abort();
      if (connectAbort.signal.aborted) {
        probeAbort.abort();
      } else {
        connectAbort.signal.addEventListener("abort", onConnectAbort, { once: true });
      }
      try {
        probe = await withTimeout(
          (this.deps.probeMic ?? probeMicrophone)({ signal: probeAbort.signal }),
          MIC_PROBE_TIMEOUT_MS,
          "mic",
          "Microphone did not respond in time. Check permissions or connect a mic, then try again.",
          connectAbort.signal,
        );
      } catch (caught) {
        probeAbort.abort();
        if (this.intentionalClose || isAbortError(caught) || connectAbort.signal.aborted) return;
        if (caught instanceof ConnectTimeoutError) {
          this.fail(caught.message);
          return;
        }
        this.fail(formatMicCaptureError(caught) || formatVoiceClientError(caught));
        return;
      } finally {
        connectAbort.signal.removeEventListener("abort", onConnectAbort);
      }
      if (this.intentionalClose || connectAbort.signal.aborted) return;
      if (!probe.ok) {
        this.fail(probe.error);
        return;
      }
      await this.connectAndCapture(ticket.generation, connectAbort.signal);
    } catch (caught) {
      if (this.intentionalClose || isAbortError(caught)) return;
      if (caught instanceof ConnectTimeoutError) {
        this.fail(caught.message);
        return;
      }
      this.fail(formatVoiceClientError(caught));
    } finally {
      endFlight(this.flight, ticket.generation);
    }
  }

  /** Mic button: first tap starts; while connecting cancels; later taps toggle mute. */
  async pressMic() {
    if (this.phase === "connecting" || this.phase === "reconnecting") {
      this.end("Live voice start canceled.");
      return;
    }
    if (this.phase === "off" || this.phase === "error") {
      await this.start();
      return;
    }
    this.toggleMute();
  }

  /** @deprecated use pressMic / end — kept for tests */
  async toggle() {
    await this.pressMic();
  }

  get lastTranscript() {
    return this.lastUserTranscript;
  }

  get speaker() {
    return this.playback.speaker;
  }

  /** Typed Ask Anything → realtime input_text + response.create when live. */
  sendText(text: string) {
    if (typeof text !== "string") return false;
    const trimmed = text.trim().slice(0, 4000);
    if (!trimmed) return false;
    if (!this.open) return false;
    if (this.assistantPlaying || this.playback.isPlaying) {
      this.playback.interrupt();
      this.assistantPlaying = false;
      this.speakingStartedAtMs = null;
    }
    this.dropCancelledResponseOutput = false;
    this.pendingAssistantText = "";
    this.send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: trimmed }],
      },
    });
    this.send({ type: "response.create" });
    this.lastUserTranscript = trimmed;
    this.handlers.onUserTranscript?.(trimmed);
    if (this.intentionalClose || !this.open || this.phase === "off" || this.phase === "error") {
      return true;
    }
    this.setPhase("thinking");
    return true;
  }

  /**
   * Attach image context. Native input_image is unsupported on grok-voice (ignored);
   * returns { native: false } so UI can run chat/vision fallback.
   */
  attachImageContext(
    _jpegBase64: string,
    caption?: string,
  ): { native: boolean; note: string; captionSent: boolean } {
    void _jpegBase64;
    const trimmed = caption?.trim();
    if (trimmed) {
      const captionSent = this.sendText(`(Attached image) ${trimmed}`);
      return {
        native: false,
        captionSent,
        note: captionSent
          ? "Realtime voice does not accept images natively; using chat vision fallback."
          : "Realtime voice is not open yet and could not deliver the image caption; using chat vision fallback.",
      };
    }
    return {
      native: false,
      captionSent: false,
      note: "Realtime voice does not accept images natively; using chat vision fallback.",
    };
  }

  end(notice?: string) {
    this.intentionalClose = true;
    this.generation += 1;
    this.conductorSeq += 1;
    this.clearErrorSettle();
    this.clearReconnect();
    try {
      this.connectAbort?.abort();
    } catch {
      /* ignore */
    }
    this.connectAbort = null;
    try {
      this.mintAbort?.abort();
    } catch {
      /* ignore */
    }
    this.mintAbort = null;
    this.teardownMedia(true);
    if (this.ownsSpeaker) {
      try {
        this.playback.speaker.dispose();
      } catch {
        /* ignore */
      }
    }
    this.pendingAssistantText = "";
    this.muted = false;
    this.error = null;
    this.level = 0;
    this.open = false;
    this.setPhase("off");
    if (notice) this.handlers.onNotice?.(notice);
  }

  setMuted(next: boolean) {
    if (this.phase === "off" || this.phase === "error") return;
    const muted = Boolean(next);
    this.muted = muted;
    if (muted) this.level = 0;
    this.mic?.setMuted(muted);
    if (muted && (this.phase === "listening" || this.phase === "user_speaking")) {
      this.phase = "muted";
    } else if (!muted && this.phase === "muted") {
      this.phase = "listening";
    }
    this.emit();
  }

  toggleMute() {
    this.setMuted(!this.muted);
  }

  private clearReconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private teardownMedia(closeWs: boolean) {
    this.conductorSeq += 1;
    if (this.interruptTimer) {
      clearTimeout(this.interruptTimer);
      this.interruptTimer = null;
    }
    this.playback.interrupt();
    this.assistantPlaying = false;
    this.speakingStartedAtMs = null;
    this.dropCancelledResponseOutput = false;
    this.mic?.stop();
    this.mic = null;
    if (closeWs) {
      try {
        this.ws?.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
      this.open = false;
    }
  }

  private send(payload: unknown): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private isStaleGeneration(generation: number): boolean {
    return this.generation !== generation || !isCurrentFlight(this.flight, generation);
  }

  private handleConnectFailure(message: string, reconnecting: boolean) {
    if (reconnecting && !this.intentionalClose && this.reconnectAttempt < MAX_RECONNECT_ATTEMPTS) {
      this.teardownMedia(true);
      this.onSocketClose();
      return;
    }
    this.fail(message);
  }

  private async connectAndCapture(
    generation: number,
    outerSignal?: AbortSignal,
    reconnecting = false,
  ) {
    this.mintAbort?.abort();
    const mintAbort = new AbortController();
    this.mintAbort = mintAbort;
    const onOuter = () => mintAbort.abort();
    outerSignal?.addEventListener("abort", onOuter, { once: true });
    if (outerSignal?.aborted || this.intentionalClose || this.isStaleGeneration(generation)) {
      outerSignal?.removeEventListener("abort", onOuter);
      return;
    }
    let secret: MintSecretResult;
    try {
      secret = await withTimeout(
        this.deps.mintSecret(mintAbort.signal),
        MINT_TIMEOUT_MS,
        "mint",
        "Voice secret mint timed out. Check the network, then try again.",
        mintAbort.signal,
      );
    } catch (caught) {
      outerSignal?.removeEventListener("abort", onOuter);
      if (
        mintAbort.signal.aborted ||
        this.intentionalClose ||
        this.isStaleGeneration(generation) ||
        isAbortError(caught)
      ) {
        return;
      }
      if (caught instanceof ConnectTimeoutError) {
        this.handleConnectFailure(caught.message, reconnecting);
        return;
      }
      this.handleConnectFailure(formatVoiceClientError(caught), reconnecting);
      return;
    }
    outerSignal?.removeEventListener("abort", onOuter);
    if (
      mintAbort.signal.aborted ||
      this.intentionalClose ||
      outerSignal?.aborted ||
      this.isStaleGeneration(generation)
    ) {
      return;
    }
    if (!secret.ok) {
      this.handleConnectFailure(secret.error || "Voice secret could not be minted.", reconnecting);
      return;
    }
    const token = typeof secret.value === "string" ? secret.value.trim() : "";
    if (!token || INVALID_WS_TOKEN_RE.test(token)) {
      this.handleConnectFailure("Voice secret was empty or malformed.", reconnecting);
      return;
    }

    const factory = this.deps.socketFactory ?? defaultSocketFactory;
    let ws: WsLike;
    try {
      ws = factory(REALTIME_ENDPOINT, [`xai-client-secret.${token}`]);
    } catch (caught) {
      this.handleConnectFailure(formatVoiceClientError(caught), reconnecting);
      return;
    }
    this.ws = ws;

    let opened = false;
    let startingMic = false;
    let closedDuringMicStart = false;
    let micAbort: AbortController | null = null;

    try {
      await withTimeout(
        new Promise<void>((resolve, reject) => {
          let settled = false;
          const cleanupOpenSignals = () => {
            outerSignal?.removeEventListener("abort", onAbort);
            mintAbort.signal.removeEventListener("abort", onAbort);
          };
          const onOpen = () => {
            if (settled) return;
            settled = true;
            opened = true;
            cleanupOpenSignals();
            this.open = true;
            resolve();
          };
          const onError = () => {
            if (settled) return;
            settled = true;
            cleanupOpenSignals();
            reject(new Error("Live voice connection failed."));
          };
          const onAbort = () => {
            if (settled) return;
            settled = true;
            cleanupOpenSignals();
            reject(Object.assign(new Error("Live voice start was canceled."), { name: "AbortError" }));
          };
          ws.addEventListener("open", onOpen);
          ws.addEventListener("error", onError);
          ws.addEventListener("message", (event) => {
            if (this.ws !== ws || ws.readyState !== 1) return;
            this.onMessage(event as MessageEvent);
          });
          ws.addEventListener("close", () => {
            if (this.ws !== ws) return;
            if (!opened) {
              if (!settled) {
                settled = true;
                cleanupOpenSignals();
                reject(new Error("Live voice connection closed before opening."));
              }
              return;
            }
            if (startingMic) {
              closedDuringMicStart = true;
              this.open = false;
              micAbort?.abort();
              return;
            }
            this.onSocketClose();
          });
          if (outerSignal?.aborted || mintAbort.signal.aborted) onAbort();
          else {
            outerSignal?.addEventListener("abort", onAbort, { once: true });
            mintAbort.signal.addEventListener("abort", onAbort, { once: true });
          }
        }),
        WS_OPEN_TIMEOUT_MS,
        "ws",
        "Live voice did not connect in time. Check the network, then try again.",
        outerSignal ?? mintAbort.signal,
      );
    } catch (caught) {
      if (
        this.intentionalClose ||
        isAbortError(caught) ||
        mintAbort.signal.aborted ||
        outerSignal?.aborted ||
        this.isStaleGeneration(generation)
      ) {
        if (this.ws === ws) this.teardownMedia(true);
        return;
      }
      if (caught instanceof ConnectTimeoutError) {
        this.handleConnectFailure(caught.message, reconnecting);
        return;
      }
      this.handleConnectFailure(formatVoiceClientError(caught), reconnecting);
      return;
    }

    if (
      this.intentionalClose ||
      mintAbort.signal.aborted ||
      outerSignal?.aborted ||
      this.isStaleGeneration(generation)
    ) {
      if (this.ws === ws) this.teardownMedia(true);
      return;
    }

    const voiceId = resolveXaiVoiceId(this.deps.getVoiceId?.());
    const mode = this.safeGetMode();
    this.send({
      type: "session.update",
      session: {
        voice: voiceId,
        instructions:
          mode === "orchestrator"
            ? "You are a silent speech-to-text capture helper. Do not speak replies; only transcribe the user."
            : "You are a helpful voice assistant. Keep spoken replies concise.",
        turn_detection: { type: "server_vad" },
        audio: {
          input: {
            format: { type: "audio/pcm", rate: REALTIME_SAMPLE_RATE },
            transcription: {},
          },
          output: { format: { type: "audio/pcm", rate: REALTIME_SAMPLE_RATE } },
        },
      },
    });

    if (!this.deps.skipMic) {
      this.mic = new LiveMicStream(
        {
          onPcm16: (pcm) => {
            if (!this.open || this.muted) return;
            if (!(pcm instanceof ArrayBuffer) || pcm.byteLength < 2) return;
            const aligned = (pcm.byteLength & 1) === 0 ? pcm : pcm.slice(0, pcm.byteLength & ~1);
            this.send({ type: "input_audio_buffer.append", audio: bufferToBase64(aligned) });
          },
          onLevel: (level) => {
            const now = this.safeNow();
            const t = throttleLiveLevel(this.levelAt, now, level);
            if (t.emit) {
              this.level = t.value;
              this.levelAt = t.at;
              this.emit();
            }
          },
          onError: (err) => {
            const mic = formatMicCaptureError(err);
            this.fail(mic || formatVoiceClientError(err));
          },
        },
        { sampleRate: REALTIME_SAMPLE_RATE },
      );

      micAbort = new AbortController();
      const parentSignal = outerSignal ?? this.connectAbort?.signal ?? null;
      const onParentAbort = () => micAbort?.abort();
      if (parentSignal?.aborted) {
        micAbort.abort();
      } else {
        parentSignal?.addEventListener("abort", onParentAbort, { once: true });
      }
      startingMic = true;
      try {
        await withTimeout(
          this.mic.start(),
          MIC_START_TIMEOUT_MS,
          "mic-start",
          "Microphone start timed out. Check permissions or connect a mic, then try again.",
          micAbort.signal,
        );
      } catch (err) {
        startingMic = false;
        parentSignal?.removeEventListener("abort", onParentAbort);
        if (closedDuringMicStart && !this.intentionalClose) {
          this.mic?.stop();
          this.mic = null;
          this.onSocketClose();
          return;
        }
        if (this.intentionalClose || isAbortError(err) || outerSignal?.aborted) {
          this.teardownMedia(true);
          return;
        }
        if (err instanceof ConnectTimeoutError) {
          this.fail(err.message);
          return;
        }
        const mic = formatMicCaptureError(err);
        this.fail(mic || formatVoiceClientError(err));
        return;
      }
      startingMic = false;
      parentSignal?.removeEventListener("abort", onParentAbort);
      if (closedDuringMicStart) {
        this.mic?.stop();
        this.mic = null;
        if (!this.intentionalClose) this.onSocketClose();
        return;
      }
    }

    if (this.ws !== ws || !this.open || this.intentionalClose || this.isStaleGeneration(generation)) {
      if (this.ws === ws) this.teardownMedia(true);
      return;
    }

    this.reconnectAttempt = 0;
    this.setPhase(this.muted ? "muted" : "listening");
  }

  private onSocketClose() {
    this.open = false;
    this.ws = null;
    if (this.intentionalClose) {
      this.teardownMedia(false);
      return;
    }
    // Unexpected drop — reconnect with backoff up to 3 times.
    this.playback.interrupt();
    this.assistantPlaying = false;
    this.speakingStartedAtMs = null;
    this.mic?.stop();
    this.mic = null;
    if (this.reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
      this.fail("Live voice connection dropped after 3 reconnect attempts. Press the speak button to try again.");
      return;
    }
    this.reconnectAttempt += 1;
    const delay = nextReconnectDelayMs(this.reconnectAttempt);
    this.setPhase("reconnecting");
    if (this.intentionalClose || this.phase === "off" || this.phase === "error") return;
    this.handlers.onNotice?.(
      `Live voice connection dropped. Reconnecting (${this.reconnectAttempt}/${MAX_RECONNECT_ATTEMPTS})…`,
    );
    if (this.intentionalClose || this.phase === "off" || this.phase === "error") return;
    this.clearReconnect();
    this.reconnectTimer = setTimeout(() => {
      void this.reconnectNow();
    }, delay);
  }

  private async reconnectNow() {
    if (this.intentionalClose) return;
    const ticket = beginFlight(this.flight);
    if (!ticket) return;
    try {
      this.generation = ticket.generation;
      this.connectAbort?.abort();
      const connectAbort = new AbortController();
      this.connectAbort = connectAbort;
      this.setPhase("connecting");
      await this.connectAndCapture(ticket.generation, connectAbort.signal, true);
    } catch (caught) {
      if (this.intentionalClose || isAbortError(caught)) return;
      if (this.reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
        this.fail(formatVoiceClientError(caught));
      } else {
        this.onSocketClose();
      }
    } finally {
      endFlight(this.flight, ticket.generation);
    }
  }

  private bargeIn() {
    const now = this.safeNow();
    const decision = decideBargeInCutoff({
      assistantPlaying: this.assistantPlaying || this.playback.isPlaying,
      speakingStartedAtMs: this.speakingStartedAtMs,
      nowMs: now,
      cancelAllowed: () => allowCancel(this.cancelBudget, now),
    });
    if (!decision.cut) return;
    this.conductorSeq += 1;
    this.playback.interrupt();
    if (decision.sendCancel) this.send({ type: "response.cancel" });
    this.dropCancelledResponseOutput = true;
    this.assistantPlaying = false;
    this.speakingStartedAtMs = null;
    this.pendingAssistantText = "";
    this.setPhase("interrupted");
    if (this.intentionalClose || this.phase !== "interrupted") return;
    if (this.interruptTimer) clearTimeout(this.interruptTimer);
    this.interruptTimer = setTimeout(() => {
      if (this.phase === "interrupted") this.setPhase(this.muted ? "muted" : "user_speaking");
    }, INTERRUPTED_FLASH_MS);
  }

  private onMessage(event: MessageEvent) {
    const raw = typeof event.data === "string" ? event.data : null;
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const msg = parsed as {
      type?: unknown;
      transcript?: unknown;
      delta?: unknown;
      text?: unknown;
      error?: { message?: unknown };
    };
    const type = typeof msg.type === "string" ? msg.type : "";
    if (type === "error") {
      const errMsg =
        typeof msg.error?.message === "string" && msg.error.message.trim()
          ? msg.error.message
          : "Live voice realtime error.";
      this.handlers.onError?.(errMsg);
      return;
    }
    if (type === "input_audio_buffer.speech_started") {
      this.bargeIn();
      if (this.phase !== "interrupted") this.setPhase(this.muted ? "muted" : "user_speaking");
      return;
    }
    if (type === "input_audio_buffer.speech_stopped") {
      if (this.phase === "user_speaking" || this.phase === "interrupted") {
        this.setPhase("thinking");
      }
      return;
    }
    if (
      type === "conversation.item.input_audio_transcription.delta" ||
      type === "conversation.item.input_audio_transcription.partial" ||
      type === "conversation.item.input_audio_transcription.updated" ||
      type === "input_audio_transcription.delta"
    ) {
      return;
    }
    if (type === "conversation.item.input_audio_transcription.completed") {
      const text = (typeof msg.transcript === "string" ? msg.transcript : "").trim();
      void this.handleUserTranscript(text);
      return;
    }
    if (type === "response.created") {
      this.dropCancelledResponseOutput = false;
      return;
    }
    if (type === "response.output_audio.delta" || type === "response.audio.delta") {
      if (this.dropCancelledResponseOutput) return;
      if (typeof msg.delta === "string" && msg.delta) {
        this.assistantPlaying = true;
        if (this.speakingStartedAtMs == null) this.speakingStartedAtMs = this.safeNow();
        this.setPhase("assistant_speaking");
        if (this.intentionalClose || !this.open || this.phase === "off" || this.phase === "error") {
          return;
        }
        try {
          void Promise.resolve(this.playback.playDeltaBase64(msg.delta)).catch(() => undefined);
        } catch {
          /* ignore synchronous playback errors */
        }
      }
      return;
    }
    if (
      type === "response.output_audio_transcript.delta" ||
      type === "response.audio_transcript.delta" ||
      type === "response.output_text.delta"
    ) {
      if (this.dropCancelledResponseOutput) return;
      const piece =
        typeof msg.delta === "string"
          ? msg.delta
          : typeof msg.text === "string"
            ? msg.text
            : "";
      if (piece && this.pendingAssistantText.length < MAX_PENDING_ASSISTANT_TEXT_CHARS) {
        const remaining = MAX_PENDING_ASSISTANT_TEXT_CHARS - this.pendingAssistantText.length;
        this.pendingAssistantText += piece.length <= remaining ? piece : piece.slice(0, remaining);
      }
      return;
    }
    if (
      type === "response.output_audio_transcript.done" ||
      type === "response.audio_transcript.done"
    ) {
      if (this.dropCancelledResponseOutput) {
        this.pendingAssistantText = "";
        return;
      }
      const rawTranscript =
        typeof msg.transcript === "string" && msg.transcript
          ? msg.transcript
          : this.pendingAssistantText;
      const text = rawTranscript.trim();
      this.pendingAssistantText = "";
      if (text) this.handlers.onAssistantTranscript?.(text);
      return;
    }
    if (type === "response.done" || type === "response.cancelled") {
      const wasDroppingCancelled = this.dropCancelledResponseOutput;
      this.dropCancelledResponseOutput = false;
      const leftover = this.pendingAssistantText.trim();
      this.pendingAssistantText = "";
      if (type === "response.done" && !wasDroppingCancelled && leftover) {
        this.handlers.onAssistantTranscript?.(leftover);
      }
      this.assistantPlaying = false;
      this.speakingStartedAtMs = null;
      const preserveUserTurn =
        (type === "response.cancelled" || wasDroppingCancelled) &&
        (this.phase === "user_speaking" || this.phase === "interrupted");
      if (!preserveUserTurn && this.phase !== "off" && this.phase !== "error") {
        this.setPhase(this.muted ? "muted" : "listening");
      }
    }
  }

  private async handleUserTranscript(text: string) {
    const now = this.safeNow();
    if (!shouldAcceptTranscript(this.dedupe, text, now)) return;
    const sanitized = sanitizeVoiceTranscript(text);
    if (!sanitized.ok) return;
    const clean = sanitized.text;
    this.lastUserTranscript = clean;
    this.handlers.onUserTranscript?.(clean);
    if (this.intentionalClose || !this.open || this.phase === "off" || this.phase === "error") {
      return;
    }

    const mode = this.safeGetMode();
    if (mode !== "orchestrator") {
      // Direct: native realtime model already answers; transcript only.
      this.setPhase(this.muted ? "muted" : "thinking");
      return;
    }

    // Orchestrator: cancel any native audio, run local Ollama, speak via force_message.
    const seq = ++this.conductorSeq;
    const gen = this.generation;
    this.playback.interrupt();
    this.assistantPlaying = false;
    this.speakingStartedAtMs = null;
    this.pendingAssistantText = "";
    this.dropCancelledResponseOutput = true;
    this.send({ type: "response.cancel" });
    this.setPhase("thinking");
    const conduct = this.deps.runConductor ?? runOllamaConductor;
    const storage = getSafeLocalStorage();
    let storedBase: string | undefined;
    let storedModel: string | undefined;
    try {
      storedBase = storage?.getItem("amcos.ollama.base") || undefined;
      storedModel = storage?.getItem("amcos.ollama.model") || undefined;
    } catch {
      /* ignore private/sandboxed storage errors */
    }
    let result: Awaited<ReturnType<typeof runOllamaConductor>>;
    try {
      result = await conduct(clean, {
        baseUrl: storedBase,
        model: storedModel,
      });
    } catch (caught) {
      if (
        this.intentionalClose ||
        this.phase === "off" ||
        this.phase === "error" ||
        this.phase === "reconnecting" ||
        !this.open ||
        this.generation !== gen ||
        this.conductorSeq !== seq
      ) {
        return;
      }
      this.handlers.onNotice?.(formatVoiceClientError(caught) || OLLAMA_UNREACHABLE);
      if (this.intentionalClose || !this.open || this.phase === "off" || this.phase === "error") {
        return;
      }
      this.setPhase(this.muted ? "muted" : "listening");
      return;
    }
    if (
      this.intentionalClose ||
      this.phase === "off" ||
      this.phase === "error" ||
      this.phase === "reconnecting" ||
      !this.open ||
      this.generation !== gen ||
      this.conductorSeq !== seq
    ) {
      return;
    }
    if (!result.ok) {
      this.handlers.onNotice?.(result.error || OLLAMA_UNREACHABLE);
      if (this.intentionalClose || !this.open || this.phase === "off" || this.phase === "error") {
        return;
      }
      // Keep session alive; send nothing to a cloud model.
      this.setPhase(this.muted ? "muted" : "listening");
      return;
    }
    this.handlers.onAssistantTranscript?.(result.text);
    if (this.intentionalClose || !this.open || this.phase === "off" || this.phase === "error") {
      return;
    }
    this.speakForce(result.text);
  }

  /** Speak orchestrator text over the same realtime output (force_message). */
  speakForce(text: string) {
    if (typeof text !== "string") return;
    const trimmed = text.trim().slice(0, 500);
    if (!trimmed || !this.open) return;
    this.playback.interrupt();
    this.assistantPlaying = false;
    this.speakingStartedAtMs = null;
    this.dropCancelledResponseOutput = false;
    this.pendingAssistantText = "";
    this.send({ type: "response.cancel" });
    this.send({
      type: "conversation.item.create",
      item: {
        type: "force_message",
        role: "assistant",
        interruptible: true,
        content: [{ type: "output_text", text: trimmed }],
      },
    });
    this.setPhase("assistant_speaking");
  }
}

/** Pure reducer helpers exported for unit tests. */
export function reduceLivePhaseAfterEvent(
  phase: LiveVoicePhase,
  event: "speech_started" | "speech_stopped" | "audio_delta" | "response_done" | "barge_cut",
  muted = false,
): LiveVoicePhase {
  if (phase === "off" || phase === "error") return phase;
  switch (event) {
    case "speech_started":
      return muted ? "muted" : "user_speaking";
    case "barge_cut":
      return "interrupted";
    case "speech_stopped":
      return "thinking";
    case "audio_delta":
      return "assistant_speaking";
    case "response_done":
      return muted ? "muted" : "listening";
    default:
      return phase;
  }
}
