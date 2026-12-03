import type { SessionEnvironmentSnapshot, SessionStats } from '../../../shared/types.ts'
import { formatTokens } from '../composer/composer-utils.ts'
import { isDeclaredTool } from './resource-inventory.ts'

interface ContextSummaryCardProps {
  environment: SessionEnvironmentSnapshot | null
  modelLabel?: string
  thinkingLevel?: string
  stats: SessionStats | null
  onInspect: () => void
}

/** Compact sidebar summary; the large exact prompt is deliberately kept in the inspector. */
export function ContextSummaryCard(
  { environment, modelLabel, onInspect, stats, thinkingLevel }: ContextSummaryCardProps,
) {
  const usage = readContextUsage(stats)
  const promptChars = environment?.systemPrompt?.totalChars ?? 0
  const tools = environment?.tools ?? []
  const canInspect = environment?.systemPrompt !== undefined || tools.length > 0
  const declaredTools = tools.filter(isDeclaredTool)
  const toolChars = declaredTools.reduce(
    (total, tool) => total + (tool.estimatedContextChars ?? 0),
    0,
  )
  const skills = environment?.skills ?? []
  const activeSkills = skills.filter((skill) => skill.active !== false).length
  const contextFiles = environment?.contextFiles ?? []
  const summary = environment?.contextSummary

  return (
    <section className='environment-section compact context-summary-card'>
      <div className='environment-heading'>
        <h2>Context summary</h2>
        {usage && <span className='environment-chip'>{usage.label}</span>}
      </div>
      {(modelLabel || usage) && (
        <div className='context-summary-primary'>
          {modelLabel && (
            <div className='context-summary-model'>
              <strong>{modelLabel}</strong>
              {thinkingLevel && <span>thinking {thinkingLevel}</span>}
            </div>
          )}
          {usage && (
            <div className='context-summary-pressure'>
              <span>{Math.round(usage.percent)}%</span>
              <div className='environment-usage'>
                <span
                  className={usage.tone
                    ? `environment-usage-fill ${usage.tone}`
                    : 'environment-usage-fill'}
                  style={{ width: `${usage.percent}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}
      <div className='context-summary-grid'>
        <div>
          <span>System prompt</span>
          <strong>{formatPromptEstimate(promptChars)}</strong>
        </div>
        <div>
          <span>Declared tools</span>
          <strong>{declaredTools.length}/{tools.length}</strong>
          <small>{formatPromptEstimate(toolChars)} schema</small>
        </div>
        <div>
          <span>Skills</span>
          <strong>{activeSkills}/{skills.length}</strong>
          <small>in prompt</small>
        </div>
        <div>
          <span>Project files</span>
          <strong>{contextFiles.length}</strong>
          <small>
            {formatPromptEstimate(contextFiles.reduce((sum, file) => sum + file.bytes, 0))}
          </small>
        </div>
        <div>
          <span>Conversation</span>
          <strong>{summary?.messageCount ?? 0}</strong>
          <small>{formatTokens(summary?.historyEstimatedTokens ?? 0)} tok est.</small>
        </div>
        <div>
          <span>Attachments</span>
          <strong>{summary?.imageParts ?? 0}</strong>
          <small>{summary?.compactions ?? 0} compacted</small>
        </div>
      </div>
      <button
        className='environment-inspect-button'
        disabled={!canInspect}
        onClick={onInspect}
        type='button'
      >
        <span>Inspect current context</span>
        <span aria-hidden='true'>↗</span>
      </button>
      {!canInspect && (
        <p className='context-summary-hint'>
          Refresh once a Pi session is open to inspect its context.
        </p>
      )}
    </section>
  )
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
  return {
    label: `${formatTokens(usage.tokens)} / ${formatTokens(usage.contextWindow)}`,
    percent: clamped,
    tone: clamped >= 80 ? 'danger' : clamped >= 40 ? 'warning' : '',
  }
}

function formatPromptEstimate(chars: number): string {
  return chars > 0 ? `~${formatTokens(Math.ceil(chars / 4))} tok` : '—'
}
