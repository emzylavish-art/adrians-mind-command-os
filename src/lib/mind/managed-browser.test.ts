import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { managedBrowserRequest, stopOwnerManagedBrowser } from "./managed-browser.server.ts";
import { managedBrowserUrl, type BrowserInput, type ManagedBrowserSession } from "./managed-browser.ts";
import { removeOwnerHyperbrowserApiKey, saveOwnerHyperbrowserApiKey } from "./hyperbrowser-cloud.server.ts";

function sqlAdapter(db: PGlite | Transaction): Sql {
  const sql = (() => { throw new Error("Use the query interface"); }) as unknown as Sql;
  sql.query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  if (db instanceof PGlite) sql.transaction = fn => db.transaction(tx => fn(sqlAdapter(tx)));
  return sql;
}

test("managed navigation accepts only queryless public-looking HTTPS page addresses", () => {
  for (const url of ["http://fixture.example", "https://user:password@fixture.example", "https://127.0.0.1", "https://fixture.example:8443", "https://fixture.example/?token=value", "https://fixture.example/#section"]) {
    assert.equal(managedBrowserUrl(url), null);
  }
  assert.equal(managedBrowserUrl("https://fixture.example/guide")?.pathname, "/guide");
});

test("persists browser control per owner and recovers an unconfirmed handback without replay", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  for (const name of ["0001_auth.sql", "0002_mind.sql", "0028_managed_browser.sql", "0029_managed_browser_controls.sql"]) {
    await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
  }
  const sql = sqlAdapter(db);
  const commands: { id: string; action: string }[] = [];
  const worker = async (id: string, input: BrowserInput) => {
    commands.push({ id, action: input.action });
    if (input.action === "handback") throw new Error("Lost worker reply");
    const phase = input.action === "stop" ? "closed" : input.action === "takeover" ? "manual" : "managed";
    return { phase, frame: { image: "/9j/AAAA", path: "/" } } as const;
  };
  const options = { origins: new Set(["https://fixture.example"]), worker, localHalt: async () => "off" as const };
  const id = randomUUID();
  const request = (owner: string, action: string, fields: object = {}) => managedBrowserRequest(sql, owner, { id, action, ...fields }, options);
  const state = (reply: Awaited<ReturnType<typeof request>>) => (reply.body as { session: ManagedBrowserSession }).session;
  assert.equal((await request("a", "start", { target: "https://fixture.example" })).status, 400);
  const start = { target: "https://fixture.example", approved: true };
  const first = state(await request("a", "start", start));
  assert.equal(first.phase, "managed");
  assert.equal((await request("b", "takeover", { revision: first.revision })).status, 404);
  const other = state(await request("b", "start", start));
  assert.equal(other.phase, "managed");
  assert.notEqual(commands[0].id, commands[1].id);
  assert.equal((await request("a", "takeover", { revision: first.revision - 1 })).status, 409);
  const manual = state(await request("a", "takeover", { revision: first.revision }));
  assert.equal(manual.phase, "manual");
  const uncertain = state(await request("a", "handback", { revision: manual.revision }));
  assert.equal(uncertain.phase, "uncertain");
  const reconciled = state(await request("a", "recover", { revision: uncertain.revision }));
  assert.equal(reconciled.phase, "managed");
  assert.equal(commands.filter(cmd => cmd.action === "handback").length, 1);
  await sql.query("update mind_control set halted=true where user_id=$1", ["a"]);
  assert.equal((await request("a", "frame", { revision: reconciled.revision })).status, 409);
  const closed = state(await request("a", "recover", { revision: reconciled.revision }));
  assert.equal(closed.phase, "closed");
  assert.equal(commands.at(-1)?.action, "stop");
  assert.equal(closed.receipts.length, 5);
  const listed = await request("b", "list");
  assert.deepEqual((listed.body as { sessions: ManagedBrowserSession[] }).sessions, [other]);
});

test("account halt revokes a reserved start and prevents its late acknowledgement overwriting closure", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  for (const name of ["0001_auth.sql", "0002_mind.sql", "0028_managed_browser.sql", "0029_managed_browser_controls.sql"]) {
    await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
  }
  const sql = sqlAdapter(db);
  let markDispatched!: () => void;
  const dispatched = new Promise<void>(resolve => { markDispatched = resolve; });
  let markStarted!: (result: { phase: "managed" }) => void;
  const started = new Promise<{ phase: "managed" }>(resolve => { markStarted = resolve; });
  const seen: string[] = [];
  const options = {
    origins: new Set(["https://fixture.example"]), localHalt: async () => "off" as const,
    worker: async (_id: string, input: BrowserInput) => {
      seen.push(input.action);
      if (input.action === "start") {
        markDispatched();
        return started;
      }
      return { phase: "closed" as const };
    },
  };
  const id = randomUUID();
  const start = managedBrowserRequest(sql, "owner", {
    id, action: "start", approved: true, target: "https://fixture.example",
  }, options);
  await dispatched;
  await sql.query("update mind_control set halted=true where user_id=$1", ["owner"]);
  await stopOwnerManagedBrowser(sql, "owner", options);
  markStarted({ phase: "managed" });
  assert.equal((await start).status, 409);
  const { body } = await managedBrowserRequest(sql, "owner", { action: "list" }, options);
  const session = (body as { sessions: ManagedBrowserSession[] }).sessions[0];
  assert.equal(session.phase, "closed");
  assert.deepEqual(seen, ["start", "stop"]);
});


test("a stale preloaded key cannot start a browser after a concurrent disconnect", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  for (const name of ["0001_auth.sql", "0002_mind.sql", "0028_managed_browser.sql", "0029_managed_browser_controls.sql", "0040_hyperbrowser_cloud_browser.sql"]) {
    await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
  }
  const sql = sqlAdapter(db);
  await sql.query("insert into mind_snapshot(user_id,payload) values($1,'{}'::jsonb)", ["owner-race"]);
  await sql.query(
    "insert into mind_hyperbrowser_credentials(user_id,api_key_enc) values($1,$2)",
    ["owner-race", "encrypted-api-key-placeholder"],
  );

  // Simulate the route having already loaded the key, followed by a successful
  // disconnect before the browser-start transaction claims the account.
  assert.deepEqual(await removeOwnerHyperbrowserApiKey("owner-race", { sql }), { ok: true });
  let workerCalls = 0;
  const reply = await managedBrowserRequest(sql, "owner-race", {
    id: randomUUID(), action: "start", target: "https://fixture.example", approved: true,
  }, {
    origins: new Set(),
    allowOwnerApprovedOrigins: true,
    localHalt: async () => "off",
    worker: async () => {
      workerCalls++;
      return { phase: "managed", frame: { image: "/9j/AAAA", path: "/" } };
    },
  });
  assert.equal(reply.status, 409);
  assert.equal(workerCalls, 0);
  const active = await sql.query<{ session_id: string }>(
    "select session_id from mind_managed_browser_control where user_id=$1 and phase<>'closed'",
    ["owner-race"],
  );
  assert.equal(active.length, 0);
});

test("a stale preloaded Hyperbrowser key cannot start a session after key rotation", async t => {
  const previous = process.env.CONNECTOR_TOKEN_SECRET;
  process.env.CONNECTOR_TOKEN_SECRET = "mind-os-test-secret-with-sufficient-length";
  t.after(() => { if (previous === undefined) delete process.env.CONNECTOR_TOKEN_SECRET; else process.env.CONNECTOR_TOKEN_SECRET = previous; });
  const db = await PGlite.create();
  t.after(() => db.close());
  for (const name of ["0001_auth.sql", "0002_mind.sql", "0028_managed_browser.sql", "0029_managed_browser_controls.sql", "0040_hyperbrowser_cloud_browser.sql"]) {
    await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
  }
  const sql = sqlAdapter(db);
  const oldKey = "hb_original_key_0123456789abcdef";
  const newKey = "hb_rotated_key_0123456789abcdef";
  assert.deepEqual(await saveOwnerHyperbrowserApiKey("owner-rotate", oldKey, { sql }), { ok: true });
  assert.deepEqual(await saveOwnerHyperbrowserApiKey("owner-rotate", newKey, { sql }), { ok: true });
  let workerCalls = 0;
  const reply = await managedBrowserRequest(sql, "owner-rotate", {
    id: randomUUID(), action: "start", target: "https://fixture.example", approved: true,
  }, {
    origins: new Set(),
    allowOwnerApprovedOrigins: true,
    apiKey: oldKey,
    localHalt: async () => "off",
    worker: async () => {
      workerCalls++;
      return { phase: "managed", frame: { image: "/9j/AAAA", path: "/" } };
    },
  });
  assert.equal(reply.status, 409);
  assert.equal(workerCalls, 0);
});

test("preserves the previous worker's receipts while leaving unfinished sessions uncertified", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  for (const name of ["0001_auth.sql", "0002_mind.sql", "0028_managed_browser.sql"]) {
    await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
  }
  const id = randomUUID();
  await db.query('insert into "user"(id,name,email,"emailVerified") values($1,$1,$2,true)', ["old-owner", "old@example.test"]);
  await db.query("insert into mind_managed_browser(id,user_id,origin,mode,operation) values($1,$2,$3,'takeover','takeover')",
    [id, "old-owner", "https://fixture.example"]);
  await db.query("insert into mind_managed_browser_receipt(id,session_id,action,outcome) values($1,$2,'takeover','confirmed')", [randomUUID(), id]);
  await db.exec(await readFile(new URL("../../../migrations/0029_managed_browser_controls.sql", import.meta.url), "utf8"));
  const [copied] = (await db.query<{ phase: string; receipts: { action: string }[] }>(
    "select phase,receipts from mind_managed_browser_control where user_id=$1 and session_id=$2", ["old-owner", id],
  )).rows;
  assert.equal(copied.phase, "uncertain");
  assert.equal(copied.receipts[0].action, "takeover");
});

test("pauses a failing browser worker after repeated failures while still allowing recover and stop", async t => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const db = await PGlite.create();
  t.after(() => db.close());
  for (const name of ["0001_auth.sql", "0002_mind.sql", "0028_managed_browser.sql", "0029_managed_browser_controls.sql"]) {
    await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
  }
  const sql = sqlAdapter(db);
  let clock = 1_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
  const calls: string[] = [];
  let failTakeover = true;
  const worker = async (_id: string, input: BrowserInput) => {
    calls.push(input.action);
    if (input.action === "takeover" && failTakeover) throw new Error("worker timeout");
    const phase = input.action === "stop" ? "closed" : input.action === "takeover" ? "manual" : "managed";
    return { phase, frame: { image: "/9j/AAAA", path: "/" } } as const;
  };
  const options = { origins: new Set(["https://fixture.example"]), worker, localHalt: async () => "off" as const, circuits };
  const id = randomUUID();
  const request = (action: string, fields: object = {}) => managedBrowserRequest(sql, "circuit-owner", { id, action, ...fields }, options);
  const state = (reply: Awaited<ReturnType<typeof request>>) => (reply.body as { session: ManagedBrowserSession }).session;

  const started = state(await request("start", { target: "https://fixture.example", approved: true }));
  assert.equal(started.phase, "managed");

  const takeoverFailed = state(await request("takeover", { revision: started.revision }));
  assert.equal(takeoverFailed.phase, "uncertain");
  assert.equal(circuits.snapshot("owner:circuit-owner:browser:worker")?.consecutiveFailures, 1);

  // recover is exempt from the breaker and does not reset its failure count.
  const recovered = state(await request("recover", { revision: takeoverFailed.revision }));
  assert.equal(recovered.phase, "managed");
  assert.equal(circuits.snapshot("owner:circuit-owner:browser:worker")?.consecutiveFailures, 1);

  const takeoverFailedAgain = state(await request("takeover", { revision: recovered.revision }));
  assert.equal(takeoverFailedAgain.phase, "uncertain");
  assert.equal(circuits.snapshot("owner:circuit-owner:browser:worker")?.state, "open");

  const callsBeforePause = calls.length;
  const paused = await request("takeover", { revision: takeoverFailedAgain.revision });
  assert.equal(paused.status, 503);
  assert.match(String((paused.body as { error?: string }).error), /paused after repeated upstream failures/);
  assert.equal(calls.length, callsBeforePause, "an open circuit does not contact the worker");

  // recover stays available so the owner can always reconcile the stuck session.
  const afterPause = state(await request("recover", { revision: takeoverFailedAgain.revision }));
  assert.equal(afterPause.phase, "managed");

  // After the cooldown the circuit admits a trial and a healthy reply closes it.
  clock += 6_000;
  failTakeover = false;
  const recoveredWorker = state(await request("takeover", { revision: afterPause.revision }));
  assert.equal(recoveredWorker.phase, "manual");
  assert.equal(circuits.snapshot("owner:circuit-owner:browser:worker")?.state, "closed");
});

test("the browser worker breaker records the worker's HTTP status and honours Retry-After on 429", async t => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const db = await PGlite.create();
  t.after(() => db.close());
  for (const name of ["0001_auth.sql", "0002_mind.sql", "0028_managed_browser.sql", "0029_managed_browser_controls.sql"]) {
    await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
  }
  const sql = sqlAdapter(db);
  const clock = 1_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 600_000 });
  const worker = async (_id: string, input: BrowserInput) => {
    if (input.action === "takeover") throw Object.assign(new Error("rate limited"), { status: 429, retryAfterHeader: "120" });
    return { phase: "managed", frame: { image: "/9j/AAAA", path: "/" } } as const;
  };
  const options = { origins: new Set(["https://fixture.example"]), worker, localHalt: async () => "off" as const, circuits };
  const id = randomUUID();
  const request = (action: string, fields: object = {}) => managedBrowserRequest(sql, "retry-owner", { id, action, ...fields }, options);
  const state = (reply: Awaited<ReturnType<typeof request>>) => (reply.body as { session: ManagedBrowserSession }).session;

  const started = state(await request("start", { target: "https://fixture.example", approved: true }));
  const failed = state(await request("takeover", { revision: started.revision }));
  assert.equal(failed.phase, "uncertain");
  const snap = circuits.snapshot("owner:retry-owner:browser:worker");
  assert.equal(snap?.state, "open");
  assert.equal(snap?.openUntil, new Date(clock + 120_000).toISOString(), "the 429 Retry-After: 120 extends the pause");
});

test("a worker 403 refusal or a malformed frame resolves a half-open browser trial", async t => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const db = await PGlite.create();
  t.after(() => db.close());
  for (const name of ["0001_auth.sql", "0002_mind.sql", "0028_managed_browser.sql", "0029_managed_browser_controls.sql"]) {
    await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
  }
  const sql = sqlAdapter(db);
  let clock = 4_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:trial-owner:browser:worker";
  let mode: "ok" | "outage" | "refused" | "malformed" | "broken" = "ok";
  const worker = async (_id: string, input: BrowserInput) => {
    if (mode === "outage") throw Object.assign(new Error("Worker action unconfirmed"), { status: 503 });
    if (mode === "refused") throw Object.assign(new Error("Worker action unconfirmed"), { status: 403 });
    if (mode === "broken") throw Object.assign(new TypeError("body stream broke"), { answered: true });
    if (mode === "malformed") return { phase: "managed", frame: { image: "not-a-jpeg", path: "/" } } as const;
    const phase = input.action === "stop" ? "closed" : input.action === "takeover" ? "manual" : "managed";
    return { phase, frame: { image: "/9j/AAAA", path: "/" } } as const;
  };
  const options = { origins: new Set(["https://fixture.example"]), worker, localHalt: async () => "off" as const, circuits };
  const id = randomUUID();
  const request = (action: string, fields: object = {}) => managedBrowserRequest(sql, "trial-owner", { id, action, ...fields }, options);
  const state = (reply: Awaited<ReturnType<typeof request>>) => (reply.body as { session: ManagedBrowserSession }).session;

  const started = state(await request("start", { target: "https://fixture.example", approved: true }));
  mode = "outage";
  const outage = state(await request("takeover", { revision: started.revision }));
  assert.equal(outage.phase, "uncertain");
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  mode = "ok";
  const backToManaged = state(await request("recover", { revision: outage.revision }));
  assert.equal(backToManaged.phase, "managed");
  mode = "refused";
  const refused = state(await request("takeover", { revision: backToManaged.revision }));
  assert.equal(refused.phase, "uncertain");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 403 worker refusal is an answer, not an outage");
  mode = "ok";
  const backAgain = state(await request("recover", { revision: refused.revision }));
  mode = "outage";
  const outageAgain = state(await request("takeover", { revision: backAgain.revision }));
  assert.equal(outageAgain.phase, "uncertain");
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  mode = "ok";
  const backThird = state(await request("recover", { revision: outageAgain.revision }));
  mode = "malformed";
  const malformed = state(await request("takeover", { revision: backThird.revision }));
  assert.equal(malformed.phase, "uncertain");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a malformed worker frame is not an outage");
  // A broken 2xx body from the provider is marked answered where it was read.
  mode = "ok";
  const backThird2 = state(await request("recover", { revision: malformed.revision }));
  mode = "outage";
  const outageThird = state(await request("takeover", { revision: backThird2.revision }));
  assert.equal(outageThird.phase, "uncertain");
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  mode = "ok";
  const backFourth = state(await request("recover", { revision: outageThird.revision }));
  mode = "broken";
  const broken = state(await request("takeover", { revision: backFourth.revision }));
  assert.equal(broken.phase, "uncertain");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a broken 2xx provider body is not an outage");
});

test("a post-admission session guard resolves a half-open browser trial without reaching the worker", async t => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const db = await PGlite.create();
  t.after(() => db.close());
  for (const name of ["0001_auth.sql", "0002_mind.sql", "0028_managed_browser.sql", "0029_managed_browser_controls.sql"]) {
    await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
  }
  const sql = sqlAdapter(db);
  let clock = 4_500_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:guard-owner:browser:worker";
  let mode: "ok" | "outage" = "ok";
  let calls = 0;
  const worker = async (_id: string, input: BrowserInput) => {
    calls += 1;
    if (mode === "outage") throw Object.assign(new Error("Worker action unconfirmed"), { status: 503 });
    const phase = input.action === "stop" ? "closed" : input.action === "takeover" ? "manual" : "managed";
    return { phase, frame: { image: "/9j/AAAA", path: "/" } } as const;
  };
  const options = { origins: new Set(["https://fixture.example"]), worker, localHalt: async () => "off" as const, circuits };
  const id = randomUUID();
  const request = (action: string, fields: object = {}) => managedBrowserRequest(sql, "guard-owner", { id, action, ...fields }, options);
  const state = (reply: Awaited<ReturnType<typeof request>>) => (reply.body as { session: ManagedBrowserSession }).session;
  const started = state(await request("start", { target: "https://fixture.example", approved: true }));
  mode = "outage";
  await request("takeover", { revision: started.revision });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  mode = "ok";
  const before = calls;
  // A stale revision is denied before the worker is ever contacted.
  const denied = await request("takeover", { revision: started.revision - 1 });
  assert.equal(denied.status, 409);
  assert.equal(calls, before, "the guard made no worker request");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local session guard released the trial lease");
});

test("a local claim transaction throw after browser admission releases the half-open trial", async t => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const db = await PGlite.create();
  t.after(() => db.close());
  for (const name of ["0001_auth.sql", "0002_mind.sql", "0028_managed_browser.sql", "0029_managed_browser_controls.sql"]) {
    await db.exec(await readFile(new URL("../../../migrations/" + name, import.meta.url), "utf8"));
  }
  const sql = sqlAdapter(db);
  let clock = 6_500_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:claim-throw-owner:browser:worker";
  let mode: "ok" | "outage" = "ok";
  let calls = 0;
  const worker = async (_id: string, input: BrowserInput) => {
    calls += 1;
    if (mode === "outage") throw Object.assign(new Error("Worker action unconfirmed"), { status: 503 });
    const phase = input.action === "stop" ? "closed" : input.action === "takeover" ? "manual" : "managed";
    return { phase, frame: { image: "/9j/AAAA", path: "/" } } as const;
  };
  const options = { origins: new Set(["https://fixture.example"]), worker, localHalt: async () => "off" as const, circuits, circuitKey: key };
  const id = randomUUID();
  const request = (action: string, fields: object = {}) => managedBrowserRequest(sql, "claim-throw-owner", { id, action, ...fields }, options);
  const state = (reply: Awaited<ReturnType<typeof request>>) => (reply.body as { session: ManagedBrowserSession }).session;
  const started = state(await request("start", { target: "https://fixture.example", approved: true }));
  mode = "outage";
  await request("takeover", { revision: started.revision });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  mode = "ok";
  const before = calls;
  const failingSql = { ...sql, transaction: async () => { throw new Error("claim storage unavailable"); } } as unknown as typeof sql;
  const failed = await managedBrowserRequest(failingSql, "claim-throw-owner", { id, action: "takeover", revision: started.revision }, options);
  assert.equal(failed.status, 503);
  assert.equal(calls, before, "the guard made no worker request");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local claim throw released the trial lease");
});
