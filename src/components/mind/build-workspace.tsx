import { knownCodeFilesFor, reviewedRelatedNavigation, type CodeBufferSource } from "@/lib/mind/kimi/code-navigation";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Activity, Code2, FileDiff, FolderOpen, RefreshCw, Send, ShieldCheck, Terminal, WifiOff } from "lucide-react";
import { KimiPhase4Panel } from "@/components/mind/kimi-phase4-panel";
import { GitReview, type GitReport } from "@/components/mind/git-review";
import { companionStatusLabel, parseCompanionStatus, type CompanionState } from "@/components/mind/companion-presentation";
import { buildHandoffCompleted, directBuildTurnCompleted, workTaskStatus } from "@/components/mind/work-task-status";
import { CodeIde } from "@/components/mind/code-ide";
import { WorkChangeReview } from "./work-change-review";
import { gitRecoveryRegistry, useGitRecovery, WorkGitRecovery } from "./work-git-recovery";
import { terminalRecoveryRegistry, useTerminalRecovery, WorkTerminalRecovery } from "./work-terminal-recovery";
import { useWorkFilePages, WorkFilePageControls, WorkFilePageError } from "./work-file-pages";
import { useAccountPreferences } from "@/components/mind/account-preferences-context";
import { collectAccountSkillApplications, skillReceiptSummary } from "@/lib/mind/skill-activation";
import { InlineImage } from "./media/inline-image";
import { AnswerTabs, RunActivity } from "./message-body";
import { BrowserEnvironments } from "@/components/mind/browser-environments";
import { OwnerFlow } from "@/components/mind/owner-flow";
import { BuildAcceptanceCard } from "@/components/mind/build-acceptance-card";
import { ActionsButton, ActionOverlay } from "@/components/mind/conversation-menu";
import { getBearerToken } from "@/lib/auth/client";
import { readVoicePreferences } from "@/lib/mind/voice-preferences";
import { readSavedSpeechPace } from "@/lib/mind/voice/stage-routing";
import type { ModelTier, ModelTierCatalogRow } from "@/lib/mind/model-tiers";
import type { ImageAttachment } from "@/lib/mind/media";
import { ComposerMore, MenuCluster, menuChip } from "@/components/mind/menu-material";
import { ComposerQueue, queueRemovalMatches } from "@/components/mind/composer-queue";
import { cueMessage, dropCued, EMPTY_CUE, hasCueAttachments, moveCued, readCue, receiveTransferredCue, type CuedMessage, type CueAttachments, type CuedFile } from "@/lib/mind/message-cue";
import { approvedPlan, canQueuePlan, type QueuedPlanApproval } from "@/lib/mind/kimi/queued-plan";
import { useComposerDraft } from "@/lib/mind/use-composer-draft";
import { chatTurnBody, loadModeInstructions } from "@/lib/mind/logic-routes";
import { checkTurnReceipt, consumeMindTurn, prepareTurnId } from "@/lib/mind/live-turn";
import { boundAbortSignal } from "@/lib/mind/turn-timeouts";
import { applyBuildSave, buildBufferKey as bufferKey, buildDraftKey, buildResultHandoff, matchesBuildSave, parseBuildDraft, serializeBuildDraft, type BuildPlanReply, type BuildEditorBuffer as EditorBuffer, type BuildFileTarget as FileTarget } from "@/lib/mind/kimi/build-review";
import { buildResultKey, canReturnBuildResult, parseBuildResult, readBuildReturnSource, serializeBuildResult, type BuildReturnSource, type BuildStoredReceipt, type BuildStoredResult } from "@/lib/mind/kimi/build-result";
import type { BuildSourceReceipt } from "@/lib/mind/kimi/source-receipt";
import { buildArtifactHref, buildArtifactName, type BuildArtifactStatus } from "@/lib/mind/kimi/build-artifact";
import { buildRunPath } from "@/lib/mind/app-location";
import { buildBranchName, workRunStorageKey, workStorageKey } from "@/lib/mind/kimi/build-scope";
import { buildHandoffKey, normalizeWorkMedia, parseChatBuildHandoff, workImageKey, type ChatBuildHandoff, type WorkImageRef, type WorkMedia, type WorkOriginalRef } from "@/lib/mind/kimi/build-handoff";
import { MAX_IMAGES_PER_TURN } from "@/lib/mind/media/types";
import { MAX_BUILD_TASK_CHARACTERS } from "@/lib/mind/kimi/build-guidance";
import { previewPathPrefix } from "@/lib/preview-path-prefix";
import { publicBuildReadError } from "@/lib/mind/kimi/build-storage-error";

type BuildEvent = {
  id: string;
  type: string;
  createdAt: string;
  payload: Record<string, unknown>;
};

type BuildJob = {
  sourceReceipt?: { workspace: string; cwd: string; files: { path: string; sha256: string }[]; policy: string } | null;
  id: string;
  status: "queued" | "running" | "cancel_requested" | "cancelled" | "done" | "error" | "timeout" | "unconfirmed";
  output: string;
  error: string;
  createdAt: string;
  updatedAt: string;
};
type FileResult = FileTarget & { files?: WorkspaceFile[]; matches?: { path: string }[]; path?: string; content?: string; before?: string; after?: string; truncated?: boolean; nextCursor?: string; total?: number; revision?: string };

type WorkspaceFile = { path: string; bytes: number };

function updateText(event: BuildEvent): string {
  const update = event.payload.update;
  if (!update || typeof update !== "object") return "";
  const content = (update as { content?: unknown }).content;
  if (!content || typeof content !== "object") return "";
  const text = (content as { text?: unknown }).text;
  return typeof text === "string" ? text : "";
}

function eventLabel(event: BuildEvent): string {
  const labels: Record<string, string> = {
    runtime_start: "Runtime starting",
    initialized: "ACP initialized",
    session_created: "Session created",
    session_update: "Agent update",
    permission_request: "Permission requested",
    terminal_request: "Terminal request denied",
    file_write: "File written",
    file_read: "File read",
    file_list: "Workspace listed",
    terminal_start: "Terminal started",
    terminal_complete: "Terminal complete",
    session_complete: "Session complete",
    runtime_error: "Runtime error",
  };
  return labels[event.type] ?? event.type.replaceAll("_", " ");
}

type BuildWorkspaceProps = {
  planningCatalog?: ModelTierCatalogRow[];
  sharedTier?: ModelTier;
  composer?: {
    browserActivity?: ReactNode;
    staged: CuedFile | null;
    images: ImageAttachment[];
    message: string | null;
    onFile: () => void;
    onPhoto: () => void;
    onCamera: () => void;
    onPlugins: () => void;
    replaceAttachments: (attachments?: CueAttachments) => void;
    removeFile: () => void;
    removeImage: (index: number) => void;
  };
  operatorCommand?: (text: string) => Promise<string | null>;
  plannerRef?: { current: ((words: string, images: unknown[]) => Promise<string | undefined>) | null };
  ownerId?: string;
  deviceQueueEnabled?: boolean;
  projectId?: string | null;
  runId?: string | null;
  workProjects?: { id: string; name: string }[];
  onSelectProject?: (id: string | null) => void;
  onReturnResult?: (result: BuildStoredResult) => string | undefined;
  resolveWorkImages?: (source: string, refs: WorkImageRef[]) => Promise<ImageAttachment[]>;
  downloadWorkOriginal?: (source: string, original: WorkOriginalRef) => Promise<void>;
  enabledSkills?: Record<string, boolean>;
  freeOnly?: boolean;
  onDiscuss?: (text: string) => void;
  onOpenSourceChat?: (id: string) => void;
  onResult?: (text: string) => void;
  halted?: boolean;
  recording?: boolean;
  recordingSeconds?: number;
  onOpenSpeak?: () => void;
  onToggleStop?: () => void;
  onStopRecording?: () => void;
};

export function BuildWorkspace(props: BuildWorkspaceProps = {}) {
  const projectId = props.projectId ?? null;
  const key = JSON.stringify([props.ownerId, projectId, props.runId]);
  if (props.runId) return <BuildRunReview key={key} owner={props.ownerId} projectId={projectId} runId={props.runId} onBack={() => props.onSelectProject?.(projectId)} />;
  return <BuildWorkspaceSession key={key} {...props} projectId={projectId} />;
}

function BuildArtifactLink({ artifact, runId, projectId }: { artifact: BuildArtifactStatus; runId: string; projectId: string | null }) {
  return artifact.status === "saved"
    ? <a href={buildArtifactHref(runId, projectId)} className="inline-flex min-h-11 items-center underline">Download {artifact.name} · {artifact.bytes.toLocaleString()} bytes</a>
    : <p role="status">The Build finished. The Companion could not save {artifact.name}.</p>;
}

function BuildRunReview({ owner, projectId, runId, onBack }: { owner?: string; projectId: string | null; runId: string; onBack: () => void }) {
  const [result, setResult] = useState<BuildStoredResult | null>();
  useEffect(() => {
    const accountId = owner;
    if (!accountId) { setResult(null); return; }
    const controller = new AbortController();
    const matchesRun = (saved: BuildStoredResult | null) => saved?.job.status === "done" &&
      ((saved.source?.runId === runId && canReturnBuildResult(saved.job, saved.source)) || (saved.job.id === runId && Boolean(saved.receipt?.artifact)));
    try {
      const saved = parseBuildResult(localStorage.getItem(workRunStorageKey(accountId, projectId, runId)), accountId, projectId);
      if (matchesRun(saved)) { setResult(saved); return; }
    } catch { /* A paired run can be reopened without this browser's local copy. */ }
    async function load(accountId: string) {
      const query = new URLSearchParams({ jobId: runId, reviewProject: projectId ?? "" });
      try {
        const response = await fetch(`/api/mind/build/session?${query}`, { credentials: "include", cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]) });
        const body = response.ok ? await response.json() as { result?: BuildStoredResult } : null;
        const saved = body?.result ? parseBuildResult(JSON.stringify(body.result), accountId, projectId) : null;
        if (!controller.signal.aborted) setResult(matchesRun(saved) ? saved : null);
      } catch { if (!controller.signal.aborted) setResult(null); }
    }
    void load(accountId);
    return () => controller.abort();
  }, [owner, projectId, runId]);
  return <section className="dense-card min-w-0 space-y-3" aria-label="Saved Build run">
    <button type="button" className="min-h-11 underline" onClick={onBack}>Back to Work draft</button>
    <h2 className="font-semibold">Build run receipt</h2>
    {result ? <>{result.receipt?.verifiedBranch && <p className="text-sm text-muted">Git branch verified before dispatch · {result.receipt.verifiedBranch}</p>}{result.receipt?.artifact && <BuildArtifactLink artifact={result.receipt.artifact} runId={runId} projectId={projectId} />}<div className="build-reading-result">{buildResultHandoff(result.receipt?.filesChanged || [], result.job.output, result.receipt?.operationId || runId, { completed: true, outputComplete: result.receipt?.outputComplete })}</div></>
      : <p role="status">{result === undefined ? "Loading saved receipt…" : "This receipt is unavailable for the current account, project, or browser. No task was started."}</p>}
  </section>;
}

function BuildWorkspaceSession(props: BuildWorkspaceProps & { projectId: string | null }) {
  const projectId = props.projectId;
  const ownerKey = props.ownerId || "signed-out";
  const draftKey = buildDraftKey(ownerKey, projectId);
  const resultKey = buildResultKey(ownerKey, projectId);
  const lastJobKey = workStorageKey(ownerKey, projectId, "last-job", `adrian-build-last-job.${ownerKey}`);
  const liveKey = workStorageKey(ownerKey, projectId, "live-session", `adrian-build-live-session.${ownerKey}`);
  const pendingSourceKey = workStorageKey(ownerKey, projectId, "pending-source", `adrian-build-pending-source.${ownerKey}`);
  const preferenceStorage = useAccountPreferences();
  const [dictationEnabled, setDictationEnabled] = useState(() => readVoicePreferences(preferenceStorage).enabled);
  useEffect(() => {
    const refresh = () => setDictationEnabled(readVoicePreferences(preferenceStorage).enabled);
    refresh();
    window.addEventListener("adrian-dictation-preferences", refresh);
    return () => window.removeEventListener("adrian-dictation-preferences", refresh);
  }, [preferenceStorage]);
  const apiPrefix = typeof window === "undefined" ? "" : previewPathPrefix(window.location.hostname, window.location.pathname) || "";
  const mounted = useRef(true);
  const buildSpeechGeneration = useRef(0);
  const voiceSubmitFlight = useRef(false);
  const [voiceSubmitting, setVoiceSubmitting] = useState(false);
  const currentDraftKey = useRef(draftKey);
  currentDraftKey.current = draftKey;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [draftHydrated, setDraftHydrated] = useState(false);
  const [companion, setCompanion] = useState<CompanionState>({});
  const companionRequest = useRef(0);
  const [band, setBand] = useState<"actions" | "files" | "message" | "editor">("message");
  const [prompt, setPrompt] = useState("");
  const [queuedTasks, setQueuedTasks] = useComposerDraft(
    JSON.stringify([props.ownerId ?? null, ["work-tasks", projectId]]), "queue", EMPTY_CUE, Boolean(props.ownerId), true,
  );
  const queuedTaskRows = useMemo(() => readCue(queuedTasks), [queuedTasks]);
  const [incomingTask, setIncomingTask] = useState<{ text: string; threadId: string | null; mode: string | null; chat?: ChatBuildHandoff } | null>(null);
  const [sourceChatId, setSourceChatId] = useState<string>();
  const [workMedia, setWorkMedia] = useState<WorkMedia>();
  const taskField = useRef<HTMLTextAreaElement>(null);
  const planningController = useRef<AbortController | null>(null);
  useEffect(() => {
    if (props.halted) planningController.current?.abort();
    return () => planningController.current?.abort();
  }, [props.halted]);
  const [cwd, setCwd] = useState("");
  const [runtimeChoice, setRuntimeChoice] = useState("");
  const filePageKey = JSON.stringify([props.ownerId ?? null, projectId, runtimeChoice, cwd.trim()]);
  const filePageScope = useRef({ key: filePageKey });
  if (filePageScope.current.key !== filePageKey) filePageScope.current = { key: filePageKey };
  const [branch, setBranch] = useState("");
  const [artifactName, setArtifactName] = useState("");
  const [job, setJob] = useState<BuildJob | null>(null);
  const [resultSource, setResultSource] = useState<BuildReturnSource>();
  const pendingSource = useRef<BuildReturnSource | undefined>(undefined);
  const [events, setEvents] = useState<BuildEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [rowMenu, setRowMenu] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [plan, setPlan] = useState("");
  const [savedPlan, setSavedPlan] = useState<BuildPlanReply>();
  const [planModel, setPlanModel] = useState("");
  const [planningTier, setPlanningTier] = useState<ModelTier | null>(null);
  const planFlight = useRef(false);
  const activePlan = useRef<{ id: string; scope: string; context: typeof planningContext } | null>(null);
  const queuedPlan = useRef<(QueuedPlanApproval & { context: typeof planningContext; instruction: string }) | null>(null);
  const [armedPlan, setArmedPlan] = useState<string | null>(null);
  const checkingPlan = useRef(false);
  const [planReceiptNotice, setPlanReceiptNotice] = useState<{ id: string; message: string } | null>(null);
  const [legacyReview, setLegacyReview] = useState("");
  const [separatePlan, setSeparatePlan] = useState("");
  const planAttempts = useRef(new Map<string, string>());
  const planOwner = useRef(props.ownerId);
  planOwner.current = props.ownerId;
  const [planning, setPlanning] = useState(false);
  const [panel, setPanel] = useState<"agent" | "timeline" | "changes" | "editor" | "terminal" | "capabilities" | "browser">("editor");
  const [newFileName, setNewFileName] = useState("");
  const [browserFrame, setBrowserFrame] = useState("");
  const [browserNotice, setBrowserNotice] = useState("");
  const browserFlight = useRef(false);
  const browserReview = useRef(false);
  const [browserBusy, setBrowserBusy] = useState(false);
  const [browserNeedsReview, setBrowserNeedsReview] = useState(false);
  const [selectedFile, setSelectedFile] = useState("");
  const [tabs, setTabs] = useState<string[]>([]);
  const [buffers, setBuffers] = useState<Record<string, EditorBuffer>>({});
  const [executionChoice, setExecutionChoice] = useState(false);
  const [executionReceipt, setExecutionReceipt] = useState<(BuildSourceReceipt & { checked?: boolean }) | null>(null);
  const haltedRef = useRef(props.halted);
  haltedRef.current = props.halted;
  const buffersRef = useRef(buffers);
  const [fileRequests, setFileRequests] = useState(0);
  const fileBusy = fileRequests > 0;
  const [fileNotice, setFileNotice] = useState<string | null>(null);
  const [terminalCommand, setTerminalCommand] = useState("");
  const [terminalOutput, setTerminalOutput] = useState("");
  const [terminalApproval, setTerminalApproval] = useState<{ id: string; token: string; command: string; scopeGeneration: number; gateLease: number; hosted?: boolean; expiresAt?: string } | null>(null);
  const workScope = useRef({ key: draftKey, generation: 0 });
  if (workScope.current.key !== draftKey) workScope.current = { key: draftKey, generation: workScope.current.generation + 1 };
  const [terminalHistory, setTerminalHistory] = useState<{ command: string; text: string; ok: boolean }[]>([]);
  const [terminalReference, setTerminalReference] = useState<{ id: string; command: string; hosted: boolean } | null>(null);
  const [gitReport, setGitReport] = useState<{ generation: number; report: GitReport } | null>(null);
  const gitFlight = useRef(false);
  const gitGate = useGitRecovery(ownerKey);
  const [terminalBusy, setTerminalBusy] = useState(false);
  const [terminalNeedsReview, setTerminalNeedsReview] = useState(false);
  const terminalFlight = useRef(false);
  const terminalLease = useRef<number | null>(null);
  const terminalGate = useTerminalRecovery(ownerKey);
  useEffect(() => () => terminalRecoveryRegistry.leave(ownerKey, terminalLease.current), [ownerKey]);
  const [lastDiff, setLastDiff] = useState<{ path: string; before: string; after: string } | null>(null);
  const [capabilities, setCapabilities] = useState<{ id: string; label: string; status: string; evidence: string }[]>([]);
  const [projects, setProjects] = useState<{ id: string; label: string; cwd: string; instructions: string }[]>([]);
  const [sessions, setSessions] = useState<{ jobId: string; name: string; archived: boolean }[]>([]);
  const [providers, setProviders] = useState<{ id: string; label: string; model: string; hasKey: boolean; runtimeUse: string }[]>([]);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [transcript, setTranscript] = useState("");
  const [model, setModel] = useState("grok");
  const [apiKey, setApiKey] = useState("");
  const [mode, setMode] = useState<"default" | "plan" | "auto">("default");
  const [buildReceipt, setBuildReceipt] = useState<BuildStoredReceipt | null>(null);
  const [sessionId, setSessionId] = useState("");
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const sessionCloseFlight = useRef(false);
  const sessionCloseReview = useRef(false);
  const [sessionCloseBusy, setSessionCloseBusy] = useState(false);
  const [sessionCloseNeedsReview, setSessionCloseNeedsReview] = useState(false);
  const [sessionCloseNotice, setSessionCloseNotice] = useState<string | null>(null);
  const planScope = props.ownerId && !props.halted && !props.freeOnly && !sourceChatId
    ? JSON.stringify([props.ownerId, projectId, cwd, branch, mode, planningTier ?? props.sharedTier ?? "Heavy", selectedFile]) : null;
  const planningContext = useMemo(() => ({ scope: planScope, buffers }), [planScope, buffers]);
  const currentPlanContext = useRef(planningContext);
  currentPlanContext.current = planningContext;
  useEffect(() => {
    if (!queuedPlan.current || queuedPlan.current.context === planningContext) return;
    queuedPlan.current = null;
    setArmedPlan(null);
  }, [planningContext]);

  const assistantText = useMemo(
    () => events.map(updateText).filter(Boolean).join(""),
    [events],
  );
  const filePages = useWorkFilePages(filePageKey, (kind, cursor, query, target) => runFileOperation(kind, undefined, undefined, { ...(target ? { workspace: target.workspace, ...(target.cwd ? { cwd: target.cwd } : {}) } : {}), ...(cursor ? { cursor } : {}), ...(query ? { query } : {}) }));
  const workspaceFiles = filePages.listing?.rows ?? [];
  const listingTarget = filePages.listing?.target;
  const searchMatches = filePages.search?.rows.map(item => item.path) ?? [];
  const matchTarget = filePages.search?.target;
  const companionStatus = companionStatusLabel(companion);
  const online = companionStatus.online;
  const active = job?.status === "queued" || job?.status === "running" || job?.status === "cancel_requested";
  const taskStatus = workTaskStatus(job?.status);
  buffersRef.current = buffers;
  const editorText = buffers[selectedFile]?.draft ?? "";
  const editorDirty = Object.values(buffers).some((buffer) => buffer.draft !== buffer.saved);
  const dirtyTabs = Object.entries(buffers).filter(([, buffer]) => buffer.draft !== buffer.saved).map(([path]) => path);
  const changedFiles = useMemo(
    () => events
      .filter((event) => event.type === "file_write")
      .map((event) => typeof event.payload.path === "string" ? event.payload.path : "unknown path"),
    [events],
  );
  const deniedTerminals = events.filter((event) => event.type === "terminal_request").length;
  const hasWorkspaceSurface = Boolean(job) || panel !== "agent" || workspaceFiles.length > 0;

  async function refreshCompanion() {
    const request = ++companionRequest.current, owner = planOwner.current;
    const current = () => mounted.current && planOwner.current === owner && companionRequest.current === request;
    try {
      const response = await fetch("/api/mind/pc/status", { credentials: "include", cache: "no-store" });
      const data: unknown = await response.json();
      if (current()) setCompanion(parseCompanionStatus(response.ok, data));
    } catch {
      if (current()) setCompanion({ ok: false, error: "Companion status could not be read." });
    }
  }

  const pollSequence = useRef(0);
  const inFlightPoll = useRef<{ jobId: string; sequence: number } | null>(null);
  async function refreshJob(jobId: string) {
    if (inFlightPoll.current?.jobId === jobId && inFlightPoll.current.sequence === pollSequence.current) return;
    const sequence = ++pollSequence.current;
    const flight = { jobId, sequence };
    inFlightPoll.current = flight;
    try {
      const response = await fetch(`/api/mind/build/session?jobId=${encodeURIComponent(jobId)}`, { credentials: "include", cache: "no-store", signal: AbortSignal.timeout(12_000) });
      const data = (await response.json()) as { ok?: boolean; job?: BuildJob; receipt?: BuildStoredReceipt | null; sourceReceipt?: BuildSourceReceipt | null; revisionVerified?: boolean; events?: BuildEvent[]; error?: string };
      if (!mounted.current || sequence !== pollSequence.current) return;
      if (!response.ok || !data.ok || data.job?.id !== jobId) {
        setNotice(data.error || "Build session status could not be read.");
        return;
      }
      setJob(data.job);
      setBuildReceipt(data.receipt ?? null);
      setExecutionReceipt(data.sourceReceipt ? { ...data.sourceReceipt, checked: data.revisionVerified === true } : null);
      setResultSource(pendingSource.current?.runtime === "paired" && pendingSource.current.runId === jobId ? pendingSource.current : undefined);
      setEvents(Array.isArray(data.events) ? data.events : []);
    } catch {
      if (!mounted.current || sequence !== pollSequence.current) return;
      setNotice("Build session status is temporarily unavailable. No completion was assumed.");
    } finally {
      if (inFlightPoll.current === flight) inFlightPoll.current = null;
    }
  }

  async function runFileOperation(operation: "list" | "read" | "write" | "search" | "rename" | "delete", path?: string, content?: string, extra?: { query?: string; cursor?: string; to?: string; confirm?: boolean; workspace?: string; cwd?: string; expectedMissing?: boolean; expectedContent?: string }): Promise<FileResult | null> {
    const paging = operation === "list" || operation === "search";
    const scope = filePageScope.current;
    const scopeBound = paging || operation === "read";
    const current = () => mounted.current && (!scopeBound || filePageScope.current === scope);
    const report = (message: unknown, retryable = true) => {
      const text = typeof message === "string" && message.trim() ? message : "File operation could not be confirmed.";
      if (paging && current()) throw new WorkFilePageError(text, retryable);
      if (!paging && current()) setFileNotice(text);
    };
    setFileRequests((pending) => pending + 1);
    if (!paging) setFileNotice(null);
    try {
      const response = await fetch("/api/mind/build/files", { method: "POST", credentials: "include", ...(paging ? { signal: AbortSignal.timeout(30_000) } : {}), headers: { "content-type": "application/json" }, body: JSON.stringify({ operation, cwd: cwd.trim() || undefined, path, content, expectedOwnerId: props.ownerId, projectId, ...(runtimeChoice ? { workspace: runtimeChoice } : projectId && !cwd.trim() ? { workspace: "hosted" } : {}), ...extra }) });
      const queued = await response.json();
      if (!current()) return null;
      if (response.ok && queued.ok && !queued.jobId) {
        const workspace = response.headers.get("X-Mind-Workspace");
        if (!workspace) { report("The server did not identify the workspace. Reload after updating Mind OS.", false); return null; }
        if (workspace === "hosted" && projectId && props.ownerId !== "dev-user" && response.headers.get("X-Mind-Project") !== projectId) {
          report("The server did not confirm the selected project scope. Do not retry this operation until the file location has been reviewed.", false); return null;
        }
        return { ...(queued.result || queued), workspace };
      }
      if (!response.ok || !queued.ok || !queued.jobId) { report(queued.error || "File operation could not be queued."); return null; }
      for (let attempt = 0; attempt < 90; attempt += 1) {
        const statusResponse = await fetch(`/api/mind/build/files?jobId=${encodeURIComponent(queued.jobId)}`, { credentials: "include", cache: "no-store", ...(paging ? { signal: AbortSignal.timeout(30_000) } : {}) });
        const status = (await statusResponse.json()) as { ok?: boolean; job?: { status: string; output?: string; error?: string }; error?: string };
        if (!current()) return null;
        if (!statusResponse.ok || !status.ok || !status.job) { report(status.error || "File operation status could not be read."); return null; }
        if (["done", "error", "timeout", "cancelled"].includes(status.job.status)) {
          if (status.job.status !== "done") { report(status.job.error || "File operation failed."); return null; }
          try {
            const result = JSON.parse(status.job.output || "");
            if (!queued.workspace || !result || typeof result !== "object") throw new Error();
            return { ...result, workspace: queued.workspace, cwd: result.cwd || extra?.cwd || undefined };
          } catch {
            report("The PC completed the operation but its result is unreadable. Check the file before retrying.");
            return null;
          }
        }
        await new Promise((resolve) => window.setTimeout(resolve, 500));
      }
      report("File operation timed out. No completion was assumed.");
      return null;
    } catch (error) {
      if (paging && current()) throw error instanceof WorkFilePageError ? error : new WorkFilePageError("File operation could not reach Adrian OS.");
      report("File operation could not reach Adrian OS.");
      return null;
    } finally {
      setFileRequests((pending) => pending - 1);
    }
  }

  async function browseWorkspace(openEditor = true) {
    if (await filePages.load("list") && openEditor) { setPanel("editor"); setBand("editor"); }
  }

  async function closeCodingBrowser() {
    if (browserFlight.current || browserReview.current || !mounted.current || planOwner.current !== props.ownerId) return;
    browserFlight.current = true; setBrowserBusy(true);
    const generation = workScope.current.generation;
    const current = () => mounted.current && planOwner.current === props.ownerId && workScope.current.generation === generation;
    try {
      const response = await fetch(`${apiPrefix}/api/mind/build/browser`, { method: "DELETE", credentials: "include", signal: AbortSignal.timeout(30_000) });
      const data: unknown = await response.json();
      if (!current()) return;
      if (!response.ok || !data || typeof data !== "object" || (data as { ok?: unknown }).ok !== true || (data as { closed?: unknown }).closed !== true) throw new Error(typeof (data as { error?: unknown } | null)?.error === "string" ? (data as { error: string }).error : "Close response could not be verified.");
      setBrowserFrame("");
      setBrowserNotice("The server reported the coding browser closed.");
    } catch (error) {
      if (current()) { browserReview.current = true; setBrowserNeedsReview(true); setBrowserNotice(`${error instanceof Error ? error.message : "Close request failed."} The coding browser close outcome is unconfirmed. Check its status before trying another action.`); }
    } finally { browserFlight.current = false; if (current()) setBrowserBusy(false); }
  }

  async function openCodingBrowser() {
    if (browserFlight.current || browserReview.current || browserFrame || !mounted.current || planOwner.current !== props.ownerId || haltedRef.current) return;
    browserFlight.current = true; setBrowserBusy(true);
    const generation = workScope.current.generation;
    const current = () => mounted.current && planOwner.current === props.ownerId && workScope.current.generation === generation;
    setBrowserNotice("Requesting the coding browser on this computer.");
    try {
      const response = await fetch(`${apiPrefix}/api/mind/build/browser`, { method: "POST", credentials: "include", signal: AbortSignal.timeout(30_000) });
      const data = (await response.json()) as { ok?: boolean; frame?: unknown; package?: unknown; error?: unknown };
      if (!current()) return;
      const expectedFrame = "/api/mind/build/browser?view=frame";
      if (!response.ok || !data || data.ok !== true || (data.frame !== expectedFrame && data.frame !== `${apiPrefix}${expectedFrame}`)) throw new Error(typeof data?.error === "string" ? data.error : "Start response could not be verified.");
      setBrowserFrame(`${apiPrefix}${expectedFrame}`);
      setBrowserNotice(`${typeof data.package === "string" && data.package ? data.package : "In-repo coding package"} was reported open on this computer. It is not a public page.`);
    } catch (error) {
      if (current()) { browserReview.current = true; setBrowserNeedsReview(true); setBrowserNotice(`${error instanceof Error ? error.message : "Start request failed."} The coding browser start outcome is unconfirmed. Check its status before trying another action.`); }
    } finally { browserFlight.current = false; if (current()) setBrowserBusy(false); }
  }

  async function checkCodingBrowser() {
    if (browserFlight.current || !mounted.current || planOwner.current !== props.ownerId) return;
    browserFlight.current = true; setBrowserBusy(true);
    const generation = workScope.current.generation;
    const current = () => mounted.current && planOwner.current === props.ownerId && workScope.current.generation === generation;
    try {
      const response = await fetch(`${apiPrefix}/api/mind/build/browser`, { credentials: "include", cache: "no-store", signal: AbortSignal.timeout(12_000) });
      const data: unknown = await response.json();
      if (!current()) return;
      if (!response.ok || !data || typeof data !== "object" || (data as { ok?: unknown }).ok !== true || typeof (data as { running?: unknown }).running !== "boolean") throw new Error("Unconfirmed status");
      const running = (data as { running: boolean }).running;
      setBrowserFrame(running ? `${apiPrefix}/api/mind/build/browser?view=frame` : "");
      setBrowserNotice(running ? "The server reports a running coding browser. Availability may have changed." : "The server reports no running coding browser in its current registry. This does not confirm a process has exited.");
    } catch { if (current()) setBrowserNotice("Coding browser status is unconfirmed. Check the local runtime before another action."); }
    finally { browserFlight.current = false; if (current()) setBrowserBusy(false); }
  }

  function showFile(target: FileTarget, path: string, text: string) {
    const key = bufferKey(target, path);
    setBuffers((prev) => ({ ...prev, [key]: prev[key] ?? { ...target, path, saved: text, draft: text } }));
    setTabs((prev) => prev.includes(key) ? prev : [...prev, key]);
    setSelectedFile(key);
    setPanel("editor");
    setBand("editor");
  }

  async function openFile(path: string, target?: FileTarget) {
    const scope = filePageScope.current;
    const cached = target && bufferKey(target, path);
    if (cached && buffersRef.current[cached]) {
      setSelectedFile(cached);
      setPanel("editor");
      setBand("editor");
      return;
    }
    const result = await runFileOperation("read", path, undefined, target);
    if (!mounted.current || filePageScope.current !== scope) return;
    if (result?.truncated) { setFileNotice("This file exceeds the editable size limit."); return; }
    if (typeof result?.content === "string") showFile({ workspace: result.workspace, cwd: result.cwd }, path, result.content);
  }

  function openRelatedFile(path: string, source: CodeBufferSource) {
    const current = buffersRef.current[selectedFile];
    const related = current ? knownCodeFilesFor(current, { target: listingTarget, files: workspaceFiles }, Object.values(buffersRef.current)) : [];
    const checked = reviewedRelatedNavigation(source, current ? { ...current, text: current.draft } : undefined, path, related);
    if (!checked.ok) { setFileNotice(checked.error); return; }
    void openFile(checked.path, checked.target);
  }

  function closeTab(path: string) {
    const buffer = buffersRef.current[path];
    if (buffer && buffer.draft !== buffer.saved && typeof window !== "undefined" && !window.confirm(`Close ${buffer.path} without a verified save?`)) return;
    setBuffers((prev) => {
      const next = { ...prev };
      delete next[path];
      return next;
    });
    setTabs((prev) => {
      const next = prev.filter((item) => item !== path);
      if (selectedFile === path) setSelectedFile(next.at(-1) || "");
      return next;
    });
  }

  async function createFile() {
    const name = newFileName.trim().replace(/^\/+/, "");
    if (!name || name.includes("..") || name.includes("\\")) {
      setFileNotice("Use a file name inside this workspace.");
      return;
    }
    if (!listingTarget || (listingTarget.workspace !== "hosted" && !listingTarget.cwd)) { setFileNotice("Browse the destination workspace before creating this file."); return; }
    const result = await runFileOperation("write", name, "", { ...listingTarget, expectedMissing: true });
    if (!result?.path) return;
    const createdPath = result.path;
    setNewFileName("");
    showFile({ workspace: result.workspace, cwd: result.cwd }, createdPath, "");
    setPanel("editor");
    setFileNotice(`Created ${createdPath}. Type in the editor, then save.`);
  }

  async function saveFile() {
    if (!selectedFile) { setFileNotice("Select a file before saving."); return; }
    const buffer = buffers[selectedFile];
    if (!buffer) return;
    if (buffer.workspace !== "hosted" && !buffer.cwd) { setFileNotice("Update the companion and reopen the file to identify its workspace root before saving."); return; }
    const result = await runFileOperation("write", buffer.path, buffer.draft, { workspace: buffer.workspace, cwd: buffer.cwd, expectedContent: buffer.saved });
    if (!mounted.current || !result) return;
    if (!matchesBuildSave(buffer, result)) { setFileNotice("The save receipt could not confirm the target and text. Check the saved file before repeating the write. Your draft was kept."); return; }
    rememberVerifiedSave(selectedFile, buffer);
    setLastDiff({ path: buffer.path, before: buffer.saved, after: buffer.draft });
    setFileNotice(`Saved ${buffer.path}. Any typing since Save remains in the draft.`);
  }

  function rememberVerifiedSave(key: string, buffer: EditorBuffer) {
    setBuffers(previous => {
      const current = previous[key];
      const saved = applyBuildSave(current, buffer);
      return saved && saved !== current ? { ...previous, [key]: saved } : previous;
    });
  }

  async function checkFileState() {
    const buffer = buffers[selectedFile];
    if (!buffer) return;
    const result = await runFileOperation("read", buffer.path, undefined, { workspace: buffer.workspace, cwd: buffer.cwd });
    if (!result || result.truncated || typeof result.content !== "string") return;
    const disk = result.content;
    setLastDiff({ path: buffer.path, before: disk, after: buffer.draft });
    if (disk !== buffer.saved && disk !== buffer.draft &&
        !window.confirm("The file changed on disk. Keep your draft and use the current disk version as the baseline for your next save?")) {
      setFileNotice("Your draft was kept. Open Changes to compare it with the disk copy.");
      return;
    }
    setBuffers((prev) => prev[selectedFile] ? { ...prev, [selectedFile]: { ...prev[selectedFile], saved: disk } } : prev);
    setFileNotice(disk === buffer.draft ? "The verified disk copy matches the checked draft." : "Disk copy checked. Your draft is available for review.");
  }

  async function requestTerminalApproval() {
    if (terminalFlight.current || !mounted.current || planOwner.current !== props.ownerId) return;
    if (haltedRef.current) { setFileNotice("Emergency stop is on. No terminal approval was requested."); return; }
    if (terminalNeedsReview) { setFileNotice("The previous terminal outcome is unconfirmed. Review its reference before requesting another approval."); return; }
    if (terminalApproval) { setFileNotice("Review or discard the existing approval before requesting another."); return; }
    if (!terminalCommand.trim()) { setFileNotice("Enter a terminal command before requesting approval."); return; }
    const command = terminalCommand.trim(), owner = props.ownerId, scope = workScope.current.generation;
    const sameOwner = () => mounted.current && planOwner.current === owner;
    const current = () => sameOwner() && workScope.current.generation === scope;
    const gateLease = terminalRecoveryRegistry.begin(ownerKey, projectId, command);
    if (gateLease === null) { setFileNotice("Another terminal request needs review before a new one can be requested."); return; }
    terminalLease.current = gateLease;
    terminalFlight.current = true;
    setTerminalBusy(true);
    try {
      const response = await fetch("/api/mind/build/terminal", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ command }), signal: AbortSignal.timeout(30_000) });
      const data = (await response.json()) as { ok?: boolean; hosted?: boolean; approval?: { id: string; token: string; command: string }; error?: string };
      if (!data || !response.ok || data.ok !== true || typeof data.approval?.id !== "string" || !data.approval.id.trim() || typeof data.approval.token !== "string" || !data.approval.token.trim() || data.approval.command !== command) {
        terminalRecoveryRegistry.review(ownerKey, gateLease, "Approval response could not be verified. Check pending approvals before another request.");
        if (current()) setFileNotice(data?.error || "Terminal approval could not be verified. Check pending approvals before requesting another.");
        return;
      }
      terminalRecoveryRegistry.approval(ownerKey, gateLease, data.approval.id, data.hosted === true);
      if (!current()) { terminalRecoveryRegistry.review(ownerKey, gateLease, "The Work view changed. The reported approval may still be pending."); return; }
      setTerminalApproval({ ...data.approval, gateLease, scopeGeneration: scope, hosted: data.hosted === true });
      setFileNotice("Terminal approval created. Review the exact command before approving.");
    } catch { terminalRecoveryRegistry.review(ownerKey, gateLease, "Approval response was lost or timed out. An approval may still be pending."); if (current()) setFileNotice("Terminal approval response could not be confirmed. Check pending approvals before requesting another."); }
    finally {
      terminalFlight.current = false;
      if (sameOwner()) {
        setTerminalBusy(false);
        if (!current()) setFileNotice("The Work project changed while approval was requested. The response was not shown; an approval may still be pending. Check pending approvals before requesting another.");
      }
    }
  }

  async function approveTerminal() {
    if (!terminalApproval || terminalFlight.current || !mounted.current || planOwner.current !== props.ownerId) return;
    if (haltedRef.current) { setFileNotice("Emergency stop is on. The terminal approval was not submitted."); return; }
    if (terminalNeedsReview) { setFileNotice("The previous terminal outcome is unconfirmed. Review its reference before submitting another approval."); return; }
    if (terminalApproval.scopeGeneration !== workScope.current.generation) { setFileNotice("The Work project changed after this approval was prepared. Discard it locally and check pending approvals before requesting another."); return; }
    const approval = terminalApproval, owner = props.ownerId, scope = workScope.current.generation;
    if (!terminalRecoveryRegistry.execute(ownerKey, approval.gateLease)) { setFileNotice("This approval is no longer available for submission. Review terminal recovery before continuing."); return; }
    const sameOwner = () => mounted.current && planOwner.current === owner;
    const current = () => sameOwner() && workScope.current.generation === scope;
    terminalFlight.current = true;
    setTerminalBusy(true);
    setTerminalApproval(null);
    setTerminalReference({ id: approval.id, command: approval.command, hosted: approval.hosted === true });
    setTerminalOutput("");
    setFileNotice("Approval submitted. Waiting for the terminal result; the outcome is not yet confirmed.");
    try {
      const response = await fetch(approval.hosted ? "/api/mind/build/terminal" : "/api/mind/pc/approve", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalId: approval.id, token: approval.token, command: approval.command, confirm: approval.hosted === true }), signal: AbortSignal.timeout(30_000) });
      const data = (await response.json()) as { ok?: boolean; text?: string; error?: string };
      if (!current()) { terminalRecoveryRegistry.review(ownerKey, approval.gateLease, "The Work view changed after submission. Check runtime history before repeating the command."); return; }
      if (!data || (data.text !== undefined && typeof data.text !== "string") || (data.error !== undefined && typeof data.error !== "string")) { terminalRecoveryRegistry.review(ownerKey, approval.gateLease, "Terminal response could not be verified. Check runtime history before repeating the command."); setTerminalNeedsReview(true); setFileNotice("Terminal response could not be verified. Check terminal or runtime history before issuing the command again; the outcome may be unconfirmed."); return; }
      const text = data.text || data.error || "No terminal output returned.";
      setTerminalOutput(text);
      if (!response.ok || data.ok !== true) { terminalRecoveryRegistry.review(ownerKey, approval.gateLease, "The terminal outcome was not confirmed. Check runtime history before repeating the command."); setTerminalNeedsReview(true); setFileNotice(`${data.error || data.text || "Terminal response could not be verified."} Check terminal or runtime history before issuing the command again; the outcome may be unconfirmed.`); return; }
      terminalRecoveryRegistry.finish(ownerKey, approval.gateLease);
      setTerminalHistory((prev) => [{ command: approval.command, text, ok: true }, ...prev].slice(0, 8));
      setFileNotice("The approved terminal command reported completion.");
    } catch { terminalRecoveryRegistry.review(ownerKey, approval.gateLease, "Terminal response was lost or timed out. Check runtime history before repeating the command."); if (current()) { setTerminalNeedsReview(true); setFileNotice("Terminal outcome is unconfirmed. Check terminal or runtime history before issuing the command again."); } }
    finally {
      terminalFlight.current = false;
      if (sameOwner()) {
        setTerminalBusy(false);
        if (!current()) { setTerminalNeedsReview(true); setFileNotice("The Work project changed after the terminal command was submitted. Its outcome is unconfirmed here; check the saved reference and runtime history before issuing it again."); }
      }
    }
  }

  async function readGit(init = false) {
    if (gitFlight.current || !mounted.current || planOwner.current !== props.ownerId) return;
    if (init && haltedRef.current) { setFileNotice("Emergency stop is on. Git initialization was not requested."); return; }
    const lease = init ? gitRecoveryRegistry.begin(ownerKey, projectId, "git-init") : null;
    if (init && lease === null) { setFileNotice("A previous Git mutation is pending or unconfirmed. Review it before another mutation."); return; }
    const owner = props.ownerId, scope = workScope.current.generation;
    const sameOwner = () => mounted.current && planOwner.current === owner;
    const current = () => sameOwner() && workScope.current.generation === scope;
    gitFlight.current = true;
    setFileRequests((pending) => pending + 1);
    setGitReport(null);
    setFileNotice(null);
    try {
      const response = await fetch("/api/mind/build/files", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: init ? "git-init" : "git", confirm: init }), signal: AbortSignal.timeout(30_000) });
      const data = (await response.json()) as GitReport & { ok?: boolean };
      if (!current()) { if (lease !== null) gitRecoveryRegistry.review(ownerKey, lease, "The Work view changed while Git initialization was pending. Check Git history before repeating it."); return; }
      if (!response.ok || data.ok !== true) { if (init && lease !== null) gitRecoveryRegistry.review(ownerKey, lease, "Git initialization was not confirmed. Check the workspace before repeating it."); setGitReport(null); setFileNotice(`${data.error || "Git response could not be verified."} ${init ? "Initialization outcome is unconfirmed; read Git before retrying." : "Git status was not confirmed."}`); return; }
      if (lease !== null) gitRecoveryRegistry.finish(ownerKey, lease);
      setGitReport({ generation: scope, report: data });
      setFileNotice(data.notice || "Git read finished. Nothing was pushed.");
    } catch {
      if (lease !== null) gitRecoveryRegistry.review(ownerKey, lease, "Git initialization response was lost or timed out. Check the workspace before repeating it.");
      if (current()) { if (init && lease !== null) gitRecoveryRegistry.review(ownerKey, lease, "Git initialization was not confirmed. Check the workspace before repeating it."); setGitReport(null); setFileNotice(init ? "Git initialization outcome is unconfirmed. Read Git before retrying." : "Git status could not be read. No status was confirmed."); }
    } finally {
      gitFlight.current = false;
      if (sameOwner()) {
        setFileRequests((pending) => pending - 1);
        if (!current()) { setFileNotice(init ? "The Work project changed during Git initialization. Its outcome is unconfirmed; read Git before retrying." : "The Work project changed during the Git read. No status was shown."); }
      }
    }
  }

  async function commitGit(message: string) {
    if (gitFlight.current || !mounted.current || planOwner.current !== props.ownerId) return;
    if (haltedRef.current) { setFileNotice("Emergency stop is on. No Git commit was requested."); return; }
    const lease = gitRecoveryRegistry.begin(ownerKey, projectId, "git-commit");
    if (lease === null) { setFileNotice("A previous Git mutation is pending or unconfirmed. Review it before another mutation."); return; }
    const owner = props.ownerId, scope = workScope.current.generation;
    const sameOwner = () => mounted.current && planOwner.current === owner;
    const current = () => sameOwner() && workScope.current.generation === scope;
    gitFlight.current = true;
    setFileRequests((pending) => pending + 1);
    setGitReport(null);
    setFileNotice(null);
    try {
      const response = await fetch("/api/mind/build/files", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "git-commit", confirm: true, content: message }), signal: AbortSignal.timeout(30_000) });
      const data = (await response.json()) as GitReport & { ok?: boolean };
      if (!current()) { gitRecoveryRegistry.review(ownerKey, lease, "The Work view changed during the mutation. Check Git history before repeating it."); return; }
      if (!response.ok || data.ok !== true) { gitRecoveryRegistry.review(ownerKey, lease, "The Git mutation was not confirmed. Check workspace history before repeating it."); setGitReport(null); setFileNotice(`${data.error || "Local commit response could not be verified."} Check Git history before retrying; the outcome may be unconfirmed.`); return; }
      gitRecoveryRegistry.finish(ownerKey, lease);
      setGitReport({ generation: scope, report: data });
      setFileNotice(data.notice || "Local commit reported success. Read Git to review it.");
    } catch {
      gitRecoveryRegistry.review(ownerKey, lease, "The Git mutation response was lost or timed out. Check workspace history before repeating it.");
      if (current()) { setGitReport(null); setFileNotice("Local commit outcome is unconfirmed. Read Git history before retrying."); }
    } finally {
      gitFlight.current = false;
      if (sameOwner()) {
        setFileRequests((pending) => pending - 1);
        if (!current()) { setFileNotice("The Work project changed during the Git commit. Its outcome is unconfirmed; read Git history before retrying."); }
      }
    }
  }

  async function branchGit(name: string) {
    if (gitFlight.current || !mounted.current || planOwner.current !== props.ownerId) return;
    if (haltedRef.current) { setFileNotice("Emergency stop is on. No Git branch change was requested."); return; }
    const lease = gitRecoveryRegistry.begin(ownerKey, projectId, "git-branch");
    if (lease === null) { setFileNotice("A previous Git mutation is pending or unconfirmed. Review it before another mutation."); return; }
    const owner = props.ownerId, scope = workScope.current.generation;
    const sameOwner = () => mounted.current && planOwner.current === owner;
    const current = () => sameOwner() && workScope.current.generation === scope;
    gitFlight.current = true;
    setFileRequests((pending) => pending + 1);
    setGitReport(null);
    setFileNotice(null);
    try {
      const response = await fetch("/api/mind/build/files", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "git-branch", confirm: true, to: name }), signal: AbortSignal.timeout(30_000) });
      const data = (await response.json()) as GitReport & { ok?: boolean };
      if (!current()) { gitRecoveryRegistry.review(ownerKey, lease, "The Work view changed during the mutation. Check Git history before repeating it."); return; }
      if (!response.ok || data.ok !== true) { gitRecoveryRegistry.review(ownerKey, lease, "The Git mutation was not confirmed. Check workspace history before repeating it."); setGitReport(null); setFileNotice(`${data.error || "Local branch response could not be verified."} Read Git before retrying; the outcome may be unconfirmed.`); return; }
      gitRecoveryRegistry.finish(ownerKey, lease);
      setGitReport({ generation: scope, report: data });
      setFileNotice(data.notice || "Local branch change reported success. Read Git to review it.");
    } catch {
      gitRecoveryRegistry.review(ownerKey, lease, "The Git mutation response was lost or timed out. Check workspace history before repeating it.");
      if (current()) { setGitReport(null); setFileNotice("Local branch outcome is unconfirmed. Read Git before retrying."); }
    } finally {
      gitFlight.current = false;
      if (sameOwner()) {
        setFileRequests((pending) => pending - 1);
        if (!current()) { setFileNotice("The Work project changed during the Git branch request. Its outcome is unconfirmed; read Git before retrying."); }
      }
    }
  }

  useEffect(() => {
    void refreshCompanion();
    const timer = window.setInterval(() => void refreshCompanion(), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const owner = props.ownerId;
    if (!owner) { setDraftHydrated(true); return; }
    try {
      const restored = parseBuildDraft(sessionStorage.getItem(draftKey), owner, projectId);
      if (restored) {
        setBuffers(restored.buffers); setTabs(restored.tabs); setSelectedFile(restored.selectedFile); setPrompt(restored.prompt); setCwd(restored.cwd ?? ""); setPlanningTier(restored.planningTier ?? null); setSourceChatId(restored.sourceChatId);
        if (restored.reply) {
          setSavedPlan(restored.reply);
          setPlan(restored.reply.text);
          setPlanModel(restored.reply.model);
        }
        setBranch(restored.branch ?? "");
        setMode(restored.mode ?? "default");
        setWorkMedia(restored.media);
        if (Object.values(restored.buffers).some(buffer => buffer.saved !== buffer.draft)) setFileNotice("Recovered unsaved drafts for this Work project. Saving will check that each original file is unchanged.");
      }
      const text = projectId === null ? sessionStorage.getItem(`adrian-build-draft.${owner}`) : null;
      if (text) setIncomingTask({ text, threadId: sessionStorage.getItem(`adrian-build-task-source.${owner}`), mode: sessionStorage.getItem(`adrian-build-mode.${owner}`) });
      else {
        const chat = parseChatBuildHandoff(sessionStorage.getItem(buildHandoffKey(owner)), owner);
        if (chat && chat.projectId === projectId) setIncomingTask({ text: chat.text, threadId: null, mode: null, chat });
      }
    } catch { setFileNotice("Editor draft recovery could not be read. Existing files have not been changed."); }
    setDraftHydrated(true);
  }, [props.ownerId, projectId, draftKey]);

  useEffect(() => {
    if (!draftHydrated || !props.ownerId) return;
    try {
      sessionStorage.setItem(draftKey, serializeBuildDraft({ owner: props.ownerId, projectId, buffers, tabs, selectedFile, prompt, cwd, branch, mode, sourceChatId, media: workMedia, reply: savedPlan, planningTier: planningTier ?? undefined }));
    } catch (error) { setFileNotice(error instanceof Error ? error.message : "Draft recovery could not be saved. Save or copy your changes before leaving Build."); }
  }, [buffers, tabs, selectedFile, prompt, cwd, branch, mode, planningTier, props.ownerId, projectId, draftKey, draftHydrated, sourceChatId, workMedia, savedPlan]);

  useEffect(() => {
    if (draftHydrated) void browseWorkspace(false);
  }, [draftHydrated]);

  useEffect(() => {
    if (props.ownerId) {
      try {
        const saved = parseBuildResult(localStorage.getItem(resultKey), props.ownerId, projectId);
        if (saved) { setJob(saved.job); setBuildReceipt(saved.receipt); setResultSource(saved.source); }
      } catch (error) { setNotice(error instanceof Error ? error.message : "The previous Build receipt could not be recovered. Check your saved conversation before repeating the task."); }
    }
    void checkCodingBrowser();
    try {
      const live = sessionStorage.getItem(liveKey);
      if (live) setSessionId(live);
    } catch { /* The live runtime ID is optional for browser recovery. */ }
  }, []);

  function acceptIncomingTask(append: boolean) {
    if (!incomingTask || !props.ownerId) return;
    const owner = props.ownerId;
    const nextPrompt = append && prompt.trim() ? `${prompt}\n\n${incomingTask.text}` : incomingTask.text;
    if (nextPrompt.length > MAX_BUILD_TASK_CHARACTERS) {
      setNotice("Shorten the current task before adding the handoff. Build accepts up to 8,000 characters.");
      return;
    }
    const source = incomingTask.chat?.chatId;
    const existing = append ? workMedia : undefined;
    if (existing && source !== sourceChatId) { setNotice("Remove the current task’s carried images and originals before combining work from another conversation."); return; }
    const added = incomingTask.chat?.media;
    const images = [...new Map([...(existing?.images ?? []), ...(added?.images ?? [])].map(image => [workImageKey(image), image])).values()];
    if (images.length > MAX_IMAGES_PER_TURN) { setNotice("Remove an image from the current task before adding more than four planning images."); return; }
    const originals = [...new Map([...(existing?.originals ?? []), ...(added?.originals ?? [])].map(file => [file.fileId, file])).values()];
    const media = normalizeWorkMedia({ images, originals });
    const nextMode = incomingTask.mode === "auto" || incomingTask.mode === "plan" || incomingTask.mode === "default" ? incomingTask.mode : mode;
    try {
      const encoded = serializeBuildDraft({ owner, projectId, buffers: buffersRef.current, tabs, selectedFile, prompt: nextPrompt, cwd, branch, mode: nextMode, sourceChatId: source, media, reply: savedPlan, planningTier: planningTier ?? undefined });
      sessionStorage.setItem(draftKey, encoded);
      if (sessionStorage.getItem(draftKey) !== encoded) throw new Error("Build draft did not read back.");
      if (incomingTask.threadId) sessionStorage.setItem(`adrian-human-return.${owner}`, incomingTask.threadId);
      else sessionStorage.removeItem(`adrian-human-return.${owner}`);
      removeIncomingTask(owner);
    } catch { setNotice("The handoff could not be saved. Your Build draft was kept."); return; }
    setPrompt(nextPrompt);
    setSourceChatId(source);
    setWorkMedia(media);
    setMode(nextMode);
    setIncomingTask(null);
    setNotice(incomingTask.threadId ? "Task added from Intelligence. Review it before running. Its result returns to the source thread." : "Task added from Chat. Review it before running.");
    taskField.current?.focus();
  }

  function removeIncomingTask(owner: string) {
    if (incomingTask?.chat) sessionStorage.removeItem(buildHandoffKey(owner));
    else {
      sessionStorage.removeItem(`adrian-build-draft.${owner}`);
      sessionStorage.removeItem(`adrian-build-task-source.${owner}`);
      sessionStorage.removeItem(`adrian-build-mode.${owner}`);
    }
  }

  function dismissIncomingTask() {
    if (!props.ownerId) return;
    try {
      removeIncomingTask(props.ownerId);
      setIncomingTask(null);
    } catch { setNotice("Your browser could not dismiss the pending handoff."); }
  }

  function returnResultToChat() {
    const owner = props.ownerId;
    if (!owner || !job || !resultSource || !props.onReturnResult || !canReturnBuildResult(job, resultSource)) return;
    const result = { owner, projectId, job, receipt: buildReceipt, source: resultSource };
    try {
      const key = workRunStorageKey(owner, projectId, resultSource.runId);
      const raw = serializeBuildResult(result);
      localStorage.setItem(key, raw);
      if (localStorage.getItem(key) !== raw) throw new Error();
    } catch {
      setNotice("The run receipt could not be saved for its Chat link. Download the full receipt before leaving Work.");
      setBand("message");
      return;
    }
    const issue = props.onReturnResult(result);
    if (issue) { setNotice(issue); setBand("message"); }
  }

  useEffect(() => {
    if (!editorDirty) return;
    const onLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [editorDirty]);

  useEffect(() => {
    try {
      pendingSource.current = readBuildReturnSource(JSON.parse(localStorage.getItem(pendingSourceKey) ?? "null"));
      const savedJobId = localStorage.getItem(lastJobKey);
      if (savedJobId) void refreshJob(savedJobId);
    } catch { /* A new job can still run without browser storage. */ }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [capabilitiesResponse, projectsResponse, providersResponse] = await Promise.all([
          fetch("/api/mind/build/capabilities", { credentials: "include" }),
          fetch("/api/mind/build/projects", { credentials: "include" }),
          fetch("/api/mind/build/providers", { credentials: "include" }),
        ]);
        const capabilitiesData = await capabilitiesResponse.json().catch(() => null);
        const projectsData = await projectsResponse.json().catch(() => null);
        const providersData = await providersResponse.json().catch(() => null);
        if (cancelled) return;
        if (capabilitiesData?.capabilities) setCapabilities(capabilitiesData.capabilities);
        const error = publicBuildReadError(projectsData) || publicBuildReadError(providersData);
        setStorageError(error);
        if (error) {
          setProjects([]);
          setSessions([]);
          setProviders([]);
          setNotice((current) => current ?? error);
          return;
        }
        setProjects(projectsData?.projects || []);
        setSessions(projectsData?.sessions || []);
        setProviders(providersData?.providers || []);
      } catch {
        if (!cancelled) {
          const error = "Build storage could not be read. Nothing was listed.";
          setStorageError(error);
          setNotice((current) => current ?? error);
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!props.ownerId || !job) return;
    try { localStorage.setItem(resultKey, serializeBuildResult({ owner: props.ownerId, projectId, job, receipt: buildReceipt, source: resultSource })); }
    catch (error) { setNotice(error instanceof Error ? error.message : "This browser could not preserve the Build receipt. Copy or download the result before leaving Build."); }
  }, [job, buildReceipt, resultSource, props.ownerId, projectId, resultKey]);

  useEffect(() => {
    if (!job?.id || !active) return;
    const timer = window.setInterval(() => void refreshJob(job.id), 1_500);
    return () => window.clearInterval(timer);
  }, [active, job?.id]);

  const submittingBuild = useRef(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (editorDirty) { setExecutionChoice(true); return; }
    await runBuild("saved");
  }

  function queueTask() {
    if (!props.ownerId || !draftHydrated || haltedRef.current) return;
    if (sourceChatId || /^\//.test(prompt.trim())) {
      setNotice("Review source handoffs and slash commands in the task composer before submitting.");
      return;
    }
    const attachments = { file: props.composer?.staged ?? undefined, images: props.composer?.images ?? [] };
    const hasAttachments = hasCueAttachments(attachments);
    const result = cueMessage(readCue(queuedTasks), { id: crypto.randomUUID(), text: prompt, paused: true, ...(hasAttachments ? { attachments } : {}) });
    if (result.error) { setNotice(result.error); return; }
    if (!setQueuedTasks(result.queue)) {
      setNotice("Browser storage is full or unavailable. Your task and attachments are still in the composer.");
      return;
    }
    setPrompt("");
    if (hasAttachments) props.composer?.replaceAttachments();
    setNotice(null);
  }

  function revokePlanApproval(id?: string) {
    if (!queuedPlan.current || (id && id !== queuedPlan.current.itemId)) return;
    queuedPlan.current = null;
    setArmedPlan(null);
  }

  function renderPlanApproval(item: CuedMessage) {
    const receiptStatus = planReceiptNotice?.id === item.id
      ? <p className="queue-description" role="status">{planReceiptNotice.message}</p> : null;
    if (item.claimed && item.planningOperation) return <div>
      <button className="queue-action" type="button" disabled={planning} onClick={() => void reviewPlanningReceipt(item)}>Check planning receipt</button>
      {receiptStatus}
    </div>;
    const previous = activePlan.current;
    if (!previous || previous.context !== currentPlanContext.current || !canQueuePlan(item)) return receiptStatus;
    if (armedPlan === item.id) return <button className="queue-action" type="button" onClick={() => revokePlanApproval(item.id)}>Cancel approved follow-up</button>;
    if (armedPlan) return null;
    return <details>
      <summary className="queue-action">Review automatic plan</summary>
      <p className="queue-description">Send this exact text to Grok after the current plan succeeds in this open tab. This is one model request using the selected planning tier and may incur a charge.</p>
      <button className="queue-action" type="button" onClick={() => {
        if (activePlan.current !== previous || previous.context !== currentPlanContext.current || queuedPlan.current) return;
        queuedPlan.current = { predecessor: previous.id, scope: previous.scope, itemId: item.id, text: item.text, context: previous.context, instruction: loadModeInstructions(preferenceStorage).build };
        setArmedPlan(item.id);
      }}>Approve one follow-up plan</button>
    </details>;
  }

  async function reviewPlanningReceipt(item: CuedMessage) {
    const owner = props.ownerId;
    const operation = item.planningOperation;
    if (!owner || !operation || planFlight.current || checkingPlan.current) return;
    checkingPlan.current = true;
    setPlanReceiptNotice({ id: item.id, message: "Checking the recorded request." });
    try {
      const bearer = getBearerToken();
      const receipt = await checkTurnReceipt("/api/mind/turn", operation, bearer ? { authorization: `Bearer ${bearer}` } : {});
      if (!mounted.current || planOwner.current !== owner) return;
      if (receipt.ownerId !== owner) throw new Error("The account changed.");
      let message = receipt.state === "responded" ? "The earlier request reached the app. No new request was sent." : "The earlier outcome is still unconfirmed. No new request was sent.";
      if (receipt.state === "not_dispatched") {
        const restored = setQueuedTasks(current => readCue(current).map(row => row.id === item.id && row.planningOperation === operation
          ? { ...row, claimed: false, planningOperation: undefined } : row));
        message = restored ? "The earlier request was not dispatched. The draft is held for review." : "The earlier request was not dispatched. The queue could not save the release.";
      }
      setPlanReceiptNotice({ id: item.id, message });
    } catch {
      if (mounted.current && planOwner.current === owner) setPlanReceiptNotice({ id: item.id, message: "The receipt could not be checked. No new request was sent." });
    } finally {
      checkingPlan.current = false;
    }
  }

  const canRestoreTask = !prompt.length && !sourceChatId && !props.composer?.staged && !props.composer?.images.length;
  function receiveDeviceTask(row: CuedMessage) {
    let accepted = false;
    const saved = setQueuedTasks(previous => {
      const next = receiveTransferredCue(previous, row);
      accepted = next !== null;
      return next ?? previous;
    });
    return saved && accepted;
  }
  const taskQueue = <ComposerQueue scopeToken={JSON.stringify([props.ownerId, projectId])} title="Work and Build queue" items={armedPlan ? queuedTaskRows.map(row => row.id === armedPlan ? { ...row, paused: false } : row) : queuedTaskRows}
    renderFollowUp={renderPlanApproval}
    deviceTransfer={props.ownerId && props.deviceQueueEnabled && draftHydrated ? { owner: props.ownerId, scope: { kind: "work", id: projectId }, receive: receiveDeviceTask } : undefined}
    description="Tasks wait in this project. Move one to the composer to review its branch, workspace and action before submitting."
    canQueue={Boolean(props.ownerId && draftHydrated && !props.halted && (prompt.trim() || props.composer?.staged || props.composer?.images.length))}
    canRestore={canRestoreTask && draftHydrated && Boolean(props.ownerId)}
    onQueue={queueTask}
    onRemove={expected => { let matched = false; const saved = setQueuedTasks(previous => { const rows = readCue(previous); if (!queueRemovalMatches(expected, rows.find(row => row.id === expected.id))) return previous; matched = true; revokePlanApproval(expected.id); return dropCued(rows, expected.id); }); return matched && saved; }}
    onMove={(id, offset) => setQueuedTasks(previous => moveCued(readCue(previous), id, offset))}
    onEditStart={revokePlanApproval}
    onEdit={(id, text) => setQueuedTasks(previous => readCue(previous).map(row => row.id === id ? { ...row, text: text.trim() } : row))}
    onRestore={id => {
      const row = readCue(queuedTasks).find(item => item.id === id && !item.claimed);
      if (!row || !canRestoreTask || (!row.text.trim() && !hasCueAttachments(row.attachments))) return false;
      if (hasCueAttachments(row.attachments) && !props.composer) return false;
      revokePlanApproval(id);
      if (!setQueuedTasks(previous => dropCued(readCue(previous), id))) return false;
      setPrompt(row.text);
      props.composer?.replaceAttachments(row.attachments);
      if (row.attachmentsUnavailable) setNotice("Some saved attachments are unavailable. Review the recovered text and attach the files again before submitting.");
      setBand("message");
      requestAnimationFrame(() => taskField.current?.focus());
      return true;
    }} />;

  function withTaskFile(words: string) {
    const file = props.composer?.staged;
    return file ? [words.trim(), `Attached file ${file.name}:\n${file.text}`].join("\n\n") : words.trim();
  }

  async function runBuild(policy: "saved" | "save") {
    if (submittingBuild.current || active) return;
    setExecutionChoice(false);
    const receipt = await props.operatorCommand?.(prompt);
    if (!mounted.current || planOwner.current !== props.ownerId) return;
    if (typeof receipt === "string") { setNotice(receipt); return; }
    if (sessionCloseFlight.current || sessionCloseReview.current) { setNotice("A coding session close is pending or unconfirmed. Open Editor → Task, check the session reference and acknowledge its uncertain outcome before continuing. No Build task was started."); return; }
    if (haltedRef.current) { setNotice("Emergency stop is on. No Build task was started."); return; }
    if (props.freeOnly) { setNotice("Free-only is selected. Build has no verified free coding model for this action."); return; }
    if (props.composer?.images.length || workMedia?.images.length) { setNotice("Use Plan with Grok to review these images, then remove them before running the text-only coding task."); return; }
    const text = withTaskFile(prompt);
    if (!text) {
      setNotice("Describe the coding task before submitting.");
      return;
    }
    if (submittingBuild.current || active) return;
    submittingBuild.current = true;
    const selectedBuffer = buffersRef.current[selectedFile];
    if (!selectedBuffer && !runtimeChoice && companion.ok !== true) {
      submittingBuild.current = false;
      setNotice("Runtime status could not be confirmed. Refresh status or explicitly select the intended runtime before running this task.");
      return;
    }
    if (!selectedBuffer && !runtimeChoice && (companion.onlineAgentIds?.length ?? 0) > 1) {
      submittingBuild.current = false;
      setNotice("Open a file on the intended computer before running this task.");
      return;
    }
    if (!selectedBuffer && runtimeChoice && runtimeChoice !== "hosted" && runtimeChoice !== companion.hostedBuild?.id && !companion.onlineAgentIds?.includes(runtimeChoice)) {
      submittingBuild.current = false;
      setNotice("The selected runtime is no longer confirmed in the latest status. Refresh status or choose the intended runtime before running this task.");
      return;
    }
    const workspace = selectedBuffer?.workspace ?? (runtimeChoice || companion.onlineAgentIds?.[0] || "hosted");
    const managed = workspace === companion.hostedBuild?.id;
    if (managed && (!projectId || !companion.hostedBuild?.ready)) { submittingBuild.current = false; setNotice("The isolated hosted worker is unavailable or no active named project is selected. Nothing was queued."); return; }
    const agentId = workspace === "hosted" ? undefined : workspace;
    const targetCwd = managed ? "project:" + projectId : selectedBuffer?.cwd ?? cwd.trim();
    const artifactInput = artifactName.trim();
    if (artifactInput && (!agentId || !targetCwd || !buildArtifactName(artifactInput))) {
      submittingBuild.current = false;
      setNotice("Choose a paired checkout and enter a supported output filename such as report.pdf.");
      return;
    }
    const expectedBranch = branch.trim();
    if (expectedBranch && (!buildBranchName(expectedBranch) || policy === "save")) {
      submittingBuild.current = false;
      setNotice(!buildBranchName(expectedBranch) ? "Enter a valid target branch before running." : "Save reviewed files separately before running with a named branch.");
      return;
    }
    if (agentId && !managed && !expectedBranch && !companion.onlineAgentIds?.includes(agentId)) {
      submittingBuild.current = false;
      setNotice("The original computer's online status could not be confirmed. Check its connection before running this task.");
      return;
    }
    const runId = crypto.randomUUID().replaceAll("-", "");
    const jobKey = agentId ? runId : undefined;
    const runSource: BuildReturnSource | undefined = sourceChatId ? { chatId: sourceChatId, runId, runtime: agentId ? "paired" : "hosted" } : undefined;
    ++pollSequence.current;
    setLoading(true);
    setNotice(null);
    setEvents([]);
    try {
      const target = { workspace, cwd: targetCwd };
      const relevant = Object.entries(buffersRef.current).filter(([, buffer]) => buffer.workspace === target.workspace && (buffer.cwd || "") === target.cwd);
      const savedPaths: string[] = [];
      const partialSaves = () => savedPaths.length ? ` Verified saves: ${savedPaths.join(", ")}.` : "";
      if (policy === "save") {
        const unrelated = Object.values(buffersRef.current).some((buffer) => buffer.draft !== buffer.saved && (buffer.workspace !== target.workspace || (buffer.cwd || "") !== target.cwd));
        if (unrelated) { setNotice("Unsaved files belong to another workspace. Save them there, or choose Run saved version. No task started."); return; }
        for (const [key, buffer] of relevant) {
          if (buffer.draft === buffer.saved) continue;
          if (!mounted.current || haltedRef.current || planOwner.current !== props.ownerId || buffersRef.current[key]?.draft !== buffer.draft || buffersRef.current[key]?.saved !== buffer.saved) { setNotice(`The reviewed buffer or owner changed. No task started.${partialSaves()}`); return; }
          const result = await runFileOperation("write", buffer.path, buffer.draft, { workspace: buffer.workspace, cwd: buffer.cwd, expectedContent: buffer.saved });
          if (!matchesBuildSave(buffer, result)) { setNotice(`A file save could not be verified. No Build task started. Your drafts were kept.${partialSaves()}`); return; }
          savedPaths.push(buffer.path);
          rememberVerifiedSave(key, buffer);
        }
      }
      const files: { path: string; sha256: string }[] = [];
      for (const [, buffer] of relevant) {
        const content = policy === "save" ? buffer.draft : buffer.saved;
        const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
        files.push({ path: buffer.path, sha256: Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("") });
      }
      if (agentId && expectedBranch && (!files.length || !targetCwd)) { setNotice("Open a saved file in the chosen checkout before queuing a branch-checked Build job."); return; }
      if (!mounted.current || haltedRef.current || planOwner.current !== props.ownerId || relevant.some(([key, buffer]) => !buffersRef.current[key] || (policy === "save" && buffersRef.current[key].draft !== buffer.draft))) { setNotice(`Build stopped before submission.${partialSaves()}`); return; }
      const receipt = { ...target, files, policy };
      setExecutionReceipt(receipt);
      if (jobKey) {
        pendingSource.current = runSource;
        try {
          if (runSource) localStorage.setItem(pendingSourceKey, JSON.stringify(runSource));
          else localStorage.removeItem(pendingSourceKey);
          localStorage.setItem(lastJobKey, jobKey);
        } catch { /* Recovery remains available on this screen. */ }
      }
      const response = await fetch("/api/mind/build/session", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: text, modeInstruction: loadModeInstructions(preferenceStorage).build || undefined, skillApplications: collectAccountSkillApplications(preferenceStorage, text, props.enabledSkills, "build"), sourceReceipt: receipt, agentId: workspace, jobKey, operationId: runId, expectedOwnerId: props.ownerId, projectId, sourceChatId: runSource?.runtime === "paired" ? runSource.chatId : undefined, expectedBranch: expectedBranch || undefined, artifactName: artifactInput || undefined, cwd: targetCwd || undefined, mode, resumeSessionId: expectedBranch || managed ? undefined : sessionId || undefined }),
      });
      const data = (await response.json()) as BuildStoredReceipt & { ok?: boolean; jobId?: string; receipt?: BuildStoredReceipt | null; executed?: boolean; error?: string; output?: string; package?: string; sessionId?: string; mode?: string; resumed?: boolean; forkedSessionId?: string; processAlive?: boolean; reused?: boolean };
      if (!mounted.current) return;
      if (!response.ok || !data.ok || !data.jobId) {
        if (data.executed || data.toolReceipts?.length || data.filesChanged?.length) {
          const completed = directBuildTurnCompleted(response.ok, data);
          let sessionWarning = "";
          setBuildReceipt(data);
          if (data.sessionId) {
            setSessionId(data.sessionId);
            try { sessionStorage.setItem(liveKey, data.sessionId); }
            catch { sessionWarning = "The session ID could not be saved for restart recovery. Download the receipt. "; }
          }
          const change = data.filesChanged?.[0];
          if (change) setLastDiff(change);
          const alive = data.processAlive === true;
          const reused = data.reused === true;
          setNotice(`${completed ? "Coding request completed; implementation verification is still pending." : `Coding request outcome is unconfirmed${data.error ? `: ${data.error}` : "."} Recorded changes were preserved for review. Check session history before retrying.`} ${sessionWarning}${data.outputComplete === false ? "Output exceeded the supported limit; review the incomplete receipt. " : ""}${data.mode || mode} mode ${reused ? "used the same running process" : data.resumed ? "resumed the last session" : "was requested"}. ${alive ? "The process is still running for this session." : ""} ${change ? `Recorded change: ${change.path}.` : "No file change was reported."}`);
          const result = buildResultHandoff(data.filesChanged || [], data.output || "", data.operationId, { completed: completed ? true : undefined, error: data.error, outputComplete: data.outputComplete });
          if (projectId === null && !runSource && sessionStorage.getItem(`adrian-human-return.${ownerKey}`)) props.onResult?.(result);
          setJob({ id: "local", status: completed ? "done" : "unconfirmed", output: [data.package, data.mode ? `mode ${data.mode}` : "", data.resumed ? "resumed" : "", data.forkedSessionId ? `fork ${data.forkedSessionId}` : "", data.output].filter(Boolean).join("\n") || "No textual output returned.", error: data.error || "", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
          setResultSource(runSource);
          setPanel("agent");
          setBand("editor");
          try { localStorage.removeItem(lastJobKey); } catch { /* The hosted receipt is visible in Work. */ }
          return;
        }
        setNotice([data.error, "The task outcome could not be confirmed. Check session history before retrying."].filter(Boolean).join(" "));
        return;
      }
      ++pollSequence.current;
      if (data.jobId !== jobKey) { setNotice("The accepted Build job did not match the submitted run. Check session history before retrying."); return; }
      if (artifactInput) setArtifactName((current) => current.trim() === artifactInput ? "" : current);
      setJob({ id: data.jobId, status: "queued", output: "", error: "", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      setBuildReceipt(data.receipt ?? null);
      setResultSource(runSource);
      setPanel("agent");
      setBand("editor");
      setNotice(managed ? "Task queued for the isolated hosted worker. No personal PC is required; completion awaits its verified result." : expectedBranch ? "Task queued. The updated paired runner will check the branch and reviewed files before the coding prompt." : "Task queued on the paired computer.");
    } catch {
      setNotice("Build could not verify the outcome. Check the session history before submitting again.");
      if (jobKey) await refreshJob(jobKey);
    } finally {
      submittingBuild.current = false;
      setLoading(false);
    }
  }

  async function planWithGrok(words = prompt, images: unknown[] = props.composer?.images ?? [], github = /^\/github(?:\s|$)/i.test(words), queued?: { context: typeof planningContext; instruction: string; onDispatch: (id: string) => boolean }) {
    if (planFlight.current || props.halted) return;
    const receipt = !queued && await props.operatorCommand?.(words);
    if (!mounted.current || planOwner.current !== props.ownerId) return;
    if (typeof receipt === "string") { setNotice(receipt); return receipt; }
    if (haltedRef.current) { setNotice("Emergency stop is on. No planning request was started."); return; }
    const owner = props.ownerId;
    if (props.freeOnly && !github) { setNotice("Free-only is selected. Build has no verified free coding model for this action."); return; }
    const text = github || queued ? words.trim() : withTaskFile(words);
    if (!text) {
      setNotice("Describe the task before asking Grok for a plan.");
      return;
    }
    planFlight.current = true;
    const context = currentPlanContext.current;
    const previous = !queued && !github && context.scope ? { id: crypto.randomUUID(), scope: context.scope, context } : null;
    activePlan.current = previous;
    let succeeded = false;
    let leftForeground = false;
    const revokeWhenHidden = () => {
      if (!document.hidden) return;
      leftForeground = true;
      revokePlanApproval();
    };
    if (previous || queued) document.addEventListener("visibilitychange", revokeWhenHidden);
    setPlanning(true);
    setNotice(github ? "Contacting GitHub…" : "Asking Grok for a plan.");
    const controller = new AbortController();
    planningController.current = controller;
    const { signal, cleanup } = boundAbortSignal(controller.signal, 30_000);
    try {
      const carried = github || queued ? [] : workMedia?.images ?? [];
      if (carried.length + (github ? 0 : images.length) > MAX_IMAGES_PER_TURN) { setNotice("Choose up to four total planning images before submitting."); return; }
      let resolved: ImageAttachment[] = [];
      if (carried.length) {
        if (!sourceChatId || !props.resolveWorkImages) { setNotice("The carried images are unavailable. Review or remove them before planning."); return; }
        try { resolved = await props.resolveWorkImages(sourceChatId, carried); }
        catch (error) { if (mounted.current) setNotice(error instanceof Error ? error.message : "The selected images could not be read."); return; }
      }
      if (!mounted.current || signal.aborted || planOwner.current !== owner) return;
      const body = chatTurnBody({
          text: github ? words : `Plan this Adrian Build task. Do not claim any file was written.\n\n${text}`,
          projectId: github ? undefined : projectId,
          memory: "off",
          modeInstruction: github ? undefined : loadModeInstructions(preferenceStorage).build,
          halted: false,
          history: [],
          memoryContext: [],
          provider: "grok",
          modelTier: planningTier ?? props.sharedTier ?? "Heavy",
          logicRoute: null,
          images: github ? [] : [...images, ...resolved],
      });
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(body)));
      const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const legacyKey = `adrian.build.plan.${owner ?? "local"}.${fingerprint}`;
      const key = workStorageKey(owner ?? "local", projectId, "plan." + fingerprint, legacyKey);
      let id = planAttempts.current.get(key);
      if (!id) {
        try { id = sessionStorage.getItem(key) || undefined; } catch { /* the open tab can still recover */ }
      }
      const token = getBearerToken();
      const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
      if (projectId && !id && separatePlan !== key) {
        let legacyId: string | null = null;
        try { legacyId = sessionStorage.getItem(legacyKey); } catch { /* Memory-only recovery is still available. */ }
        if (legacyId) {
          const receipt = await checkTurnReceipt("/api/mind/turn", legacyId, headers, signal);
          if (!mounted.current || signal.aborted || receipt.ownerId !== owner) return;
          setLegacyReview(key);
          setNotice(`Earlier matching request ${legacyId} has status ${receipt.state}. Its project was not recorded. No new request was sent.`);
          return;
        }
      }
      setLegacyReview("");
      setSeparatePlan("");
      id ??= await prepareTurnId("/api/mind/turn", headers, signal);
      if (!mounted.current || planOwner.current !== owner || signal.aborted) return;
      if (haltedRef.current) { setNotice("Emergency stop is on. No planning model request was started."); return; }
      if (queued && (leftForeground || document.hidden || currentPlanContext.current !== queued.context || loadModeInstructions(preferenceStorage).build !== queued.instruction)) {
        setNotice("The planning context changed. The follow-up is held for review.");
        return;
      }
      if (queued && !queued.onDispatch(id)) {
        setNotice("The queue could not record this planning request. The model was not called.");
        return;
      }
      planAttempts.current.set(key, id);
      try { sessionStorage.setItem(key, id); } catch { /* retained in this tab */ }
      setPlan("");
      setPlanModel("");
      const result = await consumeMindTurn({
        url: "/api/mind/turn",
        signal,
        headers: { ...headers, "content-type": "application/json", "x-mind-turn-id": id },
        body,
        onDelta: (chunk) => { if (mounted.current && !signal.aborted && planOwner.current === owner) setPlan((current) => current + chunk); },
      });
      if (!mounted.current || signal.aborted || planOwner.current !== owner) return;
      if (result.ok || !result.deliveryUncertain) {
        planAttempts.current.delete(key);
        try { sessionStorage.removeItem(key); } catch { /* browser storage unavailable */ }
      }
      if (!result.ok) {
        setNotice(result.error);
        return;
      }
      setSavedPlan({ text: result.text, model: result.model, request: words.trim() });
      setPlan(result.text);
      setPlanModel(result.model);
      setNotice(github ? "GitHub request completed." : "Grok returned a plan. No file was written.");
      succeeded = Boolean(result.text.trim());
      return result.text;
    } catch {
      setNotice(github ? "GitHub did not confirm the request. Check the branch before retrying." : "The Grok plan could not be completed.");
    } finally {
      cleanup();
      planningController.current = null;
      planFlight.current = false;
      setPlanning(false);
      if (previous || queued) document.removeEventListener("visibilitychange", revokeWhenHidden);
      activePlan.current = null;
      if (previous && queuedPlan.current?.predecessor === previous.id && mounted.current) {
        void releaseApprovedPlan({ id: previous.id, succeeded: succeeded && !signal.aborted });
      }
    }
  }

  async function releaseApprovedPlan(previous: { id: string; succeeded: boolean }) {
    const approval = queuedPlan.current;
    revokePlanApproval();
    if (!approval || document.hidden || approval.context !== currentPlanContext.current || approval.instruction !== loadModeInstructions(preferenceStorage).build) return;
    let claimed = false;
    const saved = setQueuedTasks(current => {
      const rows = readCue(current);
      const item = approvedPlan(approval, previous, currentPlanContext.current.scope, rows);
      if (!item) return current;
      claimed = true;
      return rows.map(row => row.id === item.id ? { ...row, claimed: true, paused: true } : row);
    });
    if (!saved || !claimed) return;
    let attempted = false;
    const reply = await planWithGrok(approval.text, [], false, { context: approval.context, instruction: approval.instruction, onDispatch: id => {
      let recorded = false;
      const written = setQueuedTasks(current => readCue(current).map(item => {
        if (item.id !== approval.itemId || !item.claimed) return item;
        recorded = true;
        return { ...item, planningOperation: id };
      }));
      attempted = written && recorded;
      return attempted;
    } });
    if (!mounted.current || planOwner.current !== props.ownerId) return;
    if (reply) setQueuedTasks(current => dropCued(readCue(current), approval.itemId));
    else if (!attempted) setQueuedTasks(current => readCue(current).map(row => row.id === approval.itemId ? { ...row, claimed: false, paused: true } : row));
  }

  useEffect(() => {
    const target = props.plannerRef;
    if (!target) return;
    target.current = (words, images) => planWithGrok(/^\/github(?:\s|$)/i.test(words) ? words : [prompt, words].filter(Boolean).join("\n\n"), images);
    return () => { target.current = null; };
  });

  async function cancelBuild() {
    if (!job?.id || !active || job.status === "cancel_requested") return;
    try {
      const response = await fetch("/api/mind/build/cancel", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: job.id }) });
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (data.ok) setJob((current) => current?.id === job.id && (current.status === "queued" || current.status === "running") ? { ...current, status: "cancel_requested" } : current);
      setNotice(data.ok ? "Cancellation requested. Waiting for the Companion to stop the runtime." : data.error || "Cancellation was not accepted.");
    } catch { setNotice("Cancellation request could not reach Adrian OS."); }
  }

  async function endCodingSession() {
    if (!sessionId || sessionCloseFlight.current || sessionCloseReview.current) return;
    if (submittingBuild.current) { setSessionCloseNotice("A Build task is being submitted. Wait for its outcome before requesting a session close."); return; }
    sessionCloseFlight.current = true;
    setSessionCloseBusy(true);
    setSessionCloseNotice(null);
    const generation = workScope.current.generation;
    const requestedSession = sessionId;
    const current = () => mounted.current && workScope.current.generation === generation && sessionRef.current === requestedSession;
    try {
      const response = await fetch("/api/mind/build/session", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "close", resumeSessionId: requestedSession, expectedOwnerId: props.ownerId }) });
      const data: unknown = await response.json();
      if (!current()) return;
      if (!response.ok || !data || typeof data !== "object" || !("ok" in data) || data.ok !== true || !("sessionId" in data) || data.sessionId !== requestedSession || !("closed" in data) || typeof data.closed !== "boolean") throw new Error("Unconfirmed close response");
      sessionCloseReview.current = true;
      setSessionCloseNeedsReview(true);
      setSessionCloseNotice(data.closed
        ? "The server reports a close was requested for this coding session. Process exit is not confirmed. Keep the session reference and check the runtime before continuing."
        : "The server did not find this session in its current registry. That does not confirm the process stopped. Keep the session reference and check the runtime before continuing.");
    } catch {
      if (!current()) return;
      sessionCloseReview.current = true;
      setSessionCloseNeedsReview(true);
      setSessionCloseNotice("The close outcome is unconfirmed. The request may have reached the server; keep the session reference and check the runtime before continuing.");
    } finally {
      sessionCloseFlight.current = false;
      if (mounted.current) setSessionCloseBusy(false);
    }
  }

  async function searchWorkspace() {
    if (await filePages.load("search")) { setPanel("editor"); setBand("editor"); }
  }

  async function restoreLatestCheckpoint() {
    const listed = await fetch("/api/mind/build/files", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "checkpoints" }) });
    const data = await listed.json() as { ok?: boolean; checkpoints?: string[]; error?: string };
    const id = data.checkpoints?.[0];
    if (!id) { setNotice("No checkpoint yet. A checkpoint is saved before the next coding task."); return; }
    if (!window.confirm(`Restore checkpoint ${id}? The current workspace files will be replaced.`)) return;
    const restored = await fetch("/api/mind/build/files", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "restore", path: id, confirm: true }) });
    const result = await restored.json() as { ok?: boolean; error?: string };
    setNotice(result.ok ? `Restored checkpoint ${id}.` : result.error || "Checkpoint was not restored.");
    if (result.ok) void browseWorkspace();
  }

  async function registerProject() {
    const response = await fetch("/api/mind/build/projects", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ label: cwd.trim() || "Workspace", cwd }) });
    const data = await response.json() as { ok?: boolean; project?: { id: string; label: string; cwd: string; instructions: string }; error?: string };
    if (data.project) setProjects((current) => [data.project!, ...current]);
    setNotice(data.ok ? "Workspace registered for this account." : data.error || "Workspace was not registered.");
  }

  async function archiveRegisteredProject(id: string) {
    const response = await fetch("/api/mind/build/projects", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "archive", id }) });
    const data = await response.json() as { ok?: boolean; error?: string };
    if (data.ok) setProjects((current) => current.filter((project) => project.id !== id));
    setNotice(data.ok ? "Project archived." : data.error || "Project was not archived.");
  }

  async function renameSession(jobId: string, name: string) {
    const next = name.trim();
    if (!next) return;
    const response = await fetch("/api/mind/build/projects", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "session", jobId, name: next }) });
    const data = await response.json() as { ok?: boolean; session?: { jobId: string; name: string; archived: boolean }; error?: string };
    if (data.session) setSessions((current) => current.map((session) => session.jobId === jobId ? data.session! : session));
    setNotice(data.ok ? "Session renamed." : data.error || "Session was not renamed.");
  }

  async function submitVoice() {
    if (voiceSubmitFlight.current || props.halted) return;
    if (props.freeOnly) { setNotice("Free-only is selected. A free Build voice task route is unavailable."); return; }
    if (branch.trim()) { setNotice("Paste the transcript into the Coding task field to check the target Git branch before running."); return; }
    if (!transcript.trim()) return;
    const voiceAgentId = runtimeChoice || ((companion.onlineAgentIds?.length === 1) ? companion.onlineAgentIds[0] : "");
    if (runtimeChoice === "hosted" || runtimeChoice === companion.hostedBuild?.id || (!runtimeChoice && !companion.onlineAgentIds?.length)) {
      if (prompt.trim()) { setNotice("Your current Coding task was kept. Copy the transcript into it when you are ready."); return; }
      setPrompt(transcript.trim()); setNotice("Transcript placed in Coding task. Review it, select the intended project and runtime, then submit."); return;
    }
    if (!voiceAgentId) { setNotice("Choose a paired PC before submitting the voice task."); return; }
    const owner = props.ownerId;
    const scope = draftKey;
    const current = () => mounted.current && planOwner.current === owner && currentDraftKey.current === scope;
    voiceSubmitFlight.current = true;
    setVoiceSubmitting(true);
    try {
      const instructions = projects.find((project) => project.cwd === cwd)?.instructions || "";
      const response = await fetch("/api/mind/build/voice", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ transcript, cwd, instructions, agentId: voiceAgentId }) });
      const data = await response.json() as { ok?: boolean; jobId?: string; error?: string; limitation?: string; executed?: boolean };
      if (!current()) return;
      if (response.ok && data.ok === true && typeof data.jobId === "string" && data.jobId.trim()) {
        ++pollSequence.current;
        setJob({ id: data.jobId, status: "queued", output: "", error: "", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
        setResultSource(undefined);
        try { localStorage.setItem(lastJobKey, data.jobId); } catch { /* The accepted job remains visible in this session. */ }
        setNotice(data.limitation || "Voice transcript queued.");
      } else if (data.ok === false && !data.jobId && data.executed === false) {
        setNotice(data.error || "Voice transcript was not executed.");
      } else {
        const detail = data.ok === false && typeof data.error === "string" && data.error.trim() ? `${data.error.trim()} ` : "";
        setNotice(`${detail}Could not confirm the voice task outcome. Check Build history before retrying; your transcript was kept.`);
      }
    } catch {
      if (current()) setNotice("Could not confirm the voice task outcome. Check Build history before retrying; your transcript was kept.");
    } finally {
      voiceSubmitFlight.current = false;
      if (mounted.current) setVoiceSubmitting(false);
    }
  }

  async function saveProvider() {
    const response = await fetch("/api/mind/build/providers", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, apiKey }) });
    const data = await response.json() as { ok?: boolean; provider?: { id: string; label: string; model: string; hasKey: boolean; runtimeUse: string }; error?: string };
    if (data.provider) setProviders((current) => [data.provider!, ...current]);
    setApiKey("");
    setNotice(data.ok ? "Provider profile saved. The key is encrypted and stays on the server." : data.error || "Provider profile was not saved.");
  }

  function speakResult() {
    const text = assistantText || job?.output || "";
    if (!text.trim()) { setNotice("There is no Build result to read yet."); return; }
    if (typeof window === "undefined" || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") { setNotice("Speech output is not available in this browser."); return; }
    const generation = ++buildSpeechGeneration.current;
    window.speechSynthesis.cancel();
    window.dispatchEvent(new Event("adrian-one-voice"));
    const utterance = new SpeechSynthesisUtterance(text.slice(0, 1_000));
    utterance.rate = readSavedSpeechPace(preferenceStorage);
    utterance.onerror = () => { if (mounted.current && buildSpeechGeneration.current === generation) setNotice("Browser speech did not finish. The Build result is still available as text."); };
    try {
      window.speechSynthesis.speak(utterance);
      setNotice(text.length > 1_000 ? "Starting browser speech for the first 1,000 characters of the result." : "Starting browser speech for the Build result.");
    } catch {
      setNotice("Browser speech could not start. The Build result is still available as text.");
    }
  }

  return (
    <section className="page-shell intelligence-main" data-testid="build-workspace" data-browser-scope>
      <div className="page-hero">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <img src="/brand/logo-mark.jpg" alt="" className="size-8 rounded-lg" />
            <div>
              <h2 className="font-display text-3xl font-bold">Adrian Build</h2>
              <p className="text-sm text-muted">Build uses its configured coding runtime. Open a workspace file to edit it, or submit a coding task.</p>
            </div>
          </div>
          <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-3 text-sm" onClick={() => { void refreshCompanion(); if (job) void refreshJob(job.id); }}>
            <RefreshCw className="size-4" aria-hidden="true" /> Refresh
          </button>
        </div>
      </div>

      <section className={`intelligence-group flex flex-wrap items-center gap-3 ${online ? "border-success/40" : "border-warning/40"}`} aria-label="Status" hidden={band !== "actions"}>
        <h3 className="w-full">Status</h3>
        {online ? <Activity className="size-5 text-success" aria-hidden="true" /> : <WifiOff className="size-5 text-warning" aria-hidden="true" />}
        <p className="min-w-0 flex-1 text-sm">{companionStatus.detail}</p>
        <span className="rounded-full border border-line px-2 py-1 text-xs">{companionStatus.badge}</span>
      </section>

      <nav className="intelligence-group" aria-label="Build sections">
        <h3>Sections</h3>
        {props.onSelectProject && <label className="mb-2 flex min-h-11 flex-wrap items-center gap-2 text-sm">Work project
          <select aria-label="Work project" className="min-h-11 max-w-full rounded-panel border border-line bg-transparent px-2" value={projectId ?? ""} disabled={!draftHydrated || loading || fileBusy || props.recording}
            onChange={event => props.onSelectProject?.(event.target.value || null)}>
            <option value="">General Work</option>
            {props.workProjects?.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </label>}
        <div className="flex flex-wrap gap-2">
          {([
            ["actions", "Actions"],
            ["files", "Workspace"],
            ["message", "Task"],
            ["editor", "Editor"],
          ] as const).map(([id, label]) => (
            <button key={id} type="button" className={`min-h-11 rounded-panel border px-3 text-sm ${band === id ? "border-accent bg-accent text-accent-ink" : "border-line"}`} aria-pressed={band === id} onClick={() => setBand(id)}>{label}</button>
          ))}
          {band !== "message" && taskQueue}
        </div>
      </nav>

      <div hidden={band !== "actions"}>
      <OwnerFlow
        halted={props.halted === true}
        recording={props.recording === true}
        recordingSeconds={props.recordingSeconds ?? 0}
        onOpenSpeak={() => props.onOpenSpeak?.()}
        onToggleStop={() => props.onToggleStop?.()}
        onStopRecording={() => props.onStopRecording?.()}
      />
      <BuildAcceptanceCard halted={props.halted === true} />
      </div>

      <section className="intelligence-group" aria-label="Workspace" hidden={band !== "files"}>
        <h3>Workspace</h3>
        {projects.length === 0 ? <p className="text-sm text-muted">No workspace is registered yet. Registering stores the label and path for this account. It does not prove the path is reachable.</p> : projects.map((project) => (
          <div key={project.id} className="flex items-center gap-1">
            <button type="button" className="min-h-11 min-w-0 flex-1 rounded-panel border border-line px-3 text-left text-sm" onClick={() => { setCwd(project.cwd); setNotice(`Opened ${project.label}. File access still requires the runtime that owns this path.`); }}>
              {project.label} · {project.cwd || "no path"}
            </button>
            <ActionsButton label={project.label} onOpen={() => setRowMenu(project.id)} />
          </div>
        ))}
        {rowMenu && projects.some((project) => project.id === rowMenu) ? (
          <ActionOverlay label="Actions for workspace" title={projects.find((project) => project.id === rowMenu)?.label || "Workspace"} onClose={() => setRowMenu(null)}>
            <button type="button" className="flex min-h-11 w-full items-center rounded-2xl px-3 text-left text-sm" onClick={() => { const id = rowMenu; setRowMenu(null); void archiveRegisteredProject(id); }}>Archive</button>
          </ActionOverlay>
        ) : null}
        {sessions.every(session => session.archived) ? <p className="text-sm text-muted">No saved session names yet.</p> : sessions.filter((session) => !session.archived).map((session) => (
          <div key={session.jobId} className="flex items-center gap-1">
            <button type="button" className="min-h-11 min-w-0 flex-1 rounded-panel border border-line px-3 text-left text-sm" onClick={() => setRowMenu(`session:${session.jobId}`)}>{session.name}</button>
            <ActionsButton label={session.name} onOpen={() => setRowMenu(`session:${session.jobId}`)} />
          </div>
        ))}
        {rowMenu?.startsWith("session:") ? (
          <ActionOverlay label="Actions for session" title={sessions.find((session) => session.jobId === rowMenu.slice(8))?.name || "Session"} onClose={() => setRowMenu(null)}>
            <form className="grid gap-2 p-2" onSubmit={(event) => { event.preventDefault(); const data = new FormData(event.currentTarget); void renameSession(rowMenu.slice(8), String(data.get("name") || "")); setRowMenu(null); }}>
              <input name="name" defaultValue={sessions.find((session) => session.jobId === rowMenu.slice(8))?.name || ""} aria-label={`Rename session ${sessions.find((session) => session.jobId === rowMenu.slice(8))?.name || ""}`} className="min-h-11 rounded-panel border border-line bg-transparent px-3 text-sm" />
              <button type="submit" className="min-h-11 rounded-panel bg-accent text-sm font-semibold text-accent-ink">Save name</button>
            </form>
          </ActionOverlay>
        ) : null}
      </section>

      {workspaceFiles.length ? (
        <div className="flex flex-wrap gap-2" aria-label="Workspace files" hidden={band !== "files"}>
          {workspaceFiles.slice(0, 8).map((file) => (
            <button key={file.path} type="button" className="min-h-11 max-w-full break-all rounded-panel border border-line px-3 text-left text-xs" onClick={() => void openFile(file.path, listingTarget)}>{file.path}</button>
          ))}
        </div>
      ) : null}
      <section className="intelligence-group build-task-section" aria-label="Task" hidden={band !== "message"}>
        <h3>Task</h3>
      {executionChoice && <ActionOverlay label="Unsaved Build files" title="Unsaved changes" onClose={() => setExecutionChoice(false)}>
        <p>The editor contains changes not saved to the execution workspace.</p>
        <button type="button" disabled={loading || fileBusy || props.halted} onClick={() => void runBuild("save")}>Save and run</button>
        <button type="button" disabled={loading || fileBusy || props.halted} onClick={() => void runBuild("saved")}>Run saved version</button>
        <button type="button" onClick={() => setExecutionChoice(false)}>Cancel</button>
      </ActionOverlay>}
      {executionReceipt && <details className="text-xs text-muted"><summary>Submitted source receipt</summary><p>Workspace {executionReceipt.workspace} · {executionReceipt.cwd || "runtime default"} · {executionReceipt.policy === "save" ? "Verified save before submission" : "Saved versions; drafts kept"}.</p>
        <p>{executionReceipt.checked ? "The paired runner checked these files before submitting the coding prompt." : "These hashes identify the submitted baseline. The coding runtime's source check is unconfirmed."}</p>
        <ul>{executionReceipt.files.map((file) => <li key={file.path}>{file.path} · {file.sha256}</li>)}</ul></details>}
      {props.composer?.browserActivity}
      <div className="build-task-and-reply">
      <form className="min-w-0 space-y-3" onSubmit={submit}>
        <div className="flex items-center gap-2">
          <FolderOpen className="size-4 text-accent" aria-hidden="true" />
          <p className="font-semibold">Adrian Build</p>
        </div>
        <textarea ref={taskField} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Describe the change you want to build…" className="min-h-24 w-full rounded-panel border border-line bg-transparent p-3 text-sm outline-none focus:border-accent" aria-label="Coding task" />
        {sourceChatId && props.onOpenSourceChat && <button type="button" className="min-h-11 underline" onClick={() => props.onOpenSourceChat?.(sourceChatId)}>Open source conversation</button>}
        {incomingTask && <details className="rounded-panel border border-line p-3">
          <summary className="min-h-11 cursor-pointer">Review task from {incomingTask.threadId ? "Intelligence" : "Chat"}</summary>
          {incomingTask.chat && <p className="mb-2 text-sm text-muted">{incomingTask.chat.messageCount} selected {incomingTask.chat.messageCount === 1 ? "message" : "messages"} · {incomingTask.chat.fileCount} selected {incomingTask.chat.fileCount === 1 ? "file" : "files"}</p>}
          {incomingTask.chat?.media && <p className="mb-2 text-sm text-muted">{incomingTask.chat.media.images.length} planning images · {incomingTask.chat.media.originals.length} downloadable originals</p>}
          <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-sm">{incomingTask.text}</p>
          <div className="flex flex-wrap gap-3">
            <button type="button" disabled={active || loading} className="min-h-11 underline" onClick={() => acceptIncomingTask(Boolean(prompt.trim()))}>{prompt.trim() ? "Add to current task" : "Use this task"}</button>
            <button type="button" className="min-h-11 text-muted" onClick={dismissIncomingTask}>Dismiss handoff</button>
          </div>
        </details>}
        {sourceChatId && workMedia && <fieldset className="rounded-panel border border-line px-3">
          <legend className="px-1 text-sm font-semibold">Carried from Chat</legend>
          {workMedia.images.length > 0 && <p className="text-sm text-muted">Selected images can be sent with a plan. Build execution uses text.</p>}
          {workMedia.originals.length > 0 && <p className="text-sm text-muted">Download exact originals from this device. Build uses the retained text shown in the task.</p>}
          {workMedia.images.map(image => <div key={workImageKey(image)} className="flex flex-wrap items-center gap-x-3 text-sm">
            <span className="min-w-0 break-all">{image.name}</span>
            <button type="button" disabled={planning} className="min-h-11 underline" onClick={() => setWorkMedia(normalizeWorkMedia({ ...workMedia, images: workMedia.images.filter(item => item !== image) }))}>Remove image<span className="sr-only"> {image.name}</span></button>
          </div>)}
          {workMedia.originals.map(original => <div key={original.fileId} className="flex flex-wrap items-center gap-x-3 text-sm">
            <button type="button" className="min-h-11 min-w-0 break-all text-left underline" onClick={() => void props.downloadWorkOriginal?.(sourceChatId, original).catch(error => { if (mounted.current) setNotice(error instanceof Error ? error.message : "The original file could not be opened."); })}>Download {original.name}</button>
            <button type="button" className="min-h-11 underline" onClick={() => setWorkMedia(normalizeWorkMedia({ ...workMedia, originals: workMedia.originals.filter(item => item !== original) }))}>Remove original<span className="sr-only"> {original.name}</span></button>
          </div>)}
        </fieldset>}
        {props.composer && <div className="flex flex-wrap items-center gap-2" aria-label="Work attachments and project">
          <ComposerMore testId="work-composer-more-menu">
            <MenuCluster label="Add to Work">
              <button type="button" style={menuChip} onClick={props.composer.onCamera}>Camera</button>
              <button type="button" style={menuChip} onClick={props.composer.onPhoto}>Photos</button>
              <button type="button" style={menuChip} onClick={props.composer.onFile}>Files</button>
              <button type="button" style={menuChip} onClick={props.composer.onPlugins}>Plugins</button>
            </MenuCluster>
          </ComposerMore>
          <label className="flex min-h-11 flex-wrap items-center gap-2 text-sm">Execution workspace
            <select className="min-h-11 max-w-full rounded-panel border border-line bg-transparent px-2" aria-label="Execution workspace" value={cwd} onChange={event => setCwd(event.target.value)}>
              <option value="">Runtime default</option>
              {cwd && !projects.some(project => project.cwd === cwd) && <option value={cwd}>{cwd}</option>}
              {projects.filter(project => project.cwd).map(project => <option key={project.id} value={project.cwd}>{project.label}</option>)}
            </select>
          </label>
          <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={props.composer.onFile}>Files</button>
          <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={props.composer.onPlugins}>Plugins</button>
          {props.composer.staged && <button type="button" className="min-h-11 px-2 text-xs" onClick={props.composer.removeFile}>Remove {props.composer.staged.name}</button>}
          {props.composer.images.length > 0 && <div className="grid w-full grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Work image previews">{props.composer.images.map((image, index) => <figure className="min-w-0" key={index}>
            <InlineImage src={image.dataUrl} alt={image.name || "Work image"} />
            <button type="button" className="min-h-11 break-words px-2 text-left text-xs" onClick={() => props.composer?.removeImage(index)}>Remove {image.name}</button>
          </figure>)}</div>}
          {props.composer.message && <p className="w-full text-xs text-muted" role="status">{props.composer.message}</p>}
        </div>}
        <label className="flex min-h-11 flex-wrap items-center gap-2 text-sm">Target Git branch
          <input value={branch} maxLength={160} aria-label="Target Git branch" aria-describedby="work-branch-help" placeholder="Optional branch name" onChange={event => setBranch(event.target.value)} className="min-h-11 max-w-full rounded-panel border border-line bg-transparent px-2" />
        </label>
        <p id="work-branch-help" className="text-xs text-muted">Saved with this Work project. A named branch requires a runtime that can verify its active checkout.</p>
        {props.deviceQueueEnabled && <div>
          <label className="flex min-h-11 flex-wrap items-center gap-2 text-sm">Save Build output to account
            <input value={artifactName} maxLength={80} aria-describedby="work-output-help" placeholder="Optional · report.pdf" onChange={event => setArtifactName(event.target.value)} className="min-h-11 max-w-full rounded-panel border border-line bg-transparent px-2" />
          </label>
          <p id="work-output-help" className="text-xs text-muted">Run Build can save one new file from the paired checkout’s artifacts folder, up to 1 MiB. Requires an updated Companion. Supported files include PDF, ZIP, images, BIN and WASM.</p>
        </div>}
        {job && <button type="button" className="min-h-11 underline" onClick={() => { setPanel("agent"); setBand("editor"); }}>Open latest Build run</button>}
        <div className="flex flex-wrap items-center gap-2" aria-label="Build planning tools">
          {Boolean(props.planningCatalog?.length) && <label className="flex flex-wrap items-center gap-2 text-sm">Planning model
            <select aria-label="Work planning model" className="min-h-11 max-w-full rounded-panel border border-line bg-transparent px-2" value={planningTier ?? ""} onChange={event => setPlanningTier(event.target.value ? event.target.value as ModelTier : null)}>
              <option value="">Use shared tier · {props.sharedTier ?? "Heavy"}</option>
              {props.planningCatalog?.map(row => <option key={row.id} value={row.id} disabled={row.availability === "unavailable"}>{row.id}{row.model ? " · " + row.model : ""}</option>)}
            </select>
          </label>}
          <button type="button" className="min-h-11 rounded-panel border border-line px-3" title={dictationEnabled ? "Dictate into the task" : "Enable dictation in Voice settings"} disabled={props.halted || !dictationEnabled} onClick={() => { taskField.current?.focus(); window.dispatchEvent(new Event("adrian:handy-mic")); }}>Dictate task</button>
          <button type="button" className="min-h-11 rounded-panel border border-line px-3" disabled={props.halted} onClick={props.onOpenSpeak}>Speak and attach images</button>
          <button type="button" className="min-h-11 rounded-panel border border-line px-3" disabled={props.halted || planning || !prompt.trim()} onClick={() => void planWithGrok()}>{planning ? "Working…" : /^\/github(?:\s|$)/i.test(prompt) ? "Run GitHub request" : "Plan with Grok"}</button>
          <button type="button" className="min-h-11 rounded-panel border border-line px-3" disabled={props.halted || planning} onClick={() => void planWithGrok("/github repos", [], true)}>Check GitHub repos</button>
        </div>
        {!prompt && <div className="flex flex-wrap gap-2" aria-label="Work starters">
          {[
            ["Compare local models", "Compare local AI models for this computer. Ask for any missing hardware limits."],
            ["Prepare a draft run", "Prepare a dry run for this project. List the inputs, steps and expected results before making changes."],
            ["Review my writing style", "Use the writing samples I attach to identify my style and draft a reusable style guide."],
          ].map(([label, text]) => <button key={label} type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => { setPrompt(text); taskField.current?.focus(); }}>{label}</button>)}
        </div>}
        <details className="rounded-panel border border-line p-3">
          <summary className="min-h-10 cursor-pointer text-sm font-semibold">Workspace and advanced controls</summary>
          <label className="mt-3 flex flex-col gap-1 text-sm">Execution runtime
            <select aria-label="Execution runtime" value={runtimeChoice} disabled={fileBusy || active} onChange={event => {
              const next = event.target.value; filePageScope.current = { key: "invalidated" }; setRuntimeChoice(next); setSelectedFile("");
              setCwd(next === companion.hostedBuild?.id && projectId ? "project:" + projectId : "");
            }} className="min-h-11 rounded-panel border border-line bg-transparent px-2">
              <option value="">Current workspace / runtime default</option>
              <option value="hosted">Account files / local development</option>
              {runtimeChoice && runtimeChoice !== "hosted" && runtimeChoice !== companion.hostedBuild?.id && !companion.onlineAgentIds?.includes(runtimeChoice) && <option value={runtimeChoice} disabled>Selected runtime {runtimeChoice} · status unconfirmed</option>}
              {(companion.agents ?? []).filter(agent => companion.onlineAgentIds?.includes(agent.id)).map(agent => <option key={agent.id} value={agent.id}>{agent.label} · paired PC</option>)}
              {companion.hostedBuild && <option value={companion.hostedBuild.id} disabled={!projectId || !companion.hostedBuild.ready}>Isolated hosted Build worker {companion.hostedBuild.ready ? "· ready" : "· unavailable"}</option>}
            </select>
          </label>
          <p className="text-xs text-muted">{companion.ok === undefined ? "Checking hosted worker status…" : companion.ok !== true ? "Hosted worker status could not be confirmed." : companion.hostedBuild ? "Hosted execution uses a separate project-isolated worker. Account files and runner files are distinct." : "No dedicated hosted coding worker was reported at the last check."}</p>
          <div className="mt-3 flex gap-2"><input value={cwd} readOnly={Boolean(runtimeChoice && runtimeChoice === companion.hostedBuild?.id)} onChange={(event) => { filePageScope.current = { key: "invalidated" }; setCwd(event.target.value); }} placeholder={projectId ? "Optional approved PC path; blank opens saved project files" : "Optional local path, or leave blank for the hosted workspace"} className="min-h-11 min-w-0 flex-1 rounded-panel border border-line bg-transparent px-3 text-sm outline-none focus:border-accent" aria-label="Approved workspace path" /><button type="button" disabled={fileBusy} onClick={() => void browseWorkspace()} className="inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-3 text-sm disabled:opacity-50"><FolderOpen className="size-4" />{fileBusy ? "Loading…" : "Browse"}</button></div>
          <div className="mt-3 flex flex-wrap gap-2">
          <input value={filePages.query} onChange={(event) => filePages.changeQuery(event.target.value)} placeholder="Search approved workspace" className="min-h-11 min-w-40 flex-1 rounded-panel border border-line bg-transparent px-3 text-sm outline-none focus:border-accent" aria-label="Workspace search" />
          <button type="button" disabled={fileBusy || !filePages.query.trim()} onClick={() => void searchWorkspace()} className="min-h-11 rounded-panel border border-line px-3 text-sm disabled:opacity-50">Search</button>
          {filePages.notice && <p role="status" className="w-full text-sm">{filePages.notice}</p>}
          <button type="button" disabled={!cwd.trim()} onClick={() => void registerProject()} className="min-h-11 rounded-panel border border-line px-3 text-sm disabled:opacity-50">Register workspace</button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
          <input value={transcript} onChange={(event) => setTranscript(event.target.value)} placeholder="Dictate or paste an Adrian Speak transcript" className="min-h-11 min-w-40 flex-1 rounded-panel border border-line bg-transparent px-3 text-sm outline-none focus:border-accent" aria-label="Voice transcript" />
          <button type="button" disabled={!transcript.trim() || voiceSubmitting || props.halted} onClick={() => void submitVoice()} className="min-h-11 rounded-panel border border-line px-3 text-sm disabled:opacity-50">{voiceSubmitting ? "Sending transcript…" : "Send transcript"}</button>
          <button type="button" onClick={speakResult} className="min-h-11 rounded-panel border border-line px-3 text-sm">Read result</button>
          <button type="button" disabled={!prompt.trim()} onClick={() => props.onDiscuss?.(prompt)} className="min-h-11 rounded-panel border border-line px-3 text-sm disabled:opacity-50">Discuss in Intelligence</button>
          <button type="button" onClick={() => props.onResult?.(buildResultHandoff(buildReceipt?.filesChanged?.length ? buildReceipt.filesChanged : lastDiff ? [lastDiff] : [], job?.output || "", buildReceipt?.operationId, { completed: buildHandoffCompleted(job?.status), error: job?.error, outputComplete: buildReceipt?.outputComplete }))} className="min-h-11 rounded-panel border border-line px-3 text-sm">Save result in Intelligence</button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
          <input value={model} onChange={(event) => setModel(event.target.value)} placeholder="Grok" className="min-h-11 w-40 rounded-panel border border-line bg-transparent px-3 text-sm outline-none focus:border-accent" aria-label="Build model" />
          <input value={apiKey} onChange={(event) => setApiKey(event.target.value)} type="password" placeholder="Uses the saved Grok key" className="min-h-11 min-w-40 flex-1 rounded-panel border border-line bg-transparent px-3 text-sm outline-none focus:border-accent" aria-label="Provider key" />
          <button type="button" disabled={!model.trim()} onClick={() => void saveProvider()} className="min-h-11 rounded-panel border border-line px-3 text-sm disabled:opacity-50">Save profile</button>
          </div>
        </details>
        <div className="flex flex-wrap items-center gap-2">
          {([
            ["plan", "Ask", "Explains only. No file is changed."],
            ["default", "Review", "Reviews the workspace. Writes require Run mode."],
            ["auto", "Run", "Adrian Build can change files and use tools in this workspace."],
          ] as const).map(([item, label, sentence]) => (
            <button key={item} type="button" title={sentence} onClick={() => setMode(item)} className={`min-h-11 rounded-panel border px-3 text-sm ${mode === item ? "border-accent" : "border-line"}`} aria-pressed={mode === item}>{label}</button>
          ))}
          <button type="submit" disabled={loading || Boolean(active) || !prompt.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink disabled:cursor-not-allowed disabled:opacity-50">
            <Send className="size-4" aria-hidden="true" /> {loading ? "Queueing…" : active ? "Task running…" : mode === "plan" ? "Ask Build" : mode === "default" ? "Review build" : "Run build"}
          </button>
          {band === "message" && taskQueue}
          <span className="text-xs text-muted">{mode === "plan" ? "Ask explains only. No file is changed." : mode === "default" ? "Review reads the workspace. Writes require Run mode." : "Run can change files and use tools in this workspace."}</span>
        </div>
      </form>

      {plan ? <section className="dense-card min-w-0 space-y-2" aria-label="Build reply"><h3 className="font-semibold">Build reply{planModel ? ` · ${planModel}` : ""}</h3>{savedPlan?.text === plan && <details className="text-xs text-muted"><summary className="cursor-pointer py-2">Submitted task</summary><p className="whitespace-pre-wrap break-words">{savedPlan.request}</p></details>}<div className="build-reading-result text-base"><AnswerTabs text={plan} /></div></section> : null}
      </div>
      {notice ? <p className="dense-card text-sm" role="status">{notice}</p> : null}
      {legacyReview && <button type="button" className="min-h-11 underline" onClick={() => { setSeparatePlan(legacyReview); setLegacyReview(""); setNotice("Separate request selected. Review the task and submit when ready."); }}>Prepare a separate request for this project</button>}
      {fileNotice ? <p className="dense-card text-sm" role="status">{fileNotice}</p> : null}

      {!hasWorkspaceSurface ? <div className="promo-banner text-sm"><ShieldCheck className="size-5 text-accent" aria-hidden="true" /><div><p className="font-semibold">Honest runtime boundary</p><p className="text-muted">This workspace never fabricates agent output. It shows queued, running, permission, error, and completed states from the ACP event stream.</p></div></div> : null}
      </section>
      <section className="intelligence-group" aria-label="Editor" hidden={band !== "editor"}>
        <h3>Editor</h3>
        <div className="build-panel-grid grid gap-4">
          <nav className="dense-card h-fit space-y-1" aria-label="Build panels">
            {(["agent", "timeline", "changes", "editor", "terminal", "browser", "capabilities"] as const).map((item) => (
              <button key={item} type="button" onClick={() => setPanel(item)} className={`flex min-h-11 w-full items-center justify-between rounded-panel px-3 text-left text-sm ${panel === item ? "bg-accent text-accent-ink" : "text-muted hover:bg-white/5"}`}>
                <span className="flex items-center gap-2">{item === "agent" ? <Activity className="size-4" /> : item === "changes" ? <FileDiff className="size-4" /> : item === "editor" ? <Code2 className="size-4" /> : <Terminal className="size-4" />}{{ agent: "Task", timeline: "Steps", changes: "Changes", editor: "Files", terminal: "Terminal", browser: "Preview", capabilities: "Status" }[item]}</span>
                {item === "changes" && changedFiles.length ? <span>{changedFiles.length}</span> : null}
              </button>
            ))}
          </nav>
          <section className="dense-card min-w-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><p className="text-xs uppercase tracking-[0.18em] text-muted">Build panel</p><h3 className="font-semibold">{panel === "agent" ? "Agent output" : panel === "timeline" ? "Execution timeline" : panel === "changes" ? "File-change review" : panel === "editor" ? "Code editor" : panel === "terminal" ? "Integrated terminal" : panel === "browser" ? "Coding browser" : "Capability inventory"}</h3></div>
              <span data-testid="work-task-status" className={`text-xs ${taskStatus.tone === "success" ? "text-success" : taskStatus.tone === "active" || taskStatus.tone === "attention" ? "text-warning" : "text-muted"}`}>{taskStatus.label}</span>
            </div>
            {panel === "browser" ? <div className="space-y-2"><BrowserEnvironments /><p className="text-sm text-muted" role="status">{browserNotice || "The coding browser uses the in-repo package and the saved Grok key. Starting it is a separate action."}</p><div className="flex flex-wrap gap-2"><button type="button" disabled={browserBusy} className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-50" onClick={() => void checkCodingBrowser()}>Check coding browser status</button>{browserFrame ? <button type="button" disabled={browserBusy || browserNeedsReview} className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-50" onClick={() => void closeCodingBrowser()}>Close coding browser</button> : <button type="button" disabled={browserBusy || browserNeedsReview || props.halted} className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-50" onClick={() => void openCodingBrowser()}>Start coding browser</button>}</div>{browserNeedsReview ? <button type="button" disabled={browserBusy} onClick={() => { browserReview.current = false; setBrowserNeedsReview(false); setBrowserNotice("The previous browser action remains unconfirmed. Acknowledgement does not stop or reconcile a process; check the local runtime before continuing."); }} className="min-h-11 rounded-panel border border-warning px-3 text-sm">I understand the browser outcome is unconfirmed</button> : null}{browserFrame ? <iframe title="Coding browser" src={browserFrame} className="h-[32rem] w-full rounded-panel border border-line bg-black" /> : null}</div> : null}
            {panel === "agent" ? <>
              {buildReceipt?.verifiedBranch && <p className="text-xs text-muted">Git branch verified before dispatch · {buildReceipt.verifiedBranch}</p>}
              {buildReceipt ? <details className="rounded-panel border border-line p-3 text-sm"><summary className="cursor-pointer font-semibold">Execution receipt · implementation unverified</summary><p className="mt-2 break-all text-xs text-muted">Operation: {buildReceipt.operationId || "not supplied"}</p><p className="text-xs text-muted">Builder instruction version: {buildReceipt.verification?.builderInstructionDigest || "not reported"}</p><ul className="mt-2 space-y-1">{buildReceipt.verification?.checks.map(check => <li key={check.id}>{check.id.replaceAll("_", " ")}: {check.status.replaceAll("_", " ")}</li>)}{buildReceipt.skillReceipts?.map(receipt => <li key={receipt.skillId}>{receipt.skillId} · version {receipt.version}: {skillReceiptSummary(receipt)}</li>)}{buildReceipt.toolReceipts?.map((receipt, index) => <li key={index}>{receipt.method}{receipt.path ? ` · ${receipt.path}` : ""}: {receipt.status.replaceAll("_", " ")}{receipt.detail ? ` — ${receipt.detail}` : ""}</li>)}</ul><p className="mt-2 text-xs text-muted">{buildReceipt.fileReviewScope}</p>{buildReceipt.fileReviewWarnings?.map((warning, index) => <p key={index} className="text-xs text-warning">{warning}</p>)}<p className="mt-2 text-xs text-muted">Provider statements are not independent test evidence. Review the changed files and run the required checks before accepting the implementation.</p></details> : null}
              <div className="build-reading-result min-h-32 rounded-panel border border-line bg-black/10 p-3 text-base">{active ? assistantText || job?.output || job?.error : <AnswerTabs text={assistantText || job?.output || job?.error || "No active build task."} />}</div>
              {active ? <button type="button" disabled={job?.status === "cancel_requested"} onClick={() => void cancelBuild()} className="min-h-10 rounded-panel border border-danger/40 px-3 text-sm text-danger">{job?.status === "cancel_requested" ? "Stopping…" : "Stop task"}</button> : null}
              {job?.output ? <button type="button" className="min-h-10 rounded-panel border border-line px-3 text-sm" onClick={() => {
                const url = URL.createObjectURL(new Blob([JSON.stringify({ job, receipt: buildReceipt }, null, 2)], { type: "application/json" }));
                const link = document.createElement("a"); link.href = url; link.download = `build-${buildReceipt?.operationId || job.id}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}>Download full receipt</button> : null}
              {props.onReturnResult && canReturnBuildResult(job, resultSource) && <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={returnResultToChat}>Return result to source chat</button>}
              {job?.status === "done" && buildReceipt?.artifact && <div className="space-y-2">
                <BuildArtifactLink artifact={buildReceipt.artifact} runId={job.id} projectId={projectId} />
                <a href={buildRunPath(projectId, job.id)} className="block min-h-11 underline">Open saved Build result</a>
              </div>}
              {sessionId ? <div className="space-y-2"><p className="break-all text-xs text-muted">Coding session reference: {sessionId}</p><button type="button" disabled={sessionCloseBusy || sessionCloseNeedsReview} onClick={() => void endCodingSession()} className="min-h-10 rounded-panel border border-line px-3 text-sm disabled:opacity-50">{sessionCloseBusy ? "Requesting close…" : "End coding session"}</button></div> : null}
              {sessionCloseNotice ? <p role="status" className="break-words text-sm text-warning">{sessionCloseNotice}</p> : null}
              {sessionCloseNeedsReview ? <button type="button" disabled={sessionCloseBusy} onClick={() => { sessionCloseReview.current = false; setSessionCloseNeedsReview(false); setSessionCloseNotice("The previous close outcome remains unconfirmed. Check the runtime before continuing Build or requesting another close; acknowledgement does not stop or reconcile the process."); }} className="min-h-11 rounded-panel border border-warning px-3 text-sm">I understand the close outcome is unconfirmed</button> : null}
              {job?.error ? <p className="text-sm text-danger" role="alert">{job.error}</p> : null}
            </> : null}
            {panel === "timeline" && (events.length ? <div className="max-h-96 overflow-auto"><RunActivity label="Build execution activity" rows={events.map(item => ({
              id: item.id, label: eventLabel(item), detail: updateText(item).slice(0, 240), meta: new Date(item.createdAt).toLocaleTimeString(),
            }))} /></div> : <p className="text-sm text-muted">No events yet.</p>)}
            {panel === "changes" && fileNotice ? <p role="status" className="rounded-panel border border-line p-3 text-sm">{fileNotice}</p> : null}
            {panel === "changes" && gitGate ? <WorkGitRecovery record={gitGate} onAcknowledge={() => { if (gitRecoveryRegistry.acknowledge(ownerKey, gitGate.lease)) { setFileNotice("Acknowledged locally. The previous Git outcome remains unconfirmed."); } }} /> : null}
            {panel === "changes" ? <GitReview report={gitReport?.generation === workScope.current.generation ? gitReport.report : null} busy={fileBusy || gitGate?.phase === "pending"} needsReview={Boolean(gitGate)} showAcknowledgement={false} onAcknowledge={() => {}} onRead={() => void readGit(false)} onInit={() => void readGit(true)} onCommit={(message) => void commitGit(message)} onBranch={(name) => void branchGit(name)} onOpen={(path) => { setPanel("editor"); void openFile(path, { workspace: "hosted" }); }} /> : null}
            {panel === "changes" ? <WorkChangeReview key={`${props.ownerId}:${projectId ?? "no-project"}:${job?.id ?? "no-job"}`} events={changedFiles} receipt={buildReceipt?.filesChanged ?? []} save={lastDiff} /> : null}
            {panel === "changes" ? <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => void restoreLatestCheckpoint()}>Restore last checkpoint</button> : null}
            {panel === "editor" ? <WorkFilePageControls key={filePageKey} pages={filePages} onOpen={(path, target) => void openFile(path, target)} /> : null}
            {panel === "editor" ? <CodeIde ownerId={props.ownerId} projectId={projectId} bufferSource={buffers[selectedFile] ? { ...buffers[selectedFile], text: editorText } : undefined} relatedFiles={buffers[selectedFile] ? knownCodeFilesFor(buffers[selectedFile], { target: listingTarget, files: workspaceFiles }, Object.values(buffers)) : []} onOpenRelated={openRelatedFile} files={workspaceFiles} matches={searchMatches} tabs={tabs.map((id) => ({ id, path: buffers[id]?.path || "", workspace: buffers[id]?.workspace || "", cwd: buffers[id]?.cwd }))} dirty={dirtyTabs} selectedId={selectedFile} selected={buffers[selectedFile]?.path || ""} text={editorText} selection={buffers[selectedFile]?.selection} onSelectionChange={(selection) => setBuffers((prev) => prev[selectedFile] && (prev[selectedFile].selection?.anchor !== selection.anchor || prev[selectedFile].selection?.head !== selection.head) ? { ...prev, [selectedFile]: { ...prev[selectedFile], selection } } : prev)} busy={fileBusy} notice={fileNotice} newName={newFileName} onNewName={setNewFileName} onCreate={() => void createFile()} onOpen={(path) => void openFile(path, listingTarget)} onOpenMatch={(path) => void openFile(path, matchTarget)} onSelectTab={setSelectedFile} onCloseTab={closeTab} onChange={(value) => setBuffers((prev) => prev[selectedFile] ? { ...prev, [selectedFile]: { ...prev[selectedFile], draft: value } } : prev)} onCheck={() => void checkFileState()} onSave={() => void saveFile()} /> : null}
            {panel === "capabilities" ? <div className="space-y-2">{capabilities.map((item) => <div key={item.id} className="rounded-panel border border-line p-3 text-sm"><div className="flex items-center justify-between gap-2"><span className="font-medium">{item.label}</span><span className="text-xs text-muted">{item.status.replaceAll("_", " ")}</span></div><p className="mt-1 text-xs text-muted">{item.evidence}</p></div>)}{!capabilities.length ? <p className="text-sm text-muted">Capability inventory has not loaded.</p> : null}<div className="rounded-panel border border-line p-3 text-xs text-muted"><p>Projects: {storageError || projects.map((project) => project.label).join(", ") || "none"}</p><p>Sessions: {storageError || sessions.map((session) => session.name).join(", ") || "none"}</p><p>Providers: {storageError || providers.map((provider) => `${provider.model}${provider.hasKey ? " (key stored)" : ""} · ${provider.runtimeUse}`).join(", ") || "none"}</p></div></div> : null}
            {panel === "capabilities" ? <KimiPhase4Panel initializeResponse={null} updates={events} /> : null}
            {panel === "terminal" ? <div className="space-y-3">{fileNotice && <p role="status" className="rounded-panel border border-line p-3 text-sm">{fileNotice}</p>}{terminalGate && <WorkTerminalRecovery record={terminalGate} onAcknowledge={() => { if (terminalRecoveryRegistry.acknowledge(ownerKey, terminalGate.lease)) { setTerminalNeedsReview(false); setFileNotice("Acknowledged locally. The runtime outcome remains unconfirmed."); } }} />}<input value={terminalCommand} onChange={(event) => setTerminalCommand(event.target.value)} placeholder="Command requiring explicit approval" className="min-h-11 w-full rounded-panel border border-line bg-transparent px-3 font-mono text-sm outline-none focus:border-accent" aria-label="Terminal command" /><div className="flex flex-wrap gap-2"><button type="button" disabled={terminalBusy || terminalNeedsReview || Boolean(terminalGate) || Boolean(terminalApproval) || !terminalCommand.trim()} onClick={() => void requestTerminalApproval()} className="min-h-10 rounded-panel border border-line px-3 text-sm disabled:opacity-50">{terminalBusy ? "Working…" : "Request approval"}</button>{terminalApproval ? <button type="button" disabled={terminalBusy || terminalApproval.scopeGeneration !== workScope.current.generation} onClick={() => void approveTerminal()} className="min-h-10 rounded-panel bg-accent px-3 text-sm font-semibold text-accent-ink disabled:opacity-50">Approve exact command</button> : null}{terminalApproval ? <button type="button" disabled={terminalBusy} onClick={() => { terminalRecoveryRegistry.review(ownerKey, terminalApproval.gateLease, "The approval was discarded from this view and may remain pending."); setTerminalApproval(null); setFileNotice("Approval discarded from this view. It may remain pending until it expires; check pending approvals before requesting another."); }} className="min-h-10 rounded-panel border border-line px-3 text-sm disabled:opacity-50">Discard from view</button> : null}</div>{terminalApproval ? <p className="rounded-panel border border-warning/40 bg-warning/10 p-3 text-xs">Pending approval: <code>{terminalApproval.command}</code>{terminalApproval.expiresAt ? ` · expires ${terminalApproval.expiresAt}` : ""} · {terminalApproval.hosted ? "hosted workspace" : "paired computer"}{terminalApproval.scopeGeneration !== workScope.current.generation ? " · Work project changed; discard locally and check pending approvals before requesting another." : ""}</p> : null}{terminalReference ? <p className="break-all text-xs text-muted">Last submitted approval reference: {terminalReference.id} · {terminalReference.hosted ? "hosted workspace" : "paired computer"} · <code>{terminalReference.command}</code>. Keep this reference when checking history or asking for support.</p> : null}{terminalNeedsReview && !terminalGate ? <button type="button" disabled={terminalBusy} onClick={() => { setTerminalNeedsReview(false); setFileNotice("The previous outcome is still unconfirmed. Check its reference before issuing the command again."); }} className="min-h-11 rounded-panel border border-warning px-3 text-sm">I understand the outcome is unconfirmed</button> : null}<div className="min-h-40 whitespace-pre-wrap rounded-panel border border-line bg-black/20 p-4 font-mono text-xs text-muted">{terminalOutput || (deniedTerminals ? `${deniedTerminals} ACP terminal request${deniedTerminals === 1 ? "" : "s"} denied by the agent safety policy.` : "No approved terminal output yet.")}</div><p className="text-xs text-muted">The exact command runs only after you approve it. A signed-in account needs an isolated execution runtime or an approved paired PC; saved project files are not a terminal runtime. Dangerous commands are refused by the server even after approval. {terminalHistory.map((item) => `${item.ok ? "ok" : "failed"}: ${item.command}`).join(" · ")}</p></div> : null}
          </section>
        </div>
      </section>
    </section>
  );
}
