import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyGithubIdentityResult, checkGithubIdentity, interpretGithubIdentity } from "./github-identity.ts";

describe("GitHub identity status", () => {
  it("treats a refused identity as a reconnect, not a saved connection", () => {
    const stored = { state: "connected", detail: "Connected to GitHub." };
    const next = applyGithubIdentityResult(stored, interpretGithubIdentity(401));
    assert.equal(next.state, "not_connected");
    assert.match(next.detail, /Reconnect GitHub/);
    assert.equal(next.recovery?.status, "reconnect_required");
    assert.equal(applyGithubIdentityResult(stored, interpretGithubIdentity(200)).state, "connected");
  });

  it("does not drop a saved grant when GitHub cannot be reached", async () => {
    const stored = { state: "connected", detail: "Connected to GitHub." };
    const checked = await checkGithubIdentity("secret", async () => { throw new Error("network"); });
    const next = applyGithubIdentityResult(stored, checked);
    assert.equal(next.state, "connected");
    assert.match(next.detail, /could not be confirmed/);
    assert.equal(JSON.stringify(next).includes("secret"), false);
  });
});
