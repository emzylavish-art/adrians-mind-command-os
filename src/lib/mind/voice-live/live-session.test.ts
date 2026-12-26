import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  LiveVoiceSession,
  MAX_LIVE_ERROR_SCAN_LEN,
  MAX_LIVE_TEXT_SCAN_LEN,
  MAX_LIVE_WS_TOKEN_SCAN_LEN,
} from "./live-session.ts";
import { SharedAudioOutput } from "../voice/audio-output.ts";
import {
  acquireLiveVoiceOccupancy,
  getLiveVoiceOccupancyOwner,
  isLiveVoiceOccupied,
  LIVE_VOICE_BUSY_MESSAGE,
  releaseLiveVoiceOccupancy,
  setLiveVoiceOccupied,
} from "./occupancy.ts";
import { REALTIME_ENDPOINT } from "../voice/realtime-session.ts";

class FakeSocket {
  readyState = 0;
  sent: string[] = [];
  listeners = new Map<string, Array<(event: MessageEvent | Event) => void>>();
  addEventListener(type: string, listener: (event: MessageEvent | Event) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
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
  errorNow() {
    for (const listener of this.listeners.get("error") ?? []) listener(new Event("error"));
  }
  emitMessage(payload: unknown) {
    const event = { data: JSON.stringify(payload) } as MessageEvent;
    for (const listener of this.listeners.get("message") ?? []) listener(event);
  }
}

const okProbe = async () => ({ ok: true as const });

describe("LiveVoiceSession", () => {
  it("single-flight refuses overlapping start", async () => {
    setLiveVoiceOccupied(false);
    let mintCount = 0;
    let created: FakeSocket | undefined;
    const session = new LiveVoiceSession(
      {},
      {
        mintSecret: async () => {
          mintCount += 1;
          await new Promise((r) => setTimeout(r, 50));
          return { ok: true, value: "tok", expiresAt: Date.now() + 60_000 };
        },
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        probeMic: okProbe,
        skipMic: true,
        socketFactory: () => {
          created = new FakeSocket();
          queueMicrotask(() => created?.openNow());
          return created;
        },
      },
    );
    const a = session.start();
    const b = session.start();
    await Promise.allSettled([a, b]);
    assert.equal(mintCount, 1);
    session.end();
    setLiveVoiceOccupied(false);
  });

  it("barge-in mid-delta sends response.cancel", async () => {
    setLiveVoiceOccupied(false);
    const output = new SharedAudioOutput();
    let created: FakeSocket | undefined;
    const phases: string[] = [];
    let now = 10_000;
    const session = new LiveVoiceSession(
      { onState: (s) => phases.push(s.phase) },
      {
        mintSecret: async () => ({ ok: true, value: "ephemeral", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        output,
        probeMic: okProbe,
        skipMic: true,
        now: () => now,
        socketFactory: (url, protocols) => {
          assert.equal(url, REALTIME_ENDPOINT);
          assert.deepEqual(protocols, ["xai-client-secret.ephemeral"]);
          created = new FakeSocket();
          queueMicrotask(() => created?.openNow());
          return created;
        },
      },
    );
    await session.start();
    assert.ok(created);
    // Avoid SharedAudioOutput (no AudioContext in node): mark assistant playing via delta then jump past echo guard.
    const silent = Buffer.alloc(320).toString("base64");
    created!.emitMessage({ type: "response.output_audio.delta", delta: silent });
    now += 1000; // past BARGE_IN_ECHO_GUARD_MS
    created!.emitMessage({ type: "input_audio_buffer.speech_started" });
    assert.ok(created!.sent.some((line) => line.includes("response.cancel")));
    assert.ok(phases.includes("interrupted") || phases.includes("user_speaking") || phases.includes("assistant_speaking"));
    session.end();
    setLiveVoiceOccupied(false);
  });

  it("refuses start when overlay mic is open", async () => {
    setLiveVoiceOccupied(false);
    const errors: string[] = [];
    const session = new LiveVoiceSession(
      { onError: (m) => errors.push(m) },
      {
        mintSecret: async () => ({ ok: true, value: "x", expiresAt: 0 }),
        isOverlayMicOpen: () => true,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        probeMic: okProbe,
        skipMic: true,
      },
    );
    await session.start();
    assert.ok(errors.some((e) => /overlay mic/i.test(e)));
    assert.equal(isLiveVoiceOccupied(), false);
  });

  it("reconnect gives up after max attempts", async () => {
    setLiveVoiceOccupied(false);
    const errors: string[] = [];
    let created: FakeSocket | undefined;
    const session = new LiveVoiceSession(
      { onError: (e) => errors.push(e) },
      {
        mintSecret: async () => ({ ok: true, value: "ephemeral", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        probeMic: okProbe,
        skipMic: true,
        socketFactory: () => {
          created = new FakeSocket();
          queueMicrotask(() => created?.openNow());
          return created!;
        },
      },
    );
    await session.start();
    assert.ok(created);
    (session as unknown as { reconnectAttempt: number }).reconnectAttempt = 3;
    (session as unknown as { intentionalClose: boolean }).intentionalClose = false;
    created!.close();
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(errors.some((e) => /reconnect/i.test(e)));
    session.end();
    setLiveVoiceOccupied(false);
  });

  it("End mid-connect aborts pending mint and returns to off", async () => {
    setLiveVoiceOccupied(false);
    const phases: string[] = [];
    let mintStarted = false;
    let mintAborted = false;
    const session = new LiveVoiceSession(
      { onState: (s) => phases.push(`${s.phase}`) },
      {
        mintSecret: async (signal) => {
          mintStarted = true;
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => resolve(), 5_000);
            signal?.addEventListener(
              "abort",
              () => {
                mintAborted = true;
                clearTimeout(timer);
                reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
              },
              { once: true },
            );
          });
          return { ok: true, value: "late", expiresAt: Date.now() + 60_000 };
        },
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        probeMic: okProbe,
        skipMic: true,
        socketFactory: () => new FakeSocket(),
      },
    );
    const startP = session.start();
    for (let i = 0; i < 50 && !mintStarted; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(session.state.phase, "connecting");
    session.end("canceled");
    assert.equal(session.state.phase, "off");
    await Promise.allSettled([startP]);
    assert.equal(mintAborted, true);
    assert.equal(session.state.phase, "off");
    assert.ok(phases.includes("connecting"));
    assert.equal(phases.at(-1), "off");
    setLiveVoiceOccupied(false);
  });

  it("timeout-to-error when mic probe throws ConnectTimeoutError", async () => {
    setLiveVoiceOccupied(false);
    const { ConnectTimeoutError } = await import("./connect-timeout.ts");
    const errors: string[] = [];
    const session = new LiveVoiceSession(
      { onError: (m) => errors.push(m) },
      {
        mintSecret: async () => ({ ok: true, value: "ephemeral", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        probeMic: async () => {
          throw new ConnectTimeoutError(
            "mic",
            "Microphone did not respond in time. Check permissions or connect a mic, then try again.",
          );
        },
        skipMic: true,
      },
    );
    await session.start();
    assert.ok(errors.some((e) => /Microphone did not respond/i.test(e)));
    await new Promise((r) => setTimeout(r, 80)); // fail() settles error → off
    assert.equal(session.state.phase, "off");
    setLiveVoiceOccupied(false);
  });

  it("pressMic while connecting cancels instead of stacking starts", async () => {
    setLiveVoiceOccupied(false);
    let mintCount = 0;
    const session = new LiveVoiceSession(
      {},
      {
        mintSecret: async (signal) => {
          mintCount += 1;
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, 2_000);
            signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(t);
                reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
              },
              { once: true },
            );
          });
          return { ok: true, value: "x", expiresAt: Date.now() + 60_000 };
        },
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        probeMic: okProbe,
        skipMic: true,
        socketFactory: () => new FakeSocket(),
      },
    );
    const p = session.pressMic();
    for (let i = 0; i < 50 && session.state.phase !== "connecting"; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(session.state.phase, "connecting");
    // Wait until mint begins (connecting is set before mint).
    for (let i = 0; i < 50 && mintCount < 1; i++) await new Promise((r) => setTimeout(r, 10));
    await session.pressMic(); // cancel
    await Promise.allSettled([p]);
    assert.equal(session.state.phase, "off");
    assert.ok(mintCount <= 1);
    setLiveVoiceOccupied(false);
  });

  it("accepts user transcript and ignores empty/garbage via dedupe path", async () => {
    setLiveVoiceOccupied(false);
    const users: string[] = [];
    let created: FakeSocket | undefined;
    const session = new LiveVoiceSession(
      { onUserTranscript: (t) => users.push(t) },
      {
        mintSecret: async () => ({ ok: true, value: "ephemeral", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        probeMic: okProbe,
        skipMic: true,
        socketFactory: () => {
          created = new FakeSocket();
          queueMicrotask(() => created?.openNow());
          return created!;
        },
      },
    );
    await session.start();
    created!.emitMessage({ type: "conversation.item.input_audio_transcription.completed", transcript: "   " });
    created!.emitMessage({ type: "conversation.item.input_audio_transcription.completed", transcript: "hello live" });
    created!.emitMessage({ type: "conversation.item.input_audio_transcription.completed", transcript: "hello live" });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(users, ["hello live"]);
    session.end();
    setLiveVoiceOccupied(false);
  });

  it("attachImageContext reports captionSent accurately when closed vs open", async () => {
    setLiveVoiceOccupied(false);
    let created: FakeSocket | null = null;
    const session = new LiveVoiceSession(
      {},
      {
        mintSecret: async () => ({ ok: true, value: "ephemeral", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        probeMic: okProbe,
        skipMic: true,
        socketFactory: () => {
          created = new FakeSocket();
          queueMicrotask(() => created?.openNow());
          return created!;
        },
      },
    );

    const closedRes = session.attachImageContext("abc", "Before open");
    assert.equal(closedRes.native, false);
    assert.equal(closedRes.captionSent, false);

    await session.start();
    assert.ok(created);

    const noCaptionRes = session.attachImageContext("abc");
    assert.equal(noCaptionRes.native, false);
    assert.equal(noCaptionRes.captionSent, false);
    assert.equal(
      created!.sent.filter((s) => s.includes("conversation.item.create")).length,
      0,
    );

    const openRes = session.attachImageContext("abc", "Whiteboard");
    assert.equal(openRes.native, false);
    assert.equal(openRes.captionSent, true);
    assert.equal(
      created!.sent.filter((s) => s.includes("(Attached image) Whiteboard")).length,
      1,
    );

    session.end();
    setLiveVoiceOccupied(false);
  });

  it("passes AbortSignal to probeMic and aborts it immediately when end() cancels start", async () => {
    setLiveVoiceOccupied(false);
    let capturedSignal: AbortSignal | undefined;
    let resolveProbe!: (v: { ok: true }) => void;
    const phases: string[] = [];

    const session = new LiveVoiceSession(
      { onState: (s) => phases.push(s.phase) },
      {
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: (opts) => {
          capturedSignal = opts?.signal;
          return new Promise((resolve) => {
            resolveProbe = resolve;
          });
        },
        socketFactory: () => new FakeSocket(),
      },
    );

    const startPromise = session.start();
    assert.ok(capturedSignal, "expected probeMic to receive AbortSignal");
    assert.equal(capturedSignal!.aborted, false);

    session.end("Live voice start canceled.");
    assert.equal(capturedSignal!.aborted, true);

    resolveProbe({ ok: true });
    await startPromise;
    assert.equal(phases.at(-1), "off");
    setLiveVoiceOccupied(false);
  });

  it("uses owner-scoped occupancy so a second session cannot clobber an active owner", async () => {
    setLiveVoiceOccupied(false);
    assert.equal(acquireLiveVoiceOccupancy("external-owner"), true);
    const notices: string[] = [];
    let minted = false;

    const session = new LiveVoiceSession(
      { onNotice: (m) => notices.push(m) },
      {
        mintSecret: async () => {
          minted = true;
          return { ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 };
        },
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: async () => ({ ok: true }),
        socketFactory: () => new FakeSocket(),
      },
    );

    await session.start();
    assert.equal(minted, false);
    assert.ok(notices.includes(LIVE_VOICE_BUSY_MESSAGE));
    assert.equal(isLiveVoiceOccupied(), true);
    assert.equal(getLiveVoiceOccupancyOwner(), "external-owner");

    // Ending the rejected session must not clear the external owner's occupancy.
    session.end();
    assert.equal(isLiveVoiceOccupied(), true);
    assert.equal(getLiveVoiceOccupancyOwner(), "external-owner");

    assert.equal(releaseLiveVoiceOccupancy("external-owner"), true);
    assert.equal(isLiveVoiceOccupied(), false);
  });

  it("ignores stale socket events, non-object JSON frames, non-string transcript fields, and clears pendingAssistantText on end()", async () => {
    setLiveVoiceOccupied(false);
    const sockets: FakeSocket[] = [];
    const assistantTranscripts: string[] = [];
    const errors: string[] = [];

    const session = new LiveVoiceSession(
      {
        onAssistantTranscript: (t) => assistantTranscripts.push(t),
        onError: (m) => errors.push(m),
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: async () => ({ ok: true }),
        socketFactory: () => {
          const s = new FakeSocket();
          sockets.push(s);
          queueMicrotask(() => s.openNow());
          return s;
        },
      },
    );

    await session.start();
    const firstWs = sockets[0]!;
    // Non-object JSON and non-string fields must not crash onMessage.
    firstWs.emitMessage(null);
    firstWs.emitMessage([]);
    firstWs.emitMessage({ type: "conversation.item.input_audio_transcription.completed", transcript: 12345 });
    firstWs.emitMessage({ type: "response.output_audio_transcript.delta", delta: { bad: true } });
    firstWs.emitMessage({ type: "response.output_audio_transcript.delta", delta: "stale-partial" });

    // Ending clears pendingAssistantText so it never leaks into the next session.
    session.end();
    await session.start();
    const secondWs = sockets[1]!;

    // Late message and close on the stale firstWs must be ignored and must not disturb secondWs.
    firstWs.emitMessage({ type: "error", error: { message: "stale-error" } });
    firstWs.close();
    assert.equal(session.isActive, true);
    assert.deepEqual(errors, []);

    secondWs.emitMessage({ type: "response.output_audio_transcript.done", transcript: "" });
    assert.deepEqual(assistantTranscripts, []);

    session.end();
    setLiveVoiceOccupied(false);
  });

  it("handles response.cancelled without leaking pendingAssistantText and guards ws.send() throws", async () => {
    setLiveVoiceOccupied(false);
    const sockets: FakeSocket[] = [];
    const assistantTranscripts: string[] = [];
    const phases: string[] = [];

    const session = new LiveVoiceSession(
      {
        onState: (st) => phases.push(st.phase),
        onAssistantTranscript: (t) => assistantTranscripts.push(t),
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: async () => ({ ok: true }),
        socketFactory: () => {
          const s = new FakeSocket();
          sockets.push(s);
          queueMicrotask(() => s.openNow());
          return s;
        },
      },
    );

    await session.start();
    const ws = sockets[0]!;
    ws.emitMessage({ type: "response.output_audio.delta", delta: "AAAA" });
    ws.emitMessage({ type: "response.output_audio_transcript.delta", delta: "partial cancelled text" });
    assert.equal(phases.at(-1), "assistant_speaking");

    // response.cancelled resets playback/phase and drops cancelled partial transcript.
    ws.emitMessage({ type: "response.cancelled" });
    assert.equal(phases.at(-1), "listening");
    assert.deepEqual(assistantTranscripts, []);

    // Next turn must not inherit cancelled text.
    ws.emitMessage({ type: "response.done" });
    assert.deepEqual(assistantTranscripts, []);

    // Synchronous ws.send() throw must not crash sendText / bargeIn.
    ws.send = () => {
      throw new Error("socket closed mid-send");
    };
    assert.doesNotThrow(() => session.sendText("hi"));

    session.end();
    setLiveVoiceOccupied(false);
  });

  it("ignores inbound messages arriving while socket readyState is CLOSING or CLOSED", async () => {
    setLiveVoiceOccupied(false);
    const sockets: FakeSocket[] = [];
    const phases: string[] = [];
    const assistantTranscripts: string[] = [];
    const session = new LiveVoiceSession(
      {
        onState: (st) => phases.push(st.phase),
        onAssistantTranscript: (t) => assistantTranscripts.push(t),
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: async () => ({ ok: true }),
        socketFactory: () => {
          const s = new FakeSocket();
          sockets.push(s);
          queueMicrotask(() => s.openNow());
          return s;
        },
      },
    );

    await session.start();
    const ws = sockets[0]!;
    assert.equal(phases.at(-1), "listening");

    ws.readyState = 2; // CLOSING
    ws.emitMessage({ type: "response.output_audio.delta", delta: "AAAA" });
    ws.emitMessage({ type: "response.output_audio_transcript.delta", delta: "late text" });
    ws.emitMessage({ type: "response.done" });
    assert.equal(phases.at(-1), "listening");
    assert.deepEqual(assistantTranscripts, []);

    session.end();
    setLiveVoiceOccupied(false);
  });

  it("disposes owned default speaker on end() without disposing an externally-injected speaker", async () => {
    setLiveVoiceOccupied(false);

    // Externally injected speaker: end() must interrupt it, never dispose it.
    let externalDisposes = 0;
    let externalInterrupts = 0;
    const externalSpeaker = {
      isPlaying: false,
      isMuted: false,
      volumeLevel: 1,
      setMuted() {},
      toggleMute() { return false; },
      setVolume(v: number) { return v; },
      async playPcm16Base64() {},
      interrupt() { externalInterrupts += 1; },
      dispose() { externalDisposes += 1; },
    };

    const sharedSession = new LiveVoiceSession(
      {},
      {
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: async () => ({ ok: true }),
        speaker: externalSpeaker as never,
        socketFactory: () => {
          const s = new FakeSocket();
          queueMicrotask(() => s.openNow());
          return s;
        },
      },
    );

    await sharedSession.start();
    sharedSession.end();
    assert.equal(externalDisposes, 0, "LiveVoiceSession must not dispose an externally-owned speaker");
    assert.ok(externalInterrupts >= 1, "LiveVoiceSession.end() must still interrupt the shared speaker");

    // Owned default speaker: end() must still dispose it.
    const ownedSession = new LiveVoiceSession(
      {},
      {
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: async () => ({ ok: true }),
        socketFactory: () => {
          const s = new FakeSocket();
          queueMicrotask(() => s.openNow());
          return s;
        },
      },
    );
    let ownedDisposes = 0;
    const origDispose = ownedSession.speaker.dispose.bind(ownedSession.speaker);
    ownedSession.speaker.dispose = () => {
      ownedDisposes += 1;
      origDispose();
    };
    await ownedSession.start();
    ownedSession.end();
    assert.equal(ownedDisposes, 1, "LiveVoiceSession.end() must dispose its owned default speaker");
    setLiveVoiceOccupied(false);
  });

  it("isolates pre-open error+close and close-without-error from onSocketClose/reconnecting", async () => {
    setLiveVoiceOccupied(false);
    const phases1: string[] = [];
    const errors1: string[] = [];
    const notices1: string[] = [];
    let closedCount1 = 0;
    const s1 = new LiveVoiceSession(
      {
        onState: (st) => phases1.push(st.phase),
        onError: (e) => errors1.push(e),
        onNotice: (n) => notices1.push(n),
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: okProbe,
        socketFactory: () => {
          const ws = new FakeSocket();
          const origClose = ws.close.bind(ws);
          ws.close = () => {
            closedCount1 += 1;
            origClose();
          };
          queueMicrotask(() => {
            ws.errorNow();
            ws.close();
          });
          return ws;
        },
      },
    );

    await s1.start();
    assert.ok(errors1.length >= 1, "expected pre-open error callback");
    assert.ok(!phases1.includes("reconnecting"), `must not enter reconnecting on pre-open error+close: ${phases1.join(",")}`);
    assert.ok(!notices1.some((n) => n.includes("Reconnecting")), "must not schedule reconnect notice on pre-open failure");
    assert.ok(closedCount1 >= 1, "fail() must close/detach the failed socket");
    s1.end();

    // Pre-open close without an error event must reject immediately instead of timing out or reconnecting.
    const phases2: string[] = [];
    const errors2: string[] = [];
    const s2 = new LiveVoiceSession(
      {
        onState: (st) => phases2.push(st.phase),
        onError: (e) => errors2.push(e),
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: okProbe,
        socketFactory: () => {
          const ws = new FakeSocket();
          queueMicrotask(() => ws.close());
          return ws;
        },
      },
    );

    await s2.start();
    assert.ok(errors2.length >= 1, "expected error callback on pre-open close");
    assert.ok(!phases2.includes("reconnecting"), `must not enter reconnecting on pre-open close: ${phases2.join(",")}`);
    s2.end();
    setLiveVoiceOccupied(false);
  });

  it("handles WebSocket close during in-flight mic.start() without transitioning to listening", async () => {
    setLiveVoiceOccupied(false);
    const phases: string[] = [];
    const origNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    let wsRef: FakeSocket | undefined;
    let resolveMic: ((s: unknown) => void) | undefined;
    let trackStopped = 0;

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: () =>
            new Promise((resolve) => {
              resolveMic = resolve;
              queueMicrotask(() => wsRef?.close());
            }),
        },
      },
    });

    const session = new LiveVoiceSession(
      { onState: (st) => phases.push(st.phase) },
      {
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        skipMic: false,
        probeMic: okProbe,
        socketFactory: () => {
          wsRef = new FakeSocket();
          queueMicrotask(() => wsRef?.openNow());
          return wsRef;
        },
      },
    );

    try {
      await session.start();
      assert.ok(phases.includes("reconnecting"), `expected reconnecting after mid-mic close, got: ${phases.join(",")}`);
      assert.ok(!phases.includes("listening"), `must not transition to listening on a dead socket: ${phases.join(",")}`);
      // Even if getUserMedia resolves late, session must stay out of listening.
      resolveMic?.({
        getTracks: () => [{ stop: () => { trackStopped += 1; } }],
      });
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(!phases.includes("listening"));
    } finally {
      session.end();
      if (origNav) Object.defineProperty(globalThis, "navigator", origNav);
      else delete (globalThis as Record<string, unknown>).navigator;
      setLiveVoiceOccupied(false);
    }
    void trackStopped;
  });

  it("preserves user speaking phase when response.cancelled arrives during active barge-in", async () => {
    setLiveVoiceOccupied(false);
    let created: FakeSocket | undefined;
    const phases: string[] = [];
    let now = 20_000;

    const session = new LiveVoiceSession(
      { onState: (st) => phases.push(st.phase) },
      {
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "direct",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: okProbe,
        now: () => now,
        socketFactory: () => {
          created = new FakeSocket();
          queueMicrotask(() => created?.openNow());
          return created;
        },
      },
    );

    await session.start();
    created!.emitMessage({ type: "response.output_audio.delta", delta: Buffer.alloc(320).toString("base64") });
    now += 1000; // past BARGE_IN_ECHO_GUARD_MS
    created!.emitMessage({ type: "input_audio_buffer.speech_started" });
    assert.equal(phases.at(-1), "interrupted");

    // Server ack for cancelled response must NOT clobber interrupted -> listening.
    created!.emitMessage({ type: "response.cancelled" });
    assert.equal(phases.at(-1), "interrupted");

    // Subsequent speech_stopped must still transition into thinking.
    created!.emitMessage({ type: "input_audio_buffer.speech_stopped" });
    assert.equal(phases.at(-1), "thinking");

    session.end();
    setLiveVoiceOccupied(false);
  });

  it("drops stale orchestrator runConductor completions superseded by a newer transcript", async () => {
    setLiveVoiceOccupied(false);
    let created: FakeSocket | undefined;
    const assistantTranscripts: string[] = [];
    const resolvers: Array<(v: { ok: true; text: string }) => void> = [];
    let now = 30_000;

    const session = new LiveVoiceSession(
      { onAssistantTranscript: (t) => assistantTranscripts.push(t) },
      {
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "orchestrator",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: okProbe,
        now: () => now,
        runConductor: () =>
          new Promise((resolve) => {
            resolvers.push(resolve);
          }),
        socketFactory: () => {
          created = new FakeSocket();
          queueMicrotask(() => created?.openNow());
          return created;
        },
      },
    );

    await session.start();
    created!.emitMessage({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "first question",
    });
    now += 5000;
    created!.emitMessage({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "second question",
    });
    assert.equal(resolvers.length, 2);

    // Resolve the newer call second, older call first — older must be dropped.
    resolvers[0]!({ ok: true, text: "stale first answer" });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(assistantTranscripts, []);

    resolvers[1]!({ ok: true, text: "fresh second answer" });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(assistantTranscripts, ["fresh second answer"]);
    const forceMsgs = created!.sent.filter((line) => line.includes("force_message"));
    assert.equal(forceMsgs.length, 1);
    assert.ok(forceMsgs[0]!.includes("fresh second answer"));

    session.end();
    setLiveVoiceOccupied(false);
  });

  it("drops stale in-flight audio deltas and transcripts after barge-in until response.cancelled/done or response.created (cycle 619)", async () => {
    setLiveVoiceOccupied(false);
    let created: FakeSocket | undefined;
    const phases: string[] = [];
    const assistantTranscripts: string[] = [];
    let now = 40_000;

    const session = new LiveVoiceSession(
      {
        onState: (s) => phases.push(s.phase),
        onAssistantTranscript: (t) => assistantTranscripts.push(t),
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "realtime",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: okProbe,
        now: () => now,
        socketFactory: () => {
          created = new FakeSocket();
          queueMicrotask(() => created?.openNow());
          return created;
        },
      },
    );

    await session.start();
    const audioB64 = Buffer.alloc(320).toString("base64");
    created!.emitMessage({ type: "response.output_audio.delta", delta: audioB64 });
    assert.equal(phases.at(-1), "assistant_speaking");

    // Trigger barge-in past echo guard.
    now += 1000;
    created!.emitMessage({ type: "input_audio_buffer.speech_started" });
    assert.equal(phases.at(-1), "interrupted");
    assert.ok(created!.sent.some((line) => line.includes("response.cancel")));

    // Stale in-flight audio delta + transcript from the cancelled response must be dropped.
    created!.emitMessage({ type: "response.output_audio.delta", delta: audioB64 });
    created!.emitMessage({ type: "response.output_audio_transcript.delta", delta: "stale cancelled words" });
    created!.emitMessage({ type: "response.output_audio_transcript.done", transcript: "stale cancelled words" });
    assert.equal(phases.at(-1), "interrupted");
    assert.deepEqual(assistantTranscripts, []);

    // Even if response.done races with response.cancel, stale leftover is suppressed and user phase is preserved.
    created!.emitMessage({ type: "response.done" });
    assert.equal(phases.at(-1), "interrupted");
    assert.deepEqual(assistantTranscripts, []);

    // Next response plays and emits transcript normally.
    created!.emitMessage({ type: "response.created" });
    created!.emitMessage({ type: "response.output_audio.delta", delta: audioB64 });
    created!.emitMessage({ type: "response.output_audio_transcript.done", transcript: "fresh reply" });
    assert.equal(phases.at(-1), "assistant_speaking");
    assert.deepEqual(assistantTranscripts, ["fresh reply"]);

    session.end();
    setLiveVoiceOccupied(false);
  });

  it("syncs phase between muted and listening on setMuted/toggleMute after response.done (cycle 659)", async () => {
    setLiveVoiceOccupied(false);
    let created: FakeSocket | undefined;
    const states: Array<{ phase: string; uiAttr: string; label: string; muted: boolean }> = [];

    const session = new LiveVoiceSession(
      {
        onState: (s) => states.push({ phase: s.phase, uiAttr: s.uiAttr, label: s.label, muted: s.muted }),
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "realtime",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: okProbe,
        socketFactory: () => {
          created = new FakeSocket();
          queueMicrotask(() => created?.openNow());
          return created;
        },
      },
    );

    await session.start();
    assert.equal(session.state.phase, "listening");

    session.setMuted(true);
    assert.equal(session.state.phase, "muted");
    assert.equal(session.state.uiAttr, "muted");
    assert.equal(session.state.label, "Muted");

    // Server emits response.done while muted; phase stays muted.
    created!.emitMessage({ type: "response.done" });
    assert.equal(session.state.phase, "muted");

    // Unmuting must return phase/uiAttr/label to listening (never stuck at muted).
    session.toggleMute();
    assert.equal(session.state.muted, false);
    assert.equal(session.state.phase, "listening");
    assert.equal(session.state.uiAttr, "listening");
    assert.equal(session.state.label, "Listening");

    session.end();
    setLiveVoiceOccupied(false);
  });

  it("retries transient reconnect failures across backoff attempts and ignores duplicate close events (cycle 659)", async () => {
    setLiveVoiceOccupied(false);
    const notices: string[] = [];
    const errors: string[] = [];
    let mintCalls = 0;
    let firstSocket: FakeSocket | undefined;

    const session = new LiveVoiceSession(
      {
        onNotice: (n) => notices.push(n),
        onError: (e) => errors.push(e),
      },
      {
        mintSecret: async () => {
          mintCalls += 1;
          if (mintCalls === 2) {
            return { ok: false, error: "transient network outage" };
          }
          return { ok: true, value: `ek_test_${mintCalls}`, expiresAt: Date.now() + 60_000 };
        },
        isOverlayMicOpen: () => false,
        getMode: () => "realtime",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: okProbe,
        socketFactory: () => {
          const s = new FakeSocket();
          if (!firstSocket) firstSocket = s;
          queueMicrotask(() => s.openNow());
          return s;
        },
      },
    );

    await session.start();
    assert.equal(session.state.phase, "listening");
    assert.equal(mintCalls, 1);

    // Trigger unexpected close twice on the same socket; duplicate close must not double-increment reconnectAttempt.
    firstSocket!.close();
    firstSocket!.close();
    assert.equal(session.state.phase, "reconnecting");
    assert.equal(notices.filter((n) => n.includes("Reconnecting (1/3)")).length, 1);

    // Drive reconnectNow directly (attempt 1 fails mintSecret -> must schedule attempt 2 instead of failing fatally).
    await (session as unknown as { reconnectNow: () => Promise<void> }).reconnectNow();
    assert.equal(mintCalls, 2);
    assert.equal(errors.length, 0, "transient reconnect failure before max attempts must not fail fatally");
    assert.equal(session.state.phase, "reconnecting");
    assert.ok(notices.some((n) => n.includes("Reconnecting (2/3)")));

    // Attempt 2 succeeds and restores listening.
    await (session as unknown as { reconnectNow: () => Promise<void> }).reconnectNow();
    assert.equal(mintCalls, 3);
    assert.equal(session.state.phase, "listening");

    session.end();
    setLiveVoiceOccupied(false);
  });

  it("rejects malformed ephemeral secrets and recovers cleanly from orchestrator conductor throws (cycle 659)", async () => {
    setLiveVoiceOccupied(false);
    const errors: string[] = [];
    let factoryCalls = 0;

    const badSecretSession = new LiveVoiceSession(
      { onError: (e) => errors.push(e) },
      {
        mintSecret: async () => ({ ok: true, value: "bad token,with spaces", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        skipMic: true,
        probeMic: okProbe,
        socketFactory: () => {
          factoryCalls += 1;
          return new FakeSocket();
        },
      },
    );

    await badSecretSession.start();
    assert.equal(factoryCalls, 0, "socketFactory must not be called with malformed WS subprotocol token");
    assert.ok(errors.some((e) => /malformed|empty/i.test(e)));
    badSecretSession.end();
    setLiveVoiceOccupied(false);

    // Orchestrator conductor rejection must not leave session stuck in thinking or cause unhandled rejection.
    const notices: string[] = [];
    let created: FakeSocket | undefined;
    const orchSession = new LiveVoiceSession(
      { onNotice: (n) => notices.push(n) },
      {
        mintSecret: async () => ({ ok: true, value: "ek_orch", expiresAt: Date.now() + 60_000 }),
        isOverlayMicOpen: () => false,
        getMode: () => "orchestrator",
        getVoiceId: () => "eve",
        skipMic: true,
        probeMic: okProbe,
        runConductor: async () => {
          throw new Error("ollama socket reset");
        },
        socketFactory: () => {
          created = new FakeSocket();
          queueMicrotask(() => created?.openNow());
          return created;
        },
      },
    );

    await orchSession.start();
    created!.emitMessage({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "turn on the desk lamp",
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(orchSession.state.phase, "listening");
    assert.ok(notices.length >= 1, "expected notice on conductor rejection");

    // Non-string runtime inputs to sendText / speakForce must be safely ignored.
    assert.equal(orchSession.sendText(null as unknown as string), false);
    assert.doesNotThrow(() => orchSession.speakForce(undefined as unknown as string));

    // speakForce must clear prior barge-in dropCancelledResponseOutput so forced audio plays.
    (orchSession as unknown as { dropCancelledResponseOutput: boolean }).dropCancelledResponseOutput = true;
    orchSession.speakForce("Desk lamp toggled.");
    assert.equal((orchSession as unknown as { dropCancelledResponseOutput: boolean }).dropCancelledResponseOutput, false);
    assert.equal(orchSession.state.phase, "assistant_speaking");

    orchSession.end();
    setLiveVoiceOccupied(false);
  });

  it("handles null handlers/deps, throwing getMode, and resets level on mute (cycle 675)", async () => {
    setLiveVoiceOccupied(false);

    // Null handlers & throwing getMode must not throw during construction, state reads, or end().
    const throwingModeSession = new LiveVoiceSession(
      null as unknown as Parameters<typeof LiveVoiceSession>[0],
      {
        mintSecret: async () => ({ ok: true, value: "ek_test_675", expiresAt: Date.now() + 60_000 }),
        getMode: () => {
          throw new Error("mode store broken");
        },
        probeMic: okProbe,
        skipMic: true,
        socketFactory: () => {
          const ws = new FakeSocket();
          queueMicrotask(() => ws.openNow());
          return ws;
        },
      },
    );

    assert.equal(throwingModeSession.state.phase, "off");
    await throwingModeSession.start();
    assert.equal(throwingModeSession.state.phase, "listening");
    (throwingModeSession as unknown as { level: number }).level = 0.75;
    assert.equal(throwingModeSession.state.level, 0.75);
    throwingModeSession.setMuted(true);
    assert.equal(throwingModeSession.state.level, 0, "expected level reset to 0 when muted");
    assert.equal(throwingModeSession.state.phase, "muted");
    throwingModeSession.end();

    // Null deps must also construct cleanly and end() without throwing.
    const nullDepsSession = new LiveVoiceSession(
      null as unknown as Parameters<typeof LiveVoiceSession>[0],
      null as unknown as Parameters<typeof LiveVoiceSession>[1],
    );
    assert.equal(nullDepsSession.state.phase, "off");
    assert.doesNotThrow(() => nullDepsSession.end());
    setLiveVoiceOccupied(false);
  });

  it("guards re-entrant end(), throwing/non-finite now(), sync playback throws, and orchestrator stale audio (cycle 689)", async () => {
    setLiveVoiceOccupied(false);

    // 1. Re-entrant end() inside onUserTranscript (sendText & inbound transcript) must not resurrect phase or occupancy.
    let ws1: FakeSocket | undefined;
    const s1 = new LiveVoiceSession(
      {
        onUserTranscript: () => {
          s1.end();
        },
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_689_1", expiresAt: Date.now() + 60_000 }),
        probeMic: okProbe,
        skipMic: true,
        socketFactory: () => {
          ws1 = new FakeSocket();
          queueMicrotask(() => ws1?.openNow());
          return ws1;
        },
      },
    );
    await s1.start();
    assert.equal(s1.sendText("stop right now"), true);
    assert.equal(s1.state.phase, "off", "sendText must not resurrect phase after re-entrant end()");
    assert.equal(isLiveVoiceOccupied(), false, "occupancy must remain released after re-entrant end()");

    // Re-entrant end() during audio delta onState must not invoke playback.playDeltaBase64 after teardown.
    let ws2: FakeSocket | undefined;
    let playCalls = 0;
    const s2 = new LiveVoiceSession(
      {
        onState: (st) => {
          if (st.phase === "assistant_speaking") s2.end();
        },
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_689_2", expiresAt: Date.now() + 60_000 }),
        probeMic: okProbe,
        skipMic: true,
        socketFactory: () => {
          ws2 = new FakeSocket();
          queueMicrotask(() => ws2?.openNow());
          return ws2;
        },
      },
    );
    await s2.start();
    const origPb2 = (s2 as unknown as { playback: { interrupt: () => void; isPlaying: boolean; speaker: { dispose: () => void } } }).playback;
    (s2 as unknown as { playback: unknown }).playback = {
      ...origPb2,
      playDeltaBase64: () => {
        playCalls += 1;
        return Promise.resolve();
      },
    };
    ws2!.emitMessage({ type: "response.output_audio.delta", delta: "AAAA" });
    assert.equal(s2.state.phase, "off");
    assert.equal(playCalls, 0, "playback must not run after re-entrant end() in onState");

    // 2. Throwing and non-finite deps.now() + synchronous throw from playback.playDeltaBase64 must not crash onMessage.
    let ws3: FakeSocket | undefined;
    let nowCalls = 0;
    const s3 = new LiveVoiceSession(
      {},
      {
        mintSecret: async () => ({ ok: true, value: "ek_689_3", expiresAt: Date.now() + 60_000 }),
        probeMic: okProbe,
        skipMic: true,
        now: () => {
          nowCalls += 1;
          if (nowCalls === 1) throw new Error("clock broken");
          return Number.NaN;
        },
        socketFactory: () => {
          ws3 = new FakeSocket();
          queueMicrotask(() => ws3?.openNow());
          return ws3;
        },
      },
    );
    await s3.start();
    const origPb3 = (s3 as unknown as { playback: { interrupt: () => void; isPlaying: boolean; speaker: { dispose: () => void } } }).playback;
    (s3 as unknown as { playback: unknown }).playback = {
      ...origPb3,
      playDeltaBase64: () => {
        throw new Error("sync audio decode error");
      },
    };
    assert.doesNotThrow(() => {
      ws3!.emitMessage({ type: "response.output_audio.delta", delta: "AAAA" });
    });
    const startedAt = (s3 as unknown as { speakingStartedAtMs: number | null }).speakingStartedAtMs;
    assert.ok(typeof startedAt === "number" && Number.isFinite(startedAt), "speakingStartedAtMs must fall back to finite Date.now()");
    (s3 as unknown as { speakingStartedAtMs: number }).speakingStartedAtMs = startedAt - 500;
    assert.doesNotThrow(() => {
      ws3!.emitMessage({ type: "input_audio_buffer.speech_started" });
    });
    assert.equal(s3.state.phase, "interrupted");
    s3.end();

    // 3. Re-entrant end() during onSocketClose onNotice must not schedule a zombie reconnectTimer.
    let ws4: FakeSocket | undefined;
    const s4 = new LiveVoiceSession(
      {
        onNotice: () => s4.end(),
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_689_4", expiresAt: Date.now() + 60_000 }),
        probeMic: okProbe,
        skipMic: true,
        socketFactory: () => {
          ws4 = new FakeSocket();
          queueMicrotask(() => ws4?.openNow());
          return ws4;
        },
      },
    );
    await s4.start();
    ws4!.close();
    assert.equal(s4.state.phase, "off");
    assert.equal((s4 as unknown as { reconnectTimer: unknown }).reconnectTimer, null, "reconnectTimer must not be scheduled after re-entrant end()");

    // 4. Orchestrator mode must drop stale native realtime audio deltas arriving while Ollama is running.
    let ws5: FakeSocket | undefined;
    let resolveConductor!: (v: { ok: true; text: string }) => void;
    let orchPlayCalls = 0;
    const s5 = new LiveVoiceSession(
      {},
      {
        mintSecret: async () => ({ ok: true, value: "ek_689_5", expiresAt: Date.now() + 60_000 }),
        getMode: () => "orchestrator",
        probeMic: okProbe,
        skipMic: true,
        runConductor: () => new Promise((r) => { resolveConductor = r; }),
        socketFactory: () => {
          ws5 = new FakeSocket();
          queueMicrotask(() => ws5?.openNow());
          return ws5;
        },
      },
    );
    await s5.start();
    const origPb5 = (s5 as unknown as { playback: { interrupt: () => void; isPlaying: boolean; speaker: { dispose: () => void } } }).playback;
    (s5 as unknown as { playback: unknown }).playback = {
      ...origPb5,
      playDeltaBase64: () => {
        orchPlayCalls += 1;
        return Promise.resolve();
      },
    };
    ws5!.emitMessage({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "check lights",
    });
    // Native realtime audio delta arriving while Ollama is thinking must be dropped.
    ws5!.emitMessage({ type: "response.output_audio.delta", delta: "AAAA" });
    assert.equal(orchPlayCalls, 0, "stale native realtime audio must be dropped while orchestrator runs");
    resolveConductor({ ok: true, text: "Lights are on." });
    await new Promise((r) => setTimeout(r, 15));
    // After speakForce(), forced audio deltas must play.
    ws5!.emitMessage({ type: "response.output_audio.delta", delta: "BBBB" });
    assert.equal(orchPlayCalls, 1, "forced orchestrator audio must play after speakForce()");
    s5.end();
    setLiveVoiceOccupied(false);
  });

  it("hardens hostile/flipping deps, throwing handlers, hostile playback, bounded payloads, and frozen snapshots (cycle 711)", async () => {
    setLiveVoiceOccupied(false);

    // 1. Frozen state + attachImageContext snapshots and isolated throwing consumer handlers.
    let ws1: FakeSocket | undefined;
    let stateCalls = 0;
    const hostileHandlers = {
      get onState() {
        stateCalls += 1;
        if (stateCalls === 2) throw new Error("hostile onState getter");
        return () => {
          throw new Error("consumer onState exploded");
        };
      },
      onUserTranscript: () => {
        throw new Error("consumer onUserTranscript exploded");
      },
      onAssistantTranscript: () => {
        throw new Error("consumer onAssistantTranscript exploded");
      },
      onError: () => {
        throw new Error("consumer onError exploded");
      },
      onNotice: () => {
        throw new Error("consumer onNotice exploded");
      },
    };

    let modeReads = 0;
    let voiceReads = 0;
    let playCalls = 0;
    const hostilePlayback = {
      get isPlaying(): boolean {
        throw new Error("hostile isPlaying");
      },
      get interrupt() {
        return () => {
          throw new Error("hostile interrupt");
        };
      },
      playDeltaBase64: () => {
        playCalls += 1;
        return Promise.resolve();
      },
      speaker: {
        dispose: () => {
          throw new Error("hostile dispose");
        },
      },
    };

    const deps1 = {
      mintSecret: async () => ({ ok: true as const, value: "ek_711_ok", expiresAt: Date.now() + 60_000 }),
      probeMic: okProbe,
      skipMic: true,
      playback: hostilePlayback as unknown as import("./playback.ts").LivePlayback,
      get isOverlayMicOpen() {
        return () => {
          throw new Error("hostile overlay check");
        };
      },
      get getMode() {
        modeReads += 1;
        if (modeReads % 2 === 0) throw new Error("flipping getMode");
        return () => "direct" as const;
      },
      get getVoiceId() {
        voiceReads += 1;
        if (voiceReads > 1) throw new Error("flipping getVoiceId");
        return () => {
          throw new Error("throwing getVoiceId");
        };
      },
      socketFactory: () => {
        ws1 = new FakeSocket();
        queueMicrotask(() => ws1?.openNow());
        return ws1;
      },
    };

    const s1 = new LiveVoiceSession(hostileHandlers, deps1);
    const snapBefore = s1.state;
    assert.equal(Object.isFrozen(snapBefore), true, "session.state must return a frozen snapshot");
    const imgNoCaption = s1.attachImageContext("AAAA", 123 as unknown as string);
    assert.equal(Object.isFrozen(imgNoCaption), true, "attachImageContext must return a frozen snapshot");
    assert.equal(imgNoCaption.captionSent, false);

    await s1.start();
    assert.equal(s1.state.phase, "listening");

    // Oversized inbound JSON (> 1.5 MB) and oversized audio delta must be dropped safely.
    assert.doesNotThrow(() => {
      ws1!.emitMessage({ type: "response.output_audio.delta", delta: "A".repeat(1_400_000) });
      ws1!.listeners.get("message")?.forEach((fn) => fn({ data: "X".repeat(1_600_000) } as MessageEvent));
    });
    assert.equal(playCalls, 0, "oversized audio delta / JSON must be dropped");

    // Hostile event.data getter must not crash onMessage.
    assert.doesNotThrow(() => {
      const hostileEvent = {
        get data() {
          throw new Error("hostile event.data");
        },
      };
      ws1!.listeners.get("message")?.forEach((fn) => fn(hostileEvent as unknown as MessageEvent));
    });

    // Valid audio delta + transcript + error with throwing handlers must not break state.
    assert.doesNotThrow(() => {
      ws1!.emitMessage({ type: "response.output_audio.delta", delta: "AAAA" });
      ws1!.emitMessage({ type: "response.output_audio_transcript.done", transcript: "Hello" });
      ws1!.emitMessage({ type: "error", error: { message: "E".repeat(2000) } });
      s1.sendText("hi");
      s1.end("done");
    });
    assert.equal(s1.state.phase, "off");

    // 2. Oversized ephemeral token (> 4096 chars) is rejected cleanly.
    const errors2: string[] = [];
    const s2 = new LiveVoiceSession(
      { onError: (m) => errors2.push(m) },
      {
        mintSecret: async () => ({ ok: true, value: "t".repeat(5000), expiresAt: Date.now() + 60_000 }),
        probeMic: okProbe,
        skipMic: true,
        socketFactory: () => {
          throw new Error("should not open socket for oversized token");
        },
      },
    );
    await s2.start();
    assert.ok(errors2.some((e) => e.includes("malformed")));
    s2.end();
    setLiveVoiceOccupied(false);
  });

  it("guards re-entrant speech_started/audio/response.done/sendText/orchestrator callbacks and bounds transcript.done (cycle 746)", async () => {
    setLiveVoiceOccupied(false);

    // 1. Re-entrant end() inside bargeIn onState("interrupted") must NOT be resurrected to user_speaking.
    let ws1: FakeSocket | undefined;
    let s1!: LiveVoiceSession;
    let now1 = 5000;
    const phases1: string[] = [];
    s1 = new LiveVoiceSession(
      {
        onState: (st) => {
          phases1.push(st.phase);
          if (st.phase === "interrupted") s1.end();
        },
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_746_1", expiresAt: Date.now() + 60_000 }),
        probeMic: okProbe,
        skipMic: true,
        now: () => now1,
        socketFactory: () => {
          ws1 = new FakeSocket();
          queueMicrotask(() => ws1?.openNow());
          return ws1;
        },
      },
    );
    await s1.start();
    ws1!.emitMessage({ type: "response.output_audio.delta", delta: "AAAA" });
    assert.equal(s1.state.phase, "assistant_speaking");
    now1 += 1000;
    ws1!.emitMessage({ type: "input_audio_buffer.speech_started" });
    assert.equal(s1.state.phase, "off", "re-entrant end() during barge-in must stay off");
    assert.equal(phases1.at(-1), "off");
    setLiveVoiceOccupied(false);

    // 2. Re-entrant sendText() inside audio delta onState("assistant_speaking") must skip playing the stale delta.
    let ws2: FakeSocket | undefined;
    let s2!: LiveVoiceSession;
    let playCount2 = 0;
    let sentDuringAudio = false;
    s2 = new LiveVoiceSession(
      {
        onState: (st) => {
          if (st.phase === "assistant_speaking" && !sentDuringAudio) {
            sentDuringAudio = true;
            s2.sendText("new typed turn");
          }
        },
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_746_2", expiresAt: Date.now() + 60_000 }),
        probeMic: okProbe,
        skipMic: true,
        playback: {
          isPlaying: false,
          interrupt() {},
          reset() {},
          playDeltaBase64: async () => {
            playCount2 += 1;
          },
          speaker: { dispose() {} },
        } as unknown as import("./playback.ts").LivePlayback,
        socketFactory: () => {
          ws2 = new FakeSocket();
          queueMicrotask(() => ws2?.openNow());
          return ws2;
        },
      },
    );
    await s2.start();
    ws2!.emitMessage({ type: "response.output_audio.delta", delta: "STALE" });
    assert.equal(playCount2, 0, "stale audio delta must not play after re-entrant sendText()");
    assert.equal(s2.state.phase, "thinking");
    s2.end();
    setLiveVoiceOccupied(false);

    // 3. Re-entrant speakForce() inside response.done onAssistantTranscript must NOT be clobbered back to listening,
    //    and oversized response.output_audio_transcript.done is capped at 65_536 chars.
    let ws3: FakeSocket | undefined;
    let s3!: LiveVoiceSession;
    const transcripts3: string[] = [];
    let forcedOnce = false;
    s3 = new LiveVoiceSession(
      {
        onAssistantTranscript: (t) => {
          transcripts3.push(t);
          if (t === "leftover text" && !forcedOnce) {
            forcedOnce = true;
            s3.speakForce("follow-up");
          }
        },
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_746_3", expiresAt: Date.now() + 60_000 }),
        probeMic: okProbe,
        skipMic: true,
        socketFactory: () => {
          ws3 = new FakeSocket();
          queueMicrotask(() => ws3?.openNow());
          return ws3;
        },
      },
    );
    await s3.start();
    ws3!.emitMessage({ type: "response.output_audio_transcript.done", transcript: "Z".repeat(80_000) });
    assert.equal(transcripts3[0].length, 65_536, "transcript.done must be bounded to MAX_PENDING_ASSISTANT_TEXT_CHARS");

    ws3!.emitMessage({ type: "response.output_audio_transcript.delta", delta: "leftover text" });
    ws3!.emitMessage({ type: "response.done" });
    assert.equal(s3.state.phase, "assistant_speaking", "re-entrant speakForce() in response.done must not be clobbered to listening");
    s3.end();
    setLiveVoiceOccupied(false);

    // 4. Orchestrator mode: re-entrant end() during setPhase("thinking") must not invoke runConductor;
    //    and sendText() must invalidate an in-flight runConductor so its late reply does not speakForce().
    let ws4: FakeSocket | undefined;
    let s4!: LiveVoiceSession;
    let conductorCalls4 = 0;
    s4 = new LiveVoiceSession(
      {
        onState: (st) => {
          if (st.phase === "thinking") s4.end();
        },
      },
      {
        mintSecret: async () => ({ ok: true, value: "ek_746_4", expiresAt: Date.now() + 60_000 }),
        probeMic: okProbe,
        skipMic: true,
        getMode: () => "orchestrator",
        runConductor: async () => {
          conductorCalls4 += 1;
          return { ok: true, text: "should not run" };
        },
        socketFactory: () => {
          ws4 = new FakeSocket();
          queueMicrotask(() => ws4?.openNow());
          return ws4;
        },
      },
    );
    await s4.start();
    ws4!.emitMessage({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "abort before ollama",
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(conductorCalls4, 0, "re-entrant end() during thinking must skip runConductor");
    setLiveVoiceOccupied(false);

    let ws5: FakeSocket | undefined;
    let resolveConduct!: (v: { ok: true; text: string }) => void;
    const transcripts5: string[] = [];
    const s5 = new LiveVoiceSession(
      { onAssistantTranscript: (t) => transcripts5.push(t) },
      {
        mintSecret: async () => ({ ok: true, value: "ek_746_5", expiresAt: Date.now() + 60_000 }),
        probeMic: okProbe,
        skipMic: true,
        getMode: () => "orchestrator",
        runConductor: () =>
          new Promise((res) => {
            resolveConduct = res;
          }),
        socketFactory: () => {
          ws5 = new FakeSocket();
          queueMicrotask(() => ws5?.openNow());
          return ws5;
        },
      },
    );
    await s5.start();
    ws5!.emitMessage({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "first spoken turn",
    });
    await new Promise((r) => setTimeout(r, 5));
    // User types a new turn while Ollama is still running -> bumps conductorSeq
    assert.equal(s5.sendText("override typed turn"), true);
    resolveConduct({ ok: true, text: "stale ollama reply" });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(transcripts5, [], "stale orchestrator reply must be dropped after sendText()");
    s5.end();
    setLiveVoiceOccupied(false);
  });

  it("hardens array/hostile-getter/scan bounds & strict boolean guards (cycle 764)", async () => {
    setLiveVoiceOccupied(false);

    // 1. Array-as-handlers / deps / playback / speaker / localStorage rejected cleanly
    const lsDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const arrStorage = Object.assign([], { getItem: () => "0.25" });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: arrStorage,
    });
    try {
      const sArr = new LiveVoiceSession(
        [] as unknown as ConstructorParameters<typeof LiveVoiceSession>[0],
        [] as unknown as ConstructorParameters<typeof LiveVoiceSession>[1],
      );
      assert.equal(sArr.state.phase, "off");
      sArr.end();

      const sArrPlay = new LiveVoiceSession(
        {},
        {
          mintSecret: async () => ({ ok: true, value: "ek_764_arr", expiresAt: Date.now() + 60_000 }),
          playback: [] as unknown as NonNullable<ConstructorParameters<typeof LiveVoiceSession>[1]["playback"]>,
          speaker: [] as unknown as NonNullable<ConstructorParameters<typeof LiveVoiceSession>[1]["speaker"]>,
        },
      );
      assert.equal(sArrPlay.state.phase, "off");
      sArrPlay.end();
    } finally {
      if (lsDesc) Object.defineProperty(globalThis, "localStorage", lsDesc);
      else delete (globalThis as Record<string, unknown>).localStorage;
    }

    // 2. Hostile globalThis.WebSocket getter fails cleanly via defaultSocketFactory
    const wsDesc = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
    Object.defineProperty(globalThis, "WebSocket", {
      configurable: true,
      get() {
        throw new Error("hostile WebSocket getter");
      },
    });
    const wsErrors: string[] = [];
    try {
      const sHostileWs = new LiveVoiceSession(
        { onError: (m) => wsErrors.push(m) },
        {
          mintSecret: async () => ({ ok: true, value: "ek_764_ws", expiresAt: Date.now() + 60_000 }),
          probeMic: async () => ({ ok: true as const }),
          skipMic: true,
        },
      );
      await sHostileWs.start();
      assert.ok(wsErrors.length >= 1, "hostile globalThis.WebSocket getter must fail cleanly");
      sHostileWs.end();
    } finally {
      if (wsDesc) Object.defineProperty(globalThis, "WebSocket", wsDesc);
      else delete (globalThis as Record<string, unknown>).WebSocket;
      setLiveVoiceOccupied(false);
    }

    // 3. Array returned by socketFactory is rejected cleanly
    const arrWsErrors: string[] = [];
    const sArrWs = new LiveVoiceSession(
      { onError: (m) => arrWsErrors.push(m) },
      {
        mintSecret: async () => ({ ok: true, value: "ek_764_arrws", expiresAt: Date.now() + 60_000 }),
        probeMic: async () => ({ ok: true as const }),
        skipMic: true,
        socketFactory: () =>
          Object.assign([], { addEventListener() {}, send() {}, close() {}, readyState: 1 }) as unknown as FakeSocket,
      },
    );
    await sArrWs.start();
    assert.ok(arrWsErrors.length >= 1, "array socketFactory return value must be rejected");
    sArrWs.end();
    setLiveVoiceOccupied(false);

    // 4. Oversized whitespace-padded token is rejected before trim; oversized error/text inputs are bounded
    const tokenErrors: string[] = [];
    const paddedToken = " ".repeat(MAX_LIVE_WS_TOKEN_SCAN_LEN) + "ek_764_ok";
    const sBigTok = new LiveVoiceSession(
      { onError: (m) => tokenErrors.push(m) },
      {
        mintSecret: async () => ({ ok: true, value: paddedToken, expiresAt: Date.now() + 60_000 }),
        probeMic: async () => ({ ok: true as const }),
        skipMic: true,
      },
    );
    await sBigTok.start();
    assert.ok(
      tokenErrors.some((e) => e.includes("empty or malformed")),
      "oversized whitespace-padded secret token must be rejected before trim",
    );
    sBigTok.end();
    setLiveVoiceOccupied(false);

    // 5. Strict boolean setMuted & pre-trim scan bounds on sendText / attachImageContext / error
    let ws: FakeSocket | undefined;
    const errs: string[] = [];
    const sLive = new LiveVoiceSession(
      { onError: (m) => errs.push(m) },
      {
        mintSecret: async () => ({ ok: true, value: "ek_764_live", expiresAt: Date.now() + 60_000 }),
        probeMic: async () => ({ ok: true as const }),
        skipMic: true,
        socketFactory: () => {
          ws = new FakeSocket();
          queueMicrotask(() => ws?.openNow());
          return ws;
        },
      },
    );
    await sLive.start();
    assert.equal(sLive.state.muted, false);
    sLive.setMuted("true" as unknown as boolean);
    assert.equal(sLive.state.muted, false, "non-boolean setMuted must be ignored");
    sLive.setMuted(true);
    assert.equal(sLive.state.muted, true);
    sLive.setMuted(0 as unknown as boolean);
    assert.equal(sLive.state.muted, true, "non-boolean setMuted(0) must be ignored");

    // Whitespace beyond MAX_LIVE_TEXT_SCAN_LEN drops text cleanly without full-string trim scan
    assert.equal(sLive.sendText(" ".repeat(MAX_LIVE_TEXT_SCAN_LEN) + "hidden"), false);
    const att = sLive.attachImageContext("abc", " ".repeat(MAX_LIVE_TEXT_SCAN_LEN) + "hidden");
    assert.equal(att.captionSent, false);

    // Oversized error message falls back cleanly
    ws!.emitMessage({
      type: "error",
      error: { message: " ".repeat(MAX_LIVE_ERROR_SCAN_LEN) + "late error" },
    });
    assert.equal(errs.at(-1), "Live voice realtime error.");

    sLive.end();
    setLiveVoiceOccupied(false);
  });
});
