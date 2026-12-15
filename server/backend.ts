import { createReadStream } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import { dirname, extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { validClientFields } from '../shared/client-log.ts'
import { EventScope, streamResume } from './event-scope.ts'
import { ManagerClient } from './manager-client.ts'
import { ManagerRuntimeMonitor } from './manager-runtime-monitor.ts'
import {
  latestPiSessionActivity,
  listRecentPiSessions,
  loadPiSession,
  resolvePiSessions,
} from './pi-session-store.ts'
import {
  commitChanges,
  createWorktree,
  deleteWorktree,
  discardChanges,
  discardFileChanges,
  getGitCommitFiles,
  getGitFileDiff,
  getGitOutgoingChanges,
  getGitOutgoingFileDiff,
  getGitProject,
  getGitSnapshot,
  getGitWorktreeRoot,
  pullCommits,
  pushCommits,
  resetGitCommit,
  revertGitCommit,
} from './features/git/git.ts'
import {
  createProject,
  folderProject,
  projectBreadcrumbs,
  ProjectCreationError,
} from './features/projects/projects.ts'
import { QuotaService } from './features/quotas/quota-service.ts'
import { QwenLoginService } from './features/quotas/qwen-login.ts'
import { EnvironmentService } from './features/session-environment/environment-service.ts'
import { ProviderService } from './features/providers/provider-service.ts'
import {
  catalogWorkspacePaths,
  readExtensionCatalog,
} from './features/pi-extension-catalog/extension-catalog.ts'
import {
  ExtensionSettingsError,
  readExtensionSettings,
  updateExtensionSetting,
} from './features/extension-settings/extension-settings.ts'
import {
  PiSettingsError,
  readPiSettings,
  savePiSettingsDocument,
  updatePiSetting,
} from './features/pi-settings/pi-settings.ts'
import { openTerminalApplication, TerminalTemplateError } from './features/terminal/launcher.ts'
import { BrowserService, parseBrowserId } from './features/browser/browser-service.ts'
import { parseBrowserViewport } from './features/browser/browser-session.ts'
import {
  parseScreenScrollback,
  parseTerminalAgentInput,
  readTerminalScreen,
  sendTerminalInput,
} from './features/terminal/screen.ts'
import { parseTerminalId, parseTerminalName, TerminalService } from './features/terminal/session.ts'
import {
  DiagnosticsRecorder,
  type SnapshotStageMeasurement,
} from './features/diagnostics/diagnostics.ts'
import { StabilityMonitor } from './features/diagnostics/stability.ts'
import { performanceRecorder } from './features/diagnostics/performance.ts'
import {
  parsePiProcessInventory,
  unavailablePiProcessSnapshot,
  withProcessUsage,
} from './features/pi-processes/process-snapshot.ts'
import { scanLivecraftProcesses } from './features/pi-processes/livecraft-processes.ts'
import {
  killAgentProcessTree,
  killSessionProcesses,
  scanAgentProcesses,
} from './features/agent-processes/agent-processes.ts'
import { createRequestGuard, isJsonContentType } from './request-guard.ts'
import { WebSocket, WebSocketServer } from 'ws'
import { attachViewerSocket } from './features/browser/viewer-socket.ts'
import { attachTerminalSocket } from './features/terminal/socket.ts'
import {
  operationLedger,
  operationRouteTemplate,
  parseOperationAnomaly,
} from './features/diagnostics/operations.ts'
import { BasaltDetailsService, BasaltUnavailableError } from './features/basalt/basalt-details.ts'
import { MetadataCache } from './features/session-metadata/metadata-cache.ts'
import { parseSseLastEventId } from './sse-response.ts'
import {
  openVSCodeApplication,
  readWorkspaceTitleBarColor,
  VSCodeSettingsError,
} from './features/vscode/launcher.ts'
import {
  listWorkspaceFiles,
  readWorkspaceFile,
  readWorkspaceRawFile,
  readWorkspaceSiteFile,
  resolveWorkspaceFilePath,
  WorkspaceFileError,
} from './workspace-file.ts'
import { DiagramRenderError, renderWorkspaceDiagram } from './features/diagram/render.ts'
import {
  atlasContentType,
  AtlasFileError,
  readAtlasFile,
  readAtlasStatus,
} from './features/atlas/atlas.ts'
import { getPlan } from './features/plans/plans.ts'
import { LiveSessionEvents, sliceSnapshotDelta, snapshotCursor } from './session-snapshot.ts'
import { SessionHistoryCache } from './session-history.ts'
import { SessionLibrary, SessionLibraryError } from './features/session-library/library.ts'
import { externalizeImages, SessionImageStore } from './session-images.ts'
import { loadSnapshotRequests, type SnapshotRpcMeasurements } from './snapshot-requests.ts'
import { acceptsGzip, encodeSnapshotJson } from './snapshot-encoding.ts'
import { AppLog, slowSnapshotThresholdMs } from './features/app-log/app-log.ts'
import { loadPromptTemplates, savePromptTemplate } from './prompt-templates.ts'
import { responseControlsReport } from '../shared/response-controls.ts'
import { basaltSamplingReport } from '../shared/basalt-sampling.ts'
import { browserCliSessionName, isPiSessionId } from '../shared/browser-session-name.ts'
import { externalWorkspacePath, openPath } from './system-integration.ts'
import { expandHomePath } from './home-path.ts'
import {
  requestCauseHeader,
  requestIdHeader,
  type ClientLogRequestBody,
  type ManagerEventFocusMessage,
  type DirectoryListing,
  type JsonObject,
  type AgentProcessScan,
  type ManagerEvent,
  type OperationsSnapshot,
  type PiProcessInventory,
  type PiProcessSnapshot,
  type ProjectDirectoryListing,
  type SessionSnapshot,
} from '../shared/types.ts'
import { isObject } from '../shared/is-object.ts'
import { isProviderId } from '../shared/providers.ts'
import { readCompactionInput } from './compaction-inputs.ts'
import { readPiCompactionPrompts } from './pi-compaction-prompts.ts'
import { providerFailure } from '../shared/provider-failure.ts'

const host = '127.0.0.1'
const port = readPort('PI_LIVECRAFT_BACKEND_PORT', 43_121)
const managerPort = readPort('PI_LIVECRAFT_MANAGER_PORT', 43_120)
const frontendPort = readPort('PI_LIVECRAFT_FRONTEND_PORT', 5173)
const requestGuard = createRequestGuard({ backendPort: port, frontendPort })
const manager = new ManagerClient(host, managerPort)
const eventClients = new Set<WebSocket>()
const eventScope = new EventScope()
const activeSnapshotLoads = new Map<string, number>()
let totalSnapshotLoads = 0
const liveSessionEvents = new Map<string, LiveSessionEvents>()
let piEventSequence = 0
const distDirectory = fileURLToPath(new URL('../dist/', import.meta.url))
const quotas = new QuotaService(manager)
const qwenLogin = new QwenLoginService()
const environment = new EnvironmentService(manager)
const workspaceSitePreviewPrefix = '/api/files/site/'
/**
 * Local HTML runs with scripts in an opaque-origin iframe. This policy keeps
 * every resource on the workspace-site route and blocks external network
 * requests, forms, frames and plugins. The `sandbox` directive also forces an
 * opaque origin on a direct top-level navigation to a served document. No CORS
 * header is sent, so no other origin can read these responses; the trade-off
 * is that fetch()/XHR inside a previewed page cannot read local assets either.
 */
const workspaceSitePreviewPolicy = 'default-src \'none\'; '
  + 'script-src \'self\' \'unsafe-inline\' \'unsafe-eval\' blob:; '
  + 'style-src \'self\' \'unsafe-inline\'; img-src \'self\' data: blob:; '
  + 'font-src \'self\' data:; media-src \'self\' blob:; '
  + 'connect-src \'self\'; worker-src \'self\' blob:; '
  + 'frame-src \'none\'; object-src \'none\'; form-action \'none\'; base-uri \'self\'; '
  + 'sandbox allow-scripts'

/** Decodes the workspace and requested relative path from the site-preview URL. */
function parseWorkspaceSitePath(pathname: string): { cwd: string; path: string } | null {
  if (!pathname.startsWith(workspaceSitePreviewPrefix)) return null
  const encoded = pathname.slice(workspaceSitePreviewPrefix.length)
  const separator = encoded.indexOf('/')
  if (separator <= 0 || separator === encoded.length - 1) return null
  try {
    return {
      cwd: decodeURIComponent(encoded.slice(0, separator)),
      path: encoded.slice(separator + 1).split('/').map(decodeURIComponent).join('/'),
    }
  } catch {
    return null
  }
}
const diagnostics = new DiagnosticsRecorder()
// The file has a single writer, so an instance on other ports names its own.
const appLog = new AppLog(
  process.env.PI_LIVECRAFT_APP_LOG
    ?? fileURLToPath(new URL('../pi-livecraft-app.log', import.meta.url)),
)
appLog.boot(process.pid)
operationLedger.setSink((anomaly) => appLog.operationAnomaly(anomaly))
operationLedger.setMeasurementSink((entry) => performanceRecorder.operation(entry))

/** Records one snapshot once in both bounded and persistent diagnostics. */
function recordSnapshot(stage: SnapshotStageMeasurement): void {
  diagnostics.snapshot(stage)
  performanceRecorder.count(`snapshot-${stage.mode}`)
  performanceRecorder.count(`snapshot-${stage.mode}-bytes`, stage.bytes)
  if (stage.totalMs >= slowSnapshotThresholdMs)
    appLog.slowSnapshot(
      stage,
      operationLedger.currentOrigin(),
    )
}
const metadata = new MetadataCache()
const basaltDetails = new BasaltDetailsService(manager, async (sessionId, name) => {
  // Shares the snapshot's cached command list, so a polling dialog adds no extra RPC.
  const commands = await metadata.load(
    `commands:${sessionId}`,
    async () => {
      const response = await piCommand(sessionId, { type: 'get_commands' })
      return isObject(response.data) && Array.isArray(response.data.commands)
        ? response.data.commands.filter(isObject)
        : []
    },
  )
  return commands.value.some((command) => command.name === name)
})
const library = new SessionLibrary()
const sessionImages = new SessionImageStore()
const histories = new SessionHistoryCache({ images: sessionImages })
/** Upper bound on workspaces one activity request scans; a repository never has more in practice. */
const MAX_ACTIVITY_WORKSPACES = 64
// Browser processes belong to Playwright CLI and survive observer/backend exit.
const browsers = new BrowserService()
const terminals = new TerminalService()
const providers = new ProviderService(manager, terminals)
const stability = new StabilityMonitor({
  sink: (kind, fields) => appLog.stability(kind, fields),
  sampleBrowsers: () => browsers.captureSamples(),
  sampleBrowserActivity: () => browsers.metrics.drain(),
  sampleTerminals: () => terminals.metrics.drain(),
  onSample: (window, viewerWork) => {
    appLog.flushAnomalies()
    const summary = performanceRecorder.sample(window, viewerWork)
    if (summary) appLog.performance(summary)
  },
})
stability.start()
process.once('exit', () => {
  appLog.shutdown('exit')
  terminals.killSync()
})
const managerRuntime = new ManagerRuntimeMonitor(manager, (status) => {
  broadcast({ kind: 'event', event: 'manager_status', sessionId: '', data: status })
})

manager.on('event', (event: ManagerEvent) => {
  if (event.event === 'operation_anomaly') {
    // Manager anomalies are persisted here, not broadcast: the app log has a single writer.
    const anomaly = parseOperationAnomaly(event.data)
    if (anomaly) appLog.operationAnomaly(anomaly, 'manager')
    return
  }
  quotas.receiveManagerEvent(event)
  // Details answer one HTTP request; broadcasting tens of kilobytes per poll would serve no tab.
  if (basaltDetails.receiveManagerEvent(event)) return
  environment.receiveManagerEvent(event)
  providers.receiveManagerEvent(event)
  if (event.event === 'session_exited' || event.event === 'session_reassigned') {
    metadata.dropSession(event.sessionId)
    histories.dropSession(event.sessionId)
    liveSessionEvents.delete(event.sessionId)
  }
  if (event.event === 'pi' && isObject(event.data)) {
    performanceRecorder.count('sse-pi-events')
    logProviderFailure(event.sessionId, event.data)
    const sequence = ++piEventSequence
    // Images travel as references: a tab downloads one only when it shows it.
    const data = externalizeImages(event.data, sessionImages)
    const live = liveSessionEvents.get(event.sessionId) ?? new LiveSessionEvents()
    liveSessionEvents.set(event.sessionId, live)
    live.receive(data, sequence)
    broadcast({ ...event, data, sequence }, (client) => eventScope.delivers(client, event))
    return
  }
  broadcast(event)
})
manager.on('retrying', (summary) => appLog.manager('retrying', summary))
manager.on('connected', (summary) => {
  appLog.manager('connected', summary)
  managerRuntime.connected()
  metadata.clear()
  histories.clear()
  broadcast({ kind: 'event', event: 'manager_connected', sessionId: '' })
  void quotas.restoreFromIdleSession()
  void environment.restoreFromIdleSession()
  // Sessions publish providers at start; a restarted backend asks one for the current report.
  void providers.refresh().catch(() => undefined)
})
manager.on('disconnected', () => {
  appLog.manager('disconnected')
  managerRuntime.disconnected()
  metadata.clear()
  histories.clear()
  broadcast({ kind: 'event', event: 'manager_disconnected', sessionId: '' })
})
managerRuntime.start()
manager.start()

// Default signal death skips 'exit' handlers, so clean stops must write their marker
// here; afterwards 'unknown' really means an abnormal end (SIGKILL, OOM, hard crash).
let stopping = false
const stopForSignal = (): void => {
  if (stopping) return
  stopping = true
  appLog.shutdown('exit')
  void closeSocketsCleanly(500).finally(() => process.exit(0))
}
process.on('SIGINT', stopForSignal)
process.on('SIGTERM', stopForSignal)

// Logging the fault keeps the terminal stack trace and the crash-restart behavior
// unchanged; the marker lets the next boot report the run as ended abruptly.
process.on('uncaughtException', (error: unknown) => {
  appLog.uncaught('uncaughtException', error)
  appLog.shutdown('crash')
  throw error
})
process.on('unhandledRejection', (reason: unknown) => {
  appLog.uncaught('unhandledRejection', reason)
})

const server = createServer((request, response) => {
  const pathname = new URL(request.url ?? '/', `http://${host}`).pathname
  let ok = true
  const operations = operationLedger.openRequest(
    // Every image has a path of its own; one template keeps the route counters bounded.
    operationRouteTemplate(pathname.startsWith('/api/images/') ? '/api/images/:hash' : pathname),
    request.headers[requestCauseHeader],
    request.headers[requestIdHeader],
  )
  void operationLedger
    .runInRequest(operations, () => route(request, response))
    .catch((error) => {
      ok = false
      const status = error instanceof HttpError ? error.status : 500
      // The request context already holds the route template: fixed routes such as
      // `sessions/recent` stay whole instead of being masked as `sessions/:id`.
      diagnostics.error(operations.route)
      // 4xx is user-visible validation, not instability (for example input forwarded while
      // an observed browser disconnects); only server failures reach the persistent log.
      if (status >= 500)
        appLog.requestError(operations.route, status, {
          requestId: operations.requestId,
          cause: operations.cause,
          method: request.method,
          durationMs: Math.round(performance.now() - operations.startedAt),
          error,
        })
      if (!response.headersSent) sendJson(response, status, { error: errorMessage(error) })
      else response.end()
    })
    .finally(() => {
      operationLedger.closeRequest(operations)
      // Handler latency, not socket transfer time. Streams and static assets are not reads.
      if (pathname.startsWith('/api/')) {
        performanceRecorder.request(
          response.statusCode === 404 ? 'not-found' : operations.route,
          operations.cause,
          performance.now() - operations.startedAt,
          ok && response.statusCode < 400,
        )
      }
    })
})

/** Viewer sockets: binary frames and ordered input for the browser pane. */
const viewerSockets = new WebSocketServer({
  noServer: true,
  perMessageDeflate: false,
  maxPayload: 64 * 1024,
})
/** Terminal viewer sockets: ordered lossless output, input, and resize. */
const terminalSockets = new WebSocketServer({
  noServer: true,
  perMessageDeflate: false,
  maxPayload: 64 * 1024,
})
/** One manager event stream per tab. A WebSocket, so it holds no HTTP/1.1 connection. */
const eventSockets = new WebSocketServer({
  noServer: true,
  perMessageDeflate: false,
  maxPayload: 16 * 1024,
})

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url ?? '/', `http://${host}`)
  const rejection = requestGuard.upgradeViolation({
    host: request.headers.host,
    origin: headerValue(request.headers.origin),
  })
  const browserMatch = url.pathname.match(
    /^\/api\/browser\/sessions\/([^/]+)\/tabs\/([^/]+)\/socket$/,
  )
  const terminalMatch = url.pathname.match(/^\/api\/terminal\/instances\/([^/]+)\/socket$/)
  const eventsStream = url.pathname === '/api/events'
  if (rejection || (!browserMatch && !terminalMatch && !eventsStream)) {
    if (url.pathname.endsWith('/socket')) appLog.requestError('socket', 403)
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    socket.destroy()
    return
  }
  if (eventsStream) {
    eventSockets.handleUpgrade(request, socket, head, (ws) => {
      diagnostics.sseOpen()
      appLog.sseOpen()
      attachEventStream(ws)
    })
    return
  }
  void (async () => {
    try {
      const workspacePath = await resolveBrowserWorkspace(url.searchParams.get('workspacePath'))
      if (browserMatch) {
        const browserId = parseBrowserId(decodeURIComponent(browserMatch[1] ?? ''))
        if (!browserId) throw new HttpError(400, 'A valid browser ID is required')
        const pageId = parseBrowserId(decodeURIComponent(browserMatch[2] ?? ''))
        if (!pageId) throw new HttpError(400, 'A valid tab ID is required')
        const browserSession = await browsers.session(workspacePath, browserId, pageId)
        viewerSockets.handleUpgrade(request, socket, head, (ws) => {
          stability.trackStream('browser-socket', ws)
          attachViewerSocket(ws, browserSession)
        })
        return
      }
      const terminalId = parseTerminalId(decodeURIComponent(terminalMatch![1] ?? ''))
      if (!terminalId) throw new HttpError(400, 'A valid terminal ID is required')
      const terminalSession = terminals.session(workspacePath, terminalId)
      if (!terminalSession) throw new HttpError(429, 'Too many terminal sessions')
      terminalSockets.handleUpgrade(request, socket, head, (ws) => {
        stability.trackStream('terminal', ws)
        attachTerminalSocket(ws, terminalSession, {
          lastEventId: parseSseLastEventId(url.searchParams.get('lastEventId')),
        })
      })
    } catch (error) {
      const status = error instanceof HttpError && error.status === 429 ? 429 : 403
      const reason = status === 429 ? '429 Too Many Requests' : '403 Forbidden'
      appLog.requestError('socket', status)
      socket.write(`HTTP/1.1 ${reason}\r\nConnection: close\r\n\r\n`)
      socket.destroy()
    }
  })()
})

server.listen(port, host, () => {
  console.log(`Pi backend listening on http://${host}:${port}`)
  console.log(`Request guard origins: ${requestGuard.allowedOrigins.join(', ')}`)
})

/** Centralizes HTTP routing so validation and responses remain consistent across endpoints. */
async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const method = request.method ?? 'GET'
  const url = new URL(request.url ?? '/', `http://${host}`)
  if (url.pathname.startsWith('/api/')) {
    const rejection = requestGuard.violation({
      method,
      host: request.headers.host,
      origin: headerValue(request.headers.origin),
      secFetchSite: headerValue(request.headers['sec-fetch-site']),
    })
    if (rejection) {
      appLog.requestError(operationRouteTemplate(url.pathname), rejection.status)
      throw new HttpError(rejection.status, rejection.error)
    }
  }

  if (method === 'GET' && url.pathname === '/api/diagnostics') {
    diagnostics.request('diagnostics')
    sendJson(
      response,
      200,
      diagnostics.snapshotState(await readManagerOperations(), stability.snapshotState()),
    )
    return
  }

  if (method === 'GET' && url.pathname === '/api/pi-processes') {
    diagnostics.request('pi-processes')
    sendJson(response, 200, await readPiProcessSnapshot())
    return
  }

  if (method === 'GET' && url.pathname === '/api/agent-processes') {
    diagnostics.request('agent-processes')
    sendJson(response, 200, await readAgentProcessScan())
    return
  }

  if (method === 'POST' && url.pathname === '/api/agent-processes/kill') {
    diagnostics.request('agent-processes-kill')
    const body = await readJsonBody(request)
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
    if (
      sessionId === undefined
      && (!Number.isSafeInteger(body.pid) || (body.pid as number) <= 1
        || !Number.isSafeInteger(body.startTicks) || (body.startTicks as number) < 0)
    ) {
      throw new HttpError(400, 'A process id and its kernel start time are required')
    }
    if (sessionId !== undefined && !/^[A-Za-z0-9-]{1,64}$/.test(sessionId)) {
      throw new HttpError(400, 'A session id names the session whose processes are ended')
    }
    // Manager and supervisor are found the same way the Pi process panel finds them.
    const livecraft = await scanLivecraftProcesses()
    const protection = {
      selfPid: process.pid,
      runtimePids: livecraft
        .processes
        .filter((record) => record.role === 'manager' || record.role === 'supervisor')
        .map((record) => record.pid),
    }
    const outcome = sessionId === undefined
      ? await killAgentProcessTree(
        { pid: body.pid as number, startTicks: body.startTicks as number },
        protection,
      )
      // Live Pi pids come from the manager, because a Pi process is itself a scope member.
      : await killSessionProcesses({ sessionId }, { ...protection, piPids: await livePiPids() })
    if (!outcome.ok) throw new HttpError(outcome.status, outcome.error)
    sendJson(response, 200, outcome.result)
    return
  }

  if (method === 'POST' && url.pathname === '/api/client-log') {
    diagnostics.request('client-log')
    const body = await readJsonBody(request)
    if (!isClientLogBody(body))
      throw new HttpError(400, 'Client log needs a known source and a message')
    sendJson(response, 202, { logged: appLog.client(body) })
    return
  }

  if (method === 'GET' && url.pathname === '/api/health') {
    sendJson(response, manager.connected ? 200 : 503, {
      ok: true,
      managerConnected: manager.connected,
    })
    return
  }

  if (method === 'POST' && url.pathname === '/api/manager/restart') {
    await readJsonBody(request)
    try {
      await managerRuntime.restart()
    } catch (error) {
      throw new HttpError(manager.connected ? 409 : 503, errorMessage(error))
    }
    sendJson(response, 202, { accepted: true })
    return
  }

  const imageMatch = method === 'GET' ? url.pathname.match(/^\/api\/images\/([0-9a-f]{64})$/) : null
  if (imageMatch) {
    diagnostics.request('images')
    const image = sessionImages.get(imageMatch[1]!)
    if (!image) throw new HttpError(404, 'Image not available until its conversation is read again')
    response.writeHead(200, {
      'Content-Type': image.mimeType,
      'Content-Length': image.bytes.length,
      // A reference names its content, so a browser may keep the response for good.
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    })
    response.end(image.bytes)
    return
  }

  if (method === 'GET' && url.pathname === '/api/pi/compaction-prompts') {
    diagnostics.request('pi-compaction-prompts')
    sendJson(response, 200, readPiCompactionPrompts())
    return
  }

  const compactionInputMatch = method === 'GET'
    ? url.pathname.match(/^\/api\/sessions\/([^/]+)\/compaction-inputs\/([^/]+)$/)
    : null
  if (compactionInputMatch) {
    diagnostics.request('compaction-input')
    const state = await piCommand(decodeURIComponent(compactionInputMatch[1]!), {
      type: 'get_state',
    })
    const sessionFile = isObject(state.data) ? state.data.sessionFile : undefined
    if (typeof sessionFile !== 'string' || !sessionFile)
      throw new HttpError(404, 'This session has no session file')
    const read = await readCompactionInput(
      sessionFile,
      decodeURIComponent(compactionInputMatch[2]!),
    )
    if (read.status === 'ok') {
      sendJson(response, 200, read.capture)
      return
    }
    if (read.status === 'invalid-run') throw new HttpError(400, 'Invalid compaction run id')
    throw new HttpError(
      read.status === 'missing' ? 404 : 422,
      read.status === 'missing'
        ? 'The captured compaction input no longer exists'
        : read.status === 'too-large'
        ? 'The captured compaction input is too large to load'
        : 'The captured compaction input could not be read',
    )
  }

  if (url.pathname.startsWith('/api/session-library')) {
    response.setHeader('Cache-Control', 'no-store')
    if (method === 'GET' && url.pathname === '/api/session-library') {
      sendJson(response, 200, await library.catalog())
      return
    }
    if (method === 'POST' && url.pathname === '/api/session-library/search') {
      const b = await readJsonBody(request)
      if (
        typeof b.text !== 'string' || !b.text.trim() || b.text.includes('\0') || b.text.length > 512
        || !(b
              .folder === null || typeof b.folder === 'string' && b.folder.length <= 8192)
        || typeof b.page !== 'number' || !Number.isSafeInteger(b.page) || b.page < 0
        || b.page > 1_000_000
      ) throw new HttpError(400, 'Invalid search')
      sendJson(
        response,
        200,
        await library.run({ op: 'search', text: b.text, folder: b.folder, page: b.page }),
      )
      return
    }
    const key = /^\/api\/session-library\/sessions\/([a-f0-9]{64})$/.exec(url.pathname)?.[1]
    if (method === 'GET' && key) {
      try {
        await sendSnapshotJson(
          request,
          response,
          externalizeImages(await library.run({ op: 'read', key }), sessionImages),
        )
      } catch (error) {
        if (!(error instanceof SessionLibraryError)) throw error
        throw new HttpError(
          error.code === 'missing' ? 404 : error.code === 'changed' ? 409 : 422,
          error.message,
        )
      }
      return
    }
    throw new HttpError(404, 'Unknown library route')
  }
  if (method === 'GET' && url.pathname === '/api/sessions') {
    diagnostics.request('sessions')
    sendJson(response, 200, await manager.request({ action: 'list' }))
    return
  }

  if (method === 'GET' && url.pathname === '/api/quotas') {
    diagnostics.request('quotas')
    sendJson(response, 200, await quotas.snapshot())
    return
  }

  if (method === 'POST' && url.pathname === '/api/basalt/details') {
    const body = await readJsonBody(request)
    if (typeof body.sessionId !== 'string' || !body.sessionId)
      throw new HttpError(409, 'An open Pi session is required to read Basalt details.')
    try {
      sendJson(response, 200, await basaltDetails.read(body.sessionId, body.log === true))
    } catch (error) {
      if (error instanceof BasaltUnavailableError) throw new HttpError(409, error.message)
      throw error
    }
    return
  }

  if (method === 'POST' && url.pathname === '/api/quotas/refresh') {
    const body = await readJsonBody(request)
    if (typeof body.sessionId !== 'string' || !body.sessionId)
      throw new HttpError(409, 'An open Pi session is required to refresh quotas.')
    sendJson(response, 200, await quotas.refresh(body.sessionId, body.automatic === true))
    return
  }

  if (method === 'POST' && url.pathname === '/api/quotas/autostart') {
    const body = await readJsonBody(request)
    if (typeof body.enabled !== 'boolean')
      throw new HttpError(400, 'Quota autostart enabled must be true or false.')
    sendJson(response, 200, await quotas.setAutostart(body.enabled))
    return
  }

  if (method === 'POST' && url.pathname === '/api/quotas/reset') {
    const body = await readJsonBody(request)
    if (typeof body.sessionId !== 'string' || !body.sessionId)
      throw new HttpError(409, 'An open Pi session is required to redeem a reset.')
    const target = body.target === 'glm-five-hour' || body.target === 'glm-week'
      ? body.target
      : 'openai'
    sendJson(response, 200, await quotas.reset(body.sessionId, target))
    return
  }

  if (method === 'POST' && url.pathname === '/api/quotas/qwen/login') {
    const body = await readJsonBody(request)
    // `reset` abandons a run still waiting on the browser and starts a fresh one.
    // The service resolves once the CLI has printed its login URL.
    sendJson(response, 200, await qwenLogin.start(body.reset === true))
    return
  }

  if (method === 'GET' && url.pathname === '/api/quotas/qwen/login') {
    sendJson(response, 200, qwenLogin.status())
    return
  }

  if (method === 'GET' && url.pathname === '/api/environment') {
    diagnostics.request('environment')
    const sessionId = url.searchParams.get('sessionId')
    if (!sessionId) throw new HttpError(400, 'A session identifier is required.')
    sendJson(response, 200, await environment.snapshot(sessionId))
    return
  }

  if (method === 'POST' && url.pathname === '/api/environment/refresh') {
    const body = await readJsonBody(request)
    if (typeof body.sessionId !== 'string' || !body.sessionId)
      throw new HttpError(409, 'An open Pi session is required to refresh the environment.')
    sendJson(response, 200, await environment.refresh(body.sessionId))
    return
  }

  if (method === 'POST' && url.pathname === '/api/environment/tools') {
    const body = await readJsonBody(request)
    const tool = typeof body.tool === 'string' ? body.tool.trim() : ''
    if (
      typeof body.sessionId !== 'string' || !body.sessionId
      || !tool || tool.length > 120 || typeof body.active !== 'boolean'
    ) throw new HttpError(400, 'A session, tool name, and active state are required.')
    sendJson(response, 200, await environment.setToolActive(body.sessionId, tool, body.active))
    return
  }

  if (method === 'POST' && url.pathname === '/api/pi-extension-catalog') {
    const body = await readJsonBody(request)
    const workspaces = catalogWorkspacePaths(body.workspaces)
    if (!workspaces) throw new HttpError(400, 'Expected up to 64 absolute workspace paths.')
    sendJson(response, 200, await readExtensionCatalog(workspaces))
    return
  }

  if (method === 'GET' && url.pathname === '/api/pi-extension-catalog/details') {
    const path = url.searchParams.get('path')
    if (!path || path.length > 1000) throw new HttpError(400, 'An extension path is required.')
    sendJson(response, 200, environment.lastObservedExtension(path))
    return
  }

  if (method === 'GET' && url.pathname === '/api/providers') {
    sendJson(response, 200, await providers.snapshot())
    return
  }

  if (method === 'POST' && url.pathname === '/api/providers/refresh') {
    const body = await readJsonBody(request)
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
    sendJson(response, 200, await providers.refresh(sessionId))
    return
  }

  if (method === 'POST' && url.pathname === '/api/providers/logout') {
    const body = await readJsonBody(request)
    if (!isProviderId(body.provider)) throw new HttpError(400, 'A valid provider is required.')
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
    sendJson(response, 200, await providers.logout(body.provider, sessionId))
    return
  }

  if (method === 'POST' && url.pathname === '/api/providers/login') {
    const body = await readJsonBody(request)
    if (!isProviderId(body.provider)) throw new HttpError(400, 'A valid provider is required.')
    const workspacePath = await resolveBrowserWorkspace(body.workspacePath)
    const terminal = await providers.login(workspacePath, body.provider)
    if (!terminal) throw new HttpError(429, 'Too many terminal sessions for this workspace')
    sendJson(response, 200, terminal)
    return
  }

  if (method === 'GET' && url.pathname === '/api/extension-settings') {
    try {
      sendJson(response, 200, await readExtensionSettings())
    } catch (error) {
      if (error instanceof ExtensionSettingsError) throw new HttpError(409, error.message)
      throw error
    }
    return
  }

  if (method === 'POST' && url.pathname === '/api/extension-settings') {
    const body = await readJsonBody(request)
    if (typeof body.extension !== 'string' || typeof body.id !== 'string')
      throw new HttpError(400, 'Extension and setting identifiers are required')
    try {
      sendJson(response, 200, await updateExtensionSetting(body.extension, body.id, body.value))
    } catch (error) {
      if (error instanceof ExtensionSettingsError) throw new HttpError(400, error.message)
      throw error
    }
    return
  }

  if (method === 'GET' && url.pathname === '/api/pi-settings') {
    const cwdParam = url.searchParams.get('cwd')
    const cwd = cwdParam ? await resolveWorkingDirectory(cwdParam) : undefined
    try {
      sendJson(response, 200, await readPiSettings(cwd))
    } catch (error) {
      if (error instanceof PiSettingsError) throw new HttpError(409, error.message)
      throw error
    }
    return
  }

  if (method === 'POST' && url.pathname === '/api/pi-settings') {
    const body = await readJsonBody(request)
    if (body.scope !== 'global' && body.scope !== 'project')
      throw new HttpError(400, 'A settings scope of “global” or “project” is required')
    if (typeof body.id !== 'string') throw new HttpError(400, 'A setting identifier is required')
    const cwd = typeof body.cwd === 'string' && body.cwd
      ? await resolveWorkingDirectory(body.cwd)
      : undefined
    try {
      sendJson(response, 200, await updatePiSetting(body.scope, cwd, body.id, body.value))
    } catch (error) {
      if (error instanceof PiSettingsError) throw new HttpError(400, error.message)
      throw error
    }
    return
  }

  if (method === 'PUT' && url.pathname === '/api/pi-settings/document') {
    const body = await readJsonBody(request)
    if (body.scope !== 'global' && body.scope !== 'project')
      throw new HttpError(400, 'A settings scope of “global” or “project” is required')
    if (typeof body.text !== 'string') throw new HttpError(400, 'Document text is required')
    const cwd = typeof body.cwd === 'string' && body.cwd
      ? await resolveWorkingDirectory(body.cwd)
      : undefined
    try {
      sendJson(response, 200, await savePiSettingsDocument(body.scope, cwd, body.text))
    } catch (error) {
      if (error instanceof PiSettingsError) throw new HttpError(400, error.message)
      throw error
    }
    return
  }

  if (method === 'GET' && url.pathname === '/api/sessions/recent') {
    diagnostics.request('sessions/recent')
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '~/.pi')
    sendJson(response, 200, await listRecentPiSessions(cwd))
    return
  }

  if (method === 'POST' && url.pathname === '/api/sessions/resolve') {
    const body = await readJsonBody(request)
    if (!Array.isArray(body.paths)) throw new HttpError(400, 'Session paths are required')
    const paths = body.paths.filter((path: unknown): path is string =>
      typeof path === 'string' && path.length > 0
    )
    sendJson(response, 200, await resolvePiSessions(paths))
    return
  }

  if (method === 'POST' && url.pathname === '/api/sessions/activity') {
    const body = await readJsonBody(request)
    if (!Array.isArray(body.workspaces)) throw new HttpError(400, 'Workspace paths are required')
    const requested = body
      .workspaces
      .filter((path: unknown): path is string => typeof path === 'string' && path.length > 0)
      .slice(0, MAX_ACTIVITY_WORKSPACES)
    // Each entry answers for the path the client sent, so its own workspace keys always match
    // the result even when `realpath` differs. A worktree that disappeared since discovery
    // reports no activity instead of failing the whole batch.
    const resolved = await Promise.all(requested.map(async (path) => {
      try {
        return { path, cwd: await resolveWorkingDirectory(path) }
      } catch {
        return { path, cwd: null }
      }
    }))
    sendJson(
      response,
      200,
      await Promise.all(resolved.map(async ({ path, cwd }) => ({
        path,
        lastActivityAt: cwd === null ? 0 : await latestPiSessionActivity(cwd),
      }))),
    )
    return
  }

  if (method === 'GET' && url.pathname === '/api/directories') {
    const path = url.searchParams.get('path') ?? '~/.pi'
    const purpose = url.searchParams.get('project')
    const listing = await listDirectories(path)
    if (purpose === 'add' || purpose === 'parent') {
      const home = await realpath(expandHomePath('~')).catch(() => '')
      const result: ProjectDirectoryListing = {
        ...listing,
        breadcrumbs: projectBreadcrumbs(listing.path, home),
        gitRoot: purpose === 'add' ? await getGitWorktreeRoot(listing.path) : null,
      }
      sendJson(response, 200, result)
    } else sendJson(response, 200, listing)
    return
  }

  if (method === 'GET' && url.pathname === '/api/projects/folder') {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '')
    sendJson(response, 200, folderProject(cwd))
    return
  }

  if (method === 'POST' && url.pathname === '/api/projects') {
    const { name, parentPath, mode, repositoryUrl } = await readJsonBody(request)
    if (typeof name !== 'string' || typeof parentPath !== 'string') {
      throw new HttpError(400, 'Project name and parent folder are required.')
    }
    const parent = await resolveWorkingDirectory(parentPath)
    try {
      const fields = { name, parentPath: parent }
      if (mode === 'clone' && typeof repositoryUrl === 'string') {
        sendJson(response, 201, await createProject({ ...fields, mode, repositoryUrl }))
      } else if (mode === 'init' || mode === 'folder') {
        sendJson(response, 201, await createProject({ ...fields, mode }))
      } else throw new HttpError(400, 'Choose a Git option and provide a source when cloning.')
    } catch (error) {
      if (error instanceof ProjectCreationError) {
        throw new HttpError(error.conflict ? 409 : 400, error.message)
      }
      throw error
    }
    return
  }

  if (method === 'POST' && url.pathname === '/api/explorer') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string') throw new HttpError(400, 'Working directory is required')
    await openPath(await resolveWorkingDirectory(body.cwd))
    sendJson(response, 200, {})
    return
  }

  if (method === 'GET' && url.pathname === '/api/git') {
    diagnostics.request('git')
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '~/.pi')
    sendJson(response, 200, await getGitSnapshot(cwd))
    return
  }

  if (method === 'GET' && url.pathname === '/api/git/project') {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '~/.pi')
    const project = await getGitProject(cwd)
    if (!project) throw new HttpError(400, 'Choose a directory inside a Git repository.')
    sendJson(response, 200, project)
    return
  }

  if (method === 'GET' && url.pathname === '/api/git/commit-files') {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '~/.pi')
    const hash = url.searchParams.get('hash')
    if (!hash || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(hash))
      throw new HttpError(400, 'A full commit hash is required')
    sendJson(response, 200, await getGitCommitFiles(cwd, hash))
    return
  }

  if (method === 'GET' && url.pathname === '/api/git/outgoing') {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '~/.pi')
    sendJson(response, 200, await getGitOutgoingChanges(cwd))
    return
  }

  if (method === 'GET' && url.pathname === '/api/git/outgoing/diff') {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '~/.pi')
    const path = url.searchParams.get('path')
    if (!path) throw new HttpError(400, 'File path is required')
    sendJson(response, 200, await getGitOutgoingFileDiff(cwd, path))
    return
  }

  if (method === 'GET' && url.pathname === '/api/git/diff') {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '~/.pi')
    const path = url.searchParams.get('path')
    if (!path) throw new HttpError(400, 'File path is required')
    sendJson(
      response,
      200,
      await getGitFileDiff(cwd, path, url.searchParams.get('commit') ?? undefined),
    )
    return
  }

  if (method === 'GET' && url.pathname === '/api/files/list') {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '~/.pi')
    try {
      sendJson(response, 200, await listWorkspaceFiles(cwd, url.searchParams.get('path') ?? ''))
    } catch (error) {
      if (error instanceof WorkspaceFileError) throw new HttpError(error.status, error.message)
      throw error
    }
    return
  }

  if (method === 'GET' && url.pathname.startsWith(workspaceSitePreviewPrefix)) {
    const sitePath = parseWorkspaceSitePath(url.pathname)
    if (!sitePath) throw new HttpError(400, 'Invalid site preview path')
    try {
      const cwd = await resolveWorkingDirectory(sitePath.cwd)
      const file = await readWorkspaceSiteFile(cwd, sitePath.path)
      response.writeHead(200, {
        'Content-Type': file.mimeType,
        'Content-Length': file.bytes.length,
        'Cache-Control': 'no-store',
        'Content-Security-Policy': workspaceSitePreviewPolicy,
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      })
      response.end(file.bytes)
    } catch (error) {
      if (error instanceof WorkspaceFileError) throw new HttpError(error.status, error.message)
      throw error
    }
    return
  }

  if (method === 'GET' && url.pathname === '/api/plans') {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '~/.pi')
    const path = url.searchParams.get('path')
    if (!path) throw new HttpError(400, 'Folder path is required')
    sendJson(response, 200, await getPlan(cwd, path))
    return
  }

  if (method === 'GET' && (url.pathname === '/api/files' || url.pathname === '/api/files/path')) {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '~/.pi')
    const path = url.searchParams.get('path')
    if (!path) throw new HttpError(400, 'File path is required')
    try {
      const file = await readWorkspaceFile(cwd, path)
      sendJson(
        response,
        200,
        url.pathname === '/api/files'
          ? file
          : { absolutePath: file.path, path: await externalWorkspacePath(file.path) },
      )
    } catch (error) {
      if (error instanceof WorkspaceFileError) throw new HttpError(error.status, error.message)
      throw error
    }
    return
  }

  if (method === 'GET' && url.pathname === '/api/files/raw') {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '~/.pi')
    const path = url.searchParams.get('path')
    if (!path) throw new HttpError(400, 'File path is required')
    try {
      const file = await readWorkspaceRawFile(cwd, path)
      const filename = encodeURIComponent(file.path.split(/[\\/]/).at(-1) ?? 'file')
      response.writeHead(200, {
        'Content-Type': file.mimeType,
        'Content-Length': file.bytes.length,
        'Content-Disposition': `inline; filename*=UTF-8''${filename}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      response.end(file.bytes)
    } catch (error) {
      if (error instanceof WorkspaceFileError) throw new HttpError(error.status, error.message)
      throw error
    }
    return
  }

  if (method === 'GET' && url.pathname === '/api/files/diagram') {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '~/.pi')
    const path = url.searchParams.get('path')
    if (!path) throw new HttpError(400, 'File path is required')
    try {
      sendJson(response, 200, await renderWorkspaceDiagram(cwd, path))
    } catch (error) {
      if (error instanceof WorkspaceFileError || error instanceof DiagramRenderError)
        throw new HttpError(error.status, error.message)
      throw error
    }
    return
  }

  if (method === 'GET' && url.pathname === '/api/atlas/status') {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '')
    sendJson(response, 200, await readAtlasStatus(cwd))
    return
  }

  if (method === 'GET' && url.pathname === '/api/atlas/file') {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '')
    try {
      const file = await readAtlasFile(cwd, url.searchParams.get('name'))
      response.writeHead(200, {
        'Content-Type': atlasContentType(file.name),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      response.end(file.text)
    } catch (error) {
      if (error instanceof AtlasFileError) throw new HttpError(error.status, error.message)
      throw error
    }
    return
  }

  if (method === 'POST' && url.pathname === '/api/files/open') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string') throw new HttpError(400, 'Working directory is required')
    if (typeof body.path !== 'string' || !body.path)
      throw new HttpError(400, 'File path is required')
    try {
      const cwd = await resolveWorkingDirectory(body.cwd)
      await openPath(await resolveWorkspaceFilePath(cwd, body.path, true))
      sendJson(response, 200, {})
    } catch (error) {
      if (error instanceof WorkspaceFileError) throw new HttpError(error.status, error.message)
      throw error
    }
    return
  }

  if (method === 'GET' && url.pathname === '/api/vscode/titlebar-color') {
    const cwd = await resolveWorkingDirectory(url.searchParams.get('cwd') ?? '~/.pi')
    sendJson(response, 200, { color: await readWorkspaceTitleBarColor(cwd) })
    return
  }

  if (method === 'POST' && url.pathname === '/api/vscode') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string') throw new HttpError(400, 'Working directory is required')
    if (
      typeof body.projectName !== 'string' || typeof body.workspaceName !== 'string'
      || typeof body.color !== 'string' || typeof body.isMainWorktree !== 'boolean'
    ) throw new HttpError(400, 'VS Code workspace identity is required')
    try {
      await openVSCodeApplication(await resolveWorkingDirectory(body.cwd), {
        projectName: body.projectName,
        workspaceName: body.workspaceName,
        color: body.color,
        isMainWorktree: body.isMainWorktree,
      })
      sendJson(response, 200, { ok: true })
    } catch (error) {
      if (error instanceof VSCodeSettingsError) throw new HttpError(400, error.message)
      throw error
    }
    return
  }

  if (method === 'POST' && url.pathname === '/api/terminal') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string') throw new HttpError(400, 'Working directory is required')
    const template = typeof body.template === 'string' && body.template.trim()
      ? body.template
      : undefined
    if (template !== undefined && template.length > 2000)
      throw new HttpError(400, 'Terminal command template is too long')
    try {
      await openTerminalApplication(await resolveWorkingDirectory(body.cwd), template)
      sendJson(response, 200, { ok: true })
    } catch (error) {
      if (error instanceof TerminalTemplateError) throw new HttpError(400, error.message)
      throw error
    }
    return
  }

  if (method === 'POST' && url.pathname === '/api/git/commit') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string') throw new HttpError(400, 'Working directory is required')
    const cwd = await resolveWorkingDirectory(body.cwd)
    const message = typeof body.message === 'string' ? body.message : ''
    await commitChanges(cwd, message)
    sendJson(response, 200, { ok: true })
    return
  }

  if (method === 'POST' && url.pathname === '/api/git/pull') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string') throw new HttpError(400, 'Working directory is required')
    await pullCommits(await resolveWorkingDirectory(body.cwd))
    sendJson(response, 200, { ok: true })
    return
  }

  if (method === 'POST' && url.pathname === '/api/git/push') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string') throw new HttpError(400, 'Working directory is required')
    const cwd = await resolveWorkingDirectory(body.cwd)
    sendJson(response, 200, await pushCommits(cwd))
    return
  }

  if (method === 'POST' && url.pathname === '/api/git/discard') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string') throw new HttpError(400, 'Working directory is required')
    const cwd = await resolveWorkingDirectory(body.cwd)
    if (typeof body.path === 'string') await discardFileChanges(cwd, body.path)
    else await discardChanges(cwd)
    sendJson(response, 200, { ok: true })
    return
  }

  if (method === 'POST' && url.pathname === '/api/git/reset') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string' || typeof body.hash !== 'string')
      throw new HttpError(400, 'Working directory and commit hash are required')
    const cwd = await resolveWorkingDirectory(body.cwd)
    sendJson(response, 200, await resetGitCommit(cwd, body.hash))
    return
  }

  if (method === 'POST' && url.pathname === '/api/git/revert') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string' || typeof body.hash !== 'string')
      throw new HttpError(400, 'Working directory and commit hash are required')
    const cwd = await resolveWorkingDirectory(body.cwd)
    sendJson(response, 200, await revertGitCommit(cwd, body.hash))
    return
  }

  if (method === 'POST' && url.pathname === '/api/git/worktree/delete') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string' || typeof body.worktreePath !== 'string')
      throw new HttpError(400, 'Working directory and worktree path are required')
    const cwd = await resolveWorkingDirectory(body.cwd)
    const worktreePath = await resolveWorkingDirectory(body.worktreePath)
    sendJson(response, 200, await deleteWorktree(cwd, worktreePath))
    return
  }

  if (method === 'POST' && url.pathname === '/api/git/worktree/create') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string' || typeof body.branch !== 'string')
      throw new HttpError(400, 'Working directory and branch name are required')
    const cwd = await resolveWorkingDirectory(body.cwd)
    sendJson(response, 200, await createWorktree(cwd, body.branch))
    return
  }

  if (method === 'POST' && url.pathname === '/api/prompts') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string') throw new HttpError(400, 'Working directory is required')
    if (body.scope !== 'project' && body.scope !== 'global')
      throw new HttpError(400, 'Prompt scope must be project or global')
    if (typeof body.name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(body.name))
      throw new HttpError(
        400,
        'Prompt name must use 1–80 letters, numbers, hyphens, or underscores',
      )
    if (typeof body.content !== 'string' || !body.content.trim() || body.content.length > 100_000)
      throw new HttpError(400, 'Prompt content must contain between 1 and 100,000 characters')
    try {
      const cwd = await resolveWorkingDirectory(body.cwd)
      const saved = await savePromptTemplate(cwd, body.scope, body.name, body.content)
      metadata.invalidatePrefix('templates:')
      sendJson(response, 201, saved)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new HttpError(409, `Prompt “${body.name}” already exists in this location`)
      throw error
    }
    return
  }

  if (method === 'POST' && url.pathname === '/api/sessions/rename') {
    const body = await readJsonBody(request)
    if (typeof body.cwd !== 'string' || typeof body.sessionPath !== 'string') {
      throw new HttpError(400, 'Working directory and session path are required')
    }
    if (
      typeof body.name !== 'string' || !body.name.trim() || body.name.length > 120
      || /[\r\n]/.test(body.name)
    ) throw new HttpError(400, 'Session name must contain between 1 and 120 characters')
    const cwd = await resolveWorkingDirectory(body.cwd)
    const session = await loadPiSession(body.sessionPath)
    if (session.cwd !== cwd)
      throw new HttpError(400, 'Pi session does not belong to this working directory')
    await manager.request({
      action: 'rename',
      cwd,
      name: body.name.trim(),
      sessionPath: session.sessionPath,
    })
    sendJson(response, 200, { name: body.name.trim() })
    return
  }

  if (method === 'POST' && url.pathname === '/api/sessions/move') {
    const body = await readJsonBody(request)
    if (typeof body.sessionPath !== 'string' || typeof body.targetCwd !== 'string')
      throw new HttpError(400, 'Session path and target worktree are required')
    const session = await loadPiSession(body.sessionPath)
    const targetCwd = await resolveWorkingDirectory(body.targetCwd)
    if (session.cwd === targetCwd)
      throw new HttpError(400, 'Session already belongs to this worktree')
    const moved = await manager.request({
      action: 'move',
      sessionPath: session.sessionPath,
      targetCwd,
    })
    sendJson(response, 200, moved)
    return
  }

  if (method === 'POST' && url.pathname === '/api/sessions') {
    const body = await readJsonBody(request)
    const cwd = await resolveWorkingDirectory(typeof body.cwd === 'string' ? body.cwd : '~/.pi')
    if (typeof body.sessionPath === 'string') {
      const session = await loadPiSession(body.sessionPath)
      if (session.cwd !== cwd)
        throw new HttpError(400, 'Pi session does not belong to this working directory')
      sendJson(
        response,
        201,
        await manager.request({
          action: 'open',
          cwd,
          name: session.name,
          sessionPath: session.sessionPath,
        }),
      )
      return
    }
    const session = await manager.request({ action: 'create', cwd })
    sendJson(response, 201, session)
    return
  }

  const closeMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/close$/)
  if (method === 'POST' && closeMatch) {
    await readJsonBody(request)
    await manager.request({
      action: 'close',
      sessionId: decodeURIComponent(closeMatch[1]),
    })
    sendJson(response, 200, { closed: true })
    return
  }

  const reloadMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/reload$/)
  if (method === 'POST' && reloadMatch) {
    await readJsonBody(request)
    sendJson(
      response,
      200,
      await manager.request({
        action: 'reload',
        sessionId: decodeURIComponent(reloadMatch[1]),
      }),
    )
    return
  }

  const snapshotMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/snapshot$/)
  if (method === 'GET' && snapshotMatch) {
    const sessionId = decodeURIComponent(snapshotMatch[1])
    const since = url.searchParams.get('since') ?? ''
    const snapshotStartedAt = performance.now()
    // State, entries, stats, and fork messages must stay fresh; models, commands, thinking
    // levels, and templates are retained by the metadata cache (see its README policy table).
    const sameSessionInFlight = (activeSnapshotLoads.get(sessionId) ?? 0) + 1
    activeSnapshotLoads.set(sessionId, sameSessionInFlight)
    const totalInFlight = ++totalSnapshotLoads
    const rpcMeasurement: SnapshotRpcMeasurements = { waitsMs: {} }
    let loaded: Awaited<ReturnType<typeof loadSnapshotRequests>>
    try {
      loaded = await loadSnapshotRequests(sessionId, piCommand, metadata, histories, rpcMeasurement)
    } catch (error) {
      appLog.snapshotFailure(
        rpcMeasurement.failedCommand,
        Math.round(performance.now() - snapshotStartedAt),
        sameSessionInFlight,
        operationLedger.currentOrigin(),
        error,
      )
      throw error
    } finally {
      totalSnapshotLoads -= 1
      const remaining = (activeSnapshotLoads.get(sessionId) ?? 1) - 1
      if (remaining === 0) activeSnapshotLoads.delete(sessionId)
      else activeSnapshotLoads.set(sessionId, remaining)
    }
    const {
      stateData,
      history,
      stats,
      models,
      commands,
      thinkingLevels,
      cacheHits,
    } = loaded
    for (const cached of cacheHits) {
      if (cached) diagnostics.cacheHit()
      else diagnostics.cacheMiss()
    }
    const rpcMs = Math.round((performance.now() - snapshotStartedAt) * 100) / 100
    const commandList = commands
    const buildStartedAt = performance.now()
    const messages = history.messages
    const buildMs = Math.round((performance.now() - buildStartedAt) * 100) / 100
    const templatesStartedAt = performance.now()
    const templatesResult = await metadata.load(
      `templates:${sessionId}`,
      () => loadPromptTemplates(commandList),
    )
    if (templatesResult.cached) diagnostics.cacheHit()
    else diagnostics.cacheMiss()
    const promptTemplates = templatesResult.value
    const templatesMs = Math.round((performance.now() - templatesStartedAt) * 100) / 100
    const cursor = snapshotCursor(messages)
    const delta = since === '' ? undefined : sliceSnapshotDelta(messages, since)
    if (delta?.mode === 'delta') {
      const bytes = await sendSnapshotJson(request, response, {
        state: stateData,
        models,
        thinkingLevels,
        responseControls: responseControlsReport(
          history.controls,
          stateData?.model,
          commandList.some((command) => command.name === 'livecraft-response-controls'),
        ),
        basaltSampling: basaltSamplingReport(history.basaltSampling, stateData?.model, commandList),
        commands: commandList,
        promptTemplates,
        stats,
        liveEvents: liveSessionEvents.get(sessionId)?.snapshot() ?? [],
        mode: 'delta',
        appended: delta.appended,
        cursor: delta.cursor,
      })
      const deltaTotalMs = Math.round((performance.now() - snapshotStartedAt) * 100) / 100
      recordSnapshot({
        rpcMs,
        buildMs,
        templatesMs,
        totalMs: deltaTotalMs,
        bytes,
        mode: 'delta',
        rpcWaitMs: rpcMeasurement.waitsMs,
        sameSessionInFlight,
        totalInFlight,
      })
      return
    }
    const snapshot: SessionSnapshot = {
      state: stateData,
      messages,
      models,
      thinkingLevels,
      responseControls: responseControlsReport(
        history.controls,
        stateData?.model,
        commandList.some((command) => command.name === 'livecraft-response-controls'),
      ),
      basaltSampling: basaltSamplingReport(history.basaltSampling, stateData?.model, commandList),
      commands: commandList,
      promptTemplates,
      stats,
      liveEvents: liveSessionEvents.get(sessionId)?.snapshot() ?? [],
      cursor,
    }
    const bytes = await sendSnapshotJson(request, response, snapshot)
    const fullTotalMs = Math.round((performance.now() - snapshotStartedAt) * 100) / 100
    recordSnapshot({
      rpcMs,
      buildMs,
      templatesMs,
      totalMs: fullTotalMs,
      bytes,
      mode: 'full',
      rpcWaitMs: rpcMeasurement.waitsMs,
      sameSessionInFlight,
      totalInFlight,
    })
    return
  }

  const promptImprovementMatch = url.pathname.match(
    /^\/api\/sessions\/([^/]+)\/prompt-improvement$/,
  )
  if (method === 'POST' && promptImprovementMatch) {
    const body = await readJsonBody(request)
    if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 100_000) {
      throw new HttpError(400, 'A prompt between 1 and 100,000 characters is required')
    }
    if (body.direction !== undefined && typeof body.direction !== 'string') {
      throw new HttpError(400, 'Direction must be a string when provided')
    }
    const data = await manager.request({
      action: 'improve_prompt',
      sessionId: decodeURIComponent(promptImprovementMatch[1]),
      prompt: body.prompt,
      direction: body.direction,
    }, 3 * 60_000)
    sendJson(response, 200, data)
    return
  }

  const runPromptMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/run-prompt$/)
  if (method === 'POST' && runPromptMatch) {
    const body = await readJsonBody(request)
    if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 100_000) {
      throw new HttpError(400, 'A prompt between 1 and 100,000 characters is required')
    }
    const data = await manager.request({
      action: 'run_prompt',
      sessionId: decodeURIComponent(runPromptMatch[1]),
      prompt: body.prompt,
      systemPrompt: typeof body.systemPrompt === 'string' ? body.systemPrompt : undefined,
      thinkingLevel: typeof body.thinkingLevel === 'string' ? body.thinkingLevel : undefined,
      model: isModelBody(body.model),
      modelProvider: typeof body.modelProvider === 'string' ? body.modelProvider : undefined,
      extensions: Array.isArray(body.extensions)
        ? body.extensions.filter((e: unknown): e is string => typeof e === 'string')
        : undefined,
      tools: Array.isArray(body.tools)
        ? body.tools.filter((t: unknown): t is string => typeof t === 'string')
        : undefined,
      includeContextFiles: typeof body.includeContextFiles === 'boolean'
        ? body.includeContextFiles
        : undefined,
    }, 5 * 60_000)
    sendJson(response, 200, data)
    return
  }

  const commandMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/commands$/)
  if (method === 'POST' && commandMatch) {
    const command = await readJsonBody(request)
    if (typeof command.type !== 'string' || command.type.length > 100)
      throw new HttpError(400, 'A valid Pi command type is required')
    const data = await manager.request(
      { action: 'command', sessionId: decodeURIComponent(commandMatch[1]), command },
      10 * 60_000,
    )
    sendJson(response, 200, data)
    return
  }

  if (method === 'GET' && url.pathname === '/api/browser/workspaces') {
    try {
      sendJson(response, 200, await browsers.listWorkspaces())
    } catch (error) {
      throw new HttpError(503, errorMessage(error))
    }
    return
  }

  if (method === 'GET' && url.pathname === '/api/browser/sessions') {
    const workspacePath = await resolveBrowserWorkspace(url.searchParams.get('workspacePath'))
    try {
      sendJson(response, 200, await browsers.list(workspacePath))
    } catch (error) {
      throw new HttpError(503, errorMessage(error))
    }
    return
  }

  const browserTabsMatch = url.pathname.match(/^\/api\/browser\/sessions\/([^/]+)\/tabs$/)
  if (method === 'GET' && browserTabsMatch) {
    const workspacePath = await resolveBrowserWorkspace(url.searchParams.get('workspacePath'))
    const browserId = parseBrowserId(decodeURIComponent(browserTabsMatch[1]))
    if (!browserId) throw new HttpError(400, 'A valid browser ID is required')
    try {
      sendJson(response, 200, await browsers.tabs(workspacePath, browserId))
    } catch {
      throw new HttpError(409, 'Browser unavailable. Refresh the session list.')
    }
    return
  }

  const browserPageMatch = url.pathname.match(
    /^\/api\/browser\/sessions\/([^/]+)\/tabs\/([^/]+)\/(navigate|reload|close|viewport)$/,
  )
  if (method === 'POST' && browserPageMatch) {
    const body = await readJsonBody(request)
    const workspacePath = await resolveBrowserWorkspace(body.workspacePath)
    const browserId = parseBrowserId(decodeURIComponent(browserPageMatch[1]))
    const pageId = parseBrowserId(decodeURIComponent(browserPageMatch[2]))
    if (!browserId || !pageId) throw new HttpError(400, 'Valid browser and tab IDs are required')
    if (
      browserPageMatch[3] === 'navigate'
      && (typeof body.url !== 'string' || !/^https?:\/\//i.test(body.url))
    ) {
      throw new HttpError(400, 'An HTTP or HTTPS URL is required')
    }
    if (browserPageMatch[3] === 'close') {
      try {
        await browsers.closeTab(workspacePath, browserId, pageId)
      } catch {
        throw new HttpError(409, 'Tab unavailable. Refresh the session list.')
      }
      sendJson(response, 200, { ok: true })
      return
    }
    if (browserPageMatch[3] === 'viewport') {
      const viewport = parseBrowserViewport(body)
      if (!viewport) throw new HttpError(400, 'A valid viewport is required')
      try {
        const page = await browsers.session(workspacePath, browserId, pageId)
        await page.setViewport(viewport)
      } catch {
        throw new HttpError(409, 'Tab unavailable. Refresh the session list.')
      }
      sendJson(response, 200, { ok: true })
      return
    }
    try {
      const page = await browsers.session(workspacePath, browserId, pageId)
      if (browserPageMatch[3] === 'navigate') await page.navigate(body.url as string)
      else await page.reload()
    } catch {
      throw new HttpError(409, 'Tab unavailable. Refresh the session list.')
    }
    sendJson(response, 200, { ok: true })
    return
  }

  // A browser a person opens from the UI carries the selected Pi session's CLI name, so
  // that agent's next plain `playwright-cli` command takes it over without extra naming.
  if (method === 'POST' && url.pathname === '/api/browser/sessions') {
    const body = await readJsonBody(request)
    const workspacePath = await resolveBrowserWorkspace(body.workspacePath)
    if (!isPiSessionId(body.sessionId))
      throw new HttpError(400, 'A Pi session ID is required to name the browser')
    try {
      sendJson(
        response,
        200,
        await browsers.createSession(workspacePath, browserCliSessionName(body.sessionId)),
      )
    } catch (error) {
      throw new HttpError(409, errorMessage(error))
    }
    return
  }

  const browserNewTabMatch = url.pathname.match(/^\/api\/browser\/sessions\/([^/]+)\/tabs$/)
  if (method === 'POST' && browserNewTabMatch) {
    const body = await readJsonBody(request)
    const workspacePath = await resolveBrowserWorkspace(body.workspacePath)
    const browserId = parseBrowserId(decodeURIComponent(browserNewTabMatch[1]))
    if (!browserId) throw new HttpError(400, 'A valid browser ID is required')
    if (
      body.url !== undefined && (typeof body.url !== 'string' || !/^https?:\/\//i.test(body.url))
    ) {
      throw new HttpError(400, 'An HTTP or HTTPS URL is required')
    }
    try {
      sendJson(
        response,
        200,
        await browsers.createTab(
          workspacePath,
          browserId,
          body.url === undefined ? undefined : body.url as string,
        ),
      )
    } catch {
      throw new HttpError(409, 'Browser unavailable. Refresh the session list.')
    }
    return
  }

  const browserCloseMatch = url.pathname.match(/^\/api\/browser\/sessions\/([^/]+)\/close$/)
  if (method === 'POST' && browserCloseMatch) {
    const body = await readJsonBody(request)
    const workspacePath = await resolveBrowserWorkspace(body.workspacePath)
    const browserId = parseBrowserId(decodeURIComponent(browserCloseMatch[1]))
    if (!browserId) throw new HttpError(400, 'A valid browser ID is required')
    try {
      await browsers.closeSession(workspacePath, browserId)
    } catch {
      throw new HttpError(409, 'Browser unavailable. Refresh the session list.')
    }
    sendJson(response, 200, { ok: true })
    return
  }

  if (url.pathname.startsWith('/api/browser/')) {
    throw new HttpError(404, 'Browser route not found')
  }

  if (url.pathname === '/api/terminal/instances') {
    if (method === 'GET') {
      const workspacePath = await resolveBrowserWorkspace(url.searchParams.get('workspacePath'))
      sendJson(response, 200, { terminals: terminals.list(workspacePath) })
      return
    }
    if (method === 'POST') {
      const body = await readJsonBody(request)
      const workspacePath = await resolveBrowserWorkspace(body.workspacePath)
      const created = terminals.create(workspacePath)
      if (!created) throw new HttpError(429, 'Too many terminal sessions for this workspace')
      sendJson(response, 200, created)
      return
    }
  }

  const terminalInstanceMatch = url.pathname.match(
    /^\/api\/terminal\/instances\/([^/]+)\/(status|start|stop|close|settings|screen|input)$/,
  )
  if (terminalInstanceMatch) {
    const terminalId = parseTerminalId(decodeURIComponent(terminalInstanceMatch[1]))
    if (!terminalId) throw new HttpError(400, 'A valid terminal ID is required')
    const action = terminalInstanceMatch[2]

    if (method === 'GET' && action === 'status') {
      const workspacePath = await resolveBrowserWorkspace(
        url.searchParams.get('workspacePath'),
      )
      const terminalSession = terminals.session(workspacePath, terminalId)
      if (!terminalSession) {
        throw new HttpError(429, 'Too many terminal sessions for this workspace')
      }
      const foreground = terminalSession.foregroundProcess()
      sendJson(response, 200, {
        ...terminalSession.status(),
        ...(foreground ? { foreground } : {}),
      })
      return
    }

    // Agent access: Pi tools read the rendered screen and type into a terminal the user
    // shared. These routes never create a terminal.
    if (action === 'screen' || action === 'input') {
      const body = method === 'POST' ? await readJsonBody(request) : undefined
      const workspacePath = await resolveBrowserWorkspace(
        body ? body.workspacePath : url.searchParams.get('workspacePath'),
      )
      const terminalSession = terminals.existing(workspacePath, terminalId)
      if (!terminalSession) throw new HttpError(404, 'No such terminal')
      if (!terminalSession.shared)
        throw new HttpError(403, 'This terminal is not shared with agents')
      const agentSessionId = parseAgentSessionId(
        body ? body.sessionId : url.searchParams.get('sessionId'),
      )
      if (method === 'GET' && action === 'screen') {
        const scrollback = parseScreenScrollback(url.searchParams.get('scrollback'))
        if (scrollback === null)
          throw new HttpError(400, 'scrollback must be a non-negative integer')
        const screen = await readTerminalScreen(terminalSession, { scrollback })
        terminalSession.noteAgentActivity('read', agentSessionId)
        sendJson(response, 200, screen)
        return
      }
      if (method === 'POST' && action === 'input') {
        const input = parseTerminalAgentInput(body)
        if (typeof input === 'string') throw new HttpError(400, input)
        terminalSession.noteAgentActivity('typed', agentSessionId)
        const screen = await sendTerminalInput(terminalSession, input)
        if (!screen) throw new HttpError(409, 'The terminal is not running')
        sendJson(response, 200, screen)
        return
      }
    }

    if (method === 'POST') {
      const body = await readJsonBody(request)
      const workspacePath = await resolveBrowserWorkspace(body.workspacePath)
      if (action === 'close') {
        terminals.remove(workspacePath, terminalId)
        sendJson(response, 200, { ok: true })
        return
      }
      const terminalSession = terminals.session(workspacePath, terminalId)
      if (!terminalSession) {
        throw new HttpError(429, 'Too many terminal sessions for this workspace')
      }
      if (action === 'settings') {
        // Sharing is the user's consent, so only the Livecraft page may change it. The request
        // guard already requires an allowed Origin whenever one is sent; this also refuses
        // the Origin-less requests local tools make. Origin is not authentication.
        if (headerValue(request.headers.origin) === undefined) {
          throw new HttpError(403, 'Terminal settings can only be changed from the Livecraft page')
        }
        if (body.name !== undefined) {
          const name = parseTerminalName(body.name)
          if (name === null) throw new HttpError(400, 'A terminal name is 1–40 characters')
          terminalSession.setName(name)
        }
        if (body.shared !== undefined) {
          if (typeof body.shared !== 'boolean') throw new HttpError(400, 'shared must be a boolean')
          terminalSession.setShared(body.shared)
        }
        sendJson(response, 200, terminalSession.status())
        return
      }
      if (action === 'start') {
        try {
          sendJson(response, 200, await terminalSession.start())
        } catch (error) {
          throw new HttpError(400, errorMessage(error))
        }
        return
      }
      if (action === 'stop') {
        terminalSession.stop()
        sendJson(response, 200, { ok: true })
        return
      }
    }
  }

  if (method === 'GET' || method === 'HEAD') {
    await serveStatic(url.pathname, method, response)
    return
  }

  sendJson(response, 404, { error: 'Not found' })
}

async function piCommand(sessionId: string, command: JsonObject): Promise<JsonObject> {
  const response = await manager.request({ action: 'command', sessionId, command })
  if (!isObject(response)) throw new Error('Invalid response from Pi manager')
  return response
}

/** A Pi session ID an agent reports with its terminal use; anything else is dropped. */
function parseAgentSessionId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[\w-]{1,128}$/.test(value) ? value : undefined
}

/** Reads and canonicalizes the workspace key used by browser and terminal instance routes. */
async function resolveBrowserWorkspace(value: unknown): Promise<string> {
  if (typeof value !== 'string') throw new HttpError(400, 'Browser workspace is required')
  return resolveWorkingDirectory(value)
}

/** Canonicalizes a client-provided path and rejects missing paths or non-directories. */
async function resolveWorkingDirectory(input: string): Promise<string> {
  const trimmed = input.trim()
  if (!trimmed) throw new HttpError(400, 'Working directory is required')
  const expanded = expandHomePath(trimmed)
  let canonical: string
  try {
    canonical = await realpath(expanded)
  } catch {
    throw new HttpError(400, 'Working directory does not exist')
  }
  if (!(await stat(canonical)).isDirectory())
    throw new HttpError(400, 'Working directory must be a directory')
  return canonical
}

/** Returns only accessible subdirectories, with a navigable parent for the picker. */
async function listDirectories(path: string): Promise<DirectoryListing> {
  const canonicalPath = await resolveWorkingDirectory(path)
  const entries = await readdir(canonicalPath, { withFileTypes: true })
  const directories = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ name: entry.name, path: resolve(canonicalPath, entry.name) }))
    .sort((left, right) => left.name.localeCompare(right.name))
  const parent = dirname(canonicalPath)
  return { path: canonicalPath, parentPath: parent === canonicalPath ? null : parent, directories }
}

/** Reads the JSON body with a size limit to protect the backend from oversized requests. */
async function readJsonBody(request: IncomingMessage): Promise<JsonObject> {
  if (!isJsonContentType(request.headers['content-type']))
    throw new HttpError(415, 'Requests must use Content-Type: application/json.')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > 2 * 1024 * 1024) throw new HttpError(413, 'Request body exceeds 2 MiB')
    chunks.push(buffer)
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!isObject(value)) throw new Error('Expected an object')
    return value
  } catch {
    throw new HttpError(400, 'Invalid JSON body')
  }
}

/** Serves the frontend build while preventing an HTTP path from escaping the distribution directory. */
async function serveStatic(
  pathname: string,
  method: string,
  response: ServerResponse,
): Promise<void> {
  // Unknown API paths must 404, never fall through to the SPA shell.
  if (pathname.startsWith('/api/')) throw new HttpError(404, 'Not found')
  const requestedPath = pathname === '/' ? 'index.html' : pathname.slice(1)
  let filePath = resolve(distDirectory, requestedPath)
  if (!filePath.startsWith(`${resolve(distDirectory)}${sep}`)) throw new HttpError(404, 'Not found')

  try {
    if (!(await stat(filePath)).isFile()) throw new Error('Not a file')
  } catch {
    filePath = resolve(distDirectory, 'index.html')
    try {
      if (!(await stat(filePath)).isFile()) throw new Error('Missing build')
    } catch {
      throw new HttpError(404, 'Frontend build not found; run npm run build')
    }
  }

  response.writeHead(200, { 'Content-Type': contentType(filePath) })
  if (method === 'HEAD') response.end()
  else createReadStream(filePath).pipe(response)
}

/**
 * Pushes one event to the event streams that `receives` accepts (every stream when omitted).
 * Serialization happens once per event, but the send is per stream, so the counters separate
 * the volume Pi drives at us (`sse-events`, `sse-pi-events`) from the fan-out cost of serving
 * N open tabs (`sse-client-writes`).
 */
function broadcast(event: unknown, receives?: (client: WebSocket) => boolean): void {
  const payload = JSON.stringify(event)
  performanceRecorder.count('sse-events')
  performanceRecorder.count('sse-broadcast-chars', payload.length)
  for (const client of eventClients) {
    if (client.readyState !== WebSocket.OPEN) continue
    if (receives && !receives(client)) continue
    performanceRecorder.count('sse-client-writes')
    client.send(payload)
  }
}

/**
 * Serves one tab's manager event stream. The first frames report the manager state; afterwards
 * the tab names the sessions whose stream it renders, which applies until the socket closes.
 */
function attachEventStream(ws: WebSocket): void {
  stability.trackStream('events', ws)
  eventClients.add(ws)
  ws.on('message', (data) => {
    let message: unknown
    try {
      message = JSON.parse(String(data))
    } catch {
      return
    }
    if (!isEventFocusMessage(message)) return
    eventScope.focus(ws, message.sessionIds)
    const [id] = message.sessionIds
    if (message.resume === true && message.sessionIds.length === 1 && id) {
      // No await: the baseline must be queued before the next streamed event can arrive.
      const events = liveSessionEvents.get(id)?.snapshot() ?? []
      ws.send(JSON.stringify(streamResume(id, piEventSequence, events)))
    }
  })
  ws.on('close', () => eventClients.delete(ws))
  ws.send(
    JSON.stringify({
      kind: 'event',
      event: manager.connected ? 'manager_connected' : 'manager_disconnected',
      sessionId: '',
    }),
  )
  ws.send(
    JSON.stringify({
      kind: 'event',
      event: 'manager_status',
      sessionId: '',
      data: managerRuntime.status,
    }),
  )
}

/**
 * Stops accepting connections and sends every open WebSocket a "going away" close frame, then
 * resolves once they have closed or the bound has passed. A browser counts a connection that
 * vanishes without a close frame as failed and delays its later connections to this host; Firefox
 * compounds that across every tab, which held all tabs offline for seconds after each restart.
 */
function closeSocketsCleanly(boundMs: number): Promise<void> {
  try {
    server.close()
    const sockets = [...eventSockets.clients, ...viewerSockets.clients, ...terminalSockets.clients]
    if (sockets.length === 0) return Promise.resolve()
    return new Promise((resolve) => {
      let open = sockets.length
      setTimeout(resolve, boundMs).unref()
      for (const socket of sockets) {
        socket.once('close', () => {
          open -= 1
          if (open === 0) resolve()
        })
        socket.close(1001, 'Backend stopping')
      }
    })
  } catch {
    // A signal during startup can arrive before the servers exist; nothing is open yet.
    return Promise.resolve()
  }
}

/** Sends a snapshot in gzip when the caller accepts it; the byte count is the wire payload. */
async function sendSnapshotJson(
  request: IncomingMessage,
  response: ServerResponse,
  value: unknown,
): Promise<number> {
  const encoded = await encodeSnapshotJson(value, acceptsGzip(request.headers['accept-encoding']))
  if (encoded.compressed) {
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Encoding': 'gzip',
      'Content-Length': encoded.byteLength,
      Vary: 'Accept-Encoding',
    })
  } else {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
  }
  response.end(encoded.body)
  return encoded.byteLength
}

function sendJson(response: ServerResponse, status: number, value: unknown): number {
  const body = JSON.stringify(value)
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(body)
  return Buffer.byteLength(body, 'utf8')
}

/** Maps a file extension to the MIME type served in the HTTP response. */
function contentType(filePath: string): string {
  const types: Record<string, string> = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
  }
  return types[extname(filePath)] ?? 'application/octet-stream'
}
function isModelBody(value: unknown): { provider: string; modelId: string } | undefined {
  if (!isObject(value) || typeof value.provider !== 'string' || typeof value.modelId !== 'string')
    return undefined
  return { provider: value.provider, modelId: value.modelId }
}

/** Focus is tiny and bounded; anything else on the socket is ignored. */
function isEventFocusMessage(message: unknown): message is ManagerEventFocusMessage {
  return isObject(message) && message.type === 'focus' && Array.isArray(message.sessionIds)
    && message.sessionIds.length <= 64
    && message.sessionIds.every((id) => typeof id === 'string')
}

/** Validates the client-log body without trusting client input. */
function isClientLogBody(body: unknown): body is ClientLogRequestBody {
  if (!isObject(body)) return false
  const knownSources = [
    'page-start',
    'window-error',
    'unhandled-rejection',
    'fetch-failure',
    'sse-drop',
    'sse-reopen',
    'session-reconcile',
    'fetch-stall',
    'connection-stall',
    'client-performance',
  ]
  return typeof body.source === 'string'
    && knownSources.includes(body.source)
    && typeof body.message === 'string'
    && body.message.trim() !== ''
    && body.message.length <= 500
    && (body.fields === undefined || validClientFields(body.fields))
    && (body.suppressed === undefined
      || (Number.isSafeInteger(body.suppressed) && (body.suppressed as number) >= 0))
}

/**
 * Reads the manager's operation ledger for diagnostics. The short timeout bounds the poll
 * when the manager is unreachable or still runs a revision without the `diagnostics` action.
 */
async function readManagerOperations(): Promise<OperationsSnapshot | null> {
  try {
    const value = await manager.request({ action: 'diagnostics' }, 750)
    return isObject(value) && typeof value.inFlight === 'number' && isObject(value.totals)
        && isObject(value.triggers) && Array.isArray(value.recent)
      ? value as unknown as OperationsSnapshot
      : null
  } catch {
    return null
  }
}

/**
 * The pids of every Pi process the manager owns, so ending a session's processes never signals
 * a live Pi process. An unreachable manager is refused rather than guessed around.
 */
async function livePiPids(): Promise<number[]> {
  let inventory: PiProcessInventory | null
  try {
    inventory = parsePiProcessInventory(await manager.request({ action: 'pi_processes' }, 1_500))
  } catch {
    inventory = null
  }
  if (!inventory) {
    throw new HttpError(
      409,
      'The manager’s Pi process list is unavailable, so live Pi processes cannot be protected; retry.',
    )
  }
  return [...inventory.processes, ...inventory.children]
    .map((record) => record.pid)
    .filter((pid) => pid > 0)
}

/**
 * Reads the manager's Pi process inventory and adds OS memory and CPU counters. The short
 * timeout bounds the poll when the manager is unreachable or predates the `pi_processes` action.
 */
async function readPiProcessSnapshot(): Promise<PiProcessSnapshot> {
  const scan = scanLivecraftProcesses()
  let inventory: PiProcessInventory | null = null
  try {
    inventory = parsePiProcessInventory(await manager.request({ action: 'pi_processes' }, 1_500))
  } catch {
    inventory = null
  }
  const base = inventory ? await withProcessUsage(inventory) : unavailablePiProcessSnapshot()
  const livecraft = await scan
  // A dev server started from a Pi session in this checkout also matches the scan, so the
  // manager's claim wins and the pid stays in the Pi pool section of the panel.
  const piPids = new Set(
    [...base.processes, ...base.children].map((record) => record.pid).filter((pid) => pid > 0),
  )
  return {
    ...base,
    livecraft: livecraft.processes.filter((record) => !piPids.has(record.pid)),
    managerRuntime: managerRuntime.status,
    sampleError: base.sampleError ?? livecraft.sampleError,
  }
}

/**
 * One explicit scan for processes carrying Pi's session marker, with the names of the sessions
 * that launched them. Only the panel's Scan button requests it; nothing polls this.
 */
async function readAgentProcessScan(): Promise<AgentProcessScan> {
  const startedAt = performance.now()
  const scan = await scanAgentProcesses()
  const sessionFiles = [
    ...new Set(scan.processes.flatMap((record) => record.sessionFile ? [record.sessionFile] : [])),
  ]
  const sessions = await resolvePiSessions(sessionFiles)
  return {
    sampledAt: Date.now(),
    durationMs: Math.round(performance.now() - startedAt),
    cpuWindowMs: scan.cpuWindowMs,
    processes: scan.processes,
    sessions,
    ...(scan.sampleError === undefined ? {} : { sampleError: scan.sampleError }),
  }
}

/** Logs only the safe summary Pi stores for an unsuccessful provider response. */
function logProviderFailure(sessionId: string, event: JsonObject): void {
  if (event.type !== 'message_end' || !isObject(event.message)) return
  const failure = providerFailure(event.message)
  if (!failure) return
  const model = failure.model ? `, model ${logLine(failure.model)}` : ''
  console.error(
    `Pi provider request failed (session ${sessionId}${model}): ${logLine(failure.errorMessage)}`,
  )
  appLog.providerFailure(failure.model ?? '', failure.errorMessage)
  // Surface the failure beyond the selected conversation: the session list marks the session.
  broadcast({
    kind: 'event',
    event: 'provider_failure',
    sessionId,
    data: { model: failure.model, errorMessage: failure.errorMessage },
  })
}

/** Keeps provider-controlled error text to one readable log line. */
function logLine(value: string): string {
  const normalized = value.replace(/\s+/g, ' ')
  return normalized.length > 1_000 ? `${normalized.slice(0, 997)}...` : normalized
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Reads and validates a port from the environment, using the supplied default when unset. */
function readPort(primary: string, fallback: number): number {
  const value = Number(process.env[primary] ?? fallback)
  if (!Number.isInteger(value) || value < 1 || value > 65_535)
    throw new Error(`${primary} must be a valid port`)
  return value
}

class HttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}
