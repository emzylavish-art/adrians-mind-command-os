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

test("shared surfaces recognize explicit browsing and common live public questions", () => {
  assert.deepEqual(operatorTool("Can you browse the web for Lagos rainfall?"), { kind: "web", query: "Lagos rainfall?" });
  for (const query of ["What's the weather like in Lagos today?", "What are the latest headlines about spaceflight?"]) {
    assert.deepEqual(operatorTool(query), { kind: "web", query });
  }
  for (const query of ["What is the latest news about my workspace?", "Explain how to search online", "What's the weather in Lagos? Don't browse."]) {
    assert.equal(operatorTool(query), null);
  }
});
