import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccountPreferences } from "@/components/mind/account-preferences-context";
import { useCurrentUser } from "@/lib/auth/use-current-user";
import { Activity, ArrowUpRight, Bot, CircleAlert, Clock3, FileText, Globe2, ShieldCheck } from "lucide-react";
import { readStoredFraming, writeStoredFraming } from "@/components/mind/avatar/digital-human";
import { EveTurn } from "@/components/mind/eve-turn";
import { isIntelligenceThread } from "@/components/mind/human-code-panel";
import { AVATAR_EXPRESSIONS, type AvatarExpression, type AvatarFraming } from "@/lib/mind/avatar/presence";
import { MIND_CHARACTERS, readStoredCharacterId, rosterAvailability, writeStoredCharacterId } from "@/lib/mind/characters";
import { paperclipStatus, runDurableCorePass } from "@/lib/mind/server";
import { CONVERSATIONAL_PERSONALITIES, resolvePersonalityId } from "@/lib/mind/personalities";
import type { WorkbenchCommand } from "@/lib/mind/workbench-command";
import { writeStoredVoiceChoice } from "@/lib/mind/voice/voices";
import type { Workspace } from "@/lib/mind/types";
import { APPROVABLE_TODAY, BLOCKED_CONTROL } from "@/lib/mind/computer-control";
import { projectFromSpeech } from "@/lib/mind/eve-projection";
import { eveComputerDecision, evePairingStatus, type EvePairingStatus } from "./eve-pairing-presentation";
import { OwnerFlow } from "@/components/mind/owner-flow";
import { NuanceCallCard } from "@/components/mind/nuance-call";
import { IntelligenceArtifacts } from "./intelligence-artifacts";
import { buildCrossSurfaceMemorySnapshot } from "@/lib/mind/cross-surface-memory";

function stamp(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString() : "Time unavailable";
}

function threadLabel(thread: { title?: string; messages?: { role: string; content: string }[] }) {
  const title = thread.title?.trim();
  if (title && title !== "Human Code" && title !== "Intelligence" && title !== "From EVE" && title !== "New coding thread") return title;
  const first = thread.messages?.find((message) => message.role === "user")?.content.replace(/\s+/g, " ").trim();
  return (first || "Intelligence").slice(0, 42);
}

function stateTone(value: string): string {
  if (value === "running" || value === "completed") return "border-emerald-400/30 bg-emerald-400/10 text-emerald-200";
  if (value === "failed" || value === "canceled" || value === "paused") return "border-rose-400/30 bg-rose-400/10 text-rose-200";
  if (value === "waiting_approval" || value === "waiting_external") return "border-amber-400/30 bg-amber-400/10 text-amber-200";
  return "border-line bg-surface-2 text-muted";
}

function taskStatusCounts(runs: ReadonlyArray<{ state: string }>) {
  const counts = { queued: 0, running: 0, approval: 0, external: 0, cancelRequested: 0 };
  for (const run of runs) {
    if (run.state === "queued") counts.queued++;
    else if (run.state === "running") counts.running++;
    else if (run.state === "waiting_approval") counts.approval++;
    else if (run.state === "waiting_external") counts.external++;
    else if (run.state === "cancel_requested") counts.cancelRequested++;
  }
  return { ...counts, total: counts.queued + counts.running + counts.approval + counts.external + counts.cancelRequested };
}

type EveReceipt = { id: string; state: string; action: string; detail: string };
type ReceiptListStatus = "checking" | "ready" | "sign-in" | "unavailable";

function parseEveReceipts(body: unknown): EveReceipt[] | null {
  if (!body || typeof body !== "object") return null;
  const value = body as Record<string, unknown>;
  if (value.ok !== true || !Array.isArray(value.receipts)) return null;
  return value.receipts.every((row: unknown) => row && typeof row === "object" && ["id", "state", "action", "detail"].every((key) => typeof (row as Record<string, unknown>)[key] === "string") && Boolean((row as EveReceipt).id.trim())) ? value.receipts as EveReceipt[] : null;
}

type PaperclipView = {
  state: "not_configured" | "unavailable" | "connected";
  message: string;
  checkedAt: string;
  agents: { id: string }[];
  runs: { id: string }[];
};

function parsePaperclipView(value: unknown): PaperclipView | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  const validRows = (rows: unknown) => Array.isArray(rows) && rows.every(row => row && typeof row === "object" && typeof row.id === "string");
  if (!["not_configured", "unavailable", "connected"].includes(String(data.state)) || typeof data.message !== "string" || typeof data.checkedAt !== "string" || !validRows(data.agents) || !validRows(data.runs)) return null;
  return data as PaperclipView;
}


export function EveWorkbench({
  workspace,
  ownerId: propOwnerId,
  onOpenChat,
  onOpenCode,
  onOpenDashboard,
  onOpenAgents,
  onOpenRuns,
  onOpenConnections,
  onCommand,
  onToggleStop,
  onPreviewVoice,
  onTalk,
  onAsk,
  personalityId,
  customPersonality,
  chatTitle,
  recording = false,
  recordingSeconds = 0,
  recordingStartedAt,
  onStopRecording,
}: {
  workspace: Workspace;
  ownerId?: string | null;
  onOpenChat: () => void;
  onOpenCode?: (text: string) => void;
  onOpenDashboard: () => void;
  onOpenAgents: () => void;
  onOpenRuns: () => void;
  onOpenConnections: () => void;
  onCommand: (command: WorkbenchCommand) => { ok: boolean; message: string };
  onToggleStop: () => void;
  onPreviewVoice?: (line: string) => void;
  onTalk?: () => void;
  onAsk?: (text: string, showAnswer: (answer: string) => void) => Promise<{ ok: true; text: string; playbackError?: string } | { ok: false; error: string }>;
  personalityId?: string;
  customPersonality?: string;
  chatTitle?: string;
  recording?: boolean;
  recordingSeconds?: number;
  recordingStartedAt?: number | null;
  onStopRecording?: () => void;
}) {
  const preferenceStorage = useAccountPreferences();
  const currentUser = useCurrentUser();
  const ownerId = propOwnerId !== undefined ? propOwnerId : (currentUser?.id ?? null);
  const runs = [...workspace.runs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const visibleRuns = runs.slice(0, 12);
  const events = [...workspace.runEvents].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 12);
  const browsers = [...workspace.browserSessions].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 4);
  const taskCounts = taskStatusCounts(workspace.runs);
  const failedRuns = workspace.runs.filter((run) => run.state === "failed").length;
  const agents = workspace.agents.filter((agent) => !agent.archived);
  const firstAgentId = agents[0]?.id ?? "";
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = runs.find((run) => run.id === selectedId) ?? visibleRuns[0] ?? null;
  const [goal, setGoal] = useState("");
  const [agentId, setAgentId] = useState(agents[0]?.id ?? "");
  const [localTaskNote, setLocalTaskNote] = useState<string | null>(null);
  const [localTaskNeedsReview, setLocalTaskNeedsReview] = useState(false);
  const localTaskReview = useRef(false);
  const localTaskSubmitted = useRef(false);
  const selectedAgentAvailable = agents.some(agent => agent.id === agentId);
  const [characterId, setCharacterId] = useState(() => readStoredCharacterId(preferenceStorage));
  const [framing, setFraming] = useState<AvatarFraming>(() => readStoredFraming(preferenceStorage));
  const [expression, setExpression] = useState<AvatarExpression | null>(null);
  const [paperclip, setPaperclip] = useState<PaperclipView | null>(null);
  const [paperclipChecking, setPaperclipChecking] = useState(false);
  const [paperclipOpened, setPaperclipOpened] = useState(false);
  const paperclipMounted = useRef(true);
  const paperclipRequest = useRef(0);
  const paperclipResultScope = useRef(-1);
  const paperclipScope = useRef({ owner: ownerId, generation: 0 });
  if (paperclipScope.current.owner !== ownerId) paperclipScope.current = { owner: ownerId, generation: paperclipScope.current.generation + 1 };
  const visiblePaperclip = paperclipResultScope.current === paperclipScope.current.generation ? paperclip : null;
  const [serverNote, setServerNote] = useState<string | null>(null);
  const [serverBusy, setServerBusy] = useState(false);
  const [serverNeedsReview, setServerNeedsReview] = useState(false);
  const serverFlight = useRef(false);
  const serverReview = useRef(false);
  const serverMounted = useRef(true);
  const serverScope = useRef({ owner: ownerId, generation: 0 });
  if (serverScope.current.owner !== ownerId) serverScope.current = { owner: ownerId, generation: serverScope.current.generation + 1 };
  useEffect(() => {
    serverMounted.current = true;
    setServerNote(null); setServerBusy(serverFlight.current); setServerNeedsReview(false); serverReview.current = false;
    return () => { serverMounted.current = false; };
  }, [ownerId]);
  const [ask, setAsk] = useState("");
  const [memoryQuery, setMemoryQuery] = useState("");
  const memorySpine = useMemo(
    () => buildCrossSurfaceMemorySnapshot(workspace, memoryQuery, 6),
    [workspace, memoryQuery],
  );
  const [eveBand, setEveBand] = useState<"talk" | "video" | "status" | "pairing" | "tasks" | "figure" | "records" | "skills">("talk");
  const [skillEvents, setSkillEvents] = useState<Array<{ eventId: string; taskId: string; skillId: string; source: string; status: string; at: string; detail: Record<string, unknown> }>>([]);
  const [skillEventsStatus, setSkillEventsStatus] = useState("Skill events have not been loaded.");
  const [skillEventsRefresh, setSkillEventsRefresh] = useState(0);
  const [askBusy, setAskBusy] = useState(false);
  const [askReply, setAskReply] = useState<string | null>(null);
  const askRequest = useRef(0);
  const askFlight = useRef(false);
  const askOwner = useRef(ownerId);
  if (askOwner.current !== ownerId) { askOwner.current = ownerId; askRequest.current++; askFlight.current = false; }
  useEffect(() => {
    setAsk(""); setAskReply(null); setAskBusy(false);
    return () => { askRequest.current++; askFlight.current = false; };
  }, [ownerId]);
  const [receipts, setReceipts] = useState<EveReceipt[]>([]);
  const [receiptListStatus, setReceiptListStatus] = useState<ReceiptListStatus>("checking");
  const [receiptListAttempt, setReceiptListAttempt] = useState(0);
  const receiptWriteEpoch = useRef(0);
  const receiptScope = useRef({ owner: ownerId, generation: 0 });
  if (receiptScope.current.owner !== ownerId) receiptScope.current = { owner: ownerId, generation: receiptScope.current.generation + 1 };
  useEffect(() => () => { receiptScope.current.generation++; }, [ownerId]);
  const [pairingStatus, setPairingStatus] = useState<EvePairingStatus>("checking");
  const pairedComputer = pairingStatus === "paired";
  useEffect(() => {
    let gone = false;
    setPairingStatus("checking");
    void fetch("/api/mind/pairing/status", { credentials: "include" })
      .then(async (response) => evePairingStatus(response.ok, response.ok ? await response.json() : null))
      .then((status) => { if (!gone) setPairingStatus(status); })
      .catch(() => { if (!gone) setPairingStatus("unavailable"); });
    return () => { gone = true; };
  }, [ownerId]);
  const roster = rosterAvailability();
  const style = CONVERSATIONAL_PERSONALITIES.find((item) => item.id === resolvePersonalityId(personalityId));
  const codeThreads = workspace.chats.filter((chat) => isIntelligenceThread(chat.customPersonality)).slice(0, 4);

  useEffect(() => {
    if (eveBand !== "skills") return;
    if (!ownerId) { setSkillEvents([]); setSkillEventsStatus("Sign in to view owner-scoped Skill Forge events."); return; }
    const controller = new AbortController();
    setSkillEventsStatus("Loading recorded skill events…");
    void fetch("/api/mind/skills?view=forge", { credentials: "include", cache: "no-store", signal: controller.signal })
      .then(async response => {
        const body = await response.json() as { events?: unknown; error?: string };
        if (!response.ok || !Array.isArray(body.events)) throw new Error(body.error || "Skill events are unavailable.");
        setSkillEvents(body.events as typeof skillEvents);
        setSkillEventsStatus(`${body.events.length} recorded events. Entries reflect server-side broker responses only.`);
      })
      .catch(error => { if (!controller.signal.aborted) setSkillEventsStatus(error instanceof Error ? error.message : "Skill events are unavailable."); });
    return () => controller.abort();
  }, [eveBand, ownerId, skillEventsRefresh]);

  useEffect(() => {
    if (!agentId && firstAgentId) setAgentId(firstAgentId);
  }, [agentId, firstAgentId]);

  useEffect(() => { setReceipts([]); }, [ownerId]);

  useEffect(() => {
    let canceled = false;
    const writeEpoch = receiptWriteEpoch.current;
    setReceiptListStatus(ownerId ? "checking" : "sign-in");
    if (!ownerId) return () => { canceled = true; };
    void fetch("/api/mind/receipts", {
      method: "POST", credentials: "include", cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operation: "list" }),
    })
      .then(async (response) => {
        if (response.status === 401) return { status: "sign-in" as const, rows: null };
        if (!response.ok) return { status: "unavailable" as const, rows: null };
        const rows = parseEveReceipts(await response.json());
        return { status: rows ? "ready" as const : "unavailable" as const, rows };
      })
      .then(({ status, rows }) => {
        if (canceled || writeEpoch !== receiptWriteEpoch.current) return;
        if (rows) setReceipts((current) => {
          if (canceled || writeEpoch !== receiptWriteEpoch.current) return current;
          const seen = new Set(current.map((item) => item.id));
          return [...current, ...rows.filter((row) => { if (seen.has(row.id)) return false; seen.add(row.id); return true; })].slice(0, 8);
        });
        setReceiptListStatus(status);
      })
      .catch(() => { if (!canceled && writeEpoch === receiptWriteEpoch.current) setReceiptListStatus("unavailable"); });
    return () => { canceled = true; };
  }, [ownerId, receiptListAttempt]);

  const refreshPaperclip = useCallback(async (manual = false) => {
    if (!paperclipMounted.current || paperclipScope.current.owner !== ownerId) return;
    if (manual) setPaperclipOpened(true);
    const generation = paperclipScope.current.generation, request = ++paperclipRequest.current;
    const current = () => paperclipMounted.current && paperclipScope.current.owner === ownerId && paperclipScope.current.generation === generation && paperclipRequest.current === request;
    paperclipResultScope.current = -1;
    setPaperclip(null);
    setPaperclipChecking(true);
    try {
      const snapshot = await paperclipStatus();
      if (current()) { paperclipResultScope.current = generation; setPaperclip(parsePaperclipView(snapshot)); }
    } catch {
      if (current()) setPaperclip(null);
    } finally {
      if (current()) setPaperclipChecking(false);
    }
  }, [ownerId]);

  useEffect(() => {
    const sequence = paperclipRequest;
    paperclipMounted.current = true;
    setPaperclipOpened(false);
    void refreshPaperclip();
    return () => { paperclipMounted.current = false; sequence.current++; };
  }, [refreshPaperclip]);

  function chooseCharacter(id: string) {
    const character = writeStoredCharacterId(id, preferenceStorage);
    writeStoredVoiceChoice(character.voiceId, preferenceStorage);
    setCharacterId(character.id);
    if (typeof window !== "undefined") window.dispatchEvent(new Event("amcos-character"));
  }

  async function stepServerCopy() {
    if (serverFlight.current || !serverMounted.current || serverScope.current.owner !== ownerId) return;
    if (serverReview.current) { setServerNote("The previous server-pass outcome is unconfirmed. Check the saved server workspace before acknowledging it."); return; }
    const scope = serverScope.current.generation;
    const current = () => serverMounted.current && serverScope.current.owner === ownerId && serverScope.current.generation === scope;
    serverFlight.current = true;
    setServerBusy(true);
    setServerNote(null);
    try {
      const result = await runDurableCorePass();
      if (!current()) return;
      if (result?.ok === true && typeof result.message === "string" && result.message.trim()) setServerNote(`${result.message} The open browser workspace was not replaced.`);
      else {
        serverReview.current = true; setServerNeedsReview(true);
        const detail = result && "error" in result && typeof result.error === "string" && result.error.trim() ? `${result.error.trim()} ` : "";
        setServerNote(`${detail}The server-pass outcome is unconfirmed. Check the saved server workspace before retrying.`);
      }
    } catch {
      if (current()) { serverReview.current = true; setServerNeedsReview(true); setServerNote("The server-pass response was lost. Its outcome is unconfirmed; check the saved server workspace before retrying."); }
    } finally {
      serverFlight.current = false;
      if (serverMounted.current) setServerBusy(false);
    }
  }

  function queueLocalTask(event: { preventDefault: () => void }) {
    event.preventDefault();
    if (localTaskReview.current || localTaskSubmitted.current) return;
    if (workspace.halted || !selectedAgentAvailable || !goal.trim()) {
      setLocalTaskNote("Check the selected agent, task and emergency stop. No task was queued.");
      return;
    }
    const submitted = goal;
    localTaskSubmitted.current = true;
    try {
      const result = onCommand({ type: "enqueue", agentId, goal: submitted });
      if (!result || typeof result.ok !== "boolean" || typeof result.message !== "string") throw new Error("Unconfirmed queue result");
      setLocalTaskNote(result.ok ? `${result.message} Workspace persistence is separate.` : result.message);
      if (result.ok) setGoal(current => current === submitted ? "" : current);
      else localTaskSubmitted.current = false;
    } catch {
      localTaskReview.current = true; setLocalTaskNeedsReview(true);
      setLocalTaskNote("The local queue outcome is unconfirmed. The task was kept; check the task list before acknowledging or retrying.");
    }
  }

  async function askEve(event: { preventDefault: () => void }) {
    event.preventDefault();
    const text = ask.trim();
    if (!text || !onAsk || askBusy || askFlight.current) return;
    const request = ++askRequest.current;
    const current = () => askRequest.current === request && askOwner.current === ownerId;
    const scope = receiptScope.current, generation = scope.generation;
    const receiptCurrent = () => receiptScope.current === scope && scope.generation === generation;
    const rememberReceipt = (body: unknown) => {
      if (!receiptCurrent()) return;
      const receipt = parseEveReceipts({ ok: (body as { ok?: unknown } | null)?.ok, receipts: [(body as { receipt?: unknown } | null)?.receipt] })?.[0];
      if (receipt) setReceipts((prev) => receiptCurrent() ? [receipt, ...prev.filter((item) => item.id !== receipt.id)].slice(0, 8) : prev);
      else { receiptWriteEpoch.current++; setReceiptListStatus("unavailable"); }
    };
    askFlight.current = true;
    setAskBusy(true);
    try {
      const decision = eveComputerDecision(text, workspace.halted, pairingStatus);
      if (decision.kind !== "none") {
        setAskReply(decision.message);
        const recorded = await fetch("/api/mind/receipts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "record", state: "PROPOSED", action: "computer-control", detail: decision.message }) }).then((response) => (response.ok ? response.json() : null)).catch(() => null);
        rememberReceipt(recorded);
        return;
      }
      setAskReply("EVE is answering.");
      void fetch("/api/mind/receipts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "record", state: "PROPOSED", action: "ask-eve", detail: "Asked EVE a question." }) }).then((response) => response.ok ? response.json() : null).then(rememberReceipt).catch(() => rememberReceipt(null));
      const result = await onAsk(text, (answer) => { if (current()) setAskReply(answer); });
      if (!current()) return;
      if (!result.ok) { setAskReply(result.error); return; }
      setAskReply(result.playbackError ? `${result.text}\n\nAudio: ${result.playbackError}` : result.text);
      setAsk("");
      const recorded = await fetch("/api/mind/receipts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "record", state: "EXECUTED", action: "ask-eve", detail: "EVE returned a written answer." }) }).then((response) => (response.ok ? response.json() : null)).catch(() => null);
      rememberReceipt(recorded);
    } catch {
      if (current()) setAskReply("EVE did not finish that reply. Nothing was marked complete.");
    } finally {
      if (current()) { askFlight.current = false; setAskBusy(false); }
    }
  }

  const heard = projectFromSpeech(ask);

  return (
    <section className="h-full min-h-0 overflow-auto p-4 md:p-6" data-testid="eve-workbench" aria-labelledby="eve-workbench-title">
      <div className="mx-auto flex max-w-[1500px] flex-col gap-4">
        <header className="page-hero flex flex-col gap-4 p-4 md:flex-row md:items-center md:justify-between md:p-6">
          <div className="flex min-w-0 flex-col items-stretch gap-4 sm:flex-row sm:items-center">
            <div hidden={eveBand !== "talk" && eveBand !== "figure"}>
            <EveTurn expression={expression} framing={framing} projection={heard ?? undefined} className="eve-stage-panel" showHead />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted">Adrian Core · Intelligence</p>
              <h1 id="eve-workbench-title" className="font-display text-3xl font-bold md:text-4xl">EVE</h1>
              <p className="mt-1 text-sm text-muted">Talk to EVE here. This is the person, not the Speak overlay. She is AI.</p>
            </div>
          </div>
          <nav className="flex flex-wrap gap-2" aria-label="EVE workbench destinations" hidden={eveBand !== "talk"}>
            <button type="button" onClick={onOpenChat} className="inline-flex min-h-11 items-center gap-2 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink">
              Open Chat <ArrowUpRight className="size-4" />
            </button>
            <button type="button" data-testid="eve-human-code" onClick={() => onOpenCode?.(ask.trim() || codeThreads[0]?.title || "continue the coding discussion")} className="inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-4 text-sm">Continue in Intelligence</button>
            <button type="button" onClick={onOpenAgents} className="inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-4 text-sm">Agents</button>
            <button type="button" onClick={onOpenRuns} className="inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-4 text-sm">Run history</button>
            <button type="button" onClick={onOpenConnections} className="inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-4 text-sm">Connections</button>
            <button type="button" onClick={onOpenDashboard} className="inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-4 text-sm">3D Dashboard</button>
          </nav>
        </header>
        <nav className="flex flex-wrap gap-2" aria-label="EVE groups">
          {([
            ["talk", "Talk"],
            ["video", "Video"],
            ["status", "Status"],
            ["pairing", "Pairing"],
            ["tasks", "Tasks"],
            ["figure", "Figure"],
            ["records", "Records"],
            ["skills", "Skills"],
          ] as const).map(([id, label]) => (
            <button key={id} type="button" className={`min-h-11 rounded-panel border px-3 text-sm ${eveBand === id ? "border-accent bg-accent text-accent-ink" : "border-line"}`} aria-pressed={eveBand === id} onClick={() => setEveBand(id)}>{label}</button>
          ))}
        </nav>
        <section className="rounded-panel border border-line bg-surface p-4" aria-label="Skill Forge event stream" data-testid="eve-skills" hidden={eveBand !== "skills"}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Skills</h2>
              <p className="mt-1 text-sm text-muted">Execution state comes from the authenticated server-side broker. No model-generated progress is shown here.</p>
            </div>
            <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => setSkillEventsRefresh((value) => value + 1)}>Refresh events</button>
          </div>
          <p className="mt-3 text-sm text-muted" role="status">{skillEventsStatus}</p>
          {skillEvents.length === 0 ? <p className="mt-2 rounded-panel border border-line p-3 text-sm text-muted">No Skill Forge execution events are recorded.</p> : <ol className="mt-3 space-y-2">
            {skillEvents.map((event) => <li key={event.eventId} className="rounded-panel border border-line p-3" data-task-id={event.taskId} data-event-id={event.eventId}>
              <div className="flex flex-wrap items-center justify-between gap-2"><strong>{event.skillId}</strong><span className="rounded-full border border-line px-2 py-0.5 text-xs">{event.status.replaceAll("_", " ")}</span></div>
              <p className="mt-1 text-xs text-muted">{event.source} · Task {event.taskId} · {stamp(event.at)}</p>
              <pre className="mt-2 whitespace-pre-wrap break-words text-xs text-muted">{JSON.stringify(event.detail)}</pre>
            </li>)}
          </ol>}
        </section>

        <div hidden={eveBand !== "video" && eveBand !== "figure" && eveBand !== "talk"}>
          <NuanceCallCard halted={workspace.halted === true} />
        </div>

        <section className="rounded-panel border border-line bg-surface p-4" data-testid="eve-talk" hidden={eveBand !== "talk"}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Talk with EVE</h2>
              <p className="mt-1 text-sm text-muted">Ask a question here or open Speak for a live voice conversation. EVE follows the current chat’s memory settings.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="inline-flex min-h-11 items-center rounded-panel border border-line px-3 text-sm font-medium" onClick={() => setEveBand("video")} data-testid="eve-nuance-quick">
                Live Video · Nuance AI
              </button>
              <button type="button" className="inline-flex min-h-11 items-center rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink" onClick={() => onTalk?.()} data-testid="eve-talk-open">
                Open Speak
              </button>
            </div>
          </div>
          <form className="mt-3 flex flex-col gap-2 sm:flex-row" onSubmit={(event) => void askEve(event)}>
            <input value={ask} onChange={(event) => setAsk(event.target.value)} maxLength={2000} aria-label="Ask EVE" placeholder="Type a question for EVE" className="min-h-11 min-w-0 flex-1 rounded-panel border border-line bg-bg px-3 text-sm" disabled={askBusy || !onAsk} />
            <button type="submit" className="inline-flex min-h-11 items-center justify-center rounded-panel border border-line px-4 text-sm font-semibold disabled:opacity-50" disabled={askBusy || !onAsk || !ask.trim()} data-testid="eve-ask">
              {askBusy ? "Answering" : "Ask"}
            </button>
          </form>
          {askReply ? <p className="mt-3 whitespace-pre-wrap text-sm" role="status" data-testid="eve-reply">{askReply}</p> : null}
          <div className="mt-3 rounded-panel border border-line p-3" data-testid="intelligence-memory-spine">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold">Shared Memory Spine</p>
              <span className="text-xs text-muted">{memorySpine.counts.chats} chats · {memorySpine.counts.files} files · {memorySpine.counts.runs} runs</span>
            </div>
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <input value={memoryQuery} onChange={(event) => setMemoryQuery(event.target.value)} placeholder="Search shared chats, attachments, and Build runs…" aria-label="Search shared memory spine" className="min-h-9 min-w-0 flex-1 rounded-panel border border-line bg-bg px-3 text-xs" />
              <button type="button" className="min-h-9 rounded-panel border border-line px-3 text-xs font-medium disabled:opacity-50" disabled={!memorySpine.promptContext} onClick={() => setAsk((prev) => `${memorySpine.promptContext.slice(0, 600)}\n\n${prev}`)}>
                Use in Ask
              </button>
            </div>
            {memorySpine.items.length > 0 ? (
              <ul className="mt-2 grid gap-1.5 text-xs text-muted sm:grid-cols-2">
                {memorySpine.items.slice(0, 4).map((item) => (
                  <li key={item.id} className="truncate rounded-panel border border-line px-2.5 py-1.5">
                    <span className="font-semibold uppercase">{item.source}</span> · {item.title}
                  </li>
                ))}
              </ul>
            ) : <p className="mt-2 text-xs text-muted">No matching cross-surface items yet.</p>}
          </div>
          <div className="mt-3 rounded-panel border border-line p-3" data-testid="eve-projection">
            <p className="text-sm font-semibold">EVE's computer</p>
            <p className="mt-1 text-xs text-muted">{heard.note}</p>
            <p className="mt-1 text-sm" data-testid="eve-projection-label">Projecting {heard.label}</p>
            <div className="mt-2 h-8 rounded-panel" style={{ background: heard.sky }} data-testid="eve-projection-swatch" />
          </div>
          <div className="mt-3" data-testid="eve-receipts">
            <p className="text-xs uppercase tracking-wide text-muted">Receipts</p>
            <p className="mt-1 text-sm text-muted" role="status">{receiptListStatus === "checking" ? "Checking account receipts…" : receiptListStatus === "sign-in" ? "Sign in to check account receipts." : receiptListStatus === "unavailable" ? "Account receipts may be incomplete. Check them again." : receipts.length === 0 ? "No account receipts were reported." : "Recent account receipts"}</p>
            {receiptListStatus === "unavailable" && <button type="button" className="mt-2 min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => setReceiptListAttempt((attempt) => attempt + 1)}>Retry receipt check</button>}
            {receipts.map((item) => <p key={item.id} className="mt-1 text-sm">{item.state} · {item.action} · {item.detail}</p>)}
          </div>
          {codeThreads.length > 0 ? (
            <div className="mt-3 flex flex-wrap gap-2" aria-label="Recent coding threads">
              {codeThreads.map((thread) => (
                <button key={thread.id} type="button" title={threadLabel(thread)} className="inline-flex min-h-11 max-w-full items-center truncate rounded-panel border border-line px-3 text-sm" onClick={() => onOpenCode?.(thread.title)}>
                  {threadLabel(thread)}
                </button>
              ))}
            </div>
          ) : null}
        </section>

        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Workbench status" hidden={eveBand !== "status"}>
          <div className="rounded-panel border border-line bg-surface p-4">
            <p className="text-xs uppercase tracking-wide text-muted">Open task records</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums">{taskCounts.total}</p>
            <p className="mt-1 text-xs text-muted">{taskCounts.queued} queued · {taskCounts.running} running · {taskCounts.approval} awaiting approval · {taskCounts.external} waiting on an external step · {taskCounts.cancelRequested} cancellation requested</p>
            <p className="mt-1 text-xs text-muted">These are workspace records; an external step or cancellation may still be unconfirmed.</p>
          </div>
          <div className="rounded-panel border border-line bg-surface p-4">
            <p className="text-xs uppercase tracking-wide text-muted">Failed tasks</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums">{failedRuns}</p>
            <p className="mt-1 text-xs text-muted">Failed runs kept in this workspace</p>
          </div>
          <div className="rounded-panel border border-line bg-surface p-4">
            <p className="text-xs uppercase tracking-wide text-muted">Files</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums">{workspace.files.length}</p>
            <p className="mt-1 text-xs text-muted">Saved text artifacts on this device</p>
          </div>
          <div className="rounded-panel border border-line bg-surface p-4">
            <p className="text-xs uppercase tracking-wide text-muted">Emergency stop · owner only</p>
            <p className={"mt-2 text-xl font-semibold " + (workspace.halted ? "text-rose-300" : "text-emerald-300")}>{workspace.halted ? "ON" : "OFF"}</p>
            <p className="mt-1 text-xs text-muted">EVE cannot press or clear this. It stays with you.</p>
            <button type="button" onClick={onToggleStop} data-testid="owner-emergency-stop" className="mt-3 inline-flex min-h-11 items-center rounded-panel border border-line px-3 text-sm">
              {workspace.halted ? "Clear stop" : "Emergency stop"}
            </button>
          </div>
          <div className="rounded-panel border border-line bg-surface p-4" data-testid="computer-control">
            <p className="text-xs uppercase tracking-wide text-muted">Your computer</p>
            <p className="mt-2 text-xl font-semibold">{pairingStatus === "paired" ? "Paired" : pairingStatus === "not_paired" ? "Not paired" : pairingStatus === "checking" ? "Checking pairing status" : "Pairing status unavailable"}</p>
            <p className="mt-1 text-xs text-muted">Opening Build does not move a Windows PC. Coding runs only when Build shows a hosted worker or this computer is paired. Nothing was started from this status.</p>
            <p className="mt-2 text-xs text-muted">Blocked: {BLOCKED_CONTROL.join(", ")}. {pairedComputer ? `Approvable only by you: ${APPROVABLE_TODAY.join(", ")}.` : "Nothing on a Windows PC moves until that computer is paired and you approve the exact action."} EVE cannot approve or press the stop.</p>
          </div>
        </section>

        <div hidden={eveBand !== "pairing"}>
        <OwnerFlow
          halted={workspace.halted}
          recording={recording}
          recordingSeconds={recordingSeconds} recordingStartedAt={recordingStartedAt}
          onOpenSpeak={() => onTalk?.()}
          onToggleStop={onToggleStop}
          onStopRecording={() => onStopRecording?.()}
        />
        </div>

        <section className="rounded-panel border border-line bg-surface p-4 md:p-5" hidden={eveBand !== "tasks"}>
          <h2 className="text-lg font-semibold">Start a local task</h2>
          <p className="mt-1 text-sm text-muted">Queues a saved agent on this device.</p>
          <form
            className="mt-3 grid gap-2 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto]"
            onSubmit={queueLocalTask}
          >
            <label className="grid gap-1 text-xs text-muted">
              Agent
              <select value={agentId} onChange={(event) => setAgentId(event.target.value)} className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm text-fg" disabled={agents.length === 0 || workspace.halted}>
                {agents.length === 0 && <option value="">No saved agent</option>}
                {agentId && !selectedAgentAvailable && <option value={agentId} disabled>Selected agent {agentId} · unavailable</option>}
                {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-xs text-muted">
              Goal
              <input value={goal} onChange={(event) => { localTaskSubmitted.current = false; setGoal(event.target.value); }} maxLength={2000} placeholder="What should this agent do with stored data?" className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm text-fg" disabled={workspace.halted} />
            </label>
            <button type="submit" className="inline-flex min-h-11 items-center justify-center self-end rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink disabled:opacity-50" disabled={workspace.halted || !selectedAgentAvailable || !goal.trim() || localTaskNeedsReview}>
              Queue task
            </button>
          </form>
          {localTaskNote && <p role="status" className="mt-2 text-sm text-muted">{localTaskNote}</p>}
          {localTaskNeedsReview && <button type="button" className="mt-2 min-h-11 rounded-panel border border-warning px-3 text-sm" onClick={() => { localTaskReview.current = false; localTaskSubmitted.current = false; setLocalTaskNeedsReview(false); setLocalTaskNote("The earlier queue outcome is still unconfirmed. Check the task list before retrying; acknowledgement does not reconcile it."); }}>I understand the queue outcome is unconfirmed</button>}
          {agents.length === 0 ? <p className="mt-2 text-sm text-muted">No local agent is saved. Add one on Agents. Nothing was queued.</p> : !selectedAgentAvailable && agentId ? <p className="mt-2 text-sm text-muted">The selected agent is no longer available. Choose another; the task remains in the field.</p> : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="inline-flex min-h-11 items-center rounded-panel border border-line px-3 text-sm disabled:opacity-50" disabled={workspace.halted} onClick={() => onCommand({ type: "step" })}>
              Step local worker
            </button>
            <button type="button" className="inline-flex min-h-11 items-center rounded-panel border border-line px-3 text-sm disabled:opacity-50" disabled={serverBusy || serverNeedsReview} onClick={() => void stepServerCopy()}>
              {serverBusy ? "Stepping server copy…" : "Step saved server copy"}
            </button>
          </div>
          {serverNote ? <p className="mt-2 text-sm text-muted" role="status">{serverNote}</p> : null}
          {serverNeedsReview ? <button type="button" className="mt-2 min-h-11 rounded-panel border border-warning px-3 text-sm" onClick={() => { serverReview.current = false; setServerNeedsReview(false); setServerNote("The earlier server-pass outcome is still unconfirmed. Check the saved server workspace before retrying."); }}>I understand the server-pass outcome is unconfirmed</button> : null}
        </section>

        <section className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(18rem,0.8fr)]" hidden={eveBand !== "tasks" && eveBand !== "figure"}>
          <div className="rounded-panel border border-line bg-surface p-4 md:p-5" hidden={eveBand !== "tasks"}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-2 text-lg font-semibold"><Activity className="size-5" /> Task activity</h2>
                <p className="mt-1 text-sm text-muted">Controls call the local fleet. They do not invent progress.</p>
              </div>
            </div>
            {visibleRuns.length === 0 ? (
              <div className="mt-4 rounded-panel border border-dashed border-line p-5">
                <p className="font-medium">No recorded task runs yet</p>
                <p className="mt-1 text-sm text-muted">Queue a saved agent or wait for a due schedule. This panel does not animate activity.</p>
              </div>
            ) : (
              <ul className="mt-4 space-y-2">
                {visibleRuns.map((run) => {
                  const agent = agents.find((item) => item.id === run.agentId);
                  return (
                    <li key={run.id} className="rounded-panel border border-line bg-bg/70 p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <button type="button" className="min-w-0 text-left" onClick={() => setSelectedId(run.id)}>
                          <p className="break-words text-sm font-medium">{run.goal}</p>
                          <p className="mt-1 text-xs text-muted">{agent?.name ?? "Unknown agent"} · Run {run.id.slice(0, 8)} · Step {run.step}/{run.maxSteps} · Updated {stamp(run.updatedAt)}</p>
                        </button>
                        <span className={"rounded-full border px-2 py-1 text-xs " + stateTone(run.state)}>{run.state.replaceAll("_", " ")}</span>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-xs" onClick={() => onCommand({ type: "pause", runId: run.id })}>Pause</button>
                        <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-xs" onClick={() => onCommand({ type: "resume", runId: run.id })}>Resume</button>
                        <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-xs" onClick={() => onCommand({ type: "cancel", runId: run.id })}>Cancel</button>
                        {run.state === "waiting_approval" && run.pendingApproval?.state === "requested" ? (
                          <div className="min-w-0">
                            <p className="break-words text-sm">Review {run.pendingApproval.tool}: {run.pendingApproval.destination}</p>
                            <p className="text-xs text-muted">Expires {stamp(run.pendingApproval.expiresAt)} · one action</p>
                            <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-xs" onClick={() => onCommand({ type: "approve", runId: run.id, actionId: run.pendingApproval!.id })}>Approve this action once</button>
                          </div>
                        ) : null}
                      </div>
                      {run.result ? <p className="mt-2 whitespace-pre-wrap text-sm text-muted">{run.result.slice(0, 500)}</p> : null}
                      {run.error ? <p className="mt-2 whitespace-pre-wrap text-sm text-rose-300">{run.error.slice(0, 400)}</p> : null}
                    </li>
                  );
                })}
              </ul>
            )}
            {selected ? (
              <div className="mt-4 rounded-panel border border-dashed border-line p-3" data-testid="eve-run-detail">
                <h3 className="text-sm font-semibold">Selected task</h3>
                <p className="mt-1 text-sm">{selected.goal}</p>
                <p className="mt-1 text-xs text-muted">State {selected.state} · worker {selected.workerId ?? "none"} · created {stamp(selected.createdAt)}</p>
                {selected.plan.length > 0 ? (
                  <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs text-muted">
                    {selected.plan.map((step) => <li key={step.id}>{step.title} · {step.tool}</li>)}
                  </ol>
                ) : <p className="mt-2 text-xs text-muted">No plan was stored for this run.</p>}
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-4" hidden={eveBand !== "figure"}>
            <section className="rounded-panel border border-line bg-surface p-4">
              <h2 className="flex items-center gap-2 font-semibold"><Bot className="size-5" /> Digital human</h2>
              <p className="mt-1 text-xs text-muted">{roster.femaleFilled} of {roster.femaleFilled + roster.femaleOpen} female identities filled. {roster.maleFilled} of {roster.maleOpen} male identities filled. Same Adrian Core. No extra permissions.</p>
              <EveTurn expression={expression} framing={framing} projection={heard ?? undefined} />
              <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Avatar framing">
                {(["full", "upper", "face", "compact"] as AvatarFraming[]).map((mode) => (
                  <button key={mode} type="button" className={"min-h-11 rounded-panel border px-3 text-xs " + (framing === mode ? "border-accent bg-accent/10" : "border-line")} onClick={() => { setFraming(mode); writeStoredFraming(mode, preferenceStorage); }}>{mode}</button>
                ))}
              </div>
              <label className="mt-3 grid gap-1 text-xs text-muted">
                Expression
                <select className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm text-fg" value={expression ?? "auto"} onChange={(event) => setExpression(event.target.value === "auto" ? null : event.target.value as AvatarExpression)}>
                  <option value="auto">Follow live state</option>
                  {AVATAR_EXPRESSIONS.map((item) => <option key={item} value={item}>{item}</option>)}
                </select>
              </label>
              <p className="mt-2 text-sm">Active chat: {chatTitle || "No chat open"} · style {style?.label ?? "Assistant"}{resolvePersonalityId(personalityId) === "custom" && customPersonality ? ` · “${customPersonality.slice(0, 80)}”` : ""}</p>
              <button
                type="button"
                className="mt-2 inline-flex min-h-11 items-center rounded-panel border border-line px-3 text-sm"
                onClick={() => onPreviewVoice?.(`Hello. I am ${MIND_CHARACTERS.find((item) => item.id === characterId)?.name ?? "EVE"}.`)}
              >
                Play voice preview
              </button>
              <p className="mt-1 text-xs text-muted">Preview speaks only if a speech key is configured. It does not invent audio. Lip sync follows that playback.</p>
              <div className="mt-3 grid gap-2">
                {MIND_CHARACTERS.map((character) => (
                  <button key={character.id} type="button" onClick={() => chooseCharacter(character.id)} className={"rounded-panel border px-3 py-2 text-left " + (characterId === character.id ? "border-accent bg-accent/10" : "border-line")} aria-pressed={characterId === character.id}>
                    <span className="block text-sm font-semibold">{character.name} · {character.role}</span>
                    <span className="block text-xs text-muted">Voice {character.voiceId}. {character.summary}</span>
                  </button>
                ))}
              </div>
              <p className="mt-3 text-xs text-muted">The generated figure is not shown. Emma's Nuance video is the paid face. While that API face is reserved, the face panel uses the MIT TalkingHead sample. It is not a new generated person.</p>
            </section>

            <section className="rounded-panel border border-line bg-surface p-4">
              <h2 className="flex items-center gap-2 font-semibold"><Globe2 className="size-5" /> Browser sessions</h2>
              {browsers.length === 0 ? (
                <p className="mt-2 text-sm text-muted">No browser session is recorded in this workspace. Remote browser status is not confirmed here.</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {browsers.map((browser) => (
                    <li key={browser.id} className="rounded-panel border border-line p-3">
                      <p className="break-all text-sm font-medium">{browser.title || browser.url}</p>
                      <p className="mt-1 text-xs text-muted">{browser.status} · {browser.lastAction || "No action recorded"} · {stamp(browser.updatedAt)}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {visiblePaperclip?.state === "connected" || paperclipOpened ? (
              <section className="rounded-panel border border-line bg-surface p-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-semibold">Paperclip</h2>
                  <button type="button" disabled={paperclipChecking} className="min-h-11 rounded-panel border border-line px-3 text-xs disabled:opacity-50" onClick={() => void refreshPaperclip(true)}>Refresh</button>
                </div>
                <p className="mt-2 text-sm text-muted" role="status">{paperclipChecking ? "Checking Paperclip status…" : visiblePaperclip?.message || "Paperclip status could not be confirmed."}</p>
                {visiblePaperclip && <p className="mt-2 text-xs text-muted">{visiblePaperclip.agents.length} agent(s), {visiblePaperclip.runs.length} heartbeat run(s). Checked {stamp(visiblePaperclip.checkedAt)}; availability may have changed.</p>}
              </section>
            ) : null}
          </div>
        </section>

        <section className="grid gap-4 xl:grid-cols-3" hidden={eveBand !== "records"}>
          <div className="rounded-panel border border-line bg-surface p-4">
            <h2 className="font-semibold">Agent health</h2>
            {agents.length === 0 ? <p className="mt-2 text-sm text-muted">No saved agents.</p> : (
              <ul className="mt-3 space-y-2 text-sm">
                {agents.map((agent) => {
                  const deployment = workspace.deployments.find((item) => item.agentId === agent.id);
                  return (
                    <li key={agent.id} className="rounded-panel border border-line p-3">
                      <p className="font-medium">{agent.name}</p>
                      <p className="text-xs text-muted">{deployment ? `${deployment.target} · ${deployment.state}` : "Not deployed"}{deployment?.error ? ` · ${deployment.error}` : ""}</p>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div className="rounded-panel border border-line bg-surface p-4">
            <h2 className="font-semibold">Schedules</h2>
            {workspace.schedules.length === 0 ? <p className="mt-2 text-sm text-muted">No schedules are saved.</p> : (
              <ul className="mt-3 space-y-2">
                {workspace.schedules.map((job) => (
                  <li key={job.id} className="rounded-panel border border-line p-3 text-sm">
                    <p className="font-medium">{job.name}</p>
                    <p className="text-xs text-muted">{job.enabled ? "Enabled" : "Paused"} · next {stamp(job.nextRunAt)}</p>
                    <button type="button" className="mt-2 min-h-11 rounded-panel border border-line px-3 text-xs" onClick={() => onCommand({ type: "set_schedule", id: job.id, enabled: !job.enabled })}>
                      {job.enabled ? "Pause schedule" : "Enable schedule"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="rounded-panel border border-line bg-surface p-4">
            <h2 className="flex items-center gap-2 font-semibold"><FileText className="size-5" /> Artifacts</h2>
            <IntelligenceArtifacts key={ownerId ?? "no-owner"} files={workspace.files} />
          </div>
        </section>

        <section className="grid gap-4 xl:grid-cols-2" hidden={eveBand !== "records"}>
          <div className="rounded-panel border border-line bg-surface p-4">
            <h2 className="flex items-center gap-2 font-semibold"><Clock3 className="size-5" /> Recorded events</h2>
            {events.length === 0 ? <p className="mt-2 text-sm text-muted">No run events have been recorded.</p> : (
              <ul className="mt-3 space-y-2">
                {events.map((event) => (
                  <li key={event.id} className="border-l-2 border-line pl-3">
                    <p className="text-sm font-medium">{event.kind.replaceAll("_", " ")}</p>
                    <p className="text-xs text-muted">{event.detail}</p>
                    <p className="mt-1 text-[11px] text-muted">{stamp(event.at)}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="rounded-panel border border-line bg-surface p-4">
            <h2 className="flex items-center gap-2 font-semibold"><ShieldCheck className="size-5" /> What is actually connected</h2>
            <ul className="mt-3 space-y-3 text-sm">
              <li className="flex items-start gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-300" /><span>Local queue, pause, resume, cancel, schedule pause and emergency stop use the saved workspace.</span></li>
              {visiblePaperclip?.state === "connected" ? <li className="flex items-start gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-300" /><span>Paperclip answered a health check for the configured company.</span></li> : null}
              <li className="flex items-start gap-2"><CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-300" /><span>Lip-sync, a hosted always-on process, and external OAuth actions are not claimed by this screen.</span></li>
            </ul>
          </div>
        </section>
      </div>
    </section>
  );
}
