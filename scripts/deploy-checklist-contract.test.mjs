import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the historical deploy notes do not tell an operator that the website build migrates", () => {
  const checklist = readFileSync(new URL("../docs/PRODUCTION_DEPLOY_CHECKLIST.md", import.meta.url), "utf8");
  const diffNote = readFileSync(new URL("../docs/ORIGIN_MAIN_DIFF_8efad63.md", import.meta.url), "utf8");
  const prompt = readFileSync(new URL("../.handoff/MANUS_PROMPT_2026-11-10.md", import.meta.url), "utf8");
  const avatar = readFileSync(new URL("../.handoff/MANUS_AVATAR_2026-11-10.md", import.meta.url), "utf8");
  const testing = readFileSync(new URL("../docs/TESTING_AND_VERIFICATION.md", import.meta.url), "utf8");
  const kimi = readFileSync(new URL("../docs/KIMI_CODE_PHASE_0_AUDIT.md", import.meta.url), "utf8");
  const takeover = readFileSync(new URL("../.handoff/MANUS_TAKEOVER_2026-11-10.md", import.meta.url), "utf8");
  const mergeHandoff = readFileSync(new URL("../.handoff/MANUS_MERGE_DEPLOY_HANDOFF.md", import.meta.url), "utf8");
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.scripts.build.includes("migrate.mjs"), false);
  assert.equal(pkg.scripts["db:migrate"], "node scripts/migrate.mjs");
  assert.match(checklist, /not a production receipt/i);
  assert.match(checklist, /does not run `scripts\/migrate\.mjs`/);
  assert.doesNotMatch(checklist, /`npm run build` runs `scripts\/migrate\.mjs`/);
  assert.doesNotMatch(checklist, /A production build will apply every unrecorded file/);
  assert.match(diffNote, /does not run `scripts\/migrate\.mjs`/);
  assert.doesNotMatch(diffNote, /`npm run build` runs `scripts\/migrate\.mjs`/);
  for (const note of [prompt, avatar, testing, kimi]) {
    assert.match(note, /does not run `scripts\/migrate\.mjs`/);
    assert.doesNotMatch(note, /`npm run build` runs `scripts\/migrate\.mjs`/);
    assert.match(note, /not a production receipt/i);
  }
  assert.match(prompt, /not a current deploy order/i);
  for (const handoff of [takeover, mergeHandoff]) {
    assert.match(handoff, /not a current deploy order/i);
    assert.match(handoff, /not a production receipt/i);
    assert.match(handoff, /does not run `scripts\/migrate\.mjs`/);
  }
});
