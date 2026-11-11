import {
  useEffect,
  useRef,
  useState,
  type CompositionEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  answerBrowserDialog,
  navigateBrowser,
  reloadBrowser,
  sendBrowserHover,
  sendBrowserInput,
  subscribeBrowserEvents,
  type BrowserStreamState,
} from '../../api.ts'
import type {
  BrowserDialogAnswer,
  BrowserInstanceTarget,
  BrowserPageUi,
  BrowserSessionStatus,
} from '../../../shared/types.ts'
import { BrowserPageNotices } from './BrowserPageNotices.tsx'
import { normalizeBrowserUrl } from './browser-url.ts'
import { browserMouseButton, cdpModifiers, mapPointerToPage } from './coordinates.ts'
import { useDocumentVisible } from './use-document-visible.ts'
import type { BrowserSelection } from './BrowserSessions.tsx'
import type { useBrowserLifecycle } from './use-browser-lifecycle.ts'
import { BrowserTabPicker } from './BrowserTabPicker.tsx'

const wheelFlushIntervalMs = 50
/** Pointer feedback rate: the page cursor rarely changes between moves. */
const hoverFlushIntervalMs = 100

/** The selected page only. Attaching never changes the agent's viewport or selected tab. */
export function BrowserPageView(
  {
    target,
    sessionName,
    sessionNames,
    attention,
    lifecycle,
    onChooseTab,
    onSelectBrowser,
    onInteractionChange,
  }: {
    target: BrowserInstanceTarget
    sessionName: string
    sessionNames: ReadonlyMap<string, string>
    /** A page the user opened here: it starts interactive with its address selected. */
    attention?: boolean
    lifecycle: ReturnType<typeof useBrowserLifecycle>
    onChooseTab: () => void
    onSelectBrowser: (selection: BrowserSelection) => void
    onInteractionChange: (selection: BrowserSelection | undefined) => void
  },
) {
  const [address, setAddress] = useState('')
  const [status, setStatus] = useState<BrowserSessionStatus>({ state: 'off' })
  const [streamState, setStreamState] = useState<BrowserStreamState>('connecting')
  const [ui, setUi] = useState<BrowserPageUi>({ loading: false })
  const [hasFrame, setHasFrame] = useState(false)
  const [viewRefreshKey, setViewRefreshKey] = useState(0)
  const [interactive, setInteractive] = useState(attention === true)
  const [actionError, setActionError] = useState('')
  const frameImageRef = useRef<HTMLImageElement>(null)
  const lastFrameRef = useRef<string | null>(null)
  const composeInputRef = useRef<HTMLInputElement>(null)
  const addressInputRef = useRef<HTMLInputElement>(null)
  const addressFocusedRef = useRef(false)
  const liveSurfaceRef = useRef<HTMLDivElement>(null)
  const pageViewRef = useRef<HTMLDivElement>(null)
  const interactiveRef = useRef(false)
  const addressEditingRef = useRef(false)
  const currentUrlRef = useRef('')
  const lastMoveSentRef = useRef(0)
  const lastHoverSentRef = useRef(0)
  const documentVisible = useDocumentVisible()
  const [surfaceVisible, setSurfaceVisible] = useState(false)

  useEffect(() => {
    const element = liveSurfaceRef.current
    if (!element) return
    const observer = new IntersectionObserver(([entry]) => setSurfaceVisible(entry.isIntersecting))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  // The socket can be open before the page is live: a JavaScript dialog holds capture back.
  const streamOpen = documentVisible && surfaceVisible && streamState === 'connected'
  const connected = streamOpen && status.state === 'live'
  const waitingForDialog = streamOpen && !connected && ui.dialog !== undefined
  const browserInteractive = connected && interactive
  interactiveRef.current = browserInteractive
  const newTabPending = lifecycle.action === `tab:${target.browserId}`
  const closeTabPending = lifecycle.action === `close-tab:${target.pageId}`

  useEffect(() => {
    onInteractionChange(
      browserInteractive ? { browserId: target.browserId, pageId: target.pageId } : undefined,
    )
    return () => onInteractionChange(undefined)
  }, [browserInteractive, target.browserId, target.pageId, onInteractionChange])

  useEffect(() => {
    if (frameImageRef.current && lastFrameRef.current)
      frameImageRef.current.src = lastFrameRef.current
  }, [hasFrame])

  // A page the user opened themselves is theirs to drive: focus its address once the
  // stream enables the field, so typing a URL and pressing Enter is all that is needed.
  useEffect(() => {
    if (!attention || addressFocusedRef.current || !browserInteractive) return
    const input = addressInputRef.current
    if (!input) return
    addressFocusedRef.current = true
    input.focus()
    input.select()
  }, [attention, browserInteractive])

  useEffect(() => {
    if (!documentVisible || !surfaceVisible) return
    setStreamState('connecting')
    setActionError('')
    setUi({ loading: false })
    const framedImage = frameImageRef.current
    const unsubscribe = subscribeBrowserEvents(target, {
      onFrame: (src, acknowledge) => {
        lastFrameRef.current = src
        const image = frameImageRef.current
        if (image) {
          image.src = src
          if (acknowledge) void image.decode().then(acknowledge, acknowledge)
        } else {
          setHasFrame(true)
          acknowledge?.()
        }
      },
      onUrl: (url) => {
        currentUrlRef.current = url
        if (!addressEditingRef.current) setAddress(url)
      },
      onStatus: setStatus,
      onUi: setUi,
      onCursor: (cursor) => {
        const image = frameImageRef.current
        if (image) image.style.cursor = cursor
      },
      onStreamState: setStreamState,
    })
    return () => {
      unsubscribe()
      // A stale page cursor must not survive the stream that reported it.
      if (framedImage) framedImage.style.cursor = ''
    }
  }, [documentVisible, surfaceVisible, target, viewRefreshKey])

  useEffect(() => {
    const element = liveSurfaceRef.current
    if (!browserInteractive || !element) return
    const pending = { x: 0, y: 0, deltaX: 0, deltaY: 0 }
    let wheelFlushTimer: number | null = null
    const handleWheel = (nativeEvent: WheelEvent): void => {
      if (!interactiveRef.current) return
      nativeEvent.preventDefault()
      const image = frameImageRef.current
      if (!image) return
      const { x, y } = mapPointerToPage(nativeEvent, {
        rect: image.getBoundingClientRect(),
        naturalWidth: status.viewport?.width ?? image.naturalWidth,
        naturalHeight: status.viewport?.height ?? image.naturalHeight,
      })
      pending.x = x
      pending.y = y
      pending.deltaX += nativeEvent.deltaX
      pending.deltaY += nativeEvent.deltaY
      if (wheelFlushTimer !== null) return
      wheelFlushTimer = window.setTimeout(() => {
        wheelFlushTimer = null
        sendBrowserInput(target, {
          type: 'mouseWheel',
          x: pending.x,
          y: pending.y,
          deltaX: pending.deltaX,
          deltaY: pending.deltaY,
          modifiers: 0,
        })
        pending.deltaX = 0
        pending.deltaY = 0
      }, wheelFlushIntervalMs)
    }
    element.addEventListener('wheel', handleWheel, { passive: false })
    return () => {
      element.removeEventListener('wheel', handleWheel)
      if (wheelFlushTimer !== null) window.clearTimeout(wheelFlushTimer)
      pending.deltaX = 0
      pending.deltaY = 0
    }
  }, [browserInteractive, target, status.viewport])

  function navigateWhenReady(next: string): void {
    if (!browserInteractive) return
    void navigateBrowser(target, next).catch((error: Error) => setActionError(error.message))
  }

  function navigate(event: FormEvent): void {
    event.preventDefault()
    if (!browserInteractive) return
    const next = normalizeBrowserUrl(address)
    if (!next) {
      addressEditingRef.current = false
      setAddress(currentUrlRef.current)
      return
    }
    addressEditingRef.current = false
    currentUrlRef.current = next
    setAddress(next)
    navigateWhenReady(next)
  }

  function reloadPage(): void {
    if (!browserInteractive) return
    void reloadBrowser(target).catch((error: Error) => setActionError(error.message))
  }

  function answerDialog(answer: BrowserDialogAnswer): void {
    answerBrowserDialog(target, answer)
    // Return the keyboard to the page the dialog interrupted.
    if (browserInteractive) composeInputRef.current?.focus()
  }

  function workingInPage(): boolean {
    return pageViewRef.current?.contains(document.activeElement) === true
  }

  function reconnectView(): void {
    setStreamState('connecting')
    setViewRefreshKey((current) => current + 1)
  }

  function pageCoordinates(event: { clientX: number; clientY: number }): { x: number; y: number } {
    const image = frameImageRef.current
    if (!image) return { x: 0, y: 0 }
    return mapPointerToPage(event, {
      rect: image.getBoundingClientRect(),
      naturalWidth: status.viewport?.width ?? image.naturalWidth,
      naturalHeight: status.viewport?.height ?? image.naturalHeight,
    })
  }

  function dispatchMouse(
    event: ReactPointerEvent<HTMLImageElement>,
    type: 'mouseMoved' | 'mousePressed' | 'mouseReleased',
  ): void {
    if (!browserInteractive) return
    const { x, y } = pageCoordinates(event)
    sendBrowserInput(target, {
      type,
      x,
      y,
      button: type === 'mouseMoved' && event.buttons === 0
        ? 'none'
        : browserMouseButton(event.button),
      clickCount: type === 'mouseMoved' ? 0 : event.detail || 1,
      modifiers: cdpModifiers(event),
    })
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLImageElement>): void {
    if (!browserInteractive) return
    // Prevent the browser's default focus shift to the container so the compose
    // input keeps focus and receives typing for IME composition.
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    composeInputRef.current?.focus()
    // Hover before pressing so hover-gated controls (menus, banners) react.
    dispatchMouse(event, 'mouseMoved')
    dispatchMouse(event, 'mousePressed')
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLImageElement>): void {
    if (!connected) return
    const now = performance.now()
    if (browserInteractive) {
      if (now - lastMoveSentRef.current < 32) return
      lastMoveSentRef.current = now
      dispatchMouse(event, 'mouseMoved')
    }
    // Hover feedback also runs read-only: the pointer sits on this page either way.
    if (now - lastHoverSentRef.current < hoverFlushIntervalMs) return
    lastHoverSentRef.current = now
    const { x, y } = pageCoordinates(event)
    sendBrowserHover(target, x, y)
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLImageElement>): void {
    if (!browserInteractive) return
    if (event.button === 3 || event.button === 4) event.preventDefault()
    dispatchMouse(event, 'mouseReleased')
  }

  function handleAuxClick(event: ReactMouseEvent<HTMLImageElement>): void {
    if (event.button === 3 || event.button === 4) event.preventDefault()
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (!browserInteractive || event.nativeEvent.isComposing) return
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') return
    event.preventDefault()
    const common = {
      key: event.key,
      code: event.code,
      keyCode: event.keyCode,
      modifiers: cdpModifiers(event),
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      sendBrowserInput(target, { ...common, type: 'keyDown', text: event.key })
      sendBrowserInput(target, { ...common, type: 'keyUp' })
      return
    }
    sendBrowserInput(target, { ...common, type: 'keyDown' })
    sendBrowserInput(target, { ...common, type: 'keyUp' })
  }

  function handleCompositionEnd(event: CompositionEvent<HTMLDivElement>): void {
    if (!browserInteractive || !event.data) return
    sendBrowserInput(target, { type: 'insertText', text: event.data })
  }

  function handlePaste(event: React.ClipboardEvent<HTMLDivElement>): void {
    if (!browserInteractive) return
    event.preventDefault()
    const text = event.clipboardData.getData('text')
    if (text) sendBrowserInput(target, { type: 'insertText', text: text.slice(0, 10_000) })
  }

  return (
    <div className='browser-page-view' ref={pageViewRef}>
      <form className='browser-bar' onSubmit={navigate}>
        {connected && ui.loading && (
          <span aria-label='Page loading' className='browser-loading' role='progressbar' />
        )}
        <BrowserTabPicker
          target={target}
          sessionName={sessionName}
          sessionNames={sessionNames}
          interactive={browserInteractive}
          lifecycle={lifecycle}
          onSelect={onSelectBrowser}
          onShowSessions={onChooseTab}
        />
        <button
          className='browser-control browser-icon-control'
          disabled={newTabPending}
          onClick={() => void lifecycle.addTab(target.browserId)}
          title='Open a new tab in this browser'
          type='button'
          aria-label='Open a new tab in this browser'
        >
          {newTabPending ? '…' : '+'}
        </button>
        <button
          className='browser-control browser-icon-control'
          disabled={closeTabPending}
          onClick={() => void lifecycle.closeTab(target)}
          title='Close this tab'
          type='button'
          aria-label='Close this tab'
        >
          {closeTabPending ? '…' : '✕'}
        </button>
        <input
          aria-label='Page address'
          disabled={!browserInteractive}
          onBlur={() => {
            addressEditingRef.current = false
          }}
          onChange={(event) => {
            addressEditingRef.current = true
            setAddress(event.target.value)
          }}
          placeholder='Page address'
          ref={addressInputRef}
          spellCheck={false}
          value={address}
        />
        <button
          className='browser-control'
          disabled={!browserInteractive}
          onClick={reloadPage}
          title='Reload page'
          type='button'
          aria-label='Reload page'
        >
          ↻
        </button>
        <button
          className='browser-control'
          disabled={!connected}
          aria-pressed={browserInteractive}
          aria-label={browserInteractive ? 'Stop interacting' : 'Interact'}
          title={browserInteractive
            ? 'Interactive · coordinate with the agent. Click to stop.'
            : 'Read-only · enable interaction'}
          onClick={() => setInteractive((value) => !value)}
          type='button'
        >
          Interact
        </button>
        <button
          className='browser-control'
          onClick={reconnectView}
          title={connected ? 'Live · reconnect view' : 'Disconnected · reconnect view'}
          type='button'
          aria-label='Reconnect view'
        >
          ⟳
        </button>
      </form>
      {(actionError || status.error) && (
        <p className='browser-session-error' role='alert'>{actionError || status.error}</p>
      )}
      <div
        aria-busy={connected && ui.loading}
        aria-label={browserInteractive ? 'Interactive browser page' : 'Read-only browser page'}
        className={`browser-live${connected ? '' : ' unavailable'}`}
        onCompositionEnd={handleCompositionEnd}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onFocus={(event) => {
          if (browserInteractive && event.target === event.currentTarget)
            composeInputRef
              .current
              ?.focus()
        }}
        ref={liveSurfaceRef}
        tabIndex={browserInteractive ? 0 : -1}
      >
        {hasFrame
          ? (
            <img
              alt='Live browser view'
              className='browser-frame'
              decoding='async'
              draggable={false}
              onAuxClick={handleAuxClick}
              onContextMenu={(event) => event.preventDefault()}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerLeave={() => {
                const image = frameImageRef.current
                if (image) image.style.cursor = ''
              }}
              onPointerUp={handlePointerUp}
              ref={frameImageRef}
              src='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
            />
          )
          : (
            <p className='browser-hint' role='status'>
              {status.state === 'stopped'
                ? 'This tab has closed.'
                : waitingForDialog
                ? 'The page is waiting for its dialog. Answer it below to show the page.'
                : 'Connecting to the page…'}
            </p>
          )}
        {hasFrame && !connected && (
          <div className='browser-stream-overlay' role='status'>
            {waitingForDialog
              ? (
                <>
                  <strong>Waiting for the page's dialog</strong>
                  <span>Answer it below to show the page.</span>
                </>
              )
              : (
                <>
                  <strong>View disconnected</strong>
                  <span>Reconnect or select another tab.</span>
                </>
              )}
          </div>
        )}
        <input
          aria-hidden='true'
          className='browser-compose'
          ref={composeInputRef}
          tabIndex={-1}
          type='text'
        />
      </div>
      {streamOpen && (
        <BrowserPageNotices
          interactive={browserInteractive}
          onAnswer={answerDialog}
          ui={ui}
          wantsFocus={workingInPage}
        />
      )}
    </div>
  )
}
