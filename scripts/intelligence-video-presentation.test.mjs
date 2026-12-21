import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/components/mind/nuance-call.tsx", import.meta.url), "utf8");
test("video stays mounted for provider tracks but the idle blank area is explained", () => {
  assert.match(source, /\{!live && <p[^\n]*data-testid="nuance-video-placeholder">Video appears when the call connects\.<\/p>\}/);
  assert.match(source, /<video ref=\{videoRef\} data-testid="nuance-video" hidden=\{!live\} autoPlay playsInline/);
  assert.match(source, /conversation\.avatar\.videoTrack\?\.attach\(video\)/);
  assert.match(source, /disabled=\{props\.halted \|\| !configured \|\| !providerReady \|\| savingKey \|\| checking \|\| settlingSession \|\| endingCall\}/);
});

test("microphone preflight rejects missing or ended tracks and stops acquired streams", async () => {
  const ts = await import("typescript");
  const file = ts.createSourceFile("nuance-call.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "openMicrophone") fn = node;
    if (!fn) ts.forEachChild(node, visit);
  }
  visit(file); assert.ok(fn);
  const js = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const kind of ["missing", "ended", "settings-error", "active"]) {
    let stopped = 0;
    const track = { readyState: kind === "ended" ? "ended" : "live", stop: () => { stopped++; }, getSettings: () => { if (kind === "settings-error") throw new Error("not available"); return { deviceId: "test-device" }; } };
    const stream = { getAudioTracks: () => kind === "missing" ? [] : [track], getTracks: () => [track] };
    const navigator = { mediaDevices: { getUserMedia: async () => stream } };
    const open = new Function("navigator", `${js}; return target;`)(navigator);
    const result = await open();
    if (kind === "active") {
      assert.equal(result.ok, true);
      assert.equal(result.deviceId, "test-device");
      assert.equal(stopped, 0);
      result.stop();
    } else {
      assert.equal(result.ok, false);
      assert.match(result.error, /call was not started/);
    }
    assert.equal(stopped, 1, kind);
  }
});
