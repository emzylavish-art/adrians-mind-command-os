import type { ResourcePolicy, ResourcePolicyDailyUsage } from "@/lib/mind/resource-policy";
import { formatResourceUsdMicros, summarizeResourcePolicyDailyUsage, type ResourceUsageMeter } from "@/lib/mind/resource-usage";

type Props = { policy: ResourcePolicy; usage: ResourcePolicyDailyUsage };

function displayAmount(meter: ResourceUsageMeter, format: (value: bigint) => string = (value) => value.toLocaleString()) {
  if (meter.used === null) return meter.unlimited ? "Unknown · Unlimited" : "Unknown";
  if (meter.unlimited) return `${format(meter.used)} used · Unlimited`;
  if (meter.limitUnknown || meter.limit === null) return `${format(meter.used)} used · limit unavailable`;
  return `${format(meter.used)} / ${format(meter.limit)}`;
}

function remainingAmount(meter: ResourceUsageMeter, format: (value: bigint) => string = (value) => value.toLocaleString()) {
  if (meter.unlimited) return "Unlimited — no remaining cap.";
  if (meter.used === null) return "Current usage is unavailable.";
  if (meter.limitUnknown || meter.limit === null) return "Saved limit is unavailable.";
  return meter.remaining === null ? "Remaining amount is unavailable." : `${format(meter.remaining)} remaining`;
}

function UsageMeter({ label, meter, format }: { label: string; meter: ResourceUsageMeter; format?: (value: bigint) => string }) {
  const summary = displayAmount(meter, format);
  const remaining = remainingAmount(meter, format);
  return <article className="rounded-panel bg-surface-2 p-3" aria-label={label}>
    <div className="flex items-baseline justify-between gap-2">
      <h5 className="font-medium">{label}</h5>
      <strong>{summary}</strong>
    </div>
    {meter.percent !== null
      ? <div className="mt-2 h-2 overflow-hidden rounded-full bg-line" role="progressbar" aria-label={`${label} used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={meter.percent}>
        <div className="h-full rounded-full bg-accent" style={{ width: `${meter.percent}%` }} />
      </div>
      : <p className="mt-2 text-xs text-muted">{meter.unlimited ? "No cap configured; progress is not applicable." : meter.used === null ? "Usage is unavailable; no progress estimate is shown." : "The saved limit is unavailable; no progress estimate is shown."}</p>}
    <p className="mt-2 text-xs text-muted">{remaining}</p>
  </article>;
}

export function ResourcePolicyDailyUsage({ policy, usage }: Props) {
  const meters = summarizeResourcePolicyDailyUsage(usage, policy);
  const formatCost = (value: bigint) => formatResourceUsdMicros(value);
  return <section className="settings-card space-y-3 rounded-panel p-4 text-sm" aria-labelledby="resource-daily-usage-title">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h4 id="resource-daily-usage-title" className="font-semibold">Today’s resource usage</h4>
      <time dateTime={meters.day ?? undefined}>{meters.day ? `${meters.day} UTC` : "UTC day unavailable"}</time>
    </div>
    <p className="text-muted">Daily limits reset at midnight UTC. Calls include failed attempts and helper operations. Tokens use recorded receipts when available; otherwise reservations remain. Cost combines reserved holds and calculated usage and is not a provider invoice.</p>
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
      <UsageMeter label="Provider calls" meter={meters.calls} />
      <UsageMeter label="Tokens counted today" meter={meters.tokens} />
      <UsageMeter label="Daily committed cost" meter={meters.dailyCost} format={formatCost} />
      <UsageMeter label="Active concurrency" meter={meters.activeConcurrency} />
    </div>
    <p className="text-xs text-muted">
      Committed cost includes {meters.reservedCostMicros === null ? "an unknown reservation hold" : formatCost(meters.reservedCostMicros) + " in active or unresolved holds"}
      {" and "}{meters.calculatedCostMicros === null ? "unknown calculated usage" : formatCost(meters.calculatedCostMicros) + " calculated from recorded token receipts"}.
      {meters.committedCostMicros === null ? " The combined amount is unknown." : ` Total: ${formatCost(meters.committedCostMicros)}.`}
    </p>
  </section>;
}
