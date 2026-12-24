import { useId, useMemo, useState, type MouseEvent } from "react";

export type AnswerLink = readonly [href: string, label: string];
type ReviewedLink = {
  href: string;
  label: string;
  destination: string | null;
  host: string | null;
  insecure: boolean;
  credentials: boolean;
  hasQuery: boolean;
  hasFragment: boolean;
  suffix: string;
};
const PAGE_SIZE = 12;
type LinkFilter = "all" | "insecure" | "credentials" | "unavailable";

/** Risk filters are observations, not a safety or trust verdict. */
export function matchesLinkFilter(link: ReviewedLink, filter: LinkFilter): boolean {
  if (filter === "insecure") return link.insecure;
  if (filter === "credentials") return link.credentials;
  if (filter === "unavailable") return link.destination === null;
  return true;
}

/** Parse locally; never fetch, resolve redirects, or expose URL credentials in the review. */
export function reviewAnswerLink([href, label]: AnswerLink): ReviewedLink {
  try {
    const url = new URL(href);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Unsupported protocol");
    const credentials = Boolean(url.username || url.password);
    // Queries and fragments may themselves contain secrets, so omit them from the visible summary.
    return {
      href,
      label: label === href ? `${url.origin}${url.pathname}` : label,
      destination: `${url.origin}${url.pathname}`,
      host: url.host,
      insecure: url.protocol === "http:",
      credentials,
      hasQuery: Boolean(url.search),
      hasFragment: Boolean(url.hash),
      suffix: credentials ? "" : `${url.search}${url.hash}`,
    };
  } catch {
    return { href, label, destination: null, host: null, insecure: false, credentials: false, hasQuery: false, hasFragment: false, suffix: "" };
  }
}

/** Preserve the existing optional in-app browser handoff and standard modifier-key behavior. */
export function handoffAnswerLink(event: MouseEvent<HTMLAnchorElement>, href: string) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0 || event.defaultPrevented) return;
  const surface = event.currentTarget.closest<HTMLElement>("[data-browser-scope]");
  if (!surface?.querySelector("[data-testid=browser-activity]")) return;
  event.preventDefault();
  surface.dispatchEvent(new CustomEvent("adrian:browser-handoff", { detail: { href } }));
}

export function AnswerLinkReview({ links }: { links: readonly AnswerLink[] }) {
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE_SIZE);
  const [filter, setFilter] = useState<LinkFilter>("all");
  const queryId = useId();
  const filterId = useId();
  const reviewed = useMemo(() => links.map(reviewAnswerLink), [links]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return reviewed.filter(link => matchesLinkFilter(link, filter) && (!needle || [link.label, link.destination ?? ""].some(value => value.toLocaleLowerCase().includes(needle))));
  }, [reviewed, query, filter]);
  if (!links.length) return <p className="text-sm text-muted">No links were returned with this answer.</p>;
  return <section aria-label="Review answer links" className="space-y-2 text-sm">
    <p className="text-xs text-muted">These addresses were found in the answer, not independently verified. Review the destination before opening; redirects may lead elsewhere. Reviewing does not contact the sites.</p>
    <label htmlFor={queryId} className="block text-xs text-muted">Filter labels and destinations</label>
    <input id={queryId} type="search" value={query} onChange={event => { setQuery(event.target.value); setShown(PAGE_SIZE); }} className="min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-fg" />
    <label htmlFor={filterId} className="block text-xs text-muted">Show links by observed condition</label>
    <select id={filterId} className="min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-fg" value={filter} onChange={event => { setFilter(event.target.value as LinkFilter); setShown(PAGE_SIZE); }}>
      <option value="all">All links ({reviewed.length})</option>
      <option value="insecure">Insecure HTTP ({reviewed.filter(link => link.insecure).length})</option>
      <option value="credentials">Contain credentials ({reviewed.filter(link => link.credentials).length})</option>
      <option value="unavailable">Invalid addresses ({reviewed.filter(link => !link.destination).length})</option>
    </select>
    <p className="text-xs text-muted" aria-live="polite">{filtered.length} matching {filtered.length === 1 ? "link" : "links"}{shown < filtered.length ? `; showing ${shown}` : ""}.</p>
    {filtered.length === 0 ? <p>No links match this filter.</p> : <ul className="space-y-2">
      {filtered.slice(0, shown).map(link => <li key={link.href} className="min-w-0 rounded-panel border border-line p-3">
        <p className="break-words font-semibold"><bdi>{link.label || "Unlabeled link"}</bdi></p>
        {link.destination ? <>
          <p className="mt-1 text-xs text-muted">Destination host: <strong className="break-all text-fg"><bdi>{link.host}</bdi></strong></p>
          <p className="break-all text-xs text-muted"><bdi>{link.destination}</bdi></p>
          {link.insecure && <p className="mt-1 text-xs text-warning">Insecure HTTP: information sent to this site may not be protected in transit.</p>}
          {link.credentials && <p className="mt-1 text-xs text-warning">This address contains credentials. Opening it is disabled in this review; do not share the address.</p>}
          {(link.hasQuery || link.hasFragment) && <p className="mt-1 text-xs text-muted">{link.hasQuery && link.hasFragment ? "Query and fragment are" : link.hasQuery ? "Query is" : "Fragment is"} not shown in the summary and may contain sensitive information; it remains part of the address when opened.</p>}
          {!link.credentials && link.suffix && <details className="mt-2 rounded-panel border border-line p-2 text-xs">
            <summary className="min-h-11 cursor-pointer content-center">Review address query and fragment</summary>
            <p className="text-muted">This text may include access tokens, identifiers or other private information. Opening the link sends the query to the destination; a fragment may be handled by the destination page.</p>
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all"><bdi>{link.suffix}</bdi></pre>
          </details>}
          {!link.credentials && <a className="mt-1 inline-flex min-h-11 items-center text-accent underline" href={link.href} target="_blank" rel="noopener noreferrer" onClick={event => handoffAnswerLink(event, link.href)}>Open destination</a>}
        </> : <p className="mt-1 text-xs text-warning">The destination could not be parsed as an HTTP or HTTPS address. It cannot be opened from this review.</p>}
      </li>)}
    </ul>}
    {shown < filtered.length && <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setShown(count => count + PAGE_SIZE)}>Show more links ({filtered.length - shown} remaining)</button>}
    <p className="text-xs text-muted">Destination labels may be misleading. Encoded hostnames can look similar to other domains. This review does not establish that a site is safe, available, or a source for the answer.</p>
  </section>;
}
