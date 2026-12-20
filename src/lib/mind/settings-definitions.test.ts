import assert from "node:assert/strict";
import test from "node:test";
import { ACCESSIBILITY_KEY } from "./accessibility-preferences.ts";
import { INTERFACE_KEY } from "./interface-preferences.ts";
import { MOTION_KEY } from "./apple-motion.ts";
import { FAILOVER_KEY, SPEAK_RATE_KEY, THEME_KEY } from "./settings-reset.ts";
import { OS_CONTRAST_KEY, OS_MOTION_KEY, OS_THEME_KEY } from "../../components/mind/os-shell-events.ts";
import { TRANSCRIPTS, VOICE_PREFS } from "./voice-preferences.ts";
import { VOICE_STAGES_KEY } from "./voice/provider-selection.ts";
import { voiceRouteKey } from "./voice/route-preferences.ts";
import { VOICE_SETTINGS_KEY } from "./voice/settings.ts";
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

test("voice preference definitions match existing stores and keep owner/device boundaries explicit", () => {
  const dictation = getSettingDefinition("voice.dictation-preferences");
  const history = getSettingDefinition("voice.dictation-history");
  const stages = getSettingDefinition("voice.provider-stages");
  const route = getSettingDefinition("voice.route-preferences");
  const behavior = getSettingDefinition("voice.behavior-settings");

  assert.equal(dictation?.storageKey, VOICE_PREFS);
  assert.equal(dictation?.ownerScope, "account-browser");
  assert.equal(dictation?.persistence, "account-preferences");
  assert.equal(history?.storageKey, TRANSCRIPTS);
  assert.equal(history?.sensitivity, "sensitive");
  assert.match(history?.notes ?? "", /opts?\s+in/i);
  assert.match(history?.notes ?? "", /new writes.*2,000 characters/i);
  assert.match(history?.notes ?? "", /up to 20 structurally valid rows/i);
  assert.match(history?.notes ?? "", /does not length-normalize older stored rows/i);
  assert.equal(stages?.storageKey, VOICE_STAGES_KEY);
  assert.equal(stages?.persistence, "account-preferences");
  assert.equal(route?.storageKey, "amcos.voice.route.v1:{encoded-owner}");
  assert.equal(route?.storageKey.replace("{encoded-owner}", encodeURIComponent("owner-a")), voiceRouteKey("owner-a"));
  assert.equal(route?.ownerScope, "account-browser");
  assert.equal(route?.persistence, "local-storage");
  assert.equal(behavior?.storageKey, VOICE_SETTINGS_KEY);
  assert.equal(behavior?.sensitivity, "sensitive");
  for (const definition of [dictation, history, stages, route, behavior]) {
    assert.equal(definition?.crossDeviceSync, false);
  }
  assert.ok(stages?.overlaps?.includes("voice.route-preferences"));
  assert.ok(route?.overlaps?.includes("voice.provider-stages"));
});

test("registry lookup and category listing remain descriptive and do not mutate source definitions", () => {
  assert.equal(getSettingDefinition("missing.setting"), undefined);
  assert.ok(listSettingDefinitions("appearance").every((definition) => definition.category === "appearance"));
  assert.equal(getSettingDefinition("appearance.theme")?.storageKey, THEME_KEY);
  assert.equal(getSettingDefinition("appearance.failover")?.storageKey, FAILOVER_KEY);
  assert.equal(getSettingDefinition("voice.speech-rate")?.storageKey, SPEAK_RATE_KEY);
  assert.equal(listSettingDefinitions().length, 14);
});
