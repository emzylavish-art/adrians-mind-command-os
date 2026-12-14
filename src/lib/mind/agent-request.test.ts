import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { canRetryAgentRequest, isNativeAgentRead, snapshotAgentRequest, summarizeAgentModelRounds } from "./agent-request.ts";

test("agent approval retry retains exact owner, task, project and bytes after selection changes", () => {
  const input = { goal: "Check the original synthetic project", modelTier: "Fast" as const, projectId: "original-project", chatId: "original-chat", notionWorkspaceId: "original-notion-workspace", freeOnly: false, projects: ["Original"], chats: ["Original chat"], notes: ["Original note"], images: [{ dataUrl: "data:image/png;base64,original", origin: "uploaded" }] };
  const snapshot = snapshotAgentRequest("owner-A", "agent:fixture", input);
  input.projectId = "new-project"; input.chatId = "new-chat"; input.notionWorkspaceId = "new-notion-workspace"; input.notes[0] = "new note"; input.images[0].dataUrl = "different";
  const body = JSON.parse(snapshot.body);
  assert.equal(body.operationId, "agent:fixture"); assert.equal(body.taskId, "agent:fixture");
  assert.equal(body.projectId, "original-project"); assert.equal(body.chatId, "original-chat"); assert.equal(body.notionWorkspaceId, "original-notion-workspace"); assert.equal(body.expectedOwnerId, "owner-A"); assert.equal(body.images[0].dataUrl, "data:image/png;base64,original");
  assert.deepEqual(body.notes, ["Original note"]);
  const denied = { ok: false, operationId: "agent:fixture", dispatched: false };
  assert.equal(canRetryAgentRequest(snapshot, "owner-A", denied), true);
  assert.equal(canRetryAgentRequest(snapshot, "owner-B", denied), false);
  assert.equal(canRetryAgentRequest(snapshot, "owner-A", { ...denied, operationId: "different" }), false);
  assert.equal(canRetryAgentRequest(snapshot, "owner-A", { ...denied, retryable: false }), false);
  for (const dispatched of [undefined, true, "false"]) assert.equal(canRetryAgentRequest(snapshot, "owner-A", { ...denied, dispatched }), false);
});

test("agent snapshots refuse oversized requests without truncating or inventing a replacement identity", () => {
  const body = { goal: "Synthetic", modelTier: "Auto" as const, projectId: null, freeOnly: false, projects: [], chats: [], notes: [], images: [{ dataUrl: "x".repeat(2_500_000) }] };
  assert.throws(() => snapshotAgentRequest("owner", "agent:fixture", body), /too large/);
  assert.throws(() => snapshotAgentRequest("", "agent:fixture", { ...body, images: [] }), /verified owner/);
});

test("mounted planner sends its immutable snapshot and retries only the proven unsent operation", () => {
  const source = readFileSync(new URL("../../components/mind/command-app.tsx", import.meta.url), "utf8");
  const section = source.slice(source.indexOf("async function runPlanner("), source.indexOf("async function runPlanner(") + 6500);
  assert.match(section, /body: requestSnapshot\.body/);
  assert.match(section, /canRetryAgentRequest\(requestSnapshot, draftOwner, payload\)/);
  assert.match(section, /runPlanner\(requestSnapshot\)/);
  assert.match(section, /turnOwner\.current !== requestSnapshot\.ownerId/);
});

test("planner receipts distinguish requested and returned models and never fill missing proof with configuration", () => {
  const rows = summarizeAgentModelRounds([
    { step: 1, provider: "xai", requestedModel: "requested-fixture", reportedModel: "returned-fixture", requestId: "request-fixture", state: "responded" },
    { step: 2, provider: "xai", requestedModel: "requested-fixture", state: "not_sent" },
    { step: 3, state: "made_up_success" },
  ]);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /requested requested-fixture · reported returned-fixture/);
  assert.match(rows[1], /reported not supplied · not sent/);
  assert.ok(rows.every(row => /No billed amount was supplied; task output remains unverified/.test(row)));
});

 test("agent connector path keeps owner, context and halt checks before execution, without paid model fallback", () => {
  const app = readFileSync(new URL("../../components/mind/command-app.tsx", import.meta.url), "utf8");
  const planner = app.slice(app.indexOf("async function runPlanner("), app.indexOf("async function runPlanner(") + 7000);
  assert.match(planner, /chatId: active && !active\.temporary \? active\.id : undefined/);
  assert.match(planner, /currentFreeOnly\.current && !native/);
  const server = readFileSync(new URL("./agent-run.server.ts", import.meta.url), "utf8");
  const gate = server.indexOf("read.body.expectedOwnerId !== userId");
  const scope = server.indexOf("await readAuthorizedAgentContext(userId, read.body)");
  const call = server.indexOf("await readAuthorizedNativeConnector(userId, native");
  assert.ok(gate > 0 && scope > gate && call > scope);
  assert.ok(server.indexOf("await haltIsOn(userId)") < call);
  assert.ok(server.indexOf("resolveXaiInferenceApiKey(process.env)") > call);
  assert.match(server, /retryable: false, modelRounds: \[\]/);
 });


test("only a fresh explicit text-only connector read bypasses model routing", () => {
  assert.equal(isNativeAgentRead("Search my Notion for release", 0, false), true);
  assert.equal(isNativeAgentRead("Search my Notion for release", 1, false), false);
  assert.equal(isNativeAgentRead("Search my Notion for release", 0, true), false);
  assert.equal(isNativeAgentRead("Delete my Notion page", 0, false), false);
});
