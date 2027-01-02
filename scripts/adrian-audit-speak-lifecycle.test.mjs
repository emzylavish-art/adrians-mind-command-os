import { SpeakCaptureRecovery } from "../src/components/mind/speak-capture-recovery.ts";
import { loadVoiceSettings } from "../src/lib/mind/voice/settings.ts";
import { loadVoiceStages, VOICE_STAGES_KEY } from "../src/lib/mind/voice/provider-selection.ts";
import { onceRetry, snapshotImages } from "../src/lib/mind/retry-fidelity.ts";
import { resolveSendPath } from "../src/lib/mind/composer-modes.ts";
import { snapshotSpeakRetryParams, speakRetryLabel } from "../src/lib/mind/voice/speak-action.ts";
import { createVoiceStagesReceipt, recordVoiceStage, recordVoicePlayback, storeVoiceReceipt } from "../src/lib/mind/voice/stage-receipts.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { runMountedSpeak, runSpeakOutputStage, persistSpeakVoiceEvidence } from "../src/lib/mind/voice/speak-click.ts";
import { readSavedSpeechPace, speakWithBrowser } from "../src/lib/mind/voice/stage-routing.ts";
import { resolveVoiceMode } from "../src/lib/mind/voice/errors.ts";

// Execute the actual component callbacks against safe, deferred effects. These
// fixtures prove lifecycle/routing behavior, not physical microphone/device audio.
const commandSource = ts.createSourceFile("command-app.tsx", readFileSync(new URL("../src/components/mind/command-app.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const stageSource = ts.createSourceFile("speak-stage.tsx", readFileSync(new URL("../src/components/mind/speak-stage.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(source, predicate) {
  let match;
  const visit = (node) => { if (!match && predicate(node)) match = node; if (!match) ts.forEachChild(node, visit); };
  visit(source);
  assert.ok(match, "expected production callback exists");
  return match;
}
function bind(node, source, context) {
  context = { taskCaptureRecovery: { blocked: () => false, cancelPending: () => {} }, isMessageSpeechStopUnconfirmed: () => false, cancelBrowserSpeech: synthesis => { try { synthesis?.cancel(); return true; } catch { return false; } }, audioStopPending: false, setAudioStopPending: () => {}, ...context };
  const code = ts.transpileModule(`const selectedCallback = ${node.getText(source)};`, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(context), `${code}\nreturn selectedCallback;`)(...Object.values(context));
}
function callback(source, name, context) {
  return bind(find(source, (node) => ts.isFunctionDeclaration(node) && node.name?.text === name), source, context);
}
function scopeCleanup(context) {
  const call = find(commandSource, (node) => ts.isCallExpression(node) && node.expression.getText(commandSource) === "useEffect" && node.arguments[1]?.getText(commandSource) === "[voiceScope]");
  return bind(call.arguments[0], commandSource, context)();
}
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
function fixture(overrides = {}) {
  const spoken = deferred();
  const storage = { getItem: () => null };
  const calls = { answer: 0, cloudSpeech: 0, captures: 0, transcriptions: [], utterances: [], notices: [], failures: [], cancel: 0 };
  const state = { speaking: false, call: { heard: "", reply: "", error: "" }, activeId: null };
  const context = {
    createVoiceStagesReceipt, recordVoiceStage, recordVoicePlayback, storeVoiceReceipt, loadVoiceStages, snapshotSpeakRetryParams,
    onceRetry, speakRetryLabel, loadVoiceSettings, currentVoiceScope: { current: 'owner-a/chat' },
    taskStream: { current: null }, stopServerDictation: () => true, sessionCallbacksRef: { current: { serverCapture: { generation: 0, pending: false, interrupted: false } } }, dictationRecRef: { current: null }, userStoppedDictationRef: { current: false }, dictationRef: { current: { phase: "idle" } }, document: { querySelector: () => null },
    activeId: null, effectiveProvider: "gemini", setSpeakingMessageId: () => {}, serverDictationRef: { current: null },
    preferenceStorage: { setItem: () => {}, getItem: key => key === VOICE_STAGES_KEY ? JSON.stringify({ inputProvider: "openai", outputProvider: "browser" }) : (overrides.localStorage ?? storage).getItem(key) },
    currentFreeOnly: { current: false }, voicePipeline: { answerMode: "selected", transcription: "openai", speechOutput: "browser" },
    voiceModeRef: { current: "direct" }, speakStageOpenRef: { current: true }, voiceChoiceRef: { current: "eve" }, localStorage: storage,
    probeOllamaConductor: async () => ({ ok: false }), resolveVoiceMode,
    setError: (message) => calls.failures.push(message),
    speakGenRef: { current: 0 }, speakAbortRef: { current: null }, browserPlaybackAbort: { current: null },
    draftOwner: "owner-a", turnOwner: { current: "owner-a" }, wsRef: { current: { chats: [], halted: false } },
    voiceOutput: { current: { muted: false, volume: 0.35 } },
    setSpeaking: (value) => { state.speaking = value; }, setAvatarPresence: () => {},
    runMountedSpeak, runSpeakOutputStage, persistSpeakVoiceEvidence, readSavedSpeechPace,
    captureSpeakUtterance: async () => { calls.captures++; return { ok: true, audioBase64: "fixture", mime: "audio/webm" }; },
    previewPathPrefix: () => null, getBearerToken: () => null, sanitizeAudioFilename: () => "fixture.webm",
    fetch: async (_url, options) => { calls.transcriptions.push(JSON.parse(options.body)); return Response.json({ ok: true, text: "fixture question", provider: "OpenAI" }); },
    setNotice: (message) => calls.notices.push(message),
    setSpeakCall: (value) => { state.call = typeof value === "function" ? value(state.call) : value; },
    speakChatTurn: async () => { calls.answer++; return { ok: true, text: "fixture Gemini answer" }; },
    noteSpokenText: () => {},
    speakText: async () => { calls.cloudSpeech++; return { ok: true, audio: "fixture-cloud-audio", provider: "xAI" }; },
    speakWithBrowser: (input) => speakWithBrowser({ ...input, makeUtterance: (text) => ({ text }), synthesis: {
      speak: (utterance) => { calls.utterances.push(utterance); spoken.resolve(utterance); },
      cancel: () => { calls.cancel++; }, // Deliberately emits no onend/onerror.
    } }),
    voiceSession: { current: null }, listenMintAbortRef: { current: null }, auxiliaryHistory: { current: null },
    sharedAudioOutput: { playMpegBase64: async () => "ended", stopHtmlAudio: () => {}, getReadAloudRate: (fallback) => fallback },
    reportFailure: (message) => calls.failures.push(message), clearFailure: () => {},
    setFailure: () => {}, classifyHonestFailure: () => null, resolveXaiVoiceId: (value) => value,
    ...overrides,
  };
  context.window = { location: { hostname: "mind.test", pathname: "/" }, speechSynthesis: { cancel: () => { calls.cancel++; } } };
  context.interruptSpeakPlayback = () => { context.speakAbortRef.current?.abort(); context.browserPlaybackAbort.current?.abort(); state.speaking = false; };
  context.stopVoiceSession = context.interruptSpeakPlayback;
  const speak = callback(commandSource, "speak", context);
  return { context, calls, state, speak, spoken };
}

test("AA003: actual recorded Speak keeps its first new chat, uses selected answer route, and waits for browser completion", async () => {
  const host = fixture();
  const cleanup = scopeCleanup(host.context);
  const context = host.context;
  context.speakChatTurn = callback(commandSource, "speakChatTurn", {
    operator: { execute: async () => null }, pinnedSpeakScope: null, speakMinimized: false, draftOwner: "owner-a", activeId: null, wsRef: context.wsRef, voiceSession: context.voiceSession,
    view: "chat", draftScope: "fixture", persistDraft: false, pendingImagesRef: { current: [] }, snapshotImages, composerEffort: "auto", resolveSendPath,
    createChat: () => ({ chat: { id: "new-chat", memory: "off", temporary: false, messages: [] } }),
    memoryChoice: "off", autonomy: "ask", temporary: false, chatProjectId: null, projectChoice: null, defaultPersonalityId: null,
    setActiveId: (id) => { host.state.activeId = id; cleanup(); }, setView: () => {},
    setWs: (next) => { context.wsRef.current = next(context.wsRef.current); }, pushAudit: (value) => value,
    preferenceStorage: context.preferenceStorage, localStorage: { getItem: () => null }, speakStylePersonality: () => "fixture-style", parseCreateBot: () => null,
    deliver: async (_chat, _text, _source, _resume, _images, options) => {
      host.calls.answer++;
      assert.equal(options.selectedProviderOnly, true, "voice cannot consult another model instead of the selected provider");
      return "fixture Gemini answer";
    },
  });
  const speak = callback(commandSource, "speak", context);
  let settled = false;
  const result = speak("").then((value) => { settled = true; return value; });
  const utterance = await host.spoken.promise;
  assert.equal(host.state.activeId, "new-chat");
  assert.equal(host.calls.answer, 1);
  assert.equal(host.calls.cloudSpeech, 0);
  assert.equal(host.calls.transcriptions[0].provider, "openai");
  assert.equal(utterance.text, "fixture Gemini answer");
  assert.equal(utterance.volume, 0.35);
  assert.equal(settled, false, "request completion is not playback completion");
  utterance.onend();
  assert.deepEqual(await result, { ok: true, speech: "played" });
  assert.equal(host.state.speaking, false);
});

test("AA003: muting while the selected answer is delayed saves it without synthesis or false playback success", async () => {
  const answer = deferred();
  const started = deferred();
  const host = fixture({ speakChatTurn: async () => { started.resolve(); return answer.promise; } });
  const result = host.speak("");
  await started.promise;
  host.context.voiceOutput.current = { muted: true, volume: 0.35 };
  answer.resolve({ ok: true, text: "answer completed while muted" });
  assert.deepEqual(await result, { ok: true, speech: "muted" });
  assert.equal(host.state.call.reply, "answer completed while muted");
  assert.equal(host.calls.cloudSpeech, 0);
  assert.equal(host.calls.utterances.length, 0);
  assert.match(host.calls.notices.at(-1), /muted/);
});

test("AA003: mute aborts active browser audio even when the engine emits no cancellation event", async () => {
  const host = fixture();
  const result = host.speak("saved answer");
  await host.spoken.promise;
  const attribute = find(commandSource, (node) => ts.isJsxAttribute(node) && node.name.getText(commandSource) === "onOutputSettings");
  const changeOutput = bind(attribute.initializer.expression, commandSource, host.context);
  changeOutput(true, 0.35);
  assert.deepEqual(await result, { ok: true, speech: "muted" });
  assert.equal(host.state.speaking, false);
  assert.equal(host.calls.failures.length, 0);
  assert.ok(host.calls.cancel > 0);
});

test("AA003: owner change or interruption rejects a late answer without mutating the new owner's voice UI", async () => {
  for (const change of ["owner", "interrupt"]) {
    const answer = deferred();
    const started = deferred();
    const host = fixture({ speakChatTurn: async () => { started.resolve(); return answer.promise; } });
    const pending = host.speak("");
    await started.promise;
    if (change === "owner") host.context.turnOwner.current = "owner-b";
    else host.context.interruptSpeakPlayback();
    answer.resolve({ ok: true, text: "late old answer" });
    await pending;
    assert.equal(host.state.call.reply, "");
    assert.equal(host.calls.utterances.length, 0);
    assert.equal(host.calls.cloudSpeech, 0);
  }
});

test("AA003: actual SpeakStage ask callback ignores delayed close/reopen results and reports muted replies accurately", async () => {
  const old = deferred();
  const current = deferred();
  let requested = 0;
  const state = { reply: "", notice: "", asking: false, line: "" };
  const context = {
    props: { signedIn: true, halted: false, onAsk: () => (++requested === 1 ? old.promise : current.promise) },
    speakerMutedRef: { current: false }, speechCutRef: { current: false }, outputGeneration: { current: 0 }, sharedAudioOutput: { recordedAudioShutdownUnconfirmed: false },
    line: "first question", asking: false, callGeneration: { current: 0 }, openRef: { current: true },
    setAsking: (value) => { state.asking = value; }, setShowTranscript: () => {},
    setReply: (value) => { state.reply = value; }, setNotice: (value) => { state.notice = value; }, setLine: (value) => { state.line = value; },
  };
  const ask = callback(stageSource, "ask", context);
  const pendingOld = ask();
  const closeEffect = find(stageSource, (node) => ts.isCallExpression(node) && node.expression.getText(stageSource) === "useEffect" && node.arguments[0]?.getText(stageSource).includes("callGeneration.current++"));
  const close = bind(closeEffect.arguments[0], stageSource, {
    ...context, props: { ...context.props, open: true },
    document: { activeElement: null, documentElement: { classList: { add: () => {}, remove: () => {} } } },
    HTMLElement: class {}, dialogRef: { current: null }, mediaGeneration: { current: 0 }, held: { current: false },
    stopVideo: () => {}, setSettingsOpen: () => {}, setConnecting: () => {}, setRecordingPending: () => {}, setSpeakerMuted: () => {},
  })();
  context.openRef.current = false;
  close();
  assert.equal(state.asking, false, "closing settles the old pending indicator");
  context.openRef.current = true;
  const pendingCurrent = ask();
  current.resolve({ reply: "current answer", speech: "muted" });
  await pendingCurrent;
  assert.equal(state.reply, "current answer");
  assert.equal(state.notice, "Reply saved. Speaker muted.");
  old.resolve({ reply: "old answer", speech: "played" });
  await pendingOld;
  assert.equal(state.reply, "current answer");
  assert.equal(state.notice, "Reply saved. Speaker muted.");
  assert.equal(state.asking, false);
});


test("AA003: denied microphone and free-only recorded input dispatch no transcription or answer", async () => {
  let answers = 0;
  const denied = fixture({ captureSpeakUtterance: async () => { throw new DOMException("denied", "NotAllowedError"); }, speakChatTurn: async () => { answers++; return { ok: true, text: "unexpected" }; } });
  assert.equal((await denied.speak("")).ok, false);
  assert.equal(denied.calls.transcriptions.length, 0);
  assert.equal(answers, 0);
  const free = fixture({ currentFreeOnly: { current: true } });
  assert.equal((await free.speak("")).ok, false);
  assert.equal(free.calls.captures, 0);
  assert.equal(free.calls.transcriptions.length, 0);
  assert.equal(free.calls.answer, 0);
});


test("AA003: browser read-aloud outside Speak preserves saved volume and pace", async () => {
  const host = fixture({ speakStageOpenRef: { current: false }, localStorage: { getItem: (key) => key === "adrian-speak-volume" ? "25" : key === "adrian-speak-rate" ? "brisk" : null } });
  const pending = host.speak("saved answer");
  const utterance = await host.spoken.promise;
  assert.equal(utterance.volume, 0.25);
  assert.equal(utterance.rate, 1.15);
  utterance.onend();
  assert.deepEqual(await pending, { ok: true, speech: "played" });
});

test("temporary read-aloud speed reaches actual browser-speech callback", async () => {
  const host = fixture({ sharedAudioOutput: { getReadAloudRate: () => 3, playMpegBase64: async () => "ended" } });
  const pending = host.speak("saved answer");
  const utterance = await host.spoken.promise;
  assert.equal(utterance.rate, 3);
  utterance.onend();
  assert.deepEqual(await pending, { ok: true, speech: "played" });
});

test("Speak retries cached browser playback with the same answer and no second transcript or chat turn", async () => {
  const statements = [];
  const host = fixture({ speakWithBrowser: async ({ text }) => {
    statements.push(text);
    if (statements.length === 1) throw new Error("Browser blocked playback. Try again.");
  } });
  const first = await host.speak("");
  assert.equal(first.ok, false);
  assert.equal(host.state.call.reply, "fixture Gemini answer");
  const recovery = host.state.call.recovery;
  assert.equal(recovery?.retryLabel, "Retry playback");
  host.context.currentVoiceScope.current = "owner-a/another-chat";
  recovery.retry();
  assert.equal(statements.length, 1);
  host.context.currentVoiceScope.current = "owner-a/chat";
  recovery.retry();
  recovery.retry();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(statements, ["fixture Gemini answer", "fixture Gemini answer"]);
  assert.equal(host.calls.transcriptions.length, 1);
  assert.equal(host.calls.answer, 1);
  assert.equal(host.calls.cloudSpeech, 0);
  assert.equal(host.state.call.recovery, undefined);
});

test("Speak retires a submitted prompt when its answer is saved and preserves newly typed text", async () => {
  for (const nextDraft of ["first question", "new draft typed before the reply"]) {
    const result = deferred();
    let draft = "first question";
    let answer = "";
    let commit;
    const ask = callback(stageSource, "ask", {
      props: { signedIn: true, onAsk: (_text, playback) => { commit = playback.showAnswer; return result.promise; } }, line: draft, asking: false,
      speakerMutedRef: { current: false }, speechCutRef: { current: false }, outputGeneration: { current: 0 }, sharedAudioOutput: { recordedAudioShutdownUnconfirmed: false },
      callGeneration: { current: 0 }, openRef: { current: true },
      setAsking: () => {}, setShowTranscript: () => {}, setNotice: () => {},
      setReply: (text) => { answer = text; }, setLine: (update) => { draft = update(draft); },
    });
    const pending = ask();
    draft = nextDraft;
    commit("Saved written reply");
    assert.equal(answer, "Saved written reply");
    result.resolve({ reply: "Saved written reply", error: "Speaker could not play the reply." });
    await pending;
    assert.equal(answer, "Saved written reply");
    assert.equal(draft, nextDraft === "first question" ? "" : nextDraft);
  }
});

test("a typed Speak answer with speaker output muted skips synthesis and reports the saved text", async () => {
  const property = find(commandSource, (node) => ts.isJsxAttribute(node) && node.name.getText(commandSource) === "onAsk" && node.getText(commandSource).includes("context.canSpeak"));
  const ask = bind(property.initializer.expression, commandSource, {
    speakChatTurn: async () => ({ ok: true, text: "Saved written reply" }),
    speakStageOpenRef: { current: true }, wsRef: { current: { halted: false } }, voiceOutput: { current: { muted: true, volume: 1 } },
    speak: () => assert.fail("Typed reply should not dispatch speech while muted"),
  });
  const visible = [];
  assert.deepEqual(await ask("fixture question", { canSpeak: () => false, showAnswer: (text) => visible.push(text) }), { reply: "Saved written reply", speech: "muted" });
  assert.deepEqual(visible, ["Saved written reply"]);
});

test("turn controls allow recording and stopping while the speaker is muted", () => {
  const control = find(stageSource, (node) => ts.isJsxElement(node) && node.getText(stageSource).startsWith("<button") && node.getText(stageSource).includes('"Stop selected voice turn"'));
  const disabled = control.openingElement.attributes.properties.find((prop) => prop.name?.getText(stageSource) === "disabled");
  for (const selectedBusy of [true, false]) {
    assert.equal(bind(disabled.initializer.expression, stageSource, {
      props: { selectedBusy }, connecting: false, recordingPending: false, asking: false, speakerMuted: true, tabReview: false, audioStopPending: false,
    }), false);
  }
});

test("saved read-aloud yields to an active microphone", async () => {
  const host = fixture({ taskStream: { current: { active: true } } });
  const result = await host.speak("saved reply", "message");
  assert.equal(result.ok, false);
  assert.match(result.error, /Microphone in use/);
  assert.equal(host.calls.utterances.length, 0);
});

test("live replies suspend the realtime mic through browser playback and restore it on interruption", async () => {
  let paused = false;
  const host = fixture({ voiceSession: { current: {
    isCapturing: true,
    pauseForReadAloud() { paused = true; return () => { paused = false; }; },
  } } });
  const pending = host.speak("live reply", "", "eve", undefined, true);
  await host.spoken.promise;
  assert.equal(paused, true);
  host.context.interruptSpeakPlayback();
  await pending;
  assert.equal(paused, false);
});

test("a default auto-read uses the browser even with a selected cloud output", async () => {
  const host = fixture({ preferenceStorage: { getItem: key => key === VOICE_STAGES_KEY ? JSON.stringify({ inputProvider: "openai", outputProvider: "xai" }) : null } });
  const pending = host.speak("local automatic reply", "", "eve", undefined, false, true);
  const utterance = await host.spoken.promise;
  utterance.onend();
  assert.equal((await pending).ok, true);
  assert.equal(host.calls.cloudSpeech, 0);
});

test("a held push-to-talk microphone takes priority over an arriving live reply", async () => {
  const host = fixture({
    localStorage: { getItem: key => key === "adrian-speak-activation" ? "push" : null },
    voiceSession: { current: { isCapturing: true, isMuted: false } },
  });
  const result = await host.speak("live answer", "", "eve", undefined, true);
  assert.equal(result.ok, false);
  assert.equal(host.calls.cloudSpeech, 0);
  assert.equal(host.calls.utterances.length, 0);
});

test("SpeakStage only reports playback when confirmed and keeps unanswered drafts", async () => {
  for (const scenario of ["played", "muted", "reply-only", "empty", "legacy-null", "throws"]) {
    const state = { reply: "", notice: "", line: "question", asking: false };
    const result = scenario === "played" ? { reply: "answer", speech: "played" } : scenario === "muted" ? { reply: "answer", speech: "muted" } : scenario === "reply-only" ? { reply: "answer" } : scenario === "empty" ? {} : null;
    const context = {
      props: { signedIn: true, halted: false, onAsk: async () => { if (scenario === "throws") throw Error("offline"); return result; } },
      speakerMutedRef: { current: false }, speechCutRef: { current: false }, outputGeneration: { current: 0 }, sharedAudioOutput: { recordedAudioShutdownUnconfirmed: false },
      line: "question", asking: false, callGeneration: { current: 0 }, openRef: { current: true },
      setAsking: value => { state.asking = value; }, setShowTranscript: () => {}, setReply: value => { state.reply = value; },
      setNotice: value => { state.notice = value; }, setLine: value => { state.line = typeof value === "function" ? value(state.line) : value; },
    };
    await callback(stageSource, "ask", context)();
    assert.equal(state.asking, false);
    if (scenario === "played") assert.equal(state.notice, "Spoken.");
    else { assert.notEqual(state.notice, "Spoken."); if (scenario === "reply-only") assert.match(state.notice, /Playback completion was not confirmed/); }
    assert.equal(state.line, ["played", "muted", "reply-only"].includes(scenario) ? "" : "question");
  }
});

test("interrupted recorded playback is not reported as spoken", async () => {
  for (const playback of ["ended", "interrupted"]) {
    const host = fixture({
      preferenceStorage: { setItem: () => {}, getItem: key => key === VOICE_STAGES_KEY ? JSON.stringify({ inputProvider: "openai", outputProvider: "xai" }) : null },
      sharedAudioOutput: { getReadAloudRate: fallback => fallback, playMpegBase64: async () => playback },
    });
    const result = await host.speak("saved answer");
    if (playback === "ended") assert.deepEqual(result, { ok: true, speech: "played" });
    else { assert.equal(result.ok, false); assert.match(result.error, /Playback was interrupted/); assert.match(host.calls.notices.at(-1), /Playback was interrupted/); }
  }
});

test("muting an active recorded reply stops playback rather than marking the unheard remainder spoken", async () => {
  for (const [muted, volume] of [[true, 0.5], [false, 0]]) {
    const playback = deferred(), started = deferred(); let stops = 0;
    const host = fixture({
      preferenceStorage: { setItem: () => {}, getItem: key => key === VOICE_STAGES_KEY ? JSON.stringify({ inputProvider: "openai", outputProvider: "xai" }) : null },
      sharedAudioOutput: { getReadAloudRate: fallback => fallback, playMpegBase64: async () => { started.resolve(); return playback.promise; }, stopHtmlAudio: () => { stops++; playback.resolve("interrupted"); } },
    });
    const pending = host.speak("saved answer"); await started.promise;
    const attribute = find(commandSource, (node) => ts.isJsxAttribute(node) && node.name.getText(commandSource) === "onOutputSettings");
    const changeOutput = bind(attribute.initializer.expression, commandSource, host.context);
    changeOutput(muted, volume);
    const result = await pending;
    assert.equal(stops, 1); assert.equal(result.ok, false); assert.match(result.error, /Playback was interrupted/);
  }
});

test("mute does not report browser speech stopped when cancellation throws", async () => {
  const spoken = deferred();
  const host = fixture({ speakWithBrowser: (input) => speakWithBrowser({ ...input, makeUtterance: () => ({}), synthesis: {
    speak: (utterance) => spoken.resolve(utterance), cancel: () => { throw new Error("device error"); },
  } }) });
  const pending = host.speak("saved answer");
  await spoken.promise;
  host.context.voiceOutput.current = { muted: true, volume: 0 };
  host.context.browserPlaybackAbort.current.abort();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.ok(host.calls.notices.some((message) => /cancellation could not be confirmed/i.test(message)));
  assert.ok(!host.calls.notices.includes("Reply saved. Speech output is muted."));
});

test("speaker toggle reports a thrown browser cancellation without claiming mute", () => {
  const notices = [], output = [];
  const toggle = callback(stageSource, "toggleSpeaker", {
    speakerMuted: false, speakerMutedRef: { current: false }, outputGeneration: { current: 0 },
    setSpeakerMuted: () => {}, props: { onOutputSettings: (...args) => output.push(args) }, volume: 75,
    sharedAudioOutput: { setOutputVolume: () => {} },
    window: { speechSynthesis: { cancel: () => { throw new Error("device error"); } } },
    setNotice: (message) => notices.push(message),
  });
  toggle();
  assert.deepEqual(output, [[true, 0.75]]);
  assert.match(notices.at(-1), /cancellation could not be confirmed/i);
  assert.ok(!notices.some(message => /Speaker output is set to mute/.test(message)));
});

test("speaker and volume controls apply output gain before notifying their parent", () => {
  const events = [], sharedAudioOutput = { setOutputVolume: value => events.push(['gain',value]) };
  const props = { onOutputSettings: (muted, volume) => events.push(['parent',muted,volume]) };
  const toggle = callback(stageSource, "toggleSpeaker", { speechCutRef: { current: false }, speakerMuted: false, speakerMutedRef: { current: false }, outputGeneration: { current: 0 }, setSpeakerMuted: () => {}, props, volume: 75, sharedAudioOutput, window: { speechSynthesis: { cancel: () => {} } }, setNotice: () => {} });
  toggle(); assert.deepEqual(events.slice(0,2), [['gain',0],['parent',true,0.75]]);
  events.length=0;
  const chooseVolume = callback(stageSource, "chooseVolume", { speechCutRef: { current: false }, volume: 75, speakerMutedRef: { current: true }, setVolume: () => {}, props, sharedAudioOutput, preferenceStorage: { setItem: () => {} }, setNotice: () => {} });
  chooseVolume(25); assert.deepEqual(events.slice(0,2), [['gain',0],['parent',true,0.25]]);
});

test("changing output settings does not restore full gain in effect cleanup", () => {
  const effects=[]; function visit(node) { if (ts.isCallExpression(node) && node.expression.getText(stageSource)==='useEffect' && node.arguments[1]?.getText(stageSource)==='[props.open, speakerMuted, volume, rate]') effects.push(node.arguments[0]); ts.forEachChild(node,visit); } visit(stageSource); assert.equal(effects.length,1);
  const events=[], context={props:{open:true,onOutputSettings:()=>{}},speakerMuted:true,volume:50,rate:'natural',sharedAudioOutput:{setOutputVolume:v=>events.push(v),setPcmRate:()=>{}}};
  const cleanup=bind(effects[0],stageSource,context)();
  assert.equal(cleanup,undefined); assert.deepEqual(events,[0]);
});

test("Speak emergency control still requests protection when local cleanup throws", () => {
  for (const failing of ["video", "audio", "selected", "browser"]) {
    const calls = []; let notice = "";
    const step = (name) => () => { calls.push(name); if (failing === name) throw Error("fixture failure"); };
    const cut = callback(stageSource, "cutSpeech", {
      speechCutRef: { current: false }, speechCutReason: { current: null }, tabReviewRef: { current: false }, setTabReview: () => {}, haltedRef: { current: false }, callGeneration: { current: 0 }, mediaGeneration: { current: 0 },
      stopVideo: step("video"), sharedAudioOutput: { interrupt: step("audio") },
      props: { onStopSelected: step("selected"), onEmergencyStop: step("protection") },
      window: { speechSynthesis: { cancel: step("browser") } }, setReply: () => {}, setConnecting: () => {}, setAsking: () => {}, setNotice: (value) => { notice = value; },
    });
    cut("owner"); assert.deepEqual(calls, ["video", "audio", "selected", "browser", "protection"]);
    assert.match(notice, /stop requested/i); assert.match(notice, /local stop action failed/i); assert.match(notice, /not independently confirmed/i);
  }
});

test("emergency stop locally blocks and synchronizes despite voice shutdown failure", async () => {
  const wsRef = { current: { halted: false, schedules: [{ enabled: true }] } }, sync = [], notices = [], requests = [];
  const context = {
    stopServerDictation: () => true, cancelBrowserDictation: () => true, stopVoiceSession: () => { throw Error("fixture audio failure"); }, clearedStop: { current: true }, wsRef,
    turnAbort: { current: null }, agentAbort: { current: null }, turnOwner: { current: "owner" }, stopSyncFlight: { current: null },
    setError: () => {}, setWs: (fn) => { wsRef.current = fn(wsRef.current); }, pushAudit: (ws) => ws, haltFleet: (ws) => ws,
    setStopSync: (value) => sync.push(value), setNotice: (value) => notices.push(value),
    setExecutionHalt: async (value) => { requests.push(value); return { ok: true }; },
  };
  const stop = callback(commandSource, "pressEmergencyStop", context); await stop();
  assert.equal(wsRef.current.halted, true); assert.equal(wsRef.current.schedules[0].enabled, false);
  assert.equal(requests.length, 1); assert.equal(requests[0].data.on, true);
  assert.match(sync.at(-1).detail, /Voice shutdown could not be confirmed/); assert.match(notices.at(-1), /Voice shutdown could not be confirmed/);
});

test("Speak emergency control does not claim a missing or throwing protection callback was requested", () => {
  for (const onEmergencyStop of [undefined, () => { throw Error("fixture failure"); }]) {
    let notice = "";
    const cut = callback(stageSource, "cutSpeech", {
      speechCutRef: { current: false }, speechCutReason: { current: null }, tabReviewRef: { current: false }, setTabReview: () => {}, haltedRef: { current: false }, callGeneration: { current: 0 }, mediaGeneration: { current: 0 },
      stopVideo: () => {}, sharedAudioOutput: { interrupt: () => {} }, props: { onEmergencyStop },
      window: { speechSynthesis: { cancel: () => {} } }, setReply: () => {}, setConnecting: () => {}, setAsking: () => {}, setNotice: (value) => { notice = value; },
    });
    cut("owner"); assert.match(notice, /could not be requested/); assert.match(notice, /shutdown are unconfirmed/);
  }
});

test("voice stop attempts session close even when playback cleanup throws", () => {
  for (const failing of ["playback", "mint", "session"]) {
    const calls = [], notices = [], listening = [];
    const step = (name) => () => { calls.push(name); if (name === failing) throw Error("fixture cleanup error"); };
    const context = {
      window: { clearTimeout: () => {} }, reconnectTimer: { current: 0 }, endFlight: () => {}, flightGateRef: { current: { generation: 0 } }, clearStageTimeout: () => {},
      voiceActiveRef: { current: true }, speakQueueRef: { current: { active: {}, pending: {} } }, voiceMutedRef: { current: true },
      interruptSpeakPlayback: step("playback"), listenMintAbortRef: { current: { abort: step("mint") } }, voiceSession: { current: { close: step("session") } },
      setVoiceListening: (value) => listening.push(value), setVoiceMuted: () => {}, setVoiceLevel: () => {}, setVoiceLiveTranscript: () => {},
      listenGuardRef: { current: { end: () => {} } }, bargeRef: { current: null }, createBargeInState: () => ({}), holdInterruptedRef: { current: true }, setNotice: (value) => notices.push(value),
    };
    const stop = callback(commandSource, "stopVoiceSession", context);
    assert.equal(stop(), false); assert.deepEqual(calls, ["playback", "mint", "session"]); assert.match(notices[0], /shutdown could not be confirmed/);
    if (failing === "session") { assert.notEqual(context.voiceSession.current, null); assert.deepEqual(listening, []); }
    else { assert.equal(context.voiceSession.current, null); assert.deepEqual(listening, [false]); }
  }
});

test("emergency stop reports a voice cleanup failure returned without throwing", async () => {
  const wsRef = { current: { halted: false, schedules: [] } }, sync = [];
  const context = { stopServerDictation: () => true, cancelBrowserDictation: () => true, stopVoiceSession: () => false, clearedStop: { current: true }, wsRef, turnAbort: { current: null }, agentAbort: { current: null }, turnOwner: { current: "owner" }, stopSyncFlight: { current: null }, setError: () => {}, setWs: (fn) => { wsRef.current = fn(wsRef.current); }, pushAudit: (ws) => ws, haltFleet: (ws) => ws, setStopSync: (value) => sync.push(value), setNotice: () => {}, setExecutionHalt: async () => ({ ok: true }) };
  await callback(commandSource, "pressEmergencyStop", context)();
  assert.equal(wsRef.current.halted, true); assert.match(sync.at(-1).detail, /Voice shutdown could not be confirmed/);
});

test("video shutdown attempts every track and retains the stream if one fails", async () => {
  const calls = [], stream = { getTracks: () => [{ stop: () => { calls.push("first"); throw Error("fixture"); } }, { stop: () => calls.push("second") }] };
  const speakCaptureRecovery = new SpeakCaptureRecovery();
  await speakCaptureRecovery.open(async () => ({ ok: true, stream }));
  const context = { speakCaptureRecovery, streamRef: { current: stream }, videoRef: { current: { srcObject: stream } }, setSource: value => calls.push(value) };
  const stop = callback(stageSource, "stopVideo", context);
  assert.throws(stop, /shutdown could not be confirmed/); assert.deepEqual(calls, ["first", "second"]);
  assert.equal(context.streamRef.current, stream); assert.equal(context.videoRef.current.srcObject, stream);
  assert.equal(speakCaptureRecovery.snapshot().shutdownUnconfirmed, true);
});

test("end call still closes after video cleanup failure and warns on either failure", () => {
  const calls = [], notices = [];
  const context = { stopVideo: () => { calls.push("stop"); throw Error("fixture"); }, props: { onClose: () => calls.push("close"), onCleanupFailure: () => calls.push("warning") }, setNotice: value => notices.push(value) };
  const end = callback(stageSource, "endCall", context); end(); assert.deepEqual(calls, ["stop", "close", "warning"]);
  context.props.onClose = () => { throw Error("close failed"); }; end(); assert.match(notices.at(-1), /could not close/);
});

test("closing Speak still requests voice stop after playback interruption fails", () => {
  const calls = [], notices = [];
  const context = { liveThread: { current: null }, voiceScope: "scope", view: "chat", setActiveId: () => {}, interruptSpeakPlayback: () => { calls.push("playback"); throw Error("fixture"); }, speakStageOpenRef: { current: true }, setSpeakStageOpen: value => calls.push(["open", value]), setPinnedSpeakScope: () => {}, overlayOpenRef: { current: false }, listen: options => { calls.push(options.mode); }, setNotice: value => notices.push(value) };
  callback(commandSource, "closeSpeakStage", context)();
  assert.deepEqual(calls, ["playback", ["open", false], "stop"]); assert.equal(context.speakStageOpenRef.current, false); assert.match(notices.at(-1), /shutdown could not be confirmed/);
});

test("closing voice overlay does not claim an unconfirmed shutdown succeeded", () => {
  let notice = "";
  const context = { overlayOpenRef: { current: true }, setVoiceOverlayOpen: () => {}, setOverlayPhase: () => {}, setOverlayError: () => {}, setOverlayNotice: () => {}, holdInterruptedRef: { current: true }, clearStageTimeout: () => {}, bargeRef: { current: null }, createBargeInState: () => ({}), stopVoiceSession: () => false, setNotice: value => { notice = value; } };
  callback(commandSource, "closeVoiceOverlay", context)(); assert.match(notice, /shutdown could not be confirmed/); assert.doesNotMatch(notice, /session stopped/);
});

test("Speak close cleanup continues and reports errors if video shutdown throws", () => {
  const effect = find(stageSource, node => ts.isCallExpression(node) && node.expression.getText(stageSource) === "useEffect" && node.arguments[0]?.getText(stageSource).includes("const opener = document.activeElement"));
  const calls = [];
  const context = { props: { open: true, onStopSelected: () => calls.push("audio"), onCleanupFailure: () => calls.push("warning") }, document: { activeElement: null }, HTMLElement: class {}, callGeneration: { current: 0 }, mediaGeneration: { current: 0 }, stopVideo: () => { calls.push("video"); throw Error("fixture"); }, setSettingsOpen: () => {}, setConnecting: () => {}, setAsking: () => {}, setRecordingPending: () => {}, setReply: () => {}, setNotice: () => {}, setSpeakerMuted: () => {}, speakerMutedRef: { current: true }, outputGeneration: { current: 0 } };
  const cleanup = bind(effect.arguments[0], stageSource, context)(); cleanup();
  assert.deepEqual(calls, ["video", "audio", "warning"]); assert.equal(context.speakerMutedRef.current, false);
});

test("voice stop paths do not claim an unconfirmed session closed", () => {
  const text = commandSource.getFullText();
  assert.match(text, /const stopped = stopVoiceSession\(\);\s*listenGuardRef\.current\.end\(\);\s*const message = stopped \?/);
  assert.match(text, /if \(!stopVoiceSession\(\)\) \{ setOverlayNotice\("Voice shutdown is unconfirmed/);
  assert.match(text, /onCleanupFailure=\{\(\) => setNotice\("Speak closed, but media shutdown could not be confirmed/);
});

test("Speak personality feedback distinguishes current chat selection from persistence", () => {
  const stage = find(commandSource, node => (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(commandSource) === "SpeakStage");
  const attr = stage.attributes.properties.find(node => ts.isJsxAttribute(node) && node.name.text === "onStyle"); assert.ok(attr?.initializer?.expression);
  for (const activeId of [null, "chat-a"]) {
    let notice = "", updates = 0;
    const context = { active: activeId ? { id: activeId } : null, setWs: (fn) => { fn({}); }, updateChatPersonality: (_ws, id, personality) => { updates++; assert.equal(id, "chat-a"); assert.equal(personality, "mapped"); return {}; }, speakStylePersonality: () => "mapped", setNotice: value => { notice = value; } };
    const select = bind(attr.initializer.expression, commandSource, context); select("Calm");
    assert.equal(updates, activeId ? 1 : 0); assert.doesNotMatch(notice, /is saved/);
    assert.match(notice, activeId ? /Workspace saving is separate/ : /No active chat was changed/);
  }
});

test("returning to a cached page releases only the tab interruption, without restarting voice", () => {
  const effect = find(stageSource, node => ts.isCallExpression(node) && node.expression.getText(stageSource) === "useEffect" && node.arguments[0]?.getText(stageSource).includes('window.addEventListener("pageshow", restore)'));
  const handlers = new Map(), ref = { current: null }, cut = { current: false }, halted = { current: false }, notices = [], requested = [];
  const context = { props: { open: true }, speechCutReason: ref, speechCutRef: cut, tabReviewRef: { current: false }, haltedRef: halted, setNotice: value => notices.push(value), cutSpeechRef: { current: reason => { requested.push(reason); ref.current = reason; cut.current = true; } }, window: { addEventListener: (name, fn) => handlers.set(name, fn), removeEventListener: name => handlers.delete(name) } };
  const cleanup = bind(effect.arguments[0], stageSource, context)();
  handlers.get("pagehide")(); assert.equal(cut.current, true); handlers.get("pageshow")();
  assert.equal(cut.current, false); assert.equal(ref.current, null); assert.deepEqual(requested, ["tab"]); assert.match(notices.at(-1), /Nothing restarts automatically/);
  ref.current = "owner"; cut.current = true; handlers.get("pageshow")(); assert.equal(cut.current, true);
  ref.current = "tab"; halted.current = true; handlers.get("pageshow")(); assert.equal(cut.current, true);
  cleanup(); assert.equal(handlers.size, 0);
});

test("an owner stop reason is not replaced by a later page hide", () => {
  const context = { speechCutRef: { current: false }, speechCutReason: { current: null }, tabReviewRef: { current: false }, setTabReview: () => {}, haltedRef: { current: false }, callGeneration: { current: 0 }, mediaGeneration: { current: 0 }, stopVideo: () => {}, sharedAudioOutput: { interrupt: () => {} }, props: { onEmergencyStop: () => {} }, window: { speechSynthesis: { cancel: () => {} } }, setReply: () => {}, setConnecting: () => {}, setAsking: () => {}, setNotice: () => {} };
  const cut = callback(stageSource, "cutSpeech", context); cut("owner"); cut("tab"); assert.equal(context.speechCutReason.current, "owner");
});

test("confirmed local release clears an owner interruption but an active stop does not", () => {
  const effect = find(stageSource, node => ts.isCallExpression(node) && node.expression.getText(stageSource) === "useEffect" && node.arguments[1]?.getText(stageSource) === "[props.halted]" && node.arguments[0]?.getText(stageSource).includes("previousHalted.current"));
  const context = { props: { halted: true }, previousHalted: { current: true }, speechCutReason: { current: "owner" }, speechCutRef: { current: true }, tabReviewRef: { current: false }, setNotice: () => {} };
  const apply = bind(effect.arguments[0], stageSource, context); apply(); assert.equal(context.speechCutRef.current, true);
  context.props.halted = false; apply(); assert.equal(context.speechCutRef.current, false); assert.equal(context.speechCutReason.current, null);
});

test("failed tab cleanup remains gated on return and acknowledgment is not reconciliation", () => {
  const effect = find(stageSource, node => ts.isCallExpression(node) && node.expression.getText(stageSource) === "useEffect" && node.arguments[0]?.getText(stageSource).includes('window.addEventListener("pageshow", restore)'));
  const handlers = new Map(), reason = { current: "tab" }, cut = { current: true }, review = { current: true }, halted = { current: false }, notices = [];
  const context = { props: { open: true }, speechCutReason: reason, speechCutRef: cut, tabReviewRef: review, haltedRef: halted, setNotice: value => notices.push(value), cutSpeechRef: { current: () => {} }, window: { addEventListener: (name, fn) => handlers.set(name, fn), removeEventListener: name => handlers.delete(name) } };
  bind(effect.arguments[0], stageSource, context)(); handlers.get("pageshow")();
  assert.equal(cut.current, true); assert.equal(review.current, true); assert.match(notices.at(-1), /shutdown remains unconfirmed/);
  const button = find(stageSource, node => ts.isJsxElement(node) && node.openingElement.tagName.getText(stageSource) === "button" && node.getText(stageSource).includes("I checked my devices; allow a manual retry"));
  const attr = button.openingElement.attributes.properties.find(node => ts.isJsxAttribute(node) && node.name.text === "onClick"); assert.ok(attr?.initializer?.expression);
  const acknowledge = bind(attr.initializer.expression, stageSource, { ...context, setTabReview: () => {} });
  halted.current = true; acknowledge(); assert.equal(cut.current, true);
  halted.current = false; acknowledge(); assert.equal(cut.current, false); assert.equal(review.current, false); assert.match(notices.at(-1), /does not stop a device/);
});

test("release after failed owner cleanup preserves the manual review gate", () => {
  const effect = find(stageSource, node => ts.isCallExpression(node) && node.expression.getText(stageSource) === "useEffect" && node.arguments[1]?.getText(stageSource) === "[props.halted]" && node.arguments[0]?.getText(stageSource).includes("previousHalted.current"));
  const notices = [], context = { props: { halted: false }, previousHalted: { current: true }, speechCutReason: { current: "owner" }, speechCutRef: { current: true }, tabReviewRef: { current: true }, setNotice: value => notices.push(value) };
  bind(effect.arguments[0], stageSource, context)(); assert.equal(context.speechCutRef.current, true); assert.equal(context.speechCutReason.current, "tab"); assert.match(notices[0], /unconfirmed/);
});

test("unconfirmed interruption blocks new Speak dispatches and mic unmute but permits mute", async () => {
  let actions = 0;
  const context = { line: "question", props: { onAsk: () => { actions++; }, signedIn: true, halted: false, freeOnly: false, live: false, selectedBusy: false, recording: false, onMicMute: () => { actions++; } }, asking: false, connecting: false, recordingPending: false, speechCutRef: { current: true }, setNotice: () => {} };
  await callback(stageSource, "ask", context)(); await callback(stageSource, "startLive", context)(); await callback(stageSource, "startRecording", context)(); assert.equal(actions, 0);
  const variable = find(stageSource, node => ts.isVariableDeclaration(node) && node.name.getText(stageSource) === "micProps");
  const micProps = bind(variable.initializer, stageSource, { ...context, activation: "default", localListening: false, toggleLocalMic: () => {} });
  micProps.onMute(false); assert.equal(actions, 0); micProps.onMute(true); assert.equal(actions, 1);
});

test("unconfirmed media shutdown blocks unmute and volume increases", () => {
  const calls = [], notices = [];
  const context = { speechCutRef: { current: true }, speakerMuted: true, speakerMutedRef: { current: true }, volume: 50, outputGeneration: { current: 0 }, setSpeakerMuted: value => calls.push(["muted", value]), setVolume: value => calls.push(["volume", value]), sharedAudioOutput: { setOutputVolume: value => calls.push(["gain", value]) }, props: { onOutputSettings: () => {} }, preferenceStorage: { setItem: () => {} }, window: { speechSynthesis: { cancel: () => {} } }, setNotice: value => notices.push(value) };
  callback(stageSource, "toggleSpeaker", context)(); callback(stageSource, "chooseVolume", context)(80);
  assert.deepEqual(calls, []); assert.match(notices[0], /before unmuting/); assert.match(notices[1], /before raising volume/);
});

test("page visibility cleanup independently stops voice and dictation and records unconfirmed shutdown", () => {
  const decl = find(commandSource, node => ts.isVariableDeclaration(node) && node.name.getText(commandSource) === "releaseVoice");
  for (const failure of ["none", "voice-throws", "voice-false", "dictation", "dictation-false"]) {
    const calls = [], notices = [];
    const context = { stopServerDictation: () => { calls.push("server"); return true; }, sessionCallbacksRef: { current: { pageStopFailed: false, stopVoiceSession: () => { calls.push("voice"); if (failure === "voice-throws") throw Error("fixture"); return failure !== "voice-false"; }, cancelDictation: () => { calls.push("dictation"); if (failure === "dictation") throw Error("fixture"); return failure !== "dictation-false"; } } }, setNotice: value => notices.push(value), overlayOpenRef: { current: true }, setVoiceOverlayOpen: value => calls.push(["overlay", value]), setOverlayPhase: value => calls.push(["phase", value]) };
    bind(decl.initializer, commandSource, context)();
    assert.deepEqual(calls, ["voice", "dictation", "server", ["overlay", false], ["phase", "idle"]]); assert.equal(context.sessionCallbacksRef.current.pageStopFailed, failure !== "none");
    if (failure !== "none") assert.match(notices[0], /could not be confirmed/);
  }
});

test("Speak page interruption requests capture stop and gates unconfirmed failures", () => {
  for (const outcome of ["success", "failure", "throws", "missing-live"]) {
    let captureCalls = 0; const notices = [];
    const context = { speechCutRef: { current: false }, speechCutReason: { current: null }, tabReviewRef: { current: false }, setTabReview: () => {}, haltedRef: { current: false }, callGeneration: { current: 0 }, mediaGeneration: { current: 0 }, stopVideo: () => {}, sharedAudioOutput: { interrupt: () => {} }, props: { live: outcome === "missing-live", onStopCapture: outcome === "missing-live" ? undefined : () => { captureCalls++; if (outcome === "throws") throw Error("fixture"); return outcome === "success"; } }, connecting: false, window: { speechSynthesis: { cancel: () => {} } }, setReply: () => {}, setConnecting: () => {}, setAsking: () => {}, setNotice: value => notices.push(value) };
    callback(stageSource, "cutSpeech", context)("tab"); assert.equal(context.speechCutRef.current, true); assert.equal(context.tabReviewRef.current, outcome !== "success"); assert.equal(captureCalls, outcome === "missing-live" ? 0 : 1); assert.match(notices[0], /shutdown are not confirmed/);
  }
});

test("frame attachment cannot start while media shutdown is unconfirmed", async () => {
  let attached = 0;
  const context = { props: { onAttachImage: () => { attached++; }, halted: false }, videoRef: { current: {} }, streamRef: { current: {} }, speechCutRef: { current: true } };
  await callback(stageSource, "attachFrame", context)(); assert.equal(attached, 0);
  const button = find(stageSource, node => ts.isJsxElement(node) && node.openingElement.tagName.getText(stageSource) === "button" && node.getText(stageSource).includes("Attach frame"));
  assert.match(button.openingElement.getText(stageSource), /disabled=\{props\.halted \|\| tabReview/);
});

test("Speak page stop preserves earlier failures and independently attempts voice and dictation", () => {
  for (const prior of [true, false]) for (const voice of ["ok", "failure", "throws"]) for (const dictation of ["ok", "failure", "throws"]) {
    const calls = [], context = { sessionCallbacksRef: { current: { pageStopFailed: prior } }, stopServerDictation: () => { calls.push("server"); return true; }, stopVoiceSession: () => { calls.push("voice"); if (voice === "throws") throw Error("fixture"); return voice === "ok"; }, cancelBrowserDictation: () => { calls.push("dictation"); if (dictation === "throws") throw Error("fixture"); return dictation === "ok"; } };
    assert.equal(callback(commandSource, "stopPageCapture", context)(), !prior && voice === "ok" && dictation === "ok"); assert.deepEqual(calls, ["voice", "dictation", "server"]); assert.equal(context.sessionCallbacksRef.current.pageStopFailed, false);
  }
});

test("dictation cancellation retains the recognizer if all stop requests throw", () => {
  for (const mode of ["none", "both-fail", "abort-only", "stop-only", "both-ok"]) {
    const calls = [], notices = [], rec = mode === "none" ? null : { abort: () => { calls.push("abort"); if (mode === "both-fail" || mode === "stop-only") throw Error("fixture"); }, stop: () => { calls.push("stop"); if (mode === "both-fail" || mode === "abort-only") throw Error("fixture"); } };
    const context = { dictationRecRef: { current: rec }, dictationBufferRef: { current: "spoken" }, userStoppedDictationRef: { current: false }, dictationRef: { current: { phase: "recording" } }, commitDictation: () => calls.push("cancelled"), setDictationLevel: () => calls.push("level"), setNotice: value => notices.push(value) };
    const result = callback(commandSource, "cancelBrowserDictation", context)(false);
    assert.equal(result, mode !== "both-fail"); assert.equal(context.dictationRecRef.current, mode === "both-fail" ? rec : null);
    if (mode === "both-fail") { assert.deepEqual(calls, ["abort", "stop"]); assert.match(notices[0], /shutdown could not be confirmed/); }
    else assert.deepEqual(calls.slice(-2), ["cancelled", "level"]);
  }
});

test("dictation stop failure retains the recognizer and avoids claiming transcription", () => {
  const rec = { stop: () => { throw Error("fixture"); } }, notices = [], commits = [];
  const context = { dictationRef: { current: { phase: "recording" } }, dictationRecRef: { current: rec }, userStoppedDictationRef: { current: false }, setNotice: value => notices.push(value), commitDictation: value => commits.push(value) };
  callback(commandSource, "stopBrowserDictation", context)();
  assert.equal(context.dictationRecRef.current, rec); assert.equal(context.userStoppedDictationRef.current, true); assert.deepEqual(commits, []); assert.match(notices[0], /shutdown could not be confirmed/);
});

test("late events from an unsuccessfully stopped recognizer do not insert text or start fallback, and onend releases it", () => {
  const handler = name => find(commandSource, node => ts.isBinaryExpression(node) && node.left.getText(commandSource) === `rec.${name}` && node.operatorToken.kind === ts.SyntaxKind.EqualsToken).right;
  const rec = {}, calls = [], ref = { current: rec };
  const context = { rec, userStoppedDictationRef: { current: true }, dictationRecRef: ref, commitDictation: value => calls.push(value), setDictationLevel: value => calls.push(value) };
  bind(handler("onresult"), commandSource, context)({ results: [{ 0: { transcript: "late" }, isFinal: true }] });
  bind(handler("onerror"), commandSource, context)({ error: "network" });
  assert.deepEqual(calls, []); assert.equal(ref.current, rec);
  bind(handler("onend"), commandSource, context)(); assert.equal(ref.current, null); assert.deepEqual(calls, [{ type: "cancel" }, 0]);
});

test("live overlay does not start after browser dictation cancellation fails", async () => {
  let opened = false;
  const context = { voiceCanStart: () => true, isLiveVoiceOccupied: () => false, cancelBrowserDictation: () => false, setSpeakStageOpen: () => { opened = true; } };
  await callback(commandSource, "openVoiceOverlay", context)(); assert.equal(opened, false);
});

test("unconfirmed dictation shutdown blocks new voice and recording starts", async () => {
  const rec = {}, notices = [], context = { sessionCallbacksRef: { current: { serverCapture: { pending: false } } }, serverDictationRef: { current: null }, dictationRecRef: { current: rec }, userStoppedDictationRef: { current: true }, setNotice: value => notices.push(value) };
  assert.equal(callback(commandSource, "voiceCanStart", context)(), false); assert.match(notices[0], /shutdown is unconfirmed/);
  const host = fixture({ dictationRecRef: { current: rec }, userStoppedDictationRef: { current: true } });
  const result = await host.speak("hello", "message"); assert.equal(result.ok, false); assert.match(result.error, /shutdown is unconfirmed/); assert.equal(host.calls.cloudSpeech, 0);
  let opened = 0; const recording = { props: { recording: false, live: false, halted: false, canStartCapture: () => false }, speechCutRef: { current: false }, recordingPending: false, connecting: false, setNotice: value => notices.push(value), navigator: { mediaDevices: { getUserMedia: () => { opened++; } } } };
  await callback(stageSource, "startRecording", recording)(); assert.equal(opened, 0); assert.match(notices.at(-1), /shutdown is unconfirmed/);
});

test("server dictation stop attempts every track and retains failures for retry", () => {
  for (const failure of ["none", "cancel", "track"]) {
    const calls = [], notices = [], recorder = { cancel: () => { calls.push("cancel"); if (failure === "cancel") throw Error("fixture"); }, stream: { getTracks: () => [{ stop: () => { calls.push("track1"); if (failure === "track") throw Error("fixture"); } }, { stop: () => calls.push("track2") }] } };
    const capture = { generation: 1, pending: false, interrupted: false }, ref = { current: recorder };
    const context = { sessionCallbacksRef: { current: { serverCapture: capture } }, serverDictationRef: ref, dictationRef: { current: { phase: "idle" } }, commitDictation: () => {}, setNotice: value => notices.push(value) };
    const stopped = callback(commandSource, "stopServerDictation", context)();
    assert.deepEqual(calls, ["cancel", "track1", "track2"]); assert.equal(stopped, failure === "none"); assert.equal(ref.current, failure === "none" ? null : recorder); assert.equal(capture.generation, 2);
    if (failure !== "none") assert.match(notices[0], /shutdown is unconfirmed/);
  }
});

test("page interruption invalidates a pending server dictation capture before it can start", async () => {
  const pending = deferred(), calls = [], notices = [], capture = { generation: 0, pending: false, interrupted: false }, ref = { current: null };
  const recorder = { start: async () => calls.push("start"), cancel: () => calls.push("cancel"), stream: { getTracks: () => [{ stop: () => calls.push("track") }] } };
  const context = { sessionCallbacksRef: { current: { serverCapture: capture } }, serverDictationRef: ref, dictationRef: { current: { phase: "idle" } }, dictationPrefsRef: { current: { enabled: true } }, loadVoiceStages: () => ({ inputProvider: "handy" }), preferenceStorage: {}, draftOwner: "owner", turnOwner: { current: "owner" }, currentFreeOnly: { current: false }, wsRef: { current: { halted: false } }, overlayOpenRef: { current: false }, voiceActiveRef: { current: false }, voiceSession: { current: null }, isLiveVoiceOccupied: () => false, interruptSpeakPlayback: () => {}, createDictationRecorder: () => pending.promise, currentVoiceScope: { current: "scope" }, voiceScope: "scope", active: null, crypto: { randomUUID: () => "operation" }, setNotice: value => notices.push(value), setError: value => notices.push(value), commitDictation: value => calls.push(value.type), dictationBaseRef: { current: "" }, draftRef: { current: "" } };
  context.stopServerDictation = callback(commandSource, "stopServerDictation", context);
  const start = callback(commandSource, "startServerDictation", context)(); assert.equal(capture.pending, true);
  assert.equal(context.stopServerDictation(), false); assert.equal(capture.interrupted, true);
  pending.resolve(recorder); await start;
  assert.deepEqual(calls, ["cancel", "track"]); assert.equal(ref.current, null); assert.equal(capture.pending, false); assert.equal(capture.interrupted, false); assert.ok(notices.some(value => /shutdown is unconfirmed/.test(value)));
});

test("an interrupted server recorder with failed cleanup stays held and is not transcribed", () => {
  const calls = [], rec = {}, capture = { pending: false, interrupted: true }, context = { sessionCallbacksRef: { current: { serverCapture: capture } }, serverDictationRef: { current: rec }, stopServerDictation: () => { calls.push("stop"); return false; }, finishServerDictation: () => { calls.push("transcribe"); }, setNotice: () => {} };
  callback(commandSource, "onDictationMic", context)(); assert.deepEqual(calls, ["stop"]);
});

test("server recorder start finishing after interruption is stopped again, never marked recording", async () => {
  const pendingStart = deferred(), calls = [], capture = { generation: 0, pending: false, interrupted: false }, ref = { current: null };
  const recorder = { start: () => { calls.push("start"); return pendingStart.promise; }, cancel: () => calls.push("cancel"), stream: { getTracks: () => [{ stop: () => calls.push("track") }] } };
  const context = { sessionCallbacksRef: { current: { serverCapture: capture } }, serverDictationRef: ref, dictationRef: { current: { phase: "idle" } }, dictationPrefsRef: { current: { enabled: true } }, loadVoiceStages: () => ({ inputProvider: "handy" }), preferenceStorage: {}, draftOwner: "owner", turnOwner: { current: "owner" }, currentFreeOnly: { current: false }, wsRef: { current: { halted: false } }, overlayOpenRef: { current: false }, voiceActiveRef: { current: false }, voiceSession: { current: null }, isLiveVoiceOccupied: () => false, interruptSpeakPlayback: () => {}, createDictationRecorder: async () => recorder, currentVoiceScope: { current: "scope" }, voiceScope: "scope", active: null, crypto: { randomUUID: () => "operation" }, setNotice: () => {}, setError: () => {}, commitDictation: value => calls.push(value.type), dictationBaseRef: { current: "" }, draftRef: { current: "" } };
  context.stopServerDictation = callback(commandSource, "stopServerDictation", context);
  const start = callback(commandSource, "startServerDictation", context)(); await Promise.resolve(); assert.deepEqual(calls, ["start"]);
  assert.equal(context.stopServerDictation(), false); pendingStart.resolve(); await start;
  assert.deepEqual(calls, ["start", "cancel", "track", "cancel", "track"]); assert.equal(ref.current, null); assert.equal(capture.pending, false);
});

test("a late server recorder with failed cleanup remains retained after pending creation", async () => {
  const pending = deferred(), calls = [], capture = { generation: 0, pending: false, interrupted: false }, ref = { current: null };
  const recorder = { start: async () => calls.push("start"), cancel: () => { calls.push("cancel"); throw Error("fixture"); }, stream: { getTracks: () => [{ stop: () => calls.push("track") }] } };
  const context = { sessionCallbacksRef: { current: { serverCapture: capture } }, serverDictationRef: ref, dictationRef: { current: { phase: "idle" } }, dictationPrefsRef: { current: { enabled: true } }, loadVoiceStages: () => ({ inputProvider: "handy" }), preferenceStorage: {}, draftOwner: "owner", turnOwner: { current: "owner" }, currentFreeOnly: { current: false }, wsRef: { current: { halted: false } }, overlayOpenRef: { current: false }, voiceActiveRef: { current: false }, voiceSession: { current: null }, isLiveVoiceOccupied: () => false, interruptSpeakPlayback: () => {}, createDictationRecorder: () => pending.promise, currentVoiceScope: { current: "scope" }, voiceScope: "scope", active: null, crypto: { randomUUID: () => "operation" }, setNotice: () => {}, setError: () => {}, commitDictation: value => calls.push(value.type), dictationBaseRef: { current: "" }, draftRef: { current: "" } };
  context.stopServerDictation = callback(commandSource, "stopServerDictation", context); const start = callback(commandSource, "startServerDictation", context)(); context.stopServerDictation(); pending.resolve(recorder); await start;
  assert.deepEqual(calls, ["cancel", "track"]); assert.equal(ref.current, recorder); assert.equal(capture.pending, false); assert.equal(capture.interrupted, true);
});

test("page interruption during server recorder stop prevents transcription and retries microphone cleanup", async () => {
  const pending = deferred(), calls = [], capture = { generation: 0, pending: false, interrupted: false };
  const recorder = { captureOwner: "owner", captureScope: "scope", inputProvider: "handy", stop: () => { calls.push("stop"); return pending.promise; }, cancel: () => calls.push("cancel"), stream: { getTracks: () => [{ stop: () => calls.push("track") }] } };
  const context = { sessionCallbacksRef: { current: { serverCapture: capture } }, serverDictationRef: { current: recorder }, dictationRef: { current: { phase: "idle" } }, turnOwner: { current: "owner" }, currentVoiceScope: { current: "scope" }, commitDictation: value => calls.push(value.type), setNotice: () => {}, blobToBase64: () => { calls.push("encode"); }, stopBrowserDictation: () => {} };
  context.stopServerDictation = callback(commandSource, "stopServerDictation", context);
  const finish = callback(commandSource, "finishServerDictation", context)(); assert.equal(capture.pending, true); assert.equal(context.stopServerDictation(), false);
  pending.resolve({ blob: { size: 100 }, mime: "audio/webm" }); await finish;
  assert.deepEqual(calls, ["stop_begin", "stop", "cancel", "track"]); assert.equal(context.serverDictationRef.current, null); assert.equal(capture.pending, false);
});

test("disabling dictation independently attempts server and browser cleanup and reports failure", () => {
  for (const failed of ["none", "server", "browser"]) {
    const calls = [], notices = [], next = { enabled: false }, prefs = { current: { enabled: true } };
    const context = { preferenceStorage: { setItem: () => calls.push("saved") }, VOICE_PREFS: "prefs", setDictationPrefs: () => {}, dictationPrefsRef: prefs, stopServerDictation: () => { calls.push("server"); if (failed === "server") throw Error("fixture"); return true; }, cancelBrowserDictation: () => { calls.push("browser"); return failed !== "browser"; }, setNotice: value => notices.push(value), setError: value => calls.push(value), window: { dispatchEvent: () => calls.push("event") }, Event: class {} };
    callback(commandSource, "updateDictationPreferences", context)(next);
    assert.equal(prefs.current, next); assert.deepEqual(calls, ["saved", "server", "browser", "event"]);
    assert.equal(notices.length, failed === "none" ? 0 : 1); if (notices.length) assert.match(notices[0], /shutdown is unconfirmed/);
  }
});

test("emergency stop requests both dictation cleanups even if either fails", async () => {
  for (const failed of ["none", "browser", "server"]) {
    const calls = [], notices = [], wsRef = { current: { halted: false, schedules: [] } };
    const context = { stopVoiceSession: () => { calls.push("voice"); return true; }, cancelBrowserDictation: () => { calls.push("browser"); if (failed === "browser") throw Error("fixture"); return true; }, stopServerDictation: () => { calls.push("server"); return failed !== "server"; }, clearedStop: { current: true }, wsRef, turnAbort: { current: null }, agentAbort: { current: null }, turnOwner: { current: "owner" }, stopSyncFlight: { current: null }, setError: () => {}, setWs: fn => { wsRef.current = fn(wsRef.current); }, pushAudit: ws => ws, haltFleet: ws => ws, setStopSync: () => {}, setNotice: value => notices.push(value), setExecutionHalt: async () => { calls.push("sync"); return { ok: true }; } };
    await callback(commandSource, "pressEmergencyStop", context)(); assert.deepEqual(calls, ["voice", "browser", "server", "sync"]); assert.equal(wsRef.current.halted, true);
    assert.equal(notices.at(-1).includes("Voice shutdown could not be confirmed"), failed !== "none");
  }
});

test("failed recorder setup retains an acquired stream if cleanup remains unconfirmed", async () => {
  const calls = [], notices = [], capture = { generation: 0, pending: false, interrupted: false }, ref = { current: null };
  const cleanupRecorder = { cancel: () => { calls.push("cancel"); throw Error("fixture"); }, stream: { getTracks: () => [{ stop: () => { calls.push("track"); throw Error("fixture"); } }] } };
  const context = { sessionCallbacksRef: { current: { serverCapture: capture } }, serverDictationRef: ref, dictationRef: { current: { phase: "idle" } }, dictationPrefsRef: { current: { enabled: true } }, loadVoiceStages: () => ({ inputProvider: "handy" }), preferenceStorage: {}, draftOwner: "owner", turnOwner: { current: "owner" }, currentFreeOnly: { current: false }, wsRef: { current: { halted: false } }, overlayOpenRef: { current: false }, voiceActiveRef: { current: false }, voiceSession: { current: null }, isLiveVoiceOccupied: () => false, interruptSpeakPlayback: () => {}, createDictationRecorder: async () => { throw { cleanupRecorder }; }, currentVoiceScope: { current: "scope" }, voiceScope: "scope", active: null, crypto: { randomUUID: () => "operation" }, setNotice: value => notices.push(value), setError: () => {}, commitDictation: value => calls.push(value.type), dictationBaseRef: { current: "" }, draftRef: { current: "" } };
  context.stopServerDictation = callback(commandSource, "stopServerDictation", context);
  await callback(commandSource, "startServerDictation", context)();
  assert.equal(ref.current, cleanupRecorder); assert.deepEqual(calls, ["cancel", "track", "stop_error"]); assert.equal(capture.pending, false); assert.equal(capture.interrupted, true); assert.match(notices.at(-1), /shutdown is unconfirmed/);
});

test("Speak exposes failed recorded-audio shutdown and an explicit retry", () => {
  let pending = false, review = false, attempts = 0; const notices = [];
  const output = { recordedAudioShutdownUnconfirmed: true, interrupt: () => false, stopHtmlAudio: () => ++attempts > 1 };
  const context = { speechCutRef: { current: false }, speechCutReason: { current: null }, tabReviewRef: { current: false }, setTabReview: value => { review = value; }, setAudioStopPending: value => { pending = value; }, haltedRef: { current: false }, callGeneration: { current: 0 }, mediaGeneration: { current: 0 }, stopVideo: () => {}, sharedAudioOutput: output, props: { onEmergencyStop: () => {} }, window: { speechSynthesis: { cancel() {} } }, setReply: () => {}, setConnecting: () => {}, setAsking: () => {}, setNotice: value => notices.push(value) };
  callback(stageSource, "cutSpeech", context)("owner");
  assert.equal(pending, true); assert.equal(review, true);
  const retry = callback(stageSource, "retryRecordedAudioStop", context);
  retry(); assert.equal(pending, true); assert.match(notices.at(-1), /still unconfirmed/);
  retry(); assert.equal(pending, false); assert.match(notices.at(-1), /does not prove physical silence/);
  assert.match(stageSource.text, /aria-label="Audio shutdown recovery"/);
  assert.match(stageSource.text, /Retry audio shutdown/);
});

test("Speak does not start another voice mode after a failed recorded-audio stop", () => {
  let pending = false, notice = "";
  const state = { props: { onStopSelected: () => false }, sharedAudioOutput: { recordedAudioShutdownUnconfirmed: true }, setAudioStopPending: value => { pending = value; }, setNotice: value => { notice = value; } };
  assert.equal(callback(stageSource, "stopSelectedForTransition", state)(), false);
  assert.equal(pending, true); assert.match(notice, /retry shutdown first/);
  state.props.onStopSelected = () => true; state.sharedAudioOutput.recordedAudioShutdownUnconfirmed = false;
  assert.equal(callback(stageSource, "stopSelectedForTransition", state)(), true);
});

test("audio retry remains available until browser synthesis also accepts cancellation", () => {
  let pending = true, speechFailed = true, recordedStops = 0, notices = [];
  const context = { props: { onStopSelected: () => !speechFailed }, sharedAudioOutput: { stopHtmlAudio: () => { recordedStops++; return true; } }, window: { speechSynthesis: {} }, cancelBrowserSpeech: () => !speechFailed, isMessageSpeechStopUnconfirmed: () => speechFailed, setAudioStopPending: value => { pending = value; }, setNotice: value => notices.push(value) };
  const retry = callback(stageSource, "retryRecordedAudioStop", context);
  retry(); assert.equal(pending, true); assert.equal(recordedStops, 1); assert.match(notices.at(-1), /still unconfirmed/);
  speechFailed = false; retry(); assert.equal(pending, false); assert.equal(recordedStops, 2); assert.match(notices.at(-1), /does not prove physical silence/);
});

test("message speech shutdown still attempts other stops if playback abort throws", () => {
  let attempts = 0, fails = true; const notices = [];
  const token = { abort() {} };
  const context = { browserPlaybackAbort: { current: { abort() { if (fails) throw Error("fixture"); } } }, speakAbortRef: { current: token }, sharedAudioOutput: {}, window: { speechSynthesis: {} }, interruptMessageSpeak: () => { attempts++; return true; }, setSpeakingMessageId: () => {}, setSpeaking: () => {}, setAvatarPresence: () => {}, setNotice: value => notices.push(value) };
  const stop = callback(commandSource, "interruptSpeakPlayback", context);
  assert.equal(stop(), false); assert.equal(attempts, 1); assert.equal(context.speakAbortRef.current, token); assert.match(notices.at(-1), /shutdown could not be confirmed/);
  fails = false; assert.equal(stop(), true); assert.equal(attempts, 2); assert.equal(context.speakAbortRef.current, null);
});
