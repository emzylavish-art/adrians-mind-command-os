import assert from "node:assert/strict";
import { test } from "node:test";
import { TaskCaptureRecovery } from "./task-capture-recovery.ts";

function fixture() {
  let failStop = true, failList = false;
  const calls = [0, 0];
  const tracks = [0, 1].map(index => ({ stop() { calls[index]++; if (index === 0 && failStop) throw Error("stop failure"); } }));
  const stream = { getTracks() { if (failList) throw Error("enumeration failure"); return tracks; } } as unknown as MediaStream;
  return { stream, calls, allowStop: () => { failStop = false; }, failList: () => { failList = true; }, allowList: () => { failList = false; } };
}

test("failed stop attempts every track, retains the failure and blocks replacement", async () => {
  const manager = new TaskCaptureRecovery(), f = fixture();
  assert.equal((await manager.open(async () => f.stream)).ok, true);
  const result = await manager.release(f.stream);
  assert.equal(result.ok, false); assert.deepEqual(f.calls, [1, 1]);
  assert.equal(manager.snapshot().pendingTracks, 1); assert.equal(manager.blocked(), true);
  assert.equal((await manager.open(async () => f.stream)).ok, false);
  f.allowStop(); assert.equal((await manager.retry()).ok, true); assert.deepEqual(f.calls, [2, 1]);
});

test("delayed permission after cancel retains failure for a later view", async () => {
  const manager = new TaskCaptureRecovery(), f = fixture();
  let resolve!: (stream: MediaStream) => void;
  const pending = manager.open(() => new Promise(r => { resolve = r; }));
  manager.cancelPending(); assert.equal(manager.blocked(), true);
  resolve(f.stream); assert.equal((await pending).ok, false);
  assert.deepEqual(f.calls, [1, 1]); assert.equal(manager.snapshot().pendingStreams, 1);
  const notices: number[] = []; manager.subscribe(state => notices.push(state.pendingStreams));
  f.allowStop(); assert.equal((await manager.retry()).ok, true); assert.deepEqual(notices, [1, 0]);
});

test("enumeration failure is retained and recorder stop is attempted independently", async () => {
  const manager = new TaskCaptureRecovery(), f = fixture(); f.failList(); let stops = 0;
  await manager.open(async () => f.stream);
  assert.equal((await manager.release(f.stream, { stop: async () => { stops++; return null; } })).ok, false);
  assert.equal(stops, 1); assert.equal(manager.snapshot().pendingTracks, null);
  f.allowList(); f.allowStop(); assert.equal((await manager.retry()).ok, true); assert.deepEqual(f.calls, [1, 1]);
});

test("pending and failed recorder shutdown cannot be bypassed or lost across later cleanup", async () => {
  const manager = new TaskCaptureRecovery(), f = fixture(); f.allowStop();
  let reject!: (error: Error) => void, retry = false, calls = 0;
  const recorder = { stop: () => { calls++; return retry ? Promise.resolve("stopped") : new Promise((_resolve, fail) => { reject = fail; }); } };
  await manager.open(async () => f.stream);
  const pending = manager.release(f.stream, recorder); await Promise.resolve();
  assert.equal(manager.snapshot().recorderPending, true); assert.equal(manager.blocked(), true);
  const another = { stop: async () => "other" }; void manager.release(null, another);
  reject(Error("failure")); assert.equal((await pending).ok, false);
  assert.equal(manager.snapshot().recorderUnconfirmed, true); assert.equal(manager.blocked(), true);
  retry = true; assert.equal((await manager.retry()).ok, true); assert.equal(calls, 2); assert.equal(manager.blocked(), false);
});

test("track cleanup proceeds even if a subscriber throws", async () => {
  const manager = new TaskCaptureRecovery(), f = fixture(); f.allowStop();
  manager.subscribe(state => { if (state.active) throw Error("view failure"); });
  assert.equal((await manager.open(async () => f.stream)).ok, true);
  assert.equal((await manager.release()).ok, true); assert.deepEqual(f.calls, [1, 1]);
});
