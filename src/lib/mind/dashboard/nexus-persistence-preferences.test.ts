import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_NEXUS_PERSISTENCE_PREFERENCES as defaults, normalizeNexusPersistencePreferences as normalize } from "./nexus-persistence-preferences.ts";
test("persistence preferences accept only supported cadence and duration values", () => {
  assert.deepEqual(normalize({ cadence: "1h", durationHours: 8, extra: true }), { cadence: "1h", durationHours: 8 });
  assert.deepEqual(normalize({ cadence: "every-minute", durationHours: 0 }), defaults);
  assert.deepEqual(normalize(null), defaults);
  assert.deepEqual(normalize([]), defaults);
  assert.deepEqual(normalize({ cadence: "15m", durationHours: 4.5 }), { cadence: "15m", durationHours: 4 });
});
