import { useState } from 'react'
import { Tooltip } from '../../components/Tooltip.tsx'
import type { ExtensionSettingsSnapshot } from '../../../shared/extension-settings.ts'
import { isObject } from '../../../shared/is-object.ts'
import type { JsonObject, SessionEnvironmentSnapshot, SessionStats } from '../../../shared/types.ts'
import { ContextInspectorDialog } from './ContextInspectorDialog.tsx'
import { ContextSummaryCard } from './ContextSummaryCard.tsx'
import { ResourceInventory } from './ResourceInventory.tsx'

/** Shows a compact context summary plus the selected session's resource inventory. */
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
  const [contextInspection, setContextInspection] = useState<{ extensionPath?: string } | null>(
    null,
  )
  const model = readModel(state)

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
        <Tooltip label='Refresh runtime inventory and context summary'>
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
        <ContextSummaryCard
          environment={environment}
          modelLabel={model?.label}
          onInspect={() => setContextInspection({})}
          stats={stats}
          thinkingLevel={model?.thinkingLevel}
        />

        <ResourceInventory
          commands={commands}
          environment={environment}
          extensionSettings={extensionSettings}
          key={sessionId}
          onInspectPrompt={(extensionPath) => setContextInspection({ extensionPath })}
          onOpenSettings={onOpenSettings}
          onToolActiveChange={onToolActiveChange}
          toolsLocked={environment?.sessionRequired === true || !toolControlsAvailable(commands)}
          toolsLockedReason={toolControlsAvailable(commands)
            ? undefined
            : 'Reopen this Pi session to load tool controls.'}
        />
      </div>
      {contextInspection && environment && (
        <ContextInspectorDialog
          environment={environment}
          initialExtensionPath={contextInspection.extensionPath}
          modelLabel={model?.label}
          onClose={() => setContextInspection(null)}
          stats={stats}
        />
      )}
    </>
  )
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

function formatRelativeDate(timestamp: number): string {
  const elapsedMinutes = Math.max(0, Math.round((Date.now() - timestamp) / 60_000))
  if (elapsedMinutes < 1) return 'just now'
  if (elapsedMinutes < 60) return `${elapsedMinutes}m ago`
  return new Intl.DateTimeFormat(navigator.language, { dateStyle: 'short', timeStyle: 'short' })
    .format(timestamp)
}
