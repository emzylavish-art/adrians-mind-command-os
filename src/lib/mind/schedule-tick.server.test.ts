import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { handleScheduleTick } from "./schedule-tick.server.ts";

const summary = { owners: 1, ran: 2, skipped: 0, failed: 0, recovered: 0 };

test("Vercel's hourly path schedule uses GET and CRON_SECRET", async () => {
  const oldCron = process.env.CRON_SECRET;
  const oldWorker = process.env.MIND_SCHEDULE_WORKER_TOKEN;
  const token = "cron-secret-for-tests-only-0123456789abcdef";
  process.env.CRON_SECRET = token;
  delete process.env.MIND_SCHEDULE_WORKER_TOKEN;
  try {
    const missing = await handleScheduleTick(new Request("https://example.test/api/mind/schedules/tick", { method: "GET" }), { pass: async () => summary });
    assert.equal(missing.status, 401);
    const wrong = await handleScheduleTick(new Request("https://example.test/api/mind/schedules/tick", { method: "GET", headers: { authorization: "Bearer wrong-token" } }), { pass: async () => summary });
    assert.equal(wrong.status, 401);
    const right = await handleScheduleTick(new Request("https://example.test/api/mind/schedules/tick", { method: "GET", headers: { authorization: `Bearer ${token}` } }), { pass: async () => summary });
    assert.equal(right.status, 200);
    const body = await right.json() as { ok: boolean; summary: { ran: number } };
    assert.equal(body.ok, true);
    assert.equal(body.summary.ran, 2);
  } finally {
    if (oldCron === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = oldCron;
    if (oldWorker === undefined) delete process.env.MIND_SCHEDULE_WORKER_TOKEN; else process.env.MIND_SCHEDULE_WORKER_TOKEN = oldWorker;
  }
});

test("manual POST worker calls retain their separate worker token", async () => {
  const oldCron = process.env.CRON_SECRET;
  const oldWorker = process.env.MIND_SCHEDULE_WORKER_TOKEN;
  const cron = "cron-secret-for-tests-only-0123456789abcdef";
  const worker = "worker-secret-for-tests-only-0123456789abcdef";
  process.env.CRON_SECRET = cron;
  delete process.env.MIND_SCHEDULE_WORKER_TOKEN;
  try {
    const cronOnly = await handleScheduleTick(new Request("https://example.test/api/mind/schedules/tick", { method: "POST", headers: { authorization: `Bearer ${cron}` } }), { pass: async () => summary });
    assert.equal(cronOnly.status, 503);
    process.env.MIND_SCHEDULE_WORKER_TOKEN = worker;
    const right = await handleScheduleTick(new Request("https://example.test/api/mind/schedules/tick", { method: "POST", headers: { authorization: `Bearer ${worker}` } }), { pass: async () => summary });
    assert.equal(right.status, 200);
  } finally {
    if (oldCron === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = oldCron;
    if (oldWorker === undefined) delete process.env.MIND_SCHEDULE_WORKER_TOKEN; else process.env.MIND_SCHEDULE_WORKER_TOKEN = oldWorker;
  }
});

test("Vercel configuration has one hourly worker trigger and no duplicate legacy cron", () => {
  const config = JSON.parse(readFileSync(resolve(process.cwd(), "vercel.json"), "utf8")) as {
    crons?: unknown[];
    schedules?: Record<string, { schedule: string; path: string; timezone?: string; requestMethod?: string }>;
  };
  assert.equal(config.crons, undefined);
  assert.deepEqual(config.schedules?.["mind-os-hourly-worker"], {
    schedule: "0 * * * *",
    path: "/api/mind/schedules/tick",
    timezone: "UTC",
    requestMethod: "GET",
  });
});

test("unsupported methods fail closed", async () => {
  const response = await handleScheduleTick(new Request("https://example.test/api/mind/schedules/tick", { method: "PUT" }));
  assert.equal(response.status, 405);
});

test("hourly hosted schedule pass delivers newly recorded inbox notices", async () => {
  const order: string[] = [];
  const token = "cron-secret-for-tests-only-0123456789abcdef";
  const response = await handleScheduleTick(new Request("https://example.test/api/mind/schedules/tick", {
    method: "GET", headers: { authorization: "Bearer " + token },
  }), {
    token,
    pass: async () => { order.push("schedule"); return summary; },
    notifications: async () => { order.push("notifications"); return { checked: 1, accepted: 1, rejected: 0, unknown: 0 }; },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(order, ["schedule", "notifications"]);
  const body = await response.json() as { notifications: { accepted: number } };
  assert.equal(body.notifications.accepted, 1);
});

test("notification delivery failure does not mark a completed schedule pass as failed", async () => {
  const token = "cron-secret-for-tests-only-0123456789abcdef";
  const response = await handleScheduleTick(new Request("https://example.test/api/mind/schedules/tick", {
    method: "GET", headers: { authorization: "Bearer " + token },
  }), { token, pass: async () => summary, notifications: async () => { throw new Error("provider unavailable"); } });
  assert.equal(response.status, 200);
  const body = await response.json() as { ok: boolean; notifications: { error: string } };
  assert.equal(body.ok, true);
  assert.match(body.notifications.error, /inbox items remain available/i);
});
