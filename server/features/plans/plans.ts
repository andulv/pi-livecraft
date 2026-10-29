import { open, opendir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import type { PlanBundle, PlanDoc, PlanTask } from '../../../shared/types.ts'
import {
  buildPlanBundle,
  parseGoalSection,
  parseTaskTable,
  planDocKind,
  planFileHeadBytes,
  planFolderNumber,
  resolveTasks,
  splitFrontmatter,
} from './parse.ts'

/**
 * Reads card data for ONE catherder plan folder, or `null` when the folder is not a plan
 * folder (name must match `planNNN-…` and live inside the workspace). Document bodies are
 * read as bounded heads only: goal from the spec, task table from the implementation.
 */
export async function getPlan(
  workspacePath: string,
  requestedPath: string,
): Promise<PlanBundle | null> {
  const root = await realpath(workspacePath)
  let folder: string
  try {
    folder = await realpath(resolve(root, requestedPath))
  } catch {
    return null
  }
  const pathFromRoot = relative(root, folder)
  if (!pathFromRoot || pathFromRoot.startsWith('..') || isAbsolute(pathFromRoot)) return null

  const folderName = basename(folder)
  if (planFolderNumber(folderName) === undefined) return null

  const { docNames, taskNames } = await listPlanFiles(folder)
  const docHead = new Map<string, string>()
  await Promise.all(
    docNames.map(async (name) => {
      docHead.set(name, await readHead(resolve(folder, name), planFileHeadBytes))
    }),
  )
  const toDoc = (name: string): PlanDoc => {
    const { entries } = splitFrontmatter(docHead.get(name) ?? '')
    const doc: PlanDoc = {
      path: workspaceRelative(root, folder, name),
      name,
      kind: planDocKind(name),
    }
    if (entries.description) doc.description = entries.description
    if (entries.status) doc.status = entries.status
    return doc
  }
  const docs = docNames.map(toDoc)
  const spec = docs.find((doc) => doc.kind === 'spec') ?? null
  const implementation = docs.find((doc) => doc.kind === 'implementation')
    ?? docs.find((doc) => doc.kind === 'plan')
    ?? null

  const goal = spec
    ? parseGoalSection(splitFrontmatter(docHead.get(spec.name) ?? '').body)
    : undefined
  const tableTasks = implementation
    ? parseTaskTable(splitFrontmatter(docHead.get(implementation.name) ?? '').body)
    : []
  const fileTasks: PlanTask[] = await Promise.all(
    taskNames.map(async (name) => {
      const { entries } = splitFrontmatter(
        await readHead(resolve(folder, 'tasks', name), planFileHeadBytes),
      )
      const task: PlanTask = {
        title: entries.description ?? name.replace(/\.md$/i, ''),
        status: entries.status,
        path: workspaceRelative(root, folder, `tasks/${name}`),
      }
      return task
    }),
  )
  return buildPlanBundle(
    toPosix(pathFromRoot),
    folderName,
    spec,
    implementation,
    goal,
    resolveTasks(tableTasks, fileTasks),
  )
}

function toPosix(path: string): string {
  return path.replaceAll('\\', '/')
}

function workspaceRelative(root: string, folder: string, name: string): string {
  return toPosix(relative(root, resolve(folder, name)))
}

/** Lists `planNNN*.md` documents and `tasks/*.md` task files; other entries are ignored. */
async function listPlanFiles(
  folder: string,
): Promise<{ docNames: string[]; taskNames: string[] }> {
  const docNames: string[] = []
  let tasksDirectory: string | null = null
  const directory = await opendir(folder)
  for await (const entry of directory) {
    if (entry.name === 'tasks' && entry.isDirectory()) tasksDirectory = resolve(folder, 'tasks')
    else if (entry.isFile() && /^plan\d+.*\.md$/i.test(entry.name)) docNames.push(entry.name)
  }
  docNames.sort()
  const taskNames: string[] = []
  if (tasksDirectory) {
    const tasks = await opendir(tasksDirectory)
    for await (const entry of tasks) {
      if (entry.isFile() && entry.name.endsWith('.md')) taskNames.push(entry.name)
    }
    taskNames.sort()
  }
  return { docNames, taskNames }
}

/** Reads a bounded head of a file; unreadable files read as empty. */
async function readHead(file: string, bytes: number): Promise<string> {
  try {
    const handle = await open(file, 'r')
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(bytes), 0, bytes, 0)
      return buffer.toString('utf8', 0, bytesRead)
    } finally {
      await handle.close()
    }
  } catch {
    return ''
  }
}
