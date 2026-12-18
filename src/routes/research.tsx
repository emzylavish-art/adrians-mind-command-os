import { createFileRoute, Link } from "@tanstack/react-router";
import { Bookmark, Check, Copy, Download, ExternalLink, Plus, Search, ShieldCheck, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { OsShellRail } from "@/components/mind/os-shell-rail";

const RESEARCH_SITE = "https://tikref-h96wuqtt.manus.space/";
const RESEARCH_REPO = "https://github.com/emzylavish-art/adrian-research";
const RESEARCH_PR = "https://github.com/emzylavish-art/adrian-research/pull/4";

type ResearchSource = {
  id: string;
  title: string;
  kind: "Tool Website" | "Source Repo" | "Pull Request" | "Local Contract";
  url: string | null;
  summary: string;
  evidenceBasis: string;
  tags: string[];
};

const SOURCES: ResearchSource[] = [
  {
    id: "site",
    title: "Adrian Research Hosted Workbench",
    kind: "Tool Website",
    url: RESEARCH_SITE,
    summary: "Free-first social research reference surface. Missing metrics stay null — no invented reach or engagement counts.",
    evidenceBasis: "External reference link (no paid key invoked)",
    tags: ["social", "free-first", "live-link"],
  },
  {
    id: "repo",
    title: "emzylavish-art/adrian-research",
    kind: "Source Repo",
    url: RESEARCH_REPO,
    summary: "Canonical source repository for research scrapers, adapters, and schemas.",
    evidenceBasis: "GitHub source reference",
    tags: ["github", "source", "mcp"],
  },
  {
    id: "pr4",
    title: "Research PR #4 Reference",
    kind: "Pull Request",
    url: RESEARCH_PR,
    summary: "Tracked integration reference for research tool behavior and contract notes.",
    evidenceBasis: "GitHub pull request",
    tags: ["github", "review"],
  },
  {
    id: "mcp-port",
    title: "Local MCP Port Isolation Rule",
    kind: "Local Contract",
    url: null,
    summary: "When running on the same PC as Adrian Social, local research MCP must bind port 8766. Adrian Social reserves port 8765.",
    evidenceBasis: "Repository operator rule",
    tags: ["local", "mcp", "port-8766"],
  },
];

const QUEUE_KEY = "adrian:research-reading-queue";
const CUSTOM_KEY = "adrian:research-custom-sources";

function safeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export const Route = createFileRoute("/research")({
  component: ResearchSectionPage,
  head: () => ({
    meta: [
      { title: "Adrian's Mind · Research Desk" },
      {
        name: "description",
        content: "Free-first Research Desk with pinned reading queue, honest evidence tags, and verified source links.",
      },
    ],
  }),
});

function ResearchSectionPage() {
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<string>("All");
  const [pinned, setPinned] = useState<string[]>([]);
  const [customSources, setCustomSources] = useState<ResearchSource[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newSummary, setNewSummary] = useState("");
  const [newTags, setNewTags] = useState("");
  const [newKind, setNewKind] = useState<ResearchSource["kind"]>("Tool Website");
  const [formError, setFormError] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(QUEUE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setPinned(parsed.filter((v): v is string => typeof v === "string"));
      }
      const cRaw = localStorage.getItem(CUSTOM_KEY);
      if (cRaw) {
        const parsed = JSON.parse(cRaw);
        if (Array.isArray(parsed)) {
          setCustomSources(
            parsed.filter(
              (v): v is ResearchSource =>
                Boolean(v) &&
                typeof v.id === "string" &&
                typeof v.title === "string" &&
                typeof v.summary === "string" &&
                (v.url === null || safeHttpUrl(String(v.url)) !== null),
            ),
          );
        }
      }
    } catch {
      // storage unavailable
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const editable = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      if (!editable && !e.metaKey && !e.ctrlKey && !e.altKey && e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const allSources = useMemo(() => [...customSources, ...SOURCES], [customSources]);

  const addCustomSource = () => {
    const title = newTitle.trim().slice(0, 120);
    if (!title) {
      setFormError("Enter a title for this reference.");
      return;
    }
    const url = newUrl.trim() ? safeHttpUrl(newUrl) : null;
    if (newUrl.trim() && !url) {
      setFormError("URL must start with https:// or http://.");
      return;
    }
    const entry: ResearchSource = {
      id: `custom-${Date.now()}`,
      title,
      kind: newKind,
      url,
      summary: newSummary.trim().slice(0, 400) || "Local owner reference (no remote fetch performed).",
      evidenceBasis: "Local owner-added reference",
      tags: newTags
        .split(",")
        .map((t) => t.trim().toLowerCase().replace(/[^a-z0-9-_]/g, "").slice(0, 24))
        .filter(Boolean)
        .slice(0, 6),
    };
    const next = [entry, ...customSources].slice(0, 50);
    setCustomSources(next);
    try {
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(next));
    } catch {
      // storage unavailable
    }
    setNewTitle("");
    setNewUrl("");
    setNewSummary("");
    setNewTags("");
    setFormError("");
    setShowAdd(false);
  };

  const removeCustomSource = (id: string) => {
    const next = customSources.filter((s) => s.id !== id);
    setCustomSources(next);
    try {
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(next));
    } catch {
      // storage unavailable
    }
  };

  const exportReadingPack = (format: "md" | "json") => {
    const items = kindFilter === "Pinned" ? allSources.filter((s) => pinned.includes(s.id)) : filtered;
    const stamp = new Date().toISOString().slice(0, 10);
    const content =
      format === "json"
        ? JSON.stringify({ schema: "adrians-mind-research-pack/v1", exportedAt: new Date().toISOString(), count: items.length, sources: items }, null, 2)
        : [
            `# Adrian's Mind OS — Research Reading Pack (${stamp})`,
            "",
            ...items.map((s) => `- **${s.title}** (${s.kind})${s.url ? ` — ${s.url}` : ""}\n  ${s.summary}\n  *Basis:* ${s.evidenceBasis}`),
          ].join("\n");
    const blob = new Blob([content], { type: format === "json" ? "application/json" : "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `adrian-research-pack-${stamp}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const togglePin = (id: string) => {
    setPinned((prev) => {
      const next = prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
      try {
        localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
      } catch {
        // storage unavailable
      }
      return next;
    });
  };

  const copyCitation = async (source: ResearchSource) => {
    const citation = `${source.title} — ${source.url ?? source.summary} (${source.evidenceBasis})`;
    setCopyError(null);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable in this browser.");
      await navigator.clipboard.writeText(citation);
      setCopiedId(source.id);
      window.setTimeout(() => setCopiedId((cur) => (cur === source.id ? null : cur)), 1600);
    } catch {
      setCopiedId(null);
      setCopyError("Could not copy the citation. Allow clipboard access for this site, then try again.");
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allSources.filter((s) => {
      if (kindFilter === "Pinned" && !pinned.includes(s.id)) return false;
      if (kindFilter !== "All" && kindFilter !== "Pinned" && s.kind !== kindFilter) return false;
      if (!q) return true;
      return `${s.title} ${s.summary} ${s.tags.join(" ")}`.toLowerCase().includes(q);
    });
  }, [allSources, query, kindFilter, pinned]);

  const kinds = ["All", "Pinned", "Tool Website", "Source Repo", "Pull Request", "Local Contract"];

  return (
    <main className="min-h-screen bg-bg text-fg">
      <div className="mx-auto max-w-5xl px-4 py-4 md:px-6 space-y-5">
        <OsShellRail active="research" />

        <header className="os-glass-card p-5 md:p-6 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <img src="/brand/marks/explore.png" alt="" width={40} height={40} className="size-10 rounded-xl border border-line object-cover" />
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-sky-300">Free-First Evidence Desk</p>
              <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Research Desk</h1>
              <p className="text-xs md:text-sm text-muted">
                Missing values stay null. No secrets copied. No paid LLM calls invoked here.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <a
              href={RESEARCH_SITE}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-fg px-4 text-xs font-semibold text-bg"
            >
              Open Research Site
              <ExternalLink size={13} aria-hidden="true" />
            </a>
            <Link to="/frontier" className="inline-flex min-h-10 items-center rounded-xl border border-line px-3 text-xs font-medium hover:border-sky-400/50">
              Open Frontier Lab
            </Link>
          </div>
        </header>

        <section className="os-glass-card p-4 space-y-3" aria-label="Filter research references">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 flex-1 min-w-[200px] min-h-10 rounded-xl border border-line bg-bg/60 px-3">
              <Search size={14} className="text-muted" aria-hidden="true" />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setQuery("");
                }}
                placeholder="Filter sources, tags, or contracts… (press /)"
                aria-label="Filter research references"
                className="w-full bg-transparent outline-none text-sm"
              />
            </label>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Source category filter">
              {kinds.map((k) => {
                const active = kindFilter === k;
                return (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setKindFilter(k)}
                    className={`min-h-10 rounded-full border px-3 text-xs font-medium transition ${
                      active ? "border-sky-400/60 bg-sky-500/15 text-fg" : "border-line text-muted hover:text-fg"
                    }`}
                  >
                    {k}{k === "Pinned" ? ` (${pinned.length})` : ""}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setShowAdd((v) => !v)}
                data-testid="research-toggle-add"
                className="inline-flex min-h-10 items-center gap-1 rounded-xl border border-sky-400/40 bg-sky-500/10 px-3 text-xs font-medium text-sky-200 hover:bg-sky-500/20"
              >
                <Plus size={12} aria-hidden="true" />
                Add Reference
              </button>
              <button
                type="button"
                onClick={() => exportReadingPack("md")}
                className="inline-flex min-h-10 items-center gap-1 rounded-xl border border-line px-2.5 text-xs hover:border-sky-400/50"
              >
                <Download size={12} aria-hidden="true" />
                MD
              </button>
              <button
                type="button"
                onClick={() => exportReadingPack("json")}
                className="inline-flex min-h-10 items-center gap-1 rounded-xl border border-line px-2.5 text-xs hover:border-sky-400/50"
              >
                <Download size={12} aria-hidden="true" />
                JSON
              </button>
            </div>
          </div>
          {showAdd && (
            <div className="rounded-xl border border-line bg-bg/50 p-3 grid gap-2 md:grid-cols-2" data-testid="research-add-form">
              <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} maxLength={120} placeholder="Reference title *" aria-label="Reference title" className="min-h-10 rounded-lg border border-line bg-bg px-3 text-xs" />
              <input value={newUrl} onChange={(e) => setNewUrl(e.target.value)} maxLength={500} placeholder="https://… (optional)" aria-label="Reference URL" className="min-h-10 rounded-lg border border-line bg-bg px-3 text-xs" />
              <select value={newKind} onChange={(e) => setNewKind(e.target.value as ResearchSource["kind"])} aria-label="Reference category" className="min-h-10 rounded-lg border border-line bg-bg px-3 text-xs">
                <option value="Tool Website">Tool Website</option>
                <option value="Source Repo">Source Repo</option>
                <option value="Pull Request">Pull Request</option>
                <option value="Local Contract">Local Contract</option>
              </select>
              <input value={newTags} onChange={(e) => setNewTags(e.target.value)} maxLength={120} placeholder="Tags (comma-separated)" aria-label="Reference tags" className="min-h-10 rounded-lg border border-line bg-bg px-3 text-xs" />
              <textarea value={newSummary} onChange={(e) => setNewSummary(e.target.value)} maxLength={400} rows={2} placeholder="Brief factual summary or verification note" aria-label="Reference summary" className="md:col-span-2 rounded-lg border border-line bg-bg px-3 py-2 text-xs" />
              <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-2">
                {formError ? <span className="text-xs text-red-300" role="alert">{formError}</span> : <span className="text-[11px] text-muted">Stored locally in your browser; never fetched automatically.</span>}
                <div className="flex gap-2">
                  <button type="button" onClick={() => setShowAdd(false)} className="min-h-8 rounded-lg border border-line px-3 text-xs">Cancel</button>
                  <button type="button" onClick={addCustomSource} className="min-h-8 rounded-lg bg-fg px-3 text-xs font-semibold text-bg">Save</button>
                </div>
              </div>
            </div>
          )}
        </section>

        {copyError ? (
          <p role="alert" className="rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm text-fg">
            {copyError}
          </p>
        ) : null}

        <section className="grid gap-3 md:grid-cols-2" aria-label="Verified research sources">
          {filtered.length === 0 ? (
            <div className="os-glass-card md:col-span-2 p-8 text-center text-sm text-muted">
              No research entries match your filter.
            </div>
          ) : (
            filtered.map((source) => {
              const isPinned = pinned.includes(source.id);
              const isCopied = copiedId === source.id;
              return (
                <article key={source.id} className="os-glass-card p-5 flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="inline-flex items-center gap-1 rounded-full border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-sky-300">
                        <ShieldCheck size={10} aria-hidden="true" />
                        {source.kind}
                      </span>
                      <h2 className="mt-2 text-base font-semibold">{source.title}</h2>
                    </div>
                    <button
                      type="button"
                      aria-pressed={isPinned}
                      aria-label={isPinned ? `Unpin ${source.title}` : `Pin ${source.title}`}
                      onClick={() => togglePin(source.id)}
                      className={`min-h-10 min-w-10 grid place-items-center rounded-xl border ${
                        isPinned ? "border-amber-400/60 bg-amber-500/15 text-amber-300" : "border-line text-muted hover:text-fg"
                      }`}
                    >
                      <Bookmark size={14} fill={isPinned ? "currentColor" : "none"} />
                    </button>
                  </div>
                  <p className="text-sm text-muted leading-relaxed">{source.summary}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {source.tags.map((tag) => (
                      <span key={tag} className="rounded-md border border-line px-2 py-0.5 text-[10px] font-mono text-muted">
                        #{tag}
                      </span>
                    ))}
                  </div>
                  <div className="mt-auto pt-2 border-t border-line/60 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-muted">{source.evidenceBasis}</span>
                    <div className="flex items-center gap-1.5">
                      {source.id.startsWith("custom-") && (
                        <button
                          type="button"
                          onClick={() => removeCustomSource(source.id)}
                          aria-label={`Remove ${source.title}`}
                          className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-red-400/35 px-2 text-red-300 hover:bg-red-500/10"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Copy citation for ${source.title}`}
                        onClick={() => void copyCitation(source)}
                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-line px-2.5 hover:border-sky-400/50"
                      >
                        {isCopied ? <Check size={12} className="text-emerald-400" aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                        {isCopied ? "Copied" : "Cite"}
                      </button>
                      {source.url && (
                        <a
                          href={source.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-500/10 px-2.5 font-medium"
                        >
                          Open
                          <ExternalLink size={11} />
                        </a>
                      )}
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </section>

        <div className="flex flex-wrap items-center gap-3 pb-6">
          <Link to="/" className="inline-flex min-h-10 items-center justify-center rounded-xl border border-line px-4 text-sm hover:border-sky-400/50">
            Back to Chat
          </Link>
          <Link to="/memory" className="inline-flex min-h-10 items-center justify-center rounded-xl border border-line px-4 text-sm hover:border-sky-400/50">
            Save Notes in Memory
          </Link>
        </div>
      </div>
    </main>
  );
}
