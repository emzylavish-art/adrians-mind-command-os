import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, test } from "node:test";
import { redactSecrets, appendStorageAudit, setStorageAuditPath, readAuditRaw } from "./audit.ts";
import { setStorageAccountsConfigPath } from "./config.ts";
import { setStorageConnectorDirectory } from "./credentials.ts";
import { bumpLedgerUsed, setStorageLedgerPath, withLedgerLock, readLedgerUsed } from "./ledger.ts";
import { storeMedia, nearCap } from "./rotation.ts";
import {
  createGoogleDriveProvider,
  createDropboxProvider,
  createOneDriveProvider,
  GOOGLE_DRIVE_FORBIDDEN_OPS,
  DROPBOX_FORBIDDEN_OPS,
  ONEDRIVE_FORBIDDEN_OPS,
} from "./providers/index.ts";
import { MAX_STORAGE_JSON_BYTES, readStorageJson } from "./types.ts";
import type { StorageProvider, StorageService } from "./types.ts";
import { dirname, join as pathJoin } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

function tinyPng(): Uint8Array {
  // 1x1 PNG
  return Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
}

function writeConfig(dir: string, accounts: unknown[]) {
  const path = join(dir, "accounts.json");
  writeFileSync(
    path,
    JSON.stringify({ version: 1, switchThreshold: 0.9, accounts }),
    "utf8",
  );
  setStorageAccountsConfigPath(path);
  return path;
}

function mockProviders(opts: {
  quotas: Partial<Record<StorageService, { used: number; total: number }>>;
  failUpload?: StorageService[];
  uploads?: { service: StorageService; id: string }[];
}): Record<StorageService, StorageProvider> {
  const uploaded: StorageService[] = [];
  const make = (service: StorageService): StorageProvider => ({
    service,
    async health(token) {
      if (!token) return { ok: true, connected: false, detail: "not connected" };
      return { ok: true, connected: true, detail: "ok" };
    },
    async quota() {
      const q = opts.quotas[service] ?? { used: 0, total: 1_000_000 };
      return { usedBytes: q.used, totalBytes: q.total, source: "live" };
    },
    async upload(input) {
      if (opts.failUpload?.includes(service)) throw new Error("forced fail");
      uploaded.push(service);
      opts.uploads?.push({ service, id: `${service}-id` });
      return {
        remoteId: `${service}-id`,
        remotePath: `/AdriansMind/media-test/${input.fileName}`,
        bytes: input.bytes.byteLength,
        service,
        accountEmail: "",
      };
    },
  });
  return {
    google_drive: make("google_drive"),
    dropbox: make("dropbox"),
    onedrive: make("onedrive"),
  };
}

describe("storage rotation policy", () => {
  it("switches at 90% when used + fileSize exceeds cap × 0.9", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mind-rot-"));
    const audit = join(dir, "audit.md");
    const ledger = join(dir, "ledger.json");
    setStorageAuditPath(audit);
    setStorageLedgerPath(ledger);
    setStorageConnectorDirectory(join(dir, "connectors"));

    // Cap 1000; Drive used 910 → 910+50 > 900 → skip; Dropbox used 0 → take it.
    writeConfig(dir, [
      { service: "google_drive", accountEmail: "d@example.com", capBytes: 1000, order: 1, enabled: true },
      { service: "dropbox", accountEmail: "x@example.com", capBytes: 1000, order: 2, enabled: true },
      { service: "onedrive", accountEmail: "o@example.com", capBytes: 1000, order: 3, enabled: true },
    ]);

    const uploads: { service: StorageService; id: string }[] = [];
    const providers = mockProviders({
      quotas: {
        google_drive: { used: 910, total: 1000 },
        dropbox: { used: 0, total: 1000 },
        onedrive: { used: 0, total: 1000 },
      },
      uploads,
    });

    const bytes = new Uint8Array(50);
    const result = await storeMedia(
      { ownerId: "u1", bytes, fileName: "shot.png", mimeType: "image/png", folderSegments: ["media-test"] },
      {
        providers,
        env: {
          MIND_GOOGLE_DRIVE_TOKEN: "tok-drive",
          MIND_DROPBOX_TOKEN: "tok-dropbox",
          MIND_ONEDRIVE_TOKEN: "tok-onedrive",
        },
        auditPath: audit,
        ledgerPath: ledger,
        configPath: join(dir, "accounts.json"),
      },
    );

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.service, "dropbox");
      assert.equal(result.switchedFrom, "google_drive");
    }
    assert.equal(nearCap(910, 50, 1000, 0.9), true);
    assert.equal(nearCap(0, 50, 1000, 0.9), false);
    const log = readAuditRaw(audit);
    assert.match(log, /switched from google_drive/);
    assert.doesNotMatch(log, /tok-drive|tok-dropbox/);
  });

  it("pauses a failing destination after repeated failures and keeps using the next healthy one", async () => {
    const { CircuitRegistry } = await import("../../integration-resilience.ts");
    const dir = mkdtempSync(join(tmpdir(), "mind-rot-circuit-"));
    const audit = join(dir, "audit.md");
    const ledger = join(dir, "ledger.json");
    setStorageAuditPath(audit);
    setStorageLedgerPath(ledger);
    setStorageConnectorDirectory(join(dir, "connectors"));
    writeConfig(dir, [
      { service: "google_drive", accountEmail: "d@example.com", capBytes: 10_000, order: 1, enabled: true },
      { service: "dropbox", accountEmail: "x@example.com", capBytes: 10_000, order: 2, enabled: true },
    ]);
    let clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    let driveUploads = 0;
    let dropboxUploads = 0;
    const providers = mockProviders({ quotas: {} });
    const drive = providers.google_drive;
    providers.google_drive = {
      ...drive,
      async upload(input) {
        driveUploads += 1;
        throw new Error("Google Drive upload returned 503");
      },
    };
    providers.dropbox = {
      ...providers.dropbox,
      async upload(input) {
        dropboxUploads += 1;
        return { remoteId: "dbx-1", remotePath: "/Media/x/shot.png", bytes: input.bytes.byteLength, service: "dropbox", accountEmail: "" };
      },
    };
    const deps = {
      providers,
      env: { MIND_GOOGLE_DRIVE_TOKEN: "tok-drive", MIND_DROPBOX_TOKEN: "tok-dropbox" },
      auditPath: audit,
      ledgerPath: ledger,
      configPath: join(dir, "accounts.json"),
      circuits,
    };
    const input = { ownerId: "u-circuit", bytes: new Uint8Array(50), fileName: "shot.png", mimeType: "image/png", folderSegments: ["media-test"] };

    // First upload: drive fails (recorded), rotation falls through to dropbox.
    const first = await storeMedia(input, deps);
    assert.equal(first.ok, true);
    if (first.ok) assert.equal(first.service, "dropbox");
    assert.equal(circuits.snapshot("owner:u-circuit:storage:google_drive")?.consecutiveFailures, 1);

    // Second upload: drive fails again and opens the circuit.
    const second = await storeMedia(input, deps);
    assert.equal(second.ok, true);
    assert.equal(circuits.snapshot("owner:u-circuit:storage:google_drive")?.state, "open");
    assert.equal(driveUploads, 2);

    // While open, drive is not contacted at all; dropbox still serves.
    const third = await storeMedia(input, deps);
    assert.equal(third.ok, true);
    assert.equal(driveUploads, 2, "an open circuit skips the provider");
    assert.equal(dropboxUploads, 3);

    // If the only remaining destination is paused, the refusal is explicit and names the retry time.
    const onlyPaused = {
      ...deps,
      providers: { ...providers, dropbox: undefined as unknown as StorageProvider },
    };
    const blocked = await storeMedia(input, onlyPaused);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.equal(blocked.code, "upload_failed");
      assert.match(blocked.error, /paused after repeated upstream failures/);
    }

    // After the cooldown drive is admitted again and a healthy reply closes the circuit.
    clock += 6_000;
    providers.google_drive = {
      ...drive,
      async upload(input2) {
        driveUploads += 1;
        return { remoteId: "gd-1", remotePath: "/Media/x/shot.png", bytes: input2.bytes.byteLength, service: "google_drive", accountEmail: "" };
      },
    };
    const recovered = await storeMedia(input, deps);
    assert.equal(recovered.ok, true);
    if (recovered.ok) assert.equal(recovered.service, "google_drive");
    assert.equal(circuits.snapshot("owner:u-circuit:storage:google_drive")?.state, "closed");
  });

  it("resolves a half-open storage trial when the provider refuses with 403 or cannot report quota", async () => {
    const { CircuitRegistry } = await import("../../integration-resilience.ts");
    const dir = mkdtempSync(join(tmpdir(), "mind-rot-trial-"));
    const audit = join(dir, "audit.md");
    const ledger = join(dir, "ledger.json");
    setStorageAuditPath(audit);
    setStorageLedgerPath(ledger);
    setStorageConnectorDirectory(join(dir, "connectors"));
    writeConfig(dir, [
      { service: "google_drive", accountEmail: "d@example.com", capBytes: 100, order: 1, enabled: true },
      { service: "dropbox", accountEmail: "x@example.com", capBytes: 1_000_000, order: 2, enabled: true },
    ]);
    let clock = 9_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:u-trial:storage:google_drive";
    const providers = mockProviders({ quotas: {} });
    const drive = providers.google_drive;
    let mode: "outage" | "refused" | "quota-down" = "outage";
    providers.google_drive = {
      ...drive,
      async quota(token) {
        if (mode === "quota-down") throw new Error("Drive quota unreadable");
        return drive.quota(token);
      },
      async upload() {
        if (mode === "outage") throw new Error("Google Drive upload returned 503");
        if (mode === "refused") throw new Error("Google Drive upload returned 403");
        throw new Error("unexpected upload during the quota-down step");
      },
    };
    const deps = {
      providers,
      env: { MIND_GOOGLE_DRIVE_TOKEN: "tok-drive", MIND_DROPBOX_TOKEN: "tok-dropbox" },
      auditPath: audit,
      ledgerPath: ledger,
      configPath: join(dir, "accounts.json"),
      circuits,
    };
    const input = { ownerId: "u-trial", bytes: new Uint8Array(50), fileName: "shot.png", mimeType: "image/png", folderSegments: ["media-test"] };

    await storeMedia(input, deps);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    mode = "refused";
    const refused = await storeMedia(input, deps);
    assert.equal(refused.ok, true);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a 403 refusal is an answer, not an outage");

    // Fill the tiny Drive cap via the ledger so the next attempt is skipped as near cap
    // after a quota read that fails even though the provider answered.
    mode = "outage";
    await storeMedia(input, deps);
    assert.equal(circuits.snapshot(key)?.state, "open");
    bumpLedgerUsed("google_drive", "d@example.com", 90, ledger);
    clock += 6_000;
    mode = "quota-down";
    const skipped = await storeMedia(input, deps);
    assert.equal(skipped.ok, true);
    if (skipped.ok) assert.equal(skipped.service, "dropbox");
    assert.equal(circuits.snapshot(key)?.state, "closed", "an unreadable quota after an answer is not an outage");
  });

  it("resolves a half-open storage trial when a live quota read says the account is near cap", async () => {
    const { CircuitRegistry } = await import("../../integration-resilience.ts");
    const dir = mkdtempSync(join(tmpdir(), "mind-rot-nearcap-"));
    const audit = join(dir, "audit.md");
    const ledger = join(dir, "ledger.json");
    setStorageAuditPath(audit);
    setStorageLedgerPath(ledger);
    setStorageConnectorDirectory(join(dir, "connectors"));
    writeConfig(dir, [
      { service: "google_drive", accountEmail: "d@example.com", capBytes: 100, order: 1, enabled: true },
      { service: "dropbox", accountEmail: "x@example.com", capBytes: 1_000_000, order: 2, enabled: true },
    ]);
    let clock = 9_500_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:u-nearcap:storage:google_drive";
    // A live quota already above the switch threshold: the account is skipped, not uploaded.
    const providers = mockProviders({ quotas: { google_drive: { used: 95, total: 100 } } });
    const deps = {
      providers,
      env: { MIND_GOOGLE_DRIVE_TOKEN: "tok-drive", MIND_DROPBOX_TOKEN: "tok-dropbox" },
      auditPath: audit,
      ledgerPath: ledger,
      configPath: join(dir, "accounts.json"),
      circuits,
    };
    const input = { ownerId: "u-nearcap", bytes: new Uint8Array(50), fileName: "shot.png", mimeType: "image/png", folderSegments: ["media-test"] };
    circuits.failure(key, { status: 503 });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    const stored = await storeMedia(input, deps);
    assert.equal(stored.ok, true);
    if (stored.ok) assert.equal(stored.service, "dropbox");
    assert.equal(circuits.snapshot(key)?.state, "closed", "a live near-cap quota read is an answer, not an outage");
  });

  it("resolves a half-open storage trial when a malformed 2xx upload reply breaks mid-read", async () => {
    const { CircuitRegistry } = await import("../../integration-resilience.ts");
    const { StorageMalformedReplyError } = await import("./types.ts");
    const dir = mkdtempSync(join(tmpdir(), "mind-rot-body-"));
    const audit = join(dir, "audit.md");
    const ledger = join(dir, "ledger.json");
    setStorageAuditPath(audit);
    setStorageLedgerPath(ledger);
    setStorageConnectorDirectory(join(dir, "connectors"));
    writeConfig(dir, [
      { service: "google_drive", accountEmail: "d@example.com", capBytes: 1_000_000, order: 1, enabled: true },
    ]);
    let clock = 10_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:u-body:storage:google_drive";
    const providers = mockProviders({ quotas: {} });
    const drive = providers.google_drive;
    let mode: "outage" | "malformed" | "timeout" = "outage";
    providers.google_drive = {
      ...drive,
      async upload() {
        if (mode === "outage") throw new Error("Google Drive upload returned 503");
        if (mode === "timeout") throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
        throw new StorageMalformedReplyError("Google Drive upload returned an unreadable reply.");
      },
    };
    const deps = {
      providers,
      env: { MIND_GOOGLE_DRIVE_TOKEN: "tok-drive" },
      auditPath: audit,
      ledgerPath: ledger,
      configPath: join(dir, "accounts.json"),
      circuits,
    };
    const input = { ownerId: "u-body", bytes: new Uint8Array(50), fileName: "shot.png", mimeType: "image/png", folderSegments: ["media-test"] };
    await storeMedia(input, deps);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    mode = "malformed";
    await storeMedia(input, deps);
    assert.equal(circuits.snapshot(key)?.state, "closed", "an unreadable 2xx upload reply is an answer, not an outage");
    mode = "outage";
    await storeMedia(input, deps);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
    mode = "timeout";
    await storeMedia(input, deps);
    assert.equal(circuits.snapshot(key)?.state, "open", "a body-read TimeoutError is a transport outage");
  });

  it("fails honestly with storage_full when every connected account is near cap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mind-full-"));
    const audit = join(dir, "audit.md");
    const ledger = join(dir, "ledger.json");
    writeConfig(dir, [
      { service: "google_drive", accountEmail: "d@example.com", capBytes: 1000, order: 1, enabled: true },
      { service: "dropbox", accountEmail: "x@example.com", capBytes: 1000, order: 2, enabled: true },
      { service: "onedrive", accountEmail: "o@example.com", capBytes: 1000, order: 3, enabled: true },
    ]);
    const providers = mockProviders({
      quotas: {
        google_drive: { used: 950, total: 1000 },
        dropbox: { used: 950, total: 1000 },
        onedrive: { used: 950, total: 1000 },
      },
    });
    const result = await storeMedia(
      { ownerId: "u1", bytes: new Uint8Array(100), fileName: "big.bin" },
      {
        providers,
        env: {
          MIND_GOOGLE_DRIVE_TOKEN: "t1",
          MIND_DROPBOX_TOKEN: "t2",
          MIND_ONEDRIVE_TOKEN: "t3",
        },
        auditPath: audit,
        ledgerPath: ledger,
        configPath: join(dir, "accounts.json"),
      },
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "storage_full");
      assert.match(result.error, /full/i);
      assert.match(result.error, /Nothing was deleted/i);
    }
  });

  it("skips a disconnected account and uses the next connected one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mind-skip-"));
    const audit = join(dir, "audit.md");
    const ledger = join(dir, "ledger.json");
    writeConfig(dir, [
      { service: "google_drive", accountEmail: "d@example.com", capBytes: 10_000, order: 1, enabled: true },
      { service: "dropbox", accountEmail: "x@example.com", capBytes: 10_000, order: 2, enabled: true },
      { service: "onedrive", accountEmail: "o@example.com", capBytes: 10_000, order: 3, enabled: true },
    ]);
    const uploads: { service: StorageService; id: string }[] = [];
    const providers = mockProviders({
      quotas: {
        google_drive: { used: 0, total: 10_000 },
        dropbox: { used: 0, total: 10_000 },
        onedrive: { used: 0, total: 10_000 },
      },
      uploads,
    });
    // Only Dropbox connected
    const result = await storeMedia(
      { ownerId: "u1", bytes: tinyPng(), fileName: "t.png", mimeType: "image/png" },
      {
        providers,
        env: { MIND_DROPBOX_TOKEN: "only-dropbox" },
        auditPath: audit,
        ledgerPath: ledger,
        configPath: join(dir, "accounts.json"),
      },
    );
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.service, "dropbox");
  });

  it("never-delete guarantee: adapter sources contain no delete API calls", () => {
    const files = [
      pathJoin(here, "providers/google-drive.ts"),
      pathJoin(here, "providers/dropbox.ts"),
      pathJoin(here, "providers/onedrive.ts"),
    ];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      // Ignore comments and the FORBIDDEN_OPS documentation lists (they name APIs we must never call).
      const code = src
        .split("\n")
        .filter((l) => {
          const t = l.trim();
          if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*") || t.startsWith("*/")) return false;
          if (/FORBIDDEN_OPS/.test(t)) return false;
          if (/^["'].*(delete|trash)/i.test(t)) return false;
          return true;
        })
        .join("\n");
      assert.doesNotMatch(code, /files\.delete\(|\.emptyTrash\(|permanently_delete\(|files\/delete(_v2)?\b/i);
      assert.doesNotMatch(code, /method:\s*["']DELETE["']/i);
    }
    assert.ok(GOOGLE_DRIVE_FORBIDDEN_OPS.length > 0);
    assert.ok(DROPBOX_FORBIDDEN_OPS.length > 0);
    assert.ok(ONEDRIVE_FORBIDDEN_OPS.length > 0);
  });

  it("ledger concurrency: parallel bumps do not lose updates", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mind-led-"));
    const ledger = join(dir, "ledger.json");
    setStorageLedgerPath(ledger);
    await Promise.all(
      Array.from({ length: 20 }, () => bumpLedgerUsed("google_drive", "d@example.com", 10, ledger)),
    );
    assert.equal(readLedgerUsed("google_drive", "d@example.com", ledger), 200);
    // withLedgerLock exclusivity smoke
    const order: number[] = [];
    await Promise.all([
      withLedgerLock(async () => {
        order.push(1);
        await new Promise((r) => setTimeout(r, 30));
        order.push(2);
      }, { lockPath: join(dir, "x.lock") }),
      (async () => {
        await new Promise((r) => setTimeout(r, 5));
        await withLedgerLock(() => {
          order.push(3);
        }, { lockPath: join(dir, "x.lock") });
      })(),
    ]);
    assert.deepEqual(order, [1, 2, 3]);
  });

  it("log redaction strips bearer tokens and common secret shapes", () => {
    const dirty =
      "Bearer ya29.a0AfH6SMC-secret upload sl.B12345token eyJhbGciOiJIUzI1NiJ9.abc.def access_token: 'leak'";
    const clean = redactSecrets(dirty);
    assert.doesNotMatch(clean, /ya29/);
    assert.doesNotMatch(clean, /sl\.B12345/);
    assert.doesNotMatch(clean, /eyJhbGci/);
    assert.doesNotMatch(clean, /leak/);
    assert.match(clean, /REDACTED/);

    const dir = mkdtempSync(join(tmpdir(), "mind-aud-"));
    const audit = join(dir, "a.md");
    appendStorageAudit(
      {
        service: "google_drive",
        accountEmail: "d@example.com",
        fileName: "f.png",
        bytes: 1,
        remotePathOrId: "Bearer ya29.should-not-appear",
        usedBytes: 1,
        capBytes: 100,
      },
      audit,
    );
    const raw = readAuditRaw(audit);
    assert.doesNotMatch(raw, /ya29\.should-not-appear/);
    assert.match(raw, /REDACTED/);
  });

  it("provider factories build without throwing", () => {
    assert.equal(createGoogleDriveProvider().service, "google_drive");
    assert.equal(createDropboxProvider().service, "dropbox");
    assert.equal(createOneDriveProvider().service, "onedrive");
  });

  it("path traversal in filenames is sanitized before upload", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mind-trav-"));
    writeConfig(dir, [
      { service: "dropbox", accountEmail: "x@example.com", capBytes: 10_000, order: 1, enabled: true },
    ]);
    let seenName = "";
    const providers = mockProviders({
      quotas: { dropbox: { used: 0, total: 10_000 } },
    });
    providers.dropbox = {
      ...providers.dropbox,
      async upload(input) {
        seenName = input.fileName;
        return {
          remoteId: "id",
          remotePath: `/AdriansMind/media/${input.fileName}`,
          bytes: input.bytes.byteLength,
          service: "dropbox",
          accountEmail: "",
        };
      },
    };
    const result = await storeMedia(
      {
        ownerId: "u1",
        bytes: tinyPng(),
        fileName: "../../etc/passwd\0.png",
      },
      {
        providers,
        env: { MIND_DROPBOX_TOKEN: "t" },
        auditPath: join(dir, "a.md"),
        ledgerPath: join(dir, "l.json"),
        configPath: join(dir, "accounts.json"),
      },
    );
    assert.equal(result.ok, true);
    assert.doesNotMatch(seenName, /\.\./);
    assert.doesNotMatch(seenName, /\0/);
  });
});

describe("storage never-delete source inventory", () => {
  it("storage/ tree has no delete helpers exported for remote media", () => {
    const root = here;
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const name of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, name.name);
        if (name.isDirectory()) out.push(...walk(p));
        else if (name.name.endsWith(".ts") && !name.name.endsWith(".test.ts")) out.push(p);
      }
      return out;
    };
    for (const file of walk(root)) {
      const src = readFileSync(file, "utf8");
      // Allow comments mentioning "never delete" / "Nothing was deleted"
      const code = src
        .split("\n")
        .filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//"))
        .join("\n");
      assert.doesNotMatch(code, /files\.delete\(|permanently_delete\(|emptyTrash\(/);
    }
    assert.equal(existsSync(pathJoin(here, "providers/google-drive.ts")), true);
  });
});

describe("connection record resolution", () => {
  it("reads plaintext tokens from mind-connectors records", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mind-conn-"));
    const connectors = join(dir, "connectors");
    setStorageConnectorDirectory(connectors);
    const owner = "owner-z";
    const hashDir = join(connectors, createHash("sha256").update(owner).digest("hex"));
    mkdirSync(hashDir, { recursive: true });
    writeFileSync(
      join(hashDir, "google_drive.json"),
      JSON.stringify({
        connector: "google_drive",
        ownerId: owner,
        accessToken: "record-token",
        accountLabel: "drive@example.com",
        connectedAt: "2026-11-01T12:00:00+01:00",
      }),
    );
    writeConfig(dir, [
      { service: "google_drive", accountEmail: "drive@example.com", capBytes: 10_000, order: 1, enabled: true },
    ]);
    const providers = mockProviders({ quotas: { google_drive: { used: 0, total: 10_000 } } });
    const result = await storeMedia(
      { ownerId: owner, bytes: tinyPng(), fileName: "r.png" },
      {
        providers,
        env: {},
        auditPath: join(dir, "a.md"),
        ledgerPath: join(dir, "l.json"),
        configPath: join(dir, "accounts.json"),
      },
    );
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.service, "google_drive");
  });
});

describe("encrypted OAuth connection records", () => {
  it("decrypts an encrypted google_drive grant saved by the OAuth store and uploads with it", async () => {
    const { encryptSecret } = await import("../../connectors/crypto.ts");
    const dir = mkdtempSync(join(tmpdir(), "mind-conn-enc-"));
    const connectors = join(dir, "connectors");
    setStorageConnectorDirectory(connectors);
    process.env.CONNECTOR_TOKEN_SECRET = "fixture-only-secret-value";
    const owner = "owner-enc";
    const hashDir = join(connectors, createHash("sha256").update(owner).digest("hex"));
    mkdirSync(hashDir, { recursive: true });
    writeFileSync(
      join(hashDir, "google_drive.json"),
      JSON.stringify({
        connector: "google_drive",
        ownerId: owner,
        accessTokenEnc: encryptSecret("oauth-drive-token").ciphertext,
        accountLabel: "drive@example.com",
        connectedAt: "2026-12-01T12:00:00+01:00",
      }),
    );
    writeConfig(dir, [
      { service: "google_drive", accountEmail: "drive@example.com", capBytes: 10_000, order: 1, enabled: true },
    ]);
    const uploads: { service: StorageService; id: string }[] = [];
    const providers = mockProviders({ quotas: { google_drive: { used: 0, total: 10_000 } }, uploads });
    const result = await storeMedia(
      { ownerId: owner, bytes: tinyPng(), fileName: "enc.png" },
      {
        providers,
        env: {},
        auditPath: join(dir, "a.md"),
        ledgerPath: join(dir, "l.json"),
        configPath: join(dir, "accounts.json"),
      },
    );
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    if (result.ok) assert.equal(result.service, "google_drive");
    assert.equal(uploads.length, 1);
    assert.doesNotMatch(readFileSync(join(dir, "a.md"), "utf8"), /oauth-drive-token/);
  });

  it("reports an honest reason when the encrypted grant cannot be decrypted", async () => {
    const { encryptSecret } = await import("../../connectors/crypto.ts");
    const dir = mkdtempSync(join(tmpdir(), "mind-conn-enc2-"));
    const connectors = join(dir, "connectors");
    setStorageConnectorDirectory(connectors);
    process.env.CONNECTOR_TOKEN_SECRET = "fixture-only-secret-value";
    const owner = "owner-enc2";
    const hashDir = join(connectors, createHash("sha256").update(owner).digest("hex"));
    mkdirSync(hashDir, { recursive: true });
    writeFileSync(
      join(hashDir, "google_drive.json"),
      JSON.stringify({
        connector: "google_drive",
        ownerId: owner,
        accessTokenEnc: encryptSecret("oauth-drive-token").ciphertext,
        accountLabel: "drive@example.com",
      }),
    );
    // A different secret cannot decrypt the saved grant.
    process.env.CONNECTOR_TOKEN_SECRET = "a-completely-different-secret";
    const { resolveStorageAccessToken } = await import("./credentials.ts");
    const resolved = resolveStorageAccessToken(owner, "google_drive", {});
    assert.equal(resolved.ok, false);
    if (!resolved.ok) {
      assert.equal(resolved.reason, "encrypted_only");
      assert.match(resolved.detail, /CONNECTOR_TOKEN_SECRET/);
      assert.doesNotMatch(resolved.detail, /oauth-drive-token/);
    }
  });
});

describe("media storage rotation honours Retry-After", () => {
  it("extends the open cooldown to a provider's 429 Retry-After", async () => {
    const dir = mkdtempSync(join(tmpdir(), "amcos-rotation-ra-"));
    const audit = join(dir, "audit.md");
    const ledger = join(dir, "ledger.json");
    setStorageAuditPath(audit);
    setStorageLedgerPath(ledger);
    setStorageConnectorDirectory(join(dir, "connectors"));
    writeConfig(dir, [
      { service: "google_drive", accountEmail: "ra@example.com", capBytes: 10_000, order: 1, enabled: true },
    ]);
    const { CircuitRegistry } = await import("../../integration-resilience.ts");
    const clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 600_000 });
    const providers = mockProviders({ quotas: {} });
    const drive = providers.google_drive;
    providers.google_drive = {
      ...drive,
      async upload() {
        const { StorageHttpError } = await import("./types.ts");
        throw new StorageHttpError("Google Drive upload returned 429", 429, "120");
      },
    };
    const result = await storeMedia(
      { ownerId: "u-retry-after", bytes: new Uint8Array(50), fileName: "shot.png", mimeType: "image/png", folderSegments: ["media-test"] },
      {
        providers,
        env: { MIND_GOOGLE_DRIVE_TOKEN: "tok-drive" },
        auditPath: audit,
        ledgerPath: ledger,
        configPath: join(dir, "accounts.json"),
        circuits,
      },
    );
    assert.equal(result.ok, false);
    const snapshot = circuits.snapshot("owner:u-retry-after:storage:google_drive");
    assert.equal(snapshot?.state, "open");
    assert.equal(snapshot?.openUntil, new Date(clock + 120_000).toISOString());
  });
});

describe("storage rotation breaker settlement on local bookkeeping failures", () => {
  it("closes the half-open trial and keeps the delivery when the audit write throws after a successful upload", async () => {
    const { CircuitRegistry } = await import("../../integration-resilience.ts");
    const { mkdirSync } = await import("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "mind-rot-audit-"));
    const audit = join(dir, "audit-is-a-directory");
    mkdirSync(audit);
    const ledger = join(dir, "ledger.json");
    setStorageAuditPath(audit);
    setStorageLedgerPath(ledger);
    setStorageConnectorDirectory(join(dir, "connectors"));
    writeConfig(dir, [
      { service: "google_drive", accountEmail: "d@example.com", capBytes: 10_000, order: 1, enabled: true },
      { service: "dropbox", accountEmail: "x@example.com", capBytes: 10_000, order: 2, enabled: true },
    ]);
    let clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:u-bookkeeping:storage:google_drive";
    const providers = mockProviders({ quotas: {} });
    const drive = providers.google_drive;
    let uploading = false;
    providers.google_drive = {
      ...drive,
      async upload() {
        if (!uploading) throw new Error("Google Drive upload returned 503");
        return { remoteId: "gd-1", remotePath: "/Media/x/shot.png", bytes: 50, service: "google_drive", accountEmail: "d@example.com" };
      },
    };
    let dropboxUploads = 0;
    const dropbox = providers.dropbox;
    providers.dropbox = {
      ...dropbox,
      async upload(input) {
        dropboxUploads += 1;
        return { remoteId: "dbx-1", remotePath: "/Media/x/shot.png", bytes: input.bytes.byteLength, service: "dropbox", accountEmail: "x@example.com" };
      },
    };
    const deps = {
      providers,
      env: { MIND_GOOGLE_DRIVE_TOKEN: "tok-drive", MIND_DROPBOX_TOKEN: "tok-dropbox" },
      auditPath: audit,
      ledgerPath: ledger,
      configPath: join(dir, "accounts.json"),
      circuits,
    };
    const input = { ownerId: "u-bookkeeping", bytes: new Uint8Array(50), fileName: "shot.png", mimeType: "image/png", folderSegments: ["media-test"] };

    const opened = await storeMedia(input, deps);
    assert.equal(opened.ok, true, "rotation falls through to the healthy destination and still stores");
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;

    uploading = true;
    const delivered = await storeMedia(input, deps);
    assert.equal(delivered.ok, true, "a local audit failure must not turn a completed upload into a retry");
    if (delivered.ok) {
      assert.equal(delivered.service, "google_drive");
      assert.equal(delivered.remoteId, "gd-1");
      assert.match(delivered.bookkeepingWarning ?? "", /audit|bookkeeping|ledger/i);
    }
    assert.equal(circuits.snapshot(key)?.state, "closed", "a completed upload closes the trial even when bookkeeping throws");
    const before = dropboxUploads;
    const next = await storeMedia(input, deps);
    assert.equal(next.ok, true);
    if (next.ok) assert.equal(next.service, "google_drive");
    assert.equal(dropboxUploads, before, "the upload was not repeated into the alternate destination");
  });
});

test("storage JSON reader preserves body-read timeouts for outage classification", async () => {
  const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  await assert.rejects(() => readStorageJson("Drive upload", { json: async () => { throw timeout; } }), error => error === timeout);
  await assert.rejects(() => readStorageJson("Drive upload", { json: async () => { throw new TypeError("body stream broke"); } }), error => error instanceof Error && error.name === "StorageMalformedReplyError");
});

test("storage JSON responses are capped during reads and canceled before parsing", async () => {
  let reads = 0;
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      controller.enqueue(new Uint8Array(reads === 1 ? MAX_STORAGE_JSON_BYTES : 1));
    },
    cancel() { canceled = true; },
  }, { highWaterMark: 0 });
  await assert.rejects(
    readStorageJson("Drive upload", new Response(stream)),
    error => error instanceof Error && error.name === "StorageMalformedReplyError" && /size limit/i.test(error.message),
  );
  assert.equal(reads, 2);
  assert.equal(canceled, true);
});
