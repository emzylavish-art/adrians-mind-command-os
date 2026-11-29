import assert from "node:assert/strict";
import { test } from "node:test";
import { conversationRecall } from "./conversation-recall.ts";
import type { Chat, Workspace } from "../types.ts";

function fixture() {
  const current = { id: "current", title: "Current", projectId: null, memory: "on", temporary: false, messages: [] } as unknown as Chat;
  const prior = { ...current, id: "prior", title: "Release notes", messages: [{ id: "m", role: "assistant", content: "Release notes: Juniper ships Friday.", at: "2026-01-01" }] } as Chat;
  const unrelated = { ...prior, id: "other", title: "prior", messages: [{ ...prior.messages[0], content: "Unrelated conversation." }] };
  const ws = { chats: [current, prior, unrelated], projects: [], deletedChatIds: [] } as unknown as Workspace;
  return { current, prior, unrelated, ws };
}

test("an exact conversation ID wins over a colliding title", () => {
  const { current, ws } = fixture();
  const notes = conversationRecall(ws, current, 'read chat "prior"');
  assert.equal(notes.length, 2);
  assert.match(notes[0].text, /Juniper ships Friday/);
  assert.doesNotMatch(notes[0].text, /Unrelated/);
  assert.match(notes[1].text, /End of eligible message text/);
});

test("duplicate titles remain ambiguous and do not reveal message text", () => {
  const { current, prior, ws } = fixture();
  const notes = conversationRecall({ ...ws, chats: [...ws.chats, { ...prior, id: "duplicate" }] }, current, 'read chat "Release notes"');
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /multiple eligible chats/);
  assert.doesNotMatch(notes[0].text, /Juniper ships Friday/);
});

test("a tombstoned destination or source does not leak conversation excerpts", () => {
  const { current, prior, ws } = fixture();
  const query = 'read chat "Release notes"';
  assert.deepEqual(conversationRecall({ ...ws, deletedChatIds: [current.id] }, current, query), []);
  assert.deepEqual(conversationRecall({ ...ws, deletedChatIds: [current.id] }, current, "Juniper"), []);
  const notes = conversationRecall({ ...ws, deletedChatIds: [prior.id] }, current, query);
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /No eligible saved conversation/);
  const deletedId = conversationRecall({ ...ws, chats: ws.chats.filter(chat => chat.id !== prior.id), deletedChatIds: [prior.id] }, current, 'read chat "prior"');
  assert.equal(deletedId.length, 1);
  assert.match(deletedId[0].text, /No eligible saved conversation/);
  const archivedId = conversationRecall({ ...ws, chats: ws.chats.map(chat => chat.id === prior.id ? { ...chat, archived: true } : chat) }, current, 'read chat "prior"');
  assert.equal(archivedId.length, 1);
  assert.match(archivedId[0].text, /No eligible saved conversation/);
});

test("malformed named page requests do not become broad recall queries", () => {
  const { current, ws } = fixture();
  for (const page of ["0", "-1", "1.5", "bogus", "9999999999", "", "  "]) {
    const notes = conversationRecall(ws, current, `read chat "Release notes" page ${page}`);
    assert.equal(notes.length, 1, page);
    assert.match(notes[0].text, /positive whole-number page/, page);
    assert.doesNotMatch(notes[0].text, /Juniper/, page);
  }
  assert.match(conversationRecall(ws, current, 'read chat "Release notes" page 1.')[0].text, /Juniper/);
  assert.match(conversationRecall(ws, current, 'read chat "Release notes" page 2')[0].text, /outside/);
});

test("normal named pagination, permissions, and relevant recall remain intact", () => {
  const { current, prior, ws } = fixture();
  const content = "0123456789".repeat(220);
  const long = { ...prior, messages: [{ ...prior.messages[0], content }] };
  const workspace = { ...ws, chats: [current, long] };
  const pages = [1, 2].flatMap(page => conversationRecall(workspace, current, `read chat "prior" page ${page}`).slice(0, -1));
  assert.equal(pages.map(note => JSON.parse(note.text).excerpt).join(""), content);
  assert.deepEqual(conversationRecall(ws, { ...current, memory: "off" }, "Juniper"), []);
  assert.deepEqual(conversationRecall(ws, { ...current, temporary: true }, "Juniper"), []);
  assert.match(conversationRecall(ws, current, "Juniper")[0].text, /Juniper ships Friday/);
});
