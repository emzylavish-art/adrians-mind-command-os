/** Voice listen toggle shortcut: Ctrl/Cmd+Shift+V (does not clash with Ctrl/Cmd+K search). */
export const VOICE_TOGGLE_SHORTCUT = {
  key: "v",
  shiftKey: true,
  modKey: true as const,
  label: "Ctrl+Shift+V",
  macLabel: "⌘⇧V",
  ariaKeyshortcuts: "Control+Shift+V Meta+Shift+V",
};

/** A DOM node or a test double. EventTarget is included so a real KeyboardEvent assigns. */
type KeyboardPathShape = {
  tagName?: string;
  nodeName?: string;
  isContentEditable?: unknown;
  matches?: (selector: string) => boolean;
  closest?: (selector: string) => unknown;
  shadowRoot?: { activeElement?: KeyboardPathNode | null } | null;
  getAttribute?: (name: string) => string | null;
};
export type KeyboardPathNode = EventTarget | KeyboardPathShape;

export type KeyboardPathEvent = {
  target?: KeyboardPathNode | null;
  composedPath?: () => KeyboardPathNode[];
};

function tagNameOf(target: KeyboardPathNode | null): string {
  if (!target || typeof target !== "object") return "";
  const el = target as { tagName?: unknown; nodeName?: unknown };
  const raw = typeof el.tagName === "string" ? el.tagName : typeof el.nodeName === "string" ? el.nodeName : "";
  return raw.toUpperCase();
}

function addKeyboardTarget(nodes: KeyboardPathNode[], node: KeyboardPathNode | null | undefined) {
  if (node && !nodes.includes(node)) nodes.push(node);
}

/** Includes the inner shadow node. `event.target` alone is the host after retargeting. */
export function keyboardEventTargets(event: KeyboardPathEvent | null | undefined): KeyboardPathNode[] {
  if (!event) return [];
  const nodes: KeyboardPathNode[] = [];
  try {
    if (typeof event.composedPath === "function") {
      for (const node of event.composedPath()) addKeyboardTarget(nodes, node);
    }
  } catch {
    /* jsdom */
  }
  addKeyboardTarget(nodes, event.target ?? null);
  try {
    let active: KeyboardPathNode | null = typeof document !== "undefined" ? document.activeElement : null;
    for (let guard = 0; active && guard < 8; guard += 1) {
      addKeyboardTarget(nodes, active);
      const inner = (active as { shadowRoot?: { activeElement?: EventTarget | null } | null }).shadowRoot?.activeElement ?? null;
      if (!inner || inner === active) break;
      active = inner;
    }
  } catch {
    /* node */
  }
  return nodes;
}

function nodeIsEditable(target: KeyboardPathNode | null): boolean {
  if (!target || typeof target !== "object") return false;
  const tag = tagNameOf(target);
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  const el = target as { isContentEditable?: unknown; closest?: (selector: string) => unknown };
  if (el.isContentEditable === true) return true;
  if (typeof el.closest === "function") {
    try {
      if (el.closest("input, textarea, select, [contenteditable='true']")) return true;
    } catch {
      /* ignore */
    }
  }
  return false;
}

export function isEditableKeyboardTarget(target: KeyboardPathNode | null, event?: KeyboardPathEvent | null): boolean {
  const nodes = event ? keyboardEventTargets(event) : [];
  if (!nodes.length && target) nodes.push(target);
  return nodes.some((node) => nodeIsEditable(node));
}

export function keyboardPathHasOpenDialog(event: KeyboardPathEvent | null | undefined): boolean {
  return keyboardEventTargets(event).some((node) => {
    if (!node || typeof node !== "object") return false;
    const el = node as { matches?: (selector: string) => boolean; closest?: (selector: string) => unknown };
    try {
      if (typeof el.matches === "function" && el.matches("dialog[open]")) return true;
      if (typeof el.closest === "function" && el.closest("dialog[open]")) return true;
    } catch {
      /* ignore */
    }
    return false;
  });
}

export function matchesVoiceToggleShortcut(event: {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey?: boolean;
}): boolean {
  if (event.altKey) return false;
  if (!event.shiftKey) return false;
  if (!(event.ctrlKey || event.metaKey)) return false;
  return event.key.toLowerCase() === VOICE_TOGGLE_SHORTCUT.key;
}

export function voiceMicShortcutHint(platform?: string): string {
  const isMac = (platform ?? "").toLowerCase().includes("mac");
  return isMac ? VOICE_TOGGLE_SHORTCUT.macLabel : VOICE_TOGGLE_SHORTCUT.label;
}

export function voiceMicAriaLabel(listening: boolean, platform?: string): string {
  const action = listening ? "Stop voice" : "Start voice";
  return `${action} (${voiceMicShortcutHint(platform)})`;
}
