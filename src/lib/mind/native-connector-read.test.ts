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
