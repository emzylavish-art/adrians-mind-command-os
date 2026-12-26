import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BARGE_IN_ECHO_GUARD_MS,
  BARGE_IN_HOLD_MS,
  BARGE_IN_RMS_THRESHOLD,
  MAX_BARGE_IN_STATUS_CHARS,
  SPEAKING_MIN_VISIBLE_MS,
  createBargeInState,
  isInEchoGuard,
  reduceBargeIn,
  shouldCutPlayback,
  speakingMinVisibleMet,
} from "./barge-in.ts";

describe("barge-in cutoff state machine", () => {
  it("cuts on speech_started while speaking after echo-guard", () => {
    let state = createBargeInState();
    state = reduceBargeIn(state, { type: "session_speaking" });
    state = reduceBargeIn(state, { type: "tick", dtMs: BARGE_IN_ECHO_GUARD_MS + 10 });
    const next = reduceBargeIn(state, { type: "speech_started" });
    assert.equal(next.phase, "interrupted");
    assert.match(next.status, /Interrupted/);
    assert.equal(shouldCutPlayback(state, next), true);
  });

  it("ignores speech_started during echo-guard (TTS must not barge itself)", () => {
    let state = reduceBargeIn(createBargeInState(), { type: "session_speaking" });
    assert.equal(isInEchoGuard(state), true);
    const next = reduceBargeIn(state, { type: "speech_started" });
    assert.equal(next.phase, "speaking");
    assert.equal(shouldCutPlayback(state, next), false);
  });

  it("ignores local RMS during echo-guard then cuts after hold", () => {
    let state = reduceBargeIn(createBargeInState(), { type: "session_speaking" });
    state = reduceBargeIn(state, {
      type: "local_rms",
      level: BARGE_IN_RMS_THRESHOLD + 0.5,
      dtMs: 100,
    });
    assert.equal(state.phase, "speaking");
    assert.equal(state.hotMs, 0);
    // Advance past echo guard via ticks
    state = reduceBargeIn(state, { type: "tick", dtMs: BARGE_IN_ECHO_GUARD_MS });
    state = reduceBargeIn(state, {
      type: "local_rms",
      level: BARGE_IN_RMS_THRESHOLD + 0.01,
      dtMs: 80,
    });
    assert.equal(state.phase, "speaking");
    const next = reduceBargeIn(state, {
      type: "local_rms",
      level: BARGE_IN_RMS_THRESHOLD + 0.2,
      dtMs: 80,
    });
    assert.equal(next.phase, "interrupted");
    assert.equal(shouldCutPlayback(state, next), true);
  });

  it("tracks speaking minimum visible time", () => {
    let state = reduceBargeIn(createBargeInState(), { type: "session_speaking" });
    assert.equal(speakingMinVisibleMet(state), false);
    state = reduceBargeIn(state, { type: "tick", dtMs: SPEAKING_MIN_VISIBLE_MS });
    assert.equal(speakingMinVisibleMet(state), true);
  });

  it("resets hotMs when RMS drops below threshold", () => {
    let state = reduceBargeIn(createBargeInState(), { type: "session_speaking" });
    state = reduceBargeIn(state, { type: "tick", dtMs: BARGE_IN_ECHO_GUARD_MS });
    state = reduceBargeIn(state, { type: "local_rms", level: 0.5, dtMs: 100 });
    state = reduceBargeIn(state, { type: "local_rms", level: 0.01, dtMs: 50 });
    assert.equal(state.hotMs, 0);
    assert.equal(state.phase, "speaking");
  });

  it("manual interrupt while speaking ignores echo-guard", () => {
    let state = reduceBargeIn(createBargeInState(), { type: "session_speaking" });
    state = reduceBargeIn(state, { type: "manual_interrupt" });
    assert.equal(state.phase, "interrupted");
    state = reduceBargeIn(state, { type: "resume_listening" });
    assert.equal(state.phase, "listening");
  });

  it("does not cut on speech_started while already listening", () => {
    let state = reduceBargeIn(createBargeInState(), { type: "session_listening" });
    const next = reduceBargeIn(state, { type: "speech_started" });
    assert.equal(next.phase, "listening");
    assert.equal(shouldCutPlayback(state, next), false);
  });

  it("uses hold constant", () => {
    assert.ok(BARGE_IN_HOLD_MS >= 100);
  });

  it("ignores non-finite dtMs and non-finite RMS levels without poisoning timers or falsely cutting", () => {
    let state = reduceBargeIn(createBargeInState(), { type: "session_speaking" });
    state = reduceBargeIn(state, { type: "tick", dtMs: Number.NaN });
    state = reduceBargeIn(state, { type: "tick", dtMs: Number.POSITIVE_INFINITY });
    assert.equal(state.speakingElapsedMs, 0);
    assert.equal(isInEchoGuard(state), true);

    state = reduceBargeIn(state, { type: "tick", dtMs: BARGE_IN_ECHO_GUARD_MS });
    state = reduceBargeIn(state, { type: "local_rms", level: Number.NaN, dtMs: BARGE_IN_HOLD_MS + 50 });
    assert.equal(state.phase, "speaking");
    assert.equal(state.hotMs, 0);

    state = reduceBargeIn(state, { type: "local_rms", level: Number.POSITIVE_INFINITY, dtMs: BARGE_IN_HOLD_MS + 50 });
    assert.equal(state.phase, "speaking");
    assert.equal(state.hotMs, 0);

    state = reduceBargeIn(state, { type: "local_rms", level: 0.5, dtMs: Number.NaN });
    assert.equal(state.phase, "speaking");
    assert.equal(state.hotMs, 0);
  });

  it("does not resurrect an idle session on delayed resume_listening", () => {
    const idle = createBargeInState();
    const next = reduceBargeIn(idle, { type: "resume_listening" });
    assert.equal(next.phase, "idle");
  });
  it("guards nullish actions, poisoned speakingElapsedMs, and echo-guard boundary straddling", () => {
    const poisoned = {
      phase: "speaking" as const,
      status: "Speaking…",
      hotMs: Number.NaN,
      speakingElapsedMs: Number.NaN,
    };
    assert.equal(isInEchoGuard(poisoned), true);
    assert.equal(speakingMinVisibleMet(poisoned), false);
    assert.equal(reduceBargeIn(poisoned, null as never), poisoned);
    assert.equal(shouldCutPlayback(null as never, poisoned), false);

    // A stalled frame straddling the echo-guard boundary must only count post-guard ms toward hotMs.
    let state = reduceBargeIn(createBargeInState(), { type: "session_speaking" });
    state = reduceBargeIn(state, { type: "tick", dtMs: BARGE_IN_ECHO_GUARD_MS - 100 });
    state = reduceBargeIn(state, {
      type: "local_rms",
      level: BARGE_IN_RMS_THRESHOLD + 0.3,
      dtMs: 200,
    });
    assert.equal(state.phase, "speaking");
    assert.equal(state.hotMs, 100);
    const cut = reduceBargeIn(state, {
      type: "local_rms",
      level: BARGE_IN_RMS_THRESHOLD + 0.3,
      dtMs: 60,
    });
    assert.equal(cut.phase, "interrupted");
    assert.equal(shouldCutPlayback(state, cut), true);
  });

  it("saturates extreme elapsed/dt additions instead of overflowing to Infinity and re-entering echo guard", () => {
    let state = reduceBargeIn(createBargeInState(), { type: "session_speaking" });
    state = reduceBargeIn(state, { type: "tick", dtMs: Number.MAX_VALUE });
    state = reduceBargeIn(state, { type: "tick", dtMs: Number.MAX_VALUE });
    assert.equal(Number.isFinite(state.speakingElapsedMs), true);
    assert.equal(isInEchoGuard(state), false);
    assert.equal(speakingMinVisibleMet(state), true);

    const cut = reduceBargeIn(state, {
      type: "local_rms",
      level: BARGE_IN_RMS_THRESHOLD + 0.2,
      dtMs: Number.MAX_VALUE,
    });
    assert.equal(cut.phase, "interrupted");
    assert.equal(shouldCutPlayback(state, cut), true);
  });

  it("guards idle speech_started resurrection, extreme finite ms saturation, non-speaking RMS cleanup, and non-object shouldCutPlayback (cycle 668)", () => {
    // Late server VAD speech_started must not resurrect an idle session
    const idle = createBargeInState();
    assert.equal(reduceBargeIn(idle, { type: "speech_started" }), idle);

    // Extreme finite dtMs saturates at MAX_SAFE_INTEGER
    let speaking = reduceBargeIn(idle, { type: "session_speaking" });
    speaking = reduceBargeIn(speaking, { type: "tick", dtMs: 1e300 });
    assert.equal(speaking.speakingElapsedMs, Number.MAX_SAFE_INTEGER);
    assert.equal(isInEchoGuard(speaking), false);

    // Non-speaking local_rms zeroes stale speakingElapsedMs and avoids reallocating clean state
    const dirtyListening = { phase: "listening" as const, status: "Listening…", hotMs: 40, speakingElapsedMs: 500 };
    const cleaned = reduceBargeIn(dirtyListening, { type: "local_rms", level: 0.9, dtMs: 50 });
    assert.equal(cleaned.hotMs, 0);
    assert.equal(cleaned.speakingElapsedMs, 0);
    assert.equal(reduceBargeIn(cleaned, { type: "local_rms", level: 0.9, dtMs: 50 }), cleaned);

    // manual_interrupt on clean interrupted state is idempotent without reallocation
    const interrupted = reduceBargeIn(speaking, { type: "manual_interrupt" });
    assert.equal(reduceBargeIn(interrupted, { type: "manual_interrupt" }), interrupted);

    // shouldCutPlayback rejects primitive inputs
    assert.equal(shouldCutPlayback("speaking" as never, interrupted), false);
    assert.equal(shouldCutPlayback(speaking, "interrupted" as never), false);
  });

  it("guards single-read hostile/flipping getters and freezes newly constructed states (cycle 702)", () => {
    const idle = createBargeInState();
    assert.equal(Object.isFrozen(idle), true);

    const speaking = reduceBargeIn(idle, { type: "session_speaking" });
    assert.equal(Object.isFrozen(speaking), true);

    // Flipping level getter on local_rms must be read only once
    let levelReads = 0;
    const postGuard = reduceBargeIn(speaking, { type: "tick", dtMs: BARGE_IN_ECHO_GUARD_MS });
    const hostileAction = {
      type: "local_rms" as const,
      dtMs: BARGE_IN_HOLD_MS,
      get level(): number {
        levelReads += 1;
        return levelReads === 1 ? BARGE_IN_RMS_THRESHOLD + 0.3 : 0;
      },
    };
    const cut = reduceBargeIn(postGuard, hostileAction);
    assert.equal(levelReads, 1);
    assert.equal(cut.phase, "interrupted");
    assert.equal(Object.isFrozen(cut), true);

    // Throwing getters on state must fail closed without throwing
    const hostileState = {
      get phase(): never {
        throw new Error("hostile phase");
      },
      get speakingElapsedMs(): never {
        throw new Error("hostile elapsed");
      },
    } as unknown as ReturnType<typeof createBargeInState>;
    assert.equal(isInEchoGuard(hostileState), false);
    assert.equal(speakingMinVisibleMet(hostileState), false);
    assert.equal(shouldCutPlayback(hostileState, cut), false);
  });
  it("sanitizes and bounds hostile status strings during tick and local_rms (cycle 754)", () => {
    const emoji = "\u{1F50A}";
    const dirtyStatus = "Speaking\u202E\x07 " + "x".repeat(MAX_BARGE_IN_STATUS_CHARS) + emoji;
    const dirtySpeaking = {
      phase: "speaking" as const,
      status: dirtyStatus,
      hotMs: 0,
      speakingElapsedMs: 100,
    };
    const ticked = reduceBargeIn(dirtySpeaking, { type: "tick", dtMs: 50 });
    assert.equal(ticked.status.length <= MAX_BARGE_IN_STATUS_CHARS, true);
    assert.equal(ticked.status.includes("\u202E"), false);
    assert.equal(ticked.status.includes("\x07"), false);
    const lastCode = ticked.status.charCodeAt(ticked.status.length - 1);
    assert.equal(lastCode >= 0xd800 && lastCode <= 0xdbff, false);

    // Control-only status falls back cleanly
    const blankStatus = reduceBargeIn(
      { phase: "speaking", status: "\x00\u202E   ", hotMs: 0, speakingElapsedMs: 100 },
      { type: "local_rms", level: 0.01, dtMs: 20 },
    );
    assert.equal(blankStatus.status, "Speaking…");
  });

  it("rejects array inputs passed as state or action (cycle 767)", () => {
    const arrState = Object.assign([], { phase: "speaking", status: "Speaking…", hotMs: 0, speakingElapsedMs: 100 });
    const arrAction = Object.assign([], { type: "session_speaking" });
    assert.equal(isInEchoGuard(arrState as unknown as ReturnType<typeof createBargeInState>), false);
    assert.equal(speakingMinVisibleMet(arrState as unknown as ReturnType<typeof createBargeInState>), false);
    assert.deepEqual(
      reduceBargeIn(arrState as unknown as ReturnType<typeof createBargeInState>, { type: "session_speaking" }),
      createBargeInState(),
    );
    const listening = reduceBargeIn(createBargeInState(), { type: "session_listening" });
    assert.equal(
      reduceBargeIn(listening, arrAction as unknown as Parameters<typeof reduceBargeIn>[1]),
      listening,
    );
    const arrCut = Object.assign([], { phase: "interrupted" });
    assert.equal(
      shouldCutPlayback(
        arrState as unknown as ReturnType<typeof createBargeInState>,
        arrCut as unknown as ReturnType<typeof createBargeInState>,
      ),
      false,
    );
  });
});
