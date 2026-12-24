import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_RESOURCE_POLICY, readResourcePolicy, type ResourcePolicy } from "@/lib/mind/resource-policy";
import { exportResourceOperationsCsv, filterResourceOperations, formatResourceCost, formatResourceUsdMicros, summarizeResourceOperations, type ResourceUsageWindow } from "@/lib/mind/resource-usage";

type Operation = { operation_id: string; provider: string; model: string; status: string; estimated_usd_micros: number | string | null; calculated_usd_micros: number | string | null; pricing_revision: string | null; created_at?: unknown; usage?: unknown };
/** Owner key remounts the form and invalidates responses from an earlier account. */
export function ResourceSettings({ ownerKey, accessToken }: { ownerKey: string | null; accessToken?: string | null }) {
  const [policy, setPolicy] = useState<ResourcePolicy | null>(null);
  const [revision, setRevision] = useState(0);
  const [operations, setOperations] = useState<Operation[]>([]);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [prices, setPrices] = useState("{}");
  const [usageWindow, setUsageWindow] = useState<ResourceUsageWindow>(30);
  const epoch = useRef(0);
  const headers = useCallback(() => ({ "content-type": "application/json", ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) }), [accessToken]);
  const pricingError = useMemo(() => {
    try {
      readResourcePolicy({ ...DEFAULT_RESOURCE_POLICY, prices: JSON.parse(prices) });
      return "";
    } catch (error) {
      return error instanceof Error ? error.message : "Enter a valid versioned pricing table.";
    }
  }, [prices]);
  const visibleOperations = useMemo(() => filterResourceOperations(operations, usageWindow), [operations, usageWindow]);
  const usageSummary = useMemo(() => summarizeResourceOperations(visibleOperations), [visibleOperations]);
  const downloadUsageCsv = useCallback(() => {
    if (!visibleOperations.length) return;
    const file = new Blob([exportResourceOperationsCsv(visibleOperations)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(file);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `resource-operations-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }, [visibleOperations]);
  const load = useCallback(async () => {
    if (!ownerKey) return;
    const generation = ++epoch.current;
    setPending(true); setNotice("");
    try {
      const response = await fetch("/api/mind/resources", { credentials: "include", headers: headers() });
      const result = await response.json();
      if (generation !== epoch.current) return;
      if (!response.ok || !result.ok) throw new Error(result.error || "Spending policy could not be loaded.");
      const loaded = readResourcePolicy(result.policy);
      setPolicy(loaded); setPrices(JSON.stringify(loaded.prices, null, 2)); setRevision(result.revision); setOperations(result.operations ?? []);
    } catch (error) { if (generation === epoch.current) setNotice(error instanceof Error ? error.message : "Spending policy unavailable."); }
    finally { if (generation === epoch.current) setPending(false); }
  }, [headers, ownerKey]);
  useEffect(() => { setPolicy(null); setOperations([]); setNotice(""); setPrices("{}"); if (ownerKey) void load(); return () => { epoch.current += 1; }; }, [ownerKey, load]);
  async function save() {
    if (!policy || pending || pricingError) return;
    const generation = epoch.current;
    setPending(true); setNotice("");
    try {
      const next = readResourcePolicy({ ...policy, prices: JSON.parse(prices) });
      const response = await fetch("/api/mind/resources", { method: "PUT", credentials: "include", headers: headers(), body: JSON.stringify({ policy: next, expectedRevision: revision }) });
      const result = await response.json();
      if (generation !== epoch.current) return;
      if (!response.ok || !result.ok) {
        const error = result.error || "Policy was not saved.";
        throw new Error(response.status === 409 ? `${error} Reload the saved policy before trying again.` : error);
      }
      setPolicy(next); setRevision(result.revision); setNotice("Resource policy saved. New eligible dispatches use this account policy.");
    } catch (error) { if (generation === epoch.current) setNotice(error instanceof Error ? error.message : "Policy was not saved."); }
    finally { if (generation === epoch.current) setPending(false); }
  }
  const numberField = (key: "maxCallsPerDay" | "maxConcurrent" | "maxTokensPerDay" | "maxDailyUsdMicros" | "maxCallUsdMicros", label: string, dollars = false) => policy && (
    <label className="grid gap-1 text-sm" key={key}>{label}<input className="min-h-11 rounded-panel border border-line bg-bg px-3" type="number" min={key === "maxCallsPerDay" || key === "maxConcurrent" ? 1 : 0} step={dollars ? "0.01" : "1"} value={policy[key] === null ? "" : Number(policy[key]) / (dollars ? 1_000_000 : 1)} placeholder={key === "maxCallsPerDay" || key === "maxConcurrent" ? undefined : "No limit"} onChange={(event) => setPolicy({ ...policy, [key]: event.target.value === "" ? null : Math.round(Number(event.target.value) * (dollars ? 1_000_000 : 1)) })} /></label>
  );
  return <section className="space-y-3 rounded-panel border border-line bg-surface p-4" aria-labelledby="resource-settings-title">
    <h3 id="resource-settings-title" className="font-semibold">Resource policy</h3>
    <p className="text-sm text-muted">Account limits apply before eligible provider dispatches. This is separate from request pause and attempt controls. Token reservations and versioned prices are estimates, not verified billing; unknown usage stays unknown.</p>
    {!ownerKey ? <p role="status">Sign in to manage account resource limits.</p> : !policy ? <button type="button" className="min-h-11" disabled={pending} onClick={() => void load()}>{pending ? "Loading policy…" : "Retry loading policy"}</button> : <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={policy.freeOnly} onChange={(event) => setPolicy({ ...policy, freeOnly: event.target.checked })} /> Free-only for this account</label>
      <div className="grid gap-3 sm:grid-cols-2">{numberField("maxCallsPerDay", "Maximum provider calls per day")}{numberField("maxConcurrent", "Concurrent provider calls")}{numberField("maxTokensPerDay", "Daily reserved token allowance")}{numberField("maxDailyUsdMicros", "Daily estimated allowance (USD)", true)}{numberField("maxCallUsdMicros", "Maximum estimated cost per call (USD)", true)}</div>
      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={policy.allowUnknownCost} onChange={(event) => setPolicy({ ...policy, allowUnknownCost: event.target.checked })} /> Allow unknown prices when no monetary cap is set</label>
      <details><summary className="min-h-11 content-center cursor-pointer">Versioned provider prices</summary><p className="my-2 text-sm text-muted">No prices are invented. Add prices from your provider contract as provider:model entries, with revision, inputUsdMicrosPerMillion and outputUsdMicrosPerMillion. Monetary caps block unpriced calls.</p><label className="grid gap-1 text-sm">Pricing table JSON<textarea rows={7} aria-invalid={Boolean(pricingError)} className="w-full rounded-panel border border-line bg-bg p-2 font-mono text-xs" value={prices} onChange={(event) => setPrices(event.target.value)} /></label>{pricingError ? <p role="alert">{pricingError}</p> : null}</details>
      <div className="flex gap-3"><button type="submit" className="min-h-11 rounded-panel bg-accent px-4 text-accent-ink" disabled={pending || Boolean(pricingError)}>{pending ? "Saving…" : "Save resource policy"}</button><button type="button" className="min-h-11" disabled={pending} onClick={() => void load()}>Reload saved policy</button></div>
    </form>}
    {notice ? <p role="status" className="text-sm">{notice}</p> : null}
    {ownerKey && policy ? <>
      <section className="space-y-3 rounded-panel border border-line p-3" aria-labelledby="resource-usage-summary-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 id="resource-usage-summary-title" className="font-semibold">Recent usage evidence</h4>
          <label className="flex min-h-11 items-center gap-2">Window
            <select className="min-h-11 rounded-panel border border-line bg-bg px-3" value={usageWindow} onChange={(event) => setUsageWindow(event.target.value === "all" ? "all" : Number(event.target.value) as 7 | 30 | 90)}>
              <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option><option value="all">All returned records</option>
            </select>
          </label>
        </div>
        <p className="text-xs text-muted">Summarizes {usageSummary.operationCount} matching operations from at most the 100 newest records returned by the server. Not a complete history or verified invoice. CSV costs are exact micro-USD values; import high-digit values as text in spreadsheets to preserve precision. Unknown fields are marked unknown.</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="min-h-11 rounded-panel border border-line px-3" disabled={!visibleOperations.length} onClick={downloadUsageCsv}>Download {visibleOperations.length} matching records as CSV</button>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <article className="rounded-panel bg-surface-2 p-3"><p className="text-muted">Reported tokens</p><strong>{usageSummary.reportedTokenCount.toLocaleString()}</strong><p>{usageSummary.reportedTokenOperations} operations with complete token counts · {usageSummary.unknownTokenCount} unknown</p></article>
          <article className="rounded-panel bg-surface-2 p-3"><p className="text-muted">Estimated cost</p><strong>{formatResourceUsdMicros(usageSummary.estimatedUsdMicros)}</strong><p>{usageSummary.estimatedOperationCount} priced or free operations · {usageSummary.unknownEstimateCount} unknown</p></article>
          <article className="rounded-panel bg-surface-2 p-3"><p className="text-muted">Calculated cost</p><strong>{formatResourceUsdMicros(usageSummary.calculatedUsdMicros)}</strong><p>{usageSummary.calculatedOperationCount} operations with a calculated value · provider billing unverified</p></article>
          <article className="rounded-panel bg-surface-2 p-3"><p className="text-muted">Provider operations</p><strong>{usageSummary.operationCount.toLocaleString()}</strong><p>Results are account-scoped and limited to the returned ledger page.</p></article>
        </div>
      </section>
      <details><summary className="min-h-11 content-center cursor-pointer">Recent provider operations ({visibleOperations.length} in this window)</summary>
        {visibleOperations.length ? <ul className="mt-2 space-y-2 text-sm">{visibleOperations.slice(0, 12).map((operation) => <li key={operation.operation_id} className="rounded-panel border border-line p-2"><strong>{operation.provider}</strong> · {operation.model} · {operation.status}
          <p>Estimate: {formatResourceCost(operation.estimated_usd_micros) ?? "unknown"} · Calculated: {formatResourceCost(operation.calculated_usd_micros) ?? "unknown"} · billing unverified</p>
          {typeof operation.created_at === "string" && Number.isFinite(Date.parse(operation.created_at)) ? <time dateTime={operation.created_at}>{new Date(operation.created_at).toLocaleString()}</time> : <span>Timestamp unavailable</span>}
          {operation.pricing_revision ? <p>Price revision: {operation.pricing_revision}</p> : null}
        </li>)}</ul> : <p className="mt-2 text-muted">No operation records fall within this window.</p>}
      </details>
    </> : null}
  </section>;
}
