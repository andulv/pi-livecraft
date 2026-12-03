import type { ExtensionSettingGroup } from '../../../shared/extension-settings.ts'
import { isObject } from '../../../shared/is-object.ts'
import type {
  JsonObject,
  SessionEnvironmentPromptPart,
  SessionEnvironmentResource,
  SessionEnvironmentResourceOwner,
  SessionEnvironmentSnapshot,
  SessionEnvironmentTool,
  SessionEnvironmentToolDefinition,
  SessionEnvironmentToolExposure,
  SessionEnvironmentToolParam,
} from '../../../shared/types.ts'

export type ResourceInventoryKind = 'extension' | 'tool' | 'skill'

export interface ResourceInventoryItem {
  key: string
  kind: ResourceInventoryKind
  name: string
  path?: string
  owner: SessionEnvironmentResourceOwner
  description?: string
  source?: string
  scope?: string
  origin?: string
  baseDir?: string
  commands?: string[]
  tools?: string[]
  active?: boolean
  declared?: boolean
  exposure?: SessionEnvironmentToolExposure
  estimatedContextChars?: number
  params?: SessionEnvironmentToolParam[]
  definition?: SessionEnvironmentToolDefinition
}

const ownerRank: readonly SessionEnvironmentResourceOwner[] = [
  'livecraft',
  'pi',
  'project',
  'external',
  'sdk',
]

const coreToolNames = new Set([
  'read',
  'bash',
  'powershell',
  'edit',
  'write',
  'grep',
  'find',
  'ls',
])

/**
 * Builds one row per runtime resource while preserving the relationship between an
 * extension, its commands, and its tools. The same extension can arrive from command,
 * tool, and explicit CLI metadata; all three sources merge under its canonical path.
 */
export function buildResourceInventory(
  environment: SessionEnvironmentSnapshot | null,
  commands: readonly JsonObject[],
): ResourceInventoryItem[] {
  const items = new Map<string, ResourceInventoryItem>()
  const merge = (item: ResourceInventoryItem): void => {
    const existing = items.get(item.key)
    if (!existing) {
      items.set(item.key, item)
      return
    }
    existing.path ??= item.path
    existing.description ??= item.description
    existing.source ??= item.source
    existing.scope ??= item.scope
    existing.origin ??= item.origin
    existing.baseDir ??= item.baseDir
    existing.active ??= item.active
    existing.declared ??= item.declared
    existing.exposure ??= item.exposure
    existing.estimatedContextChars ??= item.estimatedContextChars
    existing.params ??= item.params
    existing.definition ??= item.definition
    existing.commands = mergeNames(existing.commands, item.commands)
    existing.tools = mergeNames(existing.tools, item.tools)
  }

  for (const resource of environment?.resources ?? []) {
    const item = fromResource(resource)
    if (item) merge(item)
  }

  for (const skill of environment?.skills ?? []) {
    merge({
      key: `skill:${skill.path}`,
      kind: 'skill',
      name: skill.name,
      path: skill.path,
      owner: skill.owner ?? inferOwner(skill.path, skill.scope),
      description: skill.description,
      source: skill.source,
      scope: skill.scope,
      origin: skill.origin,
      baseDir: skill.baseDir,
      active: skill.active,
    })
  }

  for (const raw of commands) {
    const command = readCommand(raw)
    if (!command?.path) continue
    const owner = inferOwner(command.path, command.scope)
    if (command.source === 'extension') {
      merge({
        key: `extension:${command.path}`,
        kind: 'extension',
        name: resourceNameOf(command.path),
        path: command.path,
        owner,
        source: command.resourceSource,
        scope: command.scope,
        origin: command.origin,
        baseDir: command.baseDir,
        commands: [command.name],
      })
    } else if (command.source === 'skill') {
      merge({
        key: `skill:${command.path}`,
        kind: 'skill',
        name: command.name,
        path: command.path,
        owner,
        description: command.description,
        source: command.resourceSource,
        scope: command.scope,
        origin: command.origin,
        baseDir: command.baseDir,
      })
    }
  }

  for (const tool of environment?.tools ?? []) {
    merge(toolItem(tool))
    const extension = extensionForTool(tool)
    if (extension) merge(extension)
  }

  // The snapshot already carries prompt-part sizes; no need to scan the full prompt.
  for (const part of environment?.systemPrompt?.parts ?? []) {
    const path = extensionToolPromptPath(part)
    const item = path ? items.get(`extension:${path}`) : undefined
    if (item && part.chars > 0) {
      item.estimatedContextChars = (item.estimatedContextChars ?? 0) + part.chars
    }
  }
  for (const item of items.values()) {
    if (item.kind !== 'extension') continue
    let chars = item.estimatedContextChars ?? 0
    for (const name of new Set(item.tools)) {
      const tool = items.get(`tool:${name}`)
      if (tool && isDeclaredTool(tool)) chars += tool.estimatedContextChars ?? 0
    }
    if (chars > 0) item.estimatedContextChars = chars
  }

  return [...items.values()].sort(compareInventoryItems)
}

/** Older or startup reports lack loadout metadata; fall back to the active set. */
export function isDeclaredTool(
  tool: Pick<ResourceInventoryItem, 'active' | 'exposure' | 'declared'>,
): boolean {
  return tool.exposure !== 'hidden' && (tool.declared ?? tool.active === true)
}

/** Canonical owner path for attributed tool text, whether or not a preview is available. */
export function extensionToolPromptPath(
  part: Pick<SessionEnvironmentPromptPart, 'kind' | 'source' | 'ownerPath'>,
): string | undefined {
  return part.source === 'extension' && (part.kind === 'guidelines' || part.kind === 'snippets')
    ? part.ownerPath
    : undefined
}

/** Finds the unique published settings group that owns one runtime extension. */
export function findExtensionSettingGroup(
  item: ResourceInventoryItem,
  groups: readonly ExtensionSettingGroup[],
): ExtensionSettingGroup | undefined {
  if (item.kind !== 'extension' || groups.length === 0) return undefined
  if (item.path) {
    const path = normalizePath(item.path)
    const byPath = groups.filter((group) =>
      group.sourcePath && normalizePath(group.sourcePath) === path
    )
    if (byPath.length === 1) return byPath[0]
  }
  const identities = extensionIdentityAliases(item)
  const matches = groups.filter((group) =>
    settingGroupAliases(group.name).some((alias) => identities.has(alias))
  )
  return matches.length === 1 ? matches[0] : undefined
}

function extensionIdentityAliases(item: ResourceInventoryItem): ReadonlySet<string> {
  const values = new Set<string>()
  for (
    const candidate of [
      item.name,
      item.path,
      item.baseDir,
      item.source,
      ...(item.commands ?? []),
    ]
  ) {
    if (!candidate) continue
    const normalizedPath = candidate.replace(/\\/g, '/')
    const segments = normalizedPath.split('/').filter(Boolean)
    const file = segments.at(-1)
    if (file) {
      const stem = file.replace(/\.(?:c|m)?[jt]s$/i, '')
      if (stem && !/^index$/i.test(stem)) addIdentity(values, stem)
    }
    const last = segments.at(-1)
    const parent = segments.at(-2)
    if (/^index\.(?:c|m)?[jt]s$/i.test(last ?? '') && parent) addIdentity(values, parent)
    if (normalizedPath.startsWith('npm:')) {
      const spec = normalizedPath.slice('npm:'.length)
      const versionAt = spec.startsWith('@')
        ? spec.indexOf('@', spec.indexOf('/') + 1)
        : spec.indexOf('@')
      const packageName = versionAt >= 0 ? spec.slice(0, versionAt) : spec
      const shortName = packageName.split('/').at(-1)
      if (shortName) addIdentity(values, shortName)
    }
    addIdentity(values, candidate)
  }
  return values
}

function settingGroupAliases(name: string): string[] {
  const aliases = new Set<string>()
  addIdentity(aliases, name)
  for (const prefix of ['livecraft', 'pilivecraft', 'pi']) {
    const normalized = normalizeIdentity(name)
    if (normalized.startsWith(prefix) && normalized.length > prefix.length)
      aliases.add(normalized.slice(prefix.length))
  }
  return [...aliases]
}

function addIdentity(values: Set<string>, candidate: string): void {
  const identity = normalizeIdentity(candidate)
  if (identity) values.add(identity)
}

function normalizeIdentity(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/$/, '')
}

export function inferResourceOwner(
  path: string | undefined,
  scope: string | undefined,
  source?: string,
): SessionEnvironmentResourceOwner {
  if (source === 'sdk') return 'sdk'
  if (source === 'builtin' || path?.startsWith('builtin:')) return 'pi'
  const normalized = path?.replace(/\\/g, '/').toLowerCase()
  if (
    normalized?.includes('/pi-livecraft/pi-extensions/')
    || normalized?.includes('/pi-livecraft/pi-skills/')
  ) return 'livecraft'
  if (scope === 'project') return 'project'
  return 'external'
}

function fromResource(resource: SessionEnvironmentResource): ResourceInventoryItem | undefined {
  // Templates become user messages only when sent; they are not context resources.
  if (resource.kind === 'prompt') return undefined
  return {
    key: `${resource.kind}:${resource.path}`,
    kind: resource.kind,
    name: resource.name,
    path: resource.path,
    owner: resource.owner,
    description: resource.description,
    source: resource.source,
    scope: resource.scope,
    origin: resource.origin,
    baseDir: resource.baseDir,
    commands: resource.commands,
    tools: resource.tools,
  }
}

function toolItem(tool: SessionEnvironmentTool): ResourceInventoryItem {
  return {
    key: `tool:${tool.name}`,
    kind: 'tool',
    name: tool.name,
    path: tool.sourcePath,
    owner: tool.owner ?? inferOwner(tool.sourcePath, tool.sourceScope, tool.source),
    description: tool.description,
    source: tool.source,
    scope: tool.sourceScope,
    origin: tool.sourceOrigin,
    baseDir: tool.sourceBaseDir,
    active: tool.active,
    declared: tool.declared,
    exposure: tool.exposure,
    estimatedContextChars: tool.estimatedContextChars,
    params: tool.params,
    definition: tool.definition,
  }
}

/** Maps a registered tool back to its owning extension when it has a canonical path. */
function extensionForTool(tool: SessionEnvironmentTool): ResourceInventoryItem | undefined {
  const path = tool.sourcePath ?? inferredExtensionPath(tool)
  if (!path || tool.source === 'sdk') return undefined
  if (tool.source === 'builtin' && coreToolNames.has(tool.name)) return undefined
  return {
    key: `extension:${path}`,
    kind: 'extension',
    name: resourceNameOf(path),
    path,
    owner: tool.owner ?? inferOwner(path, tool.sourceScope, tool.source),
    source: tool.source,
    scope: tool.sourceScope,
    origin: tool.sourceOrigin,
    baseDir: tool.sourceBaseDir,
    tools: [tool.name],
  }
}

/** Fallback for reports produced before tool provenance paths were published. */
function inferredExtensionPath(tool: SessionEnvironmentTool): string | undefined {
  if (tool.source === 'extension') return undefined
  if (tool.name.startsWith('mcp__')) return 'builtin:mcp'
  if (tool.name === 'codemode') return 'builtin:codemode'
  if (tool.name === 'tool_search') return 'builtin:tool-search'
  return undefined
}

function inferOwner(
  path: string | undefined,
  scope: string | undefined,
  source?: string,
): SessionEnvironmentResourceOwner {
  return inferResourceOwner(path, scope, source)
}

interface CommandResource {
  name: string
  description?: string
  source?: string
  path?: string
  resourceSource?: string
  scope?: string
  origin?: string
  baseDir?: string
}

function readCommand(value: JsonObject): CommandResource | undefined {
  if (typeof value.name !== 'string' || !value.name) return undefined
  const sourceInfo = isObject(value.sourceInfo) ? value.sourceInfo : undefined
  const command: CommandResource = { name: value.name }
  if (typeof value.description === 'string' && value.description)
    command.description = value.description
  if (typeof value.source === 'string') command.source = value.source
  if (typeof sourceInfo?.path === 'string') command.path = sourceInfo.path
  else if (typeof value.path === 'string') command.path = value.path
  if (typeof sourceInfo?.source === 'string') command.resourceSource = sourceInfo.source
  if (typeof sourceInfo?.scope === 'string') command.scope = sourceInfo.scope
  if (typeof sourceInfo?.origin === 'string') command.origin = sourceInfo.origin
  if (typeof sourceInfo?.baseDir === 'string') command.baseDir = sourceInfo.baseDir
  return command
}

function compareInventoryItems(left: ResourceInventoryItem, right: ResourceInventoryItem): number {
  const kindRank = (kind: ResourceInventoryKind): number =>
    kind === 'extension' ? 0 : kind === 'tool' ? 1 : kind === 'skill' ? 2 : 3
  return kindRank(left.kind) - kindRank(right.kind)
    || ownerRank.indexOf(left.owner) - ownerRank.indexOf(right.owner)
    || left.name.localeCompare(right.name)
    || (left.path ?? '').localeCompare(right.path ?? '')
}

function resourceNameOf(path: string): string {
  if (path.startsWith('builtin:')) return path.slice('builtin:'.length)
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  const file = parts.at(-1) ?? path
  const immediateParent = parts.at(-2)
  const parent = immediateParent && ['build', 'dist', 'lib', 'src'].includes(immediateParent)
    ? parts.at(-3)
    : immediateParent
  return /^index\.(?:ts|js)$/i.test(file) && parent ? `${parent}/${file}` : file
}

function mergeNames(
  current: readonly string[] | undefined,
  additions: readonly string[] | undefined,
): string[] | undefined {
  if (!current?.length && !additions?.length) return undefined
  return [...new Set([...(current ?? []), ...(additions ?? [])])].sort()
}
