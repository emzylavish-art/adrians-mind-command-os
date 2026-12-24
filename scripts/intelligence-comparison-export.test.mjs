import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/components/mind/intelligence-comparison-export.tsx", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
function load(overrides = {}) { const exports = {}; vm.runInNewContext(code, { exports, require, ...overrides }); return exports; }
const example = () => ({ fileId: "file", before: { key: "one", label: "First", text: "common\nold", at: "date", bytes: 3, partial: true }, after: { key: "two", label: "Second", text: "common\nnew", at: "date", bytes: 4, partial: false }, comparison: { equal: false, prefixLines: 1, suffixLines: 0, beforeFull: "old", afterFull: "new" } });

test("export contains full differing regions and explicitly omits common original text", () => {
  const api = load(), props = example(); props.comparison.beforeFull = "x".repeat(10000);
  const output = JSON.parse(api.artifactComparisonSnapshot(props));
  assert.equal(output.firstDifferingRegion.length, 10000); assert.equal(output.first.partial, true); assert.equal(output.second.partial, false);
  assert.match(output.description, /not a comparison of original files/); assert.match(output.limitations[0], /do not imply chronological/); assert.equal(JSON.stringify(output).includes("common\\nold"), false);
});

test("binding invalidates even identical changes to omitted common text or selection metadata", () => {
  const api = load(), props = example(), prior = api.artifactComparisonBinding(props);
  const identicalOutput = api.artifactComparisonSnapshot(props);
  props.before.text = "different common\nold"; props.after.text = "different common\nnew";
  assert.equal(api.artifactComparisonSnapshot(props), identicalOutput); assert.notEqual(api.artifactComparisonBinding(props), prior);
  const current = api.artifactComparisonBinding(props); props.after.key = "another"; assert.notEqual(api.artifactComparisonBinding(props), current);
});

test("download request cleans up its anchor and revokes its URL, including failures", () => {
  const calls = []; let contents;
  class FakeBlob { constructor(parts) { contents = parts[0]; } }
  const anchor = { click: () => calls.push("click"), remove: () => calls.push("remove") };
  const api = load({ Blob: FakeBlob, URL: { createObjectURL: () => "blob:fixture", revokeObjectURL: url => calls.push(url) }, document: { createElement: () => anchor, body: { appendChild: () => calls.push("append") } }, window: { setTimeout: fn => fn() } });
  assert.equal(api.requestArtifactComparisonDownload("snapshot"), true); assert.equal(contents, "snapshot"); assert.equal(anchor.download, "intelligence-text-comparison.json"); assert.deepEqual(calls, ["append", "click", "remove", "blob:fixture"]);
  const failed = load({ Blob: FakeBlob, URL: { createObjectURL: () => { throw Error("blocked"); } }, document: {}, window: {} });
  assert.equal(failed.requestArtifactComparisonDownload("snapshot"), false);
});

test("reversed and identical selections preserve chosen order without asserting chronology", () => {
  const api = load(), props = example();
  [props.before, props.after] = [props.after, props.before];
  const reversed = JSON.parse(api.artifactComparisonSnapshot(props));
  assert.equal(reversed.first.name, "Second"); assert.equal(reversed.second.name, "First");
  props.after = props.before; props.comparison = { equal: true, prefixLines: 2, suffixLines: 0, beforeFull: "", afterFull: "" };
  const identical = JSON.parse(api.artifactComparisonSnapshot(props));
  assert.equal(identical.identicalText, true); assert.equal(identical.first.selection, identical.second.selection);
  assert.match(identical.limitations[0], /do not imply chronological/);
});
