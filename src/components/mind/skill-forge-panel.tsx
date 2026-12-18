import { useCallback, useEffect, useMemo, useState } from "react";
import { getBearerToken } from "@/lib/auth/client";
import { previewPathPrefix } from "@/lib/preview-path-prefix";
import { SKILL_CATEGORIES, type SkillCatalog, type SkillRecord, type SkillCategoryId } from "@/lib/mind/skills/registry";

type Approval = { approvalId: string; skillId: string; actionSummary: unknown; createdAt: string; expiresAt: string };
type SkillModelAnswer = { text: string; model: string; recovered: boolean; source: string };
type ForgeState = { revision: number; catalog: SkillCatalog; harvest: { version: number; lastRunAt: string | null; nextRunAt: string | null; sources: Array<{ sourceId: string; ok: boolean; count: number; error?: string }> }; pendingApprovals: Approval[]; grantedScopes: Record<string, string[]> };
const field = "min-h-11 rounded-panel border border-line bg-bg px-3 text-sm";
function apiPrefix() { return typeof location === "undefined" ? "" : (previewPathPrefix(location.hostname, location.pathname) ?? ""); }
function apiHeaders() { const bearer = getBearerToken(); return { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }; }

export function SkillForgePanel({ ownerId }: { ownerId: string | null }) {
  const [state, setState] = useState<ForgeState | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<SkillCategoryId | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [draftName, setDraftName] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftUrl, setDraftUrl] = useState("");
  const [draftCategory, setDraftCategory] = useState<SkillCategoryId>("research");

  const load = useCallback(async () => {
    if (!ownerId) { setState(null); return; }
    setBusy(true); setError("");
    try {
      const response = await fetch(apiPrefix() + "/api/mind/skills?view=forge", { credentials: "same-origin", cache: "no-store", headers: apiHeaders() });
      const data = await response.json() as ForgeState & { ok?: boolean; error?: string };
      if (!response.ok || !data.ok || !data.catalog) throw new Error(data.error || "Skill Forge catalog could not be loaded.");
      setState(data);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Skill Forge catalog could not be loaded."); }
    finally { setBusy(false); }
  }, [ownerId]);

  useEffect(() => { void load(); }, [load]);

  async function persistCatalog(skills: SkillRecord[], message: string) {
    if (!state) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(apiPrefix() + "/api/mind/skills", { method: "PUT", credentials: "same-origin", headers: apiHeaders(), body: JSON.stringify({ action: "save_forge_catalog", expectedRevision: state.revision, catalog: { ...state.catalog, skills } }) });
      const data = await response.json() as { ok?: boolean; revision?: number; catalog?: SkillCatalog; error?: string };
      if (!response.ok || !data.ok || !data.catalog) throw new Error(data.error || "Skill Forge update was not saved.");
      setState((previous) => previous ? { ...previous, revision: data.revision ?? previous.revision, catalog: data.catalog! } : previous);
      setNotice(message);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Skill Forge update was not saved."); }
    finally { setBusy(false); }
  }

  async function post(action: string, payload: Record<string, unknown>, success: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(apiPrefix() + "/api/mind/skills", { method: "POST", credentials: "same-origin", headers: apiHeaders(), body: JSON.stringify({ action, ...payload }) });
      const data = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.error || "Skill Forge action was not saved.");
      setNotice(success);
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Skill Forge action was not saved."); }
    finally { setBusy(false); }
  }

  async function askSkillModel(skillId: string, goal: string): Promise<SkillModelAnswer> {
    if (!ownerId || !goal.trim()) throw new Error("Sign in and enter a task prompt before using this model route.");
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(apiPrefix() + "/api/mind/agent", { method: "POST", credentials: "same-origin", headers: apiHeaders(), body: JSON.stringify({ skillId, goal: goal.trim(), expectedOwnerId: ownerId, freeOnly: true }) });
      const data = await response.json() as { ok?: boolean; text?: unknown; error?: string; model?: string; skillModelRoute?: { recovered?: boolean; source?: string } };
      if (!response.ok || data.ok !== true || typeof data.text !== "string") throw new Error(data.error || "The Skill Forge model route did not return a confirmed response.");
      return { text: data.text, model: typeof data.model === "string" ? data.model : "Model was not reported", recovered: data.skillModelRoute?.recovered === true, source: data.skillModelRoute?.source ?? "unknown" };
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The Skill Forge model route failed."); throw cause; }
    finally { setBusy(false); }
  }

  const filtered = useMemo(() => (state?.catalog.skills ?? []).filter((skill) =>
    (!category || skill.category === category || skill.secondaryCategories.includes(category)) &&
    (!query.trim() || `${skill.name} ${skill.description} ${skill.platform} ${skill.subcategory} ${skill.category}`.toLowerCase().includes(query.trim().toLowerCase())),
  ), [state, category, query]);
  const countByCategory = (id: SkillCategoryId) => state?.catalog.skills.filter((skill) => skill.category === id || skill.secondaryCategories.includes(id)).length ?? 0;

  if (!ownerId) return <section className="rounded-panel border border-line bg-surface p-4" aria-label="Skill Forge"><h2 className="font-semibold">Skill Forge</h2><p className="mt-2 text-sm text-muted">Sign in to load the owner-scoped tool catalog. No catalog data is written from a guest session.</p></section>;
  return <section className="space-y-4 rounded-panel border border-line bg-surface p-4" aria-label="Skill Forge" data-testid="skill-forge">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-xl font-semibold">Skill Forge</h2><p className="mt-1 max-w-3xl text-sm text-muted">The catalog is data. A listing does not prove an API, free tier, credential, or worker is live. Enabling a row never grants its permission scope.</p></div>
      <button type="button" className={field} disabled={busy} onClick={() => void load()}>{busy ? "Working…" : "Refresh catalog"}</button>
    </header>
    <div className="rounded-panel border border-line p-3 text-sm">
      <strong>Scheduled harvest</strong><p className="mt-1 text-muted">Version {state?.harvest.version ?? 0} · last run {state?.harvest.lastRunAt ? new Date(state.harvest.lastRunAt).toLocaleString() : "not run"} · next due {state?.harvest.nextRunAt ? new Date(state.harvest.nextRunAt).toLocaleString() : "when the hosted worker runs"}.</p>
      <p className="mt-1 text-xs text-muted">Harvest is worker-only, daily, unauthenticated and metadata-only. Pricing death and API compatibility are not inferred from directory listings.</p>
      {state?.harvest.sources?.length ? <ul className="mt-2 grid gap-1 sm:grid-cols-2">{state.harvest.sources.map((source) => <li key={source.sourceId} className="text-xs text-muted">{source.sourceId}: {source.ok ? `${source.count} listing(s)` : `unavailable — ${source.error || "no response"}`}</li>)}</ul> : null}
    </div>
    {error && <p role="alert" className="rounded-panel border border-danger/40 p-3 text-sm text-danger">{error}</p>}{notice && <p role="status" className="rounded-panel border border-line p-3 text-sm">{notice}</p>}
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5" aria-label="Skill categories">{SKILL_CATEGORIES.map((item) => <button key={item.id} type="button" aria-pressed={category === item.id} className={`min-h-20 rounded-panel border p-3 text-left ${category === item.id ? "border-accent bg-accent/10" : "border-line"}`} onClick={() => setCategory(category === item.id ? null : item.id)}><span className="block text-sm font-semibold">{item.name}</span><span className="mt-1 block text-xs text-muted">{countByCategory(item.id)} skills</span></button>)}</div>
    <div className="flex flex-wrap items-center gap-2"><input aria-label="Search all Skill Forge categories" className={`${field} min-w-[16rem] flex-1`} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search categories, tools, or platforms" /><button type="button" className={field} onClick={() => setCategory(null)}>All categories</button></div>

    <details className="rounded-panel border border-line p-3"><summary className="cursor-pointer font-semibold">Add a link-only skill without a code deploy</summary><p className="mt-2 text-xs text-muted">Manual additions start pending, disabled, unverified, with a high-risk invoke scope that must be explicitly granted. A link is not an executable integration.</p><form className="mt-3 grid gap-2 md:grid-cols-2" onSubmit={(event) => {
      event.preventDefault(); setError("");
      if (!state || !draftName.trim() || !draftDescription.trim()) { setError("Enter a name and description."); return; }
      let source: URL; try { source = new URL(draftUrl); } catch { setError("Enter a valid HTTPS source URL."); return; }
      if (source.protocol !== "https:" || source.username || source.password) { setError("Use an HTTPS URL without embedded credentials."); return; }
      const id = draftName.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
      if (!id || state.catalog.skills.some((skill) => skill.id === id)) { setError("That stable id is empty or already exists. Choose a distinct name."); return; }
      const created: SkillRecord = { id, name: draftName.trim(), category: draftCategory, secondaryCategories: [], subcategory: "review later", description: draftDescription.trim(), platform: source.hostname, sourceUrls: [source.toString()], endpoint: { kind: "link", url: source.toString() }, requiredCredentials: [], permissionScope: ["integration:invoke"], risk: "high", costPerCall: { currency: "USD", amount: null, basis: "Unknown; verify official pricing." }, rateLimit: { requestsPerMinute: null, notes: "Not verified." }, health: "unverified", reviewStatus: "pending", lastVerifiedAt: null, fallbackChain: [], enabled: false, modelRoute: { preferredModel: null, useRecoveredFreeModelFallback: true } };
      void persistCatalog([...state.catalog.skills, created], `${created.name} added as an unverified link-only proposal.`);
    }}>
      <label className="grid gap-1 text-xs text-muted">Name<input className={field} value={draftName} onChange={(event) => setDraftName(event.target.value)} maxLength={120} required /></label>
      <label className="grid gap-1 text-xs text-muted">Primary category<select className={field} value={draftCategory} onChange={(event) => setDraftCategory(event.target.value as SkillCategoryId)}>{SKILL_CATEGORIES.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className="grid gap-1 text-xs text-muted">Description in Adrian’s words<textarea className="min-h-20 rounded-panel border border-line bg-bg p-3 text-sm" value={draftDescription} onChange={(event) => setDraftDescription(event.target.value)} maxLength={1000} required /></label>
      <label className="grid gap-1 text-xs text-muted">Official source URL<input className={field} type="url" value={draftUrl} onChange={(event) => setDraftUrl(event.target.value)} required /></label>
      <button type="submit" disabled={busy} className={`${field} justify-self-start`}>Add pending link-only skill</button>
    </form></details>

    <section className="space-y-3" aria-label="Harvested tools inbox"><div><h3 className="font-semibold">Review inbox</h3><p className="text-xs text-muted">New directory entries remain disabled and link-only until accepted. Acceptance does not install or authorize them.</p></div>
      {(state?.catalog.skills ?? []).filter((skill) => skill.reviewStatus === "pending").length === 0 ? <p className="rounded-panel border border-line p-3 text-sm text-muted">No unreviewed harvested tools.</p> : (state?.catalog.skills ?? []).filter((skill) => skill.reviewStatus === "pending").map((skill) => <article key={skill.id} className="rounded-panel border border-amber-400/30 p-3"><div className="flex flex-wrap items-start justify-between gap-2"><div><strong>{skill.name}</strong><p className="text-xs text-muted">{skill.platform} · {skill.category} · {skill.health}</p></div><div className="flex gap-2"><button type="button" disabled={busy} className={field} onClick={() => void persistCatalog((state?.catalog.skills ?? []).map((row) => row.id === skill.id ? { ...row, reviewStatus: "accepted" } : row), `${skill.name} accepted as a catalog entry; it remains disabled until explicitly enabled and authorized.`)}>Accept</button><button type="button" disabled={busy} className={field} onClick={() => void persistCatalog((state?.catalog.skills ?? []).map((row) => row.id === skill.id ? { ...row, reviewStatus: "rejected", enabled: false } : row), `${skill.name} rejected and disabled.`)}>Reject</button></div></div><p className="mt-2 text-sm">{skill.description}</p><a className="mt-2 inline-block break-all text-xs text-accent underline" href={skill.sourceUrls[0]} target="_blank" rel="noreferrer">Open source listing</a></article>)}
    </section>

    <section className="space-y-3" aria-label="Skill catalog rows"><h3 className="font-semibold">Catalog · {filtered.length} shown of {state?.catalog.skills.length ?? 0}</h3>
      {filtered.map((skill) => <SkillRow key={`${skill.id}-${state?.revision}`} skill={skill} granted={state?.grantedScopes[skill.id] ?? []} busy={busy} onSave={(patch) => void persistCatalog((state?.catalog.skills ?? []).map((row) => row.id === skill.id ? { ...row, ...patch } : row), `${skill.name} catalog data saved.`)} onGrant={(scope, granted) => void post("set_forge_scope", { skillId: skill.id, scope, granted }, `${skill.name}: ${scope} ${granted ? "granted" : "revoked"}.`)} onBindMcp={(serverId, toolName) => void post("bind_forge_mcp", { skillId: skill.id, serverId, toolName }, `${skill.name} now points at the validated owner MCP tool; no permission scope was granted.`)} onAskModel={(goal) => askSkillModel(skill.id, goal)}/>) }
      {filtered.length === 0 && <p className="rounded-panel border border-line p-3 text-sm text-muted">No tools match the current search.</p>}
    </section>

    <section className="space-y-3" aria-label="Pending exact-action approvals"><h3 className="font-semibold">Owner approval queue</h3><p className="text-xs text-muted">Approvals are one-use, expire after five minutes, and bind to the exact skill arguments. Review the displayed action before approving.</p>
      {(state?.pendingApprovals ?? []).length === 0 ? <p className="rounded-panel border border-line p-3 text-sm text-muted">No pending Skill Forge approvals.</p> : state?.pendingApprovals.map((approval) => <article key={approval.approvalId} className="rounded-panel border border-amber-400/30 p-3"><div className="flex flex-wrap justify-between gap-2"><strong>{state.catalog.skills.find((skill) => skill.id === approval.skillId)?.name ?? approval.skillId}</strong><span className="text-xs text-muted">Expires {new Date(approval.expiresAt).toLocaleTimeString()}</span></div><pre className="mt-2 whitespace-pre-wrap break-words text-xs">{JSON.stringify(approval.actionSummary, null, 2)}</pre><div className="mt-2 flex gap-2"><button type="button" disabled={busy} className={field} onClick={() => void post("decide_forge_approval", { approvalId: approval.approvalId, approved: true }, "Exact action approved once; it has not run yet.")}>Approve exact action</button><button type="button" disabled={busy} className={field} onClick={() => void post("decide_forge_approval", { approvalId: approval.approvalId, approved: false }, "Exact action denied; it will not run.")}>Deny</button></div></article>)}
    </section>
  </section>;
}

function SkillRow({ skill, granted, busy, onSave, onGrant, onBindMcp, onAskModel }: { skill: SkillRecord; granted: string[]; busy: boolean; onSave: (patch: Partial<SkillRecord>) => void; onGrant: (scope: string, granted: boolean) => void; onBindMcp: (serverId: string, toolName: string) => void; onAskModel: (goal: string) => Promise<SkillModelAnswer> }) {
  const category = SKILL_CATEGORIES.find((item) => item.id === skill.category)?.name ?? skill.category;
  const [preferredModel, setPreferredModel] = useState(skill.modelRoute.preferredModel ?? "");
  const [mcpServerId, setMcpServerId] = useState(skill.endpoint.kind === "mcp" ? skill.endpoint.serverId ?? "" : "");
  const [mcpToolName, setMcpToolName] = useState(skill.endpoint.kind === "mcp" ? skill.endpoint.toolName ?? "" : "");
  const [modelPrompt, setModelPrompt] = useState("");
  const [modelAnswer, setModelAnswer] = useState<SkillModelAnswer | null>(null);
  const [modelBusy, setModelBusy] = useState(false);
  useEffect(() => setPreferredModel(skill.modelRoute.preferredModel ?? ""), [skill.modelRoute.preferredModel]);
  useEffect(() => { if (skill.endpoint.kind === "mcp") { setMcpServerId(skill.endpoint.serverId ?? ""); setMcpToolName(skill.endpoint.toolName ?? ""); } }, [skill.endpoint]);
  async function submitModelRoute() {
    setModelBusy(true); setModelAnswer(null);
    try { setModelAnswer(await onAskModel(modelPrompt)); } catch { /* Parent renders the actual route error. */ }
    finally { setModelBusy(false); }
  }
  return <article className="rounded-panel border border-line p-3" data-skill-id={skill.id}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><h4 className="font-semibold">{skill.name}</h4><span className="rounded-full border border-line px-2 py-0.5 text-xs">{skill.health.replaceAll("_", " ")}</span><span className="rounded-full border border-line px-2 py-0.5 text-xs text-muted">{skill.risk}</span>{skill.reviewStatus !== "accepted" && <span className="text-xs text-amber-200">{skill.reviewStatus}</span>}</div><p className="mt-1 text-sm">{skill.description}</p><p className="mt-1 text-xs text-muted">{skill.platform} · {category} · {skill.subcategory} · {skill.endpoint.kind === "link" ? "link only" : skill.endpoint.kind === "native" ? `native: ${skill.endpoint.adapterId}` : skill.endpoint.kind === "mcp" ? `MCP: ${skill.endpoint.serverId ?? "not bound"} / ${skill.endpoint.toolName ?? "not bound"}` : "HTTP adapter not registered"}</p><p className="mt-1 text-xs text-muted">Cost: {skill.costPerCall.amount === null ? "unknown" : `$${skill.costPerCall.amount} ${skill.costPerCall.basis}`} · rate limit: {skill.rateLimit.requestsPerMinute === null ? "unknown" : `${skill.rateLimit.requestsPerMinute}/min`} · verified: {skill.lastVerifiedAt ? new Date(skill.lastVerifiedAt).toLocaleString() : "not verified"}</p></div>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={skill.enabled} disabled={busy || skill.reviewStatus !== "accepted"} onChange={(event) => onSave({ enabled: event.target.checked })} />Enabled</label>
    </div>
    <div className="mt-3 grid gap-2 md:grid-cols-2"><label className="grid gap-1 text-xs text-muted">Primary category<select aria-label={`Category for ${skill.name}`} className={field} value={skill.category} disabled={busy} onChange={(event) => onSave({ category: event.target.value as SkillCategoryId, secondaryCategories: skill.secondaryCategories.filter((id) => id !== event.target.value) })}>{SKILL_CATEGORIES.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label className="grid gap-1 text-xs text-muted">Secondary categories<select multiple aria-label={`Secondary categories for ${skill.name}`} className={`${field} min-h-28`} value={skill.secondaryCategories} disabled={busy} onChange={(event) => onSave({ secondaryCategories: Array.from(event.currentTarget.selectedOptions, (option) => option.value as SkillCategoryId).filter((id) => id !== skill.category) })}>{SKILL_CATEGORIES.filter((item) => item.id !== skill.category).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><span>Select with Ctrl or Command to choose more than one.</span></label><div className="grid gap-1 text-xs text-muted">Preferred model (stored only; category routing is not active yet)<div className="flex gap-2"><input className={`${field} min-w-0 flex-1`} value={preferredModel} onChange={(event) => setPreferredModel(event.target.value)} maxLength={120} aria-label={`Preferred model for ${skill.name}`} placeholder="Auto" /><button type="button" disabled={busy} className={field} onClick={() => onSave({ modelRoute: { preferredModel: preferredModel.trim() || null, useRecoveredFreeModelFallback: true } })}>Save</button></div><span className="text-xs">Fallback remains the recovered free model; a stored name does not authorize a provider call.</span></div>{skill.endpoint.kind !== "native" && <div className="grid gap-1 text-xs text-muted">Bind an existing owner MCP tool<input aria-label={`MCP server ID for ${skill.name}`} className={field} value={mcpServerId} onChange={(event) => setMcpServerId(event.target.value)} placeholder="Exact owner MCP server ID" maxLength={100} /><input className={field} aria-label={`MCP tool name for ${skill.name}`} value={mcpToolName} onChange={(event) => setMcpToolName(event.target.value)} placeholder="Exact MCP tool name" maxLength={100} /><p>Use an existing owner registry ID and exact tool name; the server verifies the live registry listing.</p><button type="button" className={field} disabled={busy || !mcpServerId.trim() || !mcpToolName.trim() || skill.reviewStatus !== "accepted"} onClick={() => onBindMcp(mcpServerId.trim(), mcpToolName.trim())}>Bind validated tool</button></div>}<div className="grid gap-1 text-xs text-muted">Permission scopes (not implied by enable){skill.permissionScope.length ? skill.permissionScope.map((scope) => <button key={scope} type="button" disabled={busy} className="min-h-11 rounded-panel border border-line px-3 text-left text-sm text-text" onClick={() => onGrant(scope, !granted.includes(scope))}>{granted.includes(scope) ? `Revoke ${scope}` : `Grant ${scope}`}</button>) : <span className="py-2 text-sm">None declared</span>}</div></div>
    <div className="mt-3 rounded-panel border border-line p-3"><label className="grid gap-1 text-sm font-medium">Ask this skill's free model route<textarea className={`${field} min-h-24 resize-y`} value={modelPrompt} onChange={(event) => setModelPrompt(event.target.value)} maxLength={4000} placeholder={`What should the ${skill.name} model help you reason about?`} /></label><p className="mt-2 text-xs text-muted">Uses this owner's listed OpenRouter free model preference or a listed free fallback. Tool definitions are disabled for this response: no MCP, research, local tool, linked API, or browser action is offered.</p><button type="button" disabled={busy || modelBusy || !modelPrompt.trim() || !skill.enabled || skill.reviewStatus !== "accepted"} className={`${field} mt-2`} onClick={() => void submitModelRoute()}>{modelBusy ? "Waiting for confirmed response…" : "Ask model"}</button>{modelAnswer && <div className="mt-3 rounded-panel border border-line p-3" role="status"><p className="text-xs text-muted">Reported route: {modelAnswer.model} · {modelAnswer.recovered ? "recovered free fallback" : modelAnswer.source}</p><p className="mt-2 whitespace-pre-wrap text-sm">{modelAnswer.text}</p></div>}</div>
    <div className="mt-2 flex flex-wrap gap-3">{skill.sourceUrls.slice(0, 3).map((url) => <a key={url} className="break-all text-xs text-accent underline" href={url} target="_blank" rel="noreferrer">Source</a>)}{skill.requiredCredentials.length > 0 && <span className="text-xs text-muted">Credential names: {skill.requiredCredentials.join(", ")} (values never shown)</span>}</div>
  </article>;
}
