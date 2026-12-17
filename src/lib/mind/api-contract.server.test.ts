import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchApiContract } from "./api-contract.server.ts";

describe("api-contract.server origin and size boundaries", () => {
  it("refuses unpublished URLs without invoking fetch", async () => {
    let called = false;
    const res = await fetchApiContract("https://evil.example/openapi.json", async () => {
      called = true;
      return new Response("{}");
    });
    assert.equal(res.ok, false);
    assert.equal(called, false);
  });
});
