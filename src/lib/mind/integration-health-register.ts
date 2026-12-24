/**
 * Living integration health register.
 *
 * Separates five sequential facts for every integration:
 *   implemented  -> an adapter/routes exist in this repository
 *   configured   -> the required server-side setting or saved credential exists
 *   authenticated-> the provider accepted the credential at a recorded check
 *   tested       -> an explicit test/probe succeeded (unit, e2e or live check)
 *   operational  -> a bounded real operation succeeded recently and the
 *                   integration is still authenticated
 *
 * A level is only "proven" when its own evidence is present. A missing piece of
 * evidence is "unknown"; explicit negative evidence is "unproven". Higher
 * levels are never inferred from lower ones: a saved authorization is not a
 * successful operation, and an implemented adapter is not a working connection.
 *
 * Output is deliberately secret-free. Only bounded, sanitized labels and
 * boolean facts cross this module's boundary; tokens, ciphertexts, headers,
 * cookies and environment values are never accepted into a row.
 */

import { replaceControlChars } from "./control-chars.ts";

export const INTEGRATION_HEALTH_LEVELS = [
  "implemented",
  "configured",
  "authenticated",
  "tested",
  "operational",
] as const;

export type IntegrationHealthLevel = (typeof INTEGRATION_HEALTH_LEVELS)[number];
export type LevelEvidence = "proven" | "unproven" | "unknown";
export type IntegrationKind =
  | "oauth-connector"
  | "model-provider"
  | "mcp"
  | "gmail-adapter"
  | "browser"
  | "openclaw-bridge"
  | "custom-connection"
  | "research-search"
  | "media-storage"
  | "github-watch"
  | "voice"
  | "vision"
  | "nuance"
  | "paperclip-bridge"
  | "notification"
  | "media-generation"
  | "notion-turn"
  | "kimi-catalog"
  | "process-wide-breaker";

export type IntegrationCatalogueEntry = {
  id: string;
  label: string;
  kind: IntegrationKind;
  /** Repository-relative adapter files that implement this integration. */
  evidence: readonly string[];
  /** Documentation path that explains setup and honesty boundaries. */
  docs?: string;
  /** Where the connection lives, for operator orientation. Fixed, not caller input. */
  surface: string;
};

/**
 * Every integration surface the codebase actually implements. Order is stable
 * so reports diff cleanly. An entry here proves only "implemented".
 */
export const INTEGRATION_CATALOGUE: readonly IntegrationCatalogueEntry[] = [
  { id: "oauth:notion", label: "Notion", kind: "oauth-connector", surface: "OAuth · dedicated routes", docs: "docs/INTEGRATIONS.md", evidence: ["src/lib/mind/connectors/providers.ts", "src/lib/mind/connectors/notion-oauth.ts", "src/lib/mind/notion.ts", "src/routes/api/mind/oauth/notion/status.ts"] },
  { id: "oauth:gmail", label: "Gmail", kind: "oauth-connector", surface: "OAuth · dynamic connector routes", docs: "docs/GMAIL_MULTI_ACCOUNT.md", evidence: ["src/lib/mind/connectors/providers.ts", "src/lib/mind/connectors/oauth-provider.ts", "src/routes/api/mind/oauth/$connector/status.ts"] },
  { id: "oauth:youtube", label: "YouTube", kind: "oauth-connector", surface: "OAuth · dynamic connector routes", evidence: ["src/lib/mind/connectors/providers.ts", "src/lib/mind/native-connector-read.server.ts"] },
  { id: "oauth:google_calendar", label: "Google Calendar", kind: "oauth-connector", surface: "OAuth · dynamic connector routes", evidence: ["src/lib/mind/connectors/providers.ts", "src/lib/mind/native-connector-read.server.ts"] },
  { id: "oauth:google_drive", label: "Google Drive", kind: "oauth-connector", surface: "OAuth · dynamic connector routes", evidence: ["src/lib/mind/connectors/providers.ts", "src/lib/mind/connectors/drive-token.ts", "src/routes/api/mind/oauth/$connector/status.ts"] },
  { id: "oauth:slack", label: "Slack", kind: "oauth-connector", surface: "OAuth · authorization only", evidence: ["src/lib/mind/connectors/providers.ts"] },
  { id: "oauth:github", label: "GitHub", kind: "oauth-connector", surface: "OAuth · identity check", evidence: ["src/lib/mind/connectors/providers.ts", "src/lib/mind/connectors/github-identity.ts", "src/routes/api/mind/oauth/$connector/status.ts"] },
  { id: "oauth:vercel", label: "Vercel", kind: "oauth-connector", surface: "OAuth · MCP credential delegation", evidence: ["src/lib/mind/connectors/providers.ts", "src/lib/mind/connectors/vercel-mcp.ts"] },
  { id: "oauth:hyperbrowser", label: "Hyperbrowser", kind: "oauth-connector", surface: "OAuth · hosted MCP & cloud browser", evidence: ["src/lib/mind/connectors/providers.ts", "src/lib/mind/connectors/hyperbrowser-mcp.ts"] },
  { id: "gmail:fleet-adapter", label: "Gmail fleet adapter", kind: "gmail-adapter", surface: "Fleet read/send · owner approved", evidence: ["src/lib/mind/fleet-gmail.ts", "src/lib/mind/fleet-external.ts"] },
  { id: "provider:grok", label: "xAI / Grok", kind: "model-provider", surface: "Model provider", evidence: ["src/lib/mind/xai-adapter.ts", "src/lib/mind/provider-call.ts", "src/lib/mind/provider-lifecycle.ts"] },
  { id: "provider:gemini", label: "Gemini", kind: "model-provider", surface: "Model provider", evidence: ["src/lib/mind/provider-call.ts", "src/lib/mind/environment-model-catalog.server.ts"] },
  { id: "provider:openrouter", label: "OpenRouter", kind: "model-provider", surface: "Model provider · free models only", evidence: ["src/lib/mind/provider-call.ts", "src/lib/mind/provider-catalog.ts"] },
  { id: "provider:openai", label: "OpenAI", kind: "model-provider", surface: "Model provider", evidence: ["src/lib/mind/provider-call.ts", "src/lib/mind/ai-provider-native.ts", "src/lib/mind/environment-model-catalog.server.ts"] },
  { id: "provider:anthropic", label: "Anthropic", kind: "model-provider", surface: "Model provider", evidence: ["src/lib/mind/provider-call.ts", "src/lib/mind/ai-provider-native.ts", "src/lib/mind/environment-model-catalog.server.ts"] },
  { id: "provider:groq", label: "Groq", kind: "model-provider", surface: "Model provider", evidence: ["src/lib/mind/ai-provider-native.ts", "src/lib/mind/environment-model-catalog.server.ts", "src/lib/mind/provider-lifecycle.ts"] },
  { id: "provider:custom", label: "Custom OpenAI-compatible providers", kind: "model-provider", surface: "Owner-saved encrypted connection", evidence: ["src/lib/mind/ai-provider-config.server.ts", "src/lib/mind/provider-inventory.ts"] },
  { id: "provider:ollama", label: "Local runner (Ollama)", kind: "model-provider", surface: "Local model runner", evidence: ["src/lib/mind/provider-call.ts", "src/lib/mind/model-consult.ts"] },
  { id: "mcp:registry", label: "MCP registry (HTTP/command)", kind: "mcp", surface: "Owner MCP registry · SSRF pinned", evidence: ["src/lib/mind/mcp/registry.ts", "src/lib/mind/mcp/http-dns-pin.ts", "src/lib/mind/mcp/call-contract.ts"] },
  { id: "mcp:builtin", label: "Built-in MCP server", kind: "mcp", surface: "Built-in MCP tools", evidence: ["src/lib/mind/mcp/builtin-server.ts", "src/lib/mind/mcp/tools.ts"] },
  { id: "mcp:connected", label: "Connected MCP connections", kind: "mcp", surface: "Owner-saved MCP connections", evidence: ["src/lib/mind/connected-mcp.server.ts", "src/lib/mind/custom-connection.ts"] },
  { id: "custom:connection", label: "Custom connection (registry/API)", kind: "custom-connection", surface: "Owner custom connection · reviewed origin", evidence: ["src/lib/mind/custom-connection.ts", "src/lib/mind/connector-catalog.server.ts"] },
  { id: "browser:managed", label: "Managed local browser", kind: "browser", surface: "Browser worker · read-only by default", evidence: ["src/lib/mind/managed-browser.server.ts", "src/lib/mind/browser-permissions.ts", "scripts/managed-browser/server.mjs"] },
  { id: "openclaw:local-bridge", label: "OpenClaw local bridge", kind: "openclaw-bridge", surface: "Loopback bridge · local gateway", docs: "docs/integrations/openclaw-local.md", evidence: ["scripts/openclaw-local-bridge.mjs", "src/lib/mind/github-repository-watch.server.ts"] },
  { id: "research:search", label: "Research web search", kind: "research-search", surface: "Configured search or xAI web search · owner approved", evidence: ["src/lib/mind/research-service.server.ts", "src/lib/mind/research.ts", "src/lib/mind/xai-search.ts"] },
  { id: "media:storage", label: "Media storage rotation", kind: "media-storage", surface: "Google Drive · Dropbox · OneDrive (never deletes)", evidence: ["src/lib/mind/media/storage/rotation.ts", "src/lib/mind/media/storage/credentials.ts", "src/lib/mind/media/storage/providers/google-drive.ts", "src/lib/mind/media/storage/providers/dropbox.ts", "src/lib/mind/media/storage/providers/onedrive.ts"] },
  { id: "media:generation", label: "xAI media generation", kind: "media-generation", surface: "xAI Grok Imagine images and video · owner spend-gated", evidence: ["src/lib/mind/media/imagine.ts", "src/lib/mind/media/video.ts"], docs: "docs/integrations/resilience.md" },
  { id: "github:repository-watch", label: "GitHub repository watch", kind: "github-watch", surface: "Public GitHub API · rate-limit aware", evidence: ["src/lib/mind/github-repository-watch.server.ts"] },
  { id: "github:skill-source", label: "GitHub skill sources", kind: "github-watch", surface: "Public GitHub API · pinned commit, license checked", evidence: ["src/lib/mind/skill-upstream.server.ts"] },
  { id: "paperclip:snapshot", label: "Paperclip bridge", kind: "paperclip-bridge", surface: "Owner-bound Paperclip API · read-only health, agents, runs", evidence: ["src/lib/mind/paperclip-bridge.server.ts"], docs: "docs/integrations/resilience.md" },
  { id: "notion:turn", label: "Built-in Notion read and append", kind: "notion-turn", surface: "Owner Notion API · read/search/confirmed append", evidence: ["src/lib/mind/notion.ts"], docs: "docs/integrations/resilience.md" },
  { id: "notification:delivery", label: "Workspace notifications", kind: "notification", surface: "Resend email and browser push services · concealed text only", evidence: ["src/lib/mind/notification-transports.server.ts"], docs: "docs/integrations/resilience.md" },
  { id: "voice:xai", label: "xAI voice and speech", kind: "voice", surface: "Server-side speech · realtime client secret", evidence: ["src/lib/mind/voice/client-secret.ts", "src/lib/mind/voice/http.server.ts", "src/lib/mind/voice/call.server.ts"] },
  { id: "vision:analysis", label: "Vision analysis", kind: "vision", surface: "OpenAI image analysis · xAI screenshot reader", evidence: ["src/lib/mind/image-analyze.ts", "src/lib/mind/image-analysis-dispatch.server.ts", "src/lib/mind/pc-vision.server.ts", "src/lib/mind/adrian-pc.server.ts"] },
  { id: "nuance:live", label: "Nuance live video", kind: "nuance", surface: "Nuance session mint · active-call and usage reads", evidence: ["src/lib/mind/nuance-live.ts", "src/lib/mind/nuance-live.server.ts"] },
  { id: "kimi:catalog", label: "Kimi plugin catalogue", kind: "kimi-catalog", surface: "Kimi Code plugin marketplace · owner token only", evidence: ["src/lib/mind/kimi/plugin-catalog.server.ts"], docs: "docs/integrations/resilience.md" },
];

export type IntegrationEvidenceInput = {
  /** True when the adapter files exist in this checkout. Defaults to true. */
  implemented?: boolean | null;
  /** True when required server settings or a saved credential are present. */
  configured?: boolean | null;
  /** True only when the provider accepted the credential at a recorded check. */
  authenticated?: boolean | null;
  /** True only when an explicit test/probe succeeded. */
  tested?: boolean | null;
  /** True only when a bounded real operation succeeded recently. */
  operational?: boolean | null;
  /** ISO timestamp of the most recent recorded success, if any. */
  lastSuccessAt?: string | null;
  /** Sanitized, secret-free note for the operator. */
  note?: string | null;
};

export type IntegrationHealthRow = {
  id: string;
  label: string;
  kind: IntegrationKind;
  surface: string;
  levels: Record<IntegrationHealthLevel, LevelEvidence>;
  /** Highest sequential level whose evidence is proven. */
  reached: IntegrationHealthLevel | null;
  /** First level that is not proven, or null when operational. */
  blockedAt: IntegrationHealthLevel | null;
  summary: string;
  note: string | null;
  lastSuccessAt: string | null;
  docs: string | null;
  evidence: string[];
};

export type IntegrationHealthRegister = {
  generatedAt: string;
  levels: readonly IntegrationHealthLevel[];
  freshnessWindowMs: number;
  rows: IntegrationHealthRow[];
  /** Counts by highest reached level, plus "none" for rows with nothing proven. */
  counts: Record<IntegrationHealthLevel | "none", number>;
  /** Rows whose latest evidence is older than the freshness window. */
  stale: string[];
};

const DEFAULT_FRESHNESS_WINDOW_MS = 24 * 60 * 60 * 1000;
const NOTE_LIMIT = 400;

const SUMMARY_BY_LEVEL: Record<IntegrationHealthLevel, string> = {
  implemented: "Adapter exists in this repository. No configuration, authorization or test evidence is recorded.",
  configured: "Configuration or a saved credential is present. Authorization has not been verified.",
  authenticated: "The provider accepted the credential at a recorded check. No recent successful operation is recorded.",
  tested: "An explicit test or probe succeeded. Live operational use is not proven.",
  operational: "A bounded real operation succeeded within the freshness window and authorization remains recorded."
};

function evidence(value: unknown): LevelEvidence {
  if (value === true) return "proven";
  if (value === false) return "unproven";
  return "unknown";
}

/**
 * Remove secret-shaped material from operator notes. Notes are supplied by
 * callers and may accidentally contain an authorization header, a cookie, a
 * token, or a key=value credential. Everything that looks like a credential is
 * replaced with a fixed marker before truncation.
 */
export function redactNoteSecrets(value: string): string {
  let out = value;
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]");
  out = out.replace(/\b(?:authorization|proxy-authorization|cookie|set-cookie)\s*[:=]\s*[^\s,;]+/gi, "$1: [redacted]");
  out = out.replace(/\b(?:client_secret|client_id|access_token|refresh_token|api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,;&]+/gi, "$1=[redacted]");
  // Long high-entropy runs (JWT segments, Google tokens, hex secrets).
  out = out.replace(/\b[A-Za-z0-9_-]{24,}\b/g, (token) =>
    /[0-9]/.test(token) && /[A-Za-z]/.test(token) ? "[redacted]" : token);
  return out;
}

function sanitizeNote(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = replaceControlChars(redactNoteSecrets(value), " ", { keepWhitespace: false }).replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, NOTE_LIMIT) : null;
}

function validTimestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function copyCatalogue(): IntegrationCatalogueEntry[] {
  return INTEGRATION_CATALOGUE.map((entry) => ({ ...entry, evidence: [...entry.evidence] }));
}

export function integrationCatalogue(): IntegrationCatalogueEntry[] {
  return copyCatalogue();
}

/**
 * Compute sequential levels for one integration. Operational also requires a
 * success timestamp within the freshness window: an old success is evidence
 * that is stale, not that the integration works today.
 */
export function integrationHealthRow(
  entry: IntegrationCatalogueEntry,
  input: IntegrationEvidenceInput = {},
  options: { now?: number; freshnessWindowMs?: number } = {},
): IntegrationHealthRow {
  const now = options.now ?? Date.now();
  const freshnessWindowMs = options.freshnessWindowMs ?? DEFAULT_FRESHNESS_WINDOW_MS;
  const lastSuccessAt = validTimestamp(input.lastSuccessAt);
  const freshSuccess = lastSuccessAt !== null && now - Date.parse(lastSuccessAt) <= freshnessWindowMs && Date.parse(lastSuccessAt) <= now;

  // Operational is only proven when both a success claim and a fresh success
  // timestamp are present. A claim without fresh evidence is "unknown", never
  // a negative result and never promoted.
  const operationalClaim: unknown = input.operational === true
    ? (freshSuccess ? true : lastSuccessAt !== null ? false : undefined)
    : input.operational;

  const raw: Record<IntegrationHealthLevel, unknown> = {
    implemented: input.implemented === undefined ? true : input.implemented,
    configured: input.configured,
    authenticated: input.authenticated,
    tested: input.tested,
    operational: operationalClaim,
  };

  const levels = {} as Record<IntegrationHealthLevel, LevelEvidence>;
  let reached: IntegrationHealthLevel | null = null;
  let blockedAt: IntegrationHealthLevel | null = null;

  for (const level of INTEGRATION_HEALTH_LEVELS) {
    const state = evidence(raw[level]);
    // A higher level can never be proven while a lower level is unproven or
    // unknown. Positive claims above a gap are downgraded to "unknown".
    const gated: LevelEvidence = blockedAt !== null && state === "proven" ? "unknown" : state;
    levels[level] = gated;
    if (blockedAt === null) {
      if (gated === "proven") reached = level;
      else blockedAt = level;
    }
  }

  let summary = reached ? SUMMARY_BY_LEVEL[reached] : "No implementation evidence is recorded for this entry.";
  if (input.operational === true && !freshSuccess && lastSuccessAt) {
    summary = `A previous operation succeeded but its evidence is older than the freshness window. ${summary}`;
  }

  return {
    id: entry.id,
    label: entry.label,
    kind: entry.kind,
    surface: entry.surface,
    levels,
    reached,
    blockedAt,
    summary,
    note: sanitizeNote(input.note),
    lastSuccessAt,
    docs: entry.docs ?? null,
    evidence: [...entry.evidence],
  };
}

/**
 * Build the full register from per-integration evidence keyed by catalogue id.
 * Unknown ids in the evidence map are ignored rather than invented as rows.
 */
export function buildIntegrationHealthRegister(input: {
  evidence?: Record<string, IntegrationEvidenceInput>;
  now?: number;
  freshnessWindowMs?: number;
} = {}): IntegrationHealthRegister {
  const now = input.now ?? Date.now();
  const freshnessWindowMs = input.freshnessWindowMs ?? DEFAULT_FRESHNESS_WINDOW_MS;
  const supplied = input.evidence ?? {};
  const rows = INTEGRATION_CATALOGUE.map((entry) =>
    integrationHealthRow(entry, supplied[entry.id] ?? {}, { now, freshnessWindowMs }));
  const counts: Record<IntegrationHealthLevel | "none", number> = {
    implemented: 0, configured: 0, authenticated: 0, tested: 0, operational: 0, none: 0,
  };
  for (const row of rows) counts[row.reached ?? "none"] += 1;
  const stale = rows
    .filter((row) => row.lastSuccessAt !== null && now - Date.parse(row.lastSuccessAt) > freshnessWindowMs)
    .map((row) => row.id);
  return {
    generatedAt: new Date(now).toISOString(),
    levels: INTEGRATION_HEALTH_LEVELS,
    freshnessWindowMs,
    rows,
    counts,
    stale,
  };
}

const LEVEL_RANK: Record<IntegrationHealthLevel, number> = {
  implemented: 1, configured: 2, authenticated: 3, tested: 4, operational: 5,
};

/** Minimal shape of an existing OAuth status payload (connection-board / service-board-status). */
export type SavedGrantStatus = {
  state: string;
  detail?: string;
  authorization?: "saved" | "expired";
  recovery?: { status: string } | null;
};

/**
 * Map an existing OAuth connection status into register evidence without
 * inventing stronger claims than the status payload supports.
 *
 * - not_configured           -> configured unproven
 * - connected + no problem   -> configured proven, authenticated unknown unless a
 *                               caller also supplies provider-verified evidence
 * - expired / reconnect      -> configured proven, authenticated unproven
 * - one connection per owner -> the grant is a single authorization; it never
 *                               proves a test or a recent operation by itself
 */
export function evidenceFromGrantStatus(
  status: SavedGrantStatus | null | undefined,
  extra: IntegrationEvidenceInput = {},
): IntegrationEvidenceInput {
  if (!status) return { configured: null, authenticated: null, ...extra };
  const configured = status.state !== "not_configured";
  const problem = status.authorization === "expired"
    || status.recovery?.status === "reconnect_required"
    || status.recovery?.status === "revocation_unknown";
  const saved = status.state === "connected";
  const note = status.recovery?.status
    ? `Recorded recovery status: ${status.recovery.status}.`
    : status.authorization === "expired"
      ? "Saved access token expiry is recorded. Reconnect is required before an operation."
      : status.state === "not_configured"
        ? "Server OAuth settings are not configured. Nothing was connected."
        : status.state === "not_connected"
          ? "No saved authorization. Nothing is connected."
          : "Authorization saved. A saved authorization is not a successful operation.";
  return {
    ...extra,
    configured: configured === false ? false : extra.configured ?? configured,
    // A saved grant proves a credential exists, not that the provider accepts it today.
    // A recorded expiry or reconnect/revocation problem is a negative authentication result.
    authenticated: problem ? false : saved ? (extra.authenticated ?? null) : (extra.authenticated ?? null),
    note: extra.note ?? note,
  };
}

/**
 * Merge several evidence fragments for one integration. Positive evidence
 * wins only when no fragment explicitly negates the same level.
 */
export function mergeIntegrationEvidence(...fragments: IntegrationEvidenceInput[]): IntegrationEvidenceInput {
  const out: IntegrationEvidenceInput = {};
  for (const fragment of fragments) {
    for (const key of ["implemented", "configured", "authenticated", "tested", "operational"] as const) {
      const next = fragment[key];
      if (next === undefined) continue;
      if (out[key] === false) continue;
      if (next === false) { out[key] = false; continue; }
      if (next === true) { out[key] = true; continue; }
      if (out[key] === undefined) out[key] = null;
    }
    const success = validTimestamp(fragment.lastSuccessAt);
    if (success && (!out.lastSuccessAt || Date.parse(success) > Date.parse(out.lastSuccessAt))) out.lastSuccessAt = success;
    if (fragment.note) out.note = fragment.note;
  }
  return out;
}

/** True only when the row's evidence proves at least the requested level. */
export function integrationAtLeast(row: IntegrationHealthRow, level: IntegrationHealthLevel): boolean {
  return row.reached !== null && LEVEL_RANK[row.reached] >= LEVEL_RANK[level];
}

/** Compact one-line-per-row text report; secret-free and stable for diffs. */
export function integrationHealthMarkdown(register: IntegrationHealthRegister): string {
  const lines = [
    "# Integration health register",
    "",
    `Generated: ${register.generatedAt}`,
    "",
    "Levels are sequential: implemented → configured → authenticated → tested → operational.",
    "A saved authorization is not a successful operation; a passed test is not continuous availability.",
    "",
    `Counts: ${register.levels.map((level) => `${level}=${register.counts[level]}`).join(" · ")} · none=${register.counts.none}`,
    register.stale.length ? `Stale: ${register.stale.join(", ")}` : "Stale: none",
    "",
    "| Integration | Kind | Reached | Next unproven | Note |",
    "|---|---|---|---|---|",
  ];
  for (const row of register.rows) {
    const note = row.note ? row.note.replace(/\|/g, "\\|") : (row.summary.replace(/\|/g, "\\|"));
    lines.push(`| ${row.label} (${row.id}) | ${row.kind} | ${row.reached ?? "none"} | ${row.blockedAt ?? "—"} | ${note} |`);
  }
  return lines.join("\n") + "\n";
}
