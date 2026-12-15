/** Service-wide counters for one stability window. No page, input or frame contents. */
export function emptyBrowserActivity() {
  return {
    live: 0,
    viewers: 0,
    frames: 0,
    bytes: 0,
    captureActiveMs: 0,
    captureStarts: 0,
    captureRestarts: 0,
    captureStops: 0,
    captureErrors: 0,
    firstFrameMaxMs: 0,
    sentFrames: 0,
    sentBytes: 0,
    acknowledgedFrames: 0,
    supersededFrames: 0,
    pendingFramesPeak: 0,
    socketPeakBytes: 0,
    ackMs: 0,
    ackMaxMs: 0,
    ackTimeouts: 0,
    keyInputs: 0,
    pointerInputs: 0,
    wheelInputs: 0,
    discardedInputs: 0,
    inputQueuePeak: 0,
    inputDispatches: 0,
    inputDispatchMs: 0,
    inputDispatchMaxMs: 0,
    hoverQueries: 0,
    hoverMs: 0,
    coalescedHovers: 0,
  }
}

export type BrowserActivity = ReturnType<typeof emptyBrowserActivity>
