import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideBargeInCutoff } from "./barge-in.ts";

describe("voice-live barge-in", () => {
  it("cuts mid-delta when assistant is playing and cancel allowed", () => {
    const r = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: 0,
      nowMs: 5000,
      cancelAllowed: true,
    });
    assert.equal(r.cut, true);
    assert.equal(r.sendCancel, true);
  });

  it("honors echo guard shortly after assistant audio starts", () => {
    const r = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: 1000,
      nowMs: 1100,
      cancelAllowed: true,
      echoGuardMs: 400,
    });
    assert.equal(r.cut, false);
    assert.equal(r.reason, "echo_guard");
  });

  it("does nothing when idle / budget exhausted", () => {
    assert.equal(
      decideBargeInCutoff({
        assistantPlaying: false,
        speakingStartedAtMs: null,
        nowMs: 1,
        cancelAllowed: true,
      }).reason,
      "idle",
    );
    assert.equal(
      decideBargeInCutoff({
        assistantPlaying: true,
        speakingStartedAtMs: 0,
        nowMs: 9999,
        cancelAllowed: false,
      }).reason,
      "budget_exhausted",
    );
  });

  it("handles non-finite or zero echoGuardMs and non-finite speakingStartedAtMs safely", () => {
    // NaN echoGuardMs falls back to default 400ms guard (does NOT disable echo guard)
    const nanGuard = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: 1000,
      nowMs: 1100,
      cancelAllowed: true,
      echoGuardMs: Number.NaN,
    });
    assert.equal(nanGuard.cut, false);
    assert.equal(nanGuard.reason, "echo_guard");

    // 0 echoGuardMs disables echo guard even on slight clock skew
    const zeroGuard = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: 1000,
      nowMs: 995,
      cancelAllowed: true,
      echoGuardMs: 0,
    });
    assert.equal(zeroGuard.cut, true);
    assert.equal(zeroGuard.reason, "speech_started");

    // Negative echoGuardMs clamps to 0
    const negGuard = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: 1000,
      nowMs: 1010,
      cancelAllowed: true,
      echoGuardMs: -250,
    });
    assert.equal(negGuard.cut, true);

    // Non-finite speakingStartedAtMs treats start as unknown (0) so barge-in proceeds
    const nanStarted = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: Number.NaN,
      nowMs: 1010,
      cancelAllowed: true,
    });
    assert.equal(nanStarted.cut, true);

    // Non-finite nowMs during active echo-guard fails closed into echo_guard
    const nanNow = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: 1000,
      nowMs: Number.NaN,
      cancelAllowed: true,
      echoGuardMs: 400,
    });
    assert.equal(nanNow.cut, false);
    assert.equal(nanNow.reason, "echo_guard");
  });

  it("evaluates lazy cancelAllowed callback only after idle and echo_guard checks pass", () => {
    let calls = 0;
    const consume = () => {
      calls += 1;
      return true;
    };
    assert.equal(
      decideBargeInCutoff({
        assistantPlaying: false,
        speakingStartedAtMs: null,
        nowMs: 1000,
        cancelAllowed: consume,
      }).reason,
      "idle",
    );
    assert.equal(calls, 0, "idle must not burn cancel budget");

    assert.equal(
      decideBargeInCutoff({
        assistantPlaying: true,
        speakingStartedAtMs: 1000,
        nowMs: 1200,
        cancelAllowed: consume,
        echoGuardMs: 400,
      }).reason,
      "echo_guard",
    );
    assert.equal(calls, 0, "echo_guard must not burn cancel budget");

    const ok = decideBargeInCutoff({
      assistantPlaying: true,
      speakingStartedAtMs: 1000,
      nowMs: 1500,
      cancelAllowed: consume,
      echoGuardMs: 400,
    });
    assert.equal(ok.cut, true);
    assert.equal(calls, 1, "eligible barge-in consumes cancel budget exactly once");
  });

  it("hardens decideBargeInCutoff against nullish/array inputs, non-boolean flags, and throwing cancelAllowed callbacks (Cycle 672)", () => {
    assert.deepEqual(decideBargeInCutoff(null as unknown as Parameters<typeof decideBargeInCutoff>[0]), {
      cut: false,
      sendCancel: false,
      reason: "idle",
    });
    assert.deepEqual(decideBargeInCutoff([] as unknown as Parameters<typeof decideBargeInCutoff>[0]), {
      cut: false,
      sendCancel: false,
      reason: "idle",
    });
    assert.deepEqual(
      decideBargeInCutoff({
        assistantPlaying: "yes" as unknown as boolean,
        speakingStartedAtMs: 1000,
        nowMs: 2000,
        cancelAllowed: true,
      }),
      { cut: false, sendCancel: false, reason: "idle" },
    );
    assert.deepEqual(
      decideBargeInCutoff({
        assistantPlaying: true,
        speakingStartedAtMs: 1000,
        nowMs: 2000,
        cancelAllowed: () => {
          throw new Error("budget error");
        },
      }),
      { cut: false, sendCancel: false, reason: "budget_exhausted" },
    );
    assert.deepEqual(
      decideBargeInCutoff({
        assistantPlaying: true,
        speakingStartedAtMs: 1000,
        nowMs: 2000,
        cancelAllowed: "yes" as unknown as boolean,
      }),
      { cut: false, sendCancel: false, reason: "budget_exhausted" },
    );
  });

  it("isolates hostile property getters on decideBargeInCutoff input (Cycle 691)", () => {
    const hostilePlaying = {
      get assistantPlaying(): boolean {
        throw new Error("playing getter boom");
      },
      speakingStartedAtMs: 1000,
      nowMs: 2000,
      cancelAllowed: true,
    };
    assert.deepEqual(decideBargeInCutoff(hostilePlaying), {
      cut: false,
      sendCancel: false,
      reason: "idle",
    });

    const hostileNow = {
      assistantPlaying: true,
      speakingStartedAtMs: 1000,
      get nowMs(): number {
        throw new Error("nowMs getter boom");
      },
      cancelAllowed: true,
      echoGuardMs: 400,
    };
    assert.deepEqual(decideBargeInCutoff(hostileNow), {
      cut: false,
      sendCancel: false,
      reason: "echo_guard",
    });

    const hostileGuardAndStarted = {
      assistantPlaying: true,
      get speakingStartedAtMs(): number | null {
        throw new Error("started getter boom");
      },
      get echoGuardMs(): number {
        throw new Error("guard getter boom");
      },
      nowMs: 2000,
      cancelAllowed: true,
    };
    assert.deepEqual(decideBargeInCutoff(hostileGuardAndStarted), {
      cut: true,
      sendCancel: true,
      reason: "speech_started",
    });
  });

  it("single-reads flipping cancelAllowed getter and freezes returned cutoff snapshots (Cycle 708)", () => {
    let reads = 0;
    const flipping = {
      assistantPlaying: true,
      speakingStartedAtMs: 1000,
      nowMs: 2000,
      get cancelAllowed(): () => boolean {
        reads += 1;
        if (reads > 1) throw new Error("second read boom");
        return () => true;
      },
    };
    const res = decideBargeInCutoff(flipping);
    assert.deepEqual(res, { cut: true, sendCancel: true, reason: "speech_started" });
    assert.equal(reads, 1);
    assert.equal(Object.isFrozen(res), true);

    const idleRes = decideBargeInCutoff({
      assistantPlaying: false,
      speakingStartedAtMs: null,
      nowMs: 2000,
      cancelAllowed: true,
    });
    assert.equal(Object.isFrozen(idleRes), true);
  });
});
