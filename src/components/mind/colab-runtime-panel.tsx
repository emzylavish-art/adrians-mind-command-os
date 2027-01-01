import { useState } from "react";
import { getBearerToken } from "@/lib/auth/client";
import { COLAB_HOST_PRESETS, type ColabHostPresetId } from "@/lib/mind/colab-runtime";

function authHeaders(): Record<string, string> {
  const token = getBearerToken();
  return {
    "content-type": "application/json",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

export function ColabRuntimePanel({ onConnected }: { onConnected?: () => void }) {
  const [preset, setPreset] = useState<ColabHostPresetId>("ollama-llm");
  const [model, setModel] = useState("qwen2.5:7b");
  const [baseUrl, setBaseUrl] = useState("");
  const [sessionToken, setSessionToken] = useState("");
  const [label, setLabel] = useState("Google Colab GPU");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Generate a Colab notebook, run it on a free/Pro GPU, then paste the HTTPS tunnel URL and runtime bearer token here.");
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);

  async function downloadNotebook() {
    setBusy(true);
    try {
      const res = await fetch("/api/mind/colab", {
        method: "POST",
        credentials: "same-origin",
        headers: authHeaders(),
        body: JSON.stringify({ action: "generate-notebook", preset, model }),
      });
      const data = await res.json() as { ok?: boolean; filename?: string; notebook?: string; error?: string };
      if (!res.ok || !data.ok || !data.notebook) {
        setStatus(data.error || "Could not generate Colab notebook.");
        return;
      }
      const blob = new Blob([data.notebook], { type: "application/x-ipynb+json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = data.filename || `adrians-mind-os-${preset}.ipynb`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStatus(`Downloaded ${a.download}. Upload it to Google Colab and run all cells.`);
    } catch {
      setStatus("Notebook download failed. Sign in and retry.");
    } finally {
      setBusy(false);
    }
  }

  async function verifyRuntime() {
    setBusy(true);
    try {
      const res = await fetch("/api/mind/colab", {
        method: "POST",
        credentials: "same-origin",
        headers: authHeaders(),
        body: JSON.stringify({ action: "probe", baseUrl: baseUrl.trim(), token: sessionToken.trim() }),
      });
      const data = await res.json() as { ok?: boolean; models?: string[]; statusDetail?: string; error?: string };
      const models = Array.isArray(data.models) ? data.models : [];
      setDiscoveredModels(models);
      if (models[0] && !model) setModel(models[0]);
      setStatus(data.statusDetail || data.error || "Colab runtime check completed.");
    } catch {
      setStatus("Could not reach the Colab probe endpoint.");
    } finally {
      setBusy(false);
    }
  }

  async function registerRuntime() {
    setBusy(true);
    try {
      const res = await fetch("/api/mind/colab", {
        method: "POST",
        credentials: "same-origin",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "register",
          label: label.trim() || "Google Colab GPU",
          baseUrl: baseUrl.trim(),
          token: sessionToken.trim(),
          model: discoveredModels[0] || model.trim(),
        }),
      });
      const data = await res.json() as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setStatus(data.error || "Could not register Colab provider.");
        return;
      }
      setSessionToken("");
      setStatus("Colab runtime registered securely. Refresh your model picker in Chat, Speak, or Build to use it.");
      onConnected?.();
    } catch {
      setStatus("Could not register Colab runtime.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="mt-3 space-y-2.5 rounded-panel border border-line p-3 text-xs"
      aria-label="Google Colab runtime hosting"
      data-testid="colab-runtime-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-semibold">Google Colab runtime connector</p>
          <p className="text-muted">Host open-weight models, FastAPI workers, or static apps on Colab and route Mind OS straight to them.</p>
        </div>
        <a
          href="https://colab.research.google.com/"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-9 items-center rounded-panel border border-line px-3 font-medium"
        >
          Open Google Colab
        </a>
      </div>

      <div className="grid gap-2 md:grid-cols-3">
        <label className="grid gap-1 text-muted">
          Workload preset
          <select
            className="min-h-9 rounded-panel border border-line bg-bg px-2 text-fg"
            value={preset}
            onChange={(e) => {
              const next = e.target.value as ColabHostPresetId;
              setPreset(next);
              const def = COLAB_HOST_PRESETS.find((p) => p.id === next)?.defaultModel;
              if (def) setModel(def);
            }}
          >
            {COLAB_HOST_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-muted">
          Model ID (optional)
          <input
            className="min-h-9 rounded-panel border border-line bg-bg px-2 text-fg"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="qwen2.5:7b"
          />
        </label>
        <div className="flex items-end">
          <button
            type="button"
            className="min-h-9 w-full rounded-panel border border-line px-3 font-medium"
            disabled={busy}
            onClick={() => void downloadNotebook()}
            data-testid="colab-download-notebook"
          >
            Download Colab .ipynb
          </button>
        </div>
      </div>

      <div className="grid gap-2 md:grid-cols-3">
        <label className="grid gap-1 text-muted">
          Label
          <input
            className="min-h-9 rounded-panel border border-line bg-bg px-2 text-fg"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Google Colab GPU"
          />
        </label>
        <label className="grid gap-1 text-muted">
          HTTPS tunnel URL
          <input
            className="min-h-9 rounded-panel border border-line bg-bg px-2 text-fg"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://xxxx.trycloudflare.com"
          />
        </label>
        <label className="grid gap-1 text-muted">
          Runtime bearer token
          <input
            type="password"
            className="min-h-9 rounded-panel border border-line bg-bg px-2 text-fg"
            value={sessionToken}
            onChange={(e) => setSessionToken(e.target.value)}
            placeholder="Paste token from Colab output"
            autoComplete="off"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="min-h-9 rounded-panel border border-line px-3 font-medium"
          disabled={busy || !baseUrl.trim() || !sessionToken.trim()}
          onClick={() => void verifyRuntime()}
          data-testid="colab-verify"
        >
          Verify runtime
        </button>
        <button
          type="button"
          className="min-h-9 rounded-panel bg-accent px-3 font-semibold text-accent-ink disabled:opacity-50"
          disabled={busy || !baseUrl.trim() || !sessionToken.trim()}
          onClick={() => void registerRuntime()}
          data-testid="colab-register"
        >
          Connect Colab models
        </button>
        {discoveredModels.length > 0 && (
          <span className="text-muted">Detected: {discoveredModels.slice(0, 4).join(", ")}</span>
        )}
      </div>
      <ol className="list-decimal space-y-1 pl-4 text-[11px] text-muted" data-testid="colab-quickstart">
        <li>Download the <code>.ipynb</code> notebook above and upload it to Google Colab.</li>
        <li>Pick a GPU runtime (Runtime → Change runtime type → T4/L4/A100) and run all cells.</li>
        <li>Copy the printed HTTPS tunnel URL and runtime bearer token above, click <strong>Verify runtime</strong>, then <strong>Connect Colab models</strong>.</li>
      </ol>
      <p className="text-[11px] text-muted">
        Note: Free Cloudflare/Colab quick tunnels rotate whenever the Colab session sleeps—re-paste the new URL after restarting. Only HTTPS endpoints are accepted (SSRF-guarded).
      </p>
      <p className="text-muted" role="status">{status}</p>
    </section>
  );
}
