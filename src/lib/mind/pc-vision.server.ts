import { externalResourceCall } from "./external-resource-call.server.ts";
import { resolveXaiInferenceApiKey } from "./media/xai-key.ts";

/** Website-side authorization only; this does not alter the installed companion or its controls. */
export function ownerScreenshotReader(owner: string, options: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {}) {
  return async (png: Buffer): Promise<string> => {
    if (!owner?.trim()) return "Sign in is required. The screenshot was not sent.";
    if (!png?.length) return "No screenshot image was provided. Nothing was sent.";
    const apiKey = resolveXaiInferenceApiKey();
    if (!apiKey) return "No configured vision provider is available. The screenshot was not sent.";
    const model = process.env.GROK_VISION_MODEL?.trim() || "grok-4.7";
    // A broken vision endpoint is paused per owner before spending a resource reservation.
    const { sharedIntegrationCircuits } = await import("./integration-resilience.ts");
    const circuitKey = `owner:${owner}:vision:screenshot`;
    const admitted = sharedIntegrationCircuits.admit(circuitKey);
    if (!admitted.allowed) {
      return "Vision is paused after repeated upstream failures. The screenshot was not sent. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".";
    }
    const result = await externalResourceCall({ owner, provider: "xai-vision", unknownTokens: true, model }, async () => {
      const deadline = AbortSignal.timeout(25_000);
      const requestSignal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
      const response = await (options.fetchImpl ?? fetch)("https://api.x.ai/v1/responses", { method: "POST", redirect: "error", signal: requestSignal, headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" }, body: JSON.stringify({ model, max_output_tokens: 1024, input: [{ role: "user", content: [{ type: "input_image", image_url: `data:image/png;base64,${png.toString("base64")}` }, { type: "input_text", text: "Describe only what is visible in this screenshot. Do not guess hidden content." }] }] }) });
      if (!response.ok) {
        if (response.status === 429 || response.status >= 500 || response.status === 408) sharedIntegrationCircuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers.get("retry-after") : null });
        // A non-retryable refusal still means the vision endpoint answered.
        else sharedIntegrationCircuits.success(circuitKey);
        return { ok: false, error: `The selected vision model returned HTTP ${response.status}. No fallback model was called.` };
      }
      let payload: { model?: string; output?: { content?: { text?: string }[] }[] };
      try {
        payload = await response.json() as { model?: string; output?: { content?: { text?: string }[] }[] };
      } catch (caught) {
        const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
          (requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError");
        if (timedOut) {
          sharedIntegrationCircuits.failure(circuitKey, { status: null });
          return { ok: false, error: "The vision model timed out. Nothing was invented." };
        }
        // The endpoint answered 2xx: a broken or malformed body is a shape defect, not an outage.
        sharedIntegrationCircuits.success(circuitKey);
        return { ok: false, error: "The vision model returned an unreadable response. Nothing was invented." };
      }
      const text = (payload.output ?? []).flatMap((item) => item.content ?? []).map((item) => item.text ?? "").filter(Boolean).join(" ").slice(0, 2000);
      if (!text) {
        // The endpoint answered 2xx; no reading is not a transport outage.
        sharedIntegrationCircuits.success(circuitKey);
        return { ok: false, error: "The vision model returned no reading." };
      }
      sharedIntegrationCircuits.success(circuitKey);
      return { ok: true, text: `Provider-reported model: ${payload.model || "unreported"}. ${text}` };
    }).catch((error) => {
      // A transport throw before any status line is an outage. If a status already arrived the
      // request settled above; a late cancellation error must not re-open or wipe that result.
      if (error instanceof Error && error.name === "ResourceDispatchBlocked") sharedIntegrationCircuits.success(circuitKey);
      else if (!(error instanceof Error && error.name === "AbortError")) sharedIntegrationCircuits.failure(circuitKey, { status: null });
      return { ok: false, error: "The vision request did not complete. Its outcome is unknown; no fallback was attempted." };
    });
    if ("code" in result && result.code === "resource_policy") {
      // externalResourceCall catches ResourceDispatchBlocked and returns a local
      // policy result, so the catch above never runs. Nothing reached the provider:
      // release the half-open trial lease instead of holding it until expiry.
      sharedIntegrationCircuits.success(circuitKey);
      return result.error;
    }
    return result.ok && "text" in result ? result.text! : "error" in result ? result.error : "Vision returned no usable reading.";
  };
}
