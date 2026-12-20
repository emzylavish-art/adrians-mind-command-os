import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";

/**
 * Owner-scoped, read-only integration self-diagnostics.
 *
 * Wires the pure composer in integration-self-diag.ts to the existing readers.
 * It performs no provider inference, no catalogue discovery, no token refresh
 * and no writes. When an individual reader is unavailable that source simply
 * contributes no evidence; the report never promotes a connection without
 * evidence.
 */
export const integrationDiagnostics = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    if (context.userId === "dev-user") throw new Error("Sign in to view integration diagnostics.");
    const { collectSelfDiagnosticInput, buildSelfDiagnosticReport, selfDiagnosticSummary } = await import("./integration-self-diag");
    const { connectorConnectionStatusPersistent } = await import("./connectors/connector-oauth");
    const { databaseConfigured } = await import("./mcp/registry-store");
    const { listAiProviders } = await import("./ai-provider-config.server");
    const { listRegistryServers } = await import("./mcp/registry");
    const { managedBrowserConfig } = await import("./managed-browser.server");
    const { getSql } = await import("@/lib/db");

    let durable = false;
    try {
      durable = databaseConfigured();
    } catch {
      durable = false;
    }

    const input = await collectSelfDiagnosticInput(context.userId, {
      connectorStatus: (connector, ownerId) => connectorConnectionStatusPersistent(connector, ownerId),
      providers: (ownerId) => listAiProviders(ownerId),
      mcpServers: async (ownerId) => {
        if (!durable) return [];
        return listRegistryServers(ownerId, await getSql());
      },
      browser: () => {
        const config = managedBrowserConfig();
        // The worker accepts the fixed managed-browser actions; origins are a
        // separate allowlist and must not be reported as "allowed actions".
        return {
          workerConfigured: Boolean(config.worker),
          allowedActions: ["start", "recover", "takeover", "handback", "follow", "scroll", "stop", "frame"],
          allowedOrigins: [...config.origins],
        };
      },
      openclaw: () => ({
        // The bridge and its gateway token live on the owner's own computer,
        // never in this server process. The server therefore cannot claim the
        // bridge is configured or reachable; the browser checks loopback.
        configured: null,
        gatewayReachable: null,
        lastRunSucceededAt: null,
        note: "The OpenClaw bridge runs on the owner's computer. Open Bots and Agents there to check the loopback bridge and gateway; this server report never claims it is reachable.",
      }),
    });

    const { sharedProviderCircuits, sharedIntegrationCircuits, collectProcessWideCatalogCircuits, collectProcessWideIntegrationCircuits } = await import("./integration-resilience");
    // Feed this owner's circuit snapshots into the report. Keys are namespaced
    // "owner:<id>:<provider>", so another owner's outage never appears here.
    const providerCircuits: Record<string, { state: string; openUntil: string | null }> = {};
    for (const providerId of ["grok", "gemini", "openrouter", "openai", "anthropic", "groq", "custom", "ollama"]) {
      const snapshot = sharedProviderCircuits.snapshot("owner:" + context.userId + ":" + providerId);
      if (snapshot) providerCircuits[providerId] = { state: snapshot.state, openUntil: snapshot.openUntil };
    }
    // Per-connection provider breakers (custom:<rowId>) use the same owner
    // namespace but were never in the fixed list above; sweep them too.
    const providerOwnerPrefix = "owner:" + context.userId + ":";
    for (const key of sharedProviderCircuits.openKeys()) {
      if (!key.startsWith(providerOwnerPrefix)) continue;
      const providerId = key.slice(providerOwnerPrefix.length);
      if (providerId === "custom" || providerCircuits[providerId]) continue;
      const snapshot = sharedProviderCircuits.snapshot(key);
      if (snapshot) providerCircuits[providerId] = { state: snapshot.state, openUntil: snapshot.openUntil };
    }
    // OAuth renewal and MCP discovery/tool-call breakers use the shared
    // integration registry, keyed by the same owner namespace.
    const integrationCircuits: Record<string, { state: string; openUntil: string | null }> = {};
    const { CONNECTOR_IDS } = await import("./connectors/store");
    for (const connector of CONNECTOR_IDS) {
      const snapshot = sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":oauth:" + connector);
      if (snapshot) integrationCircuits["oauth:" + connector] = { state: snapshot.state, openUntil: snapshot.openUntil };
    }
    for (const server of input.mcp ?? []) {
      const snapshot = sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":mcp:" + server.id);
      if (snapshot) integrationCircuits["mcp:" + server.id] = { state: snapshot.state, openUntil: snapshot.openUntil };
    }
    const browserCircuit = sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":browser:worker");
    if (browserCircuit) integrationCircuits["browser:managed"] = { state: browserCircuit.state, openUntil: browserCircuit.openUntil };
    // Fleet Gmail read/send and owner custom-connection calls keep their own
    // breakers; an open one is reported as a paused capability or note.
    const gmailSend = sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":gmail:send");
    const gmailRead = sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":gmail:read");
    const gmailOpen = [gmailSend, gmailRead].filter((snapshot): snapshot is NonNullable<typeof snapshot> => Boolean(snapshot && snapshot.state === "open"));
    if (gmailOpen.length) {
      const openUntil = gmailOpen.map((snapshot) => snapshot.openUntil).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
      integrationCircuits["gmail:fleet-adapter"] = { state: "open", openUntil };
    }
    // Research search keeps one breaker per route; page-source reads use their own;
    // any being open pauses the research surface.
    const researchOpen = [
      sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":research:configured"),
      sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":research:xai"),
      sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":research:source"),
    ].filter((snapshot): snapshot is NonNullable<typeof snapshot> => Boolean(snapshot && snapshot.state === "open"));
    if (researchOpen.length) {
      const openUntil = researchOpen.map((snapshot) => snapshot.openUntil).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
      integrationCircuits["research:search"] = { state: "open", openUntil };
    }

    // xAI voice routes keep one breaker per stage; any open stage pauses voice.
    const voiceOpen = [
      sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":voice:session"),
      sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":voice:tts"),
      sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":voice:stt"),
    ].filter((snapshot): snapshot is NonNullable<typeof snapshot> => Boolean(snapshot && snapshot.state === "open"));
    if (voiceOpen.length) {
      const openUntil = voiceOpen.map((snapshot) => snapshot.openUntil).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
      integrationCircuits["voice:xai"] = { state: "open", openUntil };
    }

    const watchCircuit = sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":github:watch");
    if (watchCircuit && watchCircuit.state === "open") {
      integrationCircuits["github:repository-watch"] = { state: "open", openUntil: watchCircuit.openUntil };
    }

    // xAI media generation keeps one owner key for images and one for video.
    const mediaGenerationOpen = [
      sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":media:imagine"),
      sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":media:video"),
    ].filter((snapshot): snapshot is NonNullable<typeof snapshot> => Boolean(snapshot && snapshot.state === "open"));
    if (mediaGenerationOpen.length) {
      const openUntil = mediaGenerationOpen.map((snapshot) => snapshot.openUntil).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
      integrationCircuits["media:generation"] = { state: "open", openUntil };
    }

    // The built-in Notion turn (read/search/append) keeps one owner breaker.
    const notionTurn = sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":notion");
    if (notionTurn && notionTurn.state === "open") {
      integrationCircuits["notion:turn"] = { state: "open", openUntil: notionTurn.openUntil };
    }

    // Notification email and push providers are shared; either open breaker pauses delivery.
    const notificationOpen = ["notification:email", "notification:push"]
      .map((key) => sharedIntegrationCircuits.snapshot(key))
      .filter((snapshot): snapshot is NonNullable<typeof snapshot> => Boolean(snapshot && snapshot.state === "open"));
    if (notificationOpen.length) {
      const openUntil = notificationOpen.map((snapshot) => snapshot.openUntil).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
      integrationCircuits["notification:delivery"] = { state: "open", openUntil };
    }

    // Paperclip status uses a single owner-bound bridge with one process-wide breaker.
    const paperclipCircuit = sharedIntegrationCircuits.snapshot("paperclip:snapshot");
    if (paperclipCircuit && paperclipCircuit.state === "open") {
      integrationCircuits["paperclip:snapshot"] = { state: "open", openUntil: paperclipCircuit.openUntil };
    }

    // GitHub skill-source checks use one process-wide breaker (no owner namespace).
    const skillCircuit = sharedIntegrationCircuits.snapshot("github:skill-source");
    if (skillCircuit && skillCircuit.state === "open") {
      integrationCircuits["github:skill-source"] = { state: "open", openUntil: skillCircuit.openUntil };
    }

    // Media storage keeps one breaker per destination service; any open one pauses rotation.
    const storageOpen = ["google_drive", "dropbox", "onedrive"]
      .map((service) => sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":storage:" + service))
      .filter((snapshot): snapshot is NonNullable<typeof snapshot> => Boolean(snapshot && snapshot.state === "open"));
    if (storageOpen.length) {
      const openUntil = storageOpen.map((snapshot) => snapshot.openUntil).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
      integrationCircuits["media:storage"] = { state: "open", openUntil };
    }

    // Vision keeps one breaker per surface; any open one pauses vision analysis.
    const visionOpen = [
      sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":vision:image"),
      sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":vision:screenshot"),
    ].filter((snapshot): snapshot is NonNullable<typeof snapshot> => Boolean(snapshot && snapshot.state === "open"));
    if (visionOpen.length) {
      const openUntil = visionOpen.map((snapshot) => snapshot.openUntil).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
      integrationCircuits["vision:analysis"] = { state: "open", openUntil };
    }

    const nuanceCircuit = sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":nuance:session");
    if (nuanceCircuit && nuanceCircuit.state === "open") {
      integrationCircuits["nuance:live"] = { state: "open", openUntil: nuanceCircuit.openUntil };
    }

    const kimiCircuit = sharedIntegrationCircuits.snapshot("owner:" + context.userId + ":kimi:plugins");
    if (kimiCircuit && kimiCircuit.state === "open") {
      integrationCircuits["kimi:catalog"] = { state: "open", openUntil: kimiCircuit.openUntil };
    }

    // Cloud chat-attachment reads keep one breaker per service (owner:<id>:cloud:<source>);
    // report each open one under cloud:<source> so a paused Drive read is named.
    const cloudPrefix = "owner:" + context.userId + ":cloud:";
    for (const key of sharedIntegrationCircuits.openKeys()) {
      if (!key.startsWith(cloudPrefix)) continue;
      const source = key.slice(cloudPrefix.length);
      if (!/^[a-z0-9_]{1,40}$/.test(source)) continue;
      const snapshot = sharedIntegrationCircuits.snapshot(key);
      if (snapshot) integrationCircuits["cloud:" + source] = { state: snapshot.state, openUntil: snapshot.openUntil };
    }

    // Environment model-discovery breakers are keyed owner:<id>:discovery:<provider>;
    // report each open one under discovery:<provider> so a paused discovery is named.
    const discoveryPrefix = "owner:" + context.userId + ":discovery:";
    for (const key of sharedIntegrationCircuits.openKeys()) {
      if (!key.startsWith(discoveryPrefix)) continue;
      const provider = key.slice(discoveryPrefix.length);
      if (!/^[a-z0-9_-]{1,40}$/i.test(provider)) continue;
      const snapshot = sharedIntegrationCircuits.snapshot(key);
      if (snapshot) integrationCircuits["discovery:" + provider] = { state: snapshot.state, openUntil: snapshot.openUntil };
    }

    // Process-wide public catalogue breakers are shared by every owner and are
    // keyed without an owner prefix (pipedream-components, apis-guru,
    // npm-registry-search). Surface an open one so a paused catalogue lookup is
    // never invisible just because the key is process-scoped.
    Object.assign(integrationCircuits, await collectProcessWideCatalogCircuits(sharedIntegrationCircuits));
    // Any other open process-wide integration breaker (OAuth exchange/revoke,
    // Hyperbrowser registration, Google userinfo, voice-clone, PC screenshot
    // vision) is reported under its own short key so a pause is never invisible.
    Object.assign(integrationCircuits, collectProcessWideIntegrationCircuits(sharedIntegrationCircuits));

    // Any owner-scoped breaker that is still open but not represented by a named
    // row above (e.g. owner:<id>:custom:<providerId>) is reported under its own
    // short key, so a pause can never be invisible. Process-wide keys (handled
    // above) and other owners' keys never appear here.
    const ownerPrefix = "owner:" + context.userId + ":";
    const namedPrefixes = ["oauth:", "mcp:", "browser:worker", "gmail:send", "gmail:read", "research:", "voice:", "github:watch", "media:imagine", "media:video", "notion", "storage:", "vision:", "nuance:session", "kimi:plugins", "discovery:", "cloud:"];
    for (const key of sharedIntegrationCircuits.openKeys()) {
      if (!key.startsWith(ownerPrefix)) continue;
      const short = key.slice(ownerPrefix.length);
      if (namedPrefixes.some((prefix) => short.startsWith(prefix))) continue;
      const snapshot = sharedIntegrationCircuits.snapshot(key);
      if (snapshot) integrationCircuits["owner:" + short] = { state: snapshot.state, openUntil: snapshot.openUntil };
    }

    const report = buildSelfDiagnosticReport({ ...input, providerCircuits, integrationCircuits });
    const circuitDetails = Object.entries(providerCircuits).map(([provider, snapshot]) => ({
      provider,
      state: snapshot.state,
      description: sharedProviderCircuits.describe("owner:" + context.userId + ":" + provider) ?? snapshot.state,
    }));
    return {
      ok: true as const,
      ownerId: context.userId,
      generatedAt: report.generatedAt,
      summary: selfDiagnosticSummary(report),
      capabilities: report.capabilities,
      blockers: report.blockers,
      anyOperational: report.anyOperational,
      counts: report.health.counts,
      failover: report.failover,
      providerCircuits: circuitDetails,
      integrationCircuits: Object.entries(integrationCircuits).map(([id, snapshot]) => ({
        id,
        state: snapshot.state,
        openUntil: snapshot.openUntil,
      })),
    };
  });
