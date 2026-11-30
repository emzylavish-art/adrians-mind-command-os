import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hashContent, signAgentManifest } from "./integrity.ts";
import { AGENT_FILE_TEXT } from "./agent-file-text.ts";

const AGENT_FILES = ["MindAgent.ps1", "Emergency-Stop.ps1", "KimiAcpClient.mjs", "Install-MindAgent.ps1", "Uninstall-MindAgent.ps1"] as const;

function readAgentFile(name: string, repoRoot: string): string | null {
  try {
    return readFileSync(join(repoRoot, "agent", "windows", name), "utf8");
  } catch {
    const bundled = AGENT_FILE_TEXT[name];
    return typeof bundled === "string" ? bundled : null;
  }
}

export function buildSignedAgentManifest(repoRoot = process.cwd()) {
  const files: Record<string, string> = {};
  for (const name of AGENT_FILES) {
    const text = readAgentFile(name, repoRoot);
    if (text === null) {
      return { ok: false as const, error: `Missing agent file: ${name}` };
    }
    files[name] = hashContent(text);
  }
  return signAgentManifest(files, "1");
}
