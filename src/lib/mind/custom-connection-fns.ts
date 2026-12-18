import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";

const STOPPED = "Emergency stop is on. Nothing was called.";

export const listCustomConnectionsFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { databaseConfigured } = await import("./mcp/registry-store");
    const { getSql } = await import("@/lib/db");
    const db = databaseConfigured() ? await getSql() : null;
    const { listCustomConnections } = await import("./custom-connection");
    return { ok: true as const, connections: await listCustomConnections(db, context.userId) };
  });

export const saveCustomConnectionFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { expectedOwnerId?: string; label?: string; kind?: string; url?: string; method?: string; auth?: string; token?: string; fields?: string[] }) => ({
    expectedOwnerId: input.expectedOwnerId,
    label: typeof input.label === "string" ? input.label.slice(0, 80) : "",
    kind: input.kind === undefined ? "mcp" : input.kind,
    url: typeof input.url === "string" ? input.url : "",
    method: input.method,
    auth: input.auth,
    token: input.token,
    fields: input.fields,
  }))
  .handler(async ({ data, context }) => {
    const { haltIsOn } = await import("./halt.server");
    if (data.expectedOwnerId !== undefined && data.expectedOwnerId !== context.userId) return { ok: false as const, error: "Account changed. Reopen Connections." };
    if (await haltIsOn(context.userId)) return { ok: false as const, error: "Emergency stop is on. Nothing was saved." };
    const { reviewCustomConnectionInput } = await import("./custom-connection-input");
    const reviewed = reviewCustomConnectionInput(data);
    if (!reviewed.ok) return reviewed;
    if (data.url.length > 300) return { ok: false as const, error: "The endpoint exceeds 300 characters. Nothing was saved." };
    if (data.kind === "http" && data.method !== undefined && data.method !== "GET" && data.method !== "POST") return { ok: false as const, error: "Choose GET or POST. Nothing was saved." };
    const { databaseConfigured } = await import("./mcp/registry-store");
    const { getSql } = await import("@/lib/db");
    const db = databaseConfigured() ? await getSql() : null;
    const { saveCustomConnection } = await import("./custom-connection");
    return saveCustomConnection(db, context.userId, { ...data, kind: data.kind === "http" ? "http" : "mcp", method: data.method === "POST" ? "POST" : "GET", auth: reviewed.auth, token: reviewed.token, fields: reviewed.fields }, { isHalted: haltIsOn });
  });

export const callCustomConnectionFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { expectedOwnerId?: string; id?: string; operation?: string; args?: Record<string, unknown>; confirmed?: boolean; expectedRevision?: string }) => ({
    expectedOwnerId: input.expectedOwnerId,
    id: typeof input.id === "string" ? input.id.slice(0, 80) : "",
    operation: typeof input.operation === "string" ? input.operation.slice(0, 80) : "",
    args: input.args && typeof input.args === "object" && !Array.isArray(input.args) ? input.args : {},
    confirmed: input.confirmed === true,
    expectedRevision: typeof input.expectedRevision === "string" && /^[a-f0-9]{64}$/.test(input.expectedRevision) ? input.expectedRevision : "",
  }))
  .handler(async ({ data, context }) => {
    const { haltIsOn } = await import("./halt.server");
    if (data.expectedOwnerId !== undefined && data.expectedOwnerId !== context.userId) {
      return { ok: false as const, status: "error" as const, text: "Account changed. Reopen Connections.", connection: null, transport: null, rpc: null };
    }
    if (await haltIsOn(context.userId)) {
      return { ok: false as const, status: "error" as const, text: STOPPED, connection: null, transport: null, rpc: null };
    }
    const { databaseConfigured } = await import("./mcp/registry-store");
    const { getSql } = await import("@/lib/db");
    const db = databaseConfigured() ? await getSql() : null;
    if (!data.expectedRevision) return { ok: false as const, status: "incompatible" as const, text: "Reload the connection and review the call again. Nothing was called.", connection: null, transport: null, rpc: null };
    const { callCustomConnection } = await import("./custom-connection");
    const { sharedIntegrationCircuits } = await import("./integration-resilience");
    return callCustomConnection({
      db, userId: context.userId, ...data, isHalted: haltIsOn,
      circuits: sharedIntegrationCircuits,
      circuitKey: "owner:" + context.userId + ":mcp:" + data.id,
    });
  });

/** Refresh discovery without executing a tool. Existing approvals are invalidated by revision. */
export const refreshCustomConnectionFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id?: string }) => ({ id: typeof input.id === "string" ? input.id.slice(0, 80) : "" }))
  .handler(async ({ data, context }) => {
    const { haltIsOn } = await import("./halt.server");
    if (await haltIsOn(context.userId)) return { ok: false as const, error: STOPPED };
    const { databaseConfigured } = await import("./mcp/registry-store");
    const { getSql } = await import("@/lib/db");
    const db = databaseConfigured() ? await getSql() : null;
    const { refreshMcp } = await import("./custom-connection");
    const { sharedIntegrationCircuits } = await import("./integration-resilience");
    return { ok: true as const, connection: await refreshMcp(db, context.userId, data.id, { isHalted: haltIsOn, circuits: sharedIntegrationCircuits, circuitKey: "owner:" + context.userId + ":mcp:" + data.id }) };
  });

/** Read-only metadata review; never invokes the documented endpoint or accepts a token. */
export const readCatalogApiContractFn = createServerFn({method:"GET"})
  .middleware([authMiddleware])
  .validator((input:{specification:string})=>input)
  .handler(async({data,context})=>{
    const {allowSharedMindRequest}=await import("./rate-limit.server.ts");
    if(!await allowSharedMindRequest("catalog-api-contract",context.userId,12))return {ok:false as const,error:"Too many catalogue review requests. Try again shortly."};
    const {fetchApiContract}=await import("./api-contract.server.ts");
    return fetchApiContract(data?.specification);
  });
