import type { Workspace } from "../types.ts";
import { buildActivityTimeline, type ActivityTimelineResult } from "./activity-timeline.ts";
import { exportEncryptedBrainBackup, verifyAndDecryptBrainBackup, type EncryptedBrainBackup } from "./brain-export.ts";
import { detectWorkspaceContradictions, type ContradictionAlert } from "./contradiction-detector.ts";
import { evaluateDecisionCouncil, type CouncilDecision, type CouncilProposal } from "./decision-council.ts";
import { buildDecisionMemoryDraft } from "./decision-memory.ts";
import { simulateWorkspaceTwin, type DigitalTwinResult, type TwinIntervention } from "./digital-twin.ts";
import { runGoldenEvalSuite, type EvalCase, type EvalOutput, type EvalSuiteReport } from "./eval-harness.ts";
import { forecastProjectMilestones, type ProjectVelocityForecast } from "./goal-forecast.ts";
import { findNearDuplicateMemories, rankHybridDocuments, type HybridDocument, type HybridResult } from "./hybrid-retrieval.ts";
import { buildWorkspaceKnowledgeGraph, findShortestPath, traceNeighborhood, type WorkspaceKnowledgeGraph } from "./knowledge-graph.ts";
import { discoverPredictiveOpportunities, type PredictiveReport } from "./predictive-intelligence.ts";
import {
  applySignalFeedback,
  emptySignalFeedback,
  loadSignalFeedback,
  recordSignalFeedback,
  saveSignalFeedback,
  type SignalFeedbackAction,
  type SignalFeedbackStore,
} from "./signal-feedback.ts";
import { buildFrontierVoiceBrief, type VoiceBrief } from "./voice-brief.ts";
import { generateWorkflowBlueprint, type WorkflowBlueprint } from "./workflow-blueprint.ts";

export {
  applySignalFeedback,
  buildActivityTimeline,
  buildDecisionMemoryDraft,
  buildFrontierVoiceBrief,
  buildWorkspaceKnowledgeGraph,
  detectWorkspaceContradictions,
  discoverPredictiveOpportunities,
  emptySignalFeedback,
  evaluateDecisionCouncil,
  exportEncryptedBrainBackup,
  findNearDuplicateMemories,
  findShortestPath,
  forecastProjectMilestones,
  generateWorkflowBlueprint,
  loadSignalFeedback,
  rankHybridDocuments,
  recordSignalFeedback,
  runGoldenEvalSuite,
  saveSignalFeedback,
  simulateWorkspaceTwin,
  traceNeighborhood,
  verifyAndDecryptBrainBackup,
};
export type {
  ActivityTimelineResult,
  ContradictionAlert,
  CouncilDecision,
  CouncilProposal,
  DigitalTwinResult,
  EncryptedBrainBackup,
  EvalCase,
  EvalOutput,
  EvalSuiteReport,
  HybridDocument,
  HybridResult,
  PredictiveReport,
  ProjectVelocityForecast,
  SignalFeedbackAction,
  SignalFeedbackStore,
  TwinIntervention,
  VoiceBrief,
  WorkflowBlueprint,
  WorkspaceKnowledgeGraph,
};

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
