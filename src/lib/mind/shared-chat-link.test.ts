import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PENDING_SHARE_TOKEN_KEY,
  consumePendingShareToken,
  isShareToken,
  readShareTokenFromHash,
  stashPendingShareToken,
} from "./shared-chat-link.ts";

const TOKEN = "a".repeat(64);

function memoryStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    snapshot: () => Object.fromEntries(map),
  };
}

describe("shared chat link token", () => {
  it("accepts only a 64-character lowercase hex token", () => {
    assert.equal(isShareToken(TOKEN), true);
    assert.equal(isShareToken("A".repeat(64)), false);
    assert.equal(isShareToken(TOKEN.slice(0, 63)), false);
    assert.equal(isShareToken(TOKEN + "a"), false);
    assert.equal(isShareToken(null), false);
    assert.equal(isShareToken(42), false);
  });

  it("reads the token from a location hash with or without the # prefix", () => {
    assert.equal(readShareTokenFromHash(`#${TOKEN}`), TOKEN);
    assert.equal(readShareTokenFromHash(TOKEN), TOKEN);
    assert.equal(readShareTokenFromHash("#not-a-token"), null);
    assert.equal(readShareTokenFromHash(""), null);
    assert.equal(readShareTokenFromHash(`#${TOKEN}#extra`), null);
  });

  it("stashes only valid tokens for the post-login return", () => {
    const storage = memoryStorage();
    assert.equal(stashPendingShareToken(storage, TOKEN), true);
    assert.equal(storage.snapshot()[PENDING_SHARE_TOKEN_KEY], TOKEN);
    assert.equal(stashPendingShareToken(storage, "oops"), false);
    assert.equal(stashPendingShareToken(storage, TOKEN.slice(0, 10)), false);
  });

  it("consumes the handoff token exactly once and clears leftovers", () => {
    const storage = memoryStorage({ [PENDING_SHARE_TOKEN_KEY]: TOKEN });
    assert.equal(consumePendingShareToken(storage), TOKEN);
    assert.equal(consumePendingShareToken(storage), null);
    assert.equal(PENDING_SHARE_TOKEN_KEY in storage.snapshot(), false);
  });

  it("drops a malformed leftover instead of resurrecting it", () => {
    const storage = memoryStorage({ [PENDING_SHARE_TOKEN_KEY]: "stale" });
    assert.equal(consumePendingShareToken(storage), null);
    assert.equal(PENDING_SHARE_TOKEN_KEY in storage.snapshot(), false);
  });

  it("survives storage that throws", () => {
    const throwing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    assert.equal(stashPendingShareToken(throwing, TOKEN), false);
    assert.equal(consumePendingShareToken(throwing), null);
  });
});
