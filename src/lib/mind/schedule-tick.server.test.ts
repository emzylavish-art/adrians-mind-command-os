import assert from "node:assert/strict";
import test from "node:test";
import { handleScheduleTick } from "./schedule-tick.server.ts";

test("hosted schedule tick accepts CRON_SECRET and fails closed otherwise", async () => {
  const oldCron = process.env.CRON_SECRET;
  const oldWorker = process.env.MIND_SCHEDULE_WORKER_TOKEN;
  const token = "cron-secret-for-tests-only-0123456789abcdef";
  process.env.CRON_SECRET = token;
  delete process.env.MIND_SCHEDULE_WORKER_TOKEN;
  try {
    const wrong = await handleScheduleTick(new Request("https://example.test/api/mind/schedules/tick", {
      method: "POST",
      headers: { authorization: "Bearer wrong-token" },
    }), { pass: async () => ({ owners: 0, ran: 0, skipped: 0, failed: 0, recovered: 0 }) });
    assert.equal(wrong.status, 401);

    const right = await handleScheduleTick(new Request("https://example.test/api/mind/schedules/tick", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    }), { pass: async () => ({ owners: 1, ran: 2, skipped: 0, failed: 0, recovered: 0 }) });
    assert.equal(right.status, 200);
    const body = await right.json() as { ok: boolean; summary: { ran: number } };
    assert.equal(body.ok, true);
    assert.equal(body.summary.ran, 2);

    const method = await handleScheduleTick(new Request("https://example.test/api/mind/schedules/tick", { method: "GET" }), { token });
    assert.equal(method.status, 405);
  } finally {
    if (oldCron === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = oldCron;
    if (oldWorker === undefined) delete process.env.MIND_SCHEDULE_WORKER_TOKEN; else process.env.MIND_SCHEDULE_WORKER_TOKEN = oldWorker;
  }
});
