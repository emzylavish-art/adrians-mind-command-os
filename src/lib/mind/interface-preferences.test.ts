import assert from "node:assert/strict";
import test from "node:test";
import { bindingConflict, chord, defaultPrefs, isValidShortcutBinding, KEY_COMMANDS, readInterface, resetKeyboardPreferences } from "./interface-preferences.ts";

test("keyboard command registry exposes platform defaults and context", () => {
  const command = KEY_COMMANDS.find(item => item.id === "scheduleCentre");
  assert.equal(command?.windowsDefault, "Alt+Shift+S");
  assert.equal(command?.macDefault, "⌥⇧S");
  assert.equal(command?.context, "Global");
  assert.equal(defaultPrefs.bindings.commandPalette, "Mod+K");
});

test("shortcut recorder normalizes arrows and plus/minus keys", () => {
  assert.equal(chord({ key: "ArrowLeft", code: "ArrowLeft", ctrlKey: false, metaKey: false, altKey: true, shiftKey: true }), "Alt+Shift+ArrowLeft");
  assert.equal(chord({ key: "+", code: "Equal", ctrlKey: false, metaKey: false, altKey: true, shiftKey: true }), "Alt+Shift+Plus");
  assert.equal(chord({ key: "_", code: "Minus", ctrlKey: false, metaKey: false, altKey: true, shiftKey: true }), "Alt+Shift+Minus");
  assert.equal(isValidShortcutBinding("Alt+Shift+ArrowRight"), true);
  assert.equal(isValidShortcutBinding("Mod+N"), true);
});

test("browser and operating-system shortcuts cannot be reassigned", () => {
  assert.match(bindingConflict("newChat", "Mod+N", defaultPrefs), /reserved/i);
  assert.match(bindingConflict("fontIncrease", "Mod+Shift+V", defaultPrefs), /reserved/i);
});

test("interface settings load defaults and account-specific overrides", () => {
  const defaults = readInterface({ getItem: () => null });
  assert.equal(defaults.bindings.scheduleCentre, "Alt+Shift+S");
  const stored = readInterface({ getItem: () => JSON.stringify({ sendKey: "modified", bindings: { commandPalette: "Alt+Shift+K", scheduleCentre: "" } }) });
  assert.equal(stored.sendKey, "modified");
  assert.equal(stored.bindings.commandPalette, "Alt+Shift+K");
  assert.equal(stored.bindings.scheduleCentre, "");
});

test("resetting keyboard settings preserves appearance and startup preferences", () => {
  const current = readInterface({ getItem: () => JSON.stringify({
    appearance: { accent: "#123456", foreground: "#ffffff", background: "#000000", font: "Serif" },
    defaultLandingPage: "research", sendKey: "modified",
    bindings: { commandPalette: "Alt+Shift+K", scheduleCentre: "" },
  }) });
  const reset = resetKeyboardPreferences(current);
  assert.equal(reset.defaultLandingPage, "research");
  assert.deepEqual(reset.appearance, current.appearance);
  assert.equal(reset.sendKey, "enter");
  assert.equal(reset.bindings.commandPalette, defaultPrefs.bindings.commandPalette);
  assert.equal(reset.bindings.scheduleCentre, defaultPrefs.bindings.scheduleCentre);
});

test("default landing page is validated and persisted with interface preferences", () => {
  assert.equal(readInterface({ getItem: () => null }).defaultLandingPage, "command");
  const stored = readInterface({ getItem: () => JSON.stringify({ defaultLandingPage: "research" }) });
  assert.equal(stored.defaultLandingPage, "research");
  const invalid = readInterface({ getItem: () => JSON.stringify({ defaultLandingPage: "unregistered-route" }) });
  assert.equal(invalid.defaultLandingPage, "command");
});
