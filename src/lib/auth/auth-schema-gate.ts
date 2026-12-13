/** Verify required Better Auth tables separately from optional plugin support. */
export type AuthSchemaSupport = { available: boolean; core: boolean; twoFactor: boolean; twoFactorPartial: boolean; passkey: boolean };

export type AuthSchemaRow = {
  user_table: boolean;
  session_table: boolean;
  account_table: boolean;
  verification_table: boolean;
  two_factor_column: boolean;
  two_factor_table: boolean;
  passkey_table: boolean;
};

export const AUTH_SCHEMA_PROBE = `
select
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'user') as user_table,
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'session') as session_table,
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'account') as account_table,
  exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'verification') as verification_table,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'user' and column_name = 'twoFactorEnabled'
  ) as two_factor_column,
  exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'twoFactor'
  ) as two_factor_table,
  exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'passkey'
  ) as passkey_table
`;

/** Optional plugins may be absent; unavailable or partially applied schemas are never reported ready. */
export function authSchemaSupport(row: Partial<AuthSchemaRow> | null | undefined): AuthSchemaSupport {
  const hasTwoFactorColumn = row?.two_factor_column === true;
  const hasTwoFactorTable = row?.two_factor_table === true;
  return {
    available: row != null,
    core: row?.user_table === true && row?.session_table === true && row?.account_table === true && row?.verification_table === true,
    twoFactor: hasTwoFactorColumn && hasTwoFactorTable,
    twoFactorPartial: hasTwoFactorColumn !== hasTwoFactorTable,
    passkey: row?.passkey_table === true,
  };
}

export async function readAuthSchemaSupport(
  query: (sql: string) => Promise<{ rows?: Array<Partial<AuthSchemaRow>> }>,
): Promise<AuthSchemaSupport> {
  try {
    const result = await query(AUTH_SCHEMA_PROBE);
    return authSchemaSupport(result.rows?.[0]);
  } catch {
    return { available: false, core: false, twoFactor: false, twoFactorPartial: false, passkey: false };
  }
}
