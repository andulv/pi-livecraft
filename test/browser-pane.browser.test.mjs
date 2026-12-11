import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

const exec = promisify(execFile)
async function freePort() {
  const server = createNetServer()
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const { port } = server.address()
  server.close()
  await once(server, 'close')
  return port
}

// Read the actual streamed JPEG. The button has a black field and a white tally label;
// a scan through the middle crosses one white stem per I, without OCR or a golden image.
function showsTally({ width, height, tally }) {
  const image = document.querySelector('.browser-frame')
  if (!image?.complete || !image.naturalWidth) return false
  const scale = image.naturalWidth / width
  if (Math.abs(image.naturalHeight - height * scale) > 1) return false
  const canvas = document.createElement('canvas')
  canvas.width = 180
  canvas.height = 1
  const ctx = canvas.getContext('2d')
  ctx.drawImage(image, (width - 180) * scale, 32 * scale, 180 * scale, scale, 0, 0, 180, 1)
  const { data } = ctx.getImageData(0, 0, 180, 1)
  if (data[0] > 40 || data[179 * 4] > 40) return false
  let stems = 0
  for (let x = 1; x < 180; x++) {
    if (data[x * 4] > 128 && data[(x - 1) * 4] <= 128) stems++
  }
  return stems === tally
}

test(
  'Browser pane forwards right-edge clicks and paints the new label across viewport and zoom changes',
  {
    skip: process.env.LIVECRAFT_BROWSER_TEST !== '1',
    timeout: 120_000,
  },
  async () => {
    const [{ createServer }, { default: react }] = await Promise.all([
      import('vite'),
      import('@vitejs/plugin-react'),
    ])
    const workspace = await realpath(await mkdtemp(join(tmpdir(), 'livecraft-browser-pane-')))
    await mkdir(join(workspace, '.playwright'))
    const backendPort = await freePort()
    const vite = await createServer({
      configFile: false,
      cacheDir: join(workspace, 'vite'),
      plugins: [react()],
      server: {
        host: '127.0.0.1',
        port: await freePort(),
        strictPort: true,
        hmr: false,
        proxy: { '/api': { target: `http://127.0.0.1:${backendPort}`, ws: true } },
      },
    })
    const cli = async (...args) => {
      const { stdout } = await exec('playwright-cli', [
        `-s=livecraft-pane-${process.pid}`,
        ...args,
        '--json',
      ], { cwd: workspace, timeout: 60_000 })
      const value = JSON.parse(stdout)
      assert.ok(!value.isError && !value.result?.isError, stdout)
      return value.result
    }
    let backend, opened = false
    try {
      await vite.listen()
      const frontendPort = vite.httpServer.address().port
      backend = spawn(process.execPath, ['server/backend.ts'], {
        env: {
          ...process.env,
          PI_LIVECRAFT_BACKEND_PORT: String(backendPort),
          PI_LIVECRAFT_FRONTEND_PORT: String(frontendPort),
          PI_LIVECRAFT_MANAGER_PORT: String(await freePort()),
          PI_LIVECRAFT_APP_LOG: join(workspace, 'app.log'),
        },
        stdio: 'ignore',
      })
      await cli('open', 'about:blank', '--browser=chrome')
      opened = true
      await cli(
        'run-code',
        `async page => { await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><title>Tally target</title><button style="position:fixed;right:0;top:0;width:180px;height:64px;border:0;background:black;color:white;font:32px monospace" onclick="this.textContent+=String.fromCharCode(73)">I</button>'); }`,
      )
      await cli(
        'tab-new',
        `http://127.0.0.1:${frontendPort}/test/fixtures/browser-pane.html?workspace=${
          encodeURIComponent(workspace)
        }`,
      )
      await cli(
        'run-code',
        `async page => {
      await page.getByText('Tally target', { exact: true }).click();
      await page.getByRole('button', { name: 'Interact', exact: true }).click();
    }`,
      )
      let tally = 1
      for (const zoom of ['auto', '100']) {
        for (const [width, height] of [[1024, 768], [390, 844], [1280, 900]]) {
          const step = `${width}x${height} at ${zoom}`
          const before = { width, height, tally }
          const after = { width, height, tally: ++tally }
          const result = await cli(
            'run-code',
            `async page => {
          const target = page.context().pages().find(other => other !== page);
          await page.getByLabel('Frame zoom mode').selectOption('${zoom}');
          await page.getByLabel('Browser viewport size').selectOption('${width}x${height}');
          await target.waitForFunction(() => innerWidth === ${width} && innerHeight === ${height});
          await page.waitForFunction(${showsTally}, ${JSON.stringify(before)}, { timeout: 8000 });
          await page.locator('.browser-live').evaluate(el => { el.scrollLeft = el.scrollWidth; el.scrollTop = 0; });
          const frame = page.getByAltText('Live browser view');
          const box = await frame.boundingBox();
          const expectedWidth = await frame.evaluate(img => '${zoom}' === 'auto' ? img.parentElement.clientWidth : img.naturalWidth);
          if (Math.abs(box.width - expectedWidth) > 1) throw new Error('Frame zoom did not take effect');
          await page.mouse.click(box.x + box.width * (1 - 90 / ${width}), box.y + box.height * 32 / ${height});
          await target.waitForFunction(() => document.querySelector('button').textContent === '${
              'I'.repeat(tally)
            }', null, { timeout: 4000 });
          await page.waitForFunction(${showsTally}, ${JSON.stringify(after)}, { timeout: 8000 });
          return await page.getByLabel('Browser viewport size').inputValue();
        }`,
          )
            .catch(error => {
              throw new Error(step, { cause: error })
            })
          assert.equal(JSON.parse(String(result)), `${width}x${height}`, step)
        }
      }
    } finally {
      if (opened) await cli('close').catch(() => {})
      backend?.kill()
      await vite.close()
      await rm(workspace, { recursive: true, force: true })
    }
  },
)
