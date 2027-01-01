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
    body: "You can drag the 3D brain and the gold A emblem to turn them. As soon as you type or queue a message, the brain steps aside so your text stays crystal clear.",
    targetSelector: '[data-testid="empty-state-brain-3d"]',
  },
  {
    id: "where-tasks-go",
    area: "Tasks & modes",
    title: "Where your work goes",
    body: "Use Chat for questions, Work / Build for coding tasks and files, Speak for live voice, and Intelligence for shared memory and video calls.",
    targetSelector: "nav.workspace-mode-strip",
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
    body: "Your messages appear on the right and replies on the left with nearly invisible borders so your focus stays on the words.",
    targetSelector: '[data-testid="conversation-scroll-area"]',
  },
  {
    id: "silent-router",
    area: "Edge control",
    title: "Quiet Nyx module router",
    body: "The small edge button lets you check active free AI routing, version contracts, and updates without blocking your chat.",
    targetSelector: '[data-testid="silent-edge-router-trigger"]',
  },
  {
    id: "phone-app",
    area: "Phone Control App",
    title: "Separate Phone Control App",
    body: "The Phone Control App runs separately on your phone while you speak. Once paired, Mind OS shows its status and lets you stop it—Mind OS never taps your phone directly, and sensitive actions always ask first.",
    targetSelector: '[data-testid="silent-edge-router-trigger"]',
  },
  {
    id: "connect-providers",
    area: "Connections",
    title: "Subscriptions & Google Colab",
    body: "Open Connections to link free-first API keys, check official local CLI harnesses (Codex, Claude Code, Gemini CLI, Ollama), or download a Google Colab notebook.",
    targetSelector: '[data-testid="silent-edge-router-trigger"]',
  },
] as const;

export const BUILTIN_GUIDED_MANIFEST: GuidedOnboardingManifest = {
  schemaVersion: 1,
  source: "builtin",
  steps: [...DEFAULT_GUIDED_STEPS],
};

export type NeonSystemSnapshot = {
  activeRouteLabel?: string;
  freeProviders?: readonly string[];
  phonePaired?: boolean;
  phoneDeviceName?: string;
  memoryItemCount?: number;
  hostMode?: "local" | "cloud";
  colabConnected?: boolean;
};

/**
 * Generates a validated Neon-driven onboarding manifest from live system state
 * so guidance automatically reflects what is actually connected after updates.
 */
export function buildNeonLiveOnboardingManifest(snapshot: NeonSystemSnapshot): GuidedOnboardingManifest {
  const freeList = (snapshot.freeProviders ?? []).filter(Boolean).slice(0, 5);
  const routeSummary = snapshot.activeRouteLabel?.trim()
    || (freeList.length > 0 ? `Active free routes: ${freeList.join(", ")}.` : "No active free route detected yet—check Connections.");
  const phoneSummary = snapshot.phonePaired
    ? `${cleanText(snapshot.phoneDeviceName, 48) || "Your phone"} is paired. Mind OS shows status and emergency stop; all touches stay local on the phone with 3-tier safety confirmation.`
    : "No phone is paired yet. The Phone Control App is separate from Mind OS—install it, pair once, and keep sensitive actions confirmation-gated locally.";
  const memCount = typeof snapshot.memoryItemCount === "number" && Number.isFinite(snapshot.memoryItemCount)
    ? Math.max(0, Math.round(snapshot.memoryItemCount))
    : 0;
  const hostNote = snapshot.hostMode === "local"
    ? "Local desktop host detected: official CLIs (Codex, Claude Code, Gemini CLI, Ollama) can be checked directly."
    : "Cloud web mode active: use free-first API keys, Google Colab notebooks, or pair your desktop host for local CLI harnesses.";

  const dynamicSteps: GuidedCueStep[] = [
    DEFAULT_GUIDED_STEPS[0]!,
    DEFAULT_GUIDED_STEPS[1]!,
    DEFAULT_GUIDED_STEPS[2]!,
    DEFAULT_GUIDED_STEPS[3]!,
    {
      id: "neon-live-router",
      area: "Live Nyx routing",
      title: "Current AI route map",
      body: cleanText(`${routeSummary} Updates and version contracts live inside the quiet edge button.`, 320),
      targetSelector: '[data-testid="silent-edge-router-trigger"]',
    },
    {
      id: "neon-phone-status",
      area: "Phone Control App",
      title: snapshot.phonePaired ? "Phone Control App paired" : "Pair Phone Control App",
      body: cleanText(phoneSummary, 320),
      targetSelector: '[data-testid="silent-edge-router-trigger"]',
    },
    {
      id: "neon-memory-connections",
      area: "Memory & compute",
      title: "Shared memory & hosting",
      body: cleanText(
        `${memCount > 0 ? `${memCount} shared items are indexed across Chat, Speak, Build, and Intelligence.` : "Chat, Speak, Build, and Intelligence share one memory spine once you add chats or files."} ${hostNote}${snapshot.colabConnected ? " Google Colab runtime connected." : ""}`,
        320,
      ),
      targetSelector: '[data-testid="silent-edge-router-trigger"]',
    },
  ];

  return {
    schemaVersion: 1,
    source: "neon",
    steps: dynamicSteps,
  };
}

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
