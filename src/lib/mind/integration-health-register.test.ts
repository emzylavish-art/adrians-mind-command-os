import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
  buildIntegrationHealthRegister,
  evidenceFromGrantStatus,
  integrationAtLeast,
  integrationCatalogue,
  integrationHealthMarkdown,
  integrationHealthRow,
  mergeIntegrationEvidence,
  type IntegrationCatalogueEntry,
  type IntegrationEvidenceInput,
} from "./integration-health-register.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const NOW = Date.parse("2026-12-17T12:00:00Z");

function entry(overrides: Partial<IntegrationCatalogueEntry> = {}): IntegrationCatalogueEntry {
  return { id: "test:row", label: "Fixture", kind: "mcp", surface: "Fixture surface", evidence: ["package.json"], ...overrides };
}

describe("integration health register", () => {
  it("catalogue entries reference adapter files that exist in this checkout", () => {
    const catalogue = integrationCatalogue();
    assert.ok(catalogue.length >= 15, "expected every implemented integration surface to be catalogued");
    const ids = catalogue.map((item) => item.id);
    assert.equal(new Set(ids).size, ids.length, "integration ids must be unique");
    for (const item of catalogue) {
      assert.ok(item.evidence.length > 0, `${item.id} needs adapter evidence`);
      for (const file of item.evidence) {
        assert.ok(existsSync(join(repoRoot, file)), `${item.id} evidence missing: ${file}`);
      }
      if (item.docs) assert.ok(existsSync(join(repoRoot, item.docs)), `${item.id} docs missing: ${item.docs}`);
    }
    // Each OAuth connector that the store accepts has a register row.
    for (const connector of ["notion", "youtube", "gmail", "google_calendar", "google_drive", "slack", "github", "vercel"]) {
      assert.ok(ids.includes(`oauth:${connector}`), `missing oauth row for ${connector}`);
    }
  });

  it("levels are sequential and an implemented adapter never implies a working connection", () => {
    const bare = integrationHealthRow(entry(), {}, { now: NOW });
    assert.equal(bare.levels.implemented, "proven");
    assert.equal(bare.levels.configured, "unknown");
    assert.equal(bare.levels.authenticated, "unknown");
    assert.equal(bare.levels.tested, "unknown");
    assert.equal(bare.levels.operational, "unknown");
    assert.equal(bare.reached, "implemented");
    assert.equal(bare.blockedAt, "configured");
    assert.match(bare.summary, /No configuration, authorization or test evidence/);
    assert.equal(integrationAtLeast(bare, "implemented"), true);
    assert.equal(integrationAtLeast(bare, "configured"), false);
  });

  it("a saved authorization is not a successful operation", () => {
    const authOnly = integrationHealthRow(entry(), { configured: true, authenticated: true }, { now: NOW });
    assert.equal(authOnly.reached, "authenticated");
    assert.equal(authOnly.blockedAt, "tested");
    assert.equal(authOnly.levels.operational, "unknown");
    assert.equal(integrationAtLeast(authOnly, "operational"), false);
    assert.match(authOnly.summary, /accepted the credential/);
    assert.match(authOnly.summary, /No recent successful operation/);
  });

  it("an operational claim without fresh evidence is not promoted", () => {
    const unsubstantiated = integrationHealthRow(entry(), {
      configured: true, authenticated: true, tested: true, operational: true,
    }, { now: NOW });
    assert.notEqual(unsubstantiated.reached, "operational");
    assert.equal(unsubstantiated.levels.operational, "unknown");

    const staleEvidence = integrationHealthRow(entry(), {
      configured: true, authenticated: true, tested: true, operational: true,
      lastSuccessAt: "2026-12-10T12:00:00Z",
    }, { now: NOW });
    assert.notEqual(staleEvidence.reached, "operational");
    assert.equal(staleEvidence.levels.operational, "unproven");
    assert.equal(staleEvidence.blockedAt, "operational");
    assert.match(staleEvidence.summary, /older than the freshness window/);

    const future = integrationHealthRow(entry(), {
      configured: true, authenticated: true, tested: true, operational: true,
      lastSuccessAt: "2026-12-18T12:00:00Z",
    }, { now: NOW });
    assert.notEqual(future.reached, "operational");

    const fresh = integrationHealthRow(entry(), {
      configured: true, authenticated: true, tested: true, operational: true,
      lastSuccessAt: "2026-12-17T11:30:00Z",
    }, { now: NOW });
    assert.equal(fresh.reached, "operational");
    assert.equal(fresh.blockedAt, null);
    assert.equal(integrationAtLeast(fresh, "operational"), true);
  });

  it("a higher-level claim cannot skip an unproven lower level", () => {
    const skipped = integrationHealthRow(entry(), {
      configured: false, authenticated: true, tested: true, operational: true,
      lastSuccessAt: "2026-12-17T11:45:00Z",
    }, { now: NOW });
    assert.equal(skipped.levels.configured, "unproven");
    assert.equal(skipped.levels.authenticated, "unknown");
    assert.equal(skipped.levels.tested, "unknown");
    assert.equal(skipped.levels.operational, "unknown");
    assert.equal(skipped.reached, "implemented");
    assert.equal(skipped.blockedAt, "configured");
    assert.equal(integrationAtLeast(skipped, "authenticated"), false);
  });

  it("a missing adapter is honestly recorded as not implemented", () => {
    const absent = integrationHealthRow(entry(), { implemented: false, configured: true, authenticated: true }, { now: NOW });
    assert.equal(absent.levels.implemented, "unproven");
    assert.equal(absent.reached, null);
    assert.equal(absent.blockedAt, "implemented");
    assert.match(absent.summary, /No implementation evidence/);
    assert.equal(integrationAtLeast(absent, "implemented"), false);
  });

  it("register rows never carry secrets or unsafe note content", () => {
    const secret = "ya29.a0AfH6SMB-secret-token-value";
    const register = buildIntegrationHealthRegister({
      now: NOW,
      evidence: {
        "oauth:gmail": {
          configured: true, authenticated: true,
          note: `Authorization: Bearer ${secret}\nclient_secret=${secret}`,
        },
      },
    });
    const serialized = JSON.stringify(register);
    assert.equal(serialized.includes(secret), false, "secret must never appear in register output");
    const gmail = register.rows.find((row) => row.id === "oauth:gmail");
    assert.ok(gmail?.note);
    assert.equal([...gmail!.note!].some((ch) => ch.charCodeAt(0) <= 0x1f), false, "notes must not keep control characters");
    assert.equal(gmail!.note!.length <= 400, true);
  });

  it("unknown evidence keys do not invent rows and counts follow the highest proven level", () => {
    const register = buildIntegrationHealthRegister({
      now: NOW,
      evidence: {
        "oauth:gmail": { configured: true, authenticated: true, tested: true, operational: true, lastSuccessAt: "2026-12-17T11:00:00Z" },
        "oauth:github": { configured: true },
        "not:a:real:integration": { configured: true, authenticated: true },
        "provider:gemini": { lastSuccessAt: "2026-12-01T00:00:00Z" },
      },
    });
    assert.equal(register.rows.some((row) => row.id === "not:a:real:integration"), false);
    const catalogueSize = integrationCatalogue().length;
    assert.equal(register.rows.length, catalogueSize);
    const total = Object.values(register.counts).reduce((sum, value) => sum + value, 0);
    assert.equal(total, catalogueSize);
    assert.equal(register.counts.operational, 1);
    assert.equal(register.counts.configured >= 1, true);
    assert.ok(register.stale.includes("provider:gemini"));
    assert.equal(register.stale.includes("oauth:gmail"), false);
    assert.deepEqual(register.levels, ["implemented", "configured", "authenticated", "tested", "operational"]);
  });

  it("markdown report is stable, secret-free and names the next unproven level", () => {
    const register = buildIntegrationHealthRegister({ now: NOW, evidence: {} });
    const markdown = integrationHealthMarkdown(register);
    assert.match(markdown, /^# Integration health register/);
    assert.match(markdown, /implemented → configured → authenticated → tested → operational/);
    assert.match(markdown, /A saved authorization is not a successful operation/);
    assert.match(markdown, /\| Notion \(oauth:notion\) \| oauth-connector \| implemented \| configured \|/);
    assert.equal(integrationHealthMarkdown(buildIntegrationHealthRegister({ now: NOW, evidence: {} })), markdown);
  });

  it("maps saved OAuth grant status without promoting a saved authorization", () => {
    const connected = evidenceFromGrantStatus({ state: "connected", detail: "saved" });
    const connectedRow = integrationHealthRow(entry(), connected, { now: NOW });
    assert.equal(connectedRow.reached, "configured");
    assert.notEqual(connectedRow.reached, "authenticated");
    assert.match(connectedRow.note ?? "", /saved authorization is not a successful operation/i);

    const unconfigured = integrationHealthRow(entry(), evidenceFromGrantStatus({ state: "not_configured" }), { now: NOW });
    assert.equal(unconfigured.levels.configured, "unproven");
    assert.equal(unconfigured.reached, "implemented");

    const expired = integrationHealthRow(entry(), evidenceFromGrantStatus({ state: "connected", authorization: "expired" }), { now: NOW });
    assert.equal(expired.levels.authenticated, "unproven");
    assert.equal(expired.reached, "configured");

    const reconnect = integrationHealthRow(entry(), evidenceFromGrantStatus({
      state: "connected", recovery: { status: "reconnect_required" },
    }), { now: NOW });
    assert.equal(reconnect.levels.authenticated, "unproven");
    assert.equal(reconnect.reached, "configured");

    const missing = integrationHealthRow(entry(), evidenceFromGrantStatus(null), { now: NOW });
    assert.equal(missing.reached, "implemented");
    assert.equal(missing.levels.configured, "unknown");
  });

  it("merges evidence fragments without letting a later claim erase a negative result", () => {
    const merged = mergeIntegrationEvidence(
      { configured: true, authenticated: false, note: "first" },
      { authenticated: true, tested: true, lastSuccessAt: "2026-12-17T10:00:00Z" },
    );
    assert.equal(merged.configured, true);
    assert.equal(merged.authenticated, false);
    assert.equal(merged.tested, true);
    assert.equal(merged.lastSuccessAt, "2026-12-17T10:00:00.000Z");
    assert.equal(merged.note, "first");
    const later = mergeIntegrationEvidence(
      { lastSuccessAt: "2026-12-17T10:00:00Z" },
      { lastSuccessAt: "2026-12-17T11:00:00Z" },
      { lastSuccessAt: "not-a-date" },
    );
    assert.equal(later.lastSuccessAt, "2026-12-17T11:00:00.000Z");
    const row = integrationHealthRow(entry(), merged, { now: NOW });
    assert.equal(row.levels.authenticated, "unproven");
    assert.notEqual(row.reached, "tested"); // tested is blocked behind the unproven authentication.
  });

  it("rejects malformed timestamps and tolerates null and undefined evidence", () => {
    const input: IntegrationEvidenceInput = { configured: undefined, authenticated: null, lastSuccessAt: "not-a-date" };
    const row = integrationHealthRow(entry(), input, { now: NOW });
    assert.equal(row.lastSuccessAt, null);
    assert.equal(row.levels.configured, "unknown");
    assert.equal(row.levels.authenticated, "unknown");
    assert.equal(row.note, null);
    assert.equal(row.docs, null);
  });
});
