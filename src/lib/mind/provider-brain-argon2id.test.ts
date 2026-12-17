import assert from "node:assert/strict";
import test from "node:test";
import { productionArgon2idEngine } from "./provider-brain-argon2id.ts";

test("production Argon2id engine derives the configured 256-bit backup key", async () => {
  const key = await productionArgon2idEngine.deriveKey(
    "fixture-backup-passphrase",
    new Uint8Array(16).fill(7),
    { algorithm: "argon2id", iterations: 21, memoryKiB: 65_536, parallelism: 1, keyLength: 32 },
  );
  assert.equal(key.byteLength, 32);
  assert.ok(key.some(byte => byte !== 0));
});

test("production Argon2id engine rejects non-blueprint parameters and weak input", async () => {
  await assert.rejects(
    productionArgon2idEngine.deriveKey("fixture-backup-passphrase", new Uint8Array(16), { algorithm: "argon2id", iterations: 2, memoryKiB: 65_536, parallelism: 1, keyLength: 32 } as never),
    /Unsupported provider backup KDF parameters/,
  );
  await assert.rejects(
    productionArgon2idEngine.deriveKey("short", new Uint8Array(16), { algorithm: "argon2id", iterations: 21, memoryKiB: 65_536, parallelism: 1, keyLength: 32 }),
    /at least 12 UTF-8 bytes/,
  );
});
