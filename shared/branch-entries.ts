import { isObject } from './is-object.ts'

/**
 * Data of the newest `custom` entry of `customType` on the branch ending at `leafId`; undefined
 * when the branch has none. Entries from abandoned branches are ignored, matching how the
 * visible conversation is rebuilt.
 */
export function latestBranchCustomData(
  entries: readonly unknown[],
  leafId: unknown,
  customType: string,
): { data: unknown } | undefined {
  if (typeof leafId !== 'string') return undefined
  const entriesById = new Map<string, unknown>()
  for (const entry of entries) {
    if (isObject(entry) && typeof entry.id === 'string') entriesById.set(entry.id, entry)
  }
  const visited = new Set<string>()
  let id: string | null = leafId
  while (id && !visited.has(id)) {
    visited.add(id)
    const entry = entriesById.get(id)
    if (!isObject(entry)) break
    if (entry.type === 'custom' && entry.customType === customType) return { data: entry.data }
    id = typeof entry.parentId === 'string' ? entry.parentId : null
  }
  return undefined
}
