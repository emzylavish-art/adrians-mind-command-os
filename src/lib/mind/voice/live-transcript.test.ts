import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_LIVE_TRANSCRIPT_CHARS,
  clampLiveTranscript,
  resolveLiveTranscriptDisplay,
  shouldClearLiveTranscriptOnModeSwitch,
} from "./live-transcript.ts";

describe("live transcript harden", () => {
  it("renders as plain text and caps length", () => {
    assert.equal(clampLiveTranscript("<b>hi</b>"), "<b>hi</b>");
    assert.equal(clampLiveTranscript("a".repeat(MAX_LIVE_TRANSCRIPT_CHARS + 50)).length, MAX_LIVE_TRANSCRIPT_CHARS);
    assert.equal(clampLiveTranscript("\u0000hello\u0007"), "hello");
    assert.equal(clampLiveTranscript(null), "");
  });

  it("guards non-finite, zero, and negative max limits and strips C1/BiDi controls", () => {
    assert.equal(clampLiveTranscript("a".repeat(MAX_LIVE_TRANSCRIPT_CHARS + 20), Number.NaN).length, MAX_LIVE_TRANSCRIPT_CHARS);
    assert.equal(clampLiveTranscript("a".repeat(MAX_LIVE_TRANSCRIPT_CHARS + 20), Number.POSITIVE_INFINITY).length, MAX_LIVE_TRANSCRIPT_CHARS);
    assert.equal(clampLiveTranscript("hello world", 0), "");
    assert.equal(clampLiveTranscript("hello world", -5), "");
    assert.equal(clampLiveTranscript("hello world", 5.9), "hello");
    assert.equal(clampLiveTranscript("\u0085\u202Ehello\u2066"), "hello");
  });

  it("avoids splitting UTF-16 surrogate pairs and trims trailing whitespace at cap", () => {
    assert.equal(clampLiveTranscript("ab😀cd", 3), "ab");
    assert.equal(clampLiveTranscript("ab😀cd", 4), "ab😀");
    assert.equal(clampLiveTranscript("hello   world", 7), "hello");
  });

  it("prefers final over interim and clears on mode switch", () => {
    assert.equal(resolveLiveTranscriptDisplay({ interim: "hel", final: "hello" }), "hello");
    assert.equal(resolveLiveTranscriptDisplay({ interim: "hel", final: "" }), "hel");
    assert.equal(resolveLiveTranscriptDisplay(null), "");
    assert.equal(shouldClearLiveTranscriptOnModeSwitch("direct", "orchestrator"), true);
    assert.equal(shouldClearLiveTranscriptOnModeSwitch("direct", "direct"), false);
  });

  it("normalizes whitespace when checking mode switches", () => {
    assert.equal(shouldClearLiveTranscriptOnModeSwitch(" direct ", "direct"), false);
    assert.equal(shouldClearLiveTranscriptOnModeSwitch("direct", "   "), false);
    assert.equal(shouldClearLiveTranscriptOnModeSwitch("   ", "orchestrator"), false);
    assert.equal(shouldClearLiveTranscriptOnModeSwitch(" direct ", " orchestrator "), true);
  });

  it("strips LRM/RLM/ALM bidi marks, caps oversized max at 4000, and guards non-object display input (cycle 669)", () => {
    assert.equal(clampLiveTranscript("\u061C\u200Ehello\u200F"), "hello");
    assert.equal(clampLiveTranscript("x".repeat(5_000), 100_000).length, 4_000);
    assert.equal(resolveLiveTranscriptDisplay("not-an-object" as unknown as { final?: string }), "");
    assert.equal(shouldClearLiveTranscriptOnModeSwitch("direct\u200E", "direct"), false);
    assert.equal(shouldClearLiveTranscriptOnModeSwitch("direct\u061C", "orchestrator"), true);
  });
  it("guards hostile getters, reads input.max once, and bounds oversized raw scans (cycle 698)", () => {
    let maxReads = 0;
    const hostileInput = {
      get final(): string {
        throw new Error("hostile final");
      },
      get interim(): string {
        return "  fallback interim  ";
      },
      get max(): number {
        maxReads += 1;
        return 8;
      },
    };
    assert.equal(resolveLiveTranscriptDisplay(hostileInput), "fallback");
    assert.equal(maxReads, 1);

    const throwingMax = {
      final: "hello world",
      get max(): number {
        throw new Error("hostile max");
      },
    };
    assert.equal(resolveLiveTranscriptDisplay(throwingMax), "hello world");

    const huge = "a".repeat(80_000);
    assert.equal(clampLiveTranscript(huge, 10), "aaaaaaaaaa");
    assert.equal(shouldClearLiveTranscriptOnModeSwitch("a".repeat(80_000), "b".repeat(80_000)), true);
  });
  it("rejects array inputs with attached properties in resolveLiveTranscriptDisplay (cycle 768)", () => {
    const arrInput = [] as unknown as { final?: string; interim?: string; max?: number };
    arrInput.final = "should-be-ignored";
    arrInput.interim = "also-ignored";
    arrInput.max = 50;
    assert.equal(resolveLiveTranscriptDisplay(arrInput), "");
  });
});
