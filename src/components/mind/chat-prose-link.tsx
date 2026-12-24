import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { reviewAnswerLink } from "@/components/mind/answer-link-review";

// Clipboard writes cannot be canceled after they reach the browser.
const copyFlight = { pending: false };

/** Review external destinations without contacting them. Modified clicks retain browser behavior. */
export function ChatProseLink({ href, children }: { href: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const [showSuffix, setShowSuffix] = useState(false);
  const [copying, setCopying] = useState(false);
  const mounted = useRef(false);
  const panelId = useId();
  const info = reviewAnswerLink([href, ""]);
  const blocked = !info.destination || info.credentials;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function copySummary() {
    if (!info.destination || info.credentials) return;
    if (copyFlight.pending) {
      setCopyStatus("Another destination copy is still pending; select the summary manually.");
      return;
    }
    copyFlight.pending = true;
    setCopying(true);
    setCopyStatus("");
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(info.destination);
      if (mounted.current) setCopyStatus("Destination summary copied without query or fragment.");
    } catch {
      if (mounted.current) setCopyStatus("Copy could not be confirmed. Select the summary manually.");
    } finally {
      copyFlight.pending = false;
      if (mounted.current) setCopying(false);
    }
  }
  function inspect(event: MouseEvent<HTMLAnchorElement>) {
    if (blocked) {
      event.preventDefault();
      setOpen(true);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0 || event.defaultPrevented) return;
    event.preventDefault();
    setOpen(true);
  }
  return <span className="inline-block max-w-full align-baseline">
    <a className="md-link" href={blocked ? undefined : href} target="_blank" rel="noopener noreferrer" onClick={inspect} aria-expanded={open} aria-controls={panelId}>
      {children}
    </a>
    {blocked && !open && <button type="button" className="ml-1 min-h-11 text-xs underline" onClick={() => setOpen(true)}>Review unavailable link</button>}
    {open && <span id={panelId} role="group" aria-label="External link destination review" className="my-2 block max-w-full rounded-panel border border-line bg-surface p-3 text-sm text-fg">
      <span className="block font-semibold">Review destination before opening</span>
      {info.destination ? <>
        <span className="mt-1 block text-xs">Host: <strong className="break-all"><bdi>{info.host}</bdi></strong></span>
        <span className="block break-all text-xs"><bdi>{info.destination}</bdi></span>
        {info.insecure && <span className="mt-1 block text-xs text-warning">This address uses HTTP; information sent to it may not be protected in transit.</span>}
        {info.credentials && <span className="mt-1 block text-xs text-warning">The address contains credentials and cannot be opened from this review.</span>}
        {(info.hasQuery || info.hasFragment) && <span className="mt-1 block text-xs text-muted">The address includes a query or fragment that may contain sensitive information. It remains part of the address when opened.</span>}
        {!blocked && info.suffix && <span className="mt-2 block rounded-panel border border-line p-2 text-xs">
          <button type="button" className="min-h-11 underline" aria-expanded={showSuffix} onClick={() => setShowSuffix(value => !value)}>{showSuffix ? "Hide query and fragment" : "Review query and fragment"}</button>
          {showSuffix && <><span className="block text-muted">These values may include private information. A query is sent to the destination; the page may handle the fragment.</span>
            <span className="mt-1 block max-h-40 overflow-auto break-all"><bdi>{info.suffix}</bdi></span></>}
        </span>}
        {!blocked && <button type="button" className="mt-2 min-h-11 rounded-panel border border-line px-3 text-xs" disabled={copying} onClick={() => void copySummary()}>{copying ? "Copying summary…" : "Copy destination summary"}</button>}
        {!blocked && <span className="mt-1 block text-xs text-muted">Copy excludes the query and fragment. A requested clipboard write cannot be canceled here.</span>}
        {copyStatus && <span role="status" className="mt-1 block text-xs">{copyStatus}</span>}
        {!blocked && <a href={href} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex min-h-11 items-center text-accent underline">Open destination in a new tab</a>}
      </> : <span className="mt-1 block text-xs text-warning">This address is not a valid HTTP or HTTPS destination and cannot be opened here.</span>}
      <span className="mt-1 block text-xs text-muted">The label, site and redirects are not independently verified. Modified clicks on ordinary links use your browser’s usual behavior.</span>
      <button type="button" className="mt-2 min-h-11 rounded-panel border border-line px-3 text-xs" onClick={() => setOpen(false)}>Close destination review</button>
    </span>}
  </span>;
}
