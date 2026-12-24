import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CircuitRegistry } from "../mind/integration-resilience.ts";

// The module is plain TS; import with a fixed deterministic registry per test.
import { sendAccountMail, ACCOUNT_MAIL_CIRCUIT_KEY } from "./account-mail.server.ts";

const config = { origin: "https://app.example.com", from: "Adrian <no-reply@example.com>", key: "re_test" };

function response(status: number, body: unknown = { id: "email_1" }) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe("account mail circuit breaker", () => {
  it("keeps password-reset tokens in the fragment so browsers do not send them in the URL request", async () => {
    const payloads: Record<string, unknown>[] = [];
    const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
      payloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return response(200);
    }) as typeof fetch;
    const token = "R".repeat(32);
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", token, { fetch: fetcher, circuits: new CircuitRegistry() }), true);
    const text = String(payloads[0]?.text ?? "");
    const link = text.split(/\s+/).find(part => part.startsWith("https://app.example.com/login?"));
    assert.ok(link);
    const url = new URL(link!);
    assert.equal(url.pathname, "/login");
    assert.equal(url.searchParams.get("recover"), "1");
    assert.equal(url.searchParams.has("reset"), false);
    assert.equal(new URLSearchParams(url.hash.slice(1)).get("reset"), token);
  });

  it("builds email-verification links from the configured origin and fixed callback", async () => {
    const payloads: Record<string, unknown>[] = [];
    const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
      payloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return response(200);
    }) as typeof fetch;
    const token = "verify-token-fixture";
    assert.equal(await sendAccountMail(config, "verify", "o@example.com", token, { fetch: fetcher, circuits: new CircuitRegistry() }), true);
    const text = String(payloads[0]?.text ?? "");
    const link = text.split(/\s+/).find(part => part.startsWith("https://app.example.com/api/auth/verify-email?"));
    assert.ok(link);
    const url = new URL(link!);
    assert.equal(url.searchParams.get("token"), token);
    assert.equal(url.searchParams.get("callbackURL"), "https://app.example.com/?section=settings&pane=sessions");
  });

  it("records a 429/5xx failure and pauses sends without calling Resend while open", async () => {
    const circuits = new CircuitRegistry({ failureThreshold: 3, cooldownMs: 30_000 });
    let calls = 0;
    const failing = (async () => { calls += 1; return response(503); }) as unknown as typeof fetch;

    for (let i = 0; i < 3; i += 1) {
      assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-" + i, { fetch: failing, circuits }), false);
    }
    assert.equal(calls, 3);
    assert.equal(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.state, "open");

    // An open breaker refuses without contacting the provider.
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-open", { fetch: failing, circuits }), false);
    assert.equal(calls, 3);
  });

  it("a successful send closes the circuit; a 4xx refusal is not counted as an outage and its body is canceled", async () => {
    const circuits = new CircuitRegistry({ failureThreshold: 2, cooldownMs: 30_000 });
    const ok = (async () => response(200)) as unknown as typeof fetch;
    assert.equal(await sendAccountMail(config, "verify", "o@example.com", "tok-ok", { fetch: ok, circuits }), true);
    assert.equal(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.consecutiveFailures, 0);

    let canceled = false;
    const refusal = new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode("refusal details")); },
      cancel() { canceled = true; },
    }), { status: 422 });
    const bad = (async () => refusal) as unknown as typeof fetch;
    assert.equal(await sendAccountMail(config, "verify", "o@example.com", "tok-bad", { fetch: bad, circuits }), false);
    assert.equal(canceled, true, "unread refusal response body is canceled");
    assert.equal(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.state, "closed");
  });

  it("a 422 refusal and a receipt-less 2xx both release a half-open trial lease", async () => {
    let clock = 2_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const failing = (async () => response(503)) as unknown as typeof fetch;
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-1", { fetch: failing, circuits }), false);
    assert.equal(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.state, "open");
    clock += 6_000;
    const refused = (async () => response(422, {})) as unknown as typeof fetch;
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-2", { fetch: refused, circuits }), false);
    assert.equal(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.state, "closed", "a 422 refusal is an answer, not an outage");
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-3", { fetch: failing, circuits }), false);
    assert.equal(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.state, "open");
    clock += 6_000;
    const receiptless = (async () => response(200, {})) as unknown as typeof fetch;
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-4", { fetch: receiptless, circuits }), false);
    assert.equal(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.state, "closed", "a receipt-less 2xx still means Resend answered");
  });

  it("an oversized 2xx receipt is rejected within a bound and still releases a half-open trial", async () => {
    let clock = 4_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const failing = (async () => response(503)) as unknown as typeof fetch;
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-size-a", { fetch: failing, circuits }), false);
    clock = Date.parse(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.openUntil ?? "") + 1;
    const oversized = (async () => new Response("x".repeat(20_000), { status: 200 })) as unknown as typeof fetch;
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-size-b", { fetch: oversized, circuits }), false);
    assert.equal(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.state, "closed", "a 2xx response is answered even when its receipt is unusable");
  });

  it("cancels a receipt whose declared content length exceeds the bound before reading its stream", async () => {
    let clock = 5_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const failing = (async () => response(503)) as unknown as typeof fetch;
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-header-a", { fetch: failing, circuits }), false);
    clock = Date.parse(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.openUntil ?? "") + 1;

    let canceled = false;
    let readerRequests = 0;
    const oversized = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-length": "16385" }),
      body: {
        cancel: async () => { canceled = true; },
        getReader: () => { readerRequests += 1; return { read: async () => ({ done: true }), cancel: async () => undefined, releaseLock() {} }; },
      },
    } as unknown as Response;
    const fetcher = (async () => oversized) as unknown as typeof fetch;
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-header-b", { fetch: fetcher, circuits }), false);
    assert.equal(canceled, true);
    assert.equal(readerRequests, 0, "declared oversized response is rejected before acquiring a stream reader");
    assert.equal(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.state, "closed", "a 2xx answer releases the half-open lease");
  });

  it("a 2xx whose body breaks mid-read releases a half-open trial without recording an outage", async () => {
    let clock = 3_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const failing = (async () => response(503)) as unknown as typeof fetch;
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-a", { fetch: failing, circuits }), false);
    assert.equal(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.state, "open");
    clock = Date.parse(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.openUntil ?? "") + 1;
    const broken = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => { throw new TypeError("body stream broke"); },
    })) as unknown as typeof fetch;
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-b", { fetch: broken, circuits }), false);
    assert.equal(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.state, "closed", "a broken 2xx body is not an outage");
  });

  it("a 2xx body-read timeout reopens the half-open trial as an outage", async () => {
    let clock = 4_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const failing = (async () => response(503)) as unknown as typeof fetch;
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-timeout-a", { fetch: failing, circuits }), false);
    assert.equal(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.state, "open");
    clock = Date.parse(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.openUntil ?? "") + 1;
    const timedOut = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    })) as unknown as typeof fetch;
    assert.equal(await sendAccountMail(config, "reset", "o@example.com", "tok-timeout-b", { fetch: timedOut, circuits }), false);
    assert.equal(circuits.snapshot(ACCOUNT_MAIL_CIRCUIT_KEY)?.state, "open", "receipt body timeout is an outage, not a successful trial");
  });

});
