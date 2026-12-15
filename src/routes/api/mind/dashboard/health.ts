import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { requireUserId } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { allowMindRequest } from "@/lib/mind/limits";
import { readFleet } from "@/lib/mind/fleet";
import { interpretWorkerHealth, type WorkerFile } from "@/lib/mind/worker-health";
import { readWorkerStatusFile } from "@/lib/mind/worker-heartbeat.server";
import { buildOperationalHealth } from "@/lib/mind/dashboard/operational-health";
// @deprecated 2026-12-15: direct local-only status read superseded by readWorkerStatusFile().
// import { readFileSync } from "node:fs";
import { projectNexusWorkspace,nexusHealthRuns } from "@/lib/mind/dashboard/nexus-data";
import { readHaltSnapshot } from "@/lib/mind/halt.server";
import { snapshotRevision } from "@/lib/mind/store";
import { readNexusSupplement } from "@/lib/mind/dashboard/nexus-sources.server";
import { watchNexus } from "@/lib/mind/dashboard/nexus-watch.server";
import { decideRequestIsolation } from "@/lib/mind/request-guard";

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
export const Route = createFileRoute("/api/mind/dashboard/health")({
  server: { handlers: { GET: async ({ request }) => {
    if (decideRequestIsolation(request) === "block") return reply({ok:false,error:"Cross-site dashboard reads are blocked."},403);
    let owner: string;
    try { owner = await requireUserId(readBearerToken(request)); }
    catch { return reply({ ok: false, error: "Sign in to view operational health." }, 401); }
    if (owner === "dev-user") return reply({ ok: false, error: "Sign in to view operational health." }, 401);
    if (new URL(request.url).searchParams.get("watch") === "1") {
      if (!allowMindRequest("dashboard_watch",owner,6)) return reply({ok:false,error:"Wait before reconnecting the change stream."},429);
      return watchNexus(owner,request.signal);
    }
    if (!allowMindRequest("dashboard_health", owner, 12)) return reply({ ok: false, error: "Wait before refreshing operational health." }, 429);
    const now = Date.now();
    let storageReadable = false;
    let payload: unknown = null;
    let snapshotUpdatedAt: string | null = null;
    try {
      const sql = await getSql();
      const rows = await sql<{ payload: unknown; updated_at: string | Date }>`select payload, updated_at from mind_snapshot where user_id = ${owner}`;
      payload = typeof rows[0]?.payload === "string" ? JSON.parse(rows[0].payload) : rows[0]?.payload ?? null;
      snapshotUpdatedAt = rows[0]?.updated_at ? new Date(rows[0].updated_at).toISOString() : null;
      storageReadable = true;
    } catch { /* Read failure remains distinct from a valid empty workspace. */ }
    // @deprecated 2026-12-15: direct local-only status read superseded by readWorkerStatusFile(),
    // which checks mind_worker_heartbeat on Neon and falls back to .data/worker-status.json.
    // let worker: WorkerFile | null = null;
    // try { worker = JSON.parse(readFileSync(".data/worker-status.json", "utf8")) as WorkerFile; } catch { /* No heartbeat is not proof of a hosted worker. */ }
    const worker: WorkerFile | null = await readWorkerStatusFile();
    const health = buildOperationalHealth({ now, runs: nexusHealthRuns(payload,readFleet(payload).runs), storageReadable, snapshotUpdatedAt, worker: { ...interpretWorkerHealth(worker, now, 90_000), heartbeatAt: worker?.heartbeatAt ?? null }, revision: process.env.VERCEL_GIT_COMMIT_SHA || process.env.GIT_COMMIT_SHA || null });
    const inventory = projectNexusWorkspace(payload, storageReadable);
    const [control,supplement] = await Promise.all([readHaltSnapshot(owner),getSql().then(sql=>readNexusSupplement(sql,owner,now,payload,storageReadable)).catch(()=>({records:[],unavailable:["Durable auxiliary sources"],partial:[]}))]);
    const workspaceRevision = storageReadable ? snapshotRevision(payload) : null;
    return reply({ ok: true, ownerId: owner, health, inventory, control, supplement, workspaceRevision });
  } } },
});
