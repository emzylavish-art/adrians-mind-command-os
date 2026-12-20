/**
 * Integration self-diagnostics and unified capability discovery.
 *
 * Pure composition over the existing integration modules. It reads their
 * evidence shapes, performs NO network calls and NO writes, and produces one
 * unified view of:
 *   - capabilities the owner can currently reach (OAuth connectors, saved
 *     model providers, MCP servers/tools, the managed browser, the local bridge), and
 *   - the evidence-based health register row for each one.
 *
 * A saved authorization is not a successful operation. Missing evidence stays
 * "unknown"; nothing here promotes a connection because an adapter exists.
 */

import { CONNECTOR_DISPLAY_NAMES, CONNECTOR_IDS, type ConnectorId } from "./connectors/store.ts";
import { buildIntegrationHealthRegister, evidenceFromGrantStatus, mergeIntegrationEvidence, type IntegrationEvidenceInput, type IntegrationHealthRegister } from "./integration-health-register.ts";

export type CapabilitySurface = {
  id: string;
  label: string;
  kind: "oauth-connector" | "model-provider" | "mcp" | "browser" | "openclaw-bridge" | "gmail-adapter" | "custom-connection" | "research-search" | "voice" | "github-watch" | "media-storage" | "vision" | "nuance" | "paperclip-bridge" | "notification" | "media-generation" | "notion-turn" | "kimi-catalog" | "process-wide-breaker";
  /** True only when the evidence for this surface says it may be invoked now. */
  usable: boolean;
  /** Machine-readable reason the surface is not usable, if any. */
  blockedReason: string | null;
  /** Highest proven health level from the register, if the surface is catalogued there. */
  health: string | null;
  /** Next unproven health level, if any. */
  nextEvidence: string | null;
};

export type ConnectorSelfDiagnostic = {
  connector: ConnectorId;
  label: string;
  /** Existing OAuth status payload shape (state/detail/authorization/recovery). */
  status: {
    state: string;
    detail?: string;
    authorization?: "saved" | "expired";
    recovery?: { status: string } | null;
  } | null;
  /** Optional provider-verified evidence supplied by the caller (e.g. a successful identity check). */
  authenticated?: boolean | null;
  /** Optional explicit test evidence supplied by the caller. */
  tested?: boolean | null;
  /** Optional recent bounded operation evidence supplied by the caller. */
  operational?: { succeeded: boolean; at?: string | null } | null;
};

export type ModelProviderSelfDiagnostic = {
  id: string;
  label: string;
  configured: boolean | null;
  /** True when the provider's last recorded inference succeeded. */
  inferenceVerified?: boolean | null;
  /** ISO timestamp of the last recorded successful inference. */
  verifiedAt?: string | null;
  /** Current restriction from provider-lifecycle (credentials_rejected, billing_required, rate_limited, ...). */
  restriction?: string | null;
  retryAt?: string | null;
};

export type McpSelfDiagnostic = {
  id: string;
  label: string;
  kind: "http" | "command" | "builtin";
  enabled: boolean;
  /** True when the server answered a prior bounded check. */
  reachable?: boolean | null;
  toolCount?: number | null;
  error?: string | null;
};

export type BrowserSelfDiagnostic = {
  /** True when a managed browser worker is configured server-side. */
  workerConfigured: boolean;
  /** True when the worker answered a bounded check. */
  reachable?: boolean | null;
  /** True when a bounded read-only operation succeeded recently. */
  readOnlySucceeded?: { at?: string | null } | null;
  /** Actions the managed worker accepts in this environment. */
  allowedActions: readonly string[];
  /** Origins the managed worker is allowed to visit (separate from actions). */
  allowedOrigins?: readonly string[];
};

export type OpenClawSelfDiagnostic = {
  /**
   * True when a bridge URL and gateway token are configured, false when they are
   * definitely absent, null when the server cannot know (the bridge lives on the
   * owner's computer and is checked in the browser).
   */
  configured: boolean | null;
  /** True when a /health check succeeded. */
  gatewayReachable?: boolean | null;
  /** True when a research run succeeded recently. */
  lastRunSucceededAt?: string | null;
  note?: string | null;
};

export type SelfDiagnosticInput = {
  connectors?: readonly ConnectorSelfDiagnostic[];
  providers?: readonly ModelProviderSelfDiagnostic[];
  mcp?: readonly McpSelfDiagnostic[];
  browser?: BrowserSelfDiagnostic | null;
  openclaw?: OpenClawSelfDiagnostic | null;
  /** Optional circuit snapshots keyed by provider id; an open circuit adds a paused note. */
  providerCircuits?: Readonly<Record<string, { state: string; openUntil?: string | null } | undefined>>;
  /** Optional shared integration circuit snapshots keyed by capability row id (`oauth:<connector>`, `mcp:<serverId>`). */
  integrationCircuits?: Readonly<Record<string, { state: string; openUntil?: string | null } | undefined>>;
  now?: number;
};

/** Honest cross-provider failover read: which chat providers are usable right now, and whether an outage leaves a survivor. Nothing here reroutes a request on its own. */
export type FailoverReadiness = {
  usableProviders: string[];
  pausedProviders: string[];
  /** true only when at least one chat provider is usable while another is paused. */
  survivesOutage: boolean;
  note: string;
};

export type SelfDiagnosticReport = {
  generatedAt: string;
  health: IntegrationHealthRegister;
  capabilities: CapabilitySurface[];
  /** Counts per blockedReason; useful for an operator summary line. */
  blockers: Record<string, number>;
  /** True only when a bounded operation succeeded within the freshness window. */
  anyOperational: boolean;
  /** Cross-provider failover readiness derived from provider capabilities; never triggers a reroute. */
  failover: FailoverReadiness;
};

function connectorBlockedReason(status: ConnectorSelfDiagnostic["status"], configured: boolean, circuit?: { state: string; openUntil?: string | null }, now = Date.now()): string | null {
  if (!configured || !status) return "not_configured";
  if (circuit && circuit.state === "open") {
    const until = circuit.openUntil ? Date.parse(circuit.openUntil) : NaN;
    if (!Number.isFinite(until) || until > now) return "circuit_open";
  }
  if (status.recovery?.status === "reconnect_required") return "reconnect_required";
  if (status.recovery?.status === "revocation_unknown") return "revocation_unknown";
  if (status.authorization === "expired") return "authorization_expired";
  if (status.state !== "connected") return status.state === "not_connected" ? "not_connected" : "status_unavailable";
  return null;
}

function providerBlockedReason(
  provider: ModelProviderSelfDiagnostic,
  now: number,
  circuit?: { state: string; openUntil?: string | null },
): string | null {
  if (provider.configured === false) return "not_configured";
  if (provider.configured === null || provider.configured === undefined) return "configuration_unknown";
  if (provider.restriction) return provider.restriction;
  if (provider.retryAt && Number.isFinite(Date.parse(provider.retryAt)) && Date.parse(provider.retryAt) > now) return "rate_limited";
  if (circuit && circuit.state === "open") {
    const until = circuit.openUntil ? Date.parse(circuit.openUntil) : NaN;
    if (!Number.isFinite(until) || until > now) return "circuit_open";
  }
  return null;
}

function mcpBlockedReason(server: McpSelfDiagnostic, circuit?: { state: string; openUntil?: string | null }, now = Date.now()): string | null {
  if (!server.enabled) return "disabled";
  if (circuit && circuit.state === "open") {
    const until = circuit.openUntil ? Date.parse(circuit.openUntil) : NaN;
    if (!Number.isFinite(until) || until > now) return "circuit_open";
  }
  if (server.error) return "server_error";
  if (server.reachable === false) return "unreachable";
  if (server.reachable === null || server.reachable === undefined) {
    // A saved registry entry that has never answered is not usable yet.
    return server.kind === "builtin" ? null : "unverified";
  }
  if (typeof server.toolCount === "number" && server.toolCount <= 0) return "no_tools";
  return null;
}

function connectorEvidence(connector: ConnectorSelfDiagnostic): { evidence: IntegrationEvidenceInput } {
  const grant = evidenceFromGrantStatus(connector.status, {
    implemented: true,
    configured: connector.status ? connector.status.state !== "not_configured" : undefined,
    authenticated: connector.authenticated ?? undefined,
    tested: connector.tested ?? undefined,
    operational: connector.operational ? connector.operational.succeeded : undefined,
    lastSuccessAt: connector.operational?.succeeded ? (connector.operational.at ?? null) : null,
  });
  return { evidence: grant };
}

function providerEvidence(provider: ModelProviderSelfDiagnostic, now: number): IntegrationEvidenceInput {
  const rateLimited = Boolean(provider.retryAt && Number.isFinite(Date.parse(provider.retryAt)) && Date.parse(provider.retryAt) > now);
  const restricted = Boolean(provider.restriction) || rateLimited;
  const verified = provider.inferenceVerified === true;
  return {
    implemented: true,
    configured: provider.configured,
    // A recorded inference success is provider-accepted evidence unless a current
    // restriction blocks it. Absent evidence stays unknown, never assumed.
    authenticated: restricted ? false : verified ? true : null,
    tested: verified ? true : null,
    operational: verified ? true : null,
    lastSuccessAt: verified ? (provider.verifiedAt ?? null) : null,
    note: provider.restriction ? `Provider restriction recorded: ${provider.restriction}.` : null,
  };
}

function mcpEvidence(server: McpSelfDiagnostic): IntegrationEvidenceInput {
  return {
    implemented: true,
    configured: true,
    authenticated: server.reachable === true ? true : server.reachable === false ? false : server.kind === "builtin" ? null : null,
    tested: server.reachable === true && !server.error ? true : server.error ? false : null,
    operational: null,
    note: server.error ? "The server reported an error on its last check." : null,
  };
}

function browserEvidence(browser: BrowserSelfDiagnostic | null | undefined): IntegrationEvidenceInput | undefined {
  if (!browser) return undefined;
  return {
    implemented: true,
    configured: browser.workerConfigured,
    authenticated: browser.workerConfigured ? (browser.reachable === true ? true : browser.reachable === false ? false : null) : null,
    tested: browser.reachable === true ? true : browser.reachable === false ? false : null,
    operational: browser.readOnlySucceeded ? true : null,
    lastSuccessAt: browser.readOnlySucceeded?.at ?? null,
    note: browser.readOnlySucceeded
      ? `Allowed actions: ${browser.allowedActions.join(", ") || "none"}.${browser.allowedOrigins?.length ? ` Allowed origins: ${browser.allowedOrigins.join(", ")}.` : ""}`
      : null,
  };
}

function openClawEvidence(openclaw: OpenClawSelfDiagnostic | null | undefined): IntegrationEvidenceInput | undefined {
  if (!openclaw) return undefined;
  return {
    implemented: true,
    configured: openclaw.configured,
    authenticated: openclaw.configured ? (openclaw.gatewayReachable === true ? true : openclaw.gatewayReachable === false ? false : null) : null,
    tested: openclaw.gatewayReachable === true ? true : openclaw.gatewayReachable === false ? false : null,
    operational: openclaw.lastRunSucceededAt ? true : null,
    lastSuccessAt: openclaw.lastRunSucceededAt ?? null,
    note: openclaw.note ?? null,
  };
}

/**
 * Compose the unified self-diagnostic report. The function is total: it never
 * throws on missing fields and never performs I/O.
 */
export function buildSelfDiagnosticReport(input: SelfDiagnosticInput = {}): SelfDiagnosticReport {
  const now = input.now ?? Date.now();
  const evidence: Record<string, IntegrationEvidenceInput> = {};
  const capabilities: CapabilitySurface[] = [];

  const connectors: ConnectorSelfDiagnostic[] = input.connectors
    ? [...input.connectors]
    : CONNECTOR_IDS.map((connector) => ({ connector, label: CONNECTOR_DISPLAY_NAMES[connector], status: null }));
  for (const connector of connectors) {
    const rowId = `oauth:${connector.connector}`;
    const { evidence: grantEvidence } = connectorEvidence(connector);
    evidence[rowId] = grantEvidence;
    const configured = connector.status ? connector.status.state !== "not_configured" : false;
    const circuit = input.integrationCircuits?.[rowId];
    capabilities.push({
      id: rowId,
      label: connector.label,
      kind: "oauth-connector",
      usable: configured && connectorBlockedReason(connector.status, configured, circuit, now) === null && connector.status?.state === "connected",
      blockedReason: connectorBlockedReason(connector.status, configured, circuit, now),
      health: null,
      nextEvidence: null,
    });
    if (connector.connector === "gmail") {
      const fleetCircuit = input.integrationCircuits?.["gmail:fleet-adapter"];
      const fleetPaused = Boolean(fleetCircuit && fleetCircuit.state === "open"
        && (!fleetCircuit.openUntil || !Number.isFinite(Date.parse(fleetCircuit.openUntil)) || Date.parse(fleetCircuit.openUntil) > now));
      evidence["gmail:fleet-adapter"] = {
        implemented: true,
        configured,
        authenticated: grantEvidence.authenticated,
        tested: connector.tested ?? null,
        operational: connector.operational ? connector.operational.succeeded : null,
        lastSuccessAt: connector.operational?.succeeded ? (connector.operational.at ?? null) : null,
        note: [
          "Fleet Gmail read/send requires an owner-approved action and matching account grant.",
          fleetPaused ? "Gmail read/send is paused after repeated upstream failures; next explicit attempt after " + String(fleetCircuit?.openUntil ?? "the cooldown") + "." : null,
        ].filter(Boolean).join(" "),
      };
      const fleetBlocked = !configured ? "not_configured"
        : fleetPaused ? "circuit_open"
          : connector.status?.state !== "connected" ? "not_connected" : null;
      capabilities.push({
        id: "gmail:fleet-adapter",
        label: "Gmail fleet adapter",
        kind: "gmail-adapter",
        usable: fleetBlocked === null,
        blockedReason: fleetBlocked,
        health: null,
        nextEvidence: null,
      });
    }
  }

  for (const provider of input.providers ?? []) {
    const rowId = `provider:${provider.id}`;
    evidence[rowId] = providerEvidence(provider, now);
    const circuit = input.providerCircuits?.[provider.id];
    const circuitNote = circuit && circuit.state === "open" && !(circuit.openUntil && Number.isFinite(Date.parse(circuit.openUntil)) && Date.parse(circuit.openUntil) <= now)
      ? `Provider dispatch is paused after repeated upstream failures; next explicit attempt after ${circuit.openUntil ?? "the cooldown"}.`
      : null;
    if (circuitNote) {
      evidence[rowId] = { ...evidence[rowId], note: [evidence[rowId].note, circuitNote].filter(Boolean).join(" ") };
    }
    const blocked = providerBlockedReason(provider, now, circuit);
    capabilities.push({
      id: rowId,
      label: provider.label,
      kind: "model-provider",
      usable: blocked === null,
      blockedReason: blocked,
      health: null,
      nextEvidence: null,
    });
  }

  const mcpServers = input.mcp ?? [];
  if (mcpServers.length) {
    const builtin = mcpServers.filter((server) => server.kind === "builtin");
    const external = mcpServers.filter((server) => server.kind !== "builtin");
    evidence["mcp:registry"] = external.length
      ? mergeIntegrationEvidence(...external.map(mcpEvidence))
      : { implemented: true, configured: null, authenticated: null, tested: null };
    evidence["mcp:builtin"] = builtin.length
      ? mergeIntegrationEvidence(...builtin.map(mcpEvidence))
      : { implemented: true, configured: true, authenticated: null, tested: null };
    evidence["mcp:connected"] = { implemented: true, configured: true, authenticated: null, tested: null };
  }
  for (const server of mcpServers) {
    const blocked = mcpBlockedReason(server, input.integrationCircuits?.[`mcp:${server.id}`], now);
    capabilities.push({
      id: `mcp:${server.id}`,
      label: server.label,
      kind: "mcp",
      usable: blocked === null,
      blockedReason: blocked,
      health: null,
      nextEvidence: null,
    });
  }

  {
    const customCircuit = input.integrationCircuits?.["custom:connection"];
    const customOpen = (circuit: { state?: string; openUntil?: string | null } | undefined) => Boolean(circuit && circuit.state === "open"
      && (!circuit.openUntil || !Number.isFinite(Date.parse(circuit.openUntil)) || Date.parse(circuit.openUntil) > now));
    // The custom-connection catalogue lookups are the process-wide public
    // catalogue breakers (pipedream-components, apis-guru, npm-registry-search).
    // An open one pauses that surface; the legacy custom:connection key is still
    // honoured for callers that pass it directly.
    const catalogCircuits = ["catalog:pipedream-components", "catalog:apis-guru", "catalog:npm-registry-search"]
      .map((key) => input.integrationCircuits?.[key])
      .filter((circuit): circuit is { state: string; openUntil?: string | null } =>
        Boolean(circuit && customOpen(circuit)));
    const catalogOpenUntil = catalogCircuits
      .map((circuit) => circuit.openUntil)
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1) ?? null;
    const customPaused = customOpen(customCircuit) || catalogCircuits.length > 0;
    const pausedUntil = customOpen(customCircuit) ? customCircuit?.openUntil ?? null : catalogOpenUntil;
    if (customPaused) {
      evidence["custom:connection"] = { ...(evidence["custom:connection"] ?? { implemented: true, configured: null, authenticated: null, tested: null }), note: "Custom connection calls are paused after repeated upstream failures; next explicit attempt after " + String(pausedUntil ?? "the cooldown") + "." };
    }
    // No custom-connection inventory is read here, so the surface is claimed only
    // when a paused breaker proves calls are currently blocked.
    if (customPaused) {
      capabilities.push({
        id: "custom:connection",
        label: "Custom connection (registry/API)",
        kind: "custom-connection",
        usable: false,
        blockedReason: "circuit_open",
        health: null,
        nextEvidence: null,
      });
    }
  }

  {
    const researchCircuit = input.integrationCircuits?.["research:search"];
    const researchPaused = Boolean(researchCircuit && researchCircuit.state === "open"
      && (!researchCircuit.openUntil || !Number.isFinite(Date.parse(researchCircuit.openUntil)) || Date.parse(researchCircuit.openUntil) > now));
    if (researchPaused) {
      evidence["research:search"] = {
        implemented: true, configured: null, authenticated: null, tested: null,
        note: "Research web search or source-page inspection is paused after repeated upstream failures; next explicit attempt after " + String(researchCircuit?.openUntil ?? "the cooldown") + ".",
      };
      capabilities.push({
        id: "research:search",
        label: "Research web search",
        kind: "research-search",
        usable: false,
        blockedReason: "circuit_open",
        health: null,
        nextEvidence: null,
      });
    }
  }

  {
    const voiceCircuit = input.integrationCircuits?.["voice:xai"];
    const voicePaused = Boolean(voiceCircuit && voiceCircuit.state === "open"
      && (!voiceCircuit.openUntil || !Number.isFinite(Date.parse(voiceCircuit.openUntil)) || Date.parse(voiceCircuit.openUntil) > now));
    if (voicePaused) {
      evidence["voice:xai"] = {
        implemented: true, configured: null, authenticated: null, tested: null,
        note: "xAI voice and speech are paused after repeated upstream failures; next explicit attempt after " + String(voiceCircuit?.openUntil ?? "the cooldown") + ".",
      };
      capabilities.push({
        id: "voice:xai",
        label: "xAI voice and speech",
        kind: "voice",
        usable: false,
        blockedReason: "circuit_open",
        health: null,
        nextEvidence: null,
      });
    }
  }

  {
    const watchCircuit = input.integrationCircuits?.["github:repository-watch"];
    const watchPaused = Boolean(watchCircuit && watchCircuit.state === "open"
      && (!watchCircuit.openUntil || !Number.isFinite(Date.parse(watchCircuit.openUntil)) || Date.parse(watchCircuit.openUntil) > now));
    if (watchPaused) {
      evidence["github:repository-watch"] = {
        implemented: true, configured: null, authenticated: null, tested: null,
        note: "GitHub repository watch is paused after repeated upstream failures; next explicit attempt after " + String(watchCircuit?.openUntil ?? "the cooldown") + ".",
      };
      capabilities.push({
        id: "github:repository-watch",
        label: "GitHub repository watch",
        kind: "github-watch",
        usable: false,
        blockedReason: "circuit_open",
        health: null,
        nextEvidence: null,
      });
    }
  }

  {
    const paperclipCircuit = input.integrationCircuits?.["paperclip:snapshot"];
    const paperclipPaused = Boolean(paperclipCircuit && paperclipCircuit.state === "open"
      && (!paperclipCircuit.openUntil || !Number.isFinite(Date.parse(paperclipCircuit.openUntil)) || Date.parse(paperclipCircuit.openUntil) > now));
    if (paperclipPaused) {
      evidence["paperclip:snapshot"] = {
        implemented: true, configured: null, authenticated: null, tested: null,
        note: "Paperclip status checks are paused after repeated upstream failures; next explicit attempt after " + String(paperclipCircuit?.openUntil ?? "the cooldown") + ".",
      };
      capabilities.push({
        id: "paperclip:snapshot",
        label: "Paperclip bridge",
        kind: "paperclip-bridge",
        usable: false,
        blockedReason: "circuit_open",
        health: null,
        nextEvidence: null,
      });
    }
  }

  {
    const mediaGenerationCircuit = input.integrationCircuits?.["media:generation"];
    const mediaGenerationPaused = Boolean(mediaGenerationCircuit && mediaGenerationCircuit.state === "open"
      && (!mediaGenerationCircuit.openUntil || !Number.isFinite(Date.parse(mediaGenerationCircuit.openUntil)) || Date.parse(mediaGenerationCircuit.openUntil) > now));
    if (mediaGenerationPaused) {
      evidence["media:generation"] = {
        implemented: true, configured: null, authenticated: null, tested: null,
        note: "xAI image and video generation is paused after repeated upstream failures; next explicit attempt after " + String(mediaGenerationCircuit?.openUntil ?? "the cooldown") + ".",
      };
      capabilities.push({
        id: "media:generation",
        label: "xAI media generation",
        kind: "media-generation",
        usable: false,
        blockedReason: "circuit_open",
        health: null,
        nextEvidence: null,
      });
    }
  }

  {
    const notionTurnCircuit = input.integrationCircuits?.["notion:turn"];
    const notionPaused = Boolean(notionTurnCircuit && notionTurnCircuit.state === "open"
      && (!notionTurnCircuit.openUntil || !Number.isFinite(Date.parse(notionTurnCircuit.openUntil)) || Date.parse(notionTurnCircuit.openUntil) > now));
    if (notionPaused) {
      evidence["notion:turn"] = {
        implemented: true, configured: null, authenticated: null, tested: null,
        note: "Built-in Notion reads and appends are paused after repeated upstream failures; next explicit attempt after " + String(notionTurnCircuit?.openUntil ?? "the cooldown") + ".",
      };
      capabilities.push({
        id: "notion:turn",
        label: "Built-in Notion read and append",
        kind: "notion-turn",
        usable: false,
        blockedReason: "circuit_open",
        health: null,
        nextEvidence: null,
      });
    }
  }

  {
    const kimiCircuit = input.integrationCircuits?.["kimi:catalog"];
    const kimiPaused = Boolean(kimiCircuit && kimiCircuit.state === "open"
      && (!kimiCircuit.openUntil || !Number.isFinite(Date.parse(kimiCircuit.openUntil)) || Date.parse(kimiCircuit.openUntil) > now));
    if (kimiPaused) {
      evidence["kimi:catalog"] = {
        implemented: true, configured: null, authenticated: null, tested: null,
        note: "Kimi's plugin catalogue is paused after repeated upstream failures; next explicit attempt after " + String(kimiCircuit?.openUntil ?? "the cooldown") + ".",
      };
      capabilities.push({
        id: "kimi:catalog",
        label: "Kimi plugin catalogue",
        kind: "kimi-catalog",
        usable: false,
        blockedReason: "circuit_open",
        health: null,
        nextEvidence: null,
      });
    }
  }

  {
    const notificationCircuit = input.integrationCircuits?.["notification:delivery"];
    const notificationPaused = Boolean(notificationCircuit && notificationCircuit.state === "open"
      && (!notificationCircuit.openUntil || !Number.isFinite(Date.parse(notificationCircuit.openUntil)) || Date.parse(notificationCircuit.openUntil) > now));
    if (notificationPaused) {
      evidence["notification:delivery"] = {
        implemented: true, configured: null, authenticated: null, tested: null,
        note: "Notification delivery is paused after repeated upstream failures; next explicit attempt after " + String(notificationCircuit?.openUntil ?? "the cooldown") + ".",
      };
      capabilities.push({
        id: "notification:delivery",
        label: "Workspace notifications",
        kind: "notification",
        usable: false,
        blockedReason: "circuit_open",
        health: null,
        nextEvidence: null,
      });
    }
  }

  {
    const skillCircuit = input.integrationCircuits?.["github:skill-source"];
    const skillPaused = Boolean(skillCircuit && skillCircuit.state === "open"
      && (!skillCircuit.openUntil || !Number.isFinite(Date.parse(skillCircuit.openUntil)) || Date.parse(skillCircuit.openUntil) > now));
    if (skillPaused) {
      evidence["github:skill-source"] = {
        implemented: true, configured: null, authenticated: null, tested: null,
        note: "GitHub skill source checks are paused after repeated upstream failures; next explicit attempt after " + String(skillCircuit?.openUntil ?? "the cooldown") + ".",
      };
      capabilities.push({
        id: "github:skill-source",
        label: "GitHub skill sources",
        kind: "github-watch",
        usable: false,
        blockedReason: "circuit_open",
        health: null,
        nextEvidence: null,
      });
    }
  }

  {
    const storageCircuit = input.integrationCircuits?.["media:storage"];
    const storagePaused = Boolean(storageCircuit && storageCircuit.state === "open"
      && (!storageCircuit.openUntil || !Number.isFinite(Date.parse(storageCircuit.openUntil)) || Date.parse(storageCircuit.openUntil) > now));
    if (storagePaused) {
      evidence["media:storage"] = {
        implemented: true, configured: null, authenticated: null, tested: null,
        note: "Media storage rotation is paused after repeated upstream failures; next explicit attempt after " + String(storageCircuit?.openUntil ?? "the cooldown") + ".",
      };
      capabilities.push({
        id: "media:storage",
        label: "Media storage rotation",
        kind: "media-storage",
        usable: false,
        blockedReason: "circuit_open",
        health: null,
        nextEvidence: null,
      });
    }
  }

  {
    const visionCircuit = input.integrationCircuits?.["vision:analysis"];
    const visionPaused = Boolean(visionCircuit && visionCircuit.state === "open"
      && (!visionCircuit.openUntil || !Number.isFinite(Date.parse(visionCircuit.openUntil)) || Date.parse(visionCircuit.openUntil) > now));
    if (visionPaused) {
      evidence["vision:analysis"] = {
        implemented: true, configured: null, authenticated: null, tested: null,
        note: "Vision analysis is paused after repeated upstream failures; next explicit attempt after " + String(visionCircuit?.openUntil ?? "the cooldown") + ".",
      };
      capabilities.push({
        id: "vision:analysis",
        label: "Vision analysis",
        kind: "vision",
        usable: false,
        blockedReason: "circuit_open",
        health: null,
        nextEvidence: null,
      });
    }
  }

  {
    const nuanceCircuit = input.integrationCircuits?.["nuance:live"];
    const nuancePaused = Boolean(nuanceCircuit && nuanceCircuit.state === "open"
      && (!nuanceCircuit.openUntil || !Number.isFinite(Date.parse(nuanceCircuit.openUntil)) || Date.parse(nuanceCircuit.openUntil) > now));
    if (nuancePaused) {
      evidence["nuance:live"] = {
        implemented: true, configured: null, authenticated: null, tested: null,
        note: "Nuance live video is paused after repeated upstream failures; next explicit attempt after " + String(nuanceCircuit?.openUntil ?? "the cooldown") + ".",
      };
      capabilities.push({
        id: "nuance:live",
        label: "Nuance live video",
        kind: "nuance",
        usable: false,
        blockedReason: "circuit_open",
        health: null,
        nextEvidence: null,
      });
    }
  }

  const browser = browserEvidence(input.browser);
  if (browser) evidence["browser:managed"] = browser;
  if (input.browser) {
    const browserCircuit = input.integrationCircuits?.["browser:managed"];
    const browserPaused = Boolean(browserCircuit && browserCircuit.state === "open"
      && (!browserCircuit.openUntil || !Number.isFinite(Date.parse(browserCircuit.openUntil)) || Date.parse(browserCircuit.openUntil) > now));
    const blocked = !input.browser.workerConfigured ? "not_configured"
      : browserPaused ? "circuit_open"
        : input.browser.reachable === false ? "unreachable"
          : input.browser.reachable !== true ? "unverified"
            : !input.browser.allowedActions.length ? "no_allowed_actions"
              : input.browser.allowedOrigins && !input.browser.allowedOrigins.length ? "no_allowed_origins" : null;
    capabilities.push({
      id: "browser:managed",
      label: "Managed local browser",
      kind: "browser",
      usable: blocked === null,
      blockedReason: blocked,
      health: null,
      nextEvidence: null,
    });
  }

  const openclaw = openClawEvidence(input.openclaw);
  if (openclaw) evidence["openclaw:local-bridge"] = openclaw;
  if (input.openclaw) {
    const blocked = input.openclaw.configured === false ? "not_configured"
      : input.openclaw.configured !== true ? "unverified"
      : input.openclaw.gatewayReachable === false ? "gateway_unreachable"
        : input.openclaw.gatewayReachable !== true ? "unverified" : null;
    capabilities.push({
      id: "openclaw:local-bridge",
      label: "OpenClaw local bridge",
      kind: "openclaw-bridge",
      usable: blocked === null,
      blockedReason: blocked,
      health: null,
      nextEvidence: null,
    });
  }

  // Open process-wide, ownerless breakers (OAuth token exchange, Google
  // userinfo, Hyperbrowser registration, legacy screenshot vision, voice-clone
  // listing, account mail, gate JWKS) are shared by every owner. Each one
  // becomes its own paused capability so the blockers summary never reports
  // "none" while a shared surface is genuinely down.
  const processWideLabels: Record<string, string> = {
    "google:userinfo": "Google account userinfo",
    "oauth-register:hyperbrowser": "Hyperbrowser MCP registration",
    "vision:screenshot": "PC screenshot vision",
    "voice-clone:xai:list": "xAI custom voice list",
    "account-mail:resend": "Account email delivery",
    "gate-identity:jwks": "Gate signing keys",
  };
  for (const [key, circuit] of Object.entries(input.integrationCircuits ?? {})) {
    if (!circuit || circuit.state !== "open") continue;
    if (circuit.openUntil && Number.isFinite(Date.parse(circuit.openUntil)) && Date.parse(circuit.openUntil) <= now) continue;
    const exchange = /^oauth-exchange:([a-z0-9_]{1,40})$/i.exec(key);
    const label = exchange ? (CONNECTOR_DISPLAY_NAMES[exchange[1] as ConnectorId] ?? exchange[1]) + " OAuth token exchange" : processWideLabels[key];
    if (!label) continue;
    evidence[key] = {
      implemented: true, configured: null, authenticated: null, tested: null,
      note: label + " is paused after repeated upstream failures; next explicit attempt after " + String(circuit.openUntil ?? "the cooldown") + ".",
    };
    capabilities.push({
      id: key,
      label,
      kind: "process-wide-breaker",
      usable: false,
      blockedReason: "circuit_open",
      health: null,
      nextEvidence: null,
    });
  }

  const health = buildIntegrationHealthRegister({ evidence, now });
  const byId = new Map(health.rows.map((row) => [row.id, row]));
  for (const capability of capabilities) {
    const row = byId.get(capability.id);
    capability.health = row?.reached ?? null;
    capability.nextEvidence = row?.blockedAt ?? null;
  }

  const blockers: Record<string, number> = {};
  for (const capability of capabilities) {
    if (capability.blockedReason) blockers[capability.blockedReason] = (blockers[capability.blockedReason] ?? 0) + 1;
  }

  const providerCaps = capabilities.filter((capability) => capability.kind === "model-provider");
  const usableProviders = providerCaps.filter((capability) => capability.usable).map((capability) => capability.id.replace(/^provider:/, ""));
  const pausedProviders = providerCaps.filter((capability) => !capability.usable && capability.blockedReason === "circuit_open").map((capability) => capability.id.replace(/^provider:/, ""));
  const failover: FailoverReadiness = {
    usableProviders,
    pausedProviders,
    survivesOutage: pausedProviders.length > 0 && usableProviders.length > 0,
    note: pausedProviders.length === 0
      ? "No chat provider is paused; failover was not needed."
      : usableProviders.length > 0
        ? "Paused: " + pausedProviders.join(", ") + ". Usable now: " + usableProviders.join(", ") + ". The owner still chooses the provider; nothing is rerouted automatically."
        : "Every chat provider is paused right now. No automatic switch happens; wait for the named retry time or configure another provider key.",
  };

  return {
    generatedAt: health.generatedAt,
    health,
    capabilities,
    blockers,
    anyOperational: health.counts.operational > 0,
    failover,
  };
}

/** One-line operator summary. Secret-free by construction. */
export function selfDiagnosticSummary(report: SelfDiagnosticReport): string {
  const usable = report.capabilities.filter((capability) => capability.usable).length;
  const total = report.capabilities.length;
  const blockerText = Object.entries(report.blockers).sort((a, b) => b[1] - a[1]).map(([reason, count]) => `${reason}=${count}`).join(", ") || "none";
  const failoverText = report.failover.pausedProviders.length > 0 ? ` ${report.failover.note}` : "";
  return `${usable}/${total} integration capability surface(s) usable right now. Blockers: ${blockerText}. Operational evidence: ${report.anyOperational ? "present" : "none"}.${failoverText}`;
}


export type DiagnosticDeps = {
  connectorStatus?: (connector: ConnectorId, ownerId: string) => Promise<{ state: string; detail?: string; authorization?: "saved" | "expired"; expiresAt?: string; scopes?: string[]; scopeEvidence?: string; workspaceId?: string; recovery?: { status: string; detail?: string; at?: string } | null }>;
  providers?: (ownerId: string) => Promise<readonly { id: string; label: string; hasKey?: boolean; configured?: boolean; retryAt?: string | null; inferenceVerifiedAt?: string | null; lastError?: string }[]>;
  mcpServers?: (ownerId: string) => Promise<readonly { id: string; label: string; kind: "http" | "command" | "builtin"; enabled: boolean }[]>;
  browser?: () => { workerConfigured: boolean; allowedActions: readonly string[]; allowedOrigins?: readonly string[] };
  openclaw?: () => OpenClawSelfDiagnostic | null;
  /** Optional owner-scoped circuit snapshots keyed by provider id. */
  providerCircuits?: Readonly<Record<string, { state: string; openUntil?: string | null } | undefined>>;
  now?: number;
};

/**
 * Assemble the diagnostic input from whichever production readers the caller
 * wires in. Each reader is independently optional and independently guarded:
 * a failing or unavailable source contributes no evidence rather than
 * poisoning the whole report. Still pure with respect to the network and
 * writes — readers are only allowed to read.
 */
export async function collectSelfDiagnosticInput(ownerId: string, deps: DiagnosticDeps): Promise<SelfDiagnosticInput> {
  const connectors: ConnectorSelfDiagnostic[] = [];
  for (const connector of CONNECTOR_IDS) {
    let status: ConnectorSelfDiagnostic["status"] = null;
    try {
      const raw = deps.connectorStatus ? await deps.connectorStatus(connector, ownerId) : null;
      if (raw) {
        status = {
          state: raw.state,
          detail: raw.detail,
          authorization: raw.authorization,
          recovery: raw.recovery ? { status: raw.recovery.status } : null,
        };
      }
    } catch {
      status = null;
    }
    connectors.push({ connector, label: CONNECTOR_DISPLAY_NAMES[connector], status });
  }

  let providers: ModelProviderSelfDiagnostic[] = [];
  try {
    providers = (await deps.providers?.(ownerId) ?? []).map((provider) => ({
      id: provider.id,
      label: provider.label,
      configured: provider.configured ?? (provider.hasKey === undefined ? null : provider.hasKey),
      inferenceVerified: provider.inferenceVerifiedAt ? true : null,
      verifiedAt: provider.inferenceVerifiedAt ?? null,
      restriction: provider.lastError && /rejected|billing|rate limit|unauthorized|permission/i.test(provider.lastError)
        ? provider.lastError.slice(0, 120)
        : null,
      retryAt: provider.retryAt ?? null,
    }));
  } catch {
    providers = [];
  }

  let mcp: McpSelfDiagnostic[] = [];
  try {
    mcp = (await deps.mcpServers?.(ownerId) ?? []).map((server) => ({
      id: server.id,
      label: server.label,
      kind: server.kind,
      enabled: server.enabled,
    }));
  } catch {
    mcp = [];
  }

  let browser: BrowserSelfDiagnostic | null = null;
  try {
    const config = deps.browser?.() ?? null;
    if (config) browser = { workerConfigured: config.workerConfigured, allowedActions: config.allowedActions, ...(config.allowedOrigins ? { allowedOrigins: config.allowedOrigins } : {}) };
  } catch {
    browser = null;
  }

  let openclaw: OpenClawSelfDiagnostic | null = null;
  try {
    openclaw = deps.openclaw?.() ?? null;
  } catch {
    openclaw = null;
  }

  return { connectors, providers, mcp, browser, openclaw, providerCircuits: deps.providerCircuits, now: deps.now };
}
