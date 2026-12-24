import assert from "node:assert/strict";
import { test } from "node:test";
import { GitRecoveryRegistry } from "./work-git-registry.ts";

test("owner-scoped pending mutation blocks replacement and survives view subscriptions", () => {
  const registry = new GitRecoveryRegistry(); const lease = registry.begin("owner", "project", "git-commit");
  assert.ok(lease); assert.equal(registry.begin("owner", "other", "git-branch"), null);
  const received: string[] = []; const unmount = registry.subscribe("owner", record => received.push(record?.phase ?? "none")); unmount();
  registry.subscribe("owner", record => received.push(record?.phase ?? "none"));
  assert.deepEqual(received, ["pending", "pending"]); assert.equal(registry.acknowledge("owner", lease), false);
  assert.ok(registry.begin("different-owner", null, "git-init"));
});

test("unconfirmed outcomes remain blocked until explicit acknowledgement and stale leases cannot clear them", () => {
  const registry = new GitRecoveryRegistry(); const lease = registry.begin("owner", null, "git-branch")!;
  assert.equal(registry.review("owner", lease, "check history"), true);
  assert.equal(registry.finish("owner", lease), false); assert.equal(registry.acknowledge("owner", lease + 1), false);
  assert.equal(registry.begin("owner", null, "git-init"), null); assert.equal(registry.acknowledge("owner", lease), true);
  const next = registry.begin("owner", null, "git-init")!; assert.notEqual(next, lease); assert.equal(registry.review("owner", lease, "stale"), false);
  assert.equal(registry.finish("owner", next), true); assert.equal(registry.get("owner"), null);
});

test("observer failures cannot interrupt the Git mutation guard", () => {
  const registry = new GitRecoveryRegistry(); registry.subscribe("owner", value => { if (value) throw Error("view failed"); });
  const lease = registry.begin("owner", null, "git-init")!; assert.ok(lease);
  assert.equal(registry.begin("owner", null, "git-commit"), null); assert.equal(registry.finish("owner", lease), true);
});
