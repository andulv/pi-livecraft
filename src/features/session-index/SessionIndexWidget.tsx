import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { JsonObject } from '../../../shared/types.ts'
import { CompactingIcon } from '../../components/CompactingIcon.tsx'
import { Tooltip } from '../../components/Tooltip.tsx'
import type { ConversationNavigationTarget } from '../conversation/conversation-navigation.ts'
import { formatTokens } from '../conversation/message-usage.ts'
import {
  sessionIndexEntries,
  type SessionIndexEntry,
  type SessionIndexItem,
  type SessionIndexMetrics,
} from './session-index.ts'

interface SessionIndexProps {
  activeSessionId: string
  messages: readonly JsonObject[]
  onNavigate: (target: ConversationNavigationTarget) => void
  requestDurations: ReadonlyMap<number, number>
  sessionMessagesAvailable: boolean
}

/** Opens the current conversation's outline without consuming sidebar space. */
export function SessionIndexOverlay(props: SessionIndexProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const [panelMaxHeight, setPanelMaxHeight] = useState<number>()

  useLayoutEffect(() => {
    if (!open) return
    const updatePanelHeight = (): void => {
      const trigger = triggerRef.current
      if (!trigger) return
      const panelTop = trigger.getBoundingClientRect().bottom + 6
      setPanelMaxHeight(Math.max(96, window.innerHeight - panelTop - 10))
    }
    updatePanelHeight()
    window.addEventListener('resize', updatePanelHeight)
    return () => window.removeEventListener('resize', updatePanelHeight)
  }, [open])

  useEffect(() => {
    if (!open) return
    const closeOnOutsidePointer = (event: PointerEvent): void => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    const closeOnEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', closeOnOutsidePointer)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  return (
    <div className='session-index-overlay' ref={rootRef}>
      <Tooltip label={`${open ? 'Close' : 'Open'} conversation outline`}>
        <button
          aria-controls={open ? panelId : undefined}
          aria-expanded={open}
          aria-haspopup='dialog'
          aria-label={`${open ? 'Close' : 'Open'} conversation outline`}
          className='session-index-trigger'
          onClick={() => setOpen((current) => !current)}
          ref={triggerRef}
          type='button'
        >
          <OutlineIcon />
        </button>
      </Tooltip>
      {open && (
        <section
          aria-label='Conversation outline'
          className='session-index-panel'
          id={panelId}
          role='dialog'
          style={{ maxHeight: panelMaxHeight }}
        >
          <SessionIndexWidget
            {...props}
            onNavigate={(target) => {
              setOpen(false)
              props.onNavigate(target)
            }}
          />
        </section>
      )}
    </div>
  )
}

/** Lists the current session's turns and checkpoints as navigable outline anchors. */
export function SessionIndexWidget(
  {
    activeSessionId,
    messages,
    onNavigate,
    requestDurations,
    sessionMessagesAvailable,
  }: SessionIndexProps,
) {
  const entries = useMemo(
    () => sessionIndexEntries(messages, { requestDurations }),
    [messages, requestDurations],
  )
  const turns = entries.filter((entry) => entry.kind === 'turn').length
  const compactions = entries.length - turns
  const subtitle = !activeSessionId
    ? 'No session selected'
    : !sessionMessagesAvailable
    ? 'Loading conversation…'
    : entries.length === 0
    ? 'No conversation entries yet'
    : `${pluralCount(turns, 'turn')}${
      compactions > 0 ? ` · ${pluralCount(compactions, 'compaction')}` : ''
    }`

  return (
    <>
      <header className='session-index-header'>
        <div>
          <strong>Outline</strong>
          <span>{subtitle}</span>
        </div>
      </header>
      <div className='session-index-content'>
        <div className='session-index'>
          {!activeSessionId
            ? <p className='session-index-empty'>Choose a session to see its outline.</p>
            : !sessionMessagesAvailable
            ? <p className='session-index-empty' role='status'>Loading conversation outline…</p>
            : entries.length === 0
            ? <p className='session-index-empty'>No conversation entries in this session yet.</p>
            : (
              <ol aria-label='Conversation outline' className='session-index-list'>
                {entries.map((entry) => (
                  <SessionOutlineItem
                    entry={entry}
                    key={`${entry.kind}:${entry.messageIndex}`}
                    onNavigate={onNavigate}
                  />
                ))}
              </ol>
            )}
        </div>
      </div>
    </>
  )
}

function SessionOutlineItem(
  { entry, onNavigate }: {
    entry: SessionIndexItem
    onNavigate: (target: ConversationNavigationTarget) => void
  },
) {
  const time = timeForDisplay(entry.timestamp)
  if (entry.kind === 'compaction') {
    const detail = formatCompactionSummary(entry)
    return (
      <li className='session-index-compaction'>
        <button
          aria-label={`Go to context compaction${detail ? `: ${detail}` : ''}`}
          onClick={() => onNavigate({ kind: 'message', index: entry.messageIndex })}
          title={detail || 'Context compaction checkpoint'}
          type='button'
        >
          <span aria-hidden='true' className='session-index-compaction-marker'>
            <CompactingIcon />
          </span>
          <span className='session-index-copy'>
            <strong>Context compacted</strong>
            {detail && <span className='session-index-compaction-detail'>{detail}</span>}
            {time && (
              <span className='session-index-when'>
                <time dateTime={time.dateTime}>{time.label}</time>
              </span>
            )}
          </span>
        </button>
      </li>
    )
  }

  return (
    <li>
      <button
        aria-label={`Go to user message ${entry.number}: ${entry.preview}${
          entry.assistant ? `. Response: ${entry.assistant.preview}` : ''
        }`}
        onClick={() => onNavigate({ kind: 'message', index: entry.messageIndex })}
        title={entry.preview}
        type='button'
      >
        <span aria-hidden='true' className='session-index-number'>
          {entry.number}
        </span>
        <span className='session-index-copy'>
          <strong>{entry.preview}</strong>
          {entry.assistant && (
            <span aria-hidden='true' className='session-index-response'>
              {entry.assistant.preview}
            </span>
          )}
          {(entry.metrics || entry.models) && (
            <span aria-hidden='true' className='session-index-meta'>
              {formatTurnSummary(entry)}
            </span>
          )}
          {(time || entry.metrics?.durationMs !== undefined) && (
            <span className='session-index-when'>
              {time && <time dateTime={time.dateTime}>{time.label}</time>}
              {entry.metrics?.durationMs !== undefined && (
                <span aria-hidden='true'>
                  ({formatDurationLabel(
                    entry
                      .metrics
                      .durationMs,
                  )})
                </span>
              )}
            </span>
          )}
        </span>
      </button>
    </li>
  )
}

function formatCompactionSummary(
  entry: Extract<SessionIndexItem, { kind: 'compaction' }>,
): string {
  const parts: string[] = []
  if (entry.tokensBefore !== undefined)
    parts.push(`${formatTokens(entry.tokensBefore)} tokens before`)
  if (entry.readFiles > 0)
    parts.push(`${entry.readFiles} read`)
  if (entry.modifiedFiles > 0)
    parts.push(`${entry.modifiedFiles} modified`)
  return parts.join(' · ')
}

function pluralCount(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/** Joins turn activity, model usage, and reasoning effort into one compact summary line. */
function formatTurnSummary(entry: SessionIndexEntry): string {
  return [
    formatTurnMetrics(entry.metrics),
    entry.models?.join(' → '),
    entry.thinkingLevels?.join(' → '),
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
}

/** Builds a compact, monospace summary of what the agent did during one turn. */
function formatTurnMetrics(metrics: SessionIndexMetrics | undefined): string {
  if (!metrics) return ''
  const count = (value: number, word: string) => `${value} ${word}${value === 1 ? '' : 's'}`
  const parts: string[] = []
  if (metrics.turns > 0) parts.push(count(metrics.turns, 'turn'))
  if (metrics.toolCalls > 0) {
    const failed = metrics.failedToolCalls > 0 ? ` (${metrics.failedToolCalls} failed)` : ''
    parts.push(`${count(metrics.toolCalls, 'tool call')}${failed}`)
  }
  const totalIn = metrics.cacheMiss + metrics.cacheRead + metrics.cacheWrite
  if (totalIn > 0) {
    const cachedPercent = metrics.cacheRead > 0
      ? ` (${Math.round(metrics.cacheRead / totalIn * 100)}% cached)`
      : ''
    parts.push(`in ${formatTokens(totalIn)}${cachedPercent}`)
  }
  if (metrics.output > 0) parts.push(`out ${formatTokens(metrics.output)}`)
  return parts.join(' · ')
}

/** Formats a duration in minutes and seconds, keeping index rows readable. */
function formatDurationLabel(durationMs: number): string {
  if (durationMs < 1_000) return `${Math.round(durationMs)} ms`
  const totalSeconds = Math.round(durationMs / 1_000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, '0')}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
}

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

function timeForDisplay(
  timestamp: number | undefined,
): { dateTime: string; label: string } | undefined {
  if (timestamp === undefined) return undefined
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return undefined
  return {
    dateTime: date.toISOString(),
    label: date.toLocaleString(navigator.language, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }),
  }
}
