import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const source = readFileSync(new URL("./command-app.tsx", import.meta.url), "utf8");
const styles = readFileSync(new URL("../../styles.css", import.meta.url), "utf8");

describe("command palette search accessibility", () => {
  it("does not expose popup state or controls on a plain search textbox", () => {
    const start = source.indexOf('placeholder="Search or jump…"');
    assert.notEqual(start, -1);
    const input = source.slice(source.lastIndexOf("<input", start), source.indexOf("/>", start));
    assert.doesNotMatch(input, /aria-expanded/);
    assert.match(input, /aria-describedby="command-palette-help"/);
  });
  it("keeps inactive mobile navigation labels readable in the light theme", () => {
    assert.match(styles, /nav\.fixed\.inset-x-0\.bottom-0\.z-30\.flex\.border-t\.border-line\.bg-surface > button \{[\s\S]*?color: var\(--color-muted\) !important;/);
    assert.match(styles, /nav\.fixed\.inset-x-0\.bottom-0\.z-30\.flex\[aria-label="Primary"\] > button \{[\s\S]*?color: var\(--color-muted\) !important;/);
  });
  it("explains how keyboard users reach the suggestion buttons", () => {
    assert.match(source, /id="command-palette-help" className="sr-only"/);
    assert.match(source, /Use Tab to move to a suggestion\./);
  });
});