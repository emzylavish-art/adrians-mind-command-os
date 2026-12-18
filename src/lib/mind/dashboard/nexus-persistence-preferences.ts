export type NexusPersistencePreferences = { cadence: "15m" | "30m" | "1h" | "milestone"; durationHours: 1 | 2 | 4 | 8 };
export const DEFAULT_NEXUS_PERSISTENCE_PREFERENCES: NexusPersistencePreferences = { cadence: "30m", durationHours: 4 };
export function normalizeNexusPersistencePreferences(value: unknown): NexusPersistencePreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...DEFAULT_NEXUS_PERSISTENCE_PREFERENCES };
  const input = value as Record<string, unknown>;
  return {
    cadence: input.cadence === "15m" || input.cadence === "30m" || input.cadence === "1h" || input.cadence === "milestone" ? input.cadence : DEFAULT_NEXUS_PERSISTENCE_PREFERENCES.cadence,
    durationHours: input.durationHours === 1 || input.durationHours === 2 || input.durationHours === 4 || input.durationHours === 8 ? input.durationHours : DEFAULT_NEXUS_PERSISTENCE_PREFERENCES.durationHours,
  };
}
