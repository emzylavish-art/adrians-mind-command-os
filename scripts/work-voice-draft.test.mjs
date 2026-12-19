import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/components/mind/build-workspace.tsx", import.meta.url), "utf8");
test("a hosted voice transcript cannot silently replace an existing coding task", () => {
  const start = source.indexOf('if (runtimeChoice && runtimeChoice === companion.hostedBuild?.id) {', source.indexOf('async function submitVoice()'));
  const end = source.indexOf('    const instructions =', start);
  assert.ok(start >= 0 && end > start);
  const hosted = source.slice(start, end);
  assert.match(hosted, /if \(prompt\.trim\(\)\) \{ setNotice\("Your current Coding task was kept\.[^"]*"\); return; \}/);
  assert.match(hosted, /setPrompt\(transcript\.trim\(\)\)/);
  assert.ok(hosted.indexOf('if (prompt.trim())') < hosted.indexOf('setPrompt(transcript.trim())'));
});

test("Build read aloud distinguishes missing results and reports its playback limit", () => {
  const start = source.indexOf('  function speakResult() {');
  const end = source.indexOf('\n  return (', start);
  assert.ok(start >= 0 && end > start);
  const speech = source.slice(start, end);
  assert.match(speech, /if \(!text\.trim\(\)\).*There is no Build result to read yet/);
  assert.match(speech, /text\.slice\(0, 1_000\)/);
  assert.match(speech, /text\.length > 1_000 \? "Starting browser speech for the first 1,000 characters/);
  assert.match(speech, /utterance\.onerror/);
  assert.match(speech, /readSavedSpeechPace\(preferenceStorage\)/);
});

test("Build read aloud reports empty, truncated, and failed playback states", async () => {
  const ts = await import("typescript");
  const { readSavedSpeechPace } = await import("../src/lib/mind/voice/stage-routing.ts");
  const file = ts.createSourceFile("build-workspace.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let node;
  function visit(current) {
    if (ts.isFunctionDeclaration(current) && current.name?.text === "speakResult") node = current;
    if (!node) ts.forEachChild(current, visit);
  }
  visit(file);
  assert.ok(node);
  const code = ts.transpileModule(`const target = ${node.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const notices = [];
  const utterances = [];
  const fakeWindow = { speechSynthesis: { cancel() {}, speak(item) { utterances.push(item); } }, dispatchEvent() {} };
  function Utterance(text) { this.text = text; }
  const generation = { current: 0 };
  function mount(text) {
    return new Function("assistantText", "job", "window", "SpeechSynthesisUtterance", "Event", "preferenceStorage", "readSavedSpeechPace", "mounted", "buildSpeechGeneration", "setNotice", `${code}; return target;`)(text, null, fakeWindow, Utterance, Event, { getItem: () => "brisk" }, readSavedSpeechPace, { current: true }, generation, (value) => notices.push(value));
  }
  mount("")();
  assert.equal(notices.at(-1), "There is no Build result to read yet.");
  mount("x".repeat(1001))();
  assert.equal(utterances[0].text.length, 1000);
  assert.equal(utterances[0].rate, 1.15);
  assert.match(notices.at(-1), /first 1,000 characters/);
  mount("new result")();
  utterances[0].onerror();
  assert.match(notices.at(-1), /Starting browser speech for the Build result/);
  utterances[1].onerror();
  assert.match(notices.at(-1), /did not finish/);
});
