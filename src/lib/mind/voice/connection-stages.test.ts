import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createVoiceConnectState,
  enterStage,
  failStage,
  normalizeVoiceConnectError,
  stageTimeoutMessage,
  VOICE_STAGE_TIMEOUT_MS,
} from "./connection-stages.ts";

describe("voice connection stages", () => {
  it("builds labeled stages and timeout errors", () => {
    assert.equal(enterStage("getting_session").status, "Getting session…");
    assert.equal(VOICE_STAGE_TIMEOUT_MS, 10_000);
    assert.match(stageTimeoutMessage("connecting"), /Connecting.*timed out/i);
    const failed = failStage("getting_session", "Unauthorized");
    assert.equal(failed.stage, "error");
    assert.match(failed.error ?? "", /Getting session/);
  });

  it("maps Unauthorized to a clear sign-in / local preview message", () => {
    assert.match(normalizeVoiceConnectError(new Error("Unauthorized")), /Sign in is required/);
  });

  it("normalizes blank errors, plain error objects, and invalid timeout values safely", () => {
    assert.equal(normalizeVoiceConnectError(new Error("   ")), "Unknown error");
    assert.equal(normalizeVoiceConnectError("  "), "Unknown error");
    assert.equal(normalizeVoiceConnectError({}), "Unknown error");
    assert.match(normalizeVoiceConnectError({ message: "Unauthorized" }), /Sign in is required/);
    assert.equal(normalizeVoiceConnectError({ message: "  Socket reset  " }), "Socket reset");
    assert.equal(failStage("connecting", "   ").error, "Connecting… failed: Unknown error");
    assert.match(stageTimeoutMessage("connecting", Number.NaN), /timed out after 10s/);
    assert.match(stageTimeoutMessage("connecting", -500), /timed out after 10s/);
    assert.equal(enterStage("bogus" as never).stage, "idle");
  });
  it("handles null-prototype errors, throwing getters/toString, and non-string stages safely", () => {
    const nullProto = Object.create(null);
    assert.equal(normalizeVoiceConnectError(nullProto), "Unknown error");

    const throwingGetter = {
      get message() {
        throw new Error("getter boom");
      },
    };
    assert.equal(normalizeVoiceConnectError(throwingGetter), "Unknown error");

    const throwingToString = {
      toString() {
        throw new Error("toString boom");
      },
    };
    assert.equal(normalizeVoiceConnectError(throwingToString), "Unknown error");
    assert.equal(enterStage(null as never).stage, "idle");
    assert.equal(failStage(null as never, null as never).error, "Voice mode failed: Unknown error");
    assert.match(stageTimeoutMessage(null as never), /^Voice timed out after 10s/);
    // Strips C0/C1/BiDi control characters from error strings
    assert.equal(failStage("connecting", "bad\u0007\u202Emsg\u009F").error, "Connecting… failed: badmsg");
    assert.equal(failStage("connecting", "\u0000\u202E").error, "Connecting… failed: Unknown error");
    assert.equal(normalizeVoiceConnectError(new Error("reset\u0000\u202E")), "reset");
  });

  it("clamps oversized error strings without splitting surrogates, bounds extreme timeouts, and freezes VOICE_STAGE_LABEL (cycle 668)", () => {
    const huge = "x".repeat(499) + "😀" + "y".repeat(200);
    const failed = failStage("connecting", huge);
    const errPart = (failed.error ?? "").replace(/^Connecting… failed: /, "");
    assert.ok(errPart.length <= 500);
    assert.equal(errPart.endsWith("\uD83D"), false);

    const normalized = normalizeVoiceConnectError(new Error(huge));
    assert.ok(normalized.length <= 500);
    assert.equal(normalized.endsWith("\uD83D"), false);

    // Extreme / sub-ms timeouts fall back to 10s, while fractional timeouts format cleanly
    assert.match(stageTimeoutMessage("connecting", Number.MAX_VALUE), /timed out after 10s/);
    assert.match(stageTimeoutMessage("connecting", 0.0001), /timed out after 10s/);
    assert.match(stageTimeoutMessage("connecting", 1500), /timed out after 1\.5s/);
  });
  it("freezes returned states, single-reads Error.message, and bounds raw error scanning (cycle 701)", () => {
    assert.equal(Object.isFrozen(createVoiceConnectState()), true);
    assert.equal(Object.isFrozen(enterStage("connecting")), true);
    assert.equal(Object.isFrozen(failStage("connecting", "reset")), true);

    class FlippingError extends Error {
      reads = 0;
      get message() {
        this.reads += 1;
        return this.reads === 1 ? "transient reset" : "Unauthorized";
      }
    }
    const err = new FlippingError();
    assert.equal(normalizeVoiceConnectError(err), "transient reset");
    assert.equal(err.reads, 1);

    const padded = "a".repeat(5_000) + " unauthorized";
    const normalized = normalizeVoiceConnectError(new Error(padded));
    assert.equal(normalized.length, 500);
    assert.equal(normalized, "a".repeat(500));
  });
});
