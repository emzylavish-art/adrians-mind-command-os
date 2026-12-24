export type ResourceUsageOperation = {
  operation_id?: unknown;
  task_id?: unknown;
  request_id?: unknown;
  created_at?: unknown;
  estimated_usd_micros?: unknown;
  reserved_usd_micros?: unknown;
  calculated_usd_micros?: unknown;
  pricing_revision?: unknown;
  usage?: unknown;
  provider?: unknown;
  model?: unknown;
  status?: unknown;
};

export type ResourceOperationEvidence = {
  operationId: string | null;
  taskId: string | null;
  requestId: string | null;
  estimatedUsdMicros: string | null;
  reservedUsdMicros: string | null;
  calculatedUsdMicros: string | null;
  inputTokens: string | null;
  outputTokens: string | null;
};

/** Read auditable operation fields while retaining exact integers and unknown values. */
export function getResourceOperationEvidence(operation: ResourceUsageOperation): ResourceOperationEvidence {
  const usage = readUsage(operation.usage);
  const id = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
  const integer = (value: unknown) => knownNonNegativeInteger(value)?.toString() ?? null;
  return {
    operationId: id(operation.operation_id),
    taskId: id(operation.task_id),
    requestId: id(operation.request_id),
    estimatedUsdMicros: integer(operation.estimated_usd_micros),
    reservedUsdMicros: integer(operation.reserved_usd_micros),
    calculatedUsdMicros: integer(operation.calculated_usd_micros),
    inputTokens: integer(usage?.prompt_tokens),
    outputTokens: integer(usage?.completion_tokens),
  };
}

export type ResourceUsageMeter = {
  used: bigint | null;
  limit: bigint | null;
  remaining: bigint | null;
  percent: number | null;
  unlimited: boolean;
  limitUnknown: boolean;
};
export type ResourcePolicyUsageMeters = {
  day: string | null;
  calls: ResourceUsageMeter;
  tokens: ResourceUsageMeter;
  committedCostMicros: bigint | null;
  reservedCostMicros: bigint | null;
  calculatedCostMicros: bigint | null;
  dailyCost: ResourceUsageMeter;
  activeConcurrency: ResourceUsageMeter;
};

function usageMeter(value: unknown, maximum: unknown): ResourceUsageMeter {
  const used = knownNonNegativeInteger(value);
  const unlimited = maximum === null;
  const limit = unlimited ? null : knownNonNegativeInteger(maximum);
  const limitUnknown = !unlimited && limit === null;
  const remaining = used !== null && limit !== null ? (limit > used ? limit - used : 0n) : null;
  const percent = used === null || limit === null ? null
    : limit === 0n ? (used === 0n ? 0 : 100)
      : Number(used >= limit ? 100n : used * 100n / limit);
  return { used, limit, remaining, percent, unlimited, limitUnknown };
}

/** Combines server day counters without turning malformed or unsafe values into zero. */
export function summarizeResourcePolicyDailyUsage(
  usage: { day?: unknown; calls?: unknown; tokens?: unknown; reservedUsdMicros?: unknown; calculatedUsdMicros?: unknown; active?: unknown },
  policy: { maxCallsPerDay: unknown; maxTokensPerDay: unknown; maxDailyUsdMicros: unknown; maxConcurrent: unknown },
): ResourcePolicyUsageMeters {
  const reservedCostMicros = knownNonNegativeInteger(usage.reservedUsdMicros);
  const calculatedCostMicros = knownNonNegativeInteger(usage.calculatedUsdMicros);
  const committedCostMicros = reservedCostMicros !== null && calculatedCostMicros !== null
    && reservedCostMicros + calculatedCostMicros <= POSTGRES_BIGINT_MAX
    ? reservedCostMicros + calculatedCostMicros
    : null;
  return {
    day: typeof usage.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(usage.day) ? usage.day : null,
    calls: usageMeter(usage.calls, policy.maxCallsPerDay),
    tokens: usageMeter(usage.tokens, policy.maxTokensPerDay),
    committedCostMicros,
    reservedCostMicros,
    calculatedCostMicros,
    dailyCost: usageMeter(committedCostMicros, policy.maxDailyUsdMicros),
    activeConcurrency: usageMeter(usage.active, policy.maxConcurrent),
  };
}

export type ResourceUsageWindow = 7 | 30 | 90 | "all";

export function describeResourceUsageWindow(window: ResourceUsageWindow): string {
  return window === "all" ? "all loaded records" : `the last ${window} days`;
}

export type ResourceOperationFilters = { provider?: string; status?: string; query?: string; evidence?: "all" | "unknown-cost" | "unknown-tokens" };
export type ResourceUsageFacets = { providers: Array<{ value: string; count: number }>; statuses: Array<{ value: string; count: number }> };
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

/** Adds readable grouping to an already-validated exact token count. */
export function formatResourceTokenCount(value: string | null): string | null {
  if (value === null) return null;
  try {
    return BigInt(value).toLocaleString();
  } catch {
    return null;
  }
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
export function filterResourceOperationDetails<T extends ResourceUsageOperation>(
  operations: readonly T[],
  filters: ResourceOperationFilters,
): T[] {
  const provider = filters.provider?.trim() ?? "";
  const status = filters.status?.trim() ?? "";
  const query = filters.query?.trim().toLowerCase() ?? "";
  return operations.filter((operation) => {
    if (provider && operation.provider !== provider) return false;
    if (status && operation.status !== status) return false;
    if (filters.evidence === "unknown-cost" && knownNonNegativeInteger(operation.estimated_usd_micros) !== null) return false;
    if (filters.evidence === "unknown-tokens") {
      const usage = readUsage(operation.usage);
      if (knownNonNegativeInteger(usage?.prompt_tokens) !== null && knownNonNegativeInteger(usage?.completion_tokens) !== null) return false;
    }
    if (!query) return true;
    const searchable = [operation.provider, operation.model, operation.operation_id, operation.task_id, operation.request_id]
      .filter((value): value is string => typeof value === "string")
      .join(" ")
      .toLowerCase();
    return searchable.includes(query);
  });
}

export function getResourceUsageFacets(operations: readonly ResourceUsageOperation[]): ResourceUsageFacets {
  const countValues = (key: "provider" | "status") => {
    const counts = new Map<string, number>();
    for (const operation of operations) {
      const value = operation[key];
      if (typeof value !== "string" || !value.trim()) continue;
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    return [...counts].sort(([left], [right]) => left.localeCompare(right))
      .map(([value, count]) => ({ value, count }));
  };
  return { providers: countValues("provider"), statuses: countValues("status") };
}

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
    "task_id",
    "request_id",
    "created_at",
    "provider",
    "model",
    "status",
    "estimated_usd_micros",
    "reserved_usd_micros",
    "calculated_usd_micros",
    "pricing_revision",
    "prompt_tokens",
    "completion_tokens",
  ];
  const rows = operations.map((operation) => {
    const usage = readUsage(operation.usage);
    const values = [
      operation.operation_id,
      operation.task_id,
      operation.request_id,
      operation.created_at,
      operation.provider,
      operation.model,
      operation.status,
      knownNonNegativeInteger(operation.estimated_usd_micros)?.toString(),
      knownNonNegativeInteger(operation.reserved_usd_micros)?.toString(),
      knownNonNegativeInteger(operation.calculated_usd_micros)?.toString(),
      operation.pricing_revision,
      knownNonNegativeInteger(usage?.prompt_tokens)?.toString(),
      knownNonNegativeInteger(usage?.completion_tokens)?.toString(),
    ];
    return values.map(csvCell).join(",");
  });
  return [columns.map(csvCell).join(","), ...rows].join("\r\n") + "\r\n";
}
