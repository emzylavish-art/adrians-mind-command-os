import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { CANNOT_RUN, DESKTOP_ACTIONS, HOSTED_ACTIONS, canRunApproved, canRunDesktop, exactAction, exactDesktopAction, recordingContinuesAfterTabClose } from "./owner-flow.ts";
import { recordingEndsWithDocument } from "./task-recording.ts";

describe("owner flow", () => {
  it("offers only the four hosted actions", () => {
    assert.deepEqual(HOSTED_ACTIONS.map((item) => item.id), ["file_read", "file_write", "file_delete", "terminal"]);
  });

  it("keeps EVE unable to clear the emergency stop in UI copy", () => {
    const source = readFileSync(new URL("../../components/mind/owner-flow.tsx", import.meta.url), "utf8");
    const workbench = readFileSync(new URL("../../components/mind/eve-workbench.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(source, /EVE can press Clear/i);
    assert.match(source, /EVE cannot clear it/i);
    assert.match(source, /download is not a permission Windows has granted/i);
    assert.match(workbench, /EVE cannot press or clear this/i);
  });

  it("refuses a run until that action is approved", () => {
    const decision = canRunApproved({ halted: false, approved: null, exact: exactAction("file_read") });
    assert.equal(decision.ok, false);
    assert.match(decision.message, /Approve/);
  });

  it("refuses every action while the emergency stop is on", () => {
    const decision = canRunApproved({ halted: true, approved: exactAction("file_read"), exact: exactAction("file_read") });
    assert.equal(decision.ok, false);
    assert.match(decision.message, /Emergency stop/);
  });

  it("allows a run only when the approval matches that exact action", () => {
    assert.equal(canRunApproved({ halted: false, approved: exactAction("file_write"), exact: exactAction("file_read") }).ok, false);
    assert.equal(canRunApproved({ halted: false, approved: exactAction("terminal"), exact: exactAction("terminal") }).ok, true);
    assert.equal(CANNOT_RUN.includes("Mouse movement on your PC"), true);
    assert.equal(CANNOT_RUN.includes("Keyboard input on your PC"), true);
    assert.equal(CANNOT_RUN.includes("Browser pointer on your PC"), true);
    assert.equal(CANNOT_RUN.includes("Files on your Windows PC"), true);
    assert.equal(CANNOT_RUN.includes("Microphone after the browser closes"), true);
    assert.equal(CANNOT_RUN.includes("Windows desktop software"), true);
    assert.equal(DESKTOP_ACTIONS.map((item) => item.id).includes("mouse"), true);
    assert.equal(canRunDesktop({ halted: false, paired: false, approved: exactDesktopAction("mouse"), exact: exactDesktopAction("mouse") }).ok, false);
    assert.match(canRunDesktop({ halted: false, paired: false, approved: exactDesktopAction("mouse"), exact: exactDesktopAction("mouse") }).message, /No computer is paired/);
    assert.equal(canRunDesktop({ halted: true, paired: true, approved: exactDesktopAction("keyboard"), exact: exactDesktopAction("keyboard") }).ok, false);
    assert.equal(recordingContinuesAfterTabClose(), false);
    assert.equal(recordingEndsWithDocument({ type: "pagehide" }), true);
    assert.equal(recordingEndsWithDocument({ type: "click" }), false);
  });
});
