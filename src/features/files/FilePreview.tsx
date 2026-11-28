import { lazy, Suspense, useMemo, type CSSProperties } from 'react'
import { getWorkspaceSitePreviewUrl, openWorkspaceFile } from '../../api.ts'
import { CsvTable } from '../conversation/CsvTable.tsx'
import { parseCsvPreview, type CsvPreviewLimits } from '../conversation/csv-preview.ts'
import type { CodeLanguage, RawMediaPreviewKind } from '../../../shared/file-preview.ts'

/**
 * Wider bounds than the conversation card uses: the pane owns the whole file and
 * scrolls its own table, so it can afford a longer parse.
 */
const filePaneCsvLimits: CsvPreviewLimits = {
  maxCellCharacters: 400,
  maxColumns: 40,
  maxRows: 300,
  maxScanCharacters: 262_144,
  maxSourceCharacters: 20_000,
}

const LazyCodeHighlighter = lazy(() => import('../conversation/CodeHighlighter'))

const codeLineNumberStyle: CSSProperties = {
  minWidth: '2.5em',
  paddingRight: '1em',
  textAlign: 'right',
  userSelect: 'none',
  opacity: 0.5,
}

/**
 * Read-only highlighted source. Callers keep the plain text area for content
 * above the shared highlight budget, so this stays one Prism pass at most.
 */
export function CodeFilePreview({ content, language }: {
  content: string
  language: CodeLanguage
}) {
  return (
    <div className='file-content-code'>
      <Suspense fallback={<pre className='file-content-code-plain'>{content}</pre>}>
        <LazyCodeHighlighter
          className='file-content-code-syntax'
          customStyle={{ background: 'transparent', margin: 0, padding: '13px 10px' }}
          language={language}
          lineNumberStyle={codeLineNumberStyle}
          PreTag='div'
          showLineNumbers
          wrapLongLines
        >
          {content}
        </LazyCodeHighlighter>
      </Suspense>
    </div>
  )
}

/** Tabular view of a CSV file; the pane keeps the source text in the raw mode. */
export function CsvFilePreview({ content, path }: { content: string; path: string }) {
  const preview = useMemo(
    () => parseCsvPreview(content, { limits: filePaneCsvLimits }),
    [content],
  )
  const filename = path.split(/[\\/]/).at(-1) ?? path
  return (
    <div aria-label={`${filename} table`} className='file-content-csv'>
      <CsvTable preview={preview} />
    </div>
  )
}

/** Renders the active file's blob URL; the pane owns fetching and URL lifetime. */
export function MediaFilePreview({
  kind,
  path,
  url,
}: {
  kind: RawMediaPreviewKind
  path: string
  url: string
}) {
  const filename = path.split(/[\\/]/).at(-1) ?? path
  return (
    <div aria-label={`${filename} ${kind} preview`} className={`file-content-media ${kind}`}>
      {kind === 'image'
        ? <img alt={filename} src={url} />
        : kind === 'audio'
        // Native controls keep seeking possible because the blob is complete in
        // memory; an unsupported codec shows the element's own error state.
        ? (
          <audio
            aria-label={`${filename} audio player`}
            controls
            preload='metadata'
            src={url}
          />
        )
        : kind === 'video'
        ? (
          <video
            aria-label={`${filename} video player`}
            controls
            preload='metadata'
            src={url}
          />
        )
        : (
          <iframe
            referrerPolicy='no-referrer'
            sandbox=''
            src={url}
            title={`${filename} preview`}
          />
        )}
    </div>
  )
}

/**
 * Restrictive CSP prepended to previewed HTML and SVG. The iframe's empty
 * sandbox is the hard boundary (opaque origin, no scripts); this additionally
 * blocks network requests and forms.
 */
const markupPreviewPolicy =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; '
  + 'img-src data: blob:; font-src data:; style-src \'unsafe-inline\'; '
  + 'form-action \'none\'; base-uri \'none\'">'

/**
 * Renders previewed HTML or SVG text in a sandboxed document with an opaque
 * origin: no scripts, forms, popups, navigation, or network requests. The zoom
 * level is injected as a `:root` rule — the parent cannot script into the
 * sandboxed frame, but it builds the document, so zooming needs no access.
 */
export function SandboxedMarkupPreview({ content, path, zoomPercent }: {
  content: string
  path: string
  zoomPercent: number
}) {
  const filename = path.split(/[\\/]/).at(-1) ?? path
  return (
    <iframe
      className='file-content-iframe'
      referrerPolicy='no-referrer'
      sandbox=''
      srcDoc={`<!doctype html><head>${markupPreviewPolicy}`
        + `<style>:root{zoom:${zoomPercent / 100}}</style></head>${content}`}
      title={`${filename} preview`}
    />
  )
}

/**
 * Loads a workspace HTML document and its local assets through the backend site
 * route. The iframe deliberately has an opaque origin: scripts can make the
 * mockup interactive, but cannot read the parent app or its local-storage data.
 */
export function LocalSitePreview({
  path,
  revision,
  siteToken,
  zoomPercent,
}: {
  path: string
  revision: number
  siteToken: string
  zoomPercent: number
}) {
  const filename = path.split(/[\\/]/).at(-1) ?? path
  return (
    <iframe
      className='file-content-iframe'
      referrerPolicy='no-referrer'
      sandbox='allow-scripts'
      src={getWorkspaceSitePreviewUrl(siteToken, path, zoomPercent, revision)}
      title={`${filename} preview`}
    />
  )
}

/** A preview failure with the existing open-in-default-application action. */
export function FilePreviewError({
  message,
  path,
  workspacePath,
}: {
  message: string
  path: string
  workspacePath: string
}) {
  return (
    <p className='file-content-status error' role='alert'>
      {message}
      <button
        className='file-open-external'
        onClick={() => void openWorkspaceFile(workspacePath, path)}
        type='button'
      >
        Open externally
      </button>
    </p>
  )
}
