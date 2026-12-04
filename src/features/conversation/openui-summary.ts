import { createParser } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui/genui-lib'

const parser = createParser(openuiLibrary.toJSONSchema(), openuiLibrary.root)
const name = '[a-zA-Z][a-zA-Z0-9_]*'
const literal = `(?:"[^"\\\\]*"|'[^'\\\\]*')`
const refs = `\\[\\s*(${name}(?:\\s*,\\s*${name})*)\\s*\\]`
const stack = new RegExp(`^root\\s*=\\s*Stack\\(\\s*${refs}\\s*(?:,\\s*${literal}\\s*)*\\)$`)
const text = new RegExp(
  `^(${name})\\s*=\\s*TextContent\\(\\s*${literal}\\s*(?:,\\s*${literal}\\s*)?\\)$`,
)
const tabs = new RegExp(`^(${name})\\s*=\\s*Tabs\\(\\s*${refs}\\s*\\)$`)
const item = new RegExp(
  `^(${name})\\s*=\\s*TabItem\\(\\s*(${literal})\\s*,\\s*(${literal})\\s*,\\s*${refs}\\s*\\)$`,
)

function references(list: string): string[] {
  return list.split(',').map(ref => ref.trim())
}

/** Allow local tab selection, but never evaluate arbitrary model expressions or dispatch actions. */
export function isOpenUiSummary(source: string): boolean {
  if (source.length > 4096) return false
  const [root, ...lines] = source.trim().split('\n').map(line => line.trim()).filter(Boolean)
  const children = root && stack.exec(root)?.[1]
  if (!children || !lines.length || lines.length > 16) return false

  const texts = new Set<string>()
  const groups = new Map<string, string[]>()
  const items = new Map<string, { value: string; content: string[] }>()
  const names = new Set(['root'])
  for (const line of lines) {
    const leaf = text.exec(line)
    const group = tabs.exec(line)
    const tab = item.exec(line)
    const id = (leaf ?? group ?? tab)?.[1]
    if (!id || names.has(id)) return false
    names.add(id)
    if (leaf) {
      // Stock TextContent supports Markdown, including external images, links and math. This demo doesn't.
      if (/[[<>&$@]|(?:https?:\/\/|www\.)/i.test(line)) return false
      texts.add(id)
    } else if (group) groups.set(id, references(group[2]))
    else if (tab) {
      const value = tab[2].slice(1, -1)
      if (!value.trim() || !tab[3].slice(1, -1).trim()) return false
      items.set(id, { value, content: references(tab[4]) })
    }
  }

  // Consume each node exactly once before parsing: only Stack → (text | tabs → item → text).
  for (const ref of references(children)) {
    if (texts.delete(ref)) continue
    const group = groups.get(ref)
    if (!group) return false
    groups.delete(ref)
    const values = new Set<string>()
    for (const child of group) {
      const tab = items.get(child)
      if (!tab || values.has(tab.value) || !tab.content.every(id => texts.delete(id))) return false
      values.add(tab.value)
      items.delete(child)
    }
  }
  if (texts.size || groups.size || items.size) return false
  const { root: element, meta } = parser.parse(source)
  return !!element && !meta.incomplete && !meta.errors.length && !meta.unresolved.length
    && !meta.orphaned.length
}
