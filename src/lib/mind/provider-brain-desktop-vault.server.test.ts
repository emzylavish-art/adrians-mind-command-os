import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DesktopProviderVaultBridge } from "./provider-brain-desktop-vault.server.ts";

test("DesktopProviderVaultBridge rejects invalid provider ids and missing host", async () => {
  const unconfigured = new DesktopProviderVaultBridge("");
  await assert.rejects(() => unconfigured.read("../evil"), /Invalid provider id/);
  await assert.rejects(() => unconfigured.write("openai", "{}"), /not installed or configured/);
});

test("DesktopProviderVaultBridge round-trips stdin/stdout JSON through an executable without a shell", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vault-bridge-test-"));
  const hostPath = join(dir, "mock-vault.mjs");
  writeFileSync(hostPath, `#!/usr/bin/env node
import { readFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
if (req.operation === "write") process.stdout.write(JSON.stringify({ ok: true }));
else if (req.operation === "read") process.stdout.write(JSON.stringify({ ok: true, plaintextBase64: Buffer.from(JSON.stringify({ id: req.providerId })).toString("base64") }));
else if (req.operation === "remove") process.stdout.write(JSON.stringify({ ok: true }));
else process.stdout.write(JSON.stringify({ ok: false, error: "bad op" }));
`);
  chmodSync(hostPath, 0o700);
  try {
    const bridge = new DesktopProviderVaultBridge(hostPath);
    await bridge.write("openai-1", JSON.stringify({ key: "placeholder" }));
    const value = await bridge.read("openai-1");
    assert.deepEqual(JSON.parse(value), { id: "openai-1" });
    await bridge.remove("openai-1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
