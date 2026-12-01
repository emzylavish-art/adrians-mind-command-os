import type { DashboardConnection } from "./owner-connections";
import type { RuntimeComponent } from "./operational-health";

export type SystemNode = {
  id: string;
  name: string;
  kind: "hub" | "runtime" | "connection" | "source";
  status: string;
  detail: string;
  color: string;
  lastVerifiedAt: string | null;
  href?: string;
};
export type SystemTopology = {
  nodes: SystemNode[];
  links: { source: string; target: string; kind: "evidence" | "configuration" }[];
};
const runtimeColors = { observed: "#34d399", needs_attention: "#f59e0b", unavailable: "#fb7185", unverified: "#94a3b8" };
const runtimeLabels = { observed: "Observed evidence", needs_attention: "Needs attention", unavailable: "Unavailable", unverified: "Unverified" };

/** Model account records, not imagined provider traffic. Configured grants are never runtime proof. */
export function buildSystemTopology(
  components: readonly RuntimeComponent[],
  connections: readonly DashboardConnection[],
  unavailableSources: readonly string[] = [],
): SystemTopology {
  const hub: SystemNode = { id: "system", name: "Adrian's Mind OS", kind: "hub", status: "Workspace", detail: "Links represent saved configuration or observed evidence, not network traffic.", color: "#a78bfa", lastVerifiedAt: null };
  const nodes: SystemNode[] = [hub];
  const links: SystemTopology["links"] = [];
  const seen = new Set([hub.id]);
  const append = (node: SystemNode, kind: "evidence" | "configuration") => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    nodes.push(node);
    links.push({ source: hub.id, target: node.id, kind });
  };
  for (const row of components) append({
    id: "runtime:" + row.id, name: row.label, kind: "runtime", status: runtimeLabels[row.state],
    detail: row.detail + " Basis: " + row.basis.replaceAll("_", " ") + ".",
    color: runtimeColors[row.state], lastVerifiedAt: row.lastVerifiedAt,
  }, "evidence");
  for (const row of connections) {
    const attention = /attention|error|failed|expired|disabled|missing|unavailable/i.test(row.status);
    append({
      id: "connection:" + row.id, name: row.name, kind: "connection", status: row.status,
      detail: [row.detail, "Saved connection record; current provider availability is not verified."].filter(Boolean).join(" · "),
      color: attention ? "#f59e0b" : "#60a5fa", lastVerifiedAt: null,
      href: row.id.startsWith("provider/") ? "/?section=connected#owner-api-connect" : "/?section=" + row.section + "#connection-" + encodeURIComponent(row.id.startsWith("notion/") ? "notion" : row.id),
    }, "configuration");
  }
  for (const source of unavailableSources) append({
    id: "source:" + source, name: source, kind: "source", status: "Source unavailable",
    detail: "The dashboard could not read this source. No availability conclusion can be drawn.",
    color: "#fb7185", lastVerifiedAt: null,
  }, "evidence");
  return { nodes, links };
}
