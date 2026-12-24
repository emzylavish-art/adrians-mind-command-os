import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/components/mind/build-workspace.tsx", import.meta.url), "utf8");
test("a hosted voice transcript cannot silently replace an existing coding task", () => {
  const start = source.indexOf('if (runtimeChoice === "hosted"', source.indexOf('async function submitVoice()'));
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
  const code = ts.transpileModule(`const props = {}; const target = ${node.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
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

test("voice submission prevents concurrent dispatch and reports ambiguous outcomes", async () => {
  const ts = await import("typescript");
  const file = ts.createSourceFile("build-workspace.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let node;
  function visit(current) {
    if (ts.isFunctionDeclaration(current) && current.name?.text === "submitVoice") node = current;
    if (!node) ts.forEachChild(current, visit);
  }
  visit(file); assert.ok(node);
  const code = ts.transpileModule(`const target = ${node.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let resolveRequest, rejectRequest, calls = 0;
  let pendingRequest = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
  const notices = [], jobs = [], busy = [];
  const flight = { current: false }, owner = { current: "owner" }, scope = { current: "project" };
  const context = { props: { freeOnly: false, halted: false, ownerId: "owner" }, branch: "", transcript: "my transcript", runtimeChoice: "paired", companion: {}, prompt: "existing", setPrompt: () => assert.fail("draft was replaced"), setNotice: (value) => notices.push(value), draftKey: "project", mounted: { current: true }, planOwner: owner, currentDraftKey: scope, voiceSubmitFlight: flight, setVoiceSubmitting: (value) => busy.push(value), projects: [], cwd: "", fetch: () => { calls++; return pendingRequest; }, pollSequence: { current: 0 }, setJob: (job) => jobs.push(job), setResultSource: () => {}, localStorage: { setItem() {} }, lastJobKey: "fixture" };
  const submit = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
  const first = submit(); await submit();
  assert.equal(calls, 1);
  assert.deepEqual(busy, [true]);
  resolveRequest({ ok: true, json: async () => ({ ok: true }) });
  await first;
  assert.match(notices.at(-1), /Could not confirm/);
  assert.equal(jobs.length, 0);
  assert.deepEqual(busy, [true, false]);
  pendingRequest = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
  const second = submit(); rejectRequest(new Error("network lost")); await second;
  assert.match(notices.at(-1), /Check Build history before retrying/);
  pendingRequest = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
  const third = submit(); owner.current = "another-owner";
  resolveRequest({ ok: true, json: async () => ({ ok: true, jobId: "job-old" }) });
  await third;
  assert.equal(jobs.length, 0, "a late result must not enter another owner's workspace");
  owner.current = "owner";
  pendingRequest = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
  const fourth = submit(); resolveRequest({ ok: true, json: async () => ({ ok: true, jobId: "job-new" }) });
  await fourth;
  assert.equal(jobs[0].id, "job-new");
  assert.match(notices.at(-1), /queued/);
  pendingRequest = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
  const fifth = submit(); resolveRequest({ ok: true, json: async () => ({ ok: true, executed: true, limitation: "hosted execution" }) });
  await fifth;
  assert.match(notices.at(-1), /Could not confirm/);
  pendingRequest = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
  const sixth = submit(); scope.current = "another-project";
  resolveRequest({ ok: true, json: async () => ({ ok: true, jobId: "job-other-project" }) });
  await sixth;
  assert.equal(jobs.length, 1, "a late result must not enter another project's workspace");
  scope.current = "project";
  pendingRequest = Promise.resolve({ ok: false, json: async () => { throw new Error("invalid response"); } });
  await submit();
  assert.match(notices.at(-1), /Check Build history before retrying/);
  pendingRequest = Promise.resolve({ ok: false, json: async () => ({ ok: false, error: "The selected computer is unavailable." }) });
  await submit();
  assert.match(notices.at(-1), /The selected computer is unavailable/);
  assert.match(notices.at(-1), /Could not confirm the voice task outcome/);
});

test("hosted and unavailable-default voice routes preserve or stage the task without dispatch", async () => {
  const ts = await import("typescript");
  const file = ts.createSourceFile("build-workspace.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let node;
  function visit(current) {
    if (ts.isFunctionDeclaration(current) && current.name?.text === "submitVoice") node = current;
    if (!node) ts.forEachChild(current, visit);
  }
  visit(file); assert.ok(node);
  const code = ts.transpileModule(`const target = ${node.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const runtimeChoice of ["hosted", "managed", ""]) {
    for (const prompt of ["existing task", ""]) {
      const notices = [], drafts = [];
      const context = {
        props: { freeOnly: false, halted: false, ownerId: "owner" }, branch: "", transcript: "  voice task  ", runtimeChoice,
        companion: { hostedBuild: { id: "managed" }, onlineAgentIds: [] }, prompt,
        setPrompt: (value) => drafts.push(value), setNotice: (value) => notices.push(value),
        voiceSubmitFlight: { current: false }, fetch: () => assert.fail("hosted voice route dispatched before review"),
      };
      const submit = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
      await submit();
      assert.deepEqual(drafts, prompt ? [] : ["voice task"]);
      assert.match(notices.at(-1), prompt ? /current Coding task was kept/ : /Review it/);
    }
  }
});
