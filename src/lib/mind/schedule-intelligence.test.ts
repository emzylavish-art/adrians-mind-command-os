import assert from "node:assert/strict";
import test from "node:test";
import { emptyWorkspace } from "./workspace.ts";
import { emptyScheduleDiscovery, refreshScheduleDiscovery, setScheduleSuggestionStatus, updateScheduleDiscoverySettings } from "./schedule-intelligence.ts";

function withChats(messages: Array<{ id: string; content: string; at: string }>, options: { scope?: "disabled" | "all_non_archived" | "all" | "selected"; archived?: boolean } = {}) {
  const ws = emptyWorkspace();
  const chat = {
    id: "chat-a", title: "Planning", memory: "off" as const, temporary: false, autonomy: "ask" as const,
    projectId: null, messages: messages.map(message => ({ ...message, role: "user" as const })),
    retrievalLog: [], updatedAt: "2026-12-11T10:00:00.000Z", archived: options.archived,
  };
  const next = { ...ws, chats: [chat], scheduleDiscovery: { ...emptyScheduleDiscovery(), settings: { ...emptyScheduleDiscovery().settings, scope: options.scope ?? "all_non_archived" } } };
  return next;
}

test("conversation discovery is disabled by default and stores no conversation index", () => {
  const ws = withChats([{ id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" }], { scope: "disabled" });
  const next = refreshScheduleDiscovery(ws, "2026-12-11T10:01:00.000Z");
  assert.equal(next.scheduleDiscovery?.index.length, 0);
  assert.equal(next.scheduleDiscovery?.suggestions.length, 0);
});

test("an explicit relative commitment becomes an approval-only suggestion", () => {
  const ws = withChats([{ id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" }]);
  const next = refreshScheduleDiscovery(ws, "2026-12-11T10:01:00.000Z");
  assert.equal(next.scheduleDiscovery?.suggestions.length, 1);
  assert.equal(next.scheduleDiscovery?.suggestions[0]?.status, "pending");
  assert.equal(next.scheduleDiscovery?.suggestions[0]?.dueAt, "2026-12-12T09:00:00.000Z");
  assert.equal(next.schedules.length, 0, "discovery must never create a schedule without owner approval");
});

test("repeated indexing is idempotent and does not duplicate suggestions", () => {
  const ws = withChats([{ id: "m1", content: "I need to submit the tax form by Friday.", at: "2026-12-11T10:00:00.000Z" }]);
  const first = refreshScheduleDiscovery(ws, "2026-12-11T10:01:00.000Z");
  const second = refreshScheduleDiscovery(first, "2026-12-11T10:02:00.000Z");
  assert.equal(second.scheduleDiscovery?.suggestions.length, 1);
  assert.equal(second.scheduleDiscovery?.index.length, 1);
});

test("archived conversations are excluded unless the owner explicitly selects all", () => {
  const archived = withChats([{ id: "m1", content: "Remind me to pay the invoice tomorrow.", at: "2026-12-11T10:00:00.000Z" }], { archived: true });
  assert.equal(refreshScheduleDiscovery(archived, "2026-12-11T10:01:00.000Z").scheduleDiscovery?.index.length, 0);
  const all = updateScheduleDiscoverySettings(archived, { scope: "all" });
  assert.equal(refreshScheduleDiscovery(all, "2026-12-11T10:01:00.000Z").scheduleDiscovery?.index.length, 1);
});

test("disabling discovery clears the index and marks unapproved suggestions stale", () => {
  const ws = withChats([{ id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" }]);
  const indexed = refreshScheduleDiscovery(ws, "2026-12-11T10:01:00.000Z");
  const disabled = updateScheduleDiscoverySettings(indexed, { scope: "disabled" });
  const next = refreshScheduleDiscovery(disabled, "2026-12-11T10:02:00.000Z");
  assert.equal(next.scheduleDiscovery?.index.length, 0);
  assert.equal(next.scheduleDiscovery?.suggestions[0]?.status, "stale");
});

test("a rejected suggestion is not reintroduced by a later review", () => {
  const ws = withChats([{ id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" }]);
  const indexed = refreshScheduleDiscovery(ws, "2026-12-11T10:01:00.000Z");
  const id = indexed.scheduleDiscovery!.suggestions[0]!.id;
  const rejected = setScheduleSuggestionStatus(indexed, id, "rejected", "2026-12-11T10:02:00.000Z");
  const next = refreshScheduleDiscovery(rejected, "2026-12-11T10:03:00.000Z", true);
  assert.equal(next.scheduleDiscovery?.suggestions.length, 1);
  assert.equal(next.scheduleDiscovery?.suggestions[0]?.status, "rejected");
});

test("selected scope limits indexing to the explicitly selected conversation", () => {
  const ws = withChats([{ id: "m1", content: "Remind me to send the report tomorrow.", at: "2026-12-11T10:00:00.000Z" }]);
  const next = updateScheduleDiscoverySettings(ws, { scope: "selected", selectedChatIds: [] });
  assert.equal(refreshScheduleDiscovery(next, "2026-12-11T10:01:00.000Z").scheduleDiscovery?.index.length, 0);
  const selected = updateScheduleDiscoverySettings(next, { selectedChatIds: ["chat-a"] });
  assert.equal(refreshScheduleDiscovery(selected, "2026-12-11T10:01:00.000Z").scheduleDiscovery?.index.length, 1);
});
