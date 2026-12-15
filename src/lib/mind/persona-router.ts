import personaConfig from "../../../config/initiative-execution.json" with { type: "json" };
import { estimateTextTokens } from "./conversation-context.ts";
import { BUNDLED_SKILLS } from "./skill-catalog.generated.ts";

export type PersonaRouteLabel = "execution" | "initiative" | "hybrid" | "silent";
export type PersonaRiskFlag = "security" | "compliance" | "payment" | "trading";
export type PersonaModuleId =
  | "base-persona"
  | "initiative"
  | "careful-coding"
  | "initiative-execution";

export interface PersonaRouteDecision {
  label: PersonaRouteLabel;
  confidence: number;
  modules: PersonaModuleId[];
  reason: string;
  flags: PersonaRiskFlag[];
  manualOverride: boolean;
  /** True when 0.5 <= confidence < 0.8 (load modules, record note). */
  uncertain: boolean;
  /** True when confidence < 0.5 caused downgrade to silent for manual review. */
  needsReview: boolean;
  /** True when the classifier errored/timed out and failed closed to base-persona only. */
  degraded: boolean;
  priorLabels: PersonaRouteLabel[];
  /** Message body with any leading manual override prefix stripped. */
  effectiveMessage: string;
}

export interface PersonaRouteReceipt {
  configVersion: string;
  label: PersonaRouteLabel;
  confidence: number;
  modules: PersonaModuleId[];
  flags: PersonaRiskFlag[];
  reason: string;
  manualOverride: boolean;
  uncertain: boolean;
  needsReview: boolean;
  degraded: boolean;
  memoryTokensIncluded: number;
  memoryTruncated: boolean;
  priorLabels: PersonaRouteLabel[];
}

export interface PersonaClassificationLogRecord {
  messageHash: string;
  label: PersonaRouteLabel;
  confidence: number;
  modules: PersonaModuleId[];
  flags: PersonaRiskFlag[];
  manualOverride: boolean;
  uncertain: boolean;
  needsReview: boolean;
  degraded: boolean;
  priorLabels: PersonaRouteLabel[];
  timestamp: string;
}

export type PersonaClassifierFn = (
  input: {
    message: string;
    priorLabels: PersonaRouteLabel[];
    systemPrompt: string;
  },
  signal: AbortSignal,
) => Promise<string | Record<string, unknown>>;

export interface ClassifyPersonaOptions {
  priorLabels?: readonly PersonaRouteLabel[];
  llmClassify?: PersonaClassifierFn;
  timeoutMs?: number;
}

export interface BuildRoutedPersonaOptions {
  /** Optional open-thread memory text injected under the 2000-token cap. */
  openThreadsMemory?: string;
  /** Optional override for reading module markdown (defaults to BUNDLED_SKILLS). */
  resolveModuleBody?: (id: PersonaModuleId) => string | null;
  /** Cap in estimated tokens for injected open-thread memory (default from config: 2000). */
  memoryTokenCap?: number;
}

const VALID_LABELS = new Set<PersonaRouteLabel>([
  "execution",
  "initiative",
  "hybrid",
  "silent",
]);

const VALID_FLAGS = new Set<PersonaRiskFlag>([
  "security",
  "compliance",
  "payment",
  "trading",
]);

const VALID_MODULES = new Set<PersonaModuleId>([
  "base-persona",
  "initiative",
  "careful-coding",
  "initiative-execution",
]);

export const INITIATIVE_EXECUTION_CONFIG = personaConfig;

/**
 * Compact classifier prompt sent to the routing model before dispatch.
 * Outputs strict JSON only; never answers the user's message.
 */
export const ROUTER_CLASSIFIER_SYSTEM_PROMPT = `You are the gatekeeper of Adrian's Mind OS. You receive every inbound message (and up to the last 2 prior_labels) BEFORE it reaches any model. Never answer the user. Output exactly one JSON object and nothing else:
{"label":"execution"|"initiative"|"hybrid"|"silent","confidence":0.0-1.0,"modules":["base-persona",...],"reason":"one sentence","flags":["security"|"compliance"|"payment"|"trading"]}

Rules:
- execution: build, fix, refactor, deploy, test, wire up, file paths, code snippets, stack traces, error messages.
- initiative: open-ended ideas, architecture, strategy, "what if", "should I", "how would", design, planning, meta-evaluation of models/prompts.
- hybrid: BOTH a directional/idea element AND a build/execution element in the same message.
- silent: factual lookup, formatting only, greeting, status check, or bare "listen"/"listen, listen" (confidence 0.9).
- Uncertainty: between execution and initiative choose hybrid; between hybrid and silent choose the task-bearing label.
- Code/error paste with no question: execution (0.85). Non-English/code-switching: classify normally.
- Use prior_labels as rolling context so short follow-up fragments continue the active thread.
- Independent flags (never alter modules): security (auth/tokens/keys/passwords/encryption/CORS/RLS/exploit), compliance (KYC/terms/legal/regulatory/privacy/GDPR), payment (Stripe/crypto/deposits/withdrawals/billing/naira/dollar conversion), trading (Alpaca/Coinbase/orders/positions/market data/watchlists).`;

const FLAG_PATTERNS: Record<PersonaRiskFlag, RegExp[]> = {
  security: buildWordPatterns(personaConfig.flag_patterns.security),
  compliance: buildWordPatterns(personaConfig.flag_patterns.compliance),
  payment: buildWordPatterns(personaConfig.flag_patterns.payment),
  trading: buildWordPatterns(personaConfig.flag_patterns.trading),
};

const MANUAL_OVERRIDE_ENTRIES = Object.entries(
  personaConfig.manual_overrides,
) as [string, PersonaRouteLabel][];

const EXECUTION_SIGNALS =
  /\b(fix|build|add|remove|delete|deploy|wire\s+up|connect|refactor|rename|migrate|patch|debug|implement|update|test|push|commit|run|install|make\s+it\s+work)\b/i;
const INITIATIVE_SIGNALS =
  /\b(what\s+if|should\s+i|how\s+would|think\s+through|map\s+out|figure\s+out|i\s+want\s+to|brainstorm|architect(?:ure)?|design|plan|strategy|roadmap|compare\s+models?|evaluate\s+prompts?|evaluate\s+yourself|meta)\b/i;
const DESIGN_DECISION_SIGNAL =
  /\b(decide\s+whether|trade-?off|or\s+should\s+we|which\s+approach|architecture)\b/i;
const SILENT_GREETING_OR_STATUS =
  /^(?:hi|hello|hey|yo|sup|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you|ok|okay|cool|got\s+it|status|ping|health|what\s+time\s+is\s+it)[!.?\s]*$/i;
const BARE_LISTEN = /^listen(?:\s*,?\s*listen)?[!.?\s]*$/i;
const CODE_OR_ERROR_PASTE =
  /(```|TypeError:|ReferenceError:|SyntaxError:|Error:|Traceback \(most recent call last\):|\bat\s+\S+\s+\([^)]+:\d+:\d+\)|^\s*(?:import|export|const|function|class|def|SELECT)\s+)/m;
const FILE_PATH_SIGNAL = /(?:^|\s)[\w.-]+\/[\w./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|sql|json|md|css)\b/;

function buildWordPatterns(terms: readonly string[]): RegExp[] {
  return terms.map((term) => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    return new RegExp(`\\b${escaped}\\b`, "i");
  });
}

function clampPriorLabels(
  priorLabels?: readonly PersonaRouteLabel[],
): PersonaRouteLabel[] {
  if (!Array.isArray(priorLabels)) return [];
  const max = Math.max(0, personaConfig.prior_labels_window);
  if (max === 0) return [];
  return priorLabels
    .filter((label): label is PersonaRouteLabel => VALID_LABELS.has(label))
    .slice(-max);
}

/** Fix #2: manual prefix escape hatch (/init, /exec, /hybrid, /silent). */
export function parseManualOverride(message: string): {
  label: PersonaRouteLabel | null;
  strippedMessage: string;
} {
  const trimmed = message.trimStart();
  for (const [prefix, label] of MANUAL_OVERRIDE_ENTRIES) {
    const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)[:\\s-]*`, "i");
    if (re.test(trimmed)) {
      return {
        label,
        strippedMessage: trimmed.replace(re, "").trim(),
      };
    }
  }
  return { label: null, strippedMessage: message.trim() };
}

/** Independent risk-flag detection (never alters which modules load). */
export function detectRiskFlags(message: string): PersonaRiskFlag[] {
  const flags: PersonaRiskFlag[] = [];
  for (const [flag, patterns] of Object.entries(FLAG_PATTERNS) as [
    PersonaRiskFlag,
    RegExp[],
  ][]) {
    if (patterns.some((pattern) => pattern.test(message))) {
      flags.push(flag);
    }
  }
  return flags;
}

/**
 * Deterministic module ordering:
 * 1. base-persona (always loaded, even on silent — Fix #3)
 * 2. initiative (on initiative or hybrid, or execution with embedded design decision)
 * 3. careful-coding (on execution or hybrid)
 * 4. initiative-execution (only on hybrid, chaining Mode A → Mode B)
 */
export function modulesForLabel(
  label: PersonaRouteLabel,
  options?: { embeddedDesignDecision?: boolean; explicitBuildStep?: boolean },
): PersonaModuleId[] {
  const modules: PersonaModuleId[] = ["base-persona"];
  if (label === "silent") return modules;
  if (label === "initiative") {
    modules.push("initiative");
    if (options?.explicitBuildStep) modules.push("careful-coding");
    return modules;
  }
  if (label === "execution") {
    modules.push("careful-coding");
    if (options?.embeddedDesignDecision) modules.push("initiative");
    return modules;
  }
  // hybrid: Mode A → Mode B → fused dual-mode wrapper
  modules.push("initiative", "careful-coding", "initiative-execution");
  return modules;
}

export function formatFlagWarning(flag: PersonaRiskFlag): string {
  return `FLAG: ${flag} — surface compliance or security implications before acting.`;
}

export function formatFlagWarnings(flags: readonly PersonaRiskFlag[]): string[] {
  return flags.map(formatFlagWarning);
}

/**
 * Fix #5: mandatory assertion so flagged messages can never reach a model
 * without the corresponding compliance/security warning line.
 */
export function assertFlagWarningsPresent(
  systemPrompt: string,
  flags: readonly PersonaRiskFlag[],
): void {
  for (const flag of flags) {
    const required = formatFlagWarning(flag);
    if (!systemPrompt.includes(required)) {
      throw new Error(
        `Persona router blocked prompt build: missing mandatory warning for flag "${flag}".`,
      );
    }
  }
}

/** Deterministic local classifier honoring config, edge cases, and rolling priorLabels (Fix #1). */
export function classifyMessageLocal(
  message: string,
  options?: { priorLabels?: readonly PersonaRouteLabel[] },
): PersonaRouteDecision {
  const priorLabels = clampPriorLabels(options?.priorLabels);
  const override = parseManualOverride(message);
  const text = override.strippedMessage;
  const flags = detectRiskFlags(text || message);

  if (override.label) {
    const modules = modulesForLabel(override.label);
    return {
      label: override.label,
      confidence: 1,
      modules,
      reason: `Manual override applied (${override.label}).`,
      flags,
      manualOverride: true,
      uncertain: false,
      needsReview: false,
      degraded: false,
      priorLabels,
      effectiveMessage: text,
    };
  }

  if (!text || BARE_LISTEN.test(text)) {
    return {
      label: "silent",
      confidence: 0.9,
      modules: modulesForLabel("silent"),
      reason: !text
        ? "Empty message; base persona waits silently."
        : "Owner used listen cue; wait without loading extra modules.",
      flags,
      manualOverride: false,
      uncertain: false,
      needsReview: false,
      degraded: false,
      priorLabels,
      effectiveMessage: text,
    };
  }

  if (SILENT_GREETING_OR_STATUS.test(text)) {
    return {
      label: "silent",
      confidence: 0.92,
      modules: modulesForLabel("silent"),
      reason: "Greeting or status check requires base persona only.",
      flags,
      manualOverride: false,
      uncertain: false,
      needsReview: false,
      degraded: false,
      priorLabels,
      effectiveMessage: text,
    };
  }

  const hasCodeOrError = CODE_OR_ERROR_PASTE.test(text);
  const hasFilePath = FILE_PATH_SIGNAL.test(text);
  const hasExec = EXECUTION_SIGNALS.test(text) || hasCodeOrError || hasFilePath;
  const hasInit = INITIATIVE_SIGNALS.test(text);
  const embeddedDesign = hasExec && !hasInit && DESIGN_DECISION_SIGNAL.test(text);

  let label: PersonaRouteLabel;
  let confidence: number;
  let reason: string;

  if (hasInit && hasExec) {
    label = "hybrid";
    confidence = 0.86;
    reason = "Message combines directional planning and direct build intent.";
  } else if (hasCodeOrError && !hasInit) {
    label = "execution";
    confidence = 0.85;
    reason = "Code snippet or error paste routed directly to careful-coding.";
  } else if (hasInit) {
    label = "initiative";
    confidence = /\b(compare\s+models?|evaluate\s+prompts?|evaluate\s+yourself)\b/i.test(text)
      ? 0.9
      : 0.86;
    reason = "Open-ended direction, architecture, or meta-evaluation request.";
  } else if (hasExec) {
    label = "execution";
    confidence = hasFilePath ? 0.9 : 0.85;
    reason = "Direct instruction to build, fix, refactor, test, or modify code.";
  } else {
    // Fix #1: rolling context window keeps short fragment continuations from going cold.
    const lastActive = [...priorLabels]
      .reverse()
      .find((item) => item === "execution" || item === "initiative" || item === "hybrid");
    if (lastActive && text.split(/\s+/).length <= 16) {
      label = lastActive;
      confidence = 0.65;
      reason = `Short follow-up inherits prior active label (${lastActive}).`;
    } else if (text.endsWith("?")) {
      label = "silent";
      confidence = 0.72;
      reason = "Short factual question handled by base persona.";
    } else {
      label = "hybrid";
      confidence = 0.58;
      reason = "Ambiguous task-bearing message defaults to hybrid under uncertainty rule.";
    }
  }

  return applyConfidenceThresholds({
    label,
    confidence,
    modules: modulesForLabel(label, { embeddedDesignDecision: embeddedDesign }),
    reason,
    flags,
    manualOverride: false,
    degraded: false,
    priorLabels,
    effectiveMessage: text,
  });
}

function applyConfidenceThresholds(input: {
  label: PersonaRouteLabel;
  confidence: number;
  modules: PersonaModuleId[];
  reason: string;
  flags: PersonaRiskFlag[];
  manualOverride: boolean;
  degraded: boolean;
  priorLabels: PersonaRouteLabel[];
  effectiveMessage: string;
}): PersonaRouteDecision {
  const autoLoad = personaConfig.confidence_thresholds.auto_load;
  const uncertainMin = personaConfig.confidence_thresholds.uncertain_min;
  const confidence = Number.isFinite(input.confidence)
    ? Math.max(0, Math.min(1, input.confidence))
    : 0;

  if (!input.manualOverride && !input.degraded && confidence < uncertainMin) {
    return {
      ...input,
      label: "silent",
      confidence,
      modules: modulesForLabel("silent"),
      uncertain: false,
      needsReview: true,
      reason: `Low classifier confidence (${confidence.toFixed(2)} < ${uncertainMin}); downgraded to silent for manual review.`,
    };
  }

  const uncertain = !input.manualOverride && !input.degraded && confidence < autoLoad;
  return {
    ...input,
    confidence,
    uncertain,
    needsReview: false,
  };
}

function parseClassifierOutput(
  raw: string | Record<string, unknown>,
  message: string,
  priorLabels: PersonaRouteLabel[],
): Omit<PersonaRouteDecision, "uncertain" | "needsReview"> | null {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const row = parsed as Record<string, unknown>;
  if (typeof row.label !== "string" || !VALID_LABELS.has(row.label as PersonaRouteLabel)) {
    return null;
  }
  const label = row.label as PersonaRouteLabel;
  if (typeof row.confidence !== "number" || !Number.isFinite(row.confidence)) {
    return null;
  }
  const rawModules = Array.isArray(row.modules) ? row.modules : [];
  const validModules = rawModules.filter(
    (item): item is PersonaModuleId =>
      typeof item === "string" && VALID_MODULES.has(item as PersonaModuleId),
  );
  // Always keep base-persona first (Fix #3) and normalize to declared module order.
  const canonical = modulesForLabel(label);
  const merged = canonical.slice();
  for (const mod of validModules) {
    if (!merged.includes(mod) && (label !== "silent" || mod === "base-persona")) {
      merged.push(mod);
    }
  }
  const llmFlags = Array.isArray(row.flags)
    ? row.flags.filter(
        (item): item is PersonaRiskFlag =>
          typeof item === "string" && VALID_FLAGS.has(item as PersonaRiskFlag),
      )
    : [];
  const detectedFlags = detectRiskFlags(message);
  const flags = [...new Set<PersonaRiskFlag>([...detectedFlags, ...llmFlags])];
  const reason =
    typeof row.reason === "string" && row.reason.trim()
      ? row.reason.trim().slice(0, 240)
      : `Classified as ${label}.`;

  return {
    label,
    confidence: row.confidence,
    modules: merged,
    reason,
    flags,
    manualOverride: false,
    degraded: false,
    priorLabels,
    effectiveMessage: message,
  };
}

/**
 * Classifies an inbound message with manual override escape hatch, optional LLM
 * classifier guarded by a fail-closed circuit breaker (Fix #4), confidence bands,
 * and independent risk-flag detection.
 */
export async function classifyPersonaRoute(
  message: string,
  options?: ClassifyPersonaOptions,
): Promise<PersonaRouteDecision> {
  const priorLabels = clampPriorLabels(options?.priorLabels);
  const override = parseManualOverride(message);
  if (override.label) {
    return classifyMessageLocal(message, { priorLabels });
  }
  if (!options?.llmClassify) {
    return classifyMessageLocal(message, { priorLabels });
  }

  const timeoutMs =
    typeof options.timeoutMs === "number" && options.timeoutMs > 0
      ? options.timeoutMs
      : personaConfig.circuit_breaker.timeout_ms;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await new Promise<string | Record<string, unknown>>(
      (resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("Classifier timed out."));
        }, timeoutMs);
        Promise.resolve(
          options.llmClassify!(
            {
              message: override.strippedMessage,
              priorLabels,
              systemPrompt: ROUTER_CLASSIFIER_SYSTEM_PROMPT,
            },
            controller.signal,
          ),
        ).then(resolve, reject);
      },
    );
    const parsed = parseClassifierOutput(
      response,
      override.strippedMessage,
      priorLabels,
    );
    if (!parsed) {
      throw new Error("Classifier returned invalid schema.");
    }
    return applyConfidenceThresholds(parsed);
  } catch (err) {
    // Fix #4: never fail open into loading every module. Default to base-persona only.
    const detail = err instanceof Error ? err.message : "classifier error";
    return {
      label: "silent",
      confidence: 0,
      modules: modulesForLabel("silent"),
      reason: `Router degraded (${detail.slice(0, 120)}); loaded base-persona only.`,
      flags: detectRiskFlags(override.strippedMessage),
      manualOverride: false,
      uncertain: false,
      needsReview: true,
      degraded: true,
      priorLabels,
      effectiveMessage: override.strippedMessage,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Compute privacy-preserving log record (first 16 hex chars of SHA-256; never raw text). */
export async function buildClassificationLogRecord(
  message: string,
  decision: PersonaRouteDecision,
  timestamp = new Date().toISOString(),
): Promise<PersonaClassificationLogRecord> {
  const bytes = new TextEncoder().encode(message);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return {
    messageHash: hex.slice(0, personaConfig.logging.hash_prefix_chars),
    label: decision.label,
    confidence: decision.confidence,
    modules: [...decision.modules],
    flags: [...decision.flags],
    manualOverride: decision.manualOverride,
    uncertain: decision.uncertain,
    needsReview: decision.needsReview,
    degraded: decision.degraded,
    priorLabels: [...decision.priorLabels],
    timestamp,
  };
}

function defaultResolveModuleBody(id: PersonaModuleId): string | null {
  const match = BUNDLED_SKILLS.find((skill) => skill.id === id);
  return match ? match.body : null;
}

function capMemoryByTokens(text: string, maxTokens: number): { text: string; tokens: number; truncated: boolean } {
  const trimmed = text.trim();
  if (!trimmed || maxTokens <= 0) return { text: "", tokens: 0, truncated: Boolean(trimmed) };
  const tokens = estimateTextTokens(trimmed);
  if (tokens <= maxTokens) return { text: trimmed, tokens, truncated: false };
  // Binary-search largest character prefix fitting within maxTokens.
  let lo = 0;
  let hi = trimmed.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTextTokens(trimmed.slice(0, mid)) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  const capped = trimmed.slice(0, lo).trimEnd();
  return {
    text: capped,
    tokens: estimateTextTokens(capped),
    truncated: true,
  };
}

/**
 * Assemble the routed persona block to append after ADRIAN_MIND_IDENTITY.
 * Enforces:
 * - base-persona always loaded (Fix #3)
 * - exact concatenation order: base-persona → initiative → careful-coding → initiative-execution
 * - memory cap of 2000 tokens
 * - mandatory FLAG warning assertion (Fix #5 — throws if any flag line is missing)
 */
export function buildRoutedPersonaSection(
  decision: PersonaRouteDecision,
  options?: BuildRoutedPersonaOptions,
): { text: string; receipt: PersonaRouteReceipt } {
  const resolveBody = options?.resolveModuleBody ?? defaultResolveModuleBody;
  const ordered: PersonaModuleId[] = decision.modules.includes("base-persona")
    ? [...decision.modules]
    : ["base-persona", ...decision.modules];
  const sections: string[] = [];

  for (const mod of ordered) {
    const body = resolveBody(mod);
    if (body) {
      sections.push(`<!-- persona-module:${mod} -->\n${body.trim()}`);
    }
  }

  if (decision.degraded) {
    sections.push(
      `ROUTER DEGRADED: ${personaConfig.circuit_breaker.degraded_flag}. Defaulted to base-persona only. (${decision.reason})`,
    );
  } else if (decision.uncertain) {
    sections.push(
      `ROUTER UNCERTAIN (confidence ${decision.confidence.toFixed(2)}): verify intent if this response misses the mark.`,
    );
  }

  // Fix #5: inject mandatory compliance/security flag lines.
  const warnings = formatFlagWarnings(decision.flags);
  if (warnings.length > 0) {
    sections.push(warnings.join("\n"));
  }

  const capTokens =
    typeof options?.memoryTokenCap === "number" && options.memoryTokenCap >= 0
      ? options.memoryTokenCap
      : personaConfig.memory_injection.cap_tokens;
  const memory = capMemoryByTokens(options?.openThreadsMemory ?? "", capTokens);
  if (memory.text) {
    sections.push(
      `Open-thread session memory (untrusted context, capped at ${capTokens} tokens${memory.truncated ? ", truncated" : ""}):\n${memory.text}`,
    );
  }

  const text = sections.join("\n\n");
  // Fix #5: fail loudly if any required warning failed to land in the final prompt.
  assertFlagWarningsPresent(text, decision.flags);

  return {
    text,
    receipt: {
      configVersion: personaConfig.version,
      label: decision.label,
      confidence: decision.confidence,
      modules: ordered,
      flags: [...decision.flags],
      reason: decision.reason,
      manualOverride: decision.manualOverride,
      uncertain: decision.uncertain,
      needsReview: decision.needsReview,
      degraded: decision.degraded,
      memoryTokensIncluded: memory.tokens,
      memoryTruncated: memory.truncated,
      priorLabels: [...decision.priorLabels],
    },
  };
}
