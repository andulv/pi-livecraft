import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useMemo,
} from 'react'
import { Tooltip } from '../../components/Tooltip.tsx'
import type {
  BrowserSessionInfo,
  JsonObject,
  QuotaSnapshot,
  SessionEnvironmentSnapshot,
  SessionStats,
} from '../../../shared/types.ts'
import { QuotaWidget } from '../quotas/QuotaWidget.tsx'
import { SessionEnvironmentWidget } from '../session-environment/SessionEnvironmentWidget.tsx'
import { railQuota, type QuotaProvider } from '../quotas/quota-display.ts'
import type { QuotaResetTarget } from '../../api.ts'
import { formatSessionStats } from '../composer/composer-utils.ts'
import type { ConversationNavigationTarget } from '../conversation/conversation-navigation.ts'
import { SessionIndexWidget } from '../session-index/SessionIndexWidget.tsx'
import { SessionAnalysisWidget } from '../session-analysis/SessionAnalysisWidget.tsx'
import type { SessionAnalysis } from '../session-analysis/session-analysis.ts'
import type { BrowserSelection } from '../browser/BrowserSessions.tsx'
import { BrowserSessionsWidget } from '../browser/BrowserSessionsWidget.tsx'
import type { BrowserInventoryProject } from '../browser/browser-inventory.ts'
import { DiagnosticsWidget } from '../diagnostics/DiagnosticsWidget.tsx'
import { PiProcessWidget } from '../pi-processes/PiProcessWidget.tsx'
import { PiExtensionsWidget } from '../pi-extensions/PiExtensionsWidget.tsx'
import { AgentProcessWidget } from '../agent-processes/AgentProcessWidget.tsx'
import { maxRightSidebarWidth, minRightSidebarWidth, type RightWidget } from './right-sidebar.ts'
import { WidgetLayout } from './WidgetLayout.tsx'

/** Coordinates the sidebar panels, their common rail, and resizing. */
export function RightSidebar({
  activeSessionId,
  activeWidget,
  analysis,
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
  onResize,
  sessionCommands,
  sessionMessages,
  sessionMessagesAvailable,
  sessionRequestDurations,
  sessionState,
  sessionStats,
  sessionToolFailures,
  quotas,
  shubAgentName,
  width,
  workspacePath,
  onEnvironmentRefresh,
  onEnvironmentToolActiveChange,
  onQuotaAutostartChange,
  onQuotaRefresh,
  onQuotaReset,
  onWidgetSelect,
}: {
  activeSessionId: string
  activeWidget: RightWidget | null
  analysis: SessionAnalysis | null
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
  onResize: (width: number) => void
  sessionCommands: readonly JsonObject[]
  sessionMessages: readonly JsonObject[]
  sessionMessagesAvailable: boolean
  sessionRequestDurations: ReadonlyMap<number, number>
  sessionState: JsonObject | null
  sessionStats: SessionStats | null
  sessionToolFailures: number
  quotas: QuotaSnapshot | null
  shubAgentName?: string
  width: number
  workspacePath: string
  onEnvironmentRefresh: () => Promise<void>
  onEnvironmentToolActiveChange: (tool: string, active: boolean) => Promise<void>
  onQuotaAutostartChange: (enabled: boolean) => Promise<void>
  onQuotaRefresh: () => Promise<void>
  onQuotaReset: (target: QuotaResetTarget) => Promise<{ ok: boolean; error?: string }>
  onWidgetSelect: (widget: RightWidget) => void
}) {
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
            {activeWidget === 'index' && (
              <SessionIndexWidget
                activeSessionId={activeSessionId}
                messages={sessionMessages}
                onNavigate={onConversationNavigate}
                requestDurations={sessionRequestDurations}
                sessionMessagesAvailable={sessionMessagesAvailable}
              />
            )}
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
            {activeWidget === 'browser' && (
              <BrowserSessionsWidget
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
            {activeWidget === 'pi-processes' && <PiProcessWidget workspacePath={workspacePath} />}
            {activeWidget === 'agent-processes' && <AgentProcessWidget />}
            {activeWidget === 'diagnostics' && <DiagnosticsWidget />}
            {activeWidget === 'pi-extensions' && (
              <PiExtensionsWidget workspaces={extensionWorkspaces} />
            )}
          </section>
        </div>
      )}
      <div className='right-sidebar-rail'>
        <div aria-label='Current session' className='right-sidebar-rail-group' role='group'>
          <Tooltip label='Conversation outline'>
            <button
              aria-controls={activeWidget === 'index' ? 'index-panel' : undefined}
              aria-expanded={activeWidget === 'index'}
              aria-label={activeWidget === 'index'
                ? 'Collapse conversation outline'
                : 'Expand conversation outline'}
              className='rail-tab'
              onClick={() => onWidgetSelect('index')}
              type='button'
            >
              <OutlineIcon />
            </button>
          </Tooltip>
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
          <Tooltip label='Pi processes'>
            <button
              aria-controls={activeWidget === 'pi-processes' ? 'pi-processes-panel' : undefined}
              aria-expanded={activeWidget === 'pi-processes'}
              aria-label={`${activeWidget === 'pi-processes' ? 'Collapse' : 'Expand'} Pi processes`}
              className='rail-tab'
              onClick={() => onWidgetSelect('pi-processes')}
              type='button'
            >
              <PiProcessesIcon />
            </button>
          </Tooltip>
          <Tooltip label='Agent processes'>
            <button
              aria-controls={activeWidget === 'agent-processes'
                ? 'agent-processes-panel'
                : undefined}
              aria-expanded={activeWidget === 'agent-processes'}
              aria-label={`${
                activeWidget === 'agent-processes' ? 'Collapse' : 'Expand'
              } agent processes`}
              className='rail-tab'
              onClick={() => onWidgetSelect('agent-processes')}
              type='button'
            >
              <AgentProcessesIcon />
            </button>
          </Tooltip>
          <Tooltip label='Browser sessions'>
            <button
              aria-controls={activeWidget === 'browser' ? 'browser-panel' : undefined}
              aria-expanded={activeWidget === 'browser'}
              aria-label={`${activeWidget === 'browser' ? 'Collapse' : 'Expand'} browser sessions`}
              className='rail-tab'
              onClick={() => onWidgetSelect('browser')}
              type='button'
            >
              <BrowserSessionsIcon />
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

/** Stacked lines: the session's navigable conversation outline. */
function OutlineIcon() {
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
      <path d='M7 6.5h14M7 12h14M7 17.5h9' />
      <path d='M3.4 6.5h.01M3.4 12h.01M3.4 17.5h.01' />
    </svg>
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

/** Browser window with a process mark: the workspace's agent browser sessions. */
function BrowserSessionsIcon() {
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
      <rect height='15' rx='2' width='19' x='2.5' y='4.5' />
      <path d='M2.5 8.5h19M6 6.5h.01M9 6.5h.01' />
      <path d='M9 16h6M12 13v6' />
    </svg>
  )
}

/** Process tree marking the Pi process panel. */
function PiProcessesIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='16'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.7'
      viewBox='0 0 24 24'
      width='17'
    >
      <rect height='5' rx='1' width='6' x='9' y='2.5' />
      <rect height='5' rx='1' width='6' x='3' y='16.5' />
      <rect height='5' rx='1' width='6' x='15' y='16.5' />
      <path d='M12 7.5v4M6 16.5v-3h12v3' />
    </svg>
  )
}

/** Shell prompt: the commands agents started and left running. */
function AgentProcessesIcon() {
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
      <rect height='15' rx='2' width='19' x='2.5' y='4.5' />
      <path d='m6.5 9.5 3 2.5-3 2.5M12 15h5' />
    </svg>
  )
}

function panelLabel(activeWidget: RightWidget | null): string {
  return activeWidget === 'index'
    ? 'Conversation outline'
    : activeWidget === 'analysis'
    ? 'Session analysis'
    : activeWidget === 'quotas'
    ? 'Provider quotas'
    : activeWidget === 'browser'
    ? 'Browser sessions'
    : activeWidget === 'pi-processes'
    ? 'Pi processes'
    : activeWidget === 'agent-processes'
    ? 'Agent processes'
    : activeWidget === 'diagnostics'
    ? 'Diagnostics'
    : activeWidget === 'pi-extensions'
    ? 'Pi extensions'
    : 'Session environment'
}
