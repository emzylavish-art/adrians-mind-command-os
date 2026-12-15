import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { requireUserId } from "@/lib/auth/verify.server";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { readDispatchPolicy, saveDispatchPolicy } from "@/lib/mind/dispatch-controls.server";
import { approveFinancialRequest, readFinancialSnapshot, reconcileFinancialInvoice, refreshVerifiedFreePricing, saveFinancialPolicy } from "@/lib/mind/financial-policy.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";
const POLICY_MAX_BODY_BYTES = 100_000;
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
export const Route = createFileRoute("/api/mind/dispatch-policy")({ server: { handlers: {
  GET: async ({ request }) => {
    try {
      const owner = await requireUserId(readBearerToken(request));
      const query = new URL(request.url).searchParams;
      const expectedOwner = query.get("ownerId");
      if (expectedOwner !== null && expectedOwner !== owner) return reply({ ok: false, error: "The account changed. Reload its monetary evidence." }, 403);
      if (query.get("section") === "financial") return reply({ ok: true, financial: await readFinancialSnapshot(owner) });
      return reply({ ok: true, policy: await readDispatchPolicy(owner) });
    } catch (error) {
      const status = sessionErrorStatus(error);
      return reply({ ok: false, error: status === 401 ? "Sign in is required." : "Account request limits or monetary evidence could not be read." }, status);
    }
  },
  POST: async ({ request }) => {
    const origin = assertSameOrigin(request); if (!origin.ok) return reply({ ok: false, error: origin.error }, 403);
    let owner: string;
    try {
      owner = await requireUserId(readBearerToken(request));
    } catch (error) {
      const status = sessionErrorStatus(error);
      return reply({ ok: false, error: status === 401 ? "Sign in is required." : "Account request limits could not verify your session." }, status);
    }
    const parsed = await readJsonObjectBody(request, POLICY_MAX_BODY_BYTES);
    if (!parsed.ok) return reply({ ok: false, error: parsed.error }, parsed.status);
    const body = parsed.body;
    const expectedOwner = body.ownerId ?? body.expectedOwnerId;
    if (expectedOwner !== undefined && expectedOwner !== owner) return reply({ ok: false, error: "The account changed. Reload its monetary evidence." }, 403);
    try {
      let result;
      if (body.action === "financial_save") result = await saveFinancialPolicy(owner, body.policy);
      else if (body.action === "financial_approve") {
        if (typeof body.id !== "string" || !body.id.trim() || typeof body.approve !== "boolean") return reply({ ok: false, error: "Approval requires a valid review id and decision." }, 400);
        result = await approveFinancialRequest(owner, body.id, body.approve);
      }
      else if (body.action === "financial_reconcile") {
        const inv = body.invoice;
        if (
          !inv ||
          typeof inv !== "object" ||
          Array.isArray(inv) ||
          typeof (inv as Record<string, unknown>).reservationId !== "string" ||
          typeof (inv as Record<string, unknown>).invoiceRef !== "string" ||
          typeof (inv as Record<string, unknown>).actualCostMicros !== "number" ||
          typeof (inv as Record<string, unknown>).currency !== "string" ||
          typeof (inv as Record<string, unknown>).confirmed !== "boolean"
        ) {
          return reply({ ok: false, error: "Invoice reconciliation requires a reservation, reference, amount, currency, and confirmation." }, 400);
        }
        const invoice = inv as { reservationId: string; invoiceRef: string; actualCostMicros: number; currency: string; confirmed: boolean };
        result = await reconcileFinancialInvoice(owner, invoice);
      }
      else if (body.action === "financial_refresh_free") result = await refreshVerifiedFreePricing(owner);
      else if (body.action) return reply({ ok: false, error: "Unsupported financial action." }, 400);
      else {
        if (typeof body.paused !== "boolean" || typeof body.dailyLimit !== "number" || typeof body.expectedRevision !== "number") {
          return reply({ ok: false, error: "Policy update requires paused, dailyLimit, and expectedRevision." }, 400);
        }
        result = await saveDispatchPolicy(owner, { paused: body.paused, dailyLimit: body.dailyLimit, expectedRevision: body.expectedRevision });
      }
      return reply(result, result.ok ? 200 : 409);
    } catch { return reply({ ok: false, error: "The account request policy, review or invoice record was not confirmed. Refresh before repeating it." }, 503); }
  },
} } });
