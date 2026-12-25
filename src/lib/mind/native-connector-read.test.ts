import assert from "node:assert/strict";
import test from "node:test";
import { executeNativeRead } from "./native-connector-read.server.ts";
import { nativeReadRequest, selectNativeNotionWorkspace } from "./native-connector-read.ts";
import type { StoredConnection } from "./connectors/store.ts";
const owner = "owner-a";
const fixture = (connector: StoredConnection["connector"], scopes: string): StoredConnection => ({ connector, ownerId: owner, externalAccountId: "subject-1", grantGeneration: "grant-a", accessTokenEnc: "fixture-cipher", accountLabel: "Fixture account", workspaceId: "workspace-a", connectedAt: "2026-11-30T00:00:00Z", scopes });
test("Drive search uses a fixed host, exact account and escaped metadata-only filter", async () => {
  const calls: string[] = [];
  const result = await executeNativeRead(owner, { connector: "google_drive", query: "owner's notes" }, fixture("google_drive", "https://www.googleapis.com/auth/drive.readonly"), "fixture-secret", {
    stillAuthorized: async () => true, fetch: async (input, init) => { const url = new URL(String(input)); calls.push(url.href); assert.equal(init?.redirect, "error"); assert.equal(init?.method, "GET");
      if (url.hostname === "openidconnect.googleapis.com") return Response.json({ sub: "subject-1" });
      assert.equal(url.origin, "https://www.googleapis.com"); assert.equal(url.pathname, "/drive/v3/files"); assert.equal(url.searchParams.get("q"), "trashed = false and name contains 'owner\\'s notes'");
      return Response.json({ files: [{ name: "Example document", webViewLink: "https://drive.google.com/open?id=example" }], nextPageToken: "more" }); }
  });
  assert.equal(result.ok, true); assert.match(result.text, /Example document/); assert.match(result.text, /bounded first page/); assert(!result.text.includes("fixture-secret")); assert.equal(calls.length, 2);
});
test("Wrong account, missing scope and revocation fail before resource reads", async () => {
  let calls = 0;
  const deps = { stillAuthorized: async () => true, fetch: async () => { calls++; return Response.json({ sub: "wrong-subject" }); } };
  const request = { connector: "gmail" as const, query: "in:inbox" };
  assert.equal((await executeNativeRead(owner, request, fixture("gmail", "openid"), "fixture", deps)).ok, false); assert.equal(calls, 0);
  assert.equal((await executeNativeRead(owner, request, fixture("gmail", "https://www.googleapis.com/auth/gmail.readonly"), "fixture", deps)).ok, false); assert.equal(calls, 1);
  assert.equal((await executeNativeRead(owner, request, fixture("gmail", "https://www.googleapis.com/auth/gmail.readonly"), "fixture", { ...deps, stillAuthorized: async () => false })).ok, false); assert.equal(calls, 1);
});
test("Notion search always uses the fixed read-only search endpoint; query text never becomes a write", async () => {
  let calls = 0;
  const result = await executeNativeRead(owner, { connector: "notion", query: "update blueprint" }, fixture("notion", ""), "fixture", { stillAuthorized: async () => true, fetch: async (url, init) => {
    calls++; assert.equal(url, "https://api.notion.com/v1/search"); assert.equal(init?.method, "POST"); assert.deepEqual(JSON.parse(String(init?.body)), { query: "update blueprint", page_size: 10 }); return Response.json({ results: [{ title: [{ plain_text: "Blueprint" }], url: "https://www.notion.so/example" }] });
  }});
  assert.equal(result.ok, true); assert.match(result.text, /Blueprint/); assert.equal(calls, 1);
});

 test("A canceled native connector request performs no network read", async () => {
  const controller = new AbortController(); controller.abort();
  let sent = 0;
  const result = await executeNativeRead(owner, { connector: "google_drive", query: "invoice" }, fixture("google_drive", "https://www.googleapis.com/auth/drive.readonly"), "fixture-secret", {
    signal: controller.signal, stillAuthorized: async () => true, fetch: async () => { sent++; return Response.json({}); }
  });
  assert.equal(result.ok, false); assert.equal(sent, 0);
 });

 test("a Notion read never chooses a different workspace when selection is absent or stale",()=>{
 const grants=[{workspaceId:"workspace-a"},{workspaceId:"workspace-b"}];
 assert.equal(selectNativeNotionWorkspace(undefined,grants).ok,false);
 assert.equal(selectNativeNotionWorkspace("removed",grants).ok,false);
 assert.deepEqual(selectNativeNotionWorkspace("workspace-b",grants),{ok:true,workspaceId:"workspace-b"});
 assert.deepEqual(selectNativeNotionWorkspace(undefined,[grants[0]]),{ok:true,workspaceId:"workspace-a"});
 });
 test("YouTube channel reads verify the Google subject and use only the owner channels endpoint",async()=>{
 let sent=0,marks=0;
 const read=nativeReadRequest("Could you list my YouTube channels?");assert.ok(read);
 const result=await executeNativeRead(owner,read,fixture("youtube","https://www.googleapis.com/auth/youtube.readonly"),"fixture-secret",{
 stillAuthorized:async()=>true,onDispatch:()=>marks++,fetch:async(input,init)=>{sent++;const url=new URL(String(input));assert.equal(init?.method,"GET");if(url.hostname==="openidconnect.googleapis.com")return Response.json({sub:"subject-1"});assert.equal(url.origin,"https://www.googleapis.com");assert.equal(url.pathname,"/youtube/v3/channels");assert.equal(url.searchParams.get("mine"),"true");return Response.json({items:[{id:"UC123",snippet:{title:"Fixture channel"}}]});}});
 assert.equal(result.ok,true);assert.match(result.text,/Fixture channel/);assert.equal(sent,2);assert.equal(marks,2);
 });

test("pauses native connector reads after repeated upstream failures and recovers after the cooldown", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 1_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
  const key = "owner:owner-a:oauth:google_drive";
  let calls = 0;
  let fail = true;
  const fetcher = (async (input: RequestInfo | URL) => {
    calls += 1;
    const url = new URL(String(input));
    if (fail) return new Response("", { status: 503 });
    if (url.hostname === "openidconnect.googleapis.com") return Response.json({ sub: "subject-1" });
    return Response.json({ files: [{ name: "Fixture file" }] });
  }) as unknown as typeof fetch;
  const deps = { stillAuthorized: async () => true, fetch: fetcher, circuits };
  const grant = fixture("google_drive", "https://www.googleapis.com/auth/drive.readonly");

  for (let attempt = 0; attempt < 2; attempt++) {
    const failed = await executeNativeRead(owner, { connector: "google_drive", query: "x" }, grant, "fixture-secret", deps);
    assert.equal(failed.ok, false);
  }
  assert.equal(circuits.snapshot(key)?.state, "open");
  const callsBeforePause = calls;
  const paused = await executeNativeRead(owner, { connector: "google_drive", query: "x" }, grant, "fixture-secret", deps);
  assert.equal(paused.ok, false);
  assert.match(paused.text, /paused after repeated upstream failures/);
  assert.match(paused.text, /Nothing was read/);
  assert.equal(calls, callsBeforePause, "an open circuit makes no request");

  clock += 6_000;
  fail = false;
  const recovered = await executeNativeRead(owner, { connector: "google_drive", query: "x" }, grant, "fixture-secret", deps);
  assert.equal(recovered.ok, true);
  assert.equal(circuits.snapshot(key)?.state, "closed");

  // An account mismatch does not count as an upstream outage.
  const fresh = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
  const mismatch = await executeNativeRead(owner, { connector: "google_drive", query: "x" }, grant, "fixture-secret", {
    stillAuthorized: async () => true,
    fetch: (async () => Response.json({ sub: "different-subject" })) as unknown as typeof fetch,
    circuits: fresh,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(fresh.snapshot(key)?.consecutiveFailures, 0);
});

test("a client refusal or an account mismatch resolves a half-open native read trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 5_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-a:oauth:google_drive";
  const grant = fixture("google_drive", "https://www.googleapis.com/auth/drive.readonly");
  const deps = (status: number, body: unknown = {}) => ({
    stillAuthorized: async () => true,
    fetch: (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch,
    circuits,
  });
  const failed = await executeNativeRead(owner, { connector: "google_drive", query: "x" }, grant, "fixture-secret", deps(503));
  assert.equal(failed.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  // A 401 refusal still means Google answered.
  await executeNativeRead(owner, { connector: "google_drive", query: "x" }, grant, "fixture-secret", deps(401));
  assert.equal(circuits.snapshot(key)?.state, "closed");
  // An account mismatch guard during a fresh trial also releases the lease.
  const failing = deps(503);
  await executeNativeRead(owner, { connector: "google_drive", query: "x" }, grant, "fixture-secret", failing);
  clock += 5_000;
  const mismatch = await executeNativeRead(owner, { connector: "google_drive", query: "x" }, grant, "fixture-secret", {
    stillAuthorized: async () => true,
    fetch: (async () => Response.json({ sub: "different-subject" })) as unknown as typeof fetch,
    circuits,
  });
  assert.equal(mismatch.ok, false);
  assert.notEqual(circuits.snapshot(key)?.state, "half_open", "a local guard must not hold the trial lease");
});

test("a caller abort during an admitted native read releases the half-open trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 15_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:" + owner + ":oauth:google_drive";
  const grants = fixture("google_drive", "https://www.googleapis.com/auth/drive.readonly");
  const request = { connector: "google_drive" as const, query: "invoice" };
  await executeNativeRead(owner, request, grants, "fixture-secret", { stillAuthorized: async () => true, circuits, fetch: async () => new Response("down", { status: 503 }) });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  const controller = new AbortController();
  const result = await executeNativeRead(owner, request, grants, "fixture-secret", {
    stillAuthorized: async () => true, circuits, signal: controller.signal,
    fetch: async () => { controller.abort(); throw Object.assign(new Error("aborted"), { name: "AbortError" }); },
  });
  assert.equal(result.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a caller abort is not an upstream outage");
});

test("a local dispatch callback throw is not an upstream outage and sends nothing", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const clock = 25_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:" + owner + ":oauth:google_drive";
  const grant = fixture("google_drive", "https://www.googleapis.com/auth/drive.readonly");
  let calls = 0;
  const result = await executeNativeRead(owner, { connector: "google_drive", query: "invoice" }, grant, "fixture-secret", {
    stillAuthorized: async () => true, circuits,
    onDispatch: () => { throw new Error("usage journal unavailable"); },
    fetch: (async () => { calls += 1; return Response.json({}); }) as unknown as typeof fetch,
  });
  assert.equal(result.ok, false);
  assert.equal(calls, 0, "a local callback throw must happen before any request");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local callback throw is not an outage");
});

test("a local authorization recheck throw after admission is not recorded as an upstream outage", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 31_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:" + owner + ":oauth:google_drive";
  const grant = fixture("google_drive", "https://www.googleapis.com/auth/drive.readonly");
  const request = { connector: "google_drive" as const, query: "invoice" };
  await executeNativeRead(owner, request, grant, "fixture-secret", {
    stillAuthorized: async () => true, circuits,
    fetch: (async () => new Response("down", { status: 503 })) as unknown as typeof fetch,
  });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  // The cooldown elapsed; a local throw from the authorization recheck must be
  // treated as a local guard and release the trial lease, not record an outage.
  let calls = 0;
  const result = await executeNativeRead(owner, request, grant, "fixture-secret", {
    stillAuthorized: async () => { throw new Error("halt storage unavailable"); }, circuits,
    fetch: (async () => { calls += 1; return Response.json({}); }) as unknown as typeof fetch,
  });
  assert.equal(result.ok, false);
  assert.equal(calls, 0, "no request is sent when the authorization recheck throws");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local recheck throw must not re-open the breaker");
});

test("a 2xx response with unparseable JSON is a shape guard, not a native-read outage", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 37_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:" + owner + ":oauth:google_drive";
  const grant = fixture("google_drive", "https://www.googleapis.com/auth/drive.readonly");
  const request = { connector: "google_drive" as const, query: "invoice" };
  await executeNativeRead(owner, request, grant, "fixture-secret", {
    stillAuthorized: async () => true, circuits,
    fetch: (async () => new Response("down", { status: 503 })) as unknown as typeof fetch,
  });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  // Google answers 2xx with a body that is not JSON: the shape defect must
  // release the half-open trial lease, not count as an upstream outage.
  const result = await executeNativeRead(owner, request, grant, "fixture-secret", {
    stillAuthorized: async () => true, circuits,
    fetch: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.hostname === "openidconnect.googleapis.com") return Response.json({ sub: grant.externalAccountId });
      return new Response("not json at all", { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch,
  });
  assert.equal(result.ok, false);
  assert.match(result.text, /unexpected response/i);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a post-2xx shape defect must not re-open the breaker");
});
