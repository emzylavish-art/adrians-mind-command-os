/** Which optional auth plugins the live database can actually serve. */
export type AuthSchemaSupport = { twoFactor: boolean; passkey: boolean };

export type AuthSchemaRow = {
  two_factor_column: boolean;
  two_factor_table: boolean;
  passkey_table: boolean;
};

export const AUTH_SCHEMA_PROBE = `
select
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

/** A missing column or table must keep the site usable instead of failing every session read. */
export function authSchemaSupport(row: Partial<AuthSchemaRow> | null | undefined): AuthSchemaSupport {
  return {
    twoFactor: row?.two_factor_column === true && row?.two_factor_table === true,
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
    return { twoFactor: false, passkey: false };
  }
}
