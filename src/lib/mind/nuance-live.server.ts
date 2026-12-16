import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Sql } from "../db.ts";
import { sharedIntegrationCircuits, type CircuitRegistry } from "./integration-resilience.ts";
import { resolveDatabaseUrl } from "../env.server.ts";
import { connectorTokenSecretStatus, decryptSecret, encryptSecret } from "./connectors/crypto.ts";
import {
  activeConversationIds,
  endUserIdFromHash,
  isConversationId,
  isNuanceKey,
  isSelectablePersona,
  mintNuanceSession,
  NUANCE_API_URL,
  publicNuanceError,
  publicPersonaRefusal,
  type MintResult,
} from "./nuance-live.ts";

export const NUANCE_SECRETS_PATH = process.env.NUANCE_SECRETS_PATH || join(homedir(), ".secrets", "nuance_live.env");
const NUANCE_CONNECTOR = "nuance";

const WORKTREE = "/tmp/adrian-visual-handoff";

export function isSafeSecretsPath(path: string): boolean {
  const absolute = resolve(path);
  if (absolute.startsWith(WORKTREE) || absolute.includes("/adrians-mind-command-os/")) return false;
  if (absolute.endsWith(".env") && absolute.includes("/.secrets/")) return true;
  return absolute === resolve(NUANCE_SECRETS_PATH);
}

export function readNuanceKey(path = NUANCE_SECRETS_PATH): string | null {
  if (!isSafeSecretsPath(path)) return null;
  let text = "";
  try {
    if (!existsSync(path)) return null;
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  for (const line of text.split("\n")) {
    const match = /^NUANCE_API_KEY=(.*)$/.exec(line.trim());
    if (!match) continue;
    const key = match[1]?.trim() ?? "";
    return isNuanceKey(key) ? key : null;
  }
  return null;
}

export function saveNuanceKey(key: string, path = NUANCE_SECRETS_PATH): { ok: true } | { ok: false; error: string } {
  if (!isNuanceKey(key)) return { ok: false, error: "That is not a Nuance key. Nothing was saved." };
  if (!isSafeSecretsPath(path)) return { ok: false, error: "This host cannot store the key." };
  let tmp = "";
  try {
    const dir = dirname(path);
    if ((existsSync(dir) && lstatSync(dir).isSymbolicLink()) || (existsSync(path) && lstatSync(path).isSymbolicLink())) {
      return { ok: false, error: "This host cannot store the key." };
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(tmp, `NUANCE_API_KEY=${key}\n`, { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch {
    if (tmp) { try { unlinkSync(tmp); } catch { /* ignore */ } }
    return { ok: false, error: "This host cannot store the key." };
  }
  return { ok: true };
}

export type NuanceKeyStoreDependencies = {
  sql?: Sql;
  env?: NodeJS.ProcessEnv;
  secret?: string;
  filePath?: string;
};

async function nuanceSql(deps: NuanceKeyStoreDependencies): Promise<Sql> {
  return deps.sql ?? (await import("../db.ts")).getSql();
}

function hasDurableNuanceStore(deps: NuanceKeyStoreDependencies): boolean {
  return Boolean(deps.sql || resolveDatabaseUrl(deps.env ?? process.env));
}

/** Hosted callers may use only the key saved by their own account. */
export async function readOwnerNuanceKey(userId: string, deps: NuanceKeyStoreDependencies = {}): Promise<string | null> {
  if (!userId || !userId.trim()) return null;
  if (hasDurableNuanceStore(deps)) {
    try {
      const rows = await (await nuanceSql(deps)).query<{ access_token_enc: string }>(
        "select access_token_enc from mind_oauth_connections where owner_id=$1 and connector=$2",
        [userId, NUANCE_CONNECTOR],
      );
      const saved = rows[0]?.access_token_enc ? decryptSecret(rows[0].access_token_enc, deps.secret) : null;
      if (saved && isNuanceKey(saved)) return saved;
    } catch {
      return null;
    }
  } else if (userId === "dev-user" && !(deps.env ?? process.env).VERCEL && !(deps.env ?? process.env).VERCEL_ENV) {
    const local = readNuanceKey(deps.filePath ?? NUANCE_SECRETS_PATH);
    if (local) return local;
  }
  return null;
}

/** Persist a Nuance key durably and encrypted for exactly one signed-in owner. */
export async function saveOwnerNuanceKey(
  userId: string,
  key: string,
  deps: NuanceKeyStoreDependencies = {},
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!userId || !userId.trim()) return { ok: false, error: "Sign in is required. Nothing was saved." };
  if (!isNuanceKey(key)) return { ok: false, error: "That is not a Nuance key. Nothing was saved." };
  if (!hasDurableNuanceStore(deps)) {
    if (userId === "dev-user" && !(deps.env ?? process.env).VERCEL && !(deps.env ?? process.env).VERCEL_ENV) return saveNuanceKey(key, deps.filePath ?? NUANCE_SECRETS_PATH);
    return { ok: false, error: "Account credential storage is unavailable. Nothing was saved." };
  }
  const secret = connectorTokenSecretStatus(deps.secret);
  if (!secret.ok) return { ok: false, error: "Credential encryption is not configured. Nothing was saved." };
  try {
    const encrypted = encryptSecret(key, secret.secret).ciphertext;
    await (await nuanceSql(deps)).query(
      `insert into mind_oauth_connections
       (owner_id,connector,access_token_enc,connected_at,token_type,scopes)
       values($1,$2,$3,now(),'api_key','video_call')
       on conflict(owner_id,connector) do update set
       access_token_enc=excluded.access_token_enc,connected_at=excluded.connected_at,
       token_type=excluded.token_type,scopes=excluded.scopes`,
      [userId, NUANCE_CONNECTOR, encrypted],
    );
    const confirmed = await readOwnerNuanceKey(userId, deps);
    return confirmed === key
      ? { ok: true }
      : { ok: false, error: "The key could not be confirmed after saving. Nothing was started." };
  } catch {
    return { ok: false, error: "The encrypted key could not be saved for this account." };
  }
}

export function ownerEndUserId(userId: string): string {
  const hex = createHash("sha256").update(userId).digest("hex");
  return endUserIdFromHash(hex);
}

export async function mintSavedNuanceSession(userId: string, camera: boolean): Promise<MintResult> {
  const key = await readOwnerNuanceKey(userId);
  if (!key) return { ok: false, error: "A Nuance key is not saved for this account.", status: 409 };
  const { sharedIntegrationCircuits } = await import("./integration-resilience.ts");
  return mintNuanceSession({
    key,
    endUserId: ownerEndUserId(userId),
    camera,
    circuits: sharedIntegrationCircuits,
    circuitKey: "owner:" + userId + ":nuance:session",
  });
}

export async function nuanceGet(
  userId: string,
  path: string,
  key: string,
  deps: { fetchImpl?: typeof fetch; circuits?: CircuitRegistry; signal?: AbortSignal } = {},
): Promise<{ ok: true; text: string } | { ok: false; error: string; status: number }> {
  const circuits = deps.circuits ?? sharedIntegrationCircuits;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const circuitKey = "owner:" + userId + ":nuance:session";
  const admitted = circuits.admit(circuitKey);
  if (!admitted.allowed) {
    return { ok: false, error: "Nuance is paused after repeated upstream failures. Nothing was started. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".", status: 503 };
  }
  try {
    const requestSignal = deps.signal ? AbortSignal.any([deps.signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
    let response: Response;
    try {
      response = await fetchImpl(`${NUANCE_API_URL}${path}`, {
        redirect: "error",
        headers: { authorization: `Bearer ${key}` },
        signal: requestSignal,
      });
    } catch {
      circuits.failure(circuitKey, { status: null });
      return { ok: false, error: "Nuance could not be reached. Nothing was started.", status: 502 };
    }
    let text = "";
    try {
      text = await response.text();
    } catch (caught) {
      const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
        (requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError");
      if (timedOut) {
        circuits.failure(circuitKey, { status: null });
        return { ok: false, error: "Nuance timed out. Nothing was started.", status: 504 };
      }
      // The status line arrived: a broken body read settles like any other answer.
      if (response.ok || (response.status !== 429 && response.status !== 408 && response.status < 500)) circuits.success(circuitKey);
      else circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers.get("retry-after") : null });
      return { ok: false, error: "Nuance returned an unreadable answer. Nothing was started.", status: 502 };
    }
    if (!response.ok) {
      if (response.status === 429 || response.status >= 500 || response.status === 408) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers.get("retry-after") : null });
      else circuits.success(circuitKey);
      return { ok: false, error: publicNuanceError(response.status, text), status: response.status };
    }
    circuits.success(circuitKey);
    return { ok: true, text };
  } catch {
    circuits.failure(circuitKey, { status: null });
    return { ok: false, error: "Nuance could not be reached. Nothing was started.", status: 502 };
  }
}

export async function listSavedActiveConversations(userId: string): Promise<{ ok: true; ids: string[] } | { ok: false; error: string; status: number }> {
  const key = await readOwnerNuanceKey(userId);
  if (!key) return { ok: false, error: "A Nuance key is not saved for this account.", status: 409 };
  const listed = await nuanceGet(userId, "/conversations/active", key);
  if (!listed.ok) return listed;
  const ids = activeConversationIds(listed.text);
  if (!ids) return { ok: false, error: "Nuance returned an unreadable call list. Nothing was started.", status: 502 };
  return { ok: true, ids };
}

export async function readSavedNuanceUsage(userId: string): Promise<{ ok: true; available: number; active: number } | { ok: false; error: string; status: number }> {
  const key = await readOwnerNuanceKey(userId);
  if (!key) return { ok: false, error: "A Nuance key is not saved for this account.", status: 409 };
  const usage = await nuanceGet(userId, "/usage", key);
  if (!usage.ok) return usage;
  try {
    const parsed = JSON.parse(usage.text) as { available_credits?: unknown; active_sessions?: unknown };
    const { available_credits: available, active_sessions: active } = parsed;
    if (typeof available !== "number" || !Number.isFinite(available) || typeof active !== "number" || !Number.isSafeInteger(active) || active < 0) throw new Error();
    return { ok: true, available, active };
  } catch {
    return { ok: false, error: "The video call could not be checked. Nothing was started.", status: 502 };
  }
}

export async function endSavedConversation(userId: string, id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isConversationId(id)) return { ok: false, error: "That call could not be ended." };
  const key = await readOwnerNuanceKey(userId);
  if (!key) return { ok: false, error: "A Nuance key is not saved for this account." };
  try {
    const response = await fetch(`${NUANCE_API_URL}/conversation/${id}/end`, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${key}`, "content-length": "0" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok && response.status !== 404) return { ok: false, error: "The video call could not be ended." };
    return { ok: true };
  } catch {
    return { ok: false, error: "Nuance could not be reached. The call was not ended." };
  }
}

export async function mintSavedNuanceSessionForPersona(
  userId: string,
  camera: boolean,
  personaId: string,
): Promise<MintResult> {
  if (!isSelectablePersona(personaId)) {
    return { ok: false, error: publicPersonaRefusal(personaId), status: 400 };
  }
  const key = await readOwnerNuanceKey(userId);
  if (!key) return { ok: false, error: "A Nuance key is not saved for this account.", status: 409 };
  const active = await listSavedActiveConversations(userId);
  if (!active.ok) return { ok: false, error: active.error, status: active.status };
  if (active.ids.length > 0) {
    return { ok: false, error: "A video call is already open. Nothing new was started.", status: 409 };
  }
  const usage = await readSavedNuanceUsage(userId);
  if (!usage.ok) return { ok: false, error: usage.error, status: usage.status };
  if (usage.active > 0) {
    return { ok: false, error: "A video call is already open. Nothing new was started.", status: 409 };
  }
  if (usage.available <= 0) {
    return { ok: false, error: "Nuance credits are used up for today. Nothing was started.", status: 429 };
  }
  return mintNuanceSession({
    key,
    endUserId: ownerEndUserId(userId),
    camera,
    personaId,
  });
}
