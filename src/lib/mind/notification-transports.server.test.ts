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
