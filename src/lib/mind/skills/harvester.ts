import { dedupeSkillRecords, parseSkillCatalog, skillCategoryForText, type SkillCatalog, type SkillRecord } from "./registry.ts";

export const HARVEST_SOURCES = [
  { id: "there-is-an-ai-for-that", name: "There's An AI For That", url: "https://theresanaiforthat.com/" },
  { id: "toolify", name: "Toolify", url: "https://www.toolify.ai/" },
  { id: "top-ai-tools", name: "TopAI.tools", url: "https://topai.tools/" },
  { id: "futurepedia", name: "Futurepedia", url: "https://www.futurepedia.io/" },
  { id: "futuretools", name: "FutureTools", url: "https://www.futuretools.io/" },
  { id: "dang-ai", name: "Dang.ai", url: "https://dang.ai/" },
  { id: "aixploria", name: "Aixploria", url: "https://www.aixploria.com/" },
] as const;

export type HarvestCandidate = { name: string; description: string; url: string; platform: string; category?: string };
export type HarvestSourceResult = { sourceId: string; ok: boolean; count: number; error?: string };
export type HarvestResult = { catalog: SkillCatalog; sources: HarvestSourceResult[]; newSkillIds: string[]; staleSkillIds: string[] };
type FetchResponse = { ok: boolean; status: number; headers?: { get(name: string): string | null }; body?: ReadableStream<Uint8Array> | null; text(): Promise<string> };
type FetchLike = (url: string, init?: RequestInit) => Promise<FetchResponse>;

const MAX_SOURCE_BYTES = 1_000_000;
const MAX_SOURCE_ROWS = 300;
const STALE_AFTER_MS = 45 * 24 * 60 * 60 * 1000;

function exceedsSourceByteLimit(value: string): boolean {
  return value.length > MAX_SOURCE_BYTES || new TextEncoder().encode(value).byteLength > MAX_SOURCE_BYTES;
}

async function readBoundedBody(response: FetchResponse): Promise<string> {
  const declared = Number(response.headers?.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_SOURCE_BYTES) throw new Error("response exceeded 1 MB");
  if (!response.body) {
    const body = await response.text();
    if (exceedsSourceByteLimit(body)) throw new Error("response exceeded 1 MB");
    return body;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let output = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_SOURCE_BYTES) { await reader.cancel(); throw new Error("response exceeded 1 MB"); }
      output += decoder.decode(chunk.value, { stream: true });
    }
    return output + decoder.decode();
  } finally { reader.releaseLock(); }
}

function unescapeHtml(value: string): string {
  return value.replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Math.min(0x10ffff, Number(code))));
}
function plainText(value: string): string {
  return unescapeHtml(value.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).slice(0, 1000);
}
function safeCandidateUrl(value: unknown, baseUrl: string): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim(), baseUrl);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.toString();
  } catch { return null; }
}
function candidateFrom(value: unknown, platform: string, baseUrl: string): HarvestCandidate | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const nameValue = row.name ?? row.title ?? row.tool_name ?? row.product_name;
  const descriptionValue = row.description ?? row.summary ?? row.tagline ?? row.excerpt ?? "Listed tool; capability details require review.";
  const urlValue = row.url ?? row.website ?? row.link ?? row.href ?? row.website_url;
  if (typeof nameValue !== "string" || !nameValue.trim()) return null;
  const url = safeCandidateUrl(urlValue, baseUrl);
  if (!url) return null;
  return {
    name: plainText(nameValue).slice(0, 120), description: plainText(typeof descriptionValue === "string" ? descriptionValue : "Listed tool; capability details require review."),
    url, platform, ...(typeof row.category === "string" ? { category: plainText(row.category).slice(0, 100) } : {}),
  };
}

function parseJsonRows(raw: string, platform: string, baseUrl: string): HarvestCandidate[] {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  const rows = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object"
    ? ["tools", "items", "products", "results", "data"].map((key) => (parsed as Record<string, unknown>)[key]).find(Array.isArray) ?? [] : [];
  return (rows as unknown[]).slice(0, MAX_SOURCE_ROWS).flatMap((row) => {
    const candidate = candidateFrom(row, platform, baseUrl);
    return candidate ? [candidate] : [];
  });
}

function parseCsvRows(raw: string, platform: string, baseUrl: string): HarvestCandidate[] {
  const lines = raw.split(/\r?\n/).filter(Boolean).slice(0, MAX_SOURCE_ROWS + 1);
  if (lines.length < 2) return [];
  const split = (line: string) => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((cell) => cell.trim().replace(/^"|"$/g, "").replace(/""/g, '"'));
  const headers = split(lines[0]!).map((cell) => cell.toLowerCase().replace(/[^a-z0-9]+/g, ""));
  const rows = lines.slice(1).map((line) => Object.fromEntries(split(line).map((cell, i) => [headers[i] ?? "", cell])));
  return rows.flatMap((row) => {
    const candidate = candidateFrom({ name: row.name ?? row.title ?? row.toolname, description: row.description ?? row.summary, url: row.url ?? row.website ?? row.link, category: row.category }, platform, baseUrl);
    return candidate ? [candidate] : [];
  });
}

function parseHtmlRows(raw: string, platform: string, baseUrl: string): HarvestCandidate[] {
  const blocks = raw.match(/<article\b[^>]*>[\s\S]*?<\/article\s*>/gi) ?? [];
  const candidateBlocks = blocks.length ? blocks : (raw.match(/<a\b[^>]*>[\s\S]*?<\/a\s*>/gi) ?? []);
  const rows: HarvestCandidate[] = [];
  for (const block of candidateBlocks.slice(0, MAX_SOURCE_ROWS)) {
    const href = /\bhref\s*=\s*(["'])(.*?)\1/i.exec(block)?.[2];
    const explicitName = /\bdata-(?:tool-)?name\s*=\s*(["'])(.*?)\1/i.exec(block)?.[2];
    const title = /<(?:h[1-6]|title)\b[^>]*>([\s\S]*?)<\/(?:h[1-6]|title)\s*>/i.exec(block)?.[1];
    const name = explicitName ?? title ?? plainText(block);
    if (!href || !name) continue;
    const url = safeCandidateUrl(href, baseUrl);
    if (!url) continue;
    const description = /\bdata-description\s*=\s*(["'])(.*?)\1/i.exec(block)?.[2]
      ?? /<p\b[^>]*>([\s\S]*?)<\/p\s*>/i.exec(block)?.[1] ?? "Listed tool; capability details require review.";
    rows.push({ name: plainText(name).slice(0, 120), description: plainText(description), url, platform });
  }
  return rows;
}

/** Normalize JSON arrays/objects, CSV listings, and semantic HTML directory cards. */
export function normalizeDirectoryListing(input: { sourceId: string; platform: string; sourceUrl: string; contentType?: string | null; body: string }): SkillRecord[] {
  if (exceedsSourceByteLimit(input.body)) throw new Error("Directory response exceeded the 1 MB catalog limit.");
  const contentType = (input.contentType ?? "").toLowerCase();
  const trimmed = input.body.trimStart();
  const format = contentType.includes("json") || trimmed.startsWith("{") || trimmed.startsWith("[") ? "json"
    : contentType.includes("csv") || /\.csv(?:\?|$)/i.test(input.sourceUrl) ? "csv" : "html";
  const candidates = format === "json" ? parseJsonRows(input.body, input.platform, input.sourceUrl)
    : format === "csv" ? parseCsvRows(input.body, input.platform, input.sourceUrl)
      : parseHtmlRows(input.body, input.platform, input.sourceUrl);
  return candidates.filter((candidate) => !/\b(?:music|song|songs|beat making|soundtrack|melody|music composition)\b/i.test(`${candidate.name} ${candidate.description}`)).map((candidate, index): SkillRecord => {
    const category = skillCategoryForText(`${candidate.category ?? ""} ${candidate.name} ${candidate.description}`);
    const id = candidate.name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 62) || `${input.sourceId}-${index + 1}`;
    return {
      id, name: candidate.name, category, secondaryCategories: [], subcategory: candidate.category ?? "review later",
      description: `I found ${candidate.name} in ${candidate.platform}; I need to review its real integration and permissions before using it. ${candidate.description}`.slice(0, 1000),
      platform: candidate.platform, sourceUrls: [candidate.url], endpoint: { kind: "link", url: candidate.url },
      requiredCredentials: [], permissionScope: ["integration:invoke"], risk: "high",
      costPerCall: { currency: "USD", amount: null, basis: "Unknown; review official pricing before connecting." },
      rateLimit: { requestsPerMinute: null, notes: "Not verified; review official limits before connecting." },
      health: "unverified", reviewStatus: "pending", lastVerifiedAt: null, fallbackChain: [], enabled: false,
      modelRoute: { preferredModel: null, useRecoveredFreeModelFallback: true },
    };
  });
}

/** Fetches only fixed public directories, with no credentials, no redirects, a timeout, and a response cap. */
export async function harvestSkillDirectories(input: { current: SkillCatalog; fetch?: FetchLike; now?: string; timeoutMs?: number }): Promise<HarvestResult> {
  const current = parseSkillCatalog(input.current);
  const fetchImpl = input.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const now = input.now ?? new Date().toISOString();
  const harvested: SkillRecord[][] = [];
  const sources: HarvestSourceResult[] = [];
  for (const source of HARVEST_SOURCES) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, Math.min(input.timeoutMs ?? 8000, 15000)));
    try {
      const response = await fetchImpl(source.url, { method: "GET", redirect: "error", signal: controller.signal, headers: { accept: "text/html,application/json;q=0.9,text/csv;q=0.8" } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await readBoundedBody(response);
      const records = normalizeDirectoryListing({ sourceId: source.id, platform: source.name, sourceUrl: source.url, contentType: response.headers?.get("content-type"), body });
      harvested.push(records);
      sources.push({ sourceId: source.id, ok: true, count: records.length });
    } catch (error) {
      sources.push({ sourceId: source.id, ok: false, count: 0, error: (error instanceof Error ? error.message : String(error)).slice(0, 180) });
    } finally { clearTimeout(timer); }
  }
  const priorIds = new Set(current.skills.map((skill) => skill.id));
  const cutoff = Date.parse(now) - STALE_AFTER_MS;
  const skills = dedupeSkillRecords(current.skills, ...harvested).map((skill) => {
    const verified = skill.lastVerifiedAt ? Date.parse(skill.lastVerifiedAt) : Number.NaN;
    return skill.health !== "link_only" && Number.isFinite(verified) && verified < cutoff ? { ...skill, health: "stale" as const } : skill;
  });
  const newSkillIds = skills.filter((skill) => !priorIds.has(skill.id)).map((skill) => skill.id);
  const staleSkillIds = skills.filter((skill) => skill.health === "stale").map((skill) => skill.id);
  return { catalog: { version: current.version + 1, updatedAt: now, skills }, sources, newSkillIds, staleSkillIds };
}

/** Catalog diff is metadata-only. A listing never proves an API works or that its free tier is still available. */
export function catalogChanges(previous: SkillCatalog, next: SkillCatalog) {
  const before = new Map(previous.skills.map((skill) => [skill.id, skill]));
  const after = new Map(next.skills.map((skill) => [skill.id, skill]));
  const changed = next.skills.filter((skill) => before.has(skill.id) && JSON.stringify(before.get(skill.id)) !== JSON.stringify(skill));
  const flags: Record<string, Array<"pricing_or_free_tier" | "rate_limit" | "api_or_endpoint" | "credentials">> = {};
  for (const skill of changed) {
    const old = before.get(skill.id)!;
    const reasons: Array<"pricing_or_free_tier" | "rate_limit" | "api_or_endpoint" | "credentials"> = [];
    if (JSON.stringify(old.costPerCall) !== JSON.stringify(skill.costPerCall)) reasons.push("pricing_or_free_tier");
    if (JSON.stringify(old.rateLimit) !== JSON.stringify(skill.rateLimit)) reasons.push("rate_limit");
    if (JSON.stringify(old.endpoint) !== JSON.stringify(skill.endpoint)) reasons.push("api_or_endpoint");
    if (JSON.stringify(old.requiredCredentials) !== JSON.stringify(skill.requiredCredentials)) reasons.push("credentials");
    if (reasons.length) flags[skill.id] = reasons;
  }
  return {
    added: next.skills.filter((skill) => !before.has(skill.id)).map((skill) => skill.id),
    removed: previous.skills.filter((skill) => !after.has(skill.id)).map((skill) => skill.id),
    changed: changed.map((skill) => skill.id),
    flags,
  };
}
