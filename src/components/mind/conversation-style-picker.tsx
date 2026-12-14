import { useEffect, useMemo, useState } from "react";
import { BUILTIN_PERSONALITIES, PERSONALITY_CATEGORIES, searchPersonalities } from "@/lib/mind/personalities/library";
import { MAX_CUSTOM_PERSONALITY_CHARS, type PersonalityId } from "@/lib/mind/personalities";
import { useAccountPreferences } from "./account-preferences-context";

const STORAGE_KEY = "amcos.conversation-style-library.v1";
type CustomStyle = { id: string; name: string; description: string; category: string; personality: string; behavior: string; tone: string; depth: string; technical: string; keywords: string; icon: string; accent: string };
type LibraryState = { favorites: string[]; recent: string[]; categories: string[]; assignments: Record<string, string>; customStyles: CustomStyle[] };
const emptyState = (): LibraryState => ({ favorites: [], recent: [], categories: [], assignments: {}, customStyles: [] });
const tones = ["Formal","Casual","Direct","Assertive","Friendly","Humorous","Technical","Dark","Creative","Custom"];
const depths = ["Concise","Balanced","Detailed","Comprehensive"];
const technicalLevels = ["Beginner","Intermediate","Advanced","Expert"];
const icons = ["sparkles","shield","code","brain","pen","compass","terminal","book-open"];
const accents = ["blue","violet","amber","green","rose","cyan"];
function safeText(value: unknown, max: number) { return typeof value === "string" ? value.slice(0,max) : ""; }
function readState(storage: ReturnType<typeof useAccountPreferences>): LibraryState {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return emptyState();
    const value = JSON.parse(raw) as Partial<LibraryState>;
    const customStyles = Array.isArray(value.customStyles) ? value.customStyles.flatMap((item): CustomStyle[] => {
      if (!item || typeof item !== "object") return [];
      const row = item as Partial<CustomStyle>;
      if (typeof row.id !== "string" || !row.id.startsWith("custom:") || typeof row.name !== "string" || !row.name.trim() || typeof row.personality !== "string") return [];
      return [{
        id: row.id.slice(0,100), name: row.name.trim().slice(0,60), description: safeText(row.description,240),
        category: safeText(row.category,40), personality: safeText(row.personality,400), behavior: safeText(row.behavior,400),
        tone: tones.includes(String(row.tone)) ? String(row.tone) : "Direct", depth: depths.includes(String(row.depth)) ? String(row.depth) : "Balanced",
        technical: technicalLevels.includes(String(row.technical)) ? String(row.technical) : "Advanced", keywords: safeText(row.keywords,200),
        icon: icons.includes(String(row.icon)) ? String(row.icon) : "sparkles", accent: accents.includes(String(row.accent)) ? String(row.accent) : "blue",
      }];
    }).slice(0,200) : [];
    const ids = new Set([...BUILTIN_PERSONALITIES.map(item => item.id), ...customStyles.map(item => item.id)]);
    const categories = Array.isArray(value.categories) ? [...new Set(value.categories.filter((name): name is string => typeof name === "string" && /^[\p{L}\p{N}][\p{L}\p{N} &_-]{0,39}$/u.test(name.trim())))].slice(0,30) : [];
    return {
      favorites: Array.isArray(value.favorites) ? [...new Set(value.favorites.filter((id): id is string => typeof id === "string" && ids.has(id)))].slice(0,200) : [],
      recent: Array.isArray(value.recent) ? [...new Set(value.recent.filter((id): id is string => typeof id === "string" && ids.has(id)))].slice(0,12) : [],
      categories,
      assignments: value.assignments && typeof value.assignments === "object" && !Array.isArray(value.assignments)
        ? Object.fromEntries(Object.entries(value.assignments).filter(([id, name]) => ids.has(id) && typeof name === "string" && categories.includes(name)).slice(0,200))
        : {},
      customStyles,
    };
  } catch { return emptyState(); }
}
function customInstruction(style: CustomStyle) {
  return ["Personality: " + style.personality, "Behavior: " + style.behavior, "Tone: " + style.tone, "Response depth: " + style.depth, "Technical level: " + style.technical, style.keywords ? "Style keywords: " + style.keywords : ""].filter(Boolean).join(". ");
}
const emptyDraft = (): Omit<CustomStyle,"id"> => ({ name:"", description:"", category:"Custom", personality:"", behavior:"", tone:"Direct", depth:"Balanced", technical:"Advanced", keywords:"", icon:"sparkles", accent:"blue" });

export function ConversationStylePicker({ value, onChange, customPersonality, onCustomPersonalityChange, disabled = false }: {
  value: PersonalityId; onChange: (value: PersonalityId) => void; customPersonality: string;
  onCustomPersonalityChange: (value: string) => void; disabled?: boolean;
}) {
  const storage = useAccountPreferences();
  const [state, setState] = useState<LibraryState>(() => readState(storage));
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [newCategory, setNewCategory] = useState("");
  const [open, setOpen] = useState(false);
  const [editor, setEditor] = useState<Omit<CustomStyle,"id"> | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorError, setEditorError] = useState("");
  const [preview, setPreview] = useState<CustomStyle | null>(null);
  useEffect(() => { setState(readState(storage)); }, [storage]);
  useEffect(() => { try { storage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* Keep this session's controls usable. */ } }, [storage, state]);
  const selected = BUILTIN_PERSONALITIES.find(item => item.id === value);
  const selectedCustom = state.customStyles.find(item => value === "custom" && customInstruction(item) === customPersonality);
  const visible = useMemo(() => {
    if (category === "favorites") return searchPersonalities(query).filter(item => state.favorites.includes(item.id));
    if (category === "recent") return searchPersonalities(query).filter(item => state.recent.includes(item.id));
    if (category.startsWith("custom:")) return searchPersonalities(query).filter(item => state.assignments[item.id] === category.slice(7));
    return searchPersonalities(query, category);
  }, [query, category, state]);
  const customVisible = state.customStyles.filter(item => {
    if (category === "favorites" && !state.favorites.includes(item.id)) return false;
    if (category === "recent" && !state.recent.includes(item.id)) return false;
    if (category.startsWith("custom:") && item.category !== category.slice(7)) return false;
    if (PERSONALITY_CATEGORIES.some(row => row.id === category) && item.category !== category) return false;
    const needle = query.trim().toLowerCase();
    return !needle || [item.name,item.description,item.category,item.personality,item.behavior,item.keywords].join(" ").toLowerCase().includes(needle);
  });
  function choose(id: string) {
    onChange(id); setState(current => ({ ...current, recent: [id, ...current.recent.filter(item => item !== id)].slice(0,12) }));
    setOpen(false);
  }
  function activateCustom(item: CustomStyle) {
    onChange("custom"); onCustomPersonalityChange(customInstruction(item));
    setState(current => ({ ...current, recent: [item.id, ...current.recent.filter(id => id !== item.id)].slice(0,12) }));
    setOpen(false);
  }
  function toggleFavorite(id: string) {
    setState(current => ({ ...current, favorites: current.favorites.includes(id) ? current.favorites.filter(item => item !== id) : [...current.favorites,id].slice(-200) }));
  }
  function addCategory() {
    const name = newCategory.trim();
    if (!name || name.length > 40 || state.categories.some(item => item.toLowerCase() === name.toLowerCase())) return;
    setState(current => ({ ...current, categories: [...current.categories,name].slice(0,30) }));
    setNewCategory("");
  }
  function startCreate() { setEditingId(null); setEditor(emptyDraft()); setEditorError(""); }
  function startEdit(item: CustomStyle) { const {id,...draft}=item; setEditingId(id); setEditor({...draft}); setEditorError(""); }
  function saveCustom() {
    if (!editor || !editor.name.trim() || !editor.personality.trim() || !editor.behavior.trim()) { setEditorError("Name, personality instructions and behavior instructions are required."); return; }
    const id = editingId ?? ("custom:" + crypto.randomUUID());
    const item: CustomStyle = { ...editor, id, name:editor.name.trim(), description:editor.description.trim(), category:editor.category.trim() || "Custom" };
    if (customInstruction(item).length > MAX_CUSTOM_PERSONALITY_CHARS) { setEditorError("Combined instructions exceed the 800-character conversation style limit. Shorten the personality or behavior instructions."); return; }
    setState(current => ({ ...current, customStyles: editingId ? current.customStyles.map(row => row.id === editingId ? item : row) : [...current.customStyles,item].slice(-200) }));
    setEditor(null); setEditingId(null); setEditorError("");
  }
  function duplicateCustom(item: CustomStyle) { const {id,...draft}=item; setEditingId(null); setEditor({...draft,name:item.name + " copy"}); setEditorError(""); }
  function deleteCustom(item: CustomStyle) {
    setState(current => ({ ...current, customStyles:current.customStyles.filter(row=>row.id!==item.id), favorites:current.favorites.filter(id=>id!==item.id), recent:current.recent.filter(id=>id!==item.id), assignments:Object.fromEntries(Object.entries(current.assignments).filter(([id])=>id!==item.id)) }));
    setPreview(null);
  }
  const selectedLabel = selected?.label ?? selectedCustom?.name ?? (value === "custom" ? "Custom" : "Assistant");
  return <div className="min-w-0 space-y-2" data-testid="conversation-style-library">
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold text-muted">Conversation style</span>
      <button type="button" className="min-h-10 min-w-0 max-w-full rounded-panel border border-line bg-surface px-3 text-left text-sm" aria-expanded={open} aria-controls="conversation-style-library-panel" disabled={disabled} onClick={() => setOpen(value => !value)}>{selectedLabel}</button>
      {(selected || selectedCustom) && <span className="text-xs text-muted">{selected?.categoryLabel ?? selectedCustom?.category}</span>}
    </div>
    {open && <section id="conversation-style-library-panel" className="max-w-2xl space-y-3 rounded-panel border border-line bg-surface p-3 shadow-lg" aria-label="Searchable conversation style library">
      <label className="block text-xs font-semibold text-muted">Search 140 built-in and saved custom styles
        <input value={query} onChange={event => setQuery(event.target.value)} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm text-fg" placeholder="Search styles, behavior or category" />
      </label>
      <label className="block text-xs font-semibold text-muted">Browse category
        <select value={category} onChange={event => setCategory(event.target.value)} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm text-fg">
          <option value="all">All styles</option><option value="favorites">Favourites</option><option value="recent">Recently used</option>
          {PERSONALITY_CATEGORIES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          {state.categories.map(item => <option key={item} value={"custom:" + item}>My category: {item}</option>)}
        </select>
      </label>
      <div className="flex items-center justify-between gap-2 text-xs text-muted"><span>{visible.length + customVisible.length} styles found</span>{query && <button type="button" className="min-h-9 px-2 underline" onClick={() => setQuery("")}>Clear search</button>}</div>
      <button type="button" className="min-h-10 rounded-panel border border-line px-3 text-xs" onClick={() => choose("custom")}>Use Custom style instructions</button>
      <div className="max-h-64 space-y-1 overflow-y-auto" role="listbox" aria-label="Available conversation styles">
        {visible.map(item => <div key={item.id} className="flex items-center gap-1">
          <button type="button" role="option" aria-selected={value === item.id} className="min-h-11 min-w-0 flex-1 rounded-panel px-2 text-left text-sm hover:bg-surface-2 aria-selected:bg-surface-2" onClick={() => choose(item.id)}>
            <strong className="block">{item.label}</strong><span className="block text-xs text-muted">{item.description}</span>
          </button>
          <button type="button" className="grid size-10 shrink-0 place-items-center rounded-panel text-sm" aria-label={(state.favorites.includes(item.id) ? "Remove from favourites: " : "Add to favourites: ") + item.label} aria-pressed={state.favorites.includes(item.id)} onClick={() => toggleFavorite(item.id)}>{state.favorites.includes(item.id) ? "★" : "☆"}</button>
          {state.categories.length > 0 && <select aria-label={"Assign " + item.label + " to custom category"} className="max-w-28 min-h-10 rounded-panel border border-line bg-bg text-xs" value={state.assignments[item.id] ?? ""} onChange={event => setState(current => ({ ...current, assignments: { ...current.assignments, [item.id]: event.target.value } }))}><option value="">Category…</option>{state.categories.map(name => <option key={name} value={name}>{name}</option>)}</select>}
        </div>)}
        {customVisible.map(item => <div key={item.id} className="flex items-center gap-1 rounded-panel border border-line p-2">
          <div className="min-w-0 flex-1"><strong className="block text-sm">{item.name}</strong><span className="block text-xs text-muted">{item.description || item.category}</span></div>
          <button type="button" className="min-h-9 rounded-panel border border-line px-2 text-xs" onClick={() => setPreview(item)}>Preview</button>
          <button type="button" className="min-h-9 rounded-panel border border-line px-2 text-xs" onClick={() => activateCustom(item)}>Use</button>
          <button type="button" className="min-h-9 px-2 text-sm" aria-label={(state.favorites.includes(item.id) ? "Remove from favourites: " : "Add to favourites: ") + item.name} onClick={() => toggleFavorite(item.id)}>{state.favorites.includes(item.id) ? "★" : "☆"}</button>
        </div>)}
        {visible.length + customVisible.length === 0 && <p className="p-3 text-sm text-muted">No styles match this search and category.</p>}
      </div>
      <div className="grid gap-2 border-t border-line pt-3 sm:grid-cols-2">
        <form className="flex min-w-0 gap-1" onSubmit={event => { event.preventDefault(); addCategory(); }}>
          <input aria-label="New style category" value={newCategory} onChange={event => setNewCategory(event.target.value)} maxLength={40} placeholder="Create a category" className="min-h-10 min-w-0 flex-1 rounded-panel border border-line bg-bg px-2 text-xs" />
          <button type="submit" className="min-h-10 rounded-panel border border-line px-2 text-xs" disabled={!newCategory.trim()}>Add category</button>
        </form>
        <button type="button" className="min-h-10 rounded-panel border border-line px-3 text-xs" onClick={startCreate}>Create custom style</button>
      </div>
      {editor && <form className="space-y-2 rounded-panel border border-line p-3" onSubmit={event => { event.preventDefault(); saveCustom(); }}>
        <h3 className="text-sm font-semibold">{editingId ? "Edit custom style" : "Create custom style"}</h3>
        <label className="block text-xs">Name<input required maxLength={60} value={editor.name} onChange={event=>setEditor({...editor,name:event.target.value})} className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-2 text-sm"/></label>
        <label className="block text-xs">Description<input maxLength={240} value={editor.description} onChange={event=>setEditor({...editor,description:event.target.value})} className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-2 text-sm"/></label>
        <label className="block text-xs">Category<select value={editor.category} onChange={event=>setEditor({...editor,category:event.target.value})} className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-2 text-sm">{PERSONALITY_CATEGORIES.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}{state.categories.map(row=><option key={row} value={row}>{row}</option>)}</select></label>
        <label className="block text-xs">Personality instructions<textarea required rows={2} maxLength={400} value={editor.personality} onChange={event=>setEditor({...editor,personality:event.target.value})} className="mt-1 w-full rounded-panel border border-line bg-bg px-2 py-2 text-sm"/></label>
        <label className="block text-xs">Behavior instructions<textarea required rows={2} maxLength={400} value={editor.behavior} onChange={event=>setEditor({...editor,behavior:event.target.value})} className="mt-1 w-full rounded-panel border border-line bg-bg px-2 py-2 text-sm"/></label>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs">Tone<select value={editor.tone} onChange={event=>setEditor({...editor,tone:event.target.value})} className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-2">{tones.map(x=><option key={x}>{x}</option>)}</select></label>
          <label className="text-xs">Response depth<select value={editor.depth} onChange={event=>setEditor({...editor,depth:event.target.value})} className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-2">{depths.map(x=><option key={x}>{x}</option>)}</select></label>
          <label className="text-xs">Technical level<select value={editor.technical} onChange={event=>setEditor({...editor,technical:event.target.value})} className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-2">{technicalLevels.map(x=><option key={x}>{x}</option>)}</select></label>
          <label className="text-xs">Icon<select value={editor.icon} onChange={event=>setEditor({...editor,icon:event.target.value})} className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-2">{icons.map(x=><option key={x}>{x}</option>)}</select></label>
          <label className="text-xs">Accent colour<select value={editor.accent} onChange={event=>setEditor({...editor,accent:event.target.value})} className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-2">{accents.map(x=><option key={x}>{x}</option>)}</select></label>
        </div>
        <label className="block text-xs">Keywords<input maxLength={200} value={editor.keywords} onChange={event=>setEditor({...editor,keywords:event.target.value})} className="mt-1 min-h-10 w-full rounded-panel border border-line bg-bg px-2 text-sm"/></label>
        <p className="text-xs text-muted">{customInstruction({...editor,id:editingId??"custom:preview"}).length}/{MAX_CUSTOM_PERSONALITY_CHARS} instruction characters</p>
        {editorError && <p role="alert" className="text-xs text-danger">{editorError}</p>}
        <div className="flex flex-wrap gap-2"><button type="submit" className="min-h-10 rounded-panel bg-accent px-3 text-xs text-accent-ink">Save style</button><button type="button" className="min-h-10 rounded-panel border border-line px-3 text-xs" onClick={()=>{setEditor(null);setEditingId(null);setEditorError("");}}>Cancel</button></div>
      </form>}
      {preview && <section className="space-y-2 rounded-panel border border-line p-3"><h3 className="text-sm font-semibold">Preview: {preview.name}</h3><p className="text-xs text-muted">{preview.description}</p><p className="text-sm">{customInstruction(preview)}</p><div className="flex gap-2"><button type="button" className="min-h-10 rounded-panel bg-accent px-3 text-xs text-accent-ink" onClick={()=>activateCustom(preview)}>Use style</button><button type="button" className="min-h-10 rounded-panel border border-line px-3 text-xs" onClick={()=>startEdit(preview)}>Edit / rename</button><button type="button" className="min-h-10 rounded-panel border border-line px-3 text-xs" onClick={()=>duplicateCustom(preview)}>Duplicate</button><button type="button" className="min-h-10 rounded-panel border border-line px-3 text-xs" onClick={()=>deleteCustom(preview)}>Delete</button></div></section>}
      {selected && <details className="text-xs"><summary className="cursor-pointer text-muted">Preview active style instructions</summary><p className="mt-2 text-muted">{selected.systemInstruction}</p></details>}
      <button type="button" className="min-h-10 rounded-panel border border-line px-3 text-xs" onClick={() => setOpen(false)}>Close library</button>
    </section>}
  </div>;
}
