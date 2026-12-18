import { useState } from "react";
import type { Chat, SavedConversationStyle } from "@/lib/mind/types";
import { CUSTOM_STYLE_ACCENTS, CUSTOM_STYLE_ICONS, type CustomStyleDraft } from "@/lib/mind/personalities/custom-style";
import { CONVERSATIONAL_PERSONALITIES, parseCustomStyle, updateCustomStyle, type PersonalityId } from "@/lib/mind/personalities";
import { exportSavedStyles } from "@/lib/mind/personalities/style-library";

export function ConversationStyleSettings(props: {
  active: Chat | null; busy: boolean; personalityId: PersonalityId; onPersonalityChange: (id: PersonalityId) => void;
  customPersonality: string; onCustomPersonalityChange: (value: string) => void;
  styleLibrary: SavedConversationStyle[]; onSaveCustomStyle: (draft: CustomStyleDraft) => void;
  onApplySavedStyle: (id: string) => void; onDuplicateSavedStyle: (id: string) => void;
  onDeleteSavedStyle: (id: string) => void; onToggleSavedStyleFavorite: (id: string) => void;
  onUpdateSavedStyle: (id: string, draft: CustomStyleDraft) => void;
  onImportSavedStyles: (payload: unknown) => void;
}) {
  const { active, busy, personalityId, onPersonalityChange, customPersonality, onCustomPersonalityChange,
    styleLibrary, onSaveCustomStyle, onApplySavedStyle, onDuplicateSavedStyle, onDeleteSavedStyle,
    onToggleSavedStyleFavorite, onUpdateSavedStyle, onImportSavedStyles } = props;
  const [styleSearch, setStyleSearch] = useState("");
  const [stylePreviewId, setStylePreviewId] = useState<string | null>(null);
  const [importError, setImportError] = useState("");
  const matchingBuiltinStyles = CONVERSATIONAL_PERSONALITIES.filter(profile => profile.id !== "custom" && [profile.label, profile.description, profile.category, ...(profile.keywords ?? [])].join(" ").toLowerCase().includes(styleSearch.trim().toLowerCase())).slice(0, 12);
  const customStyleDraft = parseCustomStyle(customPersonality);
  const matchingSavedStyles = styleLibrary.filter(style => [style.name, style.description, style.category, style.keywords, style.tone].join(" ").toLowerCase().includes(styleSearch.trim().toLowerCase())).sort((a,b) => Number(b.favorite) - Number(a.favorite) || (b.lastUsedAt ?? "").localeCompare(a.lastUsedAt ?? "") || a.name.localeCompare(b.name));
  const selectedBuiltinStyle = CONVERSATIONAL_PERSONALITIES.find(profile => profile.id === personalityId);
  return <>
    <div className="mt-2 grid max-w-xl gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
      <div className="min-w-0">
        <label htmlFor="thread-style-search" className="text-xs font-semibold text-muted">Search the style library · 140 built-in styles</label>
        <input id="thread-style-search" type="search" value={styleSearch} onChange={event => setStyleSearch(event.target.value)} placeholder="Search styles, categories and keywords…" className="mt-1 min-h-10 w-full rounded-panel border border-line bg-surface px-3 text-sm" disabled={!active || busy} />
      </div>
      <div className="min-w-0">
        <label htmlFor="thread-personality" className="text-xs font-semibold text-muted">Conversation style</label>
        <select id="thread-personality" value={personalityId} onChange={event => onPersonalityChange(event.target.value as PersonalityId)} className="mt-1 min-h-10 w-full rounded-panel border border-line bg-surface px-3 text-sm" disabled={!active || busy}>
          {(["personality", "intelligence", "cybersecurity", "development", "business", "creative", "learning", "custom"] as const).map(category => {
            const matches = CONVERSATIONAL_PERSONALITIES.filter(profile => profile.category === category && (profile.id === personalityId || [profile.label, profile.description, profile.category, ...(profile.keywords ?? [])].join(" ").toLowerCase().includes(styleSearch.trim().toLowerCase())));
            return matches.length ? <optgroup key={category} label={category[0].toUpperCase() + category.slice(1)}>{matches.map(profile => <option key={profile.id} value={profile.id}>{profile.label}</option>)}</optgroup> : null;
          })}
        </select>
      </div>
    </div>
    <p className="max-w-xl text-xs text-muted">{selectedBuiltinStyle?.description ?? "Choose a conversation style."} {styleSearch.trim() ? `${CONVERSATIONAL_PERSONALITIES.filter(profile => [profile.label, profile.description, profile.category, ...(profile.keywords ?? [])].join(" ").toLowerCase().includes(styleSearch.trim().toLowerCase())).length} matching built-in styles.` : "The selected style is saved with this conversation and applied to Direct and voice instruction composition."}</p>
    {personalityId !== "custom" && <div className="mt-2"><button type="button" className="min-h-9 rounded-panel border border-line px-3 text-xs" onClick={() => setStylePreviewId(stylePreviewId === personalityId ? null : personalityId)}>{stylePreviewId === personalityId ? "Hide style preview" : "Preview selected style"}</button>{stylePreviewId === personalityId && <pre className="mt-2 max-h-40 max-w-xl overflow-auto whitespace-pre-wrap break-words rounded-panel border border-line p-3 text-xs">{selectedBuiltinStyle?.systemInstruction ?? "No additional preview is available."}</pre>}</div>}
    <section className="mt-3 max-w-2xl rounded-panel border border-line p-3" data-testid="builtin-style-preview-list">
      <h4 className="text-sm font-semibold">Browse built-in styles</h4>
      <p className="text-xs text-muted">Preview the actual instruction profile before applying it to this conversation.</p>
      <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto">{matchingBuiltinStyles.map(profile => <li key={profile.id} className="flex flex-wrap items-center gap-2 rounded-panel border border-line p-2">
        <div className="min-w-0 flex-1"><strong className="block text-sm">{profile.label}</strong><span className="block text-xs text-muted">{profile.description}</span></div>
        <button type="button" className="min-h-9 rounded-panel border border-line px-2 text-xs" onClick={() => setStylePreviewId(stylePreviewId === profile.id ? null : profile.id)}>{stylePreviewId === profile.id ? "Hide preview" : "Preview"}</button>
        <button type="button" disabled={!active || busy} className="min-h-9 rounded-panel border border-line px-2 text-xs" onClick={() => onPersonalityChange(profile.id)}>Use style</button>
        {stylePreviewId === profile.id && <pre className="basis-full max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-panel bg-bg p-2 text-xs">{profile.systemInstruction}</pre>}
      </li>)}</ul>
      {matchingBuiltinStyles.length === 0 && <p className="text-xs text-muted">No built-in styles match this search.</p>}
    </section>
    {active && personalityId === "custom" && customPersonality.length > 430 && !customPersonality.startsWith("[[ADRIAN_CUSTOM_STYLE_V1]]\n") && <div className="mt-3 max-w-2xl space-y-2 rounded-panel border border-line p-3" data-testid="legacy-custom-style">
      <h4 className="text-sm font-semibold">Existing custom instructions</h4>
      <p className="text-xs text-muted">This conversation has a legacy custom prompt longer than 430 characters. It is preserved as-is. Shorten it below 430 characters to unlock the structured Custom Style Builder; nothing is truncated automatically.</p>
      <label htmlFor="thread-custom-personality" className="text-xs font-semibold text-muted">Persona instructions</label>
      <textarea id="thread-custom-personality" value={customPersonality} onChange={event => onCustomPersonalityChange(event.target.value.slice(0, 800))} maxLength={800} rows={5} disabled={busy} className="w-full rounded-panel border border-line bg-bg px-3 py-2 text-sm text-fg" />
      <p className="text-right text-[11px] tabular-nums text-muted">{customPersonality.length}/800</p>
    </div>}
    {active && personalityId === "custom" && (customPersonality.length <= 430 || customPersonality.startsWith("[[ADRIAN_CUSTOM_STYLE_V1]]\n")) && <div className="mt-3 max-w-2xl space-y-3 rounded-panel border border-line p-3" data-testid="custom-style-builder">
      <div><h4 className="text-sm font-semibold">Custom Style Builder</h4><p className="mt-1 text-xs text-muted">Create a named style for this conversation. Changes are saved with this conversation as you edit; they do not create a reusable account-wide library entry yet.</p></div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-xs font-semibold text-muted">Style name<input value={customStyleDraft.name} maxLength={48} onChange={event => onCustomPersonalityChange(updateCustomStyle(customPersonality, "name", event.target.value))} className="min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" disabled={busy} /></label>
        <label className="grid gap-1 text-xs font-semibold text-muted">Description<input value={customStyleDraft.description} maxLength={72} onChange={event => onCustomPersonalityChange(updateCustomStyle(customPersonality, "description", event.target.value))} placeholder="What this style is best at" className="min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" disabled={busy} /></label>
        <label className="grid gap-1 text-xs font-semibold text-muted">Category (you can create one)<input value={customStyleDraft.category} maxLength={24} onChange={event => onCustomPersonalityChange(updateCustomStyle(customPersonality, "category", event.target.value))} placeholder="personal, research, security…" className="min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" disabled={busy} /></label>
        <label className="grid gap-1 text-xs font-semibold text-muted">Tone<select value={customStyleDraft.tone} onChange={event => onCustomPersonalityChange(updateCustomStyle(customPersonality, "tone", event.target.value))} className="min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" disabled={busy}>
          {["formal", "casual", "direct", "assertive", "friendly", "humorous", "technical", "dark", "creative", "custom"].map(value => <option key={value} value={value}>{value[0]!.toUpperCase() + value.slice(1)}</option>)}
        </select></label>
        <label className="grid gap-1 text-xs font-semibold text-muted">Response depth<select value={customStyleDraft.responseDepth} onChange={event => onCustomPersonalityChange(updateCustomStyle(customPersonality, "responseDepth", event.target.value))} className="min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" disabled={busy}>
          {["concise", "balanced", "detailed", "comprehensive"].map(value => <option key={value} value={value}>{value[0]!.toUpperCase() + value.slice(1)}</option>)}
        </select></label>
        <label className="grid gap-1 text-xs font-semibold text-muted">Technical level<select value={customStyleDraft.technicalLevel} onChange={event => onCustomPersonalityChange(updateCustomStyle(customPersonality, "technicalLevel", event.target.value))} className="min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" disabled={busy}>
          {["beginner", "intermediate", "advanced", "expert"].map(value => <option key={value} value={value}>{value[0]!.toUpperCase() + value.slice(1)}</option>)}
        </select></label>
        <label className="grid gap-1 text-xs font-semibold text-muted">Icon<select value={customStyleDraft.icon ?? "sparkles"} onChange={event => onCustomPersonalityChange(updateCustomStyle(customPersonality, "icon", event.target.value))} className="min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" disabled={busy}>{CUSTOM_STYLE_ICONS.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <label className="grid gap-1 text-xs font-semibold text-muted">Accent colour<select value={customStyleDraft.accent ?? "blue"} onChange={event => onCustomPersonalityChange(updateCustomStyle(customPersonality, "accent", event.target.value))} className="min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" disabled={busy}>{CUSTOM_STYLE_ACCENTS.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      </div>
      <label className="grid gap-1 text-xs font-semibold text-muted">Search keywords<input value={customStyleDraft.keywords} maxLength={72} onChange={event => onCustomPersonalityChange(updateCustomStyle(customPersonality, "keywords", event.target.value))} placeholder="strategy, security, writing…" className="min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm font-normal text-fg" disabled={busy} /></label>
      <label className="grid gap-1 text-xs font-semibold text-muted">Personality and behaviour instructions<textarea value={customStyleDraft.instructions} onChange={event => onCustomPersonalityChange(updateCustomStyle(customPersonality, "instructions", event.target.value))} maxLength={430} rows={4} disabled={busy} placeholder="Define how this assistant should think, communicate and approach tasks. Do not put secrets here." className="w-full rounded-panel border border-line bg-bg px-3 py-2 text-sm font-normal text-fg" /></label>
      <details className="rounded-panel border border-line p-2"><summary className="cursor-pointer text-xs font-semibold">Preview custom style instructions</summary><pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs">{customPersonality || "Your custom style instructions will appear here."}</pre></details>
      <div className="flex flex-wrap items-center gap-2"><button type="button" disabled={busy || !customStyleDraft.name.trim()} className="min-h-10 rounded-panel border border-line px-3 text-sm" onClick={() => onSaveCustomStyle(customStyleDraft)}>Save to reusable style library</button>{active.activeStyleId && <button type="button" disabled={busy} className="min-h-10 rounded-panel border border-line px-3 text-sm" onClick={() => onUpdateSavedStyle(active.activeStyleId!, customStyleDraft)}>Update saved library entry</button>}</div>
      <p className="text-xs text-muted">This style changes communication and task approach only. It cannot grant tools, permissions, approvals or access. Maximum saved profile size: 800 characters.</p>
    </div>}
    <section className="mt-3 max-w-2xl space-y-2 rounded-panel border border-line p-3" data-testid="reusable-style-library">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h4 className="text-sm font-semibold">My reusable styles</h4><p className="text-xs text-muted">Saved to this account. Each conversation keeps its own style snapshot when a library entry changes or is deleted.</p></div><span className="text-xs text-muted">{styleLibrary.length} saved</span></div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={!styleLibrary.length} className="min-h-9 rounded-panel border border-line px-3 text-xs" onClick={() => { const body = exportSavedStyles(styleLibrary); const url = URL.createObjectURL(new Blob([body], { type: "application/json" })); const link = document.createElement("a"); link.href = url; link.download = "adrians-mind-conversation-styles.json"; link.click(); URL.revokeObjectURL(url); }}>Export styles</button>
        <label className="inline-flex min-h-9 cursor-pointer items-center rounded-panel border border-line px-3 text-xs">Import styles<input type="file" accept="application/json,.json" className="sr-only" disabled={busy} onChange={async event => { const input = event.currentTarget; const file = input.files?.[0]; if (!file) return; setImportError(""); if (file.size > 500_000) setImportError("The selected file is larger than 500 KB."); else { try { onImportSavedStyles(await file.text()); } catch { setImportError("The selected file could not be read."); } } input.value = ""; }} /></label>
      </div>
      {importError && <p role="alert" className="text-xs text-danger">{importError}</p>}
      {matchingSavedStyles.length ? <ul className="space-y-2">{matchingSavedStyles.map(style => <li key={style.id} className="rounded-panel border border-line p-3">
        <div className="flex flex-wrap items-center gap-2"><strong>{style.icon ? "✦ " : ""}{style.name}</strong><span className="text-xs text-muted">{style.category} · v{style.version} · {style.accent ?? "blue"}</span>{style.favorite ? <span className="text-xs text-muted">★ Favorite</span> : null}</div>
        <p className="mt-1 text-xs text-muted">{style.description || style.keywords || "No description."}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className="min-h-9 rounded-panel border border-line px-2 text-xs" onClick={() => setStylePreviewId(stylePreviewId === style.id ? null : style.id)}>{stylePreviewId === style.id ? "Hide preview" : "Preview"}</button>
          <button type="button" disabled={!active || busy} className="min-h-9 rounded-panel border border-line px-2 text-xs" onClick={() => onApplySavedStyle(style.id)}>Use in this conversation</button>
          <button type="button" className="min-h-9 rounded-panel border border-line px-2 text-xs" onClick={() => onToggleSavedStyleFavorite(style.id)}>{style.favorite ? "Unfavorite" : "Favorite"}</button>
          <button type="button" className="min-h-9 rounded-panel border border-line px-2 text-xs" onClick={() => onDuplicateSavedStyle(style.id)}>Duplicate</button>
          <button type="button" className="min-h-9 rounded-panel border border-line px-2 text-xs" onClick={() => onDeleteSavedStyle(style.id)}>Delete</button>
        </div>
        {stylePreviewId === style.id ? <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-panel bg-bg p-2 text-xs">{["Tone: " + style.tone, "Response depth: " + style.responseDepth, "Technical level: " + style.technicalLevel, "Keywords: " + style.keywords, "", style.instructions].join("\n")}</pre> : null}
      </li>)}</ul> : <p className="text-sm text-muted">{styleLibrary.length ? "No saved styles match this search." : "No reusable styles saved yet. Choose Custom and save a style to build your library."}</p>}
    </section>
  </>;
}
