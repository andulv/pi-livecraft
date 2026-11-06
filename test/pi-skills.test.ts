import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
interface BrowserContext {
  cwd: string
  sessionManager: { getSessionId(): string }
}
type StartHandler = (_event: unknown, ctx: BrowserContext) => Promise<void>
// Extensions run in Pi's SDK environment, which is not an application dependency.
const { default: registerBrowserSession } = await import(
  new URL('../pi-extensions/browser-session.ts', import.meta.url).href
) as { default: (pi: { on(event: string, handler: StartHandler): void }) => void }

test('refreshes browser identity for logical session changes and preserves workspace configuration', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'livecraft-browser-env-'))
  const oldSession = process.env.PLAYWRIGHT_CLI_SESSION
  const oldUrl = process.env.LIVECRAFT_BROWSER_URL
  let handler: StartHandler | undefined
  registerBrowserSession({
    on(event, callback) {
      assert.equal(event, 'session_start')
      handler = callback
    },
  })
  const context = (id: string): BrowserContext => ({
    cwd,
    sessionManager: { getSessionId: () => id },
  })
  try {
    process.env.LIVECRAFT_BROWSER_URL = 'http://127.0.0.1:1234'
    await handler!({ reason: 'startup' }, context('session-a'))
    assert.equal(process.env.PLAYWRIGHT_CLI_SESSION, 'livecraft-session-a')
    assert.equal(process.env.LIVECRAFT_BROWSER_URL, undefined)
    assert.equal((await stat(join(cwd, '.playwright'))).isDirectory(), true)
    const config = join(cwd, '.playwright', 'cli.config.json')
    await writeFile(config, '{"existing":true}')
    await handler!({ reason: 'new' }, context('session-b'))
    assert.equal(process.env.PLAYWRIGHT_CLI_SESSION, 'livecraft-session-b')
    await handler!({ reason: 'resume' }, context('session-a'))
    assert.equal(process.env.PLAYWRIGHT_CLI_SESSION, 'livecraft-session-a')
    assert.equal(await readFile(config, 'utf8'), '{"existing":true}')
  } finally {
    if (oldSession === undefined) delete process.env.PLAYWRIGHT_CLI_SESSION
    else process.env.PLAYWRIGHT_CLI_SESSION = oldSession
    if (oldUrl === undefined) delete process.env.LIVECRAFT_BROWSER_URL
    else process.env.LIVECRAFT_BROWSER_URL = oldUrl
    await rm(cwd, { recursive: true, force: true })
  }
})

test('ships browser instructions for agent-owned CLI sessions without predicted endpoints', async () => {
  const content = await readFile(
    new URL('../pi-skills/livecraft-browser/SKILL.md', import.meta.url),
    'utf8',
  )
  assert.match(content, /^---\nname: livecraft-browser\ndescription:/)
  assert.match(content, /PLAYWRIGHT_CLI_SESSION/)
  assert.match(content, /playwright-cli open --browser=chrome/)
  assert.match(content, /repeatedly run/)
  assert.doesNotMatch(content, /LIVECRAFT_BROWSER_URL|\/api\/browser\/instances/)
  assert.doesNotMatch(content, /playwright-cli (?:close-all|kill-all)/)
})
