export type VoiceModelDisposition =
  | "configured-default-provisional"
  | "configured-secondary-unbenchmarked"
  | "candidate-not-integrated"
  | "optional-fallback-not-integrated";

export type VoiceModelCandidate = {
  id: string;
  name: string;
  disposition: VoiceModelDisposition;
  statusLabel: string;
  modelSize: string;
  languages: string;
  streaming: string;
  runtime: string;
  license: string;
  integration: string;
  upstreamClaims: readonly string[];
  sourceUrl: string;
  benchmarkStatus: "not-benchmarked";
  selectable: false;
};

export const VOICE_MODEL_CANDIDATES: readonly VoiceModelCandidate[] = [
  {
    id: "chatterbox",
    name: "Chatterbox",
    disposition: "configured-default-provisional",
    statusLabel: "Current local-server default · provisional",
    modelSize: "Not recorded in the current server manifest",
    languages: "Not independently verified in this project",
    streaming: "Not independently benchmarked",
    runtime: "Existing local-server adapter; target-device resource profile not measured",
    license: "MIT is stated by the current server documentation; verify weights and dependency closure",
    integration: "Configured backend; kept for compatibility, not declared the comparative winner",
    upstreamClaims: ["Current server default only; no Adrian's Mind quality or latency benchmark is recorded."],
    sourceUrl: "https://github.com/resemble-ai/chatterbox",
    benchmarkStatus: "not-benchmarked",
    selectable: false
  },
  {
    id: "fun-cosyvoice3",
    name: "Fun-CosyVoice3 0.5B-2512",
    disposition: "configured-secondary-unbenchmarked",
    statusLabel: "Existing secondary adapter · unbenchmarked",
    modelSize: "0.5B parameters",
    languages: "9 languages (upstream model-card claim)",
    streaming: "Streaming supported; upstream reports latency as low as 150 ms",
    runtime: "Server/GPU-oriented candidate; local memory and throughput must be measured",
    license: "Apache-2.0 model-card metadata; verify all runtime and asset dependencies",
    integration: "Existing secondary local-server adapter; no target-device benchmark recorded",
    upstreamClaims: ["0.5B model, 9-language support and low-latency streaming are upstream claims, not local test results."],
    sourceUrl: "https://huggingface.co/FunAudioLLM/Fun-CosyVoice3-0.5B-2512",
    benchmarkStatus: "not-benchmarked",
    selectable: false
  },
  {
    id: "voxcpm2",
    name: "VoxCPM2",
    disposition: "candidate-not-integrated",
    statusLabel: "Research candidate · not integrated",
    modelSize: "2B parameters",
    languages: "30 languages (upstream model-card claim)",
    streaming: "Streaming generation documented upstream",
    runtime: "GPU-first evaluation candidate; upstream benchmark uses an RTX 4090",
    license: "Apache-2.0 model-card metadata; verify code, weights and bundled components",
    integration: "No Adrian's Mind runtime adapter",
    upstreamClaims: ["Upstream reports 48 kHz output and an RTX 4090 real-time-factor result; neither is measured on project hardware."],
    sourceUrl: "https://huggingface.co/openbmb/VoxCPM2",
    benchmarkStatus: "not-benchmarked",
    selectable: false
  },
  {
    id: "qwen3-tts-0.6b",
    name: "Qwen3-TTS 0.6B Base",
    disposition: "candidate-not-integrated",
    statusLabel: "Research candidate · not integrated",
    modelSize: "0.6B parameters",
    languages: "10 languages (upstream model-card claim)",
    streaming: "Streaming and short-reference voice cloning documented upstream",
    runtime: "GPU-oriented quickstart; CPU performance is not established here",
    license: "Apache-2.0 model-card metadata; verify code, weights and voice-data rights",
    integration: "No Adrian's Mind TTS runtime adapter; distinct from the Qwen text model used by the Ollama orchestrator",
    upstreamClaims: ["The model card describes 3-second voice cloning and streaming; these are upstream claims, not project benchmarks."],
    sourceUrl: "https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-Base",
    benchmarkStatus: "not-benchmarked",
    selectable: false
  },
  {
    id: "pocket-tts",
    name: "Pocket TTS",
    disposition: "candidate-not-integrated",
    statusLabel: "CPU-first research candidate · not integrated",
    modelSize: "Not stated in this project evaluation",
    languages: "Must be verified against the exact checkpoint and target voice requirements",
    streaming: "Streaming behavior must be measured in the intended integration",
    runtime: "Upstream project targets efficient CPU inference and does not require a GPU",
    license: "MIT repository license; verify the exact model artifact and dependencies",
    integration: "No Adrian's Mind runtime adapter",
    upstreamClaims: ["CPU-first operation is an upstream project claim; latency and memory on target devices remain unmeasured."],
    sourceUrl: "https://github.com/kyutai-labs/pocket-tts",
    benchmarkStatus: "not-benchmarked",
    selectable: false
  },
  {
    id: "kokoro-82m",
    name: "Kokoro-82M",
    disposition: "optional-fallback-not-integrated",
    statusLabel: "Optional fallback candidate · not primary",
    modelSize: "82M parameters",
    languages: "English model card; broader language coverage is not assumed",
    streaming: "Streaming and end-to-end latency must be measured in the intended integration",
    runtime: "Small-model fallback candidate; actual CPU/GPU footprint is unmeasured",
    license: "Apache-2.0 model-card metadata; verify voice assets and dependencies",
    integration: "No Adrian's Mind runtime adapter; explicitly not selected as primary",
    upstreamClaims: ["The 82M size and English scope come from the upstream model card; no project benchmark exists."],
    sourceUrl: "https://huggingface.co/hexgrad/Kokoro-82M",
    benchmarkStatus: "not-benchmarked",
    selectable: false
  }
] as const;

export function getVoiceModelCandidate(id: string): VoiceModelCandidate | undefined {
  return VOICE_MODEL_CANDIDATES.find((candidate) => candidate.id === id);
}
