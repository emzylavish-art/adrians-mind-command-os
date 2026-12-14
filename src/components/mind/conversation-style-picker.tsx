import { useEffect, useMemo, useState } from "react";
import { BUILTIN_PERSONALITIES, PERSONALITY_CATEGORIES, searchPersonalities } from "@/lib/mind/personalities/library";
import { useAccountPreferences } from "./account-preferences-context";
import type { PersonalityId } from "@/lib/mind/personalities";

const STORAGE_KEY = "amcos.conversation-style-library.v1";
type LibraryState = { favorites: string[]; recent: string[]; categories: string[]; assignments: Record<string, string> };
const emptyState = (): LibraryState => ({ favorites: [], recent: [], categories: [], assignments: {} });
function readState(storage: ReturnType<typeof useAccountPreferences>): LibraryState {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return emptyState();
    const value = JSON.parse(raw) as Partial<LibraryState>;
    const ids = new Set(BUILTIN_PERSONALITIES.map(item => item.id));
    const categories = Array.isArray(value.categories) ? [...new Set(value.categories.filter((name): name is string => typeof name === "string" && /^[\p{L}\p{N}][\p{L}\p{N} &_-]{0,39}$/u.test(name.trim())))].slice(0, 30) : [];
    return {
      favorites: Array.isArray(value.favorites) ? [...new Set(value.favorites.filter((id): id is string => typeof id === "string" && ids.has(id)))].slice(0, 140) : [],
      recent: Array.isArray(value.recent) ? [...new Set(value.recent.filter((id): id is string => typeof id === "string" && ids.has(id)))].slice(0, 12) : [],
      categories,
      assignments: value.assignments && typeof value.assignments === "object" && !Array.isArray(value.assignments)
        ? Object.fromEntries(Object.entries(value.assignments).filter(([id, name]) => ids.has(id) && typeof name === "string" && categories.includes(name)).slice(0, 140))
        : {},
    };
  } catch { return emptyState(); }
}

export function ConversationStylePicker({ value, onChange, disabled = false }: { value: PersonalityId; onChange: (value: PersonalityId) => void; disabled?: boolean }) {
  const storage = useAccountPreferences();
  const [state, setState] = useState<LibraryState>(() => readState(storage));
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [newCategory, setNewCategory] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => { setState(readState(storage)); }, [storage]);
  useEffect(() => { try { storage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* Keep this session's controls usable. */ } }, [storage, state]);
  const selected = BUILTIN_PERSONALITIES.find(item => item.id === value);
  const visible = useMemo(() => {
    if (category === "favorites") return searchPersonalities(query).filter(item => state.favorites.includes(item.id));
    if (category === "recent") return searchPersonalities(query).filter(item => state.recent.includes(item.id));
    if (category.startsWith("custom:")) return searchPersonalities(query).filter(item => state.assignments[item.id] === category.slice(7));
    return searchPersonalities(query, category);
  }, [query, category, state]);
  function choose(id: string) {
    onChange(id); setState(current => ({ ...current, recent: [id, ...current.recent.filter(item => item !== id)].slice(0, 12) }));
    setOpen(false);
  }
  function toggleFavorite(id: string) {
    setState(current => ({ ...current, favorites: current.favorites.includes(id) ? current.favorites.filter(item => item !== id) : [...current.favorites, id].slice(-140) }));
  }
  function addCategory() {
    const name = newCategory.trim();
    if (!name || name.length > 40 || state.categories.some(item => item.toLowerCase() === name.toLowerCase())) return;
    setState(current => ({ ...current, categories: [...current.categories, name].slice(0, 30) }));
    setNewCategory("");
  }
  function assignSelected(name: string) {
    if (!selected || !name) return;
    setState(current => ({ ...current, assignments: { ...current.assignments, [selected.id]: name } }));
  }
  return <div className="min-w-0 space-y-2" data-testid="conversation-style-library">
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold text-muted">Conversation style</span>
      <button type="button" className="min-h-10 min-w-0 max-w-full rounded-panel border border-line bg-surface px-3 text-left text-sm" aria-expanded={open} aria-controls="conversation-style-library-panel" disabled={disabled} onClick={() => setOpen(value => !value)}>
        <span className="truncate">{selected?.label ?? (value === "custom" ? "Custom" : "Assistant")}</span>
      </button>
      {selected && <span className="text-xs text-muted">{selected.categoryLabel}</span>}
    </div>
    {open && <section id="conversation-style-library-panel" className="max-w-2xl space-y-3 rounded-panel border border-line bg-surface p-3 shadow-lg" aria-label="Searchable conversation style library">
      <label className="block text-xs font-semibold text-muted">Search 140 built-in styles
        <input value={query} onChange={event => setQuery(event.target.value)} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm text-fg" placeholder="Search styles, behavior or category" />
      </label>
      <label className="block text-xs font-semibold text-muted">Browse category
        <select value={category} onChange={event => setCategory(event.target.value)} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm text-fg">
          <option value="all">All styles</option><option value="favorites">Favourites</option><option value="recent">Recently used</option>
          {PERSONALITY_CATEGORIES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          {state.categories.map(item => <option key={item} value={"custom:" + item}>My category: {item}</option>)}
        </select>
      </label>
      <div className="flex items-center justify-between gap-2 text-xs text-muted"><span>{visible.length} styles found</span>{query && <button type="button" className="min-h-9 px-2 underline" onClick={() => setQuery("")}>Clear search</button>}</div>
      <button type="button" className="min-h-10 rounded-panel border border-line px-3 text-xs" onClick={() => choose("custom")}>Use Custom style instructions</button>
      <div className="max-h-64 space-y-1 overflow-y-auto" role="listbox" aria-label="Available conversation styles">
        {visible.map(item => <div key={item.id} className="flex items-center gap-1">
          <button type="button" role="option" aria-selected={value === item.id} className="min-h-11 min-w-0 flex-1 rounded-panel px-2 text-left text-sm hover:bg-surface-2 aria-selected:bg-surface-2" onClick={() => choose(item.id)}>
            <strong className="block">{item.label}</strong><span className="block text-xs text-muted">{item.description}</span>
          </button>
          <button type="button" className="grid size-10 shrink-0 place-items-center rounded-panel text-sm" aria-label={(state.favorites.includes(item.id) ? "Remove from favourites: " : "Add to favourites: ") + item.label} aria-pressed={state.favorites.includes(item.id)} onClick={() => toggleFavorite(item.id)}>{state.favorites.includes(item.id) ? "★" : "☆"}</button>
          {state.categories.length > 0 && <select aria-label={"Assign " + item.label + " to custom category"} className="max-w-28 min-h-10 rounded-panel border border-line bg-bg text-xs" value={state.assignments[item.id] ?? ""} onChange={event => setState(current => ({ ...current, assignments: { ...current.assignments, [item.id]: event.target.value } }))}><option value="">Category…</option>{state.categories.map(name => <option key={name} value={name}>{name}</option>)}</select>}
        </div>)}
        {visible.length === 0 && <p className="p-3 text-sm text-muted">No styles match this search and category.</p>}
      </div>
      <div className="grid gap-2 border-t border-line pt-3 sm:grid-cols-2">
        <form className="flex min-w-0 gap-1" onSubmit={event => { event.preventDefault(); addCategory(); }}>
          <input aria-label="New style category" value={newCategory} onChange={event => setNewCategory(event.target.value)} maxLength={40} placeholder="Create a category" className="min-h-10 min-w-0 flex-1 rounded-panel border border-line bg-bg px-2 text-xs" />
          <button type="submit" className="min-h-10 rounded-panel border border-line px-2 text-xs" disabled={!newCategory.trim()}>Add</button>
        </form>
        <label className="flex items-center gap-2 text-xs text-muted">Assign selected style
          <select aria-label="Assign selected style to custom category" value={selected ? state.assignments[selected.id] ?? "" : ""} disabled={!selected || !state.categories.length} onChange={event => assignSelected(event.target.value)} className="min-h-10 min-w-0 flex-1 rounded-panel border border-line bg-bg px-2 text-xs"><option value="">Choose category</option>{state.categories.map(name => <option key={name} value={name}>{name}</option>)}</select>
        </label>
      </div>
      {selected && <details className="text-xs"><summary className="cursor-pointer text-muted">Preview active style instructions</summary><p className="mt-2 text-muted">{selected.systemInstruction}</p></details>}
      <button type="button" className="min-h-10 rounded-panel border border-line px-3 text-xs" onClick={() => setOpen(false)}>Close library</button>
    </section>}
  </div>;
}
