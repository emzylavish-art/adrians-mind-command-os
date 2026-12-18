#!/usr/bin/env node
import { readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CODE_EXTENSIONS = new Set([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".py", ".sh", ".ps1", ".go", ".rs", ".java", ".cs", ".kt", ".swift", ".rb", ".php", ".vue", ".svelte", ".css", ".scss", ".html", ".sql", ".yml", ".yaml", ".json", ".toml", ".ini", ".cfg", ".xml", ".properties", ".gradle", ".tf", ".hcl", ".graphql", ".proto", ".mdc"]);
const CODE_FILES = new Set(["Dockerfile", "Makefile", "package.json", "package-lock.json", "pyproject.toml", "requirements.txt", "Pipfile", "Gemfile", "Cargo.toml", "go.mod", "go.sum", ".gitignore", ".dockerignore", ".windsurfrules"]);
const ROOT_INSTRUCTIONS = new Set(["AGENTS.md", "APEX_ENGINEERING.md", "APEX_AUTONOMOUS_EXECUTION_V3.md", "CLAUDE.md", "GEMINI.md", "CODEX.md", "CONTRIBUTING.md"]);
const RECORD_DIR = ".apex/records";

export function isEngineeringFile(path) {
  const normalized = path.replaceAll("\\", "/");
  if (normalized.startsWith(RECORD_DIR + "/")) return false;
  const name = normalized.split("/").at(-1);
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
  return CODE_EXTENSIONS.has(ext) || CODE_FILES.has(name) || ROOT_INSTRUCTIONS.has(name) ||
    normalized.startsWith(".github/") || normalized.startsWith(".cursor/") ||
    normalized.startsWith(".agents/") || normalized.startsWith(".claude/") ||
    normalized.startsWith(".gemini/") || normalized.startsWith(".windsurf/") ||
    normalized.startsWith(".clinerules/") ||
    normalized.startsWith(".githooks/") || normalized.startsWith(".devcontainer/") ||
    normalized.startsWith("migrations/") || normalized.startsWith("team/agents/") || normalized === "docs/AI_TEAM_OPERATOR_GUIDE.md";
}

export function isRecordCurrent(recordPath, changedPaths) {
  return changedPaths.includes(recordPath);
}

export function validateRecord(record, changedFiles) {
  const errors = [];
  if (record?.schemaVersion !== 1) errors.push("record.schemaVersion must equal 1");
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
    const declared = new Set(record.implementation.files.map((v) => v.replaceAll(String.fromCharCode(92), "/")));
    for (const file of changedFiles) if (!declared.has(file)) errors.push(`changed engineering file is not declared in record: ${file}`);
    for (const file of declared) if (!changedFiles.includes(file)) errors.push(`record declares a file outside this change set: ${file}`);
  }
  if (typeof record?.risks !== "string" || !record.risks.trim()) errors.push("record.risks must describe remaining risks or explicitly say none identified");
  return errors;
}

export function validateRecordSet(entries, changedFiles) {
  const errors = [];
  const covered = new Set();
  if (!Array.isArray(entries) || entries.length === 0) {
    return ["no current APEX task records are included in this change set"];
  }
  for (const entry of entries) {
    const recordPath = typeof entry?.path === "string" ? entry.path : "<unknown record>";
    const record = entry?.record;
    const declared = Array.isArray(record?.implementation?.files)
      ? new Set(record.implementation.files.filter((file) => typeof file === "string").map((file) => file.replaceAll("\\\\", "/")))
      : new Set();
    const scopedFiles = changedFiles.filter((file) => declared.has(file));
    const recordErrors = validateRecord(record, scopedFiles);
    if (recordErrors.length) {
      errors.push(...recordErrors.map((error) => `${recordPath}: ${error}`));
      continue;
    }
    for (const file of scopedFiles) covered.add(file);
  }
  for (const file of changedFiles) {
    if (!covered.has(file)) errors.push(`no valid task record declares changed engineering file: ${file}`);
  }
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
  const required = ["## 3. Mission framing", "## 6. Error, edge-case and root-cause protocol", "## 7. Security", "## 8. Testing", "## 9. Git", "## 12. Definition of done"];
  const missing = required.filter((term) => !contract.toLowerCase().includes(term.toLowerCase()));
  if (missing.length) throw new Error(`APEX_ENGINEERING.md is missing required contract sections: ${missing.join(", ")}`);
  if (!agents.includes("APEX_ENGINEERING.md") || !agents.includes("Mandatory APEX engineering gate")) throw new Error("AGENTS.md must explicitly require the canonical APEX contract and executable gate");
}

function loadRecords(changedFiles, changedPaths) {
  const directory = join(ROOT, RECORD_DIR);
  let entries = [];
  try { entries = readdirSync(directory).filter((name) => name.endsWith(".json")).sort(); } catch { /* no records */ }
  const records = [];
  const failures = [];
  for (const name of entries) {
    const recordPath = `${RECORD_DIR}/${name}`;
    if (!isRecordCurrent(recordPath, changedPaths)) continue;
    let record;
    try { record = JSON.parse(readFileSync(join(directory, name), "utf8")); }
    catch (error) { failures.push(`${recordPath}: invalid JSON (${error.message})`); continue; }
    records.push({ path: recordPath, record });
  }
  failures.push(...validateRecordSet(records, changedFiles));
  if (failures.length) {
    throw new Error([
      "APEX ENGINEERING GATE BLOCKED: current task records must collectively cover every changed engineering file in this change set.",
      "Create .apex/records/<task>.json with schemaVersion 1, objective, constraints, sourceOfTruth, scope, acceptanceCriteria, implementation.summary, exact implementation.files, verification, and risks.",
      ...failures,
    ].join("\n"));
  }
  return records;
}

export function runGuard({ mode = "staged", base } = {}) {
  validateCanonicalContract();
  let output;
  if (mode === "staged") output = git(["diff", "--cached", "--name-only", "--no-renames", "-z"]);
  else if (mode === "base" && base) output = git(["diff", "--name-only", "--no-renames", "-z", `${base}...HEAD`]);
  else throw new Error("Usage: node scripts/apex-guard.mjs [--staged | --base <git-ref>]");
  const paths = output ? output.split("\0").filter(Boolean) : [];
  const engineeringFiles = [...new Set(paths.filter(isEngineeringFile))].sort();
  if (!engineeringFiles.length) return { status: "pass", mode, engineeringFiles, message: "No engineering code/config/instruction/workflow changes detected; APEX contract integrity verified." };
  const recordPaths = mode === "base"
    ? git(["diff-tree", "--no-commit-id", "--name-only", "--no-renames", "-r", "-z", "HEAD"]).split(String.fromCharCode(0)).filter(Boolean)
    : paths;
  const records = loadRecords(engineeringFiles, recordPaths);
  const acceptanceCriteria = records.reduce((total, entry) => total + entry.record.acceptanceCriteria.length, 0);
  const verificationEntries = records.reduce((total, entry) => total + entry.record.verification.length, 0);
  return {
    status: "pass",
    mode,
    engineeringFiles,
    records: records.map((entry) => entry.path),
    message: `APEX gate passed: ${engineeringFiles.length} engineering file(s) collectively covered by ${records.length} current task record(s). Acceptance criteria: ${acceptanceCriteria}; verification entries: ${verificationEntries}.`,
  };
}

function main(args) {
  try {
    let options;
    if (args.length === 2 && args[0] === "--base") options = { mode: "base", base: args[1] };
    else if (!args.length || (args.length === 1 && args[0] === "--staged")) options = { mode: "staged" };
    else throw new Error("Usage: node scripts/apex-guard.mjs [--staged | --base <git-ref>]");
    const result = runGuard(options);
    console.log(`[APEX] ${result.message}`);
    for (const record of result.records ?? []) console.log(`[APEX] Record: ${record}`);
    for (const file of result.engineeringFiles) console.log(`[APEX] Scoped: ${file}`);
    return 0;
  } catch (error) {
    console.error(`[APEX] ${error.message}`);
    return 1;
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
