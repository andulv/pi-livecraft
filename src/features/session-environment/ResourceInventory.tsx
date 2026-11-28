import { useMemo, useState } from 'react'
import type {
  JsonObject,
  SessionEnvironmentResourceOwner,
  SessionEnvironmentSnapshot,
} from '../../../shared/types.ts'
import { formatTokens } from '../composer/composer-utils.ts'
import {
  buildResourceInventory,
  type ResourceInventoryItem,
  type ResourceInventoryKind,
} from './resource-inventory.ts'

interface ResourceInventoryProps {
  commands: readonly JsonObject[]
  environment: SessionEnvironmentSnapshot | null
}

const kindLabels: Record<ResourceInventoryKind, { singular: string; plural: string }> = {
  extension: { singular: 'Extension', plural: 'Extensions' },
  tool: { singular: 'Tool', plural: 'Tools' },
  skill: { singular: 'Skill', plural: 'Skills' },
  prompt: { singular: 'Prompt', plural: 'Prompts' },
}

const kindOrder: readonly ResourceInventoryKind[] = ['extension', 'tool', 'skill', 'prompt']

const ownerLabels: Record<SessionEnvironmentResourceOwner, string> = {
  livecraft: 'Livecraft',
  pi: 'Pi',
  project: 'Project',
  external: 'External',
  sdk: 'SDK',
}

/**
 * Fast, flat runtime overview. The extension view is deliberately the default; tools,
 * skills, and prompts are alternate views rather than duplicates underneath it.
 */
export function ResourceInventory(
  { commands, environment }: ResourceInventoryProps,
) {
  const [kind, setKind] = useState<ResourceInventoryKind>('extension')
  const [query, setQuery] = useState('')
  const [expandedResource, setExpandedResource] = useState<string | null>(null)
  const inventory = useMemo(
    () => buildResourceInventory(environment, commands),
    [commands, environment],
  )
  const activeTools = new Map(
    inventory
      .filter((item) => item.kind === 'tool')
      .map((item) => [item.name, item.active === true]),
  )
  const counts = Object.fromEntries(kindOrder.map((candidate) => [
    candidate,
    inventory.filter((item) => item.kind === candidate).length,
  ])) as Record<ResourceInventoryKind, number>
  const activeToolCount = [...activeTools.values()].filter(Boolean).length
  const normalizedQuery = query.trim().toLowerCase()
  const visibleItems = inventory.filter((item) => {
    if (item.kind !== kind) return false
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

  return (
    <section className='environment-section environment-inventory-section'>
      <div className='environment-heading'>
        <h2>Runtime inventory</h2>
        <div className='environment-heading-meta'>
          <span className='environment-chip'>
            {counts[kind]} {counts[kind] === 1
              ? kindLabels[kind].singular.toLowerCase()
              : kindLabels[kind].plural.toLowerCase()}
          </span>
          {counts.tool > 0 && (
            <span className='environment-chip muted'>
              {activeToolCount}/{counts.tool} tools active
            </span>
          )}
        </div>
      </div>
      <div className='environment-resource-filters'>
        <input
          aria-label={`Filter ${kindLabels[kind].plural.toLowerCase()}`}
          className='environment-filter environment-resource-search'
          onChange={(event) => setQuery(event.target.value)}
          placeholder={`Search ${kindLabels[kind].plural.toLowerCase()}`}
          type='search'
          value={query}
        />
        <select
          aria-label='Resource type'
          className='environment-resource-kind-filter'
          onChange={(event) => {
            setKind(event.target.value as ResourceInventoryKind)
            setQuery('')
            setExpandedResource(null)
          }}
          value={kind}
        >
          {kindOrder.map((candidate) => (
            <option key={candidate} value={candidate}>
              {kindLabels[candidate].plural} ({counts[candidate]})
            </option>
          ))}
        </select>
      </div>
      {visibleItems.length === 0
        ? (
          <p className='environment-empty'>
            {inventory.length === 0
              ? 'No runtime resources reported yet. Refresh once a Pi session is open.'
              : normalizedQuery
              ? `No ${kindLabels[kind].plural.toLowerCase()} match “${query.trim()}”.`
              : `No ${kindLabels[kind].plural.toLowerCase()} loaded in this session.`}
          </p>
        )
        : (
          <div className='environment-resource-list'>
            {visibleItems.map((item) => (
              <InventoryRow
                activeTools={activeTools}
                expanded={expandedResource === item.key}
                item={item}
                key={item.key}
                onToggle={() =>
                  setExpandedResource((current) => current === item.key ? null : item.key)}
              />
            ))}
          </div>
        )}
      <p className='environment-resource-scope-note'>
        Runtime view · installed but unloaded resources are not shown.
      </p>
    </section>
  )
}

function InventoryRow(
  { activeTools, expanded, item, onToggle }: {
    activeTools: ReadonlyMap<string, boolean>
    expanded: boolean
    item: ResourceInventoryItem
    onToggle: () => void
  },
) {
  const commands = item.commands ?? []
  const tools = item.tools ?? []
  const activeCount = tools.filter((name) => activeTools.get(name)).length
  const status = resourceStatus(item, activeCount, tools.length)
  const summary = resourceSummary(item)
  return (
    <div className='environment-resource-row'>
      <button
        aria-expanded={expanded}
        aria-label={`${expanded ? 'Collapse' : 'Expand'} ${displayName(item)}`}
        className='environment-resource-row-toggle'
        onClick={onToggle}
        type='button'
      >
        <span className={`environment-resource-owner ${item.owner}`}>
          {ownerLabels[item.owner]}
        </span>
        <span className='environment-resource-name' title={displayName(item)}>
          {displayName(item)}
        </span>
        {summary && <span className='environment-resource-summary'>{summary}</span>}
        <span className={status.className}>{status.label}</span>
        <span aria-hidden='true' className='environment-resource-chevron'>
          {expanded ? '⌄' : '›'}
        </span>
      </button>
      {expanded && (
        <div className='environment-resource-details'>
          {item.description && (
            <p className='environment-resource-description'>{item.description}</p>
          )}
          {item.path && <p className='environment-resource-path' title={item.path}>{item.path}</p>}
          {provenance(item) && (
            <p className='environment-resource-provenance'>{provenance(item)}</p>
          )}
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
          {tools.length > 0 && (
            <div>
              <span className='environment-resource-detail-label'>Tools</span>
              <div className='environment-resource-tools'>
                {tools.map((tool) => {
                  const active = activeTools.get(tool) === true
                  return (
                    <span className='environment-resource-tool' key={tool}>
                      <span title={tool}>{tool}</span>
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
          {item.kind === 'tool' && item.estimatedContextChars !== undefined && (
            <span className='environment-chip muted'>
              {formatPromptFootprint(item.estimatedContextChars)} estimated
            </span>
          )}
          {item.kind === 'tool' && item.params && item.params.length > 0 && (
            <div className='environment-tool-params'>
              {item.params.map((param) => (
                <div key={param.name}>
                  <b>{param.name}</b>
                  {param
                    .type && (
                    <span className='environment-param-type'>: {param.type}</span>
                  )}
                  {!param.required && (
                    <span className='environment-param-optional'>(optional)</span>
                  )}
                  {param.description && <span>— {param.description}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function displayName(item: ResourceInventoryItem): string {
  return item.kind === 'skill' ? item.name.replace(/^skill:/, '') : item.name
}

function resourceSummary(item: ResourceInventoryItem): string | undefined {
  if (item.kind === 'extension') {
    const commands = item.commands?.length ?? 0
    const tools = item.tools?.length ?? 0
    if (tools) return `${tools} tool${tools === 1 ? '' : 's'}`
    if (commands) return `${commands} cmd${commands === 1 ? '' : 's'}`
  }
  if (item.kind === 'tool' && item.estimatedContextChars !== undefined)
    return `~${formatTokens(Math.ceil(item.estimatedContextChars / 4))} tok`
  return undefined
}

function resourceStatus(
  item: ResourceInventoryItem,
  activeCount: number,
  toolCount: number,
): { label: string; className: string } {
  if (item.kind === 'extension') {
    return {
      label: toolCount > 0 && activeCount > 0 ? 'active' : 'loaded',
      className: toolCount > 0 && activeCount > 0
        ? 'environment-resource-status active'
        : 'environment-resource-status muted',
    }
  }
  if (item.kind === 'tool') {
    return {
      label: item.active ? 'active' : 'off',
      className: item.active
        ? 'environment-resource-status active'
        : 'environment-resource-status off',
    }
  }
  if (item.kind === 'skill') {
    return {
      label: item.active ? 'in prompt' : 'available',
      className: item.active
        ? 'environment-resource-status active'
        : 'environment-resource-status muted',
    }
  }
  return { label: 'loaded', className: 'environment-resource-status muted' }
}

function provenance(item: ResourceInventoryItem): string {
  return [...new Set([item.scope, item.origin, item.source].filter(Boolean))].join(' · ')
}

function formatPromptFootprint(chars: number): string {
  return `~${formatTokens(Math.ceil(chars / 4))} tok · ${formatTokens(chars)} ch`
}
