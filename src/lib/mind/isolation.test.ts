import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { guardMindEnv, resolveMindProjectConfig } from "./isolation.ts";
import { FORBIDDEN_REFS } from "./registry.ts";

describe("Mind Supabase environment isolation", () => {
  it("uses explicit Mind project configuration before generic integration values", () => {
    const config = resolveMindProjectConfig({
      MIND_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co",
      MIND_SUPABASE_PROJECT_REF: "abcdefghijklmnopqrst",
      SUPABASE_URL: "https://uvwxyzabcdefghijklmn.supabase.co",
    });
    assert.deepEqual(config, { mindUrl: "https://abcdefghijklmnopqrst.supabase.co", mindRef: "abcdefghijklmnopqrst" });
  });

  it("derives the project ref from the standard Vercel Supabase integration URL", () => {
    const config = resolveMindProjectConfig({ SUPABASE_URL: "https://uvwxyzabcdefghijklmn.supabase.co" });
    assert.deepEqual(config, { mindUrl: "https://uvwxyzabcdefghijklmn.supabase.co", mindRef: "uvwxyzabcdefghijklmn" });
    assert.equal(guardMindEnv({ databaseUrl: "postgresql://db.example.invalid/mind", ...config }).ok, true);
  });

  it("fails closed when the standard integration URL points to a forbidden project", () => {
    const ref = FORBIDDEN_REFS[0]!;
    const config = resolveMindProjectConfig({ SUPABASE_URL: "https://" + ref + ".supabase.co" });
    const result = guardMindEnv({ databaseUrl: "postgresql://db.example.invalid/mind", ...config });
    assert.equal(result.ok, false);
  });

  it("rejects an explicit project ref that disagrees with the selected URL", () => {
    const config = resolveMindProjectConfig({
      MIND_SUPABASE_PROJECT_REF: "abcdefghijklmnopqrst",
      SUPABASE_URL: "https://uvwxyzabcdefghijklmn.supabase.co",
    });
    assert.equal(guardMindEnv({ databaseUrl: "postgresql://db.example.invalid/mind", ...config }).ok, false);
  });

  it("keeps the existing database URL forbidden-project check", () => {
    const ref = FORBIDDEN_REFS[0]!;
    assert.equal(guardMindEnv({ databaseUrl: "postgresql://db." + ref + ".supabase.co/postgres" }).ok, false);
  });
});
