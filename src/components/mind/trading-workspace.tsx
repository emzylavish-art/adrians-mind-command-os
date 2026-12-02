const controlDesk = "https://fleet-control-desk.operation-beat-magnus.workers.dev/login";

/** Embed the existing private Trading website; do not fork or rebuild its UI here. */
export default function TradingWorkspace() {
  return (
    <section aria-labelledby="trading-desk-title" className="mx-auto grid w-full max-w-[96rem] gap-3 p-3 sm:p-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Existing Trading website</p>
          <h1 id="trading-desk-title" className="text-2xl font-semibold">Adrian Trading</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">The existing private paper-trading desk is embedded below. Its account session and paper book remain managed by the Trading service.</p>
        </div>
        <a href={controlDesk} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 shrink-0 items-center rounded-panel border border-line px-4 font-medium text-accent hover:bg-surface">
          Open full Trading website
        </a>
      </header>
      <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
        <iframe
          title="Adrian Trading private paper control desk"
          src={controlDesk}
          referrerPolicy="strict-origin-when-cross-origin"
          loading="eager"
          className="block h-[78dvh] min-h-[680px] w-full bg-surface"
        />
      </div>
      <p className="text-xs text-muted">Paper mode only. Live trading remains locked. If this browser blocks the Trading website's sign-in cookie inside an embedded view, use “Open full Trading website” and return here when signed in.</p>
    </section>
  );
}
