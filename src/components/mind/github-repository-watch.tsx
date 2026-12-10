import { useEffect, useRef, useState } from "react";

type WatchConfig = {
  enabled: boolean;
  repository: string;
  intervalMinutes: 30 | 60 | 240;
  useLocalAnalysis: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
};
type WatchPayload = {
  ok: boolean;
  report?: { summary?: string; providerAnswer?: string; persistence?: { saved?: boolean; error?: string; reportId?: string; revision?: number } };
  error?: string;
};
const DEFAULT_REPOSITORY = "emzylavish-art/adrians-mind-command-os";
const intervals = [30, 60, 240] as const;
const baseConfig = (): WatchConfig => ({
  enabled: false,
  repository: DEFAULT_REPOSITORY,
  intervalMinutes: 30,
  useLocalAnalysis: true,
  nextRunAt: null,
  lastRunAt: null,
});
function storageKey(owner: string) { return "adrian.github-repository-watch.v1:" + owner; }
function validConfig(value: unknown): WatchConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return baseConfig();
  const row = value as Record<string, unknown>;
  return {
    enabled: row.enabled === true,
    repository: typeof row.repository === "string" && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(row.repository)
      ? row.repository : DEFAULT_REPOSITORY,
    intervalMinutes: intervals.includes(row.intervalMinutes as (typeof intervals)[number]) ? row.intervalMinutes as WatchConfig["intervalMinutes"] : 30,
    useLocalAnalysis: row.useLocalAnalysis !== false,
    nextRunAt: typeof row.nextRunAt === "number" && Number.isFinite(row.nextRunAt) ? row.nextRunAt : null,
    lastRunAt: typeof row.lastRunAt === "number" && Number.isFinite(row.lastRunAt) ? row.lastRunAt : null,
  };
}
function readConfig(owner: string): WatchConfig {
  try { return validConfig(JSON.parse(localStorage.getItem(storageKey(owner)) || "null")); }
  catch { return baseConfig(); }
}
function writeConfig(owner: string, value: WatchConfig) {
  try { localStorage.setItem(storageKey(owner), JSON.stringify(value)); } catch { /* Storage is a convenience, not server authority. */ }
}
const when = (value: number | null) => value ? new Date(value).toLocaleString() : "Not run yet";

export function GithubRepositoryWatch({ ownerKey, accessToken, onSaved }: {
  ownerKey: string | null;
  accessToken?: string | null;
  onSaved?: () => void;
}) {
  const [config, setConfig] = useState<WatchConfig>(baseConfig);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [summary, setSummary] = useState("");
  const running = useRef(false);
  const runNowRef = useRef<(enableAfter?: boolean) => Promise<void>>(async () => {});
  const configRef = useRef(config);
  const ownerRef = useRef(ownerKey);
  const update = (next: WatchConfig) => {
    configRef.current = next;
    setConfig(next);
    if (ownerRef.current) writeConfig(ownerRef.current, next);
  };

  useEffect(() => {
    ownerRef.current = ownerKey;
    const next = ownerKey ? readConfig(ownerKey) : baseConfig();
    configRef.current = next;
    setConfig(next);
    setStatus("");
    setSummary("");
  }, [ownerKey]);

  async function runNow(enableAfter = configRef.current.enabled) {
    const owner = ownerRef.current;
    const current = configRef.current;
    if (!owner || running.current) return;
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(current.repository)) {
      setStatus("Enter a repository in owner/repository form.");
      return;
    }
    running.current = true;
    setBusy(true);
    setStatus(current.useLocalAnalysis
      ? "Checking the local OpenClaw agent, then reading fresh GitHub evidence…"
      : "Reading public GitHub repository metadata, commits, pull requests and issues…");
    const started = Date.now();
    try {
      let analysis: string | undefined;
      let analysisRequestId: string | undefined;
      let analysisSources: string[] | undefined;
      let localNote = "";
      if (current.useLocalAnalysis) {
        try {
          const localResponse = await fetch("http://127.0.0.1:18790/research", {
            method: "POST",
            mode: "cors",
            credentials: "omit",
            cache: "no-store",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              repository: current.repository,
              task: "Review recent commits, open pull requests, open issues, security risks, architecture gaps, test coverage, and likely failure points. Give a prioritized analysis with direct GitHub source URLs. Separate observed facts from hypotheses. Do not modify code or perform GitHub writes. End by stating implementation remains blocked until Adrian explicitly says Execute.",
            }),
          });
          const local = await localResponse.json() as {
            ok: boolean; analysis?: string; requestId?: string | null; sources?: string[]; error?: string;
          };
          if (!localResponse.ok || !local.ok || typeof local.analysis !== "string" || !local.analysis.trim()) {
            throw new Error(local.error || "The local OpenClaw research agent did not return an analysis.");
          }
          analysis = local.analysis.slice(0, 40_000);
          analysisRequestId = local.requestId || undefined;
          analysisSources = Array.isArray(local.sources) ? local.sources.slice(0, 32) : undefined;
        } catch (error) {
          localNote = error instanceof Error ? error.message : "The local OpenClaw agent is unavailable.";
        }
      }
      if (ownerRef.current !== owner) return;
      const response = await fetch("/api/mind/research-watch", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          ...(accessToken ? { authorization: "Bearer " + accessToken } : {}),
          "x-mind-expected-owner": owner,
        },
        body: JSON.stringify({
          repository: current.repository,
          ...(analysis ? { analysis, analysisRequestId, analysisSources } : {}),
        }),
      });
      const result = await response.json() as WatchPayload;
      if (ownerRef.current !== owner) return;
      if (!response.ok || !result.ok) throw new Error(result.error || "Repository research could not be completed.");
      if (result.report?.persistence?.saved !== true) {
        setStatus(result.report?.persistence?.error || "The repository was inspected but the snapshot was not saved.");
      } else {
        setStatus((analysis ? "OpenClaw analysis + fresh GitHub evidence" : "GitHub research snapshot") +
          " saved to your Research Library · " + result.report.persistence.reportId +
          (localNote ? " · local agent not used: " + localNote : ""));
      }
      setSummary([result.report?.summary, result.report?.providerAnswer].filter(Boolean).join("\\n\\n"));
      const next: WatchConfig = {
        ...configRef.current,
        enabled: enableAfter,
        lastRunAt: started,
        nextRunAt: enableAfter ? started + configRef.current.intervalMinutes * 60_000 : null,
      };
      update(next);
      if (result.report?.persistence?.saved) onSaved?.();
    } catch (error) {
      if (ownerRef.current !== owner) return;
      setStatus(error instanceof Error ? error.message : "GitHub repository research failed.");
      const next: WatchConfig = {
        ...configRef.current,
        enabled: enableAfter,
        nextRunAt: enableAfter ? started + configRef.current.intervalMinutes * 60_000 : null,
      };
      update(next);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  runNowRef.current = runNow;

  useEffect(() => {
    const timer = window.setInterval(() => {
      const current = configRef.current;
      if (!ownerRef.current || !current.enabled || running.current || document.visibilityState !== "visible") return;
      if (current.nextRunAt !== null && Date.now() >= current.nextRunAt) void runNowRef.current(true);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  function changeConfig(fields: Partial<WatchConfig>) {
    update({ ...configRef.current, ...fields });
  }

  return <section aria-label="Local GitHub research watch" className="space-y-3 rounded-xl border border-line p-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="font-semibold">GitHub research watch</h3>
        <p className="mt-1 text-sm text-muted">Read-only public GitHub checks. Findings are saved as versioned reports, marked analysis-only and awaiting your explicit Execute instruction.</p>
      </div>
      <span className="rounded-full border border-line px-2 py-1 text-xs">{config.enabled ? "Local watch on" : "Paused"}</span>
    </div>
    {!ownerKey ? <p className="text-sm text-muted">Sign in to save GitHub snapshots to your account.</p> : <>
      <label className="block text-sm">GitHub repository
        <input value={config.repository} onChange={event => changeConfig({ repository: event.target.value })} disabled={busy} maxLength={140} spellCheck={false} placeholder="owner/repository" className="mt-1 min-h-11 w-full rounded border border-line bg-transparent px-3" />
      </label>
      <label className="block text-sm">Check frequency
        <select value={config.intervalMinutes} onChange={event => changeConfig({ intervalMinutes: Number(event.target.value) as WatchConfig["intervalMinutes"] })} disabled={busy} className="mt-1 min-h-11 rounded border border-line bg-transparent px-3">
          <option value={30}>Every 30 minutes</option>
          <option value={60}>Every hour</option>
          <option value={240}>Every 4 hours</option>
        </select>
      </label>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={config.useLocalAnalysis} onChange={event => changeConfig({ useLocalAnalysis: event.target.checked })} disabled={busy} />
        Use local OpenClaw to analyze each scheduled GitHub snapshot
      </label>
      <div className="grid gap-1 text-xs text-muted sm:grid-cols-2">
        <p>Last checked: {when(config.lastRunAt)}</p>
        <p>Next local check: {config.enabled ? when(config.nextRunAt) : "Paused"}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => void runNow(config.enabled)}>
          {busy ? "Researching…" : "Run research now"}
        </button>
        {config.enabled
          ? <button type="button" disabled={busy} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => { update({ ...configRef.current, enabled: false, nextRunAt: null }); setStatus("Local research watch paused."); }}>Pause watch</button>
          : <button type="button" disabled={busy} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => void runNow(true)}>Start local watch</button>}
      </div>
      <p role="status" aria-live="polite" className="text-sm text-muted">{status}</p>
      {summary && <details className="text-sm"><summary className="min-h-11 cursor-pointer font-medium">Latest repository findings</summary><p className="whitespace-pre-wrap pt-2 text-muted">{summary}</p></details>}
      <p className="text-xs text-muted">No VPS is used. The timer runs only while this Adrian Mind OS tab is open, visible and the device is awake; closing the browser or sleeping the device pauses checks. The GitHub snapshot uses the public GitHub API without a GitHub token. When local OpenClaw analysis is enabled, the local agent uses the model already configured in your Gateway; local inference can avoid API charges, while cloud-provider inference remains subject to its own price and quota. Every run is analysis-only: no code, commits, pull requests or deployments are changed.</p>
    </>}
  </section>;
}
