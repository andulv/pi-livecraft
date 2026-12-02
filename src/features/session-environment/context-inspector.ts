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
  text: string
  chars: number
}

/** Match canonical paths, not file names, and only display text attributed to an extension. */
export function isExtensionPromptSection(
  section: PromptSection,
  extensionPath: string | undefined,
): boolean {
  return !!extensionPath && section.ownerPath === extensionPath && section.source === 'extension'
    && (section.kind === 'guidelines' || section.kind === 'snippets')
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

/** Splits the exact prompt at owned spans and preserves all text between markers. */
export function buildPromptSections(
  prompt: SessionEnvironmentSystemPrompt,
): PromptSection[] | null {
  if (typeof prompt.text !== 'string') return null
  const ranged = (prompt.parts ?? [])
    .filter((part) => part.start !== undefined && part.end !== undefined)
    .sort((left, right) => (left.start ?? 0) - (right.start ?? 0))
  if (ranged.length === 0) return null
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
      return
    }
    sections.push({
      label,
      kind: part.kind,
      source: part.source,
      ...(ownerPath ? { ownerPath } : {}),
      text,
    })
  }
  const pushPi = (text: string): void => {
    push({ kind: 'base', source: 'pi', chars: text.length }, text)
  }
  for (const part of ranged) {
    const start = part.start ?? 0
    const end = part.end ?? 0
    if (start > cursor) {
      const gap = prompt.text.slice(cursor, start)
      if (gap.trim()) pushPi(pending + gap)
      else pending += gap
      cursor = start
    }
    push(part, pending + prompt.text.slice(start, end), part.ownerPath)
    pending = ''
    cursor = end
  }
  const tail = prompt.text.slice(cursor)
  if (tail.trim()) pushPi(pending + tail)
  else pending += tail
  if (pending && sections.length > 0) sections[sections.length - 1].text += pending
  return sections.map((section) => ({ ...section, chars: section.text.length }))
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
