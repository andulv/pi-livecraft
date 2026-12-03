import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { libraryCatalog, libraryRead, librarySearch } from '../../api.ts'
import type {
  LibraryCatalog,
  LibraryResults,
  LibrarySession,
} from '../../../shared/session-library.ts'
import type { ConversationMessage } from '../../../shared/types.ts'
import { Conversation } from '../conversation/Conversation.tsx'
import {
  conversationViewFromStorage,
  reasoningViewFromStorage,
  turnViewFromStorage,
} from '../conversation/message-display.ts'
import {
  buildSessionFolderTree,
  filterSessionFolderTree,
  type SessionFolderTreeNode,
} from './folder-tree.ts'

const emptyNumberMap = new Map<number, number>()
const emptyStringMap = new Map<string, number>()
const folderViewStorageKey = 'pi-livecraft.session-library.folder-view'
const pageSize = 50

type FolderView = 'tree' | 'flat'
type SearchMode = 'titles' | 'conversations'

function readFolderView(): FolderView {
  try {
    return window.localStorage.getItem(folderViewStorageKey) === 'flat' ? 'flat' : 'tree'
  } catch {
    return 'tree'
  }
}

function folderLabel(path: string): string {
  const parts = path.replaceAll('\\', '/').split('/').filter(Boolean)
  return parts.at(-1) ?? path
}

function timestampPart(value: number): string {
  if (!Number.isFinite(value)) return 'Unavailable'
  const date = new Date(value)
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${
    pad(date.getHours())
  }:${pad(date.getMinutes())}`
}

function relativeTime(value: number): string {
  const elapsed = Math.max(0, Date.now() - value)
  const minutes = Math.floor(elapsed / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return `${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(value)}`
}

function highlighted(text: string, query: string): ReactNode {
  const needle = query.trim()
  if (!needle) return text
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.split(new RegExp(`(${escaped})`, 'giu')).map((part, index) =>
    index % 2 === 1 ? <mark key={`${index}:${part}`}>{part}</mark> : part
  )
}

function rowMatches(session: LibrarySession, query: string): boolean {
  return session.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
}

export function SessionLibraryPage() {
  const [conversationPreferences] = useState(() => ({
    conversationView: conversationViewFromStorage(
      window.localStorage.getItem('pi-livecraft.conversation-view'),
      window.localStorage.getItem('pi-livecraft.detailed-view'),
    ),
    reasoningView: reasoningViewFromStorage(
      window.localStorage.getItem('pi-livecraft.reasoning-view'),
    ),
    turnView: turnViewFromStorage(window.localStorage.getItem('pi-livecraft.turn-view')),
  }))
  const [catalog, setCatalog] = useState<LibraryCatalog>()
  const [refresh, setRefresh] = useState(0)
  const [folderView, setFolderView] = useState<FolderView>(readFolderView)
  const [folderFilter, setFolderFilter] = useState('')
  const [folder, setFolder] = useState<string | null>(null)
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set())
  const [showFolders, setShowFolders] = useState(false)
  const [searchMode, setSearchMode] = useState<SearchMode>('conversations')
  const [searchText, setSearchText] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [page, setPage] = useState(0)
  const [result, setResult] = useState<LibraryResults>()
  const [activeIndex, setActiveIndex] = useState(0)
  const [key, setKey] = useState('')
  const [messages, setMessages] = useState<ConversationMessage[]>()
  const [error, setError] = useState('')
  const searchVersion = useRef(0)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const knownFolderRootsRef = useRef(new Set<string>())

  useEffect(() => {
    try {
      window.localStorage.setItem(folderViewStorageKey, folderView)
    } catch {
      // Browser storage is optional; the current page state still works.
    }
  }, [folderView])

  useEffect(() => {
    let current = true
    document.title = 'Session library · Pi Livecraft'
    setCatalog(undefined)
    libraryCatalog(refresh ? 'library:refresh' : 'library:open')
      .then(next => {
        if (!current) return
        setCatalog(next)
      })
      .catch(cause => {
        if (current) setError(String(cause))
      })
    return () => {
      current = false
    }
  }, [refresh])

  useEffect(() => {
    if (key && catalog && !catalog.sessions.some(session => session.key === key)) {
      setKey('')
      setMessages(undefined)
    }
  }, [catalog, key])

  useEffect(() => {
    let current = true
    setMessages(undefined)
    if (key) {
      libraryRead(key)
        .then(next => {
          if (current) setMessages(next)
        })
        .catch(cause => {
          if (current) setError(String(cause))
        })
    }
    return () => {
      current = false
    }
  }, [key])

  useEffect(() => {
    if (searchMode !== 'conversations' || !searchQuery) return
    let active = true
    const version = ++searchVersion.current
    setResult(undefined)
    librarySearch(searchQuery, folder, page)
      .then(next => {
        if (active && version === searchVersion.current) setResult(next)
      })
      .catch(cause => {
        if (active && version === searchVersion.current) setError(String(cause))
      })
    return () => {
      active = false
    }
  }, [folder, page, searchMode, searchQuery])

  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return
      event.preventDefault()
      searchInputRef.current?.focus()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  const sessions = useMemo(() => catalog?.sessions ?? [], [catalog])
  const folderSummaries = useMemo(() => {
    const counts = new Map<string, number>()
    for (const session of sessions) counts.set(session.cwd, (counts.get(session.cwd) ?? 0) + 1)
    return [...counts]
      .map(([path, count]) => ({ path, count }))
      .sort((left, right) => left.path.localeCompare(right.path))
  }, [sessions])
  const folderTree = useMemo(() => buildSessionFolderTree(folderSummaries), [folderSummaries])
  useEffect(() => {
    const unseen = folderTree.filter(node => !knownFolderRootsRef.current.has(node.key))
    if (!unseen.length) return
    for (const node of unseen) knownFolderRootsRef.current.add(node.key)
    setExpandedFolders(current => new Set([...current, ...unseen.map(node => node.key)]))
  }, [folderTree])
  const visibleFolderTree = useMemo(
    () => filterSessionFolderTree(folderTree, folderFilter),
    [folderFilter, folderTree],
  )
  const scopedSessions = useMemo(
    () => sessions.filter(session => folder === null || session.cwd === folder),
    [folder, sessions],
  )
  const hits = useMemo(
    () => new Map(result?.hits.map(hit => [hit.key, hit.excerpt])),
    [result],
  )
  const rows = useMemo(() => {
    if (searchMode === 'conversations' && searchQuery) {
      return sessions
        .filter(session => hits.has(session.key))
        .sort((left, right) => right.updatedAt - left.updatedAt)
    }
    return scopedSessions
      .filter(session => searchMode !== 'titles' || rowMatches(session, searchText))
      .sort((left, right) => right.updatedAt - left.updatedAt)
  }, [hits, scopedSessions, searchMode, searchQuery, searchText, sessions])
  const pageRows = searchMode === 'conversations' && searchQuery
    ? rows
    : rows.slice(page * pageSize, (page + 1) * pageSize)
  const resultCount = searchMode === 'conversations' && searchQuery
    ? result?.matched ?? 0
    : rows.length
  const selected = sessions.find(session => session.key === key)
  const isSearching = searchMode === 'conversations' && !!searchQuery && !result
  const folderCount = folder === null ? sessions.length : scopedSessions.length

  useEffect(() => {
    if (activeIndex <= pageRows.length - 1) return
    setActiveIndex(Math.max(0, pageRows.length - 1))
  }, [activeIndex, pageRows.length])

  function selectFolder(path: string | null): void {
    setFolder(path)
    setPage(0)
    setActiveIndex(0)
    setResult(undefined)
    setKey('')
    setMessages(undefined)
    setShowFolders(false)
    setError('')
  }

  function selectSearchMode(next: SearchMode): void {
    setSearchMode(next)
    setPage(0)
    setActiveIndex(0)
    setResult(undefined)
    setSearchQuery(next === 'conversations' ? searchText.trim() : '')
  }

  function submitSearch(): void {
    setPage(0)
    setActiveIndex(0)
    setResult(undefined)
    setSearchQuery(searchMode === 'conversations' ? searchText.trim() : '')
  }

  function clearSearch(): void {
    setSearchText('')
    setSearchQuery('')
    setResult(undefined)
    setPage(0)
    setActiveIndex(0)
    searchInputRef.current?.focus()
  }

  function openSession(sessionKey: string): void {
    setKey(sessionKey)
    setError('')
  }

  function handleListKeyDown(event: ReactKeyboardEvent<HTMLElement>): void {
    const target = event.target
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      if (event.key === 'Escape' && target === searchInputRef.current && searchText) {
        event.preventDefault()
        clearSearch()
      } else if (
        event.key === 'Escape' && target.classList.contains('session-library-folder-search')
      ) {
        event.preventDefault()
        if (showFolders) setShowFolders(false)
        else setFolderFilter('')
      }
      return
    }
    const listFocused = target instanceof Element
      && target.closest('.session-library-list') !== null
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!listFocused || !pageRows.length) return
      event.preventDefault()
      const next = event.key === 'ArrowDown'
        ? (activeIndex + 1) % pageRows.length
        : (activeIndex - 1 + pageRows.length) % pageRows.length
      setActiveIndex(next)
      requestAnimationFrame(() =>
        listRef
          .current
          ?.querySelector<HTMLButtonElement>(`[data-session-index="${next}"]`)
          ?.focus()
      )
      return
    }
    if (event.key === 'Enter' && !(target instanceof HTMLButtonElement) && pageRows[activeIndex]) {
      event.preventDefault()
      openSession(pageRows[activeIndex]!.key)
    }
    if (event.key === 'Escape') {
      if (showFolders) setShowFolders(false)
      else if (key) setKey('')
      else if (searchText) clearSearch()
    }
  }

  function renderFolderNode(node: SessionFolderTreeNode, depth = 0): ReactNode {
    const hasChildren = node.children.length > 0
    const expanded = !!folderFilter || expandedFolders.has(node.key)
    const toggleExpanded = (): void => {
      setExpandedFolders(current => {
        const next = new Set(current)
        if (next.has(node.key)) next.delete(node.key)
        else next.add(node.key)
        return next
      })
    }
    return (
      <div className='session-library-folder-node' key={node.key}>
        <div
          className={`session-library-folder-tree-row${hasChildren ? ' branch' : ''}${
            folder === node.path ? ' selected' : ''
          }`}
          style={{ '--folder-depth': depth } as CSSProperties}
        >
          {hasChildren
            ? (
              <button
                aria-label={`${expanded ? 'Collapse' : 'Expand'} ${node.label}`}
                aria-expanded={expanded}
                className='session-library-folder-chevron'
                onClick={toggleExpanded}
                type='button'
              >
                {expanded ? '⌄' : '›'}
              </button>
            )
            : <span className='session-library-folder-glyph'>◇</span>}
          <button
            className='session-library-folder-select'
            onClick={node.path ? () => selectFolder(node.path!) : toggleExpanded}
            title={node.path ?? node.label}
            type='button'
          >
            {node.label}
          </button>
          <span className='session-library-folder-count'>{node.count}</span>
        </div>
        {hasChildren && expanded && (
          <div role='group'>
            {node.children.map(child => renderFolderNode(child, depth + 1))}
          </div>
        )}
      </div>
    )
  }

  return (
    <main
      className={`session-library${key ? ' reading' : ''}${showFolders ? ' show-folders' : ''}`}
      onKeyDown={handleListKeyDown}
    >
      <header className='session-library-topbar'>
        <a className='session-library-back' href='/'>← Projects</a>
        <span className='session-library-mark' aria-hidden='true'>π</span>
        <strong>Session library</strong>
        <span className='session-library-context'>
          {folder ? folderLabel(folder) : 'All folders'} · {folderCount} sessions
        </span>
        <span className='session-library-spacer' />
        <button
          className='session-library-refresh'
          onClick={() => {
            setResult(undefined)
            setError('')
            setRefresh(current => current + 1)
          }}
          title='Refresh saved sessions'
          type='button'
        >
          ↻ <span>Refresh</span>
        </button>
      </header>

      {error && <p className='session-library-notice error' role='alert'>{error}</p>}
      {!!catalog?.skipped && (
        <p className='session-library-notice'>
          {catalog.skipped} session {catalog.skipped === 1 ? 'file is' : 'files are'} unavailable.
        </p>
      )}

      <div className='session-library-shell'>
        <nav className='session-library-folders' aria-label='Session folders'>
          <div className='session-library-pane-heading'>
            <h2>Folders</h2>
            <div className='session-library-view-toggle' aria-label='Folder view' role='group'>
              <button
                aria-pressed={folderView === 'tree'}
                onClick={() => setFolderView('tree')}
                type='button'
              >
                Tree
              </button>
              <button
                aria-pressed={folderView === 'flat'}
                onClick={() => setFolderView('flat')}
                type='button'
              >
                Flat
              </button>
            </div>
            <button
              aria-label='Close folders'
              className='session-library-mobile-only'
              onClick={() => setShowFolders(false)}
              type='button'
            >
              ←
            </button>
          </div>
          <input
            aria-label='Filter folders'
            className='session-library-folder-search'
            onChange={event => setFolderFilter(event.target.value)}
            placeholder='Filter folders'
            type='search'
            value={folderFilter}
          />
          <div className='session-library-folder-list'>
            <button
              aria-pressed={folder === null}
              className={`session-library-folder-flat${folder === null ? ' selected' : ''}`}
              onClick={() => selectFolder(null)}
              type='button'
            >
              <span>All folders</span>
              <small>{sessions.length}</small>
            </button>
            {folderView === 'tree'
              ? visibleFolderTree.map(node => renderFolderNode(node))
              : folderSummaries
                .filter(summary =>
                  summary.path.toLocaleLowerCase().includes(folderFilter.toLocaleLowerCase())
                )
                .map(summary => (
                  <button
                    aria-pressed={folder === summary.path}
                    className={`session-library-folder-flat${
                      folder === summary.path
                        ? ' selected'
                        : ''
                    }`}
                    key={summary.path}
                    onClick={() => selectFolder(summary.path)}
                    title={summary.path}
                    type='button'
                  >
                    <span>{folderLabel(summary.path)}</span>
                    <small>{summary.count}</small>
                  </button>
                ))}
          </div>
          <p className='session-library-folder-note'>
            Saved Pi sessions, independent of registered projects
          </p>
        </nav>

        <section className='session-library-sessions' aria-label='Saved sessions'>
          <header className='session-library-list-header'>
            <div className='session-library-list-title'>
              <button
                aria-label='Choose folder'
                className='session-library-mobile-only'
                onClick={() => setShowFolders(true)}
                type='button'
              >
                ☰
              </button>
              <h2>{folder ? folderLabel(folder) : 'Sessions'}</h2>
              <span>{folderCount}</span>
            </div>
            <div className='session-library-mode-toggle' aria-label='Search mode' role='group'>
              <button
                aria-pressed={searchMode === 'titles'}
                onClick={() => selectSearchMode('titles')}
                type='button'
              >
                Titles
              </button>
              <button
                aria-pressed={searchMode === 'conversations'}
                onClick={() => selectSearchMode('conversations')}
                type='button'
              >
                Conversations
              </button>
              <span>
                {searchMode === 'titles' ? 'Filters session names' : 'Searches message text'}
              </span>
            </div>
            <form
              className='session-library-search'
              onSubmit={event => {
                event.preventDefault()
                submitSearch()
              }}
            >
              <input
                aria-label={searchMode === 'titles'
                  ? 'Filter session titles'
                  : 'Search conversations'}
                onChange={event => {
                  const next = event.target.value
                  setSearchText(next)
                  setPage(0)
                  setActiveIndex(0)
                  if (searchMode === 'conversations') {
                    setSearchQuery('')
                    setResult(undefined)
                  }
                }}
                placeholder={searchMode === 'titles'
                  ? 'Filter session titles'
                  : 'Search saved conversations'}
                ref={searchInputRef}
                type='search'
                value={searchText}
              />
              {searchText && (
                <button aria-label='Clear search' onClick={clearSearch} type='button'>×</button>
              )}
              {searchMode === 'conversations' && (
                <button disabled={!searchText.trim()} type='submit'>Search</button>
              )}
              <kbd>/</kbd>
            </form>
            <div className='session-library-result-summary' aria-live='polite'>
              <span className='session-library-scope'>
                {folder ? folderLabel(folder) : 'All folders'}
                {searchMode === 'conversations' && searchQuery && ` · “${searchQuery}”`}
              </span>
              <span className='session-library-spacer' />
              <strong>
                {isSearching
                  ? 'Searching…'
                  : `${resultCount} ${
                    searchQuery
                      ? resultCount === 1 ? 'match' : 'matches'
                      : resultCount === 1
                      ? 'session'
                      : 'sessions'
                  }`}
              </strong>
              <span>Newest first</span>
            </div>
          </header>

          {result && result.searched < result.total && (
            <p className='session-library-partial'>
              Searched {result.searched} of {result.total}{' '}
              sessions. Narrow by folder for complete coverage.
            </p>
          )}

          <div className='session-library-list' ref={listRef} role='listbox'>
            {!error && !catalog && <p className='session-library-empty'>Loading sessions…</p>}
            {!error && !!catalog && !pageRows.length && !isSearching && (
              <p className='session-library-empty'>No matching sessions.</p>
            )}
            {pageRows.map((session, index) => (
              <button
                aria-selected={session.key === key}
                className={`session-library-row${session.key === key ? ' selected' : ''}${
                  index === activeIndex ? ' keyboard-active' : ''
                }`}
                data-session-index={index}
                key={session.key}
                onClick={() => {
                  setActiveIndex(index)
                  openSession(session.key)
                }}
                role='option'
                type='button'
              >
                <span className='session-library-row-title'>
                  <strong>
                    {highlighted(session.name, searchMode === 'titles' ? searchText : searchQuery)}
                  </strong>
                  <time dateTime={new Date(session.updatedAt).toISOString()}>
                    {relativeTime(session.updatedAt)}
                  </time>
                </span>
                <span className='session-library-row-meta'>
                  <span>{folderLabel(session.cwd)}</span>
                  {session.child && (
                    <>
                      <span>·</span>
                      <span className='session-library-child'>{session.child}</span>
                    </>
                  )}
                </span>
                <span className='session-library-row-times'>
                  <span title={new Date(session.startedAt).toLocaleString()}>
                    <b>Start</b>{' '}
                    <time dateTime={new Date(session.startedAt).toISOString()}>
                      {timestampPart(session.startedAt)}
                    </time>
                  </span>
                  <span aria-hidden='true'>→</span>
                  <span title={new Date(session.updatedAt).toLocaleString()}>
                    <b>End</b>{' '}
                    <time dateTime={new Date(session.updatedAt).toISOString()}>
                      {timestampPart(session.updatedAt)}
                    </time>
                  </span>
                </span>
                {searchMode === 'conversations' && hits.get(session.key) && (
                  <span className='session-library-row-snippet'>
                    {highlighted(hits.get(session.key)!, searchQuery)}
                  </span>
                )}
              </button>
            ))}
          </div>

          {resultCount > pageSize && (
            <div className='session-library-pagination'>
              <button
                disabled={page === 0}
                onClick={() => {
                  setPage(current => Math.max(0, current - 1))
                  setResult(undefined)
                }}
                type='button'
              >
                Previous
              </button>
              <span>Page {page + 1}</span>
              <button
                disabled={(page + 1) * pageSize >= resultCount}
                onClick={() => {
                  setPage(current => current + 1)
                  setResult(undefined)
                }}
                type='button'
              >
                Next
              </button>
            </div>
          )}
          <footer className='session-library-keybar'>
            <span>
              <kbd>↑</kbd>
              <kbd>↓</kbd> select
            </span>
            <span>
              <kbd>Enter</kbd> open
            </span>
            <span>
              <kbd>/</kbd> search
            </span>
            <span>
              <kbd>Esc</kbd> clear
            </span>
          </footer>
        </section>

        <article className='session-library-reader' aria-label='Read-only conversation'>
          <header className='session-library-reader-header'>
            <button
              aria-label='Back to results'
              className='session-library-mobile-only'
              onClick={() => setKey('')}
              type='button'
            >
              ←
            </button>
            {selected
              ? (
                <div className='session-library-reader-copy'>
                  <div className='session-library-reader-title'>
                    <h2>{selected.name}</h2>
                    <span>Read-only</span>
                  </div>
                  <div className='session-library-reader-meta'>
                    <span>{folderLabel(selected.cwd)}</span>
                    <span className='session-library-reader-path'>{selected.cwd}</span>
                    <span>
                      {timestampPart(selected.startedAt)} → {timestampPart(selected.updatedAt)}
                    </span>
                  </div>
                </div>
              )
              : <span>Select a session to read</span>}
          </header>
          {messages && key
            ? (
              <Conversation
                readOnly
                key={key}
                messages={messages}
                liveMessages={[]}
                activity={null}
                conversationView={conversationPreferences.conversationView}
                reasoningView={conversationPreferences.reasoningView}
                turnView={conversationPreferences.turnView}
                pendingSteering={[]}
                requestDurations={emptyNumberMap}
                scrollToBottomRequest={0}
                toolDurations={emptyStringMap}
                toolExecutions={[]}
                onError={cause => setError(String(cause))}
              />
            )
            : key && !error
            ? <p className='session-library-reader-empty'>Loading conversation…</p>
            : null}
          <footer className='session-library-readonly-note'>
            Saved conversation · No Pi process was started
          </footer>
        </article>
      </div>
    </main>
  )
}
