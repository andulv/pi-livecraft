import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useHistoryDisclosure } from './history-disclosures.ts'
import { isObject } from '../../../shared/is-object.ts'
import { resolveFileIcon } from '../../../shared/file-icon.ts'
import { Tooltip } from '../../components/Tooltip.tsx'
import { parseAskUserQuestionDetails } from '../../../shared/ask-user-question.ts'
import { AskUserQuestionAnswered, AskUserQuestionForm } from './AskUserQuestionForm.tsx'
import { CopyButton } from './CopyButton.tsx'
import { codemodeChildCalls, type CodemodeChildCall } from './codemode-child-calls.ts'
import { canHighlightFile } from './code-highlight-budget.ts'
import { formatDuration } from './message-usage.ts'
import { OpenFileButton } from './OpenFileButton.tsx'
import { OpenShubAgentSessionButton } from './OpenShubAgentSessionButton.tsx'
import {
  RUNNING_TIME_TICK_MS,
  RUNNING_TIME_VISIBLE_AFTER_MS,
  runningDurationLabel,
} from './running-duration.ts'
import {
  formatCodemodeCost,
  formatToolCallTooltip,
  formatToolData,
  provisionalToolName,
  readContentDisplay,
  shubAgentSessionPath,
  stripCodemodeScriptHeader,
  toolCallPresentation,
  toolDataLength,
  toolFilePath,
  toolTextPreview,
  toolWriteContent,
} from './tool-presentation.ts'
import { ToolCallContent, ToolCallPreview } from './ToolCallOutput.tsx'
import { toolContentText, type ToolExecution } from './tool-protocol.ts'

export { Markdown } from './Markdown.tsx'

/** Reports whether an element is in the viewport plus a vertical rendering margin. */
function useInView(ref: RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [inView, setInView] = useState(false)
  useEffect(() => {
    if (!enabled) return
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) setInView(entry.isIntersecting)
      },
      { rootMargin: '800px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [enabled, ref])
  return inView
}

interface ToolCallCardProps {
  animateLiveChanges?: boolean
  args: unknown
  hasResult: boolean
  id: string
  durationMs?: number
  interrupted?: boolean
  name: string
  nestedExecutions?: readonly ToolExecution[]
  nestedRecord?: CodemodeChildCall
  recordedNestedCalls?: unknown
  readOnly?: boolean
  onError: (cause: unknown) => void
  onOpenShubAgentSession?: (cwd: string, sessionPath: string) => Promise<void>
  repositoryRoot?: string | null
  partialResultContent?: unknown
  partialResultDetails?: unknown
  resultContent?: unknown
  resultDetails?: unknown
  resultError?: boolean
  startedAtMs?: number
  streaming?: boolean
  streamingArguments?: string
  targeted?: boolean
  workingDirectory?: string
}

/** Nested cards shown before the rest fold behind a button; the newest stay visible. */
const NESTED_CALLS_VISIBLE = 20

/**
 * Ticks the elapsed time of a call that is still running, starting only once it passes the
 * visible delay so quick calls never flash a counter.
 */
function useRunningDuration(startedAt: number | undefined, active: boolean): string | undefined {
  const [label, setLabel] = useState<string>()
  useEffect(() => {
    if (!active || startedAt === undefined) return
    const tick = () => setLabel(runningDurationLabel(startedAt, Date.now()))
    let interval: number | undefined
    const start = () => {
      tick()
      interval = window.setInterval(tick, RUNNING_TIME_TICK_MS)
    }
    const wait = startedAt + RUNNING_TIME_VISIBLE_AFTER_MS - Date.now()
    const timeout = wait <= 0 ? undefined : window.setTimeout(start, wait)
    if (timeout === undefined) start()
    return () => {
      if (timeout !== undefined) window.clearTimeout(timeout)
      if (interval !== undefined) window.clearInterval(interval)
    }
  }, [active, startedAt])
  return label
}

/** Shows a tool call header with the full result available on demand. */
export const ToolCallCard = memo(function ToolCallCardImpl({
  animateLiveChanges = false,
  args,
  hasResult,
  id,
  durationMs,
  interrupted = false,
  name,
  nestedExecutions,
  nestedRecord,
  recordedNestedCalls,
  readOnly = false,
  onError,
  onOpenShubAgentSession,
  partialResultContent,
  partialResultDetails,
  repositoryRoot,
  resultContent,
  resultDetails,
  resultError,
  startedAtMs,
  streaming = false,
  streamingArguments,
  targeted = false,
  workingDirectory,
}: ToolCallCardProps) {
  const toolName = name || provisionalToolName(args, streamingArguments) || ''
  const subagentCall = toolName.startsWith('subagent_')
  const outputUnavailable = !hasResult && nestedRecord !== undefined
    && nestedRecord.status !== 'running'
  const settled = hasResult || outputUnavailable
  const cancelled = nestedRecord?.status === 'cancelled'
  const contentError = resultError || nestedRecord?.status === 'error'
  const active = !settled && !interrupted
  const runningLabel = useRunningDuration(startedAtMs, active)
  const filePath = toolName === 'read' || toolName === 'write' || toolName === 'edit'
    ? toolFilePath(args)
    : null
  const display = filePath && toolName !== 'edit'
    ? readContentDisplay({ path: filePath })
    : { kind: 'text' as const }
  const [open = false, setOpen] = useHistoryDisclosure(`tool:${id}`)
  const [outputView, setOutputView] = useState<'full' | 'preview' | undefined>(
    open ? 'full' : undefined,
  )
  const expanded = outputView === 'full'
  const [partialOutputExpanded, setPartialOutputExpanded] = useState(false)
  const [codeRendered, setCodeRendered] = useState(false)
  const [argsExpanded, setArgsExpanded] = useState(false)
  const [nestedCallsExpanded, setNestedCallsExpanded] = useState(false)
  const cardRef = useRef<HTMLElement>(null)
  const input = nestedRecord && args === undefined ? nestedRecord.argsPreview : formatToolData(args)
  const inputLength = args === undefined && nestedRecord
    ? input?.length ?? 0
    : toolDataLength(args)
  const maxPreviewChars = 400
  const output = hasResult ? toolContentText(resultContent) : ''
  const partialOutput = !hasResult && partialResultContent !== undefined
    ? toolContentText(partialResultContent)
    : ''
  const partialOutputLength = partialOutput.length
  const partialOutputTruncated = partialOutputLength > maxPreviewChars
  const partialOutputPreviewText = partialOutputTruncated
    ? `${partialOutput.slice(0, maxPreviewChars)}…`
    : partialOutput
  const outputLength = output.length
  const durationLabel = durationMs === undefined ? undefined : formatDuration(durationMs)
  const displayedOutput = toolName === 'codemode'
    ? stripCodemodeScriptHeader(output) || 'No output.'
    : output || 'No output.'
  const presentation = toolCallPresentation(
    { id, name: toolName, args, details: resultDetails ?? partialResultDetails },
    repositoryRoot,
    streamingArguments,
  )
  const nestedCalls = !nestedRecord && toolName === 'codemode'
    ? codemodeChildCalls(id, presentation.nestedCalls, nestedExecutions, recordedNestedCalls)
    : []
  const hiddenNestedCalls = nestedCalls.length > NESTED_CALLS_VISIBLE && !nestedCallsExpanded
    ? nestedCalls.length - NESTED_CALLS_VISIBLE
    : 0
  const shownNestedCalls = hiddenNestedCalls > 0
    ? nestedCalls.slice(-NESTED_CALLS_VISIBLE)
    : nestedCalls
  const nestedCallsTotal = nestedCalls.reduce((sum, call) => sum + (call.cost ?? 0), 0)
  const nestedCallsCost = nestedCallsTotal > 0 ? nestedCallsTotal : undefined
  const fileIcon = (toolName === 'read' || toolName === 'write' || toolName === 'edit')
      && presentation.headerDetail
    ? resolveFileIcon(presentation.headerDetail.title)
    : null
  const headingName = (toolName || 'tool').replace(/^subagent_/, '')
  const tooltip = formatToolCallTooltip(
    presentation.headerDetail?.title ?? input ?? headingName,
    inputLength,
    hasResult ? outputLength : undefined,
  )
  const resultStatus = cancelled
    ? 'Cancelled'
    : contentError
    ? 'Failed'
    : outputUnavailable
    ? 'Completed'
    : undefined
  const resolvedSizeLabel = `Input: ${inputLength} characters. Output: ${outputLength} characters.${
    durationLabel ? ` Duration: ${durationLabel}.` : ''
  }`
  const writeContent = toolName === 'write' ? toolWriteContent(args) : null
  const sessionPath = hasResult ? shubAgentSessionPath(resultDetails) : null
  const content = toolName === 'write' && !resultError && writeContent
    ? writeContent
    : displayedOutput
  const isRenderable = display.kind === 'csv' || display.kind === 'markdown'
    || display.kind === 'html' || display.kind === 'svg'
  const hasRenderedPreview = isRenderable && hasResult && !expanded && !resultError
  const hasCodePreview = display.kind === 'code' && hasResult && !expanded
    && canHighlightFile(content)
  const isNearViewport = useInView(
    cardRef,
    open && outputView === 'preview'
      && (hasCodePreview || hasRenderedPreview),
  )
  const preview = useMemo(
    () =>
      display.kind === 'csv'
        ? {
          text: content.length > maxPreviewChars
            ? `${content.slice(0, maxPreviewChars)}…`
            : content,
          remainingLineCount: 0,
        }
        : toolTextPreview(content),
    [content, display.kind],
  )
  const streamingArgs = streaming || interrupted ? streamingArguments ?? input : undefined
  const streamingTruncated = Boolean(streamingArgs && streamingArgs.length > maxPreviewChars)
  const streamingPreviewText = streamingArgs && streamingArgs.length > maxPreviewChars
    ? `${streamingArgs.slice(0, maxPreviewChars)}…`
    : streamingArgs
  const renderingCode = display.kind === 'code' && canHighlightFile(content) && expanded
    && !codeRendered

  useEffect(() => {
    if (!expanded || display.kind !== 'code' || codeRendered) return
    const timeout = window.setTimeout(() => setCodeRendered(true), 0)
    return () => window.clearTimeout(timeout)
  }, [codeRendered, display.kind, expanded])

  const toggleDetails = () => {
    if (!open) setOutputView('full')
    setOpen(!open)
  }
  const expandedInput = presentation.expandedInput
    ?? (outputUnavailable ? input : nestedRecord?.argsPreview)
  const answeredDetails = toolName === 'ask_user_question' && hasResult
    ? parseAskUserQuestionDetails(resultDetails)
    : null
  const answeredQuestion = answeredDetails && isObject(args) && typeof args.ui === 'string'
    ? { details: answeredDetails, output, ui: args.ui }
    : null
  const hasBody = streaming || interrupted || settled || Boolean(partialOutput)
    || nestedCalls.length > 0 || Boolean(active && expandedInput)

  return (
    <article
      className={`tool-call${subagentCall ? ' subagent-call' : ''}${
        animateLiveChanges && streaming ? ' entering' : ''
      }${contentError ? ' error' : ''}${interrupted || cancelled ? ' interrupted' : ''}${
        targeted ? ' conversation-target' : ''
      }`}
      data-tool-call-id={id}
      ref={cardRef}
    >
      <Tooltip label={tooltip}>
        <button
          aria-expanded={open}
          className='tool-call-heading'
          onClick={toggleDetails}
          type='button'
        >
          <span aria-hidden='true'>⌘</span>
          <span>
            <strong aria-label={`${headingName}: ${tooltip}`}>{headingName}</strong>
          </span>
          {presentation.headerDetail?.text && (
            <span className='tool-call-command'>
              <code aria-label={`Full command: ${presentation.headerDetail.title}`}>
                {presentation.headerDetail.text}
              </code>
              {fileIcon && (
                <span
                  aria-hidden='true'
                  className='tool-call-file-icon'
                  data-color={fileIcon.color}
                >
                  {fileIcon.glyph}
                </span>
              )}
            </span>
          )}
          {presentation.headerDetail?.suffix && (
            <span className='tool-call-range'>
              <code aria-label={`Detail: ${presentation.headerDetail.suffix}`}>
                {presentation.headerDetail.suffix}
              </code>
            </span>
          )}
          <small
            aria-label={settled
              ? resultStatus
                ? `${resultStatus}.${durationLabel ? ` Duration: ${durationLabel}.` : ''}`
                : resolvedSizeLabel
              : partialOutput
              ? `Output: ${partialOutputLength} characters so far`
              : undefined}
          >
            <span className='tool-call-status'>
              {active && presentation.pendingDetail && `${presentation.pendingDetail} · `}
              {settled
                ? resultStatus ?? (
                  <span aria-hidden='true' className='tool-call-size-label'>
                    ↘ {inputLength} car. · ↗ {outputLength} car.
                  </span>
                )
                : interrupted
                ? 'Generation interrupted'
                : streaming
                ? 'Generating…'
                : partialOutput
                ? <span aria-hidden='true'>↗ {partialOutputLength} car.</span>
                : 'In progress…'}
            </span>
            {nestedRecord?.cost !== undefined && (
              <span title='Model call cost'>{formatCodemodeCost(nestedRecord.cost)}</span>
            )}
            {active && runningLabel && (
              <span
                aria-label={`Running for ${runningLabel}`}
                className='tool-call-elapsed-label'
              >
                {runningLabel} elapsed
              </span>
            )}
            {settled && durationLabel && (
              <span aria-hidden='true' className='tool-call-duration-label'>
                Took {durationLabel}
              </span>
            )}
            {active && (
              <span
                aria-label={streaming ? 'Arguments are being generated' : 'Tool in progress'}
                className='spinner tool-call-spinner'
                role='status'
              />
            )}
          </small>
        </button>
      </Tooltip>
      <div className='conversation-actions tool-call-actions'>
        {input !== undefined && (
          <CopyButton
            direction='input'
            label={nestedRecord?.argsPreview ? 'Copy input preview' : 'Copy tool input'}
            onError={onError}
            value={input}
          />
        )}
        {hasResult && (
          <CopyButton
            direction='output'
            label='Copy tool output'
            onError={onError}
            value={output}
          />
        )}
        {!readOnly && workingDirectory && hasResult && !contentError && filePath && (
          <OpenFileButton cwd={workingDirectory} onError={onError} path={filePath} />
        )}
        {!readOnly && workingDirectory && sessionPath && onOpenShubAgentSession && (
          <OpenShubAgentSessionButton
            cwd={isObject(resultDetails) && typeof resultDetails.cwd === 'string'
                && resultDetails.cwd.trim()
              ? resultDetails.cwd
              : workingDirectory}
            onError={onError}
            onOpenSession={onOpenShubAgentSession}
            sessionPath={sessionPath}
          />
        )}
      </div>
      {toolName === 'ask_user_question' && active && <AskUserQuestionForm toolCallId={id} />}
      {answeredQuestion && <AskUserQuestionAnswered {...answeredQuestion} />}
      <div className={`tool-call-body${hasBody && open ? ' visible' : ''}`} inert={!open}>
        <div>
          {(active || (settled && expanded)) && expandedInput
            && (
              <div className='tool-call-input'>
                {presentation.expandedMeasurement && (
                  <div className='tool-call-measurement'>
                    {presentation.expandedMeasurement}
                  </div>
                )}
                {presentation
                  .expandedArguments && (
                  <dl className='tool-call-arguments'>
                    {presentation
                      .expandedArguments
                      .map(({ label, value }) => (
                        <div key={label}>
                          <dt>{label}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                  </dl>
                )}
                <strong>{nestedRecord?.argsPreview ? 'Saved input preview' : 'Input'}</strong>
                <pre>{expandedInput}</pre>
              </div>
            )}
          {outputView && shownNestedCalls.length > 0 && (
            <div className='tool-call-calls'>
              <div className='tool-call-calls-header'>Tool calls</div>
              <ul className='tool-call-calls-list'>
                {hiddenNestedCalls > 0 && (
                  <li>
                    <button
                      className='tool-call-calls-more'
                      onClick={() => setNestedCallsExpanded(true)}
                      type='button'
                    >
                      Show {hiddenNestedCalls} earlier call{hiddenNestedCalls === 1 ? '' : 's'}
                    </button>
                  </li>
                )}
                {shownNestedCalls.map((call) => (
                  <li key={call.id}>
                    <ToolCallCard
                      readOnly={readOnly}
                      args={call.args}
                      durationMs={call.durationMs}
                      hasResult={call.execution?.result !== undefined}
                      id={call.id}
                      name={call.name}
                      nestedRecord={call}
                      onError={onError}
                      onOpenShubAgentSession={onOpenShubAgentSession}
                      partialResultContent={call.execution?.partialResult?.content}
                      partialResultDetails={call.execution?.partialResult?.details}
                      repositoryRoot={repositoryRoot}
                      resultContent={call.execution?.result?.content}
                      resultDetails={call.execution?.result?.details}
                      resultError={call.execution?.result?.isError}
                      startedAtMs={call.execution?.startedAt}
                      workingDirectory={workingDirectory}
                    />
                  </li>
                ))}
              </ul>
              {nestedCallsCost !== undefined && (
                <div className='tool-call-calls-total'>
                  Model calls: {formatCodemodeCost(nestedCallsCost)}
                </div>
              )}
            </div>
          )}
          {(streaming || interrupted) && (
            <>
              {argsExpanded
                ? (
                  <button
                    aria-expanded={true}
                    className='tool-call-raw-args'
                    onClick={() => setArgsExpanded(false)}
                    type='button'
                  >
                    {streamingArgs || 'Waiting for arguments…'}
                  </button>
                )
                : (
                  <button
                    aria-expanded={false}
                    className='tool-call-preview'
                    onClick={() => setArgsExpanded(true)}
                    type='button'
                  >
                    <pre>{streamingPreviewText ?? 'Waiting for arguments…'}</pre>
                    {streamingTruncated && (
                      <span>Click to view full arguments ({streamingArgs?.length ?? 0} chars)</span>
                    )}
                  </button>
                )}
            </>
          )}
          {active && partialOutput && (
            <>
              {partialOutputExpanded
                ? (
                  <button
                    aria-expanded={true}
                    className='tool-call-raw-args'
                    onClick={() => setPartialOutputExpanded(false)}
                    type='button'
                  >
                    {partialOutput || 'Waiting for output…'}
                  </button>
                )
                : (
                  <button
                    aria-expanded={false}
                    className='tool-call-preview'
                    onClick={() => setPartialOutputExpanded(true)}
                    type='button'
                  >
                    <pre>{partialOutputPreviewText || 'Waiting for output…'}</pre>
                    {partialOutputTruncated && (
                      <span>Click to view full output ({partialOutputLength} chars)</span>
                    )}
                  </button>
                )}
            </>
          )}
          {outputUnavailable && expanded && (
            <div className='tool-call-output-unavailable'>
              <p>Output unavailable. Pi does not save nested tool output in history.</p>
              {nestedRecord.error && <pre>{nestedRecord.error}</pre>}
            </div>
          )}
          {hasResult && outputView && (
            <div className={animateLiveChanges ? 'tool-call-result entering' : 'tool-call-result'}>
              {expanded
                ? (
                  <ToolCallContent
                    call={{ name: toolName, args }}
                    content={content}
                    onCollapse={() => setOutputView('preview')}
                    renderingCode={renderingCode}
                    resultDetails={resultDetails}
                    showEditDiff={!contentError}
                  />
                )
                : (
                  <ToolCallPreview
                    call={{ name: toolName, args }}
                    content={display.kind === 'csv' || display
                          .kind === 'svg'
                        || display
                            .kind === 'html'
                        || display
                            .kind === 'markdown'
                      ? content
                      : preview
                        .text}
                    isNearViewport={isNearViewport}
                    onClick={toggleDetails}
                    previewText={preview
                      .text}
                    showHtmlPreview={!contentError}
                    remainingLineCount={preview
                      .remainingLineCount}
                  />
                )}
            </div>
          )}
        </div>
      </div>
    </article>
  )
})
