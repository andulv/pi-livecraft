import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import test from 'node:test'
import { BrowserService } from '../server/features/browser/browser-service.ts'

const exec = promisify(execFile)

test('CLI-owned browser streams, accepts input, and survives observer disconnect', {
  skip: process.env.LIVECRAFT_BROWSER_TEST !== '1',
  timeout: 45_000,
}, async () => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'livecraft-browser-smoke-')))
  await mkdir(join(workspace, '.playwright'))
  const name = `livecraft-smoke-${process.pid}`
  const cli = async (...args: string[]): Promise<Record<string, unknown>> => {
    const { stdout } = await exec('playwright-cli', [`-s=${name}`, ...args, '--json'], {
      cwd: workspace,
      env: { ...process.env, NO_UPDATE_NOTIFIER: '1', FORCE_COLOR: '0' },
      timeout: 15_000,
    })
    const value = JSON.parse(stdout)
    assert.ok(!value.isError && !value.result?.isError, stdout)
    return value
  }
  const service = new BrowserService()
  try {
    await cli('open', 'about:blank', '--browser=chrome')
    await cli(
      'run-code',
      'async page => { await page.setContent("<title>Observer fixture</title><input id=name>"); await page.locator("#name").focus(); }',
    )
    const sessions = await service.list(workspace)
    assert.equal(sessions.length, 1)
    assert.equal(sessions[0].name, name)
    assert.deepEqual(await service.list(join(workspace, 'other')), [])
    await assert.rejects(
      service.tabs(join(workspace, 'other'), sessions[0].id),
      /no longer available/,
    )
    const tabs = await service.tabs(workspace, sessions[0].id)
    assert.equal(tabs[0].title, 'Observer fixture')
    const page = await service.session(workspace, sessions[0].id, tabs[0].id)
    let frames = 0
    const unsubscribe = page.subscribe((event) => {
      if (event.type === 'frame') frames++
    })
    page.addViewer()
    const deadline = Date.now() + 10_000
    while ((frames === 0 || page.status().state !== 'live') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(frames > 0, 'expected a real JPEG screencast frame')
    assert.equal(page.status().url, 'about:blank', 'attachment must not navigate the page')
    await page.dispatchInput({ type: 'insertText', text: 'livecraft-smoke-input' })
    const read = await cli('run-code', 'async page => await page.locator("#name").inputValue()')
    assert.equal(JSON.parse(String(read.result)), 'livecraft-smoke-input')
    page.releaseViewer()
    unsubscribe()
    await service.disconnectAll()
    const after = await cli('tab-list')
    assert.match(String(after.result), /Observer fixture/)
  } finally {
    await service.disconnectAll()
    await cli('close').catch(() => {})
    await rm(workspace, { recursive: true, force: true })
  }
})
