import type { PreferenceStorage } from "./account-preferences.ts";

export const INTERFACE_KEY = "mind.interface.v2";

export type KeyboardCommand = {
  id: string;
  category: string;
  title: string;
  description: string;
  windowsDefault: string;
  macDefault: string;
  alternativeWindows?: string;
  alternativeMac?: string;
  context: "Global" | "Chat" | "Composer" | "Conversation" | "Voice" | "Appearance" | "Scheduling";
  permission: "None" | "Owner";
  customizable: boolean;
};

/** Central command registry. New modules register here instead of adding private key listeners. */
export const KEY_COMMANDS = [
  { id: "commandPalette", category: "Navigation", title: "Open command palette", description: "Search workspace actions and destinations.", windowsDefault: "Ctrl+K", macDefault: "⌘K", alternativeWindows: "Alt+Shift+K", alternativeMac: "⌥⇧K", context: "Global", permission: "None", customizable: true },
  { id: "newChat", category: "Chat", title: "New chat", description: "Open a fresh conversation without changing the active provider.", windowsDefault: "Ctrl+Shift+O", macDefault: "⌘⇧O", context: "Global", permission: "None", customizable: true },
  { id: "branch", category: "Chat", title: "Branch chat", description: "Create a copy from the latest message in a completed conversation.", windowsDefault: "Alt+Shift+J", macDefault: "⌥⇧J", context: "Chat", permission: "None", customizable: true },
  { id: "send", category: "Composer", title: "Send message", description: "Submit the focused chat composer. Enter behavior is also configured separately.", windowsDefault: "Ctrl+Enter (optional)", macDefault: "⌘Enter (optional)", context: "Composer", permission: "None", customizable: true },
  { id: "background", category: "Composer", title: "Send in background", description: "Send the current draft to the selected thread.", windowsDefault: "Ctrl+Enter", macDefault: "⌘Enter", context: "Composer", permission: "None", customizable: true },
  { id: "queue", category: "Composer", title: "Queue prompt", description: "Hold the current draft for its conversation.", windowsDefault: "Alt+Shift+Q", macDefault: "⌥⇧Q", context: "Composer", permission: "None", customizable: true },
  { id: "focusComposer", category: "Composer", title: "Focus message composer", description: "Move keyboard focus to the current conversation's message field.", windowsDefault: "Alt+Shift+M", macDefault: "⌥⇧M", context: "Global", permission: "None", customizable: true },
  { id: "modelPicker", category: "Chat", title: "Open model picker", description: "Open Controls and expand the active model selector.", windowsDefault: "Alt+Shift+P", macDefault: "⌥⇧P", context: "Chat", permission: "None", customizable: true },
  { id: "searchChats", category: "Navigation", title: "Search chats", description: "Open the command palette search to find conversations and workspace items.", windowsDefault: "Alt+Shift+F", macDefault: "⌥⇧F", context: "Global", permission: "None", customizable: true },
  { id: "settings", category: "Navigation", title: "Open Settings", description: "Open workspace settings.", windowsDefault: "Alt+Shift+I", macDefault: "⌥⇧I", context: "Global", permission: "None", customizable: true },
  { id: "toggleSidebar", category: "Navigation", title: "Toggle sidebar", description: "Collapse or expand the workspace navigation rail.", windowsDefault: "Alt+Shift+B", macDefault: "⌥⇧B", context: "Global", permission: "None", customizable: true },
  { id: "navigateBack", category: "Navigation", title: "Navigate back", description: "Return to the previous Adrian workspace surface (does not leave the app).", windowsDefault: "Alt+Shift+ArrowLeft", macDefault: "⌥⇧←", context: "Global", permission: "None", customizable: true },
  { id: "navigateForward", category: "Navigation", title: "Navigate forward", description: "Move forward through Adrian workspace surfaces.", windowsDefault: "Alt+Shift+ArrowRight", macDefault: "⌥⇧→", context: "Global", permission: "None", customizable: true },
  { id: "scheduleCentre", category: "Scheduling", title: "Open Schedule Centre", description: "Open scheduled jobs and approved reminder suggestions.", windowsDefault: "Alt+Shift+S", macDefault: "⌥⇧S", context: "Global", permission: "None", customizable: true },
  { id: "retryGeneration", category: "Chat", title: "Retry last response", description: "Retry the active conversation's last eligible response.", windowsDefault: "Alt+Shift+R", macDefault: "⌥⇧R", context: "Chat", permission: "None", customizable: true },
  { id: "stopGeneration", category: "Chat", title: "Stop response generation", description: "Stop the active response. Escape remains the built-in shortcut.", windowsDefault: "Alt+Shift+X / Escape", macDefault: "⌥⇧X / Esc", context: "Chat", permission: "None", customizable: true },
  { id: "fontIncrease", category: "Appearance", title: "Increase text size", description: "Increase the workspace accessibility text scale.", windowsDefault: "Alt+Shift+Plus", macDefault: "⌥⇧+", context: "Global", permission: "None", customizable: true },
  { id: "fontDecrease", category: "Appearance", title: "Decrease text size", description: "Decrease the workspace accessibility text scale.", windowsDefault: "Alt+Shift+Minus", macDefault: "⌥⇧-", context: "Global", permission: "None", customizable: true },
  { id: "fontReset", category: "Appearance", title: "Reset text size", description: "Restore the default workspace text scale.", windowsDefault: "Alt+Shift+0", macDefault: "⌥⇧0", context: "Global", permission: "None", customizable: true },
  { id: "pets", category: "Companions", title: "Choose a Chat Bit", description: "Open companion settings.", windowsDefault: "Not assigned", macDefault: "Not assigned", context: "Global", permission: "None", customizable: true },
  { id: "documents", category: "Documents", title: "Open Library", description: "Browse your files.", windowsDefault: "Alt+Shift+D", macDefault: "⌥⇧D", context: "Global", permission: "None", customizable: true },
  { id: "build", category: "Build", title: "Open Build", description: "Open the building workspace.", windowsDefault: "Alt+Shift+G", macDefault: "⌥⇧G", context: "Global", permission: "None", customizable: true },
  { id: "voiceToggle", category: "Voice", title: "Toggle voice capture", description: "Start or stop the voice capture flow; ignored while editing text.", windowsDefault: "Ctrl+Shift+V", macDefault: "⌘⇧V", context: "Voice", permission: "None", customizable: false },
  { id: "shortcutHelp", category: "Navigation", title: "Open keyboard shortcut help", description: "Show the shortcut reference sheet.", windowsDefault: "Ctrl+/", macDefault: "⌘/", alternativeWindows: "?", alternativeMac: "?", context: "Global", permission: "None", customizable: false },
  { id: "stopResponseEscape", category: "Chat", title: "Stop response (built-in)", description: "Stop an active response before dismissing other overlays.", windowsDefault: "Escape", macDefault: "Esc", context: "Chat", permission: "None", customizable: false },
  { id: "sendMessage", category: "Composer", title: "Send message (built-in)", description: "Enter sends by default; Shift+Enter always inserts a newline. Ctrl/⌘+Enter is configurable.", windowsDefault: "Enter", macDefault: "Return", context: "Composer", permission: "None", customizable: false },
  { id: "newLine", category: "Composer", title: "Insert a new line", description: "Keep editing the current draft.", windowsDefault: "Shift+Enter", macDefault: "⇧Return", context: "Composer", permission: "None", customizable: false },
  { id: "scrollUp", category: "Conversation", title: "Scroll conversation up", description: "Scroll the focused conversation viewport upward.", windowsDefault: "Arrow Up", macDefault: "↑", context: "Conversation", permission: "None", customizable: false },
  { id: "scrollDown", category: "Conversation", title: "Scroll conversation down", description: "Scroll the focused conversation viewport downward.", windowsDefault: "Arrow Down", macDefault: "↓", context: "Conversation", permission: "None", customizable: false },
  { id: "scrollLeft", category: "Conversation", title: "Scroll conversation left", description: "Scroll horizontally when the conversation has horizontal overflow.", windowsDefault: "Arrow Left", macDefault: "←", context: "Conversation", permission: "None", customizable: false },
  { id: "scrollRight", category: "Conversation", title: "Scroll conversation right", description: "Scroll horizontally when the conversation has horizontal overflow.", windowsDefault: "Arrow Right", macDefault: "→", context: "Conversation", permission: "None", customizable: false },
  { id: "jumpLatest", category: "Conversation", title: "Jump to latest message", description: "Move the conversation viewport to the latest message.", windowsDefault: "Ctrl+End", macDefault: "⌘+End", context: "Conversation", permission: "None", customizable: false },
  { id: "pageScroll", category: "Conversation", title: "Page through conversation", description: "Page Up/Down scrolls by most of the viewport; Home/End moves to top/bottom.", windowsDefault: "Page Up / Page Down / Home / End", macDefault: "Page Up / Page Down / Home / End", context: "Conversation", permission: "None", customizable: false },
  { id: "horizontalWheel", category: "Conversation", title: "Horizontal scroll", description: "Shift + mouse wheel scrolls horizontally where overflow exists.", windowsDefault: "Shift + Mouse Wheel", macDefault: "⇧ + Mouse Wheel", context: "Conversation", permission: "None", customizable: false },
] as const;

export type Action = typeof KEY_COMMANDS[number]["id"];
export const KEY_ACTIONS = KEY_COMMANDS.filter((command) => command.customizable).map((command) => [command.id, command.category, command.title, command.description] as const);

export type Appearance = { accent: string; foreground: string; background: string; font: string };
export type DefaultLandingPage = "command" | "dashboard" | "chat" | "research" | "agents" | "projects";
export const DEFAULT_LANDING_PAGES: { value: DefaultLandingPage; label: string }[] = [
  { value: "command", label: "Command home" }, { value: "dashboard", label: "Dashboard" },
  { value: "chat", label: "Chat" }, { value: "research", label: "Research" },
  { value: "agents", label: "Agents" }, { value: "projects", label: "Projects" },
];
export type InterfacePrefs = { appearance: Appearance; sendKey: "enter" | "modified"; bindings: Partial<Record<Action, string>>; defaultLandingPage: DefaultLandingPage };
export const defaultAppearance: Appearance = { accent: "", foreground: "", background: "", font: "System" };
export const defaultPrefs: InterfacePrefs = {
  appearance: defaultAppearance,
  sendKey: "enter",
  defaultLandingPage: "command",
  bindings: {
    newChat: "Mod+Shift+O", branch: "Alt+Shift+J", background: "Mod+Enter", queue: "Alt+Shift+Q", commandPalette: "Mod+K",
    settings: "Alt+Shift+I", toggleSidebar: "Alt+Shift+B", searchChats: "Alt+Shift+F",
    scheduleCentre: "Alt+Shift+S", focusComposer: "Alt+Shift+M", modelPicker: "Alt+Shift+P", documents: "Alt+Shift+D", build: "Alt+Shift+G", stopGeneration: "Alt+Shift+X",
    retryGeneration: "Alt+Shift+R", navigateBack: "Alt+Shift+ArrowLeft",
    navigateForward: "Alt+Shift+ArrowRight", fontIncrease: "Alt+Shift+Plus",
    fontDecrease: "Alt+Shift+Minus", fontReset: "Alt+Shift+0",
  },
};
/** Reset keyboard behavior without changing unrelated appearance/startup preferences. */
export function resetKeyboardPreferences(prefs: InterfacePrefs): InterfacePrefs {
  return { ...prefs, sendKey: defaultPrefs.sendKey, bindings: { ...defaultPrefs.bindings } };
}
export const fonts = ["System", "Sans serif", "Serif", "Monospace"] as const;
export const fontValues: Record<string, string> = { "Sans serif": "Arial, sans-serif", Serif: "Georgia, serif", Monospace: "ui-monospace, monospace" };

const BINDING_PATTERN = /^(?:Mod\+(?:Alt\+)?|Alt\+)(?:Shift\+)?(?:[A-Z0-9]|Enter|F(?:[1-9]|1[0-2])|Plus|Minus|Arrow(?:Up|Down|Left|Right)|Home|End)$/;
export function isValidShortcutBinding(value: string): boolean { return BINDING_PATTERN.test(value); }

export function readInterface(storage: Pick<PreferenceStorage, "getItem">): InterfacePrefs {
  try {
    const value = JSON.parse(storage.getItem(INTERFACE_KEY) || "null");
    if (!value || typeof value !== "object") return defaultPrefs;
    const appearance = { ...defaultAppearance };
    for (const key of ["accent", "foreground", "background"] as const) {
      if (/^#[\da-f]{6}$/i.test(value.appearance?.[key] || "")) appearance[key] = value.appearance[key];
    }
    if (fonts.includes(value.appearance?.font)) appearance.font = value.appearance.font;
    const prefs: InterfacePrefs = { appearance, bindings: {}, sendKey: value.sendKey === "modified" ? "modified" : "enter", defaultLandingPage: DEFAULT_LANDING_PAGES.some(page => page.value === value.defaultLandingPage) ? value.defaultLandingPage : "command" };
    for (const [id] of KEY_ACTIONS) {
      const stored = value.bindings?.[id];
      if (stored === undefined) {
        const fallback = defaultPrefs.bindings[id];
        if (fallback && isValidShortcutBinding(fallback) && !bindingConflict(id, fallback, prefs)) prefs.bindings[id] = fallback;
        continue;
      }
      if (stored === "") { prefs.bindings[id] = ""; continue; }
      if (typeof stored === "string" && isValidShortcutBinding(stored) && !bindingConflict(id, stored, prefs)) {
        prefs.bindings[id] = stored;
      }
    }
    return prefs;
  } catch { return defaultPrefs; }
}
type Key = { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; isComposing?: boolean; keyCode?: number };
export function chord(event: Key) {
  if (event.isComposing || event.keyCode === 229) return "";
  const key = event.code === "Equal" || event.key === "+" ? "Plus"
    : event.code === "Minus" || event.key === "-" ? "Minus"
    : event.key;
  if (!/^(?:[a-z0-9]|Enter|F(?:[1-9]|1[0-2])|Arrow(?:Up|Down|Left|Right)|Home|End|Plus|Minus)$/i.test(key)) return "";
  if (!event.ctrlKey && !event.metaKey && !event.altKey) return "";
  const canonicalKeys: Record<string, string> = {
    enter: "Enter", plus: "Plus", minus: "Minus", home: "Home", end: "End",
    arrowup: "ArrowUp", arrowdown: "ArrowDown", arrowleft: "ArrowLeft", arrowright: "ArrowRight",
  };
  const lower = key.toLowerCase();
  const normalized = key.length === 1 ? key.toUpperCase() : canonicalKeys[lower] ?? (/^f(?:[1-9]|1[0-2])$/.test(lower) ? lower.toUpperCase() : key);
  return [event.ctrlKey || event.metaKey ? "Mod" : "", event.altKey ? "Alt" : "", event.shiftKey ? "Shift" : "", normalized].filter(Boolean).join("+");
}
export function submitOnKey(event: Key, pref: InterfacePrefs["sendKey"]) {
  return event.key === "Enter" && !event.isComposing && event.keyCode !== 229 && !event.shiftKey && !event.altKey &&
    Boolean(event.ctrlKey || event.metaKey) === (pref === "modified");
}
export function bindingConflict(action: Action, combo: string, prefs: InterfacePrefs) {
  const protectedBindings = ["Mod+R", "Mod+T", "Mod+W", "Mod+L", "Mod+N", "Mod+Shift+T", "Mod+Shift+P", "Mod+Shift+I", "Mod+Shift+J", "Mod+F", "Mod+Shift+F", "Mod+Shift+V", "Alt+Left", "Alt+Right", "Alt+ArrowLeft", "Alt+ArrowRight"];
  if (protectedBindings.includes(combo)) return "This shortcut is reserved by the browser, operating system, or voice controls.";
  if (combo === "Mod+Enter" && prefs.sendKey === "modified") return "This shortcut already sends the composer.";
  const conflict = KEY_ACTIONS.find(([id]) => id !== action && prefs.bindings[id] === combo);
  return conflict ? "This shortcut already runs " + conflict[2] + "." : "";
}
export function contrastRatio(a: string, b: string) {
  function luminance(hex: string) {
    const components = [1, 3, 5].map((offset) => {
      const n = parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
    });
    return components[0] * 0.2126 + components[1] * 0.7152 + components[2] * 0.0722;
  }
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
