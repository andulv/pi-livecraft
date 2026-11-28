import { useMemo, useState } from 'react'
import { Tooltip } from '../../components/Tooltip.tsx'
import type { ExtensionSettingsSnapshot } from '../../../shared/extension-settings.ts'
import { isObject } from '../../../shared/is-object.ts'
import type {
  JsonObject,
  SessionEnvironmentPromptPart,
  SessionEnvironmentSnapshot,
  SessionEnvironmentSystemPrompt,
  SessionStats,
} from '../../../shared/types.ts'
import { formatTokens } from '../composer/composer-utils.ts'
import { inferResourceOwner } from './resource-inventory.ts'
import { ResourceInventory } from './ResourceInventory.tsx'

/**
 * Shows the selected session's context and a flat, non-repeating runtime inventory.
 * Extension, tool, skill, and prompt detail are alternate views of the same source data.
 */
export function SessionEnvironmentWidget(
  {
    commands,
    environment,
    extensionSettings,
    onOpenSettings,
    onRefresh,
    onToolActiveChange,
    sessionId,
    shubAgentName,
    stats,
    state,
  }: {
    commands: readonly JsonObject[]
    environment: SessionEnvironmentSnapshot | null
    extensionSettings: ExtensionSettingsSnapshot | null
    onOpenSettings: (extensionGroup: string) => void
    onRefresh: () => Promise<void>
    onToolActiveChange: (tool: string, active: boolean) => Promise<void>
    sessionId: string
    shubAgentName?: string
    stats: SessionStats | null
    state: JsonObject | null
  },
) {
  const [refreshing, setRefreshing] = useState(false)
  const [promptSectionExpanded, setPromptSectionExpanded] = useState(false)
  const model = readModel(state)
  const context = readContextUsage(stats)
  const systemPrompt = environment?.systemPrompt
  const promptSections = useMemo(
    () => (systemPrompt ? buildPromptSections(systemPrompt) : null),
    [systemPrompt],
  )

  /** Keeps the button disabled until the manual refresh completes, whether success or error. */
  async function refresh(): Promise<void> {
    setRefreshing(true)
    try {
      await onRefresh()
    } finally {
      setRefreshing(false)
    }
  }

  if (shubAgentName) {
    return (
      <>
        <header className='widget-header environment-header'>
          <div>
            <strong>Session environment</strong>
            <span>Isolated subagent run</span>
          </div>
        </header>
        <div className='widget-content environment-content'>
          <p className='environment-empty'>
            {`Isolated subagent run (${shubAgentName}). It ran with only its declared tools — no extensions, context files, or skills. Reopening the session spawns an ordinary viewer process, so its environment is not shown here.`}
          </p>
        </div>
      </>
    )
  }

  return (
    <>
      <header className='widget-header environment-header'>
        <div>
          <strong>Session environment</strong>
          <span>
            {environment?.updatedAt
              ? `Updated ${formatRelativeDate(environment.updatedAt)}`
              : commands.length > 0
              ? 'Command snapshot'
              : 'No reading'}
          </span>
        </div>
        <Tooltip label='Refresh runtime inventory'>
          <button
            aria-label='Refresh session environment'
            className='git-refresh'
            disabled={refreshing || environment?.refreshing || environment?.sessionRequired}
            onClick={() => void refresh()}
            type='button'
          >
            ↻
          </button>
        </Tooltip>
      </header>
      <div
        aria-busy={refreshing || environment?.refreshing || false}
        className='widget-content environment-content'
      >
        <section className='environment-section compact'>
          <div className='environment-heading'>
            <h2>Context</h2>
            {context && <span className='environment-chip'>{context.label}</span>}
          </div>
          {model && (
            <div className='environment-kv'>
              <span className='environment-key'>Model</span>
              <span className='environment-value'>
                {model.label}
                {model.thinkingLevel && (
                  <span className='environment-chip accent'>thinking {model.thinkingLevel}</span>
                )}
              </span>
            </div>
          )}
          {context && (
            <>
              <div className='environment-kv'>
                <span className='environment-key'>Usage</span>
                <span className='environment-value'>
                  {context.label} · {Math.round(context.percent)}%
                </span>
              </div>
              <div className='environment-usage'>
                <span
                  className={context.tone
                    ? `environment-usage-fill ${context.tone}`
                    : 'environment-usage-fill'}
                  style={{ width: `${context.percent}%` }}
                />
              </div>
            </>
          )}
        </section>

        <ResourceInventory
          commands={commands}
          environment={environment}
          extensionSettings={extensionSettings}
          key={sessionId}
          onOpenSettings={onOpenSettings}
          onToolActiveChange={onToolActiveChange}
          toolsLocked={environment?.sessionRequired === true || !toolControlsAvailable(commands)}
          toolsLockedReason={toolControlsAvailable(commands)
            ? undefined
            : 'Reopen this Pi session to load tool controls.'}
        />

        {systemPrompt && (
          <section className='environment-section'>
            <div className='environment-heading'>
              <h2>
                <button
                  aria-controls='environment-prompt'
                  aria-expanded={promptSectionExpanded}
                  className='environment-section-toggle'
                  onClick={() => setPromptSectionExpanded((expanded) => !expanded)}
                  type='button'
                >
                  <span aria-hidden='true' className='environment-section-chevron'>
                    {promptSectionExpanded ? '⌄' : '›'}
                  </span>
                  Assembled system prompt
                </button>
              </h2>
              <div className='environment-heading-meta'>
                <Tooltip label='The exact text Pi sends next turn; markers show which owner contributed each section.'>
                  <span className='environment-chip'>
                    {formatPromptFootprint(systemPrompt.totalChars)}
                  </span>
                </Tooltip>
                {systemPrompt.hasCustomPrompt && (
                  <span className='environment-chip accent'>custom</span>
                )}
              </div>
            </div>
            {promptSectionExpanded && (systemPrompt.text !== undefined
              ? (
                <div className='environment-prompt-full' id='environment-prompt'>
                  {(promptSections
                    ?? [{ label: '', text: systemPrompt.text, chars: systemPrompt.totalChars }])
                    .map((section, index) => (
                      <div key={index}>
                        {section.label && (
                          <div className='environment-prompt-marker'>
                            <span className='environment-prompt-marker-label'>
                              {section.label}
                            </span>
                            <span className='environment-prompt-marker-stats'>
                              {formatPromptFootprint(section.chars)}
                              {' · '}
                              {formatShare(section.chars, systemPrompt.totalChars)}
                            </span>
                          </div>
                        )}
                        {section.ownerPath && (
                          <p
                            className='environment-prompt-marker-path'
                            title={section.ownerPath}
                          >
                            {section.ownerPath}
                          </p>
                        )}
                        <pre className='environment-prompt-slice'>{section.text}</pre>
                      </div>
                    ))}
                </div>
              )
              : (
                <p className='environment-empty' id='environment-prompt'>
                  Assembled text arrives with the next environment refresh.
                </p>
              ))}
          </section>
        )}
      </div>
    </>
  )
}

const promptKindLabels: Record<SessionEnvironmentPromptPart['kind'], string> = {
  base: 'Base prompt',
  guidelines: 'Guidelines',
  snippets: 'Tool snippets',
  context: 'Context file',
  custom: 'Custom prompt',
  append: 'Appended text',
}

function promptOwnerLabel(part: SessionEnvironmentPromptPart): string {
  if (part.source === 'pi') return 'Pi'
  if (part.source === 'sdk') return 'Pi · SDK tools'
  if (part.source === 'extension') {
    const owner = part.owner ?? inferResourceOwner(part.ownerPath, undefined)
    const label = owner === 'livecraft'
      ? 'Livecraft'
      : owner === 'project'
      ? 'Project'
      : owner === 'sdk'
      ? 'SDK'
      : owner === 'pi'
      ? 'Pi'
      : 'External extension'
    return `${label} · ${extensionSourceLabel(part.ownerPath, part.ownerName)}`
  }
  if (part.source === 'project') return 'Project'
  return 'Session'
}

function promptMarkerLabel(part: SessionEnvironmentPromptPart): string {
  if (part.kind === 'base') return 'Pi'
  if (part.kind === 'context' && part.ownerName) return `Project · ${part.ownerName}`
  return `${promptOwnerLabel(part)} · ${promptKindLabels[part.kind]}`
}

interface PromptSection {
  label: string
  ownerPath?: string
  text: string
  chars: number
}

function formatShare(chars: number, total: number): string {
  if (total <= 0) return '0%'
  const percent = Math.round((chars / total) * 100)
  return percent < 1 ? '<1%' : `${percent}%`
}

/** Splits the prompt at owned spans while keeping slices equal to the exact prompt. */
function buildPromptSections(prompt: SessionEnvironmentSystemPrompt): PromptSection[] | null {
  if (typeof prompt.text !== 'string') return null
  const ranged = (prompt.parts ?? [])
    .filter((part) => part.start !== undefined && part.end !== undefined)
    .sort((left, right) => (left.start ?? 0) - (right.start ?? 0))
  if (ranged.length === 0) return null
  const sections: { label: string; ownerPath?: string; text: string }[] = []
  let pending = ''
  let cursor = 0
  const push = (label: string, text: string, ownerPath?: string): void => {
    if (!text) return
    const last = sections[sections.length - 1]
    if (last && last.label === label && last.ownerPath === ownerPath) last.text += text
    else sections.push({ label, ...(ownerPath ? { ownerPath } : {}), text })
  }
  for (const part of ranged) {
    const start = part.start ?? 0
    const end = part.end ?? 0
    if (start > cursor) {
      const gap = prompt.text.slice(cursor, start)
      if (gap.trim()) push('Pi', pending + gap)
      else pending += gap
      cursor = start
    }
    push(promptMarkerLabel(part), pending + prompt.text.slice(start, end), part.ownerPath)
    pending = ''
    cursor = end
  }
  const tail = prompt.text.slice(cursor)
  if (tail.trim()) push('Pi', pending + tail)
  else pending += tail
  if (pending && sections.length > 0) sections[sections.length - 1].text += pending
  return sections.map((section) => ({ ...section, chars: section.text.length }))
}

function formatPromptFootprint(chars: number): string {
  return `~${formatTokens(Math.ceil(chars / 4))} tok · ${formatTokens(chars)} ch`
}

function extensionSourceLabel(
  sourcePath: string | undefined,
  sourceName: string | undefined,
): string {
  if (!sourcePath) return fileNameOf(sourceName)
  const parts = sourcePath.replace(/\\/g, '/').split('/').filter(Boolean)
  const file = parts.at(-1) ?? fileNameOf(sourceName)
  const immediateParent = parts.at(-2)
  const parent = immediateParent && ['build', 'dist', 'lib', 'src'].includes(immediateParent)
    ? parts.at(-3)
    : immediateParent
  return /^index\.(ts|js)$/i.test(file) && parent ? `${parent} / ${file}` : file
}

function toolControlsAvailable(commands: readonly JsonObject[]): boolean {
  return commands.some((command) => command.name === 'livecraft-set-tool')
}

function readModel(state: JsonObject | null): { label: string; thinkingLevel?: string } | null {
  const model = isObject(state) && isObject(state.model) ? state.model : undefined
  if (!model) return null
  const provider = typeof model.provider === 'string' ? model.provider : ''
  const name = typeof model.name === 'string' && model.name
    ? model.name
    : typeof model.id === 'string'
    ? model.id
    : ''
  if (!name) return null
  const thinkingLevel = isObject(state) && typeof state.thinkingLevel === 'string'
    ? state.thinkingLevel
    : undefined
  return {
    label: provider ? `${provider} · ${name}` : name,
    ...(thinkingLevel ? { thinkingLevel } : {}),
  }
}

function readContextUsage(
  stats: SessionStats | null,
): { label: string; percent: number; tone: string } | null {
  const usage = stats?.contextUsage
  if (typeof usage?.tokens !== 'number' || typeof usage.contextWindow !== 'number') return null
  const percent = typeof usage.percent === 'number'
    ? usage.percent
    : usage.contextWindow > 0
    ? usage.tokens / usage.contextWindow * 100
    : 0
  const clamped = Math.max(0, Math.min(100, percent))
  const tone = clamped >= 40 ? 'danger' : clamped >= 30 ? 'warning' : ''
  return {
    label: `${formatTokens(usage.tokens)} / ${formatTokens(usage.contextWindow)}`,
    percent: clamped,
    tone,
  }
}

function formatRelativeDate(timestamp: number): string {
  const elapsedMinutes = Math.max(0, Math.round((Date.now() - timestamp) / 60_000))
  if (elapsedMinutes < 1) return 'just now'
  if (elapsedMinutes < 60) return `${elapsedMinutes}m ago`
  return new Intl.DateTimeFormat(navigator.language, { dateStyle: 'short', timeStyle: 'short' })
    .format(timestamp)
}

function fileNameOf(path: string | undefined): string {
  if (!path) return 'unknown'
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index >= 0 ? path.slice(index + 1) : path
}
