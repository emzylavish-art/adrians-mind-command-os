import { createHash } from "node:crypto";
import { access } from "node:fs/promises";
import { createFileRoute } from "@tanstack/react-router";
import { requireUserId, UnauthorizedError } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { allowSharedMindRequest } from "@/lib/mind/rate-limit.server";
import { DesktopProviderVaultBridge } from "@/lib/mind/provider-brain-desktop-vault.server";

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

async function owner(request: Request): Promise<string> {
  const header = request.headers.get("authorization");
  const bearer = header?.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : undefined;
  return requireUserId(bearer);
}

function scopedProviderId(ownerId: string): string {
  const digest = createHash("sha256").update(ownerId).digest("hex").slice(0, 24);
  return `owner-${digest}-runtime`;
}

export const Route = createFileRoute("/api/mind/provider-brain-vault")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await owner(request);
          const executable = process.env.ADRIAN_MINDOS_VAULT_HOST?.trim();
          let available = false;
          if (executable) {
            try { await access(executable); available = true; } catch { available = false; }
          }
          return reply({ ok: true, available });
        } catch (error) {
          if (error instanceof UnauthorizedError) return reply({ ok: false, error: "Sign in is required." }, 401);
          return reply({ ok: false, error: "Desktop vault status is unavailable." }, 503);
        }
      },
      POST: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return reply({ ok: false, error: origin.error }, 403);
        let ownerId: string;
        try { ownerId = await owner(request); }
        catch { return reply({ ok: false, error: "Sign in is required." }, 401); }
        if (!await allowSharedMindRequest("provider_config", ownerId, 15)) {
          return reply({ ok: false, error: "Too many secure vault operations. Please wait." }, 429);
        }
        let input: Record<string, unknown>;
        try {
          const raw = await request.text();
          if (raw.length > 14_100_000) return reply({ ok: false, error: "The native vault request is too large." }, 413);
          const parsed: unknown = JSON.parse(raw);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return reply({ ok: false, error: "Invalid native vault request." }, 400);
          input = parsed as Record<string, unknown>;
        } catch { return reply({ ok: false, error: "Invalid native vault JSON." }, 400); }
        if (input.expectedOwnerId !== ownerId) return reply({ ok: false, error: "The signed-in account changed. Reload secure vault settings." }, 409);
        const operation = input.operation;
        if (operation !== "read" && operation !== "write" && operation !== "remove") return reply({ ok: false, error: "Unsupported native vault operation." }, 400);
        if (operation === "write" && (typeof input.payload !== "string" || input.payload.length > 10_000_000)) {
          return reply({ ok: false, error: "The provider vault payload is invalid or too large." }, 413);
        }
        try {
          const bridge = new DesktopProviderVaultBridge();
          const providerId = scopedProviderId(ownerId);
          if (operation === "write") {
            await bridge.write(providerId, input.payload as string);
            return reply({ ok: true });
          }
          if (operation === "read") return reply({ ok: true, payload: await bridge.read(providerId) });
          await bridge.remove(providerId);
          return reply({ ok: true });
        } catch (error) {
          const message = error instanceof Error ? error.message : "Native desktop provider vault operation failed.";
          return reply({ ok: false, error: message }, 503);
        }
      },
    },
  },
});
