import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  allCloudConnectionStatuses,
  cloudConnectionStatus,
  hasCloudConnectionRecord,
  readCloudConnectionRecord,
  resolveCloudAccessToken,
  setCloudConnectorDirectory,
  verifiedDriveStatus,
} from "./connection.ts";
import { packageCloudFetchForComposer } from "./attach.ts";
import { isDriveImageMime, isDriveTextMime, listGoogleDriveFiles, fetchGoogleDriveFile } from "./drive.ts";
import { listOneDriveFiles, fetchOneDriveFile } from "./onedrive.ts";

describe("cloud connection records", () => {
  it("reports not_connected without a record and connected when a record exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "mind-cloud-"));
    setCloudConnectorDirectory(dir);
    const owner = "owner-a";
    assert.equal(hasCloudConnectionRecord(owner, "google_drive"), false);
    assert.equal(cloudConnectionStatus(owner, "google_drive", {}).state, "not_connected");
    assert.match(cloudConnectionStatus(owner, "google_drive", {}).detail, /Connections/);
    assert.doesNotMatch(cloudConnectionStatus(owner, "google_drive", {}).detail, /ServiceBoard|MCP Integration/);

    const hashDir = join(dir, createHash("sha256").update(owner).digest("hex"));
    mkdirSync(hashDir, { recursive: true });
    writeFileSync(
      join(hashDir, "google_drive.json"),
      JSON.stringify({
        connector: "google_drive",
        ownerId: owner,
        accessToken: "ya29.test-token",
        accountLabel: "drive@example.com",
        connectedAt: "2026-11-01T12:00:00+01:00",
      }),
    );
    assert.equal(hasCloudConnectionRecord(owner, "google_drive"), true);
    const status = cloudConnectionStatus(owner, "google_drive", {});
    assert.equal(status.state, "connected");
    assert.equal(status.accountLabel, "drive@example.com");
    assert.equal(readCloudConnectionRecord(owner, "google_drive")?.accessToken, "ya29.test-token");
    assert.equal(
      verifiedDriveStatus(status, { ok: false, error: "Google Drive refused the token. Reconnect on ServiceBoard." }).state,
      "not_connected",
    );
    assert.equal(verifiedDriveStatus(status, { ok: true, files: [] }).detail, "Google Drive accepted the stored token.");
  });

  it("resolves plaintext tokens and stubs OneDrive", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mind-cloud-"));
    setCloudConnectorDirectory(dir);
    const owner = "owner-b";
    const hashDir = join(dir, createHash("sha256").update(owner).digest("hex"));
    mkdirSync(hashDir, { recursive: true });
    writeFileSync(
      join(hashDir, "google_drive.json"),
      JSON.stringify({
        connector: "google_drive",
        ownerId: owner,
        accessToken: "token-plain",
        connectedAt: "2026-11-01T12:00:00+01:00",
      }),
    );
    const tok = await resolveCloudAccessToken(owner, "google_drive", {});
    assert.equal(tok.ok, true);
    if (tok.ok) assert.equal(tok.token, "token-plain");

    const od = cloudConnectionStatus(owner, "onedrive", {});
    assert.equal(od.state, "unsupported");
    assert.match(od.detail, /not available/);
    assert.doesNotMatch(od.detail, /stubbed|ServiceBoard|MCP Integration/);
    assert.equal(listOneDriveFiles({}).ok, false);
    assert.equal(fetchOneDriveFile({ fileId: "x", name: "a" }).ok, false);

    const all = allCloudConnectionStatuses(owner, {});
    assert.equal(all.length, 2);
  });
});

describe("encrypted Drive connection records", () => {
  it("decrypts an OAuth-saved grant for media browse instead of refusing it", async () => {
    const { encryptSecret } = await import("../../connectors/crypto.ts");
    const dir = mkdtempSync(join(tmpdir(), "mind-cloud-enc-"));
    setCloudConnectorDirectory(dir);
    process.env.CONNECTOR_TOKEN_SECRET = "fixture-only-secret-value";
    const owner = "owner-enc";
    const hashDir = join(dir, createHash("sha256").update(owner).digest("hex"));
    mkdirSync(hashDir, { recursive: true });
    writeFileSync(
      join(hashDir, "google_drive.json"),
      JSON.stringify({
        connector: "google_drive",
        ownerId: owner,
        accessTokenEnc: encryptSecret("ya29.encrypted-token").ciphertext,
        accountLabel: "drive@example.com",
      }),
    );
    const tok = await resolveCloudAccessToken(owner, "google_drive", {});
    assert.equal(tok.ok, true, tok.ok ? "" : tok.error);
    if (tok.ok) assert.equal(tok.token, "ya29.encrypted-token");
  });

  it("reports an honest, secret-free reason when the encrypted grant cannot be decrypted", async () => {
    const { encryptSecret } = await import("../../connectors/crypto.ts");
    const dir = mkdtempSync(join(tmpdir(), "mind-cloud-enc2-"));
    setCloudConnectorDirectory(dir);
    process.env.CONNECTOR_TOKEN_SECRET = "fixture-only-secret-value";
    const owner = "owner-enc2";
    const hashDir = join(dir, createHash("sha256").update(owner).digest("hex"));
    mkdirSync(hashDir, { recursive: true });
    writeFileSync(
      join(hashDir, "google_drive.json"),
      JSON.stringify({
        connector: "google_drive",
        ownerId: owner,
        accessTokenEnc: encryptSecret("ya29.encrypted-token").ciphertext,
        accountLabel: "drive@example.com",
      }),
    );
    process.env.CONNECTOR_TOKEN_SECRET = "a-completely-different-secret";
    const tok = await resolveCloudAccessToken(owner, "google_drive", {});
    assert.equal(tok.ok, false);
    if (!tok.ok) {
      assert.match(tok.error, /CONNECTOR_TOKEN_SECRET/);
      assert.doesNotMatch(tok.error, /ya29|MCP Integration/);
    }
  });
});

describe("drive list/fetch helpers", () => {
  it("classifies mime helpers and packages attaches", () => {
    assert.equal(isDriveImageMime("image/png"), true);
    assert.equal(isDriveTextMime("text/plain", "notes.txt"), true);
    const packaged = packageCloudFetchForComposer({
      ok: true,
      name: "shot.png",
      mimeType: "image/png",
      base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      bytes: 3,
      kind: "image",
    });
    assert.equal(packaged.ok, true);
    if (packaged.ok && packaged.kind === "image") {
      assert.match(packaged.image.dataUrl, /^data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==$/);
    }
    const textPack = packageCloudFetchForComposer({
      ok: true,
      name: "a.txt",
      mimeType: "text/plain",
      base64: "YQ==",
      bytes: 1,
      kind: "text",
      text: "hello",
    });
    assert.equal(textPack.ok, true);
    if (textPack.ok && textPack.kind === "text") assert.equal(textPack.staged.text, "hello");
    const mismatch = packageCloudFetchForComposer({
      ok: true,
      kind: "image",
      name: "lie.png",
      mimeType: "image/jpeg",
      base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    } as never);
    // tiny is PNG bytes claimed as jpeg → reject
    assert.equal(mismatch.ok, false);

    const bad = packageCloudFetchForComposer({
      ok: true,
      name: "x.bin",
      mimeType: "application/octet-stream",
      base64: "AA==",
      bytes: 1,
      kind: "unsupported",
    });
    assert.equal(bad.ok, false);
  });

  it("pauses Google Drive list and fetch after repeated upstream failures without contacting Google", async () => {
    const { CircuitRegistry } = await import("../../integration-resilience.ts");
    let clock = 1_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const key = "owner:u1:cloud:google_drive";
    let calls = 0;
    let fail = true;
    const fetchImpl = async () => {
      calls += 1;
      if (fail) return { ok: false, status: 503, headers: { get: () => null }, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0), text: async () => "" };
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ files: [] }), arrayBuffer: async () => new ArrayBuffer(1), text: async () => "hello" };
    };

    const first = await listGoogleDriveFiles({ token: "t", fetchImpl, circuits, circuitKey: key });
    assert.equal(first.ok, false);
    const second = await listGoogleDriveFiles({ token: "t", fetchImpl, circuits, circuitKey: key });
    assert.equal(second.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "open");

    const paused = await listGoogleDriveFiles({ token: "t", fetchImpl, circuits, circuitKey: key });
    assert.equal(paused.ok, false);
    if (!paused.ok) {
      assert.match(paused.error, /paused after repeated upstream failures/);
      assert.match(paused.error, /Nothing was listed/);
    }
    const pausedFetch = await fetchGoogleDriveFile({ token: "t", fileId: "abc", name: "x.txt", mimeType: "text/plain", fetchImpl, circuits, circuitKey: key });
    assert.equal(pausedFetch.ok, false);
    if (!pausedFetch.ok) {
      assert.match(pausedFetch.error, /paused after repeated upstream failures/);
      assert.match(pausedFetch.error, /Nothing was downloaded/);
    }
    assert.equal(calls, 2, "an open circuit never contacts Google");

    clock += 6_000;
    fail = false;
    const recovered = await listGoogleDriveFiles({ token: "t", fetchImpl, circuits, circuitKey: key });
    assert.equal(recovered.ok, true);
    assert.equal(circuits.snapshot(key)?.state, "closed");
    assert.equal(calls, 3);

    // An auth refusal is not counted as an upstream failure.
    const fresh = new CircuitRegistry({ now: () => clock, failureThreshold: 2, cooldownMs: 5_000 });
    const refused = await listGoogleDriveFiles({
      token: "t",
      fetchImpl: async () => ({ ok: false, status: 401, headers: { get: () => null }, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0), text: async () => "" }),
      circuits: fresh,
      circuitKey: key,
    });
    assert.equal(refused.ok, false);
    assert.equal(fresh.snapshot(key)?.consecutiveFailures, 0);
    assert.equal(fresh.snapshot(key)?.state, "closed");
  });

  it("a Drive 401 answer closes a half-open trial instead of holding the lease", async () => {
    const { CircuitRegistry } = await import("../../integration-resilience.ts");
    let clock = 9_000_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:u2:cloud:google_drive";
    const reply = (status: number) => async () => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => ({ files: [] }), arrayBuffer: async () => new ArrayBuffer(1), text: async () => "hello" });
    await listGoogleDriveFiles({ token: "t", fetchImpl: reply(503) as never, circuits, circuitKey: key });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    const refused = await listGoogleDriveFiles({ token: "t", fetchImpl: reply(401) as never, circuits, circuitKey: key });
    assert.equal(refused.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "an auth refusal is a live Drive answer");
  });

  it("an unsupported Google Drive type selection releases a half-open download trial without a request", async () => {
    const { CircuitRegistry } = await import("../../integration-resilience.ts");
    let clock = 9_500_000;
    const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:u3:cloud:google_drive";
    const reply = (status: number) => (async () => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(1), text: async () => "" })) as never;
    await fetchGoogleDriveFile({ token: "t", fileId: "f", name: "doc", mimeType: "application/pdf", fetchImpl: reply(503), circuits, circuitKey: key });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 5_000;
    let calls = 0;
    const guarded = await fetchGoogleDriveFile({
      token: "t", fileId: "f", name: "folder", mimeType: "application/vnd.google-apps.folder",
      fetchImpl: (async () => { calls += 1; return reply(200); }) as never, circuits, circuitKey: key,
    });
    assert.equal(guarded.ok, false);
    assert.equal(calls, 0, "the guard makes no Drive request");
    assert.equal(circuits.snapshot(key)?.state, "closed", "a local type guard released the trial lease");
  });

  it("lists and fetches via injected fetch", async () => {
    const listed = await listGoogleDriveFiles({
      token: "t",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ files: [{ id: "1", name: "pic.png", mimeType: "image/png", size: "4" }] }),
        arrayBuffer: async () => new ArrayBuffer(0),
        text: async () => "",
      }),
    });
    assert.equal(listed.ok, true);
    if (listed.ok) {
      assert.equal(listed.files[0]?.id, "1");
      assert.equal(listed.files[0]?.source, "google_drive");
    }

    const png = Uint8Array.from([137, 80, 78, 71]);
    const fetched = await fetchGoogleDriveFile({
      token: "t",
      fileId: "1",
      name: "pic.png",
      mimeType: "image/png",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({}),
        arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength),
        text: async () => "",
      }),
    });
    assert.equal(fetched.ok, true);
    if (fetched.ok) assert.equal(fetched.kind, "image");
  });

  it("does not call a refused Drive token a ServiceBoard problem", async () => {
    const listed = await listGoogleDriveFiles({
      token: "t",
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        headers: { get: () => null },
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(0),
        text: async () => "",
      }),
    });
    assert.equal(listed.ok, false);
    if (!listed.ok) {
      assert.equal(listed.state, "not_connected");
      assert.match(listed.error, /Nothing was listed/);
      assert.doesNotMatch(listed.error, /ServiceBoard|MCP Integration/);
    }
  });
});

describe("native Google Drive exports", () => {
  it("exports Docs to markdown, Sheets to CSV and Slides to PDF and attaches them honestly", async () => {
    const calls: string[] = [];
    const reply = (body: string) => async (url: string) => {
      calls.push(url);
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({}),
        arrayBuffer: async () => new TextEncoder().encode(body).buffer,
        text: async () => body,
      };
    };
    const doc = await fetchGoogleDriveFile({
      token: "t", fileId: "doc1", name: "Plan", mimeType: "application/vnd.google-apps.document",
      fetchImpl: reply("# Plan\n\nhello"),
    });
    assert.equal(doc.ok, true);
    assert.match(calls[0] ?? "", /\/doc1\/export\?mimeType=text%2Fmarkdown$/);
    if (doc.ok) {
      assert.equal(doc.kind, "text");
      assert.equal(doc.name, "Plan.md");
      assert.equal(doc.mimeType, "text/markdown");
    }

    const sheet = await fetchGoogleDriveFile({
      token: "t", fileId: "sheet1", name: "Budget", mimeType: "application/vnd.google-apps.spreadsheet",
      fetchImpl: reply("a,b\n1,2"),
    });
    assert.equal(sheet.ok, true);
    assert.match(calls[1] ?? "", /\/sheet1\/export\?mimeType=text%2Fcsv$/);
    if (sheet.ok) {
      assert.equal(sheet.name, "Budget.csv");
      assert.equal(sheet.kind, "text");
    }

    // Slides export to PDF, which is binary and therefore not an attachable image/text payload.
    const pdf = Uint8Array.from([37, 80, 68, 70]);
    const slides = await fetchGoogleDriveFile({
      token: "t", fileId: "deck1", name: "Deck", mimeType: "application/vnd.google-apps.presentation",
      fetchImpl: async (url: string) => {
        calls.push(url);
        return {
          ok: true, status: 200, headers: { get: () => null }, json: async () => ({}),
          arrayBuffer: async () => pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength), text: async () => "",
        };
      },
    });
    assert.match(calls[2] ?? "", /\/deck1\/export\?mimeType=application%2Fpdf$/);
    assert.equal(slides.ok, true);
    if (slides.ok) {
      assert.equal(slides.kind, "unsupported");
      assert.equal(slides.name, "Deck.pdf");
      assert.equal(slides.mimeType, "application/pdf");
      // The composer refuses an unsupported kind rather than pretending it can attach it.
      assert.equal(packageCloudFetchForComposer(slides).ok, false);
    }

    const folder = await fetchGoogleDriveFile({
      token: "t", fileId: "folder1", name: "Folder", mimeType: "application/vnd.google-apps.folder",
      fetchImpl: reply("should not be fetched"),
    });
    assert.equal(folder.ok, false);
    if (!folder.ok) assert.match(folder.error, /unsupported Google type|folder/i);
    assert.equal(calls.length, 3, "a folder must not be fetched");
  });
});

it("a Drive 2xx listing with a broken body releases a half-open trial without throwing", async () => {
  const { CircuitRegistry } = await import("../../integration-resilience.ts");
  let clock = 10_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:u4:cloud:google_drive";
  await listGoogleDriveFiles({ token: "t", fetchImpl: (async () => ({ ok: false, status: 503, headers: { get: () => null }, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0), text: async () => "" })) as never, circuits, circuitKey: key });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const broken = (async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new TypeError("body stream broke"); }, arrayBuffer: async () => new ArrayBuffer(0), text: async () => "" })) as never;
  const result = await listGoogleDriveFiles({ token: "t", fetchImpl: broken, circuits, circuitKey: key });
  assert.equal(result.ok, false);
  assert.match(result.error, /unreadable listing/i);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a broken 2xx listing is not an outage");
});

it("a Drive 2xx file body that breaks mid-read releases a half-open download trial", async () => {
  const { CircuitRegistry } = await import("../../integration-resilience.ts");
  let clock = 11_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:u5:cloud:google_drive";
  const reply = (status: number) => (async () => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(1), text: async () => "" })) as never;
  await fetchGoogleDriveFile({ token: "t", fileId: "f", name: "x.txt", mimeType: "text/plain", fetchImpl: reply(503), circuits, circuitKey: key });
  assert.equal(circuits.snapshot(key)?.state, "open");
  clock = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const body = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("part")); controller.error(new TypeError("stream broke")); } });
  const broken = (async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}), arrayBuffer: async () => { throw new TypeError("stream broke"); }, text: async () => "", body })) as never;
  const result = await fetchGoogleDriveFile({ token: "t", fileId: "f", name: "x.txt", mimeType: "text/plain", fetchImpl: broken, circuits, circuitKey: key });
  assert.equal(result.ok, false);
  assert.match(result.error, /unreadable file body/i);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a broken 2xx file body is not an outage");
});

it("Drive 2xx listing and file body timeouts reopen their half-open circuits", async () => {
  const { CircuitRegistry } = await import("../../integration-resilience.ts");
  let clock = 12_000_000;
  const circuits = new CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
  const listingKey = "owner:timeout-list:cloud:google_drive";
  const downloadKey = "owner:timeout-download:cloud:google_drive";
  const failedStatus = (async () => ({ ok: false, status: 503, headers: { get: () => null }, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0), text: async () => "" })) as never;
  await listGoogleDriveFiles({ token: "t", fetchImpl: failedStatus, circuits, circuitKey: listingKey });
  const listUntil = circuits.snapshot(listingKey)?.openUntil;
  assert.equal(circuits.snapshot(listingKey)?.state, "open");
  clock = Date.parse(listUntil ?? "") + 1;
  const listTimeout = (async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); }, arrayBuffer: async () => new ArrayBuffer(0), text: async () => "" })) as never;
  await listGoogleDriveFiles({ token: "t", fetchImpl: listTimeout, circuits, circuitKey: listingKey });
  assert.equal(circuits.snapshot(listingKey)?.state, "open", "listing body timeout must reopen its trial");
  clock = Date.parse(circuits.snapshot(listingKey)?.openUntil ?? "") + 1;
  const listController = new AbortController();
  const listNormalized = (async () => ({
    ok: true, status: 200, headers: { get: () => null },
    json: async () => {
      listController.abort(new DOMException("The operation timed out", "TimeoutError"));
      throw new TypeError("The operation was aborted");
    }, arrayBuffer: async () => new ArrayBuffer(0), text: async () => "",
  })) as never;
  await listGoogleDriveFiles({ token: "t", fetchImpl: listNormalized, circuits, circuitKey: listingKey, signal: listController.signal });
  assert.equal(circuits.snapshot(listingKey)?.state, "open", "normalized listing timeout must reopen its trial");

  await fetchGoogleDriveFile({ token: "t", fileId: "f", name: "x.txt", mimeType: "text/plain", fetchImpl: failedStatus, circuits, circuitKey: downloadKey });
  const downloadUntil = circuits.snapshot(downloadKey)?.openUntil;
  assert.equal(circuits.snapshot(downloadKey)?.state, "open");
  clock = Math.max(clock, Date.parse(downloadUntil ?? "") + 1);
  const downloadTimeout = (async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}), arrayBuffer: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); }, text: async () => "" })) as never;
  await fetchGoogleDriveFile({ token: "t", fileId: "f", name: "x.txt", mimeType: "text/plain", fetchImpl: downloadTimeout, circuits, circuitKey: downloadKey });
  assert.equal(circuits.snapshot(downloadKey)?.state, "open", "file body timeout must reopen its trial");
  clock = Date.parse(circuits.snapshot(downloadKey)?.openUntil ?? "") + 1;
  const downloadController = new AbortController();
  const downloadNormalized = (async () => ({
    ok: true, status: 200, headers: { get: () => null }, json: async () => ({}),
    arrayBuffer: async () => {
      downloadController.abort(new DOMException("The operation timed out", "TimeoutError"));
      throw new TypeError("The operation was aborted");
    }, text: async () => "",
  })) as never;
  await fetchGoogleDriveFile({ token: "t", fileId: "f", name: "x.txt", mimeType: "text/plain", fetchImpl: downloadNormalized, circuits, circuitKey: downloadKey, signal: downloadController.signal });
  assert.equal(circuits.snapshot(downloadKey)?.state, "open", "normalized download timeout must reopen its trial");
});
