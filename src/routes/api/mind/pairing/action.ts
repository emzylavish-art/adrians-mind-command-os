import { createFileRoute } from "@tanstack/react-router";
import {
  handleSignAction,
  handleVerifyAction,
  handleReportAction,
  handleRotateToken,
} from "@/lib/mind/pairing/pairing.server";

export const Route = createFileRoute("/api/mind/pairing/action")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const url = new URL(request.url);
        const op = url.searchParams.get("op");
        if (!op || op === "sign") return handleSignAction(request);
        if (op === "verify") return handleVerifyAction(request);
        if (op === "report") return handleReportAction(request);
        if (op === "rotate") return handleRotateToken(request);
        return Response.json(
          { ok: false, error: "Unknown pairing action." },
          {
            status: 400,
            headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
          },
        );
      },
    },
  },
});
