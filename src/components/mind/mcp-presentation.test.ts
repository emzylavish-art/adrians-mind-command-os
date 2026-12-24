import assert from "node:assert/strict";
import { test } from "node:test";
import { savedMcpPresentation } from "./mcp-presentation.ts";

test("saved MCP list states never present stale rows as a current connection", () => {
  const stale = [{ state: "connected", error: "" }];
  assert.equal(savedMcpPresentation({ status: "loading" }, stale).state, "Checking");
  assert.equal(savedMcpPresentation({ status: "unauthenticated" }, stale).state, "Sign in required");
  assert.equal(savedMcpPresentation({ status: "error", message: "Could not check" }, stale).detail, "Could not check");
  assert.equal(savedMcpPresentation({ status: "ready" }, stale).state, "Saved ready");
  assert.match(savedMcpPresentation({ status: "ready" }, stale).detail, /Current reachability is not verified/);
});

test("an empty or failed saved MCP list does not claim a fresh handshake or verified absence", () => {
  const empty = savedMcpPresentation({ status: "ready" }, []);
  assert.equal(empty.state, "No ready server reported");
  assert.match(empty.detail, /list completeness are not verified/);
  const failed = savedMcpPresentation({ status: "ready" }, [{ state: "failed", error: "Review connection" }]);
  assert.equal(failed.state, "No ready server reported"); assert.equal(failed.detail, "Review connection");
  assert.match(savedMcpPresentation({ status: "ready" }, [{ state: "connected", error: "" }, { state: "connected", error: "" }]).detail, /2 saved MCP servers are/);
});
