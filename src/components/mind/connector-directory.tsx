import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { catalogPage, filterComponents, type ComponentRecord } from "@/lib/mind/component-catalog";
import { readApiDiscoveryCatalog, readComponentDiscoveryCatalog, readConnectorRegistryPage, searchPublicIntegrationPackages } from "@/lib/mind/server";
import { ApiContractSetup } from "./api-contract-setup";
import { apiCategoryNames, curatedConnectors, directoryMatches, directorySetupMethod, groupApiListings, normalizeDirectoryQuery, publisherConnectors, registryPageAdvance, officialFaviconUrl, componentPublisherImage, type ApiListing, type DirectoryModelName, type DirectoryOauthName, type RemoteListing } from "@/lib/mind/connector-directory";

type BrowseMode = "All" | "Featured" | "MCP servers" | "New & updated" | "API directory" | "Component library" | "Public packages";
type RemoteSetup = (label: string, url: string) => void;
const pageSize = 12;

function BrandImage({ src, label }: { src: string; label?: string }) {
  const [failed, setFailed] = useState("");
  if (!src || src === failed) return <span className="connector-brand-mark connector-brand-mark-missing" aria-label={label ? `${label} logo unavailable` : "Publisher logo unavailable"} />;
  return <span className="connector-brand-mark"><img src={src} alt={label ? `${label} logo` : "Publisher logo"} loading="lazy" referrerPolicy="no-referrer" width={40} height={40} onError={() => setFailed(src)} /></span>;
}

function RemoteResults({ query, choose, updatedSince }: { query: string; choose?: RemoteSetup; updatedSince?: string }) {
  const [trail, setTrail] = useState<string[]>([""]);
  const [pageIndex, setPageIndex] = useState(0);
  const cursor = trail[pageIndex] ?? "";
  const [next, setNext] = useState("");
  const [items, setItems] = useState<RemoteListing[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error" | "stalled">("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let mounted = true;
    const delay = window.setTimeout(async () => {
      try {
        const page = await readConnectorRegistryPage({ data: { query, cursor, updatedSince } });
        if (!page.ok) throw new Error(page.error);
        if (!mounted) return;
        setItems([...new Map(page.items.map(item => [item.id, item])).values()]);
        const advance = registryPageAdvance(cursor, page.cursor, trail.slice(0, pageIndex + 1));
        setNext(advance.cursor);
        setState(advance.repeated ? "stalled" : "ready");
      } catch {
        if (mounted) setState("error");
      }
    }, 350);
    return () => { mounted = false; window.clearTimeout(delay); };
  }, [query, cursor, attempt, pageIndex, trail, updatedSince]);
  function navigate(index: number, nextCursor?: string) {
    if (nextCursor !== undefined) setTrail(previous => [...previous.slice(0, pageIndex + 1), nextCursor]);
    setItems([]); setNext(""); setState("loading"); setPageIndex(index);
  }
  return <div className="space-y-2">
    <p className="text-xs text-muted">Official MCP Registry · Page {pageIndex + 1} · {items.length.toLocaleString()} results{updatedSince ? " · updated since " + new Date(updatedSince).toLocaleDateString() : " · latest version"}</p>
    {items.map(item => <details key={item.id} className="rounded-panel border border-line p-3">
      <summary className="cursor-pointer"><span className="inline-flex max-w-[95%] items-center gap-3 align-middle"><BrandImage src={item.logo} label={item.title} /><span className="min-w-0"><strong className="block break-words">{item.title}</strong><span className="block text-xs text-muted">{item.endpoints.length ? "Review connection setup" : "Publisher setup required"}</span></span></span></summary>
      <div className="mt-2 space-y-2 break-words text-sm">
        <p className="break-all text-xs text-muted">{item.id}</p>
        {item.description && <p>{item.description}</p>}
        {item.accountUrl && <a href={item.accountUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-semibold text-accent" data-testid="publisher-account-link">Create account / Sign in ↗</a>}
        {item.website && <a href={item.website} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-accent">Open publisher site ↗</a>}
        {item.repository && <a href={item.repository} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-accent" data-testid="publisher-source-link">View source on GitHub ↗</a>}
        {!item.accountUrl && item.website && <p className="text-xs text-muted">The registry does not publish a dedicated sign-in URL for this server. Use the official publisher site to sign in or create an account before completing setup here.</p>}
        {item.endpoints.length > 0 && choose ? item.endpoints.map(url => <button key={url} type="button" className="block min-h-11 w-full rounded-panel border border-line px-3 text-left" onClick={() => choose(item.title, url)}>Set up endpoint <span className="block break-all text-xs text-muted">{url}</span></button>) :
          <div className="space-y-1">{choose && <button type="button" className="min-h-11 font-semibold text-accent" aria-label={`Connect ${item.title}`} onClick={() => choose(item.title, "")}>Connect manually</button>}<p className="text-xs text-muted">Manual MCP setup requires a compatible HTTPS MCP endpoint and optional bearer token; it does not replace a provider’s required OAuth app or local installation.</p></div>}
      </div>
    </details>)}
    {state === "loading" && <p role="status" className="text-sm text-muted">Loading servers…</p>}
    {state === "error" && <p role="status" className="text-sm">The registry could not be loaded. <button type="button" className="min-h-11 text-accent" onClick={() => { setState("loading"); setAttempt(n => n + 1); }}>Retry</button></p>}
    {state === "stalled" && <p role="status" className="text-sm">The registry repeated a page cursor. The full catalog could not be verified. <button type="button" className="min-h-11 text-accent" onClick={() => { setTrail([""]); navigate(0); setAttempt(n => n + 1); }}>Restart registry paging</button></p>}
    {state === "ready" && items.length === 0 && <p className="text-sm text-muted">No active servers on the loaded pages.</p>}
    <div className="flex flex-wrap gap-2">{pageIndex > 0 && <button type="button" disabled={state === "loading"} className="min-h-11 rounded-panel border border-line px-3" onClick={() => navigate(pageIndex - 1)}>Previous page</button>}{state === "ready" && next && <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => navigate(pageIndex + 1, next)}>Next page of servers</button>}</div>
  </div>;
}

function PageControls({page,pageCount,onPage}: {page:number;pageCount:number;onPage:(next:number)=>void}) {
  return pageCount > 1 ? <nav aria-label="Catalog pages" className="flex flex-wrap items-center justify-between gap-2">
    <button type="button" disabled={page===0} className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-40" onClick={()=>onPage(page-1)}>Previous</button>
    <span className="text-xs text-muted">Page {page+1} of {pageCount}</span>
    <button type="button" disabled={page+1>=pageCount} className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-40" onClick={()=>onPage(page+1)}>Next</button>
  </nav> : null;
}
type NpmPackageRow = { name: string; version: string; description: string; keywords: string[]; npmUrl: string; repositoryUrl: string | null };
function NpmPackageResults({query}:{query:string}) {
  const deferredQuery = useDeferredValue(query.trim());
  const [items,setItems] = useState<NpmPackageRow[]>([]);
  const [total,setTotal] = useState(0);
  const [hasMore,setHasMore] = useState(false);
  const [error,setError] = useState("");
  const [loading,setLoading] = useState(false);
  const [offset,setOffset] = useState(0);
  useEffect(()=>{
    let active=true;
    const timer=window.setTimeout(()=>{
      if(deferredQuery.length<2){
        setItems([]);setTotal(0);setHasMore(false);setError("");setLoading(false);return;
      }
      setLoading(true);setError("");
      void searchPublicIntegrationPackages({data:{query:deferredQuery,offset:0}}).then(result=>{
        if(!active)return;
        if(!result.ok)throw new Error(result.error);
        setItems(result.items);setTotal(result.total);setHasMore(result.hasMore);setOffset(result.items.length);
      }).catch(error=>{
        if(active)setError(error instanceof Error?error.message:"The public NPM package index is unavailable.");
      }).finally(()=>{if(active)setLoading(false)});
    },350);
    return ()=>{active=false;window.clearTimeout(timer)};
  },[deferredQuery]);
  async function loadMore(){
    if(loading||!hasMore||deferredQuery.length<2)return;
    setLoading(true);setError("");
    try{
      const result=await searchPublicIntegrationPackages({data:{query:deferredQuery,offset}});
      if(!result.ok)throw new Error(result.error);
      setItems(previous=>[...previous,...result.items]);setTotal(result.total);setHasMore(result.hasMore);setOffset(offset+result.items.length);
    }catch(error){
      setError(error instanceof Error?error.message:"The NPM package index is unavailable.");
    }finally{setLoading(false)}
  }
  if(deferredQuery.length<2)return <p className="text-sm text-muted">Enter at least two characters to search the live public NPM package registry.</p>;
  return <section className="space-y-3" aria-label="Public NPM package discoveries">
    <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm text-muted">{items.length.toLocaleString()} of {total.toLocaleString()} package matches · public NPM metadata · unreviewed discoveries</p></div>
    {error&&<p role="status" className="text-xs text-muted">{error}</p>}
    {loading&&!items.length?<p role="status" className="text-sm text-muted">Searching public package metadata…</p>:null}
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {items.map(item=><article key={item.name+"@"+item.version} className="min-w-0 rounded-xl border border-line p-3">
        <div className="flex items-start justify-between gap-2"><div className="min-w-0"><h5 className="break-all font-medium">{item.name}</h5><p className="text-xs text-muted">v{item.version} · NPM package · review required</p></div><span className="shrink-0 rounded-full border border-line px-2 py-1 text-[11px] text-muted">Unreviewed</span></div>
        {item.description&&<p className="mt-2 line-clamp-3 text-sm text-muted">{item.description}</p>}
        {item.keywords.length>0&&<p className="mt-2 text-xs text-muted">{item.keywords.slice(0,6).join(" · ")}</p>}
        <div className="mt-3 flex flex-wrap gap-3 text-xs"><a href={item.npmUrl} target="_blank" rel="noopener noreferrer" className="min-h-9 text-accent underline underline-offset-4">NPM package</a>{item.repositoryUrl&&<a href={item.repositoryUrl} target="_blank" rel="noopener noreferrer" className="min-h-9 text-accent underline underline-offset-4">Source repository</a>}</div>
      </article>)}
    </div>
    {hasMore&&<button type="button" disabled={loading} onClick={()=>void loadMore()} className="min-h-11 rounded-panel border border-line px-3 text-sm">{loading?"Loading…":"Load more public packages"}</button>}
    <p className="text-xs text-muted">Metadata only. Search results are not installed, authenticated, verified or executable from Adrian's Mind OS.</p>
  </section>;
}

function ComponentResults({query,choose,openProvider,oauthAction}: {query:string;choose?:RemoteSetup;openProvider:(name:DirectoryModelName)=>void;oauthAction:(name:DirectoryOauthName)=>ReactNode}) {
  const [catalog,setCatalog] = useState<{commit:string;tree:string;entries:ComponentRecord[]}|null>(null);
  const [sourceState,setSourceState] = useState<{status:"live"|"cached"|"bundled";checkedAt:string;warning?:string}|null>(null);
  const [error,setError] = useState("");
  const [retry,setRetry] = useState(0);
  const lastRefreshAt=useRef(Date.now());
  const refreshNow=()=>{lastRefreshAt.current=Date.now();setRetry(value=>value+1);};
  useEffect(()=>{
    const check=()=>{
      if(document.visibilityState!=="visible"||Date.now()-lastRefreshAt.current<6*60*60_000)return;
      lastRefreshAt.current=Date.now();
      setRetry(value=>value+1);
    };
    const timer=window.setInterval(check,60_000);
    document.addEventListener("visibilitychange",check);
    return ()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",check);};
  },[]);
  const [category,setCategory] = useState("");
  const [supportedOnly,setSupportedOnly] = useState(false);
  const [paging,setPaging] = useState({query,category,supportedOnly,page:0});
  const deferredQuery = useDeferredValue(query);
  useEffect(()=>{
    let active = true;
    setError("");
    void readComponentDiscoveryCatalog({data:{refresh:retry>0}}).then(result=>{
      if(!active)return;
      if(!result.ok)throw new Error(result.error);
      lastRefreshAt.current=Date.now();
      setCatalog(result.catalog);
      setSourceState({status:result.status,checkedAt:result.checkedAt,warning:result.warning});
    }).catch(error=>{if(active){lastRefreshAt.current=Date.now();setError(error instanceof Error?error.message:"The live component catalog is unavailable.")}});
    return ()=>{active=false};
  },[retry]);
  const categories = useMemo(()=>[...new Set(catalog?.entries.map(row=>row.category)||[])].sort(),[catalog]);
  const matches = useMemo(()=>filterComponents(catalog?.entries||[],deferredQuery,category,supportedOnly),[catalog,deferredQuery,category,supportedOnly]);
  const page = catalogPage(matches,paging.query===deferredQuery&&paging.category===category&&paging.supportedOnly===supportedOnly?paging.page:0);
  if(error&&!catalog)return <p role="status" className="text-sm text-muted">The component catalog could not be loaded: {error} <button type="button" className="min-h-11 text-accent" onClick={refreshNow}>Retry live catalog</button></p>;
  if(!catalog)return <p role="status" className="text-sm text-muted">Loading source-backed component library…</p>;
  return <div className="space-y-3 min-w-0">
    {error&&<p role="status" className="text-xs text-muted">Refresh failed; the previously loaded catalog remains available. {error}</p>}
    <div className="flex flex-wrap items-center justify-between gap-2"><p role="status" className="text-sm text-muted">{matches.length.toLocaleString()} of {catalog.entries.length.toLocaleString()} component packages · {sourceState?.status==="live"?"Live source":sourceState?.status==="cached"?"Cached source":"Bundled fallback"} · checked {sourceState?new Date(sourceState.checkedAt).toLocaleString():"unknown"}</p><button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={refreshNow}>Refresh catalog</button></div>
    {sourceState?.warning&&<p role="status" className="text-xs text-muted">Live refresh could not be completed. Showing the last verified catalog snapshot: {sourceState.warning}</p>}
    <label className="flex flex-wrap items-center gap-2 text-sm">Component category <select className="min-h-11 max-w-full rounded-panel border border-line bg-surface px-3" value={category} onChange={event=>setCategory(event.target.value)}><option value="">All categories</option>{categories.map(name=><option key={name}>{name}</option>)}</select></label>
    <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={supportedOnly} onChange={event=>{setSupportedOnly(event.target.checked);setPaging({query:deferredQuery,category,supportedOnly:event.target.checked,page:0});}}/>Show only supported native setups</label>
    {!matches.length && <p className="text-sm text-muted">No matching component packages.</p>}
    <div className="connector-catalog-grid">{page.items.map(row=><article key={row.slug} className="connector-catalog-card min-w-0 flex items-start gap-3">
      <BrandImage src={row.logo || componentPublisherImage(row.sourceUrl)} label={row.title}/><div className="min-w-0 flex-1"><h5 className="font-semibold break-words">{row.title}</h5><p className="text-xs text-muted break-all">{row.slug} · {row.category}</p>
      {row.description&&<p className="mt-1 text-sm text-muted">{row.description}</p>}
      <p className="mt-1 text-xs text-muted">{row.setup?"Native setup available · component code not installed":"Discovery only · adapter and authorization required"}</p>
      {row.setup?.kind==="oauth"&&oauthAction(row.setup.name)}
      {row.setup?.kind==="provider"&&<button type="button" className="min-h-11 text-sm font-semibold text-accent" onClick={()=>{if(row.setup?.kind==="provider")openProvider(row.setup.name)}}>Set up API key</button>}
      {row.setup?.kind==="remote"&&choose&&<button type="button" className="min-h-11 text-sm font-semibold text-accent" onClick={()=>{if(row.setup?.kind==="remote")choose(row.setup.name,row.setup.endpoint)}}>Set up connection</button>}
      {!row.setup&&choose&&<button type="button" className="min-h-11 text-sm font-semibold text-accent" aria-label={`Connect ${row.title}`} onClick={()=>choose(row.title,"")}>Connect manually</button>}
      <a href={row.sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-sm text-accent">View component source ↗</a></div>
    </article>)}</div>
    <PageControls page={page.page} pageCount={page.pageCount} onPage={next=>setPaging({query:deferredQuery,category,supportedOnly,page:next})}/>
    <details className="text-xs text-muted"><summary>Catalog provenance</summary>Public Pipedream repository · pinned source commit {catalog.commit} · metadata only; no external component code imported or executed. <a className="text-accent" href="https://pipedream.com/apps" target="_blank" rel="noopener noreferrer">Publisher directory ↗</a></details>
  </div>;
}
function ApiGroup({group}: {group: ReturnType<typeof groupApiListings>[number]}) {
  const [open,setOpen]=useState(false);
  const [number,setNumber]=useState(0);
  const page=catalogPage(group.specifications,number);
  return <details className="rounded-panel border border-line p-3 min-w-0" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer"><span className="inline-flex max-w-[95%] items-center gap-3 align-middle"><BrandImage src={group.logo || officialFaviconUrl(group.domain)} label={group.domain}/><span className="min-w-0"><strong className="block break-words">{group.domain}</strong><span className="block text-xs text-muted">{group.specifications.length} {group.specifications.length===1?"API specification":"API specifications"} · Adapter required</span></span></span></summary>
    {open&&<div className="mt-2 grid gap-2">{page.items.map(item=><ApiContractSetup key={item.id} item={item}/>)}<PageControls page={page.page} pageCount={page.pageCount} onPage={setNumber}/></div>}
  </details>;
}

function ApiResults({ query }: { query: string }) {
  const [rows, setRows] = useState<ApiListing[]>([]);
  const [omitted, setOmitted] = useState(0);
  const [sourceState,setSourceState] = useState<{status:"live"|"cached"|"bundled";checkedAt:string;warning?:string}|null>(null);
  const [failed, setFailed] = useState("");
  const [retry, setRetry] = useState(0);
  const lastRefreshAt=useRef(Date.now());
  const refreshNow=()=>{lastRefreshAt.current=Date.now();setRetry(value=>value+1);};
  useEffect(()=>{
    const check=()=>{
      if(document.visibilityState!=="visible"||Date.now()-lastRefreshAt.current<6*60*60_000)return;
      lastRefreshAt.current=Date.now();
      setRetry(value=>value+1);
    };
    const timer=window.setInterval(check,60_000);
    document.addEventListener("visibilitychange",check);
    return ()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",check);};
  },[]);
  const [category, setCategory] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [paging,setPaging]=useState({query,category,page:0});
  useEffect(() => {
    let active = true;
    setFailed("");
    void readApiDiscoveryCatalog({data:{refresh:retry>0}}).then(result=>{
      if(!active)return;
      if(!result.ok)throw new Error(result.error);
      lastRefreshAt.current=Date.now();
      setRows(result.catalog.items);
      setOmitted(result.catalog.omitted);
      setSourceState({status:result.status,checkedAt:result.checkedAt,warning:result.warning});
    }).catch(error=>{if(active){lastRefreshAt.current=Date.now();setFailed(error instanceof Error?error.message:"The live API directory is unavailable.")}});
    return () => { active = false; };
  }, [retry]);
  const categories=useMemo(()=>[...new Set(rows.flatMap(item=>apiCategoryNames(item.category)))].sort(),[rows]);
  const matches=useMemo(()=>rows.filter(item=>(!category||apiCategoryNames(item.category).includes(category))&&directoryMatches(deferredQuery,item.id,item.title,item.category,item.description||"",item.version||"")),[rows,category,deferredQuery]);
  const groups=useMemo(()=>groupApiListings(matches),[matches]);
  const page=catalogPage(groups,paging.query===deferredQuery&&paging.category===category?paging.page:0,pageSize);
  if (failed&&!rows.length) return <p role="status" className="text-sm text-muted">The API directory could not be loaded: {failed} <button type="button" className="min-h-11 text-accent" onClick={() => {setFailed("");refreshNow();}}>Retry live catalog</button></p>;
  if (!rows.length) return <p role="status">Loading API directory…</p>;
  return <div className="space-y-3">
    {failed&&<p role="status" className="text-xs text-muted">Refresh failed; the last loaded API catalog remains available. {failed}</p>}
    <label className="flex flex-wrap items-center gap-2 text-sm">API category
      <select className="min-h-11 max-w-full rounded-panel border border-line bg-surface px-3" value={category} onChange={event => setCategory(event.target.value)}>
        <option value="">All categories</option>
        {categories.map(name => <option key={name} value={name}>{name}</option>)}
      </select>
    </label>
    <div className="flex flex-wrap items-center justify-between gap-2"><p role="status" className="text-sm text-muted">{groups.length.toLocaleString()} publishers · {matches.length.toLocaleString()} of {rows.length.toLocaleString()} API contracts · {sourceState?.status==="live"?"Live source":sourceState?.status==="cached"?"Cached source":"Bundled fallback"} · checked {sourceState?new Date(sourceState.checkedAt).toLocaleString():"unknown"}</p><button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={()=>{setFailed("");refreshNow()}}>Refresh API index</button></div>
    {sourceState?.warning&&<p role="status" className="text-xs text-muted">Live refresh could not be completed. Showing the last verified API snapshot: {sourceState.warning}</p>}
    {omitted > 0 && <p role="status" className="text-xs text-muted">{omitted} invalid or duplicate catalog entries were omitted.</p>}
    {!groups.length && <p className="text-sm text-muted">No API publisher matches this search and category.</p>}
    {page.items.map(group=><ApiGroup key={group.domain} group={group}/>)}
    <PageControls page={page.page} pageCount={page.pageCount} onPage={next=>setPaging({query:deferredQuery,category,page:next})}/>
  </div>;
}

const categories = ["All", "Communication", "Productivity", "Developer", "Creativity", "AI models", "Browser automation", "Marketing", "Commerce", "Finance", "Analytics"] as const;
function featuredCategory(title: string) {
  if (title === "Gmail") return "Communication";
  if (["Notion", "Google Drive", "Google Calendar"].includes(title)) return "Productivity";
  if (["OpenAI API", "Gemini", "OpenRouter", "Nemotron", "Claude", "Grok", "Groq"].includes(title)) return "AI models";
  if (["Hyperbrowser", "Browserless"].includes(title)) return "Browser automation";
  if (title === "YouTube") return "Creativity";
  return "Developer";
}

export function ConnectorDirectory({ query, choose, openProvider, oauthAction }: { query: string; choose?: RemoteSetup; openProvider: (name: DirectoryModelName) => void; oauthAction: (name: DirectoryOauthName) => ReactNode }) {
  const [mode, setMode] = useState<BrowseMode>("Featured");
  const [category, setCategory] = useState<(typeof categories)[number]>("All");
  const updatedSince = useMemo(() => new Date(Date.now() - 7*24*60*60_000).toISOString(), []);
  useEffect(() => { setMode(query.trim() ? "All" : "Featured"); }, [query]);
  const needle = normalizeDirectoryQuery(query);
  const featured = curatedConnectors.filter(item => (category === "All" || category === featuredCategory(item.title)) && directoryMatches(needle, item.title, item.keywords, item.description));
  const featuredTitles = new Set(featured.map(item => item.title.toLowerCase()));
  const publishers = publisherConnectors.filter(item => !featuredTitles.has(item.title.toLowerCase()) && (category === "All" || category === item.category) && directoryMatches(needle, item.title, item.keywords, item.description));
  return <section className="intelligence-group min-w-0 space-y-4 connector-directory-viewport" aria-label="Connector directory">
    <header className="space-y-2">
      <div><h3>Integration marketplace</h3><p className="mt-1 max-w-3xl text-sm text-muted">Discover integrations across providers and public registries. Listings are discovery records; saved connection state, authentication and callable tools are checked separately.</p></div>
      <div className="integration-source-chips" aria-label="Search sources">
        <span>Publisher directory</span><span>MCP Registry</span><span>OpenAPI catalog</span><span>Pipedream components</span><span>NPM packages</span>
      </div>
    </header>
    <section className="rounded-panel border border-line bg-surface p-3" aria-label="Skill Forge tools">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h4 className="font-semibold">Skill Forge</h4><p className="mt-1 text-sm text-muted">Browse Adrian’s categorized skills, review harvested tools, and manage owner permissions separately from connector discovery.</p></div><a className="inline-flex min-h-11 items-center rounded-panel border border-line px-3 text-sm font-semibold text-accent" href="/?section=skills">Open Skills control center</a></div>
    </section>
    <div className="integration-source-tabs flex min-w-0 flex-wrap items-center gap-2 pb-1" role="group" aria-label="Browse connector sources">
      {(["All", "Featured", "MCP servers", "New & updated", "API directory", "Component library", "Public packages"] as const).map(source => <button key={source} type="button" aria-pressed={mode === source}
        className={`min-w-0 min-h-11 whitespace-normal rounded-full border border-line px-3 py-2 text-center text-sm ${mode === source ? "bg-accent font-semibold text-accent-ink" : ""}`} onClick={() => setMode(source)}>{source}</button>)}
    </div>
    {(mode === "Featured" || mode === "All") && <section className="space-y-3" aria-label="Featured connections">
      <h4 className="font-semibold">Featured apps</h4>
      <div role="group" aria-label="App categories" className="integration-category-rail flex min-w-0 flex-wrap items-center gap-2 pb-1">
        {categories.map(name => <button type="button" key={name} aria-pressed={category === name} className={`min-w-0 min-h-11 whitespace-normal rounded-full border border-line px-3 py-2 text-center text-sm ${category === name ? "bg-accent text-accent-ink" : ""}`} onClick={() => setCategory(name)}>{name}</button>)}
      </div>
      <div className="connector-catalog-grid">
        {featured.map(item => <article key={`featured-${item.title}`} className="connector-catalog-card flex min-w-0 flex-col items-start gap-3">
          <BrandImage src={item.logo.startsWith("https://") ? item.logo : `/brand/logos/${item.logo}.svg`} label={item.title} />
          <div className="min-w-0 flex-1"><h4 className="font-semibold">{item.title}</h4><p className="mt-1 text-sm text-muted">{item.description}</p>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 text-sm">
              {(() => { const setup = directorySetupMethod(item.title, item.endpoint); return setup.kind === "mcp" && choose
                ? <button className="min-h-11 font-semibold text-accent" type="button" onClick={() => choose(item.title, setup.endpoint || "")}>{setup.endpoint ? "Set up connection" : "Connect manually"}</button>
                : setup.kind === "provider" ? <button className="min-h-11 font-semibold text-accent" type="button" onClick={() => openProvider(setup.name)}>Connect API</button>
                : setup.kind === "oauth" ? oauthAction(setup.name) : null; })()}
              <details className="text-xs text-muted"><summary className="min-h-11 cursor-pointer py-3">Account and provider links</summary>{"accountUrl" in item && typeof item.accountUrl === "string" && item.accountUrl.length > 0 && <a href={item.accountUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-semibold text-accent">Create account / Sign in ↗</a>}<a href={item.website} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-accent">Provider guide ↗</a></details>
            </div>
          </div>
        </article>)}
        {publishers.map(item => <article key={`publisher-${item.title}`} className="connector-catalog-card flex min-w-0 items-start gap-3">
          <BrandImage src={item.logo} label={item.title} /><div className="min-w-0 flex-1"><h4 className="font-semibold">{item.title}</h4><p className="mt-1 text-sm text-muted">{item.description}</p>
          <p className="mt-1 text-xs text-muted">{item.endpoint ? "Published endpoint · provider authorization may still be required" : "Manual setup requires a compatible HTTPS MCP endpoint; OAuth-only services need a native adapter."}</p>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            {(() => { const setup = directorySetupMethod(item.title, item.endpoint); return setup.kind === "oauth" ? oauthAction(setup.name) : choose ? <button type="button" className="min-h-11 font-semibold text-accent" aria-label={`Connect ${item.title}`} onClick={() => choose(item.title, item.endpoint)}>Connect</button> : null; })()}
            {item.accountUrl && <a className="inline-flex min-h-11 items-center font-semibold text-accent" href={item.accountUrl} target="_blank" rel="noopener noreferrer">Create account / Sign in ↗</a>}
            {item.website && <a className="inline-flex min-h-11 items-center text-accent" href={item.website} target="_blank" rel="noopener noreferrer">Open publisher site ↗</a>}
            {item.repository && <a className="inline-flex min-h-11 items-center text-accent" href={item.repository} target="_blank" rel="noopener noreferrer">View source on GitHub ↗</a>}
          </div>
          <details className="mt-1 text-sm"><summary className="min-h-11 cursor-pointer py-3 text-accent">View setup details</summary>{item.endpoint && <p className="break-all text-xs text-muted">{item.endpoint}</p>}{item.repository && <p className="break-all text-xs text-muted">Source: {item.repository}</p>}<p className="text-xs text-muted">Account sign-in and tool authorization are separate from discovering this listing. Mind OS will show tools only after a successful connection and handshake.</p></details></div>
        </article>)}
      </div>
      {!featured.length && !publishers.length && <p className="text-sm text-muted">No featured apps match. The broader directories can contain additional entries.</p>}
    </section>}
    {(mode === "MCP servers" || mode === "All") && <section className="space-y-2" aria-label="Discover MCP servers"><h4 className="font-semibold">MCP servers</h4><p className="text-xs text-muted">The public MCP Registry search matches server names. Use API descriptions and component metadata below for broader capability searches.</p>{needle.length > 0 && needle.length < 3 ? <p className="text-sm text-muted">Enter at least three characters to search the MCP Registry.</p> : <RemoteResults key={needle} query={needle} choose={choose} />}</section>}
    {mode === "New & updated" && <section className="space-y-2" aria-label="Recently updated MCP servers">
      <h4 className="font-semibold">New and updated MCP servers</h4>
      <p className="text-sm text-muted">Live updates from the official MCP Registry. New or changed listings are shown here automatically; discovery does not mean the server is connected.</p>
      {needle.length>0&&needle.length<3?<p className="text-sm text-muted">Enter at least three characters to filter updated server names.</p>:<RemoteResults key={"updated-"+needle} query={needle} choose={choose} updatedSince={updatedSince} />}
    </section>}
    {(mode === "API directory" || mode === "All") && <section className="space-y-2" aria-label="Discover API specifications"><h4 className="font-semibold">API directory</h4><ApiResults query={query} /></section>}
    {(mode === "Component library" || mode === "All") && <section className="space-y-2" aria-label="Discover source components"><h4 className="font-semibold">Component library</h4><ComponentResults query={query} choose={choose} openProvider={openProvider} oauthAction={oauthAction}/></section>}
    {(mode === "Public packages" || (mode === "All" && needle.length >= 2)) && <section className="space-y-2" aria-label="Search public packages"><h4 className="font-semibold">Public package registry</h4><NpmPackageResults query={needle}/></section>}
  </section>;
}
