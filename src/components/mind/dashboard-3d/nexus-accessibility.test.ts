import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const root = new URL("./", import.meta.url);
const canvas = readFileSync(new URL("nexus-canvas.tsx", root), "utf8");
const nexusCss = readFileSync(new URL("nexus.css", root), "utf8");
const commandApp = readFileSync(new URL("../command-app.tsx", root), "utf8");
const shellCss = readFileSync(new URL("../gpt-shell.css", root), "utf8");

describe("Command Nexus accessible names", () => {
  it("includes each visible node label and status in its accessible name", () => {
    assert.match(canvas, /aria-label=\{n\.name\+" "\+\(n\.count!==undefined\?n\.count\+" records":stateLabels\[n\.state\]\)\+"; enter "\+n\.name\}/);
    assert.match(canvas, /<strong>\{n\.name\}<\/strong>\{\" "\}<small>/);
  });

  it("keeps camera control accessible names aligned with visible labels", () => {
    assert.match(canvas, /aria-label="Fit camera"[^>]*>[\s\S]*?Fit<\/button>/);
    assert.match(canvas, /aria-label="Auto rotation"[^>]*>[\s\S]*?Auto<\/button>/);
    assert.match(nexusCss, /button\[aria-label="Auto rotation"\]/);
  });

  it("exposes the mobile navigation dialog state on its trigger", () => {
    assert.match(commandApp, /aria-label="Open menu" aria-haspopup="dialog" aria-expanded=\{navOpen\} aria-controls="workspace-sidebar"/);
    assert.match(commandApp, /<aside id="workspace-sidebar"[\s\S]*?role=\{navOpen \? "dialog" : undefined\}/);
  });

  it("renders the account avatar initial decoratively, not as extra label text", () => {
    assert.match(commandApp, /data-initial=\{accountLabel\.slice\(0, 1\)\.toUpperCase\(\)\}/);
    assert.match(commandApp, /account-avatar-initial/);
    assert.match(shellCss, /\.account-avatar-initial::before\s*\{\s*content:\s*attr\(data-initial\);/);
  });
});
