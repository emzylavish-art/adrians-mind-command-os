import assert from "node:assert/strict";
import { test } from "node:test";
import { TerminalRecoveryRegistry } from "./work-terminal-registry.ts";

test("in-flight request blocks the same owner across project views but not another owner", () => {
  const registry = new TerminalRecoveryRegistry(), lease = registry.begin("owner-a", "project-a", "test command");
  assert.ok(lease); assert.equal(registry.begin("owner-a", "project-b", "other"), null);
  assert.ok(registry.begin("owner-b", "project-b", "other"));
  assert.equal(registry.get("owner-a")?.phase, "requesting");
  assert.equal(registry.acknowledge("owner-a", lease), false);
});

test("leaving the approval view retains a token-free reference until explicitly acknowledged", () => {
  const registry = new TerminalRecoveryRegistry(), lease = registry.begin("owner", "one", "test")!;
  assert.equal(registry.approval("owner", lease, "receipt-1", true), true);
  registry.leave("owner", lease + 1); assert.equal(registry.get("owner")?.phase, "approval");
  registry.leave("owner", lease); assert.equal(registry.get("owner")?.phase, "review");
  assert.equal(registry.get("owner")?.reference, "receipt-1");
  assert.doesNotMatch(JSON.stringify(registry.get("owner")), /token/i);
  assert.equal(registry.begin("owner", "two", "test"), null);
  assert.equal(registry.acknowledge("owner", lease), true);
  assert.ok(registry.begin("owner", "two", "test"));
});

test("in-flight work cannot be acknowledged; stale leases cannot clear a new operation", () => {
  const registry = new TerminalRecoveryRegistry(), lease = registry.begin("owner", null, "test")!;
  registry.approval("owner", lease, "reference", false); assert.equal(registry.execute("owner", lease), true);
  registry.leave("owner", lease); assert.equal(registry.get("owner")?.phase, "executing");
  assert.equal(registry.acknowledge("owner", lease), false);
  assert.equal(registry.review("owner", lease, "outcome unknown"), true);
  assert.equal(registry.acknowledge("owner", lease), true);
  const next = registry.begin("owner", null, "new")!;
  assert.equal(registry.finish("owner", lease), false); assert.equal(registry.get("owner")?.lease, next);
});

test("listeners remain owner-scoped and cannot prevent state transitions", () => {
  const registry = new TerminalRecoveryRegistry(), a: string[] = [], b: string[] = [];
  const unsubscribe = registry.subscribe("a", record => a.push(record?.phase ?? "none"));
  registry.subscribe("b", record => b.push(record?.phase ?? "none"));
  registry.subscribe("a", record => { if (record) throw Error("fixture"); });
  const lease = registry.begin("a", null, "test")!; registry.review("a", lease, "unknown");
  assert.deepEqual(a, ["none", "requesting", "review"]); assert.deepEqual(b, ["none"]);
  unsubscribe(); registry.acknowledge("a", lease); assert.equal(a.at(-1), "review");
});
