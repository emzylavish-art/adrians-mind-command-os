import { createFileRoute } from "@tanstack/react-router";

/** Compatibility entry point for clients that probe the short Adrian health path. */
export const Route = createFileRoute("/api/mind/health")({
  server: {
    handlers: {
      GET: ({ request }) => Response.redirect(new URL("/api/mind/dashboard/health", request.url), 307),
    },
  },
});
