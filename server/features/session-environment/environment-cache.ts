import { isObject } from '../../../shared/is-object.ts'
import type { ObservedExtensionDetails } from '../../../shared/pi-extension-catalog.ts'
import { createToolDefinitionReader } from '../../../shared/session-environment-tool-definition.ts'
import type {
  JsonObject,
  SessionEnvironmentContextFile,
  SessionEnvironmentContextSummary,
  SessionEnvironmentPromptPart,
  SessionEnvironmentPromptSource,
  SessionEnvironmentReport,
  SessionEnvironmentResource,
  SessionEnvironmentResourceOwner,
  SessionEnvironmentSnapshot,
  SessionEnvironmentSkill,
  SessionEnvironmentSystemPrompt,
  SessionEnvironmentTool,
  SessionEnvironmentToolExposure,
  SessionEnvironmentToolParam,
} from '../../../shared/types.ts'

interface EnvironmentEntry {
  tools: SessionEnvironmentTool[]
  skills: SessionEnvironmentSkill[]
  resources: SessionEnvironmentResource[]
  systemPrompt?: SessionEnvironmentSystemPrompt
  contextSummary?: SessionEnvironmentContextSummary
  contextFiles: SessionEnvironmentContextFile[]
  updatedAt?: number
}

const emptyEntry = (): EnvironmentEntry => ({
  tools: [],
  skills: [],
  resources: [],
  contextFiles: [],
})

/**
 * Caches one environment report per Pi session. Reports from different sessions or
 * working directories must never mix: an empty section from one project's session
 * replaces only that session's own previous value.
 */
export class EnvironmentCache {
  readonly #entries = new Map<string, EnvironmentEntry>()
  readonly #refreshing = new Set<string>()

  snapshot(sessionId: string, sessionRequired: boolean): SessionEnvironmentSnapshot {
    const entry = this.#entries.get(sessionId) ?? emptyEntry()
    return {
      tools: entry.tools,
      skills: entry.skills,
      resources: entry.resources,
      ...(entry.systemPrompt ? { systemPrompt: entry.systemPrompt } : {}),
      ...(entry.contextSummary ? { contextSummary: entry.contextSummary } : {}),
      contextFiles: entry.contextFiles,
      ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
      refreshing: this.#refreshing.has(sessionId),
      sessionRequired,
    }
  }

  /** Expose only registered capability metadata, never another session's prompt or selection. */
  lastObservedExtension(path: string): ObservedExtensionDetails | null {
    let result: ObservedExtensionDetails | null = null
    for (const entry of this.#entries.values()) {
      if (entry.updatedAt === undefined || (result && entry.updatedAt <= result.observedAt))
        continue
      const resource = entry.resources.find((item) =>
        item.kind === 'extension' && item.path === path
      )
      const tools = entry.tools.filter((tool) =>
        tool.sourcePath === path || (!tool.sourcePath && resource?.tools?.includes(tool.name))
      )
      if (!resource && tools.length === 0) continue
      result = {
        observedAt: entry.updatedAt,
        commands: resource?.commands ?? [],
        tools: tools.map((
          { name, description, exposure, definition, params, estimatedContextChars },
        ) => ({ name, description, exposure, definition, params, estimatedContextChars })),
      }
    }
    return result
  }

  setRefreshing(sessionId: string, refreshing: boolean): void {
    if (refreshing) this.#refreshing.add(sessionId)
    else this.#refreshing.delete(sessionId)
  }

  /**
   * Accepts only the private, versioned status emitted by the session-environment
   * extension, filed under the session that published it.
   */
  receiveManagerEvent(event: unknown): boolean {
    const source = object(event)
    const data = object(source?.data)
    const sessionId = typeof source?.sessionId === 'string' ? source.sessionId : ''
    if (
      source?.event !== 'pi' || !sessionId || data?.type !== 'extension_ui_request' || data
          ?.method !== 'setStatus'
      || data.statusKey !== 'pi-livecraft.environment' || typeof data.statusText !== 'string'
    ) return false
    let parsed: unknown
    try {
      parsed = JSON.parse(data.statusText)
    } catch {
      return false
    }
    const report = parseEnvironmentReport(parsed)
    if (!report) return false
    const entry = this.#entries.get(sessionId) ?? emptyEntry()
    if (report.tools) entry.tools = report.tools
    if (report.skills) entry.skills = report.skills
    if (report.resources) entry.resources = report.resources
    if (report.systemPrompt) entry.systemPrompt = report.systemPrompt
    if (report.contextSummary) entry.contextSummary = report.contextSummary
    if (report.contextFiles) entry.contextFiles = report.contextFiles
    entry.updatedAt = report.refreshedAt
    this.#entries.set(sessionId, entry)
    this.#refreshing.delete(sessionId)
    return true
  }
}

function parseEnvironmentReport(value: unknown): SessionEnvironmentReport | undefined {
  const report = object(value)
  if (
    report?.protocol !== 'pi-livecraft.environment' || report.version !== 1
    || !finiteNumber(report.refreshedAt)
  ) return undefined
  const readDefinition = createToolDefinitionReader()
  const tools = report.tools === undefined
    ? undefined
    : parseArray(report.tools, (value) => parseTool(value, readDefinition))
  const skills = report.skills === undefined ? undefined : parseArray(report.skills, parseSkill)
  const resources = report.resources === undefined
    ? undefined
    : parseArray(report.resources, parseResource)
  const contextFiles = report.contextFiles === undefined
    ? undefined
    : parseArray(report.contextFiles, parseContextFile)
  const systemPrompt = report.systemPrompt === undefined
    ? undefined
    : parseSystemPrompt(report.systemPrompt)
  const contextSummary = report.contextSummary === undefined
    ? undefined
    : parseContextSummary(report.contextSummary)
  if (!tools && !skills && !resources && !contextFiles && !systemPrompt && !contextSummary)
    return undefined
  return {
    protocol: 'pi-livecraft.environment',
    version: 1,
    refreshedAt: report.refreshedAt,
    ...(tools ? { tools } : {}),
    ...(skills ? { skills } : {}),
    ...(resources ? { resources } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(contextSummary ? { contextSummary } : {}),
    ...(contextFiles ? { contextFiles } : {}),
  }
}

function parseArray<T>(
  value: unknown,
  parseItem: (value: unknown) => T | undefined,
): T[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value.map(parseItem)
  return items.every((item): item is T => item !== undefined) ? items : undefined
}

function parseTool(
  value: unknown,
  readDefinition: ReturnType<typeof createToolDefinitionReader>,
): SessionEnvironmentTool | undefined {
  const tool = object(value)
  if (
    !nonEmptyString(tool?.name) || typeof tool?.active !== 'boolean'
    || !nonEmptyString(tool?.source)
  ) return undefined
  const entry: SessionEnvironmentTool = {
    name: tool.name.slice(0, 120),
    active: tool.active,
    source: tool.source.slice(0, 60),
  }
  if (typeof tool.description === 'string' && tool.description)
    entry.description = tool.description.slice(0, 300)
  if (typeof tool.declared === 'boolean') entry.declared = tool.declared
  const exposure = parseToolExposure(tool.exposure)
  if (exposure) entry.exposure = exposure
  const owner = parseResourceOwner(tool.owner)
  if (owner) entry.owner = owner
  if (typeof tool.sourceName === 'string' && tool.sourceName)
    entry.sourceName = tool.sourceName.slice(0, 200)
  if (typeof tool.sourcePath === 'string' && tool.sourcePath)
    entry.sourcePath = tool.sourcePath.slice(0, 1000)
  if (typeof tool.sourceScope === 'string' && tool.sourceScope)
    entry.sourceScope = tool.sourceScope.slice(0, 40)
  if (typeof tool.sourceOrigin === 'string' && tool.sourceOrigin)
    entry.sourceOrigin = tool.sourceOrigin.slice(0, 40)
  if (typeof tool.sourceBaseDir === 'string' && tool.sourceBaseDir)
    entry.sourceBaseDir = tool.sourceBaseDir.slice(0, 1000)
  if (finiteNumber(tool.estimatedContextChars) && tool.estimatedContextChars >= 0)
    entry.estimatedContextChars = Math.min(Math.floor(tool.estimatedContextChars), 10_000_000)
  if (tool.params !== undefined) {
    const params = parseArray(tool.params, parseToolParam)
    if (!params) return undefined
    if (params.length > 0) entry.params = params
  }
  const definition = readDefinition(tool.definition)
  if (definition) entry.definition = definition
  return entry
}

function parseSkill(value: unknown): SessionEnvironmentSkill | undefined {
  const skill = object(value)
  if (!nonEmptyString(skill?.name) || !nonEmptyString(skill?.path)) return undefined
  const entry: SessionEnvironmentSkill = {
    name: skill.name.slice(0, 120),
    path: skill.path.slice(0, 1000),
  }
  if (typeof skill.description === 'string' && skill.description)
    entry.description = skill.description.slice(0, 300)
  if (typeof skill.active === 'boolean') entry.active = skill.active
  const owner = parseResourceOwner(skill.owner)
  if (owner) entry.owner = owner
  if (nonEmptyString(skill.source)) entry.source = skill.source.slice(0, 60)
  if (nonEmptyString(skill.scope)) entry.scope = skill.scope.slice(0, 40)
  if (nonEmptyString(skill.origin)) entry.origin = skill.origin.slice(0, 40)
  if (nonEmptyString(skill.baseDir)) entry.baseDir = skill.baseDir.slice(0, 1000)
  return entry
}

const toolExposures = new Set<SessionEnvironmentToolExposure>([
  'direct',
  'model-only',
  'codemode',
  'deferred',
  'hidden',
])

function parseToolExposure(value: unknown): SessionEnvironmentToolExposure | undefined {
  return typeof value === 'string' && toolExposures.has(value as SessionEnvironmentToolExposure)
    ? value as SessionEnvironmentToolExposure
    : undefined
}

const resourceKinds = new Set(['extension', 'skill', 'prompt'])
const resourceOwners = new Set<SessionEnvironmentResourceOwner>([
  'pi',
  'livecraft',
  'project',
  'external',
  'sdk',
])

function parseResource(value: unknown): SessionEnvironmentResource | undefined {
  const resource = object(value)
  const owner = parseResourceOwner(resource?.owner)
  if (
    !nonEmptyString(resource?.kind) || !resourceKinds.has(resource.kind)
    || !nonEmptyString(resource?.name) || !nonEmptyString(resource?.path) || !owner
  ) return undefined
  const entry: SessionEnvironmentResource = {
    kind: resource.kind as SessionEnvironmentResource['kind'],
    name: resource.name.slice(0, 200),
    path: resource.path.slice(0, 1000),
    owner,
  }
  if (typeof resource.description === 'string' && resource.description)
    entry.description = resource.description.slice(0, 300)
  if (nonEmptyString(resource.source)) entry.source = resource.source.slice(0, 60)
  if (nonEmptyString(resource.scope)) entry.scope = resource.scope.slice(0, 40)
  if (nonEmptyString(resource.origin)) entry.origin = resource.origin.slice(0, 40)
  if (nonEmptyString(resource.baseDir)) entry.baseDir = resource.baseDir.slice(0, 1000)
  for (const [field, limit] of [['commands', 200], ['tools', 400]] as const) {
    if (resource[field] === undefined) continue
    const names = parseArray(
      resource[field],
      (name) => nonEmptyString(name) ? name.slice(0, 120) : undefined,
    )
    if (!names) return undefined
    entry[field] = [...new Set(names)].slice(0, limit)
  }
  return entry
}

function parseResourceOwner(value: unknown): SessionEnvironmentResourceOwner | undefined {
  return typeof value === 'string' && resourceOwners.has(value as SessionEnvironmentResourceOwner)
    ? value as SessionEnvironmentResourceOwner
    : undefined
}

function parseToolParam(value: unknown): SessionEnvironmentToolParam | undefined {
  const param = object(value)
  if (!nonEmptyString(param?.name)) return undefined
  const entry: SessionEnvironmentToolParam = { name: param.name.slice(0, 120) }
  if (typeof param.type === 'string' && param.type) entry.type = param.type.slice(0, 40)
  if (param.required === true) entry.required = true
  if (typeof param.description === 'string' && param.description)
    entry.description = param.description.slice(0, 200)
  return entry
}

function parseContextSummary(value: unknown): SessionEnvironmentContextSummary | undefined {
  const summary = object(value)
  if (!summary) return undefined
  const required = [
    'messageCount',
    'userMessages',
    'assistantMessages',
    'toolResults',
    'customMessages',
    'compactionSummaries',
    'compactions',
    'imageParts',
    'historyEstimatedTokens',
    'persistedSystemTokens',
  ] as const
  const result: Partial<SessionEnvironmentContextSummary> = {}
  for (const field of required) {
    const number = summary[field]
    if (!finiteNumber(number) || number < 0) return undefined
    result[field] = Math.min(Math.floor(number), 100_000_000)
  }
  return result as SessionEnvironmentContextSummary
}

function parseContextFile(value: unknown): SessionEnvironmentContextFile | undefined {
  const file = object(value)
  if (!nonEmptyString(file?.path) || !finiteNumber(file?.bytes) || file.bytes < 0) return undefined
  return { path: file.path.slice(0, 1000), bytes: file.bytes }
}

function parseSystemPrompt(value: unknown): SessionEnvironmentSystemPrompt | undefined {
  const prompt = object(value)
  if (!finiteNumber(prompt?.totalChars) || prompt.totalChars < 0) return undefined
  const entry: SessionEnvironmentSystemPrompt = {
    totalChars: Math.min(Math.floor(prompt.totalChars), 100_000_000),
  }
  if (prompt.hasCustomPrompt === true) entry.hasCustomPrompt = true
  const guidelinesCount = count(prompt?.guidelinesCount)
  if (guidelinesCount !== undefined) entry.guidelinesCount = guidelinesCount
  const guidelinesChars = chars(prompt?.guidelinesChars)
  if (guidelinesChars !== undefined) entry.guidelinesChars = guidelinesChars
  const appendChars = chars(prompt?.appendChars)
  if (appendChars !== undefined) entry.appendChars = appendChars
  const toolSnippetCount = count(prompt?.toolSnippetCount)
  if (toolSnippetCount !== undefined) entry.toolSnippetCount = toolSnippetCount
  const toolSnippetChars = chars(prompt?.toolSnippetChars)
  if (toolSnippetChars !== undefined) entry.toolSnippetChars = toolSnippetChars
  const text = boundedText(prompt?.text)
  if (text !== undefined) entry.text = text
  const parts = prompt?.parts === undefined ? undefined : parseArray(prompt.parts, parsePromptPart)
  if (parts && parts.length > 0) entry.parts = parts
  return entry
}

/** Prompt text is clamped, not rejected, so an oversized reading still renders. */
function boundedText(value: unknown): string | undefined {
  return typeof value === 'string' ? value.slice(0, 2_000_000) : undefined
}

const promptKinds = new Set(['base', 'guidelines', 'snippets', 'context', 'custom', 'append'])
const promptSources = new Set(['pi', 'sdk', 'extension', 'project', 'session'])

function parsePromptPart(value: unknown): SessionEnvironmentPromptPart | undefined {
  const part = object(value)
  if (
    typeof part?.kind !== 'string' || !promptKinds.has(part.kind)
    || typeof part?.source !== 'string' || !promptSources.has(part.source)
    || !finiteNumber(part?.chars) || part.chars < 0
  ) return undefined
  const entry: SessionEnvironmentPromptPart = {
    kind: part.kind as SessionEnvironmentPromptPart['kind'],
    source: part.source as SessionEnvironmentPromptSource,
    chars: Math.min(Math.floor(part.chars), 100_000_000),
  }
  const owner = parseResourceOwner(part.owner)
  if (owner) entry.owner = owner
  if (nonEmptyString(part.ownerPath)) entry.ownerPath = part.ownerPath.slice(0, 1000)
  if (nonEmptyString(part.ownerName)) entry.ownerName = part.ownerName.slice(0, 200)
  if (nonEmptyString(part.sectionName)) entry.sectionName = part.sectionName.slice(0, 120)
  if (part.tools !== undefined) {
    const tools = parseArray(
      part.tools,
      (tool) => nonEmptyString(tool) ? tool.slice(0, 120) : undefined,
    )
    if (!tools) return undefined
    if (tools.length > 0) entry.tools = tools.slice(0, 200)
  }
  if (
    finiteNumber(part?.start) && part.start >= 0
    && finiteNumber(part?.end) && part.end >= part.start
  ) {
    entry.start = Math.min(Math.floor(part.start), 100_000_000)
    entry.end = Math.min(Math.floor(part.end), 100_000_000)
  }
  return entry
}

function count(value: unknown): number | undefined {
  return finiteNumber(value) && value >= 0 ? Math.min(Math.floor(value), 100_000) : undefined
}

function chars(value: unknown): number | undefined {
  return finiteNumber(value) && value >= 0 ? Math.min(Math.floor(value), 100_000_000) : undefined
}

function object(value: unknown): JsonObject | undefined {
  return isObject(value) ? value : undefined
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}
