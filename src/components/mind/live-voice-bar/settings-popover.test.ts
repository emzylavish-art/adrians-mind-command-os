import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PIPELINE_MODE_OPTIONS,
  formatPipelineTransportStatus,
  shouldCloseSettingsOnEscape,
  shouldCloseSettingsOnOutsideClick,
} from "./settings-popover.ts";

describe("live-voice settings popover", () => {
  it("closes on Esc only when open", () => {
    assert.equal(shouldCloseSettingsOnEscape("Escape", true), true);
    assert.equal(shouldCloseSettingsOnEscape("Escape", false), false);
    assert.equal(shouldCloseSettingsOnEscape("Enter", true), false);
  });

  it("closes on outside click but not on gear/panel", () => {
    assert.equal(
      shouldCloseSettingsOnOutsideClick({
        settingsOpen: true,
        clickInsideSettings: false,
        clickOnSettingsButton: false,
      }),
      true,
    );
    assert.equal(
      shouldCloseSettingsOnOutsideClick({
        settingsOpen: true,
        clickInsideSettings: true,
        clickOnSettingsButton: false,
      }),
      false,
    );
    assert.equal(
      shouldCloseSettingsOnOutsideClick({
        settingsOpen: true,
        clickInsideSettings: false,
        clickOnSettingsButton: true,
      }),
      false,
    );
  });

  it("lists all three speak pipeline mode options in priority order", () => {
    assert.deepEqual(
      PIPELINE_MODE_OPTIONS.map((o) => o.id),
      ["pipecat", "whisper_loop", "xai_realtime"],
    );
    assert.deepEqual(
      PIPELINE_MODE_OPTIONS.map((o) => o.label),
      ["Pipecat", "Whisper", "xAI Realtime"],
    );
  });

  it("formats normal transport status for pipecat, whisper_loop, and xai_realtime", () => {
    assert.deepEqual(
      formatPipelineTransportStatus({
        pipelineMode: "pipecat",
        requestedPipelineMode: "pipecat",
        activeTransport: "pipecat",
        fallbackReason: null,
      }),
      {
        badge: "Pipecat",
        transportLabel: "Local WS (Pipecat)",
        fallbackMessage: null,
        isFallback: false,
      },
    );

    assert.deepEqual(
      formatPipelineTransportStatus({
        pipelineMode: "whisper_loop",
        requestedPipelineMode: "whisper_loop",
        activeTransport: "pipecat",
        fallbackReason: null,
      }),
      {
        badge: "Whisper",
        transportLabel: "Local WS (Pipecat)",
        fallbackMessage: null,
        isFallback: false,
      },
    );

    assert.deepEqual(
      formatPipelineTransportStatus({
        pipelineMode: "xai_realtime",
        requestedPipelineMode: "xai_realtime",
        activeTransport: "xai_realtime",
        fallbackReason: null,
      }),
      {
        badge: "Direct",
        transportLabel: "Direct (xAI Realtime)",
        fallbackMessage: null,
        isFallback: false,
      },
    );
  });

  it("reports honest fallback status when requested Pipecat mode falls back to xAI Realtime", () => {
    const status = formatPipelineTransportStatus({
      pipelineMode: "xai_realtime",
      requestedPipelineMode: "pipecat",
      activeTransport: "xai_realtime",
      fallbackReason: "Pipecat WS unavailable at ws://127.0.0.1:8765/ws",
    });
    assert.equal(status.badge, "Direct");
    assert.equal(status.transportLabel, "Direct (xAI Realtime)");
    assert.equal(status.isFallback, true);
    assert.equal(
      status.fallbackMessage,
      "Fallback from Pipecat to Direct: Pipecat WS unavailable at ws://127.0.0.1:8765/ws",
    );
  });
});
