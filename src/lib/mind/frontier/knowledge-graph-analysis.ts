import { redactSecrets } from "../frontier-2031.ts";
import type { Workspace } from "../types.ts";
import type {
  ConceptBridge,
  FrontierGraphEdge,
  FrontierGraphNode,
  GraphOrphan,
  WorkspaceKnowledgeGraph,
} from "./knowledge-graph.ts";

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "your", "have",
  "will", "been", "were", "what", "when", "where", "which", "about", "after",
  "before", "their", "there", "these", "those", "using", "used", "make", "made",
  "more", "most", "other", "some", "such", "only", "over", "also", "just", "like",
  "need", "work", "task", "chat", "note", "file", "page", "item", "data", "list",
  "plan", "test", "code", "user", "system", "local", "project", "agent", "memory",
]);

export function safeGraphLabel(value: string, fallback: string): string {
  const cleaned = redactSecrets(value).replace(/\s+/g, " ").trim();
  return (cleaned || fallback).slice(0, 96);
}

export function extractConcepts(text: string, limit = 20): string[] {
  const tokens = redactSecrets(text).toLowerCase().match(/[a-z][a-z0-9_-]{3,28}/g) ?? [];
  const counts = new Map<string, number>();
  for (const token of tokens) {
    if (STOP_WORDS.has(token)) continue;
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([token]) => token);
}

export function discoverConceptBridges(
  ws: Workspace,
  nodesById: ReadonlyMap<string, FrontierGraphNode>,
  maxBridges: number,
): ConceptBridge[] {
  const projectConcepts = new Map<string, Map<string, string[]>>();
  const push = (projectId: string, nodeId: string, text: string) => {
    const byConcept = projectConcepts.get(projectId) ?? new Map<string, string[]>();
    for (const concept of extractConcepts(text, 12)) {
      const ids = byConcept.get(concept) ?? [];
      if (!ids.includes(nodeId)) ids.push(nodeId);
      byConcept.set(concept, ids);
    }
    projectConcepts.set(projectId, byConcept);
  };
  for (const p of ws.projects) {
    const id = `project:${p.id}`;
    if (nodesById.has(id)) push(p.id, id, `${p.name} ${p.description} ${p.instructions ?? ""}`);
  }
  for (const f of ws.files) {
    const id = `file:${f.id}`;
    if (f.projectId && nodesById.has(id)) push(f.projectId, id, `${f.name} ${f.text.slice(0, 800)}`);
  }
  for (const m of ws.memories) {
    const id = `memory:${m.id}`;
    if (m.projectId && nodesById.has(id)) push(m.projectId, id, m.text);
  }

  const projectIds = [...projectConcepts.keys()].sort();
  const bridges: ConceptBridge[] = [];
  for (let i = 0; i < projectIds.length; i++) {
    for (let j = i + 1; j < projectIds.length; j++) {
      const a = projectIds[i]!;
      const b = projectIds[j]!;
      const mapA = projectConcepts.get(a)!;
      const mapB = projectConcepts.get(b)!;
      const shared: string[] = [];
      const sources = new Set<string>();
      for (const [concept, idsA] of mapA) {
        const idsB = mapB.get(concept);
        if (!idsB) continue;
        shared.push(concept);
        if (idsA[0]) sources.add(idsA[0]);
        if (idsB[0]) sources.add(idsB[0]);
      }
      if (shared.length < 2) continue;
      const unionSize = mapA.size + mapB.size - shared.length;
      const score = unionSize > 0 ? Math.min(100, Math.round((shared.length / unionSize) * 200)) : 0;
      bridges.push({
        id: `bridge:${a}<>${b}`,
        projectA: a,
        projectB: b,
        sharedConcepts: shared.sort().slice(0, 8),
        score,
        sourceNodeIds: [...sources].slice(0, 6),
      });
    }
  }
  bridges.sort((a, b) => b.score - a.score || b.sharedConcepts.length - a.sharedConcepts.length || a.id.localeCompare(b.id));
  return bridges.slice(0, maxBridges);
}

export function finalizeGraphMetrics(
  nodesById: Map<string, FrontierGraphNode>,
  edgesById: Map<string, FrontierGraphEdge>,
  orphans: GraphOrphan[],
): { nodes: FrontierGraphNode[]; edges: FrontierGraphEdge[]; componentCount: number } {
  const adjacency = new Map<string, Set<string>>();
  for (const edge of edgesById.values()) {
    const f = nodesById.get(edge.from);
    const t = nodesById.get(edge.to);
    if (f) f.degree++;
    if (t) t.degree++;
    (adjacency.get(edge.from) ?? adjacency.set(edge.from, new Set()).get(edge.from)!).add(edge.to);
    (adjacency.get(edge.to) ?? adjacency.set(edge.to, new Set()).get(edge.to)!).add(edge.from);
  }
  for (const node of nodesById.values()) {
    if (node.degree === 0 && (node.kind === "file" || node.kind === "memory" || node.kind === "agent")) {
      orphans.push({
        nodeId: node.id,
        kind: node.kind,
        label: node.label,
        reason: `Unlinked ${node.kind} with no edges to projects, chats, or runs.`,
        severity: "info",
      });
    }
  }
  const visited = new Set<string>();
  let componentCount = 0;
  for (const id of nodesById.keys()) {
    if (visited.has(id)) continue;
    componentCount++;
    const stack = [id];
    visited.add(id);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const next of adjacency.get(cur) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          stack.push(next);
        }
      }
    }
  }
  const nodes = [...nodesById.values()].sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id));
  const edges = [...edgesById.values()].sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
  return { nodes, edges, componentCount };
}

export function traceNeighborhood(
  graph: WorkspaceKnowledgeGraph,
  startNodeId: string,
  maxDepth = 2,
  maxNodes = 40,
): { nodes: FrontierGraphNode[]; edges: FrontierGraphEdge[] } {
  const depthLimit = Number.isFinite(maxDepth) ? Math.max(0, Math.min(5, Math.floor(maxDepth))) : 2;
  const nodeLimit = Number.isFinite(maxNodes) ? Math.max(1, Math.min(120, Math.floor(maxNodes))) : 40;
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  if (!byId.has(startNodeId)) return { nodes: [], edges: [] };

  const seen = new Set<string>([startNodeId]);
  const queue: Array<{ id: string; depth: number }> = [{ id: startNodeId, depth: 0 }];
  while (queue.length > 0 && seen.size < nodeLimit) {
    const { id, depth } = queue.shift()!;
    if (depth >= depthLimit) continue;
    for (const edge of graph.edges) {
      const next = edge.from === id ? edge.to : edge.to === id ? edge.from : null;
      if (!next || seen.has(next)) continue;
      seen.add(next);
      queue.push({ id: next, depth: depth + 1 });
      if (seen.size >= nodeLimit) break;
    }
  }
  return {
    nodes: [...seen].map((id) => byId.get(id)!).filter(Boolean),
    edges: graph.edges.filter((edge) => seen.has(edge.from) && seen.has(edge.to)),
  };
}

export function findShortestPath(
  graph: WorkspaceKnowledgeGraph,
  fromNodeId: string,
  toNodeId: string,
  allowedEdgeKinds?: ReadonlySet<FrontierGraphEdge["kind"]>,
): { found: boolean; nodeIds: string[]; edges: FrontierGraphEdge[] } {
  if (fromNodeId === toNodeId && graph.nodes.some((n) => n.id === fromNodeId)) {
    return { found: true, nodeIds: [fromNodeId], edges: [] };
  }
  const adj = new Map<string, Array<{ next: string; edge: FrontierGraphEdge }>>();
  for (const edge of graph.edges) {
    if (allowedEdgeKinds && !allowedEdgeKinds.has(edge.kind)) continue;
    (adj.get(edge.from) ?? adj.set(edge.from, []).get(edge.from)!).push({ next: edge.to, edge });
    (adj.get(edge.to) ?? adj.set(edge.to, []).get(edge.to)!).push({ next: edge.from, edge });
  }
  const visited = new Set<string>([fromNodeId]);
  const parent = new Map<string, { prev: string; edge: FrontierGraphEdge }>();
  const queue: string[] = [fromNodeId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const { next, edge } of adj.get(cur) ?? []) {
      if (visited.has(next)) continue;
      visited.add(next);
      parent.set(next, { prev: cur, edge });
      if (next === toNodeId) {
        const nodeIds = [toNodeId];
        const edges: FrontierGraphEdge[] = [];
        let cursor = toNodeId;
        while (parent.has(cursor)) {
          const step = parent.get(cursor)!;
          edges.unshift(step.edge);
          nodeIds.unshift(step.prev);
          cursor = step.prev;
        }
        return { found: true, nodeIds, edges };
      }
      queue.push(next);
    }
  }
  return { found: false, nodeIds: [], edges: [] };
}
