/**
 * Pure state and manifest validation for the non-developer Guided Onboarding layer.
 * Works standalone out of the box and accepts validated runtime updates from Neon
 * via `window.__AMCOS_NEON_GUIDE__` or `CustomEvent("amcos:neon-guide-update")`.
 */

export const GUIDED_ONBOARDING_KEY = "amcos.guided-onboarding.v1";
export const GUIDED_ONBOARDING_SCHEMA_VERSION = 1;
export const GUIDED_NEON_UPDATE_EVENT = "amcos:neon-guide-update";

export type GuidedCueStep = {
  id: string;
  area: string;
  title: string;
  body: string;
  targetSelector?: string;
  autoDismissMs?: number;
};

export type GuidedOnboardingManifest = {
  schemaVersion: 1;
  source: "builtin" | "neon";
  steps: GuidedCueStep[];
};

export type GuidedOnboardingState = {
  step: number;
  dismissed: boolean;
  tourOpen: boolean;
};

export const DEFAULT_GUIDED_STEPS: readonly GuidedCueStep[] = [
  {
    id: "surface-brain",
    area: "Main workspace",
    title: "Main workspace & 3D brain",
    body: "You can drag the 3D brain to turn it. As soon as you start typing or queue a message, it steps aside so your text stays clear.",
    targetSelector: '[data-testid="empty-state-brain-3d"]',
  },
  {
    id: "hold-to-queue",
    area: "Composer",
    title: "Queue your next send",
    body: "Tip: Hold Send (or press Alt+Enter) to queue your next message.",
    targetSelector: ".composer-send",
    autoDismissMs: 12000,
  },
  {
    id: "quiet-containers",
    area: "Conversation",
    title: "Calm conversation layout",
    body: "Your messages appear on the right and replies on the left with minimal borders so reading stays effortless.",
    targetSelector: '[data-testid="conversation-scroll-area"]',
  },
  {
    id: "silent-router",
    area: "Edge control",
    title: "Quiet system router",
    body: "The small edge button lets you check active AI routing without blocking your workspace.",
    targetSelector: '[data-testid="silent-edge-router-trigger"]',
  },
  {
    id: "phone-app",
    area: "Phone Control App",
    title: "Separate Phone Control App",
    body: "The Phone Control App runs on your phone while you speak and confirms sensitive actions locally. Mind OS only pairs with it—it never taps your phone directly.",
    targetSelector: '[data-testid="silent-edge-router-trigger"]',
  },
] as const;

export const BUILTIN_GUIDED_MANIFEST: GuidedOnboardingManifest = {
  schemaVersion: 1,
  source: "builtin",
  steps: [...DEFAULT_GUIDED_STEPS],
};

export function readGuidedState(raw: string | null): GuidedOnboardingState {
  if (!raw) return { step: 0, dismissed: false, tourOpen: false };
  try {
    const parsed = JSON.parse(raw) as { step?: unknown; dismissed?: unknown };
    const step = typeof parsed.step === "number" && Number.isInteger(parsed.step) ? parsed.step : 0;
    return {
      step: Math.max(0, step),
      dismissed: parsed.dismissed === true,
      tourOpen: false,
    };
  } catch {
    return { step: 0, dismissed: false, tourOpen: false };
  }
}

export function startGuidedTour(state: GuidedOnboardingState): GuidedOnboardingState {
  return { step: state.dismissed ? 0 : state.step, dismissed: false, tourOpen: true };
}

export function nextGuidedStep(state: GuidedOnboardingState, totalSteps: number): GuidedOnboardingState {
  const maxIndex = Math.max(0, totalSteps - 1);
  if (state.step >= maxIndex) return { step: maxIndex, dismissed: true, tourOpen: false };
  return { step: state.step + 1, dismissed: false, tourOpen: true };
}

export function prevGuidedStep(state: GuidedOnboardingState): GuidedOnboardingState {
  return { ...state, step: Math.max(0, state.step - 1), tourOpen: true };
}

export function dismissGuidedTour(state: GuidedOnboardingState): GuidedOnboardingState {
  return { ...state, dismissed: true, tourOpen: false };
}

function cleanText(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

/**
 * Validates an optional runtime manifest from Neon. Falls back cleanly to
 * the built-in plain-English manifest if the override is missing or invalid.
 */
export function resolveGuidedManifest(neonOverride?: unknown): GuidedOnboardingManifest {
  if (!neonOverride || typeof neonOverride !== "object" || Array.isArray(neonOverride)) {
    return BUILTIN_GUIDED_MANIFEST;
  }
  const obj = neonOverride as Record<string, unknown>;
  if (obj.schemaVersion !== GUIDED_ONBOARDING_SCHEMA_VERSION || !Array.isArray(obj.steps)) {
    return BUILTIN_GUIDED_MANIFEST;
  }
  const steps: GuidedCueStep[] = [];
  for (const rawStep of obj.steps.slice(0, 12)) {
    if (!rawStep || typeof rawStep !== "object" || Array.isArray(rawStep)) continue;
    const row = rawStep as Record<string, unknown>;
    const id = cleanText(row.id, 64);
    const area = cleanText(row.area, 64) || "Workspace";
    const title = cleanText(row.title, 100);
    const body = cleanText(row.body, 320);
    if (!id || !title || !body) continue;
    const targetSelector = typeof row.targetSelector === "string" && row.targetSelector.length <= 120
      ? row.targetSelector.trim()
      : undefined;
    const autoDismissMs = typeof row.autoDismissMs === "number" && row.autoDismissMs >= 2000 && row.autoDismissMs <= 60000
      ? Math.round(row.autoDismissMs)
      : undefined;
    steps.push({ id, area, title, body, ...(targetSelector ? { targetSelector } : {}), ...(autoDismissMs ? { autoDismissMs } : {}) });
  }
  if (steps.length === 0) return BUILTIN_GUIDED_MANIFEST;
  return {
    schemaVersion: 1,
    source: "neon",
    steps,
  };
}
