import assert from "node:assert/strict";
import test from "node:test";
import { ACCESSIBILITY_KEY } from "./accessibility-preferences.ts";
import { INTERFACE_KEY } from "./interface-preferences.ts";
import { MOTION_KEY } from "./apple-motion.ts";
import { FAILOVER_KEY, SPEAK_RATE_KEY, THEME_KEY } from "./settings-reset.ts";
import { OS_CONTRAST_KEY, OS_MOTION_KEY, OS_THEME_KEY } from "../../components/mind/os-shell-events.ts";
import { getSettingDefinition, listSettingDefinitions } from "./settings-definitions.ts";

test("starter settings registry documents unique stable definitions and valid overlap links", () => {
  const definitions = listSettingDefinitions();
  const ids = new Set(definitions.map(({ id }) => id));
  assert.equal(ids.size, definitions.length);
  for (const definition of definitions) {
    assert.ok(definition.id.length > 0);
    assert.ok(Number.isSafeInteger(definition.schemaVersion) && definition.schemaVersion > 0);
    assert.equal(definition.crossDeviceSync, false);
    for (const overlap of definition.overlaps ?? []) assert.ok(ids.has(overlap), `${definition.id} references missing ${overlap}`);
  }
  assert.equal(getSettingDefinition("os.theme")?.storageKey, OS_THEME_KEY);
  assert.equal(getSettingDefinition("appearance.motion")?.storageKey, MOTION_KEY);
});

test("preference ownership is explicit and account stores are not mislabeled as synced", () => {
  const interfaceSetting = getSettingDefinition("interface.preferences");
  const accessibility = getSettingDefinition("accessibility.preferences");
  assert.equal(interfaceSetting?.storageKey, INTERFACE_KEY);
  assert.equal(accessibility?.storageKey, ACCESSIBILITY_KEY);
  assert.equal(interfaceSetting?.ownerScope, "account-browser");
  assert.equal(accessibility?.ownerScope, "account-browser");
  assert.equal(interfaceSetting?.persistence, "account-preferences");
  assert.equal(accessibility?.persistence, "account-preferences");
  assert.equal(getSettingDefinition("os.contrast")?.storageKey, OS_CONTRAST_KEY);
  assert.equal(getSettingDefinition("os.motion")?.storageKey, OS_MOTION_KEY);
});

test("registry lookup and category listing remain descriptive and do not mutate source definitions", () => {
  assert.equal(getSettingDefinition("missing.setting"), undefined);
  assert.ok(listSettingDefinitions("appearance").every((definition) => definition.category === "appearance"));
  assert.equal(listSettingDefinitions().length, 9);
  assert.equal(getSettingDefinition("appearance.theme")?.storageKey, THEME_KEY);
  assert.equal(getSettingDefinition("appearance.failover")?.storageKey, FAILOVER_KEY);
  assert.equal(getSettingDefinition("voice.speech-rate")?.storageKey, SPEAK_RATE_KEY);
});
