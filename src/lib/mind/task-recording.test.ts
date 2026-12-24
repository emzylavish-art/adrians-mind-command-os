import assert from "node:assert/strict";
import test from "node:test";
import { releaseTaskCapture } from "./task-recording.ts";

test("account change releases task tracks without a notice", async () => {
  const stopped: string[] = [];
  const stream = { getTracks: () => [{ stop() { stopped.push("track"); } }] } as unknown as MediaStream;
  let settled = false;
  const next = releaseTaskCapture(stream, { stop: () => Promise.resolve().then(() => { settled = true; return null; }) });
  assert.equal(next, null);
  assert.deepEqual(stopped, ["track"]);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, true);
  assert.equal(releaseTaskCapture(null, { stop: () => Promise.reject(new Error("idle")) }), null);
});
