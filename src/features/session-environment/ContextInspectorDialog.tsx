import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SessionEnvironmentSnapshot, SessionStats } from '../../../shared/types.ts'
import { formatTokens } from '../composer/composer-utils.ts'
import { ContextToolDeclarations } from './ContextToolDeclarations.tsx'
import { buildPromptSections, type PromptSection } from './context-inspector.ts'
import { extensionToolPromptPath, isDeclaredTool } from './resource-inventory.ts'

interface ContextInspectorDialogProps {
  environment: SessionEnvironmentSnapshot
  initialExtensionPath?: string
  modelLabel?: string
  stats: SessionStats | null
  onClose: () => void
}

/** Readable, owner-marked inspection of Pi's exact assembled prompt and model-visible context. */
export function ContextInspectorDialog(
  { environment, initialExtensionPath, modelLabel, stats, onClose }: ContextInspectorDialogProps,
) {
  const [view, setView] = useState<'prompt' | 'tools'>(
    environment.systemPrompt ? 'prompt' : 'tools',
  )
  const [selectedSection, setSelectedSection] = useState(0)
  const [pendingPromptJump, setPendingPromptJump] = useState<number | null>(null)
  const [copied, setCopied] = useState(false)
  const [search, setSearch] = useState('')
  const systemPrompt = environment.systemPrompt
  const promptSections = useMemo(
    () => (systemPrompt ? buildPromptSections(systemPrompt) : null) ?? [],
    [systemPrompt],
  )
  const visiblePromptSections = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    return promptSections
      .map((section, index) => ({ index, section }))
      .filter(({ section }) =>
        !query || [section.label, section.ownerPath, section.text]
          .some((value) => value?.toLocaleLowerCase().includes(query))
      )
  }, [promptSections, search])
  const summary = environment.contextSummary
  const usage = readContextUsage(stats)
  const declaredTools = useMemo(() => environment.tools.filter(isDeclaredTool), [environment.tools])
  const selectionEstimated = declaredTools.some((tool) => tool.declared === undefined)
  const promptTokens = Math.ceil((systemPrompt?.totalChars ?? 0) / 4)
  const toolTokens = Math.ceil(
    declaredTools.reduce((sum, tool) => sum + (tool.estimatedContextChars ?? 0), 0) / 4,
  )
  const historyTokens = summary?.historyEstimatedTokens ?? 0
  const estimatedTokens = promptTokens + toolTokens + historyTokens
  const remainderTokens = Math.max(0, (usage?.tokens ?? 0) - estimatedTokens)
  const compositionTotal = Math.max(1, estimatedTokens + remainderTokens)
  const activeSkills = environment.skills.filter((skill) => skill.active !== false)

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onClose])

  useEffect(() => {
    const index = initialExtensionPath
      ? promptSections.findIndex((section) =>
        extensionToolPromptPath(section) === initialExtensionPath
      )
      : -1
    setSelectedSection(Math.max(0, index))
    if (index >= 0) scrollToSection(index, 'auto')
  }, [initialExtensionPath, promptSections])

  useEffect(() => {
    if (pendingPromptJump === null) return
    scrollToSection(pendingPromptJump, 'auto')
    document.getElementById(`context-inspector-section-${pendingPromptJump}`)?.focus({
      preventScroll: true,
    })
    setPendingPromptJump(null)
  }, [pendingPromptJump])

  function openPromptSection(index: number): void {
    setView('prompt')
    setSearch('')
    setSelectedSection(index)
    setPendingPromptJump(index)
  }

  function jumpToSection(index: number): void {
    setSelectedSection(index)
    scrollToSection(
      index,
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    )
  }

  async function copyPrompt(): Promise<void> {
    if (systemPrompt?.text === undefined) return
    try {
      await navigator.clipboard.writeText(systemPrompt.text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1_500)
    } catch {
      setCopied(false)
    }
  }

  return createPortal(
    <div
      className='context-inspector-backdrop'
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) onClose()
      }}
    >
      <section
        aria-labelledby='context-inspector-title'
        aria-modal='true'
        className='context-inspector'
        role='dialog'
      >
        <header className='context-inspector-header'>
          <div>
            <span>Session environment · Next run preview</span>
            <h2 id='context-inspector-title'>Current context</h2>
          </div>
          <button aria-label='Close current context' autoFocus onClick={onClose} type='button'>
            ×
          </button>
        </header>

        <div className='context-inspector-overview'>
          <div className='context-inspector-overview-primary'>
            <div>
              <span>Model</span>
              <strong>{modelLabel ?? 'Unknown model'}</strong>
            </div>
            <div>
              <span>Context</span>
              <strong>{usage?.label ?? 'Unavailable'}</strong>
              {usage && <small>{Math.round(usage.percent)}% of window</small>}
            </div>
          </div>
          <div className='context-inspector-composition'>
            <span>Estimated request composition</span>
            <div
              className='context-inspector-composition-bar'
              aria-label='Estimated request composition'
            >
              <i
                className='prompt'
                style={{ width: `${promptTokens / compositionTotal * 100}%` }}
                title={`System prompt ~${formatTokens(promptTokens)} tokens`}
              />
              <i
                className='tools'
                style={{ width: `${toolTokens / compositionTotal * 100}%` }}
                title={`Tool declarations ~${formatTokens(toolTokens)} tokens`}
              />
              <i
                className='history'
                style={{ width: `${historyTokens / compositionTotal * 100}%` }}
                title={`Conversation history ~${formatTokens(historyTokens)} tokens`}
              />
              <i
                className='remainder'
                style={{ width: `${remainderTokens / compositionTotal * 100}%` }}
                title={`Unattributed / provider overhead ~${formatTokens(remainderTokens)} tokens`}
              />
            </div>
            <div className='context-inspector-composition-legend'>
              <span>
                <i className='prompt' />Prompt ~{formatTokens(promptTokens)}
              </span>
              {toolTokens > 0 && (
                <span>
                  <i className='tools' />Tools ~{formatTokens(toolTokens)}
                </span>
              )}
              <span>
                <i className='history' />History ~{formatTokens(historyTokens)}
              </span>
              <span>
                <i className='remainder' />Other ~{formatTokens(remainderTokens)}
              </span>
            </div>
          </div>
          <div className='context-inspector-metrics'>
            <Metric
              label='Declared tools'
              value={String(declaredTools.length)}
              detail={selectionEstimated
                ? 'Estimated selection'
                : `${environment.tools.length} available`}
            />
            <Metric
              label='Skills'
              value={String(activeSkills.length)}
              detail={`${environment.skills.length} available`}
            />
            <Metric
              label='Project files'
              value={String(
                environment
                  .contextFiles
                  .length,
              )}
              detail={`${
                formatBytes(environment.contextFiles.reduce((sum, file) => sum + file.bytes, 0))
              }`}
            />
            <Metric
              label='Messages'
              value={String(summary?.messageCount ?? 0)}
              detail={`${summary?.userMessages ?? 0} user · ${
                summary?.assistantMessages ?? 0
              } assistant`}
            />
            <Metric
              label='Tool results'
              value={String(summary?.toolResults ?? 0)}
              detail={`${summary?.customMessages ?? 0} custom messages`}
            />
            <Metric
              label='Attachments'
              value={String(summary?.imageParts ?? 0)}
              detail={`${summary?.compactions ?? 0} compactions`}
            />
          </div>
          <div aria-label='Context view' className='context-inspector-view-switch' role='group'>
            <button
              aria-pressed={view === 'prompt'}
              onClick={() => setView('prompt')}
              type='button'
            >
              System prompt
            </button>
            <button aria-pressed={view === 'tools'} onClick={() => setView('tools')} type='button'>
              Tool declarations ({declaredTools.length})
            </button>
          </div>
        </div>

        <div className='context-inspector-body' hidden={view !== 'prompt'}>
          <aside className='context-inspector-sections' aria-label='Prompt sections'>
            <div className='context-inspector-section-heading'>
              <strong>Prompt sections</strong>
              <span>{visiblePromptSections.length}/{promptSections.length}</span>
            </div>
            <input
              aria-label='Search prompt sections'
              onChange={(event) => setSearch(event.target.value)}
              placeholder='Search prompt text or source…'
              type='search'
              value={search}
            />
            {visiblePromptSections.map(({ index, section }) => (
              <PromptSectionButton
                index={index}
                key={`${index}:${section.label}`}
                onSelect={() => jumpToSection(index)}
                section={section}
                selected={selectedSection === index}
                total={systemPrompt?.totalChars ?? section.chars}
              />
            ))}
            {visiblePromptSections.length === 0 && (
              <p className='context-inspector-no-sections'>No matching prompt sections.</p>
            )}
          </aside>
          <section className='context-inspector-reader' aria-label='Exact assembled system prompt'>
            <div className='context-inspector-reader-head'>
              <div>
                <strong>Assembled system prompt</strong>
                <span>Current Pi prompt · Run hooks and providers may change it</span>
              </div>
              <button
                disabled={systemPrompt?.text === undefined}
                onClick={() => void copyPrompt()}
                type='button'
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            {systemPrompt?.text === undefined
              ? (
                <p className='context-inspector-empty'>
                  Refresh the environment to load the assembled text.
                </p>
              )
              : (
                <div className='context-inspector-text'>
                  {promptSections.map((section, index) => (
                    <section
                      className={selectedSection === index ? 'selected' : undefined}
                      id={`context-inspector-section-${index}`}
                      key={`${index}:${section.label}`}
                      tabIndex={-1}
                    >
                      <div className='context-inspector-marker'>
                        <span>{section.label}</span>
                        <span>
                          {formatFootprint(section.chars)} ·{' '}
                          {formatShare(section.chars, systemPrompt.totalChars)}
                        </span>
                      </div>
                      {section.ownerPath && (
                        <p className='context-inspector-path'>{section.ownerPath}</p>
                      )}
                      <pre>{section.text}</pre>
                    </section>
                  ))}
                </div>
              )}
          </section>
        </div>
        {view === 'tools' && (
          <ContextToolDeclarations
            onJumpToPrompt={openPromptSection}
            promptSections={promptSections}
            selectionEstimated={selectionEstimated}
            tools={declaredTools}
          />
        )}
        <footer className='context-inspector-footer'>
          <span>
            Component token counts are chars/4 estimates unless Pi reports authoritative context
            usage.
          </span>
          <button className='primary' onClick={onClose} type='button'>Done</button>
        </footer>
      </section>
    </div>,
    document.body,
  )
}

function scrollToSection(index: number, behavior: ScrollBehavior): void {
  document.getElementById(`context-inspector-section-${index}`)?.scrollIntoView({
    block: 'start',
    behavior,
  })
}

function Metric({ detail, label, value }: { label: string; value: string; detail: string }) {
  return (
    <div className='context-inspector-metric'>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  )
}

function PromptSectionButton(
  { index, onSelect, section, selected, total }: {
    index: number
    onSelect: () => void
    section: PromptSection
    selected: boolean
    total: number
  },
) {
  return (
    <button
      aria-current={selected ? 'location' : undefined}
      className={selected ? 'selected' : undefined}
      onClick={onSelect}
      type='button'
    >
      <span className={`context-inspector-section-owner ${section.source}`} />
      <span className='context-inspector-section-copy'>
        <strong>{section.label}</strong>
        <small>{section.ownerPath || section.kind}</small>
      </span>
      <span className='context-inspector-section-stats'>
        <strong>{formatTokens(Math.ceil(section.chars / 4))}</strong>
        <small>{formatShare(section.chars, total)}</small>
      </span>
      <span aria-hidden='true' className='context-inspector-section-index'>{index + 1}</span>
    </button>
  )
}

function readContextUsage(
  stats: SessionStats | null,
): { label: string; tokens: number; percent: number } | null {
  const usage = stats?.contextUsage
  if (typeof usage?.tokens !== 'number' || typeof usage.contextWindow !== 'number') return null
  const percent = typeof usage.percent === 'number'
    ? usage.percent
    : usage.contextWindow > 0
    ? usage.tokens / usage.contextWindow * 100
    : 0
  return {
    label: `${formatTokens(usage.tokens)} / ${formatTokens(usage.contextWindow)}`,
    tokens: usage.tokens,
    percent: Math.max(0, Math.min(100, percent)),
  }
}

function formatFootprint(chars: number): string {
  return `~${formatTokens(Math.ceil(chars / 4))} tok · ${formatTokens(chars)} ch`
}

function formatShare(chars: number, total: number): string {
  if (total <= 0) return '0%'
  const share = chars / total * 100
  return share < 1 ? '<1%' : `${Math.round(share)}%`
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${Math.round(bytes / 100_000) / 10} MB`
  if (bytes >= 1000) return `${Math.round(bytes / 100) / 10} KB`
  return `${bytes} B`
}
