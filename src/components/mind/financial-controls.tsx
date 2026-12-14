import { useEffect, useId, useRef, useState } from "react";
import { getBearerToken } from "@/lib/auth/client";
import { dollarsToMicros, type FinancialSnapshot } from "@/lib/mind/financial-policy";
const amount = (micros: number) => `$${(micros / 1_000_000).toFixed(6).replace(/0+$/, "").replace(/\.$/, "")}`;
const inputMoney = (micros: number) => `${Math.floor(micros / 1_000_000)}.${String(micros % 1_000_000).padStart(6, "0")}`;
type LimitKey = "dailyLimitMicros" | "weeklyLimitMicros" | "monthlyLimitMicros" | "taskLimitMicros" | "approvalAboveMicros";
const limitLabels: Array<[LimitKey,string]> = [["dailyLimitMicros","Daily budget (UTC)"],["weeklyLimitMicros","Weekly budget (Monday UTC)"],["monthlyLimitMicros","Monthly budget (UTC)"],["taskLimitMicros","Maximum per task"],["approvalAboveMicros","Ask above this request ceiling"]];
type ScopeRow = { name: string; dollars: string };
type PriceRow = { provider: string; model: string; dollars: string; expiresAt: string; note: string };
const field = "min-h-11 w-full rounded-panel border border-line bg-bg px-2";
export function FinancialControls({ compact = false, ownerId }: { compact?: boolean; ownerId: string }) {
  const instanceId = useId();
  const titleId = `financial-controls-title-${instanceId}`;
  const dailyBudgetId = `financial-daily-budget-${instanceId}`;
  const [snapshot, setSnapshot] = useState<FinancialSnapshot | null>(null);
  const [enabled, setEnabled] = useState(false); const [freeOnly, setFreeOnly] = useState(false);
  const [limits, setLimits] = useState<Record<LimitKey,string>>({ dailyLimitMicros: "0", weeklyLimitMicros: "0", monthlyLimitMicros: "0", taskLimitMicros: "0", approvalAboveMicros: "0" });
  const [providers, setProviders] = useState<ScopeRow[]>([]); const [projects, setProjects] = useState<ScopeRow[]>([]); const [prices, setPrices] = useState<PriceRow[]>([]);
  const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  const flight = useRef<AbortController | null>(null); const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; flight.current?.abort(); }; }, []);
  function apply(value: FinancialSnapshot) {
    setSnapshot(value); const policy = value.policy;
    setEnabled(policy.enabled); setFreeOnly(policy.freeOnly); setLimits(Object.fromEntries(limitLabels.map(([key]) => [key,inputMoney(policy[key])])) as Record<LimitKey,string>);
    setProviders(Object.entries(policy.providerMonthlyCaps).map(([name,micros]) => ({ name, dollars: inputMoney(micros) })));
    setProjects(Object.entries(policy.projectMonthlyCaps).map(([name,micros]) => ({ name, dollars: inputMoney(micros) })));
    setPrices(policy.ceilings.map(row => ({ provider: row.provider, model: row.model, dollars: inputMoney(row.ceilingMicros), expiresAt: row.expiresAt, note: row.note })));
  }
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => {
    const handle = (event: Event) => {
      const detail = (event as CustomEvent<{ ownerId: string; financial: FinancialSnapshot }>).detail;
      if (detail?.ownerId === ownerId && detail.financial?.policy) applyRef.current(detail.financial);
    };
    window.addEventListener("adrian:financial-policy-updated", handle);
    return () => window.removeEventListener("adrian:financial-policy-updated", handle);
  }, [ownerId]);
  async function request(action?: Record<string,unknown>, exportOnly = false) {
    if (!ownerId) { setNotice("Sign in to load account-scoped financial controls."); return; }
    if (flight.current) return;
    const controller = new AbortController(); flight.current = controller; setBusy(true); setNotice("");
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const token = getBearerToken(); const response = await fetch(`/api/mind/dispatch-policy?section=financial&ownerId=${encodeURIComponent(ownerId)}`, { method: action ? "POST" : "GET", credentials: "same-origin", signal: controller.signal, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(action ? { "content-type": "application/json" } : {}) }, body: action ? JSON.stringify(action) : undefined });
      const body = await response.json(); if (!response.ok || !body.ok) throw new Error(body.error || "Monetary controls are unavailable.");
      if (!mounted.current || controller.signal.aborted) return;
      if (exportOnly) {
        const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), currency: "USD", scope: "Latest 1,000 retained reservations and latest 1,000 invoice corrections; reservations are not proven spend", ...body.financial }, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob); const anchor = document.createElement("a"); anchor.href = url; anchor.download = "adrian-financial-usage.json"; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
        setNotice(body.financial.incompleteHistory ? "Exported up to 1,000 reservations and 1,000 invoice corrections. Older history exists; this is a partial export." : "Exported the retained usage ledger with cost-evidence labels. Unknown amounts remain unknown.");
      } else if (body.financial) { apply(body.financial); if (action) window.dispatchEvent(new CustomEvent("adrian:financial-policy-updated", { detail: { ownerId, financial: body.financial } })); }
      else { setSnapshot(null); setNotice(body.count !== undefined ? `Verified ${body.count} eligible free text-model price records for 15 minutes. Refresh budgets to see them.` : "Saved. Refresh budgets to review current balances and policy before another change."); }
    } catch (error) { if (mounted.current && flight.current === controller) setNotice(controller.signal.aborted ? "The financial request timed out or was canceled. Refresh before repeating a change; its save result may be unknown." : error instanceof Error ? error.message : "Financial controls are unavailable."); }
    finally { clearTimeout(timer); if (flight.current === controller) { flight.current = null; if (mounted.current) setBusy(false); } }
  }
  // Load the durable owner policy on mount so the dashboard and Controls Bento never show an invented default.
  useEffect(() => {
    const previous = flight.current;
    flight.current = null;
    previous?.abort();
    setBusy(false);
    setSnapshot(null);
    if (!ownerId) { setNotice("Sign in to load account-scoped financial controls."); return; }
    setNotice("Loading the account's saved financial policy…");
    void request();
    return () => {
      const active = flight.current;
      flight.current = null;
      active?.abort();
    };
    // request is a component-local command; ownerId is the account boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId]);
  const dailyBudgetDollars = Math.max(0, Number(limits.dailyLimitMicros) || 0);
  const dailyBudgetMax = Math.max(100, Math.ceil(dailyBudgetDollars / 100) * 100);
  const dailyBudgetSlider = <div className="space-y-2 rounded-panel border border-line p-3" data-testid="financial-daily-budget-slider">
    <div className="flex items-center justify-between gap-3"><label htmlFor={dailyBudgetId} className="font-medium">Maximum daily budget cap</label><output htmlFor={dailyBudgetId} className="font-mono tabular-nums">{amount(dollarsToMicros(limits.dailyLimitMicros) ?? 0)}</output></div>
    <input id={dailyBudgetId} className="w-full accent-accent" type="range" min="0" max={dailyBudgetMax} step="any" value={dailyBudgetDollars} disabled={busy || !snapshot} onChange={event => setLimits(old => ({ ...old, dailyLimitMicros: event.target.value }))} aria-label="Maximum daily budget cap in USD" />
    <div className="flex items-center justify-between text-xs text-muted"><span>$0</span><span>${dailyBudgetMax.toLocaleString("en-US")} USD</span></div>
    <button className="min-h-10 rounded-panel bg-accent px-3 font-semibold text-accent-ink" type="button" disabled={busy || !snapshot} onClick={save}>Save maximum budget cap</button>
  </div>;
  if (compact) return <section className="space-y-2 rounded-panel border border-line p-2 text-sm" aria-labelledby={titleId}>
    <h3 id={titleId} className="font-semibold">Maximum budget cap</h3>
    <p className="text-xs text-muted">Daily USD cap. Enforced before provider dispatch when enabled.</p>
    {snapshot ? <><label className="flex min-h-10 items-center gap-2 text-xs"><input type="checkbox" checked={enabled} disabled={busy} onChange={event => setEnabled(event.target.checked)} />Enforce this daily budget before provider dispatch</label>{dailyBudgetSlider}</> : <button className="min-h-10 rounded-panel border border-line px-3" type="button" disabled={busy} onClick={() => void request()}>{busy ? "Loading budget policy…" : "Load budget policy"}</button>}
    {notice && <p role="status" className="text-xs">{notice}</p>}
  </section>;
  function save() {
    if (!snapshot) return;
    const parsedLimits = Object.fromEntries(limitLabels.map(([key]) => [key,dollarsToMicros(limits[key])]));
    const scope = (rows: ScopeRow[]) => { const mapped: Record<string,number> = Object.create(null); for (const row of rows) { const key = row.name.trim(); const value = dollarsToMicros(row.dollars); if (!key || value === null || Object.hasOwn(mapped,key)) throw new Error("Each provider/project scope needs a unique name and valid USD amount."); mapped[key] = value; } return mapped; };
    try {
      if (Object.values(parsedLimits).some(value => value === null)) throw new Error("Use nonnegative USD amounts with at most six decimal places.");
      const ceilings = prices.map(row => { const value = dollarsToMicros(row.dollars); if (value === null || !Number.isFinite(Date.parse(row.expiresAt))) throw new Error("Each owner estimate needs a valid amount and expiry timestamp."); return { provider: row.provider.trim(), model: row.model.trim(), ceilingMicros: value, expiresAt: row.expiresAt, note: row.note, basis: "owner_estimate" as const }; });
      const policy = { enabled, freeOnly, currency: "USD", ...parsedLimits, providerMonthlyCaps: scope(providers), projectMonthlyCaps: scope(projects), ceilings, expectedRevision: snapshot.policy.revision };
      void request({ action: "financial_save", policy });
    } catch (error) { setNotice(error instanceof Error ? error.message : "Review the budget amounts."); }
  }
  const scopeRows = (label: string, rows: ScopeRow[], update: (rows: ScopeRow[]) => void) => <fieldset className="space-y-2 rounded-panel border border-line p-3"><legend className="px-1 font-medium">{label}</legend>{rows.map((row,index) => <div key={index} className="grid gap-2 sm:grid-cols-[1fr_9rem_auto]"><input className={field} aria-label={`${label} scope ${index+1}`} value={row.name} onChange={event => update(rows.map((old,i) => i === index ? { ...old, name:event.target.value } : old))} placeholder="Exact provider or project ID" /><input className={field} aria-label={`${label} USD ${index+1}`} inputMode="decimal" value={row.dollars} onChange={event => update(rows.map((old,i) => i === index ? { ...old,dollars:event.target.value } : old))} /><button className="min-h-11 rounded-panel border border-line px-3" type="button" onClick={() => update(rows.filter((_,i) => i!==index))}>Remove</button></div>)}<button className="min-h-11 rounded-panel border border-line px-3" type="button" onClick={() => update([...rows,{ name:"",dollars:"0" }])} disabled={busy || rows.length >= 100}>Add scope</button></fieldset>;
  return <section className="space-y-3 rounded-panel border border-line p-4 text-sm" aria-labelledby={titleId}><h3 id={titleId} className="font-semibold">Usage &amp; budgets — USD</h3>
    <p className="text-muted">Optional monetary controls reserve an owner-approved estimate before each request. Estimates are not provider prices or invoices and cannot guarantee the provider’s final bill. Concurrent requests share the same budget. Missing dollar receipts stay reserved until confirmed or reconciled; no unknown charge is treated as zero.</p>
    <div className="flex flex-wrap gap-2"><button className="min-h-11 rounded-panel border border-line px-3" type="button" disabled={busy} onClick={() => void request()}>Refresh budgets</button><button className="min-h-11 rounded-panel border border-line px-3" type="button" disabled={busy} onClick={() => void request(undefined,true)}>Export usage ledger</button><button className="min-h-11 rounded-panel border border-line px-3" type="button" disabled={busy} onClick={() => void request({ action:"financial_refresh_free" })}>Verify OpenRouter free text pricing</button></div>
    <p className="text-xs text-muted">Pricing verification contacts the official public OpenRouter model catalogue. It does not run inference. Free-only requires fresh zero-price metadata and a text-only request; custom endpoints, image/audio tools and model-less sessions remain unverified.</p>
    {notice && <p role="status">{notice}</p>}
    {snapshot && <><p>Budget commitments: today {amount(snapshot.totals.dayMicros)} · week {amount(snapshot.totals.weekMicros)} · month {amount(snapshot.totals.monthMicros)}. {snapshot.totals.unknownCount} outstanding or unknown-cost records. These totals include reservations.</p>
      {dailyBudgetSlider}
      <fieldset disabled={busy} className="space-y-3"><label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />Enable monetary limits before provider dispatch</label><label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={freeOnly} onChange={event => setFreeOnly(event.target.checked)} />Free-only with verified eligible pricing</label><div className="grid gap-3 sm:grid-cols-2">{limitLabels.map(([key,label]) => <label key={key} className="space-y-1">{label} (USD)<input className={field} inputMode="decimal" value={limits[key]} onChange={event => setLimits(old => ({ ...old,[key]:event.target.value }))} /></label>)}</div>
      {scopeRows("Monthly provider budgets",providers,setProviders)}{scopeRows("Monthly project budgets",projects,setProjects)}<p className="text-xs text-muted">Use the exact provider ID shown on the receipt (for example xai or openrouter). Project budgets use the project ID; “(unscoped)” covers requests with no project. Helpers share their parent task’s cap when its operation identifies the same task.</p>
      <fieldset className="space-y-3 rounded-panel border border-line p-3"><legend className="px-1 font-medium">Owner-approved request ceilings</legend><p className="text-xs text-muted">Each positive ceiling is your estimate of the maximum request charge. Expired/missing estimates block execution. A zero estimate is not free-price evidence. Scope and price changes revoke previous expensive-request approvals.</p>{prices.map((row,index) => <div key={index} className="grid gap-2 rounded-panel border border-line p-3 sm:grid-cols-2"><label>Provider ID<input className={field} value={row.provider} onChange={event => setPrices(prices.map((old,i) => i===index ? {...old,provider:event.target.value}:old))} /></label><label>Exact model ID<input className={field} value={row.model} onChange={event => setPrices(prices.map((old,i) => i===index ? {...old,model:event.target.value}:old))} /></label><label>Ceiling per request (USD)<input className={field} inputMode="decimal" value={row.dollars} onChange={event => setPrices(prices.map((old,i) => i===index ? {...old,dollars:event.target.value}:old))} /></label><label>Expires at (ISO UTC)<input className={field} value={row.expiresAt} onChange={event => setPrices(prices.map((old,i) => i===index ? {...old,expiresAt:event.target.value}:old))} /></label><label className="sm:col-span-2">Estimate source or note<input className={field} value={row.note} maxLength={500} onChange={event => setPrices(prices.map((old,i) => i===index ? {...old,note:event.target.value}:old))} /></label><button className="min-h-11 rounded-panel border border-line px-3" type="button" onClick={() => setPrices(prices.filter((_,i)=>i!==index))}>Remove estimate</button></div>)}<button className="min-h-11 rounded-panel border border-line px-3" type="button" disabled={prices.length>=100} onClick={() => setPrices([...prices,{provider:"",model:"",dollars:"0",expiresAt:new Date(Date.now()+7*86400000).toISOString(),note:"Owner estimate; provider invoice may differ"}])}>Add request ceiling</button></fieldset><button className="min-h-11 rounded-panel bg-accent px-3 font-semibold text-accent-ink" type="button" onClick={save}>Save monetary policy</button></fieldset>
      <details><summary>Verified free text models ({snapshot.verifiedFreeModels.length})</summary><ul className="mt-2 text-xs text-muted">{snapshot.verifiedFreeModels.map(row=><li key={`${row.provider}:${row.model}`}>{row.provider} / {row.model} · expires {row.expiresAt}</li>)}</ul></details>
      <div className="space-y-2"><h4 className="font-medium">Pending expensive executions</h4>{snapshot.approvals.length===0?<p className="text-muted">No retained pending review.</p>:snapshot.approvals.map(row=><article className="rounded-panel border border-line p-3" key={row.id}><p>{row.provider} / {row.model} · ceiling {amount(row.ceilingMicros)} · {row.state}</p><p className="break-all text-xs text-muted">Operation {row.operationId} · task {row.taskId} · project {row.projectId || "(unscoped)"} · expires {row.expiresAt}</p><div className="mt-2 flex flex-wrap gap-2"><button type="button" className="min-h-11 rounded-panel border border-line px-3" disabled={busy || row.state!=="pending" || Date.parse(row.expiresAt)<=Date.now()} onClick={()=>void request({action:"financial_approve",id:row.id,approve:true})}>Approve this ceiling once</button><button type="button" className="min-h-11 rounded-panel border border-line px-3" disabled={busy} onClick={()=>void request({action:"financial_approve",id:row.id,approve:false})}>Revoke</button></div></article>)}</div>
      <details><summary>Retained ledger ({snapshot.ledger.length}{snapshot.incompleteHistory?"; older entries omitted":""})</summary><div className="mt-2 overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr><th>Provider/model</th><th>Reserved</th><th>Actual USD</th><th>Evidence</th><th>State</th></tr></thead><tbody>{snapshot.ledger.map(row=><tr key={row.id}><td className="p-2">{row.provider} / {row.model}<span className="block">{row.createdAt}</span></td><td>{amount(row.reservedMicros)}</td><td>{row.actualMicros===null?"Unknown":amount(row.actualMicros)}</td><td>{row.costBasis}</td><td>{row.state}</td></tr>)}</tbody></table></div></details>
    </>}
  </section>;
}
