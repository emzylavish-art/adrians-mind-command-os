import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeResourceUsageWindow, exportResourceOperationsCsv, filterResourceOperationDetails, filterResourceOperations, formatResourceCost, formatResourceTokenCount, formatResourceUsdMicros, getResourceOperationEvidence, summarizeResourcePolicyDailyUsage, getResourceUsageFacets, summarizeResourceOperations } from "./resource-usage.ts";

const now = Date.parse("2026-12-15T00:00:00.000Z");
const records = [
  { id: "edge", created_at: "2026-12-08T00:00:00.000Z", estimated_usd_micros: 0, calculated_usd_micros: 0, usage: { prompt_tokens: 0, completion_tokens: 0 } },
  { id: "recent", created_at: "2026-12-14T12:00:00.000Z", estimated_usd_micros: 12_500, calculated_usd_micros: 7_500, usage: { prompt_tokens: 120, completion_tokens: 30 } },
  { id: "old", created_at: "2026-12-07T23:59:59.999Z", estimated_usd_micros: 99, calculated_usd_micros: null, usage: null },
  { id: "future", created_at: "2026-12-16T00:00:00.000Z", estimated_usd_micros: null, calculated_usd_micros: null, usage: null },
  { id: "bad-date", created_at: "not-a-date", estimated_usd_micros: null, calculated_usd_micros: null, usage: null },
];

describe("resource usage evidence", () => {
  it("filters rolling windows inclusively and leaves the all-record view bounded by its caller", () => {
    assert.equal(describeResourceUsageWindow(30), "the last 30 days");
    assert.equal(describeResourceUsageWindow("all"), "all loaded records");
    assert.deepEqual(filterResourceOperations(records, 7, now).map((row) => row.id), ["edge", "recent"]);
    assert.deepEqual(filterResourceOperations(records, 30, now).map((row) => row.id), ["edge", "recent", "old"]);
    assert.deepEqual(filterResourceOperations(records, "all", now).map((row) => row.id), records.map((row) => row.id));
  });

  it("keeps zero evidence distinct from missing, malformed or negative financial/token data", () => {
    const summary = summarizeResourceOperations(records);
    assert.equal(summary.operationCount, 5);
    assert.equal(summary.estimatedOperationCount, 3);
    assert.equal(summary.estimatedUsdMicros, 12_599n);
    assert.equal(summary.unknownEstimateCount, 2);
    assert.equal(summary.calculatedOperationCount, 2);
    assert.equal(summary.calculatedUsdMicros, 7_500n);
    assert.equal(summary.reportedTokenOperations, 2);
    assert.equal(summary.reportedTokenCount, 150n);
    assert.equal(summary.unknownTokenCount, 3);

    const postgresSerialized = summarizeResourceOperations([
      { estimated_usd_micros: "12500", calculated_usd_micros: "7500", usage: { prompt_tokens: 120, completion_tokens: 30 } },
    ]);
    assert.equal(postgresSerialized.estimatedOperationCount, 1);
    assert.equal(postgresSerialized.estimatedUsdMicros, 12_500n);
    assert.equal(postgresSerialized.calculatedOperationCount, 1);
    assert.equal(postgresSerialized.calculatedUsdMicros, 7_500n);
    assert.equal(postgresSerialized.reportedTokenCount, 150n);

    const malformed = summarizeResourceOperations([
      { estimated_usd_micros: -1, calculated_usd_micros: "not-an-integer", usage: { prompt_tokens: -5, completion_tokens: 4 } },
    ]);
    assert.equal(malformed.unknownEstimateCount, 1);
    assert.equal(malformed.estimatedUsdMicros, 0n);
    assert.equal(malformed.calculatedOperationCount, 0);
    assert.equal(malformed.unknownTokenCount, 1);
    assert.equal(malformed.reportedTokenCount, 0n);
  });

  it("combines exact provider/status facets with a case-insensitive provider, model, and id search", () => {
    const rows = [
      { operation_id: "op-01", provider: "OpenAI", model: "GPT-4.1", status: "completed" },
      { operation_id: "op-02", provider: "OpenAI", model: "gpt-4o-mini", status: "failed" },
      { operation_id: "op-03", provider: "Anthropic", model: "Claude", status: "completed" },
      { operation_id: "op-04", provider: "", model: "unlabeled", status: "" },
    ];
    assert.deepEqual(getResourceUsageFacets(rows), {
      providers: [{ value: "Anthropic", count: 1 }, { value: "OpenAI", count: 2 }],
      statuses: [{ value: "completed", count: 2 }, { value: "failed", count: 1 }],
    });
    assert.deepEqual(filterResourceOperationDetails(rows, { provider: "OpenAI", status: "failed", query: "MINI" }).map((row) => row.operation_id), ["op-02"]);
    assert.deepEqual(filterResourceOperationDetails(rows, { query: "OP-03" }).map((row) => row.operation_id), ["op-03"]);
    assert.deepEqual(filterResourceOperationDetails(rows, { provider: "OpenAI", query: "no-match" }), []);
    assert.equal(filterResourceOperationDetails(rows, { query: "   " }).length, rows.length);
    assert.deepEqual(filterResourceOperationDetails([
      { operation_id: "op-visible", task_id: "task-visible", request_id: "request-visible" },
      { operation_id: "other", task_id: "other-task", request_id: "other-request" },
    ], { query: "REQUEST-VISIBLE" }).map((row) => row.operation_id), ["op-visible"]);
    assert.deepEqual(filterResourceOperationDetails([
      { operation_id: "op-visible", task_id: "task-visible", request_id: "request-visible" },
      { operation_id: "other", task_id: "other-task", request_id: "other-request" },
    ], { query: "TASK-VISIBLE" }).map((row) => row.operation_id), ["op-visible"]);
    assert.deepEqual(filterResourceOperationDetails([
      { operation_id: "known", estimated_usd_micros: "0", usage: { prompt_tokens: 0, completion_tokens: 0 } },
      { operation_id: "unknown-cost", estimated_usd_micros: null, usage: { prompt_tokens: 1, completion_tokens: 2 } },
      { operation_id: "unknown-tokens", estimated_usd_micros: 0, usage: { prompt_tokens: -1, completion_tokens: 2 } },
    ], { evidence: "unknown-cost" }).map((row) => row.operation_id), ["unknown-cost"]);
    assert.deepEqual(filterResourceOperationDetails([
      { operation_id: "known", estimated_usd_micros: "0", usage: { prompt_tokens: 0, completion_tokens: 0 } },
      { operation_id: "unknown-cost", estimated_usd_micros: null, usage: { prompt_tokens: 1, completion_tokens: 2 } },
      { operation_id: "unknown-tokens", estimated_usd_micros: 0, usage: { prompt_tokens: -1, completion_tokens: 2 } },
    ], { evidence: "unknown-tokens" }).map((row) => row.operation_id), ["unknown-tokens"]);
  });

  it("presents exact operation identifiers, reservation values, and known-versus-unknown receipts", () => {
    const exact = getResourceOperationEvidence({
      operation_id: "op-1",
      task_id: "task-1",
      request_id: "provider-1",
      estimated_usd_micros: "9007199254740993",
      reserved_usd_micros: "12",
      calculated_usd_micros: "0",
      usage: { prompt_tokens: "9007199254740995", completion_tokens: 0 },
    });
    assert.deepEqual(exact, {
      operationId: "op-1",
      taskId: "task-1",
      requestId: "provider-1",
      estimatedUsdMicros: "9007199254740993",
      reservedUsdMicros: "12",
      calculatedUsdMicros: "0",
      inputTokens: "9007199254740995",
      outputTokens: "0",
    });
    const unknown = getResourceOperationEvidence({
      operation_id: " ",
      task_id: null,
      request_id: 42,
      estimated_usd_micros: -1,
      reserved_usd_micros: "not-an-integer",
      calculated_usd_micros: Number.MAX_SAFE_INTEGER + 1,
      usage: { prompt_tokens: -3, completion_tokens: "9223372036854775808" },
    });
    assert.deepEqual(unknown, {
      operationId: null,
      taskId: null,
      requestId: null,
      estimatedUsdMicros: null,
      reservedUsdMicros: null,
      calculatedUsdMicros: null,
      inputTokens: null,
      outputTokens: null,
    });
  });

  it("shows exact UTC-day usage, remaining limits, unlimited caps, and unknown malformed counters", () => {
    const meters = summarizeResourcePolicyDailyUsage({
      day: "2026-12-15",
      calls: 7,
      tokens: "9007199254740993",
      reservedUsdMicros: "12500000",
      calculatedUsdMicros: "3500000",
      active: 2,
    }, {
      maxCallsPerDay: 10,
      maxTokensPerDay: 1_000_000_000,
      maxDailyUsdMicros: 50_000_000,
      maxConcurrent: 4,
    });
    assert.equal(meters.day, "2026-12-15");
    assert.equal(meters.calls.used, 7n);
    assert.equal(meters.calls.remaining, 3n);
    assert.equal(meters.calls.percent, 70);
    assert.equal(meters.tokens.used, 9_007_199_254_740_993n);
    assert.equal(meters.tokens.remaining, 0n);
    assert.equal(meters.dailyCost.used, 16_000_000n);
    assert.equal(meters.dailyCost.remaining, 34_000_000n);
    assert.equal(meters.committedCostMicros, 16_000_000n);
    assert.equal(meters.activeConcurrency.used, 2n);
    assert.equal(meters.activeConcurrency.percent, 50);

    const unknown = summarizeResourcePolicyDailyUsage({
      day: "not-a-day",
      calls: Number.MAX_SAFE_INTEGER + 1,
      tokens: "broken",
      reservedUsdMicros: -1,
      calculatedUsdMicros: "0",
      active: "bad",
    }, {
      maxCallsPerDay: undefined,
      maxTokensPerDay: null,
      maxDailyUsdMicros: undefined,
      maxConcurrent: 4,
    });
    assert.equal(unknown.day, null);
    assert.equal(unknown.calls.used, null);
    assert.equal(unknown.calls.limitUnknown, true);
    assert.equal(unknown.tokens.used, null);
    assert.equal(unknown.tokens.unlimited, true);
    assert.equal(unknown.committedCostMicros, null);
    assert.equal(unknown.dailyCost.used, null);
    assert.equal(unknown.dailyCost.limitUnknown, true);
    assert.equal(unknown.activeConcurrency.used, null);

    const overflowingCost = summarizeResourcePolicyDailyUsage({
      reservedUsdMicros: "9223372036854775807",
      calculatedUsdMicros: "1",
    }, {
      maxCallsPerDay: 10, maxTokensPerDay: null, maxDailyUsdMicros: null, maxConcurrent: 4,
    });
    assert.equal(overflowingCost.committedCostMicros, null);
    assert.equal(overflowingCost.dailyCost.used, null);

    const zeros = summarizeResourcePolicyDailyUsage({ calls: 0, tokens: "0", reservedUsdMicros: "0", calculatedUsdMicros: "0", active: 0 }, {
      maxCallsPerDay: 10, maxTokensPerDay: null, maxDailyUsdMicros: null, maxConcurrent: 4,
    });
    assert.equal(zeros.calls.used, 0n);
    assert.equal(zeros.tokens.used, 0n);
    assert.equal(zeros.dailyCost.used, 0n);
    assert.equal(zeros.activeConcurrency.used, 0n);
  });

  it("sums PostgreSQL BIGINT evidence exactly beyond Number.MAX_SAFE_INTEGER", () => {
    const summary = summarizeResourceOperations([
      { estimated_usd_micros: "9007199254740993", calculated_usd_micros: "9223372036854775807", usage: { prompt_tokens: "9007199254740993", completion_tokens: "7" } },
      { estimated_usd_micros: "9007199254740993", calculated_usd_micros: "1", usage: { prompt_tokens: 2, completion_tokens: 3 } },
    ]);
    assert.equal(summary.estimatedUsdMicros, 18_014_398_509_481_986n);
    assert.equal(summary.calculatedUsdMicros, 9_223_372_036_854_775_808n);
    assert.equal(summary.reportedTokenCount, 9_007_199_254_741_005n);
    assert.equal(formatResourceCost("9007199254740993"), "$9,007,199,254.740993");
    assert.equal(formatResourceTokenCount("9007199254740993"), "9,007,199,254,740,993");
    assert.equal(formatResourceTokenCount("0"), "0");
    assert.equal(formatResourceTokenCount(null), null);
    assert.equal(formatResourceCost("9223372036854775808"), null);
    assert.equal(formatResourceUsdMicros(9_223_372_036_854_775_807n).endsWith(".775807"), true);
  });

  it("exports only supplied rows with exact amounts, unknown markers and spreadsheet-safe cells", () => {
    const csv = exportResourceOperationsCsv([
      {
        operation_id: "op-1",
        task_id: "task-1",
        request_id: "provider-request-1",
        created_at: "2026-12-14T12:00:00.000Z",
        provider: '=HYPERLINK("https://example.invalid")',
        model: "quoted, model",
        status: "completed",
        estimated_usd_micros: "9007199254740993",
        reserved_usd_micros: "9007199254740994",
        calculated_usd_micros: null,
        pricing_revision: "rev-1",
        usage: { prompt_tokens: "9007199254740993", completion_tokens: 4 },
      },
    ]);
    assert.match(csv, /^"operation_id","task_id","request_id","created_at","provider","model","status"/);
    assert.match(csv, /"op-1","task-1","provider-request-1","2026-12-14T12:00:00\.000Z"/);
    assert.match(csv, /"'=HYPERLINK\(""https:\/\/example\.invalid""\)"/);
    assert.match(csv, /"quoted, model","completed","9007199254740993","9007199254740994","unknown","rev-1","9007199254740993","4"/);
    assert.ok(csv.endsWith("\r\n"));
  });
});
