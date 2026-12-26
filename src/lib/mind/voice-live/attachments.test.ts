import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  beginFrame,
  buildVisionFallbackPrompt,
  createFrameGate,
  createScreenFrameDispatcher,
  createScreenShareController,
  dispatchAskSubmit,
  dispatchDictateToggle,
  dispatchStartSpeak,
  ensureLiveSession,
  isLivePhaseReadyForSend,
  dispatchTextFileAttachment,
  dispatchVideoAttachment,
  isScreenFramePhaseReady,
  SCREEN_FRAME_PROMPT,
  dispatchVisionAttachment,
  endFrame,
  extOf,
  MAX_ATTACH_MIME_CHARS,
  MAX_ATTACH_NAME_CHARS,
  REALTIME_NATIVE_INPUT_IMAGE,
  runVisionFallback,
  validateAttachment,
} from "./attachments.ts";
import { VoiceTransportController } from "./transport-selector.ts";

describe("live-voice attachments", () => {
  it("validates photo/video/text and rejects junk/huge", () => {
    assert.equal(validateAttachment({ name: "a.jpg", type: "image/jpeg", size: 100 }, "photo").ok, true);
    assert.equal(validateAttachment({ name: "a.mp4", type: "video/mp4", size: 100 }, "video").ok, true);
    assert.equal(validateAttachment({ name: "notes.md", type: "text/markdown", size: 40 }, "files").ok, true);
    assert.equal(validateAttachment({ name: "x.bin", type: "application/octet-stream", size: 40 }, "files").ok, false);
    assert.equal(validateAttachment({ name: "big.jpg", type: "image/jpeg", size: 9_000_000 }, "photo").ok, false);
  });

  it("frame gate drops extras while one send is in flight", () => {
    const g = createFrameGate();
    assert.equal(beginFrame(g), true);
    assert.equal(beginFrame(g), false);
    assert.equal(g.dropped, 1);
    endFrame(g);
    assert.equal(beginFrame(g), true);
  });

  it("documents that realtime native input_image is unsupported", () => {
    assert.equal(REALTIME_NATIVE_INPUT_IMAGE, false);
  });

  it("dispatchVisionAttachment sends exactly one live turn without double-sending caption", () => {
    const sentTexts: string[] = [];
    const imageHooks: Array<{ jpeg: string; caption: string | undefined }> = [];
    const chatAttachments: Array<{ text: string; name: string }> = [];
    const notices: string[] = [];

    const res = dispatchVisionAttachment({
      jpegBase64: "ZmFrZS1qcGVn",
      caption: "Camera snapshot",
      analysis: "A whiteboard with latency numbers.",
      sendText: (text) => {
        sentTexts.push(text);
        return true;
      },
      attachImageContext: (jpeg, caption) => {
        imageHooks.push({ jpeg, caption });
        return { native: false, captionSent: false, note: "fallback" };
      },
      onChatAttachText: (text, name) => chatAttachments.push({ text, name }),
      onNotice: (msg) => notices.push(msg),
    });

    assert.equal(res.deliveredTo, "live");
    assert.equal(res.captionSent, true);
    assert.equal(
      res.prompt,
      buildVisionFallbackPrompt("Camera snapshot", "A whiteboard with latency numbers."),
    );
    assert.equal(sentTexts.length, 1, "must send only one text turn into live voice");
    assert.equal(sentTexts[0], res.prompt);
    assert.deepEqual(imageHooks, [{ jpeg: "ZmFrZS1qcGVn", caption: undefined }]);
    assert.equal(chatAttachments.length, 0);
    assert.equal(notices.length, 0);
  });

  it("dispatchVisionAttachment integrates with VoiceTransportController without duplicate turns on Pipecat and xAI Realtime, and falls back to chat while connecting/off", async () => {
    const pipecatSent: string[] = [];
    let pipecatPhase: "off" | "connecting" | "listening" = "off";
    let pipecatActive = false;

    const xaiSent: string[] = [];
    let xaiOpen = false;
    let xaiActive = false;

    const ctrl = new VoiceTransportController(
      {},
      {
        pipelineMode: "pipecat",
        createPipecatSession: () => ({
          get isActive() {
            return pipecatActive;
          },
          get phase() {
            return pipecatPhase;
          },
          async start() {
            pipecatActive = true;
            pipecatPhase = "connecting";
          },
          stop() {
            pipecatActive = false;
            pipecatPhase = "off";
          },
          sendText(text: string) {
            if (pipecatPhase !== "listening") return false;
            pipecatSent.push(text);
            return true;
          },
          sendBargeIn() {
            return null;
          },
          setMuted() {},
          setPipelineMode() {},
          setWireSampleRate() {
            return true;
          },
          notifyLocalSpeechStarted() {},
          speaker: {
            muted: false,
            volume: 1,
            toggleMute: () => false,
            setVolume: (v: number) => v,
            dispose: () => {},
          } as never,
        }),
        createXaiSession: () => ({
          get isActive() {
            return xaiActive;
          },
          get lastTranscript() {
            return "";
          },
          speaker: {
            muted: false,
            volume: 1,
            toggleMute: () => false,
            setVolume: (v: number) => v,
            dispose: () => {},
          } as never,
          async start() {
            xaiActive = true;
            xaiOpen = true;
          },
          async pressMic() {},
          toggleMute() {},
          sendText(text: string) {
            if (!xaiOpen) return false;
            xaiSent.push(text);
            return true;
          },
          attachImageContext(_jpeg: string, caption?: string) {
            const trimmed = caption?.trim();
            if (trimmed) {
              const captionSent = xaiOpen ? (xaiSent.push(`(Attached image) ${trimmed}`), true) : false;
              return { native: false, captionSent, note: "fallback" };
            }
            return { native: false, captionSent: false, note: "fallback" };
          },
          end() {
            xaiActive = false;
            xaiOpen = false;
          },
        }),
      },
    );

    const chatFallback: Array<{ text: string; name: string }> = [];
    const notices: string[] = [];

    // 1. Inactive -> falls back to chat
    const offRes = dispatchVisionAttachment({
      jpegBase64: "img0",
      caption: "Off photo",
      analysis: "Summary 0",
      sendText: (t) => ctrl.sendText(t),
      attachImageContext: (b64, c) => ctrl.attachImageContext(b64, c),
      onChatAttachText: (text, name) => chatFallback.push({ text, name }),
      onNotice: (m) => notices.push(m),
    });
    assert.equal(offRes.deliveredTo, "chat");
    assert.equal(pipecatSent.length, 0);
    assert.equal(chatFallback.length, 1);

    // 2. Active but connecting (e.g. handshake / 1013 retry backoff) -> falls back to chat cleanly
    await ctrl.start();
    const connRes = dispatchVisionAttachment({
      jpegBase64: "img1",
      caption: "Connecting photo",
      analysis: "Summary 1",
      sendText: (t) => ctrl.sendText(t),
      attachImageContext: (b64, c) => ctrl.attachImageContext(b64, c),
      onChatAttachText: (text, name) => chatFallback.push({ text, name }),
      onNotice: (m) => notices.push(m),
    });
    assert.equal(connRes.deliveredTo, "chat");
    assert.equal(pipecatSent.length, 0);
    assert.equal(chatFallback.length, 2);

    // 3. Listening on Pipecat -> delivers exactly 1 turn (no duplicate "(Attached image) ...")
    pipecatPhase = "listening";
    const liveRes = dispatchVisionAttachment({
      jpegBase64: "img2",
      caption: "Photo: board.jpg",
      analysis: "Architecture diagram",
      sendText: (t) => ctrl.sendText(t),
      attachImageContext: (b64, c) => ctrl.attachImageContext(b64, c),
      onChatAttachText: (text, name) => chatFallback.push({ text, name }),
      onNotice: (m) => notices.push(m),
    });
    assert.equal(liveRes.deliveredTo, "live");
    assert.equal(liveRes.captionSent, true);
    assert.deepEqual(pipecatSent, ["Photo: board.jpg\nVision summary: Architecture diagram"]);
    assert.equal(chatFallback.length, 2);

    // 4. Switch to xAI Realtime -> delivers exactly 1 turn (no duplicate "(Attached image) ...")
    await ctrl.setPipelineMode("xai_realtime");
    const xaiRes = dispatchVisionAttachment({
      jpegBase64: "img3",
      caption: "Camera snapshot",
      analysis: "Desk setup",
      sendText: (t) => ctrl.sendText(t),
      attachImageContext: (b64, c) => ctrl.attachImageContext(b64, c),
      onChatAttachText: (text, name) => chatFallback.push({ text, name }),
      onNotice: (m) => notices.push(m),
    });
    assert.equal(xaiRes.deliveredTo, "live");
    assert.equal(xaiRes.captionSent, true);
    assert.deepEqual(xaiSent, ["Camera snapshot\nVision summary: Desk setup"]);

    ctrl.end();
    assert.equal(ctrl.isActive, false);
  });

  it("dispatchTextFileAttachment falls back to chat when live session is connecting or off instead of silently dropping", () => {
    const sent: string[] = [];
    const chat: Array<{ text: string; name: string }> = [];
    const notices: string[] = [];

    // 1. Live active & open -> delivered to live
    const r1 = dispatchTextFileAttachment({
      fileName: "notes.md",
      text: "hello",
      liveActive: true,
      sendText: (t) => {
        sent.push(t);
        return true;
      },
      onChatAttachText: (text, name) => chat.push({ text, name }),
      onNotice: (m) => notices.push(m),
    });
    assert.equal(r1.deliveredTo, "live");
    assert.equal(sent.length, 1);
    assert.equal(chat.length, 0);
    assert.match(notices[0], /into the live session/);

    // 2. Live active but connecting / 1013 backoff (sendText returns false) -> chat fallback, not dropped
    const r2 = dispatchTextFileAttachment({
      fileName: "spec.txt",
      text: "details",
      liveActive: true,
      sendText: () => false,
      onChatAttachText: (text, name) => chat.push({ text, name }),
      onNotice: (m) => notices.push(m),
    });
    assert.equal(r2.deliveredTo, "chat");
    assert.equal(chat.length, 1);
    assert.equal(chat[0].name, "spec.txt");
    assert.match(notices[1], /still connecting/);

    // 3. Live off -> chat fallback
    const r3 = dispatchTextFileAttachment({
      fileName: "log.txt",
      text: "line1",
      liveActive: false,
      sendText: () => true,
      onChatAttachText: (text, name) => chat.push({ text, name }),
      onNotice: (m) => notices.push(m),
    });
    assert.equal(r3.deliveredTo, "chat");
    assert.equal(chat.length, 2);
    assert.equal(chat[1].name, "log.txt");
    assert.match(notices[2], /live was off/);
  });

  it("createScreenFrameDispatcher guards connecting/1013/busy phases, avoids stale active closures, dedupes static frames, and enforces FrameGate", () => {
    let active = false;
    let phase: "off" | "connecting" | "reconnecting" | "listening" | "user_speaking" | "thinking" | "assistant_speaking" | "muted" | "error" = "off";
    let transportReady = false;
    const sent: string[] = [];
    const attached: Array<{ jpeg: string; caption: string | undefined }> = [];

    const dispatcher = createScreenFrameDispatcher({
      getLiveState: () => ({ active, phase }),
      sendText: (text) => {
        if (!transportReady) return false;
        sent.push(text);
        return true;
      },
      attachImageContext: (jpeg, caption) => {
        attached.push({ jpeg, caption });
        return { native: false, captionSent: false, note: "fallback" };
      },
    });

    // Ready phase predicate
    assert.equal(isScreenFramePhaseReady("listening"), true);
    assert.equal(isScreenFramePhaseReady("muted"), true);
    for (const busy of ["off", "connecting", "reconnecting", "user_speaking", "thinking", "assistant_speaking", "interrupted", "error"] as const) {
      assert.equal(isScreenFramePhaseReady(busy), false);
    }

    // 1. Empty frame or inactive session -> skipped
    assert.deepEqual(dispatcher.dispatch(""), { sent: false, reason: "empty", dropped: 0 });
    assert.deepEqual(dispatcher.dispatch("frameA"), { sent: false, reason: "inactive", dropped: 0 });

    // 2. Live starts after dispatcher was created (no stale closure!), but still connecting / 1013 reconnecting -> phase_busy
    active = true;
    phase = "connecting";
    assert.deepEqual(dispatcher.dispatch("frameA"), { sent: false, reason: "phase_busy", dropped: 0 });
    phase = "reconnecting";
    assert.deepEqual(dispatcher.dispatch("frameA"), { sent: false, reason: "phase_busy", dropped: 0 });

    // 3. Active turn phases (user_speaking, thinking, assistant_speaking) -> phase_busy (never interrupts speak path)
    phase = "assistant_speaking";
    assert.deepEqual(dispatcher.dispatch("frameA"), { sent: false, reason: "phase_busy", dropped: 0 });
    phase = "thinking";
    assert.deepEqual(dispatcher.dispatch("frameA"), { sent: false, reason: "phase_busy", dropped: 0 });
    assert.equal(sent.length, 0);

    // 4. Listening, but transport temporarily rejects sendText -> send_failed and does NOT poison dedupe cache
    phase = "listening";
    transportReady = false;
    assert.deepEqual(dispatcher.dispatch("frameA"), { sent: false, reason: "send_failed", dropped: 0 });
    assert.equal(sent.length, 0);

    // 5. Transport opens -> frameA now succeeds once, passes JPEG to attachImageContext without caption
    transportReady = true;
    assert.deepEqual(dispatcher.dispatch("frameA"), { sent: true, dropped: 0 });
    assert.deepEqual(sent, [SCREEN_FRAME_PROMPT]);
    assert.deepEqual(attached, [{ jpeg: "frameA", caption: undefined }]);

    // 6. Static screen (same base64) -> deduped as unchanged
    assert.deepEqual(dispatcher.dispatch("frameA"), { sent: false, reason: "unchanged", dropped: 0 });
    assert.equal(sent.length, 1);

    // 7. FrameGate contention -> dropped count increments
    dispatcher.gate.inflight = true;
    assert.deepEqual(dispatcher.dispatch("frameB"), { sent: false, reason: "inflight", dropped: 1 });
    dispatcher.gate.inflight = false;

    // 8. Muted mic while sharing screen with new frame -> succeeds
    phase = "muted";
    assert.deepEqual(dispatcher.dispatch("frameB"), { sent: true, dropped: 1 });
    assert.equal(sent.length, 2);
    assert.deepEqual(attached[1], { jpeg: "frameB", caption: undefined });

    // 9. Reset clears dedupe cache
    dispatcher.reset();
    assert.deepEqual(dispatcher.dispatch("frameB"), { sent: true, dropped: 1 });
    assert.equal(sent.length, 3);
  });

  it("ensureLiveSession avoids blind 50ms races, double-pressMic during connecting/1013, and stale multi-frame closures", async () => {
    for (const ready of ["listening", "muted", "user_speaking", "thinking", "assistant_speaking", "interrupted"] as const) {
      assert.equal(isLivePhaseReadyForSend(ready), true);
    }
    for (const notReady of ["off", "error", "connecting", "reconnecting"] as const) {
      assert.equal(isLivePhaseReadyForSend(notReady), false);
    }

    let pressCount = 0;
    const rAlready = await ensureLiveSession({
      getLiveState: () => ({ active: true, phase: "listening" }),
      pressMic: () => { pressCount++; },
      sleep: async () => {},
    });
    assert.deepEqual(rAlready, { ok: true, status: "already_ready", phase: "listening", started: false });
    assert.equal(pressCount, 0);

    let active = false;
    let phase: "off" | "connecting" | "reconnecting" | "listening" | "error" = "off";
    let overlayStopped = 0;
    let clock = 0;
    let polls = 0;
    const rStart = await ensureLiveSession({
      getLiveState: () => ({ active, phase }),
      pressMic: () => {
        pressCount++;
        active = true;
        phase = "connecting";
      },
      isOverlayMicOpen: () => true,
      stopOverlayMic: () => { overlayStopped++; },
      timeoutMs: 500,
      pollMs: 25,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        polls++;
        if (polls >= 3) phase = "listening";
      },
    });
    assert.deepEqual(rStart, { ok: true, status: "ready", phase: "listening", started: true });
    assert.equal(pressCount, 1);
    assert.equal(overlayStopped, 1);

    // Subsequent video frames see liveStateRef already ready and never pressMic again
    const rFrame2 = await ensureLiveSession({
      getLiveState: () => ({ active, phase }),
      pressMic: () => { pressCount++; },
      sleep: async () => {},
    });
    assert.deepEqual(rFrame2, { ok: true, status: "already_ready", phase: "listening", started: false });
    assert.equal(pressCount, 1);

    // Already in 1013 reconnecting backoff -> does NOT call pressMic
    active = true;
    phase = "reconnecting";
    clock = 0;
    let reconnPolls = 0;
    const rReconn = await ensureLiveSession({
      getLiveState: () => ({ active, phase }),
      pressMic: () => { pressCount++; },
      timeoutMs: 200,
      pollMs: 25,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        reconnPolls++;
        if (reconnPolls === 2) phase = "listening";
      },
    });
    assert.deepEqual(rReconn, { ok: true, status: "ready", phase: "listening", started: false });
    assert.equal(pressCount, 1);

    // Still connecting at timeout -> ok:true, status:"connecting"
    active = true;
    phase = "reconnecting";
    clock = 0;
    const rTimeout = await ensureLiveSession({
      getLiveState: () => ({ active, phase }),
      pressMic: () => { pressCount++; },
      timeoutMs: 60,
      pollMs: 25,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
    });
    assert.deepEqual(rTimeout, { ok: true, status: "connecting", phase: "reconnecting", started: false });

    // Start fails (connecting -> error/off) -> ok:false, status:"failed"
    active = false;
    phase = "off";
    clock = 0;
    let failPolls = 0;
    const rFail = await ensureLiveSession({
      getLiveState: () => ({ active, phase }),
      pressMic: () => {
        pressCount++;
        active = true;
        phase = "connecting";
      },
      timeoutMs: 500,
      pollMs: 25,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        failPolls++;
        if (failPolls === 1) {
          active = false;
          phase = "error";
        }
      },
    });
    assert.deepEqual(rFail, { ok: false, status: "failed", phase: "error", started: true });
    assert.equal(pressCount, 2);
  });

  it("dispatchAskSubmit routes live vs chat cleanly across listening, connecting, 1013 reconnecting, send_failed, and missing chat", () => {
    const liveSent: string[] = [];
    const chatSent: string[] = [];
    const notices: string[] = [];
    const errors: string[] = [];
    let cleared = 0;

    assert.deepEqual(
      dispatchAskSubmit({
        rawText: "   ",
        active: true,
        phase: "listening",
        sendText: (t) => { liveSent.push(t); return true; },
        onChatSend: (t) => chatSent.push(t),
        clearAsk: () => { cleared++; },
      }),
      { outcome: "empty" },
    );
    assert.equal(cleared, 0);

    assert.deepEqual(
      dispatchAskSubmit({
        rawText: "  check latency  ",
        active: true,
        phase: "listening",
        sendText: (t) => { liveSent.push(t); return true; },
        onChatSend: (t) => chatSent.push(t),
        clearAsk: () => { cleared++; },
        onNotice: (m) => notices.push(m),
      }),
      { outcome: "live", text: "check latency" },
    );
    assert.deepEqual(liveSent, ["check latency"]);
    assert.equal(cleared, 1);

    assert.deepEqual(
      dispatchAskSubmit({
        rawText: "hello during connect",
        active: true,
        phase: "connecting",
        sendText: () => true,
        onChatSend: (t) => chatSent.push(t),
        clearAsk: () => { cleared++; },
        onNotice: (m) => notices.push(m),
      }),
      { outcome: "chat", text: "hello during connect", reason: "connecting" },
    );
    assert.match(notices[1], /still connecting/);

    assert.deepEqual(
      dispatchAskSubmit({
        rawText: "hello during 1013",
        active: true,
        phase: "reconnecting",
        sendText: () => true,
        onChatSend: (t) => chatSent.push(t),
        clearAsk: () => { cleared++; },
        onNotice: (m) => notices.push(m),
      }),
      { outcome: "chat", text: "hello during 1013", reason: "reconnecting" },
    );
    assert.match(notices[2], /reconnecting/);

    assert.deepEqual(
      dispatchAskSubmit({
        rawText: "fallback turn",
        active: true,
        phase: "listening",
        sendText: () => false,
        onChatSend: (t) => chatSent.push(t),
        clearAsk: () => { cleared++; },
        onError: (m) => errors.push(m),
      }),
      { outcome: "chat", text: "fallback turn", reason: "send_failed" },
    );
    assert.deepEqual(chatSent, ["hello during connect", "hello during 1013", "fallback turn"]);
    assert.match(errors[0], /Sending via chat instead/);
    assert.equal(cleared, 4);

    assert.deepEqual(
      dispatchAskSubmit({
        rawText: "keep my draft",
        active: false,
        phase: "off",
        sendText: () => false,
        clearAsk: () => { cleared++; },
        onError: (m) => errors.push(m),
      }),
      { outcome: "unavailable", text: "keep my draft", reason: "inactive" },
    );
    assert.equal(cleared, 4);
    assert.match(errors[1], /Chat send is unavailable/);
  });
  it("dispatchStartSpeak never toggles mute during connecting/1013 reconnecting and stops overlay mic first", () => {
    let pressed = 0;
    let overlayStopped = 0;
    const notices: string[] = [];

    // Off + dictating -> stops overlay mic once and starts live
    assert.deepEqual(
      dispatchStartSpeak({
        active: false,
        phase: "off",
        dictating: true,
        isOverlayMicOpen: () => true,
        stopOverlayMic: () => { overlayStopped++; },
        pressMic: () => { pressed++; },
        onNotice: (m) => notices.push(m),
      }),
      { action: "started" },
    );
    assert.equal(overlayStopped, 1);
    assert.equal(pressed, 1);

    // Connecting -> does NOT call pressMic (no accidental mute toggle)
    assert.deepEqual(
      dispatchStartSpeak({
        active: true,
        phase: "connecting",
        pressMic: () => { pressed++; },
        onNotice: (m) => notices.push(m),
      }),
      { action: "already_connecting" },
    );
    assert.equal(pressed, 1);
    assert.match(notices[0], /already connecting/);

    // 1013 reconnecting -> does NOT call pressMic (no accidental mute toggle)
    assert.deepEqual(
      dispatchStartSpeak({
        active: true,
        phase: "reconnecting",
        pressMic: () => { pressed++; },
        onNotice: (m) => notices.push(m),
      }),
      { action: "already_reconnecting" },
    );
    assert.equal(pressed, 1);
    assert.match(notices[1], /reconnecting/);

    // Already active -> no-op
    assert.deepEqual(
      dispatchStartSpeak({
        active: true,
        phase: "listening",
        pressMic: () => { pressed++; },
      }),
      { action: "already_active" },
    );
    assert.equal(pressed, 1);
  });

  it("dispatchDictateToggle blocks dictation during active, connecting/1013 reconnecting, or occupied live voice", () => {
    let toggled = 0;
    const notices: string[] = [];

    assert.deepEqual(
      dispatchDictateToggle({
        active: false,
        phase: "reconnecting",
        onDictateToggle: () => { toggled++; },
        onNotice: (m) => notices.push(m),
      }),
      { allowed: false, reason: "live_connecting" },
    );
    assert.deepEqual(
      dispatchDictateToggle({
        active: true,
        phase: "listening",
        onDictateToggle: () => { toggled++; },
        onNotice: (m) => notices.push(m),
      }),
      { allowed: false, reason: "live_active" },
    );
    assert.deepEqual(
      dispatchDictateToggle({
        active: false,
        phase: "off",
        isLiveOccupied: () => true,
        onDictateToggle: () => { toggled++; },
        onNotice: (m) => notices.push(m),
      }),
      { allowed: false, reason: "live_occupied" },
    );
    assert.equal(toggled, 0);
    assert.equal(notices.length, 3);

    assert.deepEqual(
      dispatchDictateToggle({
        active: false,
        phase: "off",
        isLiveOccupied: () => false,
        onDictateToggle: () => { toggled++; },
      }),
      { allowed: true },
    );
    assert.equal(toggled, 1);
  });

  it("dispatchVideoAttachment caps at 3 frames, aborts on unmount/supersede, and stops if user ends live mid-loop", async () => {
    // 1. Empty frames -> aborted: true, reason: empty
    const emptyRes = await dispatchVideoAttachment({
      fileName: "empty.mp4",
      frames: [],
      isCancelled: () => false,
      getLiveActive: () => true,
      pushFrame: async () => {
        throw new Error("should not push");
      },
    });
    assert.deepEqual(emptyRes, { sent: 0, aborted: true, reason: "empty" });

    // 2. Cancelled before frame 0 (e.g. unmounted while sampling) -> no notice, no push
    const notices0: string[] = [];
    const cancelledRes = await dispatchVideoAttachment({
      fileName: "clip.mp4",
      frames: ["f1", "f2"],
      isCancelled: () => true,
      getLiveActive: () => true,
      pushFrame: async () => {
        throw new Error("should not push");
      },
      onNotice: (m) => notices0.push(m),
    });
    assert.deepEqual(cancelledRes, { sent: 0, aborted: true, reason: "cancelled" });
    assert.deepEqual(notices0, []);

    // 3. Happy path with 5 frames -> caps at 3 frames
    const pushed: Array<{ frame: string; caption: string }> = [];
    const notices1: string[] = [];
    const okRes = await dispatchVideoAttachment({
      fileName: "demo.mp4",
      frames: ["f1", "f2", "f3", "f4", "f5"],
      isCancelled: () => false,
      getLiveActive: () => true,
      pushFrame: async (frame, caption) => {
        pushed.push({ frame, caption });
      },
      onNotice: (m) => notices1.push(m),
    });
    assert.deepEqual(okRes, { sent: 3, aborted: false });
    assert.equal(pushed.length, 3);
    assert.deepEqual(
      pushed.map((p) => p.frame),
      ["f1", "f2", "f3"],
    );
    assert.equal(pushed[0].caption, "Video frame from demo.mp4");
    assert.equal(notices1[0], "Sampled 5 video frame(s).");

    // 4. User ends live call mid-loop after frame 1 started live -> aborts without restarting live on frame 2
    let activeChecks = 0;
    const pushedHangup: string[] = [];
    const noticesHangup: string[] = [];
    const hangupRes = await dispatchVideoAttachment({
      fileName: "hangup.mp4",
      frames: ["a", "b", "c"],
      isCancelled: () => false,
      getLiveActive: () => {
        activeChecks += 1;
        // Check 1 (initial): false; Check 2 (after frame 0 push): true (frame 0 started live); Check 3 (before frame 1): false (user ended live)
        return activeChecks === 2;
      },
      pushFrame: async (frame) => {
        pushedHangup.push(frame);
      },
      onNotice: (m) => noticesHangup.push(m),
    });
    assert.deepEqual(hangupRes, { sent: 1, aborted: true, reason: "live_ended" });
    assert.deepEqual(pushedHangup, ["a"]);
    assert.match(noticesHangup[1], /Stopped sending remaining video frames/);

    // 5. Unmount / superseding upload mid-loop after frame 1 -> aborts cleanly
    let cancelled = false;
    const pushedCancel: string[] = [];
    const cancelMidRes = await dispatchVideoAttachment({
      fileName: "unmount.mp4",
      frames: ["x", "y", "z"],
      isCancelled: () => cancelled,
      getLiveActive: () => true,
      pushFrame: async (frame) => {
        pushedCancel.push(frame);
        cancelled = true;
      },
    });
    assert.deepEqual(cancelMidRes, { sent: 1, aborted: true, reason: "cancelled" });
    assert.deepEqual(pushedCancel, ["x"]);
  });

  it("createScreenShareController stops leaked tracks on concurrent toggle, endEverything stop, unmount dispose, and stream error", async () => {
    const makeFakeStream = () => {
      let stopped = 0;
      const endedListeners: Array<() => void> = [];
      return {
        get stopped() {
          return stopped;
        },
        fireEnded() {
          for (const fn of endedListeners) fn();
        },
        getTracks: () => [{ stop: () => { stopped += 1; } }],
        getVideoTracks: () => [
          {
            stop: () => { stopped += 1; },
            addEventListener: (_type: "ended", fn: () => void) => {
              endedListeners.push(fn);
            },
          },
        ],
      };
    };

    // 1. Concurrent double-click while openScreenStream() is awaiting cancels & stops tracks without starting a second capture
    let resolveOpen!: (v: { ok: true; stream: ReturnType<typeof makeFakeStream> }) => void;
    let openCalls = 0;
    let startFrameCalls = 0;
    const screenStates: boolean[] = [];
    const ctrl1 = createScreenShareController({
      openScreenStream: () => {
        openCalls += 1;
        return new Promise((r) => {
          resolveOpen = r;
        });
      },
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      startFrameStream: async () => {
        startFrameCalls += 1;
        return { stop: () => {} };
      },
      onScreenOnChange: (on) => screenStates.push(on),
    });

    const firstToggle = ctrl1.toggle();
    assert.equal(ctrl1.isStarting(), true);
    const secondToggle = await ctrl1.toggle();
    assert.deepEqual(secondToggle, { status: "stopped" });
    assert.equal(openCalls, 1);

    const stream1 = makeFakeStream();
    resolveOpen({ ok: true, stream: stream1 });
    assert.deepEqual(await firstToggle, { status: "cancelled" });
    assert.equal(stream1.stopped, 1);
    assert.equal(startFrameCalls, 0);
    assert.deepEqual(screenStates, [false]);

    // 2. Unmount (dispose) while ensureLive() is awaiting stops tracks and emits no post-dispose state changes
    let resolveEnsure!: (v: { ok: true; status: "ready"; phase: "listening"; started: true }) => void;
    const stream2 = makeFakeStream();
    const screenStates2: boolean[] = [];
    const ctrl2 = createScreenShareController({
      openScreenStream: async () => ({ ok: true, stream: stream2 }),
      getLiveActive: () => false,
      ensureLive: () => new Promise((r) => { resolveEnsure = r; }),
      startFrameStream: async () => ({ stop: () => {} }),
      onScreenOnChange: (on) => screenStates2.push(on),
    });
    const toggle2 = ctrl2.toggle();
    await Promise.resolve();
    ctrl2.dispose();
    resolveEnsure({ ok: true, status: "ready", phase: "listening", started: true });
    assert.deepEqual(await toggle2, { status: "cancelled" });
    assert.equal(stream2.stopped, 1);
    assert.deepEqual(screenStates2, []);

    // 3. Unmount (dispose) while startFrameStream() is awaiting stops both handle and stream tracks
    let resolveHandle!: (h: { stop: () => void }) => void;
    const stream3 = makeFakeStream();
    let handleStopped = 0;
    const ctrl3 = createScreenShareController({
      openScreenStream: async () => ({ ok: true, stream: stream3 }),
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      startFrameStream: () => new Promise((r) => { resolveHandle = r; }),
      onScreenOnChange: () => {},
    });
    const toggle3 = ctrl3.toggle();
    await Promise.resolve();
    ctrl3.dispose();
    resolveHandle({ stop: () => { handleStopped += 1; } });
    assert.deepEqual(await toggle3, { status: "cancelled" });
    assert.equal(handleStopped, 1);
    assert.equal(stream3.stopped, 1);

    // 4. startFrameStream() throwing cleans up stream tracks & reports error
    const stream4 = makeFakeStream();
    const errors4: string[] = [];
    const ctrl4 = createScreenShareController({
      openScreenStream: async () => ({ ok: true, stream: stream4 }),
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      startFrameStream: async () => { throw new Error("canvas init failed"); },
      onScreenOnChange: () => {},
      onError: (m) => errors4.push(m),
    });
    assert.deepEqual(await ctrl4.toggle(), { status: "stream_failed", error: "canvas init failed" });
    assert.equal(stream4.stopped, 1);
    assert.deepEqual(errors4, ["canvas init failed"]);

    // 5. Happy path + track ended event turns screen off cleanly
    const stream5 = makeFakeStream();
    let handle5Stopped = 0;
    const states5: boolean[] = [];
    const ctrl5 = createScreenShareController({
      openScreenStream: async () => ({ ok: true, stream: stream5 }),
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      startFrameStream: async () => ({ stop: () => { handle5Stopped += 1; } }),
      onScreenOnChange: (on) => states5.push(on),
    });
    assert.deepEqual(await ctrl5.toggle(), { status: "started" });
    assert.equal(ctrl5.isActive(), true);
    stream5.fireEnded();
    assert.equal(ctrl5.isActive(), false);
    assert.equal(handle5Stopped, 1);
    assert.deepEqual(states5, [true, false]);
  });

  it("runVisionFallback aborts before start, after ensureLive, and after analyzeImage without leaking sends or API calls", async () => {
    // 1. Cancelled before start -> never calls ensureLive, analyzeImage, or sendText
    let calls = 0;
    const r0 = await runVisionFallback({
      jpegBase64: "abc",
      caption: "Camera snapshot",
      isCancelled: () => true,
      getLiveActive: () => false,
      ensureLive: async () => { calls += 1; return { ok: true, status: "ready", phase: "listening", started: true }; },
      analyzeImage: async () => { calls += 1; return "ok"; },
      sendText: () => { calls += 1; return true; },
    });
    assert.deepEqual(r0, { status: "cancelled", stage: "before_start" });
    assert.equal(calls, 0);

    // 2. Cancelled while ensureLive is awaiting -> skips analyzeImage & dispatch
    let cancelled2 = false;
    let analyzed2 = 0;
    let sent2 = 0;
    const r1 = await runVisionFallback({
      jpegBase64: "abc",
      caption: "Camera snapshot",
      isCancelled: () => cancelled2,
      getLiveActive: () => false,
      ensureLive: async () => {
        cancelled2 = true;
        return { ok: true, status: "ready", phase: "listening", started: true };
      },
      analyzeImage: async () => { analyzed2 += 1; return "desc"; },
      sendText: () => { sent2 += 1; return true; },
    });
    assert.deepEqual(r1, { status: "cancelled", stage: "after_ensure_live" });
    assert.equal(analyzed2, 0);
    assert.equal(sent2, 0);

    // 3. ensureLive fails with no chat fallback -> skips wasted analyzeImage call
    let analyzed3 = 0;
    const r2 = await runVisionFallback({
      jpegBase64: "abc",
      caption: "Photo: test.jpg",
      isCancelled: () => false,
      getLiveActive: () => false,
      ensureLive: async () => ({ ok: false, status: "failed", phase: "error", started: true }),
      analyzeImage: async () => { analyzed3 += 1; return "desc"; },
      sendText: () => true,
    });
    assert.deepEqual(r2, { status: "live_failed" });
    assert.equal(analyzed3, 0);

    // 4. Cancelled while analyzeImage is awaiting (e.g. user hung up / unmounted) -> skips dispatchVisionAttachment
    let cancelled4 = false;
    let sent4 = 0;
    let attached4 = 0;
    const r3 = await runVisionFallback({
      jpegBase64: "abc",
      caption: "Photo: test.jpg",
      isCancelled: () => cancelled4,
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      analyzeImage: async () => {
        cancelled4 = true;
        return "A whiteboard diagram";
      },
      sendText: () => { sent4 += 1; return true; },
      attachImageContext: () => { attached4 += 1; return true; },
    });
    assert.deepEqual(r3, { status: "cancelled", stage: "after_analyze" });
    assert.equal(sent4, 0);
    assert.equal(attached4, 0);

    // 5. Happy path dispatches vision attachment once
    const sent5: string[] = [];
    const attached5: string[] = [];
    const r4 = await runVisionFallback({
      jpegBase64: "jpeg-data",
      caption: "Camera snapshot",
      isCancelled: () => false,
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      analyzeImage: async () => "Coffee mug on desk",
      sendText: (t) => { sent5.push(t); return true; },
      attachImageContext: (j, c) => { attached5.push(j); assert.equal(c, undefined); return true; },
    });
    assert.equal(r4.status, "dispatched");
    assert.equal(sent5.length, 1);
    assert.match(sent5[0], /Coffee mug on desk/);
    assert.deepEqual(attached5, ["jpeg-data"]);
  });

  it("hardens extOf, validateAttachment, FrameGate, and buildVisionFallbackPrompt against NaN/MIME-params/malformed inputs", () => {
    // extOf handles dotfiles, paths, trailing whitespace, and non-strings
    assert.equal(extOf(".gitignore"), "");
    assert.equal(extOf("/tmp/folder.v1/photo.PNG "), ".png");
    assert.equal(extOf(null as unknown as string), "");

    // validateAttachment rejects NaN/Infinity/non-number size instead of bypassing <= 0 and > MAX_ATTACH_BYTES
    for (const badSize of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 0, "100" as unknown as number]) {
      const r = validateAttachment({ name: "photo.jpg", type: "image/jpeg", size: badSize }, "photo");
      assert.equal(r.ok, false);
    }
    // MIME parameters and whitespace normalize cleanly
    const jsonMime = validateAttachment({ name: "payload", type: " application/json; charset=utf-8 ", size: 128 }, "files");
    assert.equal(jsonMime.ok, true);
    if (jsonMime.ok) {
      assert.equal(jsonMime.kind, "text");
      assert.equal(jsonMime.mime, "application/json");
    }
    // Non-string name/type do not throw
    const nonStr = validateAttachment({ name: null as unknown as string, type: undefined as unknown as string, size: 128 }, "photo");
    assert.equal(nonStr.ok, false);

    // FrameGate guards nullish gate and non-finite dropped counter
    assert.equal(beginFrame(null as unknown as ReturnType<typeof createFrameGate>), false);
    assert.doesNotThrow(() => endFrame(null as unknown as ReturnType<typeof createFrameGate>));
    const poisonedGate = { inflight: true, dropped: Number.NaN };
    assert.equal(beginFrame(poisonedGate), false);
    assert.equal(poisonedGate.dropped, 1);

    // buildVisionFallbackPrompt guards non-strings and omits whitespace-only analysis
    assert.equal(
      buildVisionFallbackPrompt(null as unknown as string, "   "),
      "Describe this attached image briefly for the live conversation.",
    );
    assert.equal(
      buildVisionFallbackPrompt("  Look here  ", "  A mug  "),
      "Look here\nVision summary: A mug",
    );
  });

  it("hardens ensureLiveSession, dispatchAskSubmit, dispatchVideoAttachment, and createScreenShareController against NaN/rejections", async () => {
    // ensureLiveSession does not loop infinitely on NaN/Infinity timeoutMs or pollMs
    let ticks = 0;
    const ens = await ensureLiveSession({
      getLiveState: () => ({ active: false, phase: "connecting" }),
      pressMic: () => {},
      timeoutMs: Number.NaN,
      pollMs: Number.NaN,
      now: () => {
        ticks += 500;
        return ticks;
      },
      sleep: async () => {},
    });
    assert.equal(ens.status, "connecting");
    assert.ok(ticks < 10_000);

    // dispatchAskSubmit handles non-string rawText without throwing
    assert.deepEqual(
      dispatchAskSubmit({
        rawText: null as unknown as string,
        active: true,
        phase: "listening",
        sendText: () => true,
      }),
      { outcome: "empty" },
    );

    // dispatchVideoAttachment handles non-array frames and NaN maxFrames
    assert.deepEqual(
      await dispatchVideoAttachment({
        fileName: "clip.mp4",
        frames: null as unknown as string[],
        isCancelled: () => false,
        getLiveActive: () => true,
        pushFrame: async () => {},
      }),
      { sent: 0, aborted: true, reason: "empty" },
    );
    const sentFrames: string[] = [];
    const vid = await dispatchVideoAttachment({
      fileName: "clip.mp4",
      frames: ["f1", "f2", "f3", "f4"],
      maxFrames: Number.NaN,
      isCancelled: () => false,
      getLiveActive: () => true,
      pushFrame: async (f) => {
        sentFrames.push(f);
      },
    });
    assert.deepEqual(vid, { sent: 3, aborted: false });
    assert.deepEqual(sentFrames, ["f1", "f2", "f3"]);

    // createScreenShareController resets starting on openScreenStream() rejection
    const errors: string[] = [];
    const ctrl1 = createScreenShareController({
      openScreenStream: async () => {
        throw new Error("Permission dismissed");
      },
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      startFrameStream: async () => ({ stop() {} }),
      onScreenOnChange: () => {},
      onError: (m) => errors.push(m),
    });
    const r1 = await ctrl1.toggle();
    assert.deepEqual(r1, { status: "open_failed", error: "Permission dismissed" });
    assert.equal(ctrl1.isStarting(), false);
    assert.deepEqual(errors, ["Permission dismissed"]);

    // createScreenShareController stops tracks and resets starting if ensureLive() rejects
    let tracksStopped = 0;
    let screenOn = true;
    const ctrl2 = createScreenShareController({
      openScreenStream: async () => ({
        ok: true,
        stream: {
          getTracks: () => [{ stop: () => { tracksStopped += 1; } }],
          getVideoTracks: () => [],
        },
      }),
      getLiveActive: () => false,
      ensureLive: async () => {
        throw new Error("Live bootstrap crashed");
      },
      startFrameStream: async () => ({ stop() {} }),
      onScreenOnChange: (on) => { screenOn = on; },
    });
    const r2 = await ctrl2.toggle();
    assert.deepEqual(r2, { status: "live_failed", error: "Live bootstrap crashed" });
    assert.equal(tracksStopped, 1);
    assert.equal(ctrl2.isStarting(), false);

    // stop() still notifies onScreenOnChange(false) when handle.stop() throws
    const ctrl3 = createScreenShareController({
      openScreenStream: async () => ({
        ok: true,
        stream: {
          getTracks: () => [{ stop() {} }],
          getVideoTracks: () => [],
        },
      }),
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      startFrameStream: async () => ({
        stop() {
          throw new Error("handle teardown failed");
        },
      }),
      onScreenOnChange: (on) => { screenOn = on; },
    });
    assert.deepEqual(await ctrl3.toggle(), { status: "started" });
    assert.equal(screenOn, true);
    assert.doesNotThrow(() => ctrl3.stop());
    assert.equal(screenOn, false);
  });

  it("createScreenShareController.rearm() restores toggling after StrictMode dispose without reviving pre-dispose starts", async () => {
    let screenOn: boolean | null = null;
    let stopped = 0;
    const ctrl = createScreenShareController({
      openScreenStream: async () => ({
        ok: true,
        stream: {
          getTracks: () => [{ stop: () => { stopped++; } }],
          getVideoTracks: () => [],
        },
      }),
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      startFrameStream: async () => ({ stop: () => { stopped++; } }),
      onScreenOnChange: (on) => { screenOn = on; },
    });

    ctrl.dispose();
    assert.deepEqual(await ctrl.toggle(), { status: "cancelled" });

    ctrl.rearm();
    assert.deepEqual(await ctrl.toggle(), { status: "started" });
    assert.equal(screenOn, true);
    assert.deepEqual(await ctrl.toggle(), { status: "stopped" });
    assert.equal(screenOn, false);
    assert.ok(stopped >= 1);
  });

  it("createScreenShareController stops stream tracks when cancelled handle.stop() throws and detaches ended listener on stop/dispose", async () => {
    let resolveStart!: (h: { stop(): void }) => void;
    let tracksStopped = 0;
    const ctrlCancel = createScreenShareController({
      openScreenStream: async () => ({
        ok: true,
        stream: {
          getTracks: () => [{ stop: () => { tracksStopped += 1; } }],
          getVideoTracks: () => [],
        },
      }),
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      startFrameStream: () => new Promise<{ stop(): void }>((r) => { resolveStart = r; }),
      onScreenOnChange: () => {},
    });

    const togglePromise = ctrlCancel.toggle();
    await new Promise((r) => setTimeout(r, 0));
    ctrlCancel.stop();
    resolveStart({
      stop() {
        throw new Error("late handle stop boom");
      },
    });
    assert.deepEqual(await togglePromise, { status: "cancelled" });
    assert.equal(tracksStopped, 1, "stream tracks must still be stopped when cancelled handle.stop() throws");

    // Listener detach on stop() and resilience against throwing getVideoTracks()
    const added: Array<() => void> = [];
    const removed: Array<() => void> = [];
    const ctrlListen = createScreenShareController({
      openScreenStream: async () => ({
        ok: true,
        stream: {
          getTracks: () => [{ stop() {} }],
          getVideoTracks: () => [
            {
              stop() {},
              addEventListener(_type, fn) { added.push(fn); },
              removeEventListener(_type, fn) { removed.push(fn); },
            },
          ],
        },
      }),
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      startFrameStream: async () => ({ stop() {} }),
      onScreenOnChange: () => {},
    });
    assert.deepEqual(await ctrlListen.toggle(), { status: "started" });
    assert.equal(added.length, 1);
    ctrlListen.stop();
    assert.equal(removed.length, 1);
    assert.equal(removed[0], added[0], "stop() must detach the exact ended listener");

    // Throwing getVideoTracks() must not reject toggle() after start
    const ctrlBadTracks = createScreenShareController({
      openScreenStream: async () => ({
        ok: true,
        stream: {
          getTracks: () => { throw new Error("getTracks boom"); },
          getVideoTracks: () => { throw new Error("getVideoTracks boom"); },
        },
      }),
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      startFrameStream: async () => ({ stop() {} }),
      onScreenOnChange: () => {},
    });
    assert.deepEqual(await ctrlBadTracks.toggle(), { status: "started" });
    assert.doesNotThrow(() => ctrlBadTracks.stop());
  });

  it("runVisionFallback handles ensureLive() rejection cleanly and forwards fileName to chat fallback", async () => {
    // Without chat fallback -> returns live_failed instead of unhandled rejection
    const failed = await runVisionFallback({
      jpegBase64: "ZmFrZQ==",
      caption: "Photo",
      isCancelled: () => false,
      getLiveActive: () => false,
      ensureLive: async () => { throw new Error("ensureLive crashed"); },
      analyzeImage: async () => "should not run",
      sendText: () => false,
    });
    assert.deepEqual(failed, { status: "live_failed" });

    // With chat fallback -> degrades to chat attachment with forwarded fileName
    const chatCalls: Array<{ text: string; name: string }> = [];
    const fallback = await runVisionFallback({
      jpegBase64: "ZmFrZQ==",
      caption: "Photo",
      fileName: "whiteboard.jpg",
      isCancelled: () => false,
      getLiveActive: () => false,
      ensureLive: async () => { throw new Error("ensureLive crashed"); },
      analyzeImage: async () => "Diagram of speak path",
      sendText: () => false,
      onChatAttachText: (text, name) => chatCalls.push({ text, name }),
    });
    assert.equal(fallback.status, "dispatched");
    if (fallback.status === "dispatched") {
      assert.equal(fallback.result.deliveredTo, "chat");
    }
    assert.equal(chatCalls.length, 1);
    assert.equal(chatCalls[0].name, "whiteboard.jpg");
  });

  it("createScreenFrameDispatcher isolates non-fatal attachImageContext throws after sendText succeeds", () => {
    const sent: string[] = [];
    const dispatcher = createScreenFrameDispatcher({
      getLiveState: () => ({ active: true, phase: "listening" }),
      sendText: (t) => { sent.push(t); return true; },
      attachImageContext: () => { throw new Error("hook boom"); },
    });
    const res = dispatcher.dispatch("ZnJhbWUx");
    assert.deepEqual(res, { sent: true, dropped: 0 });
    assert.equal(sent.length, 1);
    assert.equal(dispatcher.gate.inflight, false);
    // Identical consecutive frame is still deduplicated
    assert.deepEqual(dispatcher.dispatch("ZnJhbWUx"), { sent: false, reason: "unchanged", dropped: 0 });
  });

  it("hardens attachments against hostile getters, BiDi/control spoofing, empty MIME subtypes, throwing sendText, and NaN clocks (Cycle 672)", async () => {
    // BiDi/control chars stripped in extOf and validateAttachment
    assert.equal(extOf("report\u202e\u0000.PNG"), ".png");
    const validSanitized = validateAttachment(
      { name: "photo\u202e\u0007.jpg", type: "image/jpeg", size: 512 },
      "photo",
    );
    assert.equal(validSanitized.ok, true);
    if (validSanitized.ok) assert.equal(validSanitized.name, "photo.jpg");

    // Empty MIME subtype (e.g. "image/", "video/", "text/") does not pass without matching extension
    assert.equal(validateAttachment({ name: "blob.bin", type: "image/", size: 100 }, "photo").ok, false);
    assert.equal(validateAttachment({ name: "blob.bin", type: "video/", size: 100 }, "video").ok, false);
    assert.equal(validateAttachment({ name: "blob.bin", type: "text/", size: 100 }, "files").ok, false);

    // Unknown attachment kind rejected instead of falling through to files
    assert.equal(
      validateAttachment({ name: "notes.txt", type: "text/plain", size: 100 }, "unknown" as unknown as "files").ok,
      false,
    );

    // Hostile getter & array file input fail safe
    const hostileFile = Object.defineProperty({}, "size", {
      get() {
        throw new Error("boom");
      },
    }) as unknown as { name: string; type: string; size: number };
    assert.equal(validateAttachment(hostileFile, "photo").ok, false);
    assert.equal(validateAttachment([] as unknown as { name: string; type: string; size: number }, "photo").ok, false);

    // FrameGate rejects arrays and repairs corrupted negative/NaN dropped count
    assert.equal(beginFrame([] as unknown as FrameGate), false);
    const badGate = { inflight: true, dropped: -5 } as FrameGate;
    assert.equal(beginFrame(badGate), false);
    assert.equal(badGate.dropped, 1);

    // Throwing sendText falls back cleanly to chat in vision, text-file, ask-submit, and screen-frame dispatchers
    const chatFallbacks: string[] = [];
    const visRes = dispatchVisionAttachment({
      jpegBase64: "abc",
      caption: "look",
      analysis: "a chart",
      sendText: () => {
        throw new Error("ws closed");
      },
      onChatAttachText: (text) => chatFallbacks.push(text),
    });
    assert.equal(visRes.deliveredTo, "chat");
    assert.equal(chatFallbacks.length, 1);

    const textRes = dispatchTextFileAttachment({
      fileName: "bad\u202e.txt",
      text: "hello",
      liveActive: true,
      sendText: () => {
        throw new Error("ws closed");
      },
      onChatAttachText: (text, name) => chatFallbacks.push(`${name}:${text}`),
    });
    assert.equal(textRes.deliveredTo, "chat");
    assert.ok(textRes.payload.startsWith("Attached file bad.txt:\nhello"));

    const askRes = dispatchAskSubmit({
      rawText: "ping",
      active: true,
      phase: "listening",
      sendText: () => {
        throw new Error("ws closed");
      },
      onChatSend: (t) => chatFallbacks.push(t),
    });
    assert.equal(askRes.outcome, "chat");
    if (askRes.outcome === "chat") assert.equal(askRes.reason, "send_failed");

    const screenDisp = createScreenFrameDispatcher({
      getLiveState: () => ({ active: true, phase: "listening" }),
      sendText: () => {
        throw new Error("ws closed");
      },
    });
    assert.deepEqual(screenDisp.dispatch("   "), { sent: false, reason: "empty", dropped: 0 });
    assert.deepEqual(screenDisp.dispatch("frame-1"), { sent: false, reason: "send_failed", dropped: 0 });
    assert.equal(screenDisp.gate.inflight, false);

    // ensureLiveSession breaks cleanly instead of infinite-looping when now() returns NaN
    const nanClockRes = await ensureLiveSession({
      getLiveState: () => ({ active: false, phase: "connecting" }),
      pressMic: () => {},
      timeoutMs: 500,
      pollMs: 1,
      now: () => Number.NaN,
    });
    assert.equal(nanClockRes.status, "connecting");
  });
  it("hardens FrameGate, isLivePhaseReadyForSend, vision/video sanitization, ensureLiveSession null/clock, and re-entrant screen-share cancel (Cycle 693)", async () => {
    // Frozen FrameGate fails closed without throwing
    const frozenGate = Object.freeze({ inflight: false, dropped: 0 }) as FrameGate;
    assert.equal(beginFrame(frozenGate), false);
    assert.doesNotThrow(() => endFrame(frozenGate));

    const frozenBusy = Object.freeze({ inflight: true, dropped: 2 }) as FrameGate;
    assert.equal(beginFrame(frozenBusy), false);

    // isLivePhaseReadyForSend uses allowlist and rejects malformed/unknown phases
    assert.equal(isLivePhaseReadyForSend(undefined as unknown as LiveVoicePhase), false);
    assert.equal(isLivePhaseReadyForSend("" as unknown as LiveVoicePhase), false);
    assert.equal(isLivePhaseReadyForSend("unknown_phase" as unknown as LiveVoicePhase), false);
    assert.equal(isLivePhaseReadyForSend("listening"), true);
    assert.equal(isLivePhaseReadyForSend("muted"), true);

    // dispatchVisionAttachment sanitizes fileName on chat fallback and isolates attachImageContext throws
    const chatNames: string[] = [];
    const visFallback = dispatchVisionAttachment({
      jpegBase64: "abc",
      caption: "check",
      analysis: "ok",
      fileName: "spoof\u202e\n.jpg",
      sendText: () => false,
      onChatAttachText: (_t, name) => chatNames.push(name),
    });
    assert.equal(visFallback.deliveredTo, "chat");
    assert.deepEqual(chatNames, ["spoof.jpg"]);

    const visLive = dispatchVisionAttachment({
      jpegBase64: "abc",
      caption: "check",
      analysis: "ok",
      sendText: () => true,
      attachImageContext: () => {
        throw new Error("hook failed");
      },
    });
    assert.equal(visLive.deliveredTo, "live");

    // ensureLiveSession tolerates nullish/throwing getLiveState and backwards clock jumps
    const nullStateRes = await ensureLiveSession({
      getLiveState: () => null as unknown as { active: boolean; phase: LiveVoicePhase },
      pressMic: () => {},
      timeoutMs: 20,
      pollMs: 5,
      sleep: async () => {},
      now: (() => {
        let t = 1000;
        return () => {
          t += 30;
          return t;
        };
      })(),
    });
    assert.equal(nullStateRes.ok, false);
    assert.equal(nullStateRes.status, "failed");

    let clockCalls = 0;
    const backwardsRes = await ensureLiveSession({
      getLiveState: () => ({ active: false, phase: "connecting" }),
      pressMic: () => {},
      timeoutMs: 50,
      pollMs: 10,
      sleep: async () => {},
      now: () => {
        clockCalls += 1;
        if (clockCalls === 1) return 10_000;
        if (clockCalls === 2) return 100; // backwards jump
        return 100 + clockCalls * 30;
      },
    });
    assert.equal(backwardsRes.status, "connecting");
    assert.ok(clockCalls <= 5, "should resync deadline after backwards clock jump");

    // dispatchVideoAttachment sanitizes fileName and skips blank/non-string frames
    const pushed: Array<{ frame: string; caption: string }> = [];
    const vidRes = await dispatchVideoAttachment({
      fileName: "clip\u202e\r\n.mp4",
      frames: ["   ", "frame-a", "" as string, "frame-b"],
      maxFrames: 4,
      isCancelled: () => false,
      getLiveActive: () => true,
      pushFrame: async (frame, caption) => {
        pushed.push({ frame, caption });
      },
    });
    assert.equal(vidRes.aborted, false);
    assert.equal(vidRes.sent, 2);
    assert.deepEqual(pushed, [
      { frame: "frame-a", caption: "Video frame from clip.mp4" },
      { frame: "frame-b", caption: "Video frame from clip.mp4" },
    ]);

    // createScreenShareController does not leak ended listener if onScreenOnChange(true) re-entrantly stops
    let addedEnded = 0;
    let handleStopped = 0;
    let ctrlRef: ReturnType<typeof createScreenShareController> | null = null;
    ctrlRef = createScreenShareController({
      openScreenStream: async () => ({
        ok: true as const,
        stream: {
          getTracks: () => [{ stop: () => {} }],
          getVideoTracks: () => [
            {
              stop: () => {},
              addEventListener: () => {
                addedEnded += 1;
              },
            },
          ],
        },
      }),
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      startFrameStream: async () => ({
        stop: () => {
          handleStopped += 1;
        },
      }),
      onScreenOnChange: (on) => {
        if (on) ctrlRef?.stop();
      },
    });
    const reentrantRes = await ctrlRef.toggle();
    assert.equal(reentrantRes.status, "cancelled");
    assert.equal(handleStopped, 1);
    assert.equal(addedEnded, 0);
  });

  it("single-reads flipping getters, bounds polls/track teardown, and freezes result snapshots (Cycle 706)", async () => {
    // 1. validateAttachment returns frozen snapshots
    const validImg = validateAttachment({ name: "pic.png", type: "image/png", size: 128 }, "photo");
    assert.equal(validImg.ok, true);
    assert.equal(Object.isFrozen(validImg), true);
    const badFile = validateAttachment({ name: "empty.png", type: "image/png", size: 0 }, "photo");
    assert.equal(badFile.ok, false);
    assert.equal(Object.isFrozen(badFile), true);

    // 2. beginFrame single-reads flipping gate.dropped getter
    let droppedReads = 0;
    let storedDropped = 0;
    const flippingGate = {
      inflight: true,
      get dropped() {
        droppedReads += 1;
        return droppedReads === 1 ? 2 : Number.NaN;
      },
      set dropped(v: number) {
        storedDropped = v;
      },
    } as unknown as FrameGate;
    assert.equal(beginFrame(flippingGate), false);
    assert.equal(droppedReads, 1);
    assert.equal(storedDropped, 3);

    // 3. dispatchTextFileAttachment single-reads flipping liveActive getter & freezes result
    let liveActiveReads = 0;
    const notices: string[] = [];
    const textRes = dispatchTextFileAttachment({
      fileName: "notes.txt",
      text: "hello",
      get liveActive() {
        liveActiveReads += 1;
        return liveActiveReads === 1;
      },
      sendText: () => false,
      onChatAttachText: () => {},
      onNotice: (m) => notices.push(m),
    });
    assert.equal(liveActiveReads, 1);
    assert.equal(textRes.deliveredTo, "chat");
    assert.equal(Object.isFrozen(textRes), true);
    assert.match(notices[0] ?? "", /still connecting/);

    // 4. dispatchAskSubmit single-reads flipping phase getter & freezes result
    let phaseReads = 0;
    const askRes = dispatchAskSubmit({
      rawText: "hi",
      active: false,
      get phase() {
        phaseReads += 1;
        return (phaseReads === 1 ? "reconnecting" : "off") as "reconnecting";
      },
      sendText: () => false,
      onChatSend: () => {},
    });
    assert.equal(phaseReads, 1);
    assert.equal(askRes.outcome, "chat");
    if (askRes.outcome === "chat") assert.equal(askRes.reason, "reconnecting");
    assert.equal(Object.isFrozen(askRes), true);

    // 5. dispatchStartSpeak & dispatchDictateToggle freeze results
    const startRes = dispatchStartSpeak({ active: false, phase: "connecting", pressMic: () => {} });
    assert.equal(startRes.action, "already_connecting");
    assert.equal(Object.isFrozen(startRes), true);
    const dictRes = dispatchDictateToggle({ active: true, phase: "listening" });
    assert.equal(dictRes.allowed, false);
    assert.equal(Object.isFrozen(dictRes), true);

    // 6. dispatchVideoAttachment single-reads flipping frames getter & freezes result
    let framesReads = 0;
    const vidRes = await dispatchVideoAttachment({
      fileName: "clip.mp4",
      get frames() {
        framesReads += 1;
        return framesReads === 1 ? ["f1"] : [];
      },
      isCancelled: () => false,
      getLiveActive: () => true,
      pushFrame: async () => {},
    });
    assert.equal(framesReads, 1);
    assert.equal(vidRes.sent, 1);
    assert.equal(Object.isFrozen(vidRes), true);

    // 7. ensureLiveSession bounds polling even if now() is frozen
    let sleepCalls = 0;
    const ensureRes = await ensureLiveSession({
      getLiveState: () => ({ active: false, phase: "connecting" }),
      pressMic: () => {},
      timeoutMs: 1000,
      pollMs: 1,
      now: () => 100,
      sleep: async () => {
        sleepCalls += 1;
      },
    });
    assert.equal(ensureRes.status, "connecting");
    assert.equal(Object.isFrozen(ensureRes), true);
    assert.equal(sleepCalls, 10_000);

    // 8. createScreenShareController single-reads stream.getTracks & bounds track stops to 64
    let stoppedCount = 0;
    let getTracksReads = 0;
    const manyTracks = Array.from({ length: 100 }, () => ({
      stop() {
        stoppedCount += 1;
      },
    }));
    const hostileStream = {
      get getTracks() {
        getTracksReads += 1;
        if (getTracksReads === 1) return () => manyTracks;
        throw new Error("second read exploded");
      },
      getVideoTracks: () => [],
    };
    const ctrl = createScreenShareController({
      openScreenStream: async () => ({ ok: true as const, stream: hostileStream }),
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      startFrameStream: async () => ({ stop: () => {} }),
      onScreenOnChange: () => {},
    });
    const togglePromise = ctrl.toggle();
    ctrl.stop();
    const toggleRes = await togglePromise;
    assert.equal(toggleRes.status, "cancelled");
    assert.equal(Object.isFrozen(toggleRes), true);
    assert.equal(getTracksReads, 1);
    assert.equal(stoppedCount, 64);

    // 9. runVisionFallback & createScreenFrameDispatcher freeze results
    const dispatcher = createScreenFrameDispatcher({
      getLiveState: () => ({ active: true, phase: "listening" }),
      sendText: () => true,
    });
    const frameRes = dispatcher.dispatch("abc");
    assert.equal(frameRes.sent, true);
    assert.equal(Object.isFrozen(frameRes), true);

    const visionRes = await runVisionFallback({
      jpegBase64: "abc",
      caption: "look",
      isCancelled: () => true,
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      analyzeImage: async () => "ok",
      sendText: () => true,
    });
    assert.equal(visionRes.status, "cancelled");
    assert.equal(Object.isFrozen(visionRes), true);
  });

  it("bounds attachment name/MIME inputs and enforces strict boolean flags (Cycle 760)", async () => {
    const hugeName = "a".repeat(MAX_ATTACH_NAME_CHARS + 16) + ".jpg";
    assert.equal(extOf(hugeName), "");
    const hugeNamePhoto = validateAttachment({ name: hugeName, type: "image/jpeg", size: 128 }, "photo");
    assert.equal(hugeNamePhoto.ok, true);
    if (hugeNamePhoto.ok) {
      assert.equal(hugeNamePhoto.name, "photo.jpg");
    }

    const hugeMime = "image/" + "x".repeat(MAX_ATTACH_MIME_CHARS + 16);
    const hugeMimeRes = validateAttachment({ name: "noext", type: hugeMime, size: 128 }, "photo");
    assert.equal(hugeMimeRes.ok, false);

    // Non-boolean truthy dictating must NOT trigger stopOverlayMic
    let stoppedOverlay = 0;
    let startedMic = 0;
    const speakRes = dispatchStartSpeak({
      active: false,
      phase: "idle",
      dictating: "false" as unknown as boolean,
      stopOverlayMic: () => {
        stoppedOverlay += 1;
      },
      pressMic: () => {
        startedMic += 1;
      },
    });
    assert.equal(speakRes.action, "started");
    assert.equal(stoppedOverlay, 0);
    assert.equal(startedMic, 1);

    // Non-boolean truthy realtimeNativeInputImage must NOT suppress fallback notice
    const notices: string[] = [];
    const visionRes = await runVisionFallback({
      jpegBase64: "abc",
      caption: "look",
      isCancelled: () => false,
      getLiveActive: () => true,
      ensureLive: async () => ({ ok: true, status: "already_ready", phase: "listening", started: false }),
      analyzeImage: async () => "desk",
      sendText: () => true,
      onNotice: (m) => notices.push(m),
      realtimeNativeInputImage: "true" as unknown as boolean,
    });
    assert.equal(visionRes.status, "dispatched");
    assert.equal(notices.some((n) => n.includes("Realtime ignores input_image")), true);

    // Non-boolean truthy getLiveActive in dispatchVideoAttachment must NOT count as live-active
    let pushed = 0;
    const vidRes = await dispatchVideoAttachment({
      frames: ["f1", "f2"],
      fileName: "clip.mp4",
      isCancelled: () => false,
      getLiveActive: () => "yes" as unknown as boolean,
      pushFrame: async () => {
        pushed += 1;
      },
    });
    assert.equal(vidRes.aborted, false);
    assert.equal(pushed, 2);
  });
});
