/** Elapsed-time labels for dashboard freshness indicators.
 * Pure and dependency-free so tests can pin exact boundaries.
 * Future or unparseable timestamps never render as invented ages. */
function toMillis(at: string | number | Date): number | null {
  const time = at instanceof Date ? at.getTime() : typeof at === "number" ? at : Date.parse(at);
  return Number.isFinite(time) ? time : null;
}

/** "just now" · "42s ago" · "7m ago" · "3h ago" · "2d ago" · "time unknown". */
export function nexusRelativeTime(at: string | number | Date, now = Date.now()): string {
  const time = toMillis(at);
  if (time === null) return "time unknown";
  const elapsed = now - time;
  if (!Number.isFinite(elapsed) || elapsed < 1000) return "just now";
  const seconds = Math.floor(elapsed / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** Milliseconds until the relative label's text can change next, so tickers
 * wake on the boundary instead of polling every second all day. */
export function nexusRelativeDelay(at: string | number | Date, now = Date.now()): number {
  const time = toMillis(at);
  if (time === null) return 60000;
  const elapsed = Math.max(0, now - time);
  if (elapsed < 1000) return Math.max(250, 1000 - elapsed);
  if (elapsed < 60000) return Math.max(250, 1000 - (elapsed % 1000));
  if (elapsed < 3600000) return Math.max(1000, 60000 - (elapsed % 60000));
  if (elapsed < 86400000) return Math.max(5000, 3600000 - (elapsed % 3600000));
  return Math.max(30000, 86400000 - (elapsed % 86400000));
}
