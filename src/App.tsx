import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import './App.css'
import './styles/catherder.css'
import {
  commitChanges,
  createSession,
  deleteWorktree,
  discardChanges,
  getGitCommitFiles,
  getGitFileDiff,
  getGitOutgoingChanges,
  getGitOutgoingFileDiff,
  getGitSnapshot,
  getEnvironment,
  getPiSettings,
  getCompactionInput,
  getPiCompactionPrompts,
  getQuotas,
  improvePrompt,
  openExplorer,
  openSession,
  openTerminal,
  openVSCode,
  connectionLoad,
  managerEventStreamState,
  managerStreamSilenceMs,
  postClientLog,
  pullCommits,
  pushCommits,
  refreshEnvironment,
  refreshQuotas,
  getBasaltDetails,
  resetQuota,
  setEnvironmentToolActive,
  setQuotaAutostart,
  resetGitCommit,
  restartManager,
  revertGitCommit,
  savePrompt,
  sendPiCommand,
  setManagerEventFocus,
  subscribeManagerEvents,
  updatePiSetting,
  savePiSettingsDocument,
} from './api.ts'
import type { QuotaResetTarget, RequestCause } from './api.ts'
import {
  GitRefreshQueue,
  sameGitSnapshot,
  toolMayChangeGitState,
} from './features/git/git-refresh.ts'
import { createSessionRefreshBatcher } from './features/workspace/session-refresh-batch.ts'
import type { PiSettingsScope, PiSettingsSnapshot, PiSettingValue } from '../shared/pi-settings.ts'
import { quotaRefreshAllowed } from '../shared/quota-refresh.ts'
import type {
  BrowserSessionInfo,
  GitSnapshot,
  JsonObject,
  ManagerRuntimeStatus,
  QuotaSnapshot,
  SessionEnvironmentSnapshot,
  SessionSnapshot,
  SessionSummary,
} from '../shared/types.ts'
import { compactionContinuesRun } from '../shared/compaction.ts'
import { ACTIVITY_DETAIL_STATUS_KEY } from '../shared/extension-status.ts'
import { isObject } from '../shared/is-object.ts'
import { placeholderSessionTitle } from '../shared/session-title.ts'
import { countCompactions, countMediaAttachments } from './features/composer/composer-utils.ts'
import { ChatTopBar } from './features/composer/status-bar/ChatTopBar.tsx'
import { canAutoFocusComposer } from './features/composer/composer-focus.ts'
import { Composer } from './features/composer/Composer.tsx'
import { ToastStack, type Toast } from './features/notifications/ToastStack.tsx'
import {
  connectingCause,
  sessionActivity,
  sessionStatusAfterSnapshot,
  type PiConnection,
} from './features/conversation/activity.ts'
import { LiveConversation } from './features/conversation/Conversation.tsx'
import { OpenUiDraftContext } from './features/conversation/openui-draft.ts'
import {
  PendingQuestionsContext,
  type PendingQuestions,
} from './features/conversation/ask-user-question.ts'
import {
  CompactionDialog,
  type ManualCompactionOptions,
} from './features/conversation/CompactionDialog.tsx'
import { isCompactionActive } from './features/conversation/compaction.ts'
import {
  conversationViewFromStorage,
  reasoningViewFromStorage,
  turnViewFromStorage,
  type ConversationView,
  type ReasoningView,
  type TurnView,
} from './features/conversation/message-display.ts'
import { useConversationRuntime } from './features/conversation/useConversationRuntime.ts'
import { workload } from './features/diagnostics/workload.ts'
import { useClientErrorLog } from './features/diagnostics/useClientErrorLog.ts'
import {
  useClientPerformanceLog,
  type ClientPerformanceScope,
} from './features/diagnostics/useClientPerformanceLog.ts'
import { ExtensionDialog } from './features/dialogs/Dialogs.tsx'
import {
  isAgentSelector,
  askUserQuestionRequest,
  isAskUserQuestionDialog,
  isBlockingDialog,
  pendingDialogForSession,
  type UiDialog,
  visibleDialogForSession,
} from './features/dialogs/dialog-protocol.ts'
import {
  clampRightSidebarWidth,
  readActiveRightWidget,
  readRightSidebarWidth,
  type RightWidget,
} from './features/right-sidebar/right-sidebar.ts'
import { RightSidebar } from './features/right-sidebar/RightSidebar.tsx'
import type { BrowserInventoryProject } from './features/browser/browser-inventory.ts'
import { quotaProviderForModel } from './features/quotas/quota-display.ts'
import { SessionLibraryPage } from './features/session-library/SessionLibraryPage.tsx'
import { SessionIndexOverlay } from './features/session-index/SessionIndexWidget.tsx'
import { ProjectHome } from './features/workspace/ProjectHome.tsx'
import {
  projectIdFromLocation,
  projectPageUrl,
  projectUrlState,
} from './features/workspace/project-url.ts'
import { projectFaviconHref, projectPageTitle } from './features/workspace/project-tab.ts'
import { worktreeColor } from './features/workspace/project-definition.ts'
import type { Project } from './features/workspace/projects.ts'
import { useProjects } from './features/workspace/useProjects.ts'
import { shubAgentMarker, sidebarSessions } from './features/workspace/sidebar-sessions.ts'
import { useWorkspaceSessions } from './features/workspace/useWorkspaceSessions.ts'
import { WorkspaceSidebar } from './features/workspace/WorkspaceSidebar.tsx'
import { WorkspaceTopBar } from './features/workspace/WorkspaceTopBar.tsx'
import {
  browserSessionIdentity,
  browserSessionNames,
} from './features/browser/browser-session-names.ts'
import type { BrowserSelection } from './features/browser/BrowserSessions.tsx'
import { FileContentPane } from './features/files/FileContentPane.tsx'
import { AtlasIcon, AtlasPane } from './features/atlas/AtlasPane.tsx'
import { clampFilePaneShare, readFilePaneShare } from './features/files/file-pane-width.ts'
import { useWorkspaceViewerState } from './features/workspace/useWorkspaceViewerState.ts'
import { atlasTabId, browserTabId } from './features/workspace/workspace-viewer-state.ts'
import { useViewerTerminals } from './features/terminal/use-viewer-terminals.ts'
import {
  clampWorkspaceSidebarWidth,
  readWorkspaceSidebarCollapsed,
  readWorkspaceSidebarWidth,
} from './features/workspace/workspace-sidebar.ts'
import { CommandPalette, type PaletteCommand } from './features/commands/CommandPalette.tsx'
import {
  commandDefinitions,
  defaultShortcuts,
  lastAssistantText,
  migrateLegacyShortcut,
  rightWidgetFromCommand,
  shubReadOnlyCommands,
  shortcutFromEvent,
  type CommandId,
} from './features/commands/command-registry.ts'
import { SettingsPanel, type SettingsTabId } from './features/settings/SettingsPanel.tsx'
import { ManagerRuntimeNotice } from './features/manager/ManagerRuntimeNotice.tsx'
import {
  allThemes,
  applyThemePalette,
  deleteTheme,
  duplicateTheme,
  persistThemePreferences,
  readThemePreferences,
  renameTheme,
  resetTheme,
  resolveActiveTheme,
  setActiveTheme,
  shadowForMode,
  updateThemeColor,
  type ThemeVariable,
} from './features/settings/themes.ts'
import type { ConversationNavigationTarget } from './features/conversation/conversation-navigation.ts'
import './features/commands/commands.css'

const emptyAgentOptions: string[] = []
const managerUnavailableMessage = 'Pi manager is unavailable'
const managerUnavailableToastDelayMs = 1_000

/** Routes between the projects page, saved-session library and URL-addressable projects. */
function App() {
  useLayoutEffect(() => {
    applyStoredTheme()
  }, [])
  return window.location.pathname === '/sessions' || window.location.pathname === '/sessions/'
    ? <SessionLibraryPage />
    : <ProjectsApp />
}
function applyStoredTheme(): void {
  const theme = resolveActiveTheme(readThemePreferences())
  const root = document.documentElement
  root.dataset.theme = theme.mode
  root.dataset.themeAppearance = theme.appearance ?? 'standard'
  applyThemePalette(root, theme.palette)
  const shadows = shadowForMode(theme.mode)
  root.style.setProperty('--shadow', shadows.shadow)
  root.style.setProperty('--shadow-soft', shadows['shadow-soft'])
}

function ProjectsApp() {
  useClientErrorLog()
  const [projectId, setProjectId] = useState(() =>
    projectIdFromLocation(window.location.pathname, window.location.search)
  )
  const {
    addProject,
    isDiscovering,
    projectActivity,
    projectDetails,
    projects,
    refreshProjects,
    removeProject,
    unavailableProjectIds,
  } = useProjects()
  const project = projects.find((candidate) => candidate.id === projectId)

  useEffect(() => {
    document.title = projectPageTitle(project?.name)
    const favicon = document.querySelector<HTMLLinkElement>('#app-favicon')
    if (favicon) favicon.href = projectFaviconHref(project?.color)
  }, [project?.color, project?.name])

  useEffect(() => {
    const onPopState = (): void =>
      setProjectId(projectIdFromLocation(window.location.pathname, window.location.search))
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  // Migrate the legacy `?project=` form to the path form on next load.
  useEffect(() => {
    if (window.location.pathname !== '/') return
    const params = new URLSearchParams(window.location.search)
    const legacy = params.get('project')
    if (!legacy) return
    params.delete('project')
    const query = params.toString()
    const url = `/project/${encodeURIComponent(legacy)}${query ? `?${query}` : ''}`
    window.history.replaceState({}, '', url)
    setProjectId(projectIdFromLocation(window.location.pathname, window.location.search))
  }, [])

  useEffect(() => {
    void refreshProjects()
  }, [projectId, refreshProjects])

  // A `/project/<id>` for an unknown id falls back to the frontpage.
  useEffect(() => {
    if (projectId && !project) {
      window.history.replaceState({}, '', '/')
      setProjectId(null)
    }
  }, [project, projectId])

  const navigate = useCallback((nextProject: Project | null): void => {
    window.history.pushState(
      {},
      '',
      nextProject ? projectPageUrl(nextProject.id, nextProject.name) : '/',
    )
    setProjectId(nextProject?.id ?? null)
  }, [])

  if (!project) {
    return (
      <ProjectHome
        activity={projectActivity}
        details={projectDetails}
        isDiscovering={isDiscovering}
        projects={projects}
        unavailableProjectIds={unavailableProjectIds}
        onAdd={addProject}
        onOpen={(selected) => navigate(selected)}
        onRemove={removeProject}
      />
    )
  }

  const urlState = projectUrlState(window.location.pathname, window.location.search)
  return (
    <LivecraftProjectApp
      key={project.id}
      project={project}
      registeredBrowserProjects={projects.map((entry) => ({
        ...entry,
        workspaces: projectDetails[entry.id]?.workspaces ?? [],
      }))}
      initialWorkspacePath={urlState.workspacePath}
      initialSessionPath={urlState.sessionPath}
      onOpenHome={() => navigate(null)}
    />
  )
}

/** Orchestrates workspace state, Pi events, and UI panels for one selected project. */
function LivecraftProjectApp(
  {
    project,
    registeredBrowserProjects,
    initialWorkspacePath,
    initialSessionPath,
    onOpenHome,
  }: {
    project: Project
    registeredBrowserProjects: readonly BrowserInventoryProject[]
    initialWorkspacePath?: string
    initialSessionPath?: string
    onOpenHome: () => void
  },
) {
  // Stable viewer-pane identity, independent of the selected CLI browser.

  // Workspace and sessions
  const [compactingSessionIds, setCompactingSessionIds] = useState<ReadonlySet<string>>(new Set())
  const continuingAfterCompactionRef = useRef(new Set<string>())

  // Conversation and Pi lifecycle
  const [piConnection, setPiConnection] = useState<PiConnection>('connecting')
  const [managerRuntimeStatus, setManagerRuntimeStatus] = useState<ManagerRuntimeStatus>({
    state: 'disconnected',
    canRestart: false,
  })
  const [conversationView, setConversationView] = useState(() =>
    conversationViewFromStorage(
      window.localStorage.getItem('pi-livecraft.conversation-view'),
      window.localStorage.getItem('pi-livecraft.detailed-view'),
    )
  )
  const changeConversationView = useCallback((next: ConversationView) => {
    setConversationView(next)
    window.localStorage.setItem('pi-livecraft.conversation-view', next)
  }, [])
  const [reasoningView, setReasoningView] = useState<ReasoningView>(() =>
    reasoningViewFromStorage(window.localStorage.getItem('pi-livecraft.reasoning-view'))
  )
  const changeReasoningView = useCallback((next: ReasoningView) => {
    setReasoningView(next)
    window.localStorage.setItem('pi-livecraft.reasoning-view', next)
  }, [])
  const [turnView, setTurnView] = useState<TurnView>(() =>
    turnViewFromStorage(window.localStorage.getItem('pi-livecraft.turn-view'))
  )
  const changeTurnView = useCallback((next: TurnView) => {
    setTurnView(next)
    window.localStorage.setItem('pi-livecraft.turn-view', next)
  }, [])

  // Dialogs and notifications
  const [agentOptions, setAgentOptions] = useState<Record<string, string[]>>({})
  const [agentBusy, setAgentBusy] = useState<Record<string, boolean>>({})
  const [agentOptionsLoading, setAgentOptionsLoading] = useState<Record<string, boolean>>({})
  const agentOptionsLoadingRef = useRef(agentOptionsLoading)
  useEffect(() => {
    agentOptionsLoadingRef.current = agentOptionsLoading
  }, [agentOptionsLoading])
  const [dialog, setDialog] = useState<UiDialog | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])

  // Workspace tools and sidebars
  const [workspaceSidebarWidth, setWorkspaceSidebarWidth] = useState(() =>
    readWorkspaceSidebarWidth(window.localStorage.getItem('pi-livecraft.workspace-sidebar-width'))
  )
  const [workspaceSidebarCollapsed, setWorkspaceSidebarCollapsed] = useState(() =>
    readWorkspaceSidebarCollapsed(
      window.localStorage.getItem('pi-livecraft.workspace-sidebar-collapsed'),
    )
  )
  const [workspaceGit, setWorkspaceGit] = useState<Record<string, GitSnapshot>>({})
  const [quotas, setQuotas] = useState<QuotaSnapshot | null>(null)
  const [environment, setEnvironment] = useState<SessionEnvironmentSnapshot | null>(null)
  const [piSettings, setPiSettings] = useState<PiSettingsSnapshot | null>(null)
  const [piSettingsError, setPiSettingsError] = useState<string | null>(null)
  const [piSettingsLoading, setPiSettingsLoading] = useState(false)
  const [browserSelection, setBrowserSelection] = useState<BrowserSelection>()
  const [interactiveBrowserPage, setInteractiveBrowserPage] = useState<BrowserSelection>()
  /** A page the user opened here: it starts interactive with its address selected. */
  const [browserPageAttention, setBrowserPageAttention] = useState<BrowserSelection>()
  /** A browser Livecraft started, listed until CLI discovery reports it. */
  const [createdBrowser, setCreatedBrowser] = useState<BrowserSessionInfo>()
  const [activeRightWidget, setActiveRightWidget] = useState<RightWidget | null>(() =>
    readActiveRightWidget(
      window.localStorage.getItem('pi-livecraft.right-sidebar-widget'),
      window.localStorage.getItem('pi-livecraft.git-sidebar-collapsed'),
    )
  )
  const [rightSidebarWidth, setRightSidebarWidth] = useState(() =>
    readRightSidebarWidth(
      window.localStorage.getItem('pi-livecraft.right-sidebar-width') ?? window
        .localStorage
        .getItem('pi-livecraft.git-sidebar-width'),
    )
  )
  const [filePaneShare, setFilePaneShare] = useState(() =>
    readFilePaneShare(window.localStorage.getItem('pi-livecraft.file-pane-share'))
  )

  // Preferences and commands
  const [themePreferences, setThemePreferences] = useState(() => readThemePreferences())
  const activeTheme = useMemo(() => resolveActiveTheme(themePreferences), [themePreferences])
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTabId>('themes')
  const openSettings = useCallback(() => {
    setSettingsInitialTab('themes')
    setSettingsOpen(true)
  }, [])
  const openPiSettings = useCallback(() => {
    setSettingsInitialTab('pi-settings')
    setSettingsOpen(true)
  }, [])

  // Transient UI requests and measurements
  type LoadingPhase = 'hidden' | 'entering' | 'visible' | 'exiting'
  const [loadingPhase, setLoadingPhase] = useState<LoadingPhase>('hidden')
  const [requestedSelect, setRequestedSelect] = useState<'agent' | 'model' | 'thinking' | null>(
    null,
  )
  const [submitRequest, setSubmitRequest] = useState(0)
  const [focusComposerRequest, setFocusComposerRequest] = useState(0)
  const [composerDraftRequest, setComposerDraftRequest] = useState<
    { id: string; message: string; sessionId: string; selectAll?: boolean; append?: boolean }
  >()
  const [scrollToBottomRequest, setScrollToBottomRequest] = useState(0)
  const [conversationNavigation, setConversationNavigation] = useState<
    { id: number; target: ConversationNavigationTarget }
  >()
  const [shortcuts, setShortcuts] = useState(() => readShortcuts())
  const [terminalCommand, setTerminalCommand] = useState(() => readTerminalCommand())

  // Workspace and session synchronization
  const selectedIdRef = useRef('')
  const replayPiEventRef = useRef<
    (sessionId: string, event: JsonObject, sequence?: number, observedAt?: number) => void
  >(() => undefined)
  const replayPiEvent = useCallback(
    (sessionId: string, event: JsonObject, sequence?: number, observedAt?: number): void => {
      replayPiEventRef.current(sessionId, event, sequence, observedAt)
    },
    [],
  )

  // UI and capability synchronization
  const loadingTimerRef = useRef<number>(0)
  const gitRefreshVersionsRef = useRef(new Map<string, number>())
  const gitRefreshQueueRef = useRef<GitRefreshQueue | undefined>(undefined)
  const agentResponsesSentRef = useRef(new Set<string>())
  /** Last slash command submitted from this client, used to label Pi's fire-and-forget output. */
  const submittedSlashCommandRef = useRef(new Map<string, string>())

  // Conversation timing and quotas
  const quotaAutoRefreshAtRef = useRef(new Map<string, number>())
  const quotasRef = useRef(quotas)
  quotasRef.current = quotas
  const environmentRef = useRef(environment)
  environmentRef.current = environment
  const selectedShubAgentRef = useRef(false)

  const dismissingRef = useRef(new Set<string>())
  const pendingManagerUnavailableToastsRef = useRef(new Map<string, number>())

  // Notifications
  /** Marks a toast as dismissing, then removes it after the exit animation. */
  const startDismissal = useCallback((id: string) => {
    if (dismissingRef.current.has(id)) return
    dismissingRef.current.add(id)
    setToasts((current) =>
      current.map((toast) => toast.id === id ? { ...toast, dismissing: true } : toast)
    )
    window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id))
      dismissingRef.current.delete(id)
    }, 160)
  }, [])

  const showToast = useCallback(
    (
      kind: Toast['kind'],
      message: string,
      sessionId: string | null = selectedIdRef.current,
      options: { command?: string; persistent?: boolean } = {},
    ) => {
      const toast = { id: crypto.randomUUID(), kind, message, sessionId, ...options }
      const publish = () => {
        pendingManagerUnavailableToastsRef.current.delete(toast.id)
        setToasts((current) => [...current, toast])
        if (!options.persistent) {
          window.setTimeout(
            () => startDismissal(toast.id),
            kind === 'error' ? 5000 : 3000,
          )
        }
      }
      if (kind === 'error' && message === managerUnavailableMessage) {
        const timer = window.setTimeout(publish, managerUnavailableToastDelayMs)
        pendingManagerUnavailableToastsRef.current.set(toast.id, timer)
        return
      }
      publish()
    },
    [startDismissal],
  )
  const clearManagerUnavailableToasts = useCallback(() => {
    for (const timer of pendingManagerUnavailableToastsRef.current.values()) {
      window.clearTimeout(timer)
    }
    pendingManagerUnavailableToastsRef.current.clear()
    setToasts((current) => current.filter((toast) => toast.message !== managerUnavailableMessage))
  }, [])
  useEffect(() => () => {
    for (const timer of pendingManagerUnavailableToastsRef.current.values()) {
      window.clearTimeout(timer)
    }
  }, [])

  /** Removes a toast after explicit dismissal or automatic timeout. */
  const dismissToast = useCallback((id: string) => startDismissal(id), [startDismissal])

  /** Restores visible dialogs and resolves stale agent selectors that block manager restart. */
  const handleSessionsRefreshed = useCallback((nextSessions: SessionSummary[]): void => {
    // Restore user-facing dialogs (excludes agent selectors which are handled silently)
    const selectedSessionId = selectedIdRef.current
    const pending = pendingDialogForSession(nextSessions, selectedSessionId)
    setDialog((current) =>
      pending
        ?? (current?.sessionId === selectedSessionId
            && nextSessions.some(({ id }) => id === current.sessionId)
          ? current
          : null)
    )
    // Resolve stale agent selectors that were missed while the event stream was disconnected.
    // Options are fetched on demand when the user opens the dropdown.
    const pendingSelectors = new Set<string>()
    for (const session of nextSessions) {
      for (const request of session.pendingUi) {
        if (!isAgentSelector(request)) continue
        const key = `${session.id}:${request.id}`
        pendingSelectors.add(key)
        if (agentResponsesSentRef.current.has(key)) continue
        agentResponsesSentRef.current.add(key)
        void sendPiCommand(session.id, {
          type: 'extension_ui_response',
          id: request.id,
          cancelled: true,
        })
          .catch((cause) => {
            agentResponsesSentRef.current.delete(key)
            showToast('error', messageOf(cause))
          })
      }
    }
    // Only a selector still pending on the manager can recur on the next refresh.
    agentResponsesSentRef.current = pendingSelectors
  }, [showToast])
  const handleSessionDraft = useCallback((sessionId: string, message: string): void => {
    setComposerDraftRequest({ id: crypto.randomUUID(), message, sessionId })
  }, [])
  const handleInitialMessageSent = useCallback(
    (): void => setScrollToBottomRequest((current) => current + 1),
    [],
  )
  const handleWorkspaceError = useCallback(
    (cause: unknown): void => showToast('error', messageOf(cause)),
    [showToast],
  )
  const {
    addPendingRequest,
    archivedSessionPaths,
    closeManagedSession,
    reloadManagedSession,
    completedSessionIds,
    failedSessionIds,
    creatingSession,
    createWorktree,
    isRefreshingSessions,
    markSessionCompleted,
    markSessionFailed,
    clearSessionFailure,
    openPinnedSession,
    pinnedSessions,
    projectWorkspaces,
    recentSessions,
    recentWorkspacePaths,
    refreshPinnedSessions,
    refreshSessions,
    removePendingRequest,
    retainNewSession,
    moveManagedSession,
    renameManagedSession,
    renameSession,
    selectCreatedSession,
    selectedId,
    sentSessions,
    sessionLoadError,
    sessions,
    setSelectedId,
    selectWorkspace,
    startAndSelectSession: startWorkspaceSession,
    startNewSession,
    toggleProjectPin,
    toggleSessionArchive,
    updateSession,
    updateSessionDraft,
    workspaceActivity,
    workspacePath,
    retryProjectDiscovery,
    projectDiscoveryError,
  } = useWorkspaceSessions({
    project,

    initialWorkspacePath,
    initialSessionPath,
    onDraftMessage: handleSessionDraft,
    onError: handleWorkspaceError,
    onInitialMessageSent: handleInitialMessageSent,
    onSessionsRefreshed: handleSessionsRefreshed,
  })
  selectedIdRef.current = selectedId
  // Stream deltas of other sessions are of no use to this tab. Declared before the runtime's own
  // selection effects so the backend learns the new focus first.
  useEffect(() => {
    const updateFocus = (resume: boolean): void => {
      if (document.hidden || !selectedId) setManagerEventFocus([])
      else setManagerEventFocus([selectedId], resume)
    }
    const onVisibilityChange = () => updateFocus(true)
    updateFocus(false)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [selectedId])

  const viewerState = useWorkspaceViewerState(workspacePath)
  const reportTerminalError = useCallback(
    (message: string) => showToast('error', message),
    [showToast],
  )
  const viewerTerminals = useViewerTerminals(workspacePath, viewerState, reportTerminalError)
  const createViewerTerminal = viewerTerminals.createTerminal
  const currentProjectWorkspaces = projectWorkspaces[project.root]?.workspaces
  const browserProjects = useMemo(
    () =>
      registeredBrowserProjects.map((entry) =>
        entry.id === project.id && currentProjectWorkspaces
          ? { ...entry, workspaces: currentProjectWorkspaces }
          : entry
      ),
    [registeredBrowserProjects, project.id, currentProjectWorkspaces],
  )
  const browserNames = useMemo(() => browserSessionNames(workspacePath, recentSessions, sessions), [
    workspacePath,
    recentSessions,
    sessions,
  ])
  const describeSession = useCallback(
    (sessionId: string) => browserNames.get(sessionId),
    [browserNames],
  )

  useEffect(() => {
    setBrowserSelection(undefined)
    setInteractiveBrowserPage(undefined)
    setCreatedBrowser(undefined)
    setBrowserPageAttention(undefined)
  }, [workspacePath])

  // Keep the project page URL carrying the current workspace and selected session
  // so reloads and duplicated tabs restore the same view. Never removes the last
  // session, so the previously opened one survives a refresh.
  const selectedSessionPath = sessions.find((session) => session.id === selectedId)?.sessionPath
  useEffect(() => {
    if (!window.location.pathname.startsWith('/project/')) return
    const current = projectUrlState(window.location.pathname, window.location.search)
    const path = projectPageUrl(
      project.id,
      project.name,
      workspacePath,
      selectedSessionPath ?? current.sessionPath,
    )
    if (window.location.pathname + window.location.search !== path) {
      window.history.replaceState({}, '', path)
    }
  }, [project.id, project.name, selectedSessionPath, workspacePath])

  const startAndSelectSession = useCallback(
    (
      start: () => Promise<SessionSummary>,
      initialMessage?: string,
      draftMessage?: string,
    ): Promise<SessionSummary | null> =>
      startWorkspaceSession(start, { draftMessage, initialMessage }),
    [startWorkspaceSession],
  )

  const {
    activity,
    addOptimisticUserMessage,
    addPendingSteering,
    beginManualCompaction,
    clearActivity,
    compaction,
    completeManualCompaction,
    failManualCompaction,
    flushLiveUpdates,
    handlePiEvent,
    observedRequestDurations,
    observedToolDurations,
    pendingSteering,
    refreshSnapshot,
    reconcileSnapshot,
    removeLiveMessage,
    removePendingSteering,
    resetEventSequence,
    restoreStream,
    snapshot,
    snapshotSessionId,
    stream,
  } = useConversationRuntime(
    selectedId,
    handleWorkspaceError,
    replayPiEvent,
    (sessionId, state) => {
      const status = sessionStatusAfterSnapshot(
        state,
        continuingAfterCompactionRef.current.has(sessionId),
      )
      if (status) updateSession(sessionId, { status })
      if (typeof state?.isCompacting === 'boolean')
        setCompactingSessionIds((current) => {
          if (current.has(sessionId) === state.isCompacting) return current
          const next = new Set(current)
          if (state.isCompacting) next.add(sessionId)
          else next.delete(sessionId)
          return next
        })
    },
  )
  // Defer history reconciliation. Live frames are deferred inside LiveConversation itself.
  const deferredMessages = useDeferredValue(snapshot.messages)
  const mediaAttachments = useMemo(
    () => countMediaAttachments(snapshot.messages),
    [snapshot.messages],
  )
  const compactions = useMemo(
    () => countCompactions(snapshot.messages),
    [snapshot.messages],
  )
  /**
   * Scale and stream state the client performance window is reported against. Mutated in
   * place so the observers read current values at drain time; `events` is counted by the
   * manager-event subscription below, outside React's render cycle.
   */
  const performanceScope = useRef<ClientPerformanceScope>({
    streaming: false,
    events: 0,
    historyMessages: 0,
    panel: 'closed',
    viewer: 'closed',
  })
  // Measure client UI responsiveness; the `activity` connection states are not agent streaming.
  performanceScope.current.streaming = activity !== null && activity.kind !== 'connecting'
    && activity.kind !== 'disconnected' && activity.kind !== 'exited'
  performanceScope.current.historyMessages = deferredMessages.length
  performanceScope.current.panel = activeRightWidget ?? 'closed'
  const viewerKind = viewerState.activeView?.kind
  performanceScope.current.viewer = !viewerKind
    ? 'closed'
    : ['browser', 'terminal', 'file', 'atlas'].includes(viewerKind)
    ? viewerKind
    : 'other'
  useEffect(() => {
    workload.appCommits++
  })
  useClientPerformanceLog(performanceScope, stream)
  /** Forks from a prompt; `selectAll` marks the seeded draft so delete's text can be removed in one keystroke. */
  const forkConversationFrom = useCallback(
    async (entryId: string, selectAll: boolean): Promise<boolean> => {
      const response = await sendPiCommand(selectedId, { type: 'fork', entryId })
      const data = isObject(response.data) ? response.data : undefined
      if (data?.cancelled === true) return false
      if (typeof data?.text === 'string') {
        setComposerDraftRequest({
          id: crypto.randomUUID(),
          message: data.text,
          sessionId: selectedId,
          selectAll,
        })
      }
      await Promise.all([
        refreshSnapshot(selectedId, 'snapshot:dialog-response'),
        refreshSessions('sessions:dialog-response'),
      ])
      return true
    },
    [refreshSessions, refreshSnapshot, selectedId],
  )
  /** Replaces a session's Pi process, then re-reads the conversation when it is the open one. */
  const handleReloadSession = useCallback(async (sessionId: string): Promise<void> => {
    await reloadManagedSession(sessionId)
    if (sessionId === selectedIdRef.current) await refreshSnapshot(sessionId, 'snapshot:reload')
  }, [refreshSnapshot, reloadManagedSession])
  const handleForkConversation = useCallback(
    (entryId: string) => forkConversationFrom(entryId, false),
    [forkConversationFrom],
  )
  const handleDeleteConversation = useCallback(
    (entryId: string) => forkConversationFrom(entryId, true),
    [forkConversationFrom],
  )

  const model = isObject(snapshot.state?.model) ? snapshot.state.model : undefined
  const currentQuotaProvider = quotaProviderForModel(model?.provider)
  const currentQuotaProviderRef = useRef(currentQuotaProvider)
  currentQuotaProviderRef.current = currentQuotaProvider
  // The quota report carries server sampling defaults for every model the Basalt server knows;
  // the composer shows the entry for the session's own model, loaded or not.
  const basaltStatus = quotas?.basalt?.data[0]
  const basaltSamplingDefaults = typeof model?.id === 'string'
    ? basaltStatus?.samplingDefaultsByModel?.[model.id]
    : undefined

  const visibleToasts = toasts.filter((toast) =>
    toast.sessionId === null || toast.sessionId === selectedId
  )

  // Sidebar preferences
  const updateWorkspaceSidebarWidth = useCallback((width: number) => {
    const nextWidth = clampWorkspaceSidebarWidth(width)
    window.localStorage.setItem('pi-livecraft.workspace-sidebar-width', String(nextWidth))
    setWorkspaceSidebarWidth(nextWidth)
  }, [])

  const updateFilePaneShare = useCallback((share: number) => {
    const nextShare = clampFilePaneShare(share)
    window.localStorage.setItem('pi-livecraft.file-pane-share', String(nextShare))
    setFilePaneShare(nextShare)
  }, [])

  const toggleWorkspaceSidebar = useCallback(() => {
    const nextCollapsed = !workspaceSidebarCollapsed
    window.localStorage.setItem(
      'pi-livecraft.workspace-sidebar-collapsed',
      String(nextCollapsed),
    )
    setWorkspaceSidebarCollapsed(nextCollapsed)
  }, [workspaceSidebarCollapsed])

  const updateRightSidebarWidth = useCallback((width: number) => {
    const nextWidth = clampRightSidebarWidth(width)
    window.localStorage.setItem('pi-livecraft.right-sidebar-width', String(nextWidth))
    setRightSidebarWidth(nextWidth)
  }, [])

  const openRightWidget = useCallback((widget: RightWidget) => {
    window.localStorage.setItem('pi-livecraft.right-sidebar-widget', widget)
    setActiveRightWidget(widget)
  }, [])

  // Theme preferences
  const selectTheme = useCallback((id: string) => {
    setThemePreferences((current) => setActiveTheme(current, id))
  }, [])

  const duplicateActiveTheme = useCallback(() => {
    setThemePreferences((current) => {
      const source = resolveActiveTheme(current)
      const duplicated = duplicateTheme(current, source.id, `${source.name} custom`)
      const created = duplicated.themes.at(-1)
      return created ? setActiveTheme(duplicated, created.id) : duplicated
    })
  }, [])

  const renameSelectedTheme = useCallback((id: string, name: string) => {
    setThemePreferences((current) => renameTheme(current, id, name))
  }, [])

  const updateSelectedThemeColor = useCallback(
    (id: string, variable: ThemeVariable, color: string) => {
      setThemePreferences((current) => updateThemeColor(current, id, variable, color))
    },
    [],
  )

  const deleteSelectedTheme = useCallback((id: string) => {
    setThemePreferences((current) => deleteTheme(current, id))
  }, [])

  const resetSelectedTheme = useCallback((id: string) => {
    setThemePreferences((current) => resetTheme(current, id))
  }, [])

  useEffect(() => {
    persistThemePreferences(themePreferences)
  }, [themePreferences])

  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = activeTheme.mode
    root.dataset.themeAppearance = activeTheme.appearance ?? 'standard'
    applyThemePalette(root, activeTheme.palette)
    const shadows = shadowForMode(activeTheme.mode)
    root.style.setProperty('--shadow', shadows.shadow)
    root.style.setProperty('--shadow-soft', shadows['shadow-soft'])
  }, [activeTheme])

  // Dialogs
  /** Clears an answered request immediately, then reconciles all pending requests with the manager. */
  const closeDialog = useCallback((closedDialog: UiDialog) => {
    const requestId = closedDialog.request.id
    setDialog((current) =>
      current?.sessionId === closedDialog.sessionId && current.request.id === requestId
        ? null
        : current
    )
    if (typeof requestId === 'string') removePendingRequest(closedDialog.sessionId, requestId)
    void refreshSessions('sessions:dialog-closed')
  }, [refreshSessions, removePendingRequest])

  // Workspace capabilities
  /** Refreshes Git state for one workspace. Throws when requested so callers can handle the error. */
  const refreshGit = useCallback(async (
    cause: RequestCause,
    cwd = workspacePath,
    notifyOnError = false,
  ) => {
    if (project.kind === 'folder') return
    gitRefreshQueueRef.current?.cancel(cwd)
    const version = (gitRefreshVersionsRef.current.get(cwd) ?? 0) + 1
    gitRefreshVersionsRef.current.set(cwd, version)
    try {
      const nextSnapshot = await getGitSnapshot(cwd, cause)
      if (gitRefreshVersionsRef.current.get(cwd) === version) {
        setWorkspaceGit((current) =>
          sameGitSnapshot(current[cwd], nextSnapshot)
            ? current
            : { ...current, [cwd]: nextSnapshot }
        )
      }
    } catch (cause) {
      if (notifyOnError && gitRefreshVersionsRef.current.get(cwd) === version) throw cause
    }
  }, [project.kind, workspacePath])

  /** Refreshes quotas, allowing manual clicks to bypass automatic throttling. */
  const refreshSessionQuotas = useCallback(
    async (sessionId: string, automatic: boolean): Promise<void> => {
      if (!sessionId) throw new Error('An open Pi session is required to refresh quotas.')
      if (automatic) {
        const provider = currentQuotaProviderRef.current
        if (!provider) return
        const lastRefreshAt = Math.max(
          quotasRef
            .current
            ?.[provider]
            .updatedAt ?? 0,
          quotaAutoRefreshAtRef.current.get(sessionId) ?? 0,
        )
        const now = Date.now()
        if (!quotaRefreshAllowed(lastRefreshAt, true, now)) return
        quotaAutoRefreshAtRef.current.set(sessionId, now)
      }
      try {
        setQuotas((current) => current && { ...current, refreshing: true })
        const cause: RequestCause = automatic ? 'quotas:agent-settled' : 'quotas:manual'
        setQuotas(await refreshQuotas(sessionId, automatic, cause))
      } catch (error) {
        if (!automatic) showToast('error', messageOf(error))
        setQuotas(
          await getQuotas(automatic ? 'quotas:agent-settled' : 'quotas:manual').catch(() =>
            quotasRef.current
          ),
        )
      }
    },
    [showToast],
  )

  const changeQuotaAutostart = useCallback(async (enabled: boolean): Promise<void> => {
    try {
      setQuotas(await setQuotaAutostart(enabled))
    } catch (cause) {
      showToast('error', messageOf(cause))
    }
  }, [showToast])

  /** Redeems one banked reset; the extension republishes the report itself. */
  /** Basalt details go through the selected session's Pi, which holds the Basalt connection. */
  const readBasaltDetails = useMemo(
    () =>
      selectedId
        ? (log: boolean, cause: RequestCause) => getBasaltDetails(selectedId, log, cause)
        : undefined,
    [selectedId],
  )

  const redeemQuotaReset = useCallback(
    async (target: QuotaResetTarget): Promise<{ ok: boolean; error?: string }> => {
      if (!selectedId) throw new Error('An open Pi session is required to redeem a reset.')
      try {
        return await resetQuota(selectedId, target)
      } catch (cause) {
        showToast('error', messageOf(cause))
        return { ok: false, error: messageOf(cause) }
      } finally {
        setQuotas(await getQuotas('quotas:after-reset').catch(() => quotasRef.current))
      }
    },
    [selectedId, showToast],
  )

  /** Reads the loaded tools and context files from the Pi session. */
  const refreshSessionEnvironment = useCallback(
    async (sessionId: string): Promise<void> => {
      if (!sessionId) throw new Error('An open Pi session is required to refresh the environment.')
      try {
        setEnvironment((current) => current && { ...current, refreshing: true })
        setEnvironment(await refreshEnvironment(sessionId, 'environment:manual'))
      } catch (cause) {
        showToast('error', messageOf(cause))
        setEnvironment(
          await getEnvironment(sessionId, 'environment:manual').catch(() => environmentRef.current),
        )
      }
    },
    [showToast],
  )

  /** Toggles one model tool for the selected branch and keeps the environment snapshot current. */
  const changeEnvironmentTool = useCallback(async (
    tool: string,
    active: boolean,
  ): Promise<void> => {
    const sessionId = selectedId
    if (!sessionId) {
      showToast('error', 'An open Pi session is required to change tools.')
      return
    }
    const previousEnvironment = environmentRef.current
    setEnvironment((current) => {
      if (!current) return current
      return {
        ...current,
        tools: current.tools.map((entry) => entry.name === tool ? { ...entry, active } : entry),
      }
    })
    try {
      const next = await setEnvironmentToolActive(
        sessionId,
        tool,
        active,
        'environment:tool-toggle',
      )
      if (sessionId === selectedIdRef.current) setEnvironment(next)
    } catch (cause) {
      showToast('error', messageOf(cause))
      const restored = await getEnvironment(sessionId, 'environment:tool-toggle-error')
        .catch(() => previousEnvironment)
      if (sessionId === selectedIdRef.current) setEnvironment(restored)
    }
  }, [selectedId, showToast])

  /** Sends /agent to Pi, intercepts the resulting selector silently, and caches its options. */
  const fetchAgentOptions = useCallback((sessionId: string) => {
    if (agentOptionsLoadingRef.current[sessionId] || agentOptions[sessionId]) return
    setAgentOptionsLoading((current) => ({ ...current, [sessionId]: true }))
    void sendPiCommand(sessionId, { type: 'prompt', message: '/agent' })
      .catch((cause) => {
        setAgentOptionsLoading((current) => ({ ...current, [sessionId]: false }))
        showToast('error', messageOf(cause))
      })
  }, [agentOptions, showToast])

  /** Activates an agent directly without opening the interactive selector. */
  const activateAgent = useCallback((sessionId: string, agentName: string) => {
    if (agentBusy[sessionId]) return
    setAgentBusy((current) => ({ ...current, [sessionId]: true }))
    void sendPiCommand(sessionId, { type: 'prompt', message: `/agent ${agentName}` })
      .then(() => refreshSnapshot(sessionId, 'snapshot:agent-activated'))
      .catch((cause) => showToast('error', messageOf(cause)))
      .finally(() => setAgentBusy((current) => ({ ...current, [sessionId]: false })))
  }, [agentBusy, refreshSnapshot, showToast])

  /** Drops session-keyed caches when a Pi session exits. */
  const clearSessionCaches = useCallback((sessionId: string): void => {
    setAgentOptions((current) => removeRecordKey(current, sessionId))
    setAgentBusy((current) => removeRecordKey(current, sessionId))
    setAgentOptionsLoading((current) => removeRecordKey(current, sessionId))
    setCompactingSessionIds((current) => {
      if (!current.has(sessionId)) return current
      const next = new Set(current)
      next.delete(sessionId)
      return next
    })
    quotaAutoRefreshAtRef.current.delete(sessionId)
    submittedSlashCommandRef.current.delete(sessionId)
    continuingAfterCompactionRef.current.delete(sessionId)
    const prefix = `${sessionId}:`
    for (const key of agentResponsesSentRef.current) {
      if (key.startsWith(prefix)) agentResponsesSentRef.current.delete(key)
    }
  }, [])

  // Initial application synchronization
  /** Every discovered workspace path, stable across renders via the joined key. */
  const gitWorkspacePaths = projectWorkspaces[project.root]
    ?.workspaces
    .map(({ path }) => path)
    .join('\u0000')
  useEffect(() => {
    const paths = gitWorkspacePaths ? gitWorkspacePaths.split('\u0000') : [workspacePath]
    if (gitWorkspacePaths) {
      const knownPaths = new Set(paths)
      setWorkspaceGit((current) => {
        let next = current
        for (const path of Object.keys(current)) {
          if (!knownPaths.has(path)) {
            if (next === current) next = { ...current }
            delete next[path]
          }
        }
        return next
      })
    }
    if (project.kind === 'folder') return
    for (const path of paths) void refreshGit('git:workspace-paths', path)
    const queue = new GitRefreshQueue(paths, (cwd) => void refreshGit('git:tool-end', cwd))
    gitRefreshQueueRef.current = queue
    const visibilityChanged = () => queue.setHidden(document.hidden)
    visibilityChanged()
    document.addEventListener('visibilitychange', visibilityChanged)
    return () => {
      document.removeEventListener('visibilitychange', visibilityChanged)
      queue.clear()
      gitRefreshQueueRef.current = undefined
    }
  }, [gitWorkspacePaths, project.kind, refreshGit, workspacePath])

  useEffect(() => {
    void getQuotas('quotas:mount').then(setQuotas).catch(() => undefined)
  }, [])

  // Per-session environment: the selected session's report only. Subagent child
  // sessions are skipped: fetching would describe the ordinary viewer process
  // reopened for display, not the isolated one-shot run.
  useEffect(() => {
    setEnvironment(null)
    if (!selectedId || selectedShubAgentRef.current) return
    void getEnvironment(selectedId, 'environment:selection').then(setEnvironment).catch(() =>
      undefined
    )
  }, [selectedId])

  // Pi settings: read from Pi's own files when Settings or an expanded compaction asks for them.
  const loadPiSettings = useCallback((cause: RequestCause = 'pi-settings:manual') => {
    setPiSettingsError(null)
    setPiSettingsLoading(true)
    void getPiSettings(workspacePath, cause)
      .then(setPiSettings)
      .catch((cause) => setPiSettingsError(messageOf(cause)))
      .finally(() => setPiSettingsLoading(false))
  }, [workspacePath])

  useEffect(() => {
    setPiSettings(null)
    setPiSettingsError(null)
    setPiSettingsLoading(false)
  }, [workspacePath])
  useEffect(() => {
    if (settingsOpen) loadPiSettings('pi-settings:modal')
  }, [settingsOpen, loadPiSettings])
  const requestCompactionPiSettings = useCallback(() => {
    if (piSettings === null && piSettingsError === null && !piSettingsLoading)
      loadPiSettings('pi-settings:compaction-card')
  }, [loadPiSettings, piSettings, piSettingsError, piSettingsLoading])

  const loadCompactionInput = useCallback(
    (runId: string) => {
      if (!selectedId) return Promise.reject(new Error('No session selected'))
      return getCompactionInput(selectedId, runId)
    },
    [selectedId],
  )

  const changePiSetting = useCallback(
    (scope: PiSettingsScope, id: string, value: PiSettingValue | null) => {
      void updatePiSetting(scope, workspacePath, id, value)
        .then(setPiSettings)
        .catch((cause) => {
          showToast('error', messageOf(cause))
          setPiSettingsError(messageOf(cause))
        })
    },
    [showToast, workspacePath],
  )

  const savePiSettings = useCallback(
    (scope: PiSettingsScope, text: string) => {
      void savePiSettingsDocument(scope, workspacePath, text)
        .then((snapshot) => {
          setPiSettings(snapshot)
          showToast('notice', 'Saved. Applies to Pi sessions started from now on.')
        })
        .catch((cause) => showToast('error', messageOf(cause)))
    },
    [showToast, workspacePath],
  )

  // Selected session synchronization
  useEffect(() => setConversationNavigation(undefined), [selectedId])

  // Pi event stream
  /** Routes a live or replayed Pi event through cross-feature effects before the conversation runtime. */
  const handleManagerPiEvent = useCallback(
    (sessionId: string, event: JsonObject, sequence?: number, observedAt?: number): void => {
      if (event.type === 'session_info_changed') {
        const name = typeof event.name === 'string' && event.name.trim()
          ? event.name.trim()
          : placeholderSessionTitle
        renameSession(sessionId, name)
      }
      if (event.type === 'agent_start' || event.type === 'turn_start') {
        continuingAfterCompactionRef.current.delete(sessionId)
        updateSession(sessionId, { status: 'running' })
        if (event.type === 'agent_start') clearSessionFailure(sessionId)
      }
      if (event.type === 'agent_settled') {
        continuingAfterCompactionRef.current.delete(sessionId)
        updateSession(sessionId, { status: 'idle' })
        markSessionCompleted(sessionId)
      }
      if (event.type === 'compaction_start') {
        continuingAfterCompactionRef.current.delete(sessionId)
        if (event.reason === 'threshold' || event.reason === 'overflow')
          updateSession(sessionId, { status: 'running' })
        setCompactingSessionIds((current) => new Set(current).add(sessionId))
      }
      if (event.type === 'compaction_end') {
        if (compactionContinuesRun(event)) {
          continuingAfterCompactionRef.current.add(sessionId)
          updateSession(sessionId, { status: 'running' })
        }
        setCompactingSessionIds((current) => {
          if (!current.has(sessionId)) return current
          const next = new Set(current)
          next.delete(sessionId)
          return next
        })
      }
      if (
        event.type === 'auto_retry_end' && event.success === false && typeof event
            .finalError === 'string'
      ) {
        showToast(
          'error',
          `Provider connection failed after retries: ${event.finalError}`,
          sessionId,
        )
      }
      if (event.type === 'auto_retry_end' && event.success === true) clearSessionFailure(sessionId)
      if (event.type === 'tool_execution_end' && toolMayChangeGitState(event.toolName)) {
        const cwd = sessions
          .find(session => session.id === sessionId && session.status !== 'exited')
          ?.cwd
        if (cwd) gitRefreshQueueRef.current?.schedule(cwd)
      }
      if (
        event.type === 'extension_ui_request' && event.method === 'setStatus'
        && event.statusKey === 'agent'
      ) {
        updateSession(sessionId, {
          activeAgent: typeof event.activeAgent === 'string' ? event.activeAgent : undefined,
        })
      }
      // The manager attaches the session's bounded statuses after applying this one.
      if (
        event.type === 'extension_ui_request' && event.method === 'setStatus'
        && isObject(event.extensionStatuses)
      ) {
        updateSession(sessionId, {
          extensionStatuses: Object.fromEntries(
            Object.entries(event.extensionStatuses).filter((entry): entry is [string, string] =>
              typeof entry[1] === 'string'
            ),
          ),
        })
      }
      if (
        event.type === 'extension_ui_request' && event.method === 'setStatus'
        && event.statusKey === 'pi-livecraft.quotas'
      ) {
        void getQuotas('quotas:status-report').then(setQuotas).catch(() => undefined)
      }
      if (
        event.type === 'extension_ui_request' && event.method === 'setStatus'
        && event.statusKey === 'pi-livecraft.environment'
      ) {
        if (sessionId === selectedIdRef.current && !selectedShubAgentRef.current)
          void getEnvironment(sessionId, 'environment:status-report').then(setEnvironment).catch(
            () => undefined,
          )
      }
      if (
        event.type === 'extension_ui_request' && isBlockingDialog(event) && !isAgentSelector(event)
      ) {
        // Commit batched assistant deltas before a blocking dialog covers the conversation.
        if (sessionId === selectedIdRef.current) flushLiveUpdates()
        if (typeof event.id === 'string') addPendingRequest(sessionId, event)
        if (sessionId === selectedIdRef.current) clearActivity()
      }
      if (event.type === 'extension_ui_request') {
        if (
          event.method === 'notify' || (event.method === 'setStatus' && event.statusKey === 'agent')
        ) selectCreatedSession(sessionId)
        if (event.method === 'notify' && typeof event.message === 'string')
          showToast(event.notifyType === 'error' ? 'error' : 'notice', event.message, sessionId, {
            command: submittedSlashCommandRef.current.get(sessionId),
            persistent: true,
          })
        // Intercept agent selector silently when Livecraft requested the options list.
        if (isAgentSelector(event) && agentOptionsLoadingRef.current[sessionId]) {
          const options = event.options.filter((o): o is string => typeof o === 'string')
          setAgentOptions((current) => ({ ...current, [sessionId]: options }))
          setAgentOptionsLoading((current) => ({ ...current, [sessionId]: false }))
          void sendPiCommand(sessionId, {
            type: 'extension_ui_response',
            id: event.id,
            cancelled: true,
          })
            .catch((cause) => showToast('error', messageOf(cause)))
          return
        }
        if (isAgentSelector(event)) {
          // Pi-initiated selector (e.g. user typed /agent in Pi terminal) — show as normal dialog.
          if (isBlockingDialog(event) && sessionId === selectedIdRef.current)
            setDialog({ sessionId, request: event })
          return
        }
        // Questionnaires render inside their tool call, not as a dialog.
        if (
          isBlockingDialog(event) && !isAskUserQuestionDialog(event)
          && sessionId === selectedIdRef.current
        ) setDialog({ sessionId, request: event })
      }

      const selected = sessionId === selectedIdRef.current
      if (selected && event.type === 'agent_settled') void refreshSessionQuotas(sessionId, true)
      handlePiEvent(sessionId, event, sequence, observedAt)
      if (selected && event.type === 'agent_settled' && canAutoFocusComposer())
        setFocusComposerRequest((current) => current + 1)
    },
    [
      addPendingRequest,
      clearActivity,
      flushLiveUpdates,
      handlePiEvent,
      markSessionCompleted,
      clearSessionFailure,
      refreshSessionQuotas,
      renameSession,
      selectCreatedSession,
      sessions,
      showToast,
      updateSession,
    ],
  )
  replayPiEventRef.current = handleManagerPiEvent
  // The subscription below must not resubscribe when workspace-dependent handlers change
  // identity: every resubscription reconnects /api/events and replays the event stream.
  const refreshSessionsRef = useRef<(cause: RequestCause) => void>(() => undefined)
  refreshSessionsRef.current = refreshSessions
  const sessionEventRefresh = useMemo(
    () => createSessionRefreshBatcher((cause) => void refreshSessionsRef.current(cause)),
    [],
  )
  useEffect(() => () => sessionEventRefresh.cancel(), [sessionEventRefresh])
  const reconcileSnapshotRef = useRef(reconcileSnapshot)
  reconcileSnapshotRef.current = reconcileSnapshot
  const needsSnapshotAfterReconnectRef = useRef(false)
  const updateSessionRef = useRef(updateSession)
  updateSessionRef.current = updateSession
  const markSessionFailedRef = useRef(markSessionFailed)
  markSessionFailedRef.current = markSessionFailed

  useEffect(() =>
    subscribeManagerEvents((managerEvent) => {
      performanceScope.current.events += 1
      if (
        managerEvent.event === 'manager_connected' || managerEvent.event === 'manager_disconnected'
      ) {
        setPiConnection(managerEvent.event === 'manager_connected' ? 'connected' : 'disconnected')
        continuingAfterCompactionRef.current.clear()
        if (managerEvent.event === 'manager_connected') {
          clearManagerUnavailableToasts()
          if (needsSnapshotAfterReconnectRef.current) {
            needsSnapshotAfterReconnectRef.current = false
            if (!document.hidden && selectedIdRef.current)
              void reconcileSnapshotRef.current(selectedIdRef.current, 'reconnect')
          }
        } else needsSnapshotAfterReconnectRef.current = true
        clearActivity()
      }
      if (managerEvent.event === 'manager_status' && isManagerRuntimeStatus(managerEvent.data))
        setManagerRuntimeStatus(managerEvent.data)
      if (managerEvent.event === 'provider_failure')
        markSessionFailedRef.current(managerEvent.sessionId)
      if (managerEvent.event === 'session_exited') {
        updateSessionRef.current(managerEvent.sessionId, { status: 'exited' })
        clearSessionCaches(managerEvent.sessionId)
      } else if (
        managerEvent.event === 'manager_connected' || managerEvent.event === 'session_created'
        || managerEvent.event === 'session_reassigned'
      ) {
        // Reassignment retires the old ID without a separate exit event.
        if (managerEvent.event === 'session_reassigned') clearSessionCaches(managerEvent.sessionId)
        sessionEventRefresh.schedule(`sessions:${managerEvent.event}`)
      }
      if (
        managerEvent.event === 'stream_resume' && Array.isArray(managerEvent.data)
        && managerEvent.sequence !== undefined
      )
        restoreStream(managerEvent.sessionId, managerEvent.data, managerEvent.sequence)
      if (managerEvent.event === 'pi' && isObject(managerEvent.data))
        replayPiEventRef.current(
          managerEvent.sessionId,
          managerEvent.data,
          managerEvent.sequence,
        )
    }, () => {
      needsSnapshotAfterReconnectRef.current = true
      continuingAfterCompactionRef.current.clear()
      resetEventSequence()
      setPiConnection('connecting')
      clearActivity()
      showToast('error', 'Connection to backend lost; retrying.')
    }, () => {
      setPiConnection('connected')
    }, () => {
      return document.hidden
    }), [
    clearActivity,
    clearManagerUnavailableToasts,
    clearSessionCaches,
    resetEventSequence,
    restoreStream,
    sessionEventRefresh,
    showToast,
  ])

  // Selected session and loading state
  const selectedSession = sessions.find((session) => session.id === selectedId)
  // Atlas questions run as tool-free isolated prompts, which only borrow a live session's id; prefer the selected one.
  const atlasAskSessionId = (selectedSession?.status !== 'exited' ? selectedSession : undefined)?.id
    ?? sessions.find((session) => session.status !== 'exited')?.id
  const selectedRecentSession = selectedSession
    ? shubAgentMarker(selectedSession, recentSessions)
    : undefined
  const selectedSessionIsShubAgent = selectedRecentSession !== undefined
  selectedShubAgentRef.current = selectedSessionIsShubAgent
  // The identity extension names a session's CLI browser after this id, so opening a
  // browser for the selected session gives that agent the browser on its next command.
  const selectedBrowserIdentity = selectedSession
    ? browserSessionIdentity(selectedSession)
    : undefined
  const handleBrowserPageCreated = (selection: BrowserSelection): void => {
    if (selectedBrowserIdentity)
      setCreatedBrowser({ id: selection.browserId, name: selectedBrowserIdentity.name })
    setBrowserSelection(selection)
    setBrowserPageAttention(selection)
    viewerState.handleOpenTab(browserTabId)
  }
  // Only while it is the page being viewed: a closed browser must not reappear as a ghost.
  const browserProvisional = createdBrowser && browserSelection?.browserId === createdBrowser.id
    ? createdBrowser
    : undefined
  const selectedShubAgentName = selectedRecentSession?.shubAgent
  const currentProjectWorkspace = projectWorkspaces[project.root]?.workspaces.find(
    (workspace) => workspace.path === workspacePath,
  )
  const workspaceName = currentProjectWorkspace?.main
    ? 'Main'
    : workspacePath.split(/[\\/]/).filter(Boolean).at(-1) ?? workspacePath
  const vscodeWorkspaceName = currentProjectWorkspace?.branch ?? workspaceName
  const isMainWorktree = currentProjectWorkspace?.main === true || workspacePath === project.root
  const vscodeColor = worktreeColor(project.root, workspacePath, project.color)
  const selectedSessionId = selectedSession?.id
  const selectedSessionStatus = selectedSession?.status
  // A selected session's snapshot can arrive well before its conversation has actually been
  // rendered and painted: the first paint of even the bounded recent window is real work and
  // happens behind the deferred values. Until the deferred render catches up with the selected
  // session's snapshot, keep the loading veil up — otherwise the empty panel flashes a false
  // "Session ready" while the history renders. The latch is per selection, so later streamed
  // refreshes (which briefly lag the deferred values) never bring the veil back.
  const [conversationPainted, setConversationPainted] = useState(false)
  useEffect(() => {
    setConversationPainted(false)
  }, [selectedSessionId])
  const deferredCaughtUp = deferredMessages === snapshot.messages
  useEffect(() => {
    if (
      !conversationPainted && selectedSessionId && snapshotSessionId === selectedSessionId
      && deferredCaughtUp
    ) setConversationPainted(true)
  }, [conversationPainted, deferredCaughtUp, selectedSessionId, snapshotSessionId])
  const sessionIsLoading = Boolean(
    selectedSessionId && (snapshotSessionId !== selectedSessionId || !conversationPainted),
  )

  // Manages loading overlay fade-in / fade-out around snapshot refresh.
  useEffect(() => {
    window.clearTimeout(loadingTimerRef.current)
    if (!selectedSessionId) {
      setLoadingPhase('hidden')
      return
    }
    if (sessionIsLoading) {
      setLoadingPhase('entering')
      loadingTimerRef.current = window.setTimeout(() => setLoadingPhase('visible'), 200)
    } else {
      setLoadingPhase('exiting')
      loadingTimerRef.current = window.setTimeout(() => setLoadingPhase('hidden'), 200)
    }
    return () => window.clearTimeout(loadingTimerRef.current)
  }, [selectedSessionId, sessionIsLoading])

  const displayedActivity = selectedSession?.id && compactingSessionIds.has(selectedSession.id)
    ? { kind: 'compacting' as const }
    : selectedSession
    ? sessionActivity(activity, selectedSession.status, piConnection)
    : null

  // Report one prolonged cable label per episode without recording session identity.
  useEffect(() => {
    if (displayedActivity?.kind !== 'connecting' || !selectedSessionId || !selectedSessionStatus)
      return
    const timer = window.setTimeout(() => {
      const cause = connectingCause(selectedSessionStatus, piConnection)
      if (cause)
        void postClientLog(
          'connection-stall',
          `cause=${cause}; connection=${piConnection}; sessionStatus=${selectedSessionStatus}; stream=${managerEventStreamState()}; silenceMs=${
            managerStreamSilenceMs() ?? 'none'
          }; hidden=${document.hidden}; ${connectionLoad()}`,
        )
    }, 10_000)
    return () => window.clearTimeout(timer)
  }, [displayedActivity?.kind, piConnection, selectedSessionId, selectedSessionStatus])

  // Composer and session lifecycle
  const handleConversationError = useCallback(
    (cause: unknown) => showToast('error', messageOf(cause)),
    [showToast],
  )
  const handleComposerAgentChange = useCallback(
    (agent: string) => activateAgent(selectedId, agent),
    [activateAgent, selectedId],
  )
  const handleComposerRequestAgentOptions = useCallback(
    () => fetchAgentOptions(selectedId),
    [fetchAgentOptions, selectedId],
  )
  /** Executes a composer command and synchronizes capabilities affected by it. */
  const handleComposerCommand = useCallback(async (command: JsonObject) => {
    const compacting = command.type === 'compact'
    const customInstructions = typeof command.customInstructions === 'string'
      ? command.customInstructions
      : undefined
    if (compacting) beginManualCompaction(customInstructions)
    let result: JsonObject
    try {
      result = await sendPiCommand(selectedId, command)
    } catch (cause) {
      if (compacting) failManualCompaction(cause, customInstructions)
      throw cause
    }
    if (compacting) {
      completeManualCompaction(result, customInstructions)
      if (result.success === false)
        showToast(
          'error',
          typeof result.error === 'string' ? result.error : 'Pi could not compact the session.',
        )
    }
    await refreshSnapshot(selectedId, 'snapshot:composer-command')
    return result
  }, [
    beginManualCompaction,
    completeManualCompaction,
    failManualCompaction,
    refreshSnapshot,
    selectedId,
    showToast,
  ])
  const [compactionDialogOpen, setCompactionDialogOpen] = useState(false)
  const openCompactionDialog = useCallback(() => setCompactionDialogOpen(true), [])
  const closeCompactionDialog = useCallback(() => setCompactionDialogOpen(false), [])
  /**
   * Runs a manual compaction from the dialog. Pi has no per-compaction reasoning setting, so a
   * different level is set on the session for the summary request and restored afterwards.
   */
  const compactFromDialog = useCallback((options: ManualCompactionOptions) => {
    setCompactionDialogOpen(false)
    const sessionId = selectedId
    const previousLevel = typeof snapshot.state?.thinkingLevel === 'string'
      ? snapshot.state.thinkingLevel
      : undefined
    const changeLevel = options.thinkingLevel !== undefined && previousLevel !== undefined
      && options.thinkingLevel !== previousLevel
    const setLevel = async (level: string): Promise<void> => {
      const result = await sendPiCommand(sessionId, { type: 'set_thinking_level', level })
      if (result.success === false)
        throw new Error(typeof result.error === 'string' ? result.error : 'Pi rejected the level')
    }
    void (async () => {
      if (changeLevel) await setLevel(options.thinkingLevel!)
      try {
        await handleComposerCommand({
          type: 'compact',
          ...(options.customInstructions
            ? { customInstructions: options.customInstructions }
            : {}),
        })
      } finally {
        if (changeLevel) await setLevel(previousLevel!)
      }
    })()
      .catch(handleConversationError)
  }, [handleComposerCommand, handleConversationError, selectedId, snapshot.state])
  const setAutoCompaction = useCallback((enabled: boolean) => {
    const sessionId = selectedId
    void sendPiCommand(sessionId, { type: 'set_auto_compaction', enabled })
      .then((result) => {
        if (result.success === false)
          throw new Error(
            typeof result.error === 'string' ? result.error : 'Pi rejected the change',
          )
        return refreshSnapshot(sessionId, 'snapshot:composer-command')
      })
      .catch(handleConversationError)
  }, [handleConversationError, refreshSnapshot, selectedId])
  /** Sends the current draft with the behavior supported by the active session. */
  const handleComposerSend = useCallback(
    async (
      message: string,
      images: JsonObject[],
      behavior: 'steer' | 'followUp',
      isCommand: boolean,
    ) => {
      if (selectedSessionIsShubAgent) return
      const slashCommand = isCommand ? /^\/[^\s]+/.exec(message.trim())?.[0] : undefined
      if (slashCommand) submittedSlashCommandRef.current.set(selectedId, slashCommand)
      else submittedSlashCommandRef.current.delete(selectedId)
      const command: JsonObject = { type: 'prompt', message, images }
      const isSteering = !isCommand && selectedSessionStatus === 'running' && behavior === 'steer'
      if (selectedSessionStatus === 'running') command.streamingBehavior = behavior
      if (isSteering) addPendingSteering(message)
      const optimisticId = !isSteering && !isCommand ? addOptimisticUserMessage(message) : undefined
      try {
        await sendPiCommand(selectedId, command)
        if (!isCommand) retainNewSession(selectedId)
        setScrollToBottomRequest((current) => current + 1)
      } catch (cause) {
        if (optimisticId) removeLiveMessage(optimisticId)
        if (isSteering) removePendingSteering(message)
        throw cause
      }
    },
    [
      addOptimisticUserMessage,
      addPendingSteering,
      removeLiveMessage,
      removePendingSteering,
      retainNewSession,
      selectedId,
      selectedSessionIsShubAgent,
      selectedSessionStatus,
    ],
  )

  // The two ways a generated OpenUI control can act. Both refuse read-only and non-selected sessions.
  const openUiActions = useMemo(() => ({
    append: (message: string) => {
      if (!selectedId || selectedId !== selectedIdRef.current || selectedShubAgentRef.current)
        return
      setComposerDraftRequest({
        id: crypto.randomUUID(),
        sessionId: selectedId,
        message,
        append: true,
      })
    },
    send: (message: string) => {
      if (!selectedId || selectedId !== selectedIdRef.current || selectedShubAgentRef.current)
        return
      void handleComposerSend(message, [], 'steer', false).catch((cause) =>
        showToast('error', messageOf(cause))
      )
    },
  }), [selectedId, handleComposerSend, showToast])
  // Waiting ask_user_question calls of the selected session; each renders inside its tool call.
  const selectedPendingUi = selectedSession?.pendingUi
  const pendingQuestions = useMemo<PendingQuestions>(() => ({
    pending: (selectedPendingUi ?? []).flatMap((request) => {
      const question = askUserQuestionRequest(request)
      return question && typeof request.id === 'string'
        ? [{ requestId: request.id, toolCallId: question.toolCallId, ui: question.ui }]
        : []
    }),
    answer: (requestId, answer) => {
      const sessionId = selectedId
      void sendPiCommand(sessionId, {
        type: 'extension_ui_response',
        id: requestId,
        value: JSON.stringify(answer),
      })
        .then(() => closeDialog({ sessionId, request: { id: requestId } }))
        .catch((cause) => showToast('error', messageOf(cause)))
    },
  }), [closeDialog, selectedId, selectedPendingUi, showToast])
  /** Retracts one queued steering message while preserving the rest of Pi's queues. */
  const handleRetractSteering = useCallback(
    async (index: number, message: string): Promise<void> => {
      const response = await sendPiCommand(selectedId, { type: 'clear_queue' })
      const data = isObject(response.data) ? response.data : null
      const steering = Array.isArray(data?.steering)
        ? data.steering.filter((message): message is string => typeof message === 'string')
        : []
      const followUp = Array.isArray(data?.followUp)
        ? data.followUp.filter((message): message is string => typeof message === 'string')
        : []
      const targetIndex = index >= 0 && index < steering.length && steering[index] === message
        ? index
        : steering.indexOf(message)
      const remainingSteering = targetIndex >= 0
        ? steering.toSpliced(targetIndex, 1)
        : steering
      for (const message of remainingSteering) {
        await sendPiCommand(selectedId, { type: 'steer', message })
      }
      for (const message of followUp) {
        await sendPiCommand(selectedId, { type: 'follow_up', message })
      }
    },
    [selectedId],
  )
  const handleComposerAbort = useCallback(() => sendPiCommand(selectedId, { type: 'abort' }), [
    selectedId,
  ])
  /** Resends a failed turn's prompt as a fresh follow-up message. */
  const retryConversationPrompt = useCallback(
    async (prompt: string): Promise<void> => {
      await handleComposerSend(prompt, [], 'followUp', false)
    },
    [handleComposerSend],
  )
  /** Starts a real Pi session in the current workspace (sidebar + / empty-state CTA). */
  const handleNewSession = useCallback(async (): Promise<void> => {
    await startNewSession(() => createSession(workspacePath))
  }, [startNewSession, workspacePath])
  /** Re-runs the session list refresh after a failed load. */
  const handleRetrySessions = useCallback((): void => {
    void refreshSessions('sessions:retry')
  }, [refreshSessions])
  const handlePromptImprovement = useCallback(
    (prompt: string, direction?: string) => {
      if (!selectedId)
        return Promise.reject(new Error('Start the session before improving prompts'))
      return improvePrompt(selectedId, prompt, direction)
    },
    [selectedId],
  )
  /** Persists the draft through Pi's prompt directories and confirms its scope to the user. */
  const handleSavePrompt = useCallback(async (
    scope: 'global' | 'project',
    name: string,
    content: string,
  ) => {
    const saved = await savePrompt(selectedSession?.cwd ?? workspacePath, scope, name, content)
    showToast(
      'notice',
      `Prompt “${name}” saved ${scope === 'global' ? 'globally' : 'for this project'}.`,
    )
    return saved
  }, [selectedSession?.cwd, showToast, workspacePath])
  const handleComposerSelectOpened = useCallback(() => setRequestedSelect(null), [])
  /** Kept stable so streamed updates do not defeat each tool call card's memoization. */
  const handleOpenShubAgentSession = useCallback(
    (cwd: string, sessionPath: string): Promise<void> => openPinnedSession({ cwd, sessionPath }),
    [openPinnedSession],
  )
  const analysisAvailable = selectedSession !== undefined
    && snapshotSessionId === selectedSession.id
  const pendingDialog = pendingDialogForSession(sessions, selectedId)
  const visibleDialog = pendingDialog ?? visibleDialogForSession(dialog, selectedId)

  const markComposerDraftApplied = useCallback((id: string) => {
    setComposerDraftRequest((current) => current?.id === id ? undefined : current)
  }, [])

  // Commands and keyboard shortcuts
  /** Executes a productivity command in the context of the active session. */
  const { handleOpenTab } = viewerState
  /** A mapping run is a new session here, switched to the chosen model before `/atlas` is sent. */
  const startAtlasMapping = useCallback(
    async (model: { provider: string; modelId: string }): Promise<boolean> => {
      const session = await startAndSelectSession(async () => {
        const created = await createSession(workspacePath)
        await sendPiCommand(created.id, {
          type: 'set_model',
          provider: model.provider,
          modelId: model.modelId,
        })
        return created
      }, '/atlas')
      return session !== null
    },
    [startAndSelectSession, workspacePath],
  )
  const executeCommand = useCallback((id: CommandId): void => {
    // Read-only shub-agent child sessions have no composer or session selects;
    // their shortcuts and palette entries would be silent no-ops.
    if (selectedShubAgentRef.current && shubReadOnlyCommands.includes(id)) return
    const rightWidget = rightWidgetFromCommand(id)
    if (rightWidget) {
      if (rightWidget === 'analysis' && !analysisAvailable) return
      openRightWidget(rightWidget)
      return
    }
    if (id === 'open-palette') {
      setCommandPaletteOpen(true)
      return
    }
    if (id === 'open-atlas') {
      handleOpenTab(atlasTabId)
      return
    }
    if (id === 'new-terminal-tab') {
      void createViewerTerminal()
      return
    }
    if (id === 'open-settings') {
      openSettings()
      return
    }
    if (id === 'open-terminal') {
      void openTerminal(workspacePath, terminalCommand).catch((cause) =>
        showToast('error', messageOf(cause))
      )
      return
    }
    if (id === 'open-vscode') {
      void openVSCode(
        workspacePath,
        project.name,
        vscodeWorkspaceName,
        vscodeColor,
        isMainWorktree,
      )
        .catch((cause) => showToast('error', messageOf(cause)))
      return
    }
    if (id === 'new-session') {
      void startNewSession(() => createSession(workspacePath))
      return
    }
    if (id === 'send') {
      setSubmitRequest((current) => current + 1)
      return
    }
    if (id === 'abort' && selectedId) {
      void sendPiCommand(selectedId, { type: 'abort' }).catch((cause) =>
        showToast('error', messageOf(cause))
      )
      return
    }
    if (id === 'open-agent' || id === 'open-model' || id === 'open-thinking') {
      setRequestedSelect(id === 'open-agent' ? 'agent' : id === 'open-model' ? 'model' : 'thinking')
      return
    }
    if (id === 'copy-last-response') {
      const text = lastAssistantText(snapshot.messages)
      if (!text) {
        showToast('notice', 'No assistant response to copy.')
        return
      }
      void navigator
        .clipboard
        .writeText(text)
        .then(() => showToast('notice', 'Last response copied.'))
        .catch((cause) => showToast('error', messageOf(cause)))
      return
    }
    if (id === 'open-directory-picker') {
      onOpenHome()
      return
    }
    if (id === 'workspace-previous' && recentWorkspacePaths.length > 1) {
      selectWorkspace(recentWorkspacePaths[1])
      return
    }
    if (id === 'focus-composer') {
      setFocusComposerRequest((current) => current + 1)
      return
    }
    if (id === 'next-session' || id === 'previous-session') {
      const visible = sidebarSessions(recentSessions, workspacePath, sentSessions)
      const currentIndex = visible.findIndex((session) => session.id === selectedId)
      const targetIndex = id === 'next-session' ? currentIndex + 1 : currentIndex - 1
      if (targetIndex >= 0 && targetIndex < visible.length) setSelectedId(visible[targetIndex].id)
      return
    }
    if (id === 'toggle-conversation-view') {
      setConversationView((current) => {
        const next = current === 'show' ? 'hide' : 'show'
        window.localStorage.setItem('pi-livecraft.conversation-view', next)
        return next
      })
      return
    }
    if (id === 'open-explorer') {
      void openExplorer(workspacePath).catch((cause) => showToast('error', messageOf(cause)))
      return
    }
  }, [
    openRightWidget,
    openSettings,
    recentSessions,
    recentWorkspacePaths,
    selectWorkspace,
    selectedId,
    sentSessions,
    analysisAvailable,
    onOpenHome,
    setSelectedId,
    showToast,
    snapshot.messages,
    startNewSession,
    terminalCommand,
    isMainWorktree,
    vscodeWorkspaceName,
    workspacePath,
    project.name,
    vscodeColor,
    handleOpenTab,
    createViewerTerminal,
  ])

  const paletteCommands: PaletteCommand[] = useMemo(() => {
    const visibleIds = sidebarSessions(recentSessions, workspacePath, sentSessions).map((session) =>
      session.id
    )
    const selectedIndex = selectedId ? visibleIds.indexOf(selectedId) : -1
    return commandDefinitions.map((definition) => {
      const rightWidget = rightWidgetFromCommand(definition.id)
      const unavailableWidget = rightWidget === 'analysis' && !analysisAvailable
      return {
        ...definition,
        shortcut: shortcuts[definition.id],
        disabled: unavailableWidget
          || ([
              'send',
              'abort',
              'open-thinking',
              'open-model',
              'open-agent',
              'copy-last-response',
            ] as CommandId[])
              .includes(definition.id) && !selectedSession
          || (selectedSessionIsShubAgent && shubReadOnlyCommands.includes(definition.id))
          || (definition.id === 'abort' && selectedSession?.status !== 'running')
          || (definition.id === 'workspace-previous' && recentWorkspacePaths.length < 2)
          || (definition.id === 'next-session'
            && (selectedIndex === -1 || selectedIndex >= visibleIds.length - 1))
          || (definition.id === 'previous-session' && selectedIndex <= 0),
        onExecute: () => executeCommand(definition.id),
      }
    })
  }, [
    executeCommand,
    recentSessions,
    recentWorkspacePaths,
    selectedId,
    selectedSession,
    selectedSessionIsShubAgent,
    sentSessions,
    analysisAvailable,
    shortcuts,
    workspacePath,
  ])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      const target = event.target
      if (
        target instanceof HTMLElement
        && (target.closest('.browser-view') || target.closest('.terminal-view'))
      ) return
      if (
        target instanceof HTMLElement && (target
          .isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
        && event.key !== 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey
      ) return
      const shortcut = shortcutFromEvent(event)
      const command = (Object.entries(shortcuts) as [CommandId, string | undefined][])
        .find(([, value]) => value === shortcut)
        ?.[0]
      if (!command) return
      if (
        event.key === 'Escape' && (commandPaletteOpen || settingsOpen || visibleDialog || document
          .querySelector(
            '[aria-modal="true"],.composer-select-content,[data-radix-select-content],.slash-commands',
          ))
      ) return
      event.preventDefault()
      executeCommand(command)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    commandPaletteOpen,
    executeCommand,
    settingsOpen,
    shortcuts,
    visibleDialog,
  ])

  /** Positions the conversation on an element chosen from a session navigation widget. */
  const navigateToConversationTarget = useCallback((target: ConversationNavigationTarget): void => {
    if (target.kind === 'tool' || target.kind === 'turn') changeConversationView('show')
    setConversationNavigation((current) => ({ id: (current?.id ?? 0) + 1, target }))
  }, [changeConversationView])

  // Application layout
  const rightPanelVisible = activeRightWidget === 'quotas' || activeRightWidget === 'environment'
    || activeRightWidget === 'processes' || activeRightWidget === 'analysis'
    || activeRightWidget === 'diagnostics' || activeRightWidget === 'pi-extensions'
    || activeRightWidget === 'providers'

  if (projectDiscoveryError) {
    return (
      <main className='project-unavailable'>
        <section className='welcome'>
          <span className='brand-mark large'>π</span>
          <h1>{project.kind === 'folder' ? 'Folder unavailable' : 'Repository unavailable'}</h1>
          <p>
            {project.name} can't be opened. {project.kind === 'folder'
              ? 'The folder may have been moved or deleted.'
              : 'It may have been moved, deleted, or is no longer a Git repository.'}
          </p>
          <button className='welcome-action' onClick={retryProjectDiscovery} type='button'>
            Retry
          </button>
          <button className='welcome-action' onClick={onOpenHome} type='button'>
            Back to projects
          </button>
        </section>
      </main>
    )
  }

  return (
    <div
      className={`app-shell project-themed ${
        workspaceSidebarCollapsed ? 'workspace-sidebar-collapsed ' : ''
      }${rightPanelVisible ? 'right-sidebar-visible' : 'right-sidebar-collapsed'}`}
      style={{
        '--project-color': project.color,
        '--right-sidebar-width': `${rightSidebarWidth}px`,
        '--workspace-sidebar-width': `${workspaceSidebarWidth}px`,
        '--file-pane-share': `${filePaneShare * 100}%`,
      } as CSSProperties}
    >
      <WorkspaceTopBar
        project={project}
        projectDetails={projectWorkspaces[project.root]}
        workspacePath={workspacePath}
        workspaceGit={workspaceGit}
        workspaceActivity={workspaceActivity}
        sessions={sessions}
        selectedId={selectedId}
        compactingSessionIds={compactingSessionIds}
        completedSessionIds={completedSessionIds}
        failedSessionIds={failedSessionIds}
        collapsed={workspaceSidebarCollapsed}
        onToggleCollapsed={toggleWorkspaceSidebar}
        onRefreshWorkspaces={retryProjectDiscovery}
        onOpenVSCode={(workspace) => {
          void openVSCode(
            workspace.path,
            project.name,
            workspace.branch ?? workspace.path,
            worktreeColor(project.root, workspace.path, project.color),
            workspace.main,
          )
            .catch((cause) => showToast('error', messageOf(cause)))
        }}
        onCopyWorkspacePath={(workspace) => {
          void navigator
            .clipboard
            .writeText(workspace.path)
            .then(() => showToast('notice', `Copied ${workspace.path}`))
            .catch((cause) => showToast('error', messageOf(cause)))
        }}
        onDeleteWorktree={async (workspace) => {
          const mainPath = projectWorkspaces[project.root]
            ?.workspaces
            .find(({ main }) => main)
            ?.path ?? project.root
          await deleteWorktree(mainPath, workspace.path)
          if (workspacePath === workspace.path) selectWorkspace(mainPath)
          retryProjectDiscovery()
          showToast('notice', `Deleted worktree ${workspace.branch ?? workspace.path}`)
        }}
        onCreateWorktree={async (branch) => {
          await createWorktree(branch)
          showToast('notice', `Created worktree ${branch}`)
        }}
        onSelectWorkspace={selectWorkspace}
      />
      <WorkspaceSidebar
        archivedSessionPaths={archivedSessionPaths}
        collapsed={workspaceSidebarCollapsed}
        compactingSessionIds={compactingSessionIds}
        completedSessionIds={completedSessionIds}
        failedSessionIds={failedSessionIds}
        isRefreshing={isRefreshingSessions}
        pinnedSessions={pinnedSessions}
        recentSessions={recentSessions}
        sentSessions={sentSessions}
        sessions={sessions}
        selectedId={selectedId}
        width={workspaceSidebarWidth}
        workspacePath={workspacePath}
        project={project}
        projectDetails={projectWorkspaces[project.root]}
        onOpenPinnedSession={openPinnedSession}
        onNewSession={handleNewSession}
        onRefreshSessions={() => {
          void refreshSessions('sessions:manual')
          void refreshPinnedSessions('pins:manual')
        }}
        onOpenSession={async (recentSession) => {
          await startAndSelectSession(() => openSession(workspacePath, recentSession.sessionPath))
        }}
        onSelectSession={setSelectedId}
        onError={(cause) => showToast('error', messageOf(cause))}
        workspaceGit={workspaceGit}
        onGitCommit={async (message) => {
          await commitChanges(workspacePath, message)
        }}
        onGitDiscard={async (path) => {
          await discardChanges(workspacePath, path)
        }}
        onGitPull={() => pullCommits(workspacePath)}
        onGitPush={() => pushCommits(workspacePath)}
        onGitFileSelect={(path, commitHash) => getGitFileDiff(workspacePath, path, commitHash)}
        onGitCommitFiles={(hash) => getGitCommitFiles(workspacePath, hash)}
        onGitOutgoingChanges={() => getGitOutgoingChanges(workspacePath)}
        onGitOutgoingFileSelect={(path) => getGitOutgoingFileDiff(workspacePath, path)}
        onGitRefresh={(cause) => refreshGit(cause, workspacePath, true)}
        onGitReset={async (hash) => {
          return await resetGitCommit(workspacePath, hash)
        }}
        onGitRevert={async (hash) => {
          return await revertGitCommit(workspacePath, hash)
        }}
        onOpenFile={viewerState.handleOpenFile}
        onPinFile={(path) => viewerState.handlePinTab(`file:${path}`)}
        onOpenGitDiff={(
          path,
          diff,
          before,
          beforeAvailable,
          after,
          afterAvailable,
          commitHash,
          pin,
        ) => {
          viewerState.handleOpenGitDiff(
            path,
            diff,
            before,
            beforeAvailable,
            after,
            afterAvailable,
            commitHash,
          )
          if (pin) viewerState.handlePinTab(`git:${commitHash ?? 'working-tree'}:${path}`)
        }}
        onCloseSession={closeManagedSession}
        onReloadSession={handleReloadSession}
        onRenameSession={renameManagedSession}
        onMoveSession={moveManagedSession}
        onResize={updateWorkspaceSidebarWidth}
        onToggleProjectPin={toggleProjectPin}
        onToggleSessionArchive={toggleSessionArchive}
      />

      <main className='workspace'>
        <ManagerRuntimeNotice
          activeSession={sessions.some(({ status }) =>
            status === 'running' || status === 'starting'
          )}
          status={managerRuntimeStatus}
          onError={(cause) => showToast('error', messageOf(cause))}
          onRestart={restartManager}
        />
        {selectedSession
          ? (
            <>
              <ChatTopBar
                running={selectedSession.status === 'running'}
                session={selectedSession}
                stats={snapshot.stats}
                mediaAttachments={mediaAttachments}
                compactions={compactions}
                compacting={displayedActivity?.kind === 'compacting'}
                conversationView={conversationView}
                reasoningView={reasoningView}
                turnView={turnView}
                onConversationViewChange={changeConversationView}
                onReasoningViewChange={changeReasoningView}
                onTurnViewChange={changeTurnView}
              />
              {((snapshotSessionId === selectedSession.id && conversationPainted)
                || loadingPhase === 'exiting') && (
                <>
                  <div className='conversation-panel'>
                    <SessionIndexOverlay
                      activeSessionId={selectedSession.id}
                      key={selectedSession.id}
                      messages={snapshot.messages}
                      onNavigate={navigateToConversationTarget}
                      requestDurations={observedRequestDurations}
                      sessionMessagesAvailable={snapshotSessionId === selectedSession.id}
                    />
                    <OpenUiDraftContext.Provider
                      value={selectedSessionIsShubAgent || snapshotSessionId !== selectedSession.id
                        ? null
                        : openUiActions}
                    >
                      <PendingQuestionsContext.Provider
                        value={selectedSessionIsShubAgent
                            || snapshotSessionId !== selectedSession.id
                          ? null
                          : pendingQuestions}
                      >
                        <LiveConversation
                          activity={displayedActivity}
                          agentName={selectedSession.activeAgent}
                          activityDetail={selectedSession.extensionStatuses?.[
                            ACTIVITY_DETAIL_STATUS_KEY
                          ]}
                          autoCompactionEnabled={typeof snapshot.state?.autoCompactionEnabled
                              === 'boolean'
                            ? snapshot.state.autoCompactionEnabled
                            : undefined}
                          compaction={compaction}
                          compactionModel={isObject(snapshot.state?.model)
                            ? snapshot.state.model
                            : undefined}
                          conversationView={conversationView}
                          reasoningView={reasoningView}
                          turnView={turnView}
                          key={selectedSession.id}
                          stream={stream}
                          messages={deferredMessages}
                          navigationRequest={conversationNavigation}
                          onError={handleConversationError}
                          onFork={handleForkConversation}
                          onDelete={handleDeleteConversation}
                          onOpenShubAgentSession={handleOpenShubAgentSession}
                          onOpenPiSettings={openPiSettings}
                          onRequestPiSettings={requestCompactionPiSettings}
                          onLoadCompactionInput={loadCompactionInput}
                          onRetry={retryConversationPrompt}
                          onRetractSteering={handleRetractSteering}
                          pendingSteering={pendingSteering}
                          piSettings={piSettings}
                          piSettingsError={piSettingsError}
                          piSettingsLoading={piSettingsLoading}
                          repositoryRoot={workspaceGit[workspacePath]?.root}
                          requestDurations={observedRequestDurations}
                          scrollToBottomRequest={scrollToBottomRequest}
                          workingDirectory={selectedSession.cwd}
                          toolDurations={observedToolDurations}
                        />
                      </PendingQuestionsContext.Provider>
                    </OpenUiDraftContext.Provider>
                  </div>
                  <div className='composer-area'>
                    <ToastStack onDismiss={dismissToast} toasts={visibleToasts} />
                    <Composer
                      key={selectedSession.id}
                      session={selectedSession}
                      snapshot={snapshot}
                      agentBusy={Boolean(agentBusy[selectedSession.id])}
                      agentOptions={agentOptions[selectedSession.id] ?? emptyAgentOptions}
                      agentOptionsLoading={Boolean(agentOptionsLoading[selectedSession.id])}
                      selectedAgent={selectedSession.activeAgent ?? ''}
                      onAgentChange={handleComposerAgentChange}
                      onRequestAgentOptions={handleComposerRequestAgentOptions}
                      onCommand={handleComposerCommand}
                      commands={snapshot.commands}
                      agentLoading={snapshotSessionId !== selectedSession.id}
                      focusRequest={focusComposerRequest}
                      draftRequest={composerDraftRequest?.sessionId === selectedSession.id
                        ? composerDraftRequest
                        : undefined}
                      onDraftApplied={markComposerDraftApplied}
                      onDraftChange={updateSessionDraft}
                      showAgentSelector={snapshotSessionId !== selectedSession.id
                        || snapshot.commands.some((command) => command.name === 'agent')}
                      running={selectedSession.status === 'running'}
                      onSend={handleComposerSend}
                      onAbort={handleComposerAbort}
                      onImprovePrompt={handlePromptImprovement}
                      onSavePrompt={handleSavePrompt}
                      onError={handleConversationError}
                      onOpenCompaction={openCompactionDialog}
                      readOnly={selectedSessionIsShubAgent}
                      shubContextTokens={selectedRecentSession?.shubContextTokens}
                      basaltSamplingDefaults={basaltSamplingDefaults}
                      requestedSelect={requestedSelect}
                      onSelectOpened={handleComposerSelectOpened}
                      submitRequest={submitRequest}
                    />
                    {compactionDialogOpen && (
                      <CompactionDialog
                        autoCompactionEnabled={typeof snapshot.state?.autoCompactionEnabled
                            === 'boolean'
                          ? snapshot.state.autoCompactionEnabled
                          : undefined}
                        compacting={isCompactionActive(compaction)
                          || snapshot.state?.isCompacting === true}
                        environment={environment}
                        contextUsage={isObject(snapshot.stats?.contextUsage)
                          ? snapshot.stats.contextUsage
                          : undefined}
                        messages={snapshot.messages}
                        model={isObject(snapshot.state?.model) ? snapshot.state.model : undefined}
                        modelInfo={currentModelInfo(snapshot)}
                        onClose={closeCompactionDialog}
                        onCompact={compactFromDialog}
                        onError={handleConversationError}
                        onLoadPrompts={getPiCompactionPrompts}
                        onOpenPiSettings={() => {
                          setCompactionDialogOpen(false)
                          openPiSettings()
                        }}
                        onRequestPiSettings={requestCompactionPiSettings}
                        onSetAutoCompaction={setAutoCompaction}
                        piSettings={piSettings}
                        piSettingsError={piSettingsError}
                        running={selectedSession.status === 'running'}
                        thinkingLevel={typeof snapshot.state?.thinkingLevel === 'string'
                          ? snapshot.state.thinkingLevel
                          : 'off'}
                        thinkingLevels={snapshot.thinkingLevels}
                      />
                    )}
                  </div>
                </>
              )}
              {loadingPhase !== 'hidden' && (
                <>
                  <section
                    aria-busy={loadingPhase !== 'exiting' ? true : undefined}
                    aria-live={loadingPhase !== 'exiting' ? 'polite' : undefined}
                    className={`welcome session-loading session-loading-${loadingPhase}`}
                  >
                    <span className='brand-mark large brand-mark-loading'>π</span>
                    <h1>Connecting to Pi…</h1>
                    <p>Loading the session and its capabilities.</p>
                    <span aria-hidden='true' className='session-loading-indicator' />
                  </section>
                  {loadingPhase !== 'exiting' && (
                    <ToastStack onDismiss={dismissToast} standalone toasts={visibleToasts} />
                  )}
                </>
              )}
            </>
          )
          : creatingSession
          ? (
            <>
              <section className='welcome' aria-busy='true'>
                <span className='brand-mark large brand-mark-loading'>π</span>
                <h1>Starting new session…</h1>
                <p>Initializing Pi and its agents.</p>
                <span aria-hidden='true' className='session-loading-indicator' />
              </section>
              <ToastStack onDismiss={dismissToast} standalone toasts={visibleToasts} />
            </>
          )
          : (
            <>
              <section className='welcome'>
                <span className='brand-mark large'>π</span>
                {sessionLoadError
                  ? (
                    <>
                      <h1>Couldn't load sessions</h1>
                      <p>{messageOf(sessionLoadError)}</p>
                      <button
                        className='welcome-action'
                        onClick={handleRetrySessions}
                        type='button'
                      >
                        Retry
                      </button>
                    </>
                  )
                  : isRefreshingSessions && sessions.length === 0
                  ? (
                    <>
                      <h1>Loading sessions…</h1>
                      <p>Reading this workspace's Pi sessions.</p>
                    </>
                  )
                  : sessions.length === 0
                  ? (
                    <>
                      <h1>No sessions yet</h1>
                      <p>This workspace has no Pi sessions. Start one to begin.</p>
                      <button className='welcome-action' onClick={handleNewSession} type='button'>
                        Start a session
                      </button>
                    </>
                  )
                  : (
                    <>
                      <h1>No session selected</h1>
                      <p>Choose a session from the sidebar to continue.</p>
                    </>
                  )}
              </section>
              <ToastStack onDismiss={dismissToast} toasts={visibleToasts} />
            </>
          )}
        <FileContentPane
          activeTabId={viewerState.activeTabId}
          atlas={{
            label: 'Atlas',
            icon: <AtlasIcon />,
            content: (
              <AtlasPane
                askSessionId={atlasAskSessionId}
                models={snapshot.models}
                onStartMapping={startAtlasMapping}
                visible={viewerState.activeView?.kind === 'atlas'}
                workspacePath={workspacePath}
              />
            ),
          }}
          browserSelection={browserSelection}
          browserSessionNames={browserNames}
          browserSessionId={selectedBrowserIdentity?.sessionId}
          browserProvisional={browserProvisional}
          browserPageAttention={browserPageAttention}
          describeSession={describeSession}
          gitDiffTabs={viewerState.gitDiffTabs}
          key={workspacePath}
          onActivateTab={viewerState.handleActivateTab}
          onBrowserInteractionChange={setInteractiveBrowserPage}
          onBrowserPageCreated={handleBrowserPageCreated}
          onCloseTabs={viewerState.handleCloseTabs}
          onOpenTab={viewerState.handleOpenTab}
          onPinTab={viewerState.handlePinTab}
          onResize={updateFilePaneShare}
          onSelectBrowser={setBrowserSelection}
          previewTabId={viewerState.previewTabId}
          share={filePaneShare}
          tabIds={viewerState.tabIds}
          terminals={viewerTerminals}
          workspacePath={workspacePath}
        />
      </main>

      <RightSidebar
        activeSessionId={selectedId}
        activeWidget={activeRightWidget}
        messages={snapshot.messages}
        running={selectedSessionStatus === 'running'}
        requestDurations={observedRequestDurations}
        toolDurations={observedToolDurations}
        stream={stream}
        analysisAvailable={analysisAvailable}
        currentQuotaProvider={currentQuotaProvider}
        onConversationNavigate={navigateToConversationTarget}
        browserProjects={browserProjects}
        browserProjectId={project.id}
        browserSelection={browserSelection}
        browserSessionNames={browserNames}
        browserSessionId={selectedBrowserIdentity?.sessionId}
        browserProvisional={browserProvisional}
        interactiveBrowserPage={interactiveBrowserPage}
        onBrowserPageCreated={handleBrowserPageCreated}
        onOpenBrowser={(selection) => {
          setBrowserSelection(selection)
          viewerState.handleOpenTab(browserTabId)
        }}
        onOpenSettings={openSettings}
        onOpenTerminal={viewerTerminals.openTerminal}
        onResize={updateRightSidebarWidth}
        quotas={quotas}
        environment={environment}
        shubAgentName={selectedShubAgentName}
        sessionCommands={snapshot.commands}
        sessionState={snapshot.state}
        sessionStats={snapshot.stats}
        width={rightSidebarWidth}
        workspacePath={workspacePath}
        onEnvironmentRefresh={() => refreshSessionEnvironment(selectedId)}
        onEnvironmentToolActiveChange={changeEnvironmentTool}
        onQuotaAutostartChange={changeQuotaAutostart}
        onQuotaRefresh={() => refreshSessionQuotas(selectedId, false)}
        onQuotaReset={redeemQuotaReset}
        onBasaltDetails={readBasaltDetails}
        onWidgetSelect={(widget) =>
          setActiveRightWidget((current) => {
            const next = current === widget ? null : widget
            window.localStorage.setItem('pi-livecraft.right-sidebar-widget', next ?? 'none')
            return next
          })}
      />

      {visibleDialog && (
        <ExtensionDialog
          dialog={visibleDialog}
          onClose={() => closeDialog(visibleDialog)}
          onError={(cause) => showToast('error', messageOf(cause))}
        />
      )}
      {commandPaletteOpen && (
        <CommandPalette
          commands={paletteCommands}
          onClose={() => setCommandPaletteOpen(false)}
        />
      )}
      {settingsOpen && (
        <SettingsPanel
          definitions={commandDefinitions}
          shortcuts={shortcuts}
          terminalCommand={terminalCommand}
          themes={allThemes(themePreferences)}
          activeThemeId={activeTheme.id}
          initialTab={settingsInitialTab}
          piSettings={piSettings}
          piSettingsError={piSettingsError}
          onPiSettingChange={changePiSetting}
          onPiSettingsSaveDocument={savePiSettings}
          onPiSettingsReload={loadPiSettings}
          onChange={(id, shortcut) => {
            const next = { ...shortcuts, [id]: shortcut }
            setShortcuts(next)
            window.localStorage.setItem('pi-livecraft.shortcuts', JSON.stringify(next))
          }}
          onTerminalCommandChange={(value) => {
            setTerminalCommand(value)
            window.localStorage.setItem('pi-livecraft.terminal-command', value)
          }}
          onSelectTheme={selectTheme}
          onDuplicateTheme={duplicateActiveTheme}
          onRenameTheme={renameSelectedTheme}
          onUpdateThemeColor={updateSelectedThemeColor}
          onDeleteTheme={deleteSelectedTheme}
          onResetTheme={resetSelectedTheme}
          onReset={() => {
            setShortcuts(defaultShortcuts)
            window.localStorage.setItem('pi-livecraft.shortcuts', JSON.stringify(defaultShortcuts))
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  )
}

/** Lit une éventuelle ancienne liste invalide sans empêcher l'ouverture de l'application. */
function readShortcuts(): Partial<Record<CommandId, string>> {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem('pi-livecraft.shortcuts') ?? 'null',
    )
    if (!isObject(value)) return defaultShortcuts
    const primaryModifier = navigator.platform.toLowerCase().includes('mac') ? 'meta' : 'ctrl'
    const stored = Object
      .entries(value)
      .filter(([key, shortcut]) =>
        key !== 'send' && commandDefinitions.some((definition) => definition.id === key)
        && typeof shortcut === 'string'
      )
      .map(([key, shortcut]) => [key, migrateLegacyShortcut(shortcut as string, primaryModifier)])
    return { ...defaultShortcuts, ...Object.fromEntries(stored) } as Partial<
      Record<CommandId, string>
    >
  } catch {
    return defaultShortcuts
  }
}

function readTerminalCommand(): string {
  const stored = window.localStorage.getItem('pi-livecraft.terminal-command')
  return stored && stored.trim() && stored.includes('{cwd}') ? stored : ''
}

function removeRecordKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  const next = { ...record }
  delete next[key]
  return next
}

function isManagerRuntimeStatus(value: unknown): value is ManagerRuntimeStatus {
  if (!isObject(value) || typeof value.canRestart !== 'boolean' || typeof value.state !== 'string')
    return false
  return value.state === 'checking' || value.state === 'current' || value.state === 'stale' || value
        .state === 'restarting'
    || value.state === 'disconnected' || value.state === 'unknown'
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export default App

/** The catalog entry of the session's model, which carries its context window and output limit. */
function currentModelInfo(snapshot: SessionSnapshot): JsonObject | undefined {
  const model = snapshot.state?.model
  if (!isObject(model)) return undefined
  return snapshot.models.find((entry) => entry.provider === model.provider && entry.id === model.id)
}
