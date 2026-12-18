import {useEffect,useRef,useState} from "react";
import {useCurrentUserState} from "@/lib/auth/use-current-user";
import {readCatalogApiContractFn,saveCustomConnectionFn} from "@/lib/mind/custom-connection-fns";
import type {ApiListing} from "@/lib/mind/connector-directory";
import type {ImportableApiRead} from "@/lib/mind/api-contract";

export function ApiContractSetup({item}:{item:ApiListing}) {
 const {user,isPending}=useCurrentUserState();
 const owner=user?.id;
 const ownerRef=useRef(owner);ownerRef.current=owner;
 const epoch=useRef(0);
 const [open,setOpen]=useState(false);
 const [busy,setBusy]=useState(false);
 const [notice,setNotice]=useState("");
 const [operations,setOperations]=useState<ImportableApiRead[]|null>(null);
 const [omitted,setOmitted]=useState(0);
 const [query,setQuery]=useState("");
 const [page,setPage]=useState(0);
 const [selected,setSelected]=useState<ImportableApiRead|null>(null);
 const [label,setLabel]=useState("");
 const [token,setToken]=useState("");
 const [reviewed,setReviewed]=useState(false);
 const mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;epoch.current++}},[]);
 useEffect(()=>{epoch.current++;setBusy(false);setToken("");setSelected(null);setOperations(null);setNotice("");setReviewed(false)},[owner,item.specification]);
 async function inspect(){
  if(!owner||busy)return;
  const captured=owner,run=++epoch.current;setBusy(true);setNotice("");
  try{
   const result=await readCatalogApiContractFn({data:{specification:item.specification}});
   if(!mounted.current||ownerRef.current!==captured||epoch.current!==run)return;
   if(!result.ok){setNotice(result.error);return}
   setOperations(result.operations);setOmitted(result.omitted);setPage(0);
  }catch{if(mounted.current&&ownerRef.current===captured&&epoch.current===run)setNotice("Contract review could not be completed.")}
  finally{if(mounted.current&&ownerRef.current===captured&&epoch.current===run)setBusy(false)}
 }
 async function save(){
  if(!owner||!selected||busy||!reviewed||!label.trim()||selected.auth==="bearer"&&!token.trim())return;
  const captured=owner,run=++epoch.current;setBusy(true);setNotice("");
  const credential=token.trim();setToken("");setReviewed(false);
  try{
   const result=await saveCustomConnectionFn({data:{expectedOwnerId:captured,label:label.trim(),kind:"http",method:"GET",url:selected.url,auth:selected.auth,fields:selected.fields,token:credential}});
   if(!mounted.current||ownerRef.current!==captured||epoch.current!==run)return;
   if(!result.ok){setNotice(result.error);return}
   setNotice("Saved "+result.connection.label+". No external API operation was executed. Use Tools → Custom connections to review and run it.");setSelected(null);
  }catch{if(mounted.current&&ownerRef.current===captured&&epoch.current===run)setNotice("Save outcome not confirmed. Check Tools before retrying.")}
  finally{if(mounted.current&&ownerRef.current===captured&&epoch.current===run)setBusy(false)}
 }
 const matches=(operations||[]).filter(op=>[op.title,op.id].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
 const maxPage=Math.max(0,Math.ceil(matches.length/10)-1),currentPage=Math.min(page,maxPage);
 return <article className="connector-catalog-card text-sm min-w-0">
   <div className="flex flex-wrap items-center gap-2"><div className="min-w-0 flex-1"><strong className="block break-words">{item.title}</strong><span className="block text-xs text-muted break-all">{item.id}{item.version?" · v"+item.version:""}</span>{item.description&&<p className="mt-1 text-xs text-muted">{item.description}</p>}</div>
   <button type="button" aria-expanded={open} className="min-h-11 text-accent font-semibold" onClick={()=>{if(open){epoch.current++;setBusy(false);setToken("");setSelected(null);setReviewed(false)}setOpen(value=>!value)}}>{open?"Close":"Review API"}</button></div>
   {open&&<div className="space-y-2 border-t border-line pt-2">
    <p className="text-xs text-muted">Review supported, fixed HTTPS GET operations. OAuth, special authentication, complex schemas and write methods require a separate adapter. Saving never runs the endpoint.</p>
    {isPending?<p className="text-xs text-muted">Checking account…</p>:!owner?<p>Sign in to configure this service.</p>:operations===null?<button type="button" className="min-h-11 rounded-panel border border-line px-3" disabled={busy} onClick={()=>void inspect()}>{busy?"Loading…":"Load API operations"}</button>:<>
     <p className="text-xs text-muted">{operations.length} compatible reads · {omitted} unsupported GET definitions</p>
     <input aria-label="Search API operations" value={query} onChange={e=>{setQuery(e.target.value);setPage(0)}} placeholder="Search operations" className="min-h-11 w-full min-w-0 rounded-panel border border-line bg-bg px-3"/>
     {matches.slice(currentPage*10,currentPage*10+10).map(op=><button type="button" key={op.id} className="block min-h-11 w-full min-w-0 rounded-panel border border-line px-3 text-left" disabled={busy} onClick={()=>{setSelected(op);setLabel((item.title+" · "+op.title).slice(0,80));setToken("");setReviewed(false)}}><strong className="block break-words">{op.title}</strong><span className="text-xs text-muted break-all">{op.id} · {op.auth==="bearer"?"Bearer key":"No auth"}</span></button>)}
     {!matches.length&&<p className="text-xs text-muted">No matching supported operations. Use the provider's original documentation.</p>}
     {maxPage>0&&<div className="flex items-center justify-between gap-2"><button type="button" disabled={!currentPage} onClick={()=>setPage(currentPage-1)} className="min-h-11 text-accent">Previous</button><span className="text-xs">{currentPage+1}/{maxPage+1}</span><button type="button" disabled={currentPage===maxPage} onClick={()=>setPage(currentPage+1)} className="min-h-11 text-accent">Next</button></div>}
    </>}
    {selected&&owner&&<form className="space-y-2 rounded-panel border border-line p-3" onSubmit={e=>{e.preventDefault();void save()}}>
      <p className="font-semibold">Configure {selected.title}</p><p className="text-xs break-all text-muted">GET {selected.url}</p>
      <p className="text-xs text-muted">Required query fields: {selected.fields.join(", ")||"None"}. Optional fields are not imported. Confirm this endpoint and use only an appropriate scoped credential.</p>
      <label className="block text-xs">Connection name<input aria-label="Connection name" value={label} maxLength={80} onChange={e=>{setLabel(e.target.value);setReviewed(false)}} className="mt-1 min-h-11 w-full min-w-0 rounded-panel border border-line bg-bg px-3"/></label>
      {selected.auth==="bearer"&&<label className="block text-xs">Provider API token<input aria-label="Provider API token" type="password" autoComplete="off" maxLength={500} value={token} onChange={e=>{setToken(e.target.value);setReviewed(false)}} className="mt-1 min-h-11 w-full min-w-0 rounded-panel border border-line bg-bg px-3"/></label>}
      <label className="flex min-h-11 items-center gap-2 text-xs"><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/>I reviewed the publisher endpoint and authorization.</label>
      <button type="submit" disabled={busy||!reviewed||!label.trim()||selected.auth==="bearer"&&!token.trim()} className="min-h-11 rounded-panel bg-accent px-4 font-semibold text-accent-ink disabled:opacity-50">Save connection</button>
    </form>}
    {notice&&<p role="status" className="text-xs text-muted break-words">{notice}</p>}
    <a href={item.specification} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-accent">Original API contract ↗</a>
   </div>}
 </article>
}
