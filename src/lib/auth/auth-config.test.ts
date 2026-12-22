import assert from "node:assert/strict";
import test from "node:test";
import { PREVIEW_CLIENT_ID } from "./preview.ts";
import { resolveAuthDeployment } from "./auth-config.ts";
import { readFileSync } from "node:fs";

const hostedDefaults = { GROK_PROJECT_ID: "project-123", VERCEL: "1", VERCEL_ENV: "production" };

test("workspace preview uses only an injected client secret", () => {
  const missingSecret = resolveAuthDeployment({});
  assert.equal(missingSecret.workspacePreview, true);
  assert.equal(missingSecret.clientId, PREVIEW_CLIENT_ID);
  assert.equal(missingSecret.clientSecret, undefined);
  assert.equal(missingSecret.storageReady, true);
  assert.equal(missingSecret.federatedConfigured, false);

  const ready = resolveAuthDeployment({ GROK_AUTH_CLIENT_SECRET: "runtime-preview-secret" });
  assert.equal(ready.workspacePreview, true);
  assert.equal(ready.clientId, PREVIEW_CLIENT_ID);
  assert.equal(ready.storageReady, true);
  assert.equal(ready.federatedConfigured, true);
});

test("hosted deployments require per-app credentials and durable Postgres", () => {
  const hosted = { GROK_PROJECT_ID: "project-123", VERCEL: "1", VERCEL_ENV: "production" };
  const missingCredentials = resolveAuthDeployment(hosted);
  assert.equal(missingCredentials.workspacePreview, false);
  assert.equal(missingCredentials.clientId, undefined);
  assert.equal(missingCredentials.storageReady, false);
  assert.equal(missingCredentials.federatedConfigured, false);

  const missingDatabase = resolveAuthDeployment({
    ...hosted, GROK_AUTH_CLIENT_ID: "app-client", GROK_AUTH_CLIENT_SECRET: "app-secret",
  });
  assert.equal(missingDatabase.storageReady, false);
  assert.equal(missingDatabase.federatedConfigured, false);
  const missingBaseURL = resolveAuthDeployment({
    ...hosted, GROK_AUTH_CLIENT_ID: "app-client", GROK_AUTH_CLIENT_SECRET: "app-secret",
    DATABASE_URL: "postgres://db.example.test/mind", BETTER_AUTH_SECRET: "a-production-secret-that-is-at-least-32-characters",
  });
  assert.equal(missingBaseURL.storageReady, false);
  assert.equal(missingBaseURL.federatedConfigured, false);
  const invalidBaseURL = resolveAuthDeployment({
    ...hostedDefaults, GROK_AUTH_CLIENT_ID: "app-client", GROK_AUTH_CLIENT_SECRET: "app-secret",
    DATABASE_URL: "postgres://db.example.test/mind", BETTER_AUTH_URL: "http://adrians-mind.vercel.app",
    BETTER_AUTH_SECRET: "a-production-secret-that-is-at-least-32-characters",
  });
  assert.equal(invalidBaseURL.storageReady, false);
  assert.equal(invalidBaseURL.federatedConfigured, false);
  const missingSecret = resolveAuthDeployment({
    ...hosted, GROK_AUTH_CLIENT_ID: "app-client", GROK_AUTH_CLIENT_SECRET: "app-secret",
    DATABASE_URL: "postgres://db.example.test/mind", BETTER_AUTH_URL: "https://adrians-mind.vercel.app",
  });
  assert.equal(missingSecret.storageReady, false);
  assert.equal(missingSecret.federatedConfigured, false);
  const weakSecret = resolveAuthDeployment({
    ...hosted, GROK_AUTH_CLIENT_ID: "app-client", GROK_AUTH_CLIENT_SECRET: "app-secret",
    DATABASE_URL: "postgres://db.example.test/mind", BETTER_AUTH_URL: "https://adrians-mind.vercel.app",
    BETTER_AUTH_SECRET: "too-short",
  });
  assert.equal(weakSecret.storageReady, false);
  assert.equal(weakSecret.federatedConfigured, false);

  const ready = resolveAuthDeployment({
    ...hosted, GROK_AUTH_CLIENT_ID: "app-client", GROK_AUTH_CLIENT_SECRET: "app-secret",
    DATABASE_URL: "postgres://db.example.test/mind", BETTER_AUTH_URL: "https://adrians-mind.vercel.app", BETTER_AUTH_SECRET: "a-production-secret-that-is-at-least-32-characters",
  });
  assert.equal(ready.storageReady, true);
  assert.equal(ready.federatedConfigured, true);
  assert.equal(ready.databaseUrl, "postgres://db.example.test/mind");
  assert.equal(ready.baseURL, "https://adrians-mind.vercel.app");
  assert.equal(ready.betterAuthSecret, "a-production-secret-that-is-at-least-32-characters");
});

test("Vercel local development remains a local preview", () => {
  for (const environment of [
    { VERCEL: "1", VERCEL_ENV: "development" },
    { VERCEL: "1", VERCEL_ENV: "development", GROK_PROJECT_ID: "local-project" },
  ]) {
    const config = resolveAuthDeployment(environment);
    assert.equal(config.workspacePreview, true);
    assert.equal(config.storageReady, true);
  }
});

test("Vercel preview deployments are hosted deployments, not sandbox previews", () => {
  const config = resolveAuthDeployment({
    VERCEL: "1", VERCEL_ENV: "preview", GROK_AUTH_CLIENT_SECRET: "runtime-secret",
  });
  assert.equal(config.workspacePreview, false);
  assert.equal(config.clientId, undefined);
  assert.equal(config.storageReady, false);
  assert.equal(config.federatedConfigured, false);
});

test("explicit auth disable wins even when all credentials exist", () => {
  const config = resolveAuthDeployment({
    VITE_AUTH_ENABLED: "false", GROK_PROJECT_ID: "project-123",
    GROK_AUTH_CLIENT_ID: "app-client", GROK_AUTH_CLIENT_SECRET: "app-secret",
    DATABASE_URL: "postgres://db.example.test/mind", BETTER_AUTH_URL: "https://adrians-mind.vercel.app",
    BETTER_AUTH_SECRET: "a-production-secret-that-is-at-least-32-characters",
  });
  assert.equal(config.enabled, false);
  assert.equal(config.storageReady, true);
  assert.equal(config.federatedConfigured, false);
});

test("hosted auth without durable storage is surfaced as retryable unavailable", () => {
  const server = readFileSync(new URL("./server.ts", import.meta.url), "utf8");
  const route = readFileSync(new URL("../../routes/api/auth/$.ts", import.meta.url), "utf8");
  assert.ok(server.includes('Promise.reject(new SessionResolutionError("session_unavailable"))'));
  assert.ok(route.includes("if (error instanceof SessionResolutionError) return denied(error.message, error.status);"));
});
