import { createHmac, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import type { Sql } from "../db.ts";

const maxFailures = 5;
const lockSeconds = 15 * 60;
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 } satisfies ScryptOptions;

export function validAccountPin(value: unknown): value is string {
  return typeof value === "string" && /^\d{6,12}$/.test(value);
}

function derive(pin: string, owner: string, secret: string, salt: string) {
  const input = createHmac("sha256", secret).update(JSON.stringify(["adrian-account-pin-v1", owner, pin])).digest();
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(input, salt, 32, scryptOptions, (error, key) => error ? reject(error) : resolve(key));
  });
}

export async function accountPinEnabled(sql: Sql, owner: string) {
  if (!owner?.trim()) return false;
  const [row] = await sql.query<{ enabled: boolean }>("select pin_hash is not null as enabled from mind_account_pin where user_id=$1", [owner]);
  return row?.enabled === true;
}

/** Reserve an attempt before checking the account password, including concurrent attempts. */
export async function reservePinManagement(sql: Sql, owner: string) {
  if (!owner?.trim()) return undefined;
  const [row] = await sql.query<{ revision: string }>(`
    insert into mind_account_pin(user_id,management_attempts,management_window_until)
      values($1,1,now() + make_interval(secs => $3))
    on conflict(user_id) do update set
      management_attempts=case when mind_account_pin.management_window_until > now() then mind_account_pin.management_attempts+1 else 1 end,
      management_window_until=case when mind_account_pin.management_window_until > now() then mind_account_pin.management_window_until else now() + make_interval(secs => $3) end
    where mind_account_pin.management_window_until is null or mind_account_pin.management_window_until <= now() or mind_account_pin.management_attempts < $2
    returning revision::text`, [owner, maxFailures, lockSeconds]);
  return row?.revision;
}

export async function saveAccountPin(sql: Sql, owner: string, revision: string, pin: string | null, secret: string) {
  if (!owner?.trim() || !revision?.trim()) return false;
  const salt = pin === null ? null : randomBytes(24).toString("hex");
  const hash = pin !== null && salt !== null ? `${salt}:${(await derive(pin, owner, secret, salt)).toString("hex")}` : null;
  const [row] = await sql.query(`update mind_account_pin set pin_hash=$3, revision=gen_random_uuid(),
      pin_failures=0,pin_locked_until=null,management_attempts=0,management_window_until=null
    where user_id=$1 and revision=$2::uuid returning revision`, [owner, revision, hash]);
  return Boolean(row);
}

type PinResult = "allowed" | "required" | "incorrect" | "locked" | "unavailable";

export async function authorizeAccountPin(sql: Sql, owner: string, value: unknown, secret: string | undefined): Promise<PinResult> {
  if (!owner?.trim()) return "unavailable";
  if (!sql.transaction) throw Error("Account PIN storage is unavailable.");
  return sql.transaction(async tx => {
    const [row] = await tx.query<{ pin_hash: string | null; locked: boolean; pin_failures: number; elapsed: boolean }>(`
      select pin_hash, pin_locked_until > now() as locked, pin_failures,
        pin_locked_until <= now() as elapsed
      from mind_account_pin where user_id=$1 for update`, [owner]);
    if (!row?.pin_hash) return "allowed";
    if (!secret) return "unavailable";
    if (row.locked) return "locked";
    if (!validAccountPin(value)) return "required";
    const [salt, expected] = row.pin_hash.split(":");
    if (!/^[a-f0-9]{48}$/.test(salt ?? "") || !/^[a-f0-9]{64}$/.test(expected ?? "")) throw Error("Account PIN storage could not be verified.");
    if (timingSafeEqual(Buffer.from(expected, "hex"), await derive(value, owner, secret, salt))) {
      await tx.query("update mind_account_pin set pin_failures=0,pin_locked_until=null where user_id=$1", [owner]);
      return "allowed";
    }
    const failures = (row.elapsed ? 0 : row.pin_failures) + 1;
    await tx.query(`update mind_account_pin set pin_failures=$2::integer,
      pin_locked_until=case when $2::integer >= $3::integer then now() + make_interval(secs => $4) else null end where user_id=$1`,
    [owner, failures, maxFailures, lockSeconds]);
    return failures >= maxFailures ? "locked" : "incorrect";
  });
}
