/**
 * Fleet panel async loads: MCP servers, MCP tools, PC approvals, and Scheduled worker health.
 * A failed load (403, 5xx, network, timeout, non-JSON) must never look like an empty/offline success.
 * Pre-sign-in auth_required is a non-blocking dismissible notice (not a red Retry banner).
 * Classification reuses failure-states.ts kinds.
 */
import { createElement, useState, type ReactNode } from "react";
import type { WorkerHealthSnapshot as WorkerHealthEvidence } from "./worker-health.ts";
import { MIND_MODULES, type AgentCapabilityMetadata } from "./module-capabilities.ts";
import {
  HONEST_FAILURE_MESSAGES,
  MCP_AUTH_REQUIRED_NOTICE,
  classifyHonestFailure,
  normalizeClientFailureMessage,
  type HonestFailureKind,
} from "./failure-states.ts";

/** Client list-load budget; matches HTTP_RPC_TIMEOUT_MS in mcp/registry.ts (15s). */
export const MCP_LIST_LOAD_TIMEOUT_MS = 15_000;
export const WORKER_HEALTH_REFRESH_INTERVAL_MS = 30_000;

export type WorkerHealthRefreshPlatform<Timer> = {
  setInterval: (callback: () => void, intervalMs: number) => Timer;
  clearInterval: (timer: Timer) => void;
  subscribeFocus: (callback: () => void) => () => void;
  subscribeVisibilityChange: (callback: () => void) => () => void;
  isVisible: () => boolean;
};

/** Refresh on mount, on the bounded interval, and when a hidden tab becomes visible again. */
export function startWorkerHealthRefresh<Timer>(
  refresh: () => void,
  platform: WorkerHealthRefreshPlatform<Timer>,
): () => void {
  let stopped = false;
  const refreshWhenVisible = () => {
    if (!stopped && platform.isVisible()) refresh();
  };
  const timer = platform.setInterval(refreshWhenVisible, WORKER_HEALTH_REFRESH_INTERVAL_MS);
  const unsubscribeFocus = platform.subscribeFocus(refreshWhenVisible);
  const unsubscribeVisibilityChange = platform.subscribeVisibilityChange(refreshWhenVisible);
  refreshWhenVisible();

  return () => {
    if (stopped) return;
    stopped = true;
    platform.clearInterval(timer);
    unsubscribeFocus();
    unsubscribeVisibilityChange();
  };
}

export type McpListServer = { id: string; label: string; kind: string; enabled: boolean };

export type McpToolRow = {
  serverId: string;
  serverLabel: string;
  name: string;
  description: string;
  enabled: boolean;
  status?: string;
};

export type McpToolsListState =
  | { status: "loading" }
  | { status: "ready"; items: McpToolRow[]; capabilities: AgentCapabilityMetadata[] }
  | { status: "error"; kind: HonestFailureKind; message: string };

export type PcApprovalRow = {
  id: string;
  token: string;
  command: string;
  agentId: string;
  agentLabel: string;
  expiresAt: string;
};

export type FleetListState<T> =
  | { status: "loading" }
  | { status: "ready"; items: T[] }
  | { status: "error"; kind: HonestFailureKind; message: string };

/** @deprecated Prefer FleetListState — kept for existing MCP server list callers. */
export type McpListState =
  | { status: "loading" }
  | { status: "ready"; servers: McpListServer[] }
  | { status: "unauthenticated" }
  | { status: "error"; kind: HonestFailureKind; message: string };

export const MCP_LIST_EMPTY_COPY = "No MCP servers are registered.";
export const MCP_LIST_LOADING_COPY = "Loading MCP servers…";
/** One quiet signed-out notice (Tools + MCP list). */
export const MCP_LIST_SIGN_IN_COPY = MCP_AUTH_REQUIRED_NOTICE;
export const MCP_TOOLS_EMPTY_COPY = "No MCP tools are registered.";
export const MCP_TOOLS_LOADING_COPY = "Loading MCP tools…";
export const PC_APPROVALS_EMPTY_COPY = "No pending PC shell approvals.";
export const PC_APPROVALS_LOADING_COPY = "Loading PC shell approvals…";
export const WORKER_HEALTH_LOADING_COPY = "Checking the worker…";

function statusOf(caught: unknown): number | null {
  if (!caught || typeof caught !== "object") return null;
  const record = caught as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
  for (const value of [record.status, record.statusCode, record.response?.status]) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

function isTimeoutFailure(caught: unknown, raw: string): boolean {
  if (caught && typeof caught === "object") {
    const name = (caught as { name?: unknown }).name;
    if (name === "TimeoutError" || name === "AbortError") return true;
  }
  if (statusOf(caught) === 408) return true;
  return /timed out|timeout/i.test(raw);
}

type ListFailureScope = "mcp_list" | "mcp_tools" | "pc_approvals" | "worker_health";

const LIST_FAILED_COPY: Record<ListFailureScope, string> = {
  mcp_list: HONEST_FAILURE_MESSAGES.mcp_list_failed,
  mcp_tools: HONEST_FAILURE_MESSAGES.mcp_tools_list_failed,
  pc_approvals: HONEST_FAILURE_MESSAGES.pc_approvals_list_failed,
  worker_health: HONEST_FAILURE_MESSAGES.worker_health_failed,
};

/** One-line non-blocking notice when a fleet list load needs sign-in (no Retry). */
export const LIST_AUTH_NOTICE_COPY: Record<ListFailureScope, string> = {
  mcp_list: MCP_AUTH_REQUIRED_NOTICE,
  mcp_tools: "Sign in to load MCP tools.",
  pc_approvals: "Sign in to load PC shell approvals.",
  worker_health: "Sign in to read worker status.",
};

/** True when a list error should render as a dismissible notice, not a red failure banner. */
export function isListAuthRequiredNotice(kind: HonestFailureKind): boolean {
  return kind === "auth_required";
}

/** Map a rejected list load to one honest banner message + failure-states kind. */
export function classifyListFailure(
  caught: unknown,
  scope: ListFailureScope = "mcp_list",
): { kind: HonestFailureKind; message: string } {
  const failed = LIST_FAILED_COPY[scope];
  const status = statusOf(caught);
  const raw = caught instanceof Error ? caught.message : typeof caught === "string" ? caught : "";
  if (isTimeoutFailure(caught, raw)) {
    return { kind: "network_failure", message: `${failed} (timed out)` };
  }
  if (status === 401 || raw === "Unauthorized" || /sign in is required/i.test(raw)) {
    return { kind: "auth_required", message: LIST_AUTH_NOTICE_COPY[scope] };
  }
  if (status === 403 && (/cross-site request blocked|^Forbidden/i.test(raw) || raw === "" || /^HTTP 403$/i.test(raw))) {
    return { kind: "forbidden_cross_site", message: HONEST_FAILURE_MESSAGES.forbidden_cross_site };
  }
  if (status === 403) {
    return { kind: "network_failure", message: `${failed} ${raw || "HTTP 403"}`.slice(0, 300) };
  }
  if (status !== null && status >= 500) {
    return { kind: "network_failure", message: `${failed} (HTTP ${status})` };
  }
  if (caught instanceof SyntaxError || /not valid JSON|Unexpected token|JSON\.parse|not JSON/i.test(raw)) {
    return { kind: "network_failure", message: `${failed} (response was not JSON)` };
  }
  const normalized = normalizeClientFailureMessage(caught);
  const kind = classifyHonestFailure(normalized);
  if (kind === "auth_required") {
    return { kind, message: LIST_AUTH_NOTICE_COPY[scope] };
  }
  if (kind === "forbidden_cross_site") return { kind, message: HONEST_FAILURE_MESSAGES.forbidden_cross_site };
  return { kind: "network_failure", message: `${failed} ${HONEST_FAILURE_MESSAGES.network_failure}` };
}

/** @deprecated Prefer classifyListFailure(..., "mcp_list"). */
export function classifyMcpListFailure(caught: unknown): { kind: HonestFailureKind; message: string } {
  return classifyListFailure(caught, "mcp_list");
}

function isServer(value: unknown): value is McpListServer {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string" && typeof row.label === "string";
}

function isTool(value: unknown): value is McpToolRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.serverId === "string" && typeof row.name === "string";
}
function isAgentCapability(value: unknown): value is AgentCapabilityMetadata {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string" &&
    typeof row.module === "string" && MIND_MODULES.includes(row.module as (typeof MIND_MODULES)[number]) &&
    typeof row.operation === "string" &&
    typeof row.label === "string" &&
    typeof row.description === "string" &&
    ["read_only", "requires_confirmation", "external_effect", "destructive", "credential_change", "device_control"].includes(String(row.permission)) &&
    ["ready", "requires_confirmation", "unavailable", "planned"].includes(String(row.readiness)) &&
    Array.isArray(row.sideEffects) && row.sideEffects.every(effect => typeof effect === "string") &&
    (row.connectionRevision === undefined || typeof row.connectionRevision === "string") &&
    (row.operationRevision === undefined || typeof row.operationRevision === "string");
}

function isApproval(value: unknown): value is PcApprovalRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string" && typeof row.token === "string" && typeof row.command === "string";
}

/** Race a load against a client timeout. Always settles (never hangs). */
export function withListTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Object.assign(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000) || 1}s.`), { status: 408, name: "TimeoutError" }));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** Monotonic generation helper: ignore stale responses from an older load. */
export function nextListGeneration(current: number): number {
  return current + 1;
}

export function isCurrentListGeneration(expected: number, current: number): boolean {
  return expected === current;
}

/** Run one MCP server list load. Resolves to ready (possibly empty) or error; never throws. */
export async function loadMcpList(
  fetchList: () => Promise<unknown>,
  options?: { timeoutMs?: number },
): Promise<McpListState> {
  const timeoutMs = options?.timeoutMs ?? MCP_LIST_LOAD_TIMEOUT_MS;
  try {
    const result = (await withListTimeout(fetchList(), timeoutMs, "The MCP server list")) as {
      servers?: unknown;
      status?: unknown;
    } | null;
    if (!result || typeof result !== "object") {
      return { status: "error", kind: "network_failure", message: `${HONEST_FAILURE_MESSAGES.mcp_list_failed} (response was not JSON)` };
    }
    // Soft-auth path from mcpRegistryList — quiet signed-out, never a red banner.
    if (result.status === "unauthenticated") {
      return { status: "unauthenticated" };
    }
    if (!Array.isArray(result.servers) || !result.servers.every(isServer)) {
      return { status: "error", kind: "network_failure", message: `${HONEST_FAILURE_MESSAGES.mcp_list_failed} (response was not JSON)` };
    }
    return { status: "ready", servers: result.servers as McpListServer[] };
  } catch (caught) {
    const classified = classifyListFailure(caught, "mcp_list");
    // Thrown 401 / Unauthorized → same quiet state as soft-auth (one notice, not two).
    if (classified.kind === "auth_required") {
      return { status: "unauthenticated" };
    }
    return { status: "error", ...classified };
  }
}

/** Run one MCP tools list load. Never throws; never looks like an empty success on failure. */
export async function loadMcpToolsList(
  fetchTools: () => Promise<unknown>,
  options?: { timeoutMs?: number },
): Promise<McpToolsListState> {
  const timeoutMs = options?.timeoutMs ?? MCP_LIST_LOAD_TIMEOUT_MS;
  try {
    const result = (await withListTimeout(fetchTools(), timeoutMs, "The MCP tools list")) as { tools?: unknown; capabilities?: unknown } | null;
    if (!result || typeof result !== "object" || !Array.isArray(result.tools) || !result.tools.every(isTool) ||
        (result.capabilities !== undefined && (!Array.isArray(result.capabilities) || !result.capabilities.every(isAgentCapability)))) {
      return { status: "error", kind: "network_failure", message: `${HONEST_FAILURE_MESSAGES.mcp_tools_list_failed} (response was not JSON)` };
    }
    return {
      status: "ready",
      items: result.tools as McpToolRow[],
      capabilities: (Array.isArray(result.capabilities) ? result.capabilities : []) as AgentCapabilityMetadata[],
    };
  } catch (caught) {
    return { status: "error", ...classifyListFailure(caught, "mcp_tools") };
  }
}

/**
 * Run one PC approvals list load.
 * fetchApprovals should throw on HTTP/network failure and return the parsed body on success.
 */
export async function loadPcApprovalsList(
  fetchApprovals: () => Promise<unknown>,
  options?: { timeoutMs?: number },
): Promise<FleetListState<PcApprovalRow>> {
  const timeoutMs = options?.timeoutMs ?? MCP_LIST_LOAD_TIMEOUT_MS;
  try {
    const result = (await withListTimeout(fetchApprovals(), timeoutMs, "The PC shell approvals list")) as
      | { ok?: boolean; approvals?: unknown }
      | null;
    if (!result || typeof result !== "object" || result.ok !== true || !Array.isArray(result.approvals) || !result.approvals.every(isApproval)) {
      if (result && typeof result === "object" && "status" in result && typeof (result as { status: unknown }).status === "number") {
        return { status: "error", ...classifyListFailure(result, "pc_approvals") };
      }
      return {
        status: "error",
        kind: "network_failure",
        message: `${HONEST_FAILURE_MESSAGES.pc_approvals_list_failed} (response was not JSON)`,
      };
    }
    return { status: "ready", items: result.approvals as PcApprovalRow[] };
  } catch (caught) {
    return { status: "error", ...classifyListFailure(caught, "pc_approvals") };
  }
}

/** Retry wrapper: each click runs the same load at most once while in flight, and only once per banner. */
export function onceListRetry(action: () => void): () => void {
  let used = false;
  return () => {
    if (used) return;
    used = true;
    action();
  };
}

/** Local-only dismissible notice for auth_required list loads (no persistence, no Retry). */
function AuthRequiredNoticeRow({
  message,
  testId = "auth-required-notice",
}: {
  message: string;
  testId?: string;
}): ReactNode {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return createElement(
    "li",
    {
      className: "flex flex-wrap items-center justify-between gap-2 rounded-panel border border-line bg-surface px-3 py-2 text-sm text-muted",
      role: "status",
      "data-testid": testId,
      "data-failure-kind": "auth_required",
      "data-mcp-list-state": "unauthenticated",
    },
    createElement("p", { className: "text-sm text-muted" }, message),
    createElement(
      "button",
      {
        type: "button",
        "data-testid": "auth-notice-dismiss",
        className: "inline-flex min-h-11 items-center justify-center rounded-panel border border-line px-4 text-sm text-muted",
        onClick: () => setDismissed(true),
      },
      "Dismiss",
    ),
  );
}

function FleetListStatusRowsInner({
  state,
  loadingCopy,
  emptyCopy,
  loadingTestId,
  emptyTestId,
  onRetry,
  onViewLog,
}: {
  state: { status: "loading" } | { status: "ready"; empty: boolean } | { status: "error"; kind: HonestFailureKind; message: string };
  loadingCopy: string;
  emptyCopy: string;
  loadingTestId: string;
  emptyTestId: string;
  onRetry: () => void;
  onViewLog?: (() => void) | null;
}) {
  if (state.status === "loading") {
    return createElement("li", { className: "text-sm text-muted", role: "status", "aria-busy": "true", "data-testid": loadingTestId }, loadingCopy);
  }
  if (state.status === "ready") {
    if (!state.empty) return null;
    return createElement("li", { className: "text-sm text-muted", "data-testid": emptyTestId }, emptyCopy);
  }
  if (isListAuthRequiredNotice(state.kind)) {
    return createElement(AuthRequiredNoticeRow, { message: state.message });
  }
  return createElement(
    "li",
    {
      className: "flex flex-wrap items-center justify-between gap-2 rounded-panel border border-danger/40 bg-danger/10 px-4 py-2",
      role: "alert",
      "data-testid": "failure-banner",
      "data-failure-kind": state.kind,
      "data-mcp-list-state": "error",
    },
    createElement("p", { className: "text-sm text-danger" }, state.message),
    createElement(
      "div",
      { className: "flex flex-wrap gap-2" },
      createElement(
        "button",
        {
          type: "button",
          "data-testid": "failure-retry",
          className: "inline-flex min-h-11 items-center justify-center rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink",
          onClick: onRetry,
        },
        "Retry",
      ),
      onViewLog
        ? createElement(
            "button",
            {
              type: "button",
              "data-testid": "failure-view-log",
              className: "inline-flex min-h-11 items-center justify-center rounded-panel border border-danger/40 px-4 text-sm text-danger",
              onClick: onViewLog,
            },
            "View log",
          )
        : null,
    ),
  );
}

/** Non-list rows for the MCP server list (loading / empty / error). Ready-with-servers renders nothing here. */
export function McpListStatusRows({
  state,
  onRetry,
  onViewLog,
}: {
  state: McpListState;
  onRetry: () => void;
  onViewLog?: (() => void) | null;
}) {
  if (state.status === "unauthenticated") {
    return createElement(AuthRequiredNoticeRow, {
      message: MCP_LIST_SIGN_IN_COPY,
      testId: "mcp-list-sign-in",
    });
  }
  const normalized =
    state.status === "ready"
      ? ({ status: "ready", empty: state.servers.length === 0 } as const)
      : state;
  return FleetListStatusRowsInner({
    state: normalized,
    loadingCopy: MCP_LIST_LOADING_COPY,
    emptyCopy: MCP_LIST_EMPTY_COPY,
    loadingTestId: "mcp-list-loading",
    emptyTestId: "mcp-list-empty",
    onRetry,
    onViewLog,
  });
}

/** Loading / empty / error rows for the MCP tools list. */
export function McpToolsListStatusRows({
  state,
  onRetry,
  onViewLog,
}: {
  state: McpToolsListState;
  onRetry: () => void;
  onViewLog?: (() => void) | null;
}) {
  const normalized =
    state.status === "ready"
      ? ({ status: "ready", empty: state.items.length === 0 } as const)
      : state;
  return FleetListStatusRowsInner({
    state: normalized,
    loadingCopy: MCP_TOOLS_LOADING_COPY,
    emptyCopy: MCP_TOOLS_EMPTY_COPY,
    loadingTestId: "mcp-tools-list-loading",
    emptyTestId: "mcp-tools-list-empty",
    onRetry,
    onViewLog,
  });
}

/** Loading / empty / error rows for the PC approvals list. */
export function PcApprovalsListStatusRows({
  state,
  onRetry,
  onViewLog,
}: {
  state: FleetListState<PcApprovalRow>;
  onRetry: () => void;
  onViewLog?: (() => void) | null;
}) {
  const normalized =
    state.status === "ready"
      ? ({ status: "ready", empty: state.items.length === 0 } as const)
      : state;
  return FleetListStatusRowsInner({
    state: normalized,
    loadingCopy: PC_APPROVALS_LOADING_COPY,
    emptyCopy: PC_APPROVALS_EMPTY_COPY,
    loadingTestId: "pc-approvals-list-loading",
    emptyTestId: "pc-approvals-list-empty",
    onRetry,
    onViewLog,
  });
}

export type WorkerHealthSnapshot = WorkerHealthEvidence;

export type WorkerHealthState =
  | { status: "loading" }
  | { status: "ready"; health: WorkerHealthSnapshot }
  | { status: "error"; kind: HonestFailureKind; message: string };

export type WorkerHealthProbeOptions = {
  timeoutMs?: number;
  showLoading?: boolean;
  reportGlobalFailure?: boolean;
};

function isWorkerHealth(value: unknown): value is WorkerHealthSnapshot {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  const state = row.state;
  const source = row.source;
  if (typeof state !== "string" || !["offline", "local", "shared"].includes(state)) return false;
  if (typeof source !== "string" || !["unknown", "local_schedule_worker", "shared_persistent_worker"].includes(source)) return false;
  if (state === "local" && source !== "local_schedule_worker") return false;
  if (state === "shared" && source !== "shared_persistent_worker") return false;
  return row.runtimeReady === (state !== "offline") &&
    row.configurationReadiness === "not_checked" &&
    row.serviceConnectivity === "not_checked" &&
    typeof row.detail === "string" && row.detail.trim().length > 0;
}

/**
 * Run one workerHealth probe for the Scheduled panel.
 * Honest offline/local/shared detail is ready; rejected, hung, or malformed probes are errors (never muted "nothing online").
 */
export async function loadWorkerHealthStatus(
  fetchHealth: () => Promise<unknown>,
  options?: { timeoutMs?: number },
): Promise<WorkerHealthState> {
  const timeoutMs = options?.timeoutMs ?? MCP_LIST_LOAD_TIMEOUT_MS;
  try {
    const result = await withListTimeout(fetchHealth(), timeoutMs, "The worker status");
    if (!isWorkerHealth(result)) {
      return {
        status: "error",
        kind: "network_failure",
        message: `${HONEST_FAILURE_MESSAGES.worker_health_failed} (response was not JSON)`,
      };
    }
    return { status: "ready", health: result };
  } catch (caught) {
    return { status: "error", ...classifyListFailure(caught, "worker_health") };
  }
}

/** Apply one worker probe while keeping background refresh behavior explicit and testable. */
export async function runWorkerHealthProbe(
  fetchHealth: () => Promise<unknown>,
  options: WorkerHealthProbeOptions,
  isCurrent: () => boolean,
  setState: (state: WorkerHealthState) => void,
  onGlobalFailure?: (failure: Extract<WorkerHealthState, { status: "error" }>) => void,
): Promise<WorkerHealthState> {
  if (options.showLoading !== false && isCurrent()) setState({ status: "loading" });
  const next = await loadWorkerHealthStatus(fetchHealth, { timeoutMs: options.timeoutMs });
  if (!isCurrent()) return next;
  setState(next);
  if (
    options.reportGlobalFailure !== false &&
    next.status === "error" &&
    !isListAuthRequiredNotice(next.kind)
  ) {
    onGlobalFailure?.(next);
  }
  return next;
}

/** Loading, load error, and source-aware runtime status rows for the Scheduled panel. */
export function WorkerHealthStatusRows({
  state,
  onRetry,
  onViewLog,
}: {
  state: WorkerHealthState;
  onRetry: () => void;
  onViewLog?: (() => void) | null;
}) {
  if (state.status === "ready") {
    const health = state.health;
    const label = health.state === "offline"
      ? "Worker runtime"
      : health.state === "local"
        ? "Local schedule worker"
        : "Shared persistent-agent worker";
    const runtimeStatus = health.runtimeReady ? "ready" : "offline";
    return createElement(
      "li",
      {
        className: "rounded-panel border border-line bg-surface px-4 py-3 text-sm",
        role: "status",
        "aria-live": "polite",
        "data-testid": "worker-health-status",
        "data-runtime-state": health.state,
        "data-runtime-source": health.source,
        "data-runtime-ready": String(health.runtimeReady),
      },
      createElement("p", { className: "font-semibold" }, `${label} · ${runtimeStatus}`),
      createElement("p", { className: "mt-1 text-muted" }, health.detail),
      createElement(
        "div",
        { className: "mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" },
        createElement("span", { "data-testid": "worker-configuration-readiness" }, `Configuration readiness: ${health.configurationReadiness.replaceAll("_", " ")}`),
        createElement("span", { "data-testid": "worker-service-connectivity" }, `Service connectivity: ${health.serviceConnectivity.replaceAll("_", " ")}`),
      ),
    );
  }
  return FleetListStatusRowsInner({
    state,
    loadingCopy: WORKER_HEALTH_LOADING_COPY,
    emptyCopy: "",
    loadingTestId: "worker-health-loading",
    emptyTestId: "worker-health-empty",
    onRetry,
    onViewLog,
  });
}
