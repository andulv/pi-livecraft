import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useMemo,
  useSyncExternalStore,
  useEffect,
  useDeferredValue,
} from 'react'
import { workload } from '../diagnostics/workload.ts'
import { Tooltip } from '../../components/Tooltip.tsx'
import type {
  BrowserSessionInfo,
  JsonObject,
  QuotaSnapshot,
  SessionEnvironmentSnapshot,
  SessionStats,
  TerminalInstanceInfo,
} from '../../../shared/types.ts'
import { QuotaWidget } from '../quotas/QuotaWidget.tsx'
import type { BasaltDetailsReader } from '../quotas/basalt/useBasaltDetails.ts'
import { SessionEnvironmentWidget } from '../session-environment/SessionEnvironmentWidget.tsx'
import { railQuota, type QuotaProvider } from '../quotas/quota-display.ts'
import type { QuotaResetTarget } from '../../api.ts'
import { formatSessionStats } from '../composer/composer-utils.ts'
import type { ConversationNavigationTarget } from '../conversation/conversation-navigation.ts'
import { SessionAnalysisWidget } from '../session-analysis/SessionAnalysisWidget.tsx'
import { analyzeSession, countFailedToolCalls } from '../session-analysis/session-analysis.ts'
import type { ConversationStream } from '../conversation/conversation-stream.ts'
import type { BrowserSelection } from '../browser/BrowserSessions.tsx'
import type { BrowserInventoryProject } from '../browser/browser-inventory.ts'
import { DiagnosticsWidget } from '../diagnostics/DiagnosticsWidget.tsx'
import { ProcessSessionWidget } from '../processes/ProcessSessionWidget.tsx'
import { PiExtensionsWidget } from '../pi-extensions/PiExtensionsWidget.tsx'
import { ProvidersWidget } from '../providers/ProvidersWidget.tsx'
import { maxRightSidebarWidth, minRightSidebarWidth, type RightWidget } from './right-sidebar.ts'
import { WidgetLayout } from './WidgetLayout.tsx'

/** Coordinates the sidebar panels, their common rail, and resizing. */
export function RightSidebar({
  activeSessionId,
  activeWidget,
  messages,
  stream,
  running,
  requestDurations,
  toolDurations,
  analysisAvailable,
  currentQuotaProvider,
  environment,
  onConversationNavigate,
  browserProjects,
  browserProjectId,
  browserSelection,
  browserSessionNames,
  browserSessionId,
  browserProvisional,
  interactiveBrowserPage,
  onBrowserPageCreated,
  onOpenBrowser,
  onOpenSettings,
  onOpenTerminal,
  onResize,
  sessionCommands,
  sessionState,
  sessionStats,
  quotas,
  shubAgentName,
  width,
  workspacePath,
  onEnvironmentRefresh,
  onEnvironmentToolActiveChange,
  onQuotaAutostartChange,
  onBasaltDetails,
  onQuotaRefresh,
  onQuotaReset,
  onWidgetSelect,
}: {
  activeSessionId: string
  activeWidget: RightWidget | null
  messages: JsonObject[]
  stream: ConversationStream
  running: boolean
  requestDurations: ReadonlyMap<number, number>
  toolDurations: ReadonlyMap<string, number>
  analysisAvailable: boolean
  currentQuotaProvider: QuotaProvider | undefined
  environment: SessionEnvironmentSnapshot | null
  onConversationNavigate: (target: ConversationNavigationTarget) => void
  browserProjects: readonly BrowserInventoryProject[]
  browserProjectId: string
  browserSelection?: BrowserSelection
  browserSessionNames: ReadonlyMap<string, string>
  /** The Pi session a new browser is named after; absent when none is selected. */
  browserSessionId?: string
  /** A browser this UI started, listed until discovery reports it. */
  browserProvisional?: BrowserSessionInfo
  interactiveBrowserPage?: BrowserSelection
  onBrowserPageCreated: (selection: BrowserSelection) => void
  onOpenBrowser: (selection: BrowserSelection) => void
  onOpenSettings: () => void
  /** Opens the tab of a terminal the backend created, such as a provider login. */
  onOpenTerminal: (terminal: TerminalInstanceInfo) => void
  onResize: (width: number) => void
  sessionCommands: readonly JsonObject[]
  sessionState: JsonObject | null
  sessionStats: SessionStats | null
  quotas: QuotaSnapshot | null
  shubAgentName?: string
  width: number
  workspacePath: string
  onEnvironmentRefresh: () => Promise<void>
  onEnvironmentToolActiveChange: (tool: string, active: boolean) => Promise<void>
  onQuotaAutostartChange: (enabled: boolean) => Promise<void>
  onQuotaRefresh: () => Promise<void>
  onQuotaReset: (target: QuotaResetTarget) => Promise<{ ok: boolean; error?: string }>
  onBasaltDetails?: BasaltDetailsReader
  onWidgetSelect: (widget: RightWidget) => void
}) {
  useEffect(() => {
    workload.sidebarCommits++
  })
  // Text deltas never invalidate the rail. Partial tool output is only relevant to the open report.
  const toolSummary = useSyncExternalStore(stream.subscribe, stream.getToolSummary)
  const tools = useSyncExternalStore(
    stream.subscribe,
    activeWidget === 'analysis' ? stream.getTools : stream.getToolSummary,
  )
  const toolExecutions = useDeferredValue(tools)
  const sessionToolFailures = useMemo(
    () => analysisAvailable ? countFailedToolCalls(messages, toolSummary) : 0,
    [analysisAvailable, messages, toolSummary],
  )
  const analysis = useMemo(() =>
    !analysisAvailable || activeWidget !== 'analysis'
      ? null
      : analyzeSession(messages, sessionStats, running, {
        requestDurations,
        toolDurations,
        toolExecutions,
      }), [
    activeWidget,
    analysisAvailable,
    messages,
    sessionStats,
    running,
    requestDurations,
    toolDurations,
    toolExecutions,
  ])

  // The analysis panel stays open with a loading or empty body while its data is absent.
  const collapsed = activeWidget === null
  const extensionWorkspaces = useMemo(
    () =>
      [
        ...new Set([
          workspacePath,
          ...browserProjects.flatMap((project) => [
            project.root,
            ...project.workspaces.map(({ path }) => path),
          ]),
        ]),
      ]
        .filter(Boolean),
    [workspacePath, browserProjects],
  )
  const quotaSummary = railQuota(quotas, currentQuotaProvider)
  const contextStats = formatSessionStats(sessionStats)
  const contextHasUsage = contextStats.contextPercentValue !== null
    && contextStats.contextTokens !== 'Unavailable'
  const environmentTooltip = contextHasUsage
    ? `Session environment · Context ${contextStats.contextTokens} (${contextStats.contextPercent})${
      environment && environment.tools.length > 0 ? ` · ${environment.tools.length} tools` : ''
    }`
    : 'Session environment'
  // Every rail tab states the same way: the panel it opens, then one data sentence when it has one.
  const analysisTooltip = sessionToolFailures > 0
    ? `Session analysis · ${sessionToolFailures} failed tool call${
      sessionToolFailures === 1 ? '' : 's'
    }`
    : 'Session analysis'
  const quotaTooltip = quotaSummary
    ? `Quotas · ${quotaSummary.label}${quotaSummary.stale ? ' · data is stale' : ''}`
    : 'Provider quotas'

  /** Installs temporary listeners needed for panel pointer resizing. */
  function startResize(event: ReactPointerEvent<HTMLDivElement>): void {
    const handle = event.currentTarget
    const initialX = event.clientX
    const initialWidth = width
    handle.setPointerCapture(event.pointerId)

    const resize = (moveEvent: PointerEvent): void =>
      onResize(initialWidth + initialX - moveEvent.clientX)
    const stop = (): void => {
      handle.removeEventListener('pointermove', resize)
      handle.removeEventListener('pointerup', stop)
      handle.removeEventListener('pointercancel', stop)
      handle.removeEventListener('lostpointercapture', stop)
    }

    handle.addEventListener('pointermove', resize)
    handle.addEventListener('pointerup', stop)
    handle.addEventListener('pointercancel', stop)
    handle.addEventListener('lostpointercapture', stop)
  }

  function resizeWithKeyboard(event: ReactKeyboardEvent<HTMLDivElement>): void {
    const adjustment = event.key === 'ArrowLeft' ? 16 : event.key === 'ArrowRight' ? -16 : 0
    if (adjustment) {
      event.preventDefault()
      onResize(width + adjustment)
    }
    if (event.key === 'Home') {
      event.preventDefault()
      onResize(minRightSidebarWidth)
    }
    if (event.key === 'End') {
      event.preventDefault()
      onResize(maxRightSidebarWidth)
    }
  }

  return (
    <aside className='right-sidebar' aria-label='Workspace tools'>
      {!collapsed && (
        <div className='right-sidebar-panel'>
          <div
            aria-controls={activeWidget ? `${activeWidget}-panel` : undefined}
            aria-label='Resize sidebar panel'
            aria-orientation='vertical'
            aria-valuemax={maxRightSidebarWidth}
            aria-valuemin={minRightSidebarWidth}
            aria-valuenow={width}
            className='right-sidebar-resize-handle'
            onKeyDown={resizeWithKeyboard}
            onPointerDown={startResize}
            role='separator'
            tabIndex={0}
          />
          <section
            aria-label={panelLabel(activeWidget)}
            className='right-sidebar-content'
            id={`${activeWidget}-panel`}
            key={activeWidget ?? 'empty'}
          >
            {activeWidget === 'analysis' && (analysis
              ? (
                <WidgetLayout
                  header={
                    <div>
                      <strong>Session analysis</strong>
                      <span>
                        {analysis
                          .requests
                          .length} request{analysis
                            .requests
                            .length > 1
                          ? 's'
                          : ''} analyzed
                      </span>
                    </div>
                  }
                >
                  <SessionAnalysisWidget
                    analysis={analysis}
                    onNavigate={onConversationNavigate}
                    sessionId={activeSessionId}
                  />
                </WidgetLayout>
              )
              : (
                <WidgetLayout
                  header={
                    <div>
                      <strong>Session analysis</strong>
                      <span>{activeSessionId ? 'Loading' : 'No session'}</span>
                    </div>
                  }
                >
                  {activeSessionId
                    ? <p className='analysis-empty' role='status'>Loading analysis…</p>
                    : <p className='analysis-empty'>Select a session to analyze.</p>}
                </WidgetLayout>
              ))}
            {activeWidget === 'quotas' && (
              <QuotaWidget
                onAutostartChange={onQuotaAutostartChange}
                onBasaltDetails={onBasaltDetails}
                onRefresh={onQuotaRefresh}
                onReset={onQuotaReset}
                quotas={quotas}
              />
            )}
            {activeWidget === 'environment' && (
              <SessionEnvironmentWidget
                commands={sessionCommands}
                environment={environment}
                onRefresh={onEnvironmentRefresh}
                onToolActiveChange={onEnvironmentToolActiveChange}
                sessionId={activeSessionId}
                shubAgentName={shubAgentName}
                stats={sessionStats}
                state={sessionState}
              />
            )}
            {activeWidget === 'processes' && (
              <ProcessSessionWidget
                projects={browserProjects}
                projectId={browserProjectId}
                workspacePath={workspacePath}
                sessionId={browserSessionId}
                selection={browserSelection}
                sessionNames={browserSessionNames}
                interactivePage={interactiveBrowserPage}
                provisionalBrowser={browserProvisional}
                onOpenBrowser={onOpenBrowser}
                onPageCreated={onBrowserPageCreated}
              />
            )}
            {activeWidget === 'diagnostics' && <DiagnosticsWidget />}
            {activeWidget === 'pi-extensions' && (
              <PiExtensionsWidget workspaces={extensionWorkspaces} />
            )}
            {activeWidget === 'providers' && (
              <ProvidersWidget
                onOpenTerminal={onOpenTerminal}
                sessionId={activeSessionId}
                workspacePath={workspacePath}
              />
            )}
          </section>
        </div>
      )}
      <div className='right-sidebar-rail'>
        <div aria-label='Current session' className='right-sidebar-rail-group' role='group'>
          {analysisAvailable && (
            <Tooltip label={analysisTooltip}>
              <button
                aria-controls={activeWidget === 'analysis' ? 'analysis-panel' : undefined}
                aria-expanded={activeWidget === 'analysis'}
                aria-label={`${
                  activeWidget === 'analysis' ? 'Collapse' : 'Expand'
                } session analysis${
                  sessionToolFailures > 0 ? `. ${sessionToolFailures} failed tool calls` : ''
                }`}
                className='rail-tab'
                onClick={() => onWidgetSelect('analysis')}
                type='button'
              >
                <AnalysisIcon />
                {sessionToolFailures > 0 && <small className='alert'>{sessionToolFailures}</small>}
              </button>
            </Tooltip>
          )}
          <Tooltip label={environmentTooltip}>
            <button
              aria-controls={activeWidget === 'environment' ? 'environment-panel' : undefined}
              aria-expanded={activeWidget === 'environment'}
              aria-label={`${
                activeWidget === 'environment' ? 'Collapse' : 'Expand'
              } session environment. ${environmentTooltip}`}
              className='rail-tab'
              onClick={() => onWidgetSelect('environment')}
              type='button'
            >
              <span aria-hidden='true' className={`rail-tab-face ${contextStats.contextClass}`}>
                <ContextRailIcon />
                {contextHasUsage
                  && (
                    <progress
                      className='rail-tab-meter'
                      max={100}
                      value={contextStats.contextPercentValue ?? 0}
                    />
                  )}
              </span>
            </button>
          </Tooltip>
        </div>
        <div aria-label='Global' className='right-sidebar-rail-group' role='group'>
          <Tooltip label={quotaTooltip}>
            <button
              aria-controls={activeWidget === 'quotas' ? 'quotas-panel' : undefined}
              aria-expanded={activeWidget === 'quotas'}
              aria-label={`${activeWidget === 'quotas' ? 'Collapse' : 'Expand'} quotas${
                quotaSummary ? `. ${quotaSummary.label}` : ''
              }`}
              className='rail-tab'
              onClick={() => onWidgetSelect('quotas')}
              type='button'
            >
              <span aria-hidden='true' className='rail-tab-face'>
                <QuotaRailIcon />
                {quotaSummary && (
                  <span className='rail-tab-value'>
                    <span>{quotaSummary.value}</span>
                    {quotaSummary.secondaryValue && <span>{quotaSummary.secondaryValue}</span>}
                  </span>
                )}
              </span>
              {quotaSummary?.stale && <small className='warn'>!</small>}
            </button>
          </Tooltip>
          <Tooltip label='Processes and sessions'>
            <button
              aria-controls={activeWidget === 'processes' ? 'processes-panel' : undefined}
              aria-expanded={activeWidget === 'processes'}
              aria-label={`${
                activeWidget === 'processes' ? 'Collapse' : 'Expand'
              } processes and sessions`}
              className='rail-tab'
              onClick={() => onWidgetSelect('processes')}
              type='button'
            >
              <ProcessesAndSessionsIcon />
            </button>
          </Tooltip>
          <Tooltip label='Diagnostics'>
            <button
              aria-controls={activeWidget === 'diagnostics' ? 'diagnostics-panel' : undefined}
              aria-expanded={activeWidget === 'diagnostics'}
              aria-label={`${activeWidget === 'diagnostics' ? 'Collapse' : 'Expand'} diagnostics`}
              className='rail-tab'
              onClick={() => onWidgetSelect('diagnostics')}
              type='button'
            >
              <DiagnosticsIcon />
            </button>
          </Tooltip>
          <Tooltip label='Pi extensions'>
            <button
              aria-controls={activeWidget === 'pi-extensions' ? 'pi-extensions-panel' : undefined}
              aria-expanded={activeWidget === 'pi-extensions'}
              aria-label={`${
                activeWidget === 'pi-extensions' ? 'Collapse' : 'Expand'
              } Pi extensions`}
              className='rail-tab'
              onClick={() => onWidgetSelect('pi-extensions')}
              type='button'
            >
              <PiExtensionsIcon />
            </button>
          </Tooltip>
          <Tooltip label='Providers and logins'>
            <button
              aria-controls={activeWidget === 'providers' ? 'providers-panel' : undefined}
              aria-expanded={activeWidget === 'providers'}
              aria-label={`${
                activeWidget === 'providers' ? 'Collapse' : 'Expand'
              } providers and logins`}
              className='rail-tab'
              onClick={() => onWidgetSelect('providers')}
              type='button'
            >
              <ProvidersIcon />
            </button>
          </Tooltip>
          <Tooltip label='Settings'>
            <button
              aria-label='Open settings'
              className='rail-tab'
              onClick={() => onOpenSettings()}
              type='button'
            >
              <SettingsIcon />
            </button>
          </Tooltip>
        </div>
      </div>
    </aside>
  )
}

/** Bars over a baseline: per-request costs and failures. */
function AnalysisIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='17'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.7'
      viewBox='0 0 24 24'
      width='17'
    >
      <path d='M3.5 20.5h17' />
      <path d='M7 20.5v-5.5M12 20.5V5.5M17 20.5v-8.5' />
    </svg>
  )
}

/** Gauge: how much of the provider's window is used. */
function QuotaRailIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='17'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.7'
      viewBox='0 0 24 24'
      width='17'
    >
      <path d='M4.6 18.2a9.2 9.2 0 1 1 14.8 0' />
      <path d='M12 12.7 15.8 8.4' />
    </svg>
  )
}

function PiExtensionsIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='17'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.7'
      viewBox='0 0 24 24'
      width='17'
    >
      <path d='M12 4V3a2 2 0 1 1 4 0v1h4v5h-1a2 2 0 1 0 0 4h1v6h-6v-1a2 2 0 1 0-4 0v1H4v-6h1a2 2 0 1 0 0-4H4V4h8Z' />
    </svg>
  )
}

/** A key: providers and the logins Pi holds for them. */
function ProvidersIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='17'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.7'
      viewBox='0 0 24 24'
      width='17'
    >
      <circle cx='8' cy='15' r='4.5' />
      <path d='m11.2 11.8 8.3-8.3M16.5 6.5l2.5 2.5M14 9l2 2' />
    </svg>
  )
}

function SettingsIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='17'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.5'
      viewBox='0 0 24 24'
      width='17'
    >
      <path d='M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z' />
      <path d='m19.4 15 .1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.9 1.9 0 0 0-3.2 1.3v.2a2 2 0 1 1-4 0v-.2a1.9 1.9 0 0 0-3.2-1.3l.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.9 1.9 0 0 0 2.2 12a1.9 1.9 0 0 0 1.2-3.2l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.9 1.9 0 0 0 3.2-1.3v-.2a2 2 0 1 1 4 0v.2a1.9 1.9 0 0 0 3.2 1.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.9 1.9 0 0 0 20.8 12a1.9 1.9 0 0 0-1.4 3Z' />
    </svg>
  )
}

/** Pulse line marking the diagnostics rail tab. */
function DiagnosticsIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='17'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.7'
      viewBox='0 0 24 24'
      width='17'
    >
      <path d='M3 12h4l2.5-6 4 12 2.5-6h5' />
    </svg>
  )
}

/** Layered mark signalling accumulated conversation context. */
function ContextRailIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='15'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.8'
      viewBox='0 0 24 24'
      width='15'
    >
      <path d='M12 3 2.5 8.5 12 14l9.5-5.5L12 3z' />
      <path d='M4 12.8 12 17.4l8-4.6' />
      <path d='M4 17 12 21.6 20 17' />
    </svg>
  )
}

/** A process tree over the workspace line: every process and session this app started. */
function ProcessesAndSessionsIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='17'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.7'
      viewBox='0 0 24 24'
      width='17'
    >
      <rect height='5' rx='1' width='6' x='9' y='2.5' />
      <rect height='5' rx='1' width='6' x='2.5' y='16.5' />
      <rect height='5' rx='1' width='6' x='15.5' y='16.5' />
      <path d='M12 7.5v4M5.5 16.5v-3h13v3' />
    </svg>
  )
}

function panelLabel(activeWidget: RightWidget | null): string {
  return activeWidget === 'analysis'
    ? 'Session analysis'
    : activeWidget === 'quotas'
    ? 'Provider quotas'
    : activeWidget === 'processes'
    ? 'Processes and sessions'
    : activeWidget === 'diagnostics'
    ? 'Diagnostics'
    : activeWidget === 'pi-extensions'
    ? 'Pi extensions'
    : activeWidget === 'providers'
    ? 'Providers and logins'
    : 'Session environment'
}
