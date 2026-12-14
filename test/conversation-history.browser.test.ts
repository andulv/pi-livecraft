import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import test from 'node:test'

const exec = promisify(execFile)

const browserTest = process.env.LIVECRAFT_BROWSER_TEST
test('sliding history preserves scroll anchors, live following and navigation', {
  skip: browserTest !== '1' && browserTest !== 'firefox',
  timeout: 120_000,
}, async () => {
  const [{ createServer }, { default: react }] = await Promise.all([
    import('vite'),
    import('@vitejs/plugin-react'),
  ])
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'livecraft-history-scroll-')))
  await mkdir(join(workspace, '.playwright'))
  const name = `livecraft-history-scroll-${process.pid}`
  // A workstation-wide Playwright config can override --browser even in a fresh workspace.
  const env = { ...process.env, NO_UPDATE_NOTIFIER: '1', FORCE_COLOR: '0' } as NodeJS.ProcessEnv
  delete env.PLAYWRIGHT_MCP_CONFIG
  const cli = async (...args: string[]) => {
    const { stdout } = await exec('playwright-cli', [`-s=${name}`, ...args, '--json'], {
      cwd: workspace,
      env,
      timeout: 55_000,
    })
      .catch((error: unknown) => {
        if (error instanceof Error && 'stdout' in error && error.stdout)
          throw new Error(String(error.stdout), { cause: error })
        throw error
      })
    const value = JSON.parse(stdout)
    assert.ok(!value.isError && !value.result?.isError, stdout)
    return value.result
  }
  const vite = await createServer({
    configFile: false,
    cacheDir: join(workspace, 'vite'),
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
  })
  const server = createHttpServer(vite.middlewares)
  try {
    await once(server.listen(0, '127.0.0.1'), 'listening')
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    await cli(
      'open',
      'about:blank',
      browserTest === 'firefox' ? '--browser=firefox' : '--browser=chrome',
    )
    const raw = await cli(
      'run-code',
      `async page => {
      if (page.context().browser().browserType().name() !== '${
        browserTest === 'firefox' ? 'firefox' : 'chromium'
      }')
        throw new Error('Unexpected browser engine');
      await page.goto('http://127.0.0.1:${address.port}/test/fixtures/conversation-scroll.html');
      // The app must preserve the position even when the browser does not anchor a wheel scroll.
      await page.addStyleTag({content: '.conversation { overflow-anchor: none }'});
      const conversation = page.locator('.conversation');
      const rows = conversation.locator('.conversation-history-entry');
      await rows.first().waitFor();
      const atBottom = await conversation.evaluate(el =>
        Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 1);
      const box = await conversation.boundingBox();
      const initialCount = await rows.count();
      const first = await rows.first().getAttribute('data-message-index');
      const offsetAtTop = await rows.first().evaluate(row => {
        const viewport = row.closest('.conversation');
        return row.getBoundingClientRect().top - viewport.getBoundingClientRect().top
          + viewport.scrollTop;
      });
      await page.mouse.move(box.x + 4, box.y + box.height / 2);
      await page.mouse.wheel(0, -100_000);
      // Firefox caps one wheel event to about a screen. First prove real wheel
      // movement paused following; then drive the native scroll position to the edge.
      await conversation.locator('.scroll-to-bottom.visible').waitFor({timeout:5000});
      if (await rows.first().getAttribute('data-message-index') === first)
        await conversation.evaluate(el => { el.scrollTop = 0 });
      await page.waitForFunction(index =>
        document.querySelector('.conversation-history-entry')?.dataset.messageIndex !== index,
      first, {timeout: 5000}).catch(async () => {
        throw new Error('First prepend failed: ' + JSON.stringify(await conversation.evaluate(el => ({
          top: el.scrollTop, height: el.scrollHeight, resume: !!el.querySelector('.scroll-to-bottom.visible')
        }))));
      });
      // Include subsequent frames: skipped rows used to change height after the correction.
      await page.evaluate(async () => {
        for (let frame = 0; frame < 4; frame++) {
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
      });
      const anchor = conversation.locator('[data-message-index="' + first + '"]');
      const offset = await anchor.evaluate(row =>
        row.getBoundingClientRect().top - row.closest('.conversation').getBoundingClientRect().top);
      const count = await rows.count();
      const resume = conversation.locator('.scroll-to-bottom.visible');
      const bounds = () => rows.evaluateAll(list => [
        Number(list[0].dataset.messageIndex), Number(list.at(-1).dataset.messageIndex), list.length,
      ]);
      const settle = () => page.evaluate(async () => {
        for (let i = 0; i < 4; i++) await new Promise(resolve => requestAnimationFrame(resolve));
      });
      // Simulate a lazy image above the current row acquiring a height after commit.
      await rows.first().evaluate(row => { row.style.height = '600px' });
      await settle();
      const afterResize = await anchor.evaluate(row =>
        row.getBoundingClientRect().top - row.closest('.conversation').getBoundingClientRect().top);
      const ranges = [];
      for (const start of [150, 100, 50, 0]) {
        await conversation.evaluate(el => { el.scrollTop = 0 });
        await page.waitForFunction(start =>
          Number(document.querySelector('.conversation-history-entry').dataset.messageIndex) === start,
          start, {timeout: 3000});
        await settle();
        ranges.push(await bounds());
      }
      // At a historical bottom the native viewport is at its end but the reader is not.
      const oldBottom = await rows.last().evaluate(row => {
        const viewport = row.closest('.conversation');
        return row.getBoundingClientRect().bottom - viewport.getBoundingClientRect().top
          - (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop);
      });
      await conversation.evaluate(el => { el.scrollTop = el.scrollHeight });
      await page.waitForFunction(() => document.querySelector('[data-message-index="249"]'), null,
        {timeout: 3000});
      await settle();
      const afterBottom = await conversation.locator('[data-message-index="199"]').evaluate(row =>
        row.getBoundingClientRect().bottom - row.closest('.conversation').getBoundingClientRect().top);
      ranges.push(await bounds());
      await page.evaluate(() => window.appendHistory(1000));
      await settle();
      const afterAppend = await bounds();
      const stillReading = await resume.count();
      await conversation.evaluate(el => { el.scrollTop = el.scrollHeight });
      await page.waitForFunction(() => document.querySelector('[data-message-index="299"]'), null,
        {timeout: 3000});
      await settle();
      ranges.push(await bounds());
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await resume.click();
      await rows.last().getByText('Message 1299', { exact: true }).waitFor();
      await page.evaluate(() => window.appendHistory(5000));
      await rows.last().getByText('Message 6299', { exact: true }).waitFor();
      const followed = await conversation.evaluate(el => ({
        count: el.querySelectorAll('.conversation-history-entry').length,
        gap: el.scrollHeight - el.clientHeight - el.scrollTop,
      }));
      await conversation.focus();
      await page.keyboard.press('PageUp');
      await page.waitForFunction(() => {
        const viewport = document.querySelector('.conversation');
        return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 50;
      }, null, {timeout:5000});
      const pausedAfterPageUp = await resume.count() === 1;
      await page.goto('http://127.0.0.1:${address.port}/test/fixtures/conversation-scroll.html?short');
      await page.waitForFunction(() => {
        const viewport = document.querySelector('.conversation');
        return viewport?.querySelectorAll('.conversation-history-entry').length === 100
          && viewport.scrollHeight > viewport.clientHeight
          && Math.abs(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight) <= 1;
      }, null, {timeout:5000}).catch(async () => {
        throw new Error('Short window: ' + JSON.stringify(await conversation.evaluate(el => ({
          top: el.scrollTop, height: el.scrollHeight, count: el.querySelectorAll('.conversation-history-entry').length
        }))));
      });
      await page.evaluate(() => window.emitPi({
        type: 'message_start', message: {role: 'assistant', content: []},
      }));
      // Let the activity change to writing before measuring steady-state text updates.
      const send = async delta => page.evaluate(delta => window.emitPi({
        type: 'message_update',
        assistantMessageEvent: {type: 'text_delta', contentIndex: 0, delta},
      }), delta);
      await send('Streaming');
      await conversation.getByText('Streaming', {exact: true}).waitFor();
      await send(' more');
      await conversation.getByText('Streaming more', {exact: true}).waitFor();
      const before = await page.evaluate(() => window.shellRenders);
      await page.evaluate(() => {
        for (const delta of [' t', 'e', 'x', 't']) window.emitPi({
          type: 'message_update',
          assistantMessageEvent: {type: 'text_delta', contentIndex: 0, delta},
        });
      });
      await conversation.getByText('Streaming more text', {exact: true}).waitFor();
      const renders = await page.evaluate(() => window.shellRenders) - before;
      return { atBottom, initialCount, count, offsetAtTop, offset, pausedAfterPageUp, renders, followed,
        ranges, oldBottom, afterBottom, afterAppend, stillReading, afterResize };
    }`,
    )
    const result = JSON.parse(String(raw))
    assert.equal(result.renders, 0, 'text deltas should render without rerendering the shell')
    assert.equal(result.atBottom, true, 'existing history should open at the latest message')
    assert.ok(Math.abs(result.afterResize - result.offset) <= 1, JSON.stringify(result))
    assert.deepEqual(result.ranges, [
      [150, 299, 150],
      [100, 299, 200],
      [50, 199, 150],
      [0, 199, 200],
      [100, 249, 150],
      [100, 299, 200],
    ])
    assert.equal(result.stillReading, 1)
    assert.deepEqual(result.afterAppend, [100, 249, 150])
    assert.ok(Math.abs(result.oldBottom - result.afterBottom) <= 1, JSON.stringify(result))
    assert.equal(result.followed.count, 50)
    assert.ok(Math.abs(result.followed.gap) <= 1, JSON.stringify(result.followed))
    assert.equal(result.initialCount, 50, 'only the recent window should mount initially')
    assert.equal(result.count, 100, 'only one earlier batch should mount')
    assert.ok(Math.abs(result.offset - result.offsetAtTop) <= 1, JSON.stringify(result))
    assert.equal(result.pausedAfterPageUp, true, 'Page Up should stop following the latest message')

    const navigation = await cli(
      'run-code',
      `async page => {
      await page.goto('http://127.0.0.1:${address.port}/test/fixtures/conversation-scroll.html?targets');
      const rows = page.locator('.conversation-history-entry');
      await rows.first().waitFor();
      const timing = await page.evaluate(async () => {
        performance.measure('fixture-control');
        // Exercise React's actual development tracks, not a mock of their names.
        let delivered = 0;
        const observer = new PerformanceObserver(list => { delivered += list.getEntries().length });
        observer.observe({type: 'measure', buffered: true});
        for (let i = 0; i < 36; i++) {
          window.appendHistory(2);
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }
        observer.disconnect();
        return {
          delivered,
          retained: performance.getEntriesByType('measure').length,
          control: performance.getEntriesByName('fixture-control', 'measure').length,
        };
      });
      await page.evaluate(() => window.appendHistory(5000 - 72));
      await rows.last().getByText('Message 5299', {exact: true}).waitFor();
      await page.evaluate(() => {
        window.peakRows = 0;
        const content = document.querySelector('.conversation-content');
        new MutationObserver(() => {
          window.peakRows = Math.max(window.peakRows, content.children.length);
        }).observe(content, {childList: true});
      });
      // Observe the short-lived highlight in the page. A second protocol round trip
      // can miss it on a busy Firefox worker.
      const jump = (target, selector) => page.evaluate(({target, selector}) => new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          observer.disconnect();
          reject(new Error('Jump did not highlight ' + selector));
        }, 10000);
        const observer = new MutationObserver(() => {
          const el = document.querySelector(selector + '.conversation-target');
          if (!el) return;
          observer.disconnect();
          clearTimeout(timeout);
          const viewport = el.closest('.conversation').getBoundingClientRect();
          const rect = el.getBoundingClientRect();
          resolve(rect.top < viewport.bottom && rect.bottom > viewport.top);
        });
        observer.observe(document.querySelector('.conversation-content'), {
          attributes: true, attributeFilter: ['class'], subtree: true, childList: true,
        });
        window.jump(target);
      }), {target, selector});
      const tool = {kind: 'tool', id: 'fixture-read'};
      const toolSelector = '[data-tool-call-id="fixture-read"]';
      const visible = [await jump(tool, toolSelector)];
      await page.locator('.tool-call-heading').click();
      await page.locator('.reasoning-summary').click();
      await page.locator('details.reasoning[open]').waitFor();
      visible.push(await jump({kind: 'turn', index: 4000}, '[data-message-index="4000"]'));
      const evicted = await page.locator(toolSelector).count() === 0;
      visible.push(await jump(tool, toolSelector));
      const restored = await page.locator('.tool-call-heading').getAttribute('aria-expanded') === 'true'
        && await page.locator('details.reasoning[open]').count() === 1;
      visible.push(await jump({kind: 'message', index: 201}, '[data-message-index="201"]'));
      const compaction = await page.locator('[data-message-index="201"] .compaction-card').count();
      await page.locator('.scroll-to-bottom.visible').click();
      await rows.last().getByText('Message 5299', {exact:true}).waitFor();
      await page.evaluate(() => window.appendHistory(100));
      await rows.last().getByText('Message 5399', {exact:true}).waitFor();
      return {timing, visible, evicted, restored, compaction, peak: await page.evaluate(() => window.peakRows)};
    }`,
    )
    const jumps = JSON.parse(String(navigation))
    assert.equal(jumps.timing.control, 1)
    assert.ok(jumps.timing.delivered >= 256, JSON.stringify(jumps.timing))
    assert.ok(jumps.timing.retained <= 256, JSON.stringify(jumps.timing))
    assert.deepEqual(jumps.visible, [true, true, true, true])
    assert.ok(jumps.evicted && jumps.restored, JSON.stringify(jumps))
    assert.equal(jumps.compaction, 1)
    assert.ok(jumps.peak <= 151, JSON.stringify(jumps))
  } finally {
    await cli('close').catch(() => {})
    server.close()
    await vite.close()
    await rm(workspace, { recursive: true, force: true })
  }
})
