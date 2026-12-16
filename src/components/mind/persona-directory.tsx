import { useAccountPreferences } from "./account-preferences-context";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  PERSONA_CATEGORIES,
  buildPersonaDirectory,
  emptyStateForCategory,
  filterPersonaDirectory,
  selectPersona,
  type PersonaCard,
  type PersonaCategoryId,
} from "@/lib/mind/personas";
import type { Workspace } from "@/lib/mind/types";
import { persistPersonaOpen } from "@/lib/mind/personas/selection";
import { emitFailure, mountFailure } from "@/lib/mind/failure-mount";

function botAvatarSrc(name: string) {
  const lower = name.toLowerCase();
  if (lower.includes("document") || lower.includes("personal") || lower.includes("content") || lower.includes("knowledge")) {
    return "/avatars/avatar-documents.webp";
  }
  if (lower.includes("research") || lower.includes("data")) return "/avatars/avatar-research.webp";
  if (lower.includes("cod") || lower.includes("build") || lower.includes("browser") || lower.includes("project")) {
    return "/avatars/avatar-build.webp";
  }
  if (lower.includes("notion")) return "/avatars/avatar-notion.webp";
  if (lower.includes("email") || lower.includes("mail")) return "/avatars/avatar-email.webp";
  return "/avatars/avatar-documents.webp";
}

export function PersonaDirectoryView({
  ws,
  setWs,
  onOpened,
  ownerId,
}: {
  ownerId: string;
  ws: Workspace;
  setWs: (updater: (prev: Workspace) => Workspace) => void;
  /** Optional hook after a successful select (e.g. router navigate). */
  onOpened?: (href: string, card: PersonaCard) => void;
}) {
  const preferences = useAccountPreferences();
  const [category, setCategory] = useState<PersonaCategoryId | "all">("official");
  const [query, setQuery] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const navigate = useNavigate();
  const latestWorkspace = useRef(ws);
  const searchRef = useRef<HTMLInputElement>(null);
  latestWorkspace.current = ws;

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

  const directory = useMemo(
    () => buildPersonaDirectory({ agents: ws.agents, deployments: ws.deployments }),
    [ws.agents, ws.deployments],
  );
  const compareCards = useMemo(
    () => directory.cards.filter((c) => compareIds.includes(c.id)),
    [directory.cards, compareIds],
  );
  const toggleCompare = (id: string) =>
    setCompareIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur.slice(-1), id]));
  const visible = useMemo(
    () => filterPersonaDirectory(directory, { category, query }),
    [directory, category, query],
  );
  const empty = emptyStateForCategory(category, visible.length);

  function openCard(card: PersonaCard) {
    const result = selectPersona(latestWorkspace.current, card);
    if (!result.ok) {
      const message = result.error;
      const retry = () => openCard(card);
      if (!emitFailure("persona", mountFailure({ message, action: "persona_open", target: "persona", outcome: result }, retry))) {
        setNote(message);
      }
      return;
    }
    let persisted: ReturnType<typeof persistPersonaOpen>;
    try {
      persisted = persistPersonaOpen(preferences, result.ws, result.selection, ownerId);
    } catch {
      const message = "Could not access local storage. Nothing was opened.";
      if (!emitFailure("persona", mountFailure({ message, action: "persona_open", target: "persona" }, () => openCard(card)))) {
        setNote(message);
      }
      return;
    }
    if (!persisted.ok) {
      if (persisted.workspacePersisted) {
        latestWorkspace.current = result.ws;
        setWs((current) => ({ ...current, agents: [...current.agents, ...result.ws.agents.filter((agent) => !current.agents.some((row) => row.id === agent.id))] }));
      }
      const message = persisted.workspacePersisted
        ? "The persona was saved, but its selection could not be saved. Nothing was opened."
        : "Could not save this persona. Nothing was opened.";
      if (!emitFailure("persona", mountFailure({ message, action: "persona_open", target: "persona", outcome: persisted }, () => openCard(card)))) {
        setNote(message);
      }
      return;
    }
    latestWorkspace.current = result.ws;
    setWs((current) => ({ ...current, agents: [...current.agents, ...result.ws.agents.filter((agent) => !current.agents.some((row) => row.id === agent.id))] }));
    setNote(
      `Saved ${result.selection.agentName} locally. Opening Chat with this agent's saved instructions.`,
    );
    if (onOpened) {
      onOpened(result.href, card);
    } else {
      void navigate({ href: result.href });
    }
  }

  return (
    <section className="page-shell" data-testid="persona-directory">
      <div className="mb-4">
        <div className="mb-3 flex items-center gap-3">
          <img src="/brand/logo-mark.jpg" alt="" className="logo-mark size-10 rounded-2xl object-cover" />
          <div>
            <h2 className="font-display text-xl font-bold">Persona directory</h2>
          </div>
        </div>
        <p className="text-sm text-muted">
          Browse templates and saved bots. Selecting one opens Chat with that agent's saved instructions.
        </p>
      </div>

      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center">
        <div className="flex flex-1 items-center gap-2">
          <input
            ref={searchRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setQuery("");
            }}
            placeholder="Search personas (press /)"
            aria-label="Search personas"
            className="min-h-11 w-full flex-1 rounded-panel border border-line bg-bg px-3 text-sm"
            data-testid="persona-search"
          />
          {query && (
            <button type="button" onClick={() => setQuery("")} className="min-h-11 rounded-panel border border-line px-3 text-xs text-muted hover:text-fg">
              Clear
            </button>
          )}
        </div>
        <span className="text-xs tabular-nums text-muted" data-testid="persona-count">
          Showing {visible.length} of {directory.cards.length}
        </span>
        <Link to="/" className="inline-flex min-h-11 items-center justify-center rounded-panel border border-line px-4 text-sm">
          Back to Chat
        </Link>
      </div>

      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Persona categories">
        <button
          type="button"
          aria-pressed={category === "all"}
          className={`min-h-11 rounded-panel border px-3 text-sm ${category === "all" ? "border-fg bg-surface-2" : "border-line"}`}
          onClick={() => setCategory("all")}
        >
          All
        </button>
        {PERSONA_CATEGORIES.map((item) => {
          const count = directory.counts[item.id];
          const on = category === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={on}
              className={`min-h-11 rounded-panel border px-3 text-sm ${on ? "border-fg bg-surface-2" : "border-line"}`}
              onClick={() => setCategory(item.id)}
              data-testid={`persona-cat-${item.id}`}
            >
              {item.label}
              <span className="ml-2 text-muted">{count}</span>
            </button>
          );
        })}
      </div>

      {category !== "all" ? (
        <p className="mb-3 text-sm text-muted">
          {PERSONA_CATEGORIES.find((item) => item.id === category)?.description}
        </p>
      ) : null}

      {compareCards.length > 0 && (
        <section className="os-glass-card mb-4 p-4 space-y-3" aria-label="Side-by-side persona comparison">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Side-by-Side Comparison ({compareCards.length}/2)</h3>
            <button type="button" className="text-xs text-muted hover:text-fg" onClick={() => setCompareIds([])}>
              Clear
            </button>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {compareCards.map((card) => (
              <div key={card.id} className="rounded-xl border border-line bg-bg/50 p-3 space-y-1.5 text-xs">
                <p className="font-semibold text-sm text-fg">{card.name}</p>
                <p className="text-muted">{card.description}</p>
                <p className="text-sky-300 font-mono text-[10px]">
                  Tools ({card.tools.length}): {card.tools.join(", ") || "none"}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {empty ? (
        <div className="dense-card rounded-panel border border-line p-4 text-sm text-muted" data-testid="persona-empty">
          {query.trim() ? <><p>No results for “{query.trim()}” in this category.</p><button type="button" className="min-h-11 text-accent" onClick={() => setQuery("")}>Clear search</button> <button type="button" className="min-h-11 text-accent" onClick={() => setCategory("all")}>Search all categories</button></> : empty}
        </div>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" data-testid="persona-grid">
          {visible.map((card) => {
            const compared = compareIds.includes(card.id);
            return (
            <li key={card.id} className="os-glass-card rounded-panel p-4 flex flex-col gap-3">
              <div className="flex items-start gap-3">
                <img src={botAvatarSrc(card.name)} alt="" className="bot-avatar-img size-11 rounded-xl border border-line" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="font-semibold">{card.name}</p>
                    <span className="rounded-full border border-sky-400/35 bg-sky-500/10 px-2 py-0.5 text-[10px] uppercase tracking-wide text-sky-200">
                      {card.badge}
                    </span>
                    <span className="rounded-full border border-line px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted">
                      Not live
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-muted">{card.description}</p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {card.tools.slice(0, 4).map((tool) => (
                      <span key={tool} className="rounded-md border border-line px-1.5 py-0.5 font-mono text-[10px] text-muted">
                        {tool}
                      </span>
                    ))}
                    {card.tools.length === 0 && <span className="text-[10px] text-muted">No tools declared</span>}
                  </div>
                </div>
              </div>
              <div className="mt-auto flex gap-2">
                <button
                  type="button"
                  className="min-h-11 flex-1 rounded-panel border border-line bg-accent px-3 text-sm font-semibold text-accent-ink"
                  onClick={() => openCard(card)}
                  data-testid={`persona-open-${card.id}`}
                >
                  Save and open Chat
                </button>
                <button
                  type="button"
                  aria-pressed={compared}
                  className={`min-h-11 rounded-panel border px-3 text-xs font-medium ${compared ? "border-sky-400/60 bg-sky-500/15 text-fg" : "border-line text-muted"}`}
                  onClick={() => toggleCompare(card.id)}
                >
                  {compared ? "Comparing" : "Compare"}
                </button>
              </div>
            </li>
            );
          })}
        </ul>
      )}

      {note ? (
        <p className="mt-4 text-sm text-muted" data-testid="persona-note">
          {note}
        </p>
      ) : null}
    </section>
  );
}
