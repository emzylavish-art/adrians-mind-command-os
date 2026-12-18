import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { loadAiHubGuardrails } from "@/lib/mind/ai-hub-policy.server";
import { runBuildEngineAcceptanceSequence } from "@/lib/mind/build-acceptance";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { haltIsOn } from "@/lib/mind/halt.server";
import { machineRequired } from "@/lib/mind/kimi/account-workspace";
import { loadPermissionCenter, savePermissionCenterState } from "@/lib/mind/permission-center.server";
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

export const Route = createFileRoute("/api/mind/build/acceptance")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return json({ ok: false, error: origin.error }, 403);
        let ownerId: string;
        try {
          ownerId = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Build acceptance could not verify your session." }, status);
        }
        try {
          if (await haltIsOn(ownerId)) {
            return json({ ok: false, error: "Emergency stop is on. Build acceptance sequence did not run." }, 403);
          }
        } catch {
          return json({ ok: false, error: "Emergency stop status is unavailable. Build acceptance sequence did not run." }, 503);
        }
        // Optional body (empty POST allowed; accepts { mode: "dry-run" | "live" }).
        let hubMode: "dry-run" | "live" = "dry-run";
        const rawLen = Number(request.headers.get("content-length") || "0");
        if (rawLen > 0) {
          const parsed = await readJsonObjectBody(request, 8_192);
          if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
          if (parsed.body.mode !== undefined) {
            if (parsed.body.mode !== "dry-run" && parsed.body.mode !== "live") {
              return json({ ok: false, error: "Unsupported acceptance mode. Use 'dry-run' or 'live'." }, 400);
            }
            hubMode = parsed.body.mode;
          }
        }
        if (ownerId !== "dev-user") {
          return json({ ok: false, error: `${machineRequired} The 10-step acceptance sequence runs on an isolated writable hosted Build worker.` }, 409);
        }
        try {
          const { state } = await loadPermissionCenter(ownerId);
          const guardrails = loadAiHubGuardrails(ownerId);
          const report = await runBuildEngineAcceptanceSequence({
            ownerId,
            permissionState: state,
            guardrails,
            hubMode,
          });
          if (report.permissionState) {
            savePermissionCenterState(ownerId, report.permissionState);
          }
          return json({
            ok: report.ok,
            steps: report.steps,
            detectedError: report.detectedError,
            previewStatus: report.previewStatus,
            savedReceiptPath: report.savedReceiptPath,
            deniedDeleteChecked: report.deniedDeleteChecked,
            hubMode: report.hubMode,
            liveReplyProof: report.liveReplyProof,
            hubRoute: report.hubRoute,
            missingProviderCheck: report.missingProviderCheck,
            permissionEventsRecorded: report.permissionState?.events.length ?? 0,
          });
        } catch (error) {
          const detail = error instanceof Error ? error.message : "Build acceptance sequence failed.";
          return json({ ok: false, error: detail, hubMode }, hubMode === "live" ? 502 : 500);
        }
      },
    },
  },
});
