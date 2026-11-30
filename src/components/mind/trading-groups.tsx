import { useState, type ReactNode } from "react";

export type TradingGroup={id:string;label:string;content:ReactNode};
/** Desktop keeps all panels; compact containers show one categorized view.
 * Keep panel state while switching without repeating account requests. */
export function TradingGroups({label,groups}:{label:string;groups:TradingGroup[]}){
  const [selection,setSelection]=useState(groups[0]?.id??"");
  const current=groups.some(g=>g.id===selection)?selection:groups[0]?.id;
  return <div className="at-groups" data-testid="trading-category-groups">
    <label className="at-group-chooser"><span>View</span><select aria-label={label+" view"} value={current??""} onChange={e=>setSelection(e.target.value)}>{groups.map(g=><option key={g.id} value={g.id}>{g.label}</option>)}</select></label>
    {groups.map(g=><div className="at-group" key={g.id} data-at-group={g.id} data-active={current===g.id}>{g.content}</div>)}
  </div>;
}
export function TradingPager({page,count,size,onChange,label}:{page:number;count:number;size:number;onChange:(page:number)=>void;label:string}){
  if(count<=size)return null;
  return <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs text-muted" role="group" aria-label={label+" pagination"}><span>{page*size+1}–{Math.min((page+1)*size,count)} of {count}</span><div className="flex gap-2"><button type="button" className="min-h-11 rounded-lg border border-line px-3 disabled:opacity-40" disabled={page===0} onClick={()=>onChange(page-1)}>Previous</button><button type="button" className="min-h-11 rounded-lg border border-line px-3 disabled:opacity-40" disabled={(page+1)*size>=count} onClick={()=>onChange(page+1)}>Next</button></div></div>;
}
