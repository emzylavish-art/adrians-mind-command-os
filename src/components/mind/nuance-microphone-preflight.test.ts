import assert from "node:assert/strict";
import { test } from "node:test";
import { NuanceMicrophonePreflight } from "./nuance-microphone-preflight.ts";

function fixture(options: { failStop?: boolean; failList?: boolean; missing?: boolean; failSettings?: boolean } = {}) {
  let failStop = options.failStop ?? false, failList = options.failList ?? false;
  const calls = [0, 0];
  const tracks = [0, 1].map(index => ({ readyState: "live", stop() { calls[index]++; if (index === 0 && failStop) throw Error("stop failed"); }, getSettings() { if (options.failSettings) throw Error("settings failed"); return { deviceId: "device" }; } }));
  const stream = { getAudioTracks: () => options.missing ? [] : [tracks[0]], getTracks() { if (failList) throw Error("list failed"); return tracks; } } as unknown as MediaStream;
  const devices = { getUserMedia: async () => stream };
  return { calls, devices, allowStop: () => { failStop = false; }, allowList: () => { failList = false; } };
}

test("failed track stop is retained while other tracks are attempted independently", async () => {
  const f = fixture({ failStop: true }), manager = new NuanceMicrophonePreflight();
  const states: boolean[] = []; const unsubscribe = manager.subscribe(state => states.push(state.pendingShutdown));
  assert.deepEqual(await manager.open(f.devices), { ok: true, deviceId: "device" });
  assert.equal(manager.release(), false); assert.deepEqual(f.calls, [1, 1]);
  assert.equal(manager.snapshot().pendingTracks, 1);
  assert.equal((await manager.open(f.devices)).ok, false);
  f.allowStop(); assert.equal(manager.release(), true); assert.deepEqual(f.calls, [2, 1]);
  assert.equal(manager.snapshot().pendingShutdown, false); assert.ok(states.includes(true)); unsubscribe();
});

test("track enumeration failure is retained and can be retried", async () => {
  const f = fixture({ failList: true }), manager = new NuanceMicrophonePreflight();
  assert.equal((await manager.open(f.devices)).ok, true); assert.equal(manager.release(), false);
  assert.equal(manager.snapshot().pendingTracks, null); assert.deepEqual(f.calls, [0, 0]);
  f.allowList(); assert.equal(manager.release(), true); assert.deepEqual(f.calls, [1, 1]);
});

test("invalid microphone and settings failure attempt cleanup, including other tracks", async () => {
  for (const options of [{ missing: true }, { failSettings: true }]) {
    const f = fixture(options), manager = new NuanceMicrophonePreflight();
    assert.equal((await manager.open(f.devices)).ok, false); assert.deepEqual(f.calls, [1, 1]);
    assert.equal(manager.snapshot().pendingShutdown, false);
  }
});

test("an unresolved permission request blocks another preflight", async () => {
  const f = fixture(), manager = new NuanceMicrophonePreflight();
  let resolve!: (stream: MediaStream) => void;
  const delayed = { getUserMedia: () => new Promise<MediaStream>(r => { resolve = r; }) };
  const pending = manager.open(delayed); assert.equal(manager.snapshot().opening, true);
  assert.equal((await manager.open(f.devices)).ok, false);
  resolve(await f.devices.getUserMedia()); assert.equal((await pending).ok, true);
  assert.equal(manager.release(), true); assert.equal(manager.snapshot().opening, false);
});

test("a failing subscriber cannot prevent another track cleanup or notification", async () => {
  const f = fixture(), manager = new NuanceMicrophonePreflight();
  let notices = 0; manager.subscribe(() => { notices++; });
  manager.subscribe(() => { if (notices > 1) throw Error("observer failure"); });
  assert.equal((await manager.open(f.devices)).ok, true); assert.equal(manager.release(), true);
  assert.deepEqual(f.calls, [1, 1]); assert.ok(notices > 1);
});
