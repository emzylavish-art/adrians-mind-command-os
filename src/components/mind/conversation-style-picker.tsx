import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CONVERSATIONAL_PERSONALITIES,
  PERSONALITY_CATEGORIES,
  searchPersonalities,
  type PersonalityId,
} from "@/lib/mind/personalities";
import {
  deleteCustomStyle,
  customStyleInstructions,
  readStyleLibrary,
  rememberStyle,
  saveCustomStyle,
  toggleStyleFavorite,
  writeStyleLibrary,
  type SavedCustomStyle,
  type StyleLibraryPreferences,
} from "@/lib/mind/personalities/library";
import { useAccountPreferences } from "./account-preferences-context";

type CustomStyleDraft = {
  name: string;
  description: string;
  category: string;
  personalityInstructions: string;
  behaviourInstructions: string;
  tone: string;
  responseDepth: SavedCustomStyle["responseDepth"];
  technicalLevel: SavedCustomStyle["technicalLevel"];
  keywords: string;
};

type BuiltinEntry = { kind: "builtin"; id: PersonalityId; label: string; category: string; description: string };
type CustomEntry = { kind: "custom"; id: string; label: string; category: string; description: string; style: SavedCustomStyle };
type StyleEntry = BuiltinEntry | CustomEntry;

type ConversationStylePickerProps = {
  personalityId: PersonalityId;
  customPersonality?: string;
  onChange: (id: PersonalityId) => void;
  onCustomStyleSelect?: (instructions: string) => void;
  disabled?: boolean;
  compact?: boolean;
};

const emptyDraft = (): CustomStyleDraft => ({
  name: "", description: "", category: "Custom", personalityInstructions: "",
  behaviourInstructions: "", tone: "direct", responseDepth: "balanced",
  technicalLevel: "intermediate", keywords: "",
});

function draftFromStyle(style: SavedCustomStyle): CustomStyleDraft {
  return {
    name: style.name, description: style.description, category: style.category,
    personalityInstructions: style.personalityInstructions, behaviourInstructions: style.behaviourInstructions,
    tone: style.tone, responseDepth: style.responseDepth, technicalLevel: style.technicalLevel,
    keywords: style.keywords.join(", "),
  };
}

function newStyleId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(12);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
    return "style-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return "style-" + Date.now().toString(36) + "-fallback";
}

export function ConversationStylePicker({
  personalityId, customPersonality = "", onChange, onCustomStyleSelect, disabled = false, compact = false,
}: ConversationStylePickerProps) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const categoryListId = useId();
  const storage = useAccountPreferences();
  const [library, setLibrary] = useState(() => readStyleLibrary(storage));
  const [view, setView] = useState<"all" | "favorites" | "recent" | "custom">("all");
  const [saveError, setSaveError] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<CustomStyleDraft>(emptyDraft);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selected = CONVERSATIONAL_PERSONALITIES.find((profile) => profile.id === personalityId) ?? CONVERSATIONAL_PERSONALITIES[0];

  const categoryOptions = useMemo(
    () => [...new Set([...PERSONALITY_CATEGORIES, ...library.customCategories])],
    [library.customCategories],
  );

  const results = useMemo((): StyleEntry[] => {
    const builtins: StyleEntry[] = searchPersonalities(query, "all")
      .filter((profile) => category === "all" || profile.category === category)
      .map((profile) => ({ kind: "builtin", id: profile.id, label: profile.label, category: profile.category, description: profile.description }));
    const normalized = query.trim().toLocaleLowerCase();
    const custom: StyleEntry[] = library.customStyles
      .filter((style) => category === "all" || style.category === category)
      .filter((style) => !normalized || [style.id, style.name, style.description, style.category, ...style.keywords]
        .some((value) => value.toLocaleLowerCase().includes(normalized)))
      .map((style) => ({ kind: "custom", id: style.id, label: style.name, category: style.category, description: style.description, style }));
    let combined = view === "custom" ? custom : [...builtins, ...custom];
    if (view === "favorites") combined = combined.filter((entry) => library.favorites.includes(entry.id));
    if (view === "recent") {
      const byId = new Map(combined.map((entry) => [entry.id, entry]));
      combined = library.recent.map((id) => byId.get(id)).filter((entry): entry is StyleEntry => entry !== undefined);
    }
    return combined;
  }, [query, category, view, library]);

  useEffect(() => { setLibrary(readStyleLibrary(storage)); }, [storage]);

  const persist = (next: StyleLibraryPreferences): boolean => {
    if (!writeStyleLibrary(storage, next)) {
      setSaveError("Style preferences could not be saved. Your current selection remains active for this conversation.");
      return false;
    }
    setLibrary(next);
    setSaveError("");
    return true;
  };

  const toggleFavorite = (id: string) => persist(toggleStyleFavorite(library, id));

  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const chooseBuiltin = (id: PersonalityId) => {
    persist(rememberStyle(library, id));
    onChange(id);
    close();
  };

  const chooseCustom = (style: SavedCustomStyle) => {
    persist(rememberStyle(library, style.id));
    onChange("custom");
    onCustomStyleSelect?.(customStyleInstructions(style));
    close();
  };

  const categoryLabel = (value: string) => value === "all" ? "All styles"
    : value === "personality" ? "Personality"
    : value === "intelligence" ? "Intelligence"
    : value === "cybersecurity" ? "Cybersecurity"
    : value === "development" ? "Development"
    : value === "business" ? "Business"
    : value === "creative" ? "Creative"
    : value === "learning" ? "Learning" : value;

  const beginCreate = () => {
    setEditingId(null);
    setDraft(emptyDraft());
    setDeleteId(null);
    setFormOpen(true);
    setView("custom");
  };

  const beginEdit = (style: SavedCustomStyle) => {
    setEditingId(style.id);
    setDraft(draftFromStyle(style));
    setDeleteId(null);
    setFormOpen(true);
  };

  const saveDraft = () => {
    const name = draft.name.trim();
    const personalityInstructions = draft.personalityInstructions.trim();
    const categoryName = draft.category.trim() || "Custom";
    if (!name || !personalityInstructions) {
      setSaveError("Give this style a name and personality instructions before saving.");
      return;
    }
    if (!editingId && library.customStyles.length >= 500) {
      setSaveError("The library has reached its 500 custom-style limit. Delete an unused style before adding another.");
      return;
    }
    if (!library.customCategories.includes(categoryName) && library.customCategories.length >= 50) {
      setSaveError("The library has reached its 50-category limit. Reuse an existing category before saving.");
      return;
    }
    const existing = editingId ? library.customStyles.find((style) => style.id === editingId) : undefined;
    const now = new Date().toISOString();
    const nextStyle: SavedCustomStyle = {
      id: editingId ?? newStyleId(), name, description: draft.description.trim(), category: categoryName,
      personalityInstructions, behaviourInstructions: draft.behaviourInstructions.trim(), tone: draft.tone.trim() || "direct",
      responseDepth: draft.responseDepth, technicalLevel: draft.technicalLevel,
      keywords: draft.keywords.split(",").map((item) => item.trim()).filter(Boolean).slice(0, 30),
      version: existing?.version ?? 1, createdAt: existing?.createdAt ?? now, updatedAt: now,
    };
    if (!persist(saveCustomStyle(library, nextStyle))) return;
    setFormOpen(false);
    setEditingId(null);
    setDraft(emptyDraft());
    setView("custom");
  };

  const duplicateStyle = (style: SavedCustomStyle) => {
    if (library.customStyles.length >= 500) {
      setSaveError("The library has reached its 500 custom-style limit. Delete an unused style before duplicating.");
      return;
    }
    const now = new Date().toISOString();
    persist(saveCustomStyle(library, {
      ...style, id: newStyleId(), name: (style.name + " copy").slice(0, 80),
      version: 1, createdAt: now, updatedAt: now,
    }));
  };

  const confirmDelete = (id: string) => {
    if (persist(deleteCustomStyle(library, id))) setDeleteId(null);
  };

  return (
    <div className="min-w-0">
      <button ref={triggerRef} type="button" aria-label={`Conversation style: ${selected.label}`} aria-haspopup="dialog" aria-expanded={open} disabled={disabled}
        onClick={() => setOpen(true)}
        className={`inline-flex min-h-10 max-w-full items-center gap-2 rounded-panel border border-line bg-surface px-3 text-sm text-fg hover:bg-raised disabled:cursor-not-allowed disabled:opacity-50 ${compact ? "w-full justify-between" : ""}`}>
        <span className="truncate">{compact ? "Style" : "Conversation style"}: {selected.label}</span>
        <span aria-hidden="true" className="text-muted">⌄</span>
      </button>
      {open && typeof document !== "undefined" && createPortal(
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/55 p-3 sm:p-6" role="presentation"
          onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
          <section role="dialog" aria-modal="true" aria-labelledby={titleId}
            className="flex max-h-[min(86dvh,48rem)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-line bg-surface text-fg shadow-2xl">
            <header className="flex items-start justify-between gap-3 border-b border-line p-4">
              <div className="min-w-0">
                <h2 id={titleId} className="text-lg font-semibold">Style Library</h2>
                <p className="mt-1 text-sm text-muted">Choose or build a conversation profile. Styles affect presentation, not permissions.</p>
              </div>
              <button type="button" onClick={close} className="min-h-11 rounded-panel border border-line px-3 text-sm">Close</button>
            </header>
            <div className="space-y-3 border-b border-line p-4">
              <div className="flex flex-wrap gap-2" role="group" aria-label="Style library views">
                {([
                  { id: "all", label: "All" }, { id: "favorites", label: "Favourites" },
                  { id: "recent", label: "Recently used" }, { id: "custom", label: "My styles" },
                ] as const).map((item) => (
                  <button key={item.id} type="button" aria-pressed={view === item.id}
                    onClick={() => { setView(item.id); setFormOpen(false); }}
                    className={`min-h-9 rounded-full border px-3 text-xs ${view === item.id ? "border-accent bg-accent/15 text-fg" : "border-line text-muted"}`}>{item.label}</button>
                ))}
                <button type="button" onClick={beginCreate} className="min-h-9 rounded-full border border-accent px-3 text-xs text-accent">Create style</button>
              </div>
              <label className="block">
                <span className="sr-only">Search styles</span>
                <input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search by name, description, category or keyword…"
                  className="min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm" />
              </label>
              <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Style categories">
                {(["all", ...categoryOptions] as const).map((item) => (
                  <button key={item} type="button" aria-pressed={category === item} onClick={() => setCategory(item)}
                    className={`min-h-9 shrink-0 rounded-full border px-3 text-xs ${category === item ? "border-accent bg-accent/15 text-fg" : "border-line text-muted"}`}>{categoryLabel(item)}</button>
                ))}
              </div>
              <p className="text-xs text-muted" aria-live="polite">{results.length} matching styles · {selected.label} selected</p>
              {saveError && <p role="alert" className="text-xs text-danger">{saveError}</p>}
            </div>
            {formOpen && (
              <form className="grid max-h-[42dvh] shrink-0 gap-3 overflow-y-auto border-b border-line p-4 sm:grid-cols-2"
                onSubmit={(event) => { event.preventDefault(); saveDraft(); }}>
                <label className="block text-xs font-medium">Style name
                  <input required maxLength={80} value={draft.name} onChange={(event) => setDraft((value) => ({ ...value, name: event.target.value }))}
                    className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm" placeholder="e.g. Systems Strategist" />
                </label>
                <label className="block text-xs font-medium">Category
                  <input list={categoryListId} maxLength={50} value={draft.category} onChange={(event) => setDraft((value) => ({ ...value, category: event.target.value }))}
                    className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm" placeholder="Create or choose a category" />
                  <datalist id={categoryListId}>{categoryOptions.map((item) => <option key={item} value={item} />)}</datalist>
                </label>
                <label className="block text-xs font-medium sm:col-span-2">Description
                  <input maxLength={240} value={draft.description} onChange={(event) => setDraft((value) => ({ ...value, description: event.target.value }))}
                    className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm" placeholder="What this style is best at" />
                </label>
                <label className="block text-xs font-medium sm:col-span-2">Personality instructions
                  <textarea required maxLength={800} rows={3} value={draft.personalityInstructions}
                    onChange={(event) => setDraft((value) => ({ ...value, personalityInstructions: event.target.value }))}
                    className="mt-1 w-full rounded-panel border border-line bg-bg px-3 py-2 text-sm"
                    placeholder="Describe the tone, point of view and communication style." />
                </label>
                <label className="block text-xs font-medium sm:col-span-2">Task behaviour
                  <textarea maxLength={800} rows={2} value={draft.behaviourInstructions}
                    onChange={(event) => setDraft((value) => ({ ...value, behaviourInstructions: event.target.value }))}
                    className="mt-1 w-full rounded-panel border border-line bg-bg px-3 py-2 text-sm"
                    placeholder="Describe how answers should be structured or how problems should be approached." />
                </label>
                <label className="block text-xs font-medium">Tone
                  <input maxLength={40} value={draft.tone} onChange={(event) => setDraft((value) => ({ ...value, tone: event.target.value }))}
                    className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm" />
                </label>
                <label className="block text-xs font-medium">Keywords (comma-separated)
                  <input value={draft.keywords} onChange={(event) => setDraft((value) => ({ ...value, keywords: event.target.value }))}
                    className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm" placeholder="strategy, planning, analysis" />
                </label>
                <label className="block text-xs font-medium">Response depth
                  <select value={draft.responseDepth} onChange={(event) => setDraft((value) => ({ ...value, responseDepth: event.target.value as SavedCustomStyle["responseDepth"] }))}
                    className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm">
                    <option value="concise">Concise</option><option value="balanced">Balanced</option><option value="detailed">Detailed</option><option value="comprehensive">Comprehensive</option>
                  </select>
                </label>
                <label className="block text-xs font-medium">Technical level
                  <select value={draft.technicalLevel} onChange={(event) => setDraft((value) => ({ ...value, technicalLevel: event.target.value as SavedCustomStyle["technicalLevel"] }))}
                    className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm">
                    <option value="beginner">Beginner</option><option value="intermediate">Intermediate</option><option value="advanced">Advanced</option><option value="expert">Expert</option>
                  </select>
                </label>
                <p className="text-xs text-muted sm:col-span-2">Applied instructions are safely composed into the existing 800-character per-conversation style field. They cannot grant tools, permissions or approval.</p>
                <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
                  <button type="button" onClick={() => { setFormOpen(false); setEditingId(null); setDraft(emptyDraft()); }}
                    className="min-h-10 rounded-panel border border-line px-3 text-sm">Cancel</button>
                  <button type="submit" className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink">{editingId ? "Save changes" : "Save style"}</button>
                </div>
              </form>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {results.length === 0 ? (
                <div className="rounded-panel border border-dashed border-line p-6 text-center text-sm text-muted">
                  {view === "custom" ? "No custom styles yet. Create one to build your own reusable conversation profile." : "No styles match this search."}
                </div>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {results.map((entry) => {
                    const isSelected = entry.kind === "builtin"
                      ? personalityId === entry.id
                      : personalityId === "custom" && customPersonality === customStyleInstructions(entry.style);
                    return (
                      <article key={entry.id} className={`min-h-28 rounded-xl border p-3 transition-colors ${isSelected ? "border-accent bg-accent/10" : "border-line bg-bg"}`}>
                        <div className="flex items-start justify-between gap-2">
                          <button type="button" aria-pressed={isSelected}
                            onClick={() => entry.kind === "builtin" ? chooseBuiltin(entry.id) : chooseCustom(entry.style)}
                            className="min-w-0 flex-1 text-left">
                            <span className="block font-semibold">{entry.label}</span>
                            {isSelected && <span className="text-xs text-accent">Selected</span>}
                          </button>
                          <button type="button" aria-label={library.favorites.includes(entry.id) ? `Remove ${entry.label} from favourites` : `Add ${entry.label} to favourites`}
                            aria-pressed={library.favorites.includes(entry.id)} onClick={() => toggleFavorite(entry.id)}
                            className="min-h-11 min-w-11 rounded-full border border-line text-lg" title="Toggle favourite">
                            {library.favorites.includes(entry.id) ? "★" : "☆"}
                          </button>
                        </div>
                        <button type="button" onClick={() => entry.kind === "builtin" ? chooseBuiltin(entry.id) : chooseCustom(entry.style)}
                          className="mt-1 block w-full text-left">
                          <span className="block text-xs leading-relaxed text-muted">{entry.description}</span>
                          <span className="mt-2 block text-[10px] uppercase tracking-wide text-muted">{categoryLabel(entry.category)}{entry.kind === "custom" ? ` · v${entry.style.version}` : ""}</span>
                        </button>
                        {entry.kind === "custom" && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            <button type="button" onClick={() => beginEdit(entry.style)} className="min-h-8 rounded border border-line px-2 text-xs">Edit</button>
                            <button type="button" onClick={() => duplicateStyle(entry.style)} className="min-h-8 rounded border border-line px-2 text-xs">Duplicate</button>
                            {deleteId === entry.id ? (
                              <>
                                <button type="button" onClick={() => confirmDelete(entry.id)} className="min-h-8 rounded border border-danger px-2 text-xs text-danger">Confirm delete</button>
                                <button type="button" onClick={() => setDeleteId(null)} className="min-h-8 rounded border border-line px-2 text-xs">Cancel</button>
                              </>
                            ) : (
                              <button type="button" onClick={() => setDeleteId(entry.id)} className="min-h-8 rounded border border-line px-2 text-xs">Delete</button>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>,
        document.body,
      )}
    </div>
  );
}
