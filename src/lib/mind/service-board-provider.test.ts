import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { modelProviderDirectory, type OwnerModelProvider } from "./service-board-provider.ts";

const openRouter: OwnerModelProvider = {
  id: "owner-openrouter",
  label: "OpenRouter",
  host: "openrouter.ai",
  defaultModel: "nvidia/nemotron-3.5-lightning:free",
  hasKey: true,
  status: "saved",
};

describe("owner-scoped model provider directory", () => {
  it("shows a saved OpenRouter provider and suppresses the stale connect placeholder", () => {
    const result = modelProviderDirectory([openRouter], "");
    assert.deepEqual(result.providers, [openRouter]);
    assert.equal(result.showOpenRouterCard, false);
  });

  it("keeps OpenRouter discoverable when no owner provider record exists", () => {
    assert.equal(modelProviderDirectory([], "").showOpenRouterCard, true);
    assert.equal(modelProviderDirectory([], "openrouter").showOpenRouterCard, true);
  });

  it("does not treat a different provider as an OpenRouter connection", () => {
    const other: OwnerModelProvider = { ...openRouter, id: "owner-groq", label: "Groq", host: "api.groq.com" };
    assert.equal(modelProviderDirectory([other], "").showOpenRouterCard, true);
  });

  it("searches saved provider records by model as well as provider name", () => {
    const result = modelProviderDirectory([openRouter], "nemotron");
    assert.deepEqual(result.providers, [openRouter]);
    assert.equal(result.showOpenRouterCard, false);
  });
});

it("does not render a stale server-key OpenRouter placeholder in the Connections catalog", () => {
  const source = readFileSync(new URL("../../components/mind/service-board.tsx", import.meta.url), "utf8");
  assert.match(source, /modelProviderDirectory\(providers, catalogQuery\)/);
  assert.doesNotMatch(source, /No OpenRouter key is on this server/);
  assert.doesNotMatch(source, /name: "OpenRouter", state: "Not connected"/);
});
