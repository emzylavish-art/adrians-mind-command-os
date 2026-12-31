import type { Chat, SavedConversationStyle } from "@/lib/mind/types";
import type { CustomStyleDraft } from "@/lib/mind/personalities/custom-style";
import type { PersonalityId } from "@/lib/mind/personalities";
import { type ModuleSuggestion } from "@/lib/intent/module-suggestions";
import type { QueueTransferBinding } from "@/lib/mind/queue-transfer";
import { type CuedMessage } from "@/lib/mind/message-cue";
import { ComposerQueue } from "./composer-queue";
export { ComposerQueue, queueRemovalMatches } from "./composer-queue";
import { type ConversationAction } from "@/lib/mind/conversation-actions";
import { type DictationMachineState } from "@/lib/mind/voice/dictation-machine";
import { type Autonomy } from "@/lib/mind/policy";
import { type ComposerModeId } from "@/lib/mind/composer-modes";
import { type ConsultModule } from "@/lib/mind/model-consult";
import { type ResponseRating, type RoutingMode } from "@/lib/mind/routing-modes";
import { type LogicRouteId, type LogicRoutePublic } from "@/lib/mind/logic-routes";
import { type ImageAttachment } from "@/lib/mind/media";
import type { GrokImagineModel } from "@/lib/mind/media/imagine-shared";
import { type ModelTier, type ModelTierCatalogRow } from "@/lib/mind/model-tiers";
import { agentActivityFromTimeline, connectedServicesRail, recentTasksFromAudit, systemStatusRail, type ToolTimelineRow } from "@/lib/mind/tools-timeline";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ComposerBar, type ComposerModelId, DictationPill as PreviewDictationPill, LiveSpeakControl, LiveVoiceBar as PresentationalLiveVoiceBar, VoiceModeStage } from "@/components/mind/voice-ui";
import { routeForBotChat } from "@/lib/mind/bot-model";
import { INITIAL_MESSAGE_WINDOW, messageWindow } from "@/lib/mind/render-window";
import { nextReadingPosition } from "@/lib/mind/reading-position";
import { Copy, Check, Image, Mic, MicOff, Paperclip, Camera, Plus, Square, Volume2 } from "lucide-react";
import { ConversationSections } from "@/components/mind/conversation-sections";
import { MemoryChatToggle } from "@/components/mind/memory-chat-toggle";
import { ChatMediaGallery } from "@/components/mind/media/chat-media-gallery";
import { ChatEmptyHero } from "@/components/mind/chat-empty-hero";
export { ChatEmptyHero };
import { AnswerTabs, MessageBody } from "@/components/mind/message-body";
import { ContextReceiptDetails } from "@/components/mind/context-receipt";
import { VoiceStageReceipt } from "@/components/mind/voice-stage-receipt";
import { replyActions, replyCapabilityLines, replyHasSources, replySourceLinks } from "@/lib/mind/reply-actions";
import { MemorySavedIndicator } from "@/components/mind/memory-saved-indicator";
import { VoiceLevelMeter } from "@/components/mind/voice-level-meter";
import { ModuleSuggestions } from "@/components/mind/module-suggestions";
import { AttachmentChips } from "@/components/mind/media/attachment-chips";
import { MenuCluster, ComposerMore, menuChip } from "@/components/mind/menu-material";
import { VoiceWaveform } from "@/components/mind/voice-waveform";
import { voiceMicAriaLabel, VOICE_TOGGLE_SHORTCUT } from "@/lib/mind/voice/shortcut";
import { conversationSection } from "@/lib/mind/conversation-sections";
import { skillReceiptSummary } from "@/lib/mind/skill-activation";

import { BrowserDictationControl, VoiceModeButton, ComposerEffortControl, ModelTierPicker, ProviderPicker } from "./chat-controls";

import { stamp, LONG_TEXT_PASTE_THRESHOLD, toolActivityLabel, useChatReplyCopy, ChatMessageSearch, useChatSearchNavigation, ChatToolActivity, ToolArguments, ChatRetryReview, ChatTranscriptReview, type RetryReviewTarget } from "./chat-presentation";
import { ConversationComparison, ConversationStyleSettings, StagedTextActions, NotionPreviewPanel, ChatRailStatusDetails, ChatConnectionsRail } from "./conversation-comparison";
import { ConversationStylePicker } from "./conversation-style-picker";
export { StagedTextActions, NotionPreviewPanel };

/** Suggestions never replace an existing draft. */
function FollowUpSuggestions({ draft, allowImage, onPick }: { draft: string; allowImage: boolean; onPick: (value: string) => void }) {
  const occupied = draft.length > 0;
  const suggestions = [{ label: "Go deeper", value: "Go deeper on that" }, { label: "Make it shorter", value: "Make that shorter" }, ...(allowImage ? [{ label: "Make an image", value: "Turn that into an image" }] : [])];
  return <div className="next-guesses px-3 pb-1" data-testid="next-guesses" role="region" aria-label="Follow-up suggestions" tabIndex={occupied ? 0 : undefined}>
    {suggestions.map(({ label, value }) => <button key={value} type="button" className="suggestion-chip shrink-0 disabled:opacity-50" disabled={occupied}
      title={occupied ? "Clear your draft to use a suggestion." : undefined} onClick={() => { if (!occupied) onPick(value); }}>{label}</button>)}
    {occupied && <span className="shrink-0 self-center px-2 text-xs text-muted">Clear your draft to use a suggestion.</span>}
  </div>;
}

/** Conversation surface isolated from account, persistence and service orchestration. */

export type ChatReadingPositions = Map<string, { top: number; following: boolean; count: number }>;

export function ChatPane({
  shouldSubmit,
  chatSettingsOpen,
  onChatSettingsToggle,
  active,
  persistentMode,
  onPersistentModeChange,
  chats,
  personalityId,
  onPersonalityChange,
  customPersonality,
  onCustomPersonalityChange,
  styleLibrary,
  onSaveCustomStyle,
  onApplySavedStyle,
  onDuplicateSavedStyle,
  onDeleteSavedStyle,
  onToggleSavedStyleFavorite,
  onUpdateSavedStyle,
  onImportSavedStyles,
  projectId,
  projectName,
  onClearProject,
  busy,
  liveText,
  halted,
  draft,
  error,
  notice,
  videoStatus,
  setDraft,
  onPickModule,
  onPick,
  onSend,
  cue,
  deviceQueue,
  canQueue,
  onQueue,
  onDropCue,
  onMoveCue,
  onEditCue,
  onHoldCue,
  onRestoreCue,
  canStop,
  onStop,
  onRename: _onRename,
  onEdit,
  onReplyVersion,
  revealMessageId,
  readingPositions,
  onRegenerate,
  onRetry,
  onExport,
  onExportStaged,
  onRemoveStaged,
  onCaptureLongTextPaste,
  onDelete,
  onDeleteChat: _onDeleteChat,
  onDeleteSection: _onDeleteSection,
  projects = [],
  pinnedIds = [],
  scheduledChatIds = [],
  onConversationAction,
  onSave,
  onNew,
 onSpeak,
  onStopSpeak,
 onOpenSpeak,
  renderWorkHandoff,
  onOpenHuman,
  onListen,
  onListenStop,
  onLiveUserTranscript: _onLiveUserTranscript,
  onLiveAssistantTranscript: _onLiveAssistantTranscript,
  onLiveVoiceError: _onLiveVoiceError,
  onLiveVoiceNotice: _onLiveVoiceNotice,
  speaking,
  speakingMessageId,
  voiceListening,
  voiceMuted,
  voiceLevel,
  onToggleMute,
  dictationState,
  dictationLevel,
  dictationElapsed,
  dictationDisabled,
  onDictationMic,
  onDictationStop,
  onDictationCancel,
  onOpenVoiceMode,
  voiceOverlayOpen,
  memoryChoice,
  mode,
  onMemoryChange,
  onConversationRecallChange,
  onComposerMode,
  composerEffort,
  onComposerEffort,
  consultModules,
  consultModel,
  onConsultModel,
  consultHelpers,
  onConsultHelper,
  routingMode: _routingMode,
  onRoutingMode: _onRoutingMode,
  routingPanel: _routingPanel,
  onToggleRoute: _onToggleRoute,
  ratings,
  onRate,
  stagedName,
  pendingImages,
  onRemoveImage,
  onAttach,
  onAttachImage,
  onOpenCamera,
  onBrowsePlugins,
  composerExtras,
  browserActivity,
  onOpenCloud,
  driveConnected = false,
  onImagine,
  imagineModel,
  onImagineModelChange,
  workspaceCards,
  onEditImagine,
  onSaveImage,
  onDownloadImage,
  onAddImageFile,
  onAnalyze,
  onDoctor,
  providerChoices: choices,
  providerChoice,
  selectedTool,
  toolRunning,
  activeModelLabel = "",
  onProvider,
  modelTier,
  tierCatalog = [],
  onModelTier,
  logicRoute = null,
  logicRoutes = [],
  onChooseLogic,
  toolTimeline,
  timelineNowMs,
  agentActivity,
  recentTasks,
  connectedServices,
  systemStatus,
  onViewAudit,
}: {
  shouldSubmit: (event: KeyboardEvent) => boolean;
  chatSettingsOpen: boolean;
  onChatSettingsToggle: (open: boolean) => void;
  active: Chat | null;
  persistentMode: NonNullable<Chat["persistentMode"]>;
  onPersistentModeChange: (next: NonNullable<Chat["persistentMode"]>) => void;
  chats: Chat[];
  personalityId: PersonalityId;
  onPersonalityChange: (personalityId: PersonalityId) => void;
  customPersonality: string;
  onCustomPersonalityChange: (value: string) => void;
  styleLibrary: SavedConversationStyle[];
  onSaveCustomStyle: (draft: CustomStyleDraft) => void;
  onApplySavedStyle: (id: string) => void;
  onDuplicateSavedStyle: (id: string) => void;
  onDeleteSavedStyle: (id: string) => void;
  onToggleSavedStyleFavorite: (id: string) => void;
  onUpdateSavedStyle: (id: string, draft: CustomStyleDraft) => void;
  onImportSavedStyles: (payload: unknown) => void;
  projectId: string | null;
  projectName: string | null;
  onClearProject: () => void;
  busy: boolean;
  liveText: string;
  halted: boolean;
  draft: string;
  error: string | null;
  notice: string | null;
  videoStatus?: { text: string; failed?: boolean };
  setDraft: (value: string) => void;
  onPickModule?: (item: ModuleSuggestion) => void;
  onPick: (id: string) => void;
  onSend: () => void;
  cue: CuedMessage[];
  deviceQueue?: QueueTransferBinding;
  canQueue: boolean;
  onQueue: () => void;
  onDropCue: (expected: CuedMessage) => boolean;
  onMoveCue: (id: string, offset: -1 | 1) => boolean;
  onEditCue: (id: string, text: string) => boolean;
  onHoldCue: () => void;
  onRestoreCue: (id: string) => boolean;
  canStop: boolean;
  onStop: () => void;
  onRename: (title: string) => void;
  onEdit: (messageId: string, text: string) => Promise<boolean>;
  onReplyVersion?: (messageId: string, versionId: string) => void;
  revealMessageId?: string;
  readingPositions: ChatReadingPositions;
  onRegenerate: () => void;
  onRetry: (target?: RetryReviewTarget) => void;
  onExport: (textOnly?: boolean) => void;
  onExportStaged: (format: "txt" | "pdf" | "copy" | "code") => void;
  onRemoveStaged?: () => void;
  onCaptureLongTextPaste: (text: string) => boolean;
  onDelete: () => void;
  onDeleteChat?: (id: string, title: string) => void;
  onDeleteSection?: (label: string, ids: string[]) => void;
  projects?: { id: string; name: string }[];
  pinnedIds?: string[];
  scheduledChatIds?: string[];
  onConversationAction?: (action: ConversationAction, ids: string[], extra?: { projectId?: string | null; title?: string }) => void;
  onSave: (content: string) => void;
  onNew: () => void;
 onSpeak: (text: string, messageId?: string) => void;
  onStopSpeak?: () => void;
 onOpenSpeak?: () => void;
  renderWorkHandoff?: (messageId: string) => ReactNode;
  onOpenHuman: (text: string) => void;
  onListen: () => void;
  onListenStop?: () => void;
  onLiveUserTranscript?: (text: string) => void;
  onLiveAssistantTranscript?: (text: string) => void;
  onLiveVoiceError?: (message: string) => void;
  onLiveVoiceNotice?: (message: string) => void;
  speaking: boolean;
  speakingMessageId?: string | null;
  voiceListening: boolean;
  voiceMuted: boolean;
  voiceLevel: number;
  onToggleMute: () => void;
  dictationState: DictationMachineState["phase"];
  dictationLevel: number;
  dictationElapsed: number;
  dictationDisabled: boolean;
  onDictationMic: () => void;
  onDictationStop: () => void;
  onDictationCancel: () => void;
  onOpenVoiceMode: () => void;
  voiceOverlayOpen: boolean;
  memoryChoice: "off" | "on";
  mode: Autonomy;
  onConversationRecallChange?: (enabled: boolean) => void;
  onMemoryChange: (next: "off" | "on") => void;
  onComposerMode: (mode: Autonomy) => void;
  composerEffort: ComposerModeId;
  onComposerEffort: (mode: ComposerModeId) => void;
  consultModules?: ConsultModule[];
  consultModel?: string;
  onConsultModel?: (id: string) => void;
  consultHelpers?: string[];
  onConsultHelper?: (id: string) => void;
  routingMode: RoutingMode;
  onRoutingMode: (mode: RoutingMode) => void;
  routingPanel: LogicRouteId[];
  onToggleRoute: (id: LogicRouteId) => void;
  ratings: ResponseRating[];
  onRate: (messageId: string, score: 1 | 2 | 3 | 4 | 5, model: string | null) => void;
  stagedName: string | null;
  pendingImages: ImageAttachment[];
  onRemoveImage: (index: number) => void;
  onAttach: () => void;
  onAttachImage: () => void;
  onOpenCamera: () => void;
  onBrowsePlugins?: () => void;
  browserActivity?: ReactNode;
  composerExtras?: import("react").ReactNode;
  onOpenCloud: () => void;
  driveConnected?: boolean;
  onImagine: () => void;
  imagineModel: GrokImagineModel;
  onImagineModelChange: (model: GrokImagineModel) => void;
  workspaceCards?: (receipt: string) => React.ReactNode;
  onEditImagine: (src: string) => void;
  onSaveImage: (src: string, alt: string) => void;
  onDownloadImage: (src: string, alt: string) => void;
  onAddImageFile: (file: File) => void;
  onAnalyze: () => void;
  onDoctor: () => void;
  providerChoices: { id: string; label: string; enabled: boolean; reason: string }[];
  providerChoice: string;
  selectedTool?: { inputSchema?: unknown; readOnly: boolean | null };
  toolRunning?: boolean;
  activeModelLabel?: string;
  onProvider: (id: string) => void;
  modelTier: ModelTier;
  tierCatalog?: readonly ModelTierCatalogRow[];
  onModelTier: (tier: ModelTier) => void;
  logicRoute?: LogicRouteId | null;
  logicRoutes?: LogicRoutePublic[];
  onChooseLogic?: (route: LogicRouteId) => void;
  toolTimeline: ToolTimelineRow[];
  timelineNowMs: number;
  agentActivity: ReturnType<typeof agentActivityFromTimeline>;
  recentTasks: ReturnType<typeof recentTasksFromAudit>;
  connectedServices: ReturnType<typeof connectedServicesRail>;
  systemStatus: ReturnType<typeof systemStatusRail>;
  onViewAudit: (auditId: string | null) => void;
}) {
  const [filter, setFilter] = useState("");
  const [tools, setTools] = useState(false);
  const [context, setContext] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const { copiedReply, copyError, copyReply } = useChatReplyCopy(active?.id);
  const [dismissedMessages, setDismissedMessages] = useState<Set<string>>(() => new Set());
  const [chromeNote, setChromeNote] = useState(
    "Voice chrome preview. Dictate uses this chat’s microphone. Speak, the live bar, and voice mode do not connect a provider.",
  );
  const [dictationTick, setDictationTick] = useState(0);
  const [previewModel, setPreviewModel] = useState<ComposerModelId>("heavy");
  const [previewModelOpen, setPreviewModelOpen] = useState(false);
  useEffect(() => {
    setEditingId(null);
    setEditError(null);
  }, [active?.id]);
  useEffect(() => {
    if (!voiceListening) {
      setDictationTick(0);
      return;
    }
    const id = window.setInterval(() => setDictationTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [voiceListening]);
  const markPreview = (control: string) => {
    setChromeNote(`${control} is preview only. No voice provider is connected.`);
  };
  const grokVerified = Boolean(active?.messages.some((message) => message.role === "assistant" && /^(grok|xai)$/i.test(message.provider ?? "")));
  const chatRoute = routeForBotChat(active, { provider: providerChoice, modelTier });
  const routeId = chatRoute.fromBot ? chatRoute.provider : logicRoute ?? chatRoute.provider;
  const routeLabel = choices.find((choice) => choice.id === routeId)?.label
    ?? logicRoutes.find((route) => route.id === routeId)?.label
    ?? "Selected module unavailable";
  const directModelLabel = activeModelLabel.trim() || routeLabel;
  const selectedOrchestrator = consultModules?.find((item) => item.id === consultModel && item.connected);
  const isOrchestrating = composerEffort === "orchestrator" && !chatRoute.fromBot;
  const executionModelLabel = isOrchestrating
    ? selectedOrchestrator?.label || "Choose a connected model"
    : directModelLabel;
  const presentationRouteLabel = isOrchestrating
    ? `Orchestrator · ${executionModelLabel}`
    : directModelLabel;
  const needle = filter.trim().toLowerCase();
  const scoped = projectId ? chats.filter((chat) => chat.projectId === projectId) : chats;
  const visible = needle ? scoped.filter((chat) => chat.title.toLowerCase().includes(needle)) : scoped;
  const groups = ["Today", "Yesterday", "This week", "Earlier"]
    .map((label) => ({ label, items: visible.filter((chat) => chatBucket(chat) === label) }))
    .filter((group) => group.items.length > 0);
  const transcript = useRef<HTMLDivElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const turns = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const previousScrollTop = useRef(0);
  const lastScrollInput = useRef(-Infinity);
  useEffect(() => {
    const focusComposer = () => composerInput.current?.focus();
    const stopGeneration = () => onStop();
    const retryGeneration = () => onRetry();
    window.addEventListener("mind:focus-composer", focusComposer);
    window.addEventListener("mind:stop-generation", stopGeneration);
    window.addEventListener("mind:retry-last-message", retryGeneration);
    return () => {
      window.removeEventListener("mind:focus-composer", focusComposer);
      window.removeEventListener("mind:stop-generation", stopGeneration);
      window.removeEventListener("mind:retry-last-message", retryGeneration);
    };
  }, [onStop, onRetry]);
  const [detached, setDetached] = useState(false);
  const chatId = active?.id;
  const [expandedHistory, setExpandedHistory] = useState<{ chatId?: string; count: number }>();
  const messageCount = expandedHistory?.chatId === chatId && expandedHistory
    ? expandedHistory.count
    : (chatId && readingPositions.get(chatId)?.count) || INITIAL_MESSAGE_WINDOW;
  const { target: searchTarget, openResult: openSearchResult } = useChatSearchNavigation({ chatId, revealMessageId, messages: active?.messages ?? [], transcript, following, previousScrollTop, setDetached, setDismissedMessages, savePosition });
  const renderedMessages = useMemo(() => messageWindow(active?.messages ?? [], messageCount, searchTarget ?? revealMessageId), [active?.messages, messageCount, searchTarget, revealMessageId]);

  function savePosition(top: number, count = messageCount) {
    if (chatId) readingPositions.set(chatId, { top, following: following.current, count });
  }

  function noteScrollInput() {
    lastScrollInput.current = performance.now();
  }

  useLayoutEffect(() => {
    const pane = transcript.current;
    const content = turns.current;
    if (!pane || !content) return;
    const saved = chatId ? readingPositions.get(chatId) : undefined;
    following.current = saved?.following ?? true;
    lastScrollInput.current = -Infinity;
    setDetached(!following.current);
    function followTail() {
      if (pane && following.current) {
        pane.scrollTop = pane.scrollHeight;
        previousScrollTop.current = pane.scrollTop;
      }
    }
    if (following.current) followTail();
    else {
      pane.scrollTop = saved?.top ?? 0;
      previousScrollTop.current = pane.scrollTop;
    }
    const observer = new ResizeObserver(followTail);
    observer.observe(content);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [chatId, readingPositions]);
  const [composerExpanded, setComposerExpanded] = useState(false);
  useEffect(() => { setDismissedMessages(new Set()); }, [chatId]);
  const lastReply = [...(active?.messages ?? [])].reverse().find((msg) => msg.role === "assistant");
  return (
    <div id="chat-thread" className="thread-shell flex h-full min-h-0 flex-col xl:flex-row">
      {!active?.messages.length ? <aside className="flex max-h-72 shrink-0 flex-col border-b border-line xl:max-h-none xl:w-64 xl:border-r xl:border-b-0" data-testid="thread-history">
        <div className="p-3">
          <button type="button" onClick={onNew} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-panel bg-accent text-sm font-semibold text-accent-ink">
            <Plus className="size-4" /> New Chat
          </button>
        </div>
        <div className="px-3 pb-2">
          {projectName && (
            <p className="mb-2 text-xs text-muted">
              Showing chats for {projectName}.{" "}
              <button type="button" className="text-accent" onClick={onClearProject}>Show all chats</button>
            </p>
          )}
          <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter by chat title" className="min-h-11 w-full rounded-panel border border-line bg-bg px-3 text-sm" aria-label="Search conversations" />
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-auto px-3 pb-3">
          {groups.length === 0 && <p className="text-sm text-muted">{scoped.length === 0 ? (projectName ? `No chats for ${projectName} yet.` : "No conversations yet.") : "No titles match. Use workspace search to find message text."}</p>}
          {onConversationAction && (
            <ConversationSections
              chats={visible}
              activeId={active?.id}
              projects={projects}
              pinnedIds={pinnedIds}
              scheduledChatIds={scheduledChatIds}
              onOpen={onPick}
              onAction={onConversationAction}
              extras={(ids) => (active && ids.length === 1 && ids[0] === active.id ? [{ label: "Download text transcript", onPick: () => onExport(true) }, { label: "Download transcript JSON (may contain attachment references)", onPick: () => onExport(false) }] : [])}
            />
          )}
        </div>
      </aside>
      : null}
      <section className="flex min-w-0 flex-1 flex-col" data-browser-scope>
        <div className="chat-route-indicator mx-3 mt-2 flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2 text-xs" data-testid="active-routing-mode" data-mode={isOrchestrating ? "orchestrator" : "direct"} aria-live="polite">
          <span className="font-semibold uppercase tracking-wider text-muted">Execution</span>
          <strong className="text-accent">{isOrchestrating ? "Orchestrator" : "Direct"}</strong>
          <span className="text-muted">·</span>
          <span className="min-w-0 break-words font-semibold">{executionModelLabel}</span>
          {isOrchestrating ? <span className="text-muted">{consultHelpers?.length ?? 0} helper modules selected</span> : null}
        </div>
        {active?.branchFrom ? <p className="px-4 py-2 text-xs text-muted">Edited branch. <button type="button" className="min-h-9 px-2 underline" onClick={() => onPick(active.branchFrom!.chatId)}>Open source conversation</button></p> : null}
        <div className="chat-head px-4 pt-4" hidden={Boolean(active?.messages.length)}>
          <h2 className="font-display text-3xl font-bold">{active?.title || "AI Chat"}</h2>
         {active && customPersonality.trim() ? <p className="mt-1 text-sm text-muted">{active.title} is open in Chat. Its saved instructions are used for the next reply.</p> : null}
          {active?.temporary && <div className="text-xs text-muted">Excluded from workspace archives by default</div>}
          {active?.messages.some((message) => message.images?.some((image) => !image.dataUrl)) && <div className="text-xs text-muted">Some image copies are still loading or unavailable on this device. Their references remain included in the transcript.</div>}
          <details className="thread-mobile-tools mt-3">
            <summary className="min-h-11 cursor-pointer text-sm">Provider</summary>
            <ProviderPicker name="mind-provider-mobile" choices={choices} choice={providerChoice} onChoose={onProvider} logicRoutes={logicRoutes} grokVerified={grokVerified} />
            <div className="mt-3">
              {routeId === "grok" && <ModelTierPicker name="mind-tier-mobile" tier={modelTier} tierCatalog={tierCatalog} onChoose={onModelTier} logicRoute={logicRoute} logicRoutes={logicRoutes} onChooseLogic={onChooseLogic} />}
            </div>
          </details>
        </div>
        <details id="thread-chat-settings" className="thread-chat-settings" open={chatSettingsOpen}>
           <summary onClick={(event) => { event.preventDefault(); onChatSettingsToggle(!chatSettingsOpen); }}>Chat settings</summary>
            <ChatConnectionsRail connectedServices={connectedServices} systemStatus={systemStatus} />
            <details className="rail-pack">
              <summary>Tool and workspace activity</summary>
              <section className="glass-panel rounded-panel p-3 text-sm" data-testid="agent-activity-live">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold">Tool activity in this chat</p>
                  <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-semibold uppercase text-muted">
                    {toolTimeline.length ? toolActivityLabel(toolTimeline.map((row) => row.status)) : "Idle"}
                  </span>
                </div>
              </section>
              <div data-testid="chat-activity-detail"><ChatRailStatusDetails agentActivity={agentActivity} recentTasks={recentTasks} /></div>
            </details>
            <p className="text-sm text-muted">Only a configured provider can be selected. Another provider is not substituted.</p>
            {active && <ChatTranscriptReview key={active.id} chat={active} />}
            <ConversationComparison chats={chats} activeId={active?.id} onOpen={onPick} />
           <div className="mt-2">
             <ConversationStylePicker personalityId={personalityId} customPersonality={customPersonality} onChange={onPersonalityChange} onCustomStyleSelect={onCustomPersonalityChange} disabled={!active || busy} />
           </div>
           <ConversationStyleSettings
             active={active} busy={busy} personalityId={personalityId} onPersonalityChange={onPersonalityChange}
             customPersonality={customPersonality} onCustomPersonalityChange={onCustomPersonalityChange}
             styleLibrary={styleLibrary} onSaveCustomStyle={onSaveCustomStyle} onApplySavedStyle={onApplySavedStyle}
             onDuplicateSavedStyle={onDuplicateSavedStyle} onDeleteSavedStyle={onDeleteSavedStyle}
             onToggleSavedStyleFavorite={onToggleSavedStyleFavorite} onUpdateSavedStyle={onUpdateSavedStyle}
             onImportSavedStyles={onImportSavedStyles}
           />
          {active && (
            <div className="mt-3 max-w-xl space-y-2 rounded-panel border border-line p-3" data-testid="persistent-chat-mode">
              <label className="flex items-center gap-2 text-sm font-medium">
                <input type="checkbox" checked={persistentMode.enabled} disabled={busy || halted || active.temporary || active.archived || !active.agentId}
                  onChange={event => onPersistentModeChange({ ...persistentMode, enabled: event.target.checked })} />
                Persistent Mode
              </label>
              <p className="text-xs text-muted">Queues this bot chat as a durable hosted task. It continues only while the hosted worker is online. Model steps require exact approval and free-only dispatch; browser, Gmail and paid model actions remain paused for owner review.</p>
              {!active.agentId && <p className="text-xs text-muted">Open a saved bot chat from Agents to enable Persistent Mode.</p>}
              {persistentMode.enabled && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <label className="text-xs text-muted">Duration
                    <select className="mt-1 w-full rounded border border-line bg-bg p-2 text-sm text-fg" value={persistentMode.durationHours} onChange={event => onPersistentModeChange({ ...persistentMode, durationHours: Number(event.target.value) as 1 | 2 | 4 | 8 })}>
                      {[1,2,4,8].map(value => <option key={value} value={value}>{value} hour{value > 1 ? "s" : ""}</option>)}
                    </select>
                  </label>
                  <label className="text-xs text-muted">Owner check-in
                    <select className="mt-1 w-full rounded border border-line bg-bg p-2 text-sm text-fg" value={persistentMode.checkInMinutes} onChange={event => onPersistentModeChange({ ...persistentMode, checkInMinutes: Number(event.target.value) as 15 | 30 | 60 })}>
                      {[15,30,60].map(value => <option key={value} value={value}>{value} minutes</option>)}
                    </select>
                  </label>
                  <label className="text-xs text-muted">Model-call limit
                    <select className="mt-1 w-full rounded border border-line bg-bg p-2 text-sm text-fg" value={persistentMode.maxModelCalls} onChange={event => onPersistentModeChange({ ...persistentMode, maxModelCalls: Number(event.target.value) })}>
                      {[1,2,4,6,8].map(value => <option key={value} value={value}>{value} calls</option>)}
                    </select>
                  </label>
                </div>
              )}
            </div>
          )}
          {active && (
            <div className="mt-3 max-w-md" data-testid="memory-chat-toggle-header">
              <MemoryChatToggle memory={memoryChoice} onChange={onMemoryChange} disabled={busy || halted} />
            </div>
          )}
        </details>
        {active?.messages.length ? <ChatMessageSearch key={active.id} messages={active.messages} onOpen={openSearchResult} /> : null}
        <div
          ref={transcript}
          tabIndex={0}
          role="region"
          aria-label="Conversation history. Use arrow keys to scroll and Ctrl or Command plus End to jump to the latest message."
          aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight PageUp PageDown Home End Control+End Meta+End"
          data-testid="conversation-scroll-area"
          data-following={!detached}
          className="transcript-pane min-h-0 flex-1 overflow-auto p-4 focus-visible:outline focus-visible:outline-2"
          onClick={(event) => {
            const target = event.target;
            if (target instanceof Element && target.closest("button, a, input, textarea, select, [contenteditable='true'], [role='menu'], [role='menuitem']")) return;
            event.currentTarget.focus({ preventScroll: true });
          }}
          onWheel={(event) => {
            const pane = event.currentTarget;
            if (event.shiftKey && pane.scrollWidth > pane.clientWidth) {
              event.preventDefault();
              pane.scrollLeft += event.deltaY || event.deltaX;
              noteScrollInput();
            }
          }}
          onKeyDown={(event) => {
            const target = event.target;
            if (target instanceof Element && target.closest("button, a, input, textarea, select, [contenteditable='true'], [role='menu'], [role='menuitem'], [data-shortcut-capture='true']")) return;
            const pane = event.currentTarget;
            const step = 56;
            if ((event.ctrlKey || event.metaKey) && event.key === "End") {
              event.preventDefault();
              following.current = true;
              lastScrollInput.current = -Infinity;
              setDetached(false);
              pane.scrollTop = pane.scrollHeight;
              previousScrollTop.current = pane.scrollTop;
              savePosition(pane.scrollTop);
            } else if (event.key === "ArrowUp") { pane.scrollTop -= step; event.preventDefault(); }
            else if (event.key === "ArrowDown") { pane.scrollTop += step; event.preventDefault(); }
            else if (event.key === "ArrowLeft" && pane.scrollWidth > pane.clientWidth) { pane.scrollLeft -= step; event.preventDefault(); }
            else if (event.key === "ArrowRight" && pane.scrollWidth > pane.clientWidth) { pane.scrollLeft += step; event.preventDefault(); }
            else if (event.key === "PageUp") { pane.scrollTop -= pane.clientHeight * 0.85; event.preventDefault(); }
            else if (event.key === "PageDown") { pane.scrollTop += pane.clientHeight * 0.85; event.preventDefault(); }
            else if (event.key === "Home") { pane.scrollTop = 0; event.preventDefault(); }
            else if (event.key === "End") { pane.scrollTop = pane.scrollHeight; event.preventDefault(); }
            else if (event.key === " ") { pane.scrollTop += pane.clientHeight * 0.85; event.preventDefault(); }
          }}
          onWheelCapture={noteScrollInput}
          onTouchMoveCapture={noteScrollInput}
          onPointerDown={(event) => { if (event.target === event.currentTarget) noteScrollInput(); }}
          onKeyDownCapture={(event) => {
            if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) noteScrollInput();
          }}
          onFocusCapture={(event) => {
            if (event.target instanceof HTMLElement && event.target.matches("article.turn[id^='message-']")) {
              following.current = false;
              setDetached(true);
              savePosition(event.currentTarget.scrollTop);
            }
          }}
          onScroll={(event) => {
            const pane = event.currentTarget;
            const position = nextReadingPosition({ top: previousScrollTop.current, following: following.current }, {
              top: pane.scrollTop, height: pane.scrollHeight, viewport: pane.clientHeight,
              userInitiated: performance.now() - lastScrollInput.current < 350,
            });
            following.current = position.following;
            previousScrollTop.current = position.top;
            setDetached(!position.following);
            savePosition(position.top);
          }}
        >
        {detached && <div className="jump-to-latest-anchor pointer-events-none"><button type="button" className="jump-to-latest pointer-events-auto" onClick={() => {
          following.current = true;
          lastScrollInput.current = -Infinity;
          setDetached(false);
          const pane = transcript.current;
          if (pane) {
            pane.scrollTop = pane.scrollHeight;
            previousScrollTop.current = pane.scrollTop;
            savePosition(pane.scrollTop);
          }
        }}>Jump to latest</button></div>}
          <div ref={turns} className="chat-reading-column space-y-3">
          {copyError ? <p role="alert" className="text-sm text-danger">{copyError}</p> : null}
          <ChatMediaGallery messages={active?.messages} onUseInComposer={onSaveImage} onEditImagine={onEditImagine} onDownload={onDownloadImage} />
          {(!active || active.messages.length === 0) && !busy && (
            <div className="grid min-h-64 place-items-center text-center">
              <ChatEmptyHero
                title={chatRoute.fromBot ? `${presentationRouteLabel} · ${chatRoute.modelTier}` : presentationRouteLabel}
                subtitle={active?.agentId ? "This conversation belongs to the bot." : undefined}
              />
            </div>
          )}
          {renderedMessages.hiddenCount > 0 ? <button type="button" className="min-h-11 w-full rounded-panel border border-line px-4 text-sm" onClick={() => {
            const pane = transcript.current; const height = pane?.scrollHeight ?? 0; const top = pane?.scrollTop ?? 0;
            const count = messageCount + INITIAL_MESSAGE_WINDOW;
            following.current = false;
            lastScrollInput.current = -Infinity;
            setDetached(true);
            setExpandedHistory({ chatId, count });
            savePosition(top, count);
            requestAnimationFrame(() => {
              if (pane) {
                pane.scrollTop = top + pane.scrollHeight - height;
                previousScrollTop.current = pane.scrollTop;
                savePosition(pane.scrollTop, count);
              }
            });
          }}>Load earlier messages ({renderedMessages.hiddenCount})</button> : null}
          {renderedMessages.messages.filter((msg) => !dismissedMessages.has(msg.id)).map((msg) => {
            const last = active?.messages.at(-1);
            return (
            <article key={msg.id} id={"message-" + msg.id} tabIndex={-1} className={`turn w-full max-w-none px-1 py-2 text-sm ${msg.role === "user" ? "turn-user" : "turn-assistant"}`}>
              {msg.role === "user" ? <p className="mb-1 text-xs text-muted">You · {stamp(msg.at)}</p> : <div className="turn-meta mb-1 flex flex-wrap items-center gap-2 text-xs text-muted"><span className="chat-model-badge" data-testid="model-router-badge">{[msg.provider, msg.model].filter(Boolean).join(" · ") || (msg.deliveryRoute ? [msg.deliveryRoute.provider, msg.deliveryRoute.model ?? msg.deliveryRoute.tier].filter(Boolean).join(" · ") : "Assistant · model unreported")}</span><span className="turn-timestamp">{stamp(msg.at)}</span></div>}
              {msg.partialReply ? <details className="mb-3 rounded-panel border border-line p-3" open><summary>Incomplete response · not included as a completed answer</summary><MessageBody text={msg.partialReply} /><button type="button" className="min-h-11 px-3 text-xs" onClick={() => { void copyReply(msg.id, "partial", msg.partialReply!); }}>{copiedReply?.id === msg.id && copiedReply.kind === "partial" ? "Copied incomplete response" : "Copy incomplete response"}</button></details> : null}
              {msg.delivery && !(busy && msg.delivery === "submitted" && last?.id === msg.id) && (
                <p className="mb-1 text-xs text-muted" role="status">
                  {msg.deliveryRoute && <span>Requested {msg.deliveryRoute.provider} · {msg.deliveryRoute.model ?? msg.deliveryRoute.tier}. </span>}
                  {msg.delivery === "stopped" ? "Stopped. Received text is retained as incomplete. The provider outcome may still be unknown." : msg.delivery === "failed" ? "No completed reply was saved for this message." : "No finished reply was saved. The provider may already have received this message."}
                </p>
              )}
              {editingId === msg.id ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (busy || !editDraft.trim()) return;
                    setEditError(null);
                    void onEdit(msg.id, editDraft).then((accepted) => {
                      if (accepted) { setEditingId(null); setEditError(null); }
                    }).catch(() => {
                      setEditError("Could not start a new branch for this edit. Your draft text is still preserved.");
                    });
                  }}
                >
                  <textarea aria-label="Edit message" value={editDraft} onChange={(event) => setEditDraft(event.target.value)} rows={3} className="w-full rounded-panel border border-line bg-bg px-3 py-2 text-sm" />
                  {editError ? <p className="mt-1 text-xs text-danger" role="alert">{editError}</p> : null}
                  <p className="mt-1 text-xs text-muted">This starts a new conversation from this message. Your original conversation stays intact.</p>
                  <div className="mt-2 flex gap-2">
                    <button type="submit" className="min-h-11 rounded-panel bg-accent px-3 text-sm font-semibold text-accent-ink" disabled={!editDraft.trim() || busy}>Send as new branch</button>
                    <button type="button" className="min-h-11 px-3 text-sm" onClick={() => { setEditingId(null); setEditError(null); }}>Cancel</button>
                  </div>
                </form>
              ) : (
                <>
                  {msg.role === "assistant" ? <AnswerTabs text={msg.content} images={msg.images} onEditImagine={(src) => onEditImagine(src)} onSaveImage={onSaveImage} onDownloadImage={onDownloadImage} /> : <MessageBody text={msg.content} images={msg.images} onEditImagine={(src) => onEditImagine(src)} onSaveImage={onSaveImage} onDownloadImage={onDownloadImage} />}
                  {msg.role === "assistant" && msg.model === "local-tool" && workspaceCards?.(msg.content)}
                  {msg.videoUrl ? <video className="owner-video mt-2" src={msg.videoUrl} controls playsInline preload="metadata" /> : null}
                </>
              )}
              {(msg.replyVersions && msg.replyVersions.length > 1 || msg.contextReceipt || msg.voiceStages || msg.deliveryMode || msg.consultation?.length || msg.skillReceipts?.length || msg.researchRefs?.length || msg.memoryUsedIds?.length || msg.requestedModel && msg.model !== msg.requestedModel) ? (
                <details className="mt-2 text-xs text-muted">
                  <summary className="w-fit cursor-pointer py-2">Response details</summary>
                  <div className="grid min-w-0 gap-2 pl-3">
              {msg.replyVersions && msg.replyVersions.length > 1 ? <details className="mb-2 text-sm"><summary>Answer versions ({msg.replyVersions.length})</summary><label>Use version <select className="min-h-11 border border-line rounded-panel bg-surface px-2" aria-label="Answer version" value={msg.selectedReplyVersionId} disabled={busy} onChange={(event) => onReplyVersion?.(msg.id, event.target.value)}>{msg.replyVersions.map((version, index) => <option key={version.id} value={version.id}>{index + 1} · {version.provider ?? version.model ?? "Provider unreported"} · {stamp(version.at)}</option>)}</select></label><div className="mt-2 grid gap-3 md:grid-cols-2">{msg.replyVersions.map((version, index) => <details key={version.id} className="rounded-panel border border-line p-2"><summary>Compare version {index + 1}</summary><MessageBody text={version.content} /></details>)}</div></details> : null}
              {msg.contextReceipt && ("version" in msg.contextReceipt ? <ContextReceiptDetails receipt={msg.contextReceipt} /> :
                <details><summary>Conversation context</summary><p>{msg.contextReceipt.includedMessages} of {msg.contextReceipt.availableMessages} messages included, {msg.contextReceipt.omittedMessages} omitted.</p>
                  {msg.contextReceipt.imageWarnings.map((warning, index) => <p key={index}>{warning}</p>)}</details>)}
              {msg.voiceStages && <VoiceStageReceipt receipt={msg.voiceStages} />}
              {msg.deliveryMode && <p className="text-xs text-muted">Delivery: {msg.deliveryMode === "streamed" ? "provider stream" : "completed response buffered by this route"}</p>}
              {msg.consultation?.length ? <details className="text-xs"><summary className="min-h-11 cursor-pointer">Consultation · {msg.consultation.length} selected helpers</summary>{msg.consultation.map((item) => <div key={item.id} className="my-2 rounded-panel border border-line p-2"><p>{item.id} · {item.ok ? "returned" : "failed"}{item.truncated ? ` · excerpt from ${item.originalCharacters} characters` : ""}</p><p>{item.error}</p><pre className="max-h-64 overflow-auto whitespace-pre-wrap">{item.text}</pre></div>)}</details> : null}
              {msg.skillReceipts?.length ? <details className="mb-2 text-xs text-muted"><summary className="min-h-11 cursor-pointer">Skills considered ({msg.skillReceipts.length})</summary><ul>{msg.skillReceipts.map((item) => <li key={item.skillId}>{item.skillId} · version {item.version} · {skillReceiptSummary(item)}</li>)}</ul></details> : null}
              {msg.researchRefs?.length ? <details className="mb-2 text-xs text-muted"><summary>Saved research references</summary><ul>{msg.researchRefs.map((item) => <li key={`${item.reportId}:${item.version}`}>{item.question} · version {item.version} · {item.reportId} · retrieved {stamp(item.at)}</li>)}</ul></details> : null}
              {msg.memoryUsedIds?.length ? <details className="mb-2 text-xs text-muted"><summary>{msg.memoryUsedIds.length} memory sources used for this response</summary><ul>{msg.memoryUsedIds.map((id) => <li key={id}>{id}</li>)}</ul></details> : null}
              {msg.requestedModel && msg.model !== msg.requestedModel && (
                <p className="mb-1 break-words text-xs text-muted">Requested {msg.requestedModel}</p>
              )}
                  </div>
                </details>
              ) : null}
              <div className="turn-actions mt-2 flex flex-wrap items-center gap-2" role="toolbar" aria-label="Reply actions">
                {msg.kind === "error" ? (
                  <>
                    <ChatRetryReview key={`${active?.id}:${msg.id}`} chatId={active?.id ?? ""} messages={active?.messages ?? []} errorId={msg.id} busy={busy} halted={halted} onRetry={onRetry} />
                    <button type="button" className="min-h-11 rounded-full px-3 text-xs" onClick={() => onViewAudit(null)}>View log</button>
                    <button type="button" className="min-h-11 rounded-full px-3 text-xs" onClick={() => setDismissedMessages((current) => new Set([...current, msg.id]))}>Dismiss</button>
                  </>
                ) : null}
                {msg.kind === "error" ? null : <>
                <button
                  type="button"
                  className="min-h-11 rounded-full px-3 text-xs"
                  onClick={() => { void copyReply(msg.id, "message", msg.content); }}
                >
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap">{copiedReply?.id === msg.id && copiedReply.kind === "message" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}{copiedReply?.id === msg.id && copiedReply.kind === "message" ? "Copied" : "Copy"}</span>
                </button>
                {msg.role === "assistant" && (
                  <button type="button" className="inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs" onClick={() => (speaking && speakingMessageId === msg.id ? onStopSpeak?.() : onSpeak(msg.content, msg.id))}>
                    <Volume2 size={20} strokeWidth={1.75} /> {replyActions({ role: "assistant", busy: false, speaking: speaking && speakingMessageId === msg.id, hasSources: replyHasSources(msg.content) }).includes("stop-playback") ? "Stop" : "Read aloud"}
                  </button>
                )}
                {msg.role === "assistant" && last?.id === msg.id && (
                  <button type="button" className="min-h-11 rounded-full px-3 text-xs" onClick={onRegenerate} disabled={busy || halted}>
                    Regenerate
                  </button>
                )}
                {msg.role === "assistant" && (
                  <details className="relative">
                    <summary className="chat-button chat-button--ghost" aria-label="More">⋯</summary>
                    <div className="absolute bottom-12 left-0 z-20 flex max-h-[min(60dvh,24rem)] w-56 max-w-[calc(100vw-2rem)] flex-col overflow-y-auto overscroll-contain rounded-2xl border border-line bg-bg p-1">
                      {!active?.temporary && <label className="px-3 py-2 text-xs">Rate this reply
                        <select aria-label="Rate this reply" value={ratings.find((rating) => rating.messageId === msg.id)?.score ?? ""} onChange={(event) => {
                          const score = Number(event.target.value);
                          if (score >= 1 && score <= 5) onRate(msg.id, score as 1 | 2 | 3 | 4 | 5, msg.model ?? null);
                        }}>
                          <option value="" disabled>Choose rating</option>
                          {[1, 2, 3, 4, 5].map((score) => <option key={score} value={score}>{score} / 5</option>)}
                        </select>
                      </label>}
                      {renderWorkHandoff?.(msg.id)}
                      <button type="button" className="min-h-11 px-3 text-left text-xs" onClick={() => onOpenHuman(msg.content)}>Open in Intelligence</button>
                      {replyHasSources(msg.content) ? <ul className="space-y-1 px-3 py-2 text-xs">{replySourceLinks(msg.content).map((source) => <li key={source.href}><a className="break-all text-accent underline" href={source.href} target="_blank" rel="noopener noreferrer">{source.label}</a></li>)}</ul> : null}
                      <ul className="max-h-48 space-y-1 overflow-auto px-3 py-2 text-xs" aria-label="Capabilities">
                        {replyCapabilityLines().map((line) => <li key={line}>{line}</li>)}
                      </ul>
                      <p className="px-3 py-2 text-xs">Device actions stay unverified until the PC or phone runs them.</p>
                    </div>
                  </details>
                )}
                {msg.role === "user" && (
                  <button
                    type="button"
                    className="turn-action turn-action--user-edit min-h-10 min-w-10 rounded-full px-3 text-xs font-medium"
                    disabled={busy || halted}
                    onClick={() => {
                      setEditingId(msg.id);
                      setEditDraft(msg.content);
                    }}
                  >
                    Edit
                  </button>
                )}
                {msg.role === "user" && active?.memory === "on" && (
                  <button type="button" className="min-h-11 text-xs text-accent" onClick={() => onSave(msg.content)}>Save as chat memory</button>
                )}
                </>}
              </div>
              {msg.role === "assistant" && msg.memorySaved === true ? (
                <div className="mt-2">
                  <MemorySavedIndicator memorySaved={true} savedMemoryId={msg.savedMemoryId} />
                </div>
              ) : null}
            </article>
            );
          })}
          {toolTimeline.length > 0 && <div data-testid="executing-tools"><ChatToolActivity key={active?.id} rows={toolTimeline} now={timelineNowMs} onViewAudit={onViewAudit} /></div>}
          {browserActivity}
          {error && <p className="rounded-panel border border-line bg-surface px-3 py-2 text-sm text-danger" role="status">{error}</p>}
          {videoStatus && <p data-testid="video-operation-status" role="status" className={`rounded-panel border border-line bg-surface px-3 py-2 text-sm ${videoStatus.failed ? "text-danger" : "text-muted"}`}>{videoStatus.text}</p>}
          {busy && liveText && (
            <article className="turn turn-assistant w-full max-w-none px-1 py-2 text-sm">
              <p className="mb-1 flex items-center gap-2 text-xs text-muted"><span className="chat-model-badge chat-model-badge--live" data-testid="model-router-badge-live">{modelTier}</span> · writing</p>
              <div className="chat-live-answer"><MessageBody text={liveText} /><span className="chat-streaming-cursor" aria-hidden="true" /></div>
            </article>
          )}
          {busy && !liveText && toolTimeline.length === 0 && (
            <div className="turn turn-assistant w-full max-w-none px-1 py-2" role="status">
              <p className="text-xs text-muted">{active?.messages.at(-1)?.content.startsWith("/video") ? "Rendering the video." : active?.messages.at(-1)?.content.startsWith("/imagine") ? "Creating the image." : <span className="chat-routing-state" data-testid="chat-routing-state"><span className="chat-routing-dot" aria-hidden="true" />Routing…</span>}</p>
            </div>
          )}
          {voiceListening ? <div className="flex items-center gap-2"><VoiceLevelMeter level={voiceLevel} listening={voiceListening} /></div> : null}
        </div>

        </div>
        {lastReply ? (
          <FollowUpSuggestions draft={draft} onPick={setDraft} allowImage={lastReply.kind !== "error" && !lastReply.content.startsWith("/imagine")} />
        ) : null}
        <form
          className="floating-composer command-card composer-dock thread-composer p-3" data-composer="floating" data-expanded={composerExpanded ? "true" : "false"}
          data-mind-chat-composer
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && !halted) onSend();
          }}
          onDragOver={(event) => {
            if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
          }}
          onDrop={(event) => {
            event.preventDefault();
            const files = Array.from(event.dataTransfer?.files ?? []).filter((file) => (file.type || "").startsWith("image/") || /\.(png|jpe?g|gif|webp)$/i.test(file.name));
            for (const file of files.slice(0, 5)) onAddImageFile(file);
          }}
        >
          <button type="button" className="composer-expand-toggle min-h-10 min-w-10 self-end rounded-full px-3 text-xs md:hidden" aria-expanded={composerExpanded} onClick={() => setComposerExpanded((value) => !value)}>{composerExpanded ? "Compact draft" : "Expand draft"}</button>
          {canStop && (
            <div className="mb-2 flex justify-end">
              <button type="button" className="chat-pill min-h-11 border border-line px-3 text-sm" data-testid="stop-reply" onClick={onStop}>Stop this reply</button>
            </div>
          )}
          {selectedTool && <ToolArguments schema={selectedTool.inputSchema} running={toolRunning} draft={draft} onEmpty={() => setDraft("{}")} />}
          {notice && (cue.length > 0 || notice.startsWith("This draft is available in this tab only.") || notice.startsWith("The previous command is still being checked.")) && (
            <p className="mb-2 px-2 text-sm text-muted" role="status" data-testid="cue-notice">{notice}</p>
          )}
          <div className="thread-draft">
          {onPickModule && (!active || active.messages.length === 0) ? <ModuleSuggestions draft={draft} onPick={onPickModule} /> : null}
          <textarea
            ref={composerInput}
            data-testid="chat-composer-input"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (shouldSubmit(event.nativeEvent)) {
                event.preventDefault();
                if (!busy && !halted) event.currentTarget.form?.requestSubmit();
              }
            }}
            onPaste={(event) => {
              const items = Array.from(event.clipboardData?.items ?? []);
              const imageItems = items.filter((item) => item.type.startsWith("image/"));
              if (imageItems.length > 0) {
                event.preventDefault();
                for (const item of imageItems.slice(0, 5)) {
                  const file = item.getAsFile();
                  if (file) onAddImageFile(file);
                }
                return;
              }
              const pasted = event.clipboardData?.getData("text/plain") ?? "";
              if (pasted.length > LONG_TEXT_PASTE_THRESHOLD && onCaptureLongTextPaste(pasted)) event.preventDefault();
            }}
            placeholder={selectedTool ? "Tool arguments in JSON" : `Message (${active?.botTier ?? modelTier})...`}
            aria-label="Message"
            rows={3}
            className="input-glow min-h-11 w-full resize-none rounded-xl bg-transparent px-1 text-sm outline-none"
          />
          {active?.botKnowledge ? <p className="mt-1 text-xs text-muted">This chat sends its copied bot note. Saved memory stays off.</p> : null}
          {active?.botProvider || active?.botTier ? <p className="mt-1 text-xs text-muted">This chat uses {active.botProvider ?? "Chat’s provider"} · {active.botTier ?? "Chat’s tier"}. The picker above is not changed.</p> : null}
          <AttachmentChips images={pendingImages} onRemove={onRemoveImage} onEditImagine={(image) => onEditImagine(image.dataUrl)} />
          {stagedName && <StagedTextActions name={stagedName} label="Staged:" onExport={onExportStaged} onRemove={onRemoveStaged} />}
          {context && active?.memory === "on" && !active.temporary && !active.agentId && onConversationRecallChange && (
            <label className="flex items-center gap-2 px-2 py-1 text-sm">
              <input type="checkbox" disabled={busy || halted || active.contextPolicy?.history === false}
                checked={active.contextPolicy?.history !== false && (active.contextPolicy?.projectConversations ?? !active.projectId)}
                onChange={event => onConversationRecallChange(event.target.checked)} />
              Use relevant excerpts from other {active.projectId ? "chats in this project" : "personal chats"}
            </label>
          )}
          {context && (
            <p className="mt-2 text-xs text-muted">
              Memory is {memoryChoice}. {memoryChoice === "off" ? (active?.botKnowledge ? "Saved memory stays off. This chat still sends its copied bot note and does not read other notes." : "This chat cannot read or save notes.") : "This chat can use saved notes and relevant excerpts. To read a thread in order, ask: read chat “Title” page 1."} Mode is {mode === "ask" ? "Ask" : "Automatic"}. Deletes still ask you.
            </p>
          )}
          {tools && (
            <div className="mt-2 rounded-panel border border-line bg-bg p-3 text-sm">
              <MenuCluster label="Inspect">
                <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-left text-sm" style={menuChip} onClick={onDoctor}>Run REA doctor</button>
                <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-left text-sm" style={menuChip} onClick={onAnalyze}>Inspect a file with REA</button>
              </MenuCluster>
              <p className="text-xs text-muted">Chat and coding use the selected text model. Image generation uses {imagineModel} through the xAI image adapter; free-only mode blocks it. Video is not called.</p>
            </div>
          )}
          </div>
          <div className="composer-toolbar mt-2 flex flex-wrap items-center gap-2">
            <ComposerMore testId="composer-more-menu">
                <MenuCluster label="Files">
                  {composerExtras}
                  {onBrowsePlugins && <button type="button" style={menuChip} onClick={onBrowsePlugins}>Plugins</button>}
                  <button type="button" className="inline-flex items-center gap-2 rounded-panel border border-line/80 bg-white/5 px-3 text-sm" style={menuChip} onClick={onAttach}>
                    <Paperclip className="size-4" /> Attach
                  </button>
                  <button type="button" className="inline-flex items-center gap-2 rounded-panel border border-line/80 bg-white/5 px-3 text-sm" style={menuChip} onClick={onAttachImage}>
                    <Image className="size-4" /> Image
                  </button>
                  <button type="button" className="inline-flex items-center gap-2 rounded-panel border border-line/80 bg-white/5 px-3 text-sm" style={menuChip} onClick={onOpenCamera}>
                    <Camera className="size-4" /> Camera
                  </button>
                  {driveConnected ? (
                    <button type="button" className="inline-flex items-center gap-2 rounded-panel border border-line/80 bg-white/5 px-3 text-sm" style={menuChip} onClick={onOpenCloud}>
                      Drive
                    </button>
                  ) : null}
                </MenuCluster>
                <MenuCluster label="Create">
                  <label className="grid gap-1 text-xs text-muted">Image-generation model
                    <select aria-label="Image generation model" className="min-h-11 max-w-full rounded-panel border border-line bg-bg px-3 text-sm text-fg" value={imagineModel} onChange={event => onImagineModelChange(event.target.value as GrokImagineModel)}>
                      {(["grok-imagine-image", "grok-imagine-image-2.0"] as const).map(model => <option key={model} value={model}>{model} · image generation</option>)}
                    </select>
                  </label>
                  <p className="max-w-sm text-xs text-muted">Only models supported by this image adapter are shown. Nemotron is text-only; image generation may incur xAI API charges.</p>
                  <button type="button" className="inline-flex items-center gap-2 rounded-panel border border-line/80 bg-white/5 px-3 text-sm" style={menuChip} disabled={busy || halted} onClick={onImagine}>
                    Imagine
                  </button>
                </MenuCluster>
                <MenuCluster label="Workspace">
                  <button type="button" className="min-h-11 rounded-panel border border-line/80 bg-white/5 px-3 text-sm" style={menuChip} onClick={() => { setTools(false); setContext((open) => !open); document.querySelectorAll("details.composer-more[open]").forEach((node) => node.removeAttribute("open")); }}>Add Context</button>
                  <button type="button" className="min-h-11 rounded-panel border border-line/80 bg-white/5 px-3 text-sm" style={menuChip} onClick={() => { setContext(false); setTools((open) => !open); document.querySelectorAll("details.composer-more[open]").forEach((node) => node.removeAttribute("open")); }}>Tools</button>
                </MenuCluster>
                <MenuCluster label="Chat" wide>
                  <button type="button" className="min-h-11 rounded-panel border border-line/80 bg-white/5 px-3 text-sm" style={menuChip} onClick={onDelete} disabled={!active}>Delete</button>
                  <button type="button" className="min-h-11 rounded-panel border border-line/80 bg-white/5 px-3 text-sm" style={menuChip} onClick={() => onMemoryChange(memoryChoice === "on" ? "off" : "on")} disabled={!active || busy || halted} aria-label={memoryChoice === "on" ? "Memory on for this chat" : "Don't use memory for this chat"}>{memoryChoice === "on" ? "Memory on" : "Memory off"}</button>
                  <ComposerEffortControl mode={composerEffort} onChoose={onComposerEffort} consultModules={consultModules} consultModel={consultModel} onConsultModel={onConsultModel} consultHelpers={consultHelpers} onConsultHelper={onConsultHelper} />
                  <div className="min-w-0 flex-1">
                    <ConversationStylePicker personalityId={personalityId} customPersonality={customPersonality} onChange={onPersonalityChange} onCustomStyleSelect={onCustomPersonalityChange} disabled={!active || busy} compact />
                  </div>
                </MenuCluster>
            </ComposerMore>
            <div className="legacy-composer-voice"><VoiceLevelMeter level={voiceLevel} listening={voiceListening} />
            <BrowserDictationControl
              state={dictationState}
              level={dictationLevel}
              elapsedSec={dictationElapsed}
              disabled={dictationDisabled}
              onMicClick={onDictationMic}
              onStop={onDictationStop}
              onCancel={onDictationCancel}
            />
            <VoiceModeButton pressed={voiceOverlayOpen} onClick={onOpenVoiceMode} />
            <VoiceWaveform level={voiceLevel} active={voiceListening || speaking} className="ml-auto" />
            <button type="button" title={voiceMicAriaLabel(voiceListening)} className={`grid size-11 place-items-center rounded-panel border border-line ${voiceListening ? "bg-accent text-accent-ink" : ""}`} onClick={onListen} aria-label={voiceMicAriaLabel(voiceListening)} aria-keyshortcuts={VOICE_TOGGLE_SHORTCUT.ariaKeyshortcuts} aria-pressed={voiceListening}>
              {voiceListening ? <Square className="size-4" aria-hidden="true" /> : <Mic className="size-4" aria-hidden="true" />}
            </button>
            <button type="button" className="grid size-11 place-items-center rounded-panel border border-line text-muted" onClick={onToggleMute} aria-label={voiceMuted ? "Unmute microphone" : "Mute microphone"} aria-pressed={voiceMuted} disabled={!voiceListening} data-testid="voice-mute-mobile">
              {voiceMuted ? <MicOff className="size-4" aria-hidden="true" /> : <Mic className="size-4" aria-hidden="true" />}
            </button>
            <button type="button" className="min-h-11 rounded-panel border border-line/80 bg-white/5 px-3 text-sm" disabled={!lastReply && !speaking} onClick={() => (speaking ? onStopSpeak?.() : lastReply && onSpeak(lastReply.content, lastReply.id))}>
              {speaking ? "Stop" : "Read aloud"}
            </button></div>

            <ComposerQueue scopeToken={JSON.stringify([active?.id, active?.temporary])} title="Chat queue" items={cue} deviceTransfer={deviceQueue} canQueue={canQueue}
              description="Waiting messages follow a successful reply in this conversation. Held messages return to the composer for review."
              canRestore={!draft.length && pendingImages.length === 0 && !stagedName}
              onQueue={onQueue} onRemove={onDropCue} onMove={onMoveCue} onEdit={onEditCue} onPause={onHoldCue} onRestore={onRestoreCue} />
            <button type={busy ? "button" : "submit"} onClick={busy ? onStop : undefined} disabled={halted || (!busy && !draft.trim() && pendingImages.length === 0 && !stagedName)} className="composer-send min-h-11 min-w-16 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink disabled:opacity-50">{busy ? "Stop" : "Send"}</button>
            <button type="button" className="composer-mic-dictate inline-flex min-h-11 items-center gap-2 rounded-full border border-line px-3 text-sm" data-testid="composer-mic-dictate" aria-label="Dictate into message field" title="Mic types into the field. It does not open Speak." onClick={onDictationMic}>
              <Mic className="size-4" aria-hidden="true" /> Mic
            </button>
            <button type="button" className="gpt-voice inline-flex min-h-11 items-center gap-2 rounded-full bg-[#2f6bff] px-3 text-sm text-white" aria-label="Speak" title="Speak is the call. It does not type into the field." onClick={() => onOpenSpeak?.()}>
              <Volume2 className="size-4" /> Speak
            </button>
          </div>
          <div className="composer-voice-chrome" data-testid="composer-voice-chrome" hidden aria-hidden="true">
            <p className="text-xs text-muted" role="status">{chromeNote}</p>
            <div className="composer-voice-chrome__row">
              <PreviewDictationPill
                state={voiceListening ? "recording" : "idle"}
                level={voiceLevel}
                elapsedSec={voiceListening ? dictationTick : 0}
                onStart={() => {
                  setChromeNote("Dictate uses this chat’s microphone. It does not start a live voice provider.");
                  onListen();
                }}
                onStop={() => {
                  setChromeNote("Dictation stopped. No voice provider is connected.");
                  (onListenStop ?? onListen)();
                }}
                onCancel={() => {
                  setChromeNote("Dictation cancelled. No voice provider is connected.");
                  (onListenStop ?? onListen)();
                }}
              />
              <ComposerBar
                className="composer-voice-chrome__bar"
                model={previewModel}
                modelMenuOpen={previewModelOpen}
                dictationState={voiceListening ? "recording" : "idle"}
                speakState="off"
                level={voiceListening ? voiceLevel : 0}
                placeholder="Preview only — not a second composer"
                askSlot={<span className="text-xs text-muted">Preview only. This chip does not change the chat model or send a message.</span>}
                onPlus={() => markPreview("Add attachment")}
                onModelToggle={() => setPreviewModelOpen((open) => !open)}
                onModelSelect={(id) => {
                  setPreviewModel(id);
                  setPreviewModelOpen(false);
                  markPreview("Model chip");
                }}
                onDictate={() => setChromeNote("Use the single Speak control for a realtime conversation.")}
                onSpeak={() => markPreview("Speak")}
              />
              <LiveSpeakControl
                state="off"
                level={0}
                label="Not connected"
                onToggle={() => markPreview("Live speak")}
                onMute={() => markPreview("Live speak mute")}
                onEnd={() => markPreview("Live speak end")}
              />
            </div>
            <VoiceModeStage
              open
              overlay={false}
              state="idle"
              level={0}
              modeLabel="Preview only — no voice provider is connected."
              muted={false}
              onMute={() => markPreview("Voice mode mute")}
              onEnd={() => markPreview("Voice mode end")}
            />
            <PresentationalLiveVoiceBar
              state="off"
              level={0}
              placeholder="Preview only — not a live call"
              askSlot={<span className="text-xs text-muted">Preview only. Not a connected voice session. Type in the composer above.</span>}
              onMute={() => markPreview("Live bar mute")}
              onEnd={() => markPreview("Live bar end")}
              onSpeaker={() => markPreview("Speaker")}
              onScreenShare={() => markPreview("Screen share")}
              onSettings={() => markPreview("Voice settings")}
              onPlus={() => markPreview("Add attachment")}
              onPlusItem={(id) => markPreview(`Add ${id}`)}
              onAskFocus={() => markPreview("Live bar ask")}
            />
          </div>
        </form>
      </section>
      <aside className="hidden w-72 shrink-0 flex-col gap-3 overflow-auto border-l border-line/70 p-3 xl:flex" data-testid="chat-right-rail">
        <section className="glass-panel rounded-panel p-3">
          <ProviderPicker name="mind-provider-side" choices={choices} choice={providerChoice} onChoose={onProvider} logicRoutes={logicRoutes} grokVerified={grokVerified} />
        </section>
        <details className="rail-pack">
          <summary>Mode</summary>
          <section className="glass-panel rounded-panel p-3">
            {routeId === "grok" && <ModelTierPicker name="mind-tier-side" tier={modelTier} tierCatalog={tierCatalog} onChoose={onModelTier} logicRoute={logicRoute} logicRoutes={logicRoutes} onChooseLogic={onChooseLogic} />}
          </section>
        </details>
        <details className="rail-pack">
          <summary>This chat</summary>
          <section className="glass-panel rounded-panel p-3">
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => onComposerMode("ask")} className={`min-h-11 rounded-panel px-3 text-left text-sm ${mode === "ask" ? "bg-accent text-accent-ink tile-active" : "bg-surface-2/80"}`} style={menuChip}>Ask</button>
            <button type="button" onClick={() => onComposerMode("automatic")} className={`min-h-11 rounded-panel px-3 text-left text-sm ${mode === "automatic" ? "bg-accent text-accent-ink tile-active" : "bg-surface-2/80"}`} style={menuChip}>Automatic</button>
          </div>
          </section>
          <section className="glass-panel rounded-panel p-3" data-testid="memory-chat-toggle-rail">
          <MemoryChatToggle memory={memoryChoice} onChange={onMemoryChange} disabled={!active || busy || halted} />
          <p className="mt-2 text-xs text-muted">Off means this chat cannot read or save notes.</p>
        </section>
        </details>
        <section className="glass-panel rounded-panel p-3 text-sm">
          <p className="font-semibold">{active?.title ?? "New session"}</p>
          <p className="text-xs text-muted">On this device · Memory {memoryChoice}</p>
        </section>
        <div className={`voice-zone-rail ${speaking ? "is-live" : ""}`} aria-label="Voice controls">
          <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-full border border-line/80 px-3 text-sm" onClick={onDictationMic} aria-label="Mic" title="Mic types into the field. It does not open Speak.">
            <Mic className="size-4" /> Mic
          </button>
          <span className="waveform" aria-hidden="true"><span /><span /><span /><span /><span /></span>
          <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-full border border-line/80 px-3 text-sm" onClick={() => onOpenSpeak?.()} aria-label="Speak" title="Speak is the call. It does not type into the field.">
            <Volume2 className="size-4" /> Speak
          </button>
        </div>
      </aside>
    </div>
  );
}

function chatBucket(chat: Chat) {
  return conversationSection(chat);
}
