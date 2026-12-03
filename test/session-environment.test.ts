import assert from 'node:assert/strict'
import test from 'node:test'
import { EnvironmentCache } from '../server/features/session-environment/environment-cache.ts'
import { EnvironmentService } from '../server/features/session-environment/environment-service.ts'
import type { ManagerClient } from '../server/manager-client.ts'
import {
  nextActiveToolSelection,
  parseToolToggleRequest,
  readSavedToolSelection,
} from '../pi-extensions/session-environment-tools.ts'
import {
  buildResourceInventory,
  extensionToolPromptPath,
  findExtensionSettingGroup,
  isDeclaredTool,
} from '../src/features/session-environment/resource-inventory.ts'
import {
  buildPromptSections,
  toolPromptSections,
} from '../src/features/session-environment/context-inspector.ts'

function setStatusEvent(statusText: string): unknown {
  return {
    kind: 'event',
    event: 'pi',
    sessionId: 'session-1',
    data: {
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey: 'pi-livecraft.environment',
      statusText,
    },
  }
}

const fullReport = JSON.stringify({
  protocol: 'pi-livecraft.environment',
  version: 1,
  refreshedAt: 1_000,
  tools: [
    {
      name: 'read',
      description: 'Read file contents',
      active: true,
      exposure: 'direct',
      source: 'builtin',
      owner: 'pi',
      sourceScope: 'temporary',
      params: [{ name: 'path', type: 'string', required: true }],
    },
    {
      name: 'ketch_search',
      active: false,
      exposure: 'codemode',
      source: 'extension',
      owner: 'external',
      sourceName: 'index.ts',
      sourcePath: '/home/user/.pi/agent/extensions/pi-ketch/index.ts',
      sourceScope: 'user',
      sourceOrigin: 'package',
      estimatedContextChars: 1_290,
    },
  ],
  skills: [{
    name: 'skill:ketch',
    path: '/home/user/.pi/agent/skills/ketch/SKILL.md',
    description: 'Search Ketch',
    active: true,
    owner: 'external',
    source: 'auto',
    scope: 'user',
    origin: 'top-level',
  }],
  resources: [
    {
      kind: 'extension',
      name: 'pi-ketch/index.ts',
      path: '/home/user/.pi/agent/extensions/pi-ketch/index.ts',
      owner: 'external',
      source: 'auto',
      scope: 'user',
      origin: 'package',
      commands: ['/ketch'],
      tools: ['ketch_search'],
    },
    {
      kind: 'extension',
      name: 'browser-session.ts',
      path: '/opt/pi-livecraft/pi-extensions/browser-session.ts',
      owner: 'livecraft',
      source: 'cli',
      scope: 'temporary',
    },
  ],
  contextSummary: {
    messageCount: 12,
    userMessages: 4,
    assistantMessages: 4,
    toolResults: 2,
    customMessages: 1,
    compactionSummaries: 1,
    compactions: 1,
    imageParts: 2,
    historyEstimatedTokens: 12_000,
    persistedSystemTokens: 4_000,
  },
  systemPrompt: {
    totalChars: 18_400,
    guidelinesCount: 2,
    guidelinesChars: 120,
    appendChars: 300,
    toolSnippetCount: 8,
    toolSnippetChars: 640,
    text: 'You are Pi, a coding agent…',
    parts: [
      { kind: 'base', source: 'pi', chars: 12, start: 0, end: 12 },
      {
        kind: 'guidelines',
        source: 'extension',
        owner: 'external',
        ownerPath: '/home/user/.pi/agent/extensions/pi-ketch/index.ts',
        ownerName: 'index.ts',
        tools: ['ketch_search'],
        chars: 36,
        start: 12,
        end: 48,
      },
      {
        kind: 'context',
        source: 'project',
        ownerPath: '/repo/AGENTS.md',
        ownerName: 'AGENTS.md',
        chars: 4,
        start: 48,
        end: 52,
      },
    ],
  },
  contextFiles: [{ path: '/repo/AGENTS.md', bytes: 8_400 }],
})

test('accepts the versioned environment payload', () => {
  const cache = new EnvironmentCache()
  assert.equal(cache.receiveManagerEvent(setStatusEvent(fullReport)), true)
  const snapshot = cache.snapshot('session-1', false)
  assert.equal(snapshot.tools.length, 2)
  assert.equal(snapshot.tools[0].name, 'read')
  assert.equal(snapshot.tools[0].exposure, 'direct')
  assert.deepEqual(snapshot.tools[0].params?.[0], { name: 'path', type: 'string', required: true })
  assert.equal(snapshot.tools[1].active, false)
  assert.equal(snapshot.tools[1].exposure, 'codemode')
  assert.equal(snapshot.tools[1].owner, 'external')
  assert.equal(snapshot.tools[1].sourcePath, '/home/user/.pi/agent/extensions/pi-ketch/index.ts')
  assert.equal(snapshot.tools[1].sourceScope, 'user')
  assert.equal(snapshot.tools[1].estimatedContextChars, 1_290)
  assert.deepEqual(snapshot.skills, [{
    name: 'skill:ketch',
    path: '/home/user/.pi/agent/skills/ketch/SKILL.md',
    description: 'Search Ketch',
    active: true,
    owner: 'external',
    source: 'auto',
    scope: 'user',
    origin: 'top-level',
  }])
  assert.deepEqual(snapshot.resources.map((resource) => [resource.owner, resource.name]), [
    ['external', 'pi-ketch/index.ts'],
    ['livecraft', 'browser-session.ts'],
  ])
  assert.deepEqual(snapshot.resources[0].tools, ['ketch_search'])
  assert.deepEqual(snapshot.systemPrompt, {
    totalChars: 18_400,
    guidelinesCount: 2,
    guidelinesChars: 120,
    appendChars: 300,
    toolSnippetCount: 8,
    toolSnippetChars: 640,
    text: 'You are Pi, a coding agent…',
    parts: [
      { kind: 'base', source: 'pi', chars: 12, start: 0, end: 12 },
      {
        kind: 'guidelines',
        source: 'extension',
        owner: 'external',
        ownerPath: '/home/user/.pi/agent/extensions/pi-ketch/index.ts',
        ownerName: 'index.ts',
        tools: ['ketch_search'],
        chars: 36,
        start: 12,
        end: 48,
      },
      {
        kind: 'context',
        source: 'project',
        ownerPath: '/repo/AGENTS.md',
        ownerName: 'AGENTS.md',
        chars: 4,
        start: 48,
        end: 52,
      },
    ],
  })
  assert.deepEqual(snapshot.contextFiles, [{ path: '/repo/AGENTS.md', bytes: 8_400 }])
  assert.equal(snapshot.contextSummary?.historyEstimatedTokens, 12_000)
  assert.equal(snapshot.contextSummary?.imageParts, 2)
  assert.equal(snapshot.updatedAt, 1_000)
  assert.equal(snapshot.refreshing, false)
})

test('preserves a complete registered tool definition through the inventory', () => {
  const cache = new EnvironmentCache()
  const definition = {
    description: 'Long tool description. '.repeat(30) + '\nFinal instruction.',
    parameters: {
      type: 'object',
      required: ['filters'],
      additionalProperties: false,
      properties: {
        filters: {
          type: 'array',
          items: {
            type: 'object',
            properties: { mode: { enum: ['all', 'any'], default: 'all' } },
          },
        },
      },
    },
    promptSnippet: 'Describe the filters.',
    promptGuidelines: ['Choose a mode explicitly for nested filters.'],
  }
  const report = JSON.parse(fullReport)
  report.tools[0].definition = definition
  assert.equal(cache.receiveManagerEvent(setStatusEvent(JSON.stringify(report))), true)
  const snapshot = cache.snapshot('session-1', false)
  assert.deepEqual(snapshot.tools[0].definition, definition)
  const readTool = buildResourceInventory(snapshot, []).find((item) => item.key === 'tool:read')
  assert.deepEqual(readTool?.definition, definition)
})

test('keeps tool summaries when registered definitions are invalid or over budget', () => {
  const cache = new EnvironmentCache()
  const report = JSON.parse(fullReport)
  const base = report.tools[0]
  const fit = { description: 'x'.repeat(60 * 1024), parameters: {} }
  report.tools = [
    { ...base, name: 'invalid', definition: { description: 'Bad schema', parameters: [] } },
    { ...base, name: 'oversize', definition: { ...fit, description: 'x'.repeat(64 * 1024) } },
    ...Array.from(
      { length: 9 },
      (_, index) => ({ ...base, name: `tool-${index}`, definition: fit }),
    ),
  ]
  assert.equal(cache.receiveManagerEvent(setStatusEvent(JSON.stringify(report))), true)
  const { tools } = cache.snapshot('session-1', false)
  assert.equal(tools.length, 11)
  assert.equal(tools.filter((tool) => tool.definition).length, 8)
  for (const tool of [tools[0], tools[1], tools.at(-1)]) {
    assert.equal(tool?.definition, undefined)
    assert.deepEqual(tool?.params, base.params)
  }
})

test('ignores payloads with the wrong protocol, version, or shape', () => {
  const cache = new EnvironmentCache()
  const report = JSON.parse(fullReport)
  const wrongProtocol = JSON.stringify({ ...report, protocol: 'other.protocol' })
  const wrongVersion = JSON.stringify({ ...report, version: 2 })
  const invalidTool = JSON.stringify({
    protocol: 'pi-livecraft.environment',
    version: 1,
    refreshedAt: 1_000,
    tools: [{ name: 'read' }],
  })
  const invalidResource = JSON.stringify({
    protocol: 'pi-livecraft.environment',
    version: 1,
    refreshedAt: 1_000,
    resources: [{ kind: 'extension', name: 'bad', path: '/bad', owner: 'unknown' }],
  })
  const invalidContextSummary = JSON.stringify({
    protocol: 'pi-livecraft.environment',
    version: 1,
    refreshedAt: 1_000,
    contextSummary: { messageCount: -1 },
  })
  for (
    const payload of [
      wrongProtocol,
      wrongVersion,
      invalidTool,
      invalidResource,
      invalidContextSummary,
      '{not json',
    ]
  ) {
    assert.equal(cache.receiveManagerEvent(setStatusEvent(payload)), false)
  }
  assert.equal(cache.snapshot('session-1', true).updatedAt, undefined)
})

test('accepts sizes-only reports without prompt text', () => {
  const cache = new EnvironmentCache()
  // A session start publishes the system-prompt size before options are readable.
  const sizesOnly = JSON.stringify({
    protocol: 'pi-livecraft.environment',
    version: 1,
    refreshedAt: 5_000,
    systemPrompt: { totalChars: 900 },
  })
  assert.equal(cache.receiveManagerEvent(setStatusEvent(sizesOnly)), true)
  const snapshot = cache.snapshot('session-1', false)
  assert.deepEqual(snapshot.systemPrompt, { totalChars: 900 })
})

test('strips prompt parts with invalid offsets but keeps the report', () => {
  const cache = new EnvironmentCache()
  const malformed = JSON.parse(fullReport)
  malformed.systemPrompt.parts = [
    { kind: 'base', source: 'pi', chars: 12, start: 20, end: 5 },
  ]
  assert.equal(cache.receiveManagerEvent(setStatusEvent(JSON.stringify(malformed))), true)
  const snapshot = cache.snapshot('session-1', false)
  // Offsets must never point backwards; the part survives with its size only.
  assert.deepEqual(snapshot.systemPrompt?.parts, [{ kind: 'base', source: 'pi', chars: 12 }])
  assert.equal(snapshot.systemPrompt?.text, 'You are Pi, a coding agent…')
})

test('drops malformed prompt parts but keeps the rest of the report', () => {
  const cache = new EnvironmentCache()
  const malformed = JSON.parse(fullReport)
  malformed.systemPrompt.parts = [
    { kind: 'base', source: 'pi', chars: 5 },
    { kind: '捣', source: 'pi', chars: 5 },
  ]
  assert.equal(cache.receiveManagerEvent(setStatusEvent(JSON.stringify(malformed))), true)
  const snapshot = cache.snapshot('session-1', false)
  assert.equal(snapshot.systemPrompt?.parts, undefined)
  assert.equal(snapshot.systemPrompt?.text, 'You are Pi, a coding agent…')
})

test('ignores status events without a session', () => {
  const cache = new EnvironmentCache()
  const event = setStatusEvent(fullReport) as { sessionId?: unknown }
  delete event.sessionId
  assert.equal(cache.receiveManagerEvent(event), false)
})

test('ignores status events for other keys', () => {
  const cache = new EnvironmentCache()
  const event = setStatusEvent(fullReport) as { data: { statusKey: string } }
  event.data.statusKey = 'pi-livecraft.quotas'
  assert.equal(cache.receiveManagerEvent(event), false)
})

test('keeps the previous section when a newer report omits it', () => {
  const cache = new EnvironmentCache()
  cache.receiveManagerEvent(setStatusEvent(fullReport))
  // Session start publishes tools before a command context can read context files.
  const toolsOnly = JSON.stringify({
    protocol: 'pi-livecraft.environment',
    version: 1,
    refreshedAt: 2_000,
    tools: [{ name: 'bash', active: true, source: 'builtin' }],
  })
  assert.equal(cache.receiveManagerEvent(setStatusEvent(toolsOnly)), true)
  const snapshot = cache.snapshot('session-1', false)
  assert.deepEqual(snapshot.tools.map((tool) => tool.name), ['bash'])
  assert.deepEqual(snapshot.skills.map((skill) => skill.path), [
    '/home/user/.pi/agent/skills/ketch/SKILL.md',
  ])
  assert.deepEqual(snapshot.resources.map((resource) => resource.owner), [
    'external',
    'livecraft',
  ])
  assert.deepEqual(snapshot.contextFiles, [{ path: '/repo/AGENTS.md', bytes: 8_400 }])
  assert.equal(snapshot.contextSummary?.messageCount, 12)
  assert.equal(snapshot.updatedAt, 2_000)
})

test('rejects a report without any section', () => {
  const cache = new EnvironmentCache()
  cache.receiveManagerEvent(setStatusEvent(fullReport))
  const empty = JSON.stringify({
    protocol: 'pi-livecraft.environment',
    version: 1,
    refreshedAt: 3_000,
  })
  assert.equal(cache.receiveManagerEvent(setStatusEvent(empty)), false)
  assert.equal(cache.snapshot('session-1', false).updatedAt, 1_000)
})

test('keeps sessions isolated from each other', () => {
  const cache = new EnvironmentCache()
  cache.receiveManagerEvent(setStatusEvent(fullReport))
  // Another project's session publishes an empty context-file section.
  const otherSession = JSON.stringify({
    protocol: 'pi-livecraft.environment',
    version: 1,
    refreshedAt: 4_000,
    tools: [{ name: 'bash', active: true, source: 'builtin' }],
    contextFiles: [],
  })
  const event = setStatusEvent(otherSession) as { sessionId: string; data: { statusText: string } }
  event.sessionId = 'session-2'
  assert.equal(cache.receiveManagerEvent(event), true)
  const first = cache.snapshot('session-1', false)
  const second = cache.snapshot('session-2', false)
  assert.deepEqual(first.contextFiles, [{ path: '/repo/AGENTS.md', bytes: 8_400 }])
  assert.deepEqual(second.contextFiles, [])
  assert.deepEqual(second.resources, [])
  assert.equal(second.updatedAt, 4_000)
  // A session with no report yet reads empty, not another session's data.
  assert.deepEqual(cache.snapshot('session-3', false).tools, [])
})

test('merges one extension from resource, command, and tool provenance', () => {
  const cache = new EnvironmentCache()
  cache.receiveManagerEvent(setStatusEvent(fullReport))
  const snapshot = cache.snapshot('session-1', false)
  snapshot.tools.push({
    name: 'mcp__example__lookup',
    active: false,
    source: 'builtin',
  })
  const inventory = buildResourceInventory(snapshot, [
    {
      name: 'ketch-info',
      source: 'extension',
      sourceInfo: {
        path: '/home/user/.pi/agent/extensions/pi-ketch/index.ts',
        source: 'auto',
        scope: 'user',
        origin: 'package',
      },
    },
    {
      name: 'mcp',
      source: 'extension',
      sourceInfo: {
        path: 'builtin:mcp',
        source: 'builtin',
        scope: 'temporary',
        origin: 'top-level',
      },
    },
    {
      name: 'skill:ketch',
      source: 'skill',
      description: 'Search Ketch',
      sourceInfo: {
        path: '/home/user/.pi/agent/skills/ketch/SKILL.md',
        source: 'auto',
        scope: 'user',
        origin: 'top-level',
      },
    },
  ])
  const extensions = inventory.filter((item) => item.kind === 'extension')
  assert.equal(
    extensions
      .filter((item) => item.path === '/home/user/.pi/agent/extensions/pi-ketch/index.ts')
      .length,
    1,
  )
  const ketch = extensions.find((item) =>
    item.path === '/home/user/.pi/agent/extensions/pi-ketch/index.ts'
  )
  assert.deepEqual(ketch?.commands, ['/ketch', 'ketch-info'])
  assert.deepEqual(ketch?.tools, ['ketch_search'])
  const mcp = extensions.find((item) => item.path === 'builtin:mcp')
  assert.deepEqual(mcp?.commands, ['mcp'])
  assert.deepEqual(mcp?.tools, ['mcp__example__lookup'])
  assert.equal(inventory.find((item) => item.name === 'mcp__example__lookup')?.owner, 'pi')
  const toolNames = inventory.filter((item) => item.kind === 'tool').map((item) => item.name)
  assert.equal(new Set(toolNames).size, toolNames.length)
  assert.equal(inventory.filter((item) => item.kind === 'skill').length, 1)
  assert.equal(inventory.some((item) => item.key.startsWith('toolset:')), false)
})

test('context inventory omits prompt templates from environment reports and command snapshots', () => {
  const cache = new EnvironmentCache()
  cache.receiveManagerEvent(setStatusEvent(fullReport))
  const snapshot = cache.snapshot('session-1', false)
  snapshot.resources.push({
    kind: 'prompt',
    name: 'draft',
    path: '/repo/.pi/prompts/draft.md',
    owner: 'project',
  })
  const inventory = buildResourceInventory(snapshot, [{
    name: 'review',
    source: 'prompt',
    sourceInfo: { path: '/repo/.pi/prompts/review.md', scope: 'project' },
  }])
  assert.deepEqual(
    new Set(inventory.map((item) => item.kind)),
    new Set(['extension', 'tool', 'skill']),
  )
  assert.equal(inventory.some((item) => item.name === 'draft' || item.name === 'review'), false)
})

test('tool declaration preview respects Pi loadout hiding with an active-set fallback', () => {
  const report = JSON.parse(fullReport)
  const base = report.tools[0]
  report.tools = [
    { ...base, name: 'not_declared', active: true, declared: false },
    { ...base, name: 'declared', declared: true, exposure: 'model-only' },
    { ...base, name: 'legacy_active' },
    { ...base, name: 'inactive', active: false },
    { ...base, name: 'hidden', exposure: 'hidden' },
  ]
  const cache = new EnvironmentCache()
  assert.equal(cache.receiveManagerEvent(setStatusEvent(JSON.stringify(report))), true)
  const { tools } = cache.snapshot('session-1', false)
  assert.equal(tools[0].declared, false)
  assert.deepEqual(tools.filter(isDeclaredTool).map((tool) => tool.name), [
    'declared',
    'legacy_active',
  ])
})

test('extension footprint combines unique active tool definitions and attributed prompt sizes', () => {
  const cache = new EnvironmentCache()
  cache.receiveManagerEvent(setStatusEvent(fullReport))
  const snapshot = cache.snapshot('session-1', false)
  const search = snapshot.tools.find((tool) => tool.name === 'ketch_search')
  assert.ok(search?.sourcePath)
  const path = search.sourcePath
  search.active = true
  snapshot.tools.push(
    { ...search, name: 'off', active: false },
    { ...search, name: 'hidden', exposure: 'hidden' },
    { ...search, name: 'concealed', declared: false },
    { ...search, name: 'unmeasured', estimatedContextChars: undefined },
  )
  snapshot.resources.find((resource) => resource.path === path)?.tools?.push('ketch_search')
  snapshot.systemPrompt = {
    totalChars: 400,
    parts: [
      { kind: 'guidelines', source: 'extension', ownerPath: path, chars: 35 },
      { kind: 'snippets', source: 'extension', ownerPath: path, chars: 24 },
      { kind: 'guidelines', source: 'extension', ownerPath: '/another/index.ts', chars: 240 },
      { kind: 'guidelines', source: 'session', ownerPath: path, chars: 80 },
    ],
  }
  const extensions = () =>
    buildResourceInventory(snapshot, []).filter((item) => item.kind === 'extension')
  assert.equal(extensions().find((item) => item.path === path)?.estimatedContextChars, 1_349)
  assert.equal(
    extensions().find((item) => item.name === 'browser-session.ts')?.estimatedContextChars,
    undefined,
  )
  search.active = false
  assert.equal(extensions().find((item) => item.path === path)?.estimatedContextChars, 59)
})

test('matches extension setting groups by source path or stable extension identity', () => {
  const inventory = buildResourceInventory(null, [
    {
      name: 'livecraft-quotas',
      source: 'extension',
      sourceInfo: {
        path: '/home/anders/source/agent/pi-livecraft/pi-extensions/quotas.ts',
        source: 'cli',
        scope: 'temporary',
        origin: 'top-level',
      },
    },
    {
      name: 'subagent_repo_explore',
      source: 'extension',
      sourceInfo: {
        path: '/home/anders/source/agent/pi-livecraft/pi-extensions/shub-agents/index.ts',
        source: 'cli',
        scope: 'temporary',
        origin: 'top-level',
      },
    },
  ])
  const quotas = inventory.find((item) => item.name === 'quotas.ts')
  const shub = inventory.find((item) => item.name === 'shub-agents/index.ts')
  assert.ok(quotas)
  assert.ok(shub)
  const quotaGroup = {
    name: 'livecraft-quotas',
    settings: [{ id: 'enabled', label: 'Enabled', type: 'boolean' as const }],
  }
  const shubGroup = {
    name: 'shub-agents',
    sourcePath: '/home/anders/source/agent/pi-livecraft/pi-extensions/shub-agents/index.ts',
    settings: [{ id: 'piExecutable', label: 'Pi executable', type: 'string' as const }],
  }
  assert.equal(findExtensionSettingGroup(quotas, [quotaGroup, shubGroup]), quotaGroup)
  assert.equal(findExtensionSettingGroup(shub, [quotaGroup, shubGroup]), shubGroup)
})

test('validates and updates one active tool selection', () => {
  assert.deepEqual(parseToolToggleRequest('{"tool":"read","active":false}'), {
    tool: 'read',
    active: false,
  })
  assert.equal(parseToolToggleRequest('{"tool":"read"}'), undefined)
  const definitions = [
    { name: 'read', exposure: 'direct' },
    { name: 'mcp_lookup', exposure: 'deferred' },
    { name: 'internal', exposure: 'hidden' },
  ]
  assert.deepEqual(nextActiveToolSelection(definitions, ['read'], 'mcp_lookup', true), [
    'read',
    'mcp_lookup',
  ])
  assert.deepEqual(nextActiveToolSelection(definitions, ['read'], 'read', false), [])
  assert.throws(
    () => nextActiveToolSelection(definitions, ['read'], 'internal', true),
    /cannot be activated/,
  )
  assert.throws(
    () => nextActiveToolSelection(definitions, ['read'], 'missing', true),
    /Unknown Pi tool/,
  )
  assert.deepEqual(
    readSavedToolSelection([
      { type: 'custom', customType: 'pi-livecraft.tools', data: { activeTools: ['read'] } },
      { type: 'message' },
      { type: 'custom', customType: 'pi-livecraft.tools', data: { activeTools: ['mcp_lookup'] } },
    ]),
    ['mcp_lookup'],
  )
})

test('environment service sends the private tool toggle command and returns its report', async () => {
  let service: EnvironmentService
  const requests: unknown[] = []
  const manager = {
    async request(request: unknown) {
      requests.push(request)
      service.receiveManagerEvent({
        kind: 'event',
        event: 'pi',
        sessionId: 'session-1',
        data: {
          type: 'extension_ui_request',
          method: 'setStatus',
          statusKey: 'pi-livecraft.environment',
          statusText: JSON.stringify({
            protocol: 'pi-livecraft.environment',
            version: 1,
            refreshedAt: 8_000,
            tools: [{ name: 'read', active: false, exposure: 'direct', source: 'builtin' }],
          }),
        },
      } as never)
      return { success: true }
    },
  } as unknown as ManagerClient
  service = new EnvironmentService(manager)
  const snapshot = await service.setToolActive('session-1', 'read', false)
  assert.equal(snapshot.tools[0]?.active, false)
  assert.equal(snapshot.updatedAt, 8_000)
  assert.deepEqual(requests, [{
    action: 'command',
    sessionId: 'session-1',
    command: {
      type: 'prompt',
      message: '/livecraft-set-tool {"tool":"read","active":false}',
    },
  }])
})

test('prompt sections preserve the exact assembled text and owner offsets', () => {
  const prompt = {
    totalChars: 27,
    text: 'Pi baseExtensionProject tail',
    parts: [
      { kind: 'base' as const, source: 'pi' as const, chars: 7, start: 0, end: 7 },
      {
        kind: 'guidelines' as const,
        source: 'extension' as const,
        owner: 'external' as const,
        ownerPath: '/home/user/.pi/agent/extensions/example.ts',
        ownerName: 'example.ts',
        chars: 9,
        start: 7,
        end: 16,
      },
      {
        kind: 'context' as const,
        source: 'project' as const,
        ownerPath: '/repo/AGENTS.md',
        ownerName: 'AGENTS.md',
        chars: 7,
        start: 16,
        end: 23,
      },
    ],
  }
  const sections = buildPromptSections(prompt)
  assert.ok(sections)
  assert.equal(sections.map((section) => section.text).join(''), prompt.text)
  assert.equal(sections[1].label, 'External extension · example.ts · Guidelines')
  assert.equal(sections[0].label, 'Source not reported')
  assert.equal(sections[2].label, 'Context file · AGENTS.md')
})

test('tool links point to reported prompt spans, including snippets grouped under one owner', () => {
  const first = 'read: Read a file.\n'
  const second = 'edit: Edit a file.\n'
  const rule = 'Use edit for targeted changes.\n'
  const text = first + second + rule + 'Never assume a mention of bash is a tool snippet.'
  const sections = buildPromptSections({
    text,
    totalChars: text.length,
    parts: [
      {
        kind: 'snippets',
        source: 'pi',
        tools: ['read'],
        chars: first.length,
        start: 0,
        end: first.length,
      },
      {
        kind: 'snippets',
        source: 'pi',
        tools: ['edit'],
        chars: second.length,
        start: first.length,
        end: first.length + second.length,
      },
      {
        kind: 'guidelines',
        source: 'pi',
        tools: ['edit'],
        chars: rule.length,
        start: first.length + second.length,
        end: first.length + second.length + rule.length,
      },
    ],
  })
  assert.ok(sections)
  assert.equal(sections.map((section) => section.text).join(''), text)
  assert.deepEqual(toolPromptSections(sections, 'read').map(({ index }) => index), [0])
  assert.deepEqual(toolPromptSections(sections, 'edit').map(({ index }) => index), [0, 1])
  assert.deepEqual(toolPromptSections(sections, 'bash'), [])
})

test('next-run prompt labels known sections without guessing the owner of other text', () => {
  const cache = new EnvironmentCache()
  const prefix = 'Text of unreported origin.\n\n'
  const checks = '<checks>\nUse project checks.\n</checks>'
  const cwd = '<cwd>\n/repo\n</cwd>'
  const text = `${prefix}${checks}\n\n${cwd}`
  const report = JSON.parse(fullReport)
  report.systemPrompt = {
    text,
    totalChars: text.length,
    parts: [
      {
        kind: 'custom',
        sectionName: '<checks>',
        source: 'session',
        chars: checks.length,
        start: prefix.length,
        end: prefix.length + checks.length,
      },
      {
        kind: 'base',
        sectionName: 'Working directory',
        source: 'pi',
        chars: cwd.length,
        start: text.length - cwd.length,
        end: text.length,
      },
    ],
  }
  assert.equal(cache.receiveManagerEvent(setStatusEvent(JSON.stringify(report))), true)
  const prompt = cache.snapshot('session-1', false).systemPrompt
  assert.ok(prompt)
  const sections = buildPromptSections(prompt)
  assert.ok(sections)
  assert.equal(sections.map((section) => section.text).join(''), text)
  assert.deepEqual(sections.map((section) => section.label), [
    'Source not reported',
    '<checks> · Source not reported',
    'Pi · Working directory',
  ])
  const withoutParts = buildPromptSections({ text, totalChars: text.length })
  assert.equal(withoutParts?.[0]?.label, 'Source not reported')
  assert.equal(withoutParts?.[0]?.text, text)
})

test('extension prompt contributions match only attributed tool text by canonical path', () => {
  const path = '/example/extensions/index.ts'
  const text = 'RulesSnippetCustomOtherSamePathUnknown'
  const sections = buildPromptSections({
    text,
    totalChars: text.length,
    parts: [
      { kind: 'guidelines', source: 'extension', ownerPath: path, chars: 5, start: 0, end: 5 },
      { kind: 'snippets', source: 'extension', ownerPath: path, chars: 7, start: 5, end: 12 },
      { kind: 'custom', source: 'extension', ownerPath: path, chars: 6, start: 12, end: 18 },
      {
        kind: 'guidelines',
        source: 'extension',
        ownerPath: '/other/extensions/index.ts',
        chars: 5,
        start: 18,
        end: 23,
      },
      { kind: 'guidelines', source: 'session', ownerPath: path, chars: 8, start: 23, end: 31 },
      { kind: 'guidelines', source: 'extension', chars: 7, start: 31, end: 38 },
    ],
  })
  assert.ok(sections)
  assert.deepEqual(
    sections.filter((section) => extensionToolPromptPath(section) === path).map((section) =>
      section.text
    ),
    ['Rules', 'Snippet'],
  )
  assert.equal(extensionToolPromptPath(sections[5]), undefined)
})

test('snapshot reports session requirement and refresh state', () => {
  const cache = new EnvironmentCache()
  assert.equal(cache.snapshot('session-1', true).sessionRequired, true)
  cache.setRefreshing('session-1', true)
  assert.equal(cache.snapshot('session-1', false).refreshing, true)
  assert.equal(cache.snapshot('session-2', false).refreshing, false)
  cache.receiveManagerEvent(setStatusEvent(fullReport))
  assert.equal(cache.snapshot('session-1', false).refreshing, false)
})
