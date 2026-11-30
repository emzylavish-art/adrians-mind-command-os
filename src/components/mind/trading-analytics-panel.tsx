import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { equityObservations, equityRange, ledgerWindow, positionExposure, type EquityObservation } from "@/lib/mind/trading-analytics";
import type { PaperBook, TradingRow } from "@/lib/mind/trading-overview";

export function reading(v: unknown): string {
  return v === null || v === undefined || (typeof v === "number" && !Number.isFinite(v)) ? "—"
    : typeof v === "boolean" ? v ? "Yes" : "No"
    : typeof v === "number" ? new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 }).format(v) : String(v);
}
export function money(v: unknown): string { return typeof v === "number" && Number.isFinite(v) ? reading(v) + " USDT" : "—"; }
export function percent(v: unknown): string { return typeof v === "number" && Number.isFinite(v) ? new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(v * 100) + "%" : "—"; }
export function prettyKey(v: unknown): string { return typeof v === "string" && v ? v.replaceAll("_"," ").replace(/^./,s=>s.toUpperCase()) : "—"; }
export function Metric({ label, value, description }: { label: string; value: string; description?: string }) {
  return <div className="min-w-0 rounded-xl border border-line bg-surface/50 p-3 sm:p-4">
    <dt className="text-xs font-medium text-muted">{label}</dt>
    <dd className="mt-1.5 break-words text-lg font-semibold tabular-nums tracking-tight sm:text-xl">{value}</dd>
    {description && <dd className="mt-1 text-xs text-muted">{description}</dd>}
  </div>;
}
export function Section({ title, caption, children }: { title: string; caption?: string; children: React.ReactNode }) {
  return <section className="grid min-w-0 gap-3 rounded-xl border border-line p-3 sm:p-4">
    <div><h2 className="text-sm font-semibold sm:text-base">{title}</h2>{caption && <p className="mt-1 text-xs leading-relaxed text-muted">{caption}</p>}</div>{children}
  </section>;
}
export type Column = [key: string, label: string, format?: (value: unknown) => string];
const PAGE_SIZE=6;
export function Records({ data, columns, searchable = false, empty = "No records in this shared book." }: { data: TradingRow[] | null | undefined; columns: Column[]; searchable?: boolean; empty?: string }) {
  const [query,setQuery]=useState("");
  const [offset,setOffset]=useState(0);
  const filtered = useMemo(() => data?.filter(row => !query.trim() || columns.some(([key]) => String(row[key] ?? "").toLowerCase().includes(query.trim().toLowerCase()))) ?? null,[data,columns,query]);
  if (!filtered) return <p className="text-sm text-muted">Unavailable for this shared account or source.</p>;
  const lastOffset = Math.max(0, Math.floor((filtered.length-1)/PAGE_SIZE)*PAGE_SIZE);
  const start = Math.min(offset,lastOffset);
  const page = filtered.slice(start,start+PAGE_SIZE);
  return <div className="grid min-w-0 gap-3">
    {searchable && <label className="grid min-w-0 gap-1 text-xs font-medium text-muted">Search records<span className="flex min-w-0 items-center gap-2 rounded-lg border border-line px-3"><Search size={15} aria-hidden="true"/><input value={query} onChange={e=>{setQuery(e.target.value);setOffset(0);}} placeholder="Filter visible records" className="min-h-11 min-w-0 flex-1 bg-transparent text-sm outline-none focus-visible:ring-1"/></span></label>}
    {!page.length ? <p className="text-sm text-muted">{query.trim() ? "No records match your search." : empty}</p> : <>
      <div className="at-record-table min-w-0 overflow-x-auto"><table className="w-full min-w-max border-collapse text-left text-sm"><thead><tr>{columns.map(([key,label])=><th scope="col" key={key} className="border-b border-line px-2 py-2 text-xs font-medium text-muted">{label}</th>)}</tr></thead><tbody>{page.map((row,i)=><tr key={start+i} className="border-b border-line last:border-0 hover:bg-fg/5">{columns.map(([key,,format])=><td key={key} className="max-w-[14rem] break-words px-2 py-3 align-top tabular-nums">{(format??reading)(row[key])}</td>)}</tr>)}</tbody></table></div>
      <div className="at-record-list min-w-0">
        {page.map((row,i)=>columns.length>4&&filtered.length>1?<details key={start+i} className="at-record-card"><summary>{columns.slice(0,3).map(([key,label,format])=><span key={key} title={label}>{(format??reading)(row[key])}</span>)}</summary><dl className="at-record-expanded">{columns.map(([key,label,format])=><div key={key} className="min-w-0"><dt className="text-xs text-muted">{label}</dt><dd className="break-words text-sm tabular-nums">{(format??reading)(row[key])}</dd></div>)}</dl></details>:<dl key={start+i} className="grid grid-cols-2 gap-x-3 gap-y-2 border-b border-line py-3 last:border-0">{columns.map(([key,label,format])=><div key={key} className="min-w-0"><dt className="text-xs text-muted">{label}</dt><dd className="break-words text-sm tabular-nums">{(format??reading)(row[key])}</dd></div>)}</dl>)}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted"><span>{start+1}–{Math.min(start+PAGE_SIZE,filtered.length)} of {filtered.length} shared records</span>{filtered.length>PAGE_SIZE && <div className="flex gap-2"><button aria-label="Previous records" type="button" disabled={start===0} onClick={()=>setOffset(Math.max(0,start-PAGE_SIZE))} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-line disabled:opacity-40"><ChevronLeft size={16}/></button><button aria-label="Next records" type="button" disabled={start>=lastOffset} onClick={()=>setOffset(start+PAGE_SIZE)} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-line disabled:opacity-40"><ChevronRight size={16}/></button></div>}</div>
    </>}
  </div>;
}
type ChartKind = "equity" | "net" | "drawdown";
const chartKinds: { id: ChartKind; label: string }[]=[{id:"equity",label:"Equity"},{id:"net",label:"Daily equity change"},{id:"drawdown",label:"Observed drawdown"}];
const chartFormat=(kind:ChartKind,value:unknown)=>kind==="drawdown"?percent(value):money(value);
function LedgerPlot({ points, kind, selected }: {points:EquityObservation[];kind:ChartKind;selected:string}) {
  const measured=points.filter(p=>p[kind]!==null);
  if(measured.length<2)return <p className="py-3 text-sm text-muted">At least two valid recorded observations are needed for this visualization.</p>;
  const values=measured.map(p=>p[kind] as number);
  const low=kind==="equity"?Math.min(...values):Math.min(0,...values);
  const high=kind==="equity"?Math.max(...values):Math.max(0,...values);
  const span=high-low;
  const first=Date.parse(points[0].date+"T00:00:00Z"),last=Date.parse(points[points.length-1].date+"T00:00:00Z");
  const x=(p:EquityObservation)=>22+(Date.parse(p.date+"T00:00:00Z")-first)/Math.max(1,last-first)*556;
  const y=(n:number)=>span===0?82:146-(n-low)/span*128;
  let prev:EquityObservation|null=null;
  let path="";
  // No interpolation across missing calendar days or missing measurements.
  for(const p of points){
    const n=p[kind];
    if(n===null){prev=null;continue;}
    const contiguous=prev!==null&&Date.parse(p.date+"T00:00:00Z")-Date.parse(prev.date+"T00:00:00Z")===86400000;
    path+=(contiguous?" L ":" M ")+x(p).toFixed(2)+" "+y(n).toFixed(2);
    prev=p;
  }
  const highlight=measured.find(p=>p.date===selected);
  return <figure className="min-w-0">
    <div className="flex justify-between gap-2 text-xs text-muted"><span>High: {chartFormat(kind,high)}</span><span>Low: {chartFormat(kind,low)}</span></div>
    <svg viewBox="0 0 600 170" role="img" aria-label={chartKinds.find(c=>c.id===kind)?.label+"; "+measured.length+" recorded observations"} className="block w-full h-auto">
      {[18,50,82,114,146].map(t=><line key={t} x1="22" x2="578" y1={t} y2={t} stroke="currentColor" opacity=".12"/>)}
      {kind!=="equity"&&<line x1="22" x2="578" y1={y(0)} y2={y(0)} stroke="currentColor" opacity=".3" strokeDasharray="4 4"/>}
      {kind==="net"?measured.map(p=><line key={p.date} x1={x(p)} x2={x(p)} y1={y(0)} y2={y(p.net!)} stroke={p.net!<0?"#b86c68":"#78a995"} strokeWidth="4" vectorEffect="non-scaling-stroke"/>):<><path d={path} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round"/>{measured.map(p=><circle key={p.date} cx={x(p)} cy={y(p[kind]!)} r="2.2" fill="currentColor"/>)}</>}
      {highlight&&<><line x1={x(highlight)} x2={x(highlight)} y1="18" y2="146" stroke="#c7a775" strokeDasharray="4 3"/><circle cx={x(highlight)} cy={y(highlight[kind]!)} r="4.5" fill="#c7a775"/></>}
    </svg>
    <figcaption className="flex flex-wrap justify-between gap-2 text-xs text-muted"><span>{points[0].date}</span><span>{points[points.length-1].date}</span></figcaption>
  </figure>;
}
export function LedgerAnalytics({book}:{book:PaperBook|undefined}){
  const [range,setRange]=useState("all");
  const [kind,setKind]=useState<ChartKind>("equity");
  const [selected,setSelected]=useState("");
  const observations=useMemo(()=>equityObservations(book?.curve),[book?.curve]);
  const points=ledgerWindow(observations??[],range==="all"?null:Number(range));
  const summary=equityRange(points);
  const inspect=points.find(p=>p.date===selected)??points[points.length-1];
  return <Section title="Portfolio analytics" caption="Daily paper-ledger observations, not live prices. Periods end on the latest recorded date.">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Chart metric">{chartKinds.map(c=><button key={c.id} type="button" aria-pressed={kind===c.id} onClick={()=>setKind(c.id)} className={"min-h-11 rounded-lg border px-2.5 text-xs font-medium "+(kind===c.id?"border-line bg-fg/5":"border-transparent text-muted")}>{c.label}</button>)}</div>
      <label className="grid gap-1 text-xs text-muted">Recorded date range<select className="min-h-11 rounded-lg border border-line bg-bg px-2 text-sm" value={range} onChange={e=>{setRange(e.target.value);setSelected("");}}><option value="all">All shared days</option><option value="30">Last 30 days</option><option value="7">Last 7 days</option></select></label>
    </div>
    {!observations?<p className="text-sm text-muted">Equity history has not been shared.</p>:!points.length?<p className="text-sm text-muted">No valid ledger observations in this range.</p>:<>
      <dl className="grid grid-cols-2 gap-2 xl:grid-cols-4"><Metric label="Last observed equity" value={money(summary?.last.equity)}/><Metric label="Observed equity change" value={money(summary?.change)} description="May include paper cash movements"/><Metric label="Observed low" value={money(summary?.low)}/><Metric label="Observed high" value={money(summary?.high)}/></dl>
      <LedgerPlot points={points} kind={kind} selected={inspect?.date??""}/>
      <label className="grid gap-1 text-xs text-muted">Inspect a recorded day<select className="min-h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm" value={inspect?.date??""} onChange={e=>setSelected(e.target.value)}>{points.map(p=><option key={p.date} value={p.date}>{p.date}</option>)}</select></label>
      {inspect&&<dl className="grid grid-cols-2 gap-2 sm:grid-cols-3"><Metric label="Cumulative realized P/L at day" value={money(inspect.realized)}/><Metric label="Unrealized P/L at day" value={money(inspect.unrealized)}/><Metric label="Fees that day" value={money(inspect.fees)}/><Metric label="Daily equity change" value={money(inspect.net)}/><Metric label="Drawdown from observed peak" value={percent(inspect.drawdown)}/></dl>}
      <p className="text-xs leading-relaxed text-muted">Missing dates are not interpolated. Realized P/L is a recorded cumulative reading, not a sum of daily values. Equity change is not an investment return. Drawdown here is based only on the shared history; the fleet risk metric may use an earlier peak.</p>
    </>}
  </Section>;
}
export function ExposurePanel({book}:{book:PaperBook|undefined}){
  const exposure=positionExposure(book?.positions,book?.openPositions);
  const peak=Math.max(0,...(exposure?.entries.map(p=>p.gross)??[]));
  return <Section title="Open paper exposure" caption="Gross size × recorded mark, per symbol. No estimate of live value.">
    <dl className="grid grid-cols-2 gap-2"><Metric label="Complete gross exposure" value={money(exposure?.gross)}/><Metric label="Positions observed" value={reading(exposure?.openObserved)} description={book?.openPositions==null?"Reported count unavailable":reading(book.openPositions)+" reported by fleet"}/></dl>
    {exposure?.entries.length?<div className="grid gap-3">{exposure.entries.map(row=><div key={row.symbol} className="grid gap-1"><div className="flex flex-wrap justify-between gap-2 text-sm"><strong className="break-words">{row.symbol}</strong><span className="tabular-nums">{money(row.gross)}</span></div><div className="h-2 overflow-hidden rounded-full border border-line" role="presentation"><div className="h-full rounded-full bg-[#789f91]" style={{width:peak?row.gross/peak*100+"%":"0%"}}/></div><span className="text-xs text-muted">{row.count} recorded position{row.count===1?"":"s"}</span></div>)}</div>:<p className="text-sm text-muted">{exposure?.complete?"No open exposure in the shared snapshot.":"No sufficient open-position readings."}</p>}
    {exposure&&!exposure.complete&&<p className="text-xs text-muted">The snapshot is incomplete or has unavailable marks. A total is intentionally withheld.</p>}
  </Section>;
}
