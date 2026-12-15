export type JsonObject = Record<string, unknown>

export interface SessionSummary {
  id: string
  cwd: string
  name: string
  sessionPath?: string
  activeAgent?: string
  /** Displayable extension statuses by key, as `shared/extension-status.ts` bounds them. */
  extensionStatuses?: Record<string, string>
  status: 'starting' | 'idle' | 'running' | 'exited'
  pendingUi: JsonObject[]
}

export interface RecentSession {
  id: string
  cwd: string
  name: string
  sessionPath: string
  /** Agent name from the durable ownership marker of a shub-agent child run. */
  shubAgent?: string
  /** Owner session id from the marker of a shub-agent child run. */
  ownerSessionId?: string
  /** Tokens the child's LLM calls processed, measured from its session file. */
  shubTotalTokens?: number
  /** Input context size on the child's last message, measured likewise. */
  shubContextTokens?: number
  /** Characters of final report text the child delivered, measured likewise. */
  shubOutputChars?: number
  /** Timestamp of the session's first message; falls back to the header timestamp. */
  firstMessageAt?: number
  updatedAt: number
}

/** Durable session activity for one workspace, used to order workspaces by freshness. */
export interface WorkspaceActivity {
  path: string
  /** mtime of the newest session file in the workspace's session folder; 0 when it has none. */
  lastActivityAt: number
}

export interface DirectoryEntry {
  name: string
  path: string
}

export interface DirectoryListing {
  path: string
  parentPath: string | null
  directories: DirectoryEntry[]
}

export interface ProjectDirectoryListing extends DirectoryListing {
  breadcrumbs: DirectoryEntry[]
  /** Worktree root, or null when the current folder is not inside Git (or Git was not requested). */
  gitRoot: string | null
}

export type ProjectKind = 'git' | 'folder'

export type CreateProjectInput =
  & { parentPath: string; name: string }
  & (
    | { mode: 'init' | 'folder' }
    | { mode: 'clone'; repositoryUrl: string }
  )

export interface GitWorkspace {
  path: string
  branch: string | null
  main: boolean
}

export interface GitProject {
  root: string
  workspaces: GitWorkspace[]
}

/** Plain folders have one workspace and no Git capabilities. */
export interface ProjectDetails extends GitProject {
  kind: ProjectKind
}

export interface GitFileChange {
  path: string
  status: 'added' | 'deleted' | 'modified' | 'renamed'
  additions: number | null
  deletions: number | null
}

export interface GitCommitSummary {
  hash: string
  subject: string
}

/** Changed files for one commit, loaded only when its row is expanded. */
export interface GitCommitFiles {
  files: GitFileChange[]
}

/** A recent commit summary shown without its changed-file details. */
export interface GitHistoryCommit {
  hash: string
  subject: string
}

export interface GitSnapshot {
  repository: boolean
  root: string | null
  branch: string | null
  /** True when the working directory is a linked worktree, not the repository's main checkout. */
  worktree: boolean
  files: GitFileChange[]
  /** Commits not yet pushed to this branch's upstream. */
  ahead: number
  /** Commits in the local tracked remote ref but not present locally; null when unavailable. */
  behind: number | null
  /** Main-workspace branch used as the comparison base for linked worktrees. */
  baseBranch: string | null
  /** Commits on this worktree branch that are not on the base branch. */
  baseAhead: number
  /** Commits on the base branch that are not on this worktree branch. */
  baseBehind: number
  /** Commits not yet pushed to the tracked remote branch. */
  commits: GitCommitSummary[]
  /** The 20 most recent commits reachable from HEAD. */
  history: GitHistoryCommit[]
}

export interface GitActionResult {
  committed: boolean
  pushed: boolean
  pushError?: string
}

export interface GitPushResult {
  pushed: boolean
  pushError?: string
}

export interface GitResetResult {
  hash: string
}

export interface GitRevertResult {
  hash: string
}

export interface GitWorktreeDeletion {
  deleted: true
  /** Branch removed with the worktree, or null when it was detached. */
  branch: string | null
}

export interface GitWorktreeCreation {
  /** Absolute path of the new worktree as Git reports it. */
  path: string
  branch: string
}

export interface GitOutgoingChanges {
  files: GitFileChange[]
}

export interface GitFileDiff {
  path: string
  diff: string
  /** File content before the diff. */
  before: string
  beforeAvailable: boolean
  /** File content after the diff. */
  after: string
  afterAvailable: boolean
}

export interface WorkspaceFile {
  path: string
  content: string
}

export interface WorkspaceFileEntry {
  kind: 'directory' | 'file'
  name: string
  path: string
}

export interface WorkspaceFileListing {
  entries: WorkspaceFileEntry[]
  path: string
}

/** One plan document (`planNNN-spec.md`, `planNNN-implementation.md`, …) inside a plan folder. */
export interface PlanDoc {
  path: string
  name: string
  kind: 'spec' | 'implementation' | 'prompt' | 'plan' | 'other'
  description?: string
  status?: string
}

/** One task of a plan, from the implementation's task table or a task file's frontmatter. */
export interface PlanTask {
  title: string
  status?: string
  /** Workspace-relative task file when the row links one. */
  path?: string
}

/**
 * Card data for ONE catherder plan folder. `spec`/`implementation` are `null` when that
 * document does not exist; `tasks` prefers the implementation's task table and falls back to
 * the `tasks/` directory's frontmatter.
 */
export interface PlanBundle {
  path: string
  number?: number
  title: string
  goal?: string
  spec: { status?: string } | null
  implementation: { status?: string } | null
  tasks: PlanTask[]
}

/** A `.reladraw` file rendered to standalone SVG text by the diagram feature. */
export interface RenderedDiagram {
  path: string
  svg: string
}

export interface ManagerRuntimeIdentity {
  instanceId: string
  startedAt: string
  runtimeRevision: string | null
  supervised: boolean
}

export type ManagerRuntimeState =
  | 'checking'
  | 'current'
  | 'stale'
  | 'restarting'
  | 'disconnected'
  | 'unknown'

export interface ManagerRuntimeStatus {
  state: ManagerRuntimeState
  canRestart: boolean
  error?: string
}

export interface ManagerRequest {
  id: string
  action:
    | 'list'
    | 'create'
    | 'open'
    | 'close'
    | 'reload'
    | 'rename'
    | 'move'
    | 'command'
    | 'improve_prompt'
    | 'run_prompt'
    | 'status'
    | 'restart'
    | 'diagnostics'
    | 'pi_processes'
  sessionId?: string
  cwd?: string
  name?: string
  sessionPath?: string
  /** Target worktree for a `move` request. */
  targetCwd?: string
  command?: JsonObject
  prompt?: string
  systemPrompt?: string
  thinkingLevel?: string
  model?: { provider: string; modelId: string }
  extensions?: string[]
  tools?: string[]
  includeContextFiles?: boolean
  /** Selects the cheapest available model from this provider for an isolated prompt. */
  modelProvider?: string
  direction?: string
  /** Backend request that caused this manager request, for operation attribution. */
  origin?: OperationOrigin
}

export interface ManagerResponse {
  kind: 'response'
  id: string
  ok: boolean
  data?: unknown
  error?: string
}

export interface ManagerEvent {
  kind: 'event'
  event:
    | 'session_created'
    | 'session_exited'
    | 'session_reassigned'
    | 'manager_connected'
    | 'manager_disconnected'
    | 'manager_status'
    | 'operation_anomaly'
    | 'provider_failure'
    /** Backend to tab only: current streamed state precedes subsequent socket deltas. */
    | 'stream_resume'
    | 'pi'
  sessionId: string
  data?: unknown
  sequence?: number
}

export type ManagerMessage = ManagerResponse | ManagerEvent

export interface SessionStats {
  cost?: number
  userMessages?: number
  assistantMessages?: number
  toolCalls?: number
  toolResults?: number
  totalMessages?: number
  tokens?: {
    input?: number
    output?: number
    cacheRead?: number
    cacheWrite?: number
    total?: number
  }
  contextUsage?: {
    tokens?: number | null
    contextWindow?: number | null
    percent?: number | null
  }
}

export interface PromptTemplate {
  name: string
  content: string
  description?: string
}

export interface ConversationMessage extends JsonObject {
  /** Snapshot entry this message was built from; absent only for legacy or id-less entries. */
  entryId?: string
  forkEntryId?: string
  /** Reasoning effort in effect when Pi generated an assistant response, stamped from
   * thinking_level_change entries during snapshot assembly; undefined when never switched. */
  thinkingLevel?: string
  /** Basalt preset reconstructed from branch history, not acknowledged by the provider. */
  basaltSampling?: BasaltSamplingPresetId
}

/** Responses-API answer-length override for models that support it. */
export type ResponseVerbosity = 'low' | 'medium' | 'high'

/** Responses-API reasoning-summary override for models that support it. */
export type ResponseSummary = 'auto' | 'concise' | 'detailed' | 'none'

/** Per-session response-control overrides persisted by the Pi extension. */
export interface ResponseControlsState {
  verbosity?: ResponseVerbosity
  summary?: ResponseSummary
}

/** Composer-facing response controls: capability plus current overrides. */
export interface ResponseControlsReport {
  supported: boolean
  verbosity?: ResponseVerbosity
  summary?: ResponseSummary
}

/** Named temperature, top_p, and top_k combination for Basalt models (`shared/basalt-sampling.ts`). */
export type BasaltSamplingPresetId = 'deterministic' | 'focused' | 'balanced' | 'creative'

/** Composer-facing Basalt sampling: whether it applies, and the session's preset if one is set. */
export interface BasaltSamplingReport {
  supported: boolean
  preset?: BasaltSamplingPresetId
}

export interface SessionSnapshot {
  state: JsonObject | null
  messages: ConversationMessage[]
  models: JsonObject[]
  thinkingLevels: string[]
  responseControls: ResponseControlsReport | null
  /** Absent means unsupported. */
  basaltSampling?: BasaltSamplingReport | null
  commands: JsonObject[]
  promptTemplates: PromptTemplate[]
  stats: SessionStats | null
  liveEvents: Array<{ data: JsonObject; sequence: number; observedAt?: number }>
  /** Names the returned history for incremental fetches: `<count>:<last entryId>`. */
  cursor?: string
}

/** Delta snapshot for a client whose history prefix is still the active chain head. */
export interface SessionSnapshotDelta extends Omit<SessionSnapshot, 'messages'> {
  mode: 'delta'
  appended: ConversationMessage[]
  cursor: string
}

export type SessionSnapshotResponse = SessionSnapshot | SessionSnapshotDelta

/** One content-free diagnostics event; routes are templates without identifiers. */
export interface DiagnosticEventEntry {
  sequence: number
  t: number
  kind: 'request' | 'error' | 'sse-open' | 'snapshot'
  route?: string
  durationMs?: number
  bytes?: number
  mode?: 'full' | 'delta'
  ok: boolean
}

/** Individual snapshot RPC waits, including queueing and cache lookup time. */
export type SnapshotRpcWaits = Partial<
  Record<
    'state' | 'entries' | 'stats' | 'models' | 'commands' | 'fork' | 'thinking',
    number
  >
>

/** Stage timings for one finished snapshot response. */
export interface SnapshotStageEntry {
  sequence: number
  t: number
  rpcMs: number
  buildMs: number
  templatesMs: number
  totalMs: number
  bytes: number
  mode: 'full' | 'delta'
  rpcWaitMs?: SnapshotRpcWaits
  sameSessionInFlight?: number
  totalInFlight?: number
}

/** Bounded backend diagnostics served by `GET /api/diagnostics`. */
/** Sources of client-reported entries in the persistent app log. */
export type ClientLogSource =
  | 'page-start'
  | 'window-error'
  | 'unhandled-rejection'
  | 'fetch-failure'
  | 'sse-drop'
  | 'sse-reopen'
  | 'session-reconcile'
  | 'connection-stall'
  | 'fetch-stall'
  | 'client-performance'

export interface ClientLogRequestBody {
  source: ClientLogSource
  message: string
  fields?: import('./client-log.ts').ClientLogFields
  /** Reports locally suppressed since the previous send attempt; no queued payloads. */
  suppressed?: number
}

/**
 * Names the sessions whose streamed output one tab renders, sent on that tab's manager event
 * socket. A tab sends it when the session it shows changes and whenever the socket opens.
 */
export interface ManagerEventFocusMessage {
  type: 'focus'
  /** Empty while the tab is hidden or shows no session. */
  sessionIds: string[]
  /** Restore one visible session's in-progress output on this same ordered socket. */
  resume?: boolean
}

export interface DiagnosticsSnapshot {
  uptimeMs: number
  requests: Record<string, number>
  errors: number
  sseOpens: number
  snapshots: { full: number; delta: number; fullBytes: number; deltaBytes: number }
  cache: { hits: number; misses: number }
  recentEvents: DiagnosticEventEntry[]
  recentStages: SnapshotStageEntry[]
  operations: OperationsSnapshot
  /** The manager's own ledger; null when it is unreachable or predates the `diagnostics` action. */
  managerOperations: OperationsSnapshot | null
  stability: StabilitySnapshot
}

/** Long-lived streams, all WebSockets: manager events, browser viewers, and terminal viewers. */
export type StabilityStreamKind = 'events' | 'browser-socket' | 'terminal'

/** Content-free terminal service totals for one interval. Byte counts exclude status and WS framing. */
export interface TerminalActivity {
  /** Running shells at sample time, including those without a viewer. */
  live: number
  unwatched: number
  ptyBytes: number
  ptyChunks: number
  flushes: number
  /** Raw bytes flushed with no subscribers. */
  unwatchedBytes: number
  /** Live binary frames built, not per-viewer sends. */
  liveEncodes: number
  /** Binary bytes including offsets, across all viewers. Live and replay counted separately. */
  outputBytes: number
  outputMessages: number
  replayBytes: number
  restores: number
  resumes: number
  /** Total outstanding mirror bytes across shells, at window end and peak. */
  mirrorPendingBytes: number
  mirrorPeakBytes: number
  /** Largest observed bufferedAmount on any one socket. */
  socketPeakBytes: number
  congestions: number
  /** Gate transitions by initiating cause; concurrent shell pauses sum in shell-ms. */
  backlogPauses: number
  socketPauses: number
  pausedMs: number
}

/** One sampling window of backend stability signals. */
export interface StabilityWindow {
  /** Window end, epoch ms. */
  t: number
  loopP50Ms: number
  loopP99Ms: number
  loopMaxMs: number
  /** Streams open at the end of the window. */
  streams: Record<StabilityStreamKind, number>
  /** Observed browser-page capture during the window, summed over pages. */
  browser: import('./browser-activity.ts').BrowserActivity
  terminal: TerminalActivity
}

export interface StabilitySnapshot {
  windowMs: number
  streams: Record<StabilityStreamKind, number>
  /** Most streams open at once since backend start. */
  peakStreams: number
  recent: StabilityWindow[]
}

/**
 * HTTP request header naming the frontend trigger of a request (for example
 * `git:tool-end`). The backend attributes every expensive operation the request performs
 * to that cause; values outside `[A-Za-z0-9:_-]{1,64}` are recorded as `invalid`.
 */
export const requestCauseHeader = 'x-livecraft-cause'
export const requestIdHeader = 'x-livecraft-request-id'

/** Expensive backend operation families measured by the operation ledger. */
export type OperationKind =
  | 'git'
  | 'manager-rpc'
  | 'session-store'
  | 'prompt-templates'
  | 'pi-rpc'
  | 'pi-process'
  | 'project-map'
  | 'diagram'
  | 'browser-sessions'
  | 'extension-catalog'
  | 'bailian-cli'

/** Request attribution the backend forwards to the manager so both ledgers share triggers. */
export interface OperationOrigin {
  requestId?: string
  route: string
  cause: string
}

/**
 * One measured operation. `detail` is a content-free sub-name (Git subcommand, manager
 * action, store function); `route` is a request template and `cause` the frontend trigger,
 * or both `background` when no HTTP request started the work.
 */
export interface OperationEntry {
  requestId?: string
  sequence: number
  t: number
  kind: OperationKind
  detail: string
  route: string
  cause: string
  durationMs: number
  ok: boolean
  /** Operations of the same kind running when this one started, itself included. */
  inFlight: number
}

export interface OperationTotals {
  count: number
  failures: number
  totalMs: number
  maxMs: number
}

/** Work attributed to one `route ← cause` trigger since backend start. */
export interface OperationTrigger {
  requests: number
  operations: number
}

export interface OperationsSnapshot {
  inFlight: number
  /** Keyed by `kind:detail`. */
  totals: Record<string, OperationTotals>
  /** Keyed by `route ← cause`. */
  triggers: Record<string, OperationTrigger>
  recent: OperationEntry[]
}

/** OS counters read where the process runs; absent when sampling is unavailable. */
export interface ProcessResourceUsage {
  /** Resident set size in bytes, from the OS process table. */
  rssBytes?: number
  /** Cumulative user plus system CPU time in seconds. */
  cpuSeconds?: number
}

/** One Pi RPC command family counted for one managed session since its process started. */
export interface PiProcessRpcTotals {
  command: string
  count: number
  totalMs: number
  maxMs: number
}

/** One Pi process the manager owns, described by the session it currently serves. */
export interface PiProcessRecord extends ProcessResourceUsage {
  pid: number
  /** When this Pi process started; it outlives the session it serves after a reuse. */
  startedAt: number
  sessionId: string
  sessionName: string
  cwd: string
  sessionPath?: string
  status: SessionSummary['status']
  /** A session is being switched into this process. */
  switching: boolean
  inFlightRequests: number
  pendingUiRequests: number
  bufferedEvents: number
  /** When the process last became free of session work; the pool reuses only long-idle ones. */
  idleSince?: number
  /** Times this process was reassigned to another session instead of starting a new one. */
  switches: number
  rpcTotals: PiProcessRpcTotals[]
}

/** A Pi child the manager spawned that serves no session: transient or leaked. */
export interface PiChildRecord extends ProcessResourceUsage {
  pid: number
  startedAt: number
  cwd: string
  /** `isolated` is an expected short-lived prompt process; `unattached` is not. */
  kind: 'isolated' | 'unattached'
}

/** The manager's Pi process inventory, before the backend adds OS counters. */
export interface PiProcessInventory {
  sampledAt: number
  processes: PiProcessRecord[]
  children: PiChildRecord[]
  /** Pi processes this manager started since it began serving. */
  spawned: number
  /** Sessions that moved onto an existing process instead of starting one. */
  reused: number
  /** Pi processes this manager terminated. */
  closed: number
}

/** Which Livecraft-owned process a row in the Pi process panel describes. */
export type LivecraftProcessRole =
  | 'manager'
  | 'supervisor'
  | 'backend'
  | 'backend-watcher'
  | 'dev-server'

/**
 * One of Livecraft's own processes, discovered by the backend in the OS process table. The panel
 * only reads these: it never signals or restarts them, because the backend that serves the request
 * is one of the rows and the manager owns its own guarded restart.
 */
export interface LivecraftProcessRecord extends ProcessResourceUsage {
  pid: number
  parentPid: number
  role: LivecraftProcessRole
  /** Epoch ms derived from the kernel start time and boot time, so uptime is not local to one poll. */
  startedAt: number
  /** The interpreter or binary behind the role, e.g. `/usr/bin/node-22`. */
  executable: string
  /** The argv entry that identified the role, e.g. `server/manager.ts`. */
  entry: string
  /** Working directory, which is also what ties the process to this checkout. */
  cwd: string
}

/** What the Pi process panel reads: the inventory plus per-pid memory and CPU. */
export interface PiProcessSnapshot extends PiProcessInventory {
  /** Livecraft's own processes for this checkout, discovered by the backend. */
  livecraft: LivecraftProcessRecord[]
  /** The manager runtime state the backend publishes, or null when it has not computed one. */
  managerRuntime: ManagerRuntimeStatus | null
  /** Why memory and CPU are absent, e.g. an unsupported platform. */
  sampleError?: string
}

/**
 * One OS process whose environment carries the session marker Pi's bash tool sets on every
 * command (`PI_SESSION_FILE`, `PI_SESSION_ID`), or that belongs to the systemd scope of a Pi
 * process Livecraft started. Children inherit both even after the command's shell exits and
 * they are adopted by a reaper, which is how background leftovers stay attributable.
 */
export interface AgentProcessRecord extends ProcessResourceUsage {
  pid: number
  parentPid: number
  /** Kernel start time in clock ticks since boot; with the pid, the identity a kill must match. */
  startTicks: number
  /** Epoch ms derived from the kernel start time and boot time. */
  startedAt: number
  /** Kernel state letter: `R` running, `S` sleeping, `D` disk wait, `T` stopped, `Z` zombie. */
  state: string
  /** Kernel process name (`comm`), at most 15 characters. */
  name: string
  /** Command line joined with spaces, bounded in length. */
  command: string
  cwd?: string
  /** The Livecraft session scope holding the process, when it is a member of one. */
  scope?: string
  sessionFile?: string
  /** The session that ran the command; for a process without the marker, the session whose scope holds it. */
  sessionId?: string
  /** Share of one CPU core over the scan's sampling window; absent when it could not be sampled twice. */
  cpuPercent?: number
  /** Kernel name of the parent when the parent is not itself listed: a Pi process or a reaper. */
  parentName?: string
}

/** One explicit scan of the OS process table for marked processes and members of session scopes. */
export interface AgentProcessScan {
  sampledAt: number
  /** Wall time the scan took, including the CPU sampling window. */
  durationMs: number
  /** Pause between the two CPU reads behind `cpuPercent`. */
  cpuWindowMs: number
  processes: AgentProcessRecord[]
  /** Session metadata for marked session files that are still in Pi's session directory. */
  sessions: RecentSession[]
  /** Why the list is empty, e.g. a platform without `/proc`. */
  sampleError?: string
}

/** Outcome of terminating one marked process and its descendants, or everything a session's scopes hold. */
export interface AgentProcessKillResult {
  /** Every pid in the tree that was signalled. */
  signalled: number[]
  /** Pids that are gone (or zombies awaiting their reaper) after the signals. */
  ended: number[]
  /** Pids still alive after SIGTERM and then SIGKILL. */
  survived: number[]
}

export interface OpenAiQuotaWindow {
  period: '5h' | '7d'
  remainingPercent: number
  resetsAt?: number
  /** False only when the provider explicitly reports an unstarted window. */
  started?: boolean
}

/** Banked Codex rate-limit resets that can still be redeemed. */
export interface OpenAiQuotaResets {
  availableCount: number
  /** Expiry of the soonest-expiring available reset, in ms since epoch. */
  nearestExpiry?: number
}

/**
 * Z.AI reset cards per quota window, from the ZCode account service. Cards are
 * only issued to accounts signed in to ZCode, so the fields are absent otherwise.
 */
export interface GlmQuotaResets {
  fiveHour: { availableCount: number; nearestExpiry?: number }
  week: { availableCount: number; nearestExpiry?: number }
}

export interface CopilotQuotaWindow {
  name: string
  used: number
  limit: number
  resetsAt?: number
}

/** One subscription usage window returned by Anthropic's OAuth usage service. */
export interface AnthropicQuotaWindow {
  kind: 'five-hour' | 'weekly' | 'weekly-model'
  label: string
  usedPercent: number
  resetsAt?: number
  /** False only when the provider explicitly reports an unstarted window. */
  started?: boolean
  /** Share of the weekly limit a scoped window may consume, when Anthropic states one. */
  allowancePercentOfWeekly?: number
}

/** One banked Claude limit-reset grant, e.g. a full or model-scoped reset. */
export interface AnthropicQuotaResetGrant {
  label: string
  expiresAt?: number
}

/**
 * Banked Claude limit resets from the OAuth usage service. Display-only:
 * redemption stays on claude.ai, unlike the redeemable OpenAI and Z.AI resets.
 */
export interface AnthropicQuotaResets {
  availableCount: number
  /** Expiry of the soonest-expiring available grant, in ms since epoch. */
  nearestExpiry?: number
  grants: AnthropicQuotaResetGrant[]
}

/** Usage-credit spend state from Anthropic's OAuth usage service. */
export interface AnthropicQuotaCredits {
  enabled: boolean
  used: number
  currency: string
}

/**
 * One Coding Plan quota window from Z.AI (GLM). Session and weekly are percentage-used;
 * web-searches is a used/limit count. Absent fields are omitted, never zero-filled.
 */
export interface GlmQuotaWindow {
  kind: 'session' | 'weekly' | 'web-searches'
  usedPercent?: number
  used?: number
  limit?: number
  resetsAt?: number
  /** False only when the provider explicitly reports an unstarted window. */
  started?: boolean
}

/**
 * One Qwen Token Plan quota window read through the Bailian console gateway.
 * Percentages arrive as fractions of 1.0; the parser stores percent consumed.
 */
export interface QwenQuotaWindow {
  period: '5h' | '7d' | 'monthly'
  usedPercent: number
  resetsAt?: number
  /** False only when the provider explicitly reports an unstarted window. */
  started?: boolean
}

/**
 * One OpenCode Go usage meter from `GET /inference/go/v1/usage`: the rolling 5-hour, weekly,
 * and monthly limits, each reported as a whole percent used with its reset time.
 */
export interface OpenCodeGoQuotaWindow {
  period: '5h' | '7d' | 'monthly'
  usedPercent: number
  resetsAt?: number
  /** OpenCode reports `rate-limited` once the limit is used up. */
  limited?: boolean
}

/**
 * OpenRouter's prepaid credit (`GET /api/v1/credits`, account-wide) and the spend of the key Pi
 * uses (`GET /api/v1/key`). Amounts are USD; key fields are absent when that read fails.
 */
export interface OpenRouterQuotaReading {
  totalCredits: number
  totalUsage: number
  usageDaily?: number
  usageWeekly?: number
  usageMonthly?: number
  /** The key's own spending limit, when one is set. */
  keyLimit?: number
  keyLimitRemaining?: number
}

/**
 * The plan a provider reports for the signed-in account, as the provider spells it (for example
 * `plus`, `claude_pro`, `individual_pro`, `pro`); `detail` carries a second identifier when the
 * provider gives one (Anthropic's subscription status, Copilot's access SKU).
 */
export interface QuotaPlan {
  id: string
  detail?: string
}

/** Plans keyed by quota provider; a provider whose plan read failed is absent. */
export type QuotaPlans = Partial<Record<'openai' | 'anthropic' | 'copilot' | 'glm', QuotaPlan>>

/** One model the Basalt server is configured to serve, as its model list reports it. */
export interface BasaltServerModel {
  id: string
  status: 'loading' | 'loaded' | 'unloaded' | 'failed' | 'unknown'
  asleep: boolean
}

/** Basalt's per-model sampling defaults from `GET /props`; a field the server omits is absent. */
export interface BasaltSamplingDefaults {
  temperature?: number
  top_p?: number
  top_k?: number
  min_p?: number
}

/**
 * Live state of a self-hosted Basalt inference server, normalized from `GET /v1/status`.
 * It is a status, not a quota: a local server has no usage limits.
 */
export interface BasaltServerStatus {
  /** `unloaded` is idle without weights in memory; the next request loads the model. */
  state: 'ready' | 'loading' | 'asleep' | 'unloaded'
  /** The model the server currently shows: loaded, loading, or next to load. */
  model?: string
  loadPercent?: number
  /** An in-progress model swap and the requests waiting for it. */
  swap?: { from?: string; to: string; waiting: number }
  running: number
  queued: number
  requests: number
  lastRequestAt?: number
  /** Decode and prompt speed of the last finished request. */
  decodeTokensPerSecond?: number
  promptTokensPerSecond?: number
  uptimeSeconds?: number
  /** Sampling the server applies per model to fields a request leaves out, keyed by model id;
   * Basalt answers `/props` for unloaded models too. */
  samplingDefaultsByModel?: Record<string, BasaltSamplingDefaults>
  gpu?: {
    name: string
    usedMib: number
    totalMib: number
    utilPercent?: number
    temperatureC?: number
  }
  models: BasaltServerModel[]
}

/** Every Basalt reading carries the status page link, so it stays reachable while offline. */
export type BasaltQuotaReport =
  & ({ ok: true; data: BasaltServerStatus[] } | { ok: false; error: string })
  & { statusUrl: string }

export interface QuotaAutostartSnapshot {
  enabled: boolean
  available: boolean
  overridden: boolean
  running: boolean
  error?: string
}

export interface QuotaProviderSnapshot<T> {
  data: T[]
  updatedAt?: number
  stale: boolean
  error?: string
}

/** The OpenAI report additionally carries banked rate-limit resets. */
export type OpenAiQuotaReport =
  | { ok: true; data: OpenAiQuotaWindow[]; resets?: OpenAiQuotaResets }
  | { ok: false; error: string }

export type OpenAiQuotaSnapshot = QuotaProviderSnapshot<OpenAiQuotaWindow> & {
  resets?: OpenAiQuotaResets
}

/** The Anthropic report additionally carries banked resets and usage credits. */
export type AnthropicQuotaReport =
  | {
    ok: true
    data: AnthropicQuotaWindow[]
    resets?: AnthropicQuotaResets
    credits?: AnthropicQuotaCredits
  }
  | { ok: false; error: string }

export type AnthropicQuotaSnapshot = QuotaProviderSnapshot<AnthropicQuotaWindow> & {
  resets?: AnthropicQuotaResets
  credits?: AnthropicQuotaCredits
}

/** The GLM report additionally carries Z.AI reset cards when ZCode is signed in. */
export type GlmQuotaReport =
  | { ok: true; data: GlmQuotaWindow[]; resets?: GlmQuotaResets; resetsError?: string }
  | { ok: false; error: string }

export type GlmQuotaSnapshot = QuotaProviderSnapshot<GlmQuotaWindow> & {
  resets?: GlmQuotaResets
  /** Why the reset cards could not be read while ZCode is signed in; the windows stay valid. */
  resetsError?: string
}

export type BasaltQuotaSnapshot = QuotaProviderSnapshot<BasaltServerStatus> & {
  statusUrl: string
}

export interface QuotaSnapshot {
  openai: OpenAiQuotaSnapshot
  anthropic: AnthropicQuotaSnapshot
  copilot: QuotaProviderSnapshot<CopilotQuotaWindow>
  glm: GlmQuotaSnapshot
  qwen: QuotaProviderSnapshot<QwenQuotaWindow>
  opencodeGo: QuotaProviderSnapshot<OpenCodeGoQuotaWindow>
  openrouter: QuotaProviderSnapshot<OpenRouterQuotaReading>
  /** The last plan each provider reported; kept when a later read fails. */
  plans: QuotaPlans
  /** Absent until a session with a configured Basalt provider reports it. */
  basalt?: BasaltQuotaSnapshot
  refreshing: boolean
  sessionRequired: boolean
  autostart?: QuotaAutostartSnapshot
}

export type QuotaProviderReport<T> =
  | { ok: true; data: T[] }
  | { ok: false; error: string }

export interface QuotaReport {
  protocol: 'pi-livecraft.quotas'
  version: 1
  refreshedAt: number
  openai: OpenAiQuotaReport
  copilot: QuotaProviderReport<CopilotQuotaWindow>
  // Optional so reports from Pi sessions running older extensions still validate.
  anthropic?: AnthropicQuotaReport
  glm?: GlmQuotaReport
  qwen?: QuotaProviderReport<QwenQuotaWindow>
  opencodeGo?: QuotaProviderReport<OpenCodeGoQuotaWindow>
  openrouter?: QuotaProviderReport<OpenRouterQuotaReading>
  plans?: QuotaPlans
  /** Omitted when the Basalt provider is not configured. */
  basalt?: BasaltQuotaReport
}

/**
 * One parameter from a tool's top-level JSON schema object, summarized so the
 * payload stays small. Absent fields are omitted, never zero-filled.
 */
export interface SessionEnvironmentToolParam {
  name: string
  type?: string
  required?: boolean
  description?: string
}

export type SessionEnvironmentResourceOwner =
  | 'pi'
  | 'livecraft'
  | 'project'
  | 'external'
  | 'sdk'

export interface SessionEnvironmentSkill {
  /** Pi slash-command name, used when the RPC command listing omits its path. */
  name: string
  /** Absolute SKILL.md path; skill contents never leave Pi. */
  path: string
  description?: string
  /** Whether Pi currently includes skills in the system prompt. */
  active?: boolean
  /** Runtime ownership, derived from Pi's canonical source metadata. */
  owner?: SessionEnvironmentResourceOwner
  /** How Pi discovered the resource. */
  source?: string
  /** Pi's canonical resource scope. */
  scope?: string
  /** Whether Pi loaded the skill directly or from a package. */
  origin?: string
  /** Package or resource base directory when Pi provides one. */
  baseDir?: string
}

export type SessionEnvironmentToolExposure =
  | 'direct'
  | 'model-only'
  | 'codemode'
  | 'deferred'
  | 'hidden'

/** Pi's registered definition, before request-specific or provider serialization changes. */
export interface SessionEnvironmentToolDefinition {
  description: string
  parameters: JsonObject
  promptSnippet?: string
  promptGuidelines?: string[]
}

export interface SessionEnvironmentTool {
  name: string
  description?: string
  active: boolean
  /** Whether Pi's current base loadout declares this tool, after loadout hiding. */
  declared?: boolean
  /** How Pi exposes the tool to the model; absent in older reports. */
  exposure?: SessionEnvironmentToolExposure
  /** 'builtin', 'sdk', or 'extension' for dynamically registered tools. */
  source: string
  /** Runtime ownership, derived from Pi's canonical source metadata. */
  owner?: SessionEnvironmentResourceOwner
  /** Source file or synthetic name for a registered tool. */
  sourceName?: string
  /** Canonical Pi source path, including `builtin:` extension paths. */
  sourcePath?: string
  sourceScope?: string
  sourceOrigin?: string
  sourceBaseDir?: string
  /** Estimated characters in this tool's name, description, and JSON parameter schema. */
  estimatedContextChars?: number
  params?: SessionEnvironmentToolParam[]
  /** Omitted when unavailable or too large for a bounded inventory report. */
  definition?: SessionEnvironmentToolDefinition
}

/** One resource Pi exposed to the selected session, with trustworthy runtime provenance. */
export interface SessionEnvironmentResource {
  kind: 'extension' | 'skill' | 'prompt'
  name: string
  path: string
  owner: SessionEnvironmentResourceOwner
  description?: string
  /** How Pi discovered the resource, such as `local`, `auto`, `cli`, or `package`. */
  source?: string
  scope?: string
  origin?: string
  baseDir?: string
  /** Extension commands and tools, aggregated under their owning file. */
  commands?: string[]
  tools?: string[]
}

/** A context file Pi loaded into the system prompt. Only path and size cross the boundary. */
export interface SessionEnvironmentContextFile {
  path: string
  bytes: number
}

/** Who contributed a section of the system prompt. 'session' marks contributions Pi does not attribute. */
export type SessionEnvironmentPromptSource = 'pi' | 'sdk' | 'extension' | 'project' | 'session'

/**
 * One section of the system prompt: who added it, if known, and where it sits
 * inside the assembled text. Parts without offsets were not found verbatim in the
 * text and only carry their measured size.
 */
export interface SessionEnvironmentPromptPart {
  kind: 'base' | 'guidelines' | 'snippets' | 'context' | 'custom' | 'append'
  source: SessionEnvironmentPromptSource
  /** Runtime owner when the contribution comes from a registered tool. */
  owner?: SessionEnvironmentResourceOwner
  /** Extension file, package directory, or context-file path when the owner has one. */
  ownerPath?: string
  /** File name of the owning extension or context file. */
  ownerName?: string
  /** Display name of a recognized prompt section, independent of its source. */
  sectionName?: string
  /** Tool names whose snippets or guidelines this section carries. */
  tools?: string[]
  chars: number
  /** Char offsets of this section inside the assembled prompt text. */
  start?: number
  end?: number
}

/**
 * The assembled system prompt with its components. Parts carry char offsets into
 * `text` so the browser can render the exact prompt with owner markers between
 * sections.
 */
export interface SessionEnvironmentSystemPrompt {
  totalChars: number
  /** True when a custom preamble or forced prompt replaces Pi's default text. */
  hasCustomPrompt?: boolean
  guidelinesCount?: number
  guidelinesChars?: number
  appendChars?: number
  toolSnippetCount?: number
  toolSnippetChars?: number
  /** Pi's assembled prompt before next-run hooks or provider serialization. */
  text?: string
  /** Prompt sections with their owner and position inside `text`. */
  parts?: SessionEnvironmentPromptPart[]
}

/**
 * Versioned status payload published by the session-environment extension. Sections are
 * optional because session start reports tools before a command context can read the
 * system-prompt options; the cache keeps the previous value of an absent section.
 */
/** Privacy-bounded summary of model-visible session context, excluding content. */
export interface SessionEnvironmentContextSummary {
  /** Model-visible messages after compaction and context edits. */
  messageCount: number
  userMessages: number
  assistantMessages: number
  toolResults: number
  customMessages: number
  compactionSummaries: number
  /** Durable compaction entries on the active branch. */
  compactions: number
  /** Renderable image attachments in visible messages. */
  imageParts: number
  /** chars/4 estimate for non-system projected messages. */
  historyEstimatedTokens: number
  /** chars/4 estimate for persisted system messages retained in the projection. */
  persistedSystemTokens: number
}

export interface SessionEnvironmentReport {
  protocol: 'pi-livecraft.environment'
  version: 1
  refreshedAt: number
  tools?: SessionEnvironmentTool[]
  skills?: SessionEnvironmentSkill[]
  resources?: SessionEnvironmentResource[]
  systemPrompt?: SessionEnvironmentSystemPrompt
  contextSummary?: SessionEnvironmentContextSummary
  contextFiles?: SessionEnvironmentContextFile[]
}

export interface SessionEnvironmentSnapshot {
  tools: SessionEnvironmentTool[]
  skills: SessionEnvironmentSkill[]
  resources: SessionEnvironmentResource[]
  systemPrompt?: SessionEnvironmentSystemPrompt
  contextSummary?: SessionEnvironmentContextSummary
  contextFiles: SessionEnvironmentContextFile[]
  updatedAt?: number
  refreshing: boolean
  sessionRequired: boolean
}

/** State of a page observer, not ownership of the remote browser process. */
export type BrowserSessionState = 'off' | 'starting' | 'live' | 'stopped' | 'crashed'

export interface BrowserSessionInfo {
  id: string
  name: string
}

/** Public browser inventory for one canonical workspace; does not authorize tab access. */
export interface BrowserWorkspaceSessions {
  workspacePath: string
  sessions: BrowserSessionInfo[]
}

export interface BrowserTabInfo {
  id: string
  title: string
  url: string
}

/**
 * Identifiers of a browser or page started through the UI. Both are absent when CLI
 * discovery has not caught up yet; the caller then waits for the ordinary inventory.
 */
export interface BrowserCreatedPage {
  browserId?: string
  pageId?: string
}

/** Identifies a single page inside an agent browser in one canonical workspace. */
export interface BrowserInstanceTarget {
  workspacePath: string
  browserId: string
  pageId: string
}

export interface BrowserSessionStatus {
  state: BrowserSessionState
  url?: string
  error?: string
  viewport?: BrowserViewport
}

export interface BrowserViewport {
  width: number
  height: number
  mobile: boolean
}

/** A JavaScript dialog blocking a page's script, and its capture, until it is answered. */
export interface BrowserDialog {
  /** Distinguishes consecutive dialogs of one page; an answer names the one it answers. */
  id: number
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload'
  message: string
  /** Initial text of a `prompt`. */
  defaultPrompt?: string
}

/** A browser-native picker open in a page; its popup lies outside the page's screencast. */
export type BrowserPickerKind = 'select' | 'color' | 'date'

/**
 * Browser UI around one page that its screencast cannot show, observed without changing
 * the page. Viewer sockets carry it as a complete snapshot on attach and on every change.
 */
export interface BrowserPageUi {
  /** The main frame is loading a document. */
  loading: boolean
  dialog?: BrowserDialog
  picker?: BrowserPickerKind
}

/** A viewer's answer to the page's open JavaScript dialog. */
export interface BrowserDialogAnswer {
  dialogId: number
  accept: boolean
  /** Text returned by an accepted `prompt`. */
  promptText?: string
}

/** Lifecycle of one embedded terminal session owned by the backend. */
export type TerminalSessionState = 'off' | 'starting' | 'live' | 'exited' | 'crashed'

/** Identifies one terminal session inside one canonical workspace. */
export interface TerminalInstanceTarget {
  workspacePath: string
  terminalId: string
}

/** The latest agent use of a shared terminal, pushed so viewers can show it. */
export interface TerminalAgentActivity {
  action: 'read' | 'typed'
  /** Pi session that used the terminal, when the tool reported it. */
  sessionId?: string
  /** Epoch milliseconds. */
  at: number
}

/** Status payload for one embedded terminal session. */
export interface TerminalSessionStatus {
  state: TerminalSessionState
  cols?: number
  rows?: number
  shell?: string
  error?: string
  /** Display name shared by every window and agent, such as `Terminal 2`. */
  name?: string
  /** Whether agents may read and type into this terminal; off until the user turns it on. */
  shared?: boolean
  agentActivity?: TerminalAgentActivity
  /**
   * The program in the foreground when it is not the shell itself (`mc`, `npm`); only on
   * `GET .../status`, so closing a busy terminal can ask first.
   */
  foreground?: string
}

/** One embedded terminal of a workspace, as listed for tabs and agents. */
export interface TerminalInstanceInfo {
  id: string
  name: string
  state: TerminalSessionState
  shared: boolean
}

/**
 * Plain-text rendering of an embedded terminal for agents: the replay buffer run through a
 * headless emulator at the session's current size, so cursor moves, redraws, and full-screen
 * programs read as the user sees them.
 */
export interface TerminalScreen {
  name: string
  state: TerminalSessionState
  cols: number
  rows: number
  /** Lines above the visible screen, oldest first; at most the requested scrollback. */
  scrollback: string[]
  /** Visible rows top to bottom, right-trimmed; trailing blank rows below the cursor dropped. */
  screen: string[]
  /** Zero-based cursor position within the visible screen. */
  cursor: { x: number; y: number }
  /** True while a full-screen program (vim, less, htop) owns the alternate screen. */
  alternateScreen: boolean
}

export type BrowserMouseButton = 'none' | 'left' | 'middle' | 'right' | 'back' | 'forward'

/** Input events forwarded from the livecast pane into one browser instance. */
export type BrowserInputEvent =
  | {
    type: 'mouseMoved' | 'mousePressed' | 'mouseReleased'
    x: number
    y: number
    button: BrowserMouseButton
    clickCount: number
    modifiers: number
  }
  | {
    type: 'mouseWheel'
    x: number
    y: number
    deltaX: number
    deltaY: number
    modifiers: number
  }
  | {
    type: 'keyDown' | 'keyUp'
    key: string
    code: string
    keyCode: number
    modifiers: number
    /** Character produced by the key press; absent for non-text keys. */
    text?: string
  }
  | { type: 'insertText'; text: string }
