import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { gmailConnectionCards } from "./owner-connections-core.ts";

describe("owner Gmail connection cards", () => {
  it("shows every independently authorized mailbox and marks only the active default", () => {
    const rows = gmailConnectionCards([
      { externalAccountId: "google-subject-a", accountLabel: "adrian@example.com", connectedAt: "2026-12-10T10:00:00.000Z" },
      { externalAccountId: "google-subject-b", accountLabel: "ops@example.com", connectedAt: "2026-12-11T10:00:00.000Z" },
    ], "google-subject-b");
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.detail, "adrian@example.com");
    assert.equal(rows[0]?.status, "Authorization saved");
    assert.equal(rows[1]?.status, "Default · Authorization saved");
    assert.notEqual(rows[0]?.id, rows[1]?.id);
  });

  it("retains a legacy account without exposing credentials", () => {
    const rows = gmailConnectionCards([{ connectedAt: "2026-12-01T00:00:00.000Z" }]);
    assert.equal(rows[0]?.id, "gmail/legacy:2026-12-01T00:00:00.000Z");
    assert.equal(rows[0]?.detail, "Google account");
    assert.equal(JSON.stringify(rows).includes("token"), false);
  });
});

it("loads all durable Gmail grants into the owner Connections view", () => {
  const source = readFileSync(new URL("../owner-connections.ts", import.meta.url), "utf8");
  assert.match(source, /listDurableGmailConnections/);
  assert.match(source, /gmailConnectionCards/);
  assert.match(source, /id === "notion" \|\| id === "gmail"/);
});
