import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { createFixtureServer } from "./windows-installer-fixture-server.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TEST_KEY = "test-only-windows-installer-fixture-key-v1";
const TEST_BUILD_TOKEN = "TEST-ONLY-BUILD-TOKEN";
const server = createFixtureServer({ repoRoot: ROOT });
let origin;

before(async () => {
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  origin = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise((resolveClose) => server.close(resolveClose));
});

async function postJson(path, body) {
  return fetch(origin + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("fixture signs current Windows files and verifies local hashes without production credentials", async () => {
  const response = await fetch(origin + "/api/mind/pairing/manifest");
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.ok, true);
  const { manifest } = result;
  const entries = Object.keys(manifest.files).sort().map((name) => `${name}:${manifest.files[name].toLowerCase()}`);
  const canonical = `mind-agent-manifest|v=${manifest.version}|${entries.join("|")}`;
  const expectedSignature = createHmac("sha256", TEST_KEY).update(canonical).digest("hex");
  assert.equal(manifest.signature, expectedSignature);

  const localFiles = Object.fromEntries(Object.entries(manifest.files).map(([name]) => {
    const content = readFileSync(join(ROOT, "agent", "windows", name));
    assert.equal(content.includes(Buffer.from([0x0d, 0x0a])), false, `${name} must keep its signed LF bytes on every checkout`);
    return [name, createHash("sha256").update(content).digest("hex")];
  }));
  const verified = await postJson("/api/mind/pairing/manifest?op=verify", { manifest, localFiles });
  assert.equal(verified.status, 200);
  assert.deepEqual(await verified.json(), { ok: true });

  localFiles["Install-MindAgent.ps1"] = "0".repeat(64);
  const rejected = await postJson("/api/mind/pairing/manifest?op=verify", { manifest, localFiles });
  assert.equal(rejected.status, 400);
  assert.equal((await rejected.json()).ok, false);
});

test("fixture accepts only the Pair-Now-compatible test pairing code and keeps credentials out of state", async () => {
  const pairNow = readFileSync(join(ROOT, "agent", "windows", "Pair-Now.ps1"), "utf8");
  assert.match(pairNow, /\[ABCDEFGHJKLMNPQRSTUVWXYZ23456789\]\{4\}-\[ABCDEFGHJKLMNPQRSTUVWXYZ23456789\]\{4\}/);
  assert.match("TEST-2345", /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);

  const rejected = await postJson("/api/mind/pairing/handshake", { code: "not-a-test-code" });
  assert.equal(rejected.status, 400);

  const response = await postJson("/api/mind/pairing/handshake", {
    code: "TEST-2345",
    publicKeyPem: "fixture-public-key",
    deviceName: "Disposable Windows runner",
  });
  assert.equal(response.status, 200);
  const handshake = await response.json();
  assert.equal(handshake.ok, true);
  assert.match(handshake.token, /^TEST-ONLY-DEVICE-TOKEN-/);

  const state = await (await fetch(origin + "/__test/state")).json();
  assert.equal(state.handshakeCount, 1);
  assert.equal(state.deviceRevocationCount, 0);
  assert.equal(state.buildRevocationCount, 0);
  assert.equal(JSON.stringify(state).includes(handshake.token), false);
  assert.equal(JSON.stringify(state).includes(TEST_BUILD_TOKEN), false);
});

test("fixture rejects a bad manifest signature before accepting local verification", async () => {
  const configured = await postJson("/__test/config", { mode: "manifest-signature-invalid" });
  assert.equal(configured.status, 200);
  const manifestResponse = await fetch(origin + "/api/mind/pairing/manifest");
  const { manifest } = await manifestResponse.json();
  const localFiles = Object.fromEntries(Object.entries(manifest.files).map(([name]) => {
    const content = readFileSync(join(ROOT, "agent", "windows", name));
    assert.equal(content.includes(Buffer.from([0x0d, 0x0a])), false, `${name} must keep its signed LF bytes on every checkout`);
    return [name, createHash("sha256").update(content).digest("hex")];
  }));
  const verify = await postJson("/api/mind/pairing/manifest?op=verify", { manifest, localFiles });
  assert.equal(verify.status, 400);
  const state = await (await fetch(origin + "/__test/state")).json();
  assert.equal(state.manifestGetCount, 1);
  assert.equal(state.manifestVerifyCount, 0);
  assert.equal(state.handshakeAttemptCount, 0);
});

test("fixture distinguishes handshake rejection from an accepted handshake with a lost response", async () => {
  await postJson("/__test/config", { mode: "handshake-rejected" });
  const rejected = await postJson("/api/mind/pairing/handshake", {
    code: "TEST-2345", publicKeyPem: "fixture-public-key", deviceName: "Disposable Windows runner",
  });
  assert.equal(rejected.status, 200);
  assert.equal((await rejected.json()).ok, false);
  let state = await (await fetch(origin + "/__test/state")).json();
  assert.equal(state.handshakeAttemptCount, 1);
  assert.equal(state.handshakeRejectCount, 1);
  assert.equal(state.handshakeCount, 0);

  await postJson("/__test/config", { mode: "handshake-response-lost" });
  const lost = await postJson("/api/mind/pairing/handshake", {
    code: "TEST-2345", publicKeyPem: "fixture-public-key", deviceName: "Disposable Windows runner",
  });
  assert.equal(lost.status, 502);
  state = await (await fetch(origin + "/__test/state")).json();
  assert.equal(state.handshakeAttemptCount, 1);
  assert.equal(state.handshakeCount, 1);
  assert.equal(state.deviceRevocationCount, 0);
  assert.equal(JSON.stringify(state).includes("TEST-ONLY-DEVICE-TOKEN"), false);
});

test("fixture injects independent device and Build revoke failures without storing tokens", async () => {
  for (const scenario of [
    { mode: "device-revoke-fails", deviceOk: false, buildOk: true },
    { mode: "build-revoke-fails", deviceOk: true, buildOk: false },
    { mode: "both-revokes-fail", deviceOk: false, buildOk: false },
  ]) {
    const configured = await postJson("/__test/config", { mode: scenario.mode });
    assert.equal(configured.status, 200);

    const device = await postJson("/api/mind/pairing/stop", { token: "TEST-ONLY-DEVICE-TOKEN-1" });
    assert.equal((await device.json()).ok, scenario.deviceOk, scenario.mode);
    const build = await fetch(origin + "/api/mind/pc/register?self=1", {
      method: "DELETE",
      headers: { authorization: `Bearer ${TEST_BUILD_TOKEN}` },
    });
    assert.equal((await build.json()).ok, scenario.buildOk, scenario.mode);

    const state = await (await fetch(origin + "/__test/state")).json();
    assert.equal(state.deviceRevocationCount, 1, scenario.mode);
    assert.equal(state.buildRevocationCount, 1, scenario.mode);
    assert.equal(state.buildAuthorizationHeaderSeen, true, scenario.mode);
    assert.equal(JSON.stringify(state).includes("TEST-ONLY-DEVICE-TOKEN-1"), false);
    assert.equal(JSON.stringify(state).includes(TEST_BUILD_TOKEN), false);
  }
});
