import { useCallback, useEffect, useRef, useState } from "react";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { focusConnection } from "./focus-connection";
import { refreshCustomConnectionFn, callCustomConnectionFn, listCustomConnectionsFn, saveCustomConnectionFn } from "@/lib/mind/custom-connection-fns";
import type { PublicConnection } from "@/lib/mind/custom-connection";
import { knownBrandLogo } from "@/lib/mind/connector-directory";
import { catalogPage } from "@/lib/mind/component-catalog";
import { missingConfigNotice, reasonCode, safeReason } from "@/lib/mind/mcp/call-contract";
import { normalizeImageDataUrl } from "@/lib/mind/media/data-url";
import { acceptResult, dismissResult, type AttemptView } from "@/components/mind/custom-connection-result";

/** Tools-panel registration for remote MCP and explicit HTTP read/status calls. */
export function CustomConnections({ halted }: { halted: boolean }) {
  const {user}=useCurrentUserState();
  const owner=user?.id;
  const accountScope=owner?JSON.stringify([owner,user?.sessionEpoch??""]):"";
  const scopeRef=useRef(accountScope);scopeRef.current=accountScope;
  const [rows, setRows] = useState<PublicConnection[]>([]);
  const [query,setQuery]=useState("");
  const [pages,setPages]=useState<Record<string,number>>({});
  const [openRows,setOpenRows]=useState<Record<string,boolean>>({});
  const [expandedTool,setExpandedTool]=useState("");
  const [saving,setSaving]=useState(false);
  const [notice, setNotice] = useState("");
  const [label, setLabel] = useState("");
  const [kind, setKind] = useState<"mcp" | "http">("mcp");
  const [url, setUrl] = useState("");
  const [method, setMethod] = useState<"GET" | "POST">("GET");
  const [auth, setAuth] = useState<"none" | "bearer">("none");
  const [token, setToken] = useState("");
  const [fields, setFields] = useState("");
  const [args, setArgs] = useState<Record<string, string>>({});
  const [approved, setApproved] = useState<string | null>(null);
  const [result, setResult] = useState<AttemptView | null>(null);
  const [resultImages, setResultImages] = useState<Array<{ src: string; alt: string }>>([]);
  const activeAttempt = useRef("");

  const reload=useCallback(async()=>{
    const captured=accountScope;if(!captured)return;
    const listed=await listCustomConnectionsFn();
    if(scopeRef.current===captured)setRows(listed.connections);
  },[accountScope]);

  useEffect(()=>{
    setRows([]);setNotice("");setToken("");setLabel("");setUrl("");setFields("");setArgs({});setApproved(null);setResult(null);setSaving(false);setOpenRows({});setPages({});setExpandedTool("");setResultImages([]);activeAttempt.current="";
    if(accountScope)void reload().catch(()=>{if(scopeRef.current===accountScope)setNotice("Saved connections could not be loaded.")});
    return()=>{activeAttempt.current=""};
  },[accountScope,reload]);
  useEffect(()=>{if(halted){setApproved(null);activeAttempt.current="";setResult(null);setResultImages([])}},[halted]);
  const term=query.trim().toLowerCase();
  const shown=rows.filter(row=>!term||[row.label,row.host,...row.operations.map(op=>op.name+" "+op.description)].join(" ").toLowerCase().includes(term));

  return (
    <div className="mt-6 space-y-3 connector-tool-manager">
      <h3 className="font-semibold">Custom connections</h3>
      <p className="text-sm text-muted">Manage your saved API and MCP tools. Review an operation before calling it.</p>
      <details className="rounded-panel border border-line bg-surface"><summary className="cursor-pointer p-3 font-semibold">Add custom connection</summary>
      <p className="px-3 text-xs text-muted">MCP and HTTP require a compatible endpoint. Bearer tokens stay on the server. Gmail is configured separately in Plugins.</p>
      <form
        className="min-w-0 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (halted || !url.trim() || !owner || saving) return;
          const captured=accountScope;
          setSaving(true);
          const credential=auth==="bearer"?token:"";
          setToken("");
          void saveCustomConnectionFn({
            data: {
              expectedOwnerId: owner,
              label,
              kind,
              url,
              method,
              auth,
              token: credential,
              fields: fields.split(",").map((field) => field.trim()).filter(Boolean),
            },
          }).then((saved) => {
            if(scopeRef.current!==captured)return;
            if (!saved.ok) {
              const setup = missingConfigNotice({ text: saved.error });
              setNotice(setup ? setup.copy : safeReason(reasonCode("error"), saved.error));
              return;
            }
            setNotice(`${saved.connection.label} saved. State: ${saved.connection.state}.`);
            setLabel("");
            setUrl("");
            setFields("");
            return reload();
          }).catch(() => {if(scopeRef.current===captured)setNotice("Save outcome could not be verified. Check the saved connections before retrying.");}).finally(()=>{if(scopeRef.current===captured)setSaving(false)});
        }}
      >
        <input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Label" className="min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm" />
        <select aria-label="Connection type" value={kind} onChange={(event) => setKind(event.target.value === "http" ? "http" : "mcp")} className="mt-2 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm">
          <option value="mcp">Remote MCP</option>
          <option value="http">Custom HTTP</option>
        </select>
        {kind === "http" ? (
          <select aria-label="HTTP method" value={method} onChange={(event) => setMethod(event.target.value === "POST" ? "POST" : "GET")} className="mt-2 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm">
            <option value="GET">GET read</option>
            <option value="POST">POST (requires confirm)</option>
          </select>
        ) : null}
        <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com/mcp" className="mt-2 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm" />
        <select aria-label="Authentication" value={auth} onChange={(event) => { setToken(""); setAuth(event.target.value === "bearer" ? "bearer" : "none"); }} className="mt-2 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm">
          <option value="none">No auth</option>
          <option value="bearer">Bearer token on the server</option>
        </select>
        {auth === "bearer" ? <input value={token} onChange={(event) => setToken(event.target.value)} type="password" autoComplete="off" placeholder="Token" className="mt-2 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm" /> : null}
        {kind === "http" ? <input value={fields} onChange={(event) => setFields(event.target.value)} placeholder="Argument names, comma separated" className="mt-2 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm" /> : null}
        <button type="submit" className="mt-3 min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink" disabled={halted || saving || !owner || !url.trim() || (auth==="bearer"&&!token.trim())}>{saving?"Saving…":"Save connection"}</button>
      </form></details>
      {notice ? <p className="text-sm text-muted">{notice}</p> : null}
      <div className="flex flex-wrap items-center gap-2"><input aria-label="Search saved connections and tools" value={query} onChange={event=>{setQuery(event.target.value);setPages({});setApproved(null);setExpandedTool("")}} placeholder="Search connections or tools" className="min-h-11 min-w-0 flex-1 rounded-panel border border-line bg-bg px-3 text-sm"/><button type="button" className="min-h-11 text-accent" onClick={()=>void reload().catch(()=>setNotice("Refresh unavailable."))}>Refresh list</button></div>
      <p className="text-xs text-muted">{shown.length} of {rows.length} saved connections</p>
      <ul className="space-y-2 text-sm">
        {shown.map((row) => {
          const matches=term&&!([row.label,row.host].join(" ").toLowerCase().includes(term))?row.operations.filter(op=>(op.name+" "+op.description).toLowerCase().includes(term)):row.operations;
          const page=catalogPage(matches,pages[row.id]??0);
          return <li key={row.id} className="min-w-0 rounded-panel border border-line bg-surface">
          <details onToggle={event=>setOpenRows(previous=>({...previous,[row.id]:event.currentTarget.open}))}>
            <summary className="cursor-pointer p-3"><span className="inline-flex max-w-[95%] items-center gap-3 align-middle">{knownBrandLogo(row.host)&&<img src={knownBrandLogo(row.host)} width={28} height={28} className="size-7 shrink-0 object-contain" alt=""/>}<span className="min-w-0"><strong className="block break-words">{row.label}</strong><span className="block text-xs text-muted">{row.kind==="mcp"?"MCP":"HTTP API"} · {row.operations.length} tools · {row.state==="unchecked"?"Saved, not verified":row.state}</span></span></span></summary>
            <div tabIndex={-1} ref={focusConnection} id={`connection-${row.id}`} className="px-3 pb-3 min-w-0">
            {openRows[row.id]&&<>
            <p className="text-xs text-muted [overflow-wrap:anywhere]">{row.method} · {row.auth} · token {row.hasToken?"stored":"none"} · {row.host}</p>
            {row.error ? <p className="text-muted break-words">{row.error}</p> : null}
            {row.kind==="mcp"&&<button type="button" className="min-h-11 text-accent" disabled={halted||!owner||saving} onClick={()=>{const captured=accountScope;setSaving(true);setApproved(null);void refreshCustomConnectionFn({data:{id:row.id}}).then(()=>{if(scopeRef.current===captured)return reload()}).catch(()=>{if(scopeRef.current===captured)setNotice("Tool discovery could not be verified.")}).finally(()=>{if(scopeRef.current===captured)setSaving(false)})}}>Refresh tool definitions</button>}
            <p className="text-xs text-muted">{matches.length} matching definitions</p>
            {page.items.map((operation) => {
              const approval = JSON.stringify([row.id, row.revision, operation.name, operation.inputSchema, args]);
              const confirm = approved === approval;
              return (
              <div key={operation.name} className="mt-2 rounded-panel border border-line p-2 min-w-0">
                <button type="button" className="min-h-11 w-full text-left font-semibold break-words" aria-expanded={expandedTool===row.id+":"+operation.name} onClick={()=>{setExpandedTool(previous=>previous===row.id+":"+operation.name?"":row.id+":"+operation.name);setApproved(null)}}>{operation.name} · {operation.compatible ? "schema" : "incompatible"}</button>
                {expandedTool===row.id+":"+operation.name&&<>
                <p className="text-xs text-muted break-words">{operation.description}</p>
                {operation.inputSchema ? Object.entries(operation.inputSchema.properties).map(([name, spec]) => (
                  <label key={name} className="mt-1 block text-xs text-muted">
                    {name} ({spec.type}{operation.inputSchema?.required.includes(name) ? ", required" : ""})
                    <input
                      value={args[`${row.id}:${operation.name}:${name}`] ?? ""}
                      onChange={(event) => setArgs((current) => ({ ...current, [`${row.id}:${operation.name}:${name}`]: event.target.value }))}
                      className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm"
                    />
                  </label>
                )) : <p className="text-xs text-muted">No compatible argument schema. Nothing will be called.</p>}
                <label className="mt-2 flex items-center gap-2 text-xs text-muted">
                  <input type="checkbox" checked={confirm} onChange={(event) => setApproved(event.target.checked ? approval : null)} />
                  Confirm this call
                </label>
                <button
                  type="button"
                  className="mt-2 min-h-11 rounded-panel border border-line px-3"
                  disabled={!owner || saving || !row.revision || row.enabled === false || !operation.compatible || halted || ((row.kind === "mcp" || row.method === "POST") && !confirm)}
                  onClick={() => {
                    if(!owner)return;
                    const captured=accountScope;
                    const payload: Record<string, string | boolean | number> = {};
                    for (const [name, spec] of Object.entries(operation.inputSchema?.properties ?? {})) {
                      const raw = args[`${row.id}:${operation.name}:${name}`] ?? "";
                      if (!raw) continue;
                      if (spec.type === "boolean" && raw !== "true" && raw !== "false") { setNotice(name + " must be true or false. Nothing was called."); return; }
                      if (spec.type === "integer" && (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))) { setNotice(name + " must be a safe integer. Nothing was called."); return; }
                      payload[name] = spec.type === "integer" ? Number(raw) : spec.type === "boolean" ? raw === "true" : raw;
                    }
                    setApproved(null);
                    const localAttemptId = crypto.randomUUID();
                    activeAttempt.current = localAttemptId;
                    setResult({ localAttemptId, upstreamRequestId: null, status: "running", text: "", retryable: false });
                    void callCustomConnectionFn({ data: { expectedOwnerId:owner,id: row.id, operation: operation.name, args: payload, expectedRevision: row.revision, confirmed: confirm || (row.kind === "http" && row.method === "GET") } }).then((called) => {
                      if(scopeRef.current!==captured)return;
                      const next = acceptResult(activeAttempt.current, { localAttemptId, status: called.status, text: called.text });
                      if (next === "stale") return;
                      const screenshots = (called.rpc?.content ?? []).flatMap((part, index) => {
                        if (part.type !== "image" || typeof part.data !== "string" || typeof part.mimeType !== "string") return [];
                        const src = normalizeImageDataUrl(`data:${part.mimeType};base64,${part.data}`);
                        return src ? [{ src, alt: `Hyperbrowser screenshot ${index + 1}` }] : [];
                      });
                      setResult(next);
                      setResultImages(screenshots);
                      if (called.connection) setRows((current) => current.map((item) => item.id === called.connection?.id ? called.connection : item));
                    }).catch(() => {
                      if(scopeRef.current!==captured)return;
                      const next = acceptResult(activeAttempt.current, { localAttemptId, status: "error", text: "The call did not complete." });
                      if (next !== "stale") setResult(next);
                    });
                  }}
                >
                  Call {operation.name}
                </button></>}
              </div>
            ); })}
            {page.pageCount>1&&<div className="flex items-center justify-between gap-2"><button type="button" className="min-h-11 text-accent" disabled={!page.page} onClick={()=>setPages(previous=>({...previous,[row.id]:page.page-1}))}>Previous</button><span className="text-xs text-muted">Page {page.page+1} of {page.pageCount}</span><button type="button" className="min-h-11 text-accent" disabled={page.page+1===page.pageCount} onClick={()=>setPages(previous=>({...previous,[row.id]:page.page+1}))}>Next</button></div>}
            </>}
            </div>
          </details></li>;
        })}
      </ul>
      {result ? (
        <div className="space-y-2">
          <p className="whitespace-pre-wrap text-sm text-muted">
            Result ({result.status}): {result.text}
            <button type="button" className="ml-3 min-h-11 rounded-panel border border-line px-3" onClick={() => { setResult(dismissResult(activeAttempt)); setResultImages([]); }}>Dismiss</button>
          </p>
          {resultImages.length ? <div className="grid gap-2 sm:grid-cols-2">
            {resultImages.map((image, index) => <img key={image.alt + index} src={image.src} alt={image.alt} loading="lazy" className="max-h-[32rem] w-full rounded-panel border border-line object-contain" />)}
          </div> : null}
        </div>
      ) : null}
    </div>
  );
}
