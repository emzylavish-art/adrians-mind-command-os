import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/components/mind/command-app.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("command-app.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let expression;
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(file) === "connectedServicesRail") {
    const object = node.arguments[0];
    if (ts.isObjectLiteralExpression(object)) expression = object.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText(file) === "mcpConnected")?.initializer;
  }
  ts.forEachChild(node, visit);
}
visit(file);
assert.ok(expression, "Chat connections rail must provide MCP state");
const evaluate = new Function("mcpSavedListState", "mcpServers", `return ${expression.getText(file)};`);

test("Chat does not present stale MCP connections as live while the list is unavailable", () => {
  const connected = [{ state: "connected" }];
  assert.equal(evaluate({ status: "loading" }, connected), false);
  assert.equal(evaluate({ status: "error" }, connected), false);
  assert.equal(evaluate({ status: "unauthenticated" }, connected), false);
  assert.equal(evaluate({ status: "ready" }, connected), true);
  assert.equal(evaluate({ status: "ready" }, [{ state: "disconnected" }]), false);
  assert.equal(evaluate({ status: "ready" }, []), false);
});

test("Chat passes the list state through and exposes connection details in chat settings", () => {
  assert.match(source, /mcpListStatus:\s*mcpSavedListState\.status/);
  const pane = readFileSync(new URL("../src/components/mind/chat-pane.tsx", import.meta.url), "utf8");
  const settings = pane.slice(pane.indexOf('<details id="thread-chat-settings"'), pane.indexOf('data-testid="conversation-scroll-area"'));
  assert.match(settings, /<ChatConnectionsRail connectedServices=\{connectedServices\} systemStatus=\{systemStatus\}/);
  const styles = readFileSync(new URL("../src/components/mind/conversation-style-settings.tsx", import.meta.url), "utf8");
  assert.match(styles, /<h2 className="text-sm font-semibold">Browse built-in styles<\/h2>/);
});
