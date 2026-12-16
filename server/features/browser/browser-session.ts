import type {
  BrowserDialog,
  BrowserDialogAnswer,
  BrowserInputEvent,
  BrowserPageUi,
  BrowserPickerKind,
  BrowserSessionStatus,
  BrowserViewport,
  JsonObject,
} from '../../../shared/types.ts'
import { isObject } from '../../../shared/is-object.ts'
import type { BrowserMetrics } from './metrics.ts'
import type {
  PlaywrightCdpSession,
  PlaywrightDialog,
  PlaywrightPage,
} from './playwright-browser.ts'

export type BrowserSessionEvent =
  | { type: 'frame'; buffer: Buffer }
  | { type: 'url'; url: string }
  | { type: 'status'; status: BrowserSessionStatus }
  | { type: 'viewport' }
  | { type: 'ui'; ui: BrowserPageUi }

// One page shares the same Chrome credits across all viewers. Never restart capture to change pace.
const passiveCreditMs = 85
const interactiveCreditMs = 42
const interactionWindowMs = 300

/** Lets a burst of viewer input produce one picker probe, after the page has handled it. */
export const pickerProbeDelayMs = 150
/** While a picker is open, notices a close not caused by viewer input (agent, script, blur). */
export const pickerRecheckIntervalMs = 1_000
/** A busy page skips a probe instead of queueing evaluations. */
const pickerProbeTimeoutMs = 1_000
const maxDialogMessageLength = 4_000
const maxPromptTextLength = 10_000
const probeWorldName = 'livecraft-observer'

/**
 * Runs in an isolated world: page script can neither see nor alter it, while the DOM is
 * shared. An open native picker keeps focus on its control, so the probe follows focus
 * through open shadow roots and same-origin frames and asks whether that control is
 * `:open`. A customizable select (`appearance: base-select`) paints its picker in the page.
 */
export const pickerProbeExpression = `(() => {
  let element = document.activeElement
  for (let depth = 0; element && depth < 32; depth++) {
    let inner = element.shadowRoot?.activeElement ?? null
    if (!inner && (element.localName === 'iframe' || element.localName === 'frame')) {
      try { inner = element.contentDocument?.activeElement ?? null } catch {}
    }
    if (!inner) break
    element = inner
  }
  try { if (!element?.matches(':open')) return null } catch { return null }
  if (element.localName === 'select') {
    const style = element.ownerDocument.defaultView?.getComputedStyle(element)
    return style?.appearance === 'base-select' ? null : 'select'
  }
  if (element.localName !== 'input') return null
  if (element.type === 'color') return 'color'
  return ['date', 'datetime-local', 'month', 'time', 'week'].includes(element.type) ? 'date' : null
})()`

/** Validated bounds for an emulated viewport. Pure; unit-tested. */
export function parseBrowserViewport(value: unknown): BrowserViewport | null {
  if (!isObject(value)) return null
  const width = value.width
  const height = value.height
  if (
    !isFiniteNumber(width) || !isFiniteNumber(height)
    || !Number.isInteger(width) || !Number.isInteger(height)
    || width < 200 || width > 3840 || height < 320 || height > 4320
  ) return null
  return { width, height, mobile: value.mobile === true }
}

/** CSS cursor keywords the viewer pointer can reproduce. */
const browserCursorKeywords = new Set([
  'default',
  'none',
  'context-menu',
  'help',
  'pointer',
  'progress',
  'wait',
  'cell',
  'crosshair',
  'text',
  'vertical-text',
  'alias',
  'copy',
  'move',
  'no-drop',
  'not-allowed',
  'grab',
  'grabbing',
  'all-scroll',
  'col-resize',
  'row-resize',
  'n-resize',
  'e-resize',
  's-resize',
  'w-resize',
  'ne-resize',
  'nw-resize',
  'se-resize',
  'sw-resize',
  'ew-resize',
  'ns-resize',
  'nesw-resize',
  'nwse-resize',
  'zoom-in',
  'zoom-out',
])

/**
 * Narrows a computed CSS `cursor` value to a keyword the viewer can apply: custom
 * `url(...)` cursors keep only their fallback keyword, and `auto` means `default`.
 * Pure; unit-tested.
 */
export function browserCursorKeyword(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const tail = value.slice(value.lastIndexOf(',') + 1).trim()
  const keyword = tail === 'auto' ? 'default' : tail
  return browserCursorKeywords.has(keyword) ? keyword : undefined
}

/** Maps a validated input event to its CDP command. Pure; unit-tested. */
export function cdpInputCommand(event: BrowserInputEvent): {
  method: string
  params: JsonObject
} {
  switch (event.type) {
    case 'mouseMoved':
    case 'mousePressed':
    case 'mouseReleased':
      return {
        method: 'Input.dispatchMouseEvent',
        params: {
          type: event.type === 'mouseMoved' ? 'mouseMoved' : event.type,
          x: event.x,
          y: event.y,
          button: event.button,
          buttons: event.type === 'mouseMoved' ? (event.button === 'none' ? 0 : 1) : 0,
          clickCount: event.clickCount,
          modifiers: event.modifiers,
        },
      }
    case 'mouseWheel':
      return {
        method: 'Input.dispatchMouseEvent',
        params: {
          type: 'mouseWheel',
          x: event.x,
          y: event.y,
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          modifiers: event.modifiers,
        },
      }
    case 'keyDown':
      return {
        method: 'Input.dispatchKeyEvent',
        params: {
          type: event.text === undefined ? 'rawKeyDown' : 'keyDown',
          key: event.key,
          code: event.code,
          windowsVirtualKeyCode: event.keyCode,
          nativeVirtualKeyCode: event.keyCode,
          modifiers: event.modifiers,
          ...(event.text === undefined ? {} : { text: event.text, unmodifiedText: event.text }),
        },
      }
    case 'keyUp':
      return {
        method: 'Input.dispatchKeyEvent',
        params: {
          type: 'keyUp',
          key: event.key,
          code: event.code,
          windowsVirtualKeyCode: event.keyCode,
          nativeVirtualKeyCode: event.keyCode,
          modifiers: event.modifiers,
        },
      }
    case 'insertText':
      return { method: 'Input.insertText', params: { text: event.text } }
  }
}

const mouseButtons = ['none', 'left', 'middle', 'right', 'back', 'forward'] as const
type MouseButtonType = (typeof mouseButtons)[number]

/** Validates an untrusted input payload into a BrowserInputEvent. */
export function parseBrowserInputEvent(value: unknown): BrowserInputEvent | null {
  if (!isObject(value) || typeof value.type !== 'string') return null
  const { type } = value
  const modifiers = numberOr(value.modifiers, 0)
  if (
    type === 'mouseMoved' || type === 'mousePressed' || type === 'mouseReleased'
  ) {
    if (
      !isFiniteNumber(value.x) || !isFiniteNumber(value.y) || !isFiniteNumber(value.clickCount)
      || typeof value.button !== 'string'
      || !mouseButtons.includes(value.button as MouseButtonType)
    ) return null
    return {
      type,
      x: value.x,
      y: value.y,
      button: value.button as MouseButtonType,
      clickCount: Math.max(0, Math.min(3, Math.round(value.clickCount))),
      modifiers,
    }
  }
  if (type === 'mouseWheel') {
    if (
      !isFiniteNumber(value.x) || !isFiniteNumber(value.y) || !isFiniteNumber(value.deltaX)
      || !isFiniteNumber(value.deltaY)
    ) return null
    return {
      type,
      x: value.x,
      y: value.y,
      deltaX: value.deltaX,
      deltaY: value.deltaY,
      modifiers,
    }
  }
  if (type === 'keyDown' || type === 'keyUp') {
    if (typeof value.key !== 'string' || typeof value.code !== 'string') return null
    const text = typeof value.text === 'string' ? value.text : undefined
    if (text !== undefined && text.length > 1) return null
    return {
      type,
      key: value.key,
      code: value.code,
      keyCode: numberOr(value.keyCode, 0),
      modifiers,
      ...(text === undefined ? {} : { text }),
    }
  }
  if (type === 'insertText') {
    if (typeof value.text !== 'string' || value.text.length === 0 || value.text.length > 10_000) {
      return null
    }
    return { type, text: value.text }
  }
  return null
}

/** Validates an untrusted answer to a page's JavaScript dialog. */
export function parseBrowserDialogAnswer(value: unknown): BrowserDialogAnswer | null {
  if (
    !isObject(value) || typeof value.accept !== 'boolean' || !Number.isSafeInteger(value.dialogId)
  ) return null
  const answer = { dialogId: value.dialogId as number, accept: value.accept }
  if (value.promptText === undefined) return answer
  if (typeof value.promptText !== 'string' || value.promptText.length > maxPromptTextLength) {
    return null
  }
  return { ...answer, promptText: value.promptText }
}

function describeDialog(id: number, dialog: PlaywrightDialog): BrowserDialog {
  const reported = dialog.type()
  const type = reported === 'confirm' || reported === 'prompt' || reported === 'beforeunload'
    ? reported
    : 'alert'
  const message = dialog.message().slice(0, maxDialogMessageLength)
  return type === 'prompt'
    ? { id, type, message, defaultPrompt: dialog.defaultValue().slice(0, maxPromptTextLength) }
    : { id, type, message }
}

function parsePickerKind(value: unknown): BrowserPickerKind | undefined {
  return value === 'select' || value === 'color' || value === 'date' ? value : undefined
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out')), timeoutMs)
    timer.unref?.()
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function numberOr(value: unknown, fallback: number): number {
  return isFiniteNumber(value) ? value : fallback
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** One observed page, shared by viewers. Never launches, navigates on attach, or closes it. */
export class BrowserSession {
  readonly #page: PlaywrightPage
  readonly #listeners = new Set<(event: BrowserSessionEvent) => void>()
  #cdp: PlaywrightCdpSession | undefined
  #captureTask: Promise<void> = Promise.resolve()
  #disposed = false
  #viewers = 0
  #state: BrowserSessionStatus['state'] = 'off'
  #error: string | undefined
  #viewport: BrowserViewport | undefined
  /** Device overrides belong to the page, not the lifetime of a viewer's screencast. */
  #metricsCdp: PlaywrightCdpSession | undefined
  #frame: Buffer | undefined
  readonly metrics?: BrowserMetrics
  #capturing = false
  #everCaptured = false
  #ackTimer: ReturnType<typeof setTimeout> | undefined
  #creditStartedAt = 0
  #interactiveUntil = 0
  #pendingAcks: Array<number | string> = []
  #ui: BrowserPageUi = { loading: false }
  #dialog: PlaywrightDialog | undefined
  #dialogCount = 0
  /** Known after the capture session enables page events; filters subframe loads. */
  #mainFrameId: string | undefined
  /** The probe's isolated world in the current document; a navigation destroys it. */
  #probeContextId: number | undefined
  #probeTimer: ReturnType<typeof setTimeout> | undefined
  #probing = false
  #probeAgain = false
  readonly #onClose = (): void => this.dispose()
  readonly #onNavigate = (): void => this.#emit({ type: 'url', url: this.#page.url() })
  // Dialogs are followed for the observer's lifetime, not only during capture: one
  // blocks capture from starting, and Chrome never reports an already-open dialog.
  readonly #onDialog = (dialog: PlaywrightDialog): void => {
    this.#dialog = dialog
    this.#updateUi({ ...this.#ui, dialog: describeDialog(++this.#dialogCount, dialog) })
  }
  readonly #onDialogClosed = (dialog: PlaywrightDialog): void => {
    if (this.#dialog !== dialog) return
    this.#dialog = undefined
    this.#updateUi({ loading: this.#ui.loading, picker: this.#ui.picker })
  }

  constructor(page: PlaywrightPage, metrics?: BrowserMetrics) {
    this.metrics = metrics
    this.#page = page
    page.on('close', this.#onClose)
    page.on('framenavigated', this.#onNavigate)
    page.on('dialog', this.#onDialog)
    page.on('dialogclosed', this.#onDialogClosed)
  }

  status(): BrowserSessionStatus {
    return {
      state: this.#state,
      url: this.#page.url(),
      error: this.#error,
      viewport: this.#viewport,
    }
  }

  captureCounters(): { state: string; viewerCount: number } {
    return { state: this.#state, viewerCount: this.#viewers }
  }

  currentFrame(): Buffer | undefined {
    return this.#frame
  }

  ui(): BrowserPageUi {
    return this.#ui
  }

  subscribe(listener: (event: BrowserSessionEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  addViewer(): void {
    this.#viewers++
    this.#updateCapture()
  }

  releaseViewer(): void {
    this.#viewers = Math.max(0, this.#viewers - 1)
    this.#updateCapture()
  }

  #updateCapture(): void {
    this.#captureTask = this
      .#captureTask
      .then(async () => {
        if (this.#disposed || this.#viewers === 0) {
          await this.#detach()
          if (this.#disposed) {
            await this.#metricsCdp?.detach().catch(() => {})
            this.#metricsCdp = undefined
          }
          return
        }
        if (this.#cdp) return
        this.#setState('starting')
        const cdp = await this.#page.context().newCDPSession(this.#page)
        this.#cdp = cdp
        if (this.#disposed || this.#viewers === 0) {
          await this.#detach()
          return
        }
        let firstFrameSince: number | undefined
        cdp.on('Page.screencastFrame', (params) => {
          if (this.#cdp !== cdp || this.#disposed) return
          const metadata = isObject(params.metadata) ? params.metadata : {}
          const width = metadata.deviceWidth
          const height = metadata.deviceHeight
          if (
            typeof width === 'number' && typeof height === 'number'
            && (width !== this.#viewport?.width || height !== this.#viewport?.height)
          ) {
            this.#viewport = { width, height, mobile: false }
            this.#emit({ type: 'viewport' })
            this.#emit({ type: 'status', status: this.status() })
          }
          if (typeof params.data === 'string') {
            const buffer = Buffer.from(params.data, 'base64')
            this.#frame = buffer
            if (this.metrics) {
              const activity = this.metrics.window
              activity.frames++
              activity.bytes += buffer.byteLength
              if (firstFrameSince !== undefined) {
                activity.firstFrameMaxMs = Math.max(
                  activity.firstFrameMaxMs,
                  this.metrics.now() - firstFrameSince,
                )
                firstFrameSince = undefined
              }
            }
            this.#emit({ type: 'frame', buffer })
          }
          const sessionId = params.sessionId
          if (typeof sessionId === 'number' || typeof sessionId === 'string') {
            // Each frame consumes a Chrome credit, even when its session id repeats.
            this.#pendingAcks.push(sessionId)
            if (!this.#ackTimer) this.#scheduleCredit(cdp)
          }
        })
        cdp.on('Page.frameStartedLoading', (params) => this.#onFrameLoading(cdp, params, true))
        cdp.on('Page.frameStoppedLoading', (params) => this.#onFrameLoading(cdp, params, false))
        cdp.on('Page.frameNavigated', (params) => {
          if (this.#cdp === cdp && isObject(params.frame) && params.frame.id === this.#mainFrameId)
            this.#probeContextId = undefined
        })
        void this.#observeMainFrame(cdp)
        firstFrameSince = this.metrics?.start(this.#everCaptured)
        this.#everCaptured = this.#capturing = true
        await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, everyNthFrame: 1 })
        if (!this.#disposed) this.#setState('live')
      })
      .catch(async () => {
        if (!this.#disposed && this.metrics) this.metrics.window.captureErrors++
        await this.#detach()
        if (!this.#disposed)
          this.#setState('crashed', 'Unable to view this tab. Reconnect or select another tab.')
      })
  }

  /** One timer, only while Chrome credits are outstanding. A press can shorten the current
   * passive wait, but repeated input cannot postpone a credit or create a catch-up burst. */
  #scheduleCredit(cdp: PlaywrightCdpSession): void {
    const now = performance.now()
    if (this.#ackTimer) clearTimeout(this.#ackTimer)
    else this.#creditStartedAt = now
    const interval = now < this.#interactiveUntil ? interactiveCreditMs : passiveCreditMs
    const remaining = Math.max(1, Math.ceil(this.#creditStartedAt + interval - now))
    this.#ackTimer = setTimeout(() => {
      if (this.#cdp !== cdp) return
      this.#ackTimer = undefined
      const sessionId = this.#pendingAcks.shift()
      if (sessionId !== undefined)
        void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
      if (this.#pendingAcks.length) this.#scheduleCredit(cdp)
    }, remaining)
    this.#ackTimer.unref?.()
  }

  /**
   * Computed CSS cursor at a viewport point, for viewer pointer feedback. Read-only;
   * cross-origin iframes report their element's own cursor, like any out-of-process frame.
   */
  async cursorAt(x: number, y: number): Promise<string | undefined> {
    const cdp = this.#cdp
    if (!cdp || this.#disposed || this.#state !== 'live') return undefined
    try {
      // `auto` is what plain text computes; the I-beam is the browser's used value there,
      // so a caret hit on a text node resolves it the same way a local browser would.
      const evaluated = await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const element = document.elementFromPoint(${x}, ${y}) ?? document.documentElement
          const cursor = getComputedStyle(element).cursor
          if (cursor !== 'auto') return cursor
          if (element.matches('input, textarea')) return 'text'
          const caret = document.caretRangeFromPoint?.(${x}, ${y})
          return caret && caret.startContainer.nodeType === 3 ? 'text' : cursor
        })()`,
        returnByValue: true,
      })
      return browserCursorKeyword(isObject(evaluated.result) ? evaluated.result.value : undefined)
    } catch {
      return undefined
    }
  }

  async dispatchInput(event: BrowserInputEvent, viewerFrameMs?: number): Promise<void> {
    if (this.#disposed || this.#state !== 'live' || !this.#cdp) return
    // Mere hover must not turn a read-only animation into sustained high-rate capture.
    if (
      viewerFrameMs !== undefined && viewerFrameMs <= interactiveCreditMs
      && (event.type !== 'mouseMoved' || event.button !== 'none')
    ) {
      const now = performance.now()
      const passive = now >= this.#interactiveUntil
      this.#interactiveUntil = now + interactionWindowMs
      if (passive && this.#ackTimer) this.#scheduleCredit(this.#cdp)
    }
    const { method, params } = cdpInputCommand(event)
    await this.#cdp.send(method, params)
    // Pointer movement cannot open or close a native picker; any other input may.
    if (event.type !== 'mouseMoved') this.#schedulePickerProbe(pickerProbeDelayMs)
  }

  /**
   * Answers the open dialog only if it is the one the viewer saw, so an answer racing the
   * agent's can never close the page's next dialog. Harmless once it has closed.
   */
  async answerDialog(answer: BrowserDialogAnswer): Promise<void> {
    const dialog = this.#dialog
    if (!dialog || this.#disposed || this.#ui.dialog?.id !== answer.dialogId) return
    try {
      if (answer.accept) await dialog.accept(answer.promptText)
      else await dialog.dismiss()
    } catch {
      // Answered elsewhere first; `dialogclosed` reports the outcome either way.
    }
  }

  /**
   * Enables page events on the capture session only: loading state, main-frame identity,
   * and probe-world invalidation. Never awaited by capture, because a page blocked by a
   * dialog answers only once it closes.
   */
  async #observeMainFrame(cdp: PlaywrightCdpSession): Promise<void> {
    try {
      await cdp.send('Page.enable')
      const tree = await cdp.send('Page.getFrameTree')
      const frame = isObject(tree.frameTree) ? tree.frameTree.frame : undefined
      if (this.#cdp === cdp && isObject(frame) && typeof frame.id === 'string')
        this.#mainFrameId = frame.id
    } catch {
      // Capture still works; loading and picker state stay unknown for this session.
    }
  }

  #onFrameLoading(cdp: PlaywrightCdpSession, params: JsonObject, loading: boolean): void {
    if (this.#cdp !== cdp || params.frameId !== this.#mainFrameId) return
    this.#updateUi({ ...this.#ui, loading })
  }

  #schedulePickerProbe(delayMs: number): void {
    if (this.#probeTimer) clearTimeout(this.#probeTimer)
    this.#probeTimer = setTimeout(() => {
      this.#probeTimer = undefined
      void this.#probePicker()
    }, delayMs)
    this.#probeTimer.unref?.()
  }

  async #probePicker(): Promise<void> {
    const cdp = this.#cdp
    if (!cdp || this.#disposed) return
    if (this.#probing) {
      this.#probeAgain = true
      return
    }
    this.#probing = true
    try {
      // Evaluation waits for an open dialog to close, so never start one meanwhile.
      if (!this.#dialog) {
        const picker = await withTimeout(this.#readPicker(cdp), pickerProbeTimeoutMs)
        if (this.#cdp === cdp) this.#setPicker(picker)
      }
    } catch {
      // Unknown this time; the last state stands until a later probe.
    } finally {
      this.#probing = false
    }
    if (this.#cdp !== cdp) return
    if (this.#probeAgain) {
      this.#probeAgain = false
      this.#schedulePickerProbe(pickerProbeDelayMs)
    } else if (this.#ui.picker && !this.#probeTimer) {
      this.#schedulePickerProbe(pickerRecheckIntervalMs)
    }
  }

  async #readPicker(cdp: PlaywrightCdpSession): Promise<BrowserPickerKind | undefined> {
    let contextId = this.#probeContextId ?? await this.#createProbeWorld(cdp)
    try {
      return await this.#evaluatePicker(cdp, contextId)
    } catch {
      // A navigation destroyed the world: create one in the new document, once.
      if (this.#probeContextId === contextId) this.#probeContextId = undefined
      contextId = await this.#createProbeWorld(cdp)
      return await this.#evaluatePicker(cdp, contextId)
    }
  }

  async #createProbeWorld(cdp: PlaywrightCdpSession): Promise<number> {
    const frameId = this.#mainFrameId
    if (frameId === undefined) throw new Error('The main frame is not known yet')
    const world = await cdp.send('Page.createIsolatedWorld', { frameId, worldName: probeWorldName })
    const contextId = world.executionContextId
    if (typeof contextId !== 'number') throw new Error('No isolated world was created')
    if (this.#cdp === cdp) this.#probeContextId = contextId
    return contextId
  }

  async #evaluatePicker(
    cdp: PlaywrightCdpSession,
    contextId: number,
  ): Promise<BrowserPickerKind | undefined> {
    const response = await cdp.send('Runtime.evaluate', {
      contextId,
      expression: pickerProbeExpression,
      returnByValue: true,
      silent: true,
    })
    return parsePickerKind(isObject(response.result) ? response.result.value : undefined)
  }

  #setPicker(picker: BrowserPickerKind | undefined): void {
    this.#updateUi({ ...this.#ui, picker })
  }

  /** Emits only real changes; absent optional fields are deleted, never sent as undefined. */
  #updateUi(next: BrowserPageUi): void {
    if (next.picker === undefined) delete next.picker
    if (next.dialog === undefined) delete next.dialog
    if (JSON.stringify(next) === JSON.stringify(this.#ui)) return
    this.#ui = next
    this.#emit({ type: 'ui', ui: next })
  }

  async navigate(url: string): Promise<void> {
    if (!/^https?:\/\//i.test(url)) throw new Error('Only HTTP and HTTPS navigation is supported')
    const parsed = new URL(url)
    if (!parsed.hostname) throw new Error('A valid URL is required')
    await this.#withCdp((cdp) => cdp.send('Page.navigate', { url: parsed.href }))
  }

  async reload(): Promise<void> {
    await this.#withCdp((cdp) => cdp.send('Page.reload'))
  }

  /**
   * CDP device-metrics override for an emulated viewport. Mobile presets override at
   * 2× device scale — like the real devices they name — so the capture keeps enough
   * pixels when the frame is upscaled to fit the pane. Screencast metadata reports
   * CSS (DIP) dimensions either way, so viewport matching is unaffected.
   */
  #deviceMetrics(viewport: BrowserViewport): JsonObject {
    return {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: viewport.mobile ? 2 : 1,
      mobile: viewport.mobile,
    }
  }

  /**
   * Emulates a device viewport on the page. An explicit viewer action: the page's real
   * size changes for everyone. Stop the old capture before changing geometry, so no
   * stale pixels can follow the change. Reconnecting never writes device metrics.
   */
  async setViewport(viewport: BrowserViewport): Promise<void> {
    const resize = this.#captureTask.then(async () => {
      if (this.#disposed || this.#page.isClosed()) throw new Error('This tab has closed')
      if (this.#cdp) {
        this.#setState('starting')
        this.#emit({ type: 'viewport' })
        await this.#detach()
      }
      this.#metricsCdp ??= await this.#page.context().newCDPSession(this.#page)
      await this.#metricsCdp.send(
        'Emulation.setDeviceMetricsOverride',
        this.#deviceMetrics(viewport),
      )
      this.#viewport = { ...viewport }
    })
    // Restart even after a rejected override; the previous viewport is still usable.
    this.#captureTask = resize.catch(() => {})
    this.#updateCapture()
    await resize
  }

  async #withCdp(action: (cdp: PlaywrightCdpSession) => Promise<unknown>): Promise<void> {
    if (this.#disposed || this.#page.isClosed()) throw new Error('This tab has closed')
    const cdp = await this.#page.context().newCDPSession(this.#page)
    try {
      await action(cdp)
    } finally {
      await cdp.detach().catch(() => {})
    }
  }

  async #detach(): Promise<void> {
    if (this.#capturing) this.metrics?.stop()
    this.#capturing = false
    if (this.#ackTimer) clearTimeout(this.#ackTimer)
    this.#ackTimer = undefined
    this.#interactiveUntil = 0
    this.#pendingAcks = []
    if (this.#probeTimer) clearTimeout(this.#probeTimer)
    this.#probeTimer = undefined
    const cdp = this.#cdp
    this.#cdp = undefined
    this.#frame = undefined
    this.#mainFrameId = undefined
    this.#probeContextId = undefined
    // Loading and picker state come from the capture session; a dialog outlives it.
    this.#updateUi(
      this.#ui.dialog ? { loading: false, dialog: this.#ui.dialog } : { loading: false },
    )
    if (cdp) {
      await cdp.send('Page.stopScreencast').catch(() => {})
      await cdp.detach().catch(() => {})
    }
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#page.off('close', this.#onClose)
    this.#page.off('framenavigated', this.#onNavigate)
    this.#page.off('dialog', this.#onDialog)
    this.#page.off('dialogclosed', this.#onDialogClosed)
    this.#dialog = undefined
    this.#setState('stopped')
    this.#updateCapture()
  }

  #setState(state: BrowserSessionStatus['state'], error?: string): void {
    this.#state = state
    this.#error = error
    this.#emit({ type: 'status', status: this.status() })
  }

  #emit(event: BrowserSessionEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
}
