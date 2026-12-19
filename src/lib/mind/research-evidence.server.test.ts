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

test("research source inspection is circuit-gated per owner and fails closed without fetching", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 7_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
  const key = "owner:owner-a:research:source";
  const source = { title: "Down", url: "https://down.example/page", query: "topic", status: "discovered" as const, excerpt: "", fetchedAt: null, contentHash: null };
  let calls = 0;
  const failing = async () => { calls += 1; return { status: 503, type: "text/html", location: null, text: "down" }; };
  for (let i = 0; i < 2; i += 1) {
    const failed = await inspectResearchSource(source, { circuits, circuitKey: key, lookup: async () => ["93.184.216.34"], fetchSource: failing });
    assert.equal(failed.status, "inaccessible");
  }
  assert.equal(circuits.snapshot(key)?.state, "open");
  const before = calls;
  const paused = await inspectResearchSource(source, { circuits, circuitKey: key, lookup: async () => ["93.184.216.34"], fetchSource: failing });
  assert.equal(paused.status, "inaccessible");
  assert.match(paused.error ?? "", /paused after repeated upstream failures/);
  assert.equal(calls, before, "no page fetch while the breaker is open");
  // Owner isolation: a different owner's key is unaffected.
  assert.equal(circuits.snapshot("owner:owner-b:research:source"), undefined);
  // Policy refusals never count as upstream failures.
  const policy = await inspectResearchSource({ ...source, url: "http://user:pass@down.example/page" }, { circuits, circuitKey: "owner:owner-c:research:source", lookup: async () => ["93.184.216.34"], fetchSource: failing });
  assert.equal(policy.status, "inaccessible");
  assert.equal(circuits.snapshot("owner:owner-c:research:source")?.state, "closed");
  // After cooldown a healthy read closes the owner-a breaker.
  clock += 6_000;
  const healthy = await inspectResearchSource(source, {
    circuits, circuitKey: key, lookup: async () => ["93.184.216.34"], now: () => new Date("2026-12-17T00:00:00.000Z"),
    fetchSource: async () => ({ status: 200, type: "text/html", location: null, text: "<p>Harbor expansion data is promising for the region and confirmed by two independent sources.</p>" }),
  });
  assert.equal(healthy.status, "inspected");
  assert.equal(circuits.snapshot(key)?.state, "closed");
});

test("a 404 or unreadable page resolves a half-open research source trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 8_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-d:research:source";
  const source = { title: "Page", url: "https://page.example/x", query: "topic", status: "discovered" as const, excerpt: "", fetchedAt: null, contentHash: null };
  const failing = async () => ({ status: 503, type: "text/html", location: null, text: "down" });
  await inspectResearchSource(source, { circuits, circuitKey: key, lookup: async () => ["93.184.216.34"], fetchSource: failing });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 6_000;
  const missing = await inspectResearchSource(source, { circuits, circuitKey: key, lookup: async () => ["93.184.216.34"], fetchSource: async () => ({ status: 404, type: "text/html", location: null, text: "gone" }) });
  assert.equal(missing.status, "inaccessible");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 404 page is an answer, not an outage");
  await inspectResearchSource(source, { circuits, circuitKey: key, lookup: async () => ["93.184.216.34"], fetchSource: failing });
  clock += 6_000;
  const unreadable = await inspectResearchSource(source, { circuits, circuitKey: key, lookup: async () => ["93.184.216.34"], fetchSource: async () => ({ status: 200, type: "application/pdf", location: null, text: "binary" }) });
  assert.equal(unreadable.status, "inaccessible");
  assert.equal(circuits.snapshot(key)?.state, "closed", "an uninspectable 2xx body is not an outage");
});

test("a source body that breaks after its status line resolves a half-open trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 9_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner-e:research:source";
  const source = { title: "Page", url: "https://page.example/x", query: "topic", status: "discovered" as const, excerpt: "", fetchedAt: null, contentHash: null };
  const failing = async () => ({ status: 503, type: "text/html", location: null, text: "down" });
  await inspectResearchSource(source, { circuits, circuitKey: key, lookup: async () => ["93.184.216.34"], fetchSource: failing });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  // The status line arrived, so a broken stream is the source answering badly, not an outage.
  const broken = async () => { throw Object.assign(new Error("stream cut"), { statusReceived: true }); };
  const result = await inspectResearchSource(source, { circuits, circuitKey: key, lookup: async () => ["93.184.216.34"], fetchSource: broken });
  assert.equal(result.status, "inaccessible");
  assert.equal(circuits.snapshot(key)?.state, "closed");
});
