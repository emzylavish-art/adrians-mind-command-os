import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import {
  acquireLiveVoiceOccupancy,
  getLiveVoiceOccupancyOwner,
  isLiveVoiceOccupied,
  LIVE_VOICE_BUSY_MESSAGE,
  releaseLiveVoiceOccupancy,
  setLiveVoiceOccupied,
} from "./occupancy.ts";
import {
  DEFAULT_PIPECAT_SAMPLE_RATE,
  DEFAULT_PIPECAT_WS_URL,
  MAX_PIPECAT_WS_URL_SCAN_LEN,
  MAX_PIPECAT_TEXT_SCAN_LEN,
  MAX_PIPECAT_BARGE_IN_ID_SCAN_LEN,
  MAX_PIPECAT_ERROR_LEN,
  PipecatVoiceSession,
  type PipecatSocketLike,
  type PipelineMode,
} from "./pipecat-session.ts";
import type { LivePlayback } from "./playback.ts";
import type { LiveVoicePublicState } from "./types.ts";

class FakePipecatSocket implements PipecatSocketLike {
  readyState = 0;
  binaryType = "blob";
  sentText: string[] = [];
  sentBinary: ArrayBuffer[] = [];
  private listeners = new Map<string, Array<(event: MessageEvent | Event) => void>>();

  addEventListener(type: string, listener: (event: MessageEvent | Event) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string | ArrayBuffer | Uint8Array) {
    if (typeof data === "string") {
      this.sentText.push(data);
    } else if (data instanceof ArrayBuffer) {
      this.sentBinary.push(data);
    } else {
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      this.sentBinary.push(copy.buffer);
    }
  }

  close(code?: number) {
    this.readyState = 3;
    const ev = code === undefined ? new Event("close") : ({ type: "close", code } as unknown as Event);
    for (const fn of this.listeners.get("close") ?? []) fn(ev);
  }

  openNow() {
    this.readyState = 1;
    for (const fn of this.listeners.get("open") ?? []) fn(new Event("open"));
  }

  emitJson(payload: unknown) {
    const ev = { data: JSON.stringify(payload) } as MessageEvent;
    for (const fn of this.listeners.get("message") ?? []) fn(ev);
  }

  emitBinary(buf: ArrayBuffer) {
    const ev = { data: buf } as MessageEvent;
    for (const fn of this.listeners.get("message") ?? []) fn(ev);
  }
}

function makeFakePlayback() {
  let interrupts = 0;
  let playing = false;
  const deltas: string[] = [];
  const rates: Array<number | undefined> = [];
  const playback: LivePlayback = {
    async playDeltaBase64(b64: string, sampleRate?: number) {
      playing = true;
      deltas.push(b64);
      rates.push(sampleRate);
    },
    interrupt() {
      interrupts += 1;
      playing = false;
    },
    get isPlaying() {
      return playing;
    },
    reset() {
      playing = false;
    },
    speaker: null as unknown as LivePlayback["speaker"],
  };
  return {
    playback,
    get interrupts() {
      return interrupts;
    },
    deltas,
    rates,
  };
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("no ephemeral port")));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

describe("PipecatVoiceSession (unit)", () => {
  it("connects, sets binaryType=arraybuffer, announces pipeline.mode, and enforces single-flight", async () => {
    let sock: FakePipecatSocket | null = null;
    const states: LiveVoicePublicState[] = [];
    const modes: PipelineMode[] = [];

    const session = new PipecatVoiceSession(
      {
        onState: (s) => states.push(s),
        onPipelineMode: (m) => modes.push(m),
      },
      {
        skipMic: true,
        socketFactory: () => {
          sock = new FakePipecatSocket();
          setTimeout(() => sock?.openNow(), 15);
          return sock;
        },
      },
    );

    const [r1, r2] = await Promise.all([session.start(), session.start()]);
    assert.equal(r1, true);
    assert.equal(r2, false);
    assert.ok(sock);
    assert.equal(sock!.binaryType, "arraybuffer");
    assert.equal(session.currentPhase, "listening");

    sock!.emitJson({ type: "pipeline.mode", mode: "whisper_loop" });
    assert.equal(session.mode, "whisper_loop");
    assert.deepEqual(modes, ["whisper_loop"]);

    session.stop();
    assert.equal(session.currentPhase, "off");
    assert.equal(states.at(-1)?.uiAttr, "off");
  });

  it("streams raw PCM16 binary frames, respects mute, and handles full turn lifecycle", async () => {
    let sock: FakePipecatSocket | null = null;
    const fp = makeFakePlayback();
    const partials: string[] = [];
    const finals: string[] = [];
    const audioBytes: number[] = [];

    const session = new PipecatVoiceSession(
      {
        onPartialTranscript: (t) => partials.push(t),
        onUserTranscript: (t) => finals.push(t),
        onAudioChunk: (buf) => audioBytes.push(buf.byteLength),
      },
      {
        skipMic: true,
        playback: fp.playback,
        socketFactory: () => {
          sock = new FakePipecatSocket();
          queueMicrotask(() => sock?.openNow());
          return sock;
        },
      },
    );

    await session.start();
    const frame = new Uint8Array(640).fill(7);
    assert.equal(session.sendPcm16(frame), true);
    assert.equal(sock!.sentBinary.length, 1);
    assert.equal(sock!.sentBinary[0]!.byteLength, 640);

    session.setMuted(true);
    assert.equal(session.currentPhase, "muted");
    assert.equal(session.sendPcm16(frame), false);
    assert.equal(sock!.sentBinary.length, 1);
    session.setMuted(false);
    assert.equal(session.currentPhase, "listening");

    sock!.emitJson({ type: "stt.partial", text: "hel", latency_ms: 42 });
    assert.equal(session.currentPhase, "user_speaking");
    sock!.emitJson({ type: "stt.final", text: "hello", latency_ms: 95 });
    assert.equal(session.currentPhase, "thinking");
    sock!.emitJson({ type: "tts.start", utterance_id: "u1" });
    assert.equal(session.currentPhase, "assistant_speaking");
    sock!.emitBinary(new ArrayBuffer(1280));
    sock!.emitJson({ type: "tts.end", utterance_id: "u1" });
    assert.equal(session.currentPhase, "listening");

    assert.deepEqual(partials, ["hel"]);
    assert.deepEqual(finals, ["hello"]);
    assert.deepEqual(audioBytes, [1280]);
    assert.equal(fp.deltas.length, 1);

    session.stop();
  });

  it("cuts local playback immediately on barge-in, drops stale audio, measures ackMs, and enforces 400ms echo guard", async () => {
    let clock = 1000;
    let sock: FakePipecatSocket | null = null;
    const fp = makeFakePlayback();
    const receivedBytes: number[] = [];
    const acks: Array<{ id: string | null; ackMs: number | null }> = [];

    const session = new PipecatVoiceSession(
      {
        onAudioChunk: (buf) => receivedBytes.push(buf.byteLength),
        onInterrupted: (info) => acks.push(info),
      },
      {
        skipMic: true,
        now: () => clock,
        playback: fp.playback,
        socketFactory: () => {
          sock = new FakePipecatSocket();
          queueMicrotask(() => sock?.openNow());
          return sock;
        },
      },
    );

    await session.start();
    sock!.emitJson({ type: "tts.start", utterance_id: "u1" });
    sock!.emitBinary(new ArrayBuffer(640));
    assert.deepEqual(receivedBytes, [640]);

    // Within 400 ms echo guard -> must NOT cut
    clock = 1200;
    const blocked = session.notifyLocalSpeechStarted();
    assert.equal(blocked.cut, false);
    assert.equal(blocked.reason, "echo_guard");
    assert.equal(sock!.sentText.length, 1);
    assert.deepEqual(JSON.parse(sock!.sentText[0]!), {
      type: "wire.config",
      sample_rate: 16_000,
    });

    // Past 400 ms echo guard -> cuts immediately and sends bargein
    clock = 1500;
    const allowed = session.notifyLocalSpeechStarted();
    assert.equal(allowed.cut, true);
    assert.ok(allowed.bargeId);
    assert.equal(fp.interrupts, 1);
    assert.equal(session.currentPhase, "interrupted");
    assert.deepEqual(JSON.parse(sock!.sentText[1]!), {
      type: "bargein",
      id: allowed.bargeId,
    });

    // Stale in-flight audio before ack must be dropped
    sock!.emitBinary(new ArrayBuffer(640));
    assert.deepEqual(receivedBytes, [640]);

    // Server acknowledges interruption 14 ms later
    clock = 1514;
    sock!.emitJson({ type: "interrupted", id: allowed.bargeId });
    assert.equal(acks.length, 1);
    assert.equal(acks[0]!.id, allowed.bargeId);
    assert.equal(acks[0]!.ackMs, 14);
    assert.equal(session.currentPhase, "listening");

    // Next turn audio resumes cleanly after tts.start
    sock!.emitJson({ type: "tts.start", utterance_id: "u2" });
    sock!.emitBinary(new ArrayBuffer(960));
    assert.deepEqual(receivedBytes, [640, 960]);

    session.stop();
  });

  it("sends runtime pipeline.mode switch requests", async () => {
    let sock: FakePipecatSocket | null = null;
    const session = new PipecatVoiceSession(
      {},
      {
        skipMic: true,
        socketFactory: () => {
          sock = new FakePipecatSocket();
          queueMicrotask(() => sock?.openNow());
          return sock;
        },
      },
    );
    await session.start();
    assert.deepEqual(JSON.parse(sock!.sentText[0]!), {
      type: "wire.config",
      sample_rate: 16_000,
    });
    assert.equal(session.setPipelineMode("whisper_loop"), true);
    assert.deepEqual(JSON.parse(sock!.sentText[1]!), {
      type: "pipeline.mode",
      mode: "whisper_loop",
    });
    session.stop();
  });

  it("switches wireSampleRate in-place over open WebSocket and drops stale pre-ack audio", async () => {
    let sock: FakePipecatSocket | null = null;
    const chunks: Array<{ bytes: number; rate: number }> = [];
    const acks: number[] = [];
    const pb = makeFakePlayback();
    const session = new PipecatVoiceSession(
      {
        onAudioChunk: (pcm, sr) => chunks.push({ bytes: pcm.byteLength, rate: sr }),
        onWireConfig: (sr) => acks.push(sr),
      },
      {
        skipMic: true,
        wireSampleRate: 16_000,
        playback: pb.playback,
        socketFactory: () => {
          sock = new FakePipecatSocket();
          queueMicrotask(() => sock?.openNow());
          return sock;
        },
      },
    );
    assert.equal(await session.start(), true);
    sock!.emitJson({ type: "wire.config", sample_rate: 16_000 });
    assert.equal(session.negotiatedSampleRate, 16_000);

    // Switch to 8 kHz in-place without closing socket
    assert.equal(session.setWireSampleRate(8_000), true);
    assert.equal(session.wireSampleRate, 8_000);
    assert.equal(session.negotiatedSampleRate, null);
    assert.equal(sock!.readyState, 1);
    assert.equal(pb.interrupts, 1);
    assert.deepEqual(JSON.parse(sock!.sentText[1]!), {
      type: "wire.config",
      sample_rate: 8_000,
    });

    // Stale in-flight binary audio arriving before server wire.config ack is dropped
    sock!.emitBinary(new Uint8Array(640).buffer);
    assert.equal(chunks.length, 0);

    // Once server acks 8 kHz, new binary chunks flow at 8000 Hz
    sock!.emitJson({ type: "wire.config", sample_rate: 8_000 });
    assert.equal(session.negotiatedSampleRate, 8_000);
    sock!.emitBinary(new Uint8Array(320).buffer);
    assert.deepEqual(chunks, [{ bytes: 320, rate: 8_000 }]);
    assert.deepEqual(acks, [16_000, 8_000]);

    // Invalid rate rejected
    assert.equal(session.setWireSampleRate(44_100), false);
    session.stop();
  });

  it("ignores stale wire.config ack during rapid back-to-back 16k -> 8k -> 16k switch", async () => {
    let sock: FakePipecatSocket | null = null;
    const chunks: Array<{ bytes: number; rate: number }> = [];
    const acks: number[] = [];
    const pb = makeFakePlayback();
    const session = new PipecatVoiceSession(
      {
        onAudioChunk: (pcm, sr) => chunks.push({ bytes: pcm.byteLength, rate: sr }),
        onWireConfig: (sr) => acks.push(sr),
      },
      {
        skipMic: true,
        wireSampleRate: 16_000,
        playback: pb.playback,
        socketFactory: () => {
          sock = new FakePipecatSocket();
          queueMicrotask(() => sock?.openNow());
          return sock;
        },
      },
    );
    assert.equal(await session.start(), true);
    sock!.emitJson({ type: "wire.config", sample_rate: 16_000 });

    // Fire 8 kHz then immediately 16 kHz before the 8 kHz ack arrives
    assert.equal(session.setWireSampleRate(8_000), true);
    assert.equal(session.setWireSampleRate(16_000), true);
    assert.equal(session.wireSampleRate, 16_000);
    assert.equal(session.negotiatedSampleRate, null);

    // Stale 8 kHz ack arrives first: must NOT clear wireConfigPending or accept 8 kHz frames
    sock!.emitJson({ type: "wire.config", sample_rate: 8_000 });
    assert.equal(session.negotiatedSampleRate, null);
    sock!.emitBinary(new Uint8Array(640).buffer);
    assert.equal(chunks.length, 0);
    assert.equal(pb.rates.length, 0);

    // Latest 16 kHz ack arrives: audio resumes at 16000 Hz
    sock!.emitJson({ type: "wire.config", sample_rate: 16_000 });
    assert.equal(session.negotiatedSampleRate, 16_000);
    sock!.emitBinary(new Uint8Array(1280).buffer);
    assert.deepEqual(chunks, [{ bytes: 1280, rate: 16_000 }]);
    assert.deepEqual(pb.rates, [16_000]);
    assert.deepEqual(acks, [16_000, 16_000]);

    session.stop();
  });

  it("ignores late out-of-order wire.config ack after wireConfigPending has already cleared", async () => {
    let sock: FakePipecatSocket | null = null;
    const chunks: Array<{ bytes: number; rate: number }> = [];
    const acks: number[] = [];
    const pb = makeFakePlayback();
    const session = new PipecatVoiceSession(
      {
        onAudioChunk: (pcm, sr) => chunks.push({ bytes: pcm.byteLength, rate: sr }),
        onWireConfig: (sr) => acks.push(sr),
      },
      {
        skipMic: true,
        wireSampleRate: 16_000,
        playback: pb.playback,
        socketFactory: () => {
          sock = new FakePipecatSocket();
          queueMicrotask(() => sock?.openNow());
          return sock;
        },
      },
    );
    assert.equal(await session.start(), true);

    // Mismatched unsolicited ack before initial 16 kHz ack must be ignored
    sock!.emitJson({ type: "wire.config", sample_rate: 8_000 });
    assert.equal(session.negotiatedSampleRate, null);
    assert.deepEqual(acks, []);

    // Initial 16 kHz ack succeeds
    sock!.emitJson({ type: "wire.config", sample_rate: 16_000 });
    assert.equal(session.negotiatedSampleRate, 16_000);

    // Rapid 16k -> 8k -> 16k switch followed by matching 16 kHz ack (clears wireConfigPending)
    assert.equal(session.setWireSampleRate(8_000), true);
    assert.equal(session.setWireSampleRate(16_000), true);
    sock!.emitJson({ type: "wire.config", sample_rate: 16_000 });
    assert.equal(session.negotiatedSampleRate, 16_000);

    // Late/duplicated stale 8 kHz ack arrives AFTER wireConfigPending cleared:
    // must be ignored so negotiatedSampleRate and onWireConfig do not regress to 8000 Hz.
    sock!.emitJson({ type: "wire.config", sample_rate: 8_000 });
    assert.equal(session.wireSampleRate, 16_000);
    assert.equal(session.negotiatedSampleRate, 16_000);
    assert.deepEqual(acks, [16_000, 16_000]);

    // Subsequent 16 kHz audio continues to flow uninterrupted at 16000 Hz
    sock!.emitBinary(new Uint8Array(1280).buffer);
    assert.deepEqual(chunks, [{ bytes: 1280, rate: 16_000 }]);
    assert.deepEqual(pb.rates, [16_000]);

    session.stop();
  });

  it("ignores stale and late out-of-order pipeline.mode acks during rapid mode switches", async () => {
    let sock: FakePipecatSocket | null = null;
    const surfacedModes: PipelineMode[] = [];
    const session = new PipecatVoiceSession(
      {
        onPipelineMode: (m) => surfacedModes.push(m),
      },
      {
        skipMic: true,
        socketFactory: () => {
          sock = new FakePipecatSocket();
          queueMicrotask(() => sock?.openNow());
          return sock;
        },
      },
    );
    assert.equal(await session.start(), true);

    // Initial server announcement before client requests a switch is accepted
    sock!.emitJson({ type: "pipeline.mode", mode: "pipecat" });
    assert.equal(session.mode, "pipecat");
    assert.deepEqual(surfacedModes, ["pipecat"]);

    // Rapid back-to-back switch: pipecat -> whisper_loop -> pipecat
    assert.equal(session.setPipelineMode("whisper_loop"), true);
    assert.equal(session.setPipelineMode("pipecat"), true);

    // Stale whisper_loop ack from the superseded first request must be ignored
    sock!.emitJson({ type: "pipeline.mode", mode: "whisper_loop" });
    assert.equal(session.mode, "pipecat");
    assert.deepEqual(surfacedModes, ["pipecat"]);

    // Matching pipecat ack is accepted
    sock!.emitJson({ type: "pipeline.mode", mode: "pipecat" });
    assert.equal(session.mode, "pipecat");
    assert.deepEqual(surfacedModes, ["pipecat", "pipecat"]);

    // Late/out-of-order stale whisper_loop ack after matching ack must also be ignored
    sock!.emitJson({ type: "pipeline.mode", mode: "whisper_loop" });
    assert.equal(session.mode, "pipecat");
    assert.deepEqual(surfacedModes, ["pipecat", "pipecat"]);

    // Subsequent switch to whisper_loop accepts its matching ack and ignores stale pipecat ack
    assert.equal(session.setPipelineMode("whisper_loop"), true);
    sock!.emitJson({ type: "pipeline.mode", mode: "pipecat" });
    assert.equal(session.mode, "pipecat");
    sock!.emitJson({ type: "pipeline.mode", mode: "whisper_loop" });
    assert.equal(session.mode, "whisper_loop");
    assert.deepEqual(surfacedModes, ["pipecat", "pipecat", "whisper_loop"]);

    session.stop();
  });

  it("does not let source-tagged mode_switch/acoustic interrupted events consume pending explicit barge-in IDs or re-open audio drop", async () => {
    let sock: FakePipecatSocket | null = null;
    let fakeNow = 1000;
    const interruptedEvents: Array<{ id: string | null; ackMs: number | null }> = [];
    const receivedAudio: number[] = [];

    const session = new PipecatVoiceSession(
      {
        onInterrupted: (info) => interruptedEvents.push(info),
        onAudioChunk: (pcm) => receivedAudio.push(pcm.byteLength),
      },
      {
        url: "ws://local/ws",
        skipMic: true,
        now: () => fakeNow,
        socketFactory: () => {
          sock = new FakePipecatSocket();
          queueMicrotask(() => sock?.openNow());
          return sock;
        },
      },
    );

    assert.equal(await session.start(), true);

    // Send mode switch immediately followed by explicit barge-in
    assert.equal(session.setPipelineMode("whisper_loop"), true);
    const bid = session.sendBargeIn("bi-guard-485");
    assert.equal(bid, "bi-guard-485");
    assert.equal(session.currentPhase, "interrupted");

    // Server emits source="mode_switch" first, then source="acoustic", then a stale binary frame
    fakeNow = 1025;
    sock!.emitJson({ type: "interrupted", source: "mode_switch" });
    assert.equal(session.currentPhase, "interrupted", "phase must stay interrupted while explicit barge-in is pending");
    sock!.emitJson({ type: "interrupted", source: "acoustic" });
    assert.equal(session.currentPhase, "interrupted");

    // Stale audio frame arriving before explicit barge-in ack must still be dropped
    sock!.emitBinary(new Uint8Array(640).buffer);
    assert.equal(receivedAudio.length, 0, "stale audio before explicit barge-in ack must be dropped");

    // Now the real explicit barge-in ack arrives
    fakeNow = 1070;
    sock!.emitJson({ type: "interrupted", id: "bi-guard-485" });
    assert.equal(session.currentPhase, "listening");

    assert.equal(interruptedEvents.length, 3);
    assert.deepEqual(interruptedEvents[0], { id: null, ackMs: null });
    assert.deepEqual(interruptedEvents[1], { id: null, ackMs: null });
    assert.deepEqual(interruptedEvents[2], { id: "bi-guard-485", ackMs: 70 });

    // Audio after explicit barge-in ack + tts.start flows normally
    sock!.emitJson({ type: "tts.start", utterance_id: "u-after" });
    sock!.emitBinary(new Uint8Array(640).buffer);
    assert.deepEqual(receivedAudio, [640]);

    session.stop();
  });

  it("clears pendingBargeIns and transient transport state on unexpected WebSocket close mid-barge-in and restarts cleanly", async () => {
    const sockets: FakePipecatSocket[] = [];
    let fakeNow = 2000;
    const interruptedEvents: Array<{ id: string | null; ackMs: number | null }> = [];
    const wireConfigs: number[] = [];
    const modeAcks: PipelineMode[] = [];
    const receivedAudio: number[] = [];
    const pb = makeFakePlayback();

    const session = new PipecatVoiceSession(
      {
        onInterrupted: (info) => interruptedEvents.push(info),
        onWireConfig: (sr) => wireConfigs.push(sr),
        onPipelineMode: (m) => modeAcks.push(m),
        onAudioChunk: (buf) => receivedAudio.push(buf.byteLength),
      },
      {
        skipMic: true,
        playback: pb.playback,
        now: () => fakeNow,
        socketFactory: () => {
          const s = new FakePipecatSocket();
          sockets.push(s);
          queueMicrotask(() => s.openNow());
          return s;
        },
      },
    );

    assert.equal(await session.start(), true);
    const sock1 = sockets[0]!;
    sock1.emitJson({ type: "wire.config", sample_rate: 16_000 });
    assert.equal(session.negotiatedSampleRate, 16_000);

    // Enter active speech, then fire barge-in + mode switch + wire.config switch right before socket drops
    sock1.emitJson({ type: "tts.start", utterance_id: "u-drop" });
    const bid1 = session.sendBargeIn("bi-orphaned-486");
    assert.equal(bid1, "bi-orphaned-486");
    assert.equal(session.setPipelineMode("whisper_loop"), true);
    assert.equal(session.setWireSampleRate(8_000), true);
    assert.equal(session.currentPhase, "interrupted");

    const interruptsBeforeClose = pb.interrupts;
    // Simulate unexpected server/network WebSocket close while barge-in and switches are in flight
    sock1.close();
    assert.equal(session.currentPhase, "off");
    assert.equal(session.isActive, false);
    assert.equal(session.negotiatedSampleRate, null);
    assert.ok(pb.interrupts > interruptsBeforeClose, "unexpected close must interrupt active playback");

    // Restart on the same session instance: no orphaned barge-in IDs, wire.config or mode guards remain
    assert.equal(await session.start(), true);
    const sock2 = sockets[1]!;
    sock2.emitJson({ type: "pipeline.mode", mode: "pipecat" });
    sock2.emitJson({ type: "wire.config", sample_rate: 8_000 });
    assert.equal(session.mode, "pipecat");
    assert.equal(session.negotiatedSampleRate, 8_000);
    assert.deepEqual(modeAcks, ["pipecat"]);
    assert.deepEqual(wireConfigs, [16_000, 8_000]);

    // Untagged/source-tagged interruption on new socket must not steal the closed socket's orphaned ID
    fakeNow = 2500;
    sock2.emitJson({ type: "interrupted", source: "mode_switch" });
    assert.deepEqual(interruptedEvents, [{ id: null, ackMs: null }]);

    // Audio flows immediately without being stuck in dropAudioUntilNextTurn or wireConfigPending
    sock2.emitBinary(new Uint8Array(640).buffer);
    assert.deepEqual(receivedAudio, [640]);

    // New explicit barge-in reports exact ackMs cleanly
    fakeNow = 2600;
    assert.equal(session.sendBargeIn("bi-fresh-486"), "bi-fresh-486");
    fakeNow = 2645;
    sock2.emitJson({ type: "interrupted", id: "bi-fresh-486" });
    assert.deepEqual(interruptedEvents[1], { id: "bi-fresh-486", ackMs: 45 });

    session.stop();
  });

  it("ignores delayed JSON events and binary PCM frames emitted by a stale closed WebSocket after reconnect", async () => {
    const sockets: FakePipecatSocket[] = [];
    const interruptedEvents: Array<{ id: string | null; ackMs: number | null }> = [];
    const wireConfigs: number[] = [];
    const modeAcks: PipelineMode[] = [];
    const receivedAudio: number[] = [];
    const pb = makeFakePlayback();

    const session = new PipecatVoiceSession(
      {
        onInterrupted: (info) => interruptedEvents.push(info),
        onWireConfig: (sr) => wireConfigs.push(sr),
        onPipelineMode: (m) => modeAcks.push(m),
        onAudioChunk: (buf) => receivedAudio.push(buf.byteLength),
      },
      {
        skipMic: true,
        playback: pb.playback,
        socketFactory: () => {
          const s = new FakePipecatSocket();
          sockets.push(s);
          queueMicrotask(() => s.openNow());
          return s;
        },
      },
    );

    assert.equal(await session.start(), true);
    const sock1 = sockets[0]!;
    sock1.emitJson({ type: "wire.config", sample_rate: 16_000 });
    assert.equal(session.negotiatedSampleRate, 16_000);

    // Unexpected close on sock1
    sock1.close();
    assert.equal(session.isActive, false);

    // Delayed events from dead sock1 while disconnected must be ignored
    sock1.emitJson({ type: "wire.config", sample_rate: 8_000 });
    sock1.emitJson({ type: "pipeline.mode", mode: "whisper_loop" });
    sock1.emitJson({ type: "interrupted", id: "bi-stale-487" });
    sock1.emitBinary(new Uint8Array(1280).buffer);
    assert.deepEqual(wireConfigs, [16_000]);
    assert.deepEqual(modeAcks, []);
    assert.deepEqual(interruptedEvents, []);
    assert.deepEqual(receivedAudio, []);
    assert.equal(session.currentPhase, "off");

    // Reconnect on sock2
    assert.equal(await session.start(), true);
    const sock2 = sockets[1]!;
    sock2.emitJson({ type: "wire.config", sample_rate: 16_000 });
    sock2.emitJson({ type: "pipeline.mode", mode: "pipecat" });

    // Delayed events from old sock1 after sock2 is active must still be ignored
    sock1.emitJson({ type: "wire.config", sample_rate: 8_000 });
    sock1.emitJson({ type: "pipeline.mode", mode: "whisper_loop" });
    sock1.emitJson({ type: "interrupted", id: "bi-stale-487-post" });
    sock1.emitBinary(new Uint8Array(640).buffer);
    assert.equal(session.negotiatedSampleRate, 16_000);
    assert.equal(session.mode, "pipecat");
    assert.deepEqual(wireConfigs, [16_000, 16_000]);
    assert.deepEqual(modeAcks, ["pipecat"]);
    assert.deepEqual(interruptedEvents, []);
    assert.deepEqual(receivedAudio, []);

    // Active sock2 audio still delivers cleanly
    sock2.emitBinary(new Uint8Array(1280).buffer);
    assert.deepEqual(receivedAudio, [1280]);

    session.stop();
  });
  it("resets muted state on stop() and unexpected WebSocket close so reconnect starts unmuted", async () => {
    const sockets: FakePipecatSocket[] = [];
    const states: Array<{ phase: string; muted: boolean; active: boolean }> = [];
    const session = new PipecatVoiceSession(
      {
        onState: (s) => states.push({ phase: s.phase, muted: s.muted, active: s.active }),
      },
      {
        url: "ws://127.0.0.1:8765/ws",
        skipMic: true,
        socketFactory: () => {
          const s = new FakePipecatSocket();
          sockets.push(s);
          queueMicrotask(() => s.openNow());
          return s;
        },
      },
    );

    assert.equal(await session.start(), true);
    session.setMuted(true);
    assert.equal(session.currentPhase, "muted");
    assert.equal(session.getPublicState().muted, true);

    // Explicit stop() must reset muted so a fresh start() begins listening (unmuted)
    session.stop();
    assert.equal(session.getPublicState().muted, false);
    assert.equal(session.currentPhase, "off");

    assert.equal(await session.start(), true);
    assert.equal(session.currentPhase, "listening");
    assert.equal(session.getPublicState().muted, false);
    const frame = new Uint8Array(640);
    assert.equal(session.sendPcm16(frame), true);
    assert.equal(sockets[1]!.sentBinary.length, 1);

    // Mute again, then drop WebSocket unexpectedly
    session.setMuted(true);
    assert.equal(session.currentPhase, "muted");
    assert.equal(session.sendPcm16(frame), false);
    sockets[1]!.close();
    assert.equal(session.isActive, false);
    assert.equal(session.currentPhase, "off");
    assert.equal(session.getPublicState().muted, false);

    // Reconnect starts unmuted and sends PCM16 immediately
    assert.equal(await session.start(), true);
    assert.equal(session.currentPhase, "listening");
    assert.equal(session.getPublicState().muted, false);
    assert.equal(session.sendPcm16(frame), true);
    assert.equal(sockets[2]!.sentBinary.length, 1);

    session.stop();
    assert.ok(states.some((s) => s.phase === "off" && s.muted === false));
  });

  it("aborts in-flight handshake cleanly on stop() without error, allows immediate retry, and ignores stale socket events", async () => {
    const sockets: FakePipecatSocket[] = [];
    const errors: string[] = [];
    const phases: string[] = [];
    const session = new PipecatVoiceSession(
      {
        onState: (s) => phases.push(s.phase),
        onError: (msg) => errors.push(msg),
      },
      {
        skipMic: true,
        connectTimeoutMs: 5_000,
        socketFactory: () => {
          const s = new FakePipecatSocket();
          sockets.push(s);
          return s;
        },
      },
    );

    // Start handshake #1 (never opens yet — simulates slow 4G handshake)
    const start1 = session.start();
    assert.equal(sockets.length, 1);
    assert.equal(session.currentPhase, "connecting");

    // Cancel mid-handshake via stop()
    session.stop();
    assert.equal(await start1, false);
    assert.equal(session.currentPhase, "off");
    assert.equal(session.isActive, false);
    assert.deepEqual(errors, []);
    assert.ok(!phases.includes("error"), `unexpected error phase: ${JSON.stringify(phases)}`);

    // Immediate retry must NOT be blocked by the previous flight or timeout
    const start2 = session.start();
    assert.equal(sockets.length, 2);
    assert.equal(session.currentPhase, "connecting");

    // Stale socket #1 firing late open/close must not clobber socket #2
    sockets[0]!.openNow();
    sockets[0]!.close();
    assert.equal(session.currentPhase, "connecting");

    // Socket #2 opens normally
    sockets[1]!.openNow();
    assert.equal(await start2, true);
    assert.equal(session.currentPhase, "listening");
    assert.equal(session.isActive, true);
    assert.deepEqual(errors, []);

    const frame = new Uint8Array([1, 2, 3, 4]).buffer;
    assert.equal(session.sendPcm16(frame), true);
    assert.equal(sockets[1]!.sentBinary.length, 1);
    assert.equal(sockets[0]!.sentBinary.length, 0);

    session.stop();
  });

  it("retries automatically on early 1013 Try Again Later close and cancels retry cleanly on stop()", async () => {
    const sockets: FakePipecatSocket[] = [];
    const phases: string[] = [];
    const wireConfigs: number[] = [];
    const session = new PipecatVoiceSession(
      {
        onState: (s) => phases.push(s.phase),
        onWireConfig: (sr) => wireConfigs.push(sr),
      },
      {
        skipMic: true,
        socketFactory: () => {
          const s = new FakePipecatSocket();
          sockets.push(s);
          queueMicrotask(() => s.openNow());
          return s;
        },
      },
    );

    assert.equal(await session.start(), true);
    assert.equal(sockets.length, 1);

    // Server rejects with 1013 ("Server already has a connected client") before wire.config
    sockets[0]!.close(1013);
    assert.equal(session.currentPhase, "connecting");

    // Wait for 60 ms backoff retry to create socket #2 and open
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(sockets.length, 2);
    assert.equal(session.currentPhase, "listening");
    sockets[1]!.emitJson({ type: "wire.config", sample_rate: 16_000 });
    assert.deepEqual(wireConfigs, [16_000]);
    assert.equal(phases.includes("error"), false);

    session.stop();

    // Verify stop() during a pending 1013 backoff cancels retry with zero leaked sockets
    assert.equal(await session.start(), true);
    assert.equal(sockets.length, 3);
    sockets[2]!.close(1013);
    assert.equal(session.currentPhase, "connecting");
    session.stop();
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(sockets.length, 3, "stop() during 1013 backoff must not open another socket");
    assert.equal(session.currentPhase, "off");
  });

  it("exhausts bounded 1013 retries cleanly into off state and preserves desired pipeline.mode across 1013 retry", async () => {
    const sockets: FakePipecatSocket[] = [];
    const phases: string[] = [];
    const errors: string[] = [];
    const modes: string[] = [];

    const session = new PipecatVoiceSession(
      {
        onState: (s) => phases.push(s.phase),
        onError: (m) => errors.push(m),
        onPipelineMode: (m) => modes.push(m),
      },
      {
        url: "ws://127.0.0.1:8765",
        wireSampleRate: 8_000,
        skipMic: true,
        socketFactory: () => {
          const s = new FakePipecatSocket();
          sockets.push(s);
          queueMicrotask(() => s.openNow());
          return s;
        },
      },
    );

    // 1. Bounded 1013 exhaustion: initial + 3 retries = 4 sockets, then clean "off" with no infinite loop
    assert.equal(await session.start(), true);
    assert.equal(sockets.length, 1);
    sockets[0]!.close(1013);
    assert.equal(session.currentPhase, "connecting");
    for (let retryIdx = 1; retryIdx <= 3; retryIdx += 1) {
      await new Promise((r) => setTimeout(r, 85));
      assert.equal(sockets.length, retryIdx + 1, `expected retry socket #${retryIdx + 1}`);
      sockets[retryIdx]!.close(1013);
    }
    assert.equal(session.currentPhase, "off", "4th consecutive 1013 must exhaust into off state");
    assert.equal(session.isActive, false);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(sockets.length, 4, "exhausted 1013 retries must not open a 5th socket");
    assert.deepEqual(errors, [], "bounded 1013 exhaustion must not surface an error event");

    // 2. Clean recovery + desiredPipelineMode preserved across 1013 retry and mid-connecting switch
    assert.equal(await session.start(), true);
    assert.equal(sockets.length, 5);
    assert.equal(session.setPipelineMode("whisper_loop"), true);
    sockets[4]!.close(1013);
    assert.equal(session.currentPhase, "connecting");
    await new Promise((r) => setTimeout(r, 95));
    assert.equal(sockets.length, 6);
    assert.equal(session.currentPhase, "listening");
    const retriedSent = sockets[5]!.sentText.map((raw) => JSON.parse(raw));
    assert.deepEqual(retriedSent[0], { type: "wire.config", sample_rate: 8_000 });
    assert.deepEqual(retriedSent[1], { type: "pipeline.mode", mode: "whisper_loop" });
    sockets[5]!.emitJson({ type: "wire.config", sample_rate: 8_000 });
    sockets[5]!.emitJson({ type: "pipeline.mode", mode: "whisper_loop" });
    assert.equal(session.mode, "whisper_loop");
    assert.deepEqual(modes, ["whisper_loop"]);

    session.stop();
  });

  it("fires onTryAgainExhausted on bounded 1013 exhaustion and preserves setWireSampleRate called mid-1013 backoff", async () => {
    const sockets: FakePipecatSocket[] = [];
    const exhaustedReasons: string[] = [];
    const errors: string[] = [];
    const session = new PipecatVoiceSession(
      {
        onTryAgainExhausted: (reason) => exhaustedReasons.push(reason),
        onError: (msg) => errors.push(msg),
      },
      {
        url: "ws://127.0.0.1:8765",
        wireSampleRate: 16_000,
        skipMic: true,
        socketFactory: () => {
          const sock = new FakePipecatSocket();
          sockets.push(sock);
          queueMicrotask(() => sock.openNow());
          return sock as unknown as PipecatSocketLike;
        },
      },
    );

    // A. Bounded 1013 exhaustion fires onTryAgainExhausted once (after off) with zero onError
    assert.equal(await session.start(), true);
    sockets[0]!.close(1013);
    for (let retryIdx = 1; retryIdx <= 3; retryIdx += 1) {
      await new Promise((r) => setTimeout(r, 85));
      sockets[retryIdx]!.close(1013);
    }
    assert.equal(session.currentPhase, "off");
    assert.equal(exhaustedReasons.length, 1);
    assert.match(exhaustedReasons[0]!, /1013/);
    assert.deepEqual(errors, []);

    // B. setWireSampleRate(8000) called during 1013 retry backoff (phase === "connecting", ws === null)
    assert.equal(await session.start(), true);
    assert.equal(sockets.length, 5);
    sockets[4]!.close(1013);
    assert.equal(session.currentPhase, "connecting");
    assert.equal(session.setWireSampleRate(8_000), true);
    assert.equal(session.wireSampleRate, 8_000);
    await new Promise((r) => setTimeout(r, 95));
    assert.equal(sockets.length, 6);
    assert.equal(session.currentPhase, "listening");
    const retriedSent = sockets[5]!.sentText.map((raw) => JSON.parse(raw));
    assert.deepEqual(retriedSent[0], { type: "wire.config", sample_rate: 8_000 });
    sockets[5]!.emitJson({ type: "wire.config", sample_rate: 8_000 });
    assert.equal(session.negotiatedSampleRate, 8_000);

    session.stop();
  });

  it("resets retry/mode/mute state and fires onTryAgainExhausted when a 1013 retry fails to connect", async () => {
    const sockets: FakePipecatSocket[] = [];
    const exhaustedReasons: string[] = [];
    const errors: string[] = [];
    let callCount = 0;

    const session = new PipecatVoiceSession(
      {
        onTryAgainExhausted: (reason) => exhaustedReasons.push(reason),
        onError: (msg) => errors.push(msg),
      },
      {
        url: "ws://127.0.0.1:8765",
        wireSampleRate: 16_000,
        skipMic: true,
        socketFactory: () => {
          const idx = callCount++;
          const sock = new FakePipecatSocket();
          sockets.push(sock);
          // Socket 0 opens (then gets 1013); socket 1 (retry #1) closes before open; socket 2 opens cleanly.
          queueMicrotask(() => {
            if (idx === 1) {
              sock.close(1006);
            } else {
              sock.openNow();
            }
          });
          return sock as unknown as PipecatSocketLike;
        },
      },
    );

    assert.equal(await session.start(), true);
    session.setMuted(true);
    sockets[0]!.close(1013);
    assert.equal(session.currentPhase, "connecting");
    assert.equal(session.setPipelineMode("whisper_loop"), false);

    // Wait for retry #1 (60 ms timer) to fire and fail before open
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(sockets.length, 2);
    assert.equal(session.currentPhase, "error");
    assert.equal(errors.length, 1);
    assert.equal(exhaustedReasons.length, 1);
    assert.equal(exhaustedReasons[0], errors[0]);
    assert.equal(session.getPublicState().muted, false);

    // Subsequent fresh start() must NOT leak stale desiredPipelineMode ("whisper_loop") or muted state
    assert.equal(await session.start(), true);
    assert.equal(sockets.length, 3);
    assert.equal(session.currentPhase, "listening");
    const freshSent = sockets[2]!.sentText.map((raw) => JSON.parse(raw));
    assert.deepEqual(freshSent, [{ type: "wire.config", sample_rate: 16_000 }]);

    session.stop();
  });

  it("guards setMuted() when inactive, preserves mute across 1013 retry backoffs, and clears mute on 1013 exhaustion", async () => {
    const sockets: FakePipecatSocket[] = [];
    const exhausted: string[] = [];
    const session = new PipecatVoiceSession(
      {
        onTryAgainExhausted: (reason) => exhausted.push(reason),
      },
      {
        url: "ws://127.0.0.1:8765",
        wireSampleRate: 16_000,
        skipMic: true,
        socketFactory: () => {
          const sock = new FakePipecatSocket();
          sockets.push(sock);
          queueMicrotask(() => sock.openNow());
          return sock as unknown as PipecatSocketLike;
        },
      },
    );

    // A. setMuted(true) while "off" must be a no-op and never leak into start()
    session.setMuted(true);
    assert.equal(session.getPublicState().muted, false);
    assert.equal(await session.start(), true);
    assert.equal(session.currentPhase, "listening");
    assert.equal(session.getPublicState().muted, false);

    // B. 1013 close -> setMuted(true) mid-backoff -> retried socket opens directly into "muted"
    sockets[0]!.close(1013);
    assert.equal(session.currentPhase, "connecting");
    session.setMuted(true);
    assert.equal(session.getPublicState().muted, true);

    await new Promise((r) => setTimeout(r, 95));
    assert.equal(sockets.length, 2);
    assert.equal(session.currentPhase, "muted");
    assert.equal(session.getPublicState().muted, true);
    assert.equal(session.sendPcm16(new Uint8Array(640)), false, "muted session must block PCM16 sends");

    // Unmuting transitions to listening and resumes PCM16 sends
    session.setMuted(false);
    assert.equal(session.currentPhase, "listening");
    assert.equal(session.getPublicState().muted, false);
    assert.equal(session.sendPcm16(new Uint8Array(640)), true);
    session.stop();

    // C. setMuted(true) mid-1013 backoff followed by 1013 exhaustion clears muted state cleanly
    assert.equal(await session.start(), true);
    const startIdx = sockets.length - 1;
    sockets[startIdx]!.close(1013);
    session.setMuted(true);
    assert.equal(session.getPublicState().muted, true);
    for (let retryIdx = 1; retryIdx <= 3; retryIdx += 1) {
      await new Promise((r) => setTimeout(r, 85));
      sockets[startIdx + retryIdx]!.close(1013);
    }
    assert.equal(session.currentPhase, "off");
    assert.equal(session.getPublicState().muted, false);
    assert.equal(exhausted.length, 1);

    // Fresh start() after exhaustion starts unmuted in "listening"
    assert.equal(await session.start(), true);
    assert.equal(session.currentPhase, "listening");
    assert.equal(session.getPublicState().muted, false);

    session.stop();
  });

  it("guards sendText(), sendBargeIn(), and notifyLocalSpeechStarted() when inactive, mid-handshake, and during 1013 retry backoff", async () => {
    const sockets: FakePipecatSocket[] = [];
    let interrupts = 0;
    let fakePlaying = true;
    let clock = 10_000;
    const playback: LivePlayback = {
      get isPlaying() {
        return fakePlaying;
      },
      async playDeltaBase64() {
        /* noop */
      },
      interrupt() {
        interrupts += 1;
        fakePlaying = false;
      },
    };

    let autoOpen = false;
    const session = new PipecatVoiceSession(
      {},
      {
        url: "ws://127.0.0.1:8765",
        wireSampleRate: 16_000,
        skipMic: true,
        playback,
        now: () => clock,
        socketFactory: () => {
          const sock = new FakePipecatSocket();
          sockets.push(sock);
          if (autoOpen) {
            queueMicrotask(() => sock.openNow());
          }
          return sock as unknown as PipecatSocketLike;
        },
      },
    );

    // A. Inactive ("off"): all three fail safely without touching playback or phase
    assert.equal(session.sendText("hello while off"), false);
    assert.equal(session.sendBargeIn("bi-off"), null);
    assert.deepEqual(session.notifyLocalSpeechStarted(), {
      cut: false,
      reason: "not_connected",
      bargeId: null,
    });
    assert.equal(session.currentPhase, "off");
    assert.equal(interrupts, 0);

    // B. Mid-handshake ("connecting" before open): fail safely without corrupting phase or playback
    const startP = session.start();
    assert.equal(session.currentPhase, "connecting");
    assert.equal(session.sendText("hello while connecting"), false);
    assert.equal(session.sendBargeIn("bi-connecting"), null);
    assert.deepEqual(session.notifyLocalSpeechStarted(), {
      cut: false,
      reason: "not_connected",
      bargeId: null,
    });
    assert.equal(session.currentPhase, "connecting");
    assert.equal(interrupts, 0);
    assert.equal(sockets[0]!.sentText.length, 0);

    // Open socket -> listening; verify sendText works
    sockets[0]!.openNow();
    assert.equal(await startP, true);
    assert.equal(session.currentPhase, "listening");
    assert.equal(session.sendText("ready turn"), true);

    // C. Mid-1013 retry backoff ("connecting", ws === null): fail safely without disrupting retry or playback
    autoOpen = true;
    fakePlaying = true;
    const interruptsBefore1013 = interrupts;
    sockets[0]!.close(1013);
    assert.equal(session.currentPhase, "connecting");
    const interruptsAfterClose = interrupts;
    assert.equal(interruptsAfterClose, interruptsBefore1013 + 1);
    fakePlaying = true; // simulate stale playback state during backoff

    assert.equal(session.sendText("hello during 1013"), false);
    assert.equal(session.sendBargeIn("bi-1013"), null);
    assert.deepEqual(session.notifyLocalSpeechStarted(), {
      cut: false,
      reason: "not_connected",
      bargeId: null,
    });
    assert.equal(session.currentPhase, "connecting");
    assert.equal(interrupts, interruptsAfterClose, "guarded calls must not interrupt playback during 1013 backoff");

    // Retry opens cleanly into listening, and cancelBudget was NOT consumed during backoff
    await new Promise((r) => setTimeout(r, 95));
    assert.equal(sockets.length, 2);
    assert.equal(session.currentPhase, "listening");

    // Verify tts.start -> notifyLocalSpeechStarted succeeds after echo guard (cancelBudget intact)
    sockets[1]!.emitJson({ type: "tts.start", utterance_id: "u-495" });
    assert.equal(session.currentPhase, "assistant_speaking");
    clock += 500;
    const speechResult = session.notifyLocalSpeechStarted();
    assert.equal(speechResult.cut, true);
    assert.ok(speechResult.bargeId !== null);
    assert.equal(session.currentPhase, "interrupted");

    session.stop();
  });

  it("releases flight gate when start() hits occupancy busy and avoids burning cancel budget on idle/echo-guard speech", async () => {
    const sockets: FakePipecatSocket[] = [];
    const notices: string[] = [];
    let clock = 5000;
    const session = new PipecatVoiceSession(
      { onNotice: (msg) => notices.push(msg) },
      {
        url: "ws://127.0.0.1:8765",
        skipMic: true,
        now: () => clock,
        socketFactory: () => {
          const s = new FakePipecatSocket();
          sockets.push(s);
          queueMicrotask(() => s.openNow());
          return s;
        },
      },
    );

    // 1. Another owner holds live-voice occupancy -> start() returns false, notifies, and MUST release flight gate
    assert.equal(acquireLiveVoiceOccupancy("other-owner-cycle570"), true);
    try {
      assert.equal(await session.start(), false);
      assert.equal(notices.length, 1);
      assert.equal(notices[0], LIVE_VOICE_BUSY_MESSAGE);
      assert.equal(sockets.length, 0);
    } finally {
      releaseLiveVoiceOccupancy("other-owner-cycle570");
    }

    // Subsequent start() must succeed cleanly once occupancy is released (flight gate not wedged)
    assert.equal(await session.start(), true);
    assert.equal(sockets.length, 1);
    assert.equal(session.currentPhase, "listening");

    // 2. Repeated notifyLocalSpeechStarted() while idle or within echo guard must NOT exhaust cancel budget
    for (let i = 0; i < 12; i += 1) {
      clock += 10;
      const r = session.notifyLocalSpeechStarted();
      assert.equal(r.cut, false);
      assert.equal(r.reason, "idle");
    }
    sockets[0]!.emitJson({ type: "tts.start", utterance_id: "u-570" });
    assert.equal(session.currentPhase, "assistant_speaking");
    for (let i = 0; i < 12; i += 1) {
      clock += 10;
      const r = session.notifyLocalSpeechStarted();
      assert.equal(r.cut, false);
      assert.equal(r.reason, "echo_guard");
    }

    // Genuine barge-in after 400ms echo guard succeeds because budget was never burned by no-ops
    clock += 500;
    const realBarge = session.notifyLocalSpeechStarted();
    assert.equal(realBarge.cut, true);
    assert.equal(realBarge.reason, "speech_started");
    assert.ok(realBarge.bargeId !== null);
    assert.equal(session.currentPhase, "interrupted");

    session.stop();
  });
});

describe("PipecatVoiceSession (live loopback against server/pipecat/ws_server.py)", () => {
  const repoRoot = process.cwd();
  const venvPython = path.join(repoRoot, "server/pipecat/.venv/bin/python");
  const wsServerPy = path.join(repoRoot, "server/pipecat/ws_server.py");
  const hasLocalPython = existsSync(venvPython) && existsSync(wsServerPy);

  async function waitForPort(port: number, timeoutMs = 15_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ok = await new Promise<boolean>((resolve) => {
        const s = net.connect(port, "127.0.0.1");
        s.once("connect", () => {
          s.destroy();
          resolve(true);
        });
        s.once("error", () => {
          s.destroy();
          resolve(false);
        });
      });
      if (ok) return true;
      await new Promise((r) => setTimeout(r, 80));
    }
    return false;
  }

  async function stopChild(proc: ReturnType<typeof spawn>) {
    proc.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      proc.once("exit", () => resolve());
      setTimeout(() => {
        proc.kill("SIGKILL");
        resolve();
      }, 3000);
    });
  }

  it(
    "completes handshake, stt.final, bargein ack (<150ms), and pipeline.mode switch over real WebSocket",
    { skip: !hasLocalPython, timeout: 15_000 },
    async () => {
      const port = await getFreePort();
      const proc = spawn(
        venvPython,
        [wsServerPy, "--host", "127.0.0.1", "--port", String(port), "--mode", "pipecat"],
        { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] },
      );

      try {
        assert.equal(await waitForPort(port, 8000), true, "ws_server.py did not open TCP port");
        const modes: PipelineMode[] = [];
        const transcripts: string[] = [];
        let lastAck: { id: string | null; ackMs: number | null } | null = null;
        let resolveFirstMode: (() => void) | null = null;
        let resolveTranscript: (() => void) | null = null;
        let resolveAck: (() => void) | null = null;
        let resolveSecondMode: (() => void) | null = null;

        const session = new PipecatVoiceSession(
          {
            onPipelineMode: (m) => {
              modes.push(m);
              if (m === "pipecat") resolveFirstMode?.();
              if (m === "whisper_loop") resolveSecondMode?.();
            },
            onUserTranscript: (t) => {
              transcripts.push(t);
              resolveTranscript?.();
            },
            onInterrupted: (info) => {
              if (info.id === "ts-e2e-bi-1") {
                lastAck = info;
                resolveAck?.();
              }
            },
          },
          { url: `ws://127.0.0.1:${port}`, wireSampleRate: 16_000, skipMic: true },
        );

        const firstModeP = new Promise<void>((r) => {
          resolveFirstMode = r;
        });
        assert.equal(await session.start(), true);
        if (!modes.includes("pipecat")) await firstModeP;
        assert.equal(modes[0], "pipecat");

        const transcriptP = new Promise<void>((r) => {
          resolveTranscript = r;
        });
        assert.equal(session.sendText("hello pipecat client"), true);
        await transcriptP;
        assert.ok(transcripts.some((t) => t.includes("hello pipecat client")));

        const ackP = new Promise<void>((r) => {
          resolveAck = r;
        });
        assert.equal(session.sendBargeIn("ts-e2e-bi-1"), "ts-e2e-bi-1");
        await ackP;
        assert.ok(lastAck);
        assert.equal(lastAck!.id, "ts-e2e-bi-1");
        assert.ok(
          lastAck!.ackMs !== null && lastAck!.ackMs < 150,
          `expected bargein ack < 150 ms, got ${lastAck!.ackMs}`,
        );

        const mode2P = new Promise<void>((r) => {
          resolveSecondMode = r;
        });
        assert.equal(session.setPipelineMode("whisper_loop"), true);
        await mode2P;
        assert.equal(session.mode, "whisper_loop");

        session.stop();
      } finally {
        await stopChild(proc);
      }
    },
  );

  it(
    "streams real local PiperTTS binary PCM16 audio and cuts mid-TTS on barge-in (--real-local)",
    { skip: !hasLocalPython, timeout: 30_000 },
    async () => {
      const port = await getFreePort();
      const proc = spawn(
        venvPython,
        [
          wsServerPy,
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--mode",
          "pipecat",
          "--real-local",
          "--no-warmup",
        ],
        {
          cwd: repoRoot,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            VS_VAD: "silero",
            VS_WHISPER_STT: "faster",
            VS_WHISPER_LLM: "llama",
            VS_WHISPER_TTS: "piper",
            VS_ECHO_GUARD: "off",
          },
        },
      );

      try {
        assert.equal(await waitForPort(port, 20_000), true, "ws_server.py --real-local did not open TCP port");
        let turn1Bytes = 0;
        let postAckBytes = 0;
        let acked = false;
        let lastAck: { id: string | null; ackMs: number | null } | null = null;
        let resolveFirstAudio: (() => void) | null = null;
        let resolveAck: (() => void) | null = null;
        let resolveRecoveryAudio: (() => void) | null = null;
        let recoveryStarted = false;
        let recoveryBytes = 0;

        const session = new PipecatVoiceSession(
          {
            onAudioChunk: (buf) => {
              if (recoveryStarted) {
                recoveryBytes += buf.byteLength;
                if (recoveryBytes > 0) resolveRecoveryAudio?.();
              } else if (acked) {
                postAckBytes += buf.byteLength;
              } else {
                turn1Bytes += buf.byteLength;
                if (turn1Bytes > 0) resolveFirstAudio?.();
              }
            },
            onInterrupted: (info) => {
              if (info.id === "ts-real-bi-1") {
                acked = true;
                lastAck = info;
                resolveAck?.();
              }
            },
          },
          { url: `ws://127.0.0.1:${port}`, wireSampleRate: 16_000, skipMic: true },
        );

        assert.equal(await session.start(), true);

        const firstAudioP = new Promise<void>((r) => {
          resolveFirstAudio = r;
        });
        assert.equal(session.sendText("Count slowly from one to fifteen in words."), true);
        await firstAudioP;
        assert.ok(turn1Bytes > 0, "expected real PiperTTS PCM16 audio bytes");

        const ackP = new Promise<void>((r) => {
          resolveAck = r;
        });
        session.sendBargeIn("ts-real-bi-1");
        await ackP;
        assert.ok(lastAck);
        assert.equal(lastAck!.id, "ts-real-bi-1");
        assert.ok(
          lastAck!.ackMs !== null && lastAck!.ackMs < 150,
          `expected real-local bargein ack < 150 ms, got ${lastAck!.ackMs}`,
        );

        // Ensure no stale audio leaks after ack
        await new Promise((r) => setTimeout(r, 150));
        assert.equal(postAckBytes, 0, `expected 0 post-ack audio bytes, got ${postAckBytes}`);

        // Verify clean recovery on Turn 2
        recoveryStarted = true;
        const recoveryP = new Promise<void>((r) => {
          resolveRecoveryAudio = r;
        });
        session.sendText("Say hello.");
        await recoveryP;
        assert.ok(recoveryBytes > 0, "expected recovery turn PCM16 audio bytes");

        session.stop();
      } finally {
        await stopChild(proc);
      }
    },
  );

  it(
    "switches wireSampleRate 16k -> 8k mid-utterance over live --real-local --hands-free WS with 0 reconnects and aligned playback rate",
    { skip: !hasLocalPython, timeout: 35_000 },
    async () => {
      const port = await getFreePort();
      const proc = spawn(
        venvPython,
        [
          wsServerPy,
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--mode",
          "pipecat",
          "--real-local",
          "--hands-free",
          "--no-warmup",
        ],
        {
          cwd: repoRoot,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            VS_VAD: "silero",
            VS_WHISPER_STT: "faster",
            VS_WHISPER_LLM: "llama",
            VS_WHISPER_TTS: "piper",
          },
        },
      );

      try {
        assert.equal(
          await waitForPort(port, 20_000),
          true,
          "ws_server.py --real-local --hands-free did not open TCP port",
        );

        let socketCount = 0;
        let phase: "pre" | "pending" | "post" | "turn2" = "pre";
        const preChunks: Array<{ bytes: number; rate: number }> = [];
        const pendingChunks: Array<{ bytes: number; rate: number }> = [];
        const postChunks: Array<{ bytes: number; rate: number }> = [];
        const turn2Chunks: Array<{ bytes: number; rate: number }> = [];
        const ackedRates: number[] = [];
        let switchSentAt = 0;
        let switchAckMs: number | null = null;
        let resolveInitialAck: (() => void) | null = null;
        let resolvePreReady: (() => void) | null = null;
        let resolveSwitchAck: (() => void) | null = null;
        let resolvePostReady: (() => void) | null = null;
        let resolveTurn2Ready: (() => void) | null = null;

        const pb = makeFakePlayback();
        let pbCountBeforeSwitch = 0;
        let pbCountAtAck = 0;

        const session = new PipecatVoiceSession(
          {
            onWireConfig: (sr) => {
              ackedRates.push(sr);
              if (sr === 16_000 && phase === "pre") {
                resolveInitialAck?.();
              } else if (sr === 8_000 && phase === "pending") {
                switchAckMs = performance.now() - switchSentAt;
                pbCountAtAck = pb.rates.length;
                phase = "post";
                resolveSwitchAck?.();
              }
            },
            onAudioChunk: (buf, sr) => {
              if (phase === "pre") {
                preChunks.push({ bytes: buf.byteLength, rate: sr });
                if (preChunks.length >= 4) resolvePreReady?.();
              } else if (phase === "pending") {
                pendingChunks.push({ bytes: buf.byteLength, rate: sr });
              } else if (phase === "post") {
                postChunks.push({ bytes: buf.byteLength, rate: sr });
                if (postChunks.length >= 4) resolvePostReady?.();
              } else if (phase === "turn2") {
                turn2Chunks.push({ bytes: buf.byteLength, rate: sr });
                if (turn2Chunks.length >= 2) resolveTurn2Ready?.();
              }
            },
          },
          {
            url: `ws://127.0.0.1:${port}`,
            wireSampleRate: 16_000,
            skipMic: true,
            playback: pb.playback,
            socketFactory: (url) => {
              socketCount += 1;
              return new WebSocket(url) as unknown as PipecatSocketLike;
            },
          },
        );

        const initialAckP = new Promise<void>((r) => {
          resolveInitialAck = r;
        });
        assert.equal(await session.start(), true);
        await initialAckP;
        assert.equal(socketCount, 1);
        assert.equal(session.negotiatedSampleRate, 16_000);

        // Start a long TTS utterance at 16 kHz
        const preReadyP = new Promise<void>((r) => {
          resolvePreReady = r;
        });
        assert.equal(
          session.sendText("Count slowly from one to twenty in full English words."),
          true,
        );
        await preReadyP;
        assert.ok(preChunks.length >= 4, "expected pre-switch 16 kHz PCM16 frames");
        assert.ok(
          preChunks.every((c) => c.rate === 16_000),
          "all pre-switch chunks must report 16000 Hz",
        );

        // Switch 16 kHz -> 8 kHz mid-utterance without reconnecting
        const switchAckP = new Promise<void>((r) => {
          resolveSwitchAck = r;
        });
        const postReadyP = new Promise<void>((r) => {
          resolvePostReady = r;
        });
        phase = "pending";
        pbCountBeforeSwitch = pb.rates.length;
        const interruptsBefore = pb.interrupts;
        switchSentAt = performance.now();
        assert.equal(session.setWireSampleRate(8_000), true);
        assert.equal(pb.interrupts, interruptsBefore + 1, "playback must interrupt immediately on wire switch");

        await switchAckP;
        assert.equal(socketCount, 1, "must stay on the same WebSocket (0 reconnects)");
        assert.equal(session.isActive, true);
        assert.equal(session.negotiatedSampleRate, 8_000);
        assert.ok(
          switchAckMs !== null && switchAckMs < 250,
          `expected mid-utterance wire.config ack < 250 ms, got ${switchAckMs}`,
        );
        assert.equal(
          pendingChunks.length,
          0,
          `expected 0 pre-ack leaked chunks, got ${pendingChunks.length}`,
        );
        assert.equal(
          pbCountAtAck,
          pbCountBeforeSwitch,
          "no stale pre-ack audio may reach playback",
        );

        // Verify post-switch audio continues streaming on the same utterance at 8 kHz
        await postReadyP;
        assert.ok(postChunks.length >= 4, "expected post-switch 8 kHz PCM16 frames");
        assert.ok(
          postChunks.every((c) => c.rate === 8_000),
          "all post-switch chunks must report 8000 Hz",
        );
        assert.ok(
          postChunks.every((c) => c.bytes === 640),
          `expected 640 B (40 ms @ 8 kHz) wire frames post-switch, got ${postChunks.map((c) => c.bytes).join(",")}`,
        );
        const postPlaybackRates = pb.rates.slice(pbCountAtAck);
        assert.ok(postPlaybackRates.length >= 4, "expected post-switch playback calls");
        assert.ok(
          postPlaybackRates.every((r) => r === 8_000),
          `all post-switch playback calls must use 8000 Hz, got ${postPlaybackRates.join(",")}`,
        );

        // Verify Turn 2 recovery at 8 kHz after barge-in on the same WebSocket
        session.sendBargeIn("ts-mid-switch-bi-1");
        phase = "turn2";
        const turn2ReadyP = new Promise<void>((r) => {
          resolveTurn2Ready = r;
        });
        assert.equal(session.sendText("Say hello."), true);
        await turn2ReadyP;
        assert.ok(turn2Chunks.length >= 2, "expected Turn 2 PCM16 frames at 8 kHz");
        assert.ok(
          turn2Chunks.every((c) => c.rate === 8_000 && c.bytes === 640),
          "Turn 2 frames must remain 640 B @ 8000 Hz",
        );
        assert.equal(socketCount, 1, "still 0 reconnects through Turn 2");
        assert.deepEqual(ackedRates, [16_000, 8_000]);

        session.stop();
      } finally {
        await stopChild(proc);
      }
    },
  );

  it(
    "ignores late post-clear stale wire.config ack over live ws_server.py --real-local --hands-free loopback",
    { skip: !hasLocalPython, timeout: 30_000 },
    async () => {
      const port = await getFreePort();
      const proc = spawn(
        venvPython,
        [
          wsServerPy,
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--mode",
          "pipecat",
          "--real-local",
          "--hands-free",
          "--no-warmup",
        ],
        {
          cwd: repoRoot,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            VS_VAD: "silero",
            VS_WHISPER_STT: "faster",
            VS_WHISPER_LLM: "llama",
            VS_WHISPER_TTS: "piper",
          },
        },
      );

      try {
        assert.equal(
          await waitForPort(port, 20_000),
          true,
          "ws_server.py --real-local --hands-free did not open TCP port",
        );

        let injectMessage: ((data: string) => void) | null = null;
        const rawServerWireAcks: number[] = [];
        const surfacedAcks: number[] = [];
        const turn2Chunks: Array<{ bytes: number; rate: number }> = [];
        let phase: "init" | "switching" | "post_stale" = "init";
        let resolveInitAck: (() => void) | null = null;
        let resolveFinal16kAck: (() => void) | null = null;
        let resolveTurn2Ready: (() => void) | null = null;

        const pb = makeFakePlayback();

        const session = new PipecatVoiceSession(
          {
            onWireConfig: (sr) => {
              surfacedAcks.push(sr);
              if (sr === 16_000 && phase === "init") {
                resolveInitAck?.();
              } else if (sr === 16_000 && phase === "switching") {
                resolveFinal16kAck?.();
              }
            },
            onAudioChunk: (buf, sr) => {
              if (phase === "post_stale") {
                turn2Chunks.push({ bytes: buf.byteLength, rate: sr });
                if (turn2Chunks.length >= 3) resolveTurn2Ready?.();
              }
            },
          },
          {
            url: `ws://127.0.0.1:${port}`,
            wireSampleRate: 16_000,
            skipMic: true,
            playback: pb.playback,
            socketFactory: (url) => {
              const realWs = new WebSocket(url);
              const msgListeners: Array<(ev: MessageEvent) => void> = [];
              realWs.addEventListener("message", (ev) => {
                if (typeof ev.data === "string") {
                  try {
                    const parsed = JSON.parse(ev.data) as { type?: string; sample_rate?: number };
                    if (parsed.type === "wire.config" && typeof parsed.sample_rate === "number") {
                      rawServerWireAcks.push(parsed.sample_rate);
                    }
                  } catch {
                    /* ignore */
                  }
                }
                for (const fn of msgListeners) fn(ev);
              });
              injectMessage = (data: string) => {
                const synthetic = { data } as MessageEvent;
                for (const fn of msgListeners) fn(synthetic);
              };
              return {
                get readyState() {
                  return realWs.readyState;
                },
                get binaryType() {
                  return realWs.binaryType;
                },
                set binaryType(v: string) {
                  realWs.binaryType = v as BinaryType;
                },
                send: (d: string | ArrayBufferLike | Blob | ArrayBufferView) => realWs.send(d),
                close: () => realWs.close(),
                addEventListener: (type: string, listener: (ev: unknown) => void) => {
                  if (type === "message") {
                    msgListeners.push(listener as (ev: MessageEvent) => void);
                  } else {
                    realWs.addEventListener(type, listener as EventListener);
                  }
                },
              };
            },
          },
        );

        const initAckP = new Promise<void>((r) => {
          resolveInitAck = r;
        });
        assert.equal(await session.start(), true);
        await initAckP;
        assert.equal(session.negotiatedSampleRate, 16_000);

        // Rapid 16k -> 8k -> 16k switch against live ws_server.py
        const final16kAckP = new Promise<void>((r) => {
          resolveFinal16kAck = r;
        });
        phase = "switching";
        assert.equal(session.setWireSampleRate(8_000), true);
        assert.equal(session.setWireSampleRate(16_000), true);
        await final16kAckP;
        assert.equal(session.negotiatedSampleRate, 16_000);
        assert.deepEqual(rawServerWireAcks, [16_000, 8_000, 16_000]);

        // Inject a late stale 8 kHz ack AFTER wireConfigPending has cleared
        assert.ok(injectMessage, "message injector must be wired");
        injectMessage!(JSON.stringify({ type: "wire.config", sample_rate: 8_000 }));
        assert.equal(session.wireSampleRate, 16_000);
        assert.equal(session.negotiatedSampleRate, 16_000);
        assert.deepEqual(surfacedAcks, [16_000, 16_000]);

        // Verify live Piper TTS turn streams cleanly at 16 kHz (1280 B frames)
        phase = "post_stale";
        const pbCountBefore = pb.rates.length;
        const turn2ReadyP = new Promise<void>((r) => {
          resolveTurn2Ready = r;
        });
        assert.equal(session.sendText("Say hello clearly."), true);
        await turn2ReadyP;
        assert.ok(turn2Chunks.length >= 3, "expected live 16 kHz PCM16 frames after stale ack");
        assert.ok(
          turn2Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
          `expected 1280 B @ 16000 Hz frames, got ${JSON.stringify(turn2Chunks)}`,
        );
        const postRates = pb.rates.slice(pbCountBefore);
        assert.ok(postRates.length >= 3 && postRates.every((r) => r === 16_000));

        session.stop();
      } finally {
        await stopChild(proc);
      }
    },
  );

  it(
    "suppresses stale whisper_loop ack during rapid mid-utterance pipecat -> whisper_loop -> pipecat switch over live ws_server.py --real-local --hands-free loopback",
    { skip: !hasLocalPython, timeout: 30_000 },
    async () => {
      const port = await getFreePort();
      const proc = spawn(
        venvPython,
        [
          wsServerPy,
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--mode",
          "pipecat",
          "--real-local",
          "--hands-free",
          "--no-warmup",
        ],
        {
          cwd: repoRoot,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            VS_VAD: "silero",
            VS_WHISPER_STT: "faster",
            VS_WHISPER_LLM: "llama",
            VS_WHISPER_TTS: "piper",
          },
        },
      );

      try {
        assert.equal(
          await waitForPort(port, 20_000),
          true,
          "ws_server.py --real-local --hands-free did not open TCP port",
        );

        const rawServerModes: string[] = [];
        const surfacedModes: PipelineMode[] = [];
        const turn1Chunks: Array<{ bytes: number; rate: number }> = [];
        const turn2Chunks: Array<{ bytes: number; rate: number }> = [];
        let phase: "init" | "turn1" | "switching" | "turn2" = "init";
        let resolveInitMode: (() => void) | null = null;
        let resolveTurn1Active: (() => void) | null = null;
        let resolveFinalPipecatAck: (() => void) | null = null;
        let resolveTurn2Ready: (() => void) | null = null;

        const pb = makeFakePlayback();

        const session = new PipecatVoiceSession(
          {
            onPipelineMode: (mode) => {
              surfacedModes.push(mode);
              if (mode === "pipecat" && phase === "init") {
                resolveInitMode?.();
              } else if (mode === "pipecat" && phase === "switching") {
                resolveFinalPipecatAck?.();
              }
            },
            onAudioChunk: (buf, sr) => {
              if (phase === "turn1") {
                turn1Chunks.push({ bytes: buf.byteLength, rate: sr });
                if (turn1Chunks.length >= 2) resolveTurn1Active?.();
              } else if (phase === "turn2") {
                turn2Chunks.push({ bytes: buf.byteLength, rate: sr });
                if (turn2Chunks.length >= 3) resolveTurn2Ready?.();
              }
            },
          },
          {
            url: `ws://127.0.0.1:${port}`,
            wireSampleRate: 16_000,
            skipMic: true,
            playback: pb.playback,
            socketFactory: (url) => {
              const realWs = new WebSocket(url);
              const msgListeners: Array<(ev: MessageEvent) => void> = [];
              realWs.addEventListener("message", (ev) => {
                if (typeof ev.data === "string") {
                  try {
                    const parsed = JSON.parse(ev.data) as { type?: string; mode?: string };
                    if (parsed.type === "pipeline.mode" && typeof parsed.mode === "string") {
                      rawServerModes.push(parsed.mode);
                    }
                  } catch {
                    /* ignore */
                  }
                }
                for (const fn of msgListeners) fn(ev);
              });
              return {
                get readyState() {
                  return realWs.readyState;
                },
                get binaryType() {
                  return realWs.binaryType;
                },
                set binaryType(v: string) {
                  realWs.binaryType = v as BinaryType;
                },
                send: (d: string | ArrayBufferLike | Blob | ArrayBufferView) => realWs.send(d),
                close: () => realWs.close(),
                addEventListener: (type: string, listener: (ev: unknown) => void) => {
                  if (type === "message") {
                    msgListeners.push(listener as (ev: MessageEvent) => void);
                  } else {
                    realWs.addEventListener(type, listener as EventListener);
                  }
                },
              };
            },
          },
        );

        const initModeP = new Promise<void>((r) => {
          resolveInitMode = r;
        });
        assert.equal(await session.start(), true);
        await initModeP;
        assert.equal(session.mode, "pipecat");

        // Start Turn 1 and wait until live Piper TTS frames are actively streaming
        phase = "turn1";
        const turn1ActiveP = new Promise<void>((r) => {
          resolveTurn1Active = r;
        });
        assert.equal(session.sendText("Count slowly from one to ten."), true);
        await turn1ActiveP;
        assert.ok(turn1Chunks.length >= 2, "expected active Turn 1 Piper TTS before rapid mode switch");

        // Fire rapid back-to-back pipecat -> whisper_loop -> pipecat mid-utterance
        const finalPipecatAckP = new Promise<void>((r) => {
          resolveFinalPipecatAck = r;
        });
        phase = "switching";
        assert.equal(session.setPipelineMode("whisper_loop"), true);
        assert.equal(session.setPipelineMode("pipecat"), true);
        await finalPipecatAckP;

        // Raw server emitted both mode acks in order, while client suppressed stale whisper_loop
        assert.deepEqual(rawServerModes, ["pipecat", "whisper_loop", "pipecat"]);
        assert.deepEqual(surfacedModes, ["pipecat", "pipecat"]);
        assert.equal(session.mode, "pipecat");

        // Verify live Piper TTS Turn 2 streams cleanly at 16 kHz (1280 B frames)
        phase = "turn2";
        const pbCountBefore = pb.rates.length;
        const turn2ReadyP = new Promise<void>((r) => {
          resolveTurn2Ready = r;
        });
        assert.equal(session.sendText("Say hello clearly."), true);
        await turn2ReadyP;
        assert.ok(turn2Chunks.length >= 3, "expected live 16 kHz PCM16 frames after rapid mode switch");
        assert.ok(
          turn2Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
          `expected 1280 B @ 16000 Hz frames, got ${JSON.stringify(turn2Chunks)}`,
        );
        const postRates = pb.rates.slice(pbCountBefore);
        assert.ok(postRates.length >= 3 && postRates.every((r) => r === 16_000));

        session.stop();
      } finally {
        await stopChild(proc);
      }
    },
  );

  it("tracks owner-scoped occupancy across start, busy rejection, and stop", async () => {
    setLiveVoiceOccupied(false);
    const notices: string[] = [];

    const first = new PipecatVoiceSession(
      {},
      {
        url: "ws://127.0.0.1:1/ws",
        skipMic: true,
        playback: makeFakePlayback().playback,
        socketFactory: () => {
          const ws = new FakePipecatSocket();
          queueMicrotask(() => ws.openNow());
          return ws;
        },
      },
    );

    const okFirst = await first.start();
    assert.equal(okFirst, true);
    assert.equal(isLiveVoiceOccupied(), true);
    const firstOwner = getLiveVoiceOccupancyOwner();
    assert.ok(firstOwner && firstOwner.startsWith("pipecat-session:"));

    const second = new PipecatVoiceSession(
      { onNotice: (m) => notices.push(m) },
      {
        url: "ws://127.0.0.1:1/ws",
        skipMic: true,
        playback: makeFakePlayback().playback,
        socketFactory: () => {
          throw new Error("should not create socket while occupied");
        },
      },
    );
    const okSecond = await second.start();
    assert.equal(okSecond, false);
    assert.ok(notices.includes(LIVE_VOICE_BUSY_MESSAGE));
    assert.equal(getLiveVoiceOccupancyOwner(), firstOwner);

    // Stopping the rejected second session must not clear the first session's occupancy.
    second.stop();
    assert.equal(isLiveVoiceOccupied(), true);
    assert.equal(getLiveVoiceOccupancyOwner(), firstOwner);

    first.stop();
    assert.equal(isLiveVoiceOccupied(), false);
    assert.equal(getLiveVoiceOccupancyOwner(), null);

    // Also respects an external owner.
    assert.equal(acquireLiveVoiceOccupancy("overlay-mic"), true);
    const okThird = await second.start();
    assert.equal(okThird, false);
    assert.equal(getLiveVoiceOccupancyOwner(), "overlay-mic");
    assert.equal(releaseLiveVoiceOccupancy("overlay-mic"), true);
  });

  it("guards constructor wireSampleRate, ignores non-object JSON frames, sanitizes non-finite/negative latency_ms, and bounds pendingBargeIns", async () => {
    const badRateSession = new PipecatVoiceSession({}, { wireSampleRate: Number.NaN });
    assert.equal(badRateSession.wireSampleRate, 16_000);
    const hugeRateSession = new PipecatVoiceSession({}, { wireSampleRate: 9_000_000 });
    assert.equal(hugeRateSession.wireSampleRate, 16_000);

    let wsRef: FakePipecatSocket | null = null;
    const partials: Array<{ text: string; lat: number | null }> = [];
    const finals: Array<{ text: string; lat: number | null }> = [];
    const serverEvents: unknown[] = [];

    const session = new PipecatVoiceSession(
      {
        onPartialTranscript: (text, lat) => partials.push({ text, lat }),
        onUserTranscript: (text, lat) => finals.push({ text, lat }),
        onServerEvent: (ev) => serverEvents.push(ev),
      },
      {
        url: "ws://127.0.0.1:1/ws",
        skipMic: true,
        playback: makeFakePlayback().playback,
        socketFactory: () => {
          wsRef = new FakePipecatSocket();
          queueMicrotask(() => wsRef!.openNow());
          return wsRef;
        },
      },
    );

    assert.equal(await session.start(), true);
    assert.ok(wsRef);

    // Valid non-object JSON payloads must be ignored cleanly without throwing or firing onServerEvent.
    wsRef!.emitJson(null);
    wsRef!.emitJson(42);
    wsRef!.emitJson("hello");
    wsRef!.emitJson([]);
    assert.equal(serverEvents.length, 0);

    // Negative or non-finite latency_ms normalizes to null.
    wsRef!.emitJson({ type: "stt.partial", text: "hi", latency_ms: -5 });
    wsRef!.emitJson({ type: "stt.final", text: "hello", latency_ms: -1 });
    wsRef!.emitJson({ type: "stt.final", text: "ok", latency_ms: 42 });
    assert.deepEqual(partials, [{ text: "hi", lat: null }]);
    assert.deepEqual(finals, [
      { text: "hello", lat: null },
      { text: "ok", lat: 42 },
    ]);

    // Unacknowledged barge-ins stay bounded (<= 64).
    for (let i = 0; i < 80; i++) {
      session.sendBargeIn(`bi-cap-${i}`);
    }
    const pendingSize = (session as unknown as { pendingBargeIns: Map<string, number> }).pendingBargeIns.size;
    assert.equal(pendingSize, 64);

    session.stop();
  });

  it("guards ws.send throws without poisoning state, catches Blob.arrayBuffer() rejections, and ignores stale tts.end", async () => {
    setLiveVoiceOccupied(false);
    let wsRef: FakePipecatSocket | null = null;
    const pb = makeFakePlayback();

    const session = new PipecatVoiceSession(
      {},
      {
        url: "ws://127.0.0.1:1/ws",
        skipMic: true,
        playback: pb.playback,
        socketFactory: () => {
          wsRef = new FakePipecatSocket();
          queueMicrotask(() => wsRef!.openNow());
          return wsRef;
        },
      },
    );

    assert.equal(await session.start(), true);
    assert.ok(wsRef);
    wsRef!.emitJson({ type: "wire.config", sample_rate: 16_000 });
    assert.equal(session.negotiatedSampleRate, 16_000);

    // Active utterance utt-2 must ignore a stale tts.end for utt-1.
    wsRef!.emitJson({ type: "tts.start", utterance_id: "utt-2" });
    assert.equal(session.currentPhase, "assistant_speaking");
    wsRef!.emitJson({ type: "tts.end", utterance_id: "utt-1" });
    assert.equal(session.currentPhase, "assistant_speaking");
    wsRef!.emitJson({ type: "tts.end", utterance_id: "utt-2" });
    assert.equal(session.currentPhase, "listening");

    // Rejecting Blob.arrayBuffer() must not cause an unhandled rejection.
    const badBlob = new Blob([new Uint8Array([1, 2])]);
    badBlob.arrayBuffer = () => Promise.reject(new Error("blob read failed"));
    wsRef!.emitBinary(badBlob as unknown as ArrayBuffer);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(session.currentPhase, "listening");

    // Synchronous ws.send() failure must return false/null and not wedge wireConfigPending or pendingBargeIns.
    wsRef!.send = () => {
      throw new Error("socket closed mid-send");
    };
    assert.equal(session.sendPcm16(new Uint8Array([0, 0])), false);
    assert.equal(session.sendText("hello"), false);
    assert.equal(session.setPipelineMode("whisper_loop"), false);
    assert.equal(session.setWireSampleRate(8_000), false);
    assert.equal(session.wireSampleRate, 16_000);
    assert.equal(session.negotiatedSampleRate, 16_000);
    assert.equal(session.sendBargeIn("bi-fail"), null);
    assert.equal(pb.interrupts >= 1, true);
    const pendingSize = (session as unknown as { pendingBargeIns: Map<string, number> }).pendingBargeIns.size;
    assert.equal(pendingSize, 0);
    assert.equal(session.currentPhase, "listening");

    session.stop();
    setLiveVoiceOccupied(false);
  });

  it("ignores inbound JSON and binary/Blob frames arriving while socket readyState is CLOSING or CLOSED", async () => {
    setLiveVoiceOccupied(false);
    let wsRef: FakePipecatSocket | null = null;
    const interrupted: Array<{ id: string | null; ackMs: number | null }> = [];
    const chunks: ArrayBuffer[] = [];
    const pb = makeFakePlayback();

    const session = new PipecatVoiceSession(
      {
        onInterrupted: (ev) => interrupted.push(ev),
        onAudioChunk: (pcm) => chunks.push(pcm),
      },
      {
        skipMic: true,
        playback: pb.playback,
        socketFactory: () => {
          wsRef = new FakePipecatSocket();
          queueMicrotask(() => wsRef!.openNow());
          return wsRef;
        },
      },
    );

    assert.equal(await session.start(), true);
    assert.ok(wsRef);
    wsRef!.emitJson({ type: "wire.config", sample_rate: 16_000 });
    assert.equal(session.sendBargeIn("bi-closing-595"), "bi-closing-595");

    // Queue an async Blob frame before closing, then transition readyState -> CLOSING (2).
    let resolveBlob!: (buf: ArrayBuffer) => void;
    const slowBlob = new Blob([new Uint8Array([1, 2, 3, 4])]);
    slowBlob.arrayBuffer = () => new Promise<ArrayBuffer>((r) => { resolveBlob = r; });
    wsRef!.emitBinary(slowBlob as unknown as ArrayBuffer);

    wsRef!.readyState = 2; // CLOSING
    wsRef!.emitJson({ type: "interrupted", id: "bi-closing-595" });
    wsRef!.emitJson({ type: "tts.start", utterance_id: "utt-closing" });
    wsRef!.emitBinary(new Uint8Array([9, 8, 7, 6]).buffer);
    resolveBlob(new Uint8Array([1, 2, 3, 4]).buffer);
    await new Promise((r) => setTimeout(r, 10));

    assert.deepEqual(interrupted, []);
    assert.deepEqual(chunks, []);
    assert.equal(pb.deltas.length, 0);

    session.stop();
    setLiveVoiceOccupied(false);
  });

  it("ignores follow-up close(1013) after pre-open error without spurious off transition or stray retry", async () => {
    setLiveVoiceOccupied(false);
    const sockets: FakePipecatSocket[] = [];
    const phases: string[] = [];
    const errors: string[] = [];

    const session = new PipecatVoiceSession(
      {
        onState: (s) => phases.push(s.phase),
        onError: (m) => errors.push(m),
      },
      {
        url: "ws://127.0.0.1:1/ws",
        skipMic: true,
        socketFactory: () => {
          const s = new FakePipecatSocket();
          sockets.push(s);
          queueMicrotask(() => {
            // Standard browser/Node WebSocket sequence on handshake failure: error followed by close
            const listeners = (s as unknown as { listeners: Map<string, Array<(e: Event) => void>> }).listeners;
            for (const fn of listeners.get("error") ?? []) fn(new Event("error"));
            s.close(1013);
          });
          return s;
        },
      },
    );

    const ok = await session.start();
    assert.equal(ok, false);
    assert.equal(session.currentPhase, "error");
    assert.equal(errors.length, 1);
    assert.deepEqual(phases, ["connecting", "error"]);

    // Wait past TRY_AGAIN_RETRY_DELAY_MS (60 ms) to prove no stray 1013 retry timer resurrected the session.
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(sockets.length, 1);
    assert.equal(session.currentPhase, "error");

    session.stop();
    setLiveVoiceOccupied(false);
  });

  it("aborts pending mic.start() and cleanly executes 1013 retry when socket closes mid-mic-setup", async () => {
    setLiveVoiceOccupied(false);
    const origNavDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const origAudioCtxDescriptor = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");

    let gumCallCount = 0;
    let resolveSlowGum!: (stream: MediaStream) => void;
    let stoppedTracks = 0;

    const fakeStream = () =>
      ({
        getTracks: () => [
          {
            stop: () => {
              stoppedTracks += 1;
            },
            addEventListener() {},
            removeEventListener() {},
          },
        ],
      }) as unknown as MediaStream;

    class FakeAudioContext {
      sampleRate = 16_000;
      state = "running";
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        return { onaudioprocess: null, connect() {}, disconnect() {} };
      }
      createGain() {
        return { gain: { value: 0 }, connect() {}, disconnect() {} };
      }
      destination = {};
      resume() {
        return Promise.resolve();
      }
      close() {
        this.state = "closed";
        return Promise.resolve();
      }
    }

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: () => {
            gumCallCount += 1;
            if (gumCallCount === 1) {
              return new Promise<MediaStream>((resolve) => {
                resolveSlowGum = resolve;
              });
            }
            return Promise.resolve(fakeStream());
          },
        },
      },
    });
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      value: FakeAudioContext,
    });

    try {
      const sockets: FakePipecatSocket[] = [];
      const pb = makeFakePlayback();
      const session = new PipecatVoiceSession(
        {},
        {
          url: "ws://127.0.0.1:1/ws",
          skipMic: false,
          playback: pb.playback,
          socketFactory: () => {
            const s = new FakePipecatSocket();
            sockets.push(s);
            queueMicrotask(() => {
              s.openNow();
              if (sockets.length === 1) {
                // Close with 1013 after open while mic.start() is still awaiting getUserMedia
                setTimeout(() => s.close(1013), 10);
              }
            });
            return s;
          },
        },
      );

      const started = await session.start();
      assert.equal(started, true, "1013 close during mic setup should schedule retry and return true");
      assert.equal(session.currentPhase, "connecting");
      assert.equal(sockets.length, 1);

      // Wait for retry timer (60 ms) to open socket 2 while first getUserMedia is still unresolved!
      await new Promise((r) => setTimeout(r, 130));
      assert.equal(sockets.length, 2, "1013 retry must not be dropped by in-flight gate");
      assert.equal(session.currentPhase, "listening");

      // Resolving the orphaned first getUserMedia later must stop its track cleanly and not disrupt socket 2.
      resolveSlowGum(fakeStream());
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(stoppedTracks >= 1, true);
      assert.equal(session.currentPhase, "listening");

      session.stop();
    } finally {
      if (origNavDescriptor) {
        Object.defineProperty(globalThis, "navigator", origNavDescriptor);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
      if (origAudioCtxDescriptor) {
        Object.defineProperty(globalThis, "AudioContext", origAudioCtxDescriptor);
      } else {
        delete (globalThis as { AudioContext?: unknown }).AudioContext;
      }
      setLiveVoiceOccupied(false);
    }
  });

  it("drops stale async Blob audio whose decode finishes after barge-in+interrupted or setWireSampleRate+wire.config", async () => {
    setLiveVoiceOccupied(false);
    let wsRef: FakePipecatSocket | null = null;
    const chunks: ArrayBuffer[] = [];
    const pb = makeFakePlayback();

    const session = new PipecatVoiceSession(
      {
        onAudioChunk: (pcm) => chunks.push(pcm),
      },
      {
        url: "ws://127.0.0.1:1/ws",
        skipMic: true,
        playback: pb.playback,
        socketFactory: () => {
          wsRef = new FakePipecatSocket();
          queueMicrotask(() => wsRef!.openNow());
          return wsRef;
        },
      },
    );

    assert.equal(await session.start(), true);
    assert.ok(wsRef);
    wsRef!.emitJson({ type: "wire.config", sample_rate: 16_000 });
    wsRef!.emitJson({ type: "tts.start", utterance_id: "utt-a" });

    // 1. Queue a slow Blob, then barge-in AND receive interrupted ack (which clears dropAudioUntilNextTurn).
    let resolveStaleBargeBlob!: (buf: ArrayBuffer) => void;
    const staleBargeBlob = new Blob([new Uint8Array([1, 2, 3, 4])]);
    staleBargeBlob.arrayBuffer = () =>
      new Promise<ArrayBuffer>((r) => {
        resolveStaleBargeBlob = r;
      });
    wsRef!.emitBinary(staleBargeBlob as unknown as ArrayBuffer);

    const biId = session.sendBargeIn("bi-epoch-1");
    assert.equal(biId, "bi-epoch-1");
    wsRef!.emitJson({ type: "interrupted", id: "bi-epoch-1" });
    assert.equal(session.currentPhase, "listening");

    resolveStaleBargeBlob(new Uint8Array([1, 2, 3, 4]).buffer);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(chunks.length, 0, "stale pre-barge-in Blob must be dropped even after interrupted ack");
    assert.equal(pb.deltas.length, 0);

    // 2. Queue a slow Blob at 16 kHz, then switch wire sample rate to 8 kHz AND receive wire.config ack.
    let resolveStaleRateBlob!: (buf: ArrayBuffer) => void;
    const staleRateBlob = new Blob([new Uint8Array([5, 6, 7, 8])]);
    staleRateBlob.arrayBuffer = () =>
      new Promise<ArrayBuffer>((r) => {
        resolveStaleRateBlob = r;
      });
    wsRef!.emitBinary(staleRateBlob as unknown as ArrayBuffer);

    assert.equal(session.setWireSampleRate(8_000), true);
    wsRef!.emitJson({ type: "wire.config", sample_rate: 8_000 });
    assert.equal(session.negotiatedSampleRate, 8_000);

    resolveStaleRateBlob(new Uint8Array([5, 6, 7, 8]).buffer);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(chunks.length, 0, "stale pre-rate-switch Blob must be dropped even after wire.config ack");
    assert.equal(pb.deltas.length, 0);

    // Fresh binary frame at 8 kHz still plays normally.
    wsRef!.emitBinary(new Uint8Array([9, 10, 11, 12]).buffer);
    assert.equal(chunks.length, 1);
    assert.equal(pb.deltas.length, 1);
    assert.equal(pb.rates[0], 8_000);

    session.stop();
    setLiveVoiceOccupied(false);
  });

  it("ignores stale in-flight tts.start, stt.partial, and stt.final phase clobbers while explicit barge-in ack is pending (cycle 619)", async () => {
    setLiveVoiceOccupied(false);
    let wsRef: FakePipecatSocket | null = null;
    const pb = makeFakePlayback();
    const audioChunks: ArrayBuffer[] = [];

    const session = new PipecatVoiceSession(
      {
        onAudioChunk: (pcm) => audioChunks.push(pcm),
      },
      {
        url: "ws://127.0.0.1:1/ws",
        skipMic: true,
        playback: pb.playback,
        socketFactory: () => {
          wsRef = new FakePipecatSocket();
          queueMicrotask(() => wsRef!.openNow());
          return wsRef;
        },
      },
    );

    assert.equal(await session.start(), true);
    assert.ok(wsRef);

    // Assistant starts speaking, then user triggers explicit barge-in.
    wsRef!.emitJson({ type: "tts.start", utterance_id: "u-old-1" });
    assert.equal(session.currentPhase, "assistant_speaking");
    const bargeId = session.sendBargeIn("bi-619");
    assert.equal(bargeId, "bi-619");
    assert.equal(session.currentPhase, "interrupted");

    // Stale in-flight tts.start + binary PCM16 + stt.partial + stt.final arriving before interrupted ack
    // must NOT re-open audio playback or clobber phase out of interrupted.
    wsRef!.emitJson({ type: "tts.start", utterance_id: "u-old-2" });
    assert.equal(session.currentPhase, "interrupted");
    wsRef!.emitBinary(new Uint8Array([1, 2, 3, 4]).buffer);
    assert.equal(audioChunks.length, 0);
    assert.equal(pb.deltas.length, 0);

    wsRef!.emitJson({ type: "stt.partial", text: "stale partial" });
    assert.equal(session.currentPhase, "interrupted");
    wsRef!.emitJson({ type: "stt.final", text: "stale final" });
    assert.equal(session.currentPhase, "interrupted");

    // Once server acknowledges the explicit barge-in, the next turn's tts.start + audio flow normally.
    wsRef!.emitJson({ type: "interrupted", id: "bi-619" });
    assert.equal(session.currentPhase, "listening");
    wsRef!.emitJson({ type: "tts.start", utterance_id: "u-fresh" });
    assert.equal(session.currentPhase, "assistant_speaking");
    wsRef!.emitBinary(new Uint8Array([5, 6, 7, 8]).buffer);
    assert.equal(audioChunks.length, 1);
    assert.equal(pb.deltas.length, 1);

    session.stop();
    setLiveVoiceOccupied(false);
  });

  it("guards blank/invalid config deps, runtime sendText/setPipelineMode/sendWireConfig/sendPcm16 inputs, and resets level on mute (cycle 660)", async () => {
    setLiveVoiceOccupied(false);
    let capturedUrl = "";
    let wsRef: FakePipecatSocket | null = null;
    const states: Array<{ phase: string; level: number; muted: boolean }> = [];
    const pb = makeFakePlayback();

    const session = new PipecatVoiceSession(
      {
        onState: (s) => states.push({ phase: s.phase, level: s.level, muted: s.muted }),
      },
      {
        url: "   ",
        connectTimeoutMs: Number.NaN,
        echoGuardMs: -50,
        skipMic: true,
        playback: pb.playback,
        socketFactory: (url) => {
          capturedUrl = url;
          wsRef = new FakePipecatSocket();
          queueMicrotask(() => wsRef!.openNow());
          return wsRef;
        },
      },
    );

    assert.equal(await session.start(), true);
    assert.equal(capturedUrl, "ws://127.0.0.1:8765");
    assert.ok(wsRef);

    // Non-string sendText, invalid pipeline.mode, non-finite/out-of-range sendWireConfig, and 0-byte sendPcm16 must return false without throwing or sending.
    const sentBefore = wsRef!.sentText.length + wsRef!.sentBinary.length;
    assert.equal(session.sendText(null as unknown as string), false);
    assert.equal(session.sendText(123 as unknown as string), false);
    assert.equal(session.setPipelineMode("bogus_mode" as unknown as "pipecat"), false);
    assert.equal(session.sendWireConfig(Number.NaN), false);
    assert.equal(session.sendWireConfig(0), false);
    assert.equal(session.sendWireConfig(999_999), false);
    assert.equal(session.sendPcm16(new Uint8Array(0)), false);
    assert.equal(session.sendPcm16(null as unknown as ArrayBuffer), false);
    assert.equal(wsRef!.sentText.length + wsRef!.sentBinary.length, sentBefore);

    // Invalid setPipelineMode must NOT have poisoned requestedPipelineMode: server announcements still apply.
    wsRef!.emitJson({ type: "pipeline.mode", mode: "whisper_loop" });
    assert.equal(session.mode, "whisper_loop");

    // Simulate non-zero mic level, then mute -> level immediately drops to 0.
    (session as unknown as { handleMicLevel: (lvl: number) => void }).handleMicLevel(0.75);
    assert.ok(session.getPublicState().level > 0);
    session.setMuted(true);
    assert.equal(session.getPublicState().level, 0);
    assert.equal(session.currentPhase, "muted");

    // Late handleMicLevel after stop() must not emit a non-zero level while off.
    session.stop();
    const statesAfterStop = states.length;
    (session as unknown as { handleMicLevel: (lvl: number) => void }).handleMicLevel(0.9);
    assert.equal(states.length, statesAfterStop);
    assert.equal(session.getPublicState().level, 0);
    setLiveVoiceOccupied(false);
  });

  it("normalizes blank/whitespace sendBargeIn IDs and resyncs phase if ws.send fails during barge-in (cycle 660)", async () => {
    setLiveVoiceOccupied(false);
    let wsRef: FakePipecatSocket | null = null;
    const pb = makeFakePlayback();

    const session = new PipecatVoiceSession(
      {},
      {
        url: "ws://127.0.0.1:1/ws",
        skipMic: true,
        playback: pb.playback,
        socketFactory: () => {
          wsRef = new FakePipecatSocket();
          queueMicrotask(() => wsRef!.openNow());
          return wsRef;
        },
      },
    );

    assert.equal(await session.start(), true);
    assert.ok(wsRef);

    // Empty/whitespace barge-in ID must auto-generate a non-empty ID so interrupted ack clears pendingBargeIns cleanly.
    wsRef!.emitJson({ type: "tts.start", utterance_id: "u-660-1" });
    assert.equal(session.currentPhase, "assistant_speaking");
    const generatedId = session.sendBargeIn("   ");
    assert.ok(generatedId && generatedId.startsWith("bi-"), `expected generated bi-* id, got ${generatedId}`);
    assert.equal(session.currentPhase, "interrupted");
    wsRef!.emitJson({ type: "interrupted", id: generatedId, source: "client" });
    assert.equal(session.currentPhase, "listening");
    wsRef!.emitJson({ type: "tts.start", utterance_id: "u-660-2" });
    assert.equal(session.currentPhase, "assistant_speaking");

    // If ws.send throws during sendBargeIn, playback is cut and phase returns to listening instead of sticking in assistant_speaking.
    const origSend = wsRef!.send.bind(wsRef!);
    wsRef!.send = () => {
      throw new Error("socket send failed");
    };
    const failedBarge = session.sendBargeIn("bi-fail-660");
    assert.equal(failedBarge, null);
    assert.equal(session.currentPhase, "listening");
    wsRef!.send = origSend;

    session.stop();
    setLiveVoiceOccupied(false);
  });

  it("handles null handlers/deps, boolean mute coercion, and throwing playback.interrupt on close (cycle 675)", async () => {
    setLiveVoiceOccupied(false);

    // Null handlers and null deps construct cleanly with default wireSampleRate (16000).
    const nullSession = new PipecatVoiceSession(
      null as unknown as Parameters<typeof PipecatVoiceSession>[0],
      null as unknown as Parameters<typeof PipecatVoiceSession>[1],
    );
    assert.equal(nullSession.wireSampleRate, 16000);
    assert.doesNotThrow(() => nullSession.stop());

    // Throwing playback.interrupt during post-open close must not prevent clean transition to error.
    let wsRef: FakePipecatSocket | null = null;
    const pb = makeFakePlayback();
    pb.playback.interrupt = () => {
      throw new Error("AudioContext already closed");
    };
    const throwingPlaybackSession = new PipecatVoiceSession(
      {},
      {
        url: "ws://127.0.0.1:1/ws",
        skipMic: true,
        playback: pb.playback,
        socketFactory: () => {
          wsRef = new FakePipecatSocket();
          queueMicrotask(() => wsRef!.openNow());
          return wsRef;
        },
      },
    );

    assert.equal(await throwingPlaybackSession.start(), true);
    // Non-boolean truthy/falsy values passed to setMuted coerce strictly to boolean.
    throwingPlaybackSession.setMuted(1 as unknown as boolean);
    assert.equal(throwingPlaybackSession.getPublicState().muted, true);
    assert.equal(throwingPlaybackSession.currentPhase, "muted");
    throwingPlaybackSession.setMuted(0 as unknown as boolean);
    assert.equal(throwingPlaybackSession.getPublicState().muted, false);
    assert.equal(throwingPlaybackSession.currentPhase, "listening");

    assert.doesNotThrow(() => wsRef!.close(1006));
    assert.equal(throwingPlaybackSession.currentPhase, "off");
    throwingPlaybackSession.stop();
    setLiveVoiceOccupied(false);
  });
  it("guards PCM16 alignment, re-entrant stop(), sync-throwing playback, empty utterance_id, hostile binaryType & bad clock (cycle 688)", async () => {
    setLiveVoiceOccupied(false);

    let wsRef: FakePipecatSocket | null = null;
    const chunks: ArrayBuffer[] = [];
    const pb = makeFakePlayback();
    let syncThrow = true;
    const played: Array<{ b64: string; sr: number | undefined }> = [];
    pb.playback.playDeltaBase64 = (b64: string, sr?: number) => {
      if (syncThrow) {
        throw new Error("sync playback failure");
      }
      played.push({ b64, sr });
      return Promise.resolve();
    };

    let badClock = true;
    let stopOnNextAudio = false;
    let stopOnNextEvent = false;
    const session = new PipecatVoiceSession(
      {
        onAudioChunk: (buf) => {
          chunks.push(buf);
          if (stopOnNextAudio) {
            stopOnNextAudio = false;
            session.stop();
          }
        },
        onServerEvent: () => {
          if (stopOnNextEvent) {
            stopOnNextEvent = false;
            session.stop();
          }
        },
      },
      {
        url: "ws://127.0.0.1:1/ws",
        skipMic: true,
        playback: pb.playback,
        now: () => {
          if (badClock) return Number.NaN;
          throw new Error("clock exploded");
        },
        socketFactory: () => {
          wsRef = new FakePipecatSocket();
          Object.defineProperty(wsRef, "binaryType", {
            get: () => "arraybuffer",
            set: () => {
              throw new Error("read-only binaryType");
            },
            configurable: true,
          });
          queueMicrotask(() => wsRef!.openNow());
          return wsRef;
        },
      },
    );

    assert.equal(await session.start(), true);
    assert.equal(session.currentPhase, "listening");

    // Outbound sendPcm16: rejects <2 bytes & invalid types, trims odd byteLength to even PCM16 boundary.
    assert.equal(session.sendPcm16(new Uint8Array([0x01])), false);
    assert.equal(session.sendPcm16(new ArrayBuffer(1)), false);
    assert.equal(session.sendPcm16("not-pcm" as unknown as ArrayBuffer), false);
    assert.equal(wsRef!.sentBinary.length, 0);
    assert.equal(session.sendPcm16(new Uint8Array([1, 2, 3, 4, 5])), true);
    assert.equal(wsRef!.sentBinary[0]!.byteLength, 4);
    assert.equal(session.sendPcm16(new ArrayBuffer(7)), true);
    assert.equal(wsRef!.sentBinary[1]!.byteLength, 6);

    // Inbound binary: drops 1-byte frame, trims odd 5-byte frame to 4 bytes, survives sync-throwing playback & NaN clock.
    wsRef!.emitBinary(new Uint8Array([0xaa]).buffer);
    assert.equal(chunks.length, 0);
    wsRef!.emitBinary(new Uint8Array([10, 20, 30, 40, 50]).buffer);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]!.byteLength, 4);
    assert.equal(session.currentPhase, "assistant_speaking");

    // Empty utterance_id in tts.start normalizes to null so a subsequent tts.end with non-empty id still ends speaking.
    badClock = false; // now() throws -> falls back to performance.now()
    wsRef!.emitJson({ type: "tts.start", utterance_id: "" });
    assert.equal(session.currentPhase, "assistant_speaking");
    wsRef!.emitJson({ type: "tts.end", utterance_id: "u-real" });
    assert.equal(session.currentPhase, "listening");

    // Re-entrant stop() inside onAudioChunk must prevent playback from being called after stop().
    syncThrow = false;
    stopOnNextAudio = true;
    wsRef!.emitBinary(new Uint8Array([1, 2, 3, 4]).buffer);
    assert.equal(session.currentPhase, "off");
    assert.equal(played.length, 0);

    // Restart and verify re-entrant stop() inside onServerEvent does not resurrect phase to assistant_speaking.
    assert.equal(await session.start(), true);
    stopOnNextEvent = true;
    wsRef!.emitJson({ type: "tts.start", utterance_id: "u-2" });
    assert.equal(session.currentPhase, "off");

    session.stop();
    setLiveVoiceOccupied(false);
  });

  it("hardens single-read hostile/flipping deps & handlers, bounded payloads, and frozen snapshots (cycle 710)", async () => {
    setLiveVoiceOccupied(false);
    let wsRef: FakePipecatSocket | null = null;
    let urlReads = 0;
    let nowReads = 0;
    let echoGuardReads = 0;
    let playbackReads = 0;
    let factoryReads = 0;
    let clockMs = 1000;
    let capturedUrl = "";
    const interruptedPayloads: Array<{ id: string | null; ackMs: number | null }> = [];
    const chunks: ArrayBuffer[] = [];

    const hostilePlayback: LivePlayback = {
      speaker: { dispose: () => { throw new Error("boom"); } } as unknown as LivePlayback["speaker"],
      get isPlaying(): boolean {
        throw new Error("hostile isPlaying getter");
      },
      playDeltaBase64: () => {
        throw new Error("hostile playDeltaBase64");
      },
      interrupt: () => {
        throw new Error("hostile interrupt");
      },
    };

    const hostileDeps = {} as Record<string, unknown>;
    Object.defineProperty(hostileDeps, "wireSampleRate", {
      get: () => {
        throw new Error("hostile wireSampleRate");
      },
    });
    Object.defineProperty(hostileDeps, "url", {
      get: () => {
        urlReads += 1;
        return urlReads === 1 ? "ws://127.0.0.1:8765/custom" : "ws://evil.invalid";
      },
    });
    Object.defineProperty(hostileDeps, "now", {
      get: () => {
        nowReads += 1;
        return nowReads % 2 === 1 ? () => clockMs : null;
      },
    });
    Object.defineProperty(hostileDeps, "echoGuardMs", {
      get: () => {
        echoGuardReads += 1;
        return echoGuardReads === 1 ? 0 : 99_999;
      },
    });
    Object.defineProperty(hostileDeps, "playback", {
      get: () => {
        playbackReads += 1;
        return playbackReads === 1 ? hostilePlayback : undefined;
      },
    });
    Object.defineProperty(hostileDeps, "skipMic", {
      get: () => true,
    });
    Object.defineProperty(hostileDeps, "socketFactory", {
      get: () => {
        factoryReads += 1;
        if (factoryReads !== 1) return null;
        return (url: string) => {
          capturedUrl = url;
          wsRef = new FakePipecatSocket();
          queueMicrotask(() => wsRef!.openNow());
          return wsRef;
        };
      },
    });

    const hostileHandlers = {
      onState: () => {
        throw new Error("throwing consumer onState");
      },
      onServerEvent: () => {
        throw new Error("throwing consumer onServerEvent");
      },
      onAudioChunk: (pcm: ArrayBuffer) => {
        chunks.push(pcm);
        throw new Error("throwing consumer onAudioChunk");
      },
      onInterrupted: (info: { id: string | null; ackMs: number | null }) => {
        interruptedPayloads.push(info);
        throw new Error("throwing consumer onInterrupted");
      },
    };

    const session = new PipecatVoiceSession(hostileHandlers, hostileDeps as never);
    // Throwing wireSampleRate getter falls back cleanly to default
    assert.equal(session.wireSampleRate, DEFAULT_PIPECAT_SAMPLE_RATE);

    // Frozen public state snapshot
    const initialSnap = session.getPublicState();
    assert.equal(Object.isFrozen(initialSnap), true);

    assert.equal(await session.start(), true);
    assert.equal(capturedUrl, "ws://127.0.0.1:8765/custom");
    assert.equal(urlReads, 1);
    assert.equal(playbackReads, 1);
    assert.equal(factoryReads, 1);
    assert.equal(session.currentPhase, "listening");

    // Bounded sendText (> 32768 chars rejected) & bounded sendPcm16 (> 1 MiB rejected)
    const sentBefore = wsRef!.sentText.length;
    assert.equal(session.sendText("x".repeat(32_769)), false);
    assert.equal(wsRef!.sentText.length, sentBefore);
    assert.equal(session.sendText("hello bounded"), true);
    assert.equal(wsRef!.sentText.length, sentBefore + 1);
    assert.equal(session.sendPcm16(new Uint8Array(1_048_578)), false);

    // Oversized inbound JSON (> 65536 chars) and oversized inbound binary (> 1 MiB) are dropped
    wsRef!.emitJson({ type: "stt.partial", text: "z".repeat(65_540) });
    wsRef!.emitBinary(new ArrayBuffer(1_048_578));
    assert.equal(chunks.length, 0);

    // Normal inbound binary survives throwing onAudioChunk and hostile playback
    wsRef!.emitBinary(new Uint8Array([1, 2, 3, 4]).buffer);
    assert.equal(chunks.length, 1);
    assert.equal(session.currentPhase, "assistant_speaking");

    // notifyLocalSpeechStarted single-reads echoGuardMs, survives hostile playback.isPlaying, returns frozen snapshot
    clockMs = 1500;
    const cutoff = session.notifyLocalSpeechStarted();
    assert.equal(Object.isFrozen(cutoff), true);
    assert.equal(cutoff.cut, true);
    assert.equal(echoGuardReads, 1);
    assert.equal(session.currentPhase, "interrupted");

    // Bounded sendBargeIn ID (> 256 chars truncated to 256)
    const longId = "b".repeat(400);
    const sentBargeId = session.sendBargeIn(longId);
    assert.equal(sentBargeId?.length, 256);

    // Interrupted event delivers frozen payload and survives throwing onInterrupted
    wsRef!.emitJson({ type: "interrupted", id: sentBargeId });
    assert.equal(interruptedPayloads.length, 1);
    assert.equal(Object.isFrozen(interruptedPayloads[0]), true);

    // Oversized deps.url (> 2048 chars) falls back to DEFAULT_PIPECAT_WS_URL
    session.stop();
    let fallbackUrl = "";
    const session2 = new PipecatVoiceSession(
      {},
      {
        url: "ws://127.0.0.1:8765/" + "a".repeat(2100),
        skipMic: true,
        socketFactory: (u) => {
          fallbackUrl = u;
          const sock = new FakePipecatSocket();
          queueMicrotask(() => sock.openNow());
          return sock;
        },
      },
    );
    assert.equal(await session2.start(), true);
    assert.equal(fallbackUrl, DEFAULT_PIPECAT_WS_URL);
    session2.stop();
    setLiveVoiceOccupied(false);
  });

  it("skips playback when onAudioChunk or onState synchronously triggers barge-in or wire rate switch (cycle 745)", async () => {
    setLiveVoiceOccupied(false);

    // Case A: onAudioChunk triggers sendBargeIn() synchronously -> playback must NOT receive that chunk
    const playedA: Array<{ b64: string; sr: number }> = [];
    let wsA: FakePipecatSocket | null = null;
    const sessionA = new PipecatVoiceSession(
      {
        onAudioChunk: () => {
          sessionA.sendBargeIn("sync-bi");
        },
      },
      {
        skipMic: true,
        playback: {
          playDeltaBase64: (b64: string, sr: number) => {
            playedA.push({ b64, sr });
          },
          interrupt: () => {},
          dispose: () => {},
          get isPlaying() {
            return false;
          },
        } as unknown as LivePlayback,
        socketFactory: () => {
          wsA = new FakePipecatSocket();
          queueMicrotask(() => wsA!.openNow());
          return wsA;
        },
      },
    );
    assert.equal(await sessionA.start(), true);
    wsA!.emitBinary(new Uint8Array([1, 2, 3, 4]).buffer);
    assert.equal(playedA.length, 0);
    assert.equal(sessionA.currentPhase, "interrupted");
    sessionA.stop();

    // Case B: onAudioChunk triggers setWireSampleRate(8000) -> old 16k chunk must NOT be played at 8k
    const playedB: Array<{ b64: string; sr: number }> = [];
    let wsB: FakePipecatSocket | null = null;
    const sessionB = new PipecatVoiceSession(
      {
        onAudioChunk: () => {
          sessionB.setWireSampleRate(8_000);
        },
      },
      {
        skipMic: true,
        wireSampleRate: 16_000,
        playback: {
          playDeltaBase64: (b64: string, sr: number) => {
            playedB.push({ b64, sr });
          },
          interrupt: () => {},
          dispose: () => {},
          get isPlaying() {
            return false;
          },
        } as unknown as LivePlayback,
        socketFactory: () => {
          wsB = new FakePipecatSocket();
          queueMicrotask(() => wsB!.openNow());
          return wsB;
        },
      },
    );
    assert.equal(await sessionB.start(), true);
    wsB!.emitBinary(new Uint8Array([5, 6, 7, 8]).buffer);
    assert.equal(playedB.length, 0);
    assert.equal(sessionB.wireSampleRate, 8_000);
    sessionB.stop();

    // Case C: onState("assistant_speaking") triggers sendBargeIn() -> neither onAudioChunk nor playback runs
    const playedC: Array<{ b64: string; sr: number }> = [];
    let chunksC = 0;
    let wsC: FakePipecatSocket | null = null;
    const sessionC = new PipecatVoiceSession(
      {
        onState: (st) => {
          if (st.phase === "assistant_speaking") {
            sessionC.sendBargeIn("state-bi");
          }
        },
        onAudioChunk: () => {
          chunksC++;
        },
      },
      {
        skipMic: true,
        playback: {
          playDeltaBase64: (b64: string, sr: number) => {
            playedC.push({ b64, sr });
          },
          interrupt: () => {},
          dispose: () => {},
          get isPlaying() {
            return false;
          },
        } as unknown as LivePlayback,
        socketFactory: () => {
          wsC = new FakePipecatSocket();
          queueMicrotask(() => wsC!.openNow());
          return wsC;
        },
      },
    );
    assert.equal(await sessionC.start(), true);
    wsC!.emitBinary(new Uint8Array([9, 10, 11, 12]).buffer);
    assert.equal(chunksC, 0);
    assert.equal(playedC.length, 0);
    assert.equal(sessionC.currentPhase, "interrupted");
    sessionC.stop();
    setLiveVoiceOccupied(false);
  });

  it("hardens constructor/playback array rejection, hostile global WebSocket/AudioContext getters, and pre-trim scan bounds (cycle 763)", async () => {
    setLiveVoiceOccupied(false);

    // 1. Constructor rejects array handlers & array deps cleanly
    const arrSession = new PipecatVoiceSession(
      [] as unknown as Record<string, never>,
      [] as unknown as Record<string, never>,
    );
    assert.equal(arrSession.currentPhase, "off");
    assert.equal(arrSession.wireSampleRate, DEFAULT_PIPECAT_SAMPLE_RATE);

    // 2. Hostile globalThis.AudioContext getter & array depPlayback do not crash start()
    const origAudioDesc = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
    const origWsDesc = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
    try {
      Object.defineProperty(globalThis, "AudioContext", {
        configurable: true,
        get() {
          throw new Error("hostile AudioContext getter");
        },
      });

      let ws: FakePipecatSocket | null = null;
      const arrPlayback = Object.assign([] as unknown[], {
        isPlaying: true,
        interrupt: () => {
          throw new Error("array playback should not be used");
        },
      }) as unknown as LivePlayback;

      // Oversized padded URL falls back to DEFAULT_PIPECAT_WS_URL without scanning huge string
      const paddedUrl = " ".repeat(MAX_PIPECAT_WS_URL_SCAN_LEN + 10) + "ws://127.0.0.1:9999";
      let capturedUrl = "";
      const session = new PipecatVoiceSession(
        {},
        {
          url: paddedUrl,
          skipMic: true,
          playback: arrPlayback,
          socketFactory: (u) => {
            capturedUrl = u;
            ws = new FakePipecatSocket();
            queueMicrotask(() => ws!.openNow());
            return ws;
          },
        },
      );
      assert.equal(await session.start(), true);
      assert.equal(capturedUrl, DEFAULT_PIPECAT_WS_URL);

      // Oversized text rejected before trim()
      const hugeText = " ".repeat(MAX_PIPECAT_TEXT_SCAN_LEN + 5) + "hi";
      assert.equal(session.sendText(hugeText), false);

      // Oversized barge-in id is sliced safely before trim()
      const hugeBargeId = "b".repeat(MAX_PIPECAT_BARGE_IN_ID_SCAN_LEN + 100);
      const sentId = session.sendBargeIn(hugeBargeId);
      assert.ok(sentId !== null && sentId.length <= 256);

      session.stop();

      // 3. Hostile globalThis.WebSocket getter fails start() cleanly with bounded error message
      Object.defineProperty(globalThis, "WebSocket", {
        configurable: true,
        get() {
          throw new Error("hostile WebSocket getter");
        },
      });
      const errors: string[] = [];
      const wsFailSession = new PipecatVoiceSession(
        { onError: (m) => errors.push(m) },
        { skipMic: true },
      );
      assert.equal(await wsFailSession.start(), false);
      assert.ok(errors.length >= 1);
      assert.ok(errors[0].length <= MAX_PIPECAT_ERROR_LEN);
      wsFailSession.stop();
    } finally {
      if (origAudioDesc) {
        Object.defineProperty(globalThis, "AudioContext", origAudioDesc);
      } else {
        delete (globalThis as Record<string, unknown>).AudioContext;
      }
      if (origWsDesc) {
        Object.defineProperty(globalThis, "WebSocket", origWsDesc);
      } else {
        delete (globalThis as Record<string, unknown>).WebSocket;
      }
      setLiveVoiceOccupied(false);
    }
  });
});
