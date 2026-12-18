import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ResourceDispatchBlocked, externalResourceCall, resourceBlockedResult } from "./external-resource-call.server.ts";

describe("external-resource-call.server fail-closed guarantees", () => {
  it("maps ResourceDispatchBlocked messages directly and conceals unexpected internal errors", () => {
    const blocked = resourceBlockedResult(new ResourceDispatchBlocked("Account Free-only policy blocks this route. The provider was not contacted."));
    assert.deepEqual(blocked, {
      ok: false,
      code: "resource_policy",
      status: 403,
      dispatched: false,
      error: "Account Free-only policy blocks this route. The provider was not contacted.",
    });

    const unexpected = resourceBlockedResult(new Error("pg connection string password leaked"));
    assert.equal(unexpected.status, 403);
    assert.equal(unexpected.dispatched, false);
    assert.doesNotMatch(unexpected.error, /password/);
  });

  it("never invokes run() when authorization fails closed on blank owner", async () => {
    let called = false;
    const res = await externalResourceCall(
      { owner: "   ", provider: "xai", model: "grok-4.7" },
      async () => { called = true; return { ok: true }; },
    );
    assert.equal(res.ok, false);
    assert.equal("dispatched" in res && res.dispatched, false);
    assert.equal(called, false);
  });
});
