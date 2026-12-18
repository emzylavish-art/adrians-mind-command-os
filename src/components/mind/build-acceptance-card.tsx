import { useState } from "react";
import { getBearerToken } from "@/lib/auth/client";

type AcceptanceStep = { step: string; ok: boolean; detail: string };
type AcceptanceResponse = {
  ok?: boolean;
  error?: string;
  steps?: AcceptanceStep[];
  detectedError?: string;
  previewStatus?: number;
  savedReceiptPath?: string;
  deniedDeleteChecked?: boolean;
  hubMode?: "dry-run" | "live";
  liveReplyProof?: {
    verified: boolean;
    provider: string;
    model: string | null;
    httpStatus: number | null;
    latencyMs: number | null;
    preview: string | null;
    reason: string;
  };
  hubRoute?: { id: string; status: string; reason: string };
  missingProviderCheck?: { id: string; status: string; reason: string };
  permissionEventsRecorded?: number;
};

export function BuildAcceptanceCard({ halted }: { halted: boolean }) {
  const [busyMode, setBusyMode] = useState<"dry-run" | "live" | null>(null);
  const [result, setResult] = useState<AcceptanceResponse | null>(null);
  const busy = busyMode !== null;

  async function runCheck(mode: "dry-run" | "live" = "dry-run") {
    if (busy || halted) return;
    setBusyMode(mode);
    setResult(null);
    try {
      const token = getBearerToken();
      const response = await fetch("/api/mind/build/acceptance", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ mode }),
      });
      const data = (await response.json()) as AcceptanceResponse;
      setResult(data);
    } catch {
      setResult({ ok: false, error: "Could not reach the hosted Build acceptance endpoint. Nothing was marked operational." });
    } finally {
      setBusyMode(null);
    }
  }

  return (
    <section className="mt-4 rounded-panel border border-line bg-surface p-4 md:p-5" data-testid="build-acceptance-card" aria-label="Build Engine 10-step acceptance">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-wide text-muted">Build Engine acceptance</p>
          <h3 className="mt-1 text-base font-semibold">10-step hosted workspace check</h3>
          <p className="mt-1 max-w-2xl text-xs text-muted">
            Opens an isolated test project, reads a file, introduces a syntax error, runs the build, locates the error, fixes it, runs tests, launches a local preview, verifies HTTP 200, and saves a receipt — gated through the Permission Center and checked against the AI Hub router. Dry-run never claims a live provider reply.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy || halted}
            onClick={() => void runCheck("dry-run")}
            data-testid="run-build-acceptance"
            className="inline-flex min-h-11 items-center rounded-panel bg-accent px-3 text-sm font-semibold text-accent-ink disabled:opacity-50"
          >
            {busyMode === "dry-run" ? "Running 10 steps…" : "Run 10-step check"}
          </button>
          <button
            type="button"
            disabled={busy || halted}
            onClick={() => void runCheck("live")}
            data-testid="run-build-acceptance-live"
            className="inline-flex min-h-11 items-center rounded-panel border border-line px-3 text-sm font-semibold disabled:opacity-50"
          >
            {busyMode === "live" ? "Checking live Grok…" : "Run live Grok check"}
          </button>
        </div>
      </div>
      {halted ? <p className="mt-2 text-xs font-semibold text-rose-300">Emergency stop is on. Build acceptance cannot run.</p> : null}
      {result?.error ? <p className="mt-3 text-sm text-rose-300" role="alert">{result.error}</p> : null}
      {result?.steps?.length ? (
        <div className="mt-3 space-y-2 text-xs">
          <p className={result.ok ? "font-semibold text-emerald-300" : "font-semibold text-rose-300"} role="status">
            {result.ok ? `All ${result.steps.length} hosted acceptance steps passed.` : "Build acceptance did not complete."}
            {result.hubMode ? ` AI Hub mode: ${result.hubMode}.` : ""}
            {result.liveReplyProof ? ` Live Grok proof: ${result.liveReplyProof.verified ? `verified (${result.liveReplyProof.model ?? "grok"}, ${result.liveReplyProof.latencyMs ?? 0} ms)` : result.liveReplyProof.reason}` : ""}
            {result.deniedDeleteChecked ? " Denied file_delete executed nothing." : ""}
            {result.hubRoute ? ` AI Hub route: ${result.hubRoute.status}.` : ""}
            {result.missingProviderCheck ? ` Missing provider: ${result.missingProviderCheck.status}.` : ""}
            {typeof result.permissionEventsRecorded === "number" ? ` Permission Center events: ${result.permissionEventsRecorded}.` : ""}
          </p>
          <ol className="grid gap-1.5" data-testid="build-acceptance-steps">
            {result.steps.map((item, idx) => (
              <li key={item.step} className="rounded-panel border border-line px-3 py-2">
                <span className="font-semibold">{idx + 1}. {item.step}</span> · {item.ok ? "PASS" : "FAIL"} — <span className="text-muted">{item.detail}</span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}
