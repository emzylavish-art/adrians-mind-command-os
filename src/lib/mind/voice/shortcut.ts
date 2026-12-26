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
const MAX_TAG_NAME_CHARS = 64;
const MAX_CONTENT_EDITABLE_CHARS = 32;
const MAX_PLATFORM_CHARS = 128;

function tagNameOf(target: EventTarget | null): string {
  if (!target || typeof target !== "object") return "";
  const el = target as { tagName?: unknown; nodeName?: unknown };
  try {
    const rawTag = el.tagName;
    if (typeof rawTag === "string") {
      return rawTag.slice(0, MAX_TAG_NAME_CHARS).trim().toUpperCase();
    }
  } catch {
    /* ignore hostile tagName getter */
  }
  try {
    const rawNode = el.nodeName;
    if (typeof rawNode === "string") {
      return rawNode.slice(0, MAX_TAG_NAME_CHARS).trim().toUpperCase();
    }
  } catch {
    /* ignore hostile nodeName getter */
  }
  return "";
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
  } catch {
    /* ignore hostile isContentEditable getter */
  }
  try {
    const contentEditable = el.contentEditable;
    if (typeof contentEditable === "string" && contentEditable.length <= MAX_CONTENT_EDITABLE_CHARS) {
      const normalized = contentEditable.toLowerCase();
      if (normalized === "true" || normalized === "" || normalized === "plaintext-only") {
        return true;
      }
    }
  } catch {
    /* ignore hostile contentEditable getter */
  }
  try {
    const closest = el.closest;
    if (typeof closest === "function" && closest.call(el, EDITABLE_CLOSEST_SELECTOR)) {
      return true;
    }
  } catch {
    /* ignore hostile closest getter or invocation error */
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
    const key = event.key;
    if (typeof key !== "string" || key.length !== VOICE_TOGGLE_SHORTCUT.key.length) return false;
    return key.toLowerCase() === VOICE_TOGGLE_SHORTCUT.key;
  } catch {
    return false;
  }
}

export function voiceMicShortcutHint(platform?: string): string {
  const isMac =
    typeof platform === "string" &&
    platform.slice(0, MAX_PLATFORM_CHARS).toLowerCase().includes("mac");
  return isMac ? VOICE_TOGGLE_SHORTCUT.macLabel : VOICE_TOGGLE_SHORTCUT.label;
}

export function voiceMicAriaLabel(listening: boolean, platform?: string): string {
  const action = listening === true ? "Stop voice" : "Start voice";
  return `${action} (${voiceMicShortcutHint(platform)})`;
}
