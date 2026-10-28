import { open, opendir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import type { PlanBundle, PlanDoc, PlanTask } from '../../../shared/types.ts'
import {
  buildPlanBundle,
  frontmatterHeadBytes,
  parseFrontmatterEntries,
  planDocKind,
  planFolderNumber,
} from './parse.ts'

/**
 * Reads status and file inventory for ONE catherder plan folder, or `null` when the folder is
 * not a plan folder (name must match `planNNN-…` and live inside the workspace). Only the
 * frontmatter head of each document is read, never a document body.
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
  const docs: PlanDoc[] = await Promise.all(
    docNames.map(async (name) => {
      const frontmatter = await readFrontmatter(resolve(folder, name))
      const doc: PlanDoc = {
        path: workspaceRelative(root, folder, name),
        name,
        kind: planDocKind(name),
        status: frontmatter.status,
        updated: frontmatter.updated,
      }
      if (frontmatter.description) doc.description = frontmatter.description
      return doc
    }),
  )
  const tasks: PlanTask[] = await Promise.all(
    taskNames.map(async (name) => {
      const file = resolve(folder, 'tasks', name)
      const frontmatter = await readFrontmatter(file)
      return {
        path: workspaceRelative(root, folder, `tasks/${name}`),
        name,
        status: frontmatter.status,
        updated: frontmatter.updated,
      }
    }),
  )
  return buildPlanBundle(toPosix(pathFromRoot), folderName, docs, tasks)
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

/** Reads only the leading frontmatter bytes of a Markdown document. */
async function readFrontmatter(file: string): Promise<Record<string, string>> {
  try {
    const handle = await open(file, 'r')
    try {
      const { buffer, bytesRead } = await handle.read(
        Buffer.alloc(frontmatterHeadBytes),
        0,
        frontmatterHeadBytes,
        0,
      )
      return parseFrontmatterEntries(buffer.toString('utf8', 0, bytesRead))
    } finally {
      await handle.close()
    }
  } catch {
    return {}
  }
}
