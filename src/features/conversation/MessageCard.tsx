import { memo, useContext, useState, type ReactNode } from 'react'
import { HistoryRowKey, useHistoryDisclosure } from './history-disclosures.ts'
import type { PiSettingsSnapshot } from '../../../shared/pi-settings.ts'
import type { CompactionInputCapture } from '../../../shared/compaction-run.ts'
import { isSessionImagePart, type SessionImagePart } from '../../../shared/session-image.ts'
import { basaltSamplingPreset } from '../../../shared/basalt-sampling.ts'
import type { JsonObject } from '../../../shared/types.ts'
import { sessionImageUrl } from '../../api.ts'
import { isObject } from '../../../shared/is-object.ts'
import { CompactionCard } from './CompactionCard.tsx'
import type { CompactionOperation } from './compaction.ts'
import { CopyButton } from './CopyButton.tsx'
import { DeleteFromButton } from './DeleteFromButton.tsx'
import { ForkButton } from './ForkButton.tsx'
import { Markdown } from './Markdown.tsx'
import {
  hasVisibleContent,
  mergeConsecutiveReasoningContent,
  providerError,
  reasoningExpandedByDefault,
  reasoningOnlyMessageText,
  reasoningTextForDisplay,
  type AssistantResponseNotice,
  type ProviderError,
  type ReasoningView,
} from './message-display.ts'
import {
  formatCachePercent,
  formatInputTokens,
  formatTokens,
  formatTurnCost,
  formatTurnDuration,
  type MessageUsage,
} from './message-usage.ts'

/** Renders a visible protocol message with the default or custom presentation. */
export const MessageCard = memo(
  function MessageCard(
    {
      message,
      onError,
      onFork,
      onDelete,
      onRetry,
      readOnly = false,
      live = false,
      latest = false,
      mergeReasoning = false,
      reasoningView = 'live',
      responseNotice,
      compactionOperation,
      compactionModel,
      autoCompactionEnabled,
      piSettings,
      piSettingsError,
      piSettingsLoading,
      onOpenPiSettings,
      onRequestPiSettings,
      onLoadCompactionInput,
    }: {
      message: JsonObject
      compactionOperation?: CompactionOperation | null
      compactionModel?: JsonObject
      autoCompactionEnabled?: boolean
      piSettings?: PiSettingsSnapshot | null
      piSettingsError?: string | null
      piSettingsLoading?: boolean
      onOpenPiSettings?: () => void
      onRequestPiSettings?: () => void
      onLoadCompactionInput?: (runId: string) => Promise<CompactionInputCapture>
      onError: (cause: unknown) => void
      onFork?: (entryId: string) => Promise<boolean>
      onDelete?: (entryId: string) => Promise<boolean>
      onRetry?: () => Promise<void>
      readOnly?: boolean
      live?: boolean
      /** Whether this is the newest assistant turn; generated forms may submit only from it. */
      latest?: boolean
      mergeReasoning?: boolean
      reasoningView?: ReasoningView
      responseNotice?: AssistantResponseNotice
    },
  ) {
    if (
      message.role === 'custom'
      && (message.customType === 'compaction' || message.customType === 'compaction-failed')
    )
      return (
        <CompactionCard
          autoCompactionEnabled={autoCompactionEnabled}
          live={live}
          message={message}
          model={compactionModel}
          onError={onError}
          onOpenPiSettings={onOpenPiSettings}
          onRequestPiSettings={onRequestPiSettings}
          onLoadCompactionInput={onLoadCompactionInput}
          operation={compactionOperation}
          piSettings={piSettings}
          piSettingsError={piSettingsError}
          piSettingsLoading={piSettingsLoading}
          readOnly={readOnly}
        />
      )
    if (message.role === 'custom' && typeof message.customType === 'string')
      return (
        <DefaultCustomMessage
          live={live}
          mergeReasoning={mergeReasoning}
          message={message}
          reasoningView={reasoningView}
        />
      )
    return (
      <DefaultMessageCard
        live={live}
        latest={latest}
        mergeReasoning={mergeReasoning}
        message={message}
        onError={onError}
        onFork={readOnly ? undefined : onFork}
        onDelete={readOnly ? undefined : onDelete}
        onRetry={readOnly ? undefined : onRetry}
        reasoningView={reasoningView}
        responseNotice={responseNotice}
      />
    )
  },
)

const DefaultMessageCard = memo(
  function DefaultMessageCard(
    {
      message,
      onError,
      onFork,
      onDelete,
      onRetry,
      live,
      latest = false,
      mergeReasoning,
      reasoningView,
      responseNotice,
    }: {
      message: JsonObject
      onError: (cause: unknown) => void
      onFork?: (entryId: string) => Promise<boolean>
      onDelete?: (entryId: string) => Promise<boolean>
      onRetry?: () => Promise<void>
      live: boolean
      latest?: boolean
      mergeReasoning: boolean
      reasoningView: ReasoningView
      responseNotice?: AssistantResponseNotice
    },
  ) {
    const role = String(message.role)
    const timestamp = typeof message.timestamp === 'number' ? new Date(message.timestamp) : null
    const time = timestamp && !Number.isNaN(timestamp.getTime()) ? timestamp : null
    const text = visibleText(message.content ?? message.output)
    const forkEntryId = role === 'user' && typeof message.forkEntryId === 'string'
      ? message.forkEntryId
      : undefined
    const failure = providerError(message)
    const reasoningOnly = !responseNotice && reasoningOnlyMessageText(message) !== undefined
    return (
      <article
        className={`message ${role}${reasoningOnly ? ' reasoning-only' : ''}${
          failure ? ' provider-failure' : ''
        }`}
      >
        {(text || forkEntryId) && (
          <div className='conversation-actions message-actions'>
            {forkEntryId && onFork && (
              <ForkButton entryId={forkEntryId} onError={onError} onFork={onFork} />
            )}
            {forkEntryId && onDelete && (
              <DeleteFromButton entryId={forkEntryId} onError={onError} onDelete={onDelete} />
            )}
            {text && <CopyButton label='Copy message' onError={onError} value={text} />}
          </div>
        )}
        <div className='content'>
          {renderContent(message.content ?? message.output, message.role, {
            // Render while streaming too (OpenUI's streaming parser tolerates partial programs) and once
            // settled normally; a reply that stopped on error or abort keeps its source.
            renderOpenUi: role === 'assistant' && (live || message.stopReason === 'stop'),
            streamOpenUi: live,
            submitOpenUi: latest,
            live,
            mergeReasoning,
            onError,
            reasoningView,
          })}
        </div>
        {failure && <ProviderErrorCard failure={failure} onError={onError} onRetry={onRetry} />}
        {responseNotice && (
          <div className='message-notice' role='status'>
            <div className='message-notice-copy'>
              <strong>{responseNotice.title}</strong>
              <span>{responseNotice.detail}</span>
            </div>
          </div>
        )}
        {role === 'user' && time && (
          <time
            className='message-time'
            dateTime={time.toISOString()}
          >
            {time.toLocaleString(navigator.language, {
              weekday: 'long',
              year: 'numeric',
              month: 'long',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })}
          </time>
        )}
      </article>
    )
  },
)

/** Explains a failed provider response in place of the silent empty bubble. */
function ProviderErrorCard(
  { failure, onError, onRetry }: {
    failure: ProviderError
    onError: (cause: unknown) => void
    onRetry?: () => Promise<void>
  },
) {
  const [retrying, setRetrying] = useState(false)

  async function retry(): Promise<void> {
    if (!onRetry) return
    setRetrying(true)
    try {
      await onRetry()
    } catch (cause) {
      onError(cause)
    } finally {
      setRetrying(false)
    }
  }

  return (
    <div className='message-notice provider-error' role='alert'>
      <div className='message-notice-copy'>
        <strong>Provider error</strong>
        <span>{failure.errorMessage}</span>
        {failure.model && <small>{failure.model}</small>}
      </div>
      {onRetry && (
        <button
          className='provider-error-retry'
          disabled={retrying}
          onClick={() => void retry()}
          type='button'
        >
          {retrying ? 'Retrying…' : 'Retry'}
        </button>
      )}
    </div>
  )
}

/** Renders an unknown custom message without interpreting extension-specific details. */
function DefaultCustomMessage(
  { message, live, mergeReasoning, reasoningView }: {
    message: JsonObject & { customType?: unknown }
    live: boolean
    mergeReasoning: boolean
    reasoningView: ReasoningView
  },
) {
  const content = hasVisibleContent(message.content)
    ? renderContent(message.content, message.role, { live, mergeReasoning, reasoningView })
    : <p>Message has no displayable content.</p>
  return (
    <article className='message custom-message'>
      <code className='custom-message-type'>{String(message.customType)}</code>
      <div className='content'>{content}</div>
    </article>
  )
}

// Every visible turn renders this footer on each render, so the formatter is built once.
const turnTimeFormat = new Intl.DateTimeFormat(navigator.language, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

/** Displays counters billed by Pi for a completed assistant response. */
export const TurnUsage = memo(function TurnUsage(
  { model, thinkingLevel, basaltSampling, timestamp, turnDurationMs, turnNumber, usage }: {
    model?: string
    thinkingLevel?: string
    basaltSampling?: unknown
    timestamp?: number
    turnDurationMs?: number
    turnNumber?: number
    usage: MessageUsage
  },
) {
  const sampling = basaltSamplingPreset(basaltSampling)
  const time = timestamp === undefined ? null : new Date(timestamp)
  const validTime = time && !Number.isNaN(time.getTime()) ? time : null
  return (
    <div className='turn-usage'>
      {turnNumber !== undefined && <span>#{turnNumber}</span>}
      {validTime && (
        <time dateTime={validTime.toISOString()}>
          {turnTimeFormat.format(validTime)}
          {turnDurationMs !== undefined && ` (+${formatTurnDuration(turnDurationMs)})`}
        </time>
      )}
      {model && (
        <span>
          Model: {model}
          {thinkingLevel && ` (${thinkingLevel})`}
        </span>
      )}
      {!model && thinkingLevel && <span>Thinking: {thinkingLevel}</span>}
      {sampling && (
        <span title={`Basalt sampling preset: ${sampling.label} (not confirmed by the server)`}>
          {`(t: ${sampling.temperature}, p:${sampling.top_p}, k:${sampling.top_k})`}
        </span>
      )}
      <span>In {formatInputTokens(usage)} ({formatCachePercent(usage)} cached)</span>
      <span>Out {formatTokens(usage.output)}</span>
      <span>Cost: {formatTurnCost(usage.cost)}</span>
    </div>
  )
})

function visibleText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .flatMap((part) =>
      isObject(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []
    )
    .join('')
}

/** Uses one decode path for inline composer attachments and externalized session images. */
function sessionImageSource(part: SessionImagePart): string {
  return part.imageRef
    ? sessionImageUrl(part.imageRef)
    : `data:${part.mimeType};base64,${part.data}`
}

/** Renders message content in protocol order, including visible thinking. */
function renderContent(
  content: unknown,
  role: unknown,
  {
    live = false,
    renderOpenUi = false,
    streamOpenUi = false,
    submitOpenUi = false,
    mergeReasoning = false,
    onError,
    reasoningView = 'live',
  }: {
    live?: boolean
    renderOpenUi?: boolean
    streamOpenUi?: boolean
    submitOpenUi?: boolean
    mergeReasoning?: boolean
    onError?: (cause: unknown) => void
    reasoningView?: ReasoningView
  } = {},
): ReactNode {
  if (typeof content === 'string')
    return (
      <Markdown
        copyablePre={role === 'assistant'}
        onError={onError}
        renderOpenUi={renderOpenUi}
        submitOpenUi={submitOpenUi}
      >
        {content}
      </Markdown>
    )
  if (!Array.isArray(content)) return null
  const displayContent = mergeReasoning ? mergeConsecutiveReasoningContent(content) : content
  if (!Array.isArray(displayContent)) return null
  return (
    <>
      {displayContent.map((part, contentIndex) => {
        if (isSessionImagePart(part))
          return (
            <img
              alt={`Attached image ${contentIndex + 1}`}
              className='message-image'
              key={`image-${contentIndex}`}
              decoding='async'
              loading='lazy'
              src={sessionImageSource(part)}
            />
          )
        if (!isObject(part)) return null
        if (part.type === 'thinking' && typeof part.thinking === 'string' && part.thinking.trim()) {
          if (reasoningView === 'hidden') return null
          return (
            <ReasoningBlock
              contentIndex={contentIndex}
              copyablePre={role === 'assistant'}
              key={`reasoning-${contentIndex}-${
                reasoningView === 'live' ? (live ? 'live' : 'history') : reasoningView
              }`}
              live={live}
              onError={onError}
              reasoningView={reasoningView}
              role={role}
            >
              {part.thinking}
            </ReasoningBlock>
          )
        }
        if (part.type === 'text' && typeof part.text === 'string')
          return (
            <Markdown
              copyablePre={role === 'assistant'}
              key={`text-${contentIndex}`}
              onError={onError}
              renderOpenUi={renderOpenUi}
              streamOpenUi={streamOpenUi}
              submitOpenUi={submitOpenUi}
            >
              {part.text}
            </Markdown>
          )
        return null
      })}
    </>
  )
}

/** Lazily mounts reasoning Markdown behind a compact, keyboard-accessible disclosure. */
function ReasoningBlock(
  { children, contentIndex, copyablePre, live, onError, reasoningView, role }: {
    children: string
    contentIndex: number
    copyablePre: boolean
    live: boolean
    onError?: (cause: unknown) => void
    reasoningView: ReasoningView
    role: unknown
  },
) {
  const row = useContext(HistoryRowKey)
  const [expanded, setExpanded] = useHistoryDisclosure(
    row ? `reasoning:${row}:${contentIndex}:${reasoningView}` : null,
  )
  const defaultOpen = reasoningExpandedByDefault(reasoningView, live)
  const open = expanded ?? defaultOpen
  return (
    <details
      className={`reasoning${live ? ' conversation-entry' : ''}`}
      onToggle={(event) => {
        const nextOpen = event.currentTarget.open
        if (nextOpen !== open) setExpanded(nextOpen)
      }}
      open={open}
    >
      <summary
        aria-label={open ? 'Collapse reasoning' : 'Expand reasoning'}
        className='reasoning-summary'
      >
        Reasoning
      </summary>
      {open && (
        <div className='reasoning-content'>
          <Markdown copyablePre={copyablePre} onError={onError}>
            {reasoningTextForDisplay(role, children)}
          </Markdown>
        </div>
      )}
    </details>
  )
}
