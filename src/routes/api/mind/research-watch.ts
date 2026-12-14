import { createFileRoute } from "@tanstack/react-router";
import { handleGithubRepositoryWatch } from "@/lib/mind/github-repository-watch.http.server";
export const Route = createFileRoute("/api/mind/research-watch")({ server: { handlers: {
  POST: ({ request }) => handleGithubRepositoryWatch(request),
} } });
