import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/components/mind/speak-transcript.tsx", import.meta.url), "utf8");
const stage = readFileSync(new URL("../src/components/mind/speak-stage.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("speak-transcript.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function compile(name, context) {
  let fn;
  function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === name) fn = node; if (!fn) ts.forEachChild(node, visit); }
  visit(file); assert.ok(fn, `${name} exists`);
  const text = name === "formatSpeakExcerpt" ? fn.getText(file).replace(/^export /, "") : fn.getText(file);
  const js = ts.transpileModule(`${text}; return ${name};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(context), js)(...Object.values(context));
}

test("Speak exports only the two supplied current excerpts", () => {
  const format = compile("formatSpeakExcerpt", {});
  assert.equal(format("Question", "Answer"), "You: Question\nAdrian: Answer");
  assert.equal(format(undefined, "Answer"), "Adrian: Answer");
  assert.equal(format("Question", undefined), "You: Question");
  assert.equal(format(undefined, undefined), "");
  assert.match(source, /not a complete call history/); assert.match(stage, /<SpeakTranscript heard=\{props\.heard\} answer=\{reply \|\| props\.spoken\}/);
  assert.match(source, /readOnly value=\{text\}/);
});

function copyFixture(clipboard, clipboardWrite = { pending: false }) {
  let state = null, copying = false; const flight = { current: false }, mounted = { current: true }, request = { current: 0 };
  const ctx = { text: "You: hello", navigator: { clipboard }, clipboardWrite, request, flight, mounted, setCopying: value => { copying = value; }, setStatus: value => { state = value; } };
  return { run: compile("copyExcerpt", ctx), ctx, get state() { return state; }, get copying() { return copying; } };
}

test("clipboard failure leaves a manual-copy fallback and never claims success", async () => {
  for (const clipboard of [undefined, { writeText() { throw Error("denied"); } }, { writeText: async () => { throw Error("denied"); } }]) {
    const f = copyFixture(clipboard); await f.run(); assert.equal(f.state.kind, "error"); assert.match(f.state.message, /copy it manually/); assert.equal(f.copying, false);
  }
  let failure; const ctx = { text: "hello", navigator: { get clipboard() { throw Error("blocked"); } }, clipboardWrite: { pending: false }, flight: { current: false }, setStatus: value => { failure = value; } };
  await compile("copyExcerpt", ctx)(); assert.equal(failure.kind, "error"); assert.match(failure.message, /copy it manually/);
});

test("copies are serialized, retain their snapshot and ignore completion after unmount", async () => {
  let resolve, written = []; const f = copyFixture({ writeText: value => { written.push(value); return new Promise(r => { resolve = r; }); } });
  const pending = f.run(); assert.equal(f.copying, true); await f.run(); assert.deepEqual(written, ["You: hello"]);
  resolve(); await pending; assert.deepEqual(f.state, { kind: "copied", text: "You: hello" }); assert.equal(f.copying, false);
  const next = f.run(); f.ctx.mounted.current = false; f.ctx.request.current++; resolve(); await next; assert.equal(f.state, null);
  assert.match(source, /An earlier excerpt was copied/);
});

test("a remounted transcript cannot issue a newer copy while an earlier copy is pending", async () => {
  let resolve, calls = 0; const lease = { pending: false };
  const clipboard = { writeText: () => { calls++; return new Promise(r => { resolve = r; }); } };
  const first = copyFixture(clipboard, lease), second = copyFixture(clipboard, lease);
  const pending = first.run(); first.ctx.mounted.current = false; first.ctx.request.current++;
  await second.run(); assert.equal(calls, 1); assert.match(second.state.message, /earlier copy is still pending/);
  resolve(); await pending; assert.equal(lease.pending, false);
  const retry = second.run(); assert.equal(calls, 2); resolve(); await retry; assert.equal(second.state.kind, "copied");
});

test("download is explicit and reports a request rather than a confirmed save", () => {
  const calls = [], statuses = [], link = { click: () => calls.push("click"), remove: () => calls.push("remove") };
  const ctx = { text: "Adrian: answer", Blob, URL: { createObjectURL: () => "blob:fixture", revokeObjectURL: url => calls.push(url) }, document: { createElement: () => link, body: { appendChild: () => calls.push("append") } }, window: { setTimeout: callback => callback() }, setStatus: value => statuses.push(value) };
  compile("downloadExcerpt", ctx)(); assert.deepEqual(calls, ["append", "click", "remove", "blob:fixture"]); assert.equal(link.download, "speak-excerpt.txt"); assert.deepEqual(statuses[0], { kind: "download", text: "Adrian: answer" });
  assert.match(source, /Download requested\. Check your browser downloads/);
});
