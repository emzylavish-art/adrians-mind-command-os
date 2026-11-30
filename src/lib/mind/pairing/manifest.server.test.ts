import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { AGENT_FILE_TEXT } from "./agent-file-text.ts";
import { hashContent } from "./integrity.ts";
import { setManagementKeyForTests } from "./management-key.ts";
import { buildSignedAgentManifest } from "./manifest.server.ts";

const NAMES = ["MindAgent.ps1", "Emergency-Stop.ps1", "KimiAcpClient.mjs", "Install-MindAgent.ps1", "Uninstall-MindAgent.ps1"] as const;

describe("pairing manifest without the repository filesystem", () => {
  afterEach(() => setManagementKeyForTests(null));

  it("keeps the bundled agent text identical to the repository files", () => {
    const root = join(import.meta.dirname, "../../../../agent/windows");
    for (const name of NAMES) {
      assert.equal(AGENT_FILE_TEXT[name], readFileSync(join(root, name), "utf8"));
    }
  });

  it("signs the bundled files when the working directory has no agent directory", () => {
    setManagementKeyForTests("test-management-key-not-real");
    const signed = buildSignedAgentManifest("/missing/production/root");
    assert.equal(signed.ok, true);
    if (!signed.ok) return;
    for (const name of NAMES) {
      assert.equal(signed.manifest.files[name], hashContent(AGENT_FILE_TEXT[name]!));
    }
  });
});
