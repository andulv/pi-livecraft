const NEAR_BOTTOM_THRESHOLD = 50
const HISTORY_RENDER_BATCH_SIZE = 50
/** Largest single on-demand mount, so one commit stays small enough to interrupt. */
const MAX_HISTORY_RENDER_BATCH_SIZE = 200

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
  return Math.min(conversationHistoryStart(messages, messages.length), protectedIndex)
}

/**
 * Batch for the next on-demand mount. It starts at the initial window size and doubles with
 * what is already mounted, so reaching the start of a long history takes a handful of loads
 * while no single commit exceeds the cap.
 */
export function nextHistoryBatchSize(mountedMessages: number): number {
  return Math.min(
    MAX_HISTORY_RENDER_BATCH_SIZE,
    Math.max(HISTORY_RENDER_BATCH_SIZE, mountedMessages),
  )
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
