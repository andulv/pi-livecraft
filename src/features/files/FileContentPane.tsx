import {
  useEffect,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { Markdown } from '../conversation/Markdown.tsx'
import type { BrowserSelection } from '../browser/BrowserSessions.tsx'
import type { BrowserSessionInfo } from '../../../shared/types.ts'
import { BrowserView } from '../browser/BrowserView.tsx'
import { TerminalView } from '../terminal/TerminalView.tsx'
import { getWorkspaceDiagram, getWorkspaceFile, getWorkspaceFileRaw } from '../../api.ts'
import {
  classifyWorkspaceFilePreview,
  codeLanguageFor,
  hasRenderedPreview,
  isRawMediaPreviewKind,
} from '../../../shared/file-preview.ts'
import { canHighlightFile } from '../conversation/code-highlight-budget.ts'
import {
  CodeFilePreview,
  CsvFilePreview,
  FilePreviewError,
  LocalSitePreview,
  MediaFilePreview,
  SandboxedMarkupPreview,
} from './FilePreview.tsx'
import { maxFilePaneShare, minFilePaneShare } from './file-pane-width.ts'
import { parseGitDiff } from '../git/git-diff.ts'
import type { GitDiffTab } from '../workspace/workspace-viewer-state.ts'

interface FileState {
  path: string | null
  content: string | null
  /** Server-rendered SVG for `.reladraw` files; null for every other kind. */
  rendered: string | null
  url: string | null
  error: string | null
  loading: boolean
  /** The displayed content predates the latest failed read of this file. */
  stale: boolean
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** Preview-zoom bounds and step, in percent of natural size. */
const minPreviewZoomPercent = 25
const maxPreviewZoomPercent = 400
const previewZoomStepPercent = 10
/** Datalist choices for the percent field: 10% steps through the common
 *  range, coarser above 200%; any value in bounds can be typed directly. */
const previewZoomChoices: readonly number[] = [
  ...Array.from({ length: 16 }, (_, index) => 50 + index * 10),
  250,
  300,
  350,
  400,
]

/**
 * A singleton tab another feature contributes to the viewer pane. `App` decides whether it exists, so this pane
 * never imports that feature. Its content stays mounted while the tab is open and is only hidden behind other
 * tabs, so a document inside it keeps its state when the reader switches away and back.
 */
export interface PaneTabSlot {
  label: string
  icon: ReactNode
  open: boolean
  active: boolean
  onOpen: () => void
  onActivate: () => void
  onClose: () => void
  content: ReactNode
}

export function FileContentPane({
  activeGitDiffId,
  atlasTab,
  activePath,
  browserActive,
  browserOpen,
  browserSelection,
  browserSessionNames,
  browserSessionId,
  browserProvisional,
  browserPageAttention,
  onSelectBrowser,
  onBrowserInteractionChange,
  onBrowserPageCreated,
  gitDiffTabs,
  onActivate,
  onActivateGitDiff,
  onActivateBrowser,
  onActivateTerminal,
  onClose,
  onCloseGitDiff,
  onCloseBrowser,
  onCloseTerminal,
  onOpenBrowser,
  onOpenTerminal,
  onPinTab,
  onResize,
  openPaths,
  previewTabId,
  share,
  terminalActive,
  terminalId,
  terminalOpen,
  workspacePath,
}: {
  activeGitDiffId: string | null
  /** The workspace's Atlas map; absent when Atlas is not part of this build. */
  atlasTab?: PaneTabSlot
  activePath: string | null
  browserActive: boolean
  gitDiffTabs: readonly GitDiffTab[]
  browserOpen: boolean
  browserSelection?: BrowserSelection
  browserSessionNames: ReadonlyMap<string, string>
  /** The Pi session a new browser is named after; absent when none is selected. */
  browserSessionId?: string
  /** A browser this UI started, listed until discovery reports it. */
  browserProvisional?: BrowserSessionInfo
  /** A page the user opened: it starts interactive with its address selected. */
  browserPageAttention?: BrowserSelection
  onSelectBrowser: (selection: BrowserSelection | undefined) => void
  onBrowserInteractionChange: (selection: BrowserSelection | undefined) => void
  onBrowserPageCreated: (selection: BrowserSelection) => void
  onActivate: (path: string) => void
  onActivateGitDiff: (id: string) => void
  onActivateBrowser: () => void
  onActivateTerminal: () => void
  onClose: (path: string) => void
  onCloseGitDiff: (id: string) => void
  onCloseBrowser: () => void
  onCloseTerminal: () => void
  onOpenBrowser: () => void
  onOpenTerminal: () => void
  onPinTab: (id: string) => void
  onResize: (share: number) => void
  openPaths: readonly string[]
  previewTabId: string | null
  share: number
  terminalActive: boolean
  terminalId: string
  terminalOpen: boolean
  workspacePath: string
}) {
  const [file, setFile] = useState<FileState>({
    path: null,
    content: null,
    rendered: null,
    url: null,
    error: null,
    loading: false,
    stale: false,
  })
  const [reload, setReload] = useState(0)
  const [rawByPath, setRawByPath] = useState<Record<string, boolean>>({})
  const [zoomByPath, setZoomByPath] = useState<Record<string, number>>({})
  const previewKind = activePath ? classifyWorkspaceFilePreview(activePath) : 'text'
  // Source text highlights with the shared language table, including the raw
  // mode of markup kinds, whose rendered view is something else entirely.
  const sourceLanguage = activePath ? codeLanguageFor(activePath) : null
  // Renderable formats default to Preview.
  const viewRaw = activePath ? (rawByPath[activePath] ?? false) : false
  // The HTML preview is served straight into the iframe; its source text is
  // only fetched when the Source view is actually shown, so a large document
  // never hits the text endpoint's size budget just to be previewed.
  const htmlPreviewOnly = previewKind === 'html' && !viewRaw

  useEffect(() => {
    setRawByPath({})
    setZoomByPath({})
  }, [workspacePath])

  useEffect(() => {
    const controller = new AbortController()
    // Only retain content during refresh of this same active file, never across tabs.
    setFile((current) => ({
      path: activePath,
      content: current.path === activePath && !htmlPreviewOnly ? current.content : null,
      rendered: current.path === activePath ? current.rendered : null,
      url: current.path === activePath ? current.url : null,
      error: null,
      loading: activePath !== null && !htmlPreviewOnly,
      stale: false,
    }))
    if (!activePath || htmlPreviewOnly) return
    const path = activePath
    void (async () => {
      try {
        if (previewKind === 'diagram') {
          // A diagram needs both its source text and the rendered SVG, and either
          // read can fail alone, so keep whichever succeeded; the render error is
          // preferred because it names the statement that is wrong.
          const [text, diagram] = await Promise.allSettled([
            getWorkspaceFile(workspacePath, path, controller.signal),
            getWorkspaceDiagram(workspacePath, path, controller.signal),
          ])
          if (controller.signal.aborted) return
          // Either read can fail alone: keep whichever succeeded, and keep the
          // previous render across a failed refresh like every other kind does.
          // The render error is preferred because it names the statement that
          // is wrong.
          setFile((current) => ({
            path,
            content: text.status === 'fulfilled' ? text.value.content : current.content,
            rendered: diagram.status === 'fulfilled' ? diagram.value.svg : current.rendered,
            url: null,
            error: diagram.status === 'rejected'
              ? messageOf(diagram.reason)
              : text.status === 'rejected'
              ? messageOf(text.reason)
              : null,
            loading: false,
            stale: (text.status === 'rejected' && current.content !== null)
              || (diagram.status === 'rejected' && current.rendered !== null),
          }))
          return
        }
        const media = isRawMediaPreviewKind(previewKind)
        const result = media
          ? await getWorkspaceFileRaw(workspacePath, path, controller.signal)
          : await getWorkspaceFile(workspacePath, path, controller.signal)
        if (controller.signal.aborted) return
        setFile({
          path,
          content: result instanceof Blob ? null : result.content,
          rendered: null,
          url: result instanceof Blob ? URL.createObjectURL(result) : null,
          error: null,
          loading: false,
          stale: false,
        })
      } catch (cause) {
        if (!controller.signal.aborted)
          setFile((current) => ({
            ...current,
            error: cause instanceof Error ? cause.message : String(cause),
            loading: false,
            stale: current.content !== null || current.url !== null,
          }))
      }
    })()
    return () => controller.abort()
  }, [activePath, workspacePath, previewKind, reload, htmlPreviewOnly])

  // Revoke only after replacement, so a media refresh keeps the old preview visible.
  useEffect(() => () => {
    if (file.url) URL.revokeObjectURL(file.url)
  }, [file.url])

  const activeFile = activePath && file.path === activePath ? file : undefined
  const activeGitDiff = gitDiffTabs.find((tab) => tab.id === activeGitDiffId)
  // Kinds with a header toggle between a rendered view and the source text,
  // and srcDoc markup kinds whose rendered view the zoom controls scale.
  const togglesRenderedView = hasRenderedPreview(previewKind)
  const zoomsRenderedView = previewKind === 'svg' || previewKind === 'diagram'
  const zoomPercent = activePath ? (zoomByPath[activePath] ?? 100) : 100
  // While the percent field is focused it holds the text being typed; on commit
  // it clears and the field falls back to the effective level.
  const [zoomDraft, setZoomDraft] = useState<string | null>(null)

  function setViewRaw(raw: boolean): void {
    if (activePath) setRawByPath((current) => ({ ...current, [activePath]: raw }))
  }

  /** Clamps to the supported range; out-of-range typed values land on a bound. */
  function setZoom(percent: number): void {
    const clamped = Math.min(
      maxPreviewZoomPercent,
      Math.max(minPreviewZoomPercent, Math.round(percent)),
    )
    if (activePath) setZoomByPath((current) => ({ ...current, [activePath]: clamped }))
  }

  function commitZoomDraft(): void {
    if (zoomDraft === null) return
    const digits = zoomDraft.replace(/[^0-9]/g, '')
    setZoomDraft(null)
    if (digits !== '') setZoom(Number.parseInt(digits, 10))
  }

  /** Installs temporary listeners needed for pane pointer resizing. */
  function startResize(event: ReactPointerEvent<HTMLDivElement>): void {
    const handle = event.currentTarget
    const workspace = handle.closest<HTMLElement>('.workspace')
    const pane = handle.parentElement
    if (!workspace || !pane) return

    const workspaceWidth = workspace.getBoundingClientRect().width
    const initialPaneWidth = pane.getBoundingClientRect().width
    const initialX = event.clientX
    if (workspaceWidth <= 0) return

    handle.setPointerCapture(event.pointerId)

    const resize = (moveEvent: PointerEvent): void =>
      onResize((initialPaneWidth + initialX - moveEvent.clientX) / workspaceWidth)
    const stop = (): void => {
      handle.removeEventListener('pointermove', resize)
      handle.removeEventListener('pointerup', stop)
      handle.removeEventListener('pointercancel', stop)
      handle.removeEventListener('lostpointercapture', stop)
    }

    handle.addEventListener('pointermove', resize)
    handle.addEventListener('pointerup', stop)
    handle.addEventListener('pointercancel', stop)
    handle.addEventListener('lostpointercapture', stop)
  }

  function resizeWithKeyboard(event: ReactKeyboardEvent<HTMLDivElement>): void {
    const adjustment = event.key === 'ArrowLeft' ? 0.02 : event.key === 'ArrowRight' ? -0.02 : 0
    if (adjustment) {
      event.preventDefault()
      onResize(share + adjustment)
    }
    if (event.key === 'Home') {
      event.preventDefault()
      onResize(minFilePaneShare)
    }
    if (event.key === 'End') {
      event.preventDefault()
      onResize(maxFilePaneShare)
    }
  }
  return (
    <aside aria-label='File contents' className='file-content-pane'>
      <div
        aria-label='Resize file preview pane'
        aria-orientation='vertical'
        aria-valuemax={maxFilePaneShare * 100}
        aria-valuemin={minFilePaneShare * 100}
        aria-valuenow={Math.round(share * 100)}
        aria-valuetext={`${Math.round(share * 100)}% of workspace`}
        className='file-pane-resize-handle'
        onKeyDown={resizeWithKeyboard}
        onPointerDown={startResize}
        role='separator'
        tabIndex={0}
      />
      <div className='file-tabs' role='tablist' aria-label='Open files'>
        {openPaths.map((path) => (
          <div
            className={`file-tab${path === activePath ? ' active' : ''}${
              previewTabId === `file:${path}` ? ' preview' : ''
            }`}
            key={path}
          >
            <button
              aria-selected={path === activePath}
              onClick={() => onActivate(path)}
              onDoubleClick={() => onPinTab(`file:${path}`)}
              role='tab'
              title={path}
              type='button'
            >
              {path
                .split(/[\\/]/)
                .at(-1)}
            </button>
            <button
              aria-label={`Close ${
                path
                  .split(/[\\/]/)
                  .at(-1)
              }`}
              className='file-tab-close'
              onClick={() => onClose(path)}
              type='button'
            >
              ×
            </button>
          </div>
        ))}
        {gitDiffTabs.map((tab) => (
          <div
            className={`file-tab${
              activeGitDiff?.id === tab.id
                ? ' active'
                : ''
            }${
              previewTabId === tab.id
                ? ' preview'
                : ''
            }`}
            key={tab.id}
          >
            <button
              aria-selected={activeGitDiff?.id === tab.id}
              onClick={() => onActivateGitDiff(tab.id)}
              onDoubleClick={() => onPinTab(tab.id)}
              role='tab'
              title={`${tab.path}${tab.commitHash ? ` (${tab.commitHash.slice(0, 7)})` : ''} diff`}
              type='button'
            >
              {tab.path.split(/[\\/]/).at(-1)} · Diff
            </button>
            <button
              aria-label={`Close ${tab.path} diff`}
              className='file-tab-close'
              onClick={() => onCloseGitDiff(tab.id)}
              type='button'
            >
              ×
            </button>
          </div>
        ))}
        {browserOpen && (
          <div className={`file-tab${browserActive ? ' active' : ''}`}>
            <button
              aria-selected={browserActive}
              onClick={onActivateBrowser}
              role='tab'
              type='button'
            >
              <GlobeIcon />
              Browser
            </button>
            <button
              aria-label='Close browser'
              className='file-tab-close'
              onClick={onCloseBrowser}
              type='button'
            >
              ×
            </button>
          </div>
        )}
        {!browserOpen && (
          <button
            aria-label='Open browser'
            className='file-tab-open-browser'
            onClick={onOpenBrowser}
            title='Open browser'
            type='button'
          >
            <GlobeIcon />
          </button>
        )}
        {terminalOpen && (
          <div className={`file-tab${terminalActive ? ' active' : ''}`}>
            <button
              aria-selected={terminalActive}
              onClick={onActivateTerminal}
              role='tab'
              type='button'
            >
              <TerminalIcon />
              Terminal
            </button>
            <button
              aria-label='Close terminal'
              className='file-tab-close'
              onClick={onCloseTerminal}
              type='button'
            >
              ×
            </button>
          </div>
        )}
        {!terminalOpen && (
          <button
            aria-label='Open terminal'
            className='file-tab-open-browser'
            onClick={onOpenTerminal}
            title='Open terminal'
            type='button'
          >
            <TerminalIcon />
          </button>
        )}
        {atlasTab?.open && (
          <div className={`file-tab${atlasTab.active ? ' active' : ''}`}>
            <button
              aria-selected={atlasTab.active}
              onClick={atlasTab.onActivate}
              role='tab'
              type='button'
            >
              {atlasTab.icon}
              {atlasTab.label}
            </button>
            <button
              aria-label={`Close ${atlasTab.label}`}
              className='file-tab-close'
              onClick={atlasTab.onClose}
              type='button'
            >
              ×
            </button>
          </div>
        )}
        {atlasTab && !atlasTab.open && (
          <button
            aria-label={`Open ${atlasTab.label}`}
            className='file-tab-open-browser'
            onClick={atlasTab.onOpen}
            title={`Open ${atlasTab.label}`}
            type='button'
          >
            {atlasTab.icon}
          </button>
        )}
      </div>
      {atlasTab?.open && (
        <div className='file-content' hidden={!atlasTab.active}>
          {atlasTab.content}
        </div>
      )}
      {atlasTab?.active
        ? null
        : terminalActive
        ? (
          <div className='file-content'>
            <TerminalView
              terminalId={terminalId}
              workspacePath={workspacePath}
            />
          </div>
        )
        : browserActive
        ? (
          <div className='file-content'>
            <BrowserView
              selection={browserSelection}
              sessionNames={browserSessionNames}
              sessionId={browserSessionId}
              provisionalBrowser={browserProvisional}
              pageAttention={browserPageAttention}
              onSelectBrowser={onSelectBrowser}
              onInteractionChange={onBrowserInteractionChange}
              onPageCreated={onBrowserPageCreated}
              workspacePath={workspacePath}
            />
          </div>
        )
        : activeGitDiff
        ? (
          <GitDiffView
            after={activeGitDiff.after}
            afterAvailable={activeGitDiff.afterAvailable}
            key={activeGitDiff.id}
            before={activeGitDiff.before}
            beforeAvailable={activeGitDiff.beforeAvailable}
            diff={activeGitDiff.diff}
            path={activeGitDiff.path}
          />
        )
        : activePath
        ? (
          <div className='file-content'>
            <div className='file-content-header file-preview-header'>
              <span title={activePath}>{activePath}</span>
              {togglesRenderedView && (
                <div
                  aria-label={previewKind === 'markdown'
                    ? 'Markdown display'
                    : previewKind === 'csv'
                    ? 'CSV display'
                    : 'Markup display'}
                  className='file-view-toggle'
                  role='group'
                >
                  <button
                    aria-pressed={!viewRaw}
                    onClick={() => setViewRaw(false)}
                    type='button'
                  >
                    {previewKind === 'markdown'
                      ? 'Markdown'
                      : previewKind === 'csv'
                      ? 'Table'
                      : 'Preview'}
                  </button>
                  <button
                    aria-pressed={viewRaw}
                    onClick={() => setViewRaw(true)}
                    type='button'
                  >
                    {previewKind === 'markdown' ? 'Raw' : 'Source'}
                  </button>
                </div>
              )}
              {zoomsRenderedView && !viewRaw && (
                <div aria-label='Preview zoom' className='file-zoom' role='group'>
                  <button
                    aria-label='Zoom out'
                    disabled={zoomPercent <= minPreviewZoomPercent}
                    onClick={() =>
                      setZoom(zoomPercent - previewZoomStepPercent)}
                    type='button'
                  >
                    −
                  </button>
                  <input
                    aria-label='Zoom percent'
                    inputMode='numeric'
                    list='file-zoom-levels'
                    onBlur={commitZoomDraft}
                    onChange={(event) =>
                      setZoomDraft(
                        event
                          .target
                          .value,
                      )}
                    onFocus={() =>
                      setZoomDraft(String(zoomPercent))}
                    onKeyDown={(event) => {
                      if (
                        event
                          .key === 'Enter'
                      )
                        commitZoomDraft()
                    }}
                    title='Zoom level; type a value between 25 and 400'
                    type='text'
                    value={zoomDraft ?? String(zoomPercent)}
                  />
                  <datalist id='file-zoom-levels'>
                    {previewZoomChoices
                      .map((choice) => <option key={choice} value={choice} />)}
                  </datalist>
                  <button
                    aria-label='Zoom in'
                    disabled={zoomPercent >= maxPreviewZoomPercent}
                    onClick={() =>
                      setZoom(zoomPercent + previewZoomStepPercent)}
                    type='button'
                  >
                    +
                  </button>
                </div>
              )}
              <button
                aria-label='Refresh file contents'
                className='file-refresh'
                disabled={!activeFile || activeFile.loading}
                onClick={() => setReload((current) => current + 1)}
                title='Refresh file contents from disk'
                type='button'
              >
                ↻
              </button>
            </div>
            {activeFile?.loading && (
              <p className='file-content-status' role='status'>Loading file…</p>
            )}
            {activeFile?.error && (
              <FilePreviewError
                message={activeFile.stale
                  ? `Refresh failed; displayed content may be outdated. ${activeFile.error}`
                  : activeFile.error}
                path={activePath}
                workspacePath={workspacePath}
              />
            )}
            {isRawMediaPreviewKind(previewKind)
              ? activeFile?.url && (
                <MediaFilePreview
                  kind={previewKind}
                  path={activePath}
                  url={activeFile.url}
                />
              )
              : htmlPreviewOnly
              ? (
                <LocalSitePreview
                  key={reload}
                  path={activePath}
                  workspacePath={workspacePath}
                />
              )
              : activeFile && activeFile.content !== null
                && (hasRenderedPreview(previewKind) && !viewRaw
                  ? previewKind === 'markdown'
                    ? (
                      <div className='file-content-markdown'>
                        <Markdown renderFrontmatter>{activeFile.content}</Markdown>
                      </div>
                    )
                    : previewKind === 'diagram'
                    ? activeFile.rendered !== null
                      ? (
                        <SandboxedMarkupPreview
                          content={activeFile.rendered}
                          path={activePath}
                          zoomPercent={zoomPercent}
                        />
                      )
                      : (
                        // Rendering failed; the error above carries the renderer's
                        // message, and the source shows the statement it names.
                        <textarea
                          aria-label={activePath}
                          readOnly
                          spellCheck={false}
                          value={activeFile.content}
                        />
                      )
                    : previewKind === 'csv'
                    ? <CsvFilePreview content={activeFile.content} path={activePath} />
                    : (
                      <SandboxedMarkupPreview
                        content={activeFile.content}
                        path={activePath}
                        zoomPercent={zoomPercent}
                      />
                    )
                  : sourceLanguage !== null && canHighlightFile(activeFile.content)
                  ? (
                    <CodeFilePreview
                      content={activeFile.content}
                      language={sourceLanguage}
                    />
                  )
                  : (
                    <textarea
                      aria-label={activePath}
                      readOnly
                      spellCheck={false}
                      value={activeFile.content}
                    />
                  ))}
          </div>
        )
        : (
          <p className='file-content-empty'>
            Open a file from the explorer, or open the browser or terminal.
          </p>
        )}
    </aside>
  )
}

/** Lets a Git tab show its patch or either complete file version. */
function GitDiffView({ after, afterAvailable, before, beforeAvailable, diff, path }: {
  after: string
  afterAvailable: boolean
  before: string
  beforeAvailable: boolean
  diff: string
  path: string
}) {
  const [view, setView] = useState<'diff' | 'before' | 'after'>('diff')
  const lines = parseGitDiff(diff)
  const versionContent = view === 'before' ? before : after

  return (
    <div className='file-content'>
      <div className='file-content-header'>
        <span title={path}>{path}</span>
        <div aria-label='Git diff display' className='file-view-toggle' role='group'>
          {(['diff', 'before', 'after'] as const).map((option) => {
            const unavailable = (option === 'before' && !beforeAvailable)
              || (option === 'after' && !afterAvailable)
            return (
              <button
                aria-pressed={view === option}
                disabled={unavailable}
                key={option}
                onClick={() => setView(option)}
                type='button'
              >
                {{ diff: 'Diff', before: 'Original', after: 'New' }[option]}
              </button>
            )
          })}
        </div>
        <small>Git diff</small>
      </div>
      {view === 'diff'
        ? lines.length === 0
          ? <p className='file-content-status'>No textual differences to display.</p>
          : (
            <section aria-label='File diff' className='git-diff'>
              {lines.map((line, index) => (
                <div className={`git-diff-line ${line.kind}`} key={index}>
                  <span>{line.oldLine ?? ''}</span>
                  <span>{line.newLine ?? ''}</span>
                  <i aria-hidden='true'>
                    {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}
                  </i>
                  <code>{line.content}</code>
                </div>
              ))}
            </section>
          )
        : <FileVersionView content={versionContent} path={path} />}
    </div>
  )
}

/** Renders a version through the same content dispatch point used by future viewers. */
function FileVersionView({ content, path }: { content: string; path: string }) {
  const isMarkdown = classifyWorkspaceFilePreview(path) === 'markdown'
  return isMarkdown
    ? (
      <div className='file-content-markdown'>
        <Markdown renderFrontmatter>{content}</Markdown>
      </div>
    )
    : <textarea aria-label={`${path} ${'version'}`} readOnly spellCheck={false} value={content} />
}

function GlobeIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='13'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.6'
      viewBox='0 0 24 24'
      width='13'
    >
      <circle cx='12' cy='12' r='9' />
      <path d='M3 12h18' />
      <path d='M12 3c2.5 2.5 4 5.6 4 9s-1.5 6.5-4 9c-2.5-2.5-4-5.6-4-9s1.5-6.5 4-9z' />
    </svg>
  )
}

/** Compact prompt glyph marking the embedded terminal tab. */
function TerminalIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='13'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.6'
      viewBox='0 0 24 24'
      width='13'
    >
      <polyline points='4 17 10 11 4 5' />
      <line x1='12' x2='20' y1='19' y2='19' />
    </svg>
  )
}
