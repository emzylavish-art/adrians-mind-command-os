import { useEffect, useId, useMemo, useRef, useState } from "react";
import { CONVERSATIONAL_PERSONALITIES, PERSONALITY_CATEGORIES, searchPersonalities, type PersonalityCategory, type PersonalityId } from "@/lib/mind/personalities";

type ConversationStylePickerProps = {
  personalityId: PersonalityId;
  onChange: (id: PersonalityId) => void;
  disabled?: boolean;
  compact?: boolean;
};

export function ConversationStylePicker({ personalityId, onChange, disabled = false, compact = false }: ConversationStylePickerProps) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<PersonalityCategory | "all">("all");
  const searchRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selected = CONVERSATIONAL_PERSONALITIES.find((profile) => profile.id === personalityId) ?? CONVERSATIONAL_PERSONALITIES[0];
  const results = useMemo(() => searchPersonalities(query, category), [query, category]);

  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const choose = (id: PersonalityId) => {
    onChange(id);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const categoryLabel = (value: PersonalityCategory | "all") => value === "all"
    ? "All styles"
    : value === "personality" ? "Personality"
      : value === "intelligence" ? "Intelligence"
        : value === "cybersecurity" ? "Cybersecurity"
          : value === "development" ? "Development"
            : value === "business" ? "Business"
              : value === "creative" ? "Creative" : "Learning";

  return (
    <div className="min-w-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(true)}
        className={`inline-flex min-h-10 max-w-full items-center gap-2 rounded-panel border border-line bg-surface px-3 text-sm text-fg hover:bg-raised disabled:cursor-not-allowed disabled:opacity-50 ${compact ? "w-full justify-between" : ""}`}
      >
        <span className="truncate">{compact ? "Style" : "Conversation style"}: {selected.label}</span>
        <span aria-hidden="true" className="text-muted">⌄</span>
      </button>
      {open && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/55 p-3 sm:p-6"
          role="presentation"
          onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="flex max-h-[min(86vh,48rem)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-line bg-surface text-fg shadow-2xl"
          >
            <header className="flex items-start justify-between gap-3 border-b border-line p-4">
              <div className="min-w-0">
                <h2 id={titleId} className="text-lg font-semibold">Style Library</h2>
                <p className="mt-1 text-sm text-muted">Choose a conversation profile. Each style changes presentation, not permissions.</p>
              </div>
              <button type="button" onClick={() => { setOpen(false); triggerRef.current?.focus(); }} className="min-h-10 rounded-panel border border-line px-3 text-sm">Close</button>
            </header>
            <div className="space-y-3 border-b border-line p-4">
              <label className="block">
                <span className="sr-only">Search styles</span>
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search by name, description or category…"
                  className="min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm"
                />
              </label>
              <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Style categories">
                {(["all", ...PERSONALITY_CATEGORIES] as const).map((item) => (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={category === item}
                    onClick={() => setCategory(item)}
                    className={`min-h-9 shrink-0 rounded-full border px-3 text-xs ${category === item ? "border-accent bg-accent/15 text-fg" : "border-line text-muted"}`}
                  >{categoryLabel(item)}</button>
                ))}
              </div>
              <p className="text-xs text-muted" aria-live="polite">{results.length} matching styles · {selected.label} selected</p>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {results.length === 0 ? (
                <p className="rounded-panel border border-dashed border-line p-6 text-center text-sm text-muted">No styles match this search.</p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {results.map((profile) => (
                    <button
                      key={profile.id}
                      type="button"
                      aria-pressed={personalityId === profile.id}
                      onClick={() => choose(profile.id)}
                      className={`min-h-28 rounded-xl border p-3 text-left transition-colors hover:border-accent ${personalityId === profile.id ? "border-accent bg-accent/10" : "border-line bg-bg"}`}
                    >
                      <span className="flex items-start justify-between gap-2">
                        <span className="font-semibold">{profile.label}</span>
                        {personalityId === profile.id && <span className="text-xs text-accent">Selected</span>}
                      </span>
                      <span className="mt-1 block text-xs leading-relaxed text-muted">{profile.description}</span>
                      <span className="mt-2 block text-[10px] uppercase tracking-wide text-muted">{categoryLabel(profile.category)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
