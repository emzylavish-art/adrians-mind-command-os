import { useEffect, useId, useRef, useState } from "react";
import { getBearerToken } from "@/lib/auth/client";
import { useAccountPreferences } from "@/components/mind/account-preferences-context";
import { PLUGIN_SELECTION_KEY, pluginReadiness, readPluginSelections, type PluginSelection, type PluginConnectionEvidence, type KimiPluginCard } from "@/lib/mind/plugin-catalog";
import { componentPublisherImage } from "@/lib/mind/connector-directory";

const CURATED = [
  { id: "superpowers", name: "Superpowers", mark: "Sp", image: "", color: "#d97757", description: "Planning, debugging, and delivery instructions.", kind: "instructions" as const, href: "https://github.com/obra/superpowers" },
  { id: "vercel-plugin", name: "Vercel", mark: "Vc", image: "/brand/logos/vercel.svg", color: "#111111", description: "Development and deployment guidance; no deployment adapter is installed here.", kind: "instructions" as const, href: "https://github.com/vercel/vercel-plugin" },
  { id: "modern-web-guidance", name: "Web guidance", mark: "Wb", image: "", color: "#1a73e8", description: "Web platform and browser instructions.", kind: "instructions" as const, href: "https://github.com/GoogleChrome/modern-web-guidance" },
  { id: "cloudbase", name: "CloudBase", mark: "Cb", image: "", color: "#00a4ff", description: "MCP integration requiring a separately configured connection.", kind: "mcp" as const, href: "https://github.com/TencentCloudBase/CloudBase-AI-Toolkit" },
] as const;
function PluginLogo({ image, source, label }: { image?: string; source?: string; label: string }) {
  const [failed, setFailed] = useState(false);
  const src = image || componentPublisherImage(source);
  if (!src || failed) return <span role="img" className="service-mark connector-brand-mark-missing shrink-0" aria-label={`${label} publisher logo unavailable`} />;
  return <img className="service-mark shrink-0 rounded-lg bg-white object-contain p-1" src={src} alt={`${label} logo`} width={36} height={36} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}
const PLUGIN_TABS = ["added", "official", "curated", "custom"] as const;
const PLUGIN_GROUPS = ["All", "Guidance", "Connected tools"] as const;
type SavedConnection = PluginConnectionEvidence & { label: string; host: string };
function pluginGroup(kind: "instructions" | "mcp") {
  return kind === "mcp" ? "Connected tools" : "Guidance";
}

export function KimiDeviceConnect() {
  const storage = useAccountPreferences();
  const tabId = useId();
  const [notice, setNotice] = useState("Catalogue bookmarks, instruction sets, and executable connections have separate readiness states.");
  const [mcpUrl, setMcpUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<PluginSelection[]>([]);
  const [connections, setConnections] = useState<SavedConnection[]>([]);
  const [binding, setBinding] = useState("");
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const curatedTab = useRef<HTMLButtonElement>(null);
  const [tab, setTab] = useState<(typeof PLUGIN_TABS)[number]>("curated");
  const [group, setGroup] = useState<(typeof PLUGIN_GROUPS)[number]>("All");
  const [official,setOfficial]=useState<KimiPluginCard[]>([]);
  const [officialState,setOfficialState]=useState("idle");
  const [officialQuery,setOfficialQuery]=useState("");
  const [officialPage,setOfficialPage]=useState(0);
  const [officialRetry,setOfficialRetry]=useState(0);

  async function authed(path: string, action?: Record<string, unknown>) {
    const token = getBearerToken();
    const response = await fetch(path, { method: action ? "POST" : "GET", credentials: "include", cache: "no-store", headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(action ? { "content-type": "application/json" } : {}) }, ...(action ? { body: JSON.stringify(action) } : {}) });
    const body = await response.json();
    if (!response.ok || body?.ok !== true) throw new Error(typeof body?.error === "string" ? body.error : "The connection request could not complete.");
    return body;
  }
  async function refreshConnections() {
    const body = await authed("/api/mind/mcp/servers?view=saved");
    setConnections(Array.isArray(body.servers) ? body.servers : []);
    setLoadedAt(new Date().toISOString());
  }
  useEffect(() => {
    try { setAdded(readPluginSelections(storage.getItem(PLUGIN_SELECTION_KEY))); }
    catch { setNotice("Account plugin preferences could not be read. No integration was enabled."); }
    let active = true;
    void authed("/api/mind/mcp/servers?view=saved").then(body => { if (active) { setConnections(Array.isArray(body.servers) ? body.servers : []); setLoadedAt(new Date().toISOString()); } }).catch(() => { if (active) setConnections([]); });
    return () => { active = false; };
  }, [storage]);

  useEffect(()=>{
    if(tab!=="official")return;
    let current=true;const controller=new AbortController();
    setOfficial([]);setOfficialState("loading");setOfficialPage(0);
    const token=getBearerToken();
    void fetch("/api/mind/kimi/providers?view=kimi",{credentials:"include",cache:"no-store",signal:controller.signal,headers:{accept:"application/json",...(token?{authorization:`Bearer ${token}`}:{})}})
      .then(async response=>{const body=await response.json();if(!current)return;if(!response.ok||body.ok!==true||body.pluginError){setOfficialState(typeof body.pluginError==="string"?body.pluginError:"Kimi catalogue unavailable.");return}if(body.state!=="connected"){setOfficialState("Connect Kimi Code to browse its account catalogue.");return}setOfficial(Array.isArray(body.plugins)?body.plugins:[]);setOfficialState("ready");})
      .catch(()=>{if(current)setOfficialState("Kimi catalogue unavailable.");});
    return()=>{current=false;controller.abort()};
  },[tab,storage,officialRetry]);

  function remember(next: PluginSelection[]) {
    storage.setItem(PLUGIN_SELECTION_KEY, JSON.stringify(next));
    setAdded(next);
  }
  function addPlugin(plugin: (typeof CURATED)[number]) {
    try {
      if (!added.some(item => item.id === plugin.id)) remember([...added, { id: plugin.id, enabled: true }]);
      if (plugin.kind === "mcp") { setBinding(plugin.id); setTab("custom"); setNotice(`${plugin.name} added to this account's catalogue. Select or configure its connection; nothing is operational yet.`); }
      else { setTab("added"); setNotice(`${plugin.name} bookmarked. Open its source to review instructions, then use Skills for explicit activation. External software was not installed.`); }
    } catch { setNotice("The catalogue change could not be saved. Existing selections were preserved."); }
  }
  async function manage(selection: PluginSelection, action: "disable" | "enable" | "remove") {
    if (busy) return;
    setBusy(true);
    try {
      if (selection.connectionId) {
        // Disable/remove in the catalogue also disables the bound account registry
        // entry. Existing dispatch gates re-read that entry before any call.
        await authed("/api/mind/mcp/servers", { action: "toggle", id: selection.connectionId, enabled: action === "enable" });
      }
      remember(action === "remove" ? added.filter(item => item.id !== selection.id) : added.map(item => item.id === selection.id ? { ...item, enabled: action === "enable" } : item));
      await refreshConnections().catch(() => setConnections([]));
      setNotice(action === "remove" ? "Catalogue entry removed. Its bound Adrian connection was disabled when present. External software and provider authorization were not uninstalled or revoked." : action === "disable" ? "Disabled for future Adrian actions. The connection configuration remains saved." : "Enabled for consideration. Readiness still depends on current connection capabilities.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Plugin management did not complete."); }
    finally { setBusy(false); }
  }
  async function saveMcp() {
    if (!mcpUrl.trim() || busy) return;
    setBusy(true);
    try {
      const plugin = CURATED.find(item => item.id === binding);
      const body = await authed("/api/mind/build/providers", { action: "mcp_save", label: plugin?.name || "Custom MCP", url: mcpUrl });
      const connection = body.connection;
      if (binding && typeof connection?.id === "string") remember(added.map(item => item.id === binding ? { ...item, connectionId: connection.id, enabled: true } : item));
      await refreshConnections();
      setNotice(`MCP configuration saved: ${connection?.state || "unchecked"}. ${connection?.error || "Tool metadata is not proof of successful execution."}`);
    } catch (error) { setNotice(error instanceof Error ? error.message : "MCP configuration was not saved."); }
    finally { setBusy(false); }
  }
  function bindExisting(id: string) {
    if (!binding || !connections.some(connection => connection.id === id)) return;
    try { remember(added.map(item => item.id === binding ? { ...item, connectionId: id, enabled: true } : item)); setNotice("Selected the exact account connection. No tool was called and no provider permission was changed."); }
    catch { setNotice("Could not save the selected connection."); }
  }

  return <section className="plugin-catalog rounded-panel border border-line p-3" aria-label="Plugins">
    <h3 className="font-semibold">Plugins</h3>
    <p className="mt-1 text-sm text-muted" role="status">{notice}</p>
    <div className="workspace-tabs mt-3 flex min-w-0 flex-nowrap gap-1 overflow-x-auto pb-1" role="tablist" aria-label="Plugin views" onKeyDown={event => {
      const index = PLUGIN_TABS.indexOf(tab), last = PLUGIN_TABS.length - 1;
      const next = event.key === "ArrowRight" ? (index + 1) % PLUGIN_TABS.length : event.key === "ArrowLeft" ? (index + last) % PLUGIN_TABS.length : event.key === "Home" ? 0 : event.key === "End" ? last : -1;
      if (next < 0) return; event.preventDefault(); setTab(PLUGIN_TABS[next]); event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
    }}>{PLUGIN_TABS.map(item => <button key={item} id={`${tabId}-${item}`} ref={item === "curated" ? curatedTab : undefined} type="button" role="tab" aria-selected={tab === item} aria-controls={`${tabId}-panel`} tabIndex={tab === item ? 0 : -1} onClick={() => setTab(item)} className="min-h-11 shrink-0 rounded-panel border px-3 text-sm capitalize">{item}</button>)}</div>
    {(tab === "added" || tab === "curated") && <nav className="plugin-group-filter mt-3 flex min-w-0 flex-wrap gap-2 pb-1" aria-label="Plugin categories">
      {PLUGIN_GROUPS.map(item => <button key={item} type="button" aria-pressed={group === item} className={`min-h-10 shrink-0 rounded-full border px-3 text-xs font-semibold ${group === item ? "border-accent bg-accent text-accent-ink" : "border-line text-muted"}`} onClick={() => setGroup(item)}>{item}</button>)}
    </nav>}
    <div id={`${tabId}-panel`} role="tabpanel" aria-labelledby={`${tabId}-${tab}`} tabIndex={0}>
      <div className="mt-3 grid gap-2" role="group" aria-label="Adrian plugins">
        {(tab === "added" ? CURATED.filter(plugin => added.some(item => item.id === plugin.id)) : tab === "curated" ? CURATED : []).filter(plugin => group === "All" || pluginGroup(plugin.kind) === group).map(plugin => {
          const selection = added.find(item => item.id === plugin.id);
          const connection = connections.find(item => item.id === selection?.connectionId);
          const readiness = pluginReadiness(plugin.kind, selection, connection);
          return <article key={plugin.id} className="plugin-link">
            <div className="plugin-link__main">
              <PluginLogo image={plugin.image} source={plugin.href} label={plugin.name} />
              <div className="min-w-0"><a className="inline-flex min-h-11 min-w-10 items-center font-semibold underline" href={plugin.href} target="_blank" rel="noopener noreferrer">{plugin.name}</a><p className="text-sm text-muted">{plugin.description}</p><p className="mt-1 text-xs">{readiness.state.replaceAll("_", " ")} · {readiness.detail}</p>
                {connection && <p className="mt-1 text-xs text-muted">Account connection: {connection.label} · {connection.host} · {connection.id}. Metadata loaded {loadedAt ? new Date(loadedAt).toLocaleString() : "not loaded"}.</p>}
                {readiness.capabilities.length > 0 && <details className="mt-2 text-xs"><summary className="min-h-10 cursor-pointer">Capabilities and permissions</summary><ul>{readiness.capabilities.map(capability => <li key={capability.name}>{capability.name}: {capability.permission === "unknown" ? "permissions unclassified; explicit action review required" : capability.permission === "instructions" ? "instruction reference; no tool permission" : `${capability.permission} access; existing action review remains required`}</li>)}</ul></details>}
              </div>
            </div>
            <div className="plugin-link__action flex flex-wrap gap-2">{selection ? <>
              {plugin.kind === "mcp" && <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => { setBinding(plugin.id); setTab("custom"); }}>Configure</button>}
              <button type="button" disabled={busy} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => void manage(selection, selection.enabled ? "disable" : "enable")}>{selection.enabled ? "Disable" : "Enable"}</button>
              <button type="button" disabled={busy} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => void manage(selection, "remove")}>Remove from catalogue</button>
            </> : <button type="button" className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink" onClick={() => addPlugin(plugin)}>{plugin.kind === "instructions" ? "Bookmark" : "Add and configure"}</button>}</div>
          </article>;
        })}
        {(tab === "added" || tab === "curated") && <p className="plugin-catalog__legend text-xs text-muted">Guidance is reviewable reference material. Connected tools are separately authorized MCP services. A card is never treated as live until its readiness state proves it.</p>}
        {tab === "added" && added.length === 0 && <div className="plugin-empty"><p className="text-sm text-muted">No account catalogue entries added yet.</p><button type="button" className="mt-2 min-h-11 rounded-panel border border-line px-3" onClick={() => { setTab("curated"); curatedTab.current?.focus(); }}>Browse curated plugins</button></div>}
      </div>
      {tab==="official"&&<section className="mt-3 space-y-2 min-w-0" aria-label="Kimi official catalogue">
        {officialState==="ready"?(()=>{
          const matches=official.filter(item=>(item.name+" "+item.id+" "+item.description).toLowerCase().includes(officialQuery.toLowerCase().trim()));
          const max=Math.max(0,Math.ceil(matches.length/12)-1),page=Math.min(max,officialPage);
          return <><p className="text-xs text-muted">{matches.length} of {official.length} published plugins · Catalogue only</p><input aria-label="Search official plugins" value={officialQuery} onChange={e=>{setOfficialQuery(e.target.value);setOfficialPage(0)}} className="min-h-11 w-full min-w-0 rounded-panel border border-line bg-bg px-3" placeholder="Search official plugins"/>
          {matches.slice(page*12,page*12+12).map(item=><article className="flex min-w-0 items-start gap-3 rounded-panel border border-line p-3" key={item.id}><PluginLogo source={item.source} label={item.name}/><div className="min-w-0"><strong className="block break-words">{item.name}</strong><p className="text-xs text-muted break-words">{item.description}</p><p className="text-xs text-muted">Catalogue listing only · runtime authorization is separate</p>{item.source&&<a href={item.source} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-accent text-sm">Review source ↗</a>}</div></article>)}
          {!matches.length&&<p className="text-xs text-muted">No matching published plugins.</p>}
          {max>0&&<div className="flex justify-between items-center gap-2"><button className="min-h-11 text-accent" disabled={!page} onClick={()=>setOfficialPage(page-1)}>Previous</button><span className="text-xs">{page+1}/{max+1}</span><button className="min-h-11 text-accent" disabled={page===max} onClick={()=>setOfficialPage(page+1)}>Next</button></div>}</>;
        })():<p role="status" className="text-sm text-muted">{officialState==="loading"?"Loading Kimi catalogue…":officialState} {officialState!=="loading"&&<button type="button" className="min-h-11 text-accent" onClick={()=>setOfficialRetry(n=>n+1)}>Retry</button>}</p>}
      </section>}
      {tab === "custom" && <div className="mt-3 space-y-3">
        <p className="text-sm text-muted">Selected catalogue entry: {CURATED.find(item => item.id === binding)?.name || "independent custom connection"}. Each external tool action requires its existing confirmation. Changing the catalogue never installs external software.</p>
        {binding && <label className="grid gap-1 text-sm">Use an existing account connection<select className="min-h-11 rounded-panel border border-line bg-bg px-3" value={added.find(item => item.id === binding)?.connectionId || ""} onChange={event => bindExisting(event.target.value)}><option value="">Choose the exact connection</option>{connections.map(connection => <option key={connection.id} value={connection.id}>{connection.label} · {connection.host} · {connection.state}</option>)}</select></label>}
        <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void saveMcp(); }}><input id="kimi-mcp-url" aria-label="Custom plugin server URL" value={mcpUrl} onChange={event => setMcpUrl(event.target.value)} placeholder="https://your-mcp.example/mcp" className="min-h-11 min-w-0 flex-1 rounded-panel border border-line bg-bg px-3 text-sm" /><button type="submit" className="min-h-11 rounded-panel border border-line px-3 text-sm" disabled={busy}>Connect MCP</button></form>
        <button type="button" disabled={busy} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => void refreshConnections().then(() => setNotice("Saved connection metadata refreshed. No external tool was executed.")).catch(error => setNotice(error.message))}>Refresh saved connections</button>
      </div>}
    </div>
  </section>;
}
