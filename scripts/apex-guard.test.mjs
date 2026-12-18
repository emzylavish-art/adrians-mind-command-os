import test from "node:test";
import assert from "node:assert/strict";
import { isEngineeringFile, isRecordCurrent, validateRecord, validateRecordSet } from "./apex-guard.mjs";

test("source, configuration, workflow, instruction and hook paths are gated", () => {
  for (const path of ["src/main.tsx", "team/runner.py", ".github/workflows/ci.yml", ".github/copilot-instructions.md", ".cursor/rules/apex.mdc", ".githooks/pre-commit", "migrations/001.sql", "package.json", ".devcontainer/devcontainer.json", "AGENTS.md", "APEX_ENGINEERING.md", "APEX_AUTONOMOUS_EXECUTION_V3.md", "team/agents/engineering.md", "docs/AI_TEAM_OPERATOR_GUIDE.md", "Cargo.toml", "Dockerfile", ".agents/skills/apex/SKILL.md", ".claude/skills/apex/SKILL.md", ".gemini/skills/apex/SKILL.md", ".windsurf/rules/apex.md", ".clinerules/01-apex.md"]) assert.equal(isEngineeringFile(path), true, path);
});
test("task record files are metadata, not recursive code changes", () => assert.equal(isEngineeringFile(".apex/records/task.json"), false));
test("ordinary Markdown documentation is not executable engineering code", () => assert.equal(isEngineeringFile("docs/guide.md"), false));
const validRecord = (files = ["scripts/apex-guard.mjs"]) => ({ schemaVersion: 1, objective: "Implement guarded coding", constraints: "No deploy", sourceOfTruth: "Repository", scope: "Gate and tests", acceptanceCriteria: ["Gate validates records"], implementation: { summary: "Added guard", files }, verification: ["node --test scripts/apex-guard.test.mjs"], risks: "Branch protection must require the check" });
test("valid APEX record exactly covers every changed engineering file", () => assert.deepEqual(validateRecord(validRecord(), ["scripts/apex-guard.mjs"]), []));
test("record fails when criteria or changed-file coverage is missing", () => {
  const errors = validateRecord({}, ["src/new-feature.ts"]);
  assert.ok(errors.some((item) => item.includes("schemaVersion")));
  assert.ok(errors.some((item) => item.includes("acceptanceCriteria")));
  assert.ok(errors.some((item) => item.includes("src/new-feature.ts")));
});
test("record must disclose remaining risks", () => {
  const record = validRecord();
  delete record.risks;
  assert.ok(validateRecord(record, ["scripts/apex-guard.mjs"]).some((item) => item.includes("risks")));
});
test("task record must be part of current change set, preventing stale-record reuse", () => {
  const record = ".apex/records/task.json";
  assert.equal(isRecordCurrent(record, [record, "src/feature.ts"]), true);
  assert.equal(isRecordCurrent(record, ["src/feature.ts"]), false);
});
test("record paths normalize Windows separators", () => {
  assert.deepEqual(validateRecord(validRecord([String.raw`scripts\apex-guard.mjs`]), ["scripts/apex-guard.mjs"]), []);
});
test("record cannot claim unrelated or stale changed files", () => {
  assert.ok(validateRecord(validRecord(["scripts/apex-guard.mjs", "old/file.ts"]), ["scripts/apex-guard.mjs"]).some((item) => item.includes("outside this change set")));
});
test("deleted engineering paths remain classified and must be recorded", () => assert.equal(isEngineeringFile("src/removed-feature.ts"), true));

test("a task record remains current when it appears anywhere in the full PR change set", () => {
  const fullPullRequestChangeSet = [
    "scripts/apex-guard.mjs",
    "scripts/apex-guard.test.mjs",
    ".apex/records/apex-multi-task-coverage.json",
  ];
  assert.equal(isRecordCurrent(".apex/records/apex-multi-task-coverage.json", fullPullRequestChangeSet), true);
});

test("multiple current task records collectively cover one change set", () => {
  const records = [
    { path: ".apex/records/one.json", record: validRecord(["scripts/one.mjs"]) },
    { path: ".apex/records/two.json", record: validRecord(["src/two.ts"]) },
  ];
  assert.deepEqual(validateRecordSet(records, ["scripts/one.mjs", "src/two.ts"]), []);
});

test("multiple task records fail when any engineering file is uncovered", () => {
  const records = [
    { path: ".apex/records/one.json", record: validRecord(["scripts/one.mjs"]) },
  ];
  assert.ok(validateRecordSet(records, ["scripts/one.mjs", "src/uncovered.ts"]).some((item) => item.includes("src/uncovered.ts")));
});

test("each task record must declare only its own changed engineering files", () => {
  const records = [
    { path: ".apex/records/one.json", record: validRecord(["scripts/one.mjs", "src/stale.ts"]) },
    { path: ".apex/records/two.json", record: validRecord(["src/two.ts"]) },
  ];
  assert.ok(validateRecordSet(records, ["scripts/one.mjs", "src/two.ts"]).some((item) => item.includes("outside this change set")));
});

test("a change set with no current task records is rejected", () => {
  assert.ok(validateRecordSet([], ["src/feature.ts"]).some((item) => item.includes("no current APEX task records")));
});
