import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_AUDIO_DELTA_BASE64_CHARS,
  MAX_CAPTURE_PCM_SAMPLES,
  MAX_REALTIME_MESSAGE_CHARS,
  MAX_REALTIME_TEXT_CHARS,
  MAX_EPHEMERAL_SECRET_CHARS,
  MAX_SPEAK_TEXT_CHARS,
  REALTIME_ENDPOINT,
  RealtimeVoiceSession,
} from "./realtime-session.ts";
import { SharedAudioOutput } from "./audio-output.ts";

class FakeSocket {
  readyState = 0;
  sent: string[] = [];
  listeners = new Map<string, Array<(event: MessageEvent | Event) => void>>();
  addEventListener(type: string, listener: (event: MessageEvent | Event) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, listener: (event: MessageEvent | Event) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    const next = list.filter((fn) => fn !== listener);
    if (next.length > 0) this.listeners.set(type, next);
    else this.listeners.delete(type);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    for (const listener of this.listeners.get("close") ?? []) listener(new Event("close"));
  }
  openNow() {
    this.readyState = 1;
    for (const listener of this.listeners.get("open") ?? []) listener(new Event("open"));
  }
  emitMessage(payload: unknown) {
    const event = { data: JSON.stringify(payload) } as MessageEvent;
    for (const listener of this.listeners.get("message") ?? []) listener(event);
  }
  emitRaw(data: unknown) {
    const event = { data } as MessageEvent;
    for (const listener of this.listeners.get("message") ?? []) listener(event);
  }
}

describe("RealtimeVoiceSession", () => {
  it("connects with ephemeral protocol and cancels on interrupt", async () => {
    let created: FakeSocket | undefined;
    const output = new SharedAudioOutput();
    const transcripts: string[] = [];
    const session = new RealtimeVoiceSession(
      { onTranscript: (text) => transcripts.push(text) },
      output,
      (url, protocols) => {
        assert.equal(url, REALTIME_ENDPOINT);
        assert.deepEqual(protocols, ["xai-client-secret.ephemeral-test"]);
        created = new FakeSocket();
        queueMicrotask(() => created?.openNow());
        return created;
      },
    );
    await session.connect("ephemeral-test");
    assert.equal(session.isOpen, true);
    assert.ok(created);
    const socket = created as FakeSocket;
    assert.ok(socket.sent.some((line: string) => line.includes("session.update")));
    socket.emitMessage({ type: "conversation.item.input_audio_transcription.completed", transcript: "hello world" });
    assert.deepEqual(transcripts, ["hello world"]);
    session.interruptPlayback();
    assert.ok(socket.sent.some((line: string) => line.includes("response.cancel")));
    session.close();
  });

  it("session.update uses allowlisted voice (corrupt falls back to eve)", async () => {
    let created: FakeSocket | undefined;
    const session = new RealtimeVoiceSession(
      {},
      new SharedAudioOutput(),
      () => {
        created = new FakeSocket();
        queueMicrotask(() => created?.openNow());
        return created;
      },
      { voice: "not-a-real-voice" },
    );
    await session.connect("ephemeral-test");
    const update = created!.sent.find((line) => line.includes("session.update"));
    assert.ok(update);
    assert.ok(update!.includes('"voice":"eve"'), update);
    session.close();
  });

  it("setMuted toggles isMuted and clears level", async () => {
    let created: FakeSocket | undefined;
    const levels: number[] = [];
    const session = new RealtimeVoiceSession(
      { onLevel: (level) => levels.push(level) },
      new SharedAudioOutput(),
      () => {
        created = new FakeSocket();
        queueMicrotask(() => created?.openNow());
        return created;
      },
    );
    await session.connect("ephemeral-test");
    session.setMuted(true);
    assert.equal(session.isMuted, true);
    session.setMuted(false);
    assert.equal(session.isMuted, false);
    session.close();
  });

  it("close() during pending connect() rejects immediately and closes socket", async () => {
    let created: FakeSocket | undefined;
    let unexpectedCloses = 0;
    const session = new RealtimeVoiceSession(
      { onUnexpectedClose: () => { unexpectedCloses++; } },
      new SharedAudioOutput(),
      () => {
        created = new FakeSocket();
        return created;
      },
    );
    const pending = session.connect("ephemeral-test");
    session.close();
    await assert.rejects(pending, /closed/i);
    assert.equal(created?.readyState, 3);
    assert.equal(session.isOpen, false);
    assert.equal(unexpectedCloses, 0);
  });

  it("socket close before open rejects connect() without firing onUnexpectedClose", async () => {
    let created: FakeSocket | undefined;
    let unexpectedCloses = 0;
    const session = new RealtimeVoiceSession(
      { onUnexpectedClose: () => { unexpectedCloses++; } },
      new SharedAudioOutput(),
      () => {
        created = new FakeSocket();
        queueMicrotask(() => created?.close());
        return created;
      },
    );
    await assert.rejects(session.connect("ephemeral-test"), /closed before opening/i);
    assert.equal(session.isOpen, false);
    assert.equal(unexpectedCloses, 0);
  });

  it("stale socket close after reconnect does not clobber the active session", async () => {
    const sockets: FakeSocket[] = [];
    let unexpectedCloses = 0;
    const session = new RealtimeVoiceSession(
      { onUnexpectedClose: () => { unexpectedCloses++; } },
      new SharedAudioOutput(),
      () => {
        const s = new FakeSocket();
        sockets.push(s);
        queueMicrotask(() => s.openNow());
        return s;
      },
    );
    await session.connect("secret-1");
    await session.connect("secret-2");
    assert.equal(sockets.length, 2);
    assert.equal(session.isOpen, true);
    // Simulate late close event on superseded socket 0
    sockets[0]!.close();
    assert.equal(session.isOpen, true);
    assert.equal(unexpectedCloses, 0);
    session.close();
  });

  it("close() during pending getUserMedia stops the resolved track instead of leaking mic", async () => {
    let resolveGum!: (stream: MediaStream) => void;
    let trackStopped = false;
    const prevDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: () =>
            new Promise<MediaStream>((resolve) => {
              resolveGum = resolve;
            }),
        },
      },
    });
    try {
      const session = new RealtimeVoiceSession(
        {},
        new SharedAudioOutput(),
        () => {
          const s = new FakeSocket();
          queueMicrotask(() => s.openNow());
          return s;
        },
      );
      await session.connect("ephemeral-test");
      const capPromise = session.startCapture();
      session.close();
      resolveGum({
        getTracks: () => [{ stop: () => { trackStopped = true; } }],
      } as unknown as MediaStream);
      await capPromise;
      assert.equal(trackStopped, true);
      assert.equal(session.isCapturing, false);
    } finally {
      if (prevDesc) Object.defineProperty(globalThis, "navigator", prevDesc);
    }
  });

  it("rejects whitespace-only/non-string secrets, trims valid secrets, and handles throwing socketFactory", async () => {
    const statuses: string[] = [];
    let receivedProtocol = "";
    const session = new RealtimeVoiceSession(
      { onStatus: (s) => statuses.push(s) },
      new SharedAudioOutput(),
      (_url, protocols) => {
        receivedProtocol = protocols[0] ?? "";
        const s = new FakeSocket();
        queueMicrotask(() => s.openNow());
        return s;
      },
    );
    await assert.rejects(session.connect("   "), /Missing ephemeral voice secret/i);
    await assert.rejects(session.connect(null as unknown as string), /Missing ephemeral voice secret/i);
    await session.connect("  ephemeral-trimmed  ");
    assert.equal(receivedProtocol, "xai-client-secret.ephemeral-trimmed");
    session.close();

    const failStatuses: string[] = [];
    const failing = new RealtimeVoiceSession(
      { onStatus: (s) => failStatuses.push(s) },
      new SharedAudioOutput(),
      () => {
        throw new Error("socket ctor boom");
      },
    );
    await assert.rejects(failing.connect("ephemeral-ok"), /socket ctor boom/);
    assert.equal(failing.isOpen, false);
    assert.deepEqual(failStatuses, ["connecting", "closed"]);
  });

  it("ignores malformed/non-object JSON frames, non-string payloads, and oversized audio deltas", async () => {
    let created: FakeSocket | undefined;
    const errors: string[] = [];
    const partials: string[] = [];
    const transcripts: string[] = [];
    let playedChunks = 0;
    const output = new SharedAudioOutput();
    output.playPcm16Base64 = async () => {
      playedChunks++;
    };
    const session = new RealtimeVoiceSession(
      {
        onError: (m) => errors.push(m),
        onPartialTranscript: (t) => partials.push(t),
        onTranscript: (t) => transcripts.push(t),
      },
      output,
      () => {
        created = new FakeSocket();
        queueMicrotask(() => created?.openNow());
        return created;
      },
    );
    await session.connect("ephemeral-test");
    const socket = created!;
    // Non-string data, invalid JSON, JSON null, primitive, array
    socket.emitRaw(null);
    socket.emitRaw(12345);
    socket.emitRaw("{bad json");
    socket.emitRaw("null");
    socket.emitRaw('"hello"');
    socket.emitRaw("[]");
    // Non-string type / fields
    socket.emitMessage({ type: 42 });
    socket.emitMessage({ type: "error", error: { message: "   " } });
    socket.emitMessage({ type: "error", error: { message: 123 } });
    socket.emitMessage({ type: "error", error: { message: "  rate limited  " } });
    socket.emitMessage({ type: "conversation.item.input_audio_transcription.delta", delta: 999, transcript: {} });
    socket.emitMessage({ type: "conversation.item.input_audio_transcription.completed", transcript: 42 });
    socket.emitMessage({ type: "response.output_audio.delta", delta: 123 });
    socket.emitMessage({ type: "response.output_audio.delta", delta: "   " });
    socket.emitMessage({
      type: "response.output_audio.delta",
      delta: "A".repeat(MAX_AUDIO_DELTA_BASE64_CHARS + 4),
    });
    socket.emitMessage({ type: "response.output_audio.delta", delta: "AAAA" });
    // Non-string speakText should be a safe no-op
    session.speakText(null as unknown as string);
    session.speakText("   ");
    assert.deepEqual(errors, ["Voice realtime error.", "Voice realtime error.", "rate limited"]);
    assert.deepEqual(partials, []);
    assert.deepEqual(transcripts, []);
    assert.equal(playedChunks, 1);
    session.close();
  });

  it("cleans up all mic tracks, AudioContext, and WebSocket even when handlers or teardown throw", async () => {
    let created: FakeSocket | undefined;
    let track2Stopped = false;
    let ctxClosed = false;
    let onaudioprocessRef: ((ev: AudioProcessingEvent) => void) | null = null;
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const prevAudio = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () =>
            ({
              getTracks: () => [
                { stop: () => { throw new Error("track1 boom"); } },
                { stop: () => { track2Stopped = true; } },
              ],
            }) as unknown as MediaStream,
        },
      },
    });
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      value: class FakeAudioContext {
        destination = {};
        createMediaStreamSource() {
          return { connect() {}, disconnect() { throw new Error("src boom"); } };
        }
        createAnalyser() {
          return { fftSize: 2048, getByteTimeDomainData() {}, disconnect() {} };
        }
        createScriptProcessor() {
          const proc = {
            connect() {},
            disconnect() {},
            set onaudioprocess(fn: ((ev: AudioProcessingEvent) => void) | null) {
              onaudioprocessRef = fn;
            },
            get onaudioprocess() {
              return onaudioprocessRef;
            },
          };
          return proc;
        }
        close() {
          ctxClosed = true;
          return undefined;
        }
      },
    });
    try {
      const output = new SharedAudioOutput();
      output.interrupt = () => {
        throw new Error("interrupt boom");
      };
      const session = new RealtimeVoiceSession(
        {
          onLevel: () => {
            throw new Error("level handler boom");
          },
          onStatus: () => {
            throw new Error("status handler boom");
          },
        },
        output,
        () => {
          created = new FakeSocket();
          queueMicrotask(() => created?.openNow());
          return created;
        },
      );
      await session.connect("ephemeral-test");
      await session.startCapture();
      assert.equal(session.isCapturing, true);
      // Feed NaN/Infinity PCM samples through onaudioprocess without throwing
      assert.ok(onaudioprocessRef);
      (onaudioprocessRef as (ev: AudioProcessingEvent) => void)({
        inputBuffer: {
          getChannelData: () => new Float32Array([Number.NaN, Number.POSITIVE_INFINITY, -1.5, 0.5]),
        },
      } as unknown as AudioProcessingEvent);
      assert.ok(created!.sent.some((line) => line.includes("input_audio_buffer.append")));
      // Close must clean up track2, audioCtx, processor callback, and socket despite throwing handlers/track1/interrupt
      session.close();
      assert.equal(track2Stopped, true);
      assert.equal(ctxClosed, true);
      assert.equal(onaudioprocessRef, null);
      assert.equal(created!.readyState, 3);
      assert.equal(session.isOpen, false);
      assert.equal(session.isCapturing, false);
    } finally {
      if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
      else delete (globalThis as Record<string, unknown>).navigator;
      if (prevAudio) Object.defineProperty(globalThis, "AudioContext", prevAudio);
      else delete (globalThis as Record<string, unknown>).AudioContext;
    }
  });

  it("does not schedule a zombie RAF when muted onLevel stops capture and skips audio delta if onStatus closes session", async () => {
    let rafQueue: Array<() => void> = [];
    let rafCalls = 0;
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const prevAudio = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
    const prevRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
    const prevCancelRaf = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } },
    });
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      value: class {
        destination = {};
        createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
        createAnalyser() { return { fftSize: 2048, getByteTimeDomainData() {}, disconnect() {} }; }
        createScriptProcessor() { return { onaudioprocess: null, connect() {}, disconnect() {} }; }
        close() { return Promise.resolve(); }
      },
    });
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      configurable: true,
      value: (cb: () => void) => { rafCalls++; rafQueue.push(cb); return rafCalls; },
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      configurable: true,
      value: () => {},
    });
    try {
      let created: FakeSocket | null = null;
      let playCalls = 0;
      const output = {
        interrupt() {},
        playPcm16Base64: async () => { playCalls++; },
      } as unknown as SharedAudioOutput;
      let stopOnNextZero = false;
      const session = new RealtimeVoiceSession(
        {
          onLevel(level) {
            if (stopOnNextZero && level === 0) {
              stopOnNextZero = false;
              session.stopCapture();
            }
          },
          onStatus(status) {
            if (status === "speaking") session.close();
          },
        },
        output,
        () => {
          created = new FakeSocket();
          queueMicrotask(() => created?.openNow());
          return created;
        },
      );
      await session.connect("ephemeral-test");
      await session.startCapture();
      session.setMuted(true);
      const countBeforeTick = rafCalls;
      stopOnNextZero = true;
      const tick = rafQueue.shift()!;
      tick();
      assert.equal(session.isCapturing, false);
      assert.equal(rafCalls, countBeforeTick); // no zombie RAF scheduled after stopCapture()

      // Audio delta whose onStatus("speaking") closes the session must not start playback.
      created!.emitMessage({ type: "response.output_audio.delta", delta: "AAAA" });
      assert.equal(session.isOpen, false);
      assert.equal(playCalls, 0);
    } finally {
      if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
      else delete (globalThis as Record<string, unknown>).navigator;
      if (prevAudio) Object.defineProperty(globalThis, "AudioContext", prevAudio);
      else delete (globalThis as Record<string, unknown>).AudioContext;
      if (prevRaf) Object.defineProperty(globalThis, "requestAnimationFrame", prevRaf);
      else delete (globalThis as Record<string, unknown>).requestAnimationFrame;
      if (prevCancelRaf) Object.defineProperty(globalThis, "cancelAnimationFrame", prevCancelRaf);
      else delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
    }
  });

  it("response.cancelled and response.canceled interrupt playback and exit speaking status", async () => {
    let created: FakeSocket | null = null;
    let interruptCalls = 0;
    const statuses: string[] = [];
    const output = {
      interrupt() { interruptCalls++; },
      playPcm16Base64: async () => {},
    } as unknown as SharedAudioOutput;

    const session = new RealtimeVoiceSession(
      { onStatus: (s) => statuses.push(s) },
      output,
      () => {
        created = new FakeSocket();
        queueMicrotask(() => created?.openNow());
        return created;
      },
    );

    await session.connect("ephemeral-test");
    created!.emitMessage({ type: "response.output_audio.delta", delta: "AAAA" });
    assert.equal(statuses.at(-1), "speaking");

    created!.emitMessage({ type: "response.cancelled" });
    assert.equal(interruptCalls, 1);
    assert.equal(statuses.at(-1), "idle");

    created!.emitMessage({ type: "response.output_audio.delta", delta: "AAAA" });
    assert.equal(statuses.at(-1), "speaking");

    created!.emitMessage({ type: "response.canceled" });
    assert.equal(interruptCalls, 2);
    assert.equal(statuses.at(-1), "idle");
    session.close();
  });

  it("failed handshake transitions status to closed and detaches all socket listeners", async () => {
    let created: FakeSocket | null = null;
    const statuses: string[] = [];
    const session = new RealtimeVoiceSession(
      { onStatus: (s) => statuses.push(s) },
      new SharedAudioOutput(),
      () => {
        created = new FakeSocket();
        queueMicrotask(() => {
          for (const fn of [...(created?.listeners.get("error") ?? [])]) fn(new Event("error"));
        });
        return created;
      },
    );

    await assert.rejects(() => session.connect("ephemeral-test"), /connection failed/i);
    assert.equal(statuses.at(-1), "closed");
    assert.equal(created!.listeners.size, 0);
  });

  it("close() detaches message and close listeners from the underlying socket", async () => {
    let created: FakeSocket | null = null;
    const session = new RealtimeVoiceSession(
      {},
      new SharedAudioOutput(),
      () => {
        created = new FakeSocket();
        queueMicrotask(() => created?.openNow());
        return created;
      },
    );

    await session.connect("ephemeral-test");
    assert.ok((created!.listeners.get("message")?.length ?? 0) > 0);
    assert.ok((created!.listeners.get("close")?.length ?? 0) > 0);

    session.close();
    assert.equal(created!.listeners.size, 0);
  });

  it("startCapture() resumes a suspended AudioContext before pumping mic frames", async () => {
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const prevAudio = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
    const prevRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
    const prevCancelRaf = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");

    let resumeCalls = 0;
    const fakeTrack = { stop() {} };
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => ({ getTracks: () => [fakeTrack] }),
        },
      },
    });
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      value: class SuspendedAudioContext {
        state = "suspended";
        destination = {};
        resume() {
          resumeCalls += 1;
          this.state = "running";
          return Promise.resolve();
        }
        createMediaStreamSource() {
          return { connect() {}, disconnect() {} };
        }
        createAnalyser() {
          return { fftSize: 2048, getByteTimeDomainData() {}, disconnect() {} };
        }
        createScriptProcessor() {
          return { onaudioprocess: null, connect() {}, disconnect() {} };
        }
        close() {
          return Promise.resolve();
        }
      },
    });
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 1 });
    Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: () => {} });

    try {
      const session = new RealtimeVoiceSession(
        {},
        new SharedAudioOutput(),
        () => {
          const ws = new FakeSocket();
          queueMicrotask(() => ws.openNow());
          return ws;
        },
      );
      await session.connect("ephemeral-test");
      await session.startCapture();
      assert.equal(resumeCalls, 1);
      session.close();
    } finally {
      if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
      else delete (globalThis as Record<string, unknown>).navigator;
      if (prevAudio) Object.defineProperty(globalThis, "AudioContext", prevAudio);
      else delete (globalThis as Record<string, unknown>).AudioContext;
      if (prevRaf) Object.defineProperty(globalThis, "requestAnimationFrame", prevRaf);
      else delete (globalThis as Record<string, unknown>).requestAnimationFrame;
      if (prevCancelRaf) Object.defineProperty(globalThis, "cancelAnimationFrame", prevCancelRaf);
      else delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
    }
  });

  it("stopCapture() tears down nodes, tracks, and AudioContext before firing onLevel(0) so re-entrant startCapture() is not clobbered", async () => {
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const prevAudio = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
    const prevRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
    const prevCancelRaf = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");

    const tracks: Array<{ stopped: boolean; stop: () => void }> = [];
    const contexts: Array<{ closed: boolean; close: () => Promise<void> }> = [];
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => {
            const track = {
              stopped: false,
              stop() { this.stopped = true; },
            };
            tracks.push(track);
            return { getTracks: () => [track] };
          },
        },
      },
    });
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      value: class TrackingAudioContext {
        state = "running";
        destination = {};
        closed = false;
        constructor() { contexts.push(this); }
        createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
        createAnalyser() { return { fftSize: 2048, getByteTimeDomainData() {}, disconnect() {} }; }
        createScriptProcessor() { return { onaudioprocess: null, connect() {}, disconnect() {} }; }
        close() {
          this.closed = true;
          this.state = "closed";
          return Promise.resolve();
        }
      },
    });
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 1 });
    Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: () => {} });

    try {
      let restarted: Promise<void> | null = null;
      let sawOldReleasedInOnLevel = false;
      const session = new RealtimeVoiceSession(
        {
          onLevel: (lvl) => {
            if (lvl === 0 && !restarted && tracks.length === 1) {
              sawOldReleasedInOnLevel = tracks[0]!.stopped && contexts[0]!.closed;
              restarted = session.startCapture();
            }
          },
        },
        new SharedAudioOutput(),
        () => {
          const ws = new FakeSocket();
          queueMicrotask(() => ws.openNow());
          return ws;
        },
      );
      await session.connect("ephemeral-test");
      await session.startCapture();
      assert.equal(tracks.length, 1);

      session.stopCapture();
      assert.equal(sawOldReleasedInOnLevel, true);
      assert.ok(restarted);
      await restarted;
      assert.equal(tracks.length, 2);
      assert.equal(session.isCapturing, true);
      assert.equal(tracks[0]!.stopped, true);
      assert.equal(contexts[0]!.closed, true);
      assert.equal(tracks[1]!.stopped, false);
      assert.equal(contexts[1]!.closed, false);

      session.close();
    } finally {
      if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
      else delete (globalThis as Record<string, unknown>).navigator;
      if (prevAudio) Object.defineProperty(globalThis, "AudioContext", prevAudio);
      else delete (globalThis as Record<string, unknown>).AudioContext;
      if (prevRaf) Object.defineProperty(globalThis, "requestAnimationFrame", prevRaf);
      else delete (globalThis as Record<string, unknown>).requestAnimationFrame;
      if (prevCancelRaf) Object.defineProperty(globalThis, "cancelAnimationFrame", prevCancelRaf);
      else delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
    }
  });

  it("connect() cleans up handshake timer, partial listeners, and status when addEventListener throws", async () => {
    const statuses: string[] = [];
    let closedCount = 0;
    let removedCount = 0;
    const throwingWs = {
      readyState: 0,
      send() {},
      close() { closedCount++; },
      addEventListener(type: string) {
        if (type === "message") throw new Error("listener boom");
      },
      removeEventListener() { removedCount++; },
    };
    const session = new RealtimeVoiceSession(
      { onStatus: (s) => statuses.push(s) },
      new SharedAudioOutput(),
      () => throwingWs,
    );
    await assert.rejects(() => session.connect("ephemeral-test"), /listener boom/);
    assert.equal(session.isOpen, false);
    assert.equal(closedCount, 1);
    assert.ok(removedCount > 0);
    assert.deepEqual(statuses, ["connecting", "closed"]);
  });

  it("startCapture() isolates synchronous audioCtx.resume() throws and onMessage isolates sync output throws", async () => {
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const prevAudio = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
    const prevRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
    const prevCancelRaf = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");

    const fakeTrack = { stop() {} };
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => ({ getTracks: () => [fakeTrack] }),
        },
      },
    });
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      value: class SyncThrowResumeAudioContext {
        state = "suspended";
        destination = {};
        resume() {
          throw new Error("sync resume boom");
        }
        createMediaStreamSource() {
          return { connect() {}, disconnect() {} };
        }
        createAnalyser() {
          return { fftSize: 2048, getByteTimeDomainData() {}, disconnect() {} };
        }
        createScriptProcessor() {
          return { onaudioprocess: null, connect() {}, disconnect() {} };
        }
        close() {
          return Promise.resolve();
        }
      },
    });
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 1 });
    Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: () => {} });

    try {
      const statuses: string[] = [];
      const throwingOutput = {
        playPcm16Base64() {
          throw new Error("sync output boom");
        },
        interrupt() {},
      } as unknown as SharedAudioOutput;

      let wsRef: FakeSocket | null = null;
      const session = new RealtimeVoiceSession(
        { onStatus: (s) => statuses.push(s) },
        throwingOutput,
        () => {
          const ws = new FakeSocket();
          wsRef = ws;
          queueMicrotask(() => ws.openNow());
          return ws;
        },
      );
      await session.connect("ephemeral-test");
      await session.startCapture();
      assert.equal(session.isCapturing, true);

      // Synchronous throw from output.playPcm16Base64 must not crash onMessage.
      assert.doesNotThrow(() => {
        wsRef!.emitMessage({ type: "response.output_audio.delta", delta: "AAAA" });
      });
      assert.ok(statuses.includes("speaking"));

      session.close();
    } finally {
      if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
      else delete (globalThis as Record<string, unknown>).navigator;
      if (prevAudio) Object.defineProperty(globalThis, "AudioContext", prevAudio);
      else delete (globalThis as Record<string, unknown>).AudioContext;
      if (prevRaf) Object.defineProperty(globalThis, "requestAnimationFrame", prevRaf);
      else delete (globalThis as Record<string, unknown>).requestAnimationFrame;
      if (prevCancelRaf) Object.defineProperty(globalThis, "cancelAnimationFrame", prevCancelRaf);
      else delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
    }
  });

  it("connect() aborts before socketFactory if onStatus('connecting') closes session, and rejects invalid sockets (cycle 695)", async () => {
    let factoryCalls = 0;
    const statuses: string[] = [];
    const session = new RealtimeVoiceSession(
      {
        onStatus: (s) => {
          statuses.push(s);
          if (s === "connecting") session.close();
        },
      },
      new SharedAudioOutput(),
      () => {
        factoryCalls++;
        return new FakeSocket();
      },
    );
    await assert.rejects(() => session.connect("ephemeral-test"), /closed/i);
    assert.equal(factoryCalls, 0);
    assert.equal(session.isOpen, false);

    // Invalid socket returned by factory rejects cleanly without throwing TypeError
    const badStatuses: string[] = [];
    const badSession = new RealtimeVoiceSession(
      { onStatus: (s) => badStatuses.push(s) },
      new SharedAudioOutput(),
      (() => null) as unknown as RealtimeSocketFactory,
      {
        get voice(): string {
          throw new Error("hostile voice getter");
        },
      },
    );
    await assert.rejects(() => badSession.connect("ephemeral-test"), /invalid socket/i);
    assert.equal(badSession.isOpen, false);
    assert.equal(badStatuses[badStatuses.length - 1], "closed");
  });

  it("connect() tolerates throwing removeEventListener in cleanupHandshake and does not overwrite 'closed' after re-entrant close in callbacks (cycle 695)", async () => {
    const statuses: string[] = [];
    let wsRef: FakeSocket | null = null;
    const session = new RealtimeVoiceSession(
      {
        onStatus: (s) => statuses.push(s),
        onSpeechStarted: () => session.close(),
      },
      new SharedAudioOutput(),
      () => {
        const ws = new FakeSocket();
        ws.removeEventListener = () => {
          throw new Error("removeEventListener boom");
        };
        wsRef = ws;
        queueMicrotask(() => ws.openNow());
        return ws;
      },
    );
    await session.connect("ephemeral-test");
    assert.equal(session.isOpen, true);

    // Re-entrant close inside onSpeechStarted must not emit "listening" after "closed"
    wsRef!.emitMessage({ type: "input_audio_buffer.speech_started" });
    assert.equal(session.isOpen, false);
    assert.equal(statuses[statuses.length - 1], "closed");

    // Re-entrant close inside onTranscript must not emit "processing" after "closed"
    const statuses2: string[] = [];
    let wsRef2: FakeSocket | null = null;
    const session2 = new RealtimeVoiceSession(
      {
        onStatus: (s) => statuses2.push(s),
        onTranscript: () => session2.close(),
      },
      new SharedAudioOutput(),
      () => {
        const ws = new FakeSocket();
        wsRef2 = ws;
        queueMicrotask(() => ws.openNow());
        return ws;
      },
    );
    await session2.connect("ephemeral-test");
    wsRef2!.emitMessage({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "hello",
    });
    assert.equal(session2.isOpen, false);
    assert.equal(statuses2[statuses2.length - 1], "closed");
  });

  it("startCapture() cleans up media & AudioContext even when processor.onaudioprocess setter throws in catch, and skips RAF if onStatus closes session (cycle 695)", async () => {
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const prevAudio = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
    const prevRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
    const prevCancelRaf = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");
    let trackStopped = false;
    let ctxClosed = false;
    let rafCalls = 0;

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => ({
            getTracks: () => [{ stop: () => { trackStopped = true; } }],
          }),
        },
      },
    });
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      configurable: true,
      value: () => ++rafCalls,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      configurable: true,
      value: () => {},
    });

    // Case 1: connect() throws after processor created, and processor.onaudioprocess = null throws
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      value: class {
        state = "running";
        destination = {};
        createMediaStreamSource() {
          return { connect() {}, disconnect() {} };
        }
        createAnalyser() {
          return { fftSize: 2048, disconnect() {}, getByteTimeDomainData() {} };
        }
        createScriptProcessor() {
          return {
            set onaudioprocess(v: unknown) {
              if (v === null) throw new Error("hostile onaudioprocess setter");
            },
            connect() {
              throw new Error("processor connect boom");
            },
            disconnect() {},
          };
        }
        close() {
          ctxClosed = true;
          return Promise.resolve();
        }
      },
    });

    try {
      const session = new RealtimeVoiceSession(
        {},
        new SharedAudioOutput(),
        () => {
          const ws = new FakeSocket();
          queueMicrotask(() => ws.openNow());
          return ws;
        },
      );
      await session.connect("ephemeral-test");
      await assert.rejects(() => session.startCapture(), /processor connect boom/);
      assert.equal(trackStopped, true, "mic track must be stopped even if onaudioprocess setter throws");
      assert.equal(ctxClosed, true, "AudioContext must be closed even if onaudioprocess setter throws");
      session.close();

      // Case 2: onStatus('listening') during startCapture calls stopCapture -> no RAF scheduled
      Object.defineProperty(globalThis, "AudioContext", {
        configurable: true,
        value: class {
          state = "running";
          destination = {};
          createMediaStreamSource() {
            return { connect() {}, disconnect() {} };
          }
          createAnalyser() {
            return { fftSize: 2048, disconnect() {}, getByteTimeDomainData() {} };
          }
          createScriptProcessor() {
            return { onaudioprocess: null, connect() {}, disconnect() {} };
          }
          close() {
            return Promise.resolve();
          }
        },
      });
      let listeningCount = 0;
      const session2 = new RealtimeVoiceSession(
        {
          onStatus: (s) => {
            if (s === "listening") {
              listeningCount++;
              if (listeningCount === 2) session2.stopCapture();
            }
          },
        },
        new SharedAudioOutput(),
        () => {
          const ws = new FakeSocket();
          queueMicrotask(() => ws.openNow());
          return ws;
        },
      );
      await session2.connect("ephemeral-test");
      await session2.startCapture();
      assert.equal(rafCalls, 0, "must not schedule RAF if onStatus('listening') stopped capture");
      session2.close();
    } finally {
      if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
      else delete (globalThis as Record<string, unknown>).navigator;
      if (prevAudio) Object.defineProperty(globalThis, "AudioContext", prevAudio);
      else delete (globalThis as Record<string, unknown>).AudioContext;
      if (prevRaf) Object.defineProperty(globalThis, "requestAnimationFrame", prevRaf);
      else delete (globalThis as Record<string, unknown>).requestAnimationFrame;
      if (prevCancelRaf) Object.defineProperty(globalThis, "cancelAnimationFrame", prevCancelRaf);
      else delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
    }
  });

  it("drops oversized WS JSON frames, hostile event.data getters, and caps transcript/partial/error lengths (cycle 749)", async () => {
    let ws!: FakeSocket;
    const errors: string[] = [];
    const partials: string[] = [];
    const transcripts: string[] = [];
    const session = new RealtimeVoiceSession(
      {
        onError: (m) => errors.push(m),
        onPartialTranscript: (t) => partials.push(t),
        onTranscript: (t) => transcripts.push(t),
      },
      new SharedAudioOutput(),
      () => {
        ws = new FakeSocket();
        queueMicrotask(() => ws.openNow());
        return ws;
      },
    );
    await session.connect("ephemeral-test");

    // Hostile event.data getter must not throw
    const hostileEvent = {};
    Object.defineProperty(hostileEvent, "data", {
      get() {
        throw new Error("hostile data getter");
      },
    });
    for (const listener of ws.listeners.get("message") ?? []) {
      listener(hostileEvent as MessageEvent);
    }

    // Oversized raw frame (> MAX_REALTIME_MESSAGE_CHARS) must be dropped before JSON.parse
    const hugeFrame = JSON.stringify({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "x".repeat(MAX_REALTIME_MESSAGE_CHARS + 100),
    });
    ws.emitRaw(hugeFrame);
    assert.equal(transcripts.length, 0, "oversized frame must be dropped");

    // Long transcript / partial / error within frame limit are bounded to MAX_REALTIME_TEXT_CHARS
    const longText = "a".repeat(MAX_REALTIME_TEXT_CHARS + 500);
    ws.emitMessage({ type: "error", error: { message: longText } });
    ws.emitMessage({ type: "conversation.item.input_audio_transcription.delta", delta: longText });
    ws.emitMessage({ type: "conversation.item.input_audio_transcription.completed", transcript: longText });
    assert.equal(errors.length, 1);
    assert.equal(errors[0]!.length, MAX_REALTIME_TEXT_CHARS);
    assert.equal(partials.length, 2);
    assert.equal(partials[0]!.length, MAX_REALTIME_TEXT_CHARS);
    assert.equal(transcripts.length, 1);
    assert.equal(transcripts[0]!.length, MAX_REALTIME_TEXT_CHARS);

    session.close();
  });

  it("drops oversized capture PCM frames in onaudioprocess (cycle 749)", async () => {
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const prevAudio = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
    const prevRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
    const prevCancelRaf = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");

    let audioCb: ((ev: { inputBuffer: { getChannelData: (ch: number) => Float32Array } }) => void) | null = null;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
        },
      },
    });
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      value: class {
        state = "running";
        destination = {};
        createMediaStreamSource() {
          return { connect() {}, disconnect() {} };
        }
        createAnalyser() {
          return { fftSize: 2048, disconnect() {}, getByteTimeDomainData() {} };
        }
        createScriptProcessor() {
          return {
            set onaudioprocess(fn: typeof audioCb) {
              audioCb = fn;
            },
            connect() {},
            disconnect() {},
          };
        }
        close() {
          return Promise.resolve();
        }
      },
    });
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 0 });
    Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: () => {} });

    try {
      let ws!: FakeSocket;
      const session = new RealtimeVoiceSession(
        {},
        new SharedAudioOutput(),
        () => {
          ws = new FakeSocket();
          queueMicrotask(() => ws.openNow());
          return ws;
        },
      );
      await session.connect("ephemeral-test");
      await session.startCapture();
      const before = ws.sent.length;
      audioCb!({ inputBuffer: { getChannelData: () => new Float32Array(MAX_CAPTURE_PCM_SAMPLES + 1) } });
      assert.equal(ws.sent.length, before, "oversized capture buffer must be dropped");
      audioCb!({ inputBuffer: { getChannelData: () => new Float32Array(128) } });
      assert.equal(ws.sent.length, before + 1, "normal capture buffer must still append");
      session.close();
    } finally {
      if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
      else delete (globalThis as Record<string, unknown>).navigator;
      if (prevAudio) Object.defineProperty(globalThis, "AudioContext", prevAudio);
      else delete (globalThis as Record<string, unknown>).AudioContext;
      if (prevRaf) Object.defineProperty(globalThis, "requestAnimationFrame", prevRaf);
      else delete (globalThis as Record<string, unknown>).requestAnimationFrame;
      if (prevCancelRaf) Object.defineProperty(globalThis, "cancelAnimationFrame", prevCancelRaf);
      else delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
    }
  });

  it("close() preserves a re-entrant connect() started inside stopCapture() callbacks and guards stale onMessage playback (cycle 749)", async () => {
    const sockets: FakeSocket[] = [];
    const statuses: string[] = [];
    let reconnected = false;
    let playCalls = 0;
    const output = new SharedAudioOutput();
    output.playPcm16Base64 = () => {
      playCalls++;
      return Promise.resolve();
    };

    const session = new RealtimeVoiceSession(
      {
        onStatus: (s) => {
          statuses.push(s);
          if (s === "idle" && !reconnected) {
            reconnected = true;
            void session.connect("ephemeral-second");
          }
          if (s === "speaking" && sockets.length === 2) {
            // Re-entrantly reconnect during audio delta on socket 2
            void session.connect("ephemeral-third");
          }
        },
      },
      output,
      () => {
        const ws = new FakeSocket();
        sockets.push(ws);
        queueMicrotask(() => ws.openNow());
        return ws;
      },
    );

    await session.connect("ephemeral-first");
    session.close();
    // Allow microtask for second socket open
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sockets.length, 2, "re-entrant connect() from close() -> stopCapture() must create socket 2");
    assert.equal(session.isOpen, true, "close() must not clobber re-entrantly connected session");
    assert.ok(
      sockets[0]!.sent.some((line) => line.includes("response.cancel")),
      "close() must still send response.cancel on the old socket before closing it",
    );
    assert.notEqual(statuses[statuses.length - 1], "closed", "stale close() must not emit closed over new session");

    // Now emit audio delta on socket 2 where onStatus('speaking') re-entrantly starts socket 3
    sockets[1]!.emitMessage({ type: "response.output_audio.delta", delta: "AAAA" });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sockets.length, 3);
    assert.equal(playCalls, 0, "stale audio delta must not play after re-entrant reconnect in onStatus('speaking')");

    session.close();
  });
  it("rejects array handlers/output/options and array error objects, bounds pre-trim scans, strict setMuted (cycle 770)", async () => {
    // Array-as-handlers with attached props must be ignored (no throw, no calls).
    const arrHandlers = Object.assign([], { onError: () => { throw new Error("must not be called"); } });
    let ws!: FakeSocket;
    const s1 = new RealtimeVoiceSession(
      arrHandlers as never,
      [] as never,
      () => { ws = new FakeSocket(); queueMicrotask(() => ws.openNow()); return ws; },
      Object.assign([], { voice: "evil" }) as never,
    );
    await s1.connect("ephemeral-test");
    ws.emitMessage({ type: "error", error: { message: "x" } });
    s1.close();

    const errors: string[] = [];
    const partials: string[] = [];
    const transcripts: string[] = [];
    const session = new RealtimeVoiceSession(
      { onError: (m) => errors.push(m), onPartialTranscript: (p) => partials.push(p), onTranscript: (x) => transcripts.push(x) },
      new SharedAudioOutput(),
      () => { ws = new FakeSocket(); queueMicrotask(() => ws.openNow()); return ws; },
    );
    // Oversized secret is treated as missing.
    await assert.rejects(session.connect(" ".repeat(MAX_EPHEMERAL_SECRET_CHARS + 1) + "tok"), /Missing ephemeral voice secret/);
    await session.connect("  ephemeral-test  ");

    // Array error object falls back to the generic message.
    ws.emitMessage({ type: "error", error: Object.assign(["a"], { message: "array-msg" }) });
    assert.deepEqual(errors, ["Voice realtime error."]);

    // Leading whitespace far past the text cap yields an empty (dropped) partial/transcript.
    const padded = " ".repeat(MAX_REALTIME_TEXT_CHARS * 4 + 10) + "hello";
    ws.emitMessage({ type: "conversation.item.input_audio_transcription.delta", delta: padded });
    ws.emitMessage({ type: "conversation.item.input_audio_transcription.completed", transcript: padded });
    assert.equal(partials.length, 0);
    assert.equal(transcripts.length, 0);
    // Normal whitespace is still trimmed.
    ws.emitMessage({ type: "conversation.item.input_audio_transcription.completed", transcript: "  hi there  " });
    assert.deepEqual(transcripts, ["hi there"]);

    // speakText bounds its scan and keeps the 500-char cap.
    ws.sent.length = 0;
    session.speakText("  " + "b".repeat(MAX_SPEAK_TEXT_CHARS + 50));
    const create = ws.sent.map((l) => JSON.parse(l)).find((m) => m.type === "conversation.item.create");
    assert.equal(create.item.content[0].text.length, MAX_SPEAK_TEXT_CHARS);

    // setMuted is strict boolean.
    session.setMuted("false" as never);
    assert.equal(session.isMuted, false);
    session.setMuted(true);
    assert.equal(session.isMuted, true);
    session.close();
  });
});
