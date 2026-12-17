import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { modelSupportsTask, rankCatalogModels } from "./provider-catalog.ts";

describe("rankCatalogModels", () => {
  it("puts zero-price text models first and keeps the rest", () => {
    const ranked = rankCatalogModels([
      { id: "paid/one", pricing: { prompt: "0.000001", completion: "0.000002" }, architecture: { output_modalities: ["text"] } },
      { id: "free/text", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["text"] } },
      { id: "free/image", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["image"] } },
      "manual/kept",
    ]);
    assert.deepEqual(ranked, ["free/text", "paid/one", "free/image", "manual/kept"]);
  });

  it("does not stop at 120 models", () => {
    const found = Array.from({ length: 130 }, (_, index) => `vendor/model-${index}`);
    const ranked = rankCatalogModels(found);
    assert.equal(ranked.length, 130);
    assert.equal(ranked[129], "vendor/model-129");
  });

  it("keeps an OpenRouter alias that starts with a tilde", () => {
    const ranked = rankCatalogModels(["paid/one", "~openai/gpt-astra-latest"]);
    assert.deepEqual(ranked, ["paid/one", "~openai/gpt-astra-latest"]);
  });
});

it("C2 AA109: unknown and malformed prices never become zero-cost models", async () => {
  const { isFreeTextModel } = await import("./provider-catalog.ts");
  for (const value of [null, undefined, "", " ", false, true, {}, [], "0x0", "NaN", -1, Infinity]) {
    assert.equal(isFreeTextModel({ id: "x", pricing: { prompt: value, completion: value }, architecture: { output_modalities: ["text"] } }), false, String(value));
  }
  for (const value of [0, "0", "0.0", "0e0"]) assert.equal(isFreeTextModel({ pricing: { prompt: value, completion: value }, architecture: { output_modalities: ["text"] } }), true);
});

it("C2 AA110–113: profiles retain metadata and explicit routing rejects incompatible known capabilities", async () => {
  const { normalizeCatalogModels, modelCompatibility, discoveredCapabilities } = await import("./provider-catalog.ts");
  const [profile] = normalizeCatalogModels([{ id: "vendor/text", context_length: 8192, pricing: { prompt: "0", completion: "0" }, architecture: { input_modalities: ["text"], output_modalities: ["text"] }, supported_parameters: ["tools"] }]);
  assert.equal(profile.contextTokens, 8192);
  assert.equal(profile.supportsTools, true);
  assert.equal(profile.supportsStructuredOutput, false);
  assert.equal(modelCompatibility(profile, { structuredOutput: true }).compatible, false);
  assert.deepEqual(normalizeCatalogModels(JSON.parse(JSON.stringify([profile]))), [profile]);
  assert.equal(modelCompatibility(profile, { input: ["image"] }).compatible, false);
  assert.equal(modelCompatibility(profile, { estimatedInputTokens: 9000 }).compatible, false);
  assert.equal(modelCompatibility(undefined, { freeOnly: true }).compatible, false);
  assert.equal(modelCompatibility(undefined, { input: ["image"] }).compatible, false);
  assert.equal(modelCompatibility(undefined, { tools: true }).compatible, false);
  assert.equal(modelCompatibility(undefined, { structuredOutput: true }).compatible, false);
  assert.equal(modelCompatibility(undefined, { input: ["text"] }).compatible, true);
  assert.equal(modelCompatibility({ ...profile, inputModalities: [] }, { input: ["audio"] }).compatible, false);
  assert.equal(modelCompatibility(profile, { freeOnly: true, tools: true }).compatible, true);
  const found = discoveredCapabilities({ models: [{ id: "12345678-1234-4234-8234-123456789abc", label: "API", models: [profile.id], modelProfiles: [{ ...profile, lastExecution: { outcome: "rate_limited", at: "2026-11-25T00:00:00Z", requestedModel: profile.id } }], hasKey: true, status: "configured" }], mcp: [{ id: "tools", label: "Tools", state: "connected", tools: [{ name: "read_file", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }] }] });
  assert.equal(found[0].readiness, "last_call_failed");
  assert.match(found[0].reason, /rate limited/);
  assert.equal(found[0].model?.contextTokens, 8192);
  assert.equal(found[1].tool?.readOnly, true);
});


it("specialized Gemini models remain discoverable but are not admitted to text chat", async () => {
  const { modelPurpose, textModelBlockReason, discoveredCapabilities } = await import("./provider-catalog.ts");
  const host = "generativelanguage.googleapis.com";
  for (const [id, purpose] of [["models/gemini-2.5-flash-image", "image"], ["models/gemini-2.5-flash-preview-tts", "audio"], ["models/gemini-2.5-flash-native-audio-preview", "audio"], ["models/lyria-3-pro-preview", "audio"], ["models/gemini-embedding-001", "embedding"], ["models/veo-3.1-generate-preview", "video"]] as const) {
    assert.equal(modelPurpose(host, id), purpose);
    assert.match(textModelBlockReason(host, id)!, /Choose a conversation model explicitly/);
  }
  assert.equal(textModelBlockReason(host, "models/gemini-2.5-flash"), null);
  assert.equal(textModelBlockReason("custom.example", "my-image-processor"), null);
  const discovered = discoveredCapabilities({ models: [{ id: "12345678-1234-4234-8234-123456789abc", label: "Gemini", host, models: ["models/gemini-2.5-flash-image", "models/gemini-2.5-flash"], hasKey: true, status: "catalogued" }], mcp: [] });
  assert.equal(discovered.length, 2);
  assert.equal(discovered[0].usable, false);
  assert.equal(discovered[1].usable, true);
});

it("task recommendations require verified free text prices and tool support for coding",()=>{
 const freeTools={id:"nvidia/nemotron-3.5-lightning:free",inputModalities:["text"],outputModalities:["text"],promptPrice:0,completionPrice:0,contextTokens:1_000_000,supportsTools:true};
 const freeNoTools={...freeTools,id:"free/text-no-tools",supportsTools:false};
 const paidTools={...freeTools,id:"paid/text-tools",promptPrice:0.1,completionPrice:0.2};
 assert.equal(modelSupportsTask("openrouter.ai",freeTools.id,freeTools,"chat",true),true);
 assert.equal(modelSupportsTask("openrouter.ai",freeTools.id,freeTools,"coding",true),true);
 assert.equal(modelSupportsTask("openrouter.ai",freeNoTools.id,freeNoTools,"coding"),false);
 assert.equal(modelSupportsTask("openrouter.ai",paidTools.id,paidTools,"chat",true),false);
 assert.equal(modelSupportsTask("openrouter.ai","unknown/model",undefined,"chat",true),false);
 assert.equal(modelSupportsTask("openrouter.ai","free/image",{...freeTools,id:"free/image",outputModalities:["image"]},"chat",true),false);
});
