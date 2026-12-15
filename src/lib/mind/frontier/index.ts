import type { Workspace } from "../types.ts";
import { buildActivityTimeline, type ActivityTimelineResult } from "./activity-timeline.ts";
import { evaluateDecisionCouncil, type CouncilDecision, type CouncilProposal } from "./decision-council.ts";
import { buildDecisionMemoryDraft } from "./decision-memory.ts";
import { simulateWorkspaceTwin, type DigitalTwinResult, type TwinIntervention } from "./digital-twin.ts";
import { buildWorkspaceKnowledgeGraph, findShortestPath, traceNeighborhood, type WorkspaceKnowledgeGraph } from "./knowledge-graph.ts";
import { discoverPredictiveOpportunities, type PredictiveReport } from "./predictive-intelligence.ts";
import { buildFrontierVoiceBrief, type VoiceBrief } from "./voice-brief.ts";
import { generateWorkflowBlueprint, type WorkflowBlueprint } from "./workflow-blueprint.ts";

export {
  buildActivityTimeline,
  buildDecisionMemoryDraft,
  buildFrontierVoiceBrief,
  buildWorkspaceKnowledgeGraph,
  discoverPredictiveOpportunities,
  evaluateDecisionCouncil,
  findShortestPath,
  generateWorkflowBlueprint,
  simulateWorkspaceTwin,
  traceNeighborhood,
};
export type { ActivityTimelineResult, CouncilDecision, CouncilProposal, DigitalTwinResult, PredictiveReport, TwinIntervention, VoiceBrief, WorkflowBlueprint, WorkspaceKnowledgeGraph };

export type FrontierSnapshot = {
  engine: "deterministic-local-frontier-v1";
  generatedAt: string;
  mutatedLiveWorkspace: false;
  privacyScope: { includesTemporaryChats: false; includesArchivedEntities: false; secretRedaction: true };
  graph: WorkspaceKnowledgeGraph;
  twin: DigitalTwinResult;
  predictive: PredictiveReport;
  timeline: ActivityTimelineResult;
};

export function analyzeWorkspaceFrontier(
  ws: Workspace,
  options: { now?: string; horizonHours?: number; interventions?: readonly TwinIntervention[]; dailyTokenBudget?: number | null } = {},
): FrontierSnapshot {
  const now = options.now ?? new Date().toISOString();
  const graph = buildWorkspaceKnowledgeGraph(ws, { includeArchived: false, includeTemporaryChats: false });
  const twin = simulateWorkspaceTwin(ws, {
    now,
    horizonHours: options.horizonHours ?? 24,
    interventions: options.interventions ?? [],
    dailyTokenBudget: options.dailyTokenBudget ?? null,
  });
  const predictive = discoverPredictiveOpportunities(ws, graph, twin, { now });
  const timeline = buildActivityTimeline(ws, { includeTemporaryChats: false, limit: 60 });

  return {
    engine: "deterministic-local-frontier-v1",
    generatedAt: now,
    mutatedLiveWorkspace: false,
    privacyScope: { includesTemporaryChats: false, includesArchivedEntities: false, secretRedaction: true },
    graph,
    twin,
    predictive,
    timeline,
  };
}
