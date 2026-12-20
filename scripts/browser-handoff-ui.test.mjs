import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/components/mind/browser-activity.tsx", import.meta.url), "utf8");

test("browser handoff reports permission and popup failures without inventing a receipt", async () => {
  const ts = await import("typescript");
  const file = ts.createSourceFile("browser-activity.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn;
  function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "openWebsite") fn = node; if (!fn) ts.forEachChild(node, visit); }
  visit(file); assert.ok(fn);
  const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const scenario of ["permission-error", "identity-error", "popup-error", "requested"]) {
    const notices = [], saved = [], pending = [], opened = [];
    const context = {
      halted: false, owner: "owner", address: "https://example.com/", localStorage: {},
      websiteOpening: () => { if (scenario === "permission-error") throw new Error("storage unavailable"); return { url: new URL("https://example.com/") }; },
      window: { open: () => { opened.push(true); if (scenario === "popup-error") throw new Error("blocked"); return null; } },
      crypto: { randomUUID: () => { if (scenario === "identity-error") throw new Error("unavailable"); return "fixture"; } }, setWebsiteNotice: (value) => notices.push(value), setAddress: () => {},
      setPending: (value) => pending.push(value), saveRow: (value) => { saved.push(value); },
    };
    const open = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
    open();
    if (scenario === "requested") {
      assert.equal(saved[0].outcome, "requested");
      assert.equal(pending[0].origin, "https://example.com");
    } else {
      assert.equal(saved.length, 0); assert.equal(pending.length, 0);
      assert.equal(opened.length, scenario === "popup-error" ? 1 : 0);
      assert.match(notices.at(-1), scenario === "permission-error" ? /permissions could not be verified/ : scenario === "identity-error" ? /could not prepare/ : /could not open/);
    }
  }
});
