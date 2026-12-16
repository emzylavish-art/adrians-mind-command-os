import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Download, Lock, Sparkles } from "lucide-react";
import type { MemoryItem, MemoryScope, Workspace } from "@/lib/mind/types";
import { addMemory, deleteMemory, reviseMemory } from "@/lib/mind/workspace";
import { MEMORY_TEXT_MAX } from "@/lib/mind/memory/constants";
import { detectWorkspaceContradictions } from "@/lib/mind/frontier/contradiction-detector";
import { detectHighEntropyTokens } from "@/lib/mind/frontier/mdl-distiller";
import {
  MemoryActionFailureBanner,
  onceRetry,
  runMemoryAction,
  snapshotMemoryActionParams,
  type MemoryActionParams,
  type MemoryActionState,
} from "@/lib/mind/memory-action";
import { MemorySavedIndicator } from "./memory-saved-indicator";

function stamp(value: string) {
  if (!value) return "unknown time";
  try {
    return new Date(value).toLocaleString();
  } catch {
    return value;
  }
}

export function MemoryManagerView({
  ws,
  setWs,
  demoSignal,
  onFailure,
}: {
  ws: Workspace;
  setWs: (updater: (prev: Workspace) => Workspace) => void;
  /** Optional demo of the in-thread indicator (no command-app mount). */
  demoSignal?: { memorySaved: boolean; savedMemoryId?: string | null };
  /** Optional: reportFailure for top View log — mount wiring may live outside this lane. */
  onFailure?: (message: string, retry: () => void) => void;
}) {
  const [query, setQuery] = useState("");
  const [scopeFilter, setScopeFilter] = useState<"all" | MemoryScope>("all");
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const searchInput = useRef<HTMLInputElement>(null);
  const [scope, setScope] = useState<MemoryScope>("global");
  const [draft, setDraft] = useState("");
  const [editId, setEditId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [actionState, setActionState] = useState<MemoryActionState>({ status: "idle" });
  const [lastSaved, setLastSaved] = useState<{ memorySaved: boolean; savedMemoryId: string | null }>({
    memorySaved: false,
    savedMemoryId: null,
  });

  const contradictions = useMemo(
    () => detectWorkspaceContradictions(ws, 8).filter((c) => !dismissedIds.includes(c.id)),
    [ws, dismissedIds],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ws.memories
      .filter((item) => !item.archived)
      .filter((item) => (scopeFilter === "all" ? true : item.scope === scopeFilter))
      .filter((item) => (!q ? true : item.text.toLowerCase().includes(q) || item.scope.includes(q)))
      .slice()
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }, [ws.memories, query, scopeFilter]);

  const scopeCounts = useMemo(() => {
    const active = ws.memories.filter((item) => !item.archived);
    return {
      total: active.length,
      global: active.filter((item) => item.scope === "global").length,
      project: active.filter((item) => item.scope === "project").length,
      chat: active.filter((item) => item.scope === "chat").length,
    };
  }, [ws.memories]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const editable = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      if (!editable && !e.metaKey && !e.ctrlKey && !e.altKey && e.key === "/") {
        e.preventDefault();
        searchInput.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function exportMemories(format: "md" | "json") {
    const stampDay = new Date().toISOString().slice(0, 10);
    const items = visible.map((item) => ({
      id: item.id,
      scope: item.scope,
      updatedAt: item.updatedAt,
      text: item.text,
    }));
    const body =
      format === "json"
        ? JSON.stringify({ schema: "adrians-mind-memories/v1", exportedAt: new Date().toISOString(), count: items.length, memories: items }, null, 2)
        : [
            `# Adrian's Mind OS — Saved Memories (${stampDay})`,
            "",
            ...items.map((item) => `- **[${item.scope}]** (${item.updatedAt})\n  ${item.text}`),
          ].join("\n");
    const blob = new Blob([body], { type: format === "json" ? "application/json" : "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `adrian-memories-${stampDay}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function applyAction(params: MemoryActionParams) {
    const snap = snapshotMemoryActionParams(params);
    const run = () => {
      let createdId: string | null = null;
      const result = runMemoryAction(snap, {
        saveNew: ({ text, scope: nextScope }) => {
          setWs((prev) => {
            const before = new Set(prev.memories.map((item) => item.id));
            const next = addMemory(prev, {
              scope: nextScope,
              text,
              source: "owner",
              projectId: null,
              chatId: null,
            });
            createdId = next.memories.find((item) => !before.has(item.id))?.id ?? null;
            return next;
          });
          setDraft("");
          setLastSaved({ memorySaved: true, savedMemoryId: createdId });
        },
        saveEdit: ({ id, text }) => {
          setWs((prev) => reviseMemory(prev, id, text));
          setEditId(null);
          setLastSaved({ memorySaved: true, savedMemoryId: id });
        },
        remove: ({ id }) => {
          setWs((prev) => deleteMemory(prev, id));
          setLastSaved((prev) =>
            prev.savedMemoryId === id ? { memorySaved: false, savedMemoryId: null } : prev,
          );
        },
      });
      if (result.ok) {
        setActionState({ status: "ok" });
        return;
      }
      setActionState({ status: "error", message: result.message, params: result.params });
      const retry = onceRetry(() => run());
      if (retry) onFailure?.(result.message, retry);
    };
    run();
  }

  function saveNew() {
    applyAction({ kind: "save_new", text: draft, scope });
  }

  function saveEdit(item: MemoryItem) {
    applyAction({ kind: "save_edit", id: item.id, text: editText });
  }

  function remove(item: MemoryItem) {
    applyAction({ kind: "delete", id: item.id });
  }

  const signal = demoSignal ?? lastSaved;

  return (
    <section className="page-shell" data-testid="memory-manager">
      <div className="page-hero mb-4">
        <div className="mb-3 flex items-center gap-3">
          <img src="/brand/logo-mark.jpg" alt="" className="logo-mark size-10 rounded-2xl object-cover" />
          <div>
            <p className="meta-label">Memory</p>
            <h1 className="font-display text-3xl font-bold">Memory manager</h1>
          </div>
        </div>
        <p className="text-sm text-muted">
          Real notes stored in this workspace (scopes: global, project, chat). Delete removes the row. Text is
          length-capped at {MEMORY_TEXT_MAX} and rendered as plain text (React escapes markup).
        </p>
      </div>

      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center">
        <a href="/" className="inline-flex min-h-11 items-center justify-center rounded-panel border border-line px-4 text-sm">
          Back to Chat
        </a>
        <div className="flex min-h-11 flex-col justify-center rounded-panel border border-line bg-surface px-3 py-2 text-sm text-muted">
          <p data-testid="memory-permission-guidance">
            This page manages saved notes. Whether a chat may use them is a separate per-chat choice in Chat.
          </p>
          <p className="mt-1 text-xs" data-testid="memory-scope-guidance">
            This page can save global notes only. Project and chat notes need a selected owner; existing scoped notes remain listed below.
          </p>
        </div>
      </div>

      <div className="mb-4">
        <MemorySavedIndicator memorySaved={signal.memorySaved} savedMemoryId={signal.savedMemoryId} />
      </div>

      <div className="glow-card mb-4 grid gap-3 rounded-panel border border-line p-4">
        <label className="text-sm font-semibold text-fg" htmlFor="memory-draft">
          Add a note
        </label>
        <textarea
          id="memory-draft"
          data-testid="memory-draft"
          value={draft}
          maxLength={MEMORY_TEXT_MAX}
          onChange={(event) => setDraft(event.target.value)}
          rows={3}
          placeholder="Write a note you want kept"
          className="rounded-panel border border-line bg-bg px-3 py-2 text-sm"
        />
        <div className="flex flex-wrap gap-2">
          <select
            aria-label="Memory scope"
            data-testid="memory-scope"
            value={scope}
            onChange={(event) => setScope(event.target.value as MemoryScope)}
            className="min-h-11 rounded-panel border border-line bg-bg px-3 text-sm"
          >
            <option value="global">global</option>
            <option value="project" disabled>project (select a project first)</option>
            <option value="chat" disabled>chat (select a chat first)</option>
          </select>
          <button
            type="button"
            data-testid="memory-add"
            className="min-h-11 rounded-panel border border-fg bg-surface px-4 text-sm font-semibold"
            onClick={saveNew}
          >
            Save note
          </button>
        </div>
        <MemoryActionFailureBanner
          state={actionState}
          onRetry={
            actionState.status === "error"
              ? onceRetry(() => applyAction(actionState.params)) ?? (() => undefined)
              : () => undefined
          }
        />
      </div>

      {contradictions.length > 0 && (
        <section className="os-glass-card mb-4 p-4 space-y-3 border-amber-500/40" aria-label="Detected memory contradictions">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold flex items-center gap-2 text-amber-200">
              <AlertTriangle size={15} aria-hidden="true" />
              {contradictions.length} potential contradiction{contradictions.length > 1 ? "s" : ""} detected
            </h2>
            <span className="text-[11px] text-muted">1-click resolution</span>
          </div>
          <div className="grid gap-2">
            {contradictions.slice(0, 3).map((alert) => (
              <div key={alert.id} className="rounded-xl border border-amber-500/25 bg-bg/50 p-3 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-amber-200">{alert.polarityPair} · shared: {alert.sharedTerms.slice(0, 3).join(", ")}</strong>
                  <button
                    type="button"
                    className="rounded-lg border border-line px-2 py-1 text-muted hover:text-fg"
                    onClick={() => setDismissedIds((cur) => [...cur, alert.id])}
                  >
                    Dismiss
                  </button>
                </div>
                <div className="grid gap-2 md:grid-cols-2">
                  <div className="rounded-lg border border-line p-2 space-y-1">
                    <p className="text-fg line-clamp-2">{alert.a.excerpt}</p>
                    {alert.a.kind === "memory" && (
                      <button
                        type="button"
                        className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-200"
                        onClick={() => {
                          if (alert.b.kind === "memory") applyAction({ kind: "delete", id: alert.b.id });
                          setDismissedIds((cur) => [...cur, alert.id]);
                        }}
                      >
                        Keep A (remove B)
                      </button>
                    )}
                  </div>
                  <div className="rounded-lg border border-line p-2 space-y-1">
                    <p className="text-fg line-clamp-2">{alert.b.excerpt}</p>
                    {alert.b.kind === "memory" && (
                      <button
                        type="button"
                        className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-200"
                        onClick={() => {
                          if (alert.a.kind === "memory") applyAction({ kind: "delete", id: alert.a.id });
                          setDismissedIds((cur) => [...cur, alert.id]);
                        }}
                      >
                        Keep B (remove A)
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-5" aria-label="Memory summary stats">
        <div className="rounded-xl border border-line bg-surface/60 px-3 py-2">
          <p className="text-[10px] uppercase tracking-wider text-muted">Active</p>
          <p className="text-lg font-semibold tabular-nums">{scopeCounts.total}</p>
        </div>
        <div className="rounded-xl border border-line bg-surface/60 px-3 py-2">
          <p className="text-[10px] uppercase tracking-wider text-muted">Global</p>
          <p className="text-lg font-semibold tabular-nums">{scopeCounts.global}</p>
        </div>
        <div className="rounded-xl border border-line bg-surface/60 px-3 py-2">
          <p className="text-[10px] uppercase tracking-wider text-muted">Project</p>
          <p className="text-lg font-semibold tabular-nums">{scopeCounts.project}</p>
        </div>
        <div className="rounded-xl border border-line bg-surface/60 px-3 py-2">
          <p className="text-[10px] uppercase tracking-wider text-muted">Chat</p>
          <p className="text-lg font-semibold tabular-nums">{scopeCounts.chat}</p>
        </div>
        <div className="rounded-xl border border-line bg-surface/60 px-3 py-2 col-span-2 sm:col-span-1">
          <p className="text-[10px] uppercase tracking-wider text-muted">Conflicts</p>
          <p className={`text-lg font-semibold tabular-nums ${contradictions.length ? "text-amber-300" : ""}`}>{contradictions.length}</p>
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setQuery("");
          }}
          placeholder="Search notes (press /)"
          aria-label="Search notes"
          ref={searchInput}
          data-testid="memory-search"
          className="min-h-11 flex-1 min-w-[200px] rounded-panel border border-line bg-bg px-3 text-sm"
        />
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by memory scope">
          {(["all", "global", "project", "chat"] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={scopeFilter === s}
              onClick={() => setScopeFilter(s)}
              className={`min-h-9 rounded-full border px-3 text-xs capitalize ${
                scopeFilter === s ? "border-sky-400/60 bg-sky-500/15 text-fg" : "border-line text-muted"
              }`}
            >
              {s}
            </button>
          ))}
        </div>
        <div className="flex gap-1.5">
          <button type="button" onClick={() => exportMemories("md")} data-testid="memory-export-md" className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-line px-2.5 text-xs hover:border-sky-400/50">
            <Download size={12} aria-hidden="true" />
            MD
          </button>
          <button type="button" onClick={() => exportMemories("json")} data-testid="memory-export-json" className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-line px-2.5 text-xs hover:border-sky-400/50">
            <Download size={12} aria-hidden="true" />
            JSON
          </button>
        </div>
      </div>

      {visible.length === 0 ? (
        <div
          className="dense-card rounded-panel border border-line p-6 text-center text-sm text-muted"
          data-testid="memory-empty"
        >
          {query.trim() && ws.memories.some((item) => !item.archived) ? (
            <>
              <p role="status">No notes match your search.</p>
              <button type="button" className="mt-2 min-h-11 rounded-panel border border-line px-3" onClick={() => { setQuery(""); searchInput.current?.focus(); }}>Clear search</button>
            </>
          ) : (
            <p>No saved notes yet. Add a note above to keep it in this workspace.</p>
          )}
        </div>
      ) : (
        <ul className="space-y-2" data-testid="memory-list">
          {visible.map((item) => {
            const highEntropy = detectHighEntropyTokens(item.text);
            const isExactLocked = highEntropy.length >= 2;
            return (
            <li key={item.id} className="os-glass-card rounded-panel border border-line p-3.5 text-sm" data-testid="memory-row">
              {editId === item.id ? (
                <textarea
                  value={editText}
                  maxLength={MEMORY_TEXT_MAX}
                  onChange={(event) => setEditText(event.target.value)}
                  className="min-h-20 w-full rounded-panel border border-line bg-bg px-2 py-1"
                  data-testid="memory-edit-text"
                />
              ) : (
                <p className="whitespace-pre-wrap text-fg" data-testid="memory-text">
                  {item.text}
                </p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted" data-testid="memory-scope-label">
                <span>
                  scope: {item.scope}
                  {item.projectId ? ` · project ${item.projectId}` : ""}
                  {item.chatId ? ` · chat ${item.chatId}` : ""} · {stamp(item.updatedAt || item.createdAt)}
                </span>
                {isExactLocked ? (
                  <span
                    className="inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200"
                    title={`MDL exact-fact tokens detected: ${highEntropy.slice(0, 4).join(", ")}`}
                  >
                    <Lock size={10} aria-hidden="true" />
                    RAW-LOCK ({highEntropy.length})
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-semibold text-sky-200">
                    <Sparkles size={10} aria-hidden="true" />
                    PROCEDURE
                  </span>
                )}
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {editId === item.id ? (
                  <button
                    type="button"
                    className="min-h-11 rounded-panel border border-line px-3"
                    data-testid="memory-save-edit"
                    onClick={() => saveEdit(item)}
                  >
                    Save edit
                  </button>
                ) : (
                  <button
                    type="button"
                    className="min-h-11 rounded-panel border border-line px-3"
                    data-testid="memory-edit"
                    onClick={() => {
                      setEditId(item.id);
                      setEditText(item.text);
                    }}
                  >
                    Edit
                  </button>
                )}
                <button
                  type="button"
                  className="min-h-11 rounded-panel border border-line px-3"
                  data-testid="memory-delete"
                  onClick={() => remove(item)}
                >
                  Delete
                </button>
              </div>
            </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
