import { describe, expect, it } from "vitest";
import { getVoiceModelCandidate, VOICE_MODEL_CANDIDATES } from "./model-catalog";

describe("open-source voice model research catalogue", () => {
  it("keeps every entry read-only until integration and target-hardware evaluation are complete", () => {
    expect(VOICE_MODEL_CANDIDATES.length).toBe(6);
    expect(VOICE_MODEL_CANDIDATES.every((candidate) => candidate.selectable === false)).toBe(true);
    expect(VOICE_MODEL_CANDIDATES.every((candidate) => candidate.benchmarkStatus === "not-benchmarked")).toBe(true);
    expect(VOICE_MODEL_CANDIDATES.every((candidate) => candidate.sourceUrl.startsWith("https://"))).toBe(true);
  });

  it("keeps the existing Chatterbox default provisional rather than treating it as a benchmark winner", () => {
    expect(getVoiceModelCandidate("chatterbox")?.disposition).toBe("configured-default-provisional");
    expect(getVoiceModelCandidate("chatterbox")?.statusLabel).toContain("provisional");
  });

  it("records CosyVoice3 as an existing secondary adapter without claiming measured performance", () => {
    const model = getVoiceModelCandidate("fun-cosyvoice3");
    expect(model?.disposition).toBe("configured-secondary-unbenchmarked");
    expect(model?.benchmarkStatus).toBe("not-benchmarked");
  });

  it("keeps Kokoro explicitly optional and never promotes it to the primary model", () => {
    expect(getVoiceModelCandidate("kokoro-82m")?.disposition).toBe("optional-fallback-not-integrated");
    expect(getVoiceModelCandidate("kokoro-82m")?.statusLabel).toContain("not primary");
  });

  it("does not conflate Qwen3-TTS with the separate Ollama text orchestrator", () => {
    expect(getVoiceModelCandidate("qwen3-tts-0.6b")?.integration).toContain("distinct from the Qwen text model");
  });
});
