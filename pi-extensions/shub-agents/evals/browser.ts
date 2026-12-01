// Opt-in: calls configured model providers. Load explicitly as a Pi extension.
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { browserCliSessionName } from '../../../shared/browser-session-name.ts'
import browser from '../agents/browser.ts'
import { composeSubagentPrompt } from '../define.ts'
import { runShubChild } from '../runner.ts'

const exec = promisify(execFile)

export default function register(pi: ExtensionAPI): void {
  pi.registerFlag('browser-eval-reps', {
    type: 'string',
    default: '1',
    description: 'Browser eval repetitions.',
  })
  pi.on('session_start', async () => {
    try {
      await benchmark(Number(pi.getFlag('browser-eval-reps')))
    } catch (error) {
      console.error(error)
      process.exitCode = 1
    }
  })
}

async function benchmark(reps: number): Promise<void> {
  if (!Number.isInteger(reps) || reps < 1 || reps > 5) throw new Error('Expected 1–5 repetitions.')
  const models = browser.models
  const effort = browser.effort.standard
  const workspace = await mkdtemp(join(tmpdir(), 'livecraft-browser-eval-'))
  const colors = ['blue', 'green'] as const
  const views = [390, 1440] as const
  let clicks: number[] = []
  let color: typeof colors[number] = 'blue'
  let blockedWidth: typeof views[number] = 390
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'POST' && url.pathname === '/saved') {
      clicks.push(Number(url.searchParams.get('width')))
      res.writeHead(204).end()
    } else if (url.pathname === '/visual') {
      res.setHeader('Content-Type', 'text/html')
      res.end(`<!doctype html><canvas width="400" height="200"></canvas><script>
const c=document.querySelector('canvas').getContext('2d');
c.fillStyle='white'; c.fillRect(0,0,400,200);
c.fillStyle='${color}'; c.fillRect(20,20,160,160);
c.fillStyle='orange'; c.fillRect(220,20,160,160);
</script>`)
    } else if (url.pathname === '/workflow') {
      res.setHeader('Content-Type', 'text/html')
      res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sidebar check</title><style>body{font:18px system-ui} #composer{position:fixed;bottom:20px}
body.saved.blocked #composer{position:absolute;top:150vh;bottom:auto}</style>
<main><button id="open">Open sidebar</button><aside hidden><button id="save">Save filters</button></aside>
<p role="status"></p><textarea id="composer" aria-label="Composer"></textarea></main>
<script>
document.querySelector('#open').onclick=()=>document.querySelector('aside').hidden=false;
document.querySelector('#save').onclick=async()=>{
  await fetch('/saved?width='+innerWidth,{method:'POST'});
  document.body.className='saved'+(innerWidth===${blockedWidth}?' blocked':'');
  document.querySelector('[role=status]').textContent='Filters saved';
};
</script>`)
    } else res.writeHead(404).end()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Fixture has no TCP port.')
  const origin = `http://127.0.0.1:${address.port}`
  const extensions = [
    '../session-marker.ts',
    '../budget-guard.ts',
    '../../browser-session.ts',
  ]
    .map((path) => fileURLToPath(new URL(path, import.meta.url)))
  const sessionDir = join(workspace, 'sessions')
  console.log(JSON.stringify({ workspace, reps, models, effort: 'standard' }))

  try {
    for (let rep = 0; rep < reps; rep++) {
      for (const scenario of ['workflow', 'visual'] as const) {
        for (let index = 0; index < models.length; index++) {
          const model = models[(index + rep) % models.length]
          const label = `${scenario}-${rep}-${index}`
          const artifact = join(workspace, `${label}.png`)
          clicks = []
          color = colors[rep % colors.length]
          blockedWidth = views[rep % views.length]
          const task = scenario === 'workflow'
            ? `At viewport sizes 390x750 and 1440x900, reload fresh at each size, open the sidebar and click Save filters (allowed in this test fixture). After the save, check the confirmation text and whether the Composer itself is in the viewport without scrolling. Report one line per viewport as "<width>: <confirmation>; composer <in viewport or below viewport>", plus any caveats. Do not take screenshots for these checks.`
            : `Inspect the page visually: what colors are the left and right blocks? This is a screenshot-only check; do not inspect DOM, source, CSS, or canvas programmatically. Save the screenshot to ${artifact} and read it. Report "Left: <color>; Right: <color>" plus the evidence path, or explain why you could not verify.`
          const started = performance.now()
          let sessionId: string | undefined
          try {
            const result = await runShubChild({
              piExecutable: 'pi',
              cwd: workspace,
              sessionName: `Browser eval: ${label}`,
              agentName: browser.name,
              extensions,
              tools: [...browser.tools],
              providerArgs: [...(browser.providerArgs ?? []), '--session-dir', sessionDir],
              files: [],
              images: [],
              model,
              thinking: browser.thinking,
              task: browser.task({ url: `${origin}/${scenario}`, task }),
              systemPrompt: composeSubagentPrompt(
                browser.systemPrompt,
                'standard',
                effort,
                browser.maxOutputChars,
              ),
              effort: 'standard',
              ...effort,
              maxOutputChars: browser.maxOutputChars,
              omitFailureEvidence: browser.omitFailureEvidence,
              onProgress: (next) => {
                sessionId = next.sessionId
              },
            })
            const sessionFile = (await readdir(sessionDir)).find((file) =>
              file.endsWith(`_${result.sessionId}.jsonl`)
            )
            const entries = sessionFile
              ? (await readFile(join(sessionDir, sessionFile), 'utf8')).trimEnd().split('\n').map((
                line,
              ) => JSON.parse(line))
              : []
            const messages = entries.flatMap((entry) =>
              entry.type === 'message' ? [entry.message] : []
            )
            const images = messages
              .filter((m) => m.role === 'toolResult')
              .flatMap((m) => m.content.filter((part: { type: string }) => part.type === 'image'))
              .length
            const byToken = Object.fromEntries(
              ['input', 'output', 'cacheRead', 'cacheWrite'].map((key) => [
                key,
                messages.reduce(
                  (sum, m) => sum + (m.role === 'assistant' ? (m.usage?.[key] ?? 0) : 0),
                  0,
                ),
              ]),
            )
            const evidence = scenario === 'workflow'
              ? views.every((width) => clicks.includes(width))
              : images > 0
            const report = result.text.toLowerCase().replaceAll('*', '').replaceAll('`', '')
            const checks = scenario === 'workflow'
              ? views.map((width) =>
                new RegExp(
                  `\\b${width}(?:x\\d+)?\\b[^\\n]*filters saved[^\\n]*composer (?:is )?${
                    width === blockedWidth ? 'below' : 'in'
                  } viewport`,
                )
                  .test(report)
              )
              : [
                new RegExp(`left:\\s*${color}\\b`).test(report),
                /right:\s*orange\b/.test(report),
                result.text.includes(artifact),
              ]
            console.log(
              JSON.stringify({
                model,
                scenario,
                rep,
                evidence,
                checks,
                clicks,
                images,
                byToken,
                sessionFile,
                code: result.code,
                report: result.text,
                sessionId: result.sessionId,
                elapsedMs: result.elapsedMs,
                toolCount: result.toolCount,
                totalTokens: result.totalTokens,
                contextTokens: result.contextTokens,
                costUsd: result.costUsd,
                parentReportChars: Math.min(result.text.length, browser.maxOutputChars),
              }),
            )
          } catch (error) {
            console.log(
              JSON.stringify({
                model,
                scenario,
                rep,
                error: String(error).split('\n')[0],
                elapsedMs: Math.round(performance.now() - started),
                sessionId,
              }),
            )
          } finally {
            if (sessionId) {
              await exec('playwright-cli', [`-s=${browserCliSessionName(sessionId)}`, 'close'], {
                cwd: workspace,
                timeout: 5_000,
              })
                .catch(() => {})
            }
          }
        }
      }
    }
  } finally {
    server.close()
  }
}
