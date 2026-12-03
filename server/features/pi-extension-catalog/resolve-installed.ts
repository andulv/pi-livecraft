import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isObject } from '../../../shared/is-object.ts'
import type {
  PiExtensionCatalogGroup,
  PiInstalledExtension,
} from '../../../shared/pi-extension-catalog.ts'

interface PiResource {
  path: string
  enabled: boolean
  metadata: {
    source: string
    scope: string
    origin: 'top-level' | 'package'
    baseDir?: string
    packageRoot?: string
  }
}

interface PiCatalogSdk {
  getAgentDir(): string
  SettingsManager: {
    fromStorage(
      storage: { withLock(scope: string, read: (text: string | undefined) => unknown): void },
      options: { projectTrusted: boolean },
    ): { drainErrors(): unknown[] }
  }
  DefaultPackageManager: new(options: {
    cwd: string
    agentDir: string
    settingsManager: unknown
    builtinExtensions: string[]
    commandOutput: 'capture'
  }) => { resolve(onMissing: () => Promise<'skip'>): Promise<{ extensions: PiResource[] }> }
}

async function readSettings(path: string): Promise<string | undefined> {
  try {
    if ((await stat(path)).size > 1024 * 1024)
      throw new Error('Settings document exceeds the catalog limit.')
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isObject(error) && error.code === 'ENOENT') return undefined
    throw error
  }
}

/** Only the public SDK is imported. `resolve` never evaluates discovered extension files. */
export async function resolveInstalledExtensions(
  packageRoot: string,
  workspaces: readonly string[],
): Promise<PiExtensionCatalogGroup[]> {
  const manifest: unknown = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
  if (!isObject(manifest) || typeof manifest.main !== 'string')
    throw new Error('Pi SDK entry not found.')
  const sdk: PiCatalogSdk = await import(pathToFileURL(join(packageRoot, manifest.main)).href)
  const agentDir = sdk.getAgentDir()
  const global = await readSettings(join(agentDir, 'settings.json'))

  async function resolve(cwd: string, project: boolean): Promise<PiResource[]> {
    const local = project ? await readSettings(join(cwd, '.pi', 'settings.json')) : undefined
    // Feed Pi the same files through memory-only storage: no locks, migrations or writes on disk.
    const settingsManager = sdk.SettingsManager.fromStorage({
      withLock(scope, read) {
        read(scope === 'project' ? local : global)
      },
    }, { projectTrusted: project })
    if (settingsManager.drainErrors().length)
      throw new Error('Could not read Pi settings for this scope.')
    const packages = new sdk.DefaultPackageManager({
      cwd,
      agentDir,
      settingsManager,
      commandOutput: 'capture',
      builtinExtensions: ['mcp', 'llama.cpp', 'codemode', 'tool-search'],
    })
    return (await packages.resolve(async () => 'skip')).extensions
  }

  const personal = await resolve(agentDir, false)
  const groups: PiExtensionCatalogGroup[] = [
    {
      kind: 'builtin',
      extensions: personal.filter((item) => item.path.startsWith('builtin:')).map(publicExtension),
    },
    {
      kind: 'user',
      path: agentDir,
      extensions: personal.filter((item) => !item.path.startsWith('builtin:')).map(publicExtension),
    },
  ]
  const seen = new Set<string>()
  for (const input of workspaces) {
    try {
      const path = await realpath(input)
      if (seen.has(path)) continue
      seen.add(path)
      if (!(await stat(path)).isDirectory()) throw new Error('Workspace is not a directory.')
      const extensions = (await resolve(path, true))
        .filter(({ metadata }) => metadata.scope === 'project')
        .map(publicExtension)
      if (extensions.length) groups.push({ kind: 'project', path, extensions })
    } catch {
      groups.push({
        kind: 'project',
        path: input,
        extensions: [],
        error: 'Could not read this workspace’s installed extensions.',
      })
    }
  }
  return groups
}

function publicExtension({ path, enabled, metadata }: PiResource): PiInstalledExtension {
  // Package sources may be credential-bearing URLs. Use their kind and local install path instead.
  const baseDir = metadata.packageRoot ?? metadata.baseDir
  const source = path.startsWith('builtin:')
    ? 'Pi built-in'
    : metadata.origin !== 'package'
    ? 'Local extension'
    : metadata.source.startsWith('npm:')
    ? 'npm package'
    : metadata.source.startsWith('git:') || metadata.source.startsWith('https:')
    ? 'Git package'
    : 'Local package'
  return {
    path,
    enabled,
    source,
    origin: metadata.origin,
    ...(baseDir && isAbsolute(baseDir) ? { baseDir } : {}),
  }
}
