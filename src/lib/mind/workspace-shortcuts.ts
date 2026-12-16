export const WORKSPACE_SHORTCUTS_KEY = "mind.workspace.shortcuts.v1";

export function readWorkspaceShortcuts(raw: string | null, allowed: readonly string[], defaults: readonly string[]): string[] {
  const safeDefaults = defaults.filter(id => allowed.includes(id));
  try {
    const stored: unknown = raw === null ? safeDefaults : JSON.parse(raw);
    const ids: unknown[] = Array.isArray(stored) ? stored : safeDefaults;
    return [...new Set(ids.filter((id): id is string => typeof id === "string" && allowed.includes(id)))];
  } catch {
    return [...safeDefaults];
  }
}
