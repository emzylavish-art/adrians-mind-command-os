export const OPEN_COMMAND_PALETTE_EVENT = "adrian:open-command-palette";
export const NEXUS_JUMP_EVENT = "adrian:nexus-jump";
export const FRONTIER_TAB_EVENT = "adrian:frontier-tab";
export const OS_THEME_EVENT = "adrian:os-theme-change";

export type OsThemeMode = "obsidian" | "graphite" | "daylight";
export const OS_THEME_KEY = "adrian:os-theme";

export function applyOsTheme(theme: OsThemeMode): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.adrianTheme = theme;
  try {
    localStorage.setItem(OS_THEME_KEY, theme);
  } catch {
    // storage unavailable
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OS_THEME_EVENT, { detail: { theme } }));
  }
}

export function readOsTheme(): OsThemeMode {
  if (typeof document === "undefined") return "obsidian";
  try {
    const saved = localStorage.getItem(OS_THEME_KEY);
    if (saved === "graphite" || saved === "daylight" || saved === "obsidian") return saved;
  } catch {
    // storage unavailable
  }
  return "obsidian";
}

export function openOsCommandPalette(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OPEN_COMMAND_PALETTE_EVENT));
  }
}
