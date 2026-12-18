import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { branchHostedGit, createHostedTerminalApproval, restoreHostedCheckpoint, runHostedTerminal } from "./shell.server.ts";

describe("hosted shell hardening", () => {
  it("rejects flag-like and .lock branch names", async () => {
    const flag = await branchHostedGit("-orphan");
    assert.equal(flag.ok, false);
    const lock = await branchHostedGit("topic.lock");
    assert.equal(lock.ok, false);
    const dots = await branchHostedGit("a..b");
    assert.equal(dots.ok, false);
  });

  it("refuses mismatched or wrong-length approval tokens without executing", async () => {
    const approval = createHostedTerminalApproval("echo should-not-run");
    const short = await runHostedTerminal({ id: approval.id, token: "bad", command: approval.command });
    assert.equal(short.ok, false);
    const mismatch = await runHostedTerminal({ id: approval.id, token: "0".repeat(approval.token.length), command: approval.command });
    assert.equal(mismatch.ok, false);
  });

  it("rejects traversal and invalid checkpoint identifiers", () => {
    assert.equal(restoreHostedCheckpoint("../etc"), false);
    assert.equal(restoreHostedCheckpoint("not-a-timestamp!"), false);
  });
});
