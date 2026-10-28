import { isObject } from '../../../shared/is-object.ts'

/** One user-added folder tab in the workspace sidebar: a workspace-relative directory path. */
export interface FolderTab {
  path: string
  label: string
}

export const FOLDER_TABS_STORAGE_KEY = 'pi-livecraft.workspace-folder-tabs'
const MAX_WORKSPACES = 24
export const MAX_FOLDER_TABS = 6

interface PersistedDocument {
  version: number
  workspaces: Record<string, unknown>
}

/**
 * Derives a tab label from the folder name: plan folders shorten to their `planNNN` number
 * prefix so several plan tabs stay readable in the strip.
 */
export function folderTabLabel(folderName: string): string {
  const match = /^plan(\d+)(?:[-_.].*)?$/i.exec(folderName)
  return match ? `plan${match[1]}` : folderName
}

/** Adds a folder tab unless its path is already present; keeps the tab list bounded. */
export function addFolderTab(tabs: FolderTab[], path: string): FolderTab[] | null {
  const normalized = path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
  if (!normalized || normalized.startsWith('..') || normalized.includes('../')) return null
  if (tabs.some((tab) => tab.path === normalized)) return null
  const next = [
    ...tabs,
    { path: normalized, label: folderTabLabel(normalized.split('/').at(-1) ?? normalized) },
  ]
  return next.length > MAX_FOLDER_TABS ? null : next
}

/** Removes a folder tab by path, or returns `null` when the path is not pinned. */
export function removeFolderTab(tabs: FolderTab[], path: string): FolderTab[] | null {
  if (!tabs.some((tab) => tab.path === path)) return null
  return tabs.filter((tab) => tab.path !== path)
}

/** Defensively restores the per-workspace folder-tab record from persisted JSON. */
export function readPersistedFolderTabs(raw: string | null): Record<string, FolderTab[]> {
  if (raw === null) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isObject(parsed)) return {}
    const doc = parsed as unknown as PersistedDocument
    if (doc.version !== 1 || !isObject(doc.workspaces)) return {}
    const restored: Record<string, FolderTab[]> = {}
    for (const [workspace, entry] of Object.entries(doc.workspaces)) {
      const tabs = restoreTabs(entry)
      if (tabs) restored[workspace] = tabs
    }
    return restored
  } catch {
    return {}
  }
}

function restoreTabs(raw: unknown): FolderTab[] | null {
  if (!Array.isArray(raw)) return null
  const tabs: FolderTab[] = []
  for (const entry of raw) {
    if (!isObject(entry) || typeof entry.path !== 'string' || typeof entry.label !== 'string') {
      continue
    }
    if (tabs.some((tab) => tab.path === entry.path)) continue
    tabs.push({ path: entry.path, label: entry.label })
    if (tabs.length === MAX_FOLDER_TABS) break
  }
  return tabs
}

/** Serializes the per-workspace record, bounded to the most recent workspaces. */
export function writePersistedFolderTabs(
  states: Record<string, FolderTab[]>,
  touchedAt: Record<string, number> = {},
): string {
  const workspaces: Record<string, FolderTab[]> = {}
  for (
    const workspace of Object
      .keys(states)
      .sort((a, b) => (touchedAt[b] ?? 0) - (touchedAt[a] ?? 0))
      .slice(0, MAX_WORKSPACES)
  ) {
    const tabs = states[workspace]
    if (tabs?.length) workspaces[workspace] = tabs
  }
  return JSON.stringify({ version: 1, workspaces })
}
