import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { WINDOWS_PERMISSION_NOT_GRANTED } from "@/lib/mind/permission-center";
import { loadPermissionCenter, mutatePermissionCenter } from "@/lib/mind/permission-center.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export const Route = createFileRoute("/api/mind/permissions")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        let ownerId: string;
        try {
          ownerId = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Permission Center could not verify your session." }, status);
        }
        try {
          const { state, haltState } = await loadPermissionCenter(ownerId);
          return json({
            ok: true,
            ownerId,
            haltState,
            state,
            windowsPermissionGranted: false,
            windowsStatusNote: WINDOWS_PERMISSION_NOT_GRANTED,
          });
        } catch {
          return json({ ok: false, error: "Permission Center is temporarily unavailable." }, 503);
        }
      },
      POST: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return json({ ok: false, error: origin.error }, 403);
        let ownerId: string;
        try {
          ownerId = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Permission Center could not verify your session." }, status);
        }
        const parsed = await readJsonObjectBody(request, 65_536);
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
        try {
          const outcome = await mutatePermissionCenter(ownerId, parsed.body);
          return json(
            {
              ok: outcome.ok,
              error: outcome.error,
              message: outcome.message,
              ran: outcome.ran,
              result: outcome.result,
              record: outcome.record,
              haltState: outcome.haltState,
              state: outcome.state,
              windowsPermissionGranted: false,
              windowsStatusNote: WINDOWS_PERMISSION_NOT_GRANTED,
            },
            outcome.status,
          );
        } catch {
          return json({ ok: false, error: "Permission Center operation failed. Nothing was reported as granted." }, 503);
        }
      },
    },
  },
});
