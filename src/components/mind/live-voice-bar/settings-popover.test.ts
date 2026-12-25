import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PIPELINE_MODE_OPTIONS,
  WIRE_SAMPLE_RATE_OPTIONS,
  createWsConfigGuard,
  formatPipecatHealthStatus,
  formatPipelineTransportStatus,
  formatWireSampleRateStatus,
  shouldCloseSettingsOnEscape,
  shouldCloseSettingsOnOutsideClick,
  validatePipecatWsUrl,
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

  it("validates Pipecat WebSocket URLs strictly", () => {
    assert.deepEqual(validatePipecatWsUrl("  ws://127.0.0.1:8765/ws  "), {
      ok: true,
      url: "ws://127.0.0.1:8765/ws",
    });
    assert.deepEqual(validatePipecatWsUrl("wss://voice.local:9443/ws"), {
      ok: true,
      url: "wss://voice.local:9443/ws",
    });
    assert.equal(validatePipecatWsUrl("").ok, false);
    assert.equal(validatePipecatWsUrl("http://127.0.0.1:8765/ws").ok, false);
    assert.equal(validatePipecatWsUrl("ws://").ok, false);
  });

  it("formats Pipecat WS health status across idle, checking, ok, and error states", () => {
    assert.deepEqual(formatPipecatHealthStatus({ status: "idle" }), {
      label: "Not tested",
      tone: "idle",
      detail: null,
    });
    assert.deepEqual(
      formatPipecatHealthStatus({ status: "checking", url: "ws://127.0.0.1:8765/ws" }),
      {
        label: "Checking...",
        tone: "checking",
        detail: "ws://127.0.0.1:8765/ws",
      },
    );
    assert.deepEqual(
      formatPipecatHealthStatus({
        status: "ok",
        url: "ws://127.0.0.1:8765/ws",
        latencyMs: 14,
      }),
      {
        label: "Reachable (14 ms)",
        tone: "ok",
        detail: "ws://127.0.0.1:8765/ws",
      },
    );
    assert.deepEqual(
      formatPipecatHealthStatus({
        status: "error",
        url: "ws://127.0.0.1:9999/ws",
        error: "WebSocket connection refused or failed.",
      }),
      {
        label: "Unreachable",
        tone: "error",
        detail: "WebSocket connection refused or failed.",
      },
    );
  });

  it("lists 16 kHz wideband and 8 kHz phone-width wire sample rate options and formats status", () => {
    assert.deepEqual(
      WIRE_SAMPLE_RATE_OPTIONS.map((o) => o.rate),
      [16_000, 8_000],
    );
    assert.deepEqual(
      WIRE_SAMPLE_RATE_OPTIONS.map((o) => o.kbps),
      [256, 128],
    );
    assert.deepEqual(formatWireSampleRateStatus(16_000), {
      label: "16 kHz",
      kbps: 256,
      detail: "Wideband (256 kbps PCM16)",
      negotiationLabel: null,
      negotiationTone: "idle",
    });
    assert.deepEqual(formatWireSampleRateStatus(8_000), {
      label: "8 kHz",
      kbps: 128,
      detail: "Phone-width narrowband (128 kbps PCM16)",
      negotiationLabel: null,
      negotiationTone: "idle",
    });
  });

  it("formats live server wire.config negotiation states honestly", () => {
    assert.deepEqual(
      formatWireSampleRateStatus(16_000, {
        active: true,
        activeTransport: "pipecat",
        negotiatedRate: null,
      }),
      {
        label: "16 kHz",
        kbps: 256,
        detail: "Wideband (256 kbps PCM16)",
        negotiationLabel: "Negotiating...",
        negotiationTone: "pending",
      },
    );
    assert.deepEqual(
      formatWireSampleRateStatus(8_000, {
        active: true,
        activeTransport: "pipecat",
        negotiatedRate: 8_000,
      }),
      {
        label: "8 kHz",
        kbps: 128,
        detail: "Phone-width narrowband (128 kbps PCM16)",
        negotiationLabel: "Server confirmed",
        negotiationTone: "confirmed",
      },
    );
    assert.deepEqual(
      formatWireSampleRateStatus(8_000, {
        active: true,
        activeTransport: "pipecat",
        negotiatedRate: 16_000,
      }),
      {
        label: "8 kHz",
        kbps: 128,
        detail: "Phone-width narrowband (128 kbps PCM16)",
        negotiationLabel: "Server @ 16 kHz",
        negotiationTone: "mismatch",
      },
    );
    assert.deepEqual(
      formatWireSampleRateStatus(8_000, {
        active: true,
        activeTransport: "xai_realtime",
        negotiatedRate: null,
      }),
      {
        label: "8 kHz",
        kbps: 128,
        detail: "Phone-width narrowband (128 kbps PCM16)",
        negotiationLabel: null,
        negotiationTone: "idle",
      },
    );
  });
  it("createWsConfigGuard invalidates stale health checks on URL edit, save, newer check, and dispose", () => {
    const guard = createWsConfigGuard();

    const h1 = guard.beginHealthCheck();
    assert.equal(h1.isCurrent(), true);

    // Newer health check invalidates earlier in-flight check
    const h2 = guard.beginHealthCheck();
    assert.equal(h1.isCurrent(), false);
    assert.equal(h2.isCurrent(), true);

    // Editing URL invalidates in-flight health check
    guard.invalidateHealthChecks();
    assert.equal(h2.isCurrent(), false);

    // Saving URL invalidates any in-flight health check and supersedes earlier save
    const h3 = guard.beginHealthCheck();
    const s1 = guard.beginUrlSave();
    assert.equal(h3.isCurrent(), false);
    assert.equal(s1.isCurrent(), true);

    const s2 = guard.beginUrlSave();
    assert.equal(s1.isCurrent(), false);
    assert.equal(s2.isCurrent(), true);

    // Dispose (unmount) invalidates both save and health tokens
    const h4 = guard.beginHealthCheck();
    assert.equal(h4.isCurrent(), true);
    guard.dispose();
    assert.equal(s2.isCurrent(), false);
    assert.equal(h4.isCurrent(), false);

    // React StrictMode remount: rearm() re-enables new requests while keeping pre-dispose tokens invalid
    guard.rearm();
    assert.equal(s2.isCurrent(), false);
    assert.equal(h4.isCurrent(), false);
    const h5 = guard.beginHealthCheck();
    const s3 = guard.beginUrlSave();
    assert.equal(h5.isCurrent(), false);
    assert.equal(s3.isCurrent(), true);
    const h6 = guard.beginHealthCheck();
    assert.equal(h6.isCurrent(), true);
  });

  it("rejects control characters in Pipecat WS URLs and guards non-finite health latency & negotiated sample rate", () => {
    const crlf = validatePipecatWsUrl("ws://127.0.0.1:8765/ws\r\nX-Injected: 1");
    assert.equal(crlf.ok, false);
    const nul = validatePipecatWsUrl("wss://voice.example.com/ws\u0000");
    assert.equal(nul.ok, false);
    const nonStr = validatePipecatWsUrl(null as unknown as string);
    assert.equal(nonStr.ok, false);

    assert.deepEqual(
      formatPipecatHealthStatus({ status: "ok", url: "ws://127.0.0.1:8765/ws", latencyMs: Number.NaN }),
      { label: "Reachable", tone: "ok", detail: "ws://127.0.0.1:8765/ws" },
    );
    assert.deepEqual(
      formatPipecatHealthStatus({ status: "ok", url: "ws://127.0.0.1:8765/ws", latencyMs: -10 }),
      { label: "Reachable", tone: "ok", detail: "ws://127.0.0.1:8765/ws" },
    );
    assert.deepEqual(
      formatPipecatHealthStatus({ status: "ok", url: "ws://127.0.0.1:8765/ws", latencyMs: 12.7 }),
      { label: "Reachable (13 ms)", tone: "ok", detail: "ws://127.0.0.1:8765/ws" },
    );

    for (const badRate of [Number.NaN, Number.POSITIVE_INFINITY, 0, -8_000]) {
      const status = formatWireSampleRateStatus(16_000, {
        active: true,
        activeTransport: "pipecat",
        negotiatedRate: badRate,
      });
      assert.equal(status.negotiationTone, "pending");
      assert.equal(status.negotiationLabel, "Negotiating...");
    }
  });

  it("createWsConfigGuard.invalidatePending cancels both in-flight URL saves and health checks", () => {
    const guard = createWsConfigGuard();
    const saveToken = guard.beginUrlSave();
    const healthToken = guard.beginHealthCheck();
    assert.equal(saveToken.isCurrent(), true);
    assert.equal(healthToken.isCurrent(), true);

    // User edits WS URL draft or triggers invalid save while an older save/check is in flight
    guard.invalidatePending();
    assert.equal(saveToken.isCurrent(), false);
    assert.equal(healthToken.isCurrent(), false);

    // Subsequent save/check tokens remain valid
    const nextSave = guard.beginUrlSave();
    const nextHealth = guard.beginHealthCheck();
    assert.equal(nextSave.isCurrent(), true);
    assert.equal(nextHealth.isCurrent(), true);
  });
});
