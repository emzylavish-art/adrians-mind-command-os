/**
 * Honest UI failure states already defined in this app.
 * Messages match server/client copy in turn.server, server.ts, policy, fleet, and live-turn.
 * Banner 5 (mcp_tool_failed) matches the MCP integration copy in mcp.ts / mcp/registry.ts / mcp/tools.ts
 * (status "error", ok false, "Nothing was called." / "Nothing was invented.").
 * Top-5 gap kinds reuse CHAT_TIMEOUT_REPLY / CHAT_DISCONNECT_REPLY, auth, and provider-call copy.
 * Banner 4 (image_generation_failed) mirrors media-lane mapImagineHttpError copy (harden.ts);
 * media keeps request/HTTP mapping — this module only classifies and banners that copy.
 * H22: intentional user Stop (STOPPED_REPLY) is classified as user_stopped — not chat_failed,
 * and must not paint the red failure banner (see shouldShowFailureBanner / classifyHonestTurnOutcome).
 * H24/H25: ServiceBoard OAuth connect/disconnect and Tools Open page failures classify as network_failure.
 * H26: MCP enable/disable toggle failures classify as network_failure (or auth_required).
 * H27: Supabase account probe/sign-out failures classify as network_failure.
 * H28: Explore persona select failures classify as network_failure (or emergency_stop).
 * H29: Fleet panel apply() mutation failures classify as network_failure (or emergency_stop).
 * H32: Research-layer failures (not configured / timeout / provider HTTP / empty sources) classify as
 * research_failed. Provider 429 still rate_limited (earlier check). Partial deep is a warning tone
 * (research-failure-action), not a red failure — citations stay visible.
 * H33: Notion connector — missing token/env or an owner disconnect is a configure notice
 * (isNotionUnconfiguredNotice, not a red banner, not a silent empty). API reject
 * (401/403/404/5xx), timeout, and unreachable classify as notion_failed. Notion 429 stays
 * rate_limited. MCP-wrapped Notion tool errors stay mcp_tool_failed. User Stop stays user_stopped.
 */


import { classifyStructuredFailure, readFailureEnvelope, type FailureEnvelope } from "./failure-envelope.ts";

export type HonestFailureKind =
  | "model_unavailable"
  | "database_write_failed"
  | "emergency_stop_active"
  | "mcp_tool_failed"
  | "chat_timeout"
  | "network_failure"
  | "auth_required"
  | "forbidden_cross_site"
  | "rate_limited"
  | "image_generation_failed"
  | "research_failed"
  | "notion_failed";

/** Logic-wiring turn-timeouts copy (CHAT_TIMEOUT_REPLY) — recognized even when that module is not on this branch. */
export const CHAT_TIMEOUT_REPLY = "Timed out waiting for Grok. Nothing was saved as a success.";
/** Logic-wiring disconnect copy (CHAT_DISCONNECT_REPLY). */
export const CHAT_DISCONNECT_REPLY = "Connection to the model dropped";
/**
 * Intentional user Stop (live-turn / relay / agent note).
 * Not a failure — do not paint the red failure banner or audit as chat_failed.
 */
export const STOPPED_REPLY = "Stopped. The unfinished reply was not saved.";

export const HONEST_FAILURE_MESSAGES = {
  model_unavailable: "That model is not available. Another provider is not substituted.",
  model_unreachable: "Grok could not be reached.",
  model_unconfigured: "Grok is not configured on the server.",
  database_write_failed: "The server copy could not be saved. The browser copy was kept.",
  emergency_stop_active: "Emergency stop is on. No new action can run.",
  mcp_tool_failed: "The MCP tool call failed. Nothing was invented.",
  mcp_unreachable: "The MCP server could not be reached. Nothing was called.",
  chat_timeout: CHAT_TIMEOUT_REPLY,
  /** Stale timeout marker still emitted on this branch's live-turn/relay before logic-wiring merges. */
  chat_timeout_stale: "Grok did not answer in time. Nothing was saved as a success.",
  network_failure: "The network request failed. Nothing was substituted.",
  network_offline: "You are offline. Nothing was reached.",
  auth_required: "Sign in is required.",
  forbidden_cross_site: "Forbidden: cross-site request blocked",
  rate_limited: "The provider rate limited the request. Nothing was substituted.",
  mcp_list_failed: "The MCP server list could not be loaded.",
  mcp_tools_list_failed: "The MCP tools list could not be loaded.",
  pc_approvals_list_failed: "The PC shell approvals list could not be loaded.",
  /** Scheduled panel: workerHealth() rejected / timed out / non-JSON — not the same as honest offline. */
  worker_health_failed: "The worker status could not be read.",
  pc_approve_failed: "The PC shell approval could not be completed.",
  pc_deny_failed: "The PC shell denial could not be completed.",
  mcp_try_select_failed: "The MCP Try SELECT 1 call failed.",
  /** ServiceBoard OAuth Connect start failed (non-ok / network). */
  oauth_connect_failed: "Nothing was connected.",
  /** ServiceBoard OAuth Disconnect failed. */
  oauth_disconnect_failed: "Disconnect failed. The board was not changed.",
  /** Tools panel Open page / inspectWebPage failed. */
  open_page_failed: "The page was not opened.",
  /** Tools panel MCP enable/disable toggle failed. */
  mcp_toggle_failed: "The MCP server toggle could not be completed.",
  /** Account menu: getSupabaseAuthUser probe rejected (not the same as configured:false). */
  supabase_account_probe_failed: "Supabase account status could not be loaded.",
  /** Account menu: signOutSupabase rejected without a redirect. */
  supabase_sign_out_failed: "Supabase sign out could not be completed.",
  /** Explore persona Open in Chat (selectPersona) failed. */
  persona_select_failed: "That persona could not be opened.",
  /** Fleet panel local mutation (add/deploy/enqueue/schedule/connection/mailbox) failed. */
  fleet_mutation_failed: "That fleet change could not be applied.",
  /** Default one-line Imagine failure (mapImagineHttpError 5xx). */
  image_generation_failed: "The image service failed. Nothing was saved as a success.",
  image_generation_refused: "Image generation was refused (auth or permission).",
  image_generation_rate_limited: "Image generation is rate-limited right now. Wait a minute and try again.",
  image_generation_moderation: "The image request was refused by content moderation. Try a different prompt.",
  image_generation_invalid: "That Imagine request was invalid. Check the prompt and images.",
  image_generation_too_large: "That Imagine request was too large.",
  image_generation_timeout: "Image generation timed out. Nothing was saved as a success.",
  /** Research page / chat web_research hard failure (mirrors research.ts copy). */
  research_failed: "Research failed. No citations were created.",
  research_not_configured: "No search provider is configured. Nothing was searched and no citations were created.",
  research_timeout: "Search timed out. No citations were created.",
  research_provider_http: "The search provider returned an error. No citations were created.",
  research_provider_unreachable: "The search provider did not answer. No citations were created.",
  research_empty_sources: "The search returned no usable sources. No citations were created.",
  /** Partial deep: warning copy — citations still shown; not a red failure. */
  research_partial: "Some research searches timed out. Only confirmed sources are listed.",
  /**
   * Same sentence as notion.ts NOTION_SETUP. No token/env — configure on Connected → Setup.
   * Notice, not a red Retry of the same unconfigured call.
   */
  notion_not_configured:
    "Notion is not connected. Open Plugins, connect your Notion workspace and choose the pages to share. Nothing was searched or updated. The secret is not shown here.",
  /** Same sentence as notion.ts when the owner disconnects the workspace. */
  notion_disconnected:
    "Notion is disconnected for this workspace. The server secret stays hidden. Nothing is called.",
  /** Notion API / command hard failures (red Retry banner). */
  notion_failed: "The Notion request failed. Nothing was invented.",
  notion_api_rejected: "Notion rejected the request. Nothing was invented.",
  /** Same sentence as notion.ts when fetch throws. */
  notion_unreachable: "Notion could not be reached. Nothing was changed.",
  /** Client budget exceeded — same idea as other connector/list timeouts, Notion-specific copy. */
  notion_timeout: "Notion timed out. The result is unconfirmed; inspect the destination before repeating a write.",
  /** notionStatus() rejected or returned nothing. Already used by the Connected status catch. */
  notion_status_failed: "Notion status could not be read. Nothing was searched or updated.",
} as const;

/** Non-blocking copy when MCP (or similar) list load hits 401 before sign-in. */
export const MCP_AUTH_REQUIRED_NOTICE = "Sign in to load MCP servers.";

/**
 * Non-blocking copy when Notion has no token/env.
 * Points at the existing Connected → ServiceBoard Setup control. Never a silent empty.
 */
export const NOTION_UNCONFIGURED_NOTICE = HONEST_FAILURE_MESSAGES.notion_not_configured;


export const HONEST_FAILURE_ACTIONS: Record<HonestFailureKind, string> = {
  model_unavailable: "model_unavailable",
  database_write_failed: "database_write_failed",
  emergency_stop_active: "emergency_stop_active",
  mcp_tool_failed: "mcp_tool_failed",
  chat_timeout: "chat_timeout",
  network_failure: "network_failure",
  auth_required: "auth_required",
  forbidden_cross_site: "forbidden_cross_site",
  rate_limited: "rate_limited",
  image_generation_failed: "image_generation_failed",
  research_failed: "research_failed",
  notion_failed: "notion_failed",
};

/** Copy the MCP integration code returns when a tool call fails (status "error"). */
const MCP_TOOL_FAILURE_MARKERS = [
  "The MCP server could not be reached",
  "The MCP server returned",
  "The MCP server did not return a JSON-RPC result",
  "The MCP server returned no text",
  "MCP returned nothing",
  "That MCP server is not registered",
  "No MCP server is saved",
  "Unknown built-in tool",
  "Stdio MCP command servers are registered but not executed",
  "No paired PC online",
  "PGLite query error:",
  "MCP tool failed",
  "The MCP tool call failed",
];

const MCP_TOOL_FAILURE_PATTERNS = [/^MCP server “.+” is disabled\./, /^MCP tool “.+” failed\./];

const MODEL_UNAVAILABLE_MARKERS = [
  HONEST_FAILURE_MESSAGES.model_unavailable,
  HONEST_FAILURE_MESSAGES.model_unreachable,
  HONEST_FAILURE_MESSAGES.model_unconfigured,
  "No Grok key is configured",
  "Another provider is not substituted",
  "The model service returned an empty reply",
  "The model service could not be reached",
  "Grok returned an empty reply",
  "That provider is not known",
];

const CHAT_TIMEOUT_MARKERS = [
  CHAT_TIMEOUT_REPLY,
  HONEST_FAILURE_MESSAGES.chat_timeout_stale,
  "Timed out waiting for the model",
  "Timed out waiting for Grok",
  "Grok did not answer in time",
];

const NETWORK_FAILURE_MARKERS = [
  HONEST_FAILURE_MESSAGES.network_failure,
  HONEST_FAILURE_MESSAGES.network_offline,
  CHAT_DISCONNECT_REPLY,
  "Failed to fetch",
  "NetworkError",
  "Load failed",
  "fetch failed",
  "You are offline",
  "network request failed",
];

/** Exact intentional-stop copy from live-turn/relay (not agent "Stopped after N tool steps"). */
const USER_STOPPED_MARKERS = [
  STOPPED_REPLY,
];


/** Honest Imagine / Edit Imagine copy from media mapImagineHttpError (+ call-site fallbacks). */
const IMAGE_GENERATION_FAILURE_MARKERS = [
  HONEST_FAILURE_MESSAGES.image_generation_failed,
  HONEST_FAILURE_MESSAGES.image_generation_refused,
  HONEST_FAILURE_MESSAGES.image_generation_rate_limited,
  HONEST_FAILURE_MESSAGES.image_generation_moderation,
  HONEST_FAILURE_MESSAGES.image_generation_invalid,
  HONEST_FAILURE_MESSAGES.image_generation_too_large,
  HONEST_FAILURE_MESSAGES.image_generation_timeout,
  "Image generation failed",
  "Image generation returned",
  "Image editing failed",
  "Image editing returned",
  "Imagine failed",
  "Edit with Imagine failed",
  "Imagine could not be reached",
  "Edit with Imagine could not be reached",
  "Could not reach the xAI image generation endpoint",
  "Could not reach the xAI image edits endpoint",
  "No xAI inference API key is available for image",
];

/** Honest research.ts / searchWeb failure copy (H32). Empty-query validation is not listed (not a banner). */
const RESEARCH_FAILURE_MARKERS = [
  HONEST_FAILURE_MESSAGES.research_failed,
  HONEST_FAILURE_MESSAGES.research_not_configured,
  HONEST_FAILURE_MESSAGES.research_timeout,
  HONEST_FAILURE_MESSAGES.research_provider_http,
  HONEST_FAILURE_MESSAGES.research_provider_unreachable,
  HONEST_FAILURE_MESSAGES.research_empty_sources,
  "Search timed out. No citations were created.",
  "No search provider is configured",
  "MIND_SEARCH_ENDPOINT is missing",
  "MIND_SEARCH_KEY is missing",
  "Nothing was searched and no citations were created",
  "The search provider did not answer",
  "The search provider returned",
  "The search provider returned an unreadable result",
  "The search provider returned a result that is too large",
  "The search returned no usable sources",
  "Deep research ran but returned no usable sources",
  "Research stopped. No citations were saved as a success",
  "The search provider could not be reached",
  "The search did not run. No citations were created",
  "Research refused. No citations were created",
];

/** Honest Notion connector / callNotion copy (H33). Unconfigured markers are notices. */
const NOTION_FAILURE_MARKERS = [
  HONEST_FAILURE_MESSAGES.notion_failed,
  HONEST_FAILURE_MESSAGES.notion_api_rejected,
  HONEST_FAILURE_MESSAGES.notion_unreachable,
  HONEST_FAILURE_MESSAGES.notion_timeout,
  HONEST_FAILURE_MESSAGES.notion_status_failed,
  "Notion could not be reached",
  "Notion timed out",
  "Notion rejected the request",
  "Notion status could not be read",
  "Notion accepted a write, but the text was not found",
  "credentials are present but the API rejected",
];

const NOTION_UNCONFIGURED_MARKERS = [
  HONEST_FAILURE_MESSAGES.notion_not_configured,
  HONEST_FAILURE_MESSAGES.notion_disconnected,
  NOTION_UNCONFIGURED_NOTICE,
  "Notion is not connected",
  "Set NOTION_TOKEN",
  "Notion is not configured",
  "Notion is disconnected for this workspace",
  "Notion OAuth is not configured",
];

/**
 * True when Notion has no token/env, OAuth client env, or the owner disconnected it.
 * Configure notice (Connected → Setup) — never a silent empty and never a Retry of that call.
 * API reject copy ("Notion returned 401", "credentials are present but the API rejected") is not this.
 * MCP-wrapped tool lines stay mcp_tool_failed so the existing tool banner is unchanged.
 */
export function isNotionUnconfiguredNotice(message: string): boolean {
  const text = message.trim();
  if (!text) return false;
  if (/^MCP tool\b/.test(text) || text.startsWith("MCP tool failed.")) return false;
  if (/credentials are present but the API rejected/i.test(text)) return false;
  if (/Notion returned \d{3}\b/i.test(text)) return false;
  if (/Notion timed out|Notion could not be reached|Notion status could not be read|Notion rejected the request/i.test(text)) {
    return false;
  }
  return NOTION_UNCONFIGURED_MARKERS.some((marker) => text.includes(marker));
}

export function classifyHonestFailure(message: string | FailureEnvelope): HonestFailureKind | null {
  if (typeof message !== "string") {
    const envelope = readFailureEnvelope(message);
    return envelope ? classifyStructuredFailure(envelope) : null;
  }
  const text = message.trim();
  if (!text) return null;
  if (text === HONEST_FAILURE_MESSAGES.emergency_stop_active || text.startsWith("Emergency stop is on.")) {
    return "emergency_stop_active";
  }
  if (text === HONEST_FAILURE_MESSAGES.database_write_failed || text.includes("could not be saved")) {
    return "database_write_failed";
  }
  if (text === HONEST_FAILURE_MESSAGES.auth_required || text === "Unauthorized" || text.includes("Sign in is required")) {
    return "auth_required";
  }
  if (
    text === HONEST_FAILURE_MESSAGES.forbidden_cross_site ||
    text.includes("cross-site request blocked") ||
    /^Forbidden:\s*cross-site/i.test(text)
  ) {
    return "forbidden_cross_site";
  }
  if (IMAGE_GENERATION_FAILURE_MARKERS.some((marker) => text.includes(marker)) || /^Image generation failed \(HTTP /i.test(text)) {
    return "image_generation_failed";
  }
  if (/rate limited/i.test(text) || /\b429\b/.test(text) || /Too many Notion requests/i.test(text)) {
    return "rate_limited";
  }
  // A circuit-broken destination is paused rather than claiming a fresh 429.
  // It is still a "wait before an explicit retry" condition, not a silent failure.
  if (/paused after repeated upstream failures/i.test(text)) {
    return "rate_limited";
  }
  if (CHAT_TIMEOUT_MARKERS.some((marker) => text.includes(marker))) {
    return "chat_timeout";
  }
  if (NETWORK_FAILURE_MARKERS.some((marker) => text.includes(marker))) {
    return "network_failure";
  }
  if (MCP_TOOL_FAILURE_PATTERNS.some((pattern) => pattern.test(text)) || MCP_TOOL_FAILURE_MARKERS.some((marker) => text.includes(marker))) {
    return "mcp_tool_failed";
  }
  if (MODEL_UNAVAILABLE_MARKERS.some((marker) => text.includes(marker))) {
    return "model_unavailable";
  }
  if (RESEARCH_FAILURE_MARKERS.some((marker) => text.includes(marker))) {
    return "research_failed";
  }
  // Unconfigured/disconnected Notion is a configure notice — not notion_failed.
  if (isNotionUnconfiguredNotice(text)) {
    return null;
  }
  if (
    NOTION_FAILURE_MARKERS.some((marker) => text.includes(marker)) ||
    /Notion returned \d{3}\b/i.test(text)
  ) {
    return "notion_failed";
  }
  if (
    text === HONEST_FAILURE_MESSAGES.mcp_list_failed
    || text.includes("MCP server list could not be loaded")
    || text === HONEST_FAILURE_MESSAGES.mcp_tools_list_failed
    || text.includes("MCP tools list could not be loaded")
    || text === HONEST_FAILURE_MESSAGES.pc_approvals_list_failed
    || text.includes("PC shell approvals list could not be loaded")
    || text === HONEST_FAILURE_MESSAGES.worker_health_failed
    || text.includes("worker status could not be read")
    || text === HONEST_FAILURE_MESSAGES.pc_approve_failed
    || text.includes("PC shell approval could not be completed")
    || text === HONEST_FAILURE_MESSAGES.pc_deny_failed
    || text.includes("PC shell denial could not be completed")
    || text === HONEST_FAILURE_MESSAGES.mcp_try_select_failed
    || text.includes("MCP Try SELECT 1 call failed")
    || text === HONEST_FAILURE_MESSAGES.oauth_disconnect_failed
    || text.includes("Disconnect failed. The board was not changed")
    || text === HONEST_FAILURE_MESSAGES.open_page_failed
    || text.includes("The page was not opened")
    || text.includes("OAuth could not be started")
    || text === HONEST_FAILURE_MESSAGES.mcp_toggle_failed
    || text.includes("MCP server toggle could not be completed")
    || text === HONEST_FAILURE_MESSAGES.supabase_account_probe_failed
    || text.includes("Supabase account status could not be loaded")
    || text === HONEST_FAILURE_MESSAGES.supabase_sign_out_failed
    || text.includes("Supabase sign out could not be completed")
    || text === HONEST_FAILURE_MESSAGES.persona_select_failed
    || text.includes("That persona could not be opened")
    || text === HONEST_FAILURE_MESSAGES.fleet_mutation_failed
    || text.includes("That fleet change could not be applied")
  ) {
    return "network_failure";
  }
  return null;
}

/**
 * True when the message is an intentional user Stop (Stop this reply), not a timeout/disconnect/provider failure.
 * Agent budget copy like "Stopped after N tool steps." is NOT a user stop.
 */
export function isUserStoppedReply(message: string): boolean {
  const text = message.trim();
  if (!text) return false;
  return USER_STOPPED_MARKERS.some((marker) => text === marker);
}

/** Turn outcome kinds: honest failures plus intentional user_stopped (not a failure). */
export type HonestTurnOutcomeKind = HonestFailureKind | "user_stopped";

/**
 * Classify a turn/deliver error string for UI routing.
 * user_stopped is distinct from null (unknown → historically audited as chat_failed) and from chat_timeout/network_failure.
 */
export function classifyHonestTurnOutcome(message: string): HonestTurnOutcomeKind | null {
  if (isUserStoppedReply(message)) return "user_stopped";
  return classifyHonestFailure(message);
}

/**
 * Whether the red failure banner (Retry + View log) should be shown for this message.
 * Intentional Stop → false. Pre-sign-in auth_required → false (use a dismissible notice instead).
 * Notion with no token/env → false (configure notice, not red).
 * Timeouts, disconnects, and other honest failures → true.
 * Unclassified messages stay true so existing chat_failed banner behavior is preserved until classified.
 */
export function shouldShowFailureBanner(message: string): boolean {
  if (isUserStoppedReply(message)) return false;
  if (classifyHonestFailure(message) === "auth_required") return false;
  if (isResearchPartialNotice(message)) return false;
  if (isNotionUnconfiguredNotice(message)) return false;
  return true;
}

/** True when copy is the pre-sign-in auth gate (not a hard failure). */
export function isAuthRequiredNotice(message: string): boolean {
  return classifyHonestFailure(message) === "auth_required";
}

/** True when copy is the H32 partial-deep warning (citations kept; use warning banner, not red failure). */
export function isResearchPartialNotice(message: string): boolean {
  const text = message.trim();
  return text === HONEST_FAILURE_MESSAGES.research_partial || text.startsWith("Some research searches timed out");
}

/**
 * Audit action for a turn outcome. user_stopped → "user_stopped" (never "chat_failed").
 * Unknown → null so the caller can keep its legacy "chat_failed" default if it still shows a banner.
 */
export function honestTurnAuditAction(message: string): string | null {
  const outcome = classifyHonestTurnOutcome(message);
  if (outcome === "user_stopped") return "user_stopped";
  if (outcome) return honestFailureAuditAction(outcome);
  return null;
}

/**
 * MOUNT (command-app.tsx owning lane — do not edit command-app from error-banners):
 *
 * 1) loadMcpLists catch (≈ lines 603–606 and 610–613):
 *    const message = normalizeClientFailureMessage(caught);
 *    if (!shouldShowFailureBanner(message)) {
 *      setNotice(isAuthRequiredNotice(message) ? "Sign in to load MCP servers." : message);
 *      return;
 *    }
 *    reportFailureRef.current(message, "mcp_list_failed", "...", loadMcpLists);
 *
 * 2) After sign-in becomes available: call loadMcpLists() once more (auth signal is only in command-app).
 * 3) Chat/Stop path: same shouldShowFailureBanner gate before reportFailure (H22).
 *
 * FleetPanel list rows already render auth_required as a local dismissible notice (mcp-list-state)
 * and skip onFailure escalation — that part ships with this lane. The top red banner before sign-in
 * is from command-app loadMcpLists above and needs the one-line gate from the owning lane.
 */
export function failureBannerMountHint(): string {
  return [
    "loadMcpLists catch: if (!shouldShowFailureBanner(message)) { setNotice(\"Sign in to load MCP servers.\"); return; } else reportFailureRef.current(...)",
    "H32 research: startResearch/runWebResearch — researchFailureFromResult(result); if failure reportFailure(message, honestFailureAuditAction(kind), \"search\", retry); if partial show ResearchPartialWarningBanner (citations stay).",
    "H33 Notion: askNotion/notionStatus — notionFailureFromTurn/Catch; unconfigured → setNotice(NOTION_UNCONFIGURED_NOTICE)+setView(\"connected\") Setup; API/timeout → reportFailure(..., onceRetry(identical notionCommand)); View log focuses #audit-{id}; user_stopped is not red; never silent empty.",
  ].join(" | ");
}

export function honestFailureDescription(kind: HonestFailureKind, message?: string): string {
  if (message?.trim()) return message.trim();
  switch (kind) {
    case "model_unavailable":
      return HONEST_FAILURE_MESSAGES.model_unreachable;
    case "database_write_failed":
      return HONEST_FAILURE_MESSAGES.database_write_failed;
    case "emergency_stop_active":
      return HONEST_FAILURE_MESSAGES.emergency_stop_active;
    case "mcp_tool_failed":
      return HONEST_FAILURE_MESSAGES.mcp_tool_failed;
    case "chat_timeout":
      return HONEST_FAILURE_MESSAGES.chat_timeout;
    case "network_failure":
      return HONEST_FAILURE_MESSAGES.network_failure;
    case "auth_required":
      return HONEST_FAILURE_MESSAGES.auth_required;
    case "forbidden_cross_site":
      return HONEST_FAILURE_MESSAGES.forbidden_cross_site;
    case "rate_limited":
      return HONEST_FAILURE_MESSAGES.rate_limited;
    case "image_generation_failed":
      return HONEST_FAILURE_MESSAGES.image_generation_failed;
    case "research_failed":
      return HONEST_FAILURE_MESSAGES.research_failed;
    case "notion_failed":
      return HONEST_FAILURE_MESSAGES.notion_failed;
  }
}

export function honestFailureAuditAction(kind: HonestFailureKind): string {
  return HONEST_FAILURE_ACTIONS[kind];
}

/**
 * Map a thrown client/network error to existing honest copy, then leave classifyHonestFailure
 * to pick the banner kind. Offline wins over a bare "Failed to fetch".
 */
export function normalizeClientFailureMessage(caught: unknown): string {
  const envelope = readFailureEnvelope(caught) ?? readFailureEnvelope(caught && typeof caught === "object" && "failureEnvelope" in caught ? caught.failureEnvelope : null);
  if (envelope) return envelope.message;
  if (typeof navigator !== "undefined" && navigator && navigator.onLine === false) {
    return HONEST_FAILURE_MESSAGES.network_offline;
  }
  const raw =
    caught instanceof Error
      ? caught.message
      : typeof caught === "string"
        ? caught
        : "";
  const text = raw.trim();
  if (!text) return HONEST_FAILURE_MESSAGES.network_failure;
  if (text === "Unauthorized" || /sign in is required/i.test(text)) {
    return HONEST_FAILURE_MESSAGES.auth_required;
  }
  if (/cross-site request blocked/i.test(text)) {
    return HONEST_FAILURE_MESSAGES.forbidden_cross_site;
  }
  if (/rate limited/i.test(text)) {
    return text.includes("Nothing was substituted") ? text : HONEST_FAILURE_MESSAGES.rate_limited;
  }
  if (/Failed to fetch|NetworkError|fetch failed|Load failed|ERR_NETWORK|ECONNREFUSED/i.test(text)) {
    return text.includes("Failed to fetch") ? "Failed to fetch" : HONEST_FAILURE_MESSAGES.network_failure;
  }
  return text;
}

/** Retry keeps the same parameters object identity for the caller's closure to re-invoke. */
export function bindRetry<T extends unknown[]>(action: (...args: T) => void, args: T): () => void {
  return () => action(...args);
}

/**
 * Shape shared by the MCP integration results: mcpCommand (ok/error/text/needsConfirmation),
 * callRegistryTool (status/ok/serverId/tool/text), and the built-in tool handlers (status/ok/text).
 */
export type McpToolCallOutcome = {
  ok: boolean;
  status?: "running" | "ok" | "error";
  text?: string;
  error?: string;
  tool?: string;
  serverId?: string;
  needsConfirmation?: boolean;
};

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Banner 5: an MCP tool call that came back failed. Returns null for success, a pending
 * confirmation (nothing was called yet, not a failure), or a still-running call.
 * The description is one line and keeps the server's honest copy unchanged.
 */
export function mcpToolFailure(outcome: McpToolCallOutcome): { kind: "mcp_tool_failed"; message: string; target: string } | null {
  if (outcome.needsConfirmation) return null;
  if (outcome.status === "running") return null;
  if (outcome.ok && outcome.status !== "error") return null;
  const detail = oneLine(outcome.error || "") || oneLine(outcome.text || "");
  const tool = outcome.tool?.trim();
  const prefix = tool ? `MCP tool “${tool}” failed.` : "";
  const body = detail || HONEST_FAILURE_MESSAGES.mcp_tool_failed;
  const message = prefix ? `${prefix} ${body}` : classifyHonestFailure(body) === "mcp_tool_failed" ? body : `MCP tool failed. ${body}`;
  const target = outcome.serverId || tool ? `mcp:${outcome.serverId ?? "?"}/${tool ?? "?"}` : "mcp";
  return { kind: "mcp_tool_failed", message, target };
}

/**
 * Banner-only mirror of media-lane mapImagineHttpError (harden.ts).
 * Media owns request/HTTP sanitization; this keeps the red banner honest when
 * the generate route has not yet merged that helper, and prefers server copy
 * when it already matches Imagine failure markers.
 */
export function mapImagineHttpErrorCopy(status: number, message: string): string {
  const raw = typeof message === "string" ? message : "";
  if (status === 401 || status === 403) return HONEST_FAILURE_MESSAGES.image_generation_refused;
  if (status === 429) return HONEST_FAILURE_MESSAGES.image_generation_rate_limited;
  if (status === 400 && /moderat|unsafe|policy|content/i.test(raw)) {
    return HONEST_FAILURE_MESSAGES.image_generation_moderation;
  }
  if (status === 400) return HONEST_FAILURE_MESSAGES.image_generation_invalid;
  if (status === 413) return HONEST_FAILURE_MESSAGES.image_generation_too_large;
  if (status >= 500) return HONEST_FAILURE_MESSAGES.image_generation_failed;
  if (status === 408 || /timeout/i.test(raw)) return HONEST_FAILURE_MESSAGES.image_generation_timeout;
  return `Image generation failed (HTTP ${status || "error"}).`;
}

/**
 * Banner-only Notion API HTTP mapping (callNotion / probe).
 * Keeps the server's one-line reason and the status. 429 stays rate-limit copy.
 * Timeout copy matches the client connector budget, not a chat timeout.
 */
export function mapNotionApiErrorCopy(status: number, message: string): string {
  const raw = oneLine(typeof message === "string" ? message : "");
  const stripped = raw.replace(/\s*Nothing was invented\.?$/i, "").trim();
  if (status === 429 || /\b429\b/.test(raw) || /rate limited/i.test(raw)) {
    if (raw && (/Nothing was invented|Notion returned 429|rate limited/i.test(raw))) return raw;
    return "Notion returned 429. Nothing was invented.";
  }
  if (status === 408 || /\btimed out\b/i.test(raw)) {
    return HONEST_FAILURE_MESSAGES.notion_timeout;
  }
  if (/^Notion returned \d{3}\b/i.test(raw) && /Nothing was invented/i.test(raw)) return raw;
  if (status > 0) {
    const reason = stripped.replace(/^Notion returned \d{3}\.?\s*/i, "").trim();
    const head = `Notion returned ${status}.`;
    const body = reason ? `${head} ${reason}` : head;
    const sentence = /[.!?…]$/.test(body) ? body : `${body}.`;
    const line = /Nothing was invented/i.test(body) ? body : `${sentence} Nothing was invented.`;
    return line.length > 300 ? `${line.slice(0, 299).trimEnd()}…` : line;
  }
  return raw || HONEST_FAILURE_MESSAGES.notion_failed;
}

export type ImageGenerationFailure = {
  kind: "image_generation_failed";
  message: string;
  target: string;
  mode: "generate" | "edit";
  prompt: string;
  imageDataUrl?: string;
  n: number;
};

/** Build banner 4 state from an Imagine / Edit Imagine HTTP or thrown failure. */
export function imageGenerationFailure(input: {
  mode: "generate" | "edit";
  prompt: string;
  status?: number;
  serverError?: string;
  caughtMessage?: string;
  imageDataUrl?: string;
  n?: number;
  target?: string;
}): ImageGenerationFailure {
  const server = oneLine(input.serverError || "");
  const caught = oneLine(input.caughtMessage || "");
  let message: string;
  const serverKind = server ? classifyHonestFailure(server) : null;
  // A missing session, stop, or local refusal is not an xAI permission error.
  if (server && (serverKind === "auth_required" || serverKind === "emergency_stop_active" || serverKind === "forbidden_cross_site" || /not configured|Free-only mode|could not be verified|Sign in|session expired|session verification|Emergency stop/i.test(server))) {
    message = server;
  } else if (server && serverKind === "image_generation_failed") {
    message = server;
  } else if (typeof input.status === "number" && input.status > 0) {
    message = mapImagineHttpErrorCopy(input.status, server || caught);
  } else if (caught && classifyHonestFailure(caught) === "image_generation_failed") {
    message = caught;
  } else if (server) {
    message = mapImagineHttpErrorCopy(0, server);
  } else if (caught) {
    message = caught.includes("Imagine") || caught.includes("Image")
      ? caught
      : HONEST_FAILURE_MESSAGES.image_generation_failed;
  } else {
    message = HONEST_FAILURE_MESSAGES.image_generation_failed;
  }
  message = oneLine(message);
  return {
    kind: "image_generation_failed",
    message,
    target: input.target || (input.mode === "edit" ? "imagine:edit" : "imagine:generate"),
    mode: input.mode,
    prompt: input.prompt,
    imageDataUrl: input.imageDataUrl,
    n: input.n ?? 1,
  };
}

/** Retry fidelity: re-run Imagine with the same prompt/options/(edit) source image. */
export function imagineRetryParams(failure: Pick<ImageGenerationFailure, "mode" | "prompt" | "imageDataUrl" | "n">): {
  mode: "generate" | "edit";
  prompt: string;
  n: number;
  imageDataUrl?: string;
} {
  return {
    mode: failure.mode,
    prompt: failure.prompt,
    n: failure.n,
    ...(failure.mode === "edit" && failure.imageDataUrl ? { imageDataUrl: failure.imageDataUrl } : {}),
  };
}

export function imageRetryPlan(
  messages: { role: string; kind?: string; content: string; mediaOperationId?: string }[],
  chatId: string,
): { chatId: string; prompt: string; newChat: false; operationId?: string } | null {
  const last = messages.at(-1);
  const user = [...messages].reverse().find((message) => message.role === "user");
  if (last?.kind !== "error" || !user?.content.startsWith("/imagine")) return null;
  return { chatId, prompt: user.content.replace(/^\/imagine\s*/, "").trim(), newChat: false, ...(user.mediaOperationId ? { operationId: user.mediaOperationId } : {}) };
}
