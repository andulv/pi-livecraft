// Opt-in: runs a browser against two public sites and calls configured model providers.
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { browserCliSessionName } from '../../../shared/browser-session-name.ts'
import { isObject } from '../../../shared/is-object.ts'
import browser from '../agents/browser.ts'
import { composeSubagentPrompt } from '../define.ts'
import { runShubChild } from '../runner.ts'
import { cases, type Scene, score } from './browser-live-cases.ts'

const exec = promisify(execFile)
const haiku = 'anthropic/claude-haiku-5-5'
const qwen = 'qwen-token-plan-individual/qwen3.8-flash'
const models = [
  ...browser.models,
  haiku,
  'fireworks/accounts/fireworks/routers/kimi-fast-latest',
  qwen,
]
const promptModels = [browser.models[0], haiku, qwen]
const workerRecipe = `
Verify a small evidence ledger before reporting: each requested viewport and starting state, the interaction you actually performed, and the observed state afterward. For visual work, read each requested viewport image; a selector match alone does not prove visibility. For navigation, prefer the resulting page URL, visible heading, and actual destination of a link over guesses. Batch predictable steps with Playwright run-code and reserve tool calls to read requested screenshot files and verify the actual landing URL. Keep the report as small as possible without omitting evidence or a blocked check.`
const extensions = ['../session-marker.ts', '../budget-guard.ts', '../../browser-session.ts'].map(
  (path) => fileURLToPath(new URL(path, import.meta.url)),
)
type Variant = 'baseline' | 'caller' | 'worker'
type Trial = { model: string; scene: Scene; variant: Variant }

export default function register(pi: ExtensionAPI): void {
  pi.registerFlag('browser-live-suite', {
    type: 'string',
    default: 'models',
    description: 'Live-site comparison: models or prompts.',
  })
  pi.registerFlag('browser-live-match', {
    type: 'string',
    default: '',
    description:
      'Optional comma-separated substrings to select trials by model, scene, or variant.',
  })
  pi.on('session_start', async () => {
    try {
      const match = String(pi.getFlag('browser-live-match') ?? '').split(',').filter(Boolean)
      await benchmark(String(pi.getFlag('browser-live-suite')), match)
    } catch (error) {
      console.error(error)
      process.exitCode = 1
    }
  })
}

function trials(suite: string): Trial[] {
  const scenes = Object.keys(cases) as Scene[]
  if (suite === 'models') {
    return models.flatMap((model) => scenes.map((scene) => ({ model, scene, variant: 'baseline' })))
  }
  if (suite === 'prompts') {
    return promptModels.flatMap((model) =>
      scenes.flatMap((scene) =>
        (['caller', 'worker'] as const).map((variant) => ({ model, scene, variant }))
      )
    )
  }
  throw new Error('Expected the models or prompts suite.')
}

async function benchmark(suite: string, match: string[]): Promise<void> {
  const matrix = trials(suite).filter(({ model, scene, variant }) =>
    match.every((filter) => `${model}/${scene}/${variant}`.includes(filter))
  )
  if (!matrix.length) throw new Error('No matching browser trials.')
  const workspace = await mkdtemp(join(tmpdir(), 'livecraft-browser-live-'))
  const sessionDir = join(workspace, 'sessions')
  const effort = browser.effort.standard
  console.log(JSON.stringify({ suite, workspace, runs: matrix.length }))
  // Limit each provider to one active run. Reported wall time excludes queue time.
  const queues = Map.groupBy(matrix.entries(), ([, trial]) => trial.model.split('/')[0])
  await Promise.all([...queues.values()].map(async (queue) => {
    for (const [index, trial] of queue) {
      const { model, scene, variant } = trial
      const label = `${index}-${scene}-${variant}`
      const cwd = join(workspace, label)
      await mkdir(cwd)
      const scenario = cases[scene]
      const artifacts = scene === 'amber'
        ? `\nSave screenshots to ${join(cwd, `${label}-desktop.png`)} and ${
          join(cwd, `${label}-mobile.png`)
        }.`
        : ''
      const task = `${scenario.brief}${
        variant === 'caller' ? `\n\n${scenario.checklist}` : ''
      }${artifacts}\n\nReturn one JSON object with these fields and no other text: ${scenario.fields}. Use null for any field you could not verify.`
      const started = performance.now()
      let sessionId: string | undefined
      let partial: { totalTokens: number; toolCount: number } | undefined
      try {
        const result = await runShubChild({
          piExecutable: 'pi',
          cwd,
          sessionName: `Browser live: ${label}`,
          agentName: browser.name,
          extensions,
          tools: [...browser.tools],
          providerArgs: [...(browser.providerArgs ?? []), '--session-dir', sessionDir],
          files: [],
          images: [],
          model,
          thinking: browser.thinking,
          task: browser.task({ url: scenario.url, task }),
          systemPrompt: composeSubagentPrompt(
            browser.systemPrompt + (variant === 'worker' ? workerRecipe : ''),
            'standard',
            effort,
            browser.maxOutputChars,
          ),
          effort: 'standard',
          ...effort,
          maxOutputChars: browser.maxOutputChars,
          omitFailureEvidence: browser.omitFailureEvidence,
          onProgress: (progress) => {
            sessionId = progress.sessionId
            partial = { totalTokens: progress.totalTokens, toolCount: progress.toolCount }
          },
        })
        const report = result.text.slice(0, browser.maxOutputChars)
        const transcript = await measureTranscript(sessionDir, result.sessionId)
        let parsed: unknown
        try {
          parsed = JSON.parse(report.slice(report.indexOf('{'), report.lastIndexOf('}') + 1))
        } catch {
          // Still report execution evidence for malformed answers.
        }
        const observed = await finalUrl(cwd, result.sessionId)
        const urls = [...new Set([...transcript.urls, ...(observed ? [observed] : [])])]
        console.log(JSON.stringify({
          ...trial,
          label,
          sessionId: result.sessionId,
          code: result.code,
          elapsedMs: result.elapsedMs,
          totalTokens: result.totalTokens,
          toolCount: result.toolCount,
          contextTokens: result.contextTokens,
          costUsd: result.costUsd,
          ...transcript,
          urls,
          observed,
          score: score(scene, isObject(parsed) ? parsed : {}, urls, transcript.imageWidths),
          report,
          reportChars: report.length,
        }))
      } catch (error) {
        console.log(JSON.stringify({
          ...trial,
          label,
          sessionId,
          ...partial,
          elapsedMs: Math.round(performance.now() - started),
          error: String(error).split('\n')[0],
        }))
      } finally {
        if (sessionId) {
          await exec('playwright-cli', [`-s=${browserCliSessionName(sessionId)}`, 'close'], {
            cwd,
            timeout: 5_000,
          })
            .catch(() => {})
        }
      }
    }
  }))
}

async function finalUrl(cwd: string, sessionId: string | undefined) {
  if (!sessionId) return undefined
  const { stdout } = await exec('playwright-cli', [
    `-s=${browserCliSessionName(sessionId)}`,
    'eval',
    '() => location.href',
  ], { cwd, timeout: 5_000 })
    .catch(() => ({ stdout: '' }))
  return /### Result\r?\n"(https?:\/\/[^"\s]+)"/.exec(stdout)?.[1]
}

async function measureTranscript(directory: string, sessionId: string | undefined) {
  const sessionFile = sessionId
    ? (await readdir(directory)).find((file) => file.endsWith(`_${sessionId}.jsonl`))
    : undefined
  const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  const urls = new Set<string>()
  const imageWidths: number[] = []
  let images = 0
  let toolTextChars = 0
  if (sessionFile) {
    for (
      const line of (await readFile(join(directory, sessionFile), 'utf8')).trimEnd().split('\n')
    ) {
      const entry: unknown = JSON.parse(line)
      if (!isObject(entry) || entry.type !== 'message' || !isObject(entry.message)) continue
      const m = entry.message
      if (m.role === 'assistant' && isObject(m.usage)) {
        for (const key of Object.keys(usage) as (keyof typeof usage)[]) {
          const value = m.usage[key]
          if (typeof value === 'number') usage[key] += value
        }
      }
      if (m.role !== 'toolResult' || !Array.isArray(m.content)) continue
      for (const part of m.content) {
        if (!isObject(part)) continue
        if (part.type === 'image') {
          images++
          if (part.mimeType === 'image/png' && typeof part.data === 'string') {
            const header = Buffer.from(part.data.slice(0, 32), 'base64')
            if (header.length >= 24 && header.toString('ascii', 12, 16) === 'IHDR')
              imageWidths.push(header.readUInt32BE(16))
          }
        }
        if (part.type === 'text' && typeof part.text === 'string') {
          toolTextChars += part.text.length
          for (const match of part.text.matchAll(/^\s*- Page URL: (https?:\/\/\S+)/gm)) {
            urls.add(match[1])
          }
        }
      }
    }
  }
  return { sessionFile, usage, images, imageWidths, toolTextChars, urls: [...urls] }
}
