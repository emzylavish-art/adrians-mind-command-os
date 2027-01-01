import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyWorkspace, memoriesForChat, workspaceForChat } from "./workspace.ts";

test("PR #352: archived projects and their memories/files are excluded from chat context", () => {
  const ws = emptyWorkspace();
  const activeProj = {
    id: "proj-active",
    name: "Active",
    description: "",
    color: "#22d3ee",
    createdAt: "2027-01-01T00:00:00Z",
    archived: false,
  };
  const archivedProj = {
    id: "proj-archived",
    name: "Archived",
    description: "",
    color: "#64748b",
    createdAt: "2027-01-01T00:00:00Z",
    archived: true,
  };
  ws.projects = [activeProj, archivedProj];
  ws.memories = [
    { id: "m-global", text: "global", scope: "global", projectId: null, chatId: null, createdAt: "2027-01-01T00:00:00Z", source: "user" },
    { id: "m-active", text: "active", scope: "project", projectId: "proj-active", chatId: null, createdAt: "2027-01-01T00:00:00Z", source: "user" },
    { id: "m-archived", text: "archived", scope: "project", projectId: "proj-archived", chatId: null, createdAt: "2027-01-01T00:00:00Z", source: "user" },
  ] as typeof ws.memories;
  ws.files = [
    { id: "f-active", name: "a.txt", projectId: "proj-active", archived: false },
    { id: "f-archived", name: "b.txt", projectId: "proj-archived", archived: false },
  ] as typeof ws.files;

  const archivedChat = {
    id: "c-arch",
    title: "Arch",
    projectId: "proj-archived",
    memory: "on" as const,
    temporary: false,
    messages: [],
    createdAt: "2027-01-01T00:00:00Z",
    updatedAt: "2027-01-01T00:00:00Z",
  } as unknown as Parameters<typeof workspaceForChat>[1];

  const activeChat = { ...archivedChat, id: "c-act", projectId: "proj-active" };

  assert.deepEqual(memoriesForChat(ws, archivedChat).map((m) => m.id), ["m-global"]);
  assert.deepEqual(workspaceForChat(ws, archivedChat).projects, []);
  assert.deepEqual(workspaceForChat(ws, archivedChat).files, []);

  assert.deepEqual(memoriesForChat(ws, activeChat).map((m) => m.id), ["m-global", "m-active"]);
  assert.deepEqual(workspaceForChat(ws, activeChat).projects.map((p) => p.id), ["proj-active"]);
  assert.deepEqual(workspaceForChat(ws, activeChat).files.map((f) => f.id), ["f-active"]);
});
