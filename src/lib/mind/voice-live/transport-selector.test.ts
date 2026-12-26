import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  VoiceTransportController,
  createSafeVoiceSecretMinter,
  resolveInitialLiveVoiceConfig,
  createSessionConfigCoordinator,
  isValidPipecatWireSampleRate,
  pipelineModeBadge,
  MAX_PIPECAT_WS_URL_LEN,
  MAX_PIPECAT_WS_URL_SCAN_LEN,
  MAX_VOICE_SECRET_TOKEN_LEN,
  MAX_TRANSPORT_ERROR_MESSAGE_LEN,
  probePipecatWsHealth,
  sanitizePipecatWsUrl,
  PIPELINE_MODE_STORAGE_KEY,
  PIPECAT_WS_URL_STORAGE_KEY,
  PIPECAT_WIRE_SAMPLE_RATE_STORAGE_KEY,
  readStoredPipelineMode,
  writeStoredPipelineMode,
  readStoredPipecatWsUrl,
  writeStoredPipecatWsUrl,
  readStoredPipecatWireSampleRate,
  writeStoredPipecatWireSampleRate,
  transportForPipelineMode,
  type PipecatSessionLike,
  type XaiSessionLike,
  type VoiceTransportResolution,
  createLatestWinsConfigLane,
} from "./transport-selector.ts";
import { DEFAULT_PIPECAT_WS_URL, type PipelineMode, type PipecatSessionHandlers } from "./pipecat-session.ts";
import type { LiveSessionHandlers } from "./live-session.ts";
import { LiveSpeakerGain } from "./speaker-gain.ts";
import {
  acquireLiveVoiceOccupancy,
  getLiveVoiceOccupancyOwner,
  isLiveVoiceOccupied,
  releaseLiveVoiceOccupancy,
  setLiveVoiceOccupied,
} from "./occupancy.ts";

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function makeFakePipecat(
  handlers: PipecatSessionHandlers,
  opts: { startOk?: boolean; failMsg?: string } = {},
): PipecatSessionLike & {
  calls: string[];
  modeSwitches: PipelineMode[];
  sentTexts: string[];
  mutedValue: boolean;
} {
  let active = false;
  let currentMode: PipelineMode = "pipecat";
  const calls: string[] = [];
  const modeSwitches: PipelineMode[] = [];
  const sentTexts: string[] = [];
  const fake = {
    calls,
    modeSwitches,
    sentTexts,
    mutedValue: false,
    get isActive() {
      return active;
    },
    get mode() {
      return currentMode;
    },
    get currentPhase() {
      return active ? ("listening" as const) : ("off" as const);
    },
    async start() {
      calls.push("start");
      if (opts.startOk === false) {
        if (opts.failMsg) handlers.onError?.(opts.failMsg);
        return false;
      }
      active = true;
      handlers.onState?.({
        phase: "listening",
        uiAttr: "listening",
        label: "Listening",
        level: 0,
        muted: false,
        error: null,
        active: true,
        modeBadge: "Direct",
      });
      return true;
    },
    stop() {
      calls.push("stop");
      active = false;
      handlers.onState?.({
        phase: "off",
        uiAttr: "off",
        label: "Off",
        level: 0,
        muted: false,
        error: null,
        active: false,
        modeBadge: "Direct",
      });
    },
    setMuted(next: boolean) {
      calls.push(`setMuted:${next}`);
      fake.mutedValue = next;
    },
    sendText(text: string) {
      sentTexts.push(text);
      return active;
    },
    setPipelineMode(mode: PipelineMode) {
      currentMode = mode;
      modeSwitches.push(mode);
      handlers.onPipelineMode?.(mode);
      return active;
    },
    sendBargeIn(id?: string) {
      calls.push(`bargein:${id ?? ""}`);
      return id ?? "bi-1";
    },
  };
  return fake;
}

function makeFakeXai(
  handlers: LiveSessionHandlers,
  speaker: LiveSpeakerGain,
): XaiSessionLike & { calls: string[]; sentTexts: string[] } {
  let active = false;
  const calls: string[] = [];
  const sentTexts: string[] = [];
  return {
    speaker,
    calls,
    sentTexts,
    get isActive() {
      return active;
    },
    get lastTranscript() {
      return "xai transcript";
    },
    async pressMic() {
      calls.push("pressMic");
      active = true;
    },
    async start() {
      calls.push("start");
      active = true;
      handlers.onState?.({
        phase: "listening",
        uiAttr: "listening",
        label: "Listening",
        level: 0,
        muted: false,
        error: null,
        active: true,
        modeBadge: "Direct",
      });
    },
    end(notice?: string) {
      calls.push("end");
      active = false;
      if (notice) handlers.onNotice?.(notice);
    },
    toggleMute() {
      calls.push("toggleMute");
    },
    sendText(text: string) {
      sentTexts.push(text);
      return active;
    },
    attachImageContext(_jpegBase64: string, caption?: string) {
      calls.push(`attachImage:${caption ?? ""}`);
      if (caption?.trim()) sentTexts.push(`(Attached image) ${caption.trim()}`);
      return { native: false, note: "xai fallback" };
    },
  };
}

describe("transport-selector storage & helpers", () => {
  it("reads, writes, and sanitizes pipeline mode and Pipecat WS URL", () => {
    const store = makeMemoryStorage();
    assert.equal(readStoredPipelineMode(store), "xai_realtime");
    writeStoredPipelineMode("pipecat", store);
    assert.equal(store.getItem(PIPELINE_MODE_STORAGE_KEY), "pipecat");
    assert.equal(readStoredPipelineMode(store), "pipecat");
    store.setItem(PIPELINE_MODE_STORAGE_KEY, "bogus");
    assert.equal(readStoredPipelineMode(store, "whisper_loop"), "whisper_loop");

    assert.equal(readStoredPipecatWsUrl(store), DEFAULT_PIPECAT_WS_URL);
    writeStoredPipecatWsUrl("wss://voice.example/ws", store);
    assert.equal(store.getItem(PIPECAT_WS_URL_STORAGE_KEY), "wss://voice.example/ws");
    assert.equal(readStoredPipecatWsUrl(store), "wss://voice.example/ws");
    store.setItem(PIPECAT_WS_URL_STORAGE_KEY, "http://not-a-ws");
    assert.equal(readStoredPipecatWsUrl(store), DEFAULT_PIPECAT_WS_URL);

    assert.equal(transportForPipelineMode("pipecat"), "pipecat");
    assert.equal(transportForPipelineMode("whisper_loop"), "pipecat");
    assert.equal(transportForPipelineMode("xai_realtime"), "xai_realtime");
  });
});

describe("VoiceTransportController", () => {
  it("starts Pipecat primary, supports in-place whisper_loop switch, mute, sendText, and transcripts", async () => {
    let pipecatFake!: ReturnType<typeof makeFakePipecat>;
    let pipecatHandlers!: PipecatSessionHandlers;
    const resolutions: VoiceTransportResolution[] = [];
    const transcripts: string[] = [];
    const speaker = new LiveSpeakerGain(0.8);

    const ctrl = new VoiceTransportController(
      {
        onTransportChange: (r) => resolutions.push(r),
        onUserTranscript: (t) => transcripts.push(t),
      },
      {
        pipelineMode: "pipecat",
        speaker,
        mintSecret: async () => ({ ok: false, error: "unused" }),
        createPipecatSession: (h) => {
          pipecatHandlers = h;
          pipecatFake = makeFakePipecat(h, { startOk: true });
          return pipecatFake;
        },
        createXaiSession: (h) => makeFakeXai(h, speaker),
      },
    );

    await ctrl.pressMic();
    assert.equal(ctrl.isActive, true);
    assert.equal(ctrl.transport, "pipecat");
    assert.equal(ctrl.mode, "pipecat");
    assert.equal(ctrl.resolution.fallbackReason, null);

    // Runtime in-place switch to whisper_loop does NOT stop/restart the WS
    const res = await ctrl.setPipelineMode("whisper_loop");
    assert.equal(res.activeMode, "whisper_loop");
    assert.equal(res.transport, "pipecat");
    assert.deepEqual(pipecatFake.modeSwitches, ["whisper_loop"]);
    assert.equal(pipecatFake.calls.filter((c) => c === "stop").length, 0);

    // pressMic while active toggles mute; sendText routes to Pipecat
    await ctrl.pressMic();
    assert.equal(pipecatFake.mutedValue, true);
    assert.equal(ctrl.sendText("hello pipecat"), true);
    assert.deepEqual(pipecatFake.sentTexts, ["hello pipecat"]);

    pipecatHandlers.onUserTranscript?.("test utterance", 120);
    assert.deepEqual(transcripts, ["test utterance"]);
    assert.equal(ctrl.lastTranscript, "test utterance");

    ctrl.end("done");
    assert.equal(ctrl.isActive, false);
    assert.ok(resolutions.length >= 2);
  });

  it("falls back honestly from Pipecat to xAI Realtime when allowFallback is true", async () => {
    let xaiFake!: ReturnType<typeof makeFakeXai>;
    const resolutions: VoiceTransportResolution[] = [];
    const notices: string[] = [];
    const errors: string[] = [];
    const speaker = new LiveSpeakerGain(1);

    const ctrl = new VoiceTransportController(
      {
        onTransportChange: (r) => resolutions.push(r),
        onNotice: (m) => notices.push(m),
        onError: (e) => errors.push(e),
      },
      {
        pipelineMode: "pipecat",
        allowFallback: true,
        speaker,
        mintSecret: async () => ({ ok: true, value: "tok", expiresAt: 0 }),
        createPipecatSession: (h) =>
          makeFakePipecat(h, {
            startOk: false,
            failMsg: "Pipecat WebSocket failed to connect (ws://127.0.0.1:8765)",
          }),
        createXaiSession: (h) => {
          xaiFake = makeFakeXai(h, speaker);
          return xaiFake;
        },
      },
    );

    await ctrl.start();
    assert.equal(ctrl.isActive, true);
    assert.equal(ctrl.transport, "xai_realtime");
    assert.equal(ctrl.mode, "xai_realtime");
    assert.equal(ctrl.resolution.requestedMode, "pipecat");
    assert.match(ctrl.resolution.fallbackReason ?? "", /Pipecat WebSocket failed to connect/);
    assert.equal(errors.length, 0);
    assert.ok(notices.some((n) => n.includes("falling back to xAI Realtime")));
    assert.deepEqual(xaiFake.calls, ["start"]);
    assert.equal(resolutions.at(-1)?.transport, "xai_realtime");
    ctrl.end();
  });

  it("surfaces Pipecat error without silent fallback when allowFallback is false", async () => {
    let xaiCreated = false;
    const errors: string[] = [];
    const speaker = new LiveSpeakerGain(1);

    const ctrl = new VoiceTransportController(
      {
        onError: (e) => errors.push(e),
      },
      {
        pipelineMode: "pipecat",
        allowFallback: false,
        speaker,
        mintSecret: async () => ({ ok: true, value: "tok", expiresAt: 0 }),
        createPipecatSession: (h) =>
          makeFakePipecat(h, {
            startOk: false,
            failMsg: "Pipecat connection timed out (ws)",
          }),
        createXaiSession: (h) => {
          xaiCreated = true;
          return makeFakeXai(h, speaker);
        },
      },
    );

    await ctrl.start();
    assert.equal(ctrl.isActive, false);
    assert.equal(xaiCreated, false);
    assert.equal(ctrl.resolution.fallbackReason, null);
    assert.deepEqual(errors, ["Pipecat connection timed out (ws)"]);
  });

  it("switches cleanly across transports (pipecat -> xai_realtime -> whisper_loop)", async () => {
    let pipecatFake!: ReturnType<typeof makeFakePipecat>;
    let xaiFake!: ReturnType<typeof makeFakeXai>;
    const speaker = new LiveSpeakerGain(1);

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        speaker,
        mintSecret: async () => ({ ok: true, value: "tok", expiresAt: 0 }),
        createPipecatSession: (h) => {
          pipecatFake = makeFakePipecat(h, { startOk: true });
          return pipecatFake;
        },
        createXaiSession: (h) => {
          xaiFake = makeFakeXai(h, speaker);
          return xaiFake;
        },
      },
    );

    await ctrl.start();
    assert.equal(ctrl.transport, "pipecat");

    const toXai = await ctrl.setPipelineMode("xai_realtime");
    assert.equal(toXai.transport, "xai_realtime");
    assert.equal(toXai.activeMode, "xai_realtime");
    assert.ok(pipecatFake.calls.includes("stop"));
    assert.ok(xaiFake.calls.includes("start"));

    const toWhisper = await ctrl.setPipelineMode("whisper_loop");
    assert.equal(toWhisper.transport, "pipecat");
    assert.equal(toWhisper.activeMode, "whisper_loop");
    assert.ok(xaiFake.calls.includes("end"));
    assert.ok(pipecatFake.modeSwitches.includes("whisper_loop"));

    ctrl.end();
  });

  it("exposes pipelineModeBadge and attachImageContext across transports", async () => {
    assert.equal(pipelineModeBadge("pipecat"), "Pipecat");
    assert.equal(pipelineModeBadge("whisper_loop"), "Whisper");
    assert.equal(pipelineModeBadge("xai_realtime"), "Direct");

    let pipecatFake!: ReturnType<typeof makeFakePipecat>;
    let xaiFake!: ReturnType<typeof makeFakeXai>;
    const speaker = new LiveSpeakerGain(1);

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        speaker,
        mintSecret: async () => ({ ok: true, value: "tok", expiresAt: 0 }),
        createPipecatSession: (h) => {
          pipecatFake = makeFakePipecat(h, { startOk: true });
          return pipecatFake;
        },
        createXaiSession: (h) => {
          xaiFake = makeFakeXai(h, speaker);
          return xaiFake;
        },
      },
    );

    await ctrl.start();
    const res1 = ctrl.attachImageContext("abc", "Whiteboard photo");
    assert.equal(res1.native, false);
    assert.deepEqual(pipecatFake.sentTexts, ["(Attached image) Whiteboard photo"]);
    assert.equal(ctrl.sendBargeIn("bi-unit"), "bi-unit");

    await ctrl.setPipelineMode("xai_realtime");
    const res2 = ctrl.attachImageContext("def", "Chart");
    assert.equal(res2.native, false);
    assert.ok(xaiFake.calls.includes("attachImage:Chart"));
    assert.equal(ctrl.sendBargeIn("bi-xai"), null);

    ctrl.end();
  });

  it("updates Pipecat WS URL at runtime and reconnects active Pipecat session cleanly", async () => {
    const createdUrls: string[] = [];
    const fakes: ReturnType<typeof makeFakePipecat>[] = [];
    const speaker = new LiveSpeakerGain(1);

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        pipecatWsUrl: "ws://127.0.0.1:8765/ws",
        speaker,
        mintSecret: async () => ({ ok: true, value: "tok", expiresAt: 0 }),
        createPipecatSession: (h, d) => {
          createdUrls.push(d.url ?? "");
          const fake = makeFakePipecat(h, { startOk: true });
          fakes.push(fake);
          return fake;
        },
        createXaiSession: (h) => makeFakeXai(h, speaker),
      },
    );

    assert.equal(ctrl.pipecatWsUrl, "ws://127.0.0.1:8765/ws");
    await ctrl.start();
    assert.deepEqual(createdUrls, ["ws://127.0.0.1:8765/ws"]);

    const updated = await ctrl.setPipecatWsUrl("  ws://127.0.0.1:9765/ws  ");
    assert.equal(updated, "ws://127.0.0.1:9765/ws");
    assert.equal(ctrl.pipecatWsUrl, "ws://127.0.0.1:9765/ws");
    assert.ok(fakes[0].calls.includes("stop"));
    assert.deepEqual(createdUrls, ["ws://127.0.0.1:8765/ws", "ws://127.0.0.1:9765/ws"]);
    assert.equal(ctrl.isActive, true);

    ctrl.end();
  });

  it("tracks negotiatedWireSampleRate and resets on rate switch, URL switch, disconnect, and end", async () => {
    const history: (number | null)[] = [];
    const handlersList: Array<Parameters<NonNullable<ConstructorParameters<typeof VoiceTransportController>[1]["createPipecatSession"]>>[0]> = [];
    const ctrl = new VoiceTransportController(
      {
        onNegotiatedWireSampleRateChange: (sr) => history.push(sr),
      },
      {
        pipelineMode: "pipecat",
        wireSampleRate: 16_000,
        mintSecret: async () => ({ ok: false, error: "unused" }),
        createPipecatSession: (handlers) => {
          handlersList.push(handlers);
          return makeFakePipecat(handlers, { startOk: true });
        },
      },
    );

    assert.equal(ctrl.negotiatedWireSampleRate, null);
    await ctrl.start();
    assert.equal(ctrl.negotiatedWireSampleRate, null);

    // Server acks 16 kHz
    handlersList[0]!.onWireConfig?.(16_000);
    assert.equal(ctrl.negotiatedWireSampleRate, 16_000);

    // Switching wire sample rate resets negotiated rate until new server ack arrives
    await ctrl.setWireSampleRate(8_000);
    assert.equal(ctrl.negotiatedWireSampleRate, null);
    handlersList[1]!.onWireConfig?.(8_000);
    assert.equal(ctrl.negotiatedWireSampleRate, 8_000);

    // Switching WS URL resets negotiated rate
    await ctrl.setPipecatWsUrl("ws://127.0.0.1:9876/ws");
    assert.equal(ctrl.negotiatedWireSampleRate, null);
    handlersList[2]!.onWireConfig?.(8_000);
    assert.equal(ctrl.negotiatedWireSampleRate, 8_000);

    // Unexpected disconnect (active: false) resets negotiated rate
    handlersList[2]!.onState?.({
      active: false,
      phase: "idle",
      uiAttr: "off",
      label: "Off",
      level: 0,
      muted: false,
      error: null,
      modeBadge: "Pipecat",
    });
    assert.equal(ctrl.negotiatedWireSampleRate, null);

    // Ack again then explicit end() resets negotiated rate
    handlersList[2]!.onWireConfig?.(8_000);
    assert.equal(ctrl.negotiatedWireSampleRate, 8_000);
    ctrl.end();
    assert.equal(ctrl.negotiatedWireSampleRate, null);

    assert.deepEqual(history, [16_000, null, 8_000, null, 8_000, null, 8_000, null]);
  });

  it("cancels in-flight Pipecat handshake cleanly on end(), setPipelineMode(), and setPipecatWsUrl() without spurious fallback or errors", async () => {
    const errors: string[] = [];
    const notices: string[] = [];
    const xaiCalls: string[] = [];
    const createdUrls: string[] = [];
    const deferredStarts: Array<{
      url: string;
      handlers: PipecatSessionHandlers;
      resolve: (ok: boolean) => void;
      stopped: boolean;
    }> = [];

    const ctrl = new VoiceTransportController(
      {
        onError: (m) => errors.push(m),
        onNotice: (m) => notices.push(m),
      },
      {
        pipelineMode: "pipecat",
        pipecatWsUrl: "ws://127.0.0.1:8765/ws",
        allowFallback: true,
        mintSecret: async () => ({ ok: false, error: "unused" }),
        createPipecatSession: (handlers, deps) => {
          const url = deps.url ?? "";
          createdUrls.push(url);
          let active = false;
          let entry: (typeof deferredStarts)[number] | null = null;
          return {
            get isActive() {
              return active;
            },
            get mode() {
              return "pipecat" as const;
            },
            get currentPhase() {
              return active ? ("connecting" as const) : ("off" as const);
            },
            start() {
              active = true;
              handlers.onState?.({
                phase: "connecting",
                uiAttr: "connecting",
                label: "Connecting",
                level: 0,
                muted: false,
                error: null,
                active: true,
                modeBadge: "Direct",
              });
              return new Promise<boolean>((resolve) => {
                entry = { url, handlers, resolve, stopped: false };
                deferredStarts.push(entry);
              });
            },
            stop() {
              active = false;
              if (entry && !entry.stopped) {
                entry.stopped = true;
                entry.resolve(false);
              }
            },
            setMuted() {},
            sendText() {
              return false;
            },
            setPipelineMode() {
              return false;
            },
            sendBargeIn() {
              return null;
            },
          };
        },
        createXaiSession: (handlers, deps) => {
          const x = makeFakeXai(handlers, deps.speaker!);
          const origStart = x.start.bind(x);
          x.start = async () => {
            xaiCalls.push("start");
            return origStart();
          };
          return x;
        },
      },
    );

    // (a) end() while connecting must NOT trigger allowFallback -> xai_realtime or error/notice
    const p1 = ctrl.start();
    assert.equal(deferredStarts.length, 1);
    assert.equal(ctrl.isActive, true);
    ctrl.end();
    await p1;
    assert.equal(xaiCalls.length, 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(notices, []);
    assert.equal(ctrl.transport, "pipecat");

    // (b) setPipelineMode("xai_realtime") while connecting must start xAI exactly once with no fallback notice
    const p2 = ctrl.start();
    assert.equal(deferredStarts.length, 2);
    const modeRes = await ctrl.setPipelineMode("xai_realtime");
    await p2;
    assert.equal(modeRes.transport, "xai_realtime");
    assert.equal(modeRes.fallbackReason, null);
    assert.equal(xaiCalls.length, 1);
    assert.deepEqual(errors, []);
    assert.deepEqual(notices, []);
    ctrl.end();

    // (c) setPipecatWsUrl() while connecting must cancel old URL cleanly, ignore stale session callbacks, and connect to new URL without xAI fallback
    await ctrl.setPipelineMode("pipecat");
    const p3 = ctrl.start();
    assert.equal(deferredStarts.length, 3);
    const switchP = ctrl.setPipecatWsUrl("ws://127.0.0.1:8766/ws");
    assert.equal(deferredStarts.length, 4);
    // Late error from superseded session #3 must be ignored
    deferredStarts[2]!.handlers.onError?.("stale session #3 error");
    // Resolve new URL session #4 as connected
    deferredStarts[3]!.resolve(true);
    await Promise.all([p3, switchP]);
    assert.equal(ctrl.pipecatWsUrl, "ws://127.0.0.1:8766/ws");
    assert.equal(ctrl.transport, "pipecat");
    assert.equal(xaiCalls.length, 1);
    assert.deepEqual(errors, []);
    assert.deepEqual(notices, []);
    assert.deepEqual(createdUrls, ["ws://127.0.0.1:8765/ws", "ws://127.0.0.1:8766/ws"]);

    ctrl.end();
  });
});

describe("VoiceTransportController (live loopback against server/pipecat/ws_server.py)", () => {
  const repoRoot = process.cwd();
  const venvPython = path.join(repoRoot, "server/pipecat/.venv/bin/python");
  const wsServerPy = path.join(repoRoot, "server/pipecat/ws_server.py");
  const hasLocalPython = existsSync(venvPython) && existsSync(wsServerPy);

  async function findFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        srv.close(() => resolve(port));
      });
      srv.on("error", reject);
    });
  }

  async function waitForPort(port: number, timeoutMs = 20_000): Promise<boolean> {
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
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  }

  it("connects to --real-local, switches in-place to whisper_loop, streams PiperTTS PCM16, and honors barge-in + Turn 2 recovery", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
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
      const ready = await waitForPort(port, 20_000);
      assert.equal(ready, true, "ws_server.py --real-local failed to listen on ephemeral port");

      let turn1Bytes = 0;
      let postAckBytes = 0;
      let recoveryBytes = 0;
      let acked = false;
      let recoveryStarted = false;
      let lastAck: { id: string | null; ackMs: number | null } | null = null;
      let resolveFirstAudio: (() => void) | null = null;
      let resolveAck: (() => void) | null = null;
      let resolveRecovery: (() => void) | null = null;
      let resolveWhisperAck: (() => void) | null = null;
      let sawModeSwitchInterrupt = false;
      const resolutions: VoiceTransportResolution[] = [];

      const ctrl = new VoiceTransportController(
        {
          onTransportChange: (r) => {
            resolutions.push(r);
            if (sawModeSwitchInterrupt && r.activeMode === "whisper_loop") {
              resolveWhisperAck?.();
            }
          },
          onAudioChunk: (buf) => {
            if (recoveryStarted) {
              recoveryBytes += buf.byteLength;
              if (recoveryBytes > 0) resolveRecovery?.();
            } else if (acked) {
              postAckBytes += buf.byteLength;
            } else {
              turn1Bytes += buf.byteLength;
              if (turn1Bytes > 0) resolveFirstAudio?.();
            }
          },
          onInterrupted: (info) => {
            if (info.id === null) {
              sawModeSwitchInterrupt = true;
            }
            if (info.id === "ctrl-real-bi-1") {
              acked = true;
              lastAck = info;
              resolveAck?.();
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}`,
          allowFallback: false,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          pipecatDeps: { wireSampleRate: 16_000, skipMic: true },
        },
      );

      await ctrl.start();
      assert.equal(ctrl.isActive, true);
      assert.equal(ctrl.transport, "pipecat");
      assert.equal(ctrl.mode, "pipecat");

      // In-place switch to whisper_loop over the live WebSocket and wait for server ack
      const whisperAckP = new Promise<void>((r) => {
        resolveWhisperAck = r;
      });
      const switched = await ctrl.setPipelineMode("whisper_loop");
      assert.equal(switched.activeMode, "whisper_loop");
      assert.equal(switched.transport, "pipecat");
      assert.equal(ctrl.isActive, true);
      await whisperAckP;

      // Turn 1: stream real PiperTTS PCM16 audio
      const firstAudioP = new Promise<void>((r) => {
        resolveFirstAudio = r;
      });
      assert.equal(ctrl.sendText("Count slowly from one to twelve in words."), true);
      await firstAudioP;
      assert.ok(turn1Bytes > 0, "expected real PiperTTS PCM16 audio bytes");

      // Barge-in mid-TTS and measure real ack latency
      const ackP = new Promise<void>((r) => {
        resolveAck = r;
      });
      assert.equal(ctrl.sendBargeIn("ctrl-real-bi-1"), "ctrl-real-bi-1");
      await ackP;
      assert.ok(lastAck);
      assert.equal(lastAck!.id, "ctrl-real-bi-1");
      assert.ok(
        lastAck!.ackMs !== null && lastAck!.ackMs < 150,
        `expected barge-in ack < 150 ms, got ${lastAck!.ackMs}`,
      );

      // Verify zero stale post-ack audio leaks
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(postAckBytes, 0, `expected 0 post-ack stale bytes, got ${postAckBytes}`);

      // Turn 2 recovery
      recoveryStarted = true;
      const recoveryP = new Promise<void>((r) => {
        resolveRecovery = r;
      });
      assert.equal(ctrl.sendText("Say ready."), true);
      await recoveryP;
      assert.ok(recoveryBytes > 0, "expected Turn 2 recovery audio bytes");
      assert.ok(resolutions.some((r) => r.activeMode === "whisper_loop"));

      ctrl.end();
      assert.equal(ctrl.isActive, false);
    } finally {
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("reports honest fallbackReason when Pipecat port is unreachable and allowFallback is true", async () => {
    const closedPort = await findFreePort();
    let xaiFake!: ReturnType<typeof makeFakeXai>;
    const notices: string[] = [];
    const errors: string[] = [];
    const speaker = new LiveSpeakerGain(1);

    const ctrl = new VoiceTransportController(
      {
        onNotice: (m) => notices.push(m),
        onError: (e) => errors.push(e),
      },
      {
        pipelineMode: "pipecat",
        pipecatWsUrl: `ws://127.0.0.1:${closedPort}`,
        allowFallback: true,
        speaker,
        mintSecret: async () => ({ ok: true, value: "tok", expiresAt: 0 }),
        pipecatDeps: { skipMic: true, connectTimeoutMs: 1500 },
        createXaiSession: (h) => {
          xaiFake = makeFakeXai(h, speaker);
          return xaiFake;
        },
      },
    );

    await ctrl.start();
    assert.equal(ctrl.isActive, true);
    assert.equal(ctrl.transport, "xai_realtime");
    assert.equal(ctrl.mode, "xai_realtime");
    assert.equal(ctrl.resolution.requestedMode, "pipecat");
    assert.ok(
      ctrl.resolution.fallbackReason && ctrl.resolution.fallbackReason.length > 0,
      `expected non-empty fallbackReason, got ${ctrl.resolution.fallbackReason}`,
    );
    assert.equal(errors.length, 0);
    assert.ok(notices.some((n) => n.includes("falling back to xAI Realtime")));
    assert.deepEqual(xaiFake.calls, ["start"]);

    ctrl.end();
  });

  it("probePipecatWsHealth measures real WS reachability against live ws_server.py and rejects unreachable/invalid URLs", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    // Invalid scheme rejected immediately
    const invalid = await probePipecatWsHealth("http://127.0.0.1:8765/ws");
    assert.equal(invalid.ok, false);
    if (!invalid.ok) {
      assert.match(invalid.error, /ws:\/\//i);
    }

    // Unreachable local port fails honestly
    const closedPort = await findFreePort();
    const closedRes = await probePipecatWsHealth(`ws://127.0.0.1:${closedPort}/ws`, {
      timeoutMs: 1_500,
    });
    assert.equal(closedRes.ok, false);

    // Live stub ws_server.py responds with ok: true and measured latencyMs
    const port = await findFreePort();
    const proc = spawn(
      venvPython,
      [wsServerPy, "--host", "127.0.0.1", "--port", String(port)],
      { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] },
    );
    try {
      const ready = await waitForPort(port, 15_000);
      assert.equal(ready, true, "ws_server.py did not bind in time");
      const okRes = await probePipecatWsHealth(`ws://127.0.0.1:${port}/ws`, {
        timeoutMs: 3_000,
      });
      assert.equal(okRes.ok, true, `expected health ok, got ${JSON.stringify(okRes)}`);
      if (okRes.ok) {
        assert.equal(okRes.url, `ws://127.0.0.1:${port}/ws`);
        assert.ok(okRes.latencyMs >= 0 && okRes.latencyMs < 3_000);
      }
    } finally {
      proc.kill("SIGTERM");
    }
  });

  it("streams 8 kHz narrowband PCM16 over simulated phone-4G jitter, propagates 8 kHz playback rate, and honors sub-1s barge-in + Turn 2 recovery", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
    const proc = spawn(
      venvPython,
      [
        wsServerPy,
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--mode",
        "whisper_loop",
        "--real-local",
        "--wire-sample-rate",
        "8000",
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

    // Deterministic seeded PRNG for loopback-emulated 4G phone jitter (25..55 ms one-way)
    let seed = 467;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };

    // TCP/WebSocket-accurate FIFO jitter proxy (preserves stream order while adding 25..55 ms one-way jitter)
    const jitterSocketFactory = (url: string) => {
      const real = new WebSocket(url);
      real.binaryType = "arraybuffer";
      const timers = new Set<ReturnType<typeof setTimeout>>();
      const sendQueue: Array<() => void> = [];
      const recvQueue: Array<() => void> = [];
      let nextSendAt = 0;
      let nextRecvAt = 0;
      const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
        const queue = dir === "send" ? sendQueue : recvQueue;
        queue.push(fn);
        const now = performance.now();
        const target = now + nextJitterMs();
        const deliverAt =
          dir === "send"
            ? (nextSendAt = Math.max(nextSendAt, target))
            : (nextRecvAt = Math.max(nextRecvAt, target));
        const delay = Math.max(0, Math.ceil(deliverAt - now));
        const id = setTimeout(() => {
          timers.delete(id);
          const nextFn = queue.shift();
          nextFn?.();
        }, delay);
        timers.add(id);
      };
      return {
        get readyState() {
          return real.readyState;
        },
        get binaryType() {
          return real.binaryType;
        },
        set binaryType(v: string) {
          real.binaryType = v as BinaryType;
        },
        send(data: string | ArrayBuffer | Uint8Array) {
          scheduleFifo(() => {
            if (real.readyState === WebSocket.OPEN) {
              real.send(data);
            }
          }, "send");
        },
        close(code?: number, reason?: string) {
          for (const id of timers) clearTimeout(id);
          timers.clear();
          real.close(code, reason);
        },
        addEventListener(type: string, listener: (ev: MessageEvent | Event) => void) {
          if (type === "message") {
            real.addEventListener("message", (ev) => {
              scheduleFifo(() => listener(ev), "recv");
            });
          } else {
            real.addEventListener(type, listener as EventListener);
          }
        },
      };
    };

    try {
      const ready = await waitForPort(port, 20_000);
      assert.equal(ready, true, "ws_server.py --real-local --wire-sample-rate 8000 failed to listen");

      let turn1Bytes = 0;
      let postAckBytes = 0;
      let recoveryBytes = 0;
      let acked = false;
      let recoveryStarted = false;
      let lastAck: { id: string | null; ackMs: number | null } | null = null;
      const chunkRates = new Set<number>();
      const playbackRates: (number | undefined)[] = [];
      let playbackInterrupts = 0;
      let resolveFirstAudio: (() => void) | null = null;
      let resolveAck: (() => void) | null = null;
      let resolveRecovery: (() => void) | null = null;

      const fakePlayback = {
        speaker: new LiveSpeakerGain(1),
        isPlaying: false,
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          playbackRates.push(sampleRate);
          this.isPlaying = true;
        },
        interrupt() {
          playbackInterrupts += 1;
          this.isPlaying = false;
        },
        reset() {
          this.isPlaying = false;
        },
      };

      const ctrl = new VoiceTransportController(
        {
          onAudioChunk: (buf, sampleRate) => {
            chunkRates.add(sampleRate);
            if (recoveryStarted) {
              recoveryBytes += buf.byteLength;
              if (recoveryBytes > 0) resolveRecovery?.();
            } else if (acked) {
              postAckBytes += buf.byteLength;
            } else {
              turn1Bytes += buf.byteLength;
              if (turn1Bytes > 0) resolveFirstAudio?.();
            }
          },
          onInterrupted: (info) => {
            if (info.id === "phone-8k-bi-1") {
              acked = true;
              lastAck = info;
              resolveAck?.();
            }
          },
        },
        {
          pipelineMode: "whisper_loop",
          pipecatWsUrl: `ws://127.0.0.1:${port}`,
          allowFallback: false,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          pipecatDeps: {
            wireSampleRate: 8_000,
            skipMic: true,
            playback: fakePlayback,
            socketFactory: jitterSocketFactory,
          },
        },
      );

      await ctrl.start();
      assert.equal(ctrl.isActive, true);
      assert.equal(ctrl.transport, "pipecat");
      assert.equal(ctrl.mode, "whisper_loop");

      // Turn 1: stream real 8 kHz narrowband PiperTTS PCM16 audio under simulated 4G jitter
      const firstAudioP = new Promise<void>((r) => {
        resolveFirstAudio = r;
      });
      assert.equal(ctrl.sendText("Count slowly from one to twelve in words."), true);
      await firstAudioP;
      assert.ok(turn1Bytes > 0, "expected real 8 kHz PiperTTS PCM16 audio bytes");
      assert.deepEqual([...chunkRates], [8_000]);
      assert.ok(playbackRates.length > 0 && playbackRates.every((r) => r === 8_000));

      // Mid-TTS barge-in: local playback must cut synchronously and server ack must stay < 1000 ms
      const interruptsBefore = playbackInterrupts;
      const ackP = new Promise<void>((r) => {
        resolveAck = r;
      });
      assert.equal(ctrl.sendBargeIn("phone-8k-bi-1"), "phone-8k-bi-1");
      assert.equal(playbackInterrupts, interruptsBefore + 1, "expected immediate local playback interrupt");
      await ackP;
      assert.ok(lastAck);
      assert.equal(lastAck!.id, "phone-8k-bi-1");
      assert.ok(
        lastAck!.ackMs !== null && lastAck!.ackMs < 1_000,
        `expected sub-1s barge-in ack under 4G jitter, got ${lastAck!.ackMs} ms`,
      );

      // Verify zero stale post-ack audio leaks over 150 ms jitter window
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(postAckBytes, 0, `expected 0 post-ack stale bytes, got ${postAckBytes}`);

      // Turn 2 recovery over 8 kHz wire with simulated jitter
      recoveryStarted = true;
      const recoveryP = new Promise<void>((r) => {
        resolveRecovery = r;
      });
      assert.equal(ctrl.sendText("Say ready."), true);
      await recoveryP;
      assert.ok(recoveryBytes > 0, "expected Turn 2 recovery 8 kHz audio bytes");

      ctrl.end();
      assert.equal(ctrl.isActive, false);
    } finally {
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("dynamically negotiates 16 kHz -> 8 kHz -> 16 kHz wire.config against a single default --real-local ws_server.py without restarting", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
    // Single --real-local server started with default 16 kHz wire rate (no --wire-sample-rate 8000 flag)
    const proc = spawn(
      venvPython,
      [wsServerPy, "--host", "127.0.0.1", "--port", String(port), "--real-local", "--no-warmup"],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          VS_VAD: "silero",
          VS_WHISPER_STT: "faster",
          VS_WHISPER_LLM: "llama",
          VS_WHISPER_TTS: "piper",
          VS_ECHO_GUARD: "off",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    try {
      const ready = await waitForPort(port, 30_000);
      assert.equal(ready, true, "ws_server.py --real-local did not bind in time");

      const wireAcks: number[] = [];
      let resolveWireAck: ((sr: number) => void) | null = null;
      const turnChunks: { bytes: number; rates: Set<number> }[] = [
        { bytes: 0, rates: new Set<number>() },
        { bytes: 0, rates: new Set<number>() },
        { bytes: 0, rates: new Set<number>() },
      ];
      let activeTurn = 0;
      let resolveTurnAudio: (() => void) | null = null;
      const playbackRates: number[] = [];
      const fakePlayback: LivePlayback = {
        get isPlaying() {
          return false;
        },
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          if (typeof sampleRate === "number") playbackRates.push(sampleRate);
        },
        interrupt() {},
        close() {},
      };

      let socketsOpened = 0;
      const negotiatedHistory: (number | null)[] = [];
      const ctrl = new VoiceTransportController(
        {
          onNegotiatedWireSampleRateChange: (sr) => {
            negotiatedHistory.push(sr);
          },
          onWireConfig: (sr) => {
            wireAcks.push(sr);
            if (resolveWireAck) {
              const r = resolveWireAck;
              resolveWireAck = null;
              r(sr);
            }
          },
          onAudioChunk: (pcm, sr) => {
            turnChunks[activeTurn]!.bytes += pcm.byteLength;
            turnChunks[activeTurn]!.rates.add(sr);
            if (resolveTurnAudio && turnChunks[activeTurn]!.bytes > 0) {
              const r = resolveTurnAudio;
              resolveTurnAudio = null;
              r();
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}/ws`,
          wireSampleRate: 16_000,
          allowFallback: false,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          pipecatDeps: {
            skipMic: true,
            playback: fakePlayback,
            connectTimeoutMs: 5_000,
            socketFactory: (url) => {
              socketsOpened++;
              return new WebSocket(url) as unknown as import("./pipecat-session.ts").PipecatSocketLike;
            },
          },
        },
      );

      // Turn 1: 16 kHz wideband
      const ack1P = new Promise<number>((r) => {
        resolveWireAck = r;
      });
      await ctrl.start();
      assert.equal(ctrl.isActive, true);
      assert.equal(await ack1P, 16_000);
      const t1P = new Promise<void>((r) => {
        resolveTurnAudio = r;
      });
      assert.equal(ctrl.sendText("Say one."), true);
      await t1P;

      // Switch to 8 kHz phone-width on the SAME running server (zero restart)
      activeTurn = 1;
      const ack2P = new Promise<number>((r) => {
        resolveWireAck = r;
      });
      assert.equal(await ctrl.setWireSampleRate(8_000), 8_000);
      assert.equal(ctrl.isActive, true);
      assert.equal(await ack2P, 8_000);
      const t2P = new Promise<void>((r) => {
        resolveTurnAudio = r;
      });
      assert.equal(ctrl.sendText("Say two."), true);
      await t2P;

      // Switch back to 16 kHz wideband on the SAME running server
      activeTurn = 2;
      const ack3P = new Promise<number>((r) => {
        resolveWireAck = r;
      });
      assert.equal(await ctrl.setWireSampleRate(16_000), 16_000);
      assert.equal(ctrl.isActive, true);
      assert.equal(await ack3P, 16_000);
      const t3P = new Promise<void>((r) => {
        resolveTurnAudio = r;
      });
      assert.equal(ctrl.sendText("Say three."), true);
      await t3P;

      assert.deepEqual(wireAcks, [16_000, 8_000, 16_000]);
      assert.deepEqual([...turnChunks[0]!.rates], [16_000]);
      assert.deepEqual([...turnChunks[1]!.rates], [8_000]);
      assert.deepEqual([...turnChunks[2]!.rates], [16_000]);
      assert.ok(turnChunks[0]!.bytes > 0 && turnChunks[1]!.bytes > 0 && turnChunks[2]!.bytes > 0);
      assert.ok(playbackRates.includes(16_000) && playbackRates.includes(8_000));

      assert.equal(ctrl.negotiatedWireSampleRate, 16_000);
      ctrl.end();
      assert.equal(ctrl.isActive, false);
      assert.equal(ctrl.negotiatedWireSampleRate, null);
      assert.deepEqual(negotiatedHistory, [16_000, null, 8_000, null, 16_000, null]);
      assert.equal(socketsOpened, 1, "expected zero-drop in-place wire.config switch over a single WebSocket");
    } finally {
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("switches wireSampleRate 16k -> 8k mid-utterance through VoiceTransportController over live --real-local --hands-free WS with 0 reconnects and aligned UI/playback state", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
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
        env: {
          ...process.env,
          VS_VAD: "silero",
          VS_WHISPER_STT: "faster",
          VS_WHISPER_LLM: "llama",
          VS_WHISPER_TTS: "piper",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    try {
      const ready = await waitForPort(port, 30_000);
      assert.equal(ready, true, "ws_server.py --real-local --hands-free did not bind in time");

      let socketsOpened = 0;
      const negotiatedHistory: (number | null)[] = [];
      const stateHistory: import("./types.ts").LiveVoicePublicState[] = [];
      const playbackRates: (number | undefined)[] = [];
      let playbackInterrupts = 0;
      let isPlaying = false;

      const fakePlayback: LivePlayback = {
        get isPlaying() {
          return isPlaying;
        },
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          playbackRates.push(sampleRate);
          isPlaying = true;
        },
        interrupt() {
          playbackInterrupts += 1;
          isPlaying = false;
        },
        close() {
          isPlaying = false;
        },
      };

      type Phase = "pre" | "pending" | "post" | "bargein_wait" | "recovery";
      let phase: Phase = "pre";
      const preChunks: { bytes: number; rate: number }[] = [];
      const pendingLeaked: { bytes: number; rate: number }[] = [];
      const postChunks: { bytes: number; rate: number }[] = [];
      const recoveryChunks: { bytes: number; rate: number }[] = [];
      let switchSentAt = 0;
      let switchAckMs = -1;
      let lastBargeInAck: { id: string | null; ackMs: number | null } | null = null;

      let resolveInitialAck: (() => void) | null = null;
      let resolvePreReady: (() => void) | null = null;
      let resolveSwitchAck: (() => void) | null = null;
      let resolvePostReady: (() => void) | null = null;
      let resolveBargeInAck: (() => void) | null = null;
      let resolveRecoveryReady: (() => void) | null = null;

      const ctrl = new VoiceTransportController(
        {
          onState: (next) => {
            stateHistory.push(next);
          },
          onNegotiatedWireSampleRateChange: (sr) => {
            negotiatedHistory.push(sr);
          },
          onWireConfig: (sr) => {
            if (phase === "pre" && sr === 16_000) {
              resolveInitialAck?.();
              resolveInitialAck = null;
            } else if (phase === "pending" && sr === 8_000) {
              switchAckMs = performance.now() - switchSentAt;
              phase = "post";
              resolveSwitchAck?.();
              resolveSwitchAck = null;
            }
          },
          onAudioChunk: (pcm, sr) => {
            if (phase === "pre") {
              preChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (preChunks.length >= 4) {
                resolvePreReady?.();
                resolvePreReady = null;
              }
            } else if (phase === "pending") {
              pendingLeaked.push({ bytes: pcm.byteLength, rate: sr });
            } else if (phase === "post") {
              postChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (postChunks.length >= 4) {
                resolvePostReady?.();
                resolvePostReady = null;
              }
            } else if (phase === "recovery") {
              recoveryChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (recoveryChunks.length >= 2) {
                resolveRecoveryReady?.();
                resolveRecoveryReady = null;
              }
            }
          },
          onInterrupted: (info) => {
            lastBargeInAck = info;
            if (phase === "bargein_wait") {
              resolveBargeInAck?.();
              resolveBargeInAck = null;
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}/ws`,
          wireSampleRate: 16_000,
          allowFallback: false,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          pipecatDeps: {
            skipMic: true,
            playback: fakePlayback,
            connectTimeoutMs: 5_000,
            socketFactory: (url) => {
              socketsOpened += 1;
              return new WebSocket(url) as unknown as import("./pipecat-session.ts").PipecatSocketLike;
            },
          },
        },
      );

      const initialAckP = new Promise<void>((r) => {
        resolveInitialAck = r;
      });
      await ctrl.start();
      await initialAckP;

      assert.equal(ctrl.isActive, true);
      assert.equal(socketsOpened, 1);
      assert.equal(ctrl.wireSampleRate, 16_000);
      assert.equal(ctrl.negotiatedWireSampleRate, 16_000);
      assert.ok(
        stateHistory.some((s) => s.modeBadge === "Pipecat" && s.status !== "idle"),
        "expected onState updates with Pipecat modeBadge",
      );

      // Turn 1: stream a multi-frame utterance at 16 kHz wideband
      const preReadyP = new Promise<void>((r) => {
        resolvePreReady = r;
      });
      assert.equal(
        ctrl.sendText("Count slowly from one to twenty in full English words."),
        true,
      );
      await preReadyP;
      assert.ok(preChunks.length >= 4, "expected >=4 pre-switch 16 kHz frames");
      assert.ok(
        preChunks.every((c) => c.rate === 16_000),
        "all pre-switch chunks must report 16000 Hz",
      );

      // Switch 16 kHz -> 8 kHz mid-utterance through VoiceTransportController
      const switchAckP = new Promise<void>((r) => {
        resolveSwitchAck = r;
      });
      const postReadyP = new Promise<void>((r) => {
        resolvePostReady = r;
      });
      phase = "pending";
      const pbCountBeforeSwitch = playbackRates.length;
      const interruptsBefore = playbackInterrupts;
      switchSentAt = performance.now();
      assert.equal(await ctrl.setWireSampleRate(8_000), 8_000);
      assert.equal(ctrl.wireSampleRate, 8_000);
      assert.equal(
        playbackInterrupts,
        interruptsBefore + 1,
        "playback must interrupt immediately on mid-utterance wire.config switch",
      );

      await switchAckP;
      assert.equal(socketsOpened, 1, "must stay on the same WebSocket (0 reconnects)");
      assert.equal(ctrl.isActive, true);
      assert.equal(ctrl.negotiatedWireSampleRate, 8_000);
      assert.equal(
        pendingLeaked.length,
        0,
        `expected 0 pre-ack leaked frames, got ${pendingLeaked.length}`,
      );
      assert.ok(
        switchAckMs >= 0 && switchAckMs < 250,
        `expected wire.config ack < 250 ms, got ${switchAckMs.toFixed(1)} ms`,
      );

      await postReadyP;
      assert.ok(postChunks.length >= 4, "expected >=4 post-switch 8 kHz continuation frames");
      assert.ok(
        postChunks.every((c) => c.rate === 8_000 && c.bytes === 640),
        `expected 640 B @ 8000 Hz post-switch frames, got ${JSON.stringify(postChunks.slice(0, 4))}`,
      );
      const postPlaybackRates = playbackRates.slice(pbCountBeforeSwitch);
      assert.ok(postPlaybackRates.length >= 4, "expected post-switch LivePlayback calls");
      assert.ok(
        postPlaybackRates.every((r) => r === 8_000),
        `all post-switch LivePlayback calls must be 8000 Hz, got ${JSON.stringify(postPlaybackRates.slice(0, 6))}`,
      );

      // Mid-TTS barge-in + Turn 2 recovery at 8 kHz on the same WebSocket
      const bargeInAckP = new Promise<void>((r) => {
        resolveBargeInAck = r;
      });
      phase = "bargein_wait";
      const bargeInId = ctrl.sendBargeIn("ctrl-mid-switch-bi");
      assert.equal(bargeInId, "ctrl-mid-switch-bi");
      await bargeInAckP;
      assert.ok(
        lastBargeInAck && lastBargeInAck.ackMs !== null && lastBargeInAck.ackMs < 200,
        `expected barge-in ack < 200 ms, got ${JSON.stringify(lastBargeInAck)}`,
      );

      const recoveryP = new Promise<void>((r) => {
        resolveRecoveryReady = r;
      });
      phase = "recovery";
      assert.equal(ctrl.sendText("Say ok."), true);
      await recoveryP;
      assert.ok(recoveryChunks.length >= 2, "expected Turn-2 recovery frames at 8 kHz");
      assert.ok(
        recoveryChunks.every((c) => c.rate === 8_000),
        "all Turn-2 recovery frames must remain 8000 Hz",
      );

      ctrl.end();
      assert.equal(ctrl.isActive, false);
      assert.equal(ctrl.negotiatedWireSampleRate, null);
      assert.equal(socketsOpened, 1);
      assert.deepEqual(negotiatedHistory, [16_000, null, 8_000, null]);
    } finally {
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("suppresses stale 8 kHz ack on rapid mid-utterance 16k -> 8k -> 16k VoiceTransportController switch under phone-4G FIFO jitter (--real-local --hands-free)", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
    const proc = spawn(
      venvPython,
      [
        "server/pipecat/ws_server.py",
        "--mode",
        "pipecat",
        "--real-local",
        "--hands-free",
        "--no-warmup",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          VS_VAD: "silero",
          VS_WHISPER_STT: "faster",
          VS_WHISPER_LLM: "llama",
          VS_WHISPER_TTS: "piper",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    // Deterministic seeded PRNG for loopback-emulated 4G phone jitter (25..55 ms one-way)
    let seed = 477;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };

    try {
      const ready = await waitForPort(port, 30_000);
      assert.equal(ready, true, "ws_server.py --real-local --hands-free did not bind in time");

      let socketsOpened = 0;
      const rawWireConfigAcks: number[] = [];
      const negotiatedHistory: (number | null)[] = [];
      const surfacedWireConfigs: number[] = [];
      const playbackRates: (number | undefined)[] = [];
      let playbackInterrupts = 0;
      let isPlaying = false;

      const fakePlayback: LivePlayback = {
        get isPlaying() {
          return isPlaying;
        },
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          playbackRates.push(sampleRate);
          isPlaying = true;
        },
        interrupt() {
          playbackInterrupts += 1;
          isPlaying = false;
        },
        close() {
          isPlaying = false;
        },
      };

      // TCP/WebSocket-accurate FIFO jitter proxy (25..55 ms one-way) that also observes raw wire.config acks
      const jitterSocketFactory = (url: string) => {
        socketsOpened += 1;
        const real = new WebSocket(url);
        real.binaryType = "arraybuffer";
        const timers = new Set<ReturnType<typeof setTimeout>>();
        const sendQueue: Array<() => void> = [];
        const recvQueue: Array<() => void> = [];
        let nextSendAt = 0;
        let nextRecvAt = 0;
        const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
          const queue = dir === "send" ? sendQueue : recvQueue;
          queue.push(fn);
          const now = performance.now();
          const target = now + nextJitterMs();
          const deliverAt =
            dir === "send"
              ? (nextSendAt = Math.max(nextSendAt, target))
              : (nextRecvAt = Math.max(nextRecvAt, target));
          const delay = Math.max(0, Math.ceil(deliverAt - now));
          const id = setTimeout(() => {
            timers.delete(id);
            const nextFn = queue.shift();
            nextFn?.();
          }, delay);
          timers.add(id);
        };
        return {
          get readyState() {
            return real.readyState;
          },
          get binaryType() {
            return real.binaryType;
          },
          set binaryType(v: string) {
            real.binaryType = v as BinaryType;
          },
          send(data: string | ArrayBuffer | Uint8Array) {
            scheduleFifo(() => {
              if (real.readyState === WebSocket.OPEN) {
                real.send(data);
              }
            }, "send");
          },
          close(code?: number, reason?: string) {
            for (const id of timers) clearTimeout(id);
            timers.clear();
            real.close(code, reason);
          },
          addEventListener(type: string, listener: (ev: MessageEvent | Event) => void) {
            if (type === "message") {
              real.addEventListener("message", (ev) => {
                if (typeof ev.data === "string") {
                  try {
                    const parsed = JSON.parse(ev.data) as { type?: string; sample_rate?: number };
                    if (parsed.type === "wire.config" && typeof parsed.sample_rate === "number") {
                      rawWireConfigAcks.push(parsed.sample_rate);
                    }
                  } catch {
                    // ignore non-JSON frames
                  }
                }
                scheduleFifo(() => listener(ev), "recv");
              });
            } else {
              real.addEventListener(type, listener as EventListener);
            }
          },
        } as unknown as import("./pipecat-session.ts").PipecatSocketLike;
      };

      type Phase = "pre" | "pending" | "post" | "bargein_wait" | "recovery";
      let phase: Phase = "pre";
      const preChunks: { bytes: number; rate: number }[] = [];
      const pendingLeaked: { bytes: number; rate: number }[] = [];
      const postChunks: { bytes: number; rate: number }[] = [];
      const recoveryChunks: { bytes: number; rate: number }[] = [];
      let switchSentAt = 0;
      let switchAckMs = -1;
      let lastBargeInAck: { id: string | null; ackMs: number | null } | null = null;

      let resolveInitialAck: (() => void) | null = null;
      let resolvePreReady: (() => void) | null = null;
      let resolveSwitchAck: (() => void) | null = null;
      let resolvePostReady: (() => void) | null = null;
      let resolveBargeInAck: (() => void) | null = null;
      let resolveRecoveryReady: (() => void) | null = null;

      const ctrl = new VoiceTransportController(
        {
          onNegotiatedWireSampleRateChange: (sr) => {
            negotiatedHistory.push(sr);
          },
          onWireConfig: (sr) => {
            surfacedWireConfigs.push(sr);
            if (phase === "pre" && sr === 16_000) {
              resolveInitialAck?.();
              resolveInitialAck = null;
            } else if (phase === "pending" && sr === 16_000) {
              switchAckMs = performance.now() - switchSentAt;
              phase = "post";
              resolveSwitchAck?.();
              resolveSwitchAck = null;
            }
          },
          onAudioChunk: (pcm, sr) => {
            if (phase === "pre") {
              preChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (preChunks.length >= 4) {
                resolvePreReady?.();
                resolvePreReady = null;
              }
            } else if (phase === "pending") {
              pendingLeaked.push({ bytes: pcm.byteLength, rate: sr });
            } else if (phase === "post") {
              postChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (postChunks.length >= 4) {
                resolvePostReady?.();
                resolvePostReady = null;
              }
            } else if (phase === "recovery") {
              recoveryChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (recoveryChunks.length >= 2) {
                resolveRecoveryReady?.();
                resolveRecoveryReady = null;
              }
            }
          },
          onInterrupted: (info) => {
            lastBargeInAck = info;
            if (phase === "bargein_wait") {
              resolveBargeInAck?.();
              resolveBargeInAck = null;
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}/ws`,
          wireSampleRate: 16_000,
          allowFallback: false,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          pipecatDeps: {
            skipMic: true,
            playback: fakePlayback,
            connectTimeoutMs: 5_000,
            socketFactory: jitterSocketFactory,
          },
        },
      );

      const initialAckP = new Promise<void>((r) => {
        resolveInitialAck = r;
      });
      await ctrl.start();
      await initialAckP;

      assert.equal(ctrl.isActive, true);
      assert.equal(socketsOpened, 1);
      assert.equal(ctrl.wireSampleRate, 16_000);
      assert.equal(ctrl.negotiatedWireSampleRate, 16_000);

      // Turn 1: stream a multi-frame utterance at 16 kHz wideband
      const preReadyP = new Promise<void>((r) => {
        resolvePreReady = r;
      });
      assert.equal(
        ctrl.sendText("Count slowly from one to twenty in full English words."),
        true,
      );
      await preReadyP;
      assert.ok(preChunks.length >= 4, "expected >=4 pre-switch 16 kHz frames");
      assert.ok(
        preChunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
        "all pre-switch chunks must be 1280 B @ 16000 Hz",
      );

      // Rapid back-to-back 16k -> 8k -> 16k switch mid-utterance under 4G FIFO jitter
      const switchAckP = new Promise<void>((r) => {
        resolveSwitchAck = r;
      });
      const postReadyP = new Promise<void>((r) => {
        resolvePostReady = r;
      });
      phase = "pending";
      const pbCountBeforeSwitch = playbackRates.length;
      const interruptsBefore = playbackInterrupts;
      switchSentAt = performance.now();
      assert.equal(await ctrl.setWireSampleRate(8_000), 8_000);
      assert.equal(await ctrl.setWireSampleRate(16_000), 16_000);
      assert.equal(ctrl.wireSampleRate, 16_000);
      assert.equal(ctrl.negotiatedWireSampleRate, null);
      assert.equal(
        playbackInterrupts,
        interruptsBefore + 2,
        "each rapid wire.config switch must interrupt playback immediately",
      );

      await switchAckP;
      assert.equal(socketsOpened, 1, "must stay on the same WebSocket (0 reconnects)");
      assert.equal(ctrl.isActive, true);
      assert.equal(ctrl.negotiatedWireSampleRate, 16_000);
      assert.deepEqual(
        rawWireConfigAcks,
        [16_000, 8_000, 16_000],
        `expected raw server wire.config acks [16000, 8000, 16000], got ${JSON.stringify(rawWireConfigAcks)}`,
      );
      assert.deepEqual(
        surfacedWireConfigs,
        [16_000, 16_000],
        `stale 8000 Hz ack must be suppressed from onWireConfig, got ${JSON.stringify(surfacedWireConfigs)}`,
      );
      assert.equal(
        pendingLeaked.length,
        0,
        `expected 0 leaked frames while pending, got ${pendingLeaked.length}`,
      );
      assert.ok(
        switchAckMs >= 0 && switchAckMs < 600,
        `expected rapid 16k->8k->16k ack < 600 ms under 4G jitter, got ${switchAckMs.toFixed(1)} ms`,
      );

      await postReadyP;
      assert.ok(postChunks.length >= 4, "expected >=4 post-switch 16 kHz continuation frames");
      assert.ok(
        postChunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
        `expected 1280 B @ 16000 Hz post-switch frames, got ${JSON.stringify(postChunks.slice(0, 4))}`,
      );
      const postPlaybackRates = playbackRates.slice(pbCountBeforeSwitch);
      assert.ok(postPlaybackRates.length >= 4, "expected post-switch LivePlayback calls");
      assert.ok(
        postPlaybackRates.every((r) => r === 16_000),
        `all post-switch LivePlayback calls must be 16000 Hz, got ${JSON.stringify(postPlaybackRates.slice(0, 6))}`,
      );

      // Mid-TTS barge-in + Turn 2 recovery at 16 kHz under 4G FIFO jitter on the same WebSocket
      const bargeInAckP = new Promise<void>((r) => {
        resolveBargeInAck = r;
      });
      phase = "bargein_wait";
      const bargeInId = ctrl.sendBargeIn("ctrl-4g-rapid-bi");
      assert.equal(bargeInId, "ctrl-4g-rapid-bi");
      await bargeInAckP;
      assert.ok(
        lastBargeInAck && lastBargeInAck.ackMs !== null && lastBargeInAck.ackMs < 500,
        `expected barge-in ack < 500 ms under 4G jitter, got ${JSON.stringify(lastBargeInAck)}`,
      );

      const recoveryP = new Promise<void>((r) => {
        resolveRecoveryReady = r;
      });
      phase = "recovery";
      assert.equal(ctrl.sendText("Say ok."), true);
      await recoveryP;
      assert.ok(recoveryChunks.length >= 2, "expected Turn-2 recovery frames at 16 kHz");
      assert.ok(
        recoveryChunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
        "all Turn-2 recovery frames must be 1280 B @ 16000 Hz",
      );

      ctrl.end();
      assert.equal(ctrl.isActive, false);
      assert.equal(ctrl.negotiatedWireSampleRate, null);
      assert.equal(socketsOpened, 1);
      assert.deepEqual(negotiatedHistory, [16_000, null, 16_000, null]);
    } finally {
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("switches pipeline.mode to whisper_loop + wire.config to 8 kHz mid-utterance in-place with 0 reconnects (--real-local --hands-free)", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
    const proc = spawn(
      venvPython,
      [
        "server/pipecat/ws_server.py",
        "--mode",
        "pipecat",
        "--real-local",
        "--hands-free",
        "--no-warmup",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          VS_VAD: "silero",
          VS_WHISPER_STT: "faster",
          VS_WHISPER_LLM: "llama",
          VS_WHISPER_TTS: "piper",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    try {
      const ready = await waitForPort(port, 30_000);
      assert.equal(ready, true, "ws_server.py --real-local --hands-free did not bind in time");

      let socketsOpened = 0;
      const observedServerModes: string[] = [];
      const negotiatedHistory: (number | null)[] = [];
      const surfacedWireConfigs: number[] = [];
      const resolutions: VoiceTransportResolution[] = [];
      const playbackRates: (number | undefined)[] = [];
      let playbackInterrupts = 0;
      let isPlaying = false;

      const fakePlayback: LivePlayback = {
        get isPlaying() {
          return isPlaying;
        },
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          playbackRates.push(sampleRate);
          isPlaying = true;
        },
        interrupt() {
          playbackInterrupts += 1;
          isPlaying = false;
        },
        close() {
          isPlaying = false;
        },
      };

      const countingSocketFactory = (url: string) => {
        socketsOpened += 1;
        const real = new WebSocket(url);
        real.binaryType = "arraybuffer";
        real.addEventListener("message", (ev) => {
          if (typeof ev.data === "string") {
            try {
              const parsed = JSON.parse(ev.data) as { type?: string; mode?: string };
              if (parsed.type === "pipeline.mode" && typeof parsed.mode === "string") {
                observedServerModes.push(parsed.mode);
              }
            } catch {
              // ignore non-JSON frames
            }
          }
        });
        return real as unknown as import("./pipecat-session.ts").PipecatSocketLike;
      };

      type Phase = "pre" | "pending" | "turn2" | "bargein_wait" | "recovery";
      let phase: Phase = "pre";
      const preChunks: { bytes: number; rate: number }[] = [];
      const pendingLeaked: { bytes: number; rate: number }[] = [];
      const turn2Chunks: { bytes: number; rate: number }[] = [];
      const recoveryChunks: { bytes: number; rate: number }[] = [];
      let switchSentAt = 0;
      let wireAckMs = -1;
      let modeAckMs = -1;
      let gotModeWhisper = false;
      let gotWire8k = false;
      let lastBargeInAck: { id: string | null; ackMs: number | null } | null = null;

      let resolveInitialAck: (() => void) | null = null;
      let resolvePreReady: (() => void) | null = null;
      let resolveCombinedAck: (() => void) | null = null;
      let resolveTurn2Ready: (() => void) | null = null;
      let resolveBargeInAck: (() => void) | null = null;
      let resolveRecoveryReady: (() => void) | null = null;

      const maybeFinishCombinedAck = () => {
        if (phase === "pending" && gotModeWhisper && gotWire8k) {
          resolveCombinedAck?.();
          resolveCombinedAck = null;
        }
      };

      const ctrl = new VoiceTransportController(
        {
          onTransportChange: (res) => {
            resolutions.push(res);
            if (phase === "pending" && res.activeMode === "whisper_loop" && observedServerModes.includes("whisper_loop")) {
              if (!gotModeWhisper) {
                gotModeWhisper = true;
                modeAckMs = performance.now() - switchSentAt;
                maybeFinishCombinedAck();
              }
            }
          },
          onNegotiatedWireSampleRateChange: (sr) => {
            negotiatedHistory.push(sr);
          },
          onWireConfig: (sr) => {
            surfacedWireConfigs.push(sr);
            if (phase === "pre" && sr === 16_000) {
              resolveInitialAck?.();
              resolveInitialAck = null;
            } else if (phase === "pending" && sr === 8_000) {
              gotWire8k = true;
              wireAckMs = performance.now() - switchSentAt;
              maybeFinishCombinedAck();
            }
          },
          onAudioChunk: (pcm, sr) => {
            if (phase === "pre") {
              preChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (preChunks.length >= 4) {
                resolvePreReady?.();
                resolvePreReady = null;
              }
            } else if (phase === "pending") {
              pendingLeaked.push({ bytes: pcm.byteLength, rate: sr });
            } else if (phase === "turn2") {
              turn2Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn2Chunks.length >= 4) {
                resolveTurn2Ready?.();
                resolveTurn2Ready = null;
              }
            } else if (phase === "recovery") {
              recoveryChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (recoveryChunks.length >= 2) {
                resolveRecoveryReady?.();
                resolveRecoveryReady = null;
              }
            }
          },
          onInterrupted: (info) => {
            lastBargeInAck = info;
            if (phase === "bargein_wait") {
              resolveBargeInAck?.();
              resolveBargeInAck = null;
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}/ws`,
          wireSampleRate: 16_000,
          allowFallback: false,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          pipecatDeps: {
            skipMic: true,
            playback: fakePlayback,
            connectTimeoutMs: 5_000,
            socketFactory: countingSocketFactory,
          },
        },
      );

      const initialAckP = new Promise<void>((r) => {
        resolveInitialAck = r;
      });
      await ctrl.start();
      await initialAckP;

      assert.equal(ctrl.isActive, true);
      assert.equal(socketsOpened, 1);
      assert.equal(ctrl.mode, "pipecat");
      assert.equal(ctrl.wireSampleRate, 16_000);
      assert.equal(ctrl.negotiatedWireSampleRate, 16_000);

      // Turn 1: stream a multi-frame utterance in pipecat mode at 16 kHz
      const preReadyP = new Promise<void>((r) => {
        resolvePreReady = r;
      });
      assert.equal(
        ctrl.sendText("Count slowly from one to twenty in full English words."),
        true,
      );
      await preReadyP;
      assert.ok(preChunks.length >= 4, "expected >=4 pre-switch 16 kHz frames");
      assert.ok(
        preChunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
        "all pre-switch chunks must be 1280 B @ 16000 Hz",
      );

      // Combined mid-utterance switch: pipecat -> whisper_loop AND 16 kHz -> 8 kHz in-place
      const combinedAckP = new Promise<void>((r) => {
        resolveCombinedAck = r;
      });
      phase = "pending";
      const interruptsBefore = playbackInterrupts;
      switchSentAt = performance.now();
      const res = await ctrl.setPipelineMode("whisper_loop");
      assert.equal(res.activeMode, "whisper_loop");
      assert.equal(res.transport, "pipecat");
      assert.equal(await ctrl.setWireSampleRate(8_000), 8_000);
      assert.equal(ctrl.negotiatedWireSampleRate, null);
      assert.ok(
        playbackInterrupts > interruptsBefore,
        "combined mid-utterance switch must interrupt active playback immediately",
      );

      await combinedAckP;
      assert.equal(socketsOpened, 1, "combined switch must stay on the same WebSocket (0 reconnects)");
      assert.equal(ctrl.isActive, true);
      assert.equal(ctrl.mode, "whisper_loop");
      assert.equal(ctrl.resolution.activeMode, "whisper_loop");
      assert.equal(ctrl.negotiatedWireSampleRate, 8_000);
      assert.ok(
        observedServerModes.includes("whisper_loop"),
        `expected server to announce pipeline.mode=whisper_loop, got ${JSON.stringify(observedServerModes)}`,
      );
      assert.deepEqual(surfacedWireConfigs, [16_000, 8_000]);
      assert.equal(
        pendingLeaked.length,
        0,
        `expected 0 leaked pre-ack frames during combined switch, got ${pendingLeaked.length}`,
      );
      assert.ok(
        wireAckMs >= 0 && wireAckMs < 500,
        `expected wire.config 8 kHz ack < 500 ms, got ${wireAckMs.toFixed(1)} ms`,
      );
      assert.ok(
        modeAckMs >= 0 && modeAckMs < 500,
        `expected pipeline.mode whisper_loop ack < 500 ms, got ${modeAckMs.toFixed(1)} ms`,
      );

      // Turn 2: stream a multi-frame utterance in whisper_loop mode at 8 kHz phone-width
      const turn2ReadyP = new Promise<void>((r) => {
        resolveTurn2Ready = r;
      });
      const pbCountBeforeTurn2 = playbackRates.length;
      phase = "turn2";
      assert.equal(
        ctrl.sendText("Count slowly from one to fifteen in full English words."),
        true,
      );
      await turn2ReadyP;
      assert.ok(turn2Chunks.length >= 4, "expected >=4 Turn-2 8 kHz frames in whisper_loop mode");
      assert.ok(
        turn2Chunks.every((c) => c.rate === 8_000 && c.bytes === 640),
        `all Turn-2 chunks must be 640 B @ 8000 Hz, got ${JSON.stringify(turn2Chunks.slice(0, 4))}`,
      );
      const turn2PlaybackRates = playbackRates.slice(pbCountBeforeTurn2);
      assert.ok(turn2PlaybackRates.length >= 4, "expected Turn-2 LivePlayback calls");
      assert.ok(
        turn2PlaybackRates.every((r) => r === 8_000),
        `all Turn-2 LivePlayback calls must be 8000 Hz, got ${JSON.stringify(turn2PlaybackRates.slice(0, 6))}`,
      );

      // Mid-TTS barge-in in whisper_loop @ 8 kHz
      const bargeInAckP = new Promise<void>((r) => {
        resolveBargeInAck = r;
      });
      phase = "bargein_wait";
      const bargeInId = ctrl.sendBargeIn("ctrl-mode-wire-bi");
      assert.equal(bargeInId, "ctrl-mode-wire-bi");
      await bargeInAckP;
      assert.ok(
        lastBargeInAck && lastBargeInAck.ackMs !== null && lastBargeInAck.ackMs < 500,
        `expected barge-in ack < 500 ms, got ${JSON.stringify(lastBargeInAck)}`,
      );

      // Turn 3: clean recovery in whisper_loop @ 8 kHz on the same WebSocket
      const recoveryP = new Promise<void>((r) => {
        resolveRecoveryReady = r;
      });
      phase = "recovery";
      assert.equal(ctrl.sendText("Say ok."), true);
      await recoveryP;
      assert.ok(recoveryChunks.length >= 2, "expected Turn-3 recovery frames at 8 kHz");
      assert.ok(
        recoveryChunks.every((c) => c.rate === 8_000 && c.bytes === 640),
        "all Turn-3 recovery frames must be 640 B @ 8000 Hz",
      );

      ctrl.end();
      assert.equal(ctrl.isActive, false);
      assert.equal(ctrl.negotiatedWireSampleRate, null);
      assert.equal(socketsOpened, 1);
      assert.deepEqual(negotiatedHistory, [16_000, null, 8_000, null]);
      assert.ok(resolutions.some((r) => r.activeMode === "whisper_loop"));
    } finally {
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("suppresses stale whisper_loop ack on rapid mid-utterance pipecat -> whisper_loop -> pipecat VoiceTransportController switch under phone-4G FIFO jitter (--real-local --hands-free)", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
    const proc = spawn(
      venvPython,
      [
        "server/pipecat/ws_server.py",
        "--mode",
        "pipecat",
        "--real-local",
        "--hands-free",
        "--no-warmup",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          VS_VAD: "silero",
          VS_WHISPER_STT: "faster",
          VS_WHISPER_LLM: "llama",
          VS_WHISPER_TTS: "piper",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    // Deterministic seeded PRNG for loopback-emulated 4G phone jitter (25..55 ms one-way)
    let seed = 482;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };

    try {
      const ready = await waitForPort(port, 30_000);
      assert.equal(ready, true, "ws_server.py --real-local --hands-free did not bind in time");

      let socketsOpened = 0;
      const rawServerModeAcks: PipelineMode[] = [];
      const playbackRates: (number | undefined)[] = [];
      let playbackInterrupts = 0;
      let isPlaying = false;

      const fakePlayback: LivePlayback = {
        get isPlaying() {
          return isPlaying;
        },
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          playbackRates.push(sampleRate);
          isPlaying = true;
        },
        interrupt() {
          playbackInterrupts += 1;
          isPlaying = false;
        },
        close() {
          isPlaying = false;
        },
      };

      let resolveFinalRawModeAck: (() => void) | null = null;

      // TCP/WebSocket-accurate FIFO jitter proxy (25..55 ms one-way) that also observes raw pipeline.mode acks
      const jitterSocketFactory = (url: string) => {
        socketsOpened += 1;
        const real = new WebSocket(url);
        real.binaryType = "arraybuffer";
        const timers = new Set<ReturnType<typeof setTimeout>>();
        const sendQueue: Array<() => void> = [];
        const recvQueue: Array<() => void> = [];
        let nextSendAt = 0;
        let nextRecvAt = 0;
        const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
          const queue = dir === "send" ? sendQueue : recvQueue;
          queue.push(fn);
          const now = performance.now();
          const target = now + nextJitterMs();
          const deliverAt =
            dir === "send"
              ? (nextSendAt = Math.max(nextSendAt, target))
              : (nextRecvAt = Math.max(nextRecvAt, target));
          const delay = Math.max(0, Math.ceil(deliverAt - now));
          const id = setTimeout(() => {
            timers.delete(id);
            const nextFn = queue.shift();
            nextFn?.();
          }, delay);
          timers.add(id);
        };
        return {
          get readyState() {
            return real.readyState;
          },
          get binaryType() {
            return real.binaryType;
          },
          set binaryType(v: string) {
            real.binaryType = v as BinaryType;
          },
          send(data: string | ArrayBuffer | Uint8Array) {
            scheduleFifo(() => {
              if (real.readyState === WebSocket.OPEN) {
                real.send(data);
              }
            }, "send");
          },
          close(code?: number, reason?: string) {
            for (const id of timers) clearTimeout(id);
            timers.clear();
            real.close(code, reason);
          },
          addEventListener(type: string, listener: (ev: MessageEvent | Event) => void) {
            if (type === "message") {
              real.addEventListener("message", (ev) => {
                scheduleFifo(() => {
                  listener(ev);
                  if (typeof ev.data === "string") {
                    try {
                      const parsed = JSON.parse(ev.data) as { type?: string; mode?: PipelineMode };
                      if (parsed.type === "pipeline.mode" && parsed.mode) {
                        rawServerModeAcks.push(parsed.mode);
                        if (rawServerModeAcks.length >= 3) {
                          resolveFinalRawModeAck?.();
                          resolveFinalRawModeAck = null;
                        }
                      }
                    } catch {
                      // ignore non-JSON frames
                    }
                  }
                }, "recv");
              });
            } else {
              real.addEventListener(type, listener as EventListener);
            }
          },
        } as unknown as import("./pipecat-session.ts").PipecatSocketLike;
      };

      type Phase = "pre" | "switching" | "turn2" | "bargein_wait" | "recovery";
      let phase: Phase = "pre";
      let postSwitchTracking = false;
      const postSwitchResolutions: VoiceTransportResolution[] = [];
      const postSwitchModeBadges: (string | undefined)[] = [];
      const preChunks: { bytes: number; rate: number }[] = [];
      const turn2Chunks: { bytes: number; rate: number }[] = [];
      const recoveryChunks: { bytes: number; rate: number }[] = [];
      let lastBargeInAck: { id: string | null; ackMs: number | null } | null = null;

      let resolveInitialAck: (() => void) | null = null;
      let resolvePreReady: (() => void) | null = null;
      let resolveTurn2Ready: (() => void) | null = null;
      let resolveBargeInAck: (() => void) | null = null;
      let resolveRecoveryReady: (() => void) | null = null;

      const ctrl = new VoiceTransportController(
        {
          onWireConfig: (sr) => {
            if (phase === "pre" && sr === 16_000) {
              resolveInitialAck?.();
              resolveInitialAck = null;
            }
          },
          onResolutionChange: (res) => {
            if (postSwitchTracking) {
              postSwitchResolutions.push({ ...res });
            }
          },
          onState: (st) => {
            if (postSwitchTracking) {
              postSwitchModeBadges.push(st.modeBadge);
            }
          },
          onAudioChunk: (pcm, sr) => {
            if (phase === "pre") {
              preChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (preChunks.length >= 4) {
                resolvePreReady?.();
                resolvePreReady = null;
              }
            } else if (phase === "turn2") {
              turn2Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn2Chunks.length >= 4) {
                resolveTurn2Ready?.();
                resolveTurn2Ready = null;
              }
            } else if (phase === "recovery") {
              recoveryChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (recoveryChunks.length >= 2) {
                resolveRecoveryReady?.();
                resolveRecoveryReady = null;
              }
            }
          },
          onInterrupted: (info) => {
            lastBargeInAck = info;
            if (phase === "bargein_wait") {
              resolveBargeInAck?.();
              resolveBargeInAck = null;
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}/ws`,
          wireSampleRate: 16_000,
          allowFallback: false,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          pipecatDeps: {
            skipMic: true,
            playback: fakePlayback,
            connectTimeoutMs: 5_000,
            socketFactory: jitterSocketFactory,
          },
        },
      );

      const initialAckP = new Promise<void>((r) => {
        resolveInitialAck = r;
      });
      await ctrl.start();
      await initialAckP;

      assert.equal(ctrl.isActive, true);
      assert.equal(socketsOpened, 1);
      assert.equal(ctrl.mode, "pipecat");
      assert.equal(ctrl.negotiatedWireSampleRate, 16_000);

      // Turn 1: stream a multi-frame utterance in pipecat mode at 16 kHz
      const preReadyP = new Promise<void>((r) => {
        resolvePreReady = r;
      });
      assert.equal(
        ctrl.sendText("Count slowly from one to twenty in full English words."),
        true,
      );
      await preReadyP;
      assert.ok(preChunks.length >= 4, "expected >=4 pre-switch 16 kHz frames");
      assert.ok(
        preChunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
        "all pre-switch chunks must be 1280 B @ 16000 Hz",
      );

      // Rapid mid-utterance pipecat -> whisper_loop -> pipecat switch under 4G FIFO jitter
      const finalAckP = new Promise<void>((r) => {
        resolveFinalRawModeAck = r;
      });
      phase = "switching";
      const switchStart = performance.now();
      const res1 = await ctrl.setPipelineMode("whisper_loop");
      assert.equal(res1.activeMode, "whisper_loop");
      const res2 = await ctrl.setPipelineMode("pipecat");
      assert.equal(res2.activeMode, "pipecat");
      assert.equal(res2.transport, "pipecat");

      // Start tracking any post-switch flicker while delayed server acks arrive over 4G jitter
      postSwitchTracking = true;
      await finalAckP;
      const modeSwitchAckMs = performance.now() - switchStart;

      assert.equal(socketsOpened, 1, "rapid mode switch must stay on the same WebSocket (0 reconnects)");
      assert.equal(ctrl.isActive, true);
      assert.equal(ctrl.mode, "pipecat");
      assert.equal(ctrl.resolution.activeMode, "pipecat");
      assert.equal(ctrl.resolution.requestedMode, "pipecat");
      assert.deepEqual(
        rawServerModeAcks,
        ["pipecat", "whisper_loop", "pipecat"],
        `expected raw server pipeline.mode acks ["pipecat","whisper_loop","pipecat"], got ${JSON.stringify(rawServerModeAcks)}`,
      );
      assert.ok(
        postSwitchResolutions.every((r) => r.activeMode === "pipecat"),
        `VoiceTransportController must never flicker to whisper_loop after rapid switch, got ${JSON.stringify(postSwitchResolutions)}`,
      );
      assert.ok(
        postSwitchModeBadges.every((b) => b === "Pipecat"),
        `modeBadge must stay "Pipecat" after rapid switch, got ${JSON.stringify(postSwitchModeBadges)}`,
      );
      assert.ok(
        modeSwitchAckMs >= 0 && modeSwitchAckMs < 800,
        `expected rapid mode switch ack < 800 ms under 4G jitter, got ${modeSwitchAckMs.toFixed(1)} ms`,
      );

      // Turn 2: verify clean live Piper TTS streaming at 16 kHz after rapid switch
      const pbCountBeforeTurn2 = playbackRates.length;
      const turn2ReadyP = new Promise<void>((r) => {
        resolveTurn2Ready = r;
      });
      phase = "turn2";
      assert.equal(
        ctrl.sendText("Count slowly from one to fifteen in full English words."),
        true,
      );
      await turn2ReadyP;
      assert.ok(turn2Chunks.length >= 4, "expected >=4 Turn-2 16 kHz frames after rapid switch");
      assert.ok(
        turn2Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
        "all Turn-2 frames must be 1280 B @ 16000 Hz",
      );
      const turn2PlaybackRates = playbackRates.slice(pbCountBeforeTurn2);
      assert.ok(turn2PlaybackRates.length >= 4, "expected Turn-2 LivePlayback calls");
      assert.ok(
        turn2PlaybackRates.every((r) => r === 16_000),
        `all Turn-2 LivePlayback calls must be 16000 Hz, got ${JSON.stringify(turn2PlaybackRates.slice(0, 6))}`,
      );

      // Mid-TTS barge-in + Turn 3 recovery on the same WebSocket under 4G FIFO jitter
      const bargeInAckP = new Promise<void>((r) => {
        resolveBargeInAck = r;
      });
      phase = "bargein_wait";
      const bargeInId = ctrl.sendBargeIn("ctrl-4g-rapid-mode-bi");
      assert.equal(bargeInId, "ctrl-4g-rapid-mode-bi");
      await bargeInAckP;
      assert.ok(
        lastBargeInAck && lastBargeInAck.ackMs !== null && lastBargeInAck.ackMs < 500,
        `expected barge-in ack < 500 ms under 4G jitter, got ${JSON.stringify(lastBargeInAck)}`,
      );

      const recoveryP = new Promise<void>((r) => {
        resolveRecoveryReady = r;
      });
      phase = "recovery";
      assert.equal(ctrl.sendText("Say ok."), true);
      await recoveryP;
      assert.ok(recoveryChunks.length >= 2, "expected >=2 Turn-3 recovery frames at 16 kHz");
      assert.ok(
        recoveryChunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
        "all Turn-3 recovery frames must be 1280 B @ 16000 Hz",
      );

      ctrl.end();
      assert.equal(ctrl.isActive, false);
      assert.equal(socketsOpened, 1);
      assert.ok(playbackInterrupts >= 1, "expected playback interrupt on barge-in");
    } finally {
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("suppresses both stale whisper_loop and 8000 Hz acks on simultaneous rapid mid-utterance mode + wire.config switch under phone-4G FIFO jitter (--real-local --hands-free)", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
    const proc = spawn(
      venvPython,
      [
        "server/pipecat/ws_server.py",
        "--mode",
        "pipecat",
        "--real-local",
        "--hands-free",
        "--no-warmup",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          VS_VAD: "silero",
          VS_WHISPER_STT: "faster",
          VS_WHISPER_LLM: "llama",
          VS_WHISPER_TTS: "piper",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    // Deterministic seeded PRNG for loopback-emulated 4G phone jitter (25..55 ms one-way)
    let seed = 483;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };

    try {
      const ready = await waitForPort(port, 30_000);
      assert.equal(ready, true, "ws_server.py --real-local --hands-free did not bind in time");

      let socketsOpened = 0;
      const rawServerModeAcks: PipelineMode[] = [];
      const rawServerWireAcks: number[] = [];
      const playbackRates: (number | undefined)[] = [];
      let playbackInterrupts = 0;
      let isPlaying = false;

      const fakePlayback: LivePlayback = {
        get isPlaying() {
          return isPlaying;
        },
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          playbackRates.push(sampleRate);
          isPlaying = true;
        },
        interrupt() {
          playbackInterrupts += 1;
          isPlaying = false;
        },
        close() {
          isPlaying = false;
        },
      };

      let resolveBothFinalAcks: (() => void) | null = null;
      const maybeResolveBothFinalAcks = () => {
        if (rawServerModeAcks.length >= 3 && rawServerWireAcks.length >= 3) {
          resolveBothFinalAcks?.();
          resolveBothFinalAcks = null;
        }
      };

      // TCP/WebSocket-accurate FIFO jitter proxy (25..55 ms one-way) observing raw pipeline.mode + wire.config acks
      const jitterSocketFactory = (url: string) => {
        socketsOpened += 1;
        const real = new WebSocket(url);
        real.binaryType = "arraybuffer";
        const timers = new Set<ReturnType<typeof setTimeout>>();
        const sendQueue: Array<() => void> = [];
        const recvQueue: Array<() => void> = [];
        let nextSendAt = 0;
        let nextRecvAt = 0;
        const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
          const queue = dir === "send" ? sendQueue : recvQueue;
          queue.push(fn);
          const now = performance.now();
          const target = now + nextJitterMs();
          const deliverAt =
            dir === "send"
              ? (nextSendAt = Math.max(nextSendAt, target))
              : (nextRecvAt = Math.max(nextRecvAt, target));
          const delay = Math.max(0, Math.ceil(deliverAt - now));
          const id = setTimeout(() => {
            timers.delete(id);
            const nextFn = queue.shift();
            nextFn?.();
          }, delay);
          timers.add(id);
        };
        return {
          get readyState() {
            return real.readyState;
          },
          get binaryType() {
            return real.binaryType;
          },
          set binaryType(v: string) {
            real.binaryType = v as BinaryType;
          },
          send(data: string | ArrayBuffer | Uint8Array) {
            scheduleFifo(() => {
              if (real.readyState === WebSocket.OPEN) {
                real.send(data);
              }
            }, "send");
          },
          close(code?: number, reason?: string) {
            for (const id of timers) clearTimeout(id);
            timers.clear();
            real.close(code, reason);
          },
          addEventListener(type: string, listener: (ev: MessageEvent | Event) => void) {
            if (type === "message") {
              real.addEventListener("message", (ev) => {
                scheduleFifo(() => {
                  listener(ev);
                  if (typeof ev.data === "string") {
                    try {
                      const parsed = JSON.parse(ev.data) as {
                        type?: string;
                        mode?: PipelineMode;
                        sample_rate?: number;
                      };
                      if (parsed.type === "pipeline.mode" && parsed.mode) {
                        rawServerModeAcks.push(parsed.mode);
                      } else if (
                        parsed.type === "wire.config" &&
                        typeof parsed.sample_rate === "number"
                      ) {
                        rawServerWireAcks.push(parsed.sample_rate);
                      }
                    } catch {
                      // ignore non-JSON frames
                    }
                  }
                  maybeResolveBothFinalAcks();
                }, "recv");
              });
            } else {
              real.addEventListener(type, listener as EventListener);
            }
          },
        } as unknown as import("./pipecat-session.ts").PipecatSocketLike;
      };

      type Phase = "pre" | "switching" | "turn2" | "bargein_wait" | "recovery";
      let phase: Phase = "pre";
      let postSwitchTracking = false;
      const postSwitchResolutions: VoiceTransportResolution[] = [];
      const postSwitchModeBadges: (string | undefined)[] = [];
      const postSwitchWireAcks: number[] = [];
      const switchingAudioLeaks: { bytes: number; rate: number }[] = [];
      const preChunks: { bytes: number; rate: number }[] = [];
      const turn2Chunks: { bytes: number; rate: number }[] = [];
      const recoveryChunks: { bytes: number; rate: number }[] = [];
      let lastBargeInAck: { id: string | null; ackMs: number | null } | null = null;

      let resolveInitialAck: (() => void) | null = null;
      let resolvePreReady: (() => void) | null = null;
      let resolveTurn2Ready: (() => void) | null = null;
      let resolveBargeInAck: (() => void) | null = null;
      let resolveRecoveryReady: (() => void) | null = null;

      const ctrl = new VoiceTransportController(
        {
          onWireConfig: (sr) => {
            if (phase === "pre" && sr === 16_000) {
              resolveInitialAck?.();
              resolveInitialAck = null;
            }
            if (postSwitchTracking) {
              postSwitchWireAcks.push(sr);
            }
          },
          onResolutionChange: (res) => {
            if (postSwitchTracking) {
              postSwitchResolutions.push({ ...res });
            }
          },
          onState: (st) => {
            if (postSwitchTracking) {
              postSwitchModeBadges.push(st.modeBadge);
            }
          },
          onAudioChunk: (pcm, sr) => {
            if (phase === "pre") {
              preChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (preChunks.length >= 4) {
                resolvePreReady?.();
                resolvePreReady = null;
              }
            } else if (phase === "switching") {
              switchingAudioLeaks.push({ bytes: pcm.byteLength, rate: sr });
            } else if (phase === "turn2") {
              turn2Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn2Chunks.length >= 4) {
                resolveTurn2Ready?.();
                resolveTurn2Ready = null;
              }
            } else if (phase === "recovery") {
              recoveryChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (recoveryChunks.length >= 2) {
                resolveRecoveryReady?.();
                resolveRecoveryReady = null;
              }
            }
          },
          onInterrupted: (info) => {
            lastBargeInAck = info;
            if (phase === "bargein_wait") {
              resolveBargeInAck?.();
              resolveBargeInAck = null;
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}/ws`,
          wireSampleRate: 16_000,
          allowFallback: false,
          pipecatDeps: {
            skipMic: true,
            playback: fakePlayback,
            connectTimeoutMs: 5_000,
            socketFactory: jitterSocketFactory,
          },
        },
      );

      const initialAckP = new Promise<void>((r) => {
        resolveInitialAck = r;
      });
      await ctrl.start();
      await initialAckP;

      assert.equal(ctrl.isActive, true);
      assert.equal(socketsOpened, 1);
      assert.equal(ctrl.mode, "pipecat");
      assert.equal(ctrl.negotiatedWireSampleRate, 16_000);

      // Turn 1: stream a multi-frame utterance in pipecat mode at 16 kHz
      const preReadyP = new Promise<void>((r) => {
        resolvePreReady = r;
      });
      assert.equal(
        ctrl.sendText("Count slowly from one to twenty in full English words."),
        true,
      );
      await preReadyP;
      assert.ok(preChunks.length >= 4, "expected >=4 pre-switch 16 kHz frames");
      assert.ok(
        preChunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
        "all pre-switch chunks must be 1280 B @ 16000 Hz",
      );

      // Simultaneous rapid mid-utterance mode (pipecat -> whisper_loop -> pipecat)
      // AND wire.config (16000 -> 8000 -> 16000) switching under 4G FIFO jitter
      const bothFinalAcksP = new Promise<void>((r) => {
        resolveBothFinalAcks = r;
      });
      phase = "switching";
      const switchStart = performance.now();
      const res1 = await ctrl.setPipelineMode("whisper_loop");
      assert.equal(res1.activeMode, "whisper_loop");
      const rate1 = await ctrl.setWireSampleRate(8_000);
      assert.equal(rate1, 8_000);
      const res2 = await ctrl.setPipelineMode("pipecat");
      assert.equal(res2.activeMode, "pipecat");
      assert.equal(res2.transport, "pipecat");
      const rate2 = await ctrl.setWireSampleRate(16_000);
      assert.equal(rate2, 16_000);

      // Start tracking post-switch flicker while delayed server acks drain over 4G jitter
      postSwitchTracking = true;
      await bothFinalAcksP;
      const combinedSwitchAckMs = performance.now() - switchStart;

      assert.equal(
        socketsOpened,
        1,
        "simultaneous rapid mode + wire.config switch must stay on the same WebSocket (0 reconnects)",
      );
      assert.equal(ctrl.isActive, true);
      assert.equal(ctrl.mode, "pipecat");
      assert.equal(ctrl.resolution.activeMode, "pipecat");
      assert.equal(ctrl.resolution.requestedMode, "pipecat");
      assert.equal(ctrl.wireSampleRate, 16_000);
      assert.equal(ctrl.negotiatedWireSampleRate, 16_000);
      assert.deepEqual(
        rawServerModeAcks,
        ["pipecat", "whisper_loop", "pipecat"],
        `expected raw server pipeline.mode acks ["pipecat","whisper_loop","pipecat"], got ${JSON.stringify(rawServerModeAcks)}`,
      );
      assert.deepEqual(
        rawServerWireAcks,
        [16_000, 8_000, 16_000],
        `expected raw server wire.config acks [16000,8000,16000], got ${JSON.stringify(rawServerWireAcks)}`,
      );
      assert.ok(
        postSwitchResolutions.every((r) => r.activeMode === "pipecat"),
        `VoiceTransportController must never flicker to whisper_loop, got ${JSON.stringify(postSwitchResolutions)}`,
      );
      assert.ok(
        postSwitchModeBadges.every((b) => b === "Pipecat"),
        `modeBadge must stay "Pipecat", got ${JSON.stringify(postSwitchModeBadges)}`,
      );
      assert.ok(
        postSwitchWireAcks.every((sr) => sr === 16_000),
        `stale 8000 Hz wire.config ack must be suppressed, got ${JSON.stringify(postSwitchWireAcks)}`,
      );
      assert.equal(
        switchingAudioLeaks.length,
        0,
        `expected 0 leaked audio frames during simultaneous rapid switch, got ${switchingAudioLeaks.length}`,
      );
      assert.ok(
        combinedSwitchAckMs >= 0 && combinedSwitchAckMs < 800,
        `expected combined rapid switch ack < 800 ms under 4G jitter, got ${combinedSwitchAckMs.toFixed(1)} ms`,
      );

      // Turn 2: verify clean live Piper TTS streaming at 16 kHz after simultaneous rapid switch
      const pbCountBeforeTurn2 = playbackRates.length;
      const turn2ReadyP = new Promise<void>((r) => {
        resolveTurn2Ready = r;
      });
      phase = "turn2";
      assert.equal(
        ctrl.sendText("Count slowly from one to fifteen in full English words."),
        true,
      );
      await turn2ReadyP;
      assert.ok(turn2Chunks.length >= 4, "expected >=4 Turn-2 16 kHz frames after rapid switch");
      assert.ok(
        turn2Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
        "all Turn-2 frames must be 1280 B @ 16000 Hz",
      );
      const turn2PlaybackRates = playbackRates.slice(pbCountBeforeTurn2);
      assert.ok(turn2PlaybackRates.length >= 4, "expected Turn-2 LivePlayback calls");
      assert.ok(
        turn2PlaybackRates.every((r) => r === 16_000),
        `all Turn-2 LivePlayback calls must be 16000 Hz, got ${JSON.stringify(turn2PlaybackRates.slice(0, 6))}`,
      );

      // Mid-TTS barge-in + Turn 3 recovery on the same WebSocket under 4G FIFO jitter
      const bargeInAckP = new Promise<void>((r) => {
        resolveBargeInAck = r;
      });
      phase = "bargein_wait";
      const bargeInId = ctrl.sendBargeIn("ctrl-4g-rapid-combined-bi");
      assert.equal(bargeInId, "ctrl-4g-rapid-combined-bi");
      await bargeInAckP;
      assert.ok(
        lastBargeInAck && lastBargeInAck.ackMs !== null && lastBargeInAck.ackMs < 500,
        `expected barge-in ack < 500 ms under 4G jitter, got ${JSON.stringify(lastBargeInAck)}`,
      );

      const recoveryP = new Promise<void>((r) => {
        resolveRecoveryReady = r;
      });
      phase = "recovery";
      assert.equal(ctrl.sendText("Say ok."), true);
      await recoveryP;
      assert.ok(recoveryChunks.length >= 2, "expected >=2 Turn-3 recovery frames at 16 kHz");
      assert.ok(
        recoveryChunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
        "all Turn-3 recovery frames must be 1280 B @ 16000 Hz",
      );

      ctrl.end();
      assert.equal(ctrl.isActive, false);
      assert.equal(socketsOpened, 1);
      assert.ok(playbackInterrupts >= 1, "expected playback interrupt on barge-in");
    } finally {
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("suppresses both stale pipecat and 16000 Hz acks on simultaneous rapid mid-utterance narrowband mode + wire.config switch under phone-4G FIFO jitter (--real-local --hands-free)", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
    const proc = spawn(
      venvPython,
      [
        "server/pipecat/ws_server.py",
        "--mode",
        "whisper_loop",
        "--real-local",
        "--hands-free",
        "--no-warmup",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          VS_VAD: "silero",
          VS_WHISPER_STT: "faster",
          VS_WHISPER_LLM: "llama",
          VS_WHISPER_TTS: "piper",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    // Deterministic seeded PRNG for loopback-emulated 4G phone jitter (25..55 ms one-way)
    let seed = 484;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };

    try {
      const ready = await waitForPort(port, 30_000);
      assert.equal(ready, true, "ws_server.py --mode whisper_loop --real-local --hands-free did not bind in time");

      let socketsOpened = 0;
      const rawServerModeAcks: PipelineMode[] = [];
      const rawServerWireAcks: number[] = [];
      const playbackRates: (number | undefined)[] = [];
      let playbackInterrupts = 0;
      let isPlaying = false;

      const fakePlayback: LivePlayback = {
        get isPlaying() {
          return isPlaying;
        },
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          playbackRates.push(sampleRate);
          isPlaying = true;
        },
        interrupt() {
          playbackInterrupts += 1;
          isPlaying = false;
        },
        close() {
          isPlaying = false;
        },
      };

      let resolveBothFinalAcks: (() => void) | null = null;
      const maybeResolveBothFinalAcks = () => {
        if (rawServerModeAcks.length >= 3 && rawServerWireAcks.length >= 3) {
          resolveBothFinalAcks?.();
          resolveBothFinalAcks = null;
        }
      };

      // TCP/WebSocket-accurate FIFO jitter proxy (25..55 ms one-way) observing raw pipeline.mode + wire.config acks
      const jitterSocketFactory = (url: string) => {
        socketsOpened += 1;
        const real = new WebSocket(url);
        real.binaryType = "arraybuffer";
        const timers = new Set<ReturnType<typeof setTimeout>>();
        const sendQueue: Array<() => void> = [];
        const recvQueue: Array<() => void> = [];
        let nextSendAt = 0;
        let nextRecvAt = 0;
        const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
          const queue = dir === "send" ? sendQueue : recvQueue;
          queue.push(fn);
          const now = performance.now();
          const target = now + nextJitterMs();
          const deliverAt =
            dir === "send"
              ? (nextSendAt = Math.max(nextSendAt, target))
              : (nextRecvAt = Math.max(nextRecvAt, target));
          const delay = Math.max(0, Math.ceil(deliverAt - now));
          const id = setTimeout(() => {
            timers.delete(id);
            const nextFn = queue.shift();
            nextFn?.();
          }, delay);
          timers.add(id);
        };
        return {
          get readyState() {
            return real.readyState;
          },
          get binaryType() {
            return real.binaryType;
          },
          set binaryType(v: BinaryType) {
            real.binaryType = v;
          },
          send(data: string | ArrayBuffer | Uint8Array) {
            scheduleFifo(() => {
              if (real.readyState === WebSocket.OPEN) {
                real.send(data);
              }
            }, "send");
          },
          close(code?: number, reason?: string) {
            for (const id of timers) clearTimeout(id);
            timers.clear();
            real.close(code, reason);
          },
          addEventListener(type: string, listener: (ev: MessageEvent | Event) => void) {
            if (type === "message") {
              real.addEventListener("message", (ev) => {
                scheduleFifo(() => {
                  listener(ev);
                  if (typeof ev.data === "string") {
                    try {
                      const parsed = JSON.parse(ev.data) as {
                        type?: string;
                        mode?: PipelineMode;
                        sample_rate?: number;
                      };
                      if (parsed.type === "pipeline.mode" && parsed.mode) {
                        rawServerModeAcks.push(parsed.mode);
                      } else if (
                        parsed.type === "wire.config" &&
                        typeof parsed.sample_rate === "number"
                      ) {
                        rawServerWireAcks.push(parsed.sample_rate);
                      }
                    } catch {
                      // ignore non-JSON frames
                    }
                  }
                  maybeResolveBothFinalAcks();
                }, "recv");
              });
            } else {
              real.addEventListener(type, listener as EventListener);
            }
          },
        } as unknown as import("./pipecat-session.ts").PipecatSocketLike;
      };

      type Phase = "pre" | "switching" | "turn2" | "bargein_wait" | "recovery";
      let phase: Phase = "pre";
      let postSwitchTracking = false;
      const postSwitchResolutions: VoiceTransportResolution[] = [];
      const postSwitchModeBadges: (string | undefined)[] = [];
      const postSwitchWireAcks: number[] = [];
      const switchingAudioLeaks: { bytes: number; rate: number }[] = [];
      const preChunks: { bytes: number; rate: number }[] = [];
      const turn2Chunks: { bytes: number; rate: number }[] = [];
      const recoveryChunks: { bytes: number; rate: number }[] = [];
      let lastBargeInAck: { id: string | null; ackMs: number | null } | null = null;

      let resolveInitialAck: (() => void) | null = null;
      let resolvePreReady: (() => void) | null = null;
      let resolveTurn2Ready: (() => void) | null = null;
      let resolveBargeInAck: (() => void) | null = null;
      let resolveRecoveryReady: (() => void) | null = null;

      const ctrl = new VoiceTransportController(
        {
          onWireConfig: (sr) => {
            if (phase === "pre" && sr === 8_000) {
              resolveInitialAck?.();
              resolveInitialAck = null;
            }
            if (postSwitchTracking) {
              postSwitchWireAcks.push(sr);
            }
          },
          onResolutionChange: (res) => {
            if (postSwitchTracking) {
              postSwitchResolutions.push({ ...res });
            }
          },
          onState: (st) => {
            if (postSwitchTracking) {
              postSwitchModeBadges.push(st.modeBadge);
            }
          },
          onAudioChunk: (pcm, sr) => {
            if (phase === "pre") {
              preChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (preChunks.length >= 4) {
                resolvePreReady?.();
                resolvePreReady = null;
              }
            } else if (phase === "switching") {
              switchingAudioLeaks.push({ bytes: pcm.byteLength, rate: sr });
            } else if (phase === "turn2") {
              turn2Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn2Chunks.length >= 4) {
                resolveTurn2Ready?.();
                resolveTurn2Ready = null;
              }
            } else if (phase === "recovery") {
              recoveryChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (recoveryChunks.length >= 2) {
                resolveRecoveryReady?.();
                resolveRecoveryReady = null;
              }
            }
          },
          onInterrupted: (info) => {
            lastBargeInAck = info;
            if (phase === "bargein_wait") {
              resolveBargeInAck?.();
              resolveBargeInAck = null;
            }
          },
        },
        {
          pipelineMode: "whisper_loop",
          pipecatWsUrl: `ws://127.0.0.1:${port}/ws`,
          wireSampleRate: 8_000,
          allowFallback: false,
          pipecatDeps: {
            skipMic: true,
            playback: fakePlayback,
            connectTimeoutMs: 5_000,
            socketFactory: jitterSocketFactory,
          },
        },
      );

      const initialAckP = new Promise<void>((r) => {
        resolveInitialAck = r;
      });
      await ctrl.start();
      await initialAckP;

      assert.equal(ctrl.isActive, true);
      assert.equal(socketsOpened, 1);
      assert.equal(ctrl.mode, "whisper_loop");
      assert.equal(ctrl.negotiatedWireSampleRate, 8_000);

      // Turn 1: stream a multi-frame utterance in whisper_loop mode at 8 kHz narrowband
      const preReadyP = new Promise<void>((r) => {
        resolvePreReady = r;
      });
      assert.equal(
        ctrl.sendText("Count slowly from one to twenty in full English words."),
        true,
      );
      await preReadyP;
      assert.ok(preChunks.length >= 4, "expected >=4 pre-switch 8 kHz frames");
      assert.ok(
        preChunks.every((c) => c.rate === 8_000 && c.bytes === 640),
        "all pre-switch chunks must be 640 B @ 8000 Hz",
      );

      // Simultaneous rapid mid-utterance mode (whisper_loop -> pipecat -> whisper_loop)
      // AND wire.config (8000 -> 16000 -> 8000) switching under 4G FIFO jitter
      const bothFinalAcksP = new Promise<void>((r) => {
        resolveBothFinalAcks = r;
      });
      phase = "switching";
      const switchStart = performance.now();
      const res1 = await ctrl.setPipelineMode("pipecat");
      assert.equal(res1.activeMode, "pipecat");
      const rate1 = await ctrl.setWireSampleRate(16_000);
      assert.equal(rate1, 16_000);
      const res2 = await ctrl.setPipelineMode("whisper_loop");
      assert.equal(res2.activeMode, "whisper_loop");
      assert.equal(res2.transport, "pipecat");
      const rate2 = await ctrl.setWireSampleRate(8_000);
      assert.equal(rate2, 8_000);

      // Start tracking post-switch flicker while delayed server acks drain over 4G jitter
      postSwitchTracking = true;
      await bothFinalAcksP;
      const combinedSwitchAckMs = performance.now() - switchStart;

      assert.equal(
        socketsOpened,
        1,
        "simultaneous rapid narrowband mode + wire.config switch must stay on the same WebSocket (0 reconnects)",
      );
      assert.equal(ctrl.isActive, true);
      assert.equal(ctrl.mode, "whisper_loop");
      assert.equal(ctrl.resolution.activeMode, "whisper_loop");
      assert.equal(ctrl.resolution.requestedMode, "whisper_loop");
      assert.equal(ctrl.wireSampleRate, 8_000);
      assert.equal(ctrl.negotiatedWireSampleRate, 8_000);
      assert.deepEqual(
        rawServerModeAcks,
        ["whisper_loop", "pipecat", "whisper_loop"],
        `expected raw server pipeline.mode acks ["whisper_loop","pipecat","whisper_loop"], got ${JSON.stringify(rawServerModeAcks)}`,
      );
      assert.deepEqual(
        rawServerWireAcks,
        [8_000, 16_000, 8_000],
        `expected raw server wire.config acks [8000,16000,8000], got ${JSON.stringify(rawServerWireAcks)}`,
      );
      assert.ok(
        postSwitchResolutions.every((r) => r.activeMode === "whisper_loop"),
        `VoiceTransportController must never flicker to pipecat, got ${JSON.stringify(postSwitchResolutions)}`,
      );
      assert.ok(
        postSwitchModeBadges.every((b) => b === "Whisper"),
        `modeBadge must stay "Whisper", got ${JSON.stringify(postSwitchModeBadges)}`,
      );
      assert.ok(
        postSwitchWireAcks.every((sr) => sr === 8_000),
        `stale 16000 Hz wire.config ack must be suppressed, got ${JSON.stringify(postSwitchWireAcks)}`,
      );
      assert.equal(
        switchingAudioLeaks.length,
        0,
        `expected 0 leaked audio frames during simultaneous rapid narrowband switch, got ${switchingAudioLeaks.length}`,
      );
      assert.ok(
        combinedSwitchAckMs >= 0 && combinedSwitchAckMs < 800,
        `expected combined rapid narrowband switch ack < 800 ms under 4G jitter, got ${combinedSwitchAckMs.toFixed(1)} ms`,
      );

      // Turn 2: verify clean live Piper TTS streaming at 8 kHz narrowband after simultaneous rapid switch
      const pbCountBeforeTurn2 = playbackRates.length;
      const turn2ReadyP = new Promise<void>((r) => {
        resolveTurn2Ready = r;
      });
      phase = "turn2";
      assert.equal(
        ctrl.sendText("Count slowly from one to fifteen in full English words."),
        true,
      );
      await turn2ReadyP;
      assert.ok(turn2Chunks.length >= 4, "expected >=4 Turn-2 8 kHz frames after rapid switch");
      assert.ok(
        turn2Chunks.every((c) => c.rate === 8_000 && c.bytes === 640),
        "all Turn-2 frames must be 640 B @ 8000 Hz",
      );
      const turn2PlaybackRates = playbackRates.slice(pbCountBeforeTurn2);
      assert.ok(turn2PlaybackRates.length >= 4, "expected Turn-2 LivePlayback calls");
      assert.ok(
        turn2PlaybackRates.every((r) => r === 8_000),
        `all Turn-2 LivePlayback calls must be 8000 Hz, got ${JSON.stringify(turn2PlaybackRates.slice(0, 6))}`,
      );

      // Mid-TTS barge-in + Turn 3 narrowband recovery on the same WebSocket under 4G FIFO jitter
      const bargeInAckP = new Promise<void>((r) => {
        resolveBargeInAck = r;
      });
      phase = "bargein_wait";
      const bargeInId = ctrl.sendBargeIn("ctrl-4g-rapid-narrowband-bi");
      assert.equal(bargeInId, "ctrl-4g-rapid-narrowband-bi");
      await bargeInAckP;
      assert.ok(
        lastBargeInAck && lastBargeInAck.ackMs !== null && lastBargeInAck.ackMs < 500,
        `expected barge-in ack < 500 ms under 4G jitter, got ${JSON.stringify(lastBargeInAck)}`,
      );

      const recoveryP = new Promise<void>((r) => {
        resolveRecoveryReady = r;
      });
      phase = "recovery";
      assert.equal(ctrl.sendText("Say ok."), true);
      await recoveryP;
      assert.ok(recoveryChunks.length >= 2, "expected >=2 Turn-3 narrowband recovery frames at 8 kHz");
      assert.ok(
        recoveryChunks.every((c) => c.rate === 8_000 && c.bytes === 640),
        "all Turn-3 recovery frames must be 640 B @ 8000 Hz",
      );

      ctrl.end();
      assert.equal(ctrl.isActive, false);
      assert.equal(socketsOpened, 1);
      assert.ok(playbackInterrupts >= 1, "expected playback interrupt on barge-in");
    } finally {
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("handles mid-utterance barge-in interleaved with simultaneous rapid pipeline.mode + wire.config switch under phone-4G FIFO jitter (--real-local --hands-free)", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
    const proc = spawn(
      venvPython,
      [
        "server/pipecat/ws_server.py",
        "--mode",
        "pipecat",
        "--real-local",
        "--hands-free",
        "--no-warmup",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          VS_VAD: "silero",
          VS_WHISPER_STT: "faster",
          VS_WHISPER_LLM: "llama",
          VS_WHISPER_TTS: "piper",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    // Deterministic seeded PRNG for loopback-emulated 4G phone jitter (25..55 ms one-way)
    let seed = 485;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };

    try {
      const ready = await waitForPort(port, 30_000);
      assert.equal(ready, true, "ws_server.py --mode pipecat --real-local --hands-free did not bind in time");

      let socketsOpened = 0;
      const rawServerModeAcks: PipelineMode[] = [];
      const rawServerWireAcks: number[] = [];
      const rawServerInterrupted: Array<{ id?: string; source?: string }> = [];
      const playbackRates: (number | undefined)[] = [];
      let playbackInterrupts = 0;
      let isPlaying = false;

      const fakePlayback: LivePlayback = {
        get isPlaying() {
          return isPlaying;
        },
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          playbackRates.push(sampleRate);
          isPlaying = true;
        },
        interrupt() {
          playbackInterrupts += 1;
          isPlaying = false;
        },
        close() {
          isPlaying = false;
        },
      };

      const interleavedBargeId = "bi-interleaved-485";
      let resolveInterleavedSettled: (() => void) | null = null;
      const maybeResolveInterleavedSettled = () => {
        const hasExplicitBargeAck = rawServerInterrupted.some(
          (ev) => ev.id === interleavedBargeId,
        );
        if (
          rawServerModeAcks.length >= 3 &&
          rawServerWireAcks.length >= 3 &&
          hasExplicitBargeAck
        ) {
          resolveInterleavedSettled?.();
          resolveInterleavedSettled = null;
        }
      };

      // TCP/WebSocket-accurate FIFO jitter proxy (25..55 ms one-way)
      const jitterSocketFactory = (url: string) => {
        socketsOpened += 1;
        const real = new WebSocket(url);
        real.binaryType = "arraybuffer";
        const timers = new Set<ReturnType<typeof setTimeout>>();
        const sendQueue: Array<() => void> = [];
        const recvQueue: Array<() => void> = [];
        let nextSendAt = 0;
        let nextRecvAt = 0;
        const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
          const queue = dir === "send" ? sendQueue : recvQueue;
          queue.push(fn);
          const now = performance.now();
          const target = now + nextJitterMs();
          const deliverAt =
            dir === "send"
              ? (nextSendAt = Math.max(nextSendAt, target))
              : (nextRecvAt = Math.max(nextRecvAt, target));
          const delay = Math.max(0, Math.ceil(deliverAt - now));
          const id = setTimeout(() => {
            timers.delete(id);
            const nextFn = queue.shift();
            nextFn?.();
          }, delay);
          timers.add(id);
        };
        return {
          get readyState() {
            return real.readyState;
          },
          get binaryType() {
            return real.binaryType;
          },
          set binaryType(v: string) {
            real.binaryType = v as BinaryType;
          },
          send(data: string | ArrayBuffer | Uint8Array) {
            scheduleFifo(() => {
              if (real.readyState === WebSocket.OPEN) {
                real.send(data);
              }
            }, "send");
          },
          close(code?: number, reason?: string) {
            for (const id of timers) clearTimeout(id);
            timers.clear();
            real.close(code, reason);
          },
          addEventListener(type: string, listener: (ev: MessageEvent | Event) => void) {
            if (type === "message") {
              real.addEventListener("message", (ev) => {
                scheduleFifo(() => {
                  listener(ev);
                  if (typeof ev.data === "string") {
                    try {
                      const parsed = JSON.parse(ev.data) as {
                        type?: string;
                        mode?: PipelineMode;
                        sample_rate?: number;
                        id?: string;
                        source?: string;
                      };
                      if (parsed.type === "pipeline.mode" && parsed.mode) {
                        rawServerModeAcks.push(parsed.mode);
                      } else if (
                        parsed.type === "wire.config" &&
                        typeof parsed.sample_rate === "number"
                      ) {
                        rawServerWireAcks.push(parsed.sample_rate);
                      } else if (parsed.type === "interrupted") {
                        rawServerInterrupted.push({
                          id: parsed.id,
                          source: parsed.source,
                        });
                      }
                    } catch {
                      // ignore non-JSON frames
                    }
                  }
                  maybeResolveInterleavedSettled();
                }, "recv");
              });
            } else {
              real.addEventListener(type, listener as EventListener);
            }
          },
        } as unknown as import("./pipecat-session.ts").PipecatSocketLike;
      };

      type Phase = "pre" | "interleaved" | "turn2" | "bargein_wait" | "recovery";
      let phase: Phase = "pre";
      let postSwitchTracking = false;
      const postSwitchResolutions: VoiceTransportResolution[] = [];
      const postSwitchModeBadges: (string | undefined)[] = [];
      const postSwitchWireAcks: number[] = [];
      const interleavedAudioLeaks: { bytes: number; rate: number }[] = [];
      const interleavedInterruptedCallbacks: Array<{ id: string | null; ackMs: number | null }> = [];
      const preChunks: { bytes: number; rate: number }[] = [];
      const turn2Chunks: { bytes: number; rate: number }[] = [];
      const recoveryChunks: { bytes: number; rate: number }[] = [];
      let postBargeInAck: { id: string | null; ackMs: number | null } | null = null;

      let resolveInitialAck: (() => void) | null = null;
      let resolvePreReady: (() => void) | null = null;
      let resolveTurn2Ready: (() => void) | null = null;
      let resolvePostBargeInAck: (() => void) | null = null;
      let resolveRecoveryReady: (() => void) | null = null;

      const ctrl = new VoiceTransportController(
        {
          onWireConfig: (sr) => {
            if (phase === "pre" && sr === 16_000) {
              resolveInitialAck?.();
              resolveInitialAck = null;
            }
            if (postSwitchTracking) {
              postSwitchWireAcks.push(sr);
            }
          },
          onResolutionChange: (res) => {
            if (postSwitchTracking) {
              postSwitchResolutions.push({ ...res });
            }
          },
          onState: (st) => {
            if (postSwitchTracking) {
              postSwitchModeBadges.push(st.modeBadge);
            }
          },
          onAudioChunk: (pcm, sr) => {
            if (phase === "pre") {
              preChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (preChunks.length >= 4) {
                resolvePreReady?.();
                resolvePreReady = null;
              }
            } else if (phase === "interleaved") {
              interleavedAudioLeaks.push({ bytes: pcm.byteLength, rate: sr });
            } else if (phase === "turn2") {
              turn2Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn2Chunks.length >= 4) {
                resolveTurn2Ready?.();
                resolveTurn2Ready = null;
              }
            } else if (phase === "recovery") {
              recoveryChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (recoveryChunks.length >= 2) {
                resolveRecoveryReady?.();
                resolveRecoveryReady = null;
              }
            }
          },
          onInterrupted: (info) => {
            if (phase === "interleaved") {
              interleavedInterruptedCallbacks.push({ ...info });
            } else if (phase === "bargein_wait" && info.id === "bi-post-485") {
              postBargeInAck = info;
              resolvePostBargeInAck?.();
              resolvePostBargeInAck = null;
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}/ws`,
          wireSampleRate: 16_000,
          allowFallback: false,
          pipecatDeps: {
            skipMic: true,
            playback: fakePlayback,
            connectTimeoutMs: 5_000,
            socketFactory: jitterSocketFactory,
          },
        },
      );

      const initialAckP = new Promise<void>((r) => {
        resolveInitialAck = r;
      });
      await ctrl.start();
      await initialAckP;

      assert.equal(ctrl.isActive, true);
      assert.equal(socketsOpened, 1);
      assert.equal(ctrl.mode, "pipecat");
      assert.equal(ctrl.negotiatedWireSampleRate, 16_000);

      // Turn 1: stream live Piper TTS at 16 kHz wideband
      const preReadyP = new Promise<void>((r) => {
        resolvePreReady = r;
      });
      assert.equal(
        ctrl.sendText("Count slowly from one to twenty in full English words."),
        true,
      );
      await preReadyP;
      assert.ok(preChunks.length >= 4, "expected >=4 Turn-1 16 kHz frames");
      assert.ok(
        preChunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
        "all Turn-1 chunks must be 1280 B @ 16000 Hz",
      );

      // Interleave explicit barge-in RIGHT BETWEEN rapid pipeline.mode + wire.config switches under 4G FIFO jitter
      const settledP = new Promise<void>((r) => {
        resolveInterleavedSettled = r;
      });
      phase = "interleaved";
      const burstStart = performance.now();
      const res1 = await ctrl.setPipelineMode("whisper_loop");
      assert.equal(res1.activeMode, "whisper_loop");
      const sentBargeId = ctrl.sendBargeIn(interleavedBargeId);
      assert.equal(sentBargeId, interleavedBargeId);
      const rate1 = await ctrl.setWireSampleRate(8_000);
      assert.equal(rate1, 8_000);
      const res2 = await ctrl.setPipelineMode("pipecat");
      assert.equal(res2.activeMode, "pipecat");
      const rate2 = await ctrl.setWireSampleRate(16_000);
      assert.equal(rate2, 16_000);

      postSwitchTracking = true;
      await settledP;
      const combinedBurstAckMs = performance.now() - burstStart;

      assert.equal(
        socketsOpened,
        1,
        "interleaved barge-in + mode + wire.config switch must stay on 1 WebSocket (0 reconnects)",
      );
      assert.equal(ctrl.isActive, true);
      assert.equal(ctrl.mode, "pipecat");
      assert.equal(ctrl.resolution.activeMode, "pipecat");
      assert.equal(ctrl.resolution.requestedMode, "pipecat");
      assert.equal(ctrl.wireSampleRate, 16_000);
      assert.equal(ctrl.negotiatedWireSampleRate, 16_000);
      assert.deepEqual(
        rawServerModeAcks,
        ["pipecat", "whisper_loop", "pipecat"],
        `expected raw server pipeline.mode acks ["pipecat","whisper_loop","pipecat"], got ${JSON.stringify(rawServerModeAcks)}`,
      );
      assert.deepEqual(
        rawServerWireAcks,
        [16_000, 8_000, 16_000],
        `expected raw server wire.config acks [16000,8000,16000], got ${JSON.stringify(rawServerWireAcks)}`,
      );
      assert.ok(
        rawServerInterrupted.some((ev) => ev.source === "mode_switch"),
        `expected mode_switch interrupted event from server, got ${JSON.stringify(rawServerInterrupted)}`,
      );
      const explicitBargeCb = interleavedInterruptedCallbacks.find(
        (ev) => ev.id === interleavedBargeId,
      );
      assert.ok(
        explicitBargeCb && explicitBargeCb.ackMs !== null && explicitBargeCb.ackMs >= 0 && explicitBargeCb.ackMs < 600,
        `expected interleaved explicit barge-in ack with non-null ackMs < 600 ms (not stolen by mode_switch), got ${JSON.stringify(interleavedInterruptedCallbacks)}`,
      );
      const untaggedNullCallbacks = interleavedInterruptedCallbacks.filter((ev) => ev.id === null);
      assert.ok(
        untaggedNullCallbacks.every((ev) => ev.ackMs === null),
        `mode_switch interrupted events must not steal pending barge-in ackMs, got ${JSON.stringify(interleavedInterruptedCallbacks)}`,
      );
      assert.ok(
        postSwitchResolutions.every((r) => r.activeMode === "pipecat"),
        `VoiceTransportController must never flicker to whisper_loop, got ${JSON.stringify(postSwitchResolutions)}`,
      );
      assert.ok(
        postSwitchModeBadges.every((b) => b === "Pipecat"),
        `modeBadge must stay "Pipecat", got ${JSON.stringify(postSwitchModeBadges)}`,
      );
      assert.ok(
        postSwitchWireAcks.every((sr) => sr === 16_000),
        `stale 8000 Hz wire.config ack must be suppressed, got ${JSON.stringify(postSwitchWireAcks)}`,
      );
      assert.equal(
        interleavedAudioLeaks.length,
        0,
        `expected 0 leaked audio frames during interleaved barge-in + switch, got ${interleavedAudioLeaks.length}`,
      );
      assert.ok(
        combinedBurstAckMs >= 0 && combinedBurstAckMs < 900,
        `expected combined interleaved burst ack < 900 ms under 4G jitter, got ${combinedBurstAckMs.toFixed(1)} ms`,
      );

      // Turn 2: verify clean live Piper TTS streaming at 16 kHz after interleaved barge-in + switch
      const pbCountBeforeTurn2 = playbackRates.length;
      const turn2ReadyP = new Promise<void>((r) => {
        resolveTurn2Ready = r;
      });
      phase = "turn2";
      assert.equal(
        ctrl.sendText("Count slowly from one to fifteen in full English words."),
        true,
      );
      await turn2ReadyP;
      assert.ok(turn2Chunks.length >= 4, "expected >=4 Turn-2 16 kHz frames");
      assert.ok(
        turn2Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
        "all Turn-2 frames must be 1280 B @ 16000 Hz",
      );
      const turn2PlaybackRates = playbackRates.slice(pbCountBeforeTurn2);
      assert.ok(turn2PlaybackRates.length >= 4, "expected Turn-2 LivePlayback calls");
      assert.ok(
        turn2PlaybackRates.every((r) => r === 16_000),
        `all Turn-2 LivePlayback calls must be 16000 Hz, got ${JSON.stringify(turn2PlaybackRates.slice(0, 6))}`,
      );

      // Follow-up mid-TTS barge-in + Turn-3 recovery on the same WebSocket
      const postBargeP = new Promise<void>((r) => {
        resolvePostBargeInAck = r;
      });
      phase = "bargein_wait";
      assert.equal(ctrl.sendBargeIn("bi-post-485"), "bi-post-485");
      await postBargeP;
      assert.ok(
        postBargeInAck && postBargeInAck.ackMs !== null && postBargeInAck.ackMs < 500,
        `expected follow-up barge-in ack < 500 ms under 4G jitter, got ${JSON.stringify(postBargeInAck)}`,
      );

      const recoveryP = new Promise<void>((r) => {
        resolveRecoveryReady = r;
      });
      phase = "recovery";
      assert.equal(ctrl.sendText("Say ok."), true);
      await recoveryP;
      assert.ok(recoveryChunks.length >= 2, "expected >=2 Turn-3 recovery frames at 16 kHz");
      assert.ok(
        recoveryChunks.every((c) => c.rate === 16_000 && c.bytes === 1280),
        "all Turn-3 recovery frames must be 1280 B @ 16000 Hz",
      );

      ctrl.end();
      assert.equal(ctrl.isActive, false);
      assert.equal(socketsOpened, 1);
      assert.ok(playbackInterrupts >= 2, "expected playback interrupts on both interleaved and follow-up barge-ins");
    } finally {
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("handles narrowband mid-utterance barge-in interleaved with simultaneous rapid pipeline.mode + wire.config switch under phone-4G FIFO jitter (--real-local --hands-free)", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
    const proc = spawn(
      venvPython,
      [
        "server/pipecat/ws_server.py",
        "--mode",
        "whisper_loop",
        "--real-local",
        "--hands-free",
        "--no-warmup",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          VS_VAD: "silero",
          VS_WHISPER_STT: "faster",
          VS_WHISPER_LLM: "llama",
          VS_WHISPER_TTS: "piper",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    // Deterministic seeded PRNG for loopback-emulated 4G phone jitter (25..55 ms one-way)
    let seed = 486;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };

    try {
      const ready = await waitForPort(port, 30_000);
      assert.equal(ready, true, "ws_server.py --mode whisper_loop --real-local --hands-free did not bind in time");

      let socketsOpened = 0;
      const rawServerModeAcks: PipelineMode[] = [];
      const rawServerWireAcks: number[] = [];
      const rawServerInterrupted: Array<{ id?: string; source?: string }> = [];
      const playbackRates: (number | undefined)[] = [];
      let playbackInterrupts = 0;
      let isPlaying = false;

      const fakePlayback: LivePlayback = {
        get isPlaying() {
          return isPlaying;
        },
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          playbackRates.push(sampleRate);
          isPlaying = true;
        },
        interrupt() {
          playbackInterrupts += 1;
          isPlaying = false;
        },
        close() {
          isPlaying = false;
        },
      };

      const interleavedBargeId = "bi-interleaved-narrowband-486";
      let resolveInterleavedSettled: (() => void) | null = null;
      const maybeResolveInterleavedSettled = () => {
        const hasExplicitBargeAck = rawServerInterrupted.some(
          (ev) => ev.id === interleavedBargeId,
        );
        if (
          rawServerModeAcks.length >= 3 &&
          rawServerWireAcks.length >= 3 &&
          hasExplicitBargeAck
        ) {
          resolveInterleavedSettled?.();
          resolveInterleavedSettled = null;
        }
      };

      // TCP/WebSocket-accurate FIFO jitter proxy (25..55 ms one-way)
      const jitterSocketFactory = (url: string) => {
        socketsOpened += 1;
        const real = new WebSocket(url);
        real.binaryType = "arraybuffer";
        const timers = new Set<ReturnType<typeof setTimeout>>();
        const sendQueue: Array<() => void> = [];
        const recvQueue: Array<() => void> = [];
        let nextSendAt = 0;
        let nextRecvAt = 0;
        const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
          const queue = dir === "send" ? sendQueue : recvQueue;
          queue.push(fn);
          const now = performance.now();
          const target = now + nextJitterMs();
          const deliverAt =
            dir === "send"
              ? (nextSendAt = Math.max(nextSendAt, target))
              : (nextRecvAt = Math.max(nextRecvAt, target));
          const delay = Math.max(0, Math.ceil(deliverAt - now));
          const id = setTimeout(() => {
            timers.delete(id);
            const nextFn = queue.shift();
            nextFn?.();
          }, delay);
          timers.add(id);
        };
        return {
          get readyState() {
            return real.readyState;
          },
          get binaryType() {
            return real.binaryType;
          },
          set binaryType(v: string) {
            real.binaryType = v as BinaryType;
          },
          send(data: string | ArrayBuffer | Uint8Array) {
            scheduleFifo(() => {
              if (real.readyState === WebSocket.OPEN) {
                real.send(data);
              }
            }, "send");
          },
          close(code?: number, reason?: string) {
            for (const id of timers) clearTimeout(id);
            timers.clear();
            real.close(code, reason);
          },
          addEventListener(type: string, listener: (ev: MessageEvent | Event) => void) {
            if (type === "message") {
              real.addEventListener("message", (ev) => {
                scheduleFifo(() => {
                  listener(ev);
                  if (typeof ev.data === "string") {
                    try {
                      const parsed = JSON.parse(ev.data) as {
                        type?: string;
                        mode?: PipelineMode;
                        sample_rate?: number;
                        id?: string;
                        source?: string;
                      };
                      if (parsed.type === "pipeline.mode" && parsed.mode) {
                        rawServerModeAcks.push(parsed.mode);
                        maybeResolveInterleavedSettled();
                      } else if (
                        parsed.type === "wire.config" &&
                        typeof parsed.sample_rate === "number"
                      ) {
                        rawServerWireAcks.push(parsed.sample_rate);
                        maybeResolveInterleavedSettled();
                      } else if (parsed.type === "interrupted") {
                        rawServerInterrupted.push({
                          id: parsed.id,
                          source: parsed.source,
                        });
                        maybeResolveInterleavedSettled();
                      }
                    } catch {
                      /* ignore */
                    }
                  }
                }, "recv");
              });
            } else {
              real.addEventListener(type, listener);
            }
          },
        };
      };

      type Phase = "pre" | "interleaved" | "turn2" | "bargein_wait" | "recovery";
      let phase: Phase = "pre";
      let postSwitchTracking = false;

      const preChunks: Array<{ bytes: number; rate: number }> = [];
      const interleavedAudioLeaks: Array<{ bytes: number; rate: number }> = [];
      const turn2Chunks: Array<{ bytes: number; rate: number }> = [];
      const recoveryChunks: Array<{ bytes: number; rate: number }> = [];
      const postSwitchResolutions: VoiceTransportResolution[] = [];
      const postSwitchModeBadges: string[] = [];
      const postSwitchWireAcks: number[] = [];
      const interleavedInterruptedCallbacks: Array<{ id: string | null; ackMs: number | null }> = [];
      let postBargeInAck: { id: string | null; ackMs: number | null } | null = null;

      let resolveInitialAck: (() => void) | null = null;
      let resolvePreReady: (() => void) | null = null;
      let resolveTurn2Ready: (() => void) | null = null;
      let resolvePostBargeInAck: (() => void) | null = null;
      let resolveRecoveryReady: (() => void) | null = null;

      const ctrl = new VoiceTransportController(
        {
          onState: (s) => {
            if (postSwitchTracking && s.modeBadge) {
              postSwitchModeBadges.push(s.modeBadge);
            }
          },
          onResolution: (r) => {
            if (postSwitchTracking) {
              postSwitchResolutions.push({ ...r });
            }
          },
          onWireConfig: (sr) => {
            if (phase === "pre" && sr === 8_000) {
              resolveInitialAck?.();
              resolveInitialAck = null;
            } else if (postSwitchTracking) {
              postSwitchWireAcks.push(sr);
            }
          },
          onAudioChunk: (pcm, sr) => {
            if (phase === "pre") {
              preChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (preChunks.length >= 4) {
                resolvePreReady?.();
                resolvePreReady = null;
              }
            } else if (phase === "interleaved") {
              interleavedAudioLeaks.push({ bytes: pcm.byteLength, rate: sr });
            } else if (phase === "turn2") {
              turn2Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn2Chunks.length >= 4) {
                resolveTurn2Ready?.();
                resolveTurn2Ready = null;
              }
            } else if (phase === "recovery") {
              recoveryChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (recoveryChunks.length >= 2) {
                resolveRecoveryReady?.();
                resolveRecoveryReady = null;
              }
            }
          },
          onInterrupted: (info) => {
            if (phase === "interleaved") {
              interleavedInterruptedCallbacks.push({ ...info });
            } else if (phase === "bargein_wait" && info.id === "bi-post-486") {
              postBargeInAck = info;
              resolvePostBargeInAck?.();
              resolvePostBargeInAck = null;
            }
          },
        },
        {
          pipelineMode: "whisper_loop",
          pipecatWsUrl: `ws://127.0.0.1:${port}/ws`,
          wireSampleRate: 8_000,
          allowFallback: false,
          pipecatDeps: {
            skipMic: true,
            playback: fakePlayback,
            connectTimeoutMs: 5_000,
            socketFactory: jitterSocketFactory,
          },
        },
      );

      const initialAckP = new Promise<void>((r) => {
        resolveInitialAck = r;
      });
      await ctrl.start();
      await initialAckP;

      assert.equal(ctrl.isActive, true);
      assert.equal(socketsOpened, 1);
      assert.equal(ctrl.mode, "whisper_loop");
      assert.equal(ctrl.negotiatedWireSampleRate, 8_000);

      // Turn 1: stream live Piper TTS at 8 kHz narrowband
      const preReadyP = new Promise<void>((r) => {
        resolvePreReady = r;
      });
      assert.equal(
        ctrl.sendText("Count slowly from one to twenty in full English words."),
        true,
      );
      await preReadyP;
      assert.ok(preChunks.length >= 4, "expected >=4 Turn-1 8 kHz frames");
      assert.ok(
        preChunks.every((c) => c.rate === 8_000 && c.bytes === 640),
        "all Turn-1 chunks must be 640 B @ 8000 Hz",
      );

      // Interleave explicit barge-in RIGHT BETWEEN rapid narrowband pipeline.mode + wire.config switches under 4G FIFO jitter
      const settledP = new Promise<void>((r) => {
        resolveInterleavedSettled = r;
      });
      phase = "interleaved";
      const burstStart = performance.now();
      const res1 = await ctrl.setPipelineMode("pipecat");
      assert.equal(res1.activeMode, "pipecat");
      const sentBargeId = ctrl.sendBargeIn(interleavedBargeId);
      assert.equal(sentBargeId, interleavedBargeId);
      const rate1 = await ctrl.setWireSampleRate(16_000);
      assert.equal(rate1, 16_000);
      const res2 = await ctrl.setPipelineMode("whisper_loop");
      assert.equal(res2.activeMode, "whisper_loop");
      const rate2 = await ctrl.setWireSampleRate(8_000);
      assert.equal(rate2, 8_000);

      postSwitchTracking = true;
      await settledP;
      const combinedBurstAckMs = performance.now() - burstStart;

      assert.equal(
        socketsOpened,
        1,
        "interleaved narrowband barge-in + mode + wire.config switch must stay on 1 WebSocket (0 reconnects)",
      );
      assert.equal(ctrl.isActive, true);
      assert.equal(ctrl.mode, "whisper_loop");
      assert.equal(ctrl.resolution.activeMode, "whisper_loop");
      assert.equal(ctrl.resolution.requestedMode, "whisper_loop");
      assert.equal(ctrl.wireSampleRate, 8_000);
      assert.equal(ctrl.negotiatedWireSampleRate, 8_000);
      assert.deepEqual(
        rawServerModeAcks,
        ["whisper_loop", "pipecat", "whisper_loop"],
        `expected raw server pipeline.mode acks ["whisper_loop","pipecat","whisper_loop"], got ${JSON.stringify(rawServerModeAcks)}`,
      );
      assert.deepEqual(
        rawServerWireAcks,
        [8_000, 16_000, 8_000],
        `expected raw server wire.config acks [8000,16000,8000], got ${JSON.stringify(rawServerWireAcks)}`,
      );
      assert.ok(
        rawServerInterrupted.some((ev) => ev.source === "mode_switch"),
        `expected mode_switch interrupted event from server, got ${JSON.stringify(rawServerInterrupted)}`,
      );
      const explicitBargeCb = interleavedInterruptedCallbacks.find(
        (ev) => ev.id === interleavedBargeId,
      );
      assert.ok(
        explicitBargeCb && explicitBargeCb.ackMs !== null && explicitBargeCb.ackMs >= 0 && explicitBargeCb.ackMs < 600,
        `expected interleaved explicit barge-in ack with non-null ackMs < 600 ms (not stolen by mode_switch), got ${JSON.stringify(interleavedInterruptedCallbacks)}`,
      );
      const untaggedNullCallbacks = interleavedInterruptedCallbacks.filter((ev) => ev.id === null);
      assert.ok(
        untaggedNullCallbacks.every((ev) => ev.ackMs === null),
        `mode_switch interrupted events must not steal pending barge-in ackMs, got ${JSON.stringify(interleavedInterruptedCallbacks)}`,
      );
      assert.ok(
        postSwitchResolutions.every((r) => r.activeMode === "whisper_loop"),
        `VoiceTransportController must never flicker to pipecat, got ${JSON.stringify(postSwitchResolutions)}`,
      );
      assert.ok(
        postSwitchModeBadges.every((b) => b === "Whisper"),
        `modeBadge must stay "Whisper", got ${JSON.stringify(postSwitchModeBadges)}`,
      );
      assert.ok(
        postSwitchWireAcks.every((sr) => sr === 8_000),
        `stale 16000 Hz wire.config ack must be suppressed, got ${JSON.stringify(postSwitchWireAcks)}`,
      );
      assert.equal(
        interleavedAudioLeaks.length,
        0,
        `expected 0 leaked audio frames during interleaved narrowband barge-in + switch, got ${interleavedAudioLeaks.length}`,
      );
      assert.ok(
        combinedBurstAckMs >= 0 && combinedBurstAckMs < 900,
        `expected combined interleaved narrowband burst ack < 900 ms under 4G jitter, got ${combinedBurstAckMs.toFixed(1)} ms`,
      );

      // Turn 2: verify clean live Piper TTS streaming at 8 kHz narrowband after interleaved barge-in + switch
      const pbCountBeforeTurn2 = playbackRates.length;
      const turn2ReadyP = new Promise<void>((r) => {
        resolveTurn2Ready = r;
      });
      phase = "turn2";
      assert.equal(
        ctrl.sendText("Count slowly from one to fifteen in full English words."),
        true,
      );
      await turn2ReadyP;
      assert.ok(turn2Chunks.length >= 4, "expected >=4 Turn-2 8 kHz frames");
      assert.ok(
        turn2Chunks.every((c) => c.rate === 8_000 && c.bytes === 640),
        "all Turn-2 frames must be 640 B @ 8000 Hz",
      );
      const turn2PlaybackRates = playbackRates.slice(pbCountBeforeTurn2);
      assert.ok(turn2PlaybackRates.length >= 4, "expected Turn-2 LivePlayback calls");
      assert.ok(
        turn2PlaybackRates.every((r) => r === 8_000),
        `all Turn-2 LivePlayback calls must be 8000 Hz, got ${JSON.stringify(turn2PlaybackRates.slice(0, 6))}`,
      );

      // Follow-up mid-TTS barge-in + Turn-3 narrowband recovery on the same WebSocket
      const postBargeP = new Promise<void>((r) => {
        resolvePostBargeInAck = r;
      });
      phase = "bargein_wait";
      assert.equal(ctrl.sendBargeIn("bi-post-486"), "bi-post-486");
      await postBargeP;
      assert.ok(
        postBargeInAck && postBargeInAck.ackMs !== null && postBargeInAck.ackMs < 500,
        `expected follow-up barge-in ack < 500 ms under 4G jitter, got ${JSON.stringify(postBargeInAck)}`,
      );

      const recoveryP = new Promise<void>((r) => {
        resolveRecoveryReady = r;
      });
      phase = "recovery";
      assert.equal(ctrl.sendText("Say ok."), true);
      await recoveryP;
      assert.ok(recoveryChunks.length >= 2, "expected >=2 Turn-3 narrowband recovery frames at 8 kHz");
      assert.ok(
        recoveryChunks.every((c) => c.rate === 8_000 && c.bytes === 640),
        "all Turn-3 recovery frames must be 640 B @ 8000 Hz",
      );

      ctrl.end();
      assert.equal(ctrl.isActive, false);
      assert.equal(socketsOpened, 1);
      assert.ok(playbackInterrupts >= 2, "expected playback interrupts on both interleaved and follow-up barge-ins");
    } finally {
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("recovers cleanly via VoiceTransportController reconnect after unexpected mid-utterance / mid-barge-in WebSocket drop (--real-local --hands-free)", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
    const proc = spawn(
      venvPython,
      [
        "server/pipecat/ws_server.py",
        "--mode",
        "pipecat",
        "--real-local",
        "--hands-free",
        "--no-warmup",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          VS_VAD: "silero",
          VS_WHISPER_STT: "faster",
          VS_WHISPER_LLM: "llama",
          VS_WHISPER_TTS: "piper",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    try {
      const ready = await waitForPort(port, 30_000);
      assert.equal(ready, true, "ws_server.py --mode pipecat --real-local --hands-free did not bind in time");

      let socketsOpened = 0;
      let activeRealWs: WebSocket | null = null;
      const playbackRates: (number | undefined)[] = [];
      let playbackInterrupts = 0;
      let isPlaying = false;

      const fakePlayback: LivePlayback = {
        get isPlaying() {
          return isPlaying;
        },
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          playbackRates.push(sampleRate);
          isPlaying = true;
        },
        interrupt() {
          playbackInterrupts += 1;
          isPlaying = false;
        },
        dispose() {
          isPlaying = false;
        },
      };

      let phase: "pre" | "dropped" | "reconnect_wait" | "turn2" | "bargein_wait" | "recovery" = "pre";
      const preChunks: Array<{ bytes: number; rate: number }> = [];
      const turn2Chunks: Array<{ bytes: number; rate: number }> = [];
      const recoveryChunks: Array<{ bytes: number; rate: number }> = [];
      const droppedInterruptedEvents: Array<{ id: string | null; ackMs: number | null }> = [];
      const negotiatedHistory: Array<number | null> = [];
      let postReconnectBargeAck: { id: string | null; ackMs: number | null } | null = null;

      let resolveInitialAck: (() => void) | null = null;
      let resolvePreReady: (() => void) | null = null;
      let resolveDroppedOff: (() => void) | null = null;
      let resolveReconnectAck: (() => void) | null = null;
      let resolveTurn2Ready: (() => void) | null = null;
      let resolvePostBargeAck: (() => void) | null = null;
      let resolveRecoveryReady: (() => void) | null = null;

      const ctrl = new VoiceTransportController(
        {
          onState: (s) => {
            if (phase === "dropped" && !s.active && s.phase === "off") {
              resolveDroppedOff?.();
              resolveDroppedOff = null;
            }
          },
          onNegotiatedWireSampleRateChange: (sr) => {
            negotiatedHistory.push(sr);
          },
          onWireConfig: (sr) => {
            if (phase === "pre" && sr === 8_000) {
              resolveInitialAck?.();
              resolveInitialAck = null;
            } else if (phase === "reconnect_wait" && sr === 8_000) {
              resolveReconnectAck?.();
              resolveReconnectAck = null;
            }
          },
          onAudioChunk: (pcm, sr) => {
            if (phase === "pre") {
              preChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (preChunks.length >= 4) {
                resolvePreReady?.();
                resolvePreReady = null;
              }
            } else if (phase === "turn2") {
              turn2Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn2Chunks.length >= 4) {
                resolveTurn2Ready?.();
                resolveTurn2Ready = null;
              }
            } else if (phase === "recovery") {
              recoveryChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (recoveryChunks.length >= 2) {
                resolveRecoveryReady?.();
                resolveRecoveryReady = null;
              }
            }
          },
          onInterrupted: (info) => {
            if (phase === "dropped" || phase === "reconnect_wait") {
              droppedInterruptedEvents.push({ ...info });
            } else if (phase === "bargein_wait" && info.id === "bi-post-reconnect-487") {
              postReconnectBargeAck = info;
              resolvePostBargeAck?.();
              resolvePostBargeAck = null;
            }
          },
        },
        {
          pipelineMode: "whisper_loop",
          pipecatWsUrl: `ws://127.0.0.1:${port}/ws`,
          wireSampleRate: 8_000,
          allowFallback: false,
          pipecatDeps: {
            skipMic: true,
            playback: fakePlayback,
            connectTimeoutMs: 5_000,
            socketFactory: (url: string) => {
              socketsOpened += 1;
              const realWs = new WebSocket(url);
              activeRealWs = realWs;
              return realWs as unknown as PipecatSocketLike;
            },
          },
        },
      );

      // Connect Socket #1 at 8 kHz narrowband in whisper_loop mode
      const initAckP = new Promise<void>((r) => {
        resolveInitialAck = r;
      });
      await ctrl.start();
      await initAckP;
      assert.equal(ctrl.isActive, true);
      assert.equal(socketsOpened, 1);
      assert.equal(ctrl.mode, "whisper_loop");
      assert.equal(ctrl.negotiatedWireSampleRate, 8_000);

      // Turn 1: stream live Piper TTS at 8 kHz
      const preReadyP = new Promise<void>((r) => {
        resolvePreReady = r;
      });
      assert.equal(
        ctrl.sendText("Count slowly from one to twenty in full English words."),
        true,
      );
      await preReadyP;
      assert.ok(preChunks.length >= 4, "expected >=4 Turn-1 8 kHz frames");
      assert.ok(
        preChunks.every((c) => c.rate === 8_000 && c.bytes === 640),
        "all Turn-1 frames must be 640 B @ 8000 Hz",
      );

      // Fire barge-in and immediately drop Socket #1 mid-utterance / mid-barge-in
      const droppedOffP = new Promise<void>((r) => {
        resolveDroppedOff = r;
      });
      const interruptsBeforeDrop = playbackInterrupts;
      phase = "dropped";
      assert.equal(ctrl.sendBargeIn("bi-pre-drop-487"), "bi-pre-drop-487");
      activeRealWs!.close();
      await droppedOffP;

      assert.equal(ctrl.isActive, false, "controller must report inactive after unexpected WS drop");
      assert.equal(ctrl.negotiatedWireSampleRate, null, "negotiatedWireSampleRate must reset to null on drop");
      assert.ok(playbackInterrupts > interruptsBeforeDrop, "drop + barge-in must interrupt playback");

      // Reconnect on the same VoiceTransportController (Socket #2)
      const reconnectAckP = new Promise<void>((r) => {
        resolveReconnectAck = r;
      });
      phase = "reconnect_wait";
      await ctrl.start();
      await reconnectAckP;

      assert.equal(ctrl.isActive, true);
      assert.equal(socketsOpened, 2, "reconnect must open Socket #2");
      assert.equal(ctrl.mode, "whisper_loop");
      assert.equal(ctrl.negotiatedWireSampleRate, 8_000, "wire.config 8000 Hz must renegotiate cleanly on Socket #2");
      assert.equal(
        droppedInterruptedEvents.some((ev) => ev.id === "bi-pre-drop-487"),
        false,
        `orphaned pre-drop barge-in ID must not leak across reconnect, got ${JSON.stringify(droppedInterruptedEvents)}`,
      );
      assert.ok(
        negotiatedHistory.includes(null) && negotiatedHistory[negotiatedHistory.length - 1] === 8_000,
        `expected negotiatedWireSampleRate history to reset to null and recover to 8000, got ${JSON.stringify(negotiatedHistory)}`,
      );

      // Turn 2: verify clean live Piper TTS streaming at 8 kHz after reconnect
      const pbCountBeforeTurn2 = playbackRates.length;
      const turn2ReadyP = new Promise<void>((r) => {
        resolveTurn2Ready = r;
      });
      phase = "turn2";
      assert.equal(
        ctrl.sendText("Count slowly from one to fifteen in full English words."),
        true,
      );
      await turn2ReadyP;
      assert.ok(turn2Chunks.length >= 4, "expected >=4 Turn-2 8 kHz frames after reconnect");
      assert.ok(
        turn2Chunks.every((c) => c.rate === 8_000 && c.bytes === 640),
        "all Turn-2 frames must be 640 B @ 8000 Hz",
      );
      const turn2PlaybackRates = playbackRates.slice(pbCountBeforeTurn2);
      assert.ok(
        turn2PlaybackRates.length >= 4 && turn2PlaybackRates.every((r) => r === 8_000),
        `all Turn-2 LivePlayback calls must be 8000 Hz, got ${JSON.stringify(turn2PlaybackRates.slice(0, 6))}`,
      );

      // Post-reconnect mid-TTS barge-in (< 500 ms) + Turn-3 recovery on Socket #2
      const postBargeP = new Promise<void>((r) => {
        resolvePostBargeAck = r;
      });
      phase = "bargein_wait";
      assert.equal(ctrl.sendBargeIn("bi-post-reconnect-487"), "bi-post-reconnect-487");
      await postBargeP;
      assert.ok(
        postReconnectBargeAck && postReconnectBargeAck.ackMs !== null && postReconnectBargeAck.ackMs < 500,
        `expected post-reconnect barge-in ack < 500 ms, got ${JSON.stringify(postReconnectBargeAck)}`,
      );

      const recoveryP = new Promise<void>((r) => {
        resolveRecoveryReady = r;
      });
      phase = "recovery";
      assert.equal(ctrl.sendText("Say ok."), true);
      await recoveryP;
      assert.ok(recoveryChunks.length >= 2, "expected >=2 Turn-3 8 kHz recovery frames after post-reconnect barge-in");
      assert.ok(
        recoveryChunks.every((c) => c.rate === 8_000 && c.bytes === 640),
        "all Turn-3 recovery frames must be 640 B @ 8000 Hz",
      );

      ctrl.end();
      assert.equal(ctrl.isActive, false);
      assert.equal(socketsOpened, 2);
    } finally {
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("rejects stale delayed frames, resets mute state, and recovers mode+wire switches on unexpected WS drop + reconnect under phone-4G FIFO jitter (--real-local --hands-free)", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
    const proc = spawn(
      venvPython,
      [
        "server/pipecat/ws_server.py",
        "--mode",
        "pipecat",
        "--real-local",
        "--hands-free",
        "--no-warmup",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          VS_VAD: "silero",
          VS_WHISPER_STT: "faster",
          VS_WHISPER_LLM: "llama",
          VS_WHISPER_TTS: "piper",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    // Deterministic seeded PRNG for loopback-emulated 4G phone jitter (25..55 ms one-way)
    let seed = 488;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };

    const allTimers = new Set<ReturnType<typeof setTimeout>>();

    try {
      const ready = await waitForPort(port, 30_000);
      assert.equal(ready, true, "ws_server.py --mode pipecat --real-local --hands-free did not bind in time");

      let socketsOpened = 0;
      let dropSocket1: (() => void) | null = null;
      let injectStaleSocket1Frame: (() => void) | null = null;

      const playbackRates: (number | undefined)[] = [];
      let playbackInterrupts = 0;
      let isPlaying = false;

      const fakePlayback: LivePlayback = {
        get isPlaying() {
          return isPlaying;
        },
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          playbackRates.push(sampleRate);
          isPlaying = true;
        },
        interrupt() {
          playbackInterrupts += 1;
          isPlaying = false;
        },
        dispose() {
          isPlaying = false;
        },
      };

      let phase: "pre" | "dropped" | "reconnect_wait" | "switch_wait" | "turn2" | "bargein_wait" | "recovery" = "pre";
      const preChunks: Array<{ bytes: number; rate: number }> = [];
      const turn2Chunks: Array<{ bytes: number; rate: number }> = [];
      const recoveryChunks: Array<{ bytes: number; rate: number }> = [];
      const leakedChunks: Array<{ bytes: number; rate: number }> = [];
      const leakedInterrupts: Array<{ id: string | null; ackMs: number | null }> = [];
      let latestState: LiveVoicePublicState | null = null;
      let postReconnectBargeAck: { id: string | null; ackMs: number | null } | null = null;

      let resolveInitialAck: (() => void) | null = null;
      let resolvePreReady: (() => void) | null = null;
      let resolveDroppedOff: (() => void) | null = null;
      let resolveReconnectAck: (() => void) | null = null;
      let resolveSwitchWidebandAck: (() => void) | null = null;
      let resolveTurn2Ready: (() => void) | null = null;
      let resolvePostBargeAck: (() => void) | null = null;
      let resolveRecoveryReady: (() => void) | null = null;

      // TCP/WebSocket-accurate FIFO jitter proxy (25..55 ms one-way) that can also
      // drop Socket #1 mid-flight and emit delayed stale frames from the closed Socket #1.
      const jitterSocketFactory = (url: string): PipecatSocketLike => {
        socketsOpened += 1;
        const sockIndex = socketsOpened;
        const real = new WebSocket(url);
        real.binaryType = "arraybuffer";

        const sendQueue: Array<() => void> = [];
        const recvQueue: Array<() => void> = [];
        let nextSendAt = 0;
        let nextRecvAt = 0;
        const listeners = new Map<string, Set<(ev: unknown) => void>>();
        const emit = (type: string, ev: unknown) => {
          const set = listeners.get(type);
          if (!set) return;
          for (const fn of set) fn(ev);
        };
        const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
          const queue = dir === "send" ? sendQueue : recvQueue;
          queue.push(fn);
          const now = performance.now();
          const target = now + nextJitterMs();
          const deliverAt =
            dir === "send"
              ? (nextSendAt = Math.max(nextSendAt, target))
              : (nextRecvAt = Math.max(nextRecvAt, target));
          const delay = Math.max(0, Math.ceil(deliverAt - now));
          const id = setTimeout(() => {
            allTimers.delete(id);
            const nextFn = queue.shift();
            nextFn?.();
          }, delay);
          allTimers.add(id);
        };

        real.addEventListener("open", (ev) => scheduleFifo(() => emit("open", ev), "recv"));
        real.addEventListener("error", (ev) => scheduleFifo(() => emit("error", ev), "recv"));
        real.addEventListener("close", (ev) => scheduleFifo(() => emit("close", ev), "recv"));
        real.addEventListener("message", (ev) => scheduleFifo(() => emit("message", ev), "recv"));

        if (sockIndex === 1) {
          dropSocket1 = () => {
            real.close();
          };
          injectStaleSocket1Frame = () => {
            // Simulate in-flight jitter-delayed events + binary PCM arriving from dropped Socket #1
            emit("message", { data: JSON.stringify({ type: "interrupted", id: "bi-pre-drop-488" }) });
            emit("message", { data: JSON.stringify({ type: "wire.config", sampleRate: 8000 }) });
            emit("message", { data: new Uint8Array(640).buffer });
          };
        }

        return {
          get readyState() {
            return real.readyState;
          },
          get binaryType() {
            return real.binaryType;
          },
          set binaryType(v: string) {
            real.binaryType = v as BinaryType;
          },
          send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
            scheduleFifo(() => {
              if (real.readyState === WebSocket.OPEN) {
                real.send(data);
              }
            }, "send");
          },
          close(code?: number, reason?: string) {
            real.close(code, reason);
          },
          addEventListener(type: string, listener: (ev: unknown) => void) {
            let set = listeners.get(type);
            if (!set) {
              set = new Set();
              listeners.set(type, set);
            }
            set.add(listener);
          },
        };
      };

      const ctrl = new VoiceTransportController(
        {
          onState: (s) => {
            latestState = s;
            if (phase === "dropped" && !s.active && s.phase === "off") {
              resolveDroppedOff?.();
              resolveDroppedOff = null;
            }
          },
          onWireConfig: (sr) => {
            if (phase === "pre" && sr === 8_000) {
              resolveInitialAck?.();
              resolveInitialAck = null;
            } else if (phase === "reconnect_wait" && sr === 8_000) {
              resolveReconnectAck?.();
              resolveReconnectAck = null;
            } else if (phase === "switch_wait" && sr === 16_000) {
              resolveSwitchWidebandAck?.();
              resolveSwitchWidebandAck = null;
            }
          },
          onAudioChunk: (pcm, sr) => {
            if (phase === "pre") {
              preChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (preChunks.length >= 4) {
                resolvePreReady?.();
                resolvePreReady = null;
              }
            } else if (phase === "dropped" || phase === "reconnect_wait") {
              leakedChunks.push({ bytes: pcm.byteLength, rate: sr });
            } else if (phase === "turn2") {
              turn2Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn2Chunks.length >= 4) {
                resolveTurn2Ready?.();
                resolveTurn2Ready = null;
              }
            } else if (phase === "recovery") {
              recoveryChunks.push({ bytes: pcm.byteLength, rate: sr });
              if (recoveryChunks.length >= 2) {
                resolveRecoveryReady?.();
                resolveRecoveryReady = null;
              }
            }
          },
          onInterrupted: (info) => {
            if (phase === "dropped" || phase === "reconnect_wait" || phase === "switch_wait") {
              leakedInterrupts.push({ ...info });
            } else if (phase === "bargein_wait" && info.id === "bi-post-reconnect-488") {
              postReconnectBargeAck = info;
              resolvePostBargeAck?.();
              resolvePostBargeAck = null;
            }
          },
        },
        {
          pipelineMode: "whisper_loop",
          pipecatWsUrl: `ws://127.0.0.1:${port}/ws`,
          wireSampleRate: 8_000,
          allowFallback: false,
          pipecatDeps: {
            skipMic: true,
            playback: fakePlayback,
            connectTimeoutMs: 5_000,
            socketFactory: jitterSocketFactory,
          },
        },
      );

      // Connect Socket #1 under 4G FIFO jitter at 8 kHz narrowband in whisper_loop mode
      const initAckP = new Promise<void>((r) => {
        resolveInitialAck = r;
      });
      await ctrl.start();
      await initAckP;
      assert.equal(ctrl.isActive, true);
      assert.equal(socketsOpened, 1);
      assert.equal(ctrl.mode, "whisper_loop");
      assert.equal(ctrl.negotiatedWireSampleRate, 8_000);

      // Turn 1: stream live Piper TTS at 8 kHz
      const preReadyP = new Promise<void>((r) => {
        resolvePreReady = r;
      });
      assert.equal(ctrl.sendText("Count slowly from one to twenty in full English words."), true);
      await preReadyP;
      assert.ok(preChunks.length >= 4 && preChunks.every((c) => c.rate === 8_000 && c.bytes === 640));

      // Mute the mic, fire barge-in, and unexpectedly drop Socket #1 mid-flight under 4G FIFO jitter
      ctrl.toggleMute();
      assert.equal(latestState?.muted, true, "controller must be muted before drop");

      const droppedOffP = new Promise<void>((r) => {
        resolveDroppedOff = r;
      });
      const interruptsBeforeDrop = playbackInterrupts;
      phase = "dropped";
      assert.equal(ctrl.sendBargeIn("bi-pre-drop-488"), "bi-pre-drop-488");
      dropSocket1!();
      await droppedOffP;

      assert.equal(ctrl.isActive, false);
      assert.equal(ctrl.negotiatedWireSampleRate, null);
      assert.equal(latestState?.muted, false, "unexpected WS drop must reset muted to false");
      assert.ok(playbackInterrupts > interruptsBeforeDrop);

      // Inject delayed stale Socket #1 frames while disconnected -> must be ignored
      injectStaleSocket1Frame!();
      assert.equal(leakedChunks.length, 0, "stale Socket #1 PCM frame must be ignored while disconnected");
      assert.equal(leakedInterrupts.length, 0, "stale Socket #1 interrupted event must be ignored while disconnected");

      // Reconnect on Socket #2 under 4G FIFO jitter
      const reconnectAckP = new Promise<void>((r) => {
        resolveReconnectAck = r;
      });
      phase = "reconnect_wait";
      await ctrl.start();
      await reconnectAckP;
      assert.equal(socketsOpened, 2);
      assert.equal(ctrl.isActive, true);
      assert.equal(latestState?.muted, false, "reconnected session must start unmuted");
      assert.equal(latestState?.phase, "listening", "reconnected session must start in listening phase");

      // First-tap toggleMute() after reconnect must immediately mute, second tap unmutes
      ctrl.toggleMute();
      assert.equal(latestState?.muted, true, "first toggleMute() after reconnect must mute immediately");
      assert.equal(latestState?.phase, "muted");
      ctrl.toggleMute();
      assert.equal(latestState?.muted, false, "second toggleMute() must unmute immediately");
      assert.equal(latestState?.phase, "listening");

      // Inject delayed stale Socket #1 frames AFTER reconnect -> must still be ignored
      injectStaleSocket1Frame!();
      assert.equal(leakedChunks.length, 0, "stale Socket #1 PCM frame must be ignored after reconnect");
      assert.equal(
        leakedInterrupts.some((ev) => ev.id === "bi-pre-drop-488"),
        false,
        "stale Socket #1 barge-in ID must not leak after reconnect",
      );

      // Post-reconnect simultaneous mode + wire.config switch (whisper_loop@8k -> pipecat@16k) under 4G FIFO jitter
      const switchAckP = new Promise<void>((r) => {
        resolveSwitchWidebandAck = r;
      });
      phase = "switch_wait";
      await ctrl.setPipelineMode("pipecat");
      await ctrl.setWireSampleRate(16_000);
      await switchAckP;
      assert.equal(ctrl.mode, "pipecat");
      assert.equal(ctrl.negotiatedWireSampleRate, 16_000);

      // Turn 2: live Piper TTS at 16 kHz (1280 B frames) under 4G FIFO jitter
      const pbCountBeforeTurn2 = playbackRates.length;
      const turn2ReadyP = new Promise<void>((r) => {
        resolveTurn2Ready = r;
      });
      phase = "turn2";
      assert.equal(ctrl.sendText("Count slowly from one to fifteen in full English words."), true);
      await turn2ReadyP;
      assert.ok(turn2Chunks.length >= 4 && turn2Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280));
      const turn2PlaybackRates = playbackRates.slice(pbCountBeforeTurn2);
      assert.ok(turn2PlaybackRates.length >= 4 && turn2PlaybackRates.every((r) => r === 16_000));

      // Post-reconnect mid-TTS barge-in (< 500 ms) + Turn-3 wideband recovery under 4G FIFO jitter
      const postBargeP = new Promise<void>((r) => {
        resolvePostBargeAck = r;
      });
      phase = "bargein_wait";
      assert.equal(ctrl.sendBargeIn("bi-post-reconnect-488"), "bi-post-reconnect-488");
      await postBargeP;
      assert.ok(
        postReconnectBargeAck && postReconnectBargeAck.ackMs !== null && postReconnectBargeAck.ackMs < 500,
        `expected post-reconnect barge-in ack < 500 ms under 4G jitter, got ${JSON.stringify(postReconnectBargeAck)}`,
      );

      const recoveryP = new Promise<void>((r) => {
        resolveRecoveryReady = r;
      });
      phase = "recovery";
      assert.equal(ctrl.sendText("Say ok."), true);
      await recoveryP;
      assert.ok(recoveryChunks.length >= 2 && recoveryChunks.every((c) => c.rate === 16_000 && c.bytes === 1280));

      ctrl.end();
      assert.equal(ctrl.isActive, false);
      assert.equal(socketsOpened, 2);
    } finally {
      for (const id of allTimers) clearTimeout(id);
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("aborts slow 4G handshakes cleanly on end() and setPipecatWsUrl() with zero orphaned sockets and live Piper TTS on retry (cycle 490)", async () => {
    const port = await findFreePort();
    const proc = spawn(
      venvPython,
      [
        "server/pipecat/ws_server.py",
        "--mode",
        "pipecat",
        "--real-local",
        "--hands-free",
        "--no-warmup",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          VS_VAD: "silero",
          VS_WHISPER_STT: "faster",
          VS_WHISPER_LLM: "llama",
          VS_WHISPER_TTS: "piper",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let seed = 490;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };

    const allTimers = new Set<ReturnType<typeof setTimeout>>();

    try {
      const ready = await waitForPort(port, 30_000);
      assert.equal(ready, true, "ws_server.py --mode pipecat --real-local --hands-free did not bind in time");

      const realSockets: WebSocket[] = [];
      let socketsOpened = 0;
      let socketsClosed = 0;
      let xaiFallbackCalls = 0;
      const surfacedErrors: string[] = [];
      const observedPhases: string[] = [];
      const playbackRates: (number | undefined)[] = [];
      let isPlaying = false;

      const fakePlayback: LivePlayback = {
        get isPlaying() {
          return isPlaying;
        },
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          playbackRates.push(sampleRate);
          isPlaying = true;
        },
        interrupt() {
          isPlaying = false;
        },
        dispose() {
          isPlaying = false;
        },
      };

      let phase: "cancel1" | "cancel2" | "retry_wait" | "turn1" | "bargein_wait" | "turn2" = "cancel1";
      const turn1Chunks: Array<{ bytes: number; rate: number }> = [];
      const turn2Chunks: Array<{ bytes: number; rate: number }> = [];
      let bargeAck: { id: string | null; ackMs: number | null } | null = null;

      let resolveRetryAck: (() => void) | null = null;
      let resolveTurn1Ready: (() => void) | null = null;
      let resolveBargeAck: (() => void) | null = null;
      let resolveTurn2Ready: (() => void) | null = null;

      // Simulate slow 4G handshake delay (180 ms on sockets #1 and #2) plus 25..55 ms FIFO jitter
      const slowHandshakeSocketFactory = (url: string): PipecatSocketLike => {
        socketsOpened += 1;
        const sockIndex = socketsOpened;
        const handshakeDelayMs = sockIndex <= 2 ? 180 : 30;
        const real = new WebSocket(url);
        real.binaryType = "arraybuffer";
        realSockets.push(real);

        real.addEventListener("close", () => {
          socketsClosed += 1;
        });

        const sendQueue: Array<() => void> = [];
        const recvQueue: Array<() => void> = [];
        let nextSendAt = 0;
        let nextRecvAt = 0;
        const listeners = new Map<string, Set<(ev: unknown) => void>>();
        const emit = (type: string, ev: unknown) => {
          const set = listeners.get(type);
          if (!set) return;
          for (const fn of set) fn(ev);
        };
        const scheduleFifo = (fn: () => void, dir: "send" | "recv", extraDelayMs = 0) => {
          const queue = dir === "send" ? sendQueue : recvQueue;
          queue.push(fn);
          const now = performance.now();
          const target = now + nextJitterMs() + extraDelayMs;
          const deliverAt =
            dir === "send"
              ? (nextSendAt = Math.max(nextSendAt, target))
              : (nextRecvAt = Math.max(nextRecvAt, target));
          const delay = Math.max(0, Math.ceil(deliverAt - now));
          const id = setTimeout(() => {
            allTimers.delete(id);
            const nextFn = queue.shift();
            nextFn?.();
          }, delay);
          allTimers.add(id);
        };

        real.addEventListener("open", (ev) => scheduleFifo(() => emit("open", ev), "recv", handshakeDelayMs));
        real.addEventListener("error", (ev) => scheduleFifo(() => emit("error", ev), "recv"));
        real.addEventListener("close", (ev) => scheduleFifo(() => emit("close", ev), "recv"));
        real.addEventListener("message", (ev) => scheduleFifo(() => emit("message", ev), "recv"));

        return {
          get readyState() {
            return real.readyState;
          },
          get binaryType() {
            return real.binaryType;
          },
          set binaryType(v: string) {
            real.binaryType = v as BinaryType;
          },
          send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
            scheduleFifo(() => {
              if (real.readyState === WebSocket.OPEN) {
                real.send(data);
              }
            }, "send");
          },
          close(code?: number, reason?: string) {
            real.close(code, reason);
          },
          addEventListener(type: string, listener: (ev: unknown) => void) {
            let set = listeners.get(type);
            if (!set) {
              set = new Set();
              listeners.set(type, set);
            }
            set.add(listener);
          },
        };
      };

      const ctrl = new VoiceTransportController(
        {
          onState: (s) => {
            observedPhases.push(s.phase);
          },
          onError: (msg) => {
            surfacedErrors.push(msg);
          },
          onWireConfig: (sr) => {
            if (phase === "retry_wait" && sr === 16_000) {
              resolveRetryAck?.();
              resolveRetryAck = null;
            }
          },
          onAudioChunk: (pcm, sr) => {
            if (phase === "turn1") {
              turn1Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn1Chunks.length >= 4) {
                resolveTurn1Ready?.();
                resolveTurn1Ready = null;
              }
            } else if (phase === "turn2") {
              turn2Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn2Chunks.length >= 2) {
                resolveTurn2Ready?.();
                resolveTurn2Ready = null;
              }
            }
          },
          onInterrupted: (info) => {
            if (phase === "bargein_wait" && info.id === "bi-post-cancel-490") {
              bargeAck = info;
              resolveBargeAck?.();
              resolveBargeAck = null;
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}/ws`,
          wireSampleRate: 16_000,
          allowFallback: true,
          mintSecret: async () => {
            xaiFallbackCalls += 1;
            return { ok: false, error: "xai fallback must not fire on user-cancelled handshake" };
          },
          pipecatDeps: {
            skipMic: true,
            playback: fakePlayback,
            connectTimeoutMs: 5_000,
            socketFactory: slowHandshakeSocketFactory,
          },
        },
      );

      // 1. Mid-handshake ctrl.end() cancellation on Socket #1 (180 ms slow 4G handshake)
      const start1P = ctrl.start();
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(socketsOpened, 1);
      ctrl.end();
      await start1P;
      assert.equal(ctrl.isActive, false);
      assert.equal(surfacedErrors.length, 0, `expected no errors on end() cancel, got ${JSON.stringify(surfacedErrors)}`);
      assert.equal(observedPhases.includes("error"), false, "end() cancel must not emit error phase");
      assert.equal(xaiFallbackCalls, 0, "end() cancel must not trigger xAI fallback");

      // 2. Mid-handshake ctrl.setPipecatWsUrl() cancellation on Socket #2 + immediate retry on Socket #3
      phase = "cancel2";
      const retryAckP = new Promise<void>((r) => {
        resolveRetryAck = r;
      });
      const start2P = ctrl.start();
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(socketsOpened, 2);
      phase = "retry_wait";
      const switchUrlP = ctrl.setPipecatWsUrl(`ws://127.0.0.1:${port}/ws?retry=490`);
      await Promise.all([start2P, switchUrlP]);
      await retryAckP;

      assert.ok(socketsOpened >= 3, `expected >=3 sockets opened, got ${socketsOpened}`);
      assert.equal(ctrl.isActive, true);
      assert.equal(ctrl.mode, "pipecat");
      assert.equal(ctrl.negotiatedWireSampleRate, 16_000);
      assert.equal(surfacedErrors.length, 0, `expected no errors on setPipecatWsUrl() cancel, got ${JSON.stringify(surfacedErrors)}`);
      assert.equal(observedPhases.includes("error"), false, "setPipecatWsUrl() cancel must not emit error phase");
      assert.equal(xaiFallbackCalls, 0, "setPipecatWsUrl() cancel must not trigger xAI fallback");

      // Verify every superseded/cancelled socket closed cleanly (zero orphaned server-side connections)
      const activeSock = realSockets[realSockets.length - 1]!;
      const supersededSocks = realSockets.slice(0, -1);
      const waitClosedStart = performance.now();
      while (
        supersededSocks.some((s) => s.readyState !== WebSocket.CLOSED) &&
        performance.now() - waitClosedStart < 3_000
      ) {
        await new Promise((r) => setTimeout(r, 20));
      }
      for (let i = 0; i < supersededSocks.length; i++) {
        assert.equal(supersededSocks[i]!.readyState, WebSocket.CLOSED, `superseded Socket #${i + 1} must reach CLOSED`);
      }
      assert.equal(activeSock.readyState, WebSocket.OPEN, "active retried socket must stay OPEN");
      assert.equal(socketsClosed, supersededSocks.length, "all superseded sockets must have closed before Turn 1");

      // 3. Turn 1: live Piper TTS streaming at 16 kHz (1280 B frames) on retried Socket #3
      const turn1ReadyP = new Promise<void>((r) => {
        resolveTurn1Ready = r;
      });
      phase = "turn1";
      assert.equal(ctrl.sendText("Count slowly from one to fifteen in full English words."), true);
      await turn1ReadyP;
      assert.ok(turn1Chunks.length >= 4 && turn1Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280));
      assert.ok(playbackRates.length >= 4 && playbackRates.every((r) => r === 16_000));

      // 4. Mid-TTS barge-in (< 500 ms) + Turn-2 recovery on retried Socket #3
      const bargeP = new Promise<void>((r) => {
        resolveBargeAck = r;
      });
      phase = "bargein_wait";
      assert.equal(ctrl.sendBargeIn("bi-post-cancel-490"), "bi-post-cancel-490");
      await bargeP;
      assert.ok(
        bargeAck && bargeAck.ackMs !== null && bargeAck.ackMs < 500,
        `expected barge-in ack < 500 ms after handshake cancel+retry, got ${JSON.stringify(bargeAck)}`,
      );

      const turn2ReadyP = new Promise<void>((r) => {
        resolveTurn2Ready = r;
      });
      phase = "turn2";
      assert.equal(ctrl.sendText("Say ok."), true);
      await turn2ReadyP;
      assert.ok(turn2Chunks.length >= 2 && turn2Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280));

      ctrl.end();
      assert.equal(ctrl.isActive, false);
      const waitFinalStart = performance.now();
      while (activeSock.readyState !== WebSocket.CLOSED && performance.now() - waitFinalStart < 3_000) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(activeSock.readyState, WebSocket.CLOSED, "active socket must close cleanly on final end()");
      assert.equal(socketsClosed, socketsOpened);
    } finally {
      for (const id of allTimers) clearTimeout(id);
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("exhausts bounded 1013 retries cleanly when server slot is held and recovers narrowband 8 kHz whisper_loop across rapid reconnect burst under 4G FIFO jitter (--real-local --hands-free)", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const port = await findFreePort();
    const wsUrl = `ws://127.0.0.1:${port}`;
    const proc = spawn(
      venvPython,
      [
        "server/pipecat/ws_server.py",
        "--mode",
        "pipecat",
        "--real-local",
        "--hands-free",
        "--no-warmup",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          VS_VAD: "silero",
          VS_WHISPER_STT: "faster",
          VS_WHISPER_LLM: "llama",
          VS_WHISPER_TTS: "piper",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let seed = 491;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };
    const allTimers = new Set<ReturnType<typeof setTimeout>>();
    let blockerWs: WebSocket | null = null;

    try {
      const ready = await waitForPort(port, 30_000);
      assert.equal(ready, true, "ws_server.py --mode pipecat --real-local --hands-free did not bind in time");

      // Phase A: Hold the single-client server slot with a real blocker WebSocket
      blockerWs = new WebSocket(wsUrl);
      await new Promise<void>((resolve, reject) => {
        blockerWs!.addEventListener("open", () => resolve(), { once: true });
        blockerWs!.addEventListener("error", () => reject(new Error("blocker WS failed to open")), { once: true });
      });

      const realSockets: WebSocket[] = [];
      let socketsOpened = 0;
      let close1013Count = 0;
      const surfacedErrors: string[] = [];
      const observedPhases: string[] = [];
      const negotiatedRates: (number | null)[] = [];
      const playbackRates: (number | undefined)[] = [];
      let isPlaying = false;

      const fakePlayback: LivePlayback = {
        get isPlaying() {
          return isPlaying;
        },
        async playDeltaBase64(_b64: string, sampleRate?: number) {
          playbackRates.push(sampleRate);
          isPlaying = true;
        },
        interrupt() {
          isPlaying = false;
        },
        dispose() {
          isPlaying = false;
        },
      };

      let phase: "exhaust" | "burst_wait" | "turn1" | "bargein_wait" | "turn2" = "exhaust";
      const turn1Chunks: Array<{ bytes: number; rate: number }> = [];
      const turn2Chunks: Array<{ bytes: number; rate: number }> = [];
      let bargeAck: { id: string | null; ackMs: number | null } | null = null;
      let lastServerMode: string | null = null;

      let resolveExhaustOff: (() => void) | null = null;
      let resolveBurstReady: (() => void) | null = null;
      let resolveTurn1Ready: (() => void) | null = null;
      let resolveBargeAck: (() => void) | null = null;
      let resolveTurn2Ready: (() => void) | null = null;

      const checkBurstReady = () => {
        if (
          phase === "burst_wait" &&
          ctrl.negotiatedWireSampleRate === 8_000 &&
          lastServerMode === "whisper_loop" &&
          resolveBurstReady
        ) {
          const fn = resolveBurstReady;
          resolveBurstReady = null;
          fn();
        }
      };

      const jitterSocketFactory = (url: string): PipecatSocketLike => {
        socketsOpened += 1;
        const real = new WebSocket(url);
        real.binaryType = "arraybuffer";
        realSockets.push(real);

        const sendQueue: Array<() => void> = [];
        const recvQueue: Array<() => void> = [];
        let nextSendAt = 0;
        let nextRecvAt = 0;
        const listeners = new Map<string, Set<(ev: unknown) => void>>();
        const emit = (type: string, ev: unknown) => {
          const set = listeners.get(type);
          if (!set) return;
          for (const fn of set) fn(ev);
        };
        const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
          const queue = dir === "send" ? sendQueue : recvQueue;
          queue.push(fn);
          const now = performance.now();
          const target = now + nextJitterMs();
          const deliverAt =
            dir === "send"
              ? (nextSendAt = Math.max(nextSendAt, target))
              : (nextRecvAt = Math.max(nextRecvAt, target));
          const delay = Math.max(0, Math.ceil(deliverAt - now));
          const id = setTimeout(() => {
            allTimers.delete(id);
            const nextFn = queue.shift();
            nextFn?.();
          }, delay);
          allTimers.add(id);
        };

        real.addEventListener("open", (ev) => scheduleFifo(() => emit("open", ev), "recv"));
        real.addEventListener("message", (ev) => {
          const data = ev.data;
          scheduleFifo(() => emit("message", { data }), "recv");
        });
        real.addEventListener("error", (ev) => scheduleFifo(() => emit("error", ev), "recv"));
        real.addEventListener("close", (ev) => {
          if (ev.code === 1013) close1013Count += 1;
          scheduleFifo(() => emit("close", { code: ev.code, reason: ev.reason }), "recv");
        });

        return {
          get readyState() {
            return real.readyState;
          },
          set binaryType(val: string) {
            real.binaryType = val as BinaryType;
          },
          get binaryType() {
            return real.binaryType;
          },
          send(data: string | ArrayBuffer | ArrayBufferView) {
            const copy =
              typeof data === "string"
                ? data
                : data instanceof ArrayBuffer
                  ? data.slice(0)
                  : new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
            scheduleFifo(() => {
              if (real.readyState === WebSocket.OPEN) {
                real.send(copy);
              }
            }, "send");
          },
          close(code?: number, reason?: string) {
            try {
              real.close(code, reason);
            } catch {
              /* ignore */
            }
          },
          addEventListener(type: string, listener: (ev: unknown) => void) {
            let set = listeners.get(type);
            if (!set) {
              set = new Set();
              listeners.set(type, set);
            }
            set.add(listener);
          },
        };
      };

      const ctrl = new VoiceTransportController(
        {
          onState: (s) => {
            observedPhases.push(s.phase);
            if (phase === "exhaust" && s.phase === "off" && close1013Count >= 4 && resolveExhaustOff) {
              const fn = resolveExhaustOff;
              resolveExhaustOff = null;
              fn();
            }
          },
          onError: (m) => surfacedErrors.push(m),
          onTransportChange: (res) => {
            lastServerMode = res.activeMode;
            checkBurstReady();
          },
          onNegotiatedWireSampleRateChange: (rate) => {
            negotiatedRates.push(rate);
            checkBurstReady();
          },
          onAudioChunk: (pcm16, sampleRate) => {
            if (phase === "turn1") {
              turn1Chunks.push({ bytes: pcm16.byteLength, rate: sampleRate });
              if (turn1Chunks.length >= 4 && resolveTurn1Ready) {
                const fn = resolveTurn1Ready;
                resolveTurn1Ready = null;
                fn();
              }
            } else if (phase === "turn2") {
              turn2Chunks.push({ bytes: pcm16.byteLength, rate: sampleRate });
              if (turn2Chunks.length >= 2 && resolveTurn2Ready) {
                const fn = resolveTurn2Ready;
                resolveTurn2Ready = null;
                fn();
              }
            }
          },
          onInterrupted: (info) => {
            if (phase === "bargein_wait") {
              bargeAck = { id: info.id, ackMs: info.ackMs };
              if (resolveBargeAck) {
                const fn = resolveBargeAck;
                resolveBargeAck = null;
                fn();
              }
            }
          },
        },
        {
          pipelineMode: "whisper_loop",
          pipecatWsUrl: wsUrl,
          wireSampleRate: 8_000,
          allowFallback: false,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          pipecatDeps: {
            skipMic: true,
            playback: fakePlayback,
            socketFactory: jitterSocketFactory,
          },
        },
      );

      // 1. Start while server slot is held: expect initial + 3 retries = 4 genuine 1013 closes, then clean "off"
      const exhaustP = new Promise<void>((r) => {
        resolveExhaustOff = r;
      });
      await ctrl.start();
      await exhaustP;

      assert.equal(close1013Count, 4, `expected 4 genuine 1013 closes (initial + 3 retries), got ${close1013Count}`);
      assert.equal(socketsOpened, 4, `expected exactly 4 sockets before exhaustion, got ${socketsOpened}`);
      assert.equal(ctrl.isActive, false, "controller must be inactive after 1013 retry exhaustion");
      assert.equal(observedPhases[observedPhases.length - 1], "off");

      // Confirm no infinite retry loop
      await new Promise((r) => setTimeout(r, 140));
      assert.equal(socketsOpened, 4, "no 5th socket may open after bounded 1013 exhaustion");
      assert.deepEqual(surfacedErrors, [], `bounded 1013 exhaustion must not surface errors, got ${JSON.stringify(surfacedErrors)}`);

      // Phase B: Release blocker slot and wait for server to clear
      const blockerClosedP = new Promise<void>((r) => blockerWs!.addEventListener("close", () => r(), { once: true }));
      blockerWs.close(1000, "slot-cleared");
      await blockerClosedP;
      blockerWs = null;
      await new Promise((r) => setTimeout(r, 80));

      // Rapid back-to-back reconnect burst: start() -> setPipecatWsUrl() -> setWireSampleRate(16000 -> 8000) -> setPipelineMode(whisper_loop)
      const burstReadyP = new Promise<void>((r) => {
        resolveBurstReady = r;
      });
      phase = "burst_wait";
      lastServerMode = null;
      await ctrl.start();
      await ctrl.setPipecatWsUrl(`${wsUrl}?burst=1`);
      await ctrl.setWireSampleRate(16_000);
      await ctrl.setWireSampleRate(8_000);
      await ctrl.setPipelineMode("whisper_loop");
      checkBurstReady();
      await burstReadyP;

      assert.equal(ctrl.isActive, true);
      assert.equal(ctrl.mode, "whisper_loop");
      assert.equal(ctrl.negotiatedWireSampleRate, 8_000);
      assert.deepEqual(surfacedErrors, [], `expected zero errors across reconnect burst, got ${JSON.stringify(surfacedErrors)}`);

      // Turn 1: live Piper TTS at 8 kHz phone-width (640 B frames) in whisper_loop mode
      const turn1ReadyP = new Promise<void>((r) => {
        resolveTurn1Ready = r;
      });
      phase = "turn1";
      assert.equal(ctrl.sendText("Count slowly from one to fifteen in full English words."), true);
      await turn1ReadyP;
      assert.ok(turn1Chunks.length >= 4 && turn1Chunks.every((c) => c.rate === 8_000 && c.bytes === 640));
      assert.ok(playbackRates.length >= 4 && playbackRates.every((r) => r === 8_000));

      // Mid-TTS barge-in (< 500 ms) + Turn-2 recovery at 8 kHz
      const bargeP = new Promise<void>((r) => {
        resolveBargeAck = r;
      });
      phase = "bargein_wait";
      assert.equal(ctrl.sendBargeIn("bi-post-1013-491"), "bi-post-1013-491");
      await bargeP;
      assert.ok(
        bargeAck && bargeAck.ackMs !== null && bargeAck.ackMs < 500,
        `expected barge-in ack < 500 ms after 1013 recovery, got ${JSON.stringify(bargeAck)}`,
      );

      const turn2ReadyP = new Promise<void>((r) => {
        resolveTurn2Ready = r;
      });
      phase = "turn2";
      assert.equal(ctrl.sendText("Say ok."), true);
      await turn2ReadyP;
      assert.ok(turn2Chunks.length >= 2 && turn2Chunks.every((c) => c.rate === 8_000 && c.bytes === 640));

      ctrl.end();
      assert.equal(ctrl.isActive, false);
    } finally {
      if (blockerWs && blockerWs.readyState !== WebSocket.CLOSED) {
        try {
          blockerWs.close();
        } catch {
          /* ignore */
        }
      }
      for (const id of allTimers) clearTimeout(id);
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("falls back to xAI Realtime on bounded 1013 exhaustion when allowFallback is true, and negotiates mid-1013-backoff setWireSampleRate(8000) live under 4G FIFO jitter (--real-local --hands-free)", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const srv = net.createServer();
    const port = await new Promise<number>((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        srv.close(() => resolve(typeof addr === "object" && addr ? addr.port : 0));
      });
    });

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

    let seed = 492;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };
    const allTimers = new Set<ReturnType<typeof setTimeout>>();
    const schedule = (fn: () => void, ms: number) => {
      const id = setTimeout(() => {
        allTimers.delete(id);
        fn();
      }, ms);
      allTimers.add(id);
    };

    let blockerWs: WebSocket | null = null;
    try {
      assert.equal(await waitForPort(port, 20_000), true, "ws_server.py did not open TCP port");

      const makeJitterSocketFactory = (on1013?: () => void) => {
        return (url: string): PipecatSocketLike => {
          const real = new WebSocket(url);
          real.binaryType = "arraybuffer";
          const listeners = new Map<string, Set<(ev: unknown) => void>>();
          const emit = (type: string, ev: unknown) => {
            const set = listeners.get(type);
            if (!set) return;
            for (const fn of [...set]) fn(ev);
          };
          let sendChainAt = Date.now();
          let recvChainAt = Date.now();
          const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
            const now = Date.now();
            const prev = dir === "send" ? sendChainAt : recvChainAt;
            const target = Math.max(now + nextJitterMs(), prev);
            if (dir === "send") sendChainAt = target;
            else recvChainAt = target;
            schedule(fn, Math.max(0, target - now));
          };
          real.addEventListener("open", (ev) => scheduleFifo(() => emit("open", ev), "recv"));
          real.addEventListener("message", (ev) => scheduleFifo(() => emit("message", ev), "recv"));
          real.addEventListener("error", (ev) => scheduleFifo(() => emit("error", ev), "recv"));
          real.addEventListener("close", (ev) => {
            if (ev.code === 1013) on1013?.();
            scheduleFifo(() => emit("close", { code: ev.code, reason: ev.reason }), "recv");
          });
          return {
            get readyState() {
              return real.readyState;
            },
            get binaryType() {
              return real.binaryType;
            },
            set binaryType(v: string) {
              real.binaryType = v as BinaryType;
            },
            send(data: string | ArrayBuffer | Uint8Array) {
              const payload =
                typeof data === "string"
                  ? data
                  : data instanceof Uint8Array
                    ? new Uint8Array(data)
                    : data.slice(0);
              scheduleFifo(() => {
                if (real.readyState === WebSocket.OPEN) real.send(payload);
              }, "send");
            },
            close(code?: number, reason?: string) {
              try {
                real.close(code, reason);
              } catch {
                /* ignore */
              }
            },
            addEventListener(type: string, listener: (ev: unknown) => void) {
              let set = listeners.get(type);
              if (!set) {
                set = new Set();
                listeners.set(type, set);
              }
              set.add(listener);
            },
            removeEventListener(type: string, listener: (ev: unknown) => void) {
              listeners.get(type)?.delete(listener);
            },
          };
        };
      };

      // Phase A: Hold server slot with blockerWs; allowFallback: true must fall back to xai_realtime on bounded 1013 exhaustion
      blockerWs = new WebSocket(`ws://127.0.0.1:${port}`);
      await new Promise<void>((resolve, reject) => {
        blockerWs!.addEventListener("open", () => resolve(), { once: true });
        blockerWs!.addEventListener("error", () => reject(new Error("blockerWs failed")), { once: true });
      });

      let fallback1013Count = 0;
      let xaiStarts = 0;
      const notices: string[] = [];
      const resolutions: VoiceTransportResolution[] = [];
      let resolveFallbackDone: (() => void) | null = null;
      const fallbackDoneP = new Promise<void>((r) => {
        resolveFallbackDone = r;
      });

      const fallbackCtrl = new VoiceTransportController(
        {
          onNotice: (msg) => notices.push(msg),
          onTransportChange: (res) => resolutions.push(res),
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}`,
          wireSampleRate: 16_000,
          allowFallback: true,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          pipecatDeps: {
            skipMic: true,
            socketFactory: makeJitterSocketFactory(() => {
              fallback1013Count += 1;
            }),
          },
          createXaiSession: (handlers) => {
            const fake = makeFakeXai(handlers);
            const origStart = fake.start.bind(fake);
            fake.start = async () => {
              xaiStarts += 1;
              await origStart();
              resolveFallbackDone?.();
            };
            return fake;
          },
        },
      );

      await fallbackCtrl.start();
      await fallbackDoneP;

      assert.equal(fallback1013Count, 4, `expected 4 genuine 1013 closes before fallback, got ${fallback1013Count}`);
      assert.equal(xaiStarts, 1, "xai_realtime fallback must start exactly once after 1013 exhaustion");
      assert.equal(fallbackCtrl.transport, "xai_realtime");
      assert.equal(fallbackCtrl.mode, "xai_realtime");
      assert.ok(fallbackCtrl.resolution.fallbackReason && /1013/.test(fallbackCtrl.resolution.fallbackReason));
      assert.ok(notices.some((n) => /falling back to xAI Realtime/i.test(n)));
      assert.ok(resolutions.some((r) => r.transport === "xai_realtime" && r.fallbackReason !== null));
      fallbackCtrl.end();

      // Phase B: Trigger one 1013 close, call ctrl.setWireSampleRate(8000) mid-1013-backoff (without tearing down session),
      // release blockerWs, and verify live 8 kHz Piper TTS + mid-TTS barge-in + Turn-2 recovery
      let backoff1013Count = 0;
      let socketsOpenedB = 0;
      const negotiatedRatesB: (number | null)[] = [];
      const turn1Chunks: Array<{ bytes: number; rate: number }> = [];
      const turn2Chunks: Array<{ bytes: number; rate: number }> = [];
      let bargeAck: { id: string; ackMs: number | null } | null = null;
      let phaseB: "wait_1013" | "wait_8k" | "turn1" | "barge" | "turn2" = "wait_1013";
      let resolveFirst1013: (() => void) | null = null;
      let resolveAck8k: (() => void) | null = null;
      let resolveTurn1: (() => void) | null = null;
      let resolveBarge: (() => void) | null = null;
      let resolveTurn2: (() => void) | null = null;

      const baseFactoryB = makeJitterSocketFactory(() => {
        backoff1013Count += 1;
        if (backoff1013Count === 1 && resolveFirst1013) {
          const fn = resolveFirst1013;
          resolveFirst1013 = null;
          fn();
        }
      });

      const playbackRatesB: number[] = [];
      const fakePlaybackB = {
        playDeltaBase64: async (_b64: string, sampleRate?: number) => {
          playbackRatesB.push(sampleRate ?? 0);
        },
        interrupt: () => {},
        close: () => {},
      };

      const recoveryCtrl = new VoiceTransportController(
        {
          onNegotiatedWireSampleRateChange: (sr) => {
            negotiatedRatesB.push(sr);
            if (phaseB === "wait_8k" && sr === 8_000 && resolveAck8k) {
              const fn = resolveAck8k;
              resolveAck8k = null;
              fn();
            }
          },
          onAudioChunk: (buf, sr) => {
            if (phaseB === "turn1") {
              turn1Chunks.push({ bytes: buf.byteLength, rate: sr });
              if (turn1Chunks.length >= 4 && resolveTurn1) {
                const fn = resolveTurn1;
                resolveTurn1 = null;
                fn();
              }
            } else if (phaseB === "turn2") {
              turn2Chunks.push({ bytes: buf.byteLength, rate: sr });
              if (turn2Chunks.length >= 2 && resolveTurn2) {
                const fn = resolveTurn2;
                resolveTurn2 = null;
                fn();
              }
            }
          },
          onInterrupted: (info) => {
            if (phaseB === "barge" && resolveBarge) {
              bargeAck = { id: info.id, ackMs: info.ackMs };
              const fn = resolveBarge;
              resolveBarge = null;
              fn();
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}`,
          wireSampleRate: 16_000,
          allowFallback: false,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          pipecatDeps: {
            skipMic: true,
            playback: fakePlaybackB,
            socketFactory: (url) => {
              socketsOpenedB += 1;
              return baseFactoryB(url);
            },
          },
        },
      );

      const first1013P = new Promise<void>((r) => {
        resolveFirst1013 = r;
      });
      await recoveryCtrl.start();
      await first1013P;
      // Wait briefly for FIFO-delayed close event to put session into connecting backoff
      await new Promise((r) => setTimeout(r, 65));

      phaseB = "wait_8k";
      const ack8kP = new Promise<void>((r) => {
        resolveAck8k = r;
      });
      // Switch wireSampleRate to 8000 Hz mid-1013 backoff (must NOT tear down/recreate session)
      assert.equal(await recoveryCtrl.setWireSampleRate(8_000), 8_000);

      // Release blockerWs so the next retry succeeds directly at 8000 Hz
      const blockerClosedP = new Promise<void>((r) =>
        blockerWs!.addEventListener("close", () => r(), { once: true }),
      );
      blockerWs.close(1000, "release-slot-492");
      await blockerClosedP;
      blockerWs = null;

      await ack8kP;
      assert.equal(recoveryCtrl.negotiatedWireSampleRate, 8_000);
      assert.ok(socketsOpenedB <= 4, `expected <= 4 sockets with in-place mid-backoff rate switch, got ${socketsOpenedB}`);

      // Live 8 kHz Piper TTS turn
      const turn1P = new Promise<void>((r) => {
        resolveTurn1 = r;
      });
      phaseB = "turn1";
      assert.equal(recoveryCtrl.sendText("Count slowly from one to fifteen in full English words."), true);
      await turn1P;
      assert.ok(turn1Chunks.length >= 4 && turn1Chunks.every((c) => c.rate === 8_000 && c.bytes === 640));
      assert.ok(playbackRatesB.length >= 4 && playbackRatesB.every((r) => r === 8_000));

      // Mid-TTS barge-in (< 500 ms) + Turn-2 recovery at 8 kHz
      const bargeP = new Promise<void>((r) => {
        resolveBarge = r;
      });
      phaseB = "barge";
      assert.equal(recoveryCtrl.sendBargeIn("bi-mid-backoff-492"), "bi-mid-backoff-492");
      await bargeP;
      assert.ok(
        bargeAck && bargeAck.ackMs !== null && bargeAck.ackMs < 500,
        `expected barge-in ack < 500 ms, got ${JSON.stringify(bargeAck)}`,
      );

      const turn2P = new Promise<void>((r) => {
        resolveTurn2 = r;
      });
      phaseB = "turn2";
      assert.equal(recoveryCtrl.sendText("Say ok."), true);
      await turn2P;
      assert.ok(turn2Chunks.length >= 2 && turn2Chunks.every((c) => c.rate === 8_000 && c.bytes === 640));

      recoveryCtrl.end();
      assert.equal(recoveryCtrl.isActive, false);
    } finally {
      if (blockerWs && blockerWs.readyState !== WebSocket.CLOSED) {
        try {
          blockerWs.close();
        } catch {
          /* ignore */
        }
      }
      for (const id of allTimers) clearTimeout(id);
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("handles mid-1013-backoff setPipelineMode(whisper_loop) and setPipelineMode(xai_realtime) cleanly under 4G FIFO jitter (--real-local --hands-free)", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const srv = net.createServer();
    const port = await new Promise<number>((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        srv.close(() => resolve(typeof addr === "object" && addr ? addr.port : 0));
      });
    });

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

    let seed = 493;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };
    const allTimers = new Set<ReturnType<typeof setTimeout>>();
    const schedule = (fn: () => void, ms: number) => {
      const id = setTimeout(() => {
        allTimers.delete(id);
        fn();
      }, ms);
      allTimers.add(id);
    };

    let blockerWs: WebSocket | null = null;
    try {
      assert.equal(await waitForPort(port, 20_000), true, "ws_server.py did not open TCP port");

      const makeJitterSocketFactory = (
        on1013?: () => void,
        onSocketCreated?: () => void,
        onServerModeAck?: (mode: string) => void,
      ) => {
        return (url: string): PipecatSocketLike => {
          onSocketCreated?.();
          const real = new WebSocket(url);
          real.binaryType = "arraybuffer";
          const listeners = new Map<string, Set<(ev: unknown) => void>>();
          const emit = (type: string, ev: unknown) => {
            const set = listeners.get(type);
            if (!set) return;
            for (const fn of [...set]) fn(ev);
          };
          let sendChainAt = Date.now();
          let recvChainAt = Date.now();
          const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
            const now = Date.now();
            const prev = dir === "send" ? sendChainAt : recvChainAt;
            const target = Math.max(now + nextJitterMs(), prev);
            if (dir === "send") sendChainAt = target;
            else recvChainAt = target;
            schedule(fn, Math.max(0, target - now));
          };
          real.addEventListener("open", (ev) => scheduleFifo(() => emit("open", ev), "recv"));
          real.addEventListener("message", (ev) =>
            scheduleFifo(() => {
              if (typeof ev.data === "string" && onServerModeAck) {
                try {
                  const parsed = JSON.parse(ev.data) as { type?: string; mode?: string };
                  if (parsed.type === "pipeline.mode" && typeof parsed.mode === "string") {
                    onServerModeAck(parsed.mode);
                  }
                } catch {
                  /* ignore */
                }
              }
              emit("message", ev);
            }, "recv"),
          );
          real.addEventListener("error", (ev) => scheduleFifo(() => emit("error", ev), "recv"));
          real.addEventListener("close", (ev) => {
            if (ev.code === 1013) on1013?.();
            scheduleFifo(() => emit("close", { code: ev.code, reason: ev.reason }), "recv");
          });
          return {
            get readyState() {
              return real.readyState;
            },
            get binaryType() {
              return real.binaryType;
            },
            set binaryType(v: string) {
              real.binaryType = v as BinaryType;
            },
            send(data: string | ArrayBuffer | Uint8Array) {
              const payload =
                typeof data === "string"
                  ? data
                  : data instanceof Uint8Array
                    ? new Uint8Array(data)
                    : data.slice(0);
              scheduleFifo(() => {
                if (real.readyState === WebSocket.OPEN) real.send(payload);
              }, "send");
            },
            close(code?: number, reason?: string) {
              real.close(code, reason);
            },
            addEventListener(type: string, fn: (ev: unknown) => void) {
              let set = listeners.get(type);
              if (!set) {
                set = new Set();
                listeners.set(type, set);
              }
              set.add(fn);
            },
          };
        };
      };

      const openBlocker = async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`);
        await new Promise<void>((resolve, reject) => {
          ws.addEventListener("message", () => resolve(), { once: true });
          ws.addEventListener("error", () => reject(new Error("blockerWs error")), { once: true });
        });
        return ws;
      };

      // Phase A: Mid-1013-backoff ctrl.setPipelineMode("whisper_loop") (no session teardown, no spurious fallback)
      blockerWs = await openBlocker();
      let first1013Seen = false;
      let resolveFirst1013: (() => void) | null = null;
      let resolveWhisperAck: (() => void) | null = null;
      let resolveTurn1: (() => void) | null = null;
      let resolveBarge: (() => void) | null = null;
      let resolveTurn2: (() => void) | null = null;
      let phaseA: "init" | "turn1" | "barge" | "turn2" = "init";
      const turn1Chunks: Array<{ bytes: number; rate: number }> = [];
      const turn2Chunks: Array<{ bytes: number; rate: number }> = [];
      const errorsA: string[] = [];
      const noticesA: string[] = [];
      let xaiStartsA = 0;
      let bargeAck: { ackMs: number | null } | null = null;

      const ctrlA = new VoiceTransportController(
        {
          onError: (msg) => errorsA.push(msg),
          onNotice: (msg) => noticesA.push(msg),
          onAudioChunk: (pcm, sr) => {
            if (phaseA === "turn1") {
              turn1Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn1Chunks.length >= 4) resolveTurn1?.();
            } else if (phaseA === "turn2") {
              turn2Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn2Chunks.length >= 2) resolveTurn2?.();
            }
          },
          onInterrupted: (info) => {
            if (phaseA === "barge") {
              bargeAck = { ackMs: info.ackMs };
              resolveBarge?.();
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}`,
          wireSampleRate: 16_000,
          allowFallback: true,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          createXaiSession: (handlers) => {
            const fake = makeFakeXai(handlers);
            const origStart = fake.start.bind(fake);
            fake.start = async () => {
              xaiStartsA += 1;
              return origStart();
            };
            return fake;
          },
          pipecatDeps: {
            skipMic: true,
            playback: {
              playDeltaBase64: async () => {},
              interrupt: () => {},
              close: () => {},
            },
            socketFactory: makeJitterSocketFactory(
              () => {
                if (!first1013Seen) {
                  first1013Seen = true;
                  resolveFirst1013?.();
                }
              },
              undefined,
              (mode) => {
                if (mode === "whisper_loop") {
                  resolveWhisperAck?.();
                }
              },
            ),
          },
        },
      );

      const first1013P = new Promise<void>((r) => {
        resolveFirst1013 = r;
      });
      await ctrlA.start();
      await first1013P;
      // Let the jittered close event reach PipecatVoiceSession so phase === "connecting" (1013 backoff)
      await new Promise((r) => setTimeout(r, 65));

      const whisperAckP = new Promise<void>((r) => {
        resolveWhisperAck = r;
      });
      const resA = await ctrlA.setPipelineMode("whisper_loop");
      assert.equal(resA.activeMode, "whisper_loop");
      assert.equal(resA.transport, "pipecat");

      // Release blockerWs so retry opens and negotiates whisper_loop directly
      const blockerClosedA = new Promise<void>((r) =>
        blockerWs!.addEventListener("close", () => r(), { once: true }),
      );
      blockerWs.close(1000, "release-slot-493-a");
      await blockerClosedA;
      blockerWs = null;

      await whisperAckP;
      assert.equal(ctrlA.mode, "whisper_loop");
      assert.equal(ctrlA.transport, "pipecat");
      assert.equal(xaiStartsA, 0, "must not trigger spurious xai_realtime fallback");
      assert.deepEqual(errorsA, []);
      assert.deepEqual(noticesA, []);

      // Live Piper TTS Turn 1 + mid-TTS barge-in (< 500 ms) + Turn 2 recovery in whisper_loop
      const turn1P = new Promise<void>((r) => {
        resolveTurn1 = r;
      });
      phaseA = "turn1";
      assert.equal(ctrlA.sendText("Count slowly from one to fifteen in full English words."), true);
      await turn1P;
      assert.ok(turn1Chunks.length >= 4 && turn1Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280));

      const bargeP = new Promise<void>((r) => {
        resolveBarge = r;
      });
      phaseA = "barge";
      assert.equal(ctrlA.sendBargeIn("bi-mid-backoff-mode-493"), "bi-mid-backoff-mode-493");
      await bargeP;
      assert.ok(
        bargeAck && bargeAck.ackMs !== null && bargeAck.ackMs < 500,
        `expected barge-in ack < 500 ms, got ${JSON.stringify(bargeAck)}`,
      );

      const turn2P = new Promise<void>((r) => {
        resolveTurn2 = r;
      });
      phaseA = "turn2";
      assert.equal(ctrlA.sendText("Say ok."), true);
      await turn2P;
      assert.ok(turn2Chunks.length >= 2 && turn2Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280));
      ctrlA.end();

      // Phase B: Mid-1013-backoff ctrl.setPipelineMode("xai_realtime") cancels retry timer with zero leaked sockets
      blockerWs = await openBlocker();
      let socketsCreatedB = 0;
      let first1013B = false;
      let resolveFirst1013B: (() => void) | null = null;
      let xaiStartsB = 0;
      const noticesB: string[] = [];
      const errorsB: string[] = [];

      const ctrlB = new VoiceTransportController(
        {
          onError: (msg) => errorsB.push(msg),
          onNotice: (msg) => noticesB.push(msg),
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}`,
          wireSampleRate: 16_000,
          allowFallback: true,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          createXaiSession: (handlers) => {
            const fake = makeFakeXai(handlers);
            const origStart = fake.start.bind(fake);
            fake.start = async () => {
              xaiStartsB += 1;
              return origStart();
            };
            return fake;
          },
          pipecatDeps: {
            skipMic: true,
            socketFactory: makeJitterSocketFactory(
              () => {
                if (!first1013B) {
                  first1013B = true;
                  resolveFirst1013B?.();
                }
              },
              () => {
                socketsCreatedB += 1;
              },
            ),
          },
        },
      );

      const first1013BP = new Promise<void>((r) => {
        resolveFirst1013B = r;
      });
      await ctrlB.start();
      await first1013BP;
      await new Promise((r) => setTimeout(r, 65));

      const resB = await ctrlB.setPipelineMode("xai_realtime");
      const socketsAtSwitch = socketsCreatedB;
      assert.equal(resB.transport, "xai_realtime");
      assert.equal(resB.activeMode, "xai_realtime");
      assert.equal(resB.fallbackReason, null);
      assert.equal(xaiStartsB, 1);

      // Wait past several 1013 retry windows (250 ms) and confirm zero leaked retry sockets or fallback notices
      await new Promise((r) => setTimeout(r, 250));
      assert.equal(socketsCreatedB, socketsAtSwitch, "1013 retry timer must not leak sockets after switch to xai_realtime");
      assert.equal(xaiStartsB, 1);
      assert.deepEqual(noticesB, []);
      assert.deepEqual(errorsB, []);

      ctrlB.end();
    } finally {
      if (blockerWs && blockerWs.readyState !== WebSocket.CLOSED) {
        try {
          blockerWs.close();
        } catch {
          /* ignore */
        }
      }
      for (const id of allTimers) clearTimeout(id);
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it("preserves mid-1013-backoff toggleMute()/setMuted() onto retried socket and clears mute on 1013 exhaustion fallback under 4G FIFO jitter (--real-local --hands-free)", async (t) => {
    if (!hasLocalPython) {
      t.skip("server/pipecat/.venv not present");
      return;
    }

    const srv = net.createServer();
    const port = await new Promise<number>((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        srv.close(() => resolve(typeof addr === "object" && addr ? addr.port : 0));
      });
    });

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

    let seed = 494;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };
    const allTimers = new Set<ReturnType<typeof setTimeout>>();
    const schedule = (fn: () => void, ms: number) => {
      const id = setTimeout(() => {
        allTimers.delete(id);
        fn();
      }, ms);
      allTimers.add(id);
    };

    let blockerWs: WebSocket | null = null;
    try {
      assert.equal(await waitForPort(port, 20_000), true, "ws_server.py did not open TCP port");

      const makeJitterSocketFactory = (on1013?: () => void) => {
        return (url: string): PipecatSocketLike => {
          const real = new WebSocket(url);
          real.binaryType = "arraybuffer";
          const listeners = new Map<string, Set<(ev: unknown) => void>>();
          const emit = (type: string, ev: unknown) => {
            const set = listeners.get(type);
            if (!set) return;
            for (const fn of [...set]) fn(ev);
          };
          let sendChainAt = Date.now();
          let recvChainAt = Date.now();
          const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
            const now = Date.now();
            const prev = dir === "send" ? sendChainAt : recvChainAt;
            const target = Math.max(now + nextJitterMs(), prev);
            if (dir === "send") sendChainAt = target;
            else recvChainAt = target;
            schedule(fn, Math.max(0, target - now));
          };
          real.addEventListener("open", (ev) => scheduleFifo(() => emit("open", ev), "recv"));
          real.addEventListener("message", (ev) => scheduleFifo(() => emit("message", ev), "recv"));
          real.addEventListener("error", (ev) => scheduleFifo(() => emit("error", ev), "recv"));
          real.addEventListener("close", (ev) => {
            if (ev.code === 1013) on1013?.();
            scheduleFifo(() => emit("close", { code: ev.code, reason: ev.reason }), "recv");
          });
          return {
            get readyState() {
              return real.readyState;
            },
            get binaryType() {
              return real.binaryType;
            },
            set binaryType(v: string) {
              real.binaryType = v as BinaryType;
            },
            send(data: string | ArrayBuffer | Uint8Array) {
              scheduleFifo(() => {
                if (real.readyState === WebSocket.OPEN) {
                  real.send(data);
                }
              }, "send");
            },
            close(code?: number, reason?: string) {
              real.close(code, reason);
            },
            addEventListener(type: string, listener: (ev: unknown) => void) {
              let set = listeners.get(type);
              if (!set) {
                set = new Set();
                listeners.set(type, set);
              }
              set.add(listener);
            },
          } as unknown as PipecatSocketLike;
        };
      };

      const openBlocker = async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`);
        await new Promise<void>((resolve, reject) => {
          ws.addEventListener("open", () => resolve(), { once: true });
          ws.addEventListener("error", () => reject(new Error("blocker open failed")), { once: true });
        });
        await new Promise<void>((resolve) => {
          ws.addEventListener("message", () => resolve(), { once: true });
        });
        return ws;
      };

      // Phase A: Mid-1013-backoff ctrl.toggleMute() preserves muted state onto retried socket,
      // unmutes cleanly to listening, then verifies live 16 kHz Piper TTS + barge-in (< 500 ms) + Turn-2 recovery
      blockerWs = await openBlocker();
      let first1013A = false;
      let resolveFirst1013A: (() => void) | null = null;
      let resolveMutedReadyA: (() => void) | null = null;
      let resolveTurn1A: (() => void) | null = null;
      let resolveBargeA: (() => void) | null = null;
      let resolveTurn2A: (() => void) | null = null;
      let phaseA: "init" | "turn1" | "barge" | "turn2" = "init";
      let latestStateA: { phase: string; muted: boolean; active: boolean } | null = null;
      let xaiStartsA = 0;
      const errorsA: string[] = [];
      const noticesA: string[] = [];
      const turn1ChunksA: { bytes: number; rate: number }[] = [];
      const turn2ChunksA: { bytes: number; rate: number }[] = [];
      let bargeAckA: { id: string | null; ackMs: number | null } | null = null;

      const ctrlA = new VoiceTransportController(
        {
          onState: (s) => {
            latestStateA = { phase: s.phase, muted: s.muted, active: s.active };
            if (phaseA === "init" && s.phase === "muted" && s.muted === true) {
              resolveMutedReadyA?.();
              resolveMutedReadyA = null;
            }
          },
          onError: (msg) => errorsA.push(msg),
          onNotice: (msg) => noticesA.push(msg),
          onAudioChunk: (pcm, sr) => {
            if (phaseA === "turn1") {
              turn1ChunksA.push({ bytes: pcm.byteLength, rate: sr });
              if (turn1ChunksA.length >= 4) {
                resolveTurn1A?.();
                resolveTurn1A = null;
              }
            } else if (phaseA === "turn2") {
              turn2ChunksA.push({ bytes: pcm.byteLength, rate: sr });
              if (turn2ChunksA.length >= 2) {
                resolveTurn2A?.();
                resolveTurn2A = null;
              }
            }
          },
          onInterrupted: (info) => {
            if (phaseA === "barge") {
              bargeAckA = info;
              resolveBargeA?.();
              resolveBargeA = null;
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}`,
          wireSampleRate: 16_000,
          allowFallback: true,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          createXaiSession: (handlers) => {
            const fake = makeFakeXai(handlers);
            const origStart = fake.start.bind(fake);
            fake.start = async () => {
              xaiStartsA += 1;
              return origStart();
            };
            return fake;
          },
          pipecatDeps: {
            skipMic: true,
            socketFactory: makeJitterSocketFactory(() => {
              if (!first1013A) {
                first1013A = true;
                resolveFirst1013A?.();
              }
            }),
          },
        },
      );

      const first1013AP = new Promise<void>((r) => {
        resolveFirst1013A = r;
      });
      const mutedReadyAP = new Promise<void>((r) => {
        resolveMutedReadyA = r;
      });

      await ctrlA.start();
      await first1013AP;
      await new Promise((r) => setTimeout(r, 65));

      // Toggle mute mid-1013 backoff
      ctrlA.toggleMute();
      assert.equal(latestStateA?.phase, "connecting");
      assert.equal(latestStateA?.muted, true);

      // Release blocker so retry opens directly into "muted"
      const blockerClosedA = new Promise<void>((r) =>
        blockerWs!.addEventListener("close", () => r(), { once: true }),
      );
      blockerWs.close(1000, "release-slot-494-a");
      await blockerClosedA;
      blockerWs = null;

      await mutedReadyAP;
      assert.equal(latestStateA?.phase, "muted");
      assert.equal(latestStateA?.muted, true);
      assert.equal(ctrlA.transport, "pipecat");
      assert.equal(xaiStartsA, 0, "must not trigger spurious xai_realtime fallback");
      assert.deepEqual(errorsA, []);
      assert.deepEqual(noticesA, []);

      // Unmute cleanly to listening and verify live Piper TTS Turn 1 + barge-in (< 500 ms) + Turn 2 recovery
      ctrlA.toggleMute();
      assert.equal(latestStateA?.phase, "listening");
      assert.equal(latestStateA?.muted, false);

      const turn1P = new Promise<void>((r) => {
        resolveTurn1A = r;
      });
      phaseA = "turn1";
      assert.equal(ctrlA.sendText("Count slowly from one to fifteen in full English words."), true);
      await turn1P;
      assert.ok(turn1ChunksA.length >= 4 && turn1ChunksA.every((c) => c.rate === 16_000 && c.bytes === 1280));

      const bargeP = new Promise<void>((r) => {
        resolveBargeA = r;
      });
      phaseA = "barge";
      assert.equal(ctrlA.sendBargeIn("bi-mid-backoff-mute-494"), "bi-mid-backoff-mute-494");
      await bargeP;
      assert.ok(
        bargeAckA && bargeAckA.ackMs !== null && bargeAckA.ackMs < 500,
        `expected barge-in ack < 500 ms, got ${JSON.stringify(bargeAckA)}`,
      );

      const turn2P = new Promise<void>((r) => {
        resolveTurn2A = r;
      });
      phaseA = "turn2";
      assert.equal(ctrlA.sendText("Say ok."), true);
      await turn2P;
      assert.ok(turn2ChunksA.length >= 2 && turn2ChunksA.every((c) => c.rate === 16_000 && c.bytes === 1280));
      ctrlA.end();

      // Phase B: Mid-1013-backoff ctrl.setMuted(true) followed by bounded 1013 exhaustion clears mute and falls back to xai_realtime
      blockerWs = await openBlocker();
      let first1013B = false;
      let resolveFirst1013B: (() => void) | null = null;
      let resolveFallbackB: (() => void) | null = null;
      let xaiStartsB = 0;
      const noticesB: string[] = [];
      const errorsB: string[] = [];
      const statesB: Array<{ phase: string; muted: boolean; active: boolean }> = [];

      const ctrlB = new VoiceTransportController(
        {
          onState: (s) => statesB.push({ phase: s.phase, muted: s.muted, active: s.active }),
          onError: (msg) => errorsB.push(msg),
          onNotice: (msg) => noticesB.push(msg),
          onTransportChange: (res) => {
            if (res.transport === "xai_realtime") {
              resolveFallbackB?.();
              resolveFallbackB = null;
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}`,
          wireSampleRate: 16_000,
          allowFallback: true,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          createXaiSession: (handlers) => {
            const fake = makeFakeXai(handlers);
            const origStart = fake.start.bind(fake);
            fake.start = async () => {
              xaiStartsB += 1;
              return origStart();
            };
            return fake;
          },
          pipecatDeps: {
            skipMic: true,
            socketFactory: makeJitterSocketFactory(() => {
              if (!first1013B) {
                first1013B = true;
                resolveFirst1013B?.();
              }
            }),
          },
        },
      );

      const first1013BP = new Promise<void>((r) => {
        resolveFirst1013B = r;
      });
      const fallbackBP = new Promise<void>((r) => {
        resolveFallbackB = r;
      });

      await ctrlB.start();
      await first1013BP;
      await new Promise((r) => setTimeout(r, 65));
      ctrlB.setMuted(true);
      assert.ok(statesB.some((s) => s.phase === "connecting" && s.muted === true));

      await fallbackBP;
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(ctrlB.transport, "xai_realtime");
      assert.equal(ctrlB.mode, "xai_realtime");
      assert.equal(xaiStartsB, 1);
      assert.ok(statesB.some((s) => s.phase === "off" && s.muted === false), "1013 exhaustion must clear muted on off");
      assert.equal(noticesB.length, 1);
      assert.match(noticesB[0]!, /falling back to xAI Realtime/i);
      assert.deepEqual(errorsB, []);

      ctrlB.end();
    } finally {
      if (blockerWs && blockerWs.readyState !== WebSocket.CLOSED) {
        try {
          blockerWs.close();
        } catch {
          /* ignore */
        }
      }
      for (const id of allTimers) clearTimeout(id);
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it(
    "handles pressMic(), sendText(), and sendBargeIn() safely during mid-1013 backoff over live 4G-jitter ws_server.py loopback",
    { skip: !hasLocalPython, timeout: 45_000 },
    async () => {
    const port = await new Promise<number>((resolve, reject) => {
      const srv = net.createServer();
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        srv.close(() => resolve(typeof addr === "object" && addr ? addr.port : 0));
      });
    });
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

    let seed = 495_1013;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };
    const allTimers = new Set<ReturnType<typeof setTimeout>>();
    const schedule = (fn: () => void, ms: number) => {
      const id = setTimeout(() => {
        allTimers.delete(id);
        fn();
      }, ms);
      allTimers.add(id);
    };

    let blockerWs: WebSocket | null = null;
    try {
      assert.equal(await waitForPort(port, 20_000), true, "ws_server.py did not open TCP port");

      const makeJitterSocketFactory = (on1013?: () => void) => {
        return (url: string): PipecatSocketLike => {
          const real = new WebSocket(url);
          real.binaryType = "arraybuffer";
          const listeners = new Map<string, Set<(ev: unknown) => void>>();
          const emit = (type: string, ev: unknown) => {
            const set = listeners.get(type);
            if (!set) return;
            for (const fn of [...set]) fn(ev);
          };
          let sendChainAt = Date.now();
          let recvChainAt = Date.now();
          const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
            const now = Date.now();
            const prev = dir === "send" ? sendChainAt : recvChainAt;
            const target = Math.max(now + nextJitterMs(), prev);
            if (dir === "send") sendChainAt = target;
            else recvChainAt = target;
            schedule(fn, Math.max(0, target - now));
          };
          real.addEventListener("open", (ev) => scheduleFifo(() => emit("open", ev), "recv"));
          real.addEventListener("message", (ev) => scheduleFifo(() => emit("message", ev), "recv"));
          real.addEventListener("error", (ev) => scheduleFifo(() => emit("error", ev), "recv"));
          real.addEventListener("close", (ev) => {
            if (ev.code === 1013) on1013?.();
            scheduleFifo(() => emit("close", { code: ev.code, reason: ev.reason }), "recv");
          });
          return {
            get readyState() {
              return real.readyState;
            },
            get binaryType() {
              return real.binaryType;
            },
            set binaryType(v: string) {
              real.binaryType = v as BinaryType;
            },
            send(data: string | ArrayBuffer | Uint8Array) {
              scheduleFifo(() => {
                if (real.readyState === WebSocket.OPEN) {
                  real.send(data);
                }
              }, "send");
            },
            close(code?: number, reason?: string) {
              real.close(code, reason);
            },
            addEventListener(type: string, listener: (ev: unknown) => void) {
              let set = listeners.get(type);
              if (!set) {
                set = new Set();
                listeners.set(type, set);
              }
              set.add(listener);
            },
          } as unknown as PipecatSocketLike;
        };
      };

      const openBlocker = async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`);
        await new Promise<void>((resolve, reject) => {
          ws.addEventListener("open", () => resolve(), { once: true });
          ws.addEventListener("error", () => reject(new Error("blocker open failed")), { once: true });
        });
        await new Promise<void>((resolve) => {
          ws.addEventListener("message", () => resolve(), { once: true });
        });
        return ws;
      };

      blockerWs = await openBlocker();
      let first1013 = false;
      let resolveFirst1013: (() => void) | null = null;
      let resolveMutedReady: (() => void) | null = null;
      let resolveTurn1: (() => void) | null = null;
      let resolveBarge: (() => void) | null = null;
      let resolveTurn2: (() => void) | null = null;
      let phase: "init" | "turn1" | "barge" | "turn2" = "init";
      let latestState: { phase: string; muted: boolean; active: boolean } | null = null;
      let xaiStarts = 0;
      const errors: string[] = [];
      const notices: string[] = [];
      const turn1Chunks: { bytes: number; rate: number }[] = [];
      const turn2Chunks: { bytes: number; rate: number }[] = [];
      let bargeAck: { id: string | null; ackMs: number | null } | null = null;

      const ctrl = new VoiceTransportController(
        {
          onState: (s) => {
            latestState = { phase: s.phase, muted: s.muted, active: s.active };
            if (phase === "init" && s.phase === "muted" && s.muted === true) {
              resolveMutedReady?.();
              resolveMutedReady = null;
            }
          },
          onError: (msg) => errors.push(msg),
          onNotice: (msg) => notices.push(msg),
          onAudioChunk: (pcm, sr) => {
            if (phase === "turn1") {
              turn1Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn1Chunks.length >= 4) {
                resolveTurn1?.();
                resolveTurn1 = null;
              }
            } else if (phase === "turn2") {
              turn2Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn2Chunks.length >= 2) {
                resolveTurn2?.();
                resolveTurn2 = null;
              }
            }
          },
          onInterrupted: (info) => {
            if (phase === "barge") {
              bargeAck = info;
              resolveBarge?.();
              resolveBarge = null;
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: `ws://127.0.0.1:${port}`,
          wireSampleRate: 16_000,
          allowFallback: true,
          mintSecret: async () => ({ ok: false, error: "unused" }),
          createXaiSession: (handlers) => {
            const fake = makeFakeXai(handlers);
            const origStart = fake.start.bind(fake);
            fake.start = async () => {
              xaiStarts += 1;
              return origStart();
            };
            return fake;
          },
          pipecatDeps: {
            skipMic: true,
            socketFactory: makeJitterSocketFactory(() => {
              if (!first1013) {
                first1013 = true;
                resolveFirst1013?.();
              }
            }),
          },
        },
      );

      // Before start: inactive sendText / sendBargeIn return false / null cleanly
      assert.equal(ctrl.sendText("inactive turn"), false);
      assert.equal(ctrl.sendBargeIn("bi-inactive-495"), null);

      const first1013P = new Promise<void>((r) => {
        resolveFirst1013 = r;
      });
      const mutedReadyP = new Promise<void>((r) => {
        resolveMutedReady = r;
      });

      await ctrl.pressMic();
      await first1013P;
      await new Promise((r) => setTimeout(r, 65));

      // Mid-1013 backoff: sendText and sendBargeIn fail safely without corrupting phase or triggering errors/fallback
      assert.equal(latestState?.phase, "connecting");
      assert.equal(ctrl.sendText("blocked during 1013"), false);
      assert.equal(ctrl.sendBargeIn("bi-blocked-495"), null);
      assert.equal(latestState?.phase, "connecting");

      // pressMic() during connecting toggles mute cleanly instead of re-entering start()
      await ctrl.pressMic();
      assert.equal(latestState?.phase, "connecting");
      assert.equal(latestState?.muted, true);

      // Release blocker so retry opens directly into "muted"
      const blockerClosed = new Promise<void>((r) =>
        blockerWs!.addEventListener("close", () => r(), { once: true }),
      );
      blockerWs.close(1000, "release-slot-495");
      await blockerClosed;
      blockerWs = null;

      await mutedReadyP;
      assert.equal(latestState?.phase, "muted");
      assert.equal(latestState?.muted, true);
      assert.equal(ctrl.transport, "pipecat");
      assert.equal(xaiStarts, 0);
      assert.deepEqual(errors, []);
      assert.deepEqual(notices, []);

      // pressMic() unmutes cleanly to listening, then verify live 16 kHz Piper TTS + barge-in (< 500 ms) + Turn-2 recovery
      await ctrl.pressMic();
      assert.equal(latestState?.phase, "listening");
      assert.equal(latestState?.muted, false);

      const turn1P = new Promise<void>((r) => {
        resolveTurn1 = r;
      });
      phase = "turn1";
      assert.equal(ctrl.sendText("Count slowly from one to fifteen in full English words."), true);
      await turn1P;
      assert.ok(turn1Chunks.length >= 4 && turn1Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280));

      const bargeP = new Promise<void>((r) => {
        resolveBarge = r;
      });
      phase = "barge";
      assert.equal(ctrl.sendBargeIn("bi-mid-backoff-495"), "bi-mid-backoff-495");
      await bargeP;
      assert.ok(
        bargeAck && bargeAck.ackMs !== null && bargeAck.ackMs < 500,
        `expected barge-in ack < 500 ms, got ${JSON.stringify(bargeAck)}`,
      );

      const turn2P = new Promise<void>((r) => {
        resolveTurn2 = r;
      });
      phase = "turn2";
      assert.equal(ctrl.sendText("Say ok."), true);
      await turn2P;
      assert.ok(turn2Chunks.length >= 2 && turn2Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280));
      ctrl.end();
    } finally {
      if (blockerWs && blockerWs.readyState !== WebSocket.CLOSED) {
        try {
          blockerWs.close();
        } catch {
          /* ignore */
        }
      }
      for (const id of allTimers) clearTimeout(id);
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });

  it(
    "hardens setPipecatWsUrl() mid-1013 backoff and attachImageContext() across inactive, connecting, listening & barge-in over 4G jitter (cycle 496)",
    { skip: !hasLocalPython, timeout: 45_000 },
    async () => {
    const port = await new Promise<number>((resolve, reject) => {
      const srv = net.createServer();
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        srv.close(() => resolve(typeof addr === "object" && addr ? addr.port : 0));
      });
    });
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

    let seed = 496_1013;
    const nextJitterMs = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 25 + (seed % 31);
    };
    const allTimers = new Set<ReturnType<typeof setTimeout>>();
    const schedule = (fn: () => void, ms: number) => {
      const id = setTimeout(() => {
        allTimers.delete(id);
        fn();
      }, ms);
      allTimers.add(id);
    };

    let blockerWs: WebSocket | null = null;
    try {
      assert.equal(await waitForPort(port, 20_000), true, "ws_server.py did not open TCP port");

      const openedUrls: string[] = [];
      let resolveFirst1013: (() => void) | null = null;
      const first1013P = new Promise<void>((r) => {
        resolveFirst1013 = r;
      });
      let saw1013 = false;

      const socketFactory = (url: string): PipecatSocketLike => {
        openedUrls.push(url);
        const real = new WebSocket(url);
        real.binaryType = "arraybuffer";
        const listeners = new Map<string, Set<(ev: unknown) => void>>();
        const emit = (type: string, ev: unknown) => {
          const set = listeners.get(type);
          if (!set) return;
          for (const fn of [...set]) fn(ev);
        };
        let sendChainAt = Date.now();
        let recvChainAt = Date.now();
        const scheduleFifo = (fn: () => void, dir: "send" | "recv") => {
          const now = Date.now();
          const prev = dir === "send" ? sendChainAt : recvChainAt;
          const target = Math.max(now + nextJitterMs(), prev);
          if (dir === "send") sendChainAt = target;
          else recvChainAt = target;
          schedule(fn, Math.max(0, target - now));
        };
        real.addEventListener("open", (ev) => scheduleFifo(() => emit("open", ev), "recv"));
        real.addEventListener("message", (ev) => scheduleFifo(() => emit("message", ev), "recv"));
        real.addEventListener("error", (ev) => scheduleFifo(() => emit("error", ev), "recv"));
        real.addEventListener("close", (ev) => {
          scheduleFifo(() => {
            emit("close", { code: ev.code, reason: ev.reason });
            if (ev.code === 1013 && !saw1013) {
              saw1013 = true;
              resolveFirst1013?.();
              resolveFirst1013 = null;
            }
          }, "recv");
        });
        return {
          get readyState() {
            return real.readyState;
          },
          get binaryType() {
            return real.binaryType;
          },
          set binaryType(v: string) {
            real.binaryType = v as BinaryType;
          },
          send(data: string | ArrayBuffer | Uint8Array) {
            scheduleFifo(() => {
              if (real.readyState === WebSocket.OPEN) {
                real.send(data);
              }
            }, "send");
          },
          close(code?: number, reason?: string) {
            real.close(code, reason);
          },
          addEventListener(type: string, listener: (ev: unknown) => void) {
            let set = listeners.get(type);
            if (!set) {
              set = new Set();
              listeners.set(type, set);
            }
            set.add(listener);
          },
        } as unknown as PipecatSocketLike;
      };

      const openBlocker = async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`);
        await new Promise<void>((resolve, reject) => {
          ws.addEventListener("open", () => resolve(), { once: true });
          ws.addEventListener("error", () => reject(new Error("blocker open failed")), { once: true });
        });
        await new Promise<void>((resolve) => {
          ws.addEventListener("message", () => resolve(), { once: true });
        });
        return ws;
      };

      blockerWs = await openBlocker();
      const busyUrl = `ws://127.0.0.1:${port}/ws?target=busy`;
      const freshUrl = `ws://127.0.0.1:${port}/ws?target=fresh`;

      let phase: "init" | "turn1" | "barge" | "turn2" = "init";
      let latestState: { phase: string; muted: boolean; active: boolean } | null = null;
      let negotiatedRate: number | null = null;
      let resolveNegotiated: (() => void) | null = null;
      let resolveTurn1: (() => void) | null = null;
      let resolveBarge: (() => void) | null = null;
      let resolveTurn2: (() => void) | null = null;
      let xaiStarts = 0;
      const errors: string[] = [];
      const notices: string[] = [];
      const turn1Chunks: { bytes: number; rate: number }[] = [];
      const turn2Chunks: { bytes: number; rate: number }[] = [];
      let bargeAck: { id: string | null; ackMs: number | null } | null = null;

      const ctrl = new VoiceTransportController(
        {
          onState: (s) => {
            latestState = { phase: s.phase, muted: s.muted, active: s.active };
          },
          onError: (msg) => errors.push(msg),
          onNotice: (msg) => notices.push(msg),
          onWireConfig: (sr) => {
            negotiatedRate = sr;
            resolveNegotiated?.();
            resolveNegotiated = null;
          },
          onAudioChunk: (pcm, sr) => {
            if (phase === "turn1") {
              turn1Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn1Chunks.length >= 4) {
                resolveTurn1?.();
                resolveTurn1 = null;
              }
            } else if (phase === "turn2") {
              turn2Chunks.push({ bytes: pcm.byteLength, rate: sr });
              if (turn2Chunks.length >= 2) {
                resolveTurn2?.();
                resolveTurn2 = null;
              }
            }
          },
          onInterrupted: (info) => {
            if (phase === "barge" && info.id === "bi-wsurl-496") {
              bargeAck = { id: info.id, ackMs: info.ackMs };
              resolveBarge?.();
              resolveBarge = null;
            }
          },
        },
        {
          pipelineMode: "pipecat",
          pipecatWsUrl: busyUrl,
          wireSampleRate: 16_000,
          allowFallback: true,
          mintSecret: async () => ({ ok: true, value: "unused", expiresAt: 0 }),
          pipecatDeps: {
            skipMic: true,
            socketFactory,
          },
          createXaiSession: (h) => {
            const fake = makeFakeXai(h);
            return {
              ...fake,
              async start() {
                xaiStarts += 1;
                await fake.start();
              },
            };
          },
        },
      );

      // 1. Inactive attachImageContext() must report captionSent: false without throwing
      const inactiveAttach = ctrl.attachImageContext("img0", "before start");
      assert.equal(inactiveAttach.native, false);
      assert.equal(inactiveAttach.captionSent, false);

      // 2. Start against busyUrl -> hits real server 1013 and enters backoff ("connecting")
      await ctrl.start();
      await first1013P;
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(latestState?.phase, "connecting");

      // 3. Mid-1013-backoff attachImageContext() must report captionSent: false and preserve "connecting"
      const midBackoffAttach = ctrl.attachImageContext("img1", "mid-1013 photo");
      assert.equal(midBackoffAttach.native, false);
      assert.equal(midBackoffAttach.captionSent, false);
      assert.equal(latestState?.phase, "connecting");

      // 4. Release blocker and immediately switch URL mid-1013 backoff via setPipecatWsUrl()
      blockerWs.close();
      blockerWs = null;
      const busyCountAtSwitch = openedUrls.filter((u) => u === busyUrl).length;

      const negotiatedP = new Promise<void>((r) => {
        resolveNegotiated = r;
      });
      const updatedUrl = await ctrl.setPipecatWsUrl(freshUrl);
      assert.equal(updatedUrl, freshUrl);
      await negotiatedP;

      // Wait past 2x TRY_AGAIN_RETRY_DELAY_MS (120 ms) to prove old busyUrl retry timer was cancelled cleanly
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(
        openedUrls.filter((u) => u === busyUrl).length,
        busyCountAtSwitch,
        "old 1013 retry timer must not reopen busyUrl after setPipecatWsUrl()",
      );
      assert.equal(openedUrls.filter((u) => u === freshUrl).length, 1);
      assert.equal(negotiatedRate, 16_000);
      assert.equal(latestState?.phase, "listening");
      assert.equal(xaiStarts, 0);
      assert.deepEqual(errors, []);
      assert.equal(notices.length, 0);

      // 5. attachImageContext() while listening delivers caption and triggers live 16 kHz Piper TTS
      const turn1P = new Promise<void>((r) => {
        resolveTurn1 = r;
      });
      phase = "turn1";
      const liveAttach = ctrl.attachImageContext("img2", "Count slowly from one to twelve in full words.");
      assert.equal(liveAttach.native, false);
      assert.equal(liveAttach.captionSent, true);
      await turn1P;
      assert.ok(turn1Chunks.length >= 4 && turn1Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280));

      // 6. Mid-TTS barge-in (< 500 ms) and Turn-2 recovery
      const bargeP = new Promise<void>((r) => {
        resolveBarge = r;
      });
      phase = "barge";
      assert.equal(ctrl.sendBargeIn("bi-wsurl-496"), "bi-wsurl-496");
      await bargeP;
      assert.ok(
        bargeAck && bargeAck.ackMs !== null && bargeAck.ackMs < 500,
        `expected barge-in ack < 500 ms, got ${JSON.stringify(bargeAck)}`,
      );

      const turn2P = new Promise<void>((r) => {
        resolveTurn2 = r;
      });
      phase = "turn2";
      assert.equal(ctrl.sendText("Say ok."), true);
      await turn2P;
      assert.ok(turn2Chunks.length >= 2 && turn2Chunks.every((c) => c.rate === 16_000 && c.bytes === 1280));

      ctrl.end();
      const postEndAttach = ctrl.attachImageContext("img3", "after end");
      assert.equal(postEndAttach.native, false);
      assert.equal(postEndAttach.captionSent, false);
    } finally {
      if (blockerWs && blockerWs.readyState !== WebSocket.CLOSED) {
        try {
          blockerWs.close();
        } catch {
          /* ignore */
        }
      }
      for (const id of allTimers) clearTimeout(id);
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
  });
});

describe("VoiceTransportController wireSampleRate storage & runtime switching", () => {
  it("persists and validates 16000 Hz and 8000 Hz wire sample rates with safe fallback", () => {
    const storage = makeMemoryStorage();
    assert.equal(readStoredPipecatWireSampleRate(storage), 16_000);
    assert.equal(writeStoredPipecatWireSampleRate(8_000, storage), 8_000);
    assert.equal(storage.getItem(PIPECAT_WIRE_SAMPLE_RATE_STORAGE_KEY), "8000");
    assert.equal(readStoredPipecatWireSampleRate(storage), 8_000);

    // Invalid value falls back to 16000 Hz
    storage.setItem(PIPECAT_WIRE_SAMPLE_RATE_STORAGE_KEY, "44100");
    assert.equal(readStoredPipecatWireSampleRate(storage), 16_000);
    assert.equal(writeStoredPipecatWireSampleRate(22_050, storage), 16_000);
    assert.equal(isValidPipecatWireSampleRate(16_000), true);
    assert.equal(isValidPipecatWireSampleRate(8_000), true);
    assert.equal(isValidPipecatWireSampleRate(24_000), false);
  });

  it("updates wireSampleRate on VoiceTransportController and reconnects active Pipecat session", async () => {
    const createdRates: (number | undefined)[] = [];
    const fakes: ReturnType<typeof makeFakePipecat>[] = [];
    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        wireSampleRate: 16_000,
        mintSecret: async () => ({ ok: false, error: "unused" }),
        createPipecatSession: (handlers, deps) => {
          createdRates.push(deps.wireSampleRate);
          const f = makeFakePipecat(handlers, { startOk: true });
          fakes.push(f);
          return f;
        },
      },
    );

    assert.equal(ctrl.wireSampleRate, 16_000);
    await ctrl.start();
    assert.equal(createdRates.length, 1);
    assert.equal(createdRates[0], 16_000);
    assert.equal(ctrl.isActive, true);

    // No-op when rate is unchanged
    assert.equal(await ctrl.setWireSampleRate(16_000), 16_000);
    assert.equal(createdRates.length, 1);

    // Switching to 8000 Hz stops old session and reconnects with 8000 Hz
    assert.equal(await ctrl.setWireSampleRate(8_000), 8_000);
    assert.equal(ctrl.wireSampleRate, 8_000);
    assert.equal(fakes[0]!.calls.includes("stop"), true);
    assert.equal(createdRates.length, 2);
    assert.equal(createdRates[1], 8_000);
    assert.equal(ctrl.isActive, true);

    ctrl.end();
  });

  it("renegotiates wireSampleRate in-place without dropping active Pipecat session when supported", async () => {
    const createdRates: (number | undefined)[] = [];
    const inPlaceCalls: number[] = [];
    const negotiatedHistory: (number | null)[] = [];
    let activeHandlers: Parameters<NonNullable<ConstructorParameters<typeof VoiceTransportController>[1]["createPipecatSession"]>>[0] | null = null;
    const fakes: ReturnType<typeof makeFakePipecat>[] = [];

    const ctrl = new VoiceTransportController(
      {
        onNegotiatedWireSampleRateChange: (sr) => negotiatedHistory.push(sr),
      },
      {
        pipelineMode: "pipecat",
        wireSampleRate: 16_000,
        mintSecret: async () => ({ ok: false, error: "unused" }),
        createPipecatSession: (handlers, deps) => {
          createdRates.push(deps.wireSampleRate);
          activeHandlers = handlers;
          const f = makeFakePipecat(handlers, { startOk: true });
          fakes.push(f);
          return Object.assign(f, {
            setWireSampleRate(sr: number) {
              inPlaceCalls.push(sr);
              return true;
            },
          });
        },
      },
    );

    await ctrl.start();
    activeHandlers!.onWireConfig?.(16_000);
    assert.equal(ctrl.negotiatedWireSampleRate, 16_000);

    // Switch to 8 kHz in-place: no stop(), no second session created
    assert.equal(await ctrl.setWireSampleRate(8_000), 8_000);
    assert.equal(createdRates.length, 1);
    assert.equal(fakes[0]!.calls.includes("stop"), false);
    assert.deepEqual(inPlaceCalls, [8_000]);
    assert.equal(ctrl.negotiatedWireSampleRate, null);


    activeHandlers!.onWireConfig?.(8_000);
    assert.equal(ctrl.negotiatedWireSampleRate, 8_000);
    assert.deepEqual(negotiatedHistory, [16_000, null, 8_000]);

    ctrl.end();
  });

  it("ignores mismatched onWireConfig and stale onPipelineMode callbacks in VoiceTransportController", async () => {
    let activeHandlers: PipecatSessionHandlers | null = null;
    const surfacedWireConfigs: number[] = [];
    const negotiatedHistory: Array<number | null> = [];
    const modeHistory: PipelineMode[] = [];

    const ctrl = new VoiceTransportController(
      {
        onWireConfig: (sr) => surfacedWireConfigs.push(sr),
        onNegotiatedWireSampleRateChange: (sr) => negotiatedHistory.push(sr),
        onResolutionChange: (res) => modeHistory.push(res.activeMode),
      },
      {
        pipelineMode: "pipecat",
        wireSampleRate: 16_000,
        mintSecret: async () => ({ ok: false, error: "unused" }),
        createPipecatSession: (handlers) => {
          activeHandlers = handlers;
          return makeFakePipecat(handlers, { startOk: true });
        },
      },
    );

    await ctrl.start();

    // Matching initial 16 kHz wire.config is accepted; mismatched 8 kHz is ignored
    activeHandlers!.onWireConfig?.(16_000);
    assert.equal(ctrl.negotiatedWireSampleRate, 16_000);
    activeHandlers!.onWireConfig?.(8_000);
    assert.equal(ctrl.negotiatedWireSampleRate, 16_000);
    assert.deepEqual(surfacedWireConfigs, [16_000]);
    assert.deepEqual(negotiatedHistory, [16_000]);

    // Stale onPipelineMode("whisper_loop") while requestedMode is "pipecat" must be ignored
    const modesBeforeStale = modeHistory.length;
    activeHandlers!.onPipelineMode?.("whisper_loop");
    assert.equal(ctrl.mode, "pipecat");
    assert.equal(ctrl.resolution.activeMode, "pipecat");
    assert.equal(modeHistory.length, modesBeforeStale);

    // Switching to whisper_loop accepts matching whisper_loop ack and ignores stale pipecat ack
    await ctrl.setPipelineMode("whisper_loop");
    assert.equal(ctrl.mode, "whisper_loop");
    const modesAfterSwitch = modeHistory.length;
    activeHandlers!.onPipelineMode?.("pipecat");
    assert.equal(ctrl.mode, "whisper_loop");
    assert.equal(modeHistory.length, modesAfterSwitch);
    activeHandlers!.onPipelineMode?.("whisper_loop");
    assert.equal(ctrl.mode, "whisper_loop");

    ctrl.end();
  });

  it("resets pipecatMuted on unexpected WS drop and setPipecatWsUrl() reconnect so first toggleMute() mutes immediately", async () => {
    const sessions: Array<{ calls: string[]; handlers: PipecatSessionHandlers; fake: ReturnType<typeof makeFakePipecat> }> = [];
    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        pipecatWsUrl: "ws://127.0.0.1:8765/ws",
        mintSecret: async () => ({ ok: false, error: "unused" }),
        createPipecatSession: (handlers) => {
          const fake = makeFakePipecat(handlers, { startOk: true });
          sessions.push({ calls: fake.calls, handlers, fake });
          return fake;
        },
      },
    );

    await ctrl.start();
    ctrl.toggleMute();
    assert.deepEqual(sessions[0]!.calls.filter((c) => c.startsWith("setMuted:")), ["setMuted:true"]);

    // Simulate unexpected WS drop via onState({ active: false })
    sessions[0]!.handlers.onState?.({
      phase: "off",
      uiAttr: "off",
      label: "Off",
      level: 0,
      muted: false,
      error: null,
      active: false,
      modeBadge: "Pipecat",
    });

    // Reconnect and verify first toggleMute() sends setMuted:true (not false)
    await ctrl.start();
    ctrl.toggleMute();
    assert.deepEqual(sessions[0]!.calls.filter((c) => c.startsWith("setMuted:")), [
      "setMuted:true",
      "setMuted:true",
    ]);

    // Switch URL while muted -> creates fresh session[1]; first toggleMute() must send setMuted:true
    await ctrl.setPipecatWsUrl("ws://127.0.0.1:8766/ws");
    assert.equal(sessions.length, 2);
    ctrl.toggleMute();
    assert.deepEqual(sessions[1]!.calls.filter((c) => c.startsWith("setMuted:")), ["setMuted:true"]);

    ctrl.end();
  });

  it("falls back to xai_realtime when a 1013 retry fails to connect and avoids duplicate pipeline.mode on mid-handshake switch", async () => {
    // A. Mid-handshake setPipelineMode("whisper_loop") must not double-send pipeline.mode after pipecat.start() resolves
    let resolveStart: ((ok: boolean) => void) | null = null;
    const modeCalls: string[] = [];
    let pipecatHandlers: PipecatSessionHandlers | null = null;
    let xaiStarts = 0;
    const notices: string[] = [];

    const ctrl = new VoiceTransportController(
      {
        onNotice: (msg) => notices.push(msg),
      },
      {
        pipelineMode: "pipecat",
        allowFallback: true,
        mintSecret: async () => ({ ok: false, error: "unused" }),
        createXaiSession: (handlers) => {
          const fake = makeFakeXai(handlers);
          const origStart = fake.start.bind(fake);
          fake.start = async () => {
            xaiStarts += 1;
            return origStart();
          };
          return fake;
        },
        createPipecatSession: (handlers) => {
          pipecatHandlers = handlers;
          let active = false;
          return {
            get isActive() {
              return active;
            },
            get mode() {
              return "pipecat" as PipelineMode;
            },
            async start() {
              active = true;
              return await new Promise<boolean>((r) => {
                resolveStart = r;
              });
            },
            stop() {
              active = false;
            },
            setMuted() {},
            sendText() {
              return true;
            },
            setPipelineMode(m: PipelineMode) {
              modeCalls.push(m);
              return true;
            },
            sendBargeIn() {
              return null;
            },
          };
        },
      },
    );

    const startP = ctrl.start();
    await ctrl.setPipelineMode("whisper_loop");
    resolveStart!(true);
    await startP;
    assert.deepEqual(modeCalls, ["whisper_loop"], "expected exactly one pipeline.mode call (no duplicate after start resolves)");

    // B. 1013 retry failure emitting onTryAgainExhausted triggers automatic fallback to xai_realtime
    pipecatHandlers!.onTryAgainExhausted?.("Pipecat WebSocket closed before open (ws://127.0.0.1:8765)");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(ctrl.transport, "xai_realtime");
    assert.equal(ctrl.mode, "xai_realtime");
    assert.equal(xaiStarts, 1);
    assert.equal(notices.length, 1);
    assert.match(notices[0]!, /falling back to xAI Realtime/i);

    ctrl.end();
  });

  it("ignores toggleMute()/setMuted() while inactive, forwards setMuted() across transports, and clears pipecatMuted on 1013 fallback", async () => {
    let pipecatCreated = 0;
    let xaiCreated = 0;
    const pipecatMuteCalls: boolean[] = [];
    const xaiMuteCalls: boolean[] = [];
    let pipecatHandlers: PipecatSessionHandlers | null = null;

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        allowFallback: true,
        mintSecret: async () => ({ ok: false, error: "unused" }),
        createPipecatSession: (handlers) => {
          pipecatCreated += 1;
          pipecatHandlers = handlers;
          let active = false;
          return {
            get isActive() {
              return active;
            },
            get mode() {
              return "pipecat" as PipelineMode;
            },
            get currentPhase() {
              return active ? "listening" : "off";
            },
            async start() {
              active = true;
              return true;
            },
            stop() {
              active = false;
            },
            setMuted(next: boolean) {
              pipecatMuteCalls.push(next);
            },
            sendText() {
              return true;
            },
            setPipelineMode() {
              return true;
            },
            sendBargeIn() {
              return null;
            },
          };
        },
        createXaiSession: (handlers) => {
          xaiCreated += 1;
          const fake = makeFakeXai(handlers);
          return Object.assign(fake, {
            setMuted(next: boolean) {
              xaiMuteCalls.push(next);
            },
          });
        },
      },
    );

    // Calling toggleMute/setMuted while inactive must be a no-op and must not instantiate sessions
    ctrl.toggleMute();
    ctrl.setMuted(true);
    assert.equal(pipecatCreated, 0);
    assert.equal(xaiCreated, 0);

    // Start Pipecat and verify setMuted + toggleMute
    await ctrl.start();
    ctrl.setMuted(true);
    ctrl.toggleMute();
    ctrl.toggleMute();
    assert.deepEqual(pipecatMuteCalls, [true, false, true]);

    // Exhaust 1013 -> falls back to xai_realtime, clearing pipecatMuted and routing setMuted to xaiSession
    pipecatHandlers!.onTryAgainExhausted?.("busy");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(ctrl.transport, "xai_realtime");
    ctrl.setMuted(true);
    ctrl.setMuted(false);
    assert.deepEqual(xaiMuteCalls, [true, false]);

    ctrl.end();
  });

  it("guards sendText()/sendBargeIn() when inactive and toggles mute on pressMic() during connecting without re-entering start()", async () => {
    let pipecatStarts = 0;
    const pipecatMuteCalls: boolean[] = [];
    let sendTextCalls = 0;
    let sendBargeInCalls = 0;
    let resolveStart: ((ok: boolean) => void) | null = null;
    let active = false;
    let phase: "off" | "connecting" | "listening" = "off";

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        allowFallback: false,
        mintSecret: async () => ({ ok: false, error: "unused" }),
        createPipecatSession: () => ({
          get isActive() {
            return active;
          },
          get mode() {
            return "pipecat" as PipelineMode;
          },
          get currentPhase() {
            return phase;
          },
          start() {
            pipecatStarts += 1;
            active = true;
            phase = "connecting";
            return new Promise<boolean>((resolve) => {
              resolveStart = (ok: boolean) => {
                phase = ok ? "listening" : "off";
                active = ok;
                resolve(ok);
              };
            });
          },
          stop() {
            active = false;
            phase = "off";
          },
          setMuted(next: boolean) {
            pipecatMuteCalls.push(next);
          },
          sendText() {
            sendTextCalls += 1;
            return phase === "listening";
          },
          setPipelineMode() {
            return true;
          },
          sendBargeIn() {
            sendBargeInCalls += 1;
            return phase === "listening" ? "bi-ok" : null;
          },
        }),
      },
    );

    // Inactive: sendText and sendBargeIn return false / null without calling underlying session
    assert.equal(ctrl.sendText("inactive"), false);
    assert.equal(ctrl.sendBargeIn("bi-off"), null);
    assert.equal(sendTextCalls, 0);
    assert.equal(sendBargeInCalls, 0);

    // First pressMic() starts session (stays in "connecting")
    const firstPressP = ctrl.pressMic();
    assert.equal(pipecatStarts, 1);
    assert.equal(ctrl.isActive, true);

    // Second pressMic() while connecting toggles mute instead of re-entering start()
    await ctrl.pressMic();
    assert.equal(pipecatStarts, 1);
    assert.deepEqual(pipecatMuteCalls, [true]);

    // While connecting, sendText/sendBargeIn return false/null
    assert.equal(ctrl.sendText("connecting"), false);
    assert.equal(ctrl.sendBargeIn("bi-connecting"), null);

    resolveStart!(true);
    await firstPressP;
    assert.equal(ctrl.sendText("listening"), true);
    assert.equal(ctrl.sendBargeIn("bi-listening"), "bi-ok");

    ctrl.end();
    // After end(): inactive guard blocks sendText/sendBargeIn without touching stopped session
    const textBefore = sendTextCalls;
    const bargeBefore = sendBargeInCalls;
    assert.equal(ctrl.sendText("after end"), false);
    assert.equal(ctrl.sendBargeIn("bi-end"), null);
    assert.equal(sendTextCalls, textBefore);
    assert.equal(sendBargeInCalls, bargeBefore);
  });

  it("hardens attachImageContext() across inactive/connecting/listening & guards stale xai.start() cancellation (cycle 496)", async () => {
    let pipecatPhase: "off" | "connecting" | "listening" = "off";
    let pipecatActive = false;
    let resolvePipecatStart: ((ok: boolean) => void) | null = null;
    const pipecatTexts: string[] = [];

    let xaiActive = false;
    let xaiAttachCalls = 0;
    let xaiEndCalls = 0;
    let resolveXaiStart: (() => void) | null = null;

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        allowFallback: false,
        mintSecret: async () => ({ ok: true, value: "tok", expiresAt: 0 }),
        createPipecatSession: () => ({
          get isActive() {
            return pipecatActive;
          },
          get mode() {
            return "pipecat" as PipelineMode;
          },
          get currentPhase() {
            return pipecatPhase;
          },
          start() {
            pipecatActive = true;
            pipecatPhase = "connecting";
            return new Promise<boolean>((resolve) => {
              resolvePipecatStart = (ok: boolean) => {
                pipecatActive = ok;
                pipecatPhase = ok ? "listening" : "off";
                resolve(ok);
              };
            });
          },
          stop() {
            pipecatActive = false;
            pipecatPhase = "off";
          },
          setMuted() {},
          sendText(text: string) {
            if (pipecatPhase !== "listening") return false;
            pipecatTexts.push(text);
            return true;
          },
          setPipelineMode() {
            return true;
          },
          sendBargeIn() {
            return null;
          },
        }),
        createXaiSession: () => ({
          get isActive() {
            return xaiActive;
          },
          get lastTranscript() {
            return "";
          },
          async pressMic() {},
          start() {
            return new Promise<void>((resolve) => {
              resolveXaiStart = () => {
                xaiActive = true;
                resolve();
              };
            });
          },
          end() {
            xaiEndCalls += 1;
            xaiActive = false;
          },
          toggleMute() {},
          sendText() {
            return xaiActive;
          },
          attachImageContext() {
            xaiAttachCalls += 1;
            return { native: false, note: "xai fallback" };
          },
        }),
      },
    );

    // 1. Inactive before start()
    const beforeStart = ctrl.attachImageContext("abc", "Whiteboard");
    assert.equal(beforeStart.native, false);
    assert.equal(beforeStart.captionSent, false);
    assert.deepEqual(pipecatTexts, []);

    // 2. Mid-handshake connecting -> captionSent: false
    const startP = ctrl.start();
    const whileConnecting = ctrl.attachImageContext("abc", "Diagram");
    assert.equal(whileConnecting.native, false);
    assert.equal(whileConnecting.captionSent, false);
    assert.deepEqual(pipecatTexts, []);

    // 3. Listening -> captionSent: true (and no-caption -> captionSent: false)
    resolvePipecatStart!(true);
    await startP;
    const whileListening = ctrl.attachImageContext("abc", "Whiteboard");
    assert.equal(whileListening.native, false);
    assert.equal(whileListening.captionSent, true);
    assert.deepEqual(pipecatTexts, ["(Attached image) Whiteboard"]);

    const noCaption = ctrl.attachImageContext("abc", "   ");
    assert.equal(noCaption.native, false);
    assert.equal(noCaption.captionSent, false);

    // 4. Switch to xai_realtime, cancel mid-xai.start() via end(), verify stale xai session is ended immediately
    const switchP = ctrl.setPipelineMode("xai_realtime");
    ctrl.end();
    const xaiEndsBeforeResolve = xaiEndCalls;
    resolveXaiStart!();
    await switchP;
    assert.equal(xaiActive, false);
    assert.equal(xaiEndCalls, xaiEndsBeforeResolve + 1);

    // 5. Inactive attachImageContext() on xai_realtime after end() must NOT call xaiSession.attachImageContext()
    const afterEndXai = ctrl.attachImageContext("def", "Chart");
    assert.equal(afterEndXai.native, false);
    assert.equal(afterEndXai.captionSent, false);
    assert.equal(xaiAttachCalls, 0);
  });

  it("createSessionConfigCoordinator serializes overlapping config writes (latest-wins) and blocks post-unmount calls", async () => {
    const coord = createSessionConfigCoordinator();

    // 1. Overlapping setPipelineMode: A -> B -> C while A is in flight coalesces B and runs A then C sequentially
    let modeInflight = 0;
    let maxModeConcurrency = 0;
    const modeApplied: PipelineMode[] = [];
    let releaseA: (() => void) | null = null;
    const makeRes = (mode: PipelineMode): VoiceTransportResolution => ({
      requestedMode: mode,
      activeMode: mode,
      transport: transportForPipelineMode(mode),
      fallbackReason: null,
    });
    const fallbackRes = makeRes("pipecat");

    const pA = coord.pipelineMode.run(
      "pipecat",
      async (m) => {
        modeInflight += 1;
        maxModeConcurrency = Math.max(maxModeConcurrency, modeInflight);
        modeApplied.push(m);
        await new Promise<void>((r) => { releaseA = r; });
        modeInflight -= 1;
        return makeRes(m);
      },
      () => fallbackRes,
    );
    const pB = coord.pipelineMode.run(
      "whisper_loop",
      async (m) => {
        modeInflight += 1;
        maxModeConcurrency = Math.max(maxModeConcurrency, modeInflight);
        modeApplied.push(m);
        modeInflight -= 1;
        return makeRes(m);
      },
      () => fallbackRes,
    );
    const pC = coord.pipelineMode.run(
      "xai_realtime",
      async (m) => {
        modeInflight += 1;
        maxModeConcurrency = Math.max(maxModeConcurrency, modeInflight);
        modeApplied.push(m);
        modeInflight -= 1;
        return makeRes(m);
      },
      () => fallbackRes,
    );

    releaseA!();
    const [rA, rB, rC] = await Promise.all([pA, pB, pC]);
    assert.equal(maxModeConcurrency, 1);
    assert.deepEqual(modeApplied, ["pipecat", "xai_realtime"]);
    assert.equal(rA.activeMode, "pipecat");
    assert.equal(rB.activeMode, "xai_realtime");
    assert.equal(rC.activeMode, "xai_realtime");

    // 2. Overlapping setPipecatWsUrl + dispose mid-flight drops queued URL cleanly without running it
    const urlsApplied: string[] = [];
    let releaseUrl1: (() => void) | null = null;
    const u1 = coord.pipecatWsUrl.run(
      "ws://127.0.0.1:8765/ws",
      async (u) => {
        urlsApplied.push(u);
        await new Promise<void>((r) => { releaseUrl1 = r; });
        return u;
      },
      () => "ws://fallback/ws",
    );
    const u2 = coord.pipecatWsUrl.run(
      "ws://127.0.0.1:9999/ws",
      async (u) => {
        urlsApplied.push(u);
        return u;
      },
      () => "ws://fallback/ws",
    );

    // Unmount while u1 is in flight and u2 is queued
    coord.dispose();
    assert.equal(coord.isDisposed(), true);
    assert.equal(await u2, "ws://fallback/ws");
    releaseUrl1!();
    assert.equal(await u1, "ws://127.0.0.1:8765/ws");
    assert.deepEqual(urlsApplied, ["ws://127.0.0.1:8765/ws"]);

    // 3. Post-unmount calls on all three lanes never invoke apply (no orphan session creation)
    let postUnmountCalls = 0;
    const afterMode = await coord.pipelineMode.run(
      "whisper_loop",
      async () => {
        postUnmountCalls += 1;
        return makeRes("whisper_loop");
      },
      () => fallbackRes,
    );
    const afterRate = await coord.wireSampleRate.run(
      8000,
      async () => {
        postUnmountCalls += 1;
        return 8000;
      },
      () => 16000,
    );
    assert.equal(postUnmountCalls, 0);
    assert.equal(afterMode.activeMode, "pipecat");
    assert.equal(afterRate, 16000);
  });
});

describe("VoiceTransportController hardening (cycle 508)", () => {
  it("survives localStorage SecurityError during construction and xAI getVoiceId", async () => {
    const originalDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError: localStorage disabled");
      },
    });
    try {
      let capturedVoiceId = "";
      const ctrl = new VoiceTransportController(
        {},
        {
          pipelineMode: "xai_realtime",
          mintSecret: async () => ({ secret: "s", expiresAt: Date.now() + 60_000 }),
          createXaiSession: (_h, d) => {
            capturedVoiceId = d.getVoiceId();
            return {
              speaker: d.speaker,
              isActive: false,
              lastTranscript: "",
              pressMic: async () => {},
              start: async () => {},
              end: () => {},
              toggleMute: () => {},
              sendText: () => true,
              attachImageContext: () => ({ native: false, note: "" }),
            };
          },
        },
      );
      await ctrl.start();
      assert.equal(typeof capturedVoiceId, "string");
      assert.ok(capturedVoiceId.length > 0);
      ctrl.end();
    } finally {
      if (originalDesc) {
        Object.defineProperty(globalThis, "localStorage", originalDesc);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }
  });

  it("uses owner-scoped occupancy so end() and inactive onState never clobber an external owner", async () => {
    setLiveVoiceOccupied(false);
    try {
      // External owner holds mic lock
      assert.equal(acquireLiveVoiceOccupancy("overlay-mic"), true);
      let pipecatHandlers: PipecatSessionHandlers | null = null;
      const ctrl = new VoiceTransportController(
        {},
        {
          pipelineMode: "pipecat",
          allowFallback: false,
          mintSecret: async () => ({ secret: "s", expiresAt: Date.now() + 60_000 }),
          createPipecatSession: (h) => {
            pipecatHandlers = h;
            return makeFakePipecat(h, { startOk: false, failMsg: "busy" });
          },
        },
      );
      await ctrl.start();
      // Even if pipecat emits an inactive state or ctrl.end() is called, overlay-mic stays owner
      pipecatHandlers!.onState?.({
        phase: "idle",
        active: false,
        muted: false,
        level: 0,
        error: null,
        modeBadge: "Pipecat",
      });
      ctrl.end();
      assert.equal(isLiveVoiceOccupied(), true);
      assert.equal(getLiveVoiceOccupancyOwner(), "overlay-mic");

      // Release external owner, then verify controller acquires & releases its own lock for injected session
      assert.equal(releaseLiveVoiceOccupancy("overlay-mic"), true);
      assert.equal(isLiveVoiceOccupied(), false);

      const ctrl2 = new VoiceTransportController(
        {},
        {
          pipelineMode: "pipecat",
          allowFallback: false,
          mintSecret: async () => ({ secret: "s", expiresAt: Date.now() + 60_000 }),
          createPipecatSession: (h) => makeFakePipecat(h, { startOk: true }),
        },
      );
      await ctrl2.start();
      assert.equal(isLiveVoiceOccupied(), true);
      assert.ok(getLiveVoiceOccupancyOwner()?.startsWith("voice-transport-"));
      ctrl2.end();
      assert.equal(isLiveVoiceOccupied(), false);
      assert.equal(getLiveVoiceOccupancyOwner(), null);
    } finally {
      setLiveVoiceOccupied(false);
    }
  });

  it("probePipecatWsHealth sanitizes NaN and +Infinity timeoutMs without immediate expiry", async () => {
    class DelayedOpenWs {
      private listeners = new Map<string, Array<(ev?: unknown) => void>>();
      constructor(_url: string) {
        setTimeout(() => {
          for (const cb of this.listeners.get("open") ?? []) cb();
        }, 25);
      }
      addEventListener(type: string, cb: (ev?: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(cb);
        this.listeners.set(type, list);
      }
      close() {}
    }

    const resInf = await probePipecatWsHealth("ws://127.0.0.1:8765/ws", {
      timeoutMs: Number.POSITIVE_INFINITY,
      WebSocketImpl: DelayedOpenWs as unknown as typeof WebSocket,
    });
    assert.equal(resInf.ok, true);

    const resNaN = await probePipecatWsHealth("ws://127.0.0.1:8765/ws", {
      timeoutMs: Number.NaN,
      WebSocketImpl: DelayedOpenWs as unknown as typeof WebSocket,
    });
    assert.equal(resNaN.ok, true);
  });

  it("stops late-resolving pipecat.start() after mid-flight end() and catches xai.start() rejection on fallback", async () => {
    let resolveStart: ((ok: boolean) => void) | null = null;
    let stopCount = 0;
    let pipecatHandlers: PipecatSessionHandlers | null = null;

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        allowFallback: false,
        mintSecret: async () => ({ secret: "s", expiresAt: Date.now() + 60_000 }),
        createPipecatSession: (h) => {
          pipecatHandlers = h;
          let active = false;
          return {
            get isActive() { return active; },
            get mode(): PipelineMode { return "pipecat"; },
            get currentPhase() { return active ? "listening" as const : "idle" as const; },
            async start() {
              const ok = await new Promise<boolean>((r) => { resolveStart = r; });
              active = ok;
              return ok;
            },
            stop() {
              stopCount += 1;
              active = false;
            },
            setMuted() {},
            sendText() { return true; },
            setPipelineMode() { return true; },
            sendBargeIn() { return null; },
          };
        },
      },
    );

    const startPromise = ctrl.start();
    // End while pipecat.start() is still pending
    ctrl.end();
    assert.equal(stopCount, 1);
    // Late connect succeeds on the same session instance: controller must stop it immediately
    resolveStart!(true);
    await startPromise;
    assert.equal(stopCount, 2);
    assert.equal(ctrl.isActive, false);
    assert.ok(pipecatHandlers !== null);

    // Fallback rejection on onTryAgainExhausted surfaces via onError instead of unhandled rejection
    const errors: string[] = [];
    let fallbackHandlers: PipecatSessionHandlers | null = null;
    const ctrl2 = new VoiceTransportController(
      { onError: (msg) => errors.push(msg) },
      {
        pipelineMode: "pipecat",
        allowFallback: true,
        mintSecret: async () => ({ secret: "s", expiresAt: Date.now() + 60_000 }),
        createPipecatSession: (h) => {
          fallbackHandlers = h;
          return makeFakePipecat(h, { startOk: true });
        },
        createXaiSession: (_h, d) => ({
          speaker: d.speaker,
          isActive: false,
          lastTranscript: "",
          pressMic: async () => {},
          start: async () => {
            throw new Error("xAI fallback mint failed");
          },
          end: () => {},
          toggleMute: () => {},
          sendText: () => false,
          attachImageContext: () => ({ native: false, note: "" }),
        }),
      },
    );
    await ctrl2.start();
    fallbackHandlers!.onTryAgainExhausted?.("server overloaded");
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(errors, ["xAI fallback mint failed"]);
    ctrl2.end();
  });

  it("rejects malformed, control/BiDi, and credentialed Pipecat WebSocket URLs in storage and controller", async () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    const badUrls = [
      "ws://",
      "ws://user:pass@127.0.0.1:8765",
      "wss://token@example.com/ws",
      "ws://127.0.0.1:8765\r\nX-Injected: 1",
      "ws://127.0.0.1:8765/\u202e",
      "http://127.0.0.1:8765",
    ];
    for (const bad of badUrls) {
      store.set(PIPECAT_WS_URL_STORAGE_KEY, bad);
      assert.equal(readStoredPipecatWsUrl(fakeStorage), DEFAULT_PIPECAT_WS_URL);
      assert.equal(writeStoredPipecatWsUrl(bad, fakeStorage), DEFAULT_PIPECAT_WS_URL);
    }

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        pipecatWsUrl: "ws://user:secret@127.0.0.1:8765",
        mintSecret: async () => ({ secret: "s", expiresAt: Date.now() + 60_000 }),
      },
    );
    assert.equal(ctrl.pipecatWsUrl, DEFAULT_PIPECAT_WS_URL);
    assert.equal(await ctrl.setPipecatWsUrl("ws://127.0.0.1:8765\n"), DEFAULT_PIPECAT_WS_URL);
    assert.equal(await ctrl.setPipecatWsUrl("wss://voice.example.com:8443/ws"), "wss://voice.example.com:8443/ws");
    ctrl.end();
  });

  it("suppresses stale callbacks from an inactive cached transport and routes end(notice) cleanly", async () => {
    let pipecatHandlers: PipecatSessionHandlers | null = null;
    let xaiHandlers: LiveSessionHandlers | null = null;
    const interrupted: Array<{ id: string | null; ackMs: number | null }> = [];
    const chunks: number[] = [];
    const assistantTranscripts: string[] = [];
    const notices: string[] = [];
    const errors: string[] = [];

    const ctrl = new VoiceTransportController(
      {
        onInterrupted: (ev) => interrupted.push(ev),
        onAudioChunk: (_pcm, sr) => chunks.push(sr),
        onAssistantTranscript: (t) => assistantTranscripts.push(t),
        onNotice: (n) => notices.push(n),
        onError: (e) => errors.push(e),
      },
      {
        pipelineMode: "pipecat",
        allowFallback: false,
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        createPipecatSession: (h) => {
          pipecatHandlers = h;
          return makeFakePipecat(h);
        },
        createXaiSession: (h, d) => {
          xaiHandlers = h;
          return makeFakeXai(h, d.speaker!);
        },
      },
    );

    // Start on Pipecat, switch to xAI Realtime (pipecatSession remains cached)
    await ctrl.start();
    assert.equal(ctrl.transport, "pipecat");
    await ctrl.setPipelineMode("xai_realtime");
    assert.equal(ctrl.transport, "xai_realtime");

    // Stale callbacks from cached pipecatSession must be ignored while activeTransport === "xai_realtime"
    pipecatHandlers!.onInterrupted?.({ id: "bi-stale-pipecat", ackMs: 5 });
    pipecatHandlers!.onAudioChunk?.(new ArrayBuffer(640), 16_000);
    pipecatHandlers!.onError?.("stale pipecat error");
    assert.deepEqual(interrupted, []);
    assert.deepEqual(chunks, []);
    assert.deepEqual(errors, []);

    // Switch back to Pipecat (xaiSession remains cached)
    await ctrl.setPipelineMode("pipecat");
    assert.equal(ctrl.transport, "pipecat");

    // Stale callbacks from cached xaiSession must be ignored while activeTransport === "pipecat"
    xaiHandlers!.onAssistantTranscript?.("stale xai text");
    xaiHandlers!.onError?.("stale xai error");
    xaiHandlers!.onNotice?.("stale xai notice");
    assert.deepEqual(assistantTranscripts, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(notices, []);

    // end(notice) while activeTransport === "pipecat" with cached xaiSession must still deliver notice once
    ctrl.end("Call ended cleanly");
    assert.deepEqual(notices, ["Call ended cleanly"]);
  });

  it("dispose() stops active sessions, disposes owned speaker (never external), and turns post-dispose calls into safe no-ops", async () => {
    let pipecatCreated = 0;
    let pipecatStops = 0;
    const ctrlOwned = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        allowFallback: false,
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        createPipecatSession: (h) => {
          pipecatCreated += 1;
          const base = makeFakePipecat(h);
          const origStop = base.stop.bind(base);
          base.stop = () => {
            pipecatStops += 1;
            origStop();
          };
          return base;
        },
      },
    );

    let ownedSpeakerDisposes = 0;
    const origSpeakerDispose = ctrlOwned.speaker.dispose.bind(ctrlOwned.speaker);
    ctrlOwned.speaker.dispose = () => {
      ownedSpeakerDisposes += 1;
      origSpeakerDispose();
    };

    await ctrlOwned.start();
    assert.equal(ctrlOwned.isActive, true);
    assert.equal(ctrlOwned.isDisposed, false);

    ctrlOwned.dispose();
    assert.equal(ctrlOwned.isDisposed, true);
    assert.equal(ctrlOwned.isActive, false);
    assert.equal(pipecatStops, 1);
    assert.equal(ownedSpeakerDisposes, 1);

    // Idempotent second dispose() must not double-dispose speaker
    ctrlOwned.dispose();
    assert.equal(ownedSpeakerDisposes, 1);

    // Post-dispose lifecycle & config mutations must be safe no-ops and never resurrect sessions
    await ctrlOwned.start();
    await ctrlOwned.pressMic();
    assert.equal(ctrlOwned.isActive, false);
    assert.equal(pipecatCreated, 1);
    const resAfter = await ctrlOwned.setPipelineMode("xai_realtime");
    assert.equal(resAfter.activeMode, "pipecat");
    const urlAfter = await ctrlOwned.setPipecatWsUrl("ws://127.0.0.1:9999");
    assert.notEqual(urlAfter, "ws://127.0.0.1:9999");
    const rateAfter = await ctrlOwned.setWireSampleRate(8_000);
    assert.equal(rateAfter, 16_000);

    // Externally injected speaker: dispose() must interrupt it, never dispose it
    let extDisposes = 0;
    let extInterrupts = 0;
    const extSpeaker = {
      isPlaying: false,
      isMuted: false,
      volumeLevel: 1,
      setMuted() {},
      toggleMute() { return false; },
      setVolume(v: number) { return v; },
      async playPcm16Base64() {},
      interrupt() { extInterrupts += 1; },
      dispose() { extDisposes += 1; },
    };

    const ctrlExt = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        allowFallback: false,
        speaker: extSpeaker as never,
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        createPipecatSession: (h) => makeFakePipecat(h),
      },
    );
    await ctrlExt.start();
    ctrlExt.dispose();
    assert.equal(extDisposes, 0, "VoiceTransportController.dispose() must not dispose an externally-owned speaker");
    assert.ok(extInterrupts >= 1, "VoiceTransportController.dispose() must interrupt an externally-owned speaker");
  });

  it("probePipecatWsHealth rejects embedded credentials & control/bidi chars and closes socket on error (cycle 607)", async () => {
    let constructed = 0;
    let closeCalls = 0;
    class FakeErrorWs {
      private listeners = new Map<string, Array<(ev: unknown) => void>>();
      constructor(_url: string) {
        constructed += 1;
        queueMicrotask(() => {
          for (const fn of this.listeners.get("error") ?? []) fn({});
        });
      }
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      close() {
        closeCalls += 1;
      }
    }

    const credRes = await probePipecatWsHealth("ws://user:secret@127.0.0.1:8765/ws", {
      WebSocketImpl: FakeErrorWs as unknown as typeof WebSocket,
    });
    assert.equal(credRes.ok, false);
    assert.match(credRes.error, /credentials/i);
    assert.equal(constructed, 0, "must not open WebSocket when URL embeds credentials");

    const bidiRes = await probePipecatWsHealth("ws://127.0.0.1:8765/ws\u202e", {
      WebSocketImpl: FakeErrorWs as unknown as typeof WebSocket,
    });
    assert.equal(bidiRes.ok, false);
    assert.match(bidiRes.error, /control|bidirectional/i);
    assert.equal(constructed, 0, "must not open WebSocket when URL contains bidi/control chars");

    const errRes = await probePipecatWsHealth("ws://127.0.0.1:8765/ws", {
      WebSocketImpl: FakeErrorWs as unknown as typeof WebSocket,
    });
    assert.equal(errRes.ok, false);
    assert.equal(constructed, 1);
    assert.equal(closeCalls, 1, "must close WebSocket handle on error event");
  });

  it("setPipelineMode cancels an in-flight start() handshake when switching transports before isActive flips (cycle 607)", async () => {
    let resolvePipecatStart!: (ok: boolean) => void;
    let pipecatStops = 0;
    let pipecatActive = false;
    let xaiStarts = 0;
    let xaiActive = false;

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        allowFallback: false,
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        createPipecatSession: () => ({
          get isActive() { return pipecatActive; },
          mode: "pipecat",
          currentPhase: "idle",
          start() {
            return new Promise<boolean>((resolve) => {
              resolvePipecatStart = (ok) => {
                pipecatActive = ok;
                resolve(ok);
              };
            });
          },
          stop() {
            pipecatStops += 1;
            pipecatActive = false;
          },
          setMuted() {},
          sendText() { return false; },
          setPipelineMode() { return false; },
          sendBargeIn() { return null; },
        }),
        createXaiSession: () => ({
          speaker: {} as never,
          get isActive() { return xaiActive; },
          lastTranscript: "",
          async pressMic() {},
          async start() {
            xaiStarts += 1;
            xaiActive = true;
          },
          end() {
            xaiActive = false;
          },
          toggleMute() {},
          sendText() { return false; },
          attachImageContext() { return { native: false, note: "" }; },
        }),
      },
    );

    const startPromise = ctrl.start();
    assert.equal(ctrl.isActive, false, "handshake still in-flight");

    // Switch transport while Pipecat handshake is still pending
    const res = await ctrl.setPipelineMode("xai_realtime");
    assert.equal(res.transport, "xai_realtime");
    assert.equal(xaiStarts, 1);
    assert.equal(ctrl.isActive, true);

    // Late resolution of stale Pipecat handshake must be stopped and must not hijack session
    resolvePipecatStart(true);
    await startPromise;
    assert.ok(pipecatStops >= 2, "stale Pipecat session must be stopped when late start resolves");
    assert.equal(pipecatActive, false);
    assert.equal(ctrl.transport, "xai_realtime");
    assert.equal(ctrl.isActive, true);
  });

  it("setPipecatWsUrl and setWireSampleRate reconnect when start() is in-flight before isActive flips (cycle 607)", async () => {
    const startedUrls: string[] = [];
    const startedRates: number[] = [];
    let resolveFirst!: (ok: boolean) => void;
    let firstStopped = 0;

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        pipecatWsUrl: "ws://127.0.0.1:8765/ws",
        wireSampleRate: 16_000,
        allowFallback: false,
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        createPipecatSession: (_h, d) => {
          const idx = startedUrls.length;
          startedUrls.push(d.url);
          startedRates.push(d.wireSampleRate ?? 16_000);
          let active = false;
          return {
            get isActive() { return active; },
            mode: "pipecat",
            currentPhase: "idle",
            start() {
              if (idx === 0) {
                return new Promise<boolean>((resolve) => {
                  resolveFirst = (ok) => {
                    active = ok;
                    resolve(ok);
                  };
                });
              }
              active = true;
              return Promise.resolve(true);
            },
            stop() {
              if (idx === 0) firstStopped += 1;
              active = false;
            },
            setMuted() {},
            sendText() { return false; },
            setPipelineMode() { return false; },
            sendBargeIn() { return null; },
          };
        },
      },
    );

    const firstStart = ctrl.start();
    assert.equal(ctrl.isActive, false);
    assert.deepEqual(startedUrls, ["ws://127.0.0.1:8765/ws"]);

    // Updating WS URL while handshake is in-flight must cancel first and connect to new URL
    await ctrl.setPipecatWsUrl("ws://127.0.0.1:9876/ws");
    assert.deepEqual(startedUrls, ["ws://127.0.0.1:8765/ws", "ws://127.0.0.1:9876/ws"]);
    assert.equal(ctrl.isActive, true);

    resolveFirst(true);
    await firstStart;
    assert.ok(firstStopped >= 2, "stale first Pipecat session must be stopped after late resolution");

    // Now test setWireSampleRate while a start() is in-flight
    let resolveThird!: (ok: boolean) => void;
    let thirdStopped = 0;
    const rateUrls: number[] = [];
    const ctrlRate = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        wireSampleRate: 16_000,
        allowFallback: false,
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        createPipecatSession: (_h, d) => {
          const idx = rateUrls.length;
          rateUrls.push(d.wireSampleRate ?? 16_000);
          let active = false;
          return {
            get isActive() { return active; },
            mode: "pipecat",
            currentPhase: "idle",
            start() {
              if (idx === 0) {
                return new Promise<boolean>((resolve) => {
                  resolveThird = (ok) => {
                    active = ok;
                    resolve(ok);
                  };
                });
              }
              active = true;
              return Promise.resolve(true);
            },
            stop() {
              if (idx === 0) thirdStopped += 1;
              active = false;
            },
            setMuted() {},
            sendText() { return false; },
            setPipelineMode() { return false; },
            sendBargeIn() { return null; },
          };
        },
      },
    );

    const thirdStart = ctrlRate.start();
    assert.equal(ctrlRate.isActive, false);
    await ctrlRate.setWireSampleRate(8_000);
    assert.deepEqual(rateUrls, [16_000, 8_000]);
    assert.equal(ctrlRate.isActive, true);
    resolveThird(true);
    await thirdStart;
    assert.ok(thirdStopped >= 2);
  });
});

describe("VoiceTransportController fallback & occupancy hygiene (cycle 620)", () => {
  it("releases occupancy and negotiatedWireSampleRate on onTryAgainExhausted fallback and cancels in-flight fallback xAI start on setPipelineMode", async () => {
    setLiveVoiceOccupied(false);
    let capturedPipecatHandlers: PipecatSessionHandlers | null = null;
    let pipecatStopCount = 0;
    let resolveFallbackXai!: () => void;
    let xaiEndedCount = 0;
    let xaiActive = false;
    let pipecatStartCount = 0;

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        allowFallback: true,
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        createPipecatSession: (handlers) => {
          capturedPipecatHandlers = handlers;
          let active = false;
          return {
            get isActive() { return active; },
            mode: "pipecat",
            currentPhase: "listening",
            async start() {
              pipecatStartCount += 1;
              active = true;
              handlers.onState?.({
                phase: "listening",
                uiAttr: "listening",
                label: "Listening",
                level: 0,
                muted: false,
                error: null,
                active: true,
                modeBadge: "Pipecat",
              });
              handlers.onWireConfig?.(16_000);
              return true;
            },
            stop() {
              pipecatStopCount += 1;
              active = false;
            },
            setMuted() {},
            sendText() { return false; },
            setPipelineMode() { return true; },
            sendBargeIn() { return null; },
          };
        },
        createXaiSession: () => ({
          speaker: new LiveSpeakerGain(1),
          get isActive() { return xaiActive; },
          lastTranscript: "",
          async pressMic() {},
          start() {
            return new Promise<void>((resolve) => {
              resolveFallbackXai = () => {
                xaiActive = true;
                resolve();
              };
            });
          },
          end() {
            xaiEndedCount += 1;
            xaiActive = false;
          },
          toggleMute() {},
          sendText() { return false; },
          attachImageContext() { return { native: false, note: "" }; },
        }),
      },
    );

    await ctrl.start();
    assert.equal(isLiveVoiceOccupied(), true);
    assert.equal(ctrl.negotiatedWireSampleRate, 16_000);

    // Server signals try_again exhausted -> fallback to xAI starts asynchronously
    capturedPipecatHandlers!.onTryAgainExhausted?.("server overloaded");
    assert.equal(isLiveVoiceOccupied(), false, "Pipecat occupancy must be released before switching transport");
    assert.equal(ctrl.negotiatedWireSampleRate, null, "negotiatedWireSampleRate must reset on fallback");
    assert.equal(pipecatStopCount, 1, "Pipecat session must be stopped on fallback");
    assert.equal(ctrl.transport, "xai_realtime");

    // Let the microtask queue invoke xai.start()
    await Promise.resolve();

    // While fallback xai.start() is still in-flight, user switches back to pipecat
    await ctrl.setPipelineMode("pipecat");
    assert.equal(ctrl.transport, "pipecat");
    assert.equal(pipecatStartCount, 2, "setPipelineMode during in-flight fallback must reconnect Pipecat");

    // Now the stale fallback xai.start() resolves late -> must immediately tear down xAI
    resolveFallbackXai();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(xaiActive, false, "stale fallback xAI session must not remain active after mode switch");
    assert.ok(xaiEndedCount >= 1, "stale fallback xAI session must be ended");

    ctrl.dispose();
    assert.equal(isLiveVoiceOccupied(), false);
  });

  it("releases occupancy when setPipecatWsUrl or setWireSampleRate detaches an active Pipecat session and reconnect fails", async () => {
    setLiveVoiceOccupied(false);
    let startCalls = 0;

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        wireSampleRate: 16_000,
        allowFallback: false,
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: Date.now() + 60_000 }),
        createPipecatSession: (handlers) => {
          let active = false;
          return {
            get isActive() { return active; },
            mode: "pipecat",
            currentPhase: "listening",
            async start() {
              const call = startCalls++;
              if (call === 0 || call === 2) {
                active = true;
                handlers.onState?.({
                  phase: "listening",
                  uiAttr: "listening",
                  label: "Listening",
                  level: 0,
                  muted: false,
                  error: null,
                  active: true,
                  modeBadge: "Pipecat",
                });
                return true;
              }
              return false;
            },
            stop() {
              active = false;
              handlers.onState?.({
                phase: "off",
                uiAttr: "off",
                label: "Off",
                level: 0,
                muted: false,
                error: null,
                active: false,
                modeBadge: "Pipecat",
              });
            },
            setMuted() {},
            sendText() { return false; },
            setPipelineMode() { return true; },
            sendBargeIn() { return null; },
          };
        },
      },
    );

    await ctrl.start();
    assert.equal(isLiveVoiceOccupied(), true);

    // Switching URL detaches oldSession before stop() and new start() fails -> occupancy must be released
    await ctrl.setPipecatWsUrl("ws://127.0.0.1:9999/ws");
    assert.equal(ctrl.isActive, false);
    assert.equal(isLiveVoiceOccupied(), false, "occupancy must not leak after setPipecatWsUrl reconnect failure");

    // Re-start (myIdx === 2 succeeds), then switch wireSampleRate (no setWireSampleRate -> detaches & reconnect fails)
    await ctrl.start();
    assert.equal(isLiveVoiceOccupied(), true);
    await ctrl.setWireSampleRate(8_000);
    assert.equal(ctrl.isActive, false);
    assert.equal(isLiveVoiceOccupied(), false, "occupancy must not leak after setWireSampleRate reconnect failure");

    ctrl.dispose();
  });

  it("probePipecatWsHealth handles non-string URLs, pre-aborted signals, mid-flight cancellation, and listener cleanup (cycle 625)", async () => {
    const badUrl = await probePipecatWsHealth(null as unknown as string);
    assert.equal(badUrl.ok, false);
    assert.match(badUrl.error, /string/i);

    let constructed = 0;
    const removedEvents: string[] = [];
    let closedCount = 0;
    class TrackingWs {
      private listeners = new Map<string, Set<(...args: unknown[]) => void>>();
      constructor(_url: string) {
        constructed += 1;
      }
      addEventListener(type: string, fn: (...args: unknown[]) => void) {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(fn);
      }
      removeEventListener(type: string, fn: (...args: unknown[]) => void) {
        this.listeners.get(type)?.delete(fn);
        removedEvents.push(type);
      }
      close() {
        closedCount += 1;
      }
    }

    // 1. Pre-aborted signal never constructs WebSocket
    const preAborted = new AbortController();
    preAborted.abort();
    const preRes = await probePipecatWsHealth("ws://127.0.0.1:8765/ws", {
      WebSocketImpl: TrackingWs as unknown as typeof WebSocket,
      signal: preAborted.signal,
    });
    assert.equal(preRes.ok, false);
    assert.match(preRes.error, /canceled/i);
    assert.equal(constructed, 0);

    // 2. Mid-flight abort closes WebSocket and detaches all socket listeners
    const mid = new AbortController();
    const pending = probePipecatWsHealth("ws://127.0.0.1:8765/ws", {
      timeoutMs: 5_000,
      WebSocketImpl: TrackingWs as unknown as typeof WebSocket,
      signal: mid.signal,
    });
    assert.equal(constructed, 1);
    mid.abort();
    const midRes = await pending;
    assert.equal(midRes.ok, false);
    assert.match(midRes.error, /canceled/i);
    assert.equal(closedCount, 1);
    assert.ok(removedEvents.includes("open"));
    assert.ok(removedEvents.includes("error"));
    assert.ok(removedEvents.includes("close"));
  });

  it("validates runtime pipelineMode, guards non-string caption, coerces setMuted, and suppresses end(notice) after dispose (cycle 661)", async () => {
    const notices: string[] = [];
    const mutedCalls: boolean[] = [];
    let pipecatActive = false;

    const ctrl = new VoiceTransportController(
      { onNotice: (msg) => notices.push(msg) },
      {
        pipelineMode: "invalid_mode" as unknown as PipelineMode,
        mintSecret: async () => ({ ok: true, value: "tok", expiresAt: 0 }),
        createPipecatSession: () => ({
          get isActive() { return pipecatActive; },
          get mode() { return "pipecat" as const; },
          get currentPhase() { return pipecatActive ? "listening" as const : "off" as const; },
          async start() { pipecatActive = true; return true; },
          stop() { pipecatActive = false; },
          setMuted(next: boolean) { mutedCalls.push(next); },
          sendText() { return true; },
          setPipelineMode() { return true; },
          sendBargeIn() { return null; },
        }),
      },
    );

    // Invalid constructor pipelineMode falls back to xai_realtime
    assert.equal(ctrl.resolution.requestedMode, "xai_realtime");
    assert.equal(ctrl.resolution.activeMode, "xai_realtime");
    assert.equal(ctrl.transport, "xai_realtime");

    // Invalid runtime setPipelineMode is ignored without corrupting state
    const badRes = await ctrl.setPipelineMode("bogus" as unknown as PipelineMode);
    assert.equal(badRes.requestedMode, "xai_realtime");
    assert.equal(badRes.transport, "xai_realtime");

    // Switch to pipecat, start, test boolean coercion on setMuted & non-string caption on attachImageContext
    await ctrl.setPipelineMode("pipecat");
    await ctrl.start();
    ctrl.setMuted(1 as unknown as boolean);
    ctrl.setMuted(0 as unknown as boolean);
    assert.deepEqual(mutedCalls, [true, false]);

    const imgRes = ctrl.attachImageContext("abc", 12345 as unknown as string);
    assert.equal(imgRes.native, false);
    assert.equal(imgRes.captionSent, false);

    // end(notice) after dispose() must be a silent no-op
    ctrl.dispose();
    ctrl.end("should-not-fire");
    assert.deepEqual(notices, []);
  });

  it("ignores late Pipecat onPipelineMode after switching to xai_realtime and clears wantActive when start() rejects (cycle 661)", async () => {
    let pipecatHandlers: PipecatSessionHandlers | null = null;
    let pipecatActive = false;
    let xaiActive = false;
    let shouldRejectXai = false;
    const resolutions: VoiceTransportResolution[] = [];

    const ctrl = new VoiceTransportController(
      { onTransportChange: (r) => resolutions.push({ ...r }) },
      {
        pipelineMode: "pipecat",
        mintSecret: async () => ({ ok: true, value: "tok", expiresAt: 0 }),
        createPipecatSession: (handlers) => {
          pipecatHandlers = handlers;
          return {
            get isActive() { return pipecatActive; },
            get mode() { return "pipecat" as const; },
            get currentPhase() { return pipecatActive ? "listening" as const : "off" as const; },
            async start() { pipecatActive = true; return true; },
            stop() { pipecatActive = false; },
            setMuted() {},
            sendText() { return true; },
            setPipelineMode() { return true; },
            sendBargeIn() { return null; },
          };
        },
        createXaiSession: () => ({
          speaker: new LiveSpeakerGain(1),
          get isActive() { return xaiActive; },
          get lastTranscript() { return ""; },
          async pressMic() {},
          async start() {
            if (shouldRejectXai) throw new Error("xai boom");
            xaiActive = true;
          },
          end() { xaiActive = false; },
          toggleMute() {},
          sendText() { return true; },
          attachImageContext() { return { native: true, note: "ok" }; },
        }),
      },
    );

    await ctrl.start();
    assert.equal(ctrl.transport, "pipecat");

    // Switch to xai_realtime; pipecatSession stays cached but stopped
    await ctrl.setPipelineMode("xai_realtime");
    assert.equal(ctrl.transport, "xai_realtime");
    assert.equal(ctrl.mode, "xai_realtime");
    const countBeforeLateAck = resolutions.length;

    // Late onPipelineMode from the inactive Pipecat session must be ignored
    pipecatHandlers!.onPipelineMode?.("pipecat");
    pipecatHandlers!.onPipelineMode?.("invalid" as unknown as PipelineMode);
    assert.equal(ctrl.mode, "xai_realtime");
    assert.equal(ctrl.transport, "xai_realtime");
    assert.equal(resolutions.length, countBeforeLateAck);

    // Rejected start() clears wantActive so subsequent setPipelineMode does not auto-start
    ctrl.end();
    shouldRejectXai = true;
    await assert.rejects(() => ctrl.start(), /xai boom/);
    shouldRejectXai = false;
    await ctrl.setPipelineMode("pipecat");
    assert.equal(ctrl.isActive, false, "setPipelineMode after rejected start() must not auto-start");

    ctrl.dispose();
  });

  it("preserves in-flight xai_realtime start generation when setPipecatWsUrl or setWireSampleRate runs (cycle 661)", async () => {
    let releaseXaiStart!: () => void;
    let xaiActive = false;
    let xaiStartCount = 0;
    let pipecatStartCount = 0;

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "xai_realtime",
        mintSecret: async () => ({ ok: true, value: "tok", expiresAt: 0 }),
        createPipecatSession: () => ({
          get isActive() { return false; },
          get mode() { return "pipecat" as const; },
          get currentPhase() { return "off" as const; },
          async start() { pipecatStartCount += 1; return false; },
          stop() {},
          setMuted() {},
          sendText() { return false; },
          setPipelineMode() { return true; },
          sendBargeIn() { return null; },
        }),
        createXaiSession: () => ({
          speaker: new LiveSpeakerGain(1),
          get isActive() { return xaiActive; },
          get lastTranscript() { return ""; },
          async pressMic() {},
          async start() {
            xaiStartCount += 1;
            await new Promise<void>((resolve) => { releaseXaiStart = resolve; });
            // Simulate start failing without activating
            xaiActive = false;
          },
          end() { xaiActive = false; },
          toggleMute() {},
          sendText() { return false; },
          attachImageContext() { return { native: false, note: "off" }; },
        }),
      },
    );

    const startPromise = ctrl.start();
    assert.equal(xaiStartCount, 1);

    // Updating Pipecat-only settings while xai_realtime start is in flight must not clobber startGeneration
    await ctrl.setPipecatWsUrl("ws://127.0.0.1:9123/ws");
    await ctrl.setWireSampleRate(8_000);
    assert.equal(ctrl.pipecatWsUrl, "ws://127.0.0.1:9123/ws");
    assert.equal(ctrl.wireSampleRate, 8_000);
    assert.equal(pipecatStartCount, 0);

    // Complete the failed xai start; because startGeneration was preserved, wantActive is cleared
    releaseXaiStart();
    await startPromise;
    await ctrl.setPipelineMode("pipecat");
    assert.equal(pipecatStartCount, 0, "wantActive must have been cleared when xai start finished inactive");

    ctrl.dispose();
  });

  it("hardens resolveInitialLiveVoiceConfig(null), hostile AbortSignal in minter & probe, and throwing WebSocket listeners (cycle 674)", async () => {
    // resolveInitialLiveVoiceConfig tolerates null options
    const cfg = resolveInitialLiveVoiceConfig(null as unknown as Record<string, never>, null);
    assert.equal(cfg.pipelineMode, "xai_realtime");
    assert.equal(cfg.wireSampleRate, 16_000);

    // createSafeVoiceSecretMinter survives hostile AbortSignal getter even when fetchSecret rejects
    const hostileSignal = {
      get aborted() {
        throw new Error("hostile aborted getter");
      },
      addEventListener() {
        throw new Error("hostile addEventListener");
      },
      removeEventListener() {
        throw new Error("hostile removeEventListener");
      },
    } as unknown as AbortSignal;
    const minter = createSafeVoiceSecretMinter(async () => {
      throw new Error("network down");
    });
    const mintRes = await minter(hostileSignal);
    assert.equal(mintRes.ok, false);

    // probePipecatWsHealth tolerates null options and non-function WebSocketImpl
    const nonFnRes = await probePipecatWsHealth("ws://127.0.0.1:9999/ws", {
      WebSocketImpl: {} as unknown as typeof WebSocket,
    });
    assert.equal(nonFnRes.ok, false);
    assert.match(nonFnRes.error, /unavailable/i);

    // probePipecatWsHealth resolves cleanly when addEventListener throws and cleans up
    let closedCount = 0;
    class BrokenListenerWs {
      constructor(_url: string) {}
      addEventListener() {
        throw new Error("listener boom");
      }
      removeEventListener() {
        throw new Error("remove boom");
      }
      close() {
        closedCount += 1;
      }
    }
    const listenerErr = await probePipecatWsHealth("ws://127.0.0.1:9999/ws", {
      WebSocketImpl: BrokenListenerWs as unknown as typeof WebSocket,
      signal: hostileSignal,
    });
    assert.equal(listenerErr.ok, false);
    assert.match(listenerErr.error, /listener boom/);
    assert.equal(closedCount, 1);

    // probePipecatWsHealth resolves cleanly when removeEventListener throws on open
    class HostileRemoveWs {
      private openCb: (() => void) | null = null;
      constructor(_url: string) {
        queueMicrotask(() => this.openCb?.());
      }
      addEventListener(ev: string, cb: () => void) {
        if (ev === "open") this.openCb = cb;
      }
      removeEventListener() {
        throw new Error("removeEventListener boom");
      }
      close() {}
    }
    const okRes = await probePipecatWsHealth("ws://127.0.0.1:9999/ws", {
      WebSocketImpl: HostileRemoveWs as unknown as typeof WebSocket,
      signal: hostileSignal,
    });
    assert.equal(okRes.ok, true);
  });

  it("createLatestWinsConfigLane settles waiters with rejection when onDisposed throws (cycle 690)", async () => {
    const lane = createLatestWinsConfigLane<string, string>();
    let releaseFirst!: () => void;
    const firstDone = new Promise<void>((r) => {
      releaseFirst = r;
    });

    const p1 = lane.run(
      "a",
      async (v) => {
        await firstDone;
        return v;
      },
      () => "disposed-a",
    );
    const p2 = lane.run(
      "b",
      async (v) => v,
      () => {
        throw new Error("onDisposed boom");
      },
    );

    assert.doesNotThrow(() => lane.dispose());
    await assert.rejects(p2, /onDisposed boom/);
    releaseFirst();
    assert.equal(await p1, "a");

    const p3 = lane.run(
      "c",
      async (v) => v,
      () => {
        throw new Error("post-dispose boom");
      },
    );
    await assert.rejects(p3, /post-dispose boom/);
  });

  it("probePipecatWsHealth closes TOCTOU abort race during constructor and guards hostile performance.now (cycle 694)", async () => {
    const abortCtrl = new AbortController();
    let closed = 0;
    class AbortInCtorWs {
      constructor(_url: string) {
        abortCtrl.abort();
      }
      addEventListener() {}
      removeEventListener() {}
      close() {
        closed += 1;
      }
    }
    const t0 = Date.now();
    const res = await probePipecatWsHealth("ws://127.0.0.1:9999/ws", {
      timeoutMs: 5000,
      WebSocketImpl: AbortInCtorWs as unknown as typeof WebSocket,
      signal: abortCtrl.signal,
    });
    const elapsedMs = Date.now() - t0;
    assert.equal(res.ok, false);
    if (!res.ok) assert.match(res.error, /canceled/i);
    assert.equal(closed, 1);
    assert.ok(elapsedMs < 1000, `expected immediate abort settle, took ${elapsedMs}ms`);

    // Hostile performance.now() throwing or returning NaN still yields finite latencyMs
    const origPerfNow = performance.now.bind(performance);
    let mode: "throw" | "nan" = "throw";
    performance.now = () => {
      if (mode === "throw") throw new Error("clock boom");
      return Number.NaN;
    };
    try {
      class QuickOpenWs {
        private openCb: (() => void) | null = null;
        constructor(_url: string) {
          queueMicrotask(() => this.openCb?.());
        }
        addEventListener(ev: string, cb: () => void) {
          if (ev === "open") this.openCb = cb;
        }
        removeEventListener() {}
        close() {}
      }
      const r1 = await probePipecatWsHealth("ws://127.0.0.1:9999/ws", {
        WebSocketImpl: QuickOpenWs as unknown as typeof WebSocket,
      });
      assert.equal(r1.ok, true);
      assert.equal(Number.isFinite(r1.latencyMs), true);
      assert.ok(r1.latencyMs >= 0);

      mode = "nan";
      const r2 = await probePipecatWsHealth("ws://127.0.0.1:9999/ws", {
        WebSocketImpl: QuickOpenWs as unknown as typeof WebSocket,
      });
      assert.equal(r2.ok, true);
      assert.equal(Number.isFinite(r2.latencyMs), true);
      assert.ok(r2.latencyMs >= 0);
    } finally {
      performance.now = origPerfNow;
    }
  });

  it("VoiceTransportController isolates nullish ctor args, throwing handlers/stop/end/getters, and fallback factory throws (cycle 694)", async () => {
    // Nullish handlers/deps do not throw
    const nullCtrl = new VoiceTransportController(
      null as unknown as Record<string, never>,
      null as unknown as { mintSecret: () => Promise<{ ok: false; error: string }> },
    );
    assert.equal(nullCtrl.mode, "xai_realtime");
    assert.equal(nullCtrl.pipecatWsUrl, DEFAULT_PIPECAT_WS_URL);
    nullCtrl.dispose();

    // Throwing handlers & stop/end still complete fallback, URL/rate updates, and teardown
    let pipecatHandlers: {
      onState?: (s: { phase: "listening" | "off"; uiAttr: string; label: string; level: number; muted: boolean; error: string | null; active: boolean; modeBadge: string }) => void;
      onTryAgainExhausted?: (reason: string) => void;
    } = {};
    let xaiStartCount = 0;
    let xaiEndCount = 0;
    let pipecatStopCount = 0;
    const errors: string[] = [];

    const ctrl = new VoiceTransportController(
      {
        onTransportChange: () => {
          throw new Error("onTransportChange boom");
        },
        onNegotiatedWireSampleRateChange: () => {
          throw new Error("onNegotiated boom");
        },
        onNotice: () => {
          throw new Error("onNotice boom");
        },
        onError: (msg) => errors.push(msg),
      },
      {
        pipelineMode: "pipecat",
        allowFallback: true,
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: 0 }),
        createPipecatSession: (h) => {
          pipecatHandlers = h as typeof pipecatHandlers;
          return {
            get isActive() {
              throw new Error("hostile isActive getter");
            },
            start: async () => false,
            stop: () => {
              pipecatStopCount += 1;
              throw new Error("pipecat stop boom");
            },
            setMuted: () => {},
            sendText: () => false,
            sendBargeIn: () => null,
            setPipelineMode: () => false,
            setWireSampleRate: () => false,
          } as unknown as PipecatSessionLike;
        },
        createXaiSession: () => {
          return {
            isActive: true,
            get lastTranscript() {
              throw new Error("hostile lastTranscript getter");
            },
            start: async () => {
              xaiStartCount += 1;
            },
            end: () => {
              xaiEndCount += 1;
              throw new Error("xai end boom");
            },
            toggleMute: () => {},
            sendText: () => false,
            attachImageContext: () => ({ native: false, note: "none" }),
          } as unknown as XaiSessionLike;
        },
      },
    );

    // Fallback succeeds despite throwing onTransportChange / onNotice
    await ctrl.start();
    assert.equal(xaiStartCount, 1);
    assert.equal(ctrl.transport, "xai_realtime");
    // Hostile lastTranscript getter falls back safely to ""
    assert.equal(ctrl.lastTranscript, "");

    // end() and dispose() do not throw even when both stop() and end() throw
    assert.doesNotThrow(() => ctrl.end("bye"));
    assert.equal(pipecatStopCount, 1);
    assert.equal(xaiEndCount, 1);
    assert.doesNotThrow(() => ctrl.dispose());
    assert.equal(ctrl.isActive, false);
    assert.equal(errors.length, 0);

    // Throwing createXaiSession inside onTryAgainExhausted surfaces error and clears in-flight state
    const fallbackErrors: string[] = [];
    let exhaustedHandler: ((reason: string) => void) | undefined;
    const ctrl2 = new VoiceTransportController(
      {
        onError: (msg) => fallbackErrors.push(msg),
        onNotice: () => {
          throw new Error("notice boom");
        },
      },
      {
        pipelineMode: "pipecat",
        allowFallback: true,
        mintSecret: async () => ({ ok: true, value: "ek_test", expiresAt: 0 }),
        createPipecatSession: (h) => {
          exhaustedHandler = h.onTryAgainExhausted;
          return {
            isActive: true,
            start: async () => true,
            stop: () => {
              throw new Error("stop boom");
            },
            setMuted: () => {},
            sendText: () => false,
            sendBargeIn: () => null,
            setPipelineMode: () => false,
            setWireSampleRate: () => false,
          } as unknown as PipecatSessionLike;
        },
        createXaiSession: () => {
          throw new Error("xai factory boom");
        },
      },
    );
    await ctrl2.start();
    assert.doesNotThrow(() => exhaustedHandler?.("server busy"));
    assert.equal(fallbackErrors.length, 1);
    assert.match(fallbackErrors[0], /xai factory boom/);
    // setPipecatWsUrl still updates URL even when oldSession.stop() throws
    const updatedUrl = await ctrl2.setPipecatWsUrl("ws://127.0.0.1:9123/ws");
    assert.equal(updatedUrl, "ws://127.0.0.1:9123/ws");
    ctrl2.dispose();
  });

  it("single-reads flipping getters across config/minter/probe/ctor and freezes returned snapshots (cycle 707)", async () => {
    let modeReads = 0;
    let rateReads = 0;
    const cfg = resolveInitialLiveVoiceConfig({
      get pipelineMode() {
        modeReads++;
        return modeReads === 1 ? "pipecat" : "xai_realtime";
      },
      get wireSampleRate() {
        rateReads++;
        return rateReads === 1 ? 8_000 : 16_000;
      },
    });
    assert.equal(modeReads, 1);
    assert.equal(rateReads, 1);
    assert.equal(cfg.pipelineMode, "pipecat");
    assert.equal(cfg.wireSampleRate, 8_000);
    assert.equal(Object.isFrozen(cfg), true);

    let expReads = 0;
    const minter = createSafeVoiceSecretMinter(async () => ({
      ok: true,
      value: "ek_single_read",
      get expiresAt() {
        expReads++;
        return expReads === 1 ? 12345 : -1;
      },
    }));
    const minted = await minter();
    assert.equal(expReads, 1);
    assert.deepEqual(minted, { ok: true, value: "ek_single_read", expiresAt: 12345 });
    assert.equal(Object.isFrozen(minted), true);

    const probeRes = await probePipecatWsHealth("ws://127.0.0.1:9999/ws", {
      get WebSocketImpl(): typeof WebSocket {
        throw new Error("ws getter boom");
      },
      get signal(): AbortSignal {
        throw new Error("signal getter boom");
      },
      get timeoutMs(): number {
        throw new Error("timeout getter boom");
      },
    });
    assert.equal(Object.isFrozen(probeRes), true);
    assert.equal(probeRes.ok, false);

    let spkReads = 0;
    let ctorModeReads = 0;
    const spk = new LiveSpeakerGain(0.8);
    const ctrl = new VoiceTransportController({}, {
      get speaker() {
        spkReads++;
        return spkReads === 1 ? spk : undefined;
      },
      get pipelineMode() {
        ctorModeReads++;
        return (ctorModeReads === 1 ? "whisper_loop" : "xai_realtime") as PipelineMode;
      },
      mintSecret: async () => ({ ok: true, value: "ek_ok", expiresAt: 0 }),
    });
    assert.equal(spkReads, 1);
    assert.equal(ctorModeReads, 1);
    assert.equal(ctrl.mode, "whisper_loop");
    assert.equal(Object.isFrozen(ctrl.resolution), true);
    ctrl.dispose();

    const coord = createSessionConfigCoordinator();
    assert.equal(Object.isFrozen(coord), true);
    assert.equal(Object.isFrozen(coord.pipelineMode), true);
    coord.dispose();
  });

  it("bounds WS URL length and settles probePipecatWsHealth before sync close or throwing abort listener (cycle 745)", async () => {
    const oversizedUrl = "ws://127.0.0.1:8765/" + "a".repeat(2100);
    assert.equal(sanitizePipecatWsUrl(oversizedUrl), DEFAULT_PIPECAT_WS_URL);

    const oversizedProbe = await probePipecatWsHealth(oversizedUrl);
    assert.equal(oversizedProbe.ok, false);
    assert.equal(oversizedProbe.url.length, 2048);
    assert.match(oversizedProbe.error, /2048/);

    // Sync-close WebSocketImpl: calling close(1000) inside onOpen fires "close" synchronously
    class SyncCloseOnOpenWs {
      private listeners = new Map<string, Set<(...args: unknown[]) => void>>();
      constructor(_url: string) {
        queueMicrotask(() => {
          for (const fn of [...(this.listeners.get("open") ?? [])]) fn();
        });
      }
      addEventListener(type: string, fn: (...args: unknown[]) => void) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(fn);
      }
      removeEventListener(type: string, fn: (...args: unknown[]) => void) {
        this.listeners.get(type)?.delete(fn);
      }
      close(code = 1000) {
        for (const fn of [...(this.listeners.get("close") ?? [])]) fn({ code });
      }
    }
    const syncOpenRes = await probePipecatWsHealth("ws://127.0.0.1:8765/sync-close", {
      WebSocketImpl: SyncCloseOnOpenWs as unknown as typeof WebSocket,
    });
    assert.equal(syncOpenRes.ok, true);

    // Hostile signal whose addEventListener throws while aborted flips true right after construction
    class NeverOpenWs {
      closed = false;
      addEventListener() {}
      removeEventListener() {}
      close() {
        this.closed = true;
      }
    }
    let abortedReads = 0;
    const hostileSignal = {
      get aborted() {
        abortedReads++;
        return abortedReads >= 2;
      },
      addEventListener() {
        throw new Error("addEventListener boom");
      },
    } as unknown as AbortSignal;
    const canceledRes = await probePipecatWsHealth("ws://127.0.0.1:8765/hostile-abort", {
      WebSocketImpl: NeverOpenWs as unknown as typeof WebSocket,
      signal: hostileSignal,
      timeoutMs: 5_000,
    });
    assert.equal(canceledRes.ok, false);
    assert.equal(canceledRes.error, "Health check canceled.");
  });

  it("hardens storage/options/deps array rejection, strict boolean aborted signal, and pre-trim scan bounds (cycle 763)", async () => {
    // 1. Array-as-storage is rejected for read/write helpers
    const arrStorage = Object.assign([] as unknown[], {
      getItem: () => "8000",
      setItem: () => {
        throw new Error("should not call array storage setItem");
      },
    }) as unknown as Storage;
    assert.equal(readStoredPipecatWireSampleRate(arrStorage, 16_000), 16_000);
    assert.equal(readStoredPipecatWsUrl(arrStorage), DEFAULT_PIPECAT_WS_URL);
    assert.equal(writeStoredPipecatWsUrl("ws://127.0.0.1:8765", arrStorage), "ws://127.0.0.1:8765");

    // 2. Oversized pre-trim URL and sample rate strings are rejected cleanly
    const paddedUrl = " ".repeat(MAX_PIPECAT_WS_URL_SCAN_LEN) + "ws://127.0.0.1:8765";
    assert.equal(sanitizePipecatWsUrl(paddedUrl), DEFAULT_PIPECAT_WS_URL);
    const probeRes = await probePipecatWsHealth(paddedUrl);
    assert.equal(probeRes.ok, false);
    assert.match(probeRes.error ?? "", /exceeds/);

    const hugeRateStorage = {
      getItem: () => " ".repeat(100) + "8000",
    } as unknown as Pick<Storage, "getItem">;
    assert.equal(readStoredPipecatWireSampleRate(hugeRateStorage, 16_000), 16_000);

    // 3. Array-as-options in resolveInitialLiveVoiceConfig & probePipecatWsHealth
    const arrOpts = Object.assign([] as unknown[], {
      pipelineMode: "whisper_loop",
      wireSampleRate: 8000,
    }) as unknown as { pipelineMode?: unknown; wireSampleRate?: unknown };
    const cfg = resolveInitialLiveVoiceConfig(arrOpts, null);
    assert.equal(cfg.pipelineMode, "xai_realtime");
    assert.equal(cfg.wireSampleRate, 16_000);

    // 4. Strict boolean aborted check: truthy non-boolean "false" or array signal is NOT treated as aborted
    let fetched = 0;
    const minter = createSafeVoiceSecretMinter(async () => {
      fetched++;
      return { ok: true, value: "tok_cycle763", expiresAt: 999999 };
    });
    const nonBoolSignal = { aborted: "false" } as unknown as AbortSignal;
    const minted1 = await minter(nonBoolSignal);
    assert.equal(minted1.ok, true);
    assert.equal(fetched, 1);

    const arrSignal = Object.assign([] as unknown[], { aborted: true }) as unknown as AbortSignal;
    const minted2 = await minter(arrSignal);
    assert.equal(minted2.ok, true);
    assert.equal(fetched, 2);

    // 5. Secret token length bound & oversized error message cap
    const hugeTokenMinter = createSafeVoiceSecretMinter(async () => ({
      ok: true,
      value: "a".repeat(MAX_VOICE_SECRET_TOKEN_LEN + 10),
    }));
    const hugeTokRes = await hugeTokenMinter();
    assert.equal(hugeTokRes.ok, false);

    const hugeErrMinter = createSafeVoiceSecretMinter(async () => {
      throw new Error("E".repeat(MAX_TRANSPORT_ERROR_MESSAGE_LEN + 500));
    });
    const hugeErrRes = await hugeErrMinter();
    assert.equal(hugeErrRes.ok, false);
    if (!hugeErrRes.ok) {
      assert.ok(hugeErrRes.error.length <= MAX_TRANSPORT_ERROR_MESSAGE_LEN);
    }

    // 6. VoiceTransportController rejects array handlers, array deps, and array speaker
    const arrSpeaker = Object.assign([] as unknown[], {
      setVolume: () => {
        throw new Error("array speaker should not be used");
      },
    }) as unknown as LiveSpeakerGain;
    const ctrl = new VoiceTransportController(
      [] as unknown as Record<string, never>,
      { speaker: arrSpeaker } as unknown as ConstructorParameters<typeof VoiceTransportController>[1],
    );
    assert.equal(ctrl.isActive, false);
    ctrl.end();
  });
});
