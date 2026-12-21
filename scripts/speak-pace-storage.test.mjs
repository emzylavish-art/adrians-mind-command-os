import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { loadVoiceSettings, saveVoiceSettings, VOICE_SETTINGS_KEY } from "../src/lib/mind/voice/settings.ts";
const source = readFileSync(new URL("../src/components/mind/speak-stage.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("speak-stage.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "chooseRate") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
const code = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

test("Speak pace never claims persistent success when either setting cannot be saved", () => {
  for (const scenario of ["saved", "session", "primary-fails", "secondary-fails"]) {
    const data = new Map(); let notice = "", selected = "";
    const preferenceStorage = { persistent: scenario !== "session", getItem: key => data.get(key) ?? null, setItem: (key, value) => {
      if ((scenario === "primary-fails" && key === "adrian-speak-rate") || (scenario === "secondary-fails" && key === VOICE_SETTINGS_KEY)) throw Error("storage denied");
      data.set(key, value);
    } };
    const context = { preferenceStorage, loadVoiceSettings, saveVoiceSettings, setRate: value => { selected = value; }, setNotice: value => { notice = value; } };
    const chooseRate = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
    chooseRate("brisk"); assert.equal(selected, "brisk");
    assert.match(notice, scenario === "saved" ? /pace is saved/ : scenario === "session" ? /not persistent/ : /could not be fully saved/);
    if (scenario.endsWith("fails")) assert.doesNotMatch(notice, /pace is saved/);
  }
});
