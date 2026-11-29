import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the historical deploy notes do not tell an operator that the website build migrates", () => {
  const checklist = readFileSync(new URL("../docs/PRODUCTION_DEPLOY_CHECKLIST.md", import.meta.url), "utf8");
  const diffNote = readFileSync(new URL("../docs/ORIGIN_MAIN_DIFF_8efad63.md", import.meta.url), "utf8");
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.scripts.build.includes("migrate.mjs"), false);
  assert.equal(pkg.scripts["db:migrate"], "node scripts/migrate.mjs");
  assert.match(checklist, /not a production receipt/i);
  assert.match(checklist, /does not run `scripts\/migrate\.mjs`/);
  assert.doesNotMatch(checklist, /`npm run build` runs `scripts\/migrate\.mjs`/);
  assert.match(diffNote, /does not run `scripts\/migrate\.mjs`/);
  assert.doesNotMatch(diffNote, /`npm run build` runs `scripts\/migrate\.mjs`/);
});
