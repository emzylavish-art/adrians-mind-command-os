import type { Sql } from "../db.ts";

export type AccountProfileRecord = { profile: Record<string, unknown>; revision: string };
const columns = 'profile_json as "profile", revision::text';

export async function readAccountProfile(sql: Sql, owner: string): Promise<AccountProfileRecord | null> {
  const [record] = await sql.query<AccountProfileRecord>(
    `select ${columns} from mind_account_profile where user_id=$1`,
    [owner],
  );
  return record ?? null;
}

/** Optimistic revision checks prevent a stale device from overwriting newer profile edits. */
export async function saveAccountProfile(
  sql: Sql,
  owner: string,
  profile: Record<string, unknown>,
  revision: string | null,
): Promise<AccountProfileRecord | undefined> {
  const encoded = JSON.stringify(profile);
  if (revision === null) {
    const [created] = await sql.query<AccountProfileRecord>(
      `insert into mind_account_profile(user_id,profile_json)
        values($1,$2::jsonb) on conflict do nothing returning ${columns}`,
      [owner, encoded],
    );
    return created;
  }
  const [updated] = await sql.query<AccountProfileRecord>(
    `update mind_account_profile
      set profile_json=$2::jsonb, revision=case when profile_json is distinct from $2::jsonb then gen_random_uuid() else revision end
      where user_id=$1 and revision=$3::uuid returning ${columns}`,
    [owner, encoded, revision],
  );
  return updated;
}
