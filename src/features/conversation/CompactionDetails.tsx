import { useState } from 'react'
import type { CompactionInputCapture, CompactionRun } from '../../../shared/compaction-run.ts'
import { isObject } from '../../../shared/is-object.ts'
import type { JsonObject } from '../../../shared/types.ts'
import { CopyButton } from './CopyButton.tsx'
import { formatCompactionChars as chars } from './compaction.ts'

/** One label/value pair in a compaction card fact grid. */
export function CompactionFact({
  code = false,
  label,
  title,
  value,
  wrap = false,
}: {
  code?: boolean
  label: string
  title?: string
  value: string
  wrap?: boolean
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={wrap ? 'wrap' : undefined} title={title}>
        {code ? <code title={title ?? value}>{value}</code> : value}
      </dd>
    </div>
  )
}

/** Model, reasoning, and settings that actually produced this run, recorded at the time. */
export function CompactionRunConfiguration(
  { run, tokensBefore }: { run: CompactionRun; tokensBefore?: number },
) {
  const contextWindow = run.model?.contextWindow
  const reserve = run.settings?.reserveTokens
  const threshold = contextWindow !== undefined && reserve !== undefined
    ? contextWindow - reserve
    : undefined
  return (
    <section className='compaction-section' aria-label='Run configuration'>
      <div className='compaction-section-heading'>
        <h3>Settings used</h3>
      </div>
      <dl className='compaction-facts'>
        {contextWindow !== undefined && (
          <CompactionFact label='Context window' value={tokens(contextWindow)} />
        )}
        {run.model?.maxTokens !== undefined && (
          <CompactionFact
            label='Max output'
            value={tokens(
              run
                .model
                .maxTokens,
            )}
          />
        )}
        {reserve !== undefined && <CompactionFact label='Reserve' value={tokens(reserve)} />}
        {run.settings?.keepRecentTokens !== undefined && (
          <CompactionFact
            label='Keep recent'
            value={tokens(
              run
                .settings
                .keepRecentTokens,
            )}
          />
        )}
        {threshold !== undefined && (
          <CompactionFact
            label='Threshold'
            title='Automatic compaction starts when context exceeds the window minus the reserve.'
            value={tokensBefore === undefined
              ? tokens(threshold)
              : `${tokens(threshold)} (context was ${
                tokensBefore > threshold ? 'over' : 'under'
              } by ${Math.abs(tokensBefore - threshold).toLocaleString()})`}
            wrap
          />
        )}
      </dl>
    </section>
  )
}

/** This run's path through Pi's compaction pipeline, one line per stage. */
export function CompactionFlow({
  modifiedFiles,
  onError,
  onLoadCompactionInput,
  readFiles,
  run,
  summary,
}: {
  modifiedFiles: number
  onError: (cause: unknown) => void
  onLoadCompactionInput?: (runId: string) => Promise<CompactionInputCapture>
  readFiles: number
  run: CompactionRun
  summary?: string
}) {
  const input = run.input
  if (!input) return null
  const sent = input.serializedChars === undefined
    ? undefined
    : input.serializedChars + (input.turnPrefixSerializedChars ?? 0)
  const dropped = [
    input.toolResultsTruncated
      ? `${input.toolResultsTruncated} tool results cut to 2,000 chars (−${
        chars(input.toolResultCharsTruncated ?? 0)
      })`
      : '',
    input.thinkingCharsOmitted ? `thinking −${chars(input.thinkingCharsOmitted)}` : '',
    input.imagesOmitted ? `${input.imagesOmitted} images` : '',
  ]
    .filter(Boolean)
  const range = input.summarizedEntryIds
  return (
    <section className='compaction-section' aria-label='What this compaction did'>
      <div className='compaction-section-heading'>
        <h3>What happened</h3>
      </div>
      <ol className='compaction-flow'>
        <li
          title={range
            ? `Entries ${range.first} → ${range.last} (${range.count})`
            : undefined}
        >
          <strong>Cut</strong>
          <span>
            Summarized {input.summarizedMessages.toLocaleString()} messages
            {roleBreakdown(input.summarizedByRole)}; kept everything from{' '}
            <code>{input.firstKeptEntryId}</code> verbatim
            {input.isSplitTurn
              && `; turn split, ${input.turnPrefixMessages} prefix messages summarized separately`}
          </span>
        </li>
        <li>
          <strong>Text</strong>
          <span>
            {input.sourceChars !== undefined && sent !== undefined
              ? `${chars(input.sourceChars)} → ${chars(sent)} sent`
              : sent !== undefined
              ? `${chars(sent)} sent`
              : 'Size not recorded'}
            {dropped.length ? `; dropped ${dropped.join(', ')}` : '; nothing dropped'}
          </span>
        </li>
        <li>
          <strong>Model</strong>
          <span>
            {input.previousSummaryChars === undefined
              ? 'First summary'
              : `Updated previous summary (${chars(input.previousSummaryChars)})`}
            {run.model && ` with ${run.model.id}`}
            {run.thinkingLevel && run.model?.reasoning !== false && `, ${run.thinkingLevel}`}
            {run.fromExtension && ' (written by an extension)'}
          </span>
        </li>
        {summary !== undefined && (
          <li>
            <strong>Result</strong>
            <span>
              {chars(summary.length)} summary
              {sent ? ` (${share(summary.length, sent)} of sent text)` : ''}
              {readFiles + modifiedFiles > 0
                && ` + file lists (${readFiles} read, ${modifiedFiles} modified)`}
            </span>
          </li>
        )}
      </ol>
      {onLoadCompactionInput
        ? <CapturedInput onError={onError} onLoad={onLoadCompactionInput} run={run} />
        : (
          <p className='compaction-settings-note'>
            Captured sent text is not available in this read-only view.
          </p>
        )}
    </section>
  )
}

/** Pi's fixed procedure, for readers who need the context behind the numbers. */
export function CompactionExplainer() {
  return (
    <details className='compaction-raw-disclosure compaction-explainer'>
      <summary>How compaction works</summary>
      <ol>
        <li>
          Newest messages up to “keep recent” stay verbatim; the cut never splits a tool call.
        </li>
        <li>
          Older messages since the last kept point become plain text: tool results cut to 2,000
          chars, thinking and images dropped.
        </li>
        <li>
          One model call writes a structured summary; later compactions update the previous summary
          instead of starting over.
        </li>
        <li>
          Pi appends read/modified file lists. The model then sees system prompt, summary, and kept
          messages; older messages stay only in the session file.
        </li>
      </ol>
    </details>
  )
}

function roleBreakdown(byRole: Record<string, number>): string {
  const names: Record<string, string> = {
    assistant: 'assistant',
    toolResult: 'tool results',
    user: 'user',
  }
  const parts = Object
    .entries(byRole)
    .sort(([, left], [, right]) => right - left)
    .map(([role, count]) => `${count} ${names[role] ?? role}`)
  return parts.length ? ` (${parts.join(', ')})` : ''
}

function share(part: number, whole: number): string {
  const percent = part / whole * 100
  return `${percent < 1 ? percent.toFixed(1) : Math.round(percent)}%`
}

type CaptureState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'loaded'; capture: CompactionInputCapture; matches?: boolean }
  | { status: 'error'; message: string }

function CapturedInput({
  onError,
  onLoad,
  run,
}: {
  onError: (cause: unknown) => void
  onLoad?: (runId: string) => Promise<CompactionInputCapture>
  run: CompactionRun
}) {
  const [state, setState] = useState<CaptureState>({ status: 'idle' })
  if (!run.inputFile || !onLoad) {
    return (
      <p className='compaction-settings-note'>
        Sent text not captured. Enable “Capture summarization input” in Pi extension settings.
      </p>
    )
  }
  if (state.status !== 'loaded') {
    return (
      <div className='compaction-capture-load'>
        <button
          className='compaction-settings-action'
          disabled={state.status === 'loading'}
          onClick={() => {
            setState({ status: 'loading' })
            onLoad(run.runId)
              .then(async (capture) => {
                const matches = await fingerprintMatches(capture.conversation, run)
                setState({ status: 'loaded', capture, matches })
              })
              .catch((cause: unknown) =>
                setState({
                  status: 'error',
                  message: cause instanceof Error ? cause.message : String(cause),
                })
              )
          }}
          type='button'
        >
          {state.status === 'loading' ? 'Loading…' : 'Show sent text'}
        </button>
        {state.status === 'error' && <p className='compaction-settings-error'>{state.message}</p>}
      </div>
    )
  }
  const { capture, matches } = state
  return (
    <div className='compaction-capture'>
      <p className={matches === false ? 'compaction-settings-error' : 'compaction-settings-note'}>
        {matches === false
          ? 'This text does not match the fingerprint recorded at compaction time.'
          : 'Sent with Pi’s fixed summarization instructions (not exposed by Pi).'}
      </p>
      <CapturedText label='Conversation' onError={onError} text={capture.conversation} />
      {capture.turnPrefix !== undefined && (
        <CapturedText
          label='Split-turn prefix'
          onError={onError}
          text={capture.turnPrefix}
        />
      )}
      {capture.previousSummary !== undefined && (
        <CapturedText
          label='Previous summary'
          onError={onError}
          text={capture.previousSummary}
        />
      )}
      {capture.customInstructions !== undefined && (
        <CapturedText
          label='Focus'
          onError={onError}
          text={capture.customInstructions}
        />
      )}
    </div>
  )
}

/** A labelled raw-text block with its size and a copy action. */
export function CapturedText(
  { label, onError, text }: { label: string; onError: (cause: unknown) => void; text: string },
) {
  return (
    <div className='compaction-capture-part'>
      <div className='compaction-section-heading'>
        <h3>{label}</h3>
        <span className='compaction-duration'>{chars(text.length)}</span>
        <div className='compaction-output-actions'>
          <CopyButton label={`Copy ${label.toLowerCase()}`} onError={onError} value={text} />
        </div>
      </div>
      <pre className='compaction-raw' tabIndex={0}>{text}</pre>
    </div>
  )
}

/** The prompt and tool state Pi persisted with this compaction entry. */
export function CompactionSystemMessage(
  { onError, systemMessage }: { onError: (cause: unknown) => void; systemMessage: JsonObject },
) {
  const [open, setOpen] = useState(false)
  const content = typeof systemMessage.content === 'string'
    ? systemMessage.content
    : Array.isArray(systemMessage.content)
    ? systemMessage
      .content
      .flatMap((part) => isObject(part) && typeof part.text === 'string' ? [part.text] : [])
      .join('\n')
    : ''
  const sections = isObject(systemMessage.sections)
    ? Object.entries(systemMessage.sections).flatMap(([name, value]) =>
      typeof value === 'string' ? [[name, value] as const] : []
    )
    : []
  const tools = Array.isArray(systemMessage.toolsAdded)
    ? systemMessage.toolsAdded.flatMap((tool) =>
      isObject(tool) && typeof tool.name === 'string' ? [tool.name] : []
    )
    : []
  const text = [content, ...sections.map(([, value]) => value)].filter(Boolean).join('\n\n')
  return (
    <section className='compaction-section' aria-label='System prompt at this boundary'>
      <div className='compaction-section-heading'>
        <h3>System prompt carried forward</h3>
        <span className='compaction-duration'>{chars(text.length)}</span>
      </div>
      <dl className='compaction-facts'>
        <CompactionFact
          label='Sections'
          value={sections.length ? sections.map(([name]) => name).join(', ') : 'None'}
          wrap
        />
        <CompactionFact
          label='Tools'
          title={tools.join(', ')}
          value={tools.length ? `${tools.length}: ${tools.join(', ')}` : 'None listed'}
          wrap
        />
      </dl>
      <details
        className='compaction-raw-disclosure'
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>Show system prompt</summary>
        {open && <CapturedText label='System prompt' onError={onError} text={text} />}
      </details>
    </section>
  )
}

async function fingerprintMatches(text: string, run: CompactionRun): Promise<boolean | undefined> {
  const expected = run.input?.serializedSha256
  if (!expected || !globalThis.crypto?.subtle) return undefined
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  const actual = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
  return actual === expected
}

function tokens(value: number): string {
  return `${value.toLocaleString()} tokens`
}
