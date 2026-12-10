import { useState } from "react";

const BRIDGE = "http://127.0.0.1:18790";
const DEFAULT_REPOSITORY = "emzylavish-art/adrians-mind-command-os";
const defaultTask = "Review recent commits, open pull requests, open issues, security risks, architecture gaps, test coverage, and likely failure points. Give an evidence-backed prioritized analysis with direct GitHub source URLs. Do not change files or perform any GitHub write action.";

type BridgeHealth = { ok: boolean; gateway?: boolean; agent?: string; error?: string };
type ResearchReply = { ok: boolean; repository?: string; analysis?: string; model?: string | null; error?: string; reminder?: string };

function localError(error: unknown): string {
  const detail = error instanceof Error ? error.message : "";
  if (/fetch|network|load failed|cors|private network/i.test(detail)) {
    return "The local bridge could not be reached. Run the Adrian OpenClaw bridge on the same computer as this browser, then allow this site to access the local network when the browser asks.";
  }
  return detail || "The local OpenClaw request failed.";
}

export function OpenClawLocalAgent() {
  const [repository, setRepository] = useState(DEFAULT_REPOSITORY);
  const [task, setTask] = useState(defaultTask);
  const [health, setHealth] = useState<BridgeHealth | null>(null);
  const [analysis, setAnalysis] = useState("");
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
    try {
      const response = await fetch(BRIDGE + "/research", {
        method: "POST", mode: "cors", credentials: "omit", cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repository: repository.trim(), task: task.trim() }),
      });
      const value = await response.json() as ResearchReply;
      if (!response.ok || !value.ok || !value.analysis) throw new Error(value.error || "OpenClaw did not return a research report.");
      setAnalysis(value.analysis);
      setStatus("Local OpenClaw analysis completed for " + (value.repository || repository) + (value.model ? " · " + value.model : "") + ".");
    } catch (error) {
      setStatus(localError(error));
    } finally { setBusy(false); }
  }

  return <section aria-label="OpenClaw local research agent" className="space-y-3 rounded-xl border border-line p-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="font-semibold">OpenClaw · Local research agent</h3>
        <p className="mt-1 text-sm text-muted">Runs through your own OpenClaw Gateway on this computer. The Gateway token stays in the local bridge process and is never entered into this page.</p>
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
      <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line p-3 text-sm font-sans">{analysis}</pre>
    </details>}
    <p className="text-xs text-muted">Security boundary: loopback only; the local bridge accepts the configured Adrian Mind OS origins and routes only to the fixed <code>adrian-research</code> agent. This browser client cannot choose arbitrary Gateway routes or access the Gateway token. Open the app on the computer running the bridge; on an iPad, 127.0.0.1 refers to the iPad itself.</p>
  </section>;
}
