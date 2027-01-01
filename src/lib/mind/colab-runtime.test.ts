import assert from "node:assert/strict";
import test from "node:test";
import { buildColabHostNotebook, COLAB_HOST_PRESETS, probeColabRuntime, validateColabEndpointUrl } from "./colab-runtime.ts";

test("validateColabEndpointUrl enforces HTTPS and blocks SSRF hosts", () => {
  assert.equal(validateColabEndpointUrl("https://my-gpu.trycloudflare.com/").ok, true);
  assert.equal(validateColabEndpointUrl("http://my-gpu.trycloudflare.com").ok, false);
  assert.equal(validateColabEndpointUrl("https://127.0.0.1:9000").ok, false);
  assert.equal(validateColabEndpointUrl("https://169.254.169.254/latest").ok, false);
  assert.equal(validateColabEndpointUrl("https://192.168.1.20").ok, false);
  assert.equal(validateColabEndpointUrl("https://user:pass@my-gpu.trycloudflare.com").ok, false);
});

test("buildColabHostNotebook outputs valid nbformat 4 JSON with zero hardcoded secrets", () => {
  for (const preset of COLAB_HOST_PRESETS) {
    const raw = buildColabHostNotebook(preset.id);
    const nb = JSON.parse(raw) as { nbformat: number; cells: Array<{ source: string[] }> };
    assert.equal(nb.nbformat, 4);
    assert.ok(nb.cells.length >= 4);
    assert.match(raw, /secrets\.token_urlsafe\(32\)/);
    assert.doesNotMatch(raw, /sk-[A-Za-z0-9]{12,}/);
  }
});

test("probeColabRuntime checks /health and /v1/models with bearer auth", async () => {
  const result = await probeColabRuntime({
    baseUrl: "https://demo-colab.trycloudflare.com",
    token: "tok-demo-123456",
    fetchImpl: (async (url) => {
      if (String(url).endsWith("/health")) {
        return new Response(JSON.stringify({ ok: true, gpu: "Tesla T4" }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [{ id: "qwen2.5:7b" }] }), { status: 200 });
    }) as typeof fetch,
  });
  assert.equal(result.ok, true);
  assert.equal(result.gpu, "Tesla T4");
  assert.deepEqual(result.models, ["qwen2.5:7b"]);
});
