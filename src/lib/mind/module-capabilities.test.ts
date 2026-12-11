import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createModuleCapabilityRegistry, type CapabilityRegistration, type ExecutableCapability } from "./module-capabilities.ts";

function readCapability(id = "mcp_gmail_list_messages"): ExecutableCapability {
  return {
    id,
    module: "integrations",
    operation: "list_messages",
    label: "Gmail",
    description: "List inbox messages",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
    outputSchema: { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" } }, required: ["ok", "text"] },
    permission: "read_only",
    readiness: "ready",
    sideEffects: [],
    connectionRevision: "connection-revision-1",
    operationRevision: "operation-revision-1",
    execute: async (args) => ({ ok: true, text: String(args.query) }),
  };
}

describe("module capability registry", () => {
  it("keeps public metadata alongside the exact callable read-only executor", async () => {
    const registry = createModuleCapabilityRegistry([readCapability()]);
    const [publicEntry] = registry.list({ module: "integrations" });
    assert.equal(publicEntry.id, "mcp_gmail_list_messages");
    assert.equal(publicEntry.permission, "read_only");
    assert.equal(publicEntry.readiness, "ready");
    assert.deepEqual(publicEntry.sideEffects, []);
    assert.equal("execute" in publicEntry, false);
    assert.equal("connectionRevision" in publicEntry, true);

    const [tool] = registry.agentTools();
    assert.equal(tool.name, publicEntry.id);
    assert.deepEqual(tool.capability.sideEffects, []);
    assert.deepEqual(await tool.run({ query: "unread" }, new AbortController().signal), { ok: true, text: "unread" });
  });

  it("does not expose writes to a model but retains their explicit review state", () => {
    const write: CapabilityRegistration = {
      ...readCapability("notion.append_page"),
      module: "integrations",
      operation: "append_page",
      label: "Notion",
      permission: "requires_confirmation",
      readiness: "requires_confirmation",
      sideEffects: ["external_page_write"],
    };
    const planned: CapabilityRegistration = {
      ...readCapability("browser.session"),
      module: "browser",
      operation: "session",
      label: "Browser",
      permission: "device_control",
      readiness: "planned",
      sideEffects: ["browser_navigation"],
      connectionRevision: undefined,
      operationRevision: undefined,
    };
    const registry = createModuleCapabilityRegistry([readCapability(), write, planned]);
    assert.deepEqual(registry.agentTools().map(tool => tool.name), ["mcp_gmail_list_messages"]);
    const listedWrite = registry.list().find(item => item.id === "notion.append_page");
    assert.equal(listedWrite?.permission, "requires_confirmation");
    assert.equal(listedWrite?.readiness, "requires_confirmation");
    assert.deepEqual(listedWrite?.sideEffects, ["external_page_write"]);
    const listedPlanned = registry.list().find(item => item.id === "browser.session");
    assert.equal(listedPlanned?.readiness, "planned");
    assert.equal(listedPlanned?.permission, "device_control");
    assert.equal(registry.agentTools().some(tool => tool.name === "browser.session"), false);
  });

  it("rejects duplicate ids, false read-only declarations and unreviewed ready integrations", () => {
    const capability = readCapability();
    assert.throws(() => createModuleCapabilityRegistry([capability, capability]), /Duplicate capability id/);
    assert.throws(() => createModuleCapabilityRegistry([{ ...capability, sideEffects: ["external_write"] }]), /cannot declare side effects/);
    assert.throws(() => createModuleCapabilityRegistry([{
      ...capability,
      connectionRevision: undefined,
      operationRevision: undefined,
    }]), /requires current connection and operation revisions/);
    assert.throws(() => createModuleCapabilityRegistry([{
      ...capability,
      execute: undefined,
    }]), /requires an executable handler/);
  });
});
