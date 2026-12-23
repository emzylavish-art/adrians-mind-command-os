/** The saved list describes stored connection metadata, not a fresh handshake. */
export function savedMcpPresentation(
  list: { status: "loading" | "ready" | "unauthenticated" | "error"; message?: string },
  servers: readonly { state: string; error: string }[],
): { state: string; detail: string } {
  if (list.status === "loading") return { state: "Checking", detail: "Loading saved MCP servers…" };
  if (list.status === "unauthenticated") return { state: "Sign in required", detail: "Sign in to check saved MCP servers. Their status is not known here." };
  if (list.status === "error") return { state: "Status unavailable", detail: list.message || "The saved MCP server list could not be checked." };
  const ready = servers.filter((server) => server.state === "connected").length;
  if (ready) return { state: "Saved ready", detail: `${ready} saved MCP ${ready === 1 ? "server is" : "servers are"} marked ready with compatible tool definitions. Current reachability is not verified.` };
  return { state: "No ready server reported", detail: servers.find((server) => server.error)?.error || "The list reported no ready MCP server. Server status and list completeness are not verified." };
}
