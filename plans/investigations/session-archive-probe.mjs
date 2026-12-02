// Research probe, not a production reader. Node >=24, no packages or real sessions.
// Run from any directory: node plans/investigations/session-archive-probe.mjs
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'
import { SessionLibrary } from '../../server/features/session-library/library.ts'
import { extendSessionHistory, sessionHistoryFromEntries } from '../../server/session-snapshot.ts'

const dir = fs.mkdtempSync(join(tmpdir(), 'livecraft-archive-probe-'))
const dbPath = join(dir, 'probe.sqlite')
const sessions = Number(process.argv[2] ?? 512)
assert.ok(Number.isInteger(sessions) && sessions >= 512 && sessions <= 4096 && sessions % 64 === 0)
const files = []
const counters = { reads: 0, bytes: 0 }
const round = (n) => Math.round(n * 100) / 100
function timed(fn) {
  const start = performance.now()
  const result = fn()
  return { ms: round(performance.now() - start), result }
}
function message(id, parentId, role, content) {
  return { type: 'message', id, parentId, message: { role, content } }
}
function textOf(m) {
  if (typeof m.content === 'string') return m.content
  return m.content.filter(p => p.type === 'text').map(p => p.text).join('\n')
}
function rows(history) {
  return history
    .messages
    .filter(m => m.role === 'assistant' || m.role === 'user')
    .map(m => [m.entryId, textOf(m)])
    .filter(([, body]) => body.length)
}
// Active branch, pre-compaction history and search scope, via the real projection.
const tree = [
  message('u', null, 'user', 'root'),
  message('old', 'u', 'assistant', 'abandoned'),
  message('a', 'u', 'assistant', [{ type: 'thinking', thinking: 'private' }, {
    type: 'text',
    text: 'visible',
  }]),
  message('t', 'a', 'toolResult', 'tool only'),
  { type: 'compaction', id: 'c', parentId: 't', summary: 'summary', firstKeptEntryId: 'a' },
]
const history = sessionHistoryFromEntries(tree, 'c')
assert.deepEqual(history.messages.map(m => m.entryId), ['u', 'a', 't', 'c'])
assert.deepEqual(rows(history), [['u', 'root'], ['a', 'visible']])
assert.equal(extendSessionHistory(history, [message('f', 'u', 'user', 'fork')], 'f'), null)

for (let s = 0; s < sessions; s++) {
  const folder = join(dir, `group-${s % 16}`)
  fs.mkdirSync(folder, { recursive: true })
  const file = join(folder, `${s}.jsonl`)
  const lines = [
    JSON.stringify({
      type: 'session',
      version: 3,
      id: `session-${s}`,
      cwd: `/example/${s % 16}`,
      timestamp: '2026-01-01T00:00:00Z',
    }),
  ]
  const length = s === 0 ? 12000 : 120
  for (let i = 0; i < length; i++) {
    const tool = i % 3 === 2
    const role = tool ? 'toolResult' : i % 3 === 0 ? 'user' : 'assistant'
    const body = tool
      ? 'notsearchable '.repeat(96)
      : `Discuss change ${i} for module${s % 32}: ${'retry budget and local cache. '.repeat(5)}${
        i === 6 && s % 64 === 0 ? 'needle' : ''
      }`
    lines.push(
      JSON.stringify(
        message(String(i), i ? String(i - 1) : null, role, [{ type: 'text', text: body }]),
      ),
    )
  }
  fs.writeFileSync(file, lines.join('\n') + '\n')
  files.push({ file, s, leaf: String(length - 1), size: fs.statSync(file).size })
}
function readRows(f) {
  const data = fs.readFileSync(f.file)
  counters.reads++
  counters.bytes += data.length
  const entries = data.toString().trimEnd().split('\n').slice(1).map(line => JSON.parse(line))
  return rows(sessionHistoryFromEntries(entries, entries.at(-1).id))
}
const memory = []
const memoryBuild = timed(() => {
  for (const f of files) {
    for (const [entry, body] of readRows(f)) {
      memory.push({
        s: f.s,
        entry,
        body: body.toLowerCase(),
      })
    }
  }
})
let db = new DatabaseSync(dbPath)
db.exec('CREATE VIRTUAL TABLE docs USING fts5(s UNINDEXED, entry UNINDEXED, body);')
const build = timed(() => {
  const insert = db.prepare('INSERT INTO docs(s,entry,body) VALUES(?,?,?)')
  db.exec('BEGIN')
  for (const f of files) for (const [entry, body] of readRows(f)) insert.run(f.s, entry, body)
  db.exec('COMMIT')
})
const diskBytes = fs.statSync(dbPath).size
db.close()
function open() {
  db = new DatabaseSync(dbPath)
  return db.prepare('SELECT s,entry,rowid FROM docs WHERE docs MATCH ? ORDER BY rank')
}
let query
const reopen = timed(() => {
  query = open()
})
const preview = db.prepare(
  'SELECT snippet(docs,2,\'\',\'\',\'…\',12) AS text FROM docs WHERE rowid=? AND docs MATCH ?',
)
function sqliteSearch(term) {
  const hits = new Map()
  const match = `"${term}"`
  for (const row of query.iterate(match)) {
    if (!hits.has(row.s)) hits.set(row.s, row)
    if (hits.size === 30) break
  }
  // Generate snippets only for sessions actually returned to the client.
  for (const row of hits.values()) row.preview = preview.get(row.rowid, match).text
  return hits
}
function memorySearch(term) {
  const hits = new Map()
  for (const row of memory) {
    if (!hits.has(row.s) && row.body.includes(term)) hits.set(row.s, row)
    if (hits.size === 30) break
  }
  return hits
}
function sample(fn, term) {
  fn(term)
  const times = Array.from({ length: 21 }, () => timed(() => fn(term)).ms).sort((a, b) => a - b)
  return { median: times[10], p95: times[19] }
}
const beforeQueries = { ...counters }
const queries = {}
for (
  const [term, count] of [['needle', Math.min(30, sessions / 64)], ['missing', 0], [
    'module7',
    Math.min(30, sessions / 32),
  ], ['retry budget', 30]]
) {
  assert.equal(memorySearch(term).size, count)
  assert.equal(sqliteSearch(term).size, count)
  queries[term] = { memory: sample(memorySearch, term), fts: sample(sqliteSearch, term) }
}
assert.equal(sqliteSearch('notsearchable').size, 0)
assert.deepEqual(beforeQueries, counters)
// Known direct append: read from the recorded byte checkpoint; not a general change detector.
const large = files[0]
const appended = Buffer.from(
  JSON.stringify(message('next', large.leaf, 'user', 'suffixhit')) + '\n',
)
fs.appendFileSync(large.file, appended)
const suffix = timed(() => {
  const fd = fs.openSync(large.file, 'r')
  const end = fs.fstatSync(fd).size
  const buffer = Buffer.alloc(end - large.size)
  try {
    assert.equal(fs.readSync(fd, buffer, 0, buffer.length, large.size), buffer.length)
  } finally {
    fs.closeSync(fd)
  }
  const e = JSON.parse(buffer.toString())
  assert.equal(e.parentId, large.leaf)
  db.prepare('INSERT INTO docs(s,entry,body) VALUES(?,?,?)').run(large.s, e.id, e.message.content)
  return buffer.length
})
assert.equal(sqliteSearch('suffixhit').get(0).entry, 'next')
db.close()
const service = new SessionLibrary(dir)
let started = performance.now()
const serviceCatalog = await service.catalog()
const serviceCatalogMs = round(performance.now() - started)
started = performance.now()
const serviceSearch = await service.run({ op: 'search', text: 'needle', folder: null, page: 0 })
const serviceSearchMs = round(performance.now() - started)
started = performance.now()
await service.run({ op: 'search', text: 'missing token probe', folder: null, page: 0 })
const serviceWarmMs = round(performance.now() - started)
assert.equal(serviceCatalog.sessions.length, sessions)
assert.equal(serviceSearch.matched, sessions / 64)
assert.equal(serviceSearch.searched, sessions)
await service.close()
console.log(
  JSON.stringify(
    {
      node: process.version,
      dir,
      sessions: files.length,
      inputBytes: beforeQueries.bytes / 2,
      searchableMessages: memory.length,
      memoryBuildMs: memoryBuild.ms,
      ftsBuildMs: build.ms,
      ftsBytes: diskBytes,
      reopenAndPrepareMs: reopen.ms,
      sourceReadsDuringQueries: counters.reads - beforeQueries.reads,
      queriesMs: queries,
      serviceCatalogMs,
      serviceSearchMs,
      serviceWarmMs,
      serviceSearched: serviceSearch.searched,
      probeRssIncludingBaselinesMiB: round(process.memoryUsage().rss / 1024 / 1024),
      largeFileBeforeBytes: large.size,
      appendReadBytes: suffix.result,
      appendAndCommitMs: suffix.ms,
    },
    null,
    2,
  ),
)
