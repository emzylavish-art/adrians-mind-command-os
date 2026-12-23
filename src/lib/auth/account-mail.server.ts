import { createHash } from "node:crypto";
import { accountMailConfiguration } from "./account-mail.ts";
import { sharedIntegrationCircuits, type CircuitRegistry } from "../mind/integration-resilience.ts";

type Sender = NonNullable<ReturnType<typeof accountMailConfiguration>>;

/** Process-wide key: account mail runs before any owner session exists. */
export const ACCOUNT_MAIL_CIRCUIT_KEY = "account-mail:resend";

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
      receipt = await response.json() as { id?: unknown } | null;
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
  }
  return typeof receipt?.id === "string" && receipt.id.length > 0;
}
