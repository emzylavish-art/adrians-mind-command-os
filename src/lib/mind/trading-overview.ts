export const FLEET_ORIGIN = "https://fleet-control-desk.operation-beat-magnus.workers.dev";
export const ADRIAN_TRADING_ORIGIN = "https://adrians-mind.vercel.app";
export const OVERVIEW_MESSAGE = "adrian-paper-overview-v1";

export type PaperOverview = {
  role: "owner" | "member";
  hasSnapshot: boolean;
  liveLocked: true;
  bridgeFresh: boolean | null;
  bridgeAgeMs: number | null;
  generatedAt: string | null;
  equity: number | null;
  cash: number | null;
  openPositions: number | null;
  paused: boolean | null;
  gateMet: boolean | null;
  elapsedDays: number | null;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function nonnegative(value: unknown): number | null {
  const n = finite(value);
  return n !== null && n >= 0 ? n : null;
}
function count(value: unknown): number | null {
  const n = nonnegative(value);
  return n !== null && Number.isSafeInteger(n) ? n : null;
}
function bool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}
export function readPaperOverview(message: unknown, nonce: string): PaperOverview | null {
  if (!record(message) || message.type !== OVERVIEW_MESSAGE || message.nonce !== nonce || !record(message.summary)) return null;
  const s = message.summary;
  if ((s.role !== "owner" && s.role !== "member") || s.liveLocked !== true || typeof s.hasSnapshot !== "boolean") return null;
  const present = s.hasSnapshot;
  const at = s.generatedAt;
  return {
    role: s.role,
    hasSnapshot: present,
    liveLocked: true,
    bridgeFresh: s.role === "owner" && present ? bool(s.bridgeFresh) : null,
    bridgeAgeMs: s.role === "owner" && present ? nonnegative(s.bridgeAgeMs) : null,
    generatedAt: present && typeof at === "string" && at.length <= 40 && Number.isFinite(Date.parse(at)) ? at : null,
    equity: present ? finite(s.equity) : null,
    cash: present ? finite(s.cash) : null,
    openPositions: present ? count(s.openPositions) : null,
    paused: present && s.role === "owner" ? bool(s.paused) : null,
    gateMet: present && s.role === "owner" ? bool(s.gateMet) : null,
    elapsedDays: present && s.role === "owner" ? count(s.elapsedDays) : null,
  };
}
