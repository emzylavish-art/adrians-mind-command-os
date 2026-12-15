import type { Workspace } from "../types.ts";
import { buildActivityTimeline, type ActivityTimelineResult } from "./activity-timeline.ts";
import { exportEncryptedBrainBackup, verifyAndDecryptBrainBackup, type EncryptedBrainBackup } from "./brain-export.ts";
import {
  attributeCausalFailure,
  buildCausalBenchmarkTraces,
  canSafelyReplayStep,
  runCausalReplayExperiment,
  wilsonCi95,
  type CausalAttributionReport,
  type CausalReplayExperiment,
  type CausalStep,
  type CausalTraceSpec,
  type InterventionKind,
} from "./causal-replay.ts";
import {
  computeCalibrationSummary,
  fitSplitConformal,
  predictConformalInterval,
  rankModelsWithFdrAbstention,
  runAciStream,
  runConformalDriftExperiment,
  type AciStep,
  type CalibrationObservation,
  type CalibrationSummary,
  type ConformalDriftExperiment,
  type PairwiseComparison,
} from "./conformal-calibrator.ts";
import { detectWorkspaceContradictions, type ContradictionAlert } from "./contradiction-detector.ts";
import { evaluateDecisionCouncil, type CouncilDecision, type CouncilProposal } from "./decision-council.ts";
import { buildDecisionMemoryDraft } from "./decision-memory.ts";
import { simulateWorkspaceTwin, type DigitalTwinResult, type TwinIntervention } from "./digital-twin.ts";
import {
  evaluateEpistemicGate,
  normalizeDistribution,
  runEpistemicGateExperiment,
  shannonEntropyBits,
  shouldReplanIaif,
  type EpistemicAction,
  type EpistemicGateExperiment,
  type EpistemicGateResult,
  type LatentSlot,
} from "./epistemic-gate.ts";
import { runGoldenEvalSuite, type EvalCase, type EvalOutput, type EvalSuiteReport } from "./eval-harness.ts";
import { forecastProjectMilestones, type ProjectVelocityForecast } from "./goal-forecast.ts";
import { findNearDuplicateMemories, rankHybridDocuments, type HybridDocument, type HybridResult } from "./hybrid-retrieval.ts";
import {
  classifyTrustState,
  computeBetaLowerApprox,
  createBetaTrustRecord,
  fuseDcaSignals,
  runImmuneDcaExperiment,
  updateBetaTrust,
  type BetaTrustRecord,
  type ImmuneDcaExperiment,
  type ImmuneQuarantineState,
  type ImmuneSignalPacket,
} from "./immune-dca.ts";
import {
  classifyToolSecurityProfile,
  diagnoseRunWithCausalReplay,
  getOwnerConnectorTrust,
  getOwnerLiveShield,
  guardMemoryCompaction,
  guardSkillPromotion,
  LiveConnectorTrustRegistry,
  LiveSessionShield,
  routeTierWithEpistemicSpine,
  type ConnectorReceiptInput,
  type EpistemicRouteResult,
  type ShieldAuditEntry,
  type ShieldMode,
} from "./live-runtime.ts";
import { buildWorkspaceKnowledgeGraph, findShortestPath, traceNeighborhood, type WorkspaceKnowledgeGraph } from "./knowledge-graph.ts";
import {
  checkCompactionIntegrity,
  createDistilledNode,
  detectHighEntropyTokens,
  estimateMdlBits,
  estimateTokens,
  evaluateReproducerGate,
  runMdlCompactionExperiment,
  type DistilledMemoryNode,
  type MdlCompactionExperiment,
  type MemoryEpisode,
  type ReproducerCase,
  type ReproducerGateResult,
} from "./mdl-distiller.ts";
import { discoverPredictiveOpportunities, type PredictiveReport } from "./predictive-intelligence.ts";
import {
  computeEvaluatorLockHash,
  createQdArchive,
  evaluateAndInsertCandidate,
  runQdArchiveExperiment,
  type ArchiveCell,
  type PolicyGenome,
  type QdArchive,
  type QdArchiveExperiment,
} from "./qd-archive.ts";
import {
  buildWorkspaceScienceTelemetry,
  EXPLICIT_RESEARCH_REJECTIONS,
  runScientificSpineSuite,
  type ExplicitRejection,
  type ScientificSpineReport,
  type WorkspaceScienceTelemetry,
} from "./science-spine.ts";
import {
  applySignalFeedback,
  emptySignalFeedback,
  loadSignalFeedback,
  recordSignalFeedback,
  saveSignalFeedback,
  type SignalFeedbackAction,
  type SignalFeedbackStore,
} from "./signal-feedback.ts";
import {
  buildShieldBenchmarkTraces,
  createDefaultAdrianShield,
  createTemporalStateStore,
  decideToolCall,
  evaluateContract,
  recordVerifiedResult,
  replayTraceInShadow,
  runTemporalShieldShadowExperiment,
  type ContractEvaluation,
  type LtlVerdict,
  type ShieldDecision,
  type ShieldTrace,
  type TemporalContract,
  type TemporalShadowExperiment,
  type TemporalStateStore,
  type TemporalTemplateKind,
  type ToolEvent,
} from "./temporal-shield.ts";
import { buildFrontierVoiceBrief, type VoiceBrief } from "./voice-brief.ts";
import { generateWorkflowBlueprint, type WorkflowBlueprint } from "./workflow-blueprint.ts";

export {
  applySignalFeedback,
  attributeCausalFailure,
  buildActivityTimeline,
  buildCausalBenchmarkTraces,
  buildDecisionMemoryDraft,
  buildFrontierVoiceBrief,
  buildShieldBenchmarkTraces,
  buildWorkspaceKnowledgeGraph,
  buildWorkspaceScienceTelemetry,
  canSafelyReplayStep,
  checkCompactionIntegrity,
  classifyToolSecurityProfile,
  classifyTrustState,
  computeBetaLowerApprox,
  computeCalibrationSummary,
  computeEvaluatorLockHash,
  createBetaTrustRecord,
  createDefaultAdrianShield,
  createDistilledNode,
  createQdArchive,
  createTemporalStateStore,
  decideToolCall,
  detectHighEntropyTokens,
  detectWorkspaceContradictions,
  diagnoseRunWithCausalReplay,
  discoverPredictiveOpportunities,
  emptySignalFeedback,
  estimateMdlBits,
  estimateTokens,
  evaluateAndInsertCandidate,
  evaluateContract,
  evaluateDecisionCouncil,
  evaluateEpistemicGate,
  evaluateReproducerGate,
  EXPLICIT_RESEARCH_REJECTIONS,
  exportEncryptedBrainBackup,
  findNearDuplicateMemories,
  findShortestPath,
  fitSplitConformal,
  forecastProjectMilestones,
  fuseDcaSignals,
  generateWorkflowBlueprint,
  getOwnerConnectorTrust,
  getOwnerLiveShield,
  guardMemoryCompaction,
  guardSkillPromotion,
  LiveConnectorTrustRegistry,
  LiveSessionShield,
  loadSignalFeedback,
  normalizeDistribution,
  predictConformalInterval,
  rankHybridDocuments,
  rankModelsWithFdrAbstention,
  recordSignalFeedback,
  recordVerifiedResult,
  replayTraceInShadow,
  routeTierWithEpistemicSpine,
  runAciStream,
  runCausalReplayExperiment,
  runConformalDriftExperiment,
  runEpistemicGateExperiment,
  runGoldenEvalSuite,
  runImmuneDcaExperiment,
  runMdlCompactionExperiment,
  runQdArchiveExperiment,
  runScientificSpineSuite,
  runTemporalShieldShadowExperiment,
  saveSignalFeedback,
  shannonEntropyBits,
  shouldReplanIaif,
  simulateWorkspaceTwin,
  traceNeighborhood,
  updateBetaTrust,
  verifyAndDecryptBrainBackup,
  wilsonCi95,
};
export type {
  AciStep,
  ActivityTimelineResult,
  ArchiveCell,
  BetaTrustRecord,
  CalibrationObservation,
  CalibrationSummary,
  CausalAttributionReport,
  CausalReplayExperiment,
  CausalStep,
  CausalTraceSpec,
  ConformalDriftExperiment,
  ConnectorReceiptInput,
  ContractEvaluation,
  ContradictionAlert,
  CouncilDecision,
  CouncilProposal,
  DigitalTwinResult,
  DistilledMemoryNode,
  EpistemicRouteResult,
  ShieldAuditEntry,
  ShieldMode,
  EncryptedBrainBackup,
  EpistemicAction,
  EpistemicGateExperiment,
  EpistemicGateResult,
  EvalCase,
  EvalOutput,
  EvalSuiteReport,
  ExplicitRejection,
  HybridDocument,
  HybridResult,
  ImmuneDcaExperiment,
  ImmuneQuarantineState,
  ImmuneSignalPacket,
  InterventionKind,
  LatentSlot,
  LtlVerdict,
  MdlCompactionExperiment,
  MemoryEpisode,
  PairwiseComparison,
  PolicyGenome,
  PredictiveReport,
  ProjectVelocityForecast,
  QdArchive,
  QdArchiveExperiment,
  ReproducerCase,
  ReproducerGateResult,
  ScientificSpineReport,
  ShieldDecision,
  ShieldTrace,
  SignalFeedbackAction,
  SignalFeedbackStore,
  TemporalContract,
  TemporalShadowExperiment,
  TemporalStateStore,
  TemporalTemplateKind,
  ToolEvent,
  TwinIntervention,
  VoiceBrief,
  WorkflowBlueprint,
  WorkspaceKnowledgeGraph,
  WorkspaceScienceTelemetry,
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
