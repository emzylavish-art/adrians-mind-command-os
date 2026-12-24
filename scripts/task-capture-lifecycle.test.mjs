import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { TaskCaptureRecovery } from "../src/lib/mind/task-capture-recovery.ts";
const stage = ts.createSourceFile("speak-stage.tsx", readFileSync(new URL("../src/components/mind/speak-stage.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const app = ts.createSourceFile("command-app.tsx", readFileSync(new URL("../src/components/mind/command-app.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function bind(source, name, context) { let node; function visit(n) { if (ts.isFunctionDeclaration(n) && n.name?.text === name) node = n; if (!node) ts.forEachChild(n, visit); } visit(source); assert.ok(node); const code = ts.transpileModule(`const target = ${node.getText(source)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText; return new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context)); }
function fixture() {
  let stopFails = true, resolve; const calls = [0, 0];
  const tracks = [0, 1].map(index => ({ stop: () => { calls[index]++; if (index === 0 && stopFails) throw Error("stop failed"); } }));
  const stream = { getTracks: () => tracks }; const permission = new Promise(r => { resolve = r; });
  const manager = new TaskCaptureRecovery(); let handed = 0, closed = 0, notice = "";
  const context = { taskCaptureRecovery: manager, speechCutRef: { current: false }, recordingPending: false, props: { recording: false, live: false, halted: false, onClose: () => { closed++; } }, connecting: false, mediaGeneration: { current: 0 }, setRecordingPending: () => {}, setNotice: value => { notice = value; }, stopSelectedForTransition: () => true, navigator: { mediaDevices: { getUserMedia: () => permission } }, openRef: { current: true }, keepRef: { current: () => { handed++; } } };
  return { context, manager, stream, calls, resolve, allow: () => { stopFails = false; }, state: () => ({ handed, closed, notice }) };
}

test("actual recording callback rejects late permission after close and retains failed shutdown", async () => {
  const f = fixture(), start = bind(stage, "startRecording", f.context); const pending = start();
  f.context.openRef.current = false; f.context.mediaGeneration.current++; f.manager.cancelPending(); f.resolve(f.stream); await pending;
  assert.deepEqual(f.calls, [1, 1]); assert.equal(f.manager.snapshot().pendingTracks, 1); assert.equal(f.state().handed, 0); assert.equal(f.state().closed, 0);
  f.allow(); assert.equal((await f.manager.retry()).ok, true);
});

test("actual recording callback stops an acquired stream when recorder handoff throws", async () => {
  const f = fixture(); f.context.keepRef.current = () => { throw Error("startup failed"); };
  const pending = bind(stage, "startRecording", f.context)(); f.resolve(f.stream); await pending;
  assert.deepEqual(f.calls, [1, 1]); assert.match(f.state().notice, /could not start/); assert.equal(f.manager.blocked(), true);
  f.allow(); await f.manager.retry();
});

test("actual recorder handoff does not publish a stream if the recorder fails to start", () => {
  const f = fixture(), refs = { current: null }; let released = 0;
  const context = { interruptSpeakPlayback: () => {}, taskRecorder: { current: { start: () => { throw Error("start"); } } }, taskStream: refs, releaseTaskCapture: stream => { assert.equal(stream, f.stream); released++; }, setTaskRecording: () => assert.fail("cannot claim recording"), setTaskSeconds: () => {} };
  assert.throws(() => bind(app, "keepTaskRecording", context)(f.stream)); assert.equal(released, 1); assert.equal(refs.current, null);
});
