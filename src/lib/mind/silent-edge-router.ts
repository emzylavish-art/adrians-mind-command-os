/**
 * Pure state normalization and route gating for the Silent Edge Module Router
 * (Nyx built-in gateway status + separate Phone Control App pairing status).
 * Strictly honest: zero fabricated telemetry, zero secret/keyEnv disclosure.
 */

import { RELEASE_VERSION_CONTRACTS } from "./phone-control-contract.ts";

export const SILENT_ROUTER_EVENTS = {
  OPEN_GUIDE: "amcos:open-guide",
} as const;

export type GatewayProbeSummary = {
  status: "unprobed" | "ready" | "degraded" | "unavailable";
  activeRouteLabel: string;
  freeProviders: string[];
};

export type PhonePairingSummary = {
  state: "unpaired" | "manifest-ready" | "unavailable";
  label: string;
  platformHint: string;
  touchAuthority: "local-phone-only";
};

export const INITIAL_GATEWAY_PROBE: GatewayProbeSummary = {
  status: "unprobed",
  activeRouteLabel: "Not checked yet",
  freeProviders: [],
};

export const INITIAL_PHONE_PAIRING: PhonePairingSummary = {
  state: "unpaired",
  label: "Unpaired · Separate mobile execution app",
  platformHint: "Android AccessibilityService (primary) · iOS cloud build",
  touchAuthority: "local-phone-only",
};

const HIDDEN_ROUTES = new Set(["/login", "/unauthorized"]);

export function shouldRenderSilentRouter(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  return !HIDDEN_ROUTES.has(normalized);
}

/**
 * Safely normalizes `GET /api/mind/gateway-router` JSON into honest UI state
 * without exposing secret values, internal base URLs, or `keyEnv` names.
 */
export function normalizeGatewayProbe(payload: unknown): GatewayProbeSummary {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { status: "unavailable", activeRouteLabel: "Unavailable", freeProviders: [] };
  }
  const obj = payload as Record<string, unknown>;
  if (obj.ok === false) {
    return { status: "unavailable", activeRouteLabel: "Sign in or configure Groq / Gemini", freeProviders: [] };
  }
  const rawProviders = Array.isArray(obj.providers)
    ? obj.providers
    : Array.isArray(obj.available)
      ? obj.available
      : Array.isArray(obj.candidates)
        ? obj.candidates
        : [];
  const freeProviders: string[] = [];
  for (const item of rawProviders) {
    if (typeof item === "string" && item.trim()) {
      const clean = item.trim();
      if (!/(?:_API_KEY|_SECRET|_TOKEN|keyEnv|sk-|gsk_|AIza|Bearer)/i.test(clean)) {
        freeProviders.push(clean);
      }
    } else if (item && typeof item === "object") {
      const row = item as Record<string, unknown>;
      const id = typeof row.id === "string" ? row.id : typeof row.provider === "string" ? row.provider : "";
      const usable = row.available === true || row.configured === true || row.enabled === true;
      if (id && usable && !freeProviders.includes(id)) {
        freeProviders.push(id);
      }
    }
  }
  const unique = [...new Set(freeProviders)];
  if (unique.length > 0) {
    return {
      status: "ready",
      activeRouteLabel: unique[0]!,
      freeProviders: unique,
    };
  }
  const fallbackRoute = typeof obj.activeRoute === "string" && obj.activeRoute.trim() && !/(?:_API_KEY|_SECRET|_TOKEN|sk-|gsk_|AIza)/i.test(obj.activeRoute)
    ? obj.activeRoute.trim()
    : "";
  if (fallbackRoute) {
    return { status: "ready", activeRouteLabel: fallbackRoute, freeProviders: [fallbackRoute] };
  }
  return {
    status: "degraded",
    activeRouteLabel: "No verified free route reported",
    freeProviders: [],
  };
}

export function normalizePairingProbe(payload: unknown): PhonePairingSummary {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {
      ...INITIAL_PHONE_PAIRING,
      state: "unavailable",
      label: "Pairing manifest unavailable",
    };
  }
  const obj = payload as Record<string, unknown>;
  if (obj.ok === false) {
    return {
      ...INITIAL_PHONE_PAIRING,
      state: "unpaired",
      label: "Unpaired · Sign in to verify pairing manifest",
    };
  }
  return {
    ...INITIAL_PHONE_PAIRING,
    state: "manifest-ready",
    label: "Unpaired · Pairing contract ready",
  };
}

export const SILENT_ROUTER_CONTRACT_LABEL = `v${RELEASE_VERSION_CONTRACTS.mindOs} · Nyx ${RELEASE_VERSION_CONTRACTS.nyxGateway} · Phone ${RELEASE_VERSION_CONTRACTS.phoneControlApp}`;
