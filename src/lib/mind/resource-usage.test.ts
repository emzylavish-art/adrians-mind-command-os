import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { exportResourceOperationsCsv, filterResourceOperations, formatResourceCost, formatResourceUsdMicros, summarizeResourceOperations } from "./resource-usage.ts";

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

  it("sums PostgreSQL BIGINT evidence exactly beyond Number.MAX_SAFE_INTEGER", () => {
    const summary = summarizeResourceOperations([
      { estimated_usd_micros: "9007199254740993", calculated_usd_micros: "9223372036854775807", usage: { prompt_tokens: "9007199254740993", completion_tokens: "7" } },
      { estimated_usd_micros: "9007199254740993", calculated_usd_micros: "1", usage: { prompt_tokens: 2, completion_tokens: 3 } },
    ]);
    assert.equal(summary.estimatedUsdMicros, 18_014_398_509_481_986n);
    assert.equal(summary.calculatedUsdMicros, 9_223_372_036_854_775_808n);
    assert.equal(summary.reportedTokenCount, 9_007_199_254_741_005n);
    assert.equal(formatResourceCost("9007199254740993"), "$9,007,199,254.740993");
    assert.equal(formatResourceCost("9223372036854775808"), null);
    assert.equal(formatResourceUsdMicros(9_223_372_036_854_775_807n).endsWith(".775807"), true);
  });

  it("exports only supplied rows with exact amounts, unknown markers and spreadsheet-safe cells", () => {
    const csv = exportResourceOperationsCsv([
      {
        operation_id: "op-1",
        created_at: "2026-12-14T12:00:00.000Z",
        provider: '=HYPERLINK("https://example.invalid")',
        model: "quoted, model",
        status: "completed",
        estimated_usd_micros: "9007199254740993",
        calculated_usd_micros: null,
        pricing_revision: "rev-1",
        usage: { prompt_tokens: "9007199254740993", completion_tokens: 4 },
      },
    ]);
    assert.match(csv, /^"operation_id","created_at","provider","model","status"/);
    assert.match(csv, /"'=HYPERLINK\(""https:\/\/example\.invalid""\)"/);
    assert.match(csv, /"quoted, model","completed","9007199254740993","unknown","rev-1","9007199254740993","4"/);
    assert.ok(csv.endsWith("\r\n"));
  });
});
