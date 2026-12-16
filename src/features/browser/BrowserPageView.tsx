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
  navigateBrowser,
  reloadBrowser,
  type BrowserViewerConnection,
  setBrowserViewport,
  subscribeBrowserEvents,
  type BrowserStreamState,
} from '../../api.ts'
import type {
  BrowserDialogAnswer,
  BrowserInstanceTarget,
  BrowserPageUi,
  BrowserSessionInfo,
  BrowserSessionStatus,
  BrowserViewport,
} from '../../../shared/types.ts'
import { workload } from '../diagnostics/workload.ts'
import { BrowserPageNotices } from './BrowserPageNotices.tsx'
import { decodeBrowserFrame } from './browser-frame.ts'
import { normalizeBrowserUrl } from './browser-url.ts'
import { browserMouseButton, cdpModifiers, mapPointerToPage } from './coordinates.ts'
import { useDocumentVisible } from './use-document-visible.ts'
import type { BrowserSelection } from './BrowserSessions.tsx'
import type { useBrowserLifecycle } from './use-browser-lifecycle.ts'
import { BrowserTabPicker } from './BrowserTabPicker.tsx'

const wheelFlushIntervalMs = 50
/** Pointer feedback rate: the page cursor rarely changes between moves. */
const hoverFlushIntervalMs = 100

const viewportStorageKey = 'pi-livecraft.browser-viewport'
const defaultViewportChoice = '1280x900'

/** Predefined device viewports; capture and input coordinates follow the choice. */
const viewportPresets: Array<{
  group: string
  entries: Array<{ label: string; viewport: BrowserViewport }>
}> = [
  {
    group: 'Desktop',
    entries: [
      { label: '1920 × 1080', viewport: { width: 1920, height: 1080, mobile: false } },
      { label: '1440 × 900', viewport: { width: 1440, height: 900, mobile: false } },
      { label: '1280 × 900', viewport: { width: 1280, height: 900, mobile: false } },
      { label: '1024 × 768', viewport: { width: 1024, height: 768, mobile: false } },
    ],
  },
  {
    group: 'Tablet',
    entries: [
      {
        label: '1024 × 1366 · iPad Pro 12.9″',
        viewport: { width: 1024, height: 1366, mobile: true },
      },
      { label: '834 × 1194 · iPad Pro 11″', viewport: { width: 834, height: 1194, mobile: true } },
      { label: '820 × 1180 · iPad Air', viewport: { width: 820, height: 1180, mobile: true } },
      { label: '768 × 1024 · iPad Mini', viewport: { width: 768, height: 1024, mobile: true } },
    ],
  },
  {
    group: 'Mobile',
    entries: [
      {
        label: '440 × 956 · iPhone 16 Pro Max',
        viewport: { width: 440, height: 956, mobile: true },
      },
      {
        label: '430 × 932 · iPhone 15/16 Plus',
        viewport: { width: 430, height: 932, mobile: true },
      },
      { label: '412 × 915 · Pixel 8', viewport: { width: 412, height: 915, mobile: true } },
      {
        label: '393 × 852 · iPhone 14/15/16 Pro',
        viewport: { width: 393, height: 852, mobile: true },
      },
      { label: '390 × 844 · iPhone 14/15/16', viewport: { width: 390, height: 844, mobile: true } },
      { label: '375 × 667 · iPhone SE', viewport: { width: 375, height: 667, mobile: true } },
      { label: '360 × 740 · Galaxy S9+', viewport: { width: 360, height: 740, mobile: true } },
    ],
  },
]

const viewportChoiceEntries = viewportPresets.flatMap(({ entries }) => entries)

function viewportKey(viewport: BrowserViewport): string {
  return `${viewport.width}x${viewport.height}`
}

function readStoredViewportChoice(): string {
  try {
    const stored = window.localStorage.getItem(viewportStorageKey)
    if (stored && viewportChoiceEntries.some(({ viewport }) => viewportKey(viewport) === stored))
      return stored
  } catch { /* Storage is optional in private or restricted contexts. */ }
  return defaultViewportChoice
}

/** Compact viewport control: a narrow two-line trigger (kind above the resolution) over a
 *  dropdown that keeps the full device names. The trigger updates optimistically on pick so
 *  it never snaps back to the old size while the resize round-trips. */
function BrowserViewportPicker(
  {
    displayedViewport,
    actualViewport,
    disabled,
    onPick,
  }: {
    displayedViewport: string
    actualViewport?: BrowserViewport
    disabled: boolean
    onPick: (choice: string) => void
  },
) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  const shown = pending ?? displayedViewport

  // Once the page reports the chosen size, drop the optimistic override.
  useEffect(() => {
    if (pending !== null && displayedViewport === pending) setPending(null)
  }, [pending, displayedViewport])

  useEffect(() => {
    if (!open) return
    const outside = (event: Event): void => {
      if (event.target instanceof Node && !wrapperRef.current?.contains(event.target))
        setOpen(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      buttonRef.current?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  const isCustom = shown === 'custom'
  let resolution = ''
  if (isCustom) {
    if (actualViewport) resolution = `${actualViewport.width} × ${actualViewport.height}`
  } else {
    for (const { entries } of viewportPresets) {
      const entry = entries.find(({ viewport }) => viewportKey(viewport) === shown)
      if (entry) {
        resolution = `${entry.viewport.width} × ${entry.viewport.height}`
        break
      }
    }
  }

  return (
    <div className='browser-viewport' ref={wrapperRef}>
      <button
        type='button'
        ref={buttonRef}
        className='browser-viewport-trigger'
        disabled={disabled}
        aria-haspopup='true'
        aria-expanded={open}
        aria-label='Browser viewport size'
        data-current-viewport={shown}
        title='Viewport size · shows the page’s current size; picking a preset resizes it for everyone'
        onClick={() => setOpen((value) => !value)}
      >
        <span className='browser-viewport-value'>
          {resolution}
          <span aria-hidden='true'>▾</span>
        </span>
      </button>
      {open && (
        <div className='browser-viewport-menu'>
          {isCustom && actualViewport && (
            <div className='browser-viewport-current'>
              Custom {actualViewport.width} × {actualViewport.height}
            </div>
          )}
          {viewportPresets.map(({ group, entries }) => (
            <div className='browser-viewport-group' key={group}>
              <div className='browser-viewport-group-label'>{group}</div>
              {entries
                .map(({ label, viewport }) => {
                  const key = viewportKey(viewport)
                  return (
                    <button
                      type='button'
                      key={key}
                      className='browser-viewport-option'
                      aria-pressed={key === shown}
                      data-viewport-key={key}
                      onClick={() => {
                        setOpen(false)
                        setPending(key)
                        onPick(key)
                      }}
                    >
                      {label}
                    </button>
                  )
                })}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** The selected page only. Attaching never changes the agent's viewport or selected tab. */
export function BrowserPageView(
  {
    target,
    session,
    sessionNames,
    attention,
    lifecycle,
    onChooseTab,
    onSelectBrowser,
    onUnavailableChange,
    onInteractionChange,
  }: {
    target: BrowserInstanceTarget
    session?: BrowserSessionInfo
    sessionNames: ReadonlyMap<string, string>
    /** A page the user opened here: it starts interactive with its address selected. */
    attention?: boolean
    lifecycle: ReturnType<typeof useBrowserLifecycle>
    onChooseTab: () => void
    onUnavailableChange: (target: BrowserInstanceTarget | undefined) => void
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
  const [zoom, setZoom] = useState<'auto' | number>('auto')
  const [zoomPercent, setZoomPercent] = useState(100)
  const [viewportChoice, setViewportChoice] = useState(readStoredViewportChoice)
  const viewerRef = useRef<BrowserViewerConnection | null>(null)
  const frameImageRef = useRef<HTMLImageElement>(null)
  const viewportRef = useRef<BrowserViewport | undefined>(undefined)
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
  const pointerPressedRef = useRef(false)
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
  // Restarting capture for a resize or returning to a visible pane is not a drop.
  // Keep the last image undimmed, but don't forward input until capture is live.
  const showOverlay = hasFrame && (waitingForDialog || streamState === 'stale'
    || status.state === 'stopped' || status.state === 'crashed')
  const browserInteractive = connected && interactive
  interactiveRef.current = browserInteractive

  useEffect(() => {
    onInteractionChange(
      browserInteractive ? { browserId: target.browserId, pageId: target.pageId } : undefined,
    )
    return () => onInteractionChange(undefined)
  }, [browserInteractive, target.browserId, target.pageId, onInteractionChange])

  // A pending attach, intentionally hidden surface or resizing capture does not
  // need an inventory. Keep recovery active even if the last tab disappears.
  useEffect(() => {
    if (streamState === 'stale' || status.state === 'stopped' || status.state === 'crashed') {
      onUnavailableChange(target)
    } else if (streamOpen && (status.state === 'starting' || status.state === 'live')) {
      onUnavailableChange(undefined)
    }
  }, [streamState, status.state, streamOpen, target, onUnavailableChange])

  // Report the effective zoom whenever the rendered frame size changes.
  useEffect(() => {
    const image = frameImageRef.current
    if (!hasFrame || !image || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (image.naturalWidth > 0)
        setZoomPercent(Math.round((image.clientWidth / image.naturalWidth) * 100))
    })
    observer.observe(image)
    return () => observer.disconnect()
  }, [hasFrame, zoom])

  function selectViewport(choice: string): void {
    // Only a real preset resizes the page; the synthetic "custom" value is display-only.
    const preset = viewportChoiceEntries.find(({ viewport }) => viewportKey(viewport) === choice)
    if (!connected || !preset) return
    setViewportChoice(choice)
    try {
      window.localStorage.setItem(viewportStorageKey, choice)
    } catch { /* Preference only. */ }
    // Surface a failed resize; the selector mirrors status.viewport, so it falls back
    // to the page's actual size on its own when the emulation does not take.
    void setBrowserViewport(target, preset.viewport)
      .catch((error: Error) => setActionError(error.message))
  }

  // The selector reflects the page's actual viewport, so an agent's resize is visible.
  // A size that matches no preset shows as a read-only "custom" entry; before the first
  // frame the stored choice stands in as a placeholder.
  const actualViewport = status.viewport
  const actualKey = actualViewport ? viewportKey(actualViewport) : null
  const matchesPreset = actualKey !== null
    && viewportChoiceEntries.some(({ viewport }) => viewportKey(viewport) === actualKey)
  const displayedViewport = actualKey === null
    ? viewportChoice
    : matchesPreset
    ? actualKey
    : 'custom'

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
    // Mount the image with the surface. The first frame can start decoding immediately,
    // without parking a URL and its credit until a second React effect.
    const image = frameImageRef.current
    if (!image) return
    let firstFrame = true
    const viewer = subscribeBrowserEvents(target, {
      onFrame: (src, acknowledge) => {
        void decodeBrowserFrame(image, src).then(() => {
          if (acknowledge() && firstFrame) {
            firstFrame = false
            setHasFrame(true)
          }
        }, () => acknowledge(false))
      },
      onUrl: (url) => {
        currentUrlRef.current = url
        if (!addressEditingRef.current) setAddress(url)
      },
      onStatus: (next) => {
        // Input follows socket order, not the timing of the toolbar's React render.
        viewportRef.current = next.viewport
        setStatus(next)
      },
      onUi: setUi,
      onCursor: (cursor) => {
        image.style.cursor = cursor
      },
      onStreamState: setStreamState,
    })
    viewerRef.current = viewer
    return () => {
      viewerRef.current = null
      viewer.dispose()
      // A stale page cursor must not survive the stream that reported it.
      image.style.cursor = ''
    }
  }, [documentVisible, surfaceVisible, target, viewRefreshKey])

  useEffect(() => {
    const element = liveSurfaceRef.current
    const viewer = viewerRef.current
    if (!browserInteractive || !element || !viewer) return
    const pending = { x: 0, y: 0, deltaX: 0, deltaY: 0 }
    let wheelFlushTimer: number | null = null
    const handleWheel = (nativeEvent: WheelEvent): void => {
      if (!interactiveRef.current) return
      nativeEvent.preventDefault()
      const image = frameImageRef.current
      if (!image) return
      const { x, y } = mapPointerToPage(nativeEvent, {
        rect: image.getBoundingClientRect(),
        naturalWidth: viewportRef.current?.width ?? image.naturalWidth,
        naturalHeight: viewportRef.current?.height ?? image.naturalHeight,
      })
      pending.x = x
      pending.y = y
      pending.deltaX += nativeEvent.deltaX
      pending.deltaY += nativeEvent.deltaY
      if (wheelFlushTimer !== null) {
        workload.browserCoalescedWheels++
        return
      }
      wheelFlushTimer = window.setTimeout(() => {
        wheelFlushTimer = null
        viewer.sendInput({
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
      // Send any coalesced delta the timer had not flushed yet, so a teardown right
      // after scrolling does not drop the user's last input.
      if (pending.deltaX !== 0 || pending.deltaY !== 0) {
        viewer.sendInput({
          type: 'mouseWheel',
          x: pending.x,
          y: pending.y,
          deltaX: pending.deltaX,
          deltaY: pending.deltaY,
          modifiers: 0,
        })
      }
      pending.deltaX = 0
      pending.deltaY = 0
    }
  }, [browserInteractive, target, status.viewport, viewRefreshKey])

  function navigateWhenReady(next: string): void {
    if (!browserInteractive) return
    void navigateBrowser(target, next).catch((error: Error) => setActionError(error.message))
  }

  function navigate(event: FormEvent): void {
    event.preventDefault()
    if (!browserInteractive) return
    // A fresh attempt clears any stale error from the previous one.
    setActionError('')
    const next = normalizeBrowserUrl(address)
    if (!next) {
      addressEditingRef.current = false
      // Explain the reset instead of silently discarding the input. An empty field
      // is not an error, just nothing to navigate to.
      if (address.trim() !== '') setActionError('Only http(s) addresses can be opened here')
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
    viewerRef.current?.answerDialog(answer)
    // Return the keyboard to the page the dialog interrupted.
    if (browserInteractive) composeInputRef.current?.focus({ preventScroll: true })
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
      naturalWidth: viewportRef.current?.width ?? image.naturalWidth,
      naturalHeight: viewportRef.current?.height ?? image.naturalHeight,
    })
  }

  function dispatchMouse(
    event: ReactPointerEvent<HTMLImageElement>,
    type: 'mouseMoved' | 'mousePressed' | 'mouseReleased',
  ): void {
    if (!browserInteractive) return
    const { x, y } = pageCoordinates(event)
    viewerRef.current?.sendInput({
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
    // Focusing the hidden input must not scroll a tall frame before we map the press.
    composeInputRef.current?.focus({ preventScroll: true })
    // Hover before pressing so hover-gated controls (menus, banners) react.
    dispatchMouse(event, 'mouseMoved')
    dispatchMouse(event, 'mousePressed')
    pointerPressedRef.current = true
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLImageElement>): void {
    if (!connected) return
    const now = performance.now()
    if (browserInteractive) {
      if (now - lastMoveSentRef.current < 32) {
        workload.browserThrottledMoves++
        return
      }
      lastMoveSentRef.current = now
      dispatchMouse(event, 'mouseMoved')
    }
    // Hover feedback also runs read-only: the pointer sits on this page either way.
    if (now - lastHoverSentRef.current < hoverFlushIntervalMs) return
    lastHoverSentRef.current = now
    const { x, y } = pageCoordinates(event)
    viewerRef.current?.hover(x, y)
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLImageElement>): void {
    if (!browserInteractive) return
    if (event.button === 3 || event.button === 4) event.preventDefault()
    releasePointer(event)
  }

  // A cancelled or lost pointer must still release the page, or it would believe the
  // button is still held. The press-state guard keeps the lostpointercapture that
  // follows a normal pointerup from sending a second release.
  function releasePointer(event: ReactPointerEvent<HTMLImageElement>): void {
    if (!pointerPressedRef.current) return
    pointerPressedRef.current = false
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
      viewerRef.current?.sendInput({ ...common, type: 'keyDown', text: event.key })
      viewerRef.current?.sendInput({ ...common, type: 'keyUp' })
      return
    }
    viewerRef.current?.sendInput({ ...common, type: 'keyDown' })
    viewerRef.current?.sendInput({ ...common, type: 'keyUp' })
  }

  function handleCompositionEnd(event: CompositionEvent<HTMLDivElement>): void {
    if (!browserInteractive || !event.data) return
    viewerRef.current?.sendInput({ type: 'insertText', text: event.data })
  }

  function handlePaste(event: React.ClipboardEvent<HTMLDivElement>): void {
    if (!browserInteractive) return
    event.preventDefault()
    const text = event.clipboardData.getData('text')
    if (text) viewerRef.current?.sendInput({ type: 'insertText', text: text.slice(0, 10_000) })
  }

  return (
    <div className='browser-page-view' ref={pageViewRef}>
      <form className='browser-bar' onSubmit={navigate}>
        {connected && ui.loading && (
          <span aria-label='Page loading' className='browser-loading' role='progressbar' />
        )}
        <BrowserTabPicker
          target={target}
          session={session}
          sessionNames={sessionNames}
          interactive={browserInteractive}
          lifecycle={lifecycle}
          onSelect={onSelectBrowser}
          onShowSessions={onChooseTab}
        />
        <BrowserViewportPicker
          displayedViewport={displayedViewport}
          actualViewport={actualViewport}
          disabled={!connected}
          onPick={selectViewport}
        />
        <select
          aria-label='Frame zoom mode'
          className='browser-bar-select'
          onChange={(event) =>
            setZoom(event.target.value === 'auto' ? 'auto' : Number(event.target.value))}
          title='Frame zoom · display only'
          value={String(zoom)}
        >
          <option value='auto'>Auto</option>
          <option value='50'>50%</option>
          <option value='75'>75%</option>
          <option value='100'>100%</option>
          <option value='150'>150%</option>
          <option value='200'>200%</option>
        </select>
        {zoom === 'auto' && <span className='browser-zoom-value'>{zoomPercent}%</span>}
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
        className={`browser-live${showOverlay ? ' unavailable' : ''}`}
        onCompositionEnd={handleCompositionEnd}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onFocus={(event) => {
          if (browserInteractive && event.target === event.currentTarget)
            composeInputRef
              .current
              ?.focus({ preventScroll: true })
        }}
        ref={liveSurfaceRef}
        tabIndex={browserInteractive ? 0 : -1}
      >
        <img
          alt='Live browser view'
          className='browser-frame'
          style={!hasFrame ? { display: 'none' } : zoom === 'auto'
            ? undefined
            : { zoom: zoom / 100, width: 'auto', maxWidth: 'none' }}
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
          onPointerCancel={releasePointer}
          onLostPointerCapture={releasePointer}
          ref={frameImageRef}
        />
        {!hasFrame && (
          <p className='browser-hint' role='status'>
            {status.state === 'stopped'
              ? 'This tab has closed.'
              : waitingForDialog
              ? 'The page is waiting for its dialog. Answer it below to show the page.'
              : 'Connecting to the page…'}
          </p>
        )}
        {showOverlay && (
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
