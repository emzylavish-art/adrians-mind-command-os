import { createFileRoute } from "@tanstack/react-router";

function apiNotFound(): Response {
  return Response.json(
    { ok: false, error: "API route not found." },
    {
      status: 404,
      headers: {
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    },
  );
}

export const Route = createFileRoute("/api/$")({
  server: {
    handlers: {
      GET: apiNotFound,
      POST: apiNotFound,
      PUT: apiNotFound,
      PATCH: apiNotFound,
      DELETE: apiNotFound,
      HEAD: () =>
        new Response(null, {
          status: 404,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          },
        }),
      OPTIONS: apiNotFound,
    },
  },
});
