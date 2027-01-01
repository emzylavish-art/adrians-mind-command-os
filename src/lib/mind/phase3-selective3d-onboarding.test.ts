import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  applyDragRotation,
  BRAIN_PITCH_MAX,
  BRAIN_PITCH_MIN,
  clampPitch,
  shouldShowEmptyStateBrain,
} from "../../components/mind/empty-state-brain-state.ts";
import {
  normalizeGatewayProbe,
  normalizePairingProbe,
  shouldRenderSilentRouter,
} from "./silent-edge-router.ts";
import {
  BUILTIN_GUIDED_MANIFEST,
  dismissGuidedTour,
  nextGuidedStep,
  prevGuidedStep,
  readGuidedState,
  resolveGuidedManifest,
  startGuidedTour,
} from "./guided-onboarding.ts";

describe("Phase 3 selective 3D empty-state brain state", () => {
  it("shows the 3D brain only when chat is completely empty", () => {
    assert.equal(shouldShowEmptyStateBrain({ hasMessages: false, draft: "", queuedCount: 0 }), true);
    assert.equal(shouldShowEmptyStateBrain({ hasMessages: false, draft: "   ", queuedCount: 0 }), true);
    assert.equal(shouldShowEmptyStateBrain({ hasMessages: true, draft: "", queuedCount: 0 }), false);
    assert.equal(shouldShowEmptyStateBrain({ hasMessages: false, draft: "hi", queuedCount: 0 }), false);
    assert.equal(shouldShowEmptyStateBrain({ hasMessages: false, draft: "", queuedCount: 1 }), false);
    assert.equal(shouldShowEmptyStateBrain({ hasMessages: false, draft: "", queuedCount: 0, busy: true }), false);
    assert.equal(shouldShowEmptyStateBrain({ hasMessages: false, draft: "", queuedCount: 0, hasAttachments: true }), false);
  });

  it("clamps pitch and applies drag rotation safely", () => {
    assert.equal(clampPitch(10), BRAIN_PITCH_MAX);
    assert.equal(clampPitch(-10), BRAIN_PITCH_MIN);
    assert.equal(clampPitch(Number.NaN), 0);
    const next = applyDragRotation({ yaw: 0, pitch: 0 }, 100, -50, 0.01);
    assert.equal(next.yaw, 1);
    assert.equal(next.pitch, -0.5);
  });
});

describe("Phase 3 silent edge router state", () => {
  it("hides on /login and /unauthorized and renders elsewhere", () => {
    assert.equal(shouldRenderSilentRouter("/login"), false);
    assert.equal(shouldRenderSilentRouter("/login/"), false);
    assert.equal(shouldRenderSilentRouter("/unauthorized"), false);
    assert.equal(shouldRenderSilentRouter("/"), true);
    assert.equal(shouldRenderSilentRouter("/dashboard"), true);
    assert.equal(shouldRenderSilentRouter("/explore"), true);
  });

  it("normalizes gateway-router responses honestly without leaking secrets or keyEnv", () => {
    assert.equal(normalizeGatewayProbe(null).status, "unavailable");
    assert.equal(normalizeGatewayProbe({ ok: false }).status, "unavailable");
    const ready = normalizeGatewayProbe({
      ok: true,
      providers: [
        { id: "groq", configured: true },
        { id: "gemini", available: true },
        { id: "openrouter", available: false },
        "GROQ_API_KEY",
        "sk-leak1234567890",
      ],
    });
    assert.equal(ready.status, "ready");
    assert.equal(ready.activeRouteLabel, "groq");
    assert.deepEqual(ready.freeProviders, ["groq", "gemini"]);
    const degraded = normalizeGatewayProbe({ ok: true, providers: [] });
    assert.equal(degraded.status, "degraded");
  });

  it("normalizes pairing probe honestly", () => {
    assert.equal(normalizePairingProbe(null).state, "unavailable");
    assert.equal(normalizePairingProbe({ ok: false }).state, "unpaired");
    assert.equal(normalizePairingProbe({ ok: true }).state, "manifest-ready");
  });
});

describe("Phase 3 non-developer guided onboarding", () => {
  it("includes Hold-to-Queue tip and manages tour transitions cleanly", () => {
    assert.ok(
      BUILTIN_GUIDED_MANIFEST.steps.some((s) => s.body.includes("Hold Send (or press Alt+Enter) to queue your next message.")),
    );
    assert.deepEqual(readGuidedState(null), { step: 0, dismissed: false, tourOpen: false });
    assert.deepEqual(readGuidedState("{broken"), { step: 0, dismissed: false, tourOpen: false });
    let s = startGuidedTour(readGuidedState(null));
    assert.equal(s.tourOpen, true);
    s = nextGuidedStep(s, 3);
    assert.equal(s.step, 1);
    s = prevGuidedStep(s);
    assert.equal(s.step, 0);
    s = nextGuidedStep(nextGuidedStep(nextGuidedStep(s, 3), 3), 3);
    assert.equal(s.dismissed, true);
    assert.equal(s.tourOpen, false);
    assert.equal(dismissGuidedTour(startGuidedTour(readGuidedState(null))).dismissed, true);
  });

  it("accepts valid Neon manifest override and falls back on corrupt payloads", () => {
    assert.equal(resolveGuidedManifest(null).source, "builtin");
    assert.equal(resolveGuidedManifest({ schemaVersion: 99, steps: [] }).source, "builtin");
    assert.equal(resolveGuidedManifest({ schemaVersion: 1, steps: [{ id: "", title: "", body: "" }] }).source, "builtin");
    const neon = resolveGuidedManifest({
      schemaVersion: 1,
      steps: [{ id: "neon-1", area: "Live", title: "Neon Step", body: "Dynamic map.", autoDismissMs: 8000 }],
    });
    assert.equal(neon.source, "neon");
    assert.equal(neon.steps.length, 1);
    assert.equal(neon.steps[0]?.autoDismissMs, 8000);
  });
});

describe("Phase 3 CSS static contract", () => {
  it("defines right/left near-invisible chat containers, gold tokens, Daylight polarity, and reduced motion", () => {
    const css = readFileSync(new URL("../../styles/mind-os-phase3-selective3d.css", import.meta.url), "utf8");
    assert.match(css, /--mind-gold:\s*#f5c96a/);
    assert.match(css, /html\[data-theme="light"\]/);
    assert.match(css, /article\.turn\.turn-user[\s\S]*align-self:\s*flex-end/);
    assert.match(css, /article\.turn\.turn-assistant[\s\S]*align-self:\s*flex-start/);
    assert.match(css, /background:\s*transparent\s*!important/);
    assert.match(css, /prefers-reduced-motion:\s*reduce/);
    assert.match(css, /data-motion="reduced"/);
    assert.match(css, /data-adrian-motion="reduce"/);
    const uncommented = css.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(uncommented, /#root\b/);
  });
});
