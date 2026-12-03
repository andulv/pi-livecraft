import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { estimateTokens, formatSkillsForPrompt } from '@earendil-works/pi-coding-agent'
import type {
  BuildSystemPromptOptions,
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent'
import { isObject } from '../shared/is-object.ts'
import { createToolDefinitionReader } from '../shared/session-environment-tool-definition.ts'
import {
  nextActiveToolSelection,
  parseToolToggleRequest,
  readSavedToolSelection,
  toolStateCustomType,
} from './session-environment-tools.ts'
import type {
  SessionEnvironmentContextFile,
  SessionEnvironmentContextSummary,
  SessionEnvironmentPromptPart,
  SessionEnvironmentPromptSource,
  SessionEnvironmentReport,
  SessionEnvironmentResource,
  SessionEnvironmentResourceOwner,
  SessionEnvironmentSkill,
  SessionEnvironmentSystemPrompt,
  SessionEnvironmentTool,
  SessionEnvironmentToolExposure,
  SessionEnvironmentToolParam,
} from '../shared/types.ts'

const statusKey = 'pi-livecraft.environment'
const maxParams = 40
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
const livecraftExtensionRoot = fileURLToPath(new URL('./', import.meta.url))
const livecraftSkillRoot = fileURLToPath(new URL('../pi-skills/', import.meta.url))

/**
 * Publishes the selected session's runtime inventory and assembled system prompt.
 * Pi Livecraft can show canonical source metadata here without scanning Pi's internals
 * or guessing which hook-only extension paths were loaded from the command line.
 */
export default function registerSessionEnvironment(pi: ExtensionAPI): void {
  const restoreAndPublish = (ctx: ExtensionContext): void => {
    restoreToolSelection(pi, ctx.sessionManager.getBranch())
    // A command context is needed for prompt offsets; restore and publish the tool set first.
    publish(pi, ctx, undefined)
  }
  pi.on('session_start', (_event, ctx) => restoreAndPublish(ctx))
  pi.on('session_tree', (_event, ctx) => restoreAndPublish(ctx))
  pi.registerCommand('livecraft-environment', {
    description: 'Refresh the Pi Livecraft session environment',
    handler: async (_args, ctx) => publish(pi, ctx, ctx.getSystemPromptOptions()),
  })
  pi.registerCommand('livecraft-set-tool', {
    description: 'Set one tool active state for this Pi session',
    handler: async (args, ctx) => {
      const request = parseToolToggleRequest(args)
      if (!request) throw new Error('A valid tool name and active state are required')
      const activeTools = nextActiveToolSelection(
        pi.getAllTools(),
        pi.getActiveTools(),
        request.tool,
        request.active,
      )
      pi.setActiveTools(activeTools)
      pi.appendEntry<{ activeTools: string[] }>(toolStateCustomType, { activeTools })
      publish(pi, ctx, ctx.getSystemPromptOptions())
    },
  })
}

/** Restores the most recent tool selection from the current branch, if one exists. */
function restoreToolSelection(pi: ExtensionAPI, entries: readonly unknown[]): void {
  const saved = readSavedToolSelection(entries)
  if (!saved) return
  const available = new Set(pi.getAllTools().map((tool) => tool.name))
  pi.setActiveTools(saved.filter((name) => available.has(name)))
}

function publish(
  pi: ExtensionAPI,
  ctx: ExtensionContext | ExtensionCommandContext,
  options: BuildSystemPromptOptions | undefined,
): void {
  const activeTools = new Set(pi.getActiveTools())
  const toolDefinitions = pi.getAllTools()
  const report: SessionEnvironmentReport = {
    protocol: 'pi-livecraft.environment',
    version: 1,
    refreshedAt: Date.now(),
    tools: buildTools(toolDefinitions, activeTools, ctx.cwd, options),
    resources: buildResources(pi, toolDefinitions, ctx.cwd, options),
  }
  const skills = buildSkills(pi, ctx.cwd, options)
  if (skills) report.skills = skills
  report.systemPrompt = buildSystemPrompt(pi, ctx, options)
  report.contextSummary = buildContextSummary(ctx)
  const contextFiles = buildContextFiles(options)
  if (contextFiles) report.contextFiles = contextFiles
  ctx.ui.setStatus(statusKey, JSON.stringify(report))
}

function buildTools(
  definitions: ReturnType<ExtensionAPI['getAllTools']>,
  active: ReadonlySet<string>,
  cwd: string,
  options: BuildSystemPromptOptions | undefined,
): SessionEnvironmentTool[] {
  const readDefinition = createToolDefinitionReader()
  const selectedTools = options?.selectedTools && new Set(options.selectedTools)
  const hiddenTools = new Set(options?.hiddenTools)
  return definitions.map((tool) => {
    const source = tool.sourceInfo?.source
    const sourcePath = tool.sourceInfo?.path
    const entry: SessionEnvironmentTool = {
      name: tool.name,
      active: active.has(tool.name),
      exposure: toolExposure(tool.exposure),
      source: source === 'builtin' || source === 'sdk' ? source : 'extension',
      owner: resourceOwner(sourcePath, source, tool.sourceInfo?.scope, cwd),
    }
    if (selectedTools) {
      entry.declared = selectedTools.has(tool.name) && !hiddenTools.has(tool.name)
        && entry.exposure !== 'hidden'
    }
    if (typeof tool.description === 'string' && tool.description)
      entry.description = clip(tool.description, 200)
    if (typeof sourcePath === 'string' && sourcePath) {
      entry.sourceName = fileNameOf(sourcePath)
      entry.sourcePath = sourcePath
    }
    if (typeof tool.sourceInfo?.scope === 'string') entry.sourceScope = tool.sourceInfo.scope
    if (typeof tool.sourceInfo?.origin === 'string') entry.sourceOrigin = tool.sourceInfo.origin
    if (typeof tool.sourceInfo?.baseDir === 'string' && tool.sourceInfo.baseDir)
      entry.sourceBaseDir = tool.sourceInfo.baseDir
    entry.estimatedContextChars = estimateToolContextChars(tool)
    const params = summarizeParams(tool.parameters)
    if (params.length > 0) entry.params = params
    const definition = readDefinition({
      description: tool.description ?? '',
      parameters: tool.parameters ?? {},
      promptSnippet: options?.toolSnippets?.[tool.name],
      promptGuidelines: options?.toolGuidelines?.[tool.name] ?? tool.promptGuidelines,
    })
    if (definition) entry.definition = definition
    return entry
  })
}

/**
 * Approximates the tool definition's prompt footprint without exposing its schema.
 * Providers and tokenizers serialize tools differently, so callers must label this as an estimate.
 */
function toolExposure(value: unknown): SessionEnvironmentToolExposure {
  return value === 'model-only' || value === 'codemode' || value === 'deferred'
      || value === 'hidden'
    ? value
    : 'direct'
}

function estimateToolContextChars(
  tool: { name: string; description?: string; parameters?: unknown },
): number {
  try {
    return [...JSON.stringify({
      name: tool.name,
      description: tool.description ?? '',
      parameters: tool.parameters ?? {},
    })]
      .length
  } catch {
    return 0
  }
}

/** Summarizes the top-level object properties of a tool's parameter schema. */
function summarizeParams(schema: unknown): SessionEnvironmentToolParam[] {
  const root = isObject(schema) ? schema : undefined
  const properties = isObject(root?.properties) ? root.properties : undefined
  if (!properties) return []
  const required = Array.isArray(root?.required)
    ? new Set(root.required.filter((name): name is string => typeof name === 'string'))
    : new Set<string>()
  return Object.entries(properties).slice(0, maxParams).map(([name, value]) => {
    const property = isObject(value) ? value : {}
    const param: SessionEnvironmentToolParam = { name }
    if (typeof property.type === 'string') param.type = property.type
    if (required.has(name)) param.required = true
    if (typeof property.description === 'string' && property.description)
      param.description = clip(property.description, 140)
    return param
  })
}

/**
 * Publishes one row for every resource Pi's public extension API can identify. Explicit
 * `--extension` paths additionally cover loaded hook-only extensions such as Livecraft's
 * browser session extension. Auto-discovered hook-only modules remain unknowable because
 * Pi does not expose a loaded-extension registry through the public extension API.
 */
function buildResources(
  pi: ExtensionAPI,
  definitions: ReturnType<ExtensionAPI['getAllTools']>,
  cwd: string,
  options: BuildSystemPromptOptions | undefined,
): SessionEnvironmentResource[] {
  const resources = new Map<string, SessionEnvironmentResource>()
  const merge = (resource: SessionEnvironmentResource): void => {
    const key = `${resource.kind}:${resource.path}`
    const existing = resources.get(key)
    if (!existing) {
      resources.set(key, resource)
      return
    }
    existing.description ??= resource.description
    existing.source ??= resource.source
    existing.scope ??= resource.scope
    existing.origin ??= resource.origin
    existing.baseDir ??= resource.baseDir
    existing.commands = mergeStrings(existing.commands, resource.commands)
    existing.tools = mergeStrings(existing.tools, resource.tools)
  }

  for (const command of pi.getCommands()) {
    const source = command.sourceInfo
    if (command.source === 'extension') {
      merge({
        kind: 'extension',
        name: resourceNameOf(source.path),
        path: source.path,
        owner: resourceOwner(source.path, source.source, source.scope, cwd),
        source: source.source,
        scope: source.scope,
        origin: source.origin,
        ...(source.baseDir ? { baseDir: source.baseDir } : {}),
        commands: [command.name],
      })
      continue
    }
    if (command.source !== 'skill' && command.source !== 'prompt') continue
    merge({
      kind: command.source,
      name: command.name,
      path: source.path,
      owner: resourceOwner(source.path, source.source, source.scope, cwd),
      ...(typeof command.description === 'string' && command.description
        ? { description: clip(command.description, 200) }
        : {}),
      source: source.source,
      scope: source.scope,
      origin: source.origin,
      ...(source.baseDir ? { baseDir: source.baseDir } : {}),
    })
  }

  for (const tool of definitions) {
    const source = tool.sourceInfo
    if (!source?.path || source.source === 'sdk') continue
    // Core built-ins are tools, not extensions. Other `builtin:` paths are Pi's
    // own extensions (codemode, tool-search, MCP, and future built-in modules).
    if (source.source === 'builtin' && coreToolNames.has(tool.name)) continue
    merge({
      kind: 'extension',
      name: resourceNameOf(source.path),
      path: source.path,
      owner: resourceOwner(source.path, source.source, source.scope, cwd),
      source: source.source,
      scope: source.scope,
      origin: source.origin,
      ...(source.baseDir ? { baseDir: source.baseDir } : {}),
      tools: [tool.name],
    })
  }

  for (const path of explicitExtensionPaths(cwd)) {
    merge({
      kind: 'extension',
      name: resourceNameOf(path),
      path,
      owner: resourceOwner(path, 'cli', 'temporary', cwd),
      source: 'cli',
      scope: 'temporary',
      origin: 'top-level',
    })
  }

  for (const skill of options?.skills ?? []) {
    const source = skill.sourceInfo
    merge({
      kind: 'skill',
      name: skill.name.startsWith('skill:') ? skill.name : `skill:${skill.name}`,
      path: source.path,
      owner: resourceOwner(source.path, source.source, source.scope, cwd),
      description: clip(skill.description, 200),
      source: source.source,
      scope: source.scope,
      origin: source.origin,
      ...(source.baseDir ? { baseDir: source.baseDir } : {}),
    })
  }

  const ownerRank: Record<SessionEnvironmentResourceOwner, number> = {
    livecraft: 0,
    pi: 1,
    project: 2,
    external: 3,
    sdk: 4,
  }
  return [...resources.values()].sort((left, right) =>
    ownerRank[left.owner] - ownerRank[right.owner]
    || left.kind.localeCompare(right.kind)
    || left.name.localeCompare(right.name)
    || left.path.localeCompare(right.path)
  )
}

function mergeStrings(
  existing: readonly string[] | undefined,
  additions: readonly string[] | undefined,
): string[] | undefined {
  if (!existing?.length && !additions?.length) return undefined
  return [...new Set([...(existing ?? []), ...(additions ?? [])])].sort()
}

/** Reads explicit CLI extension paths to include modules that register no tools or commands. */
function explicitExtensionPaths(cwd: string): string[] {
  const paths: string[] = []
  const args = process.argv.slice(1)
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    let path: string | undefined
    if (argument === '--extension' || argument === '-e') path = args[index + 1]
    else if (argument?.startsWith('--extension=')) path = argument.slice('--extension='.length)
    else if (argument?.startsWith('-e=')) path = argument.slice(3)
    if (!path || path === '--no-extensions') continue
    if (argument === '--extension' || argument === '-e') index += 1
    paths.push(
      path.startsWith('builtin:') || path.startsWith('<') || isAbsolute(path)
        ? path
        : resolve(cwd, path),
    )
  }
  return [...new Set(paths)]
}

/**
 * Publishes skill provenance — Pi's canonical sourceInfo — without exposing skill contents.
 * A manual environment refresh also carries loaded skill objects, so skills whose slash commands
 * are disabled still appear in the inventory.
 */
function buildSkills(
  pi: ExtensionAPI,
  cwd: string,
  options: BuildSystemPromptOptions | undefined,
): SessionEnvironmentSkill[] | undefined {
  const active = options?.selectedTools?.includes('read')
  const skills = new Map<string, SessionEnvironmentSkill>()
  for (const skill of options?.skills ?? []) {
    const source = skill.sourceInfo
    const entry: SessionEnvironmentSkill = {
      name: skill.name.startsWith('skill:') ? skill.name : `skill:${skill.name}`,
      path: source.path,
      description: clip(skill.description, 200),
      owner: resourceOwner(source.path, source.source, source.scope, cwd),
      source: source.source,
      scope: source.scope,
      origin: source.origin,
    }
    if (active !== undefined) entry.active = active && !skill.disableModelInvocation
    if (source.baseDir) entry.baseDir = source.baseDir
    skills.set(source.path, entry)
  }
  for (const command of pi.getCommands()) {
    if (command.source !== 'skill' || !command.sourceInfo?.path) continue
    const source = command.sourceInfo
    const entry = skills.get(source.path) ?? {
      name: command.name,
      path: source.path,
      owner: resourceOwner(source.path, source.source, source.scope, cwd),
      source: source.source,
      scope: source.scope,
      origin: source.origin,
    }
    if (typeof command.description === 'string' && command.description && !entry.description)
      entry.description = clip(command.description, 200)
    if (active !== undefined) entry.active ??= active
    if (source.baseDir && !entry.baseDir) entry.baseDir = source.baseDir
    skills.set(source.path, entry)
  }
  return [...skills.values()]
}

/** Classifies one resource from Pi's provenance plus the two known host boundaries. */
function resourceOwner(
  path: string | undefined,
  source: string | undefined,
  scope: string | undefined,
  cwd: string,
): SessionEnvironmentResourceOwner {
  if (path?.startsWith('builtin:') || source === 'builtin') return 'pi'
  if (source === 'sdk') return 'sdk'
  if (
    path && (
      pathWithin(livecraftExtensionRoot, path)
      || pathWithin(livecraftSkillRoot, path)
    )
  ) return 'livecraft'
  if (scope === 'project' || (path && pathWithin(cwd, path))) return 'project'
  return 'external'
}

function pathWithin(root: string, candidate: string): boolean {
  if (!isAbsolute(candidate)) return false
  const fromRoot = relative(root, candidate)
  return fromRoot === ''
    || (fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot))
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

/**
 * Publishes Pi's current assembled prompt before any next-run hook or provider changes.
 * Context-file contents are intentionally included in the exact assembled text.
 */
function buildSystemPrompt(
  pi: ExtensionAPI,
  ctx: ExtensionContext | ExtensionCommandContext,
  options: BuildSystemPromptOptions | undefined,
): SessionEnvironmentSystemPrompt {
  const prompt = ctx.getSystemPrompt()
  const entry: SessionEnvironmentSystemPrompt = { totalChars: prompt.length, text: prompt }
  if (options?.customPrompt || options?.forceSystemPrompt !== undefined)
    entry.hasCustomPrompt = true
  const guidelines = [...(options?.promptGuidelines ?? [])]
  if (options?.toolGuidelines) {
    for (const name of pi.getActiveTools()) {
      if (!options.hiddenTools?.includes(name))
        guidelines.push(...(options.toolGuidelines[name] ?? []))
    }
  }
  if (guidelines.length > 0) {
    entry.guidelinesCount = guidelines.length
    entry.guidelinesChars = guidelines.reduce((total, guideline) => total + guideline.length, 0)
  }
  if (options?.appendSystemPrompt) entry.appendChars = options.appendSystemPrompt.length
  const snippets = options?.toolSnippets ? Object.values(options.toolSnippets) : []
  if (snippets.length > 0) {
    entry.toolSnippetCount = snippets.length
    entry.toolSnippetChars = snippets.reduce((total, snippet) => total + snippet.length, 0)
  }
  const parts = buildPromptParts(pi, prompt, options, ctx.cwd)
  if (parts) entry.parts = parts
  return entry
}

/** Owner of a prompt contribution, derived from the registering tool's source metadata. */
interface PromptOwner {
  source: SessionEnvironmentPromptSource
  owner?: SessionEnvironmentResourceOwner
  path?: string
  name?: string
}

/** One located contribution: a verbatim span inside the assembled prompt text. */
interface PromptSpan {
  start: number
  end: number
  kind: SessionEnvironmentPromptPart['kind']
  owner: PromptOwner
  tools?: string[]
  sectionName?: string
}

function ownerOfTool(
  tool: {
    name: string
    sourceInfo?: { source?: unknown; path?: unknown; scope?: unknown }
  },
  cwd: string,
): PromptOwner {
  const source = tool.sourceInfo?.source
  if (source === 'sdk') return { source: 'sdk', owner: 'sdk' }
  if (source === 'builtin' && (coreToolNames.has(tool.name) || !tool.sourceInfo?.path)) {
    return { source: 'pi', owner: 'pi' }
  }
  // Like the resource inventory, treat non-core built-ins as Pi-owned extensions.
  if (typeof tool.sourceInfo?.path !== 'string' || !tool.sourceInfo.path) {
    return { source: 'extension', owner: 'external' }
  }
  const path = tool.sourceInfo.path
  const scope = typeof tool.sourceInfo.scope === 'string' ? tool.sourceInfo.scope : undefined
  const owner = resourceOwner(path, typeof source === 'string' ? source : undefined, scope, cwd)
  return { source: 'extension', owner, path, name: fileNameOf(path) }
}

/** Records the first non-overlapping occurrence of `text` in the assembled prompt. */
function claimSpan(
  prompt: string,
  text: string,
  kind: SessionEnvironmentPromptPart['kind'],
  owner: PromptOwner,
  tools: string[] | undefined,
  spans: PromptSpan[],
  sectionName?: string,
): void {
  if (!text) return
  let at = prompt.indexOf(text)
  while (at >= 0) {
    const end = at + text.length
    if (!spans.some((span) => at < span.end && span.start < end)) {
      spans.push({ start: at, end, kind, owner, tools, sectionName })
      return
    }
    at = prompt.indexOf(text, at + 1)
  }
}

/**
 * Locates exact spans from Pi's current prompt options. Only label provenance when the
 * options or tool registry identify it; remaining text has no reported source.
 */
function buildPromptParts(
  pi: ExtensionAPI,
  prompt: string,
  options: BuildSystemPromptOptions | undefined,
  cwd: string,
): SessionEnvironmentPromptPart[] | undefined {
  if (!options) return undefined
  if (options.forceSystemPrompt === prompt) {
    return [{
      kind: 'custom',
      sectionName: 'Forced system prompt',
      source: 'session',
      chars: prompt.length,
      start: 0,
      end: prompt.length,
    }]
  }
  const spans: PromptSpan[] = []
  // A custom preamble replaces only the prefix, not the other configured sections.
  const preamble = options.customPrompt?.trim()
  if (preamble && prompt.startsWith(preamble)) {
    claimSpan(
      prompt,
      preamble,
      'custom',
      { source: 'session' },
      undefined,
      spans,
      'Custom preamble',
    )
  }
  for (const [tag, content] of Object.entries(options.sections ?? {})) {
    if (typeof content !== 'string' || !content.trim()) continue
    claimSpan(
      prompt,
      `<${tag}>\n${content.trim()}\n</${tag}>`,
      'custom',
      { source: 'session' },
      undefined,
      spans,
      `<${tag}>`,
    )
  }
  const append = options.appendSystemPrompt?.trim()
  if (append) {
    const addendum = `<addendum>\n${append}\n</addendum>`
    claimSpan(
      prompt,
      prompt.includes(addendum) ? addendum : append,
      'append',
      { source: 'session' },
      undefined,
      spans,
    )
  }
  for (const file of options.contextFiles ?? []) {
    if (typeof file?.path !== 'string' || !file.path) continue
    if (typeof file.content !== 'string' || !file.content) continue
    claimSpan(
      prompt,
      file.content,
      'context',
      { source: 'project', path: file.path, name: fileNameOf(file.path) },
      undefined,
      spans,
    )
  }
  const skillIndex = formatSkillsForPrompt(
    (options.skills ?? []).filter((skill) => !skill.disableModelInvocation),
  )
    .trim()
  if (skillIndex) {
    const wrapped = `<skills>\n${skillIndex}\n</skills>`
    claimSpan(
      prompt,
      prompt.includes(wrapped) ? wrapped : skillIndex,
      'base',
      { source: 'pi' },
      undefined,
      spans,
      'Skill index',
    )
  }
  if (options.cwd) {
    claimSpan(
      prompt,
      `<cwd>\n${options.cwd}\n</cwd>`,
      'base',
      { source: 'pi' },
      undefined,
      spans,
      'Working directory',
    )
  }
  const active = new Set(pi.getActiveTools())
  const toolOwners = new Map<string, PromptOwner>()
  const additionalGuidelines = (options.promptGuidelines ?? []).filter((bullet) =>
    typeof bullet === 'string'
  )
  for (const tool of pi.getAllTools()) {
    const owner = ownerOfTool(tool, cwd)
    toolOwners.set(tool.name, owner)
    if (!active.has(tool.name) || options.hiddenTools?.includes(tool.name)) continue
    const bullets = options.toolGuidelines
      ? options.toolGuidelines[tool.name]
      : tool.promptGuidelines
    if (!Array.isArray(bullets)) continue
    for (const bullet of bullets) {
      if (typeof bullet !== 'string') continue
      // Older Pi reports tool and session guidelines together rather than per tool.
      if (!options.toolGuidelines) {
        const index = additionalGuidelines.indexOf(bullet)
        if (index < 0) continue
        additionalGuidelines.splice(index, 1)
      }
      claimSpan(prompt, bullet, 'guidelines', owner, [tool.name], spans)
    }
  }
  for (const bullet of additionalGuidelines) {
    claimSpan(prompt, bullet, 'guidelines', { source: 'session' }, undefined, spans)
  }
  for (const [tool, snippet] of Object.entries(options.toolSnippets ?? {})) {
    if (typeof snippet !== 'string' || !snippet) continue
    const owner = toolOwners.get(tool) ?? { source: 'session' }
    claimSpan(prompt, `${tool}: ${snippet}`, 'snippets', owner, [tool], spans)
  }
  spans.sort((left, right) => left.start - right.start || left.end - right.end)
  const parts: SessionEnvironmentPromptPart[] = []
  let cursor = 0
  // Attach formatting to its neighboring section, but never infer ownership from length.
  const isSkeleton = (gap: string): boolean =>
    !gap.replace(/^(?:<\/?(?:tools|rules|project_context|skills)>|-)[ \t]*$/gm, '').trim()
  const emit = (part: SessionEnvironmentPromptPart): void => {
    const last = parts[parts.length - 1]
    if (
      last && last.kind === part.kind && last.source === part.source
      && last.sectionName === part.sectionName && last.ownerPath === part.ownerPath
      && last.start !== undefined
      && part.start !== undefined && part.start - (last.end ?? 0) <= 0
    ) {
      last.end = part.end
      last.chars += part.chars
      if (part.tools) last.tools = [...new Set([...(last.tools ?? []), ...part.tools])]
      return
    }
    parts.push(part)
  }
  for (const span of spans) {
    if (span.start < cursor) continue
    if (span.start > cursor) {
      const gap = prompt.slice(cursor, span.start)
      if (!isSkeleton(gap) && gap.trim()) {
        emit({
          kind: 'base',
          source: 'session',
          chars: span.start - cursor,
          start: cursor,
          end: span.start,
        })
      } else {
        span.start = cursor
      }
    }
    emit({
      kind: span.kind,
      source: span.owner.source,
      ...(span.owner.owner ? { owner: span.owner.owner } : {}),
      ...(span.owner.path ? { ownerPath: span.owner.path } : {}),
      ...(span.owner.name ? { ownerName: span.owner.name } : {}),
      ...(span.sectionName ? { sectionName: span.sectionName } : {}),
      ...(span.tools ? { tools: span.tools } : {}),
      chars: span.end - span.start,
      start: span.start,
      end: span.end,
    })
    cursor = span.end
  }
  if (cursor < prompt.length) {
    const tail = prompt.slice(cursor)
    if (!isSkeleton(tail) && tail.trim()) {
      emit({
        kind: 'base',
        source: 'session',
        chars: prompt.length - cursor,
        start: cursor,
        end: prompt.length,
      })
    } else if (parts.length > 0) {
      const last = parts[parts.length - 1]
      if (last.end !== undefined) {
        last.end = prompt.length
        last.chars += prompt.length - cursor
      }
    } else {
      parts.push({
        kind: 'base',
        source: 'session',
        chars: prompt.length,
        start: 0,
        end: prompt.length,
      })
    }
  }
  return parts
}

/** Counts model-visible context without publishing any conversation content. */
function buildContextSummary(
  ctx: ExtensionContext | ExtensionCommandContext,
): SessionEnvironmentContextSummary {
  const projection = ctx.sessionManager.buildSessionProjection()
  const summary: SessionEnvironmentContextSummary = {
    messageCount: 0,
    userMessages: 0,
    assistantMessages: 0,
    toolResults: 0,
    customMessages: 0,
    compactionSummaries: 0,
    compactions: ctx
      .sessionManager
      .buildContextEntries()
      .filter((entry) => entry.type === 'compaction')
      .length,
    imageParts: 0,
    historyEstimatedTokens: 0,
    persistedSystemTokens: 0,
  }
  for (const message of projection.messages) {
    const tokens = estimateTokens(message)
    const role = message.role
    if (role === 'system') {
      summary.persistedSystemTokens += tokens
      continue
    }
    summary.messageCount += 1
    summary.historyEstimatedTokens += tokens
    summary.imageParts += countImages(message)
    if (role === 'user') summary.userMessages += 1
    else if (role === 'assistant') summary.assistantMessages += 1
    else if (role === 'toolResult') summary.toolResults += 1
    else if (role === 'compactionSummary') summary.compactionSummaries += 1
    else summary.customMessages += 1
  }
  return summary
}

function countImages(value: unknown): number {
  if (Array.isArray(value))
    return value.reduce((total, item) => total + countImages(item), 0)
  if (!isObject(value)) return 0
  if (value.type === 'image' && typeof value.mimeType === 'string') return 1
  return Object.values(value).reduce((total, item) => total + countImages(item), 0)
}

/** Context file contents stay inside Pi; only paths and byte sizes are published. */
function buildContextFiles(
  options: BuildSystemPromptOptions | undefined,
): SessionEnvironmentContextFile[] | undefined {
  if (!options?.contextFiles) return undefined
  return options
    .contextFiles
    .filter((file) => typeof file?.path === 'string' && file.path)
    .map((file) => ({
      path: file.path,
      bytes: Buffer.byteLength(typeof file.content === 'string' ? file.content : '', 'utf8'),
    }))
}

function clip(value: string, length: number): string {
  return value.length > length ? `${value.slice(0, length - 1)}…` : value
}

function fileNameOf(path: string): string {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index >= 0 ? path.slice(index + 1) : path
}
