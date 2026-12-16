import assert from "node:assert/strict";
import { test } from "node:test";
import { readWorkspaceShortcuts } from "./workspace-shortcuts.ts";
import { readInterface } from "./interface-preferences.ts";

test("shortcut recovery preserves explicit empty and saved order while dropping unusable items", () => {
  const allowed = ["command", "build", "social"];
  const defaults = ["command", "build"];
  assert.deepEqual(readWorkspaceShortcuts(null, allowed, defaults), defaults);
  assert.deepEqual(readWorkspaceShortcuts("not valid JSON", allowed, defaults), defaults);
  assert.deepEqual(readWorkspaceShortcuts("[]", allowed, defaults), []);
  assert.deepEqual(readWorkspaceShortcuts('["social", "missing", "build", "social"]', allowed, defaults), ["social", "build"]);
});

test("persisted keyboard settings reject reserved, duplicate and invalid bindings", () => {
  const raw = JSON.stringify({ sendKey: "modified", bindings: { newChat: "", branch: "Alt+P", send: "Mod+Enter", queue: "KeyQ", build: "Mod+Shift+B", settings: "Mod+Shift+B" } });
  const bindings = readInterface({ getItem: () => raw }).bindings;
  assert.equal(bindings.newChat, "");
  assert.equal(bindings.branch, "Alt+P");
  assert.equal(bindings.settings, "Mod+Shift+B");
  assert.equal(bindings.build, undefined); // The earlier registered action owns a duplicate chord.
  assert.equal(bindings.send, undefined); // Sending is governed by the dedicated send-key setting.
  assert.equal(bindings.queue, undefined); // Invalid chord syntax is discarded.
});

test("shortcut recovery never restores defaults that are no longer allowed", () => {
  const allowed = ["command", "social"];
  const defaults = ["command", "dashboard", "build"];
  assert.deepEqual(readWorkspaceShortcuts(null, allowed, defaults), ["command"]);
  assert.deepEqual(readWorkspaceShortcuts("not valid JSON", allowed, defaults), ["command"]);
  assert.deepEqual(readWorkspaceShortcuts("{}", allowed, defaults), ["command"]);
});
