import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  VoiceTransportController,
  PIPELINE_MODE_STORAGE_KEY,
  PIPECAT_WS_URL_STORAGE_KEY,
  readStoredPipelineMode,
  writeStoredPipelineMode,
  readStoredPipecatWsUrl,
  writeStoredPipecatWsUrl,
  transportForPipelineMode,
  type PipecatSessionLike,
  type XaiSessionLike,
  type VoiceTransportResolution,
} from "./transport-selector.ts";
import { DEFAULT_PIPECAT_WS_URL, type PipelineMode, type PipecatSessionHandlers } from "./pipecat-session.ts";
import type { LiveSessionHandlers } from "./live-session.ts";
import { LiveSpeakerGain } from "./speaker-gain.ts";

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
});
