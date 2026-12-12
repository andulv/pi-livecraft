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
import {
  atlasTabId,
  browserTabId,
  type GitDiffTab,
  paneViewOf,
  terminalTabId,
} from '../workspace/workspace-viewer-state.ts'
import type { ViewerTerminals } from '../terminal/use-viewer-terminals.ts'
import { fileIcon } from './file-icon.ts'
import {
  DiffGlyph,
  GlobeGlyph,
  TerminalGlyph,
  type ViewerLauncher,
  type ViewerTabItem,
  ViewerTabStrip,
} from './ViewerTabStrip.tsx'

/** Matches the backend's per-workspace terminal cap. */
const maxTerminalsPerWorkspace = 8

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
 * The Atlas tab, contributed by `App` so this pane never imports that feature. Its content
 * stays mounted while the tab is open and is only hidden behind other tabs, so the map keeps
 * its state when the reader switches away and back.
 */
export interface AtlasSlot {
  label: string
  icon: ReactNode
  content: ReactNode
}

/**
 * The viewer pane: one ordered tab strip (files, diffs, terminals, the browser, and Atlas)
 * over the active tab's content. Tab state lives in `useWorkspaceViewerState`; terminals
 * come from the backend through `useViewerTerminals`.
 */
export function FileContentPane({
  activeTabId,
  atlas,
  browserSelection,
  browserSessionNames,
  browserSessionId,
  browserProvisional,
  browserPageAttention,
  describeSession,
  gitDiffTabs,
  onActivateTab,
  onBrowserInteractionChange,
  onBrowserPageCreated,
  onCloseTabs,
  onOpenTab,
  onPinTab,
  onResize,
  onSelectBrowser,
  previewTabId,
  share,
  tabIds,
  terminals,
  workspacePath,
}: {
  activeTabId: string | null
  /** The workspace's Atlas map; absent when Atlas is not part of this build. */
  atlas?: AtlasSlot
  browserSelection?: BrowserSelection
  browserSessionNames: ReadonlyMap<string, string>
  /** The Pi session a new browser is named after; absent when none is selected. */
  browserSessionId?: string
  /** A browser this UI started, listed until discovery reports it. */
  browserProvisional?: BrowserSessionInfo
  /** A page the user opened: it starts interactive with its address selected. */
  browserPageAttention?: BrowserSelection
  /** Title of a Pi session, for agent activity in terminals. */
  describeSession: (sessionId: string) => string | undefined
  gitDiffTabs: readonly GitDiffTab[]
  onActivateTab: (tabId: string) => void
  onBrowserInteractionChange: (selection: BrowserSelection | undefined) => void
  onBrowserPageCreated: (selection: BrowserSelection) => void
  /** Closes non-terminal tabs; terminal tabs close through `terminals`. */
  onCloseTabs: (tabIds: readonly string[]) => void
  onOpenTab: (tabId: string) => void
  onPinTab: (id: string) => void
  onResize: (share: number) => void
  onSelectBrowser: (selection: BrowserSelection | undefined) => void
  previewTabId: string | null
  share: number
  tabIds: readonly string[]
  terminals: ViewerTerminals
  workspacePath: string
}) {
  const activeView = activeTabId ? paneViewOf(activeTabId) : null
  const activePath = activeView?.kind === 'file' ? activeView.path : null
  const activeTerminalId = activeView?.kind === 'terminal' ? activeView.terminalId : null
  const atlasOpen = Boolean(atlas) && tabIds.includes(atlasTabId)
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
  const activeGitDiff = activeView?.kind === 'git-diff'
    ? gitDiffTabs.find((tab) => tab.id === activeView.id)
    : undefined
  const terminalsById = new Map(terminals.instances.map((instance) => [instance.id, instance]))
  // Same-named files (README.md twice) show their folder after the name.
  const fileNameCounts = new Map<string, number>()
  for (const tabId of tabIds) {
    const view = paneViewOf(tabId)
    if (view?.kind !== 'file') continue
    const name = baseName(view.path)
    fileNameCounts.set(name, (fileNameCounts.get(name) ?? 0) + 1)
  }
  const tabs = tabIds.flatMap((tabId): ViewerTabItem[] => {
    const view = paneViewOf(tabId)
    if (!view) return []
    if (view.kind === 'file') {
      const name = baseName(view.path)
      const folder = view.path.split(/[\\/]/).slice(0, -1).at(-1)
      return [{
        id: tabId,
        label: name,
        ...((fileNameCounts.get(name) ?? 0) > 1 && folder ? { detail: folder } : {}),
        title: view.path,
        icon: <span className='file-tab-glyph'>{fileIcon(name)}</span>,
      }]
    }
    if (view.kind === 'git-diff') {
      const diff = gitDiffTabs.find((tab) => tab.id === tabId)
      if (!diff) return []
      return [{
        id: tabId,
        label: `${baseName(diff.path)} · Diff`,
        title: `${diff.path}${diff.commitHash ? ` (${diff.commitHash.slice(0, 7)})` : ''} diff`,
        icon: <DiffGlyph />,
      }]
    }
    if (view.kind === 'terminal') {
      const instance = terminalsById.get(view.terminalId)
      const name = instance?.name ?? 'Terminal'
      const shared = instance?.shared ?? false
      return [{
        id: tabId,
        label: name,
        title: shared ? `${name} · shared with agents` : name,
        icon: <TerminalGlyph />,
        terminal: { id: view.terminalId, shared },
      }]
    }
    if (view.kind === 'browser') {
      return [{ id: tabId, label: 'Browser', title: 'Browser', icon: <GlobeGlyph /> }]
    }
    return atlas ? [{ id: tabId, label: atlas.label, title: atlas.label, icon: atlas.icon }] : []
  })
  const openTerminalIds = new Set(
    tabs.flatMap((tab) => tab.terminal ? [tab.terminal.id] : []),
  )
  const launcher: ViewerLauncher = {
    onNewTerminal: () => void terminals.createTerminal(),
    canCreateTerminal: terminals.instances.length < maxTerminalsPerWorkspace,
    onOpenBrowser: () => onOpenTab(browserTabId),
    ...(atlas
      ? { atlas: { label: atlas.label, icon: atlas.icon, onOpen: () => onOpenTab(atlasTabId) } }
      : {}),
    runningTerminals: terminals.instances.filter((instance) => !openTerminalIds.has(instance.id)),
    onReopenTerminal: (terminalId) => onOpenTab(terminalTabId(terminalId)),
    onMenuOpen: terminals.refresh,
  }

  /** Terminal tabs end their shell (asking first when busy); other tabs just close. */
  async function closeTabs(closing: readonly string[]): Promise<void> {
    const plain = closing.filter((tabId) => paneViewOf(tabId)?.kind !== 'terminal')
    if (plain.length > 0) onCloseTabs(plain)
    for (const tabId of closing) {
      const view = paneViewOf(tabId)
      if (view?.kind !== 'terminal') continue
      if (!(await terminals.closeTerminal(view.terminalId))) return
    }
  }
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
      <ViewerTabStrip
        activeTabId={activeTabId}
        launcher={launcher}
        onActivate={onActivateTab}
        onCloseTabs={(closing) => void closeTabs(closing)}
        onPin={onPinTab}
        previewTabId={previewTabId}
        tabs={tabs}
        terminalActions={{
          onRename: (terminalId, name) => void terminals.renameTerminal(terminalId, name),
          onSharedChange: (terminalId, shared) =>
            void terminals.setTerminalShared(terminalId, shared),
          onRestart: (terminalId) => void terminals.restartTerminal(terminalId),
        }}
      />
      {atlas && atlasOpen && (
        <div className='file-content' hidden={activeView?.kind !== 'atlas'}>
          {atlas.content}
        </div>
      )}
      {activeView?.kind === 'atlas' && atlasOpen
        ? null
        : activeTerminalId
        ? (
          <div className='file-content'>
            <TerminalView
              describeSession={describeSession}
              key={activeTerminalId}
              onSharedChange={(shared) =>
                void terminals.setTerminalShared(activeTerminalId, shared)}
              onStatus={(status) => terminals.noteStatus(activeTerminalId, status)}
              terminalId={activeTerminalId}
              workspacePath={workspacePath}
            />
          </div>
        )
        : activeView?.kind === 'browser'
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
          <div className='viewer-empty'>
            <p>Open a file from the explorer, or start something here.</p>
            <div className='viewer-empty-actions'>
              <button
                disabled={!launcher.canCreateTerminal}
                onClick={launcher.onNewTerminal}
                type='button'
              >
                <TerminalGlyph />
                New terminal
              </button>
              <button onClick={launcher.onOpenBrowser} type='button'>
                <GlobeGlyph />
                Browser
              </button>
              {launcher.atlas && (
                <button onClick={launcher.atlas.onOpen} type='button'>
                  {launcher.atlas.icon}
                  {launcher.atlas.label}
                </button>
              )}
            </div>
          </div>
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

function baseName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path
}
