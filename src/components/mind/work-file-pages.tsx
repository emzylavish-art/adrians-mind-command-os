import { useEffect, useId, useMemo, useRef, useState } from "react";

type WorkspaceFile = { path: string; bytes: number };
type Target = { workspace: string; cwd?: string };
type Kind = "list" | "search";
type PageResult = Target & { files?: WorkspaceFile[]; matches?: { path: string }[]; truncated?: boolean; nextCursor?: string; total?: number };
type PageState = { scope: string; scopeToken?: object; query: string; rows: WorkspaceFile[]; target: Target; cursor?: string; cursors: string[]; note: string; canContinue: boolean };
export class WorkFilePageError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable = true) { super(message); this.retryable = retryable; }
}

type RequestPage = (kind: Kind, cursor?: string, query?: string, target?: Target) => Promise<PageResult | null>;

export function validateWorkPage(kind: Kind, input: PageResult | null, previous?: PageState): { page?: PageState; error?: string; retryable?: boolean } {
  if (!input || typeof input.workspace !== "string" || !input.workspace || (input.cwd !== undefined && typeof input.cwd !== "string")) return { error: "The page could not be confirmed. Previous results were kept." };
  if (previous && (input.workspace !== previous.target.workspace || (input.cwd ?? "") !== (previous.target.cwd ?? ""))) return { error: "The returned page belongs to a different workspace. Previous results were kept; check the workspace before browsing again.", retryable: false };
  const values = kind === "list" ? input.files : input.matches;
  if (!Array.isArray(values) || values.some(row => !row || typeof row.path !== "string" || !row.path || (kind === "list" && (typeof (row as WorkspaceFile).bytes !== "number" || !Number.isFinite((row as WorkspaceFile).bytes) || (row as WorkspaceFile).bytes < 0)))) return { error: "The returned page is incomplete. Previous results were kept." };
  if ((input.truncated !== undefined && typeof input.truncated !== "boolean") || (input.nextCursor !== undefined && (typeof input.nextCursor !== "string" || !input.nextCursor))) return { error: "The continuation information is invalid. Previous results were kept." };
  const cursor = input.nextCursor;
  if (previous && cursor && previous.cursors.includes(cursor)) return { error: "The server repeated a continuation cursor. Previous results were kept; browse again to refresh.", retryable: false };
  const rows = values.map(row => ({ path: row.path, bytes: kind === "list" ? (row as WorkspaceFile).bytes : 0 }));
  const merged = new Map((previous?.rows ?? []).map(row => [row.path, row]));
  let duplicates = 0;
  for (const row of rows) { if (merged.has(row.path)) duplicates++; else merged.set(row.path, row); }
  const unboundPath = input.workspace !== "hosted" && !input.cwd;
  const canContinue = Boolean(cursor && input.truncated !== false && !unboundPath);
  const note = cursor && unboundPath ? "The runtime did not identify a workspace path, so another page cannot be requested safely."
    : input.truncated === true && !cursor ? "This is a limited page, but the server supplied no continuation."
    : canContinue ? "More results were reported. Load another page to see them."
      : input.truncated === false ? "No further page was reported; workspace contents may change."
        : "The response did not confirm whether more results exist.";
  return { page: { scope: "", query: "", rows: [...merged.values()], target: { workspace: input.workspace, cwd: input.cwd }, cursor, cursors: [...(previous?.cursors ?? []), ...(cursor ? [cursor] : [])], canContinue, note: duplicates ? `${note} ${duplicates} duplicate path${duplicates === 1 ? " was" : "s were"} omitted; refresh if the workspace changed.` : note } };
}

export function useWorkFilePages(scope: string, request: RequestPage) {
  const token = useRef({ scope });
  if (token.current.scope !== scope) token.current = { scope };
  const mounted = useRef(false);
  const [queryState, setQueryState] = useState({ token: token.current, value: "" });
  const queryRef = useRef({ token: token.current, value: "" });
  if (queryRef.current.token !== token.current) queryRef.current = { token: token.current, value: "" };
  const query = queryState.token === token.current ? queryState.value : "";
  const [listing, setListing] = useState<PageState>();
  const [search, setSearch] = useState<PageState>();
  const [noticeState, setNoticeState] = useState<{ token: object; message: string; kind: Kind; more: boolean; retryable: boolean }>();
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);
  const sequence = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const currentListing = listing?.scopeToken === token.current ? listing : undefined;
  const currentSearch = search?.scopeToken === token.current && search.query === query ? search : undefined;

  function changeQuery(value: string) {
    queryRef.current = { token: token.current, value };
    setQueryState({ token: token.current, value });
    setNoticeState(undefined);
  }
  async function load(kind: Kind, more = false): Promise<boolean> {
    if (flight.current || !mounted.current) return false;
    const snapshot = token.current, querySnapshot = queryRef.current, searchText = querySnapshot.value;
    const previous = kind === "list" ? currentListing : currentSearch;
    if (kind === "search" && !searchText.trim()) return false;
    if (more && (!previous || !previous.canContinue || !previous.cursor || (noticeState?.token === token.current && !noticeState.retryable))) return false;
    const generation = ++sequence.current;
    const current = () => mounted.current && token.current === snapshot && sequence.current === generation && (kind !== "search" || queryRef.current === querySnapshot);
    flight.current = true;
    setBusy(true);
    setNoticeState(undefined);
    try {
      const response = await request(kind, more ? previous?.cursor : undefined, kind === "search" ? searchText : undefined, more ? previous?.target : undefined);
      if (!current()) return false;
      const result = validateWorkPage(kind, response, more ? previous : undefined);
      if (!result.page) { setNoticeState({ token: snapshot, message: result.error || "The page could not be confirmed.", kind, more, retryable: result.retryable !== false }); return false; }
      const page = { ...result.page, scope: snapshot.scope, scopeToken: snapshot, query: kind === "search" ? searchText : "" };
      if (kind === "list") setListing(page); else setSearch(page);
      return true;
    } catch (error) {
      if (current()) setNoticeState({ token: snapshot, message: error instanceof WorkFilePageError ? `${error.message} Previous results were kept.` : "The page could not be loaded. Previous results were kept.", kind, more, retryable: !(error instanceof WorkFilePageError) || error.retryable });
      return false;
    } finally {
      flight.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const notice = noticeState?.token === token.current ? noticeState.message : "";
  const retry = noticeState?.token === token.current && noticeState.retryable ? () => load(noticeState.kind, noticeState.more) : undefined;
  const continuationBlocked = noticeState?.token === token.current && !noticeState.retryable;
  return { query, changeQuery, listing: currentListing, search: currentSearch, notice, retry, continuationBlocked, busy, load };
}

/** Quote each path so line breaks inside a filename cannot forge another row. */
export function formatLoadedPaths(rows: readonly { path: string }[]): string {
  return rows.map(row => JSON.stringify(row.path)).join("\n");
}

export function WorkFilePageControls({ pages, onOpen }: { pages: ReturnType<typeof useWorkFilePages>; onOpen: (path: string, target: Target) => void }) {
  const [view, setView] = useState<Kind>("list");
  const [filter, setFilter] = useState("");
  const [shown, setShown] = useState(30);
  const [download, setDownload] = useState<{ source: Kind; text: string } | null>(null);
  const [downloadError, setDownloadError] = useState("");
  const inputId = useId();
  const textId = useId();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const activeView = view === "list" && !pages.listing && pages.search ? "search" : view;
  const page = activeView === "list" ? pages.listing : pages.search;
  const needle = filter.trim().toLocaleLowerCase();
  const filtered = useMemo(() => (page?.rows ?? []).filter(row => !needle || row.path.toLocaleLowerCase().includes(needle)), [page, needle]);
  const paths = formatLoadedPaths(filtered);

  function chooseView(next: Kind) {
    setView(next);
    setFilter("");
    setShown(30);
    setDownload(null);
    setDownloadError("");
  }

  function requestDownload() {
    if (!filtered.length) return;
    let url: string | undefined;
    let link: HTMLAnchorElement | undefined;
    try {
      url = URL.createObjectURL(new Blob([paths], { type: "text/plain;charset=utf-8" }));
      link = document.createElement("a");
      link.href = url;
      link.download = activeView === "list" ? "work-loaded-files.txt" : "work-loaded-matches.txt";
      document.body.appendChild(link);
      link.click();
      setDownload({ source: activeView, text: paths });
      setDownloadError("");
    } catch {
      setDownload(null);
      setDownloadError("The path-list download could not be requested. Select the paths below to copy them manually.");
    } finally {
      link?.remove();
      if (url) {
        const createdUrl = url;
        window.setTimeout(() => URL.revokeObjectURL(createdUrl), 1000);
      }
    }
  }

  return <section className="space-y-3 rounded-panel border border-line p-3 text-sm" aria-label="Workspace file pages">
    <p className="text-xs text-muted">These results belong to the reported workspace. Loaded paths are not a live or necessarily complete listing.</p>
    <div className="flex flex-wrap gap-2" role="group" aria-label="Loaded result type">
      <button type="button" className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-50" disabled={!pages.listing} aria-pressed={activeView === "list" && Boolean(page)} onClick={() => chooseView("list")}>Listed files ({pages.listing?.rows.length ?? 0})</button>
      <button type="button" className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-50" disabled={!pages.search} aria-pressed={activeView === "search" && Boolean(page)} onClick={() => chooseView("search")}>Search matches ({pages.search?.rows.length ?? 0})</button>
    </div>
    {pages.busy && <p role="status" className="text-xs text-muted">
      Loading a page. Previously loaded results remain visible until a new page is confirmed.
    </p>}
    {pages.notice && <div role="status" className="space-y-1">
      <p>{pages.notice}</p>
      {pages.retry && <button type="button" className="min-h-11 underline disabled:opacity-50" disabled={pages.busy} onClick={() => void pages.retry?.()}>Retry failed page</button>}
    </div>}
    {!page ? <p className="text-muted">Browse or search a workspace to review its reported paths here.</p> : <>
      <p className="break-all text-xs text-muted">Reported workspace: {page.target.workspace}{page.target.cwd ? ` · ${page.target.cwd}` : " · path not reported"}.</p>
      {activeView === "search" && <p className="break-words text-xs text-muted">Search: {page.query}</p>}
      <p className="text-xs text-muted">{page.rows.length} loaded paths. {page.note}</p>
      <div className="flex flex-wrap gap-2">
        {page.canContinue && <button type="button" className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-50" disabled={pages.busy || pages.continuationBlocked} onClick={() => void pages.load(activeView, true)}>{activeView === "list" ? "Load more files" : "Load more matches"}</button>}
        <button type="button" className="min-h-11 rounded-panel border border-line px-3 disabled:opacity-50" disabled={pages.busy} onClick={() => void pages.load(activeView)}>{activeView === "list" ? "Refresh listing" : "Repeat search"}</button>
      </div>
      <p className="text-xs text-muted">Refreshing starts at the first page. The loaded results stay available if the request fails.</p>
      <label htmlFor={inputId} className="block text-xs text-muted">Filter loaded paths only</label>
      <div className="flex gap-2">
        <input id={inputId} type="search" value={filter} onChange={event => { setFilter(event.target.value); setShown(30); setDownloadError(""); }} className="min-h-11 min-w-0 flex-1 rounded-panel border border-line bg-bg px-3 text-fg" />
        {filter && <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => { setFilter(""); setShown(30); setDownloadError(""); }}>Clear filter</button>}
      </div>
      <p className="text-xs text-muted" aria-live="polite">{filtered.length} matching loaded {filtered.length === 1 ? "path" : "paths"}. This filter does not search unloaded pages.</p>
      {filtered.length ? <ul className="max-h-64 space-y-1 overflow-auto">
        {filtered.slice(0, shown).map(row => <li key={row.path}><button type="button" className="min-h-11 max-w-full break-all text-left underline disabled:opacity-50" disabled={pages.busy} onClick={() => onOpen(row.path, page.target)}>{row.path}</button></li>)}
      </ul> : <p>No loaded paths match this filter.</p>}
      {shown < filtered.length && <button type="button" className="min-h-11 underline" onClick={() => setShown(count => count + 30)}>Show more loaded paths ({filtered.length - shown} remaining)</button>}
      {filtered.length > 0 && <details>
        <summary className="min-h-11 cursor-pointer">Select or download matching loaded paths</summary>
        <p className="text-xs text-muted">This contains one JSON-quoted path per line for all matching loaded paths, not file contents or unloaded results. Sharing can expose workspace names.</p>
        <label htmlFor={textId} className="mt-2 block text-xs font-semibold">Matching loaded paths</label>
        <textarea id={textId} ref={textRef} value={paths} readOnly rows={4} className="mt-1 w-full rounded-panel border border-line bg-bg p-2 text-fg" />
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => { textRef.current?.focus(); textRef.current?.select(); }}>Select paths</button>
          <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={requestDownload}>Download path list</button>
        </div>
        {(downloadError || download) && <p role="status" className="mt-2 text-xs">{downloadError || (download?.source === activeView && download.text === paths ? "Path-list download requested. Check your browser downloads." : "A previous path-list download was requested; the displayed paths have since changed.")}</p>}
      </details>}
    </>}
  </section>;
}
