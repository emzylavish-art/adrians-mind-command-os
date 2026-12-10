import assert from "node:assert/strict";
import test from "node:test";
import { readLiveApiDirectory, readLiveComponentCatalog } from "./connector-catalog.server.ts";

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
