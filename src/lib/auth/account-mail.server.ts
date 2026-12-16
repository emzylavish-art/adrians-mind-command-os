import { createHash } from "node:crypto";
import { accountMailConfiguration } from "./account-mail.ts";
import { sharedIntegrationCircuits, type CircuitRegistry } from "../mind/integration-resilience.ts";

type Sender = NonNullable<ReturnType<typeof accountMailConfiguration>>;

/** Process-wide key: account mail runs before any owner session exists. */
export const ACCOUNT_MAIL_CIRCUIT_KEY = "account-mail:resend";
const MAX_ACCOUNT_MAIL_RECEIPT_BYTES = 16_384;

async function readReceipt(response: Response): Promise<{ id?: unknown } | null> {
  const declared = Number(response.headers?.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > MAX_ACCOUNT_MAIL_RECEIPT_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) {
    // Lightweight injected responses in tests may implement only json(). Real
    // fetch responses have a body stream and always take the bounded path below.
    return await response.json() as { id?: unknown } | null;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_ACCOUNT_MAIL_RECEIPT_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    try { reader.releaseLock(); } catch { /* already released by the runtime */ }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)) as { id?: unknown } | null; } catch { return null; }
}

export async function sendAccountMail(
  config: Sender,
  action: "verify" | "reset",
  to: string,
  token: string,
  deps: { fetch?: typeof fetch; circuits?: CircuitRegistry } = {},
) {
  const verify = action === "verify";
  const link = new URL(verify ? "/api/auth/verify-email" : "/login", config.origin);
  if (verify) {
    link.searchParams.set("token", token);
    link.searchParams.set("callbackURL", config.origin + "/?section=settings&pane=sessions");
  } else {
    link.searchParams.set("recover", "1");
    link.hash = new URLSearchParams({ reset: token }).toString();
  }
  const idempotencyKey = createHash("sha256").update(action + ":" + token).digest("hex");
  const circuits = deps.circuits ?? sharedIntegrationCircuits;
  const admitted = circuits.admit(ACCOUNT_MAIL_CIRCUIT_KEY);
  if (!admitted.allowed) return false;
  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)("https://api.resend.com/emails", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { authorization: "Bearer " + config.key, "content-type": "application/json", "idempotency-key": "adrian-account-" + idempotencyKey },
      body: JSON.stringify({
        from: config.from, to: [to], subject: verify ? "Verify your Adrian account email" : "Reset your Adrian account password",
        text: (verify ? "Verify your account email with this link. It expires in 30 minutes." : "Reset your password with this link. It expires in 15 minutes.")
          + "\n\n" + link.href + "\n\nIf you did not request this, you can ignore this email.",
      }),
    });
  } catch {
    circuits.failure(ACCOUNT_MAIL_CIRCUIT_KEY, { status: null });
    return false;
  }
  if (!response.ok) {
    if (response.status === 429 || response.status >= 500 || response.status === 408) {
      circuits.failure(ACCOUNT_MAIL_CIRCUIT_KEY, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
    } else {
      // A non-retryable refusal means Resend answered, so release a trial lease.
      circuits.success(ACCOUNT_MAIL_CIRCUIT_KEY);
    }
  }
  let receipt: { id?: unknown } | null = null;
  if (response.ok) {
    try {
      receipt = await readReceipt(response);
      circuits.success(ACCOUNT_MAIL_CIRCUIT_KEY);
    } catch (caught) {
      if (caught instanceof Error && caught.name === "TimeoutError") {
        circuits.failure(ACCOUNT_MAIL_CIRCUIT_KEY, { status: null });
      } else {
        // A broken 2xx body is a shape defect, not an outage.
        circuits.success(ACCOUNT_MAIL_CIRCUIT_KEY);
      }
      receipt = null;
    }
  } else {
    await response.body?.cancel().catch(() => undefined);
  }
  return typeof receipt?.id === "string" && receipt.id.length > 0;
}
