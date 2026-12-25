/** Voice listen toggle shortcut: Ctrl/Cmd+Shift+V (does not clash with Ctrl/Cmd+K search). */
export const VOICE_TOGGLE_SHORTCUT = Object.freeze({
  key: "v",
  shiftKey: true,
  modKey: true as const,
  label: "Ctrl+Shift+V",
  macLabel: "⌘⇧V",
  ariaKeyshortcuts: "Control+Shift+V Meta+Shift+V",
});

const EDITABLE_CLOSEST_SELECTOR =
  "input, textarea, select, [contenteditable='true'], [contenteditable=''], [contenteditable='plaintext-only']";

function tagNameOf(target: EventTarget | null): string {
  if (!target || typeof target !== "object") return "";
  try {
    const el = target as { tagName?: unknown; nodeName?: unknown };
    const raw = typeof el.tagName === "string" ? el.tagName : typeof el.nodeName === "string" ? el.nodeName : "";
    return raw.toUpperCase();
  } catch {
    return "";
  }
}

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const tag = tagNameOf(target);
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  const el = target as {
    isContentEditable?: unknown;
    contentEditable?: unknown;
    closest?: (selector: string) => unknown;
  };
  try {
    if (el.isContentEditable === true) return true;
    if (typeof el.contentEditable === "string") {
      const normalized = el.contentEditable.toLowerCase();
      if (normalized === "true" || normalized === "" || normalized === "plaintext-only") {
        return true;
      }
    }
  } catch {
    /* ignore hostile property getters */
  }
  if (typeof el.closest === "function") {
    try {
      if (el.closest(EDITABLE_CLOSEST_SELECTOR)) return true;
    } catch {
      /* ignore */
    }
  }
  return false;
}

export function matchesVoiceToggleShortcut(event: {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
}): boolean {
  if (!event || typeof event !== "object") return false;
  try {
    if (event.repeat === true || event.isComposing === true) return false;
    if (event.altKey === true) return false;
    if (event.shiftKey !== true) return false;
    if (!(event.ctrlKey === true || event.metaKey === true)) return false;
    if (typeof event.key !== "string") return false;
    return event.key.toLowerCase() === VOICE_TOGGLE_SHORTCUT.key;
  } catch {
    return false;
  }
}

export function voiceMicShortcutHint(platform?: string): string {
  const isMac = typeof platform === "string" && platform.toLowerCase().includes("mac");
  return isMac ? VOICE_TOGGLE_SHORTCUT.macLabel : VOICE_TOGGLE_SHORTCUT.label;
}

export function voiceMicAriaLabel(listening: boolean, platform?: string): string {
  const action = listening === true ? "Stop voice" : "Start voice";
  return `${action} (${voiceMicShortcutHint(platform)})`;
}
