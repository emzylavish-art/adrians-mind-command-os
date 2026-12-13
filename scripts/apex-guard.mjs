#!/usr/bin/env node
import { readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CODE_EXTENSIONS = new Set([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".py", ".sh", ".ps1", ".go", ".rs", ".java", ".cs", ".sql", ".yml", ".yaml", ".json"]);
const CODE_FILES = new Set(["Dockerfile", "Makefile", "package.json", "package-lock.json", "pyproject.toml", "requirements.txt"]);
const RECORD_DIR = ".apex/records";

export function isEngineeringFile(path) {
  const normalized = path.replaceAll("\\", "/");
  if (normalized.startsWith(RECORD_DIR + "/")) return false;
  const name = normalized.split("/").at(-1);
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
  return CODE_EXTENSIONS.has(ext) || CODE_FILES.has(name) ||
    normalized.startsWith(".github/workflows/") ||
    normalized.startsWith(".githooks/") ||
    normalized.startsWith("migrations/");
}

export function isRecordCurrent(recordPath, changedPaths) {
  return changedPaths.includes(recordPath);
}

export function validateRecord(record, changedFiles) {
  const errors = [];
  for (const key of ["objective", "constraints", "sourceOfTruth", "scope"]) {
    if (typeof record?.[key] !== "string" || !record[key].trim()) errors.push(`record.${key} must be a non-empty string`);
  }
  for (const key of ["acceptanceCriteria", "verification"]) {
    if (!Array.isArray(record?.[key]) || record[key].length === 0 || record[key].some((v) => typeof v !== "string" || !v.trim())) errors.push(`record.${key} must be a non-empty array of non-empty strings`);
  }
  if (typeof record?.implementation?.summary !== "string" || !record.implementation.summary.trim()) errors.push("record.implementation.summary must be a non-empty string");
  if (!Array.isArray(record?.implementation?.files) || record.implementation.files.length === 0 || record.implementation.files.some((v) => typeof v !== "string" || !v.trim())) {
    errors.push("record.implementation.files must list every changed engineering file");
    for (const file of changedFiles) errors.push(`changed engineering file is not declared in record: ${file}`);
  } else {
    const declared = new Set(record.implementation.files.map((v) => v.replaceAll("\\", "/")));
    for (const file of changedFiles) if (!declared.has(file)) errors.push(`changed engineering file is not declared in record: ${file}`);
  }
  if (typeof record?.risks !== "string" || !record.risks.trim()) errors.push("record.risks must describe remaining risks or explicitly say none identified");
  return errors;
}

function git(args) {
  const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `git ${args.join(" ")} failed`);
  return result.stdout;
}

function validateCanonicalContract() {
  const contract = readFileSync(join(ROOT, "APEX_ENGINEERING.md"), "utf8");
  const agents = readFileSync(join(ROOT, "AGENTS.md"), "utf8");
  const required = ["Mission framing", "Root-cause", "Security", "Testing", "Git", "Definition of done"];
  const missing = required.filter((term) => !contract.toLowerCase().includes(term.toLowerCase()));
  if (missing.length) throw new Error(`APEX_ENGINEERING.md is missing required contract sections: ${missing.join(", ")}`);
  if (!agents.includes("APEX_ENGINEERING.md")) throw new Error("AGENTS.md must require APEX_ENGINEERING.md");
}

function loadRecord(changedFiles, changedPaths) {
  const directory = join(ROOT, RECORD_DIR);
  let entries = [];
  try { entries = readdirSync(directory).filter((name) => name.endsWith(".json")).sort(); } catch { /* no records */ }
  const failures = [];
  for (const name of entries) {
    const recordPath = `${RECORD_DIR}/${name}`;
    if (!isRecordCurrent(recordPath, changedPaths)) continue;
    let record;
    try { record = JSON.parse(readFileSync(join(directory, name), "utf8")); }
    catch (error) { failures.push(`${RECORD_DIR}/${name}: invalid JSON (${error.message})`); continue; }
    const errors = validateRecord(record, changedFiles);
    if (errors.length === 0) return { path: recordPath, record };
    failures.push(...errors.map((error) => `${RECORD_DIR}/${name}: ${error}`));
  }
  throw new Error([
    "APEX ENGINEERING GATE BLOCKED: code/config/workflow changes require a valid engineering record.",
    "Create .apex/records/<task>.json with objective, constraints, sourceOfTruth, scope, acceptanceCriteria, implementation.summary, implementation.files, verification, and risks.",
    ...failures,
  ].join("\n"));
}

export function runGuard({ mode = "staged", base } = {}) {
  validateCanonicalContract();
  let output;
  if (mode === "staged") output = git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]);
  else if (mode === "base" && base) output = git(["diff", "--name-only", "--diff-filter=ACMR", "-z", `${base}...HEAD`]);
  else throw new Error("Usage: node scripts/apex-guard.mjs [--staged | --base <git-ref>]");
  const paths = output ? output.split("\0").filter(Boolean) : [];
  const engineeringFiles = [...new Set(paths.filter(isEngineeringFile))].sort();
  if (!engineeringFiles.length) return { status: "pass", mode, engineeringFiles, message: "No engineering code/config/workflow changes detected; APEX contract integrity verified." };
  const { path, record } = loadRecord(engineeringFiles, paths);
  return { status: "pass", mode, engineeringFiles, record: path, message: `APEX gate passed: ${engineeringFiles.length} engineering file(s) covered by ${path}. Acceptance criteria: ${record.acceptanceCriteria.length}; verification entries: ${record.verification.length}.` };
}

function main(args) {
  try {
    let options;
    if (args.length === 2 && args[0] === "--base") options = { mode: "base", base: args[1] };
    else if (!args.length || (args.length === 1 && args[0] === "--staged")) options = { mode: "staged" };
    else throw new Error("Usage: node scripts/apex-guard.mjs [--staged | --base <git-ref>]");
    const result = runGuard(options);
    console.log(`[APEX] ${result.message}`);
    if (result.record) console.log(`[APEX] Record: ${result.record}`);
    for (const file of result.engineeringFiles) console.log(`[APEX] Scoped: ${file}`);
    return 0;
  } catch (error) {
    console.error(`[APEX] ${error.message}`);
    return 1;
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
