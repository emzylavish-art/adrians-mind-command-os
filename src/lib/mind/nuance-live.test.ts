import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  activeConversationIds,
  isNuanceKey,
  mintNuanceSession,
  publicPersonaRefusal,
  publicNuanceError,
  redactSecrets,
  sessionRequest,
} from "./nuance-live.ts";
import { isSafeSecretsPath, readNuanceKey, readOwnerNuanceKey, saveNuanceKey, saveOwnerNuanceKey } from "./nuance-live.server.ts";
import type { Sql } from "../db.ts";

const FAKE_KEY = "nk_testkey012345678901234567890";

test("a key-shaped value is accepted and a session token is not", () => {
  assert.equal(isNuanceKey(FAKE_KEY), true);
  assert.equal(isNuanceKey("st_testkey012345678901234567890"), false);
  assert.equal(isNuanceKey("sk-live-secret"), false);
  assert.equal(isNuanceKey(""), false);
});

test("the session prompt names Sonia as an AI and does not carry a key", () => {
  const body = sessionRequest("owner-" + "a".repeat(32), false);
  assert.equal(body.personality.persona_id, "sonia");
  assert.match(body.personality.system_prompt, /not a human/);
  assert.equal(body.interface_setup.video.input.camera, false);
  assert.equal(JSON.stringify(body).includes("nk_"), false);
});

test("Sam and Mira can be selected and Emma cannot", () => {
  assert.equal(sessionRequest("owner-" + "a".repeat(32), false, "sam").personality.persona_id, "sam");
  assert.equal(sessionRequest("owner-" + "a".repeat(32), false, "mira").personality.persona_id, "mira");
  assert.match(publicPersonaRefusal("emma"), /reserved/);
  assert.equal(publicPersonaRefusal("emma").includes("nk_"), false);
});

test("an active conversation list keeps only ids", () => {
  const ids = activeConversationIds(JSON.stringify({
    items: [{ id: "51d8137c-3d4a-4d6c-a373-e47ac75ffb80", status: "connected" }],
  }));
  assert.deepEqual(ids, ["51d8137c-3d4a-4d6c-a373-e47ac75ffb80"]);
});

test("a failed or unreadable Nuance check never looks like a verified empty list", () => {
  assert.deepEqual(activeConversationIds('{"items":[]}'), []);
  assert.equal(activeConversationIds('{"items":[{"id":"unknown"}]}'), null);
  assert.equal(activeConversationIds('{"message":"temporarily unavailable"}'), null);
  assert.equal(activeConversationIds("not JSON"), null);
});

test("a reserved persona error does not keep the key", () => {
  const text = publicNuanceError(400, "reserved_persona nk_live0123456789012345678901");
  assert.match(text, /Emma is reserved/);
  assert.equal(text.includes("nk_"), false);
});

test("public errors never keep a key or token", () => {
  const text = publicNuanceError(401, `refused nk_live0123456789012345678901 and st_session0123456789`);
  assert.equal(text.includes("nk_"), false);
  assert.equal(text.includes("st_"), false);
  assert.match(redactSecrets("nk_live0123456789012345678901"), /\[key\]/);
});

test("mint returns a token and does not echo the key", async () => {
  const result = await mintNuanceSession({
    key: FAKE_KEY,
    endUserId: "owner-" + "b".repeat(32),
    camera: false,
    fetchImpl: async (_url, init) => {
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("authorization"), `Bearer ${FAKE_KEY}`);
      return new Response(JSON.stringify({ token: "st_session0123456789" }), { status: 201 });
    },
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.token.startsWith("st_"), true);
});

test("a refused key becomes a public error", async () => {
  const result = await mintNuanceSession({
    key: FAKE_KEY,
    endUserId: "owner-" + "c".repeat(32),
    camera: false,
    fetchImpl: async () => new Response("bad nk_testkey012345678901234567890", { status: 401 }),
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.includes("nk_"), false);
    assert.match(result.error, /refused/);
  }
});

test("the key file stays outside the repo and round-trips", () => {
  assert.equal(isSafeSecretsPath("/tmp/adrian-visual-handoff/.env"), false);
  const dir = mkdtempSync(join(tmpdir(), "nuance-secret-"));
  const path = join(dir, ".secrets", "nuance_live.env");
  try {
    assert.equal(saveNuanceKey(FAKE_KEY, path).ok, true);
    assert.equal(readNuanceKey(path), FAKE_KEY);
    assert.equal(readFileSync(path, "utf8").includes("NUANCE_API_KEY="), true);
    assert.equal(saveNuanceKey("not-a-key", path).ok, false);
    assert.equal(readNuanceKey(path), FAKE_KEY);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hosted Nuance keys are encrypted, owner-scoped, and confirmed after save", async () => {
  const rows = new Map<string, string>();
  const sql = (async () => []) as unknown as Sql;
  sql.query = async <T>(text: string, params: unknown[] = []) => {
    const owner = String(params[0] ?? "");
    if (/^select access_token_enc/i.test(text.trim())) {
      const encrypted = rows.get(owner);
      return (encrypted ? [{ access_token_enc: encrypted }] : []) as T[];
    }
    if (/^insert into mind_oauth_connections/i.test(text.trim())) {
      assert.equal(params[1], "nuance");
      rows.set(owner, String(params[2] ?? ""));
      return [] as T[];
    }
    throw new Error("unexpected query");
  };
  const deps = { sql, secret: "nuance-test-encryption-secret" };
  assert.deepEqual(await saveOwnerNuanceKey("owner-a", FAKE_KEY, deps), { ok: true });
  assert.notEqual(rows.get("owner-a"), FAKE_KEY);
  assert.equal(await readOwnerNuanceKey("owner-a", deps), FAKE_KEY);
  assert.equal(await readOwnerNuanceKey("owner-b", deps), null);
  assert.deepEqual(await saveOwnerNuanceKey("owner-b", "not-a-key", deps), {
    ok: false,
    error: "That is not a Nuance key. Nothing was saved.",
  });
  assert.equal(JSON.stringify([...rows.entries()]).includes(FAKE_KEY), false);
});

test("a repeatedly failing Nuance session mint pauses before any new request", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 2_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
  const key = "owner:owner-n:nuance:session";
  let calls = 0;
  let fail = true;
  const fetchImpl = (async () => {
    calls += 1;
    if (fail) return new Response("", { status: 503 });
    return new Response(JSON.stringify({ token: "st_" + "a".repeat(32) }), { status: 200 });
  }) as unknown as typeof fetch;
  const input = { key: FAKE_KEY, endUserId: "owner-" + "a".repeat(32), camera: false, fetchImpl, circuits, circuitKey: key };
  for (let attempt = 0; attempt < 2; attempt++) {
    const failed = await mintNuanceSession(input);
    assert.equal(failed.ok, false);
  }
  assert.equal(circuits.snapshot(key)?.state, "open");
  const before = calls;
  const paused = await mintNuanceSession(input);
  assert.equal(paused.ok, false);
  if (!paused.ok) {
    assert.match(paused.error, /paused after repeated upstream failures/);
    assert.equal(paused.status, 503);
  }
  assert.equal(calls, before, "an open circuit makes no request");
  clock += 6_000;
  fail = false;
  const recovered = await mintNuanceSession(input);
  assert.equal(recovered.ok, true);
  assert.equal(circuits.snapshot(key)?.state, "closed");
});

test("a Nuance trial closes on a 2xx without a session token and on a client refusal", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 6_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-nt:nuance:session";
  const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const input = (fetchImpl: typeof fetch) => ({ key: FAKE_KEY, endUserId: "owner-" + "b".repeat(32), camera: false, fetchImpl, circuits, circuitKey: key });
  await mintNuanceSession(input(reply(503, {})));
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  // Nuance answered 2xx but gave no session token: not a transport outage.
  const unusable = await mintNuanceSession(input(reply(200, {})));
  assert.equal(unusable.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed");
  await mintNuanceSession(input(reply(503, {})));
  clock += 5_000;
  await mintNuanceSession(input(reply(400, {})));
  assert.equal(circuits.snapshot(key)?.state, "closed");
});

test("a Nuance mint whose 2xx body read times out records an outage", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 7_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-nto:nuance:session";
  const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const timedOut = (async () => ({
    ok: true, status: 200, headers: new Headers(),
    text: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
  })) as unknown as typeof fetch;
  const input = (fetchImpl: typeof fetch) => ({ key: FAKE_KEY, endUserId: "owner-" + "c".repeat(32), camera: false, fetchImpl, circuits, circuitKey: key });
  await mintNuanceSession(input(reply(503, {})));
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const timedOutResult = await mintNuanceSession(input(timedOut));
  assert.equal(timedOutResult.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open", "a body-read timeout must stay an outage");
  clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const controller = new AbortController();
  const normalizedAbort = (async () => ({
    ok: true, status: 200, headers: new Headers(),
    text: async () => {
      controller.abort(new DOMException("The operation timed out", "TimeoutError"));
      throw new TypeError("The operation was aborted");
    },
  })) as unknown as typeof fetch;
  const normalized = await mintNuanceSession({ ...input(normalizedAbort), signal: controller.signal });
  assert.equal(normalized.ok, false);
  assert.match(normalized.error, /timed out/i);
  assert.equal(circuits.snapshot(key)?.state, "open", "normalized body timeout must reopen the half-open Nuance circuit");
});
