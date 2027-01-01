import { operatorModelControls, useEveControl } from "./eve-control";
import { HelpResources } from "./help-resources";
import { captureWorkflow, learningEnabled, replyWorkflow, workflowKind, type WorkflowKind } from "@/lib/mind/workflow-skills";
import { failureEnvelopeFromAction, type FailureDetails } from "@/lib/mind/failure-envelope";
import { memorySendRevision, checkMemorySendRevision } from "@/lib/mind/memory-send-policy";
import { archiveReview, packMemoryOnly, unpackMemoryOnly, quarantineImportedMemory, unreviewedMemoryScopeIds } from "@/lib/mind/archive-review";
import { applyExecutionUsage } from "@/lib/mind/execution-usage";
import { readSavedSpeechPace, speakWithBrowser } from "@/lib/mind/voice/stage-routing";
import { currentMemoryContext } from "@/lib/mind/context-permission";
import { checkpointReply, completedHistory } from "@/lib/mind/partial-reply";
import { ResearchEvidence, ResearchLibrary } from "@/components/mind/research-evidence";
import { stageCodeHandoff } from "@/lib/mind/code-handoff";
import type { TurnErrorCode } from "@/lib/mind/turn-error";
import { DictationSettings } from "./dictation-settings";
import { VOICE_PREFS, readVoicePreferences, defaultVoicePreferences, formatDictation, recordDictation, type VoicePreferences } from "@/lib/mind/voice-preferences";
import { ChatBits } from "./chat-bits";
import { AppearanceSettings, DefaultLandingPageSettings, KeyboardSettings, ModeInstructionsSettings, SendKey, useInterfaceSettings } from "./interface-settings";
import { readInterface } from "@/lib/mind/interface-preferences";
import { ArchiveSettings, StorageSettings, SharedChatLinks } from "./storage-settings";
import { chord, submitOnKey, KEY_ACTIONS, type Action as ShortcutAction } from "@/lib/mind/interface-preferences";
import type { SettingsPane } from "@/lib/mind/app-location";
import { ChatPane, ChatEmptyHero, ComposerQueue, ComposerHoldToQueueButton, isQueueChordKey, queueRemovalMatches, StagedTextActions, NotionPreviewPanel } from "./chat-pane";
import type { ChatReadingPositions } from "./chat-pane";
import { BrowserDictationControl, VoiceModeButton, ComposerEffortControl, ProviderPicker } from "./chat-controls";
import { stamp, PRODUCT_LOGO, savedMcpPresentation, retryTargetMatches, chatTranscriptText, requestTranscriptDownload } from "./chat-presentation";
import { useExclusiveMenus } from "@/lib/mind/use-exclusive-menus";
import { useViewScrollPosition, useWorkspaceViewHistory } from "@/lib/mind/use-view-scroll-position";
import { ResourceState } from "./resource-state";
import { GeneratedArtifactWorkspace } from "@/components/mind/generated-artifact-workspace";
import { saveGeneratedArtifact } from "@/lib/mind/generated-artifacts";
import { accountImageStore } from "@/lib/mind/media/blob-store";
import { includeOpenFilePassage, retrieveProjectPassages, MAX_CHAT_MESSAGE_TEXT_CHARS, LONG_TEXT_PASTE_THRESHOLD, captureAndStageLongTextPaste, exportStagedLongText } from "@/lib/mind/knowledge";
import { effectiveContextPolicy } from "@/lib/mind/memory/context-policy";
import { conversationRecall, memoryPolicyRevision, validateMemoryDispatch } from "@/lib/mind/memory/dispatch-policy";
import { DataRetentionCenter } from "@/components/mind/data-retention-center";
import { loadMindCopy, readExecutionControl } from "@/lib/mind/server";
import { MediaRecoveryPanel } from "@/components/mind/media/media-recovery-panel";
import { beginRecoverableVideo, pollRecoverableVideo } from "@/lib/mind/media/video-recovery";
import { loadVideoSettings } from "@/lib/mind/media/video-settings";
import type { VideoJob } from "@/lib/mind/media/video-jobs";
import { resolveEditableImage, imageEditLineage, type EditableImage } from "@/lib/mind/media/image-reference";
import type { GrokImagineModel } from "@/lib/mind/media/imagine-shared";
import { loadImagePreparationQuality } from "@/lib/mind/media/image-metadata";
import { accountSkillCatalog, collectAccountSkillApplications } from "@/lib/mind/skill-activation";
import { retrieveAccountKnowledge, type KnowledgePassage } from "@/lib/mind/knowledge-index";
import { KnowledgeCollectionPanel } from "@/components/mind/knowledge-collection-panel";
import { ChatCheckpointEditor } from "@/components/mind/chat-checkpoint-editor";
import { AccessibilitySettings } from "@/components/mind/accessibility-settings";
import { ACCESSIBILITY_KEY, readAccessibility, type AccessibilityPreferences } from "@/lib/mind/accessibility-preferences";
import { MemoryPrivacyControl } from "@/components/mind/memory-privacy-control";
import { MemoryMaintenance } from "@/components/mind/memory-maintenance";
import { MemorySelectionDetails } from "@/components/mind/context-receipt";
import { updateMemoryMetadata } from "@/lib/mind/memory/maintenance";
import { selectMemoryContext } from "@/lib/mind/memory/relevant";
import { SpendingControls } from "@/components/mind/spending-controls";
import { ResourceSettings } from "@/components/mind/resource-settings";
import { dismissRecovery, failureKindForAction, recoveryKind, readRecoveries, resolveToolRecovery, serializeRecoveries, upsertRecovery, type RecoveryEntry, saveRecovery, closeRecovery } from "@/lib/mind/recovery-inbox";
import { SurfaceErrorBoundary } from "@/components/mind/surface-error-boundary";
import { SessionCenter } from "@/components/mind/session-center";
import { ProjectWorkspace } from "@/components/mind/project-workspace";
import { projectInstructionsForChat, removeProject } from "@/lib/mind/project-workspace";
import { loadVoiceStages } from "@/lib/mind/voice/provider-selection";
import { VoiceProviderSettings } from "@/components/mind/voice-provider-settings";
import { ModelResponseSettings } from "@/components/mind/model-response-settings";
import { canRetryAgentRequest, isNativeAgentRead, snapshotAgentRequest, summarizeAgentModelRounds, type AgentRequestSnapshot } from "@/lib/mind/agent-request";
import { loadModelControls, supportsTierReasoning } from "@/lib/mind/model-tiers";
import { LibraryDocumentPreview } from "@/components/mind/library-document-preview";
import { accountOriginalFileStore, prepareLibraryDocument, readAccountOriginal, saveLibraryDocument, updateLibraryDocument } from "@/lib/mind/library-documents";
import { createResearchRunGuard, loadResearchReports, makeResearchReport, researchAttachment, researchReferencesInText, saveResearchReport, type ResearchReport } from "@/lib/mind/research-reports";
import type { ResearchResult } from "@/lib/mind/research";
import { useAccountPhoto, WorkspaceProfile } from "./workspace-profile";
import { InboxNotificationSettings, NotificationInbox, useWorkspaceInbox } from "./notification-inbox";
import { BackgroundNotifications } from "./background-notifications";
import { ARCHIVE_CATEGORIES, selectArchiveCategories, type ArchiveCategory, deleteLocalFile, deleteProject, refreshBotChat, createSavedStyleHandlers } from "@/lib/mind/workspace";
import { WorkspaceDialog as Overlay } from "./workspace-dialog";
import type { NotionPage } from "@/lib/mind/notion";
import { AccountPreferencesProvider, useAccountPreferences } from "./account-preferences-context";
import { accountPreferenceKey } from "@/lib/mind/account-preferences";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, useSyncExternalStore, useDeferredValue } from "react";
import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import "./command-search.css";
import "./command-voice-mode.css";
import "./gpt-shell.css";
import "./visual-system.css";
import "./workspace-navigation.css";
import { BrowserActivity, ChatComposerExtras } from "./chat-composer-extras";
import { WorkspaceDivider } from "./workspace-divider";
import { WorkspaceControlCenter, WorkspacePersistenceControls, WorkspaceFinancialControls, ToolPermissionSettings, EmergencyStopPanel } from "./workspace-control-center";
import { applySocialConnectionOwner, SocialWorkspace, TradingWorkspace } from "./sidebar-desks";
import { WorkspaceShortcuts } from "./workspace-shortcuts";
import "./workspace-layout.css";
import { getBearerToken, signOut } from "@/lib/auth/client";
import { loadMcpWithHttpFallback } from "@/lib/mind/mcp-list-http";
import { getRecentChats } from "@/lib/mind/recent-chats";
import { ConversationSections } from "@/components/mind/conversation-sections";
import { CloudBrowserSettings } from "@/components/mind/cloud-browser-settings";
import { ActionOverlay, ActionsButton } from "@/components/mind/conversation-menu";
import { applyArchive, applyFavorite, applyProject, applyRename, conversationSharePath, quoteIntoNewChat, scheduleConversation, type ConversationAction } from "@/lib/mind/conversation-actions";
import { HIDDEN_SETTINGS_SECTIONS_KEY, hideSection, readHiddenSections, removeConversations, restoreSection } from "@/lib/mind/conversation-sections";
import { buildRunPath, embeddedWorkspaceSearch, settingsPaneFromSearch, resolveShare, sameShareLocation, shareMissLabel, shareWriteDropsMissing, shareWriteForView, socialLegacyReturn, workLocation, writeShareSearch } from "@/lib/mind/app-location";
import { routeForBotChat } from "@/lib/mind/bot-model";
import { UserButton } from "@/lib/auth/gates";
import {
  Activity, AudioLines,
  Bell,
  Bot, Brain,
  Database,
  FileText,
  Folder,
  Home,
  Image,
  LayoutDashboard,
  MessageSquare,
  Mic,
  Paperclip,
  Camera,
  ChevronDown,
  Plus,
  Search,
  Send, Share2,
  Settings,
  Sparkles,
  Square,
  Video,
  CalendarClock,
  CircleHelp,
  Menu,
  PanelLeft,
  Pin, Play,
  Terminal, TrendingUp,
  Volume2,
  Wrench,
  Zap,
} from "lucide-react";
import { approvalTokenFor, decide, type Autonomy } from "@/lib/mind/policy";
import { reaDoctor, reaInspect } from "@/lib/mind/rea";
import { CAPABILITIES } from "@/lib/mind/registry";
import { REQUIREMENTS, requirementCounts } from "@/lib/mind/requirements";
import { consumeMindTurn, prepareTurn, shouldStoreReply, STOPPED_REPLY, checkTurnReceipt } from "@/lib/mind/live-turn";
import { boundAbortSignal } from "@/lib/mind/turn-timeouts";
import { createVoiceClientSecret, mcpCommand, mcpList, mcpRemove, mcpRegistryList, mcpRegistryToggle, mcpSave, mindStatus, notionCommand, notionStatus, readOperatorGithub, recordAgentExecution, searchWeb, setExecutionHalt, speakText } from "@/lib/mind/server";
import { focusConnection } from "./focus-connection";
import { listNotionWorkspaces } from "@/lib/mind/notion-workspaces";
import { SafeKeysPanel } from "@/components/mind/safe-keys-panel";
import { AiProviderConnections } from "@/components/mind/ai-provider-connections";
import { ProviderCapabilityInventory } from "@/components/mind/provider-capability-inventory";
import type { PublicAiProvider } from "@/lib/mind/ai-provider-config.server";
import { VoiceWaveform } from "@/components/mind/voice-waveform";
import { VoiceLevelMeter } from "@/components/mind/voice-level-meter";
import { LiveVoiceBar } from "@/components/mind/live-voice-bar";
const VoiceCloningStudioPage = lazy(() => import("@/components/mind/voice-cloning-studio/voice-cloning-studio").then((module) => ({ default: module.VoiceCloningStudioPage })));
import { VoiceModeOverlay, type VoiceOverlayPhase } from "@/components/mind/voice-mode-overlay";
import { SpeakStage, TaskCaptureNotice } from "@/components/mind/speak-stage";
import { HUMAN_CODE_NOTE, HumanCodePanel, isIntelligenceThread } from "@/components/mind/human-code-panel";
import { SpeakPanel } from "@/components/mind/surfaces/speak-panel";
import { SharedFleet } from "@/components/mind/shared-fleet";

const DashboardApp = lazy(() => import("@/components/mind/agent-command-center").then((mod) => ({ default: mod.AgentCommandCenter })));
import { isLiveVoiceOccupied, LIVE_VOICE_BUSY_MESSAGE, showGlobalMicrophoneBanner } from "@/lib/mind/voice-live/occupancy";
import { formatVoiceClientError } from "@/lib/mind/voice/errors";
import { commitVoiceMode, type VoiceRoutingMode } from "@/lib/mind/voice/mode";
import {
  getServerVoiceMode,
  getVoiceMode,
  hydrateVoiceModeStore,
  setVoiceModeStore,
  subscribeVoiceMode,
} from "@/lib/mind/voice/mode-store";
import { sanitizeAudioFilename } from "@/lib/mind/voice/voice-input";
import { captureSpeakUtterance } from "@/lib/mind/voice/capture-utterance";
import { snapshotSpeakRetryParams, speakRetryLabel, type SpeakRetryParams } from "@/lib/mind/voice/speak-action";
import { createVoiceStagesReceipt, recordVoiceStage, recordVoicePlayback, storeVoiceReceipt, type VoiceStagesReceipt } from "@/lib/mind/voice/stage-receipts";
import { runMountedSpeak, runSpeakOutputStage, persistSpeakVoiceEvidence } from "@/lib/mind/voice/speak-click";
import { speakCanRetry } from "@/lib/mind/voice/speak-failures";
import { interruptMessageSpeak } from "@/lib/mind/voice/speak-control";
import { withSessionTimeout } from "@/lib/mind/voice/session-timeout";
import { sanitizeVoiceTranscript } from "@/lib/mind/voice/limits";
import { createListenGuard, resolveListenAction } from "@/lib/mind/voice/listen-guard";
import { formatMicCaptureError, VOICE_CONNECTION_DROPPED } from "@/lib/mind/voice/errors";
import {
  keyboardEventTargets,
  keyboardPathHasOpenDialog,
  isEditableKeyboardTarget,
  matchesVoiceToggleShortcut,
  voiceMicAriaLabel,
  VOICE_TOGGLE_SHORTCUT,
} from "@/lib/mind/voice/shortcut";
import {
  createHoldToTalkController,
  shouldToggleVoiceShortcut,
} from "@/lib/mind/voice/hold-to-talk";
import { clampLiveTranscript, shouldClearLiveTranscriptOnModeSwitch } from "@/lib/mind/voice/live-transcript";
import {
  DEFAULT_XAI_VOICE,
  resolveXaiVoiceId,
  type XaiBuiltinVoice,
  readStoredVoiceChoice,
  writeStoredVoiceChoice,
} from "@/lib/mind/voice/voices";
import { RealtimeVoiceSession } from "@/lib/mind/voice/realtime-session";
import { voiceSessionInstructions } from "@/lib/mind/voice-live/session-instructions";
import { readStoredCharacterId } from "@/lib/mind/characters";
import { noteSpokenText, readAvatarSession, setAvatarPresence } from "@/lib/mind/avatar/session";
import { applyWorkbenchCommand } from "@/lib/mind/workbench-command";
import { sharedAudioOutput } from "@/lib/mind/voice/audio-output";
import { appendDictationText, blobToBase64, createDictationRecorder, type DictationRecorder, type DictationSetupError } from "@/lib/mind/voice/dictation";
import {
  createDictationMachine,
  DICTATION_SILENCE_PEAK,
  reduceDictation,
  type DictationAction,
  type DictationMachineState,
} from "@/lib/mind/voice/dictation-machine";
import { dictationTranscriptForTestAudio } from "@/lib/mind/voice/test-audio";
import {
  createVoiceConnectState,
  failStage,
  normalizeVoiceConnectError,
} from "@/lib/mind/voice/connection-stages";

import {
  allowCancel,
  beginFlight,
  completeSpeak,
  createCancelBudget,
  createFlightGate,
  createSpeakQueue,
  createTranscriptDedupe,
  endFlight,
  nextMuteState,
  secretNeedsRemint,
  shouldAcceptTranscript,
  toggleMute,
} from "@/lib/mind/voice/spam-guard";
import { createCallHistory, type CallHistory } from "@/lib/mind/voice/voice-chat-turn";
import type { Chat, Msg, Workspace } from "@/lib/mind/types";
import { buildHandoffKey, chatBuildFiles, chatBuildImages, prepareChatBuildHandoff, workImageKey, type BuildSelection, type WorkImageRef, type WorkOriginalRef } from "@/lib/mind/kimi/build-handoff";
import { appendBuildResultToChat, type BuildStoredResult } from "@/lib/mind/kimi/build-result";
import { ChatBuildPicker } from "@/components/mind/chat-build-picker";
import { ServiceBoard } from "@/components/mind/service-board";
import { EveWorkbench } from "@/components/mind/eve-workbench";
import { FleetPanel } from "@/components/mind/fleet-panels";
const BuildWorkspace = lazy(() => import("@/components/mind/build-workspace").then((module) => ({ default: module.BuildWorkspace })));
import { ResearchPanel } from "@/components/mind/surfaces/research-panel";
import { AttachmentChips } from "@/components/mind/media/attachment-chips";
import { CameraCapture } from "@/components/mind/media/camera-capture";
import { CloudPicker, type CloudPickerAttach } from "@/components/mind/media/cloud-picker";
import { InlineImage } from "@/components/mind/media/inline-image";
import { explainRejectedImageFile } from "@/components/mind/media/accept-image-files";
import { imageDownloadName } from "@/lib/mind/media/chat-gallery";
import { fileToDownscaledDataUrl } from "@/components/mind/media/downscale";
import { historyTextForImages, parseImagineCommand, toImageAttachments, type ImageAttachment } from "@/lib/mind/media";
import { haltFleet, enqueueRun, runDueSchedules, tickFleet, togglePin } from "@/lib/mind/fleet";
import { queuePersistentChatTask } from "@/lib/mind/persistent-chat";
import { createBotFromSpeech, parseCreateBot } from "@/lib/mind/speak-bot";
import { interpretCommand, type CommandMode } from "@/lib/mind/intent";
import { notionSearchIssue, retainActivity } from "@/lib/mind/connection-attention";
import { createPaletteIndexBuilder, queryPaletteIndex, paletteHits } from "@/lib/mind/palette";
import { paletteKeyAction } from "@/lib/mind/palette-keys";
import { runLocalPlan } from "@/lib/mind/local-tools";
import { greeting } from "@/lib/mind/greeting";
import { relevantMemories } from "@/lib/mind/memory/relevant";
import { databaseMode } from "@/lib/mind/persistence";
import { runAgentTurn, type AgentTool, type ToolEvent } from "@/lib/mind/orchestrator";
import {
  agentActivityFromTimeline,
  applyToolEvent,
  attachAuditIds,
  connectedServicesRail,
  recentTasksFromAudit,
  systemStatusRail,
  timelineCounts,
  type ToolTimelineRow,
} from "@/lib/mind/tools-timeline";
import { describeFile } from "@/lib/mind/files-read";
import { extractPdfText, selectPdfChunks } from "@/lib/mind/pdf-text";
import { ModelTierChip } from "@/components/mind/model-tier-chip";
import { AnchoredCard, MenuCluster, MenuGroup, MenuMotion, MenuShelf, ComposerMore, finishMenu, menuChip } from "@/components/mind/menu-material";
import { MODEL_TIERS, type ConcreteModelTier, type ModelTier, type modelTierCatalog } from "@/lib/mind/model-tiers";
import { catalogForProvider, environmentModelReadiness, type EnvironmentModelCatalog } from "@/lib/mind/environment-model-catalog";
import {
  applySpeakModelSelection,
  buildSpeakModelRouting,
  createVoiceStageTransitions,
  createBargeInTransition,
  createBargeInState,
} from "@/lib/mind/speak-model-routing";
import { chosenProvider, failover, providerChoicesWithKeys } from "@/lib/mind/providers";
import { discoveredCapabilities, mcpToolCallText, parseCustomProviderChoice } from "@/lib/mind/provider-catalog";
import { emitFailure, mountFailure, surfaceForReport } from "@/lib/mind/failure-mount";
import { useMcpFailureMount, type McpReportedOutcome } from "./use-mcp-failure-mount";
import { routeFailureAction, type RouteFailureAction } from "@/lib/mind/route-failure";
import {
  chatTurnBody, loadModeInstructions,
  isLogicRouteId,
  readSelection,
  respondedRouteLabel,
  writeSelection,
  type LogicRouteId,
  type LogicRoutePublic,
} from "@/lib/mind/logic-routes";
import { runSkill, runRequestedSkill, skillReadiness, type SkillReceipt } from "@/lib/mind/skills";
import LocalSkillsTools from "@/components/mind/local-skills-tools";
import { SkillForgePanel } from "@/components/mind/skill-forge-panel";
import { HandyDictation } from "@/components/mind/handy-dictation";
import { detectWithHandy } from "@/lib/mind/handy-dictation";
import { ModuleSuggestions } from "@/components/mind/module-suggestions";
import { type ModuleSuggestion } from "@/lib/intent/module-suggestions";

import { exportChat, prepareRegenerate, prepareRetry, renameChat, createEditedBranch, withReplyVersion, selectReplyVersion } from "@/lib/mind/transcript";
import { useComposerDraft } from "@/lib/mind/use-composer-draft";
import { useMindWorkspace } from "@/lib/mind/use-mind-workspace";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { COMPOSER_MODES, effortForModelTier, effortModelTier, loadComposerEffort, resolveSendPath, saveComposerEffort, type ComposerModeId } from "@/lib/mind/composer-modes";
import { ADRIAN_MIND_IDENTITY, CONSULT_MODEL_KEY, builtinModules, customModules, loadConsultModel, planModelConsult, resolveActiveModelDisplay, saveConsultModel, type ConsultModule } from "@/lib/mind/model-consult";
import { planRouting, readRatings, readRoutingMode, readRoutingPanel, ROUTING_MODE_LABEL, saveRating, writeRoutingMode, writeRoutingPanel, type ResponseRating, type RoutingMode } from "@/lib/mind/routing-modes";
import { canSend } from "@/lib/mind/send-gate";
import { CUE_LIMIT, cueMessage, dropCued, EMPTY_CUE, hasCueAttachments, moveCued, readCue, receiveTransferredCue, type CuedFile, type CuedMessage } from "@/lib/mind/message-cue";
import { saveFailureMessage } from "@/lib/mind/save-error";
import { resetVoice } from "@/lib/mind/settings-reset";
import { FirstSteps, HeaderContextControls } from "@/components/mind/first-steps";
import { applyMotionChoice, MOTION_KEY, readMotionChoice, type MotionChoice } from "@/lib/mind/apple-motion";
import { FIRST_STEPS_KEY, readFirstSteps, reopenFirstSteps, type FirstStepId, type FirstStepsState } from "@/lib/mind/first-steps";
import {
  DEFAULT_VOICE_SETTINGS,
  autoReadOutput,
  loadVoiceSettings,
  saveVoiceSettings,
  type VoiceActivation,
  type VoicePersonality,
  type VoiceSettings,
  type VoiceSpeed,
} from "@/lib/mind/voice/settings";
import {
  classifyHonestFailure,
  honestFailureAuditAction,
  HONEST_FAILURE_MESSAGES,
  imageGenerationFailure,
  imageRetryPlan,
  mcpToolFailure,
  normalizeClientFailureMessage,
  type HonestFailureKind,
} from "@/lib/mind/failure-states";
import { eveAccessNotes } from "@/lib/mind/eve-access";
import { createTaskRecorder, recordingEndsWithDocument, releaseTaskCapture, taskCaptureRecovery } from "@/lib/mind/task-recording";
import { spokenPcCommand } from "@/lib/mind/computer-control";
import {
  commandSendPlan,
  historyForDeliver,
  onceRetry,
  resolveChatMessages,
  shouldBlockForEmergencyStop,
  snapshotImages,
} from "@/lib/mind/retry-fidelity";
import { McpListStatusRows, loadMcpList, onceListRetry, type McpListState } from "@/lib/mind/mcp-list-state";
import { previewPathPrefix } from "@/lib/preview-path-prefix";
import {
  PROJECT_NAME_MAX,
  addLocalFile,
  addMemory,
  emptyWorkspace,
  deleteMemory,
  workspaceForChat,
  addProject,
  archiveMessagePreview,
  clearedBrowserCopy,
  createChat,
  openBotChat,
  memoriesForChat, changeChatMemory,
  mergeWorkspace,
  replaceFromArchive,
  packWorkspace,
  pushAudit,
  pushUsage,
  sha256,
  reviseMemory,
  unpackWorkspace,
  updateChatPersonality,
  updateChatCustomPersonality,
} from "@/lib/mind/workspace";
import { CONVERSATIONAL_PERSONALITIES, resolvePersonalityId, type PersonalityId } from "@/lib/mind/personalities";
import { applyPersonaHandoff, clearPersonaSelection, readHandoff } from "@/lib/mind/personas/selection";

type View =
  | "command"
  | "controls"
  | "intelligence"
  | "chat"
  | "projects"
  | "memory"
  | "agents"
  | "runs"
  | "research"
  | "social"
  | "trading"
  | "files"
  | "connected"
  | "tools"
  | "build"
  | "code"
  | "scheduled"
  | "integrations"
  | "activity"
  | "help"
  | "skills"
  | "voice"
  | "settings"
  | "dashboard";

type Pending = {
  id: string;
  kind: string;
  label: string;
  detail: string;
  confirm: string;
  run: () => void;
  cancel?: () => void;
  review?: Record<string, unknown>;
};

const EMPTY_DRAFT_IMAGES: ImageAttachment[] = [];

type Staged = CuedFile;

function pinRailScroll(node: HTMLElement | null) {
  node?.style.setProperty("overflow-x", "hidden", "important");
  node?.style.setProperty("overflow-y", "auto", "important");
  node?.style.setProperty("min-height", "0", "important");
  node?.style.setProperty("flex", "1 1 auto", "important");
}
function pinRailFrame(node: HTMLElement | null) {
  if (!node) return;
  node.style.setProperty("flex-direction", "column", "important");
  node.style.setProperty("min-height", "0", "important");
  node.style.setProperty("overflow", "hidden", "important");
}
function pinMainColumn(node: HTMLElement | null) {
  if (!node) return;
  node.style.setProperty("display", "flex", "important");
  node.style.setProperty("flex-direction", "column", "important");
  node.style.setProperty("min-height", "0", "important");
  node.style.setProperty("overflow", "hidden", "important");
}
function pinPageScroller(node: HTMLDivElement | null, reserveComposer = true) {
  if (!node) return;
  node.style.setProperty("position", "relative", "important");
  node.style.setProperty("flex", "1 1 auto", "important");
  node.style.setProperty("min-height", "0", "important");
  node.style.setProperty("overflow-y", "auto", "important");
  const bar = document.querySelector("[data-testid='handy-dictation']");
  const gap = bar instanceof HTMLElement ? Math.ceil(bar.getBoundingClientRect().height) + 16 : 72;
  node.style.setProperty("padding-bottom", reserveComposer ? `var(--page-scroll-bottom, ${gap}px)` : "0px", "important");
}
function showRailLabel(node: HTMLElement | null) {
  node?.style.setProperty("display", "block", "important");
}
const SidebarChat = WorkspaceShortcuts.icons["chat"];
const SidebarDashboard = WorkspaceShortcuts.icons["dashboard"];
const SidebarExplore = WorkspaceShortcuts.icons["explore"];
const SidebarFrontier = WorkspaceShortcuts.icons["frontier"];
const SidebarGptWrapper = WorkspaceShortcuts.icons["gpt-wrapper"];
const SidebarNewChat = WorkspaceShortcuts.icons["new-chat"];
const SidebarPinned = WorkspaceShortcuts.icons["pinned"];
const SidebarSettings = WorkspaceShortcuts.icons["settings"];
const SidebarSocial = WorkspaceShortcuts.icons["social"];
const SidebarTemporaryChat = WorkspaceShortcuts.icons["temporary-chat"];

const NAV_GROUPS: { label: string; items: { id: View; label: string; icon: typeof Home }[] }[] = [
  {
    label: "OS",
    items: [
      { id: "build", label: "Build", icon: WorkspaceShortcuts.icons["build"] },
      { id: "trading", label: "Trading", icon: WorkspaceShortcuts.icons["trading"] },
      { id: "code", label: "Intelligence", icon: WorkspaceShortcuts.icons["code"] },
      { id: "research", label: "Research", icon: WorkspaceShortcuts.icons["research"] },
      { id: "projects", label: "Projects", icon: WorkspaceShortcuts.icons["projects"] },
      { id: "files", label: "Library", icon: WorkspaceShortcuts.icons["files"] },
    ],
  },
  {
    label: "CONNECT",
    items: [
      { id: "connected", label: "Plugins", icon: WorkspaceShortcuts.icons["connected"] },
      { id: "scheduled", label: "Scheduled", icon: WorkspaceShortcuts.icons["scheduled"] },
    ],
  },
];

const MORE_NAV: { id: View; label: string; icon: typeof Home }[] = [
  { id: "intelligence", label: "Intelligence Layer", icon: WorkspaceShortcuts.icons["intelligence"] },
  { id: "agents", label: "Bots", icon: WorkspaceShortcuts.icons["agents"] },
  { id: "tools", label: "Tools", icon: WorkspaceShortcuts.icons["tools"] },
  { id: "skills", label: "Skills", icon: WorkspaceShortcuts.icons["skills"] },
  { id: "voice", label: "Voice clone", icon: WorkspaceShortcuts.icons["voice"] },
  { id: "runs", label: "Runs", icon: WorkspaceShortcuts.icons["runs"] },
  { id: "memory", label: "Memory", icon: WorkspaceShortcuts.icons["memory"] },
  { id: "activity", label: "Activity", icon: WorkspaceShortcuts.icons["activity"] },
  { id: "help", label: "Help", icon: WorkspaceShortcuts.icons["help"] },
];

const NAV = NAV_GROUPS.flatMap((group) => group.items);

const NAV_MARKS: Record<string, string> = {
  dashboard: "/brand/marks/activity.png",
  trading: "/brand/marks/activity.png",
  settings: "/brand/marks/settings.png",
  build: "/brand/marks/build.png",
  code: "/brand/marks/chat.png",
  research: "/brand/marks/research.png",
  projects: "/brand/marks/projects.png",
  files: "/brand/marks/library.png",
  connected: "/brand/marks/plugins.png",
  scheduled: "/brand/marks/scheduled.png",
  intelligence: "/brand/marks/eve.png",
  agents: "/brand/marks/bots.png",
  tools: "/brand/marks/tools.png",
  skills: "/brand/marks/skills.png",
  voice: "/brand/marks/voice.png",
  runs: "/brand/marks/calendar.png",
  memory: "/brand/marks/memory.png",
  activity: "/brand/marks/activity.png",
  help: "/brand/marks/help.png",
};

function navMark(id: string): string {
  return NAV_MARKS[id] ?? "/brand/logo-mark.jpg";
}

const TITLES: Record<View, string> = {
  command: "Chat",
  controls: "Control Center",
  intelligence: "Intelligence Layer",
  chat: "Thread",
  projects: "Projects",
  memory: "Memory",
  agents: "Bots & Agents",
  runs: "Runs",
  research: "Research",
  social: "Social",
  trading: "Trading",
  files: "Library",
  build: "Build",
  code: "Intelligence",
  connected: "Connected",
  tools: "Tools",
  skills: "Skills",
  voice: "Voice clone",
  scheduled: "Scheduled",
  integrations: "Integrations",
  activity: "Activity",
  help: "Help",
  settings: "Settings",
  dashboard: "Dashboard",
};

const CAPABILITY_MARK: Record<string, string> = {
  "chat.grok": "grok",
  "chat.openai": "openai",
  "chat.anthropic": "claude",
  "chat.gemini": "gemini",
  "chat.openrouter": "openrouter",
  "chat.local": "computer",
  policy: "safety",
  memory: "memory",
  supabase: "supabase",
  rea: "tools",
  pc: "computer",
  research: "research",
  agents: "bots",
  "agents.planner": "plan",
  "agents.worker": "bots",
  "agents.hosted": "vercel",
  "browser.inspect": "browser",
  gmail: "gmail",
  image: "media",
  video: "media",
  voice: "voice",
  "shell.palette": "search",
  "shell.pins": "recent",
  "chat.router": "connections",
  notion: "notion",
  "build.workspace": "build",
};



function productMark(name: string) {
  return PRODUCT_LOGO[name] ?? "/brand/logo-mark.jpg";
}
function markTile(src: string) {
  return /\/(github|openai|mcp)\.svg$/.test(src) ? { background: "#fff", padding: 3 } : undefined;
}

const CAPABILITY_PAGE: Partial<Record<string, View>> = {
  "chat.grok": "connected",
  "chat.openai": "settings",
  "chat.anthropic": "settings",
  "chat.gemini": "settings",
  "chat.openrouter": "settings",
  "chat.local": "connected",
  policy: "settings",
  memory: "memory",
  pc: "connected",
  research: "research",
  agents: "agents",
  "agents.planner": "agents",
  "agents.worker": "agents",
  "agents.hosted": "agents",
  "browser.inspect": "tools",
  gmail: "connected",
  image: "connected",
  video: "connected",
  voice: "settings",
  "shell.palette": "command",
  "chat.router": "settings",
  notion: "connected",
  "build.workspace": "build",
};

const CAPABILITY_CONNECT: Partial<Record<string, string>> = {
  "chat.openai": "OpenAI",
  "chat.anthropic": "Claude",
  "chat.gemini": "Gemini",
  "chat.openrouter": "OpenRouter",
  notion: "Notion",
};

function openCapability(id: string, setView: (view: View) => void, setSettingsPane: (pane: null | "general" | "connections" | "voice" | "pages" | "data" | "safety") => void) {
  const page = CAPABILITY_PAGE[id];
  if (!page) return;
  const connect = CAPABILITY_CONNECT[id];
  setView(page);
  setSettingsPane(page !== "settings" ? null : id === "voice" ? "voice" : connect ? "connections" : null);
  if (connect) {
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent("adrian-open-connect", { detail: { name: connect } }));
      document.getElementById(connect === "Notion" ? "owner-notion-search" : "owner-api-connect")?.scrollIntoView({ block: "center" });
    }, 60);
  }
}

const SKILL_MARK: Record<string, string> = {
  projects: "projects",
  chats: "chat",
  notes: "memory",
  notion: "notion",
  browser: "browser",
  voice: "voice",
  gmail: "gmail",
};

function humanAction(action: string) {
  const map: Record<string, string> = {
    create_chat: "New session started",
    memory_off: "Memory turned off",
    memory_on: "Memory turned on",
    save_memory: "Note saved",
    delete_chat: "Chat deleted",
    export: "Archive exported",
    export_chat: "Chat exported",
    export_chat_request: "Chat download requested",
    rename_chat: "Chat renamed",
    workspace_lookup: "Workspace lookup",
    research_refused: "Research refused",
    research_result: "Research returned sources",
    agent_plan: "Bounded agent finished",
    emergency_stop: "Emergency stop changed",
    import_merge: "Archive merged",
    import_replace: "Archive replaced",
    delete_project: "Project deleted",
    delete_memory: "Note deleted",
    delete_file: "File deleted",
    create_project: "Project created",
    archive_memory: "Note archived",
    message_sent: "Conversation message",
    chat_failed: "Chat failed",
    open_page_failed: "Open page failed",
    research_failed: "Research failed",
    model_unavailable: "Model unavailable",
    database_write_failed: "Database write failed",
    emergency_stop_active: "Emergency stop blocked an action",
    rea_doctor: "REA doctor ran",
    rea_inspect: "REA inspected a file",
    forbidden_cross_site: "Blocked a cross-site request",
    notion_failed: "Notion search failed",
  };
  return map[action] ?? action.replaceAll("_", " ");
}



function validateToolDraft(text: string, hasImages: boolean) {
  if (hasImages) return "Remove images before calling this tool. Enter its arguments as a JSON object.";
  try {
    const args: unknown = JSON.parse(text);
    if (args && typeof args === "object" && !Array.isArray(args)) return null;
  } catch {
    // Invalid JSON is handled by the same guidance as a non-object value.
  }
  return "Enter the tool arguments as a JSON object. Use {} for a tool without required fields.";
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type SavedMcpServer = {
  id: string;
  label: string;
  host: string;
  state: "unchecked" | "connected" | "failed";
  tools: { name: string; description: string }[];
  error: string;
};

function isSavedMcpServer(server: unknown): server is SavedMcpServer {
  if (!server || typeof server !== "object") return false;
  const row = server as Partial<SavedMcpServer>;
  return (
    typeof row.id === "string" &&
    typeof row.label === "string" &&
    typeof row.host === "string" &&
    (row.state === "unchecked" || row.state === "connected" || row.state === "failed") &&
    Array.isArray(row.tools) &&
    typeof row.error === "string"
  );
}

/** Live transcript for Retry: keep a flushed user turn, but do not resurrect a reply the caller just removed. */
function selectRetryMessages(passed: Msg[], live: Msg[]): Msg[] {
  if (live.length === passed.length) {
    const passedLast = passed.at(-1);
    const liveLast = live.at(-1);
    if (passedLast?.role === "user" && liveLast?.role === "user" && passedLast.content !== liveLast.content) return passed;
    return live;
  }
  if (live.length === passed.length + 1 && live.at(-1)?.role === "user") return live;
  if (passed.length + 1 === live.length && passed.at(-1)?.role === "user" && live.at(-1)?.role === "assistant") return passed;
  if (passed.length < live.length && passed.at(-1)?.role === "user") return passed;
  return live.length >= passed.length ? live : passed;
}

type BrowserSpeechRec = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort?: () => void;
  onresult: ((event: { results: ArrayLike<{ isFinal?: boolean; 0?: { transcript?: string } }> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
};

function browserSpeechCtor(): (new () => BrowserSpeechRec) | null {
  if (typeof window === "undefined") return null;
  const host = window as Window & {
    SpeechRecognition?: new () => BrowserSpeechRec;
    webkitSpeechRecognition?: new () => BrowserSpeechRec;
  };
  return host.SpeechRecognition ?? host.webkitSpeechRecognition ?? null;
}

function isEnabledSkillMap(value: unknown): value is Record<string, boolean> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) &&
    Object.values(value as Record<string, unknown>).every((entry) => typeof entry === "boolean");
}


function appendHumanResult<T extends { chats: { id: string; messages: { id: string; role: "user" | "assistant"; content: string; at: string }[] }[] }>(ws: T, id: string, user: string, assistant: string): T {
  const generic = (title?: string) => !title || title === "Human Code" || title === "Intelligence" || title === "From EVE" || title === "New coding thread";
  const title = humanThreadTitle(user);
  const stamp = new Date().toISOString();
  return {
    ...ws,
    chats: ws.chats.map((chat) => chat.id === id ? { ...chat, title: generic((chat as { title?: string }).title) ? title : (chat as { title?: string }).title, messages: [...chat.messages, { id: crypto.randomUUID(), role: "user" as const, content: user, at: stamp }, { id: crypto.randomUUID(), role: "assistant" as const, content: assistant, at: stamp }] } : chat),
  };
}

function humanThreadTitle(text: string) {
  const rest = text.replace(/^\/\S+\s*/, "").replace(/\s+/g, " ").trim();
  const command = text.trim().match(/^\/(\S+)/)?.[1];
  if (command && !rest) {
    if (command === "test") return "Test check";
    if (command === "files") return "Workspace files";
    if (command === "diff") return "Local diff";
    if (command === "run") return "Build task";
    if (command === "fix") return "Fix task";
  }
  return (rest || text).replace(/\s+/g, " ").trim().slice(0, 48) || "Intelligence";
}

function shownChatTitle(chat: { title?: string; messages?: { role: string; content: string }[] }) {
  if (chat.title && chat.title !== "Human Code" && chat.title !== "Intelligence" && chat.title !== "New coding thread" && chat.title !== "From EVE") return chat.title;
  const first = chat.messages?.find((message) => message.role === "user")?.content || "";
  return first ? humanThreadTitle(first) : "Intelligence";
}

function isBackgroundConnectionCheck(target: string) {
  return target === "notion:status" || target === "mcp:registry" || target === "mcp:list";
}

export function CommandApp() {
  const { user: account, error, isPending, status, retry } = useCurrentUserState();
  const [sessionError, setError] = useState("");
  if (error) return <main role="alert" className="p-4">
    <p>{sessionError || error}</p>
    {status === "conflict" && <button type="button" className="min-h-11 underline" onClick={() => { void signOut("/login", "both").catch(caught => setError(caught instanceof Error ? caught.message : "Sessions could not be ended. Try again.")); }}>End conflicting sessions</button>}
    <button type="button" className="ml-3 min-h-11 underline" onClick={() => { setError(""); retry?.(); }}>Retry verification</button>
  </main>;
  if (isPending) return <main role="status" className="p-4">Verifying your account…</main>;
  return <AccountPreferencesProvider ownerId={account?.id ?? null}><SurfaceErrorBoundary key={JSON.stringify([account?.id, account?.sessionEpoch])} name="Workspace"><CommandSession account={account} accountPending={isPending} /></SurfaceErrorBoundary></AccountPreferencesProvider>;
}

function imaginePromptFromDraft(draft: string): string | undefined {
  const commandPrompt = parseImagineCommand(draft);
  return (commandPrompt !== null ? commandPrompt : draft.trim()) || undefined;
}

type RefCell<T> = { current: T };
function cleanupCommandSessionResources(resources: {
  turnOwner: RefCell<string | null>;
  sessionCallbacks: RefCell<{ cancelDictation: (announce?: boolean) => void; stopVoiceSession: () => void; setFailure: (change: null) => void }>;
  taskStream: RefCell<MediaStream | null>;
  taskRecorder: RefCell<ReturnType<typeof createTaskRecorder>>;
  setTaskRecording: (value: boolean) => void;
  researchRunGuard: RefCell<ReturnType<typeof createResearchRunGuard>>;
  turnGen: RefCell<number>;
  turnAbort: RefCell<AbortController | null>;
  turnInFlight: RefCell<boolean>;
  cueQueue: RefCell<{ clear: () => void }>;
  setPending: (value: null) => void;
  setBusy: (value: boolean) => void;
  setLiveText: (value: string) => void;
  setTurnChat: (value: null) => void;
}) {
  resources.turnOwner.current = null;
  resources.sessionCallbacks.current.cancelDictation(false);
  resources.sessionCallbacks.current.stopVoiceSession();
  resources.taskStream.current = releaseTaskCapture(resources.taskStream.current, resources.taskRecorder.current);
  resources.setTaskRecording(false);
  resources.researchRunGuard.current.cancel();
  resources.turnGen.current++;
  resources.turnAbort.current?.abort();
  resources.turnAbort.current = null;
  resources.turnInFlight.current = false;
  resources.cueQueue.current.clear();
  resources.setPending(null);
  resources.setBusy(false);
  resources.setLiveText("");
  resources.setTurnChat(null);
  resources.sessionCallbacks.current.setFailure(null);
}

function applyOsThemeDataset(dark: boolean) {
  let nextOsTheme: "obsidian" | "graphite" | "daylight" = dark ? "obsidian" : "daylight";
  if (dark) {
    try {
      if (localStorage.getItem("adrian:os-theme") === "graphite") nextOsTheme = "graphite";
    } catch {
      /* a private browser can refuse storage */
    }
  }
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.adrianTheme = nextOsTheme;
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  try {
    localStorage.setItem("adrian:os-theme", nextOsTheme);
  } catch {
    /* a private browser can refuse storage */
  }
}

function appendPendingImagesBounded(
  ref: { current: ImageAttachment[] },
  setPending: (next: ImageAttachment[]) => void,
  incoming: ImageAttachment[],
  setError: (msg: string | null) => void,
  overflowMessage: string,
): boolean {
  if (ref.current.length + incoming.length > 4) {
    setError(overflowMessage);
    return false;
  }
  const next = [...ref.current, ...incoming];
  ref.current = next;
  setPending(next);
  return true;
}

function CommandSession({ account, accountPending }: { account: ReturnType<typeof useCurrentUserState>["user"]; accountPending: boolean }) {
  const preferenceStorage = useAccountPreferences();
  const profilePhoto = useAccountPhoto(account?.isDevFallback ? null : account?.id ?? null);
  const accountPhotoUrl = profilePhoto.photo ? profilePhoto.photo.dataUrl : account?.profileImageUrl;
  const interfaceSettings = useInterfaceSettings();
  const [dictationPrefs, setDictationPrefs] = useState(defaultVoicePreferences);
  const dictationPrefsRef = useRef(dictationPrefs);
  dictationPrefsRef.current = dictationPrefs;
  useEffect(() => { if (!accountPending && typeof window !== "undefined") { try { applySocialConnectionOwner(window.sessionStorage, window.localStorage, account?.id ?? null); } catch { /* private mode */ } } setDictationPrefs(readVoicePreferences(preferenceStorage)); }, [preferenceStorage, account?.id, accountPending]);
  function updateDictationPreferences(next: VoicePreferences) {
    try {
      preferenceStorage.setItem(VOICE_PREFS, JSON.stringify(next));
      setDictationPrefs(next); dictationPrefsRef.current = next;
      if (!next.enabled) {
        let failed = false; try { if (!stopServerDictation()) failed = true; } catch { failed = true; }
        try { if (!cancelBrowserDictation(false)) failed = true; } catch { failed = true; }
        if (failed) setNotice("Dictation was disabled, but microphone shutdown is unconfirmed. Check the device.");
      }
      window.dispatchEvent(new Event("adrian-dictation-preferences"));
    } catch { setError("Your browser could not save dictation settings."); }
  }
  const [settingsQuery, setSettingsQuery] = useState("");
  const [bitsPanel, setBitsPanel] = useState<HTMLDivElement | null>(null);
  const loopback = typeof window !== "undefined" && (window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost");
  const [activeId, setActiveId] = useState<string | null>(null);
  const { ws, setWs, ready, syncNote, serverHeld, saveError, retrySave, refreshAfterOwnerCommand, clearStoredCopy, ensureChatMedia, prioritizeChatMedia, mediaProgress } = useMindWorkspace(account?.id ?? null, account?.emailVerified ? account.primaryEmail : null, false, activeId);
  const applyAccessibility = (value: AccessibilityPreferences) => { document.documentElement.style.setProperty("--mind-text-scale", String(value.textScale / 100)); document.documentElement.dataset.contrast = value.contrast; document.documentElement.dataset.readingSpacing = value.spacing; };
  useEffect(() => { applyAccessibility(readAccessibility(preferenceStorage.getItem(ACCESSIBILITY_KEY))); return () => { document.documentElement.style.removeProperty("--mind-text-scale"); delete document.documentElement.dataset.contrast; delete document.documentElement.dataset.readingSpacing; }; }, [preferenceStorage]);
  const router = useRouter();
  const chromeMenus = useExclusiveMenus();
  const locationSearch = useRouterState({ select: (state) => state.location.searchStr });
  const [initialLocationResolved, setInitialLocationResolved] = useState(() => {
    const params = new URLSearchParams(locationSearch);
    return !["section", "chat", "project", "file", "bot", "agentId"].some((key) => params.has(key));
  });
  const [view, setViewState] = useState<View>("command");
  const [workspaceReturn, setWorkspaceReturn] = useState<
    { surface: "controls"; origin: View } |
    { surface: "connected"; origin: "command" | "chat" | "build" } |
    { surface: "social"; origin: View } |
    null
  >(null);
  const pluginOrigin = workspaceReturn?.surface === "connected" ? workspaceReturn.origin : null;
  function openControlCenter() {
    setView("controls");
    if (view !== "controls") setWorkspaceReturn({ surface: "controls", origin: view });
    setNavOpen(false);
    closeMenus();
  }
  function browseComposerPlugins() {
    setView("connected");
    if (view === "command" || view === "chat" || view === "build") setWorkspaceReturn({ surface: "connected", origin: view });
  }
  function openSocial() {
    setView("social");
    if (view !== "social") setWorkspaceReturn({ surface: "social", origin: view });
    setNavOpen(false);
    closeMenus();
  }
  const applyingLocation = useRef(false);
  const locationHistory = useRef<"push" | "replace">("push");
  const [workTarget, setWorkTarget] = useState<{ projectId: string | null; runId: string | null }>({ projectId: null, runId: null });
  function openWorkProject(projectId: string | null) {
    setWorkTarget({ projectId, runId: null });
    setView("build");
  }
  function loginReturnPath(resumeSpeak = false) {
    const params = new URLSearchParams();
    if (view !== "command") params.set("section", view);
    if (view === "chat" && activeId && !draftPrivate) params.set("chat", activeId);
    if (view === "settings" && settingsPane) params.set("pane", settingsPane);
    if (view === "build" && workTarget.projectId) params.set("workProject", workTarget.projectId);
    if (view === "build" && workTarget.runId) params.set("workRun", workTarget.runId);
    if (resumeSpeak) params.set("resume", "speak");
    return params.size ? "/?" + params.toString() : "/";
  }
  function stageChatBuildSelection(selection: BuildSelection): string | undefined {
    if (!draftOwner || accountPending || turnOwner.current !== draftOwner || activeId !== selection.chatId) return "The account or conversation changed. Reopen the Work handoff.";
    const current = wsRef.current;
    const result = prepareChatBuildHandoff(draftOwner, current.chats.find(chat => chat.id === selection.chatId), current.files, selection);
    if ("error" in result) return result.error;
    if (result.handoff.projectId && !current.projects.some(project => project.id === result.handoff.projectId && !project.archived && project.lifecycle !== "archived")) return "This conversation’s project is unavailable in Work.";
    try {
      const key = buildHandoffKey(draftOwner);
      if (sessionStorage.getItem(key) || sessionStorage.getItem(`adrian-build-draft.${draftOwner}`)) {
        return "Work already has an incoming task. Review or dismiss it before creating another.";
      }
      const saved = JSON.stringify(result.handoff);
      sessionStorage.setItem(key, saved);
      if (sessionStorage.getItem(key) !== saved) throw new Error();
    } catch { return "Your browser could not save this handoff."; }
    openWorkProject(result.handoff.projectId);
    setNavOpen(false);
  }
  function returnBuildResult(result: BuildStoredResult): string | undefined {
    const { owner, source, job, projectId = null } = result;
    if (!source || !draftOwner || owner !== draftOwner || turnOwner.current !== owner || workTarget.projectId !== projectId || accountPending) return "The account or Work project changed. Reopen it before returning the result.";
    const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) || "";
    const href = `${prefix}${buildRunPath(projectId, source.runId)}`;
    if (!appendBuildResultToChat(wsRef.current, projectId, source, job, href)) return "The source conversation was deleted, moved, or archived. This result remains in Work.";
    setWs(current => appendBuildResultToChat(current, projectId, source, job, href) ?? current);
    setActiveId(source.chatId);
    setView("chat");
    setNotice("Build result added to the source conversation.");
  }
  function currentWorkSource(id: string, owner: string, projectId: string | null) {
    const destination = uploadDestination.current;
    if (turnOwner.current !== owner || destination.view !== "build" || destination.projectId !== projectId || destination.workRunId) return;
    return wsRef.current.chats.find(chat => chat.id === id && chat.projectId === projectId && !chat.archived && !chat.temporary);
  }
  async function resolveWorkImages(chatId: string, refs: WorkImageRef[]): Promise<ImageAttachment[]> {
    const owner = draftOwner;
    if (!owner) throw new Error("Sign in to review the selected Chat images.");
    const projectId = workTarget.projectId;
    const read = async (ref: WorkImageRef) => {
      const chat = currentWorkSource(chatId, owner, projectId);
      const verified = chat && chatBuildImages(chat).some(image => workImageKey(image) === workImageKey(ref) && image.imageId === ref.imageId);
      const image = verified && chat.messages.find(message => message.id === ref.messageId)?.images?.[ref.index];
      if (!image) throw new Error(`Selected image is unavailable · ${ref.name}`);
      const result = await resolveEditableImage({ source: image, ownerId: owner, currentOwner: () => turnOwner.current, authorizedImages: [image], getOwnedBlob: id => accountImageStore(owner).getOwned(id) });
      if (!result.ok) throw new Error(result.error);
      const latest = currentWorkSource(chatId, owner, projectId)?.messages.find(message => message.id === ref.messageId)?.images?.[ref.index];
      if (latest !== image) throw new Error("The selected image or source changed. No plan was sent.");
      return { dataUrl: result.image.dataUrl, name: ref.name, mime: image.mime };
    };
    return Promise.all(refs.map(read));
  }
  async function downloadWorkOriginal(chatId: string, ref: WorkOriginalRef) {
    const owner = draftOwner;
    if (!owner) throw new Error("Sign in to open the selected original file.");
    const projectId = workTarget.projectId;
    const find = () => {
      const chat = currentWorkSource(chatId, owner, projectId);
      return chat && chatBuildFiles(chat, wsRef.current.files).find(file => file.id === ref.fileId && file.original?.sha256 === ref.sha256);
    };
    const file = find();
    if (!file) throw new Error("The selected original was changed or is unavailable in this project.");
    const bytes = await readAccountOriginal(file, owner);
    if (find() !== file) throw new Error("The project or original changed while reading it.");
    const url = URL.createObjectURL(bytes);
    const link = document.createElement("a");
    link.href = url;
    link.download = ref.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function stageIntelligenceBuild(id: string, text: string, mode: "auto" | null): string | undefined {
    const owner = draftOwner;
    const chat = wsRef.current.chats.find(item => item.id === id);
    if (!owner || turnOwner.current !== owner || !chat || chat.temporary || chat.archived) {
      return "Open a saved Intelligence thread to carry its task into Build.";
    }
    try {
      const key = `adrian-build-draft.${owner}`;
      if (sessionStorage.getItem(key) || sessionStorage.getItem(buildHandoffKey(owner))) {
        return "Work already has an incoming task. Review or dismiss it before creating another.";
      }
      sessionStorage.setItem(`adrian-build-task-source.${owner}`, id);
      if (mode) sessionStorage.setItem(`adrian-build-mode.${owner}`, mode);
      else sessionStorage.removeItem(`adrian-build-mode.${owner}`);
      sessionStorage.setItem(key, text);
    } catch { return "Your browser could not save this handoff."; }
    openWorkProject(null);
    setNavOpen(false);
  }
  function setView(next: View) {
    setWorkspaceReturn((entry) => entry?.surface === next ? entry : null);
    setViewState(next);
  }
  const [notice, setNotice] = useState<string | null>(null);
  const viewHistory = useWorkspaceViewHistory(view, setView, setNotice, () => { setNavOpen(false); closeMenus(); });
  const [imagineEdit, setImagineEdit] = useState<{ image: string; source: EditableImage; chatId: string | null; draftScope: string; text: string; operationId: string; result?: ImageAttachment; returnFocus: HTMLElement | null } | null>(null);
  const [imagineEditError, setImagineEditError] = useState<string | null>(null);
  const [researchPending, setResearchPending] = useState(false);
  const researchFlight = useRef(false);
  const researchRunGuard = useRef(createResearchRunGuard());
  const [activeResearchId, setActiveResearchId] = useState<string | null>(null);
  const [libraryProjectId, setLibraryProjectId] = useState<string | null>(null);
  const [botDestinationId, setBotDestinationId] = useState("");
  const [focusRunId, setFocusRunId] = useState<string | null>(null);
  const [cardFocus, setCardFocus] = useState<{ id: string } | null>(null);
  const chatReadingPositions = useRef<ChatReadingPositions>(new Map());
  useEffect(() => {
    if (!cardFocus) return;
    const frame = requestAnimationFrame(() => {
      const card = document.getElementById(cardFocus.id);
      if (card) {
        let panel = card.closest("details");
        while (panel) {
          panel.open = true;
          panel = panel.parentElement?.closest("details") ?? null;
        }
      }
      card?.focus({ preventScroll: true });
      card?.scrollIntoView({ block: cardFocus.id.startsWith("message-") ? "center" : "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [cardFocus, view]);
  const [homeAction, setHomeAction] = useState<"ask" | "image" | "video" | "write" | "search">("ask");
  const [settingsPane, setSettingsPane] = useState<SettingsPane | null>(null);
  const [wipeAsk, setWipeAsk] = useState<string | null>(null);
  const [wipeStatus, setWipeStatus] = useState<string | null>(null);
  const [hiddenSettings, setHiddenSettings] = useState<string[]>([]);
  const [settingsMenu, setSettingsMenu] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [paletteFilter, setPaletteFilter] = useState<"all" | Parameters<typeof paletteHits>[0]["filter"]>("all");
  const [paletteLimit, setPaletteLimit] = useState(50);
  const [paletteOpen, setPaletteOpen] = chromeMenus.bind("palette");
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [navOpen, setNavOpen] = chromeMenus.bind("drawer");
  const navDrawerRef = useRef<HTMLElement>(null);
  const navCloseRef = useRef<HTMLButtonElement>(null);
  const navTriggerRef = useRef<HTMLButtonElement>(null);
  const navWasOpenRef = useRef(false);
  const [voiceSignInNotice, setVoiceSignInNotice] = useState(false);
  const pageScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (view !== "settings") return;
    const frame = requestAnimationFrame(() => document.getElementById("settings-heading")?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [view, settingsPane]);
  const pageScrollKey = view === "settings" ? `settings/${settingsPane ?? "index"}` : view;
  const rememberPageScroll = useViewScrollPosition(pageScrollRef, account?.id ?? null, initialLocationResolved ? pageScrollKey : "opening");
  useEffect(() => {
    if (!navOpen) {
      if (navWasOpenRef.current) {
        const trigger = navTriggerRef.current;
        if (trigger?.isConnected && trigger.getClientRects().length > 0) {
          trigger.focus();
        } else {
          // The mobile trigger is hidden at desktop breakpoints. Keep focus
          // inside the now non-modal sidebar rather than on a hidden control.
          const visibleItem = Array.from(navDrawerRef.current?.querySelectorAll<HTMLElement>(
            'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ) ?? []).find((item) => item.getClientRects().length > 0);
          visibleItem?.focus();
        }
      }
      navWasOpenRef.current = false;
      return;
    }
    navWasOpenRef.current = true;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    navCloseRef.current?.focus();
    const onDrawerKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setNavOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const drawer = navDrawerRef.current;
      if (!drawer) return;
      const items = Array.from(drawer.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter((item) => item.getAttribute("aria-hidden") !== "true" && item.offsetParent !== null);
      if (!items.length) {
        event.preventDefault();
        navCloseRef.current?.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !drawer.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !drawer.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    const desktop = window.matchMedia("(min-width: 768px)");
    const closeAtDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) setNavOpen(false);
    };
    desktop.addEventListener("change", closeAtDesktop);
    document.addEventListener("keydown", onDrawerKeyDown, true);
    return () => {
      document.body.style.overflow = previous;
      desktop.removeEventListener("change", closeAtDesktop);
      document.removeEventListener("keydown", onDrawerKeyDown, true);
    };
  }, [navOpen, setNavOpen]);
  const openNav = (event: ReactMouseEvent<HTMLButtonElement>) => {
    navTriggerRef.current = event.currentTarget;
    closeMenus();
    setNavOpen(true);
  };
  const closeNavFromBackdrop = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) setNavOpen(false);
  };
  const [railCollapsed, setRailCollapsed] = useState(false);
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 768px)");
    const reset = () => { if (!wide.matches) setRailCollapsed(false); };
    wide.addEventListener("change", reset);
    return () => wide.removeEventListener("change", reset);
  }, []);
  const [theme, setTheme] = useState<"dark" | "light" | "system">(() => {
    if (typeof window === "undefined") return "dark";
    try {
      const stored = window.localStorage.getItem("amcos.theme.v1");
      return stored === "light" || stored === "dark" || stored === "system" ? stored : "dark";
    } catch {
      return "dark";
    }
  });
  const [motionChoice, setMotionChoice] = useState<MotionChoice>(() => {
    if (typeof window === "undefined") return "smooth";
    try {
      return readMotionChoice(window.localStorage.getItem(MOTION_KEY), window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch {
      return "smooth";
    }
  });
  const [guide, setGuide] = useState<FirstStepsState>({ step: 0, dismissed: false });
  const [commandMode, setCommandMode] = useState<CommandMode>("ask");
  const [temporary, setTemporary] = useState(false);
  const draftOwner = account?.id ?? (loopback ? "dev-user" : null);
  const personalityKey = "amcos.default-style." + (draftOwner ?? "guest");
  const [stylePreference, setStylePreference] = useState<{ key: string; id: PersonalityId } | null>(null);
  const defaultPersonalityId = stylePreference?.key === personalityKey ? stylePreference.id : "assistant";
  useEffect(() => {
    try { setStylePreference({ key: personalityKey, id: resolvePersonalityId(localStorage.getItem(personalityKey)) }); }
    catch { setStylePreference(null); }
  }, [personalityKey]);
  function setDefaultPersonalityId(id: PersonalityId) {
    setStylePreference({ key: personalityKey, id });
    try { localStorage.setItem(personalityKey, id); } catch { /* Keep the session preference. */ }
  }
  const draftChat = view === "chat" && activeId ? ws.chats.find((item) => item.id === activeId) : null;
  const draftPrivate = view === "build" ? false : draftChat?.temporary ?? temporary;
  const draftScope = JSON.stringify([draftOwner, view === "build" ? workTarget.projectId ? ["build", workTarget.projectId] : "build" : draftChat?.id ?? "home", draftPrivate]);
  const persistDraft = Boolean(draftOwner) && !draftPrivate;
  const [draft, setDraft, setDraftInScope] = useComposerDraft(draftScope, "text", "", persistDraft);
  const [queuedDrafts, setQueuedDrafts, setQueueInScope] = useComposerDraft(draftScope, "queue", EMPTY_CUE, persistDraft, true);
  const queuedRows = useMemo(() => readCue(queuedDrafts), [queuedDrafts]);
  const [busy, setBusy] = useState(false);
  const [liveText, setLiveText] = useState("");
  const [generationStatus, setGenerationStatus] = useState("");
  const turnAbort = useRef<AbortController | null>(null);
  const workspaceVoiceScope = JSON.stringify([draftOwner, view, activeId]);
  const [pinnedSpeakScope, setPinnedSpeakScope] = useState<{ owner: typeof draftOwner; scope: string; chatId: string | null } | null>(null);
  const voiceScope = pinnedSpeakScope?.owner === draftOwner ? pinnedSpeakScope?.scope ?? workspaceVoiceScope : workspaceVoiceScope;
  const currentVoiceScope = useRef(voiceScope);
  currentVoiceScope.current = voiceScope;
  const auxiliaryHistory = useRef<{ scope: string; record: CallHistory } | null>(null);
  const voiceSession = useRef<RealtimeVoiceSession | null>(null);
  const liveThread = useRef<{ scope: string; id: string } | null>(null);
  const latestVoiceTranscript = useRef(handleVoiceTranscript);
  latestVoiceTranscript.current = handleVoiceTranscript;
  const buildPlanner = useRef<((words: string, images: unknown[]) => Promise<string | undefined>) | null>(null);
  const listenRef = useRef<(opts?: { mode?: "toggle" | "start" | "stop" }) => void>(() => undefined);
  const voiceMode = useSyncExternalStore(subscribeVoiceMode, getVoiceMode, getServerVoiceMode);
  const voiceModeRef = useRef<VoiceRoutingMode>(voiceMode);
  const [voiceListening, setVoiceListening] = useState(false);
  const [playbackPausedSession, setPlaybackPausedSession] = useState<RealtimeVoiceSession | null>(null);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [voiceLiveTranscript, setVoiceLiveTranscript] = useState("");
  const [, setVoiceChoice] = useState<XaiBuiltinVoice>(DEFAULT_XAI_VOICE);
  const voiceChoiceRef = useRef<XaiBuiltinVoice>(DEFAULT_XAI_VOICE);
  const listenMintAbortRef = useRef<AbortController | null>(null);
  const speakAbortRef = useRef<AbortController | null>(null);
  const speakGenRef = useRef(0);
  const listenGuardRef = useRef(createListenGuard());
  const voiceReconnectRef = useRef(0);
  const reconnectTimer = useRef<number | undefined>(undefined);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [dictation, setDictation] = useState<DictationMachineState>(() => createDictationMachine(""));
  const dictationRef = useRef(dictation);
  dictationRef.current = dictation;
  const dictationRecRef = useRef<BrowserSpeechRec | null>(null);
  const serverDictationRef = useRef<(DictationRecorder & { captureOwner: string; captureScope: string; inputProvider: string; operationId: string; projectId: string | null }) | null>(null);
  const dictationBufferRef = useRef("");
  const dictationBaseRef = useRef<string | null>(null);
  const userStoppedDictationRef = useRef(false);
  const [dictationElapsed, setDictationElapsed] = useState(0);
  const [dictationLevel, setDictationLevel] = useState(0);
  const [voiceOverlayOpen, setVoiceOverlayOpen] = useState(false);
  const [speakStageOpen, setSpeakStageOpen] = useState(false);
  const [speakMinimized, setSpeakMinimized] = useState(false);
  const taskRecorder = useRef(createTaskRecorder());
  const taskStream = useRef<MediaStream | null>(null);
  const [taskRecording, setTaskRecording] = useState(false);
  const [taskSeconds, setTaskSeconds] = useState(0);
  const voiceOutput = useRef({ muted: false, volume: 1 });
  const browserPlaybackAbort = useRef<AbortController | null>(null);
  const [speakCall, setSpeakCall] = useState<{
    heard: string; reply: string; error: string; answerReceipt?: string;
    recovery?: { scope: string; message: string; retryLabel: string; needsSpeaker: boolean; retry: (() => void) | null };
  }>({ heard: "", reply: "", error: "" });
  const speakStageOpenRef = useRef(false);
  useEffect(() => {
    if (speakStageOpenRef.current && !speakStageOpen) interruptSpeakPlayback();
    speakStageOpenRef.current = speakStageOpen;
    if (!speakStageOpen) setPinnedSpeakScope(null);
    else if (pinnedSpeakScope && pinnedSpeakScope.owner !== draftOwner) setSpeakStageOpen(false);
  }, [speakStageOpen, draftOwner, pinnedSpeakScope]);
  useEffect(() => {
    if (!taskRecording) return;
    const id = window.setInterval(() => setTaskSeconds(Math.round(taskRecorder.current.elapsed() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [taskRecording]);
  useEffect(() => {
    const end = (event: Event) => {
      if (!recordingEndsWithDocument(event)) return;
      taskStream.current = releaseTaskCapture(taskStream.current, taskRecorder.current);
      setTaskRecording(false);
      setTaskSeconds(0);
    };
    window.addEventListener("pagehide", end);
    window.addEventListener("beforeunload", end);
    return () => {
      window.removeEventListener("pagehide", end);
      window.removeEventListener("beforeunload", end);
    };
  }, []);
  function keepTaskRecording(stream: MediaStream) {
    interruptSpeakPlayback();
    try { taskRecorder.current.start(stream); } catch (error) { releaseTaskCapture(stream, taskRecorder.current); throw error; }
    taskStream.current = stream;
    setTaskRecording(true);
    setTaskSeconds(0);
  }
  async function stopTaskRecording() {
    const stopped = taskCaptureRecovery.release(taskStream.current, taskRecorder.current);
    taskStream.current = null;
    setTaskRecording(false);
    setTaskSeconds(0);
    const result = await stopped;
    setNotice(result.ok ? "Recording stop requests were accepted. Check microphone indicators; physical silence is not confirmed." : "Recording shutdown could not be confirmed. Check microphone indicators and retry shutdown.");
  }
  const [controlsOpen, setControlsOpen] = chromeMenus.bind("controls");
  const [chatSettingsOpen, setChatSettingsOpen] = useState(false);
  const chatSettingsTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (view !== "chat") setChatSettingsOpen(false);
  }, [view]);
  useEffect(() => {
    if (!chatSettingsOpen || view !== "chat") return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setChatSettingsOpen(false);
      chatSettingsTrigger.current?.focus();
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [view, chatSettingsOpen]);
  const controlsTrigger = useRef<HTMLButtonElement>(null);
const controlsPopoverAnchor = useCallback(() => {
  const trigger = controlsTrigger.current?.getBoundingClientRect();
  const header = document.querySelector(".topbar")?.getBoundingClientRect();
  return trigger && header ? new DOMRect(trigger.left, header.bottom, trigger.width, 0) : null;
}, []);
  const [navMoreOpen, setNavMoreOpen] = chromeMenus.bind("nav-more");
  const [navMoreHold, setNavMoreHold] = useState(false);
  const [navMoreAnchor, setNavMoreAnchor] = useState<DOMRect | null>(null);
  const [modelRowsOpen, setModelRowsOpen] = useState(false);
  const [alertAnchor, setAlertAnchor] = useState<DOMRect | null>(null);
  const [accountAnchor, setAccountAnchor] = useState<DOMRect | null>(null);
  const [helpQuery, setHelpQuery] = useState("");
  const overlayOpenRef = useRef(false);
  overlayOpenRef.current = voiceOverlayOpen;
  const [overlayPhase, setOverlayPhase] = useState<VoiceOverlayPhase>("idle");
  const [overlayError, setOverlayError] = useState<string | null>(null);
  const [overlayNotice, setOverlayNotice] = useState<string | null>(null);
  const connectStateRef = useRef(createVoiceConnectState());
  const bargeRef = useRef(createBargeInState());
  const holdInterruptedRef = useRef(false);
  const lastLevelAtRef = useRef(0);
  const lastSessionStatusRef = useRef<string>("idle");
  const transcriptDedupeRef = useRef(createTranscriptDedupe());
  const speakQueueRef = useRef(createSpeakQueue());
  const flightGateRef = useRef(createFlightGate());
  const voiceCancelBudgetRef = useRef(createCancelBudget());
  const voiceMutedRef = useRef(false);
  voiceMutedRef.current = voiceMuted;
  const stageTimerRef = useRef(0);
  const stageGenRef = useRef(0);
  const voiceActiveRef = useRef(false);
  const closeVoiceOverlayRef = useRef<() => void>(() => undefined);
  const sessionCallbacksRef = useRef({
    pageStopFailed: false, claimedApprovals: new WeakSet<object>(),
    serverCapture: { generation: 0, pending: false, interrupted: false },
    cancelDictation: (_announce?: boolean): boolean | void => undefined,
    stopVoiceSession: (): boolean | void => undefined,
    setFailure: (_change: RecoveryEntry | null | ((current: RecoveryEntry | null) => RecoveryEntry | null)): void => undefined,
  });
  const turnGen = useRef(0);
  const turnInFlight = useRef(false);
  const deliverStoredUser = useRef(false);
  type QueueDispatch = {
    projectId: string | null;
    dispatch: (chat: Chat, workspace: Workspace, text: string) => Promise<boolean>;
  };
  const turnOwner = useRef(draftOwner);
  turnOwner.current = draftOwner;
  const [turnChat, setTurnChat] = useState<{ ownerId: string | null; chatId: string } | null>(null);
  const cueRef = useRef(new Map<string, QueueDispatch>());
  useEffect(() => {
    return () => cleanupCommandSessionResources({
      turnOwner, sessionCallbacks: sessionCallbacksRef,
      taskStream, taskRecorder, setTaskRecording, researchRunGuard, turnGen, turnAbort,
      turnInFlight, cueQueue: cueRef, setPending, setBusy, setLiveText, setTurnChat,
    });
  }, [draftOwner]);
  const imagineInFlight = useRef(false);
  const videoInFlight = useRef(false);
  const [videoStatus, setVideoStatus] = useState<{ chatId: string; text: string; failed?: boolean }>();
  const mcpInFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const warn = () => setNotice("This draft is available in this tab only. Browser storage could not save the latest change for reload.");
    const warnQueue = () => setNotice("Browser storage could not save the queue change. The saved queue has been kept.");
    window.addEventListener("adrian-draft-storage-full", warn);
    window.addEventListener("adrian-queue-storage-full", warnQueue);
    return () => {
      window.removeEventListener("adrian-draft-storage-full", warn);
      window.removeEventListener("adrian-queue-storage-full", warnQueue);
    };
  }, []);
  const [pendingFailures, setPendingFailures] = useState<RecoveryEntry[]>([]);
  const [selectedFailureId, setSelectedFailureId] = useState<string | null>(null);
  const inConversation = view === "command" || view === "chat";
  function visibleRecoveries(rows: RecoveryEntry[]) {
    return inConversation ? rows.filter((row) => !isBackgroundConnectionCheck(row.target)) : rows;
  }
  const bannerRecoveries = visibleRecoveries(pendingFailures);
  const failure = bannerRecoveries.find((row) => row.auditId === selectedFailureId) ?? bannerRecoveries[0] ?? null;
  const alertFailure = failure ?? pendingFailures[0] ?? null;
  const recoveryLoaded = useRef(false);
  useEffect(() => { try { setPendingFailures(readRecoveries(preferenceStorage.getItem("amcos.recovery.inbox.v1"))); } catch { /* Session-only recovery still works. */ } recoveryLoaded.current = true; }, [preferenceStorage]);
  useEffect(() => { if (!recoveryLoaded.current) return; try { preferenceStorage.setItem("amcos.recovery.inbox.v1", serializeRecoveries(pendingFailures)); } catch { /* The audit and request receipt remain separate recovery sources. */ } }, [pendingFailures, preferenceStorage]);
  function setFailure(change: RecoveryEntry | null | ((current: RecoveryEntry | null) => RecoveryEntry | null)) {
    setPendingFailures((rows) => {
      if (change && typeof change !== "function") return upsertRecovery(rows, change);
      const visible = visibleRecoveries(rows);
      const active = visible.find((row) => row.auditId === selectedFailureId) ?? visible[0] ?? null;
      const next = change?.(active) ?? null;
      return next ? upsertRecovery(rows, next) : active ? dismissRecovery(rows, active.auditId) : rows;
    });
  }
  sessionCallbacksRef.current.setFailure = setFailure;
  const reportFailureRef = useRef<(message: string, action: string, target: string, retry: (() => void) | null) => void>(() => undefined);
  const [toolActivityScope, setToolActivityScope] = useState("");
  const [toolTimeline, setToolTimeline] = useState<ToolTimelineRow[]>([]);
  const visibleToolTimeline = toolActivityScope === JSON.stringify([draftOwner, activeId]) ? toolTimeline : [];
  const [timelineTickMs, setTimelineTickMs] = useState(0);
  const [statusSignedIn, setStatusSignedIn] = useState<boolean | null>(null);
  const [databaseConfigured, setDatabaseConfigured] = useState(false);
  const [focusAuditId, setFocusAuditId] = useState<string | null>(null);
  const wsRef = useRef(ws);
  wsRef.current = ws;
  const [grok, setGrok] = useState("Checking");
  const [databasePill, setDatabasePill] = useState("Checking");
  const [databaseDetail, setDatabaseDetail] = useState("The status check has not finished.");
  const [grokConfigured, setGrokConfigured] = useState<boolean | null>(null);
  const [liveProviders, setLiveProviders] = useState<Partial<Record<"groq" | "openai" | "anthropic" | "gemini" | "openrouter", boolean>>>({});
  const [environmentCatalogs, setEnvironmentCatalogs] = useState<EnvironmentModelCatalog[]>([]);
  const [tierCatalog, setTierCatalog] = useState<ReturnType<typeof modelTierCatalog>>([]);
  const [selectionLoaded, setSelectionLoaded] = useState(false);
  const [providerChoice, setProviderChoice] = useState("grok");
  const [customAiProviders, setCustomAiProviders] = useState<PublicAiProvider[]>([]);
  const [modelTier, setModelTier] = useState<ModelTier>("Auto");
  const [grokModel, setGrokModel] = useState<string | null>(null);
  const [logicRoute, setLogicRoute] = useState<LogicRouteId | null>(null);
  const [logicRoutes, setLogicRoutes] = useState<LogicRoutePublic[]>([]);
  const [composerEffort, setComposerEffort] = useState<ComposerModeId>("auto");
  const [consultModel, setConsultModel] = useState("");
  const [consultHelpers, setConsultHelpers] = useState<string[]>([]);
  const [approvedHelperDraft, setApprovedHelperDraft] = useState<string | null>(null);
  const helperDraftKey = JSON.stringify([draftOwner, draftScope, consultModel, consultHelpers, draft.trim()]);
  useEffect(() => { setApprovedHelperDraft(null); }, [helperDraftKey]);
  const [routingMode, setRoutingMode] = useState<RoutingMode>("A");
  const [routingPanel, setRoutingPanel] = useState<LogicRouteId[]>([]);
  const ratingOwner = account?.id ? "account:" + account.id : "device:guest";
  const [ratings, setRatings] = useState<ResponseRating[]>([]);
  const [lastResolvedTier, setLastResolvedTier] = useState<ConcreteModelTier | null>(null);
  const [lastModelUsed, setLastModelUsed] = useState<string | null>(null);
  const [failoverPolicy, setFailoverPolicy] = useState<"none" | "grok">("none");
 const [researchCitations, setResearchCitations] = useState<{ title: string; url: string }[]>([]);
  const [researchReportQuestion, setResearchReportQuestion] = useState("");
  const [researchHistory, setResearchHistory] = useState<ResearchReport[]>([]);
  const [researchSteps, setResearchSteps] = useState<ResearchReport["steps"]>([]);
  const [researchOwner, setResearchOwner] = useState<string | null>(null);
  const [providerModels, setProviderModels] = useState<Record<string, string>>({});
  const [searchProvider, setSearchProvider] = useState("Checking search route");

  const [agentGoal, setAgentGoal] = useState("");
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentNote, setAgentNote] = useState<string | null>(null);
  const [agentLog, setAgentLog] = useState<{ step: number; tool: string; ok: boolean; detail: string }[]>([]);
  const [agentModelReceipts, setAgentModelReceipts] = useState<string[]>([]);
  const [agentImages, setAgentImages] = useState<ImageAttachment[]>([]);
  const agentAbort = useRef<AbortController | null>(null);
  const [system, setSystem] = useState("Checking isolation.");
  const [checkedAt, setCheckedAt] = useState("");
  const [memoryChoice, setMemoryChoice] = useState<"off" | "on">("off");
  const [autonomy, setAutonomy] = useState<Autonomy>("ask");
  const [projectChoice, setProjectChoice] = useState("");
  const [memoryText, setMemoryText] = useState("");
  const [memoryProject, setMemoryProject] = useState("");
  const [memoryQuery, setMemoryQuery] = useState("");
  const [memoryTab, setMemoryTab] = useState<"mine" | "project" | "chat" | "transfer">("mine");
  const memoryScope = memoryTab === "project" ? "project" : "global";
  const [researchText, setResearchText] = useState("");
  const [researchDepth, setResearchDepth] = useState<"auto" | "quick" | "deep">("auto");
  const [researchBand, setResearchBand] = useState<"search" | "saved" | "files">("search");
  const [researchNote, setResearchNote] = useState<string | null>(null);
  const [lookupQuery, setLookupQuery] = useState("");
  const [chatProjectId, setChatProjectId] = useState<string | null>(null);
  const [imageAllowance, setImageAllowance] = useState<{ dailyCap: number; remaining: number; unconfirmed: number; resetAt: string } | null>(null);
  const [allowanceError, setAllowanceError] = useState("");
  useEffect(() => {
    if (view !== "activity") return;
    const controller = new AbortController();
    const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) ?? "";
    const token = getBearerToken();
    setImageAllowance(null);
    setAllowanceError("");
    void fetch(prefix + "/api/mind/media/generate", { credentials: "include", cache: "no-store", signal: controller.signal,
      headers: token ? { authorization: "Bearer " + token } : {},
    }).then(async (response) => {
      const body = await response.json();
      if (!response.ok || !body.ok) throw new Error(body.error || "Image allowance unavailable.");
      if (!controller.signal.aborted) setImageAllowance(body);
    }).catch((error) => {
      if (!controller.signal.aborted) setAllowanceError(error instanceof Error ? error.message : "Image allowance unavailable.");
    });
    return () => controller.abort();
  }, [view, draftOwner]);
  const [activityQuery, setActivityQuery] = useState("");
  const [openFileId, setOpenFileId] = useState<string | null>(null);
  const [shareProjectId, setShareProjectId] = useState<string | null>(null);
  const [shareBotId, setShareBotId] = useState<string | null>(null);
  const [libraryBand, setLibraryBand] = useState<"files" | "preview" | "media">("files");
  const [showArchived, setShowArchived] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [noteMenu, setNoteMenu] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [armMemory, setArmMemory] = useState<string | null>(null);
  const [projectName, setProjectName] = useState("");
  const [projectAbout, setProjectAbout] = useState("");
  const [projectOpen, setProjectOpen] = useState(false);
  const [spacesModalOpen, setSpacesModalOpen] = useState(false);
  const [spacesFilter, setSpacesFilter] = useState("");
  const [includeOpenFilesInContext, setIncludeOpenFilesInContext] = useState(false);
  const [motionPillMode, setMotionPillMode] = useState<"smooth" | "reduced">("smooth");
  const [includeTemporary, setIncludeTemporary] = useState(false);
  const [importPreview, setImportPreview] = useState<{ workspace: Workspace; name: string; memoryOnly: boolean } | null>(null);
  const messagePreview = importPreview ? archiveMessagePreview(ws, importPreview.workspace) : null;
  const importCounts = importPreview ? ([
    ["chats", "Chats"], ["memories", "Notes"], ["projects", "Projects"], ["files", "Files"], ["agents", "Bots"], ["runs", "Runs"], ["schedules", "Schedules"],
  ] as const).map(([key, label]) => {
    const current = new Set(ws[key].map((item) => item.id));
    const incoming = importPreview.workspace[key];
    return { label, current: current.size, incoming: incoming.length, overlap: incoming.filter((item) => current.has(item.id)).length };
  }) : [];
  const [restoreMemoryPreferences, setRestoreMemoryPreferences] = useState(false);
  const [archiveCategories, setArchiveCategories] = useState<ArchiveCategory[]>([...ARCHIVE_CATEGORIES]);
  const importReview = useMemo(() => importPreview
    ? archiveReview(ws, selectArchiveCategories(importPreview.workspace, archiveCategories))
    : null, [ws, importPreview, archiveCategories]);
  const [importChecking, setImportChecking] = useState(false);
  const [importStatus, setImportStatus] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [staged, setStaged, setStagedInScope] = useComposerDraft<Staged | null>(draftScope, "file", null, persistDraft);
  const [pendingImages, setPendingImages, setImagesInScope] = useComposerDraft<ImageAttachment[]>(draftScope, "images", EMPTY_DRAFT_IMAGES, persistDraft);
  const pendingImagesRef = useRef(pendingImages);
  pendingImagesRef.current = pendingImages;
  const [excerpt, setExcerpt] = useState<{ scope: string; file: Staged; limit: number } | null>(null);
  const excerptRef = useRef<HTMLTextAreaElement>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cloudPickerOpen, setCloudPickerOpen] = useState(false);
  const cloudDestination = useRef<{ owner: string | null; kind: "chat" | "library"; projectId: string | null; scope: string } | null>(null);
  function openCloudPicker(kind: "chat" | "library" = "chat") {
    cloudDestination.current = { owner: draftOwner, kind, projectId: kind === "library" ? libraryProjectId : null, scope: draftScope };
    setCloudPickerOpen(true);
  }
  const [driveConnected, setDriveConnected] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [contextOpen, setContextOpen] = chromeMenus.bind("context");
  const [toolsOpen, setToolsOpen] = chromeMenus.bind("tools");
  const [accountOpen, setAccountOpen] = chromeMenus.bind("account");
  const accountLabel = account?.isDevFallback ? "Local workspace" : account?.displayName || account?.primaryEmail || "Guest";
  const [bellOpen, setBellOpen] = chromeMenus.bind("notifications");
  type ChromeMenu = "palette" | "bell" | "account" | "controls" | "nav";
  const closeMenus = useCallback((keep?: ChromeMenu) => {
    if (keep !== "palette") setPaletteOpen(false);
    if (keep !== "bell") setBellOpen(false);
    if (keep !== "account") setAccountOpen(false);
    if (keep !== "controls") setControlsOpen(false);
    if (keep !== "nav") setNavMoreOpen(false);
    document.querySelectorAll("details.composer-more[open]").forEach((node) => node.removeAttribute("open"));
    setContextOpen(false);
    setToolsOpen(false);
    setNavOpen(false);
  }, [setPaletteOpen, setBellOpen, setAccountOpen, setControlsOpen, setNavMoreOpen, setContextOpen, setToolsOpen, setNavOpen]);
  useEffect(() => {
    if (window.location.hash !== "#alerts") return;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    setBellOpen(true);
  }, [setBellOpen]);
  const { notifications, unreadNoticeCount, notificationPreferences, readNotices, dismissedNotices,
    browserNotices, markNotices, markNoticesRead, changeNotificationPreferences, notificationSyncError } =
    useWorkspaceInbox(ws, researchHistory, preferenceStorage, setNotice, account?.isDevFallback ? null : account?.id ?? null, bellOpen);

  const [now, setNow] = useState<Date | null>(null);
  const greet = now ? greeting(now) : "Welcome";
  const [speaking, setSpeaking] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);

  useEffect(() => {
    if (ws.halted) {
      cueRef.current.clear();
      setAvatarPresence("offline");
      return;
    }
    if (speaking) return;
    const live = readAvatarSession().presence;
    if (live === "processing" || live === "speaking" || live === "interrupted" || live === "error") return;
    const waiting = ws.runs.some((run) => run.state === "waiting_approval");
    const executing = ws.runs.some((run) => run.state === "running");
    if (voiceListening) {
      setAvatarPresence("listening");
      return;
    }
    if (waiting) {
      setAvatarPresence("waiting_approval");
      return;
    }
    if (executing) {
      setAvatarPresence("executing");
      return;
    }
    if (live === "listening" || live === "offline" || live === "waiting_approval" || live === "executing") {
      setAvatarPresence("idle");
    }
  }, [ws.halted, ws.runs, voiceListening, speaking]);

  useEffect(() => {
    if (statusSignedIn !== true) return;
    let canceled = false;
    void fetch("/api/mind/media/cloud/status", { credentials: "include" })
      .then((response) => response.json())
      .then((body: { sources?: { state?: string }[] }) => {
        if (canceled) return;
        setDriveConnected(Boolean(body.sources?.some((row) => row.state === "connected")));
      })
      .catch(() => {
        if (!canceled) setDriveConnected(false);
      });
    return () => {
      canceled = true;
    };
  }, [statusSignedIn]);

  useEffect(() => {
    // Single store: hydrate from localStorage once; every badge reads the same snapshot.
    const storage = preferenceStorage;
    hydrateVoiceModeStore(storage);
    const choice = readStoredVoiceChoice(storage);
    voiceChoiceRef.current = choice;
    setVoiceChoice(choice);
  }, [preferenceStorage]);

  useEffect(() => {
    if (!ready || typeof window === "undefined") return;
    const known = Object.keys(TITLES);
    const applyLocation = () => {
      const params = new URLSearchParams(window.location.search);
      if (params.get("mode") === "agent" && params.get("agentId")) {
        setInitialLocationResolved(true);
        return;
      }
      applyingLocation.current = true;
      locationHistory.current = "push";
      const resolved = resolveShare(window.location.search, wsRef.current, known);
      setViewState((["section", "pane", "chat", "project", "file", "bot", "agentId"].some(key => params.has(key)) ? resolved.view : readInterface(preferenceStorage).defaultLandingPage) as View);
      if (resolved.view === "build") setWorkTarget(workLocation(window.location.search));
      setSettingsPane(settingsPaneFromSearch(window.location.search));
      if (params.get("resume") === "speak") {
        setSpeakStageOpen(true);
        const url = new URL(window.location.href);
        url.searchParams.delete("resume");
        window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
      }
      setActiveId(resolved.chatId);
      setShareProjectId(resolved.projectId);
      setShareBotId(resolved.botId);
      if (resolved.fileId) {
        setOpenFileId(resolved.fileId);
        setLibraryBand("preview");
        setLibraryProjectId(null);
      } else {
        setOpenFileId(null);
        if (resolved.view === "files") setLibraryBand("files");
      }
      if (resolved.focusId) setCardFocus({ id: resolved.focusId });
      if (resolved.missing.length) setNotice(shareMissLabel(resolved.missing));
      else if (resolved.botArchived) setNotice("That bot is archived on this device. Its history was kept.");
      setInitialLocationResolved(true);
      requestAnimationFrame(() => {
        applyingLocation.current = false;
      });
    };
    applyLocation();
    window.addEventListener("popstate", applyLocation);
    return () => window.removeEventListener("popstate", applyLocation);
  }, [ready]);

  useEffect(() => {
    if (!ready || applyingLocation.current || typeof window === "undefined") return;
    const nextWrite = shareWriteForView(view, {
      chat: activeId,
      project: shareProjectId,
      file: openFileId,
      bot: shareBotId,
    });
    if (shareWriteDropsMissing(window.location.search, nextWrite, wsRef.current, Object.keys(TITLES))) {
      locationHistory.current = "push";
      return;
    }
    const search = writeShareSearch(window.location.search, { ...nextWrite, pane: settingsPane, workProject: workTarget.projectId, workRun: workTarget.runId }, Object.keys(TITLES));
    if (sameShareLocation(window.location.pathname, window.location.hash, window.location.search, search)) {
      locationHistory.current = "push";
      return;
    }
    const next = window.location.pathname + search + window.location.hash;
    const mode = locationHistory.current;
    locationHistory.current = "push";
    if (mode === "replace") router.history.replace(next);
    else router.history.push(next);
  }, [ready, view, settingsPane, activeId, shareProjectId, openFileId, shareBotId, router, workTarget]);

  const personaHandoffDone = useRef(false);
  useEffect(() => {
    if (!ready || personaHandoffDone.current || typeof window === "undefined") return;
    const ownerId = account?.id;
    if (!ownerId) return;
    const pending = readHandoff(preferenceStorage, ownerId, Date.now());
    const selection = pending.handoff?.selection ?? null;
    const params = new URLSearchParams(window.location.search);
    const agentId = selection?.agentId || params.get("agentId");
    if (!agentId || (params.get("mode") !== "agent" && !selection)) return;
    personaHandoffDone.current = true;
    const source = wsRef.current;
    const handoff = applyPersonaHandoff(source, selection, agentId, pending.handoff?.agent);
    const agent = handoff.agent;
    clearPersonaSelection(preferenceStorage, ownerId);
    const url = new URL(window.location.href);
    url.searchParams.delete("mode");
    url.searchParams.delete("agentId");
    router.history.replace(url.pathname + url.search + url.hash);
    if (!agent) {
      setNotice("That persona was not found on this device. Nothing was opened.");
      return;
    }
    const base = handoff.ws;
    const opened = openBotChat(base, agent.id);
    if (!opened) return;
    if (opened.ws !== source) setWs(current => {
      if (current === source) return opened.ws;
      const latest = applyPersonaHandoff(current, selection, agentId, pending.handoff?.agent);
      if (!latest.agent || latest.agent.version !== agent.version || current.deletedChatIds?.includes(opened.chat.id)) return current;
      if (latest.ws.chats.some(chat => chat.id === opened.chat.id)) return latest.ws;
      return { ...latest.ws, chats: [opened.chat, ...latest.ws.chats] };
    });
    setActiveId(opened.chat.id);
    setView("chat");
    setNotice(`${agent.name} is open in Chat.`);
  }, [ready, ws, setWs, account?.id, preferenceStorage, router.history]);

  useEffect(() => {
    const storage = preferenceStorage;
    setComposerEffort(loadComposerEffort(storage));
  }, [preferenceStorage]);

  useEffect(() => {
    voiceModeRef.current = voiceMode;
  }, [voiceMode]);

  useEffect(() => {
    if (dictation.phase !== "recording") {
      setDictationElapsed(0);
      return;
    }
    const started = Date.now();
    setDictationElapsed(0);
    const id = window.setInterval(() => {
      setDictationElapsed(Math.floor((Date.now() - started) / 1000));
    }, 250);
    return () => window.clearInterval(id);
  }, [dictation.phase]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== accountPreferenceKey(account?.id ?? null, "amcos.voice.choice.v1")) return;
      const next = readStoredVoiceChoice(preferenceStorage);
      voiceChoiceRef.current = next;
      setVoiceChoice(next);
      voiceSession.current?.setVoice(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [account?.id, preferenceStorage]);

  useEffect(() => {
    const devices = typeof navigator !== "undefined" ? navigator.mediaDevices : null;
    if (!devices || typeof devices.addEventListener !== "function") return;
    const onDeviceChange = () => {
      const session = voiceSession.current;
      if (!session?.isCapturing) return;
      // Mic unplugged / device change while listening — stop cleanly, no stuck Listening.
      const stopped = sessionCallbacksRef.current.stopVoiceSession() !== false;
      const message = stopped ? "The microphone changed or was removed. Voice stop was requested; device shutdown is not independently confirmed." : "The microphone changed or was removed. Voice shutdown could not be confirmed; check the device.";
      setError(message); setNotice(message);
    };
    devices.addEventListener("devicechange", onDeviceChange);
    return () => devices.removeEventListener("devicechange", onDeviceChange);
  }, []);

  function applyVoiceMode(next: VoiceRoutingMode) {
    const storage = preferenceStorage;
    const previous = voiceModeRef.current;
    // commitVoiceMode persists; setVoiceModeStore keeps every badge on the same value.
    const committed = setVoiceModeStore(commitVoiceMode(next, storage), storage);
    voiceModeRef.current = committed;
    if (shouldClearLiveTranscriptOnModeSwitch(previous, committed)) {
      setVoiceLiveTranscript("");
    }
  }

  function applyVoiceChoice(next: XaiBuiltinVoice) {
    const storage = preferenceStorage;
    const committed = writeStoredVoiceChoice(next, storage);
    voiceChoiceRef.current = committed;
    setVoiceChoice(committed);
    voiceSession.current?.setVoice(committed);
  }

  function chooseComposerEffort(mode: ComposerModeId) {
    const storage = preferenceStorage;
    saveComposerEffort(storage, mode);
    setComposerEffort(mode);
    const resolved = resolveSendPath(mode);
    if (resolved.notice) setNotice(resolved.notice);
    if (mode === "orchestrator" && !consultModules.some((item) => item.id === consultModel && item.connected)) {
      const preferred = consultModules.find((item) => item.id === providerChoice && item.connected)
        ?? consultModules.find((item) => item.connected);
      if (preferred) chooseConsultModel(preferred.id);
    }
    const tier = effortModelTier(mode);
    if (tier) {
      setLogicRoute(null);
      setGrokModel(null);
      setModelTier(tier);
      if (active?.botProvider || active?.botTier) setWs(prev => ({ ...prev, chats: prev.chats.map(chat => chat.id === active.id ? { ...chat, botTier: tier, botExactModel: undefined } : chat) }));
    }
    applyVoiceMode(mode === "orchestrator" ? "orchestrator" : "direct");
    if (mode === "build") setView("build");
  }

  const consultModules = useMemo<ConsultModule[]>(() => [
    ...builtinModules({
      grokConfigured,
      providers: liveProviders,
      openrouterModel: providerModels.openrouter,
      localRunnerUrl: typeof localStorage === "undefined" ? undefined : preferenceStorage.getItem("amcos.ollama.base") ?? undefined,
      localRunner: typeof localStorage !== "undefined" && Boolean(preferenceStorage.getItem("amcos.ollama.base")?.trim()),
    }),
    ...customModules(customAiProviders),
  ], [grokConfigured, liveProviders, customAiProviders, providerModels.openrouter, preferenceStorage]);

  useEffect(() => {
    const storage = preferenceStorage;
    let stored = "";
    try { stored = storage.getItem(CONSULT_MODEL_KEY)?.trim() ?? ""; } catch { stored = ""; }
    setConsultModel((current) => {
      if (stored) return stored;
      if (consultModules.some((item) => item.id === current)) return current;
      return loadConsultModel(storage, consultModules);
    });
    if (stored && !consultModules.some((item) => item.id === stored)) {
      setNotice("That model is not connected. Nothing was sent. Another model was not substituted.");
    } else {
      setNotice((current) => current === "That model is not connected. Nothing was sent. Another model was not substituted." ? null : current);
    }
  }, [consultModules, preferenceStorage]);

  function toggleConsultHelper(id: string) {
    const next = consultHelpers.includes(id) ? consultHelpers.filter((value) => value !== id) : [...consultHelpers, id].slice(0, 8);
    try { preferenceStorage.setItem("amcos.consult.helpers.v1", JSON.stringify(next)); setConsultHelpers(next); }
    catch { setError("The helper selection could not be saved. The previous selection remains active."); }
  }

  function chooseConsultModel(id: string) {
    const storage = preferenceStorage;
    saveConsultModel(storage, id);
    setConsultModel(id);
  }

  function chooseModelTier(tier: ModelTier) {
    selectProviderInChat("grok", tier);
    setGrokModel(null);
    setModelTier(tier);
    const effort = effortForModelTier(tier);
    if (effort) {
      saveComposerEffort(preferenceStorage, effort);
      setComposerEffort(effort);
    }
  }

  function selectProviderInChat(id: string, tier?: ModelTier) {
    if (id !== providerChoice && failure?.target === "provider") clearFailure();
    if (composerEffort === "orchestrator" || composerEffort === "build") chooseComposerEffort("auto");
    chooseRoutingMode("A");
    if (active?.agentId || active?.botProvider || active?.botTier) {
      // This conversation follows the explicit selection. Other bot threads keep their defaults.
      setWs((prev) => ({
        ...prev,
        chats: prev.chats.map((chat) => chat.id === active.id ? { ...chat, botProvider: id, botTier: tier ?? chat.botTier ?? modelTier } : chat),
      }));
    } else {
      setLogicRoute(isLogicRouteId(id) ? id : null);
      setProviderChoice(id);
    }
    setView("chat");
    setControlsOpen(false);
    setNavOpen(false);
  }

  function chooseRoutingMode(mode: RoutingMode) {
    const storage = preferenceStorage;
    writeRoutingMode(storage, mode);
    setRoutingMode(mode);
  }

  function toggleRoutingSeat(id: LogicRouteId) {
    setRoutingPanel((current) => {
      const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
      writeRoutingPanel(preferenceStorage, next);
      return next;
    });
  }

  useEffect(() => {
    try {
      setRatings(readRatings(localStorage, ratingOwner));
    } catch {
      setRatings([]);
    }
  }, [ratingOwner]);

  function rateReply(messageId: string, score: 1 | 2 | 3 | 4 | 5, model: string | null) {
    const reply = active?.messages.find((item) => item.id === messageId);
    if (!reply || active?.temporary) return;
    try {
      const next = saveRating(localStorage, {
        messageId, score, model, provider: reply.provider, mode: reply.routingMode ?? null, at: new Date().toISOString(),
      }, ratingOwner);
      setRatings(next);
    } catch {
      setNotice("The browser could not save this rating.");
    }
  }

  function interruptSpeakPlayback() {
    let browserAbortFailed = false; try { browserPlaybackAbort.current?.abort(); browserPlaybackAbort.current = null; } catch { browserAbortFailed = true; }
    const stopped = interruptMessageSpeak({
      sharedAudio: sharedAudioOutput,
      abortSpeak: speakAbortRef.current,
      speechSynthesis: typeof window !== "undefined" ? window.speechSynthesis : null,
    }) && !browserAbortFailed;
    if (stopped) speakAbortRef.current = null;
    setSpeakingMessageId(null);
    setSpeaking(false);
    setAvatarPresence("interrupted"); if (!stopped) setNotice("Audio shutdown could not be confirmed. Check your device audio before continuing."); return stopped;
  }

  useEffect(() => {
    const releaseVoice = () => {
      let failed = false;
      try { if (sessionCallbacksRef.current.stopVoiceSession() === false) failed = true; } catch { failed = true; }
      try { if (sessionCallbacksRef.current.cancelDictation(false) === false) failed = true; } catch { failed = true; }
      try { if (!stopServerDictation()) failed = true; } catch { failed = true; }
      if (failed) { sessionCallbacksRef.current.pageStopFailed = true; setNotice("Voice shutdown could not be confirmed. Check microphone and audio before continuing."); }
      overlayOpenRef.current = false; setVoiceOverlayOpen(false); setOverlayPhase("idle");
    };
    const claimOneVoice = () => {
      browserPlaybackAbort.current?.abort();
      window.speechSynthesis?.cancel();
      voiceSession.current?.interruptPlayback();
      interruptMessageSpeak({
        sharedAudio: sharedAudioOutput,
        abortSpeak: speakAbortRef.current,
        speechSynthesis: window.speechSynthesis,
      });
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden" && document.documentElement.dataset.speakPopout !== "true") releaseVoice();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", releaseVoice);
    window.addEventListener("adrian-one-voice", claimOneVoice);
    const liftKeyboard = () => {
      const viewport = window.visualViewport;
      const inset = viewport ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
      document.documentElement.style.setProperty("--kb", `${Math.round(inset)}px`);
    };
    liftKeyboard();
    window.visualViewport?.addEventListener("resize", liftKeyboard);
    window.visualViewport?.addEventListener("scroll", liftKeyboard);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", releaseVoice);
      window.removeEventListener("adrian-one-voice", claimOneVoice);
      window.visualViewport?.removeEventListener("resize", liftKeyboard);
      window.visualViewport?.removeEventListener("scroll", liftKeyboard);
      releaseVoice();
    };
  }, []);

  const [reaBusy, setReaBusy] = useState(false);
  const [reaReport, setReaReport] = useState<string | null>(null);
  const [notion, setNotion] = useState<{ state: "unconfigured" | "disconnected" | "connected"; detail: string } | null>(null);
  const [notionQuery, setNotionQuery] = useState("");
  const notionEpoch = useRef(0);
  const notionSearchRequest = useRef({ settings: 0, picker: 0 });
  const searchIssue = notionSearchIssue(ws.audit);
  const [notionSelection, setNotionSelection] = useState<{ chat: Chat; text: string; workspaceId: string; pages: NotionPage[]; cursor: string | null } | null>(null);
  const [notionPreview, setNotionPreview] = useState<{ owner: string | null; chatId: string; text: string } | null>(null);
  useEffect(() => {
    notionEpoch.current++;
    setNotionSelection(null);
    setNotionPreview(null);
    setNotionQuery(""); setNotionPages([]); setNotionNote(null);
  }, [draftOwner]);
  useEffect(() => {
    setNotion(null);
    if (!ready) return;
    let active = true, request = 0;
    const load = (report = true) => {
      const epoch = notionEpoch.current, sequence = ++request;
      const current = () => active && epoch === notionEpoch.current && sequence === request && turnOwner.current === draftOwner;
      void notionStatus().then((status) => { if (current()) setNotion((previous) => current() ? previous ?? status : previous); }).catch((caught) => {
        if (!current()) return;
        const text = caught instanceof Error ? `${caught.name} ${caught.message}` : String(caught ?? "");
        if (/unauthorized|sign in/i.test(text)) { setNotion((previous) => current() ? previous ?? { state: "disconnected", detail: "Sign in is required. Notion is not connected until you sign in." } : previous); return; }
        if (report) reportFailureRef.current("Notion status could not be read. Its connection state is unknown.", "notion_status_failed", "notion:status", () => { if (current()) load(false); });
      });
    };
    load();
    return () => { active = false; request++; };
  }, [ready, draftOwner]);
  useEffect(() => { dismissNotionSelection(); setNotionPreview(null); }, [activeId, view]);
  function dismissNotionSelection() {
    notionSearchRequest.current.picker++;
    setNotionSelection(null);
  }
  const [notionPages, setNotionPages] = useState<{ id: string; title: string; url: string }[]>([]);
  const [notionNote, setNotionNote] = useState<string | null>(null);
  const [mcpServers, setMcpServers] = useState<SavedMcpServer[]>([]);
  const [imagineModel, setImagineModel] = useState<GrokImagineModel>("grok-imagine-image");
  const discovered = discoveredCapabilities({
    models: customAiProviders,
    mcp: mcpServers,
    services: [
      { id: "notion", label: "Notion", connected: notion?.state === "connected" },
      { id: "drive", label: "Google Drive", connected: driveConnected },
      { id: "social", label: "Adrian Social", connected: false, opensWorkspace: true },
      { id: "gpt-wrapper", label: "GPT wrapper", connected: false, opensWorkspace: true },
    ],
  });
  const catalogModels = discovered.filter((item) => item.usable).map((item) => ({ id: item.id, label: item.label }));
  const [mcpRegistry, setMcpRegistry] = useState<{ id: string; label: string; kind: string; enabled: boolean }[]>([]);
  const [mcpRegistryListState, setMcpRegistryListState] = useState<McpListState>({ status: "loading" });
  const [mcpSavedListState, setMcpSavedListState] = useState<McpListState>({ status: "loading" });
  const mcpRegistryRetryRef = useRef<(() => void) | null>(null);
  const mcpSavedRetryRef = useRef<(() => void) | null>(null);
  const mcpRegistryGeneration = useRef(0);
  const mcpSavedGeneration = useRef(0);
  const mcpOwnerActive = useRef(false);
  const mcpReloadListsRef = useRef<(() => void) | null>(null);
  const mcpMutationInFlight = useRef(false);
  const mcpMutationGeneration = useRef(0);
  const [mcpMutationBusy, setMcpMutationBusy] = useState(false);
  const [toolResultStatus, setToolResultStatus] = useState<"idle" | "running" | "ok" | "error">("idle");
  const [mcpLabel, setMcpLabel] = useState("");
  const [mcpUrl, setMcpUrl] = useState("");
  const [mcpToken, setMcpToken] = useState("");
  const [skillQuery, setSkillQuery] = useState("");
  const [skillInventory, setSkillInventory] = useState<string[]>([]);
  const [skillInventoryStatus, setSkillInventoryStatus] = useState("");
  const [skillRefreshNonce, setSkillRefreshNonce] = useState(0);
  const [skillBand, setSkillBand] = useState<"device" | "installed" | "missing">("device");
  const [enabledSkills, setEnabledSkills] = useState<Record<string, boolean>>({});
  const [skillNoteQuery, setSkillNoteQuery] = useState("");
  const [skillResult, setSkillResult] = useState<{ id: string; text: string; receipt: SkillReceipt } | null>(null);
  const [skillStorageError, setSkillStorageError] = useState("");
  const visibleSkillCatalog = accountSkillCatalog(preferenceStorage);
  const visibleSkills = visibleSkillCatalog.filter((skill) => {
    const inGroup = skillBand === "device" ? skill.kind === "built-in" : skillBand === "installed" ? skill.kind === "installed" : skill.kind === "not-installed";
    return inGroup && `${skill.name} ${skill.description}`.toLocaleLowerCase().includes(skillQuery.trim().toLocaleLowerCase());
  });
  useEffect(() => {
    const refresh = () => setSkillRefreshNonce((current) => current + 1);
    window.addEventListener("adrian-skills-changed", refresh);
    window.addEventListener("storage", refresh);
    return () => { window.removeEventListener("adrian-skills-changed", refresh); window.removeEventListener("storage", refresh); };
  }, []);
  const searchRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const inspectFileRef = useRef<HTMLInputElement>(null);
  const [stopSync, setStopSync] = useState<{ owner: string | null; state: "idle" | "pending" | "confirmed" | "unconfirmed"; detail: string }>({ owner: null, state: "idle", detail: "" });
  const stopSyncFlight = useRef<{ owner: string | null; on: boolean; restop?: boolean } | null>(null);
  const stopConfirmed = stopSync.owner === turnOwner.current && stopSync.state === "confirmed";
  const clearedStop = useRef(false);
  const counts = requirementCounts();
  const active = ws.chats.find((chat) => chat.id === activeId) ?? null;
  useEffect(() => { prioritizeChatMedia(activeId); }, [activeId, prioritizeChatMedia]);
  const followupPrivate = active?.temporary ?? temporary;

  const providerOptions = [
    ...providerChoicesWithKeys(grokConfigured, null, liveProviders),
    ...consultModules.filter((item) => item.id === "nemotron" || item.id === "ollama")
      .map((item) => ({ id: item.id, label: item.label, enabled: item.connected, reason: "Sending checks runner availability." })),
    ...discovered.map((item) => ({ id: item.id, label: item.label, enabled: item.usable, reason: item.reason })),
  ].map((option) => {
    const catalog = catalogForProvider(environmentCatalogs, option.id);
    const selectedModel = option.id === "grok" ? grokModel : providerModels[option.id];
    const label = option.id === "openrouter" && selectedModel ? `OpenRouter · ${selectedModel}` : option.label;
    if (catalog && option.id === "grok" && !selectedModel) {
      const automatic = tierCatalog.find(row => row.id === "Auto");
      return automatic && !["catalogued", "unverified"].includes(automatic.availability)
        ? { ...option, enabled: false, reason: automatic.note } : { ...option, label };
    }
    if (!catalog || !selectedModel) return label === option.label ? option : { ...option, label };
    const readiness = environmentModelReadiness(catalog, selectedModel);
    return readiness.ok
      ? { ...option, label, reason: `${option.reason} ${readiness.availability === "catalogued" ? "Model is listed; inference is not verified." : "Model availability is unverified."}` }
      : { ...option, label, enabled: false, reason: readiness.error };
  });
  const effectiveRoute = routeForBotChat(active, { provider: providerChoice, modelTier });
  const effectiveProvider = effectiveRoute.fromBot ? effectiveRoute.provider : logicRoute ?? effectiveRoute.provider;
  const { researchFreeOnly, directControlsModelLabel, controlsModelLabel } = resolveActiveModelDisplay({
    mode: composerEffort, consultModules, consultModel, effectiveProvider, grokModel,
    modelTier: effectiveRoute.modelTier, providerOptions, logicRoutes, providerModels,
  });
  const currentFreeOnly = useRef(researchFreeOnly);
  currentFreeOnly.current = researchFreeOnly;
  useEffect(() => {
    if (!researchFreeOnly) return;
    if (listenMintAbortRef.current || voiceSession.current) sessionCallbacksRef.current.stopVoiceSession();
    if (speakAbortRef.current) interruptSpeakPlayback();
  }, [researchFreeOnly]);
  const currentVoiceStages = loadVoiceStages(preferenceStorage);
  const speakRouting = buildSpeakModelRouting({
    logicRoutes, providerOptions, catalogs: environmentCatalogs, effectiveProvider,
    modelTier: effectiveRoute.modelTier, grokModel, providerModels, voiceStages: currentVoiceStages,
    grokConfigured, liveProviders, customProviders: customAiProviders, freeOnly: researchFreeOnly,
  });
  const { modelChoices: speakModelChoices, selectedModel: speakSelectedModel,
    inputLabel: voiceInputLabel, outputLabel: voiceOutputLabel } = speakRouting;
  const storedBytes = useMemo(() => view === "settings" && settingsPane === "data" ? new Blob([JSON.stringify(ws)]).size : 0, [view, settingsPane, ws]);

  useEffect(() => {
    if (!focusAuditId || view !== "activity") return;
    if (!ws.audit.some((item) => item.id === focusAuditId)) { setNotice("This event is no longer in the retained activity history."); return; }
    const node = document.getElementById(`audit-${focusAuditId}`);
    node?.scrollIntoView({ block: "nearest", behavior: document.documentElement.dataset.adrianMotion === "reduce" ? "instant" : "smooth" });
  }, [focusAuditId, view, ws.audit]);

  useEffect(() => {
    if (navMoreOpen) {
      setNavMoreHold(true);
      return;
    }
    const id = window.setTimeout(() => setNavMoreHold(false), 150);
    return () => window.clearTimeout(id);
  }, [navMoreOpen]);
  useEffect(() => {
    if (view !== "skills") return;
    const controller = new AbortController();
    const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) ?? "";
    setSkillInventoryStatus("Reading skill directory…");
    const bearer = getBearerToken();
    void fetch(prefix + "/api/mind/skills", { credentials: "include", cache: "no-store", signal: controller.signal,
      headers: bearer ? { authorization: "Bearer " + bearer } : {},
    }).then(async (response) => {
      const body = await response.json() as { skills?: string[]; error?: string };
      if (!response.ok || !Array.isArray(body.skills)) throw new Error(body.error || "Could not read skill directory.");
      if (controller.signal.aborted) return;
      setSkillInventory(body.skills);
      setSkillInventoryStatus(body.skills.length + " instruction sets found on the server.");
    }).catch((error) => {
      if (!controller.signal.aborted) setSkillInventoryStatus(error instanceof Error ? error.message : "Skill refresh failed.");
    });
    return () => controller.abort();
  }, [view, skillRefreshNonce]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport || (view !== "chat" && view !== "command")) return;
    const root = document.documentElement;
    function resetViewport() {
      root.style.removeProperty("--mind-visible-height");
      root.style.removeProperty("--mind-visible-top");
      previousHeight = ""; previousTop = "";
    }
    let viewportFrame: number | null = null;
    let previousHeight = "", previousTop = "";
    function fitViewport() {
      if (!viewport || viewport.scale !== 1) {
        resetViewport();
        return;
      }
      const height = `${Math.round(viewport.height)}px`, top = `${Math.max(0, Math.round(viewport.offsetTop))}px`;
      if (height !== previousHeight) root.style.setProperty("--mind-visible-height", height);
      if (top !== previousTop) root.style.setProperty("--mind-visible-top", top);
      previousHeight = height; previousTop = top;
    }
    function scheduleViewport() { if (viewportFrame === null) viewportFrame = requestAnimationFrame(() => { viewportFrame = null; fitViewport(); }); }
    fitViewport();
    viewport.addEventListener("resize", scheduleViewport);
    viewport.addEventListener("scroll", scheduleViewport);
    return () => {
      viewport.removeEventListener("resize", scheduleViewport);
      viewport.removeEventListener("scroll", scheduleViewport);
      if (viewportFrame !== null) cancelAnimationFrame(viewportFrame);
      resetViewport();
    };
  }, [view]);

  const timelineRunning = useMemo(() => timelineCounts(toolTimeline).running, [toolTimeline]);
  useEffect(() => {
    if (!timelineRunning || (view !== "chat" && view !== "command")) return;
    setTimelineTickMs(Date.now());
    const id = window.setInterval(() => setTimelineTickMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [timelineRunning, view]);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    mcpOwnerActive.current = true;
    setMcpMutationBusy(false);
    let statusGeneration = 0;
    const loadMindStatus = () => {
      const generation = ++statusGeneration;
      void mindStatus()
      .then((status) => {
        if (!active || generation !== statusGeneration) return;
        if (!Array.isArray(status.environmentCatalogs) || !Array.isArray(status.modelTiers)) {
          throw new Error("The service returned incomplete model status.");
        }
        setGrokConfigured(status.grok === "configured");
        setSearchProvider(status.searchProvider);
        setProviderModels(status.providerModels);
        setEnvironmentCatalogs(status.environmentCatalogs);
        setTierCatalog(status.modelTiers);
        if (status.providers && typeof status.providers === "object") setLiveProviders(status.providers);
        setGrok(status.grok === "configured" ? "Configured" : status.grok === "down" ? "Refused" : "Setup required");
        setStatusSignedIn(status.signedIn === true);
        setDatabaseConfigured(status.databaseBackend === "postgres");
        const mode = databaseMode(status.databaseBackend === "postgres" || status.databaseBackend === "refused" ? status.databaseBackend : "memory");
        setDatabasePill(mode.pill);
        setDatabaseDetail(mode.detail);
        setSystem(status.database);
        setCheckedAt(status.checkedAt);
        if (Array.isArray(status.logicRoutes)) setLogicRoutes(status.logicRoutes);
        if (status.executionHalted && !clearedStop.current) {
          setWs((prev) => (prev.halted ? prev : pushAudit({ ...prev, halted: true }, "emergency_stop", "session", "server already stopped")));
        }
      })
      .catch(() => {
        if (!active || generation !== statusGeneration) return;
        setGrok("Status unavailable");
        setDatabasePill("Unknown");
        setDatabaseDetail("The status check did not finish.");
        setSystem("The status check did not finish.");
        setEnvironmentCatalogs((rows) => rows.map((row) => ({ ...row, state: "unavailable", error: "Model metadata could not be refreshed. The previous selection is preserved." })));
        setTierCatalog((rows) => rows.map((row) => ({ ...row, availability: "unavailable", note: "Model metadata could not be refreshed. Refresh connections before sending." })));
      });
    };
    loadMindStatus();
    window.addEventListener("adrian-model-catalog-changed", loadMindStatus);
    window.addEventListener("focus", loadMindStatus);
    const refreshVisibleMetadata = () => { if (document.visibilityState === "visible") loadMindStatus(); };
    document.addEventListener("visibilitychange", refreshVisibleMetadata);
    const loadMcpLists = () => {
      if (!active) return;
      const loadRegistry = () => {
        if (!active) return;
        const generation = ++mcpRegistryGeneration.current;
        setMcpRegistryListState({ status: "loading" });
        void loadMcpList(() => loadMcpWithHttpFallback(() => mcpRegistryList(), "registry", { bearerToken: getBearerToken() })).then((next) => {
          if (!active || generation !== mcpRegistryGeneration.current) return;
          setMcpRegistryListState(next);
          if (next.status === "ready") {
            setMcpRegistry(next.servers);
            mcpRegistryRetryRef.current = null;
            return;
          }
          setMcpRegistry([]);
          if (next.status !== "error") return;
          const retry = onceListRetry(loadRegistry);
          mcpRegistryRetryRef.current = retry;
          reportFailureRef.current(next.message, next.kind, "mcp:registry", retry);
        });
      };
      const loadSaved = () => {
        if (!active) return;
        const generation = ++mcpSavedGeneration.current;
        setMcpSavedListState({ status: "loading" });
        void loadMcpList(() => loadMcpWithHttpFallback(() => mcpList(), "saved", { bearerToken: getBearerToken() })).then((next) => {
          if (!active || generation !== mcpSavedGeneration.current) return;
          if (next.status === "ready" && next.servers.every(isSavedMcpServer)) {
            setMcpSavedListState(next);
            setMcpServers(next.servers as unknown as SavedMcpServer[]);
            mcpSavedRetryRef.current = null;
            return;
          }
          if (next.status === "ready") {
            const failed = {
              status: "error" as const,
              kind: "network_failure" as const,
              message: `${HONEST_FAILURE_MESSAGES.mcp_list_failed} (response was not JSON)`,
            };
            setMcpSavedListState(failed);
            setMcpServers([]);
            const retry = onceListRetry(loadSaved);
            mcpSavedRetryRef.current = retry;
            reportFailureRef.current(failed.message, failed.kind, "mcp:list", retry);
            return;
          }
          setMcpSavedListState(next);
          setMcpServers([]);
          if (next.status !== "error") return;
          const retry = onceListRetry(loadSaved);
          mcpSavedRetryRef.current = retry;
          reportFailureRef.current(next.message, next.kind, "mcp:list", retry);
        });
      };
      loadRegistry();
      loadSaved();
    };
    mcpReloadListsRef.current = loadMcpLists;
    loadMcpLists();
    try {
      const saved = preferenceStorage.getItem("amcos.skills.v1");
      if (saved !== null) {
        const parsed: unknown = JSON.parse(saved);
        if (isEnabledSkillMap(parsed)) setEnabledSkills(parsed);
        else setSkillStorageError("Saved skill settings are invalid. The original data is preserved; skills use their default enabled state until this is repaired.");
      }
    } catch {
      setSkillStorageError("Skill settings could not be read from browser storage. Existing data was not changed.");
    }
    return () => {
      active = false;
      window.removeEventListener("adrian-model-catalog-changed", loadMindStatus);
      window.removeEventListener("focus", loadMindStatus);
      document.removeEventListener("visibilitychange", refreshVisibleMetadata);
      mcpOwnerActive.current = false;
      mcpRegistryGeneration.current += 1;
      mcpSavedGeneration.current += 1;
      mcpRegistryRetryRef.current = null;
      mcpSavedRetryRef.current = null;
      mcpReloadListsRef.current = null;
      mcpMutationGeneration.current += 1;
      mcpMutationInFlight.current = false;
    };
  }, [ready, setWs, preferenceStorage]);

  useEffect(() => {
    if (statusSignedIn !== true) return;
    let active = true;
    const bearer = getBearerToken();
    void fetch("/api/mind/providers", {
      credentials: "same-origin",
      headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
    }).then(async (response) => {
      if (!response.ok) return;
      const body = await response.json() as { ok?: boolean; providers?: PublicAiProvider[] };
      if (active && body.ok && Array.isArray(body.providers)) setCustomAiProviders(body.providers);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [statusSignedIn]);

  useEffect(() => {
    try {
      const helpers = JSON.parse(preferenceStorage.getItem("amcos.consult.helpers.v1") || "[]");
      setConsultHelpers(Array.isArray(helpers) ? helpers.filter((id): id is string => typeof id === "string").slice(0, 8) : []);
      const stored = readSelection(preferenceStorage);
      setProviderChoice(stored.provider);
      setModelTier(stored.modelTier);
      setGrokModel(stored.grokModel ?? null);
      setLogicRoute(stored.logicRoute);
      const fail = preferenceStorage.getItem("amcos.failover.v1");
      if (fail === "grok" || fail === "none") setFailoverPolicy(fail);
      setRoutingMode(readRoutingMode(preferenceStorage));
      setRoutingPanel(readRoutingPanel(preferenceStorage));

    } catch {
      /* a private browser can refuse storage */
    } finally {
      setSelectionLoaded(true);
    }
  }, [preferenceStorage]);

  useEffect(() => {
    if (!selectionLoaded) return;
    try {
      writeSelection(preferenceStorage, { provider: providerChoice, modelTier, logicRoute, grokModel: grokModel ?? undefined });
      preferenceStorage.setItem("amcos.failover.v1", failoverPolicy);
    } catch {
      /* a private browser can refuse storage */
    }
  }, [selectionLoaded, providerChoice, modelTier, logicRoute, grokModel, failoverPolicy, preferenceStorage]);

  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const id = window.setInterval(tick, 30000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!ready || accountPending || !account?.id) return;
    const step = () => {
      const current = wsRef.current;
      if (current.halted) return;
      const now = new Date().toISOString();
      const due = current.schedules.some((job) => job.enabled && job.nextRunAt <= now);
      const queued = current.runs.some((run) => run.state === "queued" || run.state === "running");
      if (!due && !queued) return;
      const next = tickFleet(runDueSchedules(current, now), { now, workerId: "browser-worker" });
      if (next !== current) setWs(next);
    };
    const id = window.setInterval(step, 15000);
    return () => window.clearInterval(id);
  }, [ready, accountPending, account?.id, setWs]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !(event.target instanceof Element && event.target.closest("dialog[open]")) && !keyboardPathHasOpenDialog(event)) {
        if (speakStageOpenRef.current && !speakMinimized) {
          event.preventDefault();
          setSpeakStageOpen(false);
          if (!overlayOpenRef.current) void listenRef.current({ mode: "stop" });
          return;
        }
        if (overlayOpenRef.current) {
          event.preventDefault();
          closeVoiceOverlayRef.current();
          return;
        }
        if (busy && active && !isEditableKeyboardTarget(event.target, event)) {
          event.preventDefault();
          window.dispatchEvent(new Event("mind:stop-generation"));
          return;
        }
        closeMenus();
        setNavOpen(false);
      }
      if (matchesVoiceToggleShortcut(event) && shouldToggleVoiceShortcut(event, document)) {
        event.preventDefault();
        void listenRef.current({ mode: "toggle" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [speakMinimized, busy, active, closeMenus, setNavOpen, setPaletteOpen]);

  useEffect(() => {
    const hold = createHoldToTalkController({
      start: () => {
        void listenRef.current({ mode: "start" });
      },
      stop: () => {
        const stopped = stopVoiceSession();
        setNotice(stopped ? "Voice capture stop requested. Device shutdown is not independently confirmed." : "Voice shutdown could not be confirmed. Check the microphone and audio.");
      },
      isListening: () =>
        Boolean(
          voiceSession.current?.isOpen ||
            voiceSession.current?.isCapturing ||
            listenMintAbortRef.current,
        ),
    });
    // stopVoiceSession is stable enough via refs; hold controller owns blur/hide.
    const onDown = (event: KeyboardEvent) => hold.onKeyDown(event);
    const onUp = (event: KeyboardEvent) => hold.onKeyUp(event);
    const onBlur = () => hold.onBlurOrHide();
    const onVis = () => {
      if (document.visibilityState === "hidden") hold.onBlurOrHide();
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVis);
      hold.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hold wired once; listenRef/stopVoiceSession use refs
  }, []);

  useEffect(() => {
    setResearchOwner(draftOwner);
    setResearchHistory([]);
    setResearchCitations([]);
    setResearchText("");
    setResearchDepth("auto");
    setResearchNote(null);
    setResearchReportQuestion("");
    setResearchSteps([]);
    if (!draftOwner) return;
    try {
      setResearchHistory(loadResearchReports(localStorage, draftOwner));
    } catch { /* Browser storage is optional. */ }
  }, [draftOwner]);

  useEffect(() => {
    const device = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyOsThemeDataset(theme === "dark" || (theme === "system" && device.matches));
    apply();
    if (theme === "system") device.addEventListener("change", apply);
    try {
      localStorage.setItem("amcos.theme.v1", theme);
    } catch {
      /* a private browser can refuse storage */
    }
    return () => device.removeEventListener("change", apply);
  }, [theme]);

  useEffect(() => {
    applyMotionChoice(document, readMotionChoice(motionChoice, window.matchMedia("(prefers-reduced-motion: reduce)").matches));
  }, [motionChoice]);

  useEffect(() => {
    try {
      setGuide(readFirstSteps(localStorage.getItem(FIRST_STEPS_KEY)));
    } catch {
      /* a private browser can refuse storage */
    }
  }, []);

  const persistGuide = (next: FirstStepsState) => {
    setGuide(next);
    try {
      localStorage.setItem(FIRST_STEPS_KEY, JSON.stringify(next));
    } catch {
      /* a private browser can refuse storage */
    }
  };

  const chooseMotion = (choice: MotionChoice) => {
    setMotionChoice(choice);
    try {
      localStorage.setItem(MOTION_KEY, choice);
    } catch {
      /* a private browser can refuse storage */
    }
    window.dispatchEvent(new Event("amcos-motion"));
  };

  const openGuide = (id: FirstStepId) => {
    if (id === "ask") {
      setView("command");
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>("[data-testid='home-command']")?.focus());
      return;
    }
    if (id === "speak") {
      openSpeakStage();
      return;
    }
    if (id === "settings") {
      setSettingsPane(null);
      setView("settings");
      setNavOpen(false);
      return;
    }
    window.location.assign("/login?next=" + encodeURIComponent(loginReturnPath()));
  };

  const paletteSkills = useMemo(() => accountSkillCatalog(preferenceStorage, enabledSkills), [preferenceStorage, enabledSkills]);
  const buildPaletteIndex = useMemo(() => createPaletteIndexBuilder(), []);
  const paletteChats = useMemo(() => ws.chats.map(chat => ({ ...chat, title: shownChatTitle(chat), humanCode: isIntelligenceThread(chat.customPersonality) })), [ws.chats]);
  const paletteSearchIndex = useMemo(() => buildPaletteIndex({
    projects: ws.projects, chats: paletteChats, memories: ws.memories, files: ws.files, agents: ws.agents, runs: ws.runs,
    skills: paletteSkills, schedules: ws.schedules, activity: ws.audit, research: researchHistory, connections: ws.connections,
    browserSessions: ws.browserSessions, deployments: ws.deployments,
  }), [buildPaletteIndex, paletteChats, ws.projects, ws.memories, ws.files, ws.agents, ws.runs, paletteSkills, ws.schedules, ws.audit, researchHistory, ws.connections, ws.browserSessions, ws.deployments]);
  const hits = useMemo(() => {
    if (!paletteOpen) return [];
    const result = queryPaletteIndex(paletteSearchIndex, deferredQuery);
    return paletteFilter && paletteFilter !== "all" ? result.filter(hit => hit.view === paletteFilter) : result;
  }, [paletteOpen, paletteSearchIndex, deferredQuery, paletteFilter]);


  function openPaletteHit(hit: (typeof hits)[number]) {
    setFocusRunId(hit.view === "runs" && hit.ref ? hit.ref : null);
    if (hit.ref && (hit.view === "agents" || hit.view === "projects" || hit.view === "runs")) {
      const kind = hit.view === "agents" ? "bot" : hit.view === "projects" ? "project" : "run";
      setCardFocus({ id: `${kind}-${hit.ref}` });
    } else setCardFocus(null);
    if ((hit.view === "chat" || hit.view === "code") && hit.ref) {
      setActiveId(hit.ref);
      if (hit.messageId) setCardFocus({ id: "message-" + hit.messageId });
    }
    if (hit.view === "memory" && hit.ref) {
      const note = ws.memories.find((item) => item.id === hit.ref);
      setMemoryTab(note?.scope === "project" ? "project" : note?.scope === "chat" ? "chat" : "mine");
      setMemoryProject(note?.projectId || "");
      setMemoryQuery("");
      setCardFocus({ id: "note-" + hit.ref });
    }
    if (hit.view === "research" && hit.ref) {
      const report = researchHistory.find((row) => row.id === hit.ref);
      if (report) { setActiveResearchId(report.id); setResearchReportQuestion(report.question); setResearchText(report.question); setResearchNote(report.summary); setResearchCitations(report.citations); setResearchSteps(report.steps); setResearchBand("search"); }
    }
    if (hit.view === "activity" && hit.ref) { setFocusAuditId(hit.ref); setActivityQuery(""); }
    if (hit.view === "dashboard" && hit.ref) { const url = new URL(window.location.href); url.searchParams.set("nexusWorld", hit.ref); window.history.pushState(window.history.state, "", url.pathname + url.search + url.hash); window.dispatchEvent(new PopStateEvent("popstate")); }
    if (hit.view === "scheduled" && hit.ref) setCardFocus({ id: `schedule-${hit.ref}` });
    if (hit.view === "projects" && hit.ref) setShareProjectId(hit.ref);
    if (hit.view === "agents" && hit.ref) setShareBotId(hit.ref);
    if (hit.view === "files" && hit.ref) {
      setLibraryProjectId(null);
      setOpenFileId(hit.ref);
      setLibraryBand("preview");
    }
    if (hit.view === "speak") openSpeakStage();
    else if (hit.view === "social") openSocial();
    else if (hit.view === "gpt-wrapper") window.location.assign("/gpt-wrapper");
    else setView(hit.view);
    if (hit.focusId) setCardFocus({ id: hit.focusId });
    setQuery("");
    setPaletteIndex(0);
    setPaletteOpen(false);
    setNavOpen(false);
  }

  function palettePinKind(hit: (typeof hits)[number] | undefined) {
    return !hit?.ref ? null : hit.meta.startsWith("Chat") || hit.meta.startsWith("Intelligence") ? "chat" as const : hit.meta === "Agent" ? "agent" as const : hit.meta === "Project" ? "project" as const : hit.meta.startsWith("File") ? "file" as const : null;
  }
  const selectedHitPinned = Boolean(hits[paletteIndex]?.ref && ws.pins.some((pin) => pin.ref === hits[paletteIndex].ref && pin.kind === palettePinKind(hits[paletteIndex])));
  function pinPaletteHit(hit: (typeof hits)[number] | undefined) {
    if (!hit?.ref) return;
    const kind = palettePinKind(hit);
    if (!kind) return;
    setWs((before) => {
      const after = togglePin(before, kind, hit.ref);
      setNotice(after === before ? `Pin limit reached. ${hit.label} was not added.` : after.pins.some((pin) => pin.kind === kind && pin.ref === hit.ref) ? `Pinned ${hit.label}.` : `Unpinned ${hit.label}.`);
      return after;
    });
  }
  function onPaletteKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (paletteOpen && event.altKey && event.key.toLowerCase() === "p") { event.preventDefault(); pinPaletteHit(hits[paletteIndex]); return; }
    const action = paletteKeyAction({
      key: event.key,
      open: paletteOpen,
      count: hits.length,
      index: paletteIndex,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
    });
    if (action.type === "none") return;
    event.preventDefault();
    if (action.type === "close") {
      setPaletteOpen(false);
      return;
    }
    if (action.type === "move") {
      setPaletteIndex(action.index);
      if (action.index >= paletteLimit) setPaletteLimit(Math.ceil((action.index + 1) / 50) * 50);
      return;
    }
    const hit = hits[action.index];
    if (hit) openPaletteHit(hit);
  }

  function requestProtected(kind: string, id: string, label: string, detail: string, confirm: string, run: () => void) {
    const decision = decide({
      autonomy: active?.autonomy ?? autonomy,
      kind,
      halted: ws.halted,
      approvalToken: null,
      expectedToken: approvalTokenFor(id),
    });
    if (decision.decision === "deny") {
      setError(decision.reason);
      return;
    }
    setPending({ id, kind, label, detail, confirm, run });
  }

  function deleteSavedChats(ids: string[], label: string) {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    requestProtected("delete", `delete-chats:${unique.slice().sort().join(",")}`, label, "Remove these transcripts from this workspace and synchronize their deletion when the server accepts the save. Saved notes, files, quoted copies and previously exported archives remain until separately deleted.", "Approve delete", () => {
      if (draftOwner) {
        for (const chat of wsRef.current.chats.filter(item => unique.includes(item.id))) {
          setQueueInScope(JSON.stringify([draftOwner, chat.id, chat.temporary]), !chat.temporary, previous => {
            for (const row of readCue(previous)) cueRef.current.delete(row.id);
            return EMPTY_CUE;
          });
        }
      }
      setWs((prev) => pushAudit(removeConversations(prev, unique), "delete_chat", unique[0] ?? "chat", unique.length === 1 ? "approved" : `${unique.length} removed`, unique));
      setActiveId((current) => (current && unique.includes(current) ? null : current));
      setNavOpen(false);
    });
  }

  function runConversationAction(action: ConversationAction, ids: string[], extra?: { projectId?: string | null; title?: string }) {
    const targets = wsRef.current.chats.filter((chat) => ids.includes(chat.id));
    if (targets.length === 0) return;
    if (action === "delete") {
      deleteSavedChats(ids, ids.length === 1 ? `Delete “${shownChatTitle(targets[0]!)}”` : `Delete ${targets.length} conversations`);
      return;
    }
    if (action === "share-text") {
      if (!account || account.isDevFallback) { setNotice("Sign in to share conversation text."); return; }
      if (targets.length !== 1 || targets[0].temporary) { setNotice("Choose one saved, non-temporary conversation to share."); return; }
      setActiveId(targets[0].id); setView("settings"); setSettingsPane("data"); setNavOpen(false);
      return;
    }
    if (action === "copy") {
      const text = targets.map((chat) => `${window.location.origin}${window.location.pathname}${conversationSharePath(chat.id, Object.keys(TITLES))}`).join("\n");
      if (!navigator.clipboard) { setNotice(text); return; }
      void navigator.clipboard.writeText(text).then(
        () => setNotice(targets.length === 1 ? "Link copied. It opens this conversation on a device that already has it." : "Links copied. They open on devices that already have these conversations."),
        () => setNotice(text),
      );
      return;
    }
    if (action === "files") {
      setLibraryProjectId(targets.find((chat) => chat.projectId)?.projectId ?? null);
      setLibraryBand("files");
      setView("files");
      setNavOpen(false);
      setNotice(targets.some((chat) => chat.projectId) ? "Library is showing files for that project." : "This conversation has no project files. Library shows every text copy on this device.");
      return;
    }
    if (action === "scheduled") {
      let next = wsRef.current;
      let created = 0;
      for (const chat of targets) {
        const result = scheduleConversation(next, shownChatTitle(chat), chat.id);
        if (result.error) { setError(result.error); return; }
        if (result.created) {
          next = pushAudit(result.ws, "schedule_chat", chat.id, "saved off");
          created++;
        }
      }
      setWs(next);
      setView("scheduled");
      setNavOpen(false);
      setNotice(created ? `${created} schedule(s) saved and off. Choose an agent and turn on when ready.` : "Schedules already saved.");
      return;
    }
    if (action === "pin") {
      const allPinned = targets.every((chat) => wsRef.current.pins.some((pin) => pin.kind === "chat" && pin.ref === chat.id));
      const before = wsRef.current;
      const after = targets.reduce((next, chat) => {
        const isPinned = next.pins.some((pin) => pin.kind === "chat" && pin.ref === chat.id);
        return allPinned || !isPinned ? togglePin(next, "chat", chat.id) : next;
      }, before);
      setWs(after);
      const added = targets.filter((chat) => !before.pins.some((pin) => pin.kind === "chat" && pin.ref === chat.id) && after.pins.some((pin) => pin.kind === "chat" && pin.ref === chat.id));
      const skipped = targets.filter((chat) => !after.pins.some((pin) => pin.kind === "chat" && pin.ref === chat.id));
      const addedText = added.length ? `Pinned ${added.map(shownChatTitle).join(", ")}. ` : "";
      setNotice(allPinned ? "Unpinned." : skipped.length ? `${addedText}Pin limit reached. Skipped ${skipped.map(shownChatTitle).join(", ")}.` : addedText.trim());
      return;
    }
    if (action === "favorite") {
      const favorite = targets.some((chat) => chat.favorite !== true);
      setWs((prev) => pushAudit(applyFavorite(prev, ids, favorite), "favorite_chat", ids[0] ?? "chat", favorite ? "on" : "off"));
      return;
    }
    if (action === "archive") {
      const archived = targets.some((chat) => chat.archived !== true);
      if (archived) for (const chat of targets) holdConversationQueue(chat);
      setWs((prev) => pushAudit(applyArchive(prev, ids, archived), "archive_chat", ids[0] ?? "chat", archived ? "archived" : "restored"));
      if (archived && activeId && ids.includes(activeId)) setActiveId(null);
      return;
    }
    if (action === "project") {
      setWs((prev) => pushAudit(applyProject(prev, ids, extra?.projectId ?? null), "assign_project", ids[0] ?? "chat", extra?.projectId || "cleared"));
      setNotice(extra?.projectId ? "Conversation and its chat notes moved. Existing project files stay in their original project." : "Removed from the project.");
      return;
    }
    if (action === "rename") {
      const next = applyRename(wsRef.current, ids, extra?.title || "");
      if (!next) {
        setError("Name the conversation.");
        return;
      }
      setWs(pushAudit(next, "rename_chat", ids[0] ?? "chat", extra?.title?.trim() || "renamed"));
      return;
    }
    const opened = quoteIntoNewChat(wsRef.current, targets[0]!);
    setWs(pushAudit(opened.ws, "quote_chat", targets[0]!.id, "new task"));
    setActiveId(opened.chatId);
    setView("chat");
    setNavOpen(false);
  }

  function rememberHiddenSettings(next: string[]) {
    setHiddenSettings(next);
    try {
      localStorage.setItem(HIDDEN_SETTINGS_SECTIONS_KEY, JSON.stringify(next));
    } catch {
      /* a private browser can refuse storage */
    }
  }

  useEffect(() => {
    try {
      setHiddenSettings(readHiddenSections(localStorage.getItem(HIDDEN_SETTINGS_SECTIONS_KEY)));
    } catch {
      setHiddenSettings([]);
    }
  }, []);

  function confirmPending() {
    if (!pending || sessionCallbacksRef.current.claimedApprovals.has(pending)) return; sessionCallbacksRef.current.claimedApprovals.add(pending);
    const decision = decide({
      autonomy: active?.autonomy ?? autonomy,
      kind: pending.kind,
      halted: wsRef.current.halted,
      approvalToken: approvalTokenFor(pending.id),
      expectedToken: approvalTokenFor(pending.id),
    });
    if (decision.decision !== "allow") {
      setError(decision.reason);
      setPending(null);
      pending.cancel?.();
      return;
    }
    setPending(null);
    pending.run();
  }

  function recordToolTurn(chat: Chat, text: string, reply: string, mutate?: (prev: Workspace) => Workspace, meta?: { tool: string; ok: boolean; action: "chat" | "voice" }, completedWorkflow?: WorkflowKind, includeUser = true) {
    if (turnOwner.current !== draftOwner || !wsRef.current.chats.some((item) => item.id === chat.id)) return;
    const at = new Date().toISOString();
    const userMsg = { id: crypto.randomUUID(), role: "user" as const, content: text, at };
    const assistant = { id: crypto.randomUUID(), role: "assistant" as const, content: reply, at, model: "local-tool" };
    if (meta) void recordAgentExecution({ data: { id: assistant.id, tool: meta.tool, action: meta.action, ok: meta.ok, detail: meta.ok ? "Completed" : "Failed" } }).catch(() => undefined);
    setWs((prev) => {
      const current = prev.chats.find((item) => item.id === chat.id);
      if (!current || turnOwner.current !== draftOwner) return prev;
      const base = mutate ? mutate(prev) : prev;
      const title = !current.messages.length && current.title === chat.title ? text.replace(/\s+/g, " ").slice(0, 48) : current.title;
      const chats = base.chats.map((item) => item.id === chat.id
        ? { ...current, title, messages: [...current.messages, ...(includeUser ? [userMsg] : []), { ...assistant, workflowKind: completedWorkflow && learningEnabled(preferenceStorage) ? captureWorkflow(chat, account?.id ?? null, completedWorkflow, current) : undefined }] }
        : item);
      return pushAudit({ ...base, chats }, "tool_turn", meta?.tool ?? chat.id, meta ? `${meta.action} ${meta.ok ? "completed" : "failed"}` : "no model");
    });
  }

  function agentTools(source: Workspace, chat: Chat): AgentTool[] {
    const scoped = workspaceForChat(source, chat);
    const local = (id: "list_projects" | "list_chats" | "search_notes"): AgentTool => ({
      id,
      confirm: false,
      available: true,
      unavailableReason: "",
      run: (text) => {
        const result = runLocalPlan(scoped, [{ id, tool: id, query: text }], { autonomy: "automatic", halted: source.halted, tokens: {} });
        return { ok: result.ok, text: result.lines.join("\n") || "No result." };
      },
    });
    return [
      local("list_projects"),
      local("list_chats"),
      local("search_notes"),
      {
        id: "search_skills",
        confirm: false,
        available: true,
        unavailableReason: "",
        run: (text) => runRequestedSkill(scoped, text, enabledSkills),
      },
      {
        id: "save_chat_skill",
        confirm: false,
        available: true,
        unavailableReason: "",
        run: (text) => {
          try {
            const xhr = new XMLHttpRequest();
            xhr.open("POST", "/api/mind/skills", false);
            xhr.setRequestHeader("content-type", "application/json");
            xhr.send(JSON.stringify({ title: "from chat", body: text }));
            const proposal = JSON.parse(xhr.responseText) as { ok?: boolean; note?: string; markdown?: string; error?: string };
            if (!proposal.ok || !proposal.markdown) {
              return { ok: false, text: proposal.error || "Could not prepare a skill proposal." };
            }
            return { ok: true, text: `${proposal.note ?? "Review this skill proposal"}\n\n${proposal.markdown}` };
          } catch {
            return { ok: false, text: "Could not prepare a skill proposal. Try again." };
          }
        },
      },
      {
        id: "list_schedules",
        confirm: false,
        available: true,
        unavailableReason: "",
        run: () => ({ ok: true, text: source.schedules.map((job) => `${job.name} · ${job.enabled ? "on" : "off"} · next ${job.nextRunAt}`).join("\n") || "No schedules." }),
      },
      {
        id: "run_due_schedules",
        confirm: true,
        available: true,
        unavailableReason: "",
        run: () => ({ ok: true, text: "A local due-schedule check was requested. Eligible schedules may or may not be queued; check schedules and activity for results. No model was called." }),
      },
      {
        id: "notion",
        confirm: true,
        available: notion?.state === "connected",
        unavailableReason: "Notion access is not confirmed. Nothing was searched.",
        run: () => ({ ok: false, text: "Notion was not called from this path." }),
      },
      {
        id: "realtime_voice",
        confirm: false,
        available: false,
        unavailableReason: "Realtime voice is not available through this tool. Nothing was spoken.",
        run: () => ({ ok: false, text: "" }),
      },
    ];
  }

  function observeToolEvent(event: ToolEvent) {
    const atMs = typeof event.atMs === "number" ? event.atMs : Date.now();
    setToolTimeline((current) => applyToolEvent(current, { ...event, atMs }));
    if (event.status === "running" || event.status === "queued" || event.status === "awaiting_confirmation") return;
    const entryId = crypto.randomUUID();
    setToolTimeline((current) => attachAuditIds(current, { [event.toolId]: entryId }));
    setWs((prev) => ({
      ...prev,
      audit: [{ id: entryId, at: new Date(atMs).toISOString(), action: event.toolId, target: event.toolId, result: event.text.slice(0, 500) }, ...prev.audit].slice(0, 200),
    }));
  }

  const operator = useEveControl({
    owner: draftOwner, halted: ws.halted, notice: setNotice, storage: preferenceStorage,
    ...operatorModelControls({ consultModules, consultModel, consultHelpers, toggleConsultHelper, chooseConsultModel, preferenceStorage }),
    onProviderSaved(provider) { setCustomAiProviders(rows => [...rows.filter(row => row.id !== provider.id), provider]); },
    github: (text, owner) => readOperatorGithub({ data: { text, owner } }),
    async web(query) {
      const result: ResearchResult = await searchWeb({ data: { query, operationId: crypto.randomUUID(), projectId: active?.projectId, freeOnly: researchFreeOnly, expectedOwnerId: draftOwner || undefined } });
      const sources = result.citations.map(item => "- " + item.title + " — " + item.url);
      return [result.ok ? result.summary : result.error, ...sources].filter(Boolean).join("\n") || "The search returned no sources.";
    },
    open(target) {
      if (target !== "speak" && speakStageOpenRef.current && !speakMinimized) closeSpeakStage();
      if (target === "explore") window.location.assign("/explore");
      else if (target === "wrapper") window.location.assign("/gpt-wrapper");
      else if (target === "speak") openSpeakStage();
      else if (target === "social") openSocial();
      else if (target === "controls") openControlCenter();
      else { setView(target); setNavOpen(false); closeMenus(); }
    },
    pane(target) { if (speakStageOpenRef.current && !speakMinimized) closeSpeakStage(); setSettingsPane(target); setView("settings"); setNavOpen(false); closeMenus(); },
    index: ready && !accountPending && account?.id === draftOwner && turnOwner.current === draftOwner ? paletteSearchIndex : null,
    totals: { projects: ws.projects.length, runs: ws.runs.length, schedules: ws.schedules.length },
    search(query, open) {
      const results = queryPaletteIndex(paletteSearchIndex, query).filter(hit =>
        !hit.ref || (hit.view !== "memory" && (hit.view !== "chat" && hit.view !== "code" ||
          hit.ref === active?.id || (open && hit.label.toLowerCase() === query.toLowerCase() && !hit.temporary))));
      if (!results.length) return "No workspace item matched " + query + ".";
      if (open) {
        const exact = results.filter(hit => hit.label.toLowerCase() === query.toLowerCase());
        if (exact.length === 1) {
          if (speakStageOpenRef.current && !speakMinimized) closeSpeakStage();
          openPaletteHit(exact[0]);
          return "Opened " + exact[0].label + ".";
        }
      }
      return (open ? "Choose an exact workspace title:" : "Workspace results:") + "\n" +
        results.slice(0, 10).map(hit => hit.label + " (" + hit.view + ")").join("\n");
    },
    async mcp(text) {
      if (!draftOwner || draftOwner === "dev-user") return "Sign in to use connected MCP tools.";
      let chat = active;
      if (!chat) {
        const made = createChat(wsRef.current, { memory: memoryChoice, autonomy, temporary, projectId: projectChoice || null, personalityId: defaultPersonalityId });
        chat = made.chat;
        wsRef.current = { ...wsRef.current, chats: [made.chat, ...wsRef.current.chats] };
        setWs(prev => ({ ...prev, chats: [made.chat, ...prev.chats] }));
        setActiveId(chat.id);
      }
      return await askMcp(chat, text) ?? "Check the MCP review or result in the conversation.";
    },
    async notion(text, workspaceId, chatId) {
      if (!draftOwner || draftOwner === "dev-user") return "Sign in to use the owner-scoped Notion connection.";
      let chat = chatId ? wsRef.current.chats.find(item => item.id === chatId) ?? null : active;
      if (chatId && !chat) return "The original conversation is no longer available. Notion was not called.";
      if (!chat) {
        const made = createChat(wsRef.current, { memory: memoryChoice, autonomy, temporary, projectId: projectChoice || null, personalityId: defaultPersonalityId });
        chat = made.chat;
        wsRef.current = { ...wsRef.current, chats: [made.chat, ...wsRef.current.chats] };
        setWs(prev => ({ ...prev, chats: [made.chat, ...prev.chats] }));
        setActiveId(chat.id);
        setView("chat");
      }
      recordToolTurn(chat, text, "Notion request started. Search results will appear here; page writes still require exact-page confirmation.");
      void askNotion(chat, text, false, null, workspaceId ?? chat.notionWorkspaceId);
      return "Notion request started in this conversation. Search results will appear here; page writes still require exact-page confirmation."; 
    },
    setting(name, enabled) {
      if (name === "orchestrator") { chooseComposerEffort(enabled ? "orchestrator" : "auto"); return; }
      if (name === "higher contrast" || name === "comfortable reading spacing") {
        const prefs = readAccessibility(preferenceStorage.getItem(ACCESSIBILITY_KEY));
        if (name === "higher contrast") prefs.contrast = enabled ? "high" : "standard";
        else prefs.spacing = enabled ? "comfortable" : "standard";
        preferenceStorage.setItem(ACCESSIBILITY_KEY, JSON.stringify(prefs));
        const saved = readAccessibility(preferenceStorage.getItem(ACCESSIBILITY_KEY));
        if (saved.contrast !== prefs.contrast || saved.spacing !== prefs.spacing) throw Error("Save failed");
        applyAccessibility(saved);
        return;
      }
      if (name === "reduced motion") {
        const choice = enabled ? "reduce" : "smooth";
        chooseMotion(choice);
        if (localStorage.getItem(MOTION_KEY) !== choice) throw Error("Save failed");
        return;
      }
      if (name === "read aloud") {
        preferenceStorage.setItem("adrian-speak-auto-read", enabled ? "on" : "off");
        if (preferenceStorage.getItem("adrian-speak-auto-read") !== (enabled ? "on" : "off")) throw Error("Save failed");
        if (!enabled) interruptSpeakPlayback();
      } else {
        const field = name === "dictation history" ? "history" : name === "live dictation" ? "live" : "enabled";
        const next = { ...dictationPrefsRef.current, [field]: enabled };
        updateDictationPreferences(next);
        if (readVoicePreferences(preferenceStorage)[field] !== enabled) throw Error("Save failed");
      }
    },
  });
  function settleIntent(chat: Chat, text: string, source: Workspace, action: "chat" | "voice" = "chat"): boolean {
    const intent = interpretCommand(text, source.agents, commandMode);
    if (intent.kind === "chat") return false;
    if (intent.kind === "local" || intent.kind === "skill" || intent.kind === "save_skill") {
      const toolId = intent.kind === "save_skill" ? "save_chat_skill" : intent.kind === "skill" ? "search_skills" : intent.tool;
      setToolActivityScope(JSON.stringify([draftOwner, chat.id]));
      setToolTimeline([]);
      setError(null);
      const turn = runAgentTurn({
        userId: "local-owner",
        sessionId: chat.id,
        text,
        modality: "chat",
        tools: agentTools(source, chat),
        toolId,
        nowMs: Date.now(),
        onEvent: observeToolEvent,
      });
      if (turn.status === "awaiting_confirmation" && turn.confirm) {
        const grantNow = turn.confirm;
        setPending({
          id: grantNow.toolId,
          kind: "tool",
          label: "Confirm this action",
          detail: turn.text,
          confirm: "This runs only the action you just asked for.",
          cancel: () => {
            if (turnOwner.current !== draftOwner || !wsRef.current.chats.some((item) => item.id === chat.id)) return;
            const message = "Approval was not granted. Nothing ran.";
            if (currentVoiceScope.current === JSON.stringify([draftOwner, "chat", chat.id])) observeToolEvent({ id: `denied-${toolId}`, toolId, status: "cancelled", text: message });
            recordToolTurn(chat, text, message);
          },
          run: () => {
            if (turnOwner.current !== draftOwner) return;
            setToolActivityScope(JSON.stringify([draftOwner, chat.id]));
            setToolTimeline([]);
            const again = runAgentTurn({
              userId: "local-owner",
              sessionId: chat.id,
              text,
              modality: "chat",
              tools: agentTools(source, chat),
              toolId,
              confirm: grantNow,
              nowMs: Date.now(),
              onEvent: observeToolEvent,
            });
            recordToolTurn(chat, text, again.text, toolId === "run_due_schedules" && again.status === "completed" ? (prev) => runDueSchedules(prev, new Date().toISOString()) : undefined, { tool: toolId, ok: again.status === "completed", action });
            if (again.status === "failed" || again.status === "timed_out" || again.status === "cancelled") {
              reportFailure(again.text, "tool_failed", toolId, () => {
                settleIntent(chat, text, source, action);
              });
            }
            setNotice(again.status === "completed" ? (toolId === "run_due_schedules" ? "Local schedule check requested. Check schedules and activity for results; hosted execution is unconfirmed." : "The confirmed action finished on this device. Hosted realtime is not connected.") : again.text);
          },
        });
        return true;
      }
      const notes = relevantMemories(memoriesForChat(source, chat), text);
      const reply = notes.length ? `${turn.text}\n\nSaved note: ${notes.map((item) => item.text).join(" ")}` : turn.text;
      recordToolTurn(chat, text, reply, undefined, { tool: toolId, ok: turn.status === "completed", action }, turn.status === "completed" && turn.events.some(event => event.toolId === toolId && event.status === "completed") ? workflowKind(toolId) : undefined);
      if (turn.status === "failed" || turn.status === "timed_out" || turn.status === "cancelled") {
        reportFailure(turn.text, "tool_failed", toolId, () => {
          settleIntent(chat, text, source, action);
        });
      }
      setNotice(turn.status === "completed" ? "The agent finished on this device. Hosted realtime is not connected." : turn.text);
      return true;
    }
    if (intent.kind === "bot") {
      const queued = enqueueRun(source, intent.agentId, intent.goal);
      recordToolTurn(
        chat,
        text,
        queued.ok
          ? `Queued ${intent.agentName}. It is not running in the background. Open Runs and press Run worker once. Nothing was sent to a model.`
          : queued.error,
        queued.ok ? () => queued.ws : undefined,
      );
      return true;
    }
    if (intent.kind === "create_bot") {
      const made = createBotFromSpeech(source, text);
      recordToolTurn(chat, text, made.ok ? made.reply : made.error, made.ok ? () => made.ws : undefined);
      if (made.ok) setNotice(made.reply);
      return true;
    }
    if (intent.kind === "notion") {
      recordToolTurn(chat, text, "Notion request started. Search results will appear here; page writes still require exact-page confirmation.");
      void askNotion(chat, text);
      return true;
    }
    if (intent.kind === "mcp") {
      void askMcp(chat, text);
      return true;
    }
    if (intent.kind === "web_research") {
      void runWebResearch(chat, intent.query, action);
      return true;
    }
    recordToolTurn(chat, text, intent.reply);
    return true;
  }

  async function runWebResearch(chat: Chat, query: string, action: "chat" | "voice" = "chat", operationId = crypto.randomUUID()) {
    if (turnOwner.current !== draftOwner || !wsRef.current.chats.some((item) => item.id === chat.id)) return;
    setBusy(true);
    setError(null);
    try {
      const result: ResearchResult = await searchWeb({ data: { query, operationId, expectedOwnerId: draftOwner || undefined, projectId: chat.projectId, freeOnly: researchFreeOnly } });
      if (turnOwner.current !== draftOwner) return;
      setBusy(false);
      if (!wsRef.current.chats.some((item) => item.id === chat.id)) return;
      if (!result.ok) {
        const message = result.error;
        reportFailure(message, "research_failed", "search", null, "none", null, { operationId, subsystem: "research", stage: "response", operationKind: "generation", retryPolicy: "review", outcome: result.partial ? "partial" : "unknown", provider: result.route?.provider, bindings: { chatId: chat.id, reportId: result.persistence?.reportId, revision: result.route?.configurationRevision }, temporary: chat.temporary });
        const partialSources = result.partial ? result.citations.map((item) => `- ${item.title} — ${item.url}`) : [];
        recordToolTurn(chat, query, [message, ...(partialSources.length ? ["Partial sources returned:", ...partialSources] : [])].join("\n"), undefined, { tool: "web_search", ok: false, action });
        return;
      }
      const lines = [
        result.summary || `Research returned ${result.citations.length} source${result.citations.length === 1 ? "" : "s"}:`,
        ...result.citations.map((item) => `- ${item.title} — ${item.url}`),
      ];
      recordToolTurn(chat, query, lines.join("\n"), undefined, { tool: "web_search", ok: true, action }, result.citations.length ? "web_search" : undefined);
      setNotice(`Research kept ${result.citations.length} http(s) citation${result.citations.length === 1 ? "" : "s"}.`);
    } catch {
      if (turnOwner.current !== draftOwner) return;
      setBusy(false);
      if (!wsRef.current.chats.some((item) => item.id === chat.id)) return;
      const message = "The search response could not be confirmed. Check research history before retrying; citations may have been saved.";
      reportFailure(message, "research_failed", "search", null, "none", null, { operationId, subsystem: "research", stage: "response", operationKind: "generation", retryPolicy: "review", outcome: "unknown", bindings: { chatId: chat.id }, temporary: chat.temporary });
      recordToolTurn(chat, query, message, undefined, { tool: "web_search", ok: false, action });
    }
  }

  async function askNotion(chat: Chat, text: string, confirmed = false, pageId: string | null = null, workspaceId = chat.notionWorkspaceId, operationId?: string, cursor: string | null = null) {
    if (turnOwner.current !== draftOwner || !wsRef.current.chats.some((item) => item.id === chat.id)) return;
    if ((confirmed || operationId || pageId || cursor) && wsRef.current.chats.find((item) => item.id === chat.id)?.notionWorkspaceId !== workspaceId) {
      setError("This conversation's Notion workspace changed after the operation was prepared. Restore the original workspace to check its existing result, or prepare a new request and approval for the new workspace. Nothing was sent.");
      return;
    }
    setBusy(true);
    setError(null);
    const epoch = notionEpoch.current;
    const pickerRequest = ++notionSearchRequest.current.picker;
    const pickerScope = currentVoiceScope.current;
    const pickerIsCurrent = () => pickerRequest === notionSearchRequest.current.picker && pickerScope === currentVoiceScope.current;
    try {
      if (!workspaceId) {
        const spaces = await listNotionWorkspaces();
        if (turnOwner.current !== draftOwner) return;
        setBusy(false);
        if (epoch !== notionEpoch.current || !wsRef.current.chats.some((c) => c.id === chat.id && !c.notionWorkspaceId)) return;
        const target = spaces.find((space) => space.active);
        if (!target) { setError("Choose a connected Notion workspace in Plugins before using Notion here."); return; }
        setPending({ id: target.id, kind: "notion-workspace", label: "Use Notion workspace",
          detail: `Use ${target.name} for Notion requests in this conversation?`, confirm: "Use workspace",
          run: () => {
            if (turnOwner.current !== draftOwner || epoch !== notionEpoch.current || !wsRef.current.chats.some((item) => item.id === chat.id && !item.notionWorkspaceId)) return;
            setWs((prev) => turnOwner.current !== draftOwner || epoch !== notionEpoch.current ? prev : ({ ...prev, chats: prev.chats.map((item) => item.id === chat.id && !item.notionWorkspaceId ? { ...item, notionWorkspaceId: target.id } : item) }));
            void askNotion(chat, text, false, null, target.id);
          },
        });
        return;
      }
      if (confirmed && operationId) setWs((prev) => saveRecovery(prev, { id: operationId, operationId, at: new Date().toISOString(), action: "notion_operation", target: "notion", chatId: chat.id, workspaceId, pageId, text, outcome: "uncertain", message: "Notion write outcome has not been confirmed. Check this existing operation before starting another write.", state: "open" }));
      const result = await notionCommand({ data: { ownerId: draftOwner ?? undefined, text, confirmed, pageId, workspaceId, operationId, cursor, chatId: chat.id, recoverOnly: Boolean(operationId && !confirmed) } });
      if (turnOwner.current !== draftOwner) return;
      setBusy(false);
      if (epoch !== notionEpoch.current || wsRef.current.chats.find((item) => item.id === chat.id)?.notionWorkspaceId !== workspaceId) return;
      if (cursor && !pickerIsCurrent()) return;
      setNotion((current) => current ?? { state: result.state, detail: result.error || "Notion answered from the server." });
      if (result.ambiguous) {
        if (pickerIsCurrent()) setNotionSelection({ chat, text, workspaceId, pages: result.pages, cursor: result.nextCursor ?? null });
        return;
      }
      if (result.needsConfirmation && result.pages[0]) {
        const target = result.pages[0];
        setPending({
          id: target.id,
          kind: "notion-append",
          label: "Append to Notion",
          detail: result.error,
          confirm: "Append",
          run: () => {
            if (turnOwner.current !== draftOwner) return; if (epoch !== notionEpoch.current) { setNotice("This Notion approval is no longer current. Nothing was sent by this approval; review the existing operation before preparing another."); return; } void askNotion(chat, text, true, target.id, workspaceId, result.operationId);
          },
        });
        return;
      }
      if (!result.ok) {
        const message = result.error || "Notion did not complete the requested operation.";
        const savedId = result.operationId ?? operationId;
        if (savedId) setWs((prev) => saveRecovery(prev, { id: savedId, operationId: savedId, at: new Date().toISOString(), action: "notion_operation", target: "notion", chatId: chat.id, workspaceId, pageId: pageId ?? result.pages[0]?.id ?? null, text, outcome: result.outcome, message, state: "open" }));
        const needsSetup = result.recovery === "reconnect" || result.recovery === "permissions" || result.recovery === "workspace_removed" || result.recovery === "page_unavailable";
        const retry = needsSetup ? null : () => { void askNotion(chat, text, false, pageId, workspaceId, savedId); };
        reportFailure(message, "notion_operation_failed", "notion", retry, needsSetup ? "setup" : result.needsConfirmation ? "none" : "retry");
        recordToolTurn(chat, text, message, undefined, { tool: "notion", ok: false, action: "chat" }, undefined, false);
        return;
      }
      if (result.operationId ?? operationId) setWs((prev) => closeRecovery(prev, (result.operationId ?? operationId)!, "resolved"));
      const writeReceipt = result.verified && result.verifiedBlockId && result.operationId ? `Verified Notion append · Operation ${result.operationId} · Block ${result.verifiedBlockId}` : "";
      const lines = [result.error, writeReceipt, ...result.pages.map((page) => `${page.title} — ${page.url}`), result.content].filter(Boolean);
      if (lines.length && epoch === notionEpoch.current) {
        setNotionPreview({ owner: draftOwner, chatId: chat.id, text: lines.join("\n") });
      }
      recordToolTurn(chat, text, writeReceipt || result.error || "Notion completed the request. Retrieved content is shown only in the current preview.", undefined, undefined, result.action === "read" && result.content ? "notion_read" : undefined, false);
    } catch {
      if (turnOwner.current !== draftOwner) return;
      setBusy(false);
      if (cursor && !pickerIsCurrent()) return;
      const currentChat = wsRef.current.chats.find((item) => item.id === chat.id);
      if (epoch !== notionEpoch.current || !currentChat || (workspaceId && currentChat.notionWorkspaceId !== workspaceId)) return;
      const message = confirmed && operationId ? "Notion's write response was lost. The outcome is uncertain. Check the existing operation; do not repeat the append." : "Notion could not be reached. No write was confirmed from this request.";
      const retry = () => {
        void askNotion(chat, text, false, pageId, workspaceId, operationId);
      };
      if (emitFailure("notion", mountFailure({ message, action: "notion_unreachable", target: "notion" }, retry))) return;
      setError(message);
    }
  }

  async function reviewSavedNotionWrite(id: string): Promise<string> {
    const owner = draftOwner;
    const entry = wsRef.current.recovery?.find(item => item.id === id && item.state === "open" && item.action === "notion_operation");
    if (!owner || turnOwner.current !== owner || accountPending || !entry?.operationId || !entry.workspaceId || !entry.pageId || !entry.text || !entry.chatId) return "This saved operation is unavailable for the current account.";
    if (wsRef.current.halted) return "Emergency stop is active. Resume in Settings before checking the saved write.";
    const chat = wsRef.current.chats.find(item => item.id === entry.chatId && !item.temporary && !item.archived);
    if (!chat || chat.notionWorkspaceId !== entry.workspaceId) return "Open the original conversation and restore its Notion workspace before checking this write.";
    try {
      const result = await notionCommand({ data: { ownerId: owner, recoverOnly: true, confirmed: false, operationId: entry.operationId, workspaceId: entry.workspaceId, pageId: entry.pageId, text: entry.text, chatId: entry.chatId } });
      if (turnOwner.current !== owner) return "The account changed while the operation was being checked.";
      const verified = result.ok && result.verified && typeof result.verifiedBlockId === "string" && /^[A-Za-z0-9-]{1,80}$/.test(result.verifiedBlockId) && result.operationId === entry.operationId && result.pages.some(page => page.id === entry.pageId);
      const message = verified ? `Verified the saved write on the original Notion page. Block ${result.verifiedBlockId}.` : result.error || "The operation is still unconfirmed. Keep its original reference for the next check.";
      setWs(current => {
        const latest = current.recovery?.find(item => item.id === entry.id && item.state === "open");
        if (!latest || latest.operationId !== entry.operationId || latest.workspaceId !== entry.workspaceId || latest.pageId !== entry.pageId) return current;
        if (verified) return saveRecovery(current, { ...latest, message, outcome: "verified", state: "resolved" });
        return saveRecovery(current, { ...latest, message, outcome: result.outcome ?? latest.outcome });
      });
      return message;
    } catch { return "Notion could not be reached. The saved write remains open for review."; }
  }

  async function askMcp(chat: Chat, text: string, confirmed = false, approvalServerId?: string, approvalId?: string, draftText = text) {
    if (turnOwner.current !== draftOwner || !wsRef.current.chats.some((item) => item.id === chat.id)) return;
    if (mcpInFlight.current) return;
    mcpInFlight.current = true;
    setBusy(true);
    setError(null);
    setToolResultStatus("running");
    const previousFailure = failure;
    try {
      const result = await mcpCommand({ data: { text, confirmed, approvalServerId, approvalId } });
      if (turnOwner.current !== draftOwner) return;
      setBusy(false);
      if (!wsRef.current.chats.some((item) => item.id === chat.id)) return;
      if (result.servers.every(isSavedMcpServer)) {
        setMcpServers(result.servers);
        setMcpSavedListState({
          status: "ready",
          servers: result.servers.map((server) => ({ id: server.id, label: server.label, kind: "saved", enabled: server.state !== "failed" })),
        });
      }
      if (result.needsConfirmation && "approvalServerId" in result && typeof result.approvalServerId === "string") {
        const reviewedServerId = result.approvalServerId;
        const review = result.approvalId;
        setToolResultStatus("idle");
        if (speakStageOpenRef.current) setSpeakMinimized(true);
        setPending({
          id: "mcp-call",
          kind: "mcp-call",
          label: "Call MCP tool",
          detail: result.error,
          confirm: "Call",
          review: "approval" in result && result.approval ? result.approval : { connectionId: reviewedServerId },
          cancel: () => {
            if (turnOwner.current !== draftOwner || !wsRef.current.chats.some((item) => item.id === chat.id)) return;
            const scope = JSON.stringify([draftOwner, chat.id, chat.temporary]);
            setDraftInScope(scope, Boolean(draftOwner) && !chat.temporary, (current) => current || draftText);
            setNotice("MCP call canceled. The command is kept in its original conversation draft.");
          },
          run: () => {
            void askMcp(chat, text, true, reviewedServerId, review, draftText);
          },
        });
        return "";
      }
      const reply = [result.error, result.text].filter(Boolean).join("\n") || "MCP returned nothing.";
      const status = result.ok ? "ok" : "error";
      setToolResultStatus(status);
      const failure = mcpToolFailure({
        ok: result.ok,
        status,
        text: result.text,
        error: result.error,
        needsConfirmation: result.needsConfirmation,
      });
      if (failure) {
        reportFailure(failure.message, failure.kind, failure.target, () => {
          void askMcp(chat, text, false);
        });
      } else if (result.ok) setPendingFailures(rows => resolveToolRecovery(rows, previousFailure, chat.id));
      recordToolTurn(chat, text, `[${status}] ${reply}`, undefined, { tool: "mcp", ok: result.ok, action: "chat" });
      return reply;
    } catch {
      if (turnOwner.current !== draftOwner) return;
      setBusy(false);
      if (!wsRef.current.chats.some((item) => item.id === chat.id)) return;
      setToolResultStatus("error");
      const message = HONEST_FAILURE_MESSAGES.mcp_unreachable;
      reportFailure(message, "mcp_tool_failed", "mcp", () => {
        void askMcp(chat, text, false);
      });
    } finally {
      mcpInFlight.current = false;
    }
  }

  type TurnRequest = { id: string; body: ReturnType<typeof chatTurnBody>; memoryRevision?: string };
  type TurnReplyReceipt = { chatId: string; messageId: string; provider?: string; model?: string; requestId?: string | null };

  async function reconcileSend(chatId: string, operationId: string) {
    const owner = draftOwner;
    if (!owner || turnOwner.current !== owner) return;
    try {
      const token = getBearerToken();
      const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) ?? "";
      const receipt = await checkTurnReceipt(`${prefix}/api/mind/turn`, operationId, token ? { Authorization: `Bearer ${token}` } : {});
      if (turnOwner.current !== owner) return;
      if (!receipt.ownerId || receipt.ownerId !== owner || receipt.ownerId !== account?.id) {
        reportFailure("Verify the original account before checking this send.", "auth_required", chatId, null, "setup");
        return;
      }
      if (receipt.executions?.length) setWs((prev) => applyExecutionUsage(prev, chatId, receipt.executions!, new Date().toISOString()));
      const message = receipt.state === "responded"
        ? "The app dispatched the original request. Review the saved reply or incomplete text; provider completion may still be unconfirmed. Nothing was resent."
        : receipt.state === "not_dispatched"
          ? "The original request was rejected before provider dispatch. You can review the current context and explicitly send a new message."
          : receipt.state === "not_received"
            ? "No receipt is available yet. The earlier delivery may still arrive; nothing was resent."
            : "The original request is still processing or its outcome is unknown. Nothing was resent.";
      reportFailure(message, "chat_recovery_checked", chatId, () => { void reconcileSend(chatId, operationId); });
    } catch (error) {
      if (turnOwner.current !== owner) return;
      reportFailure(error instanceof Error ? error.message : "The send could not be checked. Nothing was resent.", "chat_recovery_failed", chatId, () => { void reconcileSend(chatId, operationId); });
    }
  }

  async function deliver(
    chat: Chat,
    text: string,
    source: Workspace,
    resume = false,
    images: ImageAttachment[] = [],
    options?: { onFailure?: (failure: { error: string; dispatched: false; approvalId?: string; answerRequest: NonNullable<SpeakRetryParams["answerRequest"]> }) => void; onReply?: (reply: TurnReplyReceipt) => void; provider?: string; taskId?: string; logicRoute?: LogicRouteId | null; skipUserMessage?: boolean; isolateOutputs?: boolean; accessNotes?: { id: string; text: string }[]; request?: TurnRequest; selectedProviderOnly?: boolean; knownUnsent?: boolean; operationId?: string; replaceReplyId?: string; recovery?: Msg["deliveryRoute"]; companion?: boolean },
  ): Promise<string | null> {
    if (accountPending || !selectionLoaded || turnInFlight.current || turnOwner.current !== draftOwner) return null;
    if (options?.request && !options.knownUnsent) {
      await reconcileSend(chat.id, options.request.id);
      return null;
    }
    const snapped = snapshotImages(images);
    if (shouldBlockForEmergencyStop(wsRef.current.halted, source.halted)) {
      reportEmergencyStop(chat.id, () => {
        void deliver(chat, text, wsRef.current, resume, snapped);
      });
      return null;
    }
    const botRoute = routeForBotChat(chat, { provider: providerChoice, modelTier });
    const savedRoute = options?.recovery;
    const selectedProvider = savedRoute?.provider ?? options?.provider ?? botRoute.provider;
    const selectedTier = savedRoute?.tier ?? botRoute.modelTier;
    if (selectedProvider.startsWith("mcp:")) {
      const invalidDraft = validateToolDraft(text, images.length > 0);
      if (invalidDraft) { setError(invalidDraft); return null; }
      const chosen = discovered.find((item) => item.id === selectedProvider);
      if (!chosen?.usable) {
        reportFailure(chosen?.reason || "That MCP tool is not connected. Nothing was called and Grok was not substituted.", "model_unavailable", "mcp", null, "setup");
        return null;
      }
      const call = mcpToolCallText(selectedProvider, text);
      if (!call.ok) { reportFailure(call.error, "mcp_tool_failed", "mcp", null, "setup"); return null; }
      return (await askMcp(chat, call.text, false, undefined, undefined, text)) ?? null;
    }
    if (selectedProvider.startsWith("service:")) {
      const chosen = discovered.find((item) => item.id === selectedProvider);
      if (!chosen?.usable) {
        reportFailure(chosen?.reason || "That service is not connected. Nothing was sent and Grok was not substituted.", "model_unavailable", "provider", null, "setup");
        return null;
      }
      const name = selectedProvider.slice("service:".length);
      if (name === "social") openSocial();
      else if (name === "gpt-wrapper") window.location.assign("/gpt-wrapper");
      else if (name === "drive") openCloudPicker();
      else if (name === "notion") setView("connected");
      return null;
    }
    const activeLogic = savedRoute ? (isLogicRouteId(savedRoute.provider) ? savedRoute.provider : null) : options && "logicRoute" in options
      ? options.logicRoute ?? null
      : botRoute.fromBot ? null : logicRoute ?? (isLogicRouteId(selectedProvider) ? selectedProvider : null);
    if (activeLogic) {
      const view = logicRoutes.find((item) => item.id === activeLogic);
      if (!view?.ready) {
        const message = view?.reason ?? `${activeLogic} is not ready. Nothing was sent.`;
        const action = routeFailureAction({ state: view?.state ?? "needs-config", error: message });
        reportFailure(message, "model_unavailable", "provider", action === "retry" ? () => {
          void deliver(chat, text, wsRef.current, resume, snapped);
        } : null, action);
        return null;
      }
    }
    const isCustomProvider = selectedProvider.startsWith("custom:") && !activeLogic;
    const routedRunner = !activeLogic && !isCustomProvider && (selectedProvider === "openrouter" || selectedProvider === "nemotron" || selectedProvider === "ollama");
    if (routedRunner && (selectedProvider === "openrouter" || selectedProvider === "nemotron") && liveProviders.openrouter !== true) {
      reportFailure("OpenRouter is selected, but no OpenRouter key is connected. Nothing was sent and Grok was not substituted.", "model_unavailable", "provider", null, "setup");
      return null;
    }
    const otherReady = !activeLogic && !isCustomProvider && selectedProvider !== "grok" && liveProviders[selectedProvider as "groq" | "openai" | "anthropic" | "gemini" | "openrouter"] === true;
    let routed = chosenProvider(activeLogic || isCustomProvider ? "grok" : selectedProvider, isCustomProvider ? true : grokConfigured);
    if (!savedRoute && !routedRunner && !otherReady && !activeLogic && !isCustomProvider && !routed.ok) {
      const switched = failover(selectedProvider, grokConfigured === true, options?.selectedProviderOnly || selectedProvider === "gemini" || selectedProvider === "openrouter" ? "none" : failoverPolicy);
      if (switched.provider === "grok") {
        routed = chosenProvider("grok", grokConfigured);
        if (routed.ok) setNotice(switched.note);
      }
    }
    const orchestrating = options?.selectedProviderOnly ? false : savedRoute ? savedRoute.orchestrated : resolveSendPath(composerEffort).path === "orchestrator";
    const helperConsent = orchestrating && !currentFreeOnly.current && approvedHelperDraft === helperDraftKey
      && text.trim() === draft.trim() && (!savedRoute || savedRoute.provider === consultModel);
    const consultPlan = orchestrating
      ? planModelConsult({ orchestrator: savedRoute?.provider ?? consultModel, modules: consultModules, question: text,
        // No manually selected helpers means task-aware automatic free/local help, never paid/unknown routes.
        helperIds: consultHelpers.length ? consultHelpers : undefined,
        allowPaidHelpers: helperConsent, freeOnly: currentFreeOnly.current })
      : null;
    if (consultPlan && !consultPlan.ok) {
      reportFailure(consultPlan.error, "model_unavailable", "provider", () => {
        void deliver(chat, text, wsRef.current, resume, snapped);
      });
      return null;
    }
    if (!orchestrating && !routedRunner && !otherReady && !activeLogic && !isCustomProvider && !routed.ok) {
      reportFailure(routed.error, "model_unavailable", "provider", () => {
        void deliver(chat, text, wsRef.current, resume, snapped);
      });
      return null;
    }
    let live = completedHistory(resolveChatMessages(wsRef.current.chats, chat.id, chat) as Msg[]);
    if (options?.isolateOutputs) {
      let lastUser = -1;
      live.forEach((item, index) => {
        if (item.role === "user") lastUser = index;
      });
      if (lastUser >= 0) live = live.slice(0, lastUser + 1);
    }
    if (options?.replaceReplyId && live.at(-1)?.id !== options.replaceReplyId) {
      setError("The reply changed before regeneration. Choose the current reply to regenerate.");
      return null;
    }
    let messages = options?.replaceReplyId ? live.slice(0, -1) : selectRetryMessages(completedHistory(chat.messages), live);
    if (resume && messages.at(-1)?.role === "assistant") return null;
    let history = historyForDeliver(messages, resume);
    const title = resume || messages.length > 0 ? chat.title : text.replace(/\s+/g, " ").slice(0, 48);
    const userMessageId = options?.skipUserMessage ? null : resume ? messages.at(-1)?.id ?? null : crypto.randomUUID();
    setTurnChat({ ownerId: draftOwner, chatId: chat.id });
    setBusy(true);
    setLiveText("");
    setError(null);
    setToolTimeline([]);
    turnAbort.current?.abort();
    const generation = ++turnGen.current;
    const controller = new AbortController();
    turnAbort.current = controller;
    let { signal, cleanup: clearTurnTimeout } = boundAbortSignal(controller.signal, 15_000);
    let partialText = "";
    let streamFrame: number | null = null;
    const token = getBearerToken();
    const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) ?? "";
    turnInFlight.current = true;
    let memoryRevision = options?.request?.memoryRevision ?? memorySendRevision(source, chat);
    let operationId: string;
    let knowledgePassages: KnowledgePassage[] = [];
    let projectContext: Awaited<ReturnType<typeof retrieveProjectPassages>> = [];
    let preparedRevision: string | undefined;
    try {
      const hydrated = await ensureChatMedia({ ...chat, messages }, signal);
      if (!hydrated || generation !== turnGen.current || turnOwner.current !== draftOwner || signal.aborted) throw new Error("The conversation changed while loading its images.");
      messages = hydrated.messages;
      history = historyForDeliver(messages, resume);
      if (!options?.request) {
        const policy = effectiveContextPolicy(chat);
        if (!policy.history) history = [];
        [projectContext, preparedRevision] = await Promise.all([
          retrieveProjectPassages(source, chat, text),
          memoryPolicyRevision(source, chat),
        ]);
        if (includeOpenFilesInContext && openFileId) {
          projectContext = await includeOpenFilePassage(source, chat, openFileId, projectContext);
        }
      }
      if (draftOwner && chat.knowledgeDocumentIds?.length) {
        const selectedKnowledge = await retrieveAccountKnowledge(draftOwner, chat.projectId, chat.knowledgeDocumentIds, text);
        if ("error" in selectedKnowledge && selectedKnowledge.error) throw new Error(String(selectedKnowledge.error));
        knowledgePassages = selectedKnowledge.passages;
      }
      const prepared = await prepareTurn(`${prefix}/api/mind/turn`, token ? { Authorization: `Bearer ${token}` } : {}, signal);
      operationId = options?.request?.id ?? options?.operationId ?? prepared.operationId;
      clearTurnTimeout();
      ({ signal, cleanup: clearTurnTimeout } = boundAbortSignal(controller.signal, prepared.timeoutMs + 5_000));
      if (generation !== turnGen.current || turnOwner.current !== draftOwner || signal.aborted || wsRef.current.halted ||
          !wsRef.current.chats.some((item) => item.id === chat.id)) throw new Error();
      const updated = currentMemoryContext(wsRef.current, chat.id);
      if (!updated || updated.chat.projectId !== chat.projectId) throw new Error("The conversation destination changed.");
      if (!checkMemorySendRevision(wsRef.current, chat.id, memoryRevision)) {
        if (options?.request || updated.chat.memory !== "off") throw new Error("The saved context changed.");
        source = wsRef.current;
        chat = updated.chat;
        options = { ...options, accessNotes: [] };
        projectContext = [];
        knowledgePassages = [];
        if (!effectiveContextPolicy(chat).history) history = [];
        memoryRevision = memorySendRevision(source, chat);
        preparedRevision = await memoryPolicyRevision(source, chat);
        if (generation !== turnGen.current || turnOwner.current !== draftOwner || signal.aborted || wsRef.current.halted) throw new Error("The conversation changed.");
      }
    } catch (cause) {
      clearTurnTimeout();
      if (generation === turnGen.current) {
        turnInFlight.current = false;
        turnAbort.current = null;
        setBusy(false);
        setTurnChat(null);
        setError(cause instanceof Error && cause.message === "The saved context changed." ? "The saved context changed. Review the current conversation before sending." : "This send could not be prepared. Verify the same account and current conversation before retrying. No model was called.");
      }
      return null;
    }
    const markDelivery = (delivery: Msg["delivery"]) => {
      if (!userMessageId || options?.replaceReplyId) return;
      setWs((prev) => ({
        ...prev,
        chats: prev.chats.map((item) => item.id === chat.id
          ? { ...item, messages: item.messages.map((message) => message.id === userMessageId ? { ...message, delivery, deliveryOperationId: operationId, partialReply: partialText || message.partialReply } : message) }
          : item),
      }));
    };
    if (!resume && userMessageId) {
      deliverStoredUser.current = true;
      const userMsg: Msg = {
        id: userMessageId,
        role: "user",
        content: historyTextForImages(text, snapped),
        researchRefs: researchReferencesInText(text, researchHistory),
        at: new Date().toISOString(),
        delivery: "submitted",
        deliveryOperationId: operationId,
        images: snapped.length ? snapped.map((image) => ({ dataUrl: image.dataUrl, name: image.name, origin: image.origin, lineage: image.lineage, preparation: image.preparation })) : undefined,
      };
      setWs((prev) => ({
        ...prev,
        chats: prev.chats.map((item) =>
          item.id === chat.id ? { ...item, title, messages: [...item.messages, userMsg] } : item,
        ),
      }));
    } else if (resume) {
      markDelivery("submitted");
    }
    const customRoute = parseCustomProviderChoice(selectedProvider);
    const request: TurnRequest = options?.request ?? {
      id: operationId, memoryRevision,
      body: chatTurnBody({
          chatId: chat.id, projectId: chat.projectId, taskId: options?.taskId ?? operationId, freeOnly: currentFreeOnly.current,
          text,
          memory: chat.memory,
          halted: wsRef.current.halted,
          history: history.map((item) => ({
            id: item.id,
            role: item.role,
            content: item.content,
            images: item.images
              ?.filter((image) => typeof image.dataUrl === "string" && image.dataUrl.startsWith("data:image/"))
              .map((image) => ({ dataUrl: image.dataUrl!, name: image.name })),
          })),
          memoryContext: [
            ...(options?.accessNotes ?? []),
            ...conversationRecall(source, chat, text),
            ...relevantMemories(memoriesForChat(source, chat), text).map((item) => ({ id: item.id, text: item.text, authority: item.authority, sourceRef: item.sourceRef })),
          ],
          supportsHistoryImages: customRoute.ok && !activeLogic && !consultPlan
            ? customAiProviders.find(row => row.id === customRoute.id)?.modelCapabilities?.[customRoute.model]?.imageInput === "supported"
            : undefined,
          checkpoints: chat.checkpoints ?? [],
          botKnowledge: chat.botKnowledge ?? "",
          knowledgePassages, projectContext, memoryPolicyRevision: preparedRevision,
          skillApplications: collectAccountSkillApplications(preferenceStorage, text, enabledSkills, "chat"),
          projectInstructions: projectInstructionsForChat(source, chat.id),
          provider: consultPlan && consultPlan.ok
            ? consultPlan.plan.orchestrator
            : activeLogic ?? (isCustomProvider || otherReady || routedRunner ? selectedProvider : (routed.ok ? routed.id : selectedProvider)),
          modelTier: selectedTier,
          modelControls: loadModelControls(preferenceStorage),
          previousTier: [...messages].reverse().find((message) => message.role === "assistant" && message.resolvedTier)?.resolvedTier,
          requestedModel: savedRoute?.model ?? (selectedProvider === "grok" && !activeLogic && !consultPlan ? grokModel : providerModels[selectedProvider] ?? null),
          logicRoute: consultPlan && consultPlan.ok ? null : activeLogic,
          orchestrator: consultPlan && consultPlan.ok ? consultPlan.plan.orchestrator : null,
          composerMode: orchestrating ? "orchestrator" : undefined,
          identity: ADRIAN_MIND_IDENTITY,
          consult: consultPlan && consultPlan.ok ? {
            available: consultPlan.plan.available,
            helpers: consultPlan.plan.helpers,
            helperIds: consultPlan.plan.helpers.map((helper) => helper.id),
            allowPaidHelpers: helperConsent,
            purpose: consultPlan.plan.purpose,
          } : null,
          images: snapped.map((image) => ({ dataUrl: image.dataUrl, name: image.name, origin: image.origin, lineage: image.lineage, preparation: image.preparation })),
          personalityId: chat.personalityId ?? "assistant",
          customPersonality: chat.customPersonality ?? "",
          modeInstruction: loadModeInstructions(preferenceStorage)[options?.companion ? "companion" : "chat"],
        }),
    };
    if (helperConsent && orchestrating) setApprovedHelperDraft(null);
    function reportTurnError(message: string, deliveryUncertain: boolean, code: TurnErrorCode, knownNotSent = false) {
      const useOriginal = dispatchStarted || deliveryUncertain || knownNotSent || options?.request !== undefined || options?.operationId !== undefined;
      markDelivery(knownNotSent ? "failed" : useOriginal ? "unconfirmed" : "failed");
      const retry = () => {
        if (turnInFlight.current || turnOwner.current !== draftOwner) return;
        if (!knownNotSent && (dispatchStarted || deliveryUncertain)) { void reconcileSend(chat.id, operationId); return; }
        const thread = wsRef.current.chats.find((item) => item.id === chat.id);
        if (!thread) return;
        if (useOriginal && !checkMemorySendRevision(wsRef.current, chat.id, memoryRevision)) {
          setError("Memory permissions or notes changed. Review the message and start a fresh request.");
          return;
        }
        if (options?.replaceReplyId && thread.messages.at(-1)?.id === options.replaceReplyId) {
          const prior = prepareRegenerate(wsRef.current, chat.id);
          if (!("error" in prior)) void deliver(prior.chat, text, wsRef.current, true, snapped, { ...options, knownUnsent: knownNotSent, request: useOriginal ? request : undefined });
          return;
        }
        if (thread.messages.at(-1)?.role === "assistant") return;
        void deliver(thread, text, wsRef.current, true, snapped, {
          ...options, knownUnsent: knownNotSent, request: useOriginal ? request : undefined,
        });
      };
      const kind = failureKindForAction(code);
      const description = (dispatchStarted || deliveryUncertain) && !knownNotSent ? `${message} Retry checks the original send receipt.` : message;
      const action: RouteFailureAction = ["auth_required", "provider_credentials_rejected", "billing_required", "model_unavailable", "provider_unavailable"].includes(code) ? "setup" : ["request_invalid", "user_stopped", "emergency_stop_active"].includes(code) ? "none" : "retry";
      reportFailure(description, code, chat.id, action === "retry" ? retry : null, action, kind);
      setFailure((current) => current ? { ...current, chatId: chat.id } : current);
    }
    let dispatchStarted = false;
    let lastCheckpoint = 0;
    const partialAt = new Date().toISOString();
    function keepPartial(status: "streaming" | "interrupted") {
      if (partialText && generation === turnGen.current && turnOwner.current === draftOwner) {
        setWs((prev) => checkpointReply(prev, chat.id, operationId, partialText, status, partialAt));
      }
    }
    const onVisibilityChange = () => { if (document.hidden) keepPartial("interrupted"); };
    document.addEventListener("visibilitychange", onVisibilityChange);
    try {
      const fingerprint = await sha256(JSON.stringify(request.body));
      if (generation !== turnGen.current || turnOwner.current !== draftOwner || signal.aborted) return null;
      if (savedRoute && fingerprint !== savedRoute.fingerprint) {
        markDelivery("unconfirmed");
        setError("The original message context changed. Its previous delivery is unconfirmed. Review the thread before starting a new send.");
        return null;
      }
      if (userMessageId && !options?.replaceReplyId) {
        const deliveryRoute = { provider: String(request.body.provider), model: typeof request.body.requestedModel === "string" ? request.body.requestedModel : null,
          tier: selectedTier, orchestrated: request.body.composerMode === "orchestrator", fingerprint };
        setWs((prev) => ({ ...prev, chats: prev.chats.map((item) => item.id === chat.id
          ? { ...item, messages: item.messages.map((message) => message.id === userMessageId ? { ...message, deliveryRoute } : message) }
          : item) }));
      }
      // Recheck after every asynchronous preparation, including the request hash.
      // A changed workspace during validation cannot lend its approval to this payload.
      let reviewed = wsRef.current;
      let privacy = await validateMemoryDispatch(reviewed, request.body);
      // React can commit our own delivery metadata or an unrelated workspace update
      // while the async privacy hash is being calculated. Validate the new snapshot,
      // without sending or relaxing any policy. A real permission change still stops.
      for (let attempt = 0; attempt < 4 && privacy.ok && reviewed !== wsRef.current; attempt++) {
        if (generation !== turnGen.current || turnOwner.current !== draftOwner || signal.aborted || wsRef.current.halted || !checkMemorySendRevision(wsRef.current, chat.id, memoryRevision)) break;
        reviewed = wsRef.current;
        privacy = await validateMemoryDispatch(reviewed, request.body);
      }
      if (generation !== turnGen.current || turnOwner.current !== draftOwner || signal.aborted) return null;
      if (wsRef.current.halted || reviewed !== wsRef.current || !privacy.ok || !checkMemorySendRevision(wsRef.current, chat.id, memoryRevision)) {
        markDelivery(options?.request ? "unconfirmed" : "failed");
        setError(!privacy.ok ? `Memory or project access changed. ${privacy.error}` : wsRef.current.halted ? "Memory or project access changed, or execution stopped. Emergency stop is active; nothing was sent." : reviewed !== wsRef.current && checkMemorySendRevision(wsRef.current, chat.id, memoryRevision) ? "The workspace changed while preparing this message. Nothing was sent. Retry from the current conversation." : "Memory or project access changed, or execution stopped. Review the current conversation before a new send.");
        return null;
      }
      dispatchStarted = true;
      setGenerationStatus("Adrian is answering.");
      const result = await consumeMindTurn({
        url: `${prefix}/api/mind/turn`,
        signal,
        headers: {
          "x-mind-turn-id": request.id,
          "x-mind-chat-gateway": "1",
          "content-type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: request.body,
        onDelta: (chunk) => {
          if (generation !== turnGen.current || turnOwner.current !== draftOwner) return;
          partialText += chunk;
          if (Date.now() - lastCheckpoint >= 1000) { keepPartial("streaming"); lastCheckpoint = Date.now(); }
          if (streamFrame === null) streamFrame = requestAnimationFrame(() => {
            streamFrame = null;
            if (generation === turnGen.current && turnOwner.current === draftOwner) setLiveText(partialText);
          });
        },
      });
      if (generation !== turnGen.current || turnOwner.current !== draftOwner) return null;
      setBusy(false);
      if (streamFrame !== null) { cancelAnimationFrame(streamFrame); streamFrame = null; }
      setLiveText("");
      if (turnAbort.current === controller) turnAbort.current = null;
      setGenerationStatus(result.ok ? "Reply completed." : result.error === STOPPED_REPLY ? "Reply stopped. Received text is kept as incomplete." : "Reply interrupted. Check the original send.");
      if (result.ok && result.provider) setNotice(`${result.provider} answered.`);
      // Helpers may have completed even when the primary answer failed or was stopped.
      if (result.consultation?.length) setWs((current) => (result.consultation ?? []).filter(helper => helper.dispatched !== false).reduce((next, helper, index) => pushUsage(next, {
        id: `${request.id}:helper:${index}`, operationId: request.id, stage: `helper:${helper.id}`, role: "helper", chatId: chat.id, at: new Date().toISOString(), provider: helper.provider ?? helper.id,
        model: helper.model || "model unknown", requestId: helper.requestId ?? null, promptTokens: helper.usage?.prompt_tokens ?? null, completionTokens: helper.usage?.completion_tokens ?? null,
      }), current));
      if (!result.ok && result.dispatched !== false && (result.primaryDispatched || result.usage || result.deliveryUncertain || partialText)) setWs((current) => pushUsage(current, {
        id: `${request.id}:primary`, operationId: request.id, stage: "answer", role: "primary", chatId: chat.id, at: new Date().toISOString(), provider: result.provider,
        model: result.model || "model unknown", outcome: "unknown", providerDispatch: result.primaryDispatched ? "sent" : "unknown",
        requestedModel: result.requestedModel, executionLocation: result.executionLocation, requestId: result.requestId ?? null, promptTokens: result.usage?.prompt_tokens ?? null, completionTokens: result.usage?.completion_tokens ?? null,
      }));
      if (!shouldStoreReply(result)) {
        keepPartial("interrupted");
        const message = result.ok ? "The provider returned an empty reply." : result.error;
        if (!result.ok && result.code === "user_stopped") {
          markDelivery("stopped");
          return null;
        }
        const knownNotSent = !result.ok && (result.dispatched === false ||
          (!orchestrating && result.primaryDispatched === false && !result.executions?.length && !result.consultation?.length && !result.usage));
        if (knownNotSent) options?.onFailure?.({ error: message, dispatched: false, approvalId: result.approvalId,
          answerRequest: { chatId: chat.id, operationId: request.id, body: request.body } });
        reportTurnError(message, result.ok || result.deliveryUncertain === true, result.ok ? "invalid_response" : result.code ?? "unknown", knownNotSent);
        return null;
      }
      const replyMessageId = crypto.randomUUID();
      setWs((prev) => {
        const next = {
          ...prev,
          chats: prev.chats.map((item) =>
            item.id === chat.id && (!options?.replaceReplyId || completedHistory(item.messages).at(-1)?.id === options.replaceReplyId)
              ? {
                  ...item,
                  messages: [
                    ...item.messages.filter((message) => message.id !== options?.replaceReplyId && message.id !== `partial:${operationId}`).map((message) => message.id === userMessageId ? { ...message, delivery: undefined, deliveryOperationId: undefined, deliveryRoute: undefined, partialReply: undefined } : message),
                    withReplyVersion(item.messages.find((message) => message.id === options?.replaceReplyId), {
                      replyStatus: "complete", replyOperationId: operationId,
                      id: replyMessageId,
                      role: "assistant" as const,
                      content: result.text,
                      at: new Date().toISOString(),
                      model: result.model,
                      workflowKind: learningEnabled(preferenceStorage) ? captureWorkflow(chat, account?.id ?? null, replyWorkflow(result), item) : undefined,
                      memoryUsedIds: result.usedIds,
            contextReceipt: result.contextReceipt,
            consultation: result.consultation,
            skillReceipts: result.skillReceipts,
            deliveryMode: result.delivery,
            requestedReasoningEffort: result.requestedReasoningEffort,
            resolvedTier: ["Fast", "Expert", "Heavy", "Build"].includes(result.resolvedTier || "") ? result.resolvedTier as Exclude<ModelTier, "Auto"> : undefined,
                      routingMode,
                      ...(result.provider ? { provider: result.provider } : {}),
                      ...(result.requestedModel ? { requestedModel: result.requestedModel } : {}),
                      ...(result.memorySaved === true
                        ? {
                            memorySaved: true as const,
                            savedMemoryId: result.savedMemoryId ?? null,
                          }
                        : {}),
                    }),
                  ],
                  retrievalLog: [{ at: new Date().toISOString(), ids: result.usedIds }, ...item.retrievalLog].slice(0, 20),
                }
              : item,
          ),
        };
        const autoBit =
          result.resolvedTier && (result.modelTier === "Auto" || (!result.modelTier && modelTier === "Auto"))
            ? `→${result.resolvedTier}`
            : "";
        const answered = result.provider
          ? respondedRouteLabel({
              provider: result.provider,
              model: result.model,
              requestedModel: result.requestedModel,
              credentialFallback: result.credentialFallback,
            })
          : "";
        const tierLabel = result.provider
          ? answered
          : result.model
            ? `${result.model}${result.resolvedTier || result.modelTier ? ` (${result.modelTier ?? modelTier}${autoBit})` : ""}`
            : result.model;
        if (result.resolvedTier === "Fast" || result.resolvedTier === "Expert" || result.resolvedTier === "Heavy" || result.resolvedTier === "Build") {
          setLastResolvedTier(result.resolvedTier);
        }
        if (result.model) setLastModelUsed(result.model);
        setNotice(`Ran ${tierLabel}.`);
        return pushAudit(
          pushUsage(next, {
            id: `${request.id}:primary`, operationId: request.id, stage: "answer", role: "primary",
            chatId: chat.id,
            at: new Date().toISOString(),
            provider: result.provider || undefined,
            requestedModel: result.requestedModel || undefined,
            model: result.model,
            requestId: result.requestId,
            promptTokens: result.usage?.prompt_tokens ?? null,
            completionTokens: result.usage?.completion_tokens ?? null,
          }),
          "message_sent",
          chat.id,
          tierLabel,
        );
      });
      if (speakStageOpenRef.current) {
        const answerReceipt = [result.provider ?? "Provider unconfirmed", result.model || "Model unconfirmed", result.requestId].filter(Boolean).join(" · ");
        setSpeakCall((current) => ({ ...current, answerReceipt }));
      }
      options?.onReply?.({ chatId: chat.id, messageId: replyMessageId, provider: result.provider, model: result.model, requestId: result.requestId });
      return result.text;
    } catch (caught) {
      if (generation !== turnGen.current || turnOwner.current !== draftOwner) return null;
      keepPartial("interrupted");
      setGenerationStatus(controller.signal.aborted ? "Reply stopped." : "Reply interrupted. Check the original send.");
      setBusy(false);
      if (streamFrame !== null) { cancelAnimationFrame(streamFrame); streamFrame = null; }
      setLiveText("");
      if (turnAbort.current === controller) turnAbort.current = null;
      if (controller.signal.aborted) {
        markDelivery("stopped");
        return null;
      }
      const message = normalizeClientFailureMessage(caught);
      reportTurnError(message, dispatchStarted, caught instanceof DOMException && caught.name === "TimeoutError" ? "chat_timeout" : "unknown", !dispatchStarted);
      return null;
    } finally {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (streamFrame !== null) cancelAnimationFrame(streamFrame);
      clearTurnTimeout();
      if (generation === turnGen.current) {
        setBusy(false);
        if (turnAbort.current === controller) turnAbort.current = null;
        turnInFlight.current = false;
        setTurnChat(null);
      }
    }
  }

  function stopReply() {
    holdChatQueue();
    turnAbort.current?.abort();
  }

  function renameActive(title: string) {
    if (!active) return;
    const next = renameChat(ws, active.id, title);
    if (!next) {
      setError("Name the chat.");
      return;
    }
    setWs(pushAudit(next, "rename_chat", active.id, title.trim()));
    setError(null);
  }


  function downloadImageDataUrl(src: string, alt: string) {
    const link = document.createElement("a");
    const name = imageDownloadName(src, alt);
    if (!name) { setError("Unrecognized image format."); return; }
    link.href = src;
    link.download = name;
    link.click();
  }

  function saveImageToComposer(src: string, alt: string) {
    if (!src.startsWith("data:image/")) {
      setError("Only in-chat data URLs can be saved back into the composer.");
      return;
    }
    setPendingImages((prev) => {
      if (prev.length >= 4) {
        setNotice(null);
        setError("You can attach up to 4 images per message.");
        return prev;
      }
      setError(null);
      setNotice("Image added to the composer.");
      return [...prev, { dataUrl: src, name: alt || `saved-${prev.length + 1}.jpg` }];
    });

  }

  const editBranchInFlight = useRef(false);
  async function editMessage(messageId: string, text: string): Promise<boolean> {
    if (!active || busy || turnInFlight.current || editBranchInFlight.current) return false;
    if (shouldBlockForEmergencyStop(wsRef.current.halted)) {
      reportEmergencyStop(active.id, () => { void editMessage(messageId, text); });
      return false;
    }
    const source = wsRef.current;
    const sourceChat = source.chats.find((chat) => chat.id === active.id);
    editBranchInFlight.current = true;
    try {
      const revised = await createEditedBranch(source, active.id, messageId, text);
      if (turnOwner.current !== draftOwner || wsRef.current.chats.find((chat) => chat.id === active.id) !== sourceChat) return false;
      if ("error" in revised) { setError(revised.error); return false; }
      const branch = revised.chat;
      setWs((current) => ({ ...current, chats: [branch, ...current.chats] }));
      setActiveId(branch.id);
      void deliver(branch, revised.text, { ...wsRef.current, chats: [branch, ...wsRef.current.chats] }, true, snapshotImages(toImageAttachments(revised.images)));
      return true;
    } finally { editBranchInFlight.current = false; }
  }

  function regenerate() {
    if (!active || busy || turnInFlight.current) return;
    if (shouldBlockForEmergencyStop(wsRef.current.halted)) {
      reportEmergencyStop(active.id, () => regenerate());
      return;
    }
    const prepared = prepareRegenerate(wsRef.current, active.id);
    if ("error" in prepared) {
      setError(prepared.error);
      return;
    }
    void deliver(prepared.chat, prepared.text, prepared.ws, true, snapshotImages(toImageAttachments(prepared.images)), {
      replaceReplyId: active.messages.at(-1)?.id,
    });
  }

  function retryLast() {
    if (!active || busy || turnInFlight.current) return;
    const imageRetry = imageRetryPlan(active.messages, active.id);
    if (imageRetry) {
      void runImagine(imageRetry.prompt, active, { retry: true, operationId: imageRetry.operationId });
      return;
    }
    if (shouldBlockForEmergencyStop(wsRef.current.halted)) {
      reportEmergencyStop(active.id, () => retryLast());
      return;
    }
    const prepared = prepareRetry(wsRef.current, active.id);
    if ("error" in prepared) {
      setError(prepared.error);
      return;
    }
    const last = prepared.chat.messages.at(-1);
    if (last?.role !== "user") return;
    const unresolved = last.delivery === "submitted" || last.delivery === "unconfirmed" || last.delivery === "stopped" || last.delivery === "failed";
    if (last.deliveryOperationId && ["submitted", "unconfirmed", "stopped"].includes(last.delivery ?? "")) {
      void reconcileSend(active.id, last.deliveryOperationId);
      return;
    }
    if (unresolved && (!last.deliveryOperationId || !last.deliveryRoute)) {
      setError("The outcome of this earlier send is unknown. Its original send details are unavailable. Review the conversation before starting a new send.");
      return;
    }
    setError(null);
    void deliver(prepared.chat, prepared.text, wsRef.current, true, snapshotImages(toImageAttachments(prepared.images)), {
      operationId: unresolved ? last.deliveryOperationId : undefined,
      recovery: last.deliveryRoute,
    });
  }

  function exportActive(textOnly = false) {
    if (!active) return;
    const packed = exportChat(ws, active.id);
    if ("error" in packed) {
      setError(packed.error);
      return;
    }
    const plain = textOnly ? chatTranscriptText(active) : "";
    const filename = textOnly ? packed.filename.replace(/\.json$/, ".txt") : packed.filename;
    const requested = requestTranscriptDownload(textOnly ? plain : packed.json, filename, textOnly ? "text/plain;charset=utf-8" : "application/json");
    if (!requested) { setError("The transcript download could not be requested. Try again or review the text in Chat settings."); return; }
    setNotice("Transcript download requested. Check browser downloads; saving is not confirmed here.");
    setWs((prev) => pushAudit(prev, "export_chat_request", active.id, filename));
  }

  function runLookup(query: string) {
    const steps = [
      { id: "projects", tool: "list_projects" as const },
      { id: "chats", tool: "list_chats" as const },
      { id: "notes", tool: "search_notes" as const, query },
    ];
    requestProtected("lookup", "workspace-lookup", "Look through this workspace", "Lists projects and chats, then searches notes. It does not call a model or the web.", "Approve lookup", () => {
      const result = runLocalPlan(ws, steps, {
        autonomy: active?.autonomy ?? autonomy,
        halted: ws.halted,
        tokens: Object.fromEntries(steps.map((step) => [step.id, `approve:${step.id}`])),
      });
      setNotice(result.lines.join("\n"));
      setWs((prev) => pushAudit(prev, "workspace_lookup", "local", result.ok ? "finished" : "stopped"));
    });
  }

  async function deliverPlanned(chat: Chat, full: string, source: Workspace, images: ImageAttachment[]): Promise<boolean> {
    if (!selectionLoaded || turnOwner.current !== draftOwner) return false;
    deliverStoredUser.current = false;
    const bot = routeForBotChat(chat, { provider: providerChoice, modelTier });
    const primary = bot.fromBot ? (isLogicRouteId(bot.provider) ? bot.provider : null) : logicRoute ?? (isLogicRouteId(providerChoice) ? providerChoice : null);
    const seats = logicRoutes.map((item) => ({ id: item.id, label: item.label, ready: item.ready, reason: item.reason }));
    const plan = planRouting({ mode: bot.fromBot ? "A" : routingMode, primary, seats, panel: routingPanel });
    if (!plan.ok) {
      setError(plan.reason);
      return false;
    }
    setNotice(plan.note);
    for (let index = 0; index < plan.calls.length; index += 1) {
      const call = plan.calls[index];
      if (!call) return false;
      const textOut = await deliver(chat, full, index === 0 ? source : wsRef.current, false, images, {
        ...(call.route ? { logicRoute: call.route } : {}),
        skipUserMessage: index > 0,
        isolateOutputs: index > 0,
      });
      if (textOut == null) return false;
      if (!bot.provider.startsWith("mcp:") && index === plan.calls.length - 1 && textOut.trim() &&
          currentVoiceScope.current === JSON.stringify([draftOwner, "chat", chat.id]) &&
          !wsRef.current.halted && !document.hidden && !voiceSession.current?.isOpen) {
        const output = autoReadOutput(preferenceStorage);
        if (output) void speak(textOut, "", undefined, undefined, false, output === "browser");
      }
    }
    return true;
  }

  async function sendCommand() {
    if (!selectionLoaded) { setNotice("Loading your model selection. Your draft is ready to send when it finishes."); return; }
    if (busy || turnInFlight.current) return;
    const text = draft.trim();
    const images = snapshotImages(pendingImagesRef.current);
    const file = staged;
    const gate = canSend({ halted: wsRef.current.halted, busy });
    if (!gate.ok) {
      if (wsRef.current.halted) {
        reportEmergencyStop("command", () => {
          setDraft(text);
          if (file) setStaged(file);
          setPendingImages(images);
          void sendCommand();
        });
      } else {
        setError(gate.reason);
      }
      return;
    }
    if (!file && !images.length) {
      if (turnInFlight.current) { setNotice("The previous command is still being checked. Your draft is unchanged."); return; }
      turnInFlight.current = true;
      let attempt: Awaited<ReturnType<typeof operator.executeComposer>>;
      try {
        attempt = await operator.executeComposer(text, { notionWorkspaceId: active?.notionWorkspaceId, chatId: active?.id });
      } finally {
        turnInFlight.current = false;
      }
      if (turnOwner.current !== draftOwner || attempt.status === "stale") return;
      if (attempt.status === "busy") { setNotice("The previous command is still being checked. Your draft is unchanged."); return; }
      if (attempt.status === "error") { setError("The command outcome could not be confirmed. Check activity before retrying; your draft is unchanged."); return; }
      const receipt = attempt.receipt;
      if (receipt !== null) {
        setDraft(current => current === draft ? "" : current); setNotice(receipt);
        const notionStarted = receipt === "Notion request started in this conversation. Search results will appear here; page writes still require exact-page confirmation.";
        if (active && !/\bmcp tools?\b/i.test(text) && !notionStarted) recordToolTurn(active, text, receipt);
        else if (!active && !notionStarted && receipt && operator.isToolRequest(text) && turnOwner.current === draftOwner) {
          const source = wsRef.current;
          const { chat } = createChat(source, { memory: memoryChoice, autonomy, temporary, projectId: projectChoice || null, personalityId: defaultPersonalityId });
          wsRef.current = { ...source, chats: [chat, ...source.chats] };
          setWs(previous => ({ ...previous, chats: [chat, ...previous.chats] }));
          recordToolTurn(chat, text, receipt);
          setActiveId(chat.id);
          setView("chat");
        }
        return;
      }
    }
    const imaginePrompt = parseImagineCommand(text);
    if (imaginePrompt !== null) {
      if (!imaginePrompt) {
        setError("Write a prompt after /imagine.");
        return;
      }
      await runImagine(imaginePrompt, null);
      return;
    }
    const spokenImage = text.match(/^(?:please\s+)?(?:generate|draw|make|create)(?:\s+me)?(?:\s+an|\s+a)?\s+(?:image|picture|photo)(?:\s+of)?\s+(.+)$/i);
    if (spokenImage?.[1]) {
      await runImagine(spokenImage[1], null);
      return;
    }
    const plan = commandSendPlan({
      liveHalted: wsRef.current.halted,
      text,
      imageCount: images.length,
    });
    if (plan === "empty") {
      setError("Write what you want to work on.");
      return;
    }
    if (plan === "blocked") {
      const snapshot = text;
      const heldFile = file;
      const imageSnapshot = images;
      reportEmergencyStop("command", () => {
        setDraft(snapshot);
        if (heldFile) setStaged(heldFile);
        setPendingImages(imageSnapshot);
        void sendCommand();
      });
      return;
    }
    const routePlan = planRouting({
      mode: routingMode,
      primary: logicRoute ?? (isLogicRouteId(providerChoice) ? providerChoice : null),
      seats: logicRoutes.map((item) => ({ id: item.id, label: item.label, ready: item.ready, reason: item.reason })),
      panel: routingPanel,
    });
    if (!routePlan.ok) {
      setError(routePlan.reason);
      return;
    }
    const made = createChat(ws, {
      memory: memoryChoice,
      autonomy,
      temporary,
      projectId: projectChoice || null,
      personalityId: defaultPersonalityId,
    });
    const attached = file ? `\n\nAttached file ${file.name}:\n${file.text}` : "";
    const full = `${text || (images.length ? "Describe the attached image." : "")}${attached}`;
    if (full.length > MAX_CHAT_MESSAGE_TEXT_CHARS) {
      setError(`The message and attached text exceed the ${MAX_CHAT_MESSAGE_TEXT_CHARS.toLocaleString()}-character safe limit. The original draft remains available.`);
      return;
    }
    setDraft("");
    setStaged(null);
    setPendingImages([]);
    const source = { ...ws, chats: [made.chat, ...ws.chats] };
    setActiveId(made.chat.id);
    if (!wsRef.current.chats.some((item) => item.id === made.chat.id)) {
      wsRef.current = { ...wsRef.current, chats: [made.chat, ...wsRef.current.chats] };
    }
    setView("chat");
    setWs((prev) => {
      let next = { ...prev, chats: [made.chat, ...prev.chats] };
      if (file && !made.chat.temporary) next = addLocalFile(next, { name: file.name, text: file.text, projectId: projectChoice || null });
      return pushAudit(next, "create_chat", made.chat.id, `memory ${made.chat.memory}; ${made.chat.autonomy}`);
    });
    if (settleIntent(made.chat, full, source)) return;
    const effortPath = resolveSendPath(composerEffort);
    if (effortPath.notice) setNotice(effortPath.notice);
    const finished = await deliverPlanned(made.chat, full, { ...ws, chats: [made.chat, ...ws.chats] }, images);
    if (!finished && !deliverStoredUser.current) {
      const scope = JSON.stringify([draftOwner, made.chat.id, made.chat.temporary]);
      const persist = Boolean(draftOwner) && !made.chat.temporary;
      setDraftInScope(scope, persist, (current) => current || text);
      if (file) setStagedInScope(scope, persist, (current) => current ?? file);
      if (images.length) setImagesInScope(scope, persist, (current) => current.length ? current : images);
    }
    if (finished) await releaseNextCue(made.chat.id);
  }

  async function startResearch(question = researchText, retry?: ResearchReport, operationId = crypto.randomUUID(), projectId: string | null = retry ? retry.projectId ?? null : active?.projectId ?? null) {
    const query = question.trim();
    if (turnOwner.current !== draftOwner || !draftOwner) return;
    if (!query || researchFlight.current) return;
    if (wsRef.current.halted) {
      reportEmergencyStop("search", () => {
        void startResearch(query, retry, operationId, projectId);
      });
      return;
    }
    researchFlight.current = true;
    const researchGeneration = researchRunGuard.current.begin();
    setResearchPending(true);
    try {
      const result: ResearchResult = await searchWeb({ data: { query, operationId, projectId, expectedOwnerId: draftOwner, researchEvidence: true, saveToAccount: !retry || Boolean(retry.accountReceipt), reportId: retry?.accountReceipt?.reportId, expectedRevision: retry?.accountReceipt?.revision, freeOnly: researchFreeOnly, deep: researchDepth === "auto" ? undefined : researchDepth === "deep", routeFingerprint: retry?.providerIdentity?.routeFingerprint, retryQueries: retry?.steps?.filter((step) => !step.ok).map((step) => step.query) } });
      if (!draftOwner || turnOwner.current !== draftOwner || !researchRunGuard.current.current(researchGeneration)) return;
      setError(null);
      setWs((prev) => pushAudit(prev, result.configured && result.ok ? "research_result" : "research_refused", "search", result.ok ? `${result.citations.length} sources` : "no citation"));
      if (!result.ok && (!retry || !result.steps?.length)) {
        reportFailure(result.error || "Research refused. No citations were created.", "research_failed", "search", null, "none", null, { operationId, subsystem: "research", stage: "response", operationKind: "generation", retryPolicy: "review", outcome: result.partial ? "partial" : "unknown", provider: result.route?.provider, bindings: { reportId: result.persistence?.reportId, revision: result.route?.configurationRevision } });
      } else {
        const report = { ...makeResearchReport(query, result, retry), projectId };
        setActiveResearchId(report.id);
        setResearchReportQuestion(query);
        setResearchCitations(report.citations);
        setResearchNote(report.summary);
        setResearchSteps(report.steps);
        const saved = saveResearchReport(localStorage, draftOwner, researchHistory, report);
        setResearchHistory(saved.history);
        setError(saved.saved ? null : saved.error);
      }
    } catch (caught) {
      if (!researchRunGuard.current.current(researchGeneration) || turnOwner.current !== draftOwner) return;
      const message = caught instanceof Error ? caught.message : "The search did not run. No citations were created.";
      reportFailure(message, "research_failed", "search", null, "none", null, { operationId, subsystem: "research", stage: "response", operationKind: "generation", retryPolicy: "review", outcome: "unknown", bindings: { reportId: retry?.id } });
    } finally {
      if (researchRunGuard.current.current(researchGeneration)) { researchFlight.current = false; setResearchPending(false); }
    }
  }

  async function runPlanner(replay?: AgentRequestSnapshot) {
    if (ws.halted || agentBusy) return;
    if (!draftOwner || (replay && replay.ownerId !== draftOwner)) return;
    const goal = replay?.goal ?? agentGoal.trim();
    if (!goal) {
      setAgentNote("Write what the agent should do.");
      return;
    }
    const plannerImages = replay ? [] : pendingImages;
    const native = isNativeAgentRead(goal, plannerImages.length, !!replay);
    if (currentFreeOnly.current && !native) { setAgentNote("Free-only mode is on. This action uses a separate xAI provider that may charge. Explicit connected-account reads do not use a model."); return; }
    const plannerScope = !native && active && !active.temporary ? workspaceForChat(ws, active) : emptyWorkspace();
    let requestSnapshot: AgentRequestSnapshot;
    try {
      requestSnapshot = replay ?? snapshotAgentRequest(draftOwner, `agent:${crypto.randomUUID()}`, {
        goal, modelTier, projectId: active && !active.temporary ? active.projectId ?? null : null, freeOnly: currentFreeOnly.current,
        chatId: active && !active.temporary ? active.id : undefined, notionWorkspaceId: active?.notionWorkspaceId,
        projects: plannerScope.projects.map(project => project.name), chats: plannerScope.chats.map(chat => chat.title), notes: plannerScope.memories.map(note => note.text),
        images: plannerImages.map(image => ({ dataUrl: image.dataUrl, name: image.name, origin: image.origin })),
      });
    } catch (cause) { setAgentNote(cause instanceof Error ? cause.message : "The complete agent request could not be prepared."); return; }
    agentAbort.current?.abort();
    const controller = new AbortController();
    agentAbort.current = controller;
    setAgentBusy(true);
    setAgentNote(null);
    setAgentLog([]);
    setAgentModelReceipts([]);
    setAgentImages([]);
    if (!replay) { pendingImagesRef.current = []; setPendingImages([]); }
    const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) ?? "";
    const token = getBearerToken();
    try {
      const response = await fetch(`${prefix}/api/mind/agent`, {
        method: "POST",
        signal: controller.signal,
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: requestSnapshot.body,
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        text?: string;
        error?: string;
        log?: { step: number; tool: string; ok: boolean; detail: string }[];
        model?: string;
        modelTier?: string;
        resolvedTier?: string;
        images?: { dataUrl: string; name?: string; mime?: string }[];
        operationId?: string;
        dispatched?: boolean;
        retryable?: boolean;
        approvalId?: string;
        modelRounds?: unknown;
      };
      if (controller.signal.aborted || turnOwner.current !== requestSnapshot.ownerId) return;
      if (canRetryAgentRequest(requestSnapshot, draftOwner, payload)) {
        if (plannerImages.length) appendPendingImagesBounded(pendingImagesRef, setPendingImages, plannerImages, setError, "You can attach up to 4 images per message. Some previous attachments could not be restored.");
        reportFailure(payload.error || "The agent request was refused before dispatch.", "agent_request_not_sent", requestSnapshot.operationId, () => { void runPlanner(requestSnapshot); });
      }
      setAgentLog(payload.log ?? []);
      setAgentModelReceipts(summarizeAgentModelRounds(payload.modelRounds));
      const modelBit = payload.model ? ` Requested model ${payload.model}${payload.resolvedTier ? ` (${payload.modelTier ?? requestSnapshot.modelTier}→${payload.resolvedTier})` : ""}.` : "";
      const agentImages: ImageAttachment[] = (payload.images ?? [])
        .filter((image) => typeof image.dataUrl === "string" && image.dataUrl.startsWith("data:image/"))
        .map((image, index) => ({
          dataUrl: image.dataUrl,
          origin: "generated" as const,
          name: image.name || `imagine-${index + 1}.jpg`,
          mime: image.mime,
        }));
      if (agentImages.length) {
        appendPendingImagesBounded(pendingImagesRef, setPendingImages, agentImages, setError, "You can attach up to 4 images per message. Extra generated images remain available below.");
        setAgentImages(agentImages);
      } else {
        setAgentImages([]);
      }
      setAgentNote((payload.ok ? payload.text ?? "" : payload.error || "The planner did not finish.") + (payload.ok ? modelBit : "") + (agentImages.length ? ` · ${agentImages.length} image available below.` : ""));
      setWs((prev) => pushAudit(prev, "agent_plan", "bounded", payload.ok ? (agentImages.length ? "finished+imagine" : "finished") : "stopped"));
    } catch {
      if (turnOwner.current !== requestSnapshot.ownerId) return;
      if (controller.signal.aborted) setAgentNote("Stopped. The unfinished reply was not saved.");
      else setAgentNote("The planner did not finish. Nothing was marked finished.");
    } finally {
      if (agentAbort.current === controller) {
        agentAbort.current = null;
        if (turnOwner.current === requestSnapshot.ownerId) setAgentBusy(false);
      }
    }
  }

  function holdQueueRows(previous: CuedMessage[]) {
    return readCue(previous).map(row => {
      cueRef.current.delete(row.id);
      return { ...row, paused: true };
    });
  }

  function receiveDeviceCue(row: CuedMessage) {
    let accepted = false;
    const persisted = setQueuedDrafts(previous => {
      const next = receiveTransferredCue(previous, row);
      accepted = next !== null;
      return next ?? previous;
    });
    return persisted && accepted;
  }

  function holdChatQueue() {
    setQueuedDrafts(holdQueueRows);
  }

  function holdConversationQueue(chat: Chat) {
    if (!draftOwner || turnOwner.current !== draftOwner) return;
    setQueueInScope(JSON.stringify([draftOwner, chat.id, chat.temporary]), !chat.temporary, holdQueueRows);
  }

  async function releaseNextCue(chatId: string) {
    if (wsRef.current.halted || turnInFlight.current || !draftOwner || turnOwner.current !== draftOwner) return;
    const chat = wsRef.current.chats.find(item => item.id === chatId && !item.archived);
    if (!chat) return;
    if (document.hidden || currentVoiceScope.current !== JSON.stringify([draftOwner, "chat", chatId])) {
      holdConversationQueue(chat);
      return;
    }
    const scope = JSON.stringify([draftOwner, chat.id, chat.temporary]);
    const claimed: { row?: CuedMessage; runtime?: QueueDispatch } = {};
    const claimSaved = setQueueInScope(scope, !chat.temporary, previous => {
      const rows = readCue(previous);
      const row = rows.find(item => item.paused === false);
      if (!row) return previous;
      const runtime = cueRef.current.get(row.id);
      if (!runtime || runtime.projectId !== chat.projectId) {
        return rows.map(item => ({ ...item, paused: true }));
      }
      claimed.row = row;
      claimed.runtime = runtime;
      return rows.map(item => item.id === row.id ? { ...item, claimed: true, paused: true } : item);
    });
    const { row, runtime } = claimed;
    if (!claimSaved || !row || !runtime) return;
    cueRef.current.delete(row.id);
    const finished = await runtime.dispatch(chat, wsRef.current, row.text);
    if (turnOwner.current !== draftOwner) return;
    setQueueInScope(scope, !chat.temporary, previous => {
      const rows = readCue(previous);
      if (finished || deliverStoredUser.current) return dropCued(rows, row.id);
      return rows.map(item => ({ ...item, paused: true, claimed: item.id === row.id ? false : item.claimed }));
    });
    if (!finished) return;
    await releaseNextCue(chatId);
  }

  function addChatQueue(waitForReply: boolean) {
    if ((view === "chat" && active?.archived) || !draftOwner || accountPending || wsRef.current.halted) return;
    const text = draft.trim();
    if (parseImagineCommand(text) !== null || /^\//.test(text)) {
      setError("Review slash commands in the composer before sending.");
      return;
    }
    const attachments = { file: staged ?? undefined, images: pendingImages };
    const hasAttachments = hasCueAttachments(attachments);
    if (!text && !hasAttachments) return;
    const autoDispatch = waitForReply && !hasAttachments && Boolean(active);
    const id = crypto.randomUUID();
    let issue: string | undefined;
    const saved = setQueuedDrafts(previous => {
      const result = cueMessage(readCue(previous), { id, text, paused: !autoDispatch, ...(hasAttachments ? { attachments } : {}) });
      issue = result.error;
      return issue ? previous : result.queue;
    });
    if (issue) { setError(issue); return; }
    if (!saved) {
      setError("Browser storage is full or unavailable. Your draft and attachments are still in the composer.");
      return;
    }
    if (autoDispatch && active) cueRef.current.set(id, { projectId: active.projectId, dispatch: (chat, source, words) => deliverPlanned(chat, words, source, []) });
    setDraft("");
    if (hasAttachments) {
      setStaged(null);
      setPendingImages([]);
    }
    setError(null);
    setNotice(null);
  }

  function restoreChatQueue(id: string) {
    if (draft.length || staged || pendingImages.length) return false;
    const row = readCue(queuedDrafts).find(item => item.id === id && !item.claimed);
    if (!row || (!row.text.trim() && !hasCueAttachments(row.attachments))) return false;
    if (!setQueuedDrafts(previous => dropCued(readCue(previous), id))) return false;
    cueRef.current.delete(id);
    setDraft(row.text);
    setStaged(row.attachments?.file ?? null);
    setPendingImages(row.attachments?.images ?? []);
    if (row.attachmentsUnavailable) setNotice("Some saved attachments are unavailable. Review the recovered text and attach the files again before sending.");
    return true;
  }

  async function sendInChat(hold = false) {
    if (!selectionLoaded) { setNotice("Loading your model selection. Your draft is ready to send when it finishes."); return; }
    if (wsRef.current.halted) { setError("Emergency stop is on."); return; }
    if (hold || busy || turnInFlight.current) {
      addChatQueue(!hold && turnChat?.chatId === active?.id && turnChat?.ownerId === draftOwner && turnInFlight.current);
      return;
    }
    if (!active) {
      void sendCommand();
      return;
    }
    const text = draft.trim();
    const images = snapshotImages(pendingImagesRef.current);
    const file = staged;
    const gate = canSend({ halted: wsRef.current.halted, busy });
    if (!gate.ok) {
      if (wsRef.current.halted) {
        reportEmergencyStop(active.id, () => {
          setDraft(text);
          if (file) setStaged(file);
          setPendingImages(images);
          void sendInChat();
        });
      } else {
        setError(gate.reason);
      }
      return;
    }
    if (!file && !images.length) {
      if (turnInFlight.current) { setNotice("The previous command is still being checked. Your draft is unchanged."); return; }
      turnInFlight.current = true;
      let attempt: Awaited<ReturnType<typeof operator.executeComposer>>;
      try {
        attempt = await operator.executeComposer(text, { notionWorkspaceId: active?.notionWorkspaceId, chatId: active?.id });
      } finally {
        turnInFlight.current = false;
      }
      if (turnOwner.current !== draftOwner || attempt.status === "stale") return;
      if (attempt.status === "busy") { setNotice("The previous command is still being checked. Your draft is unchanged."); return; }
      if (attempt.status === "error") { setError("The command outcome could not be confirmed. Check activity before retrying; your draft is unchanged."); return; }
      const receipt = attempt.receipt;
      if (receipt !== null) {
        setDraft(current => current === draft ? "" : current); setNotice(receipt);
        if (active && !/\bmcp tools?\b/i.test(text) && receipt !== "Notion request started in this conversation. Search results will appear here; page writes still require exact-page confirmation.") recordToolTurn(active, text, receipt);
        return;
      }
    }
    const imaginePrompt = parseImagineCommand(text);
    if (imaginePrompt !== null) {
      if (!imaginePrompt) {
        setError("Write a prompt after /imagine.");
        return;
      }
      await runImagine(imaginePrompt, active);
      return;
    }
    const plan = commandSendPlan({
      liveHalted: wsRef.current.halted,
      text: text || (file ? file.name : ""),
      imageCount: images.length,
    });
    if (plan === "empty") return;
    if (plan === "blocked") {
      const snapshot = text;
      const heldFile = file;
      const chatId = active.id;
      const imageSnapshot = images;
      reportEmergencyStop(chatId, () => {
        setDraft(snapshot);
        if (heldFile) setStaged(heldFile);
        setPendingImages(imageSnapshot);
        void sendInChat();
      });
      return;
    }
    const chatPlan = planRouting({
      mode: effectiveRoute.fromBot ? "A" : routingMode,
      primary: isLogicRouteId(effectiveProvider) ? effectiveProvider : null,
      seats: logicRoutes.map((item) => ({ id: item.id, label: item.label, ready: item.ready, reason: item.reason })),
      panel: routingPanel,
    });
    if (!chatPlan.ok) {
      setError(chatPlan.reason);
      return;
    }
    const attached = file ? `\n\nAttached file ${file.name}:\n${file.text}` : "";
    const full = `${text || (images.length ? "Describe the attached image." : "Read the attached file.")}${attached}`;
    if (active.persistentMode?.enabled) {
      if (!active.agentId || active.temporary || active.archived) { setError("Persistent Mode requires an active saved bot chat."); return; }
      if (file || images.length) { setError("Persistent tasks currently accept text only. Turn Persistent Mode off to send attachments."); return; }
      if (!full.trim()) return;
      const queued = queuePersistentChatTask(wsRef.current, active, full);
      if (!queued.ok) { setError(queued.error); return; }
      setWs(queued.workspace); setDraft(""); setStaged(null); setPendingImages([]); setNotice(`Persistent task queued: ${queued.runId}. Open Runs to monitor it.`); return;
    }
    if (full.length > MAX_CHAT_MESSAGE_TEXT_CHARS) {
      setError(`The message and attached text exceed the ${MAX_CHAT_MESSAGE_TEXT_CHARS.toLocaleString()}-character safe limit. The original draft remains available.`);
      return;
    }
    setDraft("");
    setStaged(null);
    setPendingImages([]);
    const source = ws;
    if (settleIntent(active, full, source)) {
      if (file && !active.temporary) setWs((prev) => addLocalFile(prev, { name: file.name, text: file.text, projectId: active.projectId }));
      holdConversationQueue(active);
      return;
    }
    if (file && !active.temporary) {
      setWs((prev) => addLocalFile(prev, { name: file.name, text: file.text, projectId: active.projectId }));
    }
    const effortPath = resolveSendPath(composerEffort);
    if (effortPath.notice) setNotice(effortPath.notice);
    const finished = await deliverPlanned(active, full, ws, images);
    if (!finished) holdConversationQueue(active);
    if (!finished && !deliverStoredUser.current) {
      setDraft((current) => current || text);
      if (file) setStaged((current) => current ?? file);
      if (images.length) setPendingImages((current) => current.length ? current : images);
    }
    if (finished) await releaseNextCue(active.id);
  }

  async function runImagine(promptRaw?: string, targetChat: Chat | null = active, opts?: { retry?: boolean; operationId?: string }) {
    if (currentFreeOnly.current) { setError("Free-only mode is on. This action uses a separate xAI provider that may charge."); return; }
    if (imagineInFlight.current || busy) return;
    const prompt = (promptRaw ?? draft).trim();
    if (!prompt) {
      setError("Write a prompt for Imagine, or use /imagine <prompt>.");
      return;
    }
    if (shouldBlockForEmergencyStop(wsRef.current.halted)) {
      reportEmergencyStop("imagine", () => {
        void runImagine(prompt, targetChat, opts);
      });
      return;
    }
    if (!opts?.retry) setDraft("");
    setError(null);
    setBusy(true);
    setLiveText("");
    const token = getBearerToken();
    const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) ?? "";
    let chat = targetChat;
    if (!chat) {
      if (opts?.retry) {
        setBusy(false);
        return;
      }
      const made = createChat(ws, {
        memory: memoryChoice,
        autonomy,
        temporary,
        projectId: projectChoice || null,
        personalityId: defaultPersonalityId,
      });
      chat = made.chat;
      setActiveId(made.chat.id);
      setView("chat");
      setWs((prev) =>
        pushAudit({ ...prev, chats: [made.chat, ...prev.chats] }, "create_chat", made.chat.id, `imagine; memory ${made.chat.memory}`),
      );
    }
    const chatId = chat.id;
    const imageOperationId = opts?.operationId ?? crypto.randomUUID();
    const imageScope = JSON.stringify([draftOwner, chatId, chat.temporary]);
    const persistImages = Boolean(draftOwner) && !chat.temporary;
    if (!targetChat && pendingImages.length) setImagesInScope(imageScope, persistImages, pendingImages);
    if (!opts?.retry) {
      const userMsg = {
        id: crypto.randomUUID(), mediaOperationId: imageOperationId,
        role: "user" as const,
        content: `/imagine ${prompt}`,
        at: new Date().toISOString(),
      };
      setWs((prev) => ({
        ...prev,
        chats: prev.chats.map((item) =>
          item.id === chatId
            ? {
                ...item,
                title: item.messages.length ? item.title : prompt.replace(/\s+/g, " ").slice(0, 48),
                messages: [...item.messages, userMsg],
              }
            : item,
        ),
      }));
    }
    const rememberImagineFailure = (
      failure: ReturnType<typeof imageGenerationFailure>,
      receipt?: { provider?: string; model?: string },
    ) => {
      setWs((prev) => ({
        ...prev,
        chats: prev.chats.map((item) =>
          item.id === chatId
            ? {
                ...item,
                messages: [
                  ...item.messages,
                  {
                    id: crypto.randomUUID(),
                    role: "assistant" as const,
                    kind: "error" as const,
                    content: failure.message,
                    at: new Date().toISOString(),
                    provider: receipt?.provider?.trim() || undefined,
                    model: receipt?.model?.trim() || undefined,
                  },
                ],
              }
            : item,
        ),
      }));
      setWs((prev) => pushAudit(prev, "image_generation_failed", chatId, failure.message));
    };
    imagineInFlight.current = true;
    try {
      const response = await fetch(`${prefix}/api/mind/media/generate`, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ prompt, model: imagineModel, operationId: imageOperationId, taskId: imageOperationId, projectId: chat.projectId, n: 1, freeOnly: currentFreeOnly.current }),
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        error?: string;
        provider?: string;
        model?: string;
        images?: { dataUrl: string; mime?: string; name?: string }[];
      };
      if (turnOwner.current !== draftOwner) return;
      if (!response.ok || !payload.ok || !payload.images?.length) {
        rememberImagineFailure(
          imageGenerationFailure({
            mode: "generate",
            prompt,
            status: response.status,
            serverError: payload.error || "",
            n: 1,
            target: `imagine:${chatId}`,
          }),
          { provider: payload.provider, model: payload.model },
        );
        return;
      }
      const images: ImageAttachment[] = payload.images.map((image, index) => ({
        dataUrl: image.dataUrl,
        origin: "generated",
        name: image.name || `imagine-${index + 1}.jpg`,
        mime: image.mime,
      }));
      const model = payload.model?.trim();
      const provider = payload.provider?.trim() || "xai";
      setImagesInScope(imageScope, persistImages, (previous) => {
        if (previous.length + images.length > 4) {
          setNotice("Image created in this chat. The composer is full.");
          return previous;
        }
        setNotice("Image created and added to the composer.");
        return [...previous, ...images];
      });
      setError(null);
      setWs((prev) => {
        const next = {
          ...prev,
          chats: prev.chats.map((item) =>
            item.id === chatId
              ? {
                  ...item,
                  messages: [
                    ...item.messages,
                    {
                      id: crypto.randomUUID(),
                      role: "assistant" as const,
                      content: model ? `Generated with ${model}.` : "Image generated. The provider did not report a model.",
                      at: new Date().toISOString(),
                      provider,
                      model,
                      images: images.map((image) => ({ dataUrl: image.dataUrl, name: image.name, origin: image.origin, lineage: image.lineage, preparation: image.preparation })),
                    },
                  ],
                }
              : item,
          ),
        };
        return pushAudit(next, "imagine_generate", chatId, model || "model unreported");
      });
    } catch (caught) {
      if (turnOwner.current !== draftOwner) return;
      const normalized = normalizeClientFailureMessage(caught);
      rememberImagineFailure(
        imageGenerationFailure({
          mode: "generate",
          prompt,
          caughtMessage: normalized,
          n: 1,
          target: `imagine:${chatId}`,
        }),
      );
    } finally {
      imagineInFlight.current = false;
      setBusy(false);
      setLiveText("");
    }
  }

  function commitVideoJob(job: VideoJob) {
    if (!draftOwner || turnOwner.current !== draftOwner || job.ownerId !== draftOwner || job.state !== "completed" || !job.url) return;
    setWs((previous) => ({ ...previous, chats: previous.chats.map((chat) => chat.id === job.chatId && !chat.messages.some((message) => message.id === `video:${job.operationId}`)
      ? { ...chat, messages: [...chat.messages, { id: `video:${job.operationId}`, role: "assistant" as const, content: `Generated with ${job.model}. The provider link may expire. Open Media settings and recovery to save a copy on this device.`, at: job.updatedAt, model: job.model, provider: "xai", videoUrl: job.url }] }
      : chat) }));
    setVideoStatus({ chatId: job.chatId, text: "Video is ready in its original conversation. Its saved operation is available in Media recovery." });
  }

  async function runVideo(promptRaw?: string) {
    if (currentFreeOnly.current) { setError("Free-only mode is on. Video generation uses a separately billed provider."); return; }
    if (videoInFlight.current || !draftOwner) return;
    const prompt = (promptRaw ?? draft).trim();
    if (!prompt) { setError("Write what the video should show, then send."); return; }
    if (shouldBlockForEmergencyStop(wsRef.current.halted)) { reportEmergencyStop("video", () => { void runVideo(prompt); }); return; }
    const owner = draftOwner;
    let chat = active;
    if (!chat) {
      const made = createChat(wsRef.current, { memory: memoryChoice, autonomy, temporary, projectId: projectChoice || null, personalityId: defaultPersonalityId });
      chat = made.chat;
      setActiveId(chat.id);
      setWs((previous) => pushAudit({ ...previous, chats: [made.chat, ...previous.chats] }, "create_chat", made.chat.id, "video"));
    }
    const chatId = chat.id, operationId = crypto.randomUUID();
    setView("chat"); setDraft(""); setError(null);
    setVideoStatus({ chatId, text: "Submitting the video with a saved recovery reference. No automatic generation retry will occur." });
    setWs((previous) => ({ ...previous, chats: previous.chats.map((item) => item.id === chatId
      ? { ...item, title: item.messages.length ? item.title : prompt.replace(/\s+/g, " ").slice(0, 48), messages: [...item.messages, { id: `${operationId}:prompt`, role: "user" as const, content: `/video ${prompt}`, at: new Date().toISOString() }] }
      : item) }));
    videoInFlight.current = true;
    const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) ?? "";
    const context = { ownerId: owner, currentOwner: () => turnOwner.current, storage: preferenceStorage, bearer: getBearerToken(), endpoint: `${prefix}/api/mind/media/generate` };
    try {
      const started = await beginRecoverableVideo({ operationId, chatId, projectId: chat.projectId || undefined, taskId: operationId, prompt, settings: loadVideoSettings(preferenceStorage), temporary: chat.temporary === true, freeOnly: currentFreeOnly.current }, context);
      if (turnOwner.current !== owner) return;
      if (!started.ok) {
        setVideoStatus({ chatId, text: started.error, failed: true });
        return;
      }
      if (started.state === "pending") {
        setVideoStatus({ chatId, text: "The saved video job is rendering. You can leave this view and resume status checks in Media recovery." });
      }
      const result = started.state === "done" ? started : await pollRecoverableVideo(started.job, context);
      if (turnOwner.current !== owner) return;
      if (result.ok && result.state === "done") commitVideoJob(result.job);
      else setVideoStatus({ chatId, text: result.ok ? "The saved job is still rendering. Resume its status checks in Media recovery." : result.error, failed: !result.ok });
    } catch {
      if (turnOwner.current === owner) {
        setVideoStatus({ chatId, text: "Video status is unavailable. Check the saved operation in Media recovery before starting another generation.", failed: true });
      }
    }
    finally { videoInFlight.current = false; }
  }

  async function openImagineEditor(image: string, targetChatId = active?.id ?? null) {
    if (!draftOwner) return;
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const resolved = await resolveEditableImage({ source: image, ownerId: draftOwner, currentOwner: () => turnOwner.current, authorizedImages: [...wsRef.current.chats.flatMap((chat) => chat.messages.flatMap((message) => message.images || [])), ...pendingImages], getOwnedBlob: (id) => accountImageStore(draftOwner).getOwned(id) });
    if (turnOwner.current !== draftOwner) return;
    if (!resolved.ok) { setError(resolved.error); return; }
    setImagineEditError(null);
    setImagineEdit({ image: resolved.image.dataUrl, source: resolved.image, chatId: targetChatId, draftScope, text: "", operationId: crypto.randomUUID(), returnFocus });
  }

  function closeImagineEditor() {
    const focus = imagineEdit?.returnFocus;
    setImagineEdit(null);
    setImagineEditError(null);
    requestAnimationFrame(() => focus?.focus());
  }

  async function runImagineEdit(imageDataUrl: string, promptRaw: string) {
    if (currentFreeOnly.current) { setImagineEditError("Free-only mode is on. This action uses a separate xAI provider that may charge."); return; }
    if (imagineInFlight.current || busy) return;
    const prompt = promptRaw.trim();
    if (!prompt) {
      setImagineEditError("Describe the edit you want to generate.");
      return;
    }
    if (!imageDataUrl.startsWith("data:image/")) {
      setImagineEditError("Choose an image stored directly in this chat.");
      return;
    }
    if (shouldBlockForEmergencyStop(wsRef.current.halted)) {
      setImagineEditError("The emergency stop is active. Close this dialog to clear the stop, then reopen the editor.");
      return;
    }
    const targetChatId = imagineEdit?.chatId ?? null;
    const targetDraftScope = imagineEdit?.draftScope;
    if (targetChatId && !wsRef.current.chats.some((chat) => chat.id === targetChatId)) { setImagineEditError("The original conversation was removed. No edit was sent."); return; }
    setImagineEditError(null);
    setBusy(true);
    const token = getBearerToken();
    const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) ?? "";
    imagineInFlight.current = true;
    try {
      const response = await fetch(`${prefix}/api/mind/media/generate`, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ prompt, model: imagineModel, image: imageDataUrl, operationId: imagineEdit?.operationId, taskId: imagineEdit?.operationId, projectId: wsRef.current.chats.find((chat) => chat.id === targetChatId)?.projectId ?? null, mode: "edit", n: 1, freeOnly: currentFreeOnly.current }),
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        error?: string;
        model?: string;
        images?: { dataUrl: string; mime?: string; name?: string }[];
      };
      if (turnOwner.current !== draftOwner) return;
      if (!response.ok || !payload.ok || !payload.images?.length) {
        const failure = imageGenerationFailure({
          mode: "edit",
          prompt,
          status: response.status,
          serverError: payload.error || "",
          imageDataUrl,
          n: 1,
        });
        setImagineEditError(failure.message);
        setWs((previous) => pushAudit(previous, failure.kind, failure.target, failure.message));
        return;
      }
      const images: ImageAttachment[] = payload.images.map((image, index) => ({
        dataUrl: image.dataUrl,
        ...(imagineEdit?.source ? { lineage: imageEditLineage(imagineEdit.source, prompt, payload.model || "unreported") } : {}),
        origin: "edited",
        name: image.name || `imagine-edit-${index + 1}.jpg`,
        mime: image.mime,
      }));
      if (!targetChatId) {
        if (uploadDestination.current.scope !== targetDraftScope) { setImagineEdit((current) => current && { ...current, result: images[0] }); setImagineEditError("Your composer destination changed. Download the edited image before closing; it was not attached to another conversation."); return; }
        setPendingImages((previous) => {
          if (previous.length + images.length > 4) {
            setImagineEdit((previousEdit) => previousEdit && { ...previousEdit, result: images[0] });
            setImagineEditError("The composer is full. Download the edited image before closing.");
            return previous;
          }
          closeImagineEditor();
          setNotice("Edited image added to the composer.");
          return [...previous, ...images];
        });
      } else {
        closeImagineEditor();
        setNotice("Edited image added to this chat.");
      }
      setError(null);
      if (targetChatId) {
        const chatId = targetChatId;
        setWs((prev) => ({
          ...prev,
          chats: prev.chats.map((item) =>
            item.id === chatId
              ? {
                  ...item,
                  messages: [
                    ...item.messages,
                    {
                      id: crypto.randomUUID(),
                      role: "user" as const,
                      content: `Edit with Imagine: ${prompt}`,
                      at: new Date().toISOString(),
                    },
                    {
                      id: crypto.randomUUID(),
                      role: "assistant" as const,
                      content: payload.model ? `Edited with ${payload.model}.` : "Image edited. The provider did not report a model.",
                      at: new Date().toISOString(),
                      model: payload.model,
                      images: images.map((image) => ({ dataUrl: image.dataUrl, name: image.name, origin: image.origin, lineage: image.lineage, preparation: image.preparation })),
                    },
                  ],
                }
              : item,
          ),
        }));
      }
    } catch (caught) {
      if (turnOwner.current !== draftOwner) return;
      const normalized = normalizeClientFailureMessage(caught);
      const failure = imageGenerationFailure({
        mode: "edit",
        prompt,
        caughtMessage: normalized,
        imageDataUrl,
        n: 1,
      });
      setImagineEditError(failure.message);
      setWs((previous) => pushAudit(previous, failure.kind, failure.target, failure.message));
    } finally {
      imagineInFlight.current = false;
      setBusy(false);
    }
  }
  function enableMemory() {
    if (armMemory === "composer") {
      setMemoryChoice("on");
      setArmMemory(null);
      return;
    }
    if (!armMemory) return;
    const id = armMemory;
    setWs((prev) =>
      pushAudit(
        { ...prev, chats: prev.chats.map((chat) => (chat.id === id ? { ...chat, memory: "on" } : chat)) },
        "memory_on",
        id,
        "owner enabled retrieval",
      ),
    );
    setArmMemory(null);
  }

  function saveProject() {
    const name = projectName.trim();
    if (!name) {
      setError("Name the project.");
      return;
    }
    setWs((prev) => {
      const made = addProject(prev, name, projectAbout);
      return pushAudit(made.ws, "create_project", made.project.id, made.project.name);
    });
    setProjectName("");
    setProjectAbout("");
    setProjectOpen(false);
    setError(null);
  }

  function applyCloudAttach(item: CloudPickerAttach) {
    const destination = cloudDestination.current;
    if (!destination || destination.owner !== turnOwner.current || destination.owner !== draftOwner) return;
    if (destination.kind === "library") {
      if (!account || item.kind !== "text") { setError("Library accepts text copies. Attach images from Chat instead."); return; }
      if (wsRef.current.files.length >= 40) { setError("Library holds 40 text copies. Remove a copy before adding another."); return; }
      if (!item.text.trim()) { setError("The cloud file has no readable text."); return; }
      const savedId = crypto.randomUUID();
      setWs((prev) => addLocalFile(prev, { id: savedId, name: item.name, text: item.text, partial: item.text.length > 40000, projectId: destination.projectId }));
      setLibraryProjectId(destination.projectId);
      setOpenFileId(savedId);
      setLibraryBand("preview");
      setNotice(`Added a text copy of “${item.name}” to Library. Account sync status is shown above.`);
      return;
    }
    if (destination.scope !== draftScope) { setError("The conversation changed. Choose the cloud file again in the intended conversation."); return; }
    if (item.kind === "image") {
      if (!appendPendingImagesBounded(pendingImagesRef, setPendingImages, [{ dataUrl: item.dataUrl, name: item.name, mime: item.mime, origin: "attached" as const }], setError, "You can attach up to 4 images per message.")) return;
      setError(null);
      setNotice("Image attached.");
      return;
    }
    const remaining = 8000 - (draft.trim() || "Read the attached file.").length - `\n\nAttached file ${item.name}:\n`.length;
    if (item.text.length > remaining) {
      setExcerpt({ scope: draftScope, file: { name: item.name, text: item.text }, limit: Math.max(0, remaining) });
      return;
    }
    setStaged({ name: item.name, text: item.text });
    setError(null);
  }

  async function addImageAttachment(file: File): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
    const rejected = explainRejectedImageFile(file);
    if (rejected) {
      setError(rejected);
      setNotice(null);
      return { ok: false, error: rejected };
    }
    const capError = "You can attach up to 4 images per message.";
    if (pendingImagesRef.current.length >= 4) { setError(capError); setNotice(null); return { ok: false, error: capError }; }
    try {
      const owner = draftOwner, scope = draftScope;
      const scaled = await fileToDownscaledDataUrl(file, loadImagePreparationQuality(preferenceStorage));
      if (turnOwner.current !== owner || uploadDestination.current.scope !== scope) return { ok: false, error: "The conversation changed before the image finished preparing." };
      if (!appendPendingImagesBounded(pendingImagesRef, setPendingImages, [{ dataUrl: scaled.dataUrl, name: scaled.name, mime: scaled.mime, origin: "attached" as const, preparation: scaled.preparation }], (m) => { setError(m); setNotice(null); }, capError)) return { ok: false, error: capError };
      setError(null);
      setNotice(`Image “${scaled.name}” staged${scaled.scaled ? " (downscaled)" : ""}. Send uses the selected chat route.`);
      return { ok: true, name: scaled.name };
    } catch {
      const error = "That image could not be prepared.";
      setError(error);
      setNotice(null);
      return { ok: false, error };
    }
  }

  const currentUploadDestination = { owner: draftOwner, view, projectId: view === "build" ? workTarget.projectId : view === "files" ? libraryProjectId || null : projectChoice || null, scope: draftScope, workRunId: workTarget.runId };
  const uploadDestination = useRef(currentUploadDestination);
  uploadDestination.current = currentUploadDestination;
  async function onPicked(file: File, inspection: View | null) {
    const destination = { ...uploadDestination.current };
    const isCurrent = () => turnOwner.current === destination.owner && uploadDestination.current.view === destination.view && uploadDestination.current.projectId === destination.projectId && uploadDestination.current.scope === destination.scope;
    if (view === "files" && !inspection) {
      if (accountPending || !account || !draftOwner) { setError("Sign in to save a document for this account."); return; }
      try {
        const document = await prepareLibraryDocument(file, { projectId: destination.projectId, store: accountOriginalFileStore(draftOwner), extractPdf: extractPdfText, isCurrent });
        if (!isCurrent()) return;
        const saved = saveLibraryDocument(wsRef.current, document);
        if (!saved.ok) { setError(saved.error); return; }
        setWs(saved.workspace); setOpenFileId(document.id); setLibraryBand("preview"); setError(null);
        setNotice(`Saved “${file.name}” with its original bytes on this device. ${document.extraction}`);
      } catch (caught) { if (isCurrent()) setError(caught instanceof Error ? caught.message : "The document could not be saved."); }
      return;
    }
    setNotice(null);
    setError(null);
    if (/\.(png|jpe?g|gif|webp)$/i.test(file.name) || (file.type || "").startsWith("image/")) {
      await addImageAttachment(file);
      return;
    }
    if (file.size > 400_000) {
      setError("That file is too large to keep in this browser.");
      return;
    }
    if (/\.(heic)$/i.test(file.name)) {
      setError("HEIC is not supported here. Convert to JPEG or PNG first.");
      return;
    }
    const isPdf = file.name.toLowerCase().endsWith(".pdf") || file.type === "application/pdf";
    const pdf = isPdf ? await extractPdfText(new Uint8Array(await file.arrayBuffer())) : null;
    if (pdf && !pdf.ok) {
      setError(pdf.error);
      return;
    }
    const text = pdf ? pdf.text : await file.text();
    if (!text.trim() || text.includes("\u0000")) {
      setError("Only text files can be read here. Nothing was uploaded.");
      return;
    }
    const coverage = pdf?.coverage ? `[Partial PDF: ${pdf.coverage}]\n` : "";
    const request = draft.trim();
    const selected = pdf?.chunks?.length && request
      ? selectPdfChunks(pdf, { query: request, maxChars: Math.max(0, 8000 - request.length - file.name.length - 160) })
      : null;
    const stagedFile = { name: file.name, text: selected?.text ? selected.coverage + "\n" + selected.text : coverage + text.slice(0, 40000) };
    const partial = pdf?.partial || text.length > stagedFile.text.length;
    if (!isCurrent()) { setNotice("The destination changed. The file was not attached to another conversation."); return; }
    const remaining = 8000 - (draft.trim() || "Read the attached file.").length - `\n\nAttached file ${file.name}:\n`.length;
    if (!inspection && stagedFile.text.length > remaining) {
      setExcerpt({ scope: draftScope, file: stagedFile, limit: Math.max(0, remaining) });
      return;
    }
    setStaged(stagedFile);
    setError(null);
    if (inspection) {
      await inspectWithRea(stagedFile, inspection);
      return;
    }
    setNotice(`“${file.name}” is staged${partial ? " as a partial text copy" : pdf ? " as extracted text" : ""}. ${pdf?.coverage ?? ""} Press Send to include it, or Analyze File to run REA.`);
  }

  async function downloadArchive(memoryOnly = false) {
    const pack = memoryOnly ? await packMemoryOnly(ws) : await packWorkspace(ws, includeTemporary);
    const blob = new Blob([JSON.stringify(pack, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "adrians-mind-archive.json";
    link.click();
    URL.revokeObjectURL(url);
    setWs((prev) => pushAudit(prev, "export", "workspace", pack.sha256.slice(0, 12)));
  }

  async function onImportFile(file: File) {
    setImportChecking(true);
    setImportStatus("");
    setImportError(null);
    setImportPreview(null);
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw);
      const memoryOnly = parsed?.product === "adrians-mind-memory";
      const opened = memoryOnly ? await unpackMemoryOnly(raw, wsRef.current) : await unpackWorkspace(raw);
      if (!opened.ok) {
        setImportError(opened.error);
        return;
      }
      const checked = quarantineImportedMemory(opened.workspace, wsRef.current, unreviewedMemoryScopeIds(parsed?.workspace?.memories));
      setArchiveCategories(memoryOnly ? ["memories"] : [...ARCHIVE_CATEGORIES]);
      setImportPreview({ workspace: checked, name: file.name, memoryOnly });
    } catch {
      setImportError("This archive could not be read. Choose another file to try again.");
    } finally {
      setImportChecking(false);
    }
  }
  function toggleStop() {
    return wsRef.current.halted && stopConfirmed ? clearEmergencyStop() : pressEmergencyStop();
  }
  async function pressEmergencyStop() {
    let voiceStopFailed = false;
    if (taskCaptureRecovery.blocked()) { taskStream.current = releaseTaskCapture(taskStream.current, taskRecorder.current); setTaskRecording(false); setTaskSeconds(0); voiceStopFailed = true; }
    try { if (stopVoiceSession() === false) voiceStopFailed = true; } catch { voiceStopFailed = true; }
    try { if (!cancelBrowserDictation(false)) voiceStopFailed = true; } catch { voiceStopFailed = true; } try { if (!stopServerDictation()) voiceStopFailed = true; } catch { voiceStopFailed = true; }
    const voiceWarning = voiceStopFailed ? " Voice shutdown could not be confirmed; check the microphone and audio." : "";
    clearedStop.current = false;
    // Block same-frame sends before React publishes the halted state.
    wsRef.current = { ...wsRef.current, halted: true };
    turnAbort.current?.abort();
    agentAbort.current?.abort();
    const owner = turnOwner.current;
    if (stopSyncFlight.current?.owner === owner) {
      if (!stopSyncFlight.current.on) {
        // Preserve the newer stop intent, then reassert it after the older
        // release settles so request ordering cannot leave the server released.
        stopSyncFlight.current.restop = true;
        setStopSync({ owner, state: "pending", detail: `Local protection is active. A stop will be synchronized after the pending release settles.${voiceWarning}` });
        setNotice(`Local stop is active. Waiting for the earlier release to settle before synchronizing the new stop.${voiceWarning}`);
      } else if (voiceStopFailed) setNotice(`Local stop is active; server synchronization is pending.${voiceWarning}`);
      return;
    }
    const attempt = { owner, on: true };
    stopSyncFlight.current = attempt;
    setError(null);
    setWs((prev) => {
      const updated = prev.halted ? prev : pushAudit({ ...prev, halted: true }, "emergency_stop", "session", "local block activated; awaiting server confirmation");
      const stopped = haltFleet(updated);
      return { ...stopped, schedules: stopped.schedules.map((job) => job.enabled ? { ...job, enabled: false } : job) };
    });
    setStopSync({ owner, state: "pending", detail: `This browser blocks new work. Server stop and remote cancellation are awaiting confirmation.${voiceWarning}` });
    setNotice(`Local stop is active. Schedules are paused in this browser. Server stop and remote cancellation are awaiting confirmation.${voiceWarning}`);
    if (!owner) {
      setStopSync({ owner, state: "unconfirmed", detail: `Local protection is active. Sign in to synchronize the server stop for your account.${voiceWarning}` });
      stopSyncFlight.current = null;
      return;
    }
    try {
      const result = await setExecutionHalt({ data: { on: true, ownerId: owner || undefined } });
      if (turnOwner.current !== owner || stopSyncFlight.current !== attempt) return;
      if (!result.ok) {
        setStopSync({ owner, state: "unconfirmed", detail: `Local protection remains active. The server stop is unconfirmed.${voiceWarning}` });
        setError(result.error);
        return;
      }
      const cancellation = result.cancellation;
      const detail = cancellation ? `Server stop confirmed. ${cancellation.cancelled} queued job(s) canceled; ${cancellation.pending} running job cancellation(s) awaiting runtime confirmation; ${cancellation.unknown} cancellation outcome(s) unconfirmed.` : "Server stop confirmed. Remote runtime termination has not been independently confirmed.";
      setStopSync({ owner, state: "confirmed", detail: detail + voiceWarning });
      setError(null);
      setNotice(detail + voiceWarning);
    } catch {
      if (turnOwner.current !== owner || stopSyncFlight.current !== attempt) return;
      setStopSync({ owner, state: "unconfirmed", detail: `The server did not confirm the stop. This browser continues blocking new work.${voiceWarning}` });
      setError("The server did not confirm the stop. Retry stop synchronization to keep local protection active.");
    } finally {
      if (stopSyncFlight.current === attempt) stopSyncFlight.current = null;
    }
  }
  async function clearEmergencyStop(expectedRevision?: string) {
    const owner = turnOwner.current;
    if (!owner) { setError("Sign in to confirm release of the server stop. Local protection remains active."); return; }
    if (stopSyncFlight.current?.owner === owner) return;
    const attempt = { owner, on: false, restop: false };
    stopSyncFlight.current = attempt;
    setError(null);
    try {
      const control = await readExecutionControl();
      if (turnOwner.current !== owner || stopSyncFlight.current !== attempt || attempt.restop) return;
      if (!control.revision || control.state === "unknown") { setError("The server stop state could not be verified. Local protection remains active."); return; }
      if (expectedRevision && control.revision !== expectedRevision) { setError("Emergency protection changed after the dashboard review. Refresh before resuming."); return; }
      const result = await setExecutionHalt({ data: { on: false, ownerId: owner, expectedRevision: control.revision } });
      if (turnOwner.current !== owner || stopSyncFlight.current !== attempt) return;
      if (attempt.restop) return;
      if (!result.ok) {
        setError(result.error);
        setSpeakCall((current) => ({ ...current, error: result.error }));
        return;
      }
      clearedStop.current = true;
      setStopSync({ owner, state: "idle", detail: "" });
      setWs((prev) => prev.halted ? pushAudit({ ...prev, halted: false }, "emergency_stop", "session", "cleared by owner") : prev);
      setSpeakCall((current) => ({ ...current, error: "" }));
      setNotice("Emergency stop cleared. Schedules remain paused and canceled tasks do not restart.");
    } catch {
      if (turnOwner.current !== owner || stopSyncFlight.current !== attempt) return;
      const message = "The server could not confirm the release. Emergency stop remains on.";
      setError(message);
      setSpeakCall((current) => ({ ...current, error: message }));
    } finally {
      if (stopSyncFlight.current === attempt) {
        stopSyncFlight.current = null;
        if (attempt.restop && turnOwner.current === owner) await pressEmergencyStop();
      }
    }
  }
  async function searchConnectedNotion(query: string) {
    if (!query || wsRef.current.halted || turnOwner.current !== draftOwner) return;
    const request = ++notionSearchRequest.current.settings;
    const epoch = notionEpoch.current;
    const current = () => request === notionSearchRequest.current.settings && epoch === notionEpoch.current && turnOwner.current === draftOwner;
    let message: string;
    try {
      const result = await notionCommand({ data: { ownerId: draftOwner ?? undefined, text: `Search my Notion for ${query}`, confirmed: false, pageId: null } });
      if (!current()) return;
      if (result.ok) {
        setNotionPages(result.pages);
        setNotionNote(result.pages.length ? "" : "Notion returned no pages.");
        const previous = notionSearchIssue(wsRef.current.audit);
        if (previous) {
          setWs((prev) => pushAudit(prev, "notion_search_recovered", "notion:search", "Search succeeded."));
          setFailure((active) => active?.auditId === previous.id ? null : active);
        }
        return;
      }
      message = result.error || "Notion search did not complete.";
    } catch {
      if (!current()) return;
      message = "Notion search could not be completed.";
    }
    setNotionPages([]);
    setNotionNote(message);
    reportFailure(message, "notion_search_failed", "notion:search", () => { void searchConnectedNotion(query); });
  }

  function clearFailure() {
    if (failure) setPendingFailures((rows) => dismissRecovery(rows, failure.auditId));
    setError(null);
  }

  function presentReportedFailure(outcome: McpReportedOutcome, auditId: string, retry: (() => void) | null) {
    const { message, action, target, kind, failureAction } = outcome;
    setWs((prev) => ({
      ...prev,
      audit: retainActivity([{ id: auditId, at: new Date().toISOString(), action, target, result: message }, ...prev.audit]),
    }));
   const chat = wsRef.current.chats.find((row) => row.id === (outcome.bindings?.chatId ?? target));
   const operationId = outcome.envelope?.operationId ?? (chat ? [...chat.messages].reverse().find((message) => message.deliveryOperationId)?.deliveryOperationId : undefined);
   if (!isBackgroundConnectionCheck(target)) setSelectedFailureId(auditId);
   setFailure({ message, auditId, target, createdAt: new Date().toISOString(), retry: onceRetry(retry), kind, action: failureAction, ...(chat ? { chatId: chat.id } : {}), ...(operationId ? { operationId } : {}) });
    if (!isBackgroundConnectionCheck(target)) {
      setError(null);
      setNotice(null);
    }
  }

  useMcpFailureMount(({ outcome, retry, localCorrelationId }) => {
    presentReportedFailure(outcome, localCorrelationId, outcome.retryable ? retry : null);
  });

  function reportFailure(message: string, action: string, target: string, retry: (() => void) | null, failureAction: RouteFailureAction = "retry", structuredKind?: HonestFailureKind | null, details?: FailureDetails & Pick<McpReportedOutcome, "bindings" | "temporary">) {
    const envelope = details ? failureEnvelopeFromAction({ action, target, message, ...details }) : undefined;
    const kind = envelope ? classifyHonestFailure(envelope) : recoveryKind(action, message, structuredKind);
    const auditAction = kind ? honestFailureAuditAction(kind) : action;
    const auditId = crypto.randomUUID();
    const surface = surfaceForReport(auditAction, target);
    const outcome: McpReportedOutcome = { message, action: auditAction, target, kind, retryable: retry !== null && failureAction === "retry", failureAction, ...(envelope ? { envelope, bindings: details?.bindings, temporary: details?.temporary } : {}) };
    if (
      surface &&
      emitFailure(
        surface,
        mountFailure(outcome, () => {
          retry?.();
        }, auditId),
      )
    ) {
      return;
    }
    presentReportedFailure(outcome, auditId, outcome.retryable ? retry : null);
  }
  reportFailureRef.current = reportFailure;

  function applyConnectedMcpRows(servers: SavedMcpServer[]) {
    setMcpServers(servers);
    setMcpSavedListState({ status: "ready", servers: servers.map((server) => ({ id: server.id, label: server.label, kind: "saved", enabled: server.state !== "failed" })) });
  }

  function chooseDirectoryRemote(label: string, url: string) {
    setMcpLabel(label);
    setMcpUrl(url);
    setMcpToken("");
    setView("connected");
    setCardFocus({ id: "owner-mcp-connect" });
    setNotice(url
      ? `${label} endpoint loaded below. Add your token if required and press Save to connect.`
      : `Enter your ${label} HTTPS MCP endpoint and token below to connect your account. Nothing is connected until the server responds.`);
  }

  async function saveConnectedMcp() {
    if (ws.halted || !mcpUrl.trim() || mcpMutationInFlight.current || !mcpOwnerActive.current) return;
    mcpMutationInFlight.current = true;
    setMcpMutationBusy(true);
    const mutation = ++mcpMutationGeneration.current;
    const generation = ++mcpSavedGeneration.current;
    mcpRegistryGeneration.current += 1;
    const current = () => mcpOwnerActive.current && mutation === mcpMutationGeneration.current && generation === mcpSavedGeneration.current;
    try {
      const result = await mcpSave({ data: { label: mcpLabel, url: mcpUrl, token: mcpToken } });
      if (!current()) return;
      setMcpToken("");
      if (!result.ok) {
        reportFailure(result.error, "mcp_save_failed", "mcp:save", null, "none");
        mcpReloadListsRef.current?.();
        return;
      }
      applyConnectedMcpRows(result.servers);
      setMcpLabel("");
      setMcpUrl("");
      const saved = result.servers.find((server) => server.id === result.savedId);
      if (saved?.state === "connected") setNotice("The MCP server answered. It is connected.");
      else reportFailure(saved?.error || "The MCP handshake did not complete. The connection is saved but is not connected.", "mcp_save_failed", "mcp:save", null, "none");
      mcpReloadListsRef.current?.();
    } catch {
      if (!current()) return;
      setMcpToken("");
      reportFailure("The save could not be confirmed. Reload connections before trying another save.", "mcp_save_failed", "mcp:save", null, "none");
      mcpReloadListsRef.current?.();
    } finally {
      if (mutation === mcpMutationGeneration.current) {
        mcpMutationInFlight.current = false;
        if (mcpOwnerActive.current) setMcpMutationBusy(false);
      }
    }
  }

  async function removeConnectedMcp(id: string) {
    if (ws.halted || mcpMutationInFlight.current || !mcpOwnerActive.current) return;
    mcpMutationInFlight.current = true;
    setMcpMutationBusy(true);
    const mutation = ++mcpMutationGeneration.current;
    const generation = ++mcpSavedGeneration.current;
    mcpRegistryGeneration.current += 1;
    const current = () => mcpOwnerActive.current && mutation === mcpMutationGeneration.current && generation === mcpSavedGeneration.current;
    try {
      const result = await mcpRemove({ data: { id } });
      if (!current()) return;
      applyConnectedMcpRows(result.servers);
      mcpReloadListsRef.current?.();
    } catch {
      if (!current()) return;
      reportFailure("The removal could not be confirmed. Reload connections before trying again.", "mcp_remove_failed", "mcp:remove", null, "none");
      mcpReloadListsRef.current?.();
    } finally {
      if (mutation === mcpMutationGeneration.current) {
        mcpMutationInFlight.current = false;
        if (mcpOwnerActive.current) setMcpMutationBusy(false);
      }
    }
  }

  function reportEmergencyStop(target: string, retry: () => void) {
    reportFailure(HONEST_FAILURE_MESSAGES.emergency_stop_active, "emergency_stop_active", target, retry);
  }

  function openChat() {
    const made = createChat(ws, {
      memory: memoryChoice,
      autonomy,
      temporary,
      projectId: chatProjectId || projectChoice || null,
      personalityId: defaultPersonalityId,
    });
    setWs((prev) =>
      pushAudit(
        { ...prev, chats: [made.chat, ...prev.chats] },
        "create_chat",
        made.chat.id,
        `memory ${made.chat.memory}; ${made.chat.autonomy}`,
      ),
    );
    setActiveId(made.chat.id);
    setView("chat");
  }

  function openSavedBotChat(agentId: string, newThread = false) {
    const current = wsRef.current;
    const opened = openBotChat(current, agentId, newThread);
    if (!opened) return;
    if (opened.ws !== current) setWs(() => opened.ws);
    setActiveId(opened.chat.id);
    setChatProjectId(null);
    setView("chat");
    closeMenus();
  }

  function openBotDestination(agentId: string, target: "runs" | "scheduled") {
    setBotDestinationId(agentId);
    setView(target);
    closeMenus();
  }

  function openHumanCode() {
    handToHumanCode("", "New coding thread");
  }

  function speakStylePersonality(style: string | null): PersonalityId {
    if (style === "Unhinged") return "unhinged";
    if (style === "Storyteller") return "storyteller";
    if (style === "Supportive") return "supportive";
    if (style === "Playful") return "playful";
    if (style === "Calm") return "professional";
    return defaultPersonalityId;
  }

  function handToHumanCode(text: string, title = "Intelligence") {
    const made = createChat(ws, {
      memory: memoryChoice,
      autonomy,
      temporary,
      projectId: chatProjectId || projectChoice || null,
      personalityId: "custom",
      customPersonality: HUMAN_CODE_NOTE,
    });
    made.chat.title = title;
    if (text.trim()) {
      let storage: Storage | null = null; try { storage = sessionStorage; } catch { /* Report failed delivery below. */ }
      const handed = stageCodeHandoff(storage, draftOwner ?? "", made.chat.id, text, made.chat.temporary);
      if (!handed.ok) { setError(handed.error); return false; }
    }
    setWs((prev) => pushAudit({ ...prev, chats: [made.chat, ...prev.chats] }, "create_chat", made.chat.id, "human code"));
    setActiveId(made.chat.id);
    setView("code");
    setNavOpen(false);
    setSpeakStageOpen(false);
    setNotice(text.trim() ? `Complete handoff delivered: ${text.length.toLocaleString()} characters. Review it before sending a message.` : "Intelligence thread opened. Ask about code, or send a task to Build.");
    return true;
  }

  async function sendHumanCode(id: string, text: string, image?: { dataUrl: string; name: string }) {
    const source = wsRef.current;
    const chat = source.chats.find((item) => item.id === id);
    if (!chat) {
      setNotice("That Intelligence thread is gone. Open a new one.");
      return false;
    }
    const receipt = await operator.execute(text, { notionWorkspaceId: chat.notionWorkspaceId, chatId: chat.id });
    if (receipt !== null) { if (!/\bmcp tools?\b/i.test(text) && receipt !== "Notion request started in this conversation. Search results will appear here; page writes still require exact-page confirmation.") recordToolTurn(chat, text, receipt); setNotice(receipt); return true; }
    setActiveId(id);
    setView("code");
    setNotice("Intelligence is answering.");
    const command = text.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    if (command === "/diff" || command === "/run" || command === "/test" || command === "/fix" || command === "/files") {
      setNotice(await humanCodeAction(id, command, text));
      return true;
    }
    const safe = text.replace(/(?:^|\n)\s*[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*\s*=\s*\S+/gi, " [secret omitted]");
    const generic = !chat.title || chat.title === "Human Code" || chat.title === "Intelligence" || chat.title === "From EVE" || chat.title === "New coding thread";
    const named = generic ? { ...chat, title: text.replace(/^\/(\S+)\s*/, "$1 ").replace(/\s+/g, " ").trim().slice(0, 48) || "Intelligence" } : chat;
    const namedSource = generic ? { ...source, chats: source.chats.map((item) => item.id === id ? named : item) } : source;
    const reply = await deliver(named, ["/explain", "/review", "/plan", "/refactor"].includes(command) ? `Coding discussion only. Do not claim a file changed. ${safe}` : safe, namedSource, false, image ? [{ dataUrl: image.dataUrl, name: image.name }] : []);
    setNotice(reply ? "Intelligence answered. File changes still go to Build." : "Intelligence did not answer. The draft is retained; review the conversation before retrying.");
    return Boolean(reply);
  }

  async function humanCodeAction(id: string, command: string, text: string) {
    if (command === "/files") {
      try {
        const response = await fetch("/api/mind/build/files", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "list" }) });
        const data = await response.json() as { ok?: boolean; files?: { path: string }[]; error?: string };
        const names = (data.files || []).slice(0, 200).map((file) => file.path).filter((path) => !/(^|\/)\.env($|\.)/i.test(path));
        setWs((prev) => appendHumanResult(prev, id, text, data.ok ? `Indexed ${names.length} files, capped at 200.\n${names.slice(0, 40).join("\n")}` : data.error || "Build could not list files. Discussion-only mode is still available."));
        return data.ok ? "Intelligence indexed the hosted workspace." : "Build is unavailable for files. Intelligence stayed in discussion.";
      } catch {
        setWs((prev) => appendHumanResult(prev, id, text, "Build is unavailable. Nothing was changed."));
        return "Build is unavailable. Intelligence stayed in discussion.";
      }
    }
    if (command === "/diff") {
      try {
        const response = await fetch("/api/mind/build/files", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "git" }) });
        const data = await response.json() as { ok?: boolean; branch?: string; status?: string; diff?: string; notice?: string; error?: string };
        const body = data.ok ? `${data.notice || "Local Git read."}\nBranch: ${data.branch || "none"}\n${(data.status || "").slice(0, 1200)}\n${(data.diff || "").slice(0, 1800)}` : data.error || "Build could not read Git. Discussion-only mode is still available.";
        setWs((prev) => appendHumanResult(prev, id, text, body));
        return data.ok ? "Intelligence read the local diff. Nothing was committed or pushed." : "Build is unavailable for Git. Intelligence stayed in discussion.";
      } catch {
        setWs((prev) => appendHumanResult(prev, id, text, "Build is unavailable. Nothing was changed. You can still discuss the code."));
        return "Build is unavailable. Intelligence stayed in discussion.";
      }
    }
    if (command === "/test") {
      try {
        const response = await fetch("/api/mind/build/files", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "list" }) });
        const data = await response.json() as { ok?: boolean; files?: { path: string }[] };
        const tests = (data.files || []).map((file) => file.path).filter((path) => /(^|\/)(package\.json|pytest\.ini|.*\.(test|spec)\.(ts|tsx|js|jsx)|test_.*\.py|.*_test\.py)$/i.test(path));
        if (data.ok && tests.length === 0) {
          setWs((prev) => appendHumanResult(prev, id, text, "No test file or package.json is in the hosted workspace. Nothing was run. Nothing is marked passed."));
          return "No test runner is in this workspace. Nothing was marked passed.";
        }
      } catch {
        setWs((prev) => appendHumanResult(prev, id, text, "Build could not check for tests. Nothing was marked passed."));
        return "Build could not check for tests. Nothing was marked passed.";
      }
    }
    const rest = text.replace(/^\/\S+\s*/, "").trim();
    const task = command === "/test"
      ? `Run the relevant tests in the hosted workspace and report the output. Do not claim a pass unless the output says so. ${rest}`.trim()
      : command === "/fix"
        ? `Fix only the files named here. ${rest}`.trim()
        : `Do this in the hosted workspace and report what changed. ${rest || text}`.trim();
    const issue = stageIntelligenceBuild(id, task, "auto");
    if (issue) return issue;
    setWs((prev) => appendHumanResult(prev, id, text, "Handed to Build. File changes happen only after you press Run build. This thread stays here."));
    return "Opened Build with this Intelligence task. The thread is still saved.";
  }

  async function speakChatTurn(transcript: string, options?: { stay?: boolean; provider?: string; taskId?: string; answerRequest?: SpeakRetryParams["answerRequest"] }) {
    const scope = pinnedSpeakScope?.owner === draftOwner ? pinnedSpeakScope : null;
    if (!options?.answerRequest) {
      const pinnedThread = wsRef.current.chats.find(item => item.id === (scope ? scope.chatId ?? liveThread.current?.id : activeId));
      const receipt = await operator.execute(transcript, { notionWorkspaceId: pinnedThread?.notionWorkspaceId, chatId: pinnedThread?.id });
      if (receipt !== null) {
        if (pinnedThread && !/\bmcp tools?\b/i.test(transcript) && receipt !== "Notion request started in this conversation. Search results will appear here; page writes still require exact-page confirmation.") recordToolTurn(pinnedThread, transcript, receipt);
        return { ok: true as const, text: receipt };
      }
    }
    const attachmentScope = draftScope;
    const attachmentPersist = persistDraft;
    const attachments = options?.answerRequest || (scope && speakMinimized) ? [] : snapshotImages(pendingImagesRef.current);
    if (view === "build" && !options?.answerRequest && !speakMinimized) {
      const plan = await buildPlanner.current?.(transcript, attachments);
      if (!plan) return { ok: false as const, error: "Build could not complete the plan. Check the Build task status." };
      if (attachments.length) {
        setImagesInScope(attachmentScope, attachmentPersist, current => current.filter(image => !attachments.some(sent => sent.dataUrl === image.dataUrl && sent.name === image.name)));
      }
      return { ok: true as const, text: plan };
    }
    const keepLiveThread = options?.stay && (scope || voiceSession.current?.isOpen);
    const targetId = options?.answerRequest?.chatId ?? (scope ? scope.chatId : activeId) ?? (keepLiveThread && liveThread.current?.scope === voiceScope ? liveThread.current.id : null);
    let chat = (targetId ? wsRef.current.chats.find((item) => item.id === targetId) : null) ?? null;
    if (options?.answerRequest && !chat) return { ok: false as const, error: "The original voice conversation was removed. Its reviewed request was not sent." };
    let source = wsRef.current;
    if (!chat) {
      const made = createChat(source, {
        memory: memoryChoice,
        autonomy,
        temporary,
        projectId: chatProjectId || projectChoice || null,
        personalityId: defaultPersonalityId,
      });
      chat = made.chat;
      source = { ...source, chats: [made.chat, ...source.chats] };
      if (keepLiveThread) liveThread.current = { scope: voiceScope, id: made.chat.id };
      else {
        setActiveId(made.chat.id);
        if (!options?.stay) setView("chat");
      }
      setWs((prev) => pushAudit({ ...prev, chats: [made.chat, ...prev.chats] }, "create_chat", made.chat.id, "speak"));
    }
    const spokenStyle = speakStylePersonality(typeof localStorage === "undefined" ? null : preferenceStorage.getItem("adrian-speak-style"));
    if (parseCreateBot(transcript)) {
      const made = createBotFromSpeech(source, transcript);
      if (!made.ok) return { ok: false as const, error: made.error };
      setWs(made.ws);
      setNotice(made.reply);
      if (speakStageOpenRef.current) setSpeakCall((current) => ({ ...current, heard: transcript, reply: made.reply, error: "" }));
      return { ok: true as const, text: made.reply };
    }
    const returned: { receipt?: TurnReplyReceipt; failure?: { error: string; dispatched: false; approvalId?: string; answerRequest: NonNullable<SpeakRetryParams["answerRequest"]> } } = {};
    const replay = options?.answerRequest;
    const reply = await deliver({ ...chat, personalityId: spokenStyle }, transcript, source, Boolean(replay), attachments, {
      // Direct recorded voice retains its explicitly selected answer provider.
      // When Orchestrator is selected, Speak uses the same selected orchestrator
      // and helper plan as the normal chat composer.
      companion: true,
      selectedProviderOnly: resolveSendPath(composerEffort).path !== "orchestrator",
      ...(replay ? { knownUnsent: true, request: { id: replay.operationId, body: replay.body } } : {}),
      onFailure: (failure) => { returned.failure = failure; }, onReply: (receipt) => { returned.receipt = receipt; }, provider: options?.provider, taskId: options?.taskId, accessNotes: chat.memory === "on" && !chat.temporary ? eveAccessNotes(workspaceForChat(source, chat)) : [] });
    if (!reply) return returned.failure ? { ok: false as const, ...returned.failure } : { ok: false as const, error: "The chat turn failed. Its delivery was not confirmed; no automatic replay will run." };
    if (attachments.length) {
      setImagesInScope(attachmentScope, attachmentPersist, current => current.filter(image => !attachments.some(sent => sent.dataUrl === image.dataUrl && sent.name === image.name)));
    }
    return { ok: true as const, text: reply, replyReceipt: returned.receipt, provider: returned.receipt?.provider ?? "not reported", model: returned.receipt?.model };
  }

  async function speak(text: string, messageId = "", voiceId = voiceChoiceRef.current, replay?: SpeakRetryParams, liveAnswer = false, browserReadAloud = false) {
    if (taskCaptureRecovery.blocked() || (dictationRecRef.current && userStoppedDictationRef.current) || sessionCallbacksRef.current.serverCapture.pending || serverDictationRef.current) return { ok: false as const, error: "Dictation capture is active or shutdown is unconfirmed. Check the microphone before starting voice." };
    const captureBusy = () => {
      const session = voiceSession.current;
      const heldMic = session?.isCapturing && !session.isMuted && loadVoiceSettings(preferenceStorage).activation === "push_to_talk";
      return taskStream.current?.active || serverDictationRef.current || dictationRef.current.phase === "recording"
        || document.querySelector('[data-testid="handy-dictation"][data-phase="speak"]')
        || (session?.isCapturing && (!liveAnswer || heldMic));
    };
    if (text && captureBusy()) {
      return { ok: false as const, error: "Microphone in use. The reply is available as text." };
    }
    const stages = loadVoiceStages(preferenceStorage);
    const inputProvider = replay?.inputProvider ?? stages.inputProvider;
    const outputProvider = replay?.outputProvider ?? (browserReadAloud ? "browser" : stages.outputProvider);
    const outputFallbackProvider = outputProvider === "browser" ? null : replay && "outputFallbackProvider" in replay ? replay.outputFallbackProvider ?? null : stages.outputFallbackProvider;
    if (currentFreeOnly.current && (!(text || replay?.reply) || outputProvider !== "browser")) { setError("Free-only mode is on. Cloud voice requires a billable provider. Browser dictation is still available when supported."); return { ok: false as const, error: "Free-only mode is on. Cloud voice requires a billable provider. Browser dictation is still available when supported." }; }
    interruptSpeakPlayback();
    const generation = ++speakGenRef.current;
    const abort = new AbortController();
    speakAbortRef.current = abort;
    const inSpeakStage = speakStageOpenRef.current;
    if (inSpeakStage) setSpeakCall((call) => ({ ...call, recovery: undefined }));
    setSpeaking(true);
    setSpeakingMessageId(messageId || null);
    setAvatarPresence("processing");
    let speechFailed = false;
    let speechError = "";
    const stageRecovery: { retry: (() => void) | null } = { retry: null };
    let spokeProvider = "";
    let browserReply = outputProvider === "browser" ? replay?.reply ?? "" : "";
    let browserFallbackActive = false;
    let muted = false;
    let playbackInterrupted = false;
    const current = () => generation === speakGenRef.current && !abort.signal.aborted && turnOwner.current === draftOwner && !wsRef.current.halted;
    if (!speakStageOpenRef.current) {
      const volume = Number(preferenceStorage.getItem("adrian-speak-volume") ?? "100");
      voiceOutput.current = { muted: false, volume: Number.isFinite(volume) ? Math.max(0, Math.min(1, volume / 100)) : 1 };
    }
    const answerProvider = replay?.answerProvider ?? effectiveProvider;
    const originalTarget = replay?.replyTarget ?? (() => {
      const chat = wsRef.current.chats.find((item) => item.messages.some((message) => message.id === messageId));
      return chat ? { chatId: chat.id, messageId } : undefined;
    })();
    let replyTarget = originalTarget;
    const previousReceipt = originalTarget ? wsRef.current.chats.find((chat) => chat.id === originalTarget.chatId)?.messages.find((message) => message.id === originalTarget.messageId)?.voiceStages : undefined;
    const voiceProjectId = replay && "projectId" in replay ? replay.projectId : wsRef.current.chats.find((chat) => chat.id === (originalTarget?.chatId ?? activeId))?.projectId ?? null;
    const attempt = replay ?? snapshotSpeakRetryParams({ projectId: voiceProjectId, text, messageId, voiceId, inputProvider, outputProvider, outputFallbackProvider, answerProvider, chatCommitted: text.length > 0, reply: text.length > 0 ? text : null });
    const newVoiceReceipt = createVoiceStagesReceipt({ operationId: attempt.correlationId, inputProvider, answerProvider, outputProvider, readAloud: text.length > 0 });
    let voiceReceipt: VoiceStagesReceipt = replay?.voiceStages ?? (previousReceipt && text ? { ...newVoiceReceipt, input: previousReceipt.input, answer: previousReceipt.answer } : newVoiceReceipt);
    const persistVoiceEvidence = () => persistSpeakVoiceEvidence({
      isOwnerCurrent: () => turnOwner.current === draftOwner, persistReceipt: () => { storeVoiceReceipt(preferenceStorage, voiceReceipt); window.dispatchEvent(new Event("adrian-voice-receipts-change")); },
      target: replyTarget, receipt: voiceReceipt, updateMessage: (target, receipt) => setWs((current) => ({ ...current, chats: current.chats.map((chat) => chat.id === target.chatId ? { ...chat, messages: chat.messages.map((message) => message.id === target.messageId ? { ...message, voiceStages: receipt } : message) } : chat) })),
    });
    const observedStage = async <T extends { ok?: boolean; provider?: unknown; model?: unknown; requestId?: unknown }>(stage: "input" | "answer" | "output", action: () => Promise<T>): Promise<T> => {
      try { const result = await action(); voiceReceipt = recordVoiceStage(voiceReceipt, stage, { ...result, ok: result.ok === true }); persistVoiceEvidence(); return result; }
      catch (cause) { voiceReceipt = recordVoiceStage(voiceReceipt, stage, { ok: false }); persistVoiceEvidence(); throw cause; }
    };
    const mounted = await runMountedSpeak({
      inputProvider, outputProvider, outputFallbackProvider, answerProvider,
      text,
      messageId,
      voiceId,
      replay: attempt,
      isCurrent: current,
      deps: {
        capture: async () => {
          try { return await captureSpeakUtterance({ maxMs: 6000, signal: abort.signal }); }
          catch (cause) {
            voiceReceipt = { ...voiceReceipt, input: { ...voiceReceipt.input, state: "failed", updatedAt: new Date().toISOString() }, updatedAt: new Date().toISOString() };
            persistVoiceEvidence(); throw cause;
          }
        },
        transcribe: (audioBase64, mime) => observedStage("input", async () => {
          if (inputProvider === "handy") {
            const detected = await detectWithHandy(audioBase64);
            if (!detected.ok) return { ok: false, error: detected.error || "Handy could not transcribe this recording. Choose a different input provider in Settings to try another service." };
            if (current()) setNotice("Handy Whisper Flow detected this. Speak is the call.");
            return { ok: true, text: detected.text, provider: "handy" };
          }
          const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) ?? "";
          const token = getBearerToken();
          const response = await fetch(`${prefix}/api/mind/voice/stt`, {
            method: "POST",
            credentials: "include",
            headers: {
              "content-type": "application/json",
              accept: "application/json",
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            signal: abort.signal,
            body: JSON.stringify({ audioBase64, mime, provider: inputProvider, operationId: `${voiceReceipt.operationId}:input`, taskId: voiceReceipt.operationId, projectId: voiceProjectId, freeOnly: currentFreeOnly.current, filename: sanitizeAudioFilename("speak", mime) }),
          });
          try {
            const body = (await response.json()) as { ok?: boolean; text?: string; error?: string; provider?: string };
            if (current() && body.ok && body.provider) setNotice(`${body.provider} transcribed this.`);
            return body;
          } catch {
            return { ok: false, error: "The transcript request failed. Nothing was substituted." };
          }
        }),
        chatTurn: (transcript) => observedStage("answer", async () => {
          if (!current()) return { ok: false, error: "The voice request was interrupted." };
          setSpeakCall((call) => ({ ...call, heard: transcript, error: "", answerReceipt: undefined }));
          const result = await speakChatTurn(transcript, { stay: true, provider: answerProvider, taskId: voiceReceipt.operationId, answerRequest: attempt.answerRequest });
          if (result.ok && current()) setSpeakCall((call) => ({ ...call, reply: result.text }));
          if (result.ok && "replyReceipt" in result && result.replyReceipt) {
            replyTarget = { chatId: result.replyReceipt.chatId, messageId: result.replyReceipt.messageId };
            return { ...result, provider: result.replyReceipt.provider, model: result.replyReceipt.model, requestId: result.replyReceipt.requestId };
          }
          return result;
        }),
        synthesize: async (reply, voice) => {
          if (voiceOutput.current.muted || !voiceOutput.current.volume) { muted = true; return { ok: true, audio: "muted" }; }
          if (outputProvider === "browser") { spokeProvider = "Browser speech"; browserReply = reply; return { ok: true, audio: "browser-speech" }; }
          return runSpeakOutputStage({
            primaryProvider: outputProvider,
            fallbackProvider: outputFallbackProvider,
            freeOnly: () => currentFreeOnly.current,
            aborted: () => abort.signal.aborted || !current(),
            primary: () => observedStage("output", async () => {
              noteSpokenText(reply);
              const spoken = await speakText({ data: { text: reply, voiceId: voice, provider: outputProvider, operationId: `${voiceReceipt.operationId}:output`, taskId: voiceReceipt.operationId, projectId: voiceProjectId, freeOnly: currentFreeOnly.current } });
              if (spoken && typeof spoken === "object" && "ok" in spoken && spoken.ok) {
                const audio = "audio" in spoken && typeof spoken.audio === "string" ? spoken.audio.trim() : "";
                if (!audio) return { ok: false, error: "The provider returned no audio. Nothing was played." };
                if ("provider" in spoken && typeof spoken.provider === "string" && spoken.provider) spokeProvider = spoken.provider;
              }
              return spoken as { ok: boolean; audio?: string; mime?: string; provider?: string; error?: string; model?: string; requestId?: string };
            }),
            onPrimaryProvider: (provider) => { spokeProvider = provider; },
            browserFallback: async () => {
              browserFallbackActive = true;
              spokeProvider = "Browser speech fallback";
              browserReply = reply;
              voiceReceipt = recordVoiceStage(voiceReceipt, "output", { ok: true, provider: "browser" });
              persistVoiceEvidence();
              setNotice("The selected speech provider failed. Using your enabled browser speech fallback for this reply.");
              return { ok: true, audio: "browser-speech-fallback" };
            },
          });
        },
        play: async (audio) => {
          if (muted || voiceOutput.current.muted || !voiceOutput.current.volume) {
            muted = true;
            setNotice("Reply saved. Speech output is muted.");
            return;
          }
          if (captureBusy()) throw Error("Microphone in use. The reply is available as text.");
          const resumeMicrophone = voiceSession.current?.pauseForReadAloud();
          try {
            if (outputProvider === "browser" || browserFallbackActive) {
              const playback = new AbortController();
              browserPlaybackAbort.current = playback;
              const stop = () => playback.abort();
              abort.signal.addEventListener("abort", stop, { once: true });
              try {
                await speakWithBrowser({ text: browserReply, signal: playback.signal, volume: voiceOutput.current.volume, rate: sharedAudioOutput.getReadAloudRate(readSavedSpeechPace(preferenceStorage)) });
                if (current()) {
                  voiceReceipt = recordVoiceStage(voiceReceipt, "output", { ok: true, provider: "browser" });
                  voiceReceipt = recordVoicePlayback(voiceReceipt, "played");
                  setNotice(browserFallbackActive ? "Browser speech fallback finished playing the reply." : "Browser speech finished playing the reply.");
                }
              } catch (cause) {
                const cancellationUnconfirmed = cause instanceof Error && cause.name === "SpeechCancellationUnconfirmed";
                voiceReceipt = recordVoicePlayback(voiceReceipt, playback.signal.aborted ? "interrupted" : "failed");
                if (cancellationUnconfirmed) {
                  if (current()) setNotice(cause.message);
                  throw cause;
                }
                if (playback.signal.aborted && current() && (voiceOutput.current.muted || !voiceOutput.current.volume)) { muted = true; setNotice("Reply saved. Speech output is muted."); }
                else throw cause;
              } finally {
                abort.signal.removeEventListener("abort", stop);
                if (browserPlaybackAbort.current === playback) browserPlaybackAbort.current = null;
                if (current()) persistVoiceEvidence();
              }
              return;
            }
            window.speechSynthesis?.cancel();
            voiceSession.current?.interruptPlayback();
            const volume = Number(preferenceStorage.getItem("adrian-speak-volume") ?? "100");
            try {
              const playback = await sharedAudioOutput.playMpegBase64(audio, {
                rate: sharedAudioOutput.getReadAloudRate(readSavedSpeechPace(preferenceStorage)),
                volume: Number.isFinite(volume) ? volume / 100 : 1,
              });
              playbackInterrupted = playback !== "ended" || generation !== speakGenRef.current || abort.signal.aborted;
              voiceReceipt = recordVoicePlayback(voiceReceipt, playbackInterrupted ? "interrupted" : "played");
            } catch (cause) { voiceReceipt = recordVoicePlayback(voiceReceipt, abort.signal.aborted ? "interrupted" : "failed"); throw cause; }
            finally { persistVoiceEvidence(); }
            if (current()) setNotice(playbackInterrupted ? "Playback was interrupted. The reply remains available as text." : spokeProvider ? `${spokeProvider} spoke this reply.` : "The reply was spoken.");
          } finally {
            resumeMicrophone?.();
          }
        },
      },
      reportFailure: (message, action, target, retry) => {
        speechFailed = true;
        speechError = message;
        stageRecovery.retry = onceRetry(retry);
        setAvatarPresence("error");
        reportFailure(message, action, target, stageRecovery.retry);
        setFailure((current) => (current ? { ...current, kind: (classifyHonestFailure(message) ?? (action as HonestFailureKind)) } : current));
      },
      clearFailure,
      again: (params) => {
        void speak(params.text, replyTarget?.messageId ?? params.messageId, resolveXaiVoiceId(params.voiceId), { ...params, voiceStages: voiceReceipt, replyTarget });
      },
    });
    if (!current()) return { ok: false as const, error: "The voice request was interrupted." };
    if (inSpeakStage && speakStageOpenRef.current && speechFailed) {
      const scope = currentVoiceScope.current;
      const retry = stageRecovery.retry;
      setSpeakCall((call) => ({ ...call, recovery: {
        scope, message: speechError, retryLabel: speakRetryLabel(mounted.params), needsSpeaker: mounted.params.chatCommitted,
        retry: retry && (() => {
          if (current() && speakStageOpenRef.current && currentVoiceScope.current === scope) retry();
        }),
      } }));
    }
    if (muted && voiceReceipt.playback === "pending") voiceReceipt = recordVoicePlayback(voiceReceipt, "not_requested");
    if (muted && voiceReceipt.output.state === "pending") voiceReceipt = { ...voiceReceipt, playback: "not_requested", output: { ...voiceReceipt.output, state: "not_requested" } };
    for (const stage of ["input", "answer", "output"] as const) if (voiceReceipt[stage].state === "pending") voiceReceipt = { ...voiceReceipt, [stage]: { ...voiceReceipt[stage], state: "not_requested" } };
    if (generation !== speakGenRef.current || abort.signal.aborted) { voiceReceipt = recordVoicePlayback(voiceReceipt, "interrupted"); persistVoiceEvidence(); return; }
    if (speechFailed && voiceReceipt.playback === "pending") voiceReceipt = recordVoicePlayback(voiceReceipt, "not_requested");
    persistVoiceEvidence();
    setSpeakingMessageId(null);
    setSpeaking(false);
    if (!speechFailed && !wsRef.current.halted) setAvatarPresence("idle");
    return speechFailed ? { ok: false as const, error: speechError || "The reply was not spoken." } : playbackInterrupted ? { ok: false as const, error: "Playback was interrupted. The reply remains available as text." } : { ok: true as const, speech: muted ? "muted" as const : "played" as const };
  }

  useEffect(() => () => {
    if (voiceSession.current || listenMintAbortRef.current) sessionCallbacksRef.current.stopVoiceSession();
    stopServerDictation();
    auxiliaryHistory.current = null;
  }, [voiceScope]);

  function makeCallHistory() {
    return createCallHistory(active?.id ?? null, () => createChat(wsRef.current, {
      memory: memoryChoice, autonomy, temporary, projectId: chatProjectId || projectChoice || null,
      personalityId: defaultPersonalityId,
    }).chat);
  }

  function appendLiveTranscript(role: Msg["role"], text: string, record?: CallHistory, model = "grok-voice-latest", provider = "xai") {
    const content = text.trim();
    if (!content || currentVoiceScope.current !== voiceScope || wsRef.current.halted) return;
    if (!record) {
      if (auxiliaryHistory.current?.scope !== voiceScope) auxiliaryHistory.current = { scope: voiceScope, record: makeCallHistory() };
      record = auxiliaryHistory.current.record;
    }
    if (role === "assistant") noteSpokenText(content);
    const message: Msg = { id: crypto.randomUUID(), at: new Date().toISOString(), role, content };
    if (role === "assistant") Object.assign(message, { model, provider });
    const append = record(message);
    setWs((prev) => {
      if (currentVoiceScope.current !== voiceScope || prev.halted) return prev;
      const next = append(prev);
      if (next === prev) return prev;
      const thread = next.chats.find((chat) => chat.messages.at(-1)?.id === message.id)!;
      return pushAudit(next, "message_sent", thread.id, `live-voice-${role}`);
    });
  }

  function stopVoiceSession() {
    window.clearTimeout(reconnectTimer.current);
    endFlight(flightGateRef.current, flightGateRef.current.generation);
    clearStageTimeout();
    voiceActiveRef.current = false;
    speakQueueRef.current.active = null;
    speakQueueRef.current.pending = null;
    let failed = false, sessionClosed = true;
    try { if (interruptSpeakPlayback() === false) failed = true; } catch { failed = true; }
    try { listenMintAbortRef.current?.abort(); listenMintAbortRef.current = null; } catch { failed = true; }
    try { voiceSession.current?.close(); voiceSession.current = null; } catch { failed = true; sessionClosed = false; }
    if (sessionClosed) { voiceMutedRef.current = false; setVoiceListening(false); setVoiceMuted(false); setVoiceLevel(0); setVoiceLiveTranscript(""); }
    listenGuardRef.current.end();
    bargeRef.current = createBargeInState();
    holdInterruptedRef.current = false;
    if (failed) setNotice("Voice shutdown could not be confirmed. Check the microphone and audio before continuing.");
    return !failed;
  }
  sessionCallbacksRef.current.stopVoiceSession = stopVoiceSession;

  function stopPageCapture(): boolean {
    let failed = sessionCallbacksRef.current.pageStopFailed;
    if (taskCaptureRecovery.blocked()) { taskStream.current = releaseTaskCapture(taskStream.current, taskRecorder.current); setTaskRecording(false); setTaskSeconds(0); failed = true; }
    try { if (!stopVoiceSession()) failed = true; } catch { failed = true; }
    try { if (!cancelBrowserDictation(false)) failed = true; } catch { failed = true; }
    try { if (!stopServerDictation()) failed = true; } catch { failed = true; }
    sessionCallbacksRef.current.pageStopFailed = false;
    return !failed;
  }
  function setVoiceMicMuted(desired: boolean) {
    if (!desired && speakAbortRef.current) interruptSpeakPlayback();
    const decided = nextMuteState(voiceMutedRef.current, desired);
    if (!decided.changed) return;
    voiceMutedRef.current = decided.muted;
    setVoiceMuted(decided.muted);
    voiceSession.current?.setMuted(decided.muted);
    const message = decided.muted ? "Microphone muted. Listening session stays open." : "Microphone unmuted.";
    setNotice(message);
    if (overlayOpenRef.current) setOverlayNotice(message);
  }

  useEffect(() => {
    if (ws.halted) sessionCallbacksRef.current.stopVoiceSession();
  }, [ws.halted]);

  function toggleVoiceMute() {
    setVoiceMicMuted(toggleMute(voiceMutedRef.current));
  }

  async function handleVoiceTranscript(transcript: string, _record: CallHistory, _mode: VoiceRoutingMode, isCurrent: () => boolean) {
    if (!isCurrent()) return;
    if (!shouldAcceptTranscript(transcriptDedupeRef.current, transcript)) return;
    const sanitized = sanitizeVoiceTranscript(transcript);
    if (!sanitized.ok) {
      setNotice(sanitized.error);
      return;
    }
    const text = sanitized.text;
    if (parseCreateBot(text)) {
      const made = createBotFromSpeech(wsRef.current, text);
      if (!made.ok) {
        setNotice(made.error);
        if (speakStageOpenRef.current) setSpeakCall((current) => ({ ...current, heard: text, error: made.error }));
        return;
      }
      if (spokenPcCommand(text)) {
        const acted = await fetch("/api/mind/pc/status", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) }).then((response) => response.json()).catch(() => null) as { output?: string; error?: string } | null;
        if (!isCurrent()) return;
        const extra = acted?.output || acted?.error || "";
        made.reply = extra ? `${made.reply} ${extra}` : made.reply;
      }
      setWs(made.ws);
      setNotice(made.reply);
      if (speakStageOpenRef.current) setSpeakCall((current) => ({ ...current, heard: text, reply: made.reply, error: "" }));
      await speak(made.reply, "", undefined, undefined, true);
      return;
    }
    const turn = await speakChatTurn(text, { stay: true });
    if (!isCurrent()) return;
    if (!turn.ok) {
      setError(turn.error);
      if (speakStageOpenRef.current) setSpeakCall((current) => ({ ...current, error: turn.error }));
      if (overlayOpenRef.current) setOverlayError(turn.error);
      return;
    }
    if (speakStageOpenRef.current) setSpeakCall((current) => ({ ...current, reply: turn.text, error: "" }));
    await speak(turn.text, turn.replyReceipt?.messageId, undefined, undefined, true);
  }

  function clearStageTimeout() {
    stageGenRef.current += 1;
    if (stageTimerRef.current) {
      window.clearTimeout(stageTimerRef.current);
      stageTimerRef.current = 0;
    }
  }

  const { publishConnectStage, noteConnectFailure } = createVoiceStageTransitions({
    stageGenRef,
    stageTimerRef,
    overlayOpenRef,
    connectStateRef,
    voiceActiveRef,
    speakStageOpenRef,
    clearStageTimeout,
    setOverlayPhase,
    setOverlayError,
    setError,
    setVoiceListening,
    setSpeakCallError: (message) => setSpeakCall((current) => ({ ...current, error: message })),
    stopVoiceSession,
    schedule: (callback, delay) => window.setTimeout(callback, delay),
    cancelTimer: (handle) => window.clearTimeout(handle),
  });

  const pushBarge = createBargeInTransition({
    bargeRef,
    holdInterruptedRef,
    overlayOpenRef,
    voiceSessionRef: voiceSession,
    interruptSpeakPlayback,
    setOverlayPhase,
    schedule: (callback, delay) => window.setTimeout(callback, delay),
  });

  function commitDictation(action: DictationAction, announce = true) {
    const prev = { ...dictationRef.current, draft: draftRef.current };
    let next = reduceDictation(prev, action);
    if (action.type === "stop_inserted") {
      const base = dictationBaseRef.current ?? draftRef.current;
      const transcript = formatDictation(action.text, dictationPrefsRef.current.dictionary);
      next = { ...next, draft: appendDictationText(base, transcript) };
      recordDictation(preferenceStorage, transcript);
      dictationBaseRef.current = null;
    }
    dictationRef.current = next;
    setDictation(next);
    if (next.draft !== draftRef.current) {
      draftRef.current = next.draft;
      setDraft(next.draft);
    }
    if (announce && next.status && next.status !== prev.status) {
      setNotice(`${next.status} Browser speech, not a realtime voice session.`);
    }
    return next;
  }

  function cancelBrowserDictation(announce = true): boolean {
    const rec = dictationRecRef.current;
    dictationBufferRef.current = "";
    userStoppedDictationRef.current = true;
    let requested = !rec;
    if (rec?.abort) { try { rec.abort(); requested = true; } catch { /* try stop separately */ } }
    if (rec) { try { rec.stop(); requested = true; } catch { /* retain failed recognizer for retry */ } }
    if (!requested) { setNotice("Browser dictation shutdown could not be confirmed. Check the microphone before continuing."); return false; }
    if (dictationRecRef.current === rec) dictationRecRef.current = null;
    if (dictationRef.current.phase !== "idle") commitDictation({ type: "cancel" }, announce);
    setDictationLevel(0);
    return true;
  }
  function stopBrowserDictation() {
    if (dictationRef.current.phase !== "recording") return;
    userStoppedDictationRef.current = true;
    const rec = dictationRecRef.current;
    try { rec?.stop(); } catch { setNotice("Browser dictation shutdown could not be confirmed. Check the microphone before continuing."); return; }
    if (dictationRecRef.current === rec) dictationRecRef.current = null;
    commitDictation({ type: "stop_begin" }, false);
    window.setTimeout(() => {
      if (dictationRef.current.phase !== "transcribing") return;
      const text = dictationBufferRef.current.trim();
      dictationBufferRef.current = "";
      const peak = dictationRef.current.peakLevel;
      setDictationLevel(0);
      if (!text && peak < DICTATION_SILENCE_PEAK) {
        commitDictation({ type: "stop_silent" });
        return;
      }
      if (!text) {
        commitDictation({ type: "stop_empty" });
        return;
      }
      commitDictation({ type: "stop_inserted", text });
    }, 220);
  }

  function voiceCanStart() {
    if (taskCaptureRecovery.blocked()) { setNotice("Microphone capture or shutdown is pending. Check the microphone before starting voice."); return false; }
    if (sessionCallbacksRef.current.serverCapture.pending || serverDictationRef.current) { setNotice("Dictation capture is active or shutdown is unconfirmed. Check the microphone before starting voice."); return false; }
    if (dictationRecRef.current && userStoppedDictationRef.current) { setNotice("Browser dictation shutdown is unconfirmed. Check the microphone before starting voice."); return false; }
    if (wsRef.current.halted) { setError("Emergency stop is on. Voice was not started."); return false; }
    const host = typeof window === "undefined" ? "" : window.location.hostname;
    const localPreview = host === "127.0.0.1" || host === "localhost";
    if (statusSignedIn !== true && !localPreview) { setVoiceSignInNotice(true); return false; }
    return true;
  }
  function startBrowserDictation() {
    if (!dictationPrefsRef.current.enabled) { setNotice("Dictation is off in Voice settings."); return; }
    if (!voiceCanStart()) return;
    if (wsRef.current.halted) {
      setError("Emergency stop is on. Dictation was not started.");
      return;
    }
    if (
      overlayOpenRef.current ||
      voiceActiveRef.current ||
      voiceSession.current?.isOpen ||
      voiceSession.current?.isCapturing ||
      isLiveVoiceOccupied()
    ) {
      setNotice("End live voice before dictation. Dictation is browser speech, not a realtime voice session.");
      return;
    }
    if (dictationRef.current.phase !== "idle") return;
    const testText = dictationTranscriptForTestAudio(new URLSearchParams(window.location.search).get("voiceTestAudio"));
    if (testText) {
      commitDictation({ type: "stop_inserted", text: testText });
      setDictationLevel(0);
      setNotice("Test clip inserted into the composer. Browser speech path, not a realtime voice provider. Nothing was sent.");
      return;
    }
    const Ctor = browserSpeechCtor();
    if (!Ctor) {
      void startServerDictation();
      return;
    }
    commitDictation({ type: "start" });
    setDictationLevel(0.2);
    interruptSpeakPlayback();
    const rec = new Ctor();
    rec.lang = dictationPrefsRef.current.language || navigator.language || "en-US";
    rec.continuous = true;
    rec.interimResults = true;
    dictationBufferRef.current = "";
    userStoppedDictationRef.current = false;
    rec.onresult = (event) => {
      if (userStoppedDictationRef.current && dictationRecRef.current === rec) return;
      let finalText = "";
      let interim = "";
      const results = event.results;
      for (let i = 0; i < results.length; i++) {
        const row = results[i];
        const transcript = row?.[0]?.transcript ?? "";
        if (row?.isFinal) finalText += transcript;
        else interim += transcript;
      }
      dictationBufferRef.current = `${finalText} ${interim}`.trim();
      if (dictationBufferRef.current) {
        const next = appendDictationText(dictationBaseRef.current ?? "", dictationBufferRef.current);
        if (dictationPrefsRef.current.live && next !== draftRef.current) {
          draftRef.current = next;
          setDraft(next);
        }
        setDictationLevel(0.45);
        commitDictation({ type: "level", level: 0.45 }, false);
      }
    };
    rec.onerror = (event) => {
      if (userStoppedDictationRef.current && dictationRecRef.current === rec) return;
      const code = event.error || "";
      if (code === "no-speech" || code === "aborted") return;
      userStoppedDictationRef.current = true;
      dictationRecRef.current = null;
      setDictationLevel(0);
      if (code === "service-not-allowed" || code === "network" || code === "audio-capture") {
        dictationRef.current = { ...dictationRef.current, phase: "idle" };
        setDictation((current) => ({ ...current, phase: "idle" }));
        void startServerDictation();
        return;
      }
      commitDictation({
        type: "stop_error",
        message: code === "not-allowed"
          ? "Microphone permission was denied. Nothing was inserted. Speak was not opened."
          : "Browser speech failed. Nothing was inserted. Speak was not opened.",
      });
    };
    rec.onend = () => {
      if (userStoppedDictationRef.current) {
        if (dictationRecRef.current === rec) { dictationRecRef.current = null; commitDictation({ type: "cancel" }, false); setDictationLevel(0); }
        return;
      }
      if (dictationRef.current.phase !== "recording") return;
      stopBrowserDictation();
    };
    dictationRecRef.current = rec;
    try {
      rec.start();
      dictationBaseRef.current = draftRef.current;
      setNotice(dictationPrefsRef.current.live ? "Listening. Words appear as you speak." : "Listening. Your transcript will appear when you finish.");
    } catch {
      dictationRecRef.current = null;
      setDictationLevel(0);
      dictationRef.current = { ...dictationRef.current, phase: "idle" };
      setDictation((current) => ({ ...current, phase: "idle" }));
      void startServerDictation();
    }
  }

  function stopServerDictation(): boolean {
    const state = sessionCallbacksRef.current.serverCapture;
    state.generation++; state.interrupted = state.pending || Boolean(serverDictationRef.current);
    let failed = false;
    const recorder = serverDictationRef.current; if (recorder) {
      try { recorder.cancel(); } catch { failed = true; }
      try { recorder.stream?.getTracks().forEach(track => { try { track.stop(); } catch { failed = true; } }); } catch { failed = true; }
      if (!failed && serverDictationRef.current === recorder) serverDictationRef.current = null;
    }
    if (recorder && dictationRef.current.phase !== "idle") commitDictation({ type: "cancel" }, false);
    if (failed || state.pending) { setNotice("Dictation capture shutdown is unconfirmed. Check the microphone before continuing."); return false; }
    state.interrupted = false;
    return true;
  }
  function onDictationMic() {
    const capture = sessionCallbacksRef.current.serverCapture;
    if (capture.interrupted) { if (!stopServerDictation()) setNotice("Dictation capture shutdown is unconfirmed. Check the microphone before continuing."); return; }
    if (capture.pending) { setNotice("Dictation capture is still starting. Wait before trying again."); return; }
    if (serverDictationRef.current) {
      void finishServerDictation();
      return;
    }
    if (dictationRecRef.current || dictationRef.current.phase === "recording") {
      stopBrowserDictation();
      return;
    }
    startBrowserDictation();
  }
  async function startServerDictation() {
    if (!dictationPrefsRef.current.enabled) return;
    const inputProvider = loadVoiceStages(preferenceStorage).inputProvider;
    if (!draftOwner) { setError("Sign in before server dictation. Nothing was recorded."); return; }
    if (currentFreeOnly.current && inputProvider !== "handy") { setError("Free-only mode keeps the selected cloud transcription provider off. Choose Handy for local input."); return; }
    if (wsRef.current.halted) {
      setError("Emergency stop is on. Dictation was not started.");
      return;
    }
    if (overlayOpenRef.current || voiceActiveRef.current || voiceSession.current?.isOpen || isLiveVoiceOccupied()) {
      setNotice("End Speak before the mic. The mic only inserts words. It does not talk back.");
      return;
    }
    const capture = sessionCallbacksRef.current.serverCapture;
    if (capture.pending || serverDictationRef.current) { setNotice("Dictation capture is active or still starting. Check the microphone before retrying."); return; }
    const generation = ++capture.generation, operationId = crypto.randomUUID(); capture.pending = true; capture.interrupted = false;
    let recorder: (DictationRecorder & { captureOwner: string; captureScope: string; inputProvider: string; operationId: string; projectId: string | null }) | null = null;
    try {
      interruptSpeakPlayback();
      recorder = Object.assign(await createDictationRecorder(), { captureOwner: draftOwner, captureScope: voiceScope, inputProvider, operationId, projectId: active?.projectId ?? null });
      serverDictationRef.current = recorder;
      if (capture.generation !== generation || !dictationPrefsRef.current.enabled || turnOwner.current !== draftOwner || currentVoiceScope.current !== voiceScope) { stopServerDictation(); return; }
      await recorder.start();
      if (capture.generation !== generation || serverDictationRef.current !== recorder || turnOwner.current !== draftOwner || currentVoiceScope.current !== voiceScope) { if (!serverDictationRef.current) serverDictationRef.current = recorder; stopServerDictation(); return; }
      commitDictation({ type: "start" });
      dictationBaseRef.current = draftRef.current;
      setNotice(`Dictation input is ${inputProvider}. Speak, then press Mic again. Audio goes only to that selected input provider; the transcript is inserted without sending a chat message.`);
    } catch (error) {
      const current = capture.generation === generation && turnOwner.current === draftOwner && currentVoiceScope.current === voiceScope; if (!recorder && (error as DictationSetupError | null)?.cleanupRecorder) recorder = Object.assign((error as DictationSetupError).cleanupRecorder, { captureOwner: draftOwner, captureScope: voiceScope, inputProvider, operationId, projectId: active?.projectId ?? null });
      if (recorder) { if (!serverDictationRef.current) serverDictationRef.current = recorder; stopServerDictation(); }
      if (!current) return;
      commitDictation({ type: "stop_error", message: "This browser could not record. Nothing was transcribed." });
      setNotice(serverDictationRef.current ? "Recording failed and microphone shutdown is unconfirmed. Check the device." : "This browser could not record. Nothing was transcribed. Nothing was sent. Speak was not opened.");
    } finally {
      capture.pending = false;
      if (capture.interrupted && !serverDictationRef.current) capture.interrupted = false;
    }
  }
  async function finishServerDictation() {
    const recorder = serverDictationRef.current;
    if (!recorder) {
      stopBrowserDictation();
      return;
    }
    const capture = sessionCallbacksRef.current.serverCapture, generation = capture.generation;
    if (capture.pending) { setNotice("Dictation is still finishing. Wait before trying again."); return; }
    capture.pending = true; const current = () => capture.generation === generation && turnOwner.current === recorder.captureOwner && currentVoiceScope.current === recorder.captureScope;
    commitDictation({ type: "stop_begin" }, false);
    try {
      const captured = await recorder.stop();
      if (!current()) return;
      if (serverDictationRef.current === recorder) serverDictationRef.current = null;
      if (captured.blob.size < 32) {
        commitDictation({ type: "stop_empty" });
        setNotice("No words were caught. Press the mic, speak, then press it again.");
        return;
      }
      const audioBase64 = await blobToBase64(captured.blob);
      const mime = captured.mime.split(";")[0] || "audio/webm";
      if (!current()) return;
      let body: { ok?: boolean; text?: string; error?: string; provider?: string };
      if (recorder.inputProvider === "handy") {
        const local = await detectWithHandy(audioBase64);
        body = local.ok ? { ok: true, text: local.text, provider: "handy" } : { ok: false, error: local.error || "Handy could not transcribe this recording. No cloud provider was called." };
      } else {
        if (currentFreeOnly.current) { commitDictation({ type: "stop_error", message: "Free-only mode was enabled. No cloud transcription was sent." }); return; }
        const token = getBearerToken();
        const response = await fetch("/api/mind/voice/stt", {
          method: "POST", credentials: "same-origin",
          headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ audioBase64, mime, provider: recorder.inputProvider, operationId: recorder.operationId, projectId: recorder.projectId, freeOnly: currentFreeOnly.current, filename: sanitizeAudioFilename("dictation", mime) }),
        });
        body = await response.json() as typeof body;
        if (!response.ok) body.ok = false;
      }
      if (!current()) return;
      const text = body.text?.trim() ?? "";
      if (body.ok && text) {
        commitDictation({ type: "stop_inserted", text });
        setNotice("Words inserted into the field. Press Send when you want a reply.");
        return;
      }
      commitDictation({ type: "stop_error", message: body.error || "Nothing was transcribed." });
    } catch {
      const wasCurrent = current();
      if (serverDictationRef.current === recorder) stopServerDictation();
      if (!wasCurrent) return;
      commitDictation({ type: "stop_error", message: "Dictation could not finish. Nothing was inserted." });
      if (serverDictationRef.current) setNotice("Dictation failed and microphone shutdown is unconfirmed. Check the device.");
    } finally { capture.pending = false; if (capture.interrupted && !serverDictationRef.current) capture.interrupted = false; }
  }
  function closeVoiceOverlay() {
    overlayOpenRef.current = false;
    setVoiceOverlayOpen(false);
    setOverlayPhase("idle");
    setOverlayError(null);
    setOverlayNotice(null);
    holdInterruptedRef.current = false;
    clearStageTimeout();
    bargeRef.current = createBargeInState();
    const stopped = stopVoiceSession();
    setNotice(stopped ? "Voice mode closed. Realtime stop was requested; remote shutdown is not independently confirmed." : "Voice mode closed, but voice shutdown could not be confirmed. Check the microphone and audio.");
  }
  function clearOverlayFlag() {
    overlayOpenRef.current = false;
    setVoiceOverlayOpen(false);
    setOverlayPhase("idle");
    setOverlayError(null);
    setOverlayNotice(null);
  }

  function selectSpeakAnswerModel(id: string) {
    applySpeakModelSelection(id, {
      choices: speakModelChoices,
      isBotChat: Boolean(active?.agentId || active?.botProvider || active?.botTier),
      clearProviderFailure: () => { if (failure?.target === "provider") clearFailure(); },
      setNotice,
      setLogicRoute,
      setProviderChoice: (provider) => { setLogicRoute(null); setProviderChoice(provider); },
      setBotProvider: (provider) => {
        if (!active) return;
        setWs((prev) => ({
          ...prev,
          chats: prev.chats.map((chat) => chat.id === active.id
            ? { ...chat, botProvider: provider, botTier: chat.botTier ?? modelTier }
            : chat),
        }));
      },
      setGrokModel,
      setProviderModel: (provider, model) => setProviderModels((previous) => ({ ...previous, [provider]: model })),
    });
  }

  function openSpeakStage() {
    closeMenus();
    clearOverlayFlag();
    setSpeakMinimized(false);
    if (speakStageOpenRef.current) return;
    setPinnedSpeakScope({ owner: draftOwner, scope: workspaceVoiceScope, chatId: activeId });
    setSpeakCall({ heard: "", reply: "", error: "" });
    setSpeakStageOpen(true);
  }

  function pickModule(item: ModuleSuggestion) {
    if (item.action === "speak") {
      openSpeakStage();
      return;
    }
    if (item.action === "dictate") {
      onDictationMic();
      return;
    }
    if (item.action === "model" && item.tier && (MODEL_TIERS as readonly string[]).includes(item.tier)) {
      chooseModelTier(item.tier as ModelTier);
      setNotice(`Model set to ${item.tier}. No call was started.`);
      return;
    }
    const views = new Set<string>([
      "command", "intelligence", "chat", "projects", "memory", "agents", "runs", "research", "files",
      "connected", "tools", "build", "code", "scheduled", "integrations", "activity", "help", "skills", "settings",
      "voice",
    ]);
    if (item.action === "view" && item.view && views.has(item.view)) {
      setView(item.view as View);
      setNavOpen(false);
    }
  }

  function closeSpeakStage() {
    if (liveThread.current?.scope === voiceScope && view === "chat") setActiveId(liveThread.current.id);
    liveThread.current = null;
    let playbackStopFailed = false;
    try { interruptSpeakPlayback(); } catch { playbackStopFailed = true; }
    speakStageOpenRef.current = false;
    setSpeakStageOpen(false);
    setPinnedSpeakScope(null);
    if (!overlayOpenRef.current) void listen({ mode: "stop" });
    if (playbackStopFailed) setNotice("Speak closed, but playback shutdown could not be confirmed. Check device audio.");
  }

  function interruptVoiceOverlay() {
    pushBarge({ type: "manual_interrupt" });
  }

  async function openVoiceOverlay() {
    if (!voiceCanStart()) return;
    if (isLiveVoiceOccupied()) {
      setNotice(LIVE_VOICE_BUSY_MESSAGE);
      return;
    }
    if (!cancelBrowserDictation(false)) return;
    setSpeakStageOpen(false);
    overlayOpenRef.current = true;
    setVoiceOverlayOpen(true);
    setOverlayError(null);
    if (voiceSession.current?.isOpen || voiceActiveRef.current || listenMintAbortRef.current) {
      setOverlayPhase(bargeRef.current.phase === "speaking" ? "speaking" : "listening");
      setOverlayNotice("Realtime voice session. Not browser dictation.");
      return;
    }
    if (!allowCancel(voiceCancelBudgetRef.current)) {
      setOverlayNotice("Too many voice mode starts. Wait a moment.");
      setNotice("Too many voice mode starts. Wait a moment.");
      return;
    }
    setOverlayNotice("Realtime voice session. Not browser dictation.");
    setOverlayPhase("idle");
    holdInterruptedRef.current = false;
    bargeRef.current = createBargeInState();
    await listen({ mode: "start" });
  }

  async function retryVoiceOverlay() {
    if (!voiceCanStart()) return;
    if (!allowCancel(voiceCancelBudgetRef.current)) {
      setOverlayNotice("Too many voice retries. Wait a moment.");
      return;
    }
    if (isLiveVoiceOccupied()) {
      setOverlayNotice(LIVE_VOICE_BUSY_MESSAGE);
      return;
    }
    if (!stopVoiceSession()) { setOverlayNotice("Voice shutdown is unconfirmed. Check the microphone and audio before retrying."); return; }
    overlayOpenRef.current = true;
    setVoiceOverlayOpen(true);
    setOverlayError(null);
    setOverlayPhase("idle");
    holdInterruptedRef.current = false;
    bargeRef.current = createBargeInState();
    await listen({ mode: "start" });
  }

  async function listen(opts?: { mode?: "toggle" | "start" | "stop" }) {
    const mode = opts?.mode ?? "toggle";
    const sessionBusy = Boolean(
      voiceActiveRef.current ||
        voiceSession.current?.isOpen ||
        voiceSession.current?.isCapturing ||
        listenMintAbortRef.current,
    );
    const action = resolveListenAction(mode, sessionBusy);
    if (action === "start" && isLiveVoiceOccupied()) {
      if (speakStageOpenRef.current) setSpeakCall((current) => ({ ...current, error: LIVE_VOICE_BUSY_MESSAGE }));
      setNotice(LIVE_VOICE_BUSY_MESSAGE);
      if (overlayOpenRef.current) setOverlayNotice(LIVE_VOICE_BUSY_MESSAGE);
      return;
    }
    if (action === "stop") {
      const stopped = stopVoiceSession();
      listenGuardRef.current.end();
      const message = stopped ? "Voice capture stop requested. Device and remote shutdown are not independently confirmed." : "Voice shutdown could not be confirmed. Check the microphone and audio.";
      setNotice(message);
      if (overlayOpenRef.current) {
        setOverlayPhase("idle");
        setOverlayNotice(message);
      }
      return;
    }
    if (action === "start" && currentFreeOnly.current) {
      const message = "Free-only mode is on. Cloud voice requires a billable provider. Browser dictation is still available when supported.";
      setSpeakCall((current) => ({ ...current, error: message }));
      setOverlayError(message);
      setError(message);
      return;
    }
    if (action === "start" && !voiceCanStart()) return;
    if (action === "ignore") {
      // Already listening or minting — do not toggle-stop (fixes reconnect/PTT race).
      return;
    }
    if (!listenGuardRef.current.begin()) {
      setNotice("Voice is already starting. Wait a moment.");
      return;
    }
    const flight = beginFlight(flightGateRef.current);
    if (!flight) {
      listenGuardRef.current.end();
      setNotice("Voice is already starting. Wait a moment.");
      return;
    }
    // Cut message-level Speak / TTS / browser speech before opening the mic.
    interruptSpeakPlayback();
    if (ws.halted) {
      endFlight(flightGateRef.current, flight.generation);
      listenGuardRef.current.end();
      const haltedMessage = "Emergency stop is on. Voice was not started.";
      setError(haltedMessage);
      if (overlayOpenRef.current) {
        const failed = failStage("idle", haltedMessage);
        connectStateRef.current = failed;
        setOverlayPhase("error");
        setOverlayError(failed.error);
      }
      return;
    }
    setError(null);
    setNotice(null);
    if (overlayOpenRef.current) setOverlayError(null);
    // Close any stale session before minting a new secret (spam / race).
    voiceSession.current?.close();
    voiceSession.current = null;
    voiceActiveRef.current = true;

    const mintAbort = new AbortController();
    listenMintAbortRef.current = mintAbort;
    const markCanceled = () => {
      if (listenMintAbortRef.current !== mintAbort) return;
      if (connectStateRef.current.stage === "error") {
        voiceActiveRef.current = false;
        setVoiceListening(false);
        return;
      }
      clearStageTimeout();
      voiceActiveRef.current = false;
      setNotice("Voice start canceled.");
      setVoiceListening(false);
      if (overlayOpenRef.current) {
        setOverlayPhase("idle");
        setOverlayNotice("Voice start canceled.");
      }
    };

    try {
      publishConnectStage("getting_session");
      if (mintAbort.signal.aborted) return;
      setNotice("Minting voice session… (press mic or release Space to cancel)");

      let secret: Awaited<ReturnType<typeof createVoiceClientSecret>>;
      try {
        secret = await withSessionTimeout(() => createVoiceClientSecret({ data: { freeOnly: currentFreeOnly.current } }), undefined, mintAbort.signal);
        if (mintAbort.signal.aborted) {
          markCanceled();
          return;
        }
      } catch (caught) {
        if (mintAbort.signal.aborted) {
          markCanceled();
          return;
        }
        noteConnectFailure("getting_session", normalizeVoiceConnectError(caught) || formatVoiceClientError(caught));
        return;
      }
      if (!secret || typeof secret !== "object" || !("ok" in secret)) {
        noteConnectFailure("getting_session", formatVoiceClientError(secret));
        return;
      }
      if (secret.ok) {
        const expiresAt = "expiresAt" in secret && typeof secret.expiresAt === "number" ? secret.expiresAt : 0;
        if (expiresAt > 0 && secretNeedsRemint(expiresAt) && !mintAbort.signal.aborted) {
          setNotice("Voice secret is near expiry. Minting a fresh session…");
          try {
            secret = await withSessionTimeout(() => createVoiceClientSecret({ data: { freeOnly: currentFreeOnly.current } }), undefined, mintAbort.signal);
          } catch (caught) {
            if (mintAbort.signal.aborted) {
              markCanceled();
              return;
            }
            noteConnectFailure("getting_session", normalizeVoiceConnectError(caught) || formatVoiceClientError(caught));
            return;
          }
        }
      }
      if (mintAbort.signal.aborted) {
        markCanceled();
        return;
      }
      if (!secret || typeof secret !== "object" || !("ok" in secret)) {
        noteConnectFailure("getting_session", formatVoiceClientError(secret));
        return;
      }
      if (!secret.ok) {
        noteConnectFailure("getting_session", formatVoiceClientError(secret));
        return;
      }

      publishConnectStage("connecting");
      const voiceChat = wsRef.current.chats.find((item) => item.id === activeId) ?? null;
      const sessionMode = getVoiceMode();
      const voiceBuilt = voiceSessionInstructions({
        mode: sessionMode,
        personalityId: speakStylePersonality(typeof localStorage === "undefined" ? null : preferenceStorage.getItem("adrian-speak-style")),
        customPersonality: voiceChat?.customPersonality ?? "",
        modeInstruction: loadModeInstructions(preferenceStorage).companion,
        characterId: readStoredCharacterId(preferenceStorage),
      });
      const record = makeCallHistory();
      const isCurrent = (): boolean => voiceSession.current === session && session.isOpen && !wsRef.current.halted && currentVoiceScope.current === voiceScope;
      let turnNumber = 0;
      const session: RealtimeVoiceSession = new RealtimeVoiceSession(
        {
          onPlaybackPause: (paused) => {
            if (voiceSession.current === session) setPlaybackPausedSession(paused ? session : null);
          },
          onTranscript: (text) => {
            if (!isCurrent()) return;
            const turn = ++turnNumber;
            setVoiceLiveTranscript(clampLiveTranscript(text));
            if (speakStageOpenRef.current) setSpeakCall((current) => ({ ...current, heard: text, error: "" }));
            void latestVoiceTranscript.current(text, record, sessionMode, () => isCurrent() && turnNumber === turn);
          },
          onAssistantTranscript: (text) => {
            if (!isCurrent() || sessionMode === "orchestrator") return;
            appendLiveTranscript("assistant", text, record);
            if (speakStageOpenRef.current) setSpeakCall((current) => ({ ...current, reply: text, error: "" }));
          },
          onPartialTranscript: (text) => {
            if (!isCurrent()) return;
            setVoiceLiveTranscript(clampLiveTranscript(text));
          },
          onSpeechStarted: () => {
            if (!isCurrent()) return;
            ++turnNumber;
            if (overlayOpenRef.current) {
              pushBarge({ type: "speech_started" });
              return;
            }
            interruptSpeakPlayback();
          },
          onError: (message) => {
            setAvatarPresence("error");
            const shown = message || "Voice realtime error.";
            setError(shown);
            if (speakStageOpenRef.current) setSpeakCall((current) => ({ ...current, error: shown }));
            if (overlayOpenRef.current) {
              const failed = failStage(connectStateRef.current.stage, shown);
              connectStateRef.current = failed;
              setOverlayPhase("error");
              setOverlayError(failed.error);
            }
          },
          onStatus: (status) => {
            const previous = lastSessionStatusRef.current;
            lastSessionStatusRef.current = status;
            setVoiceListening(Boolean(voiceSession.current?.isCapturing));
            if (status === "processing") setAvatarPresence("processing");
            if (status === "speaking") {
              setSpeaking(true);
              if (readAvatarSession().utterance) setAvatarPresence("speaking");
            }
            if (status === "listening") setAvatarPresence("listening");
            if (speakStageOpenRef.current && status === "listening") setSpeakCall((current) => ({ ...current, error: "" }));
            if (status === "idle" || status === "listening" || status === "closed") setSpeaking(false);
            if (status === "idle" || status === "closed") {
              if (!wsRef.current.halted) setAvatarPresence("idle");
              setVoiceLevel(0);
              if (status === "closed") setVoiceLiveTranscript("");
            }
            if (overlayOpenRef.current) {
              if (status === "speaking") {
                holdInterruptedRef.current = false;
                if (bargeRef.current.phase !== "speaking") pushBarge({ type: "session_speaking" });
                setOverlayPhase("speaking");
              } else if (status === "processing") {
                setOverlayPhase((phase) => (phase === "speaking" || phase === "interrupted" ? phase : "processing"));
              } else if (status === "connecting") {
                setOverlayPhase("connecting");
              } else if (status === "listening") {
                if (!holdInterruptedRef.current) {
                  if (bargeRef.current.phase !== "listening") pushBarge({ type: "session_listening" });
                  setOverlayPhase("listening");
                }
              } else if (status === "idle" || status === "closed") {
                pushBarge({ type: "session_idle" });
              }
            }
            if (previous === "speaking" && status !== "speaking") {
              const nextSpeak = completeSpeak(speakQueueRef.current);
              if (nextSpeak && voiceSession.current?.isOpen && status !== "closed" && status !== "idle") {
                voiceSession.current.speakText(nextSpeak);
              } else if (nextSpeak) {
                speakQueueRef.current.active = null;
              }
            }
          },
          onLevel: (level) => {
            setVoiceLevel(level);
            if (!overlayOpenRef.current) return;
            const now = performance.now();
            const dt = lastLevelAtRef.current ? now - lastLevelAtRef.current : 0;
            lastLevelAtRef.current = now;
            pushBarge({ type: "local_rms", level, dtMs: dt });
          },
          onUnexpectedClose: () => {
            clearStageTimeout();
            voiceActiveRef.current = false;
            listenGuardRef.current.end();
            setVoiceListening(false);
            setVoiceLevel(0);
            setVoiceLiveTranscript("");
            setSpeakingMessageId(null);
    setSpeaking(false);
            setError(VOICE_CONNECTION_DROPPED);
            setNotice(VOICE_CONNECTION_DROPPED);
            if (overlayOpenRef.current) {
              const failed = failStage("connecting", VOICE_CONNECTION_DROPPED);
              connectStateRef.current = failed;
              setOverlayPhase("error");
              setOverlayError(failed.error ?? VOICE_CONNECTION_DROPPED);
            }
            if (speakStageOpenRef.current) {
              setSpeakCall((current) => ({ ...current, error: VOICE_CONNECTION_DROPPED }));
              return;
            }
            if (voiceReconnectRef.current < 1) {
              voiceReconnectRef.current += 1;
              setNotice("Voice connection dropped. Reconnecting once…");
              reconnectTimer.current = window.setTimeout(() => {
                void listenRef.current({ mode: "start" });
              }, 400);
            }
          },
        },
        sharedAudioOutput,
        undefined,
        { voice: voiceChoiceRef.current, instructions: voiceBuilt.instructions, transcriptOnly: true,
          voiceIsolation: loadVoiceSettings(preferenceStorage).activation === "isolation",
        },
      );
      voiceSession.current = session;
      await session.connect(secret.value);
      if (mintAbort.signal.aborted) {
        session.close();
        if (voiceSession.current === session) voiceSession.current = null;
        markCanceled();
        return;
      }
      publishConnectStage("requesting_mic");
      const startMuted = voiceMutedRef.current || (speakStageOpenRef.current && loadVoiceSettings(preferenceStorage).activation === "push_to_talk");
      session.setMuted(startMuted);
      setVoiceMicMuted(startMuted);
      await session.startCapture();
      if (mintAbort.signal.aborted || voiceSession.current !== session || !session.isCapturing) return;
      publishConnectStage("listening");
      setVoiceListening(true);
      voiceReconnectRef.current = 0;
      listenMintAbortRef.current = null;
      const modeLabel = voiceModeRef.current === "orchestrator" ? "Orchestrator" : "Direct";
      setNotice(`Realtime voice listening (${modeLabel}). Hold Space or press mic to stop.`);
      if (overlayOpenRef.current) setOverlayNotice(`Realtime voice listening (${modeLabel}).`);
    } catch (caught) {
      if (mintAbort.signal.aborted || listenMintAbortRef.current !== mintAbort) return;
      stopVoiceSession();
      const normalized = normalizeVoiceConnectError(caught);
      const mic = formatMicCaptureError(caught);
      const message = /sign in/i.test(normalized) ? normalized : mic || normalized || formatVoiceClientError(caught);
      const stage = connectStateRef.current.stage === "idle" ? "connecting" : connectStateRef.current.stage;
      const failed = failStage(stage, message);
      connectStateRef.current = failed;
      setError(message);
      if (speakStageOpenRef.current) setSpeakCall((current) => ({ ...current, error: message }));
      if (overlayOpenRef.current) {
        setOverlayPhase("error");
        setOverlayError(failed.error);
      }
    } finally {
      endFlight(flightGateRef.current, flight.generation);
      if (listenMintAbortRef.current === mintAbort && !voiceSession.current?.isOpen) listenMintAbortRef.current = null;
      if (flightGateRef.current.generation === flight.generation && !voiceSession.current?.isOpen) {
        voiceActiveRef.current = false;
        listenGuardRef.current.end();
      }
    }
  }
  listenRef.current = (opts) => {
    void listen(opts);
  };

  async function checkRea() {
    setReaBusy(true);
    setError(null);
    const result = await reaDoctor();
    setReaBusy(false);
    if (!result.ok) {
      setReaReport(result.error);
      setWs((prev) => pushAudit(prev, "rea_doctor", "rea", "failed"));
      return;
    }
    const gaps = result.gaps.map((gap) => `${gap.name}: ${gap.detail}`).join("\n");
    setReaReport(
      `REA ${result.version} (${result.package}). Exit ${result.exitCode}. Healthy: ${result.healthy ? "yes" : "no"}.\n${gaps || "No gaps reported."}`,
    );
    setWs((prev) => pushAudit(prev, "rea_doctor", "rea", result.healthy ? "healthy" : "not healthy"));
  }

  async function inspectWithRea(file: { name: string; text: string }, destination: View = "research") {
    setReaBusy(true);
    setView(destination);
    setError(null);
    let result: Awaited<ReturnType<typeof reaInspect>>;
    try {
      result = await reaInspect({ data: file });
    } catch {
      setReaReport(`Could not inspect ${file.name}. Check your connection and try again.`);
      return;
    } finally {
      setReaBusy(false);
    }
    if (!result.ok) {
      setReaReport(result.error);
      setWs((prev) => pushAudit(prev, "rea_inspect", file.name, "failed"));
      return;
    }
    setReaReport(
      `${result.provider} ran ${result.operation} on a ${result.format}.\nEvidence ${result.evidenceId ?? "not returned"}.\nSHA-256 ${result.sha256 ?? "not returned"}.\nSource ${result.source}.`,
    );
    setWs((prev) => pushAudit(prev, "rea_inspect", file.name, result.evidenceId ?? "no evidence id"));
  }

  const memories = ws.memories.filter((item) => {
    if (!showArchived && item.archived) return false;
    if (memoryTab === "chat" && item.scope !== "chat") return false;
    if (memoryTab === "mine" && item.scope !== "global") return false;
    if (memoryTab === "project" && item.scope !== "project") return false;
    if (memoryTab === "project" && memoryProject && item.projectId !== memoryProject) return false;
    return item.text.toLowerCase().includes(memoryQuery.trim().toLowerCase());
  });
  const memoryBytes = ws.memories.reduce((sum, item) => sum + new TextEncoder().encode(item.text).length, 0);
  const mcpBoard = savedMcpPresentation(mcpSavedListState, mcpServers);
  closeVoiceOverlayRef.current = closeVoiceOverlay;
  sessionCallbacksRef.current.cancelDictation = cancelBrowserDictation;
  const shortcutHandler = useRef<(id: ShortcutAction, event: KeyboardEvent) => boolean>(() => false);
  shortcutHandler.current = (id, event) => {
    const elements = keyboardEventTargets(event).filter((node): node is Element => node instanceof Element);
    if (keyboardPathHasOpenDialog(event) || elements.some((node) => {
      try { return Boolean(node.closest('[role="dialog"], [data-shortcut-capture="true"]')); } catch { return false; }
    })) return false;
    const editor = elements.find((node) => {
      try { return node.matches("textarea, input, select, [contenteditable='true']") || Boolean(node.closest("textarea, input, select, [contenteditable='true']")); }
      catch { return false; }
    });
    const target = editor instanceof HTMLElement ? editor : event.target instanceof HTMLElement ? event.target : null;
    if (editor && !["send", "queue", "background", "focusComposer"].includes(id)) return false;
    if (id === "send" || id === "queue" || id === "background") {
      const composer = target?.matches("textarea") ? target.closest<HTMLFormElement>("form[data-mind-chat-composer]") : null;
      if (!composer || !["command", "chat"].includes(view)) return false;
      if (id === "send") { composer.requestSubmit(); return true; }
      if (id === "queue" && view === "command") { addChatQueue(false); return true; }
      if (!active || view !== "chat") { setNotice("Open the intended conversation to send or queue its draft."); return true; }
      void sendInChat(id === "queue"); return true;
    }
    const socialHost = elements.some((node) => node.matches("[data-adrian-social]"));
    if (editor && socialHost) return false;
    if (id === "commandPalette" || id === "searchChats") {
      closeMenus("palette"); setPaletteOpen(true); searchRef.current?.focus(); return true;
    }
    if (id === "newChat") { openChat(); return true; }
    if (id === "settings") { setSettingsPane(null); setView("settings"); setNavOpen(false); closeMenus(); return true; }
    if (id === "toggleSidebar") { setRailCollapsed(value => !value); return true; }
    if (id === "scheduleCentre") { setView("scheduled"); setNavOpen(false); closeMenus(); return true; }
    if (id === "focusComposer") { window.dispatchEvent(new Event("mind:focus-composer")); return true; }
    if (id === "modelPicker") { closeMenus(); setView(active ? "chat" : "command"); setControlsOpen(true); setModelRowsOpen(true); setNavOpen(false); return true; }
    if (id === "retryGeneration") {
      if (!active || busy) { setNotice("Retry is available after a response finishes in an open conversation."); return true; }
      window.dispatchEvent(new Event("mind:retry-last-message")); return true;
    }
    if (id === "stopGeneration") {
      if (!busy || !active) { setNotice("No response is currently running."); return true; }
      window.dispatchEvent(new Event("mind:stop-generation")); return true;
    }
    if (id === "navigateBack") { viewHistory.back(); return true; }
    if (id === "navigateForward") { viewHistory.forward(); return true; }
    if (id === "fontIncrease" || id === "fontDecrease" || id === "fontReset") {
      const current = readAccessibility(preferenceStorage.getItem(ACCESSIBILITY_KEY));
      const levels = [100, 125, 150, 200] as const;
      const index = Math.max(0, levels.indexOf(current.textScale));
      const textScale = id === "fontReset" ? 100 : id === "fontIncrease" ? levels[Math.min(levels.length - 1, index + 1)] : levels[Math.max(0, index - 1)];
      preferenceStorage.setItem(ACCESSIBILITY_KEY, JSON.stringify({ ...current, textScale }));
      applyAccessibility(readAccessibility(preferenceStorage.getItem(ACCESSIBILITY_KEY)));
      setNotice("Workspace text size: " + textScale + "%.");
      return true;
    }
    if (id === "branch") {
      if (!active?.messages.length || busy) { setNotice("Open a completed conversation to branch it."); return true; }
      const branchId = crypto.randomUUID();
      const at = new Date().toISOString();
      const branch: Chat = { ...active, id: branchId, title: (active.title.slice(0, 66) + " (branch)"), updatedAt: at,
        archived: false, favorite: false, checkpoints: [], retrievalLog: [], forkedFrom: { chatId: active.id, messageId: active.messages.at(-1)!.id, at },
        messages: active.messages.map(({ deliveryOperationId: _deliveryOperationId, deliveryRoute: _deliveryRoute, delivery: _delivery, partialReply: _partialReply, memorySaved: _memorySaved, savedMemoryId: _savedMemoryId, ...message }) => ({ ...message, id: crypto.randomUUID(), inheritedFrom: { chatId: active.id, messageId: message.id } })) };
      setWs((current) => pushAudit({ ...current, chats: [branch, ...current.chats] }, "branch_chat", branchId, active.id));
      setActiveId(branchId); setView("chat"); return true;
    }
    if (id === "documents") { setLibraryBand("files"); setView("files"); }
    else if (id === "build") setView("build");
    else if (id === "pets") { setSettingsPane("bits"); setView("settings"); }
    else return false;
    setNavOpen(false); closeMenus(); return true;
  };
  useEffect(() => {
    function handle(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (keyboardPathHasOpenDialog(event)) return;
      const combination = chord(event);
      if (!combination) return;
      const binding = KEY_ACTIONS.find(([id]) => interfaceSettings.prefs.bindings[id] === combination);
      if (binding && shortcutHandler.current(binding[0], event)) event.preventDefault();
    }
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [interfaceSettings.prefs.bindings]);
  const dictationDisabled = !dictationPrefs.enabled || ws.halted || voiceListening || voiceOverlayOpen;

  const compactRail = railCollapsed && !navOpen;

  const browserActivity = <BrowserActivity owner={draftOwner} halted={ws.halted} scope={draftScope} persistent={persistDraft} onAttach={addImageAttachment} />;
  const composerExtras = <ChatComposerExtras key={draftScope} files={ws.files}
    onImage={file => void addImageAttachment(file)}
    onSelect={file => {
      const attachment = { name: file.name, text: file.text, ...(file.textSha256 ? { source: { fileId: file.id, revision: file.textSha256, name: file.name } } : {}) };
      const limit = Math.max(0, 8000 - draft.length - file.name.length - 32);
      if (attachment.text.length > limit) setExcerpt({ scope: draftScope, file: attachment, limit });
      else { setStaged(attachment); setError(null); setNotice(`Attached ${file.name} from your library.`); }
    }}
    onResearch={() => { if (!researchText.trim()) setResearchText(draft); setResearchBand("search"); setView("research"); }}
    onProject={() => { setView("projects"); setNavOpen(false); }}
    onSearch={() => {
      if (view === "command") { setHomeAction("search"); setCommandMode("research"); }
      else setDraft(text => /^search the web/i.test(text) ? text : "Search the web for " + text);
    }}
  />;
  if (!initialLocationResolved) {
    return <main className="flex min-h-dvh items-center justify-center bg-bg p-4 text-fg" role="status">Opening workspace…</main>;
  }

  return (
    <div id="mind-workspace" tabIndex={-1} data-workspace-ready={ready ? "true" : "false"} className="shell flex h-dvh flex-col bg-bg text-fg md:flex-row" data-view={view} data-search={paletteOpen ? "open" : "closed"}>
      <ChatBits key={account?.id ?? "guest"} panel={bitsPanel} chats={ws.chats.filter(chat => !chat.archived && !chat.temporary).map(chat => ({ id: chat.id, title: shownChatTitle(chat) }))} onActivate={(id) => {
        if (!account) { window.location.assign("/login?next=" + encodeURIComponent("?section=chat")); return; }
        if (id && ws.chats.some(chat => chat.id === id && !chat.archived)) setActiveId(id);
        setView("chat"); setNavOpen(false);
      }} blockGeneration={!account ? "Sign in to generate a companion." : ws.halted ? "Emergency stop is active." : researchFreeOnly ? "Free-only mode is on." : undefined} generate={async (description) => {
        if (!draftOwner || wsRef.current.halted || currentFreeOnly.current) throw new Error("Companion generation is unavailable with the current settings.");
        const token = getBearerToken(), id = crypto.randomUUID();
        const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) ?? "";
        const result = await fetch(prefix + "/api/mind/media/generate", { method:"POST", credentials:"include", headers: { "content-type":"application/json", ...(token ? {authorization:"Bearer " + token} : {}) },
          body: JSON.stringify({prompt:"Create a single centered companion pet avatar with a simple background. " + description, operationId:id, taskId:id, n:1, freeOnly:currentFreeOnly.current}) });
        const payload = await result.json();
        if (!result.ok || !payload.ok || !payload.images?.[0]?.dataUrl) throw new Error(payload.error || "The image provider returned no companion.");
        return payload.images[0].dataUrl;
      }} />
      {notionSelection ? <Overlay labelledBy="notion-choice-title" onDismiss={dismissNotionSelection}>
        <h2 id="notion-choice-title" className="text-lg font-semibold">Choose the Notion page</h2>
        <p className="mt-2 text-sm text-muted">Workspace: {notionSelection.workspaceId}. Select the exact destination. Selecting a page does not approve a write.</p>
        <ul className="mt-3 max-h-80 overflow-auto space-y-2">{notionSelection.pages.map((page) => <li key={page.id}><button type="button" disabled={busy} className="min-h-11 w-full rounded-panel border border-line p-3 text-left" onClick={() => { const choice = notionSelection; dismissNotionSelection(); void askNotion(choice.chat, choice.text, false, page.id, choice.workspaceId); }}><strong>{page.title}</strong><span className="block break-all text-xs text-muted">{page.url}</span></button></li>)}</ul>
        <div className="mt-4 flex gap-3"><button type="button" className="min-h-11 rounded-panel border border-line px-4" onClick={dismissNotionSelection}>Cancel</button>{notionSelection.cursor ? <button type="button" className="min-h-11 rounded-panel border border-line px-4" disabled={busy} onClick={() => void askNotion(notionSelection.chat, notionSelection.text, false, null, notionSelection.workspaceId, undefined, notionSelection.cursor)}>More results</button> : null}</div>
      </Overlay> : null}
      {!speakStageOpen && operator.field}
      {showGlobalMicrophoneBanner({ taskRecording, dictating: dictation.phase === "recording", voiceListening, voiceMuted }) && <p role="status" className="fixed top-2 right-3 z-[180] rounded-panel bg-surface px-3 py-2 text-sm">Microphone in use</p>}
      <MenuMotion />
      {navOpen ? <button type="button" className="fixed inset-0 md:hidden" aria-label="Close menu" style={{ zIndex: 150, background: "transparent" }} onClick={() => setNavOpen(false)} /> : null}
      <aside id="workspace-sidebar" data-collapsed={compactRail} ref={(node) => { navDrawerRef.current = node; pinRailFrame(node); }} onMouseDown={closeNavFromBackdrop} role={navOpen ? "dialog" : undefined} aria-modal={navOpen ? true : undefined} aria-label={navOpen ? "Workspace navigation" : undefined} className={`rail gpt-rail ${navOpen ? "nav-drawer-open flex" : "hidden"} fixed inset-0 z-40 w-full flex-col overflow-hidden md:static md:flex md:h-dvh ${compactRail ? "md:w-[68px]" : "md:w-[236px]"} md:shrink-0`}>
        <div className="gpt-rail-head flex items-center gap-3 px-4 py-4">
          {!compactRail && (
            <p className="flex min-w-0 flex-1 items-center gap-2 text-2xl font-semibold tracking-tight">
              <img src="/assets/adrian-sparkle.webp" alt="" width={22} height={22} loading="eager" decoding="sync" className="mind-brand-sparkle size-[22px] shrink-0" onError={(event) => { event.currentTarget.style.display = "none"; }} />
              <span className="truncate">Adrian</span>
            </p>
          )}
          <button
            type="button"
            className="grid size-11 place-items-center rounded-full bg-white/8"
            aria-label="Search workspace"
            onClick={() => {
              navWasOpenRef.current = false;
              closeMenus("palette");
              setPaletteOpen(true);
              setNavOpen(false);
              window.setTimeout(() => searchRef.current?.focus(), 0);
            }}
          >
            <Search size={20} strokeWidth={1.75} />
          </button>
          <button ref={navCloseRef} type="button" className="grid size-11 place-items-center rounded-full bg-white/8 md:hidden" aria-label="Close menu" onClick={() => setNavOpen(false)}>
            <span className="icon-x" aria-hidden="true" />
          </button>
          <button type="button" className="hidden size-11 place-items-center rounded-full bg-white/8 md:grid" aria-label={compactRail ? "Open sidebar" : "Collapse sidebar"} title={compactRail ? "Open sidebar" : "Collapse sidebar"} aria-controls="workspace-sidebar" aria-expanded={!compactRail} onClick={() => setRailCollapsed(value => !value)}>
            <PanelLeft className="size-4" />
          </button>
        </div>
        <nav ref={pinRailScroll} className="min-h-0 flex-1 overflow-y-auto px-3 pb-3" data-testid="workspace-nav" style={{ overflowY: "auto", minHeight: 0 }}>
          <div className="grid gap-1">
            <button type="button" className="nav-item min-h-11 px-3 text-left text-sm font-semibold" onClick={() => { setTemporary(false); setActiveId(null); setView("command"); setNavOpen(false); }}><SidebarNewChat size={20} aria-hidden="true" />New chat</button>
            <button type="button" className="nav-item min-h-11 px-3 text-left text-sm" onClick={() => { setTemporary(true); setActiveId(null); setView("command"); setNavOpen(false); }}><SidebarTemporaryChat size={20} aria-hidden="true" />Temporary chat</button>
          </div>
          <button
            type="button"
            data-testid="nav-route-dashboard"
            title="Dashboard"
            aria-label="Dashboard"
            aria-current={view === "dashboard" ? "page" : undefined}
            className={`nav-item mb-4 flex min-h-11 w-full items-center gap-3 rounded-2xl px-3 text-sm font-medium ${compactRail ? "justify-center px-0" : ""} ${view === "dashboard" ? "nav-item-active" : "text-muted"}`}
            onClick={() => { setView("dashboard"); setNavOpen(false); closeMenus(); }}
          >
            <SidebarDashboard size={20} className="shrink-0" aria-hidden="true" />
            {!compactRail && "Dashboard"}
          </button>
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="mb-4">
              {!compactRail && <p ref={showRailLabel} className="meta-label px-3 pb-2">{group.label}</p>}
              <div className="space-y-1">
                {group.items.map((item) => {
                  const on = view === item.id;
                  const button = (
                    <button
                      key={item.id}
                      type="button"
                      title={item.label}
                      aria-label={item.label}
                      aria-current={on ? "page" : undefined}
                      onClick={() => {
                        setView(item.id);
                        setNavOpen(false);
                        closeMenus();
                      }}
                      className={`nav-item flex min-h-11 w-full items-center gap-3 rounded-2xl px-3 text-sm font-medium ${on ? "nav-item-active" : "text-muted hover:bg-white/5"} ${compactRail ? "justify-center px-0" : ""}`}
                    >
                      <item.icon className="size-5 shrink-0" strokeWidth={1.7} aria-hidden="true" />
                      {!compactRail && item.label}
                    </button>
                  );
                  return button;
                })}
              </div>
            </div>
          ))}
          <Link
            to="/explore"
            data-testid="nav-route-explore"
            className={`nav-item flex min-h-11 items-center gap-3 rounded-2xl px-3 text-sm font-medium text-muted ${compactRail ? "justify-center" : ""}`}
            onClick={() => setNavOpen(false)}
          >
            <SidebarExplore className="size-5 shrink-0" aria-hidden="true" />
            {!compactRail && "Explore"}
          </Link>
          <Link
            to="/frontier"
            data-testid="nav-route-frontier"
            className={`nav-item flex min-h-11 items-center gap-3 rounded-2xl px-3 text-sm font-medium text-muted ${compactRail ? "justify-center" : ""}`}
            onClick={() => setNavOpen(false)}
          >
            <SidebarFrontier className="size-5 shrink-0" aria-hidden="true" />
            {!compactRail && "Frontier"}
          </Link>
          <button
            type="button"
            data-testid="nav-route-social"
            aria-label="Adrian Social"
            aria-current={view === "social" ? "page" : undefined}
            className={`nav-item flex min-h-11 w-full items-center gap-3 rounded-2xl px-3 text-sm font-medium ${view === "social" ? "nav-item-active" : "text-muted"} ${compactRail ? "justify-center" : ""}`}
            onClick={openSocial}
          >
            <SidebarSocial className="size-5 shrink-0" aria-hidden="true" />
            {!compactRail && "Adrian Social"}
          </button>
          <Link
            to="/gpt-wrapper"
            search={{ workspace: embeddedWorkspaceSearch(router.state.location.searchStr) }}
            data-testid="nav-route-gpt-wrapper"
            aria-label="GPT wrapper"
            className={`nav-item flex min-h-11 items-center gap-3 rounded-2xl px-3 text-sm font-medium text-muted ${compactRail ? "justify-center" : ""}`}
            onClick={() => setNavOpen(false)}
          >
            <SidebarGptWrapper className="size-5 shrink-0" aria-hidden="true" />
            {!compactRail && "GPT wrapper"}
          </Link>
          {!compactRail && (
            <>
            <button
              type="button"
              className="nav-item mt-3 flex min-h-11 w-full items-center rounded-2xl px-3 text-left text-sm font-medium text-muted"
              aria-expanded={navMoreOpen}
              aria-haspopup="menu"
              onClick={(event) => {
                const next = !navMoreOpen;
                closeMenus("nav");
                setNavMoreAnchor(event.currentTarget.getBoundingClientRect());
                setNavMoreOpen(next);
              }}
            >
              More
            </button>
            {navMoreHold ? (
              <AnchoredCard anchor={navMoreAnchor} label="More" onClose={() => setNavMoreOpen(false)} testId="nav-more-panel" width={640} align="start" phase={navMoreOpen ? "open" : "close"}>
              <MenuShelf width="100%" testId="nav-more-shelf">
                {([
                  ["People", ["intelligence", "agents", "voice"]],
                  ["Work", ["tools", "skills", "runs"]],
                  ["Record", ["memory", "activity", "help"]],
                ] as const).map(([label, ids]) => (
                  <MenuCluster key={label} label={label}>
                    {ids.map((id) => {
                      const item = MORE_NAV.find((entry) => entry.id === id);
                      if (!item) return null;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={`nav-item flex min-h-11 items-center gap-2 rounded-2xl px-3 text-sm font-medium ${view === item.id ? "nav-item-active" : "text-muted"}`}
                          style={menuChip}
                          onClick={() => { setView(item.id); setNavMoreOpen(false); setNavOpen(false); }}
                          data-testid={item.id === "voice" ? "nav-voice-clone" : undefined}
                        >
                          <span className="icon-tile" aria-hidden="true"><item.icon size={20} strokeWidth={1.75} /></span>
                          {item.label}
                        </button>
                      );
                    })}
                  </MenuCluster>
                ))}
              </MenuShelf>
              </AnchoredCard>
            ) : null}
            </>
          )}
          {!compactRail && <div className="mx-3 my-3 border-t border-line" />}
          {!compactRail && (
            <div className="mb-4" data-testid="sidebar-recent">
              <p className="px-3 pb-2 text-xs font-medium text-muted">Recent conversations</p>
              <ConversationSections
                chats={ws.chats}
                activeId={activeId}
                titleFor={shownChatTitle}
                projects={ws.projects.map((project) => ({ id: project.id, name: project.name }))}
                pinnedIds={ws.pins.filter((pin) => pin.kind === "chat").map((pin) => pin.ref)}
                scheduledChatIds={ws.schedules.flatMap((job) => job.chatId ? [job.chatId] : [])}
                onOpen={(id) => {
                  setActiveId(id);
                  setView(isIntelligenceThread(ws.chats.find((chat) => chat.id === id)?.customPersonality) ? "code" : "chat");
                  setNavOpen(false);
                }}
                onAction={runConversationAction}
                extras={(ids) => (ids.length === 1 && ids[0] === activeId ? [{ label: "Download text transcript", onPick: () => exportActive(true) }, { label: "Download transcript JSON (may contain attachment references)", onPick: () => exportActive() }] : [])}
              />
            </div>
          )}
          {ws.pins.length > 0 && !compactRail && (
            <div className="mb-3">
              <p className="px-3 pb-1 text-xs font-medium text-muted">Pinned</p>
              {ws.pins.map((pin) => {
                const label =
                  pin.kind === "agent"
                    ? ws.agents.find((agent) => agent.id === pin.ref && !agent.archived)?.name
                    : pin.kind === "chat"
                      ? ws.chats.find((chat) => chat.id === pin.ref)?.title
                      : pin.kind === "project"
                        ? ws.projects.find((project) => project.id === pin.ref)?.name
                        : ws.files.find((file) => file.id === pin.ref)?.name;
                if (!label) return null;
                return (
                  <button
                    key={pin.id}
                    type="button"
                    className="flex min-h-11 w-full items-center gap-2 rounded-2xl px-3 text-left text-sm text-muted"
                    onClick={() => {
                      if (pin.kind === "chat") {
                        setActiveId(pin.ref);
                        setView(isIntelligenceThread(ws.chats.find((chat) => chat.id === pin.ref)?.customPersonality) ? "code" : "chat");
                      } else if (pin.kind === "agent" || pin.kind === "project") {
                        setCardFocus({ id: `${pin.kind === "agent" ? "bot" : "project"}-${pin.ref}` });
                        setView(pin.kind === "agent" ? "agents" : "projects");
                      }
                      else { setOpenFileId(pin.ref); setLibraryProjectId(null); setLibraryBand("preview"); setView("files"); }
                      setNavOpen(false);
                    }}
                  >
                    <SidebarPinned className="size-4 shrink-0" />
                    <span className="truncate">{label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </nav>
        <WorkspaceShortcuts
          inline
          collapsed={compactRail}
          onToggle={() => setRailCollapsed(value => !value)}
          items={[
            { id: "command", label: "Home", icon: WorkspaceShortcuts.icons["command"], current: view === "command", open: () => { setView("command"); setNavOpen(false); } },
            { id: "speak", label: "Speak", icon: WorkspaceShortcuts.icons["speak"], current: speakStageOpen, open: () => { openSpeakStage(); setNavOpen(false); } },
            { id: "dashboard", label: "Dashboard", icon: WorkspaceShortcuts.icons["dashboard"], current: view === "dashboard", open: () => { setView("dashboard"); setNavOpen(false); } },
            { id: "controls", label: "Control Center", icon: WorkspaceShortcuts.icons["controls"], current: view === "controls", open: () => { openControlCenter(); setNavOpen(false); } },
            { id: "social", label: "Adrian Social", icon: WorkspaceShortcuts.icons["social"], current: view === "social", open: openSocial },
            ...[...NAV, ...MORE_NAV].map(item => ({ ...item, current: view === item.id, open: () => { setView(item.id); setNavOpen(false); closeMenus(); } })),
          ]}
        />
        <div className={`gpt-rail-foot shrink-0 bg-bg p-3 ${compactRail ? "flex flex-col items-center gap-2" : "flex items-center justify-between gap-3"}`}>
          <button
            type="button"
            className="gpt-chat-pill mind-press inline-flex min-h-11 items-center gap-2 rounded-full bg-gradient-to-r from-[#6366f1] to-[#7c3aed] px-4 text-sm font-semibold text-white"
            aria-label="Chat"
            onClick={() => {
              setView("command");
              setNavOpen(false);
            }}
          >
            <SidebarChat className="size-4" />
            {!compactRail && "Chat"}
          </button>
          <button
            type="button"
            className="grid size-11 shrink-0 place-items-center rounded-full bg-white/8"
            aria-label="Open Settings"
            title="Settings"
            onClick={() => {
              setView("settings");
              setSettingsPane(null);
              setNavOpen(false);
              closeMenus();
            }}
          >
            <SidebarSettings className="size-4" />
          </button>
        </div>
      </aside>

      <div role="region" aria-label="Workspace layout controls" className="contents"><WorkspaceDivider collapsed={railCollapsed} /></div>
      <main ref={pinMainColumn} className="main-stage page-enter flex min-h-0 min-w-0 flex-1 flex-col" inert={navOpen}>
        <h1 className="sr-only">Adrian’s Mind OS</h1>
        <header className="topbar flex flex-nowrap items-center gap-2 px-3 py-3 md:gap-3 md:px-5" ref={(node) => { if (view !== "chat" && view !== "command") node?.style.setProperty("overflow", "visible", "important"); else node?.style.removeProperty("overflow"); }}>
         <button type="button" className="grid size-11 shrink-0 place-items-center rounded-panel border border-line md:hidden" aria-label="Open menu" onClick={openNav}>
           <Menu className="size-4" />
         </button>
          <div className="surface-breadcrumb hidden min-w-0 shrink-0 items-center gap-2 text-sm text-muted sm:flex" aria-label="Current location">
            <span className="truncate">Adrian's Mind OS</span>
            <span aria-hidden="true" className="text-muted/60">/</span>
            <span className="max-w-48 truncate font-medium text-fg">{speakStageOpen && !speakMinimized ? "Speak / Controls" : (TITLES[view] ?? "Chat")}</span>
          </div>
          <HeaderContextControls temporary={temporary} onToggleTemporary={() => setTemporary((on) => !on)} projectCount={ws.projects.filter((project) => !project.archived).length} memoryCount={ws.memories.length} activeModelLabel={controlsModelLabel} onOpenProjects={() => { setView("projects"); setNavOpen(false); closeMenus(); }} onOpenMemory={() => { setView("memory"); setNavOpen(false); closeMenus(); }} onOpenControls={() => { closeMenus("controls"); setControlsOpen(true); }} spacesActive={spacesModalOpen || view === "projects"} onToggleSpaces={() => { setSpacesModalOpen(true); setNavOpen(false); closeMenus(); }} onNewContext={() => { setProjectOpen(true); setNavOpen(false); closeMenus(); }} onManageContexts={() => { setSettingsPane("personalization"); setView("settings"); setNavOpen(false); closeMenus(); }} includeOpenFiles={includeOpenFilesInContext} onToggleIncludeOpenFiles={() => setIncludeOpenFilesInContext((on) => !on)} />
          <div className="command-search relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPaletteLimit(50);
                setPaletteIndex(0);
                closeMenus("palette");
                setPaletteOpen(true);
              }}
              onFocus={() => {
                closeMenus("palette");
                setPaletteOpen(true);
              }}
              onKeyDown={onPaletteKeyDown}
              placeholder="Search or jump…"
              className="input-glow h-11 w-full rounded-panel border border-line bg-surface/80 pr-14 pl-10 text-sm backdrop-blur"
              role="combobox"
              aria-label="Search"
              aria-keyshortcuts="Control+K Meta+K"
              aria-expanded={paletteOpen}
              aria-controls="command-palette"
              aria-autocomplete="list"
              aria-haspopup="listbox"
              aria-activedescendant={paletteOpen && hits.length > 0 ? `palette-hit-${hits[Math.min(Math.max(paletteIndex, 0), hits.length - 1)]!.key}` : undefined}
            />
            <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 shrink-0 whitespace-nowrap text-xs text-muted">{typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</span>
            {paletteOpen && (
              <>
              <button type="button" className="fixed inset-0 z-[145] cursor-default bg-black/55 backdrop-blur-[2px]" aria-label="Close Spotlight search" onClick={() => { setPaletteOpen(false); searchRef.current?.focus(); }} /><div id="command-palette" ref={finishMenu} className="command-palette floating-menu fixed left-1/2 top-[10dvh] z-[160] w-[min(580px,calc(100vw-2rem))] -translate-x-1/2" role="listbox" aria-label="Spotlight search results">
                <div className="flex items-center gap-2 border-b border-line/60 px-3 py-2">
                  <Search className="size-4 shrink-0 text-muted" aria-hidden="true" />
                  <input
                    type="search"
                    value={query}
                    autoFocus
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setPaletteLimit(50);
                      setPaletteIndex(0);
                    }}
                    onKeyDown={onPaletteKeyDown}
                    placeholder="Search commands, chats, or jump…"
                    aria-label="Search commands and workspace"
                    className="min-h-11 min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-muted"
                  />
                  <button
                    type="button"
                    className="grid size-11 shrink-0 place-items-center rounded-full text-muted hover:bg-white/8 hover:text-fg"
                    aria-label="Close command palette"
                    onClick={() => { setPaletteOpen(false); searchRef.current?.focus(); }}
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <label className="flex items-center gap-2 text-xs text-muted">Filter<select aria-label="Filter resources" className="mind-palette-filter-select min-h-11 max-w-full bg-bg text-fg" value={paletteFilter} onChange={(event) => { setPaletteFilter(event.target.value as typeof paletteFilter); setPaletteIndex(0); setPaletteLimit(50); }}><option value="all">All resources</option>{[["dashboard", "Dashboard worlds"], ["chat", "Chats"], ["projects", "Projects"], ["files", "Files"], ["memory", "Notes"], ["agents", "Agents"], ["runs", "Runs"], ["research", "Research"], ["scheduled", "Schedules"], ["connected", "Connections"], ["skills", "Skills"], ["activity", "Activity"]].map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">{hits.length} results</p>
                </div>
                <div className="mind-palette-results px-2 pb-2">
                {palettePinKind(hits[paletteIndex]) && <button type="button" className="min-h-11 px-3 text-xs" aria-keyshortcuts="Alt+P" aria-pressed={selectedHitPinned} onClick={() => pinPaletteHit(hits[paletteIndex])}>{selectedHitPinned ? "Unpin" : "Pin"} selected result · Alt P</button>}
                {hits.length === 0 && <p className="px-3 py-3 text-sm text-muted">No matches.</p>}
                {hits.slice(0, paletteLimit).map((hit, index) => {
                  const kind = palettePinKind(hit);
                  const active = hits.length > 0 && index === Math.min(Math.max(paletteIndex, 0), hits.length - 1);
                  return (
                    <div key={hit.key} className="flex items-center gap-1">
                      <button
                        type="button"
                        id={`palette-hit-${hit.key}`}
                        role="option"
                        aria-selected={active}
                        className={`palette-option flex min-h-11 min-w-0 flex-1 items-center justify-between gap-3 rounded-panel px-2 text-left text-sm${active ? " palette-option-active" : ""}`}
                        onMouseEnter={() => setPaletteIndex(index)}
                        onPointerDown={(event) => {
                          if (!kind || !hit.ref) return;
                          const button = event.currentTarget;
                          button.dataset.held = "0";
                          const timer = window.setTimeout(() => {
                            button.dataset.held = "1";
                            pinPaletteHit(hit);
                          }, 550);
                          event.currentTarget.dataset.hold = String(timer);
                        }}
                        onPointerUp={(event) => window.clearTimeout(Number(event.currentTarget.dataset.hold))}
                        onPointerLeave={(event) => window.clearTimeout(Number(event.currentTarget.dataset.hold))}
                        onPointerCancel={(event) => window.clearTimeout(Number(event.currentTarget.dataset.hold))}
                        onClick={(event) => {
                          if (event.currentTarget.dataset.held === "1") {
                            event.currentTarget.dataset.held = "0";
                            return;
                          }
                          openPaletteHit(hit);
                        }}
                      >
                        <span className="min-w-0 truncate text-fg">{hit.label}{hit.excerpt && <small className="block truncate text-muted">{hit.excerpt}</small>}</span>
                        <span className="text-xs text-muted">{hit.meta}</span>
                      </button>
                      {kind && hit.ref ? <button type="button" className="min-h-11 shrink-0 rounded-panel border border-line px-2 text-xs" aria-label={`${ws.pins.some((pin) => pin.kind === kind && pin.ref === hit.ref) ? "Unpin" : "Pin"} ${hit.label}`} onClick={() => pinPaletteHit(hit)}>{ws.pins.some((pin) => pin.kind === kind && pin.ref === hit.ref) ? "Unpin" : "Pin"}</button> : null}
                    </div>
                  );
                })}
                {hits.length > paletteLimit ? <button type="button" className="min-h-11 w-full text-sm text-accent" onClick={() => setPaletteLimit((count) => count + 50)}>Show 50 more results</button> : null}
                </div>
                <div className="mind-palette-footer">
                  <span>↑↓ Navigate · Enter Open</span>
                  <button type="button" className="inline-flex min-h-9 items-center gap-1 rounded-md border border-line/60 px-2 text-xs text-fg hover:bg-white/8" onClick={() => { setPaletteOpen(false); searchRef.current?.focus(); }}>
                    <kbd className="font-mono text-[10px]">Esc</kbd>
                    <span>Close</span>
                  </button>
                </div>
              </div>
              </>
            )}
          </div>
          <div className="surface-switch relative shrink-0" data-testid="header-controls">
            <button
              type="button"
              className="surface-switch__button shrink-0 whitespace-nowrap"
              ref={controlsTrigger}
              aria-expanded={controlsOpen}
              aria-haspopup="dialog"
              aria-controls={controlsOpen ? "controls-menu" : undefined}
              aria-label="Open controls"
              onClick={() => {
                const next = !controlsOpen;
                closeMenus("controls");
                setControlsOpen(next);
              }}
            >
              <span>Controls</span>
              <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
            {view === "chat" ? (
              <button
                type="button"
                className="surface-switch__button shrink-0 whitespace-nowrap"
                data-testid="open-chat-settings"
                ref={chatSettingsTrigger}
                aria-label="Chat settings"
                aria-controls="thread-chat-settings"
                aria-expanded={chatSettingsOpen}
                onClick={() => setChatSettingsOpen((open) => !open)}
              >
                <span>Chat settings</span>
                <ChevronDown className="chat-settings-chevron" size={16} strokeWidth={1.75} aria-hidden="true" />
                <Settings className="chat-settings-icon" size={17} strokeWidth={1.75} aria-hidden="true" />
              </button>
            ) : null}
            {controlsOpen ? (
              <AnchoredCard anchor={null} trigger={controlsTrigger} positionAnchor={controlsPopoverAnchor} label="Controls" onClose={() => setControlsOpen(false)} testId="controls-menu" width={640} align="start" maxHeight={440} scrollable={true}>
                <div className="controls-shelf" data-testid="controls-shelf">
                <MenuCluster label="Active model" wide>
                  <button
                    type="button"
                    className="flex min-h-11 items-center justify-between rounded-2xl px-3 text-left text-sm"
                    style={menuChip}
                    data-testid="active-model-picker"
                    aria-expanded={modelRowsOpen}
                    onClick={() => setModelRowsOpen((value) => !value)}
                  >
                    <span className="min-w-0 break-words">{controlsModelLabel}</span>
                    <span aria-hidden="true">{modelRowsOpen ? "‹" : "›"}</span>
                  </button>
                  {modelRowsOpen ? <>
                    <ProviderPicker name="control-model" choices={providerOptions} choice={effectiveProvider} onChoose={selectProviderInChat} logicRoutes={logicRoutes} />
                    {effectiveProvider === "grok" ? <ModelTierChip
                      presentation="rows"
                      tier={modelTier}
                      onChoose={chooseModelTier}
                      grokModel={grokModel}
                      catalog={catalogForProvider(environmentCatalogs, "grok")}
                      tierCatalog={tierCatalog}
                      onChooseGrokModel={(model) => {
                        selectProviderInChat("grok");
                        setGrokModel(model);
                      }}
                      lastResolved={lastResolvedTier}
                      lastModel={lastModelUsed}
                      logicRoute={logicRoute}
                      logicRoutes={logicRoutes}
                      onChooseLogic={selectProviderInChat}
                    /> : null}
                  </> : null}
                <div className="grid w-full grid-cols-2 gap-1">
  <button type="button" role="menuitem" className="min-h-10 rounded-panel border border-line px-2 text-left text-xs" onClick={() => { setSettingsPane("connections"); setView("settings"); setControlsOpen(false); setNavOpen(false); }}>Open Intelligence &amp; Model Control Center</button>
  <button type="button" role="menuitem" className="min-h-10 rounded-panel border border-line px-2 text-left text-xs" style={menuChip} onClick={() => { chooseComposerEffort(composerEffort === "orchestrator" ? "auto" : "orchestrator"); setControlsOpen(false); }}><span>Orchestrator mode</span><span className="text-xs text-muted">{composerEffort === "orchestrator" ? "On" : "Off"}</span></button>
</div></MenuCluster>
                
                {account && !account.isDevFallback && draftOwner ? (
                  <MenuCluster label="Persistence Mode">
                    <WorkspacePersistenceControls
                      ownerId={draftOwner}
                      onOpenSafety={() => {
                        setControlsOpen(false);
                        setView("dashboard");
                        requestAnimationFrame(() => {
                          const panel = document.querySelector('[data-testid="nexus-emergency-control"]');
                          panel?.scrollIntoView({ block: "center" });
                          panel?.querySelector("button")?.focus({ preventScroll: true });
                        });
                      }}
                    />
                  </MenuCluster>
                ) : null}
                {account && !account.isDevFallback && draftOwner ? (
                  <MenuCluster label="Budget controls">
                    <WorkspaceFinancialControls ownerId={draftOwner} />
                  </MenuCluster>
                ) : null}
                
                <MenuCluster label="Control center">
  <div className="grid w-full grid-cols-2 gap-1">
    <button type="button" className="min-h-10 rounded-panel border border-line px-2 text-left text-xs" onClick={openControlCenter}>Open Control Center</button>
    <button type="button" className="min-h-10 rounded-panel border border-line px-2 text-left text-xs" onClick={() => {
      const search = writeShareSearch(window.location.search, shareWriteForView(view, { chat: activeId, project: shareProjectId, file: openFileId, bot: shareBotId }), Object.keys(TITLES));
      const url = `${window.location.origin}${window.location.pathname}${search}${window.location.hash}`;
      void navigator.clipboard?.writeText(url).then(() => setNotice("Link copied. It opens this item on a device that already has it."), () => setNotice("Clipboard copy was blocked. The address bar has the link."));
      setControlsOpen(false);
    }}>Copy page link</button>
  </div>
  <div className="grid w-full grid-cols-2 gap-1">
    {([
      ["dashboard", "Dashboard · Fleet graph"], ["runs", "Runs and approvals"],
      ["scheduled", "Schedules"], ["connected", "Plugins and connections"],
    ] as const).map(([destination, label]) => <button type="button" key={destination} className="flex min-h-10 items-center gap-2 rounded-panel px-2 text-left text-xs hover:bg-surface-2" onClick={() => {
        if (destination === "dashboard") {
          const url = new URL(window.location.href);
          const mapMode = url.searchParams.get("nexusMap") === "2d" ? "2d" : "3d";
          url.searchParams.set("section", "dashboard");
          url.searchParams.set("nexusWorld", "nexus");
          url.searchParams.set("nexusState", "all");
          url.searchParams.set("nexusList", "worlds");
          url.searchParams.set("nexusMap", mapMode);
          url.searchParams.set("nexusMode", mapMode === "2d" ? "2d" : "panels");
          window.history.pushState({}, "", url);
          setView("dashboard");
          window.dispatchEvent(new PopStateEvent("popstate"));
        } else setView(destination);
        closeMenus();
      }}>
      <img alt="" className="size-5 shrink-0 rounded" src={navMark(destination)} />{label}
    </button>)}
  </div>
</MenuCluster>
                
                
                
                </div>
              </AnchoredCard>
            ) : null}
          </div>

          <button
            type="button"
            className={`inline-flex h-11 min-h-11 shrink-0 items-center gap-1 rounded-full border border-line bg-white/5 px-3 text-sm${speakStageOpen && !speakMinimized ? " speak-header-btn--active" : ""}`}
            aria-label="Speak"
            aria-pressed={speakStageOpen && !speakMinimized}
            title="Speak is the call. It does not type into the field."
            onClick={openSpeakStage}
          >
            <Volume2 className="size-4" /> <span className="header-speak-label">Speak</span>
          </button>
          <button
            type="button"
            className="relative grid size-11 min-h-11 min-w-11 shrink-0 place-items-center rounded-full border border-line bg-white/5"
            aria-label={`Alerts${unreadNoticeCount ? `, ${unreadNoticeCount} unread` : ""}`}
            aria-expanded={bellOpen}
            aria-controls="alerts-panel"
            data-testid="alerts-toggle"
            onClick={(event) => {
              const next = !bellOpen;
              closeMenus("bell");
              setAlertAnchor(event.currentTarget.getBoundingClientRect());
              setBellOpen(next);
            }}
          >
            <Bell className="size-4" aria-hidden="true" />
            {unreadNoticeCount ? <span className="pointer-events-none absolute right-1 top-0.5 text-[10px] font-semibold" aria-hidden="true">{unreadNoticeCount > 99 ? "99+" : unreadNoticeCount}</span> : null}
          </button>
          <button
            type="button"
            className="flex h-11 min-h-11 items-center gap-2 rounded-full border border-line px-2"
            aria-expanded={accountOpen}
            aria-label={`Account menu for ${accountLabel}`}
            aria-controls="account-panel"
            aria-haspopup="dialog"
            onClick={(event) => {
              const next = !accountOpen;
              closeMenus("account");
              setAccountAnchor(event.currentTarget.getBoundingClientRect());
              setAccountOpen(next);
            }}
          >
            {accountPhotoUrl ? <img src={accountPhotoUrl} alt="" width={32} height={32} className="size-8 rounded-full object-cover" /> : <span aria-hidden="true" data-account-initial={accountLabel.slice(0, 1).toUpperCase()} className="grid size-8 place-items-center rounded-full bg-surface-2 font-semibold"></span>}
            <span className="hidden max-w-32 truncate text-sm md:inline">{accountLabel}</span>
          </button>
        </header>
        {(inConversation || view === "build") && <nav className="workspace-mode-strip" aria-label="Conversation or work">
          <div><button type="button" aria-pressed={inConversation} onClick={() => { if (!inConversation) setView(active && !active.archived ? isIntelligenceThread(active.customPersonality) ? "code" : "chat" : "command"); }}>Chat</button>
          <button type="button" aria-pressed={view === "build"} onClick={() => { if (view !== "build") setView("build"); }}>Work</button></div>
        </nav>}
        {view === "connected" && pluginOrigin && <button type="button" className="mx-3 min-h-11 self-start rounded-panel border border-line px-3 text-sm" onClick={() => setView(pluginOrigin)}>Return to {pluginOrigin === "build" ? "Work" : "Chat"}</button>}
        {bellOpen && (
          <AnchoredCard anchor={alertAnchor} label="Alerts" onClose={() => setBellOpen(false)} testId="alerts-panel" width={420} align="end">
            <MenuGroup label="Status" first>
              {ws.halted ? <p className="px-3 py-2 text-sm text-danger">Emergency stop is on. Sending and approvals are blocked.</p> : null}
              {searchIssue && <button type="button" className="min-h-11 px-3 text-left text-sm text-danger" onClick={() => {
                setView("connected"); setCardFocus({ id: "owner-notion-search" }); closeMenus();
              }}>Notion search needs attention · {searchIssue.result} · Open Notion search</button>}
              {alertFailure && alertFailure.auditId !== searchIssue?.id && <button type="button" className="min-h-11 px-3 text-left text-sm text-danger" onClick={() => { setActivityQuery(""); setFocusAuditId(alertFailure.auditId); setView("activity"); closeMenus(); }}>{alertFailure.message} · View activity</button>}
              {ws.schedules.some((job) => job.lastError) && <button type="button" className="min-h-11 px-3 text-left text-sm text-danger" onClick={() => { setView("scheduled"); closeMenus(); }}>Schedules need attention · Review individual jobs below</button>}
              {!ws.halted && !searchIssue && !alertFailure && !ws.schedules.some((job) => job.lastError) && <p className="px-3 py-2 text-sm text-muted">No current warnings.</p>}
            </MenuGroup>
            <NotificationInbox notices={notifications} read={readNotices} dismissed={dismissedNotices} syncError={notificationSyncError}
              onDismiss={(id) => markNotices("dismissed", [id])} onRead={markNoticesRead} onOpen={(entry) => {
              if (entry.view === "runs") setFocusRunId(entry.target);
              if (entry.view === "activity") { setFocusAuditId(entry.target); setActivityQuery(""); }
              if (entry.view === "scheduled") setCardFocus({ id: `schedule-${entry.target}` });
              if (entry.view === "chat") { setActiveId(entry.target); setCardFocus(entry.messageId ? { id: `message-${entry.messageId}` } : null); }
              if (entry.view === "research") { const report = researchHistory.find((item) => item.id === entry.target); if (report) { setActiveResearchId(report.id); setResearchText(report.question); setResearchReportQuestion(report.question); setResearchNote(report.summary); setResearchCitations(report.citations); setResearchSteps(report.steps); setResearchBand("search"); } }
              setView(entry.view); closeMenus();
            }} />
            <button type="button" className="m-3 min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => {
              setView("settings"); setSettingsPane("notifications"); setBellOpen(false);
            }}>Notification settings</button>
          </AnchoredCard>
        )}
        {accountOpen && (
          <AnchoredCard anchor={accountAnchor} label="Account" onClose={() => setAccountOpen(false)} testId="account-panel" width={440} align="end">
            <MenuShelf width="100%" testId="account-shelf">
            <MenuCluster label="Account" wide>
              {account ? <>
                <UserButton />
                {account.primaryEmail && !account.isDevFallback && <p className="break-all px-3 text-xs text-muted">{account.primaryEmail}</p>}
              </> : <>
                <div className="mind-guest-profile-head">
                  <span className="mind-guest-monogram" aria-hidden="true">G<span className="mind-guest-status-dot" /></span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold">Guest</p>
                    <p className="text-xs text-muted">Guest session · Local browser storage only</p>
                  </div>
                </div>
                <Link to="/login" search={{ next: loginReturnPath() }} className="mind-guest-cta-violet">Sign in / Sign up</Link>
              </>}
              {account && <button type="button" className="min-h-11 px-3 text-left text-sm" onClick={() => { setSettingsPane("profile"); setView("settings"); closeMenus(); }}>Profile</button>}
              <button type="button" className="min-h-11 px-3 text-left text-sm" onClick={() => { setSettingsPane("general"); setView("settings"); closeMenus(); }}>Appearance</button>
              <button type="button" className="min-h-11 px-3 text-left text-sm" onClick={() => { setSettingsPane("data"); setView("settings"); closeMenus(); }}>Persistent mode</button>
              <button type="button" className="min-h-11 px-3 text-left text-sm" onClick={() => { setSettingsPane("keys"); setView("settings"); closeMenus(); }}>Safe keys</button>
              <button type="button" className="min-h-11 px-3 text-left text-sm" onClick={() => { setSettingsPane("keyboard"); setView("settings"); closeMenus(); }}>Keyboard shortcuts</button>
              <button type="button" className="min-h-11 px-3 text-left text-sm" onClick={() => { setSettingsPane("personalization"); setView("settings"); closeMenus(); }}>Personalization</button>
              <button type="button" className="min-h-11 px-3 text-left text-sm" onClick={() => { setView("help"); closeMenus(); }}>Help &amp; docs</button>
            </MenuCluster>
            <MenuCluster label="Safety">
              <button type="button" className="flex min-h-11 items-center rounded-2xl px-3 text-left text-sm" style={menuChip} onClick={() => { setView("settings"); closeMenus(); }}>
                Settings
              </button>
              <button type="button" className="flex min-h-11 items-center rounded-2xl px-3 text-left text-sm" style={menuChip} onClick={() => void toggleStop()}>
                {ws.halted ? "Clear stop" : "Emergency stop"}
              </button>
            </MenuCluster>
            </MenuShelf>
          </AnchoredCard>
        )}
        {ws.halted && (
          <div className="banner-error mx-3 mt-2 flex flex-wrap items-center justify-between gap-2 px-4 py-2 md:mx-5">
            <p className="text-sm text-danger">Emergency stop is on. Sending and approvals are blocked.</p>
            <button type="button" className="inline-flex min-h-11 items-center justify-center rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink" onClick={() => void toggleStop()}>
              Clear stop
            </button>
          </div>
        )}
        {failure && (!failure.chatId || (view === "chat" && active?.id === failure.chatId)) && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b border-danger/40 bg-danger/10 px-4 py-2"
            role="alert"
            data-testid="failure-banner"
            data-failure-kind={failure.kind ?? "unknown"}
          >
            <div className="min-w-0"><p className="error-focus text-danger">{failure.message}</p>
              {failure.operationId && <p className="break-all text-xs text-muted">Original operation: {failure.operationId}</p>}
              {bannerRecoveries.length > 1 && <label className="text-xs">Pending recoveries <select className="ml-2 min-h-11 max-w-full bg-bg" value={failure.auditId} onChange={(event) => setSelectedFailureId(event.target.value)}>{bannerRecoveries.map((row) => <option key={row.auditId} value={row.auditId}>{row.target} · {row.message.slice(0, 90)}</option>)}</select></label>}
            </div>
            <div className="flex flex-wrap gap-2">
              {!failure.retry && failure.chatId && <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => { setActiveId(failure.chatId!); setView("chat"); }}>Open original conversation</button>}
              {failure.action === "setup" ? (
                <button
                  type="button"
                  data-testid="failure-setup"
                  className="inline-flex min-h-11 items-center justify-center rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink"
                  onClick={() => {
                    clearFailure();
                    setView("connected");
                    setNavOpen(false);
                  }}
                >Setup</button>
              ) : failure.retry ? <button
                type="button"
                data-testid="failure-retry"
                className="inline-flex min-h-11 items-center justify-center rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink"
                onClick={() => {
                  const retry = failure.retry;
                  clearFailure();
                  retry?.();
                }}
              >
                Retry
              </button> : null}
              <button
                type="button"
                data-testid="failure-view-log"
                className="chat-button chat-button--ghost"
                onClick={() => {
                  setView("activity");
                  setFocusAuditId(failure.auditId);
                  setActivityQuery("");
                  setNavOpen(false);
                }}
              >
                View log
              </button>
              <button
                type="button"
                data-testid="failure-dismiss"
                className="chat-button chat-button--ghost"
                onClick={() => clearFailure()}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        {saveError ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-4 py-2" role="status" data-testid="save-retry">
            <p className="text-sm text-muted">{saveError}</p>
            <button
              type="button"
              className="inline-flex min-h-11 items-center justify-center rounded-panel border border-line px-4 text-sm"
              onClick={() => {
                void retrySave();
              }}
            >
              Retry save
            </button>
          </div>
        ) : null}
        <p className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="generation-status">{generationStatus}</p>
        {mediaProgress && (mediaProgress.completed < mediaProgress.total || mediaProgress.missing > 0) ? <p role="status" className="mx-3 mb-2 text-xs text-muted">Historical image copies: {mediaProgress.completed} of {mediaProgress.total} checked{mediaProgress.missing ? ` · ${mediaProgress.missing} unavailable in this browser; reattach an image before asking to inspect it` : ". Workspace text is ready."}.</p> : null}
        {notice && (notice.startsWith("This link points at") || notice.startsWith("That bot is archived") || notice.startsWith("Link copied") || notice.startsWith("Clipboard copy")) ? (
          <p role="status" data-testid="share-notice" className="mx-3 mb-2 rounded-panel border border-line px-3 py-2 text-sm text-muted">{notice}</p>
        ) : null}
        <div ref={(node) => { pageScrollRef.current = node; pinPageScroller(node, view !== "dashboard"); }} onScroll={rememberPageScroll} className={`min-h-0 flex-1 ${view === "chat" || view === "dashboard" || view === "intelligence" ? "overflow-hidden" : "overflow-auto pb-24"}`}>
          {view === "trading" && <Suspense fallback={<div role="status" className="p-5"><span className="sr-only">Loading Trading…</span><div className="skeleton h-6 w-40" aria-hidden="true" /><div className="skeleton mt-4 h-32 w-full" aria-hidden="true" /></div>}><TradingWorkspace /></Suspense>}
          {view === "social" && <Suspense fallback={<div role="status" className="p-5"><span className="sr-only">Loading Adrian Social…</span><div className="skeleton h-6 w-40" aria-hidden="true" /><div className="skeleton mt-4 h-32 w-full" aria-hidden="true" /></div>}>
            <SocialWorkspace key={account?.id ?? "signed-out"} ownerId={account?.id ?? null}
              onReturn={() => setView(workspaceReturn?.surface === "social" ? workspaceReturn.origin : "command")}
              returnHref={workspaceReturn?.surface === "social" ? undefined : socialLegacyReturn(locationSearch)}
            />
          </Suspense>}
          {view === "intelligence" && (
            <EveWorkbench key={account?.id ?? "signed-out"}
              workspace={ws} ownerId={account?.id ?? null}
              personalityId={active?.personalityId ?? "assistant"}
              customPersonality={active?.customPersonality ?? ""}
              chatTitle={active?.title ?? ""}
              onCommand={(command) => {
                const result = applyWorkbenchCommand(wsRef.current, command);
                wsRef.current = result.workspace;
                setWs(result.workspace);
                if (result.ok) {
                  setNotice(result.message);
                  setError(null);
                } else {
                  setError(result.message);
                }
                return { ok: result.ok, message: result.message };
              }}
              onToggleStop={() => { void toggleStop(); }}
              onPreviewVoice={(line) => { void speak(line); }}
              onTalk={openSpeakStage}
              onAsk={async (text, showAnswer) => {
                const owner = turnOwner.current;
                const turn = await speakChatTurn(text, { stay: true });
                if (turnOwner.current !== owner) return { ok: false as const, error: "The account changed before the answer could be played." };
                if (!turn.ok) return turn;
                showAnswer(turn.text);
                const spoken = await speak(turn.text, "replyReceipt" in turn ? turn.replyReceipt?.messageId : undefined).catch(() => undefined);
                return {
                  ...turn,
                  playbackError: spoken?.ok ? undefined : spoken?.error || "Audio playback did not finish.",
                };
              }}
              onOpenChat={() => { setView("command"); setNavOpen(false); }}
              onOpenCode={(text) => {
                const threads = wsRef.current.chats.filter((chat) => isIntelligenceThread(chat.customPersonality));
                const needle = text.trim().toLowerCase();
                const match = needle ? threads.find((chat) => chat.title.toLowerCase().includes(needle) || chat.messages.some((message) => message.content.toLowerCase().includes(needle))) : threads[0];
                if (match) {
                  setActiveId(match.id);
                  setView("code");
                  setNotice(`Resumed ${match.title}.`);
                  return;
                }
                handToHumanCode(text || "Continue the coding discussion", "From EVE");
              }}
              onOpenDashboard={() => { setView("dashboard"); setNavOpen(false); }}
              onOpenAgents={() => { setView("agents"); setNavOpen(false); }}
              onOpenRuns={() => { setView("runs"); setNavOpen(false); }}
              onOpenConnections={() => { setView("connected"); setNavOpen(false); }}
              recording={taskRecording}
              recordingSeconds={taskSeconds}
              onStopRecording={() => void stopTaskRecording()}
            />
          )}
          {view === "dashboard" && (
            <div className="h-full min-h-0">
              <Suspense fallback={<p className="p-6 text-sm text-muted">Opening the dashboard…</p>}>
                <DashboardApp localBridge={{ ownerId: account?.id ?? null, halted: ws.halted, detail: stopSync.owner === turnOwner.current ? stopSync.detail : "", pending: stopSync.owner === turnOwner.current && stopSync.state === "pending", stop: pressEmergencyStop, resume: clearEmergencyStop, refreshWorkspace: refreshAfterOwnerCommand }} />
              </Suspense>
            </div>
          )}
          {view === "command" && (
           <div id="command-home" className="gpt-home mx-auto flex min-h-full w-full max-w-none flex-col justify-start gap-4 p-4 md:p-6" style={{ justifyContent: "flex-start" }}>
              <div className="masthead flex w-full items-center gap-3">
                <div className="flex w-full flex-wrap items-end justify-between gap-3">
                  <div className="w-full min-w-0">
                    <ChatEmptyHero title="Adrian’s Mind OS" subtitle={`${greet}, Adrian`} hideBrain={Boolean(draft.trim() || staged || pendingImages.length > 0 || queuedRows.length > 0 || busy)} />
                    <ModuleSuggestions draft={draft} onPick={pickModule} />
                    {ws.chats.length > 0 ? (
                      <div className="mt-3 w-full" aria-label="Recent">
                        <p className="mb-2 text-xs uppercase tracking-wide text-muted">Recent</p>
                        <ConversationSections
                          chats={getRecentChats(ws.chats, 6)}
                          activeId={activeId}
                          titleFor={shownChatTitle}
                          projects={ws.projects.map((project) => ({ id: project.id, name: project.name }))}
                          pinnedIds={ws.pins.filter((pin) => pin.kind === "chat").map((pin) => pin.ref)}
                          scheduledChatIds={ws.schedules.flatMap((job) => job.chatId ? [job.chatId] : [])}
                         onOpen={(id) => { setActiveId(id); setView("chat"); }}
                         onAction={runConversationAction}
                         extras={(ids) => (ids.length === 1 && ids[0] === activeId ? [{ label: "Download text transcript", onPick: () => exportActive(true) }, { label: "Download transcript JSON (may contain attachment references)", onPick: () => exportActive() }] : [])}
                       />
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
              <section className="floating-composer command-card composer-dock rounded-panel p-3 md:p-4" data-composer="floating">
                {browserActivity}
                <details className="composer-advanced">
                  <summary>Controls</summary>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => setAutonomy("ask")} title="Review and approve before action" className={`min-h-10 rounded-full px-3 text-sm font-semibold ${autonomy === "ask" ? "bg-accent text-accent-ink" : "border border-line text-muted"}`}>
                    Ask first
                  </button>
                  <button type="button" onClick={() => setAutonomy("automatic")} title="Deletes and replacements still ask you" className={`min-h-10 rounded-full px-3 text-sm font-semibold ${autonomy === "automatic" ? "bg-accent text-accent-ink" : "border border-line text-muted"}`}>
                    Automatic
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={memoryChoice === "on"}
                    title="Opt in before this command can read notes."
                    onClick={() => {
                      if (memoryChoice === "on") {
                        setMemoryChoice("off");
                        return;
                      }
                      setArmMemory("composer");
                    }}
                    className="inline-flex min-h-10 items-center gap-2 rounded-full border border-line px-3 text-sm"
                  >
                    <span>Memory {memoryChoice === "on" ? "on" : "off"}</span>
                    <span className={`relative h-5 w-9 rounded-full ${memoryChoice === "on" ? "bg-accent" : "bg-line"}`}>
                      <span className={`absolute top-0.5 size-4 rounded-full bg-fg ${memoryChoice === "on" ? "right-0.5" : "left-0.5"}`} />
                    </span>
                  </button>
                </div>
                </details>
                <form
                  className="mt-2"
                  data-mind-chat-composer
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (homeAction === "image") {
                      void runImagine(draft.trim() || undefined, null);
                      return;
                    }
                    if (homeAction === "video") {
                      void runVideo(draft.trim() || undefined);
                      return;
                    }
                    void sendCommand();
                  }}
                >
                 <div className="composer-modes mb-2">
                   {homeAction !== "ask" ? (
                     <button type="button" className="chat-button chat-button--secondary" data-testid="mode-chip" onClick={() => { setHomeAction("ask"); setCommandMode("ask"); }}>
                       {homeAction === "image" ? "Image" : homeAction === "video" ? "Video" : homeAction === "write" ? "Write" : "Search"} ×
                     </button>
                   ) : null}
                    <button type="button" className={`min-h-11 rounded-full px-3 text-sm ${commandMode === "ask" ? "bg-accent text-accent-ink tile-active" : "border border-line/80 bg-white/5 text-muted"}`} onClick={() => setCommandMode("ask")}>{commandMode === "ask" ? "Ask Adrian" : commandMode === "research" ? "Research" : commandMode === "agent" ? "Agent" : "Build"}</button>
                  </div>
                  <textarea
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onPaste={(event) => {
                      const pasted = event.clipboardData?.getData("text/plain") ?? "";
                      if (pasted.length > LONG_TEXT_PASTE_THRESHOLD && captureAndStageLongTextPaste(pasted, staged, (file) => setStaged(file), setError, setNotice)) event.preventDefault();
                    }}
                    onKeyDown={(event) => {
                      if (isQueueChordKey(event.nativeEvent)) {
                        event.preventDefault();
                        if (draftOwner && !accountPending && !ws.halted && (draft.trim() || staged || pendingImages.length) && queuedRows.length < CUE_LIMIT) {
                          addChatQueue(false);
                        }
                        return;
                      }
                      if (submitOnKey(event.nativeEvent, interfaceSettings.prefs.sendKey)) {
                        event.preventDefault();
                        event.currentTarget.form?.requestSubmit();
                      }
                    }}
                    placeholder={homeAction === "image" ? "Describe the image" : homeAction === "video" ? "Describe the video" : homeAction === "write" ? "What should I write or edit?" : homeAction === "search" ? "Search the web" : "Ask Adrian anything (Type '/' for tasks, '@' to mention)"}
                    aria-label="Command"
                    data-testid="home-command"
                    rows={3}
                    className="input-glow w-full resize-none rounded-[1.1rem] border border-line/80 bg-bg/70 px-3 py-3 text-sm"
                  />
                  {error && !error.includes("Notion status") ? (
                    <p className="composer-error attachment-feedback" role="alert">
                      {error}{" "}
                      {error.includes("Sign in") ? <Link to="/login" search={{ next: loginReturnPath() }}>Sign in</Link> : null}
                    </p>
                  ) : null}
                  {notice ? (
                    <p className="composer-notice attachment-feedback mt-2 text-sm text-muted" role="status" data-testid="composer-notice">{presentVoiceCopy(notice)}</p>
                  ) : null}
                  {staged && <StagedTextActions name={staged.name} label="Attached:" onExport={(format) => void exportStagedLongText(staged, format, setError, setNotice)} onRemove={() => { setStaged(null); setNotice(null); }} />}
                  <div className="composer-toolbar mt-2 flex flex-wrap items-center gap-2">
                    <ComposerMore testId="home-composer-more-menu" onOpen={() => { setContextOpen(false); setToolsOpen(false); }}>
                        <MenuCluster label="Modes">
                          {([["ask", "Ask Adrian"], ["research", "Research"], ["agent", "Agent"], ["build", "Build"]] as const).map(([id, label]) => (
                            <button key={id} type="button" style={menuChip} className={`inline-flex items-center gap-2 rounded-panel border px-3 text-sm ${commandMode === id ? "border-accent bg-accent text-accent-ink" : "border-line text-muted"}`} onClick={() => { setCommandMode(id); document.querySelectorAll("details.composer-more[open]").forEach((node) => node.removeAttribute("open")); }}>{label}</button>
                          ))}
                        </MenuCluster>
                        <MenuCluster label="Files">
                          {composerExtras}
                          <button type="button" style={menuChip} onClick={browseComposerPlugins}>Plugins</button>
                          <button type="button" className="inline-flex items-center gap-2 rounded-panel border border-line px-3 text-sm" style={menuChip} onClick={() => fileRef.current?.click()}>
                            <Paperclip className="size-4" /> Attach
                          </button>
                          <button type="button" className="inline-flex items-center gap-2 rounded-panel border border-line px-3 text-sm" style={menuChip} onClick={() => imageInputRef.current?.click()}>
                            <Image className="size-4" /> Image
                          </button>
                          <button type="button" className="inline-flex items-center gap-2 rounded-panel border border-line px-3 text-sm" style={menuChip} onClick={() => setCameraOpen(true)}>
                            <Camera className="size-4" /> Camera
                          </button>
                          {driveConnected ? (
                            <button type="button" className="inline-flex items-center gap-2 rounded-panel border border-line px-3 text-sm" style={menuChip} onClick={() => openCloudPicker()}>
                              Drive
                            </button>
                          ) : null}
                        </MenuCluster>
                        <MenuCluster label="Create">
                          <button
                            type="button"
                            className="inline-flex items-center gap-2 rounded-panel border border-line px-3 text-sm"
                            style={menuChip}
                            disabled={busy || ws.halted}
                            onClick={() => {
                              const viaCmd = parseImagineCommand(draft);
                              const prompt = viaCmd !== null ? viaCmd : draft.trim();
                              void runImagine(prompt || undefined, null);
                            }}
                          >
                            Imagine
                          </button>
                          <AttachmentChips images={pendingImages} onRemove={(index) => setPendingImages((prev) => prev.filter((_, i) => i !== index))} onEditImagine={(image) => openImagineEditor(image.dataUrl)} />
                        </MenuCluster>
                        <MenuCluster label="Workspace">
                          <button
                            type="button"
                            className="inline-flex items-center gap-2 rounded-panel border border-line px-3 text-sm"
                            style={menuChip}
                            onClick={() => {
                              setToolsOpen(false);
                              setContextOpen((open) => !open);
                              document.querySelectorAll("details.composer-more[open]").forEach((node) => node.removeAttribute("open"));
                            }}
                          >
                            <Database className="size-4" /> Add Context
                          </button>
                          <button
                            type="button"
                            className="inline-flex items-center gap-2 rounded-panel border border-line px-3 text-sm"
                            style={menuChip}
                            onClick={() => {
                              setContextOpen(false);
                              setToolsOpen((open) => !open);
                              document.querySelectorAll("details.composer-more[open]").forEach((node) => node.removeAttribute("open"));
                            }}
                          >
                            <Wrench className="size-4" /> Tools
                          </button>
                          <button type="button" className="inline-flex items-center gap-2 rounded-panel border border-line px-3 text-sm" style={menuChip} onClick={() => { setContextOpen(false); setToolsOpen(false); setView("agents"); }}>
                            <Bot className="size-4" /> Agents
                          </button>
                          <button type="button" className="inline-flex items-center gap-2 rounded-panel border border-line px-3 text-sm" style={menuChip} onClick={() => { setContextOpen(false); setToolsOpen(false); setProjectOpen(true); }}>
                            <Folder className="size-4" /> Projects
                          </button>
                        </MenuCluster>
                        <MenuCluster label="Chat" wide>
                          <ComposerEffortControl mode={composerEffort} onChoose={chooseComposerEffort} consultModules={consultModules} consultModel={consultModel} onConsultModel={chooseConsultModel} consultHelpers={consultHelpers} onConsultHelper={toggleConsultHelper} />
                          {resolveSendPath(composerEffort).path === "orchestrator" && consultHelpers.some((id) => {
                            const cost = consultModules.find((item) => item.id === id)?.cost;
                            return cost !== "free" && cost !== "local";
                          }) && <label className="inline-flex min-h-11 items-center gap-2 text-sm">
                            <input type="checkbox" disabled={researchFreeOnly || !draft.trim()} checked={!researchFreeOnly && approvedHelperDraft === helperDraftKey}
                              onChange={(event) => setApprovedHelperDraft(event.target.checked ? helperDraftKey : null)} />
                            Allow selected helpers with paid or unknown pricing for this message
                          </label>}
                          <label className="inline-flex min-h-11 items-center gap-2 text-xs text-muted" style={{ flex: "1 1 12rem", maxWidth: "100%" }}>
                            Style
                            <select aria-label="Conversation style" value={defaultPersonalityId} onChange={(event) => setDefaultPersonalityId(event.target.value as PersonalityId)} className="min-h-11 rounded-panel border border-line bg-transparent px-2 text-sm text-fg">
                              {CONVERSATIONAL_PERSONALITIES.map((profile) => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
                            </select>
                          </label>
                          <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-3 text-sm" style={menuChip} data-testid="translator-open" onClick={() => { document.querySelectorAll("details.composer-more[open]").forEach((node) => node.removeAttribute("open")); window.dispatchEvent(new CustomEvent("adrian:open-translator")); }}>
                            Translate
                          </button>
                        </MenuCluster>
                    </ComposerMore>
                    <div className="legacy-composer-voice"><VoiceLevelMeter level={voiceLevel} listening={voiceListening} className="mr-1" /><BrowserDictationControl
                      state={dictation.phase}
                      level={dictationLevel}
                      elapsedSec={dictationElapsed}
                      disabled={dictationDisabled}
                      onMicClick={onDictationMic}
                      onStop={stopBrowserDictation}
                      onCancel={() => cancelBrowserDictation(true)}
                    />
                    <VoiceModeButton pressed={voiceOverlayOpen} onClick={() => void openVoiceOverlay()} />
                    <VoiceWaveform level={voiceLevel} active={voiceListening || speaking} className="ml-auto" />
                    <button type="button" title={voiceMicAriaLabel(voiceListening)} className={`grid size-11 place-items-center rounded-panel border border-line ${voiceListening ? "bg-accent text-accent-ink" : "text-muted"}`} onClick={() => void listen()} aria-label={voiceMicAriaLabel(voiceListening)} aria-keyshortcuts={VOICE_TOGGLE_SHORTCUT.ariaKeyshortcuts} aria-pressed={voiceListening}>
                      {voiceListening ? <Square className="size-4" aria-hidden="true" /> : <Mic className="size-4" aria-hidden="true" />}
                    </button></div>

                    <ComposerQueue scopeToken={draftScope} title="New chat queue" items={queuedRows} deviceTransfer={draftOwner && account && !account.isDevFallback && !draftPrivate ? { owner: draftOwner, scope: { kind: "home" }, receive: receiveDeviceCue } : undefined}
                      description="Keep drafts for future conversations. Move one to the composer when you want to review and send it."
                      canQueue={Boolean(draftOwner && !accountPending && !ws.halted && (draft.trim() || staged || pendingImages.length))}
                      canRestore={!draft.length && !staged && !pendingImages.length}
                      onQueue={() => addChatQueue(false)}
                      onRemove={expected => { let matched = false; const saved = setQueuedDrafts(previous => { const rows = readCue(previous); if (!queueRemovalMatches(expected, rows.find(row => row.id === expected.id))) return previous; matched = true; cueRef.current.delete(expected.id); return dropCued(rows, expected.id); }); return matched && saved; }}
                      onMove={(id, offset) => setQueuedDrafts(previous => moveCued(readCue(previous), id, offset))}
                      onEdit={(id, text) => setQueuedDrafts(previous => readCue(previous).map(row => row.id === id ? { ...row, text: text.trim() } : row))}
                      onRestore={restoreChatQueue} />
                    <ComposerHoldToQueueButton
                      type="submit"
                      canHoldQueue={Boolean(!busy && draftOwner && !accountPending && !ws.halted && (draft.trim() || staged || pendingImages.length) && queuedRows.length < CUE_LIMIT)}
                      onHoldQueue={() => addChatQueue(false)}
                      holdLabel="Queued"
                      disabled={busy || ws.halted || (!draft.trim() && pendingImages.length === 0 && !staged)}
                      title={!busy && draftOwner && !accountPending && !ws.halted && (draft.trim() || staged || pendingImages.length) && queuedRows.length < CUE_LIMIT ? "Send now, or hold to queue (Alt+Enter)" : undefined}
                      className="composer-send inline-flex min-h-11 items-center gap-2 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink disabled:opacity-50"
                    >
                      <Send size={20} strokeWidth={1.75} aria-hidden="true" /> {busy ? "Sending" : "Send"}
                    </ComposerHoldToQueueButton>
                    <button type="button" className="composer-mic-dictate inline-flex min-h-11 items-center gap-2 rounded-full border border-line px-3 text-sm" data-testid="composer-mic-dictate" aria-label="Dictate into message field" title="Mic types into the field. It does not open Speak." onClick={onDictationMic}>
                      <Mic className="size-4" aria-hidden="true" /> Mic
                    </button>
                    {dictation.phase !== "idle" ? (
                      <button type="button" className="inline-flex min-h-11 items-center rounded-full border border-line px-3 text-sm" data-testid="dictation-done" aria-label="Done" title="Insert the words at the cursor. Nothing is sent." onClick={onDictationMic}>
                        ✓
                      </button>
                    ) : null}
                    <button type="button" className="gpt-voice inline-flex min-h-11 items-center gap-2 rounded-full bg-[#2f6bff] px-3 text-sm text-white" aria-label="Speak" title="Speak is the call. It does not type into the field." onClick={openSpeakStage}>
                      <Volume2 className="size-4" /> Speak
                    </button>
                    <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-full border border-line px-3 text-sm" aria-label="Open desktop dictation companion" title="Open the desktop dictation companion" onClick={() => { void fetch("http://127.0.0.1:4198/summon", { method: "POST" }).then((response) => { if (!response.ok) setNotice("The dictation companion is not running. It starts with the installed desktop app, not this website."); }).catch(() => setNotice("The dictation companion is not running on this computer. It is part of the installed desktop app, not this website.")); }}>
                      Dictation
                    </button>
                  </div>
                </form>
                {contextOpen && (
                  <div className="mt-3 rounded-panel border border-line bg-bg p-3 text-sm">
                    <label className="flex items-center justify-between gap-3">
                      Project
                      <select value={projectChoice} onChange={(event) => setProjectChoice(event.target.value)} className="max-w-[60%] bg-transparent">
                        <option value="">None</option>
                        {ws.projects.map((project) => (
                          <option key={project.id} value={project.id}>
                            {project.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="mt-3 flex items-start gap-2">
                      <input type="checkbox" checked={temporary} onChange={(event) => setTemporary(event.target.checked)} />
                      Exclude from workspace archive by default. The chat stays in history and can still be downloaded on its own.
                    </label>
                    <p className="mt-2 text-xs text-muted">
                      {memoryChoice === "off"
                        ? "Memory is off, so saved notes are not added to this command."
                        : "Memory is on. The next chat can read global notes and notes for the selected project. Older chats are not copied in."}
                    </p>
                  </div>
                )}
                {toolsOpen && (
                  <ul className="mt-3 space-y-2 rounded-panel border border-line bg-bg p-3 text-sm">
                    <li>Press Send to use the selected chat route. Choose Speak for a live voice conversation, or Mic to dictate a message.</li>
                    <li className="text-muted">GPT, Claude, Gemini, OpenRouter — no keys stored.</li>
                    <li>REA — official CLI from github.com/morluto/rea. Doctor and file inspect run here. Native decompilers are not installed.</li>
                    <li className="text-muted">Web research runs only when a search provider is configured. Otherwise the check refuses and creates no citations.</li>
                    <li className="text-muted">Imagine — Grok Imagine (composer /imagine). Video — paid API, not called. HP — not paired.</li>
                    <li>
                      <p className="font-semibold">MCP servers</p>
                      <ul className="mt-2 space-y-2">
                        {mcpRegistryListState.status === "ready" && mcpRegistry.map((server) => (
                          <li key={server.id} className="flex flex-wrap items-center justify-between gap-2 rounded-panel border border-line px-3 py-2">
                            <span>{server.label} · {server.kind} · {server.enabled ? "On" : "Off"}</span>
                            <button
                              type="button"
                              className="min-h-11 rounded-panel border border-line px-3"
                              onClick={() => {
                                void mcpRegistryToggle({ data: { id: server.id, enabled: !server.enabled } }).then((result) => setMcpRegistry(result.servers));
                              }}
                            >
                              {server.enabled ? "Turn off" : "Turn on"}
                            </button>
                          </li>
                        ))}
                        <McpListStatusRows
                          state={mcpRegistryListState}
                          onRetry={() => mcpRegistryRetryRef.current?.()}
                          onViewLog={() => {
                            setView("activity");
                            setActivityQuery("");
                            setNavOpen(false);
                          }}
                        />
                      </ul>
                      <button type="button" className="mt-2 min-h-11 text-accent" onClick={() => setView("tools")}>
                        Open Tools panel
                      </button>
                      {toolResultStatus !== "idle" && <p className="mt-2 text-xs text-muted" role="status">{toolResultStatus === "running" ? "Calling tool…" : `Last tool call: ${toolResultStatus}`}</p>}
                    </li>
                    <li>
                      <button type="button" className="min-h-11 text-accent" onClick={() => { setView("agents"); void checkRea(); }}>
                        Run REA doctor
                      </button>
                    </li>
                  </ul>
                )}
              </section>

              <div className="gpt-starters" role="group" aria-label="Start a task" data-testid="start-shelf">
                <button type="button" aria-pressed={homeAction === "image"} onClick={() => { setHomeAction("image"); setCommandMode("ask"); }}>
                  <Image className="size-5" aria-hidden="true" /> Create an image
                </button>
                <button type="button" aria-pressed={homeAction === "video"} onClick={() => { setHomeAction("video"); setCommandMode("ask"); }}>
                  <Video className="size-5" aria-hidden="true" /> Create a video
                </button>
                <button type="button" aria-pressed={homeAction === "write"} onClick={() => { setHomeAction("write"); setCommandMode("ask"); }}>
                  <FileText className="size-5" aria-hidden="true" /> Write or edit
                </button>
                <button type="button" aria-pressed={homeAction === "search"} onClick={() => { setHomeAction("search"); setCommandMode("research"); }}>
                  <Search className="size-5" aria-hidden="true" /> Search the web
                </button>
              </div>
              <FirstSteps state={guide} onChange={persistGuide} onOpen={openGuide} />
              <div className="flex flex-wrap gap-2 pb-1">
                <button type="button" className="suggestion-chip" onClick={() => setDraft("Summarize my projects on this device")}>Summarize my projects</button>
                <button type="button" className="suggestion-chip" onClick={() => setDraft("What can Run worker do right now?")}>What can the worker do?</button>
                <button type="button" className="suggestion-chip" onClick={() => setView("connected")}>Review connected services</button>
              </div>

              <div className="grid gap-3 xl:grid-cols-3">
                <Panel title="Active Projects" action="View all" onAction={() => setView("projects")}>
                  {!ready && (
                    <div className="workspace-loading" role="status" data-testid="projects-loading">
                      <p>Loading projects saved in this browser…</p>
                      <div className="skeleton h-3" style={{ width: "72%" }} />
                      <div className="skeleton h-3" style={{ width: "46%" }} />
                    </div>
                  )}
                  {ready && ws.projects.length === 0 && (
                    <div className="empty-state mt-3 text-sm text-muted" data-testid="projects-empty">
                      <p className="font-semibold text-fg">No projects yet</p>
                      <p>Create one and it stays on this device until you export it.</p>
                    </div>
                  )}
                  {ws.projects.slice(0, 3).map((project) => {
                    const chats = ws.chats.filter((chat) => chat.projectId === project.id).length;
                    const notes = ws.memories.filter((item) => item.scope === "project" && item.projectId === project.id && !item.archived).length;
                    return (
                      <button key={project.id} type="button" onClick={() => setView("projects")} className="mt-3 w-full rounded-panel bg-bg p-3 text-left">
                        <span className="flex items-start gap-3">
                          <span className="grid size-10 place-items-center rounded-panel bg-accent/15 text-accent"><Folder className="size-4" /></span>
                          <span className="min-w-0 flex-1">
                            <span className="block font-semibold">{project.name}</span>
                            <span className="block text-sm text-muted">{project.description || "No description yet."}</span>
                          </span>
                          <span className="rounded-full bg-surface-2 px-2 py-1 text-xs text-muted">On device</span>
                        </span>
                        <span className="mt-3 block text-xs text-muted">{chats} chats · {notes} notes · no cloud copy</span>
                      </button>
                    );
                  })}
                </Panel>
                <Panel title="System Status" action="Details" onAction={() => setView("integrations")}>
                  <StatusRow icon={Database} name="Memory" detail={memoryChoice === "on" ? "On for the next command" : "Off for the next command"} pill={memoryChoice === "on" ? "On" : "Off"} tone={memoryChoice === "on" ? "ok" : "muted"} />
                  <StatusRow icon={Database} name="Database" detail={databaseDetail} pill={databasePill} tone={databasePill === "Refused" ? "danger" : "muted"} />
                  <StatusRow icon={Bot} name="Voice" detail="Mic types into the field. Translator translates. Speak is the call." pill={speakStageOpen ? "Speak" : "Mic"} tone="muted" />
                  <StatusRow icon={Bot} name="REA" detail="CLI from GitHub runs. Native engines are not installed." pill="Partial" tone="muted" />
                  <StatusRow icon={Square} name="HP" detail="Local device integration" pill="Not paired" tone="danger" />
                  <p className="mt-3 text-xs text-muted">Grok: {grok}. Checked {(now ? stamp(checkedAt) : "") || checkedAt}. {system}</p>
                </Panel>
                <Panel title="Recent Activity" action="View all" onAction={() => setView("activity")}>
                  {!ready && (
                    <div className="workspace-loading" role="status" data-testid="activity-loading">
                      <p>Loading activity saved in this browser…</p>
                      <div className="skeleton h-3" style={{ width: "80%" }} />
                      <div className="skeleton h-3" style={{ width: "38%" }} />
                    </div>
                  )}
                  {ready && ws.audit.length === 0 && (
                    <div className="empty-state mt-3 text-sm text-muted" data-testid="activity-empty">
                      <p className="font-semibold text-fg">No activity yet</p>
                      <p>Actions you take show up here. Nothing is invented.</p>
                    </div>
                  )}
                  {ws.audit.slice(0, 5).map((entry) => (
                    <button key={entry.id} type="button" onClick={() => setView("activity")} className="mt-2 flex min-h-11 w-full items-center justify-between gap-3 text-left text-sm">
                      <span className="truncate">{humanAction(entry.action)}</span>
                      <span className="shrink-0 text-xs text-muted">{stamp(entry.at)}</span>
                    </button>
                  ))}
                </Panel>
              </div>

              <EmergencyStopPanel halted={ws.halted} onToggle={() => void toggleStop()} />
            </div>
          )}

          {view === "chat" && notionPreview && notionPreview.owner === draftOwner && notionPreview.chatId === active?.id && <NotionPreviewPanel text={notionPreview.text} onDismiss={() => setNotionPreview(null)} />}
          {view === "chat" && (
            <SurfaceErrorBoundary key={active?.id ?? "chat"} name="Chat">
            <ChatPane
              key={JSON.stringify([draftOwner])}
              workspaceCards={operator.cardsForReceipt}
              shouldSubmit={(event) => submitOnKey(event, interfaceSettings.prefs.sendKey)}
              chatSettingsOpen={chatSettingsOpen}
              onChatSettingsToggle={(open) => {
                setChatSettingsOpen(open);
                if (!open) chatSettingsTrigger.current?.focus({ preventScroll: true });
              }}
              active={active}
              persistentMode={active?.persistentMode ?? { enabled: false, durationHours: 2, checkInMinutes: 30, maxModelCalls: 4 }}
              onPersistentModeChange={(next) => { if (active) setWs(prev => ({ ...prev, chats: prev.chats.map(chat => chat.id === active.id ? { ...chat, persistentMode: next } : chat) })); }}
              chats={ws.chats}
              personalityId={active?.personalityId ?? "assistant"}
              onPersonalityChange={(personalityId) => { if (active) setWs((prev) => updateChatPersonality(prev, active.id, personalityId)); }}
              customPersonality={active?.customPersonality ?? ""}
              onCustomPersonalityChange={(value) => { if (active) setWs((prev) => updateChatCustomPersonality(prev, active.id, value)); }}
              {...createSavedStyleHandlers({ ws, activeChatId: active?.id ?? null, setWs, setNotice })}
              projectId={chatProjectId}
              projectName={ws.projects.find((project) => project.id === chatProjectId)?.name ?? null}
              onClearProject={() => setChatProjectId(null)}
              busy={busy && (!turnChat || (turnChat.ownerId === draftOwner && turnChat.chatId === active?.id))}
              liveText={turnChat && turnChat.chatId !== active?.id ? "" : liveText}
              halted={ws.halted}
              draft={draft}
              error={error}
              notice={notice}
              videoStatus={videoStatus?.chatId === active?.id ? videoStatus : undefined}
              setDraft={setDraft}
              onPickModule={pickModule}
              onPick={(id) => setActiveId(id)}
              onSend={() => void sendInChat()}
              deviceQueue={draftOwner && account && !account.isDevFallback && active && !active.temporary && !active.archived ? { owner: draftOwner, scope: { kind: "chat", id: active.id }, receive: receiveDeviceCue } : undefined}
              cue={queuedRows.map(row => ({ ...row, paused: ws.halted || row.paused || !cueRef.current.has(row.id) }))}
              canQueue={Boolean(!active?.archived && draftOwner && selectionLoaded && !accountPending && !ws.halted && (draft.trim() || staged || pendingImages.length))}
              onQueue={() => addChatQueue(turnChat?.chatId === active?.id && turnChat?.ownerId === draftOwner && turnInFlight.current)}
              onDropCue={expected => { let matched = false; const saved = setQueuedDrafts(previous => { const rows = readCue(previous); if (!queueRemovalMatches(expected, rows.find(row => row.id === expected.id))) return previous; matched = true; cueRef.current.delete(expected.id); return dropCued(rows, expected.id); }); return matched && saved; }}
              onMoveCue={(id, offset) => setQueuedDrafts(previous => moveCued(readCue(previous), id, offset))}
              onEditCue={(id, text) => setQueuedDrafts(previous => readCue(previous).map(row => row.id === id ? { ...row, text: text.trim(), paused: true } : row))}
              onHoldCue={holdChatQueue}
              onRestoreCue={restoreChatQueue}
              canStop={busy && turnChat?.ownerId === draftOwner && turnChat?.chatId === active?.id}
              onStop={stopReply}
              onRename={renameActive}
              onEdit={editMessage}
              onReplyVersion={(messageId, versionId) => setWs((current) => active ? selectReplyVersion(current, active.id, messageId, versionId) : current)}
              revealMessageId={cardFocus?.id.startsWith("message-") ? cardFocus.id.slice(8) : undefined}
              readingPositions={chatReadingPositions.current}
              onRegenerate={regenerate}
              onRetry={(target) => { if (!target || retryTargetMatches(activeId, wsRef.current.chats.find(chat => chat.id === activeId)?.messages ?? [], target)) retryLast(); else setError("The conversation changed before retry. Review the latest request again."); }}
              onExport={exportActive}
              onExportStaged={(format) => void exportStagedLongText(staged, format, setError, setNotice)}
              onRemoveStaged={() => { setStaged(null); setNotice(null); setError(null); }}
              onCaptureLongTextPaste={(text) => captureAndStageLongTextPaste(text, staged, (file) => setStaged(file), setError, setNotice)}
              onDelete={() => {
                if (!active) return;
                requestProtected("delete", `delete-chat:${active.id}`, `Delete “${active.title}”`, "The transcript is removed. Saved notes stay until you delete them.", "Approve delete", () => {
                  setWs((prev) => pushAudit(removeConversations(prev, [active.id]), "delete_chat", active.id, "approved"));
                  setActiveId(null);
                });
              }}
              onDeleteChat={(id, title) => deleteSavedChats([id], `Delete “${title}”`)}
              onDeleteSection={(label, ids) => deleteSavedChats(ids, `Delete ${label}`)}
              projects={ws.projects.map((project) => ({ id: project.id, name: project.name }))}
              pinnedIds={ws.pins.filter((pin) => pin.kind === "chat").map((pin) => pin.ref)}
              scheduledChatIds={ws.schedules.flatMap((job) => job.chatId ? [job.chatId] : [])}
              onConversationAction={runConversationAction}
              onSave={(content) => {
                if (!active || active.memory !== "on") {
                  setError("Memory is off for this chat, so the note was not saved.");
                  return;
                }
                setWs((prev) =>
                  pushAudit(
                    addMemory(prev, { scope: "chat", text: content, source: active.title, projectId: active.projectId, chatId: active.id }),
                    "save_memory",
                    active.id,
                    "owner saved a note",
                  ),
                );
              }}
              onNew={openChat}
             onSpeak={(text, messageId) => void speak(text, messageId ?? "")}
              onStopSpeak={interruptSpeakPlayback}
              onOpenSpeak={openSpeakStage}
              renderWorkHandoff={active && !active.temporary && !active.archived ? messageId => (
                <ChatBuildPicker chat={active} files={ws.files} initialMessageId={messageId} onStage={stageChatBuildSelection} />
              ) : undefined}
              onOpenHuman={(text) => handToHumanCode(text, "From Chat")}
              onListen={() => void listen()}
              onListenStop={() => void listen({ mode: "stop" })}
              onLiveUserTranscript={(text) => appendLiveTranscript("user", text)}
              onLiveAssistantTranscript={(text) => appendLiveTranscript("assistant", text)}
              onLiveVoiceError={(message) => setError(message)}
              onLiveVoiceNotice={(message) => setNotice(message)}
              speaking={speaking}
              speakingMessageId={speakingMessageId}
              voiceListening={voiceListening}
              voiceMuted={voiceMuted}
              voiceLevel={voiceLevel}
              onToggleMute={toggleVoiceMute}
              dictationState={dictation.phase}
              dictationLevel={dictationLevel}
              dictationElapsed={dictationElapsed}
              dictationDisabled={dictationDisabled}
              onDictationMic={onDictationMic}
              onDictationStop={stopBrowserDictation}
              onDictationCancel={() => cancelBrowserDictation(true)}
              onOpenVoiceMode={() => void openVoiceOverlay()}
              voiceOverlayOpen={voiceOverlayOpen}
              memoryChoice={active?.memory ?? memoryChoice}
              mode={active?.autonomy ?? autonomy}
              onMemoryChange={(next) => {
                if (active) setWs(prev => changeChatMemory(prev, active.id, next));
                else setMemoryChoice(next);
              }}
              onConversationRecallChange={enabled => {
                if (!active || busy || wsRef.current.halted) return;
                setWs(prev => ({ ...prev, chats: prev.chats.map(chat => chat.id === active.id && !chat.temporary && chat.memory === "on"
                  ? { ...chat, updatedAt: new Date().toISOString(), contextPolicy: { ...chat.contextPolicy, projectConversations: enabled } } : chat) }));
              }}
              onComposerMode={(next) => {
                setAutonomy(next);
                if (!active) return;
                setWs((prev) => ({
                  ...prev,
                  chats: prev.chats.map((chat) => (chat.id === active.id ? { ...chat, autonomy: next } : chat)),
                }));
              }}
              composerEffort={composerEffort}
              onComposerEffort={chooseComposerEffort}
              consultModules={consultModules}
              consultModel={consultModel}
              onConsultModel={chooseConsultModel}
              consultHelpers={consultHelpers}
              onConsultHelper={toggleConsultHelper}
              routingMode={routingMode}
              onRoutingMode={chooseRoutingMode}
              routingPanel={routingPanel}
              onToggleRoute={toggleRoutingSeat}
              ratings={ratings}
              onRate={rateReply}
              stagedName={staged?.name ?? null}
              pendingImages={pendingImages}
              onRemoveImage={(index) => setPendingImages((prev) => prev.filter((_, i) => i !== index))}
              browserActivity={browserActivity} composerExtras={composerExtras}
              onBrowsePlugins={browseComposerPlugins}
              onAttach={() => fileRef.current?.click()}
              onAttachImage={() => imageInputRef.current?.click()}
              onOpenCamera={() => setCameraOpen(true)}
              onOpenCloud={() => openCloudPicker()}
              driveConnected={driveConnected}
              onImagine={() => void runImagine(imaginePromptFromDraft(draft), active)} imagineModel={imagineModel} onImagineModelChange={setImagineModel}
              onEditImagine={openImagineEditor}
              onSaveImage={(src, alt) => saveImageToComposer(src, alt)}
              onDownloadImage={(src, alt) => downloadImageDataUrl(src, alt)}
              onAddImageFile={(file) => void addImageAttachment(file)}
              onAnalyze={() => {
                if (staged) void inspectWithRea(staged, "research");
                else {
                  inspectFileRef.current?.click();
                }
              }}
              onDoctor={() => {
                setView("agents");
                void checkRea();
              }}
              providerChoices={providerOptions}
              providerChoice={effectiveProvider}
              selectedTool={discovered.find(item => item.id === effectiveProvider && item.kind === "mcp-tool")?.tool}
              toolRunning={toolResultStatus === "running"}
              activeModelLabel={directControlsModelLabel}
              onProvider={(id) => {
                if (isLogicRouteId(id)) {
                  const view = logicRoutes.find((item) => item.id === id);
                  if (!view?.ready) return;
                }
                selectProviderInChat(id);
              }}
              modelTier={modelTier}
              tierCatalog={tierCatalog}
              onModelTier={chooseModelTier}
              logicRoute={logicRoute}
              logicRoutes={logicRoutes}
              onChooseLogic={selectProviderInChat}
              toolTimeline={visibleToolTimeline}
              timelineNowMs={timelineTickMs || Date.now()}
              agentActivity={agentActivityFromTimeline(visibleToolTimeline)}
              recentTasks={recentTasksFromAudit(ws.audit)}
              connectedServices={connectedServicesRail({
                grokConfigured,
                notionState: notion?.state ?? null,
                mcpConnected: mcpSavedListState.status === "ready" && mcpServers.some((server) => server.state === "connected"), mcpListStatus: mcpSavedListState.status,
              })}
              systemStatus={systemStatusRail({
                grokConfigured,
                databaseConfigured,
                searchConfigured: !researchFreeOnly && searchProvider !== "Unavailable" && searchProvider !== "Checking search route",
                signedIn: statusSignedIn,
              })}
              onViewAudit={(auditId) => {
                setView("activity");
                setFocusAuditId(auditId);
                setActivityQuery("");
                setNavOpen(false);
              }}
            />
            </SurfaceErrorBoundary>
          )}

          {view === "projects" && (
            <section className="page-shell">
              <div className="page-hero mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <img src="/brand/marks/projects.png" alt="" loading="eager" decoding="async" className="size-10 rounded-xl" />
                  <div>
                    <h2 className="font-display text-3xl font-bold">Projects</h2>
                    <p className="text-sm text-muted">Group this device’s chats, notes, and files by project.</p>
                  </div>
                </div>
                <button id="new-project-button" type="button" className="inline-flex min-h-11 items-center gap-2 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink" onClick={() => setProjectOpen(true)}>
                  <Plus className="size-4" /> New Project
                </button>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <span className="project-count px-3 py-2 text-sm">On this device ({ws.projects.length})</span>
              </div>
              {ws.projects.filter((project) => project.id === shareProjectId).map((project) => <ProjectWorkspace key={project.id} project={project} ws={ws} onChange={setWs} onOpen={(kind, id) => { if (kind === "chat") { setChatProjectId(id); setProjectChoice(id); setActiveId(ws.chats.find((chat) => chat.projectId === id)?.id ?? null); } else if (kind === "memory") { setMemoryTab("project"); setMemoryProject(id); } else { setLibraryProjectId(id); setLibraryBand("files"); } setView(kind); }} />)}
              <div id="owner-projects">
                {ws.projects.length === 0 && (
                  <article className="empty-state lg:col-span-2">
                    <img src="/empty/empty-folder.svg" alt="" />
                    <p className="font-semibold">No projects on this device yet.</p>
                    <p className="text-sm text-muted">Create one to keep its chats, notes, and files apart. Progress, tasks, and cloud files are not invented.</p>
                  </article>
                )}
                {ws.projects.map((project) => {
                  const chats = ws.chats.filter((chat) => chat.projectId === project.id).length;
                  const notes = ws.memories.filter((item) => item.scope === "project" && item.projectId === project.id && !item.archived).length;
                  const files = ws.files.filter((file) => file.projectId === project.id).length;
                  return (
                    <article key={project.id} id={`project-${project.id}`} tabIndex={-1} className="dense-card card-texture p-4" onClick={(event) => {
                      if ((event.target as HTMLElement).closest("button, a")) return;
                      setShareProjectId(project.id);
                      setCardFocus({ id: `project-${project.id}` });
                    }}>
                      <div className="flex items-start gap-3">
                        <span className="grid size-11 place-items-center rounded-2xl bg-accent/15 text-accent"><Folder className="size-5" /></span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="font-semibold">{project.name}</h3>
                            <span className="rounded-full border border-ok/40 px-2 py-0.5 text-xs text-ok">On device</span>
                          </div>
                          <p className="text-sm text-muted">{project.description || "No description yet."}</p>
                        </div>
                      </div>
                      <p className="mt-3 text-xs text-muted">Created {stamp(project.createdAt)} · {chats} {chats === 1 ? "chat" : "chats"} · {notes} {notes === 1 ? "note" : "notes"} · {files} {files === 1 ? "file" : "files"}</p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => setShareProjectId(project.id)}>Workspace and tasks</button>
                        <button type="button" className="workspace-primary min-h-11 rounded-panel px-3 text-sm" onClick={() => { setChatProjectId(project.id); setProjectChoice(project.id); setActiveId(ws.chats.find((chat) => chat.projectId === project.id)?.id ?? null); setView("chat"); }}>Open chats</button>
                        {!project.archived && project.lifecycle !== "archived" && <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => openWorkProject(project.id)}>Open in Work</button>}
                        <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => { setMemoryTab("project"); setMemoryProject(project.id); setView("memory"); }}>Notes</button>
                        <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => { setLibraryProjectId(project.id); setLibraryBand("files"); setView("files"); }}>Files</button>
                        <button
                          type="button"
                          className="min-h-11 rounded-panel border border-line px-3 text-sm"
                          onClick={() =>
                            requestProtected("delete", `delete-project:${project.id}`, `Delete “${project.name}”`, "Chats and library files stay in the workspace and are unlinked. Project notes retain their original archived scope. Saved Work project files remain isolated and are unavailable after removing the project record; review and copy any needed files before deleting.", "Approve delete", () => {
                              if (draftOwner) setQueueInScope(JSON.stringify([draftOwner, ["work-tasks", project.id]]), true, EMPTY_CUE);
                              setWs((prev) =>
                                pushAudit(
                                  removeProject(prev, project.id),
                                  "delete_project",
                                  project.id,
                                  "approved",
                                ),
                              );
                            })
                          }
                        >
                          Delete
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}

          {view === "memory" && (
            <section className="page-shell p-4 md:p-6">
              <div className="page-hero">
                <div className="flex items-center gap-3">
                  <img src="/brand/marks/memory.png" alt="" className="size-8 rounded-lg" />
                  <div>
                    <h2 className="font-display text-3xl font-bold">Memory</h2>
                    <p className="text-sm text-muted">Keep useful notes and choose when a chat can use them.</p>
                  </div>
                </div>
              </div>
              {draftOwner && <MemoryPrivacyControl ownerId={draftOwner} request={(input, init) => { const token = getBearerToken(); return fetch(input, { ...init, headers: { ...init?.headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } }); }} />}
              {draftOwner && <KnowledgeCollectionPanel ownerId={draftOwner} projectId={active?.projectId ?? (memoryProject || null)} selectedIds={active?.knowledgeDocumentIds ?? []} onSelection={active ? (ids) => setWs((prev) => ({ ...prev, chats: prev.chats.map((chat) => chat.id === active.id ? { ...chat, knowledgeDocumentIds: ids } : chat) })) : undefined} onAddLibraryFile={(file) => { const saved = saveLibraryDocument(wsRef.current, file); if (!saved.ok) setError(saved.error); else setWs(saved.workspace); }} />}
              {active && <ChatCheckpointEditor chat={active} onChange={(checkpoints) => setWs((prev) => ({ ...prev, chats: prev.chats.map((chat) => chat.id === active.id ? { ...chat, checkpoints } : chat) }))} onOpenMessage={(id) => { setCardFocus({ id: `message-${id}` }); setView("chat"); }} />}
              <MemoryMaintenance items={ws.memories} onUpdate={(id, patch, revision) => { const changed = updateMemoryMetadata(wsRef.current, id, patch, revision); if (!changed.ok) setError(changed.error); else setWs(changed.ws); }} onOpen={(id) => setCardFocus({ id: `note-${id}` })} />
              {active && <MemorySelectionDetails receipt={selectMemoryContext(memoriesForChat(ws, active), draft).receipt} />}
              <div className="memory-permission-card mt-4 grid gap-3 rounded-panel border p-4 md:grid-cols-[1fr_auto]">
                <div className="flex items-center gap-3">
                  <Database aria-hidden="true" className="memory-permission-icon" />
                  <div>
                    <p className="font-semibold">Memory for new chats <span className={memoryChoice === "on" ? "text-ok" : "text-muted"}>{memoryChoice === "on" ? "on" : "off"}</span></p>
                    <p className="text-sm text-muted">{memoryChoice === "on" ? "New chats can use relevant notes in their scope. Existing chats keep their own setting." : "New chats start with memory off. Existing chats keep their own setting."}</p>
                  </div>
                </div>
                <div className="flex items-center">
                  <button type="button" className="min-h-11 shrink-0 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink" onClick={() => memoryChoice === "on" ? setMemoryChoice("off") : setArmMemory("composer")}>
                    {memoryChoice === "on" ? "Turn off" : "Enable Memory"}
                  </button>
                </div>
              </div>
              <div className="workspace-tabs mt-4 flex flex-wrap gap-2" role="group" aria-label="Memory views">
                {([
                  ["mine", "My Memory"],
                  ["project", "Project Memory"],
                  ["chat", "Chat notes"],
                  ["transfer", "Imports & Exports"],
                ] as const).map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={memoryTab === id} onClick={() => setMemoryTab(id)} className="min-h-11 rounded-panel px-4 text-sm">
                    {label}
                  </button>
                ))}
              </div>
              <p className="mt-4 text-sm text-muted">{memoryTab === "chat" ? "Manage notes saved for individual conversations, including closed chats." : memoryTab === "project" ? "Project notes stay inside the project you pick." : memoryTab === "transfer" ? "Export is a JSON file with a hash. Import refuses a file whose hash does not match." : "Personal notes are global on this device. You can save and manage them here while chat use is off."}</p>
              {memoryTab === "transfer" && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-white" onClick={() => void downloadArchive()}>Export archive</button>
                  <button type="button" className="min-h-11 rounded-panel border border-line px-4 text-sm" onClick={() => { setSettingsPane("data"); setView("settings"); }}>Open import settings</button>
                </div>
              )}
              {memoryTab !== "transfer" && <>
              <div className="memory-layout mt-4 grid gap-3 md:grid-cols-[16rem_1fr]">
                <div className="memory-overview rounded-panel border border-line bg-surface p-4 text-sm">
                <p className="font-semibold">Memory overview</p>
                  <p className="mt-3 flex justify-between"><span className="text-muted">Status</span><span className={memoryChoice === "on" ? "text-ok" : "text-danger"}>{memoryChoice === "on" ? "ON" : "OFF"}</span></p>
                  <p className="mt-2 flex justify-between"><span className="text-muted">Active notes</span><span>{ws.memories.filter((item) => !item.archived).length}</span></p>
                  <p className="mt-2 flex justify-between"><span className="text-muted">Archived notes</span><span>{ws.memories.filter((item) => item.archived).length}</span></p>
                  <p className="mt-2 flex justify-between"><span className="text-muted">Text size</span><span>{formatBytes(memoryBytes)}</span></p>
                  <p className="mt-3 text-xs text-muted">This size is the note text on this device. It is not a cloud quota.</p>
                </div>
                <div className="memory-editor grid min-w-0 gap-2">
                {memoryTab !== "chat" && <>
                <label className="text-sm font-medium" htmlFor="memory-new-note">New note</label>
                <textarea id="memory-new-note" value={memoryText} maxLength={2000} onChange={(event) => setMemoryText(event.target.value)} placeholder="Write a note you want kept" rows={2} aria-describedby="memory-text-count" className="rounded-panel border border-line bg-surface px-3 py-2 text-sm" />
                <p id="memory-text-count" className="text-xs text-muted">{memoryText.length.toLocaleString()} / 2,000 characters</p>
                <div className="flex flex-wrap gap-2">
                  {memoryScope === "project" && (
                    <select aria-label="Memory project" value={memoryProject} onChange={(event) => setMemoryProject(event.target.value)} className="min-h-11 rounded-panel border border-line bg-surface px-3 text-sm">
                      <option value="">Choose project</option>
                      {ws.projects.map((project) => (
                        <option key={project.id} value={project.id}>{project.name}</option>
                      ))}
                    </select>
                  )}
                  <input aria-label="Search notes" value={memoryQuery} onChange={(event) => setMemoryQuery(event.target.value)} placeholder="Search notes" className="min-h-11 min-w-40 flex-1 rounded-panel border border-line bg-surface px-3 text-sm" />
                  <button
                    type="button"
                    className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink"
                    disabled={!memoryText.trim()}
                    onClick={() => {
                      if (memoryScope === "project" && !memoryProject) {
                        setError("Pick a project for a project note.");
                        return;
                      }
                      setWs((prev) =>
                        pushAudit(
                          addMemory(prev, { scope: memoryScope, text: memoryText, source: "owner", projectId: memoryScope === "project" ? memoryProject || null : null, chatId: null }),
                          "save_memory",
                          "memory",
                          memoryScope,
                        ),
                      );
                      setMemoryText("");
                      setError(null);
                    }}
                  >
                    Save note
                  </button>
                </div>
                </>}
                <label className="flex items-center gap-2 text-sm text-muted">
                  <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} /> Show archived
                </label>
                </div>
              </div>
              <ul className="memory-notes mt-4 space-y-2" aria-label="Saved notes">
                {memories.length === 0 && <li className="glow-card rounded-panel border border-line bg-surface p-6 text-center text-sm text-muted">{memoryQuery.trim() ? "No notes match your search." : "No saved notes in this view yet."}</li>}
                {memories.map((item) => (
                  <li
                    key={item.id}
                    id={"note-" + item.id} tabIndex={-1}
                    className="memory-note rounded-panel border border-line bg-surface p-3 text-sm"
                    onPointerDown={(event) => {
                      if ((event.target as HTMLElement).closest("button, textarea, input")) return;
                      const timer = window.setTimeout(() => setNoteMenu(item.id), 550);
                      event.currentTarget.dataset.hold = String(timer);
                    }}
                    onPointerUp={(event) => window.clearTimeout(Number(event.currentTarget.dataset.hold))}
                    onPointerLeave={(event) => window.clearTimeout(Number(event.currentTarget.dataset.hold))}
                    onPointerCancel={(event) => window.clearTimeout(Number(event.currentTarget.dataset.hold))}
                  >
                    {editId === item.id ? (
                      <label className="block text-sm">Edit note<textarea maxLength={2000} value={editText} onChange={(event) => setEditText(event.target.value)} className="min-h-20 w-full bg-transparent" /><span className="text-xs text-muted">{editText.length}/2000</span></label>
                    ) : (
                      <p className="memory-note-text whitespace-pre-wrap">{item.text}</p>
                    )}
                    <label className="flex min-h-11 items-center gap-2 text-xs">
                      <input type="checkbox" checked={item.alwaysApply === true} onChange={(event) => {
                        const checked = event.target.checked;
                        setWs((prev) => ({ ...prev, memories: prev.memories.map((note) => note.id === item.id
                          ? { ...note, alwaysApply: checked, updatedAt: new Date().toISOString() } : note) }));
                      }} /> Always apply when this note is in scope and memory is on
                    </label>
                    {item.versions.length > 0 && <details className="text-xs">
                      <summary>Previous wording ({item.versions.length}) · included in workspace archives</summary>
                      <ul>{item.versions.map((version, index) => <li key={index}>{stamp(version.at)} · {version.text}</li>)}</ul>
                      <button type="button" className="min-h-11" onClick={() => requestProtected("delete", `clear-note-versions:${item.id}`, "Remove previous wording", "The current note stays. Future exports will include only the current wording.", "Remove history", () => {
                        setWs((prev) => ({ ...prev, memories: prev.memories.map((note) => note.id === item.id ? { ...note, versions: [], updatedAt: new Date().toISOString() } : note) }));
                      })}>Remove previous wording</button>
                    </details>}
                    <p className="memory-note-meta mt-1 text-xs text-muted">{item.scope}{item.scope === "project" ? (ws.projects.some((project) => project.id === item.projectId) ? "" : " · project removed, note kept") : ""} · {stamp(item.updatedAt)}{item.archived ? " · archived" : ""}</p>
                    <div className="memory-note-actions"><ActionsButton label={`note: ${item.text.slice(0, 56)}`} onOpen={() => setNoteMenu(item.id)} /></div>
                    {editId === item.id ? <button type="button" disabled={!editText.trim()} className="mt-2 min-h-11 rounded-panel border border-line px-3" onClick={() => { setWs((prev) => pushAudit(reviseMemory(prev, item.id, editText), "save_memory", item.id, "revised")); setEditId(null); }}>Save edit</button> : null}
                  </li>
                ))}
              </ul>
              {noteMenu && memories.some((item) => item.id === noteMenu) ? (
                <ActionOverlay label="Actions for note" title="Note" onClose={() => setNoteMenu(null)}>
                  <button type="button" className="flex min-h-11 w-full items-center rounded-2xl px-3 text-left text-sm" onClick={() => { const item = memories.find((note) => note.id === noteMenu); if (!item) return; setEditId(item.id); setEditText(item.text); setNoteMenu(null); }}>Edit</button>
                  <button type="button" className="flex min-h-11 w-full items-center rounded-2xl px-3 text-left text-sm" onClick={() => {
                    const item = memories.find((note) => note.id === noteMenu);
                    if (!item) return;
                    const action = item.archived ? "restored" : "archived";
                    setWs((prev) => pushAudit({ ...prev, memories: prev.memories.map((note) => (note.id === item.id ? { ...note, archived: !note.archived, updatedAt: new Date().toISOString() } : note)) }, "archive_memory", item.id, action));
                    setNoteMenu(null);
                  }}>{memories.find((note) => note.id === noteMenu)?.archived ? "Restore" : "Archive"}</button>
                  <button type="button" className="flex min-h-11 w-full items-center rounded-2xl px-3 text-left text-sm" style={{ color: "var(--color-danger)" }} onClick={() => {
                    const id = noteMenu;
                    setNoteMenu(null);
                    requestProtected("delete", `delete-memory:${id}`, "Delete this note", "The current text and its versions are removed from this browser.", "Approve delete", () => {
                      setWs((prev) => pushAudit(deleteMemory(prev, id), "delete_memory", id, "approved"));
                    });
                  }}>Delete</button>
                </ActionOverlay>
              ) : null}
              </>}
            </section>
          )}

          {view === "agents" && (
            <>
            <div className="page-hero mx-4 mt-4 flex items-center gap-3 md:mx-6">
              <img src="/brand/logo-mark.jpg" alt="" className="size-8 rounded-lg" />
              <div>
                <h2 className="font-display text-3xl font-bold">Bots &amp; agents</h2>
                <p className="text-sm text-muted">Save instructions once and use the bot in Chat, Runs, or Scheduled.</p>
              </div>
            </div>
            <FleetPanel mode="agents" catalogModels={catalogModels} ws={ws} setWs={setWs} ownerKey={draftOwner} accessToken={getBearerToken()} onBotChat={openSavedBotChat}
              onBotRun={(id) => openBotDestination(id, "runs")} onBotSchedule={(id) => openBotDestination(id, "scheduled")}
              focusBotId={shareBotId}
              onBotSelect={(id) => { setShareBotId(id); setCardFocus({ id: `bot-${id}` }); }} />
            <details className="bot-builder-card mx-4 mb-6 p-3 md:mx-6">
            <summary className="min-h-11 cursor-pointer px-1 py-2 font-semibold">Workspace tools and diagnostics</summary>
            <SharedFleet />
            <ReaPanel
              title="Agents"
              lead="REA checks a file. Workspace lookup lists projects and chats, then searches notes. It does not call a model, browse the web, or mark itself running."
              report={reaReport}
              busy={reaBusy}
              onCheck={() => void checkRea()}
              onInspect={staged ? () => void inspectWithRea(staged, "agents") : null}
            />
            <section className="mx-4 mb-6 rounded-panel border border-line bg-surface p-4 md:mx-6">
            <form
              className="mt-3"
              onSubmit={(event) => {
                event.preventDefault();
                runLookup(lookupQuery);
              }}
            >
              <p className="font-semibold">Workspace lookup</p>
              <p className="mt-1 text-sm text-muted">Three local steps, in order. You approve them before they run. Stop blocks them.</p>
              <input aria-label="Word to find in notes" value={lookupQuery} onChange={(event) => setLookupQuery(event.target.value)} placeholder="Word to find in notes" className="mt-3 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm" />
              <button type="submit" className="mt-3 min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink disabled:opacity-50" disabled={ws.halted || !lookupQuery.trim()}>Run lookup</button>
            </form>
            <form
              className="mt-4 border-t border-line pt-4"
              onSubmit={(event) => {
                event.preventDefault();
                void runPlanner();
              }}
            >
              <p className="font-semibold">Bounded planner</p>
              <p className="mt-1 text-sm text-muted">Uses Grok for at most four local lookup steps across your projects, chats and notes. Tools cannot run a shell, browse, or change files. Each model round is checked against your spending limits and may incur a charge.</p>
              <textarea aria-label="Planner goal" value={agentGoal} onChange={(event) => setAgentGoal(event.target.value)} placeholder="What should the planner look up?" rows={3} className="mt-3 w-full rounded-panel border border-line bg-bg px-3 py-2 text-sm" />
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="submit" className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink disabled:opacity-50" disabled={ws.halted || agentBusy || !agentGoal.trim()}>Run planner</button>
                <button
                  type="button"
                  className="min-h-11 rounded-panel border border-line px-4 text-sm disabled:opacity-50"
                  disabled={!agentBusy}
                  onClick={() => {
                    agentAbort.current?.abort();
                    setAgentNote("Stopped. The unfinished reply was not saved.");
                  }}
                >
                  Stop this run
                </button>
              </div>
              {agentNote ? <div className="mt-3 flex flex-wrap items-start gap-2"><p className="min-w-0 flex-1 text-sm text-muted">{agentNote}</p><button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => { void speak(agentNote, "", undefined, undefined, false, researchFreeOnly); }}>Read aloud</button></div> : null}
              {agentModelReceipts.length ? <details className="mt-3 text-xs text-muted"><summary className="min-h-11 cursor-pointer">Model request receipts ({agentModelReceipts.length})</summary><ol className="space-y-2">{agentModelReceipts.map((receipt, index) => <li key={index}>{receipt}</li>)}</ol></details> : null}
              {agentImages.length > 0 && (
                <div className="mt-3 space-y-2">
                  {agentImages.map((image, index) => (
                    <InlineImage key={`${image.name ?? "imagine"}-${index}`} src={image.dataUrl} alt={image.name ?? `Generated ${index + 1}`} onEditImagine={openImagineEditor} onSave={(src, alt) => saveImageToComposer(src, alt)} onDownload={(src, alt) => downloadImageDataUrl(src, alt)} />
                  ))}
                </div>
              )}
              {agentLog.length > 0 && (
                <ol className="mt-3 space-y-1 text-sm">
                  {agentLog.map((entry) => (
                    <li key={`${entry.step}-${entry.tool}`}>{entry.step}. {entry.tool} — {entry.ok ? "ok" : "failed"} — {entry.detail}</li>
                  ))}
                </ol>
              )}
            </form>
            </section>
            </details>
            </>
          )}
          {view === "runs" && <FleetPanel key="runs" mode="runs" ws={ws} setWs={setWs} initialAgentId={botDestinationId} focusRunId={focusRunId} />}
          {view === "connected" && (
            <section className="page-shell">
              <div className="page-hero mb-4 flex items-center gap-3"><img src="/brand/marks/plugins.png" alt="" className="size-8 rounded-lg" /><div><h2 className="font-display text-3xl font-bold">Plugins &amp; connections</h2><p className="text-sm text-muted">Browse apps, authorize accounts and manage your AI providers.</p></div></div>
              {statusSignedIn === false ? <div className="sign-in-summary" role="status">Sign in to check your connections. <Link to="/login" search={{ next: loginReturnPath() }}>Sign in</Link></div> : null}
              <ServiceBoard owner={account?.id ?? null} halted={ws.halted} onChooseRemote={chooseDirectoryRemote} key={account?.id ?? "guest"}
                temporaryDraft={(pluginOrigin === "chat" && active?.temporary) || (pluginOrigin === "command" && temporary)}
                oauthReturnTo={pluginOrigin === "build" ? "/?section=build" : pluginOrigin === "chat" && active && !active.temporary ? `/?section=chat&chat=${encodeURIComponent(active.id)}` : pluginOrigin === "command" ? "/?section=command" : undefined}
                providers={customAiProviders}
                savedMcp={mcpSavedListState.status === "ready" ? mcpServers : []}
                grokConfigured={grokConfigured === true}
                notion={notion}
                mcp={mcpBoard}
                onSetup={(message) => {
                  const retry = () => setNotice(message);
                  if (emitFailure("serviceBoard", mountFailure({ message, action: "service_setup", target: "serviceBoard" }, retry))) return;
                  setNotice(message);
                }}
                onOpenConnect={(name) => {
                  if (name === "Slack") {
                    setNotice("Slack stays off. No Slack login was started.");
                    return;
                  }
                  const target = name === "MCP" ? "owner-mcp-connect" : name === "Notion" ? "owner-notion-search" : ["OpenAI", "Claude", "Gemini", "OpenRouter", "Nemotron", "Grok"].includes(name) ? "owner-api-connect" : null;
                  if (!target) return;
                  window.dispatchEvent(new CustomEvent("adrian-open-connect", { detail: { name } }));
                  const node = document.getElementById(target);
                  const box = node?.closest("details");
                  if (box) box.open = true;
                  node?.scrollIntoView({ behavior: document.documentElement.dataset.adrianMotion === "reduce" ? "instant" : "smooth", block: "center" });
                  setNotice("The paste form is open below. A card is connected only after the server says so.");
                }}
                onDisconnect={() => {
                  notionEpoch.current++;
                  const issue = notionSearchIssue(wsRef.current.audit);
                  if (issue) {
                    setWs((prev) => pushAudit(prev, "notion_search_disconnected", "notion:search", "Disconnected."));
                    setFailure((active) => active?.auditId === issue.id ? null : active);
                  }
                  setNotionPreview(null);
                  dismissNotionSelection();
                  setNotion({ state: "disconnected", detail: "Notion disconnected." });
                  setNotionQuery("");
                  setNotionPages([]);
                  setNotionNote(null);
                }}
              />
              <details className="intelligence-group mt-4">
                <summary className="cursor-pointer text-sm font-semibold">Notion search</summary>
              <form
                id="owner-notion-search" tabIndex={-1}
                className="rounded-panel border border-line bg-surface p-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void searchConnectedNotion(notionQuery.trim());
                }}
              >
                <h3 className="font-semibold">Search Notion</h3>
                <p className="mt-1 text-sm text-muted">This calls the server. It does not invent pages. A page change still asks before it writes.</p>
                <input value={notionQuery} onChange={(event) => setNotionQuery(event.target.value)} placeholder="Page or database name" className="mt-3 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm" />
                <button type="submit" className="mt-3 min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink" disabled={ws.halted || !notionQuery.trim()}>Search</button>
                {notionNote && <p className="mt-3 text-sm text-muted">{notionNote}</p>}
                <ul className="mt-2 space-y-2">
                  {notionPages.map((page) => (
                    <li key={page.id}>
                      <a className="text-sm text-accent" href={page.url} target="_blank" rel="noopener noreferrer">{page.title}</a>
                    </li>
                  ))}
                </ul>
              </form>
              </details>
              <details className="intelligence-group">
                <summary className="cursor-pointer text-sm font-semibold">Custom MCP</summary>
              <form
                id="owner-mcp-connect"
                className="rounded-panel border border-line bg-surface p-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveConnectedMcp();
                }}
              >
                <h3 className="font-semibold">MCP server</h3>
                <p className="mt-1 text-sm text-muted">The token stays on the server. A saved ready status reflects stored tool definitions, not current reachability.</p>
                <label className="mt-3 block text-sm">Connection name<input value={mcpLabel} onChange={(event) => setMcpLabel(event.target.value)} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3" /></label>
                <label className="mt-3 block text-sm">Server URL<input type="url" required pattern="https://.+" title="Enter an HTTPS URL" value={mcpUrl} onChange={(event) => { setMcpUrl(event.target.value); setMcpToken(""); }} placeholder="https://example.com/mcp" aria-label="MCP server address" className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3" /></label>
                <label className="mt-3 block text-sm">Access token (optional)<input value={mcpToken} onChange={(event) => setMcpToken(event.target.value)} type="password" autoComplete="off" className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3" /></label>
                <button type="submit" className="mt-3 min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink" disabled={ws.halted || mcpMutationBusy || !mcpUrl.trim()}>{mcpMutationBusy ? "Checking connection…" : "Test and save"}</button>
                <ul className="mt-3 space-y-2">
                  {mcpSavedListState.status === "ready" && mcpServers.map((server) => (
                    <li tabIndex={-1} ref={focusConnection} id={`connection-${server.id}`} key={server.id} className="rounded-panel border border-line px-3 py-2 text-sm">
                      <span className="font-semibold">{server.label}</span>
                      <span className="ml-2 text-muted">{server.host} · {server.state === "connected" ? "Saved ready; reachability unverified" : server.state}</span>
                      <p className="text-muted">{server.error || server.tools.map((tool) => tool.name).join(", ") || "No saved tool definitions reported."}</p>
                      <ul className="mt-2 space-y-1">
                        {server.tools.map((tool) => (
                          <li key={tool.name}>
                            <button type="button" className="min-h-11 w-full rounded-panel border border-line px-3 text-left text-xs" onClick={() => selectProviderInChat(`mcp:${server.id}:${encodeURIComponent(tool.name)}`)}>
                              {tool.name} · Use in chat
                            </button>
                          </li>
                        ))}
                      </ul>
                      <button
                        type="button"
                        className="mt-2 min-h-11 rounded-panel border border-line px-3"
                        disabled={ws.halted || mcpMutationBusy}
                        onClick={() => { void removeConnectedMcp(server.id); }}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                  {mcpSavedListState.status === "ready" && mcpSavedListState.servers.length === 0 ? <li className="text-sm text-muted">No saved servers were reported; list completeness is unconfirmed.</li> : <McpListStatusRows
                    state={mcpSavedListState}
                    onRetry={() => mcpSavedRetryRef.current?.()}
                    onViewLog={() => {
                      setView("activity");
                      setActivityQuery("");
                      setNavOpen(false);
                    }}
                  />}
                </ul>
              </form>
              </details>
              {notice && <p className="voice-copy rounded-panel border border-line bg-surface px-3 py-2 text-sm text-muted">{presentVoiceCopy(notice)}</p>}
              <details className="intelligence-group">
                <summary className="cursor-pointer text-sm font-semibold">API keys</summary>
              <AiProviderConnections onChange={setCustomAiProviders} onUseModel={selectProviderInChat} selectedImageModel={imagineModel} onUseImageModel={setImagineModel} />
              </details>
              <details className="intelligence-group">
                <summary className="cursor-pointer text-sm font-semibold">Provider routes</summary>
              <FleetPanel
                mode="connected"
                catalogModels={catalogModels}
                ws={ws}
                setWs={setWs}
                logicRoutes={logicRoutes}
                providerChoice={logicRoute ?? providerChoice}
                onSelectProvider={(id) => {
                  if (isLogicRouteId(id)) {
                    const view = logicRoutes.find((item) => item.id === id);
                    if (!view?.ready) return;
                    setLogicRoute(id);
                    setProviderChoice(id);
                    return;
                  }
                  if (id === "grok") {
                    setLogicRoute(null);
                    setProviderChoice("grok");
                  }
                }}
              />
              </details>
            </section>
          )}
          {view === "controls" && ready && <WorkspaceControlCenter key={draftOwner ?? "guest"} account={accountLabel} ownerId={accountPending ? null : draftOwner} thread={active} workspace={ws}
            workProjectId={workTarget.projectId} fromWork={workspaceReturn?.surface === "controls" && workspaceReturn.origin === "build"} onReviewNotion={reviewSavedNotionWrite}
            selectedModel={`${effectiveProvider} · ${modelTier}`} freeOnly={researchFreeOnly} listening={voiceListening}
            onReturn={() => setView(workspaceReturn?.surface === "controls" ? workspaceReturn.origin : "command")} onOpen={(destination, id) => {
              const panes = { account: null, models: "connections", permissions: "safety", voice: "voice", profile: "profile" } as const;
              switch (destination) {
                case "account": case "models": case "permissions": case "voice": case "profile":
                  setSettingsPane(panes[destination]);
                  setView("settings");
                  break;
                case "connections": setView("connected"); break;
                case "runs": setFocusRunId(id ?? null); setView("runs"); break;
                case "activity": setFocusAuditId(id ?? null); setActivityQuery(""); setView("activity"); break;
                case "conversation": {
                  const source = wsRef.current.chats.find(chat => chat.id === id && !chat.archived && !chat.temporary);
                  if (source) { setActiveId(source.id); setView(isIntelligenceThread(source.customPersonality) ? "code" : "chat"); }
                  break;
                }
                default: setView(destination);
              }
            }} />}
          {view === "scheduled" && <FleetPanel key="scheduled" mode="scheduled" ws={ws} setWs={setWs} initialAgentId={botDestinationId} activeChatId={activeId} onAskAdrian={(prompt) => { setDraft(prompt); setView("chat"); }} />}
          {view === "tools" && <FleetPanel browserActivity={<BrowserActivity owner={draftOwner} halted={ws.halted} scope="tools" />} mode="tools" ws={ws} setWs={setWs} onFailure={(message, retry, surface) => reportFailure(message, surface === "mcp" ? "mcp_tool_failed" : "open_page_failed", surface === "mcp" ? "mcp:tools" : "browser", retry)} />}
          {view === "build" && (
            <section className="page-shell">
              {workTarget.projectId && !ws.projects.some(project => project.id === workTarget.projectId && !project.archived && project.lifecycle !== "archived") ? (
                <div className="dense-card"><p role="status">This Work project is unavailable in the current workspace.</p><button type="button" className="min-h-11 underline" onClick={() => openWorkProject(null)}>Open general Work</button></div>
              ) : (
              <Suspense fallback={<p role="status" className="p-4">Opening Build…</p>}>
              <BuildWorkspace planningCatalog={tierCatalog} sharedTier={modelTier} projectId={workTarget.projectId} runId={workTarget.runId}
                onSpeak={(text) => { void speak(text, "", undefined, undefined, false, researchFreeOnly); }}
                workProjects={ws.projects.filter(project => !project.archived && project.lifecycle !== "archived").map(project => ({ id: project.id, name: project.name }))}
                onSelectProject={openWorkProject} onReturnResult={returnBuildResult} resolveWorkImages={resolveWorkImages} downloadWorkOriginal={downloadWorkOriginal} composer={{
                staged, images: pendingImages, message: error || notice, browserActivity,
                onFile: () => fileRef.current?.click(), onPhoto: () => imageInputRef.current?.click(), onCamera: () => setCameraOpen(true), onPlugins: browseComposerPlugins,
                replaceAttachments: (attachments) => { setStaged(attachments?.file ?? null); setPendingImages(attachments?.images ?? []); },
                removeFile: () => setStaged(null), removeImage: index => setPendingImages(current => current.filter((_, i) => i !== index)),
              }} operatorCommand={operator.executeWork} plannerRef={buildPlanner} enabledSkills={enabledSkills} freeOnly={researchFreeOnly} key={draftOwner ?? "signed-out"} ownerId={draftOwner ?? undefined} deviceQueueEnabled={Boolean(account && !account.isDevFallback)} onDiscuss={(text) => handToHumanCode(text, "From Build")} onOpenSourceChat={(id) => {
                const source = wsRef.current.chats.find(chat => chat.id === id && !chat.temporary);
                if (!source) { setNotice("This link points at a conversation that is no longer available."); return; }
                setActiveId(source.id);
                setView("chat");
              }} onResult={(text) => {
                const id = sessionStorage.getItem(`adrian-human-return.${draftOwner || "signed-out"}`);
                if (!id || !wsRef.current.chats.some((chat) => chat.id === id && isIntelligenceThread(chat.customPersonality))) { handToHumanCode(text, "Build result"); return; }
                sessionStorage.removeItem(`adrian-human-return.${draftOwner || "signed-out"}`);
                setWs((prev) => appendHumanResult(prev, id, "Build result", text || "Build finished. No output was reported."));
                setActiveId(id);
                setView("code");
                setNotice("Complete Build result added to the Intelligence thread on this device.");
              }} halted={ws.halted} recording={taskRecording} recordingSeconds={taskSeconds} onOpenSpeak={openSpeakStage} onToggleStop={() => { void toggleStop(); }} onStopRecording={() => void stopTaskRecording()} />
              </Suspense>
              )}
            </section>
          )}
          {view === "code" && (
            <HumanCodePanel
              ownerId={draftOwner}
              threads={ws.chats.filter((chat) => isIntelligenceThread(chat.customPersonality)).map((chat) => ({ id: chat.id, title: shownChatTitle(chat), temporary: chat.temporary, messages: chat.messages }))}
              activeId={activeId || ""}
              busy={busy}
              notice={notice}
              onNew={openHumanCode}
              onOpen={(id) => { setActiveId(id); setView("code"); }}
              onSend={(id, text, image) => sendHumanCode(id, text, image)}
              onBuild={(text) => { const issue = stageIntelligenceBuild(activeId || "", text, null); if (issue) setNotice(issue); }}
              halted={ws.halted}
            />
          )}
          {view === "research" && researchOwner === draftOwner && (
            <section className="page-shell">
              <div className="page-hero card-texture">
                <div className="flex items-center gap-3">
                  <img src="/brand/logo-mark.jpg" alt="" className="size-8 rounded-lg" />
                  <div>
                    <h2 className="font-display text-3xl font-bold">Research</h2>
                    <p className="text-sm text-muted">Search uses the configured server provider. Citations appear only when the search returns real links.</p>
                  </div>
                </div>
              </div>
              <div className="solid-form research-workbench mt-4">
                <nav className="workspace-tabs mb-3 flex flex-wrap gap-2" aria-label="Research page">
                  {([
                    ["search", "Ask"],
                    ["saved", "Saved"],
                    ["files", "Files"],
                  ] as const).map(([id, label]) => (
                    <button key={id} type="button" className="min-h-11 rounded-panel border px-3 text-sm" aria-pressed={researchBand === id} onClick={() => setResearchBand(id)}>{label}</button>
                  ))}
                </nav>
                <div hidden={researchBand !== "search"}>
                <label className="text-sm" htmlFor="research-question">Question</label>
                <textarea id="research-question" value={researchText} onChange={(event) => setResearchText(event.target.value)} placeholder="What do you want to research?" rows={3} className="input-glow mt-2 w-full rounded-panel border border-line bg-bg px-3 py-2 text-sm" />
                <label className="mt-2 flex flex-wrap items-center gap-2 text-sm">Research depth
                  <select className="min-h-11 max-w-full rounded-panel border border-line bg-bg px-3" value={researchDepth} disabled={researchPending} onChange={(event) => setResearchDepth(event.target.value as typeof researchDepth)}>
                    <option value="auto">Automatic</option><option value="quick">Quick · one search</option><option value="deep">Deep · up to three searches and eight source checks</option>
                  </select>
                </label>
                <p className="mt-2 text-sm text-muted">{researchFreeOnly ? "Free-only selection. No verified free search provider is available." : `Research provider: ${searchProvider}. Provider usage may be billed.`}</p>
                <button type="button" className="mt-3 min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink disabled:opacity-50" disabled={ws.halted || researchFreeOnly || searchProvider === "Unavailable" || searchProvider === "Checking search route" || researchPending || !researchText.trim()} onClick={() => void startResearch()}>
                  {researchPending ? "Searching…" : "Start research"}
                </button>
                {researchPending && <ResourceState phase="loading" title="Research in progress">Account storage is attempted for this dedicated research. Stopping the display does not assert that provider billing stopped.</ResourceState>}
                {researchPending && <button type="button" className="ml-2 min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => { setNotice(researchRunGuard.current.cancel()); researchFlight.current = false; setResearchPending(false); }}>Stop waiting</button>}
                {researchReportQuestion && <h3 className="mt-3 font-semibold">{researchReportQuestion}</h3>}
                {researchNote ? <div className="mt-3 flex flex-wrap items-start gap-2"><p className="min-w-0 flex-1 text-sm text-muted">{researchNote}</p><button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => { void speak(researchNote, "", undefined, undefined, false, researchFreeOnly); }}>Read aloud</button></div> : null}
                {researchCitations.length === 0 && !researchNote ? (
                  <section className="mind-research-empty-card text-sm" data-resource-state="empty">
                    <p className="font-semibold">No research report open</p>
                    <p className="text-muted">Reports and their sources appear after a search. Saved reports remain in the archive.</p>
                  </section>
                ) : null}
                {researchSteps?.some((step) => !step.ok) && (
                  <button type="button" disabled={researchPending || ws.halted || researchFreeOnly} className="min-h-11 text-sm text-accent" onClick={() => {
                    const report = researchHistory.find((item) => item.id === activeResearchId);
                    if (report) void startResearch(report.question, report);
                  }}>Retry missing searches</button>
                )}
                {researchHistory.filter((report) => report.id === activeResearchId).map((report) => <ResearchEvidence key={`${report.id}:${report.version}`} report={report} onChange={(next) => { if (!draftOwner) return; const saved = saveResearchReport(localStorage, draftOwner, researchHistory, next); setResearchHistory(saved.history); if (!saved.saved) setError(saved.error); }} />)}
                {researchCitations.length > 0 && (
                  <ul className="mt-3 space-y-2 text-sm">
                    {researchCitations.filter((item) => /^https?:\/\//i.test(item.url)).map((item) => (
                      <li key={item.url} className="dense-row">
                        <a className="text-accent underline" href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>
                      </li>
                    ))}
                  </ul>
                )}
                {researchCitations.length > 0 ? (
                  <button type="button" className="mt-3 min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => {
                    const report = researchHistory.find((item) => item.id === activeResearchId);
                    if (!report) { setError("Open a saved report before attaching its evidence."); return; }
                    const attachment = researchAttachment(report);
                    setDraftInScope(JSON.stringify([draftOwner, active?.id ?? "home", followupPrivate]), Boolean(draftOwner) && !followupPrivate, (prior) => (prior ? prior + "\n\n" : "") + `${attachment.text}\n\nFollow-up question: `);
                    setView("chat");
                    setNavOpen(false);
                  }}>Ask a follow-up in Chat</button>
                ) : null}
                {researchHistory.length > 0 && (
                  <div className="mt-4">
                    <p className="text-sm font-semibold">Recent reports</p>
                    <ul className="mt-2 space-y-2">
                      {researchHistory.slice(0, 8).map((report) => (
                        <li key={report.id}>
                          <button type="button" disabled={researchPending} className="min-h-11 text-left text-sm text-accent" onClick={() => { setActiveResearchId(report.id); setResearchText(report.question); setResearchReportQuestion(report.question); setResearchNote(report.summary); setResearchCitations(report.citations); setResearchSteps(report.steps); setResearchBand("search"); }}>
                            {report.question} · {report.citations.length} sources
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                </div>
              </div>
              <div className="mt-4" hidden={researchBand !== "saved"}>
                <h3 className="font-semibold">Browser research copies · {researchHistory.length}</h3>
                {researchBand === "saved" && <ResearchLibrary key={draftOwner ?? "signed-out"} ownerKey={draftOwner} accessToken={getBearerToken()} onOpen={(item) => {
                  if (!draftOwner || turnOwner.current !== draftOwner) return;
                  // Reopening an account revision creates or reuses an explicitly browser-local copy.
                  // It never overwrites an independently edited local report.
                  const existing = researchHistory.find(row => row.accountReceipt?.reportId === item.reportId && row.accountReceipt.revision === item.revision);
                  const report: ResearchReport = existing ?? { ...makeResearchReport(item.question, item.result), id: crypto.randomUUID(), projectId: item.projectId, accountReceipt: { reportId: item.reportId, revision: item.revision } };
                  const saved = saveResearchReport(localStorage, draftOwner, researchHistory, report);
                  setResearchHistory(saved.history); if (!saved.saved) setError(saved.error);
                  setActiveResearchId(report.id); setResearchText(report.question); setResearchReportQuestion(report.question); setResearchNote(report.summary); setResearchCitations(report.citations); setResearchSteps(report.steps); setResearchBand("search");
                }} />}
                <ul className="my-3 space-y-2">{researchHistory.map((report) => <li key={report.id}><button type="button" className="min-h-11 text-left text-sm text-accent" onClick={() => { setActiveResearchId(report.id); setResearchText(report.question); setResearchReportQuestion(report.question); setResearchNote(report.summary); setResearchCitations(report.citations); setResearchSteps(report.steps); setResearchBand("search"); }}>{report.question} · version {report.version} · {stamp(report.at)}</button></li>)}</ul>
                <ResearchPanel workspace={ws} onUse={setResearchText} start="saved" />
              </div>
              <div className="mt-4" hidden={researchBand !== "files"}>
                <ReaPanel
                  title="File inspection"
                  lead="REA inspect-artifact runs on text you stage. Web pages are not fetched."
                  report={reaReport}
                  busy={reaBusy}
                  onCheck={() => void checkRea()}
                  onInspect={staged ? () => void inspectWithRea(staged, "research") : null}
                />
              </div>
            </section>
          )}
          {view === "voice" ? <VoiceCloningStudioPage onBack={() => { setView("command"); setNavOpen(false); }} /> : null}
          <section className={view === "skills" ? "page-shell space-y-4" : "hidden"}>
              <div className="page-hero">
                <div className="flex items-center gap-3">
                  <img src="/brand/marks/skills.png" alt="" className="size-8 rounded-lg" />
                  <div>
                    <h2 className="font-display text-3xl font-bold">Skills</h2>
                    <p className="text-sm text-muted">Read tools show their current permission state. Approved instructions guide future chat or Build turns; service connections have separate workflows.</p>
                  </div>
                </div>
                <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" data-testid="skill-refresh" data-asked-permission="false" onClick={() => setSkillRefreshNonce((n) => n + 1)}>Refresh</button>
              </div>
              <p role="status" className="text-sm text-muted" data-testid="skill-refresh-status">{skillInventoryStatus}</p>
              <SkillForgePanel ownerId={account?.id ?? null} />
              <LocalSkillsTools chats={account && view === "skills" ? ws.chats : []} skills={visibleSkillCatalog} enabledSkills={Object.fromEntries(visibleSkillCatalog.map((skill) => [skill.id, skill.kind !== "not-installed" && enabledSkills[skill.id] !== false]))} ownerKey={account?.id ?? null} accessToken={getBearerToken()} agents={ws.agents.map((agent) => ({ id: agent.id, name: agent.name }))} skillSources={ws.skillSources ?? []} onSkillSourcesChange={(next) => setWs((prev) => ({ ...prev, skillSources: next }))} />
              <input value={skillQuery} onChange={(event) => setSkillQuery(event.target.value)} placeholder="Search skills" aria-label="Search skills" className="min-h-11 w-full rounded-panel border border-line bg-surface px-3 text-sm" />
              <nav className="flex flex-wrap gap-2" aria-label="Skill groups">
                {([
                  ["device", "On this device"],
                  ["installed", "Installed"],
                  ["missing", "Not installed"],
                ] as const).map(([id, label]) => (
                  <button key={id} type="button" className={`min-h-11 rounded-panel border px-3 text-sm ${skillBand === id ? "border-accent bg-accent text-accent-ink" : "border-line"}`} aria-pressed={skillBand === id} onClick={() => setSkillBand(id)}>{label}</button>
                ))}
              </nav>
              {skillBand === "installed" && <details className="rounded-panel border border-line p-3" open={skillQuery.trim() ? true : undefined}>
                <summary>Server instruction sets ({skillInventory.length})</summary>
                <ul className="mt-2">{skillInventory.filter((name) => name.toLowerCase().includes(skillQuery.trim().toLowerCase())).map((name) => <li key={name}>{name}</li>)}</ul>
              </details>}
              <div id="owner-skills">
                {visibleSkills.map((skill) => {
                  const required = skill.id === "adrian-os-builder";
                  const on = required || enabledSkills[skill.id] !== false;
                  const readiness = skillReadiness(skill, on, ws);
                  return (
                    <article key={skill.id} className="skill-card">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <img src={productMark(SKILL_MARK[skill.id] ?? "skills")} alt="" className="size-8 shrink-0 rounded-lg object-contain" style={markTile(productMark(SKILL_MARK[skill.id] ?? "skills"))} />
                          <h3 className="font-semibold">{skill.name}</h3>
                        </div>
                        <span className="rounded-full border border-line px-2 py-0.5 text-xs text-muted">{readiness.label}</span>
                      </div>
                      <p className="mt-2 text-sm">{skill.description}</p>
                      <p className="mt-1 text-sm text-muted">{readiness.detail}</p>
                      {skill.tool === "search_notes" && <label className="mt-2 block text-sm">Words to find<input value={skillNoteQuery} onChange={(event) => setSkillNoteQuery(event.target.value)} className="mt-1 block min-h-11 w-full rounded-panel border border-line bg-bg px-3" /></label>}
                      <div className="mt-3 flex gap-2">
                        {skill.kind !== "not-installed" && !required ? (
                          <button
                            type="button"
                            className="min-h-11 rounded-panel border border-line px-3 text-sm"
                            onClick={() => {
                              const next = { ...enabledSkills, [skill.id]: !on };
                              setEnabledSkills(next);
                              try {
                                preferenceStorage.setItem("amcos.skills.v1", JSON.stringify(next));
                                setSkillStorageError("");
                              } catch {
                                setSkillStorageError("Skill setting changed in this tab but could not be saved to browser storage.");
                              }
                            }}
                          >
                            {on ? "Turn off" : "Turn on"}
                          </button>
                        ) : null}
                        {skill.kind !== "not-installed" && <button
                          type="button"
                          disabled={!readiness.available || (skill.tool === "search_notes" && !skillNoteQuery.trim())}
                          className="min-h-11 rounded-panel bg-accent px-3 text-sm font-semibold text-accent-ink"
                          onClick={() => {
                            const result = runSkill(ws, skill, on, skillNoteQuery);
                            setSkillResult({ id: skill.id, text: result.text, receipt: result.receipt });
                          }}
                        >
                          {!skill.tool ? "View instructions" : "Run read tool"}
                        </button>}
                        {skill.id === "notion" && <button type="button" className="min-h-11 text-sm text-accent" onClick={() => setView("connected")}>Open connections</button>}
                      </div>
                      {skillResult?.id === skill.id && <div role="status" className="mt-2 whitespace-pre-wrap break-words rounded-panel border border-line p-3 text-sm"><p>{skillResult.text}</p><p className="mt-2 text-xs text-muted">Receipt · {skillResult.receipt.skillId} v{skillResult.receipt.version} · {skillResult.receipt.stage.replaceAll("_", " ")} · tool executed: {skillResult.receipt.stage === "tool_executed" ? skillResult.receipt.tool : "none"}. Task output remains unverified.</p></div>}
                    </article>
                  );
                })}
                {visibleSkills.length === 0 && !(skillBand === "installed" && skillInventory.some((name) => name.toLowerCase().includes(skillQuery.trim().toLowerCase()))) && <p className="rounded-panel border border-line p-4 text-sm text-muted">No skills match “{skillQuery.trim()}” in this group.</p>}
              </div>
              {skillStorageError && <p className="rounded-panel border border-danger/40 p-3 text-sm text-danger" role="alert">{skillStorageError}</p>}
              {notice && <p className="voice-copy rounded-panel border border-line bg-surface px-3 py-2 text-sm text-muted">{presentVoiceCopy(notice)}</p>}

          </section>
          {view === "files" && (
            <section className="page-shell">
              <div className="page-hero mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <img src="/brand/marks/library.png" alt="" loading="eager" decoding="async" className="size-8 rounded-lg" />
                  <div>
                    <h2 className="font-display text-3xl font-bold">Library</h2>
                  <p className="text-sm text-muted">Read saved text, Markdown, CSV, JSON, and text extracted from PDFs.</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink" onClick={() => fileRef.current?.click()}>Upload file</button>
                  {driveConnected ? <button type="button" className="min-h-11 rounded-panel border border-line px-4 text-sm" onClick={() => openCloudPicker("library")}>Browse Drive</button> : null}
                </div>
              </div>
              <div id="owner-library">
                {error && <p role="alert" className="mb-2 text-sm text-danger">{error}</p>}
                {notice && <p role="status" className="mb-2 text-sm text-muted">{notice}</p>}
                <nav className="workspace-tabs mb-3 flex flex-wrap gap-2" aria-label="Library groups">
                  {([
                    ["files", "Files"],
                    ["preview", "Preview"],
                    ["media", "Media"],
                  ] as const).map(([id, label]) => (
                    <button key={id} type="button" className="min-h-11 rounded-panel border px-3 text-sm" aria-pressed={libraryBand === id} onClick={() => setLibraryBand(id)}>{label}</button>
                  ))}
                </nav>
                <aside className="library-list text-sm" hidden={libraryBand !== "files"}>
                  <p className="font-semibold">Text copies</p>
                  <p className="mt-2 text-xs text-muted">Read the saved text. Keep the original file for its full contents.</p>
                  <ul className="library-text-copies mt-3">
                    {libraryProjectId && <li className="flex flex-wrap items-center gap-3"><span>Project: {ws.projects.find((project) => project.id === libraryProjectId)?.name ?? "Unnamed project"}</span><button type="button" onClick={() => setLibraryProjectId(null)} className="min-h-11 text-accent">All files</button></li>}
                    {!ws.files.some((file) => !libraryProjectId || file.projectId === libraryProjectId) && (
                      <li className="empty-state py-6">
                        <img src="/empty/empty-folder.svg" alt="" />
                        <p className="text-muted">No files yet — upload a PDF, Markdown, CSV, or JSON to read it here.</p>
                      </li>
                    )}
                    {ws.files.filter((file) => !libraryProjectId || file.projectId === libraryProjectId).map((file) => (
                      <li key={file.id}>
                        <button type="button" aria-label={file.name} onClick={() => { setOpenFileId(file.id); setLibraryBand("preview"); }} className="library-file min-h-11 w-full text-left">
                          <FileText aria-hidden="true" className="library-file-icon" />
                          <span><strong>{file.name}</strong><small>{formatBytes(file.bytes)} · {stamp(file.createdAt)}</small></span>
                          <span className="library-file-arrow" aria-hidden="true">›</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </aside>
                <div className="dense-card p-4 text-sm" hidden={libraryBand !== "preview"}>
                  {!ws.files.find((file) => file.id === openFileId && (!libraryProjectId || file.projectId === libraryProjectId)) && (
                    <div className="empty-state">
                      <img src="/empty/empty-folder.svg" alt="" />
                      <p className="font-semibold">Select a file</p>
                      <p className="text-muted">Upload a file, or choose a saved text copy in Files.</p>
                    </div>
                  )}
                  {ws.files.filter((file) => file.id === openFileId && (!libraryProjectId || file.projectId === libraryProjectId)).map((file) => (
                    <div key={file.id}>
                      <p className="font-semibold [overflow-wrap:anywhere]">{file.name}</p>
                      {file.partial && <p className="text-sm text-muted">Partial text copy. Keep the original for the full contents.</p>}
                      <p className="text-xs text-muted">{formatBytes(file.bytes)} · {stamp(file.createdAt)} · {describeFile(file.name, file.text).summary}</p>
                      <LibraryDocumentPreview file={file} ownerId={draftOwner || ""} projects={ws.projects} onOpenSource={(id) => { setActiveId(id); setView("chat"); }} onChange={(next, expectedVersion) => { const changed = updateLibraryDocument(wsRef.current, next, expectedVersion); if (!changed.ok) setError(changed.error); else setWs(changed.workspace); }} />
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => void inspectWithRea({ name: file.name, text: file.text }, "research")}>Inspect text with REA</button>
                        <button
                          type="button"
                          className="min-h-11 rounded-panel border border-line px-3"
                          onClick={() =>
                            requestProtected("delete", `delete-file:${file.id}`, `Delete “${file.name}”`, "The text copy in this browser is removed.", "Approve delete", () => {
                              setOpenFileId(null);
                              setWs((prev) => pushAudit({ ...prev, files: prev.files.filter((item) => item.id !== file.id) }, "delete_file", file.id, "approved"));
                            })
                          }
                        >
                          Delete
                        </button>
                      </div>
                      <p className="mt-3 text-xs text-muted">REA inspect-artifact often rejects plain text. A failure stays a failure. It is not marked inspected.</p>
                    </div>
                  ))}
                </div>
                <div className="dense-card p-4 text-sm" hidden={libraryBand !== "media"} data-testid="library-media">
                  {draftOwner && libraryBand === "media" ? (
                    <GeneratedArtifactWorkspace ownerId={draftOwner} workspace={ws} onOpenChat={(id, messageId) => { setActiveId(id); setView("chat"); setCardFocus(messageId ? { id: `message-${messageId}` } : null); }} onEditImage={(source) => { void openImagineEditor(source.blobId || source.dataUrl, source.chatId); }} onSaveArtifact={(file) => { const saved = saveGeneratedArtifact(wsRef.current, file); if (saved.ok) setWs(saved.workspace); return saved; }} />
                  ) : (
                    <div className="mind-media-empty-card">
                      <p className="font-semibold">No media uploaded yet</p>
                      <p className="text-xs text-muted">Supported formats: PNG, JPEG, WebP, SVG, and generated images stored locally.</p>
                      <button type="button" className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink" onClick={() => fileRef.current?.click()}>Upload file</button>
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}
          {view === "integrations" && (
            <section className="page-shell">
              <div className="page-hero">
                <div className="flex items-center gap-3">
                  <img src="/brand/marks/integrations.png" alt="" className="size-8 rounded-lg" />
                  <div>
                    <h2 className="font-display text-3xl font-bold">Integrations</h2>
                    <p className="text-xs text-muted">Connections for the current account. Saved credentials and authorization are shown separately from a successful feature call. Provider status checked {stamp(checkedAt) || "when available"}.</p>
                  </div>
                </div>
              </div>
              <div id="owner-integrations" className="mt-4">
                <ServiceBoard onChooseRemote={chooseDirectoryRemote} key={`integrations:${draftOwner ?? "guest"}`}
                  grokConfigured={grokConfigured}
                  providers={customAiProviders}
                  savedMcp={mcpSavedListState.status === "ready" ? mcpServers : []}
                  notion={notion}
                  mcp={mcpBoard}
                  onSetup={setNotice}
                  onOpenConnect={(name) => {
                    setView("connected");
                    setCardFocus({ id: name === "Notion" ? "connection-notion" : name === "MCP" ? "owner-mcp-connect" : "owner-api-connect" });
                    window.setTimeout(() => window.dispatchEvent(new CustomEvent("adrian-open-connect", { detail: { name } })), 100);
                  }}
                />
                <p className="mt-4 rounded-panel border border-line p-3 text-sm">Workspace storage: {databasePill}. {databaseDetail}</p>
                <details className="mt-4 rounded-panel border border-line p-3">
                  <summary className="cursor-pointer text-sm font-semibold">Feature shortcuts</summary>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{CAPABILITIES.filter((item) => CAPABILITY_PAGE[item.id]).map((item) => (
                    <button key={item.id} type="button" className="flex min-h-11 items-center gap-2 rounded-panel border border-line px-3 text-left text-sm" onClick={() => openCapability(item.id, setView, setSettingsPane)}>
                      <img src={productMark(CAPABILITY_MARK[item.id] ?? "integrations")} alt="" className="size-6 object-contain" style={markTile(productMark(CAPABILITY_MARK[item.id] ?? "integrations"))} />{item.name}
                    </button>
                  ))}</div>
                </details>
              </div>
            </section>
          )}
          {view === "activity" && (
            <section className="page-shell">
              <div className="page-hero">
                <div className="flex items-center gap-3">
                  <img src="/brand/marks/activity.png" alt="" className="size-8 rounded-lg" />
                  <div>
                    <h2 className="font-display text-3xl font-bold">Activity</h2>
                    <p className="text-sm text-muted">Recent workspace activity · up to 200 recorded events</p>
                  </div>
                </div>
              </div>
              {imageAllowance && <p className="mt-3 text-sm">Imagine allowance: {imageAllowance.remaining} of {imageAllowance.dailyCap} images remaining. Resets at {new Date(imageAllowance.resetAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} local time (midnight UTC). {imageAllowance.unconfirmed > 0 && `${imageAllowance.unconfirmed} reserved with provider outcome unconfirmed.`}</p>}
              {allowanceError && <p role="status" className="mt-3 text-sm">Image allowance unavailable. {allowanceError}</p>}
              {ws.usage.length > 0 && <details className="mt-3 rounded-panel border border-line p-3">
                <summary>Recent model usage · up to 200 replies</summary>
                <ul>{ws.usage.map((entry) => <li key={entry.id} className="mt-2 break-words text-sm">
                  {stamp(entry.at)} · {entry.provider || "Provider unreported"} · {entry.model}
                  {entry.requestedModel && entry.requestedModel !== entry.model && <> · Requested {entry.requestedModel}</>}
                  <div>Input tokens: {entry.promptTokens ?? "unknown"} · Output tokens: {entry.completionTokens ?? "unknown"}</div>
                  {entry.requestId && <div>Request: {entry.requestId}</div>}
                </li>)}</ul>
              </details>}
              <input value={activityQuery} onChange={(event) => setActivityQuery(event.target.value)} placeholder="Filter activity" className="input-glow mt-4 min-h-11 w-full rounded-panel border border-line bg-surface/80 px-3 text-sm" aria-label="Filter activity" />
              <ul className="mt-4 space-y-2">
                {ws.audit.length === 0 && (
                  <li className="empty-state">
                    <img src="/empty/empty-activity.svg" alt="" />
                    <p className="font-semibold">No events yet</p>
                    <p className="text-sm text-muted">Actions you take will appear here.</p>
                  </li>
                )}
                {ws.audit.filter((entry) => `${humanAction(entry.action)} ${entry.result} ${entry.target}`.toLowerCase().includes(activityQuery.trim().toLowerCase())).length === 0 && ws.audit.length > 0 && (
                  <li className="text-sm text-muted">No events match that filter.</li>
                )}
                {ws.audit.filter((entry) => `${humanAction(entry.action)} ${entry.result} ${entry.target}`.toLowerCase().includes(activityQuery.trim().toLowerCase())).map((entry) => (
                  <li
                    key={entry.id}
                    id={`audit-${entry.id}`}
                    className={`dense-card dense-row flex-wrap justify-between text-sm ${focusAuditId === entry.id ? "border-danger bg-danger/10" : ""}`}
                  >
                    <div>
                      <p className="font-semibold">{humanAction(entry.action)}</p>
                      <p className="break-words text-muted">{entry.result}</p>
                      {entry.target && <p className="break-all text-xs text-muted">Reference: {entry.target}</p>}
                    </div>
                    <p className="text-xs text-muted">{stamp(entry.at)}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {view === "help" && (
            <section className="page-shell mx-auto w-full max-w-none space-y-4">
              <div className="page-hero">
                <div className="flex items-center gap-3">
                  <img src="/brand/marks/help.png" alt="" className="size-8 rounded-lg" />
                  <div>
                    <h2 className="font-display text-3xl font-bold">Help center</h2>
                    <p className="text-sm text-muted">Find a guide, manage privacy, or report an issue.</p>
                  </div>
                </div>
              </div>
              <input
                value={helpQuery}
                onChange={(event) => setHelpQuery(event.target.value)}
                placeholder="Search help"
                aria-label="Search help"
                className="input-glow min-h-11 w-full rounded-panel border border-line bg-surface/80 px-3 text-sm"
              />
              <HelpResources query={helpQuery} privacy={() => { setSettingsPane("data"); setView("settings"); }} keyboard={() => { setSettingsPane("keyboard"); setView("settings"); }} />
              <div id="owner-help" className="adrian-layer grid gap-2">
                {helpQuery.trim() && <button type="button" className="mb-2 min-h-11 text-sm text-accent" onClick={() => setHelpQuery("")}>Clear search</button>}
                {(() => {
                  const topics = [
                  { id: "keys", label: "Copy a saved API key", detail: "Copy my key, token, or credential. Owner key copying is available on the local device.", mark: "/brand/marks/keys.png", open: () => { setSettingsPane("keys"); setView("settings"); } },
                  { id: "chat", label: "Send a chat", detail: "Type in the field and press Enter, or press the blue button. An empty field opens Speak.", mark: "/brand/marks/chat.png", open: () => setView("command") },
                  { id: "speak", label: "Speak", detail: "Opens the call screen with camera, screen share, mute, and end.", mark: "/brand/marks/speak.png", open: openSpeakStage },
                  { id: "settings", label: "Settings", detail: "Theme, voice, connections, and the pages that stay off the short sidebar.", mark: "/brand/marks/settings.png", open: () => setView("settings") },
                  { id: "plugins", label: "Plugins", detail: "Catalog and connection marks. Opening a row does not connect the service.", mark: "/brand/marks/plugins.png", open: () => setView("connected") },
                  { id: "library", label: "Library", detail: "Text copies in this browser. Upload text or open a file you already attached.", mark: "/brand/marks/library.png", open: () => setView("files") },
                  { id: "projects", label: "Projects", detail: "Records on this device. Open chats or notes from a project card.", mark: "/brand/marks/projects.png", open: () => setView("projects") },
                  { id: "scheduled", label: "Scheduled", detail: "Review scheduled jobs, their approval, and the latest worker receipt.", mark: "/brand/marks/scheduled.png", open: () => setView("scheduled") },
                  { id: "build", label: "Build", detail: "Adrian Build workspace. A task edits files only when a hosted worker is configured or a paired computer is connected.", mark: "/brand/marks/build.png", open: () => setView("build") },
                  { id: "explore", label: "Explore", detail: "Filter local templates, save one, then open it in Chat.", mark: "/brand/marks/explore.png", open: () => window.location.assign("/explore") },
                  { id: "dashboard", label: "Dashboard", detail: "Opens the workspace map inside this app.", mark: "/brand/marks/activity.png", open: () => setView("dashboard") },
                  { id: "research-website", label: "Research website", detail: "Opens the free-first research website.", mark: "/brand/marks/research.png", open: () => window.location.assign("/research") },
                  { id: "social", label: "Adrian Social", detail: "Open accounts, drafts, and service controls.", mark: "/apps/social/assets/mark.jpg", open: openSocial },
                  { id: "gpt-wrapper", label: "GPT wrapper", detail: "Check the signed-in browser bridge and its reported model.", mark: "/brand/marks/gpt-wrapper.svg", open: () => window.location.assign("/gpt-wrapper") },
                  ].filter((item) => helpQuery.toLowerCase().trim().split(/\s+/).every((word) => `${item.label} ${item.detail}`.toLowerCase().includes(word)));
                  if (topics.length === 0) return <p className="mt-2 text-sm text-muted" role="status">No matching workspace guides.</p>;
                  return topics.map((item) => (
                  <button key={item.id} type="button" className="adrian-row flex min-h-14 w-full items-center gap-3 rounded-2xl border border-line px-3 text-left text-sm" onClick={() => { item.open(); setNavOpen(false); }}>

                    <img src={item.mark} alt="" width={28} height={28} className="size-7 rounded-lg" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{item.label}</span>
                      <span className="block text-xs text-muted">{item.detail}</span>
                    </span>
                    <span className="text-muted" aria-hidden="true">›</span>
                  </button>
                  ));
                })()}
              </div>
            </section>
          )}

          {view === "settings" && (
            <section className="page-shell intelligence-main mx-auto w-full max-w-none">
              <div className="page-hero">
                <div className="flex items-center gap-3">
                  <img src="/brand/marks/settings.png" alt="" loading="eager" decoding="async" className="size-8 rounded-lg" />
                  <div>
                    <h2 id="settings-heading" tabIndex={-1} className="font-display text-3xl font-bold">Settings</h2>
                    <p className="text-sm text-muted">Manage this account, browser preferences and connected services.</p>
                  </div>
                </div>
              </div>
              {interfaceSettings.saveError && <p role="alert">{interfaceSettings.saveError}</p>}
              <nav className="intelligence-main space-y-3" aria-label="Settings sections" hidden={settingsPane !== null}>
                <div className="mind-settings-quick-pills" role="group" aria-label="Quick settings">
                  <button
                    type="button"
                    className="mind-settings-pill"
                    onClick={() => setTheme(theme === "dark" ? "light" : theme === "light" ? "system" : "dark")}
                  >
                    <span>Theme: {theme === "dark" ? "Dark" : theme === "light" ? "Light" : "System"}</span>
                  </button>
                  <span className="mind-settings-pill">Persistent: On</span>
                  <button
                    type="button"
                    className="mind-settings-pill"
                    aria-pressed={motionPillMode === "reduced"}
                    onClick={() => {
                      const next = motionPillMode === "reduced" ? "smooth" : "reduced";
                      setMotionPillMode(next);
                      document.documentElement.setAttribute("data-motion", next);
                    }}
                  >
                    <span>Motion: {motionPillMode === "reduced" ? "Reduced" : "Smooth"}</span>
                  </button>
                  {!account ? (
                    <button
                      type="button"
                      className="mind-settings-pill mind-settings-pill--accent"
                      onClick={() => window.location.assign("/login?next=" + encodeURIComponent(loginReturnPath()))}
                    >
                      <span>Sign in</span>
                    </button>
                  ) : null}
                </div>
                <input type="search" className="input-glow min-h-11 w-full rounded-panel border border-line bg-surface px-3 text-sm" aria-label="Search settings" placeholder="Search settings" value={settingsQuery} onChange={event => setSettingsQuery(event.target.value)} />
                {([
                  { group: "Account", items: [
                    ...(account ? [["profile", "Profile and usage", "Activity, showcase and token history", () => setSettingsPane("profile")]] as const : []),
                    ...(account ? [
                      ["sessions", "Sessions and security", "Check this sign-in and revoke another device session", () => setSettingsPane("sessions")],
                      ["usage", "Provider usage and spending", "Token receipts, request limits and usage safeguards", () => setSettingsPane("usage")],
                    ] as const : []),
                      ["resources", "Resource policy", "Control pre-dispatch provider calls, concurrency, tokens and cost estimates", () => setSettingsPane("resources")],
                    ...(!account ? [
                      ["sign-in", "Sign in", "Open your workspace", () => window.location.assign("/login?next=" + encodeURIComponent(loginReturnPath()))],
                      ["sign-up", "Sign up", "Owner email only", () => window.location.assign("/login?mode=sign-up&next=" + encodeURIComponent(loginReturnPath()))],
                    ] as const : []),
                    ["keys", "Safe keys", "Open a saved key and copy it", () => setSettingsPane("keys")],
                    ["data", "Data", "What stays in this browser", () => setSettingsPane("data")],
                    ["safety", "Safety", "Stops and confirmations", () => setSettingsPane("safety")],
                  ]},
                  { group: "Preferences", items: [
                    ["general", "Appearance", "Dark, light, motion, or follow this device", () => setSettingsPane("general")],
                    ["keyboard", "Keyboard", "Search, edit and clear shortcuts and choose how Enter sends messages", () => setSettingsPane("keyboard")],
                    ["bits", "Chat Bits", "Choose and deploy your pet companion", () => setSettingsPane("bits")],
                    ["browser", "Cloud browser", "Website permissions and browser data", () => setSettingsPane("browser")],
                    ["voice", "Voice", "Speak voice and pace", () => setSettingsPane("voice")],
                    ["notifications", "Notifications", "Inbox, browser alerts, email, and quiet hours", () => setSettingsPane("notifications")],
                  ]},
                  { group: "Personalization", items: [
                    ["personalization", "Personalization", "Default style for new conversations", () => setSettingsPane("personalization")],
                  ]},
                  { group: "Data & Privacy", items: [
                    ["archive", "Archived chats", "Review archived conversations and restore a thread", () => setSettingsPane("archived")],
                    ["storage", "Storage", "See file and image usage", () => setSettingsPane("storage")],
                    ["controls", "Data controls", "Export, import, retention and deletion", () => setSettingsPane("data")],
                  ]},
                  { group: "Connections", items: [
                    ["plugins", "Plugins", "Connected services and Build links", () => { setView("connected"); setNavOpen(false); }],
                    ["connections", "Intelligence & models", "Providers, grouped models, routes and API keys", () => setSettingsPane("connections")],
                  ]},
                  { group: "System", items: [
                    ["integrations", "Integrations", "What each provider can do", () => { setView("integrations"); setNavOpen(false); }],
                    ["scheduled", "Scheduled", "Jobs that wait for a time", () => { setView("scheduled"); setNavOpen(false); }],
                    ["tools", "Tools", "What this app can call", () => { setView("tools"); setNavOpen(false); }],
                    ["skills", "Skills", "Installed abilities", () => { setView("skills"); setNavOpen(false); }],
                    ["voice", "Voice clone", "Authorized profiles. Not Speak and not dictation.", () => { setView("voice"); setNavOpen(false); }],
                    ["memory", "Memory", "Notes you chose to keep", () => { setView("memory"); setNavOpen(false); }],
                    ["activity", "Activity", "What this device recorded", () => { setView("activity"); setNavOpen(false); }],
                    ["help", "Help", "How the controls behave", () => { setView("help"); setNavOpen(false); }],
                  ]},
                ] as const).filter((section) => !hiddenSettings.includes(section.group)).map(section => ({ ...section, items: section.items.filter(([,label,detail]) => settingsQuery.toLowerCase().trim().split(/\s+/).every(word => (section.group + " " + label + " " + detail).toLowerCase().includes(word))) })).filter(section => section.items.length).map((section) => (
                  <section key={section.group} className="adrian-layer intelligence-group" aria-label={section.group}>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <h3 className="min-w-0">{section.group}</h3>
                      <ActionsButton label={`${section.group} section`} onOpen={() => setSettingsMenu(section.group)} />
                    </div>
                    {section.group === "Account" && account && <div className="mb-2 rounded-panel bg-surface-2 p-3"><UserButton /></div>}
                    <div className="settings-index">
                    {section.items.map(([id, label, detail, open]) => (
                      <button key={id} type="button" className="adrian-row" onClick={open}>
                        <span>
                          <strong>{label}</strong>
                          <small>{detail}</small>
                        </span>
                      </button>
                    ))}
                    </div>
                  </section>
                ))}
                {settingsQuery && <p className="settings-search-empty text-sm text-muted">No settings match “{settingsQuery}”.</p>}
                {hiddenSettings.length > 0 && (
                  <section className="adrian-layer intelligence-group" aria-label="Hidden sections">
                    <h3>Hidden sections</h3>
                    <div className="grid gap-2">
                      {hiddenSettings.map((name) => (
                        <button key={name} type="button" className="adrian-row min-h-11 rounded-2xl border border-line px-3 text-left text-sm" onClick={() => rememberHiddenSettings(restoreSection(hiddenSettings, name))}>Restore {name}</button>
                      ))}
                    </div>
                  </section>
                )}
              </nav>
              {settingsMenu && (
                <ActionOverlay label={`Actions for ${settingsMenu} section`} title={settingsMenu} onClose={() => setSettingsMenu(null)}>
                  <button type="button" className="flex min-h-11 w-full items-center rounded-2xl px-3 text-left text-sm" onClick={() => { rememberHiddenSettings(hideSection(hiddenSettings, settingsMenu)); setSettingsMenu(null); }}>Hide section</button>
                </ActionOverlay>
              )}
              {settingsPane && (
                <button type="button" className="mind-back-settings-btn" onClick={() => setSettingsPane(null)}>
                  <span aria-hidden="true">←</span>
                  <span>Back to Settings</span>
                </button>
              )}
              {settingsPane === "keyboard" && <KeyboardSettings {...interfaceSettings}/>}
              {settingsPane === "bits" && <div ref={setBitsPanel}/>}
              {settingsPane === "sessions" && (account ? <SessionCenter key={account.id} /> : <Link to="/login" search={{ next: loginReturnPath() }}>Sign in to check sessions</Link>)}
              {settingsPane === "usage" && (account ? <SpendingControls ownerId={account.id} usage={ws.usage} /> : <Link to="/login" search={{ next: loginReturnPath() }}>Sign in to check usage</Link>)}
              {settingsPane === "archived" && <ArchiveSettings chats={ws.chats} ready={ready} onRestore={(id)=>runConversationAction("archive",[id])}/>}
              {settingsPane === "resources" && <ResourceSettings key={account?.id ?? "signed-out"} ownerKey={account && !account.isDevFallback ? account.id : null} accessToken={getBearerToken()} />}
              {settingsPane === "storage" && <StorageSettings ws={ws} ready={ready} onOpen={(kind)=>{setLibraryBand(kind);setLibraryProjectId(null);setView("files");}}/>}
              {settingsPane === "general" && <><DefaultLandingPageSettings {...interfaceSettings}/><AppearanceSettings {...interfaceSettings} light={theme==="light" || (theme==="system" && typeof window!=="undefined" && window.matchMedia("(prefers-color-scheme: light)").matches)}/><div className="settings-card rounded-panel p-4"><SendKey {...interfaceSettings}/></div></>}
              {settingsPane === "profile" && account && <WorkspaceProfile key={account.id} account={account} workspace={ws} accountPhoto={profilePhoto} defaultPersonalityId={defaultPersonalityId} onDefaultPersonalityChange={setDefaultPersonalityId} onOpenGeneralSettings={() => { setSettingsPane("general"); setView("settings"); }} onBuild={() => setView("build")} />}
              {settingsPane === "personalization" && <label className="settings-card grid gap-2 rounded-panel p-4 text-sm">
                Default style for new conversations
                <select value={defaultPersonalityId} onChange={(event) => setDefaultPersonalityId(resolvePersonalityId(event.target.value))} className="min-h-11 rounded-panel border border-line bg-surface px-3">
                  {CONVERSATIONAL_PERSONALITIES.map((profile) => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
                </select>
              </label>}
              {settingsPane === "personalization" && <><ModeInstructionsSettings key={draftOwner ?? "guest"} /><AccessibilitySettings onChange={applyAccessibility} /></>}
              {settingsPane === "safety" && <ToolPermissionSettings workspace={ws} onChange={setWs} halted={ws.halted} ownerId={draftOwner ?? "guest"} onToggleStop={() => void toggleStop()} />}
              {settingsPane === "browser" && <CloudBrowserSettings key={draftOwner ?? "signed-out"} owner={draftOwner} halted={ws.halted} />}
              {settingsPane === "notifications" && <div className="space-y-3">
                <InboxNotificationSettings preferences={notificationPreferences} change={changeNotificationPreferences} browser={browserNotices} />
                <BackgroundNotifications key={account?.id ?? ""} owner={account?.isDevFallback ? null : account?.id ?? null}
                  storage={preferenceStorage} preferences={notificationPreferences} />
              </div>}
              <div id="settings-general" hidden={settingsPane !== "general"} className="settings-card card-texture rounded-panel p-4 text-sm">
                <div className="settings-row">
                  <div>
                    <p className="font-semibold">Appearance</p>
                    <p className="text-muted">Dark, light, or follow this device. Saved in this browser only.</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {(["dark", "light", "system"] as const).map((choice) => {
                      const label = choice === "dark" ? "Dark" : choice === "light" ? "Light" : "System";
                      return (
                      <button key={choice} type="button" aria-pressed={theme === choice} className={`min-h-11 rounded-panel border px-3 ${theme === choice ? "border-accent bg-accent text-accent-ink tile-active" : "border-line"}`} onClick={() => setTheme(choice)}>
                        {theme === choice && <span aria-hidden="true">✓ </span>}{label}
                      </button>
                    );})}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="settings-reset-appearance"
                  className="mt-3 min-h-11 rounded-panel border border-line px-3 text-sm"
                  onClick={() => {
                    setTheme("dark");
                    setNotice("Theme reset to Dark.");
                  }}
                >
                  Reset theme
                </button>
                <p data-testid="settings-reset-appearance-status" className="mt-2 text-muted">Default theme: Dark.</p>
                <div className="settings-row mt-4">
                  <div>
                    <p className="font-semibold">Motion</p>
                    <p className="text-muted">Smooth uses the same easing on controls. Reduce turns that movement off in this browser. A device that asks for less motion still wins.</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" aria-pressed={motionChoice === "smooth"} data-testid="settings-motion-smooth" className={`min-h-11 rounded-panel border px-3 ${motionChoice === "smooth" ? "border-accent bg-accent text-accent-ink tile-active" : "border-line"}`} onClick={() => chooseMotion("smooth")}>Smooth</button>
                    <button type="button" aria-pressed={motionChoice === "reduce"} data-testid="settings-motion-reduce" className={`min-h-11 rounded-panel border px-3 ${motionChoice === "reduce" ? "border-accent bg-accent text-accent-ink tile-active" : "border-line"}`} onClick={() => chooseMotion("reduce")}>Reduce</button>
                  </div>
                </div>
                <button type="button" data-testid="settings-show-steps" className="mt-3 min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => { persistGuide(reopenFirstSteps()); setSettingsPane(null); setView("command"); setNavOpen(false); }}>
                  Show first steps
                </button>
              </div>
              {settingsPane === "connections" && <div id="settings-connections" className="space-y-4">
                <section aria-label="Orchestrator setup" className="settings-card space-y-2 rounded-panel p-4">
                  <h3 className="font-semibold">Orchestrator</h3>
                  <button type="button" className="min-h-11 rounded-panel border border-line px-3" aria-pressed={composerEffort === "orchestrator"}
                    onClick={() => chooseComposerEffort(composerEffort === "orchestrator" ? "auto" : "orchestrator")}>Orchestrator mode</button>
                  <label className="block text-sm">Final answer model
                    <select className="ml-2 min-h-11 rounded-panel border border-line bg-surface" value={consultModel} onChange={event => {
                      const id = event.target.value;
                      if (consultHelpers.includes(id)) toggleConsultHelper(id);
                      chooseConsultModel(id);
                    }}>
                      <option value="" disabled>Choose a connected model</option>
                      {consultModules.filter(model => model.connected).map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
                    </select>
                  </label>
                  <p className="text-sm text-muted">Automatic by default: simple requests use only this answer model. Complex coding or research tasks may use up to two relevant connected free/local helpers. Choosing helpers here replaces the automatic selection; paid or unknown-cost helpers need explicit approval.</p>
                  <fieldset>
                    <legend>{consultHelpers.length} helpers selected · choose up to eight</legend>
                    {consultModules.filter(model => model.connected && model.id !== consultModel).map(model =>
                      <label className="flex min-h-11 items-center gap-2" key={model.id}>
                        <input type="checkbox" checked={consultHelpers.includes(model.id)} disabled={!consultHelpers.includes(model.id) && consultHelpers.length >= 8}
                          onChange={() => toggleConsultHelper(model.id)} />{model.label}
                      </label>)}
                  </fieldset>
                  <p className="text-sm text-muted">Add an OpenAI-compatible HTTPS endpoint below to use a phone model. Its model must appear in discovery or be set in the provider's settings.</p>
                </section>
                <SpendingControls ownerId={account?.id ?? ""} usage={ws.usage} />
                <ProviderCapabilityInventory catalogs={environmentCatalogs} configured={{ ...liveProviders, grok: grokConfigured }} selected={effectiveProvider}
                  models={{ ...providerModels, grok: grokModel }} choices={providerOptions} custom={customAiProviders} usage={ws.usage} />
                <ModelResponseSettings reasoningEnabled={supportsTierReasoning(grokModel || "")} />
              <div className="settings-card rounded-panel p-4 text-sm">
                <p className="font-semibold">Provider failover</p>
                <p>Selected: {controlsModelLabel}{providerModels[effectiveProvider] ? " · " + providerModels[effectiveProvider] : ""}</p>
                <p className="mt-1 text-muted">
                  {failoverPolicy === "none"
                    ? "Off. Chat reports an unavailable provider and keeps the selected route."
                    : "On for eligible routes. An explicitly selected Gemini or free OpenRouter model keeps its route when unavailable."}
                </p>
                <button
                  type="button"
                  role="switch"
                  aria-checked={failoverPolicy === "grok"}
                  className={`mt-3 flex min-h-11 w-full items-center justify-between rounded-panel border border-line px-3 ${failoverPolicy === "grok" ? "bg-accent text-accent-ink" : "bg-surface-2 text-muted"}`}
                  onClick={() => setFailoverPolicy((current) => (current === "grok" ? "none" : "grok"))}
                >
                  Allow switch to Grok
                  <span className={`h-6 w-11 rounded-full ${failoverPolicy === "grok" ? "bg-accent-ink/30" : "bg-line"}`} />
                </button>
              </div>
                <AiProviderConnections onChange={setCustomAiProviders} onUseModel={selectProviderInChat} selectedImageModel={imagineModel} onUseImageModel={setImagineModel} />
                <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => setSettingsPane("keys")}>Open Safe keys</button>
                <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => setView("connected")}>Open connections</button>
              </div>}
              {settingsPane === "keys" && <div id="settings-keys" className="space-y-4">
                <SafeKeysPanel key={account?.id ?? "guest"} />
              </div>}
              {settingsPane === "voice" && <div id="settings-voice">
                <MediaRecoveryPanel ownerId={draftOwner} freeOnly={researchFreeOnly} onComplete={commitVideoJob} onOpenChat={(id) => { if (ws.chats.some((chat) => chat.id === id)) { setActiveId(id); setView("chat"); } else setNotice("The original conversation is no longer in this workspace. Its media operation remains separately recoverable."); }} />
                <DictationSettings prefs={dictationPrefs} onChange={updateDictationPreferences}/>
                <VoiceProviderSettings providers={customAiProviders} xaiAvailable={grokConfigured === true} openaiAvailable={liveProviders.openai === true} />
                <VoiceSettingsBlock onReset={() => applyVoiceChoice(DEFAULT_XAI_VOICE)} />
                <SpeakPanel />
              </div>}
              <div id="settings-data" hidden={settingsPane !== "data"} className="space-y-4">
                {settingsPane === "data" && <div className="settings-card rounded-panel p-4 flex flex-wrap gap-3"><button className="min-h-11 rounded-panel border border-line px-3" type="button" onClick={()=>setSettingsPane("archived")}>Archived chats</button><button className="min-h-11 rounded-panel border border-line px-3" type="button" onClick={()=>setSettingsPane("storage")}>Manage storage</button><button className="min-h-11 rounded-panel border border-line px-3" type="button" disabled={!ready || !ws.chats.some(chat=>!chat.archived)} onClick={()=>runConversationAction("archive",ws.chats.filter(chat=>!chat.archived).map(chat=>chat.id))}>Archive all chats</button><button className="min-h-11 rounded-panel border border-danger px-3" type="button" disabled={!ready || !ws.chats.length} onClick={()=>runConversationAction("delete",ws.chats.map(chat=>chat.id))}>Delete all chats…</button></div>}
                {settingsPane === "data" && <><SessionCenter key={account?.id} />{account && !account.isDevFallback && <SharedChatLinks key={account.id} owner={account.id} chats={ws.chats} initialChatId={active?.id} />}{draftOwner && <DataRetentionCenter key={draftOwner} ownerId={draftOwner} workspace={ws} syncNote={syncNote} onExport={() => void downloadArchive()} offerServerExport={Boolean(account && !account.isDevFallback)} verifyServerCopy={() => loadMindCopy({ data: { ownerId: draftOwner } })} onLocalCleared={(targets) => { if (targets.includes("research")) { setResearchHistory([]); setActiveResearchId(null); setResearchCitations([]); setResearchNote(""); setResearchReportQuestion(""); } }} />}</>}
              <div className="settings-card rounded-panel p-4 text-sm">
                <div className="settings-row">
                  <div>
                    <p className="font-semibold">On this device</p>
                    <p className="text-muted">Workspace records: {formatBytes(storedBytes)}. Drafts and separately stored image bytes are excluded. {syncNote}</p>
                  </div>
                </div>
                <div className="settings-row">
                  <div>
                    <p className="font-semibold">What stays here</p>
                    <p className="text-muted">Chats, notes, and files on this browser. A phone keeps its own copy.</p>
                  </div>
                </div>
              </div>
              {serverHeld && (
                <button
                  type="button"
                  className="min-h-11 rounded-panel border border-line px-3 text-sm"
                  onClick={() => {
                    const run = () => {
                      void retrySave()
                        .then((result) => {
                          const message = saveFailureMessage(result);
                          if (message) {
                            reportFailure(message, "database_write_failed", "server-copy", run);
                            return;
                          }
                          clearFailure();
                        })
                        .catch(() => {
                          const message = saveFailureMessage({ ok: false });
                          if (message) reportFailure(message, "database_write_failed", "server-copy", run);
                        });
                    };
                    requestProtected("overwrite", "server-copy", "Replace server copy", "The server copy will be replaced with the chats, notes, and files in this browser. Export a workspace archive first if you want a separate copy of this browser’s data.", "Replace server copy", run);
                  }}
                >
                  Save this browser copy over the server copy
                </button>
              )}
              <div className="settings-card rounded-panel p-4">
                <p className="font-semibold">Archive</p>
                <label className="mt-2 flex items-start gap-2 text-sm">
                  <input type="checkbox" checked={includeTemporary} onChange={(event) => setIncludeTemporary(event.target.checked)} />
                  Include temporary chats
                </label>
                <button type="button" className="mt-3 min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink" onClick={() => void downloadArchive()}>
                  Export archive
                </button>
                <button type="button" className="ml-2 min-h-11 underline" onClick={() => void downloadArchive(true)}>Export memory only</button>
                <label className="mt-3 block text-sm">
                  Import archive
                  <input
                    type="file"
                    accept="application/json"
                    disabled={importChecking}
                    className="mt-1 block w-full text-sm"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (file) { setRestoreMemoryPreferences(false); void onImportFile(file); }
                    }}
                  />
                </label>
                {importChecking && <p role="status" className="mt-2 text-sm text-muted">Checking archive…</p>}
                {importError && <p role="alert" className="mt-2 text-sm text-danger">{importError}</p>}
                {importStatus && <p role="status" className="mt-2 text-sm">{importStatus}</p>}
                {importPreview && (
                  <div className="mt-3 text-sm">
                    <p className="break-all font-semibold">{importPreview.name}</p>
                    <p className="mt-1 text-muted">Integrity check passed. Review the record counts before applying this archive.</p>
                    <table className="my-3 w-full text-left text-xs">
                      <thead><tr><th scope="col">Record</th><th scope="col">This device</th><th scope="col">Archive</th><th scope="col">Match</th></tr></thead>
                      <tbody>
                        {importCounts.map((row) => <tr className="border-t border-line" key={row.label}><th className="py-2" scope="row">{row.label}</th><td>{row.current}</td><td>{row.incoming}</td><td>{row.overlap}</td></tr>)}
                      </tbody>
                    </table>
                    <p className="mt-1 text-muted">Merge keeps {messagePreview?.kept} device-only messages in matching chats. For conflicting messages it keeps the device version. Conflicts in this archive: {messagePreview?.conflicts.join(", ") || "none"}.</p>
                    {Boolean(importReview?.conflicts.length) && <p className="text-muted">Merge keeps the current version of these records: {importReview?.conflicts.map(row => `${row.category} ${row.id}`).join(", ")}.</p>}
                    {Boolean(importReview?.privacy.length) && <p className="text-muted">Archived memory settings would enable memory for: {importReview?.privacy.map(chat => chat.title || chat.id).join(", ")}.</p>}
                    {Boolean(importReview?.unresolved.length) && <p className="text-muted">{importReview?.unresolved.length} imported notes need a scope review before use.</p>}
                    <div className="mt-2 flex flex-wrap gap-2">
                      <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={restoreMemoryPreferences} onChange={event => setRestoreMemoryPreferences(event.target.checked)} />Restore archived chat memory settings, including chats with memory enabled</label>
                      <fieldset className="w-full"><legend className="font-semibold">Restore categories</legend><div className="flex flex-wrap gap-3">{ARCHIVE_CATEGORIES.map((category) => <label key={category} className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" disabled={importPreview.memoryOnly} checked={archiveCategories.includes(category)} onChange={(event) => setArchiveCategories((current) => event.target.checked ? [...current, category] : current.filter((item) => item !== category))} />{category}</label>)}</div><p className="text-xs text-muted">Restored runs stay paused and schedules stay disabled until reviewed. Existing grants are not copied.</p></fieldset>
                      <button type="button" className="min-h-11 rounded-panel border border-line px-3" disabled={archiveCategories.length === 0} onClick={() => requestProtected("overwrite", "import-merge", "Merge this archive", "Merge records from the archive. For saved memory, corrections and deletions are preserved.", "Merge archive", () => { setWs((prev) => pushAudit(mergeWorkspace(prev, quarantineImportedMemory(selectArchiveCategories(importPreview.workspace, archiveCategories), prev), restoreMemoryPreferences), "import_merge", "archive", "merged")); setImportPreview(null); setImportStatus("Archive merged with this workspace."); })}>
                        Merge
                      </button>
                      <button
                        type="button"
                        className="min-h-11 rounded-panel border border-line px-3"
                        disabled={importPreview.memoryOnly || archiveCategories.length !== ARCHIVE_CATEGORIES.length}
                        title="Replace requires every category; use Merge for selective recovery."
                        onClick={() =>
                          requestProtected("overwrite", `import-replace:${importPreview.workspace.version}`, "Replace this workspace", "Current chats, notes, projects, and files are replaced by the archive.", "Approve replace", () => {
                            setWs((prev) => pushAudit(replaceFromArchive(prev, quarantineImportedMemory(importPreview.workspace, emptyWorkspace()), restoreMemoryPreferences), "import_replace", "archive", "replaced"));
                            setImportPreview(null);
                            setImportStatus("Workspace replaced with the archive.");
                          })
                        }
                      >
                        Replace
                      </button>
                      <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => setImportPreview(null)}>Cancel preview</button>
                    </div>
                  </div>
                )}
              </div>
              <div className="settings-card rounded-panel p-4 text-sm">
                <p className="font-semibold">Clear this browser</p>
                <p className="mt-1 text-muted">Removes this account’s browser chats, notes, projects, files, bots, and saved image, video, and original file copies. The sign-in account, connected keys, and emergency stop stay. A paired computer is not deleted.</p>
                <button type="button" data-testid="wipe-browser-copy" className="mt-3 min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => setWipeAsk(account?.id ?? null)}>
                  Clear browser copy
                </button>
                {wipeStatus ? <p data-testid="wipe-browser-status" role="status" className="mt-2 text-sm">{wipeStatus}</p> : null}
              </div>
              </div>
              <div id="settings-safety" hidden={settingsPane !== "safety"} className="space-y-4">
                <div className="settings-card rounded-panel p-4 text-sm">
                  <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-3 text-sm font-semibold" onClick={() => void toggleStop()}>
                    <Square className="size-4" /> {ws.halted ? stopConfirmed ? "Clear emergency stop" : "Synchronize emergency stop" : "Emergency stop"}
                  </button>
                  <p className="mt-2 text-muted">{ws.halted && stopSync.owner === turnOwner.current ? stopSync.detail : "Stop new sends and request cancellation of account jobs."}</p>
                </div>
              <div className="settings-card rounded-panel p-4 text-sm">
                <p className="font-semibold">Requirement record</p>
                <p className="mt-1 text-muted">Development ledger, not a live provider check. Verified {counts.verified} · In the app {counts.implemented} · Blocked {counts.blocked} · Planned {counts.planned} · Deferred {counts.deferred}</p>
                <ul className="mt-2 space-y-1 text-muted">
                  {REQUIREMENTS.filter((row) => row.status === "blocked" || row.status === "deferred").map((row) => (
                    <li key={row.id}>{row.text} — {row.note}</li>
                  ))}
                </ul>
              </div>
              </div>
            </section>
          )}
        </div>
        {view !== "dashboard" && <HandyDictation ownerId={draftOwner} freeOnly={researchFreeOnly} />}
      </main>
      {excerpt && excerpt.scope === draftScope && (
        <Overlay labelledBy="excerpt-title" onDismiss={() => setExcerpt(null)}>
          <div className="space-y-3">
            <h2 id="excerpt-title" className="font-semibold">Choose an excerpt from {excerpt.file.name}</h2>
            <p className="text-sm text-muted">Select up to {excerpt.limit.toLocaleString()} characters to send with this draft.</p>
            <textarea ref={excerptRef} aria-label="File excerpt" rows={8} readOnly value={excerpt.file.text} className="w-full rounded-panel border border-line bg-bg p-2" />
            <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => {
              const field = excerptRef.current;
              const selected = field?.value.slice(field.selectionStart, field.selectionEnd) ?? "";
              if (!selected.trim() || selected.length > excerpt.limit) {
                setError(`Select 1–${excerpt.limit} characters inside the file.`);
                return;
              }
              setStaged({ ...excerpt.file, text: selected }); setExcerpt(null); setError(null); setNotice("Selected excerpt attached.");
            }}>Attach selected text</button>
            <button type="button" className="min-h-11 rounded-panel px-3" onClick={() => setExcerpt(null)}>Cancel</button>
            {error && <p role="alert">{error}</p>}
          </div>
        </Overlay>
      )}
      {imagineEdit && (
        <Overlay labelledBy="imagine-edit-title" onDismiss={() => { if (!busy) closeImagineEditor(); }}>
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void runImagineEdit(imagineEdit.image, imagineEdit.text); }}>
            <h2 id="imagine-edit-title" className="text-lg font-semibold">Edit image with Imagine</h2>
            <img src={imagineEdit.result?.dataUrl ?? imagineEdit.image} alt="Selected image" className="max-h-40 w-full rounded-panel object-contain" />
            <label className="block text-sm">Describe the edit<textarea autoFocus rows={3} value={imagineEdit.text} onChange={(event) => { setImagineEdit({ ...imagineEdit, text: event.target.value, operationId: crypto.randomUUID() }); setImagineEditError(null); }} className="mt-1 w-full rounded-panel border border-line bg-bg p-2" /></label>
            {imagineEdit.result && <button type="button" onClick={() => imagineEdit.result && downloadImageDataUrl(imagineEdit.result.dataUrl, imagineEdit.result.name || "edited")}>Download edited image</button>}
            {imagineEditError && <p role="alert" className="text-sm text-danger">{imagineEditError}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={busy || !imagineEdit.text.trim()} className="min-h-11 rounded-panel bg-accent px-3 text-sm text-accent-ink">{busy ? "Generating…" : "Generate edit"}</button>
              <button type="button" disabled={busy} onClick={closeImagineEditor} className="min-h-11 rounded-panel border border-line px-3 text-sm">Cancel edit</button>
            </div>
          </form>
        </Overlay>
      )}

      <input
        ref={fileRef}
        type="file"
        accept={view === "files" ? ".txt,.md,.json,.csv,.pdf,.js,.ts,.mjs,text/plain,application/pdf" : ".txt,.md,.json,.csv,.pdf,.png,.jpg,.jpeg,.gif,.webp,.js,.ts,.mjs,text/plain,application/pdf,image/*"}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void onPicked(file, null).catch(() => setError("Couldn’t read this file. Choose another file to try again."));
        }}
      />
      <input
        ref={inspectFileRef} type="file" accept=".txt,.md,.json,.csv,.pdf,.js,.ts,.mjs,text/plain,application/pdf" className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void onPicked(file, "research").catch(() => setError("Could not read the file for inspection."));
        }}
      />
      <input
        ref={imageInputRef}
        data-testid="composer-image-input"
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void addImageAttachment(file);
        }}
      />
      <CameraCapture
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={(dataUrl, name) => {
          setPendingImages((prev) => {
            if (prev.length >= 4) { setNotice(null); setError("The composer is full. Remove an attachment before capturing."); return prev; }
            setNotice(`Camera snapshot “${name}” attached to the composer.`);
            return [...prev, { dataUrl, name, mime: "image/jpeg", origin: "camera" }];
          });
        }}
      />
      <CloudPicker
        key={JSON.stringify([draftOwner, cloudDestination.current])}
        purpose={cloudDestination.current?.kind ?? "chat"}
        open={cloudPickerOpen}
        onClose={() => setCloudPickerOpen(false)}
        onAttach={applyCloudAttach}
        onNotice={(message) => setNotice(message)}
      />

      {voiceSignInNotice && (
        <Overlay labelledBy="speak-sign-in-title" onDismiss={() => setVoiceSignInNotice(false)}>
          <h3 id="speak-sign-in-title" className="font-display text-xl font-bold">Sign in to use Speak</h3>
          <p className="mt-2 text-sm text-muted">Voice starts only after you sign in and press Speak. Your microphone has not been requested.</p>
          <div className="mt-3 flex gap-2">
            <button type="button" className="min-h-11 flex-1 rounded-panel border border-line" onClick={() => setVoiceSignInNotice(false)}>Cancel</button>
            <Link to="/login" search={{ next: loginReturnPath() }} className="min-h-11 flex-1 rounded-panel bg-accent text-center leading-[2.75rem] font-semibold text-accent-ink">Sign in</Link>
          </div>
        </Overlay>
      )}
      {spacesModalOpen && (
        <Overlay labelledBy="spaces-modal-title" onDismiss={() => { setSpacesFilter(""); setSpacesModalOpen(false); }}>
          <h3 id="spaces-modal-title" className="font-display text-2xl font-bold">Spaces</h3>
          <input
            type="search"
            value={spacesFilter}
            onChange={(event) => setSpacesFilter(event.target.value)}
            placeholder="Filter spaces…"
            aria-label="Filter spaces"
            className="mt-3 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm"
          />
          <div className="mind-spaces-grid">
            {ws.projects
              .filter((project) => !project.archived && project.name.toLowerCase().includes(spacesFilter.trim().toLowerCase()))
              .slice(0, 4)
              .map((project) => (
                <button
                  key={project.id}
                  type="button"
                  className="mind-space-tile"
                  onClick={() => {
                    setChatProjectId(project.id);
                    setProjectChoice(project.id);
                    setSpacesModalOpen(false);
                    setView("projects");
                  }}
                >
                  <span className="truncate font-semibold">{project.name}</span>
                  <span className="text-xs text-muted">{project.description || "Local space"}</span>
                </button>
              ))}
            {ws.projects.filter((project) => !project.archived && project.name.toLowerCase().includes(spacesFilter.trim().toLowerCase())).length === 0 ? (
              <div className="mind-space-tile col-span-2">
                <span className="font-semibold">No matching spaces</span>
                <span className="text-xs text-muted">Create a space to organize chats, notes, and files on this device.</span>
              </div>
            ) : null}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              className="min-h-11 flex-1 rounded-panel border border-line px-3 text-sm"
              onClick={() => {
                setSpacesModalOpen(false);
                setProjectOpen(true);
              }}
            >
              + Create space
            </button>
            <button
              type="button"
              className="min-h-11 flex-1 rounded-panel bg-accent px-3 text-sm font-semibold text-accent-ink"
              onClick={() => {
                setSpacesFilter("");
                setSpacesModalOpen(false);
              }}
            >
              Done
            </button>
          </div>
        </Overlay>
      )}
      {projectOpen && (
        <Overlay labelledBy="create-project-title" onDismiss={() => { setProjectName(""); setProjectAbout(""); setError(null); setProjectOpen(false); window.setTimeout(() => document.getElementById("new-project-button")?.focus(), 0); }}>
          <h3 id="create-project-title" className="font-display text-2xl font-bold">Create project</h3>
          <label className="mt-3 block text-sm font-medium" htmlFor="project-name">Project name <span className="text-muted">(required, up to {PROJECT_NAME_MAX} characters)</span></label>
          <input id="project-name" autoFocus required maxLength={PROJECT_NAME_MAX} value={projectName} onChange={(event) => { setProjectName(event.target.value); if (error === "Name the project.") setError(null); }} placeholder="Name" aria-describedby={error === "Name the project." ? "project-name-error" : undefined} className="mt-1 min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm" />
          {error === "Name the project." ? <p id="project-name-error" role="alert" className="mt-2 text-sm text-danger">Enter a project name before creating it.</p> : null}
          <label className="mt-3 block text-sm font-medium" htmlFor="project-description">Description <span className="text-muted">(optional, up to 400 characters)</span></label>
          <textarea id="project-description" maxLength={400} value={projectAbout} onChange={(event) => setProjectAbout(event.target.value)} placeholder="What belongs in this project?" rows={3} className="mt-1 w-full rounded-panel border border-line bg-bg px-3 py-2 text-sm" />
          <div className="mt-3 flex gap-2">
            <button type="button" className="min-h-11 flex-1 rounded-panel border border-line" onClick={() => { setProjectName(""); setProjectAbout(""); setError(null); setProjectOpen(false); window.setTimeout(() => document.getElementById("new-project-button")?.focus(), 0); }}>Cancel</button>
            <button type="button" className="min-h-11 flex-1 rounded-panel bg-accent font-semibold text-accent-ink" onClick={saveProject}>Create</button>
          </div>
        </Overlay>
      )}
      {armMemory && (
        <Overlay labelledBy="enable-memory-title" onDismiss={() => setArmMemory(null)}>
          <h3 id="enable-memory-title" className="font-display text-2xl font-bold">Enable saved memory?</h3>
          <p className="mt-2 text-sm text-muted">Retrieval starts for this command or chat. Earlier messages are not copied into global memory. Other projects stay out. You can turn it off again.</p>
          <div className="mt-3 flex gap-2">
            <button type="button" className="min-h-11 flex-1 rounded-panel border border-line" onClick={() => setArmMemory(null)}>Cancel</button>
            <button type="button" className="min-h-11 flex-1 rounded-panel bg-accent font-semibold text-accent-ink" onClick={enableMemory}>Enable</button>
          </div>
        </Overlay>
      )}
      {pending && (
        <Overlay labelledBy="approval-required-title" onDismiss={() => { if (sessionCallbacksRef.current.claimedApprovals.has(pending)) return; sessionCallbacksRef.current.claimedApprovals.add(pending); setPending(null); pending.cancel?.(); }}>
          <h3 id="approval-required-title" className="font-display text-2xl font-bold">Approval required</h3>
          <p className="mt-2 text-sm font-semibold">{pending.label}</p>
          <p className="mt-1 text-sm text-muted">{pending.detail} Automatic mode does not approve this.</p>
          {pending.review && <pre tabIndex={0} aria-label="Exact action to approve" className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-panel border border-line p-3 text-xs">{JSON.stringify(pending.review, null, 2)}</pre>}
          <div className="mt-3 flex gap-2">
            <button type="button" className="min-h-11 flex-1 rounded-panel border border-line" onClick={() => { if (sessionCallbacksRef.current.claimedApprovals.has(pending)) return; sessionCallbacksRef.current.claimedApprovals.add(pending); setPending(null); pending.cancel?.(); }}>Deny</button>
            <button type="button" className="min-h-11 flex-1 rounded-panel bg-accent font-semibold text-accent-ink" onClick={confirmPending}>{pending.confirm}</button>
          </div>
        </Overlay>
      )}
      {wipeAsk && wipeAsk === account?.id && (
        <Overlay labelledBy="wipe-browser-title" onDismiss={() => setWipeAsk(null)}>
          <h3 id="wipe-browser-title" className="font-display text-2xl font-bold">Clear this browser copy?</h3>
          <p className="mt-2 text-sm text-muted">This account’s browser chats, notes, projects, files, bots, and saved image, video, and original file copies are removed. Your server copy stays available. The sign-in account, connected keys, and emergency stop stay. A paired computer is not deleted.</p>
          <div className="mt-3 flex gap-2">
            <button type="button" className="min-h-11 flex-1 rounded-panel border border-line" onClick={() => setWipeAsk(null)}>Keep data</button>
            <button
              type="button"
              data-testid="confirm-wipe-browser"
              className="min-h-11 flex-1 rounded-panel bg-accent font-semibold text-accent-ink"
              onClick={() => {
                const next = clearedBrowserCopy(wsRef.current);
                setWipeAsk(null);
                setActiveId(null);
                setWipeStatus("Clearing this browser copy…");
                void clearStoredCopy(next).then((message) => {
                  setWipeStatus(message);
                  setNotice(message);
                });
              }}
            >
              Clear browser copy
            </button>
          </div>
        </Overlay>
      )}
      <style>{`@media (max-width: 767.98px) {
        nav.fixed.inset-x-0.bottom-0[aria-label="Primary"] { z-index: 30 !important; }
        .shell .live-voice-compact-entry { z-index: 60 !important; bottom: calc(4.75rem + env(safe-area-inset-bottom, 0px)) !important; }
      }`}</style>
      <nav inert={navOpen} className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line/70 bg-surface/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden" aria-label="Primary">
        {NAV.filter((item) => item.id === "command" || item.id === "agents").map((item) => {
          const Icon = item.icon;
          const on = view === item.id;
          return (
            <button key={item.id} type="button" className={`flex min-h-14 flex-1 flex-col items-center justify-center text-[11px] ${on ? "text-fg" : "text-muted"}`} onClick={() => { setView(item.id); setNavOpen(false); }}>
              <Icon className="size-4" />
              {item.label}
            </button>
          );
        })}
        <button
          type="button"
          className="sidebar-plus relative -mt-3 flex size-14 flex-col items-center justify-center rounded-full bg-accent text-accent-ink"
          aria-label="New chat"
          onClick={() => { openChat(); setView("chat"); setNavOpen(false); }}
        >
          <Plus className="size-5" />
        </button>
        {NAV.filter((item) => item.id === "dashboard" || item.id === "projects").map((item) => {
          const Icon = item.icon;
          const on = view === item.id;
          return (
            <button key={item.id} type="button" className={`flex min-h-14 flex-1 flex-col items-center justify-center text-[11px] ${on ? "text-fg" : "text-muted"}`} onClick={() => { setView(item.id); setNavOpen(false); }}>
              <Icon className="size-4" />
              {item.label}
            </button>
          );
        })}
        <button type="button" className="flex min-h-14 flex-1 flex-col items-center justify-center text-[11px] text-muted" onClick={openNav}>
          <Menu className="size-4" />
          More
        </button>
      </nav>

      <VoiceModeOverlay
        open={voiceOverlayOpen}
        phase={overlayPhase}
        level={voiceLevel}
        muted={voiceMuted}
        mode={voiceMode}
        transcript={voiceLiveTranscript}
        notice={overlayNotice}
        error={overlayError ? presentVoiceCopy(overlayError) : overlayError}
        onMute={toggleVoiceMute}
        onClose={closeVoiceOverlay}
        onInterrupt={interruptVoiceOverlay}
        onRetry={overlayError && !speakCanRetry(presentVoiceCopy(overlayError)) ? undefined : () => void retryVoiceOverlay()}
      />
      {!speakStageOpen && <TaskCaptureNotice />}
      <SpeakStage
        open={speakStageOpen}
        minimized={speakMinimized}
        onMinimize={setSpeakMinimized}
        operatorControls={operator.field}
        browserActivity={speakStageOpen ? <BrowserActivity owner={draftOwner} halted={ws.halted} scope={draftScope} persistent={persistDraft} onAttach={addImageAttachment} /> : undefined}
        freeOnly={researchFreeOnly}
        signedIn={statusSignedIn === true || (typeof window !== "undefined" && (window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost"))}
        live={voiceListening}
        onClose={closeSpeakStage}
        onKeepRecording={keepTaskRecording}
        canStartCapture={voiceCanStart}
        attachments={pendingImages.map((image) => ({ name: image.name || "image" }))}
        onAttachImage={addImageAttachment}
        onRemoveAttachment={(index) => setPendingImages((previous) => {
          const next = previous.filter((_, current) => current !== index);
          pendingImagesRef.current = next;
          return next;
        })}
        onHandCode={(text) => handToHumanCode(text, "From Speak")}
        onStyle={(style) => {
          const personalityId = speakStylePersonality(style);
          if (active) setWs((prev) => updateChatPersonality(prev, active.id, personalityId));
          setNotice(active ? `${style} personality selected for this chat. Workspace saving is separate; the voice name is separate.` : `${style} selected for Speak. No active chat was changed; the voice name is separate.`);
        }}
        onSignIn={() => { setSpeakStageOpen(false); window.location.assign("/login?next=" + encodeURIComponent(loginReturnPath(true))); }}
        recording={taskRecording}
        onVoice={applyVoiceChoice}
        playbackPaused={Boolean(playbackPausedSession && playbackPausedSession === voiceSession.current)}
        micMuted={voiceMuted}
        onMicMute={setVoiceMicMuted}
        onSelectedSpeak={async () => { await speak(""); }}
        selectedBusy={speaking}
        selectedRoute={`Input: ${loadVoiceStages(preferenceStorage).inputProvider} · Answer: ${controlsModelLabel}${providerModels[effectiveProvider] ? " · " + providerModels[effectiveProvider] : ""} · Output: ${loadVoiceStages(preferenceStorage).outputProvider}`}
        selectedModel={speakSelectedModel}
        modelChoices={speakModelChoices}
        onSelectModel={selectSpeakAnswerModel}
        selectedInputProvider={voiceInputLabel}
        selectedOutputProvider={voiceOutputLabel}
        onStopSelected={interruptSpeakPlayback}
        onStopCapture={stopPageCapture}
        onCleanupFailure={() => setNotice("Speak closed, but media shutdown could not be confirmed. Check the camera, microphone and audio.")}
        onOutputSettings={(muted, volume) => {
          voiceOutput.current = { muted, volume };
          if (muted || volume === 0) { browserPlaybackAbort.current?.abort(); return sharedAudioOutput.stopHtmlAudio(); } return true;
        }}
        onLive={() => {
          setSpeakCall((current) => ({ ...current, error: "" }));
          return listen({ mode: "start" });
        }}
        heard={speakCall.heard}
        spoken={speakCall.reply}
        answerReceipt={speakCall.answerReceipt}
        callError={speakCall.error}
        recovery={speakCall.recovery?.scope === voiceScope ? speakCall.recovery : undefined}
        halted={ws.halted}
        onEmergencyStop={() => { void pressEmergencyStop(); }}
        onClearStop={() => { void clearEmergencyStop(); }}
        onAsk={async (text, context) => {
          const turn = await speakChatTurn(text, { stay: true });
          if (!turn.ok) return { error: turn.error };
          context.showAnswer(turn.text);
          if (speakStageOpenRef.current && !wsRef.current.halted && (voiceOutput.current.muted || voiceOutput.current.volume === 0)) return { reply: turn.text, speech: "muted" as const };
          if (!speakStageOpenRef.current || wsRef.current.halted || !context.canSpeak()) return { reply: turn.text, error: "The answer was saved. Playback was canceled before speech synthesis." };
          const spoken = await speak(turn.text, "replyReceipt" in turn ? turn.replyReceipt?.messageId : undefined);
          if (!spoken?.ok) return { reply: turn.text, error: spoken?.error || "The reply was written, but it was not spoken." };
          return { reply: turn.text, speech: spoken.speech };
        }}
      />
      {taskRecording ? (
        <div className="fixed left-1/2 top-20 z-40 flex -translate-x-1/2 items-center gap-3 rounded-panel border border-line bg-surface px-4 py-2 shadow-lg" data-testid="task-recording" role="status">
          <span className="text-sm">Recording this tab · {taskSeconds}s. Closing this tab stops it. It cannot continue after the tab closes.</span>
          <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => void stopTaskRecording()}>Stop</button>
        </div>
      ) : null}
      <LiveVoiceBar
        freeOnly={researchFreeOnly}
        compactIdle
        authReady={statusSignedIn === true}
        authSignedIn={statusSignedIn === true}
        onSignInRequired={() => setVoiceSignInNotice(true)}
        onCompactSpeak={openSpeakStage}
        onChatAttachImage={(image) => { if (appendPendingImagesBounded(pendingImagesRef, setPendingImages, [image], setError, "You can attach up to 4 images per message.")) setError(null); }}
        onDictateToggle={onDictationMic}
        isOverlayMicOpen={() =>
          Boolean(
            overlayOpenRef.current ||
              voiceListening ||
              voiceSession.current?.isOpen ||
              voiceSession.current?.isCapturing ||
              listenMintAbortRef.current,
          )
        }
        stopOverlayMic={() => void listen({ mode: "stop" })}
        onUserTranscript={async (text) => {
          appendLiveTranscript("user", text);
          const receipt = await operator.execute(text, { notionWorkspaceId: active?.notionWorkspaceId, chatId: active?.id });
          if (receipt && currentVoiceScope.current === voiceScope) {
            appendLiveTranscript("assistant", receipt, undefined, "local-tool", "workspace");
            setNotice(receipt);
          }
        }}
        onAssistantTranscript={(text) => appendLiveTranscript("assistant", text)}
        onError={(message) => setError(message)}
        onNotice={(message) => setNotice(message)}
        onChatSend={async (text) => {
          const clipped = text.trim().slice(0, 8000);
          if (!clipped) return;
          const receipt = await operator.execute(clipped, { notionWorkspaceId: active?.notionWorkspaceId, chatId: active?.id });
          if (receipt !== null) {
            if (active && !/\bmcp tools?\b/i.test(clipped) && receipt !== "Notion request started in this conversation. Search results will appear here; page writes still require exact-page confirmation.") recordToolTurn(active, clipped, receipt);
            setNotice(receipt);
            return;
          }
          if (active) {
            void deliver(active, clipped, ws);
            return;
          }
          setDraft(clipped);
          window.setTimeout(() => {
            void sendCommand();
          }, 0);
        }}
        onChatAttachText={(text, name) => {
          setDraft((prev) => (prev ? `${prev}\n\n${text}` : text));
          setNotice(`Attached ${name} into the composer (live was off).`);
        }}
        getVoiceProfile={() => {
          const chat = wsRef.current.chats.find((item) => item.id === activeId) ?? null;
          return {
            personalityId: chat?.personalityId ?? "assistant",
            customPersonality: chat?.customPersonality ?? "",
            modeInstruction: loadModeInstructions(preferenceStorage).companion,
            characterId: readStoredCharacterId(preferenceStorage),
          };
        }}
      />
    </div>
  );
}



function presentVoiceCopy(text: string): string {
  if (/127\.0\.0\.1|localhost:\d+|0\.0\.0\.0:\d+|not reachable at https?:\/\//i.test(text)) {
    return "Orchestrator needs Ollama on a paired computer. Switch to Direct if it is unavailable.";
  }
  return text;
}



function Panel({ title, action, onAction, children }: { title: string; action: string; onAction: () => void; children: ReactNode }) {
  return (
    <section className="glow-card rounded-panel border border-line/80 p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">{title}</h2>
        <button type="button" className="panel-action" onClick={onAction}>{action}</button>
      </div>
      {children}
    </section>
  );
}

function StatusRow({
  icon: Icon,
  name,
  detail,
  pill,
  tone,
}: {
  icon: typeof Database;
  name: string;
  detail: string;
  pill: string;
  tone: "ok" | "danger" | "muted";
}) {
  const color = tone === "ok" ? "text-ok" : tone === "danger" ? "text-danger" : "text-muted";
  return (
    <div className="mt-3 flex items-center gap-3">
      <Icon className="size-4 text-muted" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{name}</p>
        <p className="text-xs text-muted">{detail}</p>
      </div>
      <span className={`status-pill rounded-full border border-line px-2 py-1 text-xs ${color}`}>{pill}</span>
    </div>
  );
}

function ReaPanel({
  title,
  lead,
  report,
  busy,
  onCheck,
  onInspect,
}: {
  title: string;
  lead: string;
  report: string | null;
  busy: boolean;
  onCheck: () => void;
  onInspect: (() => void) | null;
}) {
  return (
    <section className="page-shell px-4 pb-4 md:px-6">
      <div className="rea-layout mt-4 grid gap-3">
        <div className="dense-card card-texture p-4">
          <h3 className="font-semibold">{title}</h3>
          <p className="mt-1 text-sm text-muted">{lead}</p>
          <p className="mt-4 text-sm font-semibold">What can run</p>
          <ul className="mt-3 space-y-2 text-sm">
            <li className="flex items-center justify-between gap-3 rounded-panel bg-bg px-3 py-2"><span>REA doctor</span><span className="text-xs text-muted">Live check</span></li>
            <li className="flex items-center justify-between gap-3 rounded-panel bg-bg px-3 py-2"><span>REA file inspect</span><span className="text-xs text-muted">Staged text only</span></li>
            <li className="flex items-center justify-between gap-3 rounded-panel bg-bg px-3 py-2"><span>Bounded planner</span><span className="text-xs text-muted">Not running</span></li>
          </ul>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-white disabled:opacity-50" disabled={busy} onClick={onCheck}>
              {busy ? "Running REA" : "Run REA doctor"}
            </button>
            <button type="button" className="min-h-11 rounded-panel border border-line px-4 text-sm disabled:opacity-50" disabled={!onInspect || busy} onClick={() => onInspect?.()}>
              Inspect staged file
            </button>
          </div>
        </div>
        <p className="min-w-0 whitespace-pre-wrap rounded-panel border border-line bg-surface p-4 text-sm text-muted">
          {report ?? "No REA report yet. A report appears only after you run doctor or inspect."}
        </p>
      </div>
    </section>
  );
}





const VOICE_PERSONALITIES: { id: VoicePersonality; label: string }[] = [
  { id: "new", label: "New" },
  { id: "adrian", label: "Adrian" },
  { id: "assistant", label: "Assistant" },
  { id: "therapist", label: "Therapist" },
];

const VOICE_ACTIVATIONS: { id: VoiceActivation; label: string }[] = [
  { id: "default", label: "Default" },
  { id: "isolation", label: "Isolation" },
  { id: "push_to_talk", label: "Push to talk" },
];

const VOICE_SPEEDS: { id: VoiceSpeed; label: string }[] = [
  { id: "slow", label: "Slow" },
  { id: "normal", label: "Normal" },
  { id: "fast", label: "Fast" },
];

function VoiceSettingsBlock({ onReset }: { onReset: () => void }) {
  const preferenceStorage = useAccountPreferences();
  const [settings, setSettings] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS);
  useEffect(() => {
    const storage = preferenceStorage;
    setSettings(loadVoiceSettings(storage));
  }, [preferenceStorage]);
  function update(patch: Partial<VoiceSettings>) {
    setSettings((current) => {
      const next = { ...current, ...patch };
      const storage = preferenceStorage;
      saveVoiceSettings(storage, next);
      if (patch.speed && storage) {
        const pace = patch.speed === "slow" ? "slow" : patch.speed === "fast" ? "brisk" : "natural";
        storage.setItem("adrian-speak-rate", pace);
      }
      return next;
    });
  }
  return (
    <div className="settings-card card-texture rounded-panel p-4 text-sm" data-testid="voice-settings">
      <p className="font-semibold">Voice</p>
      <p className="text-muted">Speak uses the voice key configured on the server, not a key stored in this browser. These choices stay in this browser.</p>
      <div className="settings-row mt-3">
        <div>
          <p className="font-semibold">Personality</p>
          <p className="text-muted">Saved on this device. Chat style is separate.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {VOICE_PERSONALITIES.map((item) => (
            <button key={item.id} type="button" aria-pressed={settings.personality === item.id} className={`min-h-11 rounded-panel border px-3 ${settings.personality === item.id ? "border-accent bg-accent text-accent-ink tile-active" : "border-line"}`} onClick={() => update({ personality: item.id })}>
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="settings-row">
        <div>
          <p className="font-semibold">Activation</p>
          <p className="text-muted">Saved on this device. Record still starts the call.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {VOICE_ACTIVATIONS.map((item) => (
            <button key={item.id} type="button" aria-pressed={settings.activation === item.id} className={`min-h-11 rounded-panel border px-3 ${settings.activation === item.id ? "border-accent bg-accent text-accent-ink tile-active" : "border-line"}`} onClick={() => update({ activation: item.id })}>
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="settings-row">
        <div>
          <p className="font-semibold">Speed</p>
          <p className="text-muted">Slow, natural, or brisk. Speak uses this pace next time it opens.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {VOICE_SPEEDS.map((item) => (
            <button key={item.id} type="button" aria-pressed={settings.speed === item.id} className={`min-h-11 rounded-panel border px-3 ${settings.speed === item.id ? "border-accent bg-accent text-accent-ink tile-active" : "border-line"}`} onClick={() => update({ speed: item.id })}>
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <button
        type="button"
        data-testid="settings-reset-voice"
        className="mt-3 min-h-11 rounded-panel border border-line px-3"
        onClick={() => {
          const storage = preferenceStorage;
          resetVoice(storage);
          setSettings({ ...DEFAULT_VOICE_SETTINGS });
          onReset();
        }}
      >
        Reset to defaults
      </button>
      <p data-testid="settings-reset-voice-status" className="mt-2 text-muted">Defaults are Eve, Adrian, default activation, and normal pace.</p>
    </div>
  );
}
