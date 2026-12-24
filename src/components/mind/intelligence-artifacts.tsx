import { useEffect, useId, useMemo, useRef, useState } from "react";
import { IntelligenceVersionReview } from "./intelligence-version-review";
import type { LocalFile } from "@/lib/mind/types";

const PAGE_SIZE = 20;
// An already requested clipboard write cannot be canceled on account change.
const clipboardFlight = { pending: false };

export function filterArtifacts(files: readonly LocalFile[], query: string) {
  const needle = query.trim().toLocaleLowerCase();
  return needle ? files.filter(file => file.name.toLocaleLowerCase().includes(needle)) : files;
}

export function artifactTextFilename(name: string) {
  const safe = Array.from(name, character => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 || character === "/" || character === "\\" ? "_" : character;
  }).join("");
  const base = safe.replace(/\.[^.]+$/, "").trim();
  return `${base || "artifact"}-extracted.txt`;
}

function artifactTime(value: string) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toLocaleString() : "Time unavailable";
}

export function IntelligenceArtifacts({ files }: { files: readonly LocalFile[] }) {
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const copyGeneration = useRef(0);
  const mounted = useRef(false);
  const inputId = useId();
  const textId = useId();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const filtered = useMemo(() => filterArtifacts(files, query), [files, query]);
  const selected = files.find(file => file.id === selectedId);

  useEffect(() => {
    const generation = copyGeneration;
    mounted.current = true;
    return () => { mounted.current = false; generation.current++; };
  }, []);

  function selectFile(id: string | null) {
    copyGeneration.current++;
    setSelectedId(id);
    setStatus("");
    setCopiedText(null);
    setCopying(false);
  }

  async function copyText(file: LocalFile) {
    if (clipboardFlight.pending) {
      setStatus("An earlier copy is still pending. Select the stored text to copy it manually.");
      return;
    }
    let clipboard: Clipboard | undefined;
    try { clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard; } catch { /* Manual selection remains available. */ }
    if (!clipboard?.writeText) {
      setStatus("Clipboard is unavailable. Select the stored text to copy it manually.");
      return;
    }
    const generation = ++copyGeneration.current;
    clipboardFlight.pending = true;
    setCopiedText(null);
    setStatus("");
    setCopying(true);
    try {
      await clipboard.writeText(file.text);
      if (mounted.current && generation === copyGeneration.current) setCopiedText(file.text);
    } catch {
      if (mounted.current && generation === copyGeneration.current) setStatus("Copy failed. Select the stored text to copy it manually.");
    } finally {
      clipboardFlight.pending = false;
      if (mounted.current && generation === copyGeneration.current) setCopying(false);
    }
  }

  function downloadText(file: LocalFile) {
    setCopiedText(null);
    let url: string | undefined;
    let link: HTMLAnchorElement | undefined;
    try {
      url = URL.createObjectURL(new Blob([file.text], { type: "text/plain;charset=utf-8" }));
      link = document.createElement("a");
      link.href = url;
      link.download = artifactTextFilename(file.name);
      document.body.appendChild(link);
      link.click();
      setStatus("Text download requested. Check your browser downloads; this is not the original document.");
    } catch {
      setStatus("The text download could not be requested. Select the text below to copy it manually.");
    } finally {
      link?.remove();
      if (url) {
        const createdUrl = url;
        window.setTimeout(() => URL.revokeObjectURL(createdUrl), 1000);
      }
    }
  }

  return <div>
    <p className="mt-1 text-xs text-muted">Text saved in this workspace. Original files may be stored separately and are not downloaded here.</p>
    {files.length === 0 ? <p className="mt-2 text-sm text-muted">No artifacts are in this workspace.</p> : <>
      <label htmlFor={inputId} className="mt-3 block text-xs text-muted">Filter artifacts by name</label>
      <input id={inputId} type="search" value={query} onChange={event => { setQuery(event.target.value); setVisibleCount(PAGE_SIZE); }} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm text-fg" />
      <p className="mt-2 text-xs text-muted" aria-live="polite">{filtered.length} {filtered.length === 1 ? "artifact" : "artifacts"}{query.trim() ? " match" : ""}.</p>
      {filtered.length === 0 ? <p className="mt-2 text-sm">No artifact names match.</p> : <ul className="mt-3 space-y-2">
        {filtered.slice(0, visibleCount).map(file => <li key={file.id} className="rounded-panel border border-line p-2">
          <button type="button" className="min-h-11 max-w-full break-words text-left text-sm underline" onClick={() => selectFile(file.id)} aria-pressed={selectedId === file.id}>{file.name || "Unnamed artifact"}</button>
          <p className="text-xs text-muted">{file.bytes.toLocaleString()} recorded bytes · {artifactTime(file.createdAt)}{file.partial || file.document?.partial ? " · Partial text" : ""}{file.archived ? " · Archived" : ""}</p>
        </li>)}
      </ul>}
      {visibleCount < filtered.length && <button type="button" className="mt-2 min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => setVisibleCount(count => count + PAGE_SIZE)}>Show more artifacts ({filtered.length - visibleCount} remaining)</button>}
    </>}
    {selectedId && !selected && <p className="mt-3 text-sm" role="status">The selected artifact is no longer in this workspace.</p>}
    {selected && <section className="mt-4 rounded-panel border border-line p-3" aria-label="Artifact text review">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="break-words font-semibold">{selected.name || "Unnamed artifact"}</h3>
        <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-xs" onClick={() => selectFile(null)}>Close review</button>
      </div>
      <p className="mt-1 text-xs text-muted">{selected.partial || selected.document?.partial ? "This extracted text is marked partial and may omit content. " : "This is the text stored in the workspace; completeness is not independently verified. "}{selected.original ? "An original document is referenced separately." : "No original document is included in this view."}</p>
      {selected.extraction && <p className="mt-1 text-xs text-muted">Extraction: {typeof selected.extraction === "string" ? selected.extraction : selected.extraction.coverage}</p>}
      <IntelligenceVersionReview key={selected.id} file={selected} />
      <label htmlFor={textId} className="mt-3 block text-xs font-semibold">Stored text</label>
      <textarea id={textId} ref={textRef} readOnly value={selected.text} rows={8} className="mt-1 w-full rounded-panel border border-line bg-bg p-2 text-sm text-fg" />
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => { textRef.current?.focus(); textRef.current?.select(); }}>Select text</button>
        <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" disabled={copying} onClick={() => void copyText(selected)}>{copying ? "Copying…" : "Copy stored text"}</button>
        <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => downloadText(selected)}>Download stored text</button>
      </div>
      <p className="mt-2 text-xs text-muted">Downloading shares this text outside the app on this device.</p>
      {(copying || status || copiedText !== null) && <p className="mt-2 text-sm" role="status">{copying ? "Copy requested; it may finish after you close this view." : status || (copiedText === selected.text ? "Stored text copied." : "An earlier version of this text was copied; the stored text has changed.")}</p>}
    </section>}
  </div>;
}
