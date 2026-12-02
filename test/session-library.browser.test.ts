import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import test from 'node:test'

const exec = promisify(execFile)
async function availablePort(): Promise<number> {
  const server = createNetServer()
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  server.close()
  await once(server, 'close')
  return address.port
}
async function waitForBackend(port: number, child: ChildProcess): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (child.exitCode !== null) throw new Error(`backend exited ${child.exitCode}`)
    try {
      await fetch(`http://127.0.0.1:${port}/api/session-library`)
      return
    } catch {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  throw new Error('backend did not start')
}

test('saved-session library searches and opens without a live manager', {
  skip: process.env.LIVECRAFT_BROWSER_TEST !== '1',
  timeout: 60_000,
}, async () => {
  const [{ createServer }, { default: react }] = await Promise.all([
    import('vite'),
    import('@vitejs/plugin-react'),
  ])
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'livecraft-session-library-')))
  const root = join(workspace, 'pi-sessions')
  const bucket = join(root, '--fixture--')
  await Promise.all([mkdir(bucket, { recursive: true }), mkdir(join(workspace, '.playwright'))])
  const header = {
    type: 'session',
    version: 3,
    id: 'fixture',
    timestamp: '2026-01-01',
    cwd: '/missing/project',
  }
  const entries = [
    header,
    {
      type: 'message',
      id: 'u',
      parentId: null,
      message: { role: 'user', content: 'needle in saved body' },
    },
    {
      type: 'message',
      id: 'a',
      parentId: 'u',
      message: {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'read', name: 'read', arguments: { path: 'README.md' } },
          { type: 'text', text: 'Saved answer' },
        ],
      },
    },
    {
      type: 'message',
      id: 'r',
      parentId: 'a',
      message: {
        role: 'toolResult',
        toolCallId: 'read',
        toolName: 'read',
        content: 'file payload',
        isError: false,
      },
    },
    { type: 'session_info', id: 's', parentId: 'r', name: 'Fixture chat' },
  ]
  await writeFile(
    join(bucket, 'fixture.jsonl'),
    entries.map(entry => JSON.stringify(entry)).join('\n') + '\n',
  )
  const backendPort = await availablePort()
  const managerPort = await availablePort()
  const frontendPort = await availablePort()
  const backend = spawn(process.execPath, ['server/backend.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PI_CODING_AGENT_SESSION_DIR: root,
      PI_LIVECRAFT_BACKEND_PORT: String(backendPort),
      PI_LIVECRAFT_MANAGER_PORT: String(managerPort),
      PI_LIVECRAFT_FRONTEND_PORT: String(frontendPort),
      PI_LIVECRAFT_APP_LOG: join(workspace, 'app.log'),
    },
    stdio: 'ignore',
  })
  const vite = await createServer({
    configFile: false,
    cacheDir: join(workspace, 'vite'),
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: frontendPort,
      strictPort: true,
      hmr: false,
      proxy: { '/api': `http://127.0.0.1:${backendPort}` },
    },
  })
  const name = `livecraft-session-library-${process.pid}`
  const cli = async (...args: string[]) => {
    const { stdout } = await exec('playwright-cli', [`-s=${name}`, ...args, '--json'], {
      cwd: workspace,
      env: { ...process.env, NO_UPDATE_NOTIFIER: '1', FORCE_COLOR: '0' },
      timeout: 40_000,
    })
    const value = JSON.parse(stdout)
    assert.ok(!value.isError && !value.result?.isError, stdout)
    return value.result
  }
  try {
    await waitForBackend(backendPort, backend)
    await vite.listen()
    const address = vite.httpServer?.address()
    assert.ok(address && typeof address === 'object')
    await cli('open', 'about:blank', '--browser=chrome')
    const raw = await cli(
      'run-code',
      `async page => {
      await page.goto('http://127.0.0.1:${address.port}/sessions');
      try { await page.locator('.library-row').first().waitFor({ timeout: 10_000 }); }
      catch { return { stage: 'catalog', text: await page.locator('body').innerText(),
        title: await page.title(), paths: await page.evaluate(() => performance.getEntriesByType('resource')
          .map(entry => entry.name).filter(name => name.includes('/api/'))) }; }
      await page.getByRole('textbox', { name: 'Filter session titles or search text' }).fill('needle in');
      await page.getByRole('button', { name: 'Search conversations' }).click();
      try { await page.locator('.library-row').first().waitFor({ timeout: 10_000 }); }
      catch { return { stage: 'search', text: await page.locator('body').innerText(),
        paths: await page.evaluate(() => performance.getEntriesByType('resource')
          .map(entry => entry.name).filter(name => name.includes('/api/'))) }; }
      const matches = await page.locator('.library-row').count();
      await page.locator('.library-row').first().click();
      await page.locator('.conversation').waitFor();
      const actionNames = await page.locator('.conversation button').allTextContents();
      const mutationControls = actionNames.filter(text => /fork|delete|retry|open file|session/i.test(text));
      const paths = await page.evaluate(() => [...new Set(performance.getEntriesByType('resource')
        .map(entry => new URL(entry.name).pathname).filter(path => path.startsWith('/api/')))]);
      await page.setViewportSize({ width: 390, height: 844 });
      const overflow = await page.evaluate(() => document.body.scrollWidth > innerWidth);
      const mobileReader = await page.locator('.library-reader').isVisible();
      await page.getByRole('button', { name: 'Back to results' }).click();
      return { matches, mutationControls, paths, overflow, mobileReader,
        restored: await page.locator('.library-row').first().isVisible() };
    }`,
    )
    const result = JSON.parse(String(raw))
    assert.equal(result.stage, undefined, JSON.stringify(result))
    assert.equal(result.matches, 1)
    assert.deepEqual(result.mutationControls, [])
    assert.deepEqual(
      result
        .paths
        .filter((path: string) =>
          path === '/api/session-library'
          || path === '/api/session-library/search'
          || /^\/api\/session-library\/sessions\/[a-f0-9]{64}$/.test(path)
        )
        .sort(),
      result.paths.sort(),
    )
    assert.equal(result.paths.length, 3)
    assert.equal(result.overflow, false)
    assert.equal(result.mobileReader, true)
    assert.equal(result.restored, true)
  } finally {
    await cli('close').catch(() => {})
    await vite.close()
    backend.kill('SIGTERM')
    await Promise.race([once(backend, 'exit'), new Promise(resolve => setTimeout(resolve, 2_000))])
    if (backend.exitCode === null) backend.kill('SIGKILL')
    await rm(workspace, { recursive: true, force: true })
  }
})
