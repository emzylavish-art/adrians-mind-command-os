import type { SavedConversationStyle, Workspace } from "../types.ts";
import { formatCustomStyle, parseCustomStyle, type CustomStyleDraft } from "./custom-style.ts";

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
}
function validDate(value: unknown, fallback: string): string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : fallback;
}
function safeDraft(value: Partial<CustomStyleDraft>): CustomStyleDraft {
  return parseCustomStyle(formatCustomStyle({
    name: value.name ?? "", description: value.description ?? "", category: value.category ?? "",
    tone: value.tone ?? "", responseDepth: value.responseDepth ?? "", technicalLevel: value.technicalLevel ?? "",
    keywords: value.keywords ?? "", instructions: value.instructions ?? "", icon: value.icon ?? "sparkles", accent: value.accent ?? "blue",
  }));
}
function newId(now: string): string {
  const cryptoRef = globalThis.crypto;
  if (typeof cryptoRef?.randomUUID === "function") {
    return "style-" + Date.parse(now).toString(36) + "-" + cryptoRef.randomUUID().slice(0, 8);
  }
  const bytes = new Uint8Array(6);
  if (typeof cryptoRef?.getRandomValues === "function") {
    cryptoRef.getRandomValues(bytes);
    return "style-" + Date.parse(now).toString(36) + "-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return "style-" + Date.parse(now).toString(36) + "-fallback";
}

export function normalizeSavedStyles(value: unknown): SavedConversationStyle[] {
  if (!Array.isArray(value)) return [];
  const output: SavedConversationStyle[] = [];
  const seen = new Set<string>();
  for (const raw of value.slice(0, 500)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    const id = clean(row.id, 200);
    if (!id || seen.has(id)) continue;
    const draft = safeDraft({
      name: clean(row.name, 48), description: clean(row.description, 72), category: clean(row.category, 24),
      tone: clean(row.tone, 24), responseDepth: clean(row.responseDepth, 24),
      technicalLevel: clean(row.technicalLevel, 24), keywords: clean(row.keywords, 72), instructions: clean(row.instructions, 430),
      icon: clean(row.icon, 24) || "sparkles", accent: clean(row.accent, 24) || "blue",
    });
    const now = new Date(0).toISOString();
    output.push({
      id, ...draft, createdAt: validDate(row.createdAt, now), updatedAt: validDate(row.updatedAt, now),
      version: Number.isSafeInteger(row.version) && Number(row.version) > 0 ? Number(row.version) : 1,
      favorite: row.favorite === true, lastUsedAt: typeof row.lastUsedAt === "string" && Number.isFinite(Date.parse(row.lastUsedAt)) ? new Date(row.lastUsedAt).toISOString() : null,
    });
    seen.add(id);
  }
  return output;
}

export function createSavedStyle(
  ws: Workspace, input: CustomStyleDraft, now = new Date().toISOString(), id = newId(now),
): { ok: true; ws: Workspace; style: SavedConversationStyle } | { ok: false; error: string } {
  const draft = safeDraft(input);
  if (!draft.name.trim()) return { ok: false, error: "Give the style a name before saving." };
  const styles = normalizeSavedStyles(ws.styleLibrary);
  if (styles.length >= 500) return { ok: false, error: "The reusable style library is full (500 styles)." };
  if (styles.some(style => style.name.toLowerCase() === draft.name.toLowerCase())) return { ok: false, error: "A saved style already has that name. Use Duplicate or choose another name." };
  const style: SavedConversationStyle = { id, ...draft, createdAt: now, updatedAt: now, version: 1, favorite: false, lastUsedAt: null };
  return { ok: true, style, ws: { ...ws, styleLibrary: [style, ...styles] } };
}

export function updateSavedStyle(ws: Workspace, id: string, input: CustomStyleDraft, now = new Date().toISOString()): { ok: true; ws: Workspace } | { ok: false; error: string } {
  const styles = normalizeSavedStyles(ws.styleLibrary);
  const current = styles.find(style => style.id === id);
  if (!current) return { ok: false, error: "That saved style no longer exists." };
  const draft = safeDraft(input);
  if (!draft.name.trim()) return { ok: false, error: "Give the style a name before updating it." };
  if (styles.some(style => style.id !== id && style.name.toLowerCase() === draft.name.toLowerCase())) return { ok: false, error: "Another saved style already has that name." };
  return { ok: true, ws: { ...ws, styleLibrary: styles.map(style => style.id === id ? { ...style, ...draft, version: style.version + 1, updatedAt: now } : style) } };
}

export function duplicateSavedStyle(ws: Workspace, id: string, now = new Date().toISOString()): { ok: true; ws: Workspace; style: SavedConversationStyle } | { ok: false; error: string } {
  const source = normalizeSavedStyles(ws.styleLibrary).find(style => style.id === id);
  if (!source) return { ok: false, error: "That saved style no longer exists." };
  const base = ("Copy of " + source.name).slice(0, 48);
  let name = base, suffix = 2;
  const existing = new Set(normalizeSavedStyles(ws.styleLibrary).map(style => style.name.toLowerCase()));
  while (existing.has(name.toLowerCase())) {
    const tail = " " + suffix++;
    name = base.slice(0, 48 - tail.length) + tail;
  }
  return createSavedStyle(ws, { ...source, name }, now);
}

export function deleteSavedStyle(ws: Workspace, id: string): Workspace {
  return {
    ...ws,
    styleLibrary: normalizeSavedStyles(ws.styleLibrary).filter(style => style.id !== id),
    chats: ws.chats.map(chat => chat.activeStyleId === id ? { ...chat, activeStyleId: undefined, activeStyleVersion: undefined } : chat),
  };
}

export function toggleSavedStyleFavorite(ws: Workspace, id: string): Workspace {
  return { ...ws, styleLibrary: normalizeSavedStyles(ws.styleLibrary).map(style => style.id === id ? { ...style, favorite: !style.favorite, updatedAt: new Date().toISOString() } : style) };
}

export function applySavedStyle(ws: Workspace, chatId: string, id: string, now = new Date().toISOString()): Workspace {
  const style = normalizeSavedStyles(ws.styleLibrary).find(item => item.id === id);
  if (!style || !ws.chats.some(chat => chat.id === chatId)) return ws;
  return {
    ...ws,
    styleLibrary: normalizeSavedStyles(ws.styleLibrary).map(item => item.id === id ? { ...item, lastUsedAt: now } : item),
    chats: ws.chats.map(chat => chat.id === chatId ? {
      ...chat, personalityId: "custom", customPersonality: formatCustomStyle(style),
      activeStyleId: style.id, activeStyleVersion: style.version, updatedAt: now,
    } : chat),
  };
}

export function createSavedStyleHandlers(input: {
  ws: Workspace;
  activeChatId: string | null;
  setWs: (value: Workspace | ((previous: Workspace) => Workspace)) => void;
  setNotice: (message: string) => void;
}) {
  return {
    styleLibrary: input.ws.styleLibrary ?? [],
    onSaveCustomStyle(draft: CustomStyleDraft) {
      const now = new Date().toISOString();
      const result = createSavedStyle(input.ws, draft, now);
      if (!result.ok) { input.setNotice(result.error); return; }
      input.setWs(input.activeChatId ? applySavedStyle(result.ws, input.activeChatId, result.style.id, now) : result.ws);
      input.setNotice("Saved reusable style " + result.style.name + ". It is now available in this account’s style library.");
    },
    onApplySavedStyle(id: string) {
      if (input.activeChatId) input.setWs(previous => applySavedStyle(previous, input.activeChatId!, id));
    },
    onDuplicateSavedStyle(id: string) {
      const result = duplicateSavedStyle(input.ws, id);
      if (!result.ok) { input.setNotice(result.error); return; }
      input.setWs(result.ws);
      input.setNotice("Duplicated " + result.style.name + " in your reusable style library.");
    },
    onDeleteSavedStyle(id: string) {
      input.setWs(previous => deleteSavedStyle(previous, id));
      input.setNotice("Removed the library entry. Existing conversation style snapshots are preserved.");
    },
    onToggleSavedStyleFavorite(id: string) {
      input.setWs(previous => toggleSavedStyleFavorite(previous, id));
    },
    onUpdateSavedStyle(id: string, draft: CustomStyleDraft) {
      const result = updateSavedStyle(input.ws, id, draft);
      if (!result.ok) { input.setNotice(result.error); return; }
      input.setWs(result.ws);
      input.setNotice("Updated the library version. Existing conversations keep their snapshots until you apply the updated style.");
    },
    onImportSavedStyles(payload: unknown) {
      const result = importSavedStyles(input.ws, payload);
      if (!result.ok) { input.setNotice(result.error); return; }
      input.setWs(result.ws);
      input.setNotice("Imported " + result.imported + " reusable styles" + (result.skipped ? "; skipped " + result.skipped + " invalid or duplicate entries." : "."));
    },
  };
}


const STYLE_EXPORT_FORMAT = "adrians-mind-conversation-styles";
const MAX_STYLE_IMPORT_BYTES = 500_000;

/** Export only reusable style definitions; never export chats, messages or account identifiers. */
export function exportSavedStyles(value: unknown, exportedAt = new Date().toISOString()): string {
  return JSON.stringify({
    format: STYLE_EXPORT_FORMAT,
    schemaVersion: 1,
    exportedAt,
    styles: normalizeSavedStyles(value).map(({ id, name, description, category, tone, responseDepth, technicalLevel, keywords, instructions, icon, accent, version }) => ({
      id, name, description, category, tone, responseDepth, technicalLevel, keywords, instructions, icon, accent, version,
    })),
  }, null, 2);
}

export function importSavedStyles(
  ws: Workspace,
  input: unknown,
  now = new Date().toISOString(),
): { ok: true; ws: Workspace; imported: number; skipped: number } | { ok: false; error: string } {
  let payload = input;
  if (typeof input === "string") {
    if (new TextEncoder().encode(input).byteLength > MAX_STYLE_IMPORT_BYTES) return { ok: false, error: "The style file is larger than 500 KB." };
    try { payload = JSON.parse(input) as unknown; } catch { return { ok: false, error: "The style file is not valid JSON." }; }
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { ok: false, error: "Choose a supported Adrian's Mind style export." };
  const envelope = payload as Record<string, unknown>;
  if (envelope.format !== STYLE_EXPORT_FORMAT || envelope.schemaVersion !== 1 || !Array.isArray(envelope.styles)) {
    return { ok: false, error: "This file is not a supported conversation-style export (schema version 1)." };
  }
  if (envelope.styles.length > 500) return { ok: false, error: "The import contains more than 500 styles." };
  const incoming = normalizeSavedStyles(envelope.styles);
  if (!incoming.length) return { ok: false, error: "The file contains no valid reusable styles." };
  let next: Workspace = { ...ws, styleLibrary: normalizeSavedStyles(ws.styleLibrary) };
  let imported = 0;
  let skipped = 0;
  for (const style of incoming) {
    const existingNames = new Set((next.styleLibrary ?? []).map(item => item.name.toLowerCase()));
    let name = style.name;
    let suffix = 2;
    while (existingNames.has(name.toLowerCase())) {
      const tail = " (imported " + suffix++ + ")";
      name = style.name.slice(0, 48 - tail.length) + tail;
    }
    const result = createSavedStyle(next, { ...style, name }, now);
    if (!result.ok) { skipped++; continue; }
    next = result.ws;
    imported++;
  }
  return { ok: true, ws: next, imported, skipped: skipped + Math.max(0, envelope.styles.length - incoming.length) };
}
