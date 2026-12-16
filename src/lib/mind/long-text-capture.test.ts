import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAX_DOCUMENT_TEXT_CHARS } from "./knowledge-limits.ts";
import { LONG_TEXT_PASTE_THRESHOLD, captureLongText, stageLongTextPaste, captureAndStageLongTextPaste, asCodeBlock, printableTextHtml } from "./long-text-capture.ts";

describe("long text capture", () => {
  it("keeps ordinary pastes in the composer", () => {
    assert.equal(captureLongText("x".repeat(LONG_TEXT_PASTE_THRESHOLD)).ok, false);
  });

  it("captures long Unicode text exactly without trimming", () => {
    const source = "  Prompt 🚀\n" + "very long ".repeat(900) + "\n  ";
    const result = captureLongText(source, new Date("2026-12-15T12:00:00.000Z"));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.file.text, source);
    assert.equal(result.file.name, "pasted-prompt-2026-12-15T12-00-00-000Z.txt");
  });

  it("accepts the documented maximum and rejects larger content without truncation", () => {
    assert.equal(captureLongText("x".repeat(MAX_DOCUMENT_TEXT_CHARS)).ok, true);
    const rejected = captureLongText("x".repeat(MAX_DOCUMENT_TEXT_CHARS + 1));
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.match(rejected.error, /Nothing was truncated/);
  });

  it("stages a paste once and never replaces an existing attachment", () => {
    const source = "prompt ".repeat(1200);
    const staged = stageLongTextPaste(source, false);
    assert.equal(staged.ok, true);
    if (!staged.ok) return;
    assert.equal(staged.file.text, source);
    assert.match(staged.notice, /preserved as a staged file/);
    const blocked = stageLongTextPaste(source, true);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.match(blocked.error, /new paste remains in the composer/);
  });

  it("updates composer state only after a successful lossless capture", () => {
    const source = "large prompt ".repeat(900);
    const state: { file: { name: string; text: string } | null } = { file: null };
    let error: string | null = null;
    let notice: string | null = null;
    const captured = captureAndStageLongTextPaste(source, null, value => { state.file = value; }, value => { error = value; }, value => { notice = value; });
    assert.equal(captured, true);
    assert.equal(state.file?.text, source);
    assert.equal(error, null);
    assert.match(notice ?? "", /characters as pasted-prompt/);
    const second = captureAndStageLongTextPaste(source, state.file, value => { state.file = value; }, value => { error = value; }, value => { notice = value; });
    assert.equal(second, false);
    assert.equal(state.file?.text, source);
    assert.match(error ?? "", /new paste remains in the composer/);
  });

  it("uses a safe code fence when the source already contains backticks", () => {
    const result = asCodeBlock("before\n```\ninside");
    assert.match(result, /^````text\n/);
    assert.ok(result.endsWith("\n````"));
    assert.ok(result.includes("```\ninside"));
  });

  it("escapes markup while preserving printable text and line breaks", () => {
    const html = printableTextHtml("<script>alert('x')</script>\nsecond line", "Prompt <one>");
    assert.ok(!html.includes("<script>"));
    assert.ok(html.includes("&lt;script&gt;"));
    assert.ok(html.includes("&lt;one&gt;"));
    assert.ok(html.includes("second line"));
  });
});
