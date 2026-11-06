import type {
  BrowserInputEvent,
  BrowserSessionStatus,
  BrowserViewport,
  JsonObject,
} from '../../../shared/types.ts'
import { isObject } from '../../../shared/is-object.ts'
import type { PlaywrightCdpSession, PlaywrightPage } from './playwright-browser.ts'

export type BrowserSessionEvent =
  | { type: 'frame'; buffer: Buffer }
  | { type: 'url'; url: string }
  | { type: 'status'; status: BrowserSessionStatus }
  | { type: 'viewport' }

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
  #frame: Buffer | undefined
  #frames = 0
  #bytes = 0
  #ackTimer: ReturnType<typeof setTimeout> | undefined
  readonly #onClose = (): void => this.dispose()
  readonly #onNavigate = (): void => this.#emit({ type: 'url', url: this.#page.url() })

  constructor(page: PlaywrightPage) {
    this.#page = page
    page.on('close', this.#onClose)
    page.on('framenavigated', this.#onNavigate)
  }

  status(): BrowserSessionStatus {
    return {
      state: this.#state,
      url: this.#page.url(),
      error: this.#error,
      viewport: this.#viewport,
    }
  }

  captureCounters(): {
    state: string
    viewerCount: number
    capturedFrames: number
    capturedBytes: number
  } {
    return {
      state: this.#state,
      viewerCount: this.#viewers,
      capturedFrames: this.#frames,
      capturedBytes: this.#bytes,
    }
  }

  currentFrame(): Buffer | undefined {
    return this.#frame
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
            this.#frames++
            this.#bytes += buffer.byteLength
            this.#emit({ type: 'frame', buffer })
          }
          // Bound Chrome encoding to about 12 fps, independently of viewer backpressure.
          const sessionId = params.sessionId
          if (typeof sessionId === 'number' || typeof sessionId === 'string') {
            if (this.#ackTimer) clearTimeout(this.#ackTimer)
            this.#ackTimer = setTimeout(() => {
              this.#ackTimer = undefined
              if (this.#cdp === cdp)
                void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
            }, 85)
            this.#ackTimer.unref?.()
          }
        })
        await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, everyNthFrame: 1 })
        if (!this.#disposed) this.#setState('live')
      })
      .catch(async () => {
        await this.#detach()
        if (!this.#disposed)
          this.#setState('crashed', 'Unable to view this tab. Reconnect or select another tab.')
      })
  }

  async dispatchInput(event: BrowserInputEvent): Promise<void> {
    if (this.#disposed || this.#state !== 'live' || !this.#cdp) return
    const { method, params } = cdpInputCommand(event)
    await this.#cdp.send(method, params)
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
    if (this.#ackTimer) clearTimeout(this.#ackTimer)
    this.#ackTimer = undefined
    const cdp = this.#cdp
    this.#cdp = undefined
    this.#frame = undefined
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
