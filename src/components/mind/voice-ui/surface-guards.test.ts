import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_OVERLAY_TRANSCRIPT_CHARS,
  normalizeLiveSpeakState,
  normalizeVoiceOverlayPhase,
  normalizeVoiceUiState,
  sanitizeOverlayTranscript,
} from "./surface-guards.ts";

const here = dirname(fileURLToPath(import.meta.url));
const mindDir = join(here, "..");

describe("voice-ui surface-guards", () => {
  it("normalizes valid and invalid VoiceOverlayPhase tokens safely", () => {
    const valid = [
      "idle",
      "requesting_mic",
      "getting_session",
      "connecting",
      "listening",
      "processing",
      "speaking",
      "interrupted",
      "error",
    ] as const;
    for (const phase of valid) {
      assert.equal(normalizeVoiceOverlayPhase(phase), phase);
    }
    for (const invalid of ["", "unknown", "LISTENING", "constructor", "toString", "__proto__", null, undefined, 42, {}]) {
      assert.equal(normalizeVoiceOverlayPhase(invalid), "idle");
    }
  });

  it("normalizes valid and invalid VoiceUiState tokens safely", () => {
    const valid = ["idle", "listening", "thinking", "speaking", "interrupted"] as const;
    for (const state of valid) {
      assert.equal(normalizeVoiceUiState(state), state);
    }
    for (const invalid of ["", "error", "muted", "constructor", "valueOf", null, undefined, 0]) {
      assert.equal(normalizeVoiceUiState(invalid), "idle");
    }
  });

  it("normalizes valid and invalid LiveSpeakState tokens safely", () => {
    const valid = [
      "off",
      "connecting",
      "listening",
      "user-speaking",
      "assistant-speaking",
      "interrupted",
      "muted",
      "error",
    ] as const;
    for (const state of valid) {
      assert.equal(normalizeLiveSpeakState(state), state);
    }
    for (const invalid of ["", "idle", "speaking", "constructor", "toString", null, undefined, NaN]) {
      assert.equal(normalizeLiveSpeakState(invalid), "off");
    }
  });

  it("sanitizes overlay transcripts by stripping control/bidi chars and clamping safely", () => {
    assert.equal(sanitizeOverlayTranscript("Hello \u0000\u202Eworld\u0007  "), "Hello world");
    assert.equal(sanitizeOverlayTranscript(null), "");
    assert.equal(sanitizeOverlayTranscript(undefined), "");
    assert.equal(sanitizeOverlayTranscript(123), "");
    const long = "a".repeat(MAX_OVERLAY_TRANSCRIPT_CHARS + 50);
    assert.equal(sanitizeOverlayTranscript(long).length, MAX_OVERLAY_TRANSCRIPT_CHARS);
    // Does not split a trailing UTF-16 surrogate pair at the cap boundary
    const withEmoji = "a".repeat(9) + "😀";
    assert.equal(sanitizeOverlayTranscript(withEmoji, 10), "a".repeat(9));
  });

  it("wires surface guards into VoiceModeOverlay, VoicePicker, VoiceModeBadge, VoiceModeStage, LiveSpeakControl, and LiveVoiceBar", () => {
    const overlay = readFileSync(join(mindDir, "voice-mode-overlay.tsx"), "utf8");
    assert.ok(overlay.includes("normalizeVoiceOverlayPhase(props.phase)"));
    assert.ok(overlay.includes("sanitizeOverlayTranscript(props.transcript)"));
    assert.ok(overlay.includes("speaking && props.onInterrupt"));
    assert.ok(overlay.includes('phase === "error" && props.onRetry'));
    assert.ok(overlay.includes('event.key === "Escape"'));

    const picker = readFileSync(join(mindDir, "voice-picker.tsx"), "utf8");
    assert.ok(picker.includes("resolveXaiVoiceId(props.value)"));
    assert.ok(picker.includes("resolveXaiVoiceId(event.target.value)"));

    const badge = readFileSync(join(mindDir, "voice-mode-badge.tsx"), "utf8");
    assert.ok(badge.includes("parseVoiceMode(props.mode)"));
    assert.ok(badge.includes('mode === "direct" ? "Orchestrator" : "Direct"'));

    const stage = readFileSync(join(here, "voice-mode-stage.tsx"), "utf8");
    assert.ok(stage.includes("normalizeVoiceUiState(props.state)"));
    assert.ok(stage.includes('aria-modal={props.overlay ? "true" : undefined}'));
    assert.ok(stage.includes("aria-pressed={Boolean(props.muted)}"));

    const speakControl = readFileSync(join(here, "live-speak-control.tsx"), "utf8");
    assert.ok(speakControl.includes("normalizeLiveSpeakState(props.state)"));
    assert.ok(speakControl.includes("clampVoiceLevel(props.level)"));

    const uiBar = readFileSync(join(here, "live-voice-bar.tsx"), "utf8");
    assert.ok(uiBar.includes("normalizeLiveSpeakState(props.state)"));
    assert.ok(uiBar.includes("Boolean(props.plusOpen && !props.disabled)"));
  });
});
