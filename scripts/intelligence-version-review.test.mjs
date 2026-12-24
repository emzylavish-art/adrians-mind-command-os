import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/components/mind/intelligence-version-review.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const exports = {}; vm.runInNewContext(compiled, { exports, require: name => name === "./intelligence-comparison-export" ? { IntelligenceComparisonExport: () => null } : require(name), Date });
const fixture = () => ({ id: "file", name: "Report.pdf", text: "heading\nnew\nend", bytes: 20, createdAt: "2026-01-01", updatedAt: "2026-01-02", versions: [{ versionId: "old", name: "Original.pdf", text: "heading\nold\nend", at: "2026-01-01", bytes: 19, partial: true }] });

test("version choices include current and saved text without mutating the artifact", () => {
  const file = fixture(), original = JSON.stringify(file), result = exports.artifactTextVersions(file);
  assert.equal(result.length, 2); assert.equal(result[0].text, file.text); assert.equal(result[1].text, file.versions[0].text);
  assert.equal(result[1].partial, true); assert.notEqual(result[0].key, result[1].key); assert.equal(JSON.stringify(file), original);
  file.versions.push({ ...file.versions[0] }); assert.equal(exports.artifactTextVersions(file), null);
});

test("comparison reports bounded contiguous changed regions and does not claim a semantic diff", () => {
  const result = exports.compareArtifactText("heading\nold\nend", "heading\nnew\nend");
  assert.equal(result.equal, false); assert.equal(result.prefixLines, 1); assert.equal(result.suffixLines, 1); assert.equal(result.before, "old"); assert.equal(result.after, "new");
  assert.equal(exports.compareArtifactText("same", "same").equal, true);
  const large = exports.compareArtifactText("x".repeat(10000), "replacement"); assert.equal(large.before.length, 8000); assert.equal(large.beforeTruncated, true); assert.equal(large.afterTruncated, false);
  const insertion = exports.compareArtifactText("a\nb", "a\nnew\nb"); assert.equal(insertion.beforeLines, 0); assert.equal(insertion.after, "new");
});

test("actual review labels partial and truncated text without claiming original-file comparison", () => {
  const file = fixture(); file.versions[0].text = "x".repeat(10000);
  const html = renderToStaticMarkup(React.createElement(exports.IntelligenceVersionReview, { file }));
  assert.match(html, /First selection/); assert.match(html, /Second selection/);
  assert.doesNotMatch(html, /Earlier selection|Later selection/);
  assert.match(html, /Partial extracted text/); assert.match(html, /at least one|At least one/); assert.match(html, /truncated/); assert.match(html, /does not restore a version/);
  assert.doesNotMatch(html, /Restore as a new version/);
  file.versions.push({ ...file.versions[0] });
  assert.match(renderToStaticMarkup(React.createElement(exports.IntelligenceVersionReview, { file })), /identifiers are ambiguous/);
});
