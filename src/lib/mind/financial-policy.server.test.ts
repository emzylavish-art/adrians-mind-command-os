import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { DEFAULT_FINANCIAL_POLICY } from "./financial-policy.ts";
import { monetaryRequestHash, refreshVerifiedFreePricing, saveFinancialPolicy, settleFinancialReservation } from "./financial-policy.server.ts";

describe("financial-policy.server guards and free-pricing verification", () => {
  it("rejects blank owner ids on policy saves and reservation settlements", async () => {
    const db = { query: async () => [] } as unknown as Sql;
    const save = await saveFinancialPolicy("   ", { ...DEFAULT_FINANCIAL_POLICY, expectedRevision: 0 }, db);
    assert.equal(save.ok, false);
    const settle = await settleFinancialReservation("   ", "res-1", { outcome: "not_sent" }, db);
    assert.equal(settle.ok, false);
  });

  it("hashes monetary dispatch scope deterministically", () => {
    const a = monetaryRequestHash({ operationId: "op-1", provider: "xai", model: "grok-4.7", projectId: "p1", textOnly: true });
    const b = monetaryRequestHash({ operationId: "op-1", provider: "xai", model: "grok-4.7", projectId: "p1", textOnly: true });
    const c = monetaryRequestHash({ operationId: "op-1", provider: "xai", model: "grok-4.7", projectId: "p2", textOnly: true });
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.equal(a.length, 64);
  });

  it("accepts only strictly all-zero :free OpenRouter text models and rejects extra charges", async () => {
    const inserted: string[] = [];
    const tx = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join("?");
        if (text.includes("select policy,revision")) return [{ policy: DEFAULT_FINANCIAL_POLICY, revision: 1 }];
        if (text.includes("insert into mind_verified_free_pricing")) inserted.push(String(values[1]));
        return [];
      },
      { query: async () => [] },
    );
    const db = { transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) } as unknown as Sql;
    const payload = {
      data: [
        { id: "vendor/good:free", pricing: { prompt: "0", completion: "0" } },
        { id: "vendor/paid-image:free", pricing: { prompt: "0", completion: "0", image: "0.001" } },
        { id: "vendor/override:free", pricing: { prompt: "0", completion: "0", overrides: [{ when: "x" }] } },
        { id: "vendor/not-free", pricing: { prompt: "0", completion: "0" } },
      ],
    };
    const res = await refreshVerifiedFreePricing("owner-1", db, async () => new Response(JSON.stringify(payload), { status: 200 }));
    assert.deepEqual(res, { ok: true, count: 1 });
    assert.deepEqual(inserted, ["vendor/good:free"]);
  });
});
