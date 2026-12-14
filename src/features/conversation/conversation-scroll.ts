const NEAR_BOTTOM_THRESHOLD = 50
const HISTORY_RENDER_BATCH_SIZE = 50
export const READING_WINDOW_LIMIT = 200
const READING_WINDOW_TARGET = 150

/**
 * Finds a bounded recent render boundary, preferring a nearby complete user turn. `batchSize`
 * is how many messages the window may grow by; it defaults to the initial window.
 */
export function conversationHistoryStart(
  messages: readonly { role?: unknown }[],
  beforeIndex: number,
  batchSize: number = HISTORY_RENDER_BATCH_SIZE,
): number {
  const end = Math.min(messages.length, Math.max(0, beforeIndex))
  const tentativeStart = Math.max(0, end - batchSize)
  if (tentativeStart === 0) return 0
  const alignmentStart = Math.max(0, tentativeStart - batchSize)
  for (let index = tentativeStart; index >= alignmentStart; index -= 1) {
    if (messages[index]?.role === 'user') return index
  }
  return tentativeStart
}

/** Following has hysteresis: discard a batch, not one old row per new message.
 * A short viewport fill is retained until the next append, even if many rows are hidden. */
export function followingHistoryStart(
  messages: readonly { role?: unknown }[],
  start: number,
  protectedIndex = messages.length,
): number {
  if (messages.length - start <= 2 * HISTORY_RENDER_BATCH_SIZE) return start
  const recent = conversationHistoryStart(messages, messages.length)
  return protectedIndex < start ? recent : Math.min(recent, protectedIndex)
}

/** Absolute indices into stored messages. The end is exclusive. */
export interface HistoryWindow {
  start: number
  end: number
}

export type HistoryDirection = 'older' | 'newer'

/** Mount context on both sides without ever requesting the intervening history.
 * The exclusive end also accepts messages.length as a target for a live-only tool. */
export function historyAroundTarget(
  messages: readonly { role?: unknown }[],
  index: number,
): HistoryWindow {
  return {
    start: conversationHistoryStart(messages, index),
    end: Math.min(messages.length, index + HISTORY_RENDER_BATCH_SIZE + 1),
  }
}

/** Grow the requested side first. Trimming waits for layout so a scroll during a
 * transition cannot evict the reader's new position. */
export function extendHistoryWindow(
  messages: readonly { role?: unknown }[],
  current: HistoryWindow,
  direction: HistoryDirection,
): HistoryWindow {
  return direction === 'older'
    ? { ...current, start: conversationHistoryStart(messages, current.start) }
    : { ...current, end: Math.min(messages.length, current.end + HISTORY_RENDER_BATCH_SIZE) }
}

/** Keep actual viewport and focused rows, even when a sparse window must exceed the limit. */
export function trimHistoryWindow(
  current: HistoryWindow,
  direction: HistoryDirection,
  keep: HistoryWindow,
): HistoryWindow {
  if (current.end - current.start <= READING_WINDOW_LIMIT) return current
  return direction === 'older'
    ? { start: current.start, end: Math.max(keep.end, current.start + READING_WINDOW_TARGET) }
    : { start: Math.min(keep.start, current.end - READING_WINDOW_TARGET), end: current.end }
}

/** True when the viewport is within one screen of the top of the mounted history. */
export function isNearHistoryTop(scrollTop: number, clientHeight: number): boolean {
  return scrollTop <= clientHeight
}

/** True when the viewport is within the threshold of the conversation bottom. */
export function isNearConversationBottom(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
): boolean {
  return scrollHeight - scrollTop - clientHeight < NEAR_BOTTOM_THRESHOLD
}

/** Identifies any upward movement that should stop following live output. */
export function suspendsAutoScrollAfterUpwardScroll(
  previousScrollTop: number,
  scrollTop: number,
): boolean {
  return scrollTop < previousScrollTop
}

/** Identifies a manual downward scroll that has returned near the conversation end. */
export function resumesAutoScrollAfterDownwardScroll(
  previousScrollTop: number,
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
): boolean {
  return scrollTop > previousScrollTop
    && isNearConversationBottom(scrollTop, scrollHeight, clientHeight)
}
