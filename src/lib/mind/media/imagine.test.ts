import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  editImagineImage,
  generateImagineImages,
  GROK_IMAGINE_MODEL,
  MAX_IMAGINE_RESPONSE_BYTES,
  normalizeImaginePrompt,
  parseImagineCommand,
} from "./imagine.ts";

const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function oversizedImagineResponse(status: number) {
  let reads = 0;
  let canceled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      controller.enqueue(new Uint8Array(reads === 1 ? MAX_IMAGINE_RESPONSE_BYTES : 1));
    },
    cancel() { canceled = true; },
  }, { highWaterMark: 0 });
  return { response: new Response(body, { status, headers: { "content-type": "application/json" } }), get reads() { return reads; }, get canceled() { return canceled; } };
}

describe("imagine prompt helpers", () => {
  it("normalizes and rejects empty prompts", () => {
    assert.equal(normalizeImaginePrompt("  a red cube  ").ok, true);
    assert.equal(normalizeImaginePrompt("").ok, false);
    assert.equal(normalizeImaginePrompt("   ").ok, false);
  });

  it("parses /imagine commands", () => {
    assert.equal(parseImagineCommand("/imagine a lighthouse"), "a lighthouse");
    assert.equal(parseImagineCommand("/IMAGINE blue sky"), "blue sky");
    assert.equal(parseImagineCommand("imagine a cat"), null);
    assert.equal(parseImagineCommand("/imagine"), "");
  });
});

describe("generateImagineImages", () => {
  it("returns missing-key honestly when no key is provided", async () => {
    const result = await generateImagineImages(
      { prompt: "a red circle" },
      {
        skipSpendControls: true,
        apiKey: "",
        fetchImpl: async () => {
          throw new Error("should not fetch");
        },
      },
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /not configured/i);
  });

  it("maps b64_json responses into persistent data URLs", async () => {
    const result = await generateImagineImages(
      { prompt: "tiny", n: 1 },
      {
        skipSpendControls: true,
        apiKey: "test-key",
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string; response_format?: string };
          assert.equal(body.model, GROK_IMAGINE_MODEL);
          assert.equal(body.response_format, "b64_json");
          return new Response(
            JSON.stringify({
              data: [{ b64_json: TINY_PNG_B64, mime_type: "image/png" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      },
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.model, GROK_IMAGINE_MODEL);
      assert.equal(result.images.length, 1);
      assert.match(result.images[0]!.dataUrl, /^data:image\/png;base64,/);
    }
  });

  it("downloads URL responses into data URLs", async () => {
    const png = Buffer.from(TINY_PNG_B64, "base64");
    const result = await generateImagineImages(
      { prompt: "via url", responseFormat: "url" },
      {
        skipSpendControls: true,
        apiKey: "test-key",
        lookup: async () => ["8.8.8.8"],
        fetchImpl: async (url) => {
          if (String(url).includes("images/generations")) {
            return new Response(JSON.stringify({ data: [{ url: "https://cdn.example/gen.png" }] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
        },
      },
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.match(result.images[0]!.dataUrl, /^data:image\/png;base64,/);
      assert.equal(result.images[0]!.sourceUrl, "https://cdn.example/gen.png");
    }
  });

  it("surfaces API errors without inventing images", async () => {
    const result = await generateImagineImages(
      { prompt: "denied" },
      {
        skipSpendControls: true,
        apiKey: "test-key",
        fetchImpl: async () =>
          new Response(JSON.stringify({ error: "Access to the image endpoint is denied." }), {
            status: 403,
            headers: { "content-type": "application/json" },
          }),
      },
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 403);
      assert.match(result.error, /refused|auth|permission/i);
    }
  });
});

describe("editImagineImage", () => {
  it("posts image_url JSON to the edits endpoint and maps b64", async () => {
    const { editImagineImage, XAI_IMAGES_EDITS_URL } = await import("./imagine.ts");
    const tiny =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const input = `data:image/png;base64,${tiny}`;
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const result = await editImagineImage(
      { prompt: "make it blue", imageDataUrl: input },
      {
        skipSpendControls: true,
        apiKey: "test-key",
        fetchImpl: async (url, init) => {
          seenUrl = String(url);
          seenBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return new Response(JSON.stringify({ data: [{ b64_json: tiny, mime_type: "image/png" }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
    );
    assert.equal(seenUrl, XAI_IMAGES_EDITS_URL);
    assert.equal(seenBody.image_url, input);
    assert.equal(seenBody.response_format, "b64_json");
    assert.equal(result.ok, true);
    if (result.ok) assert.match(result.images[0]!.dataUrl, /^data:image\/png;base64,/);
  });

  it("rejects edits without an image data URL", async () => {
    const { editImagineImage } = await import("./imagine.ts");
    const result = await editImagineImage(
      { prompt: "blue", imageDataUrl: "https://example.com/a.png" },
      { skipSpendControls: true, apiKey: "test-key", fetchImpl: async () => new Response("{}") },
    );
    assert.equal(result.ok, false);
  });
});

describe("multi-image editImagineImage", () => {
  it("sends image_urls when multiple inputs are provided", async () => {
    const { editImagineImage, collectEditImageUrls } = await import("./imagine.ts");
    const a = "data:image/png;base64,aaa";
    const b = "data:image/png;base64,bbb";
    assert.deepEqual(collectEditImageUrls({ prompt: "x", imageDataUrls: [a, b] }), [a, b]);
    let seen: Record<string, unknown> = {};
    const result = await editImagineImage(
      { prompt: "combine", imageDataUrls: [a, b] },
      {
        skipSpendControls: true,
        apiKey: "test-key",
        fetchImpl: async (_url, init) => {
          seen = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              data: [{ b64_json: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", mime_type: "image/png" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      },
    );
    assert.deepEqual(seen.image_urls, [a, b]);
    assert.equal(seen.image_url, undefined);
    assert.equal(result.ok, true);
  });
});

describe("resolveImagineModel", () => {
  it("accepts the quality model id from the live catalog", async () => {
    const { GROK_IMAGINE_MODEL, GROK_IMAGINE_QUALITY_MODEL, resolveImagineModel } = await import("./imagine-shared.ts");
    assert.equal(resolveImagineModel(GROK_IMAGINE_QUALITY_MODEL), GROK_IMAGINE_QUALITY_MODEL);
    assert.equal(resolveImagineModel("nope"), GROK_IMAGINE_MODEL);
  });
});

describe("adversarial: imagine download SSRF", () => {
  it("refuses private URL downloads even when the API returns them", async () => {
    const tiny = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const result = await generateImagineImages(
      { prompt: "ssrf", n: 1, responseFormat: "url" },
      {
        skipSpendControls: true,
        apiKey: "test-key",
        fetchImpl: async (input, _init) => {
          if (String(input).includes("/images/generations")) {
            return new Response(JSON.stringify({ data: [{ url: "https://127.0.0.1/secret.png" }] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          // Should never be reached for 127.0.0.1
          return new Response(tiny, { status: 200, headers: { "content-type": "image/png" } });
        },
      },
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /unsafe|refus/i);
  });
});

describe("imagine circuit breaker", () => {
  it("cancels oversized generation/edit JSON and preserves HTTP outage classification", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    const circuits = new CircuitRegistry({ failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:img-size:media:imagine";
    const generatedReply = oversizedImagineResponse(200);
    const generated = await generateImagineImages({ prompt: "a red circle", n: 1 }, {
      skipSpendControls: true, apiKey: "k", circuits, circuitKey: key,
      fetchImpl: async () => generatedReply.response,
    });
    assert.equal(generated.ok, false);
    if (!generated.ok) assert.match(generated.error, /response exceeded the supported size/i);
    assert.equal(generatedReply.reads, 2);
    assert.equal(generatedReply.canceled, true);
    assert.equal(circuits.snapshot(key)?.state, "closed", "an oversized 2xx is an answered shape defect");

    const image = `data:image/png;base64,${TINY_PNG_B64}`;
    const failedReply = oversizedImagineResponse(503);
    const edited = await editImagineImage({ prompt: "make it blue", imageDataUrl: image }, {
      skipSpendControls: true, apiKey: "k", circuits, circuitKey: key,
      fetchImpl: async () => failedReply.response,
    });
    assert.equal(edited.ok, false);
    if (!edited.ok) assert.equal(edited.status, 503);
    assert.equal(failedReply.reads, 2);
    assert.equal(failedReply.canceled, true);
    assert.equal(circuits.snapshot(key)?.state, "open", "an oversized 503 still counts as an outage");
  });

  it("refuses without calling xAI while the owner breaker is open, and closes on a healthy generation", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    let clock = 8_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    let calls = 0;
    const failing = (async () => { calls += 1; return new Response(JSON.stringify({ error: "down" }), { status: 503, headers: { "content-type": "application/json" } }); }) as typeof fetch;
    for (let i = 0; i < 2; i += 1) {
      const failed = await generateImagineImages({ prompt: "a red circle", n: 1 }, { skipSpendControls: true, apiKey: "k", fetchImpl: failing, circuits, circuitKey: "owner:img-owner:media:imagine" });
      assert.equal(failed.ok, false);
    }
    assert.equal(circuits.snapshot("owner:img-owner:media:imagine")?.state, "open");
    const before = calls;
    const paused = await generateImagineImages({ prompt: "a red circle", n: 1 }, { skipSpendControls: true, apiKey: "k", fetchImpl: failing, circuits, circuitKey: "owner:img-owner:media:imagine" });
    assert.equal(paused.ok, false);
    if (!paused.ok) assert.match(paused.error, /paused after repeated upstream failures/);
    assert.equal(calls, before, "no xAI request while the breaker is open");
    clock += 6_000;
    const healthy = await generateImagineImages({ prompt: "a red circle", n: 1 }, {
      skipSpendControls: true, apiKey: "k", circuits, circuitKey: "owner:img-owner:media:imagine",
      fetchImpl: (async () => new Response(JSON.stringify({ data: [{ b64_json: "iVBORw0KGgo=", mime_type: "image/png" }] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch,
    });
    assert.equal(healthy.ok, true);
    assert.equal(circuits.snapshot("owner:img-owner:media:imagine")?.state, "closed");
  });
});

describe("imagine trial resolution on non-outage answers", () => {
  it("closes a half-open generate lease on an unreadable 2xx, an empty image list and a pre-dispatch reservation refusal", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    let clock = 9_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:img-trial:media:imagine";
    const opts = { skipSpendControls: true, apiKey: "k", circuits, circuitKey: key } as const;
    const fail = () => generateImagineImages({ prompt: "a red circle", n: 1 }, { ...opts, fetchImpl: (async () => new Response(JSON.stringify({ error: "down" }), { status: 503 })) as typeof fetch });
    await fail();
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const unreadable = await generateImagineImages({ prompt: "a red circle", n: 1 }, { ...opts, fetchImpl: (async () => new Response("not json", { status: 200 })) as typeof fetch });
    assert.equal(unreadable.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "an unreadable 2xx body is not an outage");
    await fail();
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const empty = await generateImagineImages({ prompt: "a red circle", n: 1 }, { ...opts, fetchImpl: (async () => Response.json({ data: [] })) as typeof fetch });
    assert.equal(empty.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed");
    await fail();
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const refused = await generateImagineImages({ prompt: "a red circle", n: 1 }, {
      apiKey: "k", circuits, circuitKey: key,
      meter: { ownerId: "img-trial" },
      reserveDispatch: async () => ({ ok: false as const, error: "budget exhausted", status: 429 }),
      settleDispatch: async (_owner: string, _id: string | undefined, _receipt: unknown) => undefined,
    });
    assert.equal(refused.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a pre-dispatch reservation guard released the lease");
  });

  it("closes a half-open edit lease on an unreadable 2xx body", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    let clock = 9_500_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:img-edit-trial:media:imagine";
    const opts = { skipSpendControls: true, apiKey: "k", circuits, circuitKey: key } as const;
    const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    await editImagineImage({ prompt: "edit", imageDataUrl: image }, { ...opts, fetchImpl: (async () => new Response("{}", { status: 503 })) as typeof fetch });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const unreadable = await editImagineImage({ prompt: "edit", imageDataUrl: image }, { ...opts, fetchImpl: (async () => new Response("not json", { status: 200 })) as typeof fetch });
    assert.equal(unreadable.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "an unreadable 2xx edit body is not an outage");
  });
});

describe("imagine half-open trial with a downloaded image URL", () => {
  it("releases the trial when the generated image download body breaks mid-read", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    const key = "owner:img-download:media:imagine";
    let clock = 12_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    circuits.failure(key, { status: 503 });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) return new Response(JSON.stringify({ data: [{ url: "https://cdn.example/gen.png" }] }), { status: 200, headers: { "content-type": "application/json" } });
      return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(4)); c.error(new Error("body broke")); } }), { status: 200 });
    }) as unknown as typeof fetch;
    const result = await generateImagineImages({ prompt: "a red circle", n: 1 }, {
      skipSpendControls: true, apiKey: "k", fetchImpl, circuits, circuitKey: key, lookup: async () => ["93.184.216.34"],
    });
    assert.equal(result.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a 2xx download whose body breaks is an answered malformed reply");
  });
});

describe("imagine half-open trial when the pre-dispatch budget guard throws", () => {
  it("releases the generate and edit trials when reserveDispatch throws after admission", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    const key = "owner:img-reserve-throw:media:imagine";
    let clock = 13_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const open = async () => {
      circuits.failure(key, { status: 503 });
      assert.equal(circuits.snapshot(key)?.state, "open");
      clock += 6_000;
    };
    const options = {
      meter: { ownerId: "img-reserve-throw" }, apiKey: "k", circuits, circuitKey: key,
      reserveDispatch: async () => { throw new Error("budget ledger unavailable"); },
      fetchImpl: (async () => new Response(JSON.stringify({}), { status: 500 })) as unknown as typeof fetch,
    };
    await open();
    const generated = await generateImagineImages({ prompt: "a red circle", n: 1 }, options);
    assert.equal(generated.ok, false);
    assert.match(generated.ok ? "" : generated.error, /budget could not be verified/i);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a local reservation throw releases the generate trial");
    await open();
    const edited = await editImagineImage({ prompt: "make it blue", imageDataUrls: ["data:image/png;base64,iVBORw0KGgo="] }, options);
    assert.equal(edited.ok, false);
    assert.match(edited.ok ? "" : edited.error, /budget could not be verified/i);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a local reservation throw releases the edit trial");
  });
});

describe("imagine body-read timeout", () => {
  it("records an outage when a 2xx image response body read is aborted by the deadline", async () => {
    const { CircuitRegistry } = await import("../integration-resilience.ts");
    let clock = 14_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:img-timeout:media:imagine";
    const opts = { skipSpendControls: true, apiKey: "k", circuits, circuitKey: key } as const;
    const fail = () => generateImagineImages({ prompt: "a red circle", n: 1 }, { ...opts, fetchImpl: (async () => new Response(JSON.stringify({ error: "down" }), { status: 503 })) as typeof fetch });
    const timedOut = (async () => ({
      ok: true, status: 200, headers: new Headers({ "x-request-id": "req-timeout" }),
      json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    })) as unknown as typeof fetch;
    await fail();
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const generated = await generateImagineImages({ prompt: "a red circle", n: 1 }, { ...opts, fetchImpl: timedOut });
    assert.equal(generated.ok, false);
    assert.match(generated.ok ? "" : generated.error, /timed out/);
    assert.equal(circuits.snapshot(key)?.state, "open", "a generate body-read timeout must stay an outage");
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    const generateController = new AbortController();
    const normalizedGenerate = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => {
        generateController.abort(new DOMException("The operation timed out", "TimeoutError"));
        throw new TypeError("The operation was aborted");
      },
    })) as unknown as typeof fetch;
    const normalizedGenerated = await generateImagineImages({ prompt: "a red circle", n: 1 }, { ...opts, fetchImpl: normalizedGenerate, signal: generateController.signal });
    assert.equal(normalizedGenerated.ok, false);
    assert.match(normalizedGenerated.ok ? "" : normalizedGenerated.error, /timed out/i);
    assert.equal(circuits.snapshot(key)?.state, "open", "normalized generation timeout must reopen its trial");
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    await fail();
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    const edited = await editImagineImage({ prompt: "make it blue", imageDataUrls: [`data:image/png;base64,${TINY_PNG_B64}`] }, { ...opts, fetchImpl: timedOut });
    assert.equal(edited.ok, false);
    assert.match(edited.ok ? "" : edited.error, /timed out/);
    assert.equal(circuits.snapshot(key)?.state, "open", "an edit body-read timeout must stay an outage");
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    const editController = new AbortController();
    const normalizedEdit = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => {
        editController.abort(new DOMException("The operation timed out", "TimeoutError"));
        throw new TypeError("The operation was aborted");
      },
    })) as unknown as typeof fetch;
    const normalizedEdited = await editImagineImage({ prompt: "make it blue", imageDataUrls: [`data:image/png;base64,${TINY_PNG_B64}`] }, { ...opts, fetchImpl: normalizedEdit, signal: editController.signal });
    assert.equal(normalizedEdited.ok, false);
    assert.match(normalizedEdited.ok ? "" : normalizedEdited.error, /timed out/i);
    assert.equal(circuits.snapshot(key)?.state, "open", "normalized edit timeout must reopen its trial");
  });
});
