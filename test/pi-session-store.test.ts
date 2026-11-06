import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import test from 'node:test'
import {
  latestPiSessionActivity,
  listRecentPiSessions,
  resolvePiSessionDirectory,
  workspaceSessionDir,
} from '../server/pi-session-store.ts'

async function fixture(): Promise<{ directory: string; workspace: string }> {
  return {
    directory: await mkdtemp(join(tmpdir(), 'pi-sessions-')),
    workspace: await mkdtemp(join(tmpdir(), 'pi-workspace-')),
  }
}

test('resolves Pi session storage with Pi environment precedence', () => {
  const homeDirectory = join('home', 'user')
  const agentDirectory = join('infrastructure', '.pi', 'agent')
  const sessionDirectory = join('custom', 'sessions')

  assert.equal(
    resolvePiSessionDirectory({
      PI_CODING_AGENT_SESSION_DIR: sessionDirectory,
      PI_CODING_AGENT_DIR: agentDirectory,
    }, homeDirectory),
    sessionDirectory,
  )
  assert.equal(
    resolvePiSessionDirectory({ PI_CODING_AGENT_DIR: agentDirectory }, homeDirectory),
    join(agentDirectory, 'sessions'),
  )
  assert.equal(
    resolvePiSessionDirectory({}, homeDirectory),
    join(homeDirectory, '.pi', 'agent', 'sessions'),
  )
})

test('a burst of shub-agent children cannot crowd ordinary sessions out of the recent list', async () => {
  const { directory, workspace } = await fixture()
  const sessions = workspaceSessionDir(workspace, directory)
  await mkdir(sessions, { recursive: true })
  await Promise.all(Array.from({ length: 100 }, async (_, index) => {
    const child = index >= 30
    const path = join(sessions, `${index}.jsonl`)
    await writeSession(
      path,
      workspace,
      String(index),
      child ? `shub-agent/research: task ${index}` : `User session ${index}`,
      undefined,
      undefined,
      child ? { ownerSessionId: 'owner-id', agent: 'research' } : undefined,
    )
    // All 70 children are newer, exceeding both the old scan and result caps.
    await utimes(path, index + 1, index + 1)
  }))
  const recent = await listRecentPiSessions(workspace, directory)
  assert.equal(recent.filter(({ name }) => name.startsWith('User session ')).length, 30)
  assert.equal(recent.filter(({ name }) => name.startsWith('shub-agent/')).length, 30)
})

test('extracts the persisted ownership marker and keeps the display name whole', async () => {
  const { directory, workspace } = await fixture()
  const sessions = workspaceSessionDir(workspace, directory)
  await mkdir(sessions, { recursive: true })
  await writeSession(
    join(sessions, 'child.jsonl'),
    workspace,
    'child-id',
    'shub-agent/research: inspect the session list',
    undefined,
    undefined,
    { ownerSessionId: 'owner-id', agent: 'research' },
  )

  assert.deepEqual(await listRecentPiSessions(workspace, directory), [
    {
      id: 'child-id',
      cwd: await realpath(workspace),
      name: 'shub-agent/research: inspect the session list',
      sessionPath: await realpath(join(sessions, 'child.jsonl')),
      shubAgent: 'research',
      ownerSessionId: 'owner-id',
      firstMessageAt: 1784451600000,
      updatedAt: 1784451600000,
    },
  ])
})

test('measures a shub-agent child run from the usage recorded in its session', async () => {
  const { directory, workspace } = await fixture()
  const sessions = workspaceSessionDir(workspace, directory)
  await mkdir(sessions, { recursive: true })
  const path = join(sessions, 'measured.jsonl')
  const timestamp = '2026-07-19T09:00:00.000Z'
  const turn = (tokens: number, text: string) =>
    JSON.stringify({
      type: 'message',
      timestamp,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text }],
        usage: { totalTokens: tokens },
      },
    })
  await writeFile(
    path,
    [
      JSON.stringify({ type: 'session', version: 3, id: 'measured-id', timestamp, cwd: workspace }),
      JSON.stringify({
        type: 'custom',
        id: 'marker0',
        parentId: null,
        timestamp,
        customType: 'livecraft.shub-agent',
        data: { version: 1, ownerSessionId: 'owner-id', agent: 'research' },
      }),
      JSON.stringify({ type: 'session_info', name: 'shub-agent/research: measured run' }),
      JSON.stringify({
        type: 'message',
        timestamp,
        message: { role: 'user', content: 'measured task' },
      }),
      turn(30000, 'Reading the session store...'),
      turn(18190, 'Final report.'),
    ]
      .join('\n'),
  )

  const [recent] = await listRecentPiSessions(workspace, directory)
  assert.equal(recent.shubAgent, 'research')
  assert.equal(recent.shubTotalTokens, 48190)
  assert.equal(recent.shubOutputChars, 'Final report.'.length)
})

test('a session without an ownership marker stays an ordinary session', async () => {
  const { directory, workspace } = await fixture()
  const sessions = workspaceSessionDir(workspace, directory)
  await mkdir(sessions, { recursive: true })
  // The marker is the only classification: without it, even a shub-agent-shaped name is ordinary.
  await writeSession(
    join(sessions, 'unmarked.jsonl'),
    workspace,
    'unmarked-id',
    'shub-agent/research: never ran through the extension',
  )

  const recent = await listRecentPiSessions(workspace, directory)
  assert.equal(recent.length, 1)
  assert.equal(recent[0].shubAgent, undefined)
  assert.equal(recent[0].ownerSessionId, undefined)
})

test('encodes the workspace folder name the way Pi does', () => {
  const base = join('data', 'pi-sessions')
  // Absolute path: the leading separator is dropped and each remaining separator becomes `-`.
  assert.equal(
    workspaceSessionDir('/home/anders/source/agent/pi-livecraft', base),
    join(base, '--home-anders-source-agent-pi-livecraft--'),
  )
  // Linked worktrees and dotted segments keep their characters.
  assert.equal(
    workspaceSessionDir('/home/anders/source/agent/.worktrees/plan150', base),
    join(base, '--home-anders-source-agent-.worktrees-plan150--'),
  )
  // Repeated or trailing separators do not add extra dashes.
  assert.equal(
    workspaceSessionDir('/home/anders//projects/x/', base),
    join(base, '--home-anders-projects-x--'),
  )
})

test('sorts canonical Pi sessions by their last message timestamp', async () => {
  const { directory, workspace } = await fixture()
  const sessions = workspaceSessionDir(workspace, directory)
  await mkdir(sessions, { recursive: true })
  await writeSession(
    join(sessions, 'older.jsonl'),
    `${workspace}${sep}`,
    'older',
    'Older session',
    undefined,
    '2026-07-19T11:00:00.000Z',
  )
  await writeSession(
    join(sessions, 'newer.jsonl'),
    workspace,
    'newer',
    'Newer session',
    'Renamed session',
  )
  const recent = await listRecentPiSessions(workspace, directory)
  assert.deepEqual(
    recent.map(({ id, name, cwd, firstMessageAt, updatedAt }) => ({
      id,
      name,
      cwd,
      firstMessageAt,
      updatedAt,
    })),
    [
      {
        id: 'older',
        name: 'Older session',
        cwd: workspace,
        firstMessageAt: Date.parse('2026-07-19T11:00:00.000Z'),
        updatedAt: Date.parse('2026-07-19T11:00:00.000Z'),
      },
      {
        id: 'newer',
        name: 'Renamed session',
        cwd: workspace,
        firstMessageAt: Date.parse('2026-07-19T10:00:00.000Z'),
        updatedAt: Date.parse('2026-07-19T10:00:00.000Z'),
      },
    ],
  )
  assert.deepEqual(recent.map(({ sessionPath }) => sessionPath), [
    await realpath(join(sessions, 'older.jsonl')),
    await realpath(join(sessions, 'newer.jsonl')),
  ])
})

test('returns every session in the canonical working directory and omits stale cwd records', async () => {
  const { directory, workspace } = await fixture()
  const folder = workspaceSessionDir(workspace, directory)
  await mkdir(folder, { recursive: true })
  await Promise.all(
    Array.from({ length: 11 }, (_, index) =>
      writeSession(
        join(folder, `${index}.jsonl`),
        workspace,
        String(index),
        `Session ${index}`,
      )),
  )
  await writeSession(join(folder, 'stale.jsonl'), join(directory, 'missing'), 'stale', 'Stale')
  assert.equal((await listRecentPiSessions(workspace, directory)).length, 11)
})

test('uses the first non-command user prompt and hides sessions without messages', async () => {
  const { directory, workspace } = await fixture()
  const folder = workspaceSessionDir(workspace, directory)
  await mkdir(folder, { recursive: true })
  await writeFile(
    join(folder, 'unnamed.jsonl'),
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'unnamed',
        timestamp: '2026-07-19T10:00:00.000Z',
        cwd: workspace,
      }),
      JSON.stringify({ type: 'message', message: { role: 'user', content: '/agent' } }),
      JSON.stringify({
        type: 'message',
        message: { role: 'user', content: 'One two three four five six seven eight nine' },
      }),
    ]
      .join('\n'),
  )
  await writeFile(
    join(folder, 'empty.jsonl'),
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'empty',
        timestamp: '2026-07-19T10:00:00.000Z',
        cwd: workspace,
      }),
      JSON.stringify({ type: 'session_info', name: 'New session' }),
    ]
      .join('\n'),
  )
  const recent = await listRecentPiSessions(workspace, directory)
  assert.equal(recent.length, 1)
  assert.equal(recent[0].name, 'One two three four five six seven eight…')
})

test('finds the first prompt beyond the head chunk when Pi stored no name', async () => {
  const { directory, workspace } = await fixture()
  const folder = workspaceSessionDir(workspace, directory)
  await mkdir(folder, { recursive: true })
  const header = (id: string) =>
    JSON.stringify({
      type: 'session',
      version: 3,
      id,
      timestamp: '2026-09-30T09:00:00.000Z',
      cwd: workspace,
    })
  // Pi 0.87+ persists its full system prompt as a system message before the first prompt.
  await writeFile(
    join(folder, 'system-first.jsonl'),
    [
      header('system-first'),
      JSON.stringify({
        type: 'message',
        message: { role: 'system', content: '', sections: { preamble: 'x'.repeat(30 * 1024) } },
      }),
      JSON.stringify({
        type: 'message',
        message: { role: 'user', content: 'Behind the system prompt' },
      }),
    ]
      .join('\n') + '\n',
  )
  // A pasted image makes the first user line far larger than the head chunk.
  await writeFile(
    join(folder, 'image-first.jsonl'),
    [
      header('image-first'),
      JSON.stringify({
        type: 'message',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'Look at this screenshot' },
            { type: 'image', mimeType: 'image/png', data: 'A'.repeat(300 * 1024) },
          ],
        },
      }),
    ]
      .join('\n') + '\n',
  )
  const names = (await listRecentPiSessions(workspace, directory)).map(({ name }) => name).sort()
  assert.deepEqual(names, ['Behind the system prompt', 'Look at this screenshot'])
})

test('finds a rename buried deep in a large session', async () => {
  const { directory, workspace } = await fixture()
  const folder = workspaceSessionDir(workspace, directory)
  await mkdir(folder, { recursive: true })
  // The rename sits more than 8 KB from both ends of the file, so neither a head nor a
  // tail window can see it; the backwards scan must walk through the padding to reach it.
  const padding = (timestamp: string) =>
    JSON.stringify({
      type: 'message',
      timestamp,
      message: { role: 'assistant', content: 'x'.repeat(20 * 1024) },
    })
  await writeFile(
    join(folder, 'buried.jsonl'),
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'buried',
        timestamp: '2026-07-19T09:00:00.000Z',
        cwd: workspace,
      }),
      padding('2026-07-19T09:00:00.000Z'),
      JSON.stringify({ type: 'session_info', name: 'Renamed session' }),
      padding('2026-07-19T10:00:00.000Z'),
      JSON.stringify({
        type: 'message',
        timestamp: '2026-07-19T11:00:00.000Z',
        message: { role: 'user', content: 'final prompt' },
      }),
    ]
      .join('\n') + '\n',
  )
  const recent = await listRecentPiSessions(workspace, directory)
  assert.equal(recent.length, 1)
  assert.equal(recent[0].name, 'Renamed session')
  assert.equal(recent[0].firstMessageAt, Date.parse('2026-07-19T09:00:00.000Z'))
  assert.equal(recent[0].updatedAt, Date.parse('2026-07-19T11:00:00.000Z'))
})

test('reads a session_info line that spans the head boundary', async () => {
  const { directory, workspace } = await fixture()
  const folder = workspaceSessionDir(workspace, directory)
  await mkdir(folder, { recursive: true })
  const header = JSON.stringify({
    type: 'session',
    version: 3,
    id: 'boundary',
    timestamp: '2026-07-19T09:00:00.000Z',
    cwd: workspace,
  })
  // Size an unparseable filler line so the session_info entry starts 30 bytes before
  // the 8 KB head boundary and is split across the head chunk and the backwards scan.
  const fillerLength = 8192 - 30 - header.length - 2
  await writeFile(
    join(folder, 'boundary.jsonl'),
    [
      header,
      'x'.repeat(fillerLength),
      JSON.stringify({ type: 'session_info', name: 'Boundary name' }),
      JSON.stringify({
        type: 'message',
        timestamp: '2026-07-19T10:00:00.000Z',
        message: { role: 'user', content: 'final prompt' },
      }),
      JSON.stringify({
        type: 'message',
        timestamp: '2026-07-19T11:00:00.000Z',
        message: { role: 'assistant', content: 'y'.repeat(20 * 1024) },
      }),
    ]
      .join('\n') + '\n',
  )
  const recent = await listRecentPiSessions(workspace, directory)
  assert.equal(recent.length, 1)
  assert.equal(recent[0].name, 'Boundary name')
  assert.equal(recent[0].firstMessageAt, Date.parse('2026-07-19T10:00:00.000Z'))
  assert.equal(recent[0].updatedAt, Date.parse('2026-07-19T11:00:00.000Z'))
})

test('falls back to the first prompt when the latest session_info clears the name', async () => {
  const { directory, workspace } = await fixture()
  const folder = workspaceSessionDir(workspace, directory)
  await mkdir(folder, { recursive: true })
  await writeFile(
    join(folder, 'cleared.jsonl'),
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'cleared',
        timestamp: '2026-07-19T10:00:00.000Z',
        cwd: workspace,
      }),
      JSON.stringify({ type: 'session_info', name: 'Old name' }),
      JSON.stringify({
        type: 'message',
        timestamp: '2026-07-19T10:00:00.000Z',
        message: { role: 'user', content: 'the first prompt here' },
      }),
      JSON.stringify({ type: 'session_info', name: '' }),
    ]
      .join('\n') + '\n',
  )
  const recent = await listRecentPiSessions(workspace, directory)
  assert.equal(recent.length, 1)
  assert.equal(recent[0].name, 'the first prompt here')
})

test('reuses parsed metadata until a session file changes size or mtime', async () => {
  const { directory, workspace } = await fixture()
  const sessions = workspaceSessionDir(workspace, directory)
  await mkdir(sessions, { recursive: true })
  const path = join(sessions, 'cached.jsonl')
  await writeSession(path, workspace, 'cached-id', 'Original name')
  await utimes(path, 1000, 1000)
  assert.equal((await listRecentPiSessions(workspace, directory))[0]?.name, 'Original name')

  // Same size and mtime: a stale name proves the content was not read again.
  await writeSession(path, workspace, 'cached-id', 'Replaced name')
  await utimes(path, 1000, 1000)
  assert.equal((await listRecentPiSessions(workspace, directory))[0]?.name, 'Original name')

  await utimes(path, 2000, 2000)
  assert.equal((await listRecentPiSessions(workspace, directory))[0]?.name, 'Replaced name')
})

test('concurrent scans of one workspace share a single result', async () => {
  const { directory, workspace } = await fixture()
  const sessions = workspaceSessionDir(workspace, directory)
  await mkdir(sessions, { recursive: true })
  await writeSession(join(sessions, 'shared.jsonl'), workspace, 'shared-id', 'Shared')

  const [first, second] = await Promise.all([
    listRecentPiSessions(workspace, directory),
    listRecentPiSessions(workspace, directory),
  ])
  assert.equal(first, second)
  assert.notEqual(await listRecentPiSessions(workspace, directory), first)
})

test('workspace activity is the newest session-file mtime, read without file content', async () => {
  const { directory, workspace } = await fixture()
  const sessions = workspaceSessionDir(workspace, directory)
  await mkdir(sessions, { recursive: true })
  const older = join(sessions, 'older.jsonl')
  const newer = join(sessions, 'newer.jsonl')
  await writeSession(older, workspace, 'older', 'Older session')
  await writeSession(newer, workspace, 'newer', 'Newer session')
  await utimes(older, 1000, 1000)
  await utimes(newer, 2000, 2000)

  assert.equal(await latestPiSessionActivity(workspace, directory), 2_000_000)
})

test('a workspace with no session folder or no session files reports no activity', async () => {
  const { directory, workspace } = await fixture()
  assert.equal(await latestPiSessionActivity(workspace, directory), 0)

  const sessions = workspaceSessionDir(workspace, directory)
  await mkdir(sessions, { recursive: true })
  await writeFile(join(sessions, 'notes.txt'), 'not a session')
  assert.equal(await latestPiSessionActivity(workspace, directory), 0)
})

test('reports activity per workspace from that workspace\'s own session folder', async () => {
  const { directory, workspace } = await fixture()
  const worktree = await mkdtemp(join(tmpdir(), 'pi-workspace-'))
  for (const [path, mtime] of [[workspace, 1000], [worktree, 2000]] as const) {
    const sessions = workspaceSessionDir(path, directory)
    await mkdir(sessions, { recursive: true })
    const sessionFile = join(sessions, 'session.jsonl')
    await writeSession(sessionFile, path, 'session-id', 'Session')
    await utimes(sessionFile, mtime, mtime)
  }

  assert.equal(await latestPiSessionActivity(workspace, directory), 1_000_000)
  assert.equal(await latestPiSessionActivity(worktree, directory), 2_000_000)
})

async function writeSession(
  path: string,
  cwd: string,
  id: string,
  name: string,
  renamedName?: string,
  lastMessageTimestamp?: string,
  marker?: { ownerSessionId: string; agent: string },
): Promise<void> {
  const timestamp = id === 'newer' ? '2026-07-19T10:00:00.000Z' : '2026-07-19T09:00:00.000Z'
  await writeFile(
    path,
    [
      JSON.stringify({ type: 'session', version: 3, id, timestamp, cwd }),
      ...(marker
        ? [JSON.stringify({
          type: 'custom',
          id: 'marker0',
          parentId: null,
          timestamp,
          customType: 'livecraft.shub-agent',
          data: { version: 1, ...marker },
        })]
        : []),
      JSON.stringify({ type: 'session_info', name }),
      JSON.stringify({
        type: 'message',
        timestamp: lastMessageTimestamp ?? timestamp,
        message: { role: 'user', content: name },
      }),
      ...(renamedName ? [JSON.stringify({ type: 'session_info', name: renamedName })] : []),
    ]
      .join('\n'),
  )
}
