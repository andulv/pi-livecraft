import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type WheelEvent,
} from 'react'
import type { PiSettingsSnapshot } from '../../../shared/pi-settings.ts'
import type { CompactionInputCapture } from '../../../shared/compaction-run.ts'
import type { JsonObject } from '../../../shared/types.ts'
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
  conversationMessageEntries,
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
  isAssistantResponseMessage,
  isVisibleConversationMessage,
  mergeReasoningMessages,
  providerError,
  reasoningOnlyMessageText,
  supersededProviderFailures,
  userPromptText,
  type ReasoningView,
  type TurnView,
} from './message-display.ts'
import { ToolCallCard } from './ToolCallCard.tsx'
import {
  conversationHistoryStart,
  isNearHistoryTop,
  nextHistoryBatchSize,
  refreshHistoryScrollAnchor,
  resumesAutoScrollAfterDownwardScroll,
  type HistoryScrollAnchor,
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

/** Assembles history, the live stream, and tool executions for the selected display policies. */
export const Conversation = memo(function Conversation(
  {
    activity,
    agentName,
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
    workingDirectory,
    onError,
    onFork,
    onDelete,
    onOpenShubAgentSession,
    onRetry,
    onRetractSteering,
  }: {
    activity: Activity | null
    agentName?: string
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
    conversationView: 'simple' | 'semi-detailed' | 'detailed'
    reasoningView: ReasoningView
    turnView: TurnView
    navigationRequest?: { id: number; target: ConversationNavigationTarget }
    pendingSteering: string[]
    repositoryRoot?: string | null
    requestDurations: ReadonlyMap<number, number>
    scrollToBottomRequest: number
    toolDurations: ReadonlyMap<string, number>
    toolExecutions: ToolExecution[]
    workingDirectory: string
    onError: (cause: unknown) => void
    onFork: (entryId: string) => Promise<boolean>
    onDelete: (entryId: string) => Promise<boolean>
    /** Opens the session a shub-agent run persisted, from its tool call card. */
    onOpenShubAgentSession?: (cwd: string, sessionPath: string) => Promise<void>
    onRetry?: (prompt: string) => Promise<void>
    onRetractSteering: (index: number, message: string) => Promise<void>
  },
) {
  const showToolCalls = conversationView !== 'simple'
  const semiDetailed = conversationView === 'semi-detailed'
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
  const messageEntries = useMemo(() => conversationMessageEntries(allMessages, liveMessages), [
    allMessages,
    liveMessages,
  ])
  const supersededFailures = useMemo(
    () => supersededProviderFailures(messageEntries.map(({ message }) => message)),
    [messageEntries],
  )
  const active = activity !== null
  const responseNotices = useMemo(
    () => assistantResponseNotices(messageEntries.map(({ message }) => message), active),
    [messageEntries, active],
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
  const { visibleMessages, toolCallIds, resultsByCallId } = useMemo(
    () => {
      const visible = allMessages.filter(isRenderableMessage)
      const calls = allMessages.flatMap(toolCallsInMessage)
      const results = new Map(allMessages.flatMap((message) => {
        const result = toolResultInMessage(message)
        return result ? [[result.toolCallId, result] as const] : []
      }))
      return {
        visibleMessages: visible,
        toolCallIds: new Set(calls.map((call) => call.id)),
        resultsByCallId: results,
      }
    },
    [allMessages, isRenderableMessage],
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
        ...toolExecutions.filter((execution) => execution.result !== undefined).map((execution) =>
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
    [allMessages, resultsByCallId, toolExecutions, turnView],
  )
  const liveToolCallIds = useMemo(
    () =>
      new Set(
        liveMessages
          .flatMap(({ message }) => toolCallsInMessage(message))
          .map((call) => call.id),
      ),
    [liveMessages],
  )
  /** Retry handler per failed assistant message, bound to the prompt it should resend. */
  const retryByMessage = useMemo(() => {
    const bound = new WeakMap<JsonObject, () => Promise<void>>()
    if (!onRetry) return bound
    let lastUserPrompt: string | undefined
    for (const { message } of messageEntries) {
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
  }, [messageEntries, onRetry, supersededFailures])
  const initialHistoryStart = useMemo(
    () => conversationHistoryStart(allMessages, allMessages.length),
    [allMessages],
  )
  const [historyStart, setHistoryStart] = useState(initialHistoryStart)
  const renderedHistoryStart = Math.min(historyStart, initialHistoryStart)
  const renderedMessageEntries = useMemo(
    () =>
      messageEntries.filter((entry) =>
        entry.source === 'live' || entry.historyIndex >= renderedHistoryStart
      ),
    [messageEntries, renderedHistoryStart],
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
  const visibleLiveMessages = messageEntries.filter(
    (entry) => entry.source === 'live' && isRenderableMessage(entry.message),
  )
  const conversationRef = useRef<HTMLDivElement>(null)
  const conversationContentRef = useRef<HTMLDivElement>(null)
  const autoScrollRef = useRef(true)
  const previousScrollTopRef = useRef(0)
  const upwardScrollIntentRef = useRef(false)
  /** Prevents onScroll from re-enabling auto-scroll during a navigation scroll. */
  const navigationInProgressRef = useRef(false)
  const [showScrollToBottom, setShowScrollToBottom] = useState(false)
  const [highlightedTarget, setHighlightedTarget] = useState<string>()

  /**
   * Mounts older history only when the reader reaches for it. The recent window is then the
   * steady state, so DOM, memory, and the work of each streamed commit no longer grow with the
   * length of the session. The browser's scroll anchoring keeps the viewport in place when a
   * batch is inserted above it; navigating to an unmounted target still mounts everything first.
   */
  const olderHistoryPendingRef = useRef(false)
  /** First visible message for a pending prepend, with its latest viewport position. */
  const historyAnchorRef = useRef<HistoryScrollAnchor | undefined>(undefined)
  const appliedHistoryStartRef = useRef(renderedHistoryStart)
  const loadOlderHistory = useCallback((): void => {
    const conversation = conversationRef.current
    if (!conversation) return
    if (olderHistoryPendingRef.current) {
      refreshHistoryScrollAnchor(historyAnchorRef.current)
      return
    }
    if (renderedHistoryStart === 0) return
    if (!isNearHistoryTop(conversation.scrollTop, conversation.clientHeight)) return
    const nextHistoryStart = conversationHistoryStart(
      allMessages,
      renderedHistoryStart,
      nextHistoryBatchSize(allMessages.length - renderedHistoryStart),
    )
    if (nextHistoryStart >= renderedHistoryStart) return
    const viewportTop = conversation.getBoundingClientRect().top
    const anchor = [...conversation.querySelectorAll('[data-message-index]')].find(
      (entry) => entry.getBoundingClientRect().bottom > viewportTop,
    )
    if (anchor)
      historyAnchorRef.current = {
        element: anchor,
        top: anchor.getBoundingClientRect().top,
      }
    olderHistoryPendingRef.current = true
    startTransition(() => {
      setHistoryStart((current) => Math.min(current, nextHistoryStart))
    })
  }, [allMessages, renderedHistoryStart])

  // Once an older batch is inserted above the viewport, put the reader back on the message they
  // were reading. The browser's own scroll anchoring is not dependable here, because it yields
  // to a wheel scroll still in progress; without this the viewport would stay at the mounted top
  // and skip everything in between.
  useLayoutEffect(() => {
    if (appliedHistoryStartRef.current === renderedHistoryStart) return
    appliedHistoryStartRef.current = renderedHistoryStart
    olderHistoryPendingRef.current = false
    const conversation = conversationRef.current
    const anchor = historyAnchorRef.current
    historyAnchorRef.current = undefined
    if (!conversation) return
    if (anchor?.element.isConnected) {
      const shift = anchor.element.getBoundingClientRect().top - anchor.top
      if (Math.abs(shift) > 1) conversation.scrollTop += shift
    }
    previousScrollTopRef.current = conversation.scrollTop
    if (renderedHistoryStart === 0) return
    // A window shorter than the viewport leaves no room to scroll up, so it could never grow on
    // scroll: look again after layout until the conversation overflows or is complete.
    const frame = window.requestAnimationFrame(loadOlderHistory)
    return () => window.cancelAnimationFrame(frame)
  }, [renderedHistoryStart, loadOlderHistory])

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
    // Scrolling inside the callback brings entries that content-visibility skipped into view;
    // they render at their real height, which resizes the content again within the same
    // delivery, and the browser reports a ResizeObserver loop. Pinning one frame later keeps
    // every delivery free of layout changes.
    let frame: number | undefined
    const observer = new ResizeObserver(() => {
      if (frame !== undefined) return
      frame = window.requestAnimationFrame(() => {
        frame = undefined
        scrollToLiveBottom()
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
    scrollToLiveBottom,
    toolExecutions,
    visibleMessages.length,
  ])

  useEffect(() => {
    if (scrollToBottomRequest > 0) resumeAutoScroll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollToBottomRequest])

  // Mount hidden targets first, then disable resize-driven live scrolling before navigation.
  useLayoutEffect(() => {
    if (!navigationRequest) return
    if (renderedHistoryStart > 0) {
      setHistoryStart(0)
      return
    }
    const targetKey = navigationTargetKey(navigationRequest.target)
    const selector = navigationRequest.target.kind === 'tool'
      ? `[data-tool-call-id="${CSS.escape(navigationRequest.target.id)}"]`
      : `[data-message-index="${navigationRequest.target.index}"]`
    const conversation = conversationRef.current
    const target = conversation?.querySelector<HTMLElement>(selector)
    if (!conversation || !target) return
    // Compaction rows sit at skipped history boundaries. Centering the target avoids a
    // content-visibility intrinsic-height correction leaving the real card above the viewport.
    const centeredTarget = navigationRequest.target.kind === 'tool'
      || target.querySelector('.compaction-card') !== null
    const historyEntry = centeredTarget
      ? target.closest<HTMLElement>('.conversation-history-entry')
      : null
    const previousContentVisibility = historyEntry?.style.contentVisibility
    if (historyEntry) historyEntry.style.contentVisibility = 'visible'
    const restoreHistoryVisibility = () => {
      if (!historyEntry || previousContentVisibility === undefined) return
      if (previousContentVisibility)
        historyEntry.style.contentVisibility = previousContentVisibility
      else historyEntry.style.removeProperty('content-visibility')
    }
    autoScrollRef.current = false
    navigationInProgressRef.current = true
    setShowScrollToBottom(true)
    let cancelled = false
    let finished = false
    let highlightTimeout: number | undefined
    let fallbackRaf: number | undefined
    let correctionRaf: number | undefined
    const revealTarget = () => {
      setHighlightedTarget(targetKey)
      highlightTimeout = window.setTimeout(() => {
        if (!cancelled) setHighlightedTarget(undefined)
      }, 1500)
    }
    const finishNavigation = () => {
      if (cancelled || finished) return
      finished = true
      window.cancelAnimationFrame(fallbackRaf ?? 0)
      conversation.removeEventListener('scrollend', finishNavigation)
      navigationInProgressRef.current = false
      if (!centeredTarget) {
        revealTarget()
        return
      }
      // Skipped entries above the target can replace their intrinsic height during the first
      // smooth scroll. A second, paint-time correction uses the now-rendered geometry.
      correctionRaf = requestAnimationFrame(() => {
        if (cancelled) return
        correctionRaf = requestAnimationFrame(() => {
          if (cancelled) return
          target.scrollIntoView({ behavior: 'auto', block: 'center' })
          revealTarget()
        })
      })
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
      window.cancelAnimationFrame(correctionRaf ?? 0)
      restoreHistoryVisibility()
      window.clearTimeout(highlightTimeout)
      navigationInProgressRef.current = false
    }
  }, [navigationRequest, renderedHistoryStart])

  /** Tracks scrolling without mistaking layout-driven Markdown reflows for user input. */
  function handleConversationScroll(): void {
    const el = conversationRef.current
    if (!el) return
    const previousScrollTop = previousScrollTopRef.current
    previousScrollTopRef.current = el.scrollTop
    if (navigationInProgressRef.current) return
    loadOlderHistory()
    if (
      upwardScrollIntentRef.current
      && suspendsAutoScrollAfterUpwardScroll(previousScrollTop, el.scrollTop)
    ) {
      upwardScrollIntentRef.current = false
      suspendAutoScroll()
      return
    }
    if (
      autoScrollRef.current || !resumesAutoScrollAfterDownwardScroll(
        previousScrollTop,
        el.scrollTop,
        el.scrollHeight,
        el.clientHeight,
      )
    ) return
    autoScrollRef.current = true
    setShowScrollToBottom(false)
  }

  /** Stops following as soon as deliberate upward movement is observed. */
  function suspendAutoScroll(): void {
    autoScrollRef.current = false
    setShowScrollToBottom(true)
  }

  /** Marks the current frame as containing deliberate upward scrolling. */
  function markUpwardScrollIntent(): void {
    upwardScrollIntentRef.current = true
    requestAnimationFrame(() => {
      upwardScrollIntentRef.current = false
    })
  }

  function handleConversationWheel(event: WheelEvent<HTMLDivElement>): void {
    if (event.deltaY < 0) markUpwardScrollIntent()
  }

  function userTimestampBefore(messages: JsonObject[], index: number): number | undefined {
    for (let messageIndex = index - 1; messageIndex >= 0; messageIndex -= 1) {
      const message = messages[messageIndex]
      if (message.role !== 'user') continue
      return typeof message.timestamp === 'number' ? message.timestamp : undefined
    }
    return undefined
  }

  function handleConversationKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey))
      markUpwardScrollIntent()
  }

  /** Resumes automatic scrolling and returns to the bottom of the conversation. */
  function resumeAutoScroll(): void {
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
      <div className='conversation-content' ref={conversationContentRef}>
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
                <MessageCard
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
                  <MessageCard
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
                )}
                {calls.map((call) => {
                  const execution = executionsByCallId.get(call.id)
                  const result = resultsByCallId.get(call.id) ?? execution?.result
                  return (
                    <ToolCallCard
                      args={call.args}
                      hasResult={result !== undefined}
                      semiDetailed={semiDetailed}
                      id={call.id}
                      durationMs={toolDurations.get(call.id)}
                      interrupted={execution?.status === 'interrupted'}
                      key={call.id}
                      name={call.name}
                      onError={onError}
                      onOpenShubAgentSession={onOpenShubAgentSession}
                      partialResultContent={execution?.partialResult?.content}
                      partialResultDetails={execution?.partialResult?.details}
                      repositoryRoot={repositoryRoot}
                      resultContent={result?.content}
                      workingDirectory={workingDirectory}
                      resultDetails={result?.details}
                      resultError={result?.isError}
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
                        autoCompactionEnabled={autoCompactionEnabled}
                        compactionModel={compactionModel}
                        compactionOperation={operationForMessage(part.message)}
                        key='message'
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
                    animateLiveChanges
                    args={part.call.args}
                    hasResult={result !== undefined}
                    semiDetailed={semiDetailed}
                    id={part.call.id}
                    durationMs={toolDurations.get(part.call.id)}
                    interrupted={execution?.status === 'interrupted'}
                    key={part.call.id}
                    name={part
                      .call
                      .name}
                    onError={onError}
                    onOpenShubAgentSession={onOpenShubAgentSession}
                    partialResultContent={execution?.partialResult?.content}
                    partialResultDetails={execution?.partialResult?.details}
                    repositoryRoot={repositoryRoot}
                    resultContent={result?.content}
                    workingDirectory={workingDirectory}
                    resultDetails={result?.details}
                    resultError={result?.isError}
                    streaming={execution?.status === 'generating'}
                    streamingArguments={execution?.rawArguments}
                    targeted={highlightedTarget === `tool:${part.call.id}`}
                  />
                )
              })}
            </div>
          )
        })}
        {showToolCalls && toolExecutions
          .filter((execution) =>
            !toolCallIds.has(execution.id) && !liveToolCallIds.has(execution.id)
          )
          .map((execution) => (
            <ToolCallCard
              animateLiveChanges
              args={execution.args}
              hasResult={execution.result !== undefined}
              semiDetailed={semiDetailed}
              id={execution.id}
              durationMs={toolDurations.get(execution.id)}
              interrupted={execution.status === 'interrupted'}
              key={execution.id}
              name={execution.name}
              onError={onError}
              onOpenShubAgentSession={onOpenShubAgentSession}
              partialResultContent={execution.partialResult?.content}
              partialResultDetails={execution.partialResult?.details}
              repositoryRoot={repositoryRoot}
              resultContent={execution.result?.content}
              workingDirectory={workingDirectory}
              resultDetails={execution.result?.details}
              resultError={execution.result?.isError}
              streaming={execution.status === 'generating'}
              streamingArguments={execution.rawArguments}
              targeted={highlightedTarget === `tool:${execution.id}`}
            />
          ))}
        {pendingSteering.map((message, index) => (
          <article
            className='message user pending-steering conversation-entry'
            key={`${message}-${index}`}
          >
            <div className='conversation-actions message-actions'>
              <RetractButton
                onError={onError}
                onRetract={() => onRetractSteering(index, message)}
              />
            </div>
            <div className='content'>
              <Markdown>{message || 'Image attached'}</Markdown>
            </div>
            <span className='pending-steering-status' role='status'>
              <i aria-hidden='true' />Waiting to steer…
            </span>
          </article>
        ))}
        {visibleMessages.length === 0 && visibleLiveMessages.length === 0 && pendingSteering
              .length === 0
          && !transientCompaction
          && (
            <div className='empty-conversation'>
              <span aria-hidden='true' className='brand-mark large'>π</span>
              <h2>Session ready</h2>
              <p>Send a message or use a command from your Pi installation.</p>
            </div>
          )}
        {transientCompaction && (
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
        {activity && !(compaction && isCompactionActive(compaction)) && (
          <div className='conversation-activity'>
            <ActivityIndicator activity={activity} agentName={agentName} />
          </div>
        )}
      </div>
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
