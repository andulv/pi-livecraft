import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, relative } from 'node:path'
import type {
  PiCompactionPrompt,
  PiCompactionPromptsReport,
} from '../shared/pi-compaction-prompts.ts'
import { resolvePiLauncher } from './pi-launcher.ts'

const piPackage = '@earendil-works/pi-coding-agent'
/** Bounds the scan; Pi's bundle is about 10 MB across ~80 chunks. */
const maxScannedBytes = 64 * 1024 * 1024

const wanted: Omit<PiCompactionPrompt, 'text' | 'error'>[] = [
  { id: 'system', label: 'System prompt', name: 'SUMMARIZATION_SYSTEM_PROMPT' },
  { id: 'first', label: 'First summary', name: 'SUMMARIZATION_PROMPT' },
  { id: 'update', label: 'Update summary', name: 'UPDATE_SUMMARIZATION_PROMPT' },
  { id: 'turnPrefix', label: 'Split-turn prefix', name: 'TURN_PREFIX_SUMMARIZATION_PROMPT' },
]

/**
 * Reads Pi's compaction instruction constants from the Pi installation Livecraft launches.
 * These are private to Pi, so this is a best-effort, display-only read: it never evaluates code,
 * resolves only `${CONSTANT}` interpolations, and reports a reason instead of guessing.
 */
export function readPiCompactionPrompts(
  env: NodeJS.ProcessEnv = process.env,
): PiCompactionPromptsReport {
  let entry: string
  let packageRoot: string
  let version: string | undefined
  try {
    entry = piEntryPath(env)
    ;({ packageRoot, version } = locatePackage(entry))
  } catch (error) {
    return { sources: [], prompts: [], error: errorMessage(error) }
  }
  const files = candidateFiles(entry, packageRoot)
  const constants = new Map<string, { text: string; file: string }>()
  let scanned = 0
  for (const file of files) {
    let source: string
    try {
      const size = statSync(file).size
      if (scanned + size > maxScannedBytes) break
      scanned += size
      source = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (!source.includes('SUMMARIZATION')) continue
    for (const [name, text] of templateConstants(source)) {
      if (!constants.has(name)) constants.set(name, { text, file })
    }
  }
  const sources = new Set<string>()
  const prompts = wanted.map((prompt): PiCompactionPrompt => {
    const found = constants.get(prompt.name)
    if (!found) return { ...prompt, error: `${prompt.name} was not found in the installed Pi code` }
    sources.add(relative(packageRoot, found.file))
    const resolved = resolveInterpolations(found.text, constants)
    return 'error' in resolved
      ? { ...prompt, error: resolved.error }
      : { ...prompt, text: resolved.text }
  })
  return {
    ...(version ? { version } : {}),
    packageRoot,
    sources: [...sources],
    prompts,
    ...(prompts.every((prompt) => prompt.error)
      ? { error: 'None of Pi’s compaction instructions could be read from this installation' }
      : {}),
  }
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

/** The bundle Pi runs first, then its unbundled compaction modules as a fallback. */
function candidateFiles(entry: string, packageRoot: string): string[] {
  const directories = [
    dirname(entry),
    join(dirname(entry), 'chunks'),
    join(packageRoot, 'dist', 'core', 'compaction'),
  ]
  return directories.flatMap((directory) => {
    try {
      return readdirSync(directory)
        .filter((name) => name.endsWith('.js'))
        .sort()
        .map((name) => join(directory, name))
    } catch {
      return []
    }
  })
}

/** Finds `NAME = \`…\`` template literals for upper-case constant names, keeping `${…}` raw. */
export function templateConstants(source: string): Map<string, string> {
  const constants = new Map<string, string>()
  const declaration = /(?:^|[\s,;{}(])([A-Z][A-Z0-9_]{2,})\s*=\s*`/g
  for (const match of source.matchAll(declaration)) {
    const start = match.index + match[0].length
    const text = templateBody(source, start)
    if (text !== undefined && !constants.has(match[1]!)) constants.set(match[1]!, text)
  }
  return constants
}

/** Reads a template literal body up to its closing backtick, or undefined when malformed. */
function templateBody(source: string, start: number): string | undefined {
  let text = ''
  for (let index = start; index < source.length; index += 1) {
    const character = source[index]!
    if (character === '\\') {
      const next = source[index + 1]
      if (next === undefined) return undefined
      text += next === 'n' ? '\n' : next === 't' ? '\t' : next
      index += 1
      continue
    }
    if (character === '`') return text
    if (character === '$' && source[index + 1] === '{') {
      const end = source.indexOf('}', index)
      if (end < 0) return undefined
      text += source.slice(index, end + 1)
      index = end
      continue
    }
    text += character
  }
  return undefined
}

function resolveInterpolations(
  text: string,
  constants: Map<string, { text: string }>,
  depth = 0,
): { text: string } | { error: string } {
  if (depth > 4) return { error: 'Interpolations nest too deeply' }
  let failure: string | undefined
  const resolved = text.replace(/\$\{([^}]*)\}/g, (raw, expression: string) => {
    const name = expression.trim()
    const inner = /^[A-Z][A-Z0-9_]+$/.test(name) ? constants.get(name) : undefined
    if (!inner) {
      failure ??= `Contains a runtime value (${raw}) that cannot be shown`
      return raw
    }
    const nested = resolveInterpolations(inner.text, constants, depth + 1)
    if ('error' in nested) {
      failure ??= nested.error
      return raw
    }
    return nested.text
  })
  return failure ? { error: failure } : { text: resolved }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
