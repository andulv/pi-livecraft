import { memo, useEffect, useMemo, useState, type SyntheticEvent } from 'react'
import type { PiSettingsSnapshot } from '../../../shared/pi-settings.ts'
import type { JsonObject } from '../../../shared/types.ts'
import { isObject } from '../../../shared/is-object.ts'
import { CompactingIcon } from '../../components/CompactingIcon.tsx'
import type { CompactionInputCapture } from '../../../shared/compaction-run.ts'
import { CopyButton } from './CopyButton.tsx'
import { Markdown } from './Markdown.tsx'
import {
  CompactionFact,
  CompactionInputSection,
  CompactionRunConfiguration,
  CompactionSystemMessage,
} from './CompactionDetails.tsx'
import {
  compactionRecord,
  compactionSettings,
  formatCompactionChars as chars,
  formatCompactionDuration,
  formatCompactionTokens,
  isCompactionActive,
  type CompactionOperation,
  operationFromRun,
} from './compaction.ts'

interface CompactionCardProps {
  autoCompactionEnabled?: boolean
  live?: boolean
  message?: JsonObject
  model?: JsonObject
  onError: (cause: unknown) => void
  onLoadCompactionInput?: (runId: string) => Promise<CompactionInputCapture>
  onOpenPiSettings?: () => void
  onRequestPiSettings?: () => void
  operation?: CompactionOperation | null
  piSettings?: PiSettingsSnapshot | null
  piSettingsError?: string | null
  piSettingsLoading?: boolean
}

/** Presents Pi compaction as a compact, inspectable operation rather than a message wall. */
export const CompactionCard = memo(function CompactionCard({
  autoCompactionEnabled,
  live = false,
  message,
  model,
  onError,
  onLoadCompactionInput,
  onOpenPiSettings,
  onRequestPiSettings,
  operation: liveOperation,
  piSettings = null,
  piSettingsError,
  piSettingsLoading = false,
}: CompactionCardProps) {
  const [expanded, setExpanded] = useState(false)
  const record = useMemo(() => message ? compactionRecord(message) : null, [message])
  const run = record?.run
  // Historical cards rebuild their finished lifecycle (trigger, timing, outcome) from telemetry.
  const operation = useMemo(
    () =>
      liveOperation && isCompactionActive(liveOperation)
        ? liveOperation
        : run
        ? { ...liveOperation, ...operationFromRun(run), result: liveOperation?.result }
        : liveOperation,
    [liveOperation, run],
  )
  const now = useElapsedTime(operation)
  const result = operation?.result
  const summary = record?.summary ?? result?.summary
  const tokensBefore = result?.tokensBefore ?? record?.tokensBefore
  const estimatedTokensAfter = result?.estimatedTokensAfter
  const durationMs = operation?.startedAt === undefined
    ? undefined
    : (operation.endedAt ?? now) - operation.startedAt
  const durationLabel = durationMs === undefined
    ? undefined
    : formatCompactionDuration(durationMs)
  const running = isCompactionActive(operation ?? null) && operation !== null
  const headerDurationLabel = durationLabel === undefined
    ? undefined
    : running
    ? `${durationLabel} elapsed`
    : `Took ${durationLabel}`
  const status = operation?.status === 'unknown' && record ? 'succeeded' : operation?.status
    ?? 'succeeded'
  const reason = operation?.reason
  const details = result?.details ?? record?.details
  const readFiles = stringList(details?.readFiles)
  const modifiedFiles = stringList(details?.modifiedFiles)
  const settings = compactionSettings(piSettings, model, autoCompactionEnabled)
  const savedPercent = tokensBefore !== undefined && estimatedTokensAfter !== undefined
      && tokensBefore > 0
    ? Math.max(0, Math.round((tokensBefore - estimatedTokensAfter) / tokensBefore * 100))
    : undefined
  const usage = result?.usage ?? record?.usage
  const headerUsage = usage ? compactionUsageLabel(usage) : undefined
  const sentChars = run?.input?.serializedChars === undefined
    ? undefined
    : run.input.serializedChars + (run.input.turnPrefixSerializedChars ?? 0)
  const statusLabel = compactionStatusLabel(operation, now, Boolean(record))
  const reasonLabel = compactionReasonLabel(reason, record?.fromHook === true)
  const headerTokens = tokensBefore === undefined
    ? undefined
    : estimatedTokensAfter === undefined
    ? `context ${formatCompactionTokens(tokensBefore)}`
    : `context ${formatCompactionTokens(tokensBefore)} → ~${
      formatCompactionTokens(estimatedTokensAfter)
    }`

  function toggle(event: SyntheticEvent<HTMLDetailsElement>): void {
    const next = event.currentTarget.open
    setExpanded(next)
    if (next && piSettings === null && !piSettingsLoading) onRequestPiSettings?.()
  }

  return (
    <details
      aria-label={`Context compaction: ${statusLabel}`}
      className={`compaction-card is-${status}${running ? ' running' : ''}${live ? ' live' : ''}`}
      onToggle={toggle}
      open={expanded}
    >
      <summary
        aria-label={`Context compaction: ${statusLabel}${reasonLabel ? `, ${reasonLabel}` : ''}${
          headerUsage ? `, summary model ${headerUsage.description}` : ''
        }${headerDurationLabel ? `, ${headerDurationLabel}` : ''}`}
        className='compaction-heading'
      >
        <span aria-hidden='true' className='compaction-icon'>
          <CompactingIcon />
        </span>
        <span className='compaction-title'>Context compaction</span>
        <span aria-hidden='true' className='compaction-status'>
          {statusLabel}
        </span>
        {operation && (
          <span
            aria-live='polite'
            className='compaction-status-announcement'
            role='status'
          >
            {compactionStatusAnnouncement(operation, Boolean(record))}
          </span>
        )}
        <span className='compaction-header-meta' aria-hidden='true'>
          {reasonLabel && <span className='compaction-reason-label'>{reasonLabel}</span>}
          {headerTokens && <span className='compaction-token-label'>{headerTokens}</span>}
          {headerUsage && (
            <span className='compaction-usage-label' title={headerUsage.description}>
              {headerUsage.label}
            </span>
          )}
          {headerDurationLabel && (
            <span className='compaction-duration-label'>{headerDurationLabel}</span>
          )}
        </span>
        <span aria-hidden='true' className='compaction-chevron'>⌄</span>
      </summary>
      {expanded && (
        <div className='compaction-body'>
          <section className='compaction-section' aria-label='Compaction progress'>
            <div className='compaction-section-heading'>
              <h3>Operation</h3>
              {durationMs !== undefined && (
                <span className='compaction-duration'>
                  {durationLabel} {running ? 'elapsed' : 'total'}
                </span>
              )}
            </div>
            <dl className='compaction-facts'>
              <CompactionFact label='Status' value={statusLabel} />
              {record?.timestamp !== undefined && (
                <CompactionFact
                  label={status === 'succeeded' ? 'Completed' : 'Ended'}
                  value={new Date(record.timestamp).toLocaleString()}
                />
              )}
              {durationMs === undefined && (record || operation) && (
                <CompactionFact
                  label='Elapsed'
                  value={record && !running ? 'Not persisted by Pi' : 'Start time unavailable'}
                />
              )}
              {reasonLabel
                ? <CompactionFact label='Trigger' value={reasonLabel} />
                : record && <CompactionFact label='Trigger' value='Not recorded by Pi' />}
              {operation?.customInstructions && (
                <CompactionFact
                  label='Focus'
                  value={operation.customInstructions}
                  wrap
                />
              )}
              {operation?.retry && (
                <CompactionFact
                  label='Retry'
                  value={retryDescription(operation, now)}
                  wrap
                />
              )}
              {operation?.willRetry && (
                <CompactionFact label='Next step' value='Pi will retry the original prompt.' />
              )}
              {operation?.errorMessage && (
                <CompactionFact
                  label='Error'
                  value={operation.errorMessage}
                  wrap
                />
              )}
            </dl>
          </section>

          {run && <CompactionRunConfiguration run={run} tokensBefore={tokensBefore} />}

          {run && (
            <CompactionInputSection
              onError={onError}
              onLoadCompactionInput={onLoadCompactionInput}
              run={run}
            />
          )}

          {(tokensBefore !== undefined || estimatedTokensAfter !== undefined
            || result?.firstKeptEntryId || record?.firstKeptEntryId || usage) && (
            <section className='compaction-section' aria-label='Compaction result'>
              <div className='compaction-section-heading'>
                <h3>Context change</h3>
                {savedPercent !== undefined && savedPercent > 0 && (
                  <span className='compaction-saving'>−{savedPercent}% context</span>
                )}
              </div>
              <dl className='compaction-facts'>
                {tokensBefore !== undefined && (
                  <CompactionFact
                    label='Before'
                    value={`${tokensBefore.toLocaleString()} tokens`}
                  />
                )}
                {estimatedTokensAfter !== undefined
                  ? (
                    <CompactionFact
                      label='After'
                      value={`~${estimatedTokensAfter.toLocaleString()} tokens`}
                    />
                  )
                  : record && <CompactionFact label='After' value='Not persisted by Pi' />}
                {(result
                  ?.firstKeptEntryId || record
                  ?.firstKeptEntryId) && (
                  <>
                    <CompactionFact
                      label='Scope'
                      value='Earlier active history is summarized; the boundary and newer entries are kept.'
                      wrap
                    />
                    <CompactionFact
                      label='Retained from'
                      value={result?.firstKeptEntryId ?? record
                        ?.firstKeptEntryId
                        ?? ''}
                      code
                      wrap
                    />
                  </>
                )}
                {usage && <CompactionUsage usage={usage} />}
                {summary && (
                  <CompactionFact
                    label='Summary size'
                    value={summarySizeLabel(summary.length, sentChars)}
                    wrap
                  />
                )}
                {record
                  ?.entryId && (
                  <CompactionFact
                    code
                    label='Entry'
                    value={record.entryId}
                  />
                )}
                {record
                  ?.parentId && (
                  <CompactionFact
                    code
                    label='After entry'
                    value={record.parentId}
                  />
                )}
              </dl>
              {(readFiles
                    .length > 0 || modifiedFiles
                    .length > 0) && <CompactedFiles modified={modifiedFiles} read={readFiles} />}
            </section>
          )}

          <section className='compaction-section' aria-label='Current compaction settings'>
            <div className='compaction-section-heading'>
              <h3>Current settings</h3>
              {onOpenPiSettings && (
                <button
                  className='compaction-settings-action'
                  onClick={onOpenPiSettings}
                  type='button'
                >
                  Open Pi settings
                </button>
              )}
            </div>
            {settings
              ? (
                <dl className='compaction-facts'>
                  <CompactionFact label='Automatic' value={settings.autoEnabled ? 'On' : 'Off'} />
                  <CompactionFact
                    label='Reserve'
                    value={`${settings.reserveTokens.toLocaleString()} tokens`}
                  />
                  <CompactionFact
                    label='Keep recent'
                    value={`${settings.keepRecentTokens.toLocaleString()} tokens`}
                  />
                  {settings.modelId && (
                    <CompactionFact
                      label='Model rule'
                      value={settings.modelOverride ? settings.modelId : 'Default'}
                      wrap
                    />
                  )}
                </dl>
              )
              : (
                <p className={piSettingsError ? 'compaction-settings-error' : 'compaction-empty'}>
                  {piSettingsError ?? (piSettingsLoading
                    ? 'Loading current Pi settings…'
                    : 'Current Pi settings are not loaded yet.')}
                </p>
              )}
            <p className='compaction-settings-note'>
              {run?.settings
                ? 'Current configuration, for comparison with the run configuration recorded above.'
                : 'These values are current configuration; no settings were recorded with this compaction.'}
            </p>
          </section>

          {record?.systemMessage && (
            <CompactionSystemMessage
              onError={onError}
              systemMessage={record.systemMessage}
            />
          )}

          {summary
            ? (
              <section
                className='compaction-section compaction-output'
                aria-label='Compaction summary'
              >
                <div className='compaction-section-heading'>
                  <h3>Summary</h3>
                  <span className='compaction-duration'>
                    {chars(summary.length)}
                    {record?.fromHook || run?.fromExtension ? '' : ' · ends with Pi’s file lists'}
                  </span>
                  <div className='compaction-output-actions'>
                    <CopyButton
                      label='Copy compaction summary'
                      onError={onError}
                      value={summary}
                    />
                  </div>
                </div>
                <div
                  aria-label='Compaction summary'
                  className='content compaction-summary'
                  role='region'
                  tabIndex={0}
                >
                  <Markdown copyablePre onError={onError}>{summary}</Markdown>
                </div>
              </section>
            )
            : running
            ? <p className='compaction-empty'>Pi is generating the replacement summary.</p>
            : operation?.errorMessage
            ? null
            : (
              <p className='compaction-empty'>
                {operation?.status === 'unknown'
                  ? 'The compaction ended, but this tab did not receive its result. The durable checkpoint is checked separately.'
                  : 'Pi did not attach a readable summary to this entry.'}
              </p>
            )}
        </div>
      )}
    </details>
  )
})

/** Summary length, and its share of the text the summarizer received when recorded. */
function summarySizeLabel(summaryChars: number, sentChars: number | undefined): string {
  if (!sentChars) return chars(summaryChars)
  const percent = summaryChars / sentChars * 100
  const share = percent < 1 ? percent.toFixed(1) : String(Math.round(percent))
  return `${chars(summaryChars)} from ${chars(sentChars)} sent (${share}% of input)`
}

function CompactionUsage({ usage }: { usage: JsonObject }) {
  const input = finiteNumber(usage.input)
  const output = finiteNumber(usage.output)
  const cacheRead = finiteNumber(usage.cacheRead)
  const cacheWrite = finiteNumber(usage.cacheWrite)
  const reasoning = finiteNumber(usage.reasoning)
  const totalTokens = finiteNumber(usage.totalTokens)
  const cost = isObject(usage.cost) ? finiteNumber(usage.cost.total) : undefined
  const costParts = isObject(usage.cost)
    ? [
      costPart('in', usage.cost.input),
      costPart('cache read', usage.cost.cacheRead),
      costPart('cache write', usage.cost.cacheWrite),
      costPart('out', usage.cost.output),
    ]
      .filter(Boolean)
    : []
  return (
    <>
      {(totalTokens !== undefined || input !== undefined || output !== undefined) && (
        <CompactionFact
          label='Summary model'
          value={[
            input !== undefined ? `in ${formatCompactionTokens(input)}` : '',
            cacheRead ? `cache read ${formatCompactionTokens(cacheRead)}` : '',
            cacheWrite ? `cache write ${formatCompactionTokens(cacheWrite)}` : '',
            output !== undefined ? `out ${formatCompactionTokens(output)}` : '',
            reasoning ? `reasoning ${formatCompactionTokens(reasoning)}` : '',
            totalTokens !== undefined ? `${formatCompactionTokens(totalTokens)} total` : '',
          ]
            .filter(Boolean)
            .join(' · ')}
          wrap
        />
      )}
      {cost !== undefined && (
        <CompactionFact
          label='Summary cost'
          value={`${formatCost(cost)}${costParts.length > 1 ? ` (${costParts.join(' · ')})` : ''}`}
          wrap
        />
      )}
    </>
  )
}

/** Summarizes the summary model's own request size; context size before/after is separate. */
function compactionUsageLabel(
  usage: JsonObject,
): { description: string; label: string } | undefined {
  const input = finiteNumber(usage.input)
  const output = finiteNumber(usage.output)
  if (input === undefined && output === undefined) return undefined
  // Cached input is still input sent to the model; Pi reports it separately from `input`.
  const sent = (input ?? 0) + (finiteNumber(usage.cacheRead) ?? 0)
    + (finiteNumber(usage.cacheWrite) ?? 0)
  const parts = [
    input === undefined ? '' : `in ${formatCompactionTokens(sent)}`,
    output === undefined ? '' : `out ${formatCompactionTokens(output)}`,
  ]
    .filter(Boolean)
  return {
    description: `${parts.join(', ')} tokens`,
    label: parts.join(' · '),
  }
}

function costPart(label: string, value: unknown): string {
  const amount = finiteNumber(value)
  return amount ? `${label} ${formatCost(amount)}` : ''
}

function formatCost(cost: number): string {
  return `$${cost.toFixed(cost < 0.01 ? 4 : 2)}`
}

function CompactedFiles({ modified, read }: { modified: string[]; read: string[] }) {
  return (
    <div className='compaction-files' aria-label='Files tracked during compaction'>
      {modified.length > 0 && <CompactedFileList files={modified} label='Modified' />}
      {read.length > 0 && <CompactedFileList files={read} label='Read' />}
    </div>
  )
}

function CompactedFileList({ files, label }: { files: string[]; label: string }) {
  return (
    <div>
      <strong>{label} · {files.length}</strong>
      <ul>
        {files.map((file) => (
          <li key={file}>
            <code title={file}>{file}</code>
          </li>
        ))}
      </ul>
    </div>
  )
}

function useElapsedTime(operation: CompactionOperation | null | undefined): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!operation || !isCompactionActive(operation)) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [operation])
  return now
}

function compactionStatusLabel(
  operation: CompactionOperation | null | undefined,
  now: number,
  hasRecord: boolean,
): string {
  if (!operation) return 'Checkpoint saved'
  if (operation.status === 'preparing') return 'Preparing…'
  if (operation.status === 'retrying') {
    const attempt = retryAttempt(operation)
    if (operation.retry?.stage === 'scheduled') {
      const remaining = retryRemainingSeconds(operation, now)
      return `Retry ${attempt ? `${attempt} ` : ''}${
        remaining === undefined
          ? 'scheduled…'
          : `in ${remaining}s…`
      }`
    }
    return `Retrying summary${attempt ? ` ${attempt}` : ''}…`
  }
  if (operation.status === 'compacting') return 'Generating summary…'
  if (operation.status === 'failed') return 'Failed'
  if (operation.status === 'aborted') return 'Cancelled'
  if (operation.status === 'unknown') return hasRecord ? 'Complete' : 'Outcome unavailable'
  return 'Complete'
}

function compactionStatusAnnouncement(
  operation: CompactionOperation | null | undefined,
  hasRecord: boolean,
): string {
  if (operation?.status === 'preparing') return 'Preparing session compaction.'
  if (operation?.status === 'retrying') {
    const attempt = retryAttempt(operation)
    const reason = operation.retry?.errorMessage
      ? ` The previous attempt failed: ${operation.retry.errorMessage}`
      : ''
    return operation.retry?.stage === 'scheduled'
      ? `Compaction retry${attempt ? ` ${attempt}` : ''} scheduled.${reason}`
      : `Retrying compaction summary${attempt ? `, attempt ${attempt}` : ''}.${reason}`
  }
  if (operation?.status === 'compacting') return 'Generating compaction summary.'
  if (operation?.status === 'failed')
    return `Compaction failed${operation.errorMessage ? `: ${operation.errorMessage}` : '.'}`
  if (operation?.status === 'aborted') return 'Compaction was cancelled.'
  if (operation?.status === 'unknown')
    return hasRecord ? 'Compaction complete.' : 'Compaction outcome is unavailable.'
  return 'Compaction complete.'
}

function compactionReasonLabel(
  reason: CompactionOperation['reason'],
  fromHook: boolean,
): string | null {
  if (reason === 'manual') return 'Manual'
  if (reason === 'threshold') return 'Automatic'
  if (reason === 'overflow') return 'Overflow recovery'
  return fromHook ? 'Extension' : null
}

function retryDescription(operation: CompactionOperation, now: number): string {
  const attempt = retryAttempt(operation)
  if (operation.retry?.stage === 'scheduled') {
    const remaining = retryRemainingSeconds(operation, now)
    const prefix = `Attempt${attempt ? ` ${attempt}` : ''}${
      remaining === undefined
        ? ''
        : ` in ${remaining}s`
    }`
    return `${prefix}${operation.retry.errorMessage ? `: ${operation.retry.errorMessage}` : ''}`
  }
  return `Attempt${attempt ? ` ${attempt}` : ''} is ${
    operation.retry?.stage === 'finished' ? 'complete' : 'running'
  }`
}

function retryRemainingSeconds(operation: CompactionOperation, now: number): number | undefined {
  if (operation.retry?.delayMs === undefined) return undefined
  return Math.max(
    0,
    Math.ceil((operation.retry.scheduledAt + operation.retry.delayMs - now) / 1000),
  )
}

function retryAttempt(operation: CompactionOperation): string {
  if (operation.retry?.attempt === undefined) return ''
  return operation.retry.maxAttempts === undefined
    ? String(operation.retry.attempt)
    : `${operation.retry.attempt}/${operation.retry.maxAttempts}`
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
