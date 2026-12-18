import { argon2idAsync } from "@noble/hashes/argon2.js";
import type { Argon2idEngine } from "./provider-brain.ts";

const PARAMETERS = {
  algorithm: "argon2id",
  iterations: 21,
  memoryKiB: 65_536,
  parallelism: 1,
  keyLength: 32,
} as const;

/** Production Argon2id engine for the blueprint's exact backup KDF profile. */
export const productionArgon2idEngine: Argon2idEngine = {
  async deriveKey(passphrase, salt, options) {
    if (
      options.algorithm !== PARAMETERS.algorithm ||
      options.iterations !== PARAMETERS.iterations ||
      options.memoryKiB !== PARAMETERS.memoryKiB ||
      options.parallelism !== PARAMETERS.parallelism ||
      options.keyLength !== PARAMETERS.keyLength
    ) throw new Error("Unsupported provider backup KDF parameters");
    if (new TextEncoder().encode(passphrase).byteLength < 12) throw new Error("Backup passphrase must contain at least 12 UTF-8 bytes");
    if (salt.byteLength !== 16) throw new Error("Provider backup salt must be exactly 16 bytes");
    const derived = await argon2idAsync(new TextEncoder().encode(passphrase), salt, {
      t: PARAMETERS.iterations,
      m: PARAMETERS.memoryKiB,
      p: PARAMETERS.parallelism,
      dkLen: PARAMETERS.keyLength,
      maxmem: 96 * 1024 * 1024,
    });
    if (derived.byteLength !== PARAMETERS.keyLength) throw new Error("Argon2id returned an invalid key length");
    return new Uint8Array(derived);
  },
};
