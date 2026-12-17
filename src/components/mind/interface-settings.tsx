import { useEffect, useState } from "react";
import { bindingConflict, chord, contrastRatio, defaultAppearance, defaultPrefs, fonts, fontValues, INTERFACE_KEY, KEY_ACTIONS, KEY_COMMANDS, isValidShortcutBinding, readInterface, resetKeyboardPreferences, DEFAULT_LANDING_PAGES, type Action, type Appearance, type InterfacePrefs, type KeyboardCommand } from "@/lib/mind/interface-preferences";
import { useAccountPreferences } from "./account-preferences-context";

export function useInterfaceSettings() {
  const storage = useAccountPreferences();
  const [prefs, setPrefs] = useState<InterfacePrefs>(defaultPrefs);
  const [saveError, setError] = useState("");
  useEffect(() => { setPrefs(readInterface(storage)); setError(""); }, [storage]);
  function save(next: InterfacePrefs) {
    try { storage.setItem(INTERFACE_KEY, JSON.stringify(next)); setPrefs(next); setError(""); return true; }
    catch { setError("Your browser could not save this preference."); return false; }
  }
  useEffect(() => {
    const root = document.documentElement.style;
    const appearance = prefs.appearance;
    const vars: Record<string, string> = { "--color-accent": appearance.accent, "--color-bg": appearance.background, "--color-fg": appearance.foreground,
      "--color-accent-ink": appearance.accent ? contrastRatio(appearance.accent, "#ffffff") > contrastRatio(appearance.accent, "#000000") ? "#ffffff" : "#000000" : "",
      "--font-sans": fontValues[appearance.font] || "", "--font-display": fontValues[appearance.font] || "" };
    for (const [key, value] of Object.entries(vars)) { if (value) root.setProperty(key, value); else root.removeProperty(key); }
    return () => { for (const key of Object.keys(vars)) root.removeProperty(key); };
  }, [prefs.appearance]);
  return { prefs, save, saveError };
}
type Settings = ReturnType<typeof useInterfaceSettings>;
const field = "min-h-11 rounded-panel border border-line bg-surface px-3";
export function DefaultLandingPageSettings(settings: Settings) {
  const { prefs, save } = settings;
  return <section className="settings-card rounded-panel p-4 space-y-2 text-sm">
    <h3 className="font-semibold">Startup and default interface</h3>
    <label className="settings-row">Default landing page
      <select className={field} value={prefs.defaultLandingPage} onChange={event => save({ ...prefs, defaultLandingPage: event.target.value as InterfacePrefs["defaultLandingPage"] })}>
        {DEFAULT_LANDING_PAGES.map(page => <option key={page.value} value={page.value}>{page.label}</option>)}
      </select>
    </label>
    <p className="text-xs text-muted">Used when Adrian’s Mind OS opens without a specific section or shared destination in the URL.</p>
  </section>;
}
export function SendKey({ prefs, save }: Settings) {
  const [review, setReview] = useState(false);
  const conflict = KEY_ACTIONS.find(([id]) => prefs.bindings[id] === "Mod+Enter");
  return <>
    <label className="settings-row"><span><strong>Send message</strong><small className="block text-muted">Shift + Enter always adds a new line.</small></span>
      <select aria-label="Send message key" className={field} value={prefs.sendKey} onChange={(event) => {
        const modified = event.target.value === "modified";
        setReview(modified && !!conflict);
        if (!modified || !conflict) save({ ...prefs, sendKey: modified ? "modified" : "enter" });
      }}><option value="enter">Enter</option><option value="modified">Ctrl / ⌘ + Enter</option></select>
    </label>
    {review && conflict && prefs.sendKey === "enter" && <div className="space-y-2">
      <p role="status">Ctrl / ⌘ + Enter currently runs {conflict[2]}. Move this shortcut to Send message?</p>
      <button type="button" className={field} onClick={() => {
        if (save({ ...prefs, sendKey: "modified", bindings: { ...prefs.bindings, [conflict[0]]: "" } })) setReview(false);
      }}>Move shortcut</button>{" "}
      <button type="button" className={field} onClick={() => setReview(false)}>Keep current shortcut</button>
    </div>}
  </>;
}

const appearancePresets: Record<string, Appearance> = {
  device: defaultAppearance,
  ocean: { accent: "#72d8ce", background: "#08181e", foreground: "#f0f9fa", font: "System" },
  paper: { accent: "#7c3b24", background: "#f7f2e9", foreground: "#27231c", font: "Serif" },
};

export function AppearanceSettings(settings: Settings & { light: boolean }) {
  const { prefs, save, light } = settings;
  const base = light ? { background: "#f5f7fb", foreground: "#0a0d14", accent: "#111827" } : { background: "#05070d", foreground: "#f4f6fb", accent: "#e8ecf5" };
  const [draft, setDraft] = useState<Appearance>(prefs.appearance);
  const [status, setStatus] = useState("");
  useEffect(() => { setDraft(prefs.appearance); }, [prefs.appearance]);
  function editAppearance(next: Appearance) {
    setDraft(next);
    setStatus("");
  }
  function applyAppearance(next: Appearance, message: string) {
    if (save({ ...prefs, appearance: next })) {
      setDraft(next);
      setStatus(message);
    } else {
      setStatus("");
    }
  }
  const fg = draft.foreground || base.foreground, bg = draft.background || base.background;
  const preset = Object.entries(appearancePresets).find(([, value]) =>
    value.accent === draft.accent && value.background === draft.background &&
    value.foreground === draft.foreground && value.font === draft.font
  )?.[0] ?? "custom";
  const contrast = contrastRatio(fg, bg);
  return <section className="settings-card rounded-panel p-4 text-sm space-y-3" aria-label="Theme colors and fonts">
    <h3>Theme colors and fonts</h3>
    <label className="settings-row">Theme preset<select className={field} value={preset} onChange={(e) => {
      editAppearance(appearancePresets[e.target.value]);
    }}><option value="device">Mind OS</option><option value="ocean">Midnight tide</option><option value="paper">Reading room</option>{preset === "custom" && <option value="custom" disabled>Custom</option>}</select></label>
    {(["accent", "background", "foreground"] as const).map((key) => <label className="settings-row capitalize" key={key}>{key}<span className="flex items-center gap-3"><code>{draft[key] || base[key]}</code><input type="color" value={draft[key] || base[key]} onChange={(e) => editAppearance({ ...draft, [key]: e.target.value })}/></span></label>)}
    <details><summary className="cursor-pointer py-3">Advanced</summary><label className="settings-row">Font<select aria-label="Font" className={field} value={draft.font} onChange={(e) => editAppearance({ ...draft, font: e.target.value })}>{fonts.map((font) => <option key={font}>{font}</option>)}</select></label></details>
    <div className="rounded-panel border border-line p-4" style={{color: fg, background: bg, fontFamily: fontValues[draft.font]}}><strong>Conversation preview</strong><p>Text contrast {contrast.toFixed(1)} to 1</p></div>
    <button type="button" className={field} disabled={contrast < 4.5} onClick={() => applyAppearance(draft, "Appearance saved.")}>Apply appearance</button>{" "}
    <button type="button" className={field} onClick={() => applyAppearance(defaultAppearance, "Default colors and font restored.")}>Restore default colors</button>
    <p role="status">{contrast < 4.5 ? "Increase text contrast to at least 4.5 to 1." : status}</p>
  </section>;
}
export function KeyboardSettings(settings: Settings) {
  const { prefs, save } = settings;
  const [query, setQuery] = useState(""), [group, setGroup] = useState("All"), [recording, setRecording] = useState<Action | null>(null), [status, setStatus] = useState(""), [transferText, setTransferText] = useState("");
  const categories = ["All", ...Array.from(new Set(KEY_COMMANDS.map(command => command.category)))];
  const matches = (command: typeof KEY_COMMANDS[number]) => [command.title, command.description, prefs.bindings[command.id] || "", command.windowsDefault, command.macDefault, command.context, command.permission].join(" ").toLowerCase().includes(query.toLowerCase());
  const rows: KeyboardCommand[] = KEY_COMMANDS.filter(command => command.customizable && (group === "All" || group === command.category) && matches(command));
  const fixed = KEY_COMMANDS.filter(command => !command.customizable && (group === "All" || group === command.category) && matches(command));
  const exportBindings = () => setTransferText(JSON.stringify({ version: 1, sendKey: prefs.sendKey, bindings: prefs.bindings }, null, 2));
  const importBindings = () => {
    try {
      const parsed = JSON.parse(transferText);
      if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || !parsed.bindings || typeof parsed.bindings !== "object" || Array.isArray(parsed.bindings)) throw new Error("The file must be a version 1 shortcut export with a bindings object.");
      const nextBindings: Partial<Record<Action, string>> = {};
      for (const [id] of KEY_ACTIONS) nextBindings[id] = "";
      const nextSendKey = parsed.sendKey === "modified" ? "modified" : "enter";
      const nextPrefs: InterfacePrefs = { ...prefs, sendKey: nextSendKey, bindings: nextBindings };
      for (const command of KEY_COMMANDS.filter(item => item.customizable)) {
        const raw = parsed.bindings[command.id];
        const value = typeof raw === "string" ? raw : (defaultPrefs.bindings[command.id] || "");
        if (value === "") { nextBindings[command.id] = ""; continue; }
        if (!isValidShortcutBinding(value)) { setStatus(command.title + ": invalid shortcut syntax."); return; }
        const error = bindingConflict(command.id, value, nextPrefs);
        if (error) { setStatus(command.title + ": " + error); return; }
        nextBindings[command.id] = value;
      }
      if (save(nextPrefs)) setStatus("Keyboard bindings imported.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Invalid shortcut export.");
    }
  };
  return <section className="settings-card rounded-panel p-4 space-y-3 text-sm">
    <div className="flex items-center justify-between gap-3 flex-wrap"><div><h3>Keyboard shortcuts</h3><p className="text-muted">Search, record, disable, reset, and transfer your account-level bindings.</p></div><button type="button" className={field} onClick={() => { if (save(resetKeyboardPreferences(prefs))) { setRecording(null); setStatus("Keyboard shortcuts reset to defaults. Appearance and startup preferences were kept."); } }}>Reset all defaults</button></div>
    <input type="search" className={field + " w-full"} aria-label="Search shortcuts by name or key combination" placeholder="Search command or key combination" value={query} onChange={(e) => setQuery(e.target.value)}/>
    <div className="flex flex-wrap gap-2" aria-label="Shortcut filters">{categories.map((item) => <button type="button" key={item} aria-pressed={item === group} className={field} onClick={() => {setGroup(item);setRecording(null);}}>{item}</button>)}</div>
    {(group === "All" || group === "Composer") && ("send message".includes(query.toLowerCase()) || query === "") && <SendKey {...settings}/>}
    {rows.map((command) => {
      const id = command.id as Action;
      const current = prefs.bindings[id] || "";
      return <div className="settings-row flex-wrap" key={id}>
        <span className="min-w-0 flex-1"><strong>{command.title}</strong><small className="block text-muted">{command.description}</small><small className="block text-muted">Windows/Linux: {command.windowsDefault} · macOS: {command.macDefault}</small><small className="block text-muted">Context: {command.context} · Permission: {command.permission}{command.alternativeWindows ? " · Alternative: " + command.alternativeWindows + " / " + command.alternativeMac : ""}</small></span>
        <div className="flex gap-2 flex-wrap">
          <button className={field} data-shortcut-capture={recording === id ? "true" : undefined} aria-label={"Edit shortcut for " + command.title} type="button" onClick={() => {setRecording(id);setStatus("Press a shortcut with Ctrl, Command or Alt. Escape cancels.");}} onBlur={() => setRecording(null)} onKeyDown={(e) => {
            if (recording !== id) return;
            if (e.key === "Tab") {setRecording(null);return;}
            e.preventDefault();e.stopPropagation();
            if (e.key === "Escape") {setRecording(null);setStatus("");return;}
            const value = chord(e.nativeEvent); if (!value) {setStatus("Use Ctrl, Command or Alt with a supported key.");return;}
            const error = bindingConflict(id,value,prefs); if (error) {setStatus(error);return;}
            if (save({ ...prefs, bindings: { ...prefs.bindings, [id]: value } })) {setRecording(null);setStatus(command.title + " shortcut saved.");}
          }}>{recording === id ? "Press keys…" : (current || "Disabled").replace("Mod", "Ctrl / ⌘")}</button>
          <button type="button" aria-label={"Reset shortcut for " + command.title} className={field} onClick={() => { if (save({ ...prefs, bindings: { ...prefs.bindings, [id]: defaultPrefs.bindings[id] || "" } })) setStatus(command.title + " reset."); }}>Reset</button>
          {current && <button type="button" aria-label={"Disable shortcut for " + command.title} className={field} onClick={() => { if (save({ ...prefs, bindings: { ...prefs.bindings, [id]: "" } })) setStatus(command.title + " disabled."); }}>Disable</button>}
        </div>
      </div>;
    })}
    {fixed.map((command) => <div key={command.id} className="settings-row flex-wrap"><span className="min-w-0 flex-1"><strong>{command.title}</strong><small className="block text-muted">{command.description}</small><small className="block text-muted">Context: {command.context} · Permission: {command.permission}</small></span><kbd>{command.windowsDefault} · {command.macDefault}</kbd></div>)}
    {rows.length + fixed.length === 0 && <p>No matching shortcuts.</p>}
    <div className="border-t border-line pt-3 space-y-2">
      <div className="flex flex-wrap gap-2"><button type="button" className={field} onClick={exportBindings}>Export bindings</button><button type="button" className={field} onClick={() => { if (!navigator.clipboard) { setStatus("Select and copy the export text below."); return; } void navigator.clipboard.writeText(transferText).then(() => setStatus("Export copied.")).catch(() => setStatus("Select and copy the export text below.")); }}>Copy export</button><button type="button" className={field} onClick={importBindings}>Import bindings</button></div>
      <textarea className={field + " w-full min-h-28 font-mono"} aria-label="Shortcut bindings import and export" placeholder="Export your bindings here, or paste a version 1 JSON export to import." value={transferText} onChange={event => setTransferText(event.target.value)}/>
    </div>
    <p role="status">{status}</p>
  </section>;
}

export { ModeInstructionsSettings } from "./mode-instructions-settings";
