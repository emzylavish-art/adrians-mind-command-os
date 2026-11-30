import { useEffect, useRef, useState } from "react";
import { ExternalLink, ShieldCheck } from "lucide-react";
import { ADRIAN_TRADING_ORIGIN, FLEET_ORIGIN, readPaperOverview, type PaperOverview } from "@/lib/mind/trading-overview";

const destinations = [
  { title: "Book", links: [["/", "The book"], ["/gate", "Gate"]] },
  { title: "Review", links: [["/decisions", "Decisions"], ["/record", "Record"], ["/risk", "Risk"], ["/bots", "Bots"]] },
  { title: "Control", links: [["/override", "Override"], ["/mode", "Mode"]] },
  { title: "Capital", links: [["/accounts", "Accounts"], ["/compliance", "Compliance"]] },
  { title: "House", links: [["/monitor", "Monitor"], ["/alerts", "Alerts"], ["/upstream", "Upstream"], ["/recovery", "Recovery"], ["/audit", "Audit"], ["/settings", "Settings"]] },
];
const buttonClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-panel border border-line px-3 py-2 text-sm font-medium hover:bg-fg/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2";
type Pending = { popup: Window; nonce: string; timeout: number; poll: number };
type View = { phase: "idle" | "waiting" | "ready" | "error"; note: string; overview: PaperOverview | null };
const initial: View = { phase: "idle", note: "No private trading data has been imported.", overview: null };

function stop(pending: Pending | null) {
  if (!pending) return;
  window.clearTimeout(pending.timeout);
  window.clearInterval(pending.poll);
  try { pending.popup.close(); } catch { /* external window may have closed */ }
}
function amount(value: number | null) {
  return value === null ? "—" : new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 }).format(value) + " USDT";
}
function metric(value: number | null) {
  return value === null ? "—" : String(value);
}
function Metric({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0 rounded-panel border border-line p-3 sm:p-4">
    <dt className="text-xs text-muted">{label}</dt>
    <dd className="mt-1 break-words text-lg font-semibold tabular-nums">{value}</dd>
  </div>;
}
export default function TradingWorkspace() {
  const [view, setView] = useState<View>(initial);
  const pending = useRef<Pending | null>(null);
  const expiry = useRef<number | undefined>(undefined);
  const clear = () => {
    stop(pending.current);
    pending.current = null;
    window.clearTimeout(expiry.current);
    setView(initial);
  };

  useEffect(() => {
    function receive(event: MessageEvent<unknown>) {
      const active = pending.current;
      if (!active || event.origin !== FLEET_ORIGIN || event.source !== active.popup) return;
      const overview = readPaperOverview(event.data, active.nonce);
      if (!overview) return;
      pending.current = null;
      stop(active);
      window.clearTimeout(expiry.current);
      setView({ phase: "ready", overview, note: "One-time paper overview received. This is not a live feed." });
      expiry.current = window.setTimeout(() => setView({ ...initial, note: "Overview expired. Share again to refresh." }), 120000);
    }
    function forgetOnPageHide() {
      stop(pending.current);
      pending.current = null;
      window.clearTimeout(expiry.current);
      setView(initial);
    }
    window.addEventListener("message", receive);
    window.addEventListener("pagehide", forgetOnPageHide);
    return () => {
      window.removeEventListener("message", receive);
      window.removeEventListener("pagehide", forgetOnPageHide);
      stop(pending.current);
      pending.current = null;
      window.clearTimeout(expiry.current);
    };
  }, []);

  function connect() {
    clear();
    if (window.location.origin !== ADRIAN_TRADING_ORIGIN) {
      setView({ ...initial, phase: "error", note: "Private overview sharing is restricted to the canonical Adrian production site. Use the private desk here." });
      return;
    }
    try {
      const nonce = window.crypto.randomUUID();
      const popup = window.open(FLEET_ORIGIN + "/adrian-overview#nonce=" + encodeURIComponent(nonce), "_blank");
      if (!popup) throw new Error("popup blocked");
      const fail = (note: string) => {
        if (pending.current?.nonce !== nonce) return;
        stop(pending.current);
        pending.current = null;
        setView({ ...initial, phase: "error", note });
      };
      const timeout = window.setTimeout(() => fail("Sharing timed out. Retry or open the private desk."), 180000);
      const poll = window.setInterval(() => {
        if (popup.closed) fail("The sharing window closed or your browser isolated it. Open the private desk or retry.");
      }, 800);
      pending.current = { popup, nonce, timeout, poll };
      setView({ ...initial, phase: "waiting", note: "Complete sign-in if required and choose Share in the trading window." });
    } catch {
      setView({ ...initial, phase: "error", note: "The sharing window could not open. Allow pop-ups or use the private desk." });
    }
  }
  const o = view.overview;
  const freshness = !o ? "Not connected" : o.role === "member" ? "Separate paper account" :
    !o.hasSnapshot ? "No saved fleet book" : o.bridgeFresh === true ? "Bridge reported reachable at import" :
    o.bridgeFresh === false ? "Last saved book · bridge unavailable" : "Bridge freshness unverified";
  return (
    <section aria-labelledby="trading-desk-title" className="mx-auto grid w-full min-w-0 max-w-6xl gap-5 px-3 py-4 sm:px-6 sm:py-6">
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wider text-muted">Adrian’s Mind OS / Trading</p>
          <h1 id="trading-desk-title" className="mt-1 text-2xl font-semibold sm:text-3xl">Paper trading desk</h1>
          <p className="mt-1 max-w-xl text-sm text-muted">Review the fleet and your simulated account. Private trading controls remain in the authenticated desk.</p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-panel border border-line px-2.5 py-1.5 text-xs"><ShieldCheck aria-hidden="true" size={15} /> Live trading locked</span>
      </header>

      <section aria-label="Trading overview" className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Account overview</h2>
            <p className="mt-1 text-sm text-muted">{freshness}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={buttonClass} onClick={connect} disabled={view.phase === "waiting"}>{o ? "Refresh overview" : "Share paper overview"}</button>
            {(o || view.phase === "waiting") && <button type="button" className={buttonClass} onClick={clear}>{o ? "Clear overview" : "Cancel sharing"}</button>}
          </div>
        </div>
        <dl className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
          <Metric label="Paper equity" value={amount(o?.equity ?? null)} />
          <Metric label="Paper cash" value={amount(o?.cash ?? null)} />
          <Metric label="Open paper positions" value={metric(o?.openPositions ?? null)} />
          <Metric label="Full paper days" value={metric(o?.elapsedDays ?? null)} />
        </dl>
        <div className="rounded-panel border border-line p-3 text-sm">
          <p role="status" aria-live="polite">{view.note}</p>
          {o?.generatedAt && <p className="mt-1 text-xs text-muted">Snapshot timestamp: {new Date(o.generatedAt).toLocaleString()}</p>}
          {o?.bridgeAgeMs !== null && o?.bridgeAgeMs !== undefined && <p className="mt-1 text-xs text-muted">Reported bridge age when shared: {Math.floor(o.bridgeAgeMs / 1000)} seconds.</p>}
          {o?.role === "owner" && <p className="mt-1 text-xs text-muted">Paper decisions: {o.paused === null ? "Unknown" : o.paused ? "Paused" : "Reported resumed"} · Gate: {o.gateMet === null ? "Unknown" : o.gateMet ? "Reported met; live still locked" : "Not met"}</p>}
          <p className="mt-1 text-xs text-muted">Shared data stays in this mounted page for up to two minutes, never in account storage. Clear it before switching trading accounts.</p>
        </div>
      </section>

      <section aria-label="Trading account access" className="grid gap-3 rounded-panel border border-line p-3 sm:p-4">
        <div>
          <h2 className="text-base font-semibold">Trading account</h2>
          <p className="mt-1 text-sm text-muted">Trading uses a separate private session. Adrian sign-in is not a trading sign-in. Account and fleet permissions are enforced at the private desk.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a className={buttonClass} href={FLEET_ORIGIN + "/login"} target="_blank" rel="noopener noreferrer" onClick={clear}>Sign in to trading <ExternalLink aria-hidden="true" size={14} /></a>
          <a className={buttonClass} href={FLEET_ORIGIN + "/signup"} target="_blank" rel="noopener noreferrer" onClick={clear}>Create paper account <ExternalLink aria-hidden="true" size={14} /></a>
          <a className={buttonClass} href={FLEET_ORIGIN + "/"} target="_blank" rel="noopener noreferrer" onClick={clear}>Open private desk / sign out <ExternalLink aria-hidden="true" size={14} /></a>
        </div>
        <p className="text-xs text-muted">Use Sign out inside the private desk to end its session. Clearing the overview does not revoke your trading session.</p>
      </section>

      <section aria-labelledby="trading-directory-title" className="grid min-w-0 gap-3">
        <div>
          <h2 id="trading-directory-title" className="text-base font-semibold">Workspace directory</h2>
          <p className="mt-1 text-sm text-muted">All 16 private desk sections, organized by purpose. Each link opens the original authenticated section in a new tab.</p>
        </div>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {destinations.map(group => <div key={group.title} className="min-w-0 rounded-panel border border-line p-3 sm:p-4">
            <h3 className="mb-2 text-sm font-semibold">{group.title}</h3>
            <ul className="divide-y divide-line">
              {group.links.map(([path, label]) => <li key={path}>
                <a href={FLEET_ORIGIN + path} target="_blank" rel="noopener noreferrer" onClick={clear} className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded px-1 text-sm hover:bg-fg/5 focus-visible:outline focus-visible:outline-2">
                  <span className="break-words">{label}</span><ExternalLink aria-hidden="true" size={14} className="shrink-0 text-muted" />
                </a>
              </li>)}
            </ul>
          </div>)}
        </div>
      </section>
    </section>
  );
}
