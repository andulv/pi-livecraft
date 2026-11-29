import { useEffect, useMemo, useState } from 'react'
import type { PiCompactionPromptsReport } from '../../../shared/pi-compaction-prompts.ts'
import type { PiSettingsSnapshot } from '../../../shared/pi-settings.ts'
import type { JsonObject } from '../../../shared/types.ts'
import { CapturedText, CompactionFact } from './CompactionDetails.tsx'
import {
  compactionRecord,
  compactionSettings,
  formatCompactionChars,
  formatCompactionTokens,
} from './compaction.ts'

export interface ManualCompactionOptions {
  customInstructions?: string
  /** Reasoning level for the summary request; the session level is restored afterwards. */
  thinkingLevel?: string
}

interface CompactionDialogProps {
  autoCompactionEnabled?: boolean
  compacting: boolean
  contextUsage?: JsonObject
  messages: JsonObject[]
  /** The session's model (`state.model`) and its catalog entry, which carries the limits. */
  model?: JsonObject
  modelInfo?: JsonObject
  onClose: () => void
  onCompact: (options: ManualCompactionOptions) => void
  onError: (cause: unknown) => void
  onLoadPrompts: () => Promise<PiCompactionPromptsReport>
  onOpenPiSettings: () => void
  onRequestPiSettings: () => void
  onSetAutoCompaction: (enabled: boolean) => void
  piSettings: PiSettingsSnapshot | null
  piSettingsError: string | null
  running: boolean
  thinkingLevel: string
  thinkingLevels: string[]
}

/** Above this share of the output limit, rewriting the previous summary risks the token cap. */
const summaryRiskShare = 0.5

/** Starts a manual compaction with Pi's per-run options, next to the facts that shape it. */
export function CompactionDialog({
  autoCompactionEnabled,
  compacting,
  contextUsage,
  messages,
  model,
  modelInfo,
  onClose,
  onCompact,
  onError,
  onLoadPrompts,
  onOpenPiSettings,
  onRequestPiSettings,
  onSetAutoCompaction,
  piSettings,
  piSettingsError,
  running,
  thinkingLevel,
  thinkingLevels,
}: CompactionDialogProps) {
  const [focus, setFocus] = useState('')
  const [reasoning, setReasoning] = useState(thinkingLevel)
  const [tab, setTab] = useState<'compact' | 'instructions'>('compact')

  useEffect(() => {
    onRequestPiSettings()
  }, [onRequestPiSettings])

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onClose])

  const settings = compactionSettings(piSettings, model, autoCompactionEnabled)
  const tokens = number(contextUsage?.tokens)
  const contextWindow = number(contextUsage?.contextWindow) ?? number(modelInfo?.contextWindow)
  const maxTokens = number(modelInfo?.maxTokens)
  const threshold = contextWindow !== undefined && settings
    ? contextWindow - settings.reserveTokens
    : undefined
  const previous = useMemo(() => previousCompaction(messages), [messages])
  const previousSummaryTokens = previous ? Math.round(previous.summaryChars / 4) : undefined
  const summaryAtRisk = previousSummaryTokens !== undefined && maxTokens !== undefined
    && previousSummaryTokens > maxTokens * summaryRiskShare
  const modelLabel = typeof model?.provider === 'string' && typeof model.id === 'string'
    ? `${model.provider}/${model.id}`
    : undefined
  const levels = thinkingLevels.length ? thinkingLevels : [thinkingLevel]

  function submit(): void {
    const customInstructions = focus.trim()
    onCompact({
      ...(customInstructions ? { customInstructions } : {}),
      ...(reasoning !== thinkingLevel ? { thinkingLevel: reasoning } : {}),
    })
  }

  return (
    <div
      className='settings-backdrop compaction-dialog-backdrop'
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) onClose()
      }}
    >
      <section
        aria-labelledby='compaction-dialog-title'
        aria-modal='true'
        className='settings-panel compaction-dialog'
        role='dialog'
      >
        <header>
          <div>
            <span>Context</span>
            <h2 id='compaction-dialog-title'>Compact context</h2>
          </div>
          <button aria-label='Close' onClick={onClose} type='button'>×</button>
        </header>
        <div className='settings-tab-bar' role='tablist'>
          <button
            aria-selected={tab === 'compact'}
            onClick={() => setTab('compact')}
            role='tab'
            type='button'
          >
            Compact
          </button>
          <button
            aria-selected={tab === 'instructions'}
            onClick={() => setTab('instructions')}
            role='tab'
            type='button'
          >
            Pi instructions
          </button>
        </div>
        {tab === 'instructions' && (
          <div className='compaction-dialog-content' role='tabpanel'>
            <PiInstructions onError={onError} onLoad={onLoadPrompts} />
          </div>
        )}
        <div className='compaction-dialog-content' hidden={tab !== 'compact'} role='tabpanel'>
          <section className='compaction-section' aria-label='Current state'>
            <div className='compaction-section-heading'>
              <h3>Now</h3>
            </div>
            <dl className='compaction-facts compaction-dialog-facts'>
              <CompactionFact
                label='Context'
                value={tokens !== undefined && contextWindow !== undefined
                  ? `${tokens.toLocaleString()} / ${contextWindow.toLocaleString()} (${
                    Math.round(tokens / contextWindow * 100)
                  }%)`
                  : contextWindow !== undefined
                  ? `Unknown / ${contextWindow.toLocaleString()} tokens`
                  : 'Unknown'}
              />
              <CompactionFact
                label='Automatic at'
                value={settings && !settings.autoEnabled
                  ? 'Off for this session'
                  : threshold === undefined
                  ? 'Unknown'
                  : `${threshold.toLocaleString()} tokens${
                    tokens === undefined
                      ? ''
                      : tokens >= threshold
                      ? ' (already over)'
                      : ` (${formatCompactionTokens(threshold - tokens)} to go)`
                  }`}
              />
              {modelLabel && <CompactionFact label='Summary model' value={modelLabel} wrap />}
              <CompactionFact
                label='Output limit'
                value={maxTokens === undefined
                  ? 'Unknown'
                  : `${maxTokens.toLocaleString()} tokens, shared with reasoning`}
                wrap
              />
              <CompactionFact
                label='Previous'
                value={previous
                  ? `${previous.count} so far; last summary ${
                    formatCompactionChars(previous.summaryChars)
                  } (~${formatCompactionTokens(previousSummaryTokens ?? 0)} tokens)`
                  : 'None: Pi writes a first summary'}
                wrap
              />
              {settings && (
                <CompactionFact
                  label='Kept verbatim'
                  value={`Newest ~${formatCompactionTokens(settings.keepRecentTokens)} tokens`}
                />
              )}
            </dl>
            {summaryAtRisk && (
              <p className='compaction-dialog-warning'>
                Pi rewrites the previous summary in full; with reasoning it may exceed the output
                limit and fail. Lower reasoning or ask for a shorter summary.
              </p>
            )}
            {piSettingsError && <p className='compaction-settings-error'>{piSettingsError}</p>}
          </section>

          <section className='compaction-section' aria-label='This compaction'>
            <div className='compaction-section-heading'>
              <h3>This compaction</h3>
            </div>
            <label className='compaction-dialog-focus'>
              <span>Focus</span>
              <textarea
                autoFocus
                onChange={(event) => setFocus(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !compacting) {
                    event.preventDefault()
                    submit()
                  }
                }}
                placeholder='Optional, e.g. keep API decisions; keep the summary short'
                rows={3}
                value={focus}
              />
            </label>
            <div className='pi-setting-row'>
              <span className='pi-setting-label'>
                Reasoning
                <small>For the summary request; the session level is restored afterwards.</small>
              </span>
              <span className='pi-setting-control'>
                <select
                  aria-label='Reasoning for this compaction'
                  onChange={(event) => setReasoning(event.target.value)}
                  value={reasoning}
                >
                  {levels.map((level) => (
                    <option key={level} value={level}>
                      {level === thinkingLevel ? `${level} (current)` : level}
                    </option>
                  ))}
                </select>
              </span>
            </div>
          </section>

          <section className='compaction-section' aria-label='Compaction settings'>
            <div className='compaction-section-heading'>
              <h3>Settings</h3>
            </div>
            <div className='pi-setting-row'>
              <span className='pi-setting-label'>
                Automatic compaction
                <small>This session; also covers overflow recovery.</small>
              </span>
              <span className='pi-setting-control'>
                <select
                  aria-label='Automatic compaction'
                  disabled={autoCompactionEnabled === undefined}
                  onChange={(event) => onSetAutoCompaction(event.target.value === 'on')}
                  value={autoCompactionEnabled === false ? 'off' : 'on'}
                >
                  <option value='on'>On</option>
                  <option value='off'>Off</option>
                </select>
              </span>
            </div>
            <div className='pi-setting-row'>
              <span className='pi-setting-label'>
                Reserve · Keep recent
                <small>Pi settings, read when a session starts.</small>
              </span>
              <span className='pi-setting-control'>
                <span className='compaction-dialog-value'>
                  {settings
                    ? `${formatCompactionTokens(settings.reserveTokens)} · ${
                      formatCompactionTokens(settings.keepRecentTokens)
                    }${settings.modelOverride ? ' (model rule)' : ''}`
                    : '…'}
                </span>
                <button
                  className='compaction-settings-action'
                  onClick={onOpenPiSettings}
                  type='button'
                >
                  Edit
                </button>
              </span>
            </div>
          </section>
        </div>
        <footer>
          <span className='compaction-dialog-note'>
            {compacting
              ? 'A compaction is already running.'
              : running
              ? 'Stops the current response first.'
              : ''}
          </span>
          <div className='compaction-dialog-actions'>
            <button onClick={onClose} type='button'>Cancel</button>
            <button className='primary' disabled={compacting} onClick={submit} type='button'>
              Compact now
            </button>
          </div>
        </footer>
      </section>
    </div>
  )
}

type PromptsState =
  | { status: 'loading' }
  | { status: 'loaded'; report: PiCompactionPromptsReport }
  | { status: 'error'; message: string }

/** Pi's fixed compaction instructions, read on request from the installed Pi package. */
function PiInstructions(
  { onError, onLoad }: {
    onError: (cause: unknown) => void
    onLoad: () => Promise<PiCompactionPromptsReport>
  },
) {
  const [state, setState] = useState<PromptsState>({ status: 'loading' })
  useEffect(() => {
    let current = true
    onLoad()
      .then((report) => {
        if (current) setState({ status: 'loaded', report })
      })
      .catch((cause: unknown) => {
        if (current) {
          setState({
            status: 'error',
            message: cause instanceof Error ? cause.message : String(cause),
          })
        }
      })
    return () => {
      current = false
    }
  }, [onLoad])
  if (state.status === 'loading')
    return <p className='compaction-empty'>Reading Pi’s installed code…</p>
  if (state.status === 'error')
    return (
      <p className='compaction-settings-error'>Could not read Pi’s instructions: {state.message}</p>
    )
  const { report } = state
  return (
    <section className='compaction-section compaction-instructions' aria-label='Pi instructions'>
      <p className='compaction-settings-note'>
        {report
            .version
          ? `Pi ${report.version}`
          : 'Pi'}
        {report
            .sources
            .length
          ? `, read from ${
            report
              .sources
              .join(', ')
          }`
          : ''}. Pi does not expose these texts, so a Pi update may move them. Each request sends
        the system prompt and one message: <code>&lt;conversation&gt;</code>,{' '}
        <code>&lt;previous-summary&gt;</code>{' '}
        when updating, the instructions below, then “Additional focus: …”.
      </p>
      {report
        .error && (
        <p className='compaction-settings-error'>{report.error}</p>
      )}
      {report.prompts.map((prompt) =>
        prompt.text === undefined
          ? (
            <p
              className='compaction-settings-error'
              key={prompt.id}
            >
              {prompt.label}: {prompt.error}
            </p>
          )
          : (
            <CapturedText
              key={prompt.id}
              label={prompt.label}
              onError={onError}
              text={prompt.text}
            />
          )
      )}
    </section>
  )
}

function previousCompaction(
  messages: JsonObject[],
): { count: number; summaryChars: number } | undefined {
  let count = 0
  let summaryChars: number | undefined
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.customType !== 'compaction') continue
    const record = compactionRecord(message)
    if (!record) continue
    count += 1
    summaryChars ??= record.summary.length
  }
  return summaryChars === undefined ? undefined : { count, summaryChars }
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
