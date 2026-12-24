import { SharedAudioOutput, sharedAudioOutput } from "./audio-output.ts";
import { rmsFromTimeDomain } from "./level.ts";
import { resolveXaiVoiceId } from "./voices.ts";

export const REALTIME_ENDPOINT = "wss://api.x.ai/v1/realtime?model=grok-voice-latest";
export const REALTIME_MODEL = "grok-voice-latest";
export const REALTIME_SAMPLE_RATE = 24000;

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

function floatTo16BitPCM(input: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(input.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]!));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
}

function bufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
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
    this.handlers = handlers;
    this.output = output;
    this.socketFactory = socketFactory;
    this.voiceId = resolveXaiVoiceId(options.voice);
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
    this.muted = muted;
    if (muted) this.handlers.onLevel?.(0);
  }

  async connect(ephemeralSecret: string) {
    if (!ephemeralSecret) throw new Error("Missing ephemeral voice secret.");
    // Tear down any prior socket/handshake cleanly without triggering onUnexpectedClose.
    const prevReject = this.pendingConnectReject;
    this.pendingConnectReject = null;
    const prevWs = this.ws;
    this.ws = null;
    this.open = false;
    const myToken = ++this.connectToken;
    if (prevWs) {
      try {
        prevWs.close();
      } catch {
        /* ignore */
      }
    }
    prevReject?.(new Error("Voice realtime connection superseded."));

    this.intentionalClose = false;
    this.handlers.onStatus?.("connecting");
    const ws = this.socketFactory(REALTIME_ENDPOINT, [`xai-client-secret.${ephemeralSecret}`]);
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanupHandshake = () => {
        clearTimeout(timer);
        ws.removeEventListener?.("open", onOpen);
        ws.removeEventListener?.("error", onError);
        if (this.pendingConnectReject === abortPending) {
          this.pendingConnectReject = null;
        }
      };
      const failHandshake = (err: Error, closeSocket: boolean) => {
        if (settled) return;
        settled = true;
        cleanupHandshake();
        if (this.ws === ws) this.ws = null;
        this.open = false;
        if (closeSocket) {
          try {
            ws.close();
          } catch {
            /* ignore */
          }
        }
        reject(err);
      };
      const abortPending = (err: Error) => failHandshake(err, true);
      this.pendingConnectReject = abortPending;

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
      ws.addEventListener("open", onOpen);
      ws.addEventListener("error", onError);
      ws.addEventListener("message", (event) => {
        if (this.ws !== ws || this.connectToken !== myToken) return;
        this.onMessage(event as MessageEvent);
      });
      ws.addEventListener("close", () => {
        if (!settled) {
          failHandshake(new Error("Voice realtime closed before opening."), false);
          return;
        }
        if (this.ws !== ws || this.connectToken !== myToken) return;
        const unexpected =
          !this.intentionalClose &&
          (this.open || this.capturing || this.startingCapture || this.media != null);
        this.open = false;
        this.ws = null;
        this.stopCapture();
        this.handlers.onStatus?.("closed");
        if (unexpected) this.handlers.onUnexpectedClose?.();
      });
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
    this.handlers.onStatus?.("listening");
  }

  private send(payload: unknown) {
    if (!this.ws || this.ws.readyState !== 1) return;
    try {
      this.ws.send(JSON.stringify(payload));
    } catch {
      /* ignore closing/closed socket send races */
    }
  }

  private onMessage(event: MessageEvent) {
    const raw = typeof event.data === "string" ? event.data : null;
    if (!raw) return;
    let msg: {
      type?: string;
      transcript?: string;
      delta?: string;
      error?: { message?: string; code?: string };
    };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return;
    }
    const type = msg.type || "";
    if (type === "error") {
      this.handlers.onError?.(msg.error?.message || "Voice realtime error.");
      return;
    }
    if (type === "input_audio_buffer.speech_started") {
      this.interruptPlayback();
      this.handlers.onSpeechStarted?.();
      this.handlers.onStatus?.("listening");
      return;
    }
    if (
      type === "conversation.item.input_audio_transcription.delta" ||
      type === "conversation.item.input_audio_transcription.partial" ||
      type === "input_audio_transcription.delta"
    ) {
      const partial = (msg.delta || msg.transcript || "").trim();
      if (partial) this.handlers.onPartialTranscript?.(partial);
      return;
    }
    if (type === "conversation.item.input_audio_transcription.completed") {
      const text = (msg.transcript || "").trim();
      if (text) {
        this.pendingTranscript = text;
        // Final replaces any interim partial in the UI.
        this.handlers.onPartialTranscript?.(text);
        this.handlers.onTranscript?.(text);
        this.handlers.onStatus?.("processing");
      }
      return;
    }
    if (type === "response.output_audio.delta" || type === "response.audio.delta") {
      if (msg.delta) {
        this.handlers.onStatus?.("speaking");
        void this.output.playPcm16Base64(msg.delta, { sampleRate: REALTIME_SAMPLE_RATE }).catch(() => undefined);
      }
      return;
    }
    if (type === "response.done") {
      this.handlers.onStatus?.(this.capturing ? "listening" : "idle");
    }
  }

  /** Cut local playback and cancel in-flight model audio. */
  interruptPlayback() {
    this.output.interrupt();
    this.send({ type: "response.cancel" });
  }

  async startCapture() {
    if (!this.open) throw new Error("Voice session is not connected.");
    if (this.capturing || this.startingCapture) return;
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
      media.getTracks().forEach((track) => track.stop());
      if (this.captureToken === myCaptureToken) this.startingCapture = false;
      return;
    }
    let audioCtx: AudioContext | null = null;
    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtx = new Ctx({ sampleRate: REALTIME_SAMPLE_RATE });
      const source = audioCtx.createMediaStreamSource(media);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      const processor = audioCtx.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (ev) => {
        if (!this.capturing || this.muted) return;
        const input = ev.inputBuffer.getChannelData(0);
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
      this.handlers.onStatus?.("listening");
      this.startLevelPump();
    } catch (err) {
      media.getTracks().forEach((track) => track.stop());
      void audioCtx?.close().catch(() => undefined);
      if (this.captureToken === myCaptureToken) this.startingCapture = false;
      throw err;
    }
  }

  private startLevelPump() {
    const tick = () => {
      if (!this.capturing || !this.analyser || this.muted) {
        this.handlers.onLevel?.(0);
        if (this.capturing && this.analyser) this.levelRaf = requestAnimationFrame(tick);
        return;
      }
      const buf = new Uint8Array(this.analyser.fftSize);
      this.analyser.getByteTimeDomainData(buf);
      this.handlers.onLevel?.(rmsFromTimeDomain(buf));
      this.levelRaf = requestAnimationFrame(tick);
    };
    if (typeof requestAnimationFrame === "function") this.levelRaf = requestAnimationFrame(tick);
  }

  stopCapture() {
    this.captureToken++;
    this.startingCapture = false;
    this.capturing = false;
    if (this.levelRaf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(this.levelRaf);
    this.levelRaf = 0;
    this.handlers.onLevel?.(0);
    this.interruptPlayback();
    try {
      this.processor?.disconnect();
      this.analyser?.disconnect();
      this.source?.disconnect();
    } catch {
      /* ignore */
    }
    this.processor = null;
    this.analyser = null;
    this.source = null;
    this.media?.getTracks().forEach((track) => track.stop());
    this.media = null;
    void this.audioCtx?.close().catch(() => undefined);
    this.audioCtx = null;
    this.handlers.onStatus?.("idle");
  }

  /** Speak assistant text through the shared realtime → SharedAudioOutput path. */
  speakText(text: string) {
    const trimmed = text.trim();
    if (!trimmed || !this.open) return;
    this.interruptPlayback();
    this.send({
      type: "conversation.item.create",
      item: {
        type: "force_message",
        role: "assistant",
        interruptible: true,
        content: [{ type: "output_text", text: trimmed.slice(0, 500) }],
      },
    });
    this.handlers.onStatus?.("speaking");
  }

  close() {
    this.intentionalClose = true;
    this.connectToken++;
    const rejectPending = this.pendingConnectReject;
    this.pendingConnectReject = null;
    this.stopCapture();
    const ws = this.ws;
    this.ws = null;
    this.open = false;
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    rejectPending?.(new Error("Voice realtime session closed."));
    this.handlers.onStatus?.("closed");
  }
}
