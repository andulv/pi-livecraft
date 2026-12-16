import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { realpath } from 'node:fs/promises'
import { createServer } from 'node:http'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { promisify } from 'node:util'
import { build } from 'vite'
import { WebSocketServer } from 'ws'
import { BrowserService } from '../server/features/browser/browser-service.ts'
import { attachViewerSocket } from '../server/features/browser/viewer-socket.ts'

// Two separate CLI-owned browsers keep both target and viewer foregrounded. Never attach
// to the current user's browser, expose a real workspace, or serve arbitrary paths.
const cli = promisify(execFile)
const workspace = await realpath('.')
const token = randomUUID()
const service = new BrowserService()
const created = []
const { output } = await build({
  configFile: false,
  logLevel: 'error',
  build: {
    write: false,
    rollupOptions: { input: 'evals/browser-client.mjs', output: { format: 'iife' } },
  },
})
const script = output.find(item => item.type === 'chunk').code
const viewport = process.argv.includes('--mobile')
  ? { width: 390, height: 844, mobile: true }
  : { width: 1280, height: 720, mobile: false }
const fixture =
  `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>
body {margin:0;background:#fff} #flag{width:100%;height:64px;background:#000}
#flag.on{background:#0f0} main{font:20px monospace;height:300vh}
</style><div id="flag"></div><main></main><script>
const flag=document.querySelector('#flag'), main=document.querySelector('main');
main.textContent='Livecraft scrolling fixture 1234567890 '.repeat(2000);
let running=false;
flag.onclick=()=>{flag.classList.toggle('on');if(!running){running=true;
main.animate([{transform:'translateY(0)'},{transform:'translateY(-800px)'}],{duration:4000,iterations:Infinity});
flag.style.position='relative'; flag.style.zIndex='1';}};
</script>`
const server = createServer((req, res) => {
  if (req.headers.host !== host) return res.writeHead(403).end()
  if (req.url === '/target') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(fixture)
  if (req.url === '/' + token) {
    return res.writeHead(200, { 'Content-Type': 'text/html' }).end(
      '<!doctype html><textarea></textarea><img alt=""><script>' + script + '</script>',
    )
  }
  res.writeHead(404).end()
})
const sockets = new WebSocketServer({ noServer: true })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const host = `127.0.0.1:${server.address().port}`
const origin = `http://${host}`
const loop = monitorEventLoopDelay({ resolution: 10 })
try {
  const target = await service.createSession(workspace, `bench-target-${token}`)
  if (target.browserId) created.push(target.browserId)
  assert.ok(target.browserId && target.pageId, 'CLI did not report the fixture page')
  const session = await service.session(workspace, target.browserId, target.pageId)
  await session.setViewport(viewport)
  await session.navigate(origin + '/target')
  server.on('upgrade', (req, socket, head) => {
    if (
      req.headers.host !== host || req.headers.origin !== origin
      || req.url !== `/api/browser/sessions/${token}/tabs/fixture/socket?workspacePath=%2F`
    )
      return socket.destroy()
    sockets.handleUpgrade(req, socket, head, ws => attachViewerSocket(ws, session))
  })
  const name = `bench-viewer-${token}`
  const viewer = await service.createSession(workspace, name)
  if (viewer.browserId) created.push(viewer.browserId)
  assert.ok(viewer.browserId, 'CLI did not report the fixture viewer')
  service.metrics.drain()
  loop.enable()
  const started = performance.now()
  const cpu = process.cpuUsage()
  const { stdout } = await cli('playwright-cli', [
    `-s=${name}`,
    'run-code',
    `async page => {
      await page.goto('${origin}/${token}')
      await page.evaluate(() => window.ready)
      await page.focus('textarea')
      await page.keyboard.type('x'.repeat(32), {delay: 25})
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Performance.enable')
      const busy = async () => (await cdp.send('Performance.getMetrics')).metrics
        .find(metric => metric.name === 'TaskDuration').value
      const before = await busy()
      const started = Date.now()
      await page.evaluate(() => {window.run = window.measure()})
      await page.keyboard.type('x'.repeat(32), {delay: 25})
      const measured = await page.evaluate(() => window.run)
      const viewerBusyPercent = (await busy() - before) * 100000 / (Date.now() - started)
      await cdp.detach()
      return { ...measured, viewerBusyPercent }
    }`,
    '--json',
  ], { timeout: 30_000 })
  const used = process.cpuUsage(cpu)
  const result = JSON.parse(stdout).result
  const client = typeof result === 'string' ? JSON.parse(result) : result
  assert.equal(client?.latencies?.length, 12, 'Expected twelve decoded click responses')
  const activity = service.metrics.drain()
  assert.equal(activity.ackTimeouts, 0)
  assert.equal(client.browserDecodeFailures, 0)
  assert.equal(client.typing.static.length + client.typing.animated.length, 64)
  console.log(
    JSON.stringify({
      node: process.version,
      viewport,
      cpuMs: (used.user + used.system) / 1000,
      elapsedMs: performance.now() - started,
      loopP95Ms: loop.percentile(95) / 1e6,
      activity,
      client,
    }),
  )
} finally {
  loop.disable()
  for (const ws of sockets.clients) ws.terminate()
  sockets.close()
  server.close()
  await Promise.all(created.map(id => service.closeSession(workspace, id)))
}
