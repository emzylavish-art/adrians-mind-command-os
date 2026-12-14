import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isEditableKeyboardTarget,
  keyboardPathHasOpenDialog,
  matchesVoiceToggleShortcut,
  voiceMicAriaLabel,
  voiceMicShortcutHint,
  VOICE_TOGGLE_SHORTCUT,
} from "./shortcut.ts";

describe("voice toggle shortcut", () => {
  it("matches Ctrl/Cmd+Shift+V and rejects bare V or Ctrl+K", () => {
    assert.equal(
      matchesVoiceToggleShortcut({ key: "v", shiftKey: true, ctrlKey: true, metaKey: false }),
      true,
    );
    assert.equal(
      matchesVoiceToggleShortcut({ key: "V", shiftKey: true, ctrlKey: false, metaKey: true }),
      true,
    );
    assert.equal(
      matchesVoiceToggleShortcut({ key: "v", shiftKey: false, ctrlKey: true, metaKey: false }),
      false,
    );
    assert.equal(
      matchesVoiceToggleShortcut({ key: "k", shiftKey: false, ctrlKey: true, metaKey: false }),
      false,
    );
    assert.equal(
      matchesVoiceToggleShortcut({ key: "v", shiftKey: true, ctrlKey: true, metaKey: false, altKey: true }),
      false,
    );
  });

  it("ignores editable targets", () => {
    assert.equal(isEditableKeyboardTarget(null), false);
    assert.equal(isEditableKeyboardTarget({ tagName: "DIV" } as unknown as EventTarget), false);
    assert.equal(isEditableKeyboardTarget({ tagName: "INPUT" } as unknown as EventTarget), true);
    assert.equal(isEditableKeyboardTarget({ tagName: "TEXTAREA" } as unknown as EventTarget), true);
    assert.equal(
      isEditableKeyboardTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget),
      true,
    );
    assert.equal(
      isEditableKeyboardTarget({
        tagName: "DIV",
        closest: (sel: string) => (sel.includes("input") ? {} : null),
      } as unknown as EventTarget),
      true,
    );
    assert.equal(typeof VOICE_TOGGLE_SHORTCUT.ariaKeyshortcuts, "string");
  });

  it("treats a shadow input as editable even when the event target is the host", () => {
    const host = { tagName: "DIV" };
    const field = { tagName: "TEXTAREA" };
    const event = {
      target: host,
      composedPath: () => [field, host],
    };
    assert.equal(isEditableKeyboardTarget(host as unknown as EventTarget), false);
    assert.equal(isEditableKeyboardTarget(host as unknown as EventTarget, event), true);
    const dialog = { matches: (selector: string) => selector === "dialog[open]", closest: () => null };
    assert.equal(keyboardPathHasOpenDialog({ target: host, composedPath: () => [dialog, host] }), true);
  });

  it("labels the mic with the shortcut", () => {
    assert.match(voiceMicAriaLabel(false, "Win"), /Start voice \(Ctrl\+Shift\+V\)/);
    assert.match(voiceMicAriaLabel(true, "MacIntel"), /Stop voice \(⌘⇧V\)/);
    assert.equal(voiceMicShortcutHint("Mac"), "⌘⇧V");
  });
});
