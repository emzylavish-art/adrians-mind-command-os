import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveLoginEntryView } from "./login-entry-state.ts";

describe("resolveLoginEntryView", () => {
  it("shows the sign-in form after a rejected session instead of trapping the user on the error", () => {
    assert.equal(
      resolveLoginEntryView({ isPending: false, authenticated: false, sessionError: "Session expired." }),
      "form",
    );
  });

  it("keeps the checking state while the account check is pending", () => {
    assert.equal(
      resolveLoginEntryView({ isPending: true, authenticated: false, sessionError: "Session expired." }),
      "checking",
    );
  });

  it("keeps the signed-in state for a verified account", () => {
    assert.equal(
      resolveLoginEntryView({ isPending: false, authenticated: true, sessionError: null }),
      "signed-in",
    );
  });
});
