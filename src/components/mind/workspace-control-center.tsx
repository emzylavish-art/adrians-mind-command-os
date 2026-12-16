import { useEffect, useRef, useState } from "react";
import { Database, Lock, Shield } from "lucide-react";
import { getBearerToken } from "@/lib/auth/client";
import type { FinancialLedgerRow, FinancialSnapshot } from "@/lib/mind/financial-policy";
import { FinancialControls } from "@/components/mind/financial-controls";
import { buildDraftKey, parseBuildDraft } from "@/lib/mind/kimi/build-review";
import { buildResultKey, parseBuildResult } from "@/lib/mind/kimi/build-result";
import { applyNotionRecoveryCheck, visibleNotionCheck, type NotionRecoveryCheck } from "@/lib/mind/notion-recovery-check";
import {
  ALWAYS_BLOCKED_WEB_ACTIONS,
  WINDOWS_PERMISSION_NOT_GRANTED,
  createPermissionCenterState,
  type PermissionActionKind,
  type PermissionCenterState,
} from "@/lib/mind/permission-center";
import type { Chat, Workspace } from "@/lib/mind/types";
import { NexusPersistenceControls } from "./dashboard-3d/nexus-persistence-controls";

export function WorkspacePersistenceControls({ ownerId, onOpenSafety }: { ownerId: string; onOpenSafety: () => void }) {
  return <NexusPersistenceControls compact ownerId={ownerId} onOpenSafety={onOpenSafety} includeFinancialControls={false} />;
}

export function WorkspaceFinancialControls({ ownerId }: { ownerId: string }) {
  return <FinancialControls compact ownerId={ownerId} />;
}


type Destination = "account" | "models" | "connections" | "permissions" | "runs" | "scheduled" | "activity" | "voice" | "profile" | "dashboard" | "build" | "conversation" | "tools" | "skills";

function latestByTime<T>(records: readonly T[], stamp: (record: T) => string): T | undefined {
  return records.reduce<T | undefined>((latest, current) =>
    !latest || stamp(current) > stamp(latest) ? current : latest, undefined);
}

function readWorkSummary(ownerId: string | null, projectId: string | null) {
  if (!ownerId) return { branch: null, verified: null, status: null };
  try {
    const draft = parseBuildDraft(sessionStorage.getItem(buildDraftKey(ownerId, projectId)), ownerId, projectId);
    const result = parseBuildResult(localStorage.getItem(buildResultKey(ownerId, projectId)), ownerId, projectId);
    return { branch: draft?.branch?.trim() || null, verified: result?.receipt?.verifiedBranch ?? null, status: result?.job.status ?? null };
  } catch { return { branch: null, verified: null, status: null }; }
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
type CostRead = { state: "loading" | "unavailable" } | { state: "saved"; row?: FinancialLedgerRow };

function costDetail(cost: CostRead) {
  if (cost.state === "loading") return "Reading saved cost evidence…";
  if (cost.state === "unavailable") return "Saved cost evidence is unavailable.";
  if (!("row" in cost) || !cost.row) return "No retained cost receipt for this scope.";
  const row = cost.row;
  const charge = row.actualMicros === null ? "Actual USD unconfirmed" : `Actual ${usd.format(row.actualMicros / 1_000_000)}`;
  return `${row.provider} · ${row.model} · ${charge} · ${row.costBasis.replaceAll("_", " ")} · ${row.state}`;
}

export function WorkspaceControlCenter({ account, ownerId, thread, workProjectId, fromWork, workspace, selectedModel, freeOnly, listening, onOpen, onReturn, onReviewNotion }: {
  account: string;
  ownerId: string | null;
  thread: Chat | null;
  workProjectId: string | null;
  fromWork: boolean;
  workspace: Workspace;
  selectedModel: string;
  freeOnly: boolean;
  listening: boolean;
  onOpen: (destination: Destination, id?: string) => void;
  onReturn: () => void;
  onReviewNotion: (id: string) => Promise<string>;
}) {
  const [check, setCheck] = useState<NotionRecoveryCheck | null>(null);
  const checkGeneration = useRef(0);
  const activeCheck = useRef<{ id: string; generation: number } | null>(null);
  const project = workspace.projects.find((item) => item.id === thread?.projectId);
  const workProject = workspace.projects.find((item) => item.id === workProjectId);
  const costProjectId = fromWork ? workProjectId : project?.id ?? null;
  const [work, setWork] = useState<ReturnType<typeof readWorkSummary>>({ branch: null, verified: null, status: null });
  const [cost, setCost] = useState<CostRead>({ state: "loading" });
  useEffect(() => setWork(readWorkSummary(ownerId, workProjectId)), [ownerId, workProjectId]);
  useEffect(() => {
    if (!ownerId) { setCost({ state: "unavailable" }); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(() => { controller.abort(); setCost({ state: "unavailable" }); }, 10_000);
    setCost({ state: "loading" });
    const token = getBearerToken();
    void fetch(`/api/mind/dispatch-policy?section=financial&ownerId=${encodeURIComponent(ownerId)}`, {
      credentials: "same-origin", cache: "no-store", signal: controller.signal, headers: token ? { authorization: `Bearer ${token}` } : undefined,
    }).then(async response => {
      if (!response.ok) throw new Error();
      const result = await response.json() as { ok?: boolean; financial?: FinancialSnapshot };
      if (!result.ok || !Array.isArray(result.financial?.ledger)) throw new Error();
      const scoped = result.financial.ledger.filter(row => !costProjectId || row.projectId === costProjectId);
      if (!controller.signal.aborted) setCost({ state: "saved", row: latestByTime(scoped, row => row.updatedAt) });
    }).catch(() => { if (!controller.signal.aborted) setCost({ state: "unavailable" }); }).finally(() => window.clearTimeout(timer));
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [ownerId, costProjectId]);
  const answer = latestByTime(thread?.messages.filter((message) =>
    message.role === "assistant" && message.kind !== "error" && (message.provider || message.model)) ?? [], (message) => message.at);
  const receipt = latestByTime(workspace.audit, (item) => item.at);
  const run = latestByTime(workspace.runs, (item) => item.updatedAt);
  const unresolved = latestByTime((workspace.recovery ?? []).filter((item) => item.state === "open"), (item) => item.at);
  const recoveryId = unresolved?.id ?? null;
  useEffect(() => {
    checkGeneration.current += 1;
    activeCheck.current = null;
    setCheck(null);
  }, [ownerId]);
  useEffect(() => {
    if (!activeCheck.current || activeCheck.current.id === recoveryId) return;
    checkGeneration.current += 1;
    activeCheck.current = null;
    setCheck((current) => current?.pending ? null : current);
  }, [recoveryId]);
  const visibleCheck = visibleNotionCheck(check, recoveryId);
  const checkable = unresolved?.action === "notion_operation" && Boolean(unresolved.operationId && unresolved.workspaceId && unresolved.pageId && unresolved.text && unresolved.chatId);
  const recordedUsage = workspace.usage.filter((item) => item.kind === "actual" && (item.promptTokens != null || item.completionTokens != null)).length;
  const sections: { title: string; detail: string; actions: { label: string; target: Destination; id?: string }[] }[] = [
    { title: "Account and destination", detail: (fromWork ? [account, workProject?.name ?? "General Work"] : [account, project?.name ?? "No chat project selected", thread?.title ?? "No thread open"]).join(" · "), actions: [{ label: "Account settings", target: "account" }] },
    { title: "Models and helpers", detail: `Selected for Chat: ${selectedModel}. Latest attributed reply: ${answer ? [answer.provider, answer.model].filter(Boolean).join(" · ") : "unreported"}.`, actions: [{ label: "Orchestrator and model connections", target: "models" }] },
    { title: "Tools and permissions", detail: workspace.halted ? "Emergency stop is active." : "Review the authorized account and available actions before invoking a tool.", actions: [{ label: "Connections", target: "connections" }, { label: "Tool library", target: "tools" }, { label: "Reusable skills", target: "skills" }, { label: "Permission settings", target: "permissions" }] },
    { title: "Work queue", detail: run ? `Latest saved run: ${run.goal} · ${run.state.replaceAll("_", " ")}` : "No saved agent runs in this workspace.", actions: [{ label: "Open Build", target: "build" }, { label: "Runs and approvals", target: "runs", id: run?.id }, { label: "Schedules", target: "scheduled" }] },
    { title: "Activity and receipts", detail: receipt ? `${receipt.action.replaceAll("_", " ")} · ${receipt.result}` : "No saved activity receipts in this workspace.", actions: [{ label: "Inspect activity", target: "activity", id: receipt?.id }] },
    { title: "Voice and devices", detail: listening ? "Speak reports active microphone capture." : "Speak microphone capture is inactive.", actions: [{ label: "Voice and dictation settings", target: "voice" }] },
    { title: "Usage and graphs", detail: `${recordedUsage} usage records include reported tokens.${freeOnly ? " Free-only is selected." : ""}`, actions: [{ label: "Usage and budgets", target: "models" }, { label: "Token activity", target: "profile" }, { label: "Fleet graph", target: "dashboard" }] },
    { title: "Recovery and handoff", detail: unresolved ? `${unresolved.target} · ${unresolved.message}` : "No open recovery entries in this workspace.", actions: [{ label: "Open recovery activity", target: "activity" }] },
  ];

  return <section className="page-shell space-y-4" aria-labelledby="workspace-control-title">
    <header className="page-hero card-texture flex flex-wrap items-center justify-between gap-4">
      <h1 id="workspace-control-title" className="font-display text-3xl font-bold">Control Center</h1>
      <button type="button" onClick={onReturn} className="min-h-11 rounded-panel border border-line px-3 text-sm">Return to workspace</button>
    </header>
    <div className="grid gap-3 lg:grid-cols-2">
      {sections.map(({ title, detail, actions }) => <section key={title} className="dense-card min-w-0 space-y-2 p-4">
        <h2 className="font-semibold">{title}</h2>
        <p className="break-words text-sm text-muted">{detail}</p>
        {title === "Work queue" && <dl className="grid gap-1 break-words text-sm">
          <div><dt className="inline text-muted">Build project · </dt><dd className="inline">{workProject?.name ?? "General Work"}</dd></div>
          <div><dt className="inline text-muted">Draft target branch · </dt><dd className="inline">{work.branch ?? "Unspecified"}</dd></div>
          <div><dt className="inline text-muted">Latest saved Build run · </dt><dd className="inline">{work.status?.replaceAll("_", " ") ?? "Unavailable"}{work.verified ? ` · verified checkout ${work.verified}` : ""}</dd></div>
        </dl>}
        {title === "Usage and graphs" && <p className="break-words text-sm"><span className="text-muted">Latest cost for {fromWork ? workProject?.name ?? "this account" : project?.name ?? "this account"} · </span>{costDetail(cost)}</p>}
        {title === "Recovery and handoff" && unresolved && <>
          {unresolved.workspaceId && <p className="break-all text-sm">Workspace · {unresolved.workspaceId}</p>}
          {unresolved.pageId && <p className="break-all text-sm">Page · {unresolved.pageId}</p>}
          {unresolved.operationId && <p className="break-all text-sm">Operation · {unresolved.operationId}</p>}
          {unresolved.outcome && <p className="text-sm">Saved outcome · {unresolved.outcome.replaceAll("_", " ")}</p>}
          <div className="flex flex-wrap gap-2">
            {checkable && <button type="button" disabled={visibleCheck?.id === unresolved.id && visibleCheck.pending} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => {
              const requestId = unresolved.id;
              const request = { id: requestId, generation: ++checkGeneration.current };
              activeCheck.current = request;
              setCheck({ id: requestId, pending: true, message: "Checking the saved operation…" });
              void onReviewNotion(requestId).then(
                (message) => setCheck((current) => applyNotionRecoveryCheck(current, request, activeCheck.current, { ok: true, message })),
                () => setCheck((current) => applyNotionRecoveryCheck(current, request, activeCheck.current, { ok: false })),
              );
            }}>Check saved Notion write</button>}
            {unresolved.chatId && workspace.chats.some(chat => chat.id === unresolved.chatId && !chat.temporary && !chat.archived) &&
              <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => onOpen("conversation", unresolved.chatId)}>Open source conversation</button>}
          </div>
        </>}
        {title === "Recovery and handoff" && visibleCheck && <p role="status" className="text-sm">{visibleCheck.message}</p>}
        <div className="flex flex-wrap gap-2">
          {actions.map(({ label, target, id }) => <button type="button" key={label} onClick={() => onOpen(target, id)} className="min-h-11 rounded-panel border border-line px-3 text-sm">{label}</button>)}
        </div>
      </section>)}
    </div>
  </section>;
}



type ToolPermissionKey =
  | "list_projects"
  | "list_chats"
  | "search_notes"
  | "search_files"
  | "list_project_tasks"
  | "list_agents"
  | "list_schedules"
  | "research_web";

const TOOL_PERMISSIONS: { id: ToolPermissionKey; title: string; detail: string }[] = [
  { id: "list_projects", title: "Read projects", detail: "List projects already included in the authorized conversation context." },
  { id: "list_chats", title: "Read conversation titles", detail: "List conversation titles only; message contents are not included." },
  { id: "search_notes", title: "Search saved notes", detail: "Search notes already selected by the conversation memory policy." },
  { id: "search_files", title: "Search authorized files", detail: "Search files already included in the authorized project context." },
  { id: "list_project_tasks", title: "Read Build tasks", detail: "List task titles and todo/doing/done status from authorized projects." },
  { id: "list_agents", title: "Read Agent inventory", detail: "Read safe Agent name, role and description summaries, never private instructions or knowledge." },
  { id: "list_schedules", title: "Read Schedule inventory", detail: "Read names, enabled state, next-run time and last status, never instructions or execution controls." },
  { id: "research_web", title: "Search the web with Research", detail: "Send a bounded query to the configured Research provider, subject to account limits and dispatch checks." },
];

export function ToolPermissionSettings({ workspace, onChange, halted, ownerId = "workspace", onToggleStop }: {
  workspace: Workspace;
  onChange: (next: Workspace) => void;
  halted: boolean;
  ownerId?: string;
  onToggleStop?: () => void;
}) {
  const permissions = workspace.toolPermissions ?? {};
  const change = (id: ToolPermissionKey, enabled: boolean) => onChange({
    ...workspace,
    toolPermissions: { ...permissions, [id]: enabled },
  });
  return (
    <section className="page-shell space-y-4" aria-labelledby="tool-permission-settings-title">
      <header className="page-hero card-texture space-y-2">
        <h2 id="tool-permission-settings-title" className="font-display text-2xl font-bold">Tool permissions</h2>
        <p className="max-w-3xl text-sm text-muted">Choose which read capabilities Adrian's Agent may use in this workspace. Turning a capability off blocks its execution; enabling it does not grant permission to write, delete, publish, control a device, or bypass a separate approval.</p>
        {halted && <p role="status" className="rounded-panel border border-line bg-surface-2 p-3 text-sm">Emergency stop is active. Agent and provider operations remain stopped regardless of these settings.</p>}
      </header>
      <div className="grid gap-3">
        {TOOL_PERMISSIONS.map(permission => {
          const enabled = permissions[permission.id] !== false;
          return (
            <label key={permission.id} className="settings-card flex min-h-16 items-start justify-between gap-4 rounded-panel border border-line p-4">
              <span className="min-w-0 space-y-1">
                <span className="block text-sm font-semibold">{permission.title}</span>
                <span className="block text-sm text-muted">{permission.detail}</span>
                <span className="block text-xs text-muted">{enabled ? "Allowed" : "Blocked"}</span>
              </span>
              <input type="checkbox" aria-label={permission.title} checked={enabled} onChange={event => change(permission.id, event.target.checked)} className="mt-1 size-5 shrink-0 accent-current" />
            </label>
          );
        })}
      </div>
      <p className="text-xs text-muted">Research queries are transmitted to the configured provider. These choices are saved with workspace settings and reconciled across signed-in devices. A missing legacy choice defaults to allowed for compatibility. Provider calls still require configured credentials, budget, rate limits and a clear stop state.</p>
      <PermissionCenterPanel ownerId={ownerId} halted={halted} onToggleStop={onToggleStop} />
    </section>
  );
}

const DEFAULT_TARGETS: Record<PermissionActionKind, string> = {
  file_read: "owner-flow-demo.txt",
  file_write: "owner-flow-demo.txt",
  file_delete: "owner-flow-demo.txt",
  terminal: "printf hosted-ok",
  provider_key: "openai-key",
  pc_file: "Desktop\\adrian-proof.txt",
  pc_mouse: "move 0,0",
  pc_keyboard: "type desktop-ok",
  pc_screen: "read approved-window",
  pc_browser: "pointer 0,0",
  background_mic: "record-after-tab-close",
};

export function PermissionCenterPanel({ ownerId, halted, onToggleStop }: { ownerId: string; halted: boolean; onToggleStop?: () => void }) {
  const [center, setCenter] = useState<PermissionCenterState>(() => createPermissionCenterState({ emergencyStopOn: halted }));
  const [haltState, setHaltState] = useState<"on" | "off" | "unknown">(halted ? "on" : "off");
  const [requester, setRequester] = useState("build-engine");
  const [kind, setKind] = useState<PermissionActionKind>("file_read");
  const [target, setTarget] = useState(DEFAULT_TARGETS.file_read);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState("Every request records who asked, what they want, whether you approved that exact action, and whether the emergency stop is on.");

  const callApi = async (body?: Record<string, unknown>) => {
    const token = getBearerToken();
    const response = await fetch("/api/mind/permissions", {
      method: body ? "POST" : "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = (await response.json()) as {
      ok?: boolean;
      error?: string;
      message?: string;
      state?: PermissionCenterState;
      haltState?: "on" | "off" | "unknown";
    };
    if (data.state) setCenter(data.state);
    if (data.haltState) setHaltState(data.haltState);
    if (!response.ok || data.ok === false) {
      setNotice(data.error || "Permission Center refused the request. Nothing ran.");
      return { ok: false, data };
    }
    setNotice(data.message || "Permission Center synced with the server.");
    return { ok: true, data };
  };

  useEffect(() => {
    let active = true;
    setLoaded(false);
    void callApi().finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, [ownerId]);

  const effectiveHalted = halted || haltState !== "off";
  const mutate = async (body: Record<string, unknown>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    try {
      const outcome = await callApi(body);
      return outcome.ok;
    } catch {
      setNotice("Permission Center could not reach the server. Nothing ran.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-card space-y-3 rounded-panel border border-line p-4" aria-labelledby="permission-center-title" data-testid="permission-center">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 id="permission-center-title" className="text-lg font-semibold">Permission Center</h3>
          <p className="text-sm text-muted">Unified server-backed gate for credentials, hosted file reads/writes/deletes, terminal commands, and paired PC proposals. EVE cannot approve, deny, revoke, limit, press, or clear the emergency stop.</p>
          <p className="text-xs font-semibold text-muted" data-testid="permission-center-windows">{WINDOWS_PERMISSION_NOT_GRANTED}</p>
          <p className="text-xs text-muted">Emergency stop state: {effectiveHalted ? "ON — Approve and Run are disabled." : "OFF — owner approval still required for each exact action."}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            className="min-h-11 rounded-panel border border-line px-3 text-sm"
            onClick={() => void mutate({ action: "stop", on: !effectiveHalted, actor: "owner" }).then((ok) => { if (ok) onToggleStop?.(); })}
            data-testid="permission-center-stop"
          >
            {effectiveHalted ? "Clear stop" : "Emergency stop"}
          </button>
          <button type="button" disabled={busy} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => void callApi()}>
            Refresh
          </button>
        </div>
      </div>

      <form
        className="grid gap-2 rounded-panel border border-line p-3 text-xs md:grid-cols-4"
        onSubmit={(event) => {
          event.preventDefault();
          void mutate({ action: "request", requester, permissionAction: kind, target, reason: "Owner-queued Permission Center review request." });
        }}
      >
        <label className="grid gap-1">
          <span>Requester</span>
          <input value={requester} onChange={(event) => setRequester(event.target.value)} className="min-h-10 rounded-panel border border-line bg-bg px-2 text-sm" />
        </label>
        <label className="grid gap-1">
          <span>Action</span>
          <select
            value={kind}
            onChange={(event) => {
              const next = event.target.value as PermissionActionKind;
              setKind(next);
              setTarget(DEFAULT_TARGETS[next]);
            }}
            className="min-h-10 rounded-panel border border-line bg-bg px-2 text-sm"
          >
            <option value="file_read">Hosted file read</option>
            <option value="file_write">Hosted file write</option>
            <option value="file_delete">Hosted file delete</option>
            <option value="terminal">Hosted terminal</option>
            <option value="provider_key">AI Hub credential</option>
            <option value="pc_file">Paired PC file proposal</option>
            <option value="pc_mouse">PC mouse (refused)</option>
            <option value="pc_keyboard">PC keyboard (refused)</option>
            <option value="pc_screen">PC screen (refused)</option>
            <option value="pc_browser">PC browser pointer (refused)</option>
            <option value="background_mic">Background mic (refused)</option>
          </select>
        </label>
        <label className="grid gap-1">
          <span>Exact target</span>
          <input value={target} onChange={(event) => setTarget(event.target.value)} className="min-h-10 rounded-panel border border-line bg-bg px-2 text-sm" />
        </label>
        <button type="submit" disabled={busy || !target.trim()} className="min-h-10 self-end rounded-panel border border-line px-3 text-sm font-semibold">
          Queue request
        </button>
      </form>

      <p className="text-xs text-muted" role="status">{loaded ? notice : "Loading Permission Center…"}</p>
      {center.records.length === 0 ? (
        <p className="text-xs text-muted">No Permission Center requests logged yet.</p>
      ) : (
        <ul className="space-y-2" data-testid="permission-center-list">
          {center.records.slice(0, 25).map((record) => {
            const osBlocked = ALWAYS_BLOCKED_WEB_ACTIONS.has(record.action);
            const exactApproved = record.status === "approved" && record.approvedExactAction === record.exactAction && !osBlocked;
            return (
              <li key={record.id} className="space-y-2 rounded-panel border border-line p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{record.requester} → {record.exactAction}</span>
                  <span className="rounded-full border border-line px-2 py-0.5 uppercase">{osBlocked ? "blocked on website" : record.status}</span>
                </div>
                <p className="text-muted">Stop at request: {record.emergencyStopOnAtRequest ? "ON" : "OFF"} · Exact approval: {record.approvedExactAction ?? "none"} · Uses: {record.limit ? `${record.limit.usedCount}${record.limit.maxUses !== undefined ? `/${record.limit.maxUses}` : ""}` : "unlimited"} · Windows granted: No</p>
                <p className="text-muted">{record.reason}</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy || effectiveHalted || osBlocked} className="min-h-10 rounded-panel border border-line px-3 disabled:opacity-50" onClick={() => void mutate({ action: "approve", actor: "owner", id: record.id, exactAction: record.exactAction })}>Approve</button>
                  <button type="button" disabled={busy} className="min-h-10 rounded-panel border border-line px-3" onClick={() => void mutate({ action: "deny", actor: "owner", id: record.id })}>Deny</button>
                  <button type="button" disabled={busy} className="min-h-10 rounded-panel border border-line px-3" onClick={() => void mutate({ action: "revoke", actor: "owner", id: record.id })}>Revoke</button>
                  <button type="button" disabled={busy || effectiveHalted || osBlocked} className="min-h-10 rounded-panel border border-line px-3 disabled:opacity-50" onClick={() => void mutate({ action: "limit", actor: "owner", id: record.id, limit: { maxUses: 1, readOnly: record.action === "file_read" } })}>Limit (1 use)</button>
                  <button type="button" disabled={busy || effectiveHalted || !exactApproved} className="min-h-10 rounded-panel border border-line px-3 disabled:opacity-50" onClick={() => void mutate({ action: "execute", actor: "owner", id: record.id, exactAction: record.exactAction })}>Run approved action</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {center.events.length > 0 && (
        <details className="rounded-panel border border-line p-2 text-xs">
          <summary className="min-h-10 cursor-pointer py-2 font-semibold">Audit trail ({center.events.length} event{center.events.length === 1 ? "" : "s"})</summary>
          <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-muted" data-testid="permission-center-events">
            {[...center.events].reverse().slice(0, 40).map((event, idx) => (
              <li key={`${event.at}-${idx}`}>{event.at} · {event.kind} · {event.actor} · stop={event.emergencyStopOn ? "ON" : "OFF"} · {event.detail}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}


export function EmergencyStopPanel({ halted, onToggle }: { halted: boolean; onToggle: () => void }) {
  return <section className="flex flex-col gap-3 rounded-panel border border-accent/40 bg-surface p-4 md:flex-row md:items-center">
    <Shield className="size-8 shrink-0 text-accent" />
    <div className="min-w-0 flex-1">
      <p className="font-semibold">Protected actions require your approval.</p>
      <p className="text-sm text-muted">Deletes, replacements, and governance changes ask even in Automatic mode. Stop blocks them.</p>
    </div>
    <button type="button" className="inline-flex min-h-11 w-full items-center justify-center rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink md:w-auto" onClick={onToggle}>
      {halted ? "Clear stop" : "Emergency stop"}
    </button>
    <div className="grid grid-cols-3 gap-2 text-center text-xs text-muted">
      <span className="rounded-panel border border-line px-2 py-2"><Lock className="mx-auto mb-1 size-4 text-accent" />Owner control</span>
      <span className="rounded-panel border border-line px-2 py-2"><Database className="mx-auto mb-1 size-4 text-info" />Data isolation</span>
      <span className="rounded-panel border border-line px-2 py-2"><Shield className="mx-auto mb-1 size-4 text-ok" />Safe by default</span>
    </div>
  </section>;
}
