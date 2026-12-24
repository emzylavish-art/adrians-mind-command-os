import { isPlaceholderStorageEmail, orderedEnabledAccounts, loadStorageAccountsConfig } from "./config.ts";
import { resolveStorageAccessToken, resolveStorageToken, isStorageAccountConnected } from "./credentials.ts";
import { appendStorageAudit } from "./audit.ts";
import { bumpLedgerUsed, readLedgerUsed, setLedgerUsed } from "./ledger.ts";
import { createDefaultProviders } from "./providers/index.ts";
import { rejectDisguisedExecutable, sanitizeFolderSegments, sanitizeStorageFileName, sniffMime } from "./safe-name.ts";
import {
  MAX_UPLOAD_BYTES,
  StorageHttpError,
  StorageMalformedReplyError,
  type AccountPublicStatus,
  type StorageAccountConfig,
  type StorageProvider,
  type StorageQuota,
  type StorageService,
  type StoreMediaInput,
  type StoreMediaResult,
  type StoreMediaSuccess,
} from "./types.ts";

export type RotationDeps = {
  providers?: Record<StorageService, StorageProvider>;
  env?: Record<string, string | undefined>;
  configPath?: string;
  auditPath?: string;
  ledgerPath?: string;
  circuits?: import("../../integration-resilience.ts").CircuitRegistry;
};

function nearCap(used: number, fileSize: number, cap: number, threshold: number): boolean {
  return used + fileSize > cap * threshold;
}

async function resolveUsed(
  provider: StorageProvider,
  token: string,
  account: StorageAccountConfig,
  ledgerPath?: string,
): Promise<{ used: number; quota: StorageQuota; quotaFailed: boolean }> {
  try {
    const quota = await provider.quota(token);
    if (quota.source === "live" && Number.isFinite(quota.usedBytes)) {
      // Keep ledger roughly in sync with live usage (never decreases remote; just mirrors).
      await setLedgerUsed(account.service, account.accountEmail, quota.usedBytes, ledgerPath);
      return { used: quota.usedBytes, quota, quotaFailed: false };
    }
  } catch {
    /* fall through to ledger */
  }
  const used = readLedgerUsed(account.service, account.accountEmail, ledgerPath);
  return { used, quota: { usedBytes: used, totalBytes: account.capBytes, source: "ledger" }, quotaFailed: true };
}

/**
 * Opt-in offload for Imagine images, camera captures, and attachments.
 * Picks Drive → Dropbox → OneDrive (configurable order). Switches when
 * used + fileSize > cap × threshold. NEVER deletes existing media.
 *
 * Wire from Imagine / camera / attach handlers — see WIRING.md.
 */
export async function storeMedia(input: StoreMediaInput, deps: RotationDeps = {}): Promise<StoreMediaResult> {
  if (!input.ownerId?.trim()) {
    return { ok: false, error: "Sign in is required.", code: "unauthorized" };
  }
  if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength === 0) {
    return { ok: false, error: "Upload body is empty.", code: "invalid_input" };
  }
  if (input.bytes.byteLength > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      error: `File exceeds the ${MAX_UPLOAD_BYTES} byte upload cap.`,
      code: "invalid_input",
    };
  }

  const fileName = sanitizeStorageFileName(input.fileName);
  if (rejectDisguisedExecutable(fileName, input.bytes)) {
    return { ok: false, error: "That file is not an image. A renamed program was rejected.", code: "invalid_input" };
  }
  const mimeType = input.mimeType?.trim() || sniffMime(input.bytes);
  const folderSegments = sanitizeFolderSegments(input.folderSegments ?? ["media"]);
  const config = loadStorageAccountsConfig(deps.configPath);
  const accounts = orderedEnabledAccounts(config);
  const providers = deps.providers ?? createDefaultProviders();
  const env = deps.env ?? process.env;
  // A destination that keeps failing is paused per owner until its cooldown;
  // callers may pass an isolated registry.
  const circuits = deps.circuits ?? (await import("../../integration-resilience.ts")).sharedIntegrationCircuits;

  let switchedFrom: StorageService | undefined;
  let lastConnectedService: StorageService | undefined;
  let anyConnected = false;
  let pausedRetryAt: string | null = null;
  let lastFailure: { service: StorageService; error: string } | null = null;

  for (const account of accounts) {
    const tokenResult = await resolveStorageToken(input.ownerId, account.service, env);
    if (!tokenResult.ok) {
      continue;
    }
    anyConnected = true;
    lastConnectedService = account.service;
    const provider = providers[account.service];
    if (!provider) continue;
    const circuitKey = "owner:" + input.ownerId + ":storage:" + account.service;
    if (circuits) {
      const admitted = circuits.admit(circuitKey);
      if (!admitted.allowed) {
        pausedRetryAt = pausedRetryAt ?? admitted.retryAt;
        continue;
      }
    }

    const { used, quota, quotaFailed } = await resolveUsed(provider, tokenResult.token, account, deps.ledgerPath);
    const cap = account.capBytes > 0 ? account.capBytes : quota.totalBytes || account.capBytes;

    if (nearCap(used, input.bytes.byteLength, cap, config.switchThreshold)) {
      if (!switchedFrom) switchedFrom = account.service;
      // The account was skipped without an upload: either its quota could not be
      // read or the live quota says it is near cap. Both are answers, not outages,
      // so a half-open trial lease is released instead of held.
      circuits?.success(circuitKey);
      continue;
    }

    let uploaded: Awaited<ReturnType<StorageProvider["upload"]>>;
    try {
      uploaded = await provider.upload({
        accessToken: tokenResult.token,
        bytes: input.bytes,
        fileName,
        mimeType,
        folderSegments,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Upload failed.";
      // Do not leak tokens if an error message somehow included one.
      const safe = message.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]");
      const statusMatch = /returned (\d{3})/.exec(message);
      const failureStatus = err instanceof StorageHttpError ? err.status : statusMatch ? Number(statusMatch[1]) : null;
      const retryAfterHeader = err instanceof StorageHttpError ? err.retryAfterHeader : null;
      if (circuits) {
        // Only a transport failure or a 408/429/5xx reply is an outage; a
        // non-retryable refusal (401/403/404/413/422) or a malformed 2xx reply
        // means the provider answered, so release any half-open trial lease.
        const malformed = err instanceof StorageMalformedReplyError;
        const outage = !malformed && (failureStatus === null || failureStatus === 408 || failureStatus === 429 || failureStatus >= 500);
        if (outage) circuits.failure(circuitKey, { status: failureStatus, retryAfterHeader });
        else circuits.success(circuitKey);
      }
      lastFailure = { service: account.service, error: safe };
      continue;
    }
    // The provider accepted the upload: the destination is live, so settle the
    // breaker before any local ledger/audit bookkeeping that could throw.
    circuits?.success(circuitKey);
    try {
      const newUsed = await bumpLedgerUsed(
        account.service,
        account.accountEmail,
        input.bytes.byteLength,
        deps.ledgerPath,
      );
      // Prefer live-used + size when we had a live reading.
      const reportedUsed =
        quota.source === "live" ? used + input.bytes.byteLength : newUsed;

      const switchEvent =
        switchedFrom && switchedFrom !== account.service
          ? `switched from ${switchedFrom} (near cap) → ${account.service}`
          : undefined;

      appendStorageAudit(
        {
          service: account.service,
          accountEmail: account.accountEmail,
          fileName,
          bytes: input.bytes.byteLength,
          remotePathOrId: uploaded.remotePath || uploaded.remoteId,
          usedBytes: reportedUsed,
          capBytes: cap,
          switchEvent,
        },
        deps.auditPath,
      );

      return {
        ok: true,
        service: account.service,
        accountEmail: account.accountEmail,
        remoteId: uploaded.remoteId,
        remotePath: uploaded.remotePath,
        bytes: input.bytes.byteLength,
        usedBytes: reportedUsed,
        capBytes: cap,
        switchedFrom: switchEvent ? switchedFrom : undefined,
      };
    } catch (err) {
      // The upload already succeeded; a local ledger/audit write failure is not
      // an upstream outage. Keep the delivery answer honest instead of retrying
      // the upload into the next destination and double-storing the bytes.
      const message = err instanceof Error ? err.message : "Storage bookkeeping failed.";
      const safe = message.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]");
      return {
        ok: true,
        service: account.service,
        accountEmail: account.accountEmail,
        remoteId: uploaded.remoteId,
        remotePath: uploaded.remotePath,
        bytes: input.bytes.byteLength,
        usedBytes: quota.source === "live" ? used + input.bytes.byteLength : readLedgerUsed(account.service, account.accountEmail, deps.ledgerPath),
        capBytes: cap,
        switchedFrom: switchedFrom && switchedFrom !== account.service ? switchedFrom : undefined,
        ...(safe ? { bookkeepingWarning: `Stored, but the local ledger/audit update failed: ${safe}` } : {}),
      };
    }
  }

  if (!anyConnected) {
    return {
      ok: false,
      error:
        "No storage accounts are connected. Connect Google Drive, Dropbox, and/or OneDrive in Plugins & Connections (or set MIND_GOOGLE_DRIVE_TOKEN / MIND_DROPBOX_TOKEN / MIND_ONEDRIVE_TOKEN).",
      code: "not_connected",
    };
  }

  if (pausedRetryAt && !lastFailure) {
    return {
      ok: false,
      error:
        "Every connected storage destination is paused after repeated upstream failures. Nothing was uploaded. Try again explicitly after " +
        pausedRetryAt + ".",
      code: "upload_failed",
    };
  }
  if (lastFailure) {
    const paused = pausedRetryAt
      ? ` Another destination is paused after repeated upstream failures until ${pausedRetryAt}.`
      : "";
    return {
      ok: false,
      error: lastFailure.error + paused,
      code: "upload_failed",
    };
  }

  appendStorageAudit(
    {
      service: lastConnectedService ?? "google_drive",
      accountEmail: "(all)",
      fileName,
      bytes: input.bytes.byteLength,
      remotePathOrId: "(none)",
      usedBytes: 0,
      capBytes: 0,
      switchEvent: "storage_full",
      note: "No account had room; nothing was deleted.",
    },
    deps.auditPath,
  );

  return {
    ok: false,
    error:
      "Cloud storage is full across all connected accounts. Nothing was deleted. Free space manually or raise a cap / connect another account.",
    code: "storage_full",
  };
}

export async function storageStatusForOwner(
  ownerId: string,
  deps: RotationDeps = {},
): Promise<AccountPublicStatus[]> {
  const config = loadStorageAccountsConfig(deps.configPath);
  const accounts = orderedEnabledAccounts(config);
  const providers = deps.providers ?? createDefaultProviders();
  const env = deps.env ?? process.env;
  const out: AccountPublicStatus[] = [];

  for (const account of accounts) {
    const tokenResult = await resolveStorageToken(ownerId, account.service, env);
    const connected = tokenResult.ok;
    const placeholder = isPlaceholderStorageEmail(account.accountEmail);
    if (placeholder && !connected) {
      out.push({
        service: account.service,
        accountEmail: "",
        enabled: false,
        order: account.order,
        connected: false,
        detail: `No ${account.service.replaceAll("_", " ")} storage account is configured.`,
        usedBytes: 0,
        capBytes: account.capBytes,
        remainingBytes: account.capBytes,
        nearCap: false,
        quotaSource: "ledger",
      });
      continue;
    }
    // A configured token must never be shown under a fabricated placeholder
    // address: use the connected account's owner or env label instead.
    const accountEmail = placeholder
      ? (tokenResult.ok ? tokenResult.accountLabel : "") || `env-token:${account.service}`
      : account.accountEmail;
    let used = readLedgerUsed(account.service, accountEmail, deps.ledgerPath);
    let quotaSource: StorageQuota["source"] = "ledger";
    let detail = connected
      ? `${account.service} connected.`
      : tokenResult.ok === false
        ? tokenResult.detail
        : "Not connected.";

    if (tokenResult.ok) {
      try {
        const health = await providers[account.service].health(tokenResult.token);
        if (!health.connected) {
          detail = health.detail;
        }
        const { used: liveUsed, quota } = await resolveUsed(
          providers[account.service],
          tokenResult.token,
          { ...account, accountEmail },
          deps.ledgerPath,
        );
        used = liveUsed;
        quotaSource = quota.source;
      } catch {
        detail = `${account.service} connected (ledger-only quota; live quota unavailable).`;
      }
    }

    const remaining = Math.max(0, account.capBytes - used);
    out.push({
      service: account.service,
      accountEmail,
      enabled: account.enabled,
      order: account.order,
      connected: isStorageAccountConnected(ownerId, account.service, env) && connected,
      detail,
      usedBytes: used,
      capBytes: account.capBytes,
      remainingBytes: remaining,
      nearCap: nearCap(used, 0, account.capBytes, config.switchThreshold),
      quotaSource,
    });
  }
  return out;
}

export { nearCap };
