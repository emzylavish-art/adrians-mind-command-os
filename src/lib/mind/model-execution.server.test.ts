import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "../db.ts";
import type { ConsultExecutionReceipt } from "./model-consult.ts";
import { readModelExecutions, saveModelExecution } from "./model-execution.server.ts";

function fakeSql() {
  const calls: { query: string; values: unknown[] }[] = [];
  const rows: { payload: ConsultExecutionReceipt | string }[] = [];
  const sql = Object.assign(
    async <T>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T[]> => {
      calls.push({ query: strings.join("?"), values });
      if (strings.join(" ").toLowerCase().includes("select payload")) {
        return rows as T[];
      }
      return [] as T[];
    },
    { query: async () => [] },
  ) as unknown as Sql;
  return { sql, calls, rows };
}

const receipt: ConsultExecutionReceipt = {
  executionId: "exec-1",
  parentOperationId: "op-1",
  role: "helper",
  provider: "grok",
  requestedModel: "grok-4.5",
  model: "grok-4.5",
  outcome: "completed",
  executionLocation: "hosted",
  requestId: null,
  usage: null,
};

test("saveModelExecution rejects blank userId, executionId, or parentOperationId", async () => {
  const { sql, calls } = fakeSql();
  await assert.rejects(() => saveModelExecution(sql, "   ", receipt));
  await assert.rejects(() => saveModelExecution(sql, "owner-1", { ...receipt, executionId: " " }));
  await assert.rejects(() => saveModelExecution(sql, "owner-1", { ...receipt, parentOperationId: "" }));
  assert.equal(calls.length, 0);
});

test("saveModelExecution preserves conflict guard so unknown cannot replace completed", async () => {
  const { sql, calls } = fakeSql();
  await saveModelExecution(sql, "owner-1", receipt);
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.query, /mind_model_execution\.operation_id = excluded\.operation_id/);
  assert.match(calls[0]!.query, /'unknown'/);
  assert.match(calls[0]!.query, /'completed'/);
  assert.deepEqual(calls[0]!.values.slice(0, 3), ["owner-1", "exec-1", "op-1"]);
});

test("readModelExecutions returns empty for blank ids and parses string or object payloads", async () => {
  const { sql, calls, rows } = fakeSql();
  assert.deepEqual(await readModelExecutions(sql, "  ", "op-1"), []);
  assert.deepEqual(await readModelExecutions(sql, "owner-1", ""), []);
  assert.equal(calls.length, 0);

  rows.push({ payload: JSON.stringify(receipt) }, { payload: { ...receipt, executionId: "exec-2" } });
  const result = await readModelExecutions(sql, "owner-1", "op-1");
  assert.equal(result.length, 2);
  assert.equal(result[0]!.executionId, "exec-1");
  assert.equal(result[1]!.executionId, "exec-2");
});
