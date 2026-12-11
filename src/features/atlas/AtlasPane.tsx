import { useCallback, useEffect, useRef, useState } from 'react'
import type { AtlasStatus } from '../../../shared/atlas.ts'
import type { JsonObject } from '../../../shared/types.ts'
import { getAtlasFile, getAtlasStatus, runPrompt } from '../../api.ts'
import {
  atlasAskModel,
  atlasFailure,
  atlasFrameSandbox,
  atlasReply,
  atlasSamplePrompt,
  buildAtlasDocument,
  parseAtlasFrameMessage,
  type AtlasHostReply,
} from './atlas-document.ts'
import { ATLAS_STORAGE_KEY, readAtlasStorage, writeAtlasStorage } from './atlas-storage.ts'
import { AtlasMappingForm } from './AtlasMappingForm.tsx'
import type { AtlasModelChoice } from './atlas-mapping.ts'

/** Status checks while the tab is visible: two `stat` calls each, so a rebuild shows within seconds. */
const statusIntervalMs = 5_000
/** Upstream's artifact host rate-limits questions; two at once keeps Ask from piling up Pi processes. */
const maxConcurrentQuestions = 2

interface LoadedPage {
  document: string
  mtimeMs: number
}

/**
 * The workspace's Atlas map in the viewer pane. It stays mounted while its tab is open, so the map keeps its open
 * boxes when the reader switches tabs; status checks run only while it is visible.
 */
export function AtlasPane({ askSessionId, models, onStartMapping, visible, workspacePath }: {
  /** A live session whose isolated prompts answer in-page questions; absent disables Ask. */
  askSessionId?: string
  /** The selected session's available models, suggested for a mapping run. */
  models: readonly JsonObject[]
  /** Starts a new session in this workspace with the model, running `/atlas`; resolves true once started. */
  onStartMapping: (model: AtlasModelChoice) => Promise<boolean>
  visible: boolean
  workspacePath: string
}) {
  const [updating, setUpdating] = useState(false)
  const [status, setStatus] = useState<AtlasStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [page, setPage] = useState<LoadedPage | null>(null)
  const [pageError, setPageError] = useState<string | null>(null)
  const [loadingPage, setLoadingPage] = useState(false)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const askSessionRef = useRef(askSessionId)
  askSessionRef.current = askSessionId
  const questionsRef = useRef(0)

  const checkStatus = useCallback(
    async (cause: 'atlas:open' | 'atlas:poll', signal?: AbortSignal) => {
      try {
        setStatus(await getAtlasStatus(workspacePath, cause, signal))
        setStatusError(null)
      } catch (error) {
        if (!signal?.aborted) setStatusError(error instanceof Error ? error.message : String(error))
      }
    },
    [workspacePath],
  )

  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    void checkStatus('atlas:open', controller.signal)
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void checkStatus('atlas:poll', controller.signal)
    }, statusIntervalMs)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [checkStatus, visible])

  const loadPage = useCallback(async () => {
    setLoadingPage(true)
    try {
      const [html, current] = await Promise.all([
        getAtlasFile(workspacePath, 'atlas.html'),
        getAtlasStatus(workspacePath, 'atlas:open'),
      ])
      const storage = readAtlasStorage(
        window.localStorage.getItem(ATLAS_STORAGE_KEY),
        workspacePath,
      )
      setPage({
        document: buildAtlasDocument(html, storage, window.location.origin),
        mtimeMs: current.page?.mtimeMs ?? 0,
      })
      setStatus(current)
      setPageError(null)
    } catch (error) {
      setPageError(error instanceof Error ? error.message : String(error))
    } finally {
      setLoadingPage(false)
    }
  }, [workspacePath])

  // The first built page loads by itself; a later rebuild waits for the reader's Reload.
  const hasPage = status?.page != null
  useEffect(() => {
    if (hasPage && page === null && !loadingPage && pageError === null) void loadPage()
  }, [hasPage, loadPage, loadingPage, page, pageError])

  useEffect(() => {
    const reply = (message: AtlasHostReply): void => {
      frameRef.current?.contentWindow?.postMessage(message, '*')
    }
    const onMessage = (event: MessageEvent): void => {
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) return
      const message = parseAtlasFrameMessage(event.data)
      if (!message) return
      if (message.type === 'storage') {
        window.localStorage.setItem(
          ATLAS_STORAGE_KEY,
          writeAtlasStorage(
            window.localStorage.getItem(ATLAS_STORAGE_KEY),
            workspacePath,
            message.key,
            message.value,
          ),
        )
        return
      }
      if (message.type === 'file') {
        getAtlasFile(workspacePath, message.name)
          .then((text) => reply(atlasReply(message.id, text)))
          .catch((error: unknown) => reply(atlasFailure(message.id, String(error))))
        return
      }
      const sessionId = askSessionRef.current
      if (!sessionId) {
        reply(atlasFailure(message.id, 'No running session to answer with.', 'not_granted'))
        return
      }
      if (questionsRef.current >= maxConcurrentQuestions) {
        reply(atlasFailure(message.id, 'Too many questions at once.', 'rate_limited'))
        return
      }
      questionsRef.current++
      runPrompt(sessionId, {
        prompt: atlasSamplePrompt(message.messages),
        model: atlasAskModel,
        thinkingLevel: 'off',
        includeContextFiles: false,
      })
        .then((text) => reply(atlasReply(message.id, text)))
        .catch((error: unknown) => reply(atlasFailure(message.id, String(error))))
        .finally(() => {
          questionsRef.current--
        })
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [workspacePath])

  const rebuilt = page !== null && status?.page != null && status.page.mtimeMs !== page.mtimeMs

  return (
    <div className='atlas-pane'>
      <div className='file-content-header atlas-header'>
        <span>
          Atlas
          {page && <small>Built {formatBuiltAt(page.mtimeMs)}</small>}
        </span>
        <div className='atlas-header-actions'>
          {rebuilt && <span className='atlas-updated'>Map updated</span>}
          {page && !updating && (
            <button
              onClick={() => setUpdating(true)}
              title='Reread the code in a new session and update the groups'
              type='button'
            >
              Update map
            </button>
          )}
          {page && (
            <button
              className={rebuilt ? 'primary' : undefined}
              disabled={loadingPage}
              onClick={() => void loadPage()}
              title='Load the latest build of the map'
              type='button'
            >
              Reload
            </button>
          )}
        </div>
      </div>
      {page && updating && (
        <AtlasMappingForm
          layout='strip'
          mode='update'
          models={models}
          onCancel={() => setUpdating(false)}
          onStart={(model) =>
            onStartMapping(model).then((started) => {
              if (started) setUpdating(false)
              return started
            })}
        />
      )}
      {page
        ? (
          <iframe
            allow='clipboard-write'
            className='file-content-iframe atlas-frame'
            ref={frameRef}
            referrerPolicy='no-referrer'
            sandbox={atlasFrameSandbox}
            srcDoc={page.document}
            title='Atlas map'
          />
        )
        : pageError ?? statusError
        ? (
          <p className='file-content-status'>
            {pageError ?? statusError}
            <button
              className='file-open-external'
              onClick={() => {
                setPageError(null)
                void checkStatus('atlas:open')
              }}
              type='button'
            >
              Retry
            </button>
          </p>
        )
        : status === null || loadingPage
        ? <p className='file-content-status'>Loading Atlas…</p>
        : (
          <AtlasMappingForm
            layout='panel'
            mode={status.model ? 'update' : 'initialize'}
            models={models}
            onStart={onStartMapping}
          />
        )}
    </div>
  )
}

function formatBuiltAt(mtimeMs: number): string {
  return new Date(mtimeMs).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
}

/** Folded-map glyph for the Atlas tab. */
export function AtlasIcon() {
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
      <path d='M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20z' />
      <path d='M9 4v13.5' />
      <path d='M15 6.5V20' />
    </svg>
  )
}
