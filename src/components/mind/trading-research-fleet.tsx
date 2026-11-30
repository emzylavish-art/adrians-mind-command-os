import { TradingGroups, TradingPager } from "./trading-groups";
import { useEffect, useState } from "react";
import { Star, Workflow, ChevronRight } from "lucide-react";
import { useAccountPreferences } from "./account-preferences-context";
import { FLEET_ORIGIN, type PaperBook, type TradingRow } from "@/lib/mind/trading-overview";
import { workerReading } from "@/lib/mind/trading-analytics";
import { Section, Records, Metric, money, prettyKey, reading } from "./trading-analytics-panel";

export const MARKET_SYMBOLS = ["BTC-USDT","SOL-MEME"] as const;
type SymbolId = typeof MARKET_SYMBOLS[number];
const WATCH_KEY="amcos.trading.watchlist.v1";
function watchlistFrom(raw:string|null):SymbolId[]{
  try{const x=JSON.parse(raw??"[]");return Array.isArray(x)?MARKET_SYMBOLS.filter(s=>x.includes(s)):[];}catch{return [];}
}
function MarketMark({symbol}:{symbol:SymbolId}){
  return symbol==="BTC-USDT"?<svg viewBox="0 0 36 36" className="size-10 shrink-0" aria-hidden="true"><circle cx="18" cy="18" r="17" fill="#f7931a"/><text x="18" y="25" fontSize="24" fontWeight="700" textAnchor="middle" fill="#fff" transform="rotate(12 18 18)">₿</text></svg>:<svg viewBox="0 0 36 36" className="size-10 shrink-0" aria-hidden="true"><rect x="1" y="1" width="34" height="34" rx="11" fill="#101618"/><path d="M10 10h18l-4 4H6Zm-4 6h18l4 4H10Zm4 6h18l-4 4H6Z" fill="#91c7b4"/></svg>;
}
export function Editorial({asset,title,description}:{asset:"research"|"fleet"|"risk";title:string;description:string}){
  return <div className="at-editorial grid min-w-0 overflow-hidden rounded-xl border border-line sm:grid-cols-[minmax(0,1fr)_minmax(120px,32%)]">
    <div className="p-4 sm:p-5"><p className="text-xs uppercase tracking-wider text-muted">Adrian Trading / {asset}</p><h2 className="mt-2 text-lg font-semibold tracking-tight">{title}</h2><p className="mt-2 text-sm leading-relaxed text-muted">{description}</p></div>
    <img src={"/trading/"+asset+"-atlas.svg"} alt="" width={480} height={240} loading="lazy" className="h-28 w-full object-cover sm:h-full"/>
  </div>;
}
export function useTradingWatchlist(){
  const storage=useAccountPreferences();
  const [saved,setSaved]=useState<SymbolId[]>([]);
  const [notice,setNotice]=useState("");
  useEffect(()=>{try{setSaved(watchlistFrom(storage.getItem(WATCH_KEY)));setNotice("");}catch{setSaved([]);setNotice("Watchlist storage is unavailable.");}},[storage]);
  function toggle(symbol:SymbolId){
    const next=saved.includes(symbol)?saved.filter(x=>x!==symbol):[...saved,symbol];
    try{storage.setItem(WATCH_KEY,JSON.stringify(next));setSaved(next);setNotice(storage.persistent?"Watchlist saved to this Adrian account's browser preferences.":"Watchlist saved for this session only.");}catch{setNotice("Could not save the watchlist.");}
  }
  return {saved,notice,toggle};
}
export function MarketsPanel({book,watchlist}:{book:PaperBook|undefined;watchlist:ReturnType<typeof useTradingWatchlist>}){
  const {saved,notice,toggle}=watchlist;
  const [filter,setFilter]=useState<"all"|"watch">("all");
  const [selected,setSelected]=useState<SymbolId>("BTC-USDT");
  const [query,setQuery]=useState("");
  const visible=MARKET_SYMBOLS.filter(s=>(filter==="all"||saved.includes(s))&&s.toLowerCase().includes(query.trim().toLowerCase()));
  const forecasts=book?.forecasts?.filter(x=>x.symbol===selected)??book?.forecasts;
  const positions=book?.positions?.filter(x=>x.symbol===selected)??book?.positions;
  return <>
    <Editorial asset="research" title="Market intelligence" description="Explore the fleet's configured instruments and authentic recorded observations. No unverified prices, unsupported exchange connections or fabricated news."/>
    <label className="at-mobile-instrument at-group-chooser"><span>Instrument</span><select aria-label="Market instrument" value={selected} onChange={e=>{const symbol=MARKET_SYMBOLS.find(s=>s===e.target.value);if(symbol)setSelected(symbol);}}>{MARKET_SYMBOLS.map(symbol=><option key={symbol} value={symbol}>{symbol}</option>)}</select></label>
    <TradingGroups label="Markets" groups={[
      {id:"watchlist",label:"Markets & watchlist",content:<>
<Section title="Markets & watchlist" caption="Only the two configured fleet instruments are listed. SOL-MEME is a strategy grouping in the Solana ecosystem, not a verified exchange ticker.">
      <div className="flex flex-wrap items-center gap-2"><div role="group" aria-label="Market list" className="flex gap-1">{(["all","watch"] as const).map(f=><button type="button" key={f} aria-pressed={filter===f} className={"min-h-11 rounded-lg border px-3 text-sm "+(filter===f?"border-line bg-fg/5":"border-transparent text-muted")} onClick={()=>setFilter(f)}>{f==="all"?"Configured":"Watchlist"}</button>)}</div><input aria-label="Search market symbols" placeholder="Search symbols" value={query} onChange={e=>setQuery(e.target.value)} className="min-h-11 min-w-0 flex-1 rounded-lg border border-line bg-bg px-3 text-sm"/></div>
      {!visible.length?<p className="text-sm text-muted">{filter==="watch"?"No matching watched instruments. Add a configured instrument using its star.":"No configured instrument matches."}</p>:<div className="grid min-w-0 gap-2">{visible.map(symbol=>{
        const latest=book?.forecasts?.find(f=>f.symbol===symbol);
        return <article key={symbol} className={"flex min-w-0 items-center gap-3 rounded-xl border p-3 "+(symbol===selected?"border-line bg-fg/5":"border-line")}>
          <button type="button" onClick={()=>setSelected(symbol)} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-pressed={symbol===selected}><MarketMark symbol={symbol}/><span className="min-w-0"><strong className="block text-sm">{symbol}</strong><span className="block text-xs text-muted">{symbol==="BTC-USDT"?"Bitcoin paper instrument":"Solana meme strategy group"}</span><span className="block text-xs text-muted">{latest?"Recorded forecast available":"Configured · no shared forecast"}</span></span><ChevronRight aria-hidden="true" size={16} className="ml-auto shrink-0 text-muted"/></button>
          <button type="button" className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-line" onClick={()=>toggle(symbol)} aria-label={(saved.includes(symbol)?"Remove ":"Add ")+symbol+(saved.includes(symbol)?" from watchlist":" to watchlist")} aria-pressed={saved.includes(symbol)}><Star aria-hidden="true" size={17} fill={saved.includes(symbol)?"currentColor":"none"}/></button>
        </article>;
      })}</div>}
      <p role="status" className="text-xs text-muted">{notice||"Watchlist preferences do not subscribe to a live price feed."}</p>
    </Section>
</>},
      {id:"positions",label:"Recorded positions",content:<>
<Section title={selected+" · recorded positions"} caption="Marks below are values stored in the paper book, not current market quotes."><Records data={positions} columns={[["status","State",prettyKey],["side","Side",prettyKey],["entry","Entry",money],["mark","Recorded mark",money],["openedAt","Opened"]]}/></Section>
</>},
      {id:"forecasts",label:"Forecast history",content:<>
<Section title={selected+" · forecast history"} caption="Forecast metadata only. No forecast price series is available in the current shared interface."><Records searchable data={forecasts} columns={[["symbol","Symbol"],["timestamp","Recorded at"],["modelStatus","Model state",prettyKey],["method","Method"]]}/></Section>
</>},
      {id:"coverage",label:"Research coverage",content:<>
<Section title="Research coverage"><div className="grid gap-2 text-sm text-muted"><p>Historical quotes, market news, sentiment, economic calendars and forex are not verified as connected. They are not presented as operational trading feeds.</p><p>Kronos-small metadata is reported only when stored in the fleet event ledger.</p></div></Section>
</>}
    ]}/>
  </>;
}
const roster=[
  ["doorman","Doorman","Admits and records fleet events.","door"],
  ["kronos","Kronos","Records forecast outputs and model availability.","kronos"],
  ["solana_sensor","Sensor","Reads configured Solana market inputs.","sensor"],
  ["judges","Judges","Record votes and confidence on the forecast.","judge"],
  ["critic","Critic","Challenges the proposed decision.","critic"],
  ["risk","Risk","Enforces size, drawdown and other risk limits.","risk"],
  ["execution","Execution","Records simulated fills only.","execution"],
  ["reporter","Reporter","Writes paper-book briefings.","reporter"],
  ["memory","Memory","Records loss reviews and lessons.","memory"],
  ["api","Desk API","Provides the authenticated paper-book service.",""],
  ["telegram","Telegram","Configured messaging worker; delivery is not inferred.",""],
] as const;
const planned=[
  ["news","News","No separate operational worker is listed."],
  ["book","Book","No separate operational worker is listed."],
  ["brain","Brain","Advisor only in the original private desk."],
  ["watch","Watch","An older name is already in use."],
  ["ledger","Ledger","An older name is already in use."],
  ["gate","Gate","A system capability, not a separate operational worker."],
] as const;
function RoleGlyph({name}:{name:string}){
  const i=[...name].reduce((n,c)=>n+c.charCodeAt(0),0)%4;
  return <svg viewBox="0 0 48 48" className="size-12 shrink-0 rounded-lg" aria-hidden="true"><rect width="48" height="48" rx="10" fill="#182521"/><circle cx="24" cy="24" r="17" stroke="#b8b6a0" fill="none" opacity=".35"/><g stroke="#d8c59e" fill="none" strokeWidth="1.5">{i===0?<><path d="m24 10 13 7v14l-13 7-13-7V17Z"/><circle cx="24" cy="24" r="5"/></>:i===1?<><path d="M12 36V12h24v24Z"/><path d="m12 24 12-12 12 12-12 12Z"/></>:i===2?<><circle cx="24" cy="24" r="10"/><path d="M24 8v32M8 24h32"/></>:<><path d="m24 9 15 28H9Z"/><path d="m24 20 7 13H17Z"/></>}</g></svg>;
}
function Portrait({name,file}:{name:string;file:string}){
  const [failed,setFailed]=useState(false);
  if(!file||failed)return <RoleGlyph name={name}/>;
  return <img src={FLEET_ORIGIN+"/portraits/"+file+".jpg"} width={56} height={72} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-[72px] w-14 shrink-0 rounded-lg object-cover" onError={()=>setFailed(true)}/>;
}
const stages=[
  ["01","Ingest","Doorman admits market and worker events."],
  ["02","Observe","Forecast and sensor observations enter the decision cycle."],
  ["03","Deliberate","Judges vote; critic records a challenge."],
  ["04","Protect","Risk can veto the proposal. Later votes cannot reopen a veto."],
  ["05","Simulate","The execution worker records paper fills only."],
  ["06","Record","The ledger is the record; reporting and memory read the history."],
] as const;
export function FleetPanel({book}:{book:PaperBook|undefined}){
  const [query,setQuery]=useState("");
  const [scope,setScope]=useState<"all"|"recent"|"attention">("all");
  const [art,setArt]=useState(false);
  const [workerPage,setWorkerPage]=useState(0);
  const readings=book?.agents;
  const records=new Map((readings??[]).map(row=>[row.name,row]));
  const active=readings?.filter(row=>workerReading(row,book?.bridgeFresh??null)==="Recent at snapshot").length;
  function state(row:TradingRow|undefined){return row?workerReading(row,book?.bridgeFresh??null):"No shared reading";}
  const known=roster.map(([id,title,job,file])=>({id,title,job,file:id==="doorman"?"doorman":file,row:records.get(id)}));
  const extra=(readings??[]).filter(row=>typeof row.name==="string"&&!roster.some(([id])=>id===row.name)).map(row=>({id:String(row.name),title:prettyKey(row.name),job:"Unclassified worker from the shared fleet record.",file:"",row}));
  const visible=[...known,...extra].filter(a=>(a.title+" "+a.job+" "+a.id).toLowerCase().includes(query.trim().toLowerCase())&&(scope==="all"||scope==="recent"&&state(a.row)==="Recent at snapshot"||scope==="attention"&&state(a.row)!=="Recent at snapshot"));
  const workerCount=visible.length;
  const currentWorkerPage=Math.min(workerPage,Math.max(0,Math.ceil(workerCount/6)-1));
  return <>
    <Editorial asset="fleet" title="AI fleet headquarters" description="Inspect worker identities, recorded heartbeats and responsibilities. A listed worker is not proof of an active runtime."/>
    <TradingGroups label="Fleet" groups={[
      {id:"workers",label:"Worker directory",content:<>
<dl className="grid grid-cols-2 gap-2 sm:grid-cols-3"><Metric label="Roster entries" value={reading(roster.length)}/><Metric label="Shared worker readings" value={reading(readings?.length)}/><Metric label="Recent at snapshot" value={reading(active)} description="Bridge freshness required"/></dl>
    <Section title="Worker directory" caption="Heartbeat freshness is evaluated at the recorded snapshot, using the fleet's 120-second threshold.">
      <div className="flex flex-wrap items-center gap-2"><input aria-label="Search workers" placeholder="Search workers or roles" value={query} onChange={e=>{setQuery(e.target.value);setWorkerPage(0);}} className="min-h-11 min-w-0 flex-1 rounded-lg border border-line bg-bg px-3 text-sm"/><select aria-label="Filter worker status" className="min-h-11 max-w-full rounded-lg border border-line bg-bg px-2 text-sm" value={scope} onChange={e=>{setScope(e.target.value as typeof scope);setWorkerPage(0);}}><option value="all">All workers</option><option value="recent">Recent at snapshot</option><option value="attention">Needs attention / unknown</option></select></div>
      <label className="flex min-h-11 items-center gap-2 text-sm text-muted"><input type="checkbox" checked={art} onChange={e=>setArt(e.target.checked)}/> Load original portraits from Trading Fleet</label>
      {!visible.length?<p className="text-sm text-muted">No worker matches this filter.</p>:<div className="grid min-w-0 gap-2 sm:grid-cols-2">{visible.slice(currentWorkerPage*6,(currentWorkerPage+1)*6).map(a=><details key={a.id} className="min-w-0 rounded-xl border border-line p-3">
        <summary className="cursor-pointer list-none"><div className="flex min-w-0 items-center gap-3">{art?<Portrait name={a.id} file={a.file}/>:<RoleGlyph name={a.id}/>}<span className="min-w-0"><strong className="block break-words text-sm">{a.title}</strong><span className="block text-xs text-muted">{state(a.row)}</span></span><ChevronRight aria-hidden="true" className="ml-auto shrink-0 text-muted" size={16}/></div></summary>
        <div className="mt-3 grid gap-2 border-t border-line pt-3 text-sm"><p>{a.job}</p><dl className="grid grid-cols-2 gap-2"><div><dt className="text-xs text-muted">Heartbeat age</dt><dd>{a.row?.heartbeatAge==null?"—":reading(a.row.heartbeatAge)+" s"}</dd></div><div><dt className="text-xs text-muted">Loaded reading</dt><dd>{reading(a.row?.loaded)}</dd></div><div className="col-span-2 min-w-0"><dt className="text-xs text-muted">Recorded heartbeat</dt><dd className="break-words">{reading(a.row?.lastHeartbeat)}</dd></div></dl></div>
      </details>)}</div>}
      <TradingPager page={currentWorkerPage} count={workerCount} size={6} onChange={setWorkerPage} label="Workers"/>
    </Section>
</>},
      {id:"architecture",label:"Decision architecture",content:<>
<Section title="Decision architecture" caption="The actual paper decision path in the fleet pipeline. This static explanation does not imply an ongoing decision.">
      <div className="grid min-w-0 gap-2 sm:grid-cols-2 xl:grid-cols-3">{stages.map(([n,title,description])=><article key={n} className="rounded-lg border border-line p-3"><span className="text-xs font-medium text-muted">{n} / PIPELINE</span><h3 className="mt-2 flex items-center gap-2 text-sm font-semibold"><Workflow size={15} aria-hidden="true"/>{title}</h3><p className="mt-1 text-xs leading-relaxed text-muted">{description}</p></article>)}</div>
    </Section>
</>},
      {id:"planned",label:"Planned roles",content:<>
<Section title="Separate planned roles" caption="Preserved from the original private desk. They are not reported as operational workers."><div className="grid gap-2 sm:grid-cols-2">{planned.map(([id,name,description])=><div key={id} className="flex min-w-0 items-center gap-3 rounded-lg border border-line p-3">{art?<Portrait name={id} file={id}/>:<RoleGlyph name={id}/>}<div><h3 className="text-sm font-medium">{name}</h3><p className="text-xs text-muted">{description}</p></div></div>)}</div></Section>
</>}
    ]}/>
  </>;
}
