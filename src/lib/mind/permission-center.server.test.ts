import assert from "node:assert/strict";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  loadPermissionCenter,
  mutatePermissionCenter,
  recordPermissionCenterEvent,
  setPermissionCenterDirectory,
} from "./permission-center.server.ts";

let tempDirs: string[] = [];
function makeTemp(): string {
  const dir = mkdtempSync(join(tmpdir(), "perm-center-srv-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  setPermissionCenterDirectory(null);
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs = [];
});

describe("permission center server store and unified gate", () => {
  it("refuses EVE on approve, deny, revoke, limit, and emergency stop controls", async () => {
    const store = makeTemp();
    setPermissionCenterDirectory(store);
    let halted = false;
    const deps = {
      readHalt: async () => (halted ? "on" as const : "off" as const),
      setHalt: async (_owner: string, on: boolean) => { halted = on; return { ok: true as const, halted: on }; },
    };

    const req = await mutatePermissionCenter("dev-user", { action: "request", requester: "eve", permissionAction: "file_read", target: "proof.txt" }, deps);
    assert.equal(req.ok, true);
    assert.ok(req.record);

    for (const body of [
      { action: "approve", actor: "eve", id: req.record.id, exactAction: req.record.exactAction },
      { action: "deny", actor: "eve", id: req.record.id },
      { action: "revoke", actor: "eve", id: req.record.id },
      { action: "limit", actor: "eve", id: req.record.id, limit: { maxUses: 1 } },
      { action: "stop", actor: "eve", on: true },
      { action: "stop", actor: "eve", on: false },
    ]) {
      const res = await mutatePermissionCenter("dev-user", body, deps);
      assert.equal(res.ok, false);
      assert.equal(res.status, 403);
      assert.match(res.error ?? "", /EVE cannot/);
    }
    assert.equal(halted, false);
  });

  it("proves a denied action does nothing and approved exact hosted actions execute", async () => {
    const store = makeTemp();
    const workspace = makeTemp();
    setPermissionCenterDirectory(store);
    let halted = false;
    const deps = {
      readHalt: async () => (halted ? "on" as const : "off" as const),
      setHalt: async (_owner: string, on: boolean) => { halted = on; return { ok: true as const, halted: on }; },
      hostedRoot: workspace,
      hostedFileOp: async (body: { operation?: unknown; path?: unknown; content?: unknown }) => {
        if (body.operation === "write") {
          const { writeFileSync } = await import("node:fs");
          writeFileSync(join(workspace, String(body.path)), String(body.content), "utf8");
          return Response.json({ ok: true, path: body.path, revision: "rev-1" });
        }
        if (body.operation === "read") {
          const { readFileSync } = await import("node:fs");
          return Response.json({ ok: true, path: body.path, content: readFileSync(join(workspace, String(body.path)), "utf8"), revision: "rev-1" });
        }
        if (body.operation === "delete") {
          rmSync(join(workspace, String(body.path)));
          return Response.json({ ok: true, path: body.path });
        }
        return Response.json({ ok: false }, { status: 400 });
      },
      createTerminalApproval: (command: string) => ({ id: "term-1", token: "tok-1", command, hosted: true as const, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
      runTerminal: async () => ({ ok: true, text: "hosted-ok" }),
    };

    // Denied write never touches disk.
    const deniedReq = await mutatePermissionCenter("dev-user", { action: "request", requester: "build-engine", permissionAction: "file_write", target: "denied.txt" }, deps);
    const denied = await mutatePermissionCenter("dev-user", { action: "deny", actor: "owner", id: deniedReq.record!.id }, deps);
    assert.equal(denied.ok, true);
    const ranDenied = await mutatePermissionCenter("dev-user", { action: "execute", actor: "owner", id: deniedReq.record!.id, exactAction: deniedReq.record!.exactAction }, deps);
    assert.equal(ranDenied.ok, false);
    assert.equal(ranDenied.ran, false);
    assert.equal(existsSync(join(workspace, "denied.txt")), false);

    // Approved exact write -> read -> delete -> terminal all execute through the same gate.
    const writeReq = await mutatePermissionCenter("dev-user", { action: "request", requester: "build-engine", permissionAction: "file_write", target: "proof.txt" }, deps);
    assert.equal((await mutatePermissionCenter("dev-user", { action: "approve", actor: "owner", id: writeReq.record!.id, exactAction: writeReq.record!.exactAction }, deps)).ok, true);
    const ranWrite = await mutatePermissionCenter("dev-user", { action: "execute", actor: "owner", id: writeReq.record!.id, exactAction: writeReq.record!.exactAction, content: "hello-unified\n" }, deps);
    assert.equal(ranWrite.ok, true);
    assert.equal(ranWrite.ran, true);
    assert.equal(existsSync(join(workspace, "proof.txt")), true);

    const readReq = await mutatePermissionCenter("dev-user", { action: "request", requester: "build-engine", permissionAction: "file_read", target: "proof.txt" }, deps);
    await mutatePermissionCenter("dev-user", { action: "approve", actor: "owner", id: readReq.record!.id, exactAction: readReq.record!.exactAction }, deps);
    const ranRead = await mutatePermissionCenter("dev-user", { action: "execute", actor: "owner", id: readReq.record!.id, exactAction: readReq.record!.exactAction }, deps);
    assert.equal(ranRead.ok, true);
    assert.equal((ranRead.result as { content?: string }).content, "hello-unified\n");

    const termReq = await mutatePermissionCenter("dev-user", { action: "request", requester: "build-engine", permissionAction: "terminal", target: "printf hosted-ok" }, deps);
    await mutatePermissionCenter("dev-user", { action: "approve", actor: "owner", id: termReq.record!.id, exactAction: termReq.record!.exactAction }, deps);
    const ranTerm = await mutatePermissionCenter("dev-user", { action: "execute", actor: "owner", id: termReq.record!.id, exactAction: termReq.record!.exactAction }, deps);
    assert.equal(ranTerm.ok, true);
    assert.equal((ranTerm.result as { text?: string }).text, "hosted-ok");

    // Emergency stop refuses even approved actions.
    await mutatePermissionCenter("dev-user", { action: "stop", actor: "owner", on: true }, deps);
    const stoppedRun = await mutatePermissionCenter("dev-user", { action: "execute", actor: "owner", id: readReq.record!.id, exactAction: readReq.record!.exactAction }, deps);
    assert.equal(stoppedRun.ok, false);
    assert.equal(stoppedRun.ran, false);
    assert.match(stoppedRun.error ?? "", /Emergency stop/);

    // Mouse stays refused and Windows grant stays false.
    await mutatePermissionCenter("dev-user", { action: "stop", actor: "owner", on: false }, deps);
    const mouseReq = await mutatePermissionCenter("dev-user", { action: "request", requester: "eve", permissionAction: "pc_mouse", target: "move 0,0" }, deps);
    const mouseApprove = await mutatePermissionCenter("dev-user", { action: "approve", actor: "owner", id: mouseReq.record!.id, exactAction: mouseReq.record!.exactAction }, deps);
    assert.equal(mouseApprove.ok, false);
    assert.equal(mouseApprove.status, 403);
    assert.match(mouseApprove.error ?? "", /Windows has not granted/);

    // Cross-system event recorder persists per owner with isolation.
    await recordPermissionCenterEvent("dev-user", { requester: "ai-hub", action: "provider_key", target: "save OpenAI", kind: "approved", actor: "owner", detail: "Key encrypted." }, deps);
    const devState = await loadPermissionCenter("dev-user", deps);
    const otherState = await loadPermissionCenter("other-user", deps);
    assert.ok(devState.state.records.some((r) => r.requester === "ai-hub"));
    assert.equal(otherState.state.records.length, 0);
    assert.ok(devState.state.records.every((r) => r.windowsPermissionGranted === false));
  });
});
