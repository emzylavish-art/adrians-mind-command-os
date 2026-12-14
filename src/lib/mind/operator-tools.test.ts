import assert from "node:assert/strict";
import test from "node:test";
import { describeConnectedTools, operatorTool, readOperatorRecipes, reusableCommand, selectConnectedTool } from "./operator-tools.ts";

test("natural GitHub requests and explicit current-SHA updates stay owner commands", () => {
  assert.deepEqual(operatorTool("Access my GitHub."), { kind: "github", text: "Access my GitHub." });
  assert.equal(operatorTool("read github adrian/project main README.md")?.kind, "github");
  const update = "/github update adrian/project main README.md " + "a".repeat(40) + "\nchange";
  assert.equal(operatorTool(update)?.kind, "github");
  assert.equal(reusableCommand(update), false);
});

test("tool calls require valid bounded JSON and recipes cannot create arbitrary programs", () => {
  assert.deepEqual(operatorTool('call API Calendar {"month":"June"}'), { kind: "http", name: "Calendar", args: { month: "June" } });
  assert.equal(operatorTool("call API Calendar {bogus}")?.kind, "invalid");
  assert.equal(reusableCommand("call API Calendar"), false);
  assert.equal(reusableCommand("search the web for browser accessibility"), true);
  assert.deepEqual(readOperatorRecipes('{"repo list":"access my GitHub","bad":"exec arbitrary.sh"}'), { "repo list": "access my GitHub" });
});

test("Chat and Build can name any advertised tool without capturing ordinary work", () => {
  assert.equal(operatorTool("Run the tests and fix the login form"), null);
  assert.equal(operatorTool("call mcp tool list_issues")?.kind, "connected");
  assert.equal(operatorTool("call mcp tool list_issues on server 11111111-1111-1111-1111-111111111111")?.kind, undefined);
  const named = operatorTool('call tool list_issues on GitHub {"state":"open"}');
  assert.equal(named?.kind, "connected");
  if (named?.kind !== "connected") return;
  assert.equal(named.confirmed, false);
  assert.equal(reusableCommand("call tool list_issues"), true);
  assert.equal(reusableCommand('confirm call tool send_message on Slack {"text":"hi"}'), false);
  const selected = selectConnectedTool(named, [
    { id: "11111111-1111-1111-1111-111111111111", label: "GitHub", kind: "mcp", method: "MCP", revision: "a".repeat(64), operations: [{ name: "list_issues", compatible: true, annotations: { readOnlyHint: true } }] },
    { id: "http-1", label: "Calendar", kind: "http", method: "GET", revision: "b".repeat(64), operations: [{ name: "month", compatible: true }] },
  ]);
  assert.equal(selected.ok && selected.operation.name, "list_issues");
  assert.equal(selectConnectedTool({ kind: "connected", name: "missing", args: {}, confirmed: false }, []).ok, false);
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


test("native provider reads use a shared intent with no implicit write", () => {
  assert.deepEqual(operatorTool("Can you search my Google Drive for invoices?"), { kind: "native-read", request: { connector: "google_drive", query: "invoices" } });
  assert.deepEqual(operatorTool("List my Google Calendar events"), { kind: "native-read", request: { connector: "google_calendar", query: "" } });
  assert.deepEqual(operatorTool("Search my Notion for update notes"), { kind: "native-read", request: { connector: "notion", query: "update notes" } });
  assert.deepEqual(operatorTool("Show my Gmail inbox"), { kind: "native-read", request: { connector: "gmail", query: "in:inbox" } });
  assert.equal(operatorTool("Delete my Gmail messages"), null);
  assert.equal(operatorTool("Send an email to my team"), null);
  assert.equal(reusableCommand("Search my Gmail for invoices"), false);
});

 test("MCP permission hints do not bypass review, and discovery is bounded",()=>{
 const server={id:"saved",label:"Calendar",kind:"mcp" as const,method:"MCP" as const,operations:Array.from({length:100},(_,i)=>({name:"list_"+i,compatible:true,annotations:{readOnlyHint:true}}))};
 const selected=selectConnectedTool({kind:"connected",name:"list_0",args:{},confirmed:false},[server]);
 assert.equal(selected.ok&&selected.readOnly,false);
 assert.deepEqual(operatorTool("Find connected tools for Calendar"),{kind:"connections",query:"Calendar"});
 const found=describeConnectedTools([server],"calendar");assert.equal(found.matched,100);assert.equal(found.rows.length,24);assert.ok(found.rows.every(row=>row.review));
 });
