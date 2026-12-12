import { useState } from "react";

const BRIDGE = "http://127.0.0.1:18790";
const DEFAULT_REPOSITORY = "emzylavish-art/adrians-mind-command-os";
const defaultTask = "Review recent commits, open pull requests, open issues, security risks, architecture gaps, test coverage, and likely failure points. Give an evidence-backed prioritized analysis with direct GitHub source URLs. Do not change files or perform any GitHub write action.";

type BridgeHealth = { ok: boolean; gateway?: boolean; agent?: string; error?: string };
type ResearchReply = { ok: boolean; repository?: string; analysis?: string; modelTarget?: string | null; agent?: string; requestId?: string | null; sources?: string[]; error?: string; reminder?: string };

function localError(error: unknown): string {
  const detail = error instanceof Error ? error.message : "";
  if (/fetch|network|load failed|cors|private network/i.test(detail)) {
    return "The local bridge could not be reached. Run the Adrian OpenClaw bridge on the same computer as this browser, then allow this site to access the local network when the browser asks.";
  }
  return detail || "The local OpenClaw request failed.";
}

export function OpenClawLocalAgent({ ownerKey, accessToken }: { ownerKey?: string | null; accessToken?: string | null }) {
  const [repository, setRepository] = useState(DEFAULT_REPOSITORY);
  const [task, setTask] = useState(defaultTask);
  const [health, setHealth] = useState<BridgeHealth | null>(null);
  const [analysis, setAnalysis] = useState("");
  const [analysisModel, setAnalysisModel] = useState<string | null>(null);
  const [analysisRequestId, setAnalysisRequestId] = useState<string | null>(null);
  const [analysisSources, setAnalysisSources] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  async function checkGateway() {
    setBusy(true);
    setStatus("Checking the loopback bridge and OpenClaw Gateway…");
    try {
      const response = await fetch(BRIDGE + "/health", { method: "GET", mode: "cors", credentials: "omit", cache: "no-store" });
      const value = await response.json() as BridgeHealth;
      setHealth(value);
      if (!response.ok || !value.ok) throw new Error(value.error || "The local OpenClaw Gateway is not ready.");
      setStatus("Connected to the local OpenClaw Gateway. Agent: " + (value.agent || "configured agent") + ".");
    } catch (error) {
      setHealth({ ok: false, error: localError(error) });
      setStatus(localError(error));
    } finally { setBusy(false); }
  }

  async function saveAnalysis() {
    const owner = ownerKey?.trim();
    if (!owner) {
      setStatus("Sign in to Adrian's Mind OS before saving this research.");
      return;
    }
    if (!analysis.trim()) return;
    setSaving(true);
    setStatus("Refreshing GitHub evidence and saving the local synthesis to Research Library…");
    try {
      const response = await fetch("/api/mind/research-watch", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          ...(accessToken ? { authorization: "Bearer " + accessToken } : {}),
          "x-mind-expected-owner": owner,
        },
        body: JSON.stringify({
          repository: repository.trim(),
          analysis,
          analysisModel,
          analysisRequestId,
          analysisSources,
        }),
      });
      const result = await response.json() as {
        ok: boolean;
        error?: string;
        report?: { persistence?: { saved?: boolean; reportId?: string; revision?: number; error?: string } };
      };
      if (!response.ok || !result.ok) throw new Error(result.error || "Research report could not be saved.");
      if (result.report?.persistence?.saved) {
        setStatus("OpenClaw analysis and fresh GitHub evidence saved to Research Library · " +
          result.report.persistence.reportId + " · revision " + result.report.persistence.revision);
      } else {
        setStatus(result.report?.persistence?.error || "GitHub was read, but the Research Library did not confirm a save.");
      }
    } catch (error) {
      setStatus(localError(error));
    } finally {
      setSaving(false);
    }
  }

  async function runResearch() {
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(repository.trim())) {
      setStatus("Enter a GitHub repository as owner/repository.");
      return;
    }
    if (!task.trim() || task.trim().length > 3000) {
      setStatus("Enter a research request of 1 to 3,000 characters.");
      return;
    }
    setBusy(true);
    setStatus("Running the dedicated read-only Adrian Research agent on your local Gateway…");
    setAnalysis("");
    setAnalysisSources([]);
    try {
      const response = await fetch(BRIDGE + "/research", {
        method: "POST", mode: "cors", credentials: "omit", cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repository: repository.trim(), task: task.trim() }),
      });
      const value = await response.json() as ResearchReply;
      if (!response.ok || !value.ok || !value.analysis) throw new Error(value.error || "OpenClaw did not return a research report.");
      setAnalysis(value.analysis);
      setAnalysisModel(null);
      setAnalysisRequestId(value.requestId ?? null);
      setAnalysisSources(Array.isArray(value.sources) ? value.sources.slice(0, 32) : []);
      setStatus("Local OpenClaw analysis completed for " + (value.repository || repository) + " · agent " + (value.agent || "adrian-research") + ".");
    } catch (error) {
      setStatus(localError(error));
    } finally { setBusy(false); }
  }

  return <section aria-label="OpenClaw local research agent" className="space-y-3 rounded-xl border border-line p-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="font-semibold">OpenClaw · Local research agent</h3>
        <p className="mt-1 text-sm text-muted">Runs through your own OpenClaw Gateway on this computer. The Gateway token stays in the local bridge process and is never entered into this page.</p>
        <details className="mt-3 rounded-lg border border-line p-3" data-testid="openclaw-install-guide">
          <summary className="min-h-11 cursor-pointer font-medium">Install and configure OpenClaw on your computer or VPS</summary>
          <div className="mt-3 space-y-3 text-sm">
            <p>OpenClaw runs on a machine you control. Install Node.js 24.24.0 or newer and Git first. These commands install the pinned OpenClaw release and start its local Gateway; they do not expose the Gateway to the public internet.</p>
            <div>
              <p className="font-semibold">macOS / Linux — terminal 1</p>
              <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-surface-2 p-3 text-xs">npm install --global openclaw@2026.12.7{"\n"}openclaw onboard{"\n"}openclaw doctor{"\n"}openclaw security audit{"\n"}openclaw gateway</pre>
            </div>
            <div>
              <p className="font-semibold">Windows PowerShell — terminal 1 (from your Adrian's Mind OS checkout)</p>
              <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-surface-2 p-3 text-xs">Set-ExecutionPolicy -Scope Process Bypass{"\n"}.\scripts\openclaw\install-openclaw.ps1{"\n"}openclaw doctor{"\n"}openclaw security audit{"\n"}openclaw gateway</pre>
            </div>
            <p>Complete the official onboarding and merge the dedicated <code>adrian-research</code> read-only agent settings from <code>docs/integrations/openclaw-local.md</code>. Keep Gateway authentication enabled and its bind address on loopback.</p>
            <div>
              <p className="font-semibold">If you do not already have the repository on this machine</p>
              <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-surface-2 p-3 text-xs">git clone https://github.com/emzylavish-art/adrians-mind-command-os.git{"\n"}cd adrians-mind-command-os{"\n"}npm ci</pre>
            </div>
            <div>
              <p className="font-semibold">Terminal 2 — run the Adrian bridge from the repository checkout</p>
              <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-surface-2 p-3 text-xs"># macOS / Linux{"\n"}export OPENCLAW_GATEWAY_TOKEN='paste-your-local-token-here'{"\n"}npm run openclaw:bridge</pre>
              <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-surface-2 p-3 text-xs"># Windows PowerShell{"\n"}$env:OPENCLAW_GATEWAY_TOKEN = "paste-your-local-token-here"{"\n"}npm run openclaw:bridge</pre>
            </div>
            <p className="text-xs text-muted">Paste the token only into the local terminal. Never paste it into this website, ChatGPT, GitHub, screenshots or logs. The bridge listens on 127.0.0.1:18790 and the Gateway on 127.0.0.1:18789.</p>
            <div>
              <p className="font-semibold">Optional VPS access through an SSH tunnel</p>
              <p className="text-xs text-muted">Run the Gateway and bridge on the VPS with loopback-only binds. From your own computer, forward only the bridge port; do not open either port publicly:</p>
              <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-surface-2 p-3 text-xs">ssh -N -L 18790:127.0.0.1:18790 your-user@your-vps-host</pre>
              <p className="mt-1 text-xs text-muted">Keep the SSH tunnel open while using the feature. This page connects to the forwarded local port. A VPS does not become connected until you configure and verify the Gateway, bridge, token and tunnel yourself.</p>
            </div>
          </div>
        </details>
      </div>
      <span className="rounded-full border border-line px-2 py-1 text-xs">{health?.ok ? "Local gateway connected" : "Local gateway not checked"}</span>
    </div>
    <label className="block text-sm">GitHub repository
      <input value={repository} onChange={event => setRepository(event.target.value)} maxLength={140} disabled={busy} spellCheck={false} className="mt-1 min-h-11 w-full rounded border border-line bg-transparent px-3" />
    </label>
    <label className="block text-sm">Research instructions
      <textarea value={task} onChange={event => setTask(event.target.value)} maxLength={3000} rows={4} disabled={busy} className="mt-1 w-full rounded border border-line bg-transparent p-3" />
    </label>
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={() => void checkGateway()} disabled={busy} className="min-h-11 rounded-panel border border-line px-3 text-sm">Check local Gateway</button>
      <button type="button" onClick={() => void runResearch()} disabled={busy} className="min-h-11 rounded-panel border border-line px-3 text-sm">{busy ? "Working…" : "Run read-only analysis"}</button>
    </div>
    <p role="status" aria-live="polite" className="text-sm text-muted">{status || "Requires OpenClaw and the local Adrian bridge to be installed and running on this same computer."}</p>
    {analysis && <details open className="space-y-2">
      <summary className="min-h-11 cursor-pointer text-sm font-medium">Research report</summary>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void saveAnalysis()} disabled={busy || saving || !ownerKey} className="min-h-11 rounded-panel border border-line px-3 text-sm">
          {saving ? "Saving…" : "Save analysis to Research Library"}
        </button>
        {!ownerKey && <span className="self-center text-xs text-muted">Sign in to save.</span>}
      </div>
      <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line p-3 text-sm font-sans">{analysis}</pre>
    </details>}
    <p className="text-xs text-muted">Security boundary: loopback only; the local bridge accepts the configured Adrian Mind OS origins and routes only to the fixed <code>adrian-research</code> agent. This browser client cannot choose arbitrary Gateway routes or access the Gateway token. Open the app on the computer running the bridge; on an iPad, 127.0.0.1 refers to the iPad itself.</p>
  </section>;
}
