import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { pinOpeningCallback } from "./camera-capture-scope.ts";

test("camera snapshots stay with the thread that opened the camera", () => {
  const opening = () => "thread-a";
  const moved = () => "thread-b";
  const closed = pinOpeningCallback({ open: false, callback: opening }, false, opening);
  const opened = pinOpeningCallback(closed, true, opening);
  const stillOpen = pinOpeningCallback(opened, true, moved);
  assert.equal(stillOpen.callback, opening);
  assert.equal(stillOpen.callback(), "thread-a");
  const reopened = pinOpeningCallback(pinOpeningCallback(stillOpen, false, moved), true, moved);
  assert.equal(reopened.callback, moved);
});

test("camera capture calls the pinned callback rather than the live prop", () => {
  const source = readFileSync(new URL("./camera-capture.tsx", import.meta.url), "utf8");
  assert.match(source, /pinnedCapture\.current = pinOpeningCallback/);
  assert.match(source, /pinnedCapture\.current\.callback\(scaled\.dataUrl, scaled\.name\)/);
  assert.doesNotMatch(source, /onCapture\(scaled\.dataUrl/);
});
