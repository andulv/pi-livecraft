import {
  constants,
  openSync,
  closeSync,
  readSync,
  realpathSync,
  readdirSync,
  statSync,
  fstatSync,
} from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { parentPort, workerData } from 'node:worker_threads'
import type {
  LibraryRequest,
  LibrarySession,
  LibraryResults,
} from '../../../shared/session-library.ts'
import { isObject } from '../../../shared/is-object.ts'
import { shubMarkerFromEntry } from '../../../shared/shub-agent-session.ts'
import { promptTitle } from '../../pi-session-store.ts'
import { sessionHistoryFromEntries } from '../../session-snapshot.ts'

type FaultCode = 'missing' | 'changed' | 'unsupported' | 'too-large' | 'invalid'
function fail(code: FaultCode): Error & { libraryCode: FaultCode } {
  return Object.assign(new Error(code), { libraryCode: code })
}

interface FileRecord {
  path: string
  revision: string
  size: number
  session: LibrarySession
  searchText?: string
  required?: number
  unreadable?: boolean
  cost: number
}
const files = new Map<string, FileRecord>()
const MAX_SESSION_BYTES = 32 * 1024 * 1024
const SEARCH_TEXT_BUDGET_BYTES = 96 * 1024 * 1024
let used = 0
function revision(s: ReturnType<typeof fstatSync>) {
  return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`
}
function range(fd: number, offset: number, length: number) {
  const data = Buffer.alloc(length)
  if (readSync(fd, data, 0, length, offset) !== length) throw fail('changed')
  return data.toString('utf8')
}
function parse(line: string) {
  try {
    const obj: unknown = JSON.parse(line)
    return isObject(obj) ? obj : null
  } catch {
    return null
  }
}
function text(value: unknown): string {
  return typeof value === 'string'
    ? value
    : Array.isArray(value)
    ? value
      .flatMap(p => isObject(p) && p.type === 'text' && typeof p.text === 'string' ? [p.text] : [])
      .join(' ')
    : ''
}
function verified<T>(path: string, rev: string, run: (fd: number) => T) {
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (isObject(error) && (error.code === 'ENOENT' || error.code === 'ELOOP'))
      throw fail('changed')
    throw error
  }
  try {
    const s = fstatSync(fd)
    if (!s.isFile() || revision(s) !== rev || realpathSync(path) !== path)
      throw fail('changed')
    const value = run(fd)
    if (revision(fstatSync(fd)) !== rev) throw fail('changed')
    return value
  } finally {
    closeSync(fd)
  }
}
/** Stream bounded complete lines. Never retain an entire base64 attachment. */
function* metadataLines(fd: number, size: number) {
  let parts: Buffer[] = [], bytes = 0
  for (let pos = 0; pos < size;) {
    const chunk = Buffer.alloc(Math.min(65536, size - pos))
    if (readSync(fd, chunk, 0, chunk.length, pos) !== chunk.length) throw fail('changed')
    pos += chunk.length
    let start = 0
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start)
      const end = lf < 0 ? chunk.length : lf
      bytes += end - start
      if (bytes <= 4 * 1024 * 1024) parts.push(chunk.subarray(start, end))
      if (lf >= 0 || pos === size) {
        if (bytes <= 4 * 1024 * 1024)
          yield (parts.length === 1 ? parts[0]! : Buffer.concat(parts)).toString()
        parts = []
        bytes = 0
      }
      start = end + 1
    }
  }
}
function containsPersistedMessage(fd: number, size: number): boolean {
  const needle = Buffer.from('"type":"message"')
  let carry = Buffer.alloc(0)
  for (let pos = 0; pos < size; pos += 65536) {
    const chunk = Buffer.alloc(Math.min(65536, size - pos))
    if (readSync(fd, chunk, 0, chunk.length, pos) !== chunk.length) throw fail('changed')
    if (Buffer.concat([carry, chunk]).includes(needle)) return true
    carry = chunk.subarray(Math.max(0, chunk.length - needle.length))
  }
  return false
}
function catalog() {
  const next = new Map<string, FileRecord>()
  let skipped = 0
  function scan(dir: string, buckets: boolean) {
    if (realpathSync(dir) !== dir) throw Error('Invalid session directory')
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, ent.name)
      try {
        if (ent.isSymbolicLink()) {
          skipped++
          continue
        }
        if (buckets && ent.isDirectory()) {
          scan(path, false)
          continue
        }
        if (!ent.isFile() || !ent.name.endsWith('.jsonl')) continue
        const s = statSync(path)
        const rev = revision(s)
        const key = createHash('sha256').update(path).digest('hex')
        const prior = files.get(key)
        if (prior?.revision === rev) {
          next.set(key, prior)
          continue
        }
        const session = verified(path, rev, fd => {
          const n = Math.min(s.size, 65536)
          const head = range(fd, 0, n).split('\n')
          if (n < s.size) head.pop()
          const h = parse(head.shift() ?? '')
          if (h?.type !== 'session' || typeof h.cwd !== 'string' || typeof h.id !== 'string')
            throw Error('Invalid header')
          let name: string | undefined, prompt: string | undefined, child: string | undefined
          const headerTimestamp = typeof h.timestamp === 'string' ? Date.parse(h.timestamp) : NaN
          const hasHeaderTimestamp = Number.isFinite(headerTimestamp)
          let startedAt = hasHeaderTimestamp ? headerTimestamp : 0
          let updatedAt = startedAt, hasMessage = false, tailName = false
          const inspect = (line: string, tail: boolean) => {
            const e = parse(line)
            if (!e) return
            child ??= shubMarkerFromEntry(e)?.agent
            if (e.type === 'session_info') {
              name = typeof e.name === 'string' ? e.name.trim() : ''
              if (tail) tailName = true
            }
            if (e.type === 'message') {
              hasMessage = true
              if (typeof e.timestamp === 'string') {
                const timestamp = Date.parse(e.timestamp)
                if (Number.isFinite(timestamp)) {
                  if (!hasHeaderTimestamp && (startedAt === 0 || startedAt > timestamp))
                    startedAt = timestamp
                  updatedAt = Math.max(updatedAt, timestamp)
                }
              }
              if (!tail) prompt ??= promptTitle(e)
            }
          }
          for (const line of head) inspect(line, false)
          if (s.size > n) {
            for (const line of range(fd, s.size - n, n).split('\n').slice(1)) inspect(line, true)
            // The most recent rename may be in the middle; only decode relevant records.
            if (!tailName || (!name && !prompt)) {
              for (const line of metadataLines(fd, s.size)) {
                if (!line.includes('session_info') && (prompt || !line.includes('"user"'))) continue
                const e = parse(line)
                if (!tailName && e?.type === 'session_info')
                  name = typeof e.name === 'string'
                    ? e.name.trim()
                    : ''
                if (e?.type === 'message') {
                  hasMessage = true
                  prompt ??= promptTitle(e)
                }
                if (tailName && prompt) break
              }
            }
          }
          if (!hasMessage) hasMessage = containsPersistedMessage(fd, s.size)
          if (!hasMessage) return null
          return {
            key,
            cwd: h.cwd,
            name: name || prompt || 'New session',
            child,
            startedAt: startedAt || s.mtimeMs,
            updatedAt: updatedAt || s.mtimeMs,
          }
        })
        if (session) next.set(key, { path, revision: rev, size: s.size, session, cost: 0 })
      } catch {
        skipped++
      }
    }
  }
  try {
    scan(realpathSync(workerData.root), true)
  } catch (error) {
    if (!isObject(error) || error.code !== 'ENOENT') throw error
  }
  files.clear()
  used = 0
  for (const [k, f] of next) {
    files.set(k, f)
    used += f.cost
  }
  return {
    sessions: [...files.values()].map(f => f.session).sort((a, b) =>
      b.updatedAt - a.updatedAt || a.key.localeCompare(b.key)
    ),
    skipped,
  }
}
function read(f: FileRecord) {
  if (f.size > MAX_SESSION_BYTES) throw fail('too-large')
  return verified(f.path, f.revision, fd => {
    const lines = range(fd, 0, f.size).split('\n')
    const h = parse(lines.shift() ?? '')
    if (h?.version !== 3 && h?.version !== 2) throw fail('unsupported')
    const entries = lines.flatMap((l, i) => {
      if (!l.trim()) return []
      const e = parse(l)
      if (!e && i === lines.length - 1) return []
      if (!e || typeof e.id !== 'string') throw fail('invalid')
      if (
        h.version === 2 && e.type === 'message' && isObject(e.message)
        && e.message.role === 'hookMessage'
      ) return [{ ...e, message: { ...e.message, role: 'custom' } }]
      return [e]
    })
    return sessionHistoryFromEntries(entries, entries.at(-1)?.id).messages
  })
}
function search(q: Extract<LibraryRequest, { op: 'search' }>): LibraryResults {
  const literal = new RegExp(q.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
  const scope = [...files.values()]
    .filter(f => q.folder === null || f.session.cwd === q.folder)
    .sort((a, b) =>
      b.session.updatedAt - a.session.updatedAt || a.session.key.localeCompare(b.session.key)
    )
  const hits: LibraryResults['hits'] = []
  let searched = 0, matched = 0
  for (const f of scope) {
    let excerpt: string | undefined
    const title = literal.test(f.session.name)
    if (!title) {
      try {
        if (f.searchText === undefined) {
          if (f.unreadable || f.size > MAX_SESSION_BYTES) continue
          // A narrower folder search may reclaim text belonging to other folders.
          if (q.folder !== null && used + (f.required ?? f.size) > SEARCH_TEXT_BUDGET_BYTES) {
            for (const other of files.values()) {
              if (other.searchText !== undefined && other.session.cwd !== q.folder) {
                used -= other.cost
                other.cost = 0
                other.searchText = undefined
                other.required = undefined
              }
            }
          }
          if (f.required !== undefined && used + f.required > SEARCH_TEXT_BUDGET_BYTES) continue
          // A NUL boundary prevents one literal match from crossing two messages while
          // retaining one allocation per session instead of thousands of string entries.
          const searchText = read(f)
            .filter(m => m.role === 'user' || m.role === 'assistant')
            .map(m => text(m.content))
            .filter(Boolean)
            .join('\0')
          const cost = 64 + 2 * searchText.length
          f.required = cost
          if (used + cost > SEARCH_TEXT_BUDGET_BYTES) continue
          used += cost
          f.cost = cost
          f.searchText = searchText
        }
        const match = literal.exec(f.searchText)
        if (match) {
          const i = match.index
          const start = Math.max(0, f.searchText.lastIndexOf('\0', i - 1) + 1, i - 45)
          const boundary = f.searchText.indexOf('\0', i)
          const end = Math.min(
            boundary < 0 ? f.searchText.length : boundary,
            i + match[0].length + 75,
          )
          excerpt = f.searchText.slice(start, end)
        }
      } catch {
        f.unreadable = true
        continue
      }
    }
    searched++
    if (!title && excerpt === undefined) continue
    if (Math.floor(matched++ / 50) === q.page) hits.push({ key: f.session.key, excerpt })
  }
  return { hits, searched, total: scope.length, matched }
}
parentPort!.on('message', ({ id, q }: { id: number; q: LibraryRequest }) => {
  try {
    let result
    if (q.op === 'catalog') result = catalog()
    else if (q.op === 'search') result = search(q)
    else {
      const f = files.get(q.key)
      if (!f) throw fail('missing')
      result = read(f)
    }
    parentPort!.postMessage({ id, result })
  } catch (error) {
    parentPort!.postMessage({
      id,
      error: 'Session library operation failed.',
      code: isObject(error) && typeof error.libraryCode === 'string'
        ? error.libraryCode
        : undefined,
    })
  }
})
