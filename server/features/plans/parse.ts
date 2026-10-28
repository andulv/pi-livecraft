import type { PlanBundle, PlanDoc, PlanTask } from '../../../shared/types.ts'

/** Frontmatter head bytes inspected per document; frontmatter lives at the top of the file. */
export const frontmatterHeadBytes = 8192

/** Task statuses that count as finished work in the progress rollup. */
const doneStatuses = new Set(['completed', 'reviewed', 'implemented'])

/** Recognises `planNNN-<slug>` (or bare `planNNN`) directory names and extracts the number. */
export function planFolderNumber(name: string): number | undefined {
  const match = /^plan(\d+)(?:[-_.].*)?$/i.exec(name)
  if (!match) return undefined
  const number = Number(match[1])
  return Number.isFinite(number) ? number : undefined
}

/**
 * Extracts the leading YAML frontmatter entries of a Markdown document without parsing the
 * body. Only flat `key: value` fields are read; malformed or missing frontmatter yields an
 * empty record and never throws.
 */
export function parseFrontmatterEntries(head: string): Record<string, string> {
  const match = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(
    head,
  )
  if (!match) return {}
  const entries: Record<string, string> = {}
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const field = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (!field) continue
    entries[field[1]] = (field[2] ?? '').trim().replace(/^["']|["']$/g, '')
  }
  return entries
}

/** Derives the plan-document kind from its file name. */
export function planDocKind(name: string): PlanDoc['kind'] {
  if (/-spec\.md$/i.test(name)) return 'spec'
  if (/-implementation\.md$/i.test(name)) return 'implementation'
  if (/-prompt\.md$/i.test(name)) return 'prompt'
  if (/^plan\d+\.md$/i.test(name)) return 'plan'
  return 'other'
}

/** Progress numbers for the card, counting task files whose frontmatter status is done. */
export function taskProgress(tasks: PlanTask[]): { doneCount: number; totalTasks: number } {
  return {
    doneCount: tasks
      .filter((task) => task.status !== undefined && doneStatuses.has(task.status))
      .length,
    totalTasks: tasks.length,
  }
}

/**
 * Assembles one plan's card data: the status comes from the implementation document, falling
 * back to the single-file plan document, then the spec, then any document; `updated` is the
 * newest frontmatter timestamp across all files; the title prefers that status document's
 * `description` frontmatter over the folder name.
 */
export function buildPlanBundle(
  folderPath: string,
  folderName: string,
  docs: PlanDoc[],
  tasks: PlanTask[],
): PlanBundle {
  const byKind = (kind: PlanDoc['kind']) => docs.find((doc) => doc.kind === kind)
  const statusSource = byKind('implementation') ?? byKind('plan') ?? byKind('spec') ?? docs[0]
  const updated = [...docs, ...tasks]
    .map((file) => file.updated ?? '')
    .filter((stamp) => stamp !== '')
    .sort()
    .at(-1)
  return {
    path: folderPath,
    number: planFolderNumber(folderName),
    title: statusSource?.description ?? folderName,
    status: statusSource?.status,
    updated,
    docs,
    tasks,
    ...taskProgress(tasks),
  }
}
