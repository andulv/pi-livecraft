import assert from 'node:assert/strict'
import test from 'node:test'
import { isProviderId, parseProvidersReport } from '../shared/providers.ts'
import { ProviderService } from '../server/features/providers/provider-service.ts'
import type { ManagerClient } from '../server/manager-client.ts'
import type { TerminalService } from '../server/features/terminal/session.ts'

function statusEvent(report: unknown, statusKey = 'pi-livecraft.providers'): unknown {
  return {
    kind: 'event',
    event: 'pi',
    sessionId: 'session-1',
    data: {
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey,
      statusText: JSON.stringify(report),
    },
  }
}

const report = {
  protocol: 'pi-livecraft.providers',
  version: 1,
  refreshedAt: 1_000,
  providers: [
    {
      id: 'anthropic',
      name: 'Anthropic',
      configured: true,
      oauth: true,
      authSource: 'stored',
      modelCount: 12,
    },
    {
      id: 'openai',
      name: 'OpenAI',
      configured: true,
      authSource: 'environment',
      authLabel: 'OPENAI_API_KEY',
      modelCount: 30,
    },
    { id: 'bad id; rm -rf', name: 'Bad', configured: true, modelCount: 1 },
    { id: 'groq', configured: false, authSource: 'secret-store', modelCount: -3 },
  ],
}

test('provider ids accept identifiers and refuse shell syntax', () => {
  assert.equal(isProviderId('openai-codex'), true)
  assert.equal(isProviderId('google.vertex_ai'), true)
  for (const value of ['', '-flag', 'a b', 'x;y', '$(id)', 'a'.repeat(81), 7]) {
    assert.equal(isProviderId(value), false)
  }
})

test('the report parser keeps valid providers and normalizes their fields', () => {
  const parsed = parseProvidersReport(report)
  assert.ok(parsed)
  assert.deepEqual(parsed.providers.map(({ id }) => id), ['anthropic', 'openai', 'groq'])
  assert.equal(parsed.providers[1]!.authLabel, 'OPENAI_API_KEY')
  assert.deepEqual(parsed.providers[2], {
    id: 'groq',
    name: 'groq',
    configured: false,
    oauth: false,
    modelCount: 0,
  })
  assert.equal(parseProvidersReport({ ...report, version: 2 }), null)
})

function managerWith(sessions: unknown[], commands: unknown[] = []): ManagerClient {
  return {
    request: async (message: { action: string }) => {
      if (message.action === 'list') return sessions
      commands.push(message)
      return {}
    },
  } as unknown as ManagerClient
}

test('the service keeps the newest report and refreshes through an idle session', async () => {
  const commands: unknown[] = []
  const service = new ProviderService(
    managerWith([{ id: 'busy', status: 'running' }, { id: 'idle', status: 'idle' }], commands),
    {} as TerminalService,
  )
  assert.equal(service.receiveManagerEvent(statusEvent(report, 'pi-livecraft.environment')), false)
  assert.equal(service.receiveManagerEvent(statusEvent(report)), true)
  assert.equal(service.receiveManagerEvent(statusEvent({ ...report, refreshedAt: 500 })), false)
  const snapshot = await service.refresh()
  assert.equal(snapshot.refreshedAt, 1_000)
  assert.equal(snapshot.sessionsAvailable, true)
  assert.equal(snapshot.providers.length, 3)
  assert.deepEqual(commands, [{
    action: 'command',
    sessionId: 'idle',
    command: { type: 'prompt', message: '/livecraft-providers' },
  }])
})

test('login opens a named terminal and types the Pi login command', async () => {
  const written: string[] = []
  let name = 'Terminal 1'
  const session = {
    get name() {
      return name
    },
    setName: (value: string) => {
      name = value
    },
    start: async () => ({ state: 'live' }),
    status: () => ({ state: 'live' }),
    write: (data: string) => written.push(data),
  }
  const terminals = {
    create: () => ({ id: 't1', name: 'Terminal 1', state: 'off', shared: false }),
    existing: () => session,
  } as unknown as TerminalService
  const service = new ProviderService(
    managerWith([]),
    terminals,
    () => ({ command: 'pi', argsPrefix: [] }),
  )
  const terminal = await service.login('/workspace', 'openai-codex')
  assert.deepEqual(terminal, { id: 't1', name: 'Login openai-codex', state: 'live', shared: false })
  assert.deepEqual(written, ['pi auth login openai-codex\r'])
  await assert.rejects(service.login('/workspace', 'x; rm -rf ~'))
})
