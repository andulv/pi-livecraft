import { useMemo, useState } from 'react'
import type { SessionEnvironmentTool } from '../../../shared/types.ts'
import { formatTokens } from '../composer/composer-utils.ts'
import { type PromptSection, toolPromptSections } from './context-inspector.ts'
import { ToolDefinitionFields } from './ToolDefinitionFields.tsx'

export function ContextToolDeclarations(
  { tools, selectionEstimated, promptSections, onJumpToPrompt }: {
    tools: readonly SessionEnvironmentTool[]
    selectionEstimated: boolean
    promptSections: readonly PromptSection[]
    onJumpToPrompt: (index: number) => void
  },
) {
  const [selectedName, setSelectedName] = useState<string>()
  const [search, setSearch] = useState('')
  const visibleTools = useMemo(() => {
    const query = search.trim().toLowerCase()
    return tools.filter((tool) =>
      [tool.name, tool.sourcePath]
        .some((value) => value?.toLowerCase().includes(query))
    )
  }, [tools, search])
  const selected = visibleTools.find((tool) => tool.name === selectedName) ?? visibleTools[0]
  const promptLinks = selected ? toolPromptSections(promptSections, selected.name) : []

  return (
    <div className='context-inspector-body'>
      <aside
        aria-label='Declared tools'
        className='context-inspector-sections context-inspector-tool-list'
      >
        <div className='context-inspector-section-heading'>
          <strong>Declared tools</strong>
          <span>{visibleTools.length}/{tools.length}</span>
        </div>
        <input
          aria-label='Search declared tools'
          onChange={(event) => setSearch(event.target.value)}
          placeholder='Search tools or source…'
          type='search'
          value={search}
        />
        {visibleTools.map((tool) => (
          <button
            aria-current={tool === selected ? 'true' : undefined}
            className={tool === selected ? 'selected' : undefined}
            key={tool.name}
            onClick={() => setSelectedName(tool.name)}
            type='button'
          >
            <span className={`context-inspector-section-owner ${tool.source}`} />
            <span className='context-inspector-section-copy'>
              <strong title={tool.name}>{tool.name}</strong>
              <small>{tool.sourcePath ?? tool.source}</small>
            </span>
            {tool.estimatedContextChars !== undefined && (
              <span className='context-inspector-section-stats'>
                <strong>~{formatTokens(Math.ceil(tool.estimatedContextChars / 4))} tok</strong>
              </span>
            )}
          </button>
        ))}
      </aside>
      <section aria-label='Tool declarations' className='context-inspector-reader'>
        <div className='context-inspector-reader-head context-inspector-tool-head'>
          <div>
            <strong>Tool declarations</strong>
            <span>Structured data sent alongside the system prompt, not inside its text</span>
          </div>
        </div>
        <div className='context-inspector-text context-inspector-tool-content'>
          <p className='context-inspector-tool-note'>
            {selectionEstimated
              ? 'Selection estimated from active tools. Refresh the environment for the reported loadout.'
              : 'Current selection reported by Pi.'}{' '}
            These are registered definitions; loadout hooks and providers can change what is sent.
          </p>
          {selected
            ? (
              <>
                <div>
                  <h3>{selected.name}</h3>
                  {selected.sourcePath && (
                    <p className='context-inspector-path'>{selected.sourcePath}</p>
                  )}
                </div>
                <div>
                  <span className='environment-resource-detail-label'>In system prompt text</span>
                  {promptLinks.length > 0
                    ? (
                      <div className='context-inspector-tool-links'>
                        {promptLinks.map(({ index, section }) => (
                          <button
                            key={index}
                            onClick={() => onJumpToPrompt(index)}
                            type='button'
                          >
                            {section.kind === 'snippets' ? 'Snippet' : 'Guidelines'} · Section{' '}
                            {index + 1}
                          </button>
                        ))}
                      </div>
                    )
                    : (
                      <p className='context-inspector-tool-note'>
                        No attributed snippet or guidelines reported.
                      </p>
                    )}
                </div>
                {!selected.definition && (
                  <p className='context-inspector-tool-note'>
                    Full definition not available in this reading. Showing the reported summary.
                  </p>
                )}
                <ToolDefinitionFields tool={selected} />
              </>
            )
            : (
              <p className='context-inspector-tool-note'>
                {tools.length
                  ? 'No declared tools match your search.'
                  : 'No tool declarations reported.'}
              </p>
            )}
        </div>
      </section>
    </div>
  )
}
