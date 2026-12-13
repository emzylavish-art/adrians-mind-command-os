import test from "node:test";
import assert from "node:assert/strict";
import { isEngineeringFile, isRecordCurrent, validateRecord } from "./apex-guard.mjs";

test("source, configuration, workflow and hook paths are gated", () => {
  for (const path of ["src/main.tsx", "team/runner.py", ".github/workflows/ci.yml", ".githooks/pre-commit", "migrations/001.sql", "package.json", ".devcontainer/devcontainer.json"]) assert.equal(isEngineeringFile(path), true, path);
});
test("task record files are metadata, not recursive code changes", () => {
  assert.equal(isEngineeringFile(".apex/records/task.json"), false);
});
test("ordinary Markdown documentation is not executable engineering code", () => {
  assert.equal(isEngineeringFile("docs/guide.md"), false);
  assert.equal(isEngineeringFile("APEX_ENGINEERING.md"), false);
});
test("valid APEX record covers every changed engineering file", () => {
  const record = { objective: "Implement guarded coding", constraints: "No deploy", sourceOfTruth: "Repository", scope: "Gate and tests", acceptanceCriteria: ["Gate validates records"], implementation: { summary: "Added guard", files: ["scripts/apex-guard.mjs"] }, verification: ["node --test scripts/apex-guard.test.mjs"], risks: "Branch protection must require the check" };
  assert.deepEqual(validateRecord(record, ["scripts/apex-guard.mjs"]), []);
});
test("record fails when criteria or changed-file coverage is missing", () => {
  const errors = validateRecord({}, ["src/new-feature.ts"]);
  assert.ok(errors.some((item) => item.includes("acceptanceCriteria")));
  assert.ok(errors.some((item) => item.includes("src/new-feature.ts")));
});
test("record must disclose remaining risks", () => {
  const record = { objective: "x", constraints: "x", sourceOfTruth: "x", scope: "x", acceptanceCriteria: ["x"], verification: ["x"], implementation: { summary: "x", files: ["src/x.ts"] } };
  assert.ok(validateRecord(record, ["src/x.ts"]).some((item) => item.includes("risks")));
});

test("a task record must be part of the current change set, preventing stale-record reuse", () => {
  const record = ".apex/records/task.json";
  assert.equal(isRecordCurrent(record, [record, "src/feature.ts"]), true);
  assert.equal(isRecordCurrent(record, ["src/feature.ts"]), false);
});
