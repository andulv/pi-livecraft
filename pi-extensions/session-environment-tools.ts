import { isObject } from '../shared/is-object.ts'

export const toolStateCustomType = 'pi-livecraft.tools'

interface ToolToggleRequest {
  tool: string
  active: boolean
}

/** Parses the private slash-command payload used by Livecraft's HTTP bridge. */
export function parseToolToggleRequest(args: string): ToolToggleRequest | undefined {
  let value: unknown
  try {
    value = JSON.parse(args.trim())
  } catch {
    return undefined
  }
  if (!isObject(value) || typeof value.tool !== 'string' || !value.tool.trim())
    return undefined
  if (typeof value.active !== 'boolean') return undefined
  return { tool: value.tool.trim(), active: value.active }
}

/** Produces the next active set while rejecting unknown and hidden tools. */
export function nextActiveToolSelection(
  definitions: ReadonlyArray<{ name: string; exposure?: string }>,
  activeTools: readonly string[],
  name: string,
  active: boolean,
): string[] {
  const definition = definitions.find((candidate) => candidate.name === name)
  if (!definition) throw new Error(`Unknown Pi tool: ${name}`)
  if (definition.exposure === 'hidden') throw new Error(`Pi tool “${name}” cannot be activated`)
  const next = new Set(activeTools)
  if (active) next.add(name)
  else next.delete(name)
  return [...next]
}

/** Returns the newest persisted tool selection on a branch, if one exists. */
export function readSavedToolSelection(entries: readonly unknown[]): string[] | undefined {
  let saved: string[] | undefined
  for (const entry of entries) {
    if (!isObject(entry) || entry.type !== 'custom' || entry.customType !== toolStateCustomType)
      continue
    const data = isObject(entry.data) ? entry.data : undefined
    if (
      Array.isArray(data?.activeTools)
      && data.activeTools.every((name) => typeof name === 'string')
    ) saved = data.activeTools as string[]
  }
  return saved
}
