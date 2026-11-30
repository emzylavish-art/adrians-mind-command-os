import { useEffect, useRef, useState } from "react";
import { ExternalLink, ShieldCheck } from "lucide-react";
import { ADRIAN_TRADING_ORIGIN, FLEET_ORIGIN, BOOK_TTL_MS, readPaperBook, shareBook, sharedBook, clearSharedBook, type PaperBook } from "@/lib/mind/trading-overview";

type Row = Record<string, string | number | boolean | null>;
const pages = [
  { id: "overview", label: "Overview" }, { id: "markets", label: "Markets & research" },
  { id: "operations", label: "Operations" }, { id: "fleet", label: "AI fleet" },
  { id: "risk", label: "Risk & protection" }, { id: "accounts", label: "Accounts & capital" },
  { id: "system", label: "System" },
] as const;
type Page = (typeof pages)[number]["id"];
const destinations: Record<Page, [string, string][]> = {
  overview: [["/", "The book"]],
  markets: [],
  operations: [["/decisions", "Decisions"], ["/record", "Record"]],
  fleet: [["/bots", "Bots"]],
  risk: [["/gate", "Gate"], ["/risk", "Risk"], ["/override", "Override"], ["/mode", "Mode"]],
  accounts: [["/accounts", "Accounts"], ["/compliance", "Compliance"], ["/settings", "Settings"]],
  system: [["/monitor", "Monitor"], ["/alerts", "Alerts"], ["/upstream", "Upstream"], ["/recovery", "Recovery"], ["/audit", "Audit"]],
};
const buttonClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-line px-3 py-2 text-sm font-medium hover:bg-fg/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2";
type Pending = { popup: Window; nonce: string; timeout: number; poll: number };
function stop(pending: Pending | null) {
  if (!pending) return;
  window.clearTimeout(pending.timeout);
  window.clearInterval(pending.poll);
  try { pending.popup.close(); } catch { /* external window may have closed */ }
}
function amount(value: number | null) {
  return value === null ? "—" : new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 }).format(value) + " USDT";
}
function value(v: unknown): string {
  return v === null || v === undefined ? "—" : typeof v === "boolean" ? v ? "Yes" : "No" : typeof v === "number" ? new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 }).format(v) : String(v);
}
const pct = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? value(v * 100) + "%" : "—";
function Metric({ label, reading }: { label: string; reading: string }) {
  return <div className="min-w-0 rounded-lg border border-line p-3 sm:p-4">
    <dt className="text-xs text-muted">{label}</dt>
    <dd className="mt-2 break-words text-lg font-semibold tabular-nums sm:text-xl">{reading}</dd>
  </div>;
}
function DeskLink({ path, label, onClick }: { path: string; label: string; onClick?: () => void }) {
  return <a className={buttonClass} href={FLEET_ORIGIN + path} target="_blank" rel="noopener noreferrer" onClick={onClick}>{label}<ExternalLink aria-hidden="true" size={14} /></a>;
}
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="grid min-w-0 gap-3 rounded-xl border border-line p-3 sm:p-4"><h2 className="text-base font-semibold">{title}</h2>{children}</section>;
}
function Records({ data, columns, empty = "No records in this shared book." }: { data: Row[] | null | undefined; columns: [string, string][]; empty?: string }) {
  if (!data) return <p className="text-sm text-muted">Not available in this shared account or source.</p>;
  if (!data.length) return <p className="text-sm text-muted">{empty}</p>;
  return <div className="grid min-w-0 divide-y divide-line">
    {data.map((row, i) => <dl key={i} className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2 py-3 md:grid-cols-3 xl:grid-cols-4">
      {columns.map(([key, name]) => <div key={key} className="min-w-0"><dt className="text-xs text-muted">{name}</dt><dd className="break-words text-sm tabular-nums">{value(row[key])}</dd></div>)}
    </dl>)}
  </div>;
}
function EquityChart({ book }: { book: PaperBook | undefined }) {
  const [rangeChoice, setRangeChoice] = useState("all");
  const observations = (book?.curve ?? []).filter(row => typeof row.equity === "number" && typeof row.date === "string");
  const points = rangeChoice === "all" ? observations : observations.slice(-Number(rangeChoice));
  if (points.length < 2) return <p className="text-sm text-muted">{book?.curve ? "At least two recorded equity observations are needed for a chart." : "Equity history is not available."}</p>;
  const y = points.map(p => p.equity as number);
  const min = Math.min(...y), max = Math.max(...y), range = max - min;
  const path = y.map((n, i) => (i ? "L" : "M") + (12 + i / (y.length - 1) * 576).toFixed(2) + " " + (range ? 114 - (n - min) / range * 94 : 67).toFixed(2)).join(" ");
  return <figure className="min-w-0"><div className="mb-3 flex flex-wrap items-center justify-between gap-2"><label className="text-xs text-muted">Recorded observations <select className="ml-2 min-h-11 rounded-lg border border-line bg-bg px-2" value={rangeChoice} onChange={e => setRangeChoice(e.target.value)}><option value="all">All</option><option value="30">Last 30</option><option value="7">Last 7</option></select></label><span className="text-xs text-muted">{points.length} observations</span></div><dl className="mb-3 grid grid-cols-2 gap-2"><Metric label="Observed low" reading={amount(min)}/><Metric label="Observed high" reading={amount(max)}/></dl>
    <svg viewBox="0 0 600 134" className="block h-auto w-full" role="img" aria-label={"Recorded paper equity from " + value(y[0]) + " to " + value(y[y.length - 1]) + " USDT"}>
      {[20, 67, 114].map(t => <line key={t} x1="12" x2="588" y1={t} y2={t} stroke="currentColor" opacity=".13" />)}
      <path d={path} fill="none" stroke="currentColor" strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
    <figcaption className="flex flex-wrap justify-between gap-2 text-xs text-muted"><span>{value(points[0].date)} · {value(y[0])} USDT</span><span>{value(points.at(-1)?.date)} · {value(y.at(-1))} USDT</span></figcaption>
    <p className="mt-2 text-xs text-muted">Recorded observations, evenly spaced by observation; not a continuous price feed.</p>
  </figure>;
}
const portraitFiles: Record<string, string> = { doorman: "door", risk: "risk", kronos: "kronos", solana_sensor: "sensor", judges: "judge", critic: "critic", execution: "execution", reporter: "reporter", memory: "memory", news: "news", book: "book", brain: "brain", watch: "watch", ledger: "ledger", gate: "gate" };
const roleLabels: Record<string, string> = { doorman: "Routing & coordination", risk: "Risk veto & limits", kronos: "Forecasting", solana_sensor: "Solana market sensor", judges: "Decision consensus", critic: "Independent criticism", execution: "Simulated fills", reporter: "Reporting", memory: "Loss review", telegram: "Messaging runtime", api: "Private desk API" };
function AgentList({ data }: { data: Row[] | null | undefined }) {
  if (!data?.length) return <p className="text-sm text-muted">{data ? "No worker records in the shared book." : "Share an owner paper book to see recorded worker readings."}</p>;
  return <div className="grid min-w-0 gap-2 sm:grid-cols-2 xl:grid-cols-3">
    {data.map((agent, i) => {
      const name = typeof agent.name === "string" ? agent.name : "", file = portraitFiles[name];
      return <article className="flex min-w-0 items-center gap-3 rounded-lg border border-line p-3" key={i}>
        {file ? <img src={FLEET_ORIGIN + "/portraits/" + file + ".jpg"} width={44} height={56} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-14 w-11 shrink-0 rounded-md object-cover" onError={event => { event.currentTarget.hidden = true; }} /> : <span aria-hidden="true" className="flex h-12 w-11 shrink-0 items-center justify-center rounded-md border border-line font-semibold">{name.slice(0, 2).toUpperCase()}</span>}
        <div className="min-w-0"><h3 className="break-words text-sm font-semibold capitalize">{name.replaceAll("_", " ") || "Unnamed worker"}</h3>
          <p className="text-xs text-muted">{roleLabels[name] ?? "Fleet worker"}</p><p className="mt-1 text-xs">{agent.loaded === true ? "Heartbeat recorded" : agent.loaded === false ? "No heartbeat recorded" : "State unavailable"} · {value(agent.heartbeatAge)} s at snapshot</p></div>
      </article>;
    })}
  </div>;
}
export default function TradingWorkspace({ ownerId, halted = false }: { ownerId?: string | null; halted?: boolean }) {
  const [page, setPage] = useState<Page>("overview");
  const [directoryQuery, setDirectoryQuery] = useState("");
  const [positionQuery, setPositionQuery] = useState("");
  const [notice, setNotice] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [, refresh] = useState(0);
  const pending = useRef<Pending | null>(null);
  const current = typeof window !== "undefined" && !halted ? sharedBook(ownerId) : null;
  const book = current?.book;
  function cancel() { stop(pending.current); pending.current = null; setWaiting(false); }
  function clear() { cancel(); clearSharedBook(); refresh(n => n + 1); setNotice("Shared book cleared. This does not sign out of the private desk."); }
  useEffect(() => {
    function receive(event: MessageEvent<unknown>) {
      const active = pending.current;
      if (!active || !ownerId || halted || event.origin !== FLEET_ORIGIN || event.source !== active.popup) return;
      const next = readPaperBook(event.data, active.nonce);
      if (!next || !shareBook(ownerId, next)) return;
      stop(active); pending.current = null;
      setWaiting(false); refresh(n => n + 1);
      setNotice("Paper book received. It can be read in this workspace and EVE for ten minutes; it is not a live feed.");
    }
    function clearSession() { stop(pending.current); pending.current = null; clearSharedBook(); setWaiting(false); refresh(n => n + 1); setNotice("Trading connection cleared."); }
    window.addEventListener("message", receive);
    window.addEventListener("pagehide", clearSession);
    window.addEventListener("adrian-auth-changed", clearSession);
    const timer = window.setInterval(() => refresh(n => n + 1), 3000);
    return () => { window.removeEventListener("message", receive); window.removeEventListener("pagehide", clearSession); window.removeEventListener("adrian-auth-changed", clearSession); window.clearInterval(timer); stop(pending.current); pending.current = null; };
  }, [ownerId, halted]);
  function connect() {
    cancel(); clearSharedBook(); refresh(n => n + 1);
    if (halted || !ownerId || ownerId === "dev-user") { setNotice("Sign in to Adrian and release the emergency stop before sharing Trading data."); return; }
    if (window.location.origin !== ADRIAN_TRADING_ORIGIN) { setNotice("Private overview sharing is restricted to the canonical Adrian production site. Use the private desk here."); return; }
    try {
      const nonce = window.crypto.randomUUID();
      const popup = window.open(FLEET_ORIGIN + "/adrian-overview#nonce=" + encodeURIComponent(nonce), "_blank");
      if (!popup) throw new Error("popup blocked");
      const fail = (message: string) => {
        if (pending.current?.nonce !== nonce) return;
        stop(pending.current); pending.current = null; setWaiting(false); setNotice(message);
      };
      const timeout = window.setTimeout(() => fail("Sharing timed out. Retry or use the private desk."), 180000);
      const poll = window.setInterval(() => { if (popup.closed) fail("The sharing window closed or was isolated by the browser. Retry or open the private desk."); }, 800);
      pending.current = { popup, nonce, timeout, poll };
      setWaiting(true); setNotice("Sign in if necessary and select Share paper book in the trading window.");
    } catch { setNotice("The sharing window could not open. Allow pop-ups or use the private desk."); }
  }
  const freshness = halted ? "Emergency stop on" : !book ? "Not connected" : book.role === "member" ? "Separate paper account" : !book.hasSnapshot ? "No saved fleet book" : book.bridgeFresh === true ? "Bridge reachable when shared · current health unverified" : book.bridgeFresh === false ? "Last saved book · bridge unavailable" : "Bridge freshness unverified";
  return <section aria-labelledby="trading-desk-title" className="mx-auto grid w-full min-w-0 max-w-6xl gap-4 px-3 py-4 sm:px-6 sm:py-6">
    <header className="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
      <div className="flex min-w-0 items-center gap-3">
        <svg aria-hidden="true" viewBox="0 0 48 48" width="44" height="44" className="shrink-0 rounded-xl border border-line"><path d="M8 37 24 8 40 37h-7L24 20 15 37Z" fill="currentColor"/><path d="M16 31 24 24 32 31" fill="none" stroke="#ba9361" strokeWidth="3" strokeLinecap="round"/></svg>
        <div className="min-w-0"><p className="text-xs uppercase tracking-wider text-muted">Adrian / Trading</p><h1 id="trading-desk-title" className="mt-1 text-2xl font-semibold">Paper trading desk</h1><p className="mt-1 text-sm text-muted">Portfolio, intelligence and fleet operations.</p></div>
      </div>
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-xs"><ShieldCheck aria-hidden="true" size={15} /> Live trading locked</span>
    </header>
    <div className="grid min-w-0 gap-3 rounded-xl border border-line p-3 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0"><p className="text-sm font-medium">{freshness}</p><p className="mt-1 text-xs text-muted">{book ? "Shared " + new Date(current!.receivedAt).toLocaleString() + " · expires after " + BOOK_TTL_MS / 60000 + " minutes" : "No private trading data has been shared."}</p>{book?.generatedAt && <p className="text-xs text-muted">Book timestamp: {new Date(book.generatedAt).toLocaleString()}</p>}</div>
        <div className="flex flex-wrap gap-2"><button type="button" className={buttonClass} onClick={connect} disabled={waiting || halted || !ownerId || ownerId === "dev-user"}>{book ? "Refresh shared book" : "Share paper book"}</button>{(book || waiting) && <button type="button" className={buttonClass} onClick={clear}>{waiting ? "Cancel sharing" : "Clear shared book"}</button>}<DeskLink path="/login" label="Sign in to Trading" onClick={clear} /></div>
      </div>
      <p role="status" className="text-xs text-muted">{notice || "A shared book is a one-time read, not a live connection. Requested Chat or Build answers may remain in normal conversation history."}</p>
    </div>
    <div className="grid min-w-0 gap-4 lg:grid-cols-[180px_minmax(0,1fr)]">
      <nav aria-label="Trading sections" className="flex flex-wrap content-start gap-1 lg:flex-col">
        {pages.map(item => <button type="button" key={item.id} aria-current={page === item.id ? "page" : undefined} onClick={() => setPage(item.id)} className={"min-h-11 rounded-lg px-3 py-2 text-left text-sm " + (page === item.id ? "border border-line bg-fg/5 font-semibold" : "text-muted hover:bg-fg/5")}>{item.label}</button>)}
      </nav>
      <div className="grid min-w-0 content-start gap-4">
        {page === "overview" && <>
          <dl className="grid min-w-0 grid-cols-2 gap-2 xl:grid-cols-4">
            <Metric label="Paper equity" reading={amount(book?.equity ?? null)}/><Metric label="Paper cash" reading={amount(book?.cash ?? null)}/>
            <Metric label="Open positions" reading={value(book?.openPositions)}/><Metric label="Full paper days" reading={value(book?.elapsedDays)}/>
          </dl>
          <Section title="Equity history"><EquityChart book={book}/></Section>
          <Section title="System summary"><p className="text-sm text-muted">Paper decisions: {book?.paused === null || book?.paused === undefined ? "Unknown" : book.paused ? "Paused" : "Reported resumed"} · Gate: {value(book?.gateMet)}</p><p className="text-xs text-muted">Ask EVE: “Trading overview”, “Trading positions”, “Trading risk” or “Trading tools”. The same shared book is available through explicit reads in Chat, Build, Speak and Intelligence.</p></Section>
        </>}
        {page === "markets" && <>
          <Section title="Configured market scope"><p className="text-sm">BTC-USDT · SOL-MEME</p><p className="text-sm text-muted">Fleet configuration, not active quotes or verified market connections. Forex, external news, sentiment and other markets are not marked operational without evidence.</p></Section>
          <Section title="Recorded forecasts"><Records data={book?.forecasts} columns={[["symbol","Symbol"],["timestamp","Recorded at"],["modelStatus","Model"],["method","Method"]]}/><p className="text-xs text-muted">Forecasts are historical records and not trading recommendations or live quotes.</p></Section>
        </>}
        {page === "operations" && <>
          <Section title="Position records"><label className="grid gap-1 text-xs text-muted">Filter recorded positions<input className="min-h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm" value={positionQuery} onChange={e => setPositionQuery(e.target.value)} placeholder="Symbol, side or status" /></label><Records data={book?.positions?.filter(row => [row.symbol,row.side,row.status].some(v => String(v ?? "").toLowerCase().includes(positionQuery.trim().toLowerCase()))) ?? book?.positions} columns={[["symbol","Symbol"],["side","Side"],["status","State"],["size","Size"],["entry","Entry"],["mark","Mark"],["pnl","Unrealized P/L"],["openedAt","Opened"]]}/></Section>
          <Section title="Decision history">{book?.decisions?.length ? book.decisions.map((d,i) => <details key={i} className="rounded-lg border border-line p-3"><summary className="cursor-pointer break-words text-sm font-medium">{value(d.details.symbol)} · {value(d.details.direction)} · {value(d.details.status)}</summary><Records data={[d.details]} columns={[["timestamp","Timestamp"],["confidence","Confidence"],["size","Size"],["riskStatus","Risk"],["riskReason","Reason"],["critic","Critic"]]}/><h3 className="mt-2 text-xs font-semibold">Judge votes</h3><Records data={d.judges} columns={[["role","Judge"],["direction","Vote"],["confidence","Confidence"]]}/></details>) : <p className="text-sm text-muted">{book?.decisions ? "No decisions recorded in this book." : "Decision records unavailable."}</p>}</Section>
          <Section title="Performance"><dl className="grid grid-cols-2 gap-2 sm:grid-cols-3"><Metric label="Drawdown" reading={pct(book?.metrics?.drawdown)}/><Metric label="Recorded paper fees" reading={value(book?.metrics?.fees)}/><Metric label="Risk veto rate" reading={pct(book?.metrics?.riskVetoRate)}/></dl><EquityChart book={book}/></Section>
        </>}
        {page === "fleet" && <Section title="Worker directory"><AgentList data={book?.agents}/><p className="text-xs text-muted">Original role portraits are reused from the fleet. Heartbeats describe the saved snapshot, not current uptime or connected Telegram bots.</p></Section>}
        {page === "risk" && <>
          <Section title="Paper control center"><p className="text-sm text-muted">Controls run in the authenticated private desk. Opening a control does not submit a command.</p><div className="grid gap-2 sm:grid-cols-2">{[["/override","Pause, resume and emergency controls"],["/mode","Execution mode and safety lock"],["/risk","Exposure and risk limits"],["/decisions","Review or reject decisions"]].map(([path,label]) => <DeskLink key={path} path={path} label={label}/>)}</div></Section><Section title="Paper trading gate"><Records data={book?.gate ? [book.gate] : null} columns={[["reason","Reason"],["closedTrades","Closed trades"],["approval","Approval recorded"],["expectancy","Positive expectancy"],["soakMet","Soak met"],["promotionAllowed","Promotion allowed"]]}/></Section>
          <Section title="Risk limits"><Records data={book?.risk} columns={[["name","Limit"],["value","Recorded setting"]]}/><p className="text-sm text-muted">Live execution remains hard-locked. Paper pause, resume and override controls require the private owner desk; Adrian’s emergency stop is separate from the fleet runtime.</p></Section>
        </>}
        {page === "accounts" && <>
          <Section title="Account & session"><p className="text-sm text-muted">Adrian sign-in does not grant Trading authorization. Shared role: {book?.role ?? "not verified"}.</p><div className="flex flex-wrap gap-2"><DeskLink path="/login" label="Sign in / recovery" onClick={clear}/><DeskLink path="/signup" label="Create paper account" onClick={clear}/><DeskLink path="/" label="Open private desk / sign out" onClick={clear}/></div><p className="text-xs text-muted">Use Sign out inside the private desk to revoke its session. Clearing the book only clears Adrian's active copy.</p></Section>
          <dl className="grid grid-cols-2 gap-2"><Metric label="Paper equity" reading={amount(book?.equity ?? null)}/><Metric label="Paper cash" reading={amount(book?.cash ?? null)}/></dl>
          <Section title="Simulated cash movements"><Records data={book?.transactions} columns={[["kind","Type"],["amount","Amount"],["timestamp","Recorded at"]]}/></Section>
        </>}
        {page === "system" && <>
          <Section title="Runtime diagnostics"><dl className="grid grid-cols-2 gap-2"><Metric label="Events per minute" reading={value(book?.metrics?.eventsPerMinute)}/><Metric label="Decision latency (ms)" reading={value(book?.metrics?.decisionLatency)}/><Metric label="Bridge age at sharing (s)" reading={book?.bridgeAgeMs == null ? "—" : value(Math.floor(book.bridgeAgeMs / 1000))}/></dl><p className="text-xs text-muted">The doorman is private; this connection cannot start or stop workers.</p></Section>
          <Section title="Ledger audit"><Records data={book?.audit} columns={[["action","Action"],["timestamp","Time"],["live","Live order"]]}/></Section>
        </>}
        {destinations[page].length > 0 && <Section title="Private desk sections"><div className="flex flex-wrap gap-2">{destinations[page].map(([path,label]) => <DeskLink key={path} path={path} label={label}/>)}</div><p className="text-xs text-muted">Private authenticated pages open separately. No financial command is sent from this workspace.</p></Section>}
      </div>
    </div>
    <details className="rounded-xl border border-line p-3"><summary className="cursor-pointer text-sm font-medium">All 16 private desk destinations</summary><label className="mt-3 grid gap-1 text-xs text-muted">Search private desk destinations<input className="min-h-11 rounded-lg border border-line bg-bg px-3 text-sm" value={directoryQuery} onChange={e => setDirectoryQuery(e.target.value)} placeholder="Search sections" /></label><div className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3" role="region" aria-label="Workspace directory">{pages.filter(p => destinations[p.id].some(([path,label]) => (p.label+" "+path+" "+label).toLowerCase().includes(directoryQuery.trim().toLowerCase()))).map(p => <div key={p.id}><h3 className="mb-2 text-xs font-semibold text-muted">{p.label}</h3><div className="flex flex-wrap gap-1">{destinations[p.id].filter(([path,label]) => (p.label+" "+path+" "+label).toLowerCase().includes(directoryQuery.trim().toLowerCase())).map(([path,label]) => <DeskLink key={path} path={path} label={label}/>)}</div></div>)}</div></details>
  </section>;
}
