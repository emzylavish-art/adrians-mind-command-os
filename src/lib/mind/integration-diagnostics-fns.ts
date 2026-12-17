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
        return { workerConfigured: Boolean(config.worker), allowedActions: [...config.origins] };
      },
    });

    const report = buildSelfDiagnosticReport(input);
    const { sharedProviderCircuits } = await import("./integration-resilience");
    const providerCircuits: { key: string; state: string; description: string }[] = [];
    // Report any provider circuit currently pausing this owner; keys are
    // namespaced as "owner:<id>:<provider>" so only this owner's are listed.
    for (const capability of report.capabilities) {
      if (capability.kind !== "model-provider") continue;
      const providerId = capability.id.startsWith("provider:") ? capability.id.slice("provider:".length) : capability.id;
      for (const candidate of [providerId, "owner:" + context.userId + ":" + providerId]) {
        const snapshot = sharedProviderCircuits.snapshot(candidate);
        if (snapshot) {
          providerCircuits.push({ key: candidate, state: snapshot.state, description: sharedProviderCircuits.describe(candidate) ?? snapshot.state });
          break;
        }
      }
    }
    return {
      ok: true as const,
      ownerId: context.userId,
      generatedAt: report.generatedAt,
      summary: selfDiagnosticSummary(report),
      capabilities: report.capabilities,
      blockers: report.blockers,
      anyOperational: report.anyOperational,
      counts: report.health.counts,
      providerCircuits,
    };
  });
