import { ACCESSIBILITY_KEY } from "./accessibility-preferences.ts";
import { INTERFACE_KEY } from "./interface-preferences.ts";
import { MOTION_KEY } from "./apple-motion.ts";
import { FAILOVER_KEY, SPEAK_RATE_KEY, THEME_KEY } from "./settings-reset.ts";
/**
 * Shared metadata for existing preference stores. This registry describes
 * ownership and persistence; it is not itself a settings store or a claim
 * that every setting in the application has been inventoried.
 */
export type SettingOwnerScope = "account-browser" | "browser-device";
export type SettingPersistence = "account-preferences" | "local-storage";
export type SettingSensitivity = "ordinary" | "sensitive";

export type SettingDefinition = Readonly<{
  id: string;
  label: string;
  category: "appearance" | "accessibility" | "voice";
  ownerScope: SettingOwnerScope;
  persistence: SettingPersistence;
  /** Logical key passed to the adapter; account preferences get owner-prefixed at runtime. */
  storageKey: string;
  schemaVersion: number;
  crossDeviceSync: false;
  sensitivity: SettingSensitivity;
  ownerModule: string;
  runtimeContract: string;
  overlaps?: readonly string[];
  notes: string;
}>;

/**
 * First verified slice of settings metadata. `account-browser` means the key is
 * namespaced by owner in this browser, not synchronized across devices.
 * `browser-device` means a raw localStorage key shared by browser profiles using
 * this origin; it is not account-isolated. Entries must not be used to migrate
 * data until an explicit ownership/precedence plan exists.
 */
export const SETTINGS_DEFINITIONS = [
  {
    id: "interface.preferences",
    label: "Interface, startup, and shortcuts",
    category: "appearance",
    ownerScope: "account-browser",
    persistence: "account-preferences",
    storageKey: INTERFACE_KEY,
    schemaVersion: 2,
    crossDeviceSync: false,
    sensitivity: "ordinary",
    ownerModule: "src/lib/mind/interface-preferences.ts",
    runtimeContract: "readInterface",
    notes: "One owner-namespaced browser record covers custom appearance, startup page, send key, and keyboard bindings; no general cross-device sync is provided.",
  },
  {
    id: "accessibility.preferences",
    label: "Text scale, contrast, and reading spacing",
    category: "accessibility",
    ownerScope: "account-browser",
    persistence: "account-preferences",
    storageKey: ACCESSIBILITY_KEY,
    schemaVersion: 1,
    crossDeviceSync: false,
    sensitivity: "ordinary",
    ownerModule: "src/lib/mind/accessibility-preferences.ts",
    runtimeContract: "readAccessibility",
    overlaps: ["os.contrast"],
    notes: "Owner-namespaced in this browser with a memory fallback when browser storage is unavailable; the contrast choice is distinct from OS-shell contrast.",
  },
  {
    id: "appearance.theme",
    label: "Application theme mode",
    category: "appearance",
    ownerScope: "browser-device",
    persistence: "local-storage",
    storageKey: THEME_KEY,
    schemaVersion: 1,
    crossDeviceSync: false,
    sensitivity: "ordinary",
    ownerModule: "src/lib/mind/settings-reset.ts",
    runtimeContract: "command-app theme initializer",
    notes: "Raw localStorage value drives data-theme dark/light/system; it is not owner-namespaced.",
  },
  {
    id: "appearance.failover",
    label: "Application appearance failover",
    category: "appearance",
    ownerScope: "browser-device",
    persistence: "local-storage",
    storageKey: FAILOVER_KEY,
    schemaVersion: 1,
    crossDeviceSync: false,
    sensitivity: "ordinary",
    ownerModule: "src/lib/mind/settings-reset.ts",
    runtimeContract: "resetAppearance",
    notes: "Raw localStorage value used by the existing appearance reset contract; included to avoid implying THEME_KEY is the whole reset group.",
  },
  {
    id: "os.theme",
    label: "OS shell palette",
    category: "appearance",
    ownerScope: "browser-device",
    persistence: "local-storage",
    storageKey: "adrian:os-theme",
    schemaVersion: 1,
    crossDeviceSync: false,
    sensitivity: "ordinary",
    ownerModule: "src/components/mind/os-shell-events.ts",
    runtimeContract: "readOsTheme",
    notes: "Independent obsidian/graphite/daylight palette applied to data-adrian-theme; no system mode or account namespace in this contract.",
  },
  {
    id: "os.contrast",
    label: "OS shell contrast",
    category: "accessibility",
    ownerScope: "browser-device",
    persistence: "local-storage",
    storageKey: "adrian:os-contrast",
    schemaVersion: 1,
    crossDeviceSync: false,
    sensitivity: "ordinary",
    ownerModule: "src/components/mind/os-shell-events.ts",
    runtimeContract: "hydrateOsAccessibility",
    overlaps: ["accessibility.preferences"],
    notes: "Raw localStorage value controls data-adrian-contrast and is separate from account accessibility contrast.",
  },
  {
    id: "os.motion",
    label: "OS shell motion preference",
    category: "accessibility",
    ownerScope: "browser-device",
    persistence: "local-storage",
    storageKey: "adrian:os-motion",
    schemaVersion: 1,
    crossDeviceSync: false,
    sensitivity: "ordinary",
    ownerModule: "src/components/mind/os-shell-events.ts",
    runtimeContract: "hydrateOsAccessibility",
    overlaps: ["appearance.motion"],
    notes: "Raw localStorage auto/reduce choice drives data-adrian-motion; it coexists with the application motion choice and system reduced-motion preference.",
  },
  {
    id: "appearance.motion",
    label: "Application motion choice",
    category: "accessibility",
    ownerScope: "browser-device",
    persistence: "local-storage",
    storageKey: MOTION_KEY,
    schemaVersion: 1,
    crossDeviceSync: false,
    sensitivity: "ordinary",
    ownerModule: "src/lib/mind/apple-motion.ts",
    runtimeContract: "readMotionChoice",
    overlaps: ["os.motion"],
    notes: "Raw localStorage preference used by the application motion-choice contract; not the OS-shell auto/reduce value.",
  },
  {
    id: "voice.speech-rate",
    label: "Speech rate",
    category: "voice",
    ownerScope: "browser-device",
    persistence: "local-storage",
    storageKey: SPEAK_RATE_KEY,
    schemaVersion: 1,
    crossDeviceSync: false,
    sensitivity: "ordinary",
    ownerModule: "src/lib/mind/settings-reset.ts",
    runtimeContract: "resetVoice / voice settings reader",
    notes: "Raw localStorage value included because the existing voice reset contract writes it; broader voice preferences have separate stores and are not all inventoried here.",
  },
] as const satisfies readonly SettingDefinition[];

const definitionsById: ReadonlyMap<string, SettingDefinition> = new Map<string, SettingDefinition>(SETTINGS_DEFINITIONS.map((definition) => [definition.id, definition]));

export function getSettingDefinition(id: string): SettingDefinition | undefined {
  return definitionsById.get(id);
}

export function listSettingDefinitions(category?: SettingDefinition["category"]): readonly SettingDefinition[] {
  return category ? SETTINGS_DEFINITIONS.filter((definition) => definition.category === category) : SETTINGS_DEFINITIONS;
}
