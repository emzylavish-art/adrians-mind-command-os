import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { notificationTransports, parseDeviceSubscription } from "./notification-transports.server.ts";

function makeValidSubscription(endpoint = "https://fcm.googleapis.com/fcm/send/abc123") {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint,
    keys: {
      auth: randomBytes(16).toString("base64url"),
      p256dh: ecdh.getPublicKey().toString("base64url"),
    },
  };
}

describe("notification-transports.server SSRF and secret boundaries", () => {
  it("accepts approved HTTPS push services with valid P-256 keys", () => {
    const sub = makeValidSubscription();
    const parsed = parseDeviceSubscription(sub);
    assert.ok(parsed);
    assert.equal(parsed.endpoint, sub.endpoint);
  });

  it("blocks non-allowlisted hosts, plain HTTP, ports, embedded credentials, and root paths", () => {
    assert.equal(parseDeviceSubscription(makeValidSubscription("https://evil.example/push/123")), null);
    assert.equal(parseDeviceSubscription(makeValidSubscription("http://fcm.googleapis.com/fcm/send/123")), null);
    assert.equal(parseDeviceSubscription(makeValidSubscription("https://fcm.googleapis.com:8443/fcm/send/123")), null);
    assert.equal(parseDeviceSubscription(makeValidSubscription("https://user:pass@fcm.googleapis.com/fcm/send/123")), null);
    assert.equal(parseDeviceSubscription(makeValidSubscription("https://fcm.googleapis.com/")), null);
  });

  it("never leaks workspace text in concealed email notifications and classifies outcomes honestly", async () => {
    let sentBody = "";
    const transports = notificationTransports({
      MIND_NOTIFICATION_EMAIL_FROM: "alerts@example.com",
      MIND_NOTIFICATION_EMAIL_KEY: "test-key",
    }, async (_url, init) => {
      sentBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
    });
    assert.ok(transports.email);
    const outcome = await transports.email.send("owner@example.com", "idem-1");
    assert.equal(outcome, "accepted");
    assert.match(sentBody, /Open Alerts in Adrian/);
  });
});

describe("notification transport circuit breakers", () => {
  it("stops calling Resend and push services while their breaker is open, then recovers", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const { NOTIFICATION_EMAIL_CIRCUIT_KEY, NOTIFICATION_PUSH_CIRCUIT_KEY } = await import("./notification-transports.server.ts");
    let clock = 3_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    let emailCalls = 0;
    const failing = async () => { emailCalls += 1; return new Response("down", { status: 503 }); };
    const env = { MIND_NOTIFICATION_EMAIL_FROM: "alerts@example.com", MIND_NOTIFICATION_EMAIL_KEY: "k" };
    const transports = notificationTransports(env, failing as typeof fetch, circuits);
    assert.ok(transports.email);
    for (let i = 0; i < 2; i += 1) {
      assert.equal(await transports.email!.send("owner@example.com", "idem-" + i), "unknown");
    }
    assert.equal(circuits.snapshot(NOTIFICATION_EMAIL_CIRCUIT_KEY)?.state, "open");
    const before = emailCalls;
    assert.equal(await transports.email!.send("owner@example.com", "idem-3"), "unknown");
    assert.equal(emailCalls, before, "no Resend request while open");
    // Push has its own key and stays closed while email is open.
    assert.equal(circuits.snapshot(NOTIFICATION_PUSH_CIRCUIT_KEY), undefined);
    // Cooldown elapses; a healthy send closes the email breaker.
    clock += 6_000;
    const healthy = notificationTransports(env, (async () => new Response(JSON.stringify({ id: "email_1" }), { status: 200 })) as typeof fetch, circuits);
    assert.equal(await healthy.email!.send("owner@example.com", "idem-4"), "accepted");
    assert.equal(circuits.snapshot(NOTIFICATION_EMAIL_CIRCUIT_KEY)?.state, "closed");
  });

  it("resolves half-open notification trials on a client refusal and on a receipt-less 2xx", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const { NOTIFICATION_EMAIL_CIRCUIT_KEY } = await import("./notification-transports.server.ts");
    let clock = 6_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const env = { MIND_NOTIFICATION_EMAIL_FROM: "alerts@example.com", MIND_NOTIFICATION_EMAIL_KEY: "k" };
    const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    const send = (status: number, body: unknown) => notificationTransports(env, reply(status, body), circuits).email!.send("owner@example.com", "idem-x");
    assert.equal(await send(503, {}), "unknown");
    assert.equal(circuits.snapshot(NOTIFICATION_EMAIL_CIRCUIT_KEY)?.state, "open");
    clock += 5_000;
    // A 422 refusal is a live Resend answer, not an outage.
    await send(422, {});
    assert.equal(circuits.snapshot(NOTIFICATION_EMAIL_CIRCUIT_KEY)?.state, "closed");
    assert.equal(await send(503, {}), "unknown");
    clock += 5_000;
    // A 2xx without a receipt id still means Resend answered.
    assert.equal(await send(200, {}), "unknown");
    assert.equal(circuits.snapshot(NOTIFICATION_EMAIL_CIRCUIT_KEY)?.state, "closed");
  });
});

describe("notification transport body-read timeout", () => {
  it("records an outage when the Resend 2xx receipt read is aborted by the deadline", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const { NOTIFICATION_EMAIL_CIRCUIT_KEY } = await import("./notification-transports.server.ts");
    let clock = 7_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const env = { MIND_NOTIFICATION_EMAIL_FROM: "alerts@example.com", MIND_NOTIFICATION_EMAIL_KEY: "k" };
    const failing = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    const timedOut = (async () => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); },
    })) as unknown as typeof fetch;
    assert.equal(await notificationTransports(env, failing, circuits).email!.send("owner@example.com", "idem-a"), "unknown");
    assert.equal(circuits.snapshot(NOTIFICATION_EMAIL_CIRCUIT_KEY)?.state, "open");
    clock += 5_000;
    assert.equal(await notificationTransports(env, timedOut, circuits).email!.send("owner@example.com", "idem-b"), "unknown");
    assert.equal(circuits.snapshot(NOTIFICATION_EMAIL_CIRCUIT_KEY)?.state, "open", "a receipt body-read timeout must stay an outage");
  });
});
