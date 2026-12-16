// Production components, isolated backend and CLI workspaces. Never attach to existing tabs.
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { build, preview } from 'vite'
import react from '@vitejs/plugin-react'
import { browserCliSessionName } from '../shared/browser-session-name.ts'

async function port() {
  const server = createServer()
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const { port } = server.address()
  server.close()
  await once(server, 'close')
  return port
}

// Runs inside the viewer. Measure DOM action to usable state, not CLI round trips.
async function exercise(phase) {
  window.confirm = () => true
  const one = selector => document.querySelector(selector)
  const rows = () => document.querySelectorAll('.browser-session-item')
  const wait = async (name, ready, start = performance.now()) => {
    while (!ready()) {
      if (performance.now() - start > 30_000) throw new Error(`Timed out: ${name}`)
      await new Promise(requestAnimationFrame)
    }
    result[name] = Math.round(performance.now() - start)
  }
  const result = {}
  if (phase === 'processes') {
    await Promise.all(
      ['browsers', 'snapshot', 'scan'].map(key =>
        wait(key, () => one('output')?.dataset[key] === 'true', 0)
      ),
    )
    return result
  }
  const picker = async (name, count) => {
    one('button[aria-label="Choose browser tab"]').click()
    await wait(name, () => rows().length === count)
  }
  const show = async (name, button) => {
    const previous = one('.browser-frame')
    button.click()
    await wait(name, () => {
      const image = one('.browser-frame')
      return image && image !== previous && image.naturalWidth && image.clientWidth
        && one('[aria-label="Browser viewport size"]:enabled')
    })
  }
  await wait(
    'list',
    () => phase === 'first' ? one('.browser-primary-control') : rows().length === 2,
    0,
  )
  await show('open', one('[aria-label="Open a browser for the selected session"]'))
  const create = performance.getEntriesByName(location.origin + '/api/browser/sessions').at(-1)
  if (!create) throw new Error('Missing browser creation resource timing')
  result.openRequest = Math.round(create.duration)
  result.afterOpenResponse = Math.round(performance.now() - create.responseEnd)
  if (phase === 'first') {
    await picker('warmPicker', 1)
    await show('newTab', one('.browser-picker-actions button'))
    await picker('warmTwoTabs', 2)
    await show('switchTab', one('.browser-session-item[aria-pressed="false"]'))
    await new Promise(resolve => setTimeout(resolve, 5200))
    await picker('expiredPicker', 2)
  } else {
    await picker('twoBrowsers', 3)
    await show('switchBrowser', one('.browser-session-item[aria-pressed="false"]'))
    await picker('reopenPicker', 3)
    await show('closeTab', one('.browser-picker-actions [aria-label="Close this tab"]'))
    await picker('afterClose', 2)
    one('.browser-picker-session-list').click()
    await wait('returnToList', () => !one('.browser-picker') && rows().length === 2)
    for (const left of [1, 0]) {
      one('[aria-label="Close this browser"]').click()
      await wait(
        `closeBrowserTo${left}`,
        () => document.querySelectorAll('.browser-session-group').length === left,
      )
    }
  }
  return result
}

const exec = promisify(execFile)
const root = await realpath(await mkdtemp(join(tmpdir(), 'livecraft-lifecycle-')))
const workspace = join(root, 'target')
const ids = [randomUUID(), randomUUID()]
const viewer = `lifecycle-${randomUUID()}`
const cli = async (...args) => {
  const { stdout } = await exec('playwright-cli', [`-s=${viewer}`, ...args, '--json'], {
    cwd: root,
    timeout: 120_000,
  })
  const value = JSON.parse(stdout)
  if (value.isError || value.result?.isError || (args[0] === 'run-code' && value.result == null)) {
    throw new Error(value.error ?? value.result?.text ?? stdout.slice(0, 700))
  }
  return value.result
}
let backend, server
try {
  for (const dir of [root, workspace]) await mkdir(join(dir, '.playwright'), { recursive: true })
  const backendPort = await port()
  const frontendPort = await port()
  const input = 'evals/browser-lifecycle.html'
  const config = {
    configFile: false,
    plugins: [react()],
    logLevel: 'error',
    build: { outDir: join(root, 'dist'), rollupOptions: { input } },
  }
  await build(config)
  server = await preview({
    ...config,
    preview: {
      host: '127.0.0.1',
      port: frontendPort,
      strictPort: true,
      proxy: { '/api': { target: `http://127.0.0.1:${backendPort}`, ws: true } },
    },
  })
  backend = spawn(process.execPath, ['server/backend.ts'], {
    env: {
      ...process.env,
      PI_LIVECRAFT_BACKEND_PORT: String(backendPort),
      PI_LIVECRAFT_FRONTEND_PORT: String(frontendPort),
      PI_LIVECRAFT_MANAGER_PORT: String(await port()),
      PI_LIVECRAFT_APP_LOG: join(root, 'app.log'),
    },
    stdio: 'ignore',
  })
  await cli('open', 'about:blank', '--browser=chrome')
  const url = `http://127.0.0.1:${frontendPort}/${input}?workspace=${encodeURIComponent(workspace)}`
  const milliseconds = {}
  for (
    const [phase, query] of [
      ['first', 'session=' + ids[0]],
      ['second', 'session=' + ids[1]],
      ['processes', 'processes'],
    ]
  ) {
    const result = await cli(
      'run-code',
      `async page => {
      // No real manager or host process scan. Only the browser inventory is live.
      if ('${phase}' === 'processes') await page.route('**/api/*-processes', async route => {
        await page.waitForTimeout(route.request().url().endsWith('pi-processes') ? 100 : 1000);
        await route.fulfill({json: {processes: [], sampledAt: Date.now()}});
      });
      await page.goto(${JSON.stringify(url + '&' + query)});
      return page.evaluate(${exercise}, '${phase}');
    }`,
    )
    milliseconds[phase] = JSON.parse(result)
    if (phase !== 'processes') {
      // Attribute the latest open without adding any instrumentation to the app.
      const response = await fetch(`http://127.0.0.1:${backendPort}/api/diagnostics`)
      const { operations } = await response.json()
      const open = operations.recent.findLast(entry =>
        entry.kind === 'browser-sessions' && entry.detail === 'create'
      )
      if (!open?.requestId) throw new Error('Missing browser creation operation')
      const stages = operations.recent.filter(entry =>
        entry.kind === 'browser-sessions' && entry.requestId === open.requestId
      )
      milliseconds[phase].openStages = stages.map(({ detail, durationMs }) => ({
        detail,
        durationMs,
      }))
    }
  }
  console.log(JSON.stringify({ milliseconds }))
} finally {
  await cli('close').catch(() => {})
  backend?.kill()
  await server?.close()
  for (const id of ids) {
    await exec('playwright-cli', [`-s=${browserCliSessionName(id)}`, 'close'], {
      cwd: workspace,
      timeout: 15_000,
    })
      .catch(() => {})
  }
  await rm(root, { recursive: true, force: true })
}
