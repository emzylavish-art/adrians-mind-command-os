import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import { toolActivityLabel } from "../src/components/mind/tool-activity-label.ts";
const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/components/mind/chat-rail-panels.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("chat-rail-panels.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let component;
function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "ChatRailStatusDetails") component = node; if (!component) ts.forEachChild(node, visit); }
visit(file); assert.ok(component);
const code = ts.transpileModule(`export ${component.getText(file)}`, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
const exports = {}; new Function("require", "exports", code)(require, exports);
const { renderToStaticMarkup } = require("react-dom/server");
const React = require("react");

test("finished activity progress does not suggest failed steps succeeded", () => {
  const html = renderToStaticMarkup(React.createElement(exports.ChatRailStatusDetails, { agentActivity: { label: "Notion", live: false, percent: 100, total: 1, step: 1, detail: "failed: Not connected" }, recentTasks: [] }));
  assert.match(html, /Progress counts finished steps, including unsuccessful ones/);
  assert.match(html, /bg-muted/);
  assert.doesNotMatch(html, /bg-ok/);
});

test("activity badge uses the timeline's actual pending and terminal statuses", () => {
  const chat = readFileSync(new URL("../src/components/mind/chat-pane.tsx", import.meta.url), "utf8");
  assert.match(chat, /toolTimeline\.length \? toolActivityLabel\(toolTimeline\.map\(\(row\) => row\.status\)\) : "Idle"/);
  assert.equal(toolActivityLabel(["awaiting_confirmation"]), "Tools awaiting confirmation");
  assert.equal(toolActivityLabel(["queued"]), "Tools queued");
  assert.equal(toolActivityLabel(["failed"]), "Tool activity needs attention");
  assert.equal(toolActivityLabel(["cancelled"]), "Tool activity stopped");
});

test("long recent-task results remain readable in a keyboard-scrollable rail", () => {
  const html = renderToStaticMarkup(React.createElement(exports.ChatRailStatusDetails, {
    agentActivity: { label: "Idle", live: false, percent: 0, total: 0, step: 0, detail: "No tools are running." },
    recentTasks: [{ id: "1", label: "long-action-name", result: "unbroken".repeat(100) }],
  }));
  assert.match(html, /aria-label="Recent workspace activity results"/);
  assert.match(html, /Recent audit entries across this workspace, not just this chat/);
  assert.match(html, /tabindex="0"/);
  assert.match(html, /overflow-y-auto/);
  assert.match(html, /\[overflow-wrap:anywhere\]/);
  assert.match(html, /long-action-name/);
  assert.match(html, /unbrokenunbroken/);
  assert.doesNotMatch(html, /truncate|shrink-0/);
});

test("connections rail keeps MCP check and failure states visible without showing unverified placeholder services", () => {
  let rail; function visitRail(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "ChatConnectionsRail") rail = node; if (!rail) ts.forEachChild(node, visitRail); } visitRail(file); assert.ok(rail);
  const js = ts.transpileModule(`export ${rail.getText(file)}`, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const output = {}; new Function("require", "exports", js)(require, output);
  for (const state of ["Checking saved servers", "Status unavailable", "Sign in to check", "No ready server reported", "Saved ready; reachability unverified"]) {
    const html = renderToStaticMarkup(React.createElement(output.ChatConnectionsRail, { connectedServices: [{name:"MCP",state,tone:"muted"},{name:"Gmail",state:"Not connected",tone:"danger"}], systemStatus: {rows:[]} }));
    assert.match(html, /<summary>Connections<\/summary>/); assert.ok(html.includes(state)); assert.doesNotMatch(html, /Gmail|Not connected/);
  }
});

test("chat settings exposes the activity disclosure and prevents audit evidence line-clamping", () => {
  const pane = readFileSync(new URL("../src/components/mind/chat-pane.tsx", import.meta.url), "utf8");
  const settings = pane.slice(pane.indexOf('<details id="thread-chat-settings"'), pane.indexOf('data-testid="conversation-scroll-area"'));
  assert.match(settings, /Tool and workspace activity/);
  assert.match(settings, /<ChatRailStatusDetails agentActivity=\{agentActivity\} recentTasks=\{recentTasks\}/);
  const css = readFileSync(new URL("../src/components/mind/gpt-shell.css", import.meta.url), "utf8");
  assert.match(css, /\.rail-pack \[data-testid="chat-activity-detail"\] \.text-xs\s*\{[^}]*-webkit-line-clamp:\s*unset;[^}]*overflow:\s*visible/s);
});

test("connections rail exposes Notion setup and unavailable states without a green live claim", () => {
  let rail; function visitRail(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "ChatConnectionsRail") rail = node; if (!rail) ts.forEachChild(node, visitRail); } visitRail(file); assert.ok(rail);
  const js = ts.transpileModule(`export ${rail.getText(file)}`, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const output = {}; new Function("require", "exports", js)(require, output);
  for (const state of ["Setup reported; access unverified", "Status unavailable", "Disconnected", "Not configured"]) {
    const html = renderToStaticMarkup(React.createElement(output.ChatConnectionsRail, { connectedServices: [{ name: "Notion", state, tone: "muted" }], systemStatus: { rows: [] } }));
    assert.match(html, /Notion/); assert.ok(html.includes(state)); assert.doesNotMatch(html, /text-ok|>Connected</);
  }
});
