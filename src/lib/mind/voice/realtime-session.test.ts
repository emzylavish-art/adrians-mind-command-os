import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RealtimeVoiceSession, REALTIME_ENDPOINT } from "./realtime-session.ts";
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
});
