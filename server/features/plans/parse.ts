import type { PlanBundle, PlanDoc, PlanTask } from '../../../shared/types.ts'

/**
 * Head bytes inspected per Markdown file. Frontmatter sits at the top and plan documents carry
 * their goal and task table early, so a bounded head read covers card data without bodies.
 */
export const planFileHeadBytes = 32_768

/** Recognises `planNNN-<slug>` (or bare `planNNN`) directory names and extracts the number. */
export function planFolderNumber(name: string): number | undefined {
  const match = /^plan(\d+)(?:[-_.].*)?$/i.exec(name)
  if (!match) return undefined
  const number = Number(match[1])
  return Number.isFinite(number) ? number : undefined
}

/** Splits a document head into flat frontmatter entries and the body below the block. */
export function splitFrontmatter(head: string): { entries: Record<string, string>; body: string } {
  const match = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(
    head,
  )
  if (!match) return { entries: {}, body: head }
  const entries: Record<string, string> = {}
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const field = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (!field) continue
    entries[field[1]] = (field[2] ?? '').trim().replace(/^["']|["']$/g, '')
  }
  return { entries, body: head.slice(match[0].length) }
}

/** Derives the plan-document kind from its file name. */
export function planDocKind(name: string): PlanDoc['kind'] {
  if (/-spec\.md$/i.test(name)) return 'spec'
  if (/-implementation\.md$/i.test(name)) return 'implementation'
  if (/-prompt\.md$/i.test(name)) return 'prompt'
  if (/^plan\d+\.md$/i.test(name)) return 'plan'
  return 'other'
}

/**
 * Extracts the first paragraph under a `Goal` heading (optionally numbered, as in
 * `## 1. Goal`) as the card's subtext, or `undefined` when the document has none.
 */
export function parseGoalSection(body: string): string | undefined {
  const heading = /^#{2,6}[ \t]*(?:\d+[.)][ \t]*)?goal\b.*$/im.exec(body)
  if (!heading) return undefined
  const lines: string[] = []
  for (const line of body.slice(heading.index + heading[0].length).split(/\r?\n/)) {
    if (/^#{1,6}[ \t]/.test(line)) break
    if (line.trim() === '' && lines.length > 0) break
    if (line.trim() !== '') lines.push(line.trim())
  }
  const goal = lines.join(' ').replace(/\s+/g, ' ').trim()
  return goal === '' ? undefined : goal.slice(0, 400)
}

/**
 * Parses the `Tasks` section's `| `status` | [Title](path) |` table rows into tasks, or an
 * empty list when the document has no task table.
 */
export function parseTaskTable(body: string): PlanTask[] {
  const heading = /^#{2,6}[ \t]*(?:\d+[.)][ \t]*)?tasks?\b.*$/im.exec(body)
  if (!heading) return []
  const tasks: PlanTask[] = []
  for (const line of body.slice(heading.index + heading[0].length).split(/\r?\n/)) {
    if (/^#{1,6}[ \t]/.test(line)) break
    if (!/^\s*\|.*\|\s*$/.test(line)) continue
    if (/^\s*\|[\s|:-]+\|\s*$/.test(line)) continue
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim())
    const status = cells[0]?.replace(/`/g, '').trim()
    if (!status || !/^[a-z][a-z-]*$/i.test(status) || status.toLowerCase() === 'status') continue
    const link = /\[([^\]]+)\]\(([^)\s]+)\)/.exec(cells[1] ?? '')
    tasks.push({
      title: link ? link[1].trim() : (cells[1] ?? '').replace(/`/g, '').trim(),
      status: status.toLowerCase(),
      path: link ? link[2].trim() : undefined,
    })
  }
  return tasks.filter((task) => task.title !== '')
}

/**
 * Prefers the implementation document's task table; falls back to the `tasks/` directory's
 * frontmatter when the table is missing or empty.
 */
export function resolveTasks(tableTasks: PlanTask[], fileTasks: PlanTask[]): PlanTask[] {
  return tableTasks.length > 0 ? tableTasks : fileTasks
}

/**
 * Assembles one plan's card data: the title prefers the implementation document's
 * `description`, then the spec's, then the folder name; the goal is the spec's goal paragraph;
 * spec and implementation become explicit `null`-when-absent status rows.
 */
export function buildPlanBundle(
  folderPath: string,
  folderName: string,
  spec: PlanDoc | null,
  implementation: PlanDoc | null,
  goal: string | undefined,
  tasks: PlanTask[],
): PlanBundle {
  const titleSource = implementation ?? spec
  return {
    path: folderPath,
    number: planFolderNumber(folderName),
    title: titleSource?.description ?? folderName,
    goal,
    spec: spec ? { status: spec.status } : null,
    implementation: implementation ? { status: implementation.status } : null,
    tasks,
  }
}
