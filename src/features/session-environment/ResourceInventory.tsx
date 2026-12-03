import { useMemo, useState } from 'react'
import type {
  ExtensionSettingGroup,
  ExtensionSettingsSnapshot,
} from '../../../shared/extension-settings.ts'
import type {
  JsonObject,
  SessionEnvironmentResourceOwner,
  SessionEnvironmentSnapshot,
} from '../../../shared/types.ts'
import { Tooltip } from '../../components/Tooltip.tsx'
import { formatTokens } from '../composer/composer-utils.ts'
import { buildPromptSections, type PromptSection } from './context-inspector.ts'
import {
  buildResourceInventory,
  extensionToolPromptPath,
  findExtensionSettingGroup,
  type ResourceInventoryItem,
  type ResourceInventoryKind,
} from './resource-inventory.ts'

interface ResourceInventoryProps {
  commands: readonly JsonObject[]
  environment: SessionEnvironmentSnapshot | null
  extensionSettings: ExtensionSettingsSnapshot | null
  toolsLocked: boolean
  toolsLockedReason?: string
  onInspectPrompt: (extensionPath: string) => void
  onOpenSettings: (extensionGroup: string) => void
  onToolActiveChange: (tool: string, active: boolean) => Promise<void>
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
  {
    commands,
    environment,
    extensionSettings,
    toolsLocked,
    toolsLockedReason,
    onInspectPrompt,
    onOpenSettings,
    onToolActiveChange,
  }: ResourceInventoryProps,
) {
  const [kind, setKind] = useState<ResourceInventoryKind>('extension')
  const [query, setQuery] = useState('')
  const [expandedResource, setExpandedResource] = useState<string | null>(null)
  const [updatingTool, setUpdatingTool] = useState<string | null>(null)
  const [activeOverrides, setActiveOverrides] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  )
  const inventory = useMemo(
    () => buildResourceInventory(environment, commands),
    [commands, environment],
  )
  const systemPrompt = kind === 'extension' && expandedResource
    ? environment?.systemPrompt
    : undefined
  const promptSections = useMemo(
    () => systemPrompt ? buildPromptSections(systemPrompt) : null,
    [systemPrompt],
  )
  const toolItems = useMemo(
    () =>
      new Map(inventory.filter((item) => item.kind === 'tool').map((item) => [item.name, item])),
    [inventory],
  )
  const activeTools = new Map(
    [...toolItems].map(([name, item]) => [name, activeOverrides.get(name) ?? item.active === true]),
  )
  const changeToolActive = async (tool: string, active: boolean): Promise<void> => {
    if (toolsLocked || updatingTool) return
    setUpdatingTool(tool)
    setActiveOverrides((current) => new Map(current).set(tool, active))
    try {
      await onToolActiveChange(tool, active)
    } finally {
      setActiveOverrides((current) => {
        const next = new Map(current)
        next.delete(tool)
        return next
      })
      setUpdatingTool(null)
    }
  }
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
                onInspectPrompt={onInspectPrompt}
                onOpenSettings={onOpenSettings}
                onToolActiveChange={changeToolActive}
                promptContributions={expandedResource === item.key && item.kind === 'extension'
                    && item.path
                  ? promptSections?.filter((section) =>
                    extensionToolPromptPath(section) === item.path
                  )
                  : undefined}
                toolItems={toolItems}
                toolsLocked={toolsLocked}
                toolsLockedReason={toolsLockedReason}
                updatingTool={updatingTool}
                onToggle={() =>
                  setExpandedResource((current) => current === item.key ? null : item.key)}
                settingsGroup={findExtensionSettingGroup(item, extensionSettings?.groups ?? [])}
              />
            ))}
          </div>
        )}
      <p className='environment-resource-scope-note'>
        Runtime view · installed but unloaded resources are not shown.
        {kind === 'extension' && ' Per-turn prompt changes are not tracked here.'}
      </p>
    </section>
  )
}

function InventoryRow(
  {
    activeTools,
    expanded,
    item,
    onInspectPrompt,
    onOpenSettings,
    onToggle,
    onToolActiveChange,
    promptContributions,
    settingsGroup,
    toolItems,
    toolsLocked,
    toolsLockedReason,
    updatingTool,
  }: {
    activeTools: ReadonlyMap<string, boolean>
    expanded: boolean
    item: ResourceInventoryItem
    onInspectPrompt: (extensionPath: string) => void
    onOpenSettings: (extensionGroup: string) => void
    onToggle: () => void
    onToolActiveChange: (tool: string, active: boolean) => Promise<void>
    promptContributions?: readonly PromptSection[]
    settingsGroup?: ExtensionSettingGroup
    toolItems: ReadonlyMap<string, ResourceInventoryItem>
    toolsLocked: boolean
    toolsLockedReason?: string
    updatingTool: string | null
  },
) {
  const commands = item.commands ?? []
  const tools = item.tools ?? []
  const activeCount = tools.filter((name) => activeTools.get(name)).length
  const status = resourceStatus(item, activeCount, tools.length)
  const summary = resourceSummary(item)
  return (
    <div className='environment-resource-row'>
      <div className='environment-resource-row-main'>
        <button
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${displayName(item)}`}
          className={`environment-resource-row-toggle${item.kind === 'tool' ? ' tool' : ''}`}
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
          {item.kind !== 'tool' && <span className={status.className}>{status.label}</span>}
          <span aria-hidden='true' className='environment-resource-chevron'>
            {expanded ? '⌄' : '›'}
          </span>
        </button>
        {item.kind === 'tool' && (
          <ToolToggle
            active={activeTools.get(item.name) === true}
            disabled={toolsLocked || updatingTool !== null}
            disabledReason={toolsLocked ? toolsLockedReason : undefined}
            item={item}
            onChange={(active) => void onToolActiveChange(item.name, active)}
            updating={updatingTool === item.name}
          />
        )}
        {settingsGroup && (
          <Tooltip label={`Open settings for ${settingsGroup.name}`}>
            <button
              aria-label={`Open settings for ${settingsGroup.name}`}
              className='environment-resource-settings'
              onClick={() => onOpenSettings(settingsGroup.name)}
              type='button'
            >
              <SettingsIcon />
            </button>
          </Tooltip>
        )}
      </div>
      {expanded && (
        <div className='environment-resource-details'>
          {item.kind !== 'tool' && item.description && (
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
                  const definition = toolItems.get(tool)
                  const active = activeTools.get(tool) === true
                  return (
                    <span className='environment-resource-tool' key={tool}>
                      <span title={tool}>{tool}</span>
                      {definition
                        ? (
                          <ToolToggle
                            active={active}
                            disabled={toolsLocked || updatingTool !== null}
                            disabledReason={toolsLocked ? toolsLockedReason : undefined}
                            item={definition}
                            onChange={(next) => void onToolActiveChange(tool, next)}
                            updating={updatingTool === tool}
                          />
                        )
                        : (
                          <span
                            className={active ? 'environment-chip accent' : 'environment-chip warn'}
                          >
                            {active ? 'active' : 'off'}
                          </span>
                        )}
                    </span>
                  )
                })}
              </div>
            </div>
          )}
          {item.kind === 'extension' && item.estimatedContextChars !== undefined && (
            <div>
              <span className='environment-resource-detail-label'>Estimated context</span>
              <span className='environment-chip muted'>
                {formatEstimatedTokens(item.estimatedContextChars)}
              </span>
              <p className='environment-resource-scope-note'>
                Active tool definitions and attributed prompt text.
              </p>
            </div>
          )}
          {item.kind === 'extension' && (
            <ExtensionPromptContributions
              extensionPath={item.path}
              onInspectPrompt={onInspectPrompt}
              sections={promptContributions}
            />
          )}
          {item.kind === 'tool' && (
            <div className='environment-resource-chips'>
              {item.exposure && (
                <Tooltip label={toolExposureHint(item.exposure)}>
                  <span className='environment-chip muted'>{item.exposure}</span>
                </Tooltip>
              )}
              {item.estimatedContextChars !== undefined && (
                <span className='environment-chip muted'>
                  {formatPromptFootprint(item.estimatedContextChars)} estimated
                </span>
              )}
            </div>
          )}
          {item.kind === 'tool' && <ToolDefinitionDetails item={item} />}
        </div>
      )}
    </div>
  )
}

function ToolDefinitionDetails({ item }: { item: ResourceInventoryItem }) {
  const { definition, params } = item
  const description = definition?.description ?? item.description
  const active = item.active && item.exposure !== 'hidden'
  return (
    <>
      <div>
        <span className='environment-resource-detail-label'>Registered tool definition</span>
        <p className='environment-tool-text'>
          <strong>{item.name}</strong>
        </p>
        <p className='environment-resource-scope-note'>
          {!definition
            ? 'Full definition not available in this reading. Showing the reported summary.'
            : active
            ? 'From Pi’s tool registry. Provider payloads may differ.'
            : 'Not directly declared in this reading. Showing the registered definition.'}
        </p>
      </div>
      {description && (
        <div>
          <span className='environment-resource-detail-label'>Description</span>
          <p className='environment-tool-text'>{description}</p>
        </div>
      )}
      {definition
        ? (
          <div>
            <span className='environment-resource-detail-label'>Arguments · JSON Schema</span>
            <pre
              aria-label='Argument schema'
              className='environment-tool-params environment-tool-schema'
              role='region'
              tabIndex={0}
            >
              {JSON.stringify(definition.parameters, null, 2)}
            </pre>
          </div>
        )
        : params && params.length > 0 && (
          <div>
            <span className='environment-resource-detail-label'>Argument summary</span>
            <div className='environment-tool-params'>
              {params.map((param) => (
                <div key={param.name}>
                  <b>{param.name}</b>
                  {param.type && <span className='environment-param-type'>: {param.type}</span>}
                  {!param.required && (
                    <span className='environment-param-optional'>(optional)</span>
                  )}
                  {param.description && <span>— {param.description}</span>}
                </div>
              ))}
            </div>
          </div>
        )}
      {definition?.promptSnippet && (
        <div>
          <span className='environment-resource-detail-label'>Prompt snippet</span>
          <p className='environment-tool-text'>{definition.promptSnippet}</p>
        </div>
      )}
      {!!definition?.promptGuidelines?.length && (
        <div>
          <span className='environment-resource-detail-label'>Prompt guidelines</span>
          <ul className='environment-tool-text environment-tool-guidelines'>
            {definition.promptGuidelines.map((guideline, index) => (
              <li key={index}>{guideline}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}

function ExtensionPromptContributions(
  { extensionPath, onInspectPrompt, sections }: {
    extensionPath?: string
    onInspectPrompt: (extensionPath: string) => void
    sections?: readonly PromptSection[]
  },
) {
  return (
    <div>
      <span className='environment-resource-detail-label'>Prompt contributions</span>
      {extensionPath && sections?.length
        ? (
          <>
            <ul className='environment-prompt-contributions'>
              {sections.map((section, index) => (
                <li key={`${section.kind}:${index}`}>
                  <strong>{section.kind === 'guidelines' ? 'Guidelines' : 'Tool snippets'}</strong>
                  <p>{section.text.trim()}</p>
                </li>
              ))}
            </ul>
            <button
              className='environment-inspect-button'
              onClick={() => onInspectPrompt(extensionPath)}
              type='button'
            >
              Open in context inspector
            </button>
          </>
        )
        : (
          <p className='environment-resource-scope-note'>
            No tool text attributed in this reading.
          </p>
        )}
    </div>
  )
}

function ToolToggle(
  { active, disabled, disabledReason, item, onChange, updating }: {
    active: boolean
    disabled: boolean
    disabledReason?: string
    item: ResourceInventoryItem
    onChange: (active: boolean) => void
    updating: boolean
  },
) {
  const hidden = item.exposure === 'hidden'
  const indirectlyCallable = item.exposure === 'codemode' || item.exposure === 'deferred'
  const unavailable = hidden || disabled
  const hint = hidden
    ? 'This tool is hidden and cannot be activated.'
    : disabled
    ? disabledReason ?? 'Wait for the current tool change to finish.'
    : active
    ? 'Remove this tool from the current model tool set.'
    : indirectlyCallable
    ? 'Declare this tool to the model. It remains callable indirectly while off.'
    : 'Declare this tool to the model for this session.'
  return (
    <Tooltip label={hint}>
      <label
        aria-busy={updating || undefined}
        className='environment-tool-switch'
        title={hint}
      >
        <input
          aria-label={`${active ? 'Disable' : 'Enable'} ${item.name} for this session`}
          checked={active}
          disabled={unavailable}
          onChange={(event) => onChange(event.target.checked)}
          role='switch'
          type='checkbox'
        />
        <span aria-hidden='true' className='environment-tool-switch-track'>
          <span className='environment-tool-switch-thumb' />
        </span>
      </label>
    </Tooltip>
  )
}

function SettingsIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='14'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.6'
      viewBox='0 0 24 24'
      width='14'
    >
      <path d='M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z' />
      <path d='m19.4 15 .1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.9 1.9 0 0 0-3.2 1.3v.2a2 2 0 1 1-4 0v-.2a1.9 1.9 0 0 0-3.2-1.3l.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.9 1.9 0 0 0 2.2 12a1.9 1.9 0 0 0 1.2-3.2l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.9 1.9 0 0 0 3.2-1.3v-.2a2 2 0 1 1 4 0v.2a1.9 1.9 0 0 0 3.2 1.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.9 1.9 0 0 0 20.8 12a1.9 1.9 0 0 0-1.4 3Z' />
    </svg>
  )
}

function displayName(item: ResourceInventoryItem): string {
  return item.kind === 'skill' ? item.name.replace(/^skill:/, '') : item.name
}

function resourceSummary(item: ResourceInventoryItem): string | undefined {
  const estimate = item.estimatedContextChars === undefined
    ? undefined
    : formatEstimatedTokens(item.estimatedContextChars)
  if (item.kind !== 'extension') return estimate
  const commands = item.commands?.length ?? 0
  const tools = item.tools?.length ?? 0
  const count = tools
    ? `${tools} tool${tools === 1 ? '' : 's'}`
    : commands
    ? `${commands} cmd${commands === 1 ? '' : 's'}`
    : undefined
  return count && estimate ? `${count} · ${estimate}` : count ?? estimate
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

function toolExposureHint(exposure: NonNullable<ResourceInventoryItem['exposure']>): string {
  if (exposure === 'hidden') return 'Registered but unreachable; Pi ignores activation.'
  if (exposure === 'codemode')
    return 'Callable from codemode scripts while off; the switch controls direct model declaration.'
  if (exposure === 'deferred')
    return 'Searchable and indirectly callable while off; the switch controls direct model declaration.'
  if (exposure === 'model-only')
    return 'Declared to the model while active, but not callable by nested tools.'
  return 'Declared and callable directly while active.'
}

function provenance(item: ResourceInventoryItem): string {
  return [...new Set([item.scope, item.origin, item.source].filter(Boolean))].join(' · ')
}

function formatEstimatedTokens(chars: number): string {
  return `~${formatTokens(Math.ceil(chars / 4))} tok`
}

function formatPromptFootprint(chars: number): string {
  return `${formatEstimatedTokens(chars)} · ${formatTokens(chars)} ch`
}
