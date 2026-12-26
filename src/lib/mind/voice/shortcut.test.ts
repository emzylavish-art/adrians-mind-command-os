import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isEditableKeyboardTarget,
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

  it("labels the mic with the shortcut", () => {
    assert.match(voiceMicAriaLabel(false, "Win"), /Start voice \(Ctrl\+Shift\+V\)/);
    assert.match(voiceMicAriaLabel(true, "MacIntel"), /Stop voice \(⌘⇧V\)/);
    assert.equal(voiceMicShortcutHint("Mac"), "⌘⇧V");
  });

  it("guards malformed events, repeat/IME, hostile targets, and non-string platform", () => {
    assert.equal(Object.isFrozen(VOICE_TOGGLE_SHORTCUT), true);
    assert.equal(matchesVoiceToggleShortcut(null as unknown as Parameters<typeof matchesVoiceToggleShortcut>[0]), false);
    assert.equal(
      matchesVoiceToggleShortcut({
        key: undefined as unknown as string,
        shiftKey: true,
        ctrlKey: true,
        metaKey: false,
      }),
      false,
    );
    assert.equal(
      matchesVoiceToggleShortcut({ key: "v", shiftKey: true, ctrlKey: true, metaKey: false, repeat: true }),
      false,
    );
    assert.equal(
      matchesVoiceToggleShortcut({ key: "v", shiftKey: true, ctrlKey: true, metaKey: false, isComposing: true }),
      false,
    );
    assert.equal(
      isEditableKeyboardTarget({ tagName: "DIV", contentEditable: "plaintext-only" } as unknown as EventTarget),
      true,
    );
    const hostileTarget = {
      get tagName() {
        throw new Error("boom");
      },
      get isContentEditable() {
        throw new Error("boom");
      },
    };
    assert.equal(isEditableKeyboardTarget(hostileTarget as unknown as EventTarget), false);
    assert.equal(voiceMicShortcutHint(null as unknown as string), "Ctrl+Shift+V");
    assert.equal(voiceMicShortcutHint(42 as unknown as string), "Ctrl+Shift+V");
  });

  it("guards hostile event getters, case-insensitive contentEditable, and non-boolean flags (Cycle 670)", () => {
    assert.equal(
      isEditableKeyboardTarget({ tagName: "DIV", contentEditable: "TRUE" } as unknown as EventTarget),
      true,
    );
    assert.equal(
      isEditableKeyboardTarget({ tagName: "DIV", contentEditable: "PlainText-Only" } as unknown as EventTarget),
      true,
    );
    const hostileEvent = {
      get key(): string {
        throw new Error("boom");
      },
      shiftKey: true,
      ctrlKey: true,
      metaKey: false,
    };
    assert.equal(
      matchesVoiceToggleShortcut(hostileEvent as unknown as Parameters<typeof matchesVoiceToggleShortcut>[0]),
      false,
    );
    assert.equal(
      matchesVoiceToggleShortcut({
        key: "v",
        shiftKey: "yes" as unknown as boolean,
        ctrlKey: true,
        metaKey: false,
      }),
      false,
    );
    assert.match(voiceMicAriaLabel("true" as unknown as boolean, "Win"), /Start voice/);
  });

  it("guards hostile closest, tagName, and isContentEditable getters without masking fallbacks (Cycle 697)", () => {
    const hostileClosest = {
      tagName: "DIV",
      get closest() {
        throw new Error("closest getter boom");
      },
    };
    assert.equal(isEditableKeyboardTarget(hostileClosest as unknown as EventTarget), false);

    const fallbackNodeName = {
      get tagName() {
        throw new Error("tagName getter boom");
      },
      nodeName: " textarea ",
    };
    assert.equal(isEditableKeyboardTarget(fallbackNodeName as unknown as EventTarget), true);

    const fallbackContentEditable = {
      tagName: "DIV",
      get isContentEditable() {
        throw new Error("isContentEditable getter boom");
      },
      contentEditable: "true",
    };
    assert.equal(isEditableKeyboardTarget(fallbackContentEditable as unknown as EventTarget), true);

    let closestReads = 0;
    const singleReadClosest = {
      tagName: "DIV",
      get closest() {
        closestReads += 1;
        return () => ({});
      },
    };
    assert.equal(isEditableKeyboardTarget(singleReadClosest as unknown as EventTarget), true);
    assert.equal(closestReads, 1);
  });

  it("single-reads tagName/nodeName and bounds oversized tag, contentEditable, key, and platform strings (Cycle 752)", () => {
    let tagReads = 0;
    const singleReadTag = {
      get tagName() {
        tagReads += 1;
        if (tagReads > 1) throw new Error("second tagName read");
        return "INPUT";
      },
    };
    assert.equal(isEditableKeyboardTarget(singleReadTag as unknown as EventTarget), true);
    assert.equal(tagReads, 1);

    let nodeReads = 0;
    const singleReadNode = {
      get tagName() {
        return undefined;
      },
      get nodeName() {
        nodeReads += 1;
        if (nodeReads > 1) throw new Error("second nodeName read");
        return "textarea";
      },
    };
    assert.equal(isEditableKeyboardTarget(singleReadNode as unknown as EventTarget), true);
    assert.equal(nodeReads, 1);

    assert.equal(
      isEditableKeyboardTarget({
        tagName: "DIV",
        contentEditable: "true" + "x".repeat(10_000),
      } as unknown as EventTarget),
      false,
    );
    assert.equal(
      matchesVoiceToggleShortcut({
        key: "v" + "x".repeat(10_000),
        shiftKey: true,
        ctrlKey: true,
        metaKey: false,
      }),
      false,
    );
    assert.equal(voiceMicShortcutHint("x".repeat(10_000) + "Mac"), "Ctrl+Shift+V");
    assert.equal(voiceMicShortcutHint("MacIntel " + "x".repeat(10_000)), "⌘⇧V");
  });
});
