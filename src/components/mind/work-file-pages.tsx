import { useEffect, useRef, useState } from "react";

type WorkspaceFile = { path: string; bytes: number };
type Target = { workspace: string; cwd?: string };
type Kind = "list" | "search";
type PageResult = Target & { files?: WorkspaceFile[]; matches?: { path: string }[]; truncated?: boolean; nextCursor?: string; total?: number };
type PageState = { scope: string; scopeToken?: object; query: string; rows: WorkspaceFile[]; target: Target; cursor?: string; cursors: string[]; note: string; canContinue: boolean };
export class WorkFilePageError extends Error {}

type RequestPage = (kind: Kind, cursor?: string, query?: string, target?: Target) => Promise<PageResult | null>;

export function validateWorkPage(kind: Kind, input: PageResult | null, previous?: PageState): { page?: PageState; error?: string } {
  if (!input || typeof input.workspace !== "string" || !input.workspace || (input.cwd !== undefined && typeof input.cwd !== "string")) return { error: "The page could not be confirmed. Previous results were kept." };
  if (previous && (input.workspace !== previous.target.workspace || (input.cwd ?? "") !== (previous.target.cwd ?? ""))) return { error: "The returned page belongs to a different workspace. Previous results were kept." };
  const values = kind === "list" ? input.files : input.matches;
  if (!Array.isArray(values) || values.some(row => !row || typeof row.path !== "string" || !row.path || (kind === "list" && (typeof (row as WorkspaceFile).bytes !== "number" || !Number.isFinite((row as WorkspaceFile).bytes) || (row as WorkspaceFile).bytes < 0)))) return { error: "The returned page is incomplete. Previous results were kept." };
  if ((input.truncated !== undefined && typeof input.truncated !== "boolean") || (input.nextCursor !== undefined && (typeof input.nextCursor !== "string" || !input.nextCursor))) return { error: "The continuation information is invalid. Previous results were kept." };
  const cursor = input.nextCursor;
  if (previous && cursor && previous.cursors.includes(cursor)) return { error: "The server repeated a continuation cursor. Previous results were kept; browse again to refresh." };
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
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);
  const sequence = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const currentListing = listing?.scopeToken === token.current ? listing : undefined;
  const currentSearch = search?.scopeToken === token.current && search.query === query ? search : undefined;

  function changeQuery(value: string) {
    queryRef.current = { token: token.current, value };
    setQueryState({ token: token.current, value });
    setNotice("");
  }
  async function load(kind: Kind, more = false): Promise<boolean> {
    if (flight.current || !mounted.current) return false;
    const snapshot = token.current, querySnapshot = queryRef.current, searchText = querySnapshot.value;
    const previous = kind === "list" ? currentListing : currentSearch;
    if (kind === "search" && !searchText.trim()) return false;
    if (more && (!previous || !previous.canContinue || !previous.cursor)) return false;
    const generation = ++sequence.current;
    const current = () => mounted.current && token.current === snapshot && sequence.current === generation && (kind !== "search" || queryRef.current === querySnapshot);
    flight.current = true;
    setBusy(true);
    setNotice("");
    try {
      const response = await request(kind, more ? previous?.cursor : undefined, kind === "search" ? searchText : undefined, more ? previous?.target : undefined);
      if (!current()) return false;
      const result = validateWorkPage(kind, response, more ? previous : undefined);
      if (!result.page) { setNotice(result.error || "The page could not be confirmed."); return false; }
      const page = { ...result.page, scope: snapshot.scope, scopeToken: snapshot, query: kind === "search" ? searchText : "" };
      if (kind === "list") setListing(page); else setSearch(page);
      return true;
    } catch (error) {
      if (current()) setNotice(error instanceof WorkFilePageError ? `${error.message} Previous results were kept.` : "The page could not be loaded. Previous results were kept.");
      return false;
    } finally {
      flight.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return { query, changeQuery, listing: currentListing, search: currentSearch, notice, busy, load };
}

export function WorkFilePageControls({ pages }: { pages: ReturnType<typeof useWorkFilePages> }) {
  return <section className="space-y-2 rounded-panel border border-line p-3 text-sm" aria-label="Workspace file pages">
    <p className="text-xs text-muted">These results are limited to the workspace reported by the selected runtime. A listing is not a live snapshot.</p>
    {pages.listing && <div><p>{pages.listing.rows.length} listed files. {pages.listing.note}</p>
      {pages.listing.canContinue && <button type="button" className="min-h-11 underline" disabled={pages.busy} onClick={() => void pages.load("list", true)}>Load more files</button>}
    </div>}
    {pages.search && <div><p>{pages.search.rows.length} matching paths for “{pages.search.query}”. {pages.search.note}</p>
      {pages.search.canContinue && <button type="button" className="min-h-11 underline" disabled={pages.busy} onClick={() => void pages.load("search", true)}>Load more matches</button>}
    </div>}
    {pages.notice && <p role="status">{pages.notice}</p>}
  </section>;
}
