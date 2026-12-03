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
    timestamp: '2026-01-01T10:00:00.000Z',
    cwd: '/missing/project',
  }
  const entries = [
    header,
    {
      type: 'message',
      id: 'u',
      parentId: null,
      timestamp: '2026-01-01T10:01:00.000Z',
      message: { role: 'user', content: 'needle in saved body' },
    },
    {
      type: 'message',
      id: 'a',
      parentId: 'u',
      timestamp: '2026-01-01T10:14:00.000Z',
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
      timestamp: '2026-01-01T10:18:00.000Z',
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
  await writeFile(
    join(bucket, 'other.jsonl'),
    [
      {
        type: 'session',
        version: 3,
        id: 'other',
        timestamp: '2026-01-02T08:00:00.000Z',
        cwd: '/missing/other',
      },
      {
        type: 'message',
        id: 'other-user',
        parentId: null,
        timestamp: '2026-01-02T08:01:00.000Z',
        message: { role: 'user', content: 'A different conversation' },
      },
    ]
      .map(entry => JSON.stringify(entry))
      .join('\n') + '\n',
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
      try { await page.locator('.session-library-row').first().waitFor({ timeout: 10_000 }); }
      catch { return { stage: 'catalog', text: await page.locator('body').innerText(),
        title: await page.title(), paths: await page.evaluate(() => performance.getEntriesByType('resource')
          .map(entry => entry.name).filter(name => name.includes('/api/'))) }; }
      const treeToggle = page.getByRole('button', { name: 'Tree', exact: true });
      const flatToggle = page.getByRole('button', { name: 'Flat', exact: true });
      const treeActive = await treeToggle.getAttribute('aria-pressed');
      const rootDisclosure = page.locator('.session-library-folder-chevron').first();
      await rootDisclosure.click();
      const treeRootCollapsed = await rootDisclosure.getAttribute('aria-expanded');
      await rootDisclosure.click();
      const treeRootReopened = await rootDisclosure.getAttribute('aria-expanded');
      await flatToggle.click();
      const flatActive = await flatToggle.getAttribute('aria-pressed');
      await treeToggle.click();
      await page.getByRole('button', { name: 'Titles', exact: true }).click();
      await page.getByRole('searchbox', { name: 'Filter session titles' }).fill('Fixture');
      const titleMatches = await page.locator('.session-library-row').count();
      await page.getByRole('button', { name: 'Conversations', exact: true }).click();
      await page.getByRole('searchbox', { name: 'Search conversations' }).fill('needle in');
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      try {
        await page.getByText('1 match', { exact: true }).waitFor({ timeout: 10_000 });
      }
      catch { return { stage: 'search', text: await page.locator('body').innerText(),
        paths: await page.evaluate(() => performance.getEntriesByType('resource')
          .map(entry => entry.name).filter(name => name.includes('/api/'))) }; }
      const matches = await page.locator('.session-library-row').count();
      const row = page.locator('.session-library-row').first();
      const rowHeight = await row.evaluate(element => Math.round(element.getBoundingClientRect().height));
      const sessionTimes = await row.locator('.session-library-row-times time').evaluateAll(elements =>
        elements.map(element => ({ dateTime: element.dateTime, text: element.textContent })));
      await page.locator('.session-library-list-title h2').click();
      await page.keyboard.press('/');
      const shortcutFocused = await page.getByRole('searchbox', { name: 'Search conversations' })
        .evaluate(element => document.activeElement === element);
      await row.focus();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await page.locator('.conversation').waitFor();
      const actionNames = await page.locator('.conversation button').allTextContents();
      const mutationControls = actionNames.filter(text => /fork|delete|retry|open file|session/i.test(text));
      const paths = await page.evaluate(() => [...new Set(performance.getEntriesByType('resource')
        .map(entry => new URL(entry.name).pathname).filter(path => path.startsWith('/api/')))]);
      await page.setViewportSize({ width: 390, height: 844 });
      const overflow = await page.evaluate(() => document.body.scrollWidth > innerWidth);
      const mobileReader = await page.locator('.session-library-reader').isVisible();
      await page.getByRole('button', { name: 'Back to results' }).click();
      const restored = await page.locator('.session-library-row').first().isVisible();
      await page.getByRole('searchbox', { name: 'Search conversations' }).focus();
      await page.keyboard.press('Escape');
      const escapeCleared = await page.getByRole('searchbox', { name: 'Search conversations' }).inputValue() === '';
      return { matches, mutationControls, paths, overflow, mobileReader, rowHeight, sessionTimes,
        treeActive, flatActive, treeRootCollapsed, treeRootReopened, titleMatches, shortcutFocused,
        escapeCleared, restored };
    }`,
    )
    const result = JSON.parse(String(raw))
    assert.equal(result.stage, undefined, JSON.stringify(result))
    assert.equal(result.treeActive, 'true')
    assert.equal(result.treeRootCollapsed, 'false')
    assert.equal(result.treeRootReopened, 'true')
    assert.equal(result.flatActive, 'true')
    assert.equal(result.titleMatches, 1)
    assert.equal(result.shortcutFocused, true)
    assert.equal(result.escapeCleared, true)
    assert.equal(result.matches, 1)
    assert.ok(result.rowHeight <= 90, String(result.rowHeight))
    assert.deepEqual(result.sessionTimes.map((time: { dateTime: string }) => time.dateTime), [
      '2026-01-01T10:00:00.000Z',
      '2026-01-01T10:18:00.000Z',
    ])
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
