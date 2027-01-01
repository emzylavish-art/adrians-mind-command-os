import { createFileRoute } from "@tanstack/react-router";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { handleMindTurn } from "@/lib/mind/turn.server";

export const Route = createFileRoute("/api/mind/turn")({
  server: {
    handlers: {
      GET: ({ request }) => handleMindTurn(request),
      POST: ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) {
          return Response.json(
            { ok: false, error: origin.error },
            { status: 403, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } },
          );
        }
        return handleMindTurn(request);
      },
    },
  },
});
