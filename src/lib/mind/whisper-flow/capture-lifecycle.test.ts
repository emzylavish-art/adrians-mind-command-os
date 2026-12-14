import assert from "node:assert/strict";
import { it } from "node:test";
import { createWhisperCapture } from "./capture.ts";

class Track extends EventTarget {
  stops = 0;
  stop() { this.stops++; }
}
class Recorder {
  static latest: Recorder;
  static failConstruction = false;
  static isTypeSupported() { return true; }
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((event: {data: Blob}) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    if (Recorder.failConstruction) throw Error("no recorder");
    Recorder.latest = this;
  }
  start() { this.state = "recording"; }
  stop() { this.state = "inactive"; }
  pause() { this.state = "paused"; }
  resume() { this.state = "recording"; }
  data() { this.ondataavailable?.({data: new Blob(["a".repeat(64)])}); }
}
function fixture() {
  const track = new Track();
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const originalRecorder = Object.getOwnPropertyDescriptor(globalThis, "MediaRecorder");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices: { getUserMedia: async () => stream } } });
  Object.defineProperty(globalThis, "MediaRecorder", { configurable: true, value: Recorder });
  return {track, stream, restore() {
    Recorder.failConstruction = false;
    if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
    else Reflect.deleteProperty(globalThis, "navigator");
    if (originalRecorder) Object.defineProperty(globalThis, "MediaRecorder", originalRecorder);
    else Reflect.deleteProperty(globalThis, "MediaRecorder");
  }};
}

it("releases microphone permission granted after cancellation", async () => {
  const f = fixture();
  try {
    const controller = new AbortController();
    let grant!: (stream: MediaStream) => void;
    const started = createWhisperCapture({ signal: controller.signal, getUserMedia: () => new Promise(resolve => { grant = resolve; }) });
    controller.abort();
    grant(f.stream);
    await assert.rejects(started, {name: "AbortError"});
    assert.equal(f.track.stops, 1);
  } finally { f.restore(); }
});

it("constructor failure releases acquired microphone tracks", async () => {
  const f = fixture();
  try {
    Recorder.failConstruction = true;
    await assert.rejects(createWhisperCapture(), /no recorder/);
    assert.equal(f.track.stops, 1);
  } finally { f.restore(); }
});

it("deduplicates stop and returns final data without emitting a second upload", async () => {
  const f = fixture();
  try {
    const emitted: number[] = [];
    const capture = await createWhisperCapture({onChunk: chunk => emitted.push(chunk.sequence)});
    await capture.start();
    Recorder.latest.data();
    const first = capture.stop();
    const second = capture.stop();
    assert.equal(first, second);
    Recorder.latest.data();
    Recorder.latest.onstop?.();
    const final = await first;
    assert.equal(final?.sequence, 2);
    assert.deepEqual(emitted, [1]);
    assert.equal(f.track.stops, 1);
    assert.equal(Recorder.latest.ondataavailable, null);
  } finally { f.restore(); }
});

it("cancel settles a pending stop without returning a transcript chunk", async () => {
  const f = fixture();
  try {
    const capture = await createWhisperCapture();
    await capture.start();
    const pending = capture.stop();
    capture.cancel();
    assert.equal(await pending, null);
    assert.equal(f.track.stops, 1);
    assert.equal(Recorder.latest.onstop, null);
  } finally { f.restore(); }
});

it("a recorder missing its stop event times out and releases the microphone", async () => {
  const f = fixture();
  try {
    const capture = await createWhisperCapture({ stopTimeoutMs: 5 });
    await capture.start();
    await assert.rejects(capture.stop(), /did not finish/);
    assert.equal(f.track.stops, 1);
  } finally { f.restore(); }
});
