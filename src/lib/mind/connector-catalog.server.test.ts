import assert from "node:assert/strict";
import test from "node:test";
import { readLiveApiDirectory, readLiveComponentCatalog, searchPublicNpmIntegrations } from "./connector-catalog.server.ts";

const sha = (letter: string) => letter.repeat(40);
function response(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "content-type": "application/json" } });
}

test("live Pipedream discovery reads source tree metadata only and parses component records", async () => {
  const commit = sha("a"), rootTree = sha("b"), componentsTree = sha("c");
  const entries = Array.from({ length: 1000 }, (_, index) => ({
    path: "component_" + String(index).padStart(4, "0"),
    type: "tree",
    sha: index.toString(16).padStart(40, "0"),
  }));
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async input => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push(url);
    if (url.endsWith("/commits/master")) return response({ sha: commit, commit: { tree: { sha: rootTree } } });
    if (url.endsWith("/git/trees/" + rootTree)) return response({ sha: rootTree, truncated: false, tree: [{ path: "components", type: "tree", sha: componentsTree }] });
    if (url.endsWith("/git/trees/" + componentsTree)) return response({ sha: componentsTree, truncated: false, tree: entries });
    return response({ message: "unexpected URL" }, 404);
  };
  const result = await readLiveComponentCatalog({ refresh: true, fetchImpl });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.status, "live");
  assert.equal(result.catalog.commit, commit);
  assert.equal(result.catalog.entries.length, 1000);
  assert.equal(result.catalog.entries[0]?.slug, "component_0000");
  assert.equal(calls.length, 3);
  assert.ok(calls.every(url => url.startsWith("https://api.github.com/repos/PipedreamHQ/pipedream/")));
  assert.ok(!calls.some(url => /contents\/|raw\.githubusercontent\.com/.test(url)), "catalog refresh must never download or execute component code");
});

test("live API directory indexes descriptions and versions from APIs.guru", async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async input => {
    calls.push(input instanceof Request ? input.url : String(input));
    return response({
      "fixture.example": {
        preferred: "2.1.0",
        versions: {
          "2.1.0": {
            info: {
              title: "Fixture Calendar",
              description: "Searchable calendar scheduling, event listing and availability API.",
              version: "2.1.0",
              "x-apisguru-categories": ["calendar", "productivity"],
            },
            swaggerUrl: "https://api.apis.guru/v2/specs/fixture.example/2.1.0/openapi.json",
          },
        },
      },
    });
  };
  const result = await readLiveApiDirectory({ refresh: true, fetchImpl });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.status, "live");
  assert.equal(result.catalog.items.length, 1);
  assert.equal(result.catalog.items[0]?.description, "Searchable calendar scheduling, event listing and availability API.");
  assert.equal(result.catalog.items[0]?.version, "2.1.0");
  assert.equal(result.catalog.items[0]?.category, "calendar, productivity");
  assert.equal(calls.length, 1);
  assert.equal(calls[0], "https://api.apis.guru/v2/list.json");
});

test("unavailable upstream catalogs fall back to the last bundled snapshot without inventing a connected state", async () => {
  const unavailable: typeof fetch = async () => response({ error: "fixture offline" }, 503);
  const [components, apis] = await Promise.all([
    readLiveComponentCatalog({ refresh: true, fetchImpl: unavailable }),
    readLiveApiDirectory({ refresh: true, fetchImpl: unavailable }),
  ]);
  assert.equal(components.ok, true);
  assert.equal(apis.ok, true);
  if (!components.ok || !apis.ok) return;
  assert.equal(components.status, "bundled");
  assert.equal(apis.status, "bundled");
  assert.ok(components.catalog.entries.length > 100);
  assert.ok(apis.catalog.items.length > 100);
  assert.match(components.warning ?? "", /HTTP 503/);
  assert.match(apis.warning ?? "", /HTTP 503/);
});

test("NPM discovery searches package metadata only and validates repository links", async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async input => {
    calls.push(input instanceof Request ? input.url : String(input));
    return response({
      total: 2,
      objects: [
        { package: {
          name: "@hyperbrowser/mcp",
          version: "1.2.3",
          description: "MCP server for cloud browser sessions and web extraction.",
          keywords: ["mcp", "browser", "automation"],
          links: { npm: "https://www.npmjs.com/package/@hyperbrowser/mcp", repository: "git+https://github.com/hyperbrowserai/mcp.git" },
          dist: { tarball: "https://registry.npmjs.org/example/-/example-1.0.0.tgz" },
        } },
        { package: {
          name: "tiny-browser",
          version: "0.4.0",
          description: "Local Chrome extension bridge.",
          keywords: ["browser", "extension"],
          links: { repository: "https://evil.example/package" },
        } },
        { package: {
          name: "a".repeat(215),
          version: "0.1.0",
          description: "Malformed overlong package identity.",
          keywords: ["browser"],
          links: { repository: "https://github.com/example/package" },
        } },
      ],
    });
  };
  const result = await searchPublicNpmIntegrations("hyperbrowser", 0, { fetchImpl });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.status, "live");
  assert.equal(result.items.length, 2,"Malformed package identities must be skipped.");
  assert.equal(result.items[0]?.name, "@hyperbrowser/mcp");
  assert.equal(result.items[0]?.repositoryUrl, "https://github.com/hyperbrowserai/mcp");
  assert.equal(result.items[0]?.npmUrl, "https://www.npmjs.com/package/@hyperbrowser/mcp");
  assert.equal(result.items[1]?.repositoryUrl, null);
  assert.equal(result.total, 2);
  assert.equal(result.hasMore, false);
  assert.equal(calls.length, 1);
  assert.ok(calls[0]?.startsWith("https://registry.npmjs.org/-/v1/search?"));
  assert.doesNotMatch(calls[0] || "", /tarball|download/);
});

test("NPM discovery bounds query and pagination and handles upstream rate limits", async () => {
  const invalid = await searchPublicNpmIntegrations("x", 0, { fetchImpl: fetch });
  assert.equal(invalid.ok, false);
  const overlong = await searchPublicNpmIntegrations("browser".repeat(20), 0, { fetchImpl: fetch });
  assert.equal(overlong.ok, false);
  const invalidOffset = await searchPublicNpmIntegrations("browser", 501, { fetchImpl: fetch });
  assert.equal(invalidOffset.ok, false);
  const limited = await searchPublicNpmIntegrations("browser", 0, {
    fetchImpl: async () => response({ error: "rate limited" }, 429),
  });
  assert.equal(limited.ok, false);
  if (!limited.ok) assert.match(limited.error, /HTTP 429/);
});

test("live catalog breakers resolve half-open trials on non-outage answers", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 5_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "pipedream-components";
  const outage: typeof fetch = async () => Response.json({ message: "boom" }, { status: 503 });
  const refused: typeof fetch = async () => Response.json({ message: "not found" }, { status: 404 });
  const malformed: typeof fetch = async () => new Response("not json", { status: 200, headers: { "content-type": "application/json" } });
  await readLiveComponentCatalog({ fetchImpl: outage, circuits });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  const missing = await readLiveComponentCatalog({ fetchImpl: refused, circuits });
  assert.equal(missing.ok, true, "falls back to the bundled snapshot");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 404 is a live catalog answer, not an outage");
  await readLiveComponentCatalog({ fetchImpl: outage, circuits });
  clock += 5_000;
  await readLiveComponentCatalog({ fetchImpl: malformed, circuits });
  assert.equal(circuits.snapshot(key)?.state, "closed", "a malformed 2xx body is not an outage");
});

  test("a catalog 2xx whose body stream breaks mid-read resolves a half-open trial", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let clock = 5_500_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "pipedream-components";
    const outage: typeof fetch = async () => Response.json({ message: "boom" }, { status: 503 });
    const broken: typeof fetch = async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("{part")); c.error(new TypeError("network error mid-body")); } }), { status: 200, headers: { "content-type": "application/json" } });
    await readLiveComponentCatalog({ fetchImpl: outage, circuits });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    await readLiveComponentCatalog({ fetchImpl: broken, circuits });
    assert.equal(circuits.snapshot(key)?.state, "closed", "a body break after a 2xx status is not an outage");
  });

test("NPM search resolves a half-open trial when the registry refuses or returns malformed JSON", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 6_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "npm-registry-search";
  const outage: typeof fetch = async () => Response.json({ message: "boom" }, { status: 503 });
  const refused: typeof fetch = async () => Response.json({ message: "bad query" }, { status: 400 });
  const malformed: typeof fetch = async () => new Response("not json", { status: 200 });
  await searchPublicNpmIntegrations("react", 0, { fetchImpl: outage, circuits });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock += 5_000;
  await searchPublicNpmIntegrations("react", 0, { fetchImpl: refused, circuits });
  assert.equal(circuits.snapshot(key)?.state, "closed", "a 400 refusal is an answer, not an outage");
  await searchPublicNpmIntegrations("react", 0, { fetchImpl: outage, circuits });
  clock += 5_000;
  await searchPublicNpmIntegrations("react", 0, { fetchImpl: malformed, circuits });
  assert.equal(circuits.snapshot(key)?.state, "closed", "malformed 2xx JSON is not an outage");
});

test("a catalog 2xx body-read TimeoutError reopens the half-open trial", async () => {
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  let clock = 7_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "pipedream-components";
  const outage: typeof fetch = async () => Response.json({ message: "boom" }, { status: 503 });
  await readLiveComponentCatalog({ fetchImpl: outage, circuits });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const timedOut: typeof fetch = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{part"));
      controller.error(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }));
    },
  }), { status: 200, headers: { "content-type": "application/json" } });
  await readLiveComponentCatalog({ fetchImpl: timedOut, circuits });
  assert.equal(circuits.snapshot(key)?.state, "open", "a timed-out 2xx stream is an outage, unlike a malformed body");
});
