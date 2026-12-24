import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { unambiguousToolReceiptIds } from "../src/components/mind/tool-activity-label.ts";

const source = readFileSync(new URL("../src/components/mind/chat-tool-review.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("review.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function declaration(name) {
  const found = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(found, `missing ${name}`);
  return found.getText(file).replace(/^export\s+/, "");
}
const code = ts.transpileModule(["toolActivityGroup", "filterToolActivity", "toolActivitySnapshot"].map(declaration).join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const { toolActivityGroup, filterToolActivity, toolActivitySnapshot } = new Function("unambiguousToolReceiptIds", `${code}; return { toolActivityGroup, filterToolActivity, toolActivitySnapshot };`)(unambiguousToolReceiptIds);
const row = (id, toolId, status, text = "", auditId = null) => ({ id, toolId, name: `Tool ${toolId}`, status, text, auditId, startedAtMs: 100, endedAtMs: status === "running" ? null : 200 });

test("status filters preserve pending, cancellation, failure, completion and unknown distinctions", () => {
  const rows = [row("1", "a", "running"), row("2", "b", "awaiting_confirmation"), row("3", "c", "timed_out"), row("4", "d", "cancelled"), row("5", "e", "completed"), row("6", "f", "new_state")];
  assert.deepEqual(rows.map(r => toolActivityGroup(r.status)), ["active", "active", "attention", "attention", "completed", "other"]);
  assert.deepEqual(filterToolActivity(rows, "", "attention").map(r => r.id), ["3", "4"]);
  assert.deepEqual(filterToolActivity(rows, "", "completed").map(r => r.id), ["5"]);
  assert.deepEqual(filterToolActivity(rows, "", "other").map(r => r.id), ["6"]);
});

test("search matches literal reported details and intersects the selected state", () => {
  const rows = [row("1", "search_notes", "failed", "Not available"), row("2", "search_notes", "completed", "Found nothing"), row("3", "read", "failed", "Search rejected")];
  assert.deepEqual(filterToolActivity(rows, " SEARCH ", "attention").map(r => r.id), ["1", "3"]);
  assert.deepEqual(filterToolActivity(rows, "nothing", "all").map(r => r.id), ["2"]);
  assert.deepEqual(filterToolActivity(rows, "[", "all"), []);
  assert.deepEqual(rows.map(r => r.id), ["1", "2", "3"], "filtering must not mutate the source");
});

test("snapshot suppresses ambiguous associations even when the other call is filtered out", () => {
  const rows = [row("1", "repeated", "failed", "sensitive detail", "receipt-a"), row("2", "repeated", "completed", "", "receipt-b"), row("3", "unique", "completed", "", "receipt-c"), row("4", "none", "running")];
  const snapshot = toolActivitySnapshot([rows[0], rows[2], rows[3]], rows, "2026-01-01T00:00:00.000Z");
  assert.equal(snapshot.records[0].receiptId, null); assert.equal(snapshot.records[0].receiptAssociation, "ambiguous");
  assert.equal(snapshot.records[1].receiptId, "receipt-c"); assert.equal(snapshot.records[1].receiptAssociation, "tool-level");
  assert.equal(snapshot.records[2].receiptAssociation, "not reported");
  assert.equal(snapshot.records[0].detail, "sensitive detail");
  assert.equal(snapshot.records.length, 3); assert.match(snapshot.description, /not a complete execution history/);
});

test("review is scoped, exposes disclosure and does not dispatch tools", () => {
  const pane = readFileSync(new URL("../src/components/mind/chat-pane.tsx", import.meta.url), "utf8");
  assert.match(pane, /<ChatToolActivity key=\{active\?\.id\} rows=\{toolTimeline\}/);
  assert.match(source, /including details that may be sensitive/);
  assert.match(source, /not a receipt or proof of success/);
  assert.match(source, /unambiguousToolReceiptIds\(rows\)/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
});
