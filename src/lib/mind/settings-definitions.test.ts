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
import { GROK_MODEL_STORAGE_KEY, LOGIC_ROUTE_STORAGE_KEY, MODEL_TIER_STORAGE_KEY, PROVIDER_STORAGE_KEY } from "./logic-routes.ts";
import { MODEL_CONTROLS_KEY } from "./model-tiers.ts";
import { NOTIFICATION_PREFERENCES_KEY } from "./notifications.ts";
import { browserPreferencesKey } from "./browser-permissions.ts";
import { accountWorkspaceKey } from "./workspace.ts";
import { getSettingDefinition, listSettingDefinitions } from "./settings-definitions.ts";

test("starter settings registry documents unique stable definitions and valid overlap links", () => {
  const definitions = listSettingDefinitions();
  const ids = new Set(definitions.map(({ id }) => id));
  assert.equal(ids.size, definitions.length);
  for (const definition of definitions) {
    assert.ok(definition.id.length > 0);
    assert.ok(Number.isSafeInteger(definition.schemaVersion) && definition.schemaVersion > 0);
    assert.ok(["browser-local", "account-server", "host-local"].includes(definition.availability));
    for (const overlap of definition.overlaps ?? []) assert.ok(ids.has(overlap), `${definition.id} references missing ${overlap}`);
  }
  assert.equal(getSettingDefinition("os.theme")?.storageKey, OS_THEME_KEY);
  assert.equal(getSettingDefinition("appearance.motion")?.storageKey, MOTION_KEY);
});

test("preference ownership and existing storage availability are explicit", () => {
  const interfaceSetting = getSettingDefinition("interface.preferences");
  const accessibility = getSettingDefinition("accessibility.preferences");
  assert.equal(interfaceSetting?.storageKey, INTERFACE_KEY);
  assert.equal(accessibility?.storageKey, ACCESSIBILITY_KEY);
  assert.equal(interfaceSetting?.ownerScope, "account-browser");
  assert.equal(accessibility?.ownerScope, "account-browser");
  assert.equal(interfaceSetting?.availability, "browser-local");
  assert.equal(accessibility?.availability, "browser-local");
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
    assert.equal(definition?.availability, "browser-local");
  }
  assert.ok(stages?.overlaps?.includes("voice.route-preferences"));
  assert.ok(route?.overlaps?.includes("voice.provider-stages"));
});

test("registry lookup and category listing remain descriptive and source definitions are immutable", () => {
  assert.equal(getSettingDefinition("missing.setting"), undefined);
  assert.ok(listSettingDefinitions("appearance").every((definition) => definition.category === "appearance"));
  assert.equal(Object.isFrozen(listSettingDefinitions()), true);
  const appearanceDefinitions = listSettingDefinitions("appearance");
  assert.equal(Object.isFrozen(appearanceDefinitions), true);
  assert.throws(() => { (appearanceDefinitions as unknown as string[]).push("corrupted"); }, TypeError);
  const protectedDefinition = getSettingDefinition("voice.provider-stages");
  assert.ok(protectedDefinition && Object.isFrozen(protectedDefinition));
  assert.ok(protectedDefinition?.overlaps && Object.isFrozen(protectedDefinition.overlaps));
  assert.throws(() => { (protectedDefinition as { label: string }).label = "rewritten"; }, TypeError);
  assert.throws(() => { (protectedDefinition?.overlaps as string[]).push("missing.setting"); }, TypeError);
  assert.equal(getSettingDefinition("appearance.theme")?.storageKey, THEME_KEY);
  assert.equal(getSettingDefinition("model.failover-policy")?.storageKey, FAILOVER_KEY);
  assert.equal(getSettingDefinition("voice.speech-rate")?.storageKey, SPEAK_RATE_KEY);
  assert.equal(listSettingDefinitions().length, 35);
});

test("model-routing entries align with the separate existing selection keys", () => {
  const expected = [
    ["model.provider-selection", PROVIDER_STORAGE_KEY],
    ["model.tier-selection", MODEL_TIER_STORAGE_KEY],
    ["model.logic-route-selection", LOGIC_ROUTE_STORAGE_KEY],
    ["model.grok-model-selection", GROK_MODEL_STORAGE_KEY],
    ["model.failover-policy", FAILOVER_KEY],
    ["model.response-controls", MODEL_CONTROLS_KEY],
  ] as const;
  for (const [id, key] of expected) {
    const setting = getSettingDefinition(id);
    assert.equal(setting?.category, "model-routing");
    assert.equal(setting?.storageKey, key);
    assert.equal(setting?.ownerScope, "account-browser");
    assert.equal(setting?.persistence, "account-preferences");
    assert.equal(setting?.availability, "browser-local");
  }
  assert.equal(getSettingDefinition("model.failover-policy")?.label, "Model-route failover policy");
});

test("provider, notification, browser, resource and skill metadata preserves existing authorities", () => {
  const provider = getSettingDefinition("providers.custom-connections");
  assert.equal(provider?.storageKey, "mind_ai_providers(user_id, id)");
  assert.equal(provider?.ownerScope, "account-server");
  assert.equal(provider?.persistence, "server-record");
  assert.equal(provider?.sensitivity, "sensitive");

  const hub = getSettingDefinition("providers.ai-hub-guardrails");
  assert.equal(hub?.persistence, "server-file");
  assert.match(hub?.storageKey ?? "", /sha256\(ownerId\)/);
  assert.match(hub?.notes ?? "", /not PostgreSQL/);

  const inbox = getSettingDefinition("notifications.inbox-preferences");
  assert.equal(inbox?.storageKey, NOTIFICATION_PREFERENCES_KEY);
  assert.equal(inbox?.ownerScope, "account-browser");
  assert.equal(inbox?.persistence, "account-preferences");
  const delivery = getSettingDefinition("notifications.background-delivery");
  assert.equal(delivery?.storageKey, "mind_notification_target(user_id, channel, device_id, preferences)");
  assert.equal(delivery?.ownerScope, "account-server");
  assert.equal(delivery?.sensitivity, "sensitive");

  const browser = getSettingDefinition("browser.website-permissions");
  assert.equal(browser?.storageKey.replace("{encoded-owner}", encodeURIComponent("owner-a")), browserPreferencesKey("owner-a"));
  assert.equal(browser?.persistence, "local-storage");
  assert.equal(browser?.ownerScope, "account-browser");

  const resources = getSettingDefinition("resources.resource-governor-policy");
  assert.equal(resources?.storageKey, "mind_resource_policy(owner_id)");
  assert.equal(resources?.persistence, "server-record");
  assert.match(resources?.notes ?? "", /not currently mounted/);

  const skills = getSettingDefinition("skills.visible-activation");
  assert.equal(skills?.storageKey, "amcos.skills.v1");
  assert.equal(skills?.persistence, "account-preferences");
  assert.match(skills?.notes ?? "", /not backed by the currently unreferenced skill-preferences\.ts/);

  for (const category of ["model-routing", "providers", "notifications", "browser", "resources", "skills"] as const) {
    assert.ok(listSettingDefinitions(category).length > 0);
  }
  assert.equal(listSettingDefinitions("account-security").length, 5);
  const recovery = getSettingDefinition("security.email-verification-and-password-recovery");
  assert.equal(recovery?.availability, "account-server");
  assert.equal(recovery?.sensitivity, "sensitive");
  assert.match(recovery?.notes ?? "", /not an alternate contact/);
  assert.match(recovery?.notes ?? "", /15 minutes/);
  assert.match(recovery?.notes ?? "", /not proof of inbox delivery/);
  assert.equal(listSettingDefinitions("memory-context").length, 1);
  assert.equal(listSettingDefinitions("schedules").length, 1);
  assert.equal(listSettingDefinitions("data-retention").length, 2);
  const deletionMarkers = getSettingDefinition("data-retention.workspace-deletion-markers");
  assert.equal(deletionMarkers?.sensitivity, "sensitive");
  assert.match(deletionMarkers?.storageKey ?? "", /deletedFileIds/);
  assert.match(deletionMarkers?.runtimeContract ?? "", /deleteFile/);
  assert.match(deletionMarkers?.notes ?? "", /conversation, memory or Library entry/);
  assert.match(deletionMarkers?.notes ?? "", /proof of backup, offline-device/);
  assert.ok(listSettingDefinitions().every((setting) => ["browser-local", "account-server", "host-local"].includes(setting.availability)));
});

test("availability metadata matches each definition's existing storage authority", () => {
  for (const definition of listSettingDefinitions()) {
    const expected = definition.persistence === "server-file" ? "host-local"
      : definition.ownerScope === "account-server" ? "account-server"
      : "browser-local";
    assert.equal(definition.availability, expected, definition.id);
  }
});

test("security, memory, schedule, and retention definitions match existing authority boundaries", () => {
  const sessions = getSettingDefinition("security.session-management");
  assert.equal(sessions?.category, "account-security");
  assert.equal(sessions?.ownerScope, "account-server");
  assert.equal(sessions?.availability, "account-server");
  assert.match(sessions?.runtimeContract ?? "", /\/api\/mind\/sessions/);
  assert.match(sessions?.notes ?? "", /does not return tokens/);

  const pin = getSettingDefinition("security.session-revocation-pin");
  assert.equal(pin?.storageKey, "mind_account_pin(user_id)");
  assert.equal(pin?.sensitivity, "sensitive");
  assert.match(pin?.notes ?? "", /never the entered PIN/);

  const passkeys = getSettingDefinition("security.passkeys");
  assert.equal(passkeys?.storageKey, "passkey(userId) via Better Auth adapter");
  assert.equal(passkeys?.availability, "account-server");
  assert.match(passkeys?.notes ?? "", /fresh sign-in/);

  const authenticator = getSettingDefinition("security.password-authenticator");
  assert.equal(authenticator?.storageKey, "user.twoFactorEnabled; twoFactor(userId) via Better Auth adapter");
  assert.equal(authenticator?.sensitivity, "sensitive");
  assert.match(authenticator?.notes ?? "", /one-time recovery codes/);
  assert.match(authenticator?.notes ?? "", /not saved as settings/);

  const memory = getSettingDefinition("memory.account-privacy-suspension");
  assert.equal(memory?.storageKey, "mind_memory_policy(user_id)");
  assert.equal(memory?.availability, "account-server");
  assert.equal(memory?.sensitivity, "sensitive");
  assert.match(memory?.notes ?? "", /fails closed/);
  assert.match(memory?.notes ?? "", /final dispatch guard/);

  const schedules = getSettingDefinition("schedules.discovery-settings");
  assert.equal(schedules?.storageKey.includes("mind_snapshot(user_id).payload.scheduleDiscovery"), true);
  assert.ok(schedules?.storageKey.replace("{encoded-owner}", encodeURIComponent("owner-a")).includes(accountWorkspaceKey("owner-a")));
  assert.equal(schedules?.availability, "account-server");
  assert.equal(schedules?.sensitivity, "sensitive");
  assert.match(schedules?.notes ?? "", /model-assisted review defaults off/);
  assert.match(schedules?.notes ?? "", /localOnly defaults true/);
  assert.match(schedules?.notes ?? "", /creates no schedule-setting store or synchronization path/);

  const retention = getSettingDefinition("data-retention.usage-receipts");
  assert.equal(retention?.storageKey, "mind_usage_ledger(user_id, operation_id, stage)");
  assert.equal(retention?.availability, "account-server");
  assert.match(retention?.notes ?? "", /no automatic deletion/);
  assert.match(retention?.notes ?? "", /up to 1,000 rows/);
  for (const setting of [sessions, pin, memory, schedules, retention]) assert.equal(setting?.availability, "account-server");
});
