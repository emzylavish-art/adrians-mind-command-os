import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import {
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

  close() {
    this.readyState = 3;
    for (const fn of this.listeners.get("close") ?? []) fn(new Event("close"));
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
  const playback: LivePlayback = {
    async playDeltaBase64(b64: string) {
      playing = true;
      deltas.push(b64);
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
});
