import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../src/components/mind/code-ide.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("code-ide.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let parser, effect;
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === "debuggerCapability") parser = node;
  if (ts.isCallExpression(node) && node.expression.getText(file) === "useEffect" && node.getText(file).includes('action: "capabilities"')) effect = node.arguments[0];
  ts.forEachChild(node, visit);
}
visit(file); assert.ok(parser); assert.ok(effect);
const compile = (code) => ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const parse = new Function(`${compile(parser.getText(file))}; return debuggerCapability;`)();
const effectJs = compile(`const target = ${effect.getText(file)};`);
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test("debug capability rejects untrusted failure and malformed status bodies", () => {
  assert.equal(parse("a", 0, 200, { ok: true, debug: true, reason: "Available" }).debug, true);
  assert.equal(parse("a", 0, 200, { ok: true, debug: false, reason: "Not configured" }).status, "reported");
  assert.equal(parse("a", 0, 401, { ok: false }).status, "sign-in");
  for (const [status, body] of [[503, { ok: true, debug: true, reason: "Available" }], [403, {}], [200, { ok: true, debug: true, reason: {} }], [200, { ok: true, debug: "true", reason: "Available" }], [200, null]]) {
    const result = parse("a", 0, status, body); assert.equal(result.status, "unavailable"); assert.equal(result.debug, false); assert.match(result.reason, /could not be verified/);
  }
});

test("debug capability request is owner-bound and ignores stale owner results", async () => {
  let resolve, state, sent; const held = new Promise(r => { resolve = r; });
  const capabilityScope = { current: { owner: "a", generation: 0 } };
  const context = { props: { ownerId: "a" }, capabilityScope, debuggerCapability: parse, fetch: (_url, options) => { sent = JSON.parse(options.body); return held; }, setDebugCapability: (value) => { state = typeof value === "function" ? value(state) : value; } };
  const run = new Function(...Object.keys(context), `${effectJs}; return target;`)(...Object.values(context));
  const cleanup = run(); assert.deepEqual(sent, { action: "capabilities", expectedOwnerId: "a" }); assert.equal(state.status, "checking");
  capabilityScope.current = { owner: "b", generation: 1 }; resolve({ status: 200, json: async () => ({ ok: true, debug: true, reason: "Available" }) }); await flush();
  assert.equal(state.status, "checking"); assert.equal(state.debug, false); cleanup();
  assert.match(source, /debugCapability\.generation === capabilityScope\.current\.generation/);
  assert.match(source, /visibleDebugCapability\.status === "unavailable" && <button[^>]+onClick=\{\(\) => setDebugCheckAttempt/);
});

test("retry can change an unconfirmed check into a reported capability", async () => {
  let state, response = { status: 503, json: async () => ({ ok: true, debug: true, reason: "misleading" }) }; const scope = { current: { owner: "a", generation: 0 } };
  const context = { props: { ownerId: "a" }, capabilityScope: scope, debuggerCapability: parse, fetch: async () => response, setDebugCapability: (value) => { state = typeof value === "function" ? value(state) : value; } };
  const run = new Function(...Object.keys(context), `${effectJs}; return target;`)(...Object.values(context));
  const cleanup = run(); await flush(); assert.equal(state.status, "unavailable"); assert.equal(state.debug, false); cleanup();
  response = { status: 200, json: async () => ({ ok: true, debug: false, reason: "No isolated runtime" }) };
  run(); assert.equal(state.status, "checking"); await flush(); assert.equal(state.status, "reported"); assert.equal(state.reason, "No isolated runtime");
});

test("queued capability state updater rechecks owner generation before applying", async () => {
  let state, queued; const scope = { current: { owner: "a", generation: 0 } };
  const context = { props: { ownerId: "a" }, capabilityScope: scope, debuggerCapability: parse, fetch: async () => ({ status: 200, json: async () => ({ ok: true, debug: true, reason: "Available" }) }), setDebugCapability: (value) => { if (typeof value === "function") queued = value; else state = value; } };
  new Function(...Object.keys(context), `${effectJs}; return target;`)(...Object.values(context))(); await flush(); assert.equal(typeof queued, "function");
  scope.current = { owner: "a", generation: 2 }; state = queued(state); assert.equal(state.status, "checking"); assert.equal(state.debug, false);
});
