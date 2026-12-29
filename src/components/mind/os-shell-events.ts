export const OPEN_COMMAND_PALETTE_EVENT = "adrian:open-command-palette";
export const NEXUS_JUMP_EVENT = "adrian:nexus-jump";
/** Dashboard view actions invoked from the OS command palette (filter/mode/refresh/safety…). */
export const NEXUS_VIEW_EVENT = "adrian:nexus-view";
export type NexusViewAction =
  | "focus-search"
  | "filter-attention"
  | "mode-spatial"
  | "mode-split"
  | "mode-analytics"
  | "refresh"
  | "safety"
  | "panels";
export const FRONTIER_TAB_EVENT = "adrian:frontier-tab";
export const OS_THEME_EVENT = "adrian:os-theme-change";

export type OsThemeMode = "obsidian" | "graphite" | "daylight";
export const OS_THEME_KEY = "adrian:os-theme";
export const LEGACY_THEME_KEY = "amcos.theme.v1";
export const OS_CONTRAST_KEY = "adrian:os-contrast";
export const OS_MOTION_KEY = "adrian:os-motion";

export function applyOsContrast(mode: "high" | "normal"): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.adrianContrast = mode;
  try {
    localStorage.setItem(OS_CONTRAST_KEY, mode);
  } catch {
    // storage unavailable
  }
}

export function applyOsMotion(mode: "reduce" | "auto"): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.adrianMotion = mode;
  try {
    localStorage.setItem(OS_MOTION_KEY, mode);
  } catch {
    // storage unavailable
  }
}

export function hydrateOsAccessibility(): void {
  if (typeof document === "undefined") return;
  try {
    const contrast = localStorage.getItem(OS_CONTRAST_KEY);
    if (contrast === "high" || contrast === "normal") {
      document.documentElement.dataset.adrianContrast = contrast;
    }
    const motion = localStorage.getItem(OS_MOTION_KEY);
    if (motion === "reduce" || motion === "auto") {
      document.documentElement.dataset.adrianMotion = motion;
    }
  } catch {
    // storage unavailable
  }
}

export function applyOsTheme(theme: OsThemeMode): void {
  if (typeof document === "undefined") return;
  const legacyTheme = theme === "daylight" ? "light" : "dark";
  document.documentElement.dataset.adrianTheme = theme;
  document.documentElement.dataset.theme = legacyTheme;
  document.documentElement.style.colorScheme = legacyTheme;
  try {
    localStorage.setItem(OS_THEME_KEY, theme);
    localStorage.setItem(LEGACY_THEME_KEY, legacyTheme);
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
    const legacy = localStorage.getItem(LEGACY_THEME_KEY);
    if (legacy === "light") return "daylight";
    if (legacy === "dark") return "obsidian";
    if (legacy === "system") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "obsidian" : "daylight";
    }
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
