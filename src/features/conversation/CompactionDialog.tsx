import { useEffect, useMemo, useState } from 'react'
import type { PiCompactionPromptsReport } from '../../../shared/pi-compaction-prompts.ts'
import type { PiSettingsSnapshot } from '../../../shared/pi-settings.ts'
import type { JsonObject, SessionEnvironmentSnapshot } from '../../../shared/types.ts'
import { CapturedText, CompactionFact } from './CompactionDetails.tsx'
import { CompactionGuide } from './CompactionGuide.tsx'
import { type ContextComposition, contextComposition } from './context-composition.ts'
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
  /** Session environment report; supplies the system prompt and tool-definition sizes. */
  environment?: SessionEnvironmentSnapshot | null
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
  environment,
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
  const [tab, setTab] = useState<'overview' | 'guide' | 'instructions'>('overview')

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
  const composition = useMemo(
    () => contextComposition(messages, environment),
    [environment, messages],
  )
  const historyTokens = composition.historyTokens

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
            aria-selected={tab === 'overview'}
            onClick={() => setTab('overview')}
            role='tab'
            type='button'
          >
            Context & compaction
          </button>
          <button
            aria-selected={tab === 'guide'}
            onClick={() => setTab('guide')}
            role='tab'
            type='button'
          >
            How it works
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
        {tab === 'guide' && (
          <div className='compaction-dialog-content' role='tabpanel'>
            <CompactionGuide
              hasPreviousSummary={Boolean(previous)}
              keepRecentTokens={settings?.keepRecentTokens}
              maxTokens={maxTokens}
              modelLabel={modelLabel}
              thinkingLevel={reasoning}
              threshold={settings?.autoEnabled === false ? undefined : threshold}
            />
          </div>
        )}
        {tab === 'instructions' && (
          <div className='compaction-dialog-content' role='tabpanel'>
            <PiInstructions onError={onError} onLoad={onLoadPrompts} />
          </div>
        )}
        <div className='compaction-dialog-content' hidden={tab !== 'overview'} role='tabpanel'>
          <ContextOverview
            autoEnabled={settings?.autoEnabled}
            composition={composition}
            contextWindow={contextWindow}
            environmentLoaded={Boolean(environment)}
            threshold={threshold}
            tokens={tokens}
          />

          <section className='compaction-section' aria-label='If you compact now'>
            <div className='compaction-section-heading'>
              <h3>If you compact now</h3>
            </div>
            <dl className='compaction-facts'>
              <CompactionFact
                label='Kept verbatim'
                value={settings
                  ? `Newest ~${formatCompactionTokens(settings.keepRecentTokens)} tokens`
                  : '…'}
              />
              <CompactionFact
                label='Summarized'
                value={settings
                  ? `~${
                    formatCompactionTokens(
                      Math.max(0, historyTokens - settings.keepRecentTokens),
                    )
                  } tokens of older messages`
                  : '…'}
              />
              <CompactionFact
                label='Previous summary'
                value={previous
                  ? `${formatCompactionChars(previous.summaryChars)} (~${
                    formatCompactionTokens(previousSummaryTokens ?? 0)
                  } tokens), updated`
                  : 'None'}
                wrap
              />
              <CompactionFact label='Compactions so far' value={String(previous?.count ?? 0)} />
              {modelLabel && <CompactionFact label='Summary model' value={modelLabel} wrap />}
              <CompactionFact
                label='Output limit'
                value={maxTokens === undefined
                  ? 'Unknown'
                  : `${maxTokens.toLocaleString()} tokens, incl. reasoning`}
                wrap
              />
            </dl>
            {summaryAtRisk && (
              <p className='compaction-dialog-warning'>
                Pi rewrites the previous summary in full; with reasoning it may exceed the output
                limit and fail. Lower reasoning or ask for a shorter summary.
              </p>
            )}
            {piSettingsError && <p className='compaction-settings-error'>{piSettingsError}</p>}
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

/** What the model currently sees: usage against the window and an estimated breakdown. */
function ContextOverview({
  autoEnabled,
  composition,
  contextWindow,
  environmentLoaded,
  threshold,
  tokens,
}: {
  autoEnabled?: boolean
  composition: ContextComposition
  contextWindow?: number
  environmentLoaded: boolean
  threshold?: number
  tokens?: number
}) {
  const percent = tokens !== undefined && contextWindow ? tokens / contextWindow * 100 : undefined
  const thresholdPercent = threshold !== undefined && contextWindow && autoEnabled !== false
    ? threshold / contextWindow * 100
    : undefined
  const total = composition.totalTokens
  return (
    <section className='compaction-section' aria-label='Current context'>
      <div className='compaction-section-heading'>
        <h3>Current context</h3>
        <span className='compaction-duration'>
          {composition.since === 'compaction' ? 'since the last compaction' : 'whole session'}
        </span>
      </div>
      <div className='context-usage-summary'>
        <div className='context-usage-figures'>
          <strong>{tokens === undefined ? 'Unknown' : tokens.toLocaleString()}</strong>
          <span>
            {contextWindow === undefined ? '' : ` of ${contextWindow.toLocaleString()} tokens`}
            {percent === undefined ? '' : ` · ${Math.round(percent)}%`}
          </span>
          <small>
            {autoEnabled === false
              ? 'Automatic compaction is off'
              : threshold === undefined
              ? ''
              : `Automatic compaction at ${threshold.toLocaleString()}${
                tokens === undefined
                  ? ''
                  : tokens >= threshold
                  ? ' (already over)'
                  : ` (${formatCompactionTokens(threshold - tokens)} to go)`
              }`}
          </small>
        </div>
        <div className='context-usage-bar' aria-hidden='true'>
          <span style={{ width: `${Math.min(100, percent ?? 0)}%` }} />
          {thresholdPercent !== undefined && <i style={{ left: `${thresholdPercent}%` }} />}
        </div>
      </div>
      {total > 0 && (
        <>
          <p className='context-composition-caption'>What the model sees, by source</p>
          <table className='context-composition'>
            <thead>
              <tr>
                <th scope='col'>Part</th>
                <th scope='col'>Items</th>
                <th scope='col'>Tokens</th>
                <th className='context-composition-share' colSpan={2} scope='col'>Share</th>
              </tr>
            </thead>
            <tbody>
              {composition.parts.map((part) => (
                <tr key={part.id}>
                  <th
                    scope='row'
                    title={part.id === 'reasoning'
                      ? 'Some providers drop earlier reasoning'
                      : undefined}
                  >
                    <i aria-hidden='true' className={`context-part-${part.id}`} />
                    {part.label}
                  </th>
                  <td>
                    {part.count?.toLocaleString() ?? ''}
                    {part.images
                      ? `${part.count ? ' · ' : ''}${part.images} image${
                        part.images === 1 ? '' : 's'
                      }`
                      : ''}
                  </td>
                  <td
                    title={part.estimatedShare > estimatedMarkShare
                      ? `${Math.round(part.estimatedShare * 100)}% estimated`
                      : 'Measured'}
                  >
                    {part.estimatedShare > estimatedMarkShare ? '~' : ''}
                    {formatCompactionTokens(part.tokens)}
                  </td>
                  <td className='context-composition-bar-cell'>
                    <span aria-hidden='true' className='context-composition-track'>
                      <span
                        className={`context-part-${part.id}`}
                        style={{ width: `${part.tokens / total * 100}%` }}
                      />
                    </span>
                  </td>
                  <td>{share(part.tokens, total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <p className='compaction-settings-note'>
        <span title='Totals from response usage; split by characters'>
          {Math.round(composition.measuredShare * 100)}% measured
        </span>
        {' · '}
        <span title='Estimated at 4 characters per token'>~ estimated</span>
        {composition.approximate ? ' · scope approximate' : ''}
        {environmentLoaded ? '' : ' · system prompt pending'}
      </p>
    </section>
  )
}

/** Rows with more than this estimated share show a `~`. */
const estimatedMarkShare = 0.1

function share(part: number, total: number): string {
  const percent = part / total * 100
  return percent < 1 ? '<1%' : `${Math.round(percent)}%`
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
