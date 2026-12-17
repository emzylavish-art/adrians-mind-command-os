import { timingSafeEqual } from "node:crypto";
import { readBearerToken } from "../auth/bearer.ts";
import type { WorkerPass } from "./worker-pass.ts";

export async function handleScheduleTick(request: Request, deps: {
  token?: string;
  pass?: () => Promise<WorkerPass>;
  notifications?: () => Promise<unknown>;
} = {}): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  if (request.method !== "POST" && request.method !== "GET") return json({ ok: false, error: "Method not allowed." }, 405);
  // Vercel scheduled path targets and legacy Cron invoke GET with Authorization: Bearer $CRON_SECRET.
  // Manual/hosted POST calls retain their independent worker token.
  const expected = deps.token ?? (request.method === "GET" ? process.env.CRON_SECRET : process.env.MIND_SCHEDULE_WORKER_TOKEN);
  if (!expected || expected.length < 32) return json({ ok: false, error: "The hosted schedule worker is not configured." }, 503);
  const provided = readBearerToken(request) ?? "";
  const left = Buffer.from(expected), right = Buffer.from(provided);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return json({ ok: false, error: "Worker authorization is required." }, 401);
  try {
    const pass = deps.pass || (async () => {
      const { getSql } = await import("../db.ts");
      const { runLocalSchedulePass } = await import("./worker-pass.ts");
      const { readHaltState } = await import("./halt.server.ts");
      const sql = await getSql();
      if (!sql.transaction) throw new Error("Shared execution storage is unavailable.");
      return runLocalSchedulePass(sql, new Date().toISOString(), "hosted-schedule-worker", readHaltState, "hosted-worker");
    });
    const summary = await pass();
    let notifications: unknown;
    if (request.method === "GET") {
      try {
        const deliver = deps.notifications || (async () => {
          const { getSql } = await import("../db.ts");
          const { runNotificationPass } = await import("./notification-delivery.server.ts");
          const { notificationTransports } = await import("./notification-transports.server.ts");
          return runNotificationPass(await getSql(), notificationTransports());
        });
        notifications = await deliver();
      } catch {
        notifications = { error: "Notification delivery could not be verified; the saved inbox items remain available." };
      }
    }
    return json({ ok: true, execution: "bounded local tools only; model and external operations require separate reviewed execution", summary, ...(notifications !== undefined ? { notifications } : {}) });
  } catch {
    return json({ ok: false, error: "The schedule pass could not be verified. No completion was assumed." }, 503);
  }
}
