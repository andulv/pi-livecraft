import { isObject } from '../../../shared/is-object.ts'

/**
 * What the Atlas viewer keeps in `localStorage` (hand-placed box positions, theme), stored in Livecraft's own
 * `localStorage` per workspace because the viewer's frame has no storage of its own.
 */

export const ATLAS_STORAGE_KEY = 'pi-livecraft.atlas-storage'
const maxWorkspaces = 24
/** Positions for a large map are tens of kilobytes; this leaves room without letting one workspace grow freely. */
const maxWorkspaceCharacters = 1024 * 1024

interface StoredWorkspace {
  values: Record<string, string>
  touchedAt: number
}

function readDocument(raw: string | null): Record<string, StoredWorkspace> {
  if (raw === null) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isObject(parsed) || parsed.version !== 1 || !isObject(parsed.workspaces)) return {}
    const workspaces: Record<string, StoredWorkspace> = {}
    for (const [path, entry] of Object.entries(parsed.workspaces)) {
      if (!isObject(entry) || !isObject(entry.values)) continue
      const values = Object.fromEntries(
        Object.entries(entry.values).filter((pair): pair is [string, string] =>
          typeof pair[1] === 'string'
        ),
      )
      workspaces[path] = {
        values,
        touchedAt: typeof entry.touchedAt === 'number' ? entry.touchedAt : 0,
      }
    }
    return workspaces
  } catch {
    return {}
  }
}

export function readAtlasStorage(
  raw: string | null,
  workspacePath: string,
): Record<string, string> {
  return { ...readDocument(raw)[workspacePath]?.values }
}

/**
 * Applies one write and returns the new document. A write that would push the workspace past its budget is
 * dropped, which costs the reader only that position change.
 */
export function writeAtlasStorage(
  raw: string | null,
  workspacePath: string,
  key: string,
  value: string | null,
  now = Date.now(),
): string {
  const workspaces = readDocument(raw)
  const values = { ...workspaces[workspacePath]?.values }
  if (value === null) delete values[key]
  else values[key] = value
  const size = Object.entries(values).reduce(
    (total, [name, text]) => total + name.length + text.length,
    0,
  )
  if (size <= maxWorkspaceCharacters) workspaces[workspacePath] = { values, touchedAt: now }
  const kept = Object
    .entries(workspaces)
    .sort(([, left], [, right]) => right.touchedAt - left.touchedAt)
    .slice(0, maxWorkspaces)
  return JSON.stringify({ version: 1, workspaces: Object.fromEntries(kept) })
}
