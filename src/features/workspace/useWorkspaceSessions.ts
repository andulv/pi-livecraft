import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  closeSession as requestCloseSession,
  reloadSession as requestReloadSession,
  createWorktree as createStoredWorktree,
  getGitProject,
  getProjectDetails,
  listRecentSessions,
  listSessions,
  listWorkspaceActivity,
  moveSession as moveStoredSession,
  openSession as requestOpenSession,
  renameSession as renameStoredSession,
  resolveSessions,
  sendPiCommand,
} from '../../api.ts'
import type { RequestCause } from '../../api.ts'
import type {
  GitProject,
  JsonObject,
  RecentSession,
  SessionSummary,
} from '../../../shared/types.ts'
import {
  readArchivedSessionPaths,
  toggleArchivedSessionPath,
  writeArchivedSessionPaths,
} from './archived-sessions.ts'
import { readPinnedSessions, togglePinnedSession, writePinnedSessions } from './pinned-sessions.ts'
import { recentWorkspaces } from './recent-workspaces.ts'
import {
  WORKSPACE_SESSION_SELECTION_STORAGE_KEY,
  forgetWorkspaceSession,
  readWorkspaceSessionSelections,
  rememberWorkspaceSession,
  type WorkspaceSessionSelections,
  writeWorkspaceSessionSelections,
} from './workspace-session-state.ts'
import type { Project } from './projects.ts'
import { placeholderSessionTitle } from '../../../shared/session-title.ts'
import {
  nextActiveSessionId,
  reconcileSessionNames,
  reusableNewSession,
  sidebarSessions,
  type SessionActionTarget,
} from './sidebar-sessions.ts'

import { discardableNewSessions, restoreWorkspaceSession } from './session-selection.ts'
import { composerDraftKey, readComposerDraft } from '../composer/composer-utils.ts'

interface WorkspaceSessionsOptions {
  project: Project
  /** Workspace requested by the URL; preferred over the persisted default. */
  initialWorkspacePath?: string
  /** Session path requested by the URL; opened instead of auto-selecting the newest. */
  initialSessionPath?: string
  onDraftMessage: (sessionId: string, message: string) => void
  onError: (cause: unknown) => void
  onInitialMessageSent: () => void
  onSessionsRefreshed: (sessions: SessionSummary[]) => void
}

interface StartSessionOptions {
  draftMessage?: string
  refreshCwd?: string
  initialImages?: JsonObject[]
  initialMessage?: string
}

const MAX_COMPLETED_SESSIONS = 30

/** Owns workspace selection, session lists, persistence, and session creation. */
export function useWorkspaceSessions(
  {
    project,
    initialWorkspacePath,
    initialSessionPath,
    onDraftMessage,
    onError,
    onInitialMessageSent,
    onSessionsRefreshed,
  }: WorkspaceSessionsOptions,
) {
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [recentSessions, setRecentSessions] = useState<RecentSession[]>([])
  const [sentSessions, setSentSessions] = useState<RecentSession[]>([])
  const [pinnedSessions, setPinnedSessions] = useState<RecentSession[]>(() =>
    readPinnedSessions(window.localStorage, project.id)
  )
  const [archivedSessionPaths, setArchivedSessionPaths] = useState<string[]>(() =>
    readArchivedSessionPaths(window.localStorage, project.id)
  )
  const [completedSessionIds, setCompletedSessionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  )
  const [failedSessionIds, setFailedSessionIds] = useState<ReadonlySet<string>>(() => new Set())
  const [isRefreshingSessions, setIsRefreshingSessions] = useState(true)
  const [sessionLoadError, setSessionLoadError] = useState<unknown | null>(null)
  const workspacePathKey = `pi-livecraft.project-workspace.${project.id}`
  const recentWorkspacePathsKey = `pi-livecraft.project-recent-workspaces.${project.id}`
  const [workspacePath, setWorkspacePath] = useState(() =>
    initialWorkspacePath ?? window.localStorage.getItem(workspacePathKey) ?? project.root
  )
  /** Consumed once by the first auto-select refresh; restored from the URL on reload. */
  const initialSessionPathRef = useRef<string | null>(initialSessionPath ?? null)
  const [recentWorkspacePathsState, setRecentWorkspacePathsState] = useState(() =>
    recentWorkspaces(
      window.localStorage.getItem(workspacePathKey) ?? project.root,
      readRecentWorkspaces(recentWorkspacePathsKey),
    )
  )
  const [projectDiscoveryComplete, setProjectDiscoveryComplete] = useState(false)
  const [projectDiscoveryError, setProjectDiscoveryError] = useState<unknown | null>(null)
  const [discoveryVersion, setDiscoveryVersion] = useState(0)
  const [projectWorkspaces, setProjectWorkspaces] = useState<Record<string, GitProject>>({})
  /** Newest durable-session activity per workspace path; absent paths count as never active. */
  const [workspaceActivity, setWorkspaceActivity] = useState<Record<string, number>>({})
  /** Joined so the activity batch runs once per discovered workspace list, not per render. */
  const discoveredWorkspaceKey = (projectWorkspaces[project.root]?.workspaces ?? [])
    .map(({ path }) => path)
    .join('\u0000')

  // Freshness comes from the server because a client would otherwise pay one session scan
  // per worktree. Unknown freshness keeps the workspace list in Git discovery order.
  useEffect(() => {
    const paths = discoveredWorkspaceKey ? discoveredWorkspaceKey.split('\u0000') : []
    if (paths.length === 0) return
    let active = true
    void listWorkspaceActivity(paths, 'workspaces:activity')
      .then((activity) => {
        if (!active) return
        setWorkspaceActivity(Object.fromEntries(
          activity.map(({ path, lastActivityAt }) => [path, lastActivityAt]),
        ))
      })
      // A failed read keeps the last known freshness rather than reordering the cards.
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [discoveredWorkspaceKey])
  /** Valid workspace paths from live project discovery — the single source of truth. */
  const workspacePaths = useMemo(
    () =>
      Object.values(projectWorkspaces).flatMap((entry) =>
        entry.workspaces.map((workspace) => workspace.path)
      ),
    [projectWorkspaces],
  )
  /** Recent workspace paths (for the previous-workspace shortcut), filtered to those still present. */
  const recentWorkspacePaths = useMemo(() => {
    const valid = new Set(workspacePaths)
    return recentWorkspacePathsState.filter((path) => valid.has(path))
  }, [recentWorkspacePathsState, workspacePaths])
  const [selectedId, setSelectedId] = useState('')
  const [workspaceSessionSelections, setWorkspaceSessionSelections] = useState<
    WorkspaceSessionSelections
  >(() =>
    readWorkspaceSessionSelections(
      window.localStorage.getItem(WORKSPACE_SESSION_SELECTION_STORAGE_KEY),
    )
  )
  const [creatingSession, setCreatingSession] = useState(false)
  const sessionsRef = useRef(sessions)
  const recentSessionsRef = useRef(recentSessions)
  const sentSessionsRef = useRef(sentSessions)
  const completedSessionIdsRef = useRef(completedSessionIds)
  const pinnedSessionsRef = useRef(pinnedSessions)
  const selectedIdRef = useRef(selectedId)
  const creatingSessionRef = useRef(false)
  const transientNewSessionIdsRef = useRef(new Set<string>())
  const draftMessagesRef = useRef(new Map<string, string>())
  const refreshVersionRef = useRef(0)
  const autoSelectOnRefreshRef = useRef(true)
  /** Names received from manager events, keyed by session path and id. They are applied over
   *  every refresh result so a scan started before the event cannot regress the title. */
  const eventNamesRef = useRef(new Map<string, string>())
  sessionsRef.current = sessions
  recentSessionsRef.current = recentSessions
  sentSessionsRef.current = sentSessions
  completedSessionIdsRef.current = completedSessionIds
  pinnedSessionsRef.current = pinnedSessions
  selectedIdRef.current = selectedId
  const workspaceSessionSelectionsRef = useRef(workspaceSessionSelections)
  workspaceSessionSelectionsRef.current = workspaceSessionSelections

  useEffect(() => () => {
    for (
      const id of discardableNewSessions(
        transientNewSessionIdsRef.current,
        draftMessagesRef.current,
      )
    ) {
      void requestCloseSession(id).catch(() => undefined)
    }
  }, [])

  useEffect(() => {
    let active = true
    setProjectDiscoveryComplete(false)
    setProjectDiscoveryError(null)
    void getProjectDetails(project.root, 'projects:workspaces', project.kind)
      .then((details) => {
        if (active) setProjectWorkspaces({ [project.root]: details })
      })
      .catch((cause) => {
        if (active) setProjectDiscoveryError(cause)
      })
      .finally(() => active && setProjectDiscoveryComplete(true))
    return () => {
      active = false
    }
  }, [project.root, project.kind, discoveryVersion])

  useEffect(() => {
    const sessionKey = sessionsRef
      .current
      .find((session) => session.id === selectedId)
      ?.sessionPath ?? selectedId
    setCompletedSessionIds((current) => {
      if (!current.has(sessionKey)) return current
      const next = new Set(current)
      next.delete(sessionKey)
      return next
    })
    setFailedSessionIds((current) => {
      if (!current.has(sessionKey)) return current
      const next = new Set(current)
      next.delete(sessionKey)
      return next
    })
  }, [selectedId])

  useEffect(() => {
    window.localStorage.setItem(
      WORKSPACE_SESSION_SELECTION_STORAGE_KEY,
      writeWorkspaceSessionSelections(workspaceSessionSelections),
    )
  }, [workspaceSessionSelections])

  useEffect(() => {
    writePinnedSessions(window.localStorage, project.id, pinnedSessions)
  }, [pinnedSessions, project.id])

  useEffect(() => {
    writeArchivedSessionPaths(window.localStorage, project.id, archivedSessionPaths)
  }, [archivedSessionPaths, project.id])

  /** Refreshes pinned-session metadata by path without scanning the whole session store. */
  const refreshPinnedSessions = useCallback(async (cause: RequestCause): Promise<void> => {
    const paths = pinnedSessionsRef.current.map(({ sessionPath }) => sessionPath)
    if (paths.length === 0) return
    try {
      const resolved = await resolveSessions(paths, cause)
      setPinnedSessions((current) =>
        current.map((pinned) =>
          resolved.find(({ sessionPath }) => sessionPath === pinned.sessionPath) ?? pinned
        )
      )
    } catch {
      // Pins keep their last known metadata until a later refresh succeeds.
    }
  }, [])

  useEffect(() => {
    void refreshPinnedSessions('pins:mount')
  }, [refreshPinnedSessions])

  const rememberSessionPath = useCallback((cwd: string, sessionPath?: string): void => {
    if (!sessionPath) return
    setWorkspaceSessionSelections((current) => rememberWorkspaceSession(current, cwd, sessionPath))
  }, [])

  const rememberSessionId = useCallback((cwd: string, sessionId: string): void => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (session) rememberSessionPath(cwd, session.sessionPath)
  }, [rememberSessionPath])

  const forgetSessionSelection = useCallback((cwd: string): void => {
    setWorkspaceSessionSelections((current) => forgetWorkspaceSession(current, cwd))
  }, [])

  /** Reloads sessions while discarding responses superseded by a newer workspace refresh. */
  const refreshSessions = useCallback(async (cause: RequestCause, cwd = workspacePath) => {
    const version = ++refreshVersionRef.current
    const shouldAutoSelect = autoSelectOnRefreshRef.current
    setIsRefreshingSessions(true)
    try {
      const [listedSessions, nextRecentSessions] = await Promise.all([
        listSessions(cause),
        listRecentSessions(cwd, cause),
      ])
      if (version !== refreshVersionRef.current) return
      let nextSessions = listedSessions
      // Re-entering the project must restore draft-bearing live sessions that have no history file.
      const persistedPaths = new Set(nextRecentSessions.map(({ sessionPath }) => sessionPath))
      const draftSessions: RecentSession[] = []
      for (const session of nextSessions) {
        if (
          session.cwd !== cwd || session.status === 'exited' || session
              .name !== placeholderSessionTitle
          || !session.sessionPath || persistedPaths.has(session.sessionPath)
        ) continue
        const draft = draftMessagesRef.current.get(session.id)
          ?? readComposerDraft(composerDraftKey(session.id))
        if (!draft.trim()) continue
        draftMessagesRef.current.set(session.id, draft)
        transientNewSessionIdsRef.current.add(session.id)
        draftSessions.push({ ...session, sessionPath: session.sessionPath, updatedAt: Date.now() })
      }
      let autoSelectId: string | undefined
      if (shouldAutoSelect) {
        const openTarget = async (target: {
          sessionPath?: string
          activeSessionId?: string
        }): Promise<string | undefined> => {
          if (target.activeSessionId) return target.activeSessionId
          if (!target.sessionPath) return undefined
          const opened = await requestOpenSession(cwd, target.sessionPath)
          if (version !== refreshVersionRef.current) return undefined
          nextSessions = [
            ...nextSessions.filter((session) =>
              session.id !== opened.id && session.sessionPath !== opened.sessionPath
            ),
            opened,
          ]
          return opened.id
        }
        const forcedPath = initialSessionPathRef.current
        initialSessionPathRef.current = null
        const rememberedPath = workspaceSessionSelectionsRef.current[cwd]?.sessionPath
        autoSelectId = await restoreWorkspaceSession({
          cwd,
          preferredPaths: [forcedPath ?? undefined, rememberedPath],
          visibleSessions: sidebarSessions(nextRecentSessions, cwd, [
            ...sentSessionsRef.current,
            ...draftSessions.filter((draft) =>
              !sentSessionsRef.current.some((sent) => sent.id === draft.id)
            ),
          ]),
          activeSessions: nextSessions,
          openTarget,
          onStalePath: (path) => {
            if (path === rememberedPath) forgetSessionSelection(cwd)
            setSentSessions((current) => current.filter((session) => session.sessionPath !== path))
          },
        })
      }
      if (version !== refreshVersionRef.current) return
      const named = reconcileSessionNames(nextSessions, nextRecentSessions, eventNamesRef.current)
      setSessionLoadError(null)
      setSessions(named.sessions)
      const liveSessionKeys = new Set(
        nextSessions.flatMap((session) =>
          [session.id, session.sessionPath].filter((key): key is string => Boolean(key))
        ),
      )
      const recentSessionKeys = new Set(nextRecentSessions.map((session) => session.sessionPath))
      const stillListed = (key: string): boolean =>
        liveSessionKeys.has(key) || recentSessionKeys.has(key)
      setCompletedSessionIds((current) => {
        if (current.size === 0) return current
        const next = keepRecentCompletedSessionIds([...current].filter(stillListed))
        return next.size === current.size ? current : next
      })
      setFailedSessionIds((current) => {
        if (current.size === 0) return current
        const next = new Set([...current].filter(stillListed))
        return next.size === current.size ? current : next
      })
      setRecentSessions(named.recentSessions)
      setSentSessions((current) =>
        [
          ...draftSessions.filter((draft) => !current.some((sent) => sent.id === draft.id)),
          ...current,
        ]
          .filter((sent) =>
            !nextRecentSessions.some((recent) =>
              recent.id === sent.id || recent.sessionPath === sent.sessionPath
            )
          )
      )
      if (shouldAutoSelect) {
        autoSelectOnRefreshRef.current = false
        setSelectedId(autoSelectId ?? '')
        const selected = autoSelectId
          ? nextSessions.find((session) => session.id === autoSelectId)
          : undefined
        rememberSessionPath(cwd, selected?.sessionPath)
      } else {
        setSelectedId((current) =>
          nextSessions.some((session) => session.id === current) ? current : ''
        )
      }
      onSessionsRefreshed(nextSessions)
    } catch (cause) {
      if (version === refreshVersionRef.current) {
        setSessionLoadError(cause)
        onError(cause)
      }
    } finally {
      if (version === refreshVersionRef.current) setIsRefreshingSessions(false)
    }
  }, [forgetSessionSelection, onError, onSessionsRefreshed, rememberSessionPath, workspacePath])

  /** Re-runs project discovery after a failed load without leaving the project view. */
  const retryProjectDiscovery = useCallback((): void => {
    setDiscoveryVersion((current) => current + 1)
  }, [])

  useEffect(() => {
    if (!projectDiscoveryComplete || projectDiscoveryError) return
    void refreshSessions('sessions:discovery')
  }, [projectDiscoveryComplete, projectDiscoveryError, refreshSessions])

  /** Stops only abandoned, message-free sessions with no input draft. */
  const discardTransientNewSession = useCallback((nextSessionId?: string): void => {
    const ids = new Set(discardableNewSessions(
      transientNewSessionIdsRef.current,
      draftMessagesRef.current,
      nextSessionId,
    ))
    if (ids.size === 0) return
    const paths = new Set(
      sessionsRef.current.filter(({ id }) => ids.has(id)).map(({ sessionPath }) => sessionPath),
    )
    for (const id of ids) {
      const session = sessionsRef.current.find((candidate) => candidate.id === id)
      if (
        session
        && workspaceSessionSelectionsRef.current[session.cwd]?.sessionPath === session.sessionPath
      )
        forgetSessionSelection(session.cwd)
      transientNewSessionIdsRef.current.delete(id)
      draftMessagesRef.current.delete(id)
      void requestCloseSession(id).catch(onError)
    }
    setSessions((current) => current.filter(({ id }) => !ids.has(id)))
    setSentSessions((current) =>
      current.filter((session) => !ids.has(session.id) && !paths.has(session.sessionPath))
    )
  }, [forgetSessionSelection, onError])

  /** Runs synchronously on edits so navigation never races the storage debounce. */
  const updateSessionDraft = useCallback((sessionId: string, message: string): void => {
    draftMessagesRef.current.set(sessionId, message)
  }, [])

  const selectSession = useCallback((sessionId: string): void => {
    discardTransientNewSession(sessionId)
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    rememberSessionPath(session?.cwd ?? workspacePath, session?.sessionPath)
    setSelectedId(sessionId)
  }, [discardTransientNewSession, rememberSessionPath, workspacePath])

  /** Selects a workspace, optionally preserving an explicit session over automatic selection. */
  const selectWorkspace = useCallback((path: string, targetSessionId?: string): void => {
    window.localStorage.setItem(workspacePathKey, path)
    const nextRecentWorkspacePaths = recentWorkspaces(path, recentWorkspacePathsState)
    window.localStorage.setItem(
      recentWorkspacePathsKey,
      JSON.stringify(nextRecentWorkspacePaths),
    )
    setRecentWorkspacePathsState(nextRecentWorkspacePaths)
    discardTransientNewSession(targetSessionId)
    if (targetSessionId) rememberSessionId(path, targetSessionId)
    setWorkspacePath(path)
    setSelectedId(targetSessionId ?? '')
    autoSelectOnRefreshRef.current = targetSessionId === undefined
    void refreshSessions('sessions:workspace-switch', path)
  }, [
    discardTransientNewSession,
    rememberSessionId,
    recentWorkspacePathsState,
    recentWorkspacePathsKey,
    refreshSessions,
    workspacePathKey,
  ])

  // A removed worktree can remain in localStorage after Git prunes it; fall back to a live one.
  useEffect(() => {
    if (workspacePaths.length > 0 && !workspacePaths.includes(workspacePath))
      selectWorkspace(workspacePaths[0])
  }, [workspacePaths, selectWorkspace, workspacePath])

  /**
   * Creates a branch and worktree, then re-discovers the project and switches to the new
   * worktree. Re-discovery runs before the switch so the valid-workspace guard above does not
   * bounce the selection back to the main checkout before the worktree is known.
   */
  const createWorktree = useCallback(async (branch: string): Promise<void> => {
    const mainPath = projectWorkspaces[project.root]?.workspaces.find(({ main }) => main)?.path
      ?? project.root
    const created = await createStoredWorktree(mainPath, branch)
    const details = await getGitProject(project.root, 'projects:workspaces')
    setProjectWorkspaces({ [project.root]: details })
    const match = details.workspaces.find((workspace) =>
      workspace.path === created.path || workspace.branch === created.branch
    )
    selectWorkspace(match?.path ?? created.path)
  }, [project.root, projectWorkspaces, selectWorkspace])

  const rememberStartedSession = useCallback((session: SessionSummary): void => {
    const sessionPath = session.sessionPath
    if (!sessionPath) return
    setSentSessions((current) => [
      {
        id: session.id,
        cwd: session.cwd,
        name: session.name || placeholderSessionTitle,
        sessionPath,
        updatedAt: Date.now(),
      },
      ...current.filter((recent) => recent.id !== session.id && recent.sessionPath !== sessionPath),
    ])
  }, [])

  /** Launches and selects a session, then sends or prepares its optional first prompt.
   *  Returns the created session summary, or null when an error prevented the operation. */
  const startAndSelectSession = useCallback(
    async (
      start: () => Promise<SessionSummary>,
      options: StartSessionOptions = {},
    ): Promise<SessionSummary | null> => {
      discardTransientNewSession()
      creatingSessionRef.current = true
      setCreatingSession(true)
      setSelectedId('')
      try {
        const session = await start()
        rememberStartedSession(session)
        rememberSessionPath(options.refreshCwd ?? session.cwd, session.sessionPath)
        await refreshSessions('sessions:session-started', options.refreshCwd)
        setSelectedId(session.id)
        if (options.draftMessage) onDraftMessage(session.id, options.draftMessage)
        if (options.initialMessage) {
          await sendPiCommand(session.id, {
            type: 'prompt',
            message: options.initialMessage,
            images: options.initialImages ?? [],
          })
          await refreshSessions('sessions:initial-message', options.refreshCwd)
          onInitialMessageSent()
        }
        return session
      } catch (cause) {
        onError(cause)
        return null
      } finally {
        creatingSessionRef.current = false
        setCreatingSession(false)
      }
    },
    [
      discardTransientNewSession,
      onDraftMessage,
      onError,
      onInitialMessageSent,
      refreshSessions,
      rememberSessionPath,
      rememberStartedSession,
    ],
  )

  /** Reuses the workspace's empty live session, or starts one when none exists. */
  const startNewSession = useCallback(
    async (start: () => Promise<SessionSummary>): Promise<SessionSummary | null> => {
      const marked = sessionsRef.current.find((session) =>
        transientNewSessionIdsRef.current.has(session.id) && session.cwd === workspacePath
        && session.status !== 'exited'
      )
      const existing = marked ?? reusableNewSession(
        sessionsRef.current,
        recentSessionsRef.current,
        workspacePath,
      )
      if (existing) {
        discardTransientNewSession(existing.id)
        transientNewSessionIdsRef.current.add(existing.id)
        rememberStartedSession(existing)
        rememberSessionPath(existing.cwd, existing.sessionPath)
        setSelectedId(existing.id)
        return existing
      }
      const created = await startAndSelectSession(start)
      if (created) transientNewSessionIdsRef.current.add(created.id)
      return created
    },
    [
      discardTransientNewSession,
      rememberSessionPath,
      rememberStartedSession,
      startAndSelectSession,
      workspacePath,
    ],
  )

  /** Keeps a new session once its first user message succeeds. */
  const retainNewSession = useCallback((sessionId: string): void => {
    transientNewSessionIdsRef.current.delete(sessionId)
    draftMessagesRef.current.delete(sessionId)
  }, [])

  const toggleProjectPin = useCallback((target: SessionActionTarget): void => {
    const sessionPath = target.sessionPath
    if (!sessionPath) return
    setPinnedSessions((current) => {
      const existing = current.find((session) => session.sessionPath === sessionPath)
      if (existing) return togglePinnedSession(current, existing)
      const session = [...sentSessionsRef.current, ...recentSessionsRef.current]
        .find((candidate) => candidate.sessionPath === sessionPath)
      return session ? togglePinnedSession(current, session) : current
    })
  }, [])

  /** Archives a session locally and removes an archive from project pins. */
  const toggleSessionArchive = useCallback((target: SessionActionTarget): void => {
    const sessionPath = target.sessionPath
    if (!sessionPath) return
    const archiving = !archivedSessionPaths.includes(sessionPath)
    setArchivedSessionPaths((current) => toggleArchivedSessionPath(current, sessionPath))
    if (archiving)
      setPinnedSessions((current) =>
        current.filter((session) => session.sessionPath !== sessionPath)
      )
  }, [archivedSessionPaths])

  /**
   * Opens a persisted session from any workspace while preserving the explicit
   * target over auto-selection. Only the location is needed, so a pinned row and
   * a subagent tool call card can both open one.
   */
  const openPinnedSession = useCallback(async (
    recent: Pick<RecentSession, 'cwd' | 'sessionPath'>,
  ): Promise<void> => {
    const active = sessionsRef.current.find((session) =>
      session.sessionPath === recent.sessionPath && session.status !== 'exited'
    )
    if (active) {
      if (active.cwd === workspacePath) selectSession(active.id)
      else selectWorkspace(active.cwd, active.id)
      return
    }
    if (recent.cwd !== workspacePath) selectWorkspace(recent.cwd, '')
    await startAndSelectSession(
      () => requestOpenSession(recent.cwd, recent.sessionPath),
      { refreshCwd: recent.cwd },
    )
  }, [selectSession, selectWorkspace, startAndSelectSession, workspacePath])

  const updateSession = useCallback(
    (
      sessionId: string,
      update: Partial<
        Pick<SessionSummary, 'activeAgent' | 'extensionStatuses' | 'name' | 'status'>
      >,
    ): void => {
      setSessions((current) =>
        current.map((session) => session.id === sessionId ? { ...session, ...update } : session)
      )
    },
    [],
  )

  /** Applies a manager-provided name consistently across live and recent session lists. */
  const renameSession = useCallback((sessionId: string, name: string): void => {
    const sessionPath = sessionsRef.current.find((session) => session.id === sessionId)?.sessionPath
    eventNamesRef.current.set(sessionId, name)
    if (sessionPath) eventNamesRef.current.set(sessionPath, name)
    setSessions((current) =>
      current.map((session) => session.id === sessionId ? { ...session, name } : session)
    )
    if (!sessionPath) return
    setRecentSessions((current) =>
      current.map((session) => session.sessionPath === sessionPath ? { ...session, name } : session)
    )
    setSentSessions((current) =>
      current.map((session) =>
        session.id === sessionId || session.sessionPath === sessionPath
          ? { ...session, name }
          : session
      )
    )
    setPinnedSessions((current) =>
      current.map((session) => session.sessionPath === sessionPath ? { ...session, name } : session)
    )
  }, [])

  /** Renames through the persisted-session RPC so the name survives new browser tabs. */
  const renameManagedSession = useCallback(
    async (target: SessionActionTarget, name: string): Promise<void> => {
      const normalized = name.trim()
      if (!normalized) throw new Error('Session name is required')
      if (!target.sessionPath) throw new Error('Session path is unavailable')
      await renameStoredSession(target.cwd, target.sessionPath, normalized)
      await refreshSessions('sessions:rename')
    },
    [refreshSessions],
  )

  /** Relocates a session to another worktree, reopening it there when it was the open one. */
  const moveManagedSession = useCallback(
    async (target: SessionActionTarget, targetCwd: string): Promise<void> => {
      if (!target.sessionPath) throw new Error('Session path is unavailable')
      const active = sessionsRef.current.find((session) =>
        session.sessionPath === target.sessionPath && session.status !== 'exited'
      )
      const wasSelected = active !== undefined && selectedIdRef.current === active.id
      const moved = await moveStoredSession(target.sessionPath, targetCwd)
      if (workspaceSessionSelectionsRef.current[target.cwd]?.sessionPath === target.sessionPath)
        forgetSessionSelection(target.cwd)
      setSentSessions((current) =>
        current.filter((session) => session.sessionPath !== target.sessionPath)
      )
      await refreshSessions('sessions:move', target.cwd)
      await refreshSessions('sessions:move', moved.cwd)
      if (wasSelected) await openPinnedSession({ cwd: moved.cwd, sessionPath: moved.sessionPath })
    },
    [forgetSessionSelection, openPinnedSession, refreshSessions],
  )

  /** Stops a managed process, keeps its persisted history, and selects a nearby active session. */
  const closeManagedSession = useCallback(async (sessionId: string): Promise<void> => {
    const nextId = selectedIdRef.current === sessionId
      ? nextActiveSessionId(
        sessionId,
        sessionsRef.current,
        recentSessionsRef.current,
        workspacePath,
        sentSessionsRef.current,
      )
      : null
    await requestCloseSession(sessionId)
    transientNewSessionIdsRef.current.delete(sessionId)
    draftMessagesRef.current.delete(sessionId)
    setSentSessions((current) => current.filter((session) => session.id !== sessionId))
    if (selectedIdRef.current === sessionId) {
      if (nextId) rememberSessionId(workspacePath, nextId)
      else forgetSessionSelection(workspacePath)
      setSelectedId(nextId ?? '')
    }
    await refreshSessions('sessions:close')
  }, [forgetSessionSelection, rememberSessionId, refreshSessions, workspacePath])

  /** Replaces a live process with a fresh one so Pi loads the code changed on disk. */
  const reloadManagedSession = useCallback(async (sessionId: string): Promise<void> => {
    await requestReloadSession(sessionId)
    await refreshSessions('sessions:reload')
  }, [refreshSessions])

  /** Adds or replaces a pending UI request for a session. */
  const addPendingRequest = useCallback((sessionId: string, request: JsonObject): void => {
    setSessions((current) =>
      current.map((session) =>
        session.id === sessionId
          ? {
            ...session,
            pendingUi: [
              ...session
                .pendingUi
                .filter((pending) => pending.id !== request.id),
              request,
            ],
          }
          : session
      )
    )
  }, [])

  /** Removes an answered UI request before the next manager reconciliation. */
  const removePendingRequest = useCallback((sessionId: string, requestId: string): void => {
    setSessions((current) =>
      current.map((session) =>
        session.id === sessionId
          ? {
            ...session,
            pendingUi: session.pendingUi.filter((request) => request.id !== requestId),
          }
          : session
      )
    )
  }, [])

  const markSessionCompleted = useCallback((sessionId: string): void => {
    if (sessionId === selectedIdRef.current) return
    const sessionKey = sessionsRef.current.find((session) => session.id === sessionId)?.sessionPath
      ?? sessionId
    setCompletedSessionIds((current) => {
      const next = new Set(current)
      next.delete(sessionKey)
      next.add(sessionKey)
      return keepRecentCompletedSessionIds(next)
    })
  }, [])

  /** Flags a background session whose provider turn failed; the selected one shows its error card. */
  const markSessionFailed = useCallback((sessionId: string): void => {
    if (sessionId === selectedIdRef.current) return
    const sessionKey = sessionsRef.current.find((session) => session.id === sessionId)?.sessionPath
      ?? sessionId
    setFailedSessionIds((current) => {
      if (current.has(sessionKey)) return current
      const next = new Set(current)
      next.add(sessionKey)
      return next
    })
  }, [])

  /** Clears a session's failure flag once it starts a new turn or recovers. */
  const clearSessionFailure = useCallback((sessionId: string): void => {
    const sessionKey = sessionsRef.current.find((session) => session.id === sessionId)?.sessionPath
      ?? sessionId
    setFailedSessionIds((current) => {
      if (!current.has(sessionKey)) return current
      const next = new Set(current)
      next.delete(sessionKey)
      return next
    })
  }, [])

  const selectCreatedSession = useCallback((sessionId: string): void => {
    if (!creatingSessionRef.current) return
    rememberSessionId(workspacePath, sessionId)
    setSelectedId(sessionId)
    creatingSessionRef.current = false
  }, [rememberSessionId, workspacePath])

  return {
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
    moveManagedSession,
    openPinnedSession,
    pinnedSessions,
    projectWorkspaces,
    recentSessions,
    recentWorkspacePaths,
    refreshPinnedSessions,
    refreshSessions,
    removePendingRequest,
    retainNewSession,
    renameManagedSession,
    renameSession,
    retryProjectDiscovery,
    projectDiscoveryError,
    selectCreatedSession,
    selectedId,
    sentSessions,
    sessionLoadError,
    sessions,
    setSelectedId: selectSession,
    selectWorkspace,
    startAndSelectSession,
    startNewSession,
    toggleProjectPin,
    toggleSessionArchive,
    updateSession,
    updateSessionDraft,
    workspaceActivity,
    workspacePath,
  }
}

/** Reads the persisted list of recent workspace paths from localStorage. */
function readRecentWorkspaces(storageKey: string): string[] {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem(storageKey) ?? '[]',
    )
    return Array.isArray(value)
      ? value.filter((path): path is string => typeof path === 'string')
      : []
  } catch {
    return []
  }
}

function keepRecentCompletedSessionIds(ids: Iterable<string>): ReadonlySet<string> {
  return new Set([...ids].slice(-MAX_COMPLETED_SESSIONS))
}
