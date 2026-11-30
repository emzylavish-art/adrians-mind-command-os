import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSystemTopology } from "./system-topology.ts";

test("empty source creates only an explicitly unverified workspace hub", () => {
  const graph = buildSystemTopology([], []);
  assert.equal(graph.nodes.length, 1);
  assert.equal(graph.links.length, 0);
});
test("saved grants do not become green runtime claims; distinct sources have unique node ids", () => {
  const graph = buildSystemTopology([
    { id: "notion", label: "Notion page access", state: "unverified", basis: "unmeasured", lastVerifiedAt: null, detail: "Not measured" },
    { id: "storage", label: "Saved workspace", state: "observed", basis: "readiness", lastVerifiedAt: "2026-11-30T08:00:00Z", detail: "Read succeeded" },
  ], [
    { id: "notion", name: "Notion", section: "connected", detail: "Workspace", status: "Authorization saved" },
    { id: "notion", name: "Duplicate", section: "connected", detail: "", status: "Authorization saved" },
    { id: "custom", name: "Custom", section: "tools", detail: "", status: "Last check passed" },
  ], ["Notion"]);
  assert.equal(graph.nodes.length, 6);
  assert.equal(graph.links.length, 5);
  assert.equal(graph.nodes.find(n => n.id === "connection:notion")?.color, "#60a5fa");
  assert.equal(graph.nodes.find(n => n.id === "connection:custom")?.lastVerifiedAt, null);
  assert.equal(graph.nodes.find(n => n.id === "runtime:notion")?.status, "Unverified");
  assert.equal(graph.nodes.find(n => n.id === "runtime:storage")?.color, "#34d399");
  assert.equal(graph.nodes.find(n => n.id === "source:Notion")?.status, "Source unavailable");
  assert.ok(graph.links.every(l => l.source === "system" && graph.nodes.some(n => n.id === l.target)));
});
test("Notion workspace links target the existing manager and disabled entries remain warnings", () => {
  const graph = buildSystemTopology([], [{ id: "notion/workspace", section: "connected", name: "Notion", detail: "", status: "Disabled" }]);
  assert.equal(graph.nodes[1].href, "/?section=connected#connection-notion");
  assert.equal(graph.nodes[1].color, "#f59e0b");
});

test("saved model provider metadata is not current inference proof; missing keys require attention", () => {
  const graph = buildSystemTopology([], [{ id: "provider/openai", section: "connected", name: "OpenAI", detail: "Selected model: gpt", status: "Key missing" }]);
  assert.equal(graph.nodes[1].color, "#f59e0b");
  assert.equal(graph.nodes[1].href, "/?section=connected#owner-api-connect");
  assert.equal(graph.nodes[1].lastVerifiedAt, null);
});
