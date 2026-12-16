import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const required = [
  ".agents/skills/apex-engineering/SKILL.md",
  ".claude/skills/apex-engineering/SKILL.md",
  ".gemini/skills/apex-engineering/SKILL.md",
  ".github/instructions/apex-engineering.instructions.md",
  ".cursor/rules/apex-engineering.mdc",
  ".windsurf/rules/apex-engineering.md",
  ".clinerules/01-apex-engineering.md",
  ".windsurfrules",
  "AGENTS.md",
  "APEX_ENGINEERING.md",
  "APEX_AUTONOMOUS_EXECUTION_V3.md"
];
const missing = required.filter((file) => !fs.existsSync(path.join(root, file)));
if (missing.length) {
  console.error("[APEX SKILL] Missing host discovery entry points:", missing.join(", "));
  process.exit(1);
}
const skill = fs.readFileSync(path.join(root, ".agents/skills/apex-engineering/SKILL.md"), "utf8");
const requiredSections = [
  "Mandatory activation",
  "Required execution loop",
  "Monitor",
  "Recover",
  "GitHub and website-tool behavior",
  "Cross-model interoperability",
  "Definition of done"
];
const absent = requiredSections.filter((section) => !skill.includes(section));
const v3 = fs.readFileSync(path.join(root, "APEX_AUTONOMOUS_EXECUTION_V3.md"), "utf8");
if (!v3.includes("Mandatory loop-recovery procedure") || !v3.includes("Completion gate")) {
  console.error("[APEX SKILL] V3 protocol is missing mandatory recovery or completion sections.");
  process.exit(1);
}
if (absent.length) {
  console.error("[APEX SKILL] Portable skill is missing required sections:", absent.join(", "));
  process.exit(1);
}
for (const file of required.slice(0, 8)) {
  const body = fs.readFileSync(path.join(root, file), "utf8");
  if (!/apex-engineering/i.test(body) || !/APEX_ENGINEERING\.md|portable skill/i.test(body)) {
    console.error(`[APEX SKILL] ${file} does not point to the canonical contract.`);
    process.exit(1);
  }
}
console.log(`[APEX SKILL] Verified ${required.length} required repository and host discovery entry points, including V3 execution protocol.`);
