import type { ReactNode } from "react";
import { equityObservations, ledgerWindow, positionExposure, workerReading } from "@/lib/mind/trading-analytics";
import type { PaperBook, TradingRow } from "@/lib/mind/trading-overview";

export type TradingPage = "overview"|"markets"|"operations"|"fleet"|"risk"|"accounts"|"system";
export type ChartMode = "equity"|"net"|"drawdown";
export type ChartRange = 1|7|30|90|"all";
export type WorkspaceEmblemId = "adrian"|"dashboard"|"trading"|"chat"|"build"|"intelligence"|"speak"|"browser"|"memory";
const emblems:WorkspaceEmblemId[]=["adrian","dashboard","trading","chat","build","intelligence","speak","browser","memory"];
export function WorkspaceEmblem({id,className=""}:{id:WorkspaceEmblemId;className?:string}) {
  const index=emblems.indexOf(id);
  return <span aria-hidden="true" className={"at-emblem "+className} style={{backgroundPosition:(index%3)*50+"% "+Math.floor(index/3)*50+"%"}}/>;
}
const glyphs:Record<string,string> = {
  overview:"M3 11 12 3l9 8v10h-6v-6H9v6H3Z",
  markets:"M4 20V10m5 10V5m5 15V8m5 12V3",
  operations:"m3 7 9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4",
  fleet:"M12 2l2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6L12 2Z",
  risk:"M12 3 3 7v5c0 5 5 8 9 10 4-2 9-5 9-10V7l-9-4Z",
  accounts:"M4 6c0-2 16-2 16 0s-16 2-16 0Zm0 0v6c0 2 16 2 16 0V6M4 12v6c0 2 16 2 16 0v-6",
  system:"M3 4h18v6H3Zm0 10h18v6H3ZM7 7h.01M7 17h.01",
  lock:"M6 10h12v11H6Zm2 0V7a4 4 0 0 1 8 0v3m-4 4v3",
  share:"M12 16V3m-5 5 5-5 5 5M4 12v9h16v-9",
  refresh:"M20 7a9 9 0 1 0 1 8M20 3v5h-5",
  arrow:"M5 12h14m-5-5 5 5-5 5",
  briefcase:"M3 8h18v13H3ZM8 8V4h8v4M3 13h18",
  receipt:"M5 3h14v18l-3-2-4 2-4-2-3 2ZM8 8h8M8 12h8M8 16h4",
  spark:"M4 17 9 12l4 3 7-8m-5 0h5v5",
  database:"M4 6c0-3 16-3 16 0s-16 3-16 0Zm0 0v12c0 3 16 3 16 0V6M4 12c0 3 16 3 16 0",
  graduation:"m2 8 10-5 10 5-10 5-10-5Zm5 3v6c3 3 7 3 10 0v-6m5-3v8",
  star:"m12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.6-4.5 6.4-.9Z",
};
export function TradingGlyph({name,filled=false}:{name:string;filled?:boolean}) {
  return <svg className="at-glyph" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill={filled?"currentColor":"none"} stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={glyphs[name]??glyphs.system}/></svg>;
}
const formatter=new Intl.NumberFormat("en-US",{maximumFractionDigits:8});
const moneyFormatter=new Intl.NumberFormat("en-US",{minimumFractionDigits:2,maximumFractionDigits:8});
const pctFormatter=new Intl.NumberFormat("en-US",{maximumFractionDigits:1});
function numeric(v:unknown):v is number{return typeof v==="number"&&Number.isFinite(v);}
const n=(v:unknown)=>numeric(v)?formatter.format(v):"—";
const cash=(v:unknown)=>numeric(v)?moneyFormatter.format(v):"—";
const pct=(v:unknown)=>numeric(v)?pctFormatter.format(v*100)+"%":"—";
const str=(v:unknown)=>typeof v==="string"&&v?v.replaceAll("_"," "):"—";
const status=(v:unknown)=>v===true?"Met":v===false?"Not met":"Unverified";
export type TradingNavEntry={id:TradingPage;label:string;description:string};
type FrameProps={page:TradingPage;pages:readonly TradingNavEntry[];onNavigate:(page:TradingPage)=>void;book?:PaperBook;freshness:string;receivedAt?:number;expiresAt?:number;notice:string;waiting:boolean;halted:boolean;canShare:boolean;onShare:()=>void;onCancel:()=>void;onClear:()=>void;authLink:ReactNode;children:ReactNode;footer?:ReactNode};
export function TradingFrame({page,pages,onNavigate,book,freshness,receivedAt,expiresAt,notice,waiting,halted,canShare,onShare,onCancel,onClear,authLink,children,footer}:FrameProps){
  return <section className="at-shell" aria-labelledby="trading-desk-title">
    <div className="at-layout">
      <aside className="at-sidebar">
        <div className="at-brand"><img className="at-brand-mark" src="/trading/trading-welcome.webp" width="65" height="65" alt="" decoding="async"/><div><strong>Adrian Trading</strong><span>Adrian’s Mind OS</span></div></div>
        <nav className="at-nav" aria-label="Trading sections">
          {pages.map(p=><button type="button" key={p.id} className={["overview","markets","operations"].includes(p.id)?"at-nav-primary":"at-nav-secondary"} aria-label={p.label} aria-current={page===p.id?"page":undefined} onClick={()=>onNavigate(p.id)}><TradingGlyph name={p.id}/><span className="at-nav-full">{p.label}</span><span aria-hidden="true" className="at-nav-short">{p.id==="markets"?"Markets":p.id==="operations"?"Operations":p.label}</span></button>)}
          <label className="at-mobile-more" data-active={!["overview","markets","operations"].includes(page)}>
            <TradingGlyph name="system"/>
            <span aria-hidden="true">{page==="fleet"?"AI fleet":page==="risk"?"Risk":page==="accounts"?"Accounts":page==="system"?"System":"More"}</span>
            <select aria-label="More Trading sections" value={["overview","markets","operations"].includes(page)?"":page} onChange={e=>{const target=pages.find(p=>p.id===e.target.value);if(target)onNavigate(target.id);}}>
              <option value="" disabled>More</option>
              {pages.filter(p=>!["overview","markets","operations"].includes(p.id)).map(p=><option key={p.id} value={p.id}>{p.id==="fleet"?"AI fleet":p.id==="risk"?"Risk":p.id==="accounts"?"Accounts":"System"}</option>)}
            </select>
          </label>
        </nav>
        <div className="at-rail-foot"><WorkspaceEmblem id="adrian"/><div><strong>Trading workspace</strong><span>Paper environment</span></div></div>
      </aside>
      <div className="at-main">
        <header className="at-topbar">
          <div className="at-heading">
            <TradingGlyph name="markets"/>
            <h1 id="trading-desk-title">Paper trading desk</h1>
            <span className="at-lock"><TradingGlyph name="lock"/>Live trading locked</span>
          </div>
          <div className="at-actions">
            <button type="button" className="at-button at-primary" onClick={onShare} disabled={!canShare||waiting||halted}>
              <TradingGlyph name="share"/>{waiting?"Sharing…":"Share paper book"}
            </button>
            {waiting?<button type="button" className="at-button" onClick={onCancel}>Cancel sharing</button>:
              <button type="button" className="at-button" onClick={onShare} disabled={!book||!canShare||halted} aria-label="Refresh shared book"><TradingGlyph name="refresh"/>Refresh</button>}
            <details className="at-status-details">
              <summary className="at-button" aria-label="Data and privacy: account connection status">
                <span className={"at-dot "+(book?.bridgeFresh===true&&!halted?"at-dot-recent":"")}/>
                <span>{halted?"Emergency stop on":!book?"Not connected":book.role==="member"?"Separate account":book.bridgeFresh===true?"Recent snapshot":book.bridgeFresh===false?"Historical snapshot":"Unverified snapshot"}</span>
              </summary>
              <div className="at-status-popover">
                <p>Status: {freshness}</p>
                {receivedAt!==undefined&&<p>Shared {new Date(receivedAt).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})} · expires {expiresAt!==undefined?new Date(expiresAt).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}):"—"}</p>}
                <p>{book?.generatedAt?"Book recorded "+new Date(book.generatedAt).toLocaleString()+". ":""}One-time, consent-based data; not live quotes. Requested answers may remain in conversation history.</p>
                <div className="at-actions">{authLink}{book&&<button type="button" className="at-button" onClick={onClear}>Clear shared book</button>}</div>
              </div>
            </details>
          </div>
        </header>
        {notice&&<p className="at-notice" role="status">{notice}</p>}
        {page!=="overview"&&<div className="at-page-title"><TradingGlyph name={page}/><div><h2>{pages.find(p=>p.id===page)?.label}</h2><p>{pages.find(p=>p.id===page)?.description}</p></div></div>}
        <div className="at-content">{children}</div>
        {footer&&<div className="at-footer">{footer}</div>}
      </div>
    </div>
  </section>;
}
function Panel({name,title,action,children,className=""}:{name:string;title:string;action?:ReactNode;children:ReactNode;className?:string}){
  return <section className={"at-panel "+className}><header className="at-panel-title"><h2><TradingGlyph name={name}/>{title}</h2>{action}</header>{children}</section>;
}
function Jump({children,onClick}:{children:ReactNode;onClick:()=>void}){return <button type="button" className="at-jump" onClick={onClick}>{children}<TradingGlyph name="arrow"/></button>;}
function Kpi({name,label,value,detail}:{name:string;label:string;value:string;detail:string}){
  return <div className="at-kpi"><span className="at-kpi-icon"><TradingGlyph name={name}/></span><dl><dt>{label}</dt><dd>{value}</dd><dd className="at-kpi-detail">{detail}</dd></dl></div>;
}
const chartModes:{id:ChartMode;label:string}[]=[{id:"equity",label:"Equity"},{id:"net",label:"Daily change"},{id:"drawdown",label:"Drawdown"}];
const ranges:ChartRange[]=[1,7,30,90,"all"];
function Chart({book,mode,range,onMode,onRange,selected,onSelected}:{book?:PaperBook;mode:ChartMode;range:ChartRange;onMode:(mode:ChartMode)=>void;onRange:(range:ChartRange)=>void;selected:string;onSelected:(date:string)=>void}){
  const points=ledgerWindow(equityObservations(book?.curve)??[],range==="all"?null:range);
  const values=points.filter(p=>numeric(p[mode]));
  const chosen=values.find(p=>p.date===selected)??values[values.length-1];
  const fmt=mode==="drawdown"?pct:n;
  const selectedValue=chosen?fmt(chosen[mode]):null;
  const nums=values.map(p=>p[mode] as number);
  const low=nums.length?Math.min(...nums,...(mode==="equity"?[]:[0])):0;
  const high=nums.length?Math.max(...nums,...(mode==="equity"?[]:[0])):1;
  const first=points.length?Date.parse(points[0].date+"T00:00:00Z"):0;
  const last=points.length?Date.parse(points[points.length-1].date+"T00:00:00Z"):0;
  const x=(date:string)=>last===first?330:58+(Date.parse(date+"T00:00:00Z")-first)/(last-first)*544;
  const y=(v:number)=>high===low?92:168-(v-low)/(high-low)*148;
  const axisDates=points.filter((_,i)=>i===0||i===points.length-1||i%Math.max(1,Math.ceil((points.length-1)/7))===0);
  const segments:typeof values[]=[];
  for(const p of values){
    const prev=segments[segments.length-1];
    if(!prev||Date.parse(p.date)-Date.parse(prev[prev.length-1].date)!==86400000)segments.push([p]);else prev.push(p);
  }
  const line=(p:typeof values)=>p.map((v,i)=>(i?"L":"M")+x(v.date)+" "+y(v[mode] as number)).join(" ");
  return <Panel name="markets" title="Portfolio analytics" className="at-chart-panel">
    <div className="at-chart-controls"><div className="at-segment" role="group" aria-label="Chart metric">{chartModes.map(v=><button key={v.id} type="button" aria-pressed={mode===v.id} onClick={()=>onMode(v.id)}>{v.label}</button>)}</div><div className="at-segment" role="group" aria-label="Recorded date range">{ranges.map(r=><button key={r} type="button" aria-pressed={r===range} onClick={()=>onRange(r)}>{r==="all"?"All":r+"D"}</button>)}</div></div>
    <div className="at-plot" data-selectable={values.length>0}><svg viewBox="0 0 615 193" onClick={event=>{if(!values.length)return;const svg=event.currentTarget;const matrix=svg.getScreenCTM();if(!matrix)return;const pointer=svg.createSVGPoint();pointer.x=event.clientX;pointer.y=event.clientY;const sx=pointer.matrixTransform(matrix.inverse()).x;const closest=values.reduce((a,b)=>Math.abs(x(b.date)-sx)<Math.abs(x(a.date)-sx)?b:a);onSelected(closest.date);}} role="img" aria-label={values.length?chartModes.find(v=>v.id===mode)?.label+" from "+values[0].date+" to "+values[values.length-1].date:"No shared chart data"}>
      <defs><linearGradient id="at-equity-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#56cb9d" stopOpacity=".25"/><stop offset="1" stopColor="#56cb9d" stopOpacity=".015"/></linearGradient></defs>
      {[20,49.6,79.2,108.8,138.4,168].map((t,i)=><g key={t}><line x1="58" y1={t} x2="602" y2={t} className="at-grid-line"/>{values.length>0&&<text x="52" y={t+4} textAnchor="end" className="at-chart-text">{fmt(high-(high-low)*i/5)}</text>}</g>)}
      {[58,126,194,262,330,398,466,534,602].map(t=><line key={t} x1={t} y1="20" x2={t} y2="168" className="at-grid-line"/>)}
      {values.length>0&&mode==="equity"&&segments.filter(v=>v.length>1).map((v,i)=><path key={i} d={line(v)+" L "+x(v[v.length-1].date)+" 168 L "+x(v[0].date)+" 168 Z"} fill="url(#at-equity-fill)"/>)}
      {values.length>0&&mode!=="equity"&&<line x1="58" x2="602" y1={y(0)} y2={y(0)} className="at-axis"/>}
      {mode==="net"?values.map(p=><line key={p.date} x1={x(p.date)} x2={x(p.date)} y1={y(0)} y2={y(p.net!)} stroke={p.net!<0?"#d88c86":"#66d9ad"} strokeWidth="5" vectorEffect="non-scaling-stroke"/>):segments.map((v,i)=><path key={i} d={line(v)} fill="none" stroke={mode==="drawdown"?"#d9b57d":"#65d9ad"} strokeWidth="2" vectorEffect="non-scaling-stroke"/>)}
      {mode!=="net"&&segments.filter(v=>v.length===1).map(v=><circle key={v[0].date} cx={x(v[0].date)} cy={y(v[0][mode] as number)} r="3" fill="#65d9ad"/>)}
      {chosen&&<g><line x1={x(chosen.date)} x2={x(chosen.date)} y1="20" y2="168" className="at-axis"/><circle cx={x(chosen.date)} cy={y(chosen[mode] as number)} r="4" fill="#d6bb8c" stroke="#10221c" strokeWidth="1.5"/></g>}
      {axisDates.map(p=><text key={p.date} x={x(p.date)} y="185" textAnchor={p===points[0]?"start":p===points[points.length-1]?"end":"middle"} className="at-chart-text">{p.date.slice(5)}</text>)}
    </svg>{chosen&&<div className="at-chart-reading" aria-live="polite"><strong>{selectedValue}{mode==="drawdown"?"":" USDT"}</strong><span>{chosen.date} · recorded</span></div>}{!values.length&&<div className="at-chart-empty"><TradingGlyph name="markets"/><strong>{book?"No valid recorded observations":"Share your paper book"}</strong><span>{book?"No line is drawn for unavailable data.":"Portfolio history will appear here after consent."}</span></div>}</div>
    <div className="at-chart-footer">{chosen?<><label>Recorded day <select aria-label="Inspect recorded day" value={chosen.date} onChange={e=>onSelected(e.target.value)}>{values.map(p=><option key={p.date} value={p.date}>{p.date}</option>)}</select></label><strong>{fmt(chosen[mode])}{mode!=="drawdown"?" USDT":""}</strong></>:<span>No simulated or placeholder market series.</span>}<span>Daily ledger · {values.length} readings</span></div>
  </Panel>;
}
export type MarketSymbol="BTC-USDT"|"SOL-MEME";
const instruments:MarketSymbol[]=["BTC-USDT","SOL-MEME"];
function MarketIcon({symbol}:{symbol:MarketSymbol}){return symbol==="BTC-USDT"?<span aria-hidden="true" className="at-market-icon at-btc">₿</span>:<span aria-hidden="true" className="at-market-icon at-sol"><svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 5h15l-4 4H2Zm-4 5h15l4 4H6Zm4 6h15l-4 4H2Z" fill="#92d5bf"/></svg></span>}
function recordedMark(book:PaperBook|undefined,symbol:string){
  const rows=book?.positions?.filter(p=>p.symbol===symbol&&p.status==="open"&&numeric(p.mark));
  if(!rows?.length)return null;
  const first=rows[0].mark;
  return rows.every(r=>r.mark===first)?first:null;
}
const services=[{name:"Cloudflare",desc:"Private desk & snapshot",logo:"/brand/logos/cloudflare.svg",glyph:"system"},{name:"Supabase",desc:"Identity & paper accounts",logo:"/brand/logos/supabase.svg",glyph:"accounts"},{name:"FastAPI",desc:"Private trading runtime",logo:null,glyph:"spark"},{name:"SQLite",desc:"Recorded paper ledger",logo:null,glyph:"database"}] as const;
const agents=[{name:"kronos",label:"Kronos",desc:"Forecast observations",glyph:"markets"},{name:"judges",label:"Judges",desc:"Decision consensus",glyph:"operations"},{name:"risk",label:"Risk",desc:"Capital & exposure protection",glyph:"risk"}];
function StateLabel({value,good=false,tone,description}:{value:string;good?:boolean;tone?:"short"|"locked";description?:string}) {
  return <span title={description} aria-label={description} className={["at-state",good&&"at-state-good",tone&&"at-state-"+tone].filter(Boolean).join(" ")}>{value}</span>;
}
export function ReferenceOverview({book,onNavigate,watchlist,onWatch,mode,range,onMode,onRange,selected,onSelected}:{book?:PaperBook;onNavigate:(page:TradingPage)=>void;watchlist:readonly MarketSymbol[];onWatch:(symbol:MarketSymbol)=>void;mode:ChartMode;range:ChartRange;onMode:(mode:ChartMode)=>void;onRange:(range:ChartRange)=>void;selected:string;onSelected:(date:string)=>void}){
  const exposure=positionExposure(book?.positions,book?.openPositions);
  const complete=exposure?.complete===true&&numeric(exposure.gross)&&exposure.gross>0;
  const decisions=book?.decisions?.slice(0,3);
  const age=book?.bridgeAgeMs;
  const freshness=book?.role==="member"?"Separate account":book?.bridgeFresh===true?"Recent at sharing":book?.bridgeFresh===false?"Historical snapshot":"Not verified";
  const open=book?.positions?.filter(p=>p.status==="open");
  const sides=open&&open.length===book?.openPositions&&open.every(p=>p.side==="long"||p.side==="short")?open.filter(p=>p.side==="long").length+" long · "+open.filter(p=>p.side==="short").length+" short":"Recorded paper positions";
  return <div className="at-overview" data-testid="trading-reference-overview">
    <section className="at-hero"><div className="at-hero-copy"><span className="at-eyebrow">ADRIAN’S MIND OS / TRADING</span><h2>Adrian <span>Trading</span></h2><p>Portfolio · intelligence · protection</p></div><img src="/trading/trading-welcome.webp" alt="" width="300" height="296" fetchPriority="high" decoding="async"/></section>
    <div className="at-kpis"><Kpi name="operations" label="Paper equity" value={cash(book?.equity)} detail="USDT · simulated"/><Kpi name="accounts" label="Paper cash" value={cash(book?.cash)} detail="USDT · recorded"/><Kpi name="briefcase" label="Open positions" value={n(book?.openPositions)} detail={sides}/><Kpi name="markets" label="Data freshness" value={numeric(age)?n(Math.floor(age/1000))+" s":"—"} detail={freshness}/></div>
    {book?.humanAlert===true&&<div role="alert" className="at-attention"><TradingGlyph name="risk"/><strong>Human attention recorded</strong><span>{book.pauseReason||"Review risk and alert records."}</span><Jump onClick={()=>onNavigate("risk")}>Review</Jump></div>}
    <div className="at-middle">
      <Chart book={book} mode={mode} range={range} onMode={onMode} onRange={onRange} selected={selected} onSelected={onSelected}/>
      <div className="at-middle-stack">
        <Panel name="operations" title="Open exposure" action={<Jump onClick={()=>onNavigate("operations")}>Details</Jump>}>
          {exposure?.entries.length?<div className="at-exposure-list">{exposure.entries.slice(0,4).map(row=><div key={row.symbol} className="at-exposure-row"><span>{row.symbol}</span><div className="at-bar"><i style={{width:complete?row.gross/exposure.gross!*100+"%":"0%"}}/></div><strong>{complete?pct(row.gross/exposure.gross!):n(row.gross)}</strong></div>)}</div>:<p className="at-empty">{exposure?.complete?"No open paper exposure.":"No shared exposure readings."}</p>}
          <p className="at-micro">{complete?"Share of recorded gross exposure":exposure?.entries.length?"Partial recorded notionals (USDT); percentage withheld":"Gross size × recorded mark"}</p>
        </Panel>
        <Panel name="receipt" title="Recent decisions" action={<Jump onClick={()=>onNavigate("operations")}>View all</Jump>}>
          {decisions?.length?<div className="at-rows">{decisions.map((d,i)=><div key={i} className="at-decision"><strong>{str(d.details.symbol)}</strong><StateLabel value={str(d.details.direction)} good={d.details.direction==="long"} tone={d.details.direction==="short"?"short":undefined}/><span>{str(d.details.status)}</span></div>)}</div>:<p className="at-empty">{decisions?"No recorded decisions.":"Decisions not shared."}</p>}
        </Panel>
      </div>
      <Panel name="markets" title="Markets & watchlist" action={<Jump onClick={()=>onNavigate("markets")}>View all</Jump>} className="at-watch-panel">
        <div className="at-watch-label"><span>Symbol</span><span>Recorded mark</span><span>24h change</span></div>
        {instruments.map(s=><div className="at-watch-row" key={s}><div className="at-watch-symbol"><button type="button" className="at-star" aria-label={(watchlist.includes(s)?"Remove ":"Add ")+s+(watchlist.includes(s)?" from watchlist":" to watchlist")} aria-pressed={watchlist.includes(s)} onClick={()=>onWatch(s)}><TradingGlyph name="star" filled={watchlist.includes(s)}/></button><MarketIcon symbol={s}/><strong>{s}</strong></div><span>{n(recordedMark(book,s))}</span><span aria-label="24 hour change unavailable">—</span></div>)}
        <button type="button" className="at-button at-wide" onClick={()=>onNavigate("markets")}>Manage watchlist <TradingGlyph name="arrow"/></button><p className="at-micro">Recorded open-position marks only. No live exchange quote or 24h change feed.</p>
      </Panel>
    </div>
    <details className="at-mobile-directory" aria-label="Trading category shortcuts">
      <summary className="at-mobile-directory-title"><strong>Explore all categories</strong><span>6 views <TradingGlyph name="arrow"/></span></summary>
      <div className="at-mobile-directory-grid">
        {([{id:"markets",label:"Markets & watchlist"},{id:"operations",label:"Positions & decisions"},{id:"fleet",label:"AI fleet"},{id:"risk",label:"Risk & protection"},{id:"accounts",label:"Accounts & capital"},{id:"system",label:"System"}] as const).map(item=><button key={item.id} type="button" onClick={()=>onNavigate(item.id)}><TradingGlyph name={item.id}/><span>{item.label}</span><TradingGlyph name="arrow"/></button>)}
      </div>
    </details>
    <div className="at-bottom">
      <Panel name="fleet" title="AI fleet" action={<Jump onClick={()=>onNavigate("fleet")}>Manage fleet</Jump>}>{agents.map(a=>{const row=book?.agents?.find(r=>r.name===a.name);const value=row?workerReading(row,book?.bridgeFresh??null):"Not shared";return <div className="at-service-row" key={a.name}><span className="at-service-icon"><TradingGlyph name={a.glyph}/></span><div><strong>{a.label}</strong><small>{a.desc}</small></div><StateLabel value={value==="Recent at snapshot"?"Recent":value} description={value} good={value==="Recent at snapshot"}/></div>})}</Panel>
      <Panel name="risk" title="Risk & protection" action={<Jump onClick={()=>onNavigate("risk")}>Open</Jump>}><div className="at-service-row"><span className="at-service-icon"><TradingGlyph name="graduation"/></span><div><strong>Graduation evidence</strong><small>{n(book?.elapsedDays)} full paper days</small></div><StateLabel value={status(book?.gateMet)} good={book?.gateMet===true}/></div><div className="at-service-row"><span className="at-service-icon"><TradingGlyph name="lock"/></span><div><strong>Live trading gate</strong><small>Paper-only runtime</small></div><StateLabel value="Locked" tone="locked"/></div><div className="at-service-row"><span className="at-service-icon"><TradingGlyph name="receipt"/></span><div><strong>Control receipts</strong><small>Recorded command history</small></div><StateLabel value={book?.actions?book.actions.length+" shared":"Not shared"}/></div></Panel>
      <Panel name="system" title="System infrastructure" action={<Jump onClick={()=>onNavigate("system")}>All services</Jump>}>{services.map(s=><div className="at-service-row" key={s.name}><span className="at-service-icon">{s.logo?<img src={s.logo} alt="" width="22" height="22" loading="lazy" decoding="async"/>:<TradingGlyph name={s.glyph}/>}</span><div><strong>{s.name}</strong><small>{s.desc}</small></div><StateLabel value="Configured"/></div>)}<p className="at-micro">Architecture, not verified connectivity.</p></Panel>
    </div>
  </div>;
}
