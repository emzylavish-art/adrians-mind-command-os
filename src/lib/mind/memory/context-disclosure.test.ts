import assert from "node:assert/strict";
import { it } from "node:test";
import { contextDisclosure } from "./context-policy.ts";

it("discloses every project and research permission and temporary overrides", () => {
  const chat = { memory: "on" as const, temporary: false, contextPolicy: { projectConversations: true, research: true, projectDocuments: false } };
  assert.match(contextDisclosure(chat), /Project conversations: on/);
  assert.match(contextDisclosure(chat), /Research: on/);
  assert.match(contextDisclosure(chat), /Project documents: off/);
  assert.match(contextDisclosure({ ...chat, temporary: true }), /Project conversations: off/);
  assert.match(contextDisclosure({ ...chat, temporary: true }), /Research: off/);
});
