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
    openPositions: present && s.role === "owner" ? count(s.openPositions) : null,
    paused: present && s.role === "owner" ? bool(s.paused) : null,
    gateMet: present && s.role === "owner" ? bool(s.gateMet) : null,
    elapsedDays: present && s.role === "owner" ? count(s.elapsedDays) : null,
  };
}

export const BOOK_MESSAGE = "adrian-paper-book-v2";
export const BOOK_TTL_MS = 10 * 60 * 1000;
export type TradingRow = Record<string, string | number | boolean | null>;
type Row = TradingRow;
type Decision = { details: Row; judges: Row[] | null };
export type PaperBook = PaperOverview & {
  positions: Row[] | null;
  decisions: Decision[] | null;
  agents: Row[] | null;
  curve: Row[] | null;
  transactions: Row[] | null;
  risk: Row[] | null;
  gate: Row | null;
  metrics: Row | null;
  audit: Row[] | null;
  forecasts: Row[] | null;
  actions: Row[] | null;
  checks: Row[] | null;
  clockStartedAt: string | null;
  pauseReason: string | null;
  humanAlert: boolean | null;
};
const schema = {
  position: { symbol: "s", side: "s", status: "s", size: "n", entry: "n", mark: "n", pnl: "n", openedAt: "s", closedAt: "s" },
  decision: { symbol: "s", direction: "s", status: "s", riskStatus: "s", confidence: "n", size: "n", timestamp: "s", critic: "s", riskReason: "s", forecastStatus: "s", forecastRefusal: "s" },
  judge: { role: "s", direction: "s", confidence: "n" },
  agent: { name: "s", loaded: "b", heartbeatAge: "n", lastHeartbeat: "s" },
  curve: { date: "s", equity: "n", realized: "n", unrealized: "n", fees: "n", net: "n" },
  transaction: { kind: "s", amount: "n", timestamp: "s", status: "s" },
  risk: { name: "s", value: "n" },
  gate: { reason: "s", closedTrades: "n", approval: "b", expectancy: "b", soakMet: "b", promotionAllowed: "b", forecastDays: "n", requiredDays: "n", daysMet: "b", noRiskBreach: "b", closedTradesMet: "b", drawdownMet: "b", noCriticalCrash: "b", soakSeconds: "n", requiredSoakSeconds: "n" },
  metrics: { drawdown: "n", fees: "n", riskVetoRate: "n", eventsPerMinute: "n", decisionLatency: "n", feesToday: "n", feesPerDay: "n", forecastToFillMs: "n", forecastToFillSamples: "n" },
  audit: { action: "s", timestamp: "s", live: "b" },
  forecast: { symbol: "s", timestamp: "s", modelStatus: "s", method: "s" },
  action: { action: "s", state: "s", status: "n", timestamp: "s" },
  check: { name: "s", ok: "b", reason: "s" },
} as const;
type Shape = Record<string, "s" | "n" | "b">;
function project(value: unknown, shape: Shape): Row | null {
  if (!record(value)) return null;
  return Object.fromEntries(Object.entries(shape).map(([key, kind]) => {
    const raw = value[key];
    return [key, kind === "s" ? typeof raw === "string" ? raw.slice(0, 240).replace(/[\u0000-\u001f\u007f]/g, " ") : null : kind === "n" ? finite(raw) : bool(raw)];
  }));
}
function rows(value: unknown, limit: number, shape: Shape): Row[] | null {
  if (!Array.isArray(value)) return null;
  return value.slice(0, limit).map(item => project(item, shape)).filter((item): item is Row => item !== null);
}
export function readPaperBook(message: unknown, nonce: string): PaperBook | null {
  if (!record(message) || message.type !== BOOK_MESSAGE || !record(message.summary)) return null;
  const base = readPaperOverview({ ...message, type: OVERVIEW_MESSAGE }, nonce);
  if (!base) return null;
  const s = message.summary;
  const owner = base.hasSnapshot && base.role === "owner";
  const decisions = owner && Array.isArray(s.decisions) ? s.decisions.slice(0, 40).filter(record).map(d => ({ details: project(d, schema.decision)!, judges: rows(d.judges, 12, schema.judge) })) : null;
  return {
    ...base, positions: owner ? rows(s.positions, 100, schema.position) : null, decisions,
    agents: owner ? rows(s.agents, 40, schema.agent) : null, curve: owner ? rows(s.curve, 180, schema.curve) : null,
    transactions: base.hasSnapshot ? rows(s.transactions, 40, schema.transaction) : null,
    risk: owner ? rows(s.risk, 20, schema.risk) : null, gate: owner ? project(s.gate, schema.gate) : null,
    metrics: owner ? project(s.metrics, schema.metrics) : null, audit: owner ? rows(s.audit, 40, schema.audit) : null,
    forecasts: owner ? rows(s.forecasts, 20, schema.forecast) : null,
    actions: owner ? rows(s.actions, 30, schema.action) : null,
    checks: owner ? rows(s.checks, 20, schema.check) : null,
    clockStartedAt: owner && typeof s.clockStartedAt === "string" && s.clockStartedAt.length <= 40 && Number.isFinite(Date.parse(s.clockStartedAt)) ? s.clockStartedAt : null,
    pauseReason: owner && typeof s.pauseReason === "string" ? s.pauseReason.slice(0,240).replace(/[\u0000-\u001f\u007f]/g," ") : null,
    humanAlert: owner ? bool(s.humanAlert) : null,
  };
}

export type SharedBook = { book: PaperBook; receivedAt: number };
let active: (SharedBook & { owner: string }) | null = null;
const sharedListeners = new Set<() => void>();
function publishBookChange() { for (const listener of sharedListeners) listener(); }
export function subscribeSharedBook(listener: () => void) { sharedListeners.add(listener); return () => { sharedListeners.delete(listener); }; }
export function clearSharedBook() { if (active) { active = null; publishBookChange(); } }
export function shareBook(owner: string, book: PaperBook, now = Date.now()) {
  if (!owner || owner === "dev-user") return false;
  if (!Number.isFinite(now)) return false;
  active = { owner, book, receivedAt: now };
  publishBookChange();
  return true;
}
export function sharedBook(owner: string | null | undefined, now = Date.now()): SharedBook | null {
  if (active && (!Number.isFinite(now) || now < active.receivedAt || now - active.receivedAt >= BOOK_TTL_MS)) active = null;
  if (!active || !owner || active.owner !== owner) return null;
  return { book: active.book, receivedAt: active.receivedAt };
}
export type TradingRead = "overview" | "positions" | "decisions" | "agents" | "risk" | "forecasts" | "performance" | "audit" | "capital" | "architecture" | "tools" | "health" | "controls";
export function tradingReadIntent(input: string): TradingRead | null {
  const t = input.trim().toLowerCase().replace(/[.!?]+$/, "");
  const explicit = /^\/?trading\s+(overview|positions|decisions|agents|risk|forecasts|performance|audit|capital|architecture|tools|health|controls)$/.exec(t);
  if (explicit) return explicit[1] as TradingRead;
  if (/^(?:what is|what are|explain|describe) (?:a|an|the concept of)\b/.test(t)) return null;
  if (!/^(?:please |eve[, ]+)?(?:what|which|why|how|is|are|show|list|read|check|explain|describe|tell me)\b/.test(t)) return null;
  if (/\b(?:place|execute|buy|sell|deposit|withdraw|unlock|change|delete|write|modify|send|create|build|implement)\b/.test(t)) return null;
  const contextual = /\b(?:adrian(?:['’]s)? trading|trading fleet|trading desk|paper book|paper account|paper positions|paper trades|paper equity|paper balance|risk veto|trading gate)\b/.test(t)
    || /\b(?:my|our|this)\b.*\b(?:trading|fleet)\b/.test(t)
    || /\b(?:trading|fleet)\s+(?:forecasts?|positions?|decisions?|risk|agents?|workers?|bots?|audit|health|controls?|runtime|performance|balances?|receipts?|architecture|tools|gate)\b/.test(t);
  const explicitAccountRead = /^(?:which trades are open|what trades are open|why did (?:the )?risk reject (?:a|the|this) trade|which agents are working|what is my paper account balance|what are the latest paper forecasts)$/.test(t);
  if (!contextual && !explicitAccountRead) return null;
  if (/architecture|interface|schema|integration|technical|api/.test(t)) return "architecture";
  if (/tools|capabilities/.test(t)) return "tools";
  if (/receipts?|control history|commands? status|pending controls/.test(t)) return "controls";
  if (/health|online|offline|runtime|stale|broken|unavailable|alerts?|uptime|connection|diagnostics?/.test(t)) return "health";
  if (/forecasts?|predictions?/.test(t)) return "forecasts";
  if (/gate|risk|drawdown|veto|reject/.test(t)) return "risk";
  if (/agents?|bots?|workers?/.test(t)) return "agents";
  if (/decisions?|votes?|last trading cycle/.test(t)) return "decisions";
  if (/open|closed|positions?|trades?/.test(t)) return "positions";
  if (/performance|profit|pnl|fees|strategy/.test(t)) return "performance";
  if (/audit|logs?/.test(t)) return "audit";
  if (/balance|capital|cash|transactions?/.test(t)) return "capital";
  return "overview";
}
const renderValue = (value: unknown): string => value === null || value === undefined ? "unavailable" : typeof value === "boolean" ? value ? "yes" : "no" : String(value);
const fields = (row: Row) => Object.entries(row).map(([key, value]) => key + ": " + renderValue(value)).join(" · ");
function renderRows(label: string, list: Row[] | null, limit = 12): string {
  if (list === null) return label + ": unavailable or not shared for this account.";
  if (!list.length) return label + ": no records in the shared snapshot.";
  return label + " (showing " + Math.min(limit, list.length) + " of " + list.length + " shared):\n" + list.slice(0, limit).map(row => "- " + fields(row)).join("\n");
}
export function tradingReadReceipt(intent: TradingRead, owner: string | null | undefined, halted: boolean, now = Date.now()): string {
  if (halted) return "Emergency stop is on. No Trading read ran.";
  if (!owner || owner === "dev-user") return "Sign in to Adrian’s Mind OS before reading Trading.";
  if (intent === "tools") return "Trading read-only tools: trading overview, trading positions, trading decisions, trading agents, trading risk, trading forecasts, trading performance, trading audit, trading capital, trading health, trading controls, trading architecture. Private records require explicit sharing from the Trading workspace. No order or wallet commands are available.";
  if (intent === "architecture") return "Trading architecture: private FastAPI doorman → authenticated bridge → Cloudflare desk → consent-bound, allowlisted paper book → temporary Adrian session → EVE operator reads in Chat, Build, Speak and Intelligence. The desk retains its own authentication and paper controls. Trading is hard-locked against live orders. No credentials or arbitrary command interfaces are shared. This describes the implemented branch contract, not a live connectivity check.";
  const current = sharedBook(owner, now);
  if (!current) return "Trading data is not shared or has expired. Open Trading, sign into the private desk and choose Share paper book. I cannot infer balances or current fleet status. No order was sent.";
  const b = current.book;
  const header = "Source: authenticated Trading desk; " + b.role + " paper book. Shared " + new Date(current.receivedAt).toISOString() + ". Snapshot timestamp: " + renderValue(b.generatedAt) + ". " + (b.bridgeFresh === true ? "Bridge reported reachable at sharing; current health is unverified." : b.bridgeFresh === false ? "Last saved book; bridge reported unavailable." : "Bridge health unavailable or not applicable.") + " Paper only; live locked. Not a live feed.";
  if (!b.hasSnapshot) return header + "\nNo account book was available.";
  let body: string;
  switch (intent) {
    case "positions": body = renderRows("Positions", b.positions); break;
    case "decisions": body = b.decisions === null ? "Decisions: unavailable for this book." : b.decisions.length ? b.decisions.slice(0, 5).map(({ judges, details }) => fields(details) + "\n" + renderRows("Judge votes", judges, 12)).join("\n\n") : "No decisions in this snapshot."; break;
    case "agents": body = renderRows("Worker readings at snapshot time", b.agents); break;
    case "risk": body = "Pause reason: " + renderValue(b.pauseReason) + " · Paused: " + renderValue(b.paused) + " · Gate met: " + renderValue(b.gateMet) + " · Full paper days: " + renderValue(b.elapsedDays) + "\n" + (b.gate ? fields(b.gate) : "Gate detail unavailable.") + "\n" + renderRows("Risk limits", b.risk); break;
    case "forecasts": body = renderRows("Recorded forecast events (not current prices)", b.forecasts); break;
    case "performance": body = (b.metrics ? fields(b.metrics) : "Performance metrics unavailable.") + "\n" + renderRows("Recent equity observations", b.curve?.slice(-12) ?? null); break;
    case "audit": body = renderRows("Ledger audit", b.audit); break;
    case "health": body = "Human alert: " + renderValue(b.humanAlert) + " · Pause reason: " + renderValue(b.pauseReason) + "\n" + renderRows("Worker readings", b.agents) + "\n" + renderRows("Infrastructure evidence", b.checks); break;
    case "controls": body = renderRows("Paper control receipts (response recorded is not proof of runtime effect)", b.actions); break;
    case "capital": body = "Paper equity (USDT): " + renderValue(b.equity) + " · Paper cash (USDT): " + renderValue(b.cash) + "\n" + renderRows("Paper cash movements", b.transactions); break;
    default: body = "Paper equity (USDT): " + renderValue(b.equity) + " · Paper cash (USDT): " + renderValue(b.cash) + " · Open positions: " + renderValue(b.openPositions) + " · Paused: " + renderValue(b.paused) + " · Gate met: " + renderValue(b.gateMet);
  }
  return header + "\n" + body;
}
