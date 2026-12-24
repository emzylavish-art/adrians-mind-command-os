export type ResourceUsageOperation = {
  operation_id?: unknown;
  created_at?: unknown;
  estimated_usd_micros?: unknown;
  calculated_usd_micros?: unknown;
  pricing_revision?: unknown;
  usage?: unknown;
  provider?: unknown;
  model?: unknown;
  status?: unknown;
};

export type ResourceUsageWindow = 7 | 30 | 90 | "all";
export type ResourceUsageSummary = {
  operationCount: number;
  estimatedOperationCount: number;
  estimatedUsdMicros: bigint;
  calculatedOperationCount: number;
  calculatedUsdMicros: bigint;
  unknownEstimateCount: number;
  reportedTokenCount: bigint;
  reportedTokenOperations: number;
  unknownTokenCount: number;
};

const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n;
const USD_MICROS_PER_DOLLAR = 1_000_000n;

/** Accept exact PostgreSQL BIGINT strings, but keep unsafe JS numbers unknown. */
function knownNonNegativeInteger(value: unknown): bigint | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  }
  if (typeof value === "bigint") {
    return value >= 0n && value <= POSTGRES_BIGINT_MAX ? value : null;
  }
  if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) {
    try {
      const parsed = BigInt(value);
      return parsed <= POSTGRES_BIGINT_MAX ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function formatResourceUsdMicros(value: bigint): string {
  const dollars = value / USD_MICROS_PER_DOLLAR;
  const micros = (value % USD_MICROS_PER_DOLLAR).toString().padStart(6, "0");
  return `$${dollars.toLocaleString()}.${micros}`;
}

/** Formats one ledger value without rounding BIGINT strings through Number. */
export function formatResourceCost(value: unknown): string | null {
  const micros = knownNonNegativeInteger(value);
  return micros === null ? null : formatResourceUsdMicros(micros);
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
    estimatedUsdMicros: 0n,
    calculatedOperationCount: 0,
    calculatedUsdMicros: 0n,
    unknownEstimateCount: 0,
    reportedTokenCount: 0n,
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

    const row = readUsage(operation.usage);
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

function readUsage(usage: unknown): Record<string, unknown> | null {
  return usage && typeof usage === "object" && !Array.isArray(usage)
    ? usage as Record<string, unknown>
    : null;
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "unknown" : String(value);
  // Keep spreadsheet applications from interpreting provider-controlled text as a formula.
  const safe = /^[=+@\-\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

/** Exports precisely the supplied (already window-filtered) rows as spreadsheet-safe CSV. */
export function exportResourceOperationsCsv(operations: readonly ResourceUsageOperation[]): string {
  const columns = [
    "operation_id",
    "created_at",
    "provider",
    "model",
    "status",
    "estimated_usd_micros",
    "calculated_usd_micros",
    "pricing_revision",
    "prompt_tokens",
    "completion_tokens",
  ];
  const rows = operations.map((operation) => {
    const usage = readUsage(operation.usage);
    const values = [
      operation.operation_id,
      operation.created_at,
      operation.provider,
      operation.model,
      operation.status,
      knownNonNegativeInteger(operation.estimated_usd_micros)?.toString(),
      knownNonNegativeInteger(operation.calculated_usd_micros)?.toString(),
      operation.pricing_revision,
      knownNonNegativeInteger(usage?.prompt_tokens)?.toString(),
      knownNonNegativeInteger(usage?.completion_tokens)?.toString(),
    ];
    return values.map(csvCell).join(",");
  });
  return [columns.map(csvCell).join(","), ...rows].join("\r\n") + "\r\n";
}
