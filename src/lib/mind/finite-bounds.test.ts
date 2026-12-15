import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { addSchedule, readFleet } from "./fleet.ts";
import { MAX_HISTORY_IMAGES, prepareHistoryContext } from "./media/history.ts";
import { setLedgerUsed } from "./media/storage/ledger.ts";
import { emptyWorkspace } from "./workspace.ts";

test("readFleet and addSchedule normalize non-finite clock and missed counts", () => {
  const ws = {
    ...emptyWorkspace(),
    schedules: [
      {
        id: "sched-1",
        name: "Daily check",
        intervalMinutes: 60,
        nextRunAt: "2026-12-15T12:00:00.000Z",
        lastRunAt: null,
        enabled: true,
        clockHour: Number.NaN,
        clockMinute: Number.POSITIVE_INFINITY,
        missedOccurrences: Number.NaN,
        occurrences: [
          {
            id: "occ-1",
            dueAt: "2026-12-15T11:00:00.000Z",
            updatedAt: "2026-12-15T11:01:00.000Z",
            state: "skipped",
            detail: "missed",
            missedCount: Number.NaN,
          },
        ],
      },
    ],
  };
  const fleet = readFleet(ws);
  const job = fleet.schedules[0]!;
  assert.equal(job.clockHour, null);
  assert.equal(job.clockMinute, null);
  assert.equal(job.missedOccurrences, 0);
  assert.equal(job.occurrences?.[0]?.missedCount, 0);

  const created = addSchedule(
    emptyWorkspace(),
    "NaN minute check",
    null,
    60,
    "2026-12-15T08:00:00.000Z",
    "UTC",
    9,
    Number.NaN,
  );
  assert.equal(created.ok, true);
  if (created.ok) {
    assert.equal(created.ws.schedules[0]?.clockMinute, 0);
  }
});

test("prepareHistoryContext does not bypass image budget when options are NaN", () => {
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const history = Array.from({ length: MAX_HISTORY_IMAGES + 3 }, (_, idx) => ({
    id: `m-${idx}`,
    role: "user" as const,
    content: `Image ${idx}`,
    images: [{ name: `pic-${idx}.png`, dataUrl: png, origin: "attached" as const }],
  }));
  const res = prepareHistoryContext(history, "check", {
    maxImages: Number.NaN,
    maxImageChars: Number.NaN,
  });
  assert.equal(res.included.length, MAX_HISTORY_IMAGES);
  assert.equal(res.omitted.length, 3);
});

test("setLedgerUsed clamps NaN and Infinity to 0 in persisted JSON", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mind-ledger-"));
  const file = join(dir, "ledger.json");
  try {
    await setLedgerUsed("google_drive", "a@example.com", Number.NaN, file);
    let data = JSON.parse(readFileSync(file, "utf8")) as { accounts: Record<string, { usedBytes: number }> };
    assert.equal(Object.values(data.accounts)[0]?.usedBytes, 0);

    await setLedgerUsed("google_drive", "a@example.com", Number.POSITIVE_INFINITY, file);
    data = JSON.parse(readFileSync(file, "utf8")) as { accounts: Record<string, { usedBytes: number }> };
    assert.equal(Object.values(data.accounts)[0]?.usedBytes, 0);

    await setLedgerUsed("google_drive", "a@example.com", 42.9, file);
    data = JSON.parse(readFileSync(file, "utf8")) as { accounts: Record<string, { usedBytes: number }> };
    assert.equal(Object.values(data.accounts)[0]?.usedBytes, 42);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
