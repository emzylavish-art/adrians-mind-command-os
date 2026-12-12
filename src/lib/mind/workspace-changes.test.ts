import assert from "node:assert/strict";
import { test } from "node:test";
import { applyWorkspaceChanges, planWorkspaceChanges, validateWorkspaceChanges } from "./workspace-changes.ts";
import { createChat, emptyWorkspace, normalizeWorkspace } from "./workspace.ts";

test("changed resources preserve client order while unchanged collections are omitted", () => {
  const first = createChat(emptyWorkspace(), { memory: "off", temporary: false, autonomy: "ask", projectId: null });
  const second = createChat(first.ws, { memory: "off", temporary: false, autonomy: "ask", projectId: null });
  const changes = planWorkspaceChanges(first.ws, second.ws);
  assert.equal(changes.upserts.chats?.length, 1); assert.equal(changes.upserts.memories, undefined);
  assert.deepEqual(normalizeWorkspace(applyWorkspaceChanges(first.ws, changes)), normalizeWorkspace(second.ws));
});

test("explicit resource deletion creates tombstones even for a legacy caller", () => {
  const first = createChat(emptyWorkspace(), { memory: "off", temporary: false, autonomy: "ask", projectId: null });
  const changed = applyWorkspaceChanges(first.ws, { version: 1, upserts: {}, deletes: { chats: [first.chat.id] } });
  assert.deepEqual(changed.chats, []); assert.deepEqual(changed.deletedChatIds, [first.chat.id]);
});

test("delta validation rejects oversized, unknown, duplicate, and contradictory resources", () => {
  assert.equal(validateWorkspaceChanges({ version: 1, upserts: {}, deletes: {} }).ok, true);
  assert.equal(validateWorkspaceChanges({ version: 1, upserts: { secrets: [{ id: "x" }] }, deletes: {} }).ok, false);
  assert.equal(validateWorkspaceChanges({ version: 1, upserts: { chats: [{ id: "x" }, { id: "x" }] }, deletes: {} }).ok, false);
  assert.equal(validateWorkspaceChanges({ version: 1, upserts: { chats: [{ id: "x" }] }, deletes: { chats: ["x"] } }).ok, false);
  assert.equal(validateWorkspaceChanges({ version: 1, upserts: { chats: [{ id: "x", content: "x".repeat(1_500_000) }] }, deletes: {} }).ok, false);
});

test("incremental account saves retain recovery, file deletion and reviewed tool scope across reload", () => {
  const initial = emptyWorkspace();
  const recovery = { id: "op", at: "2026-11-26T10:00:00Z", action: "notion", target: "original page", message: "Read back before retry", state: "open" as const };
  const updated = { ...initial, recovery: [recovery], deletedFileIds: ["removed"], toolPermissions: { search_notes: false, search_files: false, list_project_tasks: false, list_agents: false, list_schedules: false, research_web: false } };
  const delta = planWorkspaceChanges(initial, updated);
  assert.equal(validateWorkspaceChanges(JSON.parse(JSON.stringify(delta))).ok, true);
  assert.deepEqual(normalizeWorkspace(applyWorkspaceChanges(initial, delta)), normalizeWorkspace(updated));
  assert.equal(normalizeWorkspace(applyWorkspaceChanges(initial, delta)).toolPermissions?.list_schedules, false);
  const resolved = { ...updated, recovery: [{ ...recovery, state: "resolved" as const }] };
  assert.deepEqual(normalizeWorkspace(applyWorkspaceChanges(updated, planWorkspaceChanges(updated, resolved))), normalizeWorkspace(resolved));
  assert.equal(validateWorkspaceChanges({ ...delta, toolPermissions: { search_files: false, list_project_tasks: false, list_agents: false, list_schedules: false, research_web: false } }).ok, true);
  assert.equal(validateWorkspaceChanges({ ...delta, toolPermissions: { unknown_permission: true } }).ok, false);
});
