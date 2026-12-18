export const SKILL_CATEGORIES = [
  { id: "cybersecurity", name: "Cybersecurity and Security Operations", subcategories: ["monitoring", "triage", "vulnerability scanning", "report drafting", "threat intelligence", "security browser agents"] },
  { id: "sales", name: "Sales and Revenue", subcategories: ["prospect research", "lead scoring", "outreach drafting", "pipeline tracking", "objection handling", "demo preparation"] },
  { id: "video-image", name: "Video and Image Production", subcategories: ["product shots", "ad creative", "background removal", "photo editing", "image-to-video", "faceless video", "visual QA"] },
  { id: "audio-speech", name: "Audio and Speech", subcategories: ["speech-to-text", "text-to-speech", "live voice", "call transcription"] },
  { id: "browser", name: "Browser and Web Automation", subcategories: ["cloud sessions", "navigation", "form filling", "login flows", "data extraction", "proof capture"] },
  { id: "research", name: "Research and Verification", subcategories: ["web browsing", "fact checking", "structured extraction", "citations", "competitive intelligence"] },
  { id: "code-build", name: "Code and Build", subcategories: ["code editing", "GitHub", "Vercel", "testing", "build verification"] },
  { id: "personal-ops", name: "Personal Operations", subcategories: ["Notion", "email", "calendar", "file storage", "daily command log"] },
  { id: "social", name: "Social Media", subcategories: ["TikTok intake", "Instagram intake", "WhatsApp intake", "content scheduling", "lead qualification"] },
  { id: "finance", name: "Finance and Trading", subcategories: ["market data", "Alpaca", "Coinbase", "deposit tracking", "portfolio monitoring"] },
] as const;

export type SkillCategoryId = typeof SKILL_CATEGORIES[number]["id"];
export type SkillRisk = "low" | "moderate" | "high" | "critical";
export type SkillHealth = "unverified" | "healthy" | "degraded" | "unavailable" | "stale" | "link_only";
export type SkillReviewStatus = "accepted" | "pending" | "rejected";
export type SkillEndpoint =
  | { kind: "link"; url: string }
  | { kind: "mcp"; serverId: string | null; toolName: string | null; documentationUrl?: string }
  | { kind: "http"; url: string; method: "GET" | "POST"; documentationUrl?: string }
  | { kind: "native"; adapterId: "managed-browser"; documentationUrl?: string };

export type SkillRecord = {
  id: string;
  name: string;
  category: SkillCategoryId;
  secondaryCategories: SkillCategoryId[];
  subcategory: string;
  description: string;
  platform: string;
  sourceUrls: string[];
  endpoint: SkillEndpoint;
  requiredCredentials: string[];
  permissionScope: string[];
  risk: SkillRisk;
  costPerCall: { currency: "USD"; amount: number | null; basis: string };
  rateLimit: { requestsPerMinute: number | null; notes: string };
  health: SkillHealth;
  reviewStatus: SkillReviewStatus;
  lastVerifiedAt: string | null;
  fallbackChain: string[];
  enabled: boolean;
  modelRoute: { preferredModel: string | null; useRecoveredFreeModelFallback: boolean };
};

export type SkillCatalog = { version: number; updatedAt: string; skills: SkillRecord[] };

const CATEGORY_IDS = new Set<string>(SKILL_CATEGORIES.map((category) => category.id));
const RISK = new Set<SkillRisk>(["low", "moderate", "high", "critical"]);
const HEALTH = new Set<SkillHealth>(["unverified", "healthy", "degraded", "unavailable", "stale", "link_only"]);
const REVIEW = new Set<SkillReviewStatus>(["accepted", "pending", "rejected"]);
const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
const SCOPE = /^[a-z][a-z0-9:_-]{0,79}$/;
const MAX_SKILLS = 10_000;

function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
function boundedString(value: unknown, max: number, label: string, allowEmpty = false): string {
  if (typeof value !== "string" || value.length > max || (!allowEmpty && !value.trim())) throw new Error(`Invalid ${label}.`);
  return value.trim();
}
function stringList(value: unknown, maxItems: number, maxLength: number, label: string): string[] {
  if (!Array.isArray(value) || value.length > maxItems) throw new Error(`Invalid ${label}.`);
  const result = value.map((item) => boundedString(item, maxLength, label));
  if (new Set(result).size !== result.length) throw new Error(`Duplicate values in ${label}.`);
  return result;
}
function safeUrl(value: unknown, label: string): string {
  const raw = boundedString(value, 2048, label);
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error(`Invalid ${label}.`); }
  if (url.protocol !== "https:" || url.username || url.password) throw new Error(`${label} must be an HTTPS URL without embedded credentials.`);
  return url.toString();
}

export function validateSkillRecord(value: unknown): SkillRecord {
  if (!object(value)) throw new Error("Skill record must be an object.");
  const id = boundedString(value.id, 80, "skill id");
  if (!ID.test(id)) throw new Error("Skill id must be a stable lowercase slug.");
  const category = boundedString(value.category, 40, "category");
  if (!CATEGORY_IDS.has(category)) throw new Error("Unknown Skill Forge category.");
  if (!Array.isArray(value.secondaryCategories) || value.secondaryCategories.length > SKILL_CATEGORIES.length) throw new Error("Invalid secondary categories.");
  const secondaryCategories = [...new Set(value.secondaryCategories.map((item) => boundedString(item, 40, "secondary category")))];
  if (secondaryCategories.some((item) => !CATEGORY_IDS.has(item) || item === category)) throw new Error("Secondary categories must be valid and distinct from the primary category.");
  const endpointValue = value.endpoint;
  if (!object(endpointValue) || !["link", "mcp", "http", "native"].includes(String(endpointValue.kind))) throw new Error("Invalid skill endpoint.");
  let endpoint: SkillEndpoint;
  if (endpointValue.kind === "link") endpoint = { kind: "link", url: safeUrl(endpointValue.url, "endpoint URL") };
  else if (endpointValue.kind === "native") {
    if (endpointValue.adapterId !== "managed-browser") throw new Error("Unknown native adapter binding.");
    endpoint = { kind: "native", adapterId: "managed-browser", ...(endpointValue.documentationUrl ? { documentationUrl: safeUrl(endpointValue.documentationUrl, "native adapter documentation URL") } : {}) };
  } else if (endpointValue.kind === "mcp") {
    const serverId = endpointValue.serverId === null ? null : boundedString(endpointValue.serverId, 100, "MCP server id");
    const toolName = endpointValue.toolName === null ? null : boundedString(endpointValue.toolName, 100, "MCP tool name");
    endpoint = { kind: "mcp", serverId, toolName, ...(endpointValue.documentationUrl ? { documentationUrl: safeUrl(endpointValue.documentationUrl, "MCP documentation URL") } : {}) };
  } else {
    const method = endpointValue.method;
    if (method !== "GET" && method !== "POST") throw new Error("HTTP skill endpoints must use GET or POST.");
    endpoint = { kind: "http", url: safeUrl(endpointValue.url, "endpoint URL"), method, ...(endpointValue.documentationUrl ? { documentationUrl: safeUrl(endpointValue.documentationUrl, "HTTP documentation URL") } : {}) };
  }
  if (!object(value.costPerCall) || value.costPerCall.currency !== "USD" || (value.costPerCall.amount !== null && (typeof value.costPerCall.amount !== "number" || !Number.isFinite(value.costPerCall.amount) || value.costPerCall.amount < 0))) throw new Error("Invalid cost metadata.");
  if (!object(value.rateLimit) || (value.rateLimit.requestsPerMinute !== null && (!Number.isInteger(value.rateLimit.requestsPerMinute) || Number(value.rateLimit.requestsPerMinute) < 1))) throw new Error("Invalid rate limit metadata.");
  if (!object(value.modelRoute) || typeof value.modelRoute.useRecoveredFreeModelFallback !== "boolean" || (value.modelRoute.preferredModel !== null && typeof value.modelRoute.preferredModel !== "string")) throw new Error("Invalid model routing metadata.");
  const requiredCredentials = stringList(value.requiredCredentials, 30, 100, "required credential names");
  const permissionScope = stringList(value.permissionScope, 30, 80, "permission scopes");
  if (permissionScope.some((scope) => !SCOPE.test(scope))) throw new Error("Permission scopes must use safe identifiers.");
  const fallbackChain = stringList(value.fallbackChain, 30, 80, "fallback chain");
  if (fallbackChain.includes(id)) throw new Error("A skill cannot fall back to itself.");
  if (!RISK.has(value.risk as SkillRisk) || !HEALTH.has(value.health as SkillHealth) || !REVIEW.has(value.reviewStatus as SkillReviewStatus)) throw new Error("Invalid risk, health, or review status.");
  const lastVerifiedAt = value.lastVerifiedAt === null ? null : boundedString(value.lastVerifiedAt, 40, "last verification timestamp");
  if (lastVerifiedAt && !Number.isFinite(Date.parse(lastVerifiedAt))) throw new Error("Invalid last verified timestamp.");
  if (typeof value.enabled !== "boolean") throw new Error("Skill enabled state must be explicit.");
  return {
    id, name: boundedString(value.name, 120, "skill name"), category: category as SkillCategoryId, secondaryCategories: secondaryCategories as SkillCategoryId[],
    subcategory: boundedString(value.subcategory, 100, "subcategory"), description: boundedString(value.description, 1000, "skill description"),
    platform: boundedString(value.platform, 120, "external platform"), sourceUrls: stringList(value.sourceUrls, 12, 2048, "source URLs").map((url) => safeUrl(url, "source URL")),
    endpoint, requiredCredentials, permissionScope, risk: value.risk as SkillRisk,
    costPerCall: { currency: "USD", amount: value.costPerCall.amount as number | null, basis: boundedString(value.costPerCall.basis, 240, "cost basis") },
    rateLimit: { requestsPerMinute: value.rateLimit.requestsPerMinute as number | null, notes: boundedString(value.rateLimit.notes, 240, "rate limit notes", true) },
    health: value.health as SkillHealth, reviewStatus: value.reviewStatus as SkillReviewStatus, lastVerifiedAt, fallbackChain, enabled: value.enabled,
    modelRoute: { preferredModel: value.modelRoute.preferredModel === null ? null : boundedString(value.modelRoute.preferredModel, 120, "preferred model"), useRecoveredFreeModelFallback: value.modelRoute.useRecoveredFreeModelFallback },
  };
}

export function parseSkillCatalog(value: unknown): SkillCatalog {
  if (!object(value) || !Number.isSafeInteger(value.version) || Number(value.version) < 1 || !Array.isArray(value.skills) || value.skills.length > MAX_SKILLS) throw new Error("Invalid Skill Forge catalog.");
  const updatedAt = boundedString(value.updatedAt, 40, "catalog timestamp");
  if (!Number.isFinite(Date.parse(updatedAt))) throw new Error("Invalid catalog timestamp.");
  const skills = value.skills.map(validateSkillRecord);
  const ids = new Set<string>();
  for (const skill of skills) {
    if (ids.has(skill.id)) throw new Error(`Duplicate skill id: ${skill.id}.`);
    ids.add(skill.id);
  }
  return { version: Number(value.version), updatedAt, skills };
}

export function canonicalSkillName(name: string): string {
  return name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

/** Merge sources deterministically; the left-most record owns canonical metadata. */
export function dedupeSkillRecords(...groups: readonly SkillRecord[][]): SkillRecord[] {
  const byCanonicalName = new Map<string, SkillRecord>();
  for (const raw of groups.flat()) {
    const record = validateSkillRecord(raw);
    const key = canonicalSkillName(record.name) || record.id;
    const previous = byCanonicalName.get(key);
    if (!previous) { byCanonicalName.set(key, record); continue; }
    const sourceUrls = [...new Set([...previous.sourceUrls, ...record.sourceUrls])].slice(0, 12);
    const secondaryCategories = [...new Set([...previous.secondaryCategories, record.category, ...record.secondaryCategories])].filter((id) => id !== previous.category).slice(0, SKILL_CATEGORIES.length - 1) as SkillCategoryId[];
    byCanonicalName.set(key, { ...previous, sourceUrls, secondaryCategories });
  }
  return [...byCanonicalName.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function skillCategoryForText(text: string): SkillCategoryId {
  const value = text.toLowerCase();
  const rules: Array<[SkillCategoryId, RegExp]> = [
    ["cybersecurity", /security|vulnerab|threat|malware|penetration|soc\b|incident/],
    ["sales", /sales|crm|lead|prospect|outreach|pipeline|deal|objection/],
    ["video-image", /image|photo|visual|video|creative|background removal|product shot/],
    ["audio-speech", /speech|transcri|audio|voice|text.to.speech|stt\b|tts\b/],
    ["browser", /browser|web automation|playwright|selenium|mouse|keyboard/],
    ["code-build", /code|github|vercel|build|test runner|repository/],
    ["personal-ops", /notion|email|calendar|drive|file storage|personal operations/],
    ["social", /social|tiktok|instagram|whatsapp|comment|direct message/],
    ["finance", /finance|trading|market data|alpaca|coinbase|portfolio|crypto/],
    ["research", /research|search|fact check|citation|competitive intelligence|extract/],
  ];
  return rules.find(([, pattern]) => pattern.test(value))?.[0] ?? "research";
}
