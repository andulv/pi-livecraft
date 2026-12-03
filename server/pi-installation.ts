import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { resolvePiLauncher } from './pi-launcher.ts'

const piPackage = '@earendil-works/pi-coding-agent'

export function resolvePiInstallation(
  env: NodeJS.ProcessEnv = process.env,
): { entry: string; packageRoot: string; version?: string } {
  const entry = piEntryPath(env)
  return { entry, ...locatePackage(entry) }
}

/** The file Livecraft actually runs as `pi`, resolved through symlinks. */
function piEntryPath(env: NodeJS.ProcessEnv): string {
  const launcher = resolvePiLauncher(process.platform, env)
  const command = launcher.argsPrefix[0] ?? launcher.command
  if (isAbsolute(command)) return realpathSync(command)
  const path = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? ''
  for (const directory of path.split(delimiter)) {
    if (!directory) continue
    const candidate = join(directory, command)
    if (existsSync(candidate)) return realpathSync(candidate)
  }
  throw new Error(`Cannot find the \`${command}\` command on PATH`)
}

function locatePackage(entry: string): { packageRoot: string; version?: string } {
  let directory = dirname(entry)
  for (let depth = 0; depth < 8; depth += 1) {
    const manifest = join(directory, 'package.json')
    if (existsSync(manifest)) {
      const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as {
        name?: unknown
        version?: unknown
      }
      if (parsed.name === piPackage) {
        return {
          packageRoot: directory,
          ...(typeof parsed.version === 'string' ? { version: parsed.version } : {}),
        }
      }
    }
    const parent = dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  throw new Error(`\`${entry}\` is not inside an installed ${piPackage} package`)
}
