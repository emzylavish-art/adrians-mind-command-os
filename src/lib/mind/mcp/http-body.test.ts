import assert from "node:assert/strict";
import { test } from "node:test";
import { readCappedBody } from "./http-body.ts";

test("text-only response fallback counts UTF-8 bytes without depending on Node Buffer", async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "Buffer");
  Object.defineProperty(globalThis, "Buffer", { configurable: true, value: undefined });
  try {
    const response = {
      headers: { get: () => null },
      body: undefined,
      text: async () => "éé",
    };
    assert.deepEqual(await readCappedBody(response, 3), { ok: false });
    assert.deepEqual(await readCappedBody(response, 4), { ok: true, text: "éé" });
  } finally {
    if (prior) Object.defineProperty(globalThis, "Buffer", prior);
    else Reflect.deleteProperty(globalThis, "Buffer");
  }
});
