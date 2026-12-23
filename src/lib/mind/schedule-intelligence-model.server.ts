import { createHash } from "node:crypto";
import { isLocalConsultRunner } from "./model-consult.ts";
import { isOpenRouterFreeModel, NEMOTRON_FREE_MODEL } from "./provider-catalog.ts";
import { routeSelectedModel } from "./provider-call.ts";
import { normalizeScheduleDiscovery, scheduleModelReviewWindowActive } from "./schedule-intelligence.ts";
import type { ScheduleDiscoveryState, ScheduleSuggestion, ScheduleSuggestionCategory, ScheduleSuggestionSource, Workspace } from "./types.ts";

type LocalMessage = { id: string; chatId: string; chatTitle: string; at: string; text: string; candidate: boolean; contentHash: string };
type ModelGroup = { sourceMessageIds: string[]; title: string; description?: string; category?: string };
type ModelOutput = { suggestions: ModelGroup[] };

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
}
function parseOutput(value: string): ModelOutput | null {
  const fence = String.fromCharCode(96).repeat(3);
  const trimmed = value.trim().replace(new RegExp("^" + fence + "(?:json)?\\s*", "i"), "").replace(new RegExp("\\s*" + fence + "$"), "");
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as unknown;
    if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as Record<string, unknown>).suggestions)) return null;
    return { suggestions: (parsed as { suggestions: unknown[] }).suggestions.slice(0, 20).filter((item): item is ModelGroup =>
      !!item && typeof item === "object" && !Array.isArray(item) &&
      Array.isArray((item as Record<string, unknown>).sourceMessageIds) &&
      typeof (item as Record<string, unknown>).title === "string"
    ).map(item => ({
      sourceMessageIds: item.sourceMessageIds.filter((id): id is string => typeof id === "string").slice(0, 12),
      title: item.title, description: item.description, category: item.category,
    })) };
  } catch { return null; }
}
function fingerprint(messages: LocalMessage[], state: ScheduleDiscoveryState, env: NodeJS.ProcessEnv): string {
  const body = [
    state.settings.scope,
    state.settings.selectedChatIds.join(","),
    state.settings.selectedProjectIds.join(","),
    state.settings.excludedChatIds.join(","),
    state.settings.currentChatId ?? "",
    state.settings.modelProvider,
    state.settings.modelId,
    state.settings.fallbackModels.join(","),
    String(state.settings.localOnly),
    String(state.settings.reviewIntervalMinutes),
    state.settings.expiresAt ?? "",
    env.LOCAL_MODEL_URL ?? "",
    env.OLLAMA_MODEL ?? "",
    env.OLLAMA_FALLBACK_MODELS ?? "",
    env.OPENROUTER_MODEL ?? "",
    env.OPENROUTER_FALLBACK_MODELS ?? "",
    String(Boolean(env.OPENROUTER_API_KEY)),
    ...state.summaries.map(summary => [summary.chatId, summary.contentHash, summary.updatedAt].join(":")),
    ...messages.map(message => [message.chatId, message.id, message.at, message.text].join(":")),
  ].join("\n");
  return createHash("sha256").update(body).digest("hex");
}
function category(value: string | undefined): ScheduleSuggestionCategory {
  const allowed: ScheduleSuggestionCategory[] = ["task", "meeting", "appointment", "payment", "bill", "deadline", "follow_up", "recurring", "travel", "event", "personal", "work", "health", "finance", "purchase", "delivery", "return", "subscription", "milestone", "application"];
  return allowed.includes(value as ScheduleSuggestionCategory) ? value as ScheduleSuggestionCategory : "task";
}
function suggestionId(sourceIds: string[], title: string): string {
  return "model-" + createHash("sha256").update([...sourceIds].sort().join("|") + "|" + title.toLowerCase()).digest("hex").slice(0, 24);
}
function compatibleDueAt(items: ScheduleSuggestion[]): string | null | undefined {
  const dates = [...new Set(items.map(item => item.dueAt).filter((value): value is string => !!value))];
  return dates.length > 1 ? undefined : dates[0] ?? null;
}
function buildSuggestions(
  state: ScheduleDiscoveryState,
  groups: ModelGroup[],
  messages: LocalMessage[],
  now: string,
): ScheduleSuggestion[] {
  const messageMap = new Map(messages.map(message => [message.id, message]));
  const suggestions = [...state.suggestions];
  const consumed = new Set<string>();
  for (const group of groups) {
    const ids = [...new Set(group.sourceMessageIds)].filter(id => messageMap.has(id));
    if (!ids.length) continue;
    const title = clean(group.title, 120);
    if (title.length < 3) continue;
    const sourceKey = [...ids].sort().join("|") + "|" + title.toLowerCase();
    if (consumed.has(sourceKey)) continue;
    consumed.add(sourceKey);
    const related = suggestions.filter(item => item.status === "pending" && item.sources.some(source => ids.includes(source.messageId)));
    const blocked = suggestions.some(item => item.status !== "pending" && item.sources.some(source => ids.includes(source.messageId)));
    if (blocked) continue;
    const dueAt = compatibleDueAt(related);
    if (dueAt === undefined) continue;
    const candidateEntries = state.index.filter(entry => ids.includes(entry.messageId) && entry.candidate);
    const candidateDates = [...new Set(candidateEntries.map(entry => entry.candidate?.dueAt).filter((value): value is string => !!value))];
    if (candidateDates.length > 1) continue;
    const finalDueAt = dueAt ?? candidateDates[0] ?? null;
    const existingSources = related.flatMap(item => item.sources);
    const sources: ScheduleSuggestionSource[] = [...new Map([
      ...existingSources,
      ...ids.map(id => {
        const message = messageMap.get(id)!;
        return { chatId: message.chatId, messageId: message.id, chatTitle: message.chatTitle, messageAt: message.at, quote: message.text.slice(0, 500), contentHash: message.contentHash };
      }),
    ].map(source => [source.chatId + ":" + source.messageId, source])).values()].slice(0, 30);
    const existing = related[0];
    const id = existing?.id ?? suggestionId(ids, title);
    const candidate = candidateEntries[0]?.candidate;
    const merged: ScheduleSuggestion = {
      id,
      dedupeKey: createHash("sha256").update(title.toLowerCase().replace(/\s+/g, " ").trim() + "|" + (finalDueAt ?? "")).digest("hex").slice(0, 40),
      title,
      description: clean(group.description, 300) || existing?.description || "",
      category: category(group.category ?? existing?.category ?? candidate?.category),
      confidence: candidate?.confidence ?? existing?.confidence ?? "low",
      dateKind: candidate?.dateKind ?? existing?.dateKind ?? "unknown",
      timeKind: candidate?.timeKind ?? existing?.timeKind ?? "suggested",
      dueAt: finalDueAt,
      timeZone: existing?.timeZone ?? candidate?.timeZone ?? state.settings.timeZone,
      sources,
      status: "pending",
      createdAt: related.length ? related.map(item => item.createdAt).sort()[0]! : now,
      updatedAt: now,
    };
    const relatedIds = new Set(related.map(item => item.id));
    const duplicate = suggestions.find(item => !relatedIds.has(item.id) && item.status === "pending" && item.dedupeKey === merged.dedupeKey);
    if (duplicate) continue;
    for (let i = suggestions.length - 1; i >= 0; i--) if (relatedIds.has(suggestions[i]!.id)) suggestions.splice(i, 1);
    suggestions.unshift(merged);
  }
  return suggestions.slice(0, 2000);
}



function indexedMessages(workspace: Pick<Workspace, "chats" | "scheduleDiscovery">, state: ScheduleDiscoveryState): LocalMessage[] {
  const chats = new Map(workspace.chats.map(chat => [chat.id, chat]));
  const messages: LocalMessage[] = [];
  for (const entry of state.index) {
    const chat = chats.get(entry.chatId);
    const message = chat?.messages.find(item => item.id === entry.messageId);
    if (!chat || !message || message.role !== "user") continue;
    const text = clean(message.content, 700);
    if (!text) continue;
    messages.push({ id: message.id, chatId: chat.id, chatTitle: clean(chat.title, 100), at: message.at, text, candidate: !!entry.candidate, contentHash: entry.contentHash });
  }
  // Reserve review capacity for older messages referenced by conversation summaries
  // and deterministic candidates, then fill the remaining window with newest messages.
  const recentSummaryIds = new Set(state.summaries.slice(0, 60).flatMap(summary => summary.recentMessageIds));
  const newest = [...messages].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.chatId.localeCompare(a.chatId) || b.id.localeCompare(a.id));
  const priority = messages.filter(message => message.candidate || recentSummaryIds.has(message.id))
    .sort((a, b) => Number(b.candidate) - Number(a.candidate) || Date.parse(b.at) - Date.parse(a.at));
  const selected = new Map<string, LocalMessage>();
  for (const message of priority.slice(0, 50)) selected.set(message.chatId + ":" + message.id, message);
  for (const message of newest) {
    if (selected.size >= 100) break;
    selected.set(message.chatId + ":" + message.id, message);
  }
  return [...selected.values()]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.chatId.localeCompare(b.chatId) || a.id.localeCompare(b.id));
}

export function scheduleModelInputFingerprint(workspace: Pick<Workspace, "chats" | "scheduleDiscovery">, env: NodeJS.ProcessEnv = process.env): string | null {
  const state = normalizeScheduleDiscovery(workspace.scheduleDiscovery);
  const messages = indexedMessages(workspace, state);
  return messages.length ? fingerprint(messages, state, env) : null;
}

export type ScheduleModelAssistResult = {
  state: ScheduleDiscoveryState;
  inputFingerprint: string | null;
  changed: boolean;
};

export type ScheduleModelAssistDependencies = {
  isLocal?: (url: string | undefined) => boolean;
  route?: (input: Parameters<typeof routeSelectedModel>[0]) => ReturnType<typeof routeSelectedModel>;
  authorizeSavedContext?: () => Promise<{ ok: true } | { ok: false; error: string }>;
};

export async function modelAssistScheduleDiscovery(
  workspace: Pick<Workspace, "chats" | "scheduleDiscovery">,
  now: string,
  env: NodeJS.ProcessEnv = process.env,
  dependencies: ScheduleModelAssistDependencies = {},
): Promise<ScheduleModelAssistResult> {
  const state = normalizeScheduleDiscovery(workspace.scheduleDiscovery);
  if (!state.settings.modelAssisted || state.settings.scope === "disabled") return { state, inputFingerprint: null, changed: false };
  // Keep the owner's review window authoritative at the execution boundary,
  // not only in the hourly candidate selector. Invalid clocks fail closed.
  if (!scheduleModelReviewWindowActive(state.settings, now)) return { state, inputFingerprint: null, changed: false };
  const messages = indexedMessages(workspace, state);
  if (!messages.length) {
    const idle = { ...state, modelStatus: "idle" as const, modelName: null, modelError: null };
    return { state: idle, inputFingerprint: null, changed: idle.modelStatus !== state.modelStatus || state.modelName !== null || state.modelError !== null };
  }
  const inputFingerprint = fingerprint(messages, state, env);
  if (state.modelReviewedFingerprint === inputFingerprint && state.modelStatus === "ready") return { state, inputFingerprint, changed: false };
  const lastAttempt = state.modelReviewedAt ? Date.parse(state.modelReviewedAt) : Number.NaN;
  if ((state.modelStatus === "unavailable" || state.modelStatus === "error") && state.modelReviewedFingerprint === inputFingerprint && Number.isFinite(lastAttempt) && Date.parse(now) - lastAttempt < 15 * 60 * 1000) return { state, inputFingerprint, changed: false };
  const provider = state.settings.localOnly ? "ollama" : state.settings.modelProvider;
  if (provider === "ollama" && !(dependencies.isLocal ?? isLocalConsultRunner)(env.LOCAL_MODEL_URL)) {
    const error = "No loopback Ollama runner is configured on this worker. Rules-only discovery remains active.";
    const unavailable = { ...state, modelReviewedAt: now, modelReviewedFingerprint: inputFingerprint, modelStatus: "unavailable" as const, modelName: null, modelError: error };
    return { state: unavailable, inputFingerprint, changed: state.modelStatus !== "unavailable" || state.modelError !== error || state.modelName !== null };
  }
  if (provider === "openrouter" && !env.OPENROUTER_API_KEY?.trim()) {
    const error = "OpenRouter is selected for schedule review, but OPENROUTER_API_KEY is not configured. Rules-only discovery remains active.";
    const unavailable = { ...state, modelReviewedAt: now, modelReviewedFingerprint: inputFingerprint, modelStatus: "unavailable" as const, modelName: null, modelError: error };
    return { state: unavailable, inputFingerprint, changed: state.modelStatus !== "unavailable" || state.modelError !== error || state.modelName !== null };
  }
  const payload = {
    conversations: state.summaries.slice(0, 60).map(summary => ({
      chatId: summary.chatId, projectId: summary.projectId, title: summary.chatTitle,
      summary: summary.summary, keywords: summary.keywords, entities: summary.entities,
      messageCount: summary.messageCount, lastMessageAt: summary.lastMessageAt,
      recentMessageIds: summary.recentMessageIds,
    })),
    messages: messages.map(message => ({ id: message.id, chatId: message.chatId, chatTitle: message.chatTitle, at: message.at, text: message.text, deterministicCandidate: message.candidate })),
    existingPendingSuggestions: state.suggestions.filter(item => item.status === "pending").slice(0, 30).map(item => ({
      title: item.title, description: item.description, category: item.category, dueAt: item.dueAt,
      sourceMessageIds: item.sources.map(source => source.messageId),
    })),
  };
  const systemPrompt = [
    "You are a private local assistant that reviews user-authored conversation excerpts for actionable commitments.",
    "Identify concrete tasks, appointments, meetings, deadlines, follow-ups, bills, recurring commitments, travel and events.",
    "Group messages only when they clearly refer to the same commitment. Do not treat questions, hypotheticals, brainstorming, assistant text, or vague wishes as commitments.",
    "Conversation summaries are background context only and may help connect older discussions. Every suggestion must cite only message IDs present in the messages array; never cite a summary as a source.",
    "Use only supplied message IDs. Never invent dates, times, people, source IDs, or commitments. Do not create schedules.",
    "Return only JSON with shape {\"suggestions\":[{\"sourceMessageIds\":[\"id\"],\"title\":\"short editable title\",\"description\":\"brief context\",\"category\":\"task|meeting|appointment|payment|bill|deadline|follow_up|recurring|travel|event|personal|work|health|finance|purchase|delivery|return|subscription|milestone|application\"}]}",
    "A source message may contain more than one distinct task; use separate suggestions with distinct titles. Maximum 15 suggestions.",
  ].join(" ");
  const preferred = state.settings.modelId.trim() || (provider === "ollama" ? (env.OLLAMA_MODEL || "local").trim() : (env.OPENROUTER_MODEL || NEMOTRON_FREE_MODEL).trim());
  const envFallbacks = (provider === "ollama" ? env.OLLAMA_FALLBACK_MODELS : env.OPENROUTER_FALLBACK_MODELS) || "";
  const fallbacks = state.settings.fallbackModels.length ? state.settings.fallbackModels : envFallbacks.split(",").map(value => value.trim()).filter(Boolean);
  const models = [...new Set([preferred, ...fallbacks])].filter(Boolean).slice(0, 3);
  const errors: string[] = [];
  for (const modelName of models) {
    if (provider === "openrouter" && !isOpenRouterFreeModel(modelName)) {
      errors.push(modelName + ": schedule review only permits free OpenRouter models");
      continue;
    }
    if (!dependencies.authorizeSavedContext) return { state, inputFingerprint: null, changed: false };
    try {
      const access = await dependencies.authorizeSavedContext();
      if (!access.ok) return { state, inputFingerprint: null, changed: false };
    } catch {
      return { state, inputFingerprint: null, changed: false };
    }
    try {
      const response = await (dependencies.route ?? routeSelectedModel)({
        id: provider,
        prompt: JSON.stringify(payload),
        systemPrompt,
        env: provider === "ollama" ? { ...env, OLLAMA_MODEL: modelName } : { ...env, OPENROUTER_MODEL: modelName },
        signal: AbortSignal.timeout(25_000),
        fetch,
      });
      if (!response.ok) {
        errors.push(modelName + ": " + response.error);
        continue;
      }
      const parsed = parseOutput(response.text);
      if (!parsed) {
        errors.push(modelName + ": invalid structured response");
        continue;
      }
      const next = {
        ...state,
        suggestions: buildSuggestions(state, parsed.suggestions, messages, now),
        modelReviewedAt: now,
        modelReviewedFingerprint: inputFingerprint,
        modelStatus: "ready" as const,
        modelName,
        modelError: null,
      };
      return { state: next, inputFingerprint, changed: true };
    } catch (error) {
      errors.push(modelName + ": " + (error instanceof Error ? error.message : provider + " model request failed"));
    }
  }
  const error = clean(errors.join(" | "), 300) || "No configured " + provider + " model returned a valid response.";
  const failed = { ...state, modelReviewedAt: now, modelReviewedFingerprint: inputFingerprint, modelStatus: "error" as const, modelName: null, modelError: error };
  return { state: failed, inputFingerprint, changed: state.modelStatus !== "error" || state.modelError !== error || state.modelName !== null };
}
