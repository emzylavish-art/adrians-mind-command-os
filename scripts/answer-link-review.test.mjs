import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/components/mind/answer-link-review.tsx", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const exports = {};
vm.runInNewContext(code, { exports, URL, require, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } } });

test("link review displays normalized host and omits credentials and private query data", () => {
  const result = exports.reviewAnswerLink(["http://alice:secret@xn--e1awd7f.example:8080/path?token=private#fragment", "Trusted label"]);
  assert.equal(result.host, "xn--e1awd7f.example:8080");
  assert.equal(result.destination, "http://xn--e1awd7f.example:8080/path");
  assert.equal(result.insecure, true); assert.equal(result.credentials, true); assert.equal(result.hasQuery, true); assert.equal(result.hasFragment, true);
  assert.doesNotMatch(result.destination, /alice|secret|private|fragment/);
});

test("invalid destinations and unsupported schemes cannot be opened", () => {
  for (const value of ["https://", "https://[invalid", "javascript:alert(1)", "mailto:user@example.invalid"]) assert.equal(exports.reviewAnswerLink([value, "label"]).destination, null);
  assert.equal(exports.reviewAnswerLink(["https://EXAMPLE.invalid:443/a", "label"]).destination, "https://example.invalid/a");
});

test("actual review renders hosts, warnings and no credential-bearing anchors without network", () => {
  const html = renderToStaticMarkup(React.createElement(exports.AnswerLinkReview, { links: [["https://good.invalid/path?token=hidden", "Different label"], ["http://user:password@bad.invalid/x", "Unsafe"], ["https://", "Broken"]] }));
  assert.match(html, /good\.invalid/); assert.match(html, /Different label/); assert.match(html, /Insecure HTTP/); assert.match(html, /contains credentials/); assert.match(html, /could not be parsed/);
  assert.doesNotMatch(html, /user:password/);
  assert.match(html, /href="https:\/\/good\.invalid\/path\?token=hidden"/);
  assert.equal(exports.reviewAnswerLink(["https://user:secret@site.invalid/?token=hidden", "https://user:secret@site.invalid/?token=hidden"]).label, "https://site.invalid/");
});

test("browser handoff only intercepts unmodified primary clicks when an activity surface exists", () => {
  const calls = []; const surface = { querySelector: () => true, dispatchEvent: event => calls.push(event) };
  const event = { currentTarget: { closest: () => surface }, button: 0, preventDefault: () => calls.push("prevent") };
  exports.handoffAnswerLink(event, "https://example.invalid/a");
  assert.equal(calls[0], "prevent"); assert.equal(calls[1].type, "adrian:browser-handoff"); assert.equal(calls[1].detail.href, "https://example.invalid/a");
  for (const override of [{ ctrlKey: true }, { button: 1 }, { defaultPrevented: true }, { currentTarget: { closest: () => null } }]) { calls.length = 0; exports.handoffAnswerLink({ ...event, ...override }, "https://example.invalid/a"); assert.equal(calls.length, 0); }
});

test("observed-condition filters do not silently label unflagged URLs safe", () => {
  const plain = exports.reviewAnswerLink(["https://example.invalid/", "Example"]);
  const risky = exports.reviewAnswerLink(["http://a:b@other.invalid/", "Other"]);
  const invalid = exports.reviewAnswerLink(["https://", "Invalid"]);
  assert.equal(exports.matchesLinkFilter(plain, "all"), true);
  assert.equal(exports.matchesLinkFilter(plain, "insecure"), false);
  assert.equal(exports.matchesLinkFilter(risky, "insecure"), true);
  assert.equal(exports.matchesLinkFilter(risky, "credentials"), true);
  assert.equal(exports.matchesLinkFilter(invalid, "unavailable"), true);
});
