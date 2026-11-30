import { useEffect, useState, type ReactNode } from "react";
import { readConnectorRegistryPage } from "@/lib/mind/server";
import { apiCategoryNames, curatedConnectors, directoryMatches, groupApiListings, normalizeDirectoryQuery, parseApiDirectory, publisherConnectors, registryPageAdvance, type ApiListing, type DirectoryModelName, type DirectoryOauthName, type RemoteListing } from "@/lib/mind/connector-directory";

type BrowseMode = "All" | "Featured" | "MCP servers" | "API directory";
type RemoteSetup = (label: string, url: string) => void;
const pageSize = 12;

function BrandImage({ src }: { src: string }) {
  const [failed, setFailed] = useState("");
  if (!src || src === failed) return <span className="w-9 shrink-0 text-center text-[10px] leading-tight text-muted">No logo</span>;
  return <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" width={36} height={36}
    className="size-9 shrink-0 rounded-lg bg-white object-contain p-1" onError={() => setFailed(src)} />;
}

function RemoteResults({ query, choose }: { query: string; choose?: RemoteSetup }) {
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
        const page = await readConnectorRegistryPage({ data: { query, cursor } });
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
  }, [query, cursor, attempt, pageIndex, trail]);
  function navigate(index: number, nextCursor?: string) {
    if (nextCursor !== undefined) setTrail(previous => [...previous.slice(0, pageIndex + 1), nextCursor]);
    setItems([]); setNext(""); setState("loading"); setPageIndex(index);
  }
  return <div className="space-y-2">
    <p className="text-xs text-muted">Official MCP Registry · Page {pageIndex + 1} · {items.length.toLocaleString()} results. Only this page is rendered. Listings are not proof of authorization or working tools.</p>
    {items.map(item => <details key={item.id} className="rounded-panel border border-line p-3">
      <summary className="cursor-pointer"><span className="inline-flex max-w-[95%] items-center gap-3 align-middle"><BrandImage src={item.logo} /><span className="min-w-0"><strong className="block break-words">{item.title}</strong><span className="block text-xs text-muted">{item.endpoints.length ? "Review connection setup" : "Publisher setup required"}</span></span></span></summary>
      <div className="mt-2 space-y-2 break-words text-sm">
        <p className="break-all text-xs text-muted">{item.id}</p>
        {item.description && <p>{item.description}</p>}
        {item.website && <a href={item.website} target="_blank" rel="noreferrer" className="inline-block py-2 text-accent">Publisher information ↗</a>}
        {item.endpoints.length > 0 && choose ? item.endpoints.map(url => <button key={url} type="button" className="block min-h-11 w-full rounded-panel border border-line px-3 text-left" onClick={() => choose(item.title, url)}>Set up endpoint <span className="block break-all text-xs text-muted">{url}</span></button>) :
          <p className="text-xs text-muted">See the publisher’s installation requirements.</p>}
      </div>
    </details>)}
    {state === "loading" && <p role="status" className="text-sm text-muted">Loading servers…</p>}
    {state === "error" && <p role="status" className="text-sm">The registry could not be loaded. <button type="button" className="min-h-11 text-accent" onClick={() => { setState("loading"); setAttempt(n => n + 1); }}>Retry</button></p>}
    {state === "stalled" && <p role="status" className="text-sm">The registry repeated a page cursor. The full catalog could not be verified. <button type="button" className="min-h-11 text-accent" onClick={() => { setTrail([""]); navigate(0); setAttempt(n => n + 1); }}>Restart registry paging</button></p>}
    {state === "ready" && items.length === 0 && <p className="text-sm text-muted">No active servers on the loaded pages.</p>}
    <div className="flex flex-wrap gap-2">{pageIndex > 0 && <button type="button" disabled={state === "loading"} className="min-h-11 rounded-panel border border-line px-3" onClick={() => navigate(pageIndex - 1)}>Previous page</button>}{state === "ready" && next && <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => navigate(pageIndex + 1, next)}>Next page of servers</button>}</div>
  </div>;
}

function ApiResults({ query }: { query: string }) {
  const [rows, setRows] = useState<ApiListing[]>([]);
  const [omitted, setOmitted] = useState(0);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [category, setCategory] = useState("");
  const [paging, setPaging] = useState({ query, category, limit: pageSize });
  const limit = paging.query === query && paging.category === category ? paging.limit : pageSize;
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void fetch("/catalog/apis.json", { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const data = parseApiDirectory(await response.json());
      if (active) { setRows(data.items); setOmitted(data.omitted); }
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; controller.abort(); };
  }, [retry]);
  const categories = [...new Set(rows.flatMap(item => apiCategoryNames(item.category)))].sort();
  const matches = rows.filter(item => (!category || apiCategoryNames(item.category).includes(category)) && directoryMatches(query, item.id, item.title, item.category));
  const groups = groupApiListings(matches);
  if (failed) return <button type="button" className="min-h-11 text-accent" onClick={() => {setFailed(false); setRetry(n => n + 1);}}>Retry loading API directory</button>;
  if (!rows.length) return <p role="status">Loading API directory…</p>;
  return <div className="space-y-3">
    <label className="flex flex-wrap items-center gap-2 text-sm">API category
      <select className="min-h-11 max-w-full rounded-panel border border-line bg-surface px-3" value={category} onChange={event => setCategory(event.target.value)}>
        <option value="">All categories</option>
        {categories.map(name => <option key={name} value={name}>{name}</option>)}
      </select>
    </label>
    <p role="status" className="text-sm text-muted">{groups.length.toLocaleString()} matching publisher domains · {matches.length.toLocaleString()} of {rows.length.toLocaleString()} API specifications from APIs.guru. An API contract is a discovery entry, not a working connection.</p>
    {omitted > 0 && <p role="status" className="text-xs text-muted">{omitted} invalid or duplicate catalog entries were omitted.</p>}
    {!groups.length && <p className="text-sm text-muted">No API publisher matches this search and category.</p>}
    {groups.slice(0, limit).map(group => <details key={group.domain} className="rounded-panel border border-line p-3">
      <summary className="cursor-pointer"><span className="inline-flex max-w-[95%] items-center gap-3 align-middle"><BrandImage src={group.logo} /><span className="min-w-0"><strong className="block break-words">{group.domain}</strong><span className="block text-xs text-muted">{group.specifications.length} {group.specifications.length === 1 ? "API specification" : "API specifications"} · Adapter required</span></span></span></summary>
      <div className="mt-2 grid gap-2">{group.specifications.map(item => <a key={item.id} href={item.specification} target="_blank" rel="noreferrer" className="block rounded-panel border border-line px-3 py-2 text-sm break-words"><strong>{item.title}</strong><span className="block text-xs text-muted break-all">{item.id} · View API contract ↗</span></a>)}</div>
    </details>)}
    {groups.length > limit && <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setPaging({ query, category, limit: limit + pageSize })}>Show more APIs</button>}
  </div>;
}

const categories = ["All", "Communication", "Productivity", "Developer", "Creativity", "AI models"] as const;
function featuredCategory(title: string) {
  if (title === "Gmail") return "Communication";
  if (["Notion", "Google Drive", "Google Calendar"].includes(title)) return "Productivity";
  if (["OpenAI API", "Gemini", "OpenRouter", "Nemotron", "Claude", "Grok"].includes(title)) return "AI models";
  if (title === "YouTube") return "Creativity";
  return "Developer";
}
function modelSetupName(name: string): DirectoryModelName | null {
  if (name === "OpenAI API") return "OpenAI";
  return ["Gemini", "OpenRouter", "Nemotron", "Claude", "Grok"].includes(name) ? name as DirectoryModelName : null;
}
function isNativeOauth(name: string): name is DirectoryOauthName {
  return ["Vercel", "GitHub", "Notion", "Gmail", "Google Drive", "Google Calendar", "YouTube"].includes(name);
}
export function ConnectorDirectory({ query, choose, openProvider, oauthAction }: { query: string; choose?: RemoteSetup; openProvider: (name: DirectoryModelName) => void; oauthAction: (name: DirectoryOauthName) => ReactNode }) {
  const [mode, setMode] = useState<BrowseMode>("All");
  const [category, setCategory] = useState<(typeof categories)[number]>("All");
  const needle = normalizeDirectoryQuery(query);
  const featured = curatedConnectors.filter(item => (category === "All" || category === featuredCategory(item.title)) && directoryMatches(needle, item.title, item.keywords, item.description));
  const publishers = publisherConnectors.filter(item => (category === "All" || category === item.category) && directoryMatches(needle, item.title, item.keywords, item.description));
  return <section className="intelligence-group space-y-4" aria-label="Connector directory">
    <header><h3>Browse connections</h3><p className="mt-1 text-sm text-muted">Discover apps, MCP servers and API contracts. Connect supported services with your own account.</p></header>
    <div className="flex flex-wrap gap-2" role="group" aria-label="Browse connector sources">
      {(["All", "Featured", "MCP servers", "API directory"] as const).map(source => <button key={source} type="button" aria-pressed={mode === source}
        className={`min-h-11 rounded-full border border-line px-3 text-sm ${mode === source ? "bg-accent font-semibold text-accent-ink" : ""}`} onClick={() => setMode(source)}>{source}</button>)}
    </div>
    {(mode === "Featured" || mode === "All") && <section className="space-y-3" aria-label="Featured connections">
      <h4 className="font-semibold">Featured apps</h4>
      <div role="group" aria-label="App categories" className="flex gap-2 overflow-x-auto pb-1">
        {categories.map(name => <button type="button" key={name} aria-pressed={category === name} className={`min-h-11 shrink-0 rounded-full border border-line px-3 text-sm ${category === name ? "bg-accent text-accent-ink" : ""}`} onClick={() => setCategory(name)}>{name}</button>)}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {featured.map(item => <article key={item.title} className="flex min-w-0 items-start gap-3 rounded-panel border border-line p-3">
          <BrandImage src={`/brand/logos/${item.logo}.svg`} />
          <div className="min-w-0 flex-1"><h4 className="font-semibold">{item.title}</h4><p className="mt-1 text-sm text-muted">{item.description}</p>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 text-sm">
              {item.endpoint && choose && <button className="min-h-11 font-semibold text-accent" type="button" onClick={() => choose(item.title, item.endpoint)}>Set up connection</button>}
              {modelSetupName(item.title) && <button className="min-h-11 font-semibold text-accent" type="button" onClick={() => { const name = modelSetupName(item.title); if (name) openProvider(name); }}>Set up API key</button>}
              {isNativeOauth(item.title) && oauthAction(item.title)}
              <a href={item.website} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-accent">Provider guide ↗</a>
            </div>
          </div>
        </article>)}
        {publishers.map(item => <article key={item.title} className="flex min-w-0 items-start gap-3 rounded-panel border border-line p-3">
          <BrandImage src={item.logo} /><div className="min-w-0 flex-1"><h4 className="font-semibold">{item.title}</h4><p className="mt-1 text-sm text-muted">{item.description}</p>
          <p className="mt-1 text-xs">Provider OAuth adapter required in Adrian</p>
          <details className="mt-1 text-sm"><summary className="min-h-11 cursor-pointer py-3 text-accent">View setup</summary><p className="break-all text-xs text-muted">{item.endpoint}</p><a className="inline-flex min-h-11 items-center text-accent" href={item.website} target="_blank" rel="noreferrer">Official setup guide ↗</a></details></div>
        </article>)}
      </div>
      {!featured.length && !publishers.length && <p className="text-sm text-muted">No featured apps match. The broader directories can contain additional entries.</p>}
    </section>}
    {(mode === "MCP servers" || mode === "All") && <section className="space-y-2" aria-label="Discover MCP servers"><h4 className="font-semibold">MCP servers</h4>{needle.length > 0 && needle.length < 3 ? <p className="text-sm text-muted">Enter at least three characters to search the MCP Registry.</p> : <RemoteResults key={needle} query={needle} choose={choose} />}</section>}
    {(mode === "API directory" || mode === "All") && <section className="space-y-2" aria-label="Discover API specifications"><h4 className="font-semibold">API directory</h4><ApiResults query={query} /></section>}
  </section>;
}
