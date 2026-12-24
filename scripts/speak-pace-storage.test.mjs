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

test("microphone activation save failures are reported and push-to-talk immediately mutes a live mic", () => {
  let activationFn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "chooseActivation") activationFn = node; if (!activationFn) ts.forEachChild(node, visit); } visit(file); assert.ok(activationFn);
  const js = ts.transpileModule(`const target = ${activationFn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const scenario of ["saved", "session", "settings-fail", "legacy-fail"]) {
    const data = new Map(); let notice = "", selected = "", muted = false;
    const preferenceStorage = { persistent: scenario !== "session", getItem: key => data.get(key) ?? null, setItem: (key, value) => {
      if ((scenario === "settings-fail" && key === VOICE_SETTINGS_KEY) || (scenario === "legacy-fail" && key === "adrian-speak-activation")) throw Error("storage denied");
      data.set(key, value);
    } };
    const context = { preferenceStorage, loadVoiceSettings, saveVoiceSettings, props: { live: true, onMicMute: value => { muted = value; } }, setActivation: value => { selected = value; }, setNotice: value => { notice = value; } };
    const chooseActivation = new Function(...Object.keys(context), `${js}; return target;`)(...Object.values(context));
    chooseActivation("push"); assert.equal(selected, "push"); assert.equal(muted, true);
    assert.match(notice, scenario === "saved" ? /Push to talk is saved/ : scenario === "session" ? /session only/ : /could not be fully saved/);
  }
});

test("Speak style reports persistence separately from the current selection", () => {
  let styleFn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "chooseStyle") styleFn = node; if (!styleFn) ts.forEachChild(node, visit); } visit(file); assert.ok(styleFn);
  const js = ts.transpileModule(`const target = ${styleFn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const scenario of ["saved", "session", "throws", "ignored"]) {
    const data = new Map(); let notice = "", selected = "", callback = "";
    const preferenceStorage = { persistent: scenario !== "session", getItem: key => data.get(key) ?? null, setItem: (key, value) => {
      if (scenario === "throws") throw Error("storage denied");
      if (scenario !== "ignored") data.set(key, value);
    } };
    const context = { preferenceStorage, props: { onStyle: value => { callback = value; } }, setStyle: value => { selected = value; }, setNotice: value => { notice = value; } };
    const chooseStyle = new Function(...Object.keys(context), `${js}; return target;`)(...Object.values(context));
    chooseStyle("Calm"); assert.equal(selected, "Calm"); assert.equal(callback, "Calm");
    assert.match(notice, scenario === "saved" ? /style is saved/ : scenario === "session" ? /not persistent/ : /could not be saved/);
  }
});

test("Speak settings exposes feedback while the underlying stage is hidden", () => {
  assert.match(source, /notice && !settingsOpen && <p[^>]+data-testid="speak-speech-cut"/);
  assert.match(source, /notice && <p[^>]+role="status" data-testid="speak-settings-notice"/);
});
