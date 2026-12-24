import assert from "node:assert/strict";
import { test } from "node:test";
import { SpeakCaptureRecovery } from "./speak-capture-recovery.ts";

function fixture() {
  let failStop = true, failList = false;
  const calls = [0, 0];
  const tracks = [0, 1].map(index => ({ stop() { calls[index]++; if (index === 0 && failStop) throw Error("failure"); } }));
  const stream = { getTracks() { if (failList) throw Error("list failure"); return tracks; } } as unknown as MediaStream;
  return { calls, stream, allowStop() { failStop = false; }, failList() { failList = true; }, allowList() { failList = false; } };
}

test("failed shutdown retains only failed tracks and blocks replacement capture", async () => {
  const manager = new SpeakCaptureRecovery(), f = fixture();
  assert.equal((await manager.open(async () => ({ ok: true, stream: f.stream }))).ok, true);
  assert.equal(manager.stop(), false); assert.deepEqual(f.calls, [1, 1]);
  assert.equal(manager.snapshot().pendingTracks, 1);
  assert.equal((await manager.open(async () => ({ ok: true, stream: f.stream }))).ok, false);
  f.allowStop(); assert.equal(manager.stop(), true); assert.deepEqual(f.calls, [2, 1]);
});

test("late permission after cancellation is stopped, retained on failure and cannot restart", async () => {
  const manager = new SpeakCaptureRecovery(), f = fixture();
  let resolve!: (value: { ok: true; stream: MediaStream }) => void;
  const pending = manager.open(() => new Promise(r => { resolve = r; }));
  assert.equal(manager.snapshot().opening, true); assert.equal(manager.stop(), true);
  assert.equal((await manager.open(async () => ({ ok: true, stream: f.stream }))).ok, false);
  resolve({ ok: true, stream: f.stream }); assert.equal((await pending).ok, false);
  assert.deepEqual(f.calls, [1, 1]); assert.equal(manager.snapshot().shutdownUnconfirmed, true);
  f.allowStop(); assert.equal(manager.stop(), true);
});

test("failed enumeration remains unconfirmed until a later retry can enumerate", async () => {
  const manager = new SpeakCaptureRecovery(), f = fixture(); f.failList();
  await manager.open(async () => ({ ok: true, stream: f.stream }));
  assert.equal(manager.stop(), false); assert.equal(manager.snapshot().pendingTracks, null);
  f.allowList(); f.allowStop(); assert.equal(manager.stop(), true); assert.deepEqual(f.calls, [1, 1]);
});

test("remounted observers learn about late failures and cannot interfere with cleanup", async () => {
  const manager = new SpeakCaptureRecovery(), f = fixture();
  const unsubscribe = manager.subscribe(() => {}); unsubscribe();
  const notices: boolean[] = []; manager.subscribe(state => notices.push(state.shutdownUnconfirmed));
  manager.subscribe(state => { if (state.shutdownUnconfirmed) throw Error("bad view"); });
  await manager.open(async () => ({ ok: true, stream: f.stream }));
  assert.equal(manager.stop(), false); assert.ok(notices.includes(true)); assert.deepEqual(f.calls, [1, 1]);
  f.allowStop(); assert.equal(manager.stop(), true); assert.equal(notices.at(-1), false);
});
