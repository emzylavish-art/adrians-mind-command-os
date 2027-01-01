export type ColabHostPresetId = "ollama-llm" | "vllm-openai" | "fastapi-app" | "static-site";

export interface ColabHostPreset {
  id: ColabHostPresetId;
  label: string;
  description: string;
  defaultModel?: string;
}

export const COLAB_HOST_PRESETS: readonly ColabHostPreset[] = Object.freeze([
  {
    id: "ollama-llm",
    label: "Ollama GPU LLM",
    description: "Hosts open-weight LLMs (e.g. DeepSeek, Qwen, Llama) on Colab GPU with OpenAI-compatible /v1 API.",
    defaultModel: "qwen2.5:7b",
  },
  {
    id: "vllm-openai",
    label: "vLLM OpenAI Server",
    description: "High-throughput OpenAI-compatible GPU inference server with bearer-token authentication.",
    defaultModel: "Qwen/Qwen2.5-7B-Instruct",
  },
  {
    id: "fastapi-app",
    label: "FastAPI Worker",
    description: "Hosts a Python FastAPI background/agent service exposing /health and authenticated tasks.",
  },
  {
    id: "static-site",
    label: "Static App Host",
    description: "Serves built web/HTML bundles over an authenticated Cloudflare quick-tunnel.",
  },
]);

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    h === "localhost" ||
    h === "::1" ||
    h === "0.0.0.0" ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h.endsWith(".localhost")
  ) {
    return true;
  }
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  if (/^(fc|fd|fe80):/i.test(h)) return true;
  return false;
}

export function validateColabEndpointUrl(rawUrl: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return { ok: false, error: "Enter the HTTPS tunnel URL printed by Google Colab." };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "That Colab endpoint URL is invalid." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Colab endpoints must use HTTPS (e.g. Cloudflare tunnel URL)." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Remove embedded credentials from the Colab URL." };
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    return { ok: false, error: "Loopback, private, link-local, and metadata hosts are blocked." };
  }
  const normalized = parsed.toString().replace(/\/+$/, "");
  return { ok: true, url: normalized };
}

export function buildColabHostNotebook(presetId: ColabHostPresetId, model?: string): string {
  const safeModel = (model || COLAB_HOST_PRESETS.find((p) => p.id === presetId)?.defaultModel || "qwen2.5:7b")
    .replace(/[^A-Za-z0-9._:/-]/g, "");

  const workloadCell =
    presetId === "ollama-llm"
      ? [
          `# Pull and start Ollama GPU server behind authenticated proxy\n`,
          `!curl -fsSL https://ollama.com/install.sh | sh\n`,
          `import subprocess, time\n`,
          `subprocess.Popen(["ollama", "serve"])\n`,
          `time.sleep(3)\n`,
          `!ollama pull ${safeModel}\n`,
        ]
      : presetId === "vllm-openai"
        ? [
            `!pip install -q vllm\n`,
            `import subprocess\n`,
            `subprocess.Popen(["python3", "-m", "vllm.entrypoints.openai.api_server", "--model", "${safeModel}", "--port", "8001"])\n`,
          ]
        : presetId === "fastapi-app"
          ? [
              `!pip install -q fastapi uvicorn\n`,
              `with open("colab_worker.py", "w") as f:\n`,
              `    f.write("from fastapi import FastAPI\\napp = FastAPI()\\n@app.get('/health')\\ndef health(): return {'ok': True, 'service': 'fastapi-worker'}\\n")\n`,
              `import subprocess\n`,
              `subprocess.Popen(["uvicorn", "colab_worker:app", "--host", "127.0.0.1", "--port", "8001"])\n`,
            ]
          : [
              `import os, subprocess\n`,
              `os.makedirs("public_site", exist_ok=True)\n`,
              `open("public_site/index.html", "w").write("<h1>Hosted on Google Colab for Adrian's Mind OS</h1>")\n`,
              `subprocess.Popen(["python3", "-m", "http.server", "8001", "--bind", "127.0.0.1", "--directory", "public_site"])\n`,
            ];

  const nb = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      colab: { name: `adrians-mind-os-${presetId}.ipynb`, provenance: [] },
      kernelspec: { name: "python3", display_name: "Python 3" },
      accelerator: presetId === "static-site" ? "NONE" : "GPU",
    },
    cells: [
      {
        cell_type: "markdown",
        metadata: {},
        source: [
          `# Adrian's Mind OS — Google Colab Host (${presetId})\n`,
          `\n`,
          `Run the cells below to start your workload with a runtime-generated bearer token (zero hardcoded secrets) and expose an HTTPS tunnel URL to paste back into Mind OS → Providers → Google Colab.\n`,
        ],
      },
      {
        cell_type: "code",
        metadata: {},
        execution_count: null,
        outputs: [],
        source: [
          `import secrets, torch\n`,
          `MIND_COLAB_TOKEN = secrets.token_urlsafe(32)\n`,
          `GPU_NAME = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"\n`,
          `print("GPU:", GPU_NAME)\n`,
          `print("COPY THIS SESSION TOKEN INTO MIND OS (never commit it):", MIND_COLAB_TOKEN)\n`,
        ],
      },
      {
        cell_type: "code",
        metadata: {},
        execution_count: null,
        outputs: [],
        source: workloadCell,
      },
      {
        cell_type: "code",
        metadata: {},
        execution_count: null,
        outputs: [],
        source: [
          `# Install cloudflared and expose authenticated health + proxy endpoint\n`,
          `!wget -q https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -O /usr/local/bin/cloudflared && chmod +x /usr/local/bin/cloudflared\n`,
          `!pip install -q fastapi uvicorn httpx\n`,
          `import subprocess, threading, re\n`,
          `proxy_code = f'''\n`,
          `import os, hmac, httpx\n`,
          `from fastapi import FastAPI, Request, HTTPException\n`,
          `from fastapi.responses import Response\n`,
          `app = FastAPI()\n`,
          `TOKEN = os.environ["MIND_COLAB_TOKEN"]\n`,
          `UPSTREAM = "${presetId === "ollama-llm" ? "http://127.0.0.1:11434" : "http://127.0.0.1:8001"}"\n`,
          `def check(req: Request):\n`,
          `    auth = req.headers.get("authorization", "")\n`,
          `    if not hmac.compare_digest(auth, f"Bearer {{TOKEN}}"): raise HTTPException(401, "Unauthorized")\n`,
          `@app.get("/health")\n`,
          `def health(req: Request):\n`,
          `    check(req)\n`,
          `    return {{"ok": True, "gpu": os.environ.get("GPU_NAME", "unknown"), "preset": "${presetId}"}}\n`,
          `@app.api_route("/{{path:path}}", methods=["GET","POST"])\n`,
          `async def proxy(path: str, req: Request):\n`,
          `    check(req)\n`,
          `    async with httpx.AsyncClient(timeout=120) as c:\n`,
          `        r = await c.request(req.method, f"{{UPSTREAM}}/{{path}}", content=await req.body(), headers={{"content-type": req.headers.get("content-type","application/json")}})\n`,
          `    return Response(content=r.content, status_code=r.status_code, media_type=r.headers.get("content-type","application/json"))\n`,
          `'''\n`,
          `open("mind_proxy.py", "w").write(proxy_code)\n`,
          `import os\n`,
          `env = {**os.environ, "MIND_COLAB_TOKEN": MIND_COLAB_TOKEN, "GPU_NAME": GPU_NAME}\n`,
          `subprocess.Popen(["uvicorn", "mind_proxy:app", "--host", "127.0.0.1", "--port", "9000"], env=env)\n`,
          `p = subprocess.Popen(["/usr/local/bin/cloudflared", "tunnel", "--url", "http://127.0.0.1:9000"], stderr=subprocess.PIPE, text=True)\n`,
          `for line in p.stderr:\n`,
          `    m = re.search(r"https://[a-z0-9-]+\\.trycloudflare\\.com", line)\n`,
          `    if m:\n`,
          `        print("PASTE THIS HTTPS URL INTO MIND OS:", m.group(0))\n`,
          `        break\n`,
        ],
      },
    ],
  };

  return JSON.stringify(nb, null, 2);
}

export async function probeColabRuntime(input: {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ ok: boolean; reachable: boolean; gpu?: string; models: string[]; statusDetail: string }> {
  const checked = validateColabEndpointUrl(input.baseUrl);
  if (!checked.ok) {
    return { ok: false, reachable: false, models: [], statusDetail: checked.error };
  }
  const cleanToken = String(input.token || "").trim();
  if (!cleanToken) {
    return { ok: false, reachable: false, models: [], statusDetail: "Enter the Colab session bearer token." };
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 8000);
  try {
    const headers = { authorization: `Bearer ${cleanToken}`, accept: "application/json" };
    const healthRes = await fetchImpl(`${checked.url}/health`, {
      method: "GET",
      redirect: "error",
      headers,
      signal: controller.signal,
    });
    if (!healthRes.ok) {
      return {
        ok: false,
        reachable: healthRes.status < 500,
        models: [],
        statusDetail: `Colab runtime returned HTTP ${healthRes.status} on /health.`,
      };
    }
    const healthData = await healthRes.json().catch(() => ({})) as { gpu?: unknown };
    const gpu = typeof healthData.gpu === "string" ? healthData.gpu : undefined;

    let models: string[] = [];
    const modelsRes = await fetchImpl(`${checked.url}/v1/models`, {
      method: "GET",
      redirect: "error",
      headers,
      signal: controller.signal,
    }).catch(() => null);
    if (modelsRes?.ok) {
      const data = await modelsRes.json().catch(() => ({})) as { data?: Array<{ id?: unknown }> };
      models = (Array.isArray(data.data) ? data.data : [])
        .map((m) => (typeof m.id === "string" ? m.id : ""))
        .filter(Boolean)
        .slice(0, 64);
    }

    return {
      ok: true,
      reachable: true,
      ...(gpu ? { gpu } : {}),
      models,
      statusDetail: `Connected to Colab runtime${gpu ? ` (${gpu})` : ""}${models.length ? ` · ${models.length} model(s)` : ""}.`,
    };
  } catch (err) {
    return {
      ok: false,
      reachable: false,
      models: [],
      statusDetail: err instanceof Error ? err.message.slice(0, 180) : "Colab runtime unreachable.",
    };
  } finally {
    clearTimeout(timer);
  }
}
