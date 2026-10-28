import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { measureOperation } from '../diagnostics/operations.ts'
import { resolveWorkspaceFilePath, WorkspaceFileError } from '../../workspace-file.ts'
import type { RenderedDiagram } from '../../../shared/types.ts'

/** A render failed for a reason the viewer should show verbatim. */
export class DiagramRenderError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

/** Renders one resolved `.reladraw` file to standalone SVG text. */
export type ReladrawRenderer = (path: string) => Promise<string>

const maxDiagramSvgBytes = 2 * 1024 * 1024
const reladrawTimeoutMs = 10_000
/** Bounded so a long session browsing many diagrams cannot grow it without end. */
const maxCachedDiagrams = 32

interface CachedDiagram {
  mtimeMs: number
  size: number
  svg: string
}

/** Rendered SVG per resolved path, insertion-ordered for least-recently-used eviction. */
const diagramCache = new Map<string, CachedDiagram>()
const diagramInFlight = new Map<string, Promise<RenderedDiagram>>()

/**
 * Renders a workspace `.reladraw` file to SVG. The file must live inside the
 * working directory; a file whose size and mtime are unchanged returns the
 * cached SVG without spawning, and concurrent requests for one path share a
 * single render. `render` is the spawn seam the focused tests replace.
 */
export async function renderWorkspaceDiagram(
  workspacePath: string,
  requestedPath: string,
  render: ReladrawRenderer = runReladraw,
): Promise<RenderedDiagram> {
  const path = await resolveWorkspaceFilePath(workspacePath, requestedPath)
  if (!path.toLowerCase().endsWith('.reladraw'))
    throw new WorkspaceFileError('Preview is not available for this file type', 415)

  const file = await stat(path)
  const cached = diagramCache.get(path)
  if (cached && cached.mtimeMs === file.mtimeMs && cached.size === file.size) {
    // Re-insert so the diagrams still being viewed survive eviction.
    diagramCache.delete(path)
    diagramCache.set(path, cached)
    return { path, svg: cached.svg }
  }

  const inFlight = diagramInFlight.get(path)
  // A request joining an in-flight render may have stat'ed a marginally newer
  // file; it still shares that render, exactly like concurrent Git runs.
  if (inFlight) return inFlight

  const rendering = measureOperation('diagram', 'reladraw', () => render(path))
    .then((svg): RenderedDiagram => {
      diagramCache.set(path, { mtimeMs: file.mtimeMs, size: file.size, svg })
      while (diagramCache.size > maxCachedDiagrams) {
        diagramCache.delete(diagramCache.keys().next().value as string)
      }
      return { path, svg }
    })
    .finally(() => {
      diagramInFlight.delete(path)
    })
  diagramInFlight.set(path, rendering)
  return rendering
}

/**
 * Runs the `reladraw` CLI. The diagram's directory is the working directory so
 * a quoted icon path resolves against the file that names it; the CLI may read
 * those `.svg` files, which is the same workspace trust the requesting agent
 * already has. The emitted SVG is standalone text with no scripts and is only
 * ever displayed inside the viewer's sandboxed frame.
 */
function runReladraw(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('reladraw', [path, '-o', '-'], {
      cwd: dirname(path),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      settled = true
      child.kill()
      reject(new DiagramRenderError('Rendering the diagram took longer than 10 s', 504))
    }, reladrawTimeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk
      if (Buffer.byteLength(stdout, 'utf8') > maxDiagramSvgBytes) {
        settled = true
        child.kill()
        clearTimeout(timer)
        reject(new DiagramRenderError('The rendered diagram exceeds 2 MiB', 413))
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk
    })
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(
        error.code === 'ENOENT'
          ? new DiagramRenderError(
            'reladraw is not installed; install it with `npm install -g reladraw`',
            503,
          )
          : new DiagramRenderError(`reladraw could not be started: ${error.message}`, 500),
      )
    })
    child.once('close', (exitCode) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (exitCode === 0) resolve(stdout)
      else
        reject(
          new DiagramRenderError(
            stderr.trim() || 'reladraw failed without a diagnostic',
            422,
          ),
        )
    })
  })
}
