import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runAuthorizedSavedRead, runSavedRead } from "./saved-connector-read.server.ts";

describe("saved-connector-read.server authorization boundaries", () => {
  it("fails closed when owner id is blank or execution is disallowed", async () => {
    const blank = await runAuthorizedSavedRead("   ", { kind: "connections", query: "" });
    assert.equal(blank.ok, false);
    let listed = false;
    const halted = await runSavedRead(
      { kind: "connections", query: "" },
      { allowed: async () => false, list: async () => { listed = true; return []; }, run: async () => ({ ok: true, text: "ok" }) },
    );
    assert.equal(halted.ok, false);
    assert.equal(listed, false);
  });

  it("withholds late results if access flips off after dispatch without retrying", async () => {
    let checks = 0;
    let calls = 0;
    const result = await runSavedRead(
      { kind: "http", name: "Demo", args: {} },
      {
        allowed: async () => { checks++; return checks <= 3; },
        list: async () => [{
          id: "c1",
          label: "Demo",
          kind: "http",
          method: "GET",
          enabled: true,
          revision: "rev-1",
          baseUrl: "https://api.example.com",
          authMode: "none",
          hasCredential: false,
          operations: [{ name: "read_item", compatible: true, method: "GET", path: "/items", description: "Read", readOnly: true, parameters: [] }],
        }] as never,
        run: async () => { calls++; return { ok: true, text: "secret-payload" }; },
      },
    );
    assert.equal(result.ok, false);
    assert.doesNotMatch(result.text, /secret-payload/);
    assert.equal(calls, 1);
  });
});
