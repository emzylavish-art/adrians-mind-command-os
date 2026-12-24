import { useCallback, useEffect, useRef, useState } from "react";
import { conversationSharePath } from "@/lib/mind/conversation-actions";
import { BotBuilder } from "@/components/mind/bot-builder";
import { zoneIsValid } from "@/lib/mind/schedule-clock";
import { getBearerToken } from "@/lib/auth/client";
import { loadMcpWithHttpFallback } from "@/lib/mind/mcp-list-http";
import { inspectWebPage, mcpRegistryCall, mcpRegistryList, mcpRegistryToggle, mcpRegistryTools, mindStatus, paperclipStatus, workerHealth } from "@/lib/mind/server";
import { oauthBoardState } from "@/lib/mind/connection-board";
import { fetchOauthStatusPayload } from "@/lib/mind/service-board-status";
import { logicMenuState, type LogicRoutePublic } from "@/lib/mind/logic-routes";
import {
  runDueSchedules, tickFleet, AGENT_TEMPLATES,
  addAgentFromTemplate,
  addConnection,
  addCustomAgent,
  addMailbox,
  addSchedule,
  setScheduleEnabled,
  setSchedulePolicy,
  approveRunAction,
  approveRunBatch,
  clearFinishedRuns,
  hasUnresolvedRunOutcome,
  isFleetRunAttentionRequired,
  selectFleetRunHistory,
  mergeFleetReconciliationResult,
  isFleetExternalReconciliationCandidate,
  FLEET_EXTERNAL_RECONCILIATION_DELAY_MS,
  maxModelCallsForRun,
  modelCallsUsedForRun,
  revokeRunApproval,
  configureSchedulePolicy,
  reviewMissedSchedule,
  cancelRun,
  deployAgent,
  enqueueConfiguredRun,
  readFleet,
  pauseRun,
  resumeRun,
  togglePin,
  toolCatalog,
} from "@/lib/mind/fleet";
import type { Workspace } from "@/lib/mind/types";
import {
  MCP_LIST_LOAD_TIMEOUT_MS,
  McpListStatusRows,
  McpToolsListStatusRows,
  PcApprovalsListStatusRows,
  WorkerHealthStatusRows,
  startWorkerHealthRefresh,
  isCurrentListGeneration,
  isListAuthRequiredNotice,
  loadMcpList,
  loadMcpToolsList,
  loadPcApprovalsList,
  nextListGeneration,
  onceListRetry,
  runWorkerHealthProbe,
  type FleetListState,
  type McpListState,
  type McpToolRow,
  type McpToolsListState,
  type PcApprovalRow,
  type WorkerHealthState,
} from "@/lib/mind/mcp-list-state";
import {
  PcApprovalActionStatusRows,
  onceRetry,
  runPcApprovalAction,
  snapshotPcApprovalActionParams,
  type PcApprovalActionState,
} from "@/lib/mind/pc-approval-action";
import {
  McpCallActionStatusRows,
  onceRetry as onceMcpCallRetry,
  runMcpTrySelect,
  snapshotMcpTrySelectParams,
  type McpCallActionState,
} from "@/lib/mind/mcp-call-action";
import { CustomConnections } from "@/components/mind/custom-connections";
import { RunCapacityNotice, RunCountsView, RunReconciliationEvidence } from "@/components/mind/run-evidence";
import {
  OpenPageActionStatusRows,
  onceRetry as onceOpenPageRetry,
  runOpenPage,
  snapshotOpenPageParams,
  type OpenPageActionState,
} from "@/lib/mind/open-page-action";
import {
  McpToggleActionStatusRows,
  onceRetry as onceMcpToggleRetry,
  runMcpToggle,
  snapshotMcpToggleParams,
  type McpToggleActionState,
} from "@/lib/mind/mcp-toggle-action";
import {
  FleetMutationFailureBanner,
  onceRetry as onceFleetMutationRetry,
  runFleetMutation,
  snapshotFleetMutationParams,
  type FleetMutationActionState,
  type FleetMutationParams,
  type FleetMutationResult,
} from "@/lib/mind/fleet-mutation-action";

function botAvatarSrc(name: string) {
  const lower = name.toLowerCase();
  if (lower.includes("document") || lower.includes("personal") || lower.includes("content") || lower.includes("knowledge")) return "/avatars/avatar-documents.webp";
  if (lower.includes("research") || lower.includes("data")) return "/avatars/avatar-research.webp";
  if (lower.includes("cod") || lower.includes("build") || lower.includes("browser") || lower.includes("project")) return "/avatars/avatar-build.webp";
  if (lower.includes("notion") || lower.includes("knowledge")) return "/avatars/avatar-notion.webp";
  if (lower.includes("email") || lower.includes("mail")) return "/avatars/avatar-email.webp";
  const pool = [
    "/avatars/avatar-documents.webp",
    "/avatars/avatar-research.webp",
    "/avatars/avatar-build.webp",
    "/avatars/avatar-notion.webp",
    "/avatars/avatar-email.webp",
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash + name.charCodeAt(i) * (i + 1)) % pool.length;
  return pool[hash];
}

function readLocalTool(id: string, ws: Workspace): string {
  if (ws.toolPermissions?.[id] === false) return "This tool is turned off for this workspace. Nothing was read.";
  if (id === "list_projects") {
    if (ws.projects.length === 0) return "No projects stored in this browser.";
    return ws.projects.map((project) => project.name).join("\n");
  }
  if (id === "list_chats") {
    if (ws.chats.length === 0) return "No chats stored in this browser.";
    return ws.chats.map((chat) => chat.title || "Untitled chat").join("\n");
  }
  if (id === "search_notes") {
    const notes = ws.memories.filter((item) => !item.archived && item.text.trim());
    if (notes.length === 0) return "No notes stored in this browser.";
    return notes.slice(0, 12).map((item) => item.text.trim()).join("\n\n");
  }
  if (id === "delegate") return "Delegate is available from Runs. Choose an agent, type a goal, then press Queue run. This card does not start a run by itself.";
  if (id === "web_search") return "This card does not search. Research uses the server search provider. Nothing was searched.";
  if (id === "browser") return "Open a page with the field above. This card does not browse on its own.";
  if (id === "gmail_read" || id === "gmail_send") return "This worker does not use a saved Gmail authorization. Nothing was read or sent.";
  if (id === "model") return "This worker does not call a model. Use Chat for a reply.";
  return "This tool has no local result.";
}

export function FleetPanel({
  mode,
  browserActivity,
  ws,
  setWs,
  onFailure,
  logicRoutes = [],
  providerChoice,
  onSelectProvider,
  initialAgentId = "",
  focusRunId,
  onBotChat,
  onBotRun,
  onBotSchedule,
  onBotSelect,
  focusBotId,
  catalogModels = [],
  ownerKey = null,
  accessToken,
}: {
  browserActivity?: import("react").ReactNode;
  mode: "agents" | "runs" | "connected" | "scheduled" | "tools";
  ws: Workspace;
  setWs: (updater: (prev: Workspace) => Workspace) => void;
  onFailure?: (message: string, retry: () => void, surface?: "mcp" | "browser") => void;
  logicRoutes?: LogicRoutePublic[];
  providerChoice?: string;
  onSelectProvider?: (id: string) => void;
  initialAgentId?: string;
  focusRunId?: string | null;
  onBotChat?: (id: string, newThread?: boolean) => void;
  onBotRun?: (id: string) => void;
  onBotSchedule?: (id: string) => void;
  onBotSelect?: (id: string) => void;
  focusBotId?: string | null;
  catalogModels?: { id: string; label: string }[];
  ownerKey?: string | null;
  accessToken?: string | null;
}) {
  const [note, setNote] = useState<string | null>(null);
  const [toolReadId, setToolReadId] = useState<string | null>(null);
  const [toolRead, setToolRead] = useState<string | null>(null);
  const [mutationState, setMutationState] = useState<FleetMutationActionState>({ status: "idle" });
  const [goal, setGoal] = useState("");
  const [runFilter, setRunFilter] = useState<"all" | "attention">("all");
  const [runSearch, setRunSearch] = useState("");
  const [showAllRuns, setShowAllRuns] = useState(false);
  const [agentId, setAgentId] = useState(initialAgentId);
  const [mailLabel, setMailLabel] = useState("");
  const [mailAddress, setMailAddress] = useState("");
  const [connectionLabel, setConnectionLabel] = useState("");
  const [provider, setProvider] = useState<string>(providerChoice ?? "openai");
  const [gmailBoard, setGmailBoard] = useState<{ state: string; detail: string }>({ state: "Checking", detail: "Checking connection…" });
  const [runGmailConnection, setRunGmailConnection] = useState<{ account: string; version: string } | null>(null);
  const [runMailAccount, setRunMailAccount] = useState("");
  const [runMailRecipients, setRunMailRecipients] = useState("");
  const [runMailSubject, setRunMailSubject] = useState("");
  const [runMailBody, setRunMailBody] = useState("");
  const [connectedRunId, setConnectedRunId] = useState<string | null>(null);
  const connectedRunInFlight = useRef(false);
  const [reconcileRunId, setReconcileRunId] = useState<string | null>(null);
  const reconcileRunInFlight = useRef(false);
  const connectedGeneration = useRef(0);
  const [batchApprovalIds, setBatchApprovalIds] = useState<string[]>([]);
  const [jobName, setJobName] = useState("");
  const [jobInstruction, setJobInstruction] = useState("");
  const [scheduleBand, setScheduleBand] = useState<"jobs" | "new">(initialAgentId ? "new" : "jobs");
  const [jobZone, setJobZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [jobHour, setJobHour] = useState("");
  const [scheduleAgentId, setScheduleAgentId] = useState(initialAgentId);
  const [scheduleError, setScheduleError] = useState("");
  const [workerHealthState, setWorkerHealthState] = useState<WorkerHealthState>({ status: "loading" });
  const workerHealthInFlight = useRef(false);
  const workerHealthGeneration = useRef(0);
  const [pageUrl, setPageUrl] = useState("");
  const [pageNote, setPageNote] = useState<string | null>(null);
  const [openPageActionState, setOpenPageActionState] = useState<OpenPageActionState>({ status: "idle" });
  const [mcpToggleActionState, setMcpToggleActionState] = useState<McpToggleActionState>({ status: "idle" });
  const [mcpServers, setMcpServers] = useState<{ id: string; label: string; kind: string; enabled: boolean }[]>([]);
  const [mcpListState, setMcpListState] = useState<McpListState>({ status: "loading" });
  const mcpListInFlight = useRef(false);
  const mcpListGeneration = useRef(0);
  const [mcpTools, setMcpTools] = useState<McpToolRow[]>([]);
  const [mcpToolsState, setMcpToolsState] = useState<McpToolsListState>({ status: "loading" });
  const [modelCallableTools, setModelCallableTools] = useState<NonNullable<Extract<McpToolsListState, { status: "ready" }>["capabilities"]>>([]);
  const mcpToolsInFlight = useRef(false);
  const mcpToolsGeneration = useRef(0);
  const [mcpCallNote, setMcpCallNote] = useState<string | null>(null);
  const [mcpCallStatus, setMcpCallStatus] = useState<"idle" | "running" | "ok" | "error" | "timeout">("idle");
  const [mcpCallActionState, setMcpCallActionState] = useState<McpCallActionState>({ status: "idle" });
  const [pcApprovals, setPcApprovals] = useState<PcApprovalRow[]>([]);
  const [pcApprovalsState, setPcApprovalsState] = useState<FleetListState<PcApprovalRow>>({ status: "loading" });
  const pcApprovalsInFlight = useRef(false);
  const pcApprovalsGeneration = useRef(0);
  const [pcApprovalNote, setPcApprovalNote] = useState<string | null>(null);
  const [pcApprovalActionState, setPcApprovalActionState] = useState<PcApprovalActionState>({ status: "idle" });

  /** One MCP server list load: loading → ready (maybe empty) or error banner. Timeout + stale guard. */
  function loadMcpServers() {
    if (mcpListInFlight.current) return;
    mcpListInFlight.current = true;
    const generation = nextListGeneration(mcpListGeneration.current);
    mcpListGeneration.current = generation;
    setMcpListState({ status: "loading" });
    void loadMcpList(() => loadMcpWithHttpFallback(() => mcpRegistryList(), "registry", { bearerToken: getBearerToken() }), { timeoutMs: MCP_LIST_LOAD_TIMEOUT_MS })
      .then((next) => {
        if (!isCurrentListGeneration(generation, mcpListGeneration.current)) return;
        setMcpListState(next);
        if (next.status === "ready") {
          setMcpServers(next.servers);
          return;
        }
        setMcpServers([]);
        // auth_required → local dismissible notice in McpListStatusRows; do not escalate to top red banner / Retry storm.
        if (next.status === "error" && !isListAuthRequiredNotice(next.kind)) {
          onFailure?.(next.message, onceListRetry(loadMcpServers), "mcp");
        }
      })
      .finally(() => {
        if (generation === mcpListGeneration.current) mcpListInFlight.current = false;
      });
  }

  /** One MCP tools list load — never swallows failures as []. */
  function loadMcpTools() {
    if (mcpToolsInFlight.current) return;
    mcpToolsInFlight.current = true;
    const generation = nextListGeneration(mcpToolsGeneration.current);
    mcpToolsGeneration.current = generation;
    setMcpToolsState({ status: "loading" });
    void loadMcpToolsList(() => mcpRegistryTools(), { timeoutMs: MCP_LIST_LOAD_TIMEOUT_MS })
      .then((next) => {
        if (!isCurrentListGeneration(generation, mcpToolsGeneration.current)) return;
        setMcpToolsState(next);
        if (next.status === "ready") {
          setMcpTools(next.items);
          setModelCallableTools(next.capabilities);
          return;
        }
        setMcpTools([]);
        setModelCallableTools([]);
        if (next.status === "error" && !isListAuthRequiredNotice(next.kind)) {
          onFailure?.(next.message, onceListRetry(loadMcpTools), "mcp");
        }
      })
      .finally(() => {
        if (generation === mcpToolsGeneration.current) mcpToolsInFlight.current = false;
      });
  }

  /** One PC approvals list load — failed fetch must not look like "nothing pending". */
  function refreshPcApprovals() {
    if (pcApprovalsInFlight.current) return;
    pcApprovalsInFlight.current = true;
    const generation = nextListGeneration(pcApprovalsGeneration.current);
    pcApprovalsGeneration.current = generation;
    setPcApprovalsState({ status: "loading" });
    void loadPcApprovalsList(async () => {
      const res = await fetch("/api/mind/pc/approvals", { credentials: "include" });
      if (!res.ok) {
        throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      }
      return res.json();
    }, { timeoutMs: MCP_LIST_LOAD_TIMEOUT_MS })
      .then((next) => {
        if (!isCurrentListGeneration(generation, pcApprovalsGeneration.current)) return;
        setPcApprovalsState(next);
        if (next.status === "ready") {
          setPcApprovals(next.items);
          return;
        }
        setPcApprovals([]);
        if (next.status === "error" && !isListAuthRequiredNotice(next.kind)) {
          onFailure?.(next.message, onceListRetry(refreshPcApprovals));
        }
      })
      .finally(() => {
        if (generation === pcApprovalsGeneration.current) pcApprovalsInFlight.current = false;
      });
  }

  useEffect(() => {
    if (mode !== "tools") return;
    loadMcpServers();
    loadMcpTools();
    refreshPcApprovals();
    const timer = window.setInterval(refreshPcApprovals, 15_000);
    return () => {
      window.clearInterval(timer);
      // Invalidate in-flight responses when leaving tools mode.
      mcpListGeneration.current = nextListGeneration(mcpListGeneration.current);
      mcpToolsGeneration.current = nextListGeneration(mcpToolsGeneration.current);
      pcApprovalsGeneration.current = nextListGeneration(pcApprovalsGeneration.current);
      mcpListInFlight.current = false;
      mcpToolsInFlight.current = false;
      pcApprovalsInFlight.current = false;
    };
  }, [mode]);
  const [paperclipSnapshot, setPaperclipSnapshot] = useState<{
    state: "loading" | "not_configured" | "unavailable" | "connected";
    message: string;
    agents: { id: string; name: string; status: string }[];
    runs: { id: string; agentId: string; status: string }[];
  } | null>(null);
  const paperclipAttempt = useRef(0);
  function reloadPaperclip() {
    const current = ++paperclipAttempt.current;
    setPaperclipSnapshot({ state: "loading", message: "Checking the real Paperclip service…", agents: [], runs: [] });
    void paperclipStatus()
      .then((status) => {
        if (current !== paperclipAttempt.current) return;
        setPaperclipSnapshot({ state: status.state, message: status.message, agents: status.agents, runs: status.runs });
      })
      .catch(() => {
        if (current !== paperclipAttempt.current) return;
        setPaperclipSnapshot({ state: "unavailable", message: "Paperclip status could not be loaded. No agents were marked as running.", agents: [], runs: [] });
      });
  }
  useEffect(() => {
    if (mode !== "agents") return;
    reloadPaperclip();
    return () => { paperclipAttempt.current += 1; };
  }, [mode]);

  const active = ws.agents.find((agent) => agent.id === agentId && !agent.archived) ?? null;

  /** One workerHealth probe with optional quiet/background refresh behavior, timeout, and stale guard. */
  const loadWorkerHealth = useCallback((options: { showLoading?: boolean; reportGlobalFailure?: boolean } = {}) => {
    if (workerHealthInFlight.current) return;
    workerHealthInFlight.current = true;
    const generation = nextListGeneration(workerHealthGeneration.current);
    workerHealthGeneration.current = generation;
    void runWorkerHealthProbe(
      () => workerHealth(),
      {
        timeoutMs: MCP_LIST_LOAD_TIMEOUT_MS,
        showLoading: options.showLoading,
        reportGlobalFailure: options.reportGlobalFailure,
      },
      () => isCurrentListGeneration(generation, workerHealthGeneration.current),
      setWorkerHealthState,
      (failure) => onFailure?.(failure.message, onceListRetry(loadWorkerHealth)),
    ).finally(() => {
        if (generation === workerHealthGeneration.current) workerHealthInFlight.current = false;
      });
  }, [onFailure]);

  useEffect(() => {
    if (mode !== "connected" && mode !== "runs") return;
    let cancel = false;
    void fetchOauthStatusPayload("/api/mind/oauth/gmail/status").then((status) => {
      if (!cancel) {
        setGmailBoard(oauthBoardState(status));
        setRunGmailConnection(status.state === "connected" && status.accountLabel && status.connectedAt ? { account: status.accountLabel, version: status.connectedAt } : null);
      }
    });
    return () => {
      cancel = true;
    };
  }, [mode]);

  useEffect(() => () => { connectedGeneration.current++; }, []);

  async function executeConnectedRun(runId: string, approvalId: string) {
    if (connectedRunInFlight.current) return;
    connectedRunInFlight.current = true;
    setConnectedRunId(runId);
    const generation = connectedGeneration.current;
    const bearer = getBearerToken();
    try {
      const response = await fetch("/api/mind/fleet/execute", { method: "POST", credentials: "include", headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify({ runId, approvalId }), signal: AbortSignal.timeout(45_000) });
      const result = await response.json() as { ok?: boolean; error?: string; run?: unknown };
      if (generation !== connectedGeneration.current || bearer !== getBearerToken()) return;
      const returned = result.run ? readFleet({ runs: [result.run] }).runs[0] : undefined;
      if (returned?.id === runId) setWs(prev => prev.runs.some(run => run.id === runId) ? { ...prev, runs: prev.runs.map(run => run.id === runId ? returned : run) } : prev);
      setNote(result.ok ? "The connected step returned a receipt. Review its evidence; the overall objective is still unverified." : result.error || "This connected step did not finish. Check its saved receipt before trying again.");
    } catch {
      if (generation === connectedGeneration.current) setNote("The connected-step response was lost. Refresh the saved run before any replacement; it will not be retried automatically.");
    } finally {
      connectedRunInFlight.current = false;
      if (generation === connectedGeneration.current) setConnectedRunId(null);
    }
  }

  async function reconcileModelOperation(runId: string, operationId: string, disposition: "confirmed_not_sent" | "confirmed_dispatched_no_result") {
    if (reconcileRunInFlight.current) return;
    const notSent = disposition === "confirmed_not_sent";
    const confirmation = notSent
      ? "Only continue if you checked this exact operation in the selected provider's activity and confirmed the request was not received. No call will be made now; resuming later requires fresh approval. Reconcile it as NOT SENT?"
      : "Only continue if you checked this exact operation in provider activity and confirmed it was received but no usable reply can be recovered. This closes the run and consumes its per-run call slot; it does not clear any financial reservation. Reconcile it as SENT WITHOUT A RESULT?";
    if (!window.confirm(confirmation)) return;
    reconcileRunInFlight.current = true;
    setReconcileRunId(runId);
    const generation = connectedGeneration.current;
    const bearer = getBearerToken();
    try {
      const response = await fetch("/api/mind/fleet/reconcile-model", {
        method: "POST", credentials: "include",
        headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
        body: JSON.stringify({ runId, operationId, disposition, confirm: "reconcile-model-outcome" }),
        signal: AbortSignal.timeout(15_000),
      });
      const result = await response.json() as { ok?: boolean; error?: string; message?: string; run?: unknown; runEvent?: unknown };
      if (generation !== connectedGeneration.current || bearer !== getBearerToken()) return;
      const parsed = result.run ? readFleet({ runs: [result.run], runEvents: result.runEvent ? [result.runEvent] : [] }) : undefined;
      const returned = parsed?.runs[0];
      const runEvent = parsed?.runEvents.find(item => item.runId === runId);
      if (result.ok && returned?.id === runId) setWs(prev => mergeFleetReconciliationResult(prev, returned, runEvent));
      setNote(result.ok ? result.message || "The model operation was reconciled; review the saved run before continuing." : result.error || "Reconciliation was not confirmed. The operation remains fenced.");
    } catch {
      if (generation === connectedGeneration.current) setNote("The reconciliation response was lost. Refresh the saved run before choosing again; this route never retries the provider call.");
    } finally {
      reconcileRunInFlight.current = false;
      if (generation === connectedGeneration.current) setReconcileRunId(null);
    }
  }

  async function reconcileExternalOperation(runId: string, operationId: string, disposition: "confirmed_not_sent" | "confirmed_dispatched_no_result") {
    if (reconcileRunInFlight.current) return;
    const notSent = disposition === "confirmed_not_sent";
    const confirmation = notSent
      ? `Only continue after checking the native activity for this exact operation ID (${operationId}) and confirming it was not received. This app will not query or call the provider. The run will stay paused; any retry requires explicit resume and fresh approval. Reconcile as NOT SENT?`
      : `Only continue after checking native activity for this exact operation ID (${operationId}) and confirming it was dispatched but no usable result can be recovered. The run will be closed without retry; this does not clear any financial reservation. Reconcile as SENT WITHOUT A RESULT?`;
    if (!window.confirm(confirmation)) return;
    reconcileRunInFlight.current = true;
    setReconcileRunId(runId);
    const generation = connectedGeneration.current;
    const bearer = getBearerToken();
    try {
      const response = await fetch("/api/mind/fleet/reconcile-external", {
        method: "POST", credentials: "include",
        headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
        body: JSON.stringify({ runId, operationId, disposition, confirm: "reconcile-external-outcome" }),
        signal: AbortSignal.timeout(15_000),
      });
      const result = await response.json() as { ok?: boolean; error?: string; message?: string; run?: unknown; runEvent?: unknown };
      if (generation !== connectedGeneration.current || bearer !== getBearerToken()) return;
      const parsed = result.run ? readFleet({ runs: [result.run], runEvents: result.runEvent ? [result.runEvent] : [] }) : undefined;
      const returned = parsed?.runs[0];
      const runEvent = parsed?.runEvents.find(item => item.runId === runId);
      if (result.ok && returned?.id === runId) setWs(prev => mergeFleetReconciliationResult(prev, returned, runEvent));
      setNote(result.ok ? result.message || "The external operation was reconciled; review the saved run before continuing." : result.error || "Reconciliation was not confirmed. The operation remains fenced.");
    } catch {
      if (generation === connectedGeneration.current) setNote("The reconciliation response was lost. Refresh the saved run before choosing again; this route never retries a provider call.");
    } finally {
      reconcileRunInFlight.current = false;
      if (generation === connectedGeneration.current) setReconcileRunId(null);
    }
  }

  async function clearSavedRunHistory(runIds: string[]) {
    const bearer = getBearerToken();
    const generation = connectedGeneration.current;
    try {
      const response = await fetch("/api/mind/fleet/history", { method: "POST", credentials: "include", headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify({ confirm: "delete-finished-run-history", runIds }), signal: AbortSignal.timeout(15_000) });
      const result = await response.json() as { ok?: boolean; removedIds?: string[]; error?: string };
      if (generation !== connectedGeneration.current || bearer !== getBearerToken()) return;
      if (!result.ok || !Array.isArray(result.removedIds)) { setNote(result.error || "History deletion was not confirmed."); return; }
      const removedIds = result.removedIds.filter(id => runIds.includes(id));
      setWs(prev => clearFinishedRuns(prev, removedIds));
    setNote(`Removed ${removedIds.length} saved finished records. Active runs and unresolved outcomes were retained.`);
    } catch { if (generation === connectedGeneration.current) setNote("History deletion could not be verified. Refresh the saved history before trying again."); }
  }

  // After sign-in, refetch MCP list so servers appear without a full reload (one quiet notice).
  useEffect(() => {
    if (mode !== "tools") return;
    if (mcpListState.status !== "unauthenticated") return;
    const refetchIfSignedIn = () => {
      void mindStatus()
        .then((status) => {
          if (status.signedIn === true) loadMcpServers();
        })
        .catch(() => undefined);
    };
    const onFocus = () => refetchIfSignedIn();
    const onVis = () => {
      if (document.visibilityState === "visible") refetchIfSignedIn();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    const poll = window.setInterval(refetchIfSignedIn, 4_000);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
      window.clearInterval(poll);
    };
  }, [mode, mcpListState.status]);

  useEffect(() => {
    if (mode !== "scheduled") return;
    let initialProbeStarted = false;
    const refreshWorkerHealth = () => {
      if (!initialProbeStarted) {
        initialProbeStarted = true;
        loadWorkerHealth();
        return;
      }
      loadWorkerHealth({ showLoading: false, reportGlobalFailure: false });
    };
    const stopRefresh = startWorkerHealthRefresh(refreshWorkerHealth, {
      setInterval: (callback, intervalMs) => window.setInterval(callback, intervalMs),
      clearInterval: (timer) => window.clearInterval(timer),
      subscribeFocus: (callback) => {
        window.addEventListener("focus", callback);
        return () => window.removeEventListener("focus", callback);
      },
      subscribeVisibilityChange: (callback) => {
        document.addEventListener("visibilitychange", callback);
        return () => document.removeEventListener("visibilitychange", callback);
      },
      isVisible: () => document.visibilityState === "visible",
    });
    return () => {
      stopRefresh();
      workerHealthGeneration.current = nextListGeneration(workerHealthGeneration.current);
      workerHealthInFlight.current = false;
    };
  }, [mode, loadWorkerHealth]);


  function executeFleetMutation(current: Workspace, params: FleetMutationParams): FleetMutationResult {
    switch (params.kind) {
      case "add_template":
        return addAgentFromTemplate(current, params.templateName);
      case "add_custom":
        return addCustomAgent(current, {
          name: params.name,
          instructions: params.instructions,
          tools: params.tools,
        });
      case "deploy":
        return deployAgent(current, params.agentId, params.target);
      case "enqueue":
        return enqueueConfiguredRun(current, params.agentId, params.goal, params.inputs);
      case "enqueue_no_agent":
        return { ok: false, error: "Add an agent first." };
      case "add_connection":
        return addConnection(current, params.provider, params.label, false);
      case "add_mailbox":
        return addMailbox(current, params.label, params.address);
      case "add_schedule": {
        const result = addSchedule(
          current,
          params.name,
          params.agentId,
          params.intervalMinutes,
          undefined,
          params.timeZone,
          params.clockHour,
          params.clockMinute,
          params.instruction,
        );
        return result.ok ? { ...result, ws: setScheduleEnabled(result.ws, result.ws.schedules[0].id, false) } : result;
      }
    }
  }

  function runMutation(params: FleetMutationParams) {
    const result = runFleetMutation(params, (snap) => executeFleetMutation(ws, snap));
    if (!result.ok) {
      setMutationState({
        status: "error",
        kind: result.kind,
        message: result.message,
        params: result.params,
      });
      setNote(null);
      const retry = onceFleetMutationRetry(() => runMutation(result.params));
      if (retry) onFailure?.(result.message, retry);
      return false;
    }
    setMutationState({ status: "idle" });
    setWs(() => result.ws);
    setNote(null);
    return true;
  }

  function mutationBanner() {
    return (
      <FleetMutationFailureBanner
        state={mutationState}
        onRetry={
          mutationState.status === "error"
            ? onceFleetMutationRetry(() => runMutation(mutationState.params)) ?? (() => undefined)
            : () => undefined
        }
      />
    );
  }

  if (mode === "agents") {
    const paperclipLabel = paperclipSnapshot?.state === "connected"
      ? "Runtime connected"
      : paperclipSnapshot?.state === "loading"
        ? "Checking runtime"
        : paperclipSnapshot?.state === "not_configured"
          ? "Runtime not configured"
          : "Runtime unavailable";
    return (
      <section className="fleet-bots mx-4 mb-6 space-y-4 md:mx-6">
        <BotBuilder ws={ws} setWs={setWs} onChat={onBotChat} onRun={onBotRun} onSchedule={onBotSchedule} catalogModels={catalogModels} ownerKey={ownerKey} accessToken={accessToken}
          onSelect={onBotSelect} focusBotId={focusBotId}
          onDeploy={(agentId, target) => runMutation(snapshotFleetMutationParams({ kind: "deploy", agentId, target }))}
          onPin={(id) => setWs((prev) => togglePin(prev, "agent", id))} />
        <details className="bot-builder-card px-4 py-1">
          <summary className="min-h-11 cursor-pointer py-2 font-semibold">Start from a template</summary>
          <img src="/brand/bot-template-studio.webp" alt="" width={960} height={320} loading="lazy" className="mb-3 h-28 w-full rounded-panel object-cover" />
          <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {AGENT_TEMPLATES.map((template) => (
              <button key={template.name} type="button" className="inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-3 py-1 text-left text-sm" onClick={() => runMutation(snapshotFleetMutationParams({ kind: "add_template", templateName: template.name }))}>
                <img src={botAvatarSrc(template.name)} alt="" className="bot-avatar-img size-8 shrink-0" />
                Add {template.name}
              </button>
            ))}
          </div>
        </details>
        <div className="mt-3 grid min-w-0 gap-2 rounded-panel border border-line p-3" data-testid="paperclip-runtime-status">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><p className="font-semibold">Paperclip runtime, optional</p><p className="mt-1 text-xs text-muted">Not required. Adrian-owned bots are saved on this device. This card only checks an external service.</p></div>
            <button
              type="button"
              data-testid="paperclip-refresh"
              className="min-h-11 rounded-panel border border-line px-3 text-sm disabled:opacity-50"
              disabled={paperclipSnapshot?.state === "loading"}
              onClick={reloadPaperclip}
            >
              Refresh status
            </button>
          </div>
          <span className={`runtime-status runtime-status--${paperclipSnapshot?.state ?? "loading"}`}>{paperclipLabel}</span>
          <p className="break-words text-sm text-muted" role="status">{paperclipSnapshot?.message ?? "Checking whether a real Paperclip service is available…"}</p>
          {paperclipSnapshot?.state === "connected" ? (
            <div className="grid gap-2 text-sm" data-testid="paperclip-live-agent-list">
              <p>{paperclipSnapshot.agents.length} agent(s) retrieved; {paperclipSnapshot.runs.length} recent run(s) retrieved.</p>
              {paperclipSnapshot.agents.length === 0 ? (
                <p className="text-muted">The service is reachable, but this company has no visible agents.</p>
              ) : (
                <ul className="grid gap-1">
                  {paperclipSnapshot.agents.map((agent) => (
                    <li key={agent.id} className="flex min-w-0 flex-wrap justify-between gap-2 rounded-panel bg-bg px-3 py-2">
                      <span className="min-w-0 break-words">{agent.name}</span>
                      <span className="text-muted">{agent.status}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>
        {mutationBanner()}
        {note && mutationState.status !== "error" ? <p className="mt-3 text-sm text-muted">{note}</p> : null}
      </section>
    );
  }

  if (mode === "runs") {
    const needsAttention = ws.runs.filter(isFleetRunAttentionRequired);
    const agentNames = new Map(ws.agents.map(agent => [agent.id, agent.name]));
    const runs = selectFleetRunHistory(ws.runs, runFilter, runSearch, focusRunId, run => agentNames.get(run.agentId) ?? "Agent", ws.runEvents);
    const capacityAsOf = new Date().toISOString();
    return (
      <section className="page-shell">
        <div className="page-hero mb-4">
        <h2 className="font-display text-3xl font-bold">Agent runs</h2>
        <p className="text-sm text-muted">Local steps use the device worker. Connected model and Gmail steps run only after you review their exact action and choose Run connected step.</p>
        </div>
        <RunCountsView runs={ws.runs} now={capacityAsOf} />
        <RunCapacityNotice runs={ws.runs} now={capacityAsOf} />
        <div className="mt-4 grid gap-2 sm:grid-cols-[minmax(10rem,1fr)_minmax(12rem,2fr)]">
          <label className="grid gap-1 text-sm">Bot<select aria-label="Choose agent" value={active?.id ?? ""} onChange={(event) => setAgentId(event.target.value)} className="min-h-11 min-w-0 rounded-panel border border-line bg-surface px-3 text-sm">
            <option value="">Choose agent</option>
            {ws.agents.filter((agent) => !agent.archived).map((agent) => (
              <option key={agent.id} value={agent.id}>{agent.name}</option>
            ))}
          </select></label>
          <label className="grid gap-1 text-sm">Task<input value={goal} onChange={(event) => setGoal(event.target.value)} placeholder="What should this run do?" className="min-h-11 min-w-0 rounded-panel border border-line bg-surface px-3 text-sm" /></label>
          {active?.tools.some(tool => tool === "gmail_read" || tool === "gmail_send") && <div className="grid min-w-0 gap-2 sm:col-span-2">
            <label className="grid gap-1 text-sm">Gmail account<select value={runMailAccount} onChange={event => setRunMailAccount(event.target.value)} className="min-h-11 rounded-panel border border-line bg-surface px-3"><option value="">Select the connected account</option>{runGmailConnection && <option value={runGmailConnection.account}>{runGmailConnection.account}</option>}</select></label>
            {!runGmailConnection && <p className="text-sm text-muted">Connect Gmail in Settings, then reopen Runs to load its current account and permissions.</p>}
            {active.tools.includes("gmail_send") && <><label className="grid gap-1 text-sm">Recipients<input value={runMailRecipients} onChange={event => setRunMailRecipients(event.target.value)} placeholder="recipient@example.com" className="min-h-11 rounded-panel border border-line bg-surface px-3" /></label><label className="grid gap-1 text-sm">Subject<input maxLength={1000} value={runMailSubject} onChange={event => setRunMailSubject(event.target.value)} className="min-h-11 rounded-panel border border-line bg-surface px-3" /></label><label className="grid gap-1 text-sm">Exact message<textarea maxLength={8000} value={runMailBody} onChange={event => setRunMailBody(event.target.value)} className="min-h-24 rounded-panel border border-line bg-surface p-3" /></label></>}
          </div>}
          <button
            type="button"
            className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink"
            disabled={ws.halted || !active || !goal.trim()}
            onClick={() => {
              if (!active) {
                runMutation(snapshotFleetMutationParams({ kind: "enqueue_no_agent", goal }));
                return;
              }
              const gmail = runGmailConnection && runMailAccount === runGmailConnection.account ? { accountId: runMailAccount, connectionVersion: runGmailConnection.version, recipients: runMailRecipients.split(",").map(value => value.trim()).filter(Boolean), subject: runMailSubject, body: runMailBody } : undefined;
              if (runMutation(snapshotFleetMutationParams({ kind: "enqueue", agentId: active.id, goal, inputs: { gmail_read: gmail, gmail_send: gmail } }))) setGoal("");
            }}
          >
            Queue run
          </button>
          <button
            type="button"
            className="min-h-11 rounded-panel border border-line px-3 text-sm"
            onClick={() => setWs((prev) => tickFleet(prev, { now: new Date().toISOString(), workerId: "browser-worker" }))}
          >
            Run worker once
          </button>
        </div>
        {mutationBanner()}
        {note && mutationState.status !== "error" ? <p className="mt-3 text-sm text-muted">{note}</p> : null}
        <div className="mt-4 flex flex-wrap gap-2" aria-label="Run filters" role="group">
          <button type="button" aria-pressed={runFilter === "all"} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => setRunFilter("all")}>All runs ({ws.runs.length})</button>
          <button type="button" aria-pressed={runFilter === "attention"} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => setRunFilter("attention")}>Needs attention ({needsAttention.length})</button>
          <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => {
            const url = URL.createObjectURL(new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), runs: ws.runs, events: ws.runEvents, browserSessions: ws.browserSessions }, null, 2)], { type: "application/json" }));
            const anchor = document.createElement("a"); anchor.href = url; anchor.download = "adrian-run-history.json"; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}>Download run history</button>
          <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => {
            const finished = ws.runs.filter(run => ["completed", "failed", "canceled"].includes(run.state) && !hasUnresolvedRunOutcome(run));
            if (finished.length && window.confirm(`Delete ${finished.length} finished run records and their execution evidence? Download history first if you need a copy. Unresolved outcomes and evidence needed by active parents will be retained.`)) void clearSavedRunHistory(finished.map(run => run.id));
          }}>Clear finished history…</button>
        </div>
        <label className="mt-3 grid gap-1 text-sm">Search saved runs
          <div className="flex flex-wrap gap-2">
            <input type="search" aria-label="Search saved runs" value={runSearch} onChange={event => setRunSearch(event.target.value)} placeholder="Task, agent, status, run ID, or operation ID" className="min-h-11 min-w-0 flex-1 rounded-panel border border-line bg-surface px-3" />
            {runSearch.trim() && <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setRunSearch("")}>Clear search</button>}
          </div>
          <span className="text-xs text-muted">Searches the saved task, agent, run ID, status, error, operation ID, reconciliation outcome, timestamp, and recorded run events without changing the run.</span>
        </label>
        <details className="mt-3 rounded-panel border border-line p-3">
          <summary className="min-h-11 cursor-pointer py-2 text-sm">Authorizations · {ws.runs.filter(run => run.pendingApproval?.state === "granted").length} active</summary>
          <p className="text-sm text-muted">Every authorization covers its reviewed destination once and expires after five minutes. Select pending requests below to authorize a bounded batch in one project. Connected steps still require explicit dispatch.</p>
          <button type="button" disabled={!batchApprovalIds.length || ws.halted} className="mt-2 min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => {
            const requests = ws.runs.filter(run => run.pendingApproval && batchApprovalIds.includes(run.pendingApproval.id)).map(run => ({ runId: run.id, approvalId: run.pendingApproval!.id }));
            if (requests.length !== batchApprovalIds.length) { setNote("A selected request changed. Review and select the current actions again."); return; }
            const projectId = ws.runs.find(run => run.id === requests[0]?.runId)?.configuration?.projectId ?? null;
            const result = approveRunBatch(ws, requests, projectId, 50);
            if (!result.ok) { setNote(result.error); return; }
            setWs(prev => { const checked = approveRunBatch(prev, requests, projectId, 50); return checked.ok ? checked.ws : prev; });
            setBatchApprovalIds([]);
          }}>Authorize {batchApprovalIds.length} selected actions once</button>
          <ul className="mt-2 space-y-2 text-xs text-muted">{ws.runs.flatMap(run => [...(run.approvalHistory ?? []), ...(run.pendingApproval ? [run.pendingApproval] : [])].map(approval => ({ run, approval }))).sort((a, b) => b.approval.updatedAt.localeCompare(a.approval.updatedAt)).slice(0, 100).map(({ run, approval }) => <li key={`${run.id}:${approval.id}:${approval.state}`} className="break-words">{approval.tool} · {approval.destination} · {approval.state} · {new Date(approval.updatedAt).toLocaleString()}{approval.batchId ? " · batch authorization" : ""}</li>)}</ul>
        </details>
        <ul className="mt-4 space-y-3">
          {ws.runs.length === 0 && (
            <li className="empty-state">
              <img src="/empty/empty-activity.svg" alt="" />
              <p className="font-semibold">No runs yet</p>
              <p className="text-sm text-muted">Queue a run, then press Run worker once.</p>
            </li>
          )}
          {runs.length === 0 && ws.runs.length > 0 && <li className="text-sm text-muted">{runSearch.trim() ? <>No runs match <q>{runSearch.trim()}</q>. Clear the search to see other saved runs.</> : runFilter === "attention" ? "No runs need attention." : "No saved runs match the current view."}</li>}
          {(showAllRuns ? runs : runs.slice(0, 20)).map((run) => {
            const events = ws.runEvents.filter((item) => item.runId === run.id);
            const externalOperation = run.externalOperation;
            const externalReconciliationEligible = isFleetExternalReconciliationCandidate(run);
            const externalClaimTime = externalOperation ? Date.parse(externalOperation.startedAt) : Number.NaN;
            const externalClaimTooSoon = externalOperation?.state === "dispatching"
              && (!Number.isFinite(externalClaimTime) || Date.now() < externalClaimTime + FLEET_EXTERNAL_RECONCILIATION_DELAY_MS);
            return (
            <li key={run.id} id={`run-${run.id}`} tabIndex={-1} className={`rounded-panel border bg-surface p-3 text-sm ${run.id === focusRunId ? "border-accent" : "border-line"}`}>
              <p className="break-words font-semibold">{run.goal}</p>
              <p className="text-muted">{ws.agents.find((agent) => agent.id === run.agentId)?.name ?? "Agent"} · {run.state.replaceAll("_", " ")}</p>
              {run.configuration && <p className="text-xs text-muted">Agent version {run.configuration.version} · Project {run.configuration.projectId ? ws.projects.find(project => project.id === run.configuration?.projectId)?.name ?? run.configuration.projectId : "workspace"} · Memory {run.configuration.memory}</p>}
              {run.plan.length > 0 && <p className="mt-1 text-xs text-muted">Plan: {run.plan.map((step) => step.tool).join(" → ")}. Missing tools wait. They are not marked done.</p>}
              {run.result ? <p className="mt-1 whitespace-pre-wrap">{run.result}</p> : null}
              {run.error ? <p className="mt-1 text-danger">{run.error}</p> : null}
              <RunReconciliationEvidence run={run} events={events} />
              {run.verification && <p className="mt-1 text-sm text-muted">{run.verification.state === "verified" ? "Objective verified" : run.verification.state === "not_met" ? "Objective not met" : "Objective not verified"}: {run.verification.detail}</p>}
              {!!run.stepResults?.length && <details className="mt-2">
                <summary className="min-h-11 cursor-pointer py-2">Execution evidence · {run.stepResults.length} steps</summary>
                {run.stepResults.map(result => <section key={result.id} className="mt-2 border-t border-line pt-2">
                  <p className="font-semibold">{result.tool} · {result.status} · {new Date(result.at).toLocaleString()}</p>
                  {result.receipt && <p className="text-xs text-muted">Receipt: {result.receipt.provider ?? result.receipt.accountId} · {result.receipt.model ?? result.receipt.operationId}</p>}
                  <p className="whitespace-pre-wrap break-words">{result.text}</p>
                  {result.truncated && <p className="text-muted">Stored excerpt: {result.text.length.toLocaleString()} of {result.originalLength.toLocaleString()} characters. The omitted content is not available in this run.</p>}
                  {result.sources.map(source => <p key={source.id} className="break-words">{source.title} · {/^https?:\/\//i.test(source.url) ? <a className="underline" href={source.url} target="_blank" rel="noreferrer">{source.url}</a> : source.url}</p>)}
                </section>)}
              </details>}
              {run.pendingApproval && ["requested", "granted"].includes(run.pendingApproval.state) && <div className="mt-2 rounded-panel border border-line p-3" aria-label="Exact action authorization">
                <p className="font-semibold">{run.pendingApproval.state === "granted" ? "Authorized once" : "Review action"}: {run.pendingApproval.tool}</p>
                <p className="break-words">Destination: {run.pendingApproval.destination}</p>
                <p className="text-xs text-muted">Expires {new Date(run.pendingApproval.expiresAt).toLocaleString()}. Changes to the task, plan or agent invalidate this authorization.</p>
                {run.pendingApproval.tool === "model" && <p className="text-sm text-muted">One request to this selected provider. Its price may be unknown; no alternate provider or automatic retry is authorized.</p>}
                {run.plan[run.step]?.input?.subject && <p>Subject: {run.plan[run.step]?.input?.subject}</p>}
                {run.plan[run.step]?.input?.body && <p className="whitespace-pre-wrap">{run.plan[run.step]?.input?.body}</p>}
                {run.pendingApproval.state === "requested" && <label className="mt-2 flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={batchApprovalIds.includes(run.pendingApproval.id)} onChange={event => { const id = run.pendingApproval!.id; setBatchApprovalIds(previous => event.target.checked ? [...new Set([...previous, id])] : previous.filter(item => item !== id)); }} />Include this exact action in the batch review</label>}
              </div>}
              {events.length > 0 && <details className="mt-2">
                <summary className="min-h-11 cursor-pointer py-2 text-sm">History · {events.length} events</summary>
                <ul className="space-y-1 text-xs text-muted">
                  {events.map((item) => <li key={item.id} className="break-words"><time dateTime={item.at}>{new Date(item.at).toLocaleString()}</time> · {item.kind.replaceAll("_", " ")} · {item.detail}</li>)}
                </ul>
              </details>}
              <div className="mt-2 flex flex-wrap gap-2">
                {(run.state === "queued" || run.state === "running") ? <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setWs((prev) => pauseRun(prev, run.id))}>Pause</button> : null}
                {hasUnresolvedRunOutcome(run) && <p className="self-center text-sm text-muted">Review the existing operation before retrying.</p>}
                {externalReconciliationEligible && <details className="mt-2 basis-full rounded-panel border border-danger/40 p-3">
                  <summary className="min-h-11 cursor-pointer py-2 font-semibold">Reconcile uncertain external operation</summary>
                  <p className="text-sm text-muted">Tool · {run.plan[run.step]?.tool ?? "unknown"} · operation · <code className="break-all">{externalOperation!.id}</code></p>
                  <p className="mt-1 text-sm text-muted">Check this exact operation in the native provider or browser activity. This action only records your decision; this app will not query the provider. If you cannot verify the outcome, leave it fenced.</p>
                  {externalClaimTooSoon && <p className="mt-1 text-sm text-muted">A dispatching claim is protected for two minutes. Wait, refresh, then check the native activity before reconciling.</p>}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" disabled={reconcileRunId !== null || connectedRunId === run.id || externalClaimTooSoon} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => void reconcileExternalOperation(run.id, externalOperation!.id, "confirmed_not_sent")}>
                      {reconcileRunId === run.id ? "Reconciling…" : "I verified it was not sent"}
                    </button>
                    <button type="button" disabled={reconcileRunId !== null || connectedRunId === run.id || externalClaimTooSoon} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => void reconcileExternalOperation(run.id, externalOperation!.id, "confirmed_dispatched_no_result")}>
                      {reconcileRunId === run.id ? "Reconciling…" : "I verified it was sent; no result is recoverable"}
                    </button>
                  </div>
                </details>}
                {run.modelOperation && ["claimed", "uncertain"].includes(run.modelOperation.state) && <details className="mt-2 basis-full rounded-panel border border-danger/40 p-3">
                  <summary className="min-h-11 cursor-pointer py-2 font-semibold">Reconcile uncertain model operation</summary>
                  <p className="text-sm text-muted">Provider · {run.modelOperation.provider} · operation · <code className="break-all">{run.modelOperation.id}</code></p>
                  <p className="mt-1 text-sm text-muted">Fleet allowance · {modelCallsUsedForRun(run)} of {maxModelCallsForRun(run)} calls reserved or used. Check this exact operation in provider activity before choosing. {run.modelOperation.state === "claimed" ? "A live claim is protected for two minutes; if no final provider receipt exists, wait and refresh before reconciling." : "This result is unconfirmed and will not be retried automatically."}</p>
                  <p className="mt-1 text-xs text-muted">This only changes Fleet's call-count state. Any unknown financial reservation remains separate and must be reviewed in Spending controls. If you cannot verify the outcome, leave it fenced.</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" disabled={reconcileRunId !== null || connectedRunId === run.id} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => void reconcileModelOperation(run.id, run.modelOperation!.id, "confirmed_not_sent")}>
                      {reconcileRunId === run.id ? "Reconciling…" : "I verified it was not sent"}
                    </button>
                    <button type="button" disabled={reconcileRunId !== null || connectedRunId === run.id} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => void reconcileModelOperation(run.id, run.modelOperation!.id, "confirmed_dispatched_no_result")}>
                      {reconcileRunId === run.id ? "Reconciling…" : "I verified it was sent; no reply is recoverable"}
                    </button>
                  </div>
                </details>}
                {(run.state === "paused" || run.state === "waiting_external") && !hasUnresolvedRunOutcome(run) ? <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setWs((prev) => resumeRun(prev, run.id))}>{run.state === "waiting_external" ? "Retry this step" : "Resume"}</button> : null}
                {!["completed", "failed", "canceled"].includes(run.state) ? <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setWs((prev) => cancelRun(prev, run.id))}>Stop run</button> : null}
                {run.state === "waiting_approval" && run.pendingApproval?.state === "requested" ? <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setWs((prev) => approveRunAction(prev, run.id, run.pendingApproval!.id))}>Approve this action once</button> : null}
                {run.pendingApproval && ["requested", "granted"].includes(run.pendingApproval.state) ? <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setWs((prev) => revokeRunApproval(prev, run.id))}>Revoke authorization</button> : null}
                {run.pendingApproval?.state === "granted" && ["model", "gmail_read", "gmail_send"].includes(run.pendingApproval.tool) && !["paused", "failed", "canceled", "completed"].includes(run.state) && <button type="button" disabled={connectedRunId !== null || ws.halted} className="min-h-11 rounded-panel border border-line px-3" onClick={() => void executeConnectedRun(run.id, run.pendingApproval!.id)}>{connectedRunId === run.id ? "Running connected step…" : "Run connected step"}</button>}
              </div>
            </li>
          ); })}
        </ul>
        {runs.length > 20 && <button type="button" aria-expanded={showAllRuns} className="mt-3 min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => setShowAllRuns(!showAllRuns)}>{showAllRuns ? "Show fewer runs" : "Show older runs"}</button>}
      </section>
    );
  }

  if (mode === "connected") {
    return (
      <section className="page-shell">
        <div className="page-hero mb-4">
          <h2 className="font-display text-3xl font-bold">Connected apps</h2>
          <p className="text-sm text-muted">Connection records do not store API keys or OAuth tokens. Gmail status below is the server authorization record, not a claim that a mailbox was opened.</p>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <select
            aria-label="Connection provider"
            value={provider}
            onChange={(event) => {
              const next = event.target.value;
              setProvider(next);
              onSelectProvider?.(next);
            }}
            className="min-h-11 rounded-panel border border-line bg-surface px-3 text-sm"
          >
            {["grok"].map((item) => {
              const label = "Grok";
              const route = logicRoutes.find((row) => row.id === item);
              const menu = route ? logicMenuState(route, route.id) : null;
              return (
                <option key={item} value={item} disabled={menu ? !menu.selectable : false}>
                  {menu ? `${menu.label} · ${route?.state}` : label}
                </option>
              );
            })}
            {catalogModels.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <input value={connectionLabel} onChange={(event) => setConnectionLabel(event.target.value)} placeholder="Connection name" className="min-h-11 rounded-panel border border-line bg-surface px-3 text-sm" />
          <button
            type="button"
            className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink"
            onClick={() => {
              const stored = provider === "nemotron" ? "openrouter" : provider === "grok" || provider === "openai" || provider === "anthropic" || provider === "gemini" || provider === "openrouter" || provider === "ollama" ? provider : null;
              const label = provider === "nemotron" && !connectionLabel.trim() ? "Nemotron" : connectionLabel;
              if (stored) runMutation(snapshotFleetMutationParams({ kind: "add_connection", provider: stored, label }));
              else {
                onSelectProvider?.(provider);
                setNote("That route is selected for chat. It is not stored as an API key.");
              }
            }}
          >
            Add connection
          </button>
        </div>
        <ul className="mt-4 space-y-2">
          {ws.connections.length === 0 && <li className="text-sm text-muted">No extra connections yet. Chat still uses the server Grok key only when you press Send.</li>}
          {ws.connections.map((item) => (
            <li key={item.id} id={`connection-${item.id}`} tabIndex={-1} className="dense-card dense-row text-sm">
              {item.label} · {item.provider} · {logicRoutes.find((row) => row.id === (item.provider as string))?.reason ?? (item.status === "server-configured" ? "Server key present. Live call not verified." : "Not configured. It cannot be selected.")} · secret stored: no
            </li>
          ))}
        </ul>
        <div className="mt-6 flex flex-wrap gap-2">
          <input value={mailLabel} onChange={(event) => setMailLabel(event.target.value)} placeholder="Mailbox label" className="min-h-11 rounded-panel border border-line bg-surface px-3 text-sm" />
          <input value={mailAddress} onChange={(event) => setMailAddress(event.target.value)} placeholder="name@example.com" className="min-h-11 rounded-panel border border-line bg-surface px-3 text-sm" />
          <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => runMutation(snapshotFleetMutationParams({ kind: "add_mailbox", label: mailLabel, address: mailAddress }))}>Add mailbox record</button>
          <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => document.getElementById("owner-service-board")?.scrollIntoView({ behavior: "smooth", block: "start" })}>Google cards</button>
        </div>
        <p className="mt-4 text-sm" data-testid="gmail-oauth-status">Gmail OAuth: {gmailBoard.state}. {gmailBoard.detail}</p>
        <ul className="mt-3 space-y-2">
          {ws.mailboxes.map((item) => (
            <li key={item.id} className="text-sm text-muted">{item.label} · {item.address} · local record {item.status}. This is not the OAuth session.</li>
          ))}
        </ul>
        {mutationBanner()}
        {note && mutationState.status !== "error" ? <p className="mt-3 text-sm text-muted">{note}</p> : null}
      </section>
    );
  }

  if (mode === "scheduled") {
    return (
      <section className="page-shell">
        <div className="page-hero mb-4 flex items-center gap-3">
          <img src="/brand/logo-mark.jpg" alt="" className="size-8 rounded-lg" />
          <div>
            <h2 className="font-display text-3xl font-bold">Scheduled</h2>
            <p className="text-sm text-muted">Saved schedules remain saved. The status below reports worker runtime only; configuration readiness and provider connectivity are not checked here.</p>
          </div>
        </div>
        <ul className="mb-2 space-y-2">
          <WorkerHealthStatusRows state={workerHealthState} onRetry={onceListRetry(loadWorkerHealth)} />
        </ul>
        <nav className="mt-3 flex flex-wrap gap-2" aria-label="Schedule groups">
          {([
            ["jobs", "Jobs"],
            ["new", "New job"],
          ] as const).map(([id, label]) => (
            <button key={id} type="button" className={`min-h-11 rounded-panel border px-3 text-sm ${scheduleBand === id ? "border-accent bg-accent text-accent-ink" : "border-line"}`} aria-pressed={scheduleBand === id} onClick={() => setScheduleBand(id)}>{label}</button>
          ))}
        </nav>
        <details className="mt-2 rounded-panel border border-line px-3 py-2 text-sm">
          <summary className="min-h-11 cursor-pointer">Worker command</summary>
          <p className="pb-2 text-xs text-muted">One pass: node --experimental-strip-types scripts/schedule-tick.mjs. Stay up: node --experimental-strip-types scripts/schedule-worker.mjs. Interval: MIND_WORKER_INTERVAL_MS.</p>
        </details>
        <div id="owner-scheduled" className="solid-form mt-4" hidden={scheduleBand !== "new"}>
          <p className="text-sm text-muted">Save a daily job, then choose Turn on to queue it while Adrian is open.</p>
          <div className="job-fields mt-3">
          <label className="text-sm">Name
            <input value={jobName} onChange={(event) => setJobName(event.target.value)} placeholder="Morning notes" aria-label="Job name" className="mt-1 min-h-11 w-full rounded-panel border border-line bg-surface px-3 text-sm" />
          </label>
          <label className="text-sm">Task instruction
            <textarea maxLength={2000} value={jobInstruction} onChange={(event) => setJobInstruction(event.target.value)} className="block min-h-11 w-full rounded-panel border border-line bg-surface p-2" />
          </label>
          <label className="text-sm">Time zone
            <input value={jobZone} onChange={(event) => setJobZone(event.target.value)} placeholder="America/Chicago" aria-label="Time zone" className="mt-1 min-h-11 w-full rounded-panel border border-line bg-surface px-3 text-sm" />
          </label>
          <label className="text-sm">Time
            <input type="time" step="60" value={jobHour} onChange={(event) => setJobHour(event.target.value)} aria-label="Time" className="mt-1 min-h-11 w-full rounded-panel border border-line bg-surface px-3 text-sm" />
          </label>
          <label className="text-sm">Agent
            <select aria-label="Schedule agent" value={scheduleAgentId} onChange={(event) => setScheduleAgentId(event.target.value)} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-surface px-3 text-sm">
              <option value="">Choose an agent</option>
              {ws.agents.filter((agent) => !agent.archived).map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
            </select>
          </label>
          <div className="flex items-end gap-2">
          <button
            type="button"
            className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink"
            disabled={ws.halted || !scheduleAgentId}
            onClick={() => {
              const [hour, minute] = jobHour.split(":").map(Number);
              if (!jobInstruction.trim()) { setScheduleError("Enter the task for the agent."); return; }
              if (!jobName.trim()) { setScheduleError("Enter a job name."); return; }
              if (!jobHour.trim() || !Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
                setScheduleError("Choose an hour and minute.");
                return;
              }
              if (!zoneIsValid(jobZone.trim())) { setScheduleError("Enter a valid time zone, such as America/New_York."); return; }
              if (!ws.agents.some((agent) => agent.id === scheduleAgentId && !agent.archived)) {
                setScheduleError("Choose an active bot.");
                return;
              }
              setScheduleError("");
              const saved = runMutation(snapshotFleetMutationParams({
                kind: "add_schedule",
                name: jobName,
                instruction: jobInstruction.trim(),
                agentId: scheduleAgentId,
                intervalMinutes: 1440,
                timeZone: jobZone.trim(),
                clockHour: hour,
                clockMinute: minute,
              }));
              if (saved) {
                setJobName("");
                setJobInstruction("");
                setJobHour("");
                setScheduleAgentId("");
                setScheduleBand("jobs");
              }
            }}
          >
            Add daily job
          </button>
          {!scheduleAgentId ? <p className="text-xs text-muted">Choose an agent before saving this job.</p> : null}
          </div>
          {scheduleError && <p role="alert" className="text-sm text-danger">{scheduleError}</p>}
        </div>
        </div>
        <div hidden={scheduleBand !== "jobs"}>
        <button type="button" className="mt-3 min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => setWs((prev) => runDueSchedules(prev, new Date().toISOString()))}>Run due schedules</button>
        <ul className="mt-4 space-y-2">
          {ws.schedules.length === 0 && (
            <li className="empty-state">
              <img src="/empty/empty-activity.svg" alt="" />
              <p className="font-semibold">No schedules yet</p>
              <p className="text-sm text-muted">Add a daily job to queue local work.</p>
            </li>
          )}
          {ws.schedules.map((job) => {
            const bot = ws.agents.find((agent) => agent.id === job.agentId);
            const blocked = !bot || bot.archived;
            return (
            <li key={job.id} id={`schedule-${job.id}`} tabIndex={-1} className="dense-card p-3 text-sm">
              <p className="font-semibold">{job.name}</p>
              <p className="text-sm">Task: {job.instruction || job.name}</p>
              <p className="text-sm text-muted">Runs in an open browser or a running local schedule worker.</p>
              <p className="mt-1 text-sm text-muted">{job.enabled ? (blocked ? "Blocked" : "On") : "Off"} · {bot?.name ?? "No bot assigned"}</p>
              <p className="text-sm text-muted">{job.clockHour == null ? `Every ${job.intervalMinutes} minutes` : `Daily at ${String(job.clockHour).padStart(2, "0")}:${String(job.clockMinute ?? 0).padStart(2, "0")} ${job.timeZone || "UTC"}`}</p>
              {blocked ? <p className="text-sm text-danger">{bot?.archived ? "Agent archived" : "Agent unavailable"}</p> : <p className="text-sm text-muted">Next due in your local time <time dateTime={job.nextRunAt}>{new Date(job.nextRunAt).toLocaleString()}</time></p>}
              {job.chatId && ws.chats.some((chat) => chat.id === job.chatId) && <a className="underline" href={conversationSharePath(job.chatId, ["chat"])}>Open conversation</a>}
              {job.lastQueuedRunId && <p>Last occurrence: {ws.runs.find((run) => run.id === job.lastQueuedRunId)?.state ?? "Run record unavailable"}</p>}
              {job.lastRunAt && <p>Last execution finished: {new Date(job.lastRunAt).toLocaleString()} · Objective {job.lastVerification === "verified" ? "verified" : "not verified"}</p>}
              {job.lastAttemptAt && <p>Last attempt: {new Date(job.lastAttemptAt).toLocaleString()}</p>}
              {job.lastAdmissionError === undefined && job.lastError && job.lastError !== job.lastExecutionError && <p className="text-sm text-danger"><span>Saved status: </span><span>{job.lastError}</span></p>}
              {job.lastAdmissionError && <p className="text-sm text-danger"><span>Next occurrence: </span><span>{job.lastAdmissionError}</span></p>}
              {job.lastExecutionError && <p className="text-sm text-danger"><span>Last execution: </span><span>{job.lastExecutionError}</span></p>}
              {!!job.missedOccurrences && <p>Missed occurrences detected: {job.missedOccurrences}</p>}
              {job.clockHour == null && <label className="mt-2 block">Interval timing <select aria-label={`Interval timing for ${job.name}`} value={job.timing ?? "fixed_rate"} className="min-h-11 rounded-panel border border-line bg-surface px-2" onChange={event => setWs(prev => configureSchedulePolicy(prev, job.id, { timing: event.target.value === "fixed_delay" ? "fixed_delay" : "fixed_rate" }))}>
                <option value="fixed_rate">Keep original time</option><option value="fixed_delay">Delay from each execution</option>
              </select></label>}
              {job.chatId && <label className="mt-2 block">Completed result destination
                <select disabled={ws.halted} value={job.resultDelivery ?? "runs"} className="ml-2 min-h-11 rounded-panel border border-line bg-surface px-2" onChange={(event) => setWs((prev) => setSchedulePolicy(prev, job.id, { resultDelivery: event.target.value === "conversation" ? "conversation" : "runs" }))}>
                  <option value="runs">Runs only</option><option value="conversation">Runs and linked conversation</option>
                </select>
              </label>}
              <label className="mt-2 block">Missed work <select aria-label={`Missed work for ${job.name}`} value={job.missedPolicy ?? "latest"} className="min-h-11 rounded-panel border border-line bg-surface px-2" onChange={event => setWs(prev => configureSchedulePolicy(prev, job.id, { missedPolicy: event.target.value as "latest" | "skip" | "ask" | "all" }))}>
                <option value="latest">Run the latest occurrence once</option><option value="skip">Skip late work</option><option value="ask">Ask before recovering late work</option><option value="all">Recover all occurrences as capacity becomes available</option>
              </select></label>
              {job.recoveryPending && <div className="mt-2 flex flex-wrap gap-2"><button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setWs(prev => reviewMissedSchedule(prev, job.id, true))}>Recover latest missed occurrence</button><button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setWs(prev => reviewMissedSchedule(prev, job.id, false))}>Skip missed work and resume</button></div>}
              {blocked && <label className="mt-2 block text-sm">Reassign bot
                <select value="" className="ml-2 min-h-11 max-w-full rounded-panel border border-line bg-surface px-2" onChange={(event) => {
                  const id = event.target.value;
                  setWs((prev) => ({ ...prev, schedules: prev.schedules.map((item) => item.id === job.id ? { ...item, agentId: id, lastAdmissionError: "", lastError: "" } : item) }));
                }}>
                  <option value="" disabled>Choose an agent</option>
                  {ws.agents.filter((agent) => !agent.archived).map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                </select>
              </label>}
              <button type="button" disabled={!job.enabled && (blocked || ws.halted)} className="mt-2 min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => setWs((prev) => setScheduleEnabled(prev, job.id, !job.enabled))}>{job.enabled ? "Turn off" : "Turn on for next occurrence"}</button>
              {!job.enabled && !blocked && job.nextRunAt < new Date().toISOString() && <button type="button" disabled={ws.halted} className="ml-2 min-h-11 rounded-panel border border-line px-3" onClick={() => setWs((prev) => setScheduleEnabled(prev, job.id, true, new Date().toISOString(), true))}>Queue one missed occurrence on next check</button>}
            </li>
          ); })}
        </ul>
        {mutationBanner()}
        {note && mutationState.status !== "error" ? <p className="mt-3 text-sm text-muted">{note}</p> : null}
        </div>
      </section>
    );
  }


  return (
    <section className="page-shell">
      <div className="page-hero mb-4">
        <div className="flex items-center gap-3">
          <img src="/brand/logo-mark.jpg" alt="" className="size-8 rounded-lg" />
          <div>
            <h2 className="font-display text-3xl font-bold">Tools</h2>
            <p className="text-sm text-muted">Local reads run in the worker. Open page reads one public page and does not sign in. Image, video, and model calls are not made here.</p>
          </div>
        </div>
      </div>
      {browserActivity}
      <div id="owner-tools" className="mt-4 flex flex-wrap gap-2">
        <input value={pageUrl} onChange={(event) => setPageUrl(event.target.value)} placeholder="https://example.com" className="min-h-11 min-w-0 flex-1 rounded-panel border border-line bg-surface px-3 text-sm" />
        <button
          type="button"
          className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink"
          onClick={() => {
            const params = snapshotOpenPageParams(pageUrl);
            const run = () => {
              setOpenPageActionState({ status: "running", url: params.url });
              void runOpenPage(params, inspectWebPage).then((result) => {
                if (result.ok) {
                  setOpenPageActionState({ status: "ok", note: result.note });
                  setPageNote(result.note);
                  return;
                }
                setOpenPageActionState({
                  status: "error",
                  kind: result.kind,
                  message: result.message,
                  params: result.params,
                });
                setPageNote(null);
                const retry = onceOpenPageRetry(() => run());
                if (retry) onFailure?.(result.message, retry);
              });
            };
            run();
          }}
        >
          Open page
        </button>
      </div>
      <OpenPageActionStatusRows
        state={openPageActionState}
        onRetry={
          openPageActionState.status === "error"
            ? onceOpenPageRetry(() => {
                const params = openPageActionState.params;
                const run = () => {
                  setOpenPageActionState({ status: "running", url: params.url });
                  void runOpenPage(params, inspectWebPage).then((result) => {
                    if (result.ok) {
                      setOpenPageActionState({ status: "ok", note: result.note });
                      setPageNote(result.note);
                      return;
                    }
                    setOpenPageActionState({
                      status: "error",
                      kind: result.kind,
                      message: result.message,
                      params: result.params,
                    });
                    setPageNote(null);
                    const retry = onceOpenPageRetry(() => run());
                    if (retry) onFailure?.(result.message, retry);
                  });
                };
                run();
              }) ?? (() => undefined)
            : () => undefined
        }
      />
      {pageNote && openPageActionState.status !== "error" ? (
        <p className="mt-3 whitespace-pre-wrap text-sm text-muted">{pageNote}</p>
      ) : null}
      <ul className="tool-list mt-4 space-y-2 text-sm">
        {toolCatalog().map((tool) => (
          <li key={tool.id}>
            <button
              type="button"
              className="tool-card dense-card flex w-full flex-col gap-1 p-3 text-left"
              data-available={tool.available ? "true" : "false"}
              aria-pressed={toolReadId === tool.id}
              onClick={() => {
                setToolReadId(tool.id);
                setToolRead(readLocalTool(tool.id, ws));
              }}
            >
              <span className="font-semibold">{tool.name} · {tool.available ? "Available" : "Not available"}</span>
              <span className="text-xs text-muted">{tool.reason}</span>
            </button>
          </li>
        ))}
      </ul>
      {toolRead ? (
        <section className="tool-read mt-4 rounded-panel border border-line bg-surface p-4 text-sm" aria-live="polite">
          <p className="font-semibold">Result</p>
          <pre className="mt-2 whitespace-pre-wrap text-sm text-muted">{toolRead}</pre>
        </section>
      ) : null}

      <div className="mt-6 space-y-3">
        <h3 className="font-semibold">PC shell approvals</h3>
        <p className="text-sm text-muted">Non-allowlisted pc_run_shell commands wait here. Approve or deny from this panel only — tool confirm args cannot authorize them.</p>
        <ul className="space-y-2 text-sm">
          {pcApprovalsState.status === "ready"
            ? pcApprovals.map((item) => (
            <li key={item.id} className="rounded-panel border border-line bg-surface p-3">
              <p className="font-semibold">{item.command}</p>
              <p className="text-xs text-muted">Agent {item.agentLabel || item.agentId} · expires {item.expiresAt} · id {item.id}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="min-h-11 rounded-panel border border-line px-3 text-sm"
                  onClick={() => {
                    const params = snapshotPcApprovalActionParams({
                      action: "approve",
                      approvalId: item.id,
                      token: item.token,
                      command: item.command,
                    });
                    const run = () => {
                      setPcApprovalActionState({ status: "running", action: "approve", approvalId: item.id });
                      setPcApprovalNote(`approving ${item.id}`);
                      void runPcApprovalAction(params, fetch).then((result) => {
                        if (result.ok) {
                          setPcApprovalActionState({ status: "ok", note: result.note });
                          setPcApprovalNote(result.note);
                          refreshPcApprovals();
                          return;
                        }
                        setPcApprovalActionState({
                          status: "error",
                          kind: result.kind,
                          message: result.message,
                          params: result.params,
                        });
                        setPcApprovalNote(null);
                        const retry = onceRetry(() => run());
                        if (retry) onFailure?.(result.message, retry);
                      });
                    };
                    run();
                  }}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="min-h-11 rounded-panel border border-line px-3 text-sm"
                  onClick={() => {
                    const params = snapshotPcApprovalActionParams({
                      action: "deny",
                      approvalId: item.id,
                      token: item.token,
                    });
                    const run = () => {
                      setPcApprovalActionState({ status: "running", action: "deny", approvalId: item.id });
                      setPcApprovalNote(`denying ${item.id}`);
                      void runPcApprovalAction(params, fetch).then((result) => {
                        if (result.ok) {
                          setPcApprovalActionState({ status: "ok", note: result.note });
                          setPcApprovalNote(result.note);
                          refreshPcApprovals();
                          return;
                        }
                        setPcApprovalActionState({
                          status: "error",
                          kind: result.kind,
                          message: result.message,
                          params: result.params,
                        });
                        setPcApprovalNote(null);
                        const retry = onceRetry(() => run());
                        if (retry) onFailure?.(result.message, retry);
                      });
                    };
                    run();
                  }}
                >
                  Deny
                </button>
              </div>
            </li>
              ))
            : null}
          <PcApprovalsListStatusRows state={pcApprovalsState} onRetry={onceListRetry(refreshPcApprovals)} />
        </ul>
        <PcApprovalActionStatusRows
          state={pcApprovalActionState}
          onRetry={
            pcApprovalActionState.status === "error"
              ? onceRetry(() => {
                  const params = pcApprovalActionState.params;
                  const run = () => {
                    setPcApprovalActionState({ status: "running", action: params.action, approvalId: params.approvalId });
                    void runPcApprovalAction(params, fetch).then((result) => {
                      if (result.ok) {
                        setPcApprovalActionState({ status: "ok", note: result.note });
                        setPcApprovalNote(result.note);
                        refreshPcApprovals();
                        return;
                      }
                      setPcApprovalActionState({
                        status: "error",
                        kind: result.kind,
                        message: result.message,
                        params: result.params,
                      });
                      setPcApprovalNote(null);
                      const retry = onceRetry(() => run());
                      if (retry) onFailure?.(result.message, retry);
                    });
                  };
                  run();
                }) ?? (() => undefined)
              : () => undefined
          }
        />
        {pcApprovalNote && pcApprovalActionState.status !== "error" ? <p className="whitespace-pre-wrap text-sm text-muted">{pcApprovalNote}</p> : null}
      </div>

      <div className="mt-6 space-y-3">
        <h3 className="font-semibold">MCP servers</h3>
        <p className="text-sm text-muted">Every registered server is listed. Disabled servers keep their tools visible but calls refuse honestly. Toggles persist on the server.</p>
        <ul className="space-y-2 text-sm">
          {mcpListState.status === "ready" ? mcpServers.map((server) => {
            const tools = mcpToolsState.status === "ready" ? mcpTools.filter((tool) => tool.serverId === server.id) : [];
            return (
              <li key={server.id} className="rounded-panel border border-line bg-surface p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold">{server.label}</p>
                    <p className="text-xs text-muted">{server.kind} · {server.enabled ? "Enabled" : "Disabled"} · {tools.filter((t) => !t.name.startsWith("(")).length} tool(s)</p>
                  </div>
                  <button
                    type="button"
                    className="min-h-11 rounded-panel border border-line px-3 text-sm"
                    onClick={() => {
                      const params = snapshotMcpToggleParams({
                        id: server.id,
                        enabled: !server.enabled,
                        label: server.label,
                      });
                      const run = () => {
                        setMcpToggleActionState({ status: "running", params });
                        void runMcpToggle(params, mcpRegistryToggle).then((result) => {
                          if (result.ok) {
                            setMcpToggleActionState({ status: "ok", note: result.note });
                            setMcpServers(result.servers);
                            loadMcpTools();
                            return;
                          }
                          setMcpToggleActionState({
                            status: "error",
                            kind: result.kind,
                            message: result.message,
                            params: result.params,
                          });
                          const retry = onceMcpToggleRetry(() => run());
                          if (retry) onFailure?.(result.message, retry);
                        });
                      };
                      run();
                    }}
                  >
                    {server.enabled ? "Turn off" : "Turn on"}
                  </button>
                </div>
                <ul className="mt-2 space-y-1">
                  {tools.map((tool) => (
                    <li key={`${tool.serverId}:${tool.name}`} className="rounded-panel border border-line px-2 py-1">
                      <p className="font-semibold">{tool.name} · {tool.status === "timeout" ? "Timed out" : tool.status === "error" ? "Error" : server.enabled && tool.enabled ? "Available" : "Gated"}</p>
                      <p className="text-xs text-muted">{tool.description}</p>
                      {tool.name === "pglite_query" ? (
                        <button
                          type="button"
                          className="mt-1 min-h-11 rounded-panel border border-line px-3 text-sm"
                          disabled={mcpCallStatus === "running"}
                          onClick={() => {
                            const params = snapshotMcpTrySelectParams({ serverId: server.id, serverLabel: server.label });
                            const run = () => {
                              setMcpCallStatus("running");
                              setMcpCallActionState({ status: "running", params });
                              setMcpCallNote(`running: pglite_query on ${server.label} (enabled=${server.enabled})`);
                              void runMcpTrySelect(params, (input) => mcpRegistryCall(input)).then((result) => {
                                if (result.ok) {
                                  setMcpCallStatus("ok");
                                  setMcpCallActionState({ status: "ok", note: result.note });
                                  setMcpCallNote(result.note);
                                  return;
                                }
                                setMcpCallStatus(result.kind === "network_failure" && /timed out|timeout/i.test(result.message) ? "timeout" : "error");
                                setMcpCallActionState({
                                  status: "error",
                                  kind: result.kind,
                                  message: result.message,
                                  params: result.params,
                                });
                                setMcpCallNote(null);
                                const retry = onceMcpCallRetry(() => run());
                                if (retry) onFailure?.(result.message, retry);
                              });
                            };
                            run();
                          }}
                        >
                          Try SELECT 1
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </li>
            );
          }) : null}
          <McpToggleActionStatusRows
            state={mcpToggleActionState}
            onRetry={
              mcpToggleActionState.status === "error"
                ? onceMcpToggleRetry(() => {
                    const params = mcpToggleActionState.params;
                    const run = () => {
                      setMcpToggleActionState({ status: "running", params });
                      void runMcpToggle(params, mcpRegistryToggle).then((result) => {
                        if (result.ok) {
                          setMcpToggleActionState({ status: "ok", note: result.note });
                          setMcpServers(result.servers);
                          loadMcpTools();
                          return;
                        }
                        setMcpToggleActionState({
                          status: "error",
                          kind: result.kind,
                          message: result.message,
                          params: result.params,
                        });
                        const retry = onceMcpToggleRetry(() => run());
                        if (retry) onFailure?.(result.message, retry);
                      });
                    };
                    run();
                  }) ?? (() => undefined)
                : () => undefined
            }
          />
          <McpListStatusRows state={mcpListState} onRetry={onceListRetry(loadMcpServers)} />
          {mcpToolsState.status === "ready" ? (
            <li className="list-none">
              <section className="mt-4 rounded-panel border border-line bg-surface p-3" aria-label="Model-callable connected tools" data-testid="model-callable-tools">
              <h4 className="font-semibold">Read-only capabilities for supported model routes</h4>
              <p className="mt-1 text-xs text-muted">These are separate from tools merely discovered in a server list. Only enabled, ready, revision-checked read-only operations appear here. Adrian exposes them only when the selected provider/model explicitly supports tool calling; writes and side effects stay in their explicit approval flows.</p>
              {modelCallableTools.length ? (
                <ul className="mt-2 space-y-2">
                  {modelCallableTools.map((capability) => (
                    <li key={capability.id} className="rounded-panel border border-line px-3 py-2" data-capability-module={capability.module}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-semibold">{capability.label} · {capability.operation}</p>
                        <span className="text-xs text-muted">Read-only · model-callable</span>
                      </div>
                      <p className="text-xs text-muted">{capability.description}</p>
                      <p className="mt-1 text-xs text-muted">{capability.module} module · current connection and operation revisions checked before every call</p>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-2 text-sm text-muted">No connected read-only model tools are currently ready. Discovery alone does not grant model execution.</p>}
              </section>
            </li>
          ) : null}
          <McpToolsListStatusRows state={mcpToolsState} onRetry={onceListRetry(loadMcpTools)} />
        </ul>
        <McpCallActionStatusRows
          state={mcpCallActionState}
          onRetry={
            mcpCallActionState.status === "error"
              ? onceMcpCallRetry(() => {
                  const params = mcpCallActionState.params;
                  const run = () => {
                    setMcpCallStatus("running");
                    setMcpCallActionState({ status: "running", params });
                    void runMcpTrySelect(params, (input) => mcpRegistryCall(input)).then((result) => {
                      if (result.ok) {
                        setMcpCallStatus("ok");
                        setMcpCallActionState({ status: "ok", note: result.note });
                        setMcpCallNote(result.note);
                        return;
                      }
                      setMcpCallStatus("error");
                      setMcpCallActionState({
                        status: "error",
                        kind: result.kind,
                        message: result.message,
                        params: result.params,
                      });
                      setMcpCallNote(null);
                      const retry = onceMcpCallRetry(() => run());
                      if (retry) onFailure?.(result.message, retry);
                    });
                  };
                  run();
                }) ?? (() => undefined)
              : () => undefined
          }
        />
        {mcpCallNote && mcpCallActionState.status !== "error" ? <p className="whitespace-pre-wrap text-sm text-muted">Tool result ({mcpCallStatus}): {mcpCallNote}</p> : null}
        <CustomConnections halted={ws.halted} />
      </div>

      <ul className="mt-4 space-y-2 text-sm">
        {ws.browserSessions.length === 0 && <li className="rounded-panel border border-line bg-surface p-3 text-muted">No browser sessions yet. Open page records one only after a successful inspect.</li>}
        {ws.browserSessions.map((session) => (
          <li key={session.id} id={`browser-${session.id}`} tabIndex={-1} className="dense-card p-3">
            <p className="font-semibold">{session.title || "No title"} · {session.status}</p>
            <p className="text-xs text-muted">{session.url}</p>
            <p className="mt-1">{session.excerpt || session.lastAction}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
