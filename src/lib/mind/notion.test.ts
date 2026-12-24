import assert from "node:assert/strict";
import { memoryStore } from "./notion-test-fixture.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { readToolRuns, writeToolRun } from "./notion-record.ts";
import { MAX_NOTION_RESPONSE_BYTES, NOTION_SETUP, notionConnection, pagesFromSearch, parseNotionIntent, readNotionPref, runNotionTurn, setNotionPrefDirectory, textFromBlocks, writeNotionPref } from "./notion.ts";

const page = (id: string, title: string) => ({
  object: "page",
  id,
  url: `https://www.notion.so/${id}`,
  properties: { Name: { type: "title", title: [{ plain_text: title }] } },
});

function fakeFetch(routes: Record<string, { status?: number; body: unknown }>) {
  const calls: string[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    const key = `${init?.method ?? "GET"} ${url.replace("https://api.notion.com/v1", "")}`;
    const searched = routes["POST /search"]?.body as { results?: { id: string }[] } | undefined;
    const selected = key.startsWith("GET /pages/") ? searched?.results?.find((p) => p.id === key.slice("GET /pages/".length)) : undefined;
    const hit = routes[key] ?? (selected ? { body: selected } : { status: 404, body: { message: "missing" } });
    return { ok: (hit.status ?? 200) < 400, status: hit.status ?? 200, json: async () => hit.body };
  };
  return { fetch, calls };
}

describe("notion", () => {
  it("names search, read, and append without calling the network", () => {
    assert.equal(parseNotionIntent("Search my Notion workspace for the project roadmap").action, "search");
    assert.equal(parseNotionIntent("Read the Notion page about Adrian’s operating system").action, "read");
    const append = parseNotionIntent("Append today's priorities to the Notion page about the roadmap");
    assert.equal(append.action, "append");
    if (append.action === "append") assert.match(append.note, /today/);
    assert.equal(parseNotionIntent("What is a pier?").action, "unclear");
  });

  it("keeps only real page and database results", () => {
    const pages = pagesFromSearch({
      results: [page("abc", "Roadmap"), { object: "database", id: "db1", url: "https://www.notion.so/db1", title: [{ plain_text: "Tasks" }] }, { object: "user", id: "u" }, { object: "page", id: "no-url" }],
    });
    assert.deepEqual(pages.map((item) => item.title), ["Roadmap", "Tasks"]);
    assert.equal(pagesFromSearch({ results: [] }).length, 0);
  });

  it("reads block text and ignores blocks with none", () => {
    const text = textFromBlocks({ results: [{ type: "paragraph", paragraph: { rich_text: [{ plain_text: "Pier plan" }] } }, { type: "image", image: {} }] });
    assert.equal(text, "Pier plan");
  });

  it("does not call Notion when the token is missing or the owner disconnected", async () => {
    const { fetch, calls } = fakeFetch({});
    const missing = await runNotionTurn({ token: "", disabled: false, text: "Search Notion for roadmap", confirmed: false, pageId: null, fetch });
    assert.equal(missing.state, "unconfigured");
    assert.equal(missing.error, NOTION_SETUP);
    const off = await runNotionTurn({ token: "secret-token", disabled: true, text: "Search Notion for roadmap", confirmed: false, pageId: null, fetch });
    assert.equal(off.state, "disconnected");
    assert.equal(calls.length, 0);
    assert.equal(JSON.stringify([missing, off]).includes("secret-token"), false);
  });

  it("returns the pages Notion returned and does not invent a miss", async () => {
    const { fetch } = fakeFetch({
      "POST /search": { body: { results: [page("p1", "Roadmap"), page("p2", "Other")] } },
    });
    const result = await runNotionTurn({ token: "secret", disabled: false, text: "Search my Notion for roadmap", confirmed: false, pageId: null, fetch });
    assert.equal(result.ok, true);
    assert.deepEqual(result.pages.map((item) => item.title), ["Roadmap", "Other"]);
    const empty = await runNotionTurn({
      token: "secret",
      disabled: false,
      text: "Search my Notion for missing",
      confirmed: false,
      pageId: null,
      fetch: fakeFetch({ "POST /search": { body: { results: [] } } }).fetch,
    });
    assert.match(empty.error, /no matching pages/);
  });

  it("cancels oversized Notion JSON before parsing and reports no mutation", async () => {
    let reads = 0;
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads++;
        controller.enqueue(new Uint8Array(reads === 1 ? MAX_NOTION_RESPONSE_BYTES : 1));
      },
      cancel() { canceled = true; },
    }, { highWaterMark: 0 });
    const fetch = (async () => ({
      ok: true, status: 200, body: stream, headers: new Headers(), text: async () => "", json: async () => { throw new Error("must not parse"); },
    })) as Parameters<typeof runNotionTurn>[0]["fetch"];
    const result = await runNotionTurn({ token: "secret", disabled: false, text: "Search my Notion for roadmap", confirmed: false, pageId: null, fetch });
    assert.equal(result.ok, false);
    assert.match(result.error, /oversized response/i);
    assert.equal(result.wrote, false);
    assert.equal(reads, 2);
    assert.equal(canceled, true);
  });

  it("asks which page when a read matches more than one and does not write", async () => {
    const { fetch, calls } = fakeFetch({ "POST /search": { body: { results: [page("p1", "Roadmap"), page("p2", "Other")] } } });
    const result = await runNotionTurn({ token: "secret", disabled: false, text: "Read the Notion page about roadmap", confirmed: true, pageId: null, fetch });
    assert.equal(result.ambiguous, true);
    assert.equal(result.wrote, false);
    assert.equal(calls.some((call) => call.includes("PATCH")), false);
  });

  it("reads the selected page content", async () => {
    const { fetch } = fakeFetch({
      "POST /search": { body: { results: [page("p1", "Roadmap")] } },
      "GET /blocks/p1/children?page_size=20": { body: { results: [{ type: "paragraph", paragraph: { rich_text: [{ plain_text: "Actual plan" }] } }] } },
    });
    const result = await runNotionTurn({ token: "secret", disabled: false, text: "Read the Notion page about roadmap", confirmed: false, pageId: null, fetch });
    assert.equal(result.content, "Actual plan");
    assert.equal(result.wrote, false);
  });

  it("requires confirmation before an append and then verifies the text is on the page", async () => {
    const routes = {
      "POST /search": { body: { results: [page("p1", "Roadmap")] } },
      "PATCH /blocks/p1/children": { body: { results: [{ id: "new-block" }] } },
      "GET /blocks/new-block": { body: { id: "new-block", parent: { page_id: "p1" }, type: "paragraph", paragraph: { rich_text: [{ plain_text: "today's priorities" }] } } },
    };
    const input = { token: "secret", disabled: false, text: "Append today's priorities to the Notion page about roadmap", workspaceId: "A", operationStore: memoryStore().store, fetch: fakeFetch(routes).fetch };
    const held = await runNotionTurn({ ...input, confirmed: false, pageId: null });
    assert.equal(held.needsConfirmation, true);
    assert.equal(held.wrote, false);
    const done = await runNotionTurn({ ...input, confirmed: true, pageId: "p1", operationId: held.operationId });
    assert.equal(done.verified, true);
    assert.equal(done.wrote, true);
  });

  it("does not call a write successful when the read-back misses the text", async () => {
    const input = {
      token: "secret",
      disabled: false,
      text: "Append today's priorities to the Notion page about roadmap",
      workspaceId: "A",
      pageId: "p1",
      operationStore: memoryStore().store,
      fetch: fakeFetch({
        "POST /search": { body: { results: [page("p1", "Roadmap")] } },
        "PATCH /blocks/p1/children": { body: { results: [{ id: "new-block" }] } },
        "GET /blocks/new-block": { body: { id: "new-block", parent: { page_id: "p1" }, type: "paragraph", paragraph: { rich_text: [{ plain_text: "different" }] } } },
      }).fetch,
    };
    const held = await runNotionTurn({ ...input, confirmed: false });
    const result = await runNotionTurn({ ...input, confirmed: true, operationId: held.operationId });
    assert.equal(result.ok, false);
    assert.equal(result.verified, false);
    assert.equal(result.wrote, true);
    assert.equal(result.recovery, "verify_existing");
  });

  it("reports an API error and does not invent pages", async () => {
    const result = await runNotionTurn({
      token: "secret-token",
      disabled: false,
      text: "Search Notion for roadmap",
      confirmed: false,
      pageId: null,
      fetch: fakeFetch({ "POST /search": { status: 401, body: { message: "API token is invalid." } } }).fetch,
    });
    assert.equal(result.ok, false);
    assert.equal(result.pages.length, 0);
    assert.equal(result.errorCode, "reconnect_required");
    assert.equal(result.error.includes("secret-token"), false);
  });

  it("keeps one owner's disconnect off another owner", () => {
    setNotionPrefDirectory(mkdtempSync(join(tmpdir(), "mind-notion-")));
    writeNotionPref("owner-a", true);
    assert.equal(readNotionPref("owner-a").disabled, true);
    assert.equal(readNotionPref("owner-b").disabled, false);
    assert.equal(notionConnection("secret", true).state, "disconnected");
  });

  it("stores a tool run for one owner only", async () => {
    const tables = new Map<string, Map<string, { user_id: string; id: string }>>();
    const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join(" ");
      const table = "mind_tool_run";
      if (!tables.has(table)) tables.set(table, new Map());
      if (text.startsWith("insert")) {
        tables.get(table)?.set(`${values[0]}:${values[1]}`, { user_id: String(values[0]), id: String(values[1]) });
        return [];
      }
      return [...(tables.get(table)?.values() ?? [])].filter((row) => row.user_id === values[0]);
    }) as Sql;
    sql.query = async () => [];
    await writeToolRun(sql, "owner-a", { id: "r1", tool: "notion", action: "search", ok: true, detail: "2 pages" });
    await writeToolRun(sql, "owner-b", { id: "r2", tool: "notion", action: "search", ok: false, detail: "not connected" });
    const a = await readToolRuns(sql, "owner-a");
    const b = await readToolRuns(sql, "owner-b");
    assert.deepEqual(a.map((row) => row.id), ["r1"]);
    assert.deepEqual(b.map((row) => row.id), ["r2"]);
  });
});


describe("C5 Notion recovery remains bound to the selected destination", () => {
  it("distinguishes revoked credentials and insufficient permissions without attempting a write", async () => {
    for (const [status, recovery] of [[401, "reconnect"], [403, "permissions"]] as const) {
      let requests = 0;
      const result = await runNotionTurn({ token: "fixture", disabled: false, text: "append note to Notion page Plans", confirmed: true, pageId: "old-page", fetch: async () => { requests++; return { ok: false, status, json: async () => ({ message: "Denied" }) }; } });
      assert.equal(result.ok, false);
      assert.equal(result.recovery, recovery);
      assert.match(result.error, /same workspace/);
      assert.equal(result.wrote, false);
      assert.equal(requests, 1);
    }
  });
  it("does not treat one alternate result as ambiguity or rebind a removed pinned page", async () => {
    let requests = 0;
    const result = await runNotionTurn({ token: "fixture", disabled: false, text: "read Notion page Plans", confirmed: false, pageId: "removed", fetch: async () => { requests++; return { ok: true, status: 200, json: async () => ({ results: [{ object: "page", id: "other", url: "https://notion.so/other", properties: {} }] }) }; } });
    assert.equal(result.ambiguous, false);
    assert.equal(result.recovery, "page_unavailable");
    assert.match(result.error, /selected Notion page/);
    assert.equal(requests, 1);
  });
  it("a missing explicit workspace grant cannot fall through to another grant", async () => {
    const result = await runNotionTurn({ token: undefined, workspaceId: "removed-workspace", disabled: false, text: "read Notion page Plans", confirmed: false, pageId: null, fetch: async () => { throw new Error("must not call"); } });
    assert.equal(result.recovery, "workspace_removed");
    assert.equal(result.state, "disconnected");
  });
});

describe("notion turn circuit breaker", () => {
  it("refuses without calling Notion while open, counts 5xx only, and closes on a successful read", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const { notionTurnCircuitKey } = await import("./notion.ts");
    let clock = 15_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const key = notionTurnCircuitKey("owner-a");
    assert.equal(key, "owner:owner-a:notion");
    let calls = 0;
    const failing = (async () => { calls += 1; return { ok: false, status: 503, json: async () => ({ message: "down" }) }; }) as Parameters<typeof runNotionTurn>[0]["fetch"];
    const healthy = (async () => { calls += 1; return { ok: true, status: 200, json: async () => ({ results: [{ object: "page", id: "page-1", url: "https://notion.so/page-1", properties: {} }] }) }; }) as Parameters<typeof runNotionTurn>[0]["fetch"];
    const deps = (fetch: typeof failing) => ({ token: "fixture", disabled: false, text: "search Notion for Plans", confirmed: false, pageId: null, fetch, ownerId: "owner-a", breaker: { circuits, key } });
    // A 400 is not an upstream failure.
    const refused = await runNotionTurn(deps((async () => { calls += 1; return { ok: false, status: 400, json: async () => ({ message: "bad" }) }; }) as typeof failing));
    assert.equal(refused.ok, false);
    assert.equal(circuits.snapshot(key)?.consecutiveFailures ?? 0, 0);
    assert.equal((await runNotionTurn(deps(failing))).ok, false);
    assert.equal((await runNotionTurn(deps(failing))).ok, false);
    assert.equal(circuits.snapshot(key)?.state, "open");
    const before = calls;
    const paused = await runNotionTurn(deps(healthy));
    assert.equal(paused.ok, false);
    assert.match(paused.error, /paused after repeated upstream failures/);
    assert.equal(calls, before, "no Notion request while the breaker is open");
    clock += 6_000;
    const recovered = await runNotionTurn(deps(healthy));
    assert.equal(recovered.ok, true);
    assert.equal(recovered.action, "search");
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });
});

describe("notion turn default breaker resolution", () => {
  it("uses the shared registry on the owner key for the production fetch and stays exempt for an injected fetch", async () => {
    const { readFileSync: readSource } = await import("node:fs");
    const source = readSource(new URL("./notion.ts", import.meta.url), "utf8");
    // Default breaker resolves production fetch to the shared registry; injected fetch stays exempt.
    assert.match(source, /fetchImpl !== \(fetch as unknown as FetchLike\)/);
    assert.match(source, /return \{ circuits: sharedIntegrationCircuits, key: notionTurnCircuitKey\(ownerId\) \};/);
    assert.match(source, /return \{ circuits: null, key: notionTurnCircuitKey\(ownerId\) \};/);
    // Every verifyAppend call passes the resolved breaker (not the raw optional input) so post-append
    // verification reads are gated in production too.
    assert.doesNotMatch(source, /breaker: input\.breaker/);
    const verifyLines = source.split("\n").filter((line) => line.includes("return verifyAppend({"));
    assert.equal(verifyLines.length, 3);
    for (const line of verifyLines) assert.match(line, /breaker,/, "verifyAppend must receive the resolved breaker");
  });
});

describe("notion append verification breaker", () => {
  it("post-append verification read is refused without contacting Notion while the breaker is open", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const { memoryStore } = await import("./notion-test-fixture.ts");
    const clock = 18_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const key = "owner:owner-a:notion";
    const { store } = memoryStore();
    const { createHash } = await import("node:crypto");
    const note = "new note";
    const fingerprint = createHash("sha256").update(JSON.stringify(["ws-1", note, "p1"])).digest("hex");
    await store.prepare({
      id: "op-verify-1", workspaceId: "ws-1", fingerprint, state: "accepted",
      page: { id: "p1", title: "Roadmap", url: "https://www.notion.so/p1", kind: "page" }, blockIds: ["blk-1"],
    });
    let calls = 0;
    const fetchStub = (async () => { calls += 1; return { ok: false, status: 503, json: async () => ({}) }; }) as Parameters<typeof runNotionTurn>[0]["fetch"];
    const run = () => runNotionTurn({
      token: "fixture", disabled: false, text: "Append " + note + " to the Notion page about roadmap",
      confirmed: false, pageId: "p1", fetch: fetchStub, operationStore: store,
      operationId: "op-verify-1", workspaceId: "ws-1", ownerId: "owner-a", breaker: { circuits, key },
    });
    assert.equal((await run()).verified, false);
    assert.equal((await run()).verified, false);
    assert.equal(circuits.snapshot(key)?.state, "open");
    const before = calls;
    const paused = await run();
    assert.equal(paused.verified, false);
    assert.match(paused.error, /paused after repeated upstream failures|did not return a write result|not found during the bounded check/i);
    assert.equal(calls, before, "no verification read while the breaker is open");
  });
});

describe("notion breaker half-open trial resolution", () => {
  it("closes the breaker when a trial receives a client refusal from a reachable workspace", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const { memoryStore } = await import("./notion-test-fixture.ts");
    let clock = 21_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:owner-t:notion";
    const { store } = memoryStore();
    const reply = (status: number) => (async () => ({ ok: status >= 200 && status < 300, status, json: async () => ({}) })) as Parameters<typeof runNotionTurn>[0]["fetch"];
    const run = (status: number) => runNotionTurn({
      token: "fixture", disabled: false, text: "Read the Notion page about roadmap",
      confirmed: false, pageId: "p1", fetch: reply(status), operationStore: store,
      operationId: "op-trial-1", workspaceId: "ws-1", ownerId: "owner-t", breaker: { circuits, key },
    });
    await run(503);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const refused = await run(404);
    assert.equal(refused.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a 404 refusal is a live Notion answer, not an outage");
  });
});

describe("notion body-read timeout", () => {
  it("records an outage when the 2xx response body read is aborted by the deadline", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 22_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:owner-nto:notion";
    const failing = (async () => ({ ok: false, status: 503, json: async () => ({ message: "down" }) })) as Parameters<typeof runNotionTurn>[0]["fetch"];
    const timedOut = (async () => ({
      ok: true, status: 200,
      json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    })) as Parameters<typeof runNotionTurn>[0]["fetch"];
    const run = (fetchImpl: typeof failing) => runNotionTurn({
      token: "fixture", disabled: false, text: "search Notion for Plans", confirmed: false,
      pageId: null, fetch: fetchImpl, ownerId: "owner-nto", breaker: { circuits, key },
    });
    await run(failing);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const timedOutResult = await run(timedOut);
    assert.equal(timedOutResult.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "open", "a body-read timeout must stay an outage");
  });
});
