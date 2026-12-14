import type { BasaltDetailsReport } from '../shared/basalt-details.ts'
import type {
  ObservedExtensionDetails,
  PiExtensionCatalogGroup,
} from '../shared/pi-extension-catalog.ts'
import type {
  ExtensionSettingsSnapshot,
  ExtensionSettingValue,
} from '../shared/extension-settings.ts'
import type { PiSettingsScope, PiSettingsSnapshot, PiSettingValue } from '../shared/pi-settings.ts'
import type { CompactionInputCapture } from '../shared/compaction-run.ts'
import type { PiCompactionPromptsReport } from '../shared/pi-compaction-prompts.ts'
import type { ProvidersSnapshot } from '../shared/providers.ts'
import type {
  BrowserDialogAnswer,
  BrowserInputEvent,
  BrowserInstanceTarget,
  BrowserPageUi,
  ClientLogRequestBody,
  ClientLogSource,
  ManagerEventFocusMessage,
  BrowserSessionStatus,
  BrowserSessionInfo,
  BrowserWorkspaceSessions,
  BrowserTabInfo,
  BrowserViewport,
  BrowserCreatedPage,
  DirectoryListing,
  CreateProjectInput,
  GitCommitFiles,
  GitFileDiff,
  GitOutgoingChanges,
  GitProject,
  GitPushResult,
  GitResetResult,
  GitRevertResult,
  GitSnapshot,
  GitWorktreeCreation,
  GitWorktreeDeletion,
  JsonObject,
  ManagerEvent,
  PlanBundle,
  ProjectDetails,
  ProjectDirectoryListing,
  ProjectKind,
  PromptTemplate,
  PiProcessSnapshot,
  AgentProcessKillResult,
  AgentProcessScan,
  QuotaSnapshot,
  RecentSession,
  DiagnosticsSnapshot,
  RenderedDiagram,
  SessionEnvironmentSnapshot,
  SessionSnapshot,
  SessionSnapshotDelta,
  SessionSummary,
  TerminalInstanceInfo,
  TerminalInstanceTarget,
  TerminalSessionStatus,
  WorkspaceActivity,
  WorkspaceFile,
  WorkspaceFileListing,
} from '../shared/types.ts'
import { isObject } from '../shared/is-object.ts'
import { requestCauseHeader, requestIdHeader } from '../shared/types.ts'
import { isClientFault, type ClientLogFields } from '../shared/client-log.ts'
import { workload } from './features/diagnostics/workload.ts'
import { ClientLogLimit } from './features/diagnostics/client-log-limit.ts'

/**
 * Names the trigger of a backend request whose work is expensive (Git processes, session
 * scans), as `<area>:<trigger>` — for example `git:tool-end`. The backend attributes every
 * operation the request performs to it in diagnostics; see the diagnostics README.
 */
export type RequestCause = `${string}:${string}`

function causeHeaders(cause: RequestCause): Record<string, string> {
  return { [requestCauseHeader]: cause }
}

const viewId = crypto.randomUUID().slice(0, 8)
const clientLogLimit = new ClientLogLimit()
const errorLogLimit = new ClientLogLimit()
let lastManagerMessageAt: number | undefined
let managerStream: EventSocket | undefined

/** This tab's long-lived streams; closed ones are pruned when the load is reported. */
const trackedStreams = new Map<{ readyState: number }, 'events' | 'frames' | 'terminal'>()
/** Start times of requests still awaiting a response, keyed by an opaque token. */
const pendingRequests = new Map<object, number>()
/** A GET still pending after this long is reported once as `fetch-stall`. */
const fetchStallMs = 15_000

function trackStream<T extends { readyState: number }>(
  kind: 'events' | 'frames' | 'terminal',
  source: T,
): T {
  trackedStreams.set(source, kind)
  return source
}

/**
 * Summarizes this tab's open streams (events/frames/terminal) and pending requests for drop
 * and stall reports. All three are WebSockets, so none holds an HTTP/1.1 connection; the
 * counts show what a restart or a stall affects.
 */
export function connectionLoad(): string {
  const counts = { events: 0, frames: 0, terminal: 0 }
  for (const [source, kind] of trackedStreams) {
    // WebSocket CLOSING and CLOSED are 2 and 3.
    if (source.readyState >= 2) trackedStreams.delete(source)
    else counts[kind] += 1
  }
  const now = Date.now()
  let oldestPendingMs = 0
  for (const startedAt of pendingRequests.values()) {
    oldestPendingMs = Math.max(oldestPendingMs, now - startedAt)
  }
  return `streams=e${counts.events}/f${counts.frames}/t${counts.terminal}; pending=${pendingRequests.size}; oldestPendingMs=${oldestPendingMs}`
}

/** Content-free route for client reports: no query, session or instance identifiers. */
function requestRouteTemplate(path: string): string {
  return (path.split('?')[0] ?? '')
    .replace(/^\/api\//, '')
    .replace(/sessions\/[^/]+(?=\/)/, 'sessions/:id')
    .replace(/instances\/[^/]+/, 'instances/:id')
    .replace(/(tabs|compaction-inputs)\/[^/]+/, '$1/:id')
}

/** This tab's manager event socket state, not the backend-to-manager connection state. */
export function managerEventStreamState(): 'connecting' | 'open' | 'closed' | 'none' {
  if (!managerStream) return 'none'
  if (managerStream.readyState === 0) return 'connecting'
  if (managerStream.readyState === 1) return 'open'
  return 'closed'
}

/** Time since this page received a validated manager event; idle streams can be silent. */
export function managerStreamSilenceMs(): number | undefined {
  return lastManagerMessageAt === undefined
    ? undefined
    : Math.max(0, Date.now() - lastManagerMessageAt)
}

const managerEventNames: readonly ManagerEvent['event'][] = [
  'session_created',
  'session_exited',
  'session_reassigned',
  'manager_connected',
  'manager_disconnected',
  'manager_status',
  'provider_failure',
  'stream_resume',
  'pi',
]

/** Parses and validates an event received on the backend's event stream. */
export function parseManagerEvent(data: string): ManagerEvent | null {
  try {
    const value: unknown = JSON.parse(data)
    if (
      !isObject(value) || value.kind !== 'event' || typeof value.event !== 'string'
      || typeof value.sessionId !== 'string'
    ) return null
    if (!managerEventNames.includes(value.event as ManagerEvent['event'])) return null
    if (
      value.sequence !== undefined
      && (!Number.isSafeInteger(value.sequence) || (value.sequence as number) < 0)
    ) return null
    if (
      value.event === 'stream_resume' && (
        value.sequence === undefined || !Array.isArray(value.data) || !value.data.every(isObject)
      )
    ) return null
    return value as unknown as ManagerEvent
  } catch {
    return null
  }
}

let focusedSessionIds: readonly string[] | undefined
let resumeOnFocus = false
/** Retry interval for the manager event socket while an outage is still short. */
const managerStreamQuickRetryMs = 500
/** How long an outage may last before the manager event socket backs off. */
const managerStreamQuickRetryWindowMs = 10_000

/** The part of the manager event socket this module reads; tests pass a fake. */
interface EventSocket {
  readyState: number
  close: () => void
  send?: (data: string) => void
}

interface ManagerEventSocket extends EventSocket {
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  onclose: ((event: Event) => void) | null
}

function openManagerEventSocket(): ManagerEventSocket | undefined {
  const location = (globalThis as { location?: { protocol: string; host: string } }).location
  if (!location) return undefined
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
  return new WebSocket(
    `${scheme}://${location.host}/api/events`,
  ) as unknown as ManagerEventSocket
}

/**
 * Names the sessions whose streamed output this tab renders. The backend then withholds other
 * sessions' stream deltas from this tab's event stream; a tab showing an idle session would
 * otherwise spend its main thread parsing the work of every other session. Sent again whenever
 * the stream opens, because a restarted backend starts without it. Never queued or retried: an
 * unreachable backend simply keeps delivering everything until the next open.
 */
export function setManagerEventFocus(sessionIds: readonly string[], resume = false): void {
  if (
    focusedSessionIds !== undefined && focusedSessionIds.length === sessionIds.length
    && focusedSessionIds.every((id, index) => id === sessionIds[index])
  ) return
  focusedSessionIds = sessionIds
  resumeOnFocus = resume
  sendManagerEventFocus(managerStream)
}

function sendManagerEventFocus(socket: EventSocket | undefined): void {
  if (focusedSessionIds === undefined || socket?.readyState !== 1 || !socket.send) return
  socket.send(
    JSON.stringify(
      {
        type: 'focus',
        sessionIds: [...focusedSessionIds],
        resume: resumeOnFocus || undefined,
      } satisfies ManagerEventFocusMessage,
    ),
  )
  resumeOnFocus = false
}

/**
 * Subscribes to validated manager events over a WebSocket, which holds no HTTP/1.1 connection.
 * It is reopened with bounded backoff whenever it closes. Opening proves the backend transport
 * recovered; its first event still reports whether the manager itself is connected.
 */
export function subscribeManagerEvents(
  onEvent: (event: ManagerEvent) => void,
  onError: () => void,
  onOpen?: () => void,
  isHidden?: () => boolean,
): () => void {
  let socket: EventSocket | undefined
  let droppedAt: number | undefined
  let reopenTimer: ReturnType<typeof setTimeout> | undefined
  let retryDelayMs = 500
  let disposed = false
  lastManagerMessageAt = undefined

  const open = (): void => {
    if (disposed) return
    const stream = openManagerEventSocket()
    if (!stream) return
    socket = trackStream('events', stream)
    managerStream = stream
    stream.onopen = () => {
      retryDelayMs = 500
      sendManagerEventFocus(stream)
      onOpen?.()
      if (droppedAt === undefined) return
      const durationMs = Math.max(0, Date.now() - droppedAt)
      droppedAt = undefined
      void postClientLog(
        'sse-reopen',
        `manager event stream recovered after ${durationMs} ms; silenceMs=${
          managerStreamSilenceMs() ?? 'none'
        }; hidden=${
          isHidden?.() ?? 'unknown'
        }; state=${managerEventStreamState()}; ${connectionLoad()}`,
      )
    }
    stream.onmessage = ({ data }) => {
      if (typeof data === 'string') workload.managerChars += data.length
      const event = parseManagerEvent(String(data))
      if (event) {
        lastManagerMessageAt = Date.now()
        onEvent(event)
      }
    }
    stream.onclose = () => {
      if (disposed) return
      if (droppedAt === undefined) {
        droppedAt = Date.now()
        void postClientLog(
          'sse-drop',
          `manager event stream closed; silenceMs=${managerStreamSilenceMs() ?? 'none'}; hidden=${
            isHidden?.() ?? 'unknown'
          }; state=${managerEventStreamState()}; ${connectionLoad()}`,
        )
        onError()
      }
      // A WebSocket has no native retry. Through a backend restart, which takes a few seconds, it
      // retries every 500 ms as EventSource did; a longer outage backs off to 30 s.
      if (reopenTimer !== undefined) return
      const outageMs = Date.now() - (droppedAt ?? Date.now())
      let delayMs = managerStreamQuickRetryMs
      if (outageMs >= managerStreamQuickRetryWindowMs) {
        retryDelayMs = Math.min(retryDelayMs * 2, 30_000)
        delayMs = retryDelayMs
      }
      reopenTimer = setTimeout(() => {
        reopenTimer = undefined
        open()
      }, delayMs)
    }
  }
  open()
  return () => {
    disposed = true
    if (reopenTimer !== undefined) clearTimeout(reopenTimer)
    socket?.close()
    if (managerStream === socket) managerStream = undefined
  }
}

export function libraryCatalog(cause: RequestCause) {
  return request<import('../shared/session-library.ts').LibraryCatalog>('/api/session-library', {
    headers: causeHeaders(cause),
  })
}
export function libraryRead(key: string) {
  return request<import('../shared/types.ts').ConversationMessage[]>(
    '/api/session-library/sessions/' + encodeURIComponent(key),
    { headers: causeHeaders('library:read') },
  )
}
export function librarySearch(text: string, folder: string | null, page: number) {
  return request<import('../shared/session-library.ts').LibraryResults>(
    '/api/session-library/search',
    {
      method: 'POST',
      headers: causeHeaders('library:search'),
      body: JSON.stringify({ text, folder, page }),
    },
  )
}

export async function listSessions(cause: RequestCause): Promise<SessionSummary[]> {
  return request<SessionSummary[]>('/api/sessions', { headers: causeHeaders(cause) })
}

export async function restartManager(): Promise<void> {
  await request<void>('/api/manager/restart', {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export async function listRecentSessions(
  cwd: string,
  cause: RequestCause,
): Promise<RecentSession[]> {
  return request<RecentSession[]>(`/api/sessions/recent?cwd=${encodeURIComponent(cwd)}`, {
    headers: causeHeaders(cause),
  })
}

/** Newest durable-session activity per workspace, in one scan batch, for freshness ordering. */
export async function listWorkspaceActivity(
  workspaces: readonly string[],
  cause: RequestCause,
): Promise<WorkspaceActivity[]> {
  return request<WorkspaceActivity[]>('/api/sessions/activity', {
    method: 'POST',
    headers: causeHeaders(cause),
    body: JSON.stringify({ workspaces }),
  })
}

/** Refreshes known (pinned) sessions by their stored file paths without a directory scan. */
export async function resolveSessions(
  paths: readonly string[],
  cause: RequestCause,
): Promise<RecentSession[]> {
  return request<RecentSession[]>('/api/sessions/resolve', {
    method: 'POST',
    headers: causeHeaders(cause),
    body: JSON.stringify({ paths }),
  })
}

export async function listDirectories(path: string): Promise<DirectoryListing> {
  return request<DirectoryListing>(`/api/directories?path=${encodeURIComponent(path)}`)
}

export function listProjectDirectories(
  path: string,
  purpose: 'add' | 'parent',
): Promise<ProjectDirectoryListing> {
  return request<ProjectDirectoryListing>(
    `/api/directories?project=${purpose}&path=${encodeURIComponent(path)}`,
    { headers: causeHeaders(purpose === 'add' ? 'projects:browse' : 'projects:pick-parent') },
  )
}

export async function getProjectDetails(
  cwd: string,
  cause: RequestCause,
  kind: ProjectKind = 'git',
): Promise<ProjectDetails> {
  if (kind === 'git') return { ...await getGitProject(cwd, cause), kind }
  return request<ProjectDetails>(`/api/projects/folder?cwd=${encodeURIComponent(cwd)}`, {
    headers: causeHeaders(cause),
  })
}

export function createProject(input: CreateProjectInput): Promise<ProjectDetails> {
  return request<ProjectDetails>('/api/projects', {
    method: 'POST',
    headers: causeHeaders('projects:create'),
    body: JSON.stringify(input),
  })
}

export async function openExplorer(cwd: string): Promise<void> {
  await request<void>('/api/explorer', {
    method: 'POST',
    body: JSON.stringify({ cwd }),
  })
}

export async function getGitSnapshot(cwd: string, cause: RequestCause): Promise<GitSnapshot> {
  return request<GitSnapshot>(`/api/git?cwd=${encodeURIComponent(cwd)}`, {
    headers: causeHeaders(cause),
  })
}

/** Resolves a Git repository to its main checkout and every linked worktree. */
export async function getGitProject(cwd: string, cause: RequestCause): Promise<GitProject> {
  return request<GitProject>(`/api/git/project?cwd=${encodeURIComponent(cwd)}`, {
    headers: causeHeaders(cause),
  })
}

export async function getGitCommitFiles(cwd: string, hash: string): Promise<GitCommitFiles> {
  return request<GitCommitFiles>(
    `/api/git/commit-files?cwd=${encodeURIComponent(cwd)}&hash=${encodeURIComponent(hash)}`,
  )
}

export async function getGitOutgoingChanges(cwd: string): Promise<GitOutgoingChanges> {
  return request<GitOutgoingChanges>(`/api/git/outgoing?cwd=${encodeURIComponent(cwd)}`)
}

export async function getGitOutgoingFileDiff(cwd: string, path: string): Promise<GitFileDiff> {
  return request<GitFileDiff>(
    `/api/git/outgoing/diff?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(path)}`,
  )
}

export async function getGitFileDiff(
  cwd: string,
  path: string,
  commitHash?: string,
): Promise<GitFileDiff> {
  const commit = commitHash ? `&commit=${encodeURIComponent(commitHash)}` : ''
  return request<GitFileDiff>(
    `/api/git/diff?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(path)}${commit}`,
  )
}

export async function listWorkspaceFiles(
  cwd: string,
  path: string,
): Promise<WorkspaceFileListing> {
  return request<WorkspaceFileListing>(
    `/api/files/list?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(path)}`,
  )
}

/** Reads one plan folder's status summary, or `null` when the folder is not a plan folder. */
export async function getPlan(cwd: string, path: string): Promise<PlanBundle | null> {
  return request<PlanBundle | null>(
    `/api/plans?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(path)}`,
  )
}

export async function getWorkspaceFile(
  cwd: string,
  path: string,
  signal?: AbortSignal,
): Promise<WorkspaceFile> {
  return request<WorkspaceFile>(
    `/api/files?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(path)}`,
    { signal },
  )
}

/**
 * Builds the document URL for an opaque-origin local-site preview. Keeping the
 * path in URL segments lets HTML assets resolve relative to their real folder.
 * The route sends no CORS header and a CSP `sandbox` directive, so the document
 * is only ever rendered, never readable by another origin.
 */
export function getWorkspaceSitePreviewUrl(cwd: string, path: string): string {
  const pathSegments = path.split(/[\\/]/).map(encodeURIComponent).join('/')
  return `/api/files/site/${encodeURIComponent(cwd)}/${pathSegments}`
}

export async function openWorkspaceFile(cwd: string, path: string): Promise<void> {
  await request<void>('/api/files/open', {
    method: 'POST',
    body: JSON.stringify({ cwd, path }),
  })
}

/**
 * Fetches allow-listed preview media (images, PDFs) as a Blob, translating the
 * backend's JSON error contract into an `Error` like `request` does.
 */
export async function getWorkspaceFileRaw(
  cwd: string,
  path: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const response = await fetch(
    `/api/files/raw?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(path)}`,
    { signal },
  )
  if (!response.ok) {
    let message = `Request failed (${response.status})`
    try {
      const value: unknown = await response.json()
      if (isObject(value) && typeof value.error === 'string') message = value.error
    } catch {
      // An error body without JSON keeps the status-based message.
    }
    throw new Error(message)
  }
  return response.blob()
}

/**
 * Fetches the rendered SVG for a workspace `.reladraw` file. The spawn it can
 * trigger is attributed to `files:diagram-preview` in the operation ledger.
 */
/** Whether the workspace has an Atlas model and a built page (two `stat` calls on the server). */
export async function getAtlasStatus(
  cwd: string,
  cause: RequestCause,
  signal?: AbortSignal,
): Promise<import('../shared/atlas.ts').AtlasStatus> {
  return request(`/api/atlas/status?cwd=${encodeURIComponent(cwd)}`, {
    headers: causeHeaders(cause),
    signal,
  })
}

/** The text of one generated Atlas file (`atlas.html`, `diffs.json`, or `source.json`). */
export async function getAtlasFile(
  cwd: string,
  name: import('../shared/atlas.ts').AtlasFileName,
  signal?: AbortSignal,
): Promise<string> {
  const response = await fetch(
    `/api/atlas/file?cwd=${encodeURIComponent(cwd)}&name=${encodeURIComponent(name)}`,
    { headers: causeHeaders('atlas:file'), signal },
  )
  if (!response.ok) {
    let message = `Request failed (${response.status})`
    try {
      const value: unknown = await response.json()
      if (isObject(value) && typeof value.error === 'string') message = value.error
    } catch {
      // An error body without JSON keeps the status-based message.
    }
    throw new Error(message)
  }
  return response.text()
}

export async function getWorkspaceDiagram(
  cwd: string,
  path: string,
  signal?: AbortSignal,
): Promise<RenderedDiagram> {
  return request<RenderedDiagram>(
    `/api/files/diagram?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(path)}`,
    { headers: causeHeaders('files:diagram-preview'), signal },
  )
}

export async function getWorkspaceFilePath(
  cwd: string,
  path: string,
): Promise<{ absolutePath: string; path: string }> {
  return request<{ absolutePath: string; path: string }>(
    `/api/files/path?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(path)}`,
  )
}

export async function openVSCode(
  cwd: string,
  projectName: string,
  workspaceName: string,
  color: string,
  isMainWorktree: boolean,
): Promise<void> {
  await request<void>('/api/vscode', {
    method: 'POST',
    body: JSON.stringify({ cwd, projectName, workspaceName, color, isMainWorktree }),
  })
}

/** Reads the branded title bar color for a workspace, if its VS Code settings define one. */
export async function getVSCodeTitleBarColor(cwd: string): Promise<string | null> {
  const result = await request<{ color: string | null }>(
    `/api/vscode/titlebar-color?cwd=${encodeURIComponent(cwd)}`,
  )
  return result.color
}

export async function openTerminal(cwd: string, template: string): Promise<void> {
  await request<void>('/api/terminal', {
    method: 'POST',
    body: JSON.stringify({ cwd, template }),
  })
}

export async function commitChanges(cwd: string, message: string): Promise<void> {
  await request<void>('/api/git/commit', {
    method: 'POST',
    body: JSON.stringify({ cwd, message }),
  })
}

export async function pullCommits(cwd: string): Promise<void> {
  await request<void>('/api/git/pull', {
    method: 'POST',
    body: JSON.stringify({ cwd }),
  })
}

export async function pushCommits(cwd: string): Promise<GitPushResult> {
  return request<GitPushResult>('/api/git/push', {
    method: 'POST',
    body: JSON.stringify({ cwd }),
  })
}

export async function discardChanges(cwd: string, path?: string): Promise<void> {
  await request<void>('/api/git/discard', {
    method: 'POST',
    body: JSON.stringify({ cwd, path }),
  })
}

export async function resetGitCommit(cwd: string, hash: string): Promise<GitResetResult> {
  return request<GitResetResult>('/api/git/reset', {
    method: 'POST',
    body: JSON.stringify({ cwd, hash }),
  })
}

export async function revertGitCommit(cwd: string, hash: string): Promise<GitRevertResult> {
  return request<GitRevertResult>('/api/git/revert', {
    method: 'POST',
    body: JSON.stringify({ cwd, hash }),
  })
}

export async function deleteWorktree(
  cwd: string,
  worktreePath: string,
): Promise<GitWorktreeDeletion> {
  return request<GitWorktreeDeletion>('/api/git/worktree/delete', {
    method: 'POST',
    body: JSON.stringify({ cwd, worktreePath }),
  })
}

export async function createWorktree(
  cwd: string,
  branch: string,
): Promise<GitWorktreeCreation> {
  return request<GitWorktreeCreation>('/api/git/worktree/create', {
    method: 'POST',
    body: JSON.stringify({ cwd, branch }),
  })
}

/** Persists a draft using Pi's project or user prompt-template convention. */
export async function savePrompt(
  cwd: string,
  scope: 'global' | 'project',
  name: string,
  content: string,
): Promise<PromptTemplate> {
  return request<PromptTemplate>('/api/prompts', {
    method: 'POST',
    body: JSON.stringify({ cwd, scope, name, content }),
  })
}

export async function createSession(cwd: string): Promise<SessionSummary> {
  return request<SessionSummary>('/api/sessions', {
    method: 'POST',
    body: JSON.stringify({ cwd }),
  })
}

export async function openSession(cwd: string, sessionPath: string): Promise<SessionSummary> {
  return request<SessionSummary>('/api/sessions', {
    method: 'POST',
    body: JSON.stringify({ cwd, sessionPath }),
  })
}

export async function closeSession(sessionId: string): Promise<void> {
  await request<void>(`/api/sessions/${encodeURIComponent(sessionId)}/close`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

/** Restarts a live session's Pi process so code changed on disk is loaded again. */
export async function reloadSession(sessionId: string): Promise<SessionSummary> {
  return request<SessionSummary>(`/api/sessions/${encodeURIComponent(sessionId)}/reload`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export async function renameSession(
  cwd: string,
  sessionPath: string,
  name: string,
): Promise<void> {
  await request<void>('/api/sessions/rename', {
    method: 'POST',
    body: JSON.stringify({ cwd, name, sessionPath }),
  })
}

export async function moveSession(
  sessionPath: string,
  targetCwd: string,
): Promise<{ sessionPath: string; cwd: string }> {
  return request<{ sessionPath: string; cwd: string }>('/api/sessions/move', {
    method: 'POST',
    body: JSON.stringify({ sessionPath, targetCwd }),
  })
}

export type SessionSnapshotResponse = SessionSnapshot | SessionSnapshotDelta

/** URL of one content-addressed image externalized from a Pi session snapshot. */
export function sessionImageUrl(imageRef: string): string {
  return `/api/images/${imageRef}`
}

export async function getSnapshot(
  sessionId: string,
  cause: RequestCause,
  since?: string,
): Promise<SessionSnapshotResponse> {
  const query = since ? `?since=${encodeURIComponent(since)}` : ''
  return request<SessionSnapshotResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/snapshot${query}`,
    { headers: causeHeaders(cause) },
  )
}

/** Summarization input the compaction telemetry extension captured for one run, on request. */
export async function getCompactionInput(
  sessionId: string,
  runId: string,
): Promise<CompactionInputCapture> {
  return request<CompactionInputCapture>(
    `/api/sessions/${encodeURIComponent(sessionId)}/compaction-inputs/${encodeURIComponent(runId)}`,
  )
}

/** Pi's compaction instructions read from the installed Pi package; best effort, per prompt. */
export async function getPiCompactionPrompts(): Promise<PiCompactionPromptsReport> {
  return request<PiCompactionPromptsReport>('/api/pi/compaction-prompts')
}

export async function getQuotas(cause: RequestCause): Promise<QuotaSnapshot> {
  return request<QuotaSnapshot>('/api/quotas', { headers: causeHeaders(cause) })
}

export async function getDiagnostics(): Promise<DiagnosticsSnapshot> {
  return request<DiagnosticsSnapshot>('/api/diagnostics')
}

/** Every Pi process the manager owns, with memory and CPU read from the OS process table. */
export async function getPiProcessSnapshot(): Promise<PiProcessSnapshot> {
  return request<PiProcessSnapshot>('/api/pi-processes')
}

/**
 * Scans the OS process table once for processes launched by Pi sessions, with memory and current
 * CPU. Takes about a second because CPU is sampled twice; it is requested only on demand.
 */
export async function scanAgentProcesses(cause: RequestCause): Promise<AgentProcessScan> {
  return request<AgentProcessScan>('/api/agent-processes', { headers: causeHeaders(cause) })
}

/** Terminates one scanned process and its descendants, matched by pid and kernel start time. */
export async function killAgentProcessTree(
  pid: number,
  startTicks: number,
): Promise<AgentProcessKillResult> {
  return request<AgentProcessKillResult>('/api/agent-processes/kill', {
    method: 'POST',
    body: JSON.stringify({ pid, startTicks }),
  })
}

/**
 * Terminates every process the session holds — its scopes' members and its marked processes,
 * with their descendants — except its live Pi process. Linux only; the server refuses when
 * nothing of the session is left.
 */
export async function killSessionProcesses(sessionId: string): Promise<AgentProcessKillResult> {
  return request<AgentProcessKillResult>('/api/agent-processes/kill', {
    method: 'POST',
    body: JSON.stringify({ sessionId }),
  })
}

/** Reads Basalt server details through the session's Pi; `log` adds the newest log lines. */
export async function getBasaltDetails(
  sessionId: string,
  log: boolean,
  cause: RequestCause,
): Promise<BasaltDetailsReport> {
  return request<BasaltDetailsReport>('/api/basalt/details', {
    method: 'POST',
    headers: causeHeaders(cause),
    body: JSON.stringify({ sessionId, log }),
  })
}

export async function refreshQuotas(
  sessionId: string,
  automatic: boolean,
  cause: RequestCause,
): Promise<QuotaSnapshot> {
  return request<QuotaSnapshot>('/api/quotas/refresh', {
    method: 'POST',
    headers: causeHeaders(cause),
    body: JSON.stringify({ automatic, sessionId }),
  })
}

/** Stores the application-wide quota autostart preference and starts work if possible. */
export async function setQuotaAutostart(enabled: boolean): Promise<QuotaSnapshot> {
  return request<QuotaSnapshot>('/api/quotas/autostart', {
    method: 'POST',
    headers: causeHeaders(enabled ? 'quotas:enable-autostart' : 'quotas:disable-autostart'),
    body: JSON.stringify({ enabled }),
  })
}

export type QuotaResetTarget = 'openai' | 'glm-five-hour' | 'glm-week'

export async function resetQuota(
  sessionId: string,
  target: QuotaResetTarget = 'openai',
): Promise<{ ok: boolean; error?: string }> {
  return request<{ ok: boolean; error?: string }>('/api/quotas/reset', {
    method: 'POST',
    body: JSON.stringify({ sessionId, target }),
  })
}

/** State of the backend-spawned Bailian console sign-in for Qwen quotas. */
export type QwenLoginState =
  | { state: 'idle' }
  | { state: 'starting' }
  | { state: 'waiting'; loginUrl: string }
  | { state: 'done' }
  | { state: 'failed'; error: string }

/** Starts (or joins) a Bailian console sign-in; `reset` begins a fresh attempt. */
export async function startQwenLogin(reset = false): Promise<QwenLoginState> {
  return request<QwenLoginState>('/api/quotas/qwen/login', {
    method: 'POST',
    body: JSON.stringify({ reset }),
  })
}

export async function getQwenLoginState(): Promise<QwenLoginState> {
  return request<QwenLoginState>('/api/quotas/qwen/login')
}

export async function getEnvironment(
  sessionId: string,
  cause: RequestCause,
): Promise<SessionEnvironmentSnapshot> {
  return request<SessionEnvironmentSnapshot>(
    `/api/environment?sessionId=${encodeURIComponent(sessionId)}`,
    { headers: causeHeaders(cause) },
  )
}

/** Lists installed extensions with Pi's offline package resolver. */
export async function getPiExtensionCatalog(
  workspaces: readonly string[],
  cause: RequestCause,
): Promise<PiExtensionCatalogGroup[]> {
  return request<PiExtensionCatalogGroup[]>('/api/pi-extension-catalog', {
    method: 'POST',
    headers: causeHeaders(cause),
    body: JSON.stringify({ workspaces }),
  })
}

export async function getObservedExtensionDetails(
  path: string,
): Promise<ObservedExtensionDetails | null> {
  return request<ObservedExtensionDetails | null>(
    `/api/pi-extension-catalog/details?path=${encodeURIComponent(path)}`,
    { headers: causeHeaders('extension-catalog:details') },
  )
}

/** Reports settings published by the installed Pi extensions and their stored values. */
export async function getExtensionSettings(
  cause: RequestCause,
): Promise<ExtensionSettingsSnapshot> {
  return request<ExtensionSettingsSnapshot>('/api/extension-settings', {
    headers: causeHeaders(cause),
  })
}

/** Stores or clears one published extension setting; `null` restores the extension default. */
export async function updateExtensionSetting(
  extension: string,
  id: string,
  value: ExtensionSettingValue | null,
): Promise<ExtensionSettingsSnapshot> {
  return request<ExtensionSettingsSnapshot>('/api/extension-settings', {
    method: 'POST',
    body: JSON.stringify({ extension, id, value }),
  })
}

/** The newest provider and login report from any Pi session. */
export async function getProviders(
  cause: RequestCause = 'providers:open',
): Promise<ProvidersSnapshot> {
  return request<ProvidersSnapshot>('/api/providers', { headers: causeHeaders(cause) })
}

/** Asks a Pi session (the given one when it runs) to republish its provider report. */
export async function refreshProviders(sessionId?: string): Promise<ProvidersSnapshot> {
  return request<ProvidersSnapshot>('/api/providers/refresh', {
    method: 'POST',
    body: JSON.stringify({ sessionId }),
  })
}

/** Removes the provider's stored credential with `pi auth logout`. */
export async function logoutProvider(
  provider: string,
  sessionId?: string,
): Promise<ProvidersSnapshot> {
  return request<ProvidersSnapshot>('/api/providers/logout', {
    method: 'POST',
    body: JSON.stringify({ provider, sessionId }),
  })
}

/** Starts `pi auth login <provider>` in a new embedded terminal of the workspace. */
export async function loginProvider(
  workspacePath: string,
  provider: string,
): Promise<TerminalInstanceInfo> {
  return request<TerminalInstanceInfo>('/api/providers/login', {
    method: 'POST',
    body: JSON.stringify({ workspacePath, provider }),
  })
}

/** Reads Pi's global and project settings files with the curated field registry. */
export async function getPiSettings(
  cwd?: string,
  cause: RequestCause = 'pi-settings:manual',
): Promise<PiSettingsSnapshot> {
  const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''
  return request<PiSettingsSnapshot>(`/api/pi-settings${query}`, { headers: causeHeaders(cause) })
}

/** Stores or clears one curated Pi setting; `null` restores Pi's default. */
export async function updatePiSetting(
  scope: PiSettingsScope,
  cwd: string | undefined,
  id: string,
  value: PiSettingValue | null,
): Promise<PiSettingsSnapshot> {
  return request<PiSettingsSnapshot>('/api/pi-settings', {
    method: 'POST',
    body: JSON.stringify({ scope, cwd, id, value }),
  })
}

/** Saves a whole Pi settings document verbatim, preserving unmodeled keys. */
export async function savePiSettingsDocument(
  scope: PiSettingsScope,
  cwd: string | undefined,
  text: string,
): Promise<PiSettingsSnapshot> {
  return request<PiSettingsSnapshot>('/api/pi-settings/document', {
    method: 'PUT',
    body: JSON.stringify({ scope, cwd, text }),
  })
}

function browserInstanceUrl(target: BrowserInstanceTarget, action: string): string {
  return `/api/browser/sessions/${encodeURIComponent(target.browserId)}/tabs/${
    encodeURIComponent(target.pageId)
  }/${action}`
}

function browserWorkspaceQuery(target: { workspacePath: string }): string {
  return `workspacePath=${encodeURIComponent(target.workspacePath)}`
}

export async function getBrowserSessions(
  workspacePath: string,
  cause: RequestCause = 'browser:list',
): Promise<BrowserSessionInfo[]> {
  return request<BrowserSessionInfo[]>(
    `/api/browser/sessions?${browserWorkspaceQuery({ workspacePath })}`,
    { headers: causeHeaders(cause) },
  )
}

export async function getBrowserWorkspaceSessions(
  cause: RequestCause,
): Promise<BrowserWorkspaceSessions[]> {
  return request<BrowserWorkspaceSessions[]>('/api/browser/workspaces', {
    headers: causeHeaders(cause),
  })
}

export async function getBrowserTabs(
  workspacePath: string,
  browserId: string,
  cause: RequestCause = 'browser:tabs',
): Promise<BrowserTabInfo[]> {
  return request<BrowserTabInfo[]>(
    `/api/browser/sessions/${encodeURIComponent(browserId)}/tabs?${
      browserWorkspaceQuery({ workspacePath })
    }`,
    { headers: causeHeaders(cause) },
  )
}

export async function navigateBrowser(target: BrowserInstanceTarget, url: string): Promise<void> {
  await request<void>(browserInstanceUrl(target, 'navigate'), {
    method: 'POST',
    body: JSON.stringify({ workspacePath: target.workspacePath, url }),
  })
}

export async function reloadBrowser(target: BrowserInstanceTarget): Promise<void> {
  await request<void>(browserInstanceUrl(target, 'reload'), {
    method: 'POST',
    body: JSON.stringify({ workspacePath: target.workspacePath }),
  })
}

/** Explicit viewer action: emulates a device viewport on the page itself. */
export async function setBrowserViewport(
  target: BrowserInstanceTarget,
  viewport: BrowserViewport,
): Promise<void> {
  await request<void>(browserInstanceUrl(target, 'viewport'), {
    method: 'POST',
    body: JSON.stringify({ workspacePath: target.workspacePath, ...viewport }),
  })
}

/**
 * Opens a browser for one Pi session. The backend names it after that session, so the
 * agent's next plain `playwright-cli` command addresses the same browser.
 */
export async function openBrowserSession(
  workspacePath: string,
  sessionId: string,
): Promise<BrowserCreatedPage> {
  return request<BrowserCreatedPage>('/api/browser/sessions', {
    method: 'POST',
    body: JSON.stringify({ workspacePath, sessionId }),
  })
}

/** Adds a tab to an existing browser, optionally at an HTTP(S) URL. */
export async function createBrowserTab(
  workspacePath: string,
  browserId: string,
  url?: string,
): Promise<BrowserCreatedPage> {
  return request<BrowserCreatedPage>(
    `/api/browser/sessions/${encodeURIComponent(browserId)}/tabs`,
    {
      method: 'POST',
      body: JSON.stringify({ workspacePath, ...(url ? { url } : {}) }),
    },
  )
}

/** Closes one page. Its CLI browser and other tabs keep running. */
export async function closeBrowserTab(target: BrowserInstanceTarget): Promise<void> {
  await request<void>(browserInstanceUrl(target, 'close'), {
    method: 'POST',
    body: JSON.stringify({ workspacePath: target.workspacePath }),
  })
}

/** Stops a CLI browser session and all its tabs. */
export async function closeBrowserSession(
  workspacePath: string,
  browserId: string,
): Promise<void> {
  await request<void>(`/api/browser/sessions/${encodeURIComponent(browserId)}/close`, {
    method: 'POST',
    body: JSON.stringify({ workspacePath }),
  })
}

function browserSenderKey(target: BrowserInstanceTarget): string {
  return `${target.workspacePath}\0${target.browserId}\0${target.pageId}`
}

/** Input senders for open browser viewer sockets, keyed per page. */
const browserSocketSenders = new Map<
  string,
  {
    send(event: BrowserInputEvent): void
    answerDialog(answer: BrowserDialogAnswer): void
    hover(x: number, y: number): void
  }
>()

/**
 * Forwards one input event to the shared browser over its viewer socket, in order with
 * other input. Events produced while the socket is disconnected are dropped, never queued
 * for replay; the backend's sequential dispatch preserves ordering.
 */
export function sendBrowserInput(target: BrowserInstanceTarget, event: BrowserInputEvent): void {
  browserSocketSenders.get(browserSenderKey(target))?.send(event)
}

/** Answers the page's open JavaScript dialog over its viewer socket; dropped if offline. */
export function answerBrowserDialog(
  target: BrowserInstanceTarget,
  answer: BrowserDialogAnswer,
): void {
  browserSocketSenders.get(browserSenderKey(target))?.answerDialog(answer)
}

/**
 * Reports the viewer pointer's page position so the backend can answer with the page's
 * cursor there. Throttled by the caller; dropped while the socket is disconnected.
 */
export function sendBrowserHover(
  target: BrowserInstanceTarget,
  x: number,
  y: number,
): void {
  browserSocketSenders.get(browserSenderKey(target))?.hover(x, y)
}

/** Lists the workspace's embedded terminals, in creation order. */
export async function listTerminalInstances(
  workspacePath: string,
  signal?: AbortSignal,
): Promise<TerminalInstanceInfo[]> {
  const result = await request<{ terminals: TerminalInstanceInfo[] }>(
    `/api/terminal/instances?workspacePath=${encodeURIComponent(workspacePath)}`,
    { signal },
  )
  return result.terminals
}

/** Registers a new terminal with the next free default name; its shell starts when a tab shows it. */
export async function createTerminalInstance(workspacePath: string): Promise<TerminalInstanceInfo> {
  return request<TerminalInstanceInfo>('/api/terminal/instances', {
    method: 'POST',
    body: JSON.stringify({ workspacePath }),
  })
}

/** Current status, including the foreground program when it is not the shell. */
export async function getTerminalStatus(
  target: TerminalInstanceTarget,
): Promise<TerminalSessionStatus> {
  return request<TerminalSessionStatus>(
    `${terminalInstanceUrl(target, 'status')}?workspacePath=${
      encodeURIComponent(target.workspacePath)
    }`,
  )
}

/** Ends the terminal's shell and forgets the terminal. */
export async function closeTerminalInstance(target: TerminalInstanceTarget): Promise<void> {
  await request<void>(terminalInstanceUrl(target, 'close'), {
    method: 'POST',
    body: JSON.stringify({ workspacePath: target.workspacePath }),
  })
}

/** Renames a terminal or shares it with agents; every viewer receives the new status. */
export async function updateTerminalSettings(
  target: TerminalInstanceTarget,
  settings: { name?: string; shared?: boolean },
): Promise<TerminalSessionStatus> {
  return request<TerminalSessionStatus>(terminalInstanceUrl(target, 'settings'), {
    method: 'POST',
    body: JSON.stringify({ workspacePath: target.workspacePath, ...settings }),
  })
}

export async function stopTerminalSession(target: TerminalInstanceTarget): Promise<void> {
  await request<void>(terminalInstanceUrl(target, 'stop'), {
    method: 'POST',
    body: JSON.stringify({ workspacePath: target.workspacePath }),
  })
}

export async function startTerminalSession(
  target: TerminalInstanceTarget,
): Promise<TerminalSessionStatus> {
  return request<TerminalSessionStatus>(terminalInstanceUrl(target, 'start'), {
    method: 'POST',
    body: JSON.stringify({ workspacePath: target.workspacePath }),
  })
}

function terminalInstanceUrl(target: TerminalInstanceTarget, action?: string): string {
  const base = `/api/terminal/instances/${encodeURIComponent(target.terminalId)}`
  return action ? `${base}/${action}` : base
}

/** Input and resize senders for open terminal viewer sockets, keyed per target. */
const terminalSocketSenders = new Map<string, { send(message: Record<string, unknown>): void }>()
/** Keystrokes typed while the socket reconnects wait here, oldest first. */
const terminalSendBufferLimit = 64

export type BrowserStreamState = 'connecting' | 'connected' | 'stale'

const browserStreamHeartbeatTimeoutMs = 30_000
const browserStreamWatchdogIntervalMs = 1_000

export interface BrowserEventHandlers {
  /** `src` is a complete image URL (data: or blob:); `acknowledge` reports it displayed. */
  onFrame?: (src: string, acknowledge?: (decoded?: boolean) => void) => void
  onUrl?: (url: string) => void
  onStatus?: (status: BrowserSessionStatus) => void
  /** Browser UI the frames cannot show: a complete snapshot on attach and each change. */
  onUi?: (ui: BrowserPageUi) => void
  /** The page's CSS cursor at the last reported hover position. */
  onCursor?: (cursor: string) => void
  onStreamState?: (state: BrowserStreamState) => void
}

/** Minimal view of the browser's WebSocket; Node tests never construct one. */
interface BrowserViewerSocket {
  readyState: number
  binaryType: string
  onopen: (() => void) | null
  onclose: ((event: { code: number }) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  send(data: string): void
  close(): void
}

function openTabWebSocket(url: string): BrowserViewerSocket {
  return new (globalThis as unknown as {
    WebSocket: new(url: string) => BrowserViewerSocket
  })
    .WebSocket(url)
}

/** Subscribes to one browser instance's livecast frame, url, and status streams. */
export function subscribeBrowserEvents(
  target: BrowserInstanceTarget,
  handlers: BrowserEventHandlers,
): () => void {
  return subscribeBrowserSocket(target, handlers)
}

function subscribeBrowserSocket(
  target: BrowserInstanceTarget,
  handlers: BrowserEventHandlers,
): () => void {
  let disposed = false
  let retryMs = 500
  let reopenTimer: ReturnType<typeof setTimeout> | undefined
  let watchdog: ReturnType<typeof setInterval> | undefined
  let lastHeartbeatAt = Date.now()
  let lastObjectUrl: string | undefined
  let socket: BrowserViewerSocket | undefined
  const key = browserSenderKey(target)
  handlers.onStreamState?.('connecting')

  const location = (globalThis as { location?: { protocol: string; host: string } }).location
  const open = (): void => {
    if (disposed || !location) return
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = openTabWebSocket(
      `${scheme}://${location.host}${browserInstanceUrl(target, 'socket')}?${
        browserWorkspaceQuery(target)
      }`,
    )
    ws.binaryType = 'arraybuffer'
    socket = ws
    trackedStreams.set(ws, 'frames')
    ws.onopen = () => {
      retryMs = 500
      lastHeartbeatAt = Date.now()
      browserSocketSenders.set(key, sender)
      handlers.onStreamState?.('connected')
    }
    ws.onmessage = ({ data }) => {
      if (disposed) return
      if (typeof data !== 'string') {
        workload.browserFrames++
        if (data instanceof ArrayBuffer) workload.browserBytes += data.byteLength
        const objectUrls = globalThis as unknown as {
          URL: { createObjectURL(blob: Blob): string; revokeObjectURL(url: string): void }
        }
        const url = objectUrls.URL.createObjectURL(
          new Blob([data as ArrayBuffer], { type: 'image/jpeg' }),
        )
        const previous = lastObjectUrl
        lastObjectUrl = url
        handlers.onFrame?.(url, (decoded = true) => {
          if (ws.readyState === 1) {
            if (decoded) ws.send('{"type":"frameAck"}')
            else ws.close() // Reconnect rather than unlock input over an undecodable frame.
          }
          if (previous !== undefined) objectUrls.URL.revokeObjectURL(previous)
        })
        return
      }
      let value: unknown
      try {
        value = JSON.parse(data)
      } catch {
        return
      }
      if (!isObject(value)) return
      if (value.type === 'status' && isObject(value.status)) {
        handlers.onStatus?.(value.status as unknown as BrowserSessionStatus)
      } else if (value.type === 'url' && typeof value.url === 'string') {
        handlers.onUrl?.(value.url)
      } else if (value.type === 'ui' && isObject(value.ui)) {
        handlers.onUi?.(value.ui as unknown as BrowserPageUi)
      } else if (value.type === 'cursor' && typeof value.cursor === 'string') {
        handlers.onCursor?.(value.cursor)
      } else if (value.type === 'heartbeat') {
        lastHeartbeatAt = Date.now()
        handlers.onStreamState?.('connected')
      }
    }
    ws.onclose = ({ code }) => {
      trackedStreams.delete(ws)
      if (disposed) return
      void postClientLog(
        'sse-drop',
        `browser socket closed (code ${code}); ${connectionLoad()}`,
      )
      // Input produced while disconnected is dropped, never queued for replay.
      socket = undefined
      handlers.onStreamState?.('stale')
      if (browserSocketSenders.get(key) === sender) browserSocketSenders.delete(key)
      const delay = retryMs + Math.floor(Math.random() * 100)
      retryMs = Math.min(retryMs * 2, 30_000)
      reopenTimer = setTimeout(open, delay)
    }
  }

  const markStale = (): void => {
    handlers.onStreamState?.('stale')
    socket?.close()
  }
  watchdog = setInterval(() => {
    if (Date.now() - lastHeartbeatAt >= browserStreamHeartbeatTimeoutMs) markStale()
  }, browserStreamWatchdogIntervalMs)

  const sender = {
    send(event: BrowserInputEvent): void {
      if (socket?.readyState === 1) socket.send(JSON.stringify({ type: 'input', event }))
    },
    answerDialog(answer: BrowserDialogAnswer): void {
      if (socket?.readyState === 1) socket.send(JSON.stringify({ type: 'dialog', answer }))
    },
    hover(x: number, y: number): void {
      if (socket?.readyState === 1) socket.send(JSON.stringify({ type: 'hover', x, y }))
    },
  }
  browserSocketSenders.set(key, sender)
  open()

  return () => {
    disposed = true
    if (reopenTimer !== undefined) clearTimeout(reopenTimer)
    if (watchdog !== undefined) clearInterval(watchdog)
    if (browserSocketSenders.get(key) === sender) browserSocketSenders.delete(key)
    if (lastObjectUrl !== undefined) URL.revokeObjectURL(lastObjectUrl)
    socket?.close()
  }
}

/**
 * Forwards typed bytes to the terminal over its viewer socket. While the socket
 * reconnects, keystrokes wait in a bounded queue and flush in order on reopen; beyond the
 * bound the newest keystrokes win (a stale backlog of half a command is worse than a gap).
 */
export function sendTerminalInput(target: TerminalInstanceTarget, data: string): void {
  terminalSocketSenders.get(terminalSenderKey(target))?.send({ type: 'input', data })
}

/** Fire-and-forget resize; the latest size wins and races with input are harmless. */
export function resizeTerminal(
  target: TerminalInstanceTarget,
  cols: number,
  rows: number,
): void {
  terminalSocketSenders.get(terminalSenderKey(target))?.send({ type: 'resize', cols, rows })
}

function terminalSenderKey(target: TerminalInstanceTarget): string {
  return `${target.workspacePath}\0${target.terminalId}`
}

export interface TerminalStreamHandlers {
  onOutput: (base64: string) => void
  onStatus: (status: TerminalSessionStatus) => void
}

/** Validates one terminal output message from the socket. Pure. */
export function parseTerminalOutputMessage(value: unknown): { id: number; data: string } | null {
  return isObject(value) && value.type === 'output' && typeof value.id === 'number'
      && Number.isSafeInteger(value.id) && value.id >= 0 && typeof value.data === 'string'
    ? { id: value.id, data: value.data }
    : null
}

/** Subscribes to one terminal's output socket, resuming from the last seen id on reopen. */
export function subscribeTerminalOutput(
  target: TerminalInstanceTarget,
  handlers: TerminalStreamHandlers,
): () => void {
  let disposed = false
  let lastSeenId: number | undefined
  let retryMs = 500
  let reopenTimer: ReturnType<typeof setTimeout> | undefined
  let socket: BrowserViewerSocket | undefined
  const queue: Array<Record<string, unknown>> = []
  const key = terminalSenderKey(target)

  const send = (message: Record<string, unknown>): void => {
    if (socket?.readyState === 1) {
      socket.send(JSON.stringify(message))
      return
    }
    queue.push(message)
    if (queue.length > terminalSendBufferLimit) queue.shift()
  }
  terminalSocketSenders.set(key, { send })

  const flush = (): void => {
    if (socket?.readyState !== 1) return
    for (const message of queue) socket.send(JSON.stringify(message))
    queue.length = 0
  }

  const location = (globalThis as { location?: { protocol: string; host: string } }).location
  const open = (): void => {
    if (disposed || socket || !location || globalThis.document?.hidden) return
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
    const query = lastSeenId === undefined
      ? `workspacePath=${encodeURIComponent(target.workspacePath)}`
      : `workspacePath=${encodeURIComponent(target.workspacePath)}&lastEventId=${lastSeenId}`
    const ws = openTabWebSocket(
      `${scheme}://${location.host}${terminalInstanceUrl(target, 'socket')}?${query}`,
    )
    socket = ws
    trackedStreams.set(ws, 'terminal')
    ws.onopen = () => {
      if (disposed || socket !== ws) return
      retryMs = 500
      flush()
    }
    ws.onmessage = ({ data }) => {
      if (disposed || socket !== ws || typeof data !== 'string') return
      let value: unknown
      try {
        value = JSON.parse(data)
      } catch {
        return
      }
      if (!isObject(value)) return
      if (value.type === 'status' && isObject(value.status)) {
        handlers.onStatus(value.status as unknown as TerminalSessionStatus)
        return
      }
      const output = parseTerminalOutputMessage(value)
      if (output) {
        const padding = output.data.endsWith('==') ? 2 : output.data.endsWith('=') ? 1 : 0
        workload.terminalBytes += Math.max(0, Math.floor(output.data.length * 3 / 4) - padding)
        lastSeenId = output.id
        handlers.onOutput(output.data)
      }
    }
    ws.onclose = ({ code }) => {
      trackedStreams.delete(ws)
      if (disposed || socket !== ws) return
      void postClientLog(
        'sse-drop',
        `terminal socket closed (code ${code}); ${connectionLoad()}`,
      )
      socket = undefined
      const delay = retryMs + Math.floor(Math.random() * 100)
      retryMs = Math.min(retryMs * 2, 30_000)
      reopenTimer = setTimeout(open, delay)
    }
  }
  // The backend mirror continues running without a viewer. Keep our byte cursor and
  // input queue; a late close from the old socket must not tear down a resumed one.
  const pause = (): void => {
    if (reopenTimer !== undefined) clearTimeout(reopenTimer)
    const previous = socket
    socket = undefined
    previous?.close()
  }
  const visibilityChanged = (): void => document.hidden ? pause() : open()
  globalThis.document?.addEventListener('visibilitychange', visibilityChanged)
  open()

  return () => {
    disposed = true
    globalThis.document?.removeEventListener('visibilitychange', visibilityChanged)
    terminalSocketSenders.delete(key)
    pause()
  }
}

export async function refreshEnvironment(
  sessionId: string,
  cause: RequestCause,
): Promise<SessionEnvironmentSnapshot> {
  return request<SessionEnvironmentSnapshot>('/api/environment/refresh', {
    method: 'POST',
    headers: causeHeaders(cause),
    body: JSON.stringify({ sessionId }),
  })
}

/** Changes whether one registered tool is declared to this Pi session. */
export async function setEnvironmentToolActive(
  sessionId: string,
  tool: string,
  active: boolean,
  cause: RequestCause,
): Promise<SessionEnvironmentSnapshot> {
  return request<SessionEnvironmentSnapshot>('/api/environment/tools', {
    method: 'POST',
    headers: causeHeaders(cause),
    body: JSON.stringify({ sessionId, tool, active }),
  })
}

/** Requests an isolated rewrite without adding the draft or result to the active Pi session. */
export async function improvePrompt(
  sessionId: string,
  prompt: string,
  direction?: string,
): Promise<{ prompt: string; cost?: number }> {
  return request<{ prompt: string; cost?: number }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/prompt-improvement`,
    {
      method: 'POST',
      body: JSON.stringify({ prompt, direction }),
    },
  )
}

/** Configuration for an isolated Pi prompt execution. */
export interface RunPromptOptions {
  prompt: string
  systemPrompt?: string
  thinkingLevel?: string
  model?: { provider: string; modelId: string }
  modelProvider?: string
  extensions?: string[]
  tools?: string[]
  /** Disable automatic AGENTS.md/CLAUDE.md loading (default true). Set false to provide your own context. */
  includeContextFiles?: boolean
}

/** Runs a prompt in an isolated Pi process with caller-controlled configuration. */
export async function runPrompt(sessionId: string, options: RunPromptOptions): Promise<string> {
  const result = await request<{ text: string }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/run-prompt`,
    {
      method: 'POST',
      body: JSON.stringify(options),
    },
  )
  return result.text
}

export async function sendPiCommand(sessionId: string, command: JsonObject): Promise<JsonObject> {
  return request<JsonObject>(`/api/sessions/${encodeURIComponent(sessionId)}/commands`, {
    method: 'POST',
    body: JSON.stringify(command),
  })
}

const inflightGet = new Map<string, Promise<unknown>>()

async function performRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const token = {}
  const startedAt = Date.now()
  const requestId = crypto.randomUUID().replaceAll('-', '').slice(0, 16)
  const headers = new Headers(init?.headers)
  headers.set(requestIdHeader, requestId)
  if (typeof init?.body === 'string' && !headers.has('Content-Type'))
    headers.set('Content-Type', 'application/json')
  pendingRequests.set(token, startedAt)
  // Only GETs: the routes that are legitimately slow (prompt runs, quota refreshes, push and
  // pull) are POSTs, while a stalled GET is what leaves a view waiting indefinitely.
  const method = init?.method?.toUpperCase() ?? 'GET'
  const failure = (fault: string, status = 0): void => {
    if (init?.signal?.aborted) return
    void postClientLog('fetch-failure', {
      requestId,
      route: requestRouteTemplate(path),
      method,
      status,
      fault,
      cause: headers.get(requestCauseHeader) ?? 'unspecified',
      durationMs: Math.max(0, Date.now() - startedAt),
    })
  }
  const stallTimer = method === 'GET'
    ? setTimeout(() => {
      void postClientLog(
        'fetch-stall',
        `route=${requestRouteTemplate(path)}; requestId=${requestId}; pendingMs=${
          Date.now() - startedAt
        }; ${connectionLoad()}`,
      )
    }, fetchStallMs)
    : undefined
  try {
    let response: Response
    try {
      response = await fetch(path, { ...init, headers })
    } catch (error) {
      failure('network')
      throw error
    }
    let value: unknown
    try {
      value = await response.json()
    } catch (error) {
      failure('decode', response.status)
      throw error
    }
    if (!response.ok) {
      if (response.status >= 500) failure('http', response.status)
      const message = isObject(value) && typeof value.error === 'string'
        ? value.error
        : `Request failed (${response.status})`
      throw new Error(message)
    }
    return value as T
  } finally {
    if (stallTimer !== undefined) clearTimeout(stallTimer)
    pendingRequests.delete(token)
  }
}

/** Posts one bounded client entry to the backend app log; failures are silent by design. */
export async function postClientLog(
  source: ClientLogSource,
  report: string | ClientLogFields,
): Promise<void> {
  const boundedMessage = `view=${viewId} ${typeof report === 'string' ? report : source}`.slice(
    0,
    500,
  )
  const limit = isClientFault(source) ? errorLogLimit : clientLogLimit
  const suppressed = limit.start(
    source,
    typeof report === 'string' ? boundedMessage : JSON.stringify(report),
  )
  if (suppressed === undefined) return
  try {
    // Raw fetch, not request(): reporting must not recurse through failure reporting.
    await fetch('/api/client-log', {
      method: 'POST',
      signal: AbortSignal.timeout(5_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        {
          source,
          message: boundedMessage,
          fields: {
            ...(typeof report === 'string' ? {} : report),
            pageAgeMs: Math.round(performance.now()),
            observedAt: Date.now(),
          },
          ...(suppressed > 0 ? { suppressed } : {}),
        } satisfies ClientLogRequestBody,
      ),
    })
  } catch {
    // An unreachable backend drops the entry; it is never queued or replayed.
  } finally {
    limit.finish()
  }
}

/** Shares concurrent identical GETs unless a caller owns cancellation; an aborted
 * request must never be reused by a new effect or abort another caller's read. */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = init?.method?.toUpperCase()
  if (init?.signal || (method && method !== 'GET')) return performRequest<T>(path, init)
  const existing = inflightGet.get(path)
  if (existing) return existing as Promise<T>
  const promise = performRequest<T>(path, init).finally(() => inflightGet.delete(path))
  inflightGet.set(path, promise)
  return promise
}
