import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createDictationMachine,
  MAX_DICTATION_DRAFT_CHARS,
  reduceDictation,
} from "./dictation-machine.ts";

describe("dictation state machine", () => {
  it("start -> stop -> inserted", () => {
    let state = createDictationMachine("Hello");
    state = reduceDictation(state, { type: "start" });
    assert.equal(state.phase, "recording");
    assert.match(state.status ?? "", /Dictation recording/);
    state = reduceDictation(state, { type: "level", level: 0.4 });
    state = reduceDictation(state, { type: "stop_begin" });
    assert.equal(state.phase, "transcribing");
    state = reduceDictation(state, { type: "stop_inserted", text: "world" });
    assert.equal(state.phase, "idle");
    assert.equal(state.draft, "Hello world");
    assert.match(state.status ?? "", /inserted/);
  });

  it("start -> cancel -> cleared", () => {
    let state = createDictationMachine("Keep");
    state = reduceDictation(state, { type: "start" });
    state = reduceDictation(state, { type: "cancel" });
    assert.equal(state.phase, "idle");
    assert.equal(state.draft, "Keep");
    assert.match(state.status ?? "", /cancelled/);
  });

  it("start -> toggle stops into transcribing", () => {
    let state = createDictationMachine("");
    state = reduceDictation(state, { type: "toggle" });
    assert.equal(state.phase, "recording");
    state = reduceDictation(state, { type: "toggle" });
    assert.equal(state.phase, "transcribing");
  });

  it("overlay_open cancels recording and clears status", () => {
    let state = createDictationMachine("x");
    state = reduceDictation(state, { type: "start" });
    state = reduceDictation(state, { type: "overlay_open" });
    assert.equal(state.phase, "idle");
    assert.equal(state.status, null);
    assert.equal(state.draft, "x");
  });

  it("silent or empty stop reports no speech detected", () => {
    let state = createDictationMachine("");
    state = reduceDictation(state, { type: "start" });
    state = reduceDictation(state, { type: "stop_begin" });
    state = reduceDictation(state, { type: "stop_silent" });
    assert.equal(state.phase, "idle");
    assert.match(state.status ?? "", /No speech detected/);

    state = reduceDictation(createDictationMachine(""), { type: "start" });
    state = reduceDictation(state, { type: "stop_begin" });
    state = reduceDictation(state, { type: "stop_empty" });
    assert.match(state.status ?? "", /No speech detected/);
  });

  it("ignores non-finite level values and clamps peakLevel to [0, 1]", () => {
    let state = reduceDictation(createDictationMachine(""), { type: "start" });
    state = reduceDictation(state, { type: "level", level: 0.25 });
    state = reduceDictation(state, { type: "level", level: Number.NaN });
    state = reduceDictation(state, { type: "level", level: Number.POSITIVE_INFINITY });
    state = reduceDictation(state, { type: "level", level: -5 });
    assert.equal(state.peakLevel, 0.25);
    state = reduceDictation(state, { type: "level", level: 2.5 });
    assert.equal(state.peakLevel, 1);
  });

  it("falls back to non-empty status on blank stop_error message", () => {
    let state = reduceDictation(createDictationMachine("draft"), { type: "start" });
    state = reduceDictation(state, { type: "stop_error", message: "   " });
    assert.equal(state.phase, "idle");
    assert.equal(state.draft, "draft");
    assert.match(state.status ?? "", /Dictation failed/);
  });

  it("ignores stale stop_* events once idle and tolerates malformed runtime actions/payloads", () => {
    const initial = createDictationMachine(null as unknown as string);
    assert.equal(initial.draft, "");

    // After cancel or overlay_open, stale async STT completions must not mutate draft or status
    let state = reduceDictation(createDictationMachine("Keep"), { type: "start" });
    state = reduceDictation(state, { type: "stop_begin" });
    state = reduceDictation(state, { type: "cancel" });
    const cancelledSnapshot = state;
    assert.equal(reduceDictation(state, { type: "stop_inserted", text: "stale" }), cancelledSnapshot);
    assert.equal(reduceDictation(state, { type: "stop_empty" }), cancelledSnapshot);
    assert.equal(reduceDictation(state, { type: "stop_silent" }), cancelledSnapshot);
    assert.equal(reduceDictation(state, { type: "stop_error", message: "late err" }), cancelledSnapshot);

    // Nullish/malformed action and non-string payloads during active dictation
    assert.equal(reduceDictation(state, null as never), state);
    let rec = reduceDictation(createDictationMachine("Base"), { type: "start" });
    rec = reduceDictation(rec, { type: "stop_inserted", text: null as unknown as string });
    assert.equal(rec.phase, "idle");
    assert.equal(rec.draft, "Base");
    assert.match(rec.status ?? "", /No speech detected/);

    let errRec = reduceDictation(createDictationMachine("Base"), { type: "start" });
    errRec = reduceDictation(errRec, { type: "stop_error", message: null as unknown as string });
    assert.equal(errRec.phase, "idle");
    assert.match(errRec.status ?? "", /Dictation failed/);

    let ctlRec = reduceDictation(createDictationMachine("Base"), { type: "start" });
    ctlRec = reduceDictation(ctlRec, { type: "stop_error", message: "bad\x07\u202E msg" });
    assert.equal(ctlRec.status, "bad msg");
  });

  it("strips control characters in stop_inserted and falls back to stop_empty when empty after stripping", () => {
    let state = reduceDictation(createDictationMachine("Hi"), { type: "start" });
    state = reduceDictation(state, { type: "stop_begin" });
    state = reduceDictation(state, { type: "stop_inserted", text: "\u0000\u001bthere\u0007" });
    assert.equal(state.phase, "idle");
    assert.equal(state.draft, "Hi there");

    let empty = reduceDictation(createDictationMachine("Keep"), { type: "start" });
    empty = reduceDictation(empty, { type: "stop_begin" });
    empty = reduceDictation(empty, { type: "stop_inserted", text: "\u0000\u0007\u001f" });
    assert.equal(empty.phase, "idle");
    assert.equal(empty.draft, "Keep");
    assert.match(empty.status ?? "", /No speech detected/);
  });

  it("guards nullish state, malformed draft/peakLevel, and clamps oversized stop_inserted and stop_error payloads (cycle 668)", () => {
    // Null/primitive state recovers to fresh idle machine
    const recovered = reduceDictation(null as never, { type: "start" });
    assert.equal(recovered.phase, "idle");
    assert.equal(recovered.draft, "");

    // Corrupted peakLevel and non-string draft are normalized
    const corrupted = {
      phase: "recording" as const,
      draft: 123 as unknown as string,
      status: null,
      peakLevel: 99,
    };
    const levelled = reduceDictation(corrupted, { type: "level", level: 0.3 });
    assert.equal(levelled.peakLevel, 1);
    assert.equal(levelled.draft, "");

    const transcribing = reduceDictation(corrupted, { type: "stop_begin" });
    assert.equal(transcribing.peakLevel, 1);
    assert.equal(transcribing.draft, "");

    // Oversized transcript and error message are clamped without splitting surrogates
    let rec = reduceDictation(createDictationMachine(""), { type: "start" });
    const hugeTranscript = "a".repeat(3999) + "😀" + "b".repeat(500);
    rec = reduceDictation(rec, { type: "stop_inserted", text: hugeTranscript });
    assert.ok(rec.draft.length <= 4000);
    assert.equal(rec.draft.endsWith("\uD83D"), false);

    let errRec = reduceDictation(createDictationMachine("Keep"), { type: "start" });
    const hugeErr = "e".repeat(499) + "😀" + "z".repeat(200);
    errRec = reduceDictation(errRec, { type: "stop_error", message: hugeErr });
    assert.ok((errRec.status ?? "").length <= 500);
    assert.equal((errRec.status ?? "").endsWith("\uD83D"), false);
  });

  it("guards hostile state/action getters, avoids spreading extra fields, and rejects corrupted phases (Cycle 697)", () => {
    const hostileAction = {
      get type() {
        throw new Error("action type boom");
      },
    };
    const base = createDictationMachine("Keep");
    assert.equal(reduceDictation(base, hostileAction as never), base);

    let extraGetterCalled = false;
    const stateWithExtra = {
      phase: "idle" as const,
      draft: "Hi",
      status: null,
      peakLevel: 0,
      get extra() {
        extraGetterCalled = true;
        throw new Error("extra getter boom");
      },
    };
    const started = reduceDictation(stateWithExtra as unknown as Parameters<typeof reduceDictation>[0], {
      type: "start",
    });
    assert.equal(started.phase, "recording");
    assert.equal(extraGetterCalled, false);
    assert.equal("extra" in started, false);

    const corruptedPhase = {
      phase: "bogus" as unknown as "idle",
      draft: "Keep",
      status: null,
      peakLevel: 0,
    };
    assert.equal(reduceDictation(corruptedPhase, { type: "stop_inserted", text: "injected" }), corruptedPhase);
    assert.equal(reduceDictation(corruptedPhase, { type: "cancel" }), corruptedPhase);
  });

  it("freezes returned state snapshots and bounds raw multi-hundred-KB payloads before control-char stripping (Cycle 750)", () => {
    const initial = createDictationMachine("Hi");
    assert.equal(Object.isFrozen(initial), true);

    const started = reduceDictation(initial, { type: "start" });
    assert.equal(Object.isFrozen(started), true);

    const hugeRaw = "\u0000" + "a".repeat(100_000);
    const inserted = reduceDictation(started, { type: "stop_inserted", text: hugeRaw });
    assert.equal(Object.isFrozen(inserted), true);
    assert.equal(inserted.phase, "idle");
    assert.equal(inserted.draft, "Hi " + "a".repeat(4000));

    const started2 = reduceDictation(createDictationMachine(""), { type: "start" });
    const hugeErr = "\u0007" + "e".repeat(100_000);
    const errored = reduceDictation(started2, { type: "stop_error", message: hugeErr });
    assert.equal(Object.isFrozen(errored), true);
    assert.equal(errored.phase, "idle");
    assert.equal(errored.status, "e".repeat(500));
  });

  it("rejects array state/action and bounds oversized draft before trimEnd (Cycle 766)", () => {
    const arrState = Object.assign([], { phase: "recording", draft: "hi", status: null, peakLevel: 0 });
    const reset = reduceDictation(arrState as unknown as Parameters<typeof reduceDictation>[0], { type: "stop_inserted", text: "ok" });
    assert.equal(reset.phase, "idle");
    assert.equal(reset.draft, "");
    assert.equal(Object.isFrozen(reset), true);

    const base = createDictationMachine("Keep");
    const arrAction = Object.assign([], { type: "start" });
    assert.equal(reduceDictation(base, arrAction as unknown as Parameters<typeof reduceDictation>[1]), base);

    const hugeDraft = "x".repeat(MAX_DICTATION_DRAFT_CHARS + 50_000) + "   ";
    const bounded = createDictationMachine(hugeDraft);
    assert.equal(bounded.draft.length, MAX_DICTATION_DRAFT_CHARS);
    const started = reduceDictation(bounded, { type: "start" });
    const inserted = reduceDictation(started, { type: "stop_inserted", text: "hello" });
    assert.equal(inserted.phase, "idle");
    assert.equal(inserted.draft.endsWith(" hello"), true);
    assert.equal(inserted.draft.length, MAX_DICTATION_DRAFT_CHARS + 6);
  });
});
