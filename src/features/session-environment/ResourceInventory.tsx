import { useMemo, useState } from 'react'
import { isObject } from '../../../shared/is-object.ts'
import type {
  JsonObject,
  SessionEnvironmentResource,
  SessionEnvironmentResourceOwner,
  SessionEnvironmentSnapshot,
  SessionEnvironmentTool,
} from '../../../shared/types.ts'

interface ResourceInventoryProps {
  commands: readonly JsonObject[]
  environment: SessionEnvironmentSnapshot | null
  tools: readonly SessionEnvironmentTool[]
}

type InventoryKind = SessionEnvironmentResource['kind'] | 'toolset'

interface InventoryItem {
  key: string
  kind: InventoryKind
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
}

interface InventoryGroup {
  owner: SessionEnvironmentResourceOwner
  label: string
  items: InventoryItem[]
}

const ownerRank: readonly SessionEnvironmentResourceOwner[] = [
  'livecraft',
  'pi',
  'project',
  'external',
  'sdk',
]

const ownerLabels: Record<SessionEnvironmentResourceOwner, string> = {
  livecraft: 'Livecraft',
  pi: 'Pi',
  project: 'Project',
  external: 'External',
  sdk: 'SDK',
}

/** Unified runtime inventory for tools, extensions, skills, and prompt templates. */
export function ResourceInventory(
  { commands, environment, tools }: ResourceInventoryProps,
) {
  const [query, setQuery] = useState('')
  const [owner, setOwner] = useState<'all' | SessionEnvironmentResourceOwner>('all')
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(
    () => new Set(ownerRank),
  )
  const [expandedResource, setExpandedResource] = useState<string | null>(null)
  const items = useMemo(
    () => buildInventory(environment, commands, tools),
    [commands, environment, tools],
  )
  const activeTools = new Map(tools.map((tool) => [tool.name, tool.active]))
  const normalizedQuery = query.trim().toLowerCase()
  const visibleItems = items.filter((item) => {
    if (owner !== 'all' && item.owner !== owner) return false
    if (!normalizedQuery) return true
    return [
      item.name,
      item.path,
      item.description,
      item.source,
      item.scope,
      item.origin,
      ...(item.commands ?? []),
      ...(item.tools ?? []),
    ]
      .some((value) => value?.toLowerCase().includes(normalizedQuery))
  })
  const groups = groupInventory(visibleItems)
  const resourceCount = items.filter((item) => item.kind !== 'toolset').length
  const activeToolCount = tools.filter((tool) => tool.active).length

  return (
    <section className='environment-section environment-inventory-section'>
      <div className='environment-heading'>
        <h2>Loaded resources</h2>
        <div className='environment-heading-meta'>
          <span className='environment-chip'>
            {resourceCount} resource{resourceCount === 1 ? '' : 's'}
          </span>
          {tools.length > 0 && (
            <span className='environment-chip muted'>
              {activeToolCount}/{tools.length} tools active
            </span>
          )}
          <span
            className='environment-chip muted'
            title='This is the runtime inventory for this Pi session. Files that Pi does not expose as loaded are omitted.'
          >
            Runtime view
          </span>
        </div>
      </div>
      <div className='environment-resource-filters'>
        <input
          aria-label='Filter loaded resources'
          className='environment-filter environment-resource-search'
          onChange={(event) => {
            const next = event.target.value
            setQuery(next)
            setCollapsedGroups(
              new Set(
                next.trim()
                  ? []
                  : owner === 'all'
                  ? ownerRank
                  : ownerRank.filter((candidate) => candidate !== owner),
              ),
            )
          }}
          placeholder='Search resources'
          type='search'
          value={query}
        />
        <select
          aria-label='Filter resource owner'
          className='environment-resource-owner-filter'
          onChange={(event) => {
            const next = event.target.value as 'all' | SessionEnvironmentResourceOwner
            setOwner(next)
            setCollapsedGroups(
              new Set(
                next === 'all' ? ownerRank : ownerRank.filter((candidate) => candidate !== next),
              ),
            )
          }}
          value={owner}
        >
          <option value='all'>All owners</option>
          {ownerRank.map((candidate) => (
            <option key={candidate} value={candidate}>{ownerLabels[candidate]}</option>
          ))}
        </select>
      </div>
      {items.length === 0
        ? (
          <p className='environment-empty'>
            No runtime resources reported yet. Open a Pi session and refresh the environment.
          </p>
        )
        : groups.length === 0
        ? <p className='environment-empty'>No loaded resources match the current filters.</p>
        : (
          <div className='environment-resource-groups'>
            {groups.map((group) => {
              const expanded = !collapsedGroups.has(group.owner)
              return (
                <div className='environment-resource-group' key={group.owner}>
                  <button
                    aria-expanded={expanded}
                    aria-label={`${expanded ? 'Collapse' : 'Expand'} ${group.label} resources`}
                    className='environment-resource-group-toggle'
                    onClick={() =>
                      setCollapsedGroups((current) => {
                        const next = new Set(current)
                        if (next.has(group.owner)) next.delete(group.owner)
                        else next.add(group.owner)
                        return next
                      })}
                    type='button'
                  >
                    <span className='environment-resource-group-title'>
                      <span aria-hidden='true' className='environment-tool-group-chevron'>
                        {expanded ? '⌄' : '›'}
                      </span>
                      {group.label}
                    </span>
                    <span className='environment-resource-group-count'>
                      {group.items.length} item{group.items.length === 1 ? '' : 's'}
                    </span>
                  </button>
                  {expanded && (
                    <div className='environment-resource-items'>
                      {group.items.map((item) => (
                        <InventoryRow
                          activeTools={activeTools}
                          expanded={expandedResource === item.key}
                          item={item}
                          key={item.key}
                          onToggle={() =>
                            setExpandedResource((current) =>
                              current === item.key ? null : item.key
                            )}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
    </section>
  )
}

function InventoryRow(
  { activeTools, expanded, item, onToggle }: {
    activeTools: ReadonlyMap<string, boolean>
    expanded: boolean
    item: InventoryItem
    onToggle: () => void
  },
) {
  const commands = item.commands ?? []
  const itemTools = item.tools ?? []
  const activeCount = itemTools.filter((name) => activeTools.get(name)).length
  const expandable = commands.length > 0 || itemTools.length > 0
  const content = (
    <>
      <span className='environment-resource-name'>{item.name}</span>
      <span className='environment-chip muted'>{kindLabel(item.kind)}</span>
      <span className={statusClass(item, activeCount)}>{resourceStatus(item, activeCount)}</span>
      {expandable && (
        <span aria-hidden='true' className='environment-resource-chevron'>
          {expanded ? '⌄' : '›'}
        </span>
      )}
    </>
  )

  return (
    <div className='environment-resource-row'>
      {expandable
        ? (
          <button
            aria-expanded={expanded}
            className='environment-resource-row-toggle'
            onClick={onToggle}
            type='button'
          >
            {content}
          </button>
        )
        : <div className='environment-resource-row-line'>{content}</div>}
      {item.description && (
        <p className='environment-resource-description' title={item.description}>
          {item.description}
        </p>
      )}
      {item.path && <p className='environment-resource-path' title={item.path}>{item.path}</p>}
      {provenance(item) && <p className='environment-resource-provenance'>{provenance(item)}</p>}
      {expanded && expandable && (
        <div className='environment-resource-details'>
          {commands.length > 0 && (
            <div>
              <span className='environment-resource-detail-label'>Commands</span>
              <div className='environment-resource-chips'>
                {commands.map((command) => (
                  <span className='environment-chip muted' key={command}>
                    {command.startsWith('/') ? command : `/${command}`}
                  </span>
                ))}
              </div>
            </div>
          )}
          {itemTools.length > 0 && (
            <div>
              <span className='environment-resource-detail-label'>Tools</span>
              <div className='environment-resource-tools'>
                {itemTools.map((tool) => {
                  const active = activeTools.get(tool) === true
                  return (
                    <span className='environment-resource-tool' key={tool}>
                      <span>{tool}</span>
                      <span
                        className={active ? 'environment-chip accent' : 'environment-chip warn'}
                      >
                        {active ? 'active' : 'off'}
                      </span>
                    </span>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function buildInventory(
  environment: SessionEnvironmentSnapshot | null,
  commands: readonly JsonObject[],
  tools: readonly SessionEnvironmentTool[],
): InventoryItem[] {
  const items = new Map<string, InventoryItem>()
  const merge = (item: InventoryItem): void => {
    const existing = items.get(item.key)
    if (!existing) {
      items.set(item.key, item)
      return
    }
    existing.description ??= item.description
    existing.path ??= item.path
    existing.source ??= item.source
    existing.scope ??= item.scope
    existing.origin ??= item.origin
    existing.baseDir ??= item.baseDir
    existing.active ??= item.active
    existing.commands = mergeNames(existing.commands, item.commands)
    existing.tools = mergeNames(existing.tools, item.tools)
  }

  for (const resource of environment?.resources ?? []) merge(fromResource(resource))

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

  for (const tool of tools) {
    if (tool.source === 'builtin' || tool.owner === 'pi') {
      merge({
        key: 'toolset:pi',
        kind: 'toolset',
        name: 'Pi built-in tools',
        owner: 'pi',
        description: 'Tools shipped with Pi',
        tools: [tool.name],
      })
    } else if (tool.source === 'sdk' || tool.owner === 'sdk') {
      merge({
        key: 'toolset:sdk',
        kind: 'toolset',
        name: 'SDK tools',
        owner: 'sdk',
        description: 'Tools supplied by the host SDK',
        tools: [tool.name],
      })
    } else {
      const path = tool.sourcePath
      const fallbackPath = tool.sourceName ?? `Unknown extension (${tool.name})`
      merge({
        key: `extension:${path ?? fallbackPath}`,
        kind: 'extension',
        name: path ? resourceNameOf(path) : fallbackPath,
        path,
        owner: tool.owner ?? inferOwner(path, tool.sourceScope),
        source: tool.source,
        scope: tool.sourceScope,
        origin: tool.sourceOrigin,
        baseDir: tool.sourceBaseDir,
        tools: [tool.name],
      })
    }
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
    } else if (command.source === 'skill' || command.source === 'prompt') {
      merge({
        key: `${command.source}:${command.path}`,
        kind: command.source,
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

  return [...items.values()].sort(compareInventoryItems)
}

function fromResource(resource: SessionEnvironmentResource): InventoryItem {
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

function groupInventory(items: readonly InventoryItem[]): InventoryGroup[] {
  return ownerRank.flatMap((candidate) => {
    const owned = items.filter((item) => item.owner === candidate)
    return owned.length > 0
      ? [{ owner: candidate, label: ownerLabels[candidate], items: owned }]
      : []
  })
}

function compareInventoryItems(left: InventoryItem, right: InventoryItem): number {
  const kindRank = (item: InventoryItem): number =>
    item.kind === 'toolset' ? 0 : item.kind === 'extension' ? 1 : item.kind === 'skill' ? 2 : 3
  return ownerRank.indexOf(left.owner) - ownerRank.indexOf(right.owner)
    || kindRank(left) - kindRank(right)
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

function inferOwner(
  path: string | undefined,
  scope: string | undefined,
): SessionEnvironmentResourceOwner {
  if (path?.startsWith('builtin:')) return 'pi'
  const normalized = path?.replace(/\\/g, '/').toLowerCase()
  if (
    normalized?.includes('/pi-livecraft/pi-extensions/')
    || normalized?.includes('/pi-livecraft/pi-skills/')
  ) return 'livecraft'
  if (scope === 'project') return 'project'
  return 'external'
}

function mergeNames(
  current: readonly string[] | undefined,
  additions: readonly string[] | undefined,
): string[] | undefined {
  if (!current?.length && !additions?.length) return undefined
  return [...new Set([...(current ?? []), ...(additions ?? [])])].sort()
}

function kindLabel(kind: InventoryKind): string {
  return kind === 'toolset' ? 'Tools' : `${kind[0].toUpperCase()}${kind.slice(1)}`
}

function resourceStatus(item: InventoryItem, activeCount: number): string {
  if (item.kind === 'toolset' || (item.kind === 'extension' && item.tools?.length))
    return `${activeCount}/${item.tools?.length ?? 0} active`
  if (item.kind === 'extension') return 'loaded'
  if (item.kind === 'skill' && item.active) return 'in prompt'
  return 'available'
}

function statusClass(item: InventoryItem, activeCount: number): string {
  if (
    (item.kind === 'toolset' || item.kind === 'extension')
    && activeCount === 0
    && (item.tools?.length ?? 0) > 0
  ) return 'environment-chip warn'
  if (item.kind === 'skill' && item.active) return 'environment-chip accent'
  return item.kind === 'extension' ? 'environment-chip accent' : 'environment-chip muted'
}

function provenance(item: InventoryItem): string {
  return [...new Set([item.scope, item.origin, item.source].filter(Boolean))].join(' · ')
}
