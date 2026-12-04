import catalog from '../../../pi-skills/livecraft-openui/catalog.json' with { type: 'json' }

const components: Record<string, Record<string, string>> = catalog
const identifier = '[a-zA-Z][a-zA-Z0-9_]*'
const literal = `(?:"[^"\\\\]*"|'[^'\\\\]*')`
const number = '-?(?:0|[1-9]\\d*)(?:\\.\\d+)?'
const scalar = `(?:${literal}|${number}|${identifier})`
const list = `\\[\\s*${scalar}(?:\\s*,\\s*${scalar})*\\s*\\]`
const statement = new RegExp(`^(${identifier})\\s*=\\s*(${identifier})\\((.*)\\)$`)
const arg = new RegExp(`\\s*(${list}|${scalar})\\s*(,|$)`, 'y')
const quoted = new RegExp(`^${literal}$`)
const numeric = new RegExp(`^${number}$`)
const named = new RegExp(`^${identifier}$`)
const entries = new RegExp(scalar, 'g')
const control = /[\p{Cc}]/ug

/** Raw control characters and the stored-message fence never belong in a demo program. */
function hasControlCharacter(source: string): boolean {
  // Line breaks are the statement separator, so they are the one exempt control character.
  return source.includes('```') || source.includes(']]>openui:')
    || control.test(source.replaceAll('\n', ''))
}

function values(raw: string): string[] {
  return raw.slice(1, -1).match(entries) ?? []
}

function accepts(kind: string, raw: string): boolean {
  if (kind.startsWith('refs:')) return raw.startsWith('[') && values(raw).every(v => named.test(v))
  if (kind === 'cells') {
    const cells = values(raw)
    return raw.startsWith('[') && cells.length <= 32
      && cells.every(v => quoted.test(v) || numeric.test(v))
  }
  if (kind === 'null') return raw === 'null'
  if (kind === 'boolean') return raw === 'true' || raw === 'false'
  if (!quoted.test(raw)) return false
  const value = raw.slice(1, -1)
  if (kind === 'string') return !!value.trim()
  // Some stock text components interpret Markdown: keep links, images, HTML and math out.
  if (kind === 'plain') return !!value.trim() && !/[[<>&$@]|(?:https?:\/\/|www\.)/i.test(value)
  if (kind === 'plain?') return !value || !/[[<>&$@]|(?:https?:\/\/|www\.)/i.test(value)
  return kind.split('|').includes(value)
}

interface Statement {
  component: string
  args: string[]
  children: { allowed: string[]; refs: string[] }[]
}

/** Admit only literal calls and single-use named children before the upstream evaluator sees them. */
export function isOpenUiSummary(source: string): boolean {
  if (source.length > 4096 || hasControlCharacter(source)) return false
  const lines = source.trim().split('\n').map(line => line.trim()).filter(Boolean)
  if (!lines.length || lines.length > 33) return false
  const nodes = new Map<string, Statement>()
  for (const line of lines) {
    const match = statement.exec(line)
    if (!match) return false
    const [, id, component, raw] = match
    if (!Object.hasOwn(components, component) || nodes.has(id) || id in Object.prototype)
      return false
    if (!nodes.size && (id !== 'root' || component !== 'Stack')) return false
    const fields = Object.entries(components[component])
    const args: string[] = []
    const children: Statement['children'] = []
    let offset = 0
    while (offset < raw.length) {
      arg.lastIndex = offset
      const next = arg.exec(raw)
      const field = fields[args.length]
      if (!next || !field || !accepts(field[1], next[1])) return false
      if (field[1].startsWith('refs:'))
        children.push({ allowed: field[1].slice(5).split('|'), refs: values(next[1]) })
      args.push(next[1])
      offset = arg.lastIndex
      if (next[2] && offset === raw.length) return false
    }
    if (fields.slice(args.length).some(([key]) => !key.endsWith('?'))) return false
    nodes.set(id, { component, args, children })
  }
  function visit(id: string, allowed: string[]): boolean {
    const node = nodes.get(id)
    if (!node || !allowed.includes(node.component)) return false
    nodes.delete(id) // reject cycles, reused children and unreachable statements
    for (const { allowed: types, refs } of node.children) {
      if (node.component === 'Tabs' || node.component === 'Accordion') {
        const keys = refs.map(ref => nodes.get(ref)?.args[0]?.slice(1, -1))
        if (new Set(keys).size !== keys.length) return false
      }
      if (node.component === 'Table') {
        const lengths = refs.map(ref => values(nodes.get(ref)?.args[1] ?? '').length)
        if (refs.length > 8 || new Set(lengths).size !== 1) return false
      }
      if (!refs.every(ref => visit(ref, types))) return false
    }
    return true
  }
  return visit('root', ['Stack']) && !nodes.size
}
