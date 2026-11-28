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
        <h3>Run configuration</h3>
        <span className='compaction-duration'>recorded for this run</span>
      </div>
      <dl className='compaction-facts'>
        {run.model && (
          <CompactionFact
            label='Summary model'
            value={`${run.model.provider}/${run.model.id}`}
            wrap
          />
        )}
        {run.thinkingLevel && (
          <CompactionFact
            label='Reasoning'
            value={run.model?.reasoning === false
              ? `${run.thinkingLevel} (model has no reasoning)`
              : run.thinkingLevel}
          />
        )}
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
        {run.fromExtension && (
          <CompactionFact label='Summarizer' value='An extension supplied the summary' wrap />
        )}
      </dl>
    </section>
  )
}

/** What Pi handed its summarizer, and what its serializer dropped before sending. */
export function CompactionInputSection({
  onError,
  onLoadCompactionInput,
  run,
}: {
  onError: (cause: unknown) => void
  onLoadCompactionInput?: (runId: string) => Promise<CompactionInputCapture>
  run: CompactionRun
}) {
  const input = run.input
  if (!input) return null
  const roles = Object
    .entries(input.summarizedByRole)
    .sort(([, left], [, right]) => right - left)
    .map(([role, count]) => `${role} ${count}`)
    .join(' · ')
  const sent = (input.serializedChars ?? 0) + (input.turnPrefixSerializedChars ?? 0)
  return (
    <section className='compaction-section' aria-label='Summarization input'>
      <div className='compaction-section-heading'>
        <h3>Summarization input</h3>
        {input.serializedChars !== undefined && (
          <span className='compaction-duration'>{chars(sent)} sent</span>
        )}
      </div>
      <dl className='compaction-facts'>
        <CompactionFact
          label='Summarized'
          value={`${input.summarizedMessages.toLocaleString()} messages${
            roles ? ` (${roles})` : ''
          }`}
          wrap
        />
        <CompactionFact
          label='Split turn'
          value={input.isSplitTurn
            ? `Yes: ${input.turnPrefixMessages} prefix messages summarized in a second request`
            : 'No'}
          wrap
        />
        {input.summarizedEntryIds && (
          <CompactionFact
            code
            label='Entry range'
            title={`${input.summarizedEntryIds.count} message entries from ${input.summarizedEntryIds.first} to ${input.summarizedEntryIds.last}`}
            value={`${input.summarizedEntryIds.first} → ${input.summarizedEntryIds.last} (${input.summarizedEntryIds.count})`}
          />
        )}
        <CompactionFact
          label='Previous summary'
          value={input.previousSummaryChars === undefined
            ? 'None: first summary of this branch'
            : `${chars(input.previousSummaryChars)} merged (update prompt)`}
          wrap
        />
        {input.sourceChars !== undefined && (
          <CompactionFact
            label='Source content'
            value={chars(input.sourceChars)}
          />
        )}
        {input.serializedChars !== undefined && (
          <CompactionFact
            label='Sent text'
            value={input.turnPrefixSerializedChars === undefined
              ? chars(input.serializedChars)
              : `${chars(input.serializedChars)} + ${
                chars(input.turnPrefixSerializedChars)
              } prefix`}
            wrap
          />
        )}
        {input.toolResultsTruncated !== undefined && (
          <CompactionFact
            label='Tool results cut'
            title='Pi keeps only the beginning of each long tool result when summarizing.'
            value={input.toolResultsTruncated === 0
              ? 'None'
              : `${input.toolResultsTruncated} shortened, ${
                chars(input.toolResultCharsTruncated ?? 0)
              } dropped`}
            wrap
          />
        )}
        {input.thinkingCharsOmitted !== undefined && (
          <CompactionFact
            label='Thinking dropped'
            value={input.thinkingCharsOmitted === 0 ? 'None' : chars(input.thinkingCharsOmitted)}
          />
        )}
        {input.imagesOmitted !== undefined && input.imagesOmitted > 0 && (
          <CompactionFact
            label='Images dropped'
            value={String(input.imagesOmitted)}
          />
        )}
        {input.serializedSha256 && (
          <CompactionFact
            code
            label='Fingerprint'
            title={`SHA-256 of the sent conversation text: ${input.serializedSha256}`}
            value={input.serializedSha256.slice(0, 16)}
          />
        )}
      </dl>
      <CapturedInput onError={onError} onLoad={onLoadCompactionInput} run={run} />
    </section>
  )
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
        The exact text was not captured for this run. Turn on “Capture summarization input” under
        Settings → Pi extensions → compaction-telemetry to keep it for later compactions.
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
      <p className='compaction-settings-note'>
        Pi sends this text inside <code>&lt;conversation&gt;</code>, adds{' '}
        <code>&lt;previous-summary&gt;</code>{' '}
        when present, and appends its built-in summarization instructions (not exposed by Pi).
        {matches === true && ' The text matches the fingerprint recorded at compaction time.'}
        {matches === false && ' Warning: the text does not match the recorded fingerprint.'}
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

function CapturedText(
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
