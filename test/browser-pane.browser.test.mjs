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
  async (t) => {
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
          await page.getByLabel('Browser viewport size').click();
          await page.locator('[data-viewport-key="${width}x${height}"]').click();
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
          return await page.getByLabel('Browser viewport size').getAttribute('data-current-viewport');
        }`,
          )
            .catch(error => {
              throw new Error(step, { cause: error })
            })
          assert.equal(JSON.parse(String(result)), `${width}x${height}`, step)
        }
      }
      await t.test('transient decode failure and viewport restart do not flash a disconnect', async () => {
        await cli(
          'run-code',
          `async page => {
          await page.locator('.browser-frame').evaluate(image => {
            const probe = window.decodeProbe = { attempts: [], warnings: 0 };
            const observer = new MutationObserver(records => {
              for (const record of records) for (const node of record.addedNodes) {
                if (node.classList?.contains('browser-stream-overlay')) probe.warnings++;
              }
            });
            observer.observe(image.parentElement, { childList: true });
            probe.stop = () => observer.disconnect();
            const decode = image.decode.bind(image);
            image.decode = async () => {
              probe.attempts.push(image.src);
              await decode();
              if (probe.attempts.length === 1) throw new DOMException('Invalid image request.', 'EncodingError');
            };
          });
          await page.getByLabel('Browser viewport size').click();
          await page.locator('[data-viewport-key="1024x768"]').click();
          await page.waitForFunction(() => window.decodeProbe.attempts.length >= 2, null, {timeout:4000});
          await page.waitForFunction(${showsTally}, {width:1024,height:768,tally:${tally}}, {timeout:4000});
          await page.evaluate(() => {
            const { attempts, warnings } = window.decodeProbe;
            if (attempts[0] !== attempts[1] || warnings) throw new Error('Expected one silent retry of the same JPEG');
            window.decodeProbe.attempts = [];
            const image = document.querySelector('.browser-frame');
            image.decode = () => {
              window.decodeProbe.attempts.push(image.src);
              return Promise.reject(new DOMException('Bad JPEG', 'EncodingError'));
            };
          });
          await page.getByLabel('Browser viewport size').click();
          await page.locator('[data-viewport-key="1280x900"]').click();
          await page.waitForFunction(() => document.querySelector('.browser-stream-overlay')?.textContent.includes('View disconnected')
            && document.querySelector('[aria-label="Interact"]')?.disabled, null, {timeout:4000});
          await page.evaluate(() => {
            const { attempts, stop } = window.decodeProbe;
            stop();
            delete document.querySelector('.browser-frame').decode;
            delete window.decodeProbe;
            if (attempts.length !== 2 || attempts[0] !== attempts[1]) throw new Error('Expected a bounded retry');
          });
          await page.waitForFunction(${showsTally}, {width:1280,height:900,tally:${tally}}, {timeout:8000});
          await page.waitForFunction(() => !document.querySelector('[aria-label="Browser viewport size"]').disabled);
        }`,
        )
      })
      await t.test('unavailable viewer cannot silently accept a preset', async () => {
        const result = await cli(
          'run-code',
          `async page => {
          const live = page.locator('.browser-live');
          await live.evaluate(el => el.style.display = 'none');
          try {
            await page.waitForFunction(() => document.querySelector('[aria-label="Interact"]')?.disabled);
            return await page.getByLabel('Browser viewport size').isDisabled();
          } finally { await live.evaluate(el => el.style.display = ''); }
        }`,
        )
        assert.equal(JSON.parse(String(result)), true)
      })
      await t.test('agent resize is authoritative across capture reconnect', async () => {
        await cli(
          'run-code',
          `async page => {
          const target = page.context().pages().find(other => other !== page);
          await page.waitForFunction(() => !document.querySelector('[aria-label="Browser viewport size"]').disabled);
          await target.waitForFunction(() => innerWidth === 1280 && innerHeight === 900);
          await page.getByLabel('Frame zoom mode').selectOption('auto');
          await target.setViewportSize({ width: 800, height: 600 });
          await page.waitForFunction(() => document.querySelector('[aria-label="Browser viewport size"]').textContent.includes('800'), null, {timeout:4000});
          const live = page.locator('.browser-live');
          await live.evaluate(el => el.style.display = 'none');
          await page.waitForFunction(() => document.querySelector('[aria-label="Interact"]')?.disabled);
          await target.setViewportSize({ width: 860, height: 640 });
          await live.evaluate(el => el.style.display = '');
          await page.waitForFunction(${showsTally}, {width:860,height:640,tally:${tally}}, {timeout:8000});
          await target.waitForFunction(() => innerWidth === 860);
          const box = await page.getByAltText('Live browser view').boundingBox();
          await page.mouse.click(box.x + box.width * (1 - 90 / 860), box.y + box.height * 32 / 640);
          await target.waitForFunction(() => document.querySelector('button').textContent.length === ${
            tally + 1
          }, null, {timeout:4000});
          await page.waitForFunction(${showsTally}, {width:860,height:640,tally:${
            tally + 1
          }}, {timeout:4000});
        }`,
        )
        tally++
      })
      await t.test('blocked viewport preference storage does not prevent rendering or resizing', async () => {
        await cli(
          'run-code',
          `async page => {
          await page.addInitScript(() => {
            for (const key of ['getItem','setItem']) {
              const original = Storage.prototype[key];
              Storage.prototype[key] = function(...args) {
                if (args[0] === 'pi-livecraft.browser-viewport') throw new DOMException('Blocked', 'SecurityError');
                return original.apply(this,args);
              };
            }
          });
          await page.reload();
          await page.getByText('Tally target', {exact:true}).click();
          await page.getByRole('button', {name:'Interact',exact:true}).click({timeout:5000});
          await page.getByLabel('Browser viewport size').click();
          await page.locator('[data-viewport-key="390x844"]').click();
          await page.waitForFunction(${showsTally}, {width:390,height:844,tally:${tally}}, {timeout:8000});
        }`,
        )
      })
      await t.test('live page skips inventory polls, picker discovers a new tab and closure restores the first tab', async () => {
        await cli(
          'run-code',
          `async page => {
          const reads = [];
          const count = request => {
            if (request.method() === 'GET' && new URL(request.url()).pathname.startsWith('/api/browser/')) reads.push(1);
          };
          page.on('request', count);
          // Span both the three-second tab and five-second session polling deadlines.
          await page.waitForTimeout(5500);
          page.off('request', count);
          if (reads.length) throw new Error('Live page polled inventory ' + reads.length + ' times');
          const extra = await page.context().newPage();
          await extra.setViewportSize({ width: 960, height: 540 });
          await extra.setContent('<title>Temporary tab</title>');
          await page.bringToFront();
          // A busy CLI must not block the connected browser's tab list. Once a tab
          // is known the viewer must not await another inventory before attaching.
          let release;
          const gate = new Promise(resolve => { release = resolve; });
          const listing = '**/api/browser/sessions?*';
          const titles = '**/api/browser/sessions/*/tabs?*';
          const hold = async route => { await gate; await route.continue(); };
          await page.route(listing, hold);
          try {
            await page.getByRole('button', { name: 'Choose browser tab' }).click();
            const extraTab = page.getByText('Temporary tab', {exact:true});
            await extraTab.waitFor({timeout:8000});
            await page.route(titles, hold);
            await extraTab.click();
            await page.waitForFunction(() => document.querySelector('.browser-frame')?.naturalWidth === 960, null, {timeout:8000});
          } finally {
            release();
            await page.unroute(listing, hold);
            await page.unroute(titles, hold);
          }
          await extra.close();
          await page.waitForFunction(${showsTally}, {width:390,height:844,tally:${tally}}, {timeout:8000});
        }`,
        )
      })
    } finally {
      if (opened) await cli('close').catch(() => {})
      backend?.kill()
      await vite.close()
      await rm(workspace, { recursive: true, force: true })
    }
  },
)
