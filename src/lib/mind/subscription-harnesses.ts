export type HarnessId = "codex" | "claude" | "gemini" | "ollama" | "xai" | "deepseek";
export type HarnessAuthState =
  | "signed_in"
  | "signed_out"
  | "api_key_only"
  | "missing"
  | "unknown"
  | "api_preset";

export interface SubscriptionHarnessDescriptor {
  id: HarnessId;
  label: string;
  providerName: string;
  kind: "cli-subscription" | "local-server" | "official-api";
  binary?: string;
  statusArgs?: readonly string[];
  loginHint: string;
  apiPresetKind?: "xai" | "deepseek" | "openai" | "anthropic" | "gemini";
  note: string;
}

export interface HarnessProbeResult {
  id: HarnessId;
  label: string;
  kind: SubscriptionHarnessDescriptor["kind"];
  status: HarnessAuthState;
  detail: string;
  loginHint: string;
  apiPresetKind?: SubscriptionHarnessDescriptor["apiPresetKind"];
}

export const SUBSCRIPTION_HARNESSES: readonly SubscriptionHarnessDescriptor[] = Object.freeze([
  {
    id: "codex",
    label: "ChatGPT Plan · Codex CLI",
    providerName: "ChatGPT plan",
    kind: "cli-subscription",
    binary: "codex",
    statusArgs: ["login", "status"],
    loginHint: "Install Codex CLI and run `codex login` (uses your ChatGPT plan without reading tokens).",
    apiPresetKind: "openai",
    note: "Official OpenAI Codex CLI harness (ported from adrian-nyx ChatGPTPlan.swift).",
  },
  {
    id: "claude",
    label: "Claude Code CLI",
    providerName: "Claude Code",
    kind: "cli-subscription",
    binary: "claude",
    statusArgs: ["auth", "status"],
    loginHint: "Run `claude auth login` in your local desktop terminal.",
    apiPresetKind: "anthropic",
    note: "Runs locally via the existing ClaudeCodeCliAdapter; hosted web routing uses an official Anthropic API key.",
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    providerName: "Gemini",
    kind: "cli-subscription",
    binary: "gemini",
    statusArgs: ["--version"],
    loginHint: "Install Gemini CLI and sign in with your Google account locally.",
    apiPresetKind: "gemini",
    note: "Official local Gemini CLI harness; never extracts cookies or OAuth tokens.",
  },
  {
    id: "ollama",
    label: "Ollama Local Models",
    providerName: "Ollama",
    kind: "local-server",
    binary: "ollama",
    statusArgs: ["list"],
    loginHint: "Run `ollama serve` on your machine (`http://127.0.0.1:11434`).",
    note: "Zero-cost local inference on your own hardware.",
  },
  {
    id: "xai",
    label: "Grok (xAI)",
    providerName: "xAI",
    kind: "official-api",
    loginHint: "Use an official xAI API key (`https://api.x.ai/v1`). No consumer-plan CLI exists.",
    apiPresetKind: "xai",
    note: "Browser-cookie scraping and anti-bot bypasses are excluded per Provider Brain policy.",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    providerName: "DeepSeek",
    kind: "official-api",
    loginHint: "Use an official DeepSeek API key (`https://api.deepseek.com/v1`) or host DeepSeek weights via Ollama/Colab.",
    apiPresetKind: "deepseek",
    note: "No official consumer-subscription CLI exists; open weights can run at $0 on Ollama or Colab.",
  },
]);

export function classifyCodexLoginOutput(exitCode: number, output: string): HarnessAuthState {
  const lower = String(output || "").toLowerCase();
  if (exitCode !== 0 || lower.includes("not logged in")) return "signed_out";
  if (lower.includes("chatgpt")) return "signed_in";
  if (lower.includes("api key")) return "api_key_only";
  return "unknown";
}

export function classifyClaudeAuthOutput(exitCode: number, output: string): HarnessAuthState {
  if (exitCode !== 0) return "signed_out";
  const text = String(output || "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as { loggedIn?: unknown };
      if (typeof parsed.loggedIn === "boolean") {
        return parsed.loggedIn ? "signed_in" : "signed_out";
      }
    } catch {
      return "unknown";
    }
  }
  return text.toLowerCase().includes("logged in") ? "signed_in" : "unknown";
}

export function classifyGeminiCliStatus(exitCode: number, output: string): HarnessAuthState {
  if (exitCode !== 0) return "signed_out";
  return String(output || "").trim().length > 0 ? "signed_in" : "unknown";
}

export function buildTrimmedHarnessEnv(env: Record<string, string | undefined>): Record<string, string> {
  const allow = new Set([
    "HOME",
    "USER",
    "LOGNAME",
    "PATH",
    "SHELL",
    "TMPDIR",
    "LANG",
    "TERM",
    "CODEX_HOME",
    "XDG_CONFIG_HOME",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
  ]);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v !== "string") continue;
    if (allow.has(k) || k.startsWith("LC_")) {
      out[k] = v;
    }
  }
  return out;
}

export function isLocalHarnessHostAvailable(env: Record<string, string | undefined> = process.env): boolean {
  return env.VERCEL !== "1" && !env.AWS_LAMBDA_FUNCTION_NAME;
}

export type HarnessCommandRunner = (
  binary: string,
  args: readonly string[],
  env: Record<string, string>,
  timeoutMs: number,
) => Promise<{ exitCode: number; stdout: string; notFound?: boolean }>;

export async function probeInstalledHarnesses(
  runner: HarnessCommandRunner,
  env: Record<string, string | undefined> = process.env,
  timeoutMs = 4000,
): Promise<HarnessProbeResult[]> {
  const trimmed = buildTrimmedHarnessEnv(env);
  const results: HarnessProbeResult[] = [];
  for (const h of SUBSCRIPTION_HARNESSES) {
    if (h.kind === "official-api" || !h.binary || !h.statusArgs) {
      results.push({
        id: h.id,
        label: h.label,
        kind: h.kind,
        status: "api_preset",
        detail: h.note,
        loginHint: h.loginHint,
        apiPresetKind: h.apiPresetKind,
      });
      continue;
    }
    try {
      const res = await runner(h.binary, h.statusArgs, trimmed, timeoutMs);
      if (res.notFound) {
        results.push({
          id: h.id,
          label: h.label,
          kind: h.kind,
          status: "missing",
          detail: `${h.binary} CLI is not installed on this host.`,
          loginHint: h.loginHint,
          apiPresetKind: h.apiPresetKind,
        });
        continue;
      }
      const status =
        h.id === "codex"
          ? classifyCodexLoginOutput(res.exitCode, res.stdout)
          : h.id === "claude"
            ? classifyClaudeAuthOutput(res.exitCode, res.stdout)
            : h.id === "gemini"
              ? classifyGeminiCliStatus(res.exitCode, res.stdout)
              : res.exitCode === 0
                ? "signed_in"
                : "signed_out";
      const detail =
        status === "signed_in"
          ? `${h.label} is installed and ready on this host.`
          : status === "api_key_only"
            ? "Signed in with an API key rather than a consumer plan."
            : status === "signed_out"
              ? `${h.binary} CLI found, not signed in yet.`
              : `${h.binary} CLI found; status could not be determined.`;
      results.push({
        id: h.id,
        label: h.label,
        kind: h.kind,
        status,
        detail,
        loginHint: h.loginHint,
        apiPresetKind: h.apiPresetKind,
      });
    } catch {
      results.push({
        id: h.id,
        label: h.label,
        kind: h.kind,
        status: "unknown",
        detail: `${h.binary} status probe timed out or failed.`,
        loginHint: h.loginHint,
        apiPresetKind: h.apiPresetKind,
      });
    }
  }
  return results;
}
