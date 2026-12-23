import assert from "node:assert/strict";
import test from "node:test";
import { emptyWorkspace } from "./workspace.ts";
import { emptyScheduleDiscovery, normalizeScheduleDiscovery, refreshScheduleDiscovery, refreshScheduleDiscoveryForChats, refreshScheduleDiscoveryForWorkspaceChanges, renewScheduleModelReview, scheduleDateTimeInput, scheduleDateTimeToIso, scheduleModelReviewWindowActive, setScheduleSuggestionStatus, updateScheduleDiscoverySettings } from "./schedule-intelligence.ts";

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


test("conversation summaries are scoped, incremental, and removed when their source conversation is excluded", () => {
  const base = withChats([
    { id: "m1", content: "Discuss the Oak Bridge proposal with Alex on Monday.", at: "2026-12-11T10:00:00.000Z" },
    { id: "m2", content: "Send the revised proposal to Alex before Friday.", at: "2026-12-11T11:00:00.000Z" },
  ]);
  const first = refreshScheduleDiscovery(base, "2026-12-11T12:00:00.000Z");
  const summary = first.scheduleDiscovery?.summaries[0];
  assert.equal(first.scheduleDiscovery?.summaries.length, 1);
  assert.equal(summary?.chatId, "chat-a");
  assert.equal(summary?.messageCount, 2);
  assert.match(summary?.summary ?? "", /revised proposal/);
  assert.ok(summary?.keywords.includes("proposal"));
  assert.ok(summary?.entities.includes("Oak Bridge"));
  const unchanged = refreshScheduleDiscovery(first, "2026-12-11T12:01:00.000Z");
  assert.equal(unchanged.scheduleDiscovery?.summaries[0]?.updatedAt, summary?.updatedAt);
  const edited = { ...first, chats: first.chats.map(chat => ({ ...chat, messages: chat.messages.map(message => message.id === "m2" ? { ...message, content: "Send the final contract to Alex before Friday." } : message) })) };
  const refreshed = refreshScheduleDiscovery(edited, "2026-12-11T12:02:00.000Z");
  assert.notEqual(refreshed.scheduleDiscovery?.summaries[0]?.contentHash, summary?.contentHash);
  const excluded = refreshScheduleDiscovery({ ...refreshed, chats: [] }, "2026-12-11T12:03:00.000Z");
  assert.equal(excluded.scheduleDiscovery?.summaries.length, 0);
});

test("current-conversation scope fails closed when there is no active conversation", () => {
  const base = withChats([
    { id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" },
  ]);
  const ws = updateScheduleDiscoverySettings(base, { scope: "current_only", currentChatId: "" });
  const indexed = refreshScheduleDiscovery(ws, "2026-12-11T10:10:00.000Z");
  assert.equal(indexed.scheduleDiscovery?.index.length, 0);
  assert.equal(indexed.scheduleDiscovery?.summaries.length, 0);
});

test("incremental indexing updates one changed conversation and preserves other indexed objects", () => {
  const base = withChats([
    { id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" },
  ]);
  const firstChat = base.chats[0]!;
  const secondChat = {
    ...firstChat, id: "chat-b", title: "Second conversation",
    messages: [{ id: "m2", role: "user" as const, content: "I need to call the dentist tomorrow.", at: "2026-12-11T10:05:00.000Z" }],
  };
  const indexed = refreshScheduleDiscovery({ ...base, chats: [firstChat, secondChat] }, "2026-12-11T10:10:00.000Z");
  const secondEntry = indexed.scheduleDiscovery!.index.find(entry => entry.chatId === "chat-b")!;
  const secondSummary = indexed.scheduleDiscovery!.summaries.find(summary => summary.chatId === "chat-b")!;
  const changedFirst = {
    ...firstChat,
    messages: [...firstChat.messages, {
      id: "m3", role: "user" as const, content: "Remind me to send the revised report tomorrow.", at: "2026-12-11T10:15:00.000Z",
    }],
  };
  const reviewDue = {
    ...indexed,
    scheduleDiscovery: { ...indexed.scheduleDiscovery!, lastReviewedAt: "2026-12-10T00:00:00.000Z" },
  };
  const incremental = refreshScheduleDiscoveryForChats(
    { ...reviewDue, chats: [changedFirst, secondChat] }, ["chat-a"], "2026-12-11T10:20:00.000Z",
  );
  assert.ok(incremental.scheduleDiscovery?.index.some(entry => entry.chatId === "chat-a" && entry.messageId === "m3"));
  assert.equal(incremental.scheduleDiscovery?.index.find(entry => entry.chatId === "chat-b"), secondEntry);
  assert.equal(incremental.scheduleDiscovery?.summaries.find(summary => summary.chatId === "chat-b"), secondSummary);
  assert.equal(incremental.scheduleDiscovery?.lastReviewedAt, "2026-12-10T00:00:00.000Z", "a partial refresh must not claim the global review is complete");
  const dentist = incremental.scheduleDiscovery?.suggestions.find(item => item.title.toLowerCase().includes("dentist"));
  assert.equal(dentist?.sources.length, 2, "cross-conversation evidence remains linked after a partial refresh");
});

test("workspace change reconciliation incrementally indexes only chats with changed user messages", () => {
  const base = withChats([
    { id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" },
  ]);
  const firstChat = base.chats[0]!;
  const secondChat = {
    ...firstChat, id: "chat-b", title: "Second conversation",
    messages: [{ id: "m2", role: "user" as const, content: "I need to call the dentist tomorrow.", at: "2026-12-11T10:05:00.000Z" }],
  };
  const previous = refreshScheduleDiscovery({ ...base, chats: [firstChat, secondChat] }, "2026-12-11T10:10:00.000Z");
  const secondEntry = previous.scheduleDiscovery!.index.find(entry => entry.chatId === "chat-b")!;
  const changedFirst = {
    ...firstChat,
    messages: [...firstChat.messages, {
      id: "m3", role: "user" as const, content: "Remind me to send the revised report tomorrow.", at: "2026-12-11T10:15:00.000Z",
    }],
  };
  const updated = refreshScheduleDiscoveryForWorkspaceChanges(
    previous, { ...previous, chats: [changedFirst, secondChat] }, "2026-12-11T10:20:00.000Z",
  );
  assert.ok(updated.scheduleDiscovery?.index.some(entry => entry.chatId === "chat-a" && entry.messageId === "m3"));
  assert.equal(updated.scheduleDiscovery?.index.find(entry => entry.chatId === "chat-b"), secondEntry);
});

test("workspace change reconciliation ignores assistant streaming and performs full cleanup after chat deletion", () => {
  const base = withChats([
    { id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" },
  ]);
  const firstChat = base.chats[0]!;
  const secondChat = { ...firstChat, id: "chat-b", title: "Second conversation", messages: [{ id: "m2", role: "user" as const, content: "Call the dentist tomorrow.", at: "2026-12-11T10:05:00.000Z" }] };
  const indexed = refreshScheduleDiscovery({ ...base, chats: [firstChat, secondChat] }, "2026-12-11T10:10:00.000Z");
  const assistantUpdate = {
    ...indexed,
    chats: [{
      ...firstChat,
      messages: [...firstChat.messages, { id: "a1", role: "assistant" as const, content: "I can help with that.", at: "2026-12-11T10:11:00.000Z" }],
    }, secondChat],
  };
  const ignored = refreshScheduleDiscoveryForWorkspaceChanges(indexed, assistantUpdate, "2026-12-11T10:12:00.000Z");
  assert.equal(ignored.scheduleDiscovery, indexed.scheduleDiscovery, "assistant-only streaming must not trigger indexing");
  const deleted = refreshScheduleDiscoveryForWorkspaceChanges(
    indexed, { ...indexed, chats: [firstChat] }, "2026-12-11T10:20:00.000Z",
  );
  assert.equal(deleted.scheduleDiscovery?.index.some(entry => entry.chatId === "chat-b"), false);
  assert.equal(deleted.scheduleDiscovery?.summaries.some(summary => summary.chatId === "chat-b"), false);
});

test("incremental indexing removes deleted or newly excluded conversation sources", () => {
  const base = withChats([
    { id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" },
  ]);
  const firstChat = base.chats[0]!;
  const secondChat = { ...firstChat, id: "chat-b", archived: false, messages: [{ id: "m2", role: "user" as const, content: "I need to call the dentist tomorrow.", at: "2026-12-11T10:05:00.000Z" }] };
  const indexed = refreshScheduleDiscovery({ ...base, chats: [firstChat, secondChat] }, "2026-12-11T10:10:00.000Z");
  const deleted = refreshScheduleDiscoveryForChats({ ...indexed, chats: [firstChat] }, ["chat-b"], "2026-12-11T10:20:00.000Z");
  assert.equal(deleted.scheduleDiscovery?.index.some(entry => entry.chatId === "chat-b"), false);
  assert.equal(deleted.scheduleDiscovery?.summaries.some(summary => summary.chatId === "chat-b"), false);
  const archived = { ...firstChat, archived: true };
  const excluded = refreshScheduleDiscoveryForChats({ ...indexed, chats: [archived, secondChat] }, ["chat-a"], "2026-12-11T10:30:00.000Z");
  assert.equal(excluded.scheduleDiscovery?.index.some(entry => entry.chatId === "chat-a"), false);
  assert.equal(excluded.scheduleDiscovery?.index.some(entry => entry.chatId === "chat-b"), true);
});

test("conversation summaries follow selected-project privacy scope and clear when discovery is disabled", () => {
  const base = withChats([{ id: "m1", content: "Discuss the project delivery next week.", at: "2026-12-11T10:00:00.000Z" }], { scope: "selected" });
  const projectChat = { ...base.chats[0]!, id: "project-chat", projectId: "project-a" };
  const standalone = { ...base.chats[0]!, id: "standalone-chat" };
  const selected = updateScheduleDiscoverySettings({ ...base, chats: [projectChat, standalone] }, { scope: "selected", selectedProjectIds: ["project-a"] });
  const indexed = refreshScheduleDiscovery(selected, "2026-12-11T11:00:00.000Z");
  assert.deepEqual(indexed.scheduleDiscovery?.summaries.map(summary => summary.chatId), ["project-chat"]);
  const disabled = refreshScheduleDiscovery(updateScheduleDiscoverySettings(indexed, { scope: "disabled" }), "2026-12-11T12:00:00.000Z");
  assert.equal(disabled.scheduleDiscovery?.summaries.length, 0);
});



test("edited or deleted source messages cannot leave stale private excerpts in suggestions", () => {
  const base = withChats([{ id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" }]);
  const indexed = refreshScheduleDiscovery(base, "2026-12-11T10:01:00.000Z");
  assert.equal(indexed.scheduleDiscovery?.suggestions.length, 1);
  const editedChat = {
    ...indexed.chats[0]!,
    messages: indexed.chats[0]!.messages.map(message => message.id === "m1"
      ? { ...message, content: "The dentist call is no longer needed; this obligation is cancelled." }
      : message),
  };
  const edited = refreshScheduleDiscoveryForWorkspaceChanges(indexed, { ...indexed, chats: [editedChat] }, "2026-12-11T10:02:00.000Z");
  assert.equal(edited.scheduleDiscovery?.suggestions.length, 0, "editing the source must invalidate the old suggestion excerpt");
  const removed = refreshScheduleDiscoveryForWorkspaceChanges(indexed, { ...indexed, chats: [] }, "2026-12-11T10:03:00.000Z");
  assert.equal(removed.scheduleDiscovery?.suggestions.length, 0, "deleting the source must remove the derived suggestion");
});



test("cancelled obligations are not reintroduced as reminder suggestions", () => {
  const ws = withChats([{ id: "m1", content: "The dentist call is no longer needed; this obligation is cancelled.", at: "2026-12-11T10:00:00.000Z" }]);
  const next = refreshScheduleDiscovery(ws, "2026-12-11T10:01:00.000Z");
  assert.equal(next.scheduleDiscovery?.suggestions.length, 0);
  assert.equal(next.schedules.length, 0);
});

test("completion and withdrawal language cannot create new reminder suggestions", () => {
  const messages = [
    "The invoice is already completed; no reminder is needed.",
    "The meeting was cancelled.",
    "The application has been withdrawn.",
    "The delivery is not needed anymore.",
  ];
  for (const [index, content] of messages.entries()) {
    const ws = withChats([{ id: `m${index}`, content, at: "2026-12-11T10:00:00.000Z" }]);
    const next = refreshScheduleDiscovery(ws, "2026-12-11T10:01:00.000Z");
    assert.equal(next.scheduleDiscovery?.suggestions.length, 0, content);
    assert.equal(next.schedules.length, 0, content);
  }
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

test("review expiry treats missing as unbounded but fails closed for malformed explicit timestamps", () => {
  assert.equal(scheduleModelReviewWindowActive({ expiresAt: null }, "2026-12-13T12:00:00.000Z"), true);
  assert.equal(scheduleModelReviewWindowActive({ expiresAt: "invalid-date" }, "2026-12-13T12:00:00.000Z"), false);
  const malformed = normalizeScheduleDiscovery({ settings: { scope: "all", modelAssisted: true, expiresAt: "invalid-date" } });
  assert.equal(malformed.settings.expiresAt, "1970-01-01T00:00:00.000Z");
  assert.equal(scheduleModelReviewWindowActive(malformed.settings, "2026-12-13T12:00:00.000Z"), false);
});

test("explicit model-review renewal starts a bounded seven-day window without deleting derived content", () => {
  const ws = withChats([{ id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" }]);
  const indexed = refreshScheduleDiscovery(updateScheduleDiscoverySettings(ws, { modelAssisted: true, expiresAt: "2026-12-12T00:00:00.000Z" }), "2026-12-11T10:01:00.000Z");
  const reviewed = { ...indexed, scheduleDiscovery: { ...indexed.scheduleDiscovery!, modelStatus: "ready" as const, modelReviewedAt: "2026-12-11T10:02:00.000Z", modelReviewedFingerprint: "f".repeat(64) } };
  const renewed = renewScheduleModelReview(reviewed, "2026-12-13T12:00:00.000Z");
  assert.equal(renewed.scheduleDiscovery?.settings.expiresAt, "2026-12-20T12:00:00.000Z");
  assert.equal(renewed.scheduleDiscovery?.modelStatus, "idle");
  assert.equal(renewed.scheduleDiscovery?.modelReviewedFingerprint, null);
  assert.deepEqual(renewed.scheduleDiscovery?.index, reviewed.scheduleDiscovery?.index);
  assert.deepEqual(renewed.scheduleDiscovery?.suggestions, reviewed.scheduleDiscovery?.suggestions);
  assert.equal(renewScheduleModelReview(reviewed, "invalid-clock"), reviewed, "invalid owner clock must not mutate expiry");
});

test("disabling discovery clears the index and all derived suggestion content", () => {
  const ws = withChats([{ id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" }]);
  const indexed = refreshScheduleDiscovery(ws, "2026-12-11T10:01:00.000Z");
  const disabled = updateScheduleDiscoverySettings(indexed, { scope: "disabled" });
  const next = refreshScheduleDiscovery(disabled, "2026-12-11T10:02:00.000Z");
  assert.equal(next.scheduleDiscovery?.index.length, 0);
  assert.equal(next.scheduleDiscovery?.suggestions.length, 0, "disabling discovery must remove derived conversation excerpts");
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


test("selected scope combines explicitly selected conversations with every conversation in selected projects", () => {
  const base = withChats([{ id: "m1", content: "Remind me to send the project report tomorrow.", at: "2026-12-11T10:00:00.000Z" }], { scope: "selected" });
  const projectA = { ...base.chats[0]!, id: "project-a-chat", projectId: "project-a" };
  const projectB = { ...base.chats[0]!, id: "project-b-chat", projectId: "project-b", messages: [{ id: "m2", role: "user" as const, content: "Remind me to pay the project invoice tomorrow.", at: "2026-12-11T10:05:00.000Z" }] };
  const standalone = { ...base.chats[0]!, id: "standalone-chat", messages: [{ id: "m3", role: "user" as const, content: "Remind me to book the dentist tomorrow.", at: "2026-12-11T10:10:00.000Z" }] };
  const selected = updateScheduleDiscoverySettings({ ...base, chats: [projectA, projectB, standalone] }, {
    scope: "selected", selectedProjectIds: ["project-a"], selectedChatIds: ["standalone-chat"],
  });
  const next = refreshScheduleDiscovery(selected, "2026-12-11T10:20:00.000Z");
  assert.deepEqual([...new Set(next.scheduleDiscovery?.index.map(entry => entry.chatId))], ["project-a-chat", "standalone-chat"]);
  assert.deepEqual(next.scheduleDiscovery?.settings.selectedProjectIds, ["project-a"]);
});

test("related commitments in two conversations are grouped with both source references", () => {
  const base = withChats([{ id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" }]);
  const first = base.chats[0]!;
  const second = { ...first, id: "chat-b", title: "Follow-up", messages: [{ id: "m2", role: "user" as const, content: "I need to call the dentist tomorrow.", at: "2026-12-11T10:05:00.000Z" }] };
  const next = refreshScheduleDiscovery({ ...base, chats: [first, second] }, "2026-12-11T10:10:00.000Z");
  assert.equal(next.scheduleDiscovery?.suggestions.length, 1);
  assert.equal(next.scheduleDiscovery?.suggestions[0]?.sources.length, 2);
});

test("vague next-week language asks the owner to choose a date instead of inventing one", () => {
  const ws = withChats([{ id: "m1", content: "Remind me to send the proposal next week.", at: "2026-12-11T10:00:00.000Z" }]);
  const next = refreshScheduleDiscovery(ws, "2026-12-11T10:01:00.000Z");
  assert.equal(next.scheduleDiscovery?.suggestions[0]?.dueAt, null);
  assert.equal(next.scheduleDiscovery?.suggestions[0]?.dateKind, "suggested");
});

test("deleted source messages are removed from both the active index and derived suggestions", () => {
  const ws = withChats([{ id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" }]);
  const indexed = refreshScheduleDiscovery(ws, "2026-12-11T10:01:00.000Z");
  const deleted = refreshScheduleDiscovery({ ...indexed, chats: [] }, "2026-12-11T10:02:00.000Z");
  assert.equal(deleted.scheduleDiscovery?.index.length, 0);
  assert.equal(deleted.scheduleDiscovery?.suggestions.length, 0, "deleted source excerpts must not remain in stale suggestions");
});


test("ordinary re-indexing preserves the model review receipt and availability", () => {
  const ws = withChats([{ id: "m1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" }]);
  const indexed = refreshScheduleDiscovery(ws, "2026-12-11T10:01:00.000Z");
  const fingerprint = "a".repeat(64);
  const reviewed = {
    ...indexed,
    scheduleDiscovery: {
      ...indexed.scheduleDiscovery!,
      modelReviewedAt: "2026-12-11T10:02:00.000Z",
      modelReviewedFingerprint: fingerprint,
      modelStatus: "ready" as const,
      modelName: "adrian-local",
      modelError: null,
    },
  };
  const refreshed = refreshScheduleDiscovery(reviewed, "2026-12-11T10:03:00.000Z");
  assert.equal(refreshed.scheduleDiscovery?.modelReviewedAt, "2026-12-11T10:02:00.000Z");
  assert.equal(refreshed.scheduleDiscovery?.modelReviewedFingerprint, fingerprint);
  assert.equal(refreshed.scheduleDiscovery?.modelStatus, "ready");
  assert.equal(refreshed.scheduleDiscovery?.modelName, "adrian-local");
  assert.equal(refreshed.scheduleDiscovery?.modelError, null);
});


test("global discovery recognises delivery, purchases, returns, subscriptions, milestones and applications", () => {
  const messages = [
    { id: "delivery", content: "I need to check the laptop delivery next Friday.", at: "2026-12-11T10:00:00.000Z" },
    { id: "purchase", content: "I need to place the replacement laptop order tomorrow.", at: "2026-12-11T10:00:00.000Z" },
    { id: "return", content: "Return the old router by December 20, 2026.", at: "2026-12-11T10:00:00.000Z" },
    { id: "subscription", content: "Renew the software subscription by December 30, 2026.", at: "2026-12-11T10:00:00.000Z" },
    { id: "milestone", content: "Finish the project milestone by January 10, 2027.", at: "2026-12-11T10:00:00.000Z" },
    { id: "application", content: "Submit the visa application by January 12, 2027.", at: "2026-12-11T10:00:00.000Z" },
  ];
  const next = refreshScheduleDiscovery(withChats(messages), "2026-12-11T10:01:00.000Z");
  const bySource = new Map(next.scheduleDiscovery?.suggestions.map(item => [item.sources[0]?.messageId, item.category]));
  assert.equal(bySource.get("delivery"), "delivery");
  assert.equal(bySource.get("purchase"), "purchase");
  assert.equal(bySource.get("return"), "return");
  assert.equal(bySource.get("subscription"), "subscription");
  assert.equal(bySource.get("milestone"), "milestone");
  assert.equal(bySource.get("application"), "application");
  assert.ok(next.scheduleDiscovery?.suggestions.every(item => item.status === "pending"));
  assert.equal(next.schedules.length, 0);
});

test("global discovery resolves a follow-up stated as after three days", () => {
  const next = refreshScheduleDiscovery(withChats([
    { id: "m1", content: "Follow up with the client after three days.", at: "2026-12-11T10:00:00.000Z" },
  ]), "2026-12-11T10:01:00.000Z");
  const suggestion = next.scheduleDiscovery?.suggestions[0];
  assert.equal(suggestion?.category, "follow_up");
  assert.equal(suggestion?.dueAt, "2026-12-14T09:00:00.000Z");
  assert.equal(suggestion?.dateKind, "inferred");
});


test("current conversation scope indexes only the explicit active conversation id", () => {
  const base = withChats([{ id: "a1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" }]);
  const first = base.chats[0]!;
  const second = {
    ...first, id: "chat-b", title: "More recently updated", updatedAt: "2026-12-11T11:00:00.000Z",
    messages: [{ id: "b1", role: "user" as const, content: "Remind me to pay the invoice tomorrow.", at: "2026-12-11T10:30:00.000Z" }],
  };
  const activeA = updateScheduleDiscoverySettings({ ...base, chats: [first, second] }, { scope: "current_only", currentChatId: "chat-a" });
  const indexedA = refreshScheduleDiscovery(activeA, "2026-12-11T11:01:00.000Z");
  assert.deepEqual(indexedA.scheduleDiscovery?.index.map(entry => entry.chatId), ["chat-a"]);
  const activeB = updateScheduleDiscoverySettings(activeA, { currentChatId: "chat-b" });
  const indexedB = refreshScheduleDiscovery(activeB, "2026-12-11T11:02:00.000Z");
  assert.deepEqual(indexedB.scheduleDiscovery?.index.map(entry => entry.chatId), ["chat-b"]);
});

test("current conversation scope fails closed when active conversation id is missing or unavailable", () => {
  const base = withChats([{ id: "a1", content: "Remind me to call the dentist tomorrow.", at: "2026-12-11T10:00:00.000Z" }]);
  const withoutId = refreshScheduleDiscovery(updateScheduleDiscoverySettings(base, { scope: "current_only" }), "2026-12-11T10:01:00.000Z");
  assert.equal(withoutId.scheduleDiscovery?.index.length, 0);
  const unavailable = refreshScheduleDiscovery(updateScheduleDiscoverySettings(base, { scope: "current_only", currentChatId: "missing" }), "2026-12-11T10:02:00.000Z");
  assert.equal(unavailable.scheduleDiscovery?.index.length, 0);
});


test("reminder approval converts valid zoned wall time and rejects invalid or nonexistent local times", () => {
  assert.equal(scheduleDateTimeToIso("2026-03-08T02:30", "America/New_York"), null);
  assert.equal(scheduleDateTimeToIso("2026-03-08T03:30", "America/New_York"), "2026-03-08T07:30:00.000Z");
  assert.equal(scheduleDateTimeToIso("2026-02-31T12:00", "UTC"), null);
  assert.equal(scheduleDateTimeToIso("2026-03-08T03:60", "UTC"), null);
  assert.equal(scheduleDateTimeToIso("2026-03-08T03:30", "Not/AZone"), null);
  assert.equal(scheduleDateTimeInput("2026-03-08T07:30:00.000Z", "America/New_York"), "2026-03-08T03:30");
});
