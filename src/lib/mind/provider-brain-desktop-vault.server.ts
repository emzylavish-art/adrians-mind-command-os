import { spawn } from "node:child_process";

type DesktopVaultRequest = {
  operation: "read" | "write" | "remove";
  providerId: string;
  plaintextBase64?: string;
};
type DesktopVaultResponse = { ok: boolean; plaintextBase64?: string; error?: string };

const MAX_INPUT_BYTES = 14_100_000;
const MAX_OUTPUT_BYTES = 20_000_000;

function validateProviderId(providerId: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(providerId)) throw new Error("Invalid provider id");
}

async function invokeHost(request: DesktopVaultRequest, executable = process.env.ADRIAN_MINDOS_VAULT_HOST?.trim()): Promise<DesktopVaultResponse> {
  if (!executable) throw new Error("Native desktop provider vault host is not installed or configured.");
  const input = JSON.stringify(request);
  if (Buffer.byteLength(input) > MAX_INPUT_BYTES) throw new Error("Native provider vault request exceeds the size limit.");

  return new Promise((resolve, reject) => {
    const child = spawn(executable, [], { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    let output = "";
    let settled = false;
    const finish = (error?: Error, response?: DesktopVaultResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else if (!response?.ok) reject(new Error(response?.error || "Native desktop provider vault operation failed."));
      else resolve(response);
    };
    const timeout = setTimeout(() => {
      child.kill();
      finish(new Error("Native desktop provider vault timed out."));
    }, 20_000);
    child.on("error", () => finish(new Error("Native desktop provider vault host could not be started.")));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
      if (Buffer.byteLength(output) > MAX_OUTPUT_BYTES) {
        child.kill();
        finish(new Error("Native desktop provider vault response exceeded the size limit."));
      }
    });
    child.on("close", code => {
      if (settled) return;
      if (code !== 0) return finish(new Error("Native desktop provider vault host exited unsuccessfully."));
      try { finish(undefined, JSON.parse(output.trim()) as DesktopVaultResponse); }
      catch { finish(new Error("Native desktop provider vault returned an invalid response.")); }
    });
    child.stdin.on("error", () => finish(new Error("Native desktop provider vault request could not be written.")));
    child.stdin.end(input);
  });
}

/** Server-only adapter for the packaged Rust host. It never shells through a command interpreter. */
export class DesktopProviderVaultBridge {
  #executable?: string;
  constructor(executable = process.env.ADRIAN_MINDOS_VAULT_HOST?.trim()) {
    this.#executable = executable || undefined;
  }
  async write(providerId: string, json: string): Promise<void> {
    validateProviderId(providerId);
    const plaintextBase64 = Buffer.from(json, "utf8").toString("base64").replace(/=+$/, "");
    await invokeHost({ operation: "write", providerId, plaintextBase64 }, this.#executable);
  }
  async read(providerId: string): Promise<string> {
    validateProviderId(providerId);
    const result = await invokeHost({ operation: "read", providerId }, this.#executable);
    if (!result.plaintextBase64) throw new Error("Native desktop provider vault returned no payload.");
    return Buffer.from(result.plaintextBase64, "base64").toString("utf8");
  }
  async remove(providerId: string): Promise<void> {
    validateProviderId(providerId);
    await invokeHost({ operation: "remove", providerId }, this.#executable);
  }
}
