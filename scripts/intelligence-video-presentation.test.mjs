import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/components/mind/nuance-call.tsx", import.meta.url), "utf8");
test("video stays mounted for provider tracks but the idle blank area is explained", () => {
  assert.match(source, /\{!live && <p[^\n]*data-testid="nuance-video-placeholder">Video appears when the call connects\.<\/p>\}/);
  assert.match(source, /<video ref=\{videoRef\} data-testid="nuance-video" hidden=\{!live\} autoPlay playsInline/);
  assert.match(source, /conversation\.avatar\.videoTrack\?\.attach\(video\)/);
  assert.match(source, /disabled=\{props\.halted \|\| !configured \|\| !providerReady \|\| savingKey \|\| checking\}/);
});
