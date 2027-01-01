export type GatewayCategory = "code" | "reasoning" | "chat" | "vision";

export interface GatewayAttempt {
  provider: string;
  model: string;
  status: string;
  http: number | null;
  ms: number;
}

export interface GatewayRouteRecord {
  at: string;
  ownerId?: string;
  category: GatewayCategory;
  reasons: string[];
  provider: string | null;
  model: string | null;
  attempts: GatewayAttempt[];
  latencyMs: number;
  ok: boolean;
}

const PROVIDER_TABLE: Record<string, { url: string; keyEnv: string | null }> = {
  gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", keyEnv: "GEMINI_API_KEY" },
  groq: { url: "https://api.groq.com/openai/v1/chat/completions", keyEnv: "GROQ_API_KEY" },
  openrouter: { url: "https://openrouter.ai/api/v1/chat/completions", keyEnv: "OPENROUTER_API_KEY" },
  nvidia: { url: "https://integrate.api.nvidia.com/v1/chat/completions", keyEnv: "NVIDIA_API_KEY" },
  pollinations: { url: "https://text.pollinations.ai/openai", keyEnv: null }
};

const DEFAULT_ORDERS: Record<GatewayCategory, string[]> = {
  code: ["groq:openai/gpt-oss-120b", "gemini:gemini-flash-latest", "openrouter:z-ai/glm-5.3:free", "nvidia:nvidia/nemotron-3-ultra-550b-a55b", "groq:qwen/qwen3.8-27b", "pollinations:openai-fast"],
  reasoning: ["nvidia:nvidia/nemotron-3-ultra-550b-a55b", "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free", "gemini:gemini-flash-latest", "groq:openai/gpt-oss-120b", "openrouter:z-ai/glm-5.3:free", "pollinations:openai-fast"],
  chat: ["gemini:gemini-flash-latest", "groq:openai/gpt-oss-120b", "openrouter:google/gemma-4-31b-it:free", "pollinations:openai-fast", "nvidia:nvidia/nemotron-3-ultra-550b-a55b"],
  vision: ["gemini:gemini-3-flash-preview", "gemini:gemini-flash-latest", "openrouter:google/gemma-4-31b-it:free"]
};

export function classifyGatewayRequest(input: { text: string; hasImages?: boolean; forced?: GatewayCategory | null }): { category: GatewayCategory; reasons: string[] } {
  if (input.forced) return { category: input.forced, reasons: ["forced"] };
  if (input.hasImages) return { category: "vision", reasons: ["images detected"] };

  const text = input.text;
  const scores = { code: 0, reasoning: 0, chat: 0 };
  const reasons: string[] = [];
  let hasSql = false;
  let hasOtherCode = false;

  const codePatterns = [
    /```/i, /\bcode\b/i, /\bcoding\b/i, /\bfunction\b/i, /\bdebug\b/i, /\bfix the\b/i, /\bapi\b/i, 
    /\bjavascript\b/i, /\breact\b/i, /\bcss\b/i, /\bhtml\b/i, /\bbash\b/i, /\balgorithm\b/i, 
    /\bunit test\b/i, /\bsnippet\b/i, /\bdef\b/i, /\bclass\b/i, /\btypescript\b/i, /\bpython\b/i, 
    /\bcompile\b/i, /\bregex\b/i, /\bsql\b/i, /\bimplement\b/i, /script/i, /\.ts\b/i, /\.py\b/i
  ];
  const reasoningPatterns = [
    /\btrade-offs\b/i, /\btradeoffs\b/i, /\bexplain why\b/i, /\bpros and cons\b/i, /\bdecide\b/i, 
    /\breasoning\b/i, /\bprove\b/i, /\bwhy\b/i, /\banalyze\b/i, /\bcompare\b/i, /\bplan\b/i, 
    /step by step/i, /\blogic\b/i, /\bderive\b/i, /\bevaluate\b/i, /\bstrategy\b/i, /[\+\-\*\/=]{2,}/, /\bmath\b/i
  ];
  const chatPatterns = [/\bhello\b/i, /\bthanks\b/i, /\btell me\b/i, /summarize short/i, /\bcasual\b/i, /\bhi\b/i];

  codePatterns.forEach(p => { 
    if (p.test(text)) {
      scores.code++;
      if (/\bsql\b/i.test(p.source)) hasSql = true;
      else hasOtherCode = true;
    }
  });
  reasoningPatterns.forEach(p => { if (p.test(text)) scores.reasoning++; });
  chatPatterns.forEach(p => { if (p.test(text)) scores.chat++; });

  if (scores.reasoning > 0 && hasSql && !hasOtherCode) {
    scores.code = 0;
  }

  if (scores.code > 0) reasons.push(`code score: ${scores.code}`);
  if (scores.reasoning > 0) reasons.push(`reasoning score: ${scores.reasoning}`);
  if (scores.chat > 0) reasons.push(`chat score: ${scores.chat}`);

  if (scores.code >= scores.reasoning && scores.code >= scores.chat && scores.code > 0) return { category: "code", reasons };
  if (scores.reasoning >= scores.chat && scores.reasoning > 0) return { category: "reasoning", reasons };
  return { category: "chat", reasons: reasons.length ? reasons : ["default"] };
}

export function gatewayCandidates(category: GatewayCategory) {
  const order = DEFAULT_ORDERS[category];
  return order.map(c => {
    const idx = c.indexOf(':');
    const p = c.slice(0, idx);
    const m = c.slice(idx + 1);
    return { provider: p, model: m, keyEnv: PROVIDER_TABLE[p].keyEnv, url: PROVIDER_TABLE[p].url };
  });
}
