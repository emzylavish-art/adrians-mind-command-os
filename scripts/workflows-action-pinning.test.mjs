import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const workflowDir = new URL("../.github/workflows/", import.meta.url);
const workflows = readdirSync(workflowDir).filter((name) => /\.ya?ml$/i.test(name));

test("all external GitHub Actions are pinned to immutable full commit SHAs", () => {
  const violations = [];
  for (const name of workflows) {
    const content = readFileSync(new URL(name, workflowDir), "utf8");
    for (const [index, line] of content.split("\n").entries()) {
      const match = line.match(/\buses:\s*([^\s#]+)/);
      if (!match || match[1].startsWith("./")) continue;
      const ref = match[1].split("@").at(-1) ?? "";
      if (!/^[a-f0-9]{40}$/.test(ref)) violations.push(`${name}:${index + 1}: ${match[1]}`);
    }
  }
  assert.deepEqual(violations, [], `Mutable or non-SHA action refs found:\n${violations.join("\n")}`);
});
