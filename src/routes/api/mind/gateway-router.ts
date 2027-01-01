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
import { readJsonObjectBody } from "@/lib/mind/request-body";
import { haltIsOn } from "@/lib/mind/halt.server";
import { allowSharedMindRequest } from "@/lib/mind/rate-limit.server";

const JSON_HEADERS = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const MAX_GATEWAY_BODY_BYTES = 2_500_000;
const MAX_IMAGE_DATA_URL_BYTES = 1_000_000;
const VALID_CATEGORIES = new Set<GatewayCategory>(["code", "reasoning", "chat", "vision"]);

export const Route = createFileRoute("/api/mind/gateway-router")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        let ownerId: string;
        try {
          ownerId = await requireUserId(readBearerToken(request));
        } catch {
          return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: JSON_HEADERS });
        }

        const categories: GatewayCategory[] = ["code", "reasoning", "chat", "vision"];
        const table = categories.reduce((acc, cat) => {
          acc[cat] = gatewayCandidates(cat).map((c) => ({
            provider: c.provider,
            model: c.model,
            configured: c.keyEnv ? !!process.env[c.keyEnv] : true,
          }));
          return acc;
        }, {} as Record<string, Array<{ provider: string; model: string; configured: boolean }>>);

        const recent = recentGatewayRoutes(ownerId).map(({ ownerId: _ownerId, ...rest }) => rest);
        const latest = recent[0] || null;

        return new Response(JSON.stringify({
          ok: true,
          categories,
          table,
          recent,
          latest,
          badge: latest ? badgeFromRouteRecord(latest) : null,
        }), {
          headers: JSON_HEADERS,
        });
      },
      POST: async ({ request }) => {
        let ownerId: string;
        try {
          ownerId = await requireUserId(readBearerToken(request));
        } catch {
          return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: JSON_HEADERS });
        }
        const origin = assertSameOrigin(request);
        if (!origin.ok) return new Response(JSON.stringify({ ok: false, error: "Forbidden" }), { status: 403, headers: JSON_HEADERS });

        let halted = true;
        try {
          halted = await haltIsOn(ownerId);
        } catch {
          halted = true;
        }
        if (halted) {
          return new Response(JSON.stringify({ ok: false, error: "Emergency stop is active." }), { status: 403, headers: JSON_HEADERS });
        }

        if (!await allowSharedMindRequest("gateway_router", ownerId, 30, 60_000)) {
          return new Response(JSON.stringify({ ok: false, error: "Too many gateway requests. Try again shortly." }), { status: 429, headers: JSON_HEADERS });
        }

        const parsed = await readJsonObjectBody(request, MAX_GATEWAY_BODY_BYTES);
        if (!parsed.ok) {
          return new Response(JSON.stringify({ ok: false, error: parsed.error }), { status: parsed.status, headers: JSON_HEADERS });
        }

        const { text, images, category: rawCategory, dryRun } = parsed.body;
        if (typeof text !== "string" || text.length === 0 || text.length > 20_000) {
          return new Response(JSON.stringify({ ok: false, error: "Invalid text" }), { status: 400, headers: JSON_HEADERS });
        }
        const category = rawCategory === undefined || rawCategory === null
          ? undefined
          : (typeof rawCategory === "string" && VALID_CATEGORIES.has(rawCategory as GatewayCategory)
            ? rawCategory as GatewayCategory
            : null);
        if (category === null) {
          return new Response(JSON.stringify({ ok: false, error: "Invalid category" }), { status: 400, headers: JSON_HEADERS });
        }

        let validatedImages: string[] | undefined;
        if (images !== undefined) {
          if (!Array.isArray(images) || images.length > 4) {
            return new Response(JSON.stringify({ ok: false, error: "Too many images" }), { status: 400, headers: JSON_HEADERS });
          }
          for (const img of images) {
            if (typeof img !== "string" || !img.startsWith("data:image/") || img.length > MAX_IMAGE_DATA_URL_BYTES) {
              return new Response(JSON.stringify({ ok: false, error: "Invalid image format or size" }), { status: 400, headers: JSON_HEADERS });
            }
          }
          validatedImages = images as string[];
        }

        if (dryRun) {
          const classification = classifyGatewayRequest({ text, hasImages: !!validatedImages?.length, forced: category });
          const candidates = gatewayCandidates(classification.category).map((c) => ({
            provider: c.provider,
            model: c.model,
            configured: c.keyEnv ? !!process.env[c.keyEnv] : true,
          }));
          return new Response(JSON.stringify({ ok: true, dryRun: true, classification, candidates }), {
            headers: JSON_HEADERS,
          });
        }

        try {
          const { record, text: resultText } = await routeGatewayRequest({
            ownerId,
            text,
            images: validatedImages,
            forced: category,
            signal: request.signal,
          });
          const { ownerId: _ownerId, ...publicRecord } = record;

          if (!record.ok) {
            return new Response(JSON.stringify({ ok: false, record: publicRecord }), {
              status: 502,
              headers: JSON_HEADERS,
            });
          }

          return new Response(JSON.stringify({
            ok: true,
            text: resultText,
            record: publicRecord,
            badge: badgeFromRouteRecord(record),
          }), {
            headers: JSON_HEADERS,
          });
        } catch {
          return new Response(JSON.stringify({ ok: false, error: "Request processing failed" }), { status: 500, headers: JSON_HEADERS });
        }
      },
    },
  },
});
