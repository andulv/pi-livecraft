import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { type AtlasFileName, type AtlasStatus, isAtlasFileName } from '../../../shared/atlas.ts'

/**
 * Reads a workspace's generated Atlas files for the viewer tab. The build itself runs in Pi (the Atlas extension's
 * skill and turn hook); this module only reads `<workspace>/.atlas/`, by allow-listed name, so no request path can
 * reach another file.
 */

/** Upstream caps `source.json` at 3 MB and `diffs.json` at 3 MB of diff text; JSON escaping adds some. */
const maxAtlasFileBytes = 16 * 1024 * 1024

export class AtlasFileError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

const isMissing = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
  || (error as NodeJS.ErrnoException | undefined)?.code === 'ENOTDIR'

/** Two `stat` calls; `workspacePath` must already be a resolved working directory. */
export async function readAtlasStatus(workspacePath: string): Promise<AtlasStatus> {
  const folder = join(workspacePath, '.atlas')
  const [model, page] = await Promise.allSettled([
    stat(join(folder, 'model.json')),
    stat(join(folder, 'atlas.html')),
  ])
  for (const result of [model, page]) {
    if (result.status === 'rejected' && !isMissing(result.reason)) throw result.reason
  }
  return {
    model: model.status === 'fulfilled' && model.value.isFile(),
    page: page.status === 'fulfilled' && page.value.isFile()
      ? { mtimeMs: page.value.mtimeMs, size: page.value.size }
      : null,
  }
}

/** One bounded read of an allow-listed generated file. */
export async function readAtlasFile(
  workspacePath: string,
  name: unknown,
): Promise<{ name: AtlasFileName; text: string }> {
  if (!isAtlasFileName(name)) throw new AtlasFileError('Unknown Atlas file', 400)
  const path = join(workspacePath, '.atlas', name)
  let size: number
  try {
    const file = await stat(path)
    if (!file.isFile()) throw new AtlasFileError(`${name} is not a file`, 404)
    size = file.size
  } catch (error) {
    if (isMissing(error)) throw new AtlasFileError(`No ${name} in this workspace's atlas`, 404)
    throw error
  }
  if (size > maxAtlasFileBytes) throw new AtlasFileError(`${name} is larger than 16 MiB`, 413)
  return { name, text: await readFile(path, 'utf8') }
}

export function atlasContentType(name: AtlasFileName): string {
  return name === 'atlas.html' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8'
}
