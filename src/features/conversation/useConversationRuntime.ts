import { useCallback, useEffect, useRef, useState } from 'react'
import type { RequestCause } from '../../api.ts'
import { getSnapshot, managerStreamSilenceMs, postClientLog } from '../../api.ts'
import {
  assistantMessageAfterEvent,
  assistantMessageInEvent,
} from '../../../shared/assistant-message-stream.ts'
import { isObject } from '../../../shared/is-object.ts'
import type { JsonObject, SessionSnapshot, SessionSnapshotResponse } from '../../../shared/types.ts'
import { activityAfterSnapshot, activityForPiEvent, type Activity } from './activity.ts'
import {
  applyCompactionEvent,
  failedManualCompaction,
  finishManualCompaction,
  manualCompactionOperation,
  reconcileCompactionState,
  type CompactionOperation,
} from './compaction.ts'
import { advanceEventSequence } from './event-sequence.ts'
import { addMessageUsage, messageUsage } from './message-usage.ts'
import { mergeSnapshotResponse } from './snapshot-merge.ts'
import { reconciliationLogMessage } from './reconciliation-log.ts'
import { maxima, workload } from '../diagnostics/workload.ts'
import { ConversationStream } from './conversation-stream.ts'
import { LiveUpdateScheduler } from './live-update-scheduler.ts'
import { SnapshotGate } from './snapshot-gate.ts'
import type { LiveMessage } from './message-reconciliation.ts'
import {
  applyToolCallUpdate,
  applyToolExecutionUpdate,
  interruptToolCallGeneration,
  toolCallInUpdate,
  toolExecutionDurationInEvent,
  toolExecutionInStartEvent,
  toolExecutionUpdateInEvent,
  type ToolExecution,
  type ToolResult,
} from './tool-protocol.ts'

/**
 * Minimum spacing between commits of streamed updates. Committing on every animation frame lets a
 * burst re-render the whole application dozens of times a second; a tenth of a second still reads
 * as live.
 */
const liveUpdateIntervalMs = 100

const emptySnapshot: SessionSnapshot = {
  state: null,
  messages: [],
  models: [],
  thinkingLevels: [],
  responseControls: null,
  commands: [],
  promptTemplates: [],
  stats: null,
  liveEvents: [],
}

const snapshotRefreshDelayMs = 100

interface SnapshotRefreshRequest {
  sessionId: string
  /** Latest trigger of this refresh; attributed to the snapshot fetch it causes. */
  cause: RequestCause
  needsRefresh: boolean
  cancelled: boolean
  promise: Promise<SessionSnapshotResponse | undefined>
}

/** Owns the selected conversation snapshot, live stream, replay, tools, and timing state. */
export function useConversationRuntime(
  selectedId: string,
  onError: (cause: unknown) => void,
  replayEvent: (
    sessionId: string,
    event: JsonObject,
    sequence?: number,
    observedAt?: number,
  ) => void,
  onSnapshotState: (sessionId: string, state: SessionSnapshot['state']) => void,
) {
  const [snapshot, setSnapshot] = useState<SessionSnapshot>(emptySnapshot)
  const [snapshotSessionId, setSnapshotSessionId] = useState('')
  const [stream] = useState(() => new ConversationStream())
  const [pendingSteering, setPendingSteering] = useState<string[]>([])
  const [activity, setActivity] = useState<Activity | null>(null)
  const [compaction, setCompaction] = useState<CompactionOperation | null>(null)
  const [observedToolDurations, setObservedToolDurations] = useState<ReadonlyMap<string, number>>(
    new Map(),
  )
  const [observedRequestDurations, setObservedRequestDurations] = useState<
    ReadonlyMap<number, number>
  >(new Map())
  const selectedIdRef = useRef(selectedId)
  const onSnapshotStateRef = useRef(onSnapshotState)
  onSnapshotStateRef.current = onSnapshotState
  const snapshotSessionIdRef = useRef('')
  const snapshotRefreshVersionRef = useRef(0)
  const snapshotRefreshRef = useRef<SnapshotRefreshRequest | undefined>(undefined)
  const appliedPiEventSequenceRef = useRef(0)
  const lastSelectedPiEventAtRef = useRef<number | undefined>(undefined)
  const hiddenSinceRef = useRef<number | undefined>(document.hidden ? Date.now() : undefined)
  const hiddenPiEventsRef = useRef(0)
  const hiddenSettlesRef = useRef(0)
  const appliedSnapshotsRef = useRef(0)
  const failedSnapshotsRef = useRef(0)
  const toolStartedAtRef = useRef(new Map<string, number>())
  const requestStartedAtRef = useRef<number | undefined>(undefined)
  const queueUpdateVersionRef = useRef(0)
  const liveMessageIndexRef = useRef(-1)
  const pendingLiveMessagesRef = useRef<LiveMessage[] | undefined>(undefined)
  const pendingToolExecutionsRef = useRef<ToolExecution[] | undefined>(undefined)
  const schedulerRef = useRef<LiveUpdateScheduler | undefined>(undefined)
  const snapshotGateRef = useRef<SnapshotGate | undefined>(undefined)
  snapshotGateRef.current ??= new SnapshotGate(document.hidden)
  const snapshotCursorRef = useRef('')
  selectedIdRef.current = selectedId

  /** Applies the latest streamed messages and tools in one commit. */
  const flushLiveUpdates = useCallback(() => {
    const pendingMessages = pendingLiveMessagesRef.current
    const pendingTools = pendingToolExecutionsRef.current
    pendingLiveMessagesRef.current = undefined
    pendingToolExecutionsRef.current = undefined
    stream.publish(pendingMessages, pendingTools)
  }, [stream])

  const scheduleLiveUpdate = useCallback(() => {
    const scheduler = (schedulerRef.current ??= new LiveUpdateScheduler(flushLiveUpdates, {
      intervalMs: liveUpdateIntervalMs,
      setTimer: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clearTimer: (timer) => window.clearTimeout(timer),
    }))
    scheduler.schedule()
  }, [flushLiveUpdates])

  /** Queues a complete public-RPC assistant message without rendering every streamed delta. */
  const queueLiveMessage = useCallback((message: JsonObject) => {
    const index = liveMessageIndexRef.current
    if (index < 0) return
    // Only the first delta after a flush needs a copy. The pending array is private
    // until flushLiveUpdates releases it to the stream and clears the ref.
    const next = pendingLiveMessagesRef.current ?? [...stream.getSnapshot().liveMessages]
    next[index] = { ...next[index], message }
    pendingLiveMessagesRef.current = next
    scheduleLiveUpdate()
  }, [scheduleLiveUpdate, stream])

  /** Queues tool state beside its streamed message so both commit in one frame. */
  const queueToolExecutions = useCallback(
    (update: (current: ToolExecution[]) => ToolExecution[]) => {
      const current = pendingToolExecutionsRef.current ?? stream.getTools()
      const next = update(current)
      if (next === current) return
      pendingToolExecutionsRef.current = next
      scheduleLiveUpdate()
    },
    [scheduleLiveUpdate, stream],
  )

  /** A new baseline, settled turn or session switch invalidates incomplete tool timers too. */
  const clearLiveUpdates = useCallback(() => {
    schedulerRef.current?.cancel()
    pendingLiveMessagesRef.current = undefined
    pendingToolExecutionsRef.current = undefined
    liveMessageIndexRef.current = -1
    toolStartedAtRef.current.clear()
    stream.publish([], [])
  }, [stream])

  /** Synchronizes the selected snapshot and replays newer buffered manager events. */
  const refreshSnapshot = useCallback((
    sessionId: string,
    cause: RequestCause,
  ): Promise<SessionSnapshotResponse | undefined> => {
    if (!sessionId) {
      const current = snapshotRefreshRef.current
      if (current) current.cancelled = true
      snapshotSessionIdRef.current = ''
      snapshotCursorRef.current = ''
      setSnapshot(emptySnapshot)
      setSnapshotSessionId('')
      setCompaction(null)
      return Promise.resolve(undefined)
    }
    const current = snapshotRefreshRef.current
    if (current?.sessionId === sessionId) {
      current.needsRefresh = true
      current.cause = cause
      return current.promise
    }
    if (current) current.cancelled = true
    const request = {
      sessionId,
      cause,
      needsRefresh: false,
      cancelled: false,
    } as SnapshotRefreshRequest
    request.promise = (async () => {
      let nextSnapshot: SessionSnapshotResponse | undefined
      // Fetch a newly selected session immediately, while retaining debounce for later refreshes.
      let delayNextRefresh = snapshotSessionIdRef.current === sessionId
      do {
        if (delayNextRefresh)
          await new Promise<void>((resolve) => window.setTimeout(resolve, snapshotRefreshDelayMs))
        if (request.cancelled) return nextSnapshot
        delayNextRefresh = true
        request.needsRefresh = false
        const version = ++snapshotRefreshVersionRef.current
        const sequenceAtStart = appliedPiEventSequenceRef.current
        try {
          const since = snapshotCursorRef.current || undefined
          nextSnapshot = await getSnapshot(
            sessionId,
            request.cause,
            delayNextRefresh && snapshotSessionIdRef
                  .current === sessionId
              ? since
              : undefined,
          )
          if (request.cancelled) return nextSnapshot
          if (version !== snapshotRefreshVersionRef.current || sessionId !== selectedIdRef.current)
            return nextSnapshot
          flushLiveUpdates()
          snapshotSessionIdRef.current = sessionId
          const response = nextSnapshot
          setSnapshot((current) => {
            const start = performance.now()
            const merged = mergeSnapshotResponse(current, response)
            maxima.maxMergeMs = Math.max(maxima.maxMergeMs, Math.round(performance.now() - start))
            return merged
          })
          snapshotCursorRef.current = response.cursor ?? ''
          setSnapshotSessionId(sessionId)
          appliedSnapshotsRef.current += 1
          const latestLiveSequence = response.liveEvents.at(-1)?.sequence ?? 0
          if (latestLiveSequence > appliedPiEventSequenceRef.current) {
            clearLiveUpdates()
            setActivity(null)
            appliedPiEventSequenceRef.current = 0
            for (const liveEvent of response.liveEvents) {
              replayEvent(sessionId, liveEvent.data, liveEvent.sequence, liveEvent.observedAt)
            }
          } else if (appliedPiEventSequenceRef.current === sequenceAtStart) {
            // A settled turn clears the backend's live-event buffer. Reconcile transient
            // state from Pi rather than retaining the last thinking/tool event we saw.
            onSnapshotStateRef.current(sessionId, response.state)
            if (response.state?.isStreaming === false && response.state.isCompacting !== true)
              clearLiveUpdates()
            setCompaction((current) =>
              reconcileCompactionState(current, response.state?.isCompacting)
            )
            setActivity((current) =>
              activityAfterSnapshot(current, response.state, response.liveEvents)
            )
          }
        } catch (cause) {
          snapshotCursorRef.current = ''
          if (
            !request.cancelled
            && version === snapshotRefreshVersionRef.current
            && sessionId === selectedIdRef.current
          ) {
            failedSnapshotsRef.current += 1
            onError(cause)
          }
          return nextSnapshot
        }
        if (snapshotGateRef.current?.followUp(request.needsRefresh))
          request.needsRefresh = false
      } while (request.needsRefresh && !request.cancelled)
      return nextSnapshot
    })()
      .finally(() => {
        if (snapshotRefreshRef.current === request) snapshotRefreshRef.current = undefined
      })
    snapshotRefreshRef.current = request
    return request.promise
  }, [clearLiveUpdates, flushLiveUpdates, onError, replayEvent])

  /** Reports only recovery attempts, not routine turn snapshots or brief tab switches. */
  const reconcileSnapshot = useCallback(async (
    sessionId: string,
    reason: 'visible' | 'reconnect',
    hiddenMs?: number,
    hiddenPiEvents?: number,
    hiddenSettles?: number,
  ): Promise<void> => {
    const started = Date.now()
    const managerSilenceMs = managerStreamSilenceMs()
    const piSilenceMs = lastSelectedPiEventAtRef.current === undefined
      ? undefined
      : Math.max(0, started - lastSelectedPiEventAtRef.current)
    const appliedBefore = appliedSnapshotsRef.current
    const failedBefore = failedSnapshotsRef.current
    const result = await refreshSnapshot(sessionId, `snapshot:${reason}`)
    const outcome = failedSnapshotsRef.current > failedBefore
      ? 'failed'
      : appliedSnapshotsRef.current > appliedBefore && selectedIdRef.current === sessionId
      ? 'applied'
      : 'stale'
    const mode = result ? 'mode' in result && result.mode === 'delta' ? 'delta' : 'full' : 'none'
    const message = reconciliationLogMessage({
      reason,
      outcome,
      hiddenMs,
      hiddenPiEvents,
      hiddenSettles,
      managerSilenceMs,
      piSilenceMs,
      durationMs: Math.max(0, Date.now() - started),
      mode,
      messages: result
        ? 'appended' in result ? result.appended.length : result.messages.length
        : undefined,
      streaming: typeof result?.state?.isStreaming === 'boolean'
        ? result.state.isStreaming
        : undefined,
    })
    if (message) void postClientLog('session-reconcile', message)
    else if (reason === 'visible') workload.emptyVisible++
    else workload.emptyReconnect++
  }, [refreshSnapshot])

  /** Runs an automatic snapshot now, or defers it while the page is hidden. */
  const scheduleSnapshot = useCallback((sessionId: string, cause: RequestCause): void => {
    if (snapshotGateRef.current?.schedule() === 'deferred') return
    void refreshSnapshot(sessionId, cause)
  }, [refreshSnapshot])

  /** Returning to a tab reconciles even if its event stream missed every event. */
  useEffect(() => {
    const onVisibilityChange = (): void => {
      if (document.hidden) {
        hiddenSinceRef.current = Date.now()
        hiddenPiEventsRef.current = 0
        hiddenSettlesRef.current = 0
      }
      const hiddenMs = hiddenSinceRef.current === undefined
        ? undefined
        : Math.max(0, Date.now() - hiddenSinceRef.current)
      if (
        snapshotGateRef.current?.visibilityChanged(document.hidden, selectedIdRef.current) === 'run'
      )
        void reconcileSnapshot(
          selectedIdRef.current,
          'visible',
          hiddenMs,
          hiddenPiEventsRef.current,
          hiddenSettlesRef.current,
        )
      if (!document.hidden) {
        hiddenSinceRef.current = undefined
        hiddenPiEventsRef.current = 0
        hiddenSettlesRef.current = 0
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [reconcileSnapshot])

  /** Applies a selected-session Pi event once, preserving stream sequence and replay order. */
  const handlePiEvent = useCallback(
    (
      sessionId: string,
      event: JsonObject,
      sequence?: number,
      observedAt?: number,
    ): void => {
      if (sessionId !== selectedIdRef.current) return
      const nextSequence = advanceEventSequence(appliedPiEventSequenceRef.current, sequence)
      if (nextSequence === null) return
      appliedPiEventSequenceRef.current = nextSequence
      lastSelectedPiEventAtRef.current = Date.now()
      if (document.hidden) {
        hiddenPiEventsRef.current += 1
        if (event.type === 'agent_settled') hiddenSettlesRef.current += 1
      }
      setCompaction((current) => applyCompactionEvent(current, event, observedAt ?? Date.now()))
      if (event.type === 'queue_update' && Array.isArray(event.steering)) {
        const steering = event.steering.filter((message): message is string =>
          typeof message === 'string'
        )
        const version = ++queueUpdateVersionRef.current
        setPendingSteering((current) => steering.length > current.length ? steering : current)
        const reconciled = snapshotGateRef.current?.schedule() === 'run'
          ? refreshSnapshot(sessionId, 'snapshot:queue-update')
          : undefined
        void (reconciled ?? Promise.resolve()).finally(() => {
          if (version === queueUpdateVersionRef.current && sessionId === selectedIdRef.current)
            setPendingSteering(steering)
        })
      }
      if (event.type === 'agent_start') requestStartedAtRef.current = performance.now()
      const streamedToolCall = toolCallInUpdate(event)
      if (streamedToolCall)
        queueToolExecutions((current) => applyToolCallUpdate(current, streamedToolCall))
      const toolExecutionUpdate = toolExecutionUpdateInEvent(event)
      if (toolExecutionUpdate)
        queueToolExecutions((current) => applyToolExecutionUpdate(current, toolExecutionUpdate))
      const startedTool = toolExecutionInStartEvent(event)
      if (startedTool) {
        toolStartedAtRef.current.set(startedTool.id, performance.now())
        queueToolExecutions((current) => {
          const generating = current.find((execution) => execution.id === startedTool.id)
          return [
            ...current.filter((execution) => execution.id !== startedTool.id),
            {
              ...startedTool,
              // Argument generation started before the run did, so keep the earlier origin.
              startedAt: generating?.startedAt ?? startedTool.startedAt,
            },
          ]
        })
      }
      if (event.type === 'compaction_end')
        scheduleSnapshot(sessionId, 'snapshot:compaction-end')
      if (
        event.type === 'tool_execution_end' && typeof event.toolCallId === 'string' && typeof event
            .toolName === 'string'
      ) {
        const id = event.toolCallId
        const startedAt = toolStartedAtRef.current.get(id)
        const durationMs = toolExecutionDurationInEvent(event)
          ?? (startedAt === undefined ? undefined : performance.now() - startedAt)
        if (durationMs !== undefined)
          setObservedToolDurations((current) => new Map(current).set(id, durationMs))
        toolStartedAtRef.current.delete(id)
        const details = isObject(event.result) ? event.result.details : undefined
        const result: ToolResult = {
          toolCallId: id,
          toolName: event.toolName,
          content: event.result,
          isError: event.isError === true,
          details,
        }
        queueToolExecutions((current) =>
          current.map((execution) => execution.id === id ? { ...execution, result } : execution)
        )
        scheduleSnapshot(sessionId, 'snapshot:tool-end')
      }
      setActivity((current) => {
        const next = activityForPiEvent(current, event)
        return next?.kind === current?.kind ? current : next
      })
      if (event.type === 'message_start') {
        queueToolExecutions(interruptToolCallGeneration)
        flushLiveUpdates()
        const message = assistantMessageInEvent(event)
        if (message) {
          const next = [...stream.getSnapshot().liveMessages, { id: crypto.randomUUID(), message }]
          liveMessageIndexRef.current = next.length - 1
          stream.publish(next)
        }
      }
      if (event.type === 'message_update' && isObject(event.assistantMessageEvent)) {
        const live = (pendingLiveMessagesRef.current ?? stream.getSnapshot().liveMessages)[
          liveMessageIndexRef.current
        ]
        const message = assistantMessageAfterEvent(live?.message ?? null, event)
        if (message) queueLiveMessage(message)
        if (event.assistantMessageEvent.type === 'error')
          queueToolExecutions(interruptToolCallGeneration)
      }
      if (event.type === 'message_end') {
        const live = (pendingLiveMessagesRef.current ?? stream.getSnapshot().liveMessages)[
          liveMessageIndexRef.current
        ]
        const message = assistantMessageAfterEvent(live?.message ?? null, event)
        if (message) {
          queueLiveMessage(message)
          const usage = messageUsage(message)
          if (usage)
            setSnapshot((current) => ({
              ...current,
              stats: addMessageUsage(current.stats, usage),
            }))
        }
      }
      const settledRequestDuration = event
              .type === 'agent_settled' && requestStartedAtRef.current !== undefined
        ? performance.now() - requestStartedAtRef.current
        : undefined
      if (event.type === 'agent_settled') requestStartedAtRef.current = undefined
      if (event.type === 'message_end' || event.type === 'agent_settled') {
        queueToolExecutions(interruptToolCallGeneration)
        flushLiveUpdates()
        const settledSnapshot = snapshotGateRef.current?.schedule() === 'run'
          ? refreshSnapshot(sessionId, 'snapshot:settled')
          : undefined
        void settledSnapshot?.then((nextSnapshot) => {
          if (!nextSnapshot || settledRequestDuration === undefined) return
          const requestTimestamp = 'messages' in nextSnapshot
            ? lastUserTimestamp(nextSnapshot.messages)
            : lastUserTimestamp(nextSnapshot.appended)
              ?? lastUserTimestamp(stream.getSnapshot().liveMessages.map(({ message }) => message))
          if (requestTimestamp !== undefined)
            setObservedRequestDurations((current) =>
              new Map(current).set(requestTimestamp, settledRequestDuration)
            )
        })
      }
    },
    [
      flushLiveUpdates,
      queueLiveMessage,
      queueToolExecutions,
      refreshSnapshot,
      scheduleSnapshot,
      stream,
    ],
  )

  // A hidden tab skipped the message prefix. Restore it before applying any new deltas.
  // Lifecycle events were never suspended, so do not replay their cross-feature effects.
  const restoreStream = useCallback((sessionId: string, events: JsonObject[], sequence: number) => {
    if (
      sessionId !== selectedIdRef.current || document.hidden
      || sequence < appliedPiEventSequenceRef.current
    ) return
    const optimistic = stream.getSnapshot().liveMessages.filter(({ message }) =>
      message.role === 'user'
    )
    clearLiveUpdates()
    if (optimistic.length) stream.publish(optimistic)
    appliedPiEventSequenceRef.current = sequence
    for (const event of events) handlePiEvent(sessionId, event)
    flushLiveUpdates()
  }, [clearLiveUpdates, flushLiveUpdates, handlePiEvent, stream])

  useEffect(() => {
    snapshotCursorRef.current = ''
    clearLiveUpdates()
    appliedPiEventSequenceRef.current = 0
    lastSelectedPiEventAtRef.current = undefined
    hiddenPiEventsRef.current = 0
    hiddenSettlesRef.current = 0
    snapshotSessionIdRef.current = ''
    setSnapshot(emptySnapshot)
    setSnapshotSessionId('')
    setPendingSteering([])
    queueUpdateVersionRef.current += 1
    setActivity(null)
    setCompaction(null)
    setObservedToolDurations(new Map())
    setObservedRequestDurations(new Map())
    requestStartedAtRef.current = undefined
    void refreshSnapshot(selectedId, 'snapshot:selection')
  }, [clearLiveUpdates, refreshSnapshot, selectedId])

  const addPendingSteering = useCallback((message: string): void => {
    setPendingSteering((current) => [...current, message])
  }, [])

  /** Removes the most recently queued optimistic steering message after a send failure. */
  const removePendingSteering = useCallback((message: string): void => {
    setPendingSteering((current) => {
      const index = current.lastIndexOf(message)
      return index < 0 ? current : current.toSpliced(index, 1)
    })
  }, [])

  /** Adds an optimistic user message and returns its removable identity. */
  const addOptimisticUserMessage = useCallback((message: string): string => {
    flushLiveUpdates()
    const id = crypto.randomUUID()
    const next = [...stream.getSnapshot().liveMessages, {
      id,
      message: { role: 'user', content: message, timestamp: Date.now() },
    }]
    stream.publish(next)
    return id
  }, [flushLiveUpdates, stream])

  const removeLiveMessage = useCallback((id: string): void => {
    flushLiveUpdates()
    stream.publish(stream.getSnapshot().liveMessages.filter((message) => message.id !== id))
  }, [flushLiveUpdates, stream])

  const clearActivity = useCallback((): void => setActivity(null), [])
  const beginManualCompaction = useCallback((customInstructions?: string): void => {
    setCompaction(manualCompactionOperation(customInstructions))
  }, [])
  const completeManualCompaction = useCallback((
    response: JsonObject,
    customInstructions?: string,
  ): void => {
    setCompaction((current) => finishManualCompaction(current, response, customInstructions))
  }, [])
  const failManualCompaction = useCallback((
    cause: unknown,
    customInstructions?: string,
  ): void => {
    setCompaction((current) => failedManualCompaction(current, cause, customInstructions))
  }, [])
  const resetEventSequence = useCallback((): void => {
    appliedPiEventSequenceRef.current = 0
  }, [])

  return {
    activity,
    addOptimisticUserMessage,
    addPendingSteering,
    beginManualCompaction,
    clearActivity,
    compaction,
    completeManualCompaction,
    failManualCompaction,
    flushLiveUpdates,
    handlePiEvent,
    observedRequestDurations,
    observedToolDurations,
    pendingSteering,
    refreshSnapshot,
    reconcileSnapshot,
    removeLiveMessage,
    removePendingSteering,
    resetEventSequence,
    restoreStream,
    snapshot,
    snapshotSessionId,
    stream,
  }
}

/** Returns the timestamp of the most recent user message, if any. */
function lastUserTimestamp(messages: JsonObject[]): number | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role === 'user' && typeof message.timestamp === 'number') return message.timestamp
  }
  return undefined
}
