import assert from "node:assert/strict";
import { test } from "node:test";
import { addMemory, createChat, deleteMemory, emptyWorkspace, reviseMemory, workspaceForChat } from "../workspace.ts";
import { effectiveContextPolicy, freshContextPolicy } from "./context-policy.ts";
import { memoryPolicyRevision, validateMemoryDispatch } from "./dispatch-policy.ts";
import { assertCurrentMemoryContext, readAuthorizedAgentContext } from "./dispatch-policy.server.ts";
import type { Sql } from "../../db.ts";

async function setup() {
  const owner = { ...emptyWorkspace(), projects: [{ id: "p", name: "Fixture project", description: "", createdAt: "2026-01-01T00:00:00.000Z" }] };
  const created = createChat(owner, { memory: "on", autonomy: "ask", temporary: false, projectId: "p" });
  const workspace = addMemory(created.ws, { scope: "project", projectId: "p", chatId: null, text: "Private current note", source: "fixture" });
  const body = { chatId: created.chat.id, memory: "on", memoryContext: workspace.memories.map(({ id, text }) => ({ id, text })), memoryPolicyRevision: await memoryPolicyRevision(workspace, created.chat) };
  return { workspace, chat: created.chat, body };
}

test("C1/AA007-008: saved context is rejected after memory-off, deletion, archive or revision", async () => {
  const { workspace, chat, body } = await setup();
  assert.equal((await validateMemoryDispatch(workspace, body)).ok, true);
  const changed = [
    { ...workspace, projects: [] },
    { ...workspace, chats: [{ ...chat, memory: "off" as const }] },
    deleteMemory(workspace, workspace.memories[0].id),
    { ...workspace, memories: workspace.memories.map((note) => ({ ...note, archived: true })) },
    reviseMemory(workspace, workspace.memories[0].id, "Corrected note"),
    { ...workspace, chats: [{ ...chat, projectId: "other" }] },
  ];
  for (const current of changed) assert.equal((await validateMemoryDispatch(current, body)).ok, false);
});

test("unknown owner/conversation cannot replay saved notes, including legacy revisionless payloads", async () => {
  const { body, workspace } = await setup();
  assert.equal((await validateMemoryDispatch(emptyWorkspace(), body)).ok, false);
  assert.equal((await validateMemoryDispatch(workspace, { ...body, memoryPolicyRevision: undefined })).ok, true);
  assert.equal((await validateMemoryDispatch(deleteMemory(workspace, workspace.memories[0].id), { ...body, memoryPolicyRevision: undefined })).ok, false);
});

test("authoritative dispatch rereads the authenticated owner, including revocation between two calls", async () => {
  const { workspace, body } = await setup();
  let current = workspace;
  const owners: unknown[] = [];
  const sql = (async (_strings: TemplateStringsArray, owner: unknown) => {
    owners.push(owner);
    return owner === "a" ? [{ payload: current }] : [];
  }) as unknown as Sql;
  sql.query = async () => [];
  assert.equal((await assertCurrentMemoryContext("a", body, sql)).ok, true);
  current = deleteMemory(current, current.memories[0].id);
  assert.equal((await assertCurrentMemoryContext("a", body, sql)).ok, false);
  assert.equal((await assertCurrentMemoryContext("b", body, sql)).ok, false);
  assert.deepEqual(owners, ["a", "a", "b"]);
});

test("C1/AA009: fresh context excludes history and copied bot knowledge; ordinary memory-off preserves history", async () => {
  const { workspace, chat } = await setup();
  assert.equal(effectiveContextPolicy({ ...chat, memory: "off" }).history, true);
  const fresh = { ...chat, memory: "off" as const, contextPolicy: freshContextPolicy() };
  const current = { ...workspace, chats: [fresh] };
  assert.equal((await validateMemoryDispatch(current, { chatId: chat.id, memory: "off", memoryContext: [], history: [{ role: "user", content: "old" }] })).ok, false);
  assert.equal((await validateMemoryDispatch(current, { chatId: chat.id, memory: "off", memoryContext: [], history: [], botKnowledge: "old" })).ok, false);
  assert.equal((await validateMemoryDispatch(current, { chatId: chat.id, memory: "off", memoryContext: [], history: [], botKnowledge: "" })).ok, true);
});

test("explicit project-document permission is independent of personal memory and denied in temporary chats", () => {
  const owner = { ...emptyWorkspace(), projects: [{ id: "p", name: "Fixture project", description: "", createdAt: "2026-01-01T00:00:00.000Z" }] };
  const made = createChat(owner, { memory: "off", temporary: false, projectId: "p", autonomy: "ask" });
  const workspace = { ...made.ws, files: [{ id: "file", name: "plan.txt", text: "project plan", bytes: 12, projectId: "p", createdAt: "2026-01-01T00:00:00.000Z" }] };
  const permitted = { ...made.chat, contextPolicy: { projectDocuments: true } };
  assert.equal(workspaceForChat(workspace, permitted).files.length, 1);
  assert.deepEqual(workspaceForChat(workspace, permitted).memories, []);
  assert.deepEqual(workspaceForChat(workspace, { ...permitted, temporary: true }).files, []);
});

test("planner uses current owner records and rejects revoked legacy name/title/note payloads at each step", async () => {
  const { workspace, chat } = await setup();
  let current = { ...workspace, projects: [{ id: "p", name: "Private project", description: "", createdAt: "2026-01-01T00:00:00.000Z" }] };
  const sql = (async (_strings: TemplateStringsArray, owner: unknown) => owner === "owner" ? [{ payload: current }] : []) as unknown as Sql;
  sql.query = async () => [];
  const body = { chatId: chat.id, projects: ["Private project"], chats: [chat.title], notes: current.memories.map((note) => note.text) };
  const allowed = await readAuthorizedAgentContext("owner", body, sql);
  assert.equal(allowed.ok, true);
  if (allowed.ok) {
    assert.equal(allowed.workspace.projects[0].id, "p");
    assert.equal(allowed.workspace.memories[0].scope, "project");
    assert.equal(allowed.workspace.memories[0].id, workspace.memories[0].id);
  }
  assert.equal((await readAuthorizedAgentContext("other-owner", body, sql)).ok, false);
  assert.equal((await readAuthorizedAgentContext("owner", { ...body, chatId: undefined }, sql)).ok, false);
  current = deleteMemory(current, current.memories[0].id);
  assert.equal((await readAuthorizedAgentContext("owner", body, sql)).ok, false);
  assert.equal((await readAuthorizedAgentContext("owner", { notes: [], projects: [], chats: [] }, sql)).ok, true);
});

test("relevant prior conversation excerpt is rechecked after source changes", async () => {
  const { conversationRecall } = await import("./conversation-recall.ts");
  const current = createChat(emptyWorkspace(), { memory: "on", temporary: false, autonomy: "ask", projectId: null });
  const prior = { ...current.chat, id: "prior", title: "Juniper release", messages: [
    { id: "reply", role: "assistant" as const, at: "2026-01-01", content: "Juniper ships on Friday." },
    { id: "partial", role: "assistant" as const, at: "2026-01-02", content: "Juniper tentative", replyStatus: "interrupted" as const },
  ] };
  const ws = { ...current.ws, chats: [current.chat, prior] };
  const text = "What did we decide about Juniper?";
  const notes = conversationRecall(ws, current.chat, text);
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /Friday/);
  const body = { chatId: current.chat.id, text, memory: "on", memoryContext: notes };
  assert.equal((await validateMemoryDispatch(ws, body)).ok, true);
  for (const update of [{ archived: true }, { memory: "off" as const }, { temporary: true }, { projectId: "elsewhere" }, { contextPolicy: { history: false } }, { messages: [] }]) {
    const changed = { ...ws, chats: [current.chat, { ...prior, ...update }] };
    assert.deepEqual(conversationRecall(changed, current.chat, text), []);
    assert.equal((await validateMemoryDispatch(changed, body)).ok, false);
  }
  assert.deepEqual(conversationRecall({ ...ws, deletedChatIds: ["prior"] }, current.chat, text), []);
  assert.deepEqual(conversationRecall(ws, { ...current.chat, memory: "off" }, text), []);
  assert.equal((await validateMemoryDispatch(current.ws, body)).ok, false);
});

test("a named conversation can be read in order across pages and revalidated on each send", async () => {
  const { conversationRecall } = await import("./conversation-recall.ts");
  const current = createChat(emptyWorkspace(), { memory: "on", temporary: false, autonomy: "ask", projectId: null });
  const message = { id: "m", role: "assistant" as const, content: "0123456789".repeat(220), at: "2026-01-01" };
  const source = { ...current.chat, id: "prior", title: "Release notes", messages: [message] };
  const ws = { ...current.ws, chats: [current.chat, source] };
  const pages = [];
  for (const page of [1, 2]) {
    const text = 'read chat "Release notes" page ' + page;
    const notes = conversationRecall(ws, current.chat, text);
    assert.match(notes.at(-1)!.text, new RegExp("page " + page + " of 2"));
    const request = { text, chatId: current.chat.id, memory: "on", memoryContext: notes };
    assert.equal((await validateMemoryDispatch(ws, request)).ok, true);
    assert.equal((await validateMemoryDispatch(current.ws, request)).ok, false);
    pages.push(...notes.slice(0, -1).map(note => JSON.parse(note.text).excerpt));
  }
  assert.equal(pages.join(""), message.content);
  assert.match(conversationRecall(ws, current.chat, 'read chat "prior" page 3')[0].text, /outside/);
  assert.match(conversationRecall({ ...ws, chats: [...ws.chats, { ...source, id: "dup" }] }, current.chat, 'read chat "Release notes"')[0].text, /multiple/);
});

test("saved and unsaved dispatches fail closed for deleted or archived conversation identities", async () => {
  const { workspace, chat, body } = await setup();
  const deleted = { ...workspace, deletedChatIds: [chat.id] };
  const archived = { ...workspace, chats: workspace.chats.map(item => ({ ...item, archived: true })) };
  for (const candidate of [deleted, archived]) {
    assert.equal((await validateMemoryDispatch(candidate, body)).ok, false);
    assert.equal((await validateMemoryDispatch(candidate, {chatId: chat.id, text: "hello"})).ok, false);
  }
});

test("project conversation recall requires explicit permission on both source and destination", async () => {
  const { conversationRecall } = await import("./conversation-recall.ts");
  const { workspace, chat } = await setup();
  const current = { ...chat, contextPolicy: { projectConversations: true } };
  const source = { ...chat, id: "other", title: "Harbor", messages: [{ id: "reply", role: "assistant" as const, at: "2026-01-01", content: "Harbor decision was private." }] };
  const ws = { ...workspace, chats: [current, source] };
  const text = "What did we decide about Harbor?";
  assert.deepEqual(conversationRecall(ws, current, text), []);
  const allowed = {...ws, chats: [current, {...source, contextPolicy: {projectConversations: true}}]};
  const notes = conversationRecall(allowed, current, text);
  assert.equal(notes.length, 1);
  assert.equal((await validateMemoryDispatch(allowed, {chatId: current.id, memory: "on", text, memoryContext: notes})).ok, true);
  assert.equal((await validateMemoryDispatch(ws, {chatId: current.id, memory: "on", text, memoryContext: notes})).ok, false);
});


test("agent Files context is limited to current project documents explicitly authorized for the chat", async () => {
  const made = createChat(emptyWorkspace(), { memory: "off", autonomy: "ask", temporary: false, projectId: "project-a" });
  const projectChat = { ...made.chat, contextPolicy: { projectDocuments: true } };
  const current = {
    ...made.ws,
    projects: [
      { id: "project-a", name: "Project A", description: "", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "project-b", name: "Project B", description: "", createdAt: "2026-01-01T00:00:00.000Z" },
    ],
    chats: [projectChat],
    files: [
      { id: "allowed", name: "Allowed.md", text: "authorized content", bytes: 18, projectId: "project-a", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "other-project", name: "Other.md", text: "other project secret", bytes: 19, projectId: "project-b", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "archived", name: "Archived.md", text: "archived", bytes: 8, projectId: "project-a", createdAt: "2026-01-01T00:00:00.000Z", archived: true },
      { id: "disabled", name: "Disabled.md", text: "retrieval disabled", bytes: 18, projectId: "project-a", createdAt: "2026-01-01T00:00:00.000Z", retrievalDisabled: true },
    ],
  };
  const sql = (async () => [{ payload: current }]) as unknown as Sql;
  sql.query = async () => [];
  const body = { chatId: projectChat.id, projects: [], chats: [], notes: [] };
  const allowed = await readAuthorizedAgentContext("owner", body, sql);
  assert.equal(allowed.ok, true);
  if (allowed.ok) assert.deepEqual(allowed.workspace.files.map(file => file.id), ["allowed"]);

  const deniedChat = { ...projectChat, contextPolicy: { projectDocuments: false } };
  const denied = await readAuthorizedAgentContext("owner", body, (async () => [{ payload: { ...current, chats: [deniedChat] } }]) as unknown as Sql);
  assert.equal(denied.ok, true);
  if (denied.ok) assert.deepEqual(denied.workspace.files, []);

  const temporary = { ...projectChat, temporary: true };
  const tempResult = await readAuthorizedAgentContext("owner", body, (async () => [{ payload: { ...current, chats: [temporary] } }]) as unknown as Sql);
  assert.equal(tempResult.ok, true);
  if (tempResult.ok) assert.deepEqual(tempResult.workspace.files, []);
});
