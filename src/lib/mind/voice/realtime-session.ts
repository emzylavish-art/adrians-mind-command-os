import { SharedAudioOutput, sharedAudioOutput } from "./audio-output.ts";
import { rmsFromTimeDomain } from "./level.ts";
import { resolveXaiVoiceId } from "./voices.ts";

export const REALTIME_ENDPOINT = "wss://api.x.ai/v1/realtime?model=grok-voice-latest";
export const REALTIME_MODEL = "grok-voice-latest";
export const REALTIME_SAMPLE_RATE = 24000;
/** ~1.5 MB PCM16 (~31 s at 24 kHz); prevents memory spikes on hostile/corrupt frames. */
export const MAX_AUDIO_DELTA_BASE64_CHARS = 2_000_000;
/** Hard cap on raw WebSocket JSON frame length before JSON.parse(). */
export const MAX_REALTIME_MESSAGE_CHARS = 2_200_000;
/** Hard cap on incoming transcript / partial / error strings forwarded to UI handlers. */
export const MAX_REALTIME_TEXT_CHARS = 16_384;
/** Hard cap on mic capture Float32Array samples per AudioProcessingEvent (~2.73 s at 24 kHz). */
export const MAX_CAPTURE_PCM_SAMPLES = 65_536;
/** Upper bound on an ephemeral secret before trim (real tokens are far shorter). */
export const MAX_EPHEMERAL_SECRET_CHARS = 8_192;
/** Max assistant text sent via speakText (matches the existing 500-char slice). */
export const MAX_SPEAK_TEXT_CHARS = 500;

export type RealtimeHandlers = {
  onTranscript?: (text: string) => void;
  /** Live interim ASR partials; replaced when the final transcript arrives. */
  onPartialTranscript?: (text: string) => void;
  onSpeechStarted?: () => void;
  onError?: (message: string) => void;
  onStatus?: (status: "connecting" | "listening" | "processing" | "speaking" | "idle" | "closed") => void;
  /** 0..1 mic RMS from AnalyserNode while capturing. */
  onLevel?: (level: number) => void;
  /** Fired when the socket closes without an intentional close() (mic released). */
  onUnexpectedClose?: () => void;
};

export type RealtimeSessionOptions = {
  /** Built-in or allowlisted voice id applied on session.update (default eve). */
  voice?: string;
};

type WsLike = {
  readyState: number;
  send: (data: string) => void;
  close: () => void;
  addEventListener: (type: string, listener: (event: MessageEvent | Event) => void) => void;
  removeEventListener?: (type: string, listener: (event: MessageEvent | Event) => void) => void;
};

export type RealtimeSocketFactory = (url: string, protocols: string[]) => WsLike;

function defaultSocketFactory(url: string, protocols: string[]): WsLike {
  return new WebSocket(url, protocols) as unknown as WsLike;
}

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    /* keep session lifecycle and teardown resilient to UI callback errors */
  }
}

function safeStopTracks(media: MediaStream | null): void {
  if (!media) return;
  let tracks: MediaStreamTrack[] = [];
  try {
    tracks = typeof media.getTracks === "function" ? media.getTracks() : [];
  } catch {
    return;
  }
  for (const track of tracks) {
    try {
      track?.stop?.();
    } catch {
      /* continue stopping remaining tracks */
    }
  }
}

function safeCloseAudioContext(ctx: AudioContext | null): void {
  if (!ctx || typeof ctx.close !== "function") return;
  try {
    const res = ctx.close();
    if (res && typeof (res as Promise<void>).catch === "function") {
      void (res as Promise<void>).catch(() => undefined);
    }
  } catch {
    /* ignore close races */
  }
}

function safeDisconnect(node: { disconnect?: () => void } | null): void {
  if (!node || typeof node.disconnect !== "function") return;
  try {
    node.disconnect();
  } catch {
    /* ignore disconnect errors */
  }
}

function resolveAudioContextCtor(): typeof AudioContext | null {
  const scope = (typeof window !== "undefined" ? window : globalThis) as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const ctor = scope?.AudioContext || scope?.webkitAudioContext;
  return typeof ctor === "function" ? ctor : null;
}

function floatTo16BitPCM(input: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(input.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < input.length; i++) {
    const raw = input[i]!;
    const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  return buffer;
}

function bufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (typeof btoa === "function") {
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
    return btoa(binary);
  }
  return Buffer.from(bytes).toString("base64");
}

/** Bound a string before trimming so hostile multi-MB payloads never get a full-length whitespace scan. */
function boundedTrim(text: string, max: number): string {
  return sliceTextSafe(sliceTextSafe(text, max * 4).trim(), max);
}

function sliceTextSafe(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  let end = max;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

function safeScheduleRaf(cb: () => void): number {
  if (typeof requestAnimationFrame !== "function") return 0;
  try {
    return requestAnimationFrame(cb);
  } catch {
    return 0;
  }
}

/**
 * Browser realtime voice session. Authenticates with an ephemeral client secret
 * only — never with XAI_VOICE_API_KEY.
 */
export class RealtimeVoiceSession {
  private ws: WsLike | null = null;
  private audioCtx: AudioContext | null = null;
  private media: MediaStream | null = null;
  private processor: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private open = false;
  private capturing = false;
  private startingCapture = false;
  private connectToken = 0;
  private captureToken = 0;
  private pendingConnectReject: ((err: Error) => void) | null = null;
  private detachSocketListeners: (() => void) | null = null;
  private handlers: RealtimeHandlers;
  private output: SharedAudioOutput;
  private socketFactory: RealtimeSocketFactory;
  private pendingTranscript = "";
  private intentionalClose = false;
  private muted = false;
  private analyser: AnalyserNode | null = null;
  private levelRaf = 0;

  private voiceId: string;

  constructor(
    handlers: RealtimeHandlers = {},
    output: SharedAudioOutput = sharedAudioOutput,
    socketFactory: RealtimeSocketFactory = defaultSocketFactory,
    options: RealtimeSessionOptions = {},
  ) {
    this.handlers = handlers && typeof handlers === "object" && !Array.isArray(handlers) ? handlers : {};
    this.output = output && typeof output === "object" && !Array.isArray(output) ? output : sharedAudioOutput;
    this.socketFactory = typeof socketFactory === "function" ? socketFactory : defaultSocketFactory;
    let rawVoice: unknown;
    try {
      rawVoice = options && typeof options === "object" && !Array.isArray(options) ? options.voice : undefined;
    } catch {
      rawVoice = undefined;
    }
    this.voiceId = resolveXaiVoiceId(rawVoice);
  }

  setVoice(voice: string) {
    const next = resolveXaiVoiceId(voice);
    this.voiceId = next;
    if (this.open) {
      this.send({ type: "session.update", session: { voice: next } });
    }
  }

  get isOpen() {
    return this.open;
  }

  get isCapturing() {
    return this.capturing;
  }

  get isMuted() {
    return this.muted;
  }

  setMuted(muted: boolean) {
    this.muted = muted === true;
    if (this.muted) safeCall(() => this.handlers.onLevel?.(0));
  }

  async connect(ephemeralSecret: string) {
    const secret =
      typeof ephemeralSecret === "string" && ephemeralSecret.length <= MAX_EPHEMERAL_SECRET_CHARS ? ephemeralSecret.trim() : "";
    if (!secret) throw new Error("Missing ephemeral voice secret.");
    // Tear down any prior socket/handshake cleanly without triggering onUnexpectedClose.
    const prevReject = this.pendingConnectReject;
    this.pendingConnectReject = null;
    const prevWs = this.ws;
    const prevDetach = this.detachSocketListeners;
    this.detachSocketListeners = null;
    this.ws = null;
    this.open = false;
    const myToken = ++this.connectToken;
    prevDetach?.();
    if (prevWs) {
      try {
        prevWs.close();
      } catch {
        /* ignore */
      }
    }
    prevReject?.(new Error("Voice realtime connection superseded."));

    this.intentionalClose = false;
    safeCall(() => this.handlers.onStatus?.("connecting"));
    if (this.connectToken !== myToken || this.intentionalClose) {
      throw new Error("Voice realtime session closed.");
    }
    let ws: WsLike;
    try {
      ws = this.socketFactory(REALTIME_ENDPOINT, [`xai-client-secret.${secret}`]);
    } catch (err) {
      if (this.connectToken === myToken) {
        this.ws = null;
        this.open = false;
        safeCall(() => this.handlers.onStatus?.("closed"));
      }
      throw err;
    }
    if (!ws || typeof ws !== "object" || typeof ws.addEventListener !== "function") {
      if (this.connectToken === myToken) {
        this.ws = null;
        this.open = false;
        safeCall(() => this.handlers.onStatus?.("closed"));
      }
      throw new Error("Voice realtime socket factory returned an invalid socket.");
    }
    if (this.connectToken !== myToken || this.intentionalClose) {
      try {
        ws.close?.();
      } catch {
        /* ignore */
      }
      throw new Error("Voice realtime session closed.");
    }
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const detachAll = () => {
        try {
          ws.removeEventListener?.("open", onOpen);
          ws.removeEventListener?.("error", onError);
          ws.removeEventListener?.("message", onMessageEvent);
          ws.removeEventListener?.("close", onCloseEvent);
        } catch {
          /* ignore */
        }
        if (this.detachSocketListeners === detachAll) {
          this.detachSocketListeners = null;
        }
      };
      const cleanupHandshake = () => {
        clearTimeout(timer);
        try {
          ws.removeEventListener?.("open", onOpen);
          ws.removeEventListener?.("error", onError);
        } catch {
          /* ignore */
        }
        if (this.pendingConnectReject === abortPending) {
          this.pendingConnectReject = null;
        }
      };
      const failHandshake = (err: Error, closeSocket: boolean) => {
        if (settled) return;
        settled = true;
        cleanupHandshake();
        detachAll();
        const isCurrent = this.connectToken === myToken;
        if (this.ws === ws) {
          this.ws = null;
          this.open = false;
        } else if (isCurrent) {
          this.open = false;
        }
        if (closeSocket) {
          try {
            ws.close();
          } catch {
            /* ignore */
          }
        }
        if (isCurrent) {
          safeCall(() => this.handlers.onStatus?.("closed"));
        }
        reject(err);
      };
      const abortPending = (err: Error) => failHandshake(err, true);
      this.pendingConnectReject = abortPending;
      this.detachSocketListeners = detachAll;

      const timer = setTimeout(
        () => failHandshake(new Error("Voice realtime did not connect in time."), true),
        15_000,
      );
      const onOpen = () => {
        if (settled) return;
        if (this.connectToken !== myToken || this.ws !== ws || this.intentionalClose) {
          failHandshake(new Error("Voice realtime session closed."), true);
          return;
        }
        settled = true;
        cleanupHandshake();
        this.open = true;
        resolve();
      };
      const onError = () => {
        failHandshake(new Error("Voice realtime connection failed."), true);
      };
      const onMessageEvent = (event: MessageEvent | Event) => {
        if (this.ws !== ws || this.connectToken !== myToken) return;
        this.onMessage(event as MessageEvent, myToken);
      };
      const onCloseEvent = () => {
        if (!settled) {
          failHandshake(new Error("Voice realtime closed before opening."), false);
          return;
        }
        detachAll();
        if (this.ws !== ws || this.connectToken !== myToken) return;
        const unexpected =
          !this.intentionalClose &&
          (this.open || this.capturing || this.startingCapture || this.media != null);
        this.open = false;
        this.ws = null;
        this.stopCapture();
        safeCall(() => this.handlers.onStatus?.("closed"));
        if (unexpected) safeCall(() => this.handlers.onUnexpectedClose?.());
      };
      try {
        ws.addEventListener("open", onOpen);
        ws.addEventListener("error", onError);
        ws.addEventListener("message", onMessageEvent);
        ws.addEventListener("close", onCloseEvent);
      } catch (err) {
        failHandshake(err instanceof Error ? err : new Error(String(err)), true);
      }
    });
    if (this.connectToken !== myToken || !this.open || this.ws !== ws) return;
    this.send({
      type: "session.update",
      session: {
        voice: this.voiceId,
        instructions: "You are a voice capture helper. Prefer short replies when asked to speak.",
        turn_detection: { type: "server_vad" },
        audio: {
          input: { format: { type: "audio/pcm", rate: REALTIME_SAMPLE_RATE } },
          output: { format: { type: "audio/pcm", rate: REALTIME_SAMPLE_RATE } },
        },
      },
    });
    if (this.connectToken === myToken && this.open && this.ws === ws) {
      safeCall(() => this.handlers.onStatus?.("listening"));
    }
  }

  private send(payload: unknown) {
    if (!this.ws || this.ws.readyState !== 1) return;
    try {
      this.ws.send(JSON.stringify(payload));
    } catch {
      /* ignore closing/closed socket send races */
    }
  }

  private onMessage(event: MessageEvent, msgToken: number) {
    let raw: unknown;
    try {
      raw = event ? event.data : null;
    } catch {
      return;
    }
    if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_REALTIME_MESSAGE_CHARS) return;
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
      error?: unknown;
    };
    const type = typeof msg.type === "string" ? msg.type : "";
    if (!type) return;

    if (type === "error") {
      const errObj =
        msg.error && typeof msg.error === "object" && !Array.isArray(msg.error) ? (msg.error as { message?: unknown }) : null;
      const errMsg =
        errObj && typeof errObj.message === "string" && boundedTrim(errObj.message, MAX_REALTIME_TEXT_CHARS)
          ? boundedTrim(errObj.message, MAX_REALTIME_TEXT_CHARS)
          : "Voice realtime error.";
      safeCall(() => this.handlers.onError?.(errMsg));
      return;
    }
    if (type === "input_audio_buffer.speech_started") {
      this.interruptPlayback();
      if (this.connectToken !== msgToken || !this.open) return;
      safeCall(() => this.handlers.onSpeechStarted?.());
      if (this.connectToken === msgToken && this.open) safeCall(() => this.handlers.onStatus?.("listening"));
      return;
    }
    if (
      type === "conversation.item.input_audio_transcription.delta" ||
      type === "conversation.item.input_audio_transcription.partial" ||
      type === "input_audio_transcription.delta"
    ) {
      const rawPartial =
        typeof msg.delta === "string"
          ? msg.delta
          : typeof msg.transcript === "string"
            ? msg.transcript
            : "";
      const partial = boundedTrim(rawPartial, MAX_REALTIME_TEXT_CHARS);
      if (partial) safeCall(() => this.handlers.onPartialTranscript?.(partial));
      return;
    }
    if (type === "conversation.item.input_audio_transcription.completed") {
      const text =
        typeof msg.transcript === "string" ? boundedTrim(msg.transcript, MAX_REALTIME_TEXT_CHARS) : "";
      if (text) {
        this.pendingTranscript = text;
        // Final replaces any interim partial in the UI.
        safeCall(() => this.handlers.onPartialTranscript?.(text));
        if (this.connectToken !== msgToken || !this.open) return;
        safeCall(() => this.handlers.onTranscript?.(text));
        if (this.connectToken === msgToken && this.open) safeCall(() => this.handlers.onStatus?.("processing"));
      }
      return;
    }
    if (type === "response.output_audio.delta" || type === "response.audio.delta") {
      const delta = typeof msg.delta === "string" ? msg.delta.trim() : "";
      if (delta && delta.length <= MAX_AUDIO_DELTA_BASE64_CHARS) {
        safeCall(() => this.handlers.onStatus?.("speaking"));
        if (this.connectToken !== msgToken || !this.open) return;
        try {
          const res = this.output.playPcm16Base64(delta, { sampleRate: REALTIME_SAMPLE_RATE });
          if (res && typeof (res as Promise<unknown>).catch === "function") {
            void (res as Promise<unknown>).catch(() => undefined);
          }
        } catch {
          /* ignore sync audio output errors */
        }
      }
      return;
    }
    if (type === "response.cancelled" || type === "response.canceled") {
      try {
        this.output.interrupt();
      } catch {
        /* ignore local interrupt errors on server cancel */
      }
      if (this.connectToken === msgToken && this.open) {
        safeCall(() => this.handlers.onStatus?.(this.capturing ? "listening" : "idle"));
      }
      return;
    }
    if (type === "response.done") {
      if (this.connectToken === msgToken && this.open) {
        safeCall(() => this.handlers.onStatus?.(this.capturing ? "listening" : "idle"));
      }
    }
  }

  /** Cut local playback and cancel in-flight model audio. */
  interruptPlayback() {
    try {
      this.output.interrupt();
    } catch {
      /* always attempt remote cancel even if local output interrupt fails */
    }
    this.send({ type: "response.cancel" });
  }

  async startCapture() {
    if (!this.open) throw new Error("Voice session is not connected.");
    if (this.capturing || this.startingCapture) return;
    if (typeof navigator === "undefined" || typeof navigator.mediaDevices?.getUserMedia !== "function") {
      throw new Error("Microphone capture is not supported in this environment.");
    }
    this.startingCapture = true;
    const myCaptureToken = ++this.captureToken;
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
    } catch (err) {
      if (this.captureToken === myCaptureToken) this.startingCapture = false;
      // Preserve DOMException name (NotAllowedError / NotFoundError) for UI mapping.
      throw err;
    }
    if (!this.open || this.intentionalClose || this.captureToken !== myCaptureToken) {
      safeStopTracks(media);
      if (this.captureToken === myCaptureToken) this.startingCapture = false;
      return;
    }
    let audioCtx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    let processor: ScriptProcessorNode | null = null;
    try {
      const Ctx = resolveAudioContextCtor();
      if (!Ctx) throw new Error("Web Audio API is not supported in this environment.");
      audioCtx = new Ctx({ sampleRate: REALTIME_SAMPLE_RATE });
      if (audioCtx.state === "suspended" && typeof audioCtx.resume === "function") {
        try {
          const res = audioCtx.resume();
          if (res && typeof (res as Promise<unknown>).catch === "function") {
            void (res as Promise<unknown>).catch(() => undefined);
          }
        } catch {
          /* ignore sync resume errors */
        }
      }
      source = audioCtx.createMediaStreamSource(media);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      processor = audioCtx.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (ev) => {
        if (this.captureToken !== myCaptureToken || !this.capturing || this.muted) return;
        let input: Float32Array;
        try {
          input = ev?.inputBuffer?.getChannelData?.(0);
        } catch {
          return;
        }
        if (!input || input.length === 0 || input.length > MAX_CAPTURE_PCM_SAMPLES) return;
        const pcm = floatTo16BitPCM(input);
        this.send({ type: "input_audio_buffer.append", audio: bufferToBase64(pcm) });
      };
      source.connect(analyser);
      source.connect(processor);
      processor.connect(audioCtx.destination);
      this.media = media;
      this.audioCtx = audioCtx;
      this.source = source;
      this.analyser = analyser;
      this.processor = processor;
      this.startingCapture = false;
      this.capturing = true;
      safeCall(() => this.handlers.onStatus?.("listening"));
      if (this.captureToken === myCaptureToken && this.capturing) {
        this.startLevelPump(myCaptureToken);
      }
    } catch (err) {
      if (processor) {
        try {
          processor.onaudioprocess = null;
        } catch {
          /* ignore */
        }
      }
      safeDisconnect(processor);
      safeDisconnect(analyser);
      safeDisconnect(source);
      safeStopTracks(media);
      safeCloseAudioContext(audioCtx);
      if (this.captureToken === myCaptureToken) this.startingCapture = false;
      throw err;
    }
  }

  private startLevelPump(myCaptureToken: number) {
    const tick = () => {
      if (this.captureToken !== myCaptureToken || !this.capturing || !this.analyser) {
        safeCall(() => this.handlers.onLevel?.(0));
        return;
      }
      if (this.muted) {
        safeCall(() => this.handlers.onLevel?.(0));
        if (this.captureToken === myCaptureToken && this.capturing && this.analyser) {
          this.levelRaf = safeScheduleRaf(tick);
        }
        return;
      }
      try {
        const rawFft = this.analyser.fftSize;
        const fftSize = Number.isFinite(rawFft) && rawFft > 0 ? Math.min(rawFft, 32768) : 2048;
        const buf = new Uint8Array(fftSize);
        this.analyser.getByteTimeDomainData(buf);
        safeCall(() => this.handlers.onLevel?.(rmsFromTimeDomain(buf)));
      } catch {
        safeCall(() => this.handlers.onLevel?.(0));
      }
      if (this.captureToken === myCaptureToken && this.capturing && this.analyser) {
        this.levelRaf = safeScheduleRaf(tick);
      }
    };
    this.levelRaf = safeScheduleRaf(tick);
  }

  stopCapture() {
    const myStopToken = ++this.captureToken;
    this.startingCapture = false;
    this.capturing = false;
    if (this.levelRaf && typeof cancelAnimationFrame === "function") {
      try {
        cancelAnimationFrame(this.levelRaf);
      } catch {
        /* ignore */
      }
    }
    this.levelRaf = 0;
    const processor = this.processor;
    const analyser = this.analyser;
    const source = this.source;
    this.processor = null;
    this.analyser = null;
    this.source = null;
    if (processor) {
      try {
        processor.onaudioprocess = null;
      } catch {
        /* ignore */
      }
    }
    safeDisconnect(processor);
    safeDisconnect(analyser);
    safeDisconnect(source);
    const media = this.media;
    this.media = null;
    safeStopTracks(media);
    const audioCtx = this.audioCtx;
    this.audioCtx = null;
    safeCloseAudioContext(audioCtx);
    this.interruptPlayback();
    if (this.captureToken === myStopToken) safeCall(() => this.handlers.onLevel?.(0));
    if (this.captureToken === myStopToken) safeCall(() => this.handlers.onStatus?.("idle"));
  }

  /** Speak assistant text through the shared realtime → SharedAudioOutput path. */
  speakText(text: string) {
    if (typeof text !== "string") return;
    const trimmed = boundedTrim(text, MAX_SPEAK_TEXT_CHARS);
    if (!trimmed || !this.open) return;
    this.interruptPlayback();
    if (!this.open) return;
    this.send({
      type: "conversation.item.create",
      item: {
        type: "force_message",
        role: "assistant",
        interruptible: true,
        content: [{ type: "output_text", text: trimmed.slice(0, 500) }],
      },
    });
    if (this.open) safeCall(() => this.handlers.onStatus?.("speaking"));
  }

  close() {
    this.intentionalClose = true;
    const closeToken = ++this.connectToken;
    const rejectPending = this.pendingConnectReject;
    this.pendingConnectReject = null;
    const detach = this.detachSocketListeners;
    this.detachSocketListeners = null;
    const ws = this.ws;
    this.ws = null;
    this.open = false;
    detach?.();
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify({ type: "response.cancel" }));
      } catch {
        /* ignore closing/closed socket send races */
      }
    }
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    this.stopCapture();
    rejectPending?.(new Error("Voice realtime session closed."));
    if (this.connectToken === closeToken) {
      safeCall(() => this.handlers.onStatus?.("closed"));
    }
  }
}
