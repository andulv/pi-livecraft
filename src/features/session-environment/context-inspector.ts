import type {
  SessionEnvironmentPromptPart,
  SessionEnvironmentSystemPrompt,
} from '../../../shared/types.ts'
import { inferResourceOwner } from './resource-inventory.ts'

export interface PromptSection {
  label: string
  kind: SessionEnvironmentPromptPart['kind']
  source: SessionEnvironmentPromptPart['source']
  ownerPath?: string
  tools?: string[]
  text: string
  chars: number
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
    if (!part.ownerPath && !part.ownerName) return 'Extension · Source not reported'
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
  if (part.source === 'project') return 'Context file'
  return part.kind === 'append' ? 'Session configuration' : 'Source not reported'
}

function promptMarkerLabel(part: SessionEnvironmentPromptPart): string {
  // Older reports label every unclassified gap as Pi's base prompt.
  if (part.kind === 'base' && !part.sectionName) return 'Source not reported'
  if (part.kind === 'context' && part.ownerName) return `Context file · ${part.ownerName}`
  const name = part.sectionName ?? promptKindLabels[part.kind]
  const owner = promptOwnerLabel(part)
  return part.source === 'session' ? `${name} · ${owner}` : `${owner} · ${name}`
}

/** Splits the exact prompt at owned spans and preserves all text between markers. */
export function buildPromptSections(
  prompt: SessionEnvironmentSystemPrompt,
): PromptSection[] | null {
  const text = prompt.text
  if (typeof text !== 'string') return null
  const ranged = (prompt.parts ?? [])
    .filter((part) => part.start !== undefined && part.end !== undefined)
    .sort((left, right) => (left.start ?? 0) - (right.start ?? 0))
  const sections: Array<Omit<PromptSection, 'chars'>> = []
  let pending = ''
  let cursor = 0
  const push = (part: SessionEnvironmentPromptPart, text: string, ownerPath?: string): void => {
    if (!text) return
    const label = promptMarkerLabel(part)
    const last = sections[sections.length - 1]
    if (
      last && last.label === label && last.kind === part.kind && last.source === part.source
      && last.ownerPath === ownerPath
    ) {
      last.text += text
      if (part.tools) last.tools = [...new Set([...(last.tools ?? []), ...part.tools])]
      return
    }
    sections.push({
      label,
      kind: part.kind,
      source: part.source,
      ...(ownerPath ? { ownerPath } : {}),
      ...(part.tools ? { tools: part.tools } : {}),
      text,
    })
  }
  const pushUnattributed = (gap: string): void => {
    push({ kind: 'base', source: 'session', chars: gap.length }, gap)
  }
  for (const part of ranged) {
    const start = part.start ?? 0
    const end = Math.min(part.end ?? 0, text.length)
    if (start < cursor || end <= start) continue
    if (start > cursor) {
      const gap = text.slice(cursor, start)
      if (gap.trim()) {
        pushUnattributed(pending + gap)
        pending = ''
      } else pending += gap
    }
    push(part, pending + text.slice(start, end), part.ownerPath)
    pending = ''
    cursor = end
  }
  const tail = pending + text.slice(cursor)
  if (tail.trim() || sections.length === 0) pushUnattributed(tail)
  else sections[sections.length - 1].text += tail
  return sections.map((section) => ({ ...section, chars: section.text.length }))
}

/** Link to reported snippet and guideline spans, not to text that merely names the tool. */
export function toolPromptSections(sections: readonly PromptSection[], tool: string) {
  return sections.flatMap((section, index) =>
    (section.kind === 'snippets' || section.kind === 'guidelines') && section.tools?.includes(tool)
      ? [{ index, section }]
      : []
  )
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

function fileNameOf(path: string | undefined): string {
  if (!path) return 'unknown'
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index >= 0 ? path.slice(index + 1) : path
}
