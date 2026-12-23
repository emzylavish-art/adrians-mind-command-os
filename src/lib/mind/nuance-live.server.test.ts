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
  assert.match(source, /if \(!response\.ok\) \{\s*if \(response\.status === 429 \|\| response\.status >= 500 \|\| response\.status === 408\) circuits\.failure\(circuitKey[^}]*\}\);\s*else circuits\.success\(circuitKey\);/);
  // 408/429/5xx and transport throws still count as failures; a 400/401/404 does not.
  assert.match(source, /catch \{\s*circuits\.failure\(circuitKey, \{ status: null \}\);/);
});

test("nuance live trials settle on a 2xx body that breaks mid-read", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const { mintNuanceSession } = await import("./nuance-live.ts");
  let clock = 8_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "nk_" + "a".repeat(32);
  const circuitKey = "owner:owner-n:nuance:trial";
  let mode: "503" | "body" = "503";
  const fetchImpl = (async () => {
    if (mode === "503") return new Response("", { status: 503 });
    return { ok: true, status: 200, headers: new Headers(), text: async () => { throw new TypeError("body stream broke"); } };
  }) as unknown as typeof fetch;
  await mintNuanceSession({ key, endUserId: "owner-" + "b".repeat(32), camera: true, circuits, circuitKey, fetchImpl });
  assert.equal(circuits.snapshot(circuitKey)?.state, "open");
  clock += 5_001;
  mode = "body";
  const result = await mintNuanceSession({ key, endUserId: "owner-" + "b".repeat(32), camera: true, circuits, circuitKey, fetchImpl });
  assert.equal(result.ok, false);
  assert.equal(circuits.snapshot(circuitKey)?.state, "closed");
});

test("nuanceGet treats a broken body read after the status line as an answer", async () => {
  const { readFileSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "nuance-live.server.ts"), "utf8");
  // The fetch is isolated so a transport throw still records a failure...
  assert.match(source, /let response: Response;\s*try \{\s*response = await fetchImpl\(`\$\{NUANCE_API_URL\}\$\{path\}`,/);
  // ...and the body read settles the lease by status instead of bubbling into that failure catch.
  assert.match(source, /try \{\s*text = await response\.text\(\);\s*\} catch \(caught\) \{[\s\S]*?requestSignal\.reason\.name === "TimeoutError"[\s\S]*?circuits\.failure\(circuitKey, \{ status: null \}\)/);
  // ...and a non-timeout broken body read settles the lease by status instead of bubbling into that failure catch.
  assert.match(source, /\/\/ The status line arrived: a broken body read settles like any other answer\.[\s\S]*?circuits\.success\(circuitKey\)[\s\S]*?"Nuance returned an unreadable answer\. Nothing was started\."/);
});

test("nuanceGet keeps a normalized body abort with TimeoutError reason as an outage", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const { nuanceGet } = await import("./nuance-live.server.ts");
  let clock = 9_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const owner = "nuance-body-timeout-owner";
  const key = "owner:" + owner + ":nuance:session";
  await nuanceGet(owner, "/conversations/active", "synthetic-key", {
    circuits, fetchImpl: (async () => new Response("down", { status: 503 })) as typeof fetch,
  });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const controller = new AbortController();
  const normalized = (async () => ({
    ok: true, status: 200, headers: new Headers(),
    text: async () => {
      controller.abort(new DOMException("The operation timed out", "TimeoutError"));
      throw new TypeError("The operation was aborted");
    },
  })) as unknown as typeof fetch;
  const result = await nuanceGet(owner, "/conversations/active", "synthetic-key", { circuits, fetchImpl: normalized, signal: controller.signal });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.status, 504);
  assert.equal(circuits.snapshot(key)?.state, "open", "normalized timeout reopens the half-open Nuance trial");
});
