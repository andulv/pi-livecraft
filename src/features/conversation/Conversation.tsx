import {
  Component,
  memo,
  startTransition,
  useCallback,
  useContext,
  useDeferredValue,
  useSyncExternalStore,
  type ComponentProps,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type WheelEvent,
} from 'react'
import type { PiSettingsSnapshot } from '../../../shared/pi-settings.ts'
import type { CompactionInputCapture } from '../../../shared/compaction-run.ts'
import type { JsonObject } from '../../../shared/types.ts'
import { maxima, workload } from '../diagnostics/workload.ts'
import type { ConversationStream } from './conversation-stream.ts'
import type { Activity } from './activity.ts'
import {
  compactionMessageMatchesOperation,
  isCompactionActive,
  type CompactionOperation,
} from './compaction.ts'
import { CompactionCard } from './CompactionCard.tsx'
import { turnUsageByMessage, type MessageUsage } from './message-usage.ts'
import {
  assistantTurnParts,
  indexConversationHistory,
  type ConversationMessageEntry,
  type LiveMessage,
} from './message-reconciliation.ts'
import { toolCallsInMessage, toolResultInMessage, type ToolExecution } from './tool-protocol.ts'
import type { ConversationNavigationTarget } from './conversation-navigation.ts'
import { ActivityIndicator } from './ActivityIndicator.tsx'
import { Markdown } from './Markdown.tsx'
import { MessageCard, TurnUsage } from './MessageCard.tsx'
import { RetractButton } from './RetractButton.tsx'
import {
  assistantResponseNotices,
  groupToolExecutions,
  isAssistantResponseMessage,
  isVisibleConversationMessage,
  mergeReasoningMessages,
  providerError,
  reasoningOnlyMessageText,
  supersededProviderFailures,
  userPromptText,
  type ConversationView,
  type ReasoningView,
  type TurnView,
} from './message-display.ts'
import { HistoryDisclosures, HistoryRowKey } from './history-disclosures.ts'
import { PendingQuestionsContext } from './ask-user-question.ts'
import { ToolCallCard } from './ToolCallCard.tsx'
import {
  conversationHistoryStart,
  followingHistoryStart,
  historyAroundTarget,
  isNearHistoryTop,
  extendHistoryWindow,
  READING_WINDOW_LIMIT,
  trimHistoryWindow,
  type HistoryDirection,
  type HistoryWindow,
  resumesAutoScrollAfterDownwardScroll,
  suspendsAutoScrollAfterUpwardScroll,
} from './conversation-scroll.ts'

type ConversationRenderItem =
  | { kind: 'entry'; entry: ConversationMessageEntry }
  | {
    kind: 'reasoning'
    entries: ConversationMessageEntry[]
    live: boolean
    message: JsonObject
  }

type PendingConversationRenderItem =
  | { kind: 'entry'; entry: ConversationMessageEntry }
  | {
    kind: 'reasoning'
    entries: ConversationMessageEntry[]
    live: boolean
  }

type HistoryContentProps = {
  children: ReactNode
  disclosures: Map<string, boolean>
  contentRef: RefObject<HTMLDivElement | null>
  viewportRef: RefObject<HTMLElement | null>
  historyStart: number
  reading: boolean
}

/** Measured only at a trim boundary, never per wheel event or streaming frame.
 * Include every index in a merged reasoning row, not just its first anchor. */
function retainedHistory(viewport: HTMLElement, range: HistoryWindow): HistoryWindow {
  const bounds = viewport.getBoundingClientRect()
  let start = range.end
  let end = range.start
  for (const row of viewport.querySelectorAll<HTMLElement>('.conversation-history-entry')) {
    const rect = row.getBoundingClientRect()
    if (
      (rect.bottom <= bounds.top || rect.top >= bounds.bottom)
      && !row.contains(document.activeElement)
    ) continue
    const index = Number(row.dataset.messageIndex)
    start = Math.min(start, index)
    end = Math.max(end, Number(row.dataset.messageEnd ?? index + 1))
  }
  return { start, end }
}

type HistoryAnchor = { row: Element; offset: number; scrollTop: number } | null

/** History is an ordered prefix of the content. Avoid walking every row on a scroll. */
function readingAnchor(viewport: HTMLElement, content: HTMLElement): HistoryAnchor {
  const top = viewport.getBoundingClientRect().top
  let low = 0
  let high = content.children.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    const row = content.children[mid]
    if (row && row.getBoundingClientRect().bottom <= top) low = mid + 1
    else high = mid
  }
  const row = content.children[low]
  return row?.classList.contains('conversation-history-entry')
    ? { row, offset: row.getBoundingClientRect().top - top, scrollTop: viewport.scrollTop }
    : null
}

function restoreAnchor(viewport: HTMLElement, anchor: NonNullable<HistoryAnchor>): void {
  // Correct only the shift the browser didn't already anchor.
  const offset = anchor.row.getBoundingClientRect().top - viewport.getBoundingClientRect().top
  if (Math.abs(offset - anchor.offset) > 1) viewport.scrollTop += offset - anchor.offset
}

/** Measures at commit, not at request time: the reader can keep scrolling during a transition. */
class HistoryContent extends Component<HistoryContentProps, Record<string, never>, HistoryAnchor> {
  getSnapshotBeforeUpdate(previous: HistoryContentProps): HistoryAnchor {
    const { contentRef, viewportRef, historyStart, reading } = this.props
    if (!reading || historyStart === previous.historyStart) return null
    const content = contentRef.current
    const viewport = viewportRef.current
    return content && viewport ? readingAnchor(viewport, content) : null
  }

  componentDidUpdate(
    _previous: HistoryContentProps,
    _state: Record<string, never>,
    anchor: HistoryAnchor,
  ): void {
    const viewport = this.props.viewportRef.current
    if (!viewport || !anchor || anchor.row.parentElement !== this.props.contentRef.current) return
    restoreAnchor(viewport, anchor)
  }

  render(): ReactNode {
    return (
      <div className='conversation-content' ref={this.props.contentRef}>
        <HistoryDisclosures.Provider value={this.props.disclosures}>
          {this.props.children}
        </HistoryDisclosures.Provider>
      </div>
    )
  }
}

/** The subscription is local: a new frame only schedules this subtree. Deferring the
 * immutable frame lets React interrupt the expensive child render for composer input. */
export function LiveConversation({ stream, ...props }:
  & Omit<
    Extract<ComponentProps<typeof Conversation>, { readOnly?: false }>,
    'liveMessages' | 'toolExecutions' | 'toolSummary'
  >
  & { stream: ConversationStream })
{
  const frame = useSyncExternalStore(stream.subscribe, stream.getSnapshot)
  const deferred = useDeferredValue(frame)
  return <Conversation {...props} {...deferred} />
}

/** Assembles history, the live stream, and tool executions for the selected display policies. */
export const Conversation = memo(function Conversation(
  {
    activity,
    agentName,
    activityDetail,
    compaction,
    compactionModel,
    autoCompactionEnabled,
    piSettings,
    piSettingsError,
    piSettingsLoading,
    onOpenPiSettings,
    onRequestPiSettings,
    onLoadCompactionInput,
    messages,
    liveMessages,
    conversationView,
    reasoningView,
    turnView,
    navigationRequest,
    pendingSteering,
    repositoryRoot,
    scrollToBottomRequest,
    requestDurations,
    toolDurations,
    toolExecutions,
    toolSummary = toolExecutions,
    workingDirectory,
    onError,
    onFork,
    onDelete,
    onOpenShubAgentSession,
    onRetry,
    onRetractSteering,
    readOnly = false,
  }:
    & {
      activity: Activity | null
      agentName?: string
      activityDetail?: string
      compaction?: CompactionOperation | null
      compactionModel?: JsonObject
      autoCompactionEnabled?: boolean
      piSettings?: PiSettingsSnapshot | null
      piSettingsError?: string | null
      piSettingsLoading?: boolean
      onOpenPiSettings?: () => void
      onRequestPiSettings?: () => void
      onLoadCompactionInput?: (runId: string) => Promise<CompactionInputCapture>
      messages: JsonObject[]
      liveMessages: LiveMessage[]
      conversationView: ConversationView
      reasoningView: ReasoningView
      turnView: TurnView
      navigationRequest?: { id: number; target: ConversationNavigationTarget }
      pendingSteering: string[]
      repositoryRoot?: string | null
      requestDurations: ReadonlyMap<number, number>
      scrollToBottomRequest: number
      toolDurations: ReadonlyMap<string, number>
      toolExecutions: ToolExecution[]
      toolSummary?: ToolExecution[]
      onError: (cause: unknown) => void
    }
    & ({
      readOnly: true
      workingDirectory?: never
      onFork?: never
      onDelete?: never
      onOpenShubAgentSession?: never
      onRetry?: never
      onRetractSteering?: never
      onOpenPiSettings?: never
      onRequestPiSettings?: never
      onLoadCompactionInput?: never
    } | {
      readOnly?: false
      workingDirectory: string
      onFork: (entryId: string) => Promise<boolean>
      onDelete: (entryId: string) => Promise<boolean>
      onOpenShubAgentSession?: (cwd: string, sessionPath: string) => Promise<void>
      onRetry?: (prompt: string) => Promise<void>
      onRetractSteering: (index: number, message: string) => Promise<void>
    }),
) {
  useEffect(() => {
    workload.conversationCommits++
  })
  const showToolCalls = conversationView === 'show'
  const allMessages = messages
  const persistedCompaction = useMemo(() => {
    if (!compaction) return false
    if (allMessages.some((message) => compactionMessageMatchesOperation(message, compaction)))
      return true
    return compaction.status === 'unknown' && compaction.startedAt === undefined
      && allMessages.some((message) =>
        message.role === 'custom' && message.customType === 'compaction'
      )
  }, [allMessages, compaction])
  const transientCompaction = compaction && !persistedCompaction ? compaction : null
  const operationForMessage = useCallback(
    (message: JsonObject) =>
      compactionMessageMatchesOperation(message, compaction ?? null) ? compaction : undefined,
    [compaction],
  )
  const { historyCallsById, resultsByCallId, callIndices } = useMemo(
    () => {
      const callIndices = new Map<string, number>()
      const calls = allMessages.flatMap((message, index) => {
        const calls = toolCallsInMessage(message)
        for (const call of calls) callIndices.set(call.id, index)
        return calls
      })
      const results = new Map(allMessages.flatMap((message) => {
        const result = toolResultInMessage(message)
        return result ? [[result.toolCallId, result] as const] : []
      }))
      return {
        callIndices,
        historyCallsById: new Map(calls.map((call) => [call.id, call])),
        resultsByCallId: results,
      }
    },
    [allMessages],
  )
  const [disclosures] = useState(() => new Map<string, boolean>())
  const [focusedIndex, setFocusedIndex] = useState<number>()
  const [showScrollToBottom, setShowScrollToBottom] = useState(false)
  const questions = useContext(PendingQuestionsContext)
  const protectedIndex = useMemo(() => {
    let first = focusedIndex ?? allMessages.length
    for (const question of questions?.pending ?? []) {
      first = Math.min(first, callIndices.get(question.toolCallId) ?? first)
    }
    for (const tool of toolExecutions) {
      if (!tool.result && tool.status !== 'interrupted' && !resultsByCallId.has(tool.id))
        first = Math.min(first, callIndices.get(tool.id) ?? first)
    }
    return first
  }, [focusedIndex, questions, toolExecutions, callIndices, resultsByCallId, allMessages.length])
  const initialHistoryStart = useMemo(
    () => conversationHistoryStart(allMessages, allMessages.length),
    [allMessages],
  )
  const [history, setHistory] = useState<HistoryWindow>(() => ({
    start: initialHistoryStart,
    end: allMessages.length,
  }))
  const [filledAt, setFilledAt] = useState<number>()
  const renderedHistoryEnd = showScrollToBottom
    ? Math.min(history.end, allMessages.length)
    : allMessages.length
  const atTail = renderedHistoryEnd === allMessages.length
  const start = history.end > allMessages.length
    ? Math.min(history.start, initialHistoryStart)
    : history.start
  const renderedHistoryStart = showScrollToBottom || filledAt === allMessages.length
    ? start
    : followingHistoryStart(allMessages, start, protectedIndex)
  if (history.start !== renderedHistoryStart || history.end > allMessages.length) {
    setHistory({ start: renderedHistoryStart, end: renderedHistoryEnd })
  }
  const reconcile = useMemo(() => indexConversationHistory(allMessages), [allMessages])
  const renderedMessageEntries = useMemo(
    () => {
      const start = performance.now()
      const entries = reconcile(liveMessages, renderedHistoryStart, renderedHistoryEnd)
      maxima.maxReconcileMs = Math.max(maxima.maxReconcileMs, Math.round(performance.now() - start))
      return entries
    },
    [reconcile, liveMessages, renderedHistoryStart, renderedHistoryEnd],
  )
  const renderedMessages = useMemo(
    () => renderedMessageEntries.map(({ message }) => message),
    [renderedMessageEntries],
  )
  const supersededFailures = useMemo(
    () => supersededProviderFailures(renderedMessages),
    [renderedMessages],
  )
  // A cut through a turn is not the end of an unanswered response.
  const active = !atTail || activity !== null
  const responseNotices = useMemo(
    () => assistantResponseNotices(renderedMessages, active),
    [renderedMessages, active],
  )
  const isRenderableMessage = useCallback(
    (message: JsonObject): boolean =>
      (responseNotices.has(message)
        || isVisibleConversationMessage(message, reasoningView !== 'hidden'))
      && !supersededFailures.has(message),
    [reasoningView, responseNotices, supersededFailures],
  )
  const isReasoningOnlyMessage = useCallback(
    (message: JsonObject): boolean =>
      !responseNotices.has(message) && reasoningOnlyMessageText(message) !== undefined,
    [responseNotices],
  )
  const executionsByCallId = useMemo(
    () => new Map(toolExecutions.map((execution) => [execution.id, execution])),
    [toolExecutions],
  )
  const { usagesByMessage, turnNumbers } = useMemo(
    () => {
      if (turnView === 'hide') {
        return {
          usagesByMessage: new Map<number, MessageUsage>(),
          turnNumbers: new Map<number, number>(),
        }
      }
      /** Call IDs whose result has arrived, either from history or a live tool_execution_end. */
      const resolvedCallIds = new Set([
        ...resultsByCallId.keys(),
        ...toolSummary.filter((execution) => execution.result !== undefined).map((execution) =>
          execution.id
        ),
      ])
      const allUsages = turnUsageByMessage(allMessages, resolvedCallIds)
      const usagesByMessage = turnView === 'responses'
        ? new Map([...allUsages].filter(([index]) => {
          const message = allMessages[index]
          return message !== undefined && isAssistantResponseMessage(message)
        }))
        : allUsages
      const turnNumbers = new Map<number, number>()
      let turnNum = 0
      for (const idx of [...usagesByMessage.keys()].sort((a, b) => a - b)) {
        turnNumbers.set(idx, ++turnNum)
      }
      return { usagesByMessage, turnNumbers }
    },
    [allMessages, resultsByCallId, toolSummary, turnView],
  )
  const liveCallsById = useMemo(
    () =>
      new Map(
        liveMessages
          .flatMap(({ message }) => toolCallsInMessage(message))
          .map((call) => [call.id, call]),
      ),
    [liveMessages],
  )
  const { standalone, childrenByParent } = useMemo(
    () => groupToolExecutions(executionsByCallId, historyCallsById, liveCallsById),
    [executionsByCallId, historyCallsById, liveCallsById],
  )
  /** Retry handler per failed assistant message, bound to the prompt it should resend. */
  // A long turn can be split at the mount boundary. Retry still needs its original prompt.
  const precedingPrompt = useMemo(() => {
    for (let i = renderedHistoryStart - 1; i >= 0; i--) {
      const message = allMessages[i]
      if (!message) continue
      const prompt = userPromptText(message)
      if (prompt !== undefined) return prompt
    }
    return undefined
  }, [allMessages, renderedHistoryStart])
  const retryByMessage = useMemo(() => {
    const bound = new WeakMap<JsonObject, () => Promise<void>>()
    if (!onRetry) return bound
    let lastUserPrompt = precedingPrompt
    for (const message of renderedMessages) {
      const prompt = userPromptText(message)
      if (prompt !== undefined) lastUserPrompt = prompt
      if (
        providerError(message) && !supersededFailures.has(message)
        && lastUserPrompt !== undefined
      ) {
        const retryPrompt = lastUserPrompt
        bound.set(message, () => onRetry(retryPrompt))
      }
    }
    return bound
  }, [renderedMessages, onRetry, precedingPrompt, supersededFailures])
  // The newest assistant reply is the only one a generated form can still submit from; earlier
  // replies have had the conversation move on, so their submit buttons stay disabled.
  const latestAssistantIndex = useMemo(
    () => allMessages.findLastIndex(message => message.role === 'assistant'),
    [allMessages],
  )
  const renderedItems = useMemo<ConversationRenderItem[]>(() => {
    if (turnView === 'show')
      return renderedMessageEntries.map((entry) => ({ kind: 'entry', entry }))

    const pending: PendingConversationRenderItem[] = []
    for (const entry of renderedMessageEntries) {
      const visibleCalls = showToolCalls ? toolCallsInMessage(entry.message) : []
      const messageVisible = isRenderableMessage(entry.message)
      if (!messageVisible && visibleCalls.length === 0) continue
      const live = entry.source === 'live'
      if (!isReasoningOnlyMessage(entry.message) || visibleCalls.length > 0) {
        pending.push({ kind: 'entry', entry })
        continue
      }
      const previous = pending[pending.length - 1]
      if (previous?.kind === 'reasoning' && previous.live === live) {
        previous.entries.push(entry)
      } else {
        pending.push({ kind: 'reasoning', entries: [entry], live })
      }
    }
    return pending.flatMap((item): ConversationRenderItem[] => {
      if (item.kind === 'entry') return [item]
      const firstEntry = item.entries[0]
      if (!firstEntry) return []
      if (item.entries.length === 1) return [{ kind: 'entry', entry: firstEntry }]
      const message = mergeReasoningMessages(item.entries.map(({ message }) => message))
      return message === undefined ? [] : [{ ...item, message }]
    })
  }, [
    isReasoningOnlyMessage,
    isRenderableMessage,
    renderedMessageEntries,
    showToolCalls,
    turnView,
  ])
  const hasVisibleMessages = renderedMessages.some(isRenderableMessage)
  const conversationRef = useRef<HTMLElement>(null)
  const conversationContentRef = useRef<HTMLDivElement>(null)
  const autoScrollRef = useRef(true)
  const previousScrollTopRef = useRef(0)
  const upwardIntentUntil = useRef(0)
  /** Prevents onScroll from re-enabling auto-scroll during a navigation scroll. */
  const navigationInProgressRef = useRef(false)
  const [highlightedTarget, setHighlightedTarget] = useState<string>()

  const readingPosition = useRef<HistoryAnchor>(null)
  const rememberPosition = useCallback(() => {
    const viewport = conversationRef.current
    const content = conversationContentRef.current
    readingPosition.current = !autoScrollRef.current && viewport && content
      ? readingAnchor(viewport, content)
      : null
  }, [])
  const pendingShift = useRef<{ range: HistoryWindow; direction: HistoryDirection } | null>(null)
  const loadHistory = useCallback((direction: HistoryDirection): void => {
    const viewport = conversationRef.current
    if (!viewport?.clientHeight || pendingShift.current || navigationInProgressRef.current) return
    const { scrollHeight, scrollTop, clientHeight } = viewport
    if (autoScrollRef.current && scrollHeight > clientHeight) return
    if (direction === 'older') {
      if (renderedHistoryStart === 0 || !isNearHistoryTop(scrollTop, clientHeight)) return
    } else if (atTail || scrollHeight - scrollTop - clientHeight > clientHeight) return
    const range = extendHistoryWindow(allMessages, {
      start: renderedHistoryStart,
      end: renderedHistoryEnd,
    }, direction)
    pendingShift.current = { range, direction }
    const filling = autoScrollRef.current
    startTransition(() => {
      setFilledAt(filling ? allMessages.length : undefined)
      setHistory(range)
    })
  }, [allMessages, renderedHistoryStart, renderedHistoryEnd, atTail])

  useLayoutEffect(() => {
    const viewport = conversationRef.current
    if (!viewport) return
    // Ignore the scroll event caused by the child's anchor correction.
    previousScrollTopRef.current = viewport.scrollTop
    const shift = pendingShift.current?.range === history ? pendingShift.current : null
    if (shift) pendingShift.current = null
    if (
      shift && !autoScrollRef.current && viewport.clientHeight
      && viewport.scrollHeight > viewport.clientHeight
      && history.end - history.start > READING_WINDOW_LIMIT
    ) {
      const trimmed = trimHistoryWindow(
        history,
        shift.direction,
        retainedHistory(viewport, history),
      )
      if (trimmed.start !== history.start || trimmed.end !== history.end) {
        // Repeat the edge check after trimming if this batch consisted of hidden rows.
        pendingShift.current = { range: trimmed, direction: shift.direction }
        setHistory(trimmed)
        return
      }
    }
    rememberPosition()
    // Continue through batches with no visible rows, but never chase both edges.
    const frame = window.requestAnimationFrame(() => {
      if (viewport.scrollHeight <= viewport.clientHeight) {
        loadHistory(renderedHistoryStart ? 'older' : 'newer')
      } else if (shift && !autoScrollRef.current) loadHistory(shift.direction)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [history, loadHistory, renderedHistoryStart, rememberPosition])

  /** Keeps a followed conversation pinned to its latest rendered content before paint. */
  const scrollToLiveBottom = useCallback(() => {
    const conversation = conversationRef.current
    if (!autoScrollRef.current || !conversation) return
    conversation.scrollTop = conversation.scrollHeight
    previousScrollTopRef.current = conversation.scrollTop
  }, [])

  useEffect(() => {
    const content = conversationContentRef.current
    if (!content) return
    // Keep layout work out of ResizeObserver delivery while pinning late content resizes.
    let frame: number | undefined
    const observer = new ResizeObserver(() => {
      if (frame !== undefined) return
      frame = window.requestAnimationFrame(() => {
        frame = undefined
        const viewport = conversationRef.current
        const anchor = readingPosition.current
        // Late image and Markdown layout above a stationary reader can outlive the commit.
        if (
          !autoScrollRef.current && !navigationInProgressRef.current && viewport && anchor
          && anchor.row.parentElement === content && viewport.scrollTop === anchor.scrollTop
        ) {
          restoreAnchor(viewport, anchor)
          previousScrollTopRef.current = viewport.scrollTop
          anchor.scrollTop = viewport.scrollTop
        } else scrollToLiveBottom()
      })
    })
    observer.observe(content)
    return () => {
      observer.disconnect()
      if (frame !== undefined) window.cancelAnimationFrame(frame)
    }
  }, [scrollToLiveBottom])

  useLayoutEffect(scrollToLiveBottom, [
    activity,
    liveMessages,
    pendingSteering.length,
    renderedHistoryStart,
    renderedHistoryEnd,
    scrollToLiveBottom,
    toolExecutions,
    allMessages.length,
  ])

  useEffect(() => {
    if (scrollToBottomRequest > 0) resumeAutoScroll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollToBottomRequest])

  // Prepare each request once. Scrolling or receiving a snapshot must not replay it.
  const [prepared, setPrepared] = useState<typeof navigationRequest>()
  useLayoutEffect(() => {
    if (!navigationRequest || navigationRequest.id === prepared?.id) return
    const { target } = navigationRequest
    const index = target.kind === 'tool'
      ? callIndices.get(target.id) ?? allMessages.length
      : target.index
    if (index < 0 || (target.kind !== 'tool' && index >= allMessages.length)) return
    pendingShift.current = null
    autoScrollRef.current = false
    setShowScrollToBottom(true)
    setFilledAt(undefined)
    const mounted = index >= renderedHistoryStart && (index < renderedHistoryEnd
      || (index === allMessages.length && atTail))
    // Removing a focused node does not reliably fire blur. An explicit jump must
    // not pin a discarded row and remount the entire gap on return to the tail.
    if (!mounted) setFocusedIndex(undefined)
    setHistory(
      mounted
        ? { start: renderedHistoryStart, end: renderedHistoryEnd }
        : historyAroundTarget(allMessages, index),
    )
    setPrepared(navigationRequest)
    setHighlightedTarget(undefined)
  }, [
    navigationRequest,
    prepared,
    callIndices,
    allMessages,
    renderedHistoryStart,
    renderedHistoryEnd,
    atTail,
  ])

  // Wait for the requested range to commit. Keep the scroll independent of streaming updates.
  useLayoutEffect(() => {
    if (!prepared) return
    const targetKey = navigationTargetKey(prepared.target)
    const selector = prepared.target.kind === 'tool'
      ? `[data-tool-call-id="${CSS.escape(prepared.target.id)}"]`
      : `[data-message-index="${prepared.target.index}"]`
    const conversation = conversationRef.current
    const target = conversation?.querySelector<HTMLElement>(selector)
    if (!conversation || !target) return
    const centeredTarget = prepared.target.kind === 'tool'
      || target.querySelector('.compaction-card') !== null
    navigationInProgressRef.current = true
    let cancelled = false
    let finished = false
    let highlightTimeout: number | undefined
    let fallbackRaf: number | undefined
    const finishNavigation = () => {
      if (cancelled || finished) return
      finished = true
      window.cancelAnimationFrame(fallbackRaf ?? 0)
      conversation.removeEventListener('scrollend', finishNavigation)
      navigationInProgressRef.current = false
      rememberPosition()
      setHighlightedTarget(targetKey)
      highlightTimeout = window.setTimeout(() => {
        if (!cancelled) setHighlightedTarget(undefined)
      }, 1500)
    }
    // Wait two frames for the target to mount and its layout to settle before scrolling.
    requestAnimationFrame(() => {
      if (cancelled) return
      requestAnimationFrame(() => {
        if (cancelled) return
        conversation.addEventListener('scrollend', finishNavigation)
        target.scrollIntoView({
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
            ? 'auto'
            : 'smooth',
          block: centeredTarget ? 'center' : 'end',
        })
        // Fallback for browsers without scrollend: poll until position stabilizes.
        let stableFrames = 0
        let lastTop = conversation.scrollTop
        const poll = () => {
          if (cancelled || finished) return
          if (conversation.scrollTop === lastTop) {
            stableFrames += 1
            if (stableFrames >= 3) {
              finishNavigation()
              return
            }
          } else {
            lastTop = conversation.scrollTop
            stableFrames = 0
          }
          fallbackRaf = requestAnimationFrame(poll)
        }
        fallbackRaf = requestAnimationFrame(poll)
      })
    })
    return () => {
      cancelled = true
      conversation.removeEventListener('scrollend', finishNavigation)
      window.cancelAnimationFrame(fallbackRaf ?? 0)
      window.clearTimeout(highlightTimeout)
      navigationInProgressRef.current = false
    }
  }, [prepared, rememberPosition])

  /** Tracks scrolling without mistaking layout-driven Markdown reflows for user input. */
  function handleConversationScroll(): void {
    const el = conversationRef.current
    if (!el) return
    const previousScrollTop = previousScrollTopRef.current
    const scrollTop = el.scrollTop
    previousScrollTopRef.current = scrollTop
    if (navigationInProgressRef.current) return
    if (
      performance.now() < upwardIntentUntil.current
      && suspendsAutoScrollAfterUpwardScroll(previousScrollTop, scrollTop)
    ) {
      upwardIntentUntil.current = 0
      suspendAutoScroll()
    } else if (
      !autoScrollRef.current && atTail
      && resumesAutoScrollAfterDownwardScroll(
        previousScrollTop,
        scrollTop,
        el.scrollHeight,
        el.clientHeight,
      )
    ) {
      autoScrollRef.current = true
      setShowScrollToBottom(false)
    }
    rememberPosition()
    if (scrollTop !== previousScrollTop)
      loadHistory(scrollTop < previousScrollTop ? 'older' : 'newer')
  }

  /** Stops following as soon as deliberate upward movement is observed. */
  function suspendAutoScroll(): void {
    if (autoScrollRef.current) setHistory({ start: renderedHistoryStart, end: allMessages.length })
    autoScrollRef.current = false
    setShowScrollToBottom(true)
  }

  /** Firefox can deliver compositor scroll events several frames after the wheel.
   * Require actual viewport movement so scrolling inside tool output doesn't pause follow. */
  function markUpwardScrollIntent(): void {
    upwardIntentUntil.current = performance.now() + 250
  }

  function handleConversationWheel(event: WheelEvent<HTMLElement>): void {
    if (event.deltaY < 0) {
      markUpwardScrollIntent()
      // Navigation into sparse history may leave the reader on the native scroll limit.
      if (event.currentTarget.scrollTop === 0) loadHistory('older')
    } else if (event.deltaY > 0 && !atTail) loadHistory('newer')
  }

  function userTimestampBefore(messages: JsonObject[], index: number): number | undefined {
    for (let messageIndex = index - 1; messageIndex >= 0; messageIndex -= 1) {
      const message = messages[messageIndex]
      if (message.role !== 'user') continue
      return typeof message.timestamp === 'number' ? message.timestamp : undefined
    }
    return undefined
  }

  function handleConversationKeyDown(event: KeyboardEvent<HTMLElement>): void {
    const upward = ['ArrowUp', 'PageUp', 'Home'].includes(event.key)
      || (event.key === ' ' && event.shiftKey)
    if (!upward || event.defaultPrevented) return
    if (event.target === event.currentTarget && event.currentTarget.scrollTop > 0) {
      // The focused viewport owns this key; native scrolling can start a frame later.
      suspendAutoScroll()
    } else {
      markUpwardScrollIntent()
    }
  }

  /** Resumes automatic scrolling and returns to the bottom of the conversation. */
  function resumeAutoScroll(): void {
    upwardIntentUntil.current = 0
    pendingShift.current = null
    autoScrollRef.current = true
    setShowScrollToBottom(false)
    const conversation = conversationRef.current
    if (!conversation) return
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth'
    conversation.scrollTo({ top: conversation.scrollHeight, behavior })
  }

  return (
    <section
      aria-live='polite'
      className='conversation'
      onFocusCapture={(event) => {
        const row = event.target.closest<HTMLElement>('.conversation-history-entry')
        setFocusedIndex(row ? Number(row.dataset.messageIndex) : undefined)
      }}
      onBlurCapture={() => setFocusedIndex(undefined)}
      onKeyDown={handleConversationKeyDown}
      onPointerMove={(event) => {
        if (event.buttons > 0) markUpwardScrollIntent()
      }}
      onScroll={handleConversationScroll}
      onTouchMove={markUpwardScrollIntent}
      onWheel={handleConversationWheel}
      ref={conversationRef}
      tabIndex={0}
    >
      <HistoryContent
        disclosures={disclosures}
        contentRef={conversationContentRef}
        historyStart={renderedHistoryStart}
        reading={showScrollToBottom}
        viewportRef={conversationRef}
      >
        {renderedItems.map((renderItem) => {
          if (renderItem.kind === 'reasoning') {
            const { entries, live, message } = renderItem
            const firstEntry = entries[0]
            if (!firstEntry) return null
            const historyIndices = entries.flatMap((entry) =>
              entry.source === 'history' ? [entry.historyIndex] : []
            )
            const targeted = historyIndices.some((index) =>
              highlightedTarget === `message:${index}`
            )
            return (
              <div
                className={`${live ? 'conversation-entry' : 'conversation-history-entry'} ${
                  targeted
                    ? 'conversation-reasoning-entry conversation-target'
                    : 'conversation-reasoning-entry'
                }`}
                data-message-index={historyIndices[0]}
                data-message-end={(historyIndices.at(-1) ?? -1) + 1}
                key={firstEntry.key}
              >
                {historyIndices.slice(1).map((index) => (
                  <span
                    aria-hidden='true'
                    className='conversation-message-anchor'
                    data-message-index={index}
                    key={index}
                  />
                ))}
                <HistoryRowKey.Provider value={firstEntry.key}>
                  <MessageCard
                    readOnly={readOnly}
                    autoCompactionEnabled={autoCompactionEnabled}
                    compactionModel={compactionModel}
                    compactionOperation={operationForMessage(message)}
                    message={message}
                    onError={onError}
                    onFork={onFork}
                    onDelete={onDelete}
                    onOpenPiSettings={onOpenPiSettings}
                    onRequestPiSettings={onRequestPiSettings}
                    onLoadCompactionInput={onLoadCompactionInput}
                    piSettings={piSettings}
                    piSettingsError={piSettingsError}
                    piSettingsLoading={piSettingsLoading}
                    live={live}
                    mergeReasoning
                    reasoningView={reasoningView}
                  />
                </HistoryRowKey.Provider>
              </div>
            )
          }

          const { entry } = renderItem
          const { message } = entry
          if (entry.source === 'history') {
            const index = entry.historyIndex
            const calls = showToolCalls ? toolCallsInMessage(message) : []
            const usage = usagesByMessage.get(index)
            const requestTimestamp = usage ? userTimestampBefore(allMessages, index) : undefined
            const messageVisible = isRenderableMessage(message)
            if (!messageVisible && calls.length === 0) return null
            const reasoningEntry = messageVisible && calls.length === 0
              && isReasoningOnlyMessage(message)
            return (
              <div
                className={`${
                  highlightedTarget === `message:${index}`
                    ? 'conversation-history-entry conversation-target'
                    : 'conversation-history-entry'
                }${reasoningEntry ? ' conversation-reasoning-entry' : ''}`}
                data-message-index={index}
                key={entry.key}
              >
                {messageVisible && (
                  <HistoryRowKey.Provider value={entry.key}>
                    <MessageCard
                      latest={index === latestAssistantIndex}
                      readOnly={readOnly}
                      autoCompactionEnabled={autoCompactionEnabled}
                      compactionModel={compactionModel}
                      compactionOperation={operationForMessage(message)}
                      message={message}
                      onError={onError}
                      onFork={onFork}
                      onDelete={onDelete}
                      onOpenPiSettings={onOpenPiSettings}
                      onRequestPiSettings={onRequestPiSettings}
                      onLoadCompactionInput={onLoadCompactionInput}
                      onRetry={retryByMessage.get(message)}
                      piSettings={piSettings}
                      piSettingsError={piSettingsError}
                      piSettingsLoading={piSettingsLoading}
                      mergeReasoning={turnView !== 'show'}
                      reasoningView={reasoningView}
                      responseNotice={responseNotices.get(message)}
                    />
                  </HistoryRowKey.Provider>
                )}
                {calls.map((call) => {
                  const execution = executionsByCallId.get(call.id)
                  const result = resultsByCallId.get(call.id) ?? execution?.result
                  return (
                    <ToolCallCard
                      readOnly={readOnly}
                      args={call.args}
                      hasResult={result !== undefined}
                      id={call.id}
                      durationMs={toolDurations.get(call.id)}
                      interrupted={execution?.status === 'interrupted'}
                      key={call.id}
                      name={call.name}
                      nestedExecutions={childrenByParent.get(call.id)}
                      recordedNestedCalls={result?.nestedCalls}
                      onError={onError}
                      onOpenShubAgentSession={onOpenShubAgentSession}
                      partialResultContent={execution?.partialResult?.content}
                      partialResultDetails={execution?.partialResult?.details}
                      repositoryRoot={repositoryRoot}
                      resultContent={result?.content}
                      workingDirectory={workingDirectory}
                      resultDetails={result?.details}
                      resultError={result?.isError}
                      startedAtMs={execution?.startedAt}
                      streaming={execution?.status === 'generating'}
                      streamingArguments={execution?.rawArguments}
                      targeted={highlightedTarget === `tool:${call.id}`}
                    />
                  )
                })}
                {usage && (
                  <TurnUsage
                    model={typeof message.model === 'string' ? message.model : undefined}
                    thinkingLevel={typeof message.thinkingLevel === 'string'
                      ? message.thinkingLevel
                      : undefined}
                    basaltSampling={message.basaltSampling}
                    timestamp={typeof message.timestamp === 'number'
                      ? message.timestamp
                      : undefined}
                    turnDurationMs={requestTimestamp === undefined
                      ? undefined
                      : requestDurations.get(requestTimestamp)}
                    turnNumber={turnNumbers.get(index)}
                    usage={usage}
                  />
                )}
              </div>
            )
          }

          const parts = assistantTurnParts(message)
          const calls = showToolCalls
            ? parts.flatMap((part) => part.kind === 'tool' ? [part.call] : [])
            : []
          const messageVisible = isRenderableMessage(message)
          if (!messageVisible && calls.length === 0) return null
          const reasoningEntry = messageVisible && calls.length === 0
            && isReasoningOnlyMessage(message)
          return (
            <div
              className={`conversation-entry${
                reasoningEntry ? ' conversation-reasoning-entry' : ''
              }`}
              key={entry.key}
            >
              {parts.map((part) => {
                if (part.kind === 'message')
                  return messageVisible
                    ? (
                      <MessageCard
                        readOnly={readOnly}
                        autoCompactionEnabled={autoCompactionEnabled}
                        compactionModel={compactionModel}
                        compactionOperation={operationForMessage(part.message)}
                        key='message'
                        latest={part.message.role === 'assistant'}
                        message={part.message}
                        onError={onError}
                        onFork={onFork}
                        onDelete={onDelete}
                        onOpenPiSettings={onOpenPiSettings}
                        onRequestPiSettings={onRequestPiSettings}
                        onLoadCompactionInput={onLoadCompactionInput}
                        onRetry={retryByMessage.get(part.message)}
                        piSettings={piSettings}
                        piSettingsError={piSettingsError}
                        piSettingsLoading={piSettingsLoading}
                        live
                        mergeReasoning={turnView !== 'show'}
                        reasoningView={reasoningView}
                        responseNotice={responseNotices.get(part.message)}
                      />
                    )
                    : null
                if (!showToolCalls) return null
                const execution = executionsByCallId.get(part.call.id)
                const result = execution?.result
                return (
                  <ToolCallCard
                    readOnly={readOnly}
                    animateLiveChanges
                    args={part.call.args}
                    hasResult={result !== undefined}
                    id={part.call.id}
                    durationMs={toolDurations.get(part.call.id)}
                    interrupted={execution?.status === 'interrupted'}
                    key={part.call.id}
                    name={part
                      .call
                      .name}
                    nestedExecutions={childrenByParent.get(part.call.id)}
                    onError={onError}
                    onOpenShubAgentSession={onOpenShubAgentSession}
                    partialResultContent={execution?.partialResult?.content}
                    partialResultDetails={execution?.partialResult?.details}
                    repositoryRoot={repositoryRoot}
                    resultContent={result?.content}
                    workingDirectory={workingDirectory}
                    resultDetails={result?.details}
                    resultError={result?.isError}
                    startedAtMs={execution?.startedAt}
                    streaming={execution?.status === 'generating'}
                    streamingArguments={execution?.rawArguments}
                    targeted={highlightedTarget === `tool:${part.call.id}`}
                  />
                )
              })}
            </div>
          )
        })}
        {atTail && showToolCalls && standalone.map((execution) => (
          <ToolCallCard
            readOnly={readOnly}
            animateLiveChanges
            args={execution.args}
            hasResult={execution.result !== undefined}
            id={execution.id}
            durationMs={toolDurations.get(execution.id)}
            interrupted={execution.status === 'interrupted'}
            key={execution.id}
            name={execution.name}
            nestedExecutions={childrenByParent.get(execution.id)}
            onError={onError}
            onOpenShubAgentSession={onOpenShubAgentSession}
            partialResultContent={execution.partialResult?.content}
            partialResultDetails={execution.partialResult?.details}
            repositoryRoot={repositoryRoot}
            resultContent={execution.result?.content}
            workingDirectory={workingDirectory}
            resultDetails={execution.result?.details}
            resultError={execution.result?.isError}
            startedAtMs={execution.startedAt}
            streaming={execution.status === 'generating'}
            streamingArguments={execution.rawArguments}
            targeted={highlightedTarget === `tool:${execution.id}`}
          />
        ))}
        {atTail && pendingSteering.map((message, index) => (
          <article
            className='message user pending-steering conversation-entry'
            key={`${message}-${index}`}
          >
            {!readOnly && (
              <div className='conversation-actions message-actions'>
                <RetractButton
                  onError={onError}
                  onRetract={async () => {
                    await onRetractSteering?.(index, message)
                  }}
                />
              </div>
            )}
            <div className='content'>
              <Markdown>{message || 'Image attached'}</Markdown>
            </div>
            <span className='pending-steering-status' role='status'>
              <i aria-hidden='true' />Waiting to steer…
            </span>
          </article>
        ))}
        {atTail && !hasVisibleMessages && pendingSteering
              .length === 0
          && !transientCompaction
          && (
            <div className='empty-conversation'>
              <span aria-hidden='true' className='brand-mark large'>π</span>
              <h2>Session ready</h2>
              <p>Send a message or use a command from your Pi installation.</p>
            </div>
          )}
        {atTail && transientCompaction && (
          <div className='conversation-entry'>
            <CompactionCard
              autoCompactionEnabled={autoCompactionEnabled}
              live
              model={compactionModel}
              onError={onError}
              onOpenPiSettings={onOpenPiSettings}
              onRequestPiSettings={onRequestPiSettings}
              onLoadCompactionInput={onLoadCompactionInput}
              operation={transientCompaction}
              piSettings={piSettings}
              piSettingsError={piSettingsError}
              piSettingsLoading={piSettingsLoading}
            />
          </div>
        )}
        {atTail && activity && !(compaction && isCompactionActive(compaction)) && (
          <div className='conversation-activity'>
            <ActivityIndicator activity={activity} agentName={agentName} detail={activityDetail} />
          </div>
        )}
      </HistoryContent>
      <button
        aria-label='Resume automatic scrolling'
        className={`scroll-to-bottom${showScrollToBottom ? ' visible' : ''}`}
        onClick={resumeAutoScroll}
        type='button'
      >
        <svg aria-hidden='true' viewBox='0 0 16 16' width='16' height='16'>
          <path
            d='m4 6 4 4 4-4'
            fill='none'
            stroke='currentColor'
            strokeLinecap='round'
            strokeLinejoin='round'
            strokeWidth='1.8'
          />
        </svg>
      </button>
    </section>
  )
})

export { ActivityIndicator } from './ActivityIndicator.tsx'

function navigationTargetKey(target: ConversationNavigationTarget): string {
  return target.kind === 'tool' ? `tool:${target.id}` : `message:${target.index}`
}
