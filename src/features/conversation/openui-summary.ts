import { createParser } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui/genui-lib'

const parser = createParser(openuiLibrary.toJSONSchema(), openuiLibrary.root)
const name = '[a-zA-Z][a-zA-Z0-9_]*'
const literal = `(?:"[^"\\\\]*"|'[^'\\\\]*')`
const stack = new RegExp(
  `^root\\s*=\\s*Stack\\(\\s*\\[\\s*(${name}(?:\\s*,\\s*${name})*)\\s*\\]\\s*(?:,\\s*${literal}\\s*)*\\)$`,
)
const leaf = new RegExp(
  `^(${name})\\s*=\\s*TextContent\\(\\s*${literal}\\s*(?:,\\s*${literal}\\s*)?\\)$`,
)

/** Only a flat stock Stack of plain text leaves: never evaluate arbitrary model programs. */
export function isOpenUiSummary(source: string): boolean {
  if (source.length > 4096) return false
  const [root, ...lines] = source.trim().split('\n').map(line => line.trim()).filter(Boolean)
  const children = root && stack.exec(root)?.[1]
  if (!children || !lines.length || lines.length > 16) return false
  const names = new Set<string>()
  for (const line of lines) {
    const id = leaf.exec(line)?.[1]
    // TextContent supports Markdown, including external images, links and math. This demo doesn't.
    if (!id || id === 'root' || names.has(id) || /[[<>&$@]|(?:https?:\/\/|www\.)/i.test(line))
      return false
    names.add(id)
  }
  const refs = children.split(',').map(ref => ref.trim())
  if (
    refs.length !== names.size || new Set(refs).size !== names.size
    || refs.some(ref => !names.has(ref))
  ) return false
  const { root: element, meta } = parser.parse(source)
  return !!element && !meta.incomplete && !meta.errors.length && !meta.unresolved.length
    && !meta.orphaned.length
}
