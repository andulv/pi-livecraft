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

test('scrolling into older history keeps the current message in place as the batch lays out', {
  skip: process.env.LIVECRAFT_BROWSER_TEST !== '1',
  timeout: 45_000,
}, async () => {
  const [{ createServer }, { default: react }] = await Promise.all([
    import('vite'),
    import('@vitejs/plugin-react'),
  ])
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'livecraft-history-scroll-')))
  await mkdir(join(workspace, '.playwright'))
  const name = `livecraft-history-scroll-${process.pid}`
  const cli = async (...args: string[]) => {
    const { stdout } = await exec('playwright-cli', [`-s=${name}`, ...args, '--json'], {
      cwd: workspace,
      env: { ...process.env, NO_UPDATE_NOTIFIER: '1', FORCE_COLOR: '0' },
      timeout: 20_000,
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
    await cli('open', 'about:blank', '--browser=chrome')
    const raw = await cli(
      'run-code',
      `async page => {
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
      await page.waitForFunction(index =>
        document.querySelector('.conversation-history-entry')?.dataset.messageIndex !== index,
      first);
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
        await page.mouse.wheel(0, -100_000);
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
      await page.mouse.wheel(0, 100_000);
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
      await page.mouse.wheel(0, 100_000);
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
      });
      const pausedAfterPageUp = await resume.count() === 1;
      await page.goto('http://127.0.0.1:${address.port}/test/fixtures/conversation-scroll.html?short');
      await page.waitForFunction(() => {
        const viewport = document.querySelector('.conversation');
        return viewport?.querySelectorAll('.conversation-history-entry').length === 100
          && viewport.scrollHeight > viewport.clientHeight
          && Math.abs(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight) <= 1;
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
  } finally {
    await cli('close').catch(() => {})
    server.close()
    await vite.close()
    await rm(workspace, { recursive: true, force: true })
  }
})
