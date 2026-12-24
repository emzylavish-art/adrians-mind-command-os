import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/components/mind/chat-pane.tsx", import.meta.url), "utf8");
const hookSource = readFileSync(new URL("../src/components/mind/use-chat-reply-copy.ts", import.meta.url), "utf8");
const file = ts.createSourceFile("use-chat-reply-copy.ts", hookSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
let node;
function visit(child) { if (ts.isFunctionDeclaration(child) && child.name?.text === "copyReply") node = child; ts.forEachChild(child, visit); }
visit(file); assert.ok(node);
const code = ts.transpileModule(node.getText(file), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function fixture(clipboard) {
  const scope = { current: { chatId: "a", request: 0 } }; let copied, error;
  const copy = new Function("copyScope", "copyFlight", "setCopiedReply", "setCopyError", "navigator", `${code}; return copyReply;`)(scope, { current: false }, (v) => { copied = v; }, (v) => { error = v; }, { clipboard });
  return { copy, scope, get copied() { return copied; }, get error() { return error; } };
}

test("copy reports missing and rejected clipboard without claiming success", async () => {
  for (const [clipboard, message] of [[undefined, "Clipboard is unavailable"], [{ writeText: () => { throw new Error("denied"); } }, "Copy failed"], [{ writeText: async () => { throw new Error("denied"); } }, "Copy failed"]]) {
    const f = fixture(clipboard); await f.copy("x", "partial", "unfinished");
    assert.equal(f.copied, null); assert.ok(f.error.startsWith(message));
  }
});

test("partial and full copies identify only the actual copied text", async () => {
  const written = []; const f = fixture({ writeText: async (text) => { written.push(text); } });
  await f.copy("x", "partial", "unfinished"); assert.deepEqual(f.copied, { id: "x", kind: "partial" });
  await f.copy("x", "message", "finished"); assert.deepEqual(f.copied, { id: "x", kind: "message" });
  assert.deepEqual(written, ["unfinished", "finished"]); assert.equal(f.error, null);
  assert.match(source, /copiedReply\.kind === "partial" \? "Copied incomplete response"/);
  assert.match(source, /copiedReply\.kind === "message" \? "Copied"/);
});

test("pending copies are serialized and old-chat results are ignored", async () => {
  const resolves = []; const f = fixture({ writeText: () => new Promise((resolve) => resolves.push(resolve)) });
  const first = f.copy("x", "partial", "first"); await f.copy("x", "message", "second");
  assert.equal(resolves.length, 1); assert.match(f.error, /still in progress/);
  resolves[0](); await first; assert.deepEqual(f.copied, { id: "x", kind: "partial" }); assert.equal(f.error, null);
  const oldChat = f.copy("x", "partial", "old"); f.scope.current = { chatId: "b", request: 0 };
  resolves[1](); await oldChat; assert.equal(f.copied, null);
  const next = f.copy("y", "message", "new"); resolves[2](); await next;
  assert.deepEqual(f.copied, { id: "y", kind: "message" });
});

test("owner remount and hook cleanup suppress old clipboard feedback", async () => {
  const app = readFileSync(new URL("../src/components/mind/command-app.tsx", import.meta.url), "utf8");
  assert.match(app, /<ChatPane\s+key=\{JSON\.stringify\(\[draftOwner\]\)\}/);
  let effect; function visitEffect(child) { if (ts.isCallExpression(child) && child.expression.getText(file) === "useEffect" && child.arguments[1]?.getText(file) === "[chatId]") effect = child.arguments[0]; ts.forEachChild(child, visitEffect); }
  visitEffect(file); assert.ok(effect);
  const effectJs = ts.transpileModule(`const target = ${effect.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let resolve; const f = fixture({ writeText: () => new Promise((r) => { resolve = r; }) });
  const cleanup = new Function("copyScope", "setCopiedReply", "setCopyError", `${effectJs}; return target;`)(f.scope, () => {}, () => {})();
  const pending = f.copy("x", "partial", "old owner"); cleanup(); resolve(); await pending;
  assert.equal(f.copied, null); assert.equal(f.error, null);
});
