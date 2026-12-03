import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  maxCatalogWorkspaces,
  type PiExtensionCatalogGroup,
} from '../../../shared/pi-extension-catalog.ts'
import { persistentExtensionPaths } from '../../pi-extension-paths.ts'
import { resolvePiInstallation } from '../../pi-installation.ts'
import { measureOperation } from '../diagnostics/operations.ts'

const run = promisify(execFile)
const worker = fileURLToPath(new URL('./catalog-worker.ts', import.meta.url))

export function catalogWorkspacePaths(input: unknown): string[] | undefined {
  if (!Array.isArray(input) || input.length > maxCatalogWorkspaces) return undefined
  if (
    !input.every((path) =>
      typeof path === 'string' && path.length <= 1024 && !path.includes('\0') && isAbsolute(path)
    )
  ) {
    return undefined
  }
  return [...new Set(input)].sort()
}

const inflight = new Map<string, Promise<PiExtensionCatalogGroup[]>>()

/** One bounded offline SDK resolver run for concurrent reads of the same workspace set. */
export function readExtensionCatalog(workspaces: string[]): Promise<PiExtensionCatalogGroup[]> {
  const key = JSON.stringify(workspaces)
  const running = inflight.get(key)
  if (running) return running
  const pending = load(workspaces).finally(() => inflight.delete(key))
  inflight.set(key, pending)
  return pending
}

async function load(workspaces: string[]): Promise<PiExtensionCatalogGroup[]> {
  const bundled: PiExtensionCatalogGroup = {
    kind: 'livecraft',
    extensions: persistentExtensionPaths.map((path) => ({
      path,
      source: 'Bundled with Livecraft',
      origin: 'top-level',
      enabled: true,
    })),
  }
  try {
    const { stdout } = await measureOperation('extension-catalog', 'resolve', async () => {
      const { packageRoot } = resolvePiInstallation()
      return run(process.execPath, [worker, packageRoot, ...workspaces], {
        env: { ...process.env, PI_OFFLINE: '1' },
        timeout: 15_000,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      })
    })
    return [bundled, ...JSON.parse(stdout) as PiExtensionCatalogGroup[]]
  } catch {
    // The SDK or settings may be malformed. Never forward subprocess stderr or raw configuration.
    return [bundled, {
      kind: 'user',
      extensions: [],
      error: 'Could not resolve installed extensions from the configured Pi SDK. Refresh to retry.',
    }]
  }
}
