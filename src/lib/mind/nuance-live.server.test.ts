import assert from "node:assert/strict";
import { test } from "node:test";
import { isSafeSecretsPath, ownerEndUserId, readOwnerNuanceKey, saveOwnerNuanceKey } from "./nuance-live.server.ts";

test("isSafeSecretsPath rejects repo and handoff worktree paths", () => {
  assert.equal(isSafeSecretsPath("/home/user/adrians-mind-command-os/.secrets/nuance.env"), false);
  assert.equal(isSafeSecretsPath("/tmp/adrian-visual-handoff/.secrets/nuance.env"), false);
  assert.equal(isSafeSecretsPath("/tmp/owner-dir/.secrets/nuance_live.env"), true);
});

test("readOwnerNuanceKey and saveOwnerNuanceKey reject whitespace userId and respect VERCEL_ENV", async () => {
  let queries = 0;
  const sql = { query: async () => { queries++; return []; } } as unknown as import("../db.ts").Sql;
  assert.equal(await readOwnerNuanceKey("   ", { sql }), null);
  const saveBlank = await saveOwnerNuanceKey("   ", "nk_1234567890abcdef1234567890", { sql });
  assert.equal(saveBlank.ok, false);
  assert.equal(queries, 0);

  const hostedLocal = await saveOwnerNuanceKey("dev-user", "nk_1234567890abcdef1234567890", {
    env: { VERCEL_ENV: "production" },
    filePath: "/tmp/should-not-write/.secrets/nuance_live.env",
  });
  assert.equal(hostedLocal.ok, false);
  if (!hostedLocal.ok) assert.match(hostedLocal.error, /storage is unavailable/i);
});

test("ownerEndUserId hashes owner id stably without returning raw id", () => {
  const a = ownerEndUserId("owner-private-id");
  const b = ownerEndUserId("owner-private-id");
  const c = ownerEndUserId("other-owner-id");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.doesNotMatch(a, /owner-private-id/);
});

test("nuanceGet releases a half-open trial on a non-retryable refusal and records only outage statuses", async () => {
  const { readFileSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "nuance-live.server.ts"), "utf8");
  assert.match(source, /if \(!response\.ok\) \{\s*if \(response\.status === 429 \|\| response\.status >= 500 \|\| response\.status === 408\) sharedIntegrationCircuits\.failure\(circuitKey[^}]*\}\);\s*else sharedIntegrationCircuits\.success\(circuitKey\);/);
  // 408/429/5xx and transport throws still count as failures; a 400/401/404 does not.
  assert.match(source, /catch \{\s*sharedIntegrationCircuits\.failure\(circuitKey, \{ status: null \}\);/);
});
