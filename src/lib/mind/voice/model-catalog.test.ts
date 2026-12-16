import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getVoiceModelCandidate, VOICE_MODEL_CANDIDATES } from "./model-catalog.ts";

describe("open-source voice model research catalogue", () => {
  it("keeps every entry read-only until integration and target-hardware evaluation are complete", () => {
    assert.equal(VOICE_MODEL_CANDIDATES.length, 6);
    assert.equal(VOICE_MODEL_CANDIDATES.every((candidate) => candidate.selectable === false), true);
    assert.equal(VOICE_MODEL_CANDIDATES.every((candidate) => candidate.benchmarkStatus === "not-benchmarked"), true);
    assert.equal(VOICE_MODEL_CANDIDATES.every((candidate) => candidate.sourceUrl.startsWith("https://")), true);
  });

  it("keeps the existing Chatterbox default provisional rather than treating it as a benchmark winner", () => {
    assert.equal(getVoiceModelCandidate("chatterbox")?.disposition, "configured-default-provisional");
    assert.match(getVoiceModelCandidate("chatterbox")?.statusLabel ?? "", /provisional/);
  });

  it("records CosyVoice3 as an existing secondary adapter without claiming measured performance", () => {
    const model = getVoiceModelCandidate("fun-cosyvoice3");
    assert.equal(model?.disposition, "configured-secondary-unbenchmarked");
    assert.equal(model?.benchmarkStatus, "not-benchmarked");
  });

  it("keeps Kokoro explicitly optional and never promotes it to the primary model", () => {
    assert.equal(getVoiceModelCandidate("kokoro-82m")?.disposition, "optional-fallback-not-integrated");
    assert.match(getVoiceModelCandidate("kokoro-82m")?.statusLabel ?? "", /not primary/);
  });

  it("does not conflate Qwen3-TTS with the separate Ollama text orchestrator", () => {
    assert.match(getVoiceModelCandidate("qwen3-tts-0.6b")?.integration ?? "", /distinct from the Qwen text model/);
  });
});
