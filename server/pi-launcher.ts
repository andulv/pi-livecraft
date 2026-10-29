import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { findPackageJSON } from 'node:module'
import { delimiter, dirname, isAbsolute, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const piPackage = '@earendil-works/pi-coding-agent'
const piCommandOverride = 'PI_LIVECRAFT_PI_COMMAND'

export interface PiLauncherInvocation {
  command: string
  argsPrefix: string[]
}

interface PiPackageJson {
  bin?: { pi?: unknown }
}

/**
 * Resolves the executable for every Pi process Livecraft spawns.
 *
 * `PI_LIVECRAFT_PI_COMMAND` names another Pi executable on every platform, which is how an
 * alternate build — for example an ahead-of-time compiled one — replaces the npm-installed
 * `pi`. The value is used verbatim with no argument prefix because such builds are standalone
 * executables; on Windows it must therefore name the real binary (`pi-bolt.exe`), not a
 * `.cmd` shim. It is trusted input: the operator chooses it, and it is spawned without a shell.
 *
 * Without an override, Windows resolves Pi's package entry point behind npm's `pi.cmd` shim so
 * that RPC arguments never pass through `cmd.exe`.
 */
export function resolvePiLauncher(
  platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  pathDelimiter = delimiter,
): PiLauncherInvocation {
  const override = env[piCommandOverride]?.trim()
  if (override) return { command: override, argsPrefix: [] }
  if (platform !== 'win32') return { command: 'pi', argsPrefix: [] }

  const path = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1]
  if (!path) throw new Error('Cannot find pi.cmd because PATH is empty')

  for (const directory of path.split(pathDelimiter)) {
    if (!directory) continue
    const piCmdPath = resolve(directory, 'pi.cmd')
    if (!existsSync(piCmdPath)) continue

    try {
      const packageJsonPath = findPackageJSON(piPackage, pathToFileURL(piCmdPath))
      if (!packageJsonPath) continue
      const packageRoot = realpathSync(dirname(packageJsonPath))
      const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as PiPackageJson
      const bin = packageJson.bin?.pi
      if (typeof bin !== 'string' || !bin) continue

      const cliPath = realpathSync(resolve(packageRoot, bin))
      if (!isPathInside(packageRoot, cliPath)) continue
      return { command: process.execPath, argsPrefix: [cliPath] }
    } catch {
      continue
    }
  }

  throw new Error(`Cannot find ${piPackage} from a pi.cmd entry on PATH`)
}

function isPathInside(root: string, path: string): boolean {
  const pathFromRoot = relative(root, path)
  return Boolean(pathFromRoot) && pathFromRoot !== '..' && !pathFromRoot.startsWith('../')
    && !pathFromRoot.startsWith('..\\') && !isAbsolute(pathFromRoot)
}
