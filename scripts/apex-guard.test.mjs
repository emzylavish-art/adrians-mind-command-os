import test from "node:test";
import assert from "node:assert/strict";
import { isEngineeringFile, validateRecord } from "./apex-guard.mjs";

test("engineering source, workflow and hook paths are gated", () => {
  for (const path of ["src/main.tsx", "team/runner.py", ".github/workflows/ci.yml", ".githooks/pre-commit", "migrations/001.sql", "package.json"]) {
    assert.equal(isEngineeringFile(path), true, path);
  }
});

test("ordinary markdown documentation is not treated as executable engineering code", () => {
  assert.equal(isEngineeringFile("docs/guide.md"), false);
  assert.equal(isEngineeringFile("APEX_ENGINEERING.md"), false);
});

test("valid APEX record covers every changed engineering file", () => {
  const record = {
    objective: "Implement a guarded coding workflow",
    constraints: "No deployment or merge",
    sourceOfTruth: "Current repository tree and tests",
    scope: "Guard, tests, hook, workflow",
    acceptanceCriteria: ["Gate validates the task record"],
    implementation: { summary: "Added executable gate", files: ["scripts/apex-guard.mjs"] },
    verification: ["node --test scripts/apex-guard.test.mjs"],
    risks: "GitHub branch protection must require the status check",
  };
  assert.deepEqual(validateRecord(record, ["scripts/apex-guard.mjs"]), []);
});

test("record fails when acceptance evidence or changed-file coverage is missing", () => {
  const errors = validateRecord({}, ["src/new-feature.ts"]);
  assert.ok(errors.some((item) => item.includes("acceptanceCriteria")));
  assert.ok(errors.some((item) => item.includes("src/new-feature.ts")));
});

test("record cannot omit the risk disclosure", () => {
  const record = {
    objective: "x", constraints: "x", sourceOfTruth: "x", scope: "x",
    acceptanceCriteria: ["x"], verification: ["x"],
    implementation: { summary: "x", files: ["src/x.ts"] },
  };
  assert.ok(validateRecord(record, ["src/x.ts"]).some((item) => item.includes("risks")));
});
