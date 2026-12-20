import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const FILES = [
  "MindAgent.ps1",
  "Emergency-Stop.ps1",
  "KimiAcpClient.mjs",
  "Install-MindAgent.ps1",
  "Uninstall-MindAgent.ps1",
];
const TEST_KEY = "test-only-windows-installer-fixture-key-v1";
const TEST_PAIRING_CODE = "TEST-2345";
const TEST_BUILD_TOKEN = "TEST-ONLY-BUILD-TOKEN";
const MODES = new Set([
  "success",
  "manifest-signature-invalid",
  "handshake-rejected",
  "handshake-response-lost",
  "missing-handshake-token",
  "device-revoke-fails",
  "build-revoke-fails",
  "both-revokes-fail",
]);

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function canonicalPayload(manifest) {
  const entries = Object.keys(manifest.files)
    .sort()
    .map((name) => `${name}:${manifest.files[name].toLowerCase()}`);
  return `mind-agent-manifest|v=${manifest.version}|${entries.join("|")}`;
}

function signManifest(files) {
  const manifest = { version: "windows-fixture-1", files };
  manifest.signature = createHmac("sha256", TEST_KEY).update(canonicalPayload(manifest)).digest("hex");
  manifest.signedAt = new Date().toISOString();
  return manifest;
}

function signatureMatches(manifest) {
  if (!manifest || typeof manifest.signature !== "string" || !manifest.files || typeof manifest.files !== "object") return false;
  const expected = createHmac("sha256", TEST_KEY).update(canonicalPayload(manifest)).digest();
  let provided;
  try { provided = Buffer.from(manifest.signature, "hex"); }
  catch { return false; }
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

async function bodyJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 262_144) throw new Error("Fixture request body too large.");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function json(response, body, status = 200) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(body));
}

function freshState(mode = "success", nextDevice = 1) {
  return {
    mode,
    nextDevice,
    manifestGetCount: 0,
    manifestVerifyCount: 0,
    handshakeAttemptCount: 0,
    handshakeRejectCount: 0,
    handshakeCount: 0,
    deviceRevocationCount: 0,
    buildRevocationCount: 0,
    buildAuthorizationHeaderSeen: false,
    events: [],
  };
}

/** Loopback-only fake dashboard. It accepts only the fixed test pairing code. */
export function createFixtureServer({ repoRoot = process.cwd() } = {}) {
  const root = resolve(repoRoot);
  let state = freshState();

  const server = createServer(async (request, response) => {
    let url;
    try {
      url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);
    } catch {
      return json(response, { ok: false, error: "Bad fixture URL." }, 400);
    }

    try {
      if (request.method === "GET" && url.pathname === "/__test/state") {
        return json(response, state);
      }

      if (request.method === "POST" && url.pathname === "/__test/config") {
        const body = await bodyJson(request);
        if (typeof body.mode !== "string" || !MODES.has(body.mode)) {
          return json(response, { ok: false, error: "Unknown fixture mode." }, 400);
        }
        state = freshState(body.mode, state.nextDevice);
        return json(response, { ok: true, mode: state.mode });
      }

      if (request.method === "GET" && url.pathname === "/api/mind/pairing/manifest") {
        state.manifestGetCount += 1;
        state.events.push("manifest-get");
        const files = {};
        for (const name of FILES) {
          const content = readFileSync(join(root, "agent", "windows", name));
          files[name] = sha256(content);
        }
        const manifest = signManifest(files);
        if (state.mode === "manifest-signature-invalid") {
          manifest.signature = `${manifest.signature[0] === "0" ? "1" : "0"}${manifest.signature.slice(1)}`;
        }
        return json(response, { ok: true, manifest });
      }

      if (request.method === "POST" && url.pathname === "/api/mind/pairing/manifest" && url.searchParams.get("op") === "verify") {
        const body = await bodyJson(request);
        const manifest = body.manifest;
        const localFiles = body.localFiles;
        const valid = signatureMatches(manifest) && localFiles && typeof localFiles === "object" &&
          Object.entries(manifest.files).every(([name, hash]) => typeof localFiles[name] === "string" && localFiles[name].toLowerCase() === hash.toLowerCase());
        if (!valid) return json(response, { ok: false, error: "Fixture manifest verification failed." }, 400);
        state.manifestVerifyCount += 1;
        state.events.push("manifest-verify");
        return json(response, { ok: true });
      }

      if (request.method === "POST" && url.pathname === "/api/mind/pairing/handshake") {
        const body = await bodyJson(request);
        state.handshakeAttemptCount += 1;
        if (body.code !== TEST_PAIRING_CODE) {
          state.handshakeRejectCount += 1;
          state.events.push("handshake-rejected-code");
          return json(response, { ok: false, error: "Fixture accepts only its fixed test code." }, 400);
        }
        if (state.mode === "handshake-rejected") {
          state.handshakeRejectCount += 1;
          state.events.push("handshake-rejected-mode");
          return json(response, { ok: false, error: "Injected fixture handshake rejection." }, 200);
        }

        state.handshakeCount += 1;
        state.events.push("handshake");
        const sequence = state.nextDevice++;
        if (state.mode === "handshake-response-lost") {
          state.events.push("handshake-response-lost");
          return json(response, { ok: false, error: "Injected lost-handshake-response failure." }, 502);
        }
        const result = {
          ok: true,
          deviceId: `fixture-device-${sequence}`,
          tokenId: `fixture-token-id-${sequence}`,
          scopes: ["file-edit", "terminal"],
          expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          publicKeyFingerprint: "fixture-fingerprint",
        };
        if (state.mode !== "missing-handshake-token") result.token = `TEST-ONLY-DEVICE-TOKEN-${sequence}`;
        return json(response, result);
      }

      if (request.method === "POST" && url.pathname === "/api/mind/pairing/stop") {
        await bodyJson(request);
        state.deviceRevocationCount += 1;
        state.events.push("device-revoke");
        if (state.mode === "device-revoke-fails" || state.mode === "both-revokes-fail") {
          return json(response, { ok: false, error: "Injected fixture device-revoke failure." }, 200);
        }
        return json(response, { ok: true, deviceId: "fixture-revoked-device" });
      }

      if (request.method === "DELETE" && url.pathname === "/api/mind/pc/register" && url.searchParams.get("self") === "1") {
        state.buildRevocationCount += 1;
        state.buildAuthorizationHeaderSeen = request.headers.authorization === `Bearer ${TEST_BUILD_TOKEN}`;
        state.events.push("build-revoke");
        if (state.mode === "build-revoke-fails" || state.mode === "both-revokes-fail") {
          return json(response, { ok: false, error: "Injected fixture Build-revoke failure." }, 200);
        }
        if (!state.buildAuthorizationHeaderSeen) return json(response, { ok: false, error: "Fixture Build bearer was missing." }, 401);
        return json(response, { ok: true });
      }

      return json(response, { ok: false, error: "No fixture route for this request." }, 404);
    } catch {
      return json(response, { ok: false, error: "Fixture request failed." }, 500);
    }
  });

  server.fixtureState = () => structuredClone(state);
  return server;
}

function startStandalone() {
  const repoRoot = process.env.MIND_FIXTURE_REPO_ROOT ?? process.cwd();
  const server = createFixtureServer({ repoRoot });
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture server did not bind a TCP port.");
    const ready = { host: "127.0.0.1", port: address.port };
    const readyFile = process.env.MIND_FIXTURE_READY_FILE;
    if (readyFile) writeFileSync(readyFile, JSON.stringify(ready));
    process.stdout.write(`Windows installer fixture ready on 127.0.0.1:${address.port}\n`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  startStandalone();
}
