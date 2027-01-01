import { useCallback, useEffect, useState } from "react";
import { getBearerToken } from "@/lib/auth/client";
import type { HarnessProbeResult } from "@/lib/mind/subscription-harnesses";

type PresetKind = "openai" | "xai" | "deepseek" | "anthropic" | "gemini";

function statusTone(status: HarnessProbeResult["status"]): string {
  if (status === "signed_in") return "mind-harness-badge mind-harness-badge--ok";
  if (status === "signed_out" || status === "api_key_only") return "mind-harness-badge mind-harness-badge--warn";
  if (status === "api_preset") return "mind-harness-badge mind-harness-badge--info";
  return "mind-harness-badge mind-harness-badge--muted";
}

function cliLoginCommand(id: string): string | null {
  if (id === "codex") return "codex login";
  if (id === "claude") return "claude";
  if (id === "gemini") return "gemini";
  if (id === "ollama") return "ollama pull qwen2.5:7b";
  return null;
}

export function SubscriptionHarnessPanel({
  ownerId,
  onSelectPreset,
}: {
  ownerId: string;
  onSelectPreset?: (kind: PresetKind) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [hostMode, setHostMode] = useState<"local" | "cloud" | "unknown">("unknown");
  const [detail, setDetail] = useState("Check which official subscription CLIs (Codex, Claude Code, Gemini CLI, Ollama) are ready on this host.");
  const [harnesses, setHarnesses] = useState<HarnessProbeResult[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const checkHarnesses = useCallback(async () => {
    setLoading(true);
    try {
      const token = getBearerToken();
      const res = await fetch("/api/mind/harnesses", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json() as { ok?: boolean; hostMode?: "local" | "cloud"; detail?: string; harnesses?: HarnessProbeResult[]; error?: string };
      if (!res.ok || data.ok !== true) {
        setDetail(data.error || "Harness status could not be checked.");
        return;
      }
      setHostMode(data.hostMode || "unknown");
      setDetail(data.detail || "Harness status refreshed.");
      setHarnesses(Array.isArray(data.harnesses) ? data.harnesses : []);
    } catch {
      setDetail("Harness check unavailable in this session.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!ownerId) return;
    void checkHarnesses();
  }, [ownerId, checkHarnesses]);

  const copyCommand = async (id: string, cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
    } catch {
      setDetail(`Run locally: ${cmd}`);
    }
  };

  return (
    <section
      className="mt-3 space-y-2.5 rounded-panel border border-line p-3 text-xs"
      aria-label="Subscription CLI harnesses"
      data-testid="subscription-harness-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-semibold">Subscription harnesses &amp; official CLI accounts</p>
          <p className="text-muted">
            Uses official CLIs without reading cookies or tokens.{" "}
            <span className="mind-harness-badge mind-harness-badge--info" data-testid="harness-host-mode">
              {hostMode === "local" ? "Local host (CLI active)" : hostMode === "cloud" ? "Cloud web (use API / Colab / Desktop)" : "Checking host…"}
            </span>
          </p>
        </div>
        <button
          type="button"
          className="min-h-9 rounded-panel border border-line px-3 font-medium"
          disabled={loading}
          onClick={() => void checkHarnesses()}
          data-testid="refresh-harnesses"
        >
          {loading ? "Checking…" : "Refresh CLIs"}
        </button>
      </div>
      <p className="text-muted" role="status">{detail}</p>
      {harnesses.length > 0 && (
        <ul className="grid gap-2 md:grid-cols-2">
          {harnesses.map((h) => {
            const cmd = cliLoginCommand(h.id);
            return (
              <li key={h.id} className="flex flex-col justify-between gap-2 rounded-panel border border-line p-2.5" data-testid={`harness-${h.id}`}>
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">{h.label}</span>
                    <span className={statusTone(h.status)}>
                      {h.status.replaceAll("_", " ")}
                    </span>
                  </div>
                  <p className="mt-1 text-muted">{h.detail}</p>
                  <p className="mt-1 text-[11px] text-muted">{h.loginHint}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {h.apiPresetKind && onSelectPreset ? (
                    <button
                      type="button"
                      className="min-h-9 w-fit rounded-panel border border-line px-2.5 font-medium"
                      onClick={() => onSelectPreset(h.apiPresetKind!)}
                    >
                      Connect {h.id === "xai" ? "Grok (xAI)" : h.id === "deepseek" ? "DeepSeek" : h.id === "codex" ? "OpenAI API" : h.id === "claude" ? "Anthropic API" : "Gemini API"}
                    </button>
                  ) : null}
                  {cmd ? (
                    <button
                      type="button"
                      className="min-h-9 w-fit rounded-panel border border-line px-2.5 font-medium"
                      onClick={() => void copyCommand(h.id, cmd)}
                    >
                      {copiedId === h.id ? "Copied!" : `Copy "${cmd}"`}
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
