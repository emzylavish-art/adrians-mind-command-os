import assert from "node:assert/strict";
import test from "node:test";
import { captureSpeakUtterance } from "./capture-utterance.ts";
import { speakCanRetry } from "./speak-failures.ts";

test("a busy microphone is not labeled missing and can be retried", async () => {
  const busy = await captureSpeakUtterance({
    getUserMedia: async () => { throw Object.assign(new Error("busy"), { name: "NotReadableError" }); },
  });
  assert.equal(busy.ok, false);
  if (busy.ok || "canceled" in busy) return;
  assert.equal(busy.code, "mic_busy");
  assert.doesNotMatch(busy.message, /No microphone was found/);
  assert.equal(speakCanRetry(busy.message), true);
  const missing = await captureSpeakUtterance({
    getUserMedia: async () => { throw Object.assign(new Error("missing"), { name: "NotFoundError" }); },
  });
  assert.equal(missing.ok, false);
  if (!missing.ok && !("canceled" in missing)) assert.equal(speakCanRetry(missing.message), false);
});

function fakeStream() {
  let released = 0;
  const stream = { getTracks: () => [{ stop: () => { released++; } }] } as unknown as MediaStream;
  return { stream, released: () => released };
}

function fakeRecorder(mode: "normal" | "throw" | "silent" | "error" | "start-throw", onStart?: () => void) {
  class Recorder {
    state = "inactive";
    mimeType = "audio/webm";
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    start() {
      if (mode === "start-throw") throw new Error("start failed");
      this.state = "recording";
      onStart?.();
      if (mode === "error") this.onerror?.();
    }
    stop() {
      if (mode === "throw") throw new Error("stop failed");
      this.state = "inactive";
      if (mode === "silent") return;
      this.ondataavailable?.({ data: new Blob([new Uint8Array(64)], { type: this.mimeType }) });
      this.onstop?.();
    }
  }
  return Recorder as unknown as new (stream: MediaStream, init?: MediaRecorderOptions) => MediaRecorder;
}

async function bounded<T>(promise: Promise<T>, ms = 1500): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("capture failed to settle")), ms);
    })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

test("cancel while permission is pending settles promptly and releases a late grant", async () => {
  const { stream, released } = fakeStream();
  const controller = new AbortController();
  let grant: (stream: MediaStream) => void = () => {};
  const result = captureSpeakUtterance({ signal: controller.signal,
    getUserMedia: () => new Promise<MediaStream>((resolve) => { grant = resolve; }) });
  controller.abort();
  assert.deepEqual(await bounded(result, 200), { ok: false, canceled: true, message: "Voice start canceled." });
  grant(stream);
  await Promise.resolve();
  assert.equal(released(), 1);
});

test("abort after recording begins releases tracks despite a missing stop event", async () => {
  const { stream, released } = fakeStream();
  const controller = new AbortController();
  let started: () => void = () => {};
  const recording = new Promise<void>((resolve) => { started = resolve; });
  const result = captureSpeakUtterance({ signal: controller.signal, maxMs: 10000,
    getUserMedia: async () => stream, MediaRecorder: fakeRecorder("silent", started) });
  await recording;
  controller.abort();
  assert.equal(released(), 1);
  assert.deepEqual(await bounded(result, 200), { ok: false, canceled: true, message: "Voice start canceled." });
});

test("recorder stop exception, missing stop event, recorder error and start failure all settle and release tracks", async () => {
  for (const mode of ["throw", "silent", "error", "start-throw"] as const) {
    const { stream, released } = fakeStream();
    const result = await bounded(captureSpeakUtterance({ maxMs: 5, getUserMedia: async () => stream,
      MediaRecorder: fakeRecorder(mode) }));
    assert.equal(result.ok, false, mode);
    if (!result.ok && !("canceled" in result)) assert.equal(result.code, "mic_unusable", mode);
    else assert.fail(mode);
    assert.equal(released(), 1, mode);
  }
});

test("successful bounded capture retains final audio and releases tracks once", async () => {
  const { stream, released } = fakeStream();
  const result = await bounded(captureSpeakUtterance({ maxMs: 5, getUserMedia: async () => stream,
    MediaRecorder: fakeRecorder("normal") }));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.mime, "audio/webm");
    assert.equal(Buffer.from(result.audioBase64, "base64").length, 64);
  }
  assert.equal(released(), 1);
});
