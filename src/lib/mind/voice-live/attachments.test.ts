import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  beginFrame,
  buildVisionFallbackPrompt,
  createFrameGate,
  createScreenFrameDispatcher,
  dispatchTextFileAttachment,
  isScreenFramePhaseReady,
  SCREEN_FRAME_PROMPT,
  dispatchVisionAttachment,
  endFrame,
  REALTIME_NATIVE_INPUT_IMAGE,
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
});
