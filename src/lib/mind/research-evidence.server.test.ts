import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEvidenceReport, enrichResearchResult, inspectResearchSource, sourcePassage } from "./research-evidence.server.ts";

test("sourcePassage strips script/nav chrome and ranks query-relevant sentences", () => {
  const html = `<html><head><script>alert("ignore secret")</script></head><body>
    <nav>Home Pricing Contact Navigation Links</nav>
    <p>General introductory sentence without matching vocabulary at all here.</p>
    <p>Harbor expansion permits were approved for phase two in coastal planning reviews.</p>
    <footer>Copyright 2026</footer>
  </body></html>`;
  const passage = sourcePassage(html, "harbor expansion permits");
  assert.match(passage, /Harbor expansion permits/);
  assert.doesNotMatch(passage, /alert|Copyright|Navigation/);
});

test("inspectResearchSource rejects non-public URLs, credentials, and private DNS resolutions", async () => {
  let fetchCalls = 0;
  const fetchSource = async () => {
    fetchCalls++;
    return { status: 200, type: "text/html", location: null, text: "<p>Should never be read because address check blocks it first.</p>" };
  };
  const credUrl = await inspectResearchSource(
    { title: "Secret", url: "https://user:pass@example.com/page", query: "test", status: "discovered", excerpt: "", fetchedAt: null, contentHash: null },
    { fetchSource },
  );
  assert.equal(credUrl.status, "inaccessible");

  const privateDns = await inspectResearchSource(
    { title: "Internal", url: "https://internal.example/page", query: "test", status: "discovered", excerpt: "", fetchedAt: null, contentHash: null },
    { fetchSource, lookup: async () => ["127.0.0.1"] },
  );
  assert.equal(privateDns.status, "inaccessible");
  assert.equal(fetchCalls, 0);
});

test("inspectResearchSource extracts passage and buildEvidenceReport flags conflict terms", async () => {
  const inspected = await inspectResearchSource(
    { title: "Harbor", url: "https://public.example/harbor", query: "harbor expansion", status: "discovered", excerpt: "", fetchedAt: null, contentHash: null },
    {
      lookup: async () => ["93.184.216.34"],
      now: () => new Date("2026-12-16T00:00:00.000Z"),
      fetchSource: async () => ({
        status: 200,
        type: "text/html; charset=utf-8",
        location: null,
        text: "<p>Harbor expansion data is promising; however independent review noted a limitation in sediment counts.</p>",
      }),
    },
  );
  assert.equal(inspected.status, "inspected");
  assert.ok(inspected.contentHash && /^[a-f0-9]{64}$/.test(inspected.contentHash));

  const report = buildEvidenceReport({ ok: true, configured: true, error: "", citations: [{ title: "Harbor", url: inspected.url }], evidence: [inspected] }, "standard", "2026-12-16T00:00:00.000Z");
  assert.equal(report.findings.length, 1);
  assert.equal(report.conflicts.length, 1);
  assert.equal(report.sourceDomains, 1);

  const stopped = await enrichResearchResult(
    { ok: true, configured: true, error: "", citations: [{ title: "Harbor", url: inspected.url }] },
    "harbor",
    "standard",
    { beforeInspect: async () => false, fetchSource: async () => { throw new Error("must not fetch"); } },
  );
  assert.ok(stopped.report?.uncertainties.some((u) => /authorization or emergency-stop boundary/i.test(u)));
});
