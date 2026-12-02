import { useEffect, useMemo, useRef, useState } from 'react'
import { libraryCatalog, libraryRead, librarySearch } from '../../api.ts'
import type { LibraryCatalog, LibraryResults } from '../../../shared/session-library.ts'
import type { ConversationMessage } from '../../../shared/types.ts'
import { Conversation } from '../conversation/Conversation.tsx'
import {
  conversationViewFromStorage,
  reasoningViewFromStorage,
  turnViewFromStorage,
} from '../conversation/message-display.ts'
const emptyNumberMap = new Map<number, number>()
const emptyStringMap = new Map<string, number>()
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
  const [catalog, setCatalog] = useState<LibraryCatalog>(),
    [refresh, setRefresh] = useState(0),
    [path, setPath] = useState(''),
    [folder, setFolder] = useState<string | null>(null),
    [filter, setFilter] = useState(''),
    [query, setQuery] = useState(''),
    [page, setPage] = useState(0),
    [result, setResult] = useState<LibraryResults>(),
    [key, setKey] = useState(''),
    [messages, setMessages] = useState<ConversationMessage[]>(),
    [error, setError] = useState('')
  const searchVersion = useRef(0)
  function clearSearch() {
    searchVersion.current++
    setResult(undefined)
    setQuery('')
    setPage(0)
    setError('')
  }
  useEffect(() => {
    let current = true
    document.title = 'Session library · Pi Livecraft'
    setCatalog(undefined)
    libraryCatalog(refresh ? 'library:refresh' : 'library:open')
      .then(c => {
        if (current) setCatalog(c)
      })
      .catch(e => {
        if (current) setError(String(e))
      })
    return () => {
      current = false
    }
  }, [refresh])
  useEffect(() => {
    let current = true
    setMessages(undefined)
    if (key)
      libraryRead(key)
        .then(m => {
          if (current) setMessages(m)
        })
        .catch(e => {
          if (current) setError(String(e))
        })
    return () => {
      current = false
    }
  }, [key])
  useEffect(() => {
    if (!query) return
    let active = true
    const v = ++searchVersion.current
    setResult(undefined)
    librarySearch(query, folder, page)
      .then(r => {
        if (active && v === searchVersion.current) setResult(r)
      })
      .catch(e => {
        if (active && v === searchVersion.current) setError(String(e))
      })
    return () => {
      active = false
    }
  }, [query, folder, page])
  const sessions = catalog?.sessions
  const folders = useMemo(() => {
    const m = new Map<string, number>()
    for (const s of sessions ?? []) m.set(s.cwd, (m.get(s.cwd) ?? 0) + 1)
    return [...m].sort(([a], [b]) => a.localeCompare(b))
  }, [sessions])
  const hits = new Map(result?.hits.map(h => [h.key, h.excerpt]))
  const rows = sessions?.filter(s =>
    (folder === null || s.cwd === folder)
    && (query ? hits.has(s.key) : s.name.toLowerCase().includes(filter.toLowerCase()))
  )
  const pageRows = query ? rows : rows?.slice(page * 50, (page + 1) * 50)
  const count = query ? result?.matched ?? 0 : rows?.length ?? 0
  const selected = sessions?.find(s => s.key === key)
  return (
    <main className={'session-library' + (key ? ' reading' : '')}>
      <header>
        <a href='/'>← Projects</a>
        <h1>Session library</h1>
        <button
          onClick={() => {
            clearSearch()
            setKey('')
            setRefresh(n => n + 1)
          }}
        >
          Refresh
        </button>
      </header>
      {error && <p role='alert'>{error}</p>}
      {!!catalog?.skipped && <p>{catalog.skipped} files or folders unavailable</p>}
      <div className='library-layout'>
        <nav aria-label='Session folders'>
          <input
            aria-label='Filter folder paths'
            placeholder='Filter folders'
            value={path}
            onChange={e => setPath(e.target.value)}
          />
          {[
            null,
            ...folders.filter(([f]) => f.toLowerCase().includes(path.toLowerCase())).map(([f]) =>
              f
            ),
          ]
            .map(f => (
              <button
                key={f ?? ':all'}
                aria-pressed={folder === f}
                title={f ?? 'All folders'}
                onClick={() => {
                  setFolder(f)
                  clearSearch()
                  setKey('')
                }}
              >
                {f ?? 'All folders'}{' '}
                <small>{f === null ? sessions?.length : folders.find(([p]) => p === f)?.[1]}</small>
              </button>
            ))}
        </nav>
        <section aria-label='Saved sessions'>
          <form
            onSubmit={e => {
              e.preventDefault()
              setPage(0)
              setQuery(filter)
            }}
          >
            <input
              aria-label='Filter session titles or search text'
              placeholder='Filter session titles'
              maxLength={512}
              value={filter}
              onChange={e => {
                clearSearch()
                setFilter(e.target.value)
              }}
            />
            <button disabled={!catalog || !filter.trim()}>Search conversations</button>
          </form>
          {result && result.searched < result.total && (
            <p>Searched {result.searched} of {result.total} sessions. Narrow by folder.</p>
          )}
          {!error && (!sessions
            ? 'Loading sessions…'
            : query && !result
            ? 'Searching conversations…'
            : !rows?.length
            ? result && result.searched < result.total
              ? 'No matches in the searched sessions.'
              : 'No matching sessions.'
            : '')}
          {pageRows?.map(s => (
            <button
              className='library-row'
              aria-pressed={key === s.key}
              key={s.key}
              onClick={() => {
                setError('')
                setKey(s.key)
              }}
            >
              <strong>{s.name}</strong>
              <small>
                {s.child ? `${s.child} · ` : ''}
                {s.cwd} · {new Date(s.updatedAt).toLocaleDateString()}
              </small>
              {hits.get(s.key) && <span>{hits.get(s.key)}</span>}
            </button>
          ))}
          {count > 50 && (
            <div>
              <button disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
              <button
                disabled={(page + 1) * 50 >= count}
                onClick={() => setPage(page + 1)}
              >
                Next
              </button>
            </div>
          )}
        </section>
        <article className='library-reader'>
          <header>
            {selected
              ? (
                <>
                  <button
                    onClick={() => {
                      setError('')
                      setKey('')
                    }}
                  >
                    Back to results
                  </button>
                  <strong>{selected.name}</strong> · Read-only
                </>
              )
              : 'Select a session to read'}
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
                onError={e => setError(String(e))}
              />
            )
            : key && !error
            ? 'Loading conversation…'
            : null}
        </article>
      </div>
    </main>
  )
}
