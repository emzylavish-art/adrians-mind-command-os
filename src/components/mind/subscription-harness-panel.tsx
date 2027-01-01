import { useCallback, useEffect, useState } from "react";
import { getBearerToken } from "@/lib/auth/client";
import type { HarnessProbeResult } from "@/lib/mind/subscription-harnesses";

type PresetKind = "openai" | "xai" | "deepseek" | "anthropic" | "gemini";

function statusTone(status: HarnessProbeResult["status"]): string {
  if (status === "signed_in") return "border-emerald-400/40 bg-emerald-400/10 text-emerald-300";
  if (status === "signed_out" || status === "api_key_only") return "border-amber-400/40 bg-amber-400/10 text-amber-200";
  if (status === "api_preset") return "border-sky-400/40 bg-sky-400/10 text-sky-200";
  return "border-line bg-surface-2 text-muted";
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
            Uses official CLIs without reading cookies or tokens. Host mode: <strong>{hostMode}</strong>.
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
          {harnesses.map((h) => (
            <li key={h.id} className="flex flex-col justify-between gap-2 rounded-panel border border-line p-2.5" data-testid={`harness-${h.id}`}>
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{h.label}</span>
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] uppercase ${statusTone(h.status)}`}>
                    {h.status.replaceAll("_", " ")}
                  </span>
                </div>
                <p className="mt-1 text-muted">{h.detail}</p>
                <p className="mt-1 text-[11px] text-muted">{h.loginHint}</p>
              </div>
              {h.apiPresetKind && onSelectPreset ? (
                <button
                  type="button"
                  className="min-h-9 w-fit rounded-panel border border-line px-2.5 font-medium"
                  onClick={() => onSelectPreset(h.apiPresetKind!)}
                >
                  Connect {h.id === "xai" ? "Grok (xAI)" : h.id === "deepseek" ? "DeepSeek" : h.id === "codex" ? "OpenAI API" : h.id === "claude" ? "Anthropic API" : "Gemini API"}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
