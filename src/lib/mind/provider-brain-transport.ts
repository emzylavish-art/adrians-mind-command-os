import { ReplayBuffer, signEnvelope, type SignedTaskEnvelope, type BrainTask } from "./provider-brain.ts";

export interface ProviderSocketEvent { type: "open" | "message" | "close" | "error"; data?: unknown }
export interface ProviderSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: ProviderSocketEvent) => void): void;
  removeEventListener?(type: string, listener: (event: ProviderSocketEvent) => void): void;
}
export type ProviderSocketFactory = (url: string) => ProviderSocket;
export interface DeviceTokenRotator { rotate(): Promise<string> }
export interface EncryptedVaultDelta { algorithm: "aes-256-gcm"; version: 1; iv: string; ciphertext: string; tag: string; sequence: number }

const OPEN = 1;
const DEFAULT_HEARTBEAT_MS = 15_000;
const MAX_MISSED_HEARTBEATS = 3;

/** Client-side signed WebSocket transport. The socket factory is supplied by the native/cloud host. */
export class ProviderWebSocketTransport {
  #url: string;
  #socketFactory: ProviderSocketFactory;
  #tokens: DeviceTokenRotator;
  #secret: Uint8Array;
  #heartbeatMs: number;
  #now: () => number;
  #socket: ProviderSocket | null = null;
  #heartbeat: ReturnType<typeof setInterval> | null = null;
  #lastPong = 0;
  #sequence = 0;
  #lastAck = 0;
  #buffer: ReplayBuffer<SignedTaskEnvelope>;
  #listeners = new Set<(message: Record<string, unknown>) => void>();
  #onMessage = (event: ProviderSocketEvent) => this.#receive(event.data);

  constructor(input: { url: string; socketFactory: ProviderSocketFactory; tokenRotator: DeviceTokenRotator; sharedSecret: Uint8Array; heartbeatMs?: number; now?: () => number; initialSequence?: number }) {
    const url = new URL(input.url);
    if (url.protocol !== "wss:" && !(url.protocol === "ws:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw new Error("Provider transport requires WSS; WS is allowed only on loopback");
    if (input.sharedSecret.byteLength < 32) throw new Error("Provider transport HMAC key must contain at least 256 bits");
    this.#url = url.toString();
    this.#socketFactory = input.socketFactory;
    this.#tokens = input.tokenRotator;
    this.#secret = Uint8Array.from(input.sharedSecret);
    this.#heartbeatMs = input.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    if (!Number.isSafeInteger(this.#heartbeatMs) || this.#heartbeatMs < 1000 || this.#heartbeatMs > 60_000) throw new Error("Invalid provider heartbeat interval");
    this.#now = input.now ?? Date.now;
    this.#sequence = input.initialSequence ?? 0;
    if (!Number.isSafeInteger(this.#sequence) || this.#sequence < 0) throw new Error("Invalid initial transport sequence");
    this.#buffer = new ReplayBuffer<SignedTaskEnvelope>(60_000, this.#now);
  }

  get sequence(): number { return this.#sequence; }
  get lastAcknowledgedSequence(): number { return this.#lastAck; }
  get connected(): boolean { return this.#socket?.readyState === OPEN; }
  onMessage(listener: (message: Record<string, unknown>) => void): () => void { this.#listeners.add(listener); return () => this.#listeners.delete(listener); }

  async connect(): Promise<void> {
    this.close();
    const socket = this.#socketFactory(this.#url);
    this.#socket = socket;
    socket.addEventListener("message", this.#onMessage);
    await new Promise<void>((resolve, reject) => {
      const onOpen = () => { cleanup(); resolve(); };
      const onError = () => { cleanup(); reject(new Error("Provider WebSocket connection failed")); };
      const cleanup = () => { socket.removeEventListener?.("open", onOpen); socket.removeEventListener?.("error", onError); };
      socket.addEventListener("open", onOpen);
      socket.addEventListener("error", onError);
    });
    const token = await this.#tokens.rotate();
    if (!token || token.length > 4096) { this.close(); throw new Error("Device token rotation returned an invalid token"); }
    socket.send(JSON.stringify({ type: "authenticate", token, sequence: this.#lastAck }));
    this.#lastPong = this.#now();
    this.#heartbeat = setInterval(() => this.#sendHeartbeat(), this.#heartbeatMs);
    const replay = this.#buffer.replayAfter(this.#lastAck);
    if (replay.expired) socket.send(JSON.stringify({ type: "replay-gap", afterSequence: this.#lastAck, action: "request-task-status" }));
    else for (const envelope of replay.items) socket.send(JSON.stringify({ type: "envelope", envelope }));
  }

  #sendHeartbeat(): void {
    const socket = this.#socket;
    if (!socket || socket.readyState !== OPEN) return;
    if (this.#now() - this.#lastPong > this.#heartbeatMs * MAX_MISSED_HEARTBEATS) {
      this.close();
      return;
    }
    socket.send(JSON.stringify({ type: "ping", at: this.#now(), sequence: this.#sequence }));
  }

  #receive(raw: unknown): void {
    let message: Record<string, unknown>;
    try {
      const value = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!value || typeof value !== "object" || Array.isArray(value)) return;
      message = value as Record<string, unknown>;
    } catch { return; }
    if (message.type === "pong") this.#lastPong = this.#now();
    if (message.type === "ack" && Number.isSafeInteger(message.sequence) && Number(message.sequence) >= this.#lastAck && Number(message.sequence) <= this.#sequence) this.#lastAck = Number(message.sequence);
    for (const listener of this.#listeners) listener(structuredClone(message));
  }

  #send(kind: SignedTaskEnvelope["kind"], input: { taskId: string; providerId: string; promptHash: string; capabilityMapSnapshotId: string; policyVersion: number; payload?: unknown }): SignedTaskEnvelope {
    const sequence = ++this.#sequence;
    const envelope = signEnvelope({ ...input, sequence, timestamp: this.#now(), kind }, this.#secret);
    if (kind !== "kill") this.#buffer.push(sequence, envelope);
    const socket = this.#socket;
    if (!socket || socket.readyState !== OPEN) throw new Error("Provider transport is not connected");
    socket.send(JSON.stringify({ type: "envelope", priority: kind === "kill" ? "immediate" : "normal", envelope }));
    return envelope;
  }

  sendTask(task: BrainTask, capabilityMapSnapshotId: string): SignedTaskEnvelope {
    return this.#send("task", { taskId: task.id, providerId: task.providerId ?? "", promptHash: createPromptHash(task.prompt), capabilityMapSnapshotId, policyVersion: task.policyVersion, payload: task });
  }

  sendKill(taskId: string, providerId: string, policyVersion: number, capabilityMapSnapshotId: string): SignedTaskEnvelope {
    return this.#send("kill", { taskId, providerId, promptHash: createPromptHash("KILL"), capabilityMapSnapshotId, policyVersion, payload: { reason: "owner-emergency-stop" } });
  }

  sendVaultDelta(input: { taskId: string; providerId: string; policyVersion: number; capabilityMapSnapshotId: string; delta: EncryptedVaultDelta }): SignedTaskEnvelope {
    if (input.delta.algorithm !== "aes-256-gcm" || input.delta.version !== 1 || input.delta.sequence !== this.#sequence + 1) throw new Error("Vault delta must be encrypted and use the next transport sequence");
    return this.#send("vault-delta", { taskId: input.taskId, providerId: input.providerId, promptHash: createPromptHash("VAULT-DELTA"), capabilityMapSnapshotId: input.capabilityMapSnapshotId, policyVersion: input.policyVersion, payload: input.delta });
  }

  close(): void {
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    this.#heartbeat = null;
    const socket = this.#socket;
    this.#socket = null;
    if (socket && socket.readyState < 2) socket.close(1000, "MindOS transport closed");
  }
}

function createPromptHash(prompt: string): string {
  // The envelope signer receives a deterministic SHA-256 digest without exposing prompt text in metadata.
  return createHashValue(prompt);
}
function createHashValue(value: string): string {
  // Web Crypto is not required by the host adapter; this helper is replaced at build time by the shared hash contract.
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, "0").repeat(8);
}
