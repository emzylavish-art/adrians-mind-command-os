import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, unlinkSync, existsSync, readdirSync, renameSync, lstatSync, openSync, closeSync } from "node:fs";
import { join, resolve, relative, sep, isAbsolute } from "node:path";
import { decryptSecret, encryptSecret } from "./crypto.ts";
import { localDataPath } from "../../local-data.ts";

export const CONNECTOR_IDS = [
  "notion",
  "youtube",
  "gmail",
  "google_calendar",
  "google_drive",
  "slack",
  "github",
  "vercel",
  "hyperbrowser",
] as const;

export type ConnectorId = (typeof CONNECTOR_IDS)[number];

export function isConnectorId(value: string): value is ConnectorId {
  return (CONNECTOR_IDS as readonly string[]).includes(value);
}

export const CONNECTOR_DISPLAY_NAMES: Record<ConnectorId, string> = {
  notion: "Notion",
  youtube: "YouTube",
  gmail: "Gmail",
  google_calendar: "Google Calendar",
  google_drive: "Google Drive",
  slack: "Slack",
  github: "GitHub",
  vercel: "Vercel",
  hyperbrowser: "Hyperbrowser",
};

export type StoredConnection = {
  connector: ConnectorId;
  ownerId: string;
  accessTokenEnc: string;
  /** Public OAuth DCR client identifier; never a bearer credential. */
  clientId?: string;
  /** Unique authorization instance, independent of timestamps and labels. */
  grantGeneration?: string;
  /** Verified provider subject; display email is never an identity key. */
  externalAccountId?: string;
  refreshTokenEnc?: string;
  workspaceName?: string;
  workspaceId?: string;
  botId?: string;
  accountLabel?: string;
  connectedAt: string;
  tokenType?: string;
  scopes?: string;
  expiresAt?: string;
  scopeEvidence?: "provider" | "requested" | "unknown";
};

export type ConnectionAccountPublic = {
  accountId: string;
  accountLabel?: string;
  connectedAt: string;
  scopes?: string[];
  scopeEvidence?: "provider" | "requested" | "unknown";
  authorization?: "saved" | "expired";
  expiresAt?: string;
  recovery?: { status: string; detail: string; at: string };
};

export type ConnectionPublic = {
  connector: ConnectorId;
  accountId?: string;
  accounts?: ConnectionAccountPublic[];
  state: "connected" | "not_configured" | "not_connected";
  detail: string;
  workspaceName?: string;
  accountLabel?: string;
  connectedAt?: string;
  workspaceId?: string;
  scopes?: string[];
  authorization?: "saved" | "expired";
  expiresAt?: string;
  scopeEvidence?: "provider" | "requested" | "unknown";
  recovery?: { status: string; detail: string; at: string };
};

export type PendingOAuth = {
  state: string;
  ownerId: string;
  connector: ConnectorId;
  codeVerifier: string;
  redirectUri: string;
  createdAt: string;
  scopes?: string;
  /** Public OAuth DCR client identifier for token exchange after the browser callback. */
  clientId?: string;
};

let directory = localDataPath("mind-connectors");

export function setConnectorDirectory(next: string) {
  directory = next;
}

export function connectorDirectory() {
  return directory;
}

function ownerFile(ownerId: string, name: string) {
  const hash = createHash("sha256").update(ownerId).digest("hex");
  return join(directory, hash, name);
}

function ensureOwnerDir(ownerId: string) {
  mkdirSync(join(directory, createHash("sha256").update(ownerId).digest("hex")), { recursive: true });
}

function gmailAccountsDir(ownerId: string) {
  return ownerFile(ownerId, "gmail-accounts");
}
function gmailAccountFile(ownerId: string, externalAccountId: string) {
  const key = createHash("sha256").update(externalAccountId).digest("hex");
  return join(gmailAccountsDir(ownerId), `${key}.json`);
}
function isSymlink(file: string): boolean {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

function writeLocalGmailArchive(conn: StoredConnection) {
  if (conn.connector !== "gmail" || !conn.externalAccountId) return;
  const dir = gmailAccountsDir(conn.ownerId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeOwnerJsonAtomic(gmailAccountFile(conn.ownerId, conn.externalAccountId), conn);
}
export function listLocalGmailConnections(ownerId: string): StoredConnection[] {
  const rows = new Map<string, StoredConnection>();
  const dir = gmailAccountsDir(ownerId);
  if (existsSync(dir)) for (const name of readdirSync(dir).filter(item => item.endsWith(".json"))) {
    const file = join(dir, name);
    if (isSymlink(file)) continue;
    try {
      const row = JSON.parse(readFileSync(file, "utf8")) as StoredConnection;
      if (row.ownerId === ownerId && row.connector === "gmail" && row.externalAccountId) rows.set(row.externalAccountId, row);
    } catch { /* Ignore an unreadable archive file; it is not exposed as connected. */ }
  }
  const active = readConnection(ownerId, "gmail");
  if (active?.externalAccountId) rows.set(active.externalAccountId, active);
  else if (active && !rows.size) rows.set(`legacy:${active.connectedAt}`, active);
  return [...rows.values()].sort((a,b) => b.connectedAt.localeCompare(a.connectedAt));
}
export function readGmailConnection(ownerId: string, accountId: string): StoredConnection | null {
  return listLocalGmailConnections(ownerId).find(row =>
    row.externalAccountId === accountId || row.accountLabel?.toLowerCase() === accountId.toLowerCase() || row.connectedAt === accountId
  ) ?? null;
}
function writeOwnerJsonAtomic(file: string, value: unknown) {
  if (isSymlink(file)) throw new Error("Refusing to write connector state through a symbolic link.");
  const temp = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  } catch (error) {
    try { unlinkSync(temp); } catch { /* ignore cleanup error */ }
    throw error;
  }
}

export function saveConnection(conn: StoredConnection) {
  ensureOwnerDir(conn.ownerId);
  writeLocalGmailArchive(conn);
  writeOwnerJsonAtomic(ownerFile(conn.ownerId, `${conn.connector}.json`), conn);
}

export function readConnection(ownerId: string, connector: ConnectorId): StoredConnection | null {
  try {
    const file = ownerFile(ownerId, `${connector}.json`);
    if (isSymlink(file)) return null;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as StoredConnection;
    if (parsed.ownerId !== ownerId || parsed.connector !== connector) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearConnection(ownerId: string, connector: ConnectorId, expectedConnectedAt?: string, accountId?: string) {
  const active = readConnection(ownerId, connector);
  const selected = connector === "gmail" && accountId ? readGmailConnection(ownerId, accountId) : active;
  if (connector === "gmail" && accountId && !selected) throw new Error("That Gmail account is no longer connected. Refresh before disconnecting.");
  if (expectedConnectedAt && selected?.connectedAt !== expectedConnectedAt) throw new Error("The selected connection changed. Refresh before disconnecting.");
  if (selected) saveLocalOAuthRecovery(ownerId, connector, { connectionAt: selected.connectedAt, status: "revocation_unknown", detail: "Local access removed. Provider-side revocation is not yet confirmed.", at: new Date().toISOString() });
  const workspace = connector === "notion" ? selected?.workspaceId : null;
  if (workspace) {
    const archived = workspaceFile(ownerId, workspace);
    if (existsSync(archived)) unlinkSync(archived);
  }
  if (connector === "gmail") {
    if (selected?.externalAccountId) {
      const archive = gmailAccountFile(ownerId, selected.externalAccountId);
      if (existsSync(archive)) unlinkSync(archive);
    }
    if (active?.connectedAt === selected?.connectedAt) {
      const file = ownerFile(ownerId, "gmail.json");
      if (existsSync(file)) unlinkSync(file);
      const remaining = listLocalGmailConnections(ownerId)[0];
      if (remaining) writeOwnerJsonAtomic(file, remaining);
    }
    return selected;
  }
  const path = ownerFile(ownerId, `${connector}.json`);
  if (existsSync(path)) unlinkSync(path);
  if (existsSync(pendingDir())) {
    for (const name of readdirSync(pendingDir())) {
      const file = pendingOAuthPath(name.replace(/\.json$/, ""));
      if (!file || !name.endsWith(".json")) continue;
      try {
        const entry = JSON.parse(readFileSync(file, "utf8")) as PendingOAuth;
        if (entry.ownerId === ownerId && entry.connector === connector) unlinkSync(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
  return selected;
}

export type OAuthRecovery = { connectionAt: string; status: string; detail: string; at: string };

function localOAuthRecoveryRows(ownerId: string, connector: ConnectorId): OAuthRecovery[] {
  try {
    const value = JSON.parse(readFileSync(ownerFile(ownerId, `${connector}-recovery.json`), "utf8")) as unknown;
    // Read compatibility with the first single-record format.
    const rows = Array.isArray(value) ? value : [value];
    return rows.filter((row): row is OAuthRecovery => !!row && typeof row === "object" && typeof row.connectionAt === "string" && typeof row.status === "string" && typeof row.detail === "string" && typeof row.at === "string");
  } catch { return []; }
}

/** Sanitized security metadata deliberately outlives credential removal and later reconnects. */
export function saveLocalOAuthRecovery(ownerId: string, connector: ConnectorId, recovery: OAuthRecovery): void {
  ensureOwnerDir(ownerId);
  const file = ownerFile(ownerId, `${connector}-recovery.json`);
  const rows = [recovery, ...localOAuthRecoveryRows(ownerId, connector).filter((row) => row.connectionAt !== recovery.connectionAt)];
  // Retain every unresolved revocation; bound only historical resolved records.
  let resolved = 0;
  const kept = rows.filter((row) => row.status === "revocation_unknown" || ++resolved <= 20);
  writeOwnerJsonAtomic(file, kept);
}

export function readLocalOAuthRecovery(ownerId: string, connector: ConnectorId, connectionAt?: string): OAuthRecovery | null {
  const rows = localOAuthRecoveryRows(ownerId, connector).sort((a, b) => b.at.localeCompare(a.at));
  if (connectionAt) return rows.find((row) => row.connectionAt === connectionAt) ?? null;
  return rows.find((row) => row.status === "revocation_unknown") ?? rows[0] ?? null;
}

export function getAccessToken(ownerId: string, connector: ConnectorId): string | null {
  const conn = readConnection(ownerId, connector);
  if (!conn) return null;
  return decryptSecret(conn.accessTokenEnc);
}

export function getRefreshToken(ownerId: string, connector: ConnectorId): string | null {
  const conn = readConnection(ownerId, connector);
  if (!conn?.refreshTokenEnc) return null;
  return decryptSecret(conn.refreshTokenEnc);
}

export function sameExternalAccount(previous: StoredConnection | null, incoming: { workspaceId?: string; externalAccountId?: string; accountLabel?: string }): boolean {
  if (!previous) return false;
  if (previous.workspaceId || incoming.workspaceId) return Boolean(previous.workspaceId && previous.workspaceId === incoming.workspaceId);
  return Boolean(previous.externalAccountId && previous.externalAccountId === incoming.externalAccountId);
}

function notionWorkspaceDir(owner: string) {
  return ownerFile(owner, "notion-workspaces");
}
function workspaceFile(owner: string, id: string) {
  return join(notionWorkspaceDir(owner), createHash("sha256").update(id).digest("hex") + ".json");
}
function archiveWorkspace(conn: StoredConnection) {
  if (!conn.workspaceId) return;
  mkdirSync(notionWorkspaceDir(conn.ownerId), { recursive: true, mode: 0o700 });
  writeOwnerJsonAtomic(workspaceFile(conn.ownerId, conn.workspaceId), conn);
}
export function localNotionWorkspaces(owner: string): StoredConnection[] {
  const active = readConnection(owner, "notion");
  const dir = notionWorkspaceDir(owner);
  const rows = new Map<string, StoredConnection>();
  if (existsSync(dir)) for (const name of readdirSync(dir).filter((item) => item.endsWith(".json"))) {
    const row = JSON.parse(readFileSync(join(dir, name), "utf8")) as StoredConnection;
    if (row.ownerId === owner && row.connector === "notion" && row.workspaceId) rows.set(row.workspaceId, row);
  }
  if (active) rows.set(active.workspaceId || "legacy", active);
  return [...rows.values()];
}
export function selectLocalNotionWorkspace(owner: string, id: string) {
  const next = localNotionWorkspaces(owner).find((row) => (row.workspaceId || "legacy") === id);
  if (!next) throw new Error("That workspace is no longer connected.");
  const current = readConnection(owner, "notion");
  if (current) archiveWorkspace(current);
  saveConnection(next);
}

export function storeAccessToken(input: {
  ownerId: string;
  connector: ConnectorId;
  accessToken: string;
  clientId?: string;
  refreshToken?: string;
  workspaceName?: string;
  workspaceId?: string;
  botId?: string;
  accountLabel?: string;
  externalAccountId?: string;
  tokenType?: string;
  scopes?: string;
  expiresAt?: string;
  scopeEvidence?: "provider" | "requested" | "unknown";
}): StoredConnection {
  const access = encryptSecret(input.accessToken);
  const active = readConnection(input.ownerId, input.connector);
  if (input.connector === "gmail" && !input.externalAccountId) throw new Error("Google did not return a stable Gmail account identity. Reconnect after selecting the account.");
  const previous = input.connector === "notion" && input.workspaceId
    ? localNotionWorkspaces(input.ownerId).find((row) => row.workspaceId === input.workspaceId) ?? null
    : input.connector === "gmail" && input.externalAccountId
      ? readGmailConnection(input.ownerId, input.externalAccountId)
      : active;
  const refresh = input.refreshToken
    ? encryptSecret(input.refreshToken)
    : sameExternalAccount(previous, input) && previous?.refreshTokenEnc
      ? { ciphertext: previous.refreshTokenEnc }
      : undefined;
  const conn: StoredConnection = {
    connector: input.connector,
    ownerId: input.ownerId,
    accessTokenEnc: access.ciphertext,
    ...(input.clientId ? { clientId: input.clientId } : {}),
    grantGeneration: randomUUID(),
    externalAccountId: input.externalAccountId,
    refreshTokenEnc: refresh?.ciphertext,
    workspaceName: input.workspaceName,
    workspaceId: input.workspaceId,
    botId: input.botId,
    accountLabel: input.accountLabel,
    connectedAt: new Date().toISOString(),
    tokenType: input.tokenType,
    scopes: input.scopes,
    expiresAt: input.expiresAt,
    scopeEvidence: input.scopeEvidence,
  };
  if (input.connector === "notion" && input.workspaceId) {
    archiveWorkspace(conn);
    if (active && active.workspaceId !== input.workspaceId) return conn;
  }
  if (input.connector === "notion" && active?.workspaceId && !input.workspaceId) throw new Error("Notion did not identify the workspace.");
  saveConnection(conn);
  return conn;
}

export const OAUTH_STATE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
export const PENDING_OAUTH_TTL_MS = 10 * 60 * 1000;

export function isValidOAuthState(state: string): boolean {
  return typeof state === "string" && OAUTH_STATE_PATTERN.test(state) && !state.includes("\0");
}

function pendingDir(): string {
  return resolve(directory, "pending");
}

/** Resolve pending file path only when both the directory and entry are regular filesystem objects. */
export function pendingOAuthPath(state: string): string | null {
  if (!isValidOAuthState(state)) return null;
  const base = pendingDir();
  try {
    const directoryInfo = lstatSync(base);
    // A symlinked pending directory defeats lexical containment even when the
    // resolved filename appears to remain under the configured connector root.
    if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) return null;
  } catch {
    return null;
  }
  const candidate = resolve(base, `${state}.json`);
  const rel = relative(base, candidate);
  if (!rel || rel.startsWith("..") || isAbsolute(rel) || rel.includes(`..${sep}`)) return null;
  if (!candidate.startsWith(base + sep)) return null;
  try {
    const entryInfo = lstatSync(candidate);
    if (entryInfo.isSymbolicLink() || !entryInfo.isFile()) return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
  }
  return candidate;
}

export function pruneStalePendingOAuth(nowMs = Date.now()): number {
  const base = pendingDir();
  try {
    const directoryInfo = lstatSync(base);
    if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) return 0;
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of readdirSync(base)) {
    if (!name.endsWith(".json")) continue;
    const state = name.slice(0, -".json".length);
    const path = pendingOAuthPath(state);
    if (!path) continue;
    try {
      const pending = JSON.parse(readFileSync(path, "utf8")) as PendingOAuth;
      const created = Date.parse(pending.createdAt);
      if (!Number.isFinite(created) || nowMs - created > PENDING_OAUTH_TTL_MS) {
        // Re-check immediately before unlink so a replaced symlink is never
        // followed or treated as an expired pending-state file.
        const entryInfo = lstatSync(path);
        if (!entryInfo.isSymbolicLink() && entryInfo.isFile()) {
          unlinkSync(path);
          removed += 1;
        }
      }
    } catch {
      try {
        const entryInfo = lstatSync(path);
        if (!entryInfo.isSymbolicLink() && entryInfo.isFile()) {
          unlinkSync(path);
          removed += 1;
        }
      } catch {
        /* ignore missing, replaced, or inaccessible entries */
      }
    }
  }
  return removed;
}

export function savePendingOAuth(pending: PendingOAuth) {
  if (!isValidOAuthState(pending.state)) {
    throw new Error("Refusing to store OAuth pending state with an invalid state token.");
  }
  if (!isConnectorId(pending.connector)) {
    throw new Error("Refusing to store OAuth pending state with an unknown connector.");
  }
  ensureOwnerDir(pending.ownerId);
  mkdirSync(pendingDir(), { recursive: true });
  pruneStalePendingOAuth();
  const path = pendingOAuthPath(pending.state);
  if (!path) throw new Error("Invalid OAuth state path.");
  // Exclusive creation prevents a pre-existing symlink or file from being
  // followed/overwritten if a state token is unexpectedly reused.
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(pending), "utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * Single-use consume: validate state, enforce path containment + TTL, delete on read.
 * Returns null for invalid / missing / expired / corrupt entries.
 */
export function takePendingOAuth(state: string, nowMs = Date.now()): PendingOAuth | null {
  pruneStalePendingOAuth(nowMs);
  const path = pendingOAuthPath(state);
  if (!path) return null;
  const claimed = `${path}.claimed.${randomBytes(8).toString("hex")}`;
  try {
    // Atomic claim so concurrent callbacks cannot both consume the same state.
    renameSync(path, claimed);
  } catch {
    return null;
  }
  try {
    // rename moves a symlink itself; never read through it after the claim.
    const claimedInfo = lstatSync(claimed);
    if (claimedInfo.isSymbolicLink() || !claimedInfo.isFile()) {
      unlinkSync(claimed);
      return null;
    }
    const raw = readFileSync(claimed, "utf8");
    unlinkSync(claimed);
    const pending = JSON.parse(raw) as PendingOAuth;
    if (!pending || pending.state !== state) return null;
    if (!isConnectorId(pending.connector)) return null;
    const created = Date.parse(pending.createdAt);
    if (!Number.isFinite(created) || nowMs - created > PENDING_OAUTH_TTL_MS) return null;
    return pending;
  } catch {
    try {
      unlinkSync(claimed);
    } catch {
      /* ignore */
    }
    return null;
  }
}

export function newOAuthState(): { state: string; codeVerifier: string; codeChallenge: string } {
  const state = randomBytes(32).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { state, codeVerifier, codeChallenge };
}

/** Split a stored space-delimited scope string into a bounded public list. */
function publicScopes(raw: string | undefined): string[] | undefined {
  if (typeof raw !== "string") return undefined;
  const seen = new Set<string>();
  for (const part of raw.split(/[\s,]+/)) {
    const scope = part.trim();
    if (!scope || scope.length > 200 || /\p{Cc}/u.test(scope)) continue;
    seen.add(scope);
    if (seen.size >= 64) break;
  }
  return seen.size ? [...seen] : undefined;
}

/**
 * "saved" means a grant is stored. "expired" is a time-derived warning based on
 * the stored expiry timestamp, not proof that the provider revoked the grant;
 * the token refresh path remains the authority on whether renewal succeeded.
 */
function publicAuthorization(expiresAt: string | undefined, now: number): "saved" | "expired" {
  if (!expiresAt) return "saved";
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at)) return "saved";
  return at <= now ? "expired" : "saved";
}

export function toPublic(
  connector: ConnectorId,
  conn: StoredConnection | null,
  configured: boolean,
  now: number = Date.now(),
): ConnectionPublic {
  const name = CONNECTOR_DISPLAY_NAMES[connector];
  if (!configured) {
    return {
      connector,
      state: "not_configured",
      detail: `${name} OAuth is not configured on the server. Set the required client id, client secret, and redirect URI env vars. Nothing was connected.`,
    };
  }
  if (!conn) {
    return {
      connector,
      state: "not_connected",
      detail: `${name} is not connected. Press Connect to start OAuth. No token is stored.`,
    };
  }
  const label = conn.workspaceName || conn.accountLabel || name;
  const scopes = publicScopes(conn.scopes);
  const authorization = publicAuthorization(conn.expiresAt, now);
  const scopeEvidence = conn.scopeEvidence === "provider" || conn.scopeEvidence === "requested" || conn.scopeEvidence === "unknown"
    ? conn.scopeEvidence
    : conn.scopes
      ? "requested"
      : "unknown";
  const expiryNote = authorization === "expired"
    ? " The stored access token has reached its recorded expiry and must be renewed before reuse."
    : "";
  return {
    connector,
    state: "connected",
    detail: `Connected to ${label}${conn.connectedAt ? ` · since ${conn.connectedAt}` : ""}. Tokens stay on the server.${expiryNote}${["gmail", "google_calendar", "google_drive", "youtube"].includes(connector) && !conn.externalAccountId ? " Account identity is unavailable; a reconnect may be needed before reusing this grant’s refresh credential." : ""}`,
    workspaceName: conn.workspaceName,
    accountId: conn.externalAccountId || conn.connectedAt,
    accountLabel: conn.accountLabel,
    connectedAt: conn.connectedAt,
    ...(scopes ? { scopes } : {}),
    authorization,
    ...(conn.expiresAt ? { expiresAt: conn.expiresAt } : {}),
    scopeEvidence,
  };
}

/** Compare the exact grant before rotating credentials. Never re-creates a disconnected grant. */
export function replaceLocalGrant(expected: StoredConnection, next: StoredConnection): boolean {
  const active = readConnection(expected.ownerId, expected.connector);
  const current = expected.connector === "notion" && expected.workspaceId
    ? localNotionWorkspaces(expected.ownerId).find((row) => row.workspaceId === expected.workspaceId)
    : expected.connector === "gmail" && expected.externalAccountId
      ? readGmailConnection(expected.ownerId, expected.externalAccountId)
      : active;
  if (!current || current.connectedAt !== expected.connectedAt || current.accessTokenEnc !== expected.accessTokenEnc) return false;
  if (next.connector === "notion" && next.workspaceId) archiveWorkspace(next);
  if (expected.connector === "gmail" && expected.externalAccountId) {
    writeLocalGmailArchive(next);
    if (active?.externalAccountId === expected.externalAccountId && active.accessTokenEnc === expected.accessTokenEnc) saveConnection(next);
    return true;
  }
  if (active?.connectedAt === expected.connectedAt && active.accessTokenEnc === expected.accessTokenEnc) saveConnection(next);
  return true;
}
