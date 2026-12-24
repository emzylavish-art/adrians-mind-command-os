import type {
  ScheduleDiscoveryScope,
  ScheduleDiscoverySettings,
  ScheduleDiscoveryState,
  ScheduleConversationSummary,
  ScheduleIndexEntry,
  ScheduleSuggestion,
  ScheduleSuggestionCandidate,
  ScheduleSuggestionSource,
  Workspace,
} from "./types.ts";

const EMPTY_SETTINGS: ScheduleDiscoverySettings = {
  scope: "disabled",
  selectedChatIds: [],
  selectedProjectIds: [],
  excludedChatIds: [],
  currentChatId: null,
  reviewIntervalMinutes: 60,
  expiresAt: null,
  timeZone: "UTC",
  modelAssisted: false,
  modelProvider: "ollama",
  modelId: "",
  fallbackModels: [],
  localOnly: true,
};

export function emptyScheduleDiscovery(): ScheduleDiscoveryState {
  return { settings: { ...EMPTY_SETTINGS }, index: [], suggestions: [], summaries: [], lastIndexedAt: null, lastReviewedAt: null, modelReviewedAt: null, modelReviewedFingerprint: null, modelStatus: "idle", modelName: null, modelError: null };
}

/** Shared fail-closed expiry boundary for both worker selection and review execution. */
export function scheduleModelReviewWindowActive(settings: Pick<ScheduleDiscoverySettings, "expiresAt">, now: string): boolean {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) return false;
  if (settings.expiresAt === null) return true;
  const expiresAt = Date.parse(settings.expiresAt);
  return Number.isFinite(expiresAt) && nowMs < expiresAt;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function strings(value: unknown, limit = 500): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.length > 0))].slice(0, limit) : [];
}
function validTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }).format(0); return true; } catch { return false; }
}
function boundedDate(value: unknown): string | null {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}
function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
}
function normalizeCandidate(value: unknown): ScheduleSuggestionCandidate | undefined {
  if (!record(value)) return undefined;
  const title = cleanText(value.title, 120);
  if (!title || !["task", "meeting", "appointment", "payment", "bill", "deadline", "follow_up", "recurring", "travel", "event", "personal", "work", "health", "finance", "purchase", "delivery", "return", "subscription", "milestone", "application"].includes(String(value.category))) return undefined;
  const dueAt = boundedDate(value.dueAt);
  const dateKind = ["explicit", "inferred", "suggested", "unknown"].includes(String(value.dateKind)) ? value.dateKind as ScheduleSuggestionCandidate["dateKind"] : "unknown";
  const timeKind = value.timeKind === "explicit" ? "explicit" : "suggested";
  const confidence = value.confidence === "high" || value.confidence === "medium" ? value.confidence : "low";
  return {
    title, description: cleanText(value.description, 300), category: value.category as ScheduleSuggestionCandidate["category"],
    confidence, dateKind, timeKind, dueAt, timeZone: validTimeZone(value.timeZone) ? value.timeZone : "UTC",
    quote: cleanText(value.quote, 500), terms: strings(value.terms, 30),
  };
}
function normalizeSource(value: unknown): ScheduleSuggestionSource | null {
  if (!record(value) || typeof value.chatId !== "string" || typeof value.messageId !== "string") return null;
  return {
    chatId: value.chatId.slice(0, 200), messageId: value.messageId.slice(0, 200),
    chatTitle: cleanText(value.chatTitle, 100), messageAt: boundedDate(value.messageAt) ?? new Date(0).toISOString(),
    quote: cleanText(value.quote, 500),
    ...(typeof value.contentHash === "string" && /^[a-f0-9]{8,80}$/i.test(value.contentHash) ? { contentHash: value.contentHash.toLowerCase() } : {}),
  };
}

export function normalizeScheduleDiscovery(value: unknown): ScheduleDiscoveryState {
  const base = emptyScheduleDiscovery();
  if (!record(value)) return base;
  const rawSettings = record(value.settings) ? value.settings : {};
  const scope: ScheduleDiscoveryScope = ["disabled", "current_only", "all_non_archived", "all", "selected", "exclude_selected"].includes(String(rawSettings.scope))
    ? rawSettings.scope as ScheduleDiscoveryScope : "disabled";
  const settings: ScheduleDiscoverySettings = {
    scope,
    selectedChatIds: strings(rawSettings.selectedChatIds, 500),
    selectedProjectIds: strings(rawSettings.selectedProjectIds, 500),
    excludedChatIds: strings(rawSettings.excludedChatIds, 500),
    currentChatId: typeof rawSettings.currentChatId === "string" && rawSettings.currentChatId.trim() ? rawSettings.currentChatId.slice(0, 200) : null,
    reviewIntervalMinutes: Number.isInteger(rawSettings.reviewIntervalMinutes) ? Math.max(15, Math.min(1440, Number(rawSettings.reviewIntervalMinutes))) : 60,
    // An omitted/null expiry means unbounded; a malformed explicit expiry must
    // not silently widen an owner's review window, so normalize it as expired.
    expiresAt: rawSettings.expiresAt === null || rawSettings.expiresAt === undefined || rawSettings.expiresAt === ""
      ? null : boundedDate(rawSettings.expiresAt) ?? new Date(0).toISOString(),
    timeZone: validTimeZone(rawSettings.timeZone) ? rawSettings.timeZone : "UTC",
    modelAssisted: rawSettings.modelAssisted === true,
    localOnly: rawSettings.localOnly !== false,
    modelProvider: rawSettings.localOnly !== false ? "ollama" : rawSettings.modelProvider === "openrouter" ? "openrouter" : "ollama",
    modelId: cleanText(rawSettings.modelId, 200),
    fallbackModels: strings(rawSettings.fallbackModels, 3).map(value => cleanText(value, 200)).filter(Boolean),
  };
  const index: ScheduleIndexEntry[] = Array.isArray(value.index) ? value.index.slice(-20_000).flatMap((raw) => {
    if (!record(raw) || typeof raw.chatId !== "string" || typeof raw.messageId !== "string" || typeof raw.contentHash !== "string") return [];
    const candidate = normalizeCandidate(raw.candidate);
    const normalized: ScheduleIndexEntry = {
      chatId: raw.chatId.slice(0, 200), messageId: raw.messageId.slice(0, 200),
      projectId: typeof raw.projectId === "string" ? raw.projectId.slice(0, 200) : null,
      messageAt: boundedDate(raw.messageAt) ?? new Date(0).toISOString(),
      contentHash: raw.contentHash.slice(0, 80), indexedAt: boundedDate(raw.indexedAt) ?? new Date(0).toISOString(),
      ...(candidate ? { candidate } : {}),
    };
    return [JSON.stringify(normalized) === JSON.stringify(raw) ? raw as unknown as ScheduleIndexEntry : normalized];
  }) : [];
  const summaries: ScheduleConversationSummary[] = Array.isArray(value.summaries) ? value.summaries.slice(-2000).flatMap(raw => {
    if (!record(raw) || typeof raw.chatId !== "string" || typeof raw.contentHash !== "string") return [];
    const normalized: ScheduleConversationSummary = {
      chatId: raw.chatId.slice(0, 200), projectId: typeof raw.projectId === "string" ? raw.projectId.slice(0, 200) : null,
      chatTitle: cleanText(raw.chatTitle, 120), messageCount: Number.isFinite(raw.messageCount) ? Math.max(0, Math.min(1_000_000, Number(raw.messageCount))) : 0,
      firstMessageAt: boundedDate(raw.firstMessageAt), lastMessageAt: boundedDate(raw.lastMessageAt),
      summary: cleanText(raw.summary, 1200), keywords: strings(raw.keywords, 24), entities: strings(raw.entities, 16),
      recentMessageIds: strings(raw.recentMessageIds, 5).map(id => id.slice(0, 200)),
      contentHash: raw.contentHash.slice(0, 80), updatedAt: boundedDate(raw.updatedAt) ?? new Date(0).toISOString(),
    };
    return [JSON.stringify(normalized) === JSON.stringify(raw) ? raw as unknown as ScheduleConversationSummary : normalized];
  }) : [];
  const suggestions: ScheduleSuggestion[] = Array.isArray(value.suggestions) ? value.suggestions.slice(-2000).flatMap((raw) => {
    if (!record(raw) || typeof raw.id !== "string" || typeof raw.dedupeKey !== "string") return [];
    const title = cleanText(raw.title, 120);
    if (!title) return [];
    const sources = Array.isArray(raw.sources) ? raw.sources.map(normalizeSource).filter((item): item is ScheduleSuggestionSource => item !== null).slice(0, 30) : [];
    if (!sources.length) return [];
    const status = ["pending", "approved", "rejected", "snoozed", "stale"].includes(String(raw.status)) ? raw.status as ScheduleSuggestion["status"] : "pending";
    return [{
      id: raw.id.slice(0, 200), dedupeKey: raw.dedupeKey.slice(0, 300), title,
      description: cleanText(raw.description, 300),
      category: ["task", "meeting", "appointment", "payment", "bill", "deadline", "follow_up", "recurring", "travel", "event", "personal", "work", "health", "finance", "purchase", "delivery", "return", "subscription", "milestone", "application"].includes(String(raw.category)) ? raw.category as ScheduleSuggestion["category"] : "task",
      confidence: raw.confidence === "high" || raw.confidence === "medium" ? raw.confidence : "low",
      dateKind: ["explicit", "inferred", "suggested", "unknown"].includes(String(raw.dateKind)) ? raw.dateKind as ScheduleSuggestion["dateKind"] : "unknown",
      timeKind: raw.timeKind === "explicit" ? "explicit" : "suggested",
      dueAt: boundedDate(raw.dueAt), timeZone: validTimeZone(raw.timeZone) ? raw.timeZone : "UTC",
      sources, status, createdAt: boundedDate(raw.createdAt) ?? new Date(0).toISOString(),
      updatedAt: boundedDate(raw.updatedAt) ?? new Date(0).toISOString(),
      ...(boundedDate(raw.snoozedUntil) ? { snoozedUntil: boundedDate(raw.snoozedUntil)! } : {}),
      ...(typeof raw.scheduleId === "string" ? { scheduleId: raw.scheduleId.slice(0, 200) } : {}),
    }];
  }) : [];
  const normalized: ScheduleDiscoveryState = {
    settings, index, suggestions, summaries,
    lastIndexedAt: boundedDate(value.lastIndexedAt),
    lastReviewedAt: boundedDate(value.lastReviewedAt),
    modelReviewedAt: boundedDate(value.modelReviewedAt),
    modelReviewedFingerprint: typeof value.modelReviewedFingerprint === "string" && /^[a-f0-9]{64}$/i.test(value.modelReviewedFingerprint) ? value.modelReviewedFingerprint.toLowerCase() : null,
    modelStatus: ["idle", "ready", "unavailable", "error"].includes(String(value.modelStatus)) ? value.modelStatus as ScheduleDiscoveryState["modelStatus"] : "idle",
    modelName: cleanText(value.modelName, 120) || null,
    modelError: cleanText(value.modelError, 300) || null,
  };
  return normalized;
}

function fnv1a(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
function normalise(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}
function terms(value: string): string[] {
  return [...new Set(normalise(value).split(" ").filter(word => word.length > 2 && !["the","and","for","with","from","that","this","then","have","need","will","would","should","could","please","remind","remember","about","into","your","our"].includes(word)))].slice(0, 30);
}
function localParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const get = (name: string) => Number(parts.find(part => part.type === name)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}
function zonedInstant(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): string | null {
  try {
    if (![year, month, day, hour, minute].every(Number.isInteger) ||
      month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    const target = Date.UTC(year, month - 1, day, hour, minute);
    const normalized = new Date(target);
    if (normalized.getUTCFullYear() !== year || normalized.getUTCMonth() + 1 !== month ||
      normalized.getUTCDate() !== day || normalized.getUTCHours() !== hour || normalized.getUTCMinutes() !== minute) return null;
    let guess = target;
    for (let i = 0; i < 4; i++) {
      const p = localParts(new Date(guess), timeZone);
      const represented = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
      const correction = target - represented;
      if (correction === 0) break;
      guess += correction;
    }
    // Reject nonexistent wall-clock times during the spring-forward gap rather
    // than silently shifting an owner's requested reminder to another time.
    const resolved = localParts(new Date(guess), timeZone);
    if (resolved.year !== year || resolved.month !== month || resolved.day !== day ||
      resolved.hour !== hour || resolved.minute !== minute) return null;
    return new Date(guess).toISOString();
  } catch { return null; }
}

export function scheduleDateTimeToIso(value: string, timeZone: string): string | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match || !validTimeZone(timeZone)) return null;
  const [, y, m, d, h, minute] = match;
  return zonedInstant(Number(y), Number(m), Number(d), Number(h), Number(minute), timeZone);
}
export function scheduleDateTimeInput(value: string | null, timeZone: string): string {
  if (!value || !Number.isFinite(Date.parse(value)) || !validTimeZone(timeZone)) return "";
  const p = localParts(new Date(value), timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return String(p.year) + "-" + pad(p.month) + "-" + pad(p.day) + "T" + pad(p.hour) + ":" + pad(p.minute);
}

function addDays(parts: {year:number;month:number;day:number}, amount: number) {
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + amount));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}
const WEEKDAYS = ["sunday","monday","tuesday","wednesday","thursday","friday","saturday"];
const MONTHS = ["january","february","march","april","may","june","july","august","september","october","november","december"];
function resolveDate(text: string, at: string, timeZone: string): { dueAt: string | null; dateKind: ScheduleSuggestionCandidate["dateKind"]; timeKind: ScheduleSuggestionCandidate["timeKind"] } {
  const base = new Date(at);
  const today = localParts(base, timeZone);
  const lower = text.toLowerCase();
  let day: {year:number;month:number;day:number} | null = null;
  let dateKind: ScheduleSuggestionCandidate["dateKind"] = "unknown";
  const iso = lower.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
  const slash = lower.match(/\b(20\d{2})\/(\d{1,2})\/(\d{1,2})\b/);
  const monthDay = lower.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:,?\s+(20\d{2}))?\b/);
  if (iso || slash) {
    const match = iso ?? slash!;
    day = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
    dateKind = "explicit";
  } else if (monthDay) {
    const month = MONTHS.indexOf(monthDay[1]) + 1;
    const year = Number(monthDay[3] ?? today.year);
    day = { year, month, day: Number(monthDay[2]) };
    if (!monthDay[3] && Date.UTC(year, month - 1, day.day) < Date.UTC(today.year, today.month - 1, today.day)) day.year += 1;
    dateKind = monthDay[3] ? "explicit" : "inferred";
  } else if (/\btoday\b/.test(lower)) {
    day = { year: today.year, month: today.month, day: today.day }; dateKind = "inferred";
  } else if (/\btomorrow\b/.test(lower)) {
    day = addDays(today, 1); dateKind = "inferred";
  } else {
    const numberWords: Record<string, number> = {
      one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
      eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
      fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
      nineteen: 19, twenty: 20, twentyone: 21, twentytwo: 22, twentythree: 23,
      twentyfour: 24, twentyfive: 25, twentysix: 26, twentyseven: 27,
      twentyeight: 28, twentynine: 29, thirty: 30,
    };
    const relative = lower.match(/\b(?:in|after)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty(?:[- ]?(?:one|two|three|four|five|six|seven|eight|nine))?|thirty)\s+(days?|weeks?)\b/);
    if (relative) {
      const count = /^\d+$/.test(relative[1]!) ? Number(relative[1]) : numberWords[relative[1]!.replace(/[- ]/g, "")] ?? 0;
      day = addDays(today, count * (relative[2]!.startsWith("week") ? 7 : 1));
      dateKind = "inferred";
    } else {
      const weekday = lower.match(/\b(?:next|by|on|this)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
      if (weekday) {
        const target = WEEKDAYS.indexOf(weekday[1]);
        const current = new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay();
        let offset = (target - current + 7) % 7;
        if (offset === 0 && weekday[0].startsWith("next")) offset = 7;
        day = addDays(today, offset); dateKind = "inferred";
      } else if (/\bnext week\b|\bthis week\b|\bnext month\b/.test(lower)) {
        dateKind = "suggested";
      } else if (/\bend of (?:the )?month\b/.test(lower)) {
        const last = new Date(Date.UTC(today.year, today.month, 0));
        day = { year: last.getUTCFullYear(), month: last.getUTCMonth() + 1, day: last.getUTCDate() }; dateKind = "inferred";
      }
    }
  }
  if (!day || day.month < 1 || day.month > 12 || day.day < 1 || day.day > 31) return { dueAt: null, dateKind, timeKind: "suggested" };
  const clock = lower.match(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
  let hour = 9, minute = 0, timeKind: ScheduleSuggestionCandidate["timeKind"] = "suggested";
  if (clock) {
    hour = Number(clock[1]) % 12 + (clock[3] === "pm" ? 12 : 0);
    minute = Number(clock[2] ?? 0);
    if (hour > 23 || minute > 59) return { dueAt: null, dateKind, timeKind };
    timeKind = "explicit";
  }
  return { dueAt: zonedInstant(day.year, day.month, day.day, hour, minute, timeZone), dateKind, timeKind };
}

function classify(text: string): ScheduleSuggestionCandidate | null {
  // Do not turn an explicitly cancelled, completed, or withdrawn obligation into a fresh reminder.
  if (/\b(?:no longer needed|not needed anymore|(?:is|was|has been|got|been)?\s*(?:cancelled|canceled|cancellation)|withdrawn|already (?:done|completed|handled)|completed already)\b/i.test(text)) return null;
  const action = /\b(remind me|remember to|need to|have to|must|should|deadline|due|appointment|meeting|call|follow up|follow-up|submit|send|pay|renew|return|review|finish|complete|deliver|delivery|arrive|shipment|order|purchase|buy|subscription|warranty|milestone|application|apply|book|visit|schedule|waiting for (?:a )?(?:reply|response|approval)|pending approval|promised to|every (?:day|week|month|year)|daily|weekly|monthly|yearly)\b/i;
  if (!action.test(text)) return null;
  const datePattern = /\b(?:20\d{2}[-/]\d{1,2}[-/]\d{1,2}|(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}(?:,?\s+20\d{2})?|today|tomorrow|next week|this week|next month|(?:in|after)\s+(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty(?:[- ]?(?:one|two|three|four|five|six|seven|eight|nine))?|thirty)\s+(?:days?|weeks?)|(?:next|by|on|this)\s+(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)|end of (?:the )?month)\b/i;
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  const sentence = sentences.find(part => action.test(part) && (datePattern.test(part) || /\b(remind me|remember to|deadline|appointment|meeting)\b/i.test(part))) ?? text;
  const date = resolveDate(sentence, "2000-01-01T00:00:00.000Z", "UTC");
  // Date resolution is performed again with the actual message timestamp by indexMessage.
  const dateMatch = sentence.match(datePattern);
  const dateKind = dateMatch ? "inferred" : "unknown";
  const category: ScheduleSuggestionCandidate["category"] =
    /\b(delivery|deliver|shipment|arrive)\b/i.test(sentence) ? "delivery" :
    /\b(return|refund)\b/i.test(sentence) ? "return" :
    /\b(subscription|renewal|renew)\b/i.test(sentence) ? "subscription" :
    /\b(purchase|buy|order)\b/i.test(sentence) ? "purchase" :
    /\b(milestone|project milestone|launch checkpoint)\b/i.test(sentence) ? "milestone" :
    /\b(application|apply)\b/i.test(sentence) ? "application" :
    /\b(every (?:day|week|month|year)|daily|weekly|monthly|yearly|each week|each month)\b/i.test(sentence) ? "recurring" :
    /\b(waiting for (?:a )?(?:reply|response|approval)|pending approval|promised to|follow up|follow-up|reply)\b/i.test(sentence) ? "follow_up" :
    /\b(meeting|appointment|call|visit|book)\b/i.test(sentence) ? "meeting" :
    /\b(pay|payment|bill|invoice)\b/i.test(sentence) ? "payment" :
    /\b(deadline|due|submit)\b/i.test(sentence) ? "deadline" :
    /\b(travel|flight|hotel|trip)\b/i.test(sentence) ? "travel" : "task";
  let title = sentence.replace(datePattern, " ").replace(/\b(?:at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)|by|on|before|after|around)\s*$/i, " ")
    .replace(/^(?:please\s+)?(?:remind me to|remember to|i need to|we need to|i have to|we have to|i will|we will|i'll|we'll)\s+/i, "")
    .replace(/\b(?:today|tomorrow)\b/gi, " ").replace(/\s+/g, " ").replace(/^[,;:.?!\s]+|[,;:.?!\s]+$/g, "").trim();
  title = title.slice(0, 120);
  if (!title) title = sentence.slice(0, 120);
  const strong = /\b(remind me|remember to|deadline|due|appointment|meeting)\b/i.test(sentence);
  return {
    title, description: sentence.slice(0, 300), category,
    confidence: dateMatch && strong ? "high" : "medium",
    dateKind: date.dateKind === "unknown" ? dateKind : date.dateKind,
    timeKind: date.timeKind, dueAt: null, timeZone: "UTC",
    quote: sentence.slice(0, 500), terms: terms(title),
  };
}

function indexMessage(chat: Workspace["chats"][number], message: Workspace["chats"][number]["messages"][number], timeZone: string, now: string): ScheduleIndexEntry {
  const contentHash = fnv1a(message.content);
  let candidate = classify(message.content);
  if (candidate) {
    const date = resolveDate(candidate.description, message.at, timeZone);
    candidate = { ...candidate, ...date, timeZone };
    if (candidate.dueAt && Date.parse(candidate.dueAt) < Date.parse(message.at)) {
      const dueParts = localParts(new Date(candidate.dueAt), timeZone);
      const messageParts = localParts(new Date(message.at), timeZone);
      const sameLocalDay = dueParts.year === messageParts.year && dueParts.month === messageParts.month && dueParts.day === messageParts.day;
      if (sameLocalDay && candidate.timeKind === "suggested") candidate = { ...candidate, dueAt: zonedInstant(dueParts.year, dueParts.month, dueParts.day, 17, 0, timeZone) };
      else candidate = { ...candidate, dueAt: null, dateKind: "unknown", confidence: "low" };
    }
    if (candidate.confidence === "low") candidate = null;
  }
  return {
    chatId: chat.id, messageId: message.id, projectId: chat.projectId,
    messageAt: message.at, contentHash, indexedAt: now,
    ...(candidate ? { candidate } : {}),
  };
}

function allowedChats(ws: Workspace, settings: ScheduleDiscoverySettings) {
  const chats = ws.chats.filter(chat => !chat.temporary);
  if (settings.scope === "current_only") {
    if (!settings.currentChatId) return [];
    return chats.filter(chat => chat.id === settings.currentChatId);
  }
  if (settings.scope === "selected") return chats.filter(chat =>
    settings.selectedChatIds.includes(chat.id) || (!!chat.projectId && settings.selectedProjectIds.includes(chat.projectId))
  );
  if (settings.scope === "exclude_selected") return chats.filter(chat => !chat.archived && !settings.excludedChatIds.includes(chat.id));
  if (settings.scope === "all") return chats;
  if (settings.scope === "all_non_archived") return chats.filter(chat => !chat.archived);
  return [];
}
function similarity(a: string[], b: string[]) {
  const left = new Set(a), right = new Set(b);
  if (!left.size || !right.size) return 0;
  let common = 0; for (const word of left) if (right.has(word)) common++;
  return common / (left.size + right.size - common);
}
function dateKey(value: string | null) { return value ? value.slice(0, 10) : "unspecified"; }
function suggestionKey(title: string, dueAt: string | null) { return normalise(title).slice(0, 160) + "|" + dateKey(dueAt); }
function sameCandidate(a: ScheduleSuggestion, dueAt: string | null, words: string[]) {
  if (dateKey(a.dueAt) !== dateKey(dueAt) && a.dueAt && dueAt) return false;
  const existing = terms(a.title);
  return similarity(existing, words) >= 0.55;
}

export function refreshScheduleDiscovery(ws: Workspace, now = new Date().toISOString(), forceReview = false): Workspace {
  return refreshScheduleDiscoveryInternal(ws, now, forceReview);
}

/** Re-index only the changed/deleted conversations while preserving other indexed entries. */
export function refreshScheduleDiscoveryForChats(
  ws: Workspace, chatIds: readonly string[], now = new Date().toISOString(), forceReview = false,
): Workspace {
  const changedChats = new Set(chatIds.filter(id => typeof id === "string" && id.length > 0));
  return changedChats.size ? refreshScheduleDiscoveryInternal(ws, now, forceReview, changedChats) : ws;
}

/** Detect workspace changes without scanning unrelated message histories. */
export function refreshScheduleDiscoveryForWorkspaceChanges(
  previous: Workspace, next: Workspace, now = new Date().toISOString(),
): Workspace {
  const previousSettings = normalizeScheduleDiscovery(previous.scheduleDiscovery).settings;
  const nextSettings = normalizeScheduleDiscovery(next.scheduleDiscovery).settings;
  if (JSON.stringify(previousSettings) !== JSON.stringify(nextSettings)) return refreshScheduleDiscovery(next, now);
  if (previous.chats === next.chats || nextSettings.scope === "disabled") return next;

  const previousChats = new Map(previous.chats.map(chat => [chat.id, chat]));
  const nextIds = new Set(next.chats.map(chat => chat.id));
  if ([...previousChats.keys()].some(id => !nextIds.has(id))) return refreshScheduleDiscovery(next, now);

  const changedChatIds: string[] = [];
  for (const chat of next.chats) {
    const prior = previousChats.get(chat.id);
    if (!prior) {
      changedChatIds.push(chat.id);
      continue;
    }
    const metadataChanged = prior.title !== chat.title || prior.projectId !== chat.projectId ||
      Boolean(prior.archived) !== Boolean(chat.archived) || Boolean(prior.temporary) !== Boolean(chat.temporary);
    let userMessagesChanged = false;
    if (prior.messages !== chat.messages) {
      const before = prior.messages.filter(message => message.role === "user");
      const after = chat.messages.filter(message => message.role === "user");
      userMessagesChanged = before.length !== after.length || before.some((message, index) => message !== after[index]);
    }
    if (metadataChanged || userMessagesChanged) changedChatIds.push(chat.id);
  }
  return changedChatIds.length ? refreshScheduleDiscoveryForChats(next, changedChatIds, now) : next;
}

function refreshScheduleDiscoveryInternal(
  ws: Workspace, now: string, forceReview: boolean, onlyChatIds?: ReadonlySet<string>,
): Workspace {
  const state = normalizeScheduleDiscovery(ws.scheduleDiscovery);
  if (state.settings.scope === "disabled") {
    const next: ScheduleDiscoveryState = {
      ...state, index: [], summaries: [], suggestions: [],
    };
    return JSON.stringify(next) === JSON.stringify(ws.scheduleDiscovery) ? ws : { ...ws, scheduleDiscovery: next };
  }
  const selectedChats = allowedChats(ws, state.settings);
  const selected = new Set(selectedChats.map(chat => chat.id));
  const chatsToScan = onlyChatIds ? selectedChats.filter(chat => onlyChatIds.has(chat.id)) : selectedChats;
  const oldEntries = onlyChatIds ? state.index.filter(entry => onlyChatIds.has(entry.chatId)) : state.index;
  const oldSummaryRows = onlyChatIds ? state.summaries.filter(summary => onlyChatIds.has(summary.chatId)) : state.summaries;
  const old = new Map(oldEntries.map(entry => [entry.chatId + ":" + entry.messageId, entry]));
  const oldSummaries = new Map(oldSummaryRows.map(summary => [summary.chatId, summary]));
  const nextSummaries: ScheduleConversationSummary[] = onlyChatIds
    ? state.summaries.filter(summary => !onlyChatIds.has(summary.chatId) && selected.has(summary.chatId))
    : [];
  let summariesChanged = nextSummaries.length !== state.summaries.length - oldSummaryRows.length;
  const nextIndex: ScheduleIndexEntry[] = onlyChatIds
    ? state.index.filter(entry => !onlyChatIds.has(entry.chatId) && selected.has(entry.chatId))
    : [];
  let changed = false;
  for (const chat of chatsToScan) {
    if (!selected.has(chat.id)) continue;
    for (const message of chat.messages) {
      if (message.role !== "user") continue;
      const key = chat.id + ":" + message.id;
      const hash = fnv1a(message.content);
      const previous = old.get(key);
      if (previous && previous.contentHash === hash && previous.messageAt === message.at && previous.projectId === chat.projectId) {
        nextIndex.push(previous); old.delete(key);
      } else {
        nextIndex.push(indexMessage(chat, message, state.settings.timeZone, now)); old.delete(key); changed = true;
      }
    }
  }
  if (old.size || nextIndex.length !== state.index.length) changed = true;
  nextIndex.splice(20_000, Math.max(0, nextIndex.length - 20_000));
  for (const chat of chatsToScan) {
    const userMessages = chat.messages.filter(message => message.role === "user").slice().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (!userMessages.length) continue;
    const contentHash = fnv1a(userMessages.map(message => [message.id, message.at, message.content].join(":")).join("\n"));
    const previous = oldSummaries.get(chat.id);
    if (previous && previous.contentHash === contentHash && previous.projectId === chat.projectId && previous.chatTitle === chat.title && previous.messageCount === userMessages.length) {
      nextSummaries.push(previous);
      oldSummaries.delete(chat.id);
      continue;
    }
    const recent = userMessages.slice(-5);
    const combined = userMessages.map(message => message.content).join(" ");
    const entityMatches = combined.match(/\b[A-Z][\p{L}\p{N}'’-]+(?:\s+[A-Z][\p{L}\p{N}'’-]+){0,2}\b/gu) ?? [];
    const entities = [...new Set(entityMatches.map(value => cleanText(value, 80)).filter(value => value && !["I", "We", "You", "The", "This", "That", "Today", "Tomorrow"].includes(value)))].slice(0, 16);
    nextSummaries.push({
      chatId: chat.id, projectId: chat.projectId ?? null, chatTitle: cleanText(chat.title, 120), messageCount: userMessages.length,
      firstMessageAt: boundedDate(userMessages[0]?.at) ?? null, lastMessageAt: boundedDate(userMessages.at(-1)?.at) ?? null,
      summary: recent.map(message => cleanText(message.content, 200)).filter(Boolean).join(" · ").slice(0, 1200),
      keywords: terms(combined).slice(0, 24), entities, recentMessageIds: recent.map(message => message.id).slice(-5),
      contentHash, updatedAt: now,
    });
    oldSummaries.delete(chat.id);
    summariesChanged = true;
  }
  if (oldSummaries.size) summariesChanged = true;
  nextSummaries.sort((a, b) => Date.parse(b.lastMessageAt ?? "") - Date.parse(a.lastMessageAt ?? "") || a.chatId.localeCompare(b.chatId));
  nextSummaries.splice(2_000, Math.max(0, nextSummaries.length - 2_000));
  if (summariesChanged || nextSummaries.length !== state.summaries.length) changed = true;
  const candidates = nextIndex.flatMap(entry => entry.candidate ? [{ entry, candidate: entry.candidate }] : []);
  const groups: Array<{ candidate: ScheduleSuggestionCandidate; sources: ScheduleSuggestionSource[] }> = [];
  for (const item of candidates) {
    const words = item.candidate.terms;
    const group = groups.find(group => {
      if (group.candidate.dueAt && item.candidate.dueAt && dateKey(group.candidate.dueAt) !== dateKey(item.candidate.dueAt)) return false;
      return similarity(group.candidate.terms, words) >= 0.55;
    });
    const chat = ws.chats.find(row => row.id === item.entry.chatId);
    const source: ScheduleSuggestionSource = {
      chatId: item.entry.chatId, messageId: item.entry.messageId, chatTitle: cleanText(chat?.title, 100),
      messageAt: item.entry.messageAt, quote: item.candidate.quote, contentHash: item.entry.contentHash,
    };
    if (group) {
      group.sources.push(source);
      if (!group.candidate.dueAt && item.candidate.dueAt) group.candidate = item.candidate;
      if (item.candidate.confidence === "high") group.candidate = { ...group.candidate, confidence: "high" };
    } else groups.push({ candidate: item.candidate, sources: [source] });
  }
  const existing = state.suggestions;
  const activeSources = new Map(nextIndex.flatMap(entry => {
    const chat = ws.chats.find(row => row.id === entry.chatId);
    const message = chat?.messages.find(row => row.id === entry.messageId);
    return message?.role === "user" ? [[entry.chatId + ":" + entry.messageId, { contentHash: entry.contentHash, message }] as const] : [];
  }));
  const isSourceCurrent = (source: ScheduleSuggestionSource) => {
    const current = activeSources.get(source.chatId + ":" + source.messageId);
    if (!current || current.message.at !== source.messageAt) return false;
    if (source.contentHash) return source.contentHash === current.contentHash;
    // Legacy suggestions without hashes survive only if their full bounded quote is unchanged.
    return source.quote === cleanText(current.message.content, 500);
  };
  const suggestions: ScheduleSuggestion[] = [];
  for (const group of groups) {
    const c = group.candidate;
    const key = suggestionKey(c.title, c.dueAt);
    const match = existing.find(item => item.dedupeKey === key || sameCandidate(item, c.dueAt, c.terms));
    const sourceList = [...new Map([...(match?.sources ?? []).filter(isSourceCurrent), ...group.sources].map(source => [source.chatId + ":" + source.messageId, source])).values()].slice(0, 30);
    const duplicateSchedule = ws.schedules.some(job => job.kind === "reminder" && normalise(job.name) === normalise(c.title) &&
      (!c.dueAt || Math.abs(Date.parse(job.nextRunAt) - Date.parse(c.dueAt)) < 10 * 60_000));
    if (duplicateSchedule && !match) continue;
    const status = match?.status === "rejected" || match?.status === "approved" ? match.status :
      match?.status === "snoozed" && match.snoozedUntil && Date.parse(match.snoozedUntil) > Date.parse(now) ? "snoozed" : "pending";
    suggestions.push({
      id: match?.id ?? "suggestion-" + fnv1a(key), dedupeKey: key,
      title: c.title, description: c.description, category: c.category, confidence: c.confidence,
      dateKind: c.dateKind, timeKind: c.timeKind, dueAt: c.dueAt, timeZone: c.timeZone,
      sources: sourceList, status, createdAt: match?.createdAt ?? now, updatedAt: now,
      ...(status === "snoozed" && match?.snoozedUntil ? { snoozedUntil: match.snoozedUntil } : {}),
      ...(match?.scheduleId ? { scheduleId: match.scheduleId } : {}),
    });
  }
  for (const item of existing) {
    if (suggestions.some(next => next.id === item.id)) continue;
    const sources = item.sources.filter(isSourceCurrent);
    // A suggestion with no still-authorized, unchanged source is no longer grounded.
    // Remove it instead of retaining stale private excerpts.
    if (!sources.length) continue;
    if (item.status === "approved" || item.status === "rejected") suggestions.push({ ...item, sources });
    else suggestions.push({ ...item, sources, status: "stale", updatedAt: now });
  }
  const reviewed = forceReview || (!onlyChatIds && (!state.lastReviewedAt || Date.parse(now) - Date.parse(state.lastReviewedAt) >= state.settings.reviewIntervalMinutes * 60_000));
  const next: ScheduleDiscoveryState = {
    ...state,
    settings: state.settings,
    index: nextIndex,
    suggestions: suggestions.slice(-2000),
    summaries: nextSummaries,
    lastIndexedAt: changed ? now : state.lastIndexedAt,
    lastReviewedAt: reviewed ? now : state.lastReviewedAt,
  };
  return JSON.stringify(next) === JSON.stringify(ws.scheduleDiscovery) ? ws : { ...ws, scheduleDiscovery: next };
}

export const SCHEDULE_MODEL_REVIEW_RENEWAL_DAYS = 7;

/** Explicit owner renewal starts a bounded one-week model-review window. */
export function renewScheduleModelReview(ws: Workspace, now: string): Workspace {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) return ws;
  return updateScheduleDiscoverySettings(ws, {
    expiresAt: new Date(nowMs + SCHEDULE_MODEL_REVIEW_RENEWAL_DAYS * 24 * 60 * 60 * 1000).toISOString(),
  });
}

export function updateScheduleDiscoverySettings(ws: Workspace, patch: Partial<ScheduleDiscoverySettings>): Workspace {
  const current = normalizeScheduleDiscovery(ws.scheduleDiscovery);
  const settings: ScheduleDiscoverySettings = {
    ...current.settings, ...patch,
    selectedChatIds: patch.selectedChatIds ?? current.settings.selectedChatIds,
    selectedProjectIds: patch.selectedProjectIds ?? current.settings.selectedProjectIds,
    excludedChatIds: patch.excludedChatIds ?? current.settings.excludedChatIds,
    fallbackModels: patch.fallbackModels ?? current.settings.fallbackModels,
    currentChatId: patch.currentChatId !== undefined ? patch.currentChatId : current.settings.currentChatId,
  };
  const modelChanged = settings.modelAssisted !== current.settings.modelAssisted ||
    settings.modelProvider !== current.settings.modelProvider || settings.modelId !== current.settings.modelId ||
    settings.localOnly !== current.settings.localOnly || settings.expiresAt !== current.settings.expiresAt ||
    settings.reviewIntervalMinutes !== current.settings.reviewIntervalMinutes || JSON.stringify(settings.fallbackModels) !== JSON.stringify(current.settings.fallbackModels);
  return { ...ws, scheduleDiscovery: { ...current, settings, ...(modelChanged ? { modelReviewedFingerprint: null, modelStatus: "idle" as const, modelName: null, modelError: null } : {}) } };
}

export function setScheduleSuggestionStatus(
  ws: Workspace, id: string, status: ScheduleSuggestion["status"], now = new Date().toISOString(), scheduleId?: string, snoozedUntil?: string,
): Workspace {
  const state = normalizeScheduleDiscovery(ws.scheduleDiscovery);
  return {
    ...ws,
    scheduleDiscovery: {
      ...state,
      suggestions: state.suggestions.map(item => item.id !== id ? item : {
        ...item, status, updatedAt: now,
        ...(scheduleId ? { scheduleId } : {}),
        ...(snoozedUntil ? { snoozedUntil } : {}),
      }),
    },
  };
}
