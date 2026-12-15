import assert from "node:assert/strict";
import test from "node:test";
import { verifyEnvelope } from "./provider-brain.ts";
import { ProviderWebSocketTransport, type ProviderSocket, type ProviderSocketEvent } from "./provider-brain-transport.ts";

class FakeSocket implements ProviderSocket {
  readyState = 0;
  sent: string[] = [];
  listeners = new Map<string, Set<(event: ProviderSocketEvent) => void>>();
  addEventListener(type: string, listener: (event: ProviderSocketEvent) => void) { const set = this.listeners.get(type) ?? new Set(); set.add(listener); this.listeners.set(type, set); }
  removeEventListener(type: string, listener: (event: ProviderSocketEvent) => void) { this.listeners.get(type)?.delete(listener); }
  send(data: string) { this.sent.push(data); }
  close() { this.readyState = 3; }
  emit(type: ProviderSocketEvent["type"], data?: unknown) { if (type === "open") this.readyState = 1; for (const listener of this.listeners.get(type) ?? []) listener({ type, data }); }
}

test("provider WebSocket transport rotates device token, signs tasks, and prioritizes kill envelopes", async () => {
  const sockets: FakeSocket[] = [];
  const secret = new Uint8Array(32).fill(7);
  let rotations = 0;
  const transport = new ProviderWebSocketTransport({
    url: "wss://executor.example.test/bridge",
    socketFactory: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
    tokenRotator: { rotate: async () => `rotated-${++rotations}` },
    sharedSecret: secret,
  });
  const connecting = transport.connect();
  await Promise.resolve();
  sockets[0].emit("open");
  await connecting;
  assert.equal(rotations, 1);
  assert.equal(JSON.parse(sockets[0].sent[0]).type, "authenticate");
  const task = { ownerId: "owner", id: "task-1", providerId: "openai", taskType: "read", prompt: "hello", riskTier: "low" as const, sessionId: "s", policyVersion: 1 };
  const envelope = transport.sendTask(task, "cap-snapshot-1");
  assert.equal(verifyEnvelope(envelope, secret), true);
  assert.equal(JSON.parse(sockets[0].sent[1]).type, "envelope");
  const kill = transport.sendKill("task-1", "openai", 1, "cap-snapshot-1");
  assert.equal(verifyEnvelope(kill, secret), true);
  assert.equal(JSON.parse(sockets[0].sent[2]).priority, "immediate");
  transport.close();
});

test("provider transport requires TLS, encrypts vault-delta payloads, and replays unacknowledged envelopes", async () => {
  assert.throws(() => new ProviderWebSocketTransport({
    url: "ws://remote.example.test", socketFactory: () => new FakeSocket(),
    tokenRotator: { rotate: async () => "token" }, sharedSecret: new Uint8Array(32),
  }), /WSS/);
  const sockets: FakeSocket[] = [];
  const transport = new ProviderWebSocketTransport({
    url: "wss://executor.example.test",
    socketFactory: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
    tokenRotator: { rotate: async () => "rotated" },
    sharedSecret: new Uint8Array(32).fill(3),
  });
  const first = transport.connect(); await Promise.resolve(); sockets[0].emit("open"); await first;
  const delta = transport.sendVaultDelta({
    taskId: "vault-1", providerId: "openai", policyVersion: 1, capabilityMapSnapshotId: "cap-1",
    delta: { algorithm: "aes-256-gcm", version: 1, iv: "iv", ciphertext: "cipher", tag: "tag", sequence: 1 },
  });
  assert.equal(delta.kind, "vault-delta");
  assert.throws(() => transport.sendVaultDelta({
    taskId: "vault-2", providerId: "openai", policyVersion: 1, capabilityMapSnapshotId: "cap-1",
    delta: { algorithm: "aes-256-gcm", version: 1, iv: "iv", ciphertext: "cipher", tag: "tag", sequence: 1 },
  }), /next transport sequence/);
  sockets[0].emit("message", JSON.stringify({ type: "ack", sequence: 0 }));
  transport.close();
  const reconnect = transport.connect(); await Promise.resolve(); sockets[1].emit("open"); await reconnect;
  assert.equal(JSON.parse(sockets[1].sent[0]).type, "authenticate");
  assert.equal(JSON.parse(sockets[1].sent[1]).envelope.sequence, 1);
  transport.close();
});
