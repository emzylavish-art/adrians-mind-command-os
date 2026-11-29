import assert from "node:assert/strict";
import test from "node:test";
import { operatorTool, readOperatorRecipes, reusableCommand } from "./operator-tools.ts";

test("natural GitHub requests resolve to read actions while writes remain in Build review", () => {
  assert.deepEqual(operatorTool("Access my GitHub."), { kind: "github", text: "Access my GitHub." });
  assert.equal(operatorTool("read github adrian/project main README.md")?.kind, "github");
  assert.equal(operatorTool("/github update adrian/project main README.md " + "a".repeat(40) + "\nchange"), null);
});

test("tool calls require valid bounded JSON and recipes cannot create arbitrary programs", () => {
  assert.deepEqual(operatorTool('call API Calendar {"month":"June"}'), { kind: "http", name: "Calendar", args: { month: "June" } });
  assert.equal(operatorTool("call API Calendar {bogus}")?.kind, "invalid");
  assert.equal(reusableCommand("call API Calendar"), false);
  assert.equal(reusableCommand("search the web for browser accessibility"), true);
  assert.deepEqual(readOperatorRecipes('{"repo list":"access my GitHub","bad":"exec arbitrary.sh"}'), { "repo list": "access my GitHub" });
});
