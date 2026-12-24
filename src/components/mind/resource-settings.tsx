import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_RESOURCE_POLICY, readResourcePolicy, type ResourcePolicy, type ResourcePolicyDailyUsage } from "@/lib/mind/resource-policy";
import { ResourcePolicyDailyUsage as ResourcePolicyDailyUsagePanel } from "./resource-policy-daily-usage";
import { describeResourceUsageWindow, exportResourceOperationsCsv, filterResourceOperationDetails, filterResourceOperations, formatResourceCost, formatResourceTokenCount, formatResourceUsdMicros, getResourceOperationEvidence, getResourceUsageFacets, summarizeResourceOperations, type ResourceUsageWindow } from "@/lib/mind/resource-usage";

type Operation = { operation_id: string; task_id?: string | null; request_id?: string | null; provider: string; model: string; status: string; estimated_usd_micros: number | string | null; reserved_usd_micros?: number | string | null; calculated_usd_micros: number | string | null; pricing_revision: string | null; created_at?: unknown; usage?: unknown };
function isDailyUsage(value: unknown): value is ResourcePolicyDailyUsage {
  return Boolean(value && typeof value === "object" && !Array.isArray(value)
    && typeof (value as Record<string, unknown>).day === "string");
}
/** Owner key remounts the form and invalidates responses from an earlier account. */
export function ResourceSettings({ ownerKey, accessToken }: { ownerKey: string | null; accessToken?: string | null }) {
  const [policy, setPolicy] = useState<ResourcePolicy | null>(null);
  const [dailyUsage, setDailyUsage] = useState<ResourcePolicyDailyUsage | null>(null);
  const [revision, setRevision] = useState(0);
  const [operations, setOperations] = useState<Operation[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMoreOperations, setHasMoreOperations] = useState(false);
  const [loadingOlderOperations, setLoadingOlderOperations] = useState(false);
  const [ledgerNotice, setLedgerNotice] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [prices, setPrices] = useState("{}");
  const [usageWindow, setUsageWindow] = useState<ResourceUsageWindow>(30);
  const [evidenceFilter, setEvidenceFilter] = useState<"all" | "unknown-cost" | "unknown-tokens">("all");
  const [rowLimit, setRowLimit] = useState<12 | 50 | 100>(12);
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
  const [providerFilter, setProviderFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [operationSearch, setOperationSearch] = useState("");
  const [evidenceCopyStatus, setEvidenceCopyStatus] = useState("");
  const windowOperations = useMemo(() => filterResourceOperations(operations, usageWindow), [operations, usageWindow]);
  const operationFacets = useMemo(() => getResourceUsageFacets(windowOperations), [windowOperations]);
  const visibleOperations = useMemo(() => filterResourceOperationDetails(windowOperations, {
    provider: providerFilter,
    status: statusFilter,
    query: operationSearch,
    evidence: evidenceFilter,
  }), [windowOperations, providerFilter, statusFilter, operationSearch, evidenceFilter]);
  const hasOperationFilters = Boolean(providerFilter || statusFilter || operationSearch.trim() || evidenceFilter !== "all");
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
  async function copyEvidenceIdentifier(value: string | null, label: string) {
    if (!value) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable.");
      await navigator.clipboard.writeText(value);
      setEvidenceCopyStatus(`${label} copied.`);
    } catch {
      setEvidenceCopyStatus(`Copy unavailable. Select and copy the ${label.toLowerCase()} shown above.`);
    }
  }
  const load = useCallback(async () => {
    if (!ownerKey) return;
    const generation = ++epoch.current;
    setLoadingOlderOperations(false);
    setPending(true); setNotice("");
    try {
      const response = await fetch("/api/mind/resources", { credentials: "include", headers: headers() });
      const result = await response.json();
      if (generation !== epoch.current) return;
      if (!response.ok || !result.ok || !Array.isArray(result.operations) || typeof result.hasMore !== "boolean" || (result.hasMore && typeof result.nextCursor !== "string") || !isDailyUsage(result.usage)) {
        throw new Error(result.error || "Spending policy could not be loaded.");
      }
      const loaded = readResourcePolicy(result.policy);
      setPolicy(loaded);
      setPrices(JSON.stringify(loaded.prices, null, 2));
      setRevision(result.revision);
      setOperations(result.operations);
      setDailyUsage(result.usage);
      setNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setHasMoreOperations(result.hasMore === true);
      setLedgerNotice("");
    } catch (error) { if (generation === epoch.current) setNotice(error instanceof Error ? error.message : "Spending policy unavailable."); }
    finally { if (generation === epoch.current) setPending(false); }
  }, [headers, ownerKey]);
  async function loadOlderOperations() {
    if (!ownerKey || !nextCursor || loadingOlderOperations) return;
    const generation = epoch.current;
    const cursor = nextCursor;
    setLoadingOlderOperations(true);
    setLedgerNotice("");
    try {
      const params = new URLSearchParams({ before: cursor });
      const response = await fetch(`/api/mind/resources?${params}`, { credentials: "include", headers: headers() });
      const result = await response.json();
      if (!response.ok || !result.ok || !Array.isArray(result.operations) || typeof result.hasMore !== "boolean" || (result.hasMore && typeof result.nextCursor !== "string") || !isDailyUsage(result.usage)) {
        throw new Error(result.error || "Older operation records could not be loaded.");
      }
      if (generation !== epoch.current) return;
      setOperations((current) => {
        const seen = new Set(current.map((operation) => operation.operation_id));
        return [...current, ...result.operations.filter((operation: Operation) => !seen.has(operation.operation_id))];
      });
      setDailyUsage(result.usage);
      setNextCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setHasMoreOperations(result.hasMore);
    } catch (error) {
      if (generation === epoch.current) setLedgerNotice(error instanceof Error ? error.message : "Older operation records could not be loaded.");
    } finally {
      if (generation === epoch.current) setLoadingOlderOperations(false);
    }
  }
  useEffect(() => {
    setPolicy(null);
    setDailyUsage(null);
    setOperations([]);
    setNextCursor(null);
    setHasMoreOperations(false);
    setLedgerNotice("");
    setNotice("");
    setPrices("{}");
    if (ownerKey) void load();
    return () => { epoch.current += 1; };
  }, [ownerKey, load]);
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
    {ownerKey && policy && dailyUsage ? <ResourcePolicyDailyUsagePanel policy={policy} usage={dailyUsage} /> : null}
    {ownerKey && policy ? <>
      <section className="space-y-3 rounded-panel border border-line p-3" aria-labelledby="resource-usage-summary-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 id="resource-usage-summary-title" className="font-semibold">Recent usage evidence</h4>
          <label className="flex min-h-11 items-center gap-2">Window
            <select className="min-h-11 rounded-panel border border-line bg-bg px-3" value={usageWindow} onChange={(event) => {
              const nextWindow: ResourceUsageWindow = event.target.value === "all" ? "all" : Number(event.target.value) as 7 | 30 | 90;
              setUsageWindow(nextWindow);
              setProviderFilter("");
              setStatusFilter("");
            }}>
              <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option><option value="all">All loaded records</option>
            </select>
          </label>
          <label className="flex min-h-11 items-center gap-2">Rows shown
            <select className="min-h-11 rounded-panel border border-line bg-bg px-3" value={rowLimit} onChange={(event) => setRowLimit(Number(event.target.value) as 12 | 50 | 100)}>
              <option value={12}>12</option><option value={50}>50</option><option value={100}>100</option>
            </select>
          </label>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
          <label className="grid gap-1 text-sm">Provider
            <select className="min-h-11 min-w-0 rounded-panel border border-line bg-bg px-3" value={providerFilter} onChange={(event) => setProviderFilter(event.target.value)}>
              <option value="">All providers</option>{operationFacets.providers.map((facet) => <option key={facet.value} value={facet.value}>{facet.value} ({facet.count})</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">Operation status
            <select className="min-h-11 min-w-0 rounded-panel border border-line bg-bg px-3" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="">All statuses</option>{operationFacets.statuses.map((facet) => <option key={facet.value} value={facet.value}>{facet.value} ({facet.count})</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">Usage evidence
            <select className="min-h-11 min-w-0 rounded-panel border border-line bg-bg px-3" value={evidenceFilter} onChange={(event) => setEvidenceFilter(event.target.value as "all" | "unknown-cost" | "unknown-tokens")}>
              <option value="all">All evidence</option><option value="unknown-cost">Unknown estimated cost</option><option value="unknown-tokens">Unknown token counts</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">Search provider, model, or operation, task, or request ID
            <input type="search" className="min-h-11 min-w-0 rounded-panel border border-line bg-bg px-3" value={operationSearch} maxLength={120} onChange={(event) => setOperationSearch(event.target.value)} placeholder="Type to narrow matching records" />
          </label>
          <button type="button" className="min-h-11 self-end rounded-panel border border-line px-3" disabled={!hasOperationFilters} onClick={() => { setProviderFilter(""); setStatusFilter(""); setOperationSearch(""); setEvidenceFilter("all"); }}>Clear filters</button>
        </div>
        {hasOperationFilters ? <div className="flex flex-wrap items-center gap-2" aria-label="Active operation filters">
          <span className="text-xs text-muted">Active filters</span>
          {providerFilter ? <button type="button" className="min-h-11 rounded-panel bg-surface-2 px-3 text-sm" aria-label={`Clear provider filter ${providerFilter}`} onClick={() => setProviderFilter("")}>Provider: {providerFilter} ×</button> : null}
          {statusFilter ? <button type="button" className="min-h-11 rounded-panel bg-surface-2 px-3 text-sm" aria-label={`Clear status filter ${statusFilter}`} onClick={() => setStatusFilter("")}>Status: {statusFilter} ×</button> : null}
          {evidenceFilter !== "all" ? <button type="button" className="min-h-11 rounded-panel bg-surface-2 px-3 text-sm" aria-label="Clear usage evidence filter" onClick={() => setEvidenceFilter("all")}>{evidenceFilter === "unknown-cost" ? "Unknown estimated cost" : "Unknown token counts"} ×</button> : null}
          {operationSearch.trim() ? <button type="button" className="min-h-11 rounded-panel bg-surface-2 px-3 text-sm" aria-label="Clear operation search" onClick={() => setOperationSearch("")}>Search: {operationSearch.trim()} ×</button> : null}
        </div> : null}
        <p role="status" aria-live="polite" className="text-xs text-muted">Showing {Math.min(rowLimit, visibleOperations.length)} of {visibleOperations.length} matching loaded operations for {describeResourceUsageWindow(usageWindow)} below. CSV exports all loaded matches.</p>
        <p className="text-xs text-muted">Summarizes {usageSummary.operationCount} matching operations across {operations.length} loaded ledger rows, fetched in pages of up to 100. {hasMoreOperations ? "Older operation pages are available below." : "No older page is currently available."} This is not a complete provider history or verified invoice. CSV costs are exact micro-USD values; import high-digit values as text in spreadsheets to preserve precision. Unknown fields are marked unknown.</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="min-h-11 rounded-panel border border-line px-3" disabled={!visibleOperations.length} onClick={downloadUsageCsv}>Download {visibleOperations.length} matching loaded records as CSV</button>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <article className="rounded-panel bg-surface-2 p-3"><p className="text-muted">Reported tokens</p><strong>{usageSummary.reportedTokenCount.toLocaleString()}</strong><p>{usageSummary.reportedTokenOperations} operations with complete token counts · {usageSummary.unknownTokenCount} unknown</p></article>
          <article className="rounded-panel bg-surface-2 p-3"><p className="text-muted">Estimated cost</p><strong>{formatResourceUsdMicros(usageSummary.estimatedUsdMicros)}</strong><p>{usageSummary.estimatedOperationCount} priced or free operations · {usageSummary.unknownEstimateCount} unknown</p></article>
          <article className="rounded-panel bg-surface-2 p-3"><p className="text-muted">Calculated cost</p><strong>{formatResourceUsdMicros(usageSummary.calculatedUsdMicros)}</strong><p>{usageSummary.calculatedOperationCount} operations with a calculated value · provider billing unverified</p></article>
          <article className="rounded-panel bg-surface-2 p-3"><p className="text-muted">Provider operations</p><strong>{usageSummary.operationCount.toLocaleString()}</strong><p>{operations.length} loaded account-scoped rows; older pages can extend this view.</p></article>
        </div>
      </section>
      <details><summary className="min-h-11 content-center cursor-pointer">Recent provider operations ({visibleOperations.length} matching)</summary>
        {visibleOperations.length ? <ul className="mt-2 space-y-2 text-sm">{visibleOperations.slice(0, rowLimit).map((operation) => {
          const evidence = getResourceOperationEvidence(operation);
          const recorded = (value: string | null) => value ?? "Unknown";
          return <li key={operation.operation_id} className="rounded-panel border border-line p-3">
            <strong>{operation.provider}</strong> · {operation.model} · {operation.status}
            <p>Estimate: {formatResourceCost(operation.estimated_usd_micros) ?? "unknown"} · Calculated: {formatResourceCost(operation.calculated_usd_micros) ?? "unknown"} · billing unverified</p>
            {typeof operation.created_at === "string" && Number.isFinite(Date.parse(operation.created_at)) ? <time dateTime={operation.created_at}>{new Date(operation.created_at).toLocaleString()}</time> : <span>Timestamp unavailable</span>}
            {operation.pricing_revision ? <p>Price revision: {operation.pricing_revision}</p> : null}
            <details className="mt-2 rounded-panel bg-surface-2 p-2">
              <summary className="min-h-11 content-center cursor-pointer font-medium">Inspect operation evidence</summary>
              <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                <div>
                  <dt className="text-muted">Operation ID</dt>
                  <dd className="flex flex-wrap items-center gap-2">
                    <code className="break-all font-mono">{recorded(evidence.operationId)}</code>
                    {evidence.operationId && <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => void copyEvidenceIdentifier(evidence.operationId, "Operation ID")}>Copy ID</button>}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Task ID</dt>
                  <dd className="flex flex-wrap items-center gap-2">
                    <code className="break-all font-mono">{recorded(evidence.taskId)}</code>
                    {evidence.taskId && <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => void copyEvidenceIdentifier(evidence.taskId, "Task ID")}>Copy ID</button>}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Provider request ID</dt>
                  <dd className="flex flex-wrap items-center gap-2">
                    <code className="break-all font-mono">{recorded(evidence.requestId)}</code>
                    {evidence.requestId && <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => void copyEvidenceIdentifier(evidence.requestId, "Provider request ID")}>Copy ID</button>}
                  </dd>
                </div>
                <div><dt className="text-muted">Reserved amount</dt><dd>{evidence.reservedUsdMicros === null ? "Unknown" : formatResourceCost(evidence.reservedUsdMicros) ?? "Unknown"}</dd></div>
                <div><dt className="text-muted">Estimated amount</dt><dd>{evidence.estimatedUsdMicros === null ? "Unknown" : formatResourceCost(evidence.estimatedUsdMicros) ?? "Unknown"}</dd></div>
                <div><dt className="text-muted">Calculated amount</dt><dd>{evidence.calculatedUsdMicros === null ? "Unknown" : formatResourceCost(evidence.calculatedUsdMicros) ?? "Unknown"}</dd></div>
                <div><dt className="text-muted">Input tokens reported</dt><dd className="break-all font-mono">{recorded(formatResourceTokenCount(evidence.inputTokens))}</dd></div>
                <div><dt className="text-muted">Output tokens reported</dt><dd className="break-all font-mono">{recorded(formatResourceTokenCount(evidence.outputTokens))}</dd></div>
              </dl>
              <p className="mt-2 text-xs text-muted">These are recorded operation receipts and estimates, not provider invoice confirmation.</p>
              {evidenceCopyStatus ? <p role="status" aria-live="polite" className="mt-2 text-xs">{evidenceCopyStatus}</p> : null}
            </details>
          </li>;
        })}</ul> : <p className="mt-2 text-muted">No operation records match this window and the selected filters.</p>}
      </details>
      {hasMoreOperations && nextCursor ? <div className="space-y-1">
        <button type="button" className="min-h-11 rounded-panel border border-line px-3" disabled={pending || loadingOlderOperations} onClick={() => void loadOlderOperations()}>
          {loadingOlderOperations ? "Loading older operations…" : "Load older operations"}
        </button>
        {ledgerNotice ? <p role="alert" className="text-sm">{ledgerNotice}</p> : null}
      </div> : null}
    </> : null}
  </section>;
}
