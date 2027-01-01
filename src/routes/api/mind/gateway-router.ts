import { createFileRoute } from "@tanstack/react-router";
import { 
  routeGatewayRequest, 
  recentGatewayRoutes, 
  badgeFromRouteRecord 
} from "../../../lib/mind/gateway-auto-router.server.ts";
import { 
  classifyGatewayRequest, 
  gatewayCandidates, 
  type GatewayCategory 
} from "../../../lib/mind/gateway-auto-router.ts";
import { requireUserId } from "@/lib/auth/verify.server";
import { readBearerToken } from "@/lib/auth/bearer";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";

const JSON_HEADERS = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" };

export const Route = createFileRoute("/api/mind/gateway-router")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await requireUserId(readBearerToken(request));
        } catch (e) {
          return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: JSON_HEADERS });
        }

        const categories: GatewayCategory[] = ["code", "reasoning", "chat", "vision"];
        const table = categories.reduce((acc, cat) => {
          acc[cat] = gatewayCandidates(cat).map(c => ({
            provider: c.provider,
            model: c.model,
            configured: c.keyEnv ? !!process.env[c.keyEnv] : true
          }));
          return acc;
        }, {} as Record<string, any>);

        const recent = recentGatewayRoutes();
        const latest = recent[0] || null;

        return new Response(JSON.stringify({
          ok: true,
          categories,
          table,
          recent,
          latest,
          badge: latest ? badgeFromRouteRecord(latest) : null
        }), {
          headers: JSON_HEADERS
        });
      },
      POST: async ({ request }) => {
        try {
          await requireUserId(readBearerToken(request));
        } catch (e) {
          return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: JSON_HEADERS });
        }
        const origin = assertSameOrigin(request);
        if (!origin.ok) return new Response(JSON.stringify({ ok: false, error: "Forbidden" }), { status: 403, headers: JSON_HEADERS });

        try {
          const body = await request.json();
          const { text, images, category, dryRun } = body;

          if (typeof text !== "string" || text.length === 0 || text.length > 20000) {
            return new Response(JSON.stringify({ ok: false, error: "Invalid text" }), { status: 400, headers: JSON_HEADERS });
          }

          if (images) {
            if (!Array.isArray(images) || images.length > 4) {
              return new Response(JSON.stringify({ ok: false, error: "Too many images" }), { status: 400, headers: JSON_HEADERS });
            }
            for (const img of images) {
              if (typeof img !== "string" || !img.startsWith("data:image/")) {
                return new Response(JSON.stringify({ ok: false, error: "Invalid image format" }), { status: 400, headers: JSON_HEADERS });
              }
            }
          }

          if (dryRun) {
            const classification = classifyGatewayRequest({ text, hasImages: !!images?.length, forced: category });
            const candidates = gatewayCandidates(classification.category);
            return new Response(JSON.stringify({ ok: true, dryRun: true, classification, candidates }), {
              headers: JSON_HEADERS
            });
          }

          const { record, text: resultText } = await routeGatewayRequest({
            text,
            images,
            forced: category,
            signal: request.signal
          });

          if (!record.ok) {
            return new Response(JSON.stringify({ ok: false, record }), { 
              status: 502,
              headers: JSON_HEADERS
            });
          }

          return new Response(JSON.stringify({
            ok: true,
            text: resultText,
            record,
            badge: badgeFromRouteRecord(record)
          }), {
            headers: JSON_HEADERS
          });
        } catch (e) {
          return new Response(JSON.stringify({ ok: false, error: "Request processing failed" }), { status: 400, headers: JSON_HEADERS });
        }
      }
    }
  }
});
