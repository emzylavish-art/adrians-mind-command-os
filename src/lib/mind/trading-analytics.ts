import type { TradingRow } from "./trading-overview";

export type EquityObservation = {
  date: string;
  equity: number;
  realized: number | null;
  unrealized: number | null;
  fees: number | null;
  net: number | null;
  drawdown: number | null;
};
function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? value : null;
}
function calendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === value;
}
/** Ledger dates are unique UTC days. Conflicting duplicate days are excluded. */
export function equityObservations(rows: TradingRow[] | null | undefined): EquityObservation[] | null {
  if (rows == null) return null;
  const days = new Map<string, EquityObservation>();
  const duplicates = new Set<string>();
  for (const row of rows) {
    if (!calendarDate(row.date) || number(row.equity) === null) continue;
    if (days.has(row.date)) { duplicates.add(row.date); continue; }
    days.set(row.date, { date: row.date, equity: number(row.equity)!, realized: number(row.realized), unrealized: number(row.unrealized), fees: number(row.fees), net: number(row.net), drawdown: null });
  }
  const points = [...days.values()].filter(p => !duplicates.has(p.date)).sort((a,b) => a.date.localeCompare(b.date));
  let peak: number | null = null;
  return points.map(point => {
    peak = peak === null ? point.equity : Math.max(peak, point.equity);
    const drawdown = peak > 0 ? number((peak - point.equity) / peak) : null;
    return { ...point, drawdown };
  });
}
export function equityRange(points: EquityObservation[]) {
  if (!points.length) return null;
  const first = points[0], last = points[points.length - 1];
  const values = points.map(p => p.equity);
  return { first, last, low: Math.min(...values), high: Math.max(...values), change: number(last.equity - first.equity),
    // Equity may change because of paper capital flows; this is not a return.
    changeFraction: first.equity > 0 ? number((last.equity - first.equity) / first.equity) : null };
}
export function ledgerWindow(points: EquityObservation[], days: number | null): EquityObservation[] {
  if (!days || !points.length) return points;
  const last = Date.parse(points[points.length - 1].date + "T00:00:00Z");
  const earliest = last - (days - 1) * 86400000;
  return points.filter(point => Date.parse(point.date + "T00:00:00Z") >= earliest);
}
export type Exposure = { symbol: string; gross: number; count: number };
export function positionExposure(rows: TradingRow[] | null | undefined, reportedOpen: number | null | undefined) {
  if (rows == null) return null;
  const open = rows.filter(row => row.status === "open");
  const groups = new Map<string, Exposure>();
  let unavailable = 0;
  for (const row of open) {
    const size = number(row.size), mark = number(row.mark);
    if (typeof row.symbol !== "string" || !row.symbol || size === null || mark === null || mark <= 0 || size < 0) { unavailable++; continue; }
    const gross = number(size * mark);
    if (gross === null) { unavailable++; continue; }
    const prev = groups.get(row.symbol);
    const sum = number((prev?.gross ?? 0) + gross);
    if (sum === null) { unavailable++; continue; }
    groups.set(row.symbol, { symbol: row.symbol, gross: sum, count: (prev?.count ?? 0) + 1 });
  }
  const entries = [...groups.values()].sort((a,b) => b.gross - a.gross || a.symbol.localeCompare(b.symbol));
  const complete = typeof reportedOpen === "number" && reportedOpen === open.length && unavailable === 0;
  const gross = number(entries.reduce((sum,row) => sum + row.gross, 0));
  return { entries, openObserved: open.length, unavailable, complete, gross: complete ? gross : null };
}
export function receiptState(row: TradingRow): string {
  if (row.state === "queued") return "Queued";
  if (row.state === "pulled") return "Picked up; effect unconfirmed";
  if (row.state !== "done" || typeof row.status !== "number") return "Outcome unknown";
  if (row.status >= 400) return "Refused by backend";
  if (row.status >= 200 && row.status < 300) return row.action === "restart" ? "Restart request recorded" : "Backend response recorded";
  return "Outcome unknown";
}
export function workerReading(row: TradingRow, snapshotFresh: boolean | null): string {
  if (row.loaded === false) return "No heartbeat recorded";
  if (row.loaded !== true) return "Heartbeat unavailable";
  const age = number(row.heartbeatAge);
  if (age === null || age < -5) return "Heartbeat time unavailable";
  if (age > 120) return "Stale at snapshot";
  return snapshotFresh === true ? "Recent at snapshot" : "Historical heartbeat";
}
