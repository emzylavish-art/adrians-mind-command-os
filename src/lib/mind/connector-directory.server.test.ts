import assert from "node:assert/strict";
import test from "node:test";
import { fetchPublicRegistryPage } from "./connector-directory.server.ts";
test("server directory fetch preserves the source cursor and never sends account credentials", async () => {
  const result = await fetchPublicRegistryPage("calendar", "opaque&x=1", async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://registry.modelcontextprotocol.io");
    assert.equal(url.searchParams.get("version"), "latest");
    assert.equal(url.searchParams.get("cursor"), "opaque&x=1");
    assert.equal(new Headers(init?.headers).has("authorization"), false);
    assert.equal(init?.redirect, "error");
    return Response.json({ servers: [{ server: { name: "com.publisher/calendar", title: "Calendar", description: "Schedule access" }, _meta: { "io.modelcontextprotocol.registry/official": { status: "active", isLatest: true } } }], metadata: { nextCursor: "next" } });
  });
  assert.equal(result.ok, true);
  if (result.ok) { assert.equal(result.items[0].id, "com.publisher/calendar"); assert.equal(result.cursor, "next"); }
});
test("invalid short search and oversized upstream response fail closed", async () => {
  assert.equal((await fetchPublicRegistryPage("ab", "", async () => { throw Error("must not call"); })).ok, false);
  const result = await fetchPublicRegistryPage("calendar", "", async () => new Response("x".repeat(2_000_001)));
  assert.equal(result.ok, false);
});
