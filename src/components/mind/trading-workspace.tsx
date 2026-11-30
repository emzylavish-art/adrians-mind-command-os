import { useEffect, useRef, useState } from "react";
import { ExternalLink, ShieldCheck, LayoutDashboard, CandlestickChart, ClipboardList, Network, Wallet, Server, Search, RefreshCw, ArrowRight, AlertCircle } from "lucide-react";
import { ADRIAN_TRADING_ORIGIN, FLEET_ORIGIN, BOOK_TTL_MS, readPaperBook, shareBook, sharedBook, clearSharedBook, subscribeSharedBook, type PaperBook } from "@/lib/mind/trading-overview";
import { receiptState } from "@/lib/mind/trading-analytics";
import { Section, Records, Metric, LedgerAnalytics, ExposurePanel, money, percent, prettyKey, reading } from "./trading-analytics-panel";
import { Editorial, MarketsPanel, FleetPanel } from "./trading-research-fleet";

const pages = [
  { id:"overview",label:"Overview",icon:LayoutDashboard,description:"Portfolio and important readings" },
  { id:"markets",label:"Markets & research",icon:CandlestickChart,description:"Configured markets and forecasts" },
  { id:"operations",label:"Operations",icon:ClipboardList,description:"Paper positions and decisions" },
  { id:"fleet",label:"AI fleet",icon:Network,description:"Worker identities and architecture" },
  { id:"risk",label:"Risk & protection",icon:ShieldCheck,description:"Limits, gates and paper controls" },
  { id:"accounts",label:"Accounts & capital",icon:Wallet,description:"Identity and simulated cash" },
  { id:"system",label:"System",icon:Server,description:"Runtime, recovery and records" },
] as const;
type Page = typeof pages[number]["id"];
type Destination = [path:string,label:string,description:string];
const destinations:Record<Page,Destination[]> = {
  overview:[["/","The book","Authenticated paper book and daily briefing"]],
  markets:[],
  operations:[["/decisions","Decisions","Review pending decisions and votes"],["/record","Record","Inspect paper position records"]],
  fleet:[["/bots","Bots","Original agent portraits and worker readings"]],
  risk:[["/gate","Gate","Review paper graduation requirements"],["/risk","Risk","Inspect risk limits"],["/override","Override","Pause, resume, flatten or halt the paper book"],["/mode","Mode","Inspect hard-locked execution mode"]],
  accounts:[["/accounts","Accounts","Manage simulated cash for the authenticated account"],["/compliance","Compliance","Inspect terms and export the paper book"],["/settings","Settings","Account and appearance preferences"]],
  system:[["/monitor","Monitor","Runtime, latency, fees and recovery status"],["/alerts","Alerts","Notification configuration and fallback evidence"],["/upstream","Upstream","Review patch and replay evidence"],["/recovery","Recovery","Inspect recovery and backup policy"],["/audit","Audit","Review recorded owner actions"]],
};
const buttonClass="inline-flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-lg border border-line px-3 py-2 text-sm font-medium hover:bg-fg/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40";
type Pending={popup:Window;nonce:string;timeout:number;poll:number};
function stop(pending:Pending|null){if(!pending)return;window.clearTimeout(pending.timeout);window.clearInterval(pending.poll);try{pending.popup.close();}catch{/* already closed */}}
function DeskLink({path,label,onClick}:{path:string;label:string;onClick?:()=>void}){
  return <a className={buttonClass} href={FLEET_ORIGIN+path} target="_blank" rel="noopener noreferrer" onClick={onClick}><span className="break-words">{label}</span><ExternalLink size={14} aria-hidden="true" className="shrink-0"/></a>;
}
function ControlLink({item,scope}:{item:Destination;scope?:string}){
  return <a href={FLEET_ORIGIN+item[0]} target="_blank" rel="noopener noreferrer" className="flex min-h-11 min-w-0 items-start justify-between gap-2 rounded-lg border border-line p-3 text-left hover:bg-fg/5 focus-visible:outline focus-visible:outline-2">
    <span className="min-w-0"><strong className="block text-sm font-medium">{item[1]}</strong><span className="mt-1 block text-xs leading-relaxed text-muted">{item[2]}</span>{scope&&<span className="mt-2 block text-xs text-muted">{scope}</span>}</span><ExternalLink aria-hidden="true" size={15} className="mt-1 shrink-0 text-muted"/>
  </a>;
}
function GatePanel({book}:{book:PaperBook|undefined}){
  const gate=book?.gate;
  const conditions:[string,unknown,string][]=[
    ["Consecutive forecast days",gate?.daysMet,reading(gate?.forecastDays)+" / "+reading(gate?.requiredDays)+" recorded"],
    ["Positive expectancy after costs",gate?.expectancy,"Fleet's stored assessment"],
    ["No risk breach",gate?.noRiskBreach,"Fleet's stored assessment"],
    ["Closed-trade requirement",gate?.closedTradesMet,reading(gate?.closedTrades)+" / 30 recorded"],
    ["Drawdown under 12%",gate?.drawdownMet,"Graduation assessment"],
    ["No recent critical crash",gate?.noCriticalCrash,"Graduation assessment"],
    ["Owner approval recorded",gate?.approval,"Does not unlock live orders"],
    ["Uninterrupted soak",gate?.soakMet,(typeof gate?.soakSeconds==="number"?reading(gate.soakSeconds/3600):"—")+" / "+(typeof gate?.requiredSoakSeconds==="number"?reading(gate.requiredSoakSeconds/3600):"—")+" hours"],
    ["Upstream replay",gate?.promotionAllowed,"Separate from the trading gate"],
  ];
  return <Section title="Paper graduation evidence" caption="Each condition is shown independently. Meeting the paper gate cannot unlock live trading.">
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3"><Metric label="Full elapsed paper days" value={reading(book?.elapsedDays)}/><Metric label="Paper gate met" value={reading(book?.gateMet)}/><Metric label="Closed trades recorded" value={reading(gate?.closedTrades)}/></dl>
    {book?.clockStartedAt&&<p className="text-xs text-muted">Clock started: {book.clockStartedAt}. Elapsed days and consecutive forecast days are separate.</p>}
    <div className="grid divide-y divide-line">{conditions.map(([label,status,description])=><div key={label} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2.5"><div className="min-w-0"><p className="text-sm font-medium">{label}</p><p className="text-xs text-muted">{description}</p></div><span className="rounded-md border border-line px-2 py-1 text-xs">{status===true?"Met":status===false?"Not met":"Unavailable"}</span></div>)}</div>
    {gate?.reason&&<p className="text-sm text-muted">{gate.reason}</p>}
  </Section>;
}
function ReceiptPanel({book}:{book:PaperBook|undefined}){
  const records=book?.actions?.map(row=>({...row,receipt:receiptState(row)}))??book?.actions;
  return <Section title="Paper control receipts" caption="These are the stored command states at sharing time. A queued or picked-up command is not a confirmed effect.">
    <Records searchable data={records} columns={[["action","Control",prettyKey],["receipt","Recorded state"],["status","Backend status"],["timestamp","Requested at"]]}/>
    <p className="text-xs text-muted">Open the private audit or control page to inspect a newer receipt before repeating an action.</p>
    <div className="flex flex-wrap gap-2"><DeskLink path="/audit" label="Open private audit"/><DeskLink path="/override" label="Open paper controls"/></div>
  </Section>;
}
function OverviewPanel({book,open}:{book:PaperBook|undefined;open:(p:Page)=>void}){
  return <>
    <dl className="grid min-w-0 grid-cols-2 gap-2 xl:grid-cols-4">
      <Metric label="Paper equity" value={money(book?.equity)} description="Simulated capital"/><Metric label="Paper cash" value={money(book?.cash)}/><Metric label="Open positions" value={reading(book?.openPositions)}/><Metric label="Full paper days" value={reading(book?.elapsedDays)}/>
    </dl>
    {book?.humanAlert===true&&<div role="status" className="flex items-start gap-2 rounded-lg border border-line p-3 text-sm"><AlertCircle aria-hidden="true" size={18} className="shrink-0"/><div><strong>Human attention recorded</strong><p className="mt-1 text-xs text-muted">{book.pauseReason||"Review the private risk and alert records."}</p></div></div>}
    <LedgerAnalytics book={book}/>
    <div className="grid gap-3 xl:grid-cols-2">
      <Section title="Risk & runtime" caption="Only recorded readings; current runtime activity is unverified."><dl className="grid grid-cols-2 gap-2"><Metric label="Paper decisions paused" value={reading(book?.paused)}/><Metric label="Gate met" value={reading(book?.gateMet)}/><Metric label="Risk drawdown" value={percent(book?.metrics?.drawdown)}/><Metric label="Bridge age at sharing" value={book?.bridgeAgeMs==null?"—":reading(Math.floor(book.bridgeAgeMs/1000))+" s"}/></dl><button type="button" onClick={()=>open("risk")} className={buttonClass}>Inspect risk evidence <ArrowRight size={15}/></button></Section>
      <Section title="Latest recorded decisions"><Records data={book?.decisions?.slice(0,3).map(d=>d.details)??book?.decisions?.map(d=>d.details)} columns={[["symbol","Symbol"],["direction","Direction",prettyKey],["status","State",prettyKey]]}/><button type="button" onClick={()=>open("operations")} className={buttonClass}>Review operations <ArrowRight size={15}/></button></Section>
    </div>
    <Section title="Explore your workspace" caption="Use the Trading sections to review data, or EVE for a scoped read of the same shared book."><div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{pages.filter(p=>p.id!=="overview").map(p=><button key={p.id} type="button" onClick={()=>open(p.id)} className="grid min-w-0 gap-1.5 rounded-lg border border-line p-3 text-left hover:bg-fg/5"><p.icon size={20} aria-hidden="true"/><span className="text-sm font-medium">{p.label}</span><span className="text-xs text-muted">{p.description}</span></button>)}</div></Section>
  </>;
}
function OperationsPanel({book}:{book:PaperBook|undefined}){
  const [scope,setScope]=useState("all");
  const [decisionFilter,setDecisionFilter]=useState("");
  const positions=book?.positions?.filter(row=>scope==="all"||row.status===scope)??book?.positions;
  const decisions=book?.decisions?.filter(d=>[d.details.symbol,d.details.status,d.details.riskStatus,d.details.direction].some(v=>String(v??"").toLowerCase().includes(decisionFilter.trim().toLowerCase())));
  return <>
    <Section title="Position book" caption="Base-unit sizes, recorded paper entry/mark, and recorded P/L. Closed records do not imply an exchange fill.">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Position state">{["all","open","closed"].map(s=><button key={s} type="button" aria-pressed={scope===s} onClick={()=>setScope(s)} className={"min-h-11 rounded-lg border px-3 text-sm "+(scope===s?"border-line bg-fg/5":"border-transparent text-muted")}>{prettyKey(s)}</button>)}</div>
      <Records searchable data={positions} empty="No matching positions in this shared book." columns={[["symbol","Symbol"],["side","Side",prettyKey],["status","State",prettyKey],["size","Base size"],["entry","Entry",money],["mark","Recorded mark",money],["pnl","Unrealized P/L",money],["openedAt","Opened"],["closedAt","Closed"]]}/>
    </Section>
    <ExposurePanel book={book}/>
    <Section title="Decision intelligence" caption="The underlying stored forecast status, votes, critic and risk verdict are shown when available.">
      {book?.decisions&&<input aria-label="Search decisions" placeholder="Filter symbol, direction or state" className="min-h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm" value={decisionFilter} onChange={e=>setDecisionFilter(e.target.value)}/>}
      {decisions?.length?decisions.map((d,i)=><details key={i} className="rounded-lg border border-line p-3"><summary className="cursor-pointer break-words text-sm font-medium">{reading(d.details.symbol)} · {prettyKey(d.details.direction)} · {prettyKey(d.details.status)}</summary><div className="mt-3 grid gap-2 border-t border-line pt-2"><Records data={[d.details]} columns={[["timestamp","Timestamp"],["confidence","Confidence",percent],["size","Proposed quote size",money],["riskStatus","Risk",prettyKey],["riskReason","Recorded reason"],["critic","Critic verdict"],["forecastStatus","Forecast state"],["forecastRefusal","Forecast refusal"]]}/><h3 className="text-xs font-medium text-muted">Judge votes</h3><Records data={d.judges} columns={[["role","Judge"],["direction","Vote",prettyKey],["confidence","Confidence",percent]]}/></div></details>):<p className="text-sm text-muted">{book?.decisions?"No matching recorded decisions.":"Decision records are unavailable."}</p>}
    </Section>
    <Section title="Fleet performance readings"><dl className="grid grid-cols-2 gap-2 sm:grid-cols-3"><Metric label="Drawdown" value={percent(book?.metrics?.drawdown)}/><Metric label="Paper fees total" value={money(book?.metrics?.fees)}/><Metric label="Paper fees today" value={money(book?.metrics?.feesToday)}/><Metric label="Risk veto rate" value={percent(book?.metrics?.riskVetoRate)}/><Metric label="Forecast-to-fill samples" value={reading(book?.metrics?.forecastToFillSamples)}/><Metric label="Forecast-to-fill mean" value={book?.metrics?.forecastToFillMs==null?"—":reading(book.metrics.forecastToFillMs)+" ms"}/></dl></Section>
    <LedgerAnalytics book={book}/>
  </>;
}
function RiskPanel({book}:{book:PaperBook|undefined}){
  return <>
    <Editorial asset="risk" title="Protection before execution" description="Inspect the actual recorded limits, paper gate, worker evidence and private control path. The live-order lock is intentionally not configurable here."/>
    <Section title="Paper control center" caption="All write actions remain inside the separately authenticated desk. These links open a control screen; no action is submitted.">
      <dl className="grid grid-cols-2 gap-2"><Metric label="Paper paused" value={reading(book?.paused)}/><Metric label="Human alert" value={reading(book?.humanAlert)}/></dl>
      {book?.pauseReason&&<p className="text-sm">Recorded pause reason: {book.pauseReason}</p>}
      <div className="grid gap-2 sm:grid-cols-2">{[...destinations.risk.filter(d=>d[0]==="/override"||d[0]==="/mode"||d[0]==="/risk"),destinations.operations[0]].map(d=><ControlLink key={d[0]} item={d} scope="Fleet owner authentication required"/>)}</div>
      <p className="text-xs text-muted">Adrian's emergency stop blocks its own operator reads and actions. It is not confirmation that the independent fleet has paused.</p>
    </Section>
    <GatePanel book={book}/>
    <Section title="Recorded risk limits"><Records data={book?.risk?.map(row=>({...row,display:typeof row.value==="number"&&typeof row.name==="string"&&(/fraction|confidence/.test(row.name))?percent(row.value):reading(row.value)}))??book?.risk} columns={[["name","Limit",prettyKey],["display","Recorded setting"]]}/><p className="text-xs text-muted">Changes remain governed by the risk service, not the displayed snapshot.</p></Section>
    <ReceiptPanel book={book}/>
  </>;
}
function AccountsPanel({book,clear}:{book:PaperBook|undefined;clear:()=>void}){
  return <>
    <Section title="Identity and session" caption="Your Adrian account and private Trading account are separate authorization boundaries.">
      <dl className="grid grid-cols-2 gap-2"><Metric label="Shared Trading role" value={book?.role?prettyKey(book.role):"Not verified"}/><Metric label="Paper book available" value={book?reading(book.hasSnapshot):"Not shared"}/></dl>
      <div className="flex flex-wrap gap-2"><DeskLink path="/login" label="Sign in / recovery" onClick={clear}/><DeskLink path="/signup" label="Create paper account" onClick={clear}/><DeskLink path="/" label="Open private desk / sign out" onClick={clear}/></div>
      <p className="text-xs text-muted">Sign out inside the private desk to end that browser session. Clearing a shared book removes only the active Adrian copy. Previous requested answers may remain in conversation history.</p>
    </Section>
    <dl className="grid grid-cols-2 gap-2"><Metric label="Paper equity" value={money(book?.equity)}/><Metric label="Paper cash" value={money(book?.cash)}/></dl>
    <Section title="Paper capital management" caption="No real funds, withdrawal addresses or wallet connections are supported by this workspace."><ControlLink item={destinations.accounts[0]} scope="Authenticated paper cash controls"/><Records searchable data={book?.transactions} columns={[["kind","Movement",prettyKey],["amount","Paper amount",money],["status","Recorded state",prettyKey],["timestamp","Time"]]}/></Section>
    <Section title="Preferences and data"><div className="grid gap-2 sm:grid-cols-2">{destinations.accounts.slice(1).map(d=><ControlLink key={d[0]} item={d}/>)}</div></Section>
  </>;
}
function SystemPanel({book}:{book:PaperBook|undefined}){
  return <>
    <Section title="Service architecture" caption="These are the configured service boundaries; their presence does not prove connectivity.">
      <div className="grid gap-2 sm:grid-cols-2">{[["Cloudflare Workers","Private desk and authenticated snapshot interface"],["Supabase","Trading identity and separate paper-account records"],["Doorman / FastAPI","Private trading runtime and risk enforcement"],["SQLite ledger","Authoritative recorded paper events, decisions and positions"]].map(([name,desc])=><article key={name} className="rounded-lg border border-line p-3"><h3 className="text-sm font-semibold">{name}</h3><p className="mt-1 text-xs text-muted">{desc}</p></article>)}</div>
    </Section>
    <Section title="Runtime diagnostics"><dl className="grid grid-cols-2 gap-2 sm:grid-cols-3"><Metric label="Events per minute" value={reading(book?.metrics?.eventsPerMinute)}/><Metric label="Mean decision latency" value={book?.metrics?.decisionLatency==null?"—":reading(book.metrics.decisionLatency)+" ms"}/><Metric label="Bridge age at sharing" value={book?.bridgeAgeMs==null?"—":reading(Math.floor(book.bridgeAgeMs/1000))+" s"}/></dl><p className="text-xs text-muted">The Trading service can be offline while Adrian remains usable. A stored book is never presented as a continuous connection.</p></Section>
    <Section title="Infrastructure and recovery evidence"><Records searchable data={book?.checks?.map(row=>({...row,result:row.ok===true?"Met":row.ok===false?"Not met":"Not asserted"}))??book?.checks} columns={[["name","Check",prettyKey],["result","Recorded state"],["reason","Evidence / limitation"]]}/></Section>
    <ReceiptPanel book={book}/>
    <Section title="Ledger audit"><Records searchable data={book?.audit} columns={[["action","Action",prettyKey],["timestamp","Time"],["live","Live order"]]}/></Section>
    <Section title="Infrastructure controls"><div className="grid gap-2 sm:grid-cols-2">{destinations.system.map(d=><ControlLink key={d[0]} item={d}/>)}</div></Section>
  </>;
}
const prompts=["Trading overview","Trading positions","Trading decisions","Trading risk","Trading forecasts","Trading performance","Trading agents","Trading health","Trading controls","Trading architecture"];
function IntelligenceGuide(){
  return <details className="rounded-xl border border-line p-3"><summary className="cursor-pointer text-sm font-medium">Ask EVE about Trading</summary><p className="mt-2 text-sm text-muted">Use these read-only requests in Chat, Build, Speak or Intelligence. The available data comes from the same account-scoped snapshot. These commands cannot send orders.</p><div className="mt-3 flex flex-wrap gap-2">{prompts.map(prompt=><code key={prompt} className="rounded-md border border-line px-2 py-1 text-xs">{prompt}</code>)}</div></details>;
}
export default function TradingWorkspace({ownerId,halted=false}:{ownerId?:string|null;halted?:boolean}){
  const [page,setPage]=useState<Page>("overview");
  const [directoryQuery,setDirectoryQuery]=useState("");
  const [notice,setNotice]=useState("");
  const [waiting,setWaiting]=useState(false);
  const [,refresh]=useState(0);
  const pending=useRef<Pending|null>(null);
  const current=typeof window!=="undefined"&&!halted?sharedBook(ownerId):null;
  const book=current?.book;
  const receivedAt=current?.receivedAt;
  function cancel(){stop(pending.current);pending.current=null;setWaiting(false);}
  function clear(){cancel();clearSharedBook();refresh(n=>n+1);setNotice("Shared book cleared. This does not sign out of the private desk.");}
  useEffect(()=>{
    const update=()=>refresh(n=>n+1);
    const unsub=subscribeSharedBook(update);
    function receive(event:MessageEvent<unknown>){
      const active=pending.current;
      if(!active||!ownerId||halted||event.origin!==FLEET_ORIGIN||event.source!==active.popup)return;
      const next=readPaperBook(event.data,active.nonce);
      if(!next||!shareBook(ownerId,next))return;
      pending.current=null;stop(active);setWaiting(false);setNotice("Paper book received. It is available to this Adrian session for ten minutes, not a live feed.");
    }
    function clearSession(){stop(pending.current);pending.current=null;clearSharedBook();setWaiting(false);update();setNotice("Trading connection cleared.");}
    window.addEventListener("message",receive);
    window.addEventListener("pagehide",clearSession);
    window.addEventListener("adrian-auth-changed",clearSession);
    document.addEventListener("visibilitychange",update);
    if(halted)clearSession();else setWaiting(false);
    return()=>{unsub();window.removeEventListener("message",receive);window.removeEventListener("pagehide",clearSession);window.removeEventListener("adrian-auth-changed",clearSession);document.removeEventListener("visibilitychange",update);stop(pending.current);pending.current=null;};
  },[ownerId,halted]);
  useEffect(()=>{
    if(receivedAt===undefined)return;
    const timer=window.setTimeout(()=>{refresh(n=>n+1);if(!sharedBook(ownerId))setNotice("Shared paper book expired. Share again for a new reading.");},Math.max(0,receivedAt+BOOK_TTL_MS-Date.now()+20));
    return()=>window.clearTimeout(timer);
  },[receivedAt,ownerId]);
  function connect(){
    cancel();
    if(halted||!ownerId||ownerId==="dev-user"){setNotice("Sign in to Adrian and release its emergency stop before sharing Trading data.");return;}
    if(window.location.origin!==ADRIAN_TRADING_ORIGIN){setNotice("Private overview sharing is restricted to the canonical Adrian production site. Use the private desk here.");return;}
    try{
      const nonce=window.crypto.randomUUID();
      const popup=window.open(FLEET_ORIGIN+"/adrian-overview#nonce="+encodeURIComponent(nonce),"_blank");
      if(!popup)throw new Error("popup blocked");
      // Do not discard a valid prior snapshot just because a refresh is cancelled.
      const fail=(message:string)=>{if(pending.current?.nonce!==nonce)return;stop(pending.current);pending.current=null;setWaiting(false);setNotice(message);};
      const timeout=window.setTimeout(()=>fail("Sharing timed out. Retry or open the private desk."),180000);
      const poll=window.setInterval(()=>{if(popup.closed)fail("The sharing window closed or was isolated. Retry or open the private desk.");},800);
      pending.current={popup,nonce,timeout,poll};setWaiting(true);setNotice("Sign in if necessary, then choose Share paper book in the trading window.");
    }catch{setNotice("The sharing window could not open. Allow pop-ups or use the private desk.");}
  }
  const freshness=halted?"Emergency stop on":!book?"Not connected":book.role==="member"?"Separate paper account":!book.hasSnapshot?"No saved fleet book":book.bridgeFresh===true?"Bridge reachable when shared · current health unverified":book.bridgeFresh===false?"Last saved book · bridge unavailable":"Bridge freshness unverified";
  const currentPage=pages.find(p=>p.id===page)!;
  const matches=(item:Destination,group:string)=>(group+" "+item.join(" ")).toLowerCase().includes(directoryQuery.trim().toLowerCase());
  return <section aria-labelledby="trading-desk-title" className="mx-auto grid w-full min-w-0 max-w-7xl gap-4 px-3 py-4 sm:px-5 sm:py-6">
    <header className="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
      <div className="flex min-w-0 items-center gap-3"><img src="/trading/adrian-mark.svg" width={52} height={52} alt="" className="size-[52px] shrink-0"/><div className="min-w-0"><p className="text-xs uppercase tracking-wider text-muted">Adrian / Trading</p><h1 id="trading-desk-title" className="mt-1 text-xl font-semibold tracking-tight sm:text-2xl">Paper trading desk</h1><p className="mt-1 text-xs text-muted sm:text-sm">Portfolio · intelligence · protection</p></div></div>
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-xs"><ShieldCheck aria-hidden="true" size={15}/> Live trading locked</span>
    </header>
    <div className="grid min-w-0 gap-3 rounded-xl border border-line bg-surface/50 p-3 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0"><p className="text-sm font-semibold">{freshness}</p><p className="mt-1 text-xs text-muted">{receivedAt!==undefined?"Shared "+new Date(receivedAt).toLocaleString()+" · expires "+new Date(receivedAt+BOOK_TTL_MS).toLocaleTimeString():"No private trading data has been shared."}</p>{book?.generatedAt&&<p className="text-xs text-muted">Book timestamp: {new Date(book.generatedAt).toLocaleString()}</p>}</div>
        <div className="flex flex-wrap gap-2"><button type="button" className={buttonClass} onClick={connect} disabled={waiting||halted||!ownerId||ownerId==="dev-user"}><RefreshCw aria-hidden="true" size={15}/>{book?"Refresh shared book":"Share paper book"}</button>{waiting&&<button type="button" className={buttonClass} onClick={()=>{cancel();setNotice("Sharing cancelled. Any previous valid book is unchanged.");}}>Cancel sharing</button>}{book&&<button type="button" className={buttonClass} onClick={clear}>Clear shared book</button>}<DeskLink path="/login" label="Sign in to Trading" onClick={clear}/></div>
      </div>
      <p role="status" className="text-xs leading-relaxed text-muted">{notice||"A shared book is a one-time read, not a live connection. Requested Chat or Build answers may remain in normal conversation history."}</p>
    </div>
    <div className="grid min-w-0 gap-4 lg:grid-cols-[205px_minmax(0,1fr)]">
      <nav aria-label="Trading sections" className="grid grid-cols-2 content-start gap-1.5 sm:grid-cols-3 lg:grid-cols-1">
        {pages.map(p=><button key={p.id} type="button" aria-current={page===p.id?"page":undefined} onClick={()=>setPage(p.id)} className={"flex min-h-11 min-w-0 items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-xs font-medium sm:text-sm "+(page===p.id?"border-line bg-fg/5":"border-transparent text-muted hover:bg-fg/5")}><p.icon aria-hidden="true" className="shrink-0" size={17}/><span className="break-words">{p.label}</span></button>)}
      </nav>
      <div className="grid min-w-0 content-start gap-4">
        <div className="flex items-center gap-2 border-b border-line pb-2"><currentPage.icon aria-hidden="true" size={18}/><div><h2 className="text-base font-semibold">{currentPage.label}</h2><p className="text-xs text-muted">{currentPage.description}</p></div></div>
        {page==="overview"&&<OverviewPanel book={book} open={setPage}/>}
        {page==="markets"&&<MarketsPanel book={book}/>}
        {page==="operations"&&<OperationsPanel book={book}/>}
        {page==="fleet"&&<FleetPanel book={book}/>}
        {page==="risk"&&<RiskPanel book={book}/>}
        {page==="accounts"&&<AccountsPanel book={book} clear={clear}/>}
        {page==="system"&&<SystemPanel book={book}/>}
        {destinations[page].length>0&&<Section title="Private desk sections"><div className="flex flex-wrap gap-2">{destinations[page].map(([path,label])=><DeskLink key={path} path={path} label={label}/>)}</div><p className="text-xs text-muted">Authenticated pages open separately. No financial command is sent from this workspace.</p></Section>}
        <IntelligenceGuide/>
      </div>
    </div>
    <details className="rounded-xl border border-line p-3"><summary className="cursor-pointer text-sm font-medium">All 16 private desk destinations</summary><label className="mt-3 grid gap-1 text-xs text-muted">Search private desk destinations<span className="flex items-center gap-2 rounded-lg border border-line px-3"><Search size={16} aria-hidden="true"/><input value={directoryQuery} onChange={e=>setDirectoryQuery(e.target.value)} placeholder="Search sections or controls" className="min-h-11 min-w-0 flex-1 bg-transparent text-sm outline-none focus-visible:ring-1"/></span></label><div role="region" aria-label="Workspace directory" className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">{pages.filter(p=>destinations[p.id].some(d=>matches(d,p.label))).map(p=><div key={p.id}><h3 className="mb-2 text-xs font-semibold text-muted">{p.label}</h3><div className="grid gap-2">{destinations[p.id].filter(d=>matches(d,p.label)).map(d=><ControlLink key={d[0]} item={d}/>)}</div></div>)}{!pages.some(p=>destinations[p.id].some(d=>matches(d,p.label)))&&<p className="text-sm text-muted">No matching private desk sections.</p>}</div></details>
  </section>;
}
