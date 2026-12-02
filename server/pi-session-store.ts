import { createReadStream } from 'node:fs'
import { readdir, open, readFile, realpath, stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { RecentSession } from '../shared/types.ts'
import { isObject } from '../shared/is-object.ts'
import { shubMarkerFromEntry } from '../shared/shub-agent-session.ts'
import { fallbackSessionTitle } from '../shared/session-title.ts'
import {
  resolvePiSessionDirectory,
  sessionDirectory,
  workspaceSessionDir,
} from './pi-session-directory.ts'
import { measureOperation } from './features/diagnostics/operations.ts'
import { performanceRecorder } from './features/diagnostics/performance.ts'

export { resolvePiSessionDirectory, workspaceSessionDir }

interface PiSessionHeader {
  type: 'session'
  id: string
  timestamp: string
  cwd: string
}

const MAX_SESSIONS = 30
const HEAD_CHUNK_BYTES = 8192
const TAIL_CHUNK_BYTES = 16384
/** Upper bound for the forward search for a first prompt beyond the head chunk. Pi writes a
 *  full system prompt entry (tens of KB) before the first user message, and pasted images
 *  make that message itself hundreds of KB, so the head chunk alone cannot find it. */
const PROMPT_SCAN_BYTES = 4 * 1024 * 1024

interface SessionTailScan {
  /** Whether a session_info entry was found; `name` is undefined when it cleared the title. */
  nameFound: boolean
  name: string | undefined
  hasMessage: boolean
  lastMessageAt: number | undefined
  /** Earliest message timestamp seen; meaningful only when the scan reached the head. */
  earliestMessageAt: number | undefined
  /** Whether the scan covered every byte after the head chunk (no early stop). */
  reachedHead: boolean
}

/** Upper bound for cached per-file metadata across every workspace folder. */
const MAX_CACHED_SESSION_FILES = 5000

/**
 * Parsed metadata per session file, keyed by path and valid while the file's size and mtime
 * are unchanged. Pi only appends to session files, so an unchanged size and mtime means
 * unchanged content: a rescan then costs one `stat` per file instead of head and tail reads
 * (and, for sub-agent children, a whole-file usage read). `null` caches files that are not
 * listable sessions yet; they are re-read once they grow.
 */
const sessionMetadataCache = new Map<
  string,
  { size: number; mtimeMs: number; session: RecentSession | null }
>()

/** Scans in progress per workspace folder, shared by every concurrent caller and tab. */
const recentScans = new Map<string, Promise<RecentSession[]>>()

/** Activity scans in progress per workspace folder, shared by every concurrent caller and tab. */
const activityScans = new Map<string, Promise<number>>()

/**
 * Timestamp of the newest session file in one workspace folder, or 0 when it has none. Only
 * directory entries and file metadata are read — no session content — which keeps the cost
 * low enough to ask for every worktree of a project. Concurrent calls for the same folder
 * share one scan.
 */
export async function latestPiSessionActivity(
  cwd: string,
  directory = sessionDirectory,
): Promise<number> {
  const key = `${directory}\0${cwd}`
  const running = activityScans.get(key)
  if (running) {
    performanceRecorder.count('session-scan-shared')
    return running
  }
  const scan = measureOperation(
    'session-store',
    'latest-activity',
    () => scanLatestPiSessionActivity(cwd, directory),
  )
    .finally(() => activityScans.delete(key))
  activityScans.set(key, scan)
  return scan
}

async function scanLatestPiSessionActivity(cwd: string, directory: string): Promise<number> {
  const sessionDir = workspaceSessionDir(cwd, directory)
  let entries
  try {
    entries = await readdir(sessionDir, { withFileTypes: true })
  } catch {
    return 0
  }
  const paths = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map((entry) => join(sessionDir, entry.name))
  performanceRecorder.count('session-files-statted', paths.length)
  const mtimes = await Promise.all(paths.map(async (path) => {
    try {
      return (await stat(path)).mtimeMs
    } catch (error) {
      if (isNotFound(error)) return 0
      throw error
    }
  }))
  return mtimes.reduce((newest, mtime) => Math.max(newest, mtime), 0)
}

/**
 * Reads the metadata for the most recent sessions in a single workspace folder. Concurrent
 * calls for the same folder share one scan, so a caller arriving mid-scan receives the
 * result of the scan already running.
 */
export async function listRecentPiSessions(
  cwd: string,
  directory = sessionDirectory,
): Promise<RecentSession[]> {
  const key = `${directory}\0${cwd}`
  performanceRecorder.count('session-scan-callers')
  const running = recentScans.get(key)
  if (running) {
    performanceRecorder.count('session-scan-shared')
    return running
  }
  const scan = measureOperation(
    'session-store',
    'list-recent',
    () => scanRecentPiSessions(cwd, directory),
  )
    .finally(() => recentScans.delete(key))
  recentScans.set(key, scan)
  return scan
}

async function scanRecentPiSessions(cwd: string, directory: string): Promise<RecentSession[]> {
  const sessionDir = workspaceSessionDir(cwd, directory)
  let entries
  try {
    entries = await readdir(sessionDir, { withFileTypes: true })
  } catch {
    return []
  }
  const paths = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map((entry) => join(sessionDir, entry.name))

  performanceRecorder.count('session-files-statted', paths.length)
  // A file can disappear between `readdir` and `stat` (Pi replaced or removed it); skip it
  // rather than failing the whole scan.
  const withStats = await Promise.all(paths.map(async (path) => {
    try {
      const { mtimeMs, size } = await stat(path)
      return [{ path, mtimeMs, size }]
    } catch (error) {
      if (isNotFound(error)) return []
      throw error
    }
  }))
  const candidates = withStats.flat().sort((a, b) => b.mtimeMs - a.mtimeMs)
  const ordinary: RecentSession[] = []
  const shubChildren: RecentSession[] = []
  const batchSize = MAX_SESSIONS * 2
  // Hidden child runs must not consume the ordinary-session scan or result budget.
  // Read metadata in bounded batches, continuing past bursts of shub-agent runs.
  for (let offset = 0; offset < candidates.length; offset += batchSize) {
    const batch = await Promise.all(
      candidates
        .slice(offset, offset + batchSize)
        .map(({ path, mtimeMs, size }) => readCachedPiSession(path, mtimeMs, size)),
    )
    for (const session of batch) {
      if (session?.cwd !== cwd) continue
      const group = session.shubAgent !== undefined ? shubChildren : ordinary
      group.push(session)
    }
    // Both result groups are capped at MAX_SESSIONS downstream, so once each holds enough,
    // reading older candidates (and whole-file usage scans for children) is pure waste —
    // this is what keeps a cold scan of a folder with many child runs bounded.
    if (ordinary.length >= MAX_SESSIONS && shubChildren.length >= MAX_SESSIONS) break
  }

  const newest = (sessions: RecentSession[]): RecentSession[] =>
    sessions.sort((left, right) => right.updatedAt - left.updatedAt).slice(0, MAX_SESSIONS)
  return [...newest(ordinary), ...newest(shubChildren)]
    .sort((left, right) => right.updatedAt - left.updatedAt)
}

/** Verifies that a file belongs to the Pi session directory before loading its metadata. */
export async function loadPiSession(path: string): Promise<RecentSession> {
  return measureOperation('session-store', 'load', () => loadVerifiedPiSession(path))
}

async function loadVerifiedPiSession(path: string): Promise<RecentSession> {
  const [canonicalPath, canonicalDirectory] = await Promise.all([
    realpath(path),
    realpath(sessionDirectory),
  ])
  const relativePath = relative(canonicalDirectory, canonicalPath)
  if (!relativePath || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath))
    throw new Error('Pi session file must be stored in the Pi session directory')
  const { mtimeMs, size } = await stat(canonicalPath)
  const session = await readCachedPiSession(canonicalPath, mtimeMs, size)
  if (!session) throw new Error('Invalid Pi session file')
  return session
}

/** Loads known sessions by their file paths, skipping anything no longer on disk. */
export async function resolvePiSessions(paths: readonly string[]): Promise<RecentSession[]> {
  const sessions = await Promise.all(
    paths.map((path) => loadPiSession(path).catch(() => null)),
  )
  return sessions.filter((session): session is RecentSession => session !== null)
}

/** Returns cached metadata while a file's size and mtime are unchanged, else re-reads it. */
async function readCachedPiSession(
  path: string,
  mtimeMs: number,
  size: number,
): Promise<RecentSession | null> {
  const cached = sessionMetadataCache.get(path)
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    performanceRecorder.count('session-metadata-hit')
    return cached.session
  }
  performanceRecorder.count('session-metadata-miss')
  const session = await readPiSession(path, mtimeMs)
  sessionMetadataCache.delete(path)
  sessionMetadataCache.set(path, { size, mtimeMs, session })
  if (sessionMetadataCache.size > MAX_CACHED_SESSION_FILES) {
    const oldest = sessionMetadataCache.keys().next().value
    if (oldest !== undefined) sessionMetadataCache.delete(oldest)
  }
  return session
}

/** Reads session metadata without loading full histories: the header and first user
 *  message come from the head, while the latest session_info name and the last message
 *  timestamp are found by scanning backwards from the end until both are located. This
 *  mirrors Pi's own rule that the last session_info entry wins, including clears. */
async function readPiSession(path: string, updatedAt: number): Promise<RecentSession | null> {
  let canonicalPath: string
  try {
    canonicalPath = await realpath(path)
  } catch {
    return null
  }

  let size: number
  try {
    size = (await stat(canonicalPath)).size
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }

  let headContent: string
  try {
    headContent = await readChunk(canonicalPath, 0, Math.min(size, HEAD_CHUNK_BYTES))
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }

  // First complete line is the header
  const firstNewline = headContent.indexOf('\n')
  const headerLine = firstNewline >= 0
    ? headContent.slice(0, firstNewline).trim()
    : headContent.trim()
  const header = parseHeader(headerLine || undefined)
  if (!header) return null

  let cwd: string
  try {
    cwd = await realpath(header.cwd)
  } catch {
    return null
  }

  let name: string | undefined
  let shubAgent: string | undefined
  let ownerSessionId: string | undefined
  let hasMessage = false
  let firstMessageAt: number | undefined
  let lastMessageAt: number | undefined
  let prompt: string | undefined

  // Scan head lines (after the header) for the first user message and any early
  // session_info or message timestamps. The head is truncated when the file is larger
  // than its chunk; its trailing partial line is completed by the backwards scan.
  if (firstNewline >= 0) {
    const headLines = headContent.slice(firstNewline + 1).split('\n')
    const headPartial = size > HEAD_CHUNK_BYTES ? headLines.pop() : undefined
    for (const line of headLines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const value = parseLine(trimmed)
      if (!value) continue
      // The ownership marker is written at child startup, so it sits in the head.
      const marker = shubMarkerFromEntry(value)
      if (marker) {
        shubAgent = marker.agent
        ownerSessionId = marker.ownerSessionId
      }
      if (value.type === 'session_info') {
        name = typeof value.name === 'string' && value.name.trim() ? value.name.trim() : undefined
      }
      if (value.type !== 'message') continue
      hasMessage = true
      prompt ??= promptTitle(value)
      if (typeof value.timestamp === 'string') {
        const timestamp = Date.parse(value.timestamp)
        if (!Number.isNaN(timestamp)) {
          // The head scan starts at the file start, so the first message seen is the
          // session's first message; the header timestamp is the fallback.
          if (firstMessageAt === undefined) firstMessageAt = timestamp
          if (lastMessageAt === undefined || timestamp > lastMessageAt) lastMessageAt = timestamp
        }
      }
    }
    if (headPartial !== undefined) {
      const tail = await scanSessionTail(canonicalPath, size, headPartial)
      // The backwards scan covers everything after the head chunk, so its session_info
      // is the latest one and replaces any name found in the head.
      if (tail.nameFound) name = tail.name
      hasMessage = hasMessage || tail.hasMessage
      if (
        tail.lastMessageAt !== undefined
        && (lastMessageAt === undefined || tail.lastMessageAt > lastMessageAt)
      ) lastMessageAt = tail.lastMessageAt
      // When the scan walked to the head boundary it saw every message the head could
      // not, so its earliest message is the session's first message whenever the head
      // scan found none (a large early line can push the first message past the head).
      if (tail.reachedHead && tail.earliestMessageAt !== undefined)
        firstMessageAt ??= tail.earliestMessageAt
    }
  }

  if (!hasMessage) return null
  // The title fallback needs the first prompt only when Pi persisted no name.
  if (!name && prompt === undefined && size > HEAD_CHUNK_BYTES)
    prompt = await findFirstPromptTitle(canonicalPath)

  // Only child runs are measured: tokens their LLM calls processed versus the
  // report size they delivered. The per-file metadata cache keeps this whole-file read to
  // once per file version.
  const usage = shubAgent === undefined
    ? undefined
    : await childSessionUsage(canonicalPath)
  const measured = usage !== undefined && usage.totalTokens > 0 && usage.outputChars > 0
  const createdAt = Date.parse(header.timestamp)
  const rawName = name || prompt || 'New session'
  return {
    id: header.id,
    cwd,
    name: rawName,
    sessionPath: canonicalPath,
    ...(shubAgent !== undefined ? { shubAgent, ownerSessionId } : {}),
    ...(measured
      ? {
        shubTotalTokens: usage.totalTokens,
        shubContextTokens: usage.contextTokens,
        shubOutputChars: usage.outputChars,
      }
      : {}),
    firstMessageAt: firstMessageAt ?? (Number.isNaN(createdAt) ? undefined : createdAt),
    updatedAt: lastMessageAt ?? (Number.isNaN(createdAt) ? updatedAt : createdAt),
  }
}

/** Scans a session file backwards from its end for the latest session_info entry and
 *  the latest message timestamp, stopping once both are found or the head region begins.
 *  `headPartial` completes the line that the truncated head chunk ended with. */
async function scanSessionTail(
  path: string,
  size: number,
  headPartial: string,
): Promise<SessionTailScan> {
  const scan: SessionTailScan = {
    nameFound: false,
    name: undefined,
    hasMessage: false,
    lastMessageAt: undefined,
    earliestMessageAt: undefined,
    reachedHead: false,
  }
  let pending = ''
  let end = size
  while (end > HEAD_CHUNK_BYTES && !(scan.nameFound && scan.lastMessageAt !== undefined)) {
    const start = Math.max(HEAD_CHUNK_BYTES, end - TAIL_CHUNK_BYTES)
    // The earliest chunk completes the line the truncated head ended with, so a
    // session_info entry spanning the head boundary is parsed exactly once. Its first
    // line is therefore complete; every earlier chunk carries its first fragment instead.
    const prefix = start === HEAD_CHUNK_BYTES ? headPartial : ''
    const raw = (prefix + (await readChunk(path, start, end - start)) + pending).split('\n')
    const lines = start === HEAD_CHUNK_BYTES ? raw : raw.slice(1)
    if (start > HEAD_CHUNK_BYTES) pending = raw[0] ?? ''
    for (let index = lines.length - 1; index >= 0; index--) {
      const trimmed = lines[index].trim()
      if (!trimmed || !mayCarrySessionMetadata(trimmed)) continue
      const value = parseLine(trimmed)
      if (!value) continue
      if (!scan.nameFound && value.type === 'session_info') {
        scan.nameFound = true
        scan.name = typeof value.name === 'string' && value.name.trim()
          ? value.name.trim()
          : undefined
      }
      if (value.type !== 'message') continue
      scan.hasMessage = true
      if (typeof value.timestamp === 'string') {
        const timestamp = Date.parse(value.timestamp)
        if (!Number.isNaN(timestamp)) {
          if (
            scan.lastMessageAt === undefined || timestamp > scan.lastMessageAt
          ) scan.lastMessageAt = timestamp
          if (
            scan.earliestMessageAt === undefined || timestamp < scan.earliestMessageAt
          ) scan.earliestMessageAt = timestamp
        }
      }
      if (scan.nameFound && scan.lastMessageAt !== undefined) break
    }
    end = start
  }
  scan.reachedHead = end <= HEAD_CHUNK_BYTES
  return scan
}

/** Derives the fallback title from a user message entry with ordinary (non-command) text. */
export function promptTitle(entry: Record<string, unknown>): string | undefined {
  if (entry.type !== 'message' || !isObject(entry.message) || entry.message.role !== 'user')
    return undefined
  const content = textContent(entry.message.content)
  return content && !content.startsWith('/') ? fallbackSessionTitle(content) : undefined
}

/** Streams a session file from its start until the first ordinary user prompt, within
 *  `PROMPT_SCAN_BYTES`, without holding more than one line in memory. */
async function findFirstPromptTitle(path: string): Promise<string | undefined> {
  performanceRecorder.count('session-content-reads')
  const stream = createReadStream(path, { encoding: 'utf8' })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  let scanned = 0
  try {
    for await (const line of lines) {
      scanned += line.length + 1
      if (line.includes('"user"')) {
        const value = parseLine(line)
        const title = value ? promptTitle(value) : undefined
        if (title) return title
      }
      if (scanned > PROMPT_SCAN_BYTES) return undefined
    }
    return undefined
  } catch (error) {
    if (isNotFound(error)) return undefined
    throw error
  } finally {
    lines.close()
    stream.destroy()
    performanceRecorder.count('session-content-bytes', stream.bytesRead)
  }
}

/** Cheap pre-filter so only lines that can carry a session name or message timestamp are parsed. */
function mayCarrySessionMetadata(line: string): boolean {
  return line.includes('session_info') || line.includes('"message"')
}

interface ChildSessionUsage {
  totalTokens: number
  contextTokens: number
  outputChars: number
}

/** Sums the tokens a shub-agent child's LLM calls processed and the size of the
 *  final report text it delivered, from the usage Pi records on every assistant
 *  message in the session file. */
async function childSessionUsage(path: string): Promise<ChildSessionUsage | undefined> {
  let content: string
  try {
    performanceRecorder.count('session-content-reads')
    const buffer = await readFile(path)
    performanceRecorder.count('session-content-bytes', buffer.byteLength)
    content = buffer.toString('utf8')
  } catch {
    return undefined
  }
  let totalTokens = 0
  let contextTokens = 0
  let outputChars = 0
  for (const line of content.split('\n')) {
    const value = parseLine(line)
    if (!value || value.type !== 'message') continue
    if (!isObject(value.message) || value.message.role !== 'assistant') continue
    const usage = value.message.usage
    if (isObject(usage) && typeof usage.totalTokens === 'number') {
      totalTokens += usage.totalTokens
    }
    if (isObject(usage)) {
      const inputContext = (typeof usage.input === 'number' ? usage.input : 0)
        + (typeof usage.cacheRead === 'number' ? usage.cacheRead : 0)
        + (typeof usage.cacheWrite === 'number' ? usage.cacheWrite : 0)
      if (inputContext > 0) contextTokens = inputContext
    }
    const text = textContent(value.message.content) ?? ''
    if (text.trim()) outputChars = text.length
  }
  return { totalTokens, contextTokens, outputChars }
}

/** Reads a byte range from a file without streaming the full content. */
async function readChunk(path: string, start: number, length: number): Promise<string> {
  performanceRecorder.count('session-content-reads')
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, start)
    performanceRecorder.count('session-content-bytes', bytesRead)
    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await handle.close()
  }
}

function parseHeader(line: string | undefined): PiSessionHeader | null {
  const value = parseLine(line)
  if (
    !value || value.type !== 'session' || typeof value.id !== 'string'
    || typeof value.timestamp !== 'string' || typeof value.cwd !== 'string'
  ) return null
  return { type: 'session', id: value.id, timestamp: value.timestamp, cwd: value.cwd }
}

function parseLine(line: string | undefined): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line ?? '')
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

function textContent(content: unknown): string | undefined {
  if (typeof content === 'string') return content.trim() || undefined
  if (!Array.isArray(content)) return undefined
  const text = content
    .filter((part): part is Record<string, unknown> =>
      isObject(part) && part.type === 'text' && typeof part.text === 'string'
    )
    .map((part) => part.text)
    .join(' ')
    .trim()
  return text || undefined
}
function isNotFound(error: unknown): boolean {
  return isObject(error) && error.code === 'ENOENT'
}
