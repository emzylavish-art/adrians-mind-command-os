import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildIntentCatalog } from "../intent/catalog.ts";

test("Cycle 13: EveWorkbench gates /api/mind/receipts on verified ownerId and uses include/no-store", () => {
  const wb = readFileSync("src/components/mind/eve-workbench.tsx", "utf8");
  assert.match(wb, /useCurrentUser\(\)/);
  assert.match(wb, /if \(!ownerId\) return \(\) => \{ canceled = true; \};/);
  assert.match(wb, /credentials:\s*"include"/);
  assert.match(wb, /cache:\s*"no-store"/);
  assert.match(wb, /response\.status === 401/);
  assert.match(wb, /if \(!response\.ok\) return \{ status: "unavailable"/);
  assert.match(wb, /\}, \[ownerId\]\);/);

  const route = readFileSync("src/routes/api/mind/receipts.ts", "utf8");
  assert.match(route, /sessionErrorStatus\(error\)/);
  assert.match(route, /"cache-control": "no-store"/);
  assert.match(route, /"x-content-type-options": "nosniff"/);
});

test("Cycle 13: bare 'research' alias is reserved for in-app Research workspace, not external /research website", () => {
  const catalog = buildIntentCatalog();
  const internalResearch = catalog.find((i) => i.id === "view:research");
  const externalResearch = catalog.find((i) => i.id === "route:/research");
  assert.ok(internalResearch, "view:research intent missing");
  assert.ok(externalResearch, "route:/research intent missing");
  assert.equal(externalResearch.label, "Open Research website");
  assert.ok(
    !externalResearch.aliases.some((a) => a.toLowerCase() === "research"),
    "external /research route must not claim bare 'research' alias",
  );
  assert.ok(
    internalResearch.aliases.some((a) => a.toLowerCase() === "research"),
    "in-app view:research must retain bare 'research' alias",
  );
});
