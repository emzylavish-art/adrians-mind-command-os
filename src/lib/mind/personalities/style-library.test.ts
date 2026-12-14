import assert from "node:assert/strict";
import test from "node:test";
import { emptyWorkspace, workspaceForChat, updateChatCustomPersonality, updateChatPersonality } from "../workspace.ts";
import {
  applySavedStyle, createSavedStyle, deleteSavedStyle, duplicateSavedStyle, exportSavedStyles, importSavedStyles, normalizeSavedStyles,
  toggleSavedStyleFavorite, updateSavedStyle,
} from "./style-library.ts";
import type { CustomStyleDraft } from "./custom-style.ts";

const draft: CustomStyleDraft = {
  name: "Focused Researcher", description: "Evidence-first research", category: "research",
  tone: "direct", responseDepth: "detailed", technicalLevel: "advanced",
  keywords: "research, evidence, sources", instructions: "Separate facts from assumptions and cite important claims.",
};
function workspaceWithChat() {
  const base = emptyWorkspace();
  const chat = { id: "chat-1", title: "Research", memory: "off" as const, temporary: false, autonomy: "ask" as const, projectId: null, messages: [], retrievalLog: [] };
  return { ...base, chats: [chat] };
}

test("saved styles are account-scoped, reusable and versioned", () => {
  const created = createSavedStyle(workspaceWithChat(), draft, "2026-12-12T10:00:00.000Z", "style-1");
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.style.name, draft.name);
  const duplicate = duplicateSavedStyle(created.ws, "style-1", "2026-12-12T10:01:00.000Z");
  assert.equal(duplicate.ok, true);
  if (!duplicate.ok) return;
  assert.equal(duplicate.style.name, "Copy of Focused Researcher");
  assert.equal(duplicate.ws.styleLibrary?.length, 2);
});

test("applying a library style stores a conversation snapshot and source version", () => {
  const created = createSavedStyle(workspaceWithChat(), draft, "2026-12-12T10:00:00.000Z", "style-1");
  if (!created.ok) return;
  const applied = applySavedStyle(created.ws, "chat-1", "style-1", "2026-12-12T10:02:00.000Z");
  const chat = applied.chats[0]!;
  assert.equal(chat.personalityId, "custom");
  assert.equal(chat.activeStyleId, "style-1");
  assert.equal(chat.activeStyleVersion, 1);
  assert.match(chat.customPersonality ?? "", /ADRIAN_CUSTOM_STYLE_V1/);
  assert.equal(applied.styleLibrary?.[0]?.lastUsedAt, "2026-12-12T10:02:00.000Z");
});

test("updating a library entry increments its version without rewriting existing chat snapshots", () => {
  const created = createSavedStyle(workspaceWithChat(), draft, "2026-12-12T10:00:00.000Z", "style-1");
  if (!created.ok) return;
  const applied = applySavedStyle(created.ws, "chat-1", "style-1", "2026-12-12T10:02:00.000Z");
  const snapshot = applied.chats[0]!.customPersonality;
  const updated = updateSavedStyle(applied, "style-1", { ...draft, instructions: "Use concise evidence tables and state uncertainty." }, "2026-12-12T10:03:00.000Z");
  assert.equal(updated.ok, true);
  if (!updated.ok) return;
  assert.equal(updated.ws.styleLibrary?.[0]?.version, 2);
  assert.equal(updated.ws.chats[0]?.customPersonality, snapshot);
  assert.equal(updated.ws.chats[0]?.activeStyleVersion, 1);
});

test("favorites and deletion do not erase conversation snapshots", () => {
  const created = createSavedStyle(workspaceWithChat(), draft, "2026-12-12T10:00:00.000Z", "style-1");
  if (!created.ok) return;
  const applied = applySavedStyle(created.ws, "chat-1", "style-1", "2026-12-12T10:02:00.000Z");
  const favorite = toggleSavedStyleFavorite(applied, "style-1");
  assert.equal(favorite.styleLibrary?.[0]?.favorite, true);
  const snapshot = favorite.chats[0]?.customPersonality;
  const deleted = deleteSavedStyle(favorite, "style-1");
  assert.equal(deleted.styleLibrary?.length, 0);
  assert.equal(deleted.chats[0]?.customPersonality, snapshot);
});

test("editing a conversation snapshot does not discard its source library reference", () => {
  const created = createSavedStyle(workspaceWithChat(), draft, "2026-12-12T10:00:00.000Z", "style-1");
  if (!created.ok) return;
  const applied = applySavedStyle(created.ws, "chat-1", "style-1");
  const edited = updateChatCustomPersonality(applied, "chat-1", "edited custom instructions");
  assert.equal(edited.chats[0]?.activeStyleId, "style-1");
  const builtIn = updateChatPersonality(edited, "chat-1", "assistant");
  assert.equal(builtIn.chats[0]?.activeStyleId, undefined);
});

test("model-facing chat context excludes account style library and global conversation index", () => {
  const created = createSavedStyle(workspaceWithChat(), draft, "2026-12-12T10:00:00.000Z", "style-1");
  if (!created.ok) return;
  const applied = applySavedStyle(created.ws, "chat-1", "style-1");
  const scoped = workspaceForChat(applied, applied.chats[0]!);
  assert.equal(scoped.styleLibrary?.length, 0);
  assert.equal(scoped.scheduleDiscovery?.index.length, 0);
});

test("saved style normalisation rejects duplicate identifiers and caps the library", () => {
  const rows = Array.from({ length: 520 }, (_, index) => ({ id: "style-" + index, ...draft, createdAt: "2026-12-12T10:00:00.000Z", updatedAt: "2026-12-12T10:00:00.000Z", version: 1, favorite: false, lastUsedAt: null }));
  rows.push({ ...rows[0]!, id: "style-0" });
  const normalized = normalizeSavedStyles(rows);
  assert.equal(normalized.length, 500);
  assert.equal(new Set(normalized.map(style => style.id)).size, 500);
});


test("style export and import is bounded, versioned and excludes workspace content", () => {
  const created = createSavedStyle(workspaceWithChat(), { ...draft, icon: "shield", accent: "violet" }, "2026-12-12T10:00:00.000Z", "style-export");
  if (!created.ok) return;
  const exported = exportSavedStyles(created.ws.styleLibrary, "2026-12-12T10:01:00.000Z");
  const parsed = JSON.parse(exported) as { format: string; schemaVersion: number; styles: Array<Record<string, unknown>> };
  assert.equal(parsed.format, "adrians-mind-conversation-styles");
  assert.equal(parsed.schemaVersion, 1);
  assert.equal("chats" in parsed, false);
  assert.equal(parsed.styles[0]?.icon, "shield");
  assert.equal(parsed.styles[0]?.accent, "violet");
  const imported = importSavedStyles(emptyWorkspace(), exported, "2026-12-12T10:02:00.000Z");
  assert.equal(imported.ok, true);
  if (!imported.ok) return;
  assert.equal(imported.imported, 1);
  assert.equal(imported.ws.styleLibrary?.[0]?.name, draft.name);
  assert.equal(imported.ws.styleLibrary?.[0]?.icon, "shield");
  assert.equal(imported.ws.styleLibrary?.[0]?.accent, "violet");
  const duplicate = importSavedStyles(imported.ws, exported, "2026-12-12T10:03:00.000Z");
  assert.equal(duplicate.ok, true);
  if (duplicate.ok) assert.equal(duplicate.ws.styleLibrary?.length, 2);
});

test("style import rejects malformed, unsupported and oversized payloads", () => {
  const ws = workspaceWithChat();
  assert.equal(importSavedStyles(ws, "{broken").ok, false);
  assert.equal(importSavedStyles(ws, { format: "other", schemaVersion: 1, styles: [] }).ok, false);
  assert.equal(importSavedStyles(ws, "x".repeat(500_001)).ok, false);
});
