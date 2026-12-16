import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  WINDOWS_PERMISSION_NOT_GRANTED,
  approvePermission,
  authorizeAndRun,
  createPermissionCenterState,
  denyPermission,
  limitPermission,
  parsePermissionCenter,
  requestPermission,
  revokePermission,
  serializePermissionCenter,
  setEmergencyStop,
} from "./permission-center.ts";

describe("Permission Center (Roadmap §1 & Trust Boundary)", () => {
  it("records who asked, what they want, exact approval, stop state, and Windows not granted", () => {
    const initial = createPermissionCenterState({ emergencyStopOn: false });
    const req = requestPermission(initial, { requester: "build-engine", action: "file_read", target: "owner-flow-demo.txt" });
    assert.equal(req.record.requester, "build-engine");
    assert.equal(req.record.exactAction, "file_read owner-flow-demo.txt");
    assert.equal(req.record.approvedExactAction, null);
    assert.equal(req.record.emergencyStopOnAtRequest, false);
    assert.equal(req.record.windowsPermissionGranted, false);
    assert.equal(req.record.windowsStatusNote, WINDOWS_PERMISSION_NOT_GRANTED);
  });

  it("proves a denied action does nothing and an approved exact hosted action runs", async () => {
    let deniedRuns = 0;
    let approvedRuns = 0;
    let state = createPermissionCenterState();

    const deniedReq = requestPermission(state, { requester: "eve", action: "file_write", target: "secret.txt" });
    const denied = denyPermission(deniedReq.state, { id: deniedReq.record.id, actor: "owner" });
    assert.equal(denied.ok, true);
    state = denied.state;
    const deniedRun = await authorizeAndRun(state, { id: deniedReq.record.id, exactAction: deniedReq.record.exactAction }, () => {
      deniedRuns += 1;
      return "should-not-run";
    });
    assert.equal(deniedRun.ran, false);
    assert.equal(deniedRuns, 0);
    state = deniedRun.state;

    const hostedReq = requestPermission(state, { requester: "build-engine", action: "file_read", target: "owner-flow-demo.txt" });
    const approved = approvePermission(hostedReq.state, {
      id: hostedReq.record.id,
      actor: "owner",
      exactAction: "file_read owner-flow-demo.txt",
    });
    assert.equal(approved.ok, true);
    state = approved.state;

    const mismatch = await authorizeAndRun(state, { id: hostedReq.record.id, exactAction: "file_write owner-flow-demo.txt" }, () => {
      approvedRuns += 1;
    });
    assert.equal(mismatch.ran, false);
    assert.equal(approvedRuns, 0);

    const ran = await authorizeAndRun(mismatch.state, { id: hostedReq.record.id, exactAction: "file_read owner-flow-demo.txt" }, () => {
      approvedRuns += 1;
      return "hosted-read-ok";
    });
    assert.equal(ran.ran, true);
    assert.equal(ran.value, "hosted-read-ok");
    assert.equal(approvedRuns, 1);
  });

  it("supports revoke and limits (maxUses, readOnly, scope, expiry)", async () => {
    let state = createPermissionCenterState();
    const req = requestPermission(state, { requester: "build-engine", action: "file_read", target: "docs/note.md" });
    const limited = limitPermission(req.state, {
      id: req.record.id,
      actor: "owner",
      limit: { maxUses: 1, readOnly: true, scope: "docs/", expiresAt: "2099-01-01T00:00:00.000Z" },
    });
    assert.equal(limited.ok, true);
    state = limited.state;

    const first = await authorizeAndRun(state, { id: req.record.id, exactAction: req.record.exactAction }, () => "ok");
    assert.equal(first.ran, true);
    const second = await authorizeAndRun(first.state, { id: req.record.id, exactAction: req.record.exactAction }, () => "nope");
    assert.equal(second.ran, false);

    const revoked = revokePermission(second.state, { id: req.record.id, actor: "owner" });
    assert.equal(revoked.ok, true);
    const afterRevoke = await authorizeAndRun(revoked.state, { id: req.record.id, exactAction: req.record.exactAction }, () => "nope");
    assert.equal(afterRevoke.ran, false);

    const mutating = requestPermission(afterRevoke.state, { requester: "build-engine", action: "file_write", target: "docs/note.md" });
    const roLimit = limitPermission(mutating.state, { id: mutating.record.id, actor: "owner", limit: { readOnly: true } });
    assert.equal(roLimit.ok, true);
    const blockedWrite = await authorizeAndRun(roLimit.state, { id: mutating.record.id, exactAction: mutating.record.exactAction }, () => "nope");
    assert.equal(blockedWrite.ran, false);
  });

  it("prevents EVE from approving, denying, revoking, limiting, or touching the emergency stop", () => {
    const req = requestPermission(createPermissionCenterState(), { requester: "eve", action: "terminal", target: "printf ok" });
    assert.equal(approvePermission(req.state, { id: req.record.id, actor: "eve", exactAction: req.record.exactAction }).ok, false);
    assert.equal(denyPermission(req.state, { id: req.record.id, actor: "eve" }).ok, false);
    assert.equal(revokePermission(req.state, { id: req.record.id, actor: "eve" }).ok, false);
    assert.equal(limitPermission(req.state, { id: req.record.id, actor: "eve", limit: { maxUses: 1 } }).ok, false);
    assert.equal(setEmergencyStop(req.state, { on: true, actor: "eve" }).ok, false);
    assert.equal(setEmergencyStop(req.state, { on: false, actor: "eve" }).ok, false);
  });

  it("blocks approve and execution during emergency stop and refuses Windows desktop actions", async () => {
    const state = createPermissionCenterState();
    const readReq = requestPermission(state, { requester: "build-engine", action: "file_read", target: "a.txt" });
    const approved = approvePermission(readReq.state, { id: readReq.record.id, actor: "owner", exactAction: readReq.record.exactAction });
    assert.equal(approved.ok, true);
    const stopped = setEmergencyStop(approved.state, { on: true, actor: "owner" });
    assert.equal(stopped.ok, true);
    const blocked = await authorizeAndRun(stopped.state, { id: readReq.record.id, exactAction: readReq.record.exactAction }, () => "nope");
    assert.equal(blocked.ran, false);
    assert.match(blocked.reason, /Emergency stop/);

    const clear = setEmergencyStop(blocked.state, { on: false, actor: "owner" });
    assert.equal(clear.ok, true);
    for (const action of ["pc_mouse", "pc_keyboard", "pc_screen", "pc_browser", "background_mic"] as const) {
      const pcReq = requestPermission(clear.state, { requester: "eve", action, target: "default" });
      const attempt = approvePermission(pcReq.state, { id: pcReq.record.id, actor: "owner", exactAction: pcReq.record.exactAction });
      assert.equal(attempt.ok, false);
      assert.match(attempt.reason, /Windows has not granted/);
    }
  });

  it("never hydrates spoofed windowsPermissionGranted from storage", () => {
    const req = requestPermission(createPermissionCenterState(), { requester: "build-engine", action: "file_read", target: "a.txt" });
    const forged = JSON.parse(serializePermissionCenter(req.state));
    forged.records[0].windowsPermissionGranted = true;
    const restored = parsePermissionCenter(JSON.stringify(forged));
    assert.equal(restored.records[0].windowsPermissionGranted, false);
    assert.equal(restored.records[0].windowsStatusNote, WINDOWS_PERMISSION_NOT_GRANTED);
  });
});
