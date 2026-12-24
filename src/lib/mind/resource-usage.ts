export type ResourceUsageOperation = {
  created_at?: unknown;
  estimated_usd_micros?: unknown;
  calculated_usd_micros?: unknown;
  usage?: unknown;
  provider?: unknown;
};

export type ResourceUsageWindow = 7 | 30 | 90 | "all";
export type ResourceUsageSummary = {
  operationCount: number;
  estimatedOperationCount: number;
  estimatedUsdMicros: number;
  calculatedOperationCount: number;
  calculatedUsdMicros: number;
  unknownEstimateCount: number;
  reportedTokenCount: number;
  reportedTokenOperations: number;
  unknownTokenCount: number;
};

function knownNonNegativeInteger(value: unknown): number | null {
  const normalized = typeof value === "string" && /^(0|[1-9]\d*)$/.test(value) ? Number(value) : value;
  return typeof normalized === "number" && Number.isSafeInteger(normalized) && normalized >= 0 ? normalized : null;
}

export function filterResourceOperations<T extends ResourceUsageOperation>(
  operations: readonly T[],
  window: ResourceUsageWindow,
  now = Date.now(),
): T[] {
  if (window === "all") return [...operations];
  const earliest = now - window * 24 * 60 * 60 * 1000;
  return operations.filter((operation) => {
    if (typeof operation.created_at !== "string") return false;
    const timestamp = Date.parse(operation.created_at);
    return Number.isFinite(timestamp) && timestamp >= earliest && timestamp <= now;
  });
}

/** Summarizes returned ledger evidence only; null/malformed numbers remain unknown, never zero. */
export function summarizeResourceOperations(operations: readonly ResourceUsageOperation[]): ResourceUsageSummary {
  const summary: ResourceUsageSummary = {
    operationCount: operations.length,
    estimatedOperationCount: 0,
    estimatedUsdMicros: 0,
    calculatedOperationCount: 0,
    calculatedUsdMicros: 0,
    unknownEstimateCount: 0,
    reportedTokenCount: 0,
    reportedTokenOperations: 0,
    unknownTokenCount: 0,
  };
  for (const operation of operations) {
    const estimated = knownNonNegativeInteger(operation.estimated_usd_micros);
    if (estimated === null) summary.unknownEstimateCount++;
    else {
      summary.estimatedOperationCount++;
      summary.estimatedUsdMicros += estimated;
    }

    const calculated = knownNonNegativeInteger(operation.calculated_usd_micros);
    if (calculated !== null) {
      summary.calculatedOperationCount++;
      summary.calculatedUsdMicros += calculated;
    }

    const usage = operation.usage;
    const row = usage && typeof usage === "object" && !Array.isArray(usage)
      ? usage as Record<string, unknown>
      : null;
    const input = knownNonNegativeInteger(row?.prompt_tokens);
    const output = knownNonNegativeInteger(row?.completion_tokens);
    if (input === null || output === null) summary.unknownTokenCount++;
    else {
      summary.reportedTokenOperations++;
      summary.reportedTokenCount += input + output;
    }
  }
  return summary;
}
