import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILTIN_GUIDED_MANIFEST,
  buildNeonLiveOnboardingManifest,
  resolveGuidedManifest,
} from "./guided-onboarding.ts";

test("built-in onboarding covers core non-developer surfaces", () => {
  const ids = BUILTIN_GUIDED_MANIFEST.steps.map((s) => s.id);
  assert.ok(ids.includes("surface-brain"));
  assert.ok(ids.includes("where-tasks-go"));
  assert.ok(ids.includes("hold-to-queue"));
  assert.ok(ids.includes("quiet-containers"));
  assert.ok(ids.includes("silent-router"));
  assert.ok(ids.includes("phone-app"));
  assert.ok(ids.includes("connect-providers"));
});

test("buildNeonLiveOnboardingManifest adapts copy from real system state", () => {
  const manifest = buildNeonLiveOnboardingManifest({
    activeRouteLabel: "Groq free · llama-3.3-70b",
    freeProviders: ["Groq", "Gemini"],
    phonePaired: true,
    phoneDeviceName: "Pixel 9",
    memoryItemCount: 12,
    hostMode: "local",
    colabConnected: true,
  });
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.source, "neon");
  const validated = resolveGuidedManifest(manifest);
  assert.equal(validated.source, "neon");
  assert.equal(validated.steps.length, 7);
  const joined = validated.steps.map((s) => `${s.title} ${s.body}`).join(" ");
  assert.match(joined, /Groq free/);
  assert.match(joined, /Pixel 9 is paired/);
  assert.match(joined, /12 shared items/);
  assert.match(joined, /Local desktop host detected/);
  assert.match(joined, /Google Colab runtime connected/);
});

test("buildNeonLiveOnboardingManifest handles unpaired cloud mode honestly", () => {
  const manifest = buildNeonLiveOnboardingManifest({
    phonePaired: false,
    hostMode: "cloud",
    memoryItemCount: 0,
  });
  const joined = manifest.steps.map((s) => `${s.title} ${s.body}`).join(" ");
  assert.match(joined, /No phone is paired yet/);
  assert.match(joined, /Cloud web mode active/);
});
