import { effectiveContextPolicy } from "../memory/context-policy.ts";
import type { Workspace } from "../types.ts";
import {
  discoverConceptBridges,
  extractConcepts,
  finalizeGraphMetrics,
  findShortestPath,
  safeGraphLabel,
  traceNeighborhood,
} from "./knowledge-graph-analysis.ts";

export { extractConcepts, findShortestPath, traceNeighborhood };

export type FrontierNodeKind =
  | "project" | "task" | "chat" | "agent" | "run" | "schedule" | "memory" | "file" | "recovery" | "audit";

export type FrontierEdgeKind =
  | "belongs_to" | "depends_on" | "executes" | "delegates_to" | "schedules" | "uses_memory"
  | "uses_file" | "derived_from" | "supersedes" | "forked_from" | "triggers_recovery" | "audits" | "concept_bridge";

export type FrontierGraphNode = {
  id: string;
  kind: FrontierNodeKind;
  entityId: string;
  label: string;
  projectId: string | null;
  status: string;
  updatedAt: string | null;
  degree: number;
};

export type FrontierGraphEdge = {
  id: string;
  from: string;
  to: string;
  kind: FrontierEdgeKind;
  weight: number;
  evidence: string;
};

export type GraphOrphan = {
  nodeId: string;
  kind: FrontierNodeKind;
  label: string;
  reason: string;
  severity: "info" | "warn";
};

export type ConceptBridge = {
  id: string;
  projectA: string;
  projectB: string;
  sharedConcepts: string[];
  score: number;
  sourceNodeIds: string[];
};

export type WorkspaceKnowledgeGraph = {
  nodes: FrontierGraphNode[];
  edges: FrontierGraphEdge[];
  orphans: GraphOrphan[];
  bridges: ConceptBridge[];
  stats: {
    nodeCount: number;
    edgeCount: number;
    componentCount: number;
    orphanCount: number;
    bridgeCount: number;
    excludedTemporaryChats: number;
    excludedArchivedEntities: number;
  };
};

export type BuildGraphOptions = {
  includeArchived?: boolean;
  includeTemporaryChats?: boolean;
  maxBridges?: number;
};

export function nodeKey(kind: FrontierNodeKind, entityId: string): string {
  return `${kind}:${entityId}`;
}

export function buildWorkspaceKnowledgeGraph(
  ws: Workspace,
  options: BuildGraphOptions = {},
): WorkspaceKnowledgeGraph {
  const includeArchived = options.includeArchived === true;
  const includeTemporaryChats = options.includeTemporaryChats === true;
  const maxBridges = Number.isFinite(options.maxBridges) ? Math.max(0, Math.min(50, Math.floor(options.maxBridges ?? 20))) : 20;

  const nodesById = new Map<string, FrontierGraphNode>();
  const edgesById = new Map<string, FrontierGraphEdge>();
  const orphans: GraphOrphan[] = [];
  let excludedTemporaryChats = 0;
  let excludedArchivedEntities = 0;

  const addNode = (node: Omit<FrontierGraphNode, "degree">) => {
    if (!nodesById.has(node.id)) nodesById.set(node.id, { ...node, degree: 0 });
  };
  const addEdge = (from: string, to: string, kind: FrontierEdgeKind, evidence: string, weight = 1) => {
    if (from === to || !nodesById.has(from) || !nodesById.has(to)) return;
    const id = `${from}|${kind}|${to}`;
    if (!edgesById.has(id)) edgesById.set(id, { id, from, to, kind, weight, evidence: safeGraphLabel(evidence, kind) });
  };

  for (const project of ws.projects) {
    if (!includeArchived && (project.archived || project.lifecycle === "archived")) { excludedArchivedEntities++; continue; }
    const pKey = nodeKey("project", project.id);
    addNode({ id: pKey, kind: "project", entityId: project.id, label: safeGraphLabel(project.name, project.id), projectId: project.id, status: project.lifecycle ?? "active", updatedAt: project.updatedAt ?? project.createdAt });
    for (const task of project.tasks ?? []) {
      const tKey = nodeKey("task", `${project.id}/${task.id}`);
      addNode({ id: tKey, kind: "task", entityId: task.id, label: safeGraphLabel(task.title, task.id), projectId: project.id, status: task.status, updatedAt: task.updatedAt });
      addEdge(tKey, pKey, "belongs_to", "project task");
    }
  }
  for (const project of ws.projects) {
    for (const task of project.tasks ?? []) {
      const tKey = nodeKey("task", `${project.id}/${task.id}`);
      for (const dep of task.dependsOn ?? []) addEdge(tKey, nodeKey("task", `${project.id}/${dep}`), "depends_on", "task dependency");
    }
  }

  for (const agent of ws.agents) {
    if (!includeArchived && agent.archived) { excludedArchivedEntities++; continue; }
    const aKey = nodeKey("agent", agent.id);
    addNode({ id: aKey, kind: "agent", entityId: agent.id, label: safeGraphLabel(agent.name, agent.id), projectId: agent.projectId, status: agent.archived ? "archived" : "active", updatedAt: agent.updatedAt });
    if (agent.projectId) addEdge(aKey, nodeKey("project", agent.projectId), "belongs_to", "agent scope");
  }

  for (const file of ws.files) {
    if (!includeArchived && file.archived) { excludedArchivedEntities++; continue; }
    const fKey = nodeKey("file", file.id);
    addNode({ id: fKey, kind: "file", entityId: file.id, label: safeGraphLabel(file.name, file.id), projectId: file.projectId, status: file.retrievalDisabled ? "retrieval-off" : file.partial ? "partial" : "indexed", updatedAt: file.updatedAt ?? file.createdAt });
    if (file.projectId) addEdge(fKey, nodeKey("project", file.projectId), "belongs_to", "project document");
  }

  for (const memory of ws.memories) {
    if (!includeArchived && memory.archived) { excludedArchivedEntities++; continue; }
    const mKey = nodeKey("memory", memory.id);
    addNode({ id: mKey, kind: "memory", entityId: memory.id, label: safeGraphLabel(memory.text, memory.id), projectId: memory.projectId, status: memory.authority ?? "unreviewed", updatedAt: memory.updatedAt });
    if (memory.projectId) addEdge(mKey, nodeKey("project", memory.projectId), "belongs_to", "memory scope");
    if (memory.sourceRef?.documentId) addEdge(mKey, nodeKey("file", memory.sourceRef.documentId), "derived_from", "memory source document");
  }
  for (const memory of ws.memories) {
    for (const oldId of memory.supersedesIds ?? []) addEdge(nodeKey("memory", memory.id), nodeKey("memory", oldId), "supersedes", "institutional revision");
  }

  for (const chat of ws.chats) {
    if (chat.temporary && !includeTemporaryChats) { excludedTemporaryChats++; continue; }
    if (!includeArchived && chat.archived) { excludedArchivedEntities++; continue; }
    const cKey = nodeKey("chat", chat.id);
    addNode({ id: cKey, kind: "chat", entityId: chat.id, label: safeGraphLabel(chat.title, chat.id), projectId: chat.projectId, status: chat.archived ? "archived" : chat.temporary ? "temporary" : "active", updatedAt: chat.updatedAt ?? chat.messages.at(-1)?.at ?? null });
    if (chat.projectId) addEdge(cKey, nodeKey("project", chat.projectId), "belongs_to", "chat project");
    if (chat.agentId) addEdge(nodeKey("agent", chat.agentId), cKey, "executes", "assigned bot");
    if (chat.forkedFrom) addEdge(cKey, nodeKey("chat", chat.forkedFrom.chatId), "forked_from", "fork origin");
    if (chat.branchFrom) addEdge(cKey, nodeKey("chat", chat.branchFrom.chatId), "forked_from", "branch origin");
    for (const docId of chat.knowledgeDocumentIds ?? []) addEdge(cKey, nodeKey("file", docId), "uses_file", "selected knowledge doc");
    for (const src of chat.documentSources ?? []) addEdge(cKey, nodeKey("file", src.fileId), "uses_file", "cited document source");
    if (effectiveContextPolicy(chat).history) {
      for (const msg of chat.messages) for (const memId of msg.memoryUsedIds ?? []) addEdge(cKey, nodeKey("memory", memId), "uses_memory", "retrieved memory");
    }
  }

  for (const schedule of ws.schedules) {
    const sKey = nodeKey("schedule", schedule.id);
    addNode({ id: sKey, kind: "schedule", entityId: schedule.id, label: safeGraphLabel(schedule.name, schedule.id), projectId: null, status: schedule.enabled ? "enabled" : "paused", updatedAt: schedule.lastAttemptAt ?? schedule.lastRunAt ?? schedule.nextRunAt });
    if (schedule.agentId) {
      const aKey = nodeKey("agent", schedule.agentId);
      if (nodesById.has(aKey)) addEdge(sKey, aKey, "schedules", "scheduled agent");
      else if (schedule.enabled) orphans.push({ nodeId: sKey, kind: "schedule", label: safeGraphLabel(schedule.name, schedule.id), reason: `Enabled schedule points to missing or archived agent ${schedule.agentId}.`, severity: "warn" });
    }
    if (schedule.chatId) addEdge(sKey, nodeKey("chat", schedule.chatId), "belongs_to", "delivery chat");
  }

  for (const run of ws.runs) {
    const rKey = nodeKey("run", run.id);
    addNode({ id: rKey, kind: "run", entityId: run.id, label: safeGraphLabel(run.goal, run.id), projectId: run.execution?.projectId ?? run.definition?.projectId ?? null, status: run.state, updatedAt: run.updatedAt });
    addEdge(nodeKey("agent", run.agentId), rKey, "executes", "agent run");
    if (run.parentId) addEdge(nodeKey("run", run.parentId), rKey, "delegates_to", "delegated sub-run");
    if (run.scheduleId) addEdge(nodeKey("schedule", run.scheduleId), rKey, "schedules", "scheduled run");
    if (run.chatId) addEdge(rKey, nodeKey("chat", run.chatId), "belongs_to", "run chat");
    if (run.execution?.projectId) addEdge(rKey, nodeKey("project", run.execution.projectId), "belongs_to", "run project");
  }

  for (const rec of (ws.recovery ?? []).slice(0, 120)) {
    const k = nodeKey("recovery", rec.id);
    addNode({ id: k, kind: "recovery", entityId: rec.id, label: safeGraphLabel(`${rec.action}: ${rec.message}`, rec.id), projectId: null, status: rec.state, updatedAt: rec.at });
    if (rec.chatId) addEdge(nodeKey("chat", rec.chatId), k, "triggers_recovery", rec.action);
  }
  for (const audit of ws.audit.slice(0, 60)) {
    const k = nodeKey("audit", audit.id);
    addNode({ id: k, kind: "audit", entityId: audit.id, label: safeGraphLabel(`${audit.action} (${audit.result})`, audit.id), projectId: null, status: audit.result, updatedAt: audit.at });
    for (const target of [audit.target, ...(audit.targetIds ?? [])]) {
      for (const prefix of ["chat", "project", "agent", "memory", "file", "schedule", "run"] as const) {
        const targetKey = nodeKey(prefix, target);
        if (nodesById.has(targetKey)) addEdge(k, targetKey, "audits", audit.action);
      }
    }
  }

  const bridges = discoverConceptBridges(ws, nodesById, maxBridges);
  for (const b of bridges) addEdge(nodeKey("project", b.projectA), nodeKey("project", b.projectB), "concept_bridge", b.sharedConcepts.slice(0, 4).join(", "), Math.max(1, b.sharedConcepts.length));

  const { nodes, edges, componentCount } = finalizeGraphMetrics(nodesById, edgesById, orphans);
  return {
    nodes,
    edges,
    orphans,
    bridges,
    stats: { nodeCount: nodes.length, edgeCount: edges.length, componentCount, orphanCount: orphans.length, bridgeCount: bridges.length, excludedTemporaryChats, excludedArchivedEntities },
  };
}
