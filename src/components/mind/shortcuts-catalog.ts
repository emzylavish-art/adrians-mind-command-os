/** Central keyboard command catalogue. Entries come from the same registry used by settings and the global dispatcher. */
import { KEY_COMMANDS } from "@/lib/mind/interface-preferences";

export type ShortcutGroupId = "navigation" | "composer" | "chat" | "voice" | "appearance" | "scheduling" | "conversation" | "companions" | "documents" | "build";
export type ShortcutEntry = { keys: string; action: string; source: string };
export type ShortcutGroup = { id: ShortcutGroupId; label: string; entries: ShortcutEntry[]; emptyNote?: string };

const categoryMap: Record<string, ShortcutGroupId> = {
  Navigation: "navigation", Composer: "composer", Chat: "chat", Voice: "voice",
  Appearance: "appearance", Scheduling: "scheduling", Conversation: "conversation",
  Companions: "companions", Documents: "documents", Build: "build",
};
const labels: Record<ShortcutGroupId, string> = {
  navigation: "Navigation", composer: "Composer", chat: "Chat", voice: "Voice",
  appearance: "Appearance", scheduling: "Scheduling", conversation: "Conversation",
  companions: "Companions", documents: "Documents", build: "Build",
};

export const BASE_SHORTCUT_GROUPS: ShortcutGroup[] = Object.entries(labels).map(([id, label]) => ({
  id: id as ShortcutGroupId,
  label,
  entries: KEY_COMMANDS.filter(command => categoryMap[command.category] === id).map(command => ({
    keys: "Windows/Linux: " + command.windowsDefault + " · macOS: " + command.macDefault,
    action: command.title,
    source: command.description + " Context: " + command.context + ". Permission: " + command.permission + ".",
  })),
}));

/** The sheet host owns these modal/help bindings; they are not editable chat actions. */
export const SHEET_HOST_SHORTCUTS: ShortcutEntry[] = [
  { keys: "?", action: "Open keyboard shortcut help (ignored while typing in inputs)", source: "shortcut-sheet.tsx ShortcutSheetHost" },
  { keys: "Ctrl/⌘ /", action: "Open keyboard shortcut help", source: "shortcut-sheet.tsx ShortcutSheetHost" },
  { keys: "Esc", action: "Close keyboard shortcut help when open", source: "shortcut-sheet.tsx ShortcutSheetHost" },
];

export function shortcutGroupsForSheet(opts: { hostMounted: boolean }): ShortcutGroup[] {
  const groups = BASE_SHORTCUT_GROUPS.map(group => ({ ...group, entries: [...group.entries] }));
  if (opts.hostMounted) {
    const nav = groups.find(group => group.id === "navigation");
    if (nav) nav.entries = [...nav.entries, ...SHEET_HOST_SHORTCUTS];
  }
  return groups;
}
